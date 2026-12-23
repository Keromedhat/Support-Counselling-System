-- =====================================================================
-- Center Management System  |  004_functions.sql   (Phase 3: business logic)
-- All sensitive operations run INSIDE the database, in one transaction each.
-- n8n and the dashboard only call these functions (supabase.schema('booking').rpc(...)).
-- Errors are raised as 'CODE' or 'CODE: details' so n8n can branch on them.
-- Business rules implemented:
--   * cancel >= 24h before the session: no violation
--   * cancel < 24h before (confirmed booking), or no-show: violation + 7-day ban from ALL therapists
--   * an admin can waive a violation (reason required) or book a banned beneficiary (reason required)
--   * session price = hourly price x hours, frozen when attendance is recorded
--   * reschedule: if the new slot is free the booking just moves (no violation), but not within 2 hours of the session
-- =====================================================================
set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- 0) Helpers
-- ---------------------------------------------------------------------
create or replace function util.center_tz() returns text
language sql immutable as $$ select 'Africa/Cairo'::text $$;

create or replace function util.require_admin() returns uuid
language plpgsql stable as $$
declare v uuid;
begin
  v := util.current_admin_id();
  if v is null then raise exception 'ADMIN_REQUIRED'; end if;
  return v;
end $$;

-- the reason is picked up by the audit trigger (transaction-local)
create or replace function util.set_reason(p text) returns void
language sql as $$ select set_config('app.reason', coalesce(p, ''), true) $$;

-- ---------------------------------------------------------------------
-- 1) Beneficiaries: identify / register
-- ---------------------------------------------------------------------
-- Look up by phone and/or name. One phone can return several people (parent with 2 kids, spouses).
create or replace function core.find_beneficiaries(p_phone text default null, p_name text default null)
returns table (beneficiary_id uuid, full_name text, age smallint, is_minor boolean)
language sql stable as $$
  select distinct b.id, b.full_name, b.age, (b.age < 18)
  from core.beneficiaries b
  left join core.beneficiary_phones p on p.beneficiary_id = b.id
  where b.is_active and b.merged_into is null
    and (p_phone is null or p.phone = p_phone)
    and (p_name  is null or b.name_normalized = util.normalize_ar(p_name))
    and (p_phone is not null or p_name is not null)
$$;

create or replace function core.register_beneficiary(
  p_phone text, p_full_name text, p_age int, p_is_married boolean, p_guardian_name text default null)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into core.beneficiaries (full_name, age, is_married, guardian_name)
  values (btrim(p_full_name), p_age, p_is_married, p_guardian_name)
  returning id into v_id;

  insert into core.beneficiary_phones (beneficiary_id, phone, owner, is_primary)
  values (v_id, p_phone, case when p_age < 18 then 'guardian' else 'self' end::core.phone_owner_t, true);
  return v_id;
end $$;

-- Attach a new phone to an existing person (after the bot confirmed name + age)
create or replace function core.link_phone(p_beneficiary uuid, p_phone text, p_owner core.phone_owner_t default 'self')
returns void language sql as $$
  insert into core.beneficiary_phones (beneficiary_id, phone, owner)
  values (p_beneficiary, p_phone, p_owner)
  on conflict (beneficiary_id, phone) do nothing
$$;

-- ---------------------------------------------------------------------
-- 2) Matching therapists for a new beneficiary
-- ---------------------------------------------------------------------
create or replace function core.find_matching_therapists(
  p_age int, p_is_married boolean, p_session_type core.session_type_t,
  p_specialty core.specialty_t default 'counseling')
returns table (therapist_id uuid, full_name text, specialty core.specialty_t, hourly_price numeric)
language sql stable as $$
  select t.id, t.full_name, t.specialty,
         core.hourly_price_on(t.id, p_session_type, (now() at time zone util.center_tz())::date)
  from core.therapists t
  where t.is_active
    and t.specialty = p_specialty
    and ((p_session_type = 'individual' and t.accepts_individual)
      or (p_session_type = 'couple'     and t.accepts_couple))
    and (t.min_age is null or p_age >= t.min_age)
    and (t.max_age is null or p_age <= t.max_age)
    and (not t.married_only or coalesce(p_is_married, false))
    and core.hourly_price_on(t.id, p_session_type, (now() at time zone util.center_tz())::date) is not null
  order by t.full_name
