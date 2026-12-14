// Small UI helpers shared by all pages
let currency = '';
export const setCurrency = (c) => { currency = c || ''; };

export function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const h = escapeHtml;

export function money(n, withSymbol = true) {
  const s = Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return withSymbol ? `${currency}${s}` : s;
}

export const toCents = (v) => Math.round(Number(v || 0) * 100);
export const fromCents = (c) => Math.round(c) / 100;

/** YYYY-MM-DD in the browser's local time */
export function today(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}
export function fmtDate(s, withTime = true) {
  if (!s) return '';
  return withTime ? s.slice(0, 16) : s.slice(0, 10);
}

export function debounce(fn, ms = 300) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------- Toasts ----------------
function toastRoot() {
  let r = document.getElementById('toast-root');
  if (!r) {
    r = document.createElement('div');
    r.id = 'toast-root';
    document.body.appendChild(r);
  }
  r.className = 'no-print fixed right-4 top-4 z-[100] flex w-80 flex-col gap-2';
  return r;
}

const TOAST_STYLES = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  error: 'border-red-200 bg-red-50 text-red-800',
  info: 'border-slate-200 bg-white text-slate-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
};

export function toast(message, type = 'info', ms = 3500) {
  const el = document.createElement('div');
  el.className = `rounded-lg border px-4 py-3 text-sm shadow-lg transition-opacity duration-300 ${TOAST_STYLES[type] || TOAST_STYLES.info}`;
  el.textContent = message;
  toastRoot().appendChild(el);
  setTimeout(() => { el.classList.add('opacity-0'); setTimeout(() => el.remove(), 300); }, ms);
}

export function showError(err) {
  toast(err?.message || 'Something went wrong', 'error', 5000);
}

// ---------------- Confirm dialog ----------------
export function confirmDialog(message, { okText = 'Confirm', danger = false, input = null } = {}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'w-full max-w-md rounded-xl p-0 shadow-xl backdrop:bg-slate-900/50';
    dlg.innerHTML = `
      <form method="dialog" class="p-6">
        <p class="mb-4 text-sm text-slate-700">${h(message)}</p>
        ${input ? `<input name="value" class="input mb-4" placeholder="${h(input)}" required maxlength="255">` : ''}
        <div class="flex justify-end gap-2">
          <button value="cancel" formnovalidate class="btn-secondary">Cancel</button>
          <button value="ok" class="${danger ? 'btn-danger' : 'btn-primary'}">${h(okText)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => {
      const ok = dlg.returnValue === 'ok';
      const val = input ? dlg.querySelector('input').value.trim() : true;
      dlg.remove();
      resolve(ok ? val : false);
    });
    dlg.showModal();
  });
}

/** Read a <form> into a plain object (checkboxes -> boolean) */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value.trim();
  }
  return o;
}

/** Fill a <form> from an object */
export function fillForm(form, data) {
  for (const el of form.elements) {
    if (!el.name || !(el.name in data)) continue;
    if (el.type === 'checkbox') el.checked = Boolean(data[el.name]);
    else el.value = data[el.name] ?? '';
  }
}

/** Simple pager: renders into container and calls onPage(n) */
export function renderPager(container, { page, limit, total }, onPage) {
  const pages = Math.max(1, Math.ceil(total / limit));
  container.innerHTML = `
    <div class="flex items-center justify-between text-sm text-slate-500">
      <span>${total} record(s) - page ${page} of ${pages}</span>
      <div class="flex gap-2">
        <button class="btn-secondary btn-sm" data-p="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Prev</button>
        <button class="btn-secondary btn-sm" data-p="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next</button>
      </div>
    </div>`;
  container.querySelectorAll('button[data-p]').forEach((b) => b.addEventListener('click', () => onPage(Number(b.dataset.p))));
}

export function setLoading(btn, loading, text) {
  if (!btn) return;
  if (loading) {
    btn.dataset.text = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = text || 'Please wait...';
  } else {
    btn.disabled = false;
    if (btn.dataset.text) btn.innerHTML = btn.dataset.text;
  }
}
