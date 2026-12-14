import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, toast, showError, debounce, confirmDialog, formData, fillForm, renderPager, setLoading } from '../ui.js';
import { renderBarcode } from '../barcode.js';
import { onScan, beep } from '../scanner.js';

const { user } = await initPage({ page: 'products', roles: ['admin', 'stock_manager'], title: 'Products' });

const el = (id) => document.getElementById(id);
const rowsEl = el('rows');
const dlg = el('product-dialog');
const form = el('product-form');
const catDlg = el('cat-dialog');
const selected = new Set();
let page = 1;
let products = [];
let categories = [];
let editing = null;

const qs = new URLSearchParams(location.search);
if (qs.get('low_stock') === '1') el('f-low').checked = true;

// ---------- categories ----------
async function loadCategories() {
  const { data } = await api.get('/categories');
  categories = data;
  const opts = data.map((c) => `<option value="${c.id}">${h(c.name)}</option>`).join('');
  el('f-category').innerHTML = `<option value="">All</option>${opts}`;
  form.category_id.innerHTML = `<option value="">- None -</option>${opts}`;
  el('cat-list').innerHTML = data.map((c) => `
    <li class="flex items-center justify-between py-2 text-sm">
      <span>${h(c.name)} <span class="text-xs text-slate-400">(${c.product_count})</span></span>
      ${user.role === 'admin' ? `<button class="text-xs text-red-600 hover:underline" data-del-cat="${c.id}">Delete</button>` : ''}
    </li>`).join('') || '<li class="py-4 text-center text-sm text-slate-400">No categories</li>';
}

el('cat-btn').addEventListener('click', () => catDlg.showModal());
catDlg.querySelector('[data-close]').addEventListener('click', () => catDlg.close());
el('cat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api.post('/categories', { name: e.target.name.value.trim() });
    e.target.reset();
    await loadCategories();
    toast('Category added', 'success');
  } catch (err) { showError(err); }
});
el('cat-list').addEventListener('click', async (e) => {
  const id = e.target.dataset.delCat;
  if (!id) return;
  if (!(await confirmDialog('Delete this category? Products will become uncategorised.', { danger: true, okText: 'Delete' }))) return;
  try { await api.del(`/categories/${id}`); await loadCategories(); load(); } catch (err) { showError(err); }
});

// ---------- list ----------
async function load() {
  try {
    const res = await api.get('/products', {
      search: el('f-search').value.trim(),
      category_id: el('f-category').value,
      status: el('f-status').value,
      low_stock: el('f-low').checked ? 1 : '',
      page,
      limit: 25,
    });
    products = res.data;
    rowsEl.innerHTML = products.length ? products.map((p) => `
      <tr class="hover:bg-slate-50">
        <td><input type="checkbox" data-sel="${p.id}" ${selected.has(p.id) ? 'checked' : ''}></td>
        <td><p class="font-medium text-slate-800">${h(p.name)}</p><p class="text-xs text-slate-400">${h(p.unit)}</p></td>
        <td><p>${h(p.sku)}</p><p class="font-mono text-xs text-slate-400">${h(p.barcode || '-')}</p></td>
        <td>${h(p.category_name || '-')}</td>
        <td class="text-right">${money(p.cost_price)}</td>
        <td class="text-right font-medium">${money(p.selling_price)}</td>
        <td class="text-right font-semibold ${p.stock_quantity <= p.reorder_level ? 'text-red-600' : 'text-slate-800'}">${p.stock_quantity}</td>
        <td>${p.is_active ? '<span class="badge bg-emerald-100 text-emerald-700">Active</span>' : '<span class="badge bg-slate-200 text-slate-600">Inactive</span>'}</td>
        <td class="text-right">
          <button class="btn-secondary btn-sm" data-edit="${p.id}">Edit</button>
          <a class="btn-secondary btn-sm" href="/stock?product_id=${p.id}">History</a>
          ${user.role === 'admin' ? `<button class="btn-sm btn text-red-600 hover:bg-red-50" data-del="${p.id}">Delete</button>` : ''}
        </td>
      </tr>`).join('')
      : '<tr><td colspan="9" class="py-10 text-center text-slate-400">No products found</td></tr>';
    renderPager(el('pager'), res.pagination, (p) => { page = p; load(); });
  } catch (err) { showError(err); }
}

const reload = () => { page = 1; load(); };
el('f-search').addEventListener('input', debounce(reload, 300));
['f-category', 'f-status', 'f-low'].forEach((id) => el(id).addEventListener('change', reload));

