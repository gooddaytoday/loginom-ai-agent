import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {matchesExpectedOutput} from './expected-outputs.mjs';

// condition-variable: the CSV of the selected branch is the same table for both
// branches, so the branch itself is proved by internal checkpoints: round 0
// reads only port 0 with activity [true,false], round 1 (after Mode := 0, same
// node, no reconfiguration) reads only port 1 with activity [false,true].
const ALLOWED_TYPES=['imports.text','variables.user','control.condition','exports.text'];
const nonEmpty=v=>typeof v==='string'&&v.length>0;
const validRef=r=>r&&['document_id','workflow_id','node_id'].every(k=>nonEmpty(r[k]));
const sameRef=(a,b)=>validRef(a)&&validRef(b)&&['document_id','workflow_id','node_id'].every(k=>a[k]===b[k]);
const need=(ok,code)=>{if(!ok)throw Error(code);};

function saveOutputMatchesPath(output,pkg){
 if(!output||typeof output!=='object')return false;
 const packageRef=output.package_ref;
 if(output.save_completed===true){
  if('path' in output&&output.path!==pkg)return false;
  if(packageRef&&typeof packageRef==='object'){
   if('path' in packageRef&&packageRef.path!==pkg)return false;
   if('active_identity' in packageRef&&packageRef.active_identity!==pkg)return false;
  }
  return true;
 }
 return output.reopened===true&&packageRef?.kind==='package'&&packageRef.path===pkg&&packageRef.active_identity===pkg;
}

function encodeFinalVariables(variables){
 return variables.map(v=>{
  const c=v.cell;
  if(c?.is_null===true)return {name:v.name,type:v.type,value:null,label_any:true};
  if(v.type==='integer'){
   const n=Number(c.value);
   need(c.precision==='exact_integer'&&typeof c.value==='string'&&/^-?[0-9]+$/.test(c.value)&&Number.isSafeInteger(n),'CONDITION_MODE_UPDATE');
   return {name:v.name,type:v.type,value:n,label_any:true};
  }
  return {name:v.name,type:v.type,value:c.value,label_any:true};
 });
}

function readVerifiedUserVariables(cp,varsNode){
 const r=cp?.result,rb=r?.configuration?.readback;
 if(r?.status!=='SUCCEEDED'||r.cleanup_complete!==true||!sameRef(r.node,varsNode))return null;
 if(r.configuration?.status!==undefined&&r.configuration.status!=='applied')return null;
 if(rb?.kind!=='user_variables'||rb.mode!=='values'||rb.scope!=='observed_after_verified_finish'
  ||rb.values_are!=='independent_owned_user_variables'||!Array.isArray(rb.variables)||!rb.variables.length)return null;
 return rb;
}

