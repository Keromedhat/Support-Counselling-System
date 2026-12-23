/** الجلسات اليومية والقائمة الجانبية ولوحة المركز. */
const periodToday = () => {
  const [y, m, d] = todayCairo().split('-').map(Number);
  return { year: y, month: m, day: d };
};
state.period = periodToday();
state.summary = null;
state.periodError = false;
state.sessionCount = 0;
state.moreBusy = false;
let periodRequest = 0;
const padPeriod = (n) => String(n).padStart(2, '0');
const periodDays = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function periodRange() {
  const { year: y, month: m, day: d } = state.period;
  if (!m) return [y + '-01-01', y + '-12-31'];
  const prefix = y + '-' + padPeriod(m) + '-';
  return d
    ? [prefix + padPeriod(d), prefix + padPeriod(d)]
    : [prefix + '01', prefix + padPeriod(periodDays(y, m))];
}
function periodFilters() {
  const { year: y, month: m, day: d } = state.period;
  const monthName = (i) =>
    new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, i - 1, 1)),
    );
  const months = Array.from(
    { length: 12 },
    (_, i) =>
      '<option value="' +
      (i + 1) +
      '" ' +
      (m === i + 1 ? 'selected' : '') +
      '>' +
      monthName(i + 1) +
      '</option>',
  ).join('');
  const days = m
    ? Array.from(
        { length: periodDays(y, m) },
        (_, i) =>
          '<option value="' +
          (i + 1) +
          '" ' +
          (d === i + 1 ? 'selected' : '') +
          '>' +
          (i + 1) +
          '</option>',
      ).join('')
    : '';
  return (
    '<section class="period-filters" aria-label="اختر الفترة"><label>السنة<input type="number" min="1900" max="9999" step="1" data-period="year" value="' +
    y +
    '"></label>' +
    '<label>الشهر<select data-period="month"><option value="0" ' +
    (!m ? 'selected' : '') +
    '>كل الشهور</option>' +
    months +
    '</select></label>' +
    '<label>اليوم<select data-period="day" ' +
    (!m ? 'disabled' : '') +
    '><option value="0" ' +
    (!d ? 'selected' : '') +
    '>كل الأيام</option>' +
    days +
    '</select></label>' +
    '<button class="linkbtn" data-period-reset>إعادة لليوم</button></section>'
  );
}
function sessionPeriodQuery(from, to, start) {
  return sb
    .schema('booking')
    .from('v_sessions')
    .select('*', { count: 'exact' })
    .gte('session_date', from)
    .lte('session_date', to)
    .in('status', ['held', 'confirmed', 'attended', 'no_show'])
    .order('starts_at')
    .order('booking_id')
    .range(start, start + 59);
}
async function load() {
  const request = ++periodRequest,
    [from, to] = periodRange();
  state.loading = true;
  state.moreBusy = false;
  state.summary = null;
  state.periodError = false;
  state.payFor = null;
  state.rs = null;
  try {
    const [rows, summary, wait, aff] = await Promise.all([
      sessionPeriodQuery(from, to, 0),
      sb.schema('booking').rpc('dashboard_period_summary', { p_from: from, p_to: to }),
      bs().from('v_waiting').select('*').order('therapist_name').order('created_at'),
      bs()
        .from('v_affected_by_therapist')
        .select('*')
        .order('original_start', { ascending: false })
        .limit(100),
    ]);
    if (request !== periodRequest) return;
    if (rows.error) toast(niceError(rows.error), true);
    state.rows = rows.data || [];
    state.sessionCount = rows.count || 0;
    state.summary = summary.error ? null : summary.data;
    state.periodError = !!summary.error;
    state.wait = wait.error ? [] : wait.data || [];
    state.aff = aff.error ? [] : aff.data || [];
  } catch (e) {
    if (request !== periodRequest) return;
    state.rows = [];
    state.sessionCount = 0;
    state.periodError = true;
    toast(niceError(e), true);
  } finally {
    if (request === periodRequest) {
      state.loading = false;
      if (state.view === 'today') renderKeep();
    }
  }
}
async function loadMorePeriod() {
  if (state.moreBusy) return;
  const request = periodRequest,
    [from, to] = periodRange(),
    start = state.rows.length;
  state.moreBusy = true;
  render();
  try {
    const r = await sessionPeriodQuery(from, to, start);
    if (request !== periodRequest) return;
    if (r.error) throw r.error;
    state.rows.push(...(r.data || []));
    state.sessionCount = r.count ?? state.sessionCount;
  } catch (e) {
    toast(niceError(e), true);
  } finally {
    if (request === periodRequest) {
      state.moreBusy = false;
      if (state.view === 'today') render();
    }
  }
}
/** الشاشة الموحّدة: الجلسات والحجوزات مع أفعال كل حالة. */
function renderToday(app) {
  const s = state.summary,
    p = state.period,
    now = periodToday(),
    isToday = p.year === now.year && p.month === now.month && p.day === now.day,
    tab = state.screen.tab || 'sessions';
  const metric = (label, value, hint) =>
    '<div class="stat"' +
    (hint ? ' title="' + esc(hint) + '" data-hint="' + esc(hint) + '"' : '') +
    '><span>' +
    label +
    (hint ? '<i class="info-dot" aria-hidden="true">?</i>' : '') +
    '</span><b>' +
    value +
    '</b></div>';
  const num = (n) => (s ? nf(n) : '—');
  const amount = (n) => (s ? money(n) : '—');
  const tabs = [
    ['sessions', 'الجلسات'],
    ['wait', 'الانتظار (' + state.wait.length + ')'],
    ['aff', 'متأثرين باعتذار (' + state.aff.filter((x) => !x.rebooked).length + ')'],
  ];
  const body =
    tab === 'wait'
      ? waitHtml()
      : tab === 'aff'
        ? affectedHtml()
        : state.loading
          ? '<div class="center">بحمّل الجلسات…</div>'
          : state.rows.length
            ? '<div class="session-list">' + state.rows.map(sessionRow).join('') + '</div>'
            : '<div class="empty">مفيش جلسات في الفترة دي. <button class="linkbtn" data-a="newbk">احجز جلسة</button></div>';
  app.innerHTML =
    '<div class="wrap">' +
    sidebarHtml() +
    '<header class="page-heading"><div><p class="overline">لوحة المركز</p><h1>' +
    (isToday ? 'جلسات اليوم' : 'الجلسات') +
    '</h1><p class="meta">' +
    esc(state.admin.full_name) +
    '</p></div><div class="heading-actions"><button class="outline-btn" data-open-search>بحث</button><button class="outline-btn" data-a="refresh">تحديث</button><button class="primary-btn" data-a="newbk">+ حجز جديد</button></div></header>' +
    '<div class="screen-bar">' +
    periodFilters() +
    '<nav class="screen-tabs" aria-label="أقسام الجلسات">' +
    tabs
      .map(
        ([k, l]) =>
          '<button class="screen-tab ' +
          (tab === k ? 'active' : '') +
          '" data-a="tab" data-v="' +
          k +
          '">' +
          l +
          '</button>',
      )
      .join('') +
    '</nav></div>' +
    (tab === 'sessions'
      ? '<div class="stats period-stats">' +
        metric('عدد الجلسات', num(s?.total)) +
        metric('حضروا', num(s?.attended)) +
        metric('حالات عدم الحضور', num(s?.no_show)) +
        metric(
          'الإيراد المتوقع',
          amount(s?.expected),
          'المتوقع تحصيله للجلسات المؤكدة والتي حضرها المستفيدون، وفق سعر الجلسة ومدتها.',
        ) +
        metric(
          'الإيراد المحصّل',
          amount(s?.collected),
          'المحصّل فعليًا هو مدفوعات المستفيدين المسجلة خلال الفترة، دون التبرعات.',
        ) +
        '</div>'
      : '') +
    (state.periodError
      ? '<div class="notice">تعذر تحميل ملخص الفترة. تأكد من تشغيل ملف تحديث قاعدة البيانات.</div>'
      : '') +
    (s?.missing_prices
      ? '<div class="notice">بعض الجلسات بلا سعر محدد. ' + num(s.missing_prices) + '</div>'
      : '') +
    body +
    (!state.loading && tab === 'sessions' && state.rows.length < state.sessionCount
      ? '<div class="more"><button class="btn" data-period-more ' +
        (state.moreBusy ? 'disabled' : '') +
        '>تحميل المزيد</button></div>'
      : '') +
    '</div>';
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-forgot]')) {
    e.preventDefault();
    forgotPassword();
  }
});
if (typeof sb !== 'undefined' && sb && sb.auth.onAuthStateChange)
  sb.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') showRecoveryDialog();
  });

