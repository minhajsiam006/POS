import { api } from '../api.js';
import { initPage, ROLE_LABEL } from '../layout.js';
import { h, fmtDate, toast, showError, formData, fillForm, setLoading } from '../ui.js';

await initPage({ page: 'users', roles: ['admin'], title: 'Users' });

const el = (id) => document.getElementById(id);
const rowsEl = el('rows');
const dlg = el('user-dialog');
const form = el('user-form');
let users = [];
let editing = null;

async function load() {
  try {
    const { data } = await api.get('/users');
    users = data;
    rowsEl.innerHTML = users.map((u) => `
      <tr class="hover:bg-slate-50">
        <td class="font-medium text-slate-800">${h(u.name)}</td>
        <td class="font-mono text-xs">${h(u.username)}</td>
        <td class="text-slate-500">${h(u.email || '-')}</td>
        <td><span class="badge bg-indigo-100 text-indigo-700">${ROLE_LABEL[u.role] || u.role}</span></td>
        <td>${u.is_active
          ? '<span class="badge bg-emerald-100 text-emerald-700">Active</span>'
          : '<span class="badge bg-slate-200 text-slate-600">Disabled</span>'}</td>
        <td class="text-xs text-slate-500">${u.last_login_at ? fmtDate(u.last_login_at) : 'Never'}</td>
        <td class="text-right"><button class="btn-secondary btn-sm" data-edit="${u.id}">Edit</button></td>
      </tr>`).join('');
  } catch (err) { showError(err); }
}

function openDialog(u = null) {
  editing = u;
  form.reset();
  el('u-title').textContent = u ? `Edit: ${u.username}` : 'Add user';
  el('u-username-wrap').classList.toggle('hidden', Boolean(u));
  el('u-active-wrap').classList.toggle('hidden', !u);
  el('u-active-wrap').classList.toggle('flex', Boolean(u));
  el('u-pw-label').textContent = u ? 'New password (leave blank to keep)' : 'Password *';
  form.password.required = !u;
  if (u) fillForm(form, { ...u, password: '' });
  else form.is_active.checked = true;
  dlg.showModal();
  form.name.focus();
}

el('add-btn').addEventListener('click', () => openDialog());
dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
rowsEl.addEventListener('click', (e) => {
  const id = e.target.dataset.edit;
  if (id) openDialog(users.find((u) => String(u.id) === id));
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = formData(form);
  if (!d.name || (!editing && (!d.username || !d.password))) return toast('Fill in all required fields', 'warning');
  const btn = el('save-btn');
  setLoading(btn, true, 'Saving...');
  try {
    if (editing) {
      delete d.username;
      if (!d.password) delete d.password;
      await api.put(`/users/${editing.id}`, d);
      toast('User updated', 'success');
    } else {
      await api.post('/users', d);
      toast('User created', 'success');
    }
    dlg.close();
    load();
  } catch (err) { showError(err); } finally { setLoading(btn, false); }
});

load();
