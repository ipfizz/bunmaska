import { describe, expect, test } from 'bun:test';
import { CommittedUri } from '../../../../../src/main/platform/linux/committed-uri';

/** WebKitGTK's active URI, which names a provisional load as soon as it starts. */
const engine = () => {
  const state = { active: '' };
  return { state, uri: new CommittedUri(() => state.active) };
};

describe('CommittedUri', () => {
  test('while a navigation is provisional, it is the page still shown', () => {
    const { state, uri } = engine();
    state.active = 'https://app.test/';
    uri.observe({ type: 'did-start-loading' });
    uri.observe({ type: 'did-navigate' });
    state.active = 'https://elsewhere.test/';
    uri.observe({ type: 'did-start-loading' });
    expect(uri.read()).toBe('https://app.test/');
    uri.observe({ type: 'did-navigate' });
    expect(uri.read()).toBe('https://elsewhere.test/');
  });

  test('outside a provisional load it follows the engine, pushState included', () => {
    const { state, uri } = engine();
    state.active = 'https://app.test/';
    uri.observe({ type: 'did-navigate' });
    state.active = 'https://app.test/settings';
    expect(uri.read()).toBe('https://app.test/settings');
    state.active = 'https://elsewhere.test/';
    uri.observe({ type: 'did-start-loading' });
    expect(uri.read()).toBe('https://app.test/settings');
  });

  test('a provisional load that fails leaves the page shown', () => {
    const { state, uri } = engine();
    state.active = 'https://app.test/';
    uri.observe({ type: 'did-navigate' });
    state.active = 'https://gone.test/';
    uri.observe({ type: 'did-start-loading' });
    state.active = 'https://app.test/';
    uri.observe({ type: 'did-fail-load', errorCode: -105, errorDescription: '', url: '' });
    expect(uri.read()).toBe('https://app.test/');
  });

  test("is '' until the first page commits", () => {
    const { state, uri } = engine();
    state.active = 'https://first.test/';
    uri.observe({ type: 'did-start-loading' });
    expect(uri.read()).toBe('');
  });
});
