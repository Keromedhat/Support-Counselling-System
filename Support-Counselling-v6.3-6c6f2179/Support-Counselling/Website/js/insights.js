/** ملخص المستفيد والبحث والتصدير وبدء التطبيق. */
function beneficiarySummaryHtml(b) {
  const s = b.summary;
  if (!s) return '<p class="notice">تعذر تحميل ملخص الحساب. شغّل تحديث الحسابات الجديد.</p>';
  const m = (v) => money(v);
  return (
    '<section class="chart-panel"><h2>ملخص المستفيد</h2><div class="enh-metrics">' +
    simpleMetric('حضروا', s.attended) +
    simpleMetric('حالات عدم الحضور', s.no_show) +
    simpleMetric('الجلسات القادمة', s.upcoming) +
    simpleMetric('مدفوعات المستفيد', m(s.paid)) +
    simpleMetric('تمويل التبرعات', m(s.funded)) +
    simpleMetric('المتبقي للجلسات المسعّرة', m(s.remaining)) +
    '</div>' +
    (Number(s.unpriced) ? '<p class="notice">بعض الجلسات لم يُحفظ سعرها بعد.</p>' : '') +
    '</section>'
  );
}
function beneficiaryHistoryHtml(b) {
  return (
    '<section class="chart-panel"><h2>سجل الجلسات والمدفوعات</h2>' +
    (b.hist.length
      ? '<div class="tbl"><table><thead><tr><th>التاريخ</th><th>المشير</th><th>الحالة</th><th>مدفوع</th><th>متبقي</th></tr></thead><tbody>' +
        b.hist
          .map(
            (r) =>
              '<tr><td>' +
              dShort(r.starts_at) +
              '</td><td data-user-content>' +
              esc(r.therapist_name) +
              '</td><td>' +
              (STATUS[r.status] || esc(r.status)) +
              '</td>' +
              '<td>' +
              money(r.paid) +
              '</td><td>' +
              (r.remaining == null ? '—' : money(r.remaining)) +
              '</td></tr>',
          )
          .join('') +
        '</tbody></table></div>'
      : '<p class="meta">لسه مفيش جلسات.</p>') +
    (b.hist.length < b.histCount
      ? '<button class="outline-btn" data-ben-more>تحميل المزيد</button>'
      : '') +
    '</section>'
  );
}
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-ben-more]')) return;
  const b = state.bn,
    id = b.sel;
  if (!id || b.more) return;
  b.more = true;
  try {
    const r = await bs()
      .from('v_sessions')
      .select('*', { count: 'exact' })
      .eq('beneficiary_id', id)
      .order('starts_at', { ascending: false })
      .order('booking_id')
      .range(b.hist.length, b.hist.length + 19);
    if (r.error) throw r.error;
    if (b.sel === id) {
      b.hist.push(...(r.data || []));
      b.histCount = r.count ?? b.histCount;
    }
  } catch (err) {
    toast(niceError(err), true);
  } finally {
    b.more = false;
    if (state.view === 'ben' && b.sel === id) render();
  }
});

