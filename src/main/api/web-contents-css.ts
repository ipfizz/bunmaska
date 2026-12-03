// insertCSS adopts a constructed stylesheet: a page's `style-src` governs <style> elements, not
// these, and the script is one expression, so a CSP without 'unsafe-eval' lets it run too.

// The sheets live in one page-world Map, never in an expando on their wrappers: WebKit may collect a
// wrapper between insert and remove and hand back a fresh one, so a tag on it would vanish and the
// sheet could never be removed (seen on CI's macOS).
const REGISTRY = "(globalThis[Symbol.for('bunmaska.insertedCSS')] ??= new Map())";

export const buildInsertCssScript = (key: string, css: string): string =>
  `(() => {
  const key = ${JSON.stringify(key)};
  const css = ${JSON.stringify(css)};
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    ${REGISTRY}.set(key, sheet);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return;
  }
  const style = document.createElement('style');
  style.setAttribute('data-bunmaska-css-key', key);
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);
})()`;

export const buildRemoveCssScript = (key: string): string =>
  `(() => {
  const key = ${JSON.stringify(key)};
  const sheets = ${REGISTRY};
  const sheet = sheets.get(key);
  if (sheet !== undefined) {
    sheets.delete(key);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
  }
  for (const el of document.querySelectorAll('style[data-bunmaska-css-key]')) {
    if (el.getAttribute('data-bunmaska-css-key') === key) {
      el.remove();
    }
  }
})()`;
