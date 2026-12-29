import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {browserRecoveryToolName} from '../lib/browser-recovery.mjs';
import {ACTION_KEYS} from '../lib/capability-registry.mjs';
import {combineCatalogs} from '../lib/catalog.mjs';
import {clipboardTool} from '../lib/clipboard.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {prepareTool} from '../lib/skill.mjs';
import {STUDIO_OPS} from '../lib/studio-ops/registry.mjs';
import {workspaceObserveTool} from '../lib/workspace.mjs';

const MAX_DESCRIPTION_BYTES = 500;
const MAX_SCHEMA_BYTES = 4096;
const STUDIO_OPS_DIR = fileURLToPath(new URL('../lib/studio-ops/', import.meta.url));
const DOMAIN_REGISTRY_EXPORTS = [
  ['registry-storage.mjs', 'STORAGE_STUDIO_OPS'],
  ['registry-packages-modules.mjs', 'PACKAGES_MODULES_STUDIO_OPS'],
  ['registry-scenario.mjs', 'SCENARIO_STUDIO_OPS'],
  ['registry-preview.mjs', 'PREVIEW_STUDIO_OPS'],
  ['registry-visualizers-table-cube.mjs', 'VISUALIZERS_TABLE_CUBE_STUDIO_OPS'],
  ['registry-visualizers-charts-ml.mjs', 'VISUALIZERS_CHARTS_ML_STUDIO_OPS'],
  ['registry-variables.mjs', 'VARIABLES_STUDIO_OPS'],
  ['registry-connections-db.mjs', 'CONNECTIONS_DB_STUDIO_OPS'],
  ['registry-connections-services.mjs', 'CONNECTIONS_SERVICES_STUDIO_OPS'],
  ['registry-scheduler.mjs', 'SCHEDULER_STUDIO_OPS'],
  ['registry-collaboration.mjs', 'COLLABORATION_STUDIO_OPS'],
  ['registry-admin-workspace.mjs', 'ADMIN_WORKSPACE_STUDIO_OPS'],
];
// Frozen superset baseline of the initial 100 Studio modules (new modules need not edit this list).
const BASELINE_100_MODULES = Object.freeze([
  './access-manage.mjs',
  './admin-inspect.mjs',
  './canvas-nodes-clipboard.mjs',
  './canvas-nodes-commands.mjs',
  './canvas-nodes-delete.mjs',
  './canvas-nodes-inspector.mjs',
  './canvas-nodes-label-edit.mjs',
  './canvas-nodes-label.mjs',
  './canvas-nodes-layout.mjs',
  './canvas-nodes-link-label.mjs',
  './canvas-nodes-palette.mjs',
  './canvas-nodes-port-label.mjs',
  './canvas-nodes-quick-access.mjs',
  './canvas-nodes-setup.mjs',
  './canvas-nodes-view.mjs',
  './canvas-nodes-viewport.mjs',
  './canvas-ports-read.mjs',
  './collaboration-autosave.mjs',
  './collaboration-share.mjs',
  './collaboration-workspace.mjs',
  './connection-card.mjs',
  './connection-clickhouse.mjs',
  './connection-dialog.mjs',
  './connection-manage.mjs',
  './connection-postgres-manage.mjs',
  './connection-postgres.mjs',
  './connection-rest-scenario.mjs',
  './connection-rest-wizard.mjs',
  './connection-selection.mjs',
  './connection-soap.mjs',
  './connection-sqlite-manage.mjs',
  './connection-sqlite-ops.mjs',
  './connection-ui.mjs',
  './connection-warehouse-manage.mjs',
  './connection-warehouse.mjs',
  './connection-xsd-scenario.mjs',
  './connection-xsd-wizard.mjs',
  './derived-component.mjs',
  './module-scenario.mjs',
  './package-open-url.mjs',
  './package-variable.mjs',
  './preview-panel.mjs',
  './preview-table.mjs',
  './scenario-clipboard.mjs',
  './scenario-clone-node.mjs',
  './scenario-execution.mjs',
  './scenario-insert-autolink.mjs',
  './scenario-link-remove.mjs',
  './scenario-link-retarget.mjs',
  './scenario-link.mjs',
  './scenario-notes.mjs',
  './scenario-ports-order.mjs',
  './scenario-preview.mjs',
  './scenario-rename.mjs',
  './scenario-variable-read.mjs',
  './scheduler-jobs.mjs',
  './scheduler-sessions.mjs',
  './scheduler-triggers.mjs',
  './soap-request.mjs',
  './storage-browse.mjs',
  './storage-copy.mjs',
  './storage-files-copy.mjs',
  './storage-files-mutate.mjs',
  './storage-files-zip.mjs',
  './storage-files.mjs',
  './submodel-access.mjs',
  './submodel-structure.mjs',
  './variables-copy.mjs',
  './variables-mapping.mjs',
  './variables-package-list.mjs',
  './variables-scenario-link.mjs',
  './visualizer-card.mjs',
  './visualizer-chart-cube.mjs',
  './visualizer-chart-manage.mjs',
  './visualizer-chart.mjs',
  './visualizer-cluster-profiles.mjs',
  './visualizer-coarse-classes.mjs',
  './visualizer-cube-charts.mjs',
  './visualizer-cube-detail-records.mjs',
  './visualizer-cube-detail-stats.mjs',
  './visualizer-cube-filters.mjs',
  './visualizer-cube-format.mjs',
  './visualizer-cube-layout.mjs',
  './visualizer-cube-manage.mjs',
  './visualizer-cube-measures.mjs',
  './visualizer-data-quality-manage.mjs',
  './visualizer-data-quality.mjs',
  './visualizer-duplicates.mjs',
  './visualizer-ml-manage.mjs',
  './visualizer-regression-report.mjs',
  './visualizer-regression.mjs',
  './visualizer-roc.mjs',
  './visualizer-statistics.mjs',
  './visualizer-table-detail.mjs',
  './visualizer-table-layout.mjs',
  './visualizer-table-manage.mjs',
  './visualizer-table-wizard-preview.mjs',
  './visualizer-table.mjs',
  './web-services-modes.mjs',
  './web-services.mjs',
]);

