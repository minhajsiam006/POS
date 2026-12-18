import { api, auth } from '../api.js';
import { setLoading } from '../ui.js';
import { homeFor } from '../layout.js';

const form = document.getElementById('login-form');
const alertBox = document.getElementById('login-alert');
const btn = document.getElementById('login-btn');

function showAlert(msg) {
  alertBox.textContent = msg;
  alertBox.classList.remove('hidden');
}

if (new URLSearchParams(location.search).has('expired')) showAlert('Your session expired. Please sign in again.');

async function checkDesktopSetup() {
  try {
    const response = await fetch('/api/setup/status', { headers: { Accept: 'application/json' } });
    if (response.status === 404) return; // The MySQL web edition has no desktop setup endpoint.
    if (!response.ok) throw new Error('Could not verify the local application setup.');
    const state = await response.json();
    if (!state.initialized) {
      window.location.replace('/setup');
      return;
    }
    if (auth.token && auth.user) window.location.replace(homeFor(auth.user.role));
  } catch (error) {
    showAlert(error.message || 'Could not verify the local application setup.');
  }
}

checkDesktopSetup();

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  alertBox.classList.add('hidden');
  const username = form.username.value.trim();
  const password = form.password.value;
  if (!username || !password) return showAlert('Enter username and password');

  setLoading(btn, true, 'Signing in...');
  try {
    const { token, user } = await api.post('/auth/login', { username, password });
    auth.save(token, user);
    window.location.replace(homeFor(user.role));
  } catch (err) {
    showAlert(err.message);
    setLoading(btn, false);
  }
});
