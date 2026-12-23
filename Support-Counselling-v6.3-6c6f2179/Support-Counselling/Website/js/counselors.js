/** ملفات المشيرين والأسعار والمواعيد. */
const nav = () => sidebarHtml();
const hdrPrevious = () =>
  `<header class="top"><div><p class="overline">لوحة المركز</p><h1>${{ today: 'الجلسات', nb: 'حجز جديد', ben: 'المستفيدين', th: 'المشيرين', fin: 'الحسابات', rep: 'التقارير', log: 'السجل' }[state.view] || 'لوحة المركز'}</h1><div class="who">${esc(state.admin.full_name)}</div></div><button class="linkbtn" data-a="logout">خروج</button></header>`;
const hdrCurrent = () =>
  `<header class="top page-title"><div><p class="overline">لوحة المركز</p><h1>${{ today: 'الجلسات', nb: 'حجز جديد', ben: 'المستفيدين', th: 'المشيرين', fin: 'الحسابات', rep: 'التقارير', log: 'السجل' }[state.view] || 'لوحة المركز'}</h1><p class="meta">${{
    today: 'تابع الجلسات وسجّل الحضور حسب الفترة.',
    nb: 'اختيار المستفيد والمشير والموعد.',
    ben: 'ابحث عن المستفيد وافتح ملفه لمتابعة جلساته.',
    th: 'إدارة ملفات المشيرين وأسعارهم ومواعيدهم.',
    fin: 'تابع الإيرادات والمصروفات وأرصدة الحسابات.',
    rep: 'حلّل أداء المركز حسب الفترة المختارة.',
    log: 'راجع التغييرات المسجلة في النظام.'
  }[state.view] || ''}</p></div></header>`;
const hdr = () => (['ben'].includes(state.view) ? hdrPrevious() : hdrCurrent());
const normPhone = (s) => {
  let d = String(s || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d[0] === '0') d = '2' + d;
  return d;
};
const curPrice = (id, type) => {
  const p = state.prices.find(
    (x) => x.therapist_id === id && x.session_type === type && x.effective_from <= todayCairo(),
  );
  return p ? Number(p.hourly_price) : null;
};
const wins = (id) => state.avail.filter((a) => a.therapist_id === id);
const missing = (t) => {
  const m = [];
  if (!t.phone) m.push('رقم الواتساب');
  if (t.accepts_individual && curPrice(t.id, 'individual') == null) m.push('سعر الفردي');
  if (t.accepts_couple && curPrice(t.id, 'couple') == null) m.push('سعر الزوجي');
  if (!wins(t.id).length) m.push('مواعيد');
  return m;
};

const draftOf = (t) => ({
  ...t,
  share_percent: t.share_percent ?? '',
  phone: t.phone || '',
  min_age: t.min_age ?? '',
  max_age: t.max_age ?? '',
  notes: t.notes || '',
});

