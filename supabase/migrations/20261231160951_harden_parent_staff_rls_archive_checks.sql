create or replace function public.is_parent_of_student(p_student_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  select exists (
    select 1
    from public.parent_students ps
    join public.parents parent_record
      on parent_record.id = ps.parent_id
    join public.profiles profile_record
      on profile_record.id = parent_record.profile_id
    join public.students student_record
      on student_record.id = ps.student_id
    where ps.student_id = p_student_id
      and parent_record.profile_id = (select auth.uid())
      and parent_record.status = 'active'
      and profile_record.role = 'parent'
      and profile_record.is_active is true
      and student_record.deleted_at is null
  );
$function$;

create or replace function public.is_staff_assigned_to_class(p_class_id uuid, p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  select exists (
    select 1
    from public.teaching_assignments assignment_record
    join public.staff staff_record
      on staff_record.id = assignment_record.staff_id
    join public.profiles profile_record
      on profile_record.id = staff_record.profile_id
    where assignment_record.class_id = p_class_id
      and assignment_record.session_id = p_session_id
      and staff_record.status = 'active'
      and profile_record.id = (select auth.uid())
      and profile_record.role = 'staff'
      and profile_record.is_active is true
  );
$function$;

create or replace function public.is_staff_assigned_to_subject(p_class_id uuid, p_subject_id uuid, p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'pg_catalog', 'public'
as $function$
  select exists (
    select 1
    from public.teaching_assignments assignment_record
    join public.staff staff_record
      on staff_record.id = assignment_record.staff_id
    join public.profiles profile_record
      on profile_record.id = staff_record.profile_id
    where assignment_record.class_id = p_class_id
      and assignment_record.subject_id = p_subject_id
      and assignment_record.session_id = p_session_id
      and staff_record.status = 'active'
      and profile_record.id = (select auth.uid())
      and profile_record.role = 'staff'
      and profile_record.is_active is true
  );
$function$;

grant execute on function public.is_parent_of_student(uuid) to authenticated;
grant execute on function public.is_staff_assigned_to_class(uuid, uuid) to authenticated;
grant execute on function public.is_staff_assigned_to_subject(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';