/** الحسابات والحركات المالية وفلاتر الفترة. */
const fs = () => sb.schema('finance');
const upl = async (file, folder) => {
  const path = `${folder}/${Date.now()}.${(file.name.split('.').pop() || 'jpg').toLowerCase()}`;
  const { error } = await sb.storage.from('proofs').upload(path, file, { contentType: file.type });
  if (error) throw error;
  return path;
};
const KIND = {
  payment: 'دفع جلسة',
  donation: 'تبرع',
  expense: 'مصروف',
  transfer: 'تحويل بين الحسابات',
  allocation: 'تخصيص تبرع',
};
const TBL = {
  therapists: 'المشيرين',
  therapist_prices: 'الأسعار',
  beneficiaries: 'المستفيدين',
  beneficiary_phones: 'أرقام المستفيدين',
  locations: 'الأماكن',
  rooms: 'الغرف',
  availability: 'المواعيد',
  bookings: 'الحجوزات',
  violations: 'المخالفات',
  waiting_list: 'الانتظار',
  payments: 'المدفوعات',
  donations: 'التبرعات',
  donation_allocations: 'تخصيص التبرعات',
  expenses: 'المصروفات',
  counselor_settlements: 'تسويات المشيرين',
  accounts: 'الحسابات',
  account_transfers: 'التحويلات',
  admins: 'الأدمن',
};
const COL = {
  therapist_id: 'معرف المشير',
  expense_id: 'معرف المصروف',
  status: 'الحالة',
  amount: 'المبلغ',
  full_name: 'الاسم',
  phone: 'الرقم',
  is_active: 'نشط',
  starts_at: 'الميعاد',
  amount_due: 'المستحق',
  hourly_price: 'سعر الساعة',
  ban_until: 'حظر لحد',
  waived_at: 'اترفع',
  voided_at: 'اتلغى',
  void_reason: 'سبب الإلغاء',
  age: 'السن',
  category: 'التصنيف',
  session_type: 'النوع',
  method: 'الطريقة',
  notes: 'ملاحظات',
  weekday: 'اليوم',
  start_time: 'من',
  end_time: 'إلى',
  cancel_reason: 'سبب الإلغاء',
};
const EXP_CATS = [
  'كهرباء',
  'مدفوعات المشيرين',
  'مياه',
  'إنترنت',
  'إيجار',
  'صيانة',
  'مستلزمات مكتبية',
  'نظافة',
];
const monthStart = (d) => d.slice(0, 8) + '01';

Object.assign(state, {
  fin: {
    tab: 'income',
    from: addDays(todayCairo(), -30),
    to: todayCairo(),
    rows: [],
    don: [],
    accs: [],
    bal: [],
    alloc: null,
  },
  rep: { from: monthStart(todayCairo()), to: todayCairo(), data: null, sort: 'sessions_desc' },
  log: { from: addDays(todayCairo(), -7), to: todayCairo(), tbl: 'all', rows: [] },
});

