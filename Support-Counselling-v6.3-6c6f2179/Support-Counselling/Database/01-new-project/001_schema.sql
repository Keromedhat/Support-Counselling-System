-- =====================================================================
-- Center Management System  |  001_schema.sql
-- Target: Supabase (PostgreSQL 15+)
-- Contents: enums, helpers, 20 tables, constraints, audit, RLS, views
-- Business functions (create_booking, record_attendance, ...) come in phase 3.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;   -- needed for "no overlap" constraints
set search_path = public, extensions;

-- ---------------------------------------------------------------------
-- 0) Schemas (organization)
--   core    : people and places (admins, therapists, beneficiaries, locations, rooms, availability)
--   booking : bookings, waiting list, weekly check-ins, violations
--   finance : accounts, payments, donations, allocations, expenses, transfers
--   comms   : WhatsApp message log
--   audit   : append-only audit log
--   util    : shared helper functions (not exposed to the API)
-- ---------------------------------------------------------------------
create schema if not exists core;
create schema if not exists booking;
create schema if not exists finance;
create schema if not exists comms;
create schema if not exists audit;
create schema if not exists util;

-- ---------------------------------------------------------------------
-- 1) Enums
-- ---------------------------------------------------------------------
create type core.specialty_t        as enum ('counseling', 'nutrition', 'mental_health');
create type core.session_type_t     as enum ('individual', 'couple');
create type booking.booking_status_t   as enum ('held', 'confirmed', 'attended', 'no_show',
                                        'cancelled', 'cancelled_by_therapist', 'expired');
create type booking.waiting_kind_t     as enum ('returning', 'new');
create type booking.waiting_status_t   as enum ('waiting', 'offered', 'booked', 'cancelled');
create type finance.pay_method_t       as enum ('cash', 'transfer');
create type finance.account_type_t     as enum ('cash', 'bank');
create type core.availability_kind_t as enum ('weekly', 'exception_open', 'exception_off');
create type booking.checkin_status_t   as enum ('pending', 'working', 'not_working', 'no_reply');
create type booking.violation_kind_t   as enum ('late_cancel', 'no_show');
create type comms.msg_direction_t    as enum ('in', 'out');
create type core.phone_owner_t      as enum ('self', 'guardian');

-- ---------------------------------------------------------------------
-- 2) Generic helpers
-- ---------------------------------------------------------------------
create or replace function util.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Normalizes Arabic names so "أحمد" = "احمد", "مُحمد" = "محمد", "هبة" = "هبه"
create or replace function util.normalize_ar(t text) returns text
language sql immutable parallel safe as $$
  select btrim(regexp_replace(
           translate(
             regexp_replace(lower(coalesce(t, '')), '[\u064B-\u0652\u0640]', '', 'g'),
             'أإآىة', 'ااايه'),
           '\s+', ' ', 'g'))
$$;

create or replace function util.forbid_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'Deleting from % is not allowed. Use cancel / void with a reason instead.', tg_table_name;
end $$;

-- ---------------------------------------------------------------------
-- 3) Tables
-- ---------------------------------------------------------------------

-- 3.1 admins (the 3 admins, all equal)
create table core.admins (
  id           uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  full_name    text not null,
  phone        text,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);

create or replace function util.current_admin_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from core.admins where auth_user_id = auth.uid() and is_active limit 1
$$;

create or replace function util.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select util.current_admin_id() is not null
$$;

-- 3.2 therapists (acceptance rules live here)
create table core.therapists (
  id                 uuid primary key default gen_random_uuid(),
  full_name          text not null,
  phone              text unique check (phone ~ '^[0-9]{8,15}$'),   -- WhatsApp wa_id format, digits only, with country code
  specialty          core.specialty_t not null default 'counseling',
  accepts_individual boolean not null default true,
  accepts_couple     boolean not null default false,
  min_age            smallint check (min_age between 1 and 120),    -- null = no lower limit
  max_age            smallint check (max_age between 1 and 120),    -- null = no upper limit
  married_only       boolean not null default false,
  is_active          boolean not null default false,                -- activate after phone + prices + availability are set
  notes              text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint t_accepts_something check (accepts_individual or accepts_couple),
  constraint t_age_order         check (min_age is null or max_age is null or min_age <= max_age),
  constraint t_active_needs_phone check (not is_active or phone is not null)
);
create trigger trg_therapists_updated before update on core.therapists
  for each row execute function util.set_updated_at();

