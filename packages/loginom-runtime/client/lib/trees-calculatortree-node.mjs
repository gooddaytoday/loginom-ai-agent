import {treeCalculatorConfigurationReadback, treeCalculatorOutput} from './trees-calculatortree-readback.mjs';
import {configureTreeCalculator, treeCalculatorOpening} from './trees-calculatortree-procedure.mjs';
import {makeNodeOutputContextCode} from './node-output-context.mjs';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {requireTreeCalculator, treeCalculatorParametersSchema, treeCalculatorType, validateTreeCalculatorParameters} from './trees-calculatortree-parameters.mjs';

const need = requireTreeCalculator;
const identityKeys = ['document_id', 'workflow_id', 'node_id'];
const sameNode = (a, b) => !!a && !!b && identityKeys.every(key => a[key] === b[key]);

export function treeCalculatorInput(request, graph) {
  const workflow = request.workflow_ref.workflow_id;
  need(graph.complete === true && graph.document_id === request.document_id && graph.workflow_ref?.workflow_id === workflow,
    'Complete prepared tree calculator workflow required');
  const target = request.target.ref;
  const targetNodes = target ? graph.nodes.filter(node => sameNode(node.ref, target)) : [];
  need(!target || targetNodes.length === 1 && targetNodes[0].type === treeCalculatorType && targetNodes[0].input_kinds?.[0] === 'tree',
    'Exact existing tree calculator and tree input 0 required');
  need(!target || !graph.variable_links?.some(link => link.target === target.node_id),
    'Tree calculator stage 1 does not support connected variables');
  const retained = target ? graph.links.filter(link => link.target === target.node_id && link.input === 0) : [];
  const requested = request.inputs[0];
  need(retained.length <= 1 && (requested || retained.length === 1)
    && (!requested || !retained.length || retained[0].source === requested.source.node_id && retained[0].output === requested.output),
    'Connect one tree to input 0 and preserve the existing incoming link');
  const output = requested?.output ?? retained[0].output;
  const sources = graph.nodes.filter(node => requested ? sameNode(node.ref, requested.source)
    : node.ref.node_id === retained[0].source && node.ref.document_id === request.document_id && node.ref.workflow_id === workflow);
  need(sources.length === 1 && sources[0].output_kinds?.[output] === 'tree', 'A typed tree source in the same workflow is required');
  return {source: sources[0].ref, output};
}

export function createTreeCalculatorNodeSupport(config) {
  return createTabularTransformNodeSupport(config, {
    type: treeCalculatorType,
    mode: 'javascript',
    revision: 'tree-calculator-stage1-v1',
    parameterSchema: treeCalculatorParametersSchema,
    validate: validateTreeCalculatorParameters,
    configurationObservation: treeCalculatorOpening,
    configure: configureTreeCalculator,
    readback: treeCalculatorConfigurationReadback,
    async preflight({operation, execute, now, onRecord}, ctx) {
      const request = operation.parameters;
      const graph = await operation.nodeTargetAdapter.observe(request, ctx.deadline, ctx.signal);
      const input = treeCalculatorInput(request, graph);
      ctx.signal?.throwIfAborted();
      const remaining = ctx.deadline - now();
      need(remaining > 0, 'Tree calculator source observation deadline elapsed');
      const binding = {document_id: request.document_id, workflow_ref: request.workflow_ref, node: input.source};
      const inventory = await execute(makeNodeOutputContextCode(binding), {timeout: remaining + 5000});
      ctx.signal?.throwIfAborted();
      need(now() < ctx.deadline, 'Tree calculator source observation deadline elapsed');
      const ports = inventory?.ports?.filter(port => port.index === input.output) ?? [];
      need(inventory?.verified === true && sameNode(inventory.node_context, input.source)
        && ports.length === 1 && ports[0].kind === 'tree' && ports[0].active === true && ports[0].port_guid,
      'Read an active native tree source before applying the tree calculator');
      const receipt = {phase: 'tree_calculator_source_verified', operation_id: operation.id,
        source: input.source, port: input.output, port_guid: ports[0].port_guid};
      const ack = await onRecord(receipt);
      need(ack?.phase === receipt.phase && ack.operation_id === receipt.operation_id && sameNode(ack.source, receipt.source)
        && ack.port === receipt.port && ack.port_guid === receipt.port_guid, 'Tree calculator source acknowledgement differs');
      return {verified: true, cleanup_complete: true, effect_possible: false};
    },
    configureAllOutputs(_channel, configuration) {
      return {verified: true, cleanup_complete: true, effect_possible: false,
        deferred_schema: true, configuration, ports: [{port: 0, schema: null}]};
    },
    async readOutputs(channel, read, ctx) {
      need(read.ports.length === 1 && read.ports[0] === 0, 'Tree calculator reads output 0');
      const {output} = await channel.readOutputPort({port: 0, execution: ctx.portExecution,
        sampleRows: read.sample_rows, requireExactNumbers: true});
      return {verified: true, cleanup_complete: true, effect_possible: true, status: 'complete',
        execution_id: ctx.execution.execution_id, evidence_ref: ctx.receipt_id,
        ports: [treeCalculatorOutput(output, ctx.execution.execution_id)]};
    },
    configureInputs(_channel, mappings) {
      need(mappings.length === 0, 'Tree calculator uses native default mapping');
      return {verified: true, cleanup_complete: true, effect_possible: false, default_tree_mapping: true};
    },
  });
}