const financeInitial = periodToday();
state.fin.period = { year: financeInitial.year, month: financeInitial.month, day: 0 };
let financeRequest = 0;
function financePeriodRange() {
  const { year: y, month: m, day: d } = state.fin.period;
  if (!m) return [y + '-01-01', y + '-12-31'];
  const prefix = y + '-' + padPeriod(m) + '-';
  return d
    ? [prefix + padPeriod(d), prefix + padPeriod(d)]
    : [prefix + '01', prefix + padPeriod(periodDays(y, m))];
}
function financeFiltersHtml() {
  const { year: y, month: m, day: d } = state.fin.period;
  const months = Array.from({ length: 12 }, (_, i) => {
    const label = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, i, 1)),
    );
    return (
      '<option value="' +
      (i + 1) +
      '" ' +
      (m === i + 1 ? 'selected' : '') +
      '>' +
      label +
      '</option>'
    );
  }).join('');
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
    '<section class="period-filters finance-filters" aria-label="اختر الفترة">' +
    '<label>السنة<input type="number" min="1900" max="9999" step="1" data-fin-period="year" value="' +
    y +
    '"></label>' +
    '<label>الشهر<select data-fin-period="month"><option value="0" ' +
    (!m ? 'selected' : '') +
    '>كل الشهور</option>' +
    months +
    '</select></label>' +
    '<label>اليوم<select data-fin-period="day" ' +
    (!m ? 'disabled' : '') +
    '><option value="0" ' +
    (!d ? 'selected' : '') +
    '>كل الأيام</option>' +
    days +
    '</select></label></section>'
  );
}
document.addEventListener('change', (e) => {
  const key = e.target.dataset.finPeriod;
  if (!key) return;
  const p = state.fin.period,
    v = Number(e.target.value);
  if (key === 'year') {
    if (!Number.isInteger(v) || v < 1900 || v > 9999) {
      e.target.value = p.year;
      return;
    }
    p.year = v;
    if (p.month && p.day) p.day = Math.min(p.day, periodDays(p.year, p.month));
  }
  if (key === 'month') {
    p.month = v;
    p.day = 0;
  }
  if (key === 'day') p.day = v;
  loadFin();
});
// بداية اليوم بتوقيت القاهرة مع مراعاة التوقيت الصيفي.
const cairoDayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ });
const cairoBoundaryCache = new Map();
/** تحويل بداية يوم القاهرة إلى وقت UTC مع مراعاة التوقيت الصيفي. */
function cairoBoundary(date) {
  if (cairoBoundaryCache.has(date)) return cairoBoundaryCache.get(date);
  const utc = Date.parse(date + 'T00:00:00Z');
  const target = new Date(utc),
    dateNumber = (s) => {
      const [y, m, d] = s.replace(/^\+/, '').split('-').map(Number);
      return y * 10000 + m * 100 + d;
    };
  const targetNumber =
    target.getUTCFullYear() * 10000 + (target.getUTCMonth() + 1) * 100 + target.getUTCDate();
  let lo = utc - 86400000,
    hi = utc + 86400000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (dateNumber(cairoDayFormatter.format(new Date(mid))) < targetNumber) lo = mid;
    else hi = mid;
  }
  const value = new Date(hi).toISOString();
  cairoBoundaryCache.set(date, value);
  return value;
}
function financeMovementQuery(f, start = 0) {
  let q = fs()
    .from('v_movements')
    .select('*', { count: 'exact' })
    .gte('happened_date', f.from)
    .lte('happened_date', f.to);
  if (f.tab === 'income') q = q.eq('kind', 'payment');
  if (f.tab === 'expenses') q = q.eq('kind', 'expense');
  return q
    .order('happened_at', { ascending: false })
    .order('id')
    .range(start, start + 59);
}
function financeDonationQuery(f, start = 0) {
  const next = new Date(Date.parse(f.to + 'T00:00:00Z') + 86400000).toISOString().split('T')[0];
  return fs()
    .from('v_donations')
    .select('*', { count: 'exact' })
    .gte('received_at', cairoBoundary(f.from))
    .lt('received_at', cairoBoundary(next))
    .order('received_at', { ascending: false })
    .order('donation_id')
    .range(start, start + 59);
}
/** تحديث بيانات الحسابات للفترة المختارة. */
async function loadFin() {
  const f = state.fin,
    request = ++financeRequest;
  [f.from, f.to] = financePeriodRange();
  f.summary = null;
  f.share = null;
  f.rows = [];
  f.don = [];
  f.moreBusy = false;
  state.loading = true;
  try {
    const [m, d, a, b, sh, sum, settle] = await Promise.all([
      financeMovementQuery(f),
      financeDonationQuery(f),
      fs().from('accounts').select('id,name,type').eq('is_active', true).order('name'),
      fs().from('v_account_balances').select('*').order('name'),
      fs().rpc('counselor_share_summary', { p_from: f.from, p_to: f.to }),
      fs().rpc('report_summary', { p_from: f.from, p_to: f.to }),
      rpc('finance', 'counselor_settlement_overview', { p_from: f.from, p_to: f.to }).catch(
        () => null,
      ),
    ]);
    if (request !== financeRequest) return;
    for (const x of [m, d, a, b, sum]) if (x.error) toast(niceError(x.error), true);
    Object.assign(f, {
      rows: m.data || [],
      rowCount: m.count || 0,
      don: d.data || [],
      donCount: d.count || 0,
      accs: a.data || [],
      bal: b.data || [],
      share: sh.error ? null : sh.data,
      summary: sum.error ? null : sum.data,
      settlements: settle,
    });
  } catch (e) {
    if (request === financeRequest) toast(niceError(e), true);
  } finally {
    if (request === financeRequest) {
      state.loading = false;
      if (state.view === 'fin' && !['newdon', 'newexp', 'tr'].includes(f.tab)) render();
    }
  }
}
async function financeMore(kind) {
  const f = state.fin,
    request = financeRequest;
  if (f.moreBusy) return;
  f.moreBusy = true;
  render();
  try {
    const r = await (kind === 'don'
      ? financeDonationQuery(f, f.don.length)
      : financeMovementQuery(f, f.rows.length));
    if (request !== financeRequest) return;
    if (r.error) throw r.error;
    if (kind === 'don') {
      f.don.push(...(r.data || []));
      f.donCount = r.count ?? f.donCount;
    } else {
      f.rows.push(...(r.data || []));
      f.rowCount = r.count ?? f.rowCount;
    }
  } catch (e) {
    if (request === financeRequest) toast(niceError(e), true);
  } finally {
    if (request === financeRequest) {
      f.moreBusy = false;
      if (state.view === 'fin' && !['newdon', 'newexp', 'tr'].includes(f.tab)) render();
    }
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-fin-more]');
  if (b) financeMore(b.dataset.finMore);
});
/** عرض الصافي مع احتساب مستحقات المشيرين مرة واحدة. */
function financeOverviewHtml(f) {
  const d = f.summary,
    s = f.share;
  const revenue = d ? Number(d.collected_cash) + Number(d.collected_transfer) : null;
  const net =
    d && s && !Number(s.missing_attended)
      ? revenue +
        Number(d.donations_received) -
        Number(d.expenses_total) +
        Number(s.payout_expenses) -
        Number(s.accrued_share)
      : null;
  const card = (label, value, cls = '') =>
    '<div class="finance-metric ' +
    cls +
    '"><span>' +
    label +
    '</span><b>' +
    (value == null ? '—' : money(value)) +
    '</b></div>';
  return (
    '<section class="finance-overview"><div class="section-title"><h2>ملخص الفترة</h2></div><div class="finance-metrics">' +
    card('إيرادات الجلسات', revenue, 'income') +
    card('المصروفات', d?.expenses_total, 'expense') +
    card('التبرعات المستلمة', d?.donations_received, 'donation') +
    card('الصافي بعد مستحقات المشيرين', net, 'net') +
    '</div>' +
    (s && Number(s.missing_attended)
      ? '<p class="notice">توجد جلسات سابقة بلا نسبة محفوظة. حدّد نسبة كل مشير ثم طبّقها على جلساته السابقة.</p>'
      : '') +
    '<p class="meta">الصافي بعد المستحقات = صافي الحركة النقدية + مدفوعات المشيرين المسجلة كمصروف − مستحقات الفترة.</p></section>'
  );
}
function financeFormsHtml(f) {
  const opts = f.accs
    .map((a) => '<option value="' + a.id + '">' + esc(accountLabel(a)) + '</option>')
    .join('');
  let body = '';
  if (f.tab === 'newdon')
    body = `<section class="sec"><h3>تبرع جديد</h3><div class="f"><label>المبلغ<input id="dn-amt" type="number" inputmode="decimal" min="1" step="any"></label><label>اسم المتبرع (اختياري)<input id="dn-name"></label>${radios('dm')}
    <label id="dn-proof" hidden>سكرين شوت التحويل<input id="dn-file" type="file" accept="image/*"></label><label>ملاحظة<input id="dn-note"></label><button class="btn main" data-f="dnsave">حفظ التبرع</button></div></section>`;
  if (f.tab === 'newexp')
    body = `<section class="sec"><h3>مصروف جديد</h3><div class="f"><div class="grid2"><label>التصنيف<select id="ex-cat">${EXP_CATS.map((c) => `<option>${c}</option>`).join('')}<option value="__other">أخرى</option></select></label><label>لو أخرى اكتبه<input id="ex-cat2"></label></div>
    <div class="grid2"><label>المبلغ<input id="ex-amt" type="number" inputmode="decimal" min="1" step="any"></label><label>التاريخ<input id="ex-date2" type="date" value="${todayCairo()}"></label></div>${radios('em')}
    <label>صورة الفاتورة (اختياري)<input id="ex-file" type="file" accept="image/*"></label><label>وصف<input id="ex-desc"></label><button class="btn main" data-f="exsave">حفظ المصروف</button></div></section>`;
  if (f.tab === 'tr')
    body = `<section class="sec"><h3>تحويل بين الحسابات</h3><div class="f"><div class="grid2"><label>من<select id="tr-from">${opts}</select></label><label>إلى<select id="tr-to">${opts}</select></label></div>
    <label>المبلغ<input id="tr-amt" type="number" inputmode="decimal" min="1" step="any"></label><label>ملاحظة<input id="tr-note"></label><button class="btn main" data-f="trsave">تنفيذ التحويل</button></div></section>`;

  return body;
}
function financeViewHtml(f) {
  if (state.loading) return '<section class="finance-panel"><p class="meta">بحمّل…</p></section>';
  let body = '';
  if (f.tab === 'income' || f.tab === 'expenses' || f.tab === 'mov') {
    const kind = f.tab === 'income' ? 'payment' : f.tab === 'expenses' ? 'expense' : null;
    const title = f.tab === 'income' ? 'الإيرادات' : f.tab === 'expenses' ? 'المصروفات' : 'الحركات';
    body =
      '<section class="finance-panel"><div class="section-title"><h2>' +
      title +
      '</h2>' +
      (f.tab === 'expenses'
        ? '<button class="primary-btn" data-f="ftab" data-v="newexp">إضافة مصروف</button>'
        : '') +
      (f.tab === 'mov'
        ? '<button class="outline-btn" data-f="ftab" data-v="tr">تحويل بين الحسابات</button>'
        : '') +
      '</div><div class="finance-list">' +
      movHtml(kind) +
      '</div>' +
      (!state.loading && f.rows.length < f.rowCount
        ? '<button class="outline-btn" data-fin-more="mov" ' +
          (f.moreBusy ? 'disabled' : '') +
          '>تحميل المزيد</button>'
        : '') +
      '</section>';
  }
  if (f.tab === 'don')
    body =
      '<section class="finance-panel"><div class="section-title"><h2>التبرعات</h2><button class="primary-btn" data-f="ftab" data-v="newdon">إضافة تبرع</button></div>' +
      '<div class="finance-list">' +
      (state.loading ? '<p class="meta">بحمّل…</p>' : donHtml()) +
      '</div>' +
      (!state.loading && f.don.length < f.donCount
        ? '<button class="outline-btn" data-fin-more="don" ' +
          (f.moreBusy ? 'disabled' : '') +
          '>تحميل المزيد</button>'
        : '') +
      '</section>';
  if (f.tab === 'shares')
    body =
      '<section class="finance-panel"><div class="section-title"><h2>مستحقات المشيرين</h2><span class="meta">اختار المشير من جدول التسويات لتسجيل الصرف.</span></div>' +
      (f.share
        ? '<div class="kpis">' +
          shareKpi(
            'نصيب المشيرين المستحق',
            Number(f.share.missing_attended) ? '—' : money(f.share.accrued_share),
          ) +
          shareKpi(
            'نصيب المركز من الجلسات المنفذة',
            Number(f.share.missing_attended) ? '—' : money(f.share.accrued_center),
          ) +
          '</div>' +
          (Number(f.share.missing_attended)
            ? '<p class="notice">توجد جلسات سابقة بلا نسبة محفوظة. حدّد نسبة كل مشير ثم طبّقها على جلساته السابقة.</p>'
            : '') +
          '<div class="tbl"><table><tr><th>المشير</th><th>عدد الجلسات</th><th>نصيب المشير</th></tr>' +
          (f.share.counselors || [])
            .filter((x) => Number(x.attended))
            .map(
              (x) =>
                '<tr><td data-user-content>' +
                esc(x.therapist_name) +
                '</td><td>' +
                x.attended +
                '</td><td>' +
                (Number(x.missing) ? '—' : money(x.share)) +
                '</td></tr>',
            )
            .join('') +
          '</table></div>'
        : '<p class="meta">تعذر تحميل مستحقات المشيرين. شغّل تحديث النسب.</p>') +
      '</section>';
  if (f.tab === 'accounts')
    body =
      '<section class="finance-panel"><div class="section-title"><h2>أرصدة الحسابات الحالية</h2>' +
      '<button class="outline-btn" data-f="ftab" data-v="tr">تحويل بين الحسابات</button></div>' +
      '<div class="finance-metrics">' +
      f.bal
        .map(
          (a) =>
            '<div class="finance-metric"><span>' +
            esc(accountLabel(a)) +
            '</span><b>' +
            money(a.balance) +
            '</b></div>',
        )
        .join('') +
      '</div></section>';
  if (f.tab === 'shares')
    body +=
      '<section class="finance-panel"><h2>تسويات المشيرين</h2>' +
      settlementTableHtml(f.settlements) +
      '</section>';
  return body;
}
function renderFin() {
  const f = state.fin,
    forms = ['newdon', 'newexp', 'tr'].includes(f.tab);
  const tabs = [
    ['income', 'الإيرادات'],
    ['expenses', 'المصروفات'],
    ['don', 'التبرعات'],
    ['shares', 'مستحقات المشيرين'],
    ['accounts', 'الحسابات'],
    ['mov', 'الحركات'],
  ];
  const active =
    f.tab === 'newdon'
      ? 'don'
      : f.tab === 'newexp'
        ? 'expenses'
        : f.tab === 'tr'
          ? 'accounts'
          : f.tab;
  const body = forms
    ? '<section class="finance-panel"><button class="outline-btn" data-f="ftab" data-v="' +
      active +
      '">رجوع</button>' +
      financeFormsHtml(f) +
      '</section>'
    : financeViewHtml(f);
  document.getElementById('app').innerHTML =
    '<div class="wrap">' +
    hdr() +
    nav() +
    (!forms ? financeFiltersHtml() + exportButtons('finance') + financeOverviewHtml(f) : '') +
    '<nav class="finance-tabs" aria-label="إدارة الحسابات">' +
    tabs
      .map(
        ([k, l]) =>
          '<button class="finance-tab ' +
          (active === k ? 'active' : '') +
          '" data-f="ftab" data-v="' +
          k +
          '">' +
          l +
          '</button>',
      )
      .join('') +
    '</nav>' +
    body +
    '</div>';
}

