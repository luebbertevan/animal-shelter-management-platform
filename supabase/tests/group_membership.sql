\ir membership_fixture.sql
set local role authenticated;
do $$
declare
    a uuid := md5('a')::uuid;
    b uuid := md5('b')::uuid;
    baby uuid := md5('baby')::uuid;
    home uuid := md5('foster')::uuid;
    dest uuid := md5('dest')::uuid;
    src uuid := md5('group')::uuid;
    draft jsonb;
    version timestamptz;
begin
    perform set_config('test.uid', md5('foster'), true);
    begin
        perform test_save(test_draft(array[a]));
        raise exception 'Foster saved membership';
    exception when raise_exception then
        if sqlerrm not like 'Only a coordinator%' then raise; end if;
    end;
    perform set_config('test.uid', md5('lead'), true);
    begin
        perform test_save(test_draft(array[a,a]));
        raise exception 'Duplicate accepted';
    exception when raise_exception then
        if sqlerrm not like 'Check the group%' then raise; end if;
    end;
    begin
        perform test_save(test_draft(array[a,md5('unknown')::uuid]));
        raise exception 'Missing member accepted';
    exception when raise_exception then
        if sqlerrm not like 'An animal is missing%' then raise; end if;
    end;
    perform set_config('test.uid', md5('other'), true);
    begin
        perform test_save(test_draft(array[a]));
        raise exception 'Other organization saved membership';
    exception when raise_exception then
        if sqlerrm not like 'Only a coordinator%' then raise; end if;
    end;
    perform set_config('test.uid', md5('lead'), true);
    begin
        perform test_save(test_draft(array[a,md5('solo')::uuid]));
        raise exception 'Mixed visibility accepted';
    exception when raise_exception then
        if sqlerrm not like 'Choose one visibility%' then raise; end if;
    end;
    draft := test_draft(array[b,baby]) || jsonb_build_object(
        'intake',jsonb_build_array(jsonb_build_object('id',baby,'status','in_shelter','foster_visibility','available_now')),
        'assignment',jsonb_build_object('foster',home,'status','in_foster','visibility','not_visible',
            'notify',true,'tag',true,'message','Pilot assignment'));
    perform set_config('test.fail','animals',true);
    begin
        perform test_save(draft);
        raise exception 'Skipped animal accepted';
    exception when raise_exception then
        if sqlerrm not like 'Could not update every%' then raise; end if;
    end;
    perform set_config('test.fail','message_links',true);
    begin
        perform test_save(draft);
        raise exception 'Failed link accepted';
    exception when check_violation then null;
    end;
    if exists(select from animal_groups where id = dest) or exists(select from animals where id = baby)
        or exists(select from messages) or (select animal_ids from animal_groups where id = src) <> array[a,b]
        or (select group_id from animals where id = b) <> src
    then raise exception 'Membership, intake or notice escaped rollback'; end if;
    perform set_config('test.fail','',true);
    perform test_save(draft);
    perform test_save(draft);
    if (select count(*) from animals where group_id = dest and current_foster_id = home) <> 2
        or (select animal_ids from animal_groups where id = src) <> array[a]
        or (select count(*) from messages) <> 1 or (select count(*) from message_links) <> 1
    then raise exception 'Incorrect move, assignment or repeated notification'; end if;
    begin
        perform test_save(draft || '{"name":"Other"}');
        raise exception 'Changed replay accepted';
    exception when raise_exception then
        if sqlerrm not like 'Group changed%' then raise; end if;
    end;
    select updated_at into version from animal_groups where id = dest;
    draft := test_draft(array[b,a]) || jsonb_build_object('updated_at',version, 'visibility','not_visible',
        'releases',jsonb_build_array(jsonb_build_object('ids',array[baby],'foster',home,
            'status','in_shelter','visibility','available_now','tag',true,'notify',true)));
    update animals set status = 'medical_hold' where id = a;
    begin
        perform test_save(draft,'edit');
        raise exception 'Stale selection accepted';
    exception when raise_exception then
        if sqlerrm not like 'An animal changed%' then raise; end if;
    end;
    draft := draft || test_draft(array[b,a]);
    perform set_config('test.fail','animals',true);
    begin
        perform test_save(draft,'edit');
        raise exception 'Partial edit committed';
    exception when raise_exception then
        if sqlerrm not like 'Could not update every%' then raise; end if;
    end;
    if (select current_foster_id from animals where id = baby) is distinct from home
        or (select count(*) from messages) <> 1 then raise exception 'Return escaped rollback'; end if;
    perform set_config('test.fail','',true);
    perform test_save(draft,'edit');
    perform test_save(draft,'edit');
    if exists(select from animals where id = baby and (group_id is not null or current_foster_id is not null))
        or (select count(*) from animals where group_id = dest and current_foster_id = home) <> 2
        or (select cardinality(animal_ids) from animal_groups where id = src) <> 0
        or (select count(*) from messages) <> 2 or (select count(*) from message_links where animal_id = baby) <> 1
    then raise exception 'Incorrect edit or return'; end if;
    begin
        perform test_save(draft,'stale');
        raise exception 'Stale group accepted';
    exception when raise_exception then
        if sqlerrm not like 'Group changed%' then raise; end if;
    end;
    perform test_save(test_draft(array[a]) || jsonb_build_object('updated_at',
        (select updated_at from animal_groups where id = dest)),'detach');
    if not exists(select from animals where id=b and current_foster_id=home and group_id is null)
    then raise exception 'Remove only changed individual placement'; end if;
    draft := test_draft(array[a,b]) || jsonb_build_object('updated_at',
        (select updated_at from animal_groups where id = dest),
        'assignment',jsonb_build_object('foster',home,'notify',true,'tag',true,'message','Updated members'));
    perform test_save(draft,'rejoin');
    perform test_save(draft,'rejoin');
    if (select count(*) from messages where content = 'Updated members') <> 1
        or (select count(*) from message_links where group_id = dest) <> 2
    then raise exception 'Expected one linked update to the existing foster'; end if;
end $$;
rollback;