-- 3.3 therapist_prices (hourly price per session type, with effective date)
create table core.therapist_prices (
  id             uuid primary key default gen_random_uuid(),
  therapist_id   uuid not null references core.therapists(id),
  session_type   core.session_type_t not null,
  hourly_price   numeric(10,2) not null check (hourly_price >= 0),
  effective_from date not null,
  created_by     uuid references core.admins(id),
  reason         text,
  created_at     timestamptz not null default now(),
  unique (therapist_id, session_type, effective_from)
);

create or replace function core.hourly_price_on(p_therapist uuid, p_type core.session_type_t, p_date date)
returns numeric language sql stable as $$
  select hourly_price
  from core.therapist_prices
  where therapist_id = p_therapist and session_type = p_type and effective_from <= p_date
  order by effective_from desc
  limit 1
$$;

-- 3.4 beneficiaries (intake answers live here)
create table core.beneficiaries (
  id              uuid primary key default gen_random_uuid(),
  full_name       text not null,
  name_normalized text generated always as (util.normalize_ar(full_name)) stored,
  age             smallint check (age between 1 and 120),
  age_recorded_on date default current_date,
  is_married      boolean,
  guardian_name   text,                                  -- for minors (the guardian chats on WhatsApp)
  is_active       boolean not null default true,
  merged_into     uuid references core.beneficiaries(id),     -- duplicate records are merged, never deleted
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint b_no_self_merge check (merged_into is null or merged_into <> id)
);
create index beneficiaries_name_idx on core.beneficiaries (name_normalized);
create trigger trg_beneficiaries_updated before update on core.beneficiaries
  for each row execute function util.set_updated_at();

-- 3.5 beneficiary_phones (one person may have several numbers; one number may serve several people, e.g. a parent)
create table core.beneficiary_phones (
  id             uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null references core.beneficiaries(id),
  phone          text not null check (phone ~ '^[0-9]{8,15}$'),
  owner          core.phone_owner_t not null default 'self',
  is_primary     boolean not null default false,
  created_at     timestamptz not null default now(),
  unique (beneficiary_id, phone)
);
create index beneficiary_phones_phone_idx on core.beneficiary_phones (phone);
create unique index beneficiary_one_primary_phone on core.beneficiary_phones (beneficiary_id) where is_primary;

-- 3.6 locations / rooms
create table core.locations (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  address    text,
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);

create table core.rooms (
  id          uuid primary key default gen_random_uuid(),
  location_id uuid not null references core.locations(id),
  name        text not null,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (location_id, name)
);

-- 3.7 availability (weekly fixed slots + one-off exceptions). Weekday: 0 = Sunday ... 6 = Saturday
create table core.availability (
  id           uuid primary key default gen_random_uuid(),
  therapist_id uuid not null references core.therapists(id),
  location_id  uuid not null references core.locations(id),
  kind         core.availability_kind_t not null default 'weekly',
  weekday      smallint check (weekday between 0 and 6),
  on_date      date,
  start_time   time,
  end_time     time,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now(),
  constraint av_shape check (
       (kind = 'weekly'         and weekday is not null and on_date is null     and start_time is not null and end_time is not null)
    or (kind = 'exception_open' and weekday is null     and on_date is not null and start_time is not null and end_time is not null)
    or (kind = 'exception_off'  and weekday is null     and on_date is not null)
  ),
  constraint av_time_order check (end_time is null or start_time is null or end_time > start_time)
);
create index availability_therapist_idx on core.availability (therapist_id, kind);

-- 3.8 weekly_checkins ("will you work this week?")
create table booking.weekly_checkins (
  id                      uuid primary key default gen_random_uuid(),
  therapist_id            uuid not null references core.therapists(id),
  week_start              date not null,
  status                  booking.checkin_status_t not null default 'pending',
  asked_at                timestamptz,
  reply_deadline          timestamptz,
  replied_at              timestamptz,
  wants_new_beneficiaries boolean,
  created_at              timestamptz not null default now(),
  unique (therapist_id, week_start)
);

