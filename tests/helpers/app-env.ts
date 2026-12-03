import { type AppEnvironment, buildAppEnvironment } from '../../src/main/api/app-environment';

/** A dev-runner app environment whose `app.getAppPath()` is `dir` (no package.json anywhere). */
export const appEnvironmentAt = (dir: string): AppEnvironment =>
  buildAppEnvironment({
    platform: 'macos',
    home: dir,
    temp: dir,
    execPath: '/opt/homebrew/bin/bun',
    mainScript: '',
    cwd: dir,
    env: {},
    locale: 'en-US',
    readFile: () => undefined,
    exit: () => undefined,
    relaunch: () => undefined,
  });