export function checkConditionBranches(initial,final,events,context={}){
 need(Array.isArray(events),'CONDITION_JOURNAL_INVALID');
 const preparedEvents=[],preparedByOp=new Map(),checkpointEvents=[],checkpointByOp=new Map();
 for(const [index,e] of events.entries()){
  if(e?.phase==='node_apply_prepared'){
   need(nonEmpty(e.operation_id),'CONDITION_JOURNAL_INVALID');
   const entry={index,operation_id:e.operation_id,request:e.request};
   if(preparedByOp.has(e.operation_id)){
    need(isDeepStrictEqual(preparedByOp.get(e.operation_id).request,e.request),'CONDITION_DUPLICATE_OPERATION');
    continue;
   }
   preparedByOp.set(e.operation_id,entry);preparedEvents.push(entry);
  }else if(e?.phase==='node_checkpoint'){
   need(nonEmpty(e.operation_id),'CONDITION_JOURNAL_INVALID');
   if(checkpointByOp.has(e.operation_id)){
    need(isDeepStrictEqual(checkpointByOp.get(e.operation_id).result,e.result),'CONDITION_DUPLICATE_OPERATION');
    continue;
   }
   const entry={index,operation_id:e.operation_id,result:e.result};
   checkpointByOp.set(e.operation_id,entry);checkpointEvents.push(entry);
  }
 }
 need(preparedEvents.every(r=>ALLOWED_TYPES.includes(r.request?.target?.type)),'CONDITION_SUBSTITUTE_NODE');
 const newConds=preparedEvents.filter(r=>r.request?.target?.type==='control.condition'&&r.request.target.kind==='new');
 need(newConds.length===1,'CONDITION_SUBSTITUTE_NODE');
 const portsReq=newConds[0];
 need(portsReq.request.mode==='ports'&&portsReq.request.finish==='done','CONDITION_PORTS_SETUP');
 const portsDone=checkpointByOp.get(portsReq.operation_id);
 need(portsDone&&portsDone.index>portsReq.index&&portsDone.result?.status==='SUCCEEDED'&&portsDone.result.cleanup_complete===true
  &&validRef(portsDone.result.node)&&portsDone.result.configuration?.readback?.kind==='control_condition'
  &&portsDone.result.configuration.readback.mode==='ports','CONDITION_PORTS_SETUP');
 const condNode=portsDone.result.node;

 const validateRound=(cp,req,expected,allowInitialLinks)=>{
  const w=expected.outputs[0],r=cp.result,rb=r?.configuration?.readback;
  if(!req||req.index>=cp.index)return false;
  if(req.request?.target?.type!=='control.condition'||req.request.target.kind!=='existing'||!sameRef(req.request.target.ref,condNode)
   ||req.request.mode!=='variable_branch'||req.request.finish!=='execute')return false;
  if(!allowInitialLinks&&(Object.keys(req.request.parameters??{}).length||req.request.inputs?.length||req.request.variable_inputs?.length
   ||req.request.mappings?.length||req.request.bindings?.length))return false;
  if(r?.status!=='SUCCEEDED'||r.cleanup_complete!==true||r.execution?.status!=='completed')return false;
  if(!sameRef(r.node,condNode)||(r.configuration?.status!==undefined&&r.configuration.status!=='applied')
   ||rb?.kind!=='control_condition'||rb.mode!=='variable_branch'
   ||rb.pass_to_output!==true||rb.debug_mode!==false)return false;
  if(rb.node!==undefined&&!sameRef(rb.node,condNode))return false;
  if(!Array.isArray(rb.inputs)||rb.inputs.length!==2||rb.inputs[0]?.kind!=='table'||rb.inputs[0].port!==0
   ||rb.inputs[1]?.kind!=='variables'||rb.inputs[1].port!==0)return false;
  const b0=rb.branches?.[0],b1=rb.branches?.[1];
  if(!Array.isArray(rb.branches)||rb.branches.length!==2
   ||b0?.name!=='Detailed'||b0.output_port!==0||!Array.isArray(b0.conditions)||b0.conditions.length!==1
   ||b0.conditions[0]?.variable!=='Mode'||b0.conditions[0].relation!=='='||b0.conditions[0].value!==1
   ||b1?.name!=='Иначе'||b1.output_port!==1||b1.conditions!==null)return false;
  const execId=r.execution.execution_id;
  if(!nonEmpty(execId)||r.output?.execution_id!==execId)return false;
  const ports=r.output?.ports;
  if(!Array.isArray(ports)||ports.length!==1)return false;
  const p=ports[0];
  if(p?.port!==w.output_port||p.fresh!==true||p.sample_complete!==true||p.execution_id!==execId
   ||!nonEmpty(p.port_guid)||!matchesExpectedOutput(p,w))return false;
  const ba=r.output?.branch_activity;
  if(!Array.isArray(ba)||ba.length!==2||ba[0]?.port!==0||ba[1]?.port!==1
   ||typeof ba[0].label!=='string'||!ba[0].label.startsWith('Detailed')
   ||typeof ba[1].label!=='string'||!ba[1].label.startsWith('Иначе'))return false;
  const wantExec=w.output_port===0?[true,false]:[false,true];
  if(ba[0].executed!==wantExec[0]||ba[1].executed!==wantExec[1])return false;
  if(ba[0].port_guid!==undefined||ba[1].port_guid!==undefined){
   if(!nonEmpty(ba[0].port_guid)||!nonEmpty(ba[1].port_guid)||ba[0].port_guid===ba[1].port_guid
    ||ba[w.output_port].port_guid!==p.port_guid)return false;
  }
  return true;
 };

 const condCheckpoints=checkpointEvents.filter(cp=>(cp.result?.configuration?.readback?.kind==='control_condition'
  ||(preparedByOp.get(cp.operation_id)?.request?.target?.type==='control.condition'&&cp.result?.execution?.status==='completed'))
  &&cp.operation_id!==portsReq.operation_id);
 const first=condCheckpoints.find(cp=>cp.index>portsDone.index&&validateRound(cp,preparedByOp.get(cp.operation_id),initial,true));
 need(first,'CONDITION_BRANCH_INITIAL');
 const condConfigOps=new Set();
 let importNode=null,varsNode=null;
 for(const req of preparedEvents){
  if(req.index<=portsDone.index||req.index>first.index||req.request?.target?.type!=='control.condition')continue;
  const cp=checkpointByOp.get(req.operation_id);
  if(!cp||cp.index<=req.index||cp.index>first.index)continue;
  const r=cp.result;
  if(r?.status!=='SUCCEEDED'||r.cleanup_complete!==true||!sameRef(r.node,condNode))continue;
  if(r.configuration?.status!==undefined&&r.configuration.status!=='applied')continue;
  const isFirst=req.operation_id===first.operation_id;
  const isPreConfig=!isFirst&&req.request.target.kind==='existing'&&sameRef(req.request.target.ref,condNode)
   &&req.request.mode==='variable_branch'&&req.request.finish==='done'&&r.execution?.status!=='completed';
  if(!isFirst&&!isPreConfig)continue;
  if(isPreConfig)condConfigOps.add(req.operation_id);
  if(req.request.inputs?.length){
   need(req.request.inputs.length===1&&req.request.inputs[0].input===0&&req.request.inputs[0].output===0
    &&validRef(req.request.inputs[0].source)&&!sameRef(req.request.inputs[0].source,condNode),'CONDITION_BRANCH_INITIAL');
   importNode=req.request.inputs[0].source;
  }
  if(req.request.variable_inputs?.length){
   need(req.request.variable_inputs.length===1&&req.request.variable_inputs[0].kind==='variables'
    &&req.request.variable_inputs[0].input===0&&req.request.variable_inputs[0].output===4
    &&validRef(req.request.variable_inputs[0].source)&&!sameRef(req.request.variable_inputs[0].source,condNode),'CONDITION_BRANCH_INITIAL');
   varsNode=req.request.variable_inputs[0].source;
  }
 }
 need(validRef(importNode)&&validRef(varsNode)&&!sameRef(importNode,varsNode),'CONDITION_BRANCH_INITIAL');

 const importsBefore=preparedEvents.filter(r=>r.request?.target?.type==='imports.text'&&r.request.target.kind==='new'&&r.index<first.index);
 need(importsBefore.length===1,'CONDITION_SUBSTITUTE_NODE');
 const importCp=checkpointByOp.get(importsBefore[0].operation_id);
 need(importCp&&importCp.result?.status==='SUCCEEDED'&&importCp.result.cleanup_complete===true&&sameRef(importCp.result.node,importNode),'CONDITION_SUBSTITUTE_NODE');
 need(!preparedEvents.some(r=>r.request?.target?.type==='imports.text'&&r.request.target.kind==='new'&&r.index>first.index),'CONDITION_SUBSTITUTE_NODE');

 const initialVarCps=checkpointEvents.filter(cp=>{
  const req=preparedByOp.get(cp.operation_id);
  return req&&req.index<cp.index&&cp.index<first.index&&req.request?.target?.type==='variables.user'
   &&readVerifiedUserVariables(cp,varsNode)!==null;
 });
 need(initialVarCps.length>0,'CONDITION_INITIAL_MODE');
 const initialVarsRb=readVerifiedUserVariables(initialVarCps.at(-1),varsNode);
 const initialMode=initialVarsRb.variables.find(v=>v.name==='Mode');
 need(initialMode?.type==='integer'&&initialMode.cell?.type==='integer'&&initialMode.cell.is_null===false
  &&initialMode.cell.precision==='exact_integer'&&initialMode.cell.value==='1','CONDITION_INITIAL_MODE');

 const varReqsAfter=preparedEvents.filter(r=>r.index>first.index&&r.request?.target?.type==='variables.user'&&r.request?.mode!=='read_existing_output');
 need(varReqsAfter.length===1,'CONDITION_MODE_UPDATE');
 const patchReq=varReqsAfter[0],patchCp=checkpointByOp.get(patchReq.operation_id);
 need(patchReq.request.target.kind==='existing'&&sameRef(patchReq.request.target.ref,varsNode)
  &&patchReq.request.mode==='values'&&patchReq.request.finish==='done'
  &&!patchReq.request.parameters?.remove?.length
  &&Array.isArray(patchReq.request.parameters?.variables)&&patchReq.request.parameters.variables.length===1
  &&patchReq.request.parameters.variables[0].name==='Mode'
  &&patchReq.request.parameters.variables[0].type==='integer'
  &&patchReq.request.parameters.variables[0].value===0,'CONDITION_MODE_UPDATE');
 need(patchCp&&patchCp.index>patchReq.index,'CONDITION_MODE_UPDATE');
 const patchRb=readVerifiedUserVariables(patchCp,varsNode);
 need(patchRb&&!patchRb.removed?.length,'CONDITION_MODE_UPDATE');
 const retained=v=>[v.id,v.index,v.name,v.label,v.type];
 need(isDeepStrictEqual(initialVarsRb.variables.map(retained),patchRb.variables.map(retained)),'CONDITION_MODE_UPDATE');
 for(const v of patchRb.variables){
  if(v.name==='Mode')continue;
  need(isDeepStrictEqual(v,initialVarsRb.variables.find(x=>x.name===v.name)),'CONDITION_MODE_UPDATE');
 }
 const updatedMode=patchRb.variables.find(v=>v.name==='Mode');
 need(updatedMode?.type==='integer'&&updatedMode.cell?.type==='integer'&&updatedMode.cell.is_null===false
  &&updatedMode.cell.precision==='exact_integer'&&updatedMode.cell.value==='0','CONDITION_MODE_UPDATE');

 for(const req of preparedEvents){
  if(req.index<=first.index||req.request?.target?.type!=='control.condition')continue;
  const r=req.request;
  need(r.target.kind==='existing'&&sameRef(r.target.ref,condNode)&&r.mode==='variable_branch'&&r.finish==='execute'
   &&!Object.keys(r.parameters??{}).length&&!r.inputs?.length&&!r.variable_inputs?.length&&!r.mappings?.length&&!r.bindings?.length,
   'CONDITION_RECONFIGURED');
 }

 const second=condCheckpoints.find(cp=>cp.index>patchCp.index&&cp.operation_id!==first.operation_id
  &&cp.result?.execution?.execution_id!==first.result.execution.execution_id
  &&validateRound(cp,preparedByOp.get(cp.operation_id),final,false));
 need(second,'CONDITION_BRANCH_FINAL');
 for(const cp of condCheckpoints){
  if(cp.operation_id!==first.operation_id&&cp.operation_id!==second.operation_id&&!condConfigOps.has(cp.operation_id)){
   throw Error('CONDITION_CONTRADICTING_EXECUTION');
  }
 }

 const exportSourceByNodeId=new Map(),exportDestByNodeId=new Map(),exportRecords=[];
 const validEndpoint=(ep,targetNodeId)=>ep&&nonEmpty(ep.source)&&ep.target===targetNodeId
  &&Number.isInteger(ep.output)&&ep.output>=0&&ep.input===0;
 for(const req of preparedEvents){
  if(req.request?.target?.type!=='exports.text')continue;
  const cp=checkpointByOp.get(req.operation_id);
  const reqNodeId=req.request.target.kind==='existing'?req.request.target.ref?.node_id:undefined;
  const isClose=req.request.finish==='close';
  if(!cp||cp.index<=req.index||cp.result?.status!=='SUCCEEDED'||cp.result.cleanup_complete!==true){
   const mutatedTarget=cp?.result?.node?.node_id??reqNodeId;
   const cleanNoEffect=cp?.result?.status==='NOT_APPLIED'&&cp.result.effect_possible===false&&!cp.result.replaced_links?.length;
   if(nonEmpty(mutatedTarget)&&!cleanNoEffect&&(req.request.inputs?.length>0||cp?.result?.replaced_links?.length>0)){
    exportSourceByNodeId.delete(mutatedTarget);
   }
   continue;
  }
  const node=cp.result.node;
  need(validRef(node),'CONDITION_EXPORT_SOURCE');
  if(req.request.target.kind==='existing')need(sameRef(req.request.target.ref,node),'CONDITION_EXPORT_SOURCE');
  const replacedLinks=cp.result.replaced_links;
  let replacedLink=null;
  if(replacedLinks!==undefined){
   need(Array.isArray(replacedLinks)&&replacedLinks.length<=1,'CONDITION_EXPORT_SOURCE');
   if(replacedLinks.length===1){
    const rep=replacedLinks[0];
    need(validEndpoint(rep?.created,node.node_id)
     &&(rep.removed===undefined||validEndpoint(rep.removed,node.node_id)),'CONDITION_EXPORT_SOURCE');
    replacedLink={source:{document_id:node.document_id,workflow_id:node.workflow_id,node_id:rep.created.source},output:rep.created.output};
   }
  }
  let link;
  if(req.request.inputs?.length===1){
   const inp=req.request.inputs[0];
   need(inp.input===0&&validRef(inp.source)&&Number.isInteger(inp.output)&&inp.output>=0,'CONDITION_EXPORT_SOURCE');
   if(replacedLink){
    need(replacedLink.source.node_id===inp.source.node_id&&replacedLink.output===inp.output,'CONDITION_EXPORT_SOURCE');
   }
   link={source:inp.source,output:inp.output};
   exportSourceByNodeId.set(node.node_id,link);
  }else if(replacedLink){
   link=replacedLink;
   exportSourceByNodeId.set(node.node_id,link);
  }else if(!req.request.inputs?.length&&req.request.target.kind==='existing'){
   link=exportSourceByNodeId.get(node.node_id);
  }else if(req.request.inputs?.length>1){
   throw Error('CONDITION_EXPORT_SOURCE');
  }
  if(isClose)continue;
  const cfgDest=cp.result.output?.file_artifacts?.[0]?.destination
   ??cp.result.configuration?.readback?.destination
   ??req.request.parameters?.destination;
  if(nonEmpty(cfgDest))exportDestByNodeId.set(node.node_id,cfgDest);
  if(cp.result.execution?.status!=='completed'||!nonEmpty(cp.result.execution?.execution_id))continue;
  const artifactExecId=cp.result.output?.file_artifacts?.[0]?.execution_id;
  if(artifactExecId!==undefined&&artifactExecId!==cp.result.execution.execution_id)continue;
  need(link,'CONDITION_EXPORT_SOURCE');
  const destination=cfgDest??exportDestByNodeId.get(node.node_id);
  need(nonEmpty(destination),'CONDITION_EXPORT_SOURCE');
  exportRecords.push({operation_id:req.operation_id,index:cp.index,node,destination,source:link.source,output:link.output});
 }
 const matchDest=(record,want,suffix)=>want?record.destination===want:record.destination.endsWith('/'+suffix)||record.destination===suffix;
 const wantDest0=Array.isArray(context.destinations)?context.destinations[0]:undefined;
 const wantDest1=Array.isArray(context.destinations)?context.destinations[1]:undefined;
 const export0=exportRecords.findLast(r=>matchDest(r,wantDest0,'detailed.csv'));
 need(export0&&export0.index>first.index&&export0.index<patchReq.index&&sameRef(export0.source,condNode)&&export0.output===0,'CONDITION_EXPORT_INITIAL_SOURCE');
 const export1=exportRecords.findLast(r=>matchDest(r,wantDest1,'other.csv'));
 need(export1&&export1.index>second.index&&sameRef(export1.source,condNode)&&export1.output===1,'CONDITION_EXPORT_FINAL_SOURCE');

 const SAVE_ACTIONS=['package.save_as','package.save_checkpoint'];
 const notAppliedSaveOps=new Set(events
  .filter(e=>e?.phase==='completed'&&SAVE_ACTIONS.includes(e.action_key)
   &&e.outcome?.status==='NOT_APPLIED'&&e.outcome.effect_possible===false&&nonEmpty(e.operation_id))
  .map(e=>e.operation_id));
 const anySaveEvents=events.flatMap((e,index)=>{
  if(!SAVE_ACTIONS.includes(e?.action_key))return [];
  if(e.phase==='prepared')return nonEmpty(e.operation_id)&&notAppliedSaveOps.has(e.operation_id)?[]:[{index,event:e}];
  if(['completed','reconciled','receipt_recovered','observed_state_accepted'].includes(e.phase)){
   if(e.outcome?.status==='NOT_APPLIED'&&e.outcome.effect_possible===false)return [];
   return [{index,event:e}];
  }
  return [];
 });
 const saveEvents=events.flatMap((e,index)=>e?.phase==='completed'&&SAVE_ACTIONS.includes(e.action_key)
  &&e.outcome?.status==='SUCCEEDED'&&e.outcome.cleanup_complete===true
  &&(!context.package_path||saveOutputMatchesPath(e.outcome.output,context.package_path))?[{index,event:e}]:[]);
 if(anySaveEvents.length>0){
  need(anySaveEvents.every(s=>s.index>export1.index),'CONDITION_PREMATURE_SAVE');
 }
 if(Array.isArray(context.model_replies)){
  const replies=context.model_replies;
  const saveReplies=replies.flatMap((r,index)=>r?.save_confirmed===true?[{index,reply:r}]:[]);
  const anySaveReplies=replies.flatMap((r,index)=>r?.save_confirmed===true
   ||(SAVE_ACTIONS.includes(r?.action_key)&&!(r.status==='NOT_APPLIED'&&r.effect_possible===false))
   ?[{index,reply:r}]:[]);
  need(saveReplies.length>0,'CONDITION_SAVE_ORDER_UNCONFIRMED');
  const settledIdx=opId=>replies.findIndex(r=>r?.operation_id===opId&&r.status==='SUCCEEDED'&&r.state!=='running');
  const r0Idx=settledIdx(first.operation_id),exp0Idx=settledIdx(export0.operation_id),
   patchIdx=settledIdx(patchCp.operation_id),r1Idx=settledIdx(second.operation_id),exp1Idx=settledIdx(export1.operation_id);
  const stageIndices=[r0Idx,exp0Idx,patchIdx,r1Idx,exp1Idx];
  if(saveEvents.length===0)need(stageIndices.every(i=>i>=0),'CONDITION_SAVE_ORDER_UNCONFIRMED');
  const matched=stageIndices.filter(i=>i>=0);
  need(anySaveReplies.every(s=>matched.every(stageIdx=>s.index>stageIdx)),'CONDITION_PREMATURE_SAVE');
  if(exp1Idx>=0)need(saveReplies.some(s=>s.index>exp1Idx),'CONDITION_SAVE_ORDER_UNCONFIRMED');
  for(const [a,b] of [[r0Idx,exp0Idx],[exp0Idx,patchIdx],[patchIdx,r1Idx],[r1Idx,exp1Idx]]){
   if(a>=0&&b>=0)need(a<b,'CONDITION_ORDER_INVALID');
  }
 }
 if(context.require_save===true){
  need(saveEvents.length>0,'CONDITION_SAVE_ORDER_UNCONFIRMED');
 }

 return {status:'PASS',node:condNode,import_node:importNode,variables_node:varsNode,
  executions:[first.result.execution.execution_id,second.result.execution.execution_id],
  branch_activity:[first.result.output.branch_activity,second.result.output.branch_activity].map(a=>a.map(b=>b.executed)),
  exports:[export0.destination,export1.destination],
  final_variables:encodeFinalVariables(patchRb.variables)};
}

