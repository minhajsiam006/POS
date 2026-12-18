import { api, auth } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, toast, showError, debounce } from '../ui.js';
import { renderBarcode } from '../barcode.js';
import { onScan, beep } from '../scanner.js';

const { settings } = await initPage({ page: 'labels', roles: ['admin', 'stock_manager'], title: 'Barcode Labels' });

const PRESETS = {
  'thermal-50x25': { mode: 'thermal', w: 50, h: 25, bcHeight: 28, bcWidth: 1.2, fontSize: 9 },
  'thermal-40x30': { mode: 'thermal', w: 40, h: 30, bcHeight: 32, bcWidth: 1.1, fontSize: 9 },
  'thermal-58x40': { mode: 'thermal', w: 58, h: 40, bcHeight: 44, bcWidth: 1.5, fontSize: 11 },
  'a4-3x8':        { mode: 'a4', cols: 3, w: 63, h: 33, bcHeight: 36, bcWidth: 1.4, fontSize: 10 },
  'a4-4x10':       { mode: 'a4', cols: 4, w: 48, h: 26, bcHeight: 28, bcWidth: 1.1, fontSize: 9 },
};

const el = (id) => document.getElementById(id);
const pSearch = el('p-search');
const pResults = el('p-results');
const queueRows = el('queue-rows');
const sheet = el('label-sheet');
const presetSel = el('preset');

/** queue: Array<{ product, copies }> */
let queue = [];

function applyPageStyle(p) {
  let st = document.getElementById('label-page-style');
  if (!st) {
    st = document.createElement('style');
    st.id = 'label-page-style';
    document.head.appendChild(st);
  }
  st.textContent = p.mode === 'thermal'
    ? `@page { size: ${p.w}mm ${p.h}mm; margin: 0; }`
    : `@page { size: A4 portrait; margin: 8mm; }`;
}

function selectedPreset() {
  if (presetSel.value !== 'custom') return PRESETS[presetSel.value] || PRESETS['thermal-50x25'];
  const width = Number(el('label-width').value);
  const height = Number(el('label-height').value);
  if (!Number.isFinite(width) || width < 20 || width > 300
    || !Number.isFinite(height) || height < 20 || height > 2000) return null;
  return {
    mode: 'thermal',
    w: width,
    h: height,
    bcHeight: Math.max(10, Math.min(60, height - 12)),
    bcWidth: Math.max(0.7, Math.min(1.5, width / 40)),
    fontSize: Math.max(7, Math.min(11, Math.floor(height / 4))),
  };
}

