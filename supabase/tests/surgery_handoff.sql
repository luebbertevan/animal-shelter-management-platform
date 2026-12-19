-- Empty disposable PostgreSQL only. Exercise the real placement and schedule
-- entry points with synthetic actors, including a mismatch before migration.
\ir lifecycle_fixture.sql
\ir ../migrations/20261217221500_retry_booking.sql
insert into appointments (id,organization_id,animal_id,foster_id,kind,starts_at,location)
    select md5(label)::uuid, md5('one')::uuid, md5('a')::uuid, md5('foster')::uuid,
        'surgery', now()+delta, 'Clinic' from (values
        ('existing', interval '2 days'), ('past',interval '-1 day')) as cases(label,delta);
update animals set current_foster_id=null where id=md5('a')::uuid;
\ir ../migrations/20261218041500_surgery_handoff.sql
update animals set current_foster_id=md5('foster')::uuid where id=md5('a')::uuid;

set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    lead uuid := md5('lead')::uuid;
    home uuid := md5('foster')::uuid;
    neighbor uuid := md5('neighbor')::uuid;
    pet uuid := md5('solo')::uuid;
    slot timestamptz := now()+interval '4 days';
    visit appointments;
    other_visit appointments;
    delivery appointments;
begin
    perform set_config('test.uid',lead::text,true);
    assert (select placement_review and revision=2 from appointments where id=md5('existing')::uuid);
    assert (select not placement_review and revision=1 from appointments where id=md5('past')::uuid);
    perform change_animal_placement(org,pet,null,(select updated_at from animals where id=pet),
        home,'in_foster','not_visible',false,null,false);
    visit := book_appointment(md5('visit')::uuid,org,lead,home,'surgery',slot,'Original clinic',pet);
    delivery := book_appointment(md5('delivery')::uuid,org,lead,home,'supply_dropoff',slot,'Office',null);
    other_visit := book_appointment(md5('cancelled')::uuid,org,lead,home,'surgery',slot,'Office',pet);
    perform respond_to_appointment(other_visit.id,1,'cancelled');
    perform set_config('test.uid',home::text,true);
    perform respond_to_appointment(visit.id,1,'confirmed');
    perform set_config('test.uid',lead::text,true);
    -- Photo, bio and name edits must not invalidate appointments.
    update animals set name='Bean' where id=pet;
    assert (select not placement_review and revision=2 from appointments where id=visit.id);
    perform change_animal_placement(org,pet,home,(select updated_at from animals where id=pet),
        null,'in_shelter','available_now',false,null,false);
    assert (select placement_review and revision=3 and foster_id=home and status='confirmed'
        from appointments where id=visit.id);
    assert (select not placement_review and revision=2 from appointments where id=other_visit.id);
    assert (select not placement_review and revision=1 from appointments where id=delivery.id);
    perform change_animal_placement(org,pet,null,(select updated_at from animals where id=pet),
        home,'in_foster','not_visible',false,null,false);
    begin
        perform schedule_appointment(home,'surgery',slot,'Moved',pet,visit.id,3);
        assert false, 'return to same foster revived the booking';
    exception when raise_exception then assert sqlerrm like 'Refresh the agenda%'; end;
    perform change_animal_placement(org,pet,home,(select updated_at from animals where id=pet),
        neighbor,'in_foster','not_visible',false,null,false);
    perform set_config('test.uid',home::text,true);
    begin
        perform respond_to_appointment(visit.id,3,'change_requested');
        assert false, 'previous participant changed a flagged appointment';
    exception when raise_exception then assert sqlerrm like 'Response unavailable%'; end;
    perform respond_to_appointment(delivery.id,1,'confirmed');
    perform set_config('test.uid',neighbor::text,true);
    assert not exists(select from appointments);
    begin
        perform respond_to_appointment(visit.id,3,'change_requested');
        assert false, 'new household acted on previous appointment';
    exception when raise_exception then assert sqlerrm like 'Response unavailable%'; end;
    perform set_config('test.uid',lead::text,true);
    perform respond_to_appointment(visit.id,3,'cancelled');
    other_visit := book_appointment(md5('rebook')::uuid,org,lead,neighbor,'surgery',slot,'New clinic',pet);
    perform set_config('test.uid',home::text,true);
    assert not exists(select from appointments where id=other_visit.id);
    assert (select status='cancelled' and location='Original clinic' from appointments where id=visit.id);
    perform set_config('test.uid',neighbor::text,true);
    assert (select count(*) from appointments)=1;
    perform respond_to_appointment(other_visit.id,1,'confirmed');
    perform set_config('test.uid',md5('other'),true);
    assert not exists(select from appointments);
end $$;
rollback;
