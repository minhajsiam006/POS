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

// Already logged in? go straight to the right home page
if (auth.token && auth.user) window.location.replace(homeFor(auth.user.role));

if (new URLSearchParams(location.search).has('expired')) showAlert('Your session expired. Please sign in again.');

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
