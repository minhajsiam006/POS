import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, fmtDate, showError } from '../ui.js';

const { user } = await initPage({ page: 'dashboard', roles: ['admin', 'stock_manager'], title: 'Dashboard' });

const kpi = (label, value, tone) => `
  <div class="card">
    <p class="text-xs font-semibold uppercase tracking-wide text-slate-500">${label}</p>
    <p class="mt-2 text-2xl font-bold ${tone}">${value}</p>
  </div>`;

try {
  const { data } = await api.get('/reports/dashboard');
  const t = data.today;
  const inv = data.inventory;
  const cards = [];
  if (user.role === 'admin') {
    cards.push(kpi("Today's revenue", money(t.revenue), 'text-slate-900'));
    cards.push(kpi("Today's sales", t.sales_count, 'text-slate-900'));
    cards.push(kpi('Gross profit (today)', money(t.gross_profit), t.gross_profit >= 0 ? 'text-emerald-600' : 'text-red-600'));
    cards.push(kpi('Expenses (today)', money(t.expenses), 'text-amber-600'));
    cards.push(kpi('Active products', inv.product_count, 'text-slate-900'));
    cards.push(kpi('Stock value (cost)', money(inv.stock_value), 'text-slate-900'));
  } else {
    cards.push(kpi("Today's sales", t.sales_count, 'text-slate-900'));
    cards.push(kpi('Active products', inv.product_count, 'text-slate-900'));
  }
  cards.push(kpi('Low-stock items', inv.low_stock_count, inv.low_stock_count ? 'text-red-600' : 'text-emerald-600'));
  document.getElementById('kpis').innerHTML = cards.join('');

  document.getElementById('low-stock').innerHTML = data.low_stock.length
    ? data.low_stock.map((p) => `
        <tr><td class="font-medium">${h(p.name)}</td><td class="text-slate-500">${h(p.sku)}</td>
        <td class="text-right font-semibold ${p.stock_quantity === 0 ? 'text-red-600' : 'text-amber-600'}">${p.stock_quantity}</td>
        <td class="text-right">${p.reorder_level}</td></tr>`).join('')
    : '<tr><td colspan="4" class="py-6 text-center text-slate-400">All products are well stocked</td></tr>';

  if (user.role === 'admin') {
    document.getElementById('recent-sales').innerHTML = data.recent_sales.length
      ? data.recent_sales.map((s) => `
          <tr><td><a class="text-brand-600 hover:underline" href="/invoice?id=${s.id}" target="_blank">${h(s.invoice_no)}</a>
            ${s.status === 'void' ? '<span class="badge ml-1 bg-red-100 text-red-700">void</span>' : ''}</td>
          <td>${h(s.cashier_name)}</td><td class="text-slate-500">${fmtDate(s.created_at)}</td>
          <td class="text-right font-medium">${money(s.total)}</td></tr>`).join('')
      : '<tr><td colspan="4" class="py-6 text-center text-slate-400">No sales yet</td></tr>';
  } else {
    document.getElementById('recent-card').classList.add('hidden');
  }
} catch (err) {
  showError(err);
}
