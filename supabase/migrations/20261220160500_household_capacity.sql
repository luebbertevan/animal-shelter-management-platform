-- Advisory only. Placement and listing policies never depend on this table.
-- Leave the legacy boolean untouched: it has no reliable confirmation date.
create table public.household_capacity (
    organization_id uuid not null references public.organizations(id),
    foster_id uuid not null references public.profiles(id) on delete cascade,
    availability text check (availability in ('open','ask','paused')),
    spaces integer check (spaces between 0 and 999),
    care text check (char_length(care) between 1 and 240),
    pause_through date,
    confirmed_at timestamptz not null,
    revision integer not null check (revision > 0),
    attempt uuid not null,
    primary key (organization_id, foster_id),
    check (pause_through is null or availability is not distinct from 'paused')
);
alter table public.household_capacity enable row level security;
revoke all on public.household_capacity from public, anon, authenticated;
grant select on public.household_capacity to authenticated;
create policy household_capacity_read on public.household_capacity for select to authenticated
using (
    exists (select from public.profiles p where p.id = (select auth.uid())
        and p.organization_id = household_capacity.organization_id
        and (p.role = 'coordinator' or (p.role = 'foster' and p.id = household_capacity.foster_id)))
    and exists (select from public.profiles f where f.id = household_capacity.foster_id
        and f.organization_id = household_capacity.organization_id and f.role = 'foster')
);

-- Serialize the first save too. Repeating the same draft after a lost reply
-- must not advance the confirmation time. A new confirmation always does.
create function public.confirm_household_capacity(
    p_org uuid, p_foster uuid, p_revision integer, p_attempt uuid,
    p_availability text, p_spaces integer, p_care text, p_pause date
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    previous public.household_capacity;
    note text := nullif(btrim(p_care),'');
begin
    perform from public.profiles where id = auth.uid() and id = p_foster
        and role = 'foster' and organization_id = p_org for update;
    if not found then raise exception 'Foster account changed.'; end if;
    select * into previous from public.household_capacity
        where organization_id = p_org and foster_id = p_foster for update;
    if previous.attempt = p_attempt and previous.revision = p_revision + 1
        and (previous.availability,previous.spaces,previous.care,previous.pause_through)
            is not distinct from (p_availability,p_spaces,note,p_pause)
    then return p_attempt; end if;
    if p_revision is distinct from coalesce(previous.revision,0) or previous.attempt = p_attempt
    then raise exception using errcode='PT409', message='Availability changed. Review the latest update.'; end if;
    if p_attempt is null or (p_pause is not null and (not isfinite(p_pause)
        or p_pause < (clock_timestamp() at time zone 'America/Denver')::date))
    then raise exception 'Check the confirmation and pause date.'; end if;

    insert into public.household_capacity(organization_id,foster_id,availability,spaces,care,
        pause_through,confirmed_at,revision,attempt)
    values (p_org,p_foster,p_availability,p_spaces,note,p_pause,clock_timestamp(),p_revision+1,p_attempt)
    on conflict (organization_id,foster_id) do update set
        availability=excluded.availability, spaces=excluded.spaces, care=excluded.care,
        pause_through=excluded.pause_through, confirmed_at=excluded.confirmed_at,
        revision=excluded.revision, attempt=excluded.attempt;
    return p_attempt;
end $$;
revoke all on function public.confirm_household_capacity(uuid,uuid,integer,uuid,text,integer,text,date)
    from public,anon,authenticated;
grant execute on function public.confirm_household_capacity(uuid,uuid,integer,uuid,text,integer,text,date)
    to authenticated;
