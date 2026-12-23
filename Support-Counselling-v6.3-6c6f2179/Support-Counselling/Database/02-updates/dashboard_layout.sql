-- ملخص الجلسات والاتجاهات الشهرية للوحة التحكم.
-- يُشغّل بعد updates.sql وcounselor_shares.sql.
begin;
-- تجميع المؤشرات الشهرية للرسوم البيانية.
create or replace function finance.dashboard_trends(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker as $$
declare
  result jsonb;
begin
  perform util.require_admin();
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_DATE_RANGE';
  end if;
  with months as (
      select x::date as month from generate_series(date_trunc('month', p_from::timestamp),
        date_trunc('month', p_to::timestamp), interval '1 month') x
  ), payments as (
      select date_trunc('month', received_at at time zone 'Africa/Cairo')::date as month, sum(amount) as total
      from finance.payments where voided_at is null
        and (received_at at time zone 'Africa/Cairo')::date between p_from and p_to group by 1
  ), donations as (
      select date_trunc('month', received_at at time zone 'Africa/Cairo')::date as month, sum(amount) as total
      from finance.donations where voided_at is null
        and (received_at at time zone 'Africa/Cairo')::date between p_from and p_to group by 1
  ), expenses as (
      select date_trunc('month', spent_on::timestamp)::date as month, sum(amount) as total
      from finance.expenses where voided_at is null and spent_on between p_from and p_to group by 1
  ), sessions as (
      select date_trunc('month', starts_at at time zone 'Africa/Cairo')::date as month,
        count(*) filter (where status = 'attended') as attended,
        count(*) filter (where status = 'no_show') as no_show,
        count(*) filter (where status in ('cancelled', 'cancelled_by_therapist')) as cancelled
      from booking.bookings where (starts_at at time zone 'Africa/Cairo')::date between p_from and p_to group by 1
  )
    select coalesce(jsonb_agg(jsonb_build_object('month', m.month, 'revenue', coalesce(p.total, 0),
      'donations', coalesce(d.total, 0), 'expenses', coalesce(e.total, 0), 'attended', coalesce(s.attended, 0),
      'no_show', coalesce(s.no_show, 0), 'cancelled', coalesce(s.cancelled, 0)) order by m.month), '[]'::jsonb)
    into result from months m left join payments p using(month) left join donations d using(month)
      left join expenses e using(month) left join sessions s using(month);
  return result;
end
$$;
revoke all on function finance.dashboard_trends(date, date) from public;
grant execute on function finance.dashboard_trends(date, date) to authenticated;
commit;
notify pgrst, 'reload schema';
