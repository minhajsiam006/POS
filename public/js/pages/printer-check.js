import { api, auth } from '../api.js';
import { h } from '../ui.js';

async function runPrinterCheck() {
  const params = new URLSearchParams(location.search);
  const printerType = params.get('type');
  if (!['invoice', 'barcode'].includes(printerType)) {
    throw new Error('Printer test type is invalid');
  }
  const { data: shop } = await api.get('/settings');
  const output = document.getElementById('test-output');
  let pageSize;
  if (printerType === 'invoice') {
    const width = Number(shop.receiptWidth) === 58 ? 58 : 80;
    pageSize = { width, height: 55 };
    output.style.width = `${width}mm`;
    output.innerHTML = `
      <div class="center">
        <h2>${h(shop.name)}</h2>
        <p>POS printer test</p>
        <hr>
        <p>Receipt printer and ${width}mm paper are responding.</p>
        <p class="muted">${new Date().toLocaleString()}</p>
        <p>${h(shop.receiptFooter || 'Thank you!')}</p>
      </div>`;
  } else {
    pageSize = { width: 50, height: 25 };
    output.style.width = '50mm';
    output.style.height = '25mm';
    output.style.padding = '1mm';
    output.innerHTML = `
      <div class="center">
        <div>${h(shop.name)}</div>
        <svg id="test-barcode" class="barcode"></svg>
        <div>123456789012</div>
      </div>`;
    window.JsBarcode('#test-barcode', '123456789012', {
      format: 'CODE128',
      width: 1.1,
      height: 14,
      fontSize: 9,
      margin: 0,
    });
  }
  const style = document.createElement('style');
  style.textContent = `@page { size: ${pageSize.width}mm ${pageSize.height}mm; margin: 0; }`;
  document.head.appendChild(style);
  if (!window.posDesktop) {
    window.print();
    return;
  }
  await window.posDesktop.printCurrentPage(auth.token, {
    silent: true,
    pageSize,
    printerType,
  });
}

runPrinterCheck().catch(async (error) => {
  const message = error.message || 'The printer test could not be completed';
  document.getElementById('test-status').textContent = message;
  if (window.posDesktop) {
    try {
      await window.posDesktop.reportPrintFailure(auth.token, message);
    } catch (reportError) {
      document.getElementById('test-status').textContent = reportError.message || message;
    }
  }
});
