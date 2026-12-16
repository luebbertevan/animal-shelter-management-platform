-- Empty disposable database only. Includes the prior pilot RPCs and synthetic roles.
\ir request_fixture.sql
alter table animal_groups add column description text, add column created_by uuid,
    add column priority boolean, add column group_photos jsonb;
alter table animals add column created_by uuid, add column species text,
    add column sex_spay_neuter_status text, add column life_stage text;
grant insert on public.animal_groups, public.animals to authenticated;
\ir ../migrations/20261216160000_group_membership.sql

create function public.test_draft(members uuid[]) returns jsonb language sql as $$
    select jsonb_build_object('animal_ids', members, 'name', 'Litter', 'priority', false,
        'photos','[]'::jsonb, 'versions',(select jsonb_object_agg(id,updated_at) from public.animals))
$$;
create function public.test_save(draft jsonb, token text default 'attempt') returns uuid language sql as $$
    select public.save_group_membership(md5('one')::uuid,md5('dest')::uuid,md5(token)::uuid,draft)
$$;