$$;

-- ---------------------------------------------------------------------
-- 3) Slots and rooms
-- ---------------------------------------------------------------------
-- A booking blocks its slot if confirmed/attended, or held and the hold has not expired
create or replace function booking.blocks_slot(p_status booking.booking_status_t, p_hold timestamptz)
returns boolean language sql stable as $$
  select p_status in ('confirmed', 'attended') or (p_status = 'held' and p_hold > now())
$$;

-- Returns the location id if [start, end) is fully inside one of the therapist's availability windows
create or replace function booking.within_availability(p_therapist uuid, p_start timestamptz, p_end timestamptz)
returns uuid language sql stable as $$
  with l as (select (p_start at time zone util.center_tz()) as s, (p_end at time zone util.center_tz()) as e)
  select a.location_id
  from core.availability a, l
  where a.therapist_id = p_therapist and a.is_active
    and l.s::date = l.e::date
    and (
         (a.kind = 'weekly' and a.weekday = extract(dow from l.s)::int
            and not exists (select 1 from core.availability x
                            where x.therapist_id = p_therapist and x.is_active
                              and x.kind = 'exception_off' and x.on_date = l.s::date))
      or (a.kind = 'exception_open' and a.on_date = l.s::date)
    )
    and l.s::time >= a.start_time and l.e::time <= a.end_time
  limit 1
$$;

create or replace function booking.pick_room(p_location uuid, p_start timestamptz, p_end timestamptz)
returns uuid language sql stable as $$
  select r.id
  from core.rooms r
  where r.location_id = p_location and r.is_active
    and not exists (select 1 from booking.bookings b
                    where b.room_id = r.id and booking.blocks_slot(b.status, b.hold_expires_at)
                      and tstzrange(b.starts_at, b.ends_at) && tstzrange(p_start, p_end))
  order by r.name
  limit 1
$$;

-- Free slots for one therapist: inside availability, not already booked, and at least one room free
create or replace function booking.available_slots(
  p_therapist uuid, p_from date, p_to date, p_duration_minutes int default 60, p_step_minutes int default 30)
returns table (slot_start timestamptz, slot_end timestamptz, location_id uuid, free_rooms int)
language sql stable as $$
  with days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ),
  windows as (
    select d.day, a.location_id, a.start_time, a.end_time
    from days d
    join core.availability a
      on a.therapist_id = p_therapist and a.is_active and a.kind = 'weekly'
     and a.weekday = extract(dow from d.day)::int
    where not exists (select 1 from core.availability x
                      where x.therapist_id = p_therapist and x.is_active
                        and x.kind = 'exception_off' and x.on_date = d.day)
    union all
    select a.on_date, a.location_id, a.start_time, a.end_time
    from core.availability a
    where a.therapist_id = p_therapist and a.is_active and a.kind = 'exception_open'
      and a.on_date between p_from and p_to
  ),
  cand as (
    select w.location_id as loc,
           ((w.day + w.start_time + make_interval(mins => m)) at time zone util.center_tz()) as s
    from windows w
    cross join lateral generate_series(
         0, (extract(epoch from (w.end_time - w.start_time)) / 60)::int - p_duration_minutes, p_step_minutes) m
  ),
  slots as (
    select loc, s as st, s + make_interval(mins => p_duration_minutes) as en from cand
  )
  select s.st, s.en, s.loc, fr.free
  from slots s
  cross join lateral (
    select count(*)::int as free
    from core.rooms r
    where r.location_id = s.loc and r.is_active
      and not exists (select 1 from booking.bookings b
                      where b.room_id = r.id and booking.blocks_slot(b.status, b.hold_expires_at)
                        and tstzrange(b.starts_at, b.ends_at) && tstzrange(s.st, s.en))
  ) fr
  where s.st > now()
    and fr.free > 0
    and not exists (select 1 from booking.bookings b
                    where b.therapist_id = p_therapist and booking.blocks_slot(b.status, b.hold_expires_at)
                      and tstzrange(b.starts_at, b.ends_at) && tstzrange(s.st, s.en))
  order by s.st
