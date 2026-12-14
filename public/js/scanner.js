/**
 * Keyboard-wedge barcode scanner support (USB / 2.4GHz / Bluetooth HID scanners).
 *
 * Such scanners "type" the barcode very fast (typically < 20ms per char) and
 * finish with Enter (or Tab). We distinguish them from humans by the
 * inter-key timing. When a scan is detected:
 *   - the Enter keystroke is swallowed (no accidental form submit),
 *   - if the characters landed in some input, that input's previous value is
 *     restored (so a scan never corrupts e.g. a quantity field),
 *   - callback(code) is invoked.
 * Manual typing + Enter is NOT treated as a scan, so pages can also offer a
 * normal search box as a fallback.
 *
 * @param {(code: string) => void} callback
 * @param {{ minLength?: number, maxGap?: number, terminators?: string[] }} [opts]
 * @returns {() => void} unsubscribe
 */
export function onScan(callback, { minLength = 4, maxGap = 45, terminators = ['Enter', 'Tab'] } = {}) {
  let buffer = '';
  let last = 0;
  let target = null;
  let savedValue = null;

  const reset = () => { buffer = ''; target = null; savedValue = null; };

  function handler(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const now = performance.now();
    const gap = now - last;

    if (terminators.includes(e.key)) {
      if (buffer.length >= minLength && gap <= maxGap * 3) {
        e.preventDefault();
        e.stopPropagation();
        const code = buffer;
        if (target && savedValue !== null && 'value' in target) {
          target.value = savedValue;
          target.dispatchEvent(new Event('input', { bubbles: true }));
        }
        reset();
        callback(code);
        return;
      }
      reset();
      return;
    }

    if (e.key.length !== 1) return; // Shift, arrows, etc.

    if (gap > maxGap) {
      // start of a potential new scan
      buffer = '';
      const el = document.activeElement;
      target = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') ? el : null;
      savedValue = target ? target.value : null;
    }
    buffer += e.key;
    last = now;
  }

  document.addEventListener('keydown', handler, true);
  return () => document.removeEventListener('keydown', handler, true);
}

/** Short beep feedback (no audio file needed) */
let audioCtx;
export function beep(ok = true) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.frequency.value = ok ? 1200 : 300;
    g.gain.value = 0.08;
    o.connect(g); g.connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + (ok ? 0.08 : 0.25));
  } catch { /* audio not available */ }
}
