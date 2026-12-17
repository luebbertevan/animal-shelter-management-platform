-- Run only in an empty disposable database. No hosted Auth or email delivery.
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role anon;
create schema auth;
create function auth.uid() returns uuid language sql stable as
$$ select current_setting('test.uid')::uuid $$;
grant usage on schema auth to authenticated;
create table auth.users (
    id uuid primary key, email text, email_confirmed_at timestamptz,
    raw_user_meta_data jsonb default '{}'
);
create table public.organizations(id uuid primary key);
create table public.profiles (
    id uuid primary key references auth.users, organization_id uuid references organizations,
    email text not null, role text not null, full_name text, availability boolean
);
create table public.conversations (
    organization_id uuid references organizations, type text,
    foster_profile_id uuid references profiles
);
-- Start with broad legacy grants to exercise restrictive policies.
grant all on profiles to anon, authenticated;
create policy legacy_open on profiles for all using (true) with check (true);
insert into organizations values (md5('one')::uuid), (md5('two')::uuid);
insert into auth.users(id, email, email_confirmed_at)
    select md5(person)::uuid, person || '@example.invalid', now()
    from unnest(array['lead','other','neighbor']) person;
insert into profiles(id, organization_id, email, role)
    select id, case when id = md5('other')::uuid then md5('two')::uuid else md5('one')::uuid end,
        email, case when id = md5('neighbor')::uuid then 'foster' else 'coordinator' end
    from auth.users;

\ir ../migrations/20261216041000_pilot_onboarding.sql

insert into pilot_foster_access(email,organization_id) values
    ('home@example.invalid', md5('one')::uuid), ('retry@example.invalid', md5('two')::uuid);
do $$
declare
    home uuid := md5('home')::uuid;
begin
    begin
        insert into auth.users values (home, 'unknown@example.invalid', now(), '{"role":"coordinator"}');
        raise exception 'Unexpected registration';
    exception when raise_exception then
        if sqlerrm <> 'Registration unavailable' then raise; end if;
    end;
    insert into auth.users values (home, 'Home@Example.invalid', null,
        jsonb_build_object('full_name','  Demo Home ', 'role','coordinator','organization_id',md5('two')));
    if exists (select from profiles where id = home) or exists (select from conversations)
        or exists (select from pilot_foster_access where claimed_by is not null)
        then raise exception 'Unconfirmed account provisioned'; end if;
    -- Withdrawing approval before the confirmation link is used must take effect.
    update pilot_foster_access set email = 'hold@example.invalid' where email = 'home@example.invalid';
    begin
        update auth.users set email_confirmed_at = now() where id = home;
        raise exception 'Confirmation accepted after withdrawal';
    exception when raise_exception then
        if sqlerrm <> 'Registration unavailable' then raise; end if;
    end;
    update pilot_foster_access set email = 'home@example.invalid' where email = 'hold@example.invalid';
    update auth.users set email_confirmed_at = now() where id = home;
    update auth.users set email_confirmed_at = now() where id = home;
    if not exists (select from profiles where id = home and role = 'foster'
        and organization_id = md5('one')::uuid and full_name = 'Demo Home'
        and email = 'home@example.invalid')
        or (select count(*) from conversations where type = 'foster_chat'
            and organization_id = md5('one')::uuid and foster_profile_id = home) <> 1
        then raise exception 'Incorrect profile or chat'; end if;
    begin
        insert into auth.users values (md5('duplicate')::uuid, 'home@example.invalid', now(), '{}');
        raise exception 'Approval reused';
    exception when raise_exception then
        if sqlerrm <> 'Registration unavailable' then raise; end if;
    end;
end $$;

-- A chat failure must roll back both account creation and the approval claim.
alter table conversations add constraint simulate_failure check (organization_id <> md5('two')::uuid);
do $$
begin
    begin
        insert into auth.users values (md5('retry')::uuid, 'retry@example.invalid', now(), '{}');
        raise exception 'Expected failure';
    exception when check_violation then null;
    end;
    if exists (select from profiles where id = md5('retry')::uuid)
        or exists (select from pilot_foster_access where claimed_by = md5('retry')::uuid)
        then raise exception 'Partial registration'; end if;
end $$;
alter table conversations drop constraint simulate_failure;
insert into auth.users values (md5('retry')::uuid, 'retry@example.invalid', now(), '{}');

set local role authenticated;
do $$
begin
    perform set_config('test.uid', md5('home'), true);
    if (select count(*) from profiles) <> 2 or exists (select from profiles
        where id not in (md5('lead')::uuid, auth.uid()))
        then raise exception 'Foster profile visibility'; end if;
    update profiles set full_name = 'Updated', availability = true where id = auth.uid();
    if not found then raise exception 'Own edits blocked'; end if;
    update profiles set full_name = 'Unexpected' where id <> auth.uid();
    if found then raise exception 'Edited another profile'; end if;
    begin
        update profiles set role = 'coordinator' where id = auth.uid();
        raise exception 'Role changed';
    exception when insufficient_privilege then null;
    end;
    begin
        update profiles set organization_id = md5('two')::uuid where id = auth.uid();
        raise exception 'Organization changed';
    exception when insufficient_privilege then null;
    end;
    if has_table_privilege('authenticated','pilot_foster_access','SELECT')
        or has_table_privilege('authenticated','pilot_foster_access','INSERT')
        or has_table_privilege('authenticated','profiles','INSERT')
        or has_table_privilege('authenticated','profiles','DELETE')
        or has_table_privilege('anon','profiles','SELECT')
        then raise exception 'Unexpected grant'; end if;
    perform set_config('test.uid', md5('lead'), true);
    if (select count(*) from profiles) <> 3
        or exists (select from profiles where organization_id <> md5('one')::uuid)
        then raise exception 'Coordinator profile visibility'; end if;
end $$;
\ir foster_phone.sql
rollback;