$$;

-- ---------------------------------------------------------------------
-- 4) Booking lifecycle
-- ---------------------------------------------------------------------
create or replace function booking.expire_holds() returns int
language plpgsql as $$
declare n int;
begin
  update booking.bookings set status = 'expired'
   where status = 'held' and hold_expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

-- Latest active ban end, or null
create or replace function booking.ban_until(p_beneficiary uuid) returns timestamptz
language sql stable as $$
  select max(ban_until) from booking.violations
  where beneficiary_id = p_beneficiary and waived_at is null and ban_until > now()
$$;

-- Creates a 30-minute HOLD. The room is picked automatically.
create or replace function booking.create_booking(
  p_beneficiary uuid, p_therapist uuid, p_session_type core.session_type_t,
  p_starts_at timestamptz, p_duration_minutes int,
  p_source text default 'whatsapp', p_override_reason text default null)
returns uuid language plpgsql as $$
declare
  b core.beneficiaries%rowtype;
  t core.therapists%rowtype;
  v_end timestamptz; v_loc uuid; v_room uuid; v_id uuid;
begin
  perform booking.expire_holds();

  select * into b from core.beneficiaries where id = p_beneficiary and is_active;
  if not found then raise exception 'BENEFICIARY_NOT_FOUND'; end if;
  select * into t from core.therapists where id = p_therapist and is_active;
  if not found then raise exception 'THERAPIST_NOT_ACTIVE'; end if;
  if p_starts_at <= now() then raise exception 'SLOT_IN_PAST'; end if;

  if (t.min_age is not null and b.age < t.min_age) or (t.max_age is not null and b.age > t.max_age) then
    raise exception 'AGE_NOT_ACCEPTED: % does not accept age %', t.full_name, b.age;
  end if;
  if t.married_only and not coalesce(b.is_married, false) then
    raise exception 'MARRIED_ONLY: % accepts married beneficiaries only', t.full_name;
  end if;

  if booking.is_banned(p_beneficiary) then
    if p_override_reason is null or btrim(p_override_reason) = '' then
      raise exception 'BENEFICIARY_BANNED: until %', booking.ban_until(p_beneficiary);
    end if;
    perform util.require_admin();
    perform util.set_reason('ban override: ' || p_override_reason);
  end if;

  v_end := p_starts_at + make_interval(mins => p_duration_minutes);
  v_loc := booking.within_availability(p_therapist, p_starts_at, v_end);
  if v_loc is null then raise exception 'OUTSIDE_AVAILABILITY'; end if;
  if core.hourly_price_on(p_therapist, p_session_type,
                          (p_starts_at at time zone util.center_tz())::date) is null then
    raise exception 'NO_PRICE_SET';
  end if;
  v_room := booking.pick_room(v_loc, p_starts_at, v_end);
  if v_room is null then raise exception 'NO_FREE_ROOM'; end if;

  begin
    insert into booking.bookings (beneficiary_id, therapist_id, room_id, session_type, starts_at,
                                  duration_minutes, status, hold_expires_at, source, created_by)
    values (p_beneficiary, p_therapist, v_room, p_session_type, p_starts_at,
            p_duration_minutes, 'held', now() + interval '30 minutes', p_source, util.current_admin_id())
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'SLOT_TAKEN';
  end;

  perform util.set_reason('');
  return v_id;
end $$;

create or replace function booking.confirm_booking(p_booking uuid) returns void
language plpgsql as $$
declare b booking.bookings%rowtype;
begin
  select * into b from booking.bookings where id = p_booking for update;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  if b.status = 'confirmed' then return; end if;                       -- idempotent
  if b.status <> 'held' or b.hold_expires_at <= now() then raise exception 'HOLD_EXPIRED_OR_INVALID'; end if;

  update booking.bookings set status = 'confirmed', hold_expires_at = null where id = p_booking;

  update booking.waiting_list set status = 'booked'
   where beneficiary_id = b.beneficiary_id and therapist_id = b.therapist_id
     and session_type = b.session_type and status in ('waiting', 'offered');
