-- Run once before the import. A beneficiary can be linked to multiple counselors.
begin;
create table if not exists core.beneficiary_counselors (
  id uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null references core.beneficiaries(id),
  therapist_id uuid not null references core.therapists(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (beneficiary_id, therapist_id)
);
create index if not exists beneficiary_counselors_therapist_idx on core.beneficiary_counselors(therapist_id);
alter table core.beneficiary_counselors enable row level security;
drop policy if exists beneficiary_counselors_admin on core.beneficiary_counselors;
create policy beneficiary_counselors_admin on core.beneficiary_counselors
  for all to authenticated using (util.is_admin()) with check (util.is_admin());
grant select, insert, update on core.beneficiary_counselors to authenticated;
grant all on core.beneficiary_counselors to service_role;
revoke all on core.beneficiary_counselors from anon;
drop trigger if exists beneficiary_counselors_audit on core.beneficiary_counselors;
create trigger beneficiary_counselors_audit after insert or update on core.beneficiary_counselors
  for each row execute function audit.audit_row();
commit;
notify pgrst, 'reload schema';
