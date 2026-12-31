do $policy_initplan$
declare
  policy_row record;
  using_expression text;
  check_expression text;
  changed_count integer := 0;
begin
  for policy_row in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (
        (qual is not null and qual ~* 'auth\.uid\(\)' and qual !~* '\(\s*select\s+auth\.uid\(\)')
        or
        (with_check is not null and with_check ~* 'auth\.uid\(\)' and with_check !~* '\(\s*select\s+auth\.uid\(\)')
      )
  loop
    using_expression := policy_row.qual;
    check_expression := policy_row.with_check;

    if using_expression is not null then
      using_expression := replace(using_expression, 'auth.uid()', '(select auth.uid())');
    end if;

    if check_expression is not null then
      check_expression := replace(check_expression, 'auth.uid()', '(select auth.uid())');
    end if;

    execute format(
      'alter policy %I on %I.%I%s%s',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename,
      case when using_expression is not null
        then format(' using (%s)', using_expression) else '' end,
      case when check_expression is not null
        then format(' with check (%s)', check_expression) else '' end
    );

    changed_count := changed_count + 1;
  end loop;

  raise notice 'Optimized % row-level security policies for auth.uid() initialization plans.', changed_count;
end;
$policy_initplan$;

notify pgrst, 'reload schema';