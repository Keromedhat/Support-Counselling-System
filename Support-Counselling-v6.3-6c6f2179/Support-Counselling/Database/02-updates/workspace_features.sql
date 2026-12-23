-- تسويات المشيرين وربط المصروفات وملخص حساب المستفيد.
-- يُشغّل بعد updates.sql وcounselor_shares.sql وdashboard_layout.sql.
-- يمكن ربط المصروفات السابقة بالمشير دون تكرارها.
begin;
create table if not exists finance.counselor_settlements (
  id uuid primary key default gen_random_uuid(),
  therapist_id uuid not null references core.therapists(id),
  expense_id uuid not null unique references finance.expenses(id),
  created_at timestamptz not null default now()
);
create index if not exists counselor_settlements_therapist_idx
  on finance.counselor_settlements(therapist_id);
alter table finance.counselor_settlements enable row level security;
drop policy if exists counselor_settlements_admin on finance.counselor_settlements;
create policy counselor_settlements_admin on finance.counselor_settlements
  for all to authenticated using (util.is_admin()) with check (util.is_admin());
grant select, insert on finance.counselor_settlements to authenticated;

-- الأرصدة والمدفوعات حتى نهاية الفترة.
create or replace function finance.counselor_settlement_overview(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker as $$
declare
  result jsonb;
begin
  perform util.require_admin();
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_DATE_RANGE';
  end if;
  with earnings as (
      select therapist_id,
        coalesce(sum(counselor_share_amount) filter (where session_date <= p_to), 0) as earned,
        coalesce(sum(counselor_share_amount) filter (where session_date between p_from and p_to), 0) as earned_period,
        count(*) filter (where session_date between p_from and p_to) as attended_period,
        count(*) filter (where session_date <= p_to and counselor_share_amount is null) as missing
      from booking.v_sessions where status = 'attended' and session_date <= p_to group by therapist_id
  ), attendance as (
      select therapist_id, count(*) filter (where status = 'no_show') as no_show_period
      from booking.v_sessions where session_date between p_from and p_to group by therapist_id
  ), payments as (
      select s.therapist_id,
        coalesce(sum(e.amount) filter (where e.spent_on <= p_to), 0) as paid,
        coalesce(sum(e.amount) filter (where e.spent_on between p_from and p_to), 0) as paid_period
      from finance.counselor_settlements s join finance.expenses e on e.id = s.expense_id
      where e.voided_at is null group by s.therapist_id
  ), counselor_rows as (
      select t.id, t.full_name, coalesce(e.earned, 0) as earned, coalesce(e.earned_period, 0) as earned_period,
        coalesce(p.paid, 0) as paid, coalesce(p.paid_period, 0) as paid_period,
        coalesce(e.earned, 0)-coalesce(p.paid, 0) as balance, coalesce(e.missing, 0) as missing,
        coalesce(e.attended_period, 0) as attended_period, coalesce(a.no_show_period, 0) as no_show_period
      from core.therapists t left join earnings e on e.therapist_id = t.id
        left join payments p on p.therapist_id = t.id left join attendance a on a.therapist_id = t.id
  )
    select jsonb_build_object(
      'counselors', coalesce((select jsonb_agg(to_jsonb(r) order by r.full_name) from counselor_rows r), '[]'::jsonb),
      'unlinked_count', (select count(*) from finance.expenses e where e.voided_at is null
        and e.category = 'مدفوعات المشيرين' and not exists
        (select 1 from finance.counselor_settlements s where s.expense_id = e.id)),
      'unlinked_amount', coalesce((select sum(e.amount) from finance.expenses e where e.voided_at is null
        and e.category = 'مدفوعات المشيرين' and not exists
        (select 1 from finance.counselor_settlements s where s.expense_id = e.id)), 0)
  ) into result;
  return result;
end
$$;

-- ربط مصروف سابق بمشير دون تكرار الحركة.
create or replace function finance.link_counselor_expense(p_therapist uuid, p_expense uuid)
returns uuid language plpgsql security invoker as $$
declare
  e finance.expenses%rowtype;
  sid uuid;
begin
  perform util.require_admin();
  perform 1 from core.therapists where id = p_therapist for update;
  if not found then
    raise exception 'THERAPIST_NOT_FOUND';
  end if;
  select * into e from finance.expenses where id = p_expense for update;
  if not found or e.voided_at is not null or e.category <> 'مدفوعات المشيرين' then
    raise exception 'INVALID_COUNSELOR_EXPENSE';
  end if;
  if exists (select 1 from finance.counselor_settlements where expense_id = p_expense) then
    raise exception 'EXPENSE_ALREADY_LINKED';
  end if;
  insert into finance.counselor_settlements(therapist_id, expense_id)
    values (p_therapist, p_expense) returning id into sid;
  return sid;
end
$$;

-- تسجيل صرف مرتبط بمصروف بعد التحقق من الرصيد.
create or replace function finance.record_counselor_settlement(
  p_therapist uuid, p_amount numeric, p_method text, p_spent_on date, p_note text default null)
returns uuid language plpgsql security invoker as $$
declare
  earned numeric;
  paid numeric;
  eid uuid;
  sid uuid;
  today date;
  note text;
  counselor_name text;
begin
  perform util.require_admin();
  today := (now() at time zone 'Africa/Cairo')::date;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2)
    or p_method is null or p_method not in ('cash', 'transfer') or p_spent_on is null or p_spent_on > today then
    raise exception 'INVALID_SETTLEMENT';
  end if;
  perform 1 from core.therapists where id = p_therapist for update;
  if not found then
    raise exception 'THERAPIST_NOT_FOUND';
  end if;
  if exists (select 1 from finance.expenses e where e.voided_at is null
    and e.category = 'مدفوعات المشيرين' and not exists
    (select 1 from finance.counselor_settlements s where s.expense_id = e.id)) then
    raise exception 'LINK_EXISTING_COUNSELOR_EXPENSES_FIRST';
  end if;
  select coalesce(sum(counselor_share_amount), 0) into earned from booking.v_sessions
    where therapist_id = p_therapist and status = 'attended' and session_date <= p_spent_on;
  select coalesce(sum(e.amount), 0) into paid from finance.counselor_settlements s
    join finance.expenses e on e.id = s.expense_id
    where s.therapist_id = p_therapist and e.voided_at is null;
  if p_amount > earned-paid then
    raise exception 'SETTLEMENT_EXCEEDS_BALANCE';
  end if;
  -- تستخدم دالة المصروفات الحالية لاختيار الحساب وتسجيل بيانات العملية.
  select full_name into counselor_name from core.therapists where id = p_therapist;
  note := 'تسوية مستحقات ' || counselor_name || coalesce(' - ' || nullif(p_note, ''), '');
  eid := finance.record_expense(
    'مدفوعات المشيرين', p_amount, p_method::finance.pay_method_t, note, null, p_spent_on
  );
  insert into finance.counselor_settlements(therapist_id, expense_id)
    values (p_therapist, eid) returning id into sid;
  return sid;
