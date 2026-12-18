// Shared app shell: auth guard, role-based sidebar, topbar, change-password.
import { api, auth } from './api.js';
import { h, setCurrency, toast, showError, formData } from './ui.js';

const ICONS = {
  dashboard: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6',
  pos: 'M3 3h2l.4 2M7 13h10l4-8H5.4M7 13L5.4 5M7 13l-2.3 2.3c-.6.6-.2 1.7.7 1.7H17m0 0a2 2 0 100 4 2 2 0 000-4zm-8 2a2 2 0 11-4 0 2 2 0 014 0z',
  sales: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  products: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4',
  stock: 'M4 7v10c0 2 1 3 3 3h10c2 0 3-1 3-3V7M4 7c0-2 1-3 3-3h10c2 0 3 1 3 3M4 7h16M10 11h4',
  labels: 'M7 7h.01M7 3h5c.5 0 1 .2 1.4.6l7 7a2 2 0 010 2.8l-7 7a2 2 0 01-2.8 0l-7-7A2 2 0 013 12V7a4 4 0 014-4z',
  expenses: 'M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z',
  reports: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z',
  users: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z',
  settings: 'M12 8a4 4 0 100 8 4 4 0 000-8zm8 4a8 8 0 01-.1 1.3l1.5 1.2-1.5 2.6-1.8-.7a8 8 0 01-2.2 1.3l-.3 1.9h-3l-.3-1.9a8 8 0 01-2.2-1.3l-1.8.7-1.5-2.6 1.5-1.2a8 8 0 010-2.6L6.8 9.5l1.5-2.6 1.8.7a8 8 0 012.2-1.3l.3-1.9h3l.3 1.9a8 8 0 012.2 1.3l1.8-.7 1.5 2.6-1.5 1.2A8 8 0 0120 12z',
};

export const NAV = [
  { key: 'dashboard', label: 'Dashboard', href: '/dashboard', roles: ['admin', 'stock_manager'] },
  { key: 'pos', label: 'POS / Checkout', href: '/pos', roles: ['admin', 'cashier'] },
  { key: 'sales', label: 'Sales & Invoices', href: '/sales', roles: ['admin', 'cashier'] },
  { key: 'products', label: 'Products', href: '/products', roles: ['admin', 'stock_manager'] },
  { key: 'stock', label: 'Stock In / Adjust', href: '/stock', roles: ['admin', 'stock_manager'] },
  { key: 'labels', label: 'Barcode Labels', href: '/labels', roles: ['admin', 'stock_manager'] },
  { key: 'expenses', label: 'Expenses', href: '/expenses', roles: ['admin'] },
  { key: 'reports', label: 'Reports', href: '/reports', roles: ['admin'] },
  { key: 'users', label: 'Users', href: '/users', roles: ['admin'] },
  { key: 'settings', label: 'Settings', href: '/settings', roles: ['admin'] },
];

export const ROLE_LABEL = { admin: 'Admin', cashier: 'Cashier', stock_manager: 'Stock Manager' };

export function homeFor(role) {
  return role === 'cashier' ? '/pos' : '/dashboard';
}

const icon = (k) => `<svg class="h-5 w-5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="${ICONS[k]}"/></svg>`;

/**
 * Call at the top of every protected page.
 * @param {{ page: string, roles?: string[], title?: string }} opts
 * @returns {Promise<{ user: object, settings: object }>}
 */
export async function initPage({ page, roles, title }) {
  if (!auth.token) {
    window.location.href = '/';
    throw new Error('redirect');
  }
  let user = auth.user;
  if (!user || (roles && !roles.includes(user.role))) {
    // refresh from server in case role changed
    const me = await api.get('/auth/me');
    user = me.user;
    auth.save(null, user);
  }
  if (roles && !roles.includes(user.role)) {
    window.location.href = homeFor(user.role);
    throw new Error('redirect');
  }

  const settings = (await api.get('/settings')).data;
  setCurrency(settings.currency);
  if (title) document.title = `${title} - ${settings.name}`;
  renderShell(page, user, settings, title);
  // background revalidation of the session/role
  api.get('/auth/me').then((r) => auth.save(null, r.user)).catch(() => {});
  return { user, settings };
}