-- 3.9 bookings (booking + session in one table)
create table booking.bookings (
  id                    uuid primary key default gen_random_uuid(),
  beneficiary_id        uuid not null references core.beneficiaries(id),
  therapist_id          uuid not null references core.therapists(id),
  room_id               uuid not null references core.rooms(id),
  session_type          core.session_type_t not null,
  starts_at             timestamptz not null,
  duration_minutes      integer not null check (duration_minutes between 30 and 480),
  ends_at               timestamptz not null,                      -- computed by trigger
  status                booking.booking_status_t not null default 'held',
  hold_expires_at       timestamptz,                               -- 30 min from the moment the beneficiary picks the slot
  hourly_price_snapshot numeric(10,2),                             -- frozen when attendance is recorded
  amount_due            numeric(10,2) check (amount_due >= 0),     -- hourly price x hours, frozen when attended
  attended_marked_by    uuid references core.admins(id),
  attended_marked_at    timestamptz,
  cancelled_at          timestamptz,
  cancelled_by          text check (cancelled_by in ('beneficiary', 'admin', 'therapist')),
  cancel_reason         text,
  is_late_cancel        boolean,
  source                text not null default 'whatsapp' check (source in ('whatsapp', 'dashboard')),
  created_by            uuid references core.admins(id),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint bk_held_needs_expiry   check (status <> 'held' or hold_expires_at is not null),
  constraint bk_attended_has_amount check (status <> 'attended' or amount_due is not null),
  -- Hard guarantees against double booking (enforced by the database itself):
  constraint bk_no_therapist_overlap exclude using gist
    (therapist_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('held', 'confirmed', 'attended')),
  constraint bk_no_room_overlap exclude using gist
    (room_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('held', 'confirmed', 'attended')),
  constraint bk_no_beneficiary_overlap exclude using gist
    (beneficiary_id with =, tstzrange(starts_at, ends_at) with &&)
    where (status in ('held', 'confirmed', 'attended'))
);
create index bookings_starts_idx      on booking.bookings (starts_at);
create index bookings_beneficiary_idx on booking.bookings (beneficiary_id);
create index bookings_therapist_idx   on booking.bookings (therapist_id, starts_at);
create index bookings_held_idx        on booking.bookings (hold_expires_at) where status = 'held';

create or replace function booking.bookings_before_write() returns trigger
language plpgsql as $$
declare t core.therapists%rowtype;
begin
  new.ends_at    := new.starts_at + make_interval(mins => new.duration_minutes);
  new.updated_at := now();

  if tg_op = 'INSERT' then
    select * into t from core.therapists where id = new.therapist_id;
    if new.session_type = 'individual' and not t.accepts_individual then
      raise exception 'Therapist % does not accept individual sessions', t.full_name;
    end if;
    if new.session_type = 'couple' and not t.accepts_couple then
      raise exception 'Therapist % does not accept couple sessions', t.full_name;
    end if;
  end if;
  return new;
end $$;
create trigger trg_bookings_before_write before insert or update on booking.bookings
  for each row execute function booking.bookings_before_write();

-- 3.10 violations (each violation has its own independent ban)
create table booking.violations (
  id             uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null references core.beneficiaries(id),
  booking_id     uuid not null unique references booking.bookings(id),
  kind           booking.violation_kind_t not null,
  occurred_at    timestamptz not null default now(),
  ban_until      timestamptz not null default (now() + interval '7 days'),
  waived_by      uuid references core.admins(id),
  waived_at      timestamptz,
  waive_reason   text,
  created_at     timestamptz not null default now(),
  constraint v_waive_needs_reason check (waived_by is null or (waive_reason is not null and waived_at is not null))
);
create index violations_beneficiary_idx on booking.violations (beneficiary_id, ban_until);

