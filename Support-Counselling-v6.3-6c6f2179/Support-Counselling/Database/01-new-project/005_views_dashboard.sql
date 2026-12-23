-- =====================================================================
-- Center Management System  |  005_views_dashboard.sql
-- One flat view the dashboard reads for "today" and the bookings list.
-- session_date is the date in Cairo time, so "today" is always the Cairo day.
-- =====================================================================
create or replace view booking.v_sessions with (security_invoker = true) as
select b.id                     as booking_id,
       (b.starts_at at time zone 'Africa/Cairo')::date as session_date,
       b.starts_at, b.ends_at, b.duration_minutes, b.status, b.session_type,
       b.beneficiary_id, be.full_name as beneficiary_name, be.age as beneficiary_age,
       b.therapist_id,   t.full_name  as therapist_name,
       r.name                   as room_name,
       b.hourly_price_snapshot, b.amount_due,
       coalesce(p.paid, 0)      as paid,
       coalesce(d.funded, 0)    as funded,
       case when b.amount_due is null then null
            else b.amount_due - coalesce(p.paid, 0) - coalesce(d.funded, 0) end as remaining
from booking.bookings b
join core.beneficiaries be on be.id = b.beneficiary_id
join core.therapists    t  on t.id  = b.therapist_id
join core.rooms         r  on r.id  = b.room_id
left join (select booking_id, sum(amount) as paid from finance.payments
           where voided_at is null group by booking_id) p on p.booking_id = b.id
left join (select booking_id, sum(amount) as funded from finance.donation_allocations
           where voided_at is null group by booking_id) d on d.booking_id = b.id;

grant select on booking.v_sessions to authenticated, service_role;
