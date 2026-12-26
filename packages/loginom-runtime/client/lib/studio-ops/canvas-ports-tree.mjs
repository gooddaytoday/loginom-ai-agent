import { columnsSurface } from './canvas-ports-columns-browser.mjs';
import { treeSurface } from './canvas-ports-tree-browser.mjs';
import { runColumns, validatePortWizardReceipt, portWizardIdentity } from './canvas-ports-wizard.mjs';
import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const treeKey = 'studio.canvas.ports.tree';
const label = { type: 'string', maxLength: 240 };
const name = { ...label, minLength: 1 };

const treeFields = {
  inspect_tree: [],
  set_tree_auto_sync: ['enabled', 'disposition'],
  move_tree_node: ['node_path', 'direction', 'disposition'],
  add_tree_node: ['node_path', 'relation', 'new_node', 'disposition'],
  replace_tree_from_json: ['json', 'expected', 'expected_target', 'disposition'],
};
const treeMode = { enum: Object.keys(treeFields) };
const treeRowFields = {
  name, label,
  parent: { oneOf: [{ type: 'integer', minimum: 0 }, { const: null }] },
  type: { enum: [1, 2, 3, 4, 5, 6, null] },
  array: { type: 'boolean' },
  container: { type: 'boolean' },
};
const treeRows = {
  type: 'array', maxItems: 200, items: studioObjectSchema({
    ...treeRowFields,
    connected_to_index: { type: 'integer', minimum: 0 },
    source_name: label,
    index: { type: 'integer', minimum: -1 },
  }, Object.keys(treeRowFields)),
};
const treeSnapshot = studioObjectSchema({
  source: treeRows, target: treeRows, auto_sync: { enum: [true, false, null] },
});