/** تحميل المشيرين والأسعار والمواعيد المتاحة. */
async function loadTh() {
  const [t, p, a, l, w, x] = await Promise.all([
    cs().from('therapists').select('*').order('full_name'),
    cs().from('therapist_prices').select('*').order('effective_from', { ascending: false }),
    cs()
      .from('availability')
      .select('*')
      .eq('is_active', true)
      .eq('kind', 'weekly')
      .order('weekday')
      .order('start_time'),
    cs().from('locations').select('id,name').eq('is_active', true).order('name'),
    sb.schema('booking').from('v_waiting_counts').select('*'),
    cs()
      .from('availability')
      .select('*')
      .eq('is_active', true)
      .neq('kind', 'weekly')
      .gte('on_date', todayCairo())
      .order('on_date'),
  ]);
  for (const r of [t, p, a, l])
    if (r.error) {
      toast(niceError(r.error), true);
      return;
    }
  Object.assign(state, {
    exc: x.data || [],
    th: t.data.filter((row) => !row.archived_at),
    prices: p.data,
    avail: a.data,
    locs: l.data,
    waits: Object.fromEntries((w.data || []).map((x) => [x.therapist_id, x.total_waiting])),
  });
  render();
}
function rowHtml(t) {
  return counselorCard(t);
}
const listHtml = () => {
  const q = state.q.trim();
  const r = state.th.filter(
    (t) =>
      (!q || t.full_name.includes(q)) &&
      (state.flt === 'all' || (state.flt === 'on') === t.is_active),
  );
  return r.length ? r.map(rowHtml).join('') : '<div class="empty">مفيش مشيرين بالشكل ده.</div>';
};
const PHOTO_BUCKET = 'center-counselor-photos';
let photoObjectUrl = null;
const avatarCache = new Map();
async function hydrateAvatars() {
  const imgs = [...document.querySelectorAll('[data-avatar-path]')];
  if (!imgs.length || !sb) return;
  const paths = [...new Set(imgs.map((i) => i.dataset.avatarPath))],
    now = Date.now();
  const missing = paths.filter((p) => !avatarCache.has(p) || avatarCache.get(p).expires < now);
  if (missing.length) {
    try {
      const { data, error } = await sb.storage.from(PHOTO_BUCKET).createSignedUrls(missing, 300);
      if (!error)
        for (const x of data || [])
          if (x.signedUrl) avatarCache.set(x.path, { url: x.signedUrl, expires: now + 240000 });
    } catch (_) {}
  }
  for (const img of imgs) {
    const entry = avatarCache.get(img.dataset.avatarPath);
    if (img.isConnected && entry) {
      img.src = entry.url;
      img.hidden = false;
    }
  }
}
async function hydratePhoto() {
  const img = document.getElementById('th-photo-preview');
  if (!img || !state.draft?.photo_path) return;
  const path = state.draft.photo_path;
  try {
    const { data, error } = await sb.storage.from(PHOTO_BUCKET).createSignedUrl(path, 300);
    if (error) throw error;
    if (
      img.isConnected &&
      state.draft?.photo_path === path &&
      !document.getElementById('th-photo-file')?.files.length
    ) {
      img.src = data.signedUrl;
      img.hidden = false;
    }
  } catch (_) {
    if (img.isConnected) toast('تعذر عرض الصورة.', true);
  }
}
/** رفع صورة المشير إلى الحاوية الخاصة بعد فحص النوع والحجم. */
async function uploadCounselorPhoto(file) {
  if (!file) return null;
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
  if (!ext || file.size > 5242880)
    throw new Error('اختر صورة JPG أو PNG أو WebP بحد أقصى 5 ميجابايت.');
  const id =
    globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
  const path = id + '.' + ext;
  const { error } = await sb.storage
    .from(PHOTO_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error('تعذر تحميل الصورة.');
  return path;
}
async function removeCounselorPhoto(path) {
  if (!path) return;
  try {
    await sb.storage.from(PHOTO_BUCKET).remove([path]);
  } catch (_) {}
}
document.addEventListener('change', (e) => {
  if (e.target.id !== 'th-photo-file') return;
  const img = document.getElementById('th-photo-preview'),
    file = e.target.files[0];
  if (photoObjectUrl) {
    URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = null;
  }
  if (!img || !file) return;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5242880) {
    e.target.value = '';
    toast('اختر صورة JPG أو PNG أو WebP بحد أقصى 5 ميجابايت.', true);
    hydratePhoto();
    return;
  }
  photoObjectUrl = URL.createObjectURL(file);
  img.src = photoObjectUrl;
  img.hidden = false;
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-photo-remove]') || !state.draft) return;
  state.draft.photo_path = null;
  const file = document.getElementById('th-photo-file'),
    img = document.getElementById('th-photo-preview');
  if (file) file.value = '';
  if (img) {
    img.hidden = true;
    img.removeAttribute('src');
  }
  if (photoObjectUrl) {
    URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = null;
  }
});
function accountLabel(a) {
  const name = typeof a === 'string' ? a : a?.name || '';
  if (a?.type === 'cash' || name === 'الخزنة النقدية') return 'كاش';
  if (a?.type === 'bank' || name === 'حساب التحويل / البنك') return 'محفظة إلكترونية';
  return name
    .replaceAll('الخزنة النقدية', 'كاش')
    .replaceAll('حساب التحويل / البنك', 'محفظة إلكترونية');
}

