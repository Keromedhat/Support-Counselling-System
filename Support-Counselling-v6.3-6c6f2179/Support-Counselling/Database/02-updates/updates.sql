-- تحديثات الحجز والمطابقة وصور المشيرين. يُشغّل بعد مخطط المشروع الأصلي.
-- يُحفظ العمود القديم للتوافق، وتُلغى قيود الحالة الاجتماعية القديمة.
begin;
alter table core.therapists add column if not exists description text;
alter table core.therapists add column if not exists photo_path text;
update core.therapists set married_only = false where married_only;

-- إنشاء حجز والتحقق من التوفر والسعر.
create or replace function booking.create_booking(
  p_beneficiary uuid, p_therapist uuid, p_session_type core.session_type_t,
  p_starts_at timestamptz, p_duration_minutes int,
  p_source text default 'whatsapp', p_override_reason text default null)
returns uuid language plpgsql as $$
declare
  b core.beneficiaries%rowtype;
  t core.therapists%rowtype;
  v_end timestamptz;
  v_loc uuid;
  v_room uuid;
  v_id uuid;
begin
  perform booking.expire_holds();
  select * into b from core.beneficiaries where id = p_beneficiary and is_active;
  if not found then
    raise exception 'BENEFICIARY_NOT_FOUND';
  end if;
  select * into t from core.therapists where id = p_therapist and is_active;
  if not found then
    raise exception 'THERAPIST_NOT_ACTIVE';
  end if;
  if p_starts_at <= now() then
    raise exception 'SLOT_IN_PAST';
  end if;
  if (t.min_age is not null and b.age < t.min_age) or (t.max_age is not null and b.age > t.max_age) then
    raise exception 'AGE_NOT_ACCEPTED: % does not accept age %', t.full_name, b.age;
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
  if v_loc is null then
    raise exception 'OUTSIDE_AVAILABILITY';
  end if;
  if core.hourly_price_on(p_therapist, p_session_type,
    (p_starts_at at time zone util.center_tz())::date) is null then
    raise exception 'NO_PRICE_SET';
  end if;
  v_room := booking.pick_room(v_loc, p_starts_at, v_end);
  if v_room is null then
    raise exception 'NO_FREE_ROOM';
  end if;
  begin
    insert into booking.bookings (beneficiary_id, therapist_id, room_id, session_type, starts_at,
                                    duration_minutes, status, hold_expires_at, source, created_by)
      values (p_beneficiary, p_therapist, v_room, p_session_type, p_starts_at,
              p_duration_minutes, 'held', now() + interval '30 minutes', p_source, util.current_admin_id())
      returning id into v_id;
  exception
    when exclusion_violation then
      raise exception 'SLOT_TAKEN';
  end;
  perform util.set_reason('');
  return v_id;
end
$$;

-- تغيير موعد الحجز بعد التحقق من الشروط.
create or replace function booking.reschedule_booking(
  p_booking uuid, p_new_starts_at timestamptz,
  p_new_duration_minutes int default null, p_new_therapist uuid default null)
returns jsonb language plpgsql as $$
declare
  b booking.bookings%rowtype;
  ben core.beneficiaries%rowtype;
  t core.therapists%rowtype;
  v_ther uuid;
  v_dur int;
  v_end timestamptz;
  v_loc uuid;
  v_room uuid;
