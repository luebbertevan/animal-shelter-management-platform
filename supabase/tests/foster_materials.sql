-- Empty disposable databases only. Simulate Storage ownership with synthetic keys.
\ir lifecycle_fixture.sql
create schema storage;
create table storage.objects(bucket_id text, name text, owner_id text);
insert into storage.objects values
    ('photos',md5('one')::uuid::text||'/animals/'||md5('a')::uuid::text||'/new.jpg',md5('foster')::uuid::text),
    ('photos',md5('one')::uuid::text||'/animals/'||md5('a')::uuid::text||'/other.jpg',md5('neighbor')::uuid::text);
create function public.update_animal_adoption_materials(uuid,text,jsonb) returns text language sql as $$select 'legacy'$$;
\ir ../migrations/20261216224500_foster_materials.sql
\ir ../migrations/20261224221000_foster_upload_receipt.sql
insert into storage.objects
    select 'photos',md5('one')::uuid::text||'/animals/'||md5('a')::uuid::text||
        '/123_'||md5(person)::uuid::text||'_photo.png',md5(person)::uuid::text
    from (values ('foster'),('neighbor')) as people(person);
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    a uuid := md5('a')::uuid;
    stamp timestamptz := (select updated_at from animals where id=a);
    base text := org::text||'/animals/'||a::text||'/';
    mine text := base || '123_' || md5('foster')::uuid::text || '_photo.png';
    other_key text := base || '123_' || md5('neighbor')::uuid::text || '_photo.png';
    who text;
begin
    if has_function_privilege('authenticated','update_animal_adoption_materials(uuid,text,jsonb)','EXECUTE')
    then raise exception 'Legacy writer still enabled'; end if;
    if has_function_privilege('anon','foster_upload_receipt(uuid,uuid,timestamptz,text)','EXECUTE')
    then raise exception 'Anonymous receipt'; end if;
    foreach who in array array['lead','outside','neighbor'] loop
        perform set_config('test.uid',md5(who),true);
        if foster_upload_receipt(a,org,stamp,mine) is distinct from 'changed'
        then raise exception 'Receipt outside placement'; end if;
        begin
            perform save_foster_materials(a,org,stamp,'no','{}','{}');
            raise exception 'Unauthorized edit';
        exception when raise_exception then
            if sqlerrm not like 'Foster access%' and sqlerrm not like 'Animal or placement%' then raise; end if;
        end;
    end loop;
    perform set_config('test.uid',md5('foster'),true);
    if foster_upload_receipt(a,org,stamp,mine) is distinct from mine
        or foster_upload_receipt(a,org,stamp,other_key) is distinct from 'missing'
        or foster_upload_receipt(a,org,stamp,replace(mine,'123_', '456_')) is distinct from 'missing'
        or foster_upload_receipt(a,org,stamp,base||'../new.jpg') is distinct from 'changed'
        or foster_upload_receipt(md5('b')::uuid,org,stamp,mine) is distinct from 'changed'
        or foster_upload_receipt(a,md5('two')::uuid,stamp,mine) is distinct from 'changed'
        or foster_upload_receipt(a,org,stamp+interval '1 microsecond',mine) is distinct from 'changed'
    then raise exception 'Invalid receipt scope'; end if;
    begin
        perform save_foster_materials(a,org,stamp,'no',array['demo'],'{}');
        raise exception 'Non-owned photo removed';
    exception when raise_exception then
        if sqlerrm not like 'Only your own%' then raise; end if;
    end;
    begin
        perform save_foster_materials(a,org,stamp,'no','{}',array[base||'new.jpg',base||'other.jpg']);
        raise exception 'Other uploader accepted';
    exception when raise_exception then
        if sqlerrm not like 'Check the new photo%' then raise; end if;
    end;
    if exists(select from animals where id=a and (bio is not null or jsonb_array_length(photos)<>1))
    then raise exception 'Partial write'; end if;
    perform save_foster_materials(a,org,stamp,' Playful ','{}',array[base||'new.jpg']);
    if not exists(select from animals where id=a and bio='Playful' and photos->0->>'url'='demo'
        and photos->1->>'uploaded_by'=md5('foster')::uuid::text and photos->1->>'uploaded_at' is not null)
    then raise exception 'Incorrect saved details'; end if;
    begin
        perform save_foster_materials(a,org,stamp,'overwrite','{}','{}');
        raise exception 'Stale save accepted';
    exception when raise_exception then
        if sqlerrm not like 'Animal or placement%' then raise; end if;
    end;
    perform save_foster_materials(a,org,(select updated_at from animals where id=a),'  ',array[base||'new.jpg'],'{}');
    if not exists(select from animals where id=a and bio is null and photos='[{"url":"demo"}]'::jsonb)
    then raise exception 'Unexpected changes'; end if;
end $$;
reset role;
do $$ begin
    if (select count(*) from storage.objects)<>4 then raise exception 'Storage changed'; end if;
end $$;
rollback;