// Cold: the saved Condition is executed by the stock cold reader without
// restoring settings; exactly the branch whose port is read must be active and
// the sibling branch must be proven blocked (partial_warning, FStatus=2).

function validateProvenColdPorts(outputs,{node}={}){
 if(outputs?.verified!==true||outputs.surface!=='graph')return null;
 if(node&&outputs.node_context!==undefined){
  if(outputs.node_context?.verified!==true||!sameRef(outputs.node_context,node))return null;
 }
 const ports=outputs.ports;
 if(!Array.isArray(ports)||ports.length!==2)return null;
 const branches=[];
 for(let i=0;i<2;i++){
  const p=ports[i];
  if(!p||p.kind==='tree'||p.index!==i||!nonEmpty(p.port_guid)||!nonEmpty(p.label))return null;
  const isActive=p.active===true&&p.table_state==='active'&&p.native_status===1;
  const isBlocked=p.active===false&&p.table_state==='partial_warning'&&p.native_status===2;
  if(!isActive&&!isBlocked)return null;
  branches.push({port:i,port_guid:p.port_guid,label:p.label,executed:isActive});
 }
 if(branches[0].port_guid===branches[1].port_guid)return null;
 if((ports[0].native_index!==undefined||ports[1].native_index!==undefined)
  &&(!Number.isSafeInteger(ports[0].native_index)||!Number.isSafeInteger(ports[1].native_index)
   ||ports[0].native_index<0||ports[0].native_index>=ports[1].native_index))return null;
 return branches;
}