end $$;

-- p_by: 'beneficiary' (applies the late-cancel rule) or 'admin' (never creates a violation)
create or replace function booking.cancel_booking(p_booking uuid, p_by text, p_reason text default null)
returns jsonb language plpgsql as $$
declare b booking.bookings%rowtype; v_late boolean; v_ban timestamptz;
begin
  if p_by not in ('beneficiary', 'admin') then raise exception 'INVALID_CANCEL_SOURCE'; end if;
  if p_by = 'admin' then perform util.require_admin(); end if;

  select * into b from booking.bookings where id = p_booking for update;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  if b.status in ('cancelled', 'cancelled_by_therapist', 'expired') then
    return jsonb_build_object('already_cancelled', true);              -- idempotent
  end if;
  if b.status not in ('held', 'confirmed') then raise exception 'CANNOT_CANCEL_STATUS: %', b.status; end if;
  if b.starts_at <= now() then raise exception 'SESSION_ALREADY_STARTED'; end if;

  v_late := (b.starts_at - now()) < interval '24 hours';
  update booking.bookings
     set status = 'cancelled', cancelled_at = now(), cancelled_by = p_by,
         cancel_reason = p_reason, is_late_cancel = v_late, hold_expires_at = null
   where id = p_booking;

  if p_by = 'beneficiary' and v_late and b.status = 'confirmed' then
    insert into booking.violations (beneficiary_id, booking_id, kind)
    values (b.beneficiary_id, b.id, 'late_cancel')
    returning ban_until into v_ban;
  end if;
  return jsonb_build_object('late', v_late, 'banned_until', v_ban);
end $$;

create or replace function booking.waive_violation(p_violation uuid, p_reason text) returns void
language plpgsql as $$
declare v_admin uuid;
begin
  v_admin := util.require_admin();
  if p_reason is null or btrim(p_reason) = '' then raise exception 'REASON_REQUIRED'; end if;
  perform util.set_reason('waive violation: ' || p_reason);
  update booking.violations
     set waived_by = v_admin, waived_at = now(), waive_reason = p_reason
   where id = p_violation and waived_at is null;
  if not found then raise exception 'VIOLATION_NOT_FOUND_OR_ALREADY_WAIVED'; end if;
  perform util.set_reason('');
end $$;

-- ---------------------------------------------------------------------
-- 5) Attendance (admin on site)
-- ---------------------------------------------------------------------
create or replace function booking.record_attendance(p_booking uuid, p_attended boolean)
returns jsonb language plpgsql as $$
declare b booking.bookings%rowtype; v_admin uuid; v_price numeric; v_due numeric;
begin
  v_admin := util.require_admin();
  select * into b from booking.bookings where id = p_booking for update;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  if b.status <> 'confirmed' then raise exception 'INVALID_STATUS_FOR_ATTENDANCE: %', b.status; end if;

  if p_attended then
    v_price := core.hourly_price_on(b.therapist_id, b.session_type,
                                    (b.starts_at at time zone util.center_tz())::date);
    if v_price is null then raise exception 'NO_PRICE_SET'; end if;
    v_due := round(v_price * b.duration_minutes / 60.0, 2);
    update booking.bookings
       set status = 'attended', hourly_price_snapshot = v_price, amount_due = v_due,
           attended_marked_by = v_admin, attended_marked_at = now()
     where id = p_booking;
    return jsonb_build_object('status', 'attended', 'hourly_price', v_price, 'amount_due', v_due);
  end if;

  update booking.bookings
     set status = 'no_show', attended_marked_by = v_admin, attended_marked_at = now()
   where id = p_booking;
  insert into booking.violations (beneficiary_id, booking_id, kind)
  values (b.beneficiary_id, p_booking, 'no_show')
  on conflict (booking_id) do update
     set kind = 'no_show', occurred_at = now(), ban_until = now() + interval '7 days',
         waived_by = null, waived_at = null, waive_reason = null;
  return jsonb_build_object('status', 'no_show', 'banned_until', now() + interval '7 days');
