/** تفاصيل المشير وتسوية مستحقاته. */
let counselorRequest = 0,
  quickRequest = 0;
state.cDetail = null;
function detailPeriodRange(p) {
  if (!p.month) return [p.year + '-01-01', p.year + '-12-31'];
  const s = p.year + '-' + padPeriod(p.month) + '-';
  return p.day
    ? [s + padPeriod(p.day), s + padPeriod(p.day)]
    : [s + '01', s + padPeriod(periodDays(p.year, p.month))];
}
function detailPeriodHtml(p) {
  const months = Array.from(
    { length: 12 },
    (_, i) =>
      '<option value="' +
      (i + 1) +
      '" ' +
      (p.month === i + 1 ? 'selected' : '') +
      '>' +
      new Intl.DateTimeFormat('ar-EG-u-nu-latn', { month: 'long', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2024, i, 1)),
      ) +
      '</option>',
  ).join('');
  const days = p.month
    ? Array.from(
        { length: periodDays(p.year, p.month) },
        (_, i) =>
          '<option value="' +
          (i + 1) +
          '" ' +
          (p.day === i + 1 ? 'selected' : '') +
          '>' +
          (i + 1) +
          '</option>',
      ).join('')
    : '';
  return (
    '<section class="period-filters detail-filters"><label>السنة<input type="number" min="1900" max="9999" value="' +
    p.year +
    '" data-c-period="year"></label>' +
    '<label>الشهر<select data-c-period="month"><option value="0" ' +
    (!p.month ? 'selected' : '') +
    '>كل الشهور</option>' +
    months +
    '</select></label>' +
    '<label>اليوم<select data-c-period="day" ' +
    (!p.month ? 'disabled' : '') +
    '><option value="0" ' +
    (!p.day ? 'selected' : '') +
    '>كل الأيام</option>' +
    days +
    '</select></label></section>'
  );
}
function openCounselor(id) {
  state.edit = null;
  state.cDetail = {
    id,
    period: { ...periodToday(), day: 0 },
    rows: [],
    count: 0,
    upcoming: [],
    overview: null,
    loading: true,
    mode: null,
  };
  loadCounselorDetail();
}
/** تحميل جلسات المشير ومستحقاته للفترة المحددة. */
async function loadCounselorDetail() {
  const c = state.cDetail;
  if (!c) return;
  const req = ++counselorRequest,
    [from, to] = detailPeriodRange(c.period),
    today = todayCairo();
  c.loading = true;
  c.rows = [];
  c.overview = null;
  try {
    const [sessions, up, overview] = await Promise.all([
      bs()
        .from('v_sessions')
        .select('*', { count: 'exact' })
        .eq('therapist_id', c.id)
        .gte('session_date', from)
        .lte('session_date', to)
        .order('starts_at', { ascending: false })
        .order('booking_id')
        .range(0, 19),
      bs()
        .from('v_sessions')
        .select('*')
        .eq('therapist_id', c.id)
        .in('status', ['held', 'confirmed'])
        .gte('starts_at', new Date().toISOString())
        .order('starts_at')
        .limit(5),
      rpc('finance', 'counselor_settlement_overview', { p_from: from, p_to: to }).catch(() => null),
    ]);
    if (req !== counselorRequest || state.cDetail !== c) return;
    if (sessions.error) throw sessions.error;
    c.rows = sessions.data || [];
    c.count = sessions.count || 0;
    c.upcoming = up.data || [];
    c.overview = overview;
  } catch (e) {
    if (req === counselorRequest) toast(niceError(e), true);
  } finally {
    if (req === counselorRequest && state.cDetail === c) {
      c.loading = false;
      if (state.view === 'th' && !state.edit) render();
    }
  }
}
async function moreCounselor() {
  const c = state.cDetail;
  if (!c || c.more) return;
  c.more = true;
  const req = counselorRequest,
    [from, to] = detailPeriodRange(c.period);
  try {
    const r = await bs()
      .from('v_sessions')
      .select('*', { count: 'exact' })
      .eq('therapist_id', c.id)
      .gte('session_date', from)
      .lte('session_date', to)
      .order('starts_at', { ascending: false })
      .order('booking_id')
      .range(c.rows.length, c.rows.length + 19);
    if (r.error) throw r.error;
    if (req === counselorRequest) {
      c.rows.push(...(r.data || []));
      c.count = r.count ?? c.count;
    }
  } catch (e) {
    toast(niceError(e), true);
  } finally {
    c.more = false;
    if (state.view === 'th' && !state.edit && state.cDetail === c) render();
  }
}
function simpleMetric(label, value) {
  return '<div class="enh-metric"><span>' + label + '</span><b>' + (value ?? '—') + '</b></div>';
}
function sessionRowsHtml(rows) {
  return rows.length
    ? '<div class="tbl"><table><thead><tr><th>التاريخ</th><th>المستفيد</th><th>المشير</th><th>الحالة</th></tr></thead><tbody>' +
        rows
          .map(
            (r) =>
              '<tr><td>' +
              dShort(r.starts_at) +
              ' · ' +
              fmtTime(r.starts_at) +
              '</td><td data-user-content>' +
              esc(r.beneficiary_name) +
              '</td><td data-user-content>' +
              esc(r.therapist_name) +
              '</td><td><span class="badge b-' +
              r.status +
              '">' +
              (STATUS[r.status] || esc(r.status)) +
              '</span></td></tr>',
          )
          .join('') +
        '</tbody></table></div>'
    : '<p class="meta">لا توجد جلسات للفترة.</p>';
}
function counselorDetailHtml() {
  const c = state.cDetail,
    t = state.th.find((x) => x.id === c.id);
  if (!t) return '';
  const o = c.overview?.counselors?.find((x) => x.id === c.id),
    fmt = (v) => (v == null ? '—' : money(v));
  const types = [t.accepts_individual && 'فردي', t.accepts_couple && 'زوجي'].filter(Boolean);
  const avatar =
    '<span class="avatar-frame large">' +
    shellIcon('th') +
    (t.photo_path ? '<img data-avatar-path="' + esc(t.photo_path) + '" alt="" hidden>' : '') +
    '</span>';
  return (
    '<div class="wrap">' +
    nav() +
    '<button class="linkbtn" data-c-back>العودة للمشيرين</button>' +
    '<section class="profile-banner">' +
    avatar +
    '<div class="profile-title"><p class="overline">ملف المشير</p><h1 data-user-content>' +
    esc(t.full_name) +
    '</h1>' +
    '<p>' +
    (SPEC[t.specialty] || '') +
    ' · ' +
    types.join(' و ') +
    ' · ' +
    (t.is_active ? 'نشط' : 'غير نشط') +
    '</p></div>' +
    '<button class="outline-btn" data-c-edit>تعديل البيانات</button>' +
    archiveButton('counselors', t.id) + '</section>' +
    (t.description
      ? '<section class="chart-panel"><h2>وصف المشير</h2><p data-user-content>' +
        esc(t.description) +
        '</p></section>'
      : '') +
    detailPeriodHtml(c.period) +
    (c.loading
      ? '<p class="meta">بحمّل…</p>'
      : '<div class="enh-metrics">' +
        simpleMetric('عدد الجلسات', c.count) +
        simpleMetric('حضروا', o?.attended_period ?? '—') +
        simpleMetric('حالات عدم الحضور', o?.no_show_period ?? '—') +
        simpleMetric('نسبة المشير', t.share_percent == null ? '—' : t.share_percent + '%') +
        simpleMetric('مستحقات الفترة', o && !Number(o.missing) ? fmt(o.earned_period) : '—') +
        simpleMetric('المدفوع خلال الفترة', o ? fmt(o.paid_period) : '—') +
        simpleMetric(
          'الرصيد حتى نهاية الفترة',
          o && !Number(o.missing) && !Number(c.overview?.unlinked_count) ? fmt(o.balance) : '—',
        ) +
        '</div>' +
        settlementNotice(c.overview) +
        '<section class="chart-panel"><div class="section-title"><h2>تسوية المستحقات</h2><div class="heading-actions"><button class="outline-btn" data-c-link>ربط مصروف مسجل</button><button class="primary-btn" data-c-settle>تسجيل صرف</button></div></div>' +
        (c.mode === 'settle' ? settlementFormHtml(t.id) : '') +
        (c.mode === 'link'
          ? '<div id="link-expenses"><p class="meta">بحمّل المصروفات…</p></div>'
          : '') +
        '</section>' +
        (c.upcoming.length
          ? '<section class="chart-panel"><h2>الجلسات القادمة</h2>' + sessionRowsHtml(c.upcoming) + '</section>'
          : '<p class="meta empty-line">مفيش جلسات قادمة.</p>') +
        '<section class="chart-panel"><h2>جلسات الفترة</h2>' +
        sessionRowsHtml(c.rows) +
        (c.rows.length < c.count
          ? '<button class="outline-btn" data-c-more>تحميل المزيد</button>'
          : '') +
        '</section>') +
    '</div>'
  );
}
function settlementNotice(o) {
  if (!o) return '<p class="notice">تعذر تحميل التسويات. شغّل تحديث الحسابات الجديد.</p>';
  return Number(o.unlinked_count)
    ? '<p class="notice">توجد مدفوعات مشيرين مسجلة بلا ربط. اربطها بالمشير الصحيح قبل تسجيل صرف جديد.</p>'
    : '';
}
function settlementFormHtml(id) {
  return (
    '<form data-c-settle-form data-id="' +
    id +
    '" class="enh-form"><label>المبلغ<input name="amount" type="number" min="0.01" step="0.01" required></label>' +
    '<label>طريقة الدفع<select name="method"><option value="cash">كاش</option><option value="transfer">محفظة إلكترونية</option></select></label>' +
    '<label>تاريخ الصرف<input name="date" type="date" max="' +
    todayCairo() +
    '" value="' +
    todayCairo() +
    '" required></label>' +
    '<label>ملاحظات<input name="note"></label><button class="primary-btn" type="submit">حفظ الصرف</button></form>'
  );
}
/** جلب المصروفات السابقة التي لم تُربط بمشير. */
async function loadLinkExpenses() {
  const c = state.cDetail;
  if (!c) return;
  try {
    const all = async (make) => {
      let start = 0,
        rows = [];
      while (true) {
        const r = await make().range(start, start + 199);
        if (r.error) throw r.error;
        const part = r.data || [];
        rows.push(...part);
        start += part.length;
        if (!part.length || start >= (r.count ?? start)) return rows;
      }
    };
    const [expenses, links] = await Promise.all([
      all(() =>
        fs()
          .from('expenses')
          .select('id,amount,spent_on,description', { count: 'exact' })
          .eq('category', 'مدفوعات المشيرين')
          .is('voided_at', null)
          .order('spent_on', { ascending: false })
          .order('id'),
      ),
      all(() =>
        fs()
          .from('counselor_settlements')
          .select('expense_id', { count: 'exact' })
          .order('expense_id'),
      ),
    ]);
    const box = document.getElementById('link-expenses');
    if (!box || state.cDetail !== c) return;
    const linked = new Set(links.map((x) => x.expense_id)),
      rows = expenses.filter((x) => !linked.has(x.id));
    box.innerHTML = rows.length
      ? '<h3>اختر المصروف الخاص بهذا المشير</h3>' +
        rows
          .map(
            (x) =>
              '<div class="trow"><div>' +
              x.spent_on +
              ' · ' +
              money(x.amount) +
              ' <span data-user-content>' +
              esc(x.description || '') +
              '</span></div>' +
              '<button class="outline-btn" data-c-link-id="' +
              x.id +
              '">ربط</button></div>',
          )
          .join('')
      : '<p class="meta">لا توجد مصروفات غير مرتبطة.</p>';
  } catch (e) {
    toast(niceError(e), true);
  }
}
document.addEventListener('change', (e) => {
  const key = e.target.dataset.cPeriod,
    c = state.cDetail;
  if (!key || !c) return;
  const v = Number(e.target.value),
    p = c.period;
  if (key === 'year') {
    if (!Number.isInteger(v) || v < 1900 || v > 9999) {
      e.target.value = p.year;
      return;
    }
    p.year = v;
  }
  if (key === 'month') {
    p.month = v;
    p.day = 0;
  }
  if (key === 'day') p.day = v;
  if (p.month && p.day) p.day = Math.min(p.day, periodDays(p.year, p.month));
  c.mode = null;
  loadCounselorDetail();
});
document.addEventListener('click', async (e) => {
  const c = state.cDetail;
  if (e.target.closest('[data-c-back]')) {
    state.cDetail = null;
    ++counselorRequest;
    return render();
  }
  if (e.target.closest('[data-c-edit]') && c) {
    const t = state.th.find((x) => x.id === c.id);
    if (t) {
      state.edit = t.id;
      state.draft = draftOf(t);
      state.apRes = null;
      render();
    }
    return;
  }
  if (e.target.closest('[data-c-more]')) return moreCounselor();
  if (e.target.closest('[data-c-settle]') && c) {
    c.mode = c.mode === 'settle' ? null : 'settle';
    return render();
  }
  if (e.target.closest('[data-c-link]') && c) {
    c.mode = 'link';
    render();
    return loadLinkExpenses();
  }
  const b = e.target.closest('[data-c-link-id]');
  if (b && c && !state.busy) {
    const okLink = await askConfirm({
      title: 'ربط مصروف',
      message: 'ربط هذا المصروف بالمشير المحدد؟',
      ok: 'ربط',
    });
    if (!okLink) return;
    setBusy(true);
    try {
      await rpc('finance', 'link_counselor_expense', {
        p_therapist: c.id,
        p_expense: b.dataset.cLinkId,
      });
      c.mode = null;
      toast('تم ربط المصروف.');
      await loadCounselorDetail();
    } catch (err) {
      toast(niceError(err), true);
    } finally {
      setBusy(false);
    }
  }
});
document.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-c-settle-form]');
  if (!f) return;
  e.preventDefault();
  if (state.busy) return;
  const data = new FormData(f),
    amount = Number(data.get('amount'));
  if (!(amount > 0)) return;
  setBusy(true);
  const btn = f.querySelector('button[type=submit]');
  if (btn) btn.disabled = true;
  try {
    await rpc('finance', 'record_counselor_settlement', {
      p_therapist: f.dataset.id,
      p_amount: amount,
      p_method: data.get('method'),
      p_spent_on: data.get('date'),
      p_note: data.get('note') || null,
    });
    if (state.cDetail) state.cDetail.mode = null;
    toast('تم تسجيل الصرف.');
    await loadCounselorDetail();
  } catch (err) {
    const m = String(err.message || err);
    toast(
      m.includes('LINK_EXISTING')
        ? 'اربط المدفوعات السابقة أولاً.'
        : m.includes('SETTLEMENT_EXCEEDS')
          ? 'المبلغ أكبر من الرصيد المتاح حتى تاريخ الصرف.'
          : niceError(err),
      true,
    );
  } finally {
    setBusy(false);
    if (btn?.isConnected) btn.disabled = false;
  }
});
