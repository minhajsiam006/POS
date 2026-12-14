import { api } from '../api.js';
import { initPage } from '../layout.js';
import { h, money, today, monthStart, toast, showError, debounce, confirmDialog, formData, fillForm, renderPager, setLoading } from '../ui.js';

await initPage({ page: 'expenses', roles: ['admin'], title: 'Expenses' });

const el = (id) => document.getElementById(id);
const rowsEl = el('rows');
const dlg = el('exp-dialog');
const form = el('exp-form');
const catDlg = el('cat-dialog');
let page = 1;
let list = [];
let editing = null;

el('f-from').value = monthStart();
el('f-to').value = today();

async function loadCategories() {
  const { data } = await api.get('/expenses/categories');
  const opts = data.map((c) => `<option value="${c.id}">${h(c.name)}</option>`).join('');
  el('f-cat').innerHTML = `<option value="">All</option>${opts}`;
  form.category_id.innerHTML = `<option value="">- None -</option>${opts}`;
  el('cat-list').innerHTML = data.map((c) => `
    <li class="flex items-center justify-between py-2 text-sm">
      <span>${h(c.name)}</span>
      <button class="text-xs text-red-600 hover:underline" data-del-cat="${c.id}">Delete</button>
    </li>`).join('') || '<li class="py-4 text-center text-sm text-slate-400">No categories</li>';
}

el('cat-btn').addEventListener('click', () => catDlg.showModal());
catDlg.querySelector('[data-close]').addEventListener('click', () => catDlg.close());
el('cat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api.post('/expenses/categories', { name: e.target.name.value.trim() });
    e.target.reset();
    await loadCategories();
    toast('Category added', 'success');
  } catch (err) { showError(err); }
});
el('cat-list').addEventListener('click', async (e) => {
  const id = e.target.dataset.delCat;
  if (!id) return;
  if (!(await confirmDialog('Delete this category?', { danger: true, okText: 'Delete' }))) return;
  try { await api.del(`/expenses/categories/${id}`); await loadCategories(); load(); } catch (err) { showError(err); }
});

async function load() {
  try {
    const res = await api.get('/expenses', {
      search: el('f-search').value.trim(),
      category_id: el('f-cat').value,
      from: el('f-from').value,
      to: el('f-to').value,
      page,
      limit: 25,
    });
    list = res.data;
    el('s-total').textContent = money(res.summary.amount);
    rowsEl.innerHTML = list.length
      ? list.map((x) => `
          <tr class="hover:bg-slate-50">
            <td class="text-xs text-slate-500">${h(x.expense_date)}</td>
            <td><p class="font-medium text-slate-800">${h(x.title)}</p>${x.note ? `<p class="text-xs text-slate-400">${h(x.note)}</p>` : ''}</td>
            <td>${h(x.category_name || '-')}</td>
            <td class="capitalize">${h(x.payment_method)}</td>
            <td class="text-xs text-slate-500">${h(x.reference || '-')}</td>
            <td class="text-right font-semibold text-amber-700">${money(x.amount)}</td>
            <td class="text-right">
              <button class="btn-secondary btn-sm" data-edit="${x.id}">Edit</button>
              <button class="btn-sm btn text-red-600 hover:bg-red-50" data-del="${x.id}">Delete</button>
            </td>
          </tr>`).join('')
      : '<tr><td colspan="7" class="py-10 text-center text-slate-400">No expenses recorded</td></tr>';
    renderPager(el('pager'), res.pagination, (p) => { page = p; load(); });
  } catch (err) { showError(err); }
}

const reload = () => { page = 1; load(); };
el('f-search').addEventListener('input', debounce(reload, 300));
['f-cat', 'f-from', 'f-to'].forEach((id) => el(id).addEventListener('change', reload));

function openDialog(x = null) {
  editing = x;
  form.reset();
  el('exp-title').textContent = x ? 'Edit expense' : 'Add expense';
  if (x) fillForm(form, { ...x, category_id: x.category_id || '' });
  else form.expense_date.value = today();
  dlg.showModal();
  form.title.focus();
}

el('add-btn').addEventListener('click', () => openDialog());
dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());

rowsEl.addEventListener('click', async (e) => {
  const editId = e.target.dataset.edit;
  const delId = e.target.dataset.del;
  if (editId) openDialog(list.find((x) => String(x.id) === editId));
  if (delId) {
    if (!(await confirmDialog('Delete this expense record?', { danger: true, okText: 'Delete' }))) return;
    try { await api.del(`/expenses/${delId}`); toast('Expense deleted', 'success'); load(); } catch (err) { showError(err); }
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(form);
  if (!d.title || !d.amount || !d.expense_date) return toast('Fill in all required fields', 'warning');
  const btn = el('save-btn');
  setLoading(btn, true, 'Saving...');
  try {
    if (editing) { await api.put(`/expenses/${editing.id}`, d); toast('Expense updated', 'success'); }
    else { await api.post('/expenses', d); toast('Expense added', 'success'); }
    dlg.close();
    load();
  } catch (err) { showError(err); } finally { setLoading(btn, false); }
});

await loadCategories();
load();