function authView(form) {
  return `<main class="auth-layout">
    <section class="auth-brand">
      <div class="auth-brand-content"><div class="auth-logo-art"></div><h2>إدارة المركز</h2><p>مساحة عمل للمشيرين والمستفيدين وإدارة الجلسات.</p></div>
      <div class="auth-orbit" aria-hidden="true"></div>
    </section>
    <section class="auth-area" id="auth">${form}</section>
  </main>`;
}

function render() {
  const app = document.getElementById('app');
  if (!sb)
    return (app.innerHTML = authView(
      '<h1>إعداد لوحة المركز</h1><p>أضف رابط مشروع Supabase والمفتاح العام (anon key) في CONFIG أول السكريبت، ثم حدّث الصفحة.</p>',
    ));
  if (!state.user)
    return (app.innerHTML =
      authView(`<form class="login" id="login"><p class="overline">لوحة المركز</p><h1>أهلاً بعودتك</h1><p class="who">سجّل الدخول للوصول إلى حسابك.</p>
    <div class="f"><label>الإيميل<input name="email" type="email" autocomplete="username" required dir="ltr"></label>
    <label>كلمة السر<input name="password" type="password" autocomplete="current-password" required dir="ltr"></label>
    <div class="err">${esc(state.error)}</div><button class="btn main" ${state.busy ? 'disabled' : ''}>دخول</button>
    <button class="linkbtn" type="button" data-forgot>نسيت كلمة السر</button></div></form>`));

  if (state.view === 'home') return renderHome(app);
  if (state.view !== 'today') return renderOther();
  return renderToday(app);
}

