-- Synthetic two-role journey in one disposable transaction. Auth identities,
-- Storage metadata and legacy policy grants are stand-ins for isolated Supabase.
\ir lifecycle_fixture.sql
create schema storage;
create table storage.objects(bucket_id text, name text, owner_id text);
\ir ../migrations/20261216224500_foster_materials.sql
\ir ../migrations/20261224221000_foster_upload_receipt.sql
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
\ir ../migrations/20261220101500_household_offers.sql
\ir ../migrations/20261220160500_household_capacity.sql
\ir ../migrations/20261221041000_roster.sql