function provenColdConditionBranches(outputs,{node}={}){
 const branches=validateProvenColdPorts(outputs,{node});
 return branches&&branches.filter(b=>b.executed).length===1?branches:null;
}

export function checkColdConditionActivity(outputs,port,{node}={}){
 const branches=validateProvenColdPorts(outputs,{node});
 need(branches,'CONDITION_COLD_PORTS');
 const active=branches.filter(b=>b.executed).map(b=>b.port);
 need(active.length===1&&active[0]===port,'CONDITION_COLD_BRANCH_ACTIVITY: active '+JSON.stringify(active)+', read port '+port);
 return branches;
}

function hasStrictPortStatus(outputs){
 return outputs?.verified===true&&outputs.surface==='graph'&&Array.isArray(outputs.ports)&&outputs.ports.length===2
  &&outputs.ports.every(p=>p&&typeof p.table_state==='string'&&Object.hasOwn(p,'native_status'));
}

function portsMatchObserved(observedPorts,evidencePorts){
 return Array.isArray(observedPorts)&&Array.isArray(evidencePorts)&&observedPorts.length===2&&evidencePorts.length===2
  &&observedPorts.every((o,i)=>['index','native_index','port_guid','tid','label'].every(k=>o?.[k]===evidencePorts[i]?.[k]));
}