// selection for label printing
function updateSel() {
  el('sel-count').textContent = selected.size;
  el('label-btn').disabled = !selected.size;
}
rowsEl.addEventListener('change', (e) => {
  const id = Number(e.target.dataset.sel);
  if (!id) return;
  e.target.checked ? selected.add(id) : selected.delete(id);
  updateSel();
});
el('sel-all').addEventListener('change', (e) => {
  products.forEach((p) => (e.target.checked ? selected.add(p.id) : selected.delete(p.id)));
  load();
  updateSel();
});
el('label-btn').addEventListener('click', () => { location.href = `/labels?ids=${[...selected].join(',')}`; });

rowsEl.addEventListener('click', async (e) => {
  const editId = e.target.dataset.edit;
  const delId = e.target.dataset.del;
  if (editId) openDialog(products.find((p) => String(p.id) === editId));
  if (delId) {
    if (!(await confirmDialog('Delete this product? Products with sales history will be deactivated instead.', { danger: true, okText: 'Delete' }))) return;
    try {
      const r = await api.del(`/products/${delId}`);
      toast(r?.message || 'Deleted', 'success');
      load();
    } catch (err) { showError(err); }
  }
});

// ---------- add / edit dialog ----------
function updatePreview() {
  const code = form.barcode.value.trim();
  const ok = renderBarcode(el('barcode-preview'), code, { height: 45 });
  el('barcode-preview').classList.toggle('hidden', !ok);
  el('barcode-empty').classList.toggle('hidden', ok);
  el('barcode-empty').textContent = code && !ok ? 'Invalid barcode for this format' : 'Barcode preview';
}
function updateMargin() {
  const c = Number(form.cost_price.value || 0);
  const s = Number(form.selling_price.value || 0);
  el('margin-info').textContent = s > 0 ? `Profit per unit: ${money(s - c)} (${(((s - c) / s) * 100).toFixed(1)}% margin)` : '';
}

function openDialog(p = null) {
  editing = p;
  form.reset();
  el('product-title').textContent = p ? `Edit: ${p.name}` : 'Add product';
  el('initial-wrap').classList.toggle('hidden', Boolean(p));
  el('stock-wrap').classList.toggle('hidden', !p);
  if (p) {
    fillForm(form, { ...p, category_id: p.category_id || '' });
    el('current-stock').value = `${p.stock_quantity} ${p.unit}`;
  } else {
    form.is_active.checked = true;
    form.unit.value = 'pcs';
    form.reorder_level.value = 5;
    form.initial_stock.value = 0;
  }
  updatePreview();
  updateMargin();
  dlg.showModal();
  form.name.focus();
}

el('add-btn').addEventListener('click', () => openDialog());
dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
form.barcode.addEventListener('input', updatePreview);
form.cost_price.addEventListener('input', updateMargin);
form.selling_price.addEventListener('input', updateMargin);

el('gen-barcode').addEventListener('click', async () => {
  try {
    const { data } = await api.post('/products/generate-barcode');
    form.barcode.value = data.barcode;
    updatePreview();
  } catch (err) { showError(err); }
});
el('gen-sku').addEventListener('click', () => {
  const prefix = (form.name.value.replace(/[^A-Za-z]/g, '').slice(0, 3) || 'PRD').toUpperCase();
  form.sku.value = `${prefix}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(form);
  if (!d.name || !d.sku || d.cost_price === '' || d.selling_price === '') return toast('Fill in all required fields', 'warning');
  if (Number(d.selling_price) < Number(d.cost_price) && !(await confirmDialog('Selling price is lower than cost price. Save anyway?'))) return;
  const btn = el('save-btn');
  setLoading(btn, true, 'Saving...');
  try {
    if (editing) {
      delete d.initial_stock;
      await api.put(`/products/${editing.id}`, d);
      toast('Product updated', 'success');
    } else {
      await api.post('/products', d);
      toast('Product created', 'success');
    }
    dlg.close();
    load();
    loadCategories();
  } catch (err) { showError(err); } finally { setLoading(btn, false); }
});

// ---------- scanner: fill barcode field in dialog, or find product in list ----------
onScan(async (code) => {
  if (dlg.open) {
    form.barcode.value = code;
    updatePreview();
    beep(true);
    return;
  }
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(code)}`);
    beep(true);
    openDialog(data);
  } catch (err) {
    if (err.status !== 404) return showError(err);
    beep(false);
    if (await confirmDialog(`No product with barcode "${code}". Create a new product with this barcode?`, { okText: 'Create' })) {
      openDialog();
      form.barcode.value = code;
      updatePreview();
    }
  }
});

await loadCategories();
load();
