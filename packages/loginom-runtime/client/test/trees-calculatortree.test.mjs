import test from 'node:test';
import assert from 'node:assert/strict';
import {NODE_TYPES} from '../lib/node-contracts.mjs';

test('tree calculator has one typed tree input and output and no tabular ports', () => {
  const definition = NODE_TYPES['trees.calculator'];
  assert.equal(definition?.icon_class, 'bg-vendor-icon-calctree');
  assert.deepEqual(definition.input_kinds, ['tree']);
  assert.deepEqual(definition.output_kinds, ['tree']);
  assert.equal(definition.tree_inputs, 1);
  assert.equal(definition.tree_outputs, 1);
  assert.equal(definition.tabular_inputs, 0);
  assert.equal(definition.tabular_outputs, 0);
});

test('tree calculator admits JavaScript and rejects variable inputs and tree mapping edits', async () => {
  const {createCandidateNodeSupport} = await import('../lib/node-support.mjs');
  const handlers = createCandidateNodeSupport({}).nodeApplyHandlers;
  const handler = handlers.get('trees.calculator');
  assert.deepEqual(handler?.modes, ['javascript']);
  const request = {
    target: {kind: 'new'},
    inputs: [{input: 0, output: 0}],
    mappings: [],
    finish: 'execute',
    read: {ports: [0]},
  };
  handler.validate({tree_expression: {code: 'return undefined;'}}, 'javascript', request);
  assert.throws(() => handler.validate({tree_expression: {code: '42'}}, 'javascript',
    {...request, variable_inputs: [{input: 1}]}), /variables/);
  assert.throws(() => handler.validate({tree_expression: {code: '42'}}, 'javascript',
    {...request, mappings: [{port: 0}]}), /mapping/);
  assert.throws(() => handler.validate({tree_expression: {code: '42'}}, 'javascript',
    {...request, inputs: [{input: 0, output: 0, replace_existing: true}]}), /replacement/);
  assert.throws(() => handler.validate({}, 'javascript', request), /Expr1/);
});

test('tree calculator preflight binds the original typed source in the prepared graph', async () => {
  const {treeCalculatorInput} = await import('../lib/trees-calculatortree-node.mjs');
  const source = {document_id: 'doc', workflow_id: 'workflow', node_id: 'source'};
  const target = {...source, node_id: 'calculator'};
  const request = {document_id: 'doc', workflow_ref: {workflow_id: 'workflow'}, target: {kind: 'existing', ref: target}, inputs: []};
  const graph = {
    complete: true, document_id: 'doc', workflow_ref: {workflow_id: 'workflow'},
    nodes: [{ref: source, output_kinds: {0: 'tree'}}, {ref: target, type: 'trees.calculator', input_kinds: {0: 'tree'}}],
    links: [{source: 'source', output: 0, target: 'calculator', input: 0}],
  };
  assert.deepEqual(treeCalculatorInput(request, graph), {source, output: 0});
  assert.throws(() => treeCalculatorInput(request, {...graph, links: []}), /input 0/);
  assert.throws(() => treeCalculatorInput(request,
    {...graph, variable_links: [{target: 'calculator'}]}), /variables/);
  assert.throws(() => treeCalculatorInput(request,
    {...graph, nodes: [{ref: source, output_kinds: {0: 'data'}}, graph.nodes[1]]}), /typed tree source/);
});

