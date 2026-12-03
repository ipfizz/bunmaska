import type { Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import {
  decodePrepareForSleep,
  linuxGetSystemIdleState,
  observePowerEvents,
  type PowerDbusDeps,
} from '../../../../../src/main/platform/linux/linux-power-monitor';
import type { SignalEvent, SignalMatch } from '../../../../../src/main/platform/linux/linux-dbus';
import type { PowerEventHandlers } from '../../../../../src/main/platform/services';

const spyHandlers = (): { fired: string[]; handlers: PowerEventHandlers } => {
  const fired: string[] = [];
  return {
    fired,
    handlers: {
      onSuspend: () => fired.push('suspend'),
      onResume: () => fired.push('resume'),
      onLockScreen: () => fired.push('lock-screen'),
      onUnlockScreen: () => fired.push('unlock-screen'),
    },
  };
};

describe('decodePrepareForSleep', () => {
  test('start=true ⇒ suspend; start=false ⇒ resume', () => {
    const { fired, handlers } = spyHandlers();
    decodePrepareForSleep(true, handlers);
    decodePrepareForSleep(false, handlers);
    expect(fired).toEqual(['suspend', 'resume']);
  });
});

describe('linuxGetSystemIdleState', () => {
  test("is 'unknown', not 'active', while the idle time cannot be measured", () => {
    expect(linuxGetSystemIdleState(60)).toBe('unknown');
  });
});

describe('observePowerEvents (fake D-Bus seam, no FFI)', () => {
  const SESSION = '/org/freedesktop/login1/session/_32';
  /** A PropertiesChanged tuple stand-in: the fake decodes the hint it carries from the pointer. */
  const changed = (hint: boolean | null): SignalEvent => ({
    signalName: 'PropertiesChanged',
    parameters: (hint === null ? 0 : hint ? 1 : 2) as unknown as Pointer,
  });

  /** A fake bus that captures the subscriptions by signal member. */
  const fakeSeam = (
    bus: Pointer | null,
    options: { sleep?: boolean; session?: string | null; lockedAtStart?: boolean | null } = {},
  ) => {
    const captured = new Map<string, { match: SignalMatch; cb: (e: SignalEvent) => void }>();
    const deps: PowerDbusDeps = {
      getSystemBus: () => bus,
      subscribeSignal: (_conn, match, cb) => {
        captured.set(match.member ?? '', { match, cb });
        return captured.size;
      },
      readSleepBoolean: () => options.sleep ?? true,
      findSessionPath: () => (options.session === undefined ? SESSION : options.session),
      readLockedHint: () => options.lockedAtStart ?? false,
      changedLockedHint: (parameters) => {
        const code = Number(parameters);
        return code === 0 ? null : code === 1;
      },
      startPowerSourcePoll: () => undefined,
    };
    const fire = (member: string, event: SignalEvent): void => captured.get(member)?.cb(event);
    return { deps, captured, fire };
  };

  test('PrepareForSleep(true) ⇒ suspend', () => {
    const { fired, handlers } = spyHandlers();
    const { deps, fire } = fakeSeam(1 as unknown as Pointer, { sleep: true });
    observePowerEvents(handlers, deps);
    fire('PrepareForSleep', { signalName: 'x', parameters: 0 as unknown as Pointer });
    expect(fired).toEqual(['suspend']);
  });

  test('PrepareForSleep(false) ⇒ resume', () => {
    const { fired, handlers } = spyHandlers();
    const { deps, fire } = fakeSeam(1 as unknown as Pointer, { sleep: false });
    observePowerEvents(handlers, deps);
    fire('PrepareForSleep', { signalName: 'x', parameters: 0 as unknown as Pointer });
    expect(fired).toEqual(['resume']);
  });

  test("only this session's LockedHint changes fire lock-screen and unlock-screen", () => {
    const { fired, handlers } = spyHandlers();
    const { deps, captured, fire } = fakeSeam(1 as unknown as Pointer);
    observePowerEvents(handlers, deps);
    expect(captured.get('PropertiesChanged')?.match).toMatchObject({
      path: SESSION,
      arg0: 'org.freedesktop.login1.Session',
    });
    fire('PropertiesChanged', changed(true));
    fire('PropertiesChanged', changed(true));
    expect(linuxGetSystemIdleState(60)).toBe('locked');
    fire('PropertiesChanged', changed(null));
    fire('PropertiesChanged', changed(false));
    expect(fired).toEqual(['lock-screen', 'unlock-screen']);
    expect(linuxGetSystemIdleState(60)).toBe('unknown');
  });

  test('a session locked before observing reads as locked without a lock-screen event', () => {
    const { fired, handlers } = spyHandlers();
    const { deps } = fakeSeam(1 as unknown as Pointer, { lockedAtStart: true });
    observePowerEvents(handlers, deps);
    expect(linuxGetSystemIdleState(60)).toBe('locked');
    expect(fired).toEqual([]);
  });

  test('outside a logind session nothing follows the lock state', () => {
    const { handlers } = spyHandlers();
    const { deps, captured } = fakeSeam(1 as unknown as Pointer, { session: null });
    observePowerEvents(handlers, deps);
    expect(captured.has('PropertiesChanged')).toBe(false);
    expect(linuxGetSystemIdleState(60)).toBe('unknown');
  });

  test('no system bus ⇒ no subscriptions, no throw', () => {
    const { fired, handlers } = spyHandlers();
    const { deps, captured } = fakeSeam(null);
    expect(() => observePowerEvents(handlers, deps)).not.toThrow();
    expect(captured.size).toBe(0);
    expect(fired).toEqual([]);
  });
});
