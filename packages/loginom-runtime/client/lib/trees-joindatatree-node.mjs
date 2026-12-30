import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {existingOutputExecution} from './node-execution-evidence.mjs';
import {makeNodeOutputContextCode} from './node-output-context.mjs';
import {makeNodePortOutputCode} from './node-port-output.mjs';
import {makeNodeProcessContextCode} from './node-process-context.mjs';

import {receiverPath, treeJoinParametersSchema} from './trees-joindatatree-parameters.mjs';

const pointer = name => name.replaceAll('~', '~0').replaceAll('/', '~1');
const sameNode = (left, right) => ['document_id', 'workflow_id', 'node_id'].every(key => left?.[key] === right[key]);
const need = (condition, message) => { if (!condition) throw Error(message); };

function validate(parameters, _mode, request) {
  need(parameters && Object.keys(parameters).every(key => Object.hasOwn(treeJoinParametersSchema.properties, key)),
    'Tree join accepts only receiver_path and skip_root');
  need(typeof parameters.receiver_path === 'string' && parameters.receiver_path.length <= 512
    && receiverPath.test(parameters.receiver_path), 'Tree join requires a full receiver_path including the root name');
  need(typeof parameters.skip_root === 'boolean', 'Tree join requires an explicit boolean skip_root');
  need(request.target.kind === 'existing' && request.inputs.length === 0
    || request.inputs.length === 2 && [0, 1].every(port => request.inputs.some(input => input.input === port)),
    'Tree join requires tree inputs 0 and 1 (main and attached)');
  need(request.inputs.every(input => input.output === 0), 'Tree join takes tree output 0 from each source');
  need(!request.mappings.length, 'Tree join uses native default mappings in container mode');
  need(request.read.ports.every(port => port === 0), 'Tree join has one tree output (port 0)');
}

function requireOwnedGraph(graph, request) {
  need(graph.complete === true && graph.document_id === request.document_id
    && graph.workflow_ref.workflow_id === request.workflow_ref.workflow_id, 'Tree join requires the complete owned graph');
  return graph;
}

function boundInputs(graph, target) {
  return graph.links.filter(edge => edge.target === target.node_id)
    .map(edge => ({
      input: edge.input, output: edge.output, source: graph.nodes.find(node => node.ref.node_id === edge.source)?.ref,
    }));
}

