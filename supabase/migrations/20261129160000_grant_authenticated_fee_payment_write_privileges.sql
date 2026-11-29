-- Allow authenticated sessions to perform fee/payment writes when RLS
-- policies authorize the active administrator. Keep DELETE ungranted.
grant select, insert, update on public.fee_records to authenticated;
grant select, insert, update on public.payments to authenticated;
