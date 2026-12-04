import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { app, resetAppForTesting } from '../../../../src/main/api/app';
import {
  Notification,
  setNotificationBackendForTesting,
} from '../../../../src/main/api/notification';
import type {
  NotificationBackend,
  NotificationHandle,
  NotificationSpec,
} from '../../../../src/main/platform/services';

let presented: NotificationSpec[];
let closedCalls: number;
let closedListeners: Array<() => void>;
let clickListeners: Array<() => void>;

const makeHandle = (): NotificationHandle => ({
  close: () => {
    closedCalls += 1;
  },
  onClosed: (cb) => {
    closedListeners.push(cb);
  },
  onClick: (cb) => {
    clickListeners.push(cb);
  },
});

beforeEach(() => {
  presented = [];
  closedCalls = 0;
  closedListeners = [];
  clickListeners = [];
  const fake: NotificationBackend = {
    isSupported: () => true,
    present: (spec) => {
      presented.push(spec);
      return makeHandle();
    },
  };
  setNotificationBackendForTesting(fake);
});

test("show tells the backend the app's name", () => {
  app.setName('Notes Test');
  try {
    new Notification({ title: 't' }).show();
  } finally {
    resetAppForTesting(app);
  }
  expect(presented[0]?.appName).toBe('Notes Test');
});

afterEach(() => {
  setNotificationBackendForTesting(undefined);
});

describe('Notification construction', () => {
  test('is a Node EventEmitter for Electron compatibility', () => {
    expect(new Notification()).toBeInstanceOf(EventEmitter);
  });

  test('accepts no options', () => {
    const n = new Notification();
    expect(n.title).toBe('');
    expect(n.body).toBe('');
  });

  test('stores title, body, subtitle, silent from options', () => {
    const n = new Notification({
      title: 'Hi',
      body: 'There',
      subtitle: 'Sub',
      silent: true,
    });
    expect(n.title).toBe('Hi');
    expect(n.body).toBe('There');
    expect(n.subtitle).toBe('Sub');
    expect(n.silent).toBe(true);
  });

  test('silent defaults to false', () => {
    expect(new Notification({ title: 'x' }).silent).toBe(false);
  });
});

describe('Notification.show', () => {
  test('presents the notification via the backend with the current fields', () => {
    const n = new Notification({ title: 'T', body: 'B', subtitle: 'S', silent: true });
    n.show();
    expect(presented).toEqual([
      { title: 'T', body: 'B', subtitle: 'S', silent: true, appName: app.getName() },
    ]);
  });

  test('emits a show event', () => {
    const n = new Notification({ title: 'T' });
    let fired = 0;
    n.on('show', () => {
      fired += 1;
    });
    n.show();
    expect(fired).toBe(1);
  });

  test('reports failed, never show, where notifications cannot appear', () => {
    setNotificationBackendForTesting({
      isSupported: () => false,
      present: (spec) => {
        presented.push(spec);
        return makeHandle();
      },
    });
    const n = new Notification({ title: 'T' });
    const events: string[] = [];
    n.on('show', () => events.push('show'));
    n.on('failed', (_event, error: string) => events.push(`failed: ${error}`));
    n.show();
    expect(events).toEqual([expect.stringMatching(/^failed: /)]);
    expect(presented).toEqual([]);
  });

  test('reflects mutated fields at show time', () => {
    const n = new Notification({ title: 'old' });
    n.title = 'new';
    n.body = 'body2';
    n.show();
    expect(presented[0]?.title).toBe('new');
    expect(presented[0]?.body).toBe('body2');
  });

  test('a second show dismisses the first before presenting again, as in Electron', () => {
    const n = new Notification({ title: 'T' });
    n.show();
    n.show();
    expect(presented.length).toBe(2);
    expect(closedCalls).toBe(1);
  });
});

describe('Notification.close', () => {
  test('closes the underlying handle from the last show', () => {
    const n = new Notification({ title: 'T' });
    n.show();
    n.close();
    expect(closedCalls).toBe(1);
  });

  test('is a no-op when never shown', () => {
    const n = new Notification({ title: 'T' });
    expect(() => n.close()).not.toThrow();
    expect(closedCalls).toBe(0);
  });

  test('is idempotent (a second close does not re-close the handle)', () => {
    const n = new Notification({ title: 'T' });
    n.show();
    n.close();
    n.close();
    expect(closedCalls).toBe(1);
  });
});

describe('Notification close event wiring', () => {
  test('emits close when the backend handle reports it was closed by the OS', () => {
    const n = new Notification({ title: 'T' });
    let fired = 0;
    n.on('close', () => {
      fired += 1;
    });
    n.show();
    expect(closedListeners.length).toBe(1);
    closedListeners[0]?.();
    expect(fired).toBe(1);
  });
});

describe('Notification click event wiring', () => {
  test('emits click when the backend handle reports an activation', () => {
    const n = new Notification({ title: 'T' });
    let fired = 0;
    n.on('click', () => {
      fired += 1;
    });
    n.show();
    expect(clickListeners.length).toBe(1);
    clickListeners[0]?.();
    expect(fired).toBe(1);
  });
});

describe('Notification failed', () => {
  test("emits Electron's failed with the reason instead of show when the OS refuses it", () => {
    setNotificationBackendForTesting({
      isSupported: () => true,
      present: () => {
        throw new Error('no notification area');
      },
    });
    const n = new Notification({ title: 't' });
    const events: unknown[][] = [];
    n.on('show', () => events.push(['show']));
    n.on('failed', (_event: unknown, error: unknown) => events.push(['failed', error]));
    expect(() => n.show()).not.toThrow();
    expect(events).toEqual([['failed', 'no notification area']]);
  });
});
