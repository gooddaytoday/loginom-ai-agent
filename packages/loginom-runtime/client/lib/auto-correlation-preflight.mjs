import {preflightTabularSource} from './sorting-preflight.mjs';
import {resolveAutoCorrelationField} from './auto-correlation-parameters.mjs';
// Loginom 7.4.2 fails natively (Access violation) on an empty series. Refuse
// before the target or Execute is touched; the old output is never a result.
export const AUTO_CORRELATION_EMPTY_INPUT='Во входных данных нет строк';
const need=(v,m)=>{if(!v)throw Error(m);};
export function autoCorrelationExistingSource(request,graph){
 need(graph?.complete===true&&graph.document_id===request.document_id,'Autocorrelation source graph ownership changed');
 const links=graph.links.filter(l=>l.target===request.target.ref.node_id&&l.input===0);
 need(links.length<=1,'Autocorrelation input is ambiguous');
 if(!links.length)return null;
 const nodes=graph.nodes.filter(n=>n.ref.node_id===links[0].source);need(nodes.length===1,'Autocorrelation source owner is ambiguous');
 return {source:nodes[0].ref,output:links[0].output,input:0};
}
export function makeAutoCorrelationRowCountCode(binding,port){
 return `async page=>page.evaluate(${readAutoCorrelationSourceRowCount.toString()},${JSON.stringify({node_id:binding.node.node_id,prefix:binding.workflow_ref.prefix,port_guid:port.port_guid})})`;
}
// Reads the row count of the visible owned upstream Preview, as cached by Loginom. Some native data sources keep no
// readable helper row count (lab-3 A08: only minified fields); their loaded store total must then agree instead.
export function readAutoCorrelationSourceRowCount(b){
 const fail=reason=>({verified:false,reason});
 const model=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController;
 const form=model?.FPreviewManager?.FPreviewForm,node=form?.FCurrentPreviewNode,port=form?.FCurrentPreviewPort;
 if(model?.FPreviewManager?.FPreviewVisible!==true||node?.FGuid!==b.node_id||port?.parent!==node||port.FGuid!==b.port_guid)return fail('row_count_preview_binding');
 const roots=[...document.querySelectorAll('[data-tid='+JSON.stringify(b.prefix+';ModelForm;PreviewWindow;PreviewForm;DataSetForm')+']')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
 const dc=roots.length===1&&globalThis.Ext?.getCmp?.(roots[0].id)?.Controller,dt=dc?.FDataTable,store=dt?.FDataSourceStore,helper=dc?.FDataSource?.$FHelper;
 if(!dc||dc.FModelNode!==node.data||!store||store.loading||store.isLoading?.())return fail('row_count_loading');
 const count=dt.FTotalRowCount,settled=Number.isSafeInteger(helper?.$FRowCount)?helper.$FRowCount:store.getTotalCount?.();
 if(!Number.isSafeInteger(count)||count<0||count!==settled)return fail('row_count_unsettled');
 return {verified:true,row_count:count};
}
// The preview is already open: a cached count that does not settle within its own bound is a refusal (the preview is
// then closed), never a wait for the whole operation budget; cancellation stops the wait.
export const AUTO_CORRELATION_ROW_COUNT_MS=30000;
export async function readAutoCorrelationRowCount({execute,binding,port,deadline,signal,now=Date.now,delay=ms=>new Promise(r=>setTimeout(r,ms))}){
 const end=Math.min(deadline,now()+AUTO_CORRELATION_ROW_COUNT_MS);
 for(;;){
  signal?.throwIfAborted();
  const r=await execute(makeAutoCorrelationRowCountCode(binding,port));
  if(r?.verified===true)return r.row_count;
  need(now()+250<end,'Autocorrelation input row count is unavailable in the upstream preview ('+(r?.reason??'unknown')
   +'); the empty-input guard cannot run. No node was created and the preview was closed; retry with a NEW operation_id.');
  await delay(250);
 }
}
// Reopen or a Done-only Import replacement leaves the source inactive. Keep the
// refusal and the empty-input guard; name the source Execute recovery step.
export function autoCorrelationInactiveSource(){
 const error=Error('auto_correlation preflight requires an active source output. No node was changed. First execute the node feeding input 0 (the Import, if it feeds input 0 directly) via dock_node_apply with its existing ref, inputs:[] and finish:"execute"; wait for success, then repeat the same existing auto_correlation apply with a NEW operation_id.');
 error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;
}
export async function preflightAutoCorrelationSource(options,ctx,config,{preflight=preflightTabularSource}={}){
 const request=options.operation.parameters,field=request.parameters.autocorrelation?.field!==undefined;
 const plain=()=>preflight(options,ctx,config,{required:field,resolve:resolveAutoCorrelationField,label:'auto_correlation'});
 if(request.finish!=='execute')return plain();
 let input=request.inputs.find(i=>i.input===0);
 if(!input&&request.target.kind==='existing')
  input=autoCorrelationExistingSource(request,await options.operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal));
 if(!input)return plain();
 return preflight(options,ctx,config,{required:true,existingSource:true,input,label:'auto_correlation',inactiveSource:request.target.kind==='existing'?autoCorrelationInactiveSource:undefined,
  // Existing input mappings are validated by the input wizard, as before.
  resolve:(p,fields)=>{if(request.target.kind==='new')resolveAutoCorrelationField(p,fields);},
  inspect:async({binding,port})=>{
   const rows=await readAutoCorrelationRowCount({execute:options.execute,binding,port,deadline:ctx.deadline??options.operation.deadline,signal:ctx.signal});
   need(rows>0,AUTO_CORRELATION_EMPTY_INPUT);
  }});
}
