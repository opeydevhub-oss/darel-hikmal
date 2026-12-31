drop function if exists public.approve_portal_registration(uuid, text, text);

create or replace function public.approve_portal_registration(
  p_profile_id uuid,
  p_record_number text,
  p_job_title text default null,
  p_student_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  target public.profiles%rowtype;
  clean_number text := nullif(trim(coalesce(p_record_number, '')), '');
  name_parts text[];
  first_part text;
  last_part text;
  linked_parent_id uuid;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an active administrator can approve registrations' using errcode = '42501';
  end if;

  select * into target from public.profiles where id = p_profile_id for update;
  if not found then raise exception 'Registration was not found'; end if;
  if target.is_active or target.role not in ('pending_student', 'pending_parent', 'pending_staff') then
    raise exception 'This account is not awaiting approval';
  end if;

  if target.role = 'pending_parent' then
    if p_student_id is null then
      raise exception 'Select the child to link before approving this parent';
    end if;
    if not exists (
      select 1 from public.students
      where id = p_student_id
        and status = 'active'
        and deleted_at is null
    ) then
      raise exception 'The selected student record is not active or does not exist';
    end if;

    insert into public.parents (profile_id, full_name, phone, status)
    values (target.id, target.full_name, target.phone, 'active')
    on conflict (profile_id) do update
      set full_name = excluded.full_name,
          phone = coalesce(excluded.phone, public.parents.phone),
          status = 'active',
          updated_at = now()
    returning id into linked_parent_id;

    insert into public.parent_students (parent_id, student_id, relationship, is_primary)
    values (linked_parent_id, p_student_id, 'Parent/Guardian', true)
    on conflict (parent_id, student_id) do update
      set relationship = excluded.relationship, is_primary = true, updated_at = now();

    update public.profiles
       set role = 'parent', is_active = true, updated_at = now()
     where id = target.id;

    return jsonb_build_object('id', target.id, 'role', 'parent', 'is_active', true, 'student_id', p_student_id);
  end if;

  if clean_number is null then
    raise exception 'A school admission/staff number is required';
  end if;

  if target.role = 'pending_student' then
    name_parts := regexp_split_to_array(trim(target.full_name), '\s+');
    first_part := coalesce(name_parts[1], '');
    last_part := nullif(array_to_string(name_parts[2:array_length(name_parts, 1)], ' '), '');
    if first_part = '' then raise exception 'Student name is required'; end if;

    insert into public.students (profile_id, admission_no, first_name, last_name, status)
    values (target.id, clean_number, first_part, coalesce(last_part, first_part), 'active');

    update public.profiles
       set role = 'student', is_active = true, updated_at = now()
     where id = target.id;
  else
    update public.staff
       set profile_id = target.id,
           full_name = target.full_name,
           job_title = coalesce(nullif(trim(coalesce(p_job_title, '')), ''), job_title),
           status = 'active'
     where staff_no = clean_number and profile_id is null;

    if not found then
      if exists (select 1 from public.staff where staff_no = clean_number) then
        raise exception 'This staff number is already linked to another staff record. Use the existing record or enter a different authorised staff number.';
      end if;

      insert into public.staff (profile_id, staff_no, full_name, job_title, status)
      values (target.id, clean_number, target.full_name, nullif(trim(coalesce(p_job_title, '')), ''), 'active');
    end if;

    update public.profiles
       set role = 'staff', is_active = true, updated_at = now()
     where id = target.id;
  end if;

  return jsonb_build_object(
    'id', target.id,
    'role', case when target.role = 'pending_student' then 'student' else 'staff' end,
    'is_active', true
  );
end;
$function$;

create or replace function public.authorise_portal_admin(p_profile_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  target public.profiles%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Only an active administrator can authorise another administrator' using errcode = '42501';
  end if;

  if p_profile_id = auth.uid() then
    raise exception 'You cannot use this action to change your own role';
  end if;

  select * into target from public.profiles where id = p_profile_id for update;
  if not found then raise exception 'Account was not found'; end if;

  if target.is_active is not true or target.role not in ('student', 'staff') then
    raise exception 'Only an active student or staff account can be promoted';
  end if;

  if target.role = 'student' and not exists (
    select 1 from public.students
    where profile_id = p_profile_id
      and status = 'active'
      and deleted_at is null
  ) then
    raise exception 'Only a current, active student account can be promoted';
  end if;

  if target.role = 'staff' and not exists (
    select 1 from public.staff
    where profile_id = p_profile_id
      and status = 'active'
  ) then
    raise exception 'Only an active staff account can be promoted';
  end if;

  update public.profiles
     set role = 'admin', is_active = true, updated_at = now()
   where id = p_profile_id;

  return jsonb_build_object('id', p_profile_id, 'role', 'admin', 'is_active', true);
end;
$function$;

grant execute on function public.approve_portal_registration(uuid, text, text, uuid) to authenticated;
grant execute on function public.authorise_portal_admin(uuid) to authenticated;

notify pgrst, 'reload schema';