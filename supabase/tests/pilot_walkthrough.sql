-- Synthetic two-role journey in one disposable transaction. Auth identities,
-- Storage metadata and legacy policy grants are stand-ins for isolated Supabase.
\ir lifecycle_fixture.sql
create schema storage;
create table storage.objects(bucket_id text, name text, owner_id text);
\ir ../migrations/20261216224500_foster_materials.sql
create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}');
alter table profiles add column availability boolean, add column phone_number text;
alter table conversations alter column id set default gen_random_uuid();
create policy synthetic_profile_read on profiles for select using (true);
\ir ../migrations/20261216041000_pilot_onboarding.sql
\ir ../migrations/20261217040000_foster_phone.sql
\ir ../migrations/20261217102000_reviewed_request.sql

\ir ../migrations/20261217221500_retry_booking.sql
\ir ../migrations/20261218041500_surgery_handoff.sql

insert into pilot_foster_access(email,organization_id) values ('pilot@example.invalid',md5('one')::uuid);
insert into auth.users(id,email) values (md5('pilot')::uuid,'pilot@example.invalid');
update auth.users set email_confirmed_at=now() where email='pilot@example.invalid';
insert into storage.objects values ('photos',md5('one')::uuid::text||'/animals/'||
    md5('bean')::uuid::text||'/photo.jpg',md5('pilot')::uuid::text);

set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    lead uuid := md5('lead')::uuid;
    home uuid := md5('pilot')::uuid;
    pair uuid := md5('litter')::uuid;
    bean uuid := md5('bean')::uuid;
    pea uuid := md5('pea')::uuid;
    req foster_requests;
    surgery appointments;
    pickup appointments;
    slot timestamptz := now()+interval '2 days';
    photo text := org::text||'/animals/'||bean::text||'/photo.jpg';
    stamp timestamptz;
    versions jsonb;
    draft jsonb;
    sent integer;
