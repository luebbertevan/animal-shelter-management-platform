-- Only for an empty disposable PostgreSQL database. Roll back the entire fixture.
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role anon;
create schema auth;
create function auth.uid() returns uuid language sql stable as
$$ select current_setting('test.uid')::uuid $$;
grant usage on schema auth to authenticated;
create table public.profiles(id uuid primary key, organization_id uuid, role text, full_name text, email text);
create table public.animal_groups(id uuid primary key, organization_id uuid, name text,
    animal_ids uuid[], current_foster_id uuid, updated_at timestamptz default '2026-01-01Z');
create table public.animals(id uuid primary key, organization_id uuid, group_id uuid,
    current_foster_id uuid, status text, foster_visibility text, updated_at timestamptz default '2026-01-01Z');
create table public.conversations(id uuid primary key, organization_id uuid, type text, foster_profile_id uuid);
create table public.messages(id uuid primary key default gen_random_uuid(), conversation_id uuid,
    sender_id uuid, content text);
create table public.message_links(message_id uuid references public.messages, group_id uuid);
grant select on all tables in schema public to authenticated;
grant update on public.animal_groups, public.animals to authenticated;
grant insert on public.messages, public.message_links to authenticated;

create function public.test_write() returns trigger language plpgsql as $$
begin
    if current_setting('test.fail',true) = tg_table_name then
        if tg_table_name = 'animals' then
            if new.id = md5('b')::uuid then return null; end if;
        else
            raise check_violation;
        end if;
    end if;
    if tg_op = 'UPDATE' then new.updated_at := clock_timestamp(); end if;
    return new;
end $$;
create trigger stamp before update on animal_groups for each row execute function test_write();
create trigger stamp before update on animals for each row execute function test_write();
create trigger interrupt before insert on messages for each row execute function test_write();
create trigger interrupt before insert on message_links for each row execute function test_write();

\ir ../migrations/20261215160000_group_placement.sql
insert into profiles select md5(person)::uuid, md5(org)::uuid, role, person, null from (values
    ('lead','one','coordinator'), ('other','two','coordinator'), ('outside','two','foster'),
    ('foster','one','foster'), ('neighbor','one','foster')
) as people(person,org,role);
insert into animal_groups(id,organization_id,name,animal_ids) values
    (md5('group')::uuid,md5('one')::uuid,'Kittens',array[md5('a')::uuid,md5('b')::uuid]);
insert into animals(id,organization_id,group_id,status,foster_visibility)
    select unnest(animal_ids),organization_id,id,'in_shelter','available_now' from animal_groups;
insert into conversations values
    (md5('chat')::uuid,md5('one')::uuid,'foster_chat',md5('foster')::uuid),
    (md5('team')::uuid,md5('one')::uuid,'coordinator_group',null);

