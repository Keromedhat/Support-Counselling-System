-- =====================================================================
-- Center Management System  |  006_views_screens.sql
-- Flat views for the beneficiaries screen and the waiting-list screen.
-- =====================================================================
create or replace view core.v_beneficiaries with (security_invoker = true) as
select b.id, b.full_name, b.name_normalized, b.age, b.is_married, b.guardian_name, b.notes, b.is_active,
       coalesce((select string_agg(p.phone, ' ' order by p.is_primary desc, p.created_at)
                 from core.beneficiary_phones p where p.beneficiary_id = b.id), '') as phones_text,
       booking.ban_until(b.id) as banned_until,
       (select count(*) from booking.bookings x
         where x.beneficiary_id = b.id and x.status = 'attended') as sessions_attended
from core.beneficiaries b
where b.merged_into is null;

create or replace view booking.v_waiting with (security_invoker = true) as
select w.id as waiting_id, w.status, w.kind, w.session_type, w.created_at,
       w.therapist_id, t.full_name as therapist_name,
       w.beneficiary_id, be.full_name as beneficiary_name, be.age as beneficiary_age
from booking.waiting_list w
join core.therapists t     on t.id  = w.therapist_id
join core.beneficiaries be on be.id = w.beneficiary_id
where w.status in ('waiting', 'offered');

grant select on core.v_beneficiaries, booking.v_waiting to authenticated, service_role;