create or replace function booking.is_banned(p_beneficiary uuid) returns boolean
language sql stable as $$
  select exists (
    select 1 from booking.violations
    where beneficiary_id = p_beneficiary and waived_at is null and ban_until > now()
  )
$$;

-- 3.11 waiting_list (returning + new beneficiaries in one list)
create table booking.waiting_list (
  id             uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null references core.beneficiaries(id),
  therapist_id   uuid not null references core.therapists(id),
  session_type   core.session_type_t not null,
  kind           booking.waiting_kind_t not null,
  status         booking.waiting_status_t not null default 'waiting',
  checkin_id     uuid references booking.weekly_checkins(id),   -- the weekly check-in in which this person was offered
  offered_at     timestamptz,
  note           text,
  created_at     timestamptz not null default now()
);
create unique index waiting_one_active on booking.waiting_list (beneficiary_id, therapist_id, session_type)
  where status in ('waiting', 'offered');
create index waiting_therapist_idx on booking.waiting_list (therapist_id, status, kind, created_at);

-- 3.12 messages_log (idempotency keys stop duplicate WhatsApp sends)
create table comms.messages_log (
  id              uuid primary key default gen_random_uuid(),
  direction       comms.msg_direction_t not null,
  wa_phone        text not null,
  beneficiary_id  uuid references core.beneficiaries(id),
  therapist_id    uuid references core.therapists(id),
  booking_id      uuid references booking.bookings(id),
  wa_message_id   text unique,
  idempotency_key text unique,
  template_name   text,
  body            text,
  status          text not null default 'queued',
  error           text,
  created_at      timestamptz not null default now()
);
create index messages_phone_idx on comms.messages_log (wa_phone, created_at desc);

-- 3.13 accounts (cash box + bank/transfer account)
create table finance.accounts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null unique,
  type            finance.account_type_t not null,
  opening_balance numeric(12,2) not null default 0,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now()
);

-- 3.14 payments (what the beneficiary paid)
create table finance.payments (
  id          uuid primary key default gen_random_uuid(),
  booking_id  uuid not null references booking.bookings(id),
  amount      numeric(10,2) not null check (amount > 0),
  method      finance.pay_method_t not null,
  account_id  uuid not null references finance.accounts(id),
  received_by uuid not null references core.admins(id),
  received_at timestamptz not null default now(),
  proof_file_path text,                       -- transfer screenshot (private storage path)
  note        text,
  voided_at   timestamptz,
  voided_by   uuid references core.admins(id),
  void_reason text,
  created_at  timestamptz not null default now(),
  constraint p_transfer_needs_proof check (method <> 'transfer' or proof_file_path is not null),
  constraint p_void_complete check ((voided_at is null) = (voided_by is null)
                                    and (voided_at is null or void_reason is not null))
);
create index payments_booking_idx on finance.payments (booking_id);

-- 3.15 donations (general funds, not tied to anyone)
create table finance.donations (
  id          uuid primary key default gen_random_uuid(),
  amount      numeric(10,2) not null check (amount > 0),
  donor_name  text,
  method      finance.pay_method_t not null,
  account_id  uuid not null references finance.accounts(id),
  received_by uuid not null references core.admins(id),
  received_at timestamptz not null default now(),
  proof_file_path text,
  note        text,
  voided_at   timestamptz,
  voided_by   uuid references core.admins(id),
  void_reason text,
  created_at  timestamptz not null default now(),
  constraint d_void_complete check ((voided_at is null) = (voided_by is null)
                                    and (voided_at is null or void_reason is not null))
);

-- 3.16 donation_allocations (an admin assigns part of a donation to a session)
create table finance.donation_allocations (
  id           uuid primary key default gen_random_uuid(),
  donation_id  uuid not null references finance.donations(id),
  booking_id   uuid not null references booking.bookings(id),
  amount       numeric(10,2) not null check (amount > 0),
  allocated_by uuid not null references core.admins(id),
  allocated_at timestamptz not null default now(),
  voided_at    timestamptz,
  voided_by    uuid references core.admins(id),
  void_reason  text,
  constraint da_void_complete check ((voided_at is null) = (voided_by is null)
                                     and (voided_at is null or void_reason is not null))
);
create index allocations_donation_idx on finance.donation_allocations (donation_id);
create index allocations_booking_idx  on finance.donation_allocations (booking_id);

