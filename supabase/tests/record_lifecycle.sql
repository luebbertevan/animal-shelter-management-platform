\ir lifecycle_fixture.sql
insert into public.appointments(organization_id,foster_id,animal_id,kind,starts_at,location)
    values(md5('one')::uuid,md5('foster')::uuid,md5('b')::uuid,'surgery',now()+interval '1 day','Clinic');
insert into public.foster_requests(organization_id,foster_profile_id,animal_id,status,previous_foster_visibility)
    values(md5('one')::uuid,md5('neighbor')::uuid,md5('solo')::uuid,'pending','available_future');
do $$
begin
    begin
        insert into public.appointments(organization_id,foster_id,animal_id,kind,starts_at,location)
            values(md5('one')::uuid,md5('neighbor')::uuid,md5('b')::uuid,'surgery',now()+interval '1 day','Clinic');
        raise exception 'Booking for old placement succeeded';
    exception when raise_exception then
        if sqlerrm not like 'Placement changed%' then raise; end if;
    end;
end $$;
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    gid uuid := md5('group')::uuid;
    a uuid := md5('a')::uuid;
    b uuid := md5('b')::uuid;
    solo uuid := md5('solo')::uuid;
    home uuid := md5('foster')::uuid;
    snap jsonb := review_snapshot();
    choice jsonb := '{"status":"in_shelter","visibility":"available_now","notify":true,"tag":true}';
    stamp timestamptz;
begin
    perform set_config('test.uid',md5('foster'),true);
    begin
        perform test_archive(snap);
        raise exception 'Foster archived group';
    exception when raise_exception then
        if sqlerrm <> 'Coordinator access required.' then raise; end if;
    end;
    perform set_config('test.uid',md5('other'),true);
    begin
        perform test_edit(snap,'{"status":"deceased"}');
        raise exception 'Cross organization edit';
    exception when raise_exception then
        if sqlerrm <> 'Coordinator access required.' then raise; end if;
    end;
    perform set_config('test.uid',md5('lead'),true);
    if has_table_privilege('authenticated','animals','DELETE')
        or has_table_privilege('authenticated','animal_groups','DELETE')
    then raise exception 'Unexpected delete access'; end if;
    begin
        perform test_edit(snap,'{"status":"euthanized"}',false,false,'b');
        raise exception 'Overlooked appointment';
    exception when raise_exception then
        if sqlerrm not like 'Cancel the upcoming%' then raise; end if;
    end;
    begin
        perform review_animal_edit(org,solo,(select updated_at from animals where id=solo),
            null,null,'{}','{}',false,false,true);
        raise exception 'Overlooked pending request';
    exception when raise_exception then
        if sqlerrm not like 'Close the pending%' then raise; end if;
    end;
    -- Roll back this successful alternative so we can also exercise return.
    begin
        perform test_archive(snap);
        if exists(select from animal_groups where id=gid) or exists(select from messages)
            or (select count(*) from animals where id in (a,b) and current_foster_id=home
                and group_id is null and status='in_foster')<>2
        then raise exception 'Default archive disturbed placements'; end if;
        raise exception using errcode='ZX001', message='Reset fixture';
    exception when sqlstate 'ZX001' then null;
    end;
    perform test_edit(snap,'{"name":"Bean","status":"medical_hold","group_id":null,"current_foster_id":null}');
    if not exists(select from animals where id=a and name='Bean' and status='medical_hold'
        and current_foster_id=home and group_id=gid) or (select status from animals where id=b)<>'in_foster'
    then raise exception 'Unexpected field or scope change'; end if;
    begin
        perform test_archive(snap,choice);
        raise exception 'Stale member ignored';
    exception when raise_exception then
        if sqlerrm not like 'Group members changed%' then raise; end if;
    end;
    snap := review_snapshot();
    perform set_config('test.fail','animals',true);
    begin
        perform test_edit(snap,'{"status":"in_shelter"}',true);
        raise exception 'Partial status change';
    exception when raise_exception then
        if sqlerrm not like 'Could not update every%' then raise; end if;
    end;
    perform set_config('test.fail','',true);
    perform test_edit(snap,'{"status":"medical_hold","foster_visibility":"available_future"}',true,true);
    if (select count(*) from animals where group_id=gid and status='medical_hold'
        and foster_visibility='available_future')<>2 then raise exception 'Batch failed'; end if;
    snap := review_snapshot();
    perform set_config('test.fail','message_links',true);
    begin
        perform test_archive(snap,choice);
        raise exception 'Failed notice accepted';
    exception when check_violation then null;
    end;
    if exists(select from messages) or (select count(*) from animals where group_id=gid
        and current_foster_id=home)<>2 or review_snapshot() is distinct from snap
    then raise exception 'Partial archive'; end if;
    perform set_config('test.fail','',true);
    perform test_edit(snap,'{"status":"deceased"}');
    if not exists(select from animals where id=a and status='deceased' and group_id is null
        and current_foster_id is null and foster_visibility='not_visible' and photos->0->>'url'='demo')
        or (select animal_ids from animal_groups where id=gid)<>array[b]
    then raise exception 'Terminal status did not detach safely'; end if;
    snap := review_snapshot();
    perform test_archive(snap,choice);
    if exists(select from animal_groups where id=gid) or not exists(select from animals where id=b
        and current_foster_id is null and group_id is null and status='in_shelter')
        or (select count(*) from messages)<>1 or (select count(*) from message_links where animal_id=b)<>1
    then raise exception 'Archive or return failed'; end if;
    begin
        perform test_archive(snap,choice);
        raise exception 'Duplicate accepted';
    exception when raise_exception then
        if sqlerrm not like 'Group changed%' then raise; end if;
    end;
    select archived_at into stamp from list_record_archive(org,'group') where id=gid;
    perform set_config('test.uid',md5('foster'),true);
    if exists(select from list_record_archive(org,'group')) then raise exception 'Foster archive leak'; end if;
    perform set_config('test.uid',md5('lead'),true);
    update animals set current_foster_id=md5('neighbor')::uuid where id=b;
    perform restore_archived_record(org,'group',gid,stamp);
    if not exists(select from animal_groups where id=gid and cardinality(animal_ids)=0
        and group_photos->0->>'url'='demo' and current_foster_id is null)
        or not exists(select from animals where id=b and current_foster_id=md5('neighbor')::uuid)
        or (select count(*) from messages)<>1 then raise exception 'Restore affected a newer placement'; end if;
    perform review_animal_edit(org,a,(select updated_at from animals where id=a),
        null,null,'{}','{}',false,false,true);
    if exists(select from animals where id=a) then raise exception 'Archive still visible'; end if;
    select archived_at into stamp from list_record_archive(org,'animal') where id=a;
    begin
        perform restore_archived_record(org,'animal',a,stamp-interval '1 second');
        raise exception 'Stale restore accepted';
    exception when raise_exception then
        if sqlerrm not like 'Archive changed%' then raise; end if;
    end;
    perform restore_archived_record(org,'animal',a,stamp);
    if not exists(select from animals where id=a and photos->0->>'url'='demo'
        and status='deceased' and foster_visibility='not_visible') then raise exception 'Animal restore failed'; end if;
end $$;
rollback;
