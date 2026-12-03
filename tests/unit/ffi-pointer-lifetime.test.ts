import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';

const ROOT = join(import.meta.dir, '..', '..');

// ptr() pins nothing, so ptr(<temporary>) hands native code the address of a buffer the GC may
// free mid-call (S09-01). Pass the typed array itself: bun:ffi keeps an argument alive for the call.
const POINTER_OF_TEMPORARY = /\bptr\((?:wstr|cstr|Buffer\.from|new [A-Z]\w*Array)\(/;

test('no FFI call takes the pointer of a temporary buffer', () => {
  const offenders: string[] = [];
  for (const file of new Glob('src/**/*.ts').scanSync(ROOT)) {
    readFileSync(join(ROOT, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (POINTER_OF_TEMPORARY.test(line)) {
          offenders.push(`${file}:${i + 1}`);
        }
      });
  }
  expect(offenders).toEqual([]);
});