export async function readColdConditionPortEvidence(page,binding,readNode){
 const before=await readNode(page,binding);
 if(!before?.verified||before.surface!=='graph')return {verified:false,reason:'node_context',node_context:before};
 const output=await page.evaluate(({binding:b,context})=>{
  const fail=reason=>({verified:false,reason});
  const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
  const app=globalThis.bg?.app,card=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab(),model=card?.Controller?.FController;
  const guid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
  const d=model?.FDiagram,nodes=d?.FNodes?.FCollection;
  const node=Array.isArray(nodes)?nodes.filter(n=>n.FGuid===b.node.node_id):[];
  if(node.length!==1||!Array.isArray(node[0].FPorts)||node[0].FPorts.length>16)return fail('graph_node');
  const tableIconStates={
   'output_table_active.svg':'active',
   'output_table_active_no_automapping.svg':'active',
   'output_table_warning.svg':'warning',
   'output_table_warning_no_automapping.svg':'warning',
   'output_table_inactive.svg':'inactive',
   'output_table_inactive_no_automapping.svg':'inactive',
   'output_table_error.svg':'error',
   'output_table_error_no_automapping.svg':'error',
   'output_table_hover.svg':'hover',
   'output_table_hover_no_automapping.svg':'hover',
  };
  const ports=[];
  for(const list of node[0].FPorts){
   if(!Array.isArray(list.FCollection)||list.FCollection.length>100)return fail('port_bound');
   for(const p of list.FCollection){
    const el=d.FmxGraph.view.getState(p.FCell)?.shape?.node,tid=el?.getAttribute('data-tid');
    const match=tid?.startsWith(context.tid+';')&&/^Output_Data(Tree)?-(\d+)$/.exec(tid.slice(context.tid.length+1));
    if(!match)continue;
    const tree=!!match[1],index=match[2];
    if(!/^[0-9]{1,2}$/.test(index)||!guid(p.FGuid)||[...exact(tid)].filter(candidate=>d.FmxGraph.container.contains(candidate)).length!==1||!d.FmxGraph.container.contains(el))return fail('port_identity');
    const images=[...el.querySelectorAll('image')];
    if(images.length!==1)return fail('port_icon');
    const rawHref=images[0].getAttribute('href')??images[0].getAttribute('xlink:href');
    const trimmedHref=typeof rawHref==='string'?rawHref.trim():'';
    const icon=trimmedHref?(trimmedHref.split('/').at(-1)||null):null;
    const nativeStatus=Number.isInteger(p.FStatus)?p.FStatus:null;
    const iconState=icon&&Object.hasOwn(tableIconStates,icon)?tableIconStates[icon]:null;
    const tableState=!iconState?'unknown'
     :iconState==='active'?(nativeStatus===1?'active':nativeStatus===null?'unknown':'inconsistent')
     :iconState==='warning'?(nativeStatus===2?'partial_warning':nativeStatus===null?'unknown':'inconsistent')
     :(nativeStatus===1?'inconsistent':iconState);
    if(tree)return fail('tree_port_unexpected');
    ports.push({native_index:Number(index),port_guid:p.FGuid,tid,label:p.FDisplayName,
     active:iconState==='active',port_icon:icon,native_status:nativeStatus,table_state:tableState,activity_source:'rendered_port_icon'});
   }
  }
  if(new Set(ports.map(p=>p.native_index)).size!==ports.length||new Set(ports.map(p=>p.port_guid)).size!==ports.length)return fail('duplicate_ports');
  ports.sort((a,b)=>a.native_index-b.native_index);
  return {verified:true,surface:'graph',ports:ports.map((p,index)=>({...p,index})),execution_freshness_verified:false};
 },{binding,context:before});
 const after=await readNode(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))return {verified:false,reason:'node_context_changed'};
 return {...output,node_context:after};
}

