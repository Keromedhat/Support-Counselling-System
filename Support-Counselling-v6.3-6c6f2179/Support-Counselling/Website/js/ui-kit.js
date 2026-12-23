/** أدوات الواجهة المشتركة: نوافذ مؤنسقة، حالة انتظار بدون إعادة رسم، بحث عام. */

/* ------------------------- حالة الانتظار بدون وميض ------------------------- */
/** يمنع الضغط المزدوج ويعلّم الصفحة كمنتظرة، من غير إعادة رسم كاملة. */
function setBusy(on) {
  state.busy = !!on;
  document.body.classList.toggle('is-busy', !!on);
  document.body.setAttribute('aria-busy', on ? 'true' : 'false');
}

/* حركة الدخول للصفحة مرة واحدة فقط */
setTimeout(() => document.body.classList.add('painted'), 800);

/* ------------------------- إعادة الرسم مع الحفاظ على الموضع ------------------------- */
/** يحفظ موضع التمرير والعنصر المركّز ثم يعيد الرسم ويعيدهما. */
function keepView(paint) {
  const y = window.scrollY;
  const active = document.activeElement;
  const key =
    active && active !== document.body
      ? active.id || active.getAttribute('data-focus') || null
      : null;
  const caret =
    active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
  paint();
  if (y) window.scrollTo(0, y);
  if (key) {
    const el =
      document.getElementById(key) ||
      document.querySelector('[data-focus="' + String(key).replace(/"/g, '') + '"]');
    if (el && typeof el.focus === 'function') {
      try {
        el.focus({ preventScroll: true });
        if (caret != null && typeof el.setSelectionRange === 'function' && el.type !== 'number')
          el.setSelectionRange(caret, caret);
      } catch (_) {}
    }
  }
}
function renderKeep() {
  keepView(render);
}

/** ينتقل لشاشة جديدة: شريط تقدّم رفيع بدل إعادة رسم كاملة. */
async function navigate(fn) {
  if (state.busy) return;
  setBusy(true);
  try {
    await fn();
  } finally {
    setBusy(false);
  }
}

/* ------------------------------ نوافذ مؤنسقة ------------------------------ */
/** ينشئ نافذة منبثقة موحّدة ويعيد عنصرها. */
function openDialog(html, opts = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog ui-dialog' + (opts.wide ? ' ui-dialog-wide' : '');
  dialog.innerHTML = html;
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('cancel', () => dialog.remove(), { once: true });
  dialog.showModal();
  const first = dialog.querySelector('input, textarea, select, button');
  if (first && opts.focus !== false) first.focus();
  return dialog;
}
const htmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** سؤال نصّي مؤنسق. يعيد النص أو null. */
function askText({ title, label, value = '', ok = 'حفظ', placeholder = '', multiline = false }) {
  return new Promise((resolve) => {
    const field = multiline
      ? '<textarea name="v" rows="3" placeholder="' + htmlEsc(placeholder) + '">' + htmlEsc(value) + '</textarea>'
      : '<input name="v" value="' + htmlEsc(value) + '" placeholder="' + htmlEsc(placeholder) + '">';
    const dialog = openDialog(
      '<form><div class="section-title"><h2>' + htmlEsc(title) + '</h2></div>' +
        '<label>' + htmlEsc(label) + field + '</label>' +
        '<p class="err" role="alert"></p>' +
        '<div class="dialog-actions"><button class="btn main" type="submit">' + htmlEsc(ok) + '</button>' +
        '<button class="btn small" type="button" data-close>إلغاء</button></div></form>',
    );
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
      dialog.close();
    };
    dialog.querySelector('[data-close]').onclick = () => finish(null);
    dialog.addEventListener('close', () => finish(null), { once: true });
    dialog.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const v = dialog.querySelector('[name=v]').value.trim();
      if (!v) {
        dialog.querySelector('.err').textContent = 'لازم تكتب قيمة.';
        return;
      }
      finish(v);
    };
  });
}

/** تأكيد مؤنسق. يعيد true/false. */
function askConfirm({ title, message, ok = 'تأكيد', danger = false, cancel = 'إلغاء' }) {
  return new Promise((resolve) => {
    const dialog = openDialog(
      '<div class="section-title"><h2>' + htmlEsc(title) + '</h2></div>' +
        '<p class="dialog-text">' + htmlEsc(message) + '</p>' +
        '<div class="dialog-actions"><button class="btn ' + (danger ? 'no' : 'main') + '" data-ok>' + htmlEsc(ok) + '</button>' +
        '<button class="btn small" data-close>' + htmlEsc(cancel) + '</button></div>',
    );
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
      dialog.close();
    };
    dialog.querySelector('[data-ok]').onclick = () => finish(true);
    dialog.querySelector('[data-close]').onclick = () => finish(false);
    dialog.addEventListener('close', () => finish(false), { once: true });
  });
}