begin
    perform set_config('test.uid',home::text,true);
    perform save_foster_phone(home,org,null,'303-555-0100');
    perform set_config('test.uid',lead::text,true);
    if not exists(select from profiles where id=home and phone_number='303-555-0100')
    then raise exception 'Missing coordinator contact'; end if;
    draft := jsonb_build_object('animal_ids',array[bean,pea], 'priority',false,
        'versions','{}'::jsonb, 'name','Bean and Pea', 'photos','[]'::jsonb,
        'intake',jsonb_build_array(
            jsonb_build_object('id',bean,'name','Bean','status','in_shelter','foster_visibility','available_now'),
            jsonb_build_object('id',pea,'name','Pea','status','in_shelter','foster_visibility','available_now')));
    perform save_group_membership(org,pair,md5('intake')::uuid,draft);
    perform set_config('test.uid',home::text,true);
    perform submit_reviewed_request(org,home,null,pair,(select updated_at from animal_groups where id=pair),
        array[bean,pea],md5('pilot-request')::uuid,'Available for both');
    select * into strict req from foster_requests where submission_id=md5('pilot-request')::uuid;
    perform set_config('test.uid',lead::text,true);
    perform review_placement_request(org,req.id,lead,true,'Approved');
    if (select count(*) from animals where group_id=pair and current_foster_id=home and status='in_foster')<>2
        or (select count(*) from messages m join conversations c on c.id=m.conversation_id
            join message_links l on l.message_id=m.id where c.foster_profile_id=home
            and m.sender_id=lead and l.group_id=pair)<>1
    then raise exception 'Missing placement or approval notice'; end if;

    perform set_config('test.uid',home::text,true);
    perform save_foster_materials(bean,org,(select updated_at from animals where id=bean),
        'Playful','{}',array[photo]);
    perform set_config('test.uid',lead::text,true);
    if not exists(select from animals where id=bean and bio='Playful' and photos->0->>'url'=photo)
    then raise exception 'Missing adoption update'; end if;
    surgery := book_appointment(md5('surgery')::uuid,org,lead,home,'surgery',slot,'Clinic',bean);
    pickup := book_appointment(md5('pickup')::uuid,org,lead,home,'supply_pickup',slot+interval '2 hours','Office',null);
    perform set_config('test.uid',home::text,true);
    perform respond_to_appointment(surgery.id,surgery.revision,'confirmed');
    pickup := respond_to_appointment(pickup.id,pickup.revision,'change_requested');
    perform set_config('test.uid',lead::text,true);
    pickup := schedule_appointment(home,'supply_pickup',slot+interval '1 day','Office',null,pickup.id,pickup.revision);
    perform set_config('test.uid',home::text,true);
    begin
        perform respond_to_appointment(pickup.id,pickup.revision-1,'confirmed');
        raise exception 'Old time confirmed';
    exception when raise_exception then
        if sqlerrm not like 'Response unavailable%' then raise; end if;
    end;
    perform set_config('test.uid',lead::text,true);
    perform respond_to_appointment(pickup.id,pickup.revision,'cancelled');
    perform respond_to_appointment(surgery.id,surgery.revision+1,'cancelled');
    perform set_config('test.uid',home::text,true);
    if (select count(*) from appointments where status='cancelled')<>2
    then raise exception 'Cancellation missing'; end if;

    select updated_at into stamp from animals where id=bean;
    perform set_config('test.uid',lead::text,true);
    surgery := book_appointment(md5('handoff')::uuid,org,lead,home,'surgery',slot,'Original clinic',bean);
    select jsonb_object_agg(id,updated_at) into versions from animals where group_id=pair;
    perform change_group_placement(org,pair,home,(select updated_at from animal_groups where id=pair),
        versions,md5('neighbor')::uuid,'in_foster','not_visible',true,'Welcome',true);
    perform set_config('test.uid',home::text,true);
    if not exists(select from appointments where id=surgery.id and placement_review and revision=2)
    then raise exception 'Transfer did not flag the surgery'; end if;
    begin
        perform respond_to_appointment(surgery.id,2,'confirmed');
        raise exception 'Former foster confirmed the surgery';
    exception when raise_exception then
        if sqlerrm not like 'Response unavailable%' then raise; end if;
    end;
    perform set_config('test.uid',md5('neighbor'),true);
    if exists(select from appointments where id=surgery.id) then raise exception 'Old appointment exposed'; end if;
    perform set_config('test.uid',lead::text,true);
    perform respond_to_appointment(surgery.id,2,'cancelled');
    perform set_config('test.uid',home::text,true);
    begin
        perform save_foster_materials(bean,org,stamp,'Old draft','{}','{}');
        raise exception 'Old foster edited reassigned animal';
    exception when raise_exception then
        if sqlerrm not like 'Animal or placement changed%' then raise; end if;
    end;
    perform set_config('test.uid',lead::text,true);
    select count(*) into sent from messages;
    select jsonb_object_agg(id,updated_at) into versions from animals where group_id=pair;
    perform archive_animal_group(org,pair,(select updated_at from animal_groups where id=pair),versions,null);
    perform restore_archived_record(org,'group',pair,(select archived_at from list_record_archive(org,'group') where id=pair));
    if (select count(*) from messages)<>sent or not exists(select from animal_groups
        where id=pair and cardinality(animal_ids)=0 and current_foster_id is null)
        or (select count(*) from animals where id in (bean,pea) and group_id is null
            and current_foster_id=md5('neighbor')::uuid)<>2
        or not exists(select from animals where id=bean and bio='Playful' and photos->0->>'url'=photo)
    then raise exception 'History or newer placement changed'; end if;
    perform set_config('test.uid',md5('other'),true);
    if exists(select from profiles where id=home) or exists(select from appointments)
    then raise exception 'Cross-organization visibility'; end if;
end $$;
rollback;
