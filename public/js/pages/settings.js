import { api, auth } from '../api.js';
import { initPage } from '../layout.js';
import { fillForm, formData, setLoading, showError, toast } from '../ui.js';

await initPage({ page: 'settings', roles: ['admin'], title: 'Settings' });

const el = (id) => document.getElementById(id);
const shopForm = el('shop-form');
const backupPanel = el('backup-panel');
const desktop = window.posDesktop;

async function loadShopSettings() {
  const { data } = await api.get('/settings');
  fillForm(shopForm, data);
}

shopForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = el('save-shop');
  setLoading(button, true, 'Saving...');
  try {
    await api.put('/settings', formData(shopForm));
    toast('Shop settings saved', 'success');
  } catch (error) {
    showError(error);
  } finally {
    setLoading(button, false);
  }
});

await loadShopSettings().catch(showError);

if (desktop) {
  backupPanel.classList.remove('hidden');

  async function loadPrinters() {
    const button = el('refresh-printers');
    button.disabled = true;
    el('printer-status').textContent = 'Checking Windows printers...';
    try {
      const printers = await desktop.getPrinters(auth.token);
      const options = el('installed-printers');
      options.replaceChildren(...printers.map((printer) => {
        const option = document.createElement('option');
        option.value = printer.name;
        option.label = printer.isDefault ? `${printer.displayName} (Default)` : printer.displayName;
        return option;
      }));
      el('printer-status').textContent = printers.length
        ? `${printers.length} printer(s) available`
        : 'No Windows printers were found';
    } catch (error) {
      el('printer-status').textContent = '';
      showError(error);
    } finally {
      button.disabled = false;
    }
  }

  async function loadBackupPreferences() {
    const preferences = await desktop.getBackupPreferences(auth.token);
    el('automatic-backup').checked = preferences.automaticBackupEnabled;
    el('retention-days').value = preferences.backupRetentionDays;
    el('backup-folder').textContent = preferences.backupDestination;
  }

  el('save-backup-preferences').addEventListener('click', async () => {
    try {
      const preferences = await desktop.saveBackupPreferences(auth.token, {
        automaticBackupEnabled: el('automatic-backup').checked,
        backupRetentionDays: Number(el('retention-days').value),
      });
      el('backup-folder').textContent = preferences.backupDestination;
      toast('Backup preferences saved', 'success');
    } catch (error) {
      showError(error);
    }
  });

  el('choose-backup-folder').addEventListener('click', async () => {
    try {
      const result = await desktop.chooseBackupDestination(auth.token);
      if (!result.canceled) el('backup-folder').textContent = result.path;
    } catch (error) {
      showError(error);
    }
  });

  el('refresh-printers').addEventListener('click', loadPrinters);

  for (const [buttonId, printerType] of [
    ['test-invoice-printer', 'invoice'],
    ['test-barcode-printer', 'barcode'],
  ]) {
    el(buttonId).addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await desktop.printTestPage(auth.token, printerType);
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    });
  }

  el('create-backup').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    el('backup-status').textContent = 'Creating and verifying backup...';
    try {
      const result = await desktop.createBackup(auth.token);
      el('backup-status').textContent = `Backup verified: ${result.path}`;
      toast('Backup created and verified', 'success');
    } catch (error) {
      el('backup-status').textContent = '';
      showError(error);
    } finally {
      button.disabled = false;
    }
  });

  el('restore-backup').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await desktop.restoreBackup(auth.token);
      if (!result.canceled) {
        el('backup-status').textContent = `Restored. Safety backup: ${result.safetyBackupPath}`;
      }
    } catch (error) {
      showError(error);
    } finally {
      button.disabled = false;
    }
  });

  loadBackupPreferences().catch(showError);
  loadPrinters();
}