end $$;

-- Fix a wrong click. p_to: 'confirmed' (undo) | 'attended' | 'no_show'. Reason is required.
create or replace function booking.correct_attendance(p_booking uuid, p_to text, p_reason text)
returns jsonb language plpgsql as $$
declare b booking.bookings%rowtype; v_admin uuid; v_result jsonb;
begin
  v_admin := util.require_admin();
  if p_reason is null or btrim(p_reason) = '' then raise exception 'REASON_REQUIRED'; end if;
  if p_to not in ('confirmed', 'attended', 'no_show') then raise exception 'INVALID_TARGET_STATUS'; end if;

  select * into b from booking.bookings where id = p_booking for update;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  if b.status not in ('confirmed', 'attended', 'no_show') then
    raise exception 'INVALID_STATUS_FOR_CORRECTION: %', b.status;
  end if;
  if exists (select 1 from finance.payments where booking_id = p_booking and voided_at is null)
     or exists (select 1 from finance.donation_allocations where booking_id = p_booking and voided_at is null) then
    raise exception 'VOID_PAYMENTS_FIRST';
  end if;

  perform util.set_reason('attendance correction: ' || p_reason);
  update booking.bookings
     set status = 'confirmed', amount_due = null, hourly_price_snapshot = null,
         attended_marked_by = null, attended_marked_at = null
   where id = p_booking;
  update booking.violations
     set waived_by = v_admin, waived_at = now(), waive_reason = 'attendance corrected: ' || p_reason
   where booking_id = p_booking and waived_at is null;

  if p_to = 'confirmed' then
    v_result := jsonb_build_object('status', 'confirmed');
  else
    v_result := booking.record_attendance(p_booking, p_to = 'attended');
  end if;
  perform util.set_reason('');
  return v_result;
end $$;

-- ---------------------------------------------------------------------
-- 6) Therapist apologizes: cancel his sessions in a time range, return who to message
-- ---------------------------------------------------------------------
create or replace function booking.therapist_cancel(
  p_therapist uuid, p_from timestamptz, p_to timestamptz, p_reason text default null)
returns table (affected_booking uuid, affected_beneficiary uuid, session_start timestamptz,
               therapist_name text, wa_phone text)
language plpgsql as $$
begin
  perform util.require_admin();
  perform util.set_reason('therapist unavailable: ' || coalesce(p_reason, ''));
  return query
    with upd as (
      update booking.bookings bk
         set status = 'cancelled_by_therapist', cancelled_at = now(), cancelled_by = 'therapist',
             cancel_reason = p_reason, hold_expires_at = null
       where bk.therapist_id = p_therapist and bk.status in ('held', 'confirmed')
         and bk.starts_at >= p_from and bk.starts_at < p_to
      returning bk.id, bk.beneficiary_id, bk.starts_at
    )
    select u.id, u.beneficiary_id, u.starts_at, th.full_name,
           (select ph.phone from core.beneficiary_phones ph
             where ph.beneficiary_id = u.beneficiary_id
             order by ph.is_primary desc, ph.created_at limit 1)
    from upd u join core.therapists th on th.id = p_therapist;
  perform util.set_reason('');
end $$;

-- Dashboard list: "affected by a therapist apology" + whether they have booked again since
create view booking.v_affected_by_therapist with (security_invoker = true) as
select b.id as booking_id, b.beneficiary_id, be.full_name as beneficiary_name,
       b.therapist_id, t.full_name as therapist_name, b.starts_at as original_start, b.cancelled_at,
       exists (select 1 from booking.bookings n
               where n.beneficiary_id = b.beneficiary_id and n.id <> b.id
                 and n.created_at > b.cancelled_at
                 and n.status in ('held', 'confirmed', 'attended')) as rebooked
from booking.bookings b
join core.beneficiaries be on be.id = b.beneficiary_id
join core.therapists t on t.id = b.therapist_id
where b.status = 'cancelled_by_therapist';

