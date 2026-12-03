import * as main from './main';
import * as missing from './main/missing-modules';

export * from './main';
export * from './main/missing-modules';

/** `require('electron')`'s object, so `import electron from 'electron'` works under the npm alias. */
const electron = { ...main, ...missing };

export default electron;
