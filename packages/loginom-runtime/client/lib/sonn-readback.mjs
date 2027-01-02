const need = (condition, message) => {
  if (!condition) throw Error('SONN readback: '+message);
};
const sameNode = (left,right) => left && right &&
  ['document_id','workflow_id','node_id'].every(key=>left[key]===right[key]);

export function sonnConfigurationReadback({node, phases, operation_id}) {
  const phase = name => {
    const matches = phases.filter(entry=>entry.phase===name && entry.receipt_id===operation_id+':'+name
      && entry.status==='verified' && entry.value?.verified===true && entry.value.cleanup_complete===true);
    need(matches.length===1,'verified '+name+' receipt required');
    return matches[0].value;
  };
  const configure = phase('configure'), saved = phase('node_finish');
  const mapped = phase('output_mapping'), finished = phase('finish');
  const configuration = configure.configuration, applying = configuration?.mode==='apply';
  const training = finished.training ?? {status:'not_requested'};
  need(configuration?.verified===true && sameNode(configuration.node_context,node)
    && configure.validation?.status==='accepted_by_loginom_next' && mapped.deferred_schema===true,
  'owned settings and both output definitions are required');
  need(applying ? saved.mode==='close'&&saved.settings_applied===false&&saved.draft_discarded===true
    &&finished.settings_applied===false&&training.status==='not_requested'
    : saved.mode==='done'&&saved.settings_applied===true
      &&(finished.mode!=='execute'||training.status==='trained'&&sameNode(training.node,node)
        &&training.execution_id!==finished.execution_id&&training.source?.length===1
        &&sameNode(training.source[0].node,finished.sonn_source?.node)&&training.source[0].output===finished.sonn_source.output),
  'training and saved-model Apply require distinct verified lifecycle receipts');
  const features = configuration.fields.filter(field=>field.usage_type===3).map(field=>field.name);
  need(features.length>0&&configuration.normalization==='none'&&Number.isSafeInteger(configuration.size_x)
    &&configuration.size_x>=2&&configuration.size_x<=100&&Number.isSafeInteger(configuration.seed)&&configuration.seed>0,
  'observed 1D Kohonen settings are incomplete');
  const execution = finished.mode==='execute' ? phase('execute') : null;
  need(!execution || execution.execution_id===finished.execution_id && finished.sonn_source?.input===0 && typeof finished.sonn_source_execution_id==='string',
    'output execution or source identity differs');
  return {
    kind:'sonn', scope:'observed_before_verified_finish', values_are:'observed_ui_values', node,
    receipt_ids:['configure','node_finish','output_mapping','finish'].map(name=>operation_id+':'+name),
    mode:configuration.mode, topology:'1d', features, size_x:configuration.size_x,
    seed:configuration.seed, normalization:'none', training,
    ...(execution?{source:finished.sonn_source,source_execution_id:finished.sonn_source_execution_id,execution_id:execution.execution_id}:{}),
    package_persistence_verified:false,
  };
}
