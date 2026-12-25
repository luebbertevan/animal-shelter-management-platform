-- Empty disposable PostgreSQL only. The fixture opens the transaction.
\ir request_fixture.sql
\ir ../migrations/20261217102000_reviewed_request.sql
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    home uuid := md5('foster')::uuid;
    solo uuid := md5('solo')::uuid;
    pair uuid := md5('group')::uuid;
    ticket uuid := md5('ticket')::uuid;
    stamp timestamptz := (select updated_at from animals where id=solo);
    members uuid[] := (select animal_ids from animal_groups where id=pair);
    group_stamp timestamptz := (select updated_at from animal_groups where id=pair);
begin
    perform set_config('test.uid',md5('neighbor'),true);
    begin
        perform submit_reviewed_request(org,home,solo,null,stamp,array[solo],ticket,'Hi');
        raise exception 'Account mismatch accepted';
    exception when raise_exception then
        if sqlerrm not like 'Foster account changed%' then raise; end if;
    end;
    perform set_config('test.uid',home::text,true);
    begin
        perform submit_reviewed_request(org,home,null,pair,group_stamp,members[1:1],ticket,'Hi');
        raise exception 'Unreviewed group member accepted';
    exception when raise_exception then
        if sqlerrm not like 'Availability or membership%' then raise; end if;
    end;
    begin
        perform submit_reviewed_request(org,home,members[1],null,
            (select updated_at from animals where id=members[1]),members[1:1],ticket,'Hi');
        raise exception 'Solo request redirected to entire group';
    exception when raise_exception then
        if sqlerrm not like 'Availability or membership%' then raise; end if;
    end;
    begin
        perform submit_reviewed_request(org,home,solo,null,stamp-interval '1 day',array[solo],ticket,'Hi');
        raise exception 'Stale version accepted';
    exception when raise_exception then
        if sqlerrm not like 'Availability or membership%' then raise; end if;
    end;
    if exists(select from messages) or exists(select from foster_requests)
    then raise exception 'Invalid requests produced writes'; end if;
    perform submit_reviewed_request(org,home,solo,null,stamp,array[solo],ticket,' Hi ');
    perform submit_reviewed_request(org,home,solo,null,stamp,array[solo],ticket,'Hi');
    begin
        perform submit_reviewed_request(org,home,solo,null,stamp,array[solo],ticket,'Edited');
        raise exception 'Changed retry accepted';
    exception when raise_exception then
        if sqlerrm not like 'This request was already%' then raise; end if;
    end;
    perform submit_reviewed_request(org,home,null,pair,group_stamp,members,md5('second')::uuid,null);
    if (select count(*) from messages)<>2 or (select count(*) from message_links)<>2
        or (select count(*) from foster_requests where submission_id is not null)<>2
    then raise exception 'Incorrect request or notice count'; end if;
    perform cancel_foster_request(org,(select id from foster_requests where submission_id=ticket),'Changed plans');
    begin
        perform submit_reviewed_request(org,home,solo,null,stamp,array[solo],ticket,'Hi');
        raise exception 'Cancelled request revived';
    exception when raise_exception then
        if sqlerrm not like 'This request was already%' then raise; end if;
    end;
    if (select count(*) from messages)<>3 then raise exception 'Duplicate notice'; end if;
end $$;
rollback;