-- 3.17 expenses
create table finance.expenses (
  id           uuid primary key default gen_random_uuid(),
  category     text not null,
  amount       numeric(10,2) not null check (amount > 0),
  spent_on     date not null default current_date,
  method       finance.pay_method_t not null,
  account_id   uuid not null references finance.accounts(id),
  paid_by      uuid not null references core.admins(id),
  description  text,
  receipt_file_path text,
  voided_at    timestamptz,
  voided_by    uuid references core.admins(id),
  void_reason  text,
  created_at   timestamptz not null default now(),
  constraint e_void_complete check ((voided_at is null) = (voided_by is null)
                                    and (voided_at is null or void_reason is not null))
);

-- 3.18 account_transfers (cash box <-> bank)
create table finance.account_transfers (
  id             uuid primary key default gen_random_uuid(),
  from_account   uuid not null references finance.accounts(id),
  to_account     uuid not null references finance.accounts(id),
  amount         numeric(12,2) not null check (amount > 0),
  transferred_at timestamptz not null default now(),
  by_admin       uuid not null references core.admins(id),
  note           text,
  voided_at      timestamptz,
  voided_by      uuid references core.admins(id),
  void_reason    text,
  constraint at_different_accounts check (from_account <> to_account),
  constraint at_void_complete check ((voided_at is null) = (voided_by is null)
                                     and (voided_at is null or void_reason is not null))
);

-- 3.19 audit_log (append-only)
create table audit.log (
  id         bigint generated always as identity primary key,
  admin_id   uuid,
  actor      text not null default 'system',      -- 'admin' (dashboard) or 'system' (n8n / service role)
  action     text not null,                       -- INSERT / UPDATE / DELETE
  table_name text not null,
  record_id  text,
  old_data   jsonb,
  new_data   jsonb,
  reason     text,
  created_at timestamptz not null default now()
);
create index audit_table_idx on audit.log (table_name, record_id);
create index audit_time_idx  on audit.log (created_at desc);

create or replace function audit.audit_log_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit.log is append-only';
end $$;
create trigger trg_audit_immutable before update or delete on audit.log
  for each row execute function audit.audit_log_immutable();

create or replace function audit.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into audit.log (admin_id, actor, action, table_name, record_id, old_data, new_data, reason)
  values (
    util.current_admin_id(),
    case when auth.uid() is null then 'system' else 'admin' end,
    tg_op,
    tg_table_name,
    coalesce(to_jsonb(new)->>'id', to_jsonb(old)->>'id'),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end,
    nullif(current_setting('app.reason', true), '')   -- functions set this via set_config('app.reason', ..., true)
  );
  return null;
end $$;

-- ---------------------------------------------------------------------
-- 4) Money rules enforced by the database
-- ---------------------------------------------------------------------

-- 4.1 Payment account must match the method (cash -> cash box, transfer -> bank)
create or replace function finance.check_account_matches_method() returns trigger
language plpgsql as $$
declare v_type finance.account_type_t;
begin
  select type into v_type from finance.accounts where id = new.account_id;
  if (new.method = 'cash' and v_type <> 'cash') or (new.method = 'transfer' and v_type <> 'bank') then
    raise exception 'Account type (%) does not match payment method (%)', v_type, new.method;
  end if;
  return new;
end $$;
create trigger trg_payments_account  before insert or update on finance.payments
  for each row execute function finance.check_account_matches_method();
create trigger trg_donations_account before insert or update on finance.donations
  for each row execute function finance.check_account_matches_method();
create trigger trg_expenses_account  before insert or update on finance.expenses
  for each row execute function finance.check_account_matches_method();