test('tree calculator admits reserved names for tree property reads and still refuses calls', async () => {
  const {createCandidateNodeSupport} = await import('../lib/node-support.mjs');
  const handler = createCandidateNodeSupport({}).nodeApplyHandlers.get('trees.calculator');
  const request = {target: {kind: 'existing'}, inputs: [], mappings: [], finish: 'execute', read: {ports: [0]}};
  const validate = code => handler.validate({tree_expression: {name: 'Total', code}}, 'javascript', request);
  validate('return $Root.Order.Promise * 2 + $Root.Order.require;');
  validate('$Root.Order.Items[0]?.Promise * 2');
  validate('return $Root.Order.Total + ;');

  for (const code of [
    'return require("example");',
    'return import("example");',
    'export const total = 2;',
    'return new Promise(resolve => resolve(2));',
    'return $Root.Order.require();',
    'return ($Root.Order.require)?.();',
    'return new ($Root.Order.Promise)(2);',
    'return $Root.Order.require.call(null);',
    'return $Root.Order.require`example`;',
    'let flag = false; flag ||= true; return require("example");',
    'const amount = 1_000; return new Promise(resolve => resolve(amount));',
    'const broken = @; return require("example");',
  ]) assert.throws(() => validate(code), /does not support modules, promises/);
});

test('tree calculator retains an exact complete typed result from its owned execution', async () => {
  const {treeCalculatorOutput} = await import('../lib/trees-calculatortree-readback.mjs');
  const output = {
    port: 0, port_guid: 'output', port_kind: 'tree', fresh: true,
    freshness_basis: 'completed_execution_port_source', execution_id: 'exec', sample_complete: true,
    tree: {
      complete: true, node_count: 2, schema: [{path: ''}, {path: '/Value'}],
      instances: [{path: ''}, {path: '/Value', type: 'integer', value: '9007199254740993'}],
    },
  };
  assert.equal(treeCalculatorOutput(output, 'exec'), output);
  assert.throws(() => treeCalculatorOutput({...output, execution_id: 'older'}, 'exec'), /fresh/);
  assert.throws(() => treeCalculatorOutput({...output, sample_complete: false}, 'exec'), /complete/);
  assert.throws(() => treeCalculatorOutput({...output, port_kind: 'table'}, 'exec'), /tree/);
});

test('tree calculator sends function-body code unchanged to its owned editor before native Next', async () => {
  const {configureTreeCalculator} = await import('../lib/trees-calculatortree-procedure.mjs');
  const owner = {verified: true, document_id: 'doc', workflow_id: 'workflow', node_id: 'node', surface: 'wizard'};
  const root = 'MF;TF;WizrdMCF';
  let stage = 'tree_calculator';
  let code = '';
  const gestures = [];
  const snapshot = () => ({
    prepared_node_context: owner,
    wizard: {status: 'observed', root_tid: root, root_ref: 'root', stage},
    node_tree_calculator: {verified: true, selected: 'record', expressions: [{id: 'record', name: 'Expr1', code}]},
    ui: {elements: [
      {tid: root + ';CalcTreeWizard;cmpExpression', ref: 'editor', allowed_actions: ['replace_expression'],
        calculator_editor: {mode: 'javascript', selected_expression: {tid: 'row'}, document: {text: code, full_text_verified: true}}},
      {tid: root + ';btnNext', ref: 'next', allowed_actions: ['wizard_step']},
    ]},
  });
  const result = await configureTreeCalculator({
    async observe({ready}) {
      const current = snapshot();
      assert.equal(ready(current), true);
      return current;
    },
    async perform({initialObservation, ready, resolve}) {
      assert.equal(ready(initialObservation), true);
      const action = resolve(initialObservation);
      gestures.push(action);
      if (action.verb === 'replace_expression') code = action.text;
      if (action.verb === 'wizard_step') stage = 'done';
    },
  }, {tree_expression: {code: 'return 2 * 3;'}}, {request: {target: {kind: 'new'}, finish: 'done'}});
  assert.deepEqual(gestures, [
    {verb: 'replace_expression', ref: 'editor', text: 'return 2 * 3;'},
    {verb: 'wizard_step', ref: 'next', expected_stage: ['tree_output_mapping', 'done']},
  ]);
  assert.equal(result.validation.status, 'accepted_by_loginom_next');
  assert.equal(result.configuration.expressions[0].name, 'Expr1');
  assert.match(result.configuration.expressions[0].source_sha256, /^[0-9a-f]{64}$/);
});