export function makeColdConditionPortEvidenceCode(binding,readNode){
 return `async page=>{const readNode=${readNode.toString()};return (${readColdConditionPortEvidence.toString()})(page,${JSON.stringify(binding)},readNode)}`;
}

export async function inspectColdConditionBranches(channel,port,{node,load,execute,binding,attempts=40,intervalMs=150}={}){
 if(typeof load!=='function'||typeof execute!=='function'||!binding){
  const observed=await channel.observe({condition:'cold Condition branch ports after execution',readOutputs:true,
   ready:s=>provenColdConditionBranches(s.node_outputs,{node})!==null,
   confirmIdentity:s=>provenColdConditionBranches(s.node_outputs,{node})});
  return checkColdConditionActivity(observed.node_outputs,port,{node});
 }
 const observed=await channel.observe({condition:'cold Condition branch ports after execution',readOutputs:true,
  ready:s=>s.node_outputs?.verified===true&&s.node_outputs.surface==='graph'&&Array.isArray(s.node_outputs.ports)&&s.node_outputs.ports.length===2
   &&(!hasStrictPortStatus(s.node_outputs)||provenColdConditionBranches(s.node_outputs,{node})!==null),
  confirmIdentity:s=>hasStrictPortStatus(s.node_outputs)
   ?provenColdConditionBranches(s.node_outputs,{node})
   :s.node_outputs.ports.map(p=>[p?.index,p?.native_index,p?.port_guid,p?.tid,p?.label])});
 if(hasStrictPortStatus(observed.node_outputs))return checkColdConditionActivity(observed.node_outputs,port,{node});
 const {readPreparedNodeContext}=await load('client/lib/node-context.mjs');
 const code=makeColdConditionPortEvidenceCode(binding,readPreparedNodeContext);
 let prev=null,last={verified:false,reason:'port_evidence_missing'};
 for(let attempt=0;attempt<attempts;attempt++){
  const evidence=await execute(code);
  const matched=evidence?.verified===true&&portsMatchObserved(observed.node_outputs.ports,evidence.ports);
  const proven=matched?provenColdConditionBranches(evidence,{node}):null;
  if(prev&&proven&&isDeepStrictEqual(proven,prev))return checkColdConditionActivity(evidence,port,{node});
  prev=matched?proven:null;
  last=matched?evidence:{verified:false,reason:'port_evidence_mismatch'};
  if(attempt+1<attempts)await new Promise(resolve=>setTimeout(resolve,intervalMs));
 }
 return checkColdConditionActivity(last,port,{node});
}

