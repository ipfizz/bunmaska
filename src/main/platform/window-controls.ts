// Frameless title bars (D045): mirrors `--app-region` onto `-webkit-app-region`, only in an engine
// that parses it (CSS.supports; this macOS 26 WKWebView does not, so macOS drags through
// dragRegionScript). The mirror never observes the `style` attribute it writes, so it cannot loop.
// ponytail: no Linux drag yet (gdk_toplevel_begin_move).
export const WINDOW_HANDLER_NAME = 'bunmaskaWindow';

const POST_OP = `  var post = function(op){
    try { window.webkit.messageHandlers.${WINDOW_HANDLER_NAME}.postMessage(JSON.stringify({ op: op })); } catch (e) {}
  };
`;

/** A left press on an `--app-region: drag` element posts `drag`; custom properties inherit, so a no-drag child opts out. */
const DRAG_ON_MOUSEDOWN = `  document.addEventListener('mousedown', function(e){
    if (e.button !== 0) return;
    var n = e.target;
    var el = n && n.nodeType === 1 ? n : (n && n.parentElement);
    if (!el) return;
    if (getComputedStyle(el).getPropertyValue('--app-region').trim() === 'drag') {
      e.preventDefault();
      post('drag');
    }
  }, true);
`;

/**
 * The drag alone, for an isolated world whose `WINDOW_HANDLER_NAME` handler moves the window
 * (macOS): the DOM and computed styles are shared, the handler never reaches page scripts.
 */
export const dragRegionScript = (): string => `(function(){
${POST_OP}${DRAG_ON_MOUSEDOWN}})();`;

/**
 * `nativeOpChannel` adds `window.__bunmaska.window` controls and a mousedown drag. Pass it ONLY
 * where the page world IS the bridge world (Windows): on macOS/Linux a page-world `__bunmaska`
 * would defeat context isolation.
 */
export function windowControlsScript(options: { nativeOpChannel?: boolean } = {}): string {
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
${DRAG_ON_MOUSEDOWN}`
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
