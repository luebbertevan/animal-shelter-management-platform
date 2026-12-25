-- A surgery is an agreement with one household. A transfer does not give
-- the next household access to that agreement or carry consent forward.
alter table public.appointments add column placement_review boolean not null default false;
create index appointment_surgery_placement on public.appointments (animal_id,starts_at)
    where kind='surgery' and status <> 'cancelled' and not placement_review;

-- Keep the original foster, status and history. Even a subsequent transfer
-- back to that foster must not silently reactivate a previous confirmation.
create function public.flag_surgery_handoff() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    update public.appointments set placement_review=true, revision=revision+1
        where organization_id=old.organization_id and animal_id=old.id
        and kind='surgery' and starts_at>now() and status<>'cancelled' and not placement_review;
    return new;
end $$;
revoke all on function public.flag_surgery_handoff() from public, anon, authenticated;
create trigger surgery_handoff after update of current_foster_id on public.animals
    for each row when (old.current_foster_id is distinct from new.current_foster_id)
    execute function public.flag_surgery_handoff();

-- Include future bookings that already disagree with the current placement.
update public.appointments a set placement_review=true, revision=revision+1
    where kind='surgery' and starts_at>now() and status<>'cancelled' and not placement_review
    and not exists (select from public.animals pet where pet.id=a.animal_id
        and pet.organization_id=a.organization_id and pet.current_foster_id=a.foster_id
        and pet.archived_at is null);

-- Placement changes lock the animal before the appointment. Acquire locks
-- in the same order for rescheduling to avoid a cycle with the trigger.
create or replace function public.schedule_appointment(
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
        where id = p_animal_id and organization_id = org and current_foster_id = p_foster_id for share) then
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
            and status <> 'cancelled' and not placement_review
        returning * into result;
        if not found then raise exception 'Refresh the agenda before rescheduling'; end if;
    end if;
    return result;
end;
$$;

create or replace function public.respond_to_appointment(p_id uuid, p_revision integer, p_status text)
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
                and not a.placement_review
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