test('tree calculator readback requires the accepted draft and committed wizard for the same node', async () => {
  const {treeCalculatorConfigurationReadback} = await import('../lib/trees-calculatortree-readback.mjs');
  const node = {document_id: 'doc', workflow_id: 'workflow', node_id: 'calculator'};
  const phase = (name, value) => ({phase: name, status: 'verified', receipt_id: 'op:' + name,
    value: {verified: true, cleanup_complete: true, ...value}});
  const phases = [
    phase('configure', {configuration: {verified: true, node_context: node, expressions: []},
      validation: {status: 'accepted_by_loginom_next'}}),
    phase('node_finish', {settings_applied: true}),
    phase('output_mapping', {}),
    phase('finish', {settings_applied: true}),
  ];
  const result = treeCalculatorConfigurationReadback({node, phases, operation_id: 'op'});
  assert.equal(result.kind, 'tree_calculator');
  assert.equal(result.package_persistence_verified, false);
  assert.throws(() => treeCalculatorConfigurationReadback({node: {...node, node_id: 'other'}, phases, operation_id: 'op'}), /owner/);
  assert.throws(() => treeCalculatorConfigurationReadback({node, phases: phases.slice(0, -1), operation_id: 'op'}), /finish/);
});

for (const {action, button, ref, expected, refreshChange} of [
  {action: 'move_up', button: 'btnExprUp', ref: 'up', expected: ['ScratchTotal', 'GrandTotal']},
  {action: 'delete', button: 'btnDelExpr', ref: 'delete', expected: ['GrandTotal']},
  {action: 'delete', button: 'btnDelExpr', ref: 'delete', refreshChange: 'selection'},
  {action: 'move_up', button: 'btnExprUp', ref: 'up', refreshChange: 'inventory'},
]) test('tree calculator ' + action + ' after epoch refresh with ' + (refreshChange ?? 'unchanged selection and inventory'), async () => {
  const {configureTreeCalculator} = await import('../lib/trees-calculatortree-procedure.mjs');
  const owner = {verified: true, document_id: 'doc', workflow_id: 'workflow', node_id: 'node', surface: 'wizard'};
  const root = 'MF;TF;WizrdMCF';
  let stage = 'tree_calculator';
  const expressions = [{id: 'first', name: 'GrandTotal', code: 'return 1;'}, {id: 'second', name: 'ScratchTotal', code: '2'}];
  let selected = 'second';
  const gestures = [];
  const snapshot = () => ({
    prepared_node_context: owner,
    wizard: {status: 'observed', root_tid: root, root_ref: 'root', stage},
    node_tree_calculator: {verified: true, selected, expressions: structuredClone(expressions)},
    ui: {elements: [
      {tid: root + ';CalcTreeWizard;' + button, ref, allowed_actions: ['click']},
      {tid: root + ';btnNext', ref: 'next', allowed_actions: ['wizard_step']},
    ]},
  });
  const configure = () => configureTreeCalculator({
    async observe({ready}) {
      const current = snapshot();
      assert.equal(ready(current), true);
      return current;
    },
    async perform({initialObservation, resolve}) {
      let action = resolve(initialObservation);
      if (action.ref === ref) {
        // The first attempt receives a pre-gesture epoch refusal.
        if (refreshChange === 'selection') selected = 'first';
        if (refreshChange === 'inventory') expressions[0].code = 'return 3;';
        action = resolve(snapshot());
      }
      gestures.push(action);
      if (action.ref === 'up') expressions.reverse();
      if (action.ref === 'delete') {
        expressions.splice(expressions.findIndex(item => item.id === selected), 1);
        selected = 'first';
      }
      if (action.ref === 'next') stage = 'done';
    },
  }, {tree_expression: {action, name: 'ScratchTotal'}}, {request: {target: {kind: 'existing'}, finish: 'done'}});
  if (refreshChange) {
    await assert.rejects(configure, /inventory changed before editing/);
    assert.deepEqual(gestures, []);
    assert.deepEqual(expressions.map(item => item.name), ['GrandTotal', 'ScratchTotal']);
    return;
  }
  const result = await configure();
  assert.deepEqual(gestures.map(action => action.ref), [ref, 'next']);
  assert.deepEqual(result.configuration.expressions.map(expression => expression.name), expected);
});