export const canvasPortsTreeOp = {
  tool: {
    name: 'dock_canvas_ports_tree',
    description: 'Inspect both tree schemas, set autosync, move a tree node among siblings, or explicitly replace a schema from JSON text. Verifies the reopened result. See references/studio/canvas-ports-tree.md.',
    inputSchema: studioObjectSchema({ operation_id: STUDIO_ID_SCHEMA, ...portWizardIdentity, mode: treeMode,
      enabled: { type: 'boolean' }, disposition: { enum: ['apply', 'cancel'] },
      node_path: { type: 'array', minItems: 1, maxItems: 32, items: name }, direction: { enum: ['up', 'down'] },
      relation: { enum: ['child', 'sibling'] }, new_node: studioObjectSchema({
        name, label, type: treeRowFields.type, array: treeRowFields.array, container: treeRowFields.container,
      }),
      json: { type: 'string', minLength: 2, maxLength: 32_000 },
      expected: treeSnapshot,
      expected_target: { type: 'array', minItems: 1, maxItems: 200, items: studioObjectSchema(treeRowFields) },
    }, ['operation_id', ...Object.keys(portWizardIdentity), 'mode']),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: treeKey, revision: '1', capability: treeKey, timeout_ms: 35_000,
    output_schema: studioObjectSchema({
      ...portWizardIdentity, mode: treeMode, package_saved: { const: false },
      tree: treeSnapshot,
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const required = Object.hasOwn(treeFields, request.mode) && treeFields[request.mode];
    const fields = Object.keys(request).filter(key => key !== 'operation_id' && key !== 'mode' && !Object.hasOwn(portWizardIdentity, key));
    if (!required || fields.length !== required.length || fields.some(key => !required.includes(key)))
      throw Error('Supply the inputs for the selected tree operation');
    if (request.mode === 'add_tree_node' && (request.new_node.container !== (request.new_node.type === null)
      || [request.new_node.name, request.new_node.label].some(value => /[\x00-\x1f\x7f]/.test(value))))
      throw Error('A container has no scalar type and tree names and labels are single-line');
    if (request.mode === 'replace_tree_from_json') {
      let value;
      try { value = JSON.parse(request.json); } catch { throw Error('Supply valid JSON text'); }
      if (!value || typeof value !== 'object') throw Error('A JSON object or array is required');
      const [root, ...rest] = request.expected_target;
      if (root.parent !== null || rest.some((row, index) => row.parent === null || row.parent >= index + 1))
        throw Error('Supply the expected replacement tree in parent-first order');
    }
    return prepareStudioScenario(request, context);
  },
  browserCode: task => makeStudioBrowserCode(runColumns, task, columnsSurface, makeStudioReceipt, treeKey, treeMoveDraft, null, checkTreeAddition, treeSurface),
  validateReceipt: validatePortWizardReceipt,
  uncertainCode: 'CANVAS_TREE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id before touching the port again.',
};

function treeMoveDraft(tree, path, direction) {
  const siblings = new Map();
  for (const [index, row] of tree.target.entries()) {
    if (!siblings.has(row.parent)) siblings.set(row.parent, []);
    siblings.get(row.parent).push(index);
  }
  let index = null;
  for (const name of path) {
    const matches = (siblings.get(index) ?? []).filter(i => tree.target[i].name === name);
    if (matches.length !== 1) throw Error('The tree node path is unavailable or ambiguous');
    [index] = matches;
  }
  const row = tree.target[index];
  const peers = siblings.get(row.parent);
  const position = peers.indexOf(index);
  const destination = position + (direction === 'up' ? -1 : 1);
  if (row.parent === null || peers[destination] === undefined
    || peers.some((peer, siblingIndex) => tree.target[peer].index !== siblingIndex))
    throw Error('An ordered adjacent sibling is required');
  [peers[position], peers[destination]] = [peers[destination], peers[position]];
  const order = [];
  const visit = parent => {
    for (const child of siblings.get(parent) ?? []) {
      order.push(child);
      visit(child);
    }
  };
  visit(null);
  const newIndices = new Map(order.map((old, current) => [old, current]));
  return {
    ...tree,
    source: tree.source.map(input => input.connected_to_index === undefined
      ? input : { ...input, connected_to_index: newIndices.get(input.connected_to_index) }),
    target: order.map(old => {
      const current = tree.target[old];
      return current.parent === null ? current : {
        ...current, parent: newIndices.get(current.parent),
        ...(current.parent === row.parent && { index: peers.indexOf(old) }),
      };
    }),
  };
}

function checkTreeAddition(before, parameters) {
  let selected = null;
  for (const name of parameters.node_path) {
    const matches = before.target.flatMap((row, i) => row.parent === selected && row.name === name ? [i] : []);
    if (matches.length !== 1) throw Error('The tree node path is unavailable or ambiguous');
    [selected] = matches;
  }
  const node = before.target[selected];
  const parent = parameters.relation === 'sibling' ? node.parent : selected;
  const siblings = before.target.filter(row => row.parent === parent);
  const added = parameters.new_node;
  if (parent === null || !before.target[parent].container || siblings.some(row => row.name === added.name)
    || (parameters.relation === 'sibling' && siblings.at(-1) !== node))
    throw Error('Use a container or its last child with an unused sibling name');
  return after => {
    if (!after || after.target.length !== before.target.length + 1) return null;
    const index = after.target.findIndex(row => row.parent === parent && row.name === added.name);
    const found = after.target[index];
    if (!found || Object.keys(added).some(key => found[key] !== added[key])
      || found.connected_to_index !== undefined || found.source_name
      || found.index !== siblings.length || after.target.some(row => row.parent === index)
      || after.source.some(row => row.connected_to_index === index)) return null;
    const undoIndex = value => value > index ? value - 1 : value;
    return {
      ...after,
      target: after.target.filter(row => row !== found).map(row => ({ ...row, parent: undoIndex(row.parent) })),
      source: after.source.map(row => row.connected_to_index === undefined
        ? row : { ...row, connected_to_index: undoIndex(row.connected_to_index) }),
    };
  };
}
