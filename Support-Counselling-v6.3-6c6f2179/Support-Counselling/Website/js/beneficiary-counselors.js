/** روابط المتابعة مستقلة عن الحجوزات والمدفوعات. */
async function loadBeneficiaryCounselors(id) {
  const b = state.bn;
  b.counselorLinks = null;
  b.counselorOptions = [];
  try {
    const [links, options] = await Promise.all([
      cs().from('beneficiary_counselors').select('id,therapist_id,therapists(id,full_name,is_active)')
        .eq('beneficiary_id', id).eq('is_active', true),
      cs().from('therapists').select('id,full_name').eq('is_active', true).order('full_name'),
    ]);
    if (links.error || options.error) return;
    b.counselorLinks = links.data || [];
    b.counselorOptions = options.data || [];
  } catch (_) { /* تظهر رسالة المراجعة في الواجهة. */ }
}

function beneficiaryCounselorHtml() {
  const b = state.bn;
  if (b.counselorLinks == null) return '<section class="sec"><p class="meta">تعذر تحميل روابط المشيرين. تأكد من تشغيل تحديث قاعدة البيانات.</p></section>';
  const linked = new Set(b.counselorLinks.map(x => x.therapist_id));
  const list = b.counselorLinks.length ? b.counselorLinks.map(x =>
    `<div class="trow"><b data-user-content>${esc(x.therapists?.full_name || '—')}</b><button class="btn small" data-bc-remove="${esc(x.id)}">إزالة الربط</button></div>`
  ).join('') : '<p class="meta">لم يتم ربط مشير بهذا المستفيد.</p>';
  const options = b.counselorOptions.filter(t => !linked.has(t.id)).map(t =>
    `<option value="${esc(t.id)}" data-user-content>${esc(t.full_name)}</option>`).join('');
  return `<section class="sec"><h3>المشيرون المرتبطون بالمستفيد</h3>${list}<div class="f"><select id="bc-select"><option value="">اختر مشيرًا</option>${options}</select><button class="btn" data-bc-add>ربط المشير</button></div></section>`;
}

document.addEventListener('click', async (event) => {
  const add = event.target.closest('[data-bc-add]');
  const remove = event.target.closest('[data-bc-remove]');
  if ((!add && !remove) || state.busy || !state.bn.sel || state.bn.sel === 'new') return;
  const id = state.bn.sel;
  const therapist = add ? document.getElementById('bc-select')?.value : null;
  if (add && !therapist) return;
  if (remove) {
    const ok = await askConfirm({
      title: 'إزالة الربط',
      message: 'إزالة الربط بهذا المشير؟',
      ok: 'إزالة',
      danger: true,
    });
    if (!ok) return;
  }
  setBusy(true);
  try {
    const query = add
      ? cs().from('beneficiary_counselors').upsert({ beneficiary_id:id, therapist_id:therapist, is_active:true }, { onConflict:'beneficiary_id,therapist_id' })
      : cs().from('beneficiary_counselors').update({ is_active:false }).eq('id', remove.dataset.bcRemove).eq('beneficiary_id', id);
    const { error } = await query;
    if (error) throw error;
    toast(add ? 'تم ربط المشير.' : 'تمت إزالة الربط.');
    await openBn(id);
  } catch (error) { toast(niceError(error), true); }
  finally { setBusy(false); }
});
