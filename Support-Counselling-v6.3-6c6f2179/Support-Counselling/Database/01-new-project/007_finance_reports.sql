-- =====================================================================
-- Center Management System  |  007_finance_reports.sql
-- Movements list, donations list, report summary, audit view, and merging duplicate beneficiaries.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Every money movement in one list (payments, donations, expenses, transfers, allocations)
-- ---------------------------------------------------------------------
create or replace view finance.v_movements with (security_invoker = true) as
select m.*, (m.happened_at at time zone 'Africa/Cairo')::date as happened_date
from (
  select 'payment'::text as kind, p.id, p.received_at as happened_at, p.amount, 1 as direction,
         a.name::text as account_name, ad.full_name::text as by_name,
         ('دفع جلسة: ' || be.full_name)::text as label,
         p.proof_file_path::text as proof, p.voided_at, p.void_reason::text as void_reason
  from finance.payments p
  join finance.accounts a on a.id = p.account_id
  join core.admins ad on ad.id = p.received_by
  join booking.bookings b on b.id = p.booking_id
  join core.beneficiaries be on be.id = b.beneficiary_id
  union all
  select 'donation', d.id, d.received_at, d.amount, 1, a.name, ad.full_name,
         'تبرع' || coalesce(' من ' || d.donor_name, ''), d.proof_file_path, d.voided_at, d.void_reason
  from finance.donations d
  join finance.accounts a on a.id = d.account_id
  join core.admins ad on ad.id = d.received_by
  union all
  select 'expense', e.id, (e.spent_on::timestamp at time zone 'Africa/Cairo'), e.amount, -1, a.name, ad.full_name,
         'مصروف: ' || e.category || coalesce(' - ' || e.description, ''), e.receipt_file_path, e.voided_at, e.void_reason
  from finance.expenses e
  join finance.accounts a on a.id = e.account_id
  join core.admins ad on ad.id = e.paid_by
  union all
  select 'transfer', t.id, t.transferred_at, t.amount, 0, fa.name || ' إلى ' || ta.name, ad.full_name,
         'تحويل بين الحسابات' || coalesce(': ' || t.note, ''), null, t.voided_at, t.void_reason
  from finance.account_transfers t
  join finance.accounts fa on fa.id = t.from_account
  join finance.accounts ta on ta.id = t.to_account
  join core.admins ad on ad.id = t.by_admin
  union all
  select 'allocation', al.id, al.allocated_at, al.amount, 0, null, ad.full_name,
         'تخصيص تبرع لجلسة ' || be.full_name, null, al.voided_at, al.void_reason
  from finance.donation_allocations al
  join core.admins ad on ad.id = al.allocated_by
  join booking.bookings b on b.id = al.booking_id
  join core.beneficiaries be on be.id = b.beneficiary_id
) m;

create or replace view finance.v_donations with (security_invoker = true) as
select d.id as donation_id, d.amount, d.donor_name, d.method::text as method, d.received_at, d.note,
       coalesce(a.used, 0) as allocated, d.amount - coalesce(a.used, 0) as remaining
from finance.donations d
left join (select donation_id, sum(amount) as used from finance.donation_allocations
           where voided_at is null group by donation_id) a on a.donation_id = d.id
where d.voided_at is null;