test('tree calculator rereads an owned result with same-named leaves in different branches', async () => {
  const {createCandidateNodeSupport} = await import('../lib/node-support.mjs');
  const {buildNodeReadRequest} = await import('../lib/node-read-contract.mjs');
  const {validateNodeApplyRequest} = await import('../lib/node-apply.mjs');
  const node = {document_id: 'doc', workflow_id: 'workflow', node_id: 'calculator'};
  const schema = [
    {path: '', name: 'Root', label: 'Root', type: 'object'},
    {path: '/Left', name: 'Left', label: 'Left', type: 'object'},
    {path: '/Left/Value', name: 'Value', label: 'Left value', type: 'integer'},
    {path: '/Right', name: 'Right', label: 'Right', type: 'object'},
    {path: '/Right/Value', name: 'Value', label: 'Right value', type: 'integer'},
  ];
  const source = {
    parameters: {contract_revision: '1.0.0', target: {type: 'trees.calculator'},
      workflow_ref: {workflow_id: node.workflow_id, prefix: 'MF;TF-1',
        tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', navigation_path: [{tid: 'scenario', label: 'Scenario'}]}},
    outcome: {status: 'SUCCEEDED', cleanup_complete: true, output: {
      node, cleanup_complete: true, execution: {status: 'completed', execution_id: 'execution'},
      output: {ports: [{port: 0, port_kind: 'tree', tree: {schema, complete: true}}]},
    }},
  };
  const handlers = createCandidateNodeSupport({}).nodeApplyHandlers;
  const request = buildNodeReadRequest({operation_id: 'read', source_operation_id: 'completed'}, source);
  assert.deepEqual(request.parameters.schemas, [{port: 0, schema}]);
  assert.doesNotThrow(() => validateNodeApplyRequest(request, handlers));

  const duplicate = structuredClone(request);
  duplicate.parameters.schemas[0].schema[4].path = '/Left/Value';
  assert.throws(() => validateNodeApplyRequest(duplicate, handlers), /tree paths/);

  const wrongPort = structuredClone(request);
  wrongPort.parameters.observed_schema = true;
  wrongPort.parameters.schemas = [{port: 1, schema: null}];
  wrongPort.read.ports = [1];
  assert.throws(() => validateNodeApplyRequest(wrongPort, handlers), /port 0 only/);

  const released = {
    parameters: {contract_revision: '1.0.0', document_id: node.document_id, finish: 'execute',
      target: {kind: 'existing', type: 'trees.calculator', ref: node},
      workflow_ref: source.parameters.workflow_ref},
    outcome: {status: 'FAILED', cleanup_complete: true, output: {
      operation_id: 'completed', pending_phase: null, checkpoint_kind: 'local_node_released',
      released_phase: 'read', node, cleanup_complete: true,
      execution: {status: 'completed', execution_id: 'execution'},
      configuration: {status: 'applied', readback: {
        kind: 'tree_calculator', mode: 'javascript', scope: 'observed_before_verified_finish',
        values_are: 'observed_ui_values', node,
        receipt_ids: ['configure', 'node_finish', 'output_mapping', 'finish'].map(phase => 'completed:' + phase),
      }},
      phases: ['configure', 'node_finish', 'output_mapping', 'finish', 'execute'].map(phase => ({
        phase, status: 'verified', receipt_id: 'completed:' + phase,
      })),
    }},
  };
  const releasedRequest = buildNodeReadRequest({operation_id: 'reread', source_operation_id: 'completed'}, released);
  assert.equal(releasedRequest.parameters.source_execution_id, 'execution');
  assert.equal(releasedRequest.parameters.observed_schema, true);
  assert.doesNotThrow(() => validateNodeApplyRequest(releasedRequest, handlers));
});

test('tree calculator budget trims oversized complete tree on reread and inspect without leaking target_type', async () => {
  const {compactActionResult, compactNodeResult} = await import('../lib/user-results.mjs');
  const {previewWireSize, USER_PREVIEW_WIRE_BUDGET} = await import('../lib/user-preview-budget.mjs');
  const instances = [{path: '', index: 0, parent: null, type: 'object', is_null: false,
    children: Array.from({length: 80}, (_, i) => i + 1)},
  ...Array.from({length: 80}, (_, i) => ({path: '/Item' + i, index: i + 1, parent: 0,
    type: 'string', is_null: false, value: 'x'.repeat(700)}))];
  const port = {port: 0, port_guid: 'tree', port_kind: 'tree', fresh: true, execution_id: 'exec',
    freshness_basis: 'completed_execution_port_source', sample_complete: true,
    tree: {complete: true, node_count: instances.length, max_depth: 1,
      schema: [{path: '', name: 'Root', label: 'Root', type: 'object'}], instances}};
  const outcome = {status: 'SUCCEEDED', action_key: 'node.apply', cleanup_complete: true,
    output: {configuration: {status: 'not_requested'}, execution: {status: 'completed', execution_id: 'exec'},
      output: {status: 'complete', execution_id: 'exec', evidence_ref: 'ref', ports: [port]}}};
  const reread = compactNodeResult({operation_id: 'read', state: 'settled', outcome}, {targetType: 'trees.calculator'});
  assert.ok(previewWireSize(reread) <= USER_PREVIEW_WIRE_BUDGET);
  assert.equal(reread.output.status, 'partial');
  assert.equal(reread.output.ports[0].sample_complete, false);
  const inspected = compactActionResult({status: 'SUCCEEDED', action_key: 'operation.inspect',
    operation_id: 'read', output: {operation_id: 'read', state: 'resolved', outcome}}, {targetType: 'trees.calculator'});
  assert.ok(previewWireSize(inspected) <= USER_PREVIEW_WIRE_BUDGET);
  assert.equal('target_type' in inspected.output, false);
  assert.equal(inspected.output.outcome.output.output.status, 'partial');
  const {actionReply} = await import('../lib/bridge.mjs');
  const verificationBlock = {type: 'text', text: JSON.stringify({kind: 'verification', note: 'v'.repeat(600)})};
  const inspectedWithVerification = compactActionResult({status: 'SUCCEEDED', action_key: 'operation.inspect',
    operation_id: 'read', output: {operation_id: 'read', state: 'resolved', outcome}}, {
    targetType: 'trees.calculator',
    wireSize: value => {
      const base = actionReply(value, {userProfile: true});
      return Buffer.byteLength(JSON.stringify({...base, content: [...base.content, verificationBlock]}), 'utf8');
    },
  });
  const baseReply = actionReply(inspectedWithVerification, {userProfile: true});
  assert.ok(Buffer.byteLength(JSON.stringify({...baseReply, content: [...baseReply.content, verificationBlock]}), 'utf8') <= USER_PREVIEW_WIRE_BUDGET);
  assert.equal(inspectedWithVerification.output.outcome.output.output.status, 'partial');
});

test('browser recovery rejects completed tree calculator reread and unsupported variable_ports', async () => {
  const {buildNodeReadRequest} = await import('../lib/node-read-contract.mjs');
  const node = {document_id: 'doc', workflow_id: 'wf', node_id: 'tree-calc'};
  const completedReceipt = {
    kind: 'browser_recovery', status: 'continuable',
    facts: ['node_released_on_quiet_graph', 'no_wizard_dialog_or_mask'],
    node, execution: {status: 'completed', execution_id: 'exec-1'},
    request: {contract_revision: '1.0.0', document_id: node.document_id,
      workflow_ref: {workflow_id: node.workflow_id, prefix: 'MF;TF-1', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', navigation_path: [{tid: 'p', label: 'Scenario'}]},
      target: {kind: 'existing', type: 'trees.calculator', ref: node}},
  };
  assert.throws(() => buildNodeReadRequest({operation_id: 'r1', source_operation_id: 'op:br1'}, completedReceipt),
    /original released tree calculator operation/);

  const incompleteReceipt = {...completedReceipt, execution: {status: 'pending'}};
  assert.throws(() => buildNodeReadRequest({operation_id: 'r2', source_operation_id: 'op:br2', execution: 'execute', read: {variable_ports: [1]}}, incompleteReceipt),
    /port 0 only/);
  assert.throws(() => buildNodeReadRequest({operation_id: 'r3', source_operation_id: 'op:br3', execution: 'execute', read: {ports: [1]}}, incompleteReceipt),
    /port 0 only/);

  const otherReceipt = {...incompleteReceipt, request: {...incompleteReceipt.request, target: {kind: 'existing', type: 'transform.calculator', ref: node}}};
  const preserved = buildNodeReadRequest({operation_id: 'r4', source_operation_id: 'op:br4', execution: 'execute', read: {variable_ports: [1]}}, otherReceipt);
  assert.deepEqual(preserved.read.variable_ports, [1]);
});

test('createActionRuntime facade allows read-only nodeApplyTargetType while a background node job is busy', async () => {
  const {createActionRuntime} = await import('../lib/executor.mjs');
  const node = {document_id: 'doc', workflow_id: 'wf', node_id: 'tree-calc'};
  let releaseConfigure;
  const started = new Promise(resolve => { releaseConfigure = resolve; });
  let finishConfigure;
  const gate = new Promise(resolve => { finishConfigure = resolve; });
  const handler = {revision: '1', modes: ['javascript'], validate: () => {}, configure: async () => ({verified: true})};
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map(), pins: {}},
    allowCandidate: true,
    execute: async () => ({}),
    nodeTargetAdapterFactory: () => ({observe: async () => ({})}),
    nodeApplyHandlers: new Map([['trees.calculator', handler]]),
    nodeApplyDriverFactory: () => ({
      verifySource: async () => { releaseConfigure(); await gate; return {verified: true, cleanup_complete: true}; },
      prepareTarget: async () => ({verified: true, cleanup_complete: true, node}),
      mapPorts: async () => ({verified: true, cleanup_complete: true}),
      openWizard: async () => ({verified: true, cleanup_complete: true}),
      configureCalculator: async () => ({verified: true, cleanup_complete: true}),
      finish: async () => ({verified: true, cleanup_complete: true, mode: 'done'}),
      finishGraph: async () => ({verified: true, cleanup_complete: true, mode: 'done'}),
      waitExecution: async () => ({verified: true, cleanup_complete: true, status: 'completed', execution_id: 'exec'}),
      readOutput: async () => ({verified: true, cleanup_complete: true, status: 'complete', execution_id: 'exec', evidence_ref: 'ref', ports: []}),
      verifyContinuation: async () => true,
    }),
    onRecord: async e => structuredClone(e),
  });
  assert.equal(typeof runtime.nodeApplyTargetType, 'function');
  const req = {
    operation_id: 'busy-tree', contract_revision: '1.0.0', document_id: node.document_id,
    workflow_ref: {workflow_id: node.workflow_id, prefix: 'MF;TF-1', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', navigation_path: [{tid: 'p', label: 'Scenario'}]},
    target: {kind: 'existing', type: 'trees.calculator', ref: node},
    inputs: [], mode: 'javascript', parameters: {expressions: []}, mappings: [], finish: 'done',
    read: {ports: [], sample_rows: 0, require_exact_numbers: false},
    budgets: {configure_ms: 10000, execute_ms: 10000, total_ms: 30000},
  };
  runtime.startNodeApply(req);
  await started;
  // Must NOT throw "A background node operation is running"
  assert.equal(runtime.nodeApplyTargetType('busy-tree'), 'trees.calculator');
  assert.equal(runtime.nodeApplyTargetType('missing-op'), null);
  finishConfigure();
  await runtime.waitNodeApply('busy-tree', {timeoutMs: 5000});
  await runtime.closeNodeOperations();
});
