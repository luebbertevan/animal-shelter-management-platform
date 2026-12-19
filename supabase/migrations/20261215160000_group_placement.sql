-- One PostgREST transaction for a direct group placement or return.
-- Keep caller RLS and require the exact versions reviewed before confirmation.
create function public.change_group_placement(
    p_organization_id uuid, p_group_id uuid, p_expected_foster uuid,
    p_group_version timestamptz, p_member_versions jsonb,
    p_foster_id uuid, p_status text, p_visibility text,
    p_notify boolean, p_message text, p_include_tag boolean
) returns void
language plpgsql security invoker set search_path = '' as $$
declare
    actor uuid := auth.uid();
    recipient uuid := coalesce(p_foster_id, p_expected_foster);
    recipient_role text;
    recipient_name text;
    household public.animal_groups%rowtype;
    member record;
    members integer := 0;
    changed integer;
    chat uuid;
    sent uuid;
    body text;
begin
    if not exists (select from public.profiles
        where id = actor and organization_id = p_organization_id and role = 'coordinator')
    then
        raise exception 'Only a coordinator in this organization can change placement.';
    end if;

    select * into household from public.animal_groups
        where id = p_group_id and organization_id = p_organization_id for update;
    if not found or p_group_version is null
        or household.updated_at is distinct from p_group_version
        or household.current_foster_id is distinct from p_expected_foster
        or p_expected_foster is not distinct from p_foster_id
    then
        raise exception 'Placement changed. Refresh the group before trying again.';
    end if;

    select role, coalesce(nullif(full_name,''), email, 'Foster')
        into recipient_role, recipient_name from public.profiles
        where id = recipient and organization_id = p_organization_id
        and role in ('foster','coordinator');
    if not found then
        raise exception 'Choose a foster in this organization.';
    end if;
    if p_status is null or p_status not in
        ('in_shelter','in_foster','adopted','medical_hold','transferring')
        or p_visibility is null or p_visibility not in
        ('available_now','available_future','not_visible','foster_pending')
        or p_notify is null or p_include_tag is null
    then
        raise exception 'Invalid placement options.';
    end if;

    -- Check the membership array against the reverse links, including stale,
    -- missing, duplicate and extra members. Acquire locks in stable order.
    if coalesce(cardinality(household.animal_ids), 0) = 0
        or jsonb_typeof(p_member_versions) is distinct from 'object'
        or (select count(*) from jsonb_object_keys(p_member_versions)) <> cardinality(household.animal_ids)
    then
        raise exception 'Review group membership before changing placement.';
    end if;
    for member in
        select id, status, updated_at, current_foster_id
        from public.animals where group_id = p_group_id and organization_id = p_organization_id
        order by id for update
    loop
        if (member.id = any(household.animal_ids)) is not true
            or member.updated_at is null
            or member.updated_at is distinct from (p_member_versions ->> member.id::text)::timestamptz
            or (p_foster_id is null and member.current_foster_id is distinct from p_expected_foster)
        then
            raise exception 'Group members changed. Refresh and review the animals.';
        end if;
        if member.status in ('deceased','euthanized') then
            raise exception 'Remove deceased or euthanized animals before changing placement.';
        end if;
        members := members + 1;
    end loop;
    if members <> cardinality(household.animal_ids) then
        raise exception 'Review group membership before changing placement.';
    end if;

    update public.animal_groups set current_foster_id = p_foster_id
        where id = p_group_id and organization_id = p_organization_id;
    if not found then raise exception 'Group placement could not be saved.'; end if;
    update public.animals set current_foster_id = p_foster_id,
        status = p_status, foster_visibility = p_visibility
        where organization_id = p_organization_id and group_id = p_group_id
        and id = any(household.animal_ids);
    get diagnostics changed = row_count;
    if changed <> members then raise exception 'Could not update every group member.'; end if;

    if not p_notify then return; end if;
    select id into chat from public.conversations
        where organization_id = p_organization_id and (
            (recipient_role = 'coordinator' and type = 'coordinator_group') or
            (recipient_role = 'foster' and type = 'foster_chat' and foster_profile_id = recipient)
        );
    if chat is null then
        raise exception 'No chat found. Check the recipient or turn off Notify foster.';
    end if;
    body := coalesce(nullif(btrim(p_message), ''),
        'Hi ' || recipient_name || ', ' || coalesce(nullif(household.name,''),'Unnamed Group') ||
        case when p_foster_id is null then ' is no longer assigned to you.'
             else ' has been assigned to you.' end);
    insert into public.messages (conversation_id, sender_id, content)
        values (chat, actor, body) returning id into sent;
    if sent is null then raise exception 'Could not send the placement message.'; end if;
    if p_include_tag then
        insert into public.message_links (message_id, group_id) values (sent, p_group_id);
        if not found then raise exception 'Could not attach the group link.'; end if;
    end if;
end;
$$;

revoke all on function public.change_group_placement(uuid,uuid,uuid,timestamptz,jsonb,uuid,text,text,boolean,text,boolean)
    from public, anon;
grant execute on function public.change_group_placement(uuid,uuid,uuid,timestamptz,jsonb,uuid,text,text,boolean,text,boolean)
    to authenticated;