/** اختيار من عدة أزرار داخل نافذة. يعيد قيمة الاختيار أو null. */
function askChoice({ title, message, options, cancel = 'إلغاء' }) {
  return new Promise((resolve) => {
    const dialog = openDialog(
      '<div class="section-title"><h2>' + htmlEsc(title) + '</h2></div>' +
        (message ? '<p class="dialog-text">' + htmlEsc(message) + '</p>' : '') +
        '<div class="dialog-choice">' +
        options
          .map(
            (o, i) =>
              '<button class="choice-btn' + (o.danger ? ' danger' : '') + '" data-choice="' + i + '">' +
              '<b>' + htmlEsc(o.label) + '</b>' +
              (o.hint ? '<small>' + htmlEsc(o.hint) + '</small>' : '') +
              '</button>',
          )
          .join('') +
        '</div><div class="dialog-actions"><button class="btn small" data-close>' + htmlEsc(cancel) + '</button></div>',
    );
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
      dialog.close();
    };
    dialog.querySelectorAll('[data-choice]').forEach((b) => {
      b.onclick = () => finish(options[Number(b.dataset.choice)].value);
    });
    dialog.querySelector('[data-close]').onclick = () => finish(null);
    dialog.addEventListener('close', () => finish(null), { once: true });
  });
}

/* ------------------------------ البحث العام ------------------------------ */
/** نافذة بحث واحدة للمشيرين والمستفيدين والجلسات، تُفتح من الشريط أو بـ Ctrl+K. */
async function openSearch(seed = '') {
  if (document.querySelector('#search-dialog')) return;
  const dialog = openDialog(
    '<div class="section-title"><h2>بحث</h2><button class="outline-btn" data-close>إغلاق</button></div>' +
      '<form class="quick-form" data-search-form><label>اسم المشير أو المستفيد' +
      '<input name="q" value="' + htmlEsc(seed) + '" minlength="2" required placeholder="اكتب الاسم" autocomplete="off"></label>' +
      '<button class="primary-btn">بحث</button></form><div id="search-results" aria-live="polite"></div>',
    { wide: true },
  );
  dialog.id = 'search-dialog';
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  const box = dialog.querySelector('#search-results');
  const form = dialog.querySelector('[data-search-form]');
  const run = async (q) => {
    q = String(q || '').trim();
    if (q.length < 2) return;
    box.innerHTML = '<p class="meta">بحمّل…</p>';
    try {
      const safe = q.replace(/[%_*,().\\]/g, ' ').trim();
      const [t, b, s] = await Promise.all([
        cs().from('therapists').select('id,full_name').ilike('full_name', '%' + safe + '%').limit(8),
        benQuery(safe).limit(8),
        bs()
          .from('v_sessions')
          .select('booking_id,session_date,beneficiary_name,therapist_name')
          .or('beneficiary_name.ilike.%' + safe + '%,therapist_name.ilike.%' + safe + '%')
          .order('starts_at', { ascending: false })
          .limit(8),
      ]);
      if (!box.isConnected) return;
      if (t.error || b.error || s.error) throw t.error || b.error || s.error;
      const group = (title, rows, fn) =>
        '<h3>' + title + '</h3>' +
        (rows.length ? rows.map(fn).join('') : '<p class="meta">لا توجد نتائج.</p>');
      box.innerHTML =
        group('المشيرين', t.data || [], (r) =>
          '<button class="trow" data-c-goto="' + r.id + '"><span data-user-content>' + htmlEsc(r.full_name) + '</span></button>') +
        group('المستفيدين', b.data || [], (r) =>
          '<button class="trow" data-ben-goto="' + r.id + '"><span data-user-content>' + htmlEsc(r.full_name) + '</span></button>') +
        group('الجلسات', s.data || [], (r) =>
          '<button class="trow" data-session-goto="' + r.session_date + '"><span>' + r.session_date +
          ' · <span data-user-content>' + htmlEsc(r.beneficiary_name) + ' · ' + htmlEsc(r.therapist_name) + '</span></span></button>');
    } catch (err) {
      if (box.isConnected) box.innerHTML = '<p class="notice">' + htmlEsc(niceError(err)) + '</p>';
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    run(new FormData(form).get('q'));
  };
  if (seed) run(seed);
  else dialog.querySelector('input[name=q]').focus();
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-open-search]')) {
    e.preventDefault();
    openSearch();
  }
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
    e.preventDefault();
    openSearch();
  }
});