-- ---------------------------------------------------------------------
-- 7) Waiting list + weekly check-in
-- ---------------------------------------------------------------------
create or replace function booking.join_waiting_list(
  p_beneficiary uuid, p_therapist uuid, p_session_type core.session_type_t)
returns uuid language plpgsql as $$
declare v_kind booking.waiting_kind_t; v_id uuid;
begin
  v_kind := (case when exists (select 1 from booking.bookings
                               where beneficiary_id = p_beneficiary and status = 'attended')
                  then 'returning' else 'new' end)::booking.waiting_kind_t;
  insert into booking.waiting_list (beneficiary_id, therapist_id, session_type, kind)
  values (p_beneficiary, p_therapist, p_session_type, v_kind)
  on conflict (beneficiary_id, therapist_id, session_type) where status in ('waiting', 'offered')
  do nothing
  returning id into v_id;

  if v_id is null then                                                  -- already waiting: idempotent
    select id into v_id from booking.waiting_list
     where beneficiary_id = p_beneficiary and therapist_id = p_therapist
       and session_type = p_session_type and status in ('waiting', 'offered') limit 1;
  end if;
  return v_id;
end $$;

-- What the therapist sees: first name + age + type only. Returning beneficiaries first, then oldest first.
create or replace function booking.waiting_candidates(p_therapist uuid)
returns table (waiting_id uuid, first_name text, age smallint,
               wanted_type core.session_type_t, kind booking.waiting_kind_t, waiting_since timestamptz)
language sql stable as $$
  select w.id, split_part(b.full_name, ' ', 1), b.age, w.session_type, w.kind, w.created_at
  from booking.waiting_list w
  join core.beneficiaries b on b.id = w.beneficiary_id
  where w.therapist_id = p_therapist and w.status = 'waiting'
  order by (w.kind = 'returning') desc, w.created_at
$$;

create or replace function booking.offer_from_waiting(p_waiting_ids uuid[], p_checkin uuid default null)
returns int language plpgsql as $$
declare n int;
begin
  update booking.waiting_list
     set status = 'offered', offered_at = now(), checkin_id = p_checkin
   where id = any (p_waiting_ids) and status = 'waiting';
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function booking.start_weekly_checkin(p_therapist uuid, p_week_start date)
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into booking.weekly_checkins (therapist_id, week_start, status, asked_at, reply_deadline)
  values (p_therapist, p_week_start, 'pending', now(), now() + interval '48 hours')
  on conflict (therapist_id, week_start) do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from booking.weekly_checkins
     where therapist_id = p_therapist and week_start = p_week_start;
  end if;
  return v_id;
end $$;

create or replace function booking.record_checkin_reply(
  p_checkin uuid, p_working boolean, p_wants_new boolean default null)
returns void language sql as $$
  update booking.weekly_checkins
     set status = (case when p_working then 'working' else 'not_working' end)::booking.checkin_status_t,
         replied_at = now(),
         wants_new_beneficiaries = case when p_working then p_wants_new end
   where id = p_checkin and status in ('pending', 'no_reply')
$$;

create or replace function booking.close_overdue_checkins() returns int
language plpgsql as $$
declare n int;
begin
  update booking.weekly_checkins set status = 'no_reply'
   where status = 'pending' and reply_deadline < now();
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- 8) Money (admin on site). The account is chosen from the method: cash -> cash box, transfer -> bank.
-- ---------------------------------------------------------------------
create or replace function finance.account_for(p_method finance.pay_method_t) returns uuid
language sql stable as $$
  select id from finance.accounts
  where is_active and type = (case when p_method = 'cash' then 'cash' else 'bank' end)::finance.account_type_t
  order by created_at limit 1
$$;

create or replace function finance.record_payment(
  p_booking uuid, p_amount numeric, p_method finance.pay_method_t,
  p_proof_path text default null, p_note text default null)
