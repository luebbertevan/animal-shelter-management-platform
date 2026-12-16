-- Pilot archives retain the record, photos, and historical foreign keys.
-- Active lists/detail pages use existing RLS plus this restrictive boundary.
alter table public.animals add column archived_at timestamptz;
alter table public.animal_groups add column archived_at timestamptz;
alter table public.animals enable row level security;
alter table public.animal_groups enable row level security;
create policy active_animals on public.animals as restrictive for all to authenticated, anon
    using (archived_at is null) with check (archived_at is null);
create policy active_groups on public.animal_groups as restrictive for all to authenticated, anon
    using (archived_at is null) with check (archived_at is null);
revoke delete on public.animals, public.animal_groups from public, anon, authenticated;

-- Recheck after obtaining the same animal lock as the editor. A booking
-- that waited on removal cannot use the old placement. Keep response and
-- cancellation available for historical appointments after a transfer.
create function public.check_booking_placement() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
    if new.animal_id is not null then
        perform 1 from public.animals where id = new.animal_id
            and organization_id = new.organization_id and archived_at is null
            and current_foster_id = new.foster_id and status not in ('deceased','euthanized')
            for share;
        if not found then raise exception 'Placement changed. Refresh before scheduling.'; end if;
    end if;
    return new;
end $$;
revoke all on function public.check_booking_placement() from public,anon,authenticated;
create trigger booking_placement before insert or update of starts_at, animal_id, foster_id
    on public.appointments for each row execute function public.check_booking_placement();

-- Called only from the scoped functions below. Always lock group first, then
-- animals in UUID order, as in the placement and membership functions.
create function public.lock_editor_group(org uuid, gid uuid, stamp timestamptz, versions jsonb)
returns public.animal_groups language plpgsql security invoker set search_path = '' as $$
declare
    g public.animal_groups;
    pet public.animals;
    count_seen integer := 0;
begin
    select * into g from public.animal_groups where id = gid and organization_id = org
        and archived_at is null for update;
    if not found or stamp is null or g.updated_at is distinct from stamp
        or jsonb_typeof(versions) is distinct from 'object'
        or (select count(*) from jsonb_object_keys(versions)) <> cardinality(g.animal_ids)
    then raise exception 'Group changed. Refresh and review the group.'; end if;
    for pet in select * from public.animals where group_id = gid order by id for update loop
        if pet.organization_id is distinct from org or pet.archived_at is not null
            or (pet.id = any(g.animal_ids)) is not true or pet.updated_at is null
            or pet.updated_at is distinct from (versions->>pet.id::text)::timestamptz
            or pet.current_foster_id is distinct from g.current_foster_id
        then raise exception 'Group members changed. Refresh and review placement.'; end if;
        count_seen := count_seen + 1;
    end loop;
    if count_seen <> cardinality(g.animal_ids) or exists (
        select from public.animal_groups where id <> gid and animal_ids && g.animal_ids
    ) then raise exception 'Group links disagree. Review membership before continuing.'; end if;
    return g;
end $$;
revoke all on function public.lock_editor_group(uuid,uuid,timestamptz,jsonb) from public,anon,authenticated;

