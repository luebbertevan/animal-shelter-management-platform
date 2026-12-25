-- Draft pilot RPC. Keep one client attempt for the lifetime of the open form.
-- An old solo request must not silently turn into a request for an entire group.
alter table public.foster_requests add column submission_id uuid;
create unique index foster_submission_once on public.foster_requests(foster_profile_id, submission_id)
    where submission_id is not null;

create function public.submit_reviewed_request(
    p_organization_id uuid, p_foster_id uuid, p_animal_id uuid, p_group_id uuid,
    p_version timestamptz, p_members uuid[], p_attempt uuid, p_message text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    target record;
    saved public.foster_requests;
begin
    if actor is distinct from p_foster_id or not exists(select from public.profiles
        where id=actor and organization_id=p_organization_id and role='foster')
    then raise exception 'Foster account changed.'; end if;
    if p_attempt is null or p_version is null or (p_animal_id is null) = (p_group_id is null)
    then raise exception 'Reopen the animal or group before requesting.'; end if;

    -- Use the same lock order as placement. Recheck after waiting for another
    -- submission so a retry never posts a second message or revives a decision.
    select * into target from public.lock_request_target(p_organization_id,p_animal_id,p_group_id);
    select * into saved from public.foster_requests where organization_id=p_organization_id
        and foster_profile_id=actor and submission_id=p_attempt;
    if found then
        if saved.animal_id is distinct from p_animal_id or saved.group_id is distinct from p_group_id
            or saved.message is distinct from nullif(btrim(p_message),'') or saved.status <> 'pending'
        then raise exception 'This request was already submitted. Check its status and chat before continuing.'; end if;
        return p_attempt;
    end if;
    if target.fingerprint is null or target.stamp is distinct from p_version
        or target.ids is distinct from p_members
    then raise exception 'Availability or membership changed. Refresh and review the latest details.'; end if;

    saved := public.create_foster_request(p_organization_id,p_animal_id,p_group_id,p_message);
    update public.foster_requests set submission_id=p_attempt where id=saved.id
        and foster_profile_id=actor and organization_id=p_organization_id
        and animal_id is not distinct from p_animal_id and group_id is not distinct from p_group_id;
    if not found then raise exception 'Could not verify the reviewed request.'; end if;
    return p_attempt;
end $$;
revoke all on function public.submit_reviewed_request(uuid,uuid,uuid,uuid,timestamptz,uuid[],uuid,text)
    from public,anon;
grant execute on function public.submit_reviewed_request(uuid,uuid,uuid,uuid,timestamptz,uuid[],uuid,text)
    to authenticated;
