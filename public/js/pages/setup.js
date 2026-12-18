import { api } from '../api.js';
import { setLoading } from '../ui.js';

const form = document.getElementById('setup-form');
const alertBox = document.getElementById('setup-alert');
const button = document.getElementById('setup-btn');

function showAlert(message) {
  alertBox.textContent = message;
  alertBox.classList.remove('hidden');
}

async function checkSetup() {
  try {
    const response = await fetch('/api/setup/status', { headers: { Accept: 'application/json' } });
    if (response.status === 404) {
      showAlert('Initial setup is only available in the Windows desktop edition.');
      button.disabled = true;
      return;
    }
    if (!response.ok) throw new Error('Could not verify the local application setup.');
    const state = await response.json();
    if (state.initialized) window.location.replace('/');
  } catch (error) {
    showAlert(error.message || 'Could not verify the local application setup.');
    button.disabled = true;
  }
}

checkSetup();

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  alertBox.classList.add('hidden');
  if (form.adminPassword.value !== form.confirmPassword.value) {
    showAlert('The passwords do not match.');
    return;
  }

  const body = Object.fromEntries(new FormData(form));
  delete body.confirmPassword;
  body.defaultTaxRate = Number(body.defaultTaxRate);
  body.receiptWidth = Number(body.receiptWidth);
  setLoading(button, true, 'Creating administrator...');
  try {
    await api.post('/setup/initialize', body);
    window.location.replace('/');
  } catch (error) {
    showAlert(error.message);
    setLoading(button, false);
  }
});
