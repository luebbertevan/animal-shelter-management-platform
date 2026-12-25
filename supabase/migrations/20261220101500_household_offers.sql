-- An offer does not reserve a listing. Keep existing publication choices,
-- placement versions, per-household indexes and request read policies intact.
-- Distinguish automatic closure from an explicit decision on lost replies.
alter table public.foster_requests add column automatic_resolution boolean not null default false;

create or replace function public.create_foster_request(
    p_organization_id uuid, p_animal_id uuid default null,
    p_group_id uuid default null, p_message text default null
) returns public.foster_requests language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    target record;
    result public.foster_requests;
    original uuid := p_animal_id;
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
    -- The per-household partial unique indexes remain the final guard.
    if exists (select from public.foster_requests where organization_id = p_organization_id
        and foster_profile_id = actor and status = 'pending'
        and (animal_id = p_animal_id or group_id = p_group_id)) then
        raise exception 'You already have a pending request for this placement.';
    end if;
    insert into public.foster_requests(organization_id,foster_profile_id,animal_id,group_id,
        status,previous_foster_visibility,message,placement_key)
        values (p_organization_id,actor,p_animal_id,p_group_id,'pending',target.visibility,
            nullif(btrim(p_message),''),target.fingerprint)
        returning * into result;
    perform public.placement_notice(p_organization_id,actor,p_animal_id,p_group_id,
        coalesce(result.message,'Hi, I''m interested in fostering ' || target.label || '.'),true);
    return result;
end $$;

create or replace function public.resolve_placement_request(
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
    fresh := target.visibility in ('available_now','available_future','foster_pending') and target.fingerprint = req.placement_key;
    if decision = 'approved' then
        if fresh is not true then
            raise exception 'Placement changed. Review the current placement and close this request before requesting again.';
        end if;
        -- Close competing offers before assignment. A failed message or placement
        -- rolls the entire decision back. Never identify the chosen household.
        for other in update public.foster_requests set status = 'denied', automatic_resolution = true, resolved_at = now(),
            resolved_by = actor, updated_at = now() where organization_id = org
            and (animal_id = req.animal_id or group_id = req.group_id)
            and id <> request_id and status = 'pending' returning id, foster_profile_id
        loop
            denied := array_append(denied,other.id);
            perform public.placement_notice(org,other.foster_profile_id,req.animal_id,req.group_id,
                'Thank you for offering to foster ' || target.label || '. Another home was selected.',true);
        end loop;
    else
        -- Only legacy reservations changed publication on submission.
        if fresh and target.visibility = 'foster_pending' and not exists (select from public.foster_requests where organization_id = org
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
    if decision = 'approved' then
        if req.animal_id is not null then
            perform public.change_animal_placement(org,req.animal_id,target.foster,target.stamp,
                req.foster_profile_id,'in_foster','not_visible',true,note,true);
        else
            perform public.change_group_placement(org,req.group_id,target.foster,target.stamp,
                target.versions,req.foster_profile_id,'in_foster','not_visible',true,note,true);
        end if;
    end if;
    return json_build_object('request',row_to_json(req),
        'foster',json_build_object('id',req.foster_profile_id,'name',recipient_name),
        'animal',case when req.animal_id is not null then
            json_build_object('id',req.animal_id,'name',target.label) end,
        'group',case when req.group_id is not null then
            json_build_object('id',req.group_id,'name',target.label,'animal_count',cardinality(target.ids)) end,
        'auto_denied_request_ids',denied);
end $$;

-- The direct placement RPCs run under caller RLS. Only the trigger can
-- finalize offers here. Explicit approval has already resolved its rows.
-- Direct assignment's existing Notify choice controls the only chat write.
create function public.finish_direct_offers() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    if not exists (select from public.profiles where id = auth.uid()
        and organization_id = new.organization_id and role = 'coordinator')
    then raise exception 'Coordinator required for placement.'; end if;
    update public.foster_requests
        set status = case when foster_profile_id = new.current_foster_id then 'approved' else 'denied' end,
            resolved_by = auth.uid(), resolved_at = now(), automatic_resolution = true
        where organization_id = new.organization_id and status = 'pending'
        and ((tg_table_name = 'animal_groups' and group_id = new.id)
          or (tg_table_name = 'animals' and animal_id = new.id));
    return new;
end $$;
revoke all on function public.finish_direct_offers() from public, anon, authenticated;
create trigger finish_animal_offers after update of current_foster_id on public.animals
    for each row when (new.current_foster_id is not null and new.current_foster_id is distinct from old.current_foster_id)
    execute function public.finish_direct_offers();
create trigger finish_group_offers after update of current_foster_id on public.animal_groups
    for each row when (new.current_foster_id is not null and new.current_foster_id is distinct from old.current_foster_id)
    execute function public.finish_direct_offers();
