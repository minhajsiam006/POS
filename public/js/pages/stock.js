import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, fmtDate, toast, showError, debounce, renderPager, setLoading } from '../ui.js';
import { onScan, beep } from '../scanner.js';

await initPage({ page: 'stock', roles: ['admin', 'stock_manager'], title: 'Stock In / Adjust' });

const el = (id) => document.getElementById(id);
const batchRows = el('batch-rows');
const pSearch = el('p-search');
const pResults = el('p-results');
const mType = el('m-type');
const submitBtn = el('submit-batch');

/** batch: Array<{ id, name, sku, stock, qty, unit_cost }> */
let batch = [];
let histPage = 1;
const qs = new URLSearchParams(location.search);
let filterProductId = qs.get('product_id') || '';

// ---------- batch rendering ----------
function calcDelta(type, qty) {
  return type === 'damage' ? -Math.abs(qty) : qty;
}

function renderBatch() {
  const type = mType.value;
  el('update-cost-wrap').classList.toggle('hidden', type !== 'purchase');
  submitBtn.disabled = !batch.length;

  if (!batch.length) {
    batchRows.innerHTML = '<tr><td colspan="7" class="py-8 text-center text-slate-400">Scan a barcode or search a product above to add items</td></tr>';
    return;
  }

  batchRows.innerHTML = batch.map((it, i) => {
    const delta = calcDelta(type, it.qty);
    const after = it.stock + delta;
    const minAttr = type === 'adjustment' ? '' : 'min="1"';
    return `
      <tr data-i="${i}">
        <td class="font-medium text-slate-800">${h(it.name)}</td>
        <td class="font-mono text-xs text-slate-500">${h(it.sku)}</td>
        <td class="text-right">${it.stock}</td>
        <td><input type="number" step="1" ${minAttr} value="${it.qty}" data-f="qty" class="input py-1 text-right"></td>
        <td><input type="number" step="0.01" min="0" value="${it.unit_cost ?? ''}" data-f="cost" class="input py-1 text-right" placeholder="Optional"></td>
        <td class="text-right font-semibold ${after < 0 ? 'text-red-600' : 'text-emerald-600'}">${after}</td>
        <td class="text-right"><button class="text-slate-400 hover:text-red-600" data-rm="${i}" aria-label="Remove">&times;</button></td>
      </tr>`;
  }).join('');
}

function addProduct(p) {
  const existing = batch.find((b) => b.id === p.id);
  if (existing) {
    existing.qty += 1;
    existing.stock = p.stock_quantity;
  } else {
    batch.unshift({ id: p.id, name: p.name, sku: p.sku, stock: p.stock_quantity, qty: 1, unit_cost: p.cost_price });
  }
  beep(true);
  renderBatch();
}

batchRows.addEventListener('input', (e) => {
  const row = e.target.closest('tr[data-i]');
  if (!row) return;
  const it = batch[Number(row.dataset.i)];
  if (e.target.dataset.f === 'qty') {
    const v = parseInt(e.target.value, 10);
    it.qty = Number.isFinite(v) ? v : 0;
    const after = it.stock + calcDelta(mType.value, it.qty);
    const cell = row.children[5];
    cell.textContent = after;
    cell.className = `text-right font-semibold ${after < 0 ? 'text-red-600' : 'text-emerald-600'}`;
  }
  if (e.target.dataset.f === 'cost') {
    it.unit_cost = e.target.value === '' ? null : Number(e.target.value);
  }
});

batchRows.addEventListener('click', (e) => {
  if (e.target.dataset.rm !== undefined) {
    batch.splice(Number(e.target.dataset.rm), 1);
    renderBatch();
  }
});

mType.addEventListener('change', () => {
  if (mType.value !== 'adjustment') batch.forEach((b) => { if (b.qty < 1) b.qty = Math.abs(b.qty) || 1; });
  renderBatch();
});

el('clear-batch').addEventListener('click', () => { batch = []; renderBatch(); });

// ---------- product search + scanner ----------
const searchProducts = debounce(async () => {
  const q = pSearch.value.trim();
  if (!q) { pResults.classList.add('hidden'); return; }
  try {
    const { data } = await api.get('/products', { search: q, status: 'all', limit: 10 });
    pResults._list = data;
    pResults.innerHTML = data.length
      ? data.map((p) => `
          <button type="button" data-pick="${p.id}" class="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50">
            <span><b>${h(p.name)}</b> <span class="text-xs text-slate-400">${h(p.sku)}</span></span>
            <span class="text-xs text-slate-500">Stock: ${p.stock_quantity}</span>
          </button>`).join('')
      : '<p class="px-3 py-2 text-sm text-slate-400">No matches</p>';
    pResults.classList.remove('hidden');
  } catch (err) { showError(err); }
}, 250);

