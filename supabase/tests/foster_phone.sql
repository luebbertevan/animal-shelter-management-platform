-- Included by onboarding.sql inside its disposable test transaction.
reset role;
alter table public.profiles add column phone_number text;
\ir ../migrations/20261217040000_foster_phone.sql
set local role authenticated;
do $$
declare
    home uuid := md5('home')::uuid;
    org uuid := md5('one')::uuid;
    lead uuid := md5('lead')::uuid;
    other uuid := md5('other')::uuid;
    phone text := '+1 (303) 555-0100';
    invalid text;
begin
    if has_function_privilege('anon','save_foster_phone(uuid,uuid,text,text)','EXECUTE')
        or has_column_privilege('authenticated','profiles','phone_number','UPDATE')
    then raise exception 'Unexpected phone permission'; end if;
    perform set_config('test.uid',home::text,true);
    begin
        perform save_foster_phone(md5('neighbor')::uuid,org,null,phone);
        raise exception 'Wrong account accepted';
    exception when raise_exception then
        if sqlerrm not like 'Foster account changed%' then raise; end if;
    end;
    begin
        perform save_foster_phone(home,md5('two')::uuid,null,phone);
        raise exception 'Wrong organization accepted';
    exception when raise_exception then
        if sqlerrm not like 'Foster account changed%' then raise; end if;
    end;
    foreach invalid in array array['555','(3035550100','303--555-0100','+1303555010012345','303-555-0100x1','++13035550100',
        '3035550100'||chr(10)||'1', '303'||repeat('-',30)||'5550100'] loop
        begin
            perform save_foster_phone(home,org,null,invalid);
            raise exception 'Invalid number accepted';
        exception when raise_exception then
            if sqlerrm <> 'Check the phone number.' then raise; end if;
        end;
    end loop;
    perform save_foster_phone(home,org,null,'  '||phone||' ');
    perform save_foster_phone(home,org,null,phone);
    begin
        perform save_foster_phone(home,org,null,'3035550101');
        raise exception 'Stale edit accepted';
    exception when sqlstate 'PT409' then null;
    end;
    perform set_config('test.uid',md5('neighbor'),true);
    if exists(select from profiles where id=home) then raise exception 'Phone visible to peer'; end if;
    perform set_config('test.uid',other::text,true);
    if exists(select from profiles where id=home) then raise exception 'Cross-org phone visible'; end if;
    perform set_config('test.uid',lead::text,true);
    if not exists(select from profiles where id=home and phone_number=phone
        and availability and role='foster' and full_name='Updated')
    then raise exception 'Coordinator view or unrelated fields changed'; end if;
    begin
        perform save_foster_phone(lead,org,null,phone);
        raise exception 'Coordinator used foster writer';
    exception when raise_exception then
        if sqlerrm not like 'Foster account changed%' then raise; end if;
    end;
    perform set_config('test.uid',home::text,true);
    perform save_foster_phone(home,org,phone,'   ');
    perform save_foster_phone(home,org,phone,null);
    if not exists(select from profiles where id=home and phone_number is null)
    then raise exception 'Phone not cleared'; end if;
end $$;
