import { describe, expect, test } from 'bun:test';
import {
  WINDOW_HANDLER_NAME,
  windowControlsScript,
} from '../../../../src/main/platform/window-controls';

// Runs on every OS, so a page-world `__bunmaska` leak is caught on Windows CI too.
describe('windowControlsScript', () => {
  test('the default (isolated-world platforms) never leaks a __bunmaska handle', () => {
    const script = windowControlsScript();
    expect(script).not.toContain('__bunmaska');
    expect(script).not.toContain(WINDOW_HANDLER_NAME);
    // It still does the cross-platform job: mirror --app-region -> -webkit-app-region,
    // which is what makes macOS drag natively.
    expect(script).toContain('--app-region');
    expect(script).toContain('-webkit-app-region');
  });

  test('nativeOpChannel exposes window.__bunmaska.window controls + the op handler', () => {
    const script = windowControlsScript({ nativeOpChannel: true });
    expect(script).toContain('window.__bunmaska');
    expect(script).toContain('b.window');
    expect(script).toContain(WINDOW_HANDLER_NAME);
    for (const op of ['minimize', 'maximize', 'unmaximize', 'toggleMaximize', 'close']) {
      expect(script).toContain(`post('${op}')`);
    }
    // still mirrors --app-region, and wires the left-mousedown drag fallback.
    expect(script).toContain('-webkit-app-region');
    expect(script).toContain("addEventListener('mousedown'");
  });

  test('explicit nativeOpChannel:false is identical to the default', () => {
    expect(windowControlsScript({ nativeOpChannel: false })).toBe(windowControlsScript());
  });
});

type FakeElement = {
  appRegion: string;
  /** The selectors this element matches. */
  matches: string[];
  style: Map<string, string>;
};

type FakeRule = { selectorText: string; region: string };

/** Run the mirror against fake elements and style rules; `mutate()` fires the MutationObserver. */
const runMirror = (
  elements: FakeElement[],
  rules: FakeRule[] = [],
  readable = true,
  engineParsesAppRegion = true,
) => {
  let onMutation: () => void = () => undefined;
  let observed: unknown;
  const styled: FakeElement[] = [];
  const nodes = elements.map((el) => ({
    el,
    style: {
      setProperty: (name: string, value: string) => el.style.set(name, value),
      removeProperty: (name: string) => el.style.delete(name),
    },
  }));
  const cssRules = rules.map((rule) => ({
    selectorText: rule.selectorText,
    style: { getPropertyValue: (name: string) => (name === '--app-region' ? rule.region : '') },
  }));
  const sheet = {
    get cssRules() {
      if (!readable) {
        throw new Error('SecurityError: cross-origin stylesheet');
      }
      return cssRules;
    },
  };
  const document = {
    readyState: 'complete',
    documentElement: {},
    styleSheets: [sheet],
    addEventListener: () => undefined,
    querySelectorAll: (selector: string) => {
      const wanted = selector.split(',');
      return selector === '*'
        ? nodes
        : nodes.filter((n) => n.el.matches.some((m) => wanted.includes(m)));
    },
  };
  const getComputedStyle = ({ el }: { el: FakeElement }) => {
    styled.push(el);
    return { getPropertyValue: () => el.appRegion };
  };
  class MutationObserver {
    constructor(callback: () => void) {
      onMutation = callback;
    }
    observe(_target: unknown, options: unknown): void {
      observed = options;
    }
  }
  const raf = (callback: () => void) => callback();
  const css = { supports: () => engineParsesAppRegion };
  new Function(
    'document',
    'getComputedStyle',
    'requestAnimationFrame',
    'MutationObserver',
    'CSS',
    windowControlsScript(),
  )(document, getComputedStyle, raf, MutationObserver, css);
  return { mutate: () => onMutation(), observed: () => observed, styled };
};

const element = (appRegion: string, matches: string[] = []): FakeElement => ({
  appRegion,
  matches,
  style: new Map(),
});

describe('the --app-region mirror', () => {
  test('reads computed style only for elements a rule declares --app-region on', () => {
    const bar = element('drag', ['.bar']);
    const button = element('no-drag', ['.bar button']);
    // Custom properties inherit, so a full scan would mirror this child of .bar too.
    const title = element('drag');
    const page = runMirror(
      [bar, button, title],
      [
        { selectorText: '.bar', region: 'drag' },
        { selectorText: '.bar button', region: 'no-drag' },
      ],
    );
    expect(bar.style.get('-webkit-app-region')).toBe('drag');
    expect(button.style.get('-webkit-app-region')).toBe('no-drag');
    expect(title.style.has('-webkit-app-region')).toBe(false);
    expect(page.styled).toEqual([bar, button]);
  });

  test('costs nothing in an engine that cannot parse -webkit-app-region', () => {
    const bar = element('drag', ['.bar']);
    const page = runMirror([bar], [{ selectorText: '.bar', region: 'drag' }], true, false);
    expect(page.styled).toEqual([]);
    expect(page.observed()).toBeUndefined();
  });

  test('scans every element when a stylesheet cannot be read', () => {
    const bar = element('drag');
    runMirror([bar], [], false);
    expect(bar.style.get('-webkit-app-region')).toBe('drag');
  });

  test('clears the region it mirrored once --app-region no longer applies', () => {
    const bar = element('drag', ['.bar']);
    const page = runMirror([bar], [{ selectorText: '.bar', region: 'drag' }]);
    expect(bar.style.get('-webkit-app-region')).toBe('drag');
    bar.matches = [];
    page.mutate();
    expect(bar.style.has('-webkit-app-region')).toBe(false);
  });

  test('leaves an author-set -webkit-app-region alone', () => {
    const bar: FakeElement = {
      appRegion: '',
      matches: ['.bar'],
      style: new Map([['-webkit-app-region', 'drag']]),
    };
    runMirror([bar], [{ selectorText: '.bar', region: '' }]).mutate();
    expect(bar.style.get('-webkit-app-region')).toBe('drag');
  });

  test('re-runs on class changes but never on the style attribute it writes', () => {
    expect(runMirror([]).observed()).toMatchObject({
      attributes: true,
      attributeFilter: ['class'],
    });
  });
});
