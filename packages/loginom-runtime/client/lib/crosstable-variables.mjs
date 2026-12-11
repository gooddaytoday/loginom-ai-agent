import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';
import {openPreparedOutputPort} from './node-port-open.mjs';
import {readVariableRecords} from './node-output-context.mjs';
import {decodePortCell,variantCapability} from './node-port-output.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {userVariablesParametersSchema} from './node-api.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';

export function createUserVariablesNodeSupport(config){
 const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
 const nodeApplyHandlers=new Map([['variables.user',{revision:'user-variables-v1',modes:['values'],parameter_schema:userVariablesParametersSchema,
  validate:validateUserVariablesParameters,configure:(ctx,p,drivers)=>drivers.configureValues(p,ctx),
  configurationReadback({node,phases,operation_id}){
   const value=phases.find(p=>p.phase==='configure')?.value;if(value?.independent_readback!==true)throw Error('Independent user variable readback required');
   return {kind:'user_variables',mode:'values',scope:'observed_after_verified_finish',values_are:'independent_owned_user_variables',node,
    receipt_ids:[operation_id+':configure',operation_id+':finish'],variables:value.variables,changed:value.changed,...(value.removed?.length?{removed:value.removed}:{}),package_persistence_verified:false};
  }}]]);
 return {nodeApplyHandlers,nodeApplyDriverFactory:options=>{
  const {operation,execute,onRecord,now=Date.now,receiptOptions}=options,request=operation.parameters;let channel,signal;
  const binding={document_id:request.document_id,workflow_ref:request.workflow_ref,node:request.target.ref};
  const enter=ctx=>{signal=ctx.signal;signal?.throwIfAborted();operation.deadline=ctx.deadline;
   channel??=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:512,targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,
    signal:{throwIfAborted:()=>signal?.throwIfAborted()},preparedNodeContext:binding,
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});};
  const quiet=async ctx=>{enter(ctx);const result=await execute(`async page=>(${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)})`);
   if(!result.verified||result.surface!=='graph'||result.locked)throw Error('Owned quiet user variable graph required');return verified({node_context:result});};
  return {
   async verifySource(p,ctx){
    enter(ctx);
    const refuse=error=>{
     if(!operation.transportUncertain)error.nodePhaseRefusal={phase:'source',status:'NOT_APPLIED',effect_possible:false,
      cleanup_complete:true,verification:'builtin_user_source_refused'};
     throw error;
    };
    try{
     const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
     if(graph?.complete!==true||graph.document_id!==request.document_id||JSON.stringify(graph.workflow_ref)!==JSON.stringify(request.workflow_ref)
       ||graph.nodes.filter(n=>n.ref.node_id===binding.node.node_id&&n.type==='variables.user').length!==1)throw Error('Complete owned builtin source graph required');
    }catch(error){refuse(error);}
    try{return await channel.probeUserVariables();}
    catch(error){
     const r=error.receipt;
     if(r?.status==='NOT_APPLIED'&&r.effect_possible===false&&r.cleanup_complete===true)refuse(error);
     throw error;
    }
   },
   mapPorts:async(mappings,ctx)=>{if(mappings.length)throw Error('Builtin user mappings are unsupported');return quiet(ctx);},openWizard:quiet,
   async configureValues(p,ctx){enter(ctx);return channel.configureUserVariables(p.variables??[],request.finish,p.remove);},
   async finish(mode,ctx){return {...await quiet(ctx),mode,execution_id:null,execution_started:false,settings_applied:mode==='done',draft_discarded:mode==='close'};},
   async finishGraph(mode,ctx){if(mode!=='done')throw Error('Builtin snapshot never executes');return {...await quiet(ctx),mode,execution_id:null,execution_started:false,settings_applied:false};},
   async waitExecution(){throw Error('Builtin user variables cannot execute');},
   async readOutput(read,ctx){enter(ctx);if(read.ports.length||JSON.stringify(read.variable_ports)!=='[4]')throw Error('Only user variable output four can be snapshotted');
    const result=await channel.readUserVariables();return verified({effect_possible:true,status:'complete',source:'snapshot',native_source:'VariablesEditValuesWizard',execution_id:null,
     evidence_ref:ctx.receipt_id,ports:[],variable_ports:[result.output]});},
   verifyContinuation:async()=>false,releasePendingPhases:['configure','read'],
   async releasePending(state,{signal}={}){const deadline=now()+NODE_RELEASE_BUDGET_MS;enter({signal,deadline});return releasePendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});},
  };
 }};
}

export function makeUserVariablesSnapshotCode(binding,options){
 validatePreparedNodeContext(binding);
 if(Object.hasOwn(options,'variables')||Object.hasOwn(options,'remove'))throw Error('A snapshot cannot edit variables');
 return `async page=>(${readUserVariablesSnapshot.toString()})(page,${JSON.stringify({binding,...options})},${readPreparedNodeContext.toString()},${openPreparedOutputPort.toString()},${readVariableRecords.toString()},${decodePortCell.toString()},${userVariableValues.toString()},${readWizardVariantCells.toString()},${JSON.stringify(variantCapability)})`;
}

export function validateUserVariablesParameters(parameters,mode,request){
 const need=(ok,message)=>{if(!ok)throw Error('User variables: '+message);};
 const keys=parameters&&typeof parameters==='object'?Object.keys(parameters):[];
 need(keys.length>0&&keys.every(k=>['variables','remove'].includes(k))&&(keys.includes('variables')||keys.includes('remove')),'variables and/or remove required');
 if(parameters.variables===undefined)parameters={...parameters,variables:[]};
 need(Array.isArray(parameters.variables)&&parameters.variables.length<=128,'bounded variables patch required');
 const names=parameters.variables.map(v=>typeof v?.name==='string'?v.name.toLowerCase():undefined);
 need(new Set(names).size===names.length,'duplicate variable name');
 if(parameters.remove!==undefined){
  const r=parameters.remove;
  need(Array.isArray(r)&&r.length>=1&&r.length<=128&&r.every(n=>typeof n==='string'&&/^[_A-Za-z][_A-Za-z0-9]{0,127}$/.test(n)),'remove must list 1-128 exact variable names');
  const removed=r.map(n=>n.toLowerCase());
  need(new Set(removed).size===r.length,'duplicate name in remove');
  need(!removed.some(n=>names.includes(n)),'remove overlaps variables');
 }
 const civil=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.000)?$/.test(value))return false;
  const date=new Date(value.slice(0,19)+'.000Z');
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19)===value.slice(0,19);
 };
 for(const v of parameters.variables)need(v&&Object.keys(v).sort().join(',')==='name,type,value'&&typeof v.name==='string'&&/^[_A-Za-z][_A-Za-z0-9]{0,127}$/.test(v.name)
  &&['integer','boolean','string','real','datetime'].includes(v.type)&&(v.value===null||v.type==='integer'&&Number.isSafeInteger(v.value)||v.type==='boolean'&&typeof v.value==='boolean'
   ||v.type==='string'&&typeof v.value==='string'&&v.value.length<=4096||v.type==='real'&&typeof v.value==='number'&&Number.isFinite(v.value)
   ||v.type==='datetime'&&civil(v.value)),'safe integer, finite real, Boolean, string, civil whole-second datetime (optional .000, no timezone), or explicit NULL required');
 if(request)need(mode==='values'&&request.target.kind==='existing'&&request.target.label===undefined&&request.target.position===undefined
  &&request.inputs.length===0&&!(request.variable_inputs?.length)&&request.mappings.length===0&&['done','close'].includes(request.finish)
  &&request.read.ports.length===0&&!(request.read.variable_ports?.length),'existing root builtin only; Done/Close, no links/mappings or preview. Use dock_node_read for a snapshot');
}

