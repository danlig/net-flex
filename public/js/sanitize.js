export function safeSetTextOrHtml(el, raw) {
  if (!el) return;
  const value = String(raw ?? '');
  if ('setHTML' in Element.prototype) {
    el.setHTML(value, { sanitizer: { elements: ['b', 'i', 'em', 'strong', 'br'], attributes: [] } });
    return;
  }
  const doc = new DOMParser().parseFromString(value, 'text/html');
  el.textContent = doc.body ? doc.body.textContent || '' : value;
}