async function preflight({operation, execute, now = Date.now}, ctx, {targetOrigin, targetBuild}) {
  const request = operation.parameters;
  const readBrowser = async call => {
    try {
      return await call();
    } catch (error) {
      operation.transportUncertain = true;
      throw error;
    }
  };
  const graph = requireOwnedGraph(await readBrowser(
    () => operation.nodeTargetAdapter.observe(request, ctx.deadline, ctx.signal)), request);
  const links = request.inputs.length ? request.inputs : boundInputs(graph, request.target.ref);
  need(links.length === 2 && [0, 1].every(input => links.some(link => link.input === input)),
    'Tree join requires both main and attached links in the owned graph');
  const read = code => {
    ctx.signal?.throwIfAborted();
    const remaining = ctx.deadline - now();
    need(remaining > 0, 'Tree join source proof deadline elapsed');
    return readBrowser(() => execute(code, {timeout: remaining + 5000}));
  };
  const bound = [];
  for (const input of [0, 1]) {
    const {source, output} = links.find(link => link.input === input);
    const node = source && graph.nodes.find(node => sameNode(node.ref, source));
    need(output === 0 && node?.outputs.includes(output) && node.output_kinds?.[output] === 'tree',
      'Tree join source must be an owned tree output 0');
    const binding = {document_id: request.document_id, workflow_ref: request.workflow_ref, node: source};
    const inventory = await read(makeNodeOutputContextCode(binding));
    const port = inventory?.ports?.find(port => port.index === output);
    need(inventory?.verified === true && sameNode(inventory.node_context, source)
      && port?.kind === 'tree' && port.active === true && typeof port.port_guid === 'string' && port.port_guid.length > 0,
    'Tree join source port is inactive or its owner changed');
    const execution = existingOutputExecution(await read(makeNodeProcessContextCode(binding, {existingOutput: true})), source);
    need(execution.status === 'completed', 'Execute each tree source before joining');
    const receipt = await read(makeNodePortOutputCode(binding, {
      port: output, execution, sampleRows: 0, requireExactNumbers: true, treeSchemaOnly: true,
    }, {origin: targetOrigin, build: targetBuild, deadline: ctx.deadline}));
    if (receipt?.cleanup_complete !== true) operation.transportUncertain = true;
    const value = receipt?.output;
    need(receipt?.verified === true && receipt.cleanup_complete === true
      && receipt.node_context?.verified === true && receipt.node_context.surface === 'graph' && sameNode(receipt.node_context, source)
      && value?.port_kind === 'tree' && value.port === output && value.port_guid === port.port_guid && value.fresh === true
      && value.execution_id === execution.execution_id && value.freshness_basis === 'completed_execution_port_source'
      && value.sample_complete === false && value.tree?.schema?.[0]?.is_container === true,
    'Tree join requires the owned schema from the same completed source execution');
    bound.push({
      input, output, source, source_port_guid: port.port_guid, execution_id: execution.execution_id, schema: value.tree.schema,
    });
  }

  const [main, attached] = bound;
  const rootPath = '/' + pointer(main.schema[0].name);
  const receiver = main.schema.find(node => rootPath + node.path === request.parameters.receiver_path);
  need(receiver?.is_container === true, 'Tree join receiver_path must identify a container in the main schema');
  need(!receiver.is_array, 'Tree join receiver is an array');
  for (let parent = receiver.parent; parent !== null; parent = main.schema[parent].parent) {
    need(!main.schema[parent].is_array, 'Tree join receiver is inside an array');
  }
  need(!request.parameters.skip_root || !attached.schema[0].is_array, 'Tree join cannot skip an array root');
  return {
    verified: true, cleanup_complete: true, effect_possible: false,
    sources: bound.map(({schema, ...port}) => port),
  };
}

const inputPages = [
  ['tree_input_mapping', 'tree_join_input_attached'],
  ['tree_join_input_attached', 'tree_join'],
];
const ownedWizard = state => state.wizard?.status === 'observed'
  && state.prepared_node_context?.verified === true && state.prepared_node_context.surface === 'wizard';
const joinPage = state => ownedWizard(state) && state.wizard.stage === 'tree_join' && state.node_tree?.verified === true;

function control(state, tid, verb) {
  const matches = state.ui.elements.filter(element => element.tid === tid && element.allowed_actions.includes(verb));
  need(matches.length === 1, 'Expected one owned tree join control: ' + tid);
  return matches[0].ref;
}

