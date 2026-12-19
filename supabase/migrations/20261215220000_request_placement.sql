-- Only placement-related changes invalidate a request. A photo or name edit
-- must not block review. Moving away and back must still invalidate it.
alter table public.animals add column placement_version uuid not null default gen_random_uuid();
alter table public.animal_groups add column placement_version uuid not null default gen_random_uuid();
alter table public.foster_requests add column placement_key text;

create function public.rotate_placement_version() returns trigger
language plpgsql set search_path = '' as $$
begin
    new.placement_version := gen_random_uuid();
    return new;
end $$;
create trigger animal_placement_version before update on public.animals for each row
    when ((old.current_foster_id, old.group_id, old.status, old.foster_visibility, old.placement_version)
        is distinct from (new.current_foster_id, new.group_id, new.status, new.foster_visibility, new.placement_version))
    execute function public.rotate_placement_version();
create trigger group_placement_version before update on public.animal_groups for each row
    when ((old.current_foster_id, old.animal_ids, old.placement_version)
        is distinct from (new.current_foster_id, new.animal_ids, new.placement_version))
    execute function public.rotate_placement_version();

-- Runs with the caller's privileges for coordinator placement. Request
-- functions below validate the actor and target before calling this helper.
create function public.placement_notice(
    org uuid, recipient uuid, animal uuid, household uuid, body text, attach boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
    chat uuid;
    sent uuid;
begin
    if not exists (select from public.profiles p where p.id = auth.uid()
        and p.organization_id = org and (p.role = 'coordinator' or p.id = recipient))
        or (animal is null) = (household is null)
        or (animal is not null and not exists (select from public.animals a
            where a.id = animal and a.organization_id = org))
        or (household is not null and not exists (select from public.animal_groups g
            where g.id = household and g.organization_id = org))
    then raise exception 'Invalid notification participants or placement.'; end if;
    select c.id into chat from public.conversations c
        join public.profiles p on p.organization_id = c.organization_id and p.id = recipient
        where c.organization_id = org and (
            (p.role = 'coordinator' and c.type = 'coordinator_group') or
            (p.role = 'foster' and c.type = 'foster_chat' and c.foster_profile_id = recipient)
        );
    if chat is null then raise exception 'No chat found. Check the recipient before retrying.'; end if;
    insert into public.messages (conversation_id, sender_id, content)
        values (chat, auth.uid(), body) returning id into sent;
    if sent is null then raise exception 'Could not send the message.'; end if;
    if attach then
        insert into public.message_links (message_id, animal_id, group_id)
            values (sent, animal, household);
        if not found then raise exception 'Could not attach the link.'; end if;
    end if;
end $$;
revoke all on function public.placement_notice(uuid,uuid,uuid,uuid,text,boolean) from public, anon;
grant execute on function public.placement_notice(uuid,uuid,uuid,uuid,text,boolean) to authenticated;

create function public.change_animal_placement(
    p_organization_id uuid, p_animal_id uuid, p_expected_foster uuid,
    p_animal_version timestamptz, p_foster_id uuid, p_status text, p_visibility text,
    p_notify boolean, p_message text, p_include_tag boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
    pet public.animals;
    recipient uuid := coalesce(p_foster_id, p_expected_foster);
    recipient_name text;
begin
    if not exists (select from public.profiles where id = auth.uid()
        and organization_id = p_organization_id and role = 'coordinator') then
        raise exception 'Only a coordinator in this organization can change placement.';
    end if;
    select * into pet from public.animals where id = p_animal_id
        and organization_id = p_organization_id for update;
    if not found or p_animal_version is null or pet.updated_at is distinct from p_animal_version
        or pet.current_foster_id is distinct from p_expected_foster
        or p_expected_foster is not distinct from p_foster_id then
        raise exception 'Placement changed. Refresh the animal before trying again.';
    end if;
    if pet.group_id is not null or exists (select from public.animal_groups
        where organization_id = p_organization_id and pet.id = any(animal_ids)) then
        raise exception 'Manage this placement from the group page.';
    end if;
    if pet.status in ('deceased','euthanized') or p_status is null or p_status not in
        ('in_shelter','in_foster','adopted','medical_hold','transferring')
        or p_visibility is null or p_visibility not in
        ('available_now','available_future','not_visible','foster_pending')
        or p_notify is null or p_include_tag is null then
        raise exception 'Review the animal status and placement options.';
    end if;
    select coalesce(nullif(full_name,''),email,'Foster') into recipient_name
        from public.profiles where id = recipient and organization_id = p_organization_id
        and role in ('coordinator','foster');
    if not found then raise exception 'Choose a foster in this organization.'; end if;
    update public.animals set current_foster_id = p_foster_id,
        status = p_status, foster_visibility = p_visibility
        where id = pet.id and organization_id = p_organization_id;
    if not found then raise exception 'Animal placement could not be saved.'; end if;
    if p_notify then
        perform public.placement_notice(p_organization_id, recipient, pet.id, null,
            coalesce(nullif(btrim(p_message),''),
                'Hi ' || recipient_name || ', ' || coalesce(nullif(pet.name,''),'Unnamed Animal') ||
                case when p_foster_id is null then ' is no longer assigned to you.'
                    else ' has been assigned to you.' end), p_include_tag);
    end if;
end $$;
revoke all on function public.change_animal_placement(uuid,uuid,uuid,timestamptz,uuid,text,text,boolean,text,boolean)
    from public, anon;
grant execute on function public.change_animal_placement(uuid,uuid,uuid,timestamptz,uuid,text,text,boolean,text,boolean)
    to authenticated;

-- Lock in the same order as direct placement (group, sorted members), then
-- lock requests. The opaque key avoids copying placement details to fosters.
create function public.lock_request_target(org uuid, animal uuid, household uuid,
    out label text, out foster uuid, out visibility text, out ids uuid[],
    out stamp timestamptz, out versions jsonb, out fingerprint text)
returns record language plpgsql set search_path = '' as $$
declare
    pet record;
    seed text := '';
    n integer := 0;
    valid boolean := true;
begin
    if (animal is null) = (household is null) then raise exception 'Choose one animal or group.'; end if;
    if household is not null then
        select coalesce(nullif(g.name,''),'Unnamed Group'), g.current_foster_id,
            g.animal_ids, g.updated_at, g.placement_version::text
            into label, foster, ids, stamp, seed from public.animal_groups g
            where g.id = household and g.organization_id = org for update;
        if not found then raise exception 'Group not found.'; end if;
    else
        ids := array[animal];
    end if;
    versions := '{}'::jsonb;
    for pet in select * from public.animals a where a.organization_id = org
        and (a.id = animal or a.group_id = household) order by a.id for update
    loop
        if animal is not null then
            label := coalesce(nullif(pet.name,''),'Unnamed Animal');
            stamp := pet.updated_at;
            foster := pet.current_foster_id;
        end if;
        if n = 0 then visibility := pet.foster_visibility; end if;
        if pet.group_id is distinct from household or (pet.id = any(ids)) is not true
            or pet.current_foster_id is distinct from foster or pet.foster_visibility is distinct from visibility
            or pet.status in ('deceased','euthanized','adopted') then valid := false; end if;
        n := n + 1;
        seed := seed || pet.id::text || pet.placement_version::text;
        versions := versions || jsonb_build_object(pet.id::text,pet.updated_at);
    end loop;
    if label is null then raise exception 'Animal not found.'; end if;
    if valid and n > 0 and n = cardinality(ids) then fingerprint := md5(seed); end if;
end $$;
revoke all on function public.lock_request_target(uuid,uuid,uuid) from public, anon, authenticated;

-- Only the checked request functions write requests. Keep existing read RLS.
revoke insert, update on public.foster_requests from public, anon, authenticated;

create or replace function public.create_foster_request(
    p_organization_id uuid, p_animal_id uuid default null,
    p_group_id uuid default null, p_message text default null
) returns public.foster_requests language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    target record;
    result public.foster_requests;
    original uuid := p_animal_id;
    affected integer;
begin
    if not exists (select from public.profiles where id = actor
        and role = 'foster' and organization_id = p_organization_id) then
        raise exception 'Only a foster in this organization can request placement.';
    end if;
    if (p_animal_id is null) = (p_group_id is null) then raise exception 'Choose one animal or group.'; end if;
    if p_animal_id is not null then
        select group_id into p_group_id from public.animals
            where id = p_animal_id and organization_id = p_organization_id;
        if p_group_id is not null then p_animal_id := null; end if;
    end if;
    select * into target from public.lock_request_target(p_organization_id,p_animal_id,p_group_id);
    if target.fingerprint is null or target.foster = actor
        or (original is not null and not (original = any(target.ids)))
        or target.visibility is null or target.visibility not in ('available_now','available_future') then
        raise exception 'Availability changed. Refresh before requesting placement.';
    end if;
    -- Preserve the pilot UI rule of one active request at a time.
    if exists (select from public.foster_requests where organization_id = p_organization_id
        and status = 'pending' and (animal_id = p_animal_id or group_id = p_group_id)) then
        raise exception 'A request is already pending for this placement.';
    end if;
    update public.animals set foster_visibility = 'foster_pending'
        where organization_id = p_organization_id and id = any(target.ids);
    get diagnostics affected = row_count;
    if affected <> cardinality(target.ids) then raise exception 'Could not reserve all animals.'; end if;
    insert into public.foster_requests(organization_id,foster_profile_id,animal_id,group_id,
        status,previous_foster_visibility,message,placement_key)
        select p_organization_id,actor,p_animal_id,p_group_id,'pending',target.visibility,
            nullif(btrim(p_message),''),t.fingerprint
        from public.lock_request_target(p_organization_id,p_animal_id,p_group_id) t
        returning * into result;
    if result.placement_key is null then raise exception 'Could not verify placement.'; end if;
    perform public.placement_notice(p_organization_id,actor,p_animal_id,p_group_id,
        coalesce(result.message,'Hi, I''m interested in fostering ' || target.label || '.'),true);
    return result;
end $$;
revoke all on function public.create_foster_request(uuid,uuid,uuid,text) from public, anon;
grant execute on function public.create_foster_request(uuid,uuid,uuid,text) to authenticated;

-- Entry points below run this private helper under the function owner's
-- privileges. Re-read the request after locking its subject so a waiting
-- approval, cancellation or denial cannot overwrite the winning decision.
create function public.resolve_placement_request(
    org uuid, request_id uuid, coordinator uuid, decision text, note text
) returns json language plpgsql security invoker set search_path = '' as $$
declare
    actor uuid := auth.uid();
    req public.foster_requests;
    target record;
    recipient_name text;
    fresh boolean;
    body text;
    other record;
    denied uuid[] := '{}';
begin
    if not exists (select from public.profiles where id = actor and organization_id = org
        and ((decision = 'cancelled' and role = 'foster') or
             (decision in ('approved','denied') and role = 'coordinator' and coordinator = actor))) then
        raise exception 'Not authorized to resolve this request.';
    end if;
    select * into req from public.foster_requests where id = request_id and organization_id = org
        and (decision <> 'cancelled' or foster_profile_id = actor);
    if not found or req.status <> 'pending' then raise exception 'Request is no longer pending.'; end if;
    select * into target from public.lock_request_target(org,req.animal_id,req.group_id);
    select r.* into req from public.foster_requests r where r.id = request_id and r.organization_id = org
        and r.animal_id is not distinct from req.animal_id and r.group_id is not distinct from req.group_id
        and (decision <> 'cancelled' or r.foster_profile_id = actor) and r.status = 'pending' for update;
    if not found then raise exception 'Request is no longer pending.'; end if;
    select coalesce(nullif(full_name,''),email,'Foster') into recipient_name
        from public.profiles where id = req.foster_profile_id and organization_id = org and role = 'foster';
    if not found then raise exception 'Foster is no longer in this organization.'; end if;

    note := nullif(btrim(note),'');
    fresh := target.visibility = 'foster_pending' and target.fingerprint = req.placement_key;
    if decision = 'approved' then
        if fresh is not true then
            raise exception 'Placement changed. Review the current placement and close this request before requesting again.';
        end if;
        if req.animal_id is not null then
            perform public.change_animal_placement(org,req.animal_id,target.foster,target.stamp,
                req.foster_profile_id,'in_foster','not_visible',true,note,true);
        else
            perform public.change_group_placement(org,req.group_id,target.foster,target.stamp,
                target.versions,req.foster_profile_id,'in_foster','not_visible',true,note,true);
        end if;
        -- Retain the previous response shape for any competing pending rows.
        for other in update public.foster_requests set status = 'denied', resolved_at = now(),
            resolved_by = actor, updated_at = now() where organization_id = org
            and (animal_id = req.animal_id or group_id = req.group_id)
            and id <> request_id and status = 'pending' returning id, foster_profile_id
        loop
            denied := array_append(denied,other.id);
            perform public.placement_notice(org,other.foster_profile_id,req.animal_id,req.group_id,
                'Your request for ' || target.label || ' has not been approved.',true);
        end loop;
    else
        -- Close stale requests without restoring availability over a newer placement.
        if fresh and not exists (select from public.foster_requests where organization_id = org
            and (animal_id = req.animal_id or group_id = req.group_id)
            and id <> request_id and status = 'pending') then
            update public.animals set foster_visibility = req.previous_foster_visibility
                where organization_id = org and id = any(target.ids);
            if (select count(*) from public.animals where organization_id = org and id = any(target.ids)
                and foster_visibility = req.previous_foster_visibility) <> cardinality(target.ids)
            then raise exception 'Could not restore availability.'; end if;
        end if;
        body := case when decision = 'cancelled' then
                coalesce(note,'I have cancelled my request to foster ' || target.label || '.')
            else 'Thank you for your interest in fostering ' || target.label ||
                '. Unfortunately, we''re unable to assign them to you at this time.' || coalesce(' ' || note,'') end;
        perform public.placement_notice(org,req.foster_profile_id,req.animal_id,req.group_id,body,true);
    end if;
    update public.foster_requests set status = decision, resolved_at = now(), updated_at = now(),
        resolved_by = actor, coordinator_message = case when decision <> 'cancelled' then note end
        where id = request_id and organization_id = org and status = 'pending' returning * into req;
    if not found then raise exception 'Could not resolve request.'; end if;
    return json_build_object('request',row_to_json(req),
        'foster',json_build_object('id',req.foster_profile_id,'name',recipient_name),
        'animal',case when req.animal_id is not null then
            json_build_object('id',req.animal_id,'name',target.label) end,
        'group',case when req.group_id is not null then
            json_build_object('id',req.group_id,'name',target.label,'animal_count',cardinality(target.ids)) end,
        'auto_denied_request_ids',denied);
end $$;
revoke all on function public.resolve_placement_request(uuid,uuid,uuid,text,text) from public, anon, authenticated;

create or replace function public.approve_foster_request(
    p_organization_id uuid, p_request_id uuid, p_coordinator_id uuid, p_message text default null
) returns json language sql security definer set search_path = '' as $$
    select public.resolve_placement_request($1,$2,$3,'approved',$4);
$$;
create or replace function public.deny_foster_request(
    p_organization_id uuid, p_request_id uuid, p_coordinator_id uuid, p_message text default null
) returns json language sql security definer set search_path = '' as $$
    select public.resolve_placement_request($1,$2,$3,'denied',$4);
$$;
create function public.cancel_foster_request(
    p_organization_id uuid, p_request_id uuid, p_message text
) returns void language sql security definer set search_path = '' as $$
    select public.resolve_placement_request($1,$2,null,'cancelled',$3);
$$;
create or replace function public.cancel_foster_request(
    p_organization_id uuid, p_request_id uuid
) returns void language sql security definer set search_path = '' as $$
    select public.cancel_foster_request($1,$2,null);
$$;
revoke all on function public.approve_foster_request(uuid,uuid,uuid,text),
    public.deny_foster_request(uuid,uuid,uuid,text), public.cancel_foster_request(uuid,uuid,text),
    public.cancel_foster_request(uuid,uuid) from public, anon;
grant execute on function public.approve_foster_request(uuid,uuid,uuid,text),
    public.deny_foster_request(uuid,uuid,uuid,text), public.cancel_foster_request(uuid,uuid,text),
    public.cancel_foster_request(uuid,uuid) to authenticated;

-- Distinct pilot entry points prevent clients silently calling an older
-- non-transactional API when the isolated database has not been upgraded.
create function public.submit_placement_request(
    p_organization_id uuid, p_foster_id uuid, p_animal_id uuid, p_group_id uuid, p_message text
) returns public.foster_requests language plpgsql security invoker set search_path = '' as $$
begin
    if p_foster_id is distinct from auth.uid() then raise exception 'Foster account changed.'; end if;
    return public.create_foster_request(p_organization_id,p_animal_id,p_group_id,p_message);
end $$;
create function public.review_placement_request(
    p_organization_id uuid, p_request_id uuid, p_coordinator_id uuid, p_approve boolean, p_message text
) returns json language plpgsql security invoker set search_path = '' as $$
begin
    if p_approve is null then raise exception 'Choose a decision.'; end if;
    if p_approve then
        return public.approve_foster_request(p_organization_id,p_request_id,p_coordinator_id,p_message);
    end if;
    return public.deny_foster_request(p_organization_id,p_request_id,p_coordinator_id,p_message);
end $$;
revoke all on function public.submit_placement_request(uuid,uuid,uuid,uuid,text),
    public.review_placement_request(uuid,uuid,uuid,boolean,text) from public, anon;
grant execute on function public.submit_placement_request(uuid,uuid,uuid,uuid,text),
    public.review_placement_request(uuid,uuid,uuid,boolean,text) to authenticated;