function sessionRow(r) {
  const rem = Number(r.remaining),
    id = r.booking_id;
  let money_ = '',
    acts = '';
  if (r.status === 'attended') {
    money_ =
      '<div class="row-money"><span>المستحق <b>' +
      money(r.amount_due) +
      '</b></span><span>دفعه المستفيد <b>' +
      money(r.paid) +
      '</b></span><span class="rem ' +
      (rem <= 0 ? 'zero' : '') +
      '">المتبقي <b>' +
      money(rem) +
      '</b></span>' +
      (Number(r.funded) > 0
        ? '<span class="meta">منهم ' + money(r.funded) + ' تمويل من التبرعات.</span>'
        : '') +
      '</div>';
  }
  if (r.status === 'confirmed')
    acts =
      '<button class="btn ok" data-a="att" data-v="1" data-id="' + id + '">حضر</button>' +
      '<button class="btn no" data-a="att" data-v="0" data-id="' + id + '">لم يحضر</button>' +
      '<button class="btn small" data-a="rs" data-id="' + id + '">تغيير الميعاد</button>';
  if (r.status === 'held')
    acts = '<button class="btn ok" data-a="confirm" data-id="' + id + '">تأكيد</button>';
  if (r.status === 'attended')
    acts =
      (rem > 0 ? '<button class="btn main" data-a="paytoggle" data-id="' + id + '">تسجيل دفع</button>' : '') +
      '<button class="btn small" data-a="fix" data-to="no_show" data-id="' + id + '">تصحيح: لم يحضر</button>';
  if (r.status === 'no_show')
    acts = '<button class="btn small" data-a="fix" data-to="attended" data-id="' + id + '">تصحيح: حضر</button>';
  if (['held', 'confirmed'].includes(r.status))
    acts += '<button class="btn small ghost" data-a="cancel" data-id="' + id + '">إلغاء</button>';
  return (
    '<article class="srow st-' + r.status + '">' +
    '<div class="srow-time"><b>' + fmtTime(r.starts_at) + '</b><small>حتى ' + fmtTime(r.ends_at) +
    '</small><small class="room">' + esc(r.room_name) + '</small></div>' +
    '<div class="srow-main"><h3>' + esc(r.beneficiary_name) +
    ' <small>' + (r.beneficiary_age ? r.beneficiary_age + ' سنة' : '') + '</small></h3>' +
    '<div class="meta">مع ' + esc(r.therapist_name) + '، جلسة ' + TYPE[r.session_type] + '، ' +
    r.duration_minutes / 60 + ' ساعة</div>' +
    money_ +
    (state.rs && state.rs.id === id ? reschedulePanel(r) : '') +
    (state.payFor === id && rem > 0 ? payForm(r, rem) : '') +
    '</div>' +
    '<div class="srow-status"><span class="badge b-' + r.status + '">' + STATUS[r.status] + '</span></div>' +
    '<div class="srow-acts">' + acts + '</div></article>'
  );
}
function reschedulePanel() {
  const rs = state.rs;
  return (
    '<div class="inline-panel"><div class="grid2"><label>التاريخ<input id="rs-date" type="date" value="' +
    rs.date +
    '"></label><label>المدة<select id="rs-dur">' +
    durOpts(rs.dur) +
    '</select></label></div><div class="acts"><button class="btn" data-a="rsslots">عرض المواعيد المتاحة</button>' +
    '<button class="btn small" data-a="rsclose">قفل</button></div>' +
    (rs.slots
      ? rs.slots.length
        ? '<div class="chips">' +
          rs.slots
            .map((x) => '<button class="chip" data-a="rspick" data-s="' + x.slot_start + '">' + fmtTime(x.slot_start) + '</button>')
            .join('') +
          '</div>'
        : '<div class="meta">مفيش مواعيد متاحة في اليوم ده.</div>'
      : '') +
    '</div>'
  );
}
function payForm(r, rem) {
  return `<div class="inline-panel"><label>المبلغ (المتبقي ${money(rem)})<input id="pay-amt" type="number" inputmode="decimal" min="1" step="any" value="${rem}"></label>
    <div class="seg"><label><input type="radio" name="pm" value="cash" checked>كاش</label><label><input type="radio" name="pm" value="transfer">محفظة إلكترونية</label></div>
    <label id="proof" hidden>سكرين شوت التحويل<input id="pay-file" type="file" accept="image/*"></label>
    <div class="acts"><button class="btn main" data-a="paysave" data-id="${r.booking_id}" data-rem="${rem}">حفظ الدفع</button><button class="btn small" data-a="paycancel">إلغاء</button></div></div>`;
}

