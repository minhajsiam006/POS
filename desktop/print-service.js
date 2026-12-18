'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROUTE_ROLES = {
  '/invoice': ['admin', 'cashier'],
  '/labels': ['admin', 'stock_manager'],
  '/printer-test': ['admin'],
};

function getWindowsPrinters({
  spawnImpl = spawn,
  timeoutMs = 8000,
  tempDirectory = os.tmpdir(),
  windowsRoot = process.env.WINDIR || 'C:\\Windows',
} = {}) {
  if (typeof spawnImpl !== 'function') {
    throw new TypeError('A process execution function is required');
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError('Printer enumeration timeout must be a positive integer');
  }
  if (typeof tempDirectory !== 'string' || !path.isAbsolute(tempDirectory)) {
    throw new TypeError('The temporary directory must be an absolute path');
  }
  if (typeof windowsRoot !== 'string' || !path.isAbsolute(windowsRoot)) {
    throw new TypeError('The Windows system directory must be an absolute path');
  }

  const executable = path.join(
    windowsRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const command = '$printers = @(Get-CimInstance -ClassName Win32_Printer'
    + ' | Select-Object Name, Default);'
    + '$json = ConvertTo-Json -InputObject $printers -Compress;'
    + '[IO.File]::WriteAllText($env:POS_PRINTERS_RESULT_FILE, $json,'
    + ' [Text.UTF8Encoding]::new($false))';
  return new Promise((resolve, reject) => {
    const outputDirectory = fs.mkdtempSync(path.join(tempDirectory, 'pos-printers-'));
    const outputPath = path.join(outputDirectory, 'printers.json');
    let child;
    try {
      child = spawnImpl(executable, [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        command,
      ], {
        env: { ...process.env, POS_PRINTERS_RESULT_FILE: outputPath },
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch (error) {
      fs.rmSync(outputDirectory, { recursive: true, force: true });
      reject(new Error(`Could not start Windows printer enumeration: ${error.message}`));
      return;
    }

    let settled = false;
    const cleanup = () => fs.rmSync(outputDirectory, { recursive: true, force: true });
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(
        'Printer enumeration timed out. Check that the Windows Print Spooler and printer drivers are available.'
      ));
    }, timeoutMs);
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try {
        cleanup();
      } catch (cleanupError) {
        reject(new Error(
          `Could not enumerate Windows printers: ${error.message}; temporary data cleanup failed: ${cleanupError.message}`
        ));
        return;
      }
      reject(new Error(`Could not start Windows printer enumeration: ${error.message}`));
    });
    child.once('exit', (code, signal) => {
      if (settled) {
        cleanup();
        return;
      }
      settled = true;
      clearTimeout(timeout);
      let printers;
      let failure;
      try {
        if (code !== 0) {
          throw new Error(`Windows printer enumeration failed (exit ${code}, signal ${signal || 'none'})`);
        }
        const output = fs.existsSync(outputPath)
          ? fs.readFileSync(outputPath, 'utf8').replace(/^\uFEFF/, '').trim()
          : '';
        let entries;
        try {
          entries = output ? JSON.parse(output) : [];
        } catch (parseError) {
          throw new Error(
            `Windows printer enumeration returned invalid data: ${parseError.message}`
          );
        }
        if (entries === null) entries = [];
        if (!Array.isArray(entries)) entries = [entries];
        if (!entries.every((entry) => entry
          && typeof entry.Name === 'string'
          && entry.Name.length > 0
          && typeof entry.Default === 'boolean')) {
          throw new Error('Windows printer enumeration returned invalid data');
        }
        printers = entries.map((entry) => ({
          name: entry.Name,
          displayName: entry.Name,
          isDefault: entry.Default,
        }));
      } catch (error) {
        failure = error;
      }
      try {
        cleanup();
      } catch (cleanupError) {
        failure = failure
          ? new Error(`${failure.message}; temporary data cleanup failed: ${cleanupError.message}`)
          : cleanupError;
      }
      if (failure) reject(failure);
      else resolve(printers);
    });
  });
}

function createPrintOptions({ pathname, role, settings, printOptions, printers }) {
  const allowedRoles = ROUTE_ROLES[pathname];
  if (!allowedRoles || !allowedRoles.includes(role)) {
    throw new Error('You are not allowed to print this document');
  }
  if (!printOptions || typeof printOptions !== 'object' || Array.isArray(printOptions)
    || typeof printOptions.silent !== 'boolean') {
    throw new Error('Print options are invalid');
  }

  let pageSize;
  if (printOptions.pageSize === 'A4') {
    pageSize = 'A4';
  } else if (printOptions.pageSize !== undefined && printOptions.pageSize !== null) {
    if (typeof printOptions.pageSize !== 'object' || Array.isArray(printOptions.pageSize)) {
      throw new Error('Print paper dimensions are invalid');
    }
    const width = Number(printOptions.pageSize.width);
    const height = Number(printOptions.pageSize.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)
      || width < 20 || width > 300 || height < 20 || height > 2000) {
      throw new Error('Print paper dimensions are invalid');
    }
    pageSize = { width: Math.round(width * 1000), height: Math.round(height * 1000) };
  }

  const printerType = pathname === '/printer-test'
    ? printOptions.printerType
    : pathname === '/invoice' ? 'invoice' : 'barcode';
  if (!['invoice', 'barcode'].includes(printerType)) {
    throw new Error('Printer type is invalid');
  }
  const printerName = printerType === 'invoice' ? settings.defaultPrinter : settings.barcodePrinter;
  if (printerName != null && typeof printerName !== 'string') {
    throw new Error('The configured printer name is invalid');
  }
  if (!Array.isArray(printers)) throw new Error('Windows printer enumeration is unavailable');
  if (printerName && !printers.some((printer) => printer.name === printerName)) {
    throw new Error(`The configured printer is not available: ${printerName}`);
  }
  const options = {
    silent: printOptions.silent,
    printBackground: true,
    margins: { marginType: printOptions.pageSize === 'A4' ? 'default' : 'none' },
  };
  if (printerName) options.deviceName = printerName;
  if (pageSize) options.pageSize = pageSize;
  return options;
}

module.exports = { createPrintOptions, getWindowsPrinters };
