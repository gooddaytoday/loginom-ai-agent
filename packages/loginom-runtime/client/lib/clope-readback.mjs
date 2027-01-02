const need=(value,message)=>{if(!value)throw Error('CLOPE readback: '+message);};
const sameNode=(a,b)=>a&&b&&['document_id','workflow_id','node_id'].every(key=>a[key]===b[key]);

export function clopeConfigurationReadback({node,phases,operation_id}){
 const names=['input_mapping','configure','node_finish','output_mapping','finish'];
 const receipts=names.map(phase=>{
  const found=phases.filter(receipt=>receipt.phase===phase);
  need(found.length===1&&found[0].status==='verified'&&found[0].receipt_id===operation_id+':'+phase
   &&found[0].value?.verified===true&&found[0].value.cleanup_complete===true,'verified receipt required for '+phase);
  return found[0];
 });
 const [,configured,saved,,finished]=receipts.map(receipt=>receipt.value);
 const c=configured.configuration;
 need(c?.verified===true&&sameNode(c.node_context,node)&&['clope','apply'].includes(c.mode)
  &&configured.validation?.status==='accepted_by_loginom_next','owned settings were not accepted');
 const applying=c.mode==='apply',training=finished.training??{status:'not_requested'};
 if(applying){
  need(saved.mode==='close'&&saved.settings_applied===false&&saved.draft_discarded===true
   &&finished.settings_applied===false&&training.status==='not_requested','saved apply must discard the draft and preserve the model');
 }else{
  need(saved.mode==='done'&&saved.settings_applied===true&&finished.settings_applied===true,'settings were not committed');
  need(finished.mode==='execute'
   ?training.status==='trained'&&sameNode(training.node,node)&&typeof training.execution_id==='string'&&training.execution_id.length>0
     &&training.execution_id!==finished.execution_id&&training.source?.length===1&&training.source[0].input===0
   :training.status==='not_requested','Teach must complete on the main input before a separate Execute');
 }
 const transaction=c.fields.filter(field=>field.usage_type===c.roles.transaction);
 const item=c.fields.filter(field=>field.usage_type===c.roles.item);
 need(transaction.length===1&&item.length===1&&transaction[0].name!==item[0].name&&c.repulsion>=1&&c.repulsion<=4,'observed roles or repulsion are invalid');
 return {kind:'clope',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:structuredClone(node),
  receipt_ids:receipts.map(receipt=>receipt.receipt_id),mode:c.mode,transaction_field:transaction[0].name,item_field:item[0].name,
  repulsion:c.repulsion,training:structuredClone(training),package_persistence_verified:false};
}