// Native IDs and indices can be compacted by Studio. Array order still matters.
function userVariableValues(rows){
 return JSON.stringify(rows.map(({name,label,type,cell})=>({name:name.toLowerCase(),label,type,cell})));
}

// Read the wizard's draft value with the same native decoder as port previews.
async function readWizardVariantCells(rows,metadata,{session,deadline,stable,settlement},capability){
 const read=eval('('+capability.read+')'),decode=eval('('+capability.decode+')');
 const collect=eval('('+capability.collect+')'),adapt=eval('('+capability.adapt+')');
 const cells=Array(metadata.count);
 let bytes=0;
 for(const [index,row] of metadata.variables.entries()){
  if(row.type!=='variant')continue;
  const {proxy}=rows[index];
  stable();
  if(proxy?.$S!==session||typeof proxy.get_Value!=='function')throw Error('Owned user variable RPC proxy required');
  const name=await proxy.get_Name();
  stable();
  if(typeof name!=='string'||name.toLowerCase()!==row.name.toLowerCase()||await proxy.get_DataType()!==6)
   throw Error('User variable RPC name or type differs');
  stable();
  const value=await proxy.get_Value();
  let reader;
  try{
   stable();
   if(value?.$S!==session||typeof value.get_AsVariant!=='function')throw Error('Owned user variable value proxy required');
   const getter=value.get_AsVariant,editableValue=value.$?.$I===205;
   const baseGetter=()=>bg.rpc?.TIBGValue_Proxy?.prototype?.get_AsVariant;
   const base=editableValue?baseGetter():null;
   const hash=async fn=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(Function.prototype.toString.call(fn))))).map(n=>n.toString(16).padStart(2,'0')).join('');
   const pins=capability.variablePins;
   if(await hash(getter)!==(editableValue?pins.editable_as_variant:pins.as_variant)
    ||editableValue&&(typeof base!=='function'||await hash(base)!==pins.compact_as_variant))
    throw Error('User variable RPC getter implementation changed');
   const check=()=>{stable();if(value.get_AsVariant!==getter||editableValue&&baseGetter()!==base)throw Error('User variable RPC getter changed');};
   reader=await read(value,{deadline,stable:check,variableValue:!editableValue,editableValue},decode,collect,capability.pins);
   const raw=await reader.read(0,0);
   bytes+=raw.frame_size;
   if(bytes>512*1024)throw Error('User variable RPC byte bound');
   cells[index]=adapt(raw,{type:'variant'},{variableValue:true,dateProfile:'loginom-7.4.2-native-oadate',civilTime:raw.civilTime},decode);
  }finally{
   settlement.unsettled=true;
   if(!reader?.unsettled&&value?.$S===session){
    await value.dispose();
    settlement.unsettled=false;
   }
  }
 }
 return cells;
}

export function makeUserVariablesConfigureCode(binding,options){
 validatePreparedNodeContext(binding);validateUserVariablesParameters({variables:options.variables,...(options.remove?{remove:options.remove}:{})});
 return `async page=>{
  const run=${readUserVariablesSnapshot.toString()},readNode=${readPreparedNodeContext.toString()},openPort=${openPreparedOutputPort.toString()},records=${readVariableRecords.toString()},decode=${decodePortCell.toString()};
  const values=${userVariableValues.toString()},readVariants=${readWizardVariantCells.toString()},variant=${JSON.stringify(variantCapability)};
  const task=${JSON.stringify({binding,...options})};
  ${options.variables.flatMap((v,i)=>Object.is(v.value,-0)?['task.variables['+i+'].value=-0;']:[]).join('')}
  const configured=await run(page,task,readNode,openPort,records,decode,values,readVariants,variant);
  if(configured.status!=='SUCCEEDED')return configured;
  const observed=await run(page,{...task,variables:[],remove:[],finish:'close',operation_id:task.operation_id+':readback'},readNode,openPort,records,decode,values,readVariants,variant);
  const expected=task.finish==='close'?configured.before_variables:configured.variables;
  if(observed.status!=='SUCCEEDED')return {...observed,status:'AMBIGUOUS',effect_possible:true,error:'Independent user readback after finish failed: '+observed.error};
  if(values(observed.variables)!==values(expected))return {...observed,status:'AMBIGUOUS',verified:false,error:'Independent user variable readback differs after finish'};
  return {...configured,node_context:observed.node_context,variables:observed.variables,independent_readback:true};
 }`;
}