end
$$;

-- ملخص حضور المستفيد ومدفوعاته والمتبقي.
create or replace function finance.beneficiary_account_summary(p_beneficiary uuid)
returns jsonb language plpgsql stable security invoker as $$
declare
  result jsonb;
begin
  perform util.require_admin();
  select jsonb_build_object(
      'attended', count(*) filter (where status = 'attended'),
      'no_show', count(*) filter (where status = 'no_show'),
      'upcoming', count(*) filter (where status in ('held', 'confirmed') and starts_at > now()),
      'paid', coalesce(sum(paid) filter (where status in ('confirmed', 'attended', 'no_show')), 0),
      'funded', coalesce(sum(funded) filter (where status in ('confirmed', 'attended', 'no_show')), 0),
      'remaining', coalesce(sum(greatest(remaining, 0)) filter (where status in ('confirmed', 'attended', 'no_show')
        and amount_due is not null), 0),
      'unpriced', count(*) filter (where status in ('confirmed', 'attended') and amount_due is null)
  ) into result from booking.v_sessions where beneficiary_id = p_beneficiary;
  return result;
end
$$;
revoke all on function finance.counselor_settlement_overview(date, date),
  finance.link_counselor_expense(uuid, uuid), finance.record_counselor_settlement(uuid, numeric, text, date, text),
  finance.beneficiary_account_summary(uuid) from public;
grant execute on function finance.counselor_settlement_overview(date, date),
  finance.link_counselor_expense(uuid, uuid), finance.record_counselor_settlement(uuid, numeric, text, date, text),
  finance.beneficiary_account_summary(uuid) to authenticated;
commit;
notify pgrst, 'reload schema';
