-- Appointments retain the original participant even if placement changes.
create table public.appointments (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id),
    foster_id uuid not null references public.profiles(id),
    animal_id uuid references public.animals(id),
    kind text not null check (kind in ('surgery', 'supply_pickup', 'supply_dropoff')),
    starts_at timestamptz not null check (isfinite(starts_at)),
    location text not null check (length(trim(location)) between 1 and 250),
    status text not null default 'scheduled'
        check (status in ('scheduled','confirmed','change_requested','cancelled')),
    revision integer not null default 1,
    check (kind <> 'surgery' or animal_id is not null)
);

create index appointments_agenda on public.appointments (organization_id, starts_at);
create index appointments_foster on public.appointments (foster_id, starts_at);
alter table public.appointments enable row level security;
revoke all on public.appointments from public, anon, authenticated;
grant select on public.appointments to authenticated;

create policy appointment_agenda on public.appointments for select to authenticated
using (exists (
    select 1 from public.profiles p where p.id = (select auth.uid())
    and p.organization_id = appointments.organization_id
    and (p.role = 'coordinator' or p.id = appointments.foster_id)
));

-- The client sends the revision it saw. A stale response cannot confirm a new time.
create function public.schedule_appointment(
    p_foster_id uuid, p_kind text, p_starts_at timestamptz, p_location text,
    p_animal_id uuid default null, p_id uuid default null, p_revision integer default null
) returns public.appointments
language plpgsql security definer set search_path = '' as $$
declare
    org uuid;
    result public.appointments;
begin
    select organization_id into org from public.profiles
        where id = auth.uid() and role = 'coordinator';
    if org is null or not exists (select 1 from public.profiles
        where id = p_foster_id and organization_id = org and role = 'foster') then
        raise exception 'Invalid appointment participants';
    end if;
    if p_animal_id is not null and not exists (select 1 from public.animals
        where id = p_animal_id and organization_id = org and current_foster_id = p_foster_id) then
        raise exception 'Choose an animal placed with this foster';
    end if;
    if p_starts_at <= now() then raise exception 'Choose a future time'; end if;
    if p_id is null then
        insert into public.appointments (organization_id,foster_id,animal_id,kind,starts_at,location)
        values (org,p_foster_id,p_animal_id,p_kind,p_starts_at,trim(p_location))
        returning * into result;
    else
        update public.appointments set starts_at = p_starts_at, location = trim(p_location),
            status = 'scheduled', revision = revision + 1
        where id = p_id and organization_id = org and revision = p_revision
            and foster_id = p_foster_id and kind = p_kind and animal_id is not distinct from p_animal_id
            and status <> 'cancelled'
        returning * into result;
        if not found then raise exception 'Refresh the agenda before rescheduling'; end if;
    end if;
    return result;
end;
$$;

create function public.respond_to_appointment(p_id uuid, p_revision integer, p_status text)
returns public.appointments
language plpgsql security definer set search_path = '' as $$
declare
    result public.appointments;
begin
    update public.appointments a set status = p_status, revision = revision + 1
    from public.profiles p
    where p.id = auth.uid() and p.organization_id = a.organization_id
        and a.id = p_id and a.revision = p_revision and a.status <> 'cancelled'
        and (
            (p.role = 'coordinator' and p_status = 'cancelled')
            or (p.role = 'foster' and p.id = a.foster_id and a.starts_at > now()
                and p_status in ('confirmed','change_requested') and a.status <> p_status)
        )
    returning a.* into result;
    if not found then raise exception 'Response unavailable. Refresh the agenda'; end if;
    return result;
end;
$$;

revoke all on function public.schedule_appointment(uuid,text,timestamptz,text,uuid,uuid,integer)
    from public, anon;
revoke all on function public.respond_to_appointment(uuid,integer,text) from public, anon;
grant execute on function public.schedule_appointment(uuid,text,timestamptz,text,uuid,uuid,integer)
    to authenticated;
grant execute on function public.respond_to_appointment(uuid,integer,text) to authenticated;
