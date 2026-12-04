// Frameless title bars (D045): mirrors `--app-region` onto `-webkit-app-region`, only in an engine
// that parses it (CSS.supports; macOS 26's WKWebView and WebKitGTK do not, so they drag through
// dragRegionScript). The mirror never observes the `style` attribute it writes, so it cannot loop.
export const WINDOW_HANDLER_NAME = 'bunmaskaWindow';

/** Whether a {@link WINDOW_HANDLER_NAME} report is a press on a drag region (not a resize). */
export const isDragOp = (json: string): boolean => {
  try {
    return (JSON.parse(json) as { op?: unknown }).op === 'drag';
  } catch {
    return false;
  }
};

const POST_OP = `  var post = function(op, edge, drag, clicks){
    var message = { op: op };
    if (edge) { message.edge = edge; message.drag = drag; }
    if (clicks > 1) message.clicks = clicks;
    try { window.webkit.messageHandlers.${WINDOW_HANDLER_NAME}.postMessage(JSON.stringify(message)); } catch (e) {}
  };
`;

/** Electron's frameless resize border: 5 px inside the window, reaching 16 px along it at a corner. */
const EDGE_AT = `  var edgeAt = function(x, y){
    var w = window.innerWidth, h = window.innerHeight;
    var v = y < 5 ? 'n' : y >= h - 5 ? 's' : '';
    var s = x < 5 ? 'w' : x >= w - 5 ? 'e' : '';
    if (v && !s) s = x < 16 ? 'w' : x >= w - 16 ? 'e' : '';
    if (s && !v) v = y < 16 ? 'n' : y >= h - 16 ? 's' : '';
    return v + s;
  };
`;

/**
 * A real left press on an `--app-region: drag` element posts `drag`, with the click count of a
 * double-click's second press; custom properties inherit, so a no-drag child opts out. With
 * `edges`, a press on the resize border posts `resize` instead.
 */
const pressListener = (
  edges: boolean,
): string => `${edges ? EDGE_AT : ''}  document.addEventListener('mousedown', function(e){
    if (e.button !== 0 || !e.isTrusted) return;
    var n = e.target;
    var el = n && n.nodeType === 1 ? n : (n && n.parentElement);
    var drag = !!el && getComputedStyle(el).getPropertyValue('--app-region').trim() === 'drag';
    var edge = ${edges ? 'edgeAt(e.clientX, e.clientY)' : "''"};
    if (!drag && !edge) return;
    e.preventDefault();
    post(edge ? 'resize' : 'drag', edge, drag, e.detail);
  }, true);
`;

/**
 * The press alone, for an isolated world whose `WINDOW_HANDLER_NAME` handler moves the window, or
 * also resizes it from its border (`resizeEdges`, Linux): the DOM and computed styles are shared,
 * the handler never reaches page scripts.
 */
export const dragRegionScript = (options: { readonly resizeEdges?: boolean } = {}): string =>
  `(function(){
${POST_OP}${pressListener(options.resizeEdges === true)}})();`;

/**
 * `nativeOpChannel` adds `window.__bunmaska.window` controls and a mousedown drag, which with
 * `resizeEdges` also resizes from the border. Pass it ONLY where the page world IS the bridge
 * world (Windows): on macOS/Linux a page-world `__bunmaska` would defeat context isolation.
 */
export function windowControlsScript(
  options: { nativeOpChannel?: boolean; resizeEdges?: boolean } = {},
): string {
  const ops = options.nativeOpChannel
    ? `${POST_OP}  var b = (window.__bunmaska = window.__bunmaska || {});
  b.window = {
    minimize: function(){ post('minimize'); },
    maximize: function(){ post('maximize'); },
    unmaximize: function(){ post('unmaximize'); },
    toggleMaximize: function(){ post('toggleMaximize'); },
    close: function(){ post('close'); },
    startDrag: function(){ post('drag'); }
  };
${pressListener(options.resizeEdges === true)}`
    : '';
  return `(function(){
${ops}  if (typeof CSS !== 'undefined' && CSS.supports && !CSS.supports('-webkit-app-region', 'drag')) return;
  var mirrored = [];
  var fingerprint = '';
  var selector = null;
  // Selectors of the rules declaring --app-region, so only those elements pay for getComputedStyle;
  // null (scan everything) when a cross-origin sheet hides its rules.
  var declared = function(){
    var slice = Array.prototype.slice;
    var sheets = slice.call(document.styleSheets || []).concat(slice.call(document.adoptedStyleSheets || []));
    var key = [];
    try {
      for (var i = 0; i < sheets.length; i++) key.push(sheets[i].cssRules.length);
    } catch (e) {
      return null;
    }
    if (key.join() === fingerprint && selector !== null) return selector;
    var found = ['[style*="--app-region"]'];
    var visit = function(rules){
      for (var j = 0; j < rules.length; j++) {
        var rule = rules[j];
        if (rule.styleSheet) visit(rule.styleSheet.cssRules);
        if (rule.cssRules) visit(rule.cssRules);
        if (rule.selectorText && rule.style && rule.style.getPropertyValue('--app-region')) found.push(rule.selectorText);
      }
    };
    try {
      for (var k = 0; k < sheets.length; k++) visit(sheets[k].cssRules);
    } catch (e) {
      return null;
    }
    fingerprint = key.join();
    selector = found.join(',');
    return selector;
  };
  var mirror = function(){
    try {
      var query = declared();
      var els = document.querySelectorAll(query === null ? '*' : query);
      var next = [];
      for (var i = 0; i < els.length; i++) {
        var v = getComputedStyle(els[i]).getPropertyValue('--app-region').trim();
        if (v === 'drag' || v === 'no-drag') {
          els[i].style.setProperty('-webkit-app-region', v);
          next.push(els[i]);
        }
      }
      for (var j = 0; j < mirrored.length; j++) {
        if (next.indexOf(mirrored[j]) === -1) mirrored[j].style.removeProperty('-webkit-app-region');
      }
      mirrored = next;
    } catch (e) {}
  };
  var pending = false;
  var schedule = function(){
    if (pending) return;
    pending = true;
    requestAnimationFrame(function(){ pending = false; mirror(); });
  };
  if (document.readyState !== 'loading') schedule();
  document.addEventListener('DOMContentLoaded', schedule);
  // A stylesheet that loads late changes the rules without a DOM mutation (load does not bubble).
  document.addEventListener('load', schedule, true);
  try {
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
  } catch (e) {}
})();`;
}
