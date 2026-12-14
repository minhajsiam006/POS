import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, toCents, fromCents, toast, showError, debounce, confirmDialog, setLoading } from '../ui.js';
import { onScan, beep } from '../scanner.js';
import { printInvoice } from '../print.js';

const { settings } = await initPage({ page: 'pos', roles: ['admin', 'cashier'], title: 'POS / Checkout' });

const CART_KEY = 'pos_cart_v1';
const el = (id) => document.getElementById(id);
const search = el('pos-search');
const grid = el('product-grid');
const cartBox = el('cart-items');
const discountType = el('discount-type');
const discountValue = el('discount-value');
const taxRate = el('tax-rate');
const payMethod = el('pay-method');
const amountPaid = el('amount-paid');
const checkoutBtn = el('checkout-btn');
const doneDialog = el('done-dialog');

/** cart: Array<{ id, name, sku, price, stock, qty, discount }> */
let cart = [];
let lastSale = null;

// ---------- persistence (survives accidental refresh) ----------
function saveCart() {
  localStorage.setItem(CART_KEY, JSON.stringify({ cart, discountType: discountType.value, discountValue: discountValue.value, taxRate: taxRate.value }));
}
function loadCart() {
  try {
    const s = JSON.parse(localStorage.getItem(CART_KEY) || 'null');
    if (s) {
      cart = s.cart || [];
      discountType.value = s.discountType || 'none';
      discountValue.value = s.discountValue || 0;
      taxRate.value = s.taxRate ?? settings.defaultTaxRate;
      return;
    }
  } catch { /* ignore */ }
  taxRate.value = settings.defaultTaxRate;
}

// ---------- totals (same integer-cent math as the server) ----------
function totals() {
  let subtotalC = 0;
  for (const it of cart) subtotalC += toCents(it.price) * it.qty - toCents(it.discount || 0);
  let discountC = 0;
  const dv = Number(discountValue.value || 0);
  if (discountType.value === 'percent') discountC = Math.round((subtotalC * Math.min(dv, 100)) / 100);
  if (discountType.value === 'fixed') discountC = Math.min(toCents(dv), subtotalC);
  const taxC = Math.round(((subtotalC - discountC) * Number(taxRate.value || 0)) / 100);
  const totalC = subtotalC - discountC + taxC;
  return { subtotalC, discountC, taxC, totalC };
}

// ---------- rendering ----------
function renderCart() {
  // keep line discounts valid if quantity was reduced
  cart.forEach((it) => {
    const max = fromCents(toCents(it.price) * it.qty);
    if (it.discount > max) it.discount = max;
  });
  el('cart-count').textContent = cart.reduce((a, b) => a + b.qty, 0);
  if (!cart.length) {
    cartBox.innerHTML = `<div class="flex h-full flex-col items-center justify-center p-8 text-center text-sm text-slate-400">
      <p>Cart is empty</p><p class="mt-1">Scan a barcode or pick a product</p></div>`;
  } else {
    cartBox.innerHTML = cart.map((it, i) => `
      <div class="px-4 py-3" data-i="${i}">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="truncate text-sm font-medium text-slate-800">${h(it.name)}</p>
            <p class="text-xs text-slate-400">${h(it.sku)} &middot; ${money(it.price)} &middot; stock ${it.stock}</p>
          </div>
          <button class="text-slate-400 hover:text-red-600" data-act="remove" aria-label="Remove">
            <svg class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M6 18L18 6M6 6l12 12"/></svg>
          </button>
        </div>
        <div class="mt-2 flex items-center justify-between gap-2">
          <div class="flex items-center">
            <button class="h-8 w-8 rounded-l-lg border border-slate-300 hover:bg-slate-50" data-act="dec">-</button>
            <input class="h-8 w-14 border-y border-slate-300 text-center text-sm focus:outline-none" data-act="qty" type="number" min="1" value="${it.qty}">
            <button class="h-8 w-8 rounded-r-lg border border-slate-300 hover:bg-slate-50" data-act="inc">+</button>
          </div>
          <label class="flex items-center gap-1 text-xs text-slate-500">Disc
            <input class="h-8 w-20 rounded-lg border border-slate-300 px-2 text-right text-sm" data-act="disc" type="number" min="0" step="0.01" value="${it.discount || ''}" placeholder="0.00">
          </label>
          <span class="w-24 text-right text-sm font-semibold">${money(fromCents(toCents(it.price) * it.qty - toCents(it.discount || 0)))}</span>
        </div>
      </div>`).join('');
  }
  renderTotals();
  saveCart();
}

