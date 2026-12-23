-- اختياري. شغّل بعد record_archive.sql لمنح المديرين النشطين الحاليين صلاحية الزرين.
-- الحسابات التي تُنشأ لاحقًا لا تحصل على الصلاحية تلقائيًا.
insert into core.record_archive_permissions (auth_user_id, counselors, beneficiaries)
select auth_user_id, true, true from core.admins
where is_active = true and auth_user_id is not null
on conflict (auth_user_id) do update
set counselors = excluded.counselors, beneficiaries = excluded.beneficiaries;
