import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

const one=(items,message)=>{if(items.length!==1)throw Error(message);return items[0];};
const formTid='ConfigureBatchProcModesForm';
const menuTid='mn;mniNodeBatchMode';

// Read-only probe of the open ConfigureBatchProcModesForm modal and diagram
// nesting flag. Uses the same component names verified in web-services-modes.
export function readNodeActivationModeBrowser(){
 const formTid='ConfigureBatchProcModesForm';
 const need=(ok,reason)=>{if(!ok)throw Error(reason);};
 try{
  const forms=[...document.querySelectorAll('[data-tid='+JSON.stringify(formTid)+']')]
   .filter(el=>el.checkVisibility?.({checkVisibilityCSS:true})??true);
  need(forms.length===1,'activation_mode_form');
  const form=forms[0];
  const diagram=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram;
  const is_submodel=typeof diagram?.FIsSubmodel==='boolean'?diagram.FIsSubmodel:null;
  const readRadio=name=>{
   const els=[...form.querySelectorAll('[data-tid='+JSON.stringify(formTid+';'+name)+']')];
   need(els.length===1,'activation_mode_radio_'+name);
   const cmp=globalThis.Ext?.getCmp?.(els[0].id);
   need(cmp?.el?.dom===els[0]&&typeof cmp.getValue==='function','activation_mode_cmp_'+name);
   const value=cmp.getValue();
   need(typeof value==='boolean','activation_mode_bool_'+name);
   return value;
  };
  const modes=[
   ['command_line',readRadio('rbDefinesByCommandLine')],
   ['always_run',readRadio('rbAlwaysRun')],
   ['always_teach',readRadio('rbAlwaysTeach')],
  ];
  const active=modes.filter(([,value])=>value===true);
  need(active.length===1,'activation_mode_ambiguous');
  return {verified:true,own_mode:active[0][0],is_submodel};
 }catch(error){
  return {verified:false,reason:String(error?.message??error)};
 }
}

export function makeNodeActivationModeContextCode(binding){
 validatePreparedNodeContext(binding);
 return `async page=>{const readNode=${readPreparedNodeContext.toString()},b=${JSON.stringify(binding)};const before=await readNode(page,b);if(!before.verified||before.surface!=='graph')return {verified:false,reason:'activation_mode_owner'};const value=await page.evaluate(${readNodeActivationModeBrowser.toString()});const after=await readNode(page,b);return JSON.stringify(before)===JSON.stringify(after)?{...value,node_context:after}:{verified:false,reason:'activation_mode_changed'};}`;
}

export function evaluateApplyActivationMode(mode){
 if(mode?.verified!==true)throw Object.assign(Error('Apply refused: node activation mode could not be verified'),{code:'NODE_APPLY_ACTIVATION_MODE_UNVERIFIED'});
 if(mode.own_mode==='always_teach')throw Object.assign(Error('Apply refused: node activation mode is Always teach (would retrain on Execute)'),{code:'NODE_APPLY_ALWAYS_TEACH'});
 // Root scenarios in Studio 7.4.2 can have navigation_path.length >= 3,
 // so rely on the native diagram FIsSubmodel flag instead of path depth.
 const nested=mode.is_submodel!==false;
 if(mode.own_mode==='command_line'&&nested)throw Object.assign(Error('Apply refused: nested node may inherit Always teach activation mode; set own mode to Always run'),{code:'NODE_APPLY_ACTIVATION_MODE_UNSAFE'});
 if(!['always_run','command_line'].includes(mode.own_mode))throw Object.assign(Error('Apply refused: unsupported node activation mode'),{code:'NODE_APPLY_ACTIVATION_MODE_UNVERIFIED'});
 return {verified:true,own_mode:mode.own_mode,is_submodel:mode.is_submodel,safe_for_apply:true};
}

// Opens ConfigureBatchProcModesForm strictly read-only, reads the node's own
// mode and submodel flag, and always closes with Cancel before Execute.
export async function verifyApplyActivationMode(channel,node){
 const sameNode=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
  &&s.wizard?.status==='absent'
  &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===node[k]);
 const batchMenu=s=>s.ui.elements.filter(e=>e.tid===menuTid&&e.allowed_actions.includes('click'));
 const cancelBtn=s=>s.ui.elements.filter(e=>e.tid===formTid+';btnCancel'&&e.allowed_actions.includes('click'));
 const body=s=>s.ui.elements.filter(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'&&e.allowed_actions.includes('right_click'));
 const graph=await channel.observe({condition:'owned node before activation mode check',ready:s=>sameNode(s)&&body(s).length===1});
 let menuOpened=false,dialogOpened=false,dialogClosed=false,observed;
 try{
  await channel.perform({condition:'open context menu for activation mode check',initialObservation:graph,
   ready:s=>sameNode(s)&&body(s).length===1,identity:()=>node,
   resolve:s=>({verb:'right_click',ref:one(body(s),'Owned node body required').ref})});
  menuOpened=true;
  const menu=await channel.observe({condition:'node activation mode menu item',readTraining:true,ready:s=>sameNode(s)&&batchMenu(s).length===1});
  await channel.perform({condition:'open node activation mode dialog',initialObservation:menu,
   ready:s=>sameNode(s)&&batchMenu(s).length===1,identity:()=>node,
   resolve:s=>({verb:'click',ref:one(batchMenu(s),'One node activation mode menu item required').ref})});
  dialogOpened=true;
  observed=await channel.observe({condition:'node activation mode dialog read',readActivationMode:true,
   ready:s=>sameNode(s)&&s.node_activation_mode?.verified===true&&cancelBtn(s).length===1});
 }finally{
  if(dialogOpened){
   const dialog=observed??await channel.observe({condition:'node activation mode dialog before cancel',readActivationMode:true,
    ready:s=>sameNode(s)&&cancelBtn(s).length===1});
   await channel.perform({condition:'cancel node activation mode dialog',initialObservation:dialog,
    ready:s=>sameNode(s)&&cancelBtn(s).length===1,identity:()=>node,
    resolve:s=>({verb:'click',ref:one(cancelBtn(s),'One activation mode Cancel button required').ref})});
   await channel.observe({condition:'node activation mode dialog closed',readActivationMode:true,
    ready:s=>sameNode(s)&&cancelBtn(s).length===0&&!s.ui.dialogs?.some(d=>d.identity?.anchor_tid===formTid)});
   dialogClosed=true;
  }else if(menuOpened){
   const menu=await channel.observe({condition:'context menu before escape',readTraining:true,ready:s=>sameNode(s)&&batchMenu(s).length<=1});
   if(batchMenu(menu).length===1)await channel.perform({condition:'dismiss context menu',initialObservation:menu,
    ready:s=>sameNode(s)&&batchMenu(s).length===1,identity:()=>node,
    resolve:s=>({verb:'press',ref:one(batchMenu(s),'One node activation mode menu item required').ref,key:'Escape'})});
  }
 }
 try{
  return evaluateApplyActivationMode(observed?.node_activation_mode);
 }catch(error){
  if(dialogClosed)error.nodePhaseRefusal={phase:'finish',status:'FAILED',effect_possible:false,cleanup_complete:true,
   verification:'apply_activation_mode_refused',node};
  throw error;
 }
}