function renderTotals() {
  const t = totals();
  el('t-subtotal').textContent = money(fromCents(t.subtotalC));
  el('t-discount').textContent = `- ${money(fromCents(t.discountC))}`;
  el('t-tax').textContent = money(fromCents(t.taxC));
  el('t-total').textContent = money(fromCents(t.totalC));
  discountValue.disabled = discountType.value === 'none';

  const paidC = amountPaid.value === '' ? t.totalC : toCents(amountPaid.value);
  const changeC = paidC - t.totalC;
  el('t-change').textContent = money(fromCents(Math.max(0, changeC)));
  el('t-change').className = changeC < 0 ? 'font-semibold text-red-600' : 'font-semibold text-emerald-600';
  checkoutBtn.disabled = !cart.length || (payMethod.value === 'cash' && changeC < 0);

  // quick cash buttons: exact + rounded-up notes
  const total = fromCents(t.totalC);
  const opts = new Set([total]);
  [10, 50, 100, 500, 1000].forEach((n) => { if (total > 0) opts.add(Math.ceil(total / n) * n); });
  el('quick-cash').innerHTML = cart.length && payMethod.value === 'cash'
    ? [...opts].slice(0, 5).map((v) => `<button type="button" class="btn-secondary btn-sm" data-cash="${v}">${money(v)}</button>`).join('')
    : '';
}

// ---------- cart operations ----------
function addToCart(p, qty = 1) {
  if (p.stock_quantity <= 0) { beep(false); toast(`"${p.name}" is out of stock`, 'error'); return; }
  const existing = cart.find((c) => c.id === p.id);
  const newQty = (existing?.qty || 0) + qty;
  if (newQty > p.stock_quantity) { beep(false); toast(`Only ${p.stock_quantity} of "${p.name}" in stock`, 'warning'); return; }
  if (existing) {
    existing.qty = newQty;
    existing.stock = p.stock_quantity;
    existing.price = p.selling_price;
    cart.splice(cart.indexOf(existing), 1);
    cart.unshift(existing); // bring to top
  } else {
    cart.unshift({ id: p.id, name: p.name, sku: p.sku, price: p.selling_price, stock: p.stock_quantity, qty, discount: 0 });
  }
  beep(true);
  renderCart();
}