begin
  perform booking.expire_holds();
  select * into b from booking.bookings where id = p_booking for update;
  if not found then
    raise exception 'BOOKING_NOT_FOUND';
  end if;
  if b.status <> 'confirmed' then
    raise exception 'INVALID_STATUS_FOR_RESCHEDULE: %', b.status;
  end if;
  if b.starts_at <= now() then
    raise exception 'SESSION_ALREADY_STARTED';
  end if;
  if b.starts_at - now() < interval '2 hours' then
    raise exception 'TOO_LATE_TO_RESCHEDULE';
  end if;
  -- not within 2 hours of the session
  if p_new_starts_at <= now() then
    raise exception 'SLOT_IN_PAST';
  end if;
  v_ther := coalesce(p_new_therapist, b.therapist_id);
  v_dur := coalesce(p_new_duration_minutes, b.duration_minutes);
  v_end := p_new_starts_at + make_interval(mins => v_dur);
  select * into ben from core.beneficiaries where id = b.beneficiary_id;
  select * into t from core.therapists where id = v_ther and is_active;
  if not found then
    raise exception 'THERAPIST_NOT_ACTIVE';
  end if;
  if (b.session_type = 'individual' and not t.accepts_individual)
    or (b.session_type = 'couple' and not t.accepts_couple) then
    raise exception 'THERAPIST_DOES_NOT_ACCEPT_TYPE: %', t.full_name;
  end if;
  if (t.min_age is not null and ben.age < t.min_age) or (t.max_age is not null and ben.age > t.max_age) then
    raise exception 'AGE_NOT_ACCEPTED: % does not accept age %', t.full_name, ben.age;
  end if;
  v_loc := booking.within_availability(v_ther, p_new_starts_at, v_end);
  if v_loc is null then
    raise exception 'OUTSIDE_AVAILABILITY';
  end if;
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
  if v_room is null then
    raise exception 'NO_FREE_ROOM';
  end if;
  perform util.set_reason('reschedule');
  begin
    update booking.bookings
        set starts_at = p_new_starts_at, duration_minutes = v_dur,
            therapist_id = v_ther, room_id = v_room
      where id = p_booking;
  exception
    when exclusion_violation then
      raise exception 'SLOT_TAKEN';
  end;
  perform util.set_reason('');
  return jsonb_build_object('booking_id', p_booking, 'old_start', b.starts_at,
    'new_start', p_new_starts_at, 'room_id', v_room);
end
$$;

-- البحث عن المشيرين المناسبين لنوع الجلسة والسن.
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
    and core.hourly_price_on(t.id, p_session_type, (now() at time zone util.center_tz())::date) is not null
  order by t.full_name
$$;

-- صور خاصة متاحة لمديري المركز المسجلين.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('center-counselor-photos', 'center-counselor-photos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists center_photos_read on storage.objects;
drop policy if exists center_photos_insert on storage.objects;
drop policy if exists center_photos_delete on storage.objects;
create policy center_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'center-counselor-photos' and util.is_admin());
create policy center_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'center-counselor-photos' and util.is_admin());
create policy center_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'center-counselor-photos' and util.is_admin());

-- الإيراد المتوقع يعتمد على الحجوزات المؤكدة والجلسات المنفذة.
-- التحصيل الفعلي يعتمد على تاريخ الدفع مع استبعاد المدفوعات الملغاة.
-- ملخص الجلسات والتحصيل للفترة.
create or replace function booking.dashboard_period_summary(p_from date, p_to date)
returns jsonb language plpgsql stable security invoker as $$
declare
  result jsonb;
begin
  perform util.require_admin();
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'INVALID_DATE_RANGE';
  end if;
  with sessions as (
      select v.status,
        coalesce(v.amount_due, round(core.hourly_price_on(v.therapist_id, v.session_type, v.session_date)
          * v.duration_minutes / 60.0, 2)) as value
      from booking.v_sessions v
      where v.session_date between p_from and p_to
        and v.status in ('held', 'confirmed', 'attended', 'no_show')
  ), counts as (
      select count(*) as total,
        count(*) filter (where status = 'attended') as attended,
        count(*) filter (where status = 'no_show') as no_show,
        coalesce(sum(value) filter (where status in ('confirmed', 'attended')), 0) as expected,
        count(*) filter (where status in ('confirmed', 'attended') and value is null) as missing_prices
      from sessions
  )
    select jsonb_build_object('total', c.total, 'attended', c.attended, 'no_show', c.no_show,
      'expected', c.expected, 'missing_prices', c.missing_prices,
      'collected', coalesce((select sum(p.amount) from finance.payments p
        where p.voided_at is null
          and p.received_at >= (p_from::timestamp at time zone 'Africa/Cairo')
          and p.received_at < ((p_to + 1)::timestamp at time zone 'Africa/Cairo')), 0))
    into result from counts c;
  return result;
end
$$;
revoke all on function booking.dashboard_period_summary(date, date) from public;
grant execute on function booking.dashboard_period_summary(date, date) to authenticated;
commit;
notify pgrst, 'reload schema';