-- Only explicitly editable fields are copied. Assignment, scope, and membership
-- cannot be supplied via the field payload. A null fields payload is never a save.
create function public.review_animal_edit(
    p_org uuid, p_id uuid, p_version timestamptz, p_group uuid, p_group_version timestamptz,
    p_versions jsonb, p_fields jsonb, p_all_status boolean, p_all_visibility boolean, p_archive boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    pet public.animals;
    changes public.animals;
    g public.animal_groups;
    terminal boolean;
    detach boolean;
    affected integer;
begin
    if not exists (select from public.profiles where id = auth.uid() and organization_id = p_org
        and role = 'coordinator')
    then raise exception 'Coordinator access required.'; end if;
    if p_group is not null then
        g := public.lock_editor_group(p_org, p_group, p_group_version, p_versions);
    end if;
    select * into pet from public.animals where id = p_id and organization_id = p_org
        and archived_at is null for update;
    if not found or p_version is null or pet.updated_at is distinct from p_version
        or pet.group_id is distinct from p_group
        or (p_group is null and exists(select from public.animal_groups where p_id = any(animal_ids)))
    then raise exception 'Animal changed. Refresh and review the latest placement.'; end if;
    if p_archive is null or p_all_status is null or p_all_visibility is null
        or jsonb_typeof(p_fields) is distinct from 'object'
    then raise exception 'Invalid edit options.'; end if;

    if p_archive then
        if pet.current_foster_id is not null then
            raise exception 'Return this animal from foster care before archiving.';
        end if;
        changes := pet;
    else
        select * into changes from jsonb_populate_record(pet, p_fields);
    end if;
    terminal := changes.status in ('deceased','euthanized');
    detach := terminal or p_archive;
    if changes.status is null or changes.foster_visibility is null
        or ((p_all_status or p_all_visibility) and (detach or p_group is null))
    then raise exception 'Review status and visibility before saving.'; end if;
    if detach and exists (select from public.foster_requests where organization_id = p_org
        and status = 'pending' and (animal_id = p_id or group_id = p_group))
    then raise exception 'Close the pending foster request before removing this animal.'; end if;
    if detach and exists (select from public.appointments where organization_id = p_org
        and animal_id = p_id and starts_at > now() and status <> 'cancelled')
    then raise exception 'Cancel the upcoming appointment before removing this animal.'; end if;

    if p_group is not null and detach then
        update public.animal_groups set animal_ids = array_remove(animal_ids,p_id),
            current_foster_id = case when cardinality(animal_ids) = 1 then null else current_foster_id end
            where id = p_group and organization_id = p_org;
        if not found then raise exception 'Could not detach the animal.'; end if;
    elsif p_all_status or p_all_visibility then
        update public.animals set status = case when p_all_status then changes.status else status end,
            foster_visibility = case when p_all_visibility then changes.foster_visibility else foster_visibility end
            where organization_id = p_org and group_id = p_group and id <> p_id;
        get diagnostics affected = row_count;
        if affected <> cardinality(g.animal_ids)-1 then raise exception 'Could not update every member.'; end if;
    end if;
    update public.animals set name = changes.name, date_of_birth = changes.date_of_birth,
        sex_spay_neuter_status = changes.sex_spay_neuter_status, life_stage = changes.life_stage,
        primary_breed = changes.primary_breed, physical_characteristics = changes.physical_characteristics,
        medical_needs = changes.medical_needs, behavioral_needs = changes.behavioral_needs,
        bio = changes.bio, priority = changes.priority, photos = changes.photos,
        status = changes.status, archived_at = case when p_archive then clock_timestamp() end,
        current_foster_id = case when not detach then pet.current_foster_id end,
        group_id = case when not detach then pet.group_id end,
        foster_visibility = case when detach then 'not_visible' else changes.foster_visibility end
        where id = p_id and organization_id = p_org;
    if not found then raise exception 'Could not save the reviewed animal.'; end if;
    if not detach and p_group is not null and exists(select from public.animals
        where group_id = p_group and foster_visibility is distinct from changes.foster_visibility)
    then raise exception 'Choose one visibility for the group.'; end if;
    return p_id;
end $$;
revoke all on function public.review_animal_edit(uuid,uuid,timestamptz,uuid,timestamptz,jsonb,jsonb,boolean,boolean,boolean) from public,anon;
grant execute on function public.review_animal_edit(uuid,uuid,timestamptz,uuid,timestamptz,jsonb,jsonb,boolean,boolean,boolean) to authenticated;

-- Reuse the tested removal path. Optional return notices link the individual
-- animals since the group will no longer be visible after this transaction.
create function public.archive_animal_group(
    p_org uuid, p_id uuid, p_version timestamptz, p_versions jsonb, p_return jsonb
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    g public.animal_groups;
    releases jsonb := '[]';
begin
    if not exists(select from public.profiles where id = auth.uid()
        and organization_id = p_org and role = 'coordinator')
    then raise exception 'Coordinator access required.'; end if;
    g := public.lock_editor_group(p_org, p_id, p_version, p_versions);
    if exists (select from public.foster_requests where organization_id = p_org
        and status = 'pending' and (group_id = p_id or animal_id = any(g.animal_ids)))
    then raise exception 'Close pending foster requests before archiving the group.'; end if;
    if p_return is not null then
        if g.current_foster_id is null or cardinality(g.animal_ids) = 0
            or (p_return->>'status') is null or p_return->>'status' not in
                ('in_shelter','medical_hold','transferring','adopted')
            or (p_return->>'visibility') is null or p_return->>'visibility' not in
                ('available_now','available_future','not_visible')
            or jsonb_typeof(p_return->'notify') is distinct from 'boolean'
            or jsonb_typeof(p_return->'tag') is distinct from 'boolean'
        then raise exception 'Review the group return options.'; end if;
        releases := jsonb_build_array(p_return || jsonb_build_object('ids',g.animal_ids,'foster',g.current_foster_id));
    end if;
    perform public.save_group_membership(p_org,p_id,gen_random_uuid(),jsonb_build_object(
        'updated_at',g.updated_at, 'versions',p_versions, 'name',g.name, 'description',g.description,
        'photos',coalesce(g.group_photos,'[]'), 'priority',coalesce(g.priority,false),
        'animal_ids','[]'::jsonb, 'releases',releases));
    update public.animal_groups set archived_at = clock_timestamp(), current_foster_id = null
        where id = p_id and organization_id = p_org and cardinality(animal_ids) = 0;
    if not found then raise exception 'Could not archive the group.'; end if;
    return p_id;
end $$;
revoke all on function public.archive_animal_group(uuid,uuid,timestamptz,jsonb,jsonb) from public,anon;
grant execute on function public.archive_animal_group(uuid,uuid,timestamptz,jsonb,jsonb) to authenticated;

create function public.list_record_archive(p_org uuid, p_kind text)
returns table(id uuid, name text, archived_at timestamptz)
language sql stable security definer set search_path = '' as $$
    select r.id,r.name,r.archived_at from (
        select a.id,a.name,a.archived_at from public.animals a
            where p_kind='animal' and a.organization_id=p_org and a.archived_at is not null
        union all
        select g.id,g.name,g.archived_at from public.animal_groups g
            where p_kind='group' and g.organization_id=p_org and g.archived_at is not null
    ) r where exists (select from public.profiles p where p.id=auth.uid()
        and p.role='coordinator' and p.organization_id=p_org)
    order by r.archived_at desc, r.id
$$;
revoke all on function public.list_record_archive(uuid,text) from public,anon;
grant execute on function public.list_record_archive(uuid,text) to authenticated;

-- Restore only the inactive record. Never reattach or reassign an animal
-- based on an old snapshot, reopen availability, or resend a notice.
create function public.restore_archived_record(p_org uuid,p_kind text,p_id uuid,p_archived_at timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
    if not exists(select from public.profiles where id=auth.uid() and organization_id=p_org and role='coordinator')
    then raise exception 'Coordinator access required.'; end if;
    if p_kind='animal' then
        update public.animals set archived_at=null where id=p_id and organization_id=p_org
            and archived_at=p_archived_at and group_id is null and current_foster_id is null;
    elsif p_kind='group' then
        update public.animal_groups set archived_at=null where id=p_id and organization_id=p_org
            and archived_at=p_archived_at and cardinality(animal_ids)=0 and current_foster_id is null;
    else raise exception 'Unknown record type.';
    end if;
    if not found then raise exception 'Archive changed. Refresh the list before restoring.'; end if;
    return p_id;
end $$;
revoke all on function public.restore_archived_record(uuid,text,uuid,timestamptz) from public,anon;
grant execute on function public.restore_archived_record(uuid,text,uuid,timestamptz) to authenticated;