async function addByCode(code) {
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(code)}`);
    if (!data.is_active) throw new Error(`"${data.name}" is inactive`);
    addToCart(data);
  } catch (err) {
    beep(false);
    toast(err.status === 404 ? `No product for barcode "${code}"` : err.message, 'error');
  }
}

cartBox.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  const row = e.target.closest('[data-i]');
  if (!btn || !row) return;
  const it = cart[Number(row.dataset.i)];
  if (btn.dataset.act === 'remove') cart.splice(Number(row.dataset.i), 1);
  if (btn.dataset.act === 'inc') {
    if (it.qty + 1 > it.stock) return toast(`Only ${it.stock} in stock`, 'warning');
    it.qty += 1;
  }
  if (btn.dataset.act === 'dec') it.qty = Math.max(1, it.qty - 1);
  if (['remove', 'inc', 'dec'].includes(btn.dataset.act)) renderCart();
});

cartBox.addEventListener('change', (e) => {
  const input = e.target;
  const row = input.closest('[data-i]');
  if (!row) return;
  const it = cart[Number(row.dataset.i)];
  if (input.dataset.act === 'qty') {
    let q = parseInt(input.value, 10);
    if (!Number.isFinite(q) || q < 1) q = 1;
    if (q > it.stock) { toast(`Only ${it.stock} in stock`, 'warning'); q = it.stock; }
    it.qty = q;
  }
  if (input.dataset.act === 'disc') {
    const max = fromCents(toCents(it.price) * it.qty);
    let d = Math.max(0, Number(input.value || 0));
    if (d > max) { toast('Line discount cannot exceed line total', 'warning'); d = max; }
    it.discount = d;
  }
  renderCart();
});

el('clear-cart').addEventListener('click', async () => {
  if (cart.length && await confirmDialog('Clear all items from the cart?', { okText: 'Clear', danger: true })) resetSale();
});

[discountType, discountValue, taxRate].forEach((x) => x.addEventListener('input', () => { renderTotals(); saveCart(); }));
payMethod.addEventListener('change', () => {
  if (payMethod.value !== 'cash') amountPaid.value = '';
  renderTotals();
});
amountPaid.addEventListener('input', renderTotals);
el('quick-cash').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cash]');
  if (b) { amountPaid.value = b.dataset.cash; renderTotals(); }
});

// ---------- product grid / search ----------
async function loadCategories() {
  try {
    const { data } = await api.get('/categories');
    el('cat-filter').insertAdjacentHTML('beforeend', data.map((c) => `<option value="${c.id}">${h(c.name)}</option>`).join(''));
  } catch { /* non-critical */ }
}

let searchAbort;
async function loadProducts() {
  searchAbort?.abort();
  searchAbort = new AbortController();
  try {
    const res = await api('/products', {
      params: { search: search.value.trim(), category_id: el('cat-filter').value, limit: 40 },
      signal: searchAbort.signal,
    });
    grid.innerHTML = res.data.length ? res.data.map((p) => `
      <button class="flex flex-col rounded-xl border border-slate-200 bg-white p-3 text-left shadow-sm transition hover:border-brand-500 hover:shadow ${p.stock_quantity <= 0 ? 'opacity-50' : ''}" data-pid="${p.id}">
        <span class="line-clamp-2 text-sm font-medium text-slate-800">${h(p.name)}</span>
        <span class="mt-1 text-xs text-slate-400">${h(p.sku)}</span>
        <span class="mt-auto flex items-end justify-between pt-2">
          <span class="font-semibold text-brand-700">${money(p.selling_price)}</span>
          <span class="text-xs ${p.stock_quantity <= p.reorder_level ? 'text-red-600' : 'text-slate-500'}">${p.stock_quantity} ${h(p.unit)}</span>
        </span>
      </button>`).join('')
      : '<p class="col-span-full py-10 text-center text-sm text-slate-400">No products found</p>';
    grid._products = new Map(res.data.map((p) => [String(p.id), p]));
  } catch (err) {
    if (err.name !== 'AbortError') showError(err);
  }
}

grid.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pid]');
  if (b) { addToCart(grid._products.get(b.dataset.pid)); search.focus(); }
});
search.addEventListener('input', debounce(loadProducts, 250));
el('cat-filter').addEventListener('change', loadProducts);

// Manual fallback: Enter in the search box = exact barcode/SKU lookup, else add single match
search.addEventListener('keydown', async (e) => {
  if (e.key === 'Escape') { search.value = ''; loadProducts(); }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const q = search.value.trim();
  if (!q) return;
  try {
    const { data } = await api.get(`/products/lookup/${encodeURIComponent(q)}`);
    addToCart(data);
    search.value = '';
    loadProducts();
  } catch {
    const list = grid._products ? [...grid._products.values()] : [];
    if (list.length === 1) { addToCart(list[0]); search.value = ''; loadProducts(); } else if (!list.length) { beep(false); toast('No matching product', 'warning'); }
  }
});

// Hardware scanner: works no matter which element has focus
onScan((code) => {
  if (doneDialog.open) return;
  addByCode(code);
});

// ---------- checkout ----------
async function checkout() {
  if (!cart.length || checkoutBtn.disabled) return;
  setLoading(checkoutBtn, true, 'Processing...');
  try {
    const payload = {
      items: cart.map((c) => ({ product_id: c.id, quantity: c.qty, discount: Number(c.discount || 0) })),
      discount_type: discountType.value,
      discount_value: Number(discountValue.value || 0),
      tax_rate: Number(taxRate.value || 0),
      payment_method: payMethod.value,
      amount_paid: amountPaid.value === '' ? null : Number(amountPaid.value),
      customer_name: el('cust-name').value.trim(),
      customer_phone: el('cust-phone').value.trim(),
    };
    const { data } = await api.post('/sales', payload);
    lastSale = data;
    el('done-invoice').textContent = `${data.invoice_no} - Total ${money(data.total)}`;
    el('done-change').textContent = money(data.change_due);
    doneDialog.showModal();
    el('new-sale-btn').focus();
    if (el('auto-print').checked) printInvoice(data.id, Number(el('paper-width').value));
    resetSale();
    loadProducts(); // refresh stock numbers
  } catch (err) {
    beep(false);
    showError(err);
  } finally {
    setLoading(checkoutBtn, false);
    renderTotals();
  }
}

function resetSale() {
  cart = [];
  discountType.value = 'none';
  discountValue.value = 0;
  taxRate.value = settings.defaultTaxRate;
  amountPaid.value = '';
  payMethod.value = 'cash';
  el('cust-name').value = '';
  el('cust-phone').value = '';
  renderCart();
}

checkoutBtn.addEventListener('click', checkout);
el('print-btn').addEventListener('click', () => lastSale && printInvoice(lastSale.id, Number(el('paper-width').value)));
el('new-sale-btn').addEventListener('click', () => doneDialog.close());
doneDialog.addEventListener('close', () => search.focus());

// printer prefs
el('paper-width').value = localStorage.getItem('pos_paper') || String(settings.receiptWidth);
el('auto-print').checked = localStorage.getItem('pos_autoprint') === '1';
el('paper-width').addEventListener('change', (e) => localStorage.setItem('pos_paper', e.target.value));
el('auto-print').addEventListener('change', (e) => localStorage.setItem('pos_autoprint', e.target.checked ? '1' : '0'));

// keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.key === 'F2') { e.preventDefault(); search.focus(); search.select(); }
  if (e.key === 'F8') { e.preventDefault(); discountType.focus(); }
  if (e.key === 'F9') { e.preventDefault(); checkout(); }
});

loadCart();
renderCart();
loadCategories();
loadProducts();
search.focus();