pSearch.addEventListener('input', searchProducts);
pSearch.addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const q = pSearch.value.trim();
  if (!q) return;
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(q)}`);
    addProduct(data);
    pSearch.value = '';
    pResults.classList.add('hidden');
  } catch {
    if (pResults._list?.length === 1) {
      addProduct(pResults._list[0]);
      pSearch.value = '';
      pResults.classList.add('hidden');
    } else {
      toast('No exact match found', 'warning');
    }
  }
});
pResults.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pick]');
  if (!btn) return;
  const p = (pResults._list || []).find((x) => String(x.id) === btn.dataset.pick);
  if (p) addProduct(p);
  pSearch.value = '';
  pResults.classList.add('hidden');
  pSearch.focus();
});
document.addEventListener('click', (e) => { if (!pResults.contains(e.target) && e.target !== pSearch) pResults.classList.add('hidden'); });

onScan(async (code) => {
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(code)}`);
    addProduct(data);
  } catch (err) {
    beep(false);
    toast(err.status === 404 ? `No product for barcode "${code}"` : err.message, 'error');
  }
});

// ---------- submit batch ----------
submitBtn.addEventListener('click', async () => {
  const type = mType.value;
  const items = batch.filter((b) => b.qty !== 0).map((b) => ({
    product_id: b.id,
    quantity: b.qty,
    unit_cost: b.unit_cost === '' || b.unit_cost == null ? null : Number(b.unit_cost),
  }));
  if (!items.length) return toast('Enter non-zero quantities', 'warning');
  setLoading(submitBtn, true, 'Saving...');
  try {
    const res = await api.post('/stock/adjust', {
      type,
      note: el('m-note').value.trim(),
      update_cost: el('m-update-cost').checked,
      items,
    });
    toast(res.message, 'success');
    batch = [];
    el('m-note').value = '';
    renderBatch();
    histPage = 1;
    loadHistory();
  } catch (err) {
    showError(err);
  } finally {
    setLoading(submitBtn, false);
    submitBtn.disabled = !batch.length;
  }
});

// ---------- movement history ----------
const BADGE = {
  initial: 'bg-slate-100 text-slate-700',
  purchase: 'bg-emerald-100 text-emerald-700',
  return: 'bg-sky-100 text-sky-700',
  sale: 'bg-indigo-100 text-indigo-700',
  adjustment: 'bg-amber-100 text-amber-700',
  damage: 'bg-red-100 text-red-700',
  void: 'bg-purple-100 text-purple-700',
};

async function loadHistory() {
  try {
    const res = await api.get('/stock/movements', {
      product_id: filterProductId,
      type: el('h-type').value,
      from: el('h-from').value,
      to: el('h-to').value,
      page: histPage,
      limit: 30,
    });
    el('hist-rows').innerHTML = res.data.length
      ? res.data.map((m) => `
          <tr>
            <td class="text-xs text-slate-500">${fmtDate(m.created_at)}</td>
            <td><span class="font-medium">${h(m.product_name)}</span> <span class="text-xs text-slate-400">${h(m.sku)}</span></td>
            <td><span class="badge ${BADGE[m.type] || ''}">${h(m.type)}</span></td>
            <td class="text-right font-semibold ${m.quantity >= 0 ? 'text-emerald-600' : 'text-red-600'}">${m.quantity > 0 ? '+' : ''}${m.quantity}</td>
            <td class="text-right text-xs text-slate-500">${m.stock_before} &rarr; <b class="text-slate-800">${m.stock_after}</b></td>
            <td class="text-xs">${h(m.user_name || '-')}</td>
            <td class="text-xs text-slate-500">
              ${m.invoice_no ? `<a href="/invoice?id=${m.sale_id}" target="_blank" class="text-brand-600 hover:underline">${h(m.invoice_no)}</a> ` : ''}
              ${h(m.note || '')}
              ${m.unit_cost != null && m.type === 'purchase' ? `<span class="text-slate-400">(${money(m.unit_cost)})</span>` : ''}
            </td>
          </tr>`).join('')
      : '<tr><td colspan="7" class="py-8 text-center text-slate-400">No stock movements found</td></tr>';
    renderPager(el('hist-pager'), res.pagination, (p) => { histPage = p; loadHistory(); });
  } catch (err) { showError(err); }
}

['h-type', 'h-from', 'h-to'].forEach((id) => el(id).addEventListener('change', () => { histPage = 1; loadHistory(); }));
el('h-reset').addEventListener('click', () => {
  filterProductId = '';
  el('h-type').value = '';
  el('h-from').value = '';
  el('h-to').value = '';
  histPage = 1;
  loadHistory();
});

renderBatch();
loadHistory();