export async function configureTreeJoin(channel, parameters, {request}) {
  const initialStage = state => ownedWizard(state) && ['tree_input_mapping', 'tree_join_input_attached', 'tree_join'].includes(state.wizard.stage);
  let state = await channel.observe({condition: 'owned tree join wizard', ready: initialStage});
  if (request.finish === 'close') return {verified: true, cleanup_complete: true, effect_possible: false};

  const advance = async (before, destination, ready = ownedWizard, identity = state => state.prepared_node_context) => {
    await channel.perform({
      condition: 'advance tree join wizard to ' + destination, initialObservation: before, ready, identity,
      resolve: current => ({
        verb: 'wizard_step', ref: control(current, current.wizard.root_tid + ';btnNext', 'wizard_step'),
        expected_stage: destination,
      }),
    });
    return channel.observe({
      condition: 'tree join wizard on ' + destination,
      ready: current => ownedWizard(current) && current.wizard.stage === destination,
    });
  };
  for (const [page, destination] of inputPages) {
    if (state.wizard.stage === page) state = await advance(state, destination, current => ownedWizard(current) && current.wizard.stage === page);
  }

  const observeJoin = () => channel.observe({condition: 'tree join native receiver and settings', readTrees: true, ready: joinPage});
  state = await observeJoin();
  need(state.node_tree.mode === 'container', 'Tree join wizard must be in container mode');
  const receiverFor = current => {
    const matches = current.node_tree.rows.filter(row => row.path === parameters.receiver_path);
    need(matches.length < 2, 'Tree join receiver identity is ambiguous');
    return matches[0];
  };
  const act = (current, tid, ready, identity) => channel.perform({
    condition: 'owned tree join control ' + tid, initialObservation: current, ready, identity,
    resolve: snapshot => ({verb: 'click', ref: control(snapshot, tid, 'click')}),
  });
  const receiverIdentity = (current, row) => ({
    node: current.prepared_node_context, mode: current.node_tree.mode, row,
  });

  // Expand only ancestors of the requested receiver. The native store owns
  // the path, so display labels and equal names in other branches are harmless.
  const expanded = new Set();
  while (!receiverFor(state)) {
    const ancestor = state.node_tree.rows
      .filter(row => parameters.receiver_path.startsWith(row.path + '/') && row.expander_tid && !row.expanded)
      .sort((a, b) => b.path.length - a.path.length)[0];
    need(ancestor && !expanded.has(ancestor.path) && expanded.size < 16, 'Tree join receiver is not rendered in the main tree');
    expanded.add(ancestor.path);
    const boundAncestor = current => current.node_tree.rows.find(row => row.path === ancestor.path && row.record_id === ancestor.record_id);
    await act(state, ancestor.expander_tid,
      current => joinPage(current) && current.node_tree.mode === 'container' && boundAncestor(current)?.expanded === false,
      current => receiverIdentity(current, boundAncestor(current)));
    state = await observeJoin();
  }

  const receiver = receiverFor(state);
  const sameReceiver = current => joinPage(current) && current.node_tree.mode === 'container'
    && receiverFor(current)?.record_id === receiver.record_id && receiverFor(current).checkbox_tid === receiver.checkbox_tid;
  const identity = current => receiverIdentity(current, receiverFor(current));
  need(receiver.checkbox_tid && typeof receiver.checked === 'boolean', 'Tree join receiver is not selectable');
  if (!receiver.checked) {
    await act(state, receiver.checkbox_tid, current => sameReceiver(current) && receiverFor(current).checked === false, identity);
    state = await observeJoin();
  }
  need(sameReceiver(state) && receiverFor(state).checked, 'Tree join receiver selection was not confirmed');
  if (state.node_tree.skip_root !== parameters.skip_root) {
    const skip = state.node_tree.skip_tid;
    need(skip, 'Tree join Skip root control is unavailable');
    await act(state, skip, current => sameReceiver(current) && receiverFor(current).checked && current.node_tree.skip_tid === skip,
      current => ({...identity(current), skip_root: current.node_tree.skip_root}));
    state = await observeJoin();
  }
  const configured = current => sameReceiver(current) && receiverFor(current).checked
    && current.node_tree.skip_root === parameters.skip_root;
  need(configured(state), 'Tree join receiver or Skip root readback differs');
  const configuration = {
    node_context: state.prepared_node_context, mode: state.node_tree.mode,
    receiver_path: receiverFor(state).path, receiver_record_id: receiverFor(state).record_id, skip_root: state.node_tree.skip_root,
  };
  state = await advance(state, 'tree_output_mapping', configured, identity);
  state = await advance(state, 'done', current => ownedWizard(current) && current.wizard.stage === 'tree_output_mapping');
  return {
    verified: true, cleanup_complete: true, effect_possible: true, configuration,
    validation: {status: 'accepted_by_loginom_next', node_context: state.prepared_node_context},
  };
}

