-- Only change the reviewed placement and the foster's own photo references.
-- Historical photos, including legacy filenames, stay intact. No Storage deletes.
create function public.save_foster_materials(
    p_id uuid, p_org uuid, p_version timestamptz, p_bio text, p_remove text[], p_add text[]
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
    actor uuid := auth.uid();
    pet public.animals;
    photos_next jsonb := '[]';
    photo jsonb;
    object_path text;
    removed integer := 0;
begin
    if not exists(select from public.profiles where id=actor and organization_id=p_org and role='foster')
    then raise exception 'Foster access required.'; end if;
    select * into pet from public.animals where id=p_id and organization_id=p_org
        and current_foster_id=actor and archived_at is null for update;
    if not found or p_version is null or pet.updated_at is distinct from p_version
    then raise exception 'Animal or placement changed. Reopen the animal and review the latest details.'; end if;
    if p_remove is null or p_add is null or cardinality(p_add)>10
    then raise exception 'Review the selected photos.'; end if;
    for photo in select value from jsonb_array_elements(coalesce(pet.photos,'[]')) loop
        if photo->>'url'=any(p_remove) then
            if photo->>'uploaded_by' is distinct from actor::text
            then raise exception 'Only your own photos can be removed.'; end if;
            removed := removed+1;
        else
            photos_next := photos_next || jsonb_build_array(photo);
        end if;
    end loop;
    if removed<>cardinality(p_remove) then raise exception 'Photo list changed. Review the latest photos.'; end if;
    if cardinality(p_add)>0 and jsonb_array_length(photos_next)+cardinality(p_add)>10
    then raise exception 'Choose at most ten photos.'; end if;
    foreach object_path in array p_add loop
        if object_path is null
            or object_path !~ ('^'||p_org::text||'/animals/'||p_id::text||'/[a-zA-Z0-9_-]+[.][a-zA-Z0-9]+$')
            or not exists(select from storage.objects where bucket_id='photos' and name=object_path and owner_id=actor::text)
            or exists(select from jsonb_array_elements(photos_next) item
                where item->>'url'=object_path or split_part(item->>'url','/photos/',2)=object_path)
        then raise exception 'Check the new photo and its uploader before saving.'; end if;
        photos_next := photos_next || jsonb_build_array(jsonb_build_object(
            'url',object_path,'uploaded_by',actor,'uploaded_at',clock_timestamp()));
    end loop;
    update public.animals set bio=nullif(btrim(p_bio),''), photos=photos_next
        where id=p_id and organization_id=p_org and current_foster_id=actor;
    if not found then raise exception 'Could not save the adoption details.'; end if;
    return p_id;
end $$;
revoke all on function public.save_foster_materials(uuid,uuid,timestamptz,text,text[],text[]) from public,anon;
grant execute on function public.save_foster_materials(uuid,uuid,timestamptz,text,text[],text[]) to authenticated;
do $$
begin
    if to_regprocedure('public.update_animal_adoption_materials(uuid,text,jsonb)') is not null then
        revoke execute on function public.update_animal_adoption_materials(uuid,text,jsonb) from public,anon,authenticated;
    end if;
end $$;
