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

create function public.test_place(target text, previous text default null, notify boolean default true,
    tag boolean default true, version timestamptz default '2026-01-01Z', versions jsonb default null)
returns void language sql as $$
    select public.change_group_placement(
        md5('one')::uuid, md5('group')::uuid, md5(previous)::uuid, version,
        coalesce(versions,(select jsonb_object_agg(id, updated_at) from public.animals)),
        md5(target)::uuid, case when target is null then 'in_shelter' else 'in_foster' end,
        case when target is null then 'available_now' else 'not_visible' end,
        notify, case when target is null then '  Returned  ' end, tag);
$$;
set local role authenticated;
do $$
declare
    version timestamptz;
    versions jsonb;
    failure text;
begin
    assert not has_function_privilege('anon',
        'public.change_group_placement(uuid,uuid,uuid,timestamptz,jsonb,uuid,text,text,boolean,text,boolean)', 'execute');
    foreach failure in array array['foster','other'] loop
        perform set_config('test.uid',md5(failure),true);
        begin
            perform test_place('foster');
            assert false, 'invalid caller accepted';
        exception when raise_exception then assert sqlerrm like 'Only a coordinator%'; end;
    end loop;
    perform set_config('test.uid',md5('lead'),true);
    begin
        perform test_place('outside');
        assert false, 'cross-organization placement accepted';
    exception when raise_exception then assert sqlerrm like 'Choose a foster%'; end;
    begin
        perform test_place('neighbor');
        assert false, 'missing chat silently accepted';
    exception when raise_exception then assert sqlerrm like 'No chat%'; end;
    begin
        update animals set group_id = null where id = md5('b')::uuid;
        perform test_place('foster');
        assert false, 'inconsistent membership accepted';
    exception when raise_exception then assert sqlerrm like 'Review group%'; end;
    begin
        update animals set status = 'deceased' where id = md5('b')::uuid;
        perform test_place('foster');
        assert false, 'terminal status overwritten';
    exception when raise_exception then assert sqlerrm like 'Remove deceased%'; end;
    select jsonb_object_agg(id,updated_at) into versions from animals;
    begin
        update animals set status = 'medical_hold' where id = md5('b')::uuid;
        perform test_place('foster',versions => versions);
        assert false, 'stale member version accepted';
    exception when raise_exception then assert sqlerrm like 'Group members changed%'; end;

    foreach failure in array array['animals','messages','message_links'] loop
        perform set_config('test.fail',failure,true);
        begin
            perform test_place('foster');
            assert false, 'partial write accepted';
        exception when check_violation then assert failure <> 'animals';
            when raise_exception then assert sqlerrm like 'Could not update every%'; end;
        assert (select current_foster_id is null from animal_groups);
        assert (select count(*) from animals where current_foster_id is null and status='in_shelter') = 2;
        assert not exists(select from messages) and not exists(select from message_links);
    end loop;
    perform set_config('test.fail','',true);
    perform test_place('foster');
    assert (select current_foster_id = md5('foster')::uuid from animal_groups);
    assert (select count(*) from animals where current_foster_id = md5('foster')::uuid
        and status='in_foster' and foster_visibility='not_visible') = 2;
    assert (select count(*) from messages m join message_links l on l.message_id=m.id
        where m.conversation_id=md5('chat')::uuid and m.sender_id=md5('lead')::uuid
        and l.group_id=md5('group')::uuid and m.content like '%Kittens%') = 1;
    foreach failure in array array['foster','neighbor'] loop
        begin
            perform test_place(failure,notify => false);
            assert false, 'stale placement accepted';
        exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    end loop;
    select updated_at into version from animal_groups;
    perform set_config('test.fail','message_links',true);
    begin
        perform test_place(null,'foster',version => version);
        assert false, 'partial return accepted';
    exception when check_violation then null; end;
    assert (select current_foster_id = md5('foster')::uuid from animal_groups);
    assert (select count(*) from animals where current_foster_id = md5('foster')::uuid) = 2;
    assert (select count(*) from messages) = 1;
    perform set_config('test.fail','',true);
    perform test_place(null,'foster',tag => false,version => version);
    assert (select current_foster_id is null from animal_groups);
    assert (select count(*) from animals where current_foster_id is null
        and status='in_shelter' and foster_visibility='available_now') = 2;
    assert (select count(*) from messages where content='Returned' and conversation_id=md5('chat')::uuid) = 1;
    assert (select count(*) from message_links) = 1;
    begin
        perform test_place('foster');
        assert false, 'old assignment replayed after return';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    perform test_place('neighbor',notify => false,version => (select updated_at from animal_groups));
    assert (select count(*) from messages) = 2;
    perform test_place('lead','neighbor',version => (select updated_at from animal_groups));
    assert (select count(*) from messages where conversation_id=md5('team')::uuid) = 1;
    assert (select count(*) from animals where current_foster_id = md5('lead')::uuid) = 2;
end $$;
rollback;
