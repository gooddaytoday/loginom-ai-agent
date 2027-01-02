import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export const sameExecNodeRef=(a,b)=>a!=null&&b!=null&&['document_id','workflow_id','node_id'].every(k=>a[k]===b[k]);

export function requireExecNodeBase(graph,ref){
 const matches=graph?.nodes?.filter(n=>sameExecNodeRef(n.ref,ref));
 if(graph?.complete!==true||graph.document_id!==ref.document_id||graph.workflow_ref.workflow_id!==ref.workflow_id
  ||matches.length!==1||matches[0].type!=='transform.calculator'||matches[0].locked!==false)
  throw Error('ExecNode: base_ref must identify one available Calculator in the prepared workflow');
 return matches[0];
}

export function makeExecNodeReadCode(binding,options){
 validatePreparedNodeContext(binding);
 return `async page=>{${readExecNodeGraph.toString()};return readExecNodeGraph(page,${JSON.stringify({binding,...options})},${readPreparedNodeContext.toString()},${readExecNodeNative.toString()});}`;
}

async function readExecNodeGraph(page,task,readContext,readNative){
 const before=await readContext(page,task.binding);
 if(before.verified!==true||before.surface!=='graph'||before.locked)throw Error('ExecNode: prepared, quiet graph required');
 const proof=await page.evaluate(readNative,task);
 const after=await readContext(page,task.binding);
 if(JSON.stringify(before)!==JSON.stringify(after))throw Error('ExecNode: graph owner changed during readback');
 return {...proof,node_context:after};
}

export async function readExecNodeNative({binding,origin,build,deadline,calculator_ids=[]}){
 const bg=globalThis.bg, app=bg?.app;
 const form=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController;
 const diagram=form?.FDiagram, nodes=diagram?.FNodes?.FCollection;
 const need=(ok,message)=>{if(!ok)throw Error('ExecNode: '+message);};
 need(location.origin===origin&&app?.Version===build&&Date.now()<deadline
  &&form instanceof app.ModelForm&&Array.isArray(nodes)&&nodes.length<=200,'owned native graph unavailable');
 const dataFor=n=>n?.GetData?.()??n?.data;
 const node=nodes.find(n=>n.FGuid===binding.node.node_id);
 need(node?.FIconCls==='bg-vendor-icon-execnode'&&dataFor(node),'native execution node required');
 const castTo=async(value,type)=>value!=null&&type!=null?globalThis.cast(await value,type):null;
 const exec=await castTo(await dataFor(node).Component,bg.IBGExecNodeComponent);
 const vendor=await exec?.ReferencedVendor;
 const derived=await castTo(vendor,bg.IBGDerivedModelComponentVendor);
 const component=await derived?.BaseComponent;
 need(component!=null&&await exec.SaveOwnConfiguration===false,'saved base and disabled own configuration required');
 const baseNativeId=await (await component.ParentNode)?.Guid;
 const normalize=value=>typeof value==='string'?value.replace(/^\{(.*)\}$/,'$1').toLowerCase():null;
 const candidates=nodes.filter(n=>n.FIconCls==='bg-vendor-icon-calcdata');
 const matching=[];
 for(const n of candidates){
  const data=dataFor(n);
  if(baseNativeId!=null&&normalize(await data?.Guid)!==normalize(baseNativeId))continue;
  const candidate=await data?.Component;
  if(candidate!=null&&await bg.ObjectEquals(component,candidate)===true)matching.push(n);
 }
 need(matching.length===1,'saved base is not one local Calculator');
 const guid=value=>{
  const normalized=normalize(value);
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(normalized??'')?normalized:null;
 };
 const vendorId=guid(await vendor.Guid)??guid(await vendor.VendorGuid)
  ??guid(await (await form.FModelUnit?.GetReferringVendorItem?.(vendor))?.VendorGuid)
  ??guid(await (await form.FModelUnit?.FindReferringVendor?.(dataFor(matching[0])))?.VendorGuid);
 need(vendorId,'referenced vendor ID could not be verified');
 const ports=node.FPorts.flatMap(group=>group.FCollection).filter(p=>p.FSubType===1);
 const tablePort=direction=>{
  const matches=ports.filter(p=>p.FType===direction);
  const p=matches[0];
  const nativePort=p&&diagram.FmxGraph.view.getState(p.FCell)?.shape?.node;
  const suffix=direction===0?';Input_Data-0':';Output_Data-0';
  need(matches.length===1&&p.parent===node&&p.data&&p.FGuid&&nativePort
   &&diagram.FmxGraph.container.contains(nativePort)&&nativePort.getAttribute('data-tid')?.endsWith(suffix),
   'exact native table port 0 is required');
  return {port:0,port_guid:p.FGuid};
 };
 const calculators=[];
 for(const id of calculator_ids){
  const matches=candidates.filter(n=>n.FGuid===id);
  need(matches.length===1,'Calculator identity changed');
  const rawDescription=await dataFor(matches[0])?.Description;
  const noteComment=matches[0].Comment?.GetNote?.()?.FRawValue;
  const description=typeof rawDescription==='string'&&rawDescription
   ?rawDescription
   :typeof noteComment==='string'
    ?noteComment
    :typeof rawDescription==='string'
     ?rawDescription
     :null;
  need(typeof description==='string','Calculator description unavailable');
  calculators.push({node:{...binding.node,node_id:id},description});
 }
 return {node:binding.node,base_ref:{...binding.node,node_id:matching[0].FGuid},vendor_id:vendorId,
  save_own_configuration:false,input:tablePort(0),output:tablePort(1),calculators};
}