// Known conditional core runtime action_keys outside ACTION_KEYS.
const EXPECTED_CORE_ACTION_KEYS = Object.freeze([
  'connection.timeline',
  'package.save_as',
  'package.save_checkpoint',
  'storage.download',
  'storage.export_destination',
  'storage.list',
  'storage.source',
  'workspace.observe',
  'workspace.reload_graph',
  'workspace.step',
]);
const EXPECTED_CORE_PREFIXES = Object.freeze([
  'artifact.',
  'exports.',
  'imports.',
  'javascript.',
  'link.',
  'node.',
  'operation.',
  'request.',
  'tool.',
  'transform.',
  'ui.',
]);
const REMOTE_USER_PROFILE_TOOLS = Object.freeze(['find', 'search', 'read', 'grep', 'glob', 'list', 'tree']);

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

function parseDomainRegistryFile(fileName, exportName) {
  const src = readFileSync(join(STUDIO_OPS_DIR, fileName), 'utf8');
  const marker = `export const ${exportName} = Object.freeze([`;
  const idx = src.indexOf(marker);
  assert.ok(idx >= 0, `${fileName}: missing ${marker}`);
  const importsPart = src.slice(0, idx);
  const rest = src.slice(idx + marker.length);
  const endIdx = rest.indexOf(']);');
  assert.ok(endIdx >= 0, `${fileName}: missing ]);`);
  const symToModule = new Map();
  for (const line of importsPart.split('\n')) {
    if (!line.trim()) continue;
    const match = line.match(/^import\s+\{\s*([^}]+)\s*\}\s+from\s+(['"])(\.\/[A-Za-z0-9_-]+\.mjs)\2;$/);
    assert.ok(match, `${fileName}: unexpected import line: ${line}`);
    for (const sym of match[1].split(',').map(item => item.trim()).filter(Boolean)) {
      symToModule.set(sym, match[3]);
    }
  }
  const orderedSymbols = rest.slice(0, endIdx).split(',').map(item => item.trim()).filter(Boolean);
  return {symToModule, orderedSymbols};
}

function validateStudioIdentities(entries, coreReserved) {
  const moduleOwner = new Map();
  const seenSymbols = new Set();
  const seenTools = new Set();
  const seenKeys = new Set();
  const coreTools = new Set(coreReserved.tools);
  const coreKeys = new Set(coreReserved.action_keys);
  for (const {domain, module, symbol, tool, action_key} of entries) {
    assert.ok(tool.startsWith('dock_'), `${domain}/${symbol}: tool must start with dock_, got ${tool}`);
    if (moduleOwner.has(module)) {
      assert.equal(moduleOwner.get(module), domain, `module ${module} spans ${moduleOwner.get(module)} and ${domain}`);
    }
    moduleOwner.set(module, domain);
    assert.equal(seenSymbols.has(symbol), false, `duplicate symbol ${symbol}`);
    seenSymbols.add(symbol);
    assert.equal(seenTools.has(tool), false, `duplicate tool ${tool}`);
    seenTools.add(tool);
    assert.equal(seenKeys.has(action_key), false, `duplicate action_key ${action_key}`);
    seenKeys.add(action_key);
    assert.equal(coreTools.has(tool), false, `tool ${tool} collides with core-reserved-identities.json`);
    assert.equal(coreKeys.has(action_key), false, `action_key ${action_key} collides with core-reserved-identities.json`);
    assert.equal(
      coreReserved.action_key_prefixes.some(prefix => action_key.startsWith(prefix)),
      false,
      `action_key ${action_key} uses reserved core prefix`,
    );
  }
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

test('all 12 domain registries and manifests match runtime STUDIO_OPS 1:1 with dock_ prefix and domain isolation', async () => {
  const diskRegistries = readdirSync(STUDIO_OPS_DIR).filter(name => /^registry-.+\.mjs$/.test(name)).toSorted();
  assert.deepEqual(diskRegistries, DOMAIN_REGISTRY_EXPORTS.map(([name]) => name).toSorted());
  const diskManifests = readdirSync(STUDIO_OPS_DIR).filter(name => /^registry-.+\.manifest\.json$/.test(name)).toSorted();
  assert.deepEqual(
    diskManifests,
    DOMAIN_REGISTRY_EXPORTS.map(([name]) => name.replace(/\.mjs$/, '.manifest.json')).toSorted(),
  );

  const coreReserved = JSON.parse(readFileSync(join(STUDIO_OPS_DIR, 'core-reserved-identities.json'), 'utf8'));
  const combined = [];
  const allModules = new Set();
  for (const [fileName, exportName] of DOMAIN_REGISTRY_EXPORTS) {
    const mod = await import(new URL(`../lib/studio-ops/${fileName}`, import.meta.url).href);
    const ops = mod[exportName];
    assert.ok(Array.isArray(ops), `${fileName}: missing ${exportName}`);
    const {symToModule, orderedSymbols} = parseDomainRegistryFile(fileName, exportName);
    assert.equal(orderedSymbols.length, ops.length, `${fileName}: symbol count mismatch`);
    const runtimeEntries = orderedSymbols.map((symbol, index) => ({
      module: symToModule.get(symbol),
      symbol,
      tool: ops[index].tool.name,
      action_key: ops[index].action.action_key,
    })).sort((a, b) => a.module.localeCompare(b.module) || a.symbol.localeCompare(b.symbol));
    const manifestName = fileName.replace(/\.mjs$/, '.manifest.json');
    const manifestEntries = JSON.parse(readFileSync(join(STUDIO_OPS_DIR, manifestName), 'utf8'));
    assert.deepEqual(manifestEntries, runtimeEntries, `${manifestName} does not match runtime ${exportName}`);
    for (const entry of runtimeEntries) {
      allModules.add(entry.module);
      combined.push({domain: fileName, ...entry});
    }
  }

  validateStudioIdentities(combined, coreReserved);
  // Superset check: baseline 100 modules remain registered while new modules need not edit this test.
  for (const baselineModule of BASELINE_100_MODULES) {
    assert.ok(allModules.has(baselineModule), `missing baseline module ${baselineModule}`);
  }
  assert.equal(combined.length, STUDIO_OPS.length);
  // Adding 2 operations in 2 different domains touches 0 shared manifest/registry files.
  const twoDomainDelta = [
    {domain: 'registry-storage.mjs', module: './storage-new.mjs', symbol: 'storageNewOp', tool: 'dock_storage_new', action_key: 'storage.new'},
    {domain: 'registry-scheduler.mjs', module: './scheduler-new.mjs', symbol: 'schedulerNewOp', tool: 'dock_scheduler_new', action_key: 'scheduler.new'},
  ];
  validateStudioIdentities([...combined, ...twoDomainDelta], coreReserved);
  assert.throws(
    () => validateStudioIdentities([
      ...combined,
      {domain: 'registry-scheduler.mjs', module: './storage-copy.mjs', symbol: 'dupModuleCrossOp', tool: 'dock_dup_mod', action_key: 'scheduler.dup_mod'},
    ], coreReserved),
    /spans/,
  );
  // Multiple distinct symbols from the same module within its own domain are allowed.
  validateStudioIdentities([
    ...combined,
    {domain: 'registry-storage.mjs', module: './storage-copy.mjs', symbol: 'storageCopyExtraOp', tool: 'dock_storage_copy_extra', action_key: 'storage.copy_extra'},
  ], coreReserved);
});

test('core-reserved-identities.json matches synthetic 31 core tools + 7 remote tools and rejects collisions', () => {
  const coreReserved = JSON.parse(readFileSync(join(STUDIO_OPS_DIR, 'core-reserved-identities.json'), 'utf8'));
  const rt = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    execute: async () => ({}),
    allowCandidate: true,
    cacheDirectory: '/tmp/noop-cache',
    artifactStore: {},
    nodeApplyHandlers: new Map([['imports.text', {}]]),
    nodeApplyDriverFactory: () => ({}),
  });
  // Synthetic superset across mutually exclusive classic/executor groups (bridge.mjs:528-532);
  // dock_browser_recovery is a temporary lease outside combineCatalogs' hash.
  const coreLocalTools = [
    ...rt.tools,
    clipboardTool,
    prepareTool,
    workspaceObserveTool,
    {name: browserRecoveryToolName},
    {name: 'dock_diagnostics'},
  ];
  assert.equal(coreLocalTools.length, 31);
  const expectedTools = [...new Set([...coreLocalTools.map(tool => tool.name), ...REMOTE_USER_PROFILE_TOOLS])].toSorted();
  assert.deepEqual(coreReserved.tools, expectedTools);
  assert.deepEqual(coreReserved.action_key_prefixes, [...EXPECTED_CORE_PREFIXES]);
  assert.deepEqual(coreReserved.action_keys, [...EXPECTED_CORE_ACTION_KEYS]);
  for (const key of ACTION_KEYS) {
    assert.ok(
      coreReserved.action_keys.includes(key) || coreReserved.action_key_prefixes.some(prefix => key.startsWith(prefix)),
      `ACTION_KEYS entry ${key} not covered by core-reserved-identities.json`,
    );
  }
  const synthetic = combineCatalogs({
    remote: REMOTE_USER_PROFILE_TOOLS.map(name => ({name})),
    browser: [],
    local: [...coreLocalTools, ...STUDIO_OPS.map(op => op.tool)],
  });
  assert.equal(synthetic.tools.length, REMOTE_USER_PROFILE_TOOLS.length + coreLocalTools.length + STUDIO_OPS.length);

  // Positive case: #2262 workspace.tabs is allowed because workspace. prefix is not reserved.
  validateStudioIdentities([
    {domain: 'registry-admin-workspace.mjs', module: './workspace-tabs.mjs', symbol: 'workspaceTabsOp', tool: 'dock_workspace_tabs', action_key: 'workspace.tabs'},
  ], coreReserved);

  // Negative cases: duplicates, non-dock_ tool, core keys, and core prefixes must all fail.
  for (const [label, bad] of [
    ['non-dock_', {tool: 'custom_op', action_key: 'storage.custom'}],
    ['core tool', {tool: 'dock_storage_list', action_key: 'storage.custom'}],
    ['remote tool', {tool: 'find', action_key: 'storage.custom'}],
    ['workspace.step', {tool: 'dock_ws_step', action_key: 'workspace.step'}],
    ['connection.timeline', {tool: 'dock_conn_tl', action_key: 'connection.timeline'}],
    ['operation.inspect', {tool: 'dock_op_ins', action_key: 'operation.inspect'}],
    ['storage.download', {tool: 'dock_st_dl', action_key: 'storage.download'}],
    ['artifact.large.native', {tool: 'dock_art_lg', action_key: 'artifact.large.native'}],
  ]) {
    assert.throws(
      () => validateStudioIdentities([
        {domain: 'registry-storage.mjs', module: './bad.mjs', symbol: 'badOp', ...bad},
      ], coreReserved),
      label,
    );
  }
});
