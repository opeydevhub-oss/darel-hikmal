-- Keep financial records available for future disputes and reconciliation.
-- Corrections should be represented by audited status changes, not hard deletion.
create or replace function public.prevent_financial_record_delete()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Financial records cannot be deleted. Preserve the record and use an approved correction or reversal instead.';
end;
$$;

revoke all on function public.prevent_financial_record_delete() from public, anon, authenticated;

drop trigger if exists prevent_fee_record_delete on public.fee_records;
create trigger prevent_fee_record_delete
before delete on public.fee_records
for each row execute function public.prevent_financial_record_delete();

drop trigger if exists prevent_payment_delete on public.payments;
create trigger prevent_payment_delete
before delete on public.payments
for each row execute function public.prevent_financial_record_delete();