export function verifyColdConditionGraph(graph,audit={}){
 need(graph?.complete===true&&Array.isArray(graph.nodes)&&Array.isArray(graph.links),'CONDITION_COLD_GRAPH');
 const conditions=graph.nodes.filter(n=>n.type==='control.condition');
 need(conditions.length===1,'CONDITION_COLD_NODE_COUNT');
 const cond=conditions[0];
 need(validRef(cond.ref),'CONDITION_COLD_NODE_ID');
 if(audit.node_id!==undefined)need(cond.ref.node_id===audit.node_id,'CONDITION_COLD_NODE_ID');
 need(Array.isArray(cond.outputs)&&cond.outputs.includes(0)&&cond.outputs.includes(1),'CONDITION_COLD_PORTS');
 const tableLinks=graph.links.filter(l=>l.target===cond.ref.node_id);
 need(tableLinks.length===1&&tableLinks[0].input===0&&tableLinks[0].output===0,'CONDITION_COLD_TABLE_LINK');
 const tableSources=graph.nodes.filter(n=>n.ref?.node_id===tableLinks[0].source);
 need(tableSources.length===1&&tableSources[0].type==='imports.text'
  &&(audit.import_node_id===undefined||tableSources[0].ref.node_id===audit.import_node_id),'CONDITION_COLD_TABLE_LINK');
 const varLinks=(graph.variable_links??[]).filter(l=>l.target===cond.ref.node_id);
 need(varLinks.length===1&&varLinks[0].kind==='variables'&&varLinks[0].input===0&&varLinks[0].output===4,'CONDITION_COLD_VARIABLE_LINK');
 const varSources=graph.nodes.filter(n=>n.ref?.node_id===varLinks[0].source);
 need(varSources.length===1&&varSources[0].type==='variables.user'
  &&(audit.variables_node_id===undefined||varSources[0].ref.node_id===audit.variables_node_id),'CONDITION_COLD_VARIABLE_LINK');
 return {node:cond.ref,import_node:tableSources[0].ref,variables_node:varSources[0].ref,table_link:tableLinks[0],variable_link:varLinks[0]};
}

export function verifyColdConditionReadBinding({branch_activity,read_port,opened_port_guid,execution_id,read_execution_id}){
 need(Array.isArray(branch_activity)&&branch_activity.length===2
  &&branch_activity.filter(b=>b?.executed===true).length===1,'CONDITION_COLD_BRANCH_ACTIVITY');
 need(read_port===0||read_port===1,'CONDITION_COLD_BRANCH_ACTIVITY');
 const branch=branch_activity.find(b=>b.port===read_port);
 need(branch?.executed===true&&nonEmpty(branch.port_guid),'CONDITION_COLD_BRANCH_ACTIVITY');
 need(nonEmpty(opened_port_guid)&&opened_port_guid===branch.port_guid,'CONDITION_COLD_PORT_GUID');
 need(nonEmpty(execution_id)&&(read_execution_id===undefined||read_execution_id===execution_id),'CONDITION_COLD_EXECUTION_ID');
 return {execution_id,read_port,port_guid:branch.port_guid,
  branch_activity:branch_activity.map(({port,port_guid,label,executed})=>({port,port_guid,label,executed}))};
}