// A builtin snapshot opens only its user port and cancels the untouched wizard.
// Package modification reads use the same native API as package persistence.
export async function readUserVariablesSnapshot(page,task,readNode,openPort,readRecords,decode,
 values=userVariableValues,readVariants=readWizardVariantCells,variant=variantCapability){
 const b=task.binding,root=b.workflow_ref.prefix+';WizrdMCF',writing=Array.isArray(task.variables);let effect=false,opened=false,inventory,portGuid,baseline;const changed=[];
 const remaining=()=>{const n=task.deadline-Date.now();if(n<=0)throw Error('User variables snapshot deadline');return n;};
 const at=t=>page.locator('[data-tid='+JSON.stringify(t)+']:visible');
 const inspectOnce=(mode,extra={})=>page.evaluate(async({task,mode,extra,recordsCode,decoderCode,readVariantsCode,variant})=>{
  const b=task.binding,p=globalThis.__loginomDockPreparationV1,a=bg.app,card=a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),m=card.Controller.FController;
  const exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')],visible=e=>e.checkVisibility({checkVisibilityCSS:true});
  const rs=[...(p?.receipts?.values()??[])].filter(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode),r=rs[0];
  if(location.origin!==task.origin||a.Version!==task.build||p?.document!==document||p.id!==b.document_id||!rs.length
   ||rs.some(v=>v.tab!==r.tab||v.packageNode!==r.packageNode||v.nodeTargetWorkflowNode!==r.nodeTargetWorkflowNode)
   ||!(r.nodeTargetWorkflowNode.ParentNode instanceof a.ModelUnitItemTreeNode))throw Error('Root user snapshot owner changed');
  const tabs=exact(b.workflow_ref.tab_tid);if(tabs.length!==1||tabs[0]!==r.tab||!tabs[0].classList.contains('x-tab-active'))throw Error('User snapshot tab changed');
  if(mode==='dirty'){
   if(!(m instanceof a.ModelForm)||card.Controller.Node.data.node!==r.nodeTargetWorkflowNode||r.packageNode.HasRunningNodes()!==false)throw Error('Quiet user snapshot graph required');
   const ns=m.FDiagram.FNodes.FCollection.filter(n=>n.FGuid===b.node.node_id);
   if(ns.length!==1||ns[0].FIconCls!=='bg-vendor-icon-modelvariables')throw Error('Builtin user source required');
   const connection=a.Application.FInstance.FMainForm.FMapTree.FServerConnection,session=connection.Session,pack=r.packageNode.Package;
   const modified=await session.IsPackageModified(pack);
   if(a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab()!==card||card.Controller.FController!==m
    ||connection.Session!==session||r.packageNode.Package!==pack||typeof modified!=='boolean')throw Error('User snapshot package changed during modification read');
   return modified;
  }
  const recs=[...(p.outputPortOpenReceipts?.values()??[])].filter(o=>o.phase==='verified'&&o.operation_id===task.operation_id+':port'
   &&o.kind==='variables'&&o.node_id===b.node.node_id&&o.workflow===r.nodeTargetWorkflowNode&&o.wizard===m&&o.enginePort===m.FModelSocket);
  const o=recs[0],tree=card.Controller.Node.data.node,roots=exact(b.workflow_ref.prefix+';WizrdMCF'),gridTid=b.workflow_ref.prefix+';WizrdMCF;VariablesEditValuesWizard;grdTargetColumns',es=exact(gridTid),grid=es.length===1&&Ext.getCmp(es[0].id);
  if(recs.length!==1||!(tree instanceof a.WizardTreeNode)||tree.ParentNode!==o.portTree||o.portTree.ParentNode.ParentNode!==o.nodeTree
   ||o.nodeTree.FModelNode!==o.nodeData||o.portTree.FModelNodePort!==o.portData||o.portGuid!==o.port.FGuid||o.port.parent!==o.node
   ||roots.length!==1||m.FView?.el.dom!==roots[0]||!visible(roots[0])||!grid||grid.el.dom!==es[0]||!roots[0].contains(es[0]))throw Error('Owned user value wizard required');
  if(mode==='cancel_untouched'){
   const buttons=exact(b.workflow_ref.prefix+';WizrdMCF;btnClose').filter(visible),button=buttons[0],cmp=button&&Ext.getCmp(button.id);
   if(buttons.length!==1||!roots[0].contains(button)||cmp?.el?.dom!==button||cmp.disabled
    ||[...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg')].some(visible))
    throw Error('Owned quiet user wizard Cancel required');
   return true;
  }
  if(mode==='inventory'){
   const store=grid.getStore(),records=eval('('+recordsCode+')'),decode=eval('('+decoderCode+')'),allowGaps=task.remove?.length>0;
   const items=store.getData().items;
   // The serialized collector resolves Studio's global rpc in this scope.
   const settlement={unsettled:false};
   try{
    let variantCells;
    if(items.some(row=>row.data?.DataType===6)){
     const metadata=records(store,'values',decode,allowGaps,{metadataOnly:true});
     const mapTree=a.Application.FInstance.FMainForm.FMapTree,connection=mapTree.FServerConnection;
     // Session is the server session proxy. Its $S owns the wizard's RPC proxies.
     const sessionProxy=connection.Session,session=sessionProxy?.$S;
     if(!session)throw Error('User variable RPC session required');
     const original=items.map(row=>({row,data:row.data,proxy:row.data.$self,name:row.data.Name,type:row.data.DataType,isNull:row.data.ValueIsNull}));
     const stable=()=>{
      const active=a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),current=store.getData().items;
      if(Date.now()>=task.deadline||active!==card||card.Controller.FController!==m||card.Controller.Node.data.node!==tree||m.FModelSocket!==o.enginePort
       ||globalThis.__loginomDockPreparationV1!==p||p.document!==document||p.outputPortOpenReceipts?.get(o.operation_id)!==o
       ||o.phase!=='verified'||o.port.FGuid!==o.portGuid
       ||a.Application.FInstance.FMainForm.FMapTree!==mapTree||mapTree.FServerConnection!==connection
       ||connection.Session!==sessionProxy||sessionProxy.$S!==session
       ||!visible(roots[0])||grid.el.dom!==es[0]||!roots[0].contains(es[0])||grid.getStore()!==store||store.isLoading()!==false
       ||current.length!==original.length||original.some(({row,data,proxy,name,type,isNull},i)=>current[i]!==row||row.data!==data
        ||data.$self!==proxy||data.Name!==name||data.DataType!==type||data.ValueIsNull!==isNull))throw Error('User variable wizard changed during RPC read');
     };
     variantCells=await eval('('+readVariantsCode+')')(original,metadata,{session,deadline:task.deadline,stable,settlement},variant);
     stable();
    }
    return {port_guid:o.portGuid,...records(store,'values',decode,allowGaps,{variantCells})};
   }catch(error){
    if(extra.initial&&!settlement.unsettled)return {read_error:String(error.message).slice(0,500)};
    throw error;
   }
  }
  const point=e=>{const box=e.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2,hit=document.elementFromPoint(x,y);if(!visible(e)||x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))throw Error('User variable control covered: '+JSON.stringify({target:e.getAttribute('data-tid'),x,y,width:box.width,height:box.height,covering:hit?.closest('[data-tid]')?.getAttribute('data-tid')}));return {x,y};};
  const matchingRows=name=>grid.getStore().getData().items.filter(v=>v.data.Name?.toLowerCase()===name.toLowerCase());
  const boundRow=name=>{
   const matches=matchingRows(name),view=grid.getView();
   if(matches.length!==1)throw Error('Exact user variable row required');
   const el=view.getNode(matches[0]);if(!el||view.getRecord(el)!==matches[0])throw Error('Bound variable row required');return el;
  };
  if(mode==='row')return point(boundRow(extra.name));
  if(mode==='button'){
   const es=exact(b.workflow_ref.prefix+';WizrdMCF;VariablesEditValuesWizard;'+extra.name).filter(visible),c=es.length===1&&Ext.getCmp(es[0].id);
   if(es.length!==1||!roots[0].contains(es[0])||c?.el.dom!==es[0]||c.disabled)throw Error('Owned user variable button required');return point(es[0]);
  }
  if(mode==='delete'){
   const rowEl=boundRow(extra.name);
   const base=b.workflow_ref.prefix+';WizrdMCF;VariablesEditValuesWizard;',short=e=>(e.getAttribute('data-tid')||'').replace(base,'');
   const cells=[...rowEl.querySelectorAll('[data-tid]')],imgs=cells.filter(e=>/colTargetDelete/.test(e.getAttribute('data-tid'))).flatMap(c=>[...c.querySelectorAll('img')]).filter(e=>visible(e)&&!e.classList.contains('x-item-disabled'));
   if(imgs.length===1)return point(imgs[0]);
   const bars=['btnDeleteMappingColumn','btnRemoveMappingColumn'].flatMap(n=>exact(base+n).filter(visible)).filter(e=>Ext.getCmp(e.id)?.disabled===false);
   if(bars.length===1)return point(bars[0]);
   throw Error('Native user variable delete control unresolved; row='+cells.map(short).join('|').slice(0,160)+'; buttons='+[...roots[0].querySelectorAll('[data-tid]')].map(short).filter(t=>/^btn|Delete|Remove/.test(t)).join('|').slice(0,200));
  }
  if(mode==='confirm'){
   const gone=matchingRows(extra.name).length===0,ds=[...document.querySelectorAll('[role="dialog"],.x-message-box')].filter(visible),yes=exact('msgbox;tlb;yes').filter(visible);
   if(ds.length>1)throw Error('Several dialogs after user variable delete');
   return {gone,present:ds.length===1,text:ds.length?ds[0].innerText.replace(/\s+/g,' ').trim().slice(0,200):'',yes:ds.length===1&&yes.length===1&&ds[0].contains(yes[0])};
  }
  const ds=exact('EditVariableForm').filter(visible),dialogs=[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog')].filter(visible);
  const cmp=t=>{const es=exact('EditVariableForm;'+t);return es.length===1&&Ext.getCmp(es[0].id)?.el.dom===es[0]?Ext.getCmp(es[0].id):null;};
  if(ds.length!==1||dialogs.length!==1||dialogs[0]!==ds[0]||Ext.getCmp(ds[0].id)?.$className!=='bg.wizards.variables.view.EditVariableForm'
   ||extra.variable!==undefined&&cmp('edtName')?.getValue()?.toLowerCase()!==extra.variable.toLowerCase()||extra.type!==undefined&&cmp('cbxDataType')?.getValue()!==extra.type)throw Error('Owned user variable editor required');
  if(mode==='dialog')return true;
  if(mode==='type'){
   const combo=cmp('cbxDataType'),picker=combo?.picker,matches=combo?.getStore().getData().items.filter(v=>v.data.Value===extra.value&&v.data.DisplayText===({1:'Логический',2:'Дата/Время',3:'Вещественный',4:'Целый',5:'Строковый'})[extra.value]);
   if(matches?.length!==1||!picker?.el.dom||!visible(picker.el.dom))throw Error('Owned user variable type picker required');const el=picker.getNode(matches[0]);if(!el||picker.getRecord(el)!==matches[0])throw Error('Bound variable type required');return point(el);
  }
  if(mode==='null'){const c=cmp('cbxNullValue');if(typeof c?.getValue()!=='boolean')throw Error('Native NULL checkbox required');return c.getValue();}
  if(mode==='boolean'){
   const key='pgcValue;radiogroup;radiofield'+(extra.value?'-1':''),c=cmp(key),es=exact('EditVariableForm;'+key+';DisplayEl');
   if(c?.$className!=='Ext.form.field.Radio'||c.el.dom.textContent!==String(extra.value)||es.length!==1)throw Error('Owned Boolean radio required');return point(es[0]);
  }
  throw Error('Unknown user snapshot inspection');
 },{task,mode,extra,recordsCode:readRecords.toString(),decoderCode:decode.toString(),readVariantsCode:readVariants.toString(),variant});
 const inspect=async(mode,extra={})=>{for(;;){try{return await inspectOnce(mode,extra);}catch(error){if(!String(error.message).includes('User variable control covered'))throw error;await page.waitForTimeout(Math.min(80,remaining()));}}};
 const finishWizard=async done=>{
  await at(root+(done?';btnDone':';btnClose')).click({timeout:remaining()});
  await page.waitForFunction(t=>!document.querySelector('[data-tid='+JSON.stringify(t)+']')?.checkVisibility({checkVisibilityCSS:true})
   ||[...document.querySelectorAll('[role="dialog"],.x-message-box')].some(e=>e.checkVisibility({checkVisibilityCSS:true})),root,{timeout:remaining()});
  if(!done&&await at(root).count()){
   const yes=await page.evaluate(()=>{const visible=e=>e.checkVisibility({checkVisibilityCSS:true}),ds=[...document.querySelectorAll('[role="dialog"],.x-message-box')].filter(visible),es=[...document.querySelectorAll('[data-tid="msgbox;tlb;yes"]')].filter(visible);
    if(ds.length!==1||ds[0].innerText.replace(/\s+/g,' ').trim()!=='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'||es.length!==1||!ds[0].contains(es[0]))throw Error('Owned untouched wizard cancellation confirmation required');return true;});
   if(yes)await at('msgbox;tlb;yes').click({timeout:remaining()});
  }
  await page.waitForFunction(t=>{const a=bg.app,m=a.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;return m instanceof a.ModelForm
   &&!document.querySelector('[data-tid='+JSON.stringify(t)+']')?.checkVisibility({checkVisibilityCSS:true})
   &&![...document.querySelectorAll('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg')].some(e=>e.checkVisibility({checkVisibilityCSS:true}));},root,{timeout:remaining()});
  opened=false;let after=await readNode(page,b);
  while(after.surface_pending||after.verified&&after.surface==='graph'&&after.locked){await page.waitForTimeout(Math.min(80,remaining()));after=await readNode(page,b);}
  if(!after.verified||after.surface!=='graph')throw Error('User snapshot graph return unconfirmed: '+JSON.stringify(after));
  return after;
 };
 try{
  let before=await readNode(page,b);
  while(before.surface_pending||before.verified&&before.surface==='graph'&&before.locked){await page.waitForTimeout(Math.min(80,remaining()));before=await readNode(page,b);}
  if(!before.verified||before.surface!=='graph'||before.locked)throw Error('User snapshot graph unavailable: '+JSON.stringify(before));
  const dirty=await inspect('dirty');
  if(task.probe_only)return {status:'SUCCEEDED',verified:true,effect_possible:false,cleanup_complete:true,node_context:before,package_modified:dirty};
  const result=await openPort(page,{...task,direction:'output',kind:'variables',port:4,operation_id:task.operation_id+':port'},readNode);
  effect=result.effect_possible===true;opened=result.status==='SUCCEEDED';if(!opened)throw Error(result.error??'User snapshot opening unconfirmed');
  await page.waitForFunction(t=>{const e=document.querySelector('[data-tid='+JSON.stringify(t)+']'),g=e&&Ext.getCmp(e.id);return typeof g?.getStore==='function'&&g.getStore().isLoading()===false;},root+';VariablesEditValuesWizard;grdTargetColumns',{timeout:remaining()});
  inventory=await inspect('inventory',{initial:true});
  if(Object.hasOwn(inventory,'read_error')){
   const error=inventory.read_error;
   try{
    await inspect('cancel_untouched');
    const after=await finishWizard(false);
    if(after.locked!==false||!['document_id','workflow_id','node_id'].every(k=>after[k]===b.node[k])
     ||await inspect('dirty')!==dirty)throw Error('Original graph or package modification state changed');
    return {status:'FAILED',verified:false,effect_possible:effect,cleanup_complete:true,node_context:after,
     settings_applied:false,draft_discarded:true,error};
   }catch(cause){throw Error(error+'; user wizard cleanup unconfirmed: '+String(cause.message).slice(0,240));}
  }
  portGuid=inventory.port_guid;
  baseline=inventory.variables;
  const removals=task.remove??[],removed=[];
  if(writing){
   const find=(rows,name)=>rows.find(x=>x.name.toLowerCase()===name.toLowerCase());
   for(const n of removals)if(!find(baseline,n))throw Error('User variable to remove not found; no edits applied: '+n);
   if(removals.some(n=>find(task.variables,n)))throw Error('remove overlaps variables; no edits applied');
   for(const v of task.variables){const old=find(baseline,v.name);if(old&&old.type!==v.type)throw Error('Existing user variable type differs; no edits applied');}
   for(const n of removals){
    const row=await inspect('row',{name:n});await page.mouse.click(row.x,row.y);
    const control=await inspect('delete',{name:n});await page.mouse.click(control.x,control.y);
    for(let confirmed=false;;){
     const state=await inspect('confirm',{name:n});
     if(state.gone&&!state.present)break;
     if(state.present&&!confirmed){
      if(!state.yes||!/удал/i.test(state.text))throw Error('Unexpected user variable delete dialog: '+state.text);
      await at('msgbox;tlb;yes').click({timeout:remaining()});confirmed=true;continue;
     }
     await page.waitForTimeout(Math.min(100,remaining()));
    }
    await page.waitForFunction(t=>{const e=document.querySelector('[data-tid='+JSON.stringify(t)+']'),grid=e&&Ext.getCmp(e.id);return typeof grid?.getStore==='function'&&grid.getStore().isLoading()===false;},root+';VariablesEditValuesWizard;grdTargetColumns',{timeout:remaining()});
    inventory=await inspect('inventory');if(find(inventory.variables,n))throw Error('User variable delete readback differs');removed.push(n);
   }
   const equal=(v,a)=>a&&a.type===v.type&&a.cell.is_null===(v.value===null)&&(v.value===null?a.cell.value===null:
    Object.is(a.cell.value,v.type==='integer'?String(v.value):v.type==='datetime'?v.value.slice(0,19)+'.000':v.value));
   for(const v of task.variables){
    const old=find(inventory.variables,v.name),type={integer:4,boolean:1,string:5,real:3,datetime:2}[v.type];if(equal(v,old))continue;
    if(old){const point=await inspect('row',{name:v.name});await page.mouse.click(point.x,point.y);}
    const button=await inspect('button',{name:old?'btnEditMappingColumn':'btnAddMappingColumn'});await page.mouse.click(button.x,button.y);
    await at('EditVariableForm').waitFor({state:'visible',timeout:remaining()});await inspect('dialog',old?{variable:v.name,type}:{});
    if(!old){await at('EditVariableForm;cbxDataType;trg_picker').click({timeout:remaining()});const point=await inspect('type',{value:type});await page.mouse.click(point.x,point.y);}
    const fill=async(key,value)=>{await inspect('dialog',old?{variable:v.name,type}:{type});const input=at('EditVariableForm;'+key).locator('input:visible');if(await input.count()!==1)throw Error('Unique user variable field required');await input.fill(value,{timeout:remaining()});await input.press('Tab',{timeout:remaining()});};
    if(!old){await fill('edtName',v.name);await fill('edtDisplayName',v.name);}
    const isNull=v.value===null;if(await inspect('null',{variable:v.name,type})!==isNull)await at('EditVariableForm;cbxNullValue;DisplayEl').click({timeout:remaining()});
    if(await inspect('null',{variable:v.name,type})!==isNull)throw Error('User NULL checkbox readback differs');
    if(!isNull){
     if(type===1){const point=await inspect('boolean',{variable:v.name,type,value:v.value});await page.mouse.click(point.x,point.y);}
     else {
      // The observed native number field uses '.', and the date editor drops milliseconds.
      // Expand scientific notation without changing the binary64 round-trip decimal.
      const text=Object.is(v.value,-0)?'-0':String(v.value),parts=text.toLowerCase().split('e');
      const number=type!==3||parts.length===1?text:(()=>{const sign=parts[0].startsWith('-')?'-':'',digits=parts[0].replace('-','').replace('.',''),point=parts[0].replace('-','').split('.')[0].length+Number(parts[1]);return sign+(point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point));})();
      await fill(type===4?'pgcValue;Int64Field':type===3?'pgcValue;num':type===2?'pgcValue;datetimefield':'pgcValue;txt',type===2?v.value.slice(0,19):type===3?number:text);
     }
    }
    await inspect('dialog',{variable:v.name,type});await at('EditVariableForm;btnApply').click({timeout:remaining()});await page.locator('[data-tid="EditVariableForm"]').waitFor({state:'hidden',timeout:remaining()});
    await page.waitForFunction(t=>{const e=document.querySelector('[data-tid='+JSON.stringify(t)+']'),grid=e&&Ext.getCmp(e.id);return typeof grid?.getStore==='function'&&grid.getStore().isLoading()===false;},root+';VariablesEditValuesWizard;grdTargetColumns',{timeout:remaining()});
    const position=inventory.variables.indexOf(old);
    inventory=await inspect('inventory');const now=find(inventory.variables,v.name);
    if(!equal(v,now)||old&&(old.label!==now.label||position!==inventory.variables.indexOf(now)))throw Error('User variable exact value/label/order readback differs');
    changed.push(v.name);
   }
   const kept=baseline.filter(v=>!find(task.variables,v.name)&&!removals.some(n=>v.name.toLowerCase()===n.toLowerCase()));
   const untouched=inventory.variables.filter(v=>!find(task.variables,v.name));
   if(values(untouched)!==values(kept))throw Error('Unrequested user variable value, type, metadata or order changed');
  }
  const done=writing&&task.finish==='done',after=await finishWizard(done);
  if(writing)return {status:'SUCCEEDED',verified:true,effect_possible:effect,cleanup_complete:true,node_context:after,variables:inventory.variables,before_variables:baseline,changed,removed,settings_applied:done,draft_discarded:!done};
  if(await inspect('dirty')!==dirty)return {status:'NOT_APPLIED',verified:false,effect_possible:true,cleanup_complete:true,node_context:after,error:'USER_SNAPSHOT_CHANGED_MODIFIED_STATE: untouched VariablesEditValuesWizard changed package modification state'};
  return {status:'SUCCEEDED',verified:true,effect_possible:effect,cleanup_complete:true,node_context:after,output:{...inventory,port:4,kind:'variables',port_guid:portGuid,
   read_id:task.operation_id,execution_id:null,source:'snapshot',native_source:'VariablesEditValuesWizard',fresh:true,package_modified:dirty}};
 }catch(error){return {status:effect?'AMBIGUOUS':'NOT_APPLIED',verified:false,effect_possible:effect,cleanup_complete:!effect&&!opened,error:String(error.message).slice(0,500)};}
}