-- ---------------------------------------------------------------------
-- 2) Report for a date range (Cairo dates). Keeps the three numbers apart:
--    session value due / paid by the beneficiary / funded by donations.
-- ---------------------------------------------------------------------
create or replace function finance.report_summary(p_from date, p_to date) returns jsonb
language sql stable as $$
  with pays as (select * from finance.payments where voided_at is null
                  and (received_at at time zone 'Africa/Cairo')::date between p_from and p_to),
       dons as (select * from finance.donations where voided_at is null
                  and (received_at at time zone 'Africa/Cairo')::date between p_from and p_to),
       alcs as (select * from finance.donation_allocations where voided_at is null
                  and (allocated_at at time zone 'Africa/Cairo')::date between p_from and p_to),
       exps as (select * from finance.expenses where voided_at is null and spent_on between p_from and p_to),
       ses  as (select * from booking.v_sessions where session_date between p_from and p_to)
  select jsonb_build_object(
    'collected_cash',       coalesce((select sum(amount) from pays where method = 'cash'), 0),
    'collected_transfer',   coalesce((select sum(amount) from pays where method = 'transfer'), 0),
    'donations_received',   coalesce((select sum(amount) from dons), 0),
    'donations_allocated',  coalesce((select sum(amount) from alcs), 0),
    'donations_remaining_now', coalesce((select sum(remaining) from finance.v_donations), 0),
    'expenses_total',       coalesce((select sum(amount) from exps), 0),
    'expenses_by_category', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'total', t) order by t desc)
                                      from (select category, sum(amount) as t from exps group by category) x), '[]'::jsonb),
    'unpaid_total',         coalesce((select sum(remaining) from ses where status = 'attended' and remaining > 0), 0),
    'unpaid_sessions',      (select count(*) from ses where status = 'attended' and remaining > 0),
    'sessions_attended',    (select count(*) from ses where status = 'attended'),
    'sessions_no_show',     (select count(*) from ses where status = 'no_show'),
    'sessions_cancelled',   (select count(*) from ses where status in ('cancelled', 'cancelled_by_therapist')),
    'sessions_value',       coalesce((select sum(amount_due) from ses where status = 'attended'), 0),
    'therapists', coalesce((
      select jsonb_agg(jsonb_build_object('therapist', therapist_name, 'sessions', n, 'due', due,
                                          'paid', paid, 'funded', funded, 'no_show', ns) order by n desc)
      from (select therapist_name,
                   count(*) filter (where status = 'attended') as n,
                   coalesce(sum(amount_due) filter (where status = 'attended'), 0) as due,
                   coalesce(sum(paid)       filter (where status = 'attended'), 0) as paid,
                   coalesce(sum(funded)     filter (where status = 'attended'), 0) as funded,
                   count(*) filter (where status = 'no_show') as ns
            from ses group by therapist_name) t
      where n > 0 or ns > 0), '[]'::jsonb),
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'balance', balance))
                          from finance.v_account_balances), '[]'::jsonb)
  )
$$;

-- ---------------------------------------------------------------------
-- 3) Audit log with admin names
-- ---------------------------------------------------------------------
create or replace view audit.v_log with (security_invoker = true) as
select l.id, l.created_at, l.actor, ad.full_name as admin_name, l.action, l.table_name,
       l.record_id, l.reason, l.old_data, l.new_data
from audit.log l
left join core.admins ad on ad.id = l.admin_id;

-- ---------------------------------------------------------------------
-- 4) Merge a duplicate beneficiary into another record (the "into" record stays)
-- ---------------------------------------------------------------------
create or replace function core.merge_beneficiaries(p_from uuid, p_into uuid, p_reason text)
returns jsonb language plpgsql as $$
declare n_ph int; n_bk int; n_vi int; n_wl int;
begin
  perform util.require_admin();
  if p_from = p_into then raise exception 'SAME_BENEFICIARY'; end if;
  if p_reason is null or btrim(p_reason) = '' then raise exception 'REASON_REQUIRED'; end if;
  if (select count(*) from core.beneficiaries where id in (p_from, p_into) and merged_into is null) <> 2 then
    raise exception 'BENEFICIARY_NOT_FOUND';
  end if;

  perform util.set_reason('merge beneficiaries: ' || p_reason);

  insert into core.beneficiary_phones (beneficiary_id, phone, owner)
  select p_into, phone, owner from core.beneficiary_phones where beneficiary_id = p_from
  on conflict (beneficiary_id, phone) do nothing;
  get diagnostics n_ph = row_count;

  update booking.bookings   set beneficiary_id = p_into where beneficiary_id = p_from;  get diagnostics n_bk = row_count;
  update booking.violations set beneficiary_id = p_into where beneficiary_id = p_from;  get diagnostics n_vi = row_count;

  update booking.waiting_list w set status = 'cancelled'
   where w.beneficiary_id = p_from and w.status in ('waiting', 'offered')
     and exists (select 1 from booking.waiting_list x
                 where x.beneficiary_id = p_into and x.therapist_id = w.therapist_id
                   and x.session_type = w.session_type and x.status in ('waiting', 'offered'));
  update booking.waiting_list set beneficiary_id = p_into where beneficiary_id = p_from;  get diagnostics n_wl = row_count;
  update comms.messages_log   set beneficiary_id = p_into where beneficiary_id = p_from;

  update core.beneficiaries
     set is_active = false, merged_into = p_into,
         notes = coalesce(notes || E'\n', '') || 'اتدمج في سجل تاني: ' || p_reason
   where id = p_from;

  perform util.set_reason('');
  return jsonb_build_object('phones', n_ph, 'bookings', n_bk, 'violations', n_vi, 'waiting', n_wl);
end $$;

-- ---------------------------------------------------------------------
-- 5) Grants
-- ---------------------------------------------------------------------
grant select on finance.v_movements, finance.v_donations, audit.v_log to authenticated, service_role;
revoke all on function finance.report_summary(date, date), core.merge_beneficiaries(uuid, uuid, text) from public;
grant execute on function finance.report_summary(date, date), core.merge_beneficiaries(uuid, uuid, text) to authenticated, service_role;