async function run(fn, okMsg) {
  const restore = keepForm();
  let failed = false;
  setBusy(true);
  try {
    await fn();
    if (okMsg) toast(okMsg);
    state.payFor = null;
    state.rs = null;
    await load();
  } catch (e) {
    failed = true;
    toast(niceError(e), true);
  } finally {
    setBusy(false);
    renderKeep();
    if (failed) restore();
  }
}
const shift = (n) => {
  const d = new Date(state.date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  state.date = d.toISOString().slice(0, 10);
  state.payFor = null;
  load();
};

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || state.busy) return;
  const a = el.dataset.a,
    id = el.dataset.id;
  if (a === 'refresh') return navigate(load);
  if (a === 'logout') {
    await sb.auth.signOut();
    state.user = state.admin = null;
    state.rows = [];
    return render();
  }
  if (a === 'tab') {
    state.screen.tab = el.dataset.v;
    return renderKeep();
  }
  if (a === 'newbk') {
    state.nb = nbNew(null);
    state.view = 'nb';
    return render();
  }
  if (a === 'paytoggle') {
    state.payFor = state.payFor === id ? null : id;
    state.rs = null;
    return renderKeep();
  }
  if (a === 'paycancel') {
    state.payFor = null;
    return renderKeep();
  }
  if (a === 'confirm')
    return run(() => rpc('booking', 'confirm_booking', { p_booking: id }), 'اتأكد الحجز.');
  if (a === 'cancel') {
    const by = await askChoice({
      title: 'إلغاء الحجز',
      message: 'الفرق بين الاختيارين هو مين بيتحمل المخالفة.',
      options: [
        { value: 'admin', label: 'إلغاء بدون مخالفة', hint: 'مش هيتسجل حظر على المستفيد.' },
        {
          value: 'beneficiary',
          label: 'إلغاء بطلب المستفيد',
          hint: 'لو أقل من 24 ساعة بيتسجل عليه حظر أسبوع.',
          danger: true,
        },
      ],
    });
    if (!by) return;
    return run(async () => {
      const r = await rpc('booking', 'cancel_booking', { p_booking: id, p_by: by, p_reason: null });
      toast(r && r.banned_until ? 'اتلغى، واتسجل حظر لحد ' + dShort(r.banned_until) : 'اتلغى الحجز.');
    });
  }
  if (a === 'rs') {
    const r = state.rows.find((x) => x.booking_id === id);
    state.payFor = null;
    state.rs = {
      id,
      th: r.therapist_id,
      dur: r.duration_minutes,
      date: addDays(todayCairo(), 1),
      slots: null,
    };
    return renderKeep();
  }
  if (a === 'rsclose') {
    state.rs = null;
    return renderKeep();
  }
  if (a === 'rsslots') {
    state.rs.date = document.getElementById('rs-date').value;
    state.rs.dur = +document.getElementById('rs-dur').value;
    return run(async () => {
      state.rs.slots = await rpc('booking', 'available_slots', {
        p_therapist: state.rs.th,
        p_from: state.rs.date,
        p_to: state.rs.date,
        p_duration_minutes: state.rs.dur,
      });
    });
  }
  if (a === 'rspick') {
    const rs = state.rs;
    return run(async () => {
      await rpc('booking', 'reschedule_booking', {
        p_booking: rs.id,
        p_new_starts_at: el.dataset.s,
        p_new_duration_minutes: rs.dur,
      });
      toast('اتغير الميعاد.');
    });
  }
  if (a === 'att') {
    const yes = el.dataset.v === '1';
    const ok = await askConfirm({
      title: yes ? 'تسجيل الحضور' : 'تسجيل عدم الحضور',
      message: yes
        ? 'المستفيد حضر؟ هيتثبت سعر الجلسة.'
        : 'المستفيد لم يحضر؟ هيتسجل عليه حظر أسبوع.',
      ok: yes ? 'حضر' : 'لم يحضر',
      danger: !yes,
    });
    if (!ok) return;
    return run(
      () => rpc('booking', 'record_attendance', { p_booking: id, p_attended: yes }),
      yes ? 'اتسجل الحضور.' : 'اتسجل إنه لم يحضر.',
    );
  }
  if (a === 'fix') {
    const reason = await askText({
      title: 'تصحيح التسجيل',
      label: 'سبب التصحيح',
      ok: 'تنفيذ التصحيح',
    });
    if (!reason) return;
    return run(
      () =>
        rpc('booking', 'correct_attendance', {
          p_booking: id,
          p_to: el.dataset.to,
          p_reason: reason,
        }),
      'اتصحح التسجيل.',
    );
  }
  if (a === 'paysave') {
    const amount = Number(document.getElementById('pay-amt').value),
      rem = Number(el.dataset.rem);
    const method = document.querySelector('input[name=pm]:checked').value;
    const file = document.getElementById('pay-file').files[0];
    if (!(amount > 0)) return toast('اكتب مبلغ صحيح.', true);
    if (amount > rem) return toast('المبلغ أكبر من المتبقي (' + money(rem) + ').', true);
    if (method === 'transfer' && !file) return toast('ارفع سكرين شوت التحويل.', true);
    return run(async () => {
      let path = null;
      if (method === 'transfer') {
        path = `payments/${id}/${Date.now()}.${(file.name.split('.').pop() || 'jpg').toLowerCase()}`;
        const { error } = await sb.storage
          .from('proofs')
          .upload(path, file, { contentType: file.type });
        if (error) throw error;
      }
      await rpc('finance', 'record_payment', {
        p_booking: id,
        p_amount: amount,
        p_method: method,
        p_proof_path: path,
      });
    }, 'اتسجل الدفع.');
  }
  if (a === 'wcancel')
    return run(async () => {
      const { error } = await bs()
        .from('waiting_list')
        .update({ status: 'cancelled' })
        .eq('id', id);
      if (error) throw error;
      toast('اتشال من الانتظار.');
    });
});
document.addEventListener('change', (e) => {
  if (e.target.name === 'pm')
    document.getElementById('proof').hidden = e.target.value !== 'transfer';
});
document.addEventListener('submit', async (e) => {
  if (e.target.id !== 'login') return;
  e.preventDefault();
  const f = new FormData(e.target);
  setBusy(true);
  state.error = '';
  render();
  const { data, error } = await sb.auth.signInWithPassword({
    email: f.get('email'),
    password: f.get('password'),
  });
  setBusy(false);
  if (error) {
    state.error = niceError(error);
    return render();
  }
  await afterLogin(data.user);
});
setInterval(() => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
  if (state.user && state.view === 'today' && !state.busy && !state.payFor && !state.rs && !typing && !document.hidden)
    load();
}, 120000);