-- 4.2 Payments + donation allocations on a booking can never exceed amount_due
create or replace function finance.check_booking_funding() returns trigger
language plpgsql as $$
declare v_due numeric; v_paid numeric; v_funded numeric;
begin
  if new.voided_at is not null then return new; end if;

  select amount_due into v_due from booking.bookings where id = new.booking_id for update;   -- serializes concurrent writes
  if v_due is null then
    raise exception 'Cannot record money for a session that has not been marked as attended';
  end if;

  select coalesce(sum(amount), 0) into v_paid from finance.payments
   where booking_id = new.booking_id and voided_at is null and id <> new.id;
  select coalesce(sum(amount), 0) into v_funded from finance.donation_allocations
   where booking_id = new.booking_id and voided_at is null and id <> new.id;

  if v_paid + v_funded + new.amount > v_due then
    raise exception 'Total (paid + donation-funded) would exceed the amount due (% of %)',
                    v_paid + v_funded + new.amount, v_due;
  end if;
  return new;
end $$;
create trigger trg_payments_funding before insert or update on finance.payments
  for each row execute function finance.check_booking_funding();
create trigger trg_allocations_funding before insert or update on finance.donation_allocations
  for each row execute function finance.check_booking_funding();

-- 4.3 Allocations from one donation can never exceed the donation amount
create or replace function finance.check_donation_capacity() returns trigger
language plpgsql as $$
declare v_amount numeric; v_used numeric;
begin
  if new.voided_at is not null then return new; end if;

  select amount into v_amount from finance.donations
   where id = new.donation_id and voided_at is null for update;
  if not found then
    raise exception 'Donation not found or already voided';
  end if;

  select coalesce(sum(amount), 0) into v_used from finance.donation_allocations
   where donation_id = new.donation_id and voided_at is null and id <> new.id;

  if v_used + new.amount > v_amount then
    raise exception 'Allocations (%) would exceed donation amount (%)', v_used + new.amount, v_amount;
  end if;
  return new;
end $$;
create trigger trg_allocations_capacity before insert or update on finance.donation_allocations
  for each row execute function finance.check_donation_capacity();

-- 4.4 A donation with active allocations cannot be voided
create or replace function finance.check_donation_void() returns trigger
language plpgsql as $$
begin
  if new.voided_at is not null and old.voided_at is null and exists (
       select 1 from finance.donation_allocations where donation_id = new.id and voided_at is null) then
    raise exception 'Void the donation allocations first';
  end if;
  return new;
end $$;
create trigger trg_donation_void before update on finance.donations
  for each row execute function finance.check_donation_void();

