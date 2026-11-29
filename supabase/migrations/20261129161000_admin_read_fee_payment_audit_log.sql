-- Restrict audit history visibility to active administrators.
grant select on public.audit_log to authenticated;
drop policy if exists "Admins can view audit log" on public.audit_log;
create policy "Admins can view audit log"
on public.audit_log
for select
to authenticated
using (public.is_admin());
