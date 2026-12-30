import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {neuralNetRegParametersSchema} from './node-api.mjs';
import {resolveLinRegressionRoles} from './linregression-parameters.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {neuralNetRegType, requireNeuralNetReg, validateNeuralNetRegParameters} from './neural-net-reg-parameters.mjs';
import {configureNeuralNetReg} from './neural-net-reg-procedure.mjs';
import {neuralNetRegReadback} from './neural-net-reg-readback.mjs';
import {readNeuralNetRegPredictions} from './neural-net-reg-output.mjs';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function currentInput(options, context) {
  const graph = await options.operation.nodeTargetAdapter.observe({
    document_id:context.document_id, workflow_ref:context.workflow_ref,
  }, context.deadline, context.signal);
  const links = graph.links.filter(link => link.target === context.node.node_id);
  const source = links.length === 1 && graph.nodes.find(entry => entry.ref.node_id === links[0].source);
  requireNeuralNetReg(graph.complete === true && source && links[0].input === 0, 'one bound table source must be observed at input 0');
  return {node:source.ref, output:links[0].output, input:0};
}

async function ensureInactiveBeforeTrain(channel, node) {
  const graph = state => state.prepared_node_context?.verified === true
    && state.prepared_node_context.surface === 'graph' && state.prepared_node_context.locked === false
    && ['document_id','workflow_id','node_id'].every(key => state.prepared_node_context[key] === node[key])
    && state.wizard?.status === 'absent' && state.node_outputs?.verified === true;
  const before = await channel.observe({condition:'owned regression node before Train',readOutputs:true,ready:graph});
  if (!before.node_outputs.node_selected) await selectPreparedGraphNode(channel,before,'select owned regression node for Train',{refreshReplacedBody:true});
  const controls = (state,verb) => state.ui.elements.filter(element =>
    element.graph_execution?.node_id === node.node_id && element.allowed_actions.includes(verb));
  const deactivate = state => controls(state,'deactivate_graph_node');
  const activate = state => controls(state,'execute_graph_node');
  const selected = state => graph(state) && state.node_outputs.node_selected;
  const state = await channel.observe({
    condition:'selected regression activation state', readOutputs:true,
    ready:s => selected(s) && deactivate(s).length + activate(s).length === 1,
  });
  if (deactivate(state).length === 1) {
    await channel.perform({
      condition:'deactivate the same regression node before Train',initialObservation:state,
      ready:s => selected(s) && deactivate(s).length === 1,
      identity:s => ({node,control:deactivate(s)[0].graph_execution}),
      resolve:s => ({verb:'deactivate_graph_node',ref:deactivate(s)[0].ref}),
    });
    await channel.observe({
      condition:'regression node is inactive before Train',readOutputs:true,
      ready:s => selected(s) && activate(s).length === 1 && deactivate(s).length === 0,
    });
  }
}

export function createNeuralNetRegNodeSupport(config) {
  const support = createTabularTransformNodeSupport(config, {
    type:neuralNetRegType,modes:['manual','apply'],revision:'neural-net-reg-v1-internal-1',
    parameterSchema:neuralNetRegParametersSchema,validate:validateNeuralNetRegParameters,
    validateInput(parameters,resolved,native) {
      return resolveLinRegressionRoles({
        input_fields:[parameters.input_field],target_field:parameters.target_field,
      },resolved.fields ?? native.target_fields);
    },
    configurationObservation:{
      condition:'neural regression input roles',readLinRegression:true,
      ready:s => s.wizard?.stage === 'input_mapping' && s.node_linregression?.verified === true,
    },
    configure:configureNeuralNetReg,readback:neuralNetRegReadback,refreshGraphBodyAfterPortCommit:true,
    executionBaselineAfterConfigure:request => request.mode === 'apply',
    async configureAllOutputs(channel, configuration) {
      // The native ports are materialized by execution, with automatic mappings.
      return {verified:true,cleanup_complete:true,effect_possible:false,fields:configuration.fields};
    },
    async beforeGraphExecute(options, context, configuration, channel) {
      if (options.operation.nodeApply.request.mode === 'apply') return {};
      const source = await currentInput(options, context);
      await ensureInactiveBeforeTrain(channel, context.node);
      const training = await trainConfiguredNode(channel, context.node);
      requireNeuralNetReg(same(await currentInput(options, context),source),'input changed during Train');
      return {training:{...training,source:[source]}};
    },
    readOutputs:(channel, read, context, mapped) => readNeuralNetRegPredictions(channel,read,context,mapped.fields),
  });

  return {...support,nodeApplyDriverFactory(options) {
    const drivers = support.nodeApplyDriverFactory(options);
    const applying = options.operation.parameters.mode === 'apply';
    let executionSource;
    return {
      ...drivers,
      async mapPorts(mappings,context) {
        if (applying && context.receipt_id === options.operation.id + ':input_mapping')
          return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false};
        return drivers.mapPorts(mappings,context);
      },
      finish:(mode,context) => drivers.finish(applying ? 'close' : mode, context),
      async finishGraph(mode,context) {
        if (mode === 'execute') executionSource = await currentInput(options,context);
        const result = await drivers.finishGraph(mode,context);
        if (executionSource) {
          requireNeuralNetReg(same(await currentInput(options,context),executionSource)
            && (!result.training || same(result.training.source,[executionSource])), 'Train and Execute must retain the observed input');
        }
        return {...result,...(applying ? {settings_applied:false} : {}),...(executionSource ? {input_source:executionSource} : {})};
      },
      async waitExecution(context) {
        const completed = await drivers.waitExecution(context);
        if (completed.status === 'completed')
          requireNeuralNetReg(same(await currentInput(options,context),executionSource), 'input changed during Execute');
        return completed;
      },
    };
  }};
}