const SPEC = { counseling: 'مشورة', nutrition: 'تغذية', mental_health: 'الصحة النفسية' };
const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
Object.assign(state, {
  view: 'today',
  th: [],
  prices: [],
  avail: [],
  locs: [],
  waits: {},
  q: '',
  flt: 'all',
  edit: null,
  draft: null,
});
const cs = () => sb.schema('core');
const shellIcons = {
  home: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/>',
  today:
    '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18m-13 5h3m3 0h3"/>',
  bk: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2h6v2M8 10h8m-8 4h8m-8 4h5"/>',
  ben: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m1 3a5 5 0 0 1 4 5v1"/>',
  th: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2M8 15l4 3 4-3"/>',
  fin: '<rect x="3" y="5" width="18" height="15" rx="3"/><path d="M3 9h18m-6 5h4"/>',
  rep: '<path d="M3 21h18M6 17v-5m6 5V7m6 10V3"/>',
  log: '<path d="M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h5"/>',
  settings:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
};
function shellIcon(k) {
  return (
    '<svg class="shell-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (shellIcons[k] || '') +
    '</svg>'
  );
}
function langButton(code, label) {
  const on = typeof uiLang === 'string' && uiLang === code;
  return (
    '<button type="button" class="' +
    (on ? 'active' : '') +
    '" data-ui-lang="' +
    code +
    '" aria-pressed="' +
    String(on) +
    '">' +
    label +
    '</button>'
  );
}
function sidebarHtml() {
  const items = [
    ['home', 'الرئيسية'],
    ['today', 'الجلسات'],
    ['ben', 'المستفيدين'],
    ['th', 'المشيرين'],
    ['fin', 'الحسابات'],
    ['rep', 'التقارير'],
    ['log', 'السجل'],
  ];
  const toggle = (reopen) =>
    '<button type="button" class="sidebar-toggle' +
    (reopen ? ' sidebar-reopen' : '') +
    '" data-menu-toggle aria-controls="app-sidebar" aria-expanded="' +
    String(!reopen) +
    '" aria-label="' +
    (reopen ? 'فتح القائمة' : 'إغلاق القائمة') +
    '">' +
    shellIcon('menu') +
    '</button>';
  return (
    toggle(true) +
    '<div class="sidebar-scrim" data-menu-close></div><aside class="app-sidebar" id="app-sidebar">' +
    '<div class="sidebar-heading"><span class="sidebar-brand"><span class="brand-mark"></span><b>خدمة المساندة<small>Support Service</small></b></span>' +
    toggle(false) +
    '</div>' +
    '<nav aria-label="القائمة الرئيسية">' +
    items
      .map(([k, label]) => {
        const active = state.view === k || (k === 'today' && state.view === 'nb');
        const attr = ['home', 'today'].includes(k)
          ? 'data-shell="' + k + '"'
          : 'data-t="go" data-v="' + k + '"';
        return (
          '<button type="button" class="side-link ' +
          (active ? 'active' : '') +
          '" ' +
          attr +
          ' aria-label="' +
          label +
          '" title="' +
          label +
          '"' +
          (active ? ' aria-current="page"' : '') +
          '>' +
          shellIcon(k) +
          '<span>' +
          label +
          '</span></button>'
        );
      })
      .join('') +
    '</nav><div class="sidebar-user"><span class="user-avatar">' +
    esc((state.admin?.full_name || 'A').trim().charAt(0)) +
    '</span><span><b data-user-content>' + esc(state.admin?.full_name || '') +
    '</b><small>مدير المركز</small></span></div><div class="sidebar-tools">' +
    '<button type="button" class="side-link" data-account-action="password">تغيير كلمة السر</button>' +
    '<button type="button" class="side-link" data-a="logout">خروج</button>' +
    '<div class="sidebar-languages" aria-label="اللغة">' +
    langButton('ar', 'العربية') +
    langButton('en', 'English') +
    '</div></div></aside>'
  );
}
function syncSidebarToggle() {
  const expanded =
    window.innerWidth <= 850
      ? document.body.classList.contains('menu-open')
      : !document.body.classList.contains('sidebar-hidden');
  document.querySelectorAll('[data-menu-toggle]').forEach((button) => {
    button.setAttribute('aria-expanded', String(expanded));
  });
}
function closeSidebar() {
  document.body.classList.remove('menu-open');
  syncSidebarToggle();
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-menu-toggle]')) {
    if (window.innerWidth > 850) {
      const hidden = document.body.classList.toggle('sidebar-hidden');
      try {
        localStorage.setItem('center-sidebar-hidden', String(hidden));
      } catch (_) {}
    } else {
      document.body.classList.toggle('menu-open');
    }
    syncSidebarToggle();
    const open =
      window.innerWidth <= 850
        ? document.body.classList.contains('menu-open')
        : !document.body.classList.contains('sidebar-hidden');
    document
      .querySelector(open ? '.sidebar-toggle:not(.sidebar-reopen)' : '.sidebar-reopen')
      ?.focus();
    return;
  }
  if (e.target.closest('[data-menu-close]')) {
    closeSidebar();
    return;
  }
  if (e.target.closest('.app-sidebar button')) closeSidebar();
  const b = e.target.closest('[data-shell]');
  if (!b || !state.user) return;
  e.preventDefault();
  closeSidebar();
  state.edit = null;
  const v = b.dataset.shell;
  state.cDetail = null;
  state.view = v;
  state.bn.sel = null;
  if (v === 'today') {
    state.period = periodToday();
    state.screen.tab = 'sessions';
    navigate(load);
    return;
  }
  const action = {
    home: loadHome,
    ben: loadBn,
    th: loadTh,
    fin: loadFin,
    rep: loadRep,
    log: loadLog,
  }[v];
  if (action) navigate(action);
  else render();
});
window.addEventListener('resize', () => {
  if (window.innerWidth > 850) document.body.classList.remove('menu-open');
  syncSidebarToggle();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSidebar();
});
let homeRequest = 0;
function homeRange() {
  const t = todayCairo(),
    [y, m] = t.split('-').map(Number);
  return [new Date(Date.UTC(y, m - 6, 1)).toISOString().slice(0, 10), t];
}
/** تحميل مؤشرات اليوم والاتجاهات مع تجاهل الطلبات القديمة. */
async function loadHome() {
  const request = ++homeRequest,
    t = todayCairo(),
    [from, to] = homeRange();
  state.home = null;
  state.homeError = false;
  state.homeLoading = true;
  try {
    const [sum, share, rows, trends, extras] = await Promise.all([
      sb.schema('booking').rpc('dashboard_period_summary', { p_from: t, p_to: t }),
      sb.schema('finance').rpc('counselor_share_summary', { p_from: t, p_to: t }),
      sessionPeriodQuery(t, t, 0),
      sb.schema('finance').rpc('dashboard_trends', { p_from: from, p_to: to }),
      homeExtras().catch(() => null),
    ]);
    if (request !== homeRequest) return;
    if (sum.error) throw sum.error;
    if (rows.error) throw rows.error;
    state.home = {
      summary: sum.data,
      share: share.error ? null : share.data,
      rows: rows.data || [],
      trends: trends.error ? null : trends.data,
      extras,
    };
  } catch (e) {
    if (request === homeRequest) {
      state.homeError = true;
      toast(niceError(e), true);
    }
  } finally {
    if (request === homeRequest) {
      state.homeLoading = false;
      if (state.view === 'home') render();
    }
  }
}
function chartBars(title, rows, series) {
  if (!rows)
    return (
      '<section class="chart-panel"><h3>' +
      title +
      '</h3><p class="meta">الرسم البياني غير متاح حالياً.</p></section>'
    );
  const hasValues = rows.some((r) => series.some((x) => Number(r[x.key]) !== 0 && Number.isFinite(Number(r[x.key]))));
  if (!hasValues) return '<section class="chart-panel"><h3>' + title +
    '</h3><p class="chart-empty">لا توجد بيانات للرسم خلال الفترة.</p></section>';
  const max = Math.max(1, ...rows.flatMap((r) => series.map((x) => Number(r[x.key]) || 0)));
  const unit = series.some((x) => x.money) ? '<p class="chart-unit">القيم بالجنيه</p>' : '';
  return (
    '<section class="chart-panel"><h3>' +
    title +
    '</h3>' + unit + '<div class="chart-legend">' +
    series
      .map((s, i) => '<span><i class="chart-dot color-' + i + '"></i>' + s.label + '</span>')
      .join('') +
    '</div>' +
    '<div class="chart-rows">' +
    (rows.length
      ? rows
          .map(
            (r) =>
              '<div class="chart-row"><div class="chart-label" ' +
              (r.user ? 'data-user-content' : '') +
              '>' +
              esc(r.label) +
              '</div><div class="chart-bars">' +
              series
                .map((s, i) => {
                  const v = Number(r[s.key]) || 0;
                  return (
                    '<div class="bar-line"><span class="bar-track"><i class="color-' +
                    i +
                    '" style="width:' +
                    Math.max(0, Math.min(100, (v / max) * 100)) +
                    '%"></i></span><b title="' +
                    esc(s.money ? money(v) : nf(v)) +
                    '">' +
                    esc(s.money ? nf(v) : nf(v)) +
                    '</b></div>'
                  );
                })
                .join('') +
              '</div></div>',
          )
          .join('')
      : '<p class="meta">لا توجد بيانات للفترة.</p>') +
    '</div></section>'
  );
}
function monthChartRows(trends) {
  if (!Array.isArray(trends)) return null;
  return trends.map((r) => ({
    ...r,
    label: new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(r.month + 'T12:00:00Z')),
  }));
}
const moneySeries = [
  { key: 'revenue', label: 'إيرادات الجلسات', money: true },
  { key: 'expenses', label: 'المصروفات', money: true },
  { key: 'donations', label: 'التبرعات المستلمة', money: true },
];
function reportChartsHtml(d, share, trends) {
  const counselors = [...(d.therapists || [])].sort((a, b) => b.sessions - a.sessions).slice(0, 8).map((t) => ({
    label: t.therapist,
    user: true,
    sessions: t.sessions,
    no_show: t.no_show,
  }));
  const attendance = [
    {
      label: 'الجلسات',
      attended: d.sessions_attended,
      no_show: d.sessions_no_show,
      cancelled: d.sessions_cancelled,
    },
  ];
  const shares = share
    ? Number(share.missing_attended)
      ? null
      : [{ label: 'الجلسات المنفذة', center: share.accrued_center, share: share.accrued_share }]
    : null;
  return (
    '<div class="chart-grid">' +
    chartBars('الإيرادات والمصروفات شهرياً', monthChartRows(trends), moneySeries) +
    chartBars('عدد الجلسات لكل مشير · الأعلى ٨', counselors, [
      { key: 'sessions', label: 'حضروا' },
      { key: 'no_show', label: 'حالات عدم الحضور' },
    ]) +
    chartBars('توزيع نصيب المركز والمشيرين', shares, [
      { key: 'center', label: 'نصيب المركز', money: true },
      { key: 'share', label: 'نصيب المشير', money: true },
    ]) +
    chartBars('الحضور والإلغاء', attendance, [
      { key: 'attended', label: 'حضروا' },
      { key: 'no_show', label: 'حالات عدم الحضور' },
      { key: 'cancelled', label: 'الإلغاء' },
    ]) +
    '</div>'
  );
}
function renderHome(app) {
  const h = state.home,
    s = h?.summary,
    amount = (v) => (v == null ? '—' : money(v)),
    num = (v) => (v == null ? '—' : nf(v));
  const metric = (label, value, view, icon) =>
    '<button class="home-metric" data-shell="' +
    view +
    '"><span class="metric-icon">' +
    shellIcon(icon) +
    '</span><span>' +
    label +
    '</span><b>' +
    value +
    '</b></button>';
  const rows = (h?.rows || []).slice(0, 8);
  app.innerHTML =
    '<div class="wrap home-page">' +
    sidebarHtml() +
    '<header class="page-heading"><div><p class="overline">لوحة المركز</p><h1>الرئيسية</h1><p class="meta">مرحباً، ' +
    esc(state.admin.full_name) +
    '</p></div><div class="heading-actions"><button class="outline-btn" data-open-search>بحث</button><button class="outline-btn" data-home-refresh>تحديث</button></div></header>' +
    '<div class="home-metrics">' +
    metric('عدد الجلسات', num(s?.total), 'today', 'today') +
    metric('حضروا', num(s?.attended), 'today', 'ben') +
    metric('حالات عدم الحضور', num(s?.no_show), 'today', 'log') +
    metric('الإيراد المحصّل', amount(s?.collected), 'fin', 'fin') +
    '</div>' +
    (state.homeLoading
      ? '<p class="meta">بحمّل الجلسات…</p>'
      : state.homeError
        ? '<p class="notice">تعذر تحميل بيانات الصفحة الرئيسية.</p>'
        : '') +
    '<div class="home-panels">' +
    '<section class="chart-panel dashboard-sessions"><div class="section-title"><h2>جلسات اليوم</h2><button class="outline-btn" data-shell="today">عرض الجلسات</button></div>' +
    (rows.length
      ? '<div class="tbl"><table><tr><th>الميعاد</th><th>المستفيد</th><th>المشير</th><th>الحالة</th></tr>' +
        rows
          .map(
            (r) =>
              '<tr><td>' +
              fmtTime(r.starts_at) +
              '</td><td data-user-content>' +
              esc(r.beneficiary_name) +
              '</td><td data-user-content>' +
              esc(r.therapist_name) +
              '</td><td><span class="badge b-' +
              r.status +
              '">' +
              STATUS[r.status] +
              '</span></td></tr>',
          )
          .join('') +
        '</table></div>'
      : state.homeLoading || state.homeError
        ? ''
        : '<p class="meta">مفيش جلسات في اليوم ده.</p>') +
    '</section>' +
    chartBars('الأداء المالي خلال آخر 6 شهور', monthChartRows(h?.trends), moneySeries) +
    homeExtrasHtml(h?.extras) +
    '</div></div>';
}

