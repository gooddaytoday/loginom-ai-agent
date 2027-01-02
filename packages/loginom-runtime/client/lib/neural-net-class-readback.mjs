const trainingSummary=[
 ['TotalSamples','integer'],
 ['TotalSelectedSamples','integer'],
 ['TrainSamples','integer'],
 ['TrainRMSError','real'],
 ['TrainClsErrorPercentage','real'],
 ['TrainAvgCE','real'],
];

export async function readNeuralNetClassSummary(channel,{execution,predictorNames}){
 // Native Output_Var-1 is the first port in the variable-only inventory.
 const result=await channel.readVariablePort({port:0,execution});
 const output=result.output;
 if(result.verified!==true||result.cleanup_complete!==true||output?.port!==0||output.kind!=='variables'
  ||output.native_source!=='VariablesForm'||output.source!=='execution'||output.fresh!==true||output.execution_id!==execution.execution_id){
  throw Error('NeuralnetClass: fresh native Summary from the same execution required');
 }

 const schema=[...trainingSummary,...predictorNames.flatMap(name=>[
  ['GTest_'+name,'real'],
  ['GTestDF_'+name,'integer'],
  ['GTestPValue_'+name,'real'],
  ['MutualInf_'+name,'real'],
 ])];
 if(output.complete!==true||output.count!==schema.length||output.variables?.length!==schema.length
  ||!schema.every(([name,type],index)=>{
   const variable=output.variables[index];
   return variable?.index===index&&variable.name===name&&variable.type===type&&variable.cell?.type===type;
  })){
  throw Error('NeuralnetClass: Summary schema differs from the training counters and ordered predictor statistics; observed='
   +JSON.stringify((output.variables??[]).map(({index,name,type})=>({index,name,type})))
   +' expected='+JSON.stringify(schema.map(([name,type],index)=>({index,name,type}))));
 }
 return output;
}

export function verifyNeuralNetClassPredictions(output,{input_fields,target_field},inputSchema){
 const predicted=[
  ['PredictedClsID','integer'],['ActualClsID','integer'],[target_field+'_predicted','string'],
  ['PredictedClsProb','real'],['GiniIndex','real'],
 ];
 const schema=output.schema,input=schema.slice(predicted.length);
 const validInput=input_fields.every(name=>input.some(field=>field.name===name&&['real','integer'].includes(field.type)))
  &&input.some(field=>field.name===target_field&&field.type==='string');
 const matchesInput=!inputSchema||input.length===inputSchema.length
  &&input.every((field,index)=>['name','label','type'].every(key=>field[key]===inputSchema[index][key]));
 if(!validInput||!matchesInput||new Set(schema.map(field=>field.name)).size!==schema.length
  ||!predicted.every(([name,type],index)=>schema[index]?.name===name&&schema[index].type===type)){
  throw Error('NeuralnetClass: native prediction schema differs from the configured input and required outputs; observed='
   +JSON.stringify((schema??[]).map(({name,label,type})=>({name,label,type})))
   +' expected='+JSON.stringify([...predicted.map(([name,type])=>({name,type})),...(inputSchema??[]).map(({name,label,type})=>({name,label,type}))]));
 }
 for(const row of output.sample){
  const cell=row[3],value=cell?.value,posterior=typeof value==='number'||typeof value==='string'&&value.trim()!==''?Number(value):NaN;
  if(cell?.type!=='real'||cell.is_null!==false||!Number.isFinite(posterior)||posterior<0||posterior>1){
   throw Error('NeuralnetClass: a finite native posterior in 0..1 is required');
  }
 }
 return output;
}

export function neuralNetClassConfigurationReadback({node,phases,operation_id}){
 const separate=phases.some(phase=>phase.phase==='node_finish');
 const names=['input_mapping','configure',...(separate?['node_finish']:[]),'output_mapping','finish'];
 const accepted=names.map(name=>{
  const matching=phases.filter(phase=>phase.phase===name);
  const phase=matching[0];
  if(matching.length!==1||phase.receipt_id!==operation_id+':'+name||phase.status!=='verified'
   ||phase.value?.verified!==true||phase.value.cleanup_complete!==true){
   throw Error('NeuralnetClass: missing verified '+name+' receipt');
  }
  return phase;
 });
 const [,configured]=accepted,finished=accepted.at(-1).value;
 const wizard=separate?accepted[2].value:accepted.at(-2).value.wizard_finish;
 const config=configured.value.configuration,training=finished.training??{status:'not_requested'};
 const owns=context=>['document_id','workflow_id','node_id'].every(key=>context?.[key]===node[key]);
 if(!owns(config?.node_context)||wizard?.verified!==true||wizard.cleanup_complete!==true
  ||(!separate&&(!owns(wizard.node_context)||wizard.node_context.verified!==true||wizard.node_context.surface!=='graph'||wizard.execution_started!==false))){
  throw Error('NeuralnetClass: owned settings and wizard settlement are required');
 }
 const applying=config.mode==='apply';
 if(applying){
  if(configured.value.validation?.status!=='observed_saved_profile'||wizard.mode!=='close'||wizard.draft_discarded!==true
   ||wizard.settings_applied!==false||finished.settings_applied!==false||finished.mode!=='execute'||training.status!=='not_requested'){
   throw Error('NeuralnetClass: applying a saved model requires verified cancellation and no training');
  }
 }else{
  const source=training.source?.[0];
  const trained=training.status==='trained'&&owns(training.node)&&typeof training.execution_id==='string'&&training.execution_id.length>0
   &&training.execution_id!==finished.execution_id&&training.source?.length===1&&source?.input===0
   &&source.node?.document_id===node.document_id&&source.node?.workflow_id===node.workflow_id
   &&typeof source.node.node_id==='string'&&source.node.node_id!==node.node_id;
  if(configured.value.validation?.status!=='accepted_by_loginom_next'||wizard.settings_applied!==true||finished.settings_applied!==true
   ||!(finished.mode==='execute'?trained:finished.mode==='done'&&training.status==='not_requested')){
   throw Error('NeuralnetClass: verified settings and explicit training of the owned node are required');
  }
 }
 const input_fields=config.fields.filter(field=>field.usage_type===3).map(field=>field.name);
 const targets=config.fields.filter(field=>field.usage_type===4);
 if(targets.length!==1||input_fields.length!==2
  ||config.normalization.filter(field=>input_fields.includes(field.name)&&field.norm_type===0).length!==2){
  throw Error('NeuralnetClass: one target and two observed unnormalized predictor fields are required');
 }
 return {kind:'neural_net_class',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:structuredClone(node),
  receipt_ids:accepted.map(phase=>phase.receipt_id),mode:applying?'apply':'manual',input_fields,target_field:targets[0].name,
  normalization:'none',settings:{...config.partition,...config.training},training:structuredClone(training),
  model_identity_verified:false,package_persistence_verified:false};
}
