/** التقارير والرسوم وسجل العمليات. */
const reportInitial = periodToday();
state.rep.period = { year: reportInitial.year, month: reportInitial.month, day: 0 };
let reportRequest = 0;
function reportPeriodRange() {
  const { year: y, month: m, day: d } = state.rep.period;
  if (!m) return [y + '-01-01', y + '-12-31'];
  const prefix = y + '-' + padPeriod(m) + '-';
  return d
    ? [prefix + padPeriod(d), prefix + padPeriod(d)]
    : [prefix + '01', prefix + padPeriod(periodDays(y, m))];
}
function reportFiltersHtml() {
  const { year: y, month: m, day: d } = state.rep.period;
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
    '<section class="period-filters report-filters" aria-label="اختر الفترة">' +
    '<label>السنة<input type="number" min="1900" max="9999" step="1" data-report-period="year" value="' +
    y +
    '"></label>' +
    '<label>الشهر<select data-report-period="month"><option value="0" ' +
    (!m ? 'selected' : '') +
    '>كل الشهور</option>' +
    months +
    '</select></label>' +
    '<label>اليوم<select data-report-period="day" ' +
    (!m ? 'disabled' : '') +
    '><option value="0" ' +
    (!d ? 'selected' : '') +
    '>كل الأيام</option>' +
    days +
    '</select></label></section>'
  );
}
document.addEventListener('click', (e) => {
  const th = e.target.closest('[data-rsort]');
  if (!th) return;
  const k = th.dataset.rsort;
  state.rep.sort =
    state.rep.sort === k + '_desc' ? k + '_asc' : state.rep.sort === k + '_asc' ? k + '_desc' : k + '_desc';
  renderKeep();
});
document.addEventListener('change', (e) => {
  const key = e.target.dataset.reportPeriod;
  if (!key) return;
  const p = state.rep.period,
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
  loadRep();
});
/** تحميل ملخص التقرير والرسوم لنفس الفترة. */
async function loadRep() {
  const r = state.rep,
    request = ++reportRequest;
  [r.from, r.to] = reportPeriodRange();
  state.loading = true;
  r.data = null;
  r.share = null;
  r.trends = null;
  try {
    const sharePromise = rpc('finance', 'counselor_share_summary', { p_from: r.from, p_to: r.to })
      .then((data) => ({ data }))
      .catch((error) => ({ error }));
    const trendsPromise = rpc('finance', 'dashboard_trends', { p_from: r.from, p_to: r.to }).catch(
      () => null,
    );
    const [data, share, trends] = await Promise.all([
      rpc('finance', 'report_summary', { p_from: r.from, p_to: r.to }),
      sharePromise,
      trendsPromise,
    ]);
    if (request === reportRequest) {
      r.data = data;
      r.share = share.data || null;
      r.trends = trends;
    }
  } catch (e) {
    if (request === reportRequest) toast(niceError(e), true);
  } finally {
    if (request === reportRequest) {
      state.loading = false;
      if (state.view === 'rep') render();
    }
  }
}

