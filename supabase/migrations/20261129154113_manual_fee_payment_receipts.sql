-- Manual school-fee payments and printable receipt references.
-- fee_records, payments and their RLS policies are created by earlier schema migrations.

create sequence if not exists public.payment_receipt_seq
  as bigint
  start with 1
  increment by 1
  no cycle;

grant usage, select on sequence public.payment_receipt_seq to authenticated;

create or replace function public.record_manual_payment(
  p_fee_record_id uuid,
  p_amount_kobo bigint,
  p_method text,
  p_provider_reference text default null,
  p_paid_at timestamptz default now()
)
returns jsonb
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_fee public.fee_records%rowtype;
  v_paid_kobo bigint;
  v_balance_kobo bigint;
  v_total_kobo bigint;
  v_reference text;
  v_payment public.payments%rowtype;
  v_paid_at timestamptz := coalesce(p_paid_at, now());
begin
  if not coalesce(public.is_admin(), false) then
    raise exception 'Only an active school administrator can record payments.';
  end if;

  if p_amount_kobo is null or p_amount_kobo <= 0 then
    raise exception 'Enter a payment amount greater than zero.';
  end if;

  if p_method not in ('cash', 'transfer', 'pos') then
    raise exception 'Choose cash, bank transfer or POS as the payment method.';
  end if;

  if v_paid_at > now() then
    raise exception 'Payment date cannot be in the future.';
  end if;

  select * into v_fee
  from public.fee_records
  where id = p_fee_record_id
  for update;

  if not found then
    raise exception 'The selected student fee record could not be found.';
  end if;

  if v_fee.status = 'waived' then
    raise exception 'A waived fee cannot receive a payment.';
  end if;

  select coalesce(sum(amount_kobo), 0)::bigint
    into v_paid_kobo
  from public.payments
  where fee_record_id = v_fee.id
    and status = 'recorded';

  v_balance_kobo := greatest(v_fee.amount_due_kobo - v_paid_kobo, 0);

  if p_amount_kobo > v_balance_kobo then
    raise exception 'Payment exceeds the outstanding balance of % kobo.', v_balance_kobo;
  end if;

  v_total_kobo := v_paid_kobo + p_amount_kobo;
  v_reference := 'DHIA-' || to_char(v_paid_at, 'YYYY') || '-' ||
    lpad(nextval('public.payment_receipt_seq')::text, 6, '0');

  insert into public.payments (
    fee_record_id, amount_kobo, method, reference, paid_at,
    recorded_by, status, provider_reference
  ) values (
    v_fee.id, p_amount_kobo, p_method, v_reference, v_paid_at,
    auth.uid(), 'recorded', nullif(trim(coalesce(p_provider_reference, '')), '')
  )
  returning * into v_payment;

  update public.fee_records
  set status = case
    when v_total_kobo >= v_fee.amount_due_kobo then 'paid'
    when v_total_kobo > 0 then 'partially_paid'
    else 'unpaid'
  end
  where id = v_fee.id;

  return jsonb_build_object(
    'payment_id', v_payment.id,
    'fee_record_id', v_fee.id,
    'receipt_number', v_reference,
    'amount_kobo', p_amount_kobo,
    'total_paid_kobo', v_total_kobo,
    'balance_kobo', greatest(v_fee.amount_due_kobo - v_total_kobo, 0),
    'fee_status', case
      when v_total_kobo >= v_fee.amount_due_kobo then 'paid'
      when v_total_kobo > 0 then 'partially_paid'
      else 'unpaid'
    end,
    'method', p_method,
    'paid_at', v_paid_at
  );
end;
$function$;

revoke all on function public.record_manual_payment(uuid, bigint, text, text, timestamptz)
  from public, anon;
grant execute on function public.record_manual_payment(uuid, bigint, text, text, timestamptz)
  to authenticated;
