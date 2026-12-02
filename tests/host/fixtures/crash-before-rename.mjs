// Test fixture: simulate a Host process that crashes after the board temp file
// is written but before it is renamed over state.json. Run it with
// `--require tests/host/fixtures/exit-before-rename.cjs`, which replaces
// `fs.renameSync` with `process.exit(9)`.
const stateFile = process.argv[2];
if (typeof stateFile !== 'string' || stateFile === '') {
  process.stderr.write('usage: node crash-before-rename.mjs <state-file>\n');
  process.exit(2);
}
process.env.EXP_BOARD_FILE = stateFile;

const { apply } = await import(new URL('../../../index.js', import.meta.url).href);

const tools = new Map();
apply({
  connection: {},
  webServer: {
    register() {
      return () => {};
    },
  },
  tools: {
    register(definition) {
      tools.set(definition.name, definition);
      return () => {};
    },
  },
  effect(fn) {
    return fn() ?? (() => {});
  },
});

const tool = tools.get('board_add_track');
if (tool === undefined) {
  process.stderr.write('board_add_track was not registered\n');
  process.exit(3);
}
await tool.execute({ name: 'Crash Track', goal: 'only in the temp file' });

// writeState is synchronous; this is unreachable unless rename was not patched.
process.stderr.write('renameSync was not interrupted\n');
process.exit(4);