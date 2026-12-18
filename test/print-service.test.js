'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createPrintOptions, getWindowsPrinters } = require('../desktop/print-service');

const printers = [
  { name: 'Receipt Printer' },
  { name: 'Label Printer' },
];

test('invoice print options use the configured printer and validated roll dimensions', () => {
  assert.deepEqual(createPrintOptions({
    pathname: '/invoice',
    role: 'cashier',
    settings: { defaultPrinter: 'Receipt Printer' },
    printOptions: { silent: true, pageSize: { width: 58, height: 145 } },
    printers,
  }), {
    silent: true,
    printBackground: true,
    margins: { marginType: 'none' },
    deviceName: 'Receipt Printer',
    pageSize: { width: 58000, height: 145000 },
  });
});

test('label printing supports A4 and its separately configured printer', () => {
  assert.deepEqual(createPrintOptions({
    pathname: '/labels',
    role: 'stock_manager',
    settings: { barcodePrinter: 'Label Printer' },
    printOptions: { silent: false, pageSize: 'A4' },
    printers,
  }), {
    silent: false,
    printBackground: true,
    margins: { marginType: 'default' },
    deviceName: 'Label Printer',
    pageSize: 'A4',
  });
});

test('administrator printer tests select the requested printer without exposing OS settings', () => {
  assert.deepEqual(createPrintOptions({
    pathname: '/printer-test',
    role: 'admin',
    settings: { defaultPrinter: 'Receipt Printer', barcodePrinter: 'Label Printer' },
    printOptions: {
      silent: true,
      pageSize: { width: 50, height: 25 },
      printerType: 'barcode',
    },
    printers,
  }), {
    silent: true,
    printBackground: true,
    margins: { marginType: 'none' },
    deviceName: 'Label Printer',
    pageSize: { width: 50000, height: 25000 },
  });
});

test('printer configuration rejects unauthorized routes, unavailable devices, and invalid dimensions', () => {
  const input = {
    pathname: '/labels',
    role: 'cashier',
    settings: {},
    printOptions: { silent: false },
    printers,
  };
  assert.throws(() => createPrintOptions(input), /not allowed/);
  assert.throws(() => createPrintOptions({
    ...input,
    role: 'admin',
    settings: { barcodePrinter: 'Missing Printer' },
  }), /not available/);
  assert.throws(() => createPrintOptions({
    ...input,
    role: 'admin',
    printOptions: { silent: true, pageSize: { width: 5, height: 30 } },
  }), /dimensions are invalid/);
});

test('Windows printer discovery uses a bounded child process and normalizes its results', async () => {
  let commandArguments;
  const discoveredPrinters = await getWindowsPrinters({
    windowsRoot: 'C:\\Windows',
    timeoutMs: 50,
    spawnImpl: (executable, args, options) => {
      commandArguments = { executable, args, options };
      fs.writeFileSync(options.env.POS_PRINTERS_RESULT_FILE, JSON.stringify([
        { Name: 'Receipt Printer', Default: true },
        { Name: 'Label Printer', Default: false },
      ]));
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0, null));
      return child;
    },
  });
  assert.deepEqual(discoveredPrinters, [
    { name: 'Receipt Printer', displayName: 'Receipt Printer', isDefault: true },
    { name: 'Label Printer', displayName: 'Label Printer', isDefault: false },
  ]);
  assert.equal(
    commandArguments.executable,
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  );
  assert.equal(commandArguments.options.windowsHide, true);
  assert.equal(commandArguments.options.stdio, 'ignore');

  assert.deepEqual(await getWindowsPrinters({
    spawnImpl: (_executable, _args, options) => {
      fs.writeFileSync(options.env.POS_PRINTERS_RESULT_FILE, '[]');
      const child = new EventEmitter();
      process.nextTick(() => child.emit('exit', 0, null));
      return child;
    },
  }), []);
});

test('Windows printer discovery reports timeouts and rejects malformed results', async () => {
  await assert.rejects(
    getWindowsPrinters({
      timeoutMs: 10,
      spawnImpl: () => {
        const child = new EventEmitter();
        child.kill = () => process.nextTick(() => child.emit('exit', null, 'SIGTERM'));
        return child;
      },
    }),
    /Printer enumeration timed out/
  );
  await assert.rejects(
    getWindowsPrinters({
      spawnImpl: (_executable, _args, options) => {
        fs.writeFileSync(options.env.POS_PRINTERS_RESULT_FILE, 'not json');
        const child = new EventEmitter();
        process.nextTick(() => child.emit('exit', 0, null));
        return child;
      },
    }),
    /returned invalid data/
  );
  await assert.rejects(
    getWindowsPrinters({
      spawnImpl: (_executable, _args, options) => {
        fs.writeFileSync(options.env.POS_PRINTERS_RESULT_FILE, '[{}]');
        const child = new EventEmitter();
        process.nextTick(() => child.emit('exit', 0, null));
        return child;
      },
    }),
    /returned invalid data/
  );
  assert.throws(() => getWindowsPrinters({ timeoutMs: 0 }), /positive integer/);
});
