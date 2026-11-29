-- Record every change to fee records and payments for future reconciliation.
create or replace function public.audit_fee_payment_changes()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_old_data jsonb := null;
  v_new_data jsonb := null;
  v_record_id uuid;
  v_action text := lower(TG_OP);
begin
  if TG_OP = 'INSERT' then
    v_new_data := to_jsonb(NEW);
    v_record_id := NEW.id;
  elsif TG_OP = 'UPDATE' then
    v_old_data := to_jsonb(OLD);
    v_new_data := to_jsonb(NEW);
    v_record_id := NEW.id;
  elsif TG_OP = 'DELETE' then
    v_old_data := to_jsonb(OLD);
    v_record_id := OLD.id;
  end if;

  insert into public.audit_log (
    actor_user_id, action, table_name, record_id, old_data, new_data
  ) values (
    auth.uid(),
    'fee_payment_' || v_action,
    TG_TABLE_NAME,
    v_record_id,
    v_old_data,
    v_new_data
  );

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$$;

revoke all on function public.audit_fee_payment_changes() from public, anon, authenticated;

drop trigger if exists audit_fee_records_changes on public.fee_records;
create trigger audit_fee_records_changes
after insert or update or delete on public.fee_records
for each row execute function public.audit_fee_payment_changes();

drop trigger if exists audit_payments_changes on public.payments;
create trigger audit_payments_changes
after insert or update or delete on public.payments
for each row execute function public.audit_fee_payment_changes();
