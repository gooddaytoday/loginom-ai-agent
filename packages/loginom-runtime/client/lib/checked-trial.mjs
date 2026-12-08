import {NODE_CONTRACT_REVISION,NODE_TYPES} from './node-contracts.mjs';
import {NODE_READ_MODE} from './node-read-contract.mjs';
import {nodeReadExports} from './node-read-exports.mjs';

// Called only after the private checked-copy guard. Bind the calculation to the graph
// visible now, including its native dependencies, before issuing an execution.
export function checkedTrialRead(prepared,observation,copyPath,guid,operationId) {
  const graph=observation?.graph;
  if (!copyPath || observation?.status!=='READY' || observation.package_ref?.path!==copyPath ||
      !graph?.complete || !graph.interaction_ready || graph.document_id!==prepared.document_id ||
      graph.workflow_ref?.workflow_id!==prepared.workflow_ref.workflow_id)
    throw Error('PACKAGE_CHECK_TRIAL_COPY_CHANGED');
  const nodes=graph.nodes.filter(node=>node.ref.node_id===guid);
  const target=nodes[0];
  if (nodes.length!==1 || target.ref.document_id!==graph.document_id || target.ref.workflow_id!==graph.workflow_ref.workflow_id ||
      !NODE_TYPES[target.type]?.tabular_outputs || NODE_TYPES[target.type].output_kinds?.[0]==='tree' ||
      ['programming.javascript','programming.python'].includes(target.type))
    throw Error('PACKAGE_CHECK_TRIAL_OUTPUT_UNAVAILABLE');
  const exports=nodeReadExports({
    nodes:graph.nodes.map(({ref,type,label,boundary_role})=>({guid:ref.node_id,type,label,boundary_role})),
    links:graph.native_links,
  },guid,{diagnostic:true});
  if(exports.length)throw Error('PACKAGE_CHECK_TRIAL_EXTERNAL_EXPORT');
  return {
    operation_id:operationId, contract_revision:NODE_CONTRACT_REVISION,
    document_id:graph.document_id, workflow_ref:graph.workflow_ref,
    target:{kind:'existing',type:target.type,ref:target.ref},inputs:[],mappings:[],
    mode:NODE_READ_MODE,finish:'execute',
    parameters:{source_operation_id:prepared.operation_id,execution_policy:'execute',observed_schema:true,schemas:[{port:0,schema:null}]},
    read:{ports:[0],sample_rows:0,require_exact_numbers:false},
    budgets:{configure_ms:120000,execute_ms:120000,total_ms:240000},
  };
}
