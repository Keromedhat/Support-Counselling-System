/** الحجوزات والمستفيدون وإدارة السجلات. */
const bs = () => sb.schema('booking');
const nAr = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
const addDays = (d, n) => {
  const x = new Date(d + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const dShort = (iso) =>
  new Date(iso).toLocaleDateString('ar-EG-u-nu-latn', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: TZ,
  });
const durOpts = (v) =>
  [30, 60, 90, 120, 150, 180, 240]
    .map((m) => `<option value="${m}" ${m === v ? 'selected' : ''}>${m / 60} ساعة</option>`)
    .join('');
const ACT = ['held', 'confirmed', 'attended', 'no_show'],
  GONE = ['cancelled', 'cancelled_by_therapist', 'expired'];
Object.assign(state, {
  screen: { tab: 'sessions' },
  wait: [],
  aff: [],
  rs: null,
  bn: { q: '', rows: [], sel: null, d: null, row: null, phones: [], viol: [], hist: [] },
  nb: null,
  apRes: null,
});
const keepForm = () => {
  const v = [...document.querySelectorAll('#app [id]')]
    .filter((e) => 'value' in e && !['file', 'radio', 'checkbox'].includes(e.type))
    .map((e) => [e.id, e.value]);
  return () =>
    v.forEach(([i, x]) => {
      const e = document.getElementById(i);
      if (e) e.value = x;
    });
};
const act = async (fn, reload) => {
  const restore = keepForm();
  let failed = false;
  setBusy(true);
  try {
    const m = await fn();
    if (m) toast(m);
    if (reload) await reload();
  } catch (e) {
    failed = true;
    toast(niceError(e), true);
  } finally {
    setBusy(false);
    renderKeep();
    if (failed) restore();
  }
};
const renderOther = () =>
  ({
    th: renderTh,
    ben: renderBn,
    nb: renderNb,
    fin: renderFin,
    rep: renderRep,
    log: renderLog,
  })[state.view]();
const benQuery = (raw) => {
  raw = raw.trim();
  let q = cs().from('v_beneficiaries').select('*').eq('is_active', true);
  if (raw)
    q = /^[\d\s+]+$/.test(raw)
      ? q.ilike('phones_text', '%' + raw.replace(/\D/g, '').replace(/^0+/, '') + '%')
      : q.ilike('name_normalized', '%' + nAr(raw).replace(/[%,()]/g, '') + '%');
  return q.order('full_name');
};

const waitHtml = () =>
  state.wait.length
    ? state.wait
        .map(
          (w) =>
            `<div class="trow"><div><b data-user-content>${esc(w.beneficiary_name)}</b> <small>${w.beneficiary_age ?? ''}</small><div class="meta">عند ${esc(w.therapist_name)}، ${TYPE[w.session_type]}، ${w.kind === 'returning' ? 'قديم' : 'جديد'}، من ${dShort(w.created_at)}${w.status === 'offered' ? '، اتعرض عليه' : ''}</div></div><button class="btn small" data-a="wcancel" data-id="${w.waiting_id}">شيله</button></div>`,
        )
        .join('')
    : '<div class="empty">مفيش حد في الانتظار.</div>';
const affectedHtml = () =>
  state.aff.length
    ? state.aff
        .map(
          (x) =>
            `<div class="trow"><div><b data-user-content>${esc(x.beneficiary_name)}</b><div class="meta">اعتذار ${esc(x.therapist_name)}، الجلسة كانت ${dShort(x.original_start)}</div></div><span class="badge ${x.rebooked ? 'b-attended' : 'b-held'}">${x.rebooked ? 'حجز تاني' : 'لسه'}</span></div>`,
        )
        .join('')
    : '<div class="empty">مفيش حد متأثر.</div>';

async function loadBn() {
  const { data, error } = await benQuery(state.bn.q).limit(60);
  if (error) toast(niceError(error), true);
  state.bn.rows = data || [];
  const x = document.getElementById('bnlist');
  if (x && !state.bn.sel && state.view === 'ben') x.innerHTML = bnListHtml();
  else render();
}
const bnListHtml = () =>
  state.bn.rows.length
    ? '<div class="beneficiary-table"><div class="beneficiary-table-head"><span>الاسم</span><span>رقم التليفون</span><span>السن</span><span>الجلسات</span><span>الحالة</span></div>' + state.bn.rows
        .map(
          (
            r,
          ) => `<button class="beneficiary-row" data-b="bnopen" data-id="${r.id}"><b data-user-content>${esc(r.full_name)}</b><span dir="ltr">${esc(r.phones_text || '—')}</span><span>${r.age ?? '—'}</span><span>${r.sessions_attended ?? 0}</span><span class="badge ${r.banned_until ? 'b-no_show' : 'b-attended'}">${r.banned_until ? 'محظور' : 'مسجل'}</span></button>`,
        )
        .join('') + '</div>'
    : '<div class="empty">مفيش مستفيدين بالشكل ده.</div>';
/** تحميل ملف المستفيد وسجل جلساته وملخص حسابه. */
async function openBn(id) {
  const b = state.bn;
  const [r, p, v, h, summary] = await Promise.all([
    cs().from('v_beneficiaries').select('*').eq('id', id).single(),
    cs()
      .from('beneficiary_phones')
      .select('*')
      .eq('beneficiary_id', id)
      .order('is_primary', { ascending: false }),
    bs()
      .from('violations')
      .select('*')
      .eq('beneficiary_id', id)
      .order('occurred_at', { ascending: false }),
    bs()
      .from('v_sessions')
      .select('*', { count: 'exact' })
      .eq('beneficiary_id', id)
      .order('starts_at', { ascending: false })
      .order('booking_id')
      .range(0, 19),
    rpc('finance', 'beneficiary_account_summary', { p_beneficiary: id }).catch(() => null),
  ]);
  if (r.error) return toast(niceError(r.error), true);
  const x = r.data;
  b.sel = id;
  b.tab = 'sessions';
  b.row = x;
  b.d = {
    full_name: x.full_name,
    age: x.age ?? '',
    is_married: x.is_married == null ? '' : x.is_married ? '1' : '0',
    guardian_name: x.guardian_name || '',
    notes: x.notes || '',
    phone: '',
  };
  b.phones = p.data || [];
  b.viol = v.data || [];
  b.hist = h.data || [];
  b.histCount = h.count || 0;
  b.summary = summary;
  await loadBeneficiaryCounselors(id);
  render();
}
function renderBn() {
  const b = state.bn,
    app = document.getElementById('app');
  if (!b.sel)
    return (app.innerHTML =
      '<div class="wrap">' + sidebarHtml() +
      '<header class="page-heading"><div><p class="overline">لوحة المركز</p><h1>المستفيدين</h1><p class="meta">ابحث عن المستفيد وافتح ملفه لمتابعة جلساته.</p></div>' +
      '<div class="heading-actions"><button class="outline-btn" data-open-search>بحث</button><button class="primary-btn" data-b="bnnew">+ مستفيد جديد</button></div></header>' +
      '<div class="list-toolbar"><input data-bq placeholder="دوّر بالاسم أو رقم التليفون" value="' + esc(b.q) + '"></div>' +
      '<div id="bnlist">' + bnListHtml() + '</div></div>');
  const d = b.d,
    isNew = b.sel === 'new',
    fl = (k, l, ex = '') =>
      `<label>${l}<input data-bd="${k}" value="${esc(d[k])}" ${ex}></label>`;
  if (isNew) {
    app.innerHTML =
      '<div class="wrap">' + sidebarHtml() +
      '<header class="page-heading"><div><p class="overline">لوحة المركز</p><h1>مستفيد جديد</h1></div></header>' +
      '<button class="linkbtn" data-b="bnback">‹ رجوع للقايمة</button>' +
      '<section class="chart-panel"><div class="f">' +
      fl('full_name', 'الاسم الثلاثي') +
      fl('phone', 'رقم التليفون (مثال 01012345678)', 'inputmode="tel" dir="ltr"') +
      fl('age', 'السن', 'type="number" inputmode="numeric" min="1"') +
      '<label>الحالة الاجتماعية<select data-bd="is_married"><option value="" ' +
      (d.is_married === '' ? 'selected' : '') +
      '>مش محدد</option><option value="1" ' +
      (d.is_married === '1' ? 'selected' : '') +
      '>متزوج</option><option value="0" ' +
      (d.is_married === '0' ? 'selected' : '') +
      '>مش متزوج</option></select></label>' +
      fl('guardian_name', 'اسم ولي الأمر (لو أقل من 18)') +
      fl('notes', 'ملاحظات') +
      '<button class="btn main" data-b="bnsave">تسجيل المستفيد</button></div></section></div>';
    return;
  }
  const tab = b.tab || 'sessions';
  const tabs = [
    ['sessions', 'الجلسات'],
    ['details', 'البيانات'],
    ['phones', 'الأرقام والمشيرين'],
    ['violations', 'المخالفات'],
    ['merge', 'دمج سجل'],
  ];
  const phone = b.phones.find((p) => p.is_primary) || b.phones[0];
  let body = '';
  if (tab === 'sessions')
    body =
      beneficiaryHistoryHtml(b) +
      '<div class="acts"><button class="btn main" data-b="bnbook">حجز جديد له</button></div>';
  if (tab === 'details')
    body =
      '<section class="chart-panel"><h2>البيانات</h2><div class="f">' +
      fl('full_name', 'الاسم الثلاثي') +
      fl('age', 'السن', 'type="number" inputmode="numeric" min="1"') +
      '<label>الحالة الاجتماعية<select data-bd="is_married"><option value="" ' +
      (d.is_married === '' ? 'selected' : '') +
      '>مش محدد</option><option value="1" ' +
      (d.is_married === '1' ? 'selected' : '') +
      '>متزوج</option><option value="0" ' +
      (d.is_married === '0' ? 'selected' : '') +
      '>مش متزوج</option></select></label>' +
      fl('guardian_name', 'اسم ولي الأمر (لو أقل من 18)') +
      fl('notes', 'ملاحظات') +
      '<button class="btn main" data-b="bnsave">حفظ البيانات</button></div></section>';
  if (tab === 'phones')
    body =
      '<section class="chart-panel"><h2>أرقام التليفون</h2><div class="hist">' +
      (b.phones.length
        ? b.phones
            .map(
              (p) =>
                '<div dir="ltr" style="text-align:end">' + esc(p.phone) +
                (p.owner === 'guardian' ? ' (ولي أمر)' : '') + (p.is_primary ? ' *' : '') + '</div>',
            )
            .join('')
        : '<div class="meta">مفيش أرقام مسجلة.</div>') +
      '</div><div class="f"><div class="grid2"><label>رقم جديد<input id="bn-ph" inputmode="tel" dir="ltr"></label>' +
      '<label>تابع لـ<select id="bn-ow"><option value="self">المستفيد نفسه</option><option value="guardian">ولي الأمر</option></select></label></div>' +
      '<button class="btn" data-b="addphone">إضافة الرقم</button></div></section>' +
      beneficiaryCounselorHtml();
  if (tab === 'violations')
    body = b.viol.length
      ? '<section class="chart-panel"><h2>المخالفات والحظر</h2>' +
        b.viol
          .map((v) => {
            const live = !v.waived_at && new Date(v.ban_until) > new Date();
            return (
              '<div class="trow"><div><b>' + (v.kind === 'no_show' ? 'لم يحضر' : 'إلغاء متأخر') +
              '</b><div class="meta">' +
              (v.waived_at ? 'اترفعت: ' + esc(v.waive_reason) : live ? 'محظور لحد ' + dShort(v.ban_until) : 'الحظر خلص') +
              '</div></div>' +
              (live ? '<button class="btn small" data-b="waive" data-id="' + v.id + '">رفع الحظر</button>' : '') +
              '</div>'
            );
          })
          .join('') + '</section>'
      : '<p class="meta empty-line">مفيش مخالفات على المستفيد.</p>';
  if (tab === 'merge')
    body =
      '<section class="chart-panel"><h2>دمج سجل مكرر</h2>' +
      '<p class="meta">لو المستفيد ده متسجل مرتين، ابحث عن السجل اللي عايزه يفضل. السجل الحالي هيتقفل، وحجوزاته وأرقامه ومخالفاته بتتنقل للسجل اللي بتختاره.</p>' +
      '<div class="f"><input data-mq placeholder="اسم أو رقم السجل اللي يفضل"><div id="mqres">' +
      (b.mq || [])
        .map(
          (r) =>
            '<button class="trow" data-f="merge" data-id="' + r.id + '"><div><b>' + esc(r.full_name) +
            '</b> <small>' + (r.age ?? '') + '</small><div class="meta">' + esc(r.phones_text) + '</div></div></button>',
        )
        .join('') +
      '</div></div></section>';
  app.innerHTML =
    '<div class="wrap">' + sidebarHtml() +
    '<button class="linkbtn" data-b="bnback">‹ رجوع للقايمة</button>' +
    '<header class="file-head"><div><h1 class="h2">' + esc(b.row.full_name) + '</h1>' +
    '<div class="meta">' +
    (b.row.age ? b.row.age + ' سنة · ' : '') +
    (phone ? '<span dir="ltr">' + esc(phone.phone) + '</span> · ' : '') +
    (b.row.banned_until ? '<span class="badge b-no_show">محظور</span>' : '<span class="badge b-attended">مسجل</span>') +
    '</div></div><div class="heading-actions">' +
    '<button class="primary-btn" data-b="bnbook">حجز جديد</button>' +
    '<details class="rowmenu"><summary aria-label="خيارات">⋯</summary><div class="menu-body">' +
    '<button class="menu-item" data-b="bntab" data-v="merge">دمج سجل مكرر</button>' +
    archiveButton('beneficiaries', b.row.id) +
    '</div></details></div></header>' +
    beneficiarySummaryHtml(b) +
    '<nav class="screen-tabs" aria-label="ملف المستفيد">' +
    tabs
      .map(
        ([k, l]) =>
          '<button class="screen-tab ' + (tab === k ? 'active' : '') + '" data-b="bntab" data-v="' + k + '">' + l + '</button>',
      )
      .join('') +
    '</nav>' +
    body +
    '</div>';
}

const nbNew = (ben) => ({
  ben,
  q: '',
  res: [],
  type: 'individual',
  spec: 'counseling',
  match: null,
  th: null,
  date: addDays(todayCairo(), 1),
  dur: 60,
  slots: null,
});
async function nbMatch() {
  const n = state.nb;
  n.th = null;
  n.slots = null;
  n.match = null;
  if (!n.ben) return render();
  if (n.ben.age == null) {
    n.match = [];
    toast('السن مش مسجل للمستفيد. سجّله الأول من شاشة المستفيدين.', true);
    return render();
  }
  render();
  try {
    n.match = await rpc('core', 'find_matching_therapists', {
      p_age: n.ben.age,
      p_is_married: n.ben.is_married,
      p_session_type: n.type,
      p_specialty: n.spec,
    });
  } catch (e) {
    toast(niceError(e), true);
    n.match = [];
  }
  render();
}
const nbResHtml = () =>
  state.nb.res
    .map(
      (r) =>
        `<button class="trow" data-b="nbben" data-id="${r.id}"><div><b>${esc(r.full_name)}</b> <small>${r.age ?? ''}</small><div class="meta">${esc(r.phones_text)}</div></div></button>`,
    )
    .join('') || (state.nb.q.trim() ? '<div class="meta">مفيش نتيجة.</div>' : '');
function renderNb() {
  const n = state.nb,
    sel = (k, o) =>
      `<select data-nb="${k}">${o.map(([v, l]) => `<option value="${v}" ${n[k] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  let h = `<div class="wrap">${hdr()}${nav()}<button class="linkbtn" data-b="nbcancel">‹ رجوع</button><h2 class="h2">حجز جديد</h2>
  <section class="sec"><h3>1. المستفيد</h3>${
    n.ben
      ? `<div class="meta"><b>${esc(n.ben.full_name)}</b> (${n.ben.age ?? 'السن مش مسجل'} سنة${n.ben.is_married ? '، متزوج' : ''})${n.ben.banned_until ? `<div class="warnx">محظور لحد ${dShort(n.ben.banned_until)}. هيطلب سبب عشان تحجزله.</div>` : ''}</div><button class="btn small" data-b="nbclear">غيّر المستفيد</button>`
      : `<div class="f"><input data-nbq placeholder="اسم أو رقم تليفون" value="${esc(n.q)}"><div id="nbres">${nbResHtml()}</div></div>`
  }</section>`;
  if (n.ben)
    h += `<section class="sec"><h3>2. النوع والمشير</h3><div class="f"><div class="grid2"><label>الجلسة${sel(
      'type',
      [
        ['individual', 'فردي'],
        ['couple', 'زوجي'],
      ],
    )}</label><label>التخصص${sel('spec', [
      ['counseling', 'مشورة'],
      ['nutrition', 'تغذية'],
      ['mental_health', 'الصحة النفسية'],
    ])}</label></div>
    ${n.match == null ? '<div class="meta">بدوّر…</div>' : n.match.length ? `<div class="chips">${n.match.map((m) => `<button class="chip ${n.th && n.th.therapist_id === m.therapist_id ? 'on' : ''}" data-b="nbth" data-id="${m.therapist_id}">${esc(m.full_name)} (${money(m.hourly_price)} للساعة)</button>`).join('')}</div>` : '<div class="meta warnx">مفيش مشير نشط مناسب لسنه وحالته ونوع الجلسة.</div>'}</div></section>`;
  if (n.th)
    h += `<section class="sec"><h3>3. الميعاد مع ${esc(n.th.full_name)}</h3><div class="f"><div class="grid2"><label>التاريخ<input id="nb-date" type="date" value="${n.date}"></label><label>المدة<select id="nb-dur">${durOpts(n.dur)}</select></label></div>
    <button class="btn main" data-b="nbslots">عرض المواعيد المتاحة</button>${n.slots ? (n.slots.length ? `<div class="chips">${n.slots.map((s) => `<button class="chip" data-b="nbpick" data-s="${s.slot_start}">${fmtTime(s.slot_start)}</button>`).join('')}</div>` : '<div class="meta warnx">مفيش مواعيد متاحة في اليوم ده.</div>') : ''}
    <button class="btn small" data-b="nbwait">حطه في قايمة الانتظار عند المشير ده</button></div></section>`;
  document.getElementById('app').innerHTML = h + '</div>';
}
/** إنشاء الحجز وتأكيده مع معالجة حالة الحظر. */
async function nbCreate(iso, reason) {
  const n = state.nb;
  try {
    const id = await rpc('booking', 'create_booking', {
      p_beneficiary: n.ben.id,
      p_therapist: n.th.therapist_id,
      p_session_type: n.type,
      p_starts_at: iso,
      p_duration_minutes: n.dur,
      p_source: 'dashboard',
      p_override_reason: reason || null,
    });
    await rpc('booking', 'confirm_booking', { p_booking: id });
  } catch (e) {
    if (!reason && String(e.message).includes('BENEFICIARY_BANNED')) {
      const r = await askText({
        title: 'المستفيد محظور',
        label: 'لو هتحجزله فعلاً اكتب السبب',
        ok: 'احجز',
      });
      if (r) return nbCreate(iso, r);
    }
    throw e;
  }
  const [y, m, d] = n.date.split('-').map(Number);
  state.period = { year: y, month: m, day: d };
  state.screen.tab = 'sessions';
  state.view = 'today';
  state.nb = null;
  return 'اتحجز واتأكد.';
}

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.bq !== undefined) {
    state.bn.q = el.value;
    clearTimeout(loadBn.t);
    loadBn.t = setTimeout(loadBn, 300);
    return;
  }
  if (el.dataset.bd && state.bn.d) {
    state.bn.d[el.dataset.bd] = el.value;
    return;
  }
  if (el.dataset.nbq !== undefined && state.nb) {
    state.nb.q = el.value;
    clearTimeout(benQuery.t);
    benQuery.t = setTimeout(async () => {
      if (!state.nb) return;
      if (!state.nb.q.trim()) state.nb.res = [];
      else {
        const { data } = await benQuery(state.nb.q).limit(8);
        state.nb.res = data || [];
      }
      const x = document.getElementById('nbres');
      if (x) x.innerHTML = nbResHtml();
    }, 300);
  }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.bd && state.bn.d) {
    state.bn.d[el.dataset.bd] = el.value;
    return;
  }
  const k = el.dataset.nb;
  if (k && state.nb) {
    state.nb[k] = el.value;
    if (k === 'type' || k === 'spec') nbMatch();
  }
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-b]');
  if (!el || state.busy) return;
  const a = el.dataset.b,
    id = el.dataset.id,
    g = (x) => document.getElementById(x),
    n = state.nb,
    bn = state.bn;
  if (a === 'bntab') {
    bn.tab = el.dataset.v;
    return renderKeep();
  }
  if (a === 'bnopen') return openBn(id);
  if (a === 'bnnew') {
    Object.assign(bn, {
      sel: 'new',
      d: { full_name: '', age: '', is_married: '', guardian_name: '', notes: '', phone: '' },
      phones: [],
      viol: [],
      hist: [],
    });
    return render();
  }
  if (a === 'bnback') {
    bn.sel = null;
    return loadBn();
  }
  if (a === 'bnsave') {
    const d = bn.d,
      age = d.age === '' ? null : +d.age,
      married = d.is_married === '' ? null : d.is_married === '1',
      ph = normPhone(d.phone);
    if (!d.full_name.trim()) return toast('اكتب الاسم.', true);
    if (bn.sel === 'new') {
      if (!ph || !/^\d{8,15}$/.test(ph)) return toast('رقم التليفون غلط.', true);
      if (age == null) return toast('اكتب السن.', true);
    }
    return act(async () => {
      if (bn.sel === 'new') {
        const nid = await rpc('core', 'register_beneficiary', {
          p_phone: ph,
          p_full_name: d.full_name.trim(),
          p_age: age,
          p_is_married: married,
          p_guardian_name: d.guardian_name.trim() || null,
        });
        await openBn(nid);
        return 'اتسجل المستفيد.';
      }
      const { error } = await cs()
        .from('beneficiaries')
        .update({
          full_name: d.full_name.trim(),
          age,
          is_married: married,
          guardian_name: d.guardian_name.trim() || null,
          notes: d.notes.trim() || null,
        })
        .eq('id', bn.sel);
      if (error) throw error;
      await openBn(bn.sel);
      return 'اتحفظ.';
    });
  }
  if (a === 'addphone') {
    const ph = normPhone(g('bn-ph').value);
    if (!ph || !/^\d{8,15}$/.test(ph)) return toast('رقم التليفون غلط.', true);
    const ow = g('bn-ow').value;
    return act(async () => {
      await rpc('core', 'link_phone', { p_beneficiary: bn.sel, p_phone: ph, p_owner: ow });
      await openBn(bn.sel);
      return 'اتضاف الرقم.';
    });
  }
  if (a === 'waive') {
    const r = await askText({ title: 'رفع الحظر', label: 'سبب رفع الحظر', ok: 'ارفع الحظر' });
    if (!r) return;
    return act(async () => {
      await rpc('booking', 'waive_violation', { p_violation: id, p_reason: r });
      await openBn(bn.sel);
      return 'اترفع الحظر.';
    });
  }
  if (a === 'bnbook') {
    state.nb = nbNew(bn.row);
    state.view = 'nb';
    return nbMatch();
  }
  if (a === 'nbben') {
    n.ben = n.res.find((x) => x.id === id);
    n.res = [];
    return nbMatch();
  }
  if (a === 'nbclear') {
    n.ben = null;
    n.match = null;
    n.th = null;
    n.slots = null;
    return render();
  }
  if (a === 'nbth') {
    n.th = n.match.find((x) => x.therapist_id === id);
    n.slots = null;
    return render();
  }
  if (a === 'nbslots') {
    n.date = g('nb-date').value;
    n.dur = +g('nb-dur').value;
    return act(async () => {
      n.slots = await rpc('booking', 'available_slots', {
        p_therapist: n.th.therapist_id,
        p_from: n.date,
        p_to: n.date,
        p_duration_minutes: n.dur,
      });
    });
  }
  if (a === 'nbpick') return act(() => nbCreate(el.dataset.s), load);
  if (a === 'nbwait')
    return act(async () => {
      await rpc('booking', 'join_waiting_list', {
        p_beneficiary: n.ben.id,
        p_therapist: n.th.therapist_id,
        p_session_type: n.type,
      });
      return 'اتحط في قايمة الانتظار.';
    });
  if (a === 'nbcancel') {
    state.nb = null;
    state.view = 'today';
    return load();
  }
  if (a === 'apology') {
    const f = g('ap-from').value,
      t2 = g('ap-to').value;
    if (!f || !t2 || t2 <= f) return toast('اختار فترة صح.', true);
    const ok = await askConfirm({
      title: 'اعتذار المشير',
      message: 'هتلغي كل حجوزات المشير في الفترة دي من غير مخالفة على المستفيدين.',
      ok: 'تنفيذ الاعتذار',
      danger: true,
    });
    if (!ok) return;
    const why = g('ap-why').value.trim() || null;
    return act(async () => {
      state.apRes = await rpc('booking', 'therapist_cancel', {
        p_therapist: state.edit,
        p_from: new Date(f).toISOString(),
        p_to: new Date(t2).toISOString(),
        p_reason: why,
      });
      return 'اتلغى ' + state.apRes.length + ' حجز.';
    });
  }
});
