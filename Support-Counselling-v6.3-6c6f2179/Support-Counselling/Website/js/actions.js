/** معالجة الأزرار والنماذج المشتركة. */
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.dataset.mq !== undefined) {
    clearTimeout(benQuery.m);
    benQuery.m = setTimeout(async () => {
      const v = el.value.trim();
      if (!v) {
        state.bn.mq = [];
      } else {
        const { data } = await benQuery(v).neq('id', state.bn.sel).limit(5);
        state.bn.mq = data || [];
      }
      const x = document.getElementById('mqres');
      if (x)
        x.innerHTML = state.bn.mq
          .map(
            (r) =>
              `<button class="trow" data-f="merge" data-id="${r.id}"><div><b>${esc(r.full_name)}</b> <small>${r.age ?? ''}</small><div class="meta">${esc(r.phones_text)}</div></div></button>`,
          )
          .join('');
    }, 300);
  }
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.name === 'dm') document.getElementById('dn-proof').hidden = el.value !== 'transfer';
  if (el.dataset.rs !== undefined) {
    state.rep.sort = el.value;
    render();
  }
  if (el.dataset.lf) {
    state.log[el.dataset.lf] = el.value;
    loadLog();
  }
});
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-f]');
  if (!el || state.busy) return;
  const a = el.dataset.f,
    id = el.dataset.id,
    g = (x) => document.getElementById(x),
    f = state.fin,
    num = (x) => Number(g(x).value),
    chk = (n) => document.querySelector(`input[name=${n}]:checked`).value;
  if (a === 'ftab') {
    f.tab = el.dataset.v;
    f.alloc = null;
    return ['newdon', 'newexp', 'tr'].includes(f.tab) ? render() : loadFin();
  }
  if (a === 'proof') {
    const { data, error } = await sb.storage.from('proofs').createSignedUrl(el.dataset.p, 120);
    return error ? toast(niceError(error), true) : window.open(data.signedUrl, '_blank');
  }
  if (a === 'void') {
    const r = await askText({ title: 'إلغاء الحركة', label: 'سبب الإلغاء', ok: 'إلغاء الحركة' });
    if (!r) return;
    return act(async () => {
      await rpc('finance', 'void_record', { p_kind: el.dataset.k, p_id: id, p_reason: r });
      return 'اتلغت العملية.';
    }, loadFin);
  }
  if (a === 'alloc') {
    f.alloc = { don: id, rem: +el.dataset.rem, rows: null };
    render();
    const { data } = await bs()
      .from('v_sessions')
      .select('booking_id,beneficiary_name,starts_at,remaining')
      .eq('status', 'attended')
      .gt('remaining', 0)
      .order('starts_at', { ascending: false })
      .limit(40);
    if (f.alloc) f.alloc.rows = data || [];
    return render();
  }
  if (a === 'allocclose') {
    f.alloc = null;
    return render();
  }
  if (a === 'allocpick') {
    const amt = num('al-amt');
    if (!(amt > 0)) return toast('اكتب مبلغ صحيح.', true);
    return act(async () => {
      await rpc('finance', 'allocate_donation', {
        p_donation: f.alloc.don,
        p_booking: el.dataset.bk,
        p_amount: amt,
      });
      f.alloc = null;
      return 'اتخصص التبرع للجلسة.';
    }, loadFin);
  }
  if (a === 'dnsave') {
    const amt = num('dn-amt'),
      m = chk('dm'),
      file = g('dn-file').files[0],
      nm = g('dn-name').value.trim() || null,
      nt = g('dn-note').value.trim() || null;
    if (!(amt > 0)) return toast('اكتب مبلغ صحيح.', true);
    if (m === 'transfer' && !file) return toast('ارفع سكرين شوت التحويل.', true);
    return act(async () => {
      const path = m === 'transfer' ? await upl(file, 'donations') : null;
      await rpc('finance', 'record_donation', {
        p_amount: amt,
        p_method: m,
        p_donor: nm,
        p_proof_path: path,
        p_note: nt,
      });
      f.tab = 'don';
      return 'اتسجل التبرع.';
    }, loadFin);
  }
  if (a === 'exsave') {
    const amt = num('ex-amt'),
      cat = g('ex-cat').value === '__other' ? g('ex-cat2').value.trim() : g('ex-cat').value,
      file = g('ex-file').files[0],
      em = chk('em'),
      desc = g('ex-desc').value.trim() || null,
      dt = g('ex-date2').value;
    if (!(amt > 0)) return toast('اكتب مبلغ صحيح.', true);
    if (!cat) return toast('اكتب التصنيف.', true);
    return act(async () => {
      const path = file ? await upl(file, 'expenses') : null;
      await rpc('finance', 'record_expense', {
        p_category: cat,
        p_amount: amt,
        p_method: em,
        p_description: desc,
        p_receipt_path: path,
        p_spent_on: dt,
      });
      f.tab = 'mov';
      return 'اتسجل المصروف.';
    }, loadFin);
  }
  if (a === 'trsave') {
    const amt = num('tr-amt'),
      fr = g('tr-from').value,
      to = g('tr-to').value,
      nt = g('tr-note').value.trim() || null;
    if (!(amt > 0)) return toast('اكتب مبلغ صحيح.', true);
    if (fr === to) return toast('اختار حسابين مختلفين.', true);
    return act(async () => {
      await rpc('finance', 'record_transfer', {
        p_from_account: fr,
        p_to_account: to,
        p_amount: amt,
        p_note: nt,
      });
      f.tab = 'mov';
      return 'اتنفذ التحويل.';
    }, loadFin);
  }
  if (a === 'merge') {
    const r = (state.bn.mq || []).find((x) => x.id === id);
    if (!r) return;
    const ok = await askConfirm({
      title: 'دمج سجلين',
      message: 'هتدمج «' + state.bn.row.full_name + '» في «' + r.full_name + '». السجل الحالي هيتقفل.',
      ok: 'دمج',
      danger: true,
    });
    if (!ok) return;
    const why = await askText({
      title: 'سبب الدمج',
      label: 'السبب',
      value: 'سجل مكرر',
      ok: 'تنفيذ الدمج',
    });
    if (!why) return;
    return act(async () => {
      await rpc('core', 'merge_beneficiaries', {
        p_from: state.bn.sel,
        p_into: id,
        p_reason: why,
      });
      state.bn.mq = [];
      await openBn(id);
      return 'اتدمج السجل.';
    });
  }
  if (a === 'addexc') {
    const kind = g('ex-kind').value,
      date = g('ex-date').value,
      fr = g('ex-from').value,
      to = g('ex-to').value;
    if (!date) return toast('اختار التاريخ.', true);
    if (kind === 'exception_open' && (!fr || !to || to <= fr))
      return toast('اختار وقت بداية ونهاية صح.', true);
    if (!state.locs.length) return toast('ضيف مكان الأول.', true);
    return dbop(
      cs()
        .from('availability')
        .insert({
          therapist_id: state.edit,
          location_id: state.locs[0].id,
          kind,
          on_date: date,
          start_time: kind === 'exception_open' ? fr : null,
          end_time: kind === 'exception_open' ? to : null,
        }),
      'اتضاف.',
    );
  }
  if (a === 'rmexc')
    return dbop(cs().from('availability').update({ is_active: false }).eq('id', id), 'اتمسح.');
});

/* تثبيت كتطبيق على الموبايل */
try {
  const m = {
    name: 'لوحة المركز',
    short_name: 'المركز',
    lang: 'ar',
    dir: 'rtl',
    display: 'standalone',
    start_url: location.href,
    background_color: '#eef1f6',
    theme_color: '#153e70',
    icons: [
      {
        src:
          'data:image/svg+xml,' +
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#153e70"/><path d="M18 34l9 9 19-22" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          ),
        sizes: '512x512',
        type: 'image/svg+xml',
        purpose: 'any',
      },
    ],
  };
  const l = document.createElement('link');
  l.rel = 'manifest';
  l.href = URL.createObjectURL(
    new Blob([JSON.stringify(m)], { type: 'application/manifest+json' }),
  );
  document.head.appendChild(l);
} catch (_) {}
