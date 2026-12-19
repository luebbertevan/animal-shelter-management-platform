-- Run only in an empty disposable Postgres database. No Supabase secrets required.
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role anon;
create schema auth;
create function auth.uid() returns uuid language sql stable as
$$ select current_setting('test.uid')::uuid $$;
grant usage on schema auth to authenticated;
create table public.organizations(id uuid primary key);
create table public.profiles(id uuid primary key, organization_id uuid, role text);
create table public.animals(id uuid primary key, organization_id uuid, current_foster_id uuid);
grant select on public.profiles to authenticated;
\ir ../migrations/20261215030000_appointments.sql

insert into organizations values (md5('one')::uuid), (md5('two')::uuid);
insert into profiles select md5(person)::uuid, md5(org)::uuid, role from (values
    ('lead','one','coordinator'), ('other_lead','two','coordinator'),
    ('foster','one','foster'), ('neighbor','one','foster'), ('outsider','two','foster')
) as people(person,org,role);
insert into animals values (md5('cat')::uuid,md5('one')::uuid,md5('foster')::uuid);

set local role authenticated;
do $$
declare
    f uuid := md5('foster')::uuid;
    cat uuid := md5('cat')::uuid;
    slot timestamptz := now() + interval '2 days';
    appt appointments;
begin
    perform set_config('test.uid',md5('lead'),true);
    select * into appt from schedule_appointment(f,'surgery',slot,'Clinic',cat);
    perform schedule_appointment(f,'supply_pickup',slot,'Office');
    perform schedule_appointment(f,'supply_dropoff',slot,'Library');
    assert (select count(*) from appointments) = 3;
    begin
        perform schedule_appointment(md5('outsider')::uuid,'supply_pickup',slot,'Office');
        raise exception using errcode='XX000', message='cross-organization booking accepted';
    exception when raise_exception then null; end;
    begin
        perform schedule_appointment(md5('neighbor')::uuid,'surgery',slot,'Clinic',cat);
        raise exception using errcode='XX000', message='wrong placement accepted';
    exception when raise_exception then null; end;
    begin
        perform schedule_appointment(f,'surgery',slot,'Clinic');
        raise exception 'missing animal accepted';
    exception when check_violation then null; end;
    perform set_config('test.uid',md5('other_lead'),true);
    assert not exists(select from appointments);
    begin
        perform respond_to_appointment(appt.id,1,'cancelled');
        raise exception using errcode='XX000', message='cross-organization cancellation accepted';
    exception when raise_exception then null; end;
    perform set_config('test.uid',md5('neighbor'),true);
    assert not exists(select from appointments);
    begin
        perform respond_to_appointment(appt.id,1,'confirmed');
        raise exception using errcode='XX000', message='unrelated foster confirmed';
    exception when raise_exception then null; end;
    perform set_config('test.uid',f::text,true);
    assert (select count(*) from appointments) = 3;
    begin
        update appointments set location = 'Changed';
        raise exception 'direct update accepted';
    exception when insufficient_privilege then null; end;
    begin
        perform schedule_appointment(f,'supply_pickup',slot,'Office');
        raise exception using errcode='XX000', message='foster booked directly';
    exception when raise_exception then null; end;
    perform respond_to_appointment(appt.id,1,'confirmed');
    perform respond_to_appointment(appt.id,2,'change_requested');
    perform set_config('test.uid',md5('lead'),true);
    perform schedule_appointment(f,'surgery',slot + interval '1 day','Clinic',cat,appt.id,3);
    perform set_config('test.uid',f::text,true);
    assert (select status from appointments where id = appt.id) = 'scheduled';
    begin
        perform respond_to_appointment(appt.id,3,'confirmed');
        raise exception using errcode='XX000', message='stale confirmation accepted';
    exception when raise_exception then null; end;
    perform respond_to_appointment(appt.id,4,'confirmed');
    perform set_config('test.uid',md5('lead'),true);
    perform respond_to_appointment(appt.id,5,'cancelled');
    perform set_config('test.uid',f::text,true);
    assert (select status from appointments where id = appt.id) = 'cancelled';
    begin
        perform respond_to_appointment(appt.id,6,'confirmed');
        raise exception using errcode='XX000', message='cancelled appointment reopened';
    exception when raise_exception then null; end;
end;
$$;
rollback;