function renderQueue() {
  const total = queue.reduce((a, b) => a + b.copies, 0);
  el('total-labels').textContent = total;
  el('print-btn').disabled = total === 0;

  queueRows.innerHTML = queue.length
    ? queue.map((it, i) => `
        <tr data-i="${i}">
          <td class="font-medium">${h(it.product.name)}</td>
          <td class="font-mono text-xs text-slate-500">${h(it.product.barcode || it.product.sku)}</td>
          <td class="text-right">${money(it.product.selling_price)}</td>
          <td><input type="number" min="1" max="500" value="${it.copies}" data-copies class="input py-1 text-right"></td>
          <td class="text-right"><button class="text-slate-400 hover:text-red-600" data-rm="${i}">&times;</button></td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="py-6 text-center text-slate-400">Add products above or select them from the Products page</td></tr>';

  renderSheet();
}

function renderSheet() {
  const p = selectedPreset();
  el('label-size-error').textContent = p ? '' : 'Enter a label width from 20-300mm and height from 20-2000mm.';
  if (!p) {
    sheet.innerHTML = '';
    el('print-btn').disabled = true;
    return;
  }
  applyPageStyle(p);

  const showShop = el('opt-shop').checked;
  const showName = el('opt-name').checked;
  const showPrice = el('opt-price').checked;

  sheet.className = `label-sheet ${p.mode === 'thermal' ? 'sheet-thermal' : 'sheet-a4'}`;
  sheet.style.gridTemplateColumns = p.mode === 'a4' ? `repeat(${p.cols}, ${p.w}mm)` : '';
  sheet.innerHTML = '';

  const frag = document.createDocumentFragment();
  for (const it of queue) {
    const code = it.product.barcode || it.product.sku;
    for (let n = 0; n < it.copies; n++) {
      const div = document.createElement('div');
      div.className = 'b-label';
      div.style.width = `${p.w}mm`;
      div.style.height = `${p.h}mm`;
      div.innerHTML = `
        ${showShop ? `<div class="l-shop">${h(settings.name)}</div>` : ''}
        ${showName ? `<div class="l-name">${h(it.product.name)}</div>` : ''}
        <svg></svg>
        ${showPrice ? `<div class="l-price">${money(it.product.selling_price)}</div>` : ''}`;
      const svg = div.querySelector('svg');
      renderBarcode(svg, code, { width: p.bcWidth, height: p.bcHeight, fontSize: p.fontSize, margin: 0 });
      frag.appendChild(div);
    }
  }
  sheet.appendChild(frag);
  el('print-btn').disabled = queue.length === 0;
}

async function printLabels() {
  const preset = selectedPreset();
  if (!preset) {
    showError(new Error('Enter valid custom label dimensions before printing'));
    return;
  }
  if (!window.posDesktop) {
    window.print();
    return;
  }
  const pageSize = preset.mode === 'a4' ? 'A4' : { width: preset.w, height: preset.h };
  try {
    await window.posDesktop.printCurrentPage(auth.token, { silent: false, pageSize });
  } catch (error) {
    showError(error);
  }
}

function addProduct(prod, copies = 1) {
  const existing = queue.find((q) => q.product.id === prod.id);
  if (existing) existing.copies += copies;
  else queue.push({ product: prod, copies });
  renderQueue();
}

queueRows.addEventListener('input', (e) => {
  if (!e.target.hasAttribute('data-copies')) return;
  const i = Number(e.target.closest('tr').dataset.i);
  const v = Math.min(500, Math.max(1, parseInt(e.target.value, 10) || 1));
  queue[i].copies = v;
  el('total-labels').textContent = queue.reduce((a, b) => a + b.copies, 0);
  renderSheet();
});
queueRows.addEventListener('click', (e) => {
  if (e.target.dataset.rm !== undefined) {
    queue.splice(Number(e.target.dataset.rm), 1);
    renderQueue();
  }
});

el('preset').addEventListener('change', () => {
  const custom = presetSel.value === 'custom';
  el('custom-size').classList.toggle('hidden', !custom);
  el('custom-size').classList.toggle('grid', custom);
  renderQueue();
});
['label-width', 'label-height'].forEach((id) => el(id).addEventListener('input', renderQueue));
['opt-shop', 'opt-name', 'opt-price'].forEach((id) => el(id).addEventListener('change', renderSheet));
el('clear-btn').addEventListener('click', () => { queue = []; renderQueue(); });
el('print-btn').addEventListener('click', printLabels);

// ---------- search & scanner ----------
pSearch.addEventListener('input', debounce(async () => {
  const q = pSearch.value.trim();
  if (!q) { pResults.classList.add('hidden'); return; }
  try {
    const { data } = await api.get('/products', { search: q, status: 'all', limit: 10 });
    pResults._list = data;
    pResults.innerHTML = data.length
      ? data.map((p) => `
          <button type="button" data-pick="${p.id}" class="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50">
            <span><b>${h(p.name)}</b> <span class="text-xs text-slate-400">${h(p.barcode || p.sku)}</span></span>
            <span class="text-xs text-slate-500">${money(p.selling_price)}</span>
          </button>`).join('')
      : '<p class="px-3 py-2 text-sm text-slate-400">No matches</p>';
    pResults.classList.remove('hidden');
  } catch (err) { showError(err); }
}, 250));

pResults.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  if (!b) return;
  const p = (pResults._list || []).find((x) => String(x.id) === b.dataset.pick);
  if (p) addProduct(p, 1);
  pSearch.value = '';
  pResults.classList.add('hidden');
});
document.addEventListener('click', (e) => { if (!pResults.contains(e.target) && e.target !== pSearch) pResults.classList.add('hidden'); });

onScan(async (code) => {
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(code)}`);
    beep(true);
    addProduct(data, 1);
  } catch {
    beep(false);
    toast(`No product for barcode "${code}"`, 'error');
  }
});

// Pre-load products passed from Products page (?ids=1,2,3)
const ids = (new URLSearchParams(location.search).get('ids') || '')
  .split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0);
if (ids.length) {
  const loaded = await Promise.allSettled(ids.map((id) => api.get(`/products/${id}`)));
  loaded.forEach((r) => { if (r.status === 'fulfilled') addProduct(r.value.data, Math.max(1, Math.min(20, r.value.data.stock_quantity || 1))); });
} else {
  renderQueue();
}
