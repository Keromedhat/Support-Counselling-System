/** أرشفة السجلات بصلاحيات تتحقق منها قاعدة البيانات. */
async function loadArchivePermissions() {
  state.archivePermissions = { counselors: false, beneficiaries: false };
  try {
    const permissions = await rpc('core', 'my_archive_permissions');
    if (permissions) state.archivePermissions = permissions;
  } catch (_) {
    // يظل الزر مخفيًا إذا لم يثبت تحديث قاعدة البيانات أو تعذر تحميل الصلاحية.
  }
}

const canArchiveAny = () => Boolean(state.archivePermissions?.counselors || state.archivePermissions?.beneficiaries);
function archiveButton(kind, id) {
  if (!state.archivePermissions?.[kind]) return '';
  const label = kind === 'counselors' ? 'إزالة المشير من القوائم' : 'إزالة المستفيد من القوائم';
  return `<button type="button" class="outline-btn" data-archive-kind="${kind}" data-archive-id="${esc(id)}">${label}</button>`;
}

async function changeArchive(kind, id, archived) {
  if (!state.archivePermissions?.[kind] || state.busy) return false;
  if (archived) {
    const ok = await askConfirm({
      title: 'إزالة من القوائم',
      message:
        'ستظل الحجوزات والحسابات السابقة محفوظة، والحجوزات الحالية لن تُلغى تلقائيًا.',
      ok: 'إزالة من القوائم',
      danger: true,
    });
    if (!ok) return false;
  }
  setBusy(true);
  try {
    await rpc('core', 'set_record_archived', { p_kind: kind, p_id: id, p_archived: archived });
    toast(archived ? 'تمت الإزالة من القوائم.' : 'تمت استعادة السجل.');
    if (archived) {
      state.edit = null;
      state.cDetail = null;
      state.bn.sel = null;
      state.view = kind === 'counselors' ? 'th' : 'ben';
      if (kind === 'counselors') await loadTh();
      else await loadBn();
    }
    return true;
  } catch (error) {
    toast(niceError(error), true);
    return false;
  } finally {
    setBusy(false);
    renderKeep();
  }
}

async function showArchiveList() {
  if (!canArchiveAny() || document.querySelector('#archive-dialog')) return;
  const dialog = document.createElement('dialog');
  dialog.id = 'archive-dialog';
  dialog.className = 'account-dialog';
  dialog.innerHTML = '<div class="section-title"><h2>السجلات المؤرشفة</h2><button class="outline-btn" data-archive-close>إغلاق</button></div><div data-archive-content>جارٍ التحميل</div>';
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  async function refresh() {
    const content = dialog.querySelector('[data-archive-content]');
    try {
      const rows = await rpc('core', 'list_archived_records');
      content.innerHTML = rows?.length ? rows.map((r) =>
        `<div class="permission-row"><span data-user-content>${esc(r.full_name)}</span><button class="outline-btn" data-restore-kind="${esc(r.kind)}" data-restore-id="${esc(r.id)}">استعادة</button></div>`
      ).join('') : '<p>لا توجد سجلات مؤرشفة.</p>';
    } catch (error) {
      content.textContent = niceError(error);
    }
  }
  dialog.addEventListener('click', async (event) => {
    if (event.target.closest('[data-archive-close]')) return dialog.close();
    const button = event.target.closest('[data-restore-kind]');
    if (!button) return;
    button.disabled = true;
    const ok = await changeArchive(button.dataset.restoreKind, button.dataset.restoreId, false);
    if (ok) await refresh();
    else button.disabled = false;
  });
  await refresh();
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-archive-kind]');
  if (button) return changeArchive(button.dataset.archiveKind, button.dataset.archiveId, true);
  if (event.target.closest('[data-archive-list]')) return showArchiveList();
});
