-- لمشروع جديد فقط. لا ينشئ هذا الاستعلام حساب Auth أو كلمة سر.
--
-- قبل التشغيل:
--   1) أنشئ حساب المدير في Supabase Auth (Authentication → Users → Add user).
--   2) اكتب في السطرين اللي تحت بريد الحساب واسم المدير الحقيقي.
--
-- الاسم هنا هو اللي بيظهر في السايدبار وفي سجل النشاط، فمينفعش يفضل زي ما هو.
-- الملف بيرفض ينفّذ لو البريد أو الاسم لسه على القيمة المؤقتة، عشان محدش يحفظ اسم مؤقت بالغلط.

do $$
declare
  v_email text := 'admin@example.com';        -- ← بريد حساب الأدمن في Supabase Auth
  v_name  text := 'PUT_THE_REAL_NAME_HERE';   -- ← اسم المدير الحقيقي، مثل: كيرلس مدحت
begin
  if lower(v_email) = 'admin@example.com' or v_email not like '%_@_%._%' then
    raise exception 'عدّل البريد في أول الملف قبل التشغيل: لسه admin@example.com.';
  end if;

  if btrim(v_name) = 'PUT_THE_REAL_NAME_HERE' or length(btrim(v_name)) < 3 then
    raise exception 'اكتب اسم المدير الحقيقي مكان PUT_THE_REAL_NAME_HERE قبل التشغيل.';
  end if;

  insert into core.admins (auth_user_id, full_name, is_active)
  select u.id, btrim(v_name), true
  from auth.users u
  where lower(u.email) = lower(v_email)
  on conflict (auth_user_id) do update
    set full_name = excluded.full_name,
        is_active = true;

  if not found then
    raise exception 'مفيش مستخدم في Auth بالإيميل %. أنشئ الحساب الأول من Authentication → Users.', v_email;
  end if;

  raise notice 'تم ربط المدير % بالاسم %.', v_email, btrim(v_name);
end $$;
