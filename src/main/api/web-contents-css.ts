// insertCSS adopts a constructed stylesheet: a page's `style-src` governs <style> elements, not
// these, and the script is one expression, so a CSP without 'unsafe-eval' lets it run too.

/** Marks an adopted sheet with its key; the page-world wrapper keeps it while the sheet is adopted. */
const KEY_MARK = "Symbol.for('bunmaska.insertedCSS')";

export const buildInsertCssScript = (key: string, css: string): string =>
  `(() => {
  const key = ${JSON.stringify(key)};
  const css = ${JSON.stringify(css)};
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    sheet[${KEY_MARK}] = key;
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
  if ('adoptedStyleSheets' in document) {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s[${KEY_MARK}] !== key);
  }
  for (const el of document.querySelectorAll('style[data-bunmaska-css-key]')) {
    if (el.getAttribute('data-bunmaska-css-key') === key) {
      el.remove();
    }
  }
})()`;