function renderRep() {
  const r = state.rep,
    d = r.data;
  const K = (l, v, c = '') => `<div class="kpi"><span>${l}</span><b class="${c}">${v}</b></div>`,
    srt = {
      sessions_desc: (a, b) => b.sessions - a.sessions,
      sessions_asc: (a, b) => a.sessions - b.sessions,
      paid_desc: (a, b) => b.paid - a.paid,
      paid_asc: (a, b) => a.paid - b.paid,
    };
  let body = state.loading ? '<div class="center">بحسب…</div>' : '';
  if (d && !state.loading) {
    const coll = Number(d.collected_cash) + Number(d.collected_transfer),
      net = coll + Number(d.donations_received) - Number(d.expenses_total);
    body = `<section class="report-section"><div class="report-section-heading"><h2>ملخص الفترة</h2><p class="meta">إيرادات الجلسات والتبرعات بعد خصم المصروفات.</p></div>
      <div class="report-primary">
      ${K('إيرادات الجلسات', money(coll), 'pos')}${K('التبرعات المستلمة', money(d.donations_received))}
      ${K('المصروفات', money(d.expenses_total), 'neg')}${K('صافي الحركة النقدية', money(net), net >= 0 ? 'pos' : 'neg')}</div>
      <details class="report-details"><summary>تفاصيل التحصيل والجلسات</summary><div class="report-secondary">
      ${K('منه كاش', money(d.collected_cash))}${K('منه تحويل', money(d.collected_transfer))}
      ${K('اتخصص من التبرعات للجلسات', money(d.donations_allocated))}${K('متبقي من التبرعات (دلوقتي)', money(d.donations_remaining_now))}
      ${K('المبالغ غير المحصّلة (' + d.unpaid_sessions + ' جلسة)', money(d.unpaid_total), 'neg')}${K('قيمة الجلسات المنفذة', money(d.sessions_value))}
      ${K('عدد الجلسات المنفذة', d.sessions_attended)}${K('عدم الحضور / الإلغاء', d.sessions_no_show + ' / ' + d.sessions_cancelled)}</div></details></section>
      <section class="report-section"><div class="report-section-heading"><h2>الرسوم والتحليلات</h2></div>
      ${reportChartsHtml(d, r.share, r.trends)}</section>${shareReportHtml(r.share, net)}<section class="sec"><h3>أداء المشيرين</h3><label class="f">ترتيب<select data-rs><option value="sessions_desc">الأعلى في عدد الجلسات</option><option value="sessions_asc">الأقل في عدد الجلسات</option><option value="paid_desc">الأعلى في المبالغ المحصّلة</option><option value="paid_asc">الأقل في المبالغ المحصّلة</option></select></label>
      <p class="meta">${d.therapists.length} مشير في الفترة دي.</p>
      <div class="tbl"><table><thead><tr><th>المشير</th><th class="sortable" data-rsort="sessions">جلسات</th><th>قيمتها</th><th class="sortable" data-rsort="paid">دفعه المستفيد</th><th>تمويل تبرعات</th><th>لم يحضر</th></tr></thead><tbody>${
        [...d.therapists]
          .sort(srt[r.sort])
          .map(
            (t) =>
              `<tr><td>${esc(t.therapist)}</td><td>${t.sessions}</td><td>${money(t.due)}</td><td>${money(t.paid)}</td><td>${money(t.funded)}</td><td>${t.no_show}</td></tr>`,
          )
          .join('') || '<tr><td colspan="6">مفيش جلسات في الفترة دي.</td></tr>'
      }</tbody></table></div></section>
      <section class="sec"><h3>المصروفات حسب التصنيف</h3>${d.expenses_by_category.map((c) => `<div class="trow"><b>${esc(c.category)}</b><b class="neg">${money(c.total)}</b></div>`).join('') || '<div class="meta">مفيش مصروفات.</div>'}</section>`;
  }
  document.getElementById('app').innerHTML =
    `<div class="wrap report-page">${hdr()}${nav()}<div class="report-toolbar">${reportFiltersHtml()}${exportButtons('report')}</div>${body}</div>`;
  const sel = document.querySelector('[data-rs]');
  if (sel) sel.value = r.sort;
}

async function loadLog() {
  const l = state.log;
  state.loading = true;
  let q = sb
    .schema('audit')
    .from('v_log')
    .select('*')
    .gte('created_at', new Date(l.from + 'T00:00:00').toISOString())
    .lte('created_at', new Date(l.to + 'T23:59:59').toISOString());
  if (l.tbl !== 'all') q = q.eq('table_name', l.tbl);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(150);
  state.loading = false;
  if (error) toast(niceError(error), true);
  l.rows = data || [];
  render();
}
const fmtV = (v) =>
  v == null
    ? 'فاضي'
    : typeof v === 'object'
      ? JSON.stringify(v)
      : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v))
        ? String(v).slice(0, 8) + '…'
        : String(v).slice(0, 40);
