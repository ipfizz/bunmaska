import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';

const ROOT = join(import.meta.dir, '..', '..');

// A test that times out inside expect's resolves or rejects spins bun 1.4.5 at 100% CPU instead of
// failing, so CI burns its whole step timeout. Await the promise (tests/helpers/settled.ts).
const PROMISE_MATCHER = /\)\s*\.(?:resolves|rejects)\b/;

test("no test awaits a promise through expect's resolves or rejects", () => {
  const offenders: string[] = [];
  for (const file of new Glob('tests/**/*.ts').scanSync(ROOT)) {
    readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (PROMISE_MATCHER.test(line)) {
          offenders.push(`${file}:${i + 1}`);
        }
      });
  }
  expect(offenders).toEqual([]);
});
