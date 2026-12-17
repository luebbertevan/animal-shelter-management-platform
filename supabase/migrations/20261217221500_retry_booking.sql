-- A new form gets one random UUID. A retry can acknowledge the original
-- booking but can never edit it, reset a foster response or reopen it.
-- Existing revision-checked edits stay on schedule_appointment.
create function public.book_appointment(
    p_id uuid, p_organization_id uuid, p_coordinator_id uuid, p_foster_id uuid,
    p_kind text, p_starts_at timestamptz, p_location text, p_animal_id uuid
) returns public.appointments
language plpgsql security definer set search_path = '' as $$
declare
    saved public.appointments;
begin
    if auth.uid() is distinct from p_coordinator_id or not exists (
        select from public.profiles where id = p_coordinator_id
        and organization_id = p_organization_id and role = 'coordinator'
    ) or not exists (
        select from public.profiles where id = p_foster_id
        and organization_id = p_organization_id and role = 'foster'
    ) then raise exception 'Invalid appointment participants'; end if;
    if p_starts_at <= now() then raise exception 'Choose a future time'; end if;
    if (p_kind = 'surgery') <> (p_animal_id is not null)
    then raise exception 'Only surgery requires an animal'; end if;

    -- The booking_placement trigger locks and checks any selected animal.
    insert into public.appointments(id,organization_id,foster_id,animal_id,kind,starts_at,location)
        values (p_id,p_organization_id,p_foster_id,p_animal_id,p_kind,p_starts_at,btrim(p_location))
        on conflict (id) do nothing returning * into saved;
    if not found then
        select * into saved from public.appointments
            where id = p_id and organization_id = p_organization_id and foster_id = p_foster_id
            and animal_id is not distinct from p_animal_id and kind = p_kind
            and starts_at = p_starts_at and location = btrim(p_location)
            and status = 'scheduled' and revision = 1 for share;
        if not found then raise exception 'Booking already changed. Check the agenda.'; end if;
    end if;
    return saved;
end $$;
revoke all on function public.book_appointment(uuid,uuid,uuid,uuid,text,timestamptz,text,uuid)
    from public, anon;
grant execute on function public.book_appointment(uuid,uuid,uuid,uuid,text,timestamptz,text,uuid)
    to authenticated;