const movHtml = (kindOverride = null) => {
  const f = state.fin;
  if (state.loading) return '<div class="center">بحمّل…</div>';
  const r = kindOverride ? f.rows.filter((x) => x.kind === kindOverride) : f.rows;
  return r.length
    ? r
        .map(
          (
            x,
          ) => `<div class="trow" style="${x.voided_at ? 'opacity:.55' : ''}"><div><b style="${x.voided_at ? 'text-decoration:line-through' : ''}">${esc(x.label)}</b>
    <div class="meta">${KIND[x.kind]}، ${dShort(x.happened_at)} ${fmtTime(x.happened_at)}${x.account_name ? '، ' + esc(accountLabel(x.account_name)) : ''}، ${esc(x.by_name)}${x.voided_at ? '، اتلغى: ' + esc(x.void_reason) : ''}</div>
    ${x.proof ? `<button class="linkbtn" data-f="proof" data-p="${esc(x.proof)}">عرض الإثبات</button>` : ''}</div>
    <div class="mov-amount"><b class="${x.direction > 0 ? 'pos' : x.direction < 0 ? 'neg' : ''}">${x.direction > 0 ? '+' : x.direction < 0 ? '-' : ''}${money(x.amount)}</b>${x.voided_at ? '' : `<details class="rowmenu"><summary aria-label="خيارات">⋯</summary><div class="menu-body"><button class="menu-item danger" data-f="void" data-k="${x.kind}" data-id="${x.id}">إلغاء الحركة</button></div></details>`}</div></div>`,
        )
        .join('')
    : '<div class="empty">مفيش حركات في الفترة دي.</div>';
};
function donHtml() {
  const f = state.fin;
  return f.don.length
    ? f.don
        .map((d) => {
          const al = f.alloc && f.alloc.don === d.donation_id ? f.alloc : null;
          return `<div class="trow" style="display:block"><div style="display:flex;justify-content:space-between;gap:10px"><div><b>${esc(d.donor_name || 'متبرع')}</b><div class="meta">${dShort(d.received_at)}، المبلغ ${money(d.amount)}، اتخصص ${money(d.allocated)}</div></div><div style="text-align:end"><b class="pos">${money(d.remaining)}</b><div class="meta">متبقي</div></div></div>
    ${Number(d.remaining) > 0 ? `<div class="acts"><button class="btn" data-f="alloc" data-id="${d.donation_id}" data-rem="${d.remaining}">تخصيص لجلسة</button></div>` : ''}
    ${
      al
        ? `<div class="pay"><label>المبلغ (لحد ${money(al.rem)})<input id="al-amt" type="number" inputmode="decimal" min="1" step="any" value="${al.rem}"></label>
      ${al.rows ? (al.rows.length ? `<div class="chips">${al.rows.map((r) => `<button class="chip" data-f="allocpick" data-bk="${r.booking_id}">${esc(r.beneficiary_name)}، ${dShort(r.starts_at)}، متبقي ${money(r.remaining)}</button>`).join('')}</div>` : '<div class="meta">مفيش جلسات عليها متبقي.</div>') : '<div class="meta">بحمّل الجلسات…</div>'}
      <button class="btn small" data-f="allocclose">قفل</button></div>`
        : ''
    }</div>`;
        })
        .join('')
    : '<div class="empty">مفيش تبرعات لسه.</div>';
}
const radios = (name, a, b) =>
  `<div class="seg"><label><input type="radio" name="${name}" value="cash" checked>كاش</label><label><input type="radio" name="${name}" value="transfer">محفظة إلكترونية</label></div>`;