/** يحوّل قيم الحالة والنوع الخام إلى عربي قبل عرضها في السجل. */
const valLabel = (k, v) => {
  if (v == null) return 'فاضي';
  if (k === 'status' && STATUS[v]) return STATUS[v];
  if (k === 'session_type' && TYPE[v]) return TYPE[v];
  if (typeof v === 'boolean') return v ? 'نعم' : 'لا';
  if (k === 'amount' || k === 'amount_due' || k === 'hourly_price') return money(v);
  return fmtV(v);
};
const diffTxt = (r) => {
  const o = r.old_data || {},
    n = r.new_data || {};
  if (r.action === 'INSERT')
    return (
      ['full_name', 'amount', 'status', 'category', 'phone', 'session_type', 'starts_at', 'therapist_id', 'expense_id']
        .filter((k) => n[k] != null)
        .map((k) => (COL[k] || k) + ': ' + valLabel(k, n[k]))
        .slice(0, 4)
        .join('، ') || 'سجل جديد'
    );
  if (r.action === 'DELETE') return 'اتمسح';
  return (
    Object.keys(n)
      .filter(
        (k) =>
          !['updated_at', 'created_at'].includes(k) && JSON.stringify(n[k]) !== JSON.stringify(o[k]),
      )
      .slice(0, 5)
      .map((k) => `${COL[k] || k}: ${valLabel(k, o[k])} ← ${valLabel(k, n[k])}`)
      .join('، ') || 'بدون تغيير في القيم'
  );
};
function renderLog() {
  const l = state.log,
    A = { INSERT: 'إضافة', UPDATE: 'تعديل', DELETE: 'حذف' };
  document.getElementById('app').innerHTML =
    '<div class="wrap">' + sidebarHtml() +
    '<header class="page-heading"><div><p class="overline">لوحة المركز</p><h1>السجل</h1><p class="meta">راجع التغييرات المسجلة في النظام.</p></div></header>' +
    '<div class="f filter-bar"><div class="grid2"><label>من<input type="date" data-lf="from" value="' + l.from + '"></label>' +
    '<label>لحد<input type="date" data-lf="to" value="' + l.to + '"></label></div>' +
    '<label>القسم<select data-lf="tbl"><option value="all">الكل</option>' +
    Object.entries(TBL)
      .map(([k, v]) => '<option value="' + k + '" ' + (l.tbl === k ? 'selected' : '') + '>' + v + '</option>')
      .join('') +
    '</select></label></div>' +
    (state.loading
      ? '<div class="center">بحمّل…</div>'
      : l.rows.length
        ? '<p class="meta">' + l.rows.length + ' سجل' + (l.rows.length === 150 ? ' (أحدث 150، ضيّق الفترة لو عايز أقدم)' : '') + '</p>' +
          '<div class="tbl tbl-sticky"><table><thead><tr><th>الوقت</th><th>المنفّذ</th><th>العملية</th><th>القسم</th><th>التفاصيل</th></tr></thead><tbody>' +
          l.rows
            .map(
              (r) =>
                '<tr><td class="nowrap">' + dShort(r.created_at) + ' · ' + fmtTime(r.created_at) + '</td>' +
                '<td>' + esc(r.admin_name || 'النظام') + '</td>' +
                '<td><span class="badge ' + (r.action === 'DELETE' ? 'b-no_show' : r.action === 'INSERT' ? 'b-attended' : 'b-held') + '">' + (A[r.action] || esc(r.action)) + '</span></td>' +
                '<td>' + (TBL[r.table_name] || esc(r.table_name)) + '</td>' +
                '<td class="wrap-cell">' + esc(diffTxt(r)) + (r.reason ? ' <span class="meta">· السبب: ' + esc(r.reason) + '</span>' : '') + '</td></tr>',
            )
            .join('') +
          '</tbody></table></div>'
        : '<div class="empty">مفيش سجلات في الفترة دي.</div>') +
    '</div>';
}
