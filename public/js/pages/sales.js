import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, fmtDate, today, monthStart, toast, showError, debounce, confirmDialog, renderPager } from '../ui.js';
import { printInvoice } from '../print.js';

const { user, settings } = await initPage({ page: 'sales', roles: ['admin', 'cashier'], title: 'Sales & Invoices' });

const el = (id) => document.getElementById(id);
const rowsEl = el('rows');
let page = 1;

el('f-from').value = monthStart();
el('f-to').value = today();

async function load() {
  try {
    const res = await api.get('/sales', {
      search: el('f-search').value.trim(),
      from: el('f-from').value,
      to: el('f-to').value,
      status: el('f-status').value,
      page,
      limit: 25,
    });
    el('s-revenue').textContent = money(res.summary.revenue);
    rowsEl.innerHTML = res.data.length
      ? res.data.map((s) => `
          <tr class="hover:bg-slate-50">
            <td class="font-mono text-xs font-semibold"><a href="/invoice?id=${s.id}" target="_blank" class="text-brand-600 hover:underline">${h(s.invoice_no)}</a></td>
            <td class="text-xs text-slate-500">${fmtDate(s.created_at)}</td>
            <td>${h(s.cashier_name)}</td>
            <td>${h(s.customer_name || '-')}</td>
            <td class="text-right">${s.item_count || 0}</td>
            <td class="capitalize">${h(s.payment_method)}</td>
            <td class="text-right font-semibold">${money(s.total)}</td>
            <td>${s.status === 'void'
              ? '<span class="badge bg-red-100 text-red-700">Void</span>'
              : '<span class="badge bg-emerald-100 text-emerald-700">Completed</span>'}</td>
            <td class="text-right">
              <button class="btn-secondary btn-sm" data-print="${s.id}">Print</button>
              <a class="btn-secondary btn-sm" href="/invoice?id=${s.id}" target="_blank">View</a>
              ${user.role === 'admin' && s.status === 'completed'
                ? `<button class="btn-sm btn text-red-600 hover:bg-red-50" data-void="${s.id}" data-inv="${h(s.invoice_no)}">Void</button>`
                : ''}
            </td>
          </tr>`).join('')
      : '<tr><td colspan="9" class="py-10 text-center text-slate-400">No sales found</td></tr>';
    renderPager(el('pager'), res.pagination, (p) => { page = p; load(); });
  } catch (err) { showError(err); }
}

const reload = () => { page = 1; load(); };
el('f-search').addEventListener('input', debounce(reload, 300));
['f-from', 'f-to', 'f-status'].forEach((id) => el(id).addEventListener('change', reload));

rowsEl.addEventListener('click', async (e) => {
  const printId = e.target.dataset.print;
  const voidId = e.target.dataset.void;
  if (printId) {
    const w = Number(localStorage.getItem('pos_paper') || settings.receiptWidth);
    printInvoice(printId, w);
  }
  if (voidId) {
    const reason = await confirmDialog(
      `Void invoice ${e.target.dataset.inv}? All items will be returned to stock.`,
      { okText: 'Void sale', danger: true, input: 'Reason for voiding (required)' }
    );
    if (!reason) return;
    try {
      await api.post(`/sales/${voidId}/void`, { reason });
      toast('Sale voided and stock restored', 'success');
      load();
    } catch (err) { showError(err); }
  }
});

load();
