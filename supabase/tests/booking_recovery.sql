-- Synthetic, disposable database only. Includes the booking placement trigger.
\ir lifecycle_fixture.sql
\ir ../migrations/20261217221500_retry_booking.sql
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    lead uuid := md5('lead')::uuid;
    home uuid := md5('foster')::uuid;
    cat uuid := md5('a')::uuid;
    ticket uuid := md5('booking')::uuid;
    slot timestamptz := now() + interval '1 day';
    original appointments;
    receipt appointments;
begin
    assert not has_function_privilege('anon',
        'public.book_appointment(uuid,uuid,uuid,uuid,text,timestamptz,text,uuid)','execute');
    perform set_config('test.uid',home::text,true);
    begin
        perform book_appointment(ticket,org,lead,home,'surgery',slot,'Clinic',cat);
        assert false, 'foster booked as coordinator';
    exception when raise_exception then assert sqlerrm = 'Invalid appointment participants'; end;
    perform set_config('test.uid',lead::text,true);
    begin
        perform book_appointment(ticket,org,lead,md5('outside')::uuid,'supply_pickup',slot,'Office',null);
        assert false, 'cross-org participant';
    exception when raise_exception then assert sqlerrm = 'Invalid appointment participants'; end;
    begin
        perform book_appointment(ticket,org,lead,md5('neighbor')::uuid,'surgery',slot,'Clinic',cat);
        assert false, 'wrong household';
    exception when raise_exception then assert sqlerrm like 'Placement changed%'; end;
    begin
        perform book_appointment(ticket,org,lead,home,'surgery',slot,'Clinic',null);
        assert false, 'surgery without animal';
    exception when raise_exception then assert sqlerrm like 'Only surgery%'; end;
    original := book_appointment(ticket,org,lead,home,'surgery',slot,' Clinic ',cat);
    receipt := book_appointment(ticket,org,lead,home,'surgery',slot,'Clinic',cat);
    assert receipt = original and receipt.id = ticket and receipt.revision = 1;
    begin
        perform book_appointment(ticket,org,lead,home,'surgery',slot,'Office',cat);
        assert false, 'edited replay';
    exception when raise_exception then assert sqlerrm like 'Booking already%'; end;
    perform book_appointment(md5('pickup')::uuid,org,lead,home,'supply_pickup',slot,'Office',null);
    perform book_appointment(md5('dropoff')::uuid,org,lead,home,'supply_dropoff',slot,'Office',null);
    assert (select count(*) from appointments) = 3;
    perform set_config('test.uid',home::text,true);
    perform respond_to_appointment(ticket,1,'change_requested');
    perform set_config('test.uid',lead::text,true);
    begin
        perform book_appointment(ticket,org,lead,home,'surgery',slot,'Clinic',cat);
        assert false, 'replay cleared response';
    exception when raise_exception then assert sqlerrm like 'Booking already%'; end;
    receipt := schedule_appointment(home,'surgery',slot + interval '1 day','Clinic',cat,ticket,2);
    begin
        perform respond_to_appointment(ticket,2,'cancelled');
        assert false, 'stale prompt cancelled new time';
    exception when raise_exception then assert sqlerrm like 'Response unavailable%'; end;
    assert (select revision=3 and status='scheduled' from appointments where id=ticket);
    perform respond_to_appointment(ticket,3,'cancelled');
    begin
        perform book_appointment(ticket,org,lead,home,'surgery',slot,'Clinic',cat);
        assert false, 'reopened cancelled booking';
    exception when raise_exception then assert sqlerrm like 'Booking already%'; end;
    assert (select revision=4 and status='cancelled' from appointments where id=ticket);
end $$;
rollback;