export function makeCrossTableVariablesCode(binding,options){
 validatePreparedNodeContext(binding);
 return `async page=>(${configureLocalVariables.toString()})(page,${JSON.stringify({binding,...options})},${readPreparedNodeContext.toString()},${openPreparedOutputPort.toString()})`;
}

export function makeCrossTableBindingsCode(binding,options){
 validatePreparedNodeContext(binding);
 return `async page=>(${bindLocalVariables.toString()})(page,${JSON.stringify({binding,...options})},${readPreparedNodeContext.toString()})`;
}
export async function bindLocalVariables(page,task,readNode){
 let effect=false;
 const remaining=()=>{const n=task.deadline-Date.now();if(n<=0)throw Error('CrossTable bindings deadline');return n;};
 const keys={limit:'pedSlidingUniqueValuesLimit',unique_names:'pedUniqueValueNames',separator:'pedDisplayNameSeparator'},proof=[];
 const inspect=(mode,extra)=>page.evaluate(({task,mode,extra})=>{
  const b=task.binding,p=globalThis.__loginomDockPreparationV1,a=globalThis.bg?.app,card=a?.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),m=card?.Controller?.FController,t=card?.Controller?.Node?.data?.node;
  const local=p?.crossTableLocalVariables?.get(b.node.node_id),roots=[...document.querySelectorAll('[data-tid='+JSON.stringify(b.workflow_ref.prefix+';WizrdMCF;CrossTabWizard')+']')];
  if(location.origin!==task.origin||a?.Version!==task.build||p?.document!==document||p.id!==b.document_id||!local||local.document_id!==b.document_id
   ||!(t instanceof a.WizardTreeNode)||!(t.ParentNode instanceof a.ModelNodeTreeNode)||t.ParentNode.FGuid!==b.node.node_id||t.ParentNode.ParentNode!==local.workflow
   ||m.FModelNode!==local.nodeData||roots.length!==1||!roots[0].checkVisibility({checkVisibilityCSS:true}))throw Error('Owned local variable binding wizard required');
  const matches=local.values.filter(v=>v.name===extra.name&&!v.is_null);if(matches.length!==1)throw Error('Local binding value required');const v=matches[0];
  const es=[...document.querySelectorAll('[data-tid='+JSON.stringify(extra.tid+';VariableControl')+']')],combo=es.length===1&&Ext.getCmp(es[0].id);
  if(!combo||combo.el.dom!==es[0]||!roots[0].contains(es[0]))throw Error('Owned variable combo required');
  const button=roots[0].querySelector('[data-tid='+JSON.stringify(extra.tid+';SwitchButton')+']'),nativeButton=button&&Ext.getCmp(button.id);
  if(nativeButton?.el.dom!==button)throw Error('Owned binding mode required');
  if(mode==='mode')return {pressed:nativeButton.pressed===true};
  const records=combo.getStore().getData().items,caption=v.label+' ( '+String(v.value)+' )',rs=records.filter(r=>r.data.field2===caption);
  if(rs.length!==1)throw Error('Exact local binding caption required');
  if(mode==='read'){
   if(nativeButton.pressed!==true||combo.getValue()!==rs[0].data.field1)throw Error('Selected local variable identity differs');
   return {property:extra.property,name:v.name,id:v.id,type:v.type,value:v.value,selected_proxy_equal:true};
  }
  const picker=combo.picker,item=picker?.getNode(rs[0]);
  if(!picker?.el.dom.checkVisibility({checkVisibilityCSS:true})||!item||picker.getRecord(item)!==rs[0])throw Error('Owned local binding picker required');
  const box=item.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2,hit=document.elementFromPoint(x,y);
  if(!(hit===item||item.contains(hit)))throw Error('Local binding rendered hit required');return {x,y};
 },{task,mode,extra});
 try{
  const before=await readNode(page,task.binding);if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port)throw Error('Owned CrossTable node wizard required');
  for(const [property,ref] of Object.entries(task.bindings)){
   const tid=task.binding.workflow_ref.prefix+';WizrdMCF;CrossTabWizard;'+keys[property],extra={property,name:ref.variable,tid};
   const mode=await inspect('mode',extra);effect=true;
   if(!mode.pressed)await page.locator('[data-tid='+JSON.stringify(tid+';SwitchButton')+']:visible').click({timeout:remaining()});
   await inspect('mode',extra);await page.locator('[data-tid='+JSON.stringify(tid+';VariableControl;trg_picker')+']:visible').click({timeout:remaining()});
   const point=await inspect('picker',extra);await page.mouse.click(point.x,point.y);proof.push(await inspect('read',extra));
  }
  const after=await readNode(page,task.binding);if(JSON.stringify(after)!==JSON.stringify(before))throw Error('Binding owner changed');
  return {status:'SUCCEEDED',verified:true,effect_possible:effect,cleanup_complete:true,bindings:proof,node_context:after};
 }catch(error){return {status:effect?'AMBIGUOUS':'NOT_APPLIED',verified:false,effect_possible:effect,cleanup_complete:!effect,error:String(error.message).slice(0,500)};}
}

