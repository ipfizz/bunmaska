import { describe, expect, test } from 'bun:test';
import { resetLogger, setLogSink } from '../../../../src/common/logger';
import {
  decodePayload,
  encodePayload,
  type LockBackend,
  type SecondInstancePayload,
  SingleInstanceManager,
} from '../../../../src/main/api/single-instance';

type Calls = {
  created: number;
  cleared: number;
  servers: Array<(json: string) => void>;
  handedOff: string[];
  notified: string[];
  slept: number;
  stopped: number;
};

type FakeOptions = {
  acquire?: boolean[];
  /** Each sync hand-off's outcome in turn; the last one repeats. `undefined` = no sync client. */
  handOff?: Array<boolean | undefined>;
  lock?: { pid: number | undefined; ageMs: number };
  alive?: boolean;
  listenThrows?: boolean;
};

const makeBackend = (opts: FakeOptions = {}): { backend: LockBackend; calls: Calls } => {
  const acquireQueue = [...(opts.acquire ?? [true])];
  const handOffs = [...(opts.handOff ?? [true])];
  const calls: Calls = {
    created: 0,
    cleared: 0,
    servers: [],
    handedOff: [],
    notified: [],
    slept: 0,
    stopped: 0,
  };
  const backend: LockBackend = {
    tryCreateLock: () => {
      calls.created += 1;
      return acquireQueue.shift() ?? false;
    },
    readLock: () => opts.lock,
    isAlive: () => opts.alive ?? false,
    clearLock: () => {
      calls.cleared += 1;
    },
    startServer: (_socketPath, onMessage) => {
      if (opts.listenThrows === true) {
        throw new Error('EADDRINUSE');
      }
      calls.servers.push(onMessage);
    },
    handOff: (_socketPath, json) => {
      const outcome = handOffs.length > 1 ? handOffs.shift() : handOffs[0];
      if (outcome === true) {
        calls.handedOff.push(json);
      }
      return outcome;
    },
    notify: async (_socketPath, json) => {
      calls.notified.push(json);
    },
    sleep: () => {
      calls.slept += 1;
    },
    stop: () => {
      calls.stopped += 1;
    },
  };
  return { backend, calls };
};

const PAYLOAD: SecondInstancePayload = { argv: ['a', 'b'], cwd: '/x', additionalData: { k: 1 } };
const PATHS = { lockPath: '/tmp/app.lock', socketPath: '/tmp/app.sock', pid: 100 };

describe('encode/decode payload', () => {
  test('round-trips argv, cwd, and additionalData', () => {
    const decoded = decodePayload(encodePayload(PAYLOAD));
    expect(decoded).toEqual(PAYLOAD);
  });

  test('decode returns undefined on malformed JSON', () => {
    expect(decodePayload('{not json')).toBeUndefined();
  });

  test('decode returns undefined when argv is missing', () => {
    expect(decodePayload(JSON.stringify({ cwd: '/x' }))).toBeUndefined();
  });

  test('decode returns undefined when argv holds a non-string', () => {
    expect(decodePayload(JSON.stringify({ argv: ['a', 1, {}], cwd: '/x' }))).toBeUndefined();
  });
});

describe('SingleInstanceManager.request', () => {
  test('acquires the lock and starts the server as primary', () => {
    const { backend, calls } = makeBackend({ acquire: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(true);
    expect(mgr.has()).toBe(true);
    expect(calls.servers).toHaveLength(1);
  });

  test('is idempotent once primary', () => {
    const { backend, calls } = makeBackend({ acquire: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    mgr.request(PAYLOAD, () => undefined);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(true);
    expect(calls.created).toBe(1);
  });

  test('a secondary has handed its payload to the primary when request returns', () => {
    const { backend, calls } = makeBackend({ acquire: [false], handOff: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(false);
    expect(mgr.has()).toBe(false);
    expect(calls.servers).toHaveLength(0);
    expect(calls.handedOff).toEqual([encodePayload(PAYLOAD)]);
  });

  test('reclaims an old lock nobody listens behind, though the OS reused its pid', () => {
    const { backend, calls } = makeBackend({
      acquire: [false, true],
      handOff: [false],
      lock: { pid: 42, ageMs: 60_000 },
      alive: true,
    });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(true);
    expect(calls.cleared).toBe(1);
    expect(mgr.has()).toBe(true);
  });

  test('waits for a primary that took the lock but does not listen yet', () => {
    const { backend, calls } = makeBackend({
      acquire: [false],
      handOff: [false, false, true],
      lock: { pid: undefined, ageMs: 5 },
    });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(false);
    expect(calls.slept).toBe(2);
    expect(calls.cleared).toBe(0);
    expect(calls.handedOff).toEqual([encodePayload(PAYLOAD)]);
  });

  test('reclaims a fresh lock at once when its holder is dead', () => {
    const { backend, calls } = makeBackend({
      acquire: [false, true],
      handOff: [false],
      lock: { pid: 42, ageMs: 5 },
      alive: false,
    });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(true);
    expect(calls.slept).toBe(0);
    expect(calls.cleared).toBe(1);
  });

  test('without a synchronous hand-off, a live recorded pid makes a secondary that notifies', () => {
    const { backend, calls } = makeBackend({
      acquire: [false],
      handOff: [undefined],
      lock: { pid: 42, ageMs: 60_000 },
      alive: true,
    });
    const mgr = new SingleInstanceManager(backend, PATHS);
    expect(mgr.request(PAYLOAD, () => undefined)).toBe(false);
    expect(calls.notified).toEqual([encodePayload(PAYLOAD)]);
    expect(calls.cleared).toBe(0);
  });

  test('a primary that cannot listen stays primary, without the hand-off', () => {
    const warnings: string[] = [];
    setLogSink((entry) => warnings.push(entry.message));
    try {
      const { backend } = makeBackend({ acquire: [true], listenThrows: true });
      const mgr = new SingleInstanceManager(backend, PATHS);
      expect(mgr.request(PAYLOAD, () => undefined)).toBe(true);
      expect(mgr.has()).toBe(true);
      expect(warnings).toHaveLength(1);
    } finally {
      resetLogger();
    }
  });

  test('delivers a decoded payload to the second-instance callback', () => {
    const { backend, calls } = makeBackend({ acquire: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    let received: SecondInstancePayload | undefined;
    mgr.request(PAYLOAD, (p) => {
      received = p;
    });
    calls.servers[0]?.(encodePayload(PAYLOAD));
    expect(received).toEqual(PAYLOAD);
  });

  test('ignores a malformed second-instance message', () => {
    const { backend, calls } = makeBackend({ acquire: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    let calledWith: SecondInstancePayload | undefined = PAYLOAD;
    mgr.request(PAYLOAD, (p) => {
      calledWith = p;
    });
    calls.servers[0]?.('garbage');
    expect(calledWith).toEqual(PAYLOAD);
  });
});

describe('SingleInstanceManager.release', () => {
  test('stops the server and drops the lock', () => {
    const { backend, calls } = makeBackend({ acquire: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    mgr.request(PAYLOAD, () => undefined);
    mgr.release();
    expect(calls.stopped).toBe(1);
    expect(mgr.has()).toBe(false);
  });

  test('is a no-op when not held', () => {
    const { backend, calls } = makeBackend({ acquire: [false], handOff: [true] });
    const mgr = new SingleInstanceManager(backend, PATHS);
    mgr.request(PAYLOAD, () => undefined);
    mgr.release();
    expect(calls.stopped).toBe(0);
  });
});