export async function observeColdConditionSavedSettings({load,channel,execute,binding,expected={},attempts=40,intervalMs=150}){
 const {openPreparedWizard}=await load('client/lib/node-wizard-open.mjs');
 const {closePreparedWizard}=await load('client/lib/node-wizard-close.mjs');
 const {selectPreparedGraphNode}=await load('client/lib/node-graph-selection.mjs');
 const {readConditionWizard}=await load('client/lib/control-condition-procedure.mjs');
 const prefix=binding.workflow_ref.prefix;
 const readWizard=async ready=>{
  const code=`async page=>page.evaluate(${readConditionWizard.toString()},${JSON.stringify(prefix)})`;
  let last;
  for(let attempt=0;attempt<attempts;attempt++){
   last=await execute(code);
   if(last?.verified===true&&ready(last))return last;
   await new Promise(resolve=>setTimeout(resolve,intervalMs));
  }
  return last;
 };
 const selected=await channel.observe({condition:'cold Condition selection',ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'});
 await selectPreparedGraphNode(channel,selected,'cold select Condition',{refreshReplacedBody:true});
 await openPreparedWizard(channel);
 try{
  await channel.observe({condition:'cold Condition ports page',ready:s=>s.wizard?.stage==='condition_ports'});
  const portsPage=await readWizard(w=>w.page==='ports'&&Array.isArray(w.ports)&&w.ports.length>0);
  need(portsPage?.verified===true&&portsPage.page==='ports'&&portsPage.ports?.length===2
   &&portsPage.ports[0].kind==='table'&&portsPage.ports[1].kind==='variables'
   &&portsPage.ports.every(p=>p.pass_to_output===true),'CONDITION_COLD_SAVED_PORTS');
  const ports=portsPage.ports.map(({index,kind,label,pass_to_output})=>({index,kind,label,pass_to_output}));
  const portsState=await channel.observe({condition:'cold Condition next step',ready:s=>s.wizard?.stage==='condition_ports'
   &&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions?.includes('click'))});
  await channel.perform({condition:'advance cold Condition wizard to branches',initialObservation:portsState,
   ready:s=>s.wizard?.stage==='condition_ports'
    &&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions?.includes('click')),
   identity:()=>binding.node,
   resolve:s=>{
    const buttons=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions?.includes('click'));
    need(buttons.length===1,'CONDITION_COLD_SAVED_NEXT');
    return {verb:'click',ref:buttons[0].ref};
   }});
  await channel.observe({condition:'cold Condition branches page',ready:s=>s.wizard?.stage==='condition_branches'});
  const wantBranch=expected.branch_name??'Detailed';
  const wantVar=expected.variable_name??'Mode';
  const wantValue=expected.condition_value??1;
  let branchesPage=await readWizard(w=>w.page==='branches'&&Array.isArray(w.branches)&&w.branches.length>0);
  need(branchesPage?.verified===true&&branchesPage.page==='branches'&&branchesPage.debug_mode===false
   &&branchesPage.branches?.length===1&&branchesPage.branches[0].name===wantBranch,'CONDITION_COLD_SAVED_BRANCH');
  if(branchesPage.selected_branch!==0){
   const {readPreparedNodeContext}=await load('client/lib/node-context.mjs');
   const selector='[data-tid='+JSON.stringify(prefix+';WizrdMCF;ConditionParamsWizard;colBranch_'+branchesPage.branches[0].name)+']:visible';
   const selectResult=await execute(`async page=>{
    const readNode=${readPreparedNodeContext.toString()};
    const owned=await readNode(page,${JSON.stringify(binding)});
    if(!owned?.verified||owned.surface!=='wizard'||owned.input_port||owned.output_port)return {selected:false,reason:'wizard_owner'};
    const loc=page.locator(${JSON.stringify(selector)});
    if(await loc.count()!==1)return {selected:false,reason:'branch_control'};
    await loc.click({timeout:15000});
    return {selected:true};
   }`);
   need(selectResult?.selected===true,'CONDITION_COLD_SAVED_BRANCH');
   branchesPage=await readWizard(w=>w.page==='branches'&&w.selected_branch===0&&Array.isArray(w.conditions)&&w.conditions.length>0);
  }else if(!Array.isArray(branchesPage.conditions)||branchesPage.conditions.length===0){
   branchesPage=await readWizard(w=>w.page==='branches'&&w.selected_branch===0&&Array.isArray(w.conditions)&&w.conditions.length>0);
  }
  need(branchesPage?.verified===true&&branchesPage.page==='branches'&&branchesPage.debug_mode===false
   &&branchesPage.selected_branch===0&&branchesPage.branches?.length===1&&branchesPage.branches[0].name===wantBranch,'CONDITION_COLD_SAVED_BRANCH');
  need(branchesPage.conditions?.length===1,'CONDITION_COLD_SAVED_CONDITION');
  const cond=branchesPage.conditions[0];
  const varMatches=cond.field
   ?(cond.field.variable===true&&cond.field.name===wantVar)
   :(cond.field_text===ports[1].label+'.'+wantVar||cond.field_text===wantVar);
  need(varMatches&&cond.relation==='='&&cond.value===wantValue&&cond.aggregation!==1&&!cond.or&&!cond.case_sensitive,'CONDITION_COLD_SAVED_CONDITION');
  return {ports,branch:branchesPage.branches[0].name,condition:{variable:wantVar,relation:cond.relation,value:cond.value},debug_mode:false,settings_applied:false};
 }finally{
  const closed=await closePreparedWizard(channel);
  need(closed.verified&&closed.cleanup_complete&&closed.settings_applied===false,'CONDITION_COLD_CANCEL');
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [initial,final,events,context]=await Promise.all(process.argv.slice(2,6).map(p=>readFile(p,'utf8').then(JSON.parse)));
 console.log(JSON.stringify(checkConditionBranches(initial,final,events,context??{})));
}
