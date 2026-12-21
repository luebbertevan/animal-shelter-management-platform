\ir pilot_fixture.sql
insert into animals(id,organization_id,status,foster_visibility) values
    (md5('foreign')::uuid,md5('two')::uuid,'in_shelter','not_visible');
set local role authenticated;
do $$
declare
    org uuid := md5('one')::uuid;
    a uuid := md5('a')::uuid;
    b uuid := md5('b')::uuid;
    versions jsonb;
    fresh jsonb;
    person text;
begin
    assert not has_function_privilege('anon','public.edit_roster(uuid,jsonb,text,boolean)','execute');
    perform set_config('test.uid',md5('lead')::uuid::text,true);
    select jsonb_object_agg(id,updated_at) into versions from animals where id in (a,b);
    foreach person in array array['foster','outside','other'] loop
        perform set_config('test.uid',md5(person)::uuid::text,true);
        begin
            perform edit_roster(org,versions,'kitten',true);
            assert false, 'wrong actor';
        exception when raise_exception then assert sqlerrm='Coordinator access required.'; end;
    end loop;
    perform set_config('test.uid',md5('lead')::uuid::text,true);
    begin
        perform edit_roster(org,versions || jsonb_build_object(md5('foreign')::uuid,'2026-01-01Z'),'kitten',true);
        assert false, 'mixed organization';
    exception when sqlstate 'PT409' then null; end;
    begin
        perform edit_roster(org,versions,'puppy',true);
        assert false, 'unsupported stage';
    exception when raise_exception then assert sqlerrm='Check the selected changes.'; end;
    begin
        perform edit_roster(org,'{}',null,true);
        assert false, 'empty selection';
    exception when raise_exception then assert sqlerrm like 'Select one%'; end;
    update animals set name='Edited' where id=b;
    begin
        perform edit_roster(org,versions,'kitten',true);
        assert false, 'stale version';
    exception when sqlstate 'PT409' then null; end;
    assert not exists(select from animals where id in (a,b) and (priority or life_stage is not null));
    select jsonb_object_agg(id,updated_at) into fresh from animals where id in (a,b);
    perform set_config('test.fail','animals',true);
    begin
        perform edit_roster(org,fresh,'kitten',true);
        assert false, 'partial update';
    exception when raise_exception then assert sqlerrm like 'Could not update%'; end;
    perform set_config('test.fail','',true);
    assert not exists(select from animals where id in (a,b) and (priority or life_stage is not null));
    assert cardinality(edit_roster(org,fresh,'kitten',true))=2;
    assert (select count(*) from animals where id in (a,b) and priority and life_stage='kitten'
        and group_id=md5('group')::uuid and current_foster_id=md5('foster')::uuid
        and status='in_foster' and foster_visibility='not_visible')=2;
    assert (select name from animals where id=b)='Edited';
    begin
        perform edit_roster(org,fresh,'adult',false);
        assert false, 'old receipt reused';
    exception when sqlstate 'PT409' then null; end;
    perform edit_roster(org,(select jsonb_object_agg(id,updated_at) from animals where id=a),null,false);
    assert (select life_stage='kitten' and priority=false from animals where id=a);
    assert (select priority from animals where id=b);
    assert not exists(select from messages);
end $$;
rollback;
