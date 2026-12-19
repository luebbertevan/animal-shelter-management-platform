-- Pilot follows the onboarding grants. Keep direct profile writes limited to
-- the existing fields. The caller must still be the foster who opened the form.
revoke update(phone_number) on public.profiles from public, anon, authenticated;

create function public.save_foster_phone(
    p_id uuid, p_org uuid, p_previous text, p_phone text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    current_phone text;
    requested text := nullif(btrim(p_phone), '');
begin
    select phone_number into current_phone from public.profiles
        where id = auth.uid() and id = p_id and organization_id = p_org and role = 'foster'
        for update;
    if not found then raise exception 'Foster account changed. Sign in again.'; end if;

    if requested is not null and (
        length(requested) > 32 or requested !~ '^[+]?([0-9]+[ .-]?)?([(][0-9]+[)][ .-]?)?[0-9]+([ .-][0-9]+)*$'
        or length(regexp_replace(requested, '[^0-9]', '', 'g')) not between 7 and 15
    ) then raise exception 'Check the phone number.'; end if;

    -- A lost response may have already applied this edit. Do not write twice.
    if current_phone is not distinct from requested then return p_id; end if;
    if current_phone is distinct from p_previous then
        raise exception using errcode = 'PT409', message = 'Phone number changed.';
    end if;
    update public.profiles set phone_number = requested
        where id = p_id and organization_id = p_org and role = 'foster'
        returning phone_number into current_phone;
    if not found or current_phone is distinct from requested then
        raise exception 'Could not save the phone number.';
    end if;
    return p_id;
end $$;
revoke all on function public.save_foster_phone(uuid,uuid,text,text) from public,anon;
grant execute on function public.save_foster_phone(uuid,uuid,text,text) to authenticated;
