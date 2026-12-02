// Every tool's plain-JSON `parameters` (and `output.schema`) must stay inside
// the host's supported JSON Schema subset. The real check lives in
// `@deepseek-ai/dsh-tools`, which this linked plugin cannot import, so the
// rules are copied into `support/json-schema-subset.js` from
// `dsh-tools/src/json-schema.ts#assertSupportedJsonSchema` (the check the tool
// registry applies to `output.schema`).
import assert from 'node:assert/strict';
import test from 'node:test';

import { inject } from '../../index.js';
import { createSandbox } from './support/harness.js';
import { assertSupportedJsonSchema } from './support/json-schema-subset.js';

// The twelve tools the current host registers: the six text tools from #2, the
// two image tools from #5, the three comment tools from #14 and the content lint
// from #38.
const TOOL_NAMES = [
  'board_view',
  'board_check',
  'board_update',
  'board_add_node',
  'board_add_track',
  'board_edit',
  'board_delete',
  'board_comment',
  'board_comments',
  'board_inbox',
  'board_attach_image',
  'board_detach_image',
];

test('exactly the twelve board tools are registered', t => {
  const box = createSandbox(t);
  assert.deepEqual([...box.tools.keys()].sort(), [...TOOL_NAMES].sort());
});

test('the plugin injects the workingDirectory service its relative-path resolution reads', () => {
  assert.ok(
    inject.includes('workingDirectory'),
    'inject must declare workingDirectory so ctx.workingDirectory is bound on a live Host',
  );
});

test('every registered tool declares a supported, closed object parameter schema', t => {
  const box = createSandbox(t);
  for (const name of TOOL_NAMES) {
    const definition = box.tools.get(name);
    assert.equal(typeof definition.description, 'string', `${name} has no description`);
    assert.ok(definition.description.startsWith('Experiment board:'), `${name} description lacks the prefix`);

    const parameters = definition.parameters;
    assert.doesNotThrow(() => assertSupportedJsonSchema(parameters), `${name} parameters leave the subset`);
    assert.equal(parameters.type, 'object', `${name} parameters are not object-rooted`);
    assert.equal(parameters.additionalProperties, false, `${name} must reject undeclared parameters`);
    assert.equal(typeof parameters.properties, 'object');
    for (const required of parameters.required ?? []) {
      assert.ok(required in parameters.properties, `${name}.required names undeclared "${required}"`);
    }
  }
});

test('every registered tool output schema is supported and renders one text block', t => {
  const box = createSandbox(t);
  for (const name of TOOL_NAMES) {
    const definition = box.tools.get(name);
    assert.doesNotThrow(() => assertSupportedJsonSchema(definition.output.schema, 'output.schema'), `${name} output schema leaves the subset`);
    const blocks = definition.output.render({}, { content: 'rendered' });
    assert.deepEqual(blocks, [{ type: 'text', text: 'rendered' }]);
  }
});

test('the copied subset check rejects every construct the host rejects', () => {
  const invalid = [
    [{ type: 'array', properties: {} }, /properties is not supported on type "array"/],
    [{ type: 'object', additionalProperties: 'no' }, /additionalProperties must be a boolean/],
    [{ type: 'string', minimum: 1 }, /minimum is not a supported keyword/],
    [{ type: 'string', enum: [1] }, /enum must be a non-empty array of string values/],
    [{ type: 'object', properties: {}, required: ['missing'] }, /required names "missing" which is not in properties/],
    [{ type: 'object', oneOf: [] }, /cannot declare both type and oneOf/],
    [{ oneOf: [{ type: 'string' }] }, /oneOf must be an array of at least two schemas/],
    [{ type: ['string', 'number'] }, /type must be a single type string/],
    [{ type: 'string', description: 7 }, /description must be a string/],
  ];
  for (const [schema, pattern] of invalid) {
    assert.throws(() => assertSupportedJsonSchema(schema), pattern);
  }
});

test('the copied subset check accepts the constructs these tools use', () => {
  const valid = {
    type: 'object',
    additionalProperties: false,
    required: ['node'],
    properties: {
      node: { type: 'string', description: 'Node id' },
      status: { type: 'string', enum: ['done', 'active'] },
      cascade: { type: 'boolean' },
      depends_on: { type: 'array', items: { type: 'string' } },
    },
  };
  assert.doesNotThrow(() => assertSupportedJsonSchema(valid));
});