function counselorCard(t) {
  const pct = t.share_percent,
    types = [t.accepts_individual && 'فردي', t.accepts_couple && 'زوجي'].filter(Boolean);
  const rates = ['individual', 'couple']
    .filter((k) => (k === 'individual' ? t.accepts_individual : t.accepts_couple))
    .map((k) => {
      const price = curPrice(t.id, k);
      return (
        '<div><span>' + TYPE[k] + '</span><b>' + (price == null ? '—' : money(price)) + '</b></div>'
      );
    })
    .join('');
  const first = t.accepts_individual ? curPrice(t.id, 'individual') : curPrice(t.id, 'couple');
  return (
    '<button class="counselor-card" data-t="open" data-id="' +
    t.id +
    '"><div class="counselor-head"><span class="avatar-frame">' +
    shellIcon('th') +
    (t.photo_path ? '<img data-avatar-path="' + esc(t.photo_path) + '" alt="" hidden>' : '') +
    '</span><span class="counselor-name"><b data-user-content>' +
    esc(t.full_name) +
    '</b><small>' +
    SPEC[t.specialty] +
    '</small></span>' +
    (t.is_active ? '' : '<span class="badge b-confirmed">غير نشط</span>') +
    '</div>' +
    (t.description
      ? '<p class="counselor-desc" data-user-content>' + esc(t.description) + '</p>'
      : '') +
    '<div class="type-tags">' +
    types.map((v) => '<span>' + v + '</span>').join('') +
    '</div><div class="rate-list">' +
    rates +
    '<div><span>نسبة المشير</span><b>' +
    (pct == null ? 'غير محددة' : pct + '%') +
    '</b></div></div>' +
    '<span class="card-open">عرض التفاصيل ←</span></button>'
  );
}
