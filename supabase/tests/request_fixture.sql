-- Only in a disposable, empty PostgreSQL database. Start the same synthetic
-- transaction as the direct group placement tests and add request tables.
\ir placement_fixture.sql
alter table public.animals add column name text;
alter table public.message_links add column animal_id uuid;
create table public.organizations(id uuid primary key);
insert into organizations values(md5('one')::uuid),(md5('two')::uuid);
create function public.update_updated_at_column() returns trigger language plpgsql as $$
begin new.updated_at := clock_timestamp(); return new; end $$;
\ir ../migrations/20260127120000_create_foster_requests_table.sql
-- Seed only the prior request signatures on this synthetic schema so
-- PostgreSQL also checks replacement compatibility.
\ir ../migrations/20260128120000_foster_request_rpcs.sql
\ir ../migrations/20260129123000_fix_foster_request_rpcs_unassigned_record.sql
grant select,insert,update on public.foster_requests to authenticated;
insert into animals(id,organization_id,name,status,foster_visibility)
    values(md5('solo')::uuid,md5('one')::uuid,'Bean','in_shelter','available_future');
insert into conversations values(md5('otherchat')::uuid,md5('one')::uuid,'foster_chat',md5('neighbor')::uuid);
\ir ../migrations/20261215220000_request_placement.sql
