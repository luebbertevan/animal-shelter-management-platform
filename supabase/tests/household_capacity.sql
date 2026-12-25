\ir pilot_fixture.sql
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    home uuid := md5('foster')::uuid;
    attempt_id uuid := gen_random_uuid();
    stamp timestamptz;
    person text;
begin
    assert not has_table_privilege('authenticated','public.household_capacity','update');
    assert not has_table_privilege('authenticated','public.household_capacity','insert');
    assert not has_table_privilege('anon','public.household_capacity','select');
    perform set_config('test.uid',home::text,true);
    assert not exists(select from household_capacity);
    perform confirm_household_capacity(org,home,0,attempt_id,'open',2,' Kittens ',null);
    select confirmed_at into strict stamp from household_capacity where care='Kittens';
    perform save_foster_phone(home,org,null,'303-555-0100');
    perform confirm_household_capacity(org,home,0,attempt_id,'open',2,'Kittens',null);
    assert exists(select from household_capacity where revision=1 and confirmed_at=stamp);
    begin
        perform confirm_household_capacity(org,home,0,gen_random_uuid(),'paused',0,null,null);
        assert false, 'replaced a newer update';
    exception when sqlstate 'PT409' then null; end;
    begin
        perform confirm_household_capacity(org,home,1,gen_random_uuid(),'open',-1,null,null);
        assert false, 'negative space accepted';
    exception when check_violation then null; end;
    begin
        perform confirm_household_capacity(org,home,1,gen_random_uuid(),'open',1,null,current_date+2);
        assert false, 'open with pause accepted';
    exception when check_violation then null; end;
    begin
        perform confirm_household_capacity(org,home,1,gen_random_uuid(),'paused',1,null,current_date-3);
        assert false, 'expired pause accepted';
    exception when raise_exception then assert sqlerrm like 'Check the confirmation%'; end;
    foreach person in array array['neighbor','other','outside','lead'] loop
        perform set_config('test.uid',md5(person)::text,true);
        assert (select count(*) from household_capacity) = case when person='lead' then 1 else 0 end;
        begin
            perform confirm_household_capacity(org,home,1,gen_random_uuid(),null,null,null,null);
            assert false, 'changed another home';
        exception when raise_exception then assert sqlerrm like 'Foster account changed%'; end;
    end loop;
    perform set_config('test.uid',home::text,true);
    perform confirm_household_capacity(org,home,1,gen_random_uuid(),'paused',0,null,current_date+1);
    assert exists(select from household_capacity where revision=2 and confirmed_at>stamp and spaces=0);
    perform confirm_household_capacity(org,home,2,gen_random_uuid(),null,null,'  ',null);
    assert exists(select from household_capacity where revision=3 and availability is null
        and spaces is null and care is null and pause_through is null);
end $$;
rollback;