returns uuid language plpgsql as $$
declare v_admin uuid; v_id uuid;
begin
  v_admin := util.require_admin();
  insert into finance.payments (booking_id, amount, method, account_id, received_by, proof_file_path, note)
  values (p_booking, p_amount, p_method, finance.account_for(p_method), v_admin, p_proof_path, p_note)
  returning id into v_id;
  return v_id;
end $$;

create or replace function finance.record_donation(
  p_amount numeric, p_method finance.pay_method_t, p_donor text default null,
  p_proof_path text default null, p_note text default null)
returns uuid language plpgsql as $$
declare v_admin uuid; v_id uuid;
begin
  v_admin := util.require_admin();
  insert into finance.donations (amount, donor_name, method, account_id, received_by, proof_file_path, note)
  values (p_amount, p_donor, p_method, finance.account_for(p_method), v_admin, p_proof_path, p_note)
  returning id into v_id;
  return v_id;
end $$;

create or replace function finance.allocate_donation(p_donation uuid, p_booking uuid, p_amount numeric)
returns uuid language plpgsql as $$
declare v_admin uuid; v_id uuid;
begin
  v_admin := util.require_admin();
  insert into finance.donation_allocations (donation_id, booking_id, amount, allocated_by)
  values (p_donation, p_booking, p_amount, v_admin)
  returning id into v_id;
  return v_id;
end $$;

create or replace function finance.record_expense(
  p_category text, p_amount numeric, p_method finance.pay_method_t,
  p_description text default null, p_receipt_path text default null, p_spent_on date default current_date)
returns uuid language plpgsql as $$
declare v_admin uuid; v_id uuid;
begin
  v_admin := util.require_admin();
  insert into finance.expenses (category, amount, spent_on, method, account_id, paid_by, description, receipt_file_path)
  values (p_category, p_amount, p_spent_on, p_method, finance.account_for(p_method), v_admin, p_description, p_receipt_path)
  returning id into v_id;
  return v_id;
end $$;

create or replace function finance.record_transfer(
  p_from_account uuid, p_to_account uuid, p_amount numeric, p_note text default null)
returns uuid language plpgsql as $$
declare v_admin uuid; v_id uuid;
begin
  v_admin := util.require_admin();
  insert into finance.account_transfers (from_account, to_account, amount, by_admin, note)
  values (p_from_account, p_to_account, p_amount, v_admin, p_note)
  returning id into v_id;
  return v_id;
end $$;

-- Financial records are never deleted: they are voided with a reason
-- p_kind: payment | allocation | donation | expense | transfer
create or replace function finance.void_record(p_kind text, p_id uuid, p_reason text) returns void
language plpgsql as $$
declare v_admin uuid;
begin
  v_admin := util.require_admin();
  if p_reason is null or btrim(p_reason) = '' then raise exception 'REASON_REQUIRED'; end if;
  perform util.set_reason('void ' || p_kind || ': ' || p_reason);

  if p_kind = 'payment' then
    update finance.payments set voided_at = now(), voided_by = v_admin, void_reason = p_reason
     where id = p_id and voided_at is null;
  elsif p_kind = 'allocation' then
    update finance.donation_allocations set voided_at = now(), voided_by = v_admin, void_reason = p_reason
     where id = p_id and voided_at is null;
  elsif p_kind = 'donation' then
    update finance.donations set voided_at = now(), voided_by = v_admin, void_reason = p_reason
     where id = p_id and voided_at is null;
  elsif p_kind = 'expense' then
    update finance.expenses set voided_at = now(), voided_by = v_admin, void_reason = p_reason
     where id = p_id and voided_at is null;
  elsif p_kind = 'transfer' then
    update finance.account_transfers set voided_at = now(), voided_by = v_admin, void_reason = p_reason
     where id = p_id and voided_at is null;
  else
    raise exception 'INVALID_KIND';
  end if;

  if not found then raise exception 'NOT_FOUND_OR_ALREADY_VOIDED'; end if;
  perform util.set_reason('');
end $$;

