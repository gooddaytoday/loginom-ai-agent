import {existingOutputExecution} from './node-execution-evidence.mjs';
import {createNodeProcedure} from './node-procedure.mjs';

function refuse(message, code = 'SONN_INPUT_UNVERIFIED') {
  const error = Object.assign(Error('SONN preflight: ' + message), {code});
  error.nodePhaseRefusal = {phase: 'target', status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true};
  throw error;
}

// This hook belongs before target preparation. Reading the source never
// activates it, opens the SONN wizard or changes any connection.
export async function preflightSonnSource(options, context, config, {createProcedure = createNodeProcedure} = {}) {
  const {operation} = options;
  const request = operation.parameters;
  if (request.mode === 'apply') return {verified: true, not_applicable: true};

  // The target phase can edit the graph before the wizard can verify the saved topology.
  if (request.target.kind === 'existing' &&
    (request.inputs.length || request.variable_inputs?.length ||
      request.target.label !== undefined || request.target.position !== undefined))
    refuse('preserve the existing graph when retraining: use inputs:[] and omit graph edits; update the linked source separately');

  const features = request.parameters.features?.map(feature => feature.name);
  if (!features?.length) refuse('specify the selected features to verify the training input before editing the node');
  const input = request.inputs[0] ?? await linkedInput(operation, request, context);
  const channel = sourceProcedure(options, context, config, input.source, createProcedure);
  const snapshot = await channel.readExistingProcesses();
  let execution;
  try {
    execution = existingOutputExecution(snapshot, input.source);
  } catch {
    refuse('execute and verify the input source before training');
  }
  if (execution.status !== 'completed') refuse('wait for the input source to finish before training');

  let first, columns;
  const changed = new Set();
  const initial = [];
  let offset = 0;
  do {
    const result = await channel.readOutputPort({
      port: input.output, execution, rowOffset: offset, sampleRows: 100, requireExactNumbers: true,
    });
    const output = result.output;
    if (result.verified !== true || result.cleanup_complete !== true)
      throw Error('SONN preflight: source read or cleanup unconfirmed');
    if (result.node_context?.verified !== true ||
      !['document_id', 'workflow_id', 'node_id'].every(key => result.node_context[key] === input.source[key]))
      refuse('source page belongs to another node');
    if (output.port !== input.output || !output.port_guid || !output.fresh ||
      output.freshness_basis !== 'completed_execution_port_source' || output.execution_id !== execution.execution_id ||
      !Number.isSafeInteger(output.row_count) || output.row_count <= offset ||
      output.row_offset !== offset || output.precision?.numbers_verified !== true ||
      !Array.isArray(output.sample) || output.sample.length === 0 || output.sample_rows !== output.sample.length ||
      output.next_row_offset !== offset + output.sample.length || output.next_row_offset > output.row_count)
      refuse('complete exact source rows are required to check variance');
    if (first) {
      if (output.port_guid !== first.port_guid || output.row_count !== first.row_count ||
        JSON.stringify(output.schema) !== JSON.stringify(first.schema))
        refuse('training source or its schema changed during the variance check');
    } else {
      first = output;
      columns = features.map(name => {
        const matches = output.schema.flatMap((field, index) => field.name === name ? [index] : []);
        if (matches.length !== 1 || !['integer', 'real'].includes(output.schema[matches[0]].type))
          refuse('select a numeric input feature with a unique name: ' + name);
        return matches[0];
      });
    }
    for (const [rowIndex, row] of output.sample.entries()) {
      for (const [featureIndex, column] of columns.entries()) {
        const value = row[column]?.value;
        const type = first.schema[column].type;
        const exact = type === 'integer'
          ? typeof value === 'string' && /^-?(?:0|[1-9][0-9]*)$/.test(value)
          : Number.isFinite(value);
        if (row[column]?.type !== type || !exact) refuse('feature requires finite numeric input: ' + features[featureIndex]);
        if (offset === 0 && rowIndex === 0) initial[featureIndex] = value;
        else if (initial[featureIndex] !== value) changed.add(featureIndex);
      }
    }
    offset = output.next_row_offset;
  } while (changed.size < features.length && offset < first.row_count);

  const constant = features.findIndex((_, index) => !changed.has(index));
  if (constant !== -1) refuse('constant feature has zero variance: ' + features[constant], 'SONN_CONSTANT_FEATURE');
  return {verified: true, cleanup_complete: true, effect_possible: false,
    source: input.source, port: input.output, execution_id: execution.execution_id};
}

async function linkedInput(operation, request, context) {
  if (request.target.kind !== 'existing') refuse('connect one table to input 0');
  const graph = await operation.nodeTargetAdapter.observe(request, context.deadline, context.signal);
  if (graph.complete !== true || graph.document_id !== request.document_id ||
    JSON.stringify(graph.workflow_ref) !== JSON.stringify(request.workflow_ref))
    refuse('training source graph is unconfirmed');
  const targets = graph.nodes.filter(node => node.ref.node_id === request.target.ref.node_id);
  if (targets.length !== 1 || targets[0].type !== request.target.type ||
    !['document_id', 'workflow_id'].every(key => targets[0].ref[key] === request.target.ref[key]))
    refuse('native SONN component type is unverified');
  const links = graph.links.filter(link => link.target === request.target.ref.node_id && link.input === 0);
  if (links.length !== 1) refuse('one training source at input 0 is required');
  const [link] = links;
  const nodes = graph.nodes.filter(node => node.ref.node_id === link.source);
  if (nodes.length !== 1) refuse('training source node is ambiguous');
  return {source: nodes[0].ref, output: link.output, input: 0};
}

function sourceProcedure(options, context, config, source, createProcedure=createNodeProcedure) {
  const {operation, execute, onRecord, now} = options;
  return createProcedure({operation,execute,record:onRecord,now,targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,
    signal:context.signal,preparedNodeContext:{document_id:context.document_id??source.document_id,
      workflow_ref:context.workflow_ref??operation.parameters.workflow_ref,node:source}});
}

export async function verifySonnSourceExecution(options, context, config, source, previous) {
  const channel = sourceProcedure(options, context, config, source.node);
  const proof = existingOutputExecution(await channel.readExistingProcesses(), source.node);
  if (proof.status!=='completed' || previous && proof.execution_id!==previous)
    throw Error('SONN: the verified source execution changed; run the input again before a new operation');
  return proof.execution_id;
}