function renderTh() {
  const app = document.getElementById('app');
  if (state.edit) {
    app.innerHTML = `<div class="wrap">${hdr()}${nav()}${editHtml()}</div>`;
    hydratePhoto();
    return;
  }
  if (state.cDetail) {
    app.innerHTML = counselorDetailHtml();
    hydrateAvatars();
    return;
  }
  const c = (n) => state.th.filter((t) => t.is_active === n).length;
  app.innerHTML = `<div class="wrap">${hdr()}${nav()}<div class="f"><input data-q placeholder="دوّر على مشير بالاسم" value="${esc(state.q)}">
    <div class="chips">${[
      ['all', 'الكل (' + state.th.length + ')'],
      ['on', 'نشط (' + c(true) + ')'],
      ['off', 'غير نشط (' + c(false) + ')'],
    ]
      .map(
        ([v, l]) =>
          `<button class="chip ${state.flt === v ? 'on' : ''}" data-t="flt" data-v="${v}">${l}</button>`,
      )
      .join('')}</div>
    <button class="btn main" data-t="new">+ إضافة مشير</button></div><div id="thlist" style="margin-top:12px">${listHtml()}</div></div>`;
  hydrateAvatars();
}
function shareKpi(label, value) {
  return '<div class="kpi"><span>' + label + '</span><b>' + value + '</b></div>';
}
function shareReportHtml(s, cashNet) {
  if (!s) return '<div class="notice">تعذر تحميل مستحقات المشيرين. شغّل تحديث النسب.</div>';
  const incomplete = Number(s.missing_attended) > 0;
  const adjusted = cashNet + Number(s.payout_expenses) - Number(s.accrued_share);
  const rows = (s.counselors || [])
    .filter((x) => Number(x.attended) > 0)
    .map(
      (x) =>
        '<tr><td data-user-content>' +
        esc(x.therapist_name) +
        '</td><td>' +
        x.attended +
        '</td><td>' +
        money(x.gross) +
        '</td><td>' +
        (Number(x.missing) > 0 ? '—' : money(x.share)) +
        '</td><td>' +
        (Number(x.missing) > 0 ? '—' : money(x.center)) +
        '</td></tr>',
    )
    .join('');
  return (
    '<section class="sec"><h3>مستحقات المشيرين</h3><div class="kpis">' +
    shareKpi('نصيب المشيرين المستحق', incomplete ? '—' : money(s.accrued_share)) +
    shareKpi('نصيب المركز من الجلسات المنفذة', incomplete ? '—' : money(s.accrued_center)) +
    shareKpi('الصافي بعد مستحقات المشيرين', incomplete ? '—' : money(adjusted)) +
    '</div>' +
    (incomplete
      ? '<p class="notice">توجد جلسات سابقة بلا نسبة محفوظة. حدّد نسبة كل مشير ثم طبّقها على جلساته السابقة.</p>'
      : '') +
    '<p class="meta">الصافي بعد المستحقات = صافي الحركة النقدية + مدفوعات المشيرين المسجلة كمصروف − مستحقات الفترة. سجّل أي صرف للمشيرين بتصنيف «مدفوعات المشيرين» لتجنب الخصم مرتين.</p>' +
    '<div class="tbl"><table><tr><th>المشير</th><th>عدد الجلسات</th><th>قيمة الجلسات</th><th>نصيب المشير</th><th>نصيب المركز</th></tr>' +
    (rows || '<tr><td colspan="5">مفيش جلسات في الفترة دي.</td></tr>') +
    '</table></div></section>'
  );
}
function shareDashboardHtml(s) {
  if (!s) return '';
  return (
    '<div class="kpis share-kpis">' +
    shareKpi('نصيب المركز المتوقع', Number(s.missing_expected) ? '—' : money(s.expected_center)) +
    shareKpi('مستحقات المشيرين', Number(s.missing_attended) ? '—' : money(s.accrued_share)) +
    '</div>' +
    (Number(s.missing_attended)
      ? '<p class="notice">توجد جلسات سابقة بلا نسبة محفوظة. حدّد نسبة كل مشير ثم طبّقها على جلساته السابقة.</p>'
      : '') +
    (Number(s.missing_expected) && !Number(s.missing_attended)
      ? '<p class="notice">بعض الجلسات بلا سعر أو نسبة مشير محددة.</p>'
      : '')
  );
}
function shareSessionHtml(r) {
  if (r.status !== 'attended') return '';
  if (r.counselor_share_percent == null)
    return '<div class="meta">نسبة المشير غير محفوظة لهذه الجلسة.</div>';
  return (
    '<div class="money share-money"><div>نسبة المشير<b>' +
    r.counselor_share_percent +
    '%</b></div>' +
    '<div>نصيب المشير<b>' +
    money(r.counselor_share_amount) +
    '</b></div>' +
    '<div>نصيب المركز<b>' +
    money(r.center_share_amount) +
    '</b></div></div>'
  );
}
function shareRatePreview(v = state.draft?.share_percent) {
  const t = state.th.find((x) => x.id === state.edit);
  const pct = Number(v);
  if (!t || v === '' || !Number.isFinite(pct) || pct < 0 || pct > 100) return '';
  return ['individual', 'couple']
    .filter((k) => (k === 'individual' ? t.accepts_individual : t.accepts_couple))
    .map((k) => {
      const price = curPrice(t.id, k);
      if (price == null) return '';
      const share = Math.round(price * pct) / 100,
        center = Math.round((price - share) * 100) / 100;
      return (
        '<div>' +
        TYPE[k] +
        ' · نصيب المشير لكل ساعة: ' +
        money(share) +
        ' · نصيب المركز لكل ساعة: ' +
        money(center) +
        '</div>'
      );
    })
    .join('');
}
document.addEventListener('input', (e) => {
  if (e.target.dataset.f !== 'share_percent') return;
  const el = document.getElementById('share-preview');
  if (el) el.innerHTML = shareRatePreview(e.target.value);
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-apply-share]');
  if (!b || state.busy) return;
  const t = state.th.find((x) => x.id === state.edit);
  if (!t) return;
  if (t.share_percent == null || state.draft.share_percent === '')
    return toast('أدخل نسبة بين 0 و100.', true);
  if (Number(state.draft.share_percent) !== Number(t.share_percent))
    return toast('احفظ النسبة الجديدة أولاً.', true);
  const ok = await askConfirm({
    title: 'تطبيق النسبة على الجلسات السابقة',
    message:
      'هتتطبق النسبة المحفوظة على كل الجلسات السابقة لهذا المشير التي لا تحتوي على نسبة. راجع النسبة قبل المتابعة.',
    ok: 'تطبيق',
  });
  if (!ok) return;
  setBusy(true);
  try {
    const n = await rpc('finance', 'apply_counselor_shares', { p_therapist: t.id });
    await loadTh();
    toast('تم تحديث الجلسات: ' + n);
  } catch (err) {
    toast(niceError(err), true);
  } finally {
    setBusy(false);
    renderKeep();
  }
});

