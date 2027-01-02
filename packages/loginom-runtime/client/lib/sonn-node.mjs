import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {sonnParametersSchema} from './node-api.mjs';
import {readSonnOutputs} from './sonn-output.mjs';
import {validateSonnParameters} from './sonn-parameters.mjs';
import {preflightSonnSource, verifySonnSourceExecution} from './sonn-preflight.mjs';
import {beforeSonnExecute, configureSonn, inspectSonnInput, observeSonnInput} from './sonn-procedure.mjs';
import {sonnConfigurationReadback} from './sonn-readback.mjs';

export function createSonnNodeSupport(config) {
  const support = createTabularTransformNodeSupport(config, {
    type:'datamining.sonn', modes:['kohonen','apply'], revision:'sonn-r01',
    parameterSchema:sonnParametersSchema,
    validate:validateSonnParameters,
    preflight:preflightSonnSource,
    configurationObservation:{condition:'SONN input roles', readClustering:true,
      ready:state=>state.wizard?.stage==='input_mapping'&&state.node_clustering?.verified===true},
    configureInputs:inspectSonnInput,
    configure:configureSonn,
    async configureAllOutputs(_channel,configuration) {
      return {...configuration, verified:true, cleanup_complete:true, effect_possible:false, deferred_schema:true};
    },
    beforeGraphExecute:beforeSonnExecute,
    executionBaselineAfterConfigure:request=>request.mode==='apply',
    readOutputs:readSonnOutputs,
    readback:sonnConfigurationReadback,
  });
  return {...support, nodeApplyDriverFactory(options) {
    const drivers = support.nodeApplyDriverFactory(options);
    const applying = options.operation.parameters.mode==='apply';
    let executionSource;
    return {...drivers,
      async beforeTarget(ctx) {
        const proof = await drivers.beforeTarget(ctx);
        options.operation.sonnPreflight = proof;
        return proof;
      },
      async mapPorts(mappings,ctx) {
        if (applying && ctx.receipt_id===options.operation.id+':input_mapping') {
          return {verified:true,cleanup_complete:true,effect_possible:false,settings_applied:false};
        }
        return drivers.mapPorts(mappings,ctx);
      },
      async finish(mode,ctx) {
        return drivers.finish(applying?'close':mode,ctx);
      },
      async finishGraph(mode,ctx) {
        if (mode!=='execute') return drivers.finishGraph(mode,ctx);
        const source = await observeSonnInput(options.operation,ctx);
        const preflight = options.operation.sonnPreflight;
        if (!applying && (!preflight?.execution_id || source.output!==preflight.port
          || !['document_id','workflow_id','node_id'].every(key=>preflight.source?.[key]===source.node[key])))
          throw Error('SONN: training input differs from the preflight source');
        const sourceExecution = await verifySonnSourceExecution(options,ctx,config,source,preflight?.execution_id);
        const finish = await drivers.finishGraph(mode,ctx);
        executionSource = {source, execution_id:sourceExecution};
        return {...finish, sonn_source:source, sonn_source_execution_id:sourceExecution, ...(applying?{settings_applied:false}:{})};
      },
      async readOutput(read,ctx) {
        const source = await observeSonnInput(options.operation,ctx);
        if (!executionSource || JSON.stringify(executionSource.source)!==JSON.stringify(source))
          throw Error('SONN: source connection changed before output read');
        await verifySonnSourceExecution(options,ctx,config,source,executionSource.execution_id);
        return drivers.readOutput(read,ctx);
      },
    };
  }};
}
