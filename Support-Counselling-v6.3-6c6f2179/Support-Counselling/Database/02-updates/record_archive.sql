-- إزالة السجلات من القوائم النشطة مع الاحتفاظ بالحجوزات والحسابات.
begin;

alter table core.therapists add column if not exists archived_at timestamptz;
alter table core.beneficiaries add column if not exists archived_at timestamptz;

-- يحدد مالك قاعدة البيانات الحسابات المسموح لها من SQL Editor.
create table if not exists core.record_archive_permissions (
  auth_user_id uuid primary key references auth.users(id),
  counselors boolean not null default false,
  beneficiaries boolean not null default false
);
alter table core.record_archive_permissions enable row level security;
revoke all on core.record_archive_permissions from public, anon, authenticated;
grant all on core.record_archive_permissions to service_role;

create or replace function core.my_archive_permissions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'counselors', coalesce((select p.counselors from core.record_archive_permissions p
      where p.auth_user_id = auth.uid() and util.is_admin()), false),
    'beneficiaries', coalesce((select p.beneficiaries from core.record_archive_permissions p
      where p.auth_user_id = auth.uid() and util.is_admin()), false)
  );
$$;

-- حماية تغيير حالة الأرشفة حتى عند تعديل الجدول مباشرة من الواجهة.
create or replace function util.guard_record_archive() returns trigger
language plpgsql security definer set search_path = '' as $$
declare allowed boolean; changed boolean;
begin
  if tg_op = 'INSERT' then
    changed := new.archived_at is not null;
  else
    changed := new.archived_at is distinct from old.archived_at;
    -- تعطيل المستفيد مباشرة يخضع لنفس الصلاحية، مع السماح بدمج السجلات المكررة.
    if tg_table_name = 'beneficiaries' then
      if old.is_active and not new.is_active and new.merged_into is null then changed := true; end if;
    end if;
  end if;
  if changed then
    select case when tg_table_name = 'therapists' then p.counselors else p.beneficiaries end
      into allowed from core.record_archive_permissions p
      where p.auth_user_id = auth.uid() and util.is_admin();
    if not coalesce(allowed, false) then raise exception 'ARCHIVE_PERMISSION_REQUIRED'; end if;
  end if;
  if new.archived_at is not null and new.is_active then raise exception 'ARCHIVED_RECORD_MUST_BE_INACTIVE'; end if;
  return new;
end;
$$;
drop trigger if exists guard_record_archive on core.therapists;
create trigger guard_record_archive before insert or update on core.therapists
  for each row execute function util.guard_record_archive();
drop trigger if exists guard_record_archive on core.beneficiaries;
create trigger guard_record_archive before insert or update on core.beneficiaries
  for each row execute function util.guard_record_archive();

create or replace function core.set_record_archived(p_kind text, p_id uuid, p_archived boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare perms jsonb;
begin
  perms := core.my_archive_permissions();
  if p_kind not in ('counselors', 'beneficiaries') or p_kind is null or p_archived is null then
    raise exception 'INVALID_ARCHIVE_REQUEST';
  end if;
  if not coalesce((perms ->> p_kind)::boolean, false) then raise exception 'ARCHIVE_PERMISSION_REQUIRED'; end if;
  if p_kind = 'counselors' then
    -- بعد الاستعادة يظل المشير غير نشط حتى يتم تفعيله من ملفه.
    update core.therapists set archived_at = case when p_archived then coalesce(archived_at, now()) else null end,
      is_active = case when p_archived then false else is_active end where id = p_id;
  else
    update core.beneficiaries set archived_at = case when p_archived then coalesce(archived_at, now()) else null end,
      is_active = not p_archived where id = p_id and merged_into is null;
  end if;
  if not found then raise exception 'RECORD_NOT_FOUND'; end if;
end;
$$;

create or replace function core.list_archived_records() returns table(kind text, id uuid, full_name text, archived_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'counselors'::text, t.id, t.full_name, t.archived_at from core.therapists t
    where t.archived_at is not null and (core.my_archive_permissions()->>'counselors')::boolean
  union all
  select 'beneficiaries'::text, b.id, b.full_name, b.archived_at from core.beneficiaries b
    where b.archived_at is not null and (core.my_archive_permissions()->>'beneficiaries')::boolean;
$$;
revoke all on function core.my_archive_permissions(), core.set_record_archived(text, uuid, boolean),
  core.list_archived_records(), util.guard_record_archive() from public, anon;
grant execute on function core.my_archive_permissions(), core.set_record_archived(text, uuid, boolean),
  core.list_archived_records() to authenticated, service_role;
commit;
notify pgrst, 'reload schema';

-- لمنح الصلاحية لحساب محدد، استبدل البريد ثم نفّذ المثال في SQL Editor:
-- insert into core.record_archive_permissions (auth_user_id, counselors, beneficiaries)
-- select u.id, true, true from auth.users u join core.admins a on a.auth_user_id = u.id
-- where lower(u.email) = lower('admin@example.com') and a.is_active
-- on conflict (auth_user_id) do update set counselors = excluded.counselors, beneficiaries = excluded.beneficiaries;
-- لسحب الصلاحية عدّل القيم إلى false. لا تمنح الصلاحية تلقائيًا لأي حساب.
