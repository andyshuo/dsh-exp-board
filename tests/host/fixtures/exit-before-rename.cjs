// Preloaded by the crash fixture before the plugin's ESM graph is evaluated.
// Patching the CJS `node:fs` exports here makes the plugin's named
// `renameSync` import observe the replacement, which simulates a process death
// between writing `state.json.tmp-*` and renaming it over `state.json`.
const fs = require('node:fs');

fs.renameSync = function exitBeforeRename() {
  process.exit(9);
};