// Barcode rendering helpers around JsBarcode (loaded as a classic script:
// <script src="/vendor/jsbarcode/JsBarcode.all.min.js"></script>)

/** Valid EAN-13 (13 digits + correct check digit)? */
export function isEan13(code) {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(code[12]);
}

/** Pick the best symbology: EAN-13 for retail codes, CODE128 for anything else */
export function formatFor(code) {
  return isEan13(code) ? 'EAN13' : 'CODE128';
}

/**
 * Render a barcode into an <svg> element.
 * @returns {boolean} success
 */
export function renderBarcode(svg, code, opts = {}) {
  if (!window.JsBarcode || !code) return false;
  try {
    window.JsBarcode(svg, code, {
      format: formatFor(code),
      width: 2,
      height: 50,
      displayValue: true,
      fontSize: 14,
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
      ...opts,
    });
    return true;
  } catch {
    return false;
  }
}
