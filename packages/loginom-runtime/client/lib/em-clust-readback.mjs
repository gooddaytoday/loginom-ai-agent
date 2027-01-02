const requireValue = (valid,message)=>{
 if(!valid) throw Error('EM clustering readback: '+message);
};
const sameNode = (record,node)=>['document_id','workflow_id','node_id'].every(key=>record?.[key]===node[key]);

export function emClustConfigurationReadback({node,phases,operation_id}) {
 const receipts = ['input_mapping','configure','node_finish','output_mapping','finish'].map(phase=>{
  const matches = phases.filter(receipt=>receipt.phase===phase);
  const receipt = matches[0];
  requireValue(matches.length===1 && receipt.status==='verified' && receipt.receipt_id===operation_id+':'+phase &&
   receipt.value?.verified===true && receipt.value.cleanup_complete===true,'verified receipt required for '+phase);
  return receipt;
 });
 const [,configured,saved,,finished] = receipts.map(receipt=>receipt.value);
 const c = configured.configuration;
 requireValue(c?.verified===true && sameNode(c.node_context,node) &&
  configured.validation?.status==='accepted_by_loginom_next','verified settings for this node are required');
 const features = c.fields.filter(field=>field.usage_type===3).map(field=>field.name);
 requireValue((c.mode==='fixed' || c.mode==='apply') && c.auto===false && c.independent_variables===true &&
  c.median_modification===false && Number.isSafeInteger(c.clusters) && c.clusters>=2 &&
  Number.isSafeInteger(c.seed) && c.seed>0 && features.length>0 &&
  c.fields.every(field=>field.usage_type===0 || field.usage_type===3),'observed settings are outside the fixed EM slice');
 requireValue(c.normalization.length===features.length &&
  features.every((name,index)=>c.normalization[index]?.name===name && c.normalization[index].norm_type===0),
  'all observed features must have no normalization');
 const applying = c.mode==='apply';
 const didTrain = !applying && finished.mode==='execute';
 const training = finished.training;
 if(finished.mode==='execute') {
  requireValue(typeof finished.execution_id==='string' && finished.execution_id.length>0,'verified execution identity is required');
 }
 if(applying) {
  requireValue(saved.settings_applied===false && saved.draft_discarded===true && finished.settings_applied===false &&
   finished.mode==='execute','apply requires verified Cancel and preserved settings');
 } else {
  requireValue(saved.settings_applied===true && finished.settings_applied===true &&
   (finished.mode==='done' || finished.mode==='execute'),'fixed settings must be committed');
 }
 if(didTrain) {
  requireValue(training?.status==='trained' && sameNode(training.node,node) && typeof training.execution_id==='string' &&
   training.execution_id.length>0 && training.execution_id!==finished.execution_id &&
   training.source?.length===1 && training.source[0].input===0,'separate Teach on the connected source must precede Execute');
 } else {
  requireValue(training===undefined,'this operation must not request Teach');
 }
 return {kind:'em_clust',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:structuredClone(node),
  receipt_ids:receipts.map(receipt=>receipt.receipt_id),mode:c.mode,features,clusters:c.clusters,seed:c.seed,normalization:'none',
  independent_variables:c.independent_variables,median_modification:c.median_modification,
  training:structuredClone(training??{status:'not_requested'}),package_persistence_verified:false};
}
