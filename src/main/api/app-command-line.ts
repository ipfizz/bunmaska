import { warnInert } from '../member-shims';

/** Chromium's `--name` and `--name=value` switches in `argv`, up to a bare `--`. */
const parseSwitches = (argv: readonly string[]): Map<string, string> => {
  const switches = new Map<string, string>();
  for (const arg of argv.slice(1)) {
    if (arg === '--') {
      break;
    }
    const match = /^--?([^=]+)(?:=(.*))?$/s.exec(arg);
    if (match?.[1] !== undefined) {
      switches.set(match[1], match[2] ?? '');
    }
  }
  return switches;
};

/** Electron's `app.commandLine`: the launch switches and appended ones, never applied to WebKit. */
export class CommandLine {
  readonly #switches: Map<string, string>;

  constructor(argv: readonly string[]) {
    this.#switches = parseSwitches(argv);
  }

  appendSwitch(name: string, value?: string): void {
    warnInert('app.commandLine.appendSwitch');
    this.#switches.set(name, value ?? '');
  }

  appendArgument(_value: string): void {
    warnInert('app.commandLine.appendArgument');
  }

  hasSwitch(name: string): boolean {
    return this.#switches.has(name);
  }

  /** `''` when the switch is absent or has no value. */
  getSwitchValue(name: string): string {
    return this.#switches.get(name) ?? '';
  }

  removeSwitch(name: string): void {
    this.#switches.delete(name);
  }
}
