-- Only for an empty disposable database.
\ir placement_fixture.sql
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
