/** A `bun build --compile` binary runs its entry from Bun's embedded filesystem. */
const COMPILED_ENTRY = /^(?:\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/;

/** Whether `mainScript` (`Bun.main`) is a compiled app's entry, not a script run by the Bun CLI. */
export const isCompiledEntry = (mainScript: string): boolean => COMPILED_ENTRY.test(mainScript);
