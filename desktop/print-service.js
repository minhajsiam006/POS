'use strict';

const ROUTE_ROLES = {
  '/invoice': ['admin', 'cashier'],
  '/labels': ['admin', 'stock_manager'],
  '/printer-test': ['admin'],
};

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

module.exports = { createPrintOptions };
