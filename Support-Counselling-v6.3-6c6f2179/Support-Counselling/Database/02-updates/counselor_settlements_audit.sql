-- تدقيق ربط المصروفات بتسويات المشيرين.
-- يُشغّل بعد workspace_features.sql. يمكن إعادة تشغيله بأمان.
begin;

-- يستخدم نفس دالة التدقيق الموجودة لباقي الجداول.
drop trigger if exists trg_finance_counselor_settlements_audit
  on finance.counselor_settlements;
create trigger trg_finance_counselor_settlements_audit
  after insert or update or delete on finance.counselor_settlements
  for each row execute function audit.audit_row();

commit;
notify pgrst, 'reload schema';
