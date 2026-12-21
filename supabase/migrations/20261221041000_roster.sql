-- Edit only the selected animal records. Existing table privileges and RLS still apply.
create function public.edit_roster(
    p_org uuid, p_versions jsonb, p_stage text, p_priority boolean
) returns uuid[] language plpgsql security invoker set search_path = '' as $$
declare
    ids uuid[];
    pet public.animals;
    changed integer;
    expected integer;
begin
    if not exists (select from public.profiles where id = auth.uid()
        and organization_id = p_org and role = 'coordinator')
    then raise exception 'Coordinator access required.'; end if;
    if jsonb_typeof(p_versions) is distinct from 'object'
        or (p_priority is null and p_stage is null)
        or p_stage not in ('kitten','adult','senior','unknown')
    then raise exception 'Check the selected changes.'; end if;
    select array_agg(key::uuid order by key::uuid) into ids from jsonb_object_keys(p_versions) as key;
    if coalesce(cardinality(ids),0) not between 1 and 40
    then raise exception 'Select one to forty animals.'; end if;

    expected := 0;
    -- Lock in the same order as group edits. Never silently skip a stale,
    -- invisible or archived row, even if its requested value already matches.
    for pet in select * from public.animals where id = any(ids)
        and organization_id = p_org and archived_at is null order by id for update
    loop
        if pet.updated_at is null or pet.updated_at is distinct from
            (p_versions->>pet.id::text)::timestamptz
        then raise exception using errcode='PT409', message='Review the latest animals.'; end if;
        expected := expected + 1;
    end loop;
    if expected <> cardinality(ids)
    then raise exception using errcode='PT409', message='Review the latest animals.'; end if;

    update public.animals set
        life_stage = coalesce(p_stage, life_stage),
        priority = coalesce(p_priority, priority),
        updated_at = clock_timestamp()
    where organization_id = p_org and id = any(ids) and archived_at is null;
    get diagnostics changed = row_count;
    if changed <> expected then raise exception 'Could not update every animal.'; end if;
    return ids;
end $$;
revoke all on function public.edit_roster(uuid,jsonb,text,boolean) from public,anon;
grant execute on function public.edit_roster(uuid,jsonb,text,boolean) to authenticated;
