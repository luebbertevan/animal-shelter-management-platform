-- Pilot only. Require email confirmation in Auth before enabling registration.
-- Pre-provision coordinators separately. Only trusted admins can approve a
-- foster email for a single organization. Existing profiles are left intact.
create table public.pilot_foster_access (
    email text primary key check (email = lower(btrim(email)) and email <> ''),
    organization_id uuid not null references public.organizations(id),
    claimed_by uuid unique references auth.users(id)
);
alter table public.pilot_foster_access enable row level security;
revoke all on public.pilot_foster_access from public, anon, authenticated;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
    approved public.pilot_foster_access%rowtype;
begin
    if exists (select from public.profiles where id = new.id) then
        return new;
    end if;

    select * into approved from public.pilot_foster_access
        where email = lower(btrim(new.email)) and claimed_by is null for update;
    if not found then
        raise exception 'Registration unavailable';
    end if;
    -- Recheck approval at confirmation. Unconfirmed accounts never get
    -- access, consume an approval, or create a conversation.
    if new.email_confirmed_at is null then return new; end if;

    update public.pilot_foster_access set claimed_by = new.id where email = approved.email;
    insert into public.profiles(id, email, role, organization_id, full_name)
        values (new.id, approved.email, 'foster', approved.organization_id,
            nullif(btrim(new.raw_user_meta_data->>'full_name'), ''));
    insert into public.conversations(organization_id, type, foster_profile_id)
        values (approved.organization_id, 'foster_chat', new.id);
    return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create or replace trigger on_auth_user_created after insert on auth.users
    for each row execute function public.handle_new_user();
create trigger pilot_email_confirmed after update of email_confirmed_at on auth.users
    for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
    execute function public.handle_new_user();

-- Bound existing permissive policies without recursive profile lookups.
create function public.pilot_profile_visible(org uuid, person uuid, kind text)
returns boolean language sql stable security definer set search_path = '' as $$
    select exists (
        select from public.profiles me where me.id = auth.uid()
            and me.organization_id = org
            and (me.role = 'coordinator' or me.id = person or kind = 'coordinator')
    )
$$;
revoke execute on function public.pilot_profile_visible(uuid, uuid, text) from public, anon;
grant execute on function public.pilot_profile_visible(uuid, uuid, text) to authenticated;

alter table public.profiles enable row level security;
revoke all on public.profiles from public, anon, authenticated;
grant select, update(full_name, availability) on public.profiles to authenticated;
create policy pilot_profile_read_bounds on public.profiles as restrictive for select
    to authenticated using (public.pilot_profile_visible(organization_id, id, role));
create policy pilot_profile_write_bounds on public.profiles as restrictive for update
    to authenticated using (id = auth.uid()) with check (id = auth.uid());
