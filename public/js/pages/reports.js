import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, today, monthStart, showError } from '../ui.js';

await initPage({ page: 'reports', roles: ['admin'], title: 'Reports' });

const el = (id) => document.getElementById(id);
el('r-from').value = monthStart();
el('r-to').value = today();

const card = (label, value, sub, tone = 'text-slate-900') => `
  <div class="card">
    <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">${label}</p>
    <p class="mt-2 text-2xl font-bold ${tone}">${value}</p>
    ${sub ? `<p class="mt-1 text-xs text-slate-400">${sub}</p>` : ''}
  </div>`;

async function load() {
  const from = el('r-from').value;
  const to = el('r-to').value;
  if (!from || !to) return;
  try {
    const [sumRes, dailyRes, topRes, brkRes] = await Promise.all([
      api.get('/reports/summary', { from, to }),
      api.get('/reports/daily', { from, to }),
      api.get('/reports/top-products', { from, to, limit: 15 }),
      api.get('/reports/breakdown', { from, to }),
    ]);

    const s = sumRes.data;
    el('pnl-cards').innerHTML = [
      card('Gross sales', money(s.gross_sales), `${s.sales_count} sale(s) · avg ${money(s.average_sale)}`),
      card('Gross profit', money(s.gross_profit), `COGS: ${money(s.cogs)}`, s.gross_profit >= 0 ? 'text-emerald-600' : 'text-red-600'),
      card('Expenses', money(s.expenses), 'Operating expenses', 'text-amber-600'),
      card('Net profit', money(s.net_profit), 'Gross profit − Expenses', s.net_profit >= 0 ? 'text-emerald-700' : 'text-red-600'),
    ].join('');

    el('pnl-table').innerHTML = `
      <tr><td class="text-slate-600">Subtotal (before invoice discounts)</td><td class="text-right font-medium">${money(s.subtotal)}</td></tr>
      <tr><td class="text-slate-600">Invoice discounts</td><td class="text-right text-red-600">- ${money(s.discounts)}</td></tr>
      <tr><td class="text-slate-600">Tax collected</td><td class="text-right">${money(s.tax)}</td></tr>
      <tr class="bg-slate-50"><td class="font-semibold">Gross sales (incl. tax)</td><td class="text-right font-semibold">${money(s.gross_sales)}</td></tr>
      <tr><td class="text-slate-600">Net sales (excl. tax)</td><td class="text-right font-medium">${money(s.net_sales)}</td></tr>
      <tr><td class="text-slate-600">Cost of goods sold (COGS)</td><td class="text-right text-red-600">- ${money(s.cogs)}</td></tr>
      <tr class="bg-slate-50"><td class="font-semibold">Gross profit</td><td class="text-right font-semibold">${money(s.gross_profit)}</td></tr>
      <tr><td class="text-slate-600">Operating expenses</td><td class="text-right text-amber-700">- ${money(s.expenses)}</td></tr>
      <tr class="bg-slate-50"><td class="text-base font-bold">Net profit</td>
        <td class="text-right text-base font-bold ${s.net_profit >= 0 ? 'text-emerald-700' : 'text-red-600'}">${money(s.net_profit)}</td></tr>
      ${s.void_count ? `<tr><td class="text-xs text-slate-400">Voided sales (excluded)</td><td class="text-right text-xs text-slate-400">${s.void_count} (${money(s.void_total)})</td></tr>` : ''}`;

    const brk = brkRes.data;
    el('b-payments').innerHTML = brk.payments.length
      ? brk.payments.map((x) => `<tr><td class="capitalize">${h(x.payment_method)}</td><td class="text-right">${x.count}</td><td class="text-right font-medium">${money(x.total)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="py-4 text-center text-slate-400">No data</td></tr>';

    el('b-expenses').innerHTML = brk.expenses.length
      ? brk.expenses.map((x) => `<tr><td>${h(x.category)}</td><td class="text-right">${x.count}</td><td class="text-right font-medium text-amber-700">${money(x.total)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="py-4 text-center text-slate-400">No expenses</td></tr>';

    el('b-cashiers').innerHTML = brk.cashiers.length
      ? brk.cashiers.map((x) => `<tr><td>${h(x.cashier)}</td><td class="text-right">${x.count}</td><td class="text-right font-medium">${money(x.total)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="py-4 text-center text-slate-400">No data</td></tr>';

    el('top-products').innerHTML = topRes.data.length
      ? topRes.data.map((p) => `
          <tr><td class="font-medium">${h(p.product_name)}</td><td class="font-mono text-xs text-slate-500">${h(p.sku)}</td>
          <td class="text-right">${p.quantity}</td><td class="text-right font-medium">${money(p.revenue)}</td>
          <td class="text-right ${p.profit >= 0 ? 'text-emerald-600' : 'text-red-600'}">${money(p.profit)}</td></tr>`).join('')
      : '<tr><td colspan="5" class="py-6 text-center text-slate-400">No sales in this period</td></tr>';

    el('daily-rows').innerHTML = dailyRes.data.length
      ? dailyRes.data.map((d) => `
          <tr><td>${h(d.day)}</td><td class="text-right">${d.sales_count}</td>
          <td class="text-right font-medium">${money(d.revenue)}</td>
          <td class="text-right">${money(d.gross_profit)}</td>
          <td class="text-right text-amber-700">${money(d.expenses)}</td>
          <td class="text-right font-semibold ${d.net_profit >= 0 ? 'text-emerald-700' : 'text-red-600'}">${money(d.net_profit)}</td></tr>`).join('')
      : '<tr><td colspan="6" class="py-6 text-center text-slate-400">No activity in this period</td></tr>';
  } catch (err) { showError(err); }
}

document.querySelectorAll('[data-range]').forEach((b) => {
  b.addEventListener('click', () => {
    const r = b.dataset.range;
    el('r-to').value = today();
    if (r === 'today') el('r-from').value = today();
    if (r === '7d') el('r-from').value = today(-6);
    if (r === '30d') el('r-from').value = today(-29);
    if (r === 'month') el('r-from').value = monthStart();
    load();
  });
});

el('r-refresh').addEventListener('click', load);
el('r-print').addEventListener('click', () => window.print());

load();
