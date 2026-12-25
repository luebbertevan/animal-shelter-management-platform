-- An upload may have committed before its HTTP response was lost.
-- Confirm only the caller's exact draft object. No file access or listing.
create function public.foster_upload_receipt(
    p_id uuid, p_org uuid, p_version timestamptz, p_path text
) returns text language sql stable security definer set search_path = '' as $$
    select case
        when p_path is null or p_path !~ ('^' || p_org::text || '/animals/' || p_id::text ||
            '/[0-9]+_[0-9a-f-]{36}_photo[.](png|jpg|webp)$')
            or not exists (
                select from public.animals a join public.profiles f
                    on f.id = a.current_foster_id and f.organization_id = a.organization_id
                where a.id = p_id and a.organization_id = p_org and a.archived_at is null
                    and a.updated_at = p_version and f.id = auth.uid() and f.role = 'foster'
            ) then 'changed'
        when exists (
            select from storage.objects o where o.bucket_id = 'photos'
                and o.name = p_path and o.owner_id = auth.uid()::text
        ) then p_path
        else 'missing'
    end
$$;
revoke execute on function public.foster_upload_receipt(uuid,uuid,timestamptz,text) from public, anon;
grant execute on function public.foster_upload_receipt(uuid,uuid,timestamptz,text) to authenticated;
