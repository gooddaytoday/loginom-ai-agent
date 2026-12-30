import {trainConfiguredNode} from './node-execution-procedure.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';

export async function beforeSonnExecute({operation}, context, _configuration, channel) {
  const request = operation.nodeApply.request;
  if (request.mode === 'apply') return {};
  if (request.mode !== 'kohonen') throw Error('SONN: explicit Kohonen training mode required');
  const observeSource = async () => {
    const graph = await operation.nodeTargetAdapter.observe({
      document_id: context.document_id,
      workflow_ref: context.workflow_ref,
    }, context.deadline, context.signal);
    const links = graph.links.filter(link => link.target === context.node.node_id);
    const link = links[0];
    const sources = link ? graph.nodes.filter(entry => entry.ref.node_id === link.source) : [];
    if (!graph.complete || links.length !== 1 || link.input !== 0 || sources.length !== 1)
      throw Error('SONN: one verified source at input 0 is required for training');
    return {node: sources[0].ref, output: link.output, input: link.input};
  };

  const source = await observeSource();
  const owned = state => {
    const node = state.prepared_node_context;
    return node?.verified === true && node.surface === 'graph' && node.locked === false &&
      state.wizard?.status === 'absent' && state.node_outputs?.verified === true &&
      ['document_id', 'workflow_id', 'node_id'].every(key => node[key] === context.node[key]);
  };
  const controls = state => state.ui.elements.filter(element =>
    element.graph_execution?.node_id === context.node.node_id &&
    (element.graph_execution.mode === 'deactivate'
      ? element.allowed_actions.includes('deactivate_graph_node')
      : element.graph_execution.mode === 'execute' && element.allowed_actions.includes('execute_graph_node')));
  const ready = state => owned(state) && state.node_outputs.node_selected === true && controls(state).length === 1;
  const graph = await channel.observe({condition: 'owned SONN graph before training', readOutputs: true, ready: owned});
  if (!graph.node_outputs.node_selected) await selectPreparedGraphNode(channel, graph, 'select SONN before training');
  const selected = await channel.observe({condition: 'native SONN activation state', readOutputs: true, ready});

  // Studio can retain the previous Centers preview if an active SONN is trained.
  const active = state => ready(state) && controls(state)[0].graph_execution.mode === 'deactivate';
  if (active(selected)) {
    await channel.perform({
      condition: 'deactivate SONN before training',
      initialObservation: selected,
      ready: active,
      identity: state => ({node: context.node, deactivation: controls(state)[0].graph_execution}),
      resolve: state => ({verb: 'deactivate_graph_node', ref: controls(state)[0].ref}),
    });
    await channel.observe({
      condition: 'owned SONN inactive before training',
      readOutputs: true,
      ready: state => ready(state) && controls(state)[0].graph_execution.mode === 'execute',
    });
  }

  const checkSource = async () => {
    if (JSON.stringify(await observeSource()) !== JSON.stringify(source))
      throw Error('SONN: training source connection changed');
  };
  await checkSource();
  const training = await trainConfiguredNode(channel, context.node);
  await checkSource();
  return {training: {...training, source: [source]}};
}
