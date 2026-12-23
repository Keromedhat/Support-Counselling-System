-- =====================================================================
-- Center Management System  |  002_seed_therapists.sql
-- The 27 therapists from the Excel sheet, with their acceptance rules.
-- They start INACTIVE (is_active = false): activate each one from the dashboard
-- after adding: WhatsApp number, hourly prices (individual / couple), weekly availability.
-- min_age / max_age NULL = no limit ("كل الفئات" or "متزوجون").
-- =====================================================================

-- Individual counseling, youth 18-40  (18 therapists)
insert into core.therapists (full_name, specialty, accepts_individual, accepts_couple, min_age, max_age, married_only) values
  ('غادة وجيه',    'counseling', true, false, 18, 40, false),
  ('ساندي لويس',   'counseling', true, false, 18, 40, false),
  ('ماجد حليم',    'counseling', true, false, 18, 40, false),
  ('نرمين جميل',   'counseling', true, false, 18, 40, false),
  ('ماريز أبو غالي', 'counseling', true, false, 18, 40, false),
  ('ماري ذكي',     'counseling', true, false, 18, 40, false),
  ('فادي خليفة',   'counseling', true, false, 18, 40, false),
  ('مارسيل عجيب',  'counseling', true, false, 18, 40, false),
  ('سامح ساويرس',  'counseling', true, false, 18, 40, false),
  ('كارولين يسري', 'counseling', true, false, 18, 40, false),
  ('الهام فايز',   'counseling', true, false, 18, 40, false),
  ('انجيل نجيب',   'counseling', true, false, 18, 40, false),
  ('راعوث',        'counseling', true, false, 18, 40, false),
  ('ميرال ارنست',  'counseling', true, false, 18, 40, false),
  ('ماري نصر',     'counseling', true, false, 18, 40, false),
  ('هويدا',        'counseling', true, false, 18, 40, false),
  ('ابانوب عادل',  'counseling', true, false, 18, 40, false),
  ('جولي',         'counseling', true, false, 18, 40, false);

-- Individual counseling, other age ranges
insert into core.therapists (full_name, specialty, accepts_individual, accepts_couple, min_age, max_age, married_only) values
  ('جون نبيل',   'counseling', true, false, 10, 30, false),   -- children, teens and youth
  ('ميرهان سعد', 'counseling', true, false, 18, 50, false);

-- Individual + couple counseling
insert into core.therapists (full_name, specialty, accepts_individual, accepts_couple, min_age, max_age, married_only) values
  ('رشا ميخائيل', 'counseling', true, true, 18, 50, false),
  ('باسم ذكي',    'counseling', true, true, 18, 50, false),
  ('مختارة فوزي', 'counseling', true, true, null, null, true);  -- married only

-- Couple counseling only (two people, one WhatsApp number, one record)
insert into core.therapists (full_name, specialty, accepts_individual, accepts_couple, min_age, max_age, married_only) values
  ('ايهاب وشيرين', 'counseling', false, true, null, null, true);

-- Doctors (assumed individual sessions only)
insert into core.therapists (full_name, specialty, accepts_individual, accepts_couple, min_age, max_age, married_only, notes) values
  ('د/مارينا فيليب', 'nutrition',     true, false, null, null, false, 'دكتورة تغذية - كل الفئات'),
  ('د/مارينا يوحنا', 'mental_health', true, false, 18,   40,   false, 'دكتورة نفسية'),
  ('د/شهير طلعت',    'mental_health', true, false, null, null, false, 'دكتور نفسي - كل الفئات');
