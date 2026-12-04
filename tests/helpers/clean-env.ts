// bunfig's test preload. An ambient BUNMASKA_* variable would pick the engine, store or dev mode
// under test (X3-17); an engine leg names its engine with BUNMASKA_TEST_ENGINE_ID and
// BUNMASKA_TEST_ENGINES_PATH instead, so only an explicit pin reaches the suites.
const TEST_PREFIX = 'BUNMASKA_TEST_';

const dropped = Object.keys(process.env).filter(
  (name) => name.startsWith('BUNMASKA_') && !name.startsWith(TEST_PREFIX),
);
for (const name of dropped) {
  delete process.env[name];
}
for (const name of ['ENGINE_ID', 'ENGINES_PATH']) {
  const value = process.env[`${TEST_PREFIX}${name}`];
  if (value !== undefined && value !== '') {
    process.env[`BUNMASKA_${name}`] = value;
  }
}
if (dropped.length > 0) {
  process.stderr.write(
    `tests ignore the ambient ${dropped.join(', ')}: pin an engine with ${TEST_PREFIX}ENGINE_ID\n`,
  );
}