function configurationReadback({node, phases, operation_id}) {
  const receipts = ['input_mapping', 'configure', 'node_finish', 'output_mapping', 'finish'].map(name => {
    const receipt = phases.find(receipt => receipt.phase === name);
    need(receipt?.status === 'verified' && receipt.receipt_id === operation_id + ':' + name
      && receipt.value?.verified === true && receipt.value.cleanup_complete === true, 'Missing verified tree join ' + name);
    return receipt;
  });
  const [inputs, configured, saved, , finished] = receipts;
  const {configuration, validation} = configured.value;
  need(sameNode(configuration.node_context, node) && sameNode(validation.node_context, node)
    && validation.status === 'accepted_by_loginom_next' && saved.value.settings_applied === true
    && finished.value.settings_applied === true, 'Tree join settings or owner readback differs');
  return {
    kind: 'tree_join', scope: 'observed_before_verified_finish', values_are: 'observed_ui_values', node,
    mode: configuration.mode, receiver_path: configuration.receiver_path,
    receiver_record_id: configuration.receiver_record_id, skip_root: configuration.skip_root,
    inputs: inputs.value.sources, receipt_ids: receipts.map(receipt => receipt.receipt_id), package_persistence_verified: false,
  };
}

export function createTreeJoinNodeSupport(config) {
  const support = createTabularTransformNodeSupport(config, {
    type: 'trees.join', mode: 'container', revision: 'tree-join-container-v1', parameterSchema: treeJoinParametersSchema, validate,
    async preflight(options, ctx, target) {
      try {
        return await preflight(options, ctx, target);
      } catch (error) {
        if (!options.operation.transportUncertain) {
          error.nodePhaseRefusal = {phase: 'target', status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true};
        }
        throw error;
      }
    },
    readback: configurationReadback,
    configurationObservation: {
      condition: 'owned tree join wizard',
      ready: state => ownedWizard(state) && ['tree_input_mapping', 'tree_join_input_attached', 'tree_join'].includes(state.wizard.stage),
    },
    configure: configureTreeJoin,
    async configureInputs(_channel, _mappings, _ctx, _request, _finish, {preflight}) {
      need(preflight?.verified && preflight.sources.length === 2, 'Tree join source proof is missing');
      return {verified: true, cleanup_complete: true, effect_possible: false, sources: preflight.sources};
    },
    async configureAllOutputs() {
      return {verified: true, cleanup_complete: true, effect_possible: false, deferred_schema: true};
    },
    async readOutputs(channel, read, ctx) {
      const {output} = await channel.readOutputPort({
        port: 0, execution: ctx.portExecution, sampleRows: read.sample_rows, requireExactNumbers: true,
      });
      need(output.port_kind === 'tree' && output.sample_complete === true && output.tree?.complete === true,
        'Tree join requires a complete native output tree');
      return {
        verified: true, cleanup_complete: true, effect_possible: false, status: 'complete',
        execution_id: ctx.execution.execution_id, evidence_ref: ctx.receipt_id, ports: [output],
      };
    },
  });
  return {
    ...support,
    nodeApplyDriverFactory(options) {
      const drivers = support.nodeApplyDriverFactory(options);
      return {
        ...drivers,
        async mapPorts(mappings, ctx) {
          const proof = await drivers.mapPorts(mappings, ctx);
          if (!proof.sources) return proof;
          const {operation} = options;
          const request = operation.nodeApply.request;
          const graph = requireOwnedGraph(await operation.nodeTargetAdapter.observe(request, ctx.deadline, ctx.signal), request);
          const target = graph.nodes.find(node => sameNode(node.ref, ctx.node));
          const links = boundInputs(graph, ctx.node);
          need(target?.type === 'trees.join' && target.input_kinds?.length === 2
            && target.input_kinds.every(kind => kind === 'tree') && target.output_kinds?.length === 1
            && target.output_kinds[0] === 'tree' && links.length === 2
            && proof.sources.every(source => links.some(link => link.input === source.input && link.output === source.output
              && link.source && sameNode(link.source, source.source))), 'Tree join graph does not contain both verified tree links');
          return proof;
        },
      };
    },
  };
}