/* --------------------------- كلمة سر منسية --------------------------- */
/** يطلب إيميل المستخدم ويبعت رابط الاستعادة من Supabase. */
async function forgotPassword() {
  const email = await askText({
    title: 'نسيت كلمة السر',
    label: 'إيميل حسابك',
    ok: 'ابعت رابط الاستعادة',
    placeholder: 'name@example.com',
  });
  if (!email) return;
  try {
    const { error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: location.origin + location.pathname,
    });
    if (error) throw error;
    toast('لو الإيميل مسجل، رابط تغيير كلمة السر بيوصلك على البريد.');
  } catch (e) {
    toast(niceError(e), true);
  }
}
/** نافذة تعيين كلمة سر جديدة بعد فتح رابط الاستعادة. */
function showRecoveryDialog() {
  if (document.querySelector('#recovery-dialog')) return;
  const dialog = openDialog(
    '<form><div class="section-title"><h2>كلمة سر جديدة</h2></div>' +
      '<label>كلمة السر الجديدة<input name="next" type="password" autocomplete="new-password" minlength="8" required dir="ltr"></label>' +
      '<label>تأكيد كلمة السر<input name="confirm" type="password" autocomplete="new-password" required dir="ltr"></label>' +
      '<p class="err" role="alert"></p>' +
      '<div class="dialog-actions"><button class="btn main" type="submit">حفظ كلمة السر</button></div></form>',
  );
  dialog.id = 'recovery-dialog';
  dialog.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target),
      err = dialog.querySelector('.err');
    if (f.get('next') !== f.get('confirm')) {
      err.textContent = 'كلمتا السر غير متطابقتين.';
      return;
    }
    const { error } = await sb.auth.updateUser({ password: f.get('next') });
    if (error) {
      err.textContent = niceError(error);
      return;
    }
    dialog.close();
    toast('اتغيرت كلمة السر.');
    await sb.auth.signOut();
    state.user = state.admin = null;
    render();
  };
}

/* ------------------------- عين كلمة السر ------------------------- */
/** أيقونة عين مفتوحة/مقفولة تتبدل مع حالة الإظهار. */
const PW_EYE =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.4 12S5.8 5.9 12 5.9 21.6 12 21.6 12 18.2 18.1 12 18.1 2.4 12 2.4 12Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
const PW_EYE_OFF =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M2.4 12S5.8 5.9 12 5.9 21.6 12 21.6 12 18.2 18.1 12 18.1 2.4 12 2.4 12Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M4 20 20 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

/**
 * يحوّل أي خانة كلمة سر لخانة بعين جواها، وبيشتغل مع أي خانة جديدة
 * (شاشة الدخول، الاستعادة، تغيير كلمة السر) من غير ما نكرر الماركب في كل مكان.
 */
function upgradePasswordFields(root) {
  const scope = root && root.querySelectorAll ? root : document;
  const list = [];
  if (scope.matches && scope.matches('input[type="password"]')) list.push(scope);
  scope.querySelectorAll('input[type="password"]').forEach((el) => list.push(el));
  for (const input of list) {
    if (input.dataset.pwEye === '1') continue;
    if (input.closest('.password-field')) {
      input.dataset.pwEye = '1';
      continue;
    }
    input.dataset.pwEye = '1';
    const wrap = document.createElement('span');
    wrap.className = 'password-field';
    const dir = input.getAttribute('dir') || getComputedStyle(input).direction;
    wrap.setAttribute('dir', dir === 'rtl' ? 'rtl' : 'ltr');
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'pw-eye';
    eye.setAttribute('data-password-toggle', '');
    eye.setAttribute('aria-pressed', 'false');
    eye.setAttribute('aria-label', 'إظهار كلمة السر');
    eye.setAttribute('title', 'إظهار كلمة السر');
    eye.innerHTML = PW_EYE;
    wrap.appendChild(eye);
  }
}

/** يظبط شكل الزر ونصه على حالة الخانة الحالية. */
function syncPasswordEye(input) {
  const wrap = input.closest('.password-field');
  const eye = wrap && wrap.querySelector('[data-password-toggle]');
  if (!eye) return;
  const showing = input.type === 'text';
  const label = showing ? 'إخفاء كلمة السر' : 'إظهار كلمة السر';
  eye.classList.toggle('on', showing);
  eye.setAttribute('aria-pressed', String(showing));
  eye.setAttribute('aria-label', label);
  eye.setAttribute('title', label);
  eye.innerHTML = showing ? PW_EYE_OFF : PW_EYE;
}

new MutationObserver((records) => {
  for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) upgradePasswordFields(n);
}).observe(document.body, { subtree: true, childList: true });
upgradePasswordFields(document);
