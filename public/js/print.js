// Print a receipt silently via a hidden iframe (no new tab needed).
export function printInvoice(saleId, width = 80) {
  const old = document.getElementById('print-frame');
  if (old) old.remove();
  const f = document.createElement('iframe');
  f.id = 'print-frame';
  f.className = 'fixed -left-[9999px] top-0 h-px w-px';
  f.setAttribute('aria-hidden', 'true');
  f.src = `/invoice?id=${encodeURIComponent(saleId)}&w=${width === 58 ? 58 : 80}&autoprint=1&embed=1`;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 60000);
}
