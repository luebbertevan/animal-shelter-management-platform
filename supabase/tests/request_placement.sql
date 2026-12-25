\ir request_fixture.sql
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    lead uuid := md5('lead')::uuid;
    home uuid := md5('foster')::uuid;
    next_home uuid := md5('neighbor')::uuid;
    solo uuid := md5('solo')::uuid;
    pair uuid := md5('group')::uuid;
    req public.foster_requests;
    result json;
    original timestamptz;
    versions jsonb;
    before_count integer;
begin
    perform set_config('test.uid',home::text,true);
    assert not has_table_privilege('authenticated','public.foster_requests','update');
    assert not has_function_privilege('authenticated',
        'public.resolve_placement_request(uuid,uuid,uuid,text,text)','execute');
    assert not has_function_privilege('anon','public.cancel_foster_request(uuid,uuid,text)','execute');
    begin
        perform public.create_foster_request(md5('two')::uuid,solo);
        assert false, 'wrong organization';
    exception when raise_exception then assert sqlerrm like 'Only a foster%'; end;
    begin
        perform public.change_animal_placement(org,solo,null,(select updated_at from animals where id=solo),
            next_home,'in_foster','not_visible',true,null,true);
        assert false, 'foster changed a placement';
    exception when raise_exception then assert sqlerrm like 'Only a coordinator%'; end;
    begin
        perform public.placement_notice(org,next_home,solo,null,'test',true);
        assert false, 'wrong household received a notice';
    exception when raise_exception then assert sqlerrm like 'Invalid notification%'; end;
    select updated_at into original from animals where id = solo;
    req := public.submit_placement_request(org,home,solo,null,'  Interested  ');
    assert req.previous_foster_visibility = 'available_future' and req.message = 'Interested';
    assert (select foster_visibility = 'foster_pending' from animals where id = solo);
    assert (select count(*) from messages where sender_id = home and content = 'Interested') = 1;
    begin
        perform public.approve_foster_request(org,req.id,home);
        assert false, 'foster approved request';
    exception when raise_exception then assert sqlerrm like 'Not authorized%'; end;
    perform set_config('test.uid',next_home::text,true);
    begin
        perform public.cancel_foster_request(org,req.id);
        assert false, 'cancelled another household request';
    exception when raise_exception then assert sqlerrm like 'Request is no longer%'; end;
    perform set_config('test.uid',lead::text,true);
    begin
        perform public.change_animal_placement(org,solo,null,original,next_home,
            'in_foster','not_visible',false,null,false);
        assert false, 'stale direct change';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    select updated_at into original from animals where id = solo;
    perform public.change_animal_placement(org,solo,null,original,next_home,
        'in_foster','not_visible',true,' Welcome ',true);
    begin
        perform public.approve_foster_request(org,req.id,lead);
        assert false, 'approval replaced a direct placement';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    perform set_config('test.uid',home::text,true);
    perform public.cancel_foster_request(org,req.id,'  Plans changed  ');
    assert (select current_foster_id = next_home and foster_visibility = 'not_visible' from animals where id = solo);
    assert (select count(*) from messages where content = 'Plans changed') = 1;
    perform set_config('test.uid',lead::text,true);
    select updated_at into original from animals where id = solo;
    select count(*) into before_count from messages;
    perform set_config('test.fail','message_links',true);
    begin
        perform public.change_animal_placement(org,solo,next_home,original,null,'in_shelter','available_now',true,null,true);
        assert false, 'partial return accepted';
    exception when check_violation then null; end;
    assert (select current_foster_id = next_home from animals where id = solo);
    assert (select count(*) from messages) = before_count;
    perform set_config('test.fail','',true);
    perform public.change_animal_placement(org,solo,next_home,original,null,'in_shelter','available_now',true,null,true);
    assert (select count(*) from messages where conversation_id = md5('otherchat')::uuid) = 2;
    perform set_config('test.uid',home::text,true);
    req := public.create_foster_request(org,solo);
    perform set_config('test.uid',lead::text,true);
    begin
        -- Returning to identical values cannot make the old request valid again.
        update animals set current_foster_id = next_home where id = solo;
        update animals set current_foster_id = null where id = solo;
        perform public.review_placement_request(org,req.id,lead,true,null);
        assert false, 'request revived by a placement round trip';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    update animals set name = 'Bean II' where id = solo;
    perform set_config('test.fail','messages',true);
    begin
        perform public.approve_foster_request(org,req.id,lead);
        assert false, 'message failed without rollback';
    exception when check_violation then null; end;
    assert (select status = 'pending' from foster_requests where id = req.id);
    assert (select current_foster_id is null from animals where id = solo);
    perform set_config('test.fail','',true);
    result := public.review_placement_request(org,req.id,lead,true,'  Approved  ');
    assert result #>> '{request,status}' = 'approved' and result #>> '{animal,name}' = 'Bean II';
    begin
        perform public.approve_foster_request(org,req.id,lead);
        assert false, 'approval replay';
    exception when raise_exception then assert sqlerrm like 'Request is no longer%'; end;
    assert (select count(*) from messages m join message_links l on m.id=l.message_id
        where content='Approved' and animal_id=solo and sender_id=lead) = 1;

    perform set_config('test.uid',home::text,true);
    req := public.create_foster_request(org,md5('a')::uuid);
    assert req.group_id=pair and req.animal_id is null;
    perform set_config('test.uid',lead::text,true);
    select jsonb_object_agg(id,updated_at) into versions from animals where group_id=pair;
    perform public.change_group_placement(org,pair,null,(select updated_at from animal_groups where id=pair),
        versions,next_home,'in_foster','not_visible',false,null,false);
    begin
        perform public.approve_foster_request(org,req.id,lead);
        assert false, 'stale group approval';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    perform public.review_placement_request(org,req.id,lead,false,null);
    assert (select count(*) from animals where group_id=pair and current_foster_id=next_home
        and foster_visibility='not_visible')=2;
    select jsonb_object_agg(id,updated_at) into versions from animals where group_id=pair;
    perform public.change_group_placement(org,pair,next_home,(select updated_at from animal_groups where id=pair),
        versions,null,'in_shelter','available_now',false,null,false);
    perform set_config('test.uid',home::text,true);
    req := public.create_foster_request(org,null,pair);
    perform public.cancel_foster_request(org,req.id);
    assert (select count(*) from animals where group_id=pair and foster_visibility='available_now')=2;
    req := public.create_foster_request(org,null,pair);
    perform set_config('test.uid',lead::text,true);
    begin
        update animals set group_id = null where id=md5('a')::uuid;
        perform public.approve_foster_request(org,req.id,lead);
        assert false, 'approval accepted changed membership';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    result := public.approve_foster_request(org,req.id,lead);
    assert result #>> '{group,animal_count}' = '2';
    assert (select count(*) from animals where group_id=pair and current_foster_id=home)=2;
    assert (select count(*) from messages m join message_links l on m.id=l.message_id
        where l.group_id=pair and m.content like '%has been assigned%')=1;
end $$;
rollback;