/** مقارنة الشهر الحالي بالفترة المناظرة من الشهر السابق. */
async function homeExtras() {
  const t = todayCairo(),
    [y, m, d] = t.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1)),
    py = prev.getUTCFullYear(),
    pm = prev.getUTCMonth() + 1;
  const prevFrom = py + '-' + padPeriod(pm) + '-01',
    prevTo = py + '-' + padPeriod(pm) + '-' + padPeriod(Math.min(d, periodDays(py, pm)));
  const curFrom = y + '-' + padPeriod(m) + '-01';
  const [cur, prior, up, settle] = await Promise.all([
    rpc('finance', 'dashboard_trends', { p_from: curFrom, p_to: t }).catch(() => null),
    rpc('finance', 'dashboard_trends', { p_from: prevFrom, p_to: prevTo }).catch(() => null),
    bs()
      .from('v_sessions')
      .select('*')
      .in('status', ['held', 'confirmed'])
      .gte('starts_at', new Date().toISOString())
      .order('starts_at')
      .limit(6),
    rpc('finance', 'counselor_settlement_overview', { p_from: t, p_to: t }).catch(() => null),
  ]);
  return { cur, prior, up: up.data || [], settle };
}
function homeExtrasHtml(x) {
  if (!x) return '';
  const total = (arr, k) =>
    Array.isArray(arr) ? arr.reduce((a, r) => a + Number(r[k] || 0), 0) : null;
  const comps = moneySeries
    .map((s) => {
      const a = total(x.cur, s.key),
        b = total(x.prior, s.key),
        diff = a == null || b == null ? null : a - b;
      return (
        '<div class="enh-metric"><span>' +
        s.label +
        '</span><b>' +
        (a == null ? '—' : money(a)) +
        '</b><small>' +
        (diff == null ? '—' : (diff > 0 ? '+' : '') + money(diff)) +
        ' · مقارنة بالفترة السابقة</small></div>'
      );
    })
    .join('');
  const pending =
    x.settle?.counselors?.filter((c) => !Number(c.missing) && Number(c.balance) > 0) || [];
  return (
    '<section class="chart-panel"><h2>مقارنة الشهر الحالي</h2><p class="meta">من أول الشهر حتى اليوم مقارنة بنفس عدد الأيام من الشهر السابق.</p>' +
    '<div class="enh-metrics">' +
    comps +
    '</div></section>' +
    '<section class="chart-panel"><h2>الجلسات القادمة</h2>' +
    sessionRowsHtml(x.up) +
    '</section>' +
    '<section class="chart-panel"><div class="section-title"><h2>تنبيهات المستحقات</h2><button class="outline-btn" data-shell="fin">الحسابات</button></div>' +
    (!x.settle
      ? '<p class="meta">ملخص التسويات غير متاح.</p>'
      : Number(x.settle.unlinked_count)
        ? settlementNotice(x.settle)
        : pending.length
          ? pending
              .map(
                (c) =>
                  '<div class="trow"><b data-user-content>' +
                  esc(c.full_name) +
                  '</b><span>' +
                  money(c.balance) +
                  '</span>' +
                  '<button class="outline-btn" data-c-goto="' +
                  c.id +
                  '">عرض التفاصيل</button></div>',
              )
              .join('')
          : '<p class="meta">لا توجد أرصدة مستحقة مسجلة.</p>') +
    '</section>'
  );
}
document.addEventListener('click', async (e) => {
  const c = e.target.closest('[data-c-goto]'),
    b = e.target.closest('[data-ben-goto]'),
    s = e.target.closest('[data-session-goto]');
  if (c || b || s) {
    const dlg = document.querySelector('#search-dialog');
    if (dlg) dlg.close();
  }
  if (c) {
    state.view = 'th';
    state.edit = null;
    await loadTh();
    return openCounselor(c.dataset.cGoto);
  }
  if (b) {
    state.view = 'ben';
    state.bn.sel = null;
    return openBn(b.dataset.benGoto);
  }
  if (s) {
    const [year, month, day] = s.dataset.sessionGoto.split('-').map(Number);
    state.view = 'today';
    state.period = { year, month, day };
    return load();
  }
});
function settlementTableHtml(o) {
  if (!o) return '<p class="notice">تعذر تحميل التسويات. شغّل تحديث الحسابات الجديد.</p>';
  const rows = (o.counselors || []).filter(
    (x) => Number(x.earned) || Number(x.paid) || Number(x.missing),
  );
  return (
    settlementNotice(o) +
    '<div class="tbl"><table><thead><tr><th>المشير</th><th>مستحقات الفترة</th><th>المدفوع في الفترة</th><th>الرصيد حتى نهاية الفترة</th><th></th></tr></thead><tbody>' +
    (rows.length
      ? rows
          .map(
            (c) =>
              '<tr><td data-user-content>' +
              esc(c.full_name) +
              '</td><td>' +
              (Number(c.missing) ? '—' : money(c.earned_period)) +
              '</td>' +
              '<td>' +
              money(c.paid_period) +
              '</td><td>' +
              (Number(c.missing) || Number(o.unlinked_count) ? '—' : money(c.balance)) +
              '</td>' +
              '<td><button class="outline-btn" data-c-goto="' +
              c.id +
              '">عرض التفاصيل</button></td></tr>',
          )
          .join('')
      : '<tr><td colspan="5">لا توجد مستحقات مسجلة.</td></tr>') +
    '</tbody></table></div>'
  );
}
/** تهيئة خلايا CSV ومنع تفسير النصوص كصيغ عند فتحها في Excel. */
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[\s]*[=+@-]/.test(s) && typeof v !== 'number') s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
function downloadCsv(name, rows) {
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** يطبع جدول التقرير بترويسة المركز والإجماليات بدل جدول عريان. */
function printRows(title, rows, win, withTotals = true) {
  if (!win) return toast('اسمح بفتح نافذة الطباعة.', true);
  const logo = location.origin + location.pathname.replace(/[^/]*$/, '') + 'assets/support-logo.png';
  const body = rows.slice(1);
  const head = rows[0] || [];
  const lastIsNumber = withTotals && body.length && body.every((r) => {
    const v = String(r[r.length - 1] ?? '').replace(/[^\d.-]/g, '');
    return v !== '' && Number.isFinite(Number(v));
  });
  const totals = lastIsNumber
    ? body.reduce((sum, r) => sum + Number(String(r[r.length - 1]).replace(/[^\d.-]/g, '') || 0), 0)
    : null;
  const cell = (v, tag) => '<' + tag + '>' + esc(String(v ?? '')) + '</' + tag + '>';
  win.document.open();
  win.document.write(
    '<!doctype html><html lang="' + (uiLang === 'en' ? 'en' : 'ar') + '" dir="' +
      (uiLang === 'en' ? 'ltr' : 'rtl') +
      '"><head><meta charset="utf-8"><title>' +
      esc(uiTranslate(title)) +
      '</title><style>' +
      '@page{margin:14mm}' +
      'body{font:13px "IBM Plex Sans Arabic",Arial,sans-serif;color:#183653;margin:0}' +
      'header{display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:2px solid #153e70;padding-bottom:10px;margin-bottom:14px}' +
      'header img{height:44px}' +
      'h1{font-size:20px;margin:0;color:#153e70}' +
      '.meta{color:#5b6b7c;font-size:12px;margin-top:2px}' +
      'table{border-collapse:collapse;width:100%;margin-top:12px}' +
      'th,td{border-bottom:1px solid #dce2ea;padding:7px 8px;text-align:start}' +
      'th{background:#eef2f8;font-size:12px;color:#31465d}' +
      'tbody tr:nth-child(even){background:#fafbfd}' +
      'tfoot td{font-weight:700;border-top:2px solid #153e70}' +
      'footer{margin-top:18px;font-size:11px;color:#5b6b7c;display:flex;justify-content:space-between}' +
      '</style></head><body><header><div><h1>' +
      esc(uiTranslate(title)) +
      '</h1><div class="meta">' +
      esc(uiTranslate('خدمة المساندة')) + ' · ' + esc(todayCairo()) +
      '</div></div><img src="' + logo + '" alt=""></header><table><thead><tr>' +
      head.map((h) => cell(uiTranslate(h), 'th')).join('') +
      '</tr></thead><tbody>' +
      body.map((r) => '<tr>' + r.map((v) => cell(v, 'td')).join('') + '</tr>').join('') +
      '</tbody>' +
      (totals == null
        ? ''
        : '<tfoot><tr>' + cell(uiTranslate('الإجمالي'), 'td') +
          head.slice(1, -1).map(() => cell('', 'td')).join('') +
          cell(nf(totals) + ' ج.م', 'td') + '</tr></tfoot>') +
      '</table><footer><span>' + esc(uiTranslate('عدد الصفوف')) + ': ' + body.length +
      '</span><span>' + esc(uiTranslate('طُبع من لوحة المركز')) + '</span></footer></body></html>',
  );
  win.document.close();
  const startPrint = () => {
    try {
      win.focus();
      win.print();
    } catch (_) {}
  };
  if (win.document.readyState === 'complete') setTimeout(startPrint, 120);
  else win.onload = () => setTimeout(startPrint, 120);
}

async function exportFinance(mode, area) {
  const win = mode === 'pdf' ? window.open('', '_blank') : null;
  if (mode === 'pdf' && !win) return toast('اسمح بفتح نافذة الطباعة.', true);
  try {
    let rows, title;
    if (area === 'report') {
      const r = state.rep,
        d = r.data;
      if (!d) throw new Error('لا توجد بيانات للفترة.');
      title = 'التقارير ' + r.from + ' - ' + r.to;
      rows = [
        [uiTranslate('البند'), uiTranslate('القيمة')],
        [uiTranslate('إيرادات الجلسات'), Number(d.collected_cash) + Number(d.collected_transfer)],
        [uiTranslate('التبرعات المستلمة'), Number(d.donations_received)],
        [uiTranslate('المصروفات'), Number(d.expenses_total)],
        [
          uiTranslate('صافي الحركة النقدية'),
          Number(d.collected_cash) +
            Number(d.collected_transfer) +
            Number(d.donations_received) -
            Number(d.expenses_total),
        ],
        [uiTranslate('عدد الجلسات المنفذة'), Number(d.sessions_attended)],
        [uiTranslate('حالات عدم الحضور'), Number(d.sessions_no_show)],
        ...(d.expenses_by_category || []).map((c) => [c.category, Number(c.total)]),
        ...(d.therapists || []).map((t) => [
          t.therapist + ' · ' + uiTranslate('عدد الجلسات'),
          Number(t.sessions),
        ]),
      ];
      if (r.share && !Number(r.share.missing_attended)) {
        const cash =
          Number(d.collected_cash) +
          Number(d.collected_transfer) +
          Number(d.donations_received) -
          Number(d.expenses_total);
        rows.push(
          [uiTranslate('مستحقات المشيرين'), Number(r.share.accrued_share || 0)],
          [
            uiTranslate('الصافي بعد مستحقات المشيرين'),
            cash + Number(r.share.payout_expenses || 0) - Number(r.share.accrued_share || 0),
          ],
        );
      }
    } else {
      const f = state.fin;
      title = 'الحسابات ' + f.from + ' - ' + f.to;
      rows = [
        [uiTranslate('التاريخ'), uiTranslate('البيان'), uiTranslate('النوع'), uiTranslate('المبلغ')],
      ];
      for (const kind of ['mov', 'don']) {
        let start = 0;
        while (true) {
          const q =
            kind === 'mov'
              ? financeMovementQuery({ ...f, tab: 'mov' }, start)
              : financeDonationQuery(f, start);
          const r = await q;
          if (r.error) throw r.error;
          const data = r.data || [];
          for (const x of data) {
            if (kind === 'mov' && x.kind === 'donation') continue;
            rows.push(
              kind === 'mov'
                ? [
                    x.happened_date,
                    x.label,
                    uiTranslate(KIND[x.kind] || x.kind),
                    Number(x.amount) * (Number(x.direction) || 0),
                  ]
                : [
                    x.received_at,
                    x.donor_name || uiTranslate('متبرع'),
                    uiTranslate('تبرع'),
                    Number(x.amount),
                  ],
            );
          }
          start += data.length;
          if (!data.length || start >= (r.count ?? start)) break;
        }
      }
    }
    if (mode === 'pdf') printRows(title, rows, win, area !== 'report');
    else downloadCsv(title, rows);
  } catch (err) {
    if (win) win.close();
    toast(niceError(err), true);
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-export]');
  if (b) exportFinance(b.dataset.export, b.dataset.area);
});
function exportButtons(area) {
  return (
    '<div class="export-actions"><button class="outline-btn" data-export="csv" data-area="' +
    area +
    '">تصدير Excel (CSV)</button>' +
    '<button class="outline-btn" data-export="pdf" data-area="' +
    area +
    '">طباعة / PDF</button></div>'
  );
}

try {
  const hidden = localStorage.getItem('center-sidebar-hidden');
  if (
    hidden === 'true' ||
    (hidden === null && localStorage.getItem('center-sidebar-compact') === 'true')
  )
    document.body.classList.add('sidebar-hidden');
} catch (_) {}
init();