function editHtml() {
  const d = state.draft,
    t = state.th.find((x) => x.id === state.edit),
    isNew = !t;
  const fld = (k, label, extra = '') =>
    `<label>${label}<input data-f="${k}" value="${esc(d[k])}" ${extra}></label>`;
  let h = `<button class="linkbtn" data-t="back">‹ رجوع للقايمة</button><h2 class="h2">${isNew ? 'مشير جديد' : esc(t.full_name)}</h2>
  <section class="sec"><h3>البيانات</h3><div class="f">${fld('full_name', 'الاسم')}${fld('phone', 'رقم الواتساب (مثال 01012345678)', 'inputmode="tel" dir="ltr"')}
  <label>التخصص<select data-f="specialty">${Object.entries(SPEC)
    .map(([k, v]) => `<option value="${k}" ${d.specialty === k ? 'selected' : ''}>${v}</option>`)
    .join('')}</select></label>
  <div class="seg2"><label class="ck"><input type="checkbox" data-f="accepts_individual" ${d.accepts_individual ? 'checked' : ''}>جلسة فردي</label><label class="ck"><input type="checkbox" data-f="accepts_couple" ${d.accepts_couple ? 'checked' : ''}>جلسة زوجي</label></div>
  <label>نسبة المشير من سعر الجلسة (%)<input type="number" data-f="share_percent" min="0" max="100" step="0.01" required value="${esc(d.share_percent ?? '')}"></label>
  <p class="meta">تُحفظ النسبة عند تسجيل الحضور. تغييرها لاحقاً لا يغيّر الجلسات المحفوظة.</p>
  <div id="share-preview" class="share-preview">${shareRatePreview()}</div>
  <div class="grid2">${fld('min_age', 'السن من (فاضي = بدون حد)', 'type="number" inputmode="numeric" min="1"')}${fld('max_age', 'السن لحد', 'type="number" inputmode="numeric" min="1"')}</div>
  <div class="photo-fields"><label>صورة المشير<input id="th-photo-file" type="file" accept="image/jpeg,image/png,image/webp"></label>
  <img id="th-photo-preview" alt="صورة المشير" hidden><button type="button" class="linkbtn" data-photo-remove>إزالة الصورة</button>
  <label>وصف المشير<textarea data-f="description" placeholder="وصف المشير">${esc(d.description || '')}</textarea></label></div>
  ${fld('notes', 'ملاحظات')}
  <button class="btn main" data-t="save">${isNew ? 'حفظ وكمّل' : 'حفظ البيانات'}</button></div></section>`;
  if (isNew) return h;
  h += `<section class="sec"><h3>مستحقات المشيرين</h3>
    <p class="meta">تطبيق النسبة على الجلسات السابقة غير المحسوبة</p>
    <button class="btn" type="button" data-apply-share>تطبيق النسبة على الجلسات السابقة غير المحسوبة</button></section>`;
  const ps = state.prices.filter((p) => p.therapist_id === t.id);
  const types = [
    t.accepts_individual && ['individual', 'فردي'],
    t.accepts_couple && ['couple', 'زوجي'],
  ].filter(Boolean);
  h += `<section class="sec"><h3>سعر الساعة</h3>${ps.length ? '<div class="hist">' + ps.map((p) => `<div>${TYPE[p.session_type]}: <b>${money(p.hourly_price)}</b> من ${p.effective_from}${p.reason ? ' (' + esc(p.reason) + ')' : ''}</div>`).join('') + '</div>' : '<div class="meta">لسه مفيش أسعار.</div>'}
  <div class="f"><div class="grid2"><label>النوع<select id="pr-type">${types.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label><label>سعر الساعة<input id="pr-val" type="number" inputmode="decimal" min="0" step="any"></label></div>
  <div class="grid2"><label>يسري من<input id="pr-date" type="date" value="${todayCairo()}"></label><label>السبب (اختياري)<input id="pr-why" placeholder="مثلاً تعديل السنة"></label></div>
  <button class="btn" data-t="addprice">إضافة السعر</button></div></section>`;
  const w = wins(t.id);
  h += `<section class="sec"><h3>المواعيد الأسبوعية</h3>${DAYS.map((n, i) => {
    const dw = w.filter((x) => x.weekday === i);
    return dw.length
      ? `<div class="win"><b>${n}</b>${dw.map((x) => `<span class="pill">${x.start_time.slice(0, 5)} إلى ${x.end_time.slice(0, 5)}<button data-t="rmwin" data-id="${x.id}" aria-label="مسح الميعاد">×</button></span>`).join('')}</div>`
      : '';
  }).join('')}${w.length ? '' : '<div class="meta">لسه مفيش مواعيد.</div>'}
  <div class="f"><div class="grid2"><label>اليوم<select id="wn-day">${DAYS.map((n, i) => `<option value="${i}">${n}</option>`).join('')}</select></label><label>المكان<select id="wn-loc">${state.locs.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></label></div>
  <div class="grid2"><label>من<input id="wn-from" type="time" value="10:00"></label><label>إلى<input id="wn-to" type="time" value="18:00"></label></div>
  <label class="ck"><input type="checkbox" id="wn-all">كرر على كل أيام الأسبوع</label><button class="btn" data-t="addwin">إضافة الميعاد</button></div></section>`;
  h += `<section class="sec"><h3>إجازات واستثناءات</h3>${
    state.exc
      .filter((x) => x.therapist_id === t.id)
      .map(
        (x) =>
          `<div class="win"><b>${x.on_date}</b><span class="pill">${x.kind === 'exception_off' ? 'إجازة اليوم كله' : 'ميعاد إضافي ' + x.start_time.slice(0, 5) + ' إلى ' + x.end_time.slice(0, 5)}<button data-f="rmexc" data-id="${x.id}" aria-label="مسح">×</button></span></div>`,
      )
      .join('') || '<div class="meta">مفيش استثناءات جاية.</div>'
  }
  <div class="f"><div class="grid2"><label>التاريخ<input id="ex-date" type="date" value="${todayCairo()}"></label><label>النوع<select id="ex-kind"><option value="exception_off">إجازة اليوم كله</option><option value="exception_open">ميعاد إضافي</option></select></label></div>
  <div class="grid2"><label>من (للميعاد الإضافي)<input id="ex-from" type="time" value="10:00"></label><label>إلى<input id="ex-to" type="time" value="18:00"></label></div><button class="btn" data-f="addexc">إضافة</button></div></section>`;
  h += `<section class="sec"><h3>اعتذار المشير</h3><div class="meta">بيلغي كل حجوزاته في الفترة دي من غير مخالفة على المستفيدين.</div><div class="f"><div class="grid2"><label>من<input id="ap-from" type="datetime-local" value="${todayCairo()}T00:00"></label><label>لحد<input id="ap-to" type="datetime-local" value="${addDays(todayCairo(), 1)}T00:00"></label></div>
  <label>السبب (اختياري)<input id="ap-why"></label><button class="btn no" data-b="apology">تنفيذ الاعتذار</button>${state.apRes ? `<div class="meta">اتلغى ${state.apRes.length} حجز. أرقام المتأثرين: ${state.apRes.map((x) => esc(x.wa_phone || '')).join('، ') || 'مفيش'}</div>` : ''}</div></section>`;
  const m = missing(t);
  h += `<section class="sec"><h3>التفعيل</h3><div class="meta">${t.is_active ? 'المشير شغال ومتاح للحجز.' : m.length ? 'ناقص: ' + m.join('، ') : 'كل حاجة جاهزة للتفعيل.'}</div>
  <div class="acts"><button class="btn ${t.is_active ? 'no' : 'ok'}" data-t="toggle">${t.is_active ? 'إيقاف المشير' : 'تفعيل المشير'}</button></div>${t.is_active ? '<div class="meta">الإيقاف مابيلغيش حجوزاته اللي اتحجزت.</div>' : ''}</section>`;
  return h;
}
const dbop = async (p, ok) => {
  setBusy(true);
  try {
    const { error } = await p;
    if (error) throw error;
    if (ok) toast(ok);
    await loadTh();
  } catch (e) {
    toast(niceError(e), true);
  } finally {
    setBusy(false);
    renderKeep();
  }
};
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.q !== undefined) {
    state.q = el.value;
    document.getElementById('thlist').innerHTML = listHtml();
    hydrateAvatars();
    return;
  }
  const f = el.dataset.f;
  if (f && state.draft) state.draft[f] = el.type === 'checkbox' ? el.checked : el.value;
});
document.addEventListener('change', (e) => {
  const el = e.target,
    f = el.dataset.f;
  if (f && state.draft) state.draft[f] = el.type === 'checkbox' ? el.checked : el.value;
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-t]');
  if (!el || state.busy) return;
  const a = el.dataset.t,
    id = el.dataset.id,
    t = state.th.find((x) => x.id === (id || state.edit)),
    g = (x) => document.getElementById(x);
  if (a === 'go') {
    const v = el.dataset.v;
    state.cDetail = null;
    state.view = v;
    state.edit = null;
    state.bn.sel = null;
    return {
      today: load,
      th: loadTh,
        ben: loadBn,
      fin: loadFin,
      rep: loadRep,
      log: loadLog,
    }[v]();
  }
  if (a === 'flt') {
    state.flt = el.dataset.v;
    return render();
  }
  if (a === 'new') {
    state.cDetail = null;
    state.edit = 'new';
    state.draft = {
      full_name: '',
      phone: '',
      specialty: 'counseling',
      accepts_individual: true,
      accepts_couple: false,
      min_age: '',
      max_age: '',
      married_only: false,
      description: '',
      photo_path: null,
      share_percent: 100,
      notes: '',
    };
    return render();
  }
  if (a === 'open') return openCounselor(id);
  if (a === 'back') {
    state.edit = null;
    return state.cDetail ? loadCounselorDetail() : render();
  }
  if (a === 'save') {
    const d = state.draft,
      p = normPhone(d.phone);
    if (!d.full_name.trim()) return toast('اكتب اسم المشير.', true);
    if (p && !/^\d{8,15}$/.test(p)) return toast('رقم الواتساب غلط.', true);
    if (
      d.share_percent === '' ||
      !Number.isFinite(Number(d.share_percent)) ||
      Number(d.share_percent) < 0 ||
      Number(d.share_percent) > 100
    )
      return toast('أدخل نسبة بين 0 و100.', true);
    if (!d.accepts_individual && !d.accepts_couple)
      return toast('اختار فردي أو زوجي على الأقل.', true);
    const body = {
      full_name: d.full_name.trim(),
      phone: p,
      specialty: d.specialty,
      accepts_individual: d.accepts_individual,
      accepts_couple: d.accepts_couple,
      min_age: d.min_age === '' ? null : +d.min_age,
      max_age: d.max_age === '' ? null : +d.max_age,
      married_only: false,
      share_percent: Number(d.share_percent),
      description: (d.description || '').trim() || null,
      photo_path: d.photo_path || null,
      notes: d.notes.trim() || null,
    };
    const file = document.getElementById('th-photo-file')?.files[0],
      oldPhoto = state.th.find((x) => x.id === state.edit)?.photo_path;
    let uploaded = null,
      saved = false;
    setBusy(true);
    try {
      if (file) {
        uploaded = await uploadCounselorPhoto(file);
        body.photo_path = uploaded;
      }
      if (state.edit === 'new') {
        const r = await cs().from('therapists').insert(body).select('id').single();
        if (r.error) throw r.error;
        state.edit = r.data.id;
      } else {
        const r = await cs().from('therapists').update(body).eq('id', state.edit);
        if (r.error) throw r.error;
      }
      saved = true;
      if (oldPhoto && oldPhoto !== body.photo_path) await removeCounselorPhoto(oldPhoto);
      await loadTh();
      const n = state.th.find((x) => x.id === state.edit);
      if (n) state.draft = draftOf(n);
      toast('اتحفظ.');
    } catch (err) {
      if (uploaded && !saved) await removeCounselorPhoto(uploaded);
      toast(niceError(err), true);
    } finally {
      setBusy(false);
      renderKeep();
    }
    return;
  }
  if (a === 'addprice') {
    const v = g('pr-val').value,
      date = g('pr-date').value;
    if (v === '' || +v < 0) return toast('اكتب سعر الساعة.', true);
    if (!date) return toast('اختار تاريخ السريان.', true);
    return dbop(
      cs()
        .from('therapist_prices')
        .insert({
          therapist_id: state.edit,
          session_type: g('pr-type').value,
          hourly_price: +v,
          effective_from: date,
          created_by: state.admin.id,
          reason: g('pr-why').value.trim() || null,
        }),
      'اتضاف السعر.',
    );
  }
  if (a === 'addwin') {
    const f = g('wn-from').value,
      to = g('wn-to').value;
    if (!f || !to || to <= f) return toast('اختار وقت بداية ونهاية صح.', true);
    if (!g('wn-loc').value) return toast('ضيف مكان الأول.', true);
    const days = g('wn-all').checked ? [0, 1, 2, 3, 4, 5, 6] : [+g('wn-day').value];
    return dbop(
      cs()
        .from('availability')
        .insert(
          days.map((d) => ({
            therapist_id: state.edit,
            location_id: g('wn-loc').value,
            kind: 'weekly',
            weekday: d,
            start_time: f,
            end_time: to,
          })),
        ),
      'اتضاف الميعاد.',
    );
  }
  if (a === 'rmwin')
    return dbop(
      cs().from('availability').update({ is_active: false }).eq('id', id),
      'اتمسح الميعاد.',
    );
  if (a === 'toggle') {
    const m = missing(t);
    if (!t.is_active && m.length) return toast('لسه ناقص: ' + m.join('، '), true);
    if (t.is_active) {
      const ok = await askConfirm({
        title: 'إيقاف المشير',
        message: 'مش هيظهر للمستفيدين الجداد. حجوزاته الحالية مش هتتلغي.',
        ok: 'إيقاف',
        danger: true,
      });
      if (!ok) return;
    }
    return dbop(
      cs().from('therapists').update({ is_active: !t.is_active }).eq('id', t.id),
      t.is_active ? 'اتوقف المشير.' : 'اتفعّل المشير.',
    );
  }
});
