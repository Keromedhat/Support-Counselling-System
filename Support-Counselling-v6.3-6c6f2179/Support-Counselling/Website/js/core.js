/** الأدوات المشتركة وحالة التطبيق وتسجيل الدخول. */
const TZ = 'Africa/Cairo';
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const todayCairo = () => new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(new Date());
/** أرقام لاتينية مع أسماء عربية: أسرع في القراءة داخل لوحة إدارة. */
const NUM = 'ar-EG-u-nu-latn';
const nf = (n) => Number(n || 0).toLocaleString('en-US');
const fmtTime = (iso) =>
  new Date(iso).toLocaleTimeString(NUM, { hour: 'numeric', minute: '2-digit', timeZone: TZ });
const money = (n) => nf(n) + ' ج.م';
const STATUS = {
  held: 'حجز مؤقت',
  confirmed: 'مأكد',
  attended: 'حضر',
  no_show: 'لم يحضر',
  cancelled: 'ملغي',
  cancelled_by_therapist: 'اعتذار المشير',
  expired: 'منتهي',
};
const TYPE = { individual: 'فردي', couple: 'زوجي' };
const ERRORS = {
  ADMIN_REQUIRED: 'لازم تكون مسجل دخول كأدمن.',
  INVALID_STATUS_FOR_ATTENDANCE: 'حالة الحجز مش بتسمح بتسجيل الحضور.',
  NO_PRICE_SET: 'مفيش سعر للمشير ده. ضيف سعره الأول.',
  REASON_REQUIRED: 'لازم تكتب السبب.',
  VOID_PAYMENTS_FIRST: 'لازم تلغي المدفوعات الأول.',
  p_transfer_needs_proof: 'التحويل لازم يتسجل بسكرين شوت.',
  'would exceed the amount due': 'المبلغ أكبر من المتبقي على الجلسة.',
  INVALID_STATUS_FOR_CORRECTION: 'الحجز ده مينفعش يتصحح.',
  'Invalid login credentials': 'الإيميل أو كلمة السر غلط.',
  t_active_needs_phone: 'لازم رقم واتساب قبل التفعيل.',
  therapists_phone_key: 'الرقم ده مستخدم لمشير تاني.',
  t_age_order: 'السن "من" لازم يكون أقل من "لحد".',
  therapist_prices_therapist_id_session_type_effective_from_key:
    'فيه سعر بنفس تاريخ السريان. اختار تاريخ تاني.',
  'duplicate key': 'القيمة دي موجودة قبل كده.',
  SLOT_TAKEN: 'الميعاد اتحجز في اللحظة دي. اختار ميعاد تاني.',
  NO_FREE_ROOM: 'مفيش غرفة فاضية في الميعاد ده.',
  OUTSIDE_AVAILABILITY: 'الميعاد برة مواعيد المشير.',
  AGE_NOT_ACCEPTED: 'سن المستفيد مش مناسب للمشير ده.',
  MARRIED_ONLY: 'المشير ده بيقبل المتزوجين بس.',
  TOO_LATE_TO_RESCHEDULE: 'متأخر على تغيير الميعاد (أقل من ساعتين).',
  HOLD_EXPIRED_OR_INVALID: 'الحجز المؤقت خلصت مهلته.',
  SESSION_ALREADY_STARTED: 'الجلسة ابتدت خلاص.',
  SLOT_IN_PAST: 'الميعاد ده عدّى.',
  THERAPIST_NOT_ACTIVE: 'المشير ده مش نشط.',
  THERAPIST_DOES_NOT_ACCEPT_TYPE: 'المشير ده مش بيقبل نوع الجلسة دي.',
  CANNOT_CANCEL_STATUS: 'الحجز ده مينفعش يتلغي.',
  INVALID_STATUS_FOR_RESCHEDULE: 'لازم الحجز يكون مأكد عشان يتغير ميعاده.',
  BENEFICIARY_BANNED: 'المستفيد محظور حالياً.',
  'Void the donation allocations first': 'الغي تخصيصات التبرع الأول.',
  'would exceed donation amount': 'المبلغ أكبر من المتبقي في التبرع.',
  'has not been marked as attended': 'مينفعش تسجل فلوس لجلسة لسه ماتسجلش حضورها.',
  SAME_BENEFICIARY: 'ده نفس السجل.',
  BENEFICIARY_NOT_FOUND: 'السجل مش موجود أو اتدمج قبل كده.',
  bk_no_beneficiary_overlap: 'فيه حجزين متداخلين في السجلين. عدّل واحد الأول.',
  VIOLATION_NOT_FOUND_OR_ALREADY_WAIVED: 'المخالفة اترفعت قبل كده.',
};
const niceError = (e) => {
  const m = (e && e.message) || String(e);
  for (const k in ERRORS) if (m.includes(k)) return ERRORS[k];
  return 'حصلت مشكلة: ' + m;
};

const state = {
  user: null,
  admin: null,
  date: todayCairo(),
  rows: [],
  loading: false,
  busy: false,
  payFor: null,
  error: '',
};
// ينضّف الرابط لو اتلصق غلط (علامة / في الآخر، أو /rest/v1 وخلافه)
CONFIG.url = CONFIG.url
  .trim()
  .replace(/\/(rest|auth|storage)\/v1.*$/i, '')
  .replace(/\/+$/, '');
CONFIG.anonKey = CONFIG.anonKey.trim();
const sb = CONFIG.url ? supabase.createClient(CONFIG.url, CONFIG.anonKey) : null;
/** استدعاء دالة قاعدة البيانات وإظهار الخطأ للمستدعي. */
const rpc = async (schema, fn, args) => {
  const { data, error } = await sb.schema(schema).rpc(fn, args);
  if (error) throw error;
  return data;
};

function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ''), 3500);
}

async function init() {
  if (!sb) return render();
  const {
    data: { session },
  } = await sb.auth.getSession();
  if (session) await afterLogin(session.user);
  else render();
}
/** التحقق من حساب المدير قبل فتح لوحة المركز. */
async function afterLogin(user) {
  const { data } = await sb
    .schema('core')
    .from('admins')
    .select('id,full_name')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (!data) {
    await sb.auth.signOut();
    state.user = state.admin = null;
    state.error = 'الحساب ده مش مسجل كأدمن في المركز.';
    return render();
  }
  state.user = user;
  state.admin = data;
  await loadArchivePermissions();
  state.error = '';
  state.view = 'home';
  state.edit = null;
  await loadHome();
}