function renderShell(page, user, settings, title) {
  const sidebar = document.getElementById('sidebar');
  if (sidebar) {
    const links = NAV.filter((n) => n.roles.includes(user.role))
      .map((n) => `<a href="${n.href}" class="nav-link ${n.key === page ? 'active' : ''}">${icon(n.key)}<span>${n.label}</span></a>`)
      .join('');
    sidebar.innerHTML = `
      <div class="flex h-16 items-center gap-2 border-b border-slate-800 px-5">
        <div class="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 font-bold text-white">P</div>
        <span class="truncate font-semibold text-white">${h(settings.name)}</span>
      </div>
      <nav class="flex-1 space-y-1 overflow-y-auto p-3">${links}</nav>
      <div class="border-t border-slate-800 p-3 text-xs text-slate-500">POS &amp; Inventory v1.0</div>`;
  }

  const topbar = document.getElementById('topbar');
  if (topbar) {
    topbar.innerHTML = `
      <div class="flex items-center gap-3">
        <button id="menu-btn" class="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Menu">
          <svg class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16"/></svg>
        </button>
        <h1 class="text-lg font-semibold text-slate-800">${h(title || '')}</h1>
      </div>
      <div class="relative">
        <button id="user-btn" class="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100">
          <span class="flex h-8 w-8 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700">${h(user.name.charAt(0).toUpperCase())}</span>
          <span class="hidden text-left sm:block">
            <span class="block text-sm font-medium text-slate-800">${h(user.name)}</span>
            <span class="block text-xs text-slate-500">${ROLE_LABEL[user.role] || user.role}</span>
          </span>
        </button>
        <div id="user-menu" class="absolute right-0 z-30 mt-2 hidden w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <button id="pw-btn" class="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">Change password</button>
          <button id="logout-btn" class="block w-full px-4 py-2 text-left text-sm text-red-600 hover:bg-slate-50">Log out</button>
        </div>
      </div>`;

    const menu = document.getElementById('user-menu');
    document.getElementById('user-btn').addEventListener('click', (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); });
    document.addEventListener('click', () => menu.classList.add('hidden'));
    document.getElementById('logout-btn').addEventListener('click', () => auth.logout());
    document.getElementById('pw-btn').addEventListener('click', openPasswordDialog);
    document.getElementById('menu-btn').addEventListener('click', () => {
      if (!sidebar) return;
      const open = sidebar.classList.toggle('mobile-open');
      sidebar.classList.toggle('hidden', !open);
      ['fixed', 'inset-y-0', 'left-0', 'z-40', 'flex', 'flex-col'].forEach((c) => sidebar.classList.toggle(c, open));
    });
  }
}

function openPasswordDialog() {
  const dlg = document.createElement('dialog');
  dlg.className = 'w-full max-w-sm rounded-xl p-0 shadow-xl backdrop:bg-slate-900/50';
  dlg.innerHTML = `
    <form class="space-y-4 p-6">
      <h2 class="text-lg font-semibold">Change password</h2>
      <div><label class="label">Current password</label><input type="password" name="currentPassword" class="input" required autocomplete="current-password"></div>
      <div><label class="label">New password</label><input type="password" name="newPassword" class="input" required minlength="8" autocomplete="new-password">
        <p class="mt-1 text-xs text-slate-500">Min 8 characters, at least one letter and one number.</p></div>
      <div class="flex justify-end gap-2">
        <button type="button" data-close class="btn-secondary">Cancel</button>
        <button class="btn-primary">Update</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await api.post('/auth/change-password', formData(e.target));
      auth.save(r.token);
      toast('Password updated', 'success');
      dlg.close();
    } catch (err) { showError(err); }
  });
  dlg.showModal();
}
