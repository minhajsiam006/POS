import { api, auth } from '../api.js';
import { h, money, setCurrency } from '../ui.js';

const params = new URLSearchParams(location.search);
const id = params.get('id');
const autoprint = params.get('autoprint') === '1';
const embed = params.get('embed') === '1';
const receipt = document.getElementById('receipt');
const widthSel = document.getElementById('width');
let printPageSize = null;

if (embed) document.getElementById('toolbar').remove();
if (!auth.token) location.href = '/';

const PAY = { cash: 'Cash', card: 'Card', mobile: 'Mobile', other: 'Other' };

/** Set paper width and an exact page height so roll printers don't feed blank paper */
function applyPage(width) {
  receipt.classList.toggle('w80', width === 80);
  receipt.classList.toggle('w58', width === 58);
  let style = document.getElementById('page-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.appendChild(style);
  }
  const heightMm = Math.ceil((receipt.offsetHeight / 96) * 25.4) + 2;
  style.textContent = `@page { size: ${width}mm ${heightMm}mm; margin: 0; }`;
  return { width, height: heightMm };
}

function render(sale, shop, width) {
  const items = sale.items.map((it) => `
    <tr><td colspan="3" class="item-name">${h(it.product_name)}</td></tr>
    <tr>
      <td class="small">${it.quantity} x ${money(it.unit_price, false)}</td>
      <td class="small right">${it.discount > 0 ? '-' + money(it.discount, false) : ''}</td>
      <td class="right">${money(it.line_total, false)}</td>
    </tr>`).join('');

  const discountLabel = sale.discount_type === 'percent' ? `Discount (${Number(sale.discount_value)}%)` : 'Discount';

  receipt.innerHTML = `
    <div class="center">
      <p class="shop-name">${h(shop.name)}</p>
      ${shop.address ? `<p class="small">${h(shop.address)}</p>` : ''}
      ${shop.phone ? `<p class="small">Tel: ${h(shop.phone)}</p>` : ''}
      ${shop.taxId ? `<p class="small">Tax ID: ${h(shop.taxId)}</p>` : ''}
    </div>
    <hr>
    ${sale.status === 'void' ? '<div class="void-stamp">*** VOID ***</div>' : ''}
    <p>Invoice: <b>${h(sale.invoice_no)}</b></p>
    <p>Date: ${h(sale.created_at)}</p>
    <p>Cashier: ${h(sale.cashier_name)}</p>
    ${sale.customer_name ? `<p>Customer: ${h(sale.customer_name)}</p>` : ''}
    ${sale.customer_phone ? `<p>Phone: ${h(sale.customer_phone)}</p>` : ''}
    <hr>
    <table>
      <thead><tr><th>Item</th><th class="right">Disc</th><th class="right">Amount</th></tr></thead>
      <tbody>${items}</tbody>
    </table>
    <hr>
    <table class="totals">
      <tr><td>Subtotal</td><td>${money(sale.subtotal, false)}</td></tr>
      ${sale.discount_amount > 0 ? `<tr><td>${discountLabel}</td><td>-${money(sale.discount_amount, false)}</td></tr>` : ''}
      ${sale.tax_amount > 0 ? `<tr><td>Tax (${Number(sale.tax_rate)}%)</td><td>${money(sale.tax_amount, false)}</td></tr>` : ''}
      <tr class="grand"><td>TOTAL</td><td>${money(sale.total)}</td></tr>
      <tr><td>Paid (${PAY[sale.payment_method] || sale.payment_method})</td><td>${money(sale.amount_paid, false)}</td></tr>
      <tr><td>Change</td><td>${money(sale.change_due, false)}</td></tr>
    </table>
    <hr>
    <p class="center small">Items: ${sale.items.reduce((a, b) => a + b.quantity, 0)}</p>
    <svg id="inv-barcode" class="barcode"></svg>
    <p class="center bold" style="margin-top:6px">${h(shop.receiptFooter)}</p>
  `;

  try {
    window.JsBarcode('#inv-barcode', sale.invoice_no, {
      format: 'CODE128', width: width === 58 ? 1 : 1.3, height: 34, fontSize: 11, margin: 0, displayValue: true,
    });
  } catch { document.getElementById('inv-barcode')?.remove(); }

  printPageSize = applyPage(width);
}

async function printReceipt(silent) {
  const status = document.getElementById('print-status');
  if (!window.posDesktop) {
    window.print();
    return;
  }
  status.textContent = '';
  try {
    await window.posDesktop.printCurrentPage(auth.token, { silent, pageSize: printPageSize });
  } catch (error) {
    if (status) status.textContent = error.message || 'The invoice could not be printed';
  }
}

async function main() {
  if (!id) { receipt.innerHTML = '<p class="center">No invoice id</p>'; return; }
  try {
    const [{ data: sale }, { data: shop }] = await Promise.all([api.get(`/sales/${encodeURIComponent(id)}`), api.get('/settings')]);
    setCurrency(shop.currency);
    document.title = sale.invoice_no;
    let width = Number(params.get('w') || localStorage.getItem('pos_paper') || shop.receiptWidth) === 58 ? 58 : 80;
    widthSel.value = String(width);
    render(sale, shop, width);

    widthSel.addEventListener('change', () => {
      width = Number(widthSel.value);
      render(sale, shop, width);
    });
    document.getElementById('print').addEventListener('click', () => printReceipt(false));
    document.getElementById('close').addEventListener('click', () => (history.length > 1 ? history.back() : window.close()));

    if (autoprint) setTimeout(() => printReceipt(true), 300);
  } catch (err) {
    receipt.innerHTML = `<p class="center">${h(err.message)}</p>`;
    if (autoprint && window.posDesktop) {
      try {
        await window.posDesktop.reportPrintFailure(auth.token, err.message);
      } catch (reportError) {
        const status = document.getElementById('print-status');
        if (status) status.textContent = reportError.message || 'The print error could not be reported';
      }
    }
  }
}

main();