// This internal operation owns one control-variable wizard and its nested
// editor. Cached proxies are compared only by identity, never dereferenced.
export async function configureLocalVariables(page,task,readNode,openPort){
 let effect=false,phase='graph';
 const remaining=()=>{const n=task.deadline-Date.now();if(n<=0)throw Error('CrossTable variables deadline');return n;};
 const at=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']:visible');
 const b=task.binding,prefix=b.workflow_ref.prefix,root=prefix+';WizrdMCF',gridTid=root+';TuneVariablesMappingWizard;grdTargetColumns';
 const inspect=async(mode,extra={})=>page.evaluate(({task,mode,extra})=>{
  const b=task.binding,p=globalThis.__loginomDockPreparationV1,a=globalThis.bg?.app,card=a?.Application.FInstance.FMainForm.Items.Workspace.getActiveTab(),m=card?.Controller?.FController;
  const fail=s=>{throw Error('CrossTable variables: '+s);},visible=e=>e.checkVisibility({checkVisibilityCSS:true}),exact=t=>[...document.querySelectorAll('[data-tid='+JSON.stringify(t)+']')];
  const cmp=t=>{const es=exact(t);return es.length===1&&Ext.getCmp(es[0].id)?.el.dom===es[0]?Ext.getCmp(es[0].id):null;};
  const rs=[...(p?.receipts?.values()??[])].filter(r=>r.phase==='verified'&&r.workflowId===b.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode);
  if(location.origin!==task.origin||a?.Version!==task.build||p?.document!==document||p.id!==b.document_id||!rs.length
   ||rs.some(r=>r.tab!==rs[0].tab||r.packageNode!==rs[0].packageNode||r.nodeTargetWorkflowNode!==rs[0].nodeTargetWorkflowNode))fail('document/workflow');
  const wf=rs[0].nodeTargetWorkflowNode,root=b.workflow_ref.prefix+';WizrdMCF',gridTid=root+';TuneVariablesMappingWizard;grdTargetColumns';
  const point=e=>{const box=e.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2,hit=document.elementFromPoint(x,y);if(!visible(e)||box.width<=0||box.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||!(hit===e||e.contains(hit)))fail('rendered hit');return {x,y};};
  if(['graph','menu','graph_finished','leave_hover'].includes(mode)){
   if(!(m instanceof a.ModelForm)||card.Controller.Node.data.node!==wf||m.FDiagram?.FmxGraph?.container!==exact(b.workflow_ref.prefix+';ModelForm;cmpDiagram')[0])fail('graph');
   const ns=m.FDiagram.FNodes.FCollection.filter(n=>n.FGuid===b.node.node_id);if(ns.length!==1||ns[0].FLocked||ns[0].FIconCls!=='bg-vendor-icon-crosstab')fail('node');
   const n=ns[0],dom=m.FDiagram.FmxGraph.view.getState(n.FCell)?.shape?.node;
   if(!dom||!m.FDiagram.FmxGraph.container.contains(dom))fail('node drawing');
   if(mode==='graph_finished')return {graph:true};
   if(mode==='leave_hover'){const label=n.FLabel,ls=exact(dom.getAttribute('data-tid')+';Label;Label').filter(e=>m.FDiagram.FmxGraph.container.contains(e));
    if(label?.parent!==n||label.FCell?.parent!==n.FCell||ls.length!==1||m.FDiagram.FmxGraph.view.getState(label.FCell)?.text?.node!==ls[0])fail('owned hover dismissal label');return point(ls[0]);
   }
   if(mode==='menu'){
    const menu=m.FNodeContextMenu,roots=exact('mn').filter(visible),selected=m.FDiagram.FmxGraph.getSelectionCells();
    if(roots.length!==1||menu?.el.dom!==roots[0]||Ext.getCmp(roots[0].id)!==menu||selected.length!==1||selected[0]!==n.FCell&&selected[0]!==n.FLabel.FCell)fail('node menu '+JSON.stringify({roots:roots.length,native:menu?.el.dom===roots[0],component:roots.length===1&&Ext.getCmp(roots[0].id)===menu,selected:selected.length,selectedOwn:selected[0]===n.FCell}));
    const es=exact('mn;mniShowControlVariablesPort').filter(visible);
    if(es.length!==1||!roots[0].contains(es[0])||es[0].textContent!=='Показать порт управляющих переменных'||es[0].closest('.x-item-disabled,.x-menu-item-disabled'))fail('show command');
    return point(es[0]);
   }
   const ports=[...dom.querySelectorAll('[data-tid]')].filter(e=>e.getAttribute('data-tid')===dom.getAttribute('data-tid')+';Input_ControlVar');
   if(ports.length>1)fail('ambiguous control drawing');
   // Port drawings can be siblings of the body; search only this graph.
   const drawn=exact(dom.getAttribute('data-tid')+';Input_ControlVar').filter(e=>m.FDiagram.FmxGraph.container.contains(e)&&visible(e));
   if(drawn.length>1)fail('duplicate control drawing');
   if(drawn.length===1)return {visible:true};
   // A selected node's hover toolbar can cover its center. Sample only the
   // cached native body, rejecting every toolbar, label and neighbouring cell.
   const graph=m.FDiagram.FmxGraph,box=dom.getBoundingClientRect(),canvas=graph.container.getBoundingClientRect();let diagnostic;
   for(const dx of [.5,.1,.9,.25,.75])for(const dy of [.5,.1,.9,.25,.75]){
    const x=box.x+box.width*dx,y=box.y+box.height*dy,hit=document.elementFromPoint(x,y);
    const cell=graph.getCellAt(x-canvas.x,y-canvas.y),inside=!!hit&&(hit===dom||dom.contains(hit)),nativeBody=cell===n.FCell;
    diagnostic??={visible:visible(dom),inside,nativeBody,nativeLabel:cell===n.FLabel?.FCell,
     nestedControl:inside&&hit.closest('[data-tid]')!==dom,width:box.width,height:box.height};
    if(visible(dom)&&x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&inside
     &&hit.closest('[data-tid]')===dom&&nativeBody)return {visible:false,point:{x,y}};
   }
   fail('node body native hit '+JSON.stringify(diagnostic));
  }
  const receipts=[...(p.inputPortOpenReceipts?.values()??[])].filter(r=>r.phase==='verified'&&r.operation_id===task.operation_id+':port'&&r.node_id===b.node.node_id&&r.workflow===wf&&r.wizard===m&&r.enginePort===m.FModelSocket);
  if(receipts.length!==1||card.Controller.Node.data.node.ParentNode!==receipts[0].portTree||m.FView?.el.dom!==exact(root)[0])fail('control wizard');
  const rec=receipts[0],grid=cmp(gridTid),store=grid?.getStore?.(),records=store?.getData?.()?.items;
  if(!grid||store?.isLoading?.()||!Array.isArray(records)||records.length>128||store.getCount()!==records.length)fail('control inventory');
  const describe=r=>{const d=r.data;if(!r.isModel||!Number.isSafeInteger(d.ID)||!Number.isSafeInteger(d.Index)||typeof d.Name!=='string'||!/^[_A-Za-z][_A-Za-z0-9]{0,127}$/.test(d.Name)||typeof d.DisplayName!=='string'||![1,4,5].includes(d.DataType)||d.OriginType!==1||d.ConnectedRecord!=null)fail('local variable record');return {id:d.ID,name:d.Name,label:d.DisplayName,type:d.DataType,value:d.DisplayValue,is_null:d.ValueIsNull};};
  if(mode==='inventory'||mode==='retain'){
   const values=records.map(describe);if(new Set(values.map(v=>v.name)).size!==values.length||new Set(values.map(v=>v.id)).size!==values.length)fail('duplicate variable');
   if(mode==='retain'){
    p.crossTableLocalVariables??=new Map();p.crossTableLocalVariables.set(b.node.node_id,{document_id:b.document_id,workflow:wf,nodeData:rec.nodeData,port:rec.port,portData:rec.portData,values});
   }
   return values;
  }
  if(mode==='row'){
   const matches=records.filter(r=>r.data.ID===extra.id&&r.data.Name===extra.name);if(matches.length!==1)fail('edit record');
   const item=grid.getView().getNode(matches[0]);if(!item||grid.getView().getRecord(item)!==matches[0])fail('edit row');if(extra.selected){const selected=grid.getSelectionModel().getSelection();if(selected.length!==1||selected[0]!==matches[0])fail('selected edit record');}return point(item);
  }
  if(mode==='button'){
   const e=exact(root+';'+extra.tid).filter(visible);if(e.length!==1||!exact(root)[0].contains(e[0])||e[0].closest('.x-item-disabled,.x-btn-disabled'))fail('wizard button');return point(e[0]);
  }
  if(mode==='cancel_confirmation'){
   const dialogs=[...document.querySelectorAll('[role="dialog"],.x-message-box')].filter(visible);
   if(dialogs.length!==1||dialogs[0].innerText.replace(/\s+/g,' ').trim()!=='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет')fail('cancel confirmation');
   const es=exact('msgbox;tlb;yes').filter(visible);if(es.length!==1||!dialogs[0].contains(es[0])||es[0].textContent!=='Да')fail('cancel yes');return point(es[0]);
  }
  const dialogs=[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog')].filter(visible),ds=exact('EditTuneVariableForm').filter(visible);
  if(ds.length!==1||dialogs.length!==1||ds[0]!==dialogs[0]||Ext.getCmp(ds[0].id)?.$className!=='bg.wizards.variables.view.EditVariableForm')fail('nested editor');
  if(extra.name!==undefined&&cmp('EditTuneVariableForm;edtName')?.getValue()!==extra.name||extra.type!==undefined&&cmp('EditTuneVariableForm;cbxDataType')?.getValue()!==extra.type)fail('editor identity');
  if(mode==='dialog')return true;
  if(mode==='type'){
   const combo=cmp('EditTuneVariableForm;cbxDataType'),picker=combo?.picker,matches=combo?.getStore().getData().items.filter(r=>r.data.Value===extra.value&&r.data.DisplayText===({1:'Логический',4:'Целый',5:'Строковый'})[extra.value]);
   if(matches?.length!==1||!picker?.el.dom||!visible(picker.el.dom))fail('type picker');const item=picker.getNode(matches[0]);if(!item||picker.getRecord(item)!==matches[0])fail('type record');return point(item);
  }
  if(mode==='boolean'){
   const tid='EditTuneVariableForm;pgcValue;radiogroup;radiofield'+(extra.value?'-1':''),radio=cmp(tid),e=exact(tid+';DisplayEl');
   if(radio?.$className!=='Ext.form.field.Radio'||radio.el.dom.textContent!==String(extra.value)||e.length!==1)fail('boolean value');return point(e[0]);
  }
  fail('mode');
 },{task,mode,extra});
 try{
  const before=await readNode(page,b);if(!before.verified||before.surface!=='graph'||before.locked)throw Error('Owned unlocked CrossTable graph required');
  // Selecting the exact native label dismisses the selected body's hover
  // toolbar. Moving the pointer alone leaves that toolbar over the body.
  const leave=await inspect('leave_hover');effect=true;await page.mouse.click(leave.x,leave.y);
  let graph;while(remaining()>0){try{graph=await inspect('graph');break;}catch(error){if(!String(error.message).includes('node body native hit'))throw error;await page.waitForTimeout(Math.min(100,remaining()));}}
  if(!graph.visible){phase='show_control_menu';effect=true;await page.mouse.click(graph.point.x,graph.point.y,{button:'right'});await at('mn;mniShowControlVariablesPort').waitFor({state:'visible',timeout:remaining()});const point=await inspect('menu');await page.mouse.click(point.x,point.y);}
  phase='open_control_port';
  const opened=await openPort(page,{...task,operation_id:task.operation_id+':port',direction:'input',kind:'control',port:0},readNode);
  effect ||= opened.effect_possible;if(opened.status!=='SUCCEEDED')throw Error(opened.error);
  // Serialized helpers also run in the restricted standalone executor, which
  // has no structuredClone global. Inventory descriptors contain scalar data.
  phase='control_inventory';let values=await inspect('inventory');const baseline=values.map(v=>({...v})),changed=[];
  const click=async tid=>{const point=await inspect('button',{tid});effect=true;await page.mouse.click(point.x,point.y);};
  for(const v of task.variables){
   phase='edit_local_variable_'+v.name;
   const type={boolean:1,integer:4,string:5}[v.type],old=values.find(x=>x.name===v.name);
   if(old&&old.type!==type)throw Error('Existing local variable type differs');
   if(old&&!old.is_null&&old.value===v.value)continue;
   if(old){const point=await inspect('row',{id:old.id,name:old.name});await page.mouse.click(point.x,point.y);await inspect('row',{id:old.id,name:old.name,selected:true});await click('TuneVariablesMappingWizard;btnEditMappingColumn');}
   else await click('TuneVariablesMappingWizard;btnAddMappingColumn');
   await at('EditTuneVariableForm').waitFor({state:'visible',timeout:remaining()});await inspect('dialog',old?{name:v.name,type}:{});
   if(!old){await at('EditTuneVariableForm;cbxDataType;trg_picker').click({timeout:remaining()});const point=await inspect('type',{value:type});await page.mouse.click(point.x,point.y);}
   const fill=async(tid,text)=>{await inspect('dialog',old?{name:v.name,type}:{type});const input=at('EditTuneVariableForm;'+tid).locator('input:visible');if(await input.count()!==1)throw Error('Unique local variable input required');await input.fill(text,{timeout:remaining()});await input.press('Tab',{timeout:remaining()});};
   if(!old){await fill('edtName',v.name);await fill('edtDisplayName',v.name);}
   if(type===1){const point=await inspect('boolean',{name:v.name,type,value:v.value});await page.mouse.click(point.x,point.y);}
   else await fill(type===4?'pgcValue;Int64Field':'pgcValue;txt',String(v.value));
   await inspect('dialog',{name:v.name,type});await at('EditTuneVariableForm;btnApply').click({timeout:remaining()});
   await page.locator('[data-tid="EditTuneVariableForm"]').waitFor({state:'hidden',timeout:remaining()});
   await page.waitForFunction(({root,gridTid})=>{const e=document.querySelector('[data-tid='+JSON.stringify(root)+']'),g=document.querySelector('[data-tid='+JSON.stringify(gridTid)+']');return e?.checkVisibility({checkVisibilityCSS:true})&&!e.classList.contains('bg-mask-message')&&g&&Ext.getCmp(g.id).getStore().isLoading()===false;},{root,gridTid},{timeout:remaining()});
   values=await inspect('inventory');const now=values.find(x=>x.name===v.name);if(!now||now.type!==type||now.value!==v.value||now.is_null||old&&now.id!==old.id)throw Error('Local variable readback differs');changed.push(v.name);
  }
  for(const old of baseline.filter(x=>!task.variables.some(v=>v.name===x.name)))if(JSON.stringify(values.find(v=>v.id===old.id))!==JSON.stringify(old))throw Error('Unrequested variable changed');
  phase='finish_control_port';values=await inspect('retain');
  if(task.variables.length){await click('btnDone');}
  else{
   await click('btnClose');
   await page.waitForFunction(root=>!document.querySelector('[data-tid='+JSON.stringify(root)+']')?.checkVisibility({checkVisibilityCSS:true})
    ||[...document.querySelectorAll('[role="dialog"],.x-message-box')].some(e=>e.checkVisibility({checkVisibilityCSS:true})),root,{timeout:remaining()});
   if(await page.locator('[data-tid='+JSON.stringify(root)+']:visible').count()){
    const point=await inspect('cancel_confirmation');await page.mouse.click(point.x,point.y);
   }
  }
  await page.locator('[data-tid='+JSON.stringify(root)+']').waitFor({state:'hidden',timeout:remaining()});
  while(remaining()>0){try{await inspect('graph_finished');break;}catch{await page.waitForTimeout(Math.min(100,remaining()));}}
  const after=await readNode(page,b);if(!after.verified||after.surface!=='graph'||after.node_id!==b.node.node_id)throw Error('Control variables graph return');
  return {status:'SUCCEEDED',verified:true,effect_possible:effect,cleanup_complete:true,node_context:after,variables:values,changed,settings_changed:changed.length>0,settings_applied:task.variables.length>0,draft_discarded:task.variables.length===0};
 }catch(error){return {status:effect?'AMBIGUOUS':'NOT_APPLIED',verified:false,effect_possible:effect,cleanup_complete:!effect,error:(phase+': '+String(error.message)).slice(0,500)};}
}