-- ---------------------------------------------------------------------
-- 5) No deletes on important tables + audit triggers
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['core.therapists','core.therapist_prices','core.beneficiaries','booking.bookings',
                           'booking.violations','finance.accounts','finance.payments','finance.donations',
                           'finance.donation_allocations','finance.expenses','finance.account_transfers']
  loop
    execute format('create trigger trg_%s_no_delete before delete on %s
                    for each row execute function util.forbid_delete()', replace(t, '.', '_'), t);
  end loop;

  foreach t in array array['core.admins','core.therapists','core.therapist_prices','core.beneficiaries',
                           'core.beneficiary_phones','core.locations','core.rooms','core.availability',
                           'booking.bookings','booking.violations','booking.waiting_list',
                           'finance.accounts','finance.payments','finance.donations',
                           'finance.donation_allocations','finance.expenses','finance.account_transfers']
  loop
    execute format('create trigger trg_%s_audit after insert or update or delete on %s
                    for each row execute function audit.audit_row()', replace(t, '.', '_'), t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 6) Row Level Security (admins only). n8n uses the service-role key, which bypasses RLS.
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['core.admins','core.therapists','core.therapist_prices','core.beneficiaries',
                           'core.beneficiary_phones','core.locations','core.rooms','core.availability',
                           'booking.weekly_checkins','booking.bookings','booking.violations','booking.waiting_list',
                           'comms.messages_log',
                           'finance.accounts','finance.payments','finance.donations',
                           'finance.donation_allocations','finance.expenses','finance.account_transfers',
                           'audit.log']
  loop
    execute format('alter table %s enable row level security', t);
    if t <> 'audit.log' then
      execute format('create policy admin_all on %s for all to authenticated
                      using (util.is_admin()) with check (util.is_admin())', t);
    end if;
  end loop;
end $$;
create policy admin_read on audit.log for select to authenticated using (util.is_admin());


-- ---------------------------------------------------------------------
-- 6b) Grants (RLS decides the rows; grants decide the operations)
--     'authenticated' (dashboard admins) can read/insert/update but never DELETE.
--     'service_role' (n8n) has full access.
--     Remember: in Supabase > Settings > API > "Exposed schemas" add: core, booking, finance, comms, audit
-- ---------------------------------------------------------------------
grant usage on schema core, booking, finance, comms, audit, util to authenticated, service_role;
grant select, insert, update on all tables in schema core, booking, finance, comms to authenticated;
grant select on audit.log to authenticated;
grant all on all tables    in schema core, booking, finance, comms, audit to service_role;
grant all on all sequences in schema audit to service_role;
grant select on all sequences in schema audit to authenticated;
grant execute on all functions in schema util, core, booking, finance to authenticated, service_role;
alter default privileges in schema core, booking, finance, comms grant select, insert, update on tables to authenticated;
alter default privileges in schema core, booking, finance, comms grant all on tables to service_role;

-- ---------------------------------------------------------------------
-- 7) Private storage bucket for transfer screenshots and receipts
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('proofs', 'proofs', false)
on conflict (id) do nothing;

create policy "core.admins read proofs"   on storage.objects for select to authenticated
  using (bucket_id = 'proofs' and util.is_admin());
create policy "core.admins upload proofs" on storage.objects for insert to authenticated
  with check (bucket_id = 'proofs' and util.is_admin());

-- ---------------------------------------------------------------------
-- 8) Views (keep the three money numbers separate)
-- ---------------------------------------------------------------------
create view finance.v_booking_funding with (security_invoker = true) as
select b.id as booking_id, b.beneficiary_id, b.therapist_id, b.starts_at, b.status,
       b.amount_due,
       coalesce(p.paid, 0)  as paid_by_beneficiary,
       coalesce(d.funded, 0) as funded_by_donations,
       case when b.amount_due is null then null
            else b.amount_due - coalesce(p.paid, 0) - coalesce(d.funded, 0) end as remaining
from booking.bookings b
left join (select booking_id, sum(amount) as paid   from finance.payments
           where voided_at is null group by booking_id) p on p.booking_id = b.id
left join (select booking_id, sum(amount) as funded from finance.donation_allocations
           where voided_at is null group by booking_id) d on d.booking_id = b.id;

create view finance.v_donation_balances with (security_invoker = true) as
select d.id as donation_id, d.amount, d.received_at,
       coalesce(a.used, 0) as allocated,
       d.amount - coalesce(a.used, 0) as remaining
from finance.donations d
left join (select donation_id, sum(amount) as used from finance.donation_allocations
           where voided_at is null group by donation_id) a on a.donation_id = d.id
where d.voided_at is null;

create view finance.v_account_balances with (security_invoker = true) as
select a.id as account_id, a.name, a.type,
       a.opening_balance
       + coalesce((select sum(amount) from finance.payments  where account_id = a.id and voided_at is null), 0)
       + coalesce((select sum(amount) from finance.donations where account_id = a.id and voided_at is null), 0)
       - coalesce((select sum(amount) from finance.expenses  where account_id = a.id and voided_at is null), 0)
       + coalesce((select sum(amount) from finance.account_transfers where to_account   = a.id and voided_at is null), 0)
       - coalesce((select sum(amount) from finance.account_transfers where from_account = a.id and voided_at is null), 0)
       as balance
from finance.accounts a;

create view booking.v_waiting_counts with (security_invoker = true) as
select therapist_id,
       count(*) filter (where kind = 'returning') as returning_waiting,
       count(*) filter (where kind = 'new')       as new_waiting,
       count(*)                                   as total_waiting
from booking.waiting_list
where status = 'waiting'
group by therapist_id;

-- ---------------------------------------------------------------------
-- 9) Starting data
-- ---------------------------------------------------------------------
insert into finance.accounts (name, type) values
  ('الخزنة النقدية', 'cash'),
  ('حساب التحويل / البنك', 'bank');