-- ---------------------------------------------------------------------
-- 4b) Reschedule: if the new slot is available, the booking simply moves (no violation).
--     Not allowed within 2 hours of the session start (TOO_LATE_TO_RESCHEDULE).
--     Works in place (same booking id). Optional: new duration, new therapist.
-- ---------------------------------------------------------------------
create or replace function booking.reschedule_booking(
  p_booking uuid, p_new_starts_at timestamptz,
  p_new_duration_minutes int default null, p_new_therapist uuid default null)
returns jsonb language plpgsql as $$
declare
  b   booking.bookings%rowtype;
  ben core.beneficiaries%rowtype;
  t   core.therapists%rowtype;
  v_ther uuid; v_dur int; v_end timestamptz; v_loc uuid; v_room uuid;
begin
  perform booking.expire_holds();

  select * into b from booking.bookings where id = p_booking for update;
  if not found then raise exception 'BOOKING_NOT_FOUND'; end if;
  if b.status <> 'confirmed' then raise exception 'INVALID_STATUS_FOR_RESCHEDULE: %', b.status; end if;
  if b.starts_at <= now() then raise exception 'SESSION_ALREADY_STARTED'; end if;
  if b.starts_at - now() < interval '2 hours' then raise exception 'TOO_LATE_TO_RESCHEDULE'; end if;   -- not within 2 hours of the session
  if p_new_starts_at <= now() then raise exception 'SLOT_IN_PAST'; end if;

  v_ther := coalesce(p_new_therapist, b.therapist_id);
  v_dur  := coalesce(p_new_duration_minutes, b.duration_minutes);
  v_end  := p_new_starts_at + make_interval(mins => v_dur);

  select * into ben from core.beneficiaries where id = b.beneficiary_id;
  select * into t from core.therapists where id = v_ther and is_active;
  if not found then raise exception 'THERAPIST_NOT_ACTIVE'; end if;
  if (b.session_type = 'individual' and not t.accepts_individual)
     or (b.session_type = 'couple' and not t.accepts_couple) then
    raise exception 'THERAPIST_DOES_NOT_ACCEPT_TYPE: %', t.full_name;
  end if;
  if (t.min_age is not null and ben.age < t.min_age) or (t.max_age is not null and ben.age > t.max_age) then
    raise exception 'AGE_NOT_ACCEPTED: % does not accept age %', t.full_name, ben.age;
  end if;
  if t.married_only and not coalesce(ben.is_married, false) then
    raise exception 'MARRIED_ONLY: % accepts married beneficiaries only', t.full_name;
  end if;

  v_loc := booking.within_availability(v_ther, p_new_starts_at, v_end);
  if v_loc is null then raise exception 'OUTSIDE_AVAILABILITY'; end if;
  if core.hourly_price_on(v_ther, b.session_type,
                          (p_new_starts_at at time zone util.center_tz())::date) is null then
    raise exception 'NO_PRICE_SET';
  end if;

  -- first free room, ignoring this booking itself (so a 30-minute shift keeps working)
  select r.id into v_room
  from core.rooms r
  where r.location_id = v_loc and r.is_active
    and not exists (select 1 from booking.bookings x
                    where x.room_id = r.id and x.id <> p_booking
                      and booking.blocks_slot(x.status, x.hold_expires_at)
                      and tstzrange(x.starts_at, x.ends_at) && tstzrange(p_new_starts_at, v_end))
  order by r.name limit 1;
  if v_room is null then raise exception 'NO_FREE_ROOM'; end if;

  perform util.set_reason('reschedule');
  begin
    update booking.bookings
       set starts_at = p_new_starts_at, duration_minutes = v_dur,
           therapist_id = v_ther, room_id = v_room
     where id = p_booking;
  exception when exclusion_violation then
    raise exception 'SLOT_TAKEN';
  end;
  perform util.set_reason('');

  return jsonb_build_object('booking_id', p_booking, 'old_start', b.starts_at,
                            'new_start', p_new_starts_at, 'room_id', v_room);
end $$;

-- ---------------------------------------------------------------------
-- 9) Who may call what (anonymous visitors: nobody)
-- ---------------------------------------------------------------------
revoke all on all functions in schema core, booking, finance from public;
grant execute on all functions in schema core, booking, finance to authenticated, service_role;
