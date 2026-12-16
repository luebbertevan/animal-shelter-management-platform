-- Synthetic roles and rows in an empty disposable database only.
\ir membership_fixture.sql
\ir ../migrations/20261215030000_appointments.sql
alter table public.animals add column primary_breed text, add column medical_needs text,
    add column behavioral_needs text, add column physical_characteristics text, add column bio text,
    add column priority boolean, add column date_of_birth timestamptz, add column photos jsonb;
create policy test_visible_animals on public.animals for all using (true) with check (true);
create policy test_visible_groups on public.animal_groups for all using (true) with check (true);
grant delete on public.animals, public.animal_groups to authenticated;
\ir ../migrations/20261216220000_record_lifecycle.sql
update animal_groups set current_foster_id=md5('foster')::uuid, group_photos='[{"url":"demo"}]';
update animals set current_foster_id=md5('foster')::uuid, status='in_foster',
    foster_visibility='not_visible', photos='[{"url":"demo"}]' where group_id is not null;

create function public.review_snapshot() returns jsonb language sql as $$
    select jsonb_build_object('group',g.updated_at,'versions',(
        select jsonb_object_agg(id,updated_at) from public.animals where group_id=g.id))
        from public.animal_groups g where g.id=md5('group')::uuid
$$;
create function public.test_edit(snapshot jsonb, fields jsonb, all_status boolean default false,
    all_visibility boolean default false, pet text default 'a')
returns uuid language sql as $$
    select public.review_animal_edit(md5('one')::uuid,md5(pet)::uuid,
        (snapshot->'versions'->>md5(pet)::uuid::text)::timestamptz,
        md5('group')::uuid,(snapshot->>'group')::timestamptz,snapshot->'versions',
        fields,all_status,all_visibility,false)
$$;
create function public.test_archive(snapshot jsonb, decision jsonb default null)
returns uuid language sql as $$
    select public.archive_animal_group(md5('one')::uuid,md5('group')::uuid,
        (snapshot->>'group')::timestamptz,snapshot->'versions',decision)
$$;
