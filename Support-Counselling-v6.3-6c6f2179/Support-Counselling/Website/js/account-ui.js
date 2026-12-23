/** أدوات الحساب التي تستخدم جلسة Supabase الحالية. */
document.addEventListener('click', (event) => {
  const toggle = event.target.closest('[data-password-toggle]');
  if (toggle) {
    const wrap = toggle.closest('.password-field');
    const input = wrap && wrap.querySelector('input');
    if (!input) return;
    const showing = input.type === 'password';
    input.type = showing ? 'text' : 'password';
    syncPasswordEye(input);
    input.focus({ preventScroll: true });
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch (_) {}
    return;
  }
  if (!event.target.closest('[data-account-action="password"]') || !state.user) return;
  if (document.querySelector('#password-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'password-dialog';
  dialog.className = 'account-dialog';
  dialog.innerHTML = `<form>
    <div class="section-title"><h2>تغيير كلمة السر</h2><button type="button" class="outline-btn" data-close>إغلاق</button></div>
    <label>كلمة السر الحالية<input name="current" type="password" autocomplete="current-password" required dir="ltr"></label>
    <label>كلمة السر الجديدة<input name="next" type="password" autocomplete="new-password" minlength="8" required dir="ltr"></label>
    <label>تأكيد كلمة السر<input name="confirm" type="password" autocomplete="new-password" required dir="ltr"></label>
    <p class="err" role="alert"></p><button class="btn main" type="submit">حفظ كلمة السر</button>
  </form>`;
  document.body.append(dialog);
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    const errorBox = dialog.querySelector('.err');
    const submit = dialog.querySelector('[type="submit"]');
    if (form.get('next') !== form.get('confirm')) {
      errorBox.textContent = 'كلمتا السر غير متطابقتين.';
      return;
    }
    submit.disabled = true;
    errorBox.textContent = '';
    try {
      const verify = await sb.auth.signInWithPassword({
        email: state.user.email, password: form.get('current')
      });
      if (verify.error) throw verify.error;
      const result = await sb.auth.updateUser({ password: form.get('next') });
      if (result.error) throw result.error;
      dialog.close();
      toast('تم تغيير كلمة السر.');
    } catch (error) {
      errorBox.textContent = niceError(error);
    } finally {
      submit.disabled = false;
    }
  };
  dialog.showModal();
});
