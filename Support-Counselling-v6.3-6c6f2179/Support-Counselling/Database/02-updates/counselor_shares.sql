-- نسب المشيرين وحفظ حصة الجلسة وملخص المستحقات.
-- يُشغّل بعد المخطط الأصلي وملف updates.sql، مع أخذ نسخة احتياطية أولاً.
-- تبقى الجلسات القديمة بلا حصة حتى يطبّق المدير النسبة عليها.
begin;
alter table core.therapists add column if not exists share_percent numeric(5, 2);
alter table core.therapists alter column share_percent set default 100;
alter table booking.bookings add column if not exists counselor_share_percent numeric(5, 2);
alter table booking.bookings add column if not exists counselor_share_amount numeric(10, 2);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'therapist_share_percent_range' and conrelid = 'core.therapists'::regclass) then
    alter table core.therapists add constraint therapist_share_percent_range check (share_percent between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'booking_counselor_share_range' and conrelid = 'booking.bookings'::regclass) then
    alter table booking.bookings add constraint booking_counselor_share_range check (
        (counselor_share_percent is null and counselor_share_amount is null) or
        (counselor_share_percent is not null and counselor_share_amount is not null
         and counselor_share_percent between 0 and 100 and amount_due is not null
         and counselor_share_amount between 0 and amount_due and status = 'attended')
    );
  end if;
end
$$;

-- تثبيت نسبة المشير عند تسجيل الحضور.
create or replace function booking.snapshot_counselor_share() returns trigger
language plpgsql as $$
declare
  pct numeric;
begin
  if new.status <> 'attended' then
    new.counselor_share_percent := null;
    new.counselor_share_amount := null;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'attended' and old.therapist_id = new.therapist_id then
      new.counselor_share_percent := old.counselor_share_percent;
      if old.counselor_share_percent is null then
        new.counselor_share_amount := null;
      else
        new.counselor_share_amount := round(new.amount_due * old.counselor_share_percent / 100, 2);
      end if;
      return new;
    end if;
  end if;
  select share_percent into strict pct from core.therapists where id = new.therapist_id;
  if pct is null then
    new.counselor_share_percent := null;
    new.counselor_share_amount := null;
    return new;
  end if;
  new.counselor_share_percent := pct;
  new.counselor_share_amount := round(new.amount_due * pct / 100, 2);
  return new;
end
$$;
drop trigger if exists zz_snapshot_counselor_share on booking.bookings;
create trigger zz_snapshot_counselor_share before insert or update of status, amount_due, therapist_id
  on booking.bookings for each row execute function booking.snapshot_counselor_share();

-- تُضاف الأعمدة في نهاية العرض للحفاظ على ترتيب الأعمدة السابقة.
create or replace view booking.v_sessions with (security_invoker = true) as
select b.id as booking_id,
       (b.starts_at at time zone 'Africa/Cairo')::date as session_date,
       b.starts_at, b.ends_at, b.duration_minutes, b.status, b.session_type,
       b.beneficiary_id, be.full_name as beneficiary_name, be.age as beneficiary_age,
       b.therapist_id, t.full_name as therapist_name, r.name as room_name,
       b.hourly_price_snapshot, b.amount_due,
       coalesce(p.paid, 0) as paid, coalesce(d.funded, 0) as funded,
       case when b.amount_due is null then null else b.amount_due-coalesce(p.paid, 0)-coalesce(d.funded, 0) end as remaining,
       b.counselor_share_percent, b.counselor_share_amount,
       case when b.counselor_share_amount is null then null else b.amount_due-b.counselor_share_amount end as center_share_amount
from booking.bookings b
join core.beneficiaries be on be.id = b.beneficiary_id
join core.therapists t on t.id = b.therapist_id
join core.rooms r on r.id = b.room_id
left join (select booking_id, sum(amount) as paid from finance.payments where voided_at is null group by booking_id) p on p.booking_id = b.id
left join (select booking_id, sum(amount) as funded from finance.donation_allocations where voided_at is null group by booking_id) d on d.booking_id = b.id;
grant select on booking.v_sessions to authenticated, service_role;

-- تطبيق النسبة المحفوظة على الجلسات القديمة غير المحسوبة.
create or replace function finance.apply_counselor_shares(p_therapist uuid)
returns integer language plpgsql security invoker as $$
declare
  pct numeric;
  n integer;
begin
  perform util.require_admin();
  select share_percent into strict pct from core.therapists where id = p_therapist;
  if pct is null then
    raise exception 'COUNSELOR_SHARE_REQUIRED';
  end if;
  perform util.set_reason('Apply saved counselor share to unallocated attended sessions');
  update booking.bookings set counselor_share_percent = pct,
      counselor_share_amount = round(amount_due*pct/100, 2)
    where therapist_id = p_therapist and status = 'attended' and counselor_share_percent is null;
  get diagnostics n = row_count;
  perform util.set_reason('');
  return n;
end
$$;

-- حساب مستحقات المشيرين ونصيب المركز.
create or replace function finance.counselor_share_summary(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker as $$
declare
  result jsonb;
begin
  perform util.require_admin();
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_DATE_RANGE';
  end if;
  with sessions as (
      select v.therapist_id, v.therapist_name, v.status,
        coalesce(v.amount_due, round(core.hourly_price_on(v.therapist_id, v.session_type, v.session_date)*v.duration_minutes/60.0, 2)) as gross,
        case when v.status = 'attended' then v.counselor_share_amount
             else round(core.hourly_price_on(v.therapist_id, v.session_type, v.session_date)*v.duration_minutes/60.0*t.share_percent/100, 2) end as share
      from booking.v_sessions v join core.therapists t on t.id = v.therapist_id
      where v.session_date between p_from and p_to and v.status in ('confirmed', 'attended')
  ), per_counselor as (
      select therapist_id, therapist_name, count(*) filter (where status = 'attended') as attended,
        coalesce(sum(gross) filter (where status = 'attended'), 0) as gross,
        coalesce(sum(share) filter (where status = 'attended'), 0) as share,
        coalesce(sum(gross-share) filter (where status = 'attended'), 0) as center,
        count(*) filter (where status = 'attended' and share is null) as missing
      from sessions group by therapist_id, therapist_name
  )
    select jsonb_build_object(
      'accrued_share', coalesce(sum(share) filter (where status = 'attended'), 0),
      'accrued_center', coalesce(sum(gross-share) filter (where status = 'attended'), 0),
      'expected_share', coalesce(sum(share), 0),
      'expected_center', coalesce(sum(gross-share), 0),
      'missing_attended', count(*) filter (where status = 'attended' and share is null),
      'missing_expected', count(*) filter (where share is null),
      'payout_expenses', coalesce((select sum(amount) from finance.expenses
        where voided_at is null and category = 'مدفوعات المشيرين' and spent_on between p_from and p_to), 0),
      'counselors', coalesce((select jsonb_agg(to_jsonb(c) order by c.therapist_name) from per_counselor c), '[]'::jsonb)
  ) into result from sessions;
  return result;
end
$$;
revoke all on function finance.apply_counselor_shares(uuid), finance.counselor_share_summary(date, date) from public;
grant execute on function finance.apply_counselor_shares(uuid), finance.counselor_share_summary(date, date) to authenticated;
commit;
notify pgrst, 'reload schema';
