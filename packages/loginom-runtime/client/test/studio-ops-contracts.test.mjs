import assert from 'node:assert/strict';
import test from 'node:test';
import {STUDIO_OPS} from '../lib/studio-ops/registry.mjs';

const MAX_DESCRIPTION_BYTES = 500;
const MAX_SCHEMA_BYTES = 4096;

// Ratchet-only allowlists for legacy operations measured on studio-capabilities.
// Entries may shrink (and must be removed once <= base limit) but never grow.
const LEGACY_DESCRIPTION_BYTES = {
  dock_connection_card: 1702,
  dock_connection_manage: 1611,
  dock_connection_postgres: 1336,
  dock_connection_rest: 1689,
  dock_connection_sqlite_manage: 502,
  dock_connection_warehouse: 535,
  dock_soap_request: 699,
  dock_visualizer_chart: 827,
  dock_visualizer_chart_manage: 778,
  dock_visualizer_cube_charts: 2227,
  dock_visualizer_cube_detail_records: 2064,
  dock_visualizer_cube_detail_stats: 939,
  dock_visualizer_cube_filters: 1622,
  dock_visualizer_cube_format: 1530,
  dock_visualizer_cube_layout: 940,
  dock_visualizer_cube_manage: 1530,
  dock_visualizer_cube_measures: 2192,
  dock_visualizer_data_quality: 513,
  dock_visualizer_data_quality_manage: 660,
  dock_visualizer_table: 2013,
  dock_visualizer_table_detail: 783,
  dock_visualizer_table_layout: 3026,
  dock_visualizer_table_manage: 581,
  dock_visualizer_table_wizard_preview: 564,
};

const LEGACY_SCHEMA_BYTES = {
  dock_connection_soap: 5572,
  dock_derived_component: 4259,
  dock_scheduler_triggers: 8752,
  dock_visualizer_chart: 7665,
  dock_visualizer_cube_detail_records: 5699,
  dock_visualizer_duplicates: 4206,
};

const SCHEMA_INTENT_KEYS = [
  'type',
  'properties',
  'items',
  'prefixItems',
  'enum',
  'const',
  '$ref',
  'additionalProperties',
  'oneOf',
  'anyOf',
  'allOf',
];

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);

function walkSchema(node, path, visit) {
  if (!isObject(node)) return;
  visit(node, path);
  if (isObject(node.properties)) {
    for (const [key, child] of Object.entries(node.properties)) walkSchema(child, `${path}.${key}`, visit);
  }
  if (isObject(node.items)) walkSchema(node.items, `${path}[]`, visit);
  for (const combiner of ['oneOf', 'anyOf', 'allOf']) {
    if (!Array.isArray(node[combiner])) continue;
    node[combiner].forEach((branch, index) => walkSchema(branch, `${path}.${combiner}[${index}]`, visit));
  }
  for (const defs of ['$defs', 'definitions']) {
    if (!isObject(node[defs])) continue;
    for (const [key, child] of Object.entries(node[defs])) walkSchema(child, `${path}.${defs}.${key}`, visit);
  }
  if (isObject(node.additionalProperties)) walkSchema(node.additionalProperties, `${path}.*`, visit);
}

test('all STUDIO_OPS have unique identities, flat provider-safe inputSchemas, and top-level mutates_package', () => {
  assert.ok(STUDIO_OPS.length >= 103);
  assert.equal(new Set(STUDIO_OPS.map(op => op.tool.name)).size, STUDIO_OPS.length);
  assert.equal(new Set(STUDIO_OPS.map(op => op.action.action_key)).size, STUDIO_OPS.length);

  for (const op of STUDIO_OPS) {
    const name = op.tool.name;
    const schema = op.tool.inputSchema;
    assert.equal(schema.type, 'object', `${name}: root inputSchema.type must be "object"`);
    assert.ok(isObject(schema.properties) && Object.keys(schema.properties).length > 0,
      `${name}: root inputSchema.properties must be non-empty`);
    assert.equal(schema.oneOf, undefined, `${name}: root oneOf is forbidden`);
    assert.equal(schema.anyOf, undefined, `${name}: root anyOf is forbidden`);
    assert.equal(schema.allOf, undefined, `${name}: root allOf is forbidden`);
    assert.equal(Object.hasOwn(op.action, 'mutates_package'), false,
      `${name}: mutates_package must be on the top-level op, not inside action`);

    walkSchema(schema, name, (node, path) => {
      assert.equal(node.allOf, undefined, `${path}: allOf is unsupported by OpenAI lowering`);
      assert.equal(node.if, undefined, `${path}: if is unsupported by OpenAI lowering`);
      assert.equal(node.then, undefined, `${path}: then is unsupported by OpenAI lowering`);
      assert.equal(node.else, undefined, `${path}: else is unsupported by OpenAI lowering`);
      assert.ok(SCHEMA_INTENT_KEYS.some(key => key in node),
        `${path}: schema node lacks type/enum/const/combiner intent (keys: ${Object.keys(node).join(', ')})`);
      if (Array.isArray(node.enum)) {
        const nonStrings = node.enum.filter(item => typeof item !== 'string');
        assert.deepEqual(nonStrings, [], `${path}: inputSchema enum must contain strings only`);
      }
    });
  }

  const scheduler = STUDIO_OPS.find(op => op.tool.name === 'dock_scheduler_sessions');
  const propertySchema = scheduler.tool.inputSchema.properties.property;
  assert.ok(Array.isArray(propertySchema.anyOf), 'dock_scheduler_sessions.property must use anyOf');
  assert.ok(propertySchema.anyOf.some(branch => branch.type === 'null'),
    'dock_scheduler_sessions.property must allow null via type:"null"');
  assert.equal(propertySchema.anyOf.some(branch => Object.hasOwn(branch, 'const') && branch.const === null), false,
    'dock_scheduler_sessions.property must not use {const:null} (breaks @ai-sdk/google)');
});

test('all STUDIO_OPS respect description and inputSchema UTF-8 byte budgets with ratchet allowlists', () => {
  const names = new Set(STUDIO_OPS.map(op => op.tool.name));
  for (const [label, allowlist, limit, measure] of [
    ['description', LEGACY_DESCRIPTION_BYTES, MAX_DESCRIPTION_BYTES, op => Buffer.byteLength(op.tool.description)],
    ['inputSchema', LEGACY_SCHEMA_BYTES, MAX_SCHEMA_BYTES, op => Buffer.byteLength(JSON.stringify(op.tool.inputSchema))],
  ]) {
    for (const key of Object.keys(allowlist)) {
      assert.ok(names.has(key), `stale ${label} allowlist key not in STUDIO_OPS: ${key}`);
    }
    for (const op of STUDIO_OPS) {
      const name = op.tool.name;
      const size = measure(op);
      if (!Object.hasOwn(allowlist, name)) {
        assert.ok(size <= limit, `${name} ${label} is ${size} B (limit ${limit} B)`);
        continue;
      }
      assert.ok(size <= allowlist[name], `${name} ${label} grew to ${size} B (allowlist ${allowlist[name]} B)`);
      assert.ok(size > limit, `${name} ${label} shrank to ${size} B (<= ${limit} B); remove it from allowlist`);
    }
  }
});
