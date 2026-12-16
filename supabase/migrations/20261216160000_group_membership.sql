-- One transaction for the group editor, including intake and in-app notices.
-- The form keeps its save ID across retries. Only the most recent matching
-- save can be acknowledged again, never used to apply a changed draft.
alter table public.animal_groups add column membership_save_id uuid,
    add column membership_digest text;

create function public.save_group_membership(
    p_organization_id uuid, p_group_id uuid, p_save_id uuid, p_draft jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
    actor uuid := auth.uid();
    fingerprint text := md5(actor::text || p_draft::text);
    expected timestamptz := (p_draft->>'updated_at')::timestamptz;
    dest public.animal_groups%rowtype;
    source public.animal_groups%rowtype;
    pet public.animals%rowtype;
    desired uuid[] := array(select jsonb_array_elements_text(p_draft->'animal_ids')::uuid);
    original uuid[] := '{}';
    touched uuid[];
    incoming uuid[] := '{}';
    released uuid[] := '{}';
    item jsonb;
    chosen jsonb := p_draft->'assignment';
    target uuid;
    recipient uuid;
    ids uuid[];
    names text;
    chat uuid;
    sent uuid;
    n int;
    versions jsonb;
begin
    if not exists (select from public.profiles where id = actor
        and organization_id = p_organization_id and role = 'coordinator')
    then raise exception 'Only a coordinator in this organization can save groups.'; end if;
    if p_group_id is null or p_save_id is null
        or jsonb_typeof(p_draft->'animal_ids') is distinct from 'array'
        or jsonb_typeof(p_draft->'photos') is distinct from 'array'
        or jsonb_typeof(p_draft->'priority') is distinct from 'boolean'
        or cardinality(desired) <> (select count(distinct x) from unnest(desired) x)
    then raise exception 'Check the group and remove duplicate members.'; end if;

    -- Lock source and destination groups in the same order for opposite moves,
    -- then lock the animals. Reject stale selections instead of stealing them.
    perform 1 from public.animal_groups
        where organization_id = p_organization_id and (id = p_group_id or animal_ids && desired)
        order by id for update;
    select * into dest from public.animal_groups
        where id = p_group_id and organization_id = p_organization_id for update;
    if found then
        if dest.membership_save_id = p_save_id and dest.membership_digest = fingerprint then
            return p_group_id;
        end if;
        if expected is null or expected is distinct from dest.updated_at
            or dest.membership_save_id = p_save_id
        then raise exception 'Group changed. Refresh and review the saved group.'; end if;
        original := dest.animal_ids;
    elsif expected is not null then
        raise exception 'Group unavailable. Refresh before continuing.';
    end if;
    target := coalesce((chosen->>'foster')::uuid, dest.current_foster_id);
    touched := array(select distinct x from unnest(original || desired) x);
    perform 1 from public.animals where organization_id = p_organization_id
        and (id = any(touched) or group_id = p_group_id) order by id for update;

    -- Verify both directions before touching either side. Do not implicitly
    -- repair historical inconsistencies or accept additional hidden members.
    for source in select * from public.animal_groups where organization_id = p_organization_id
        and (id = p_group_id or animal_ids && touched) order by id for update
    loop
        if array(select x from unnest(source.animal_ids) x order by x)
            is distinct from array(select id from public.animals
                where organization_id = p_organization_id and group_id = source.id order by id)
        then raise exception 'Group links disagree. Review membership before saving.'; end if;
    end loop;
    for pet in select * from public.animals where organization_id = p_organization_id
        and id = any(touched)
    loop
        if pet.updated_at is null or pet.updated_at is distinct from
            (p_draft->'versions'->>pet.id::text)::timestamptz
            or (pet.group_id is not null and not exists (
                select from public.animal_groups where id = pet.group_id
                and organization_id = p_organization_id and pet.id = any(animal_ids)))
            or (pet.id = any(desired) and pet.status in ('deceased','euthanized'))
        then raise exception 'An animal changed. Refresh and review the selected animals.'; end if;
    end loop;

    -- Create the parent before inserting intake rows with a foreign key.
    if expected is null then
        insert into public.animal_groups(id, organization_id, created_by, name, description,
            priority, animal_ids, group_photos, membership_save_id, membership_digest)
        values (p_group_id, p_organization_id, actor, p_draft->>'name', p_draft->>'description',
            (p_draft->>'priority')::boolean, desired, p_draft->'photos', p_save_id, fingerprint);
    else
        update public.animal_groups set name = p_draft->>'name', description = p_draft->>'description',
            priority = (p_draft->>'priority')::boolean, animal_ids = desired,
            group_photos = p_draft->'photos', membership_save_id = p_save_id, membership_digest = fingerprint
            where id = p_group_id and organization_id = p_organization_id;
    end if;
    if not found then raise exception 'Could not save the group.'; end if;
    for item in select * from jsonb_array_elements(p_draft->'intake')
    loop
        if ((item->>'id')::uuid = any(desired)) is not true
            or (item->>'id')::uuid = any(original)
        then raise exception 'Invalid group intake.'; end if;
        insert into public.animals(id, organization_id, created_by, name, species, sex_spay_neuter_status,
            life_stage, status, foster_visibility, group_id, current_foster_id)
        values ((item->>'id')::uuid, p_organization_id, actor, item->>'name', 'cat',
            item->>'sex_spay_neuter_status', item->>'life_stage', item->>'status',
            item->>'foster_visibility', p_group_id, dest.current_foster_id);
        if not found then raise exception 'Could not create every animal.'; end if;
        incoming := array_append(incoming, (item->>'id')::uuid);
    end loop;
    if (select count(*) from public.animals where organization_id = p_organization_id
        and id = any(touched)) <> cardinality(touched)
    then raise exception 'An animal is missing or outside this organization.'; end if;

    -- Apply the coordinator's explicit returns and at most one message per
    -- confirmation. Nothing is sent before the last dialog is confirmed.
    for item in select * from jsonb_array_elements(p_draft->'releases')
    loop
        recipient := (item->>'foster')::uuid;
        ids := array(select jsonb_array_elements_text(item->'ids')::uuid);
        if cardinality(ids) = 0 or not (ids <@ touched) or ids && (released || incoming)
            or ids && array(select unnest(original) intersect select unnest(desired))
            or (recipient = target and ids && desired)
        then raise exception 'Check the animals being returned.'; end if;
        update public.animals set current_foster_id = null, status = item->>'status',
            foster_visibility = item->>'visibility'
            where organization_id = p_organization_id and id = any(ids)
            and current_foster_id = recipient;
        get diagnostics n = row_count;
        if n <> cardinality(ids) then raise exception 'Foster assignment changed. Review the return.'; end if;
        released := released || ids;
        if (item->>'notify')::boolean then
            select c.id into chat from public.conversations c join public.profiles p
                on p.id = recipient and p.organization_id = c.organization_id
                where c.organization_id = p_organization_id and
                ((p.role = 'coordinator' and c.type = 'coordinator_group') or
                 (p.role = 'foster' and c.type = 'foster_chat' and c.foster_profile_id = recipient));
            if chat is null then raise exception 'No conversation found for the return.'; end if;
            select string_agg(coalesce(nullif(name,''),'Unnamed animal'), ', ' order by id) into names
                from public.animals where id = any(ids) and organization_id = p_organization_id;
            insert into public.messages(conversation_id, sender_id, content)
                values (chat, actor, coalesce(nullif(btrim(item->>'message'),''), names ||
                    case when cardinality(ids) = 1 then ' is' else ' are' end || ' no longer assigned to you.'))
                returning id into sent;
            if sent is null then raise exception 'Could not send the return notice.'; end if;
            if (item->>'tag')::boolean then
                insert into public.message_links(message_id, animal_id) select sent, unnest(ids);
                get diagnostics n = row_count;
                if n <> cardinality(ids) then raise exception 'Could not attach all animal links.'; end if;
            end if;
        end if;
    end loop;

    for source in select * from public.animal_groups where organization_id = p_organization_id
        and id <> p_group_id and animal_ids && desired
    loop
        update public.animal_groups set animal_ids = array(
            select x from unnest(source.animal_ids) x where not (x = any(desired)))
            where id = source.id and organization_id = p_organization_id;
        if not found then raise exception 'Could not update the previous group.'; end if;
    end loop;
    for pet in select * from public.animals where organization_id = p_organization_id
        and id = any(touched) and not (id = any(incoming))
    loop
        if pet.id = any(desired) then
            if not (pet.id = any(original)) and pet.current_foster_id is not null
                and pet.current_foster_id is distinct from target
            then raise exception 'Review the current foster before moving this animal.'; end if;
            update public.animals set group_id = p_group_id,
                current_foster_id = case when id = any(original) then current_foster_id
                    else coalesce(dest.current_foster_id, current_foster_id) end,
                status = coalesce(p_draft->>'status', status),
                foster_visibility = coalesce(p_draft->>'visibility', foster_visibility)
                where id = pet.id and organization_id = p_organization_id;
        else
            -- "Just remove" retains the individual placement.
            update public.animals set group_id = null where id = pet.id and organization_id = p_organization_id;
        end if;
        if not found then raise exception 'Could not update every group member.'; end if;
    end loop;
    if array(select id from public.animals where organization_id = p_organization_id
        and group_id = p_group_id order by id) is distinct from array(select x from unnest(desired) x order by x)
    then raise exception 'Could not verify the saved membership.'; end if;
    if target is distinct from dest.current_foster_id then
        select jsonb_object_agg(id, updated_at) into versions from public.animals
            where organization_id = p_organization_id and group_id = p_group_id;
        perform public.change_group_placement(p_organization_id, p_group_id, dest.current_foster_id,
            (select updated_at from public.animal_groups where id = p_group_id), versions,
            target, chosen->>'status', chosen->>'visibility', (chosen->>'notify')::boolean,
            chosen->>'message', (chosen->>'tag')::boolean);
    elsif target is not null and (chosen->>'notify')::boolean then
        -- Choosing the group's existing foster still offers an explicit notice.
        perform public.placement_notice(p_organization_id, target, null, p_group_id,
            coalesce(nullif(btrim(chosen->>'message'),''), coalesce(p_draft->>'name','Your group') ||
                ' has updated members.'), (chosen->>'tag')::boolean);
    end if;
    if exists (select from public.animals where organization_id = p_organization_id
        and group_id = p_group_id and current_foster_id is distinct from target)
    then raise exception 'Review the foster for each animal before saving the group.'; end if;
    if (select count(distinct foster_visibility) from public.animals
        where organization_id = p_organization_id and group_id = p_group_id) > 1
    then raise exception 'Choose one visibility for all animals in this group.'; end if;
    return p_group_id;
end $$;
revoke all on function public.save_group_membership(uuid,uuid,uuid,jsonb) from public, anon;
grant execute on function public.save_group_membership(uuid,uuid,uuid,jsonb) to authenticated;
