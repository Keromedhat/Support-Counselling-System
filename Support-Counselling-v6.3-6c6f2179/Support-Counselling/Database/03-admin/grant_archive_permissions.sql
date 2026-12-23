-- شغّل هذا الملف بعد record_archive.sql وبعد تغيير البريد إلى بريد المدير المطلوب.
-- غيّر أي قيمة true إلى false لسحب صلاحية ذلك النوع.
insert into core.record_archive_permissions (auth_user_id, counselors, beneficiaries)
select u.id, true, true from auth.users u
join core.admins a on a.auth_user_id = u.id
where lower(u.email) = lower('admin@example.com') and a.is_active
on conflict (auth_user_id) do update
set counselors = excluded.counselors, beneficiaries = excluded.beneficiaries;
