import {selectPreparedGraphNode,isPreparedBodyReplacement,isPreparedNodeCut} from './node-graph-selection.mjs';
import {NODE_TYPES} from './node-contracts.mjs';

const joinDesignTitle=NODE_TYPES['transform.join_data'].title;

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const requireValue=(value,message)=>{if(!value)throw Error(message);};
const question='Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет';

// Only a settled opening gesture and a fresh owned surface can authorize
// continuation. A missing/unknown browser reply never permits another click.
export async function inspectPendingWizardOpen({operation,checkpoint,channel,readReceipt,readGraph,now,configurationObservation}) {
 const state=operation.nodeApply,pending=state?.pending,step=channel?.lastPreparedStep,ref=operation.lastReceipt;
 requireValue(checkpoint&&pending?.phase==='open'&&pending.receipt_id===operation.id+':open'
  &&state.phases.at(-1)?.phase==='input_mapping'&&state.phases.every(p=>['source','workflow','target','input_mapping'].includes(p.phase))
  &&state.execution.status==='not_requested'&&state.output.status==='not_refreshed'&&!operation.transportUncertain
  &&now()<Math.min(state.deadline,state.configure_deadline,pending.deadline)
  &&step?.step>checkpoint.step&&step.internal_operation_id===ref?.id&&step.signature===ref.signature
  &&['click','right_click','begin_wizard','confirm_wizard_deactivation'].includes(step.action?.verb), 'Original settled open boundary required');
 const response=await readReceipt(ref),r=response?.receipt;
 requireValue(response?.state==='completed'&&r?.operation_id===ref.id&&r.action_key==='ui.act'
  &&r.cleanup_complete===true&&(r.status==='SUCCEEDED'||r.effect_possible===false&&r.error?.code==='UI_EPOCH_CHANGED'),
 'Original open gesture has an unresolved effect');
 const current=await channel.observe({condition:'original open recovery surface',ready:s=>s.wizard?.status==='absent'||s.wizard?.status==='observed'});
 const n=current.prepared_node_context;
 requireValue(n?.verified===true&&['document_id','workflow_id','node_id'].every(k=>n[k]===state.node?.[k]),'Original target node is absent or changed');
 if(current.wizard.status==='absent'){
  requireValue(n.surface==='graph'&&current.wizard_pending_owner?.status!=='observed'
   &&r.status!=='SUCCEEDED'&&r.effect_possible===false,'Absent wizard requires a proved pre-gesture refusal');
  requireValue(same(await readGraph(),checkpoint.graph),'Original source or target graph changed');
  return {verified:true,wizard_open:false,receipt_id:ref.id};
 }
 requireValue(n.surface==='wizard'&&current.wizard.owner_context?.status==='observed','Original wizard ownership is not verified');
 // The native wizard binding attests the original node object. The graph's
 // DOM is hidden on this surface, so do not try to reopen it for a graph read.
 const opened=await channel.observe(configurationObservation);
 return {verified:true,wizard_open:true,receipt_id:ref.id,value:{verified:true,cleanup_complete:true,effect_possible:true,node_context:opened.prepared_node_context}};
}

export function wizardOpenBinding(state) {
 const n=state.prepared_node_context;
 requireValue(n?.verified===true&&n.surface==='graph'&&state.wizard?.status==='absent',
  'A prepared graph node is required to open settings');
 const controls=state.ui.elements.filter(e=>e.tid===n.tid+';Setting'&&e.wizard_open&&e.allowed_actions?.includes('begin_wizard'));
 requireValue(controls.length===1,'One prepared settings control is required');
 const labels=state.ui.elements.filter(e=>e.graph_node?.part==='label'&&e.tid===n.tid+';Label;Label');
 const icon=labels.length===1&&labels[0].signature?.native_graph?.status==='non_script'?labels[0].signature.native_graph.icon:null;
 const joinCaption=icon==='bg-vendor-icon-joindata'&&controls[0].wizard_open.node?.node_label==='Левое'
  &&typeof labels[0].label==='string'&&labels[0].label.replace(/\s/g,'')==='Левое';
 return {...(labels.length===1&&typeof labels[0].label==='string'?{graph_label:labels[0].label}:{}),
  ...(icon==='bg-vendor-icon-variablestodata'?{variables_to_table:true}:{}),...(joinCaption?{join_auto_caption:true}:{}),
  kind:'deactivation',node:{document_id:n.document_id,workflow_id:n.workflow_id,node_id:n.node_id},
  graph_tid:n.tid,opening:structuredClone(controls[0].wizard_open)};
}

export function wizardDeactivationDialogOwner(state,binding) {
 const n=state.prepared_node_context,ui=state.ui;
 // A stopped begin_wizard can leave only the native node breadcrumb, before
 // Loginom appends Settings. Release may answer No only to the exact dialog
 // captured by that settled gesture, with the same native pending node/path.
 if(binding?.kind==='deactivation'&&binding.release_opening){
  const b=binding.release_opening;
  const navigation=state.workflow_navigation,expected=b.navigation;
  // A native-bound source caption may overflow in the refusal receipt and
  // become observable during cleanup. Only that exact pending crumb can vary.
  const pendingNavigation=b.native_pending_overflow===true&&[navigation,expected].every(v=>v?.status==='observed'&&Array.isArray(v.path)&&Array.isArray(v.current_path)
    &&(same(v.current_path,v.path)||same(v.current_path,[...v.path,b.node.pending_wizard_node])))
   &&same({...navigation,current_path:null},{...expected,current_path:null});
  return n?.verified===true&&n.surface==='graph'&&n.locked===false&&same(n,b.node)
   &&state.wizard?.status==='absent'&&same(state.workflow_ref,b.workflow_ref)
   &&state.dom_epoch?.document===b.document&&state.origin===b.origin&&state.loginom_build===b.build
   &&state.active_tab_ref===b.active_tab_ref&&same(state.package_identity,b.package_identity)
   &&(same(navigation,expected)||pendingNavigation)&&ui?.dialogs?.length===1
   &&same({...ui.dialogs[0],title:b.dialog.title,text:b.dialog.text},b.dialog)&&Array.isArray(ui.masks)
   &&ui.masks.every(m=>m.kind==='modal_background'&&m.target_tid===n.tid.split(';Graph;')[0]&&m.dialog_ref===null);
 }
 return binding?.kind==='deactivation'&&n?.verified===true&&n.surface==='graph'
  &&n.tid===binding.graph_tid&&['document_id','workflow_id','node_id'].every(k=>n[k]===binding.node?.[k])
  &&state.wizard?.status==='absent'&&state.wizard_pending_owner?.status==='observed'
  &&(state.wizard_pending_owner.node?.tid===binding.opening?.workflow_path?.at(-1)?.tid+'>'+binding.opening?.node?.node_label
    ||n.pending_wizard_node?.tid===state.wizard_pending_owner.node?.tid
      &&typeof n.pending_wizard_node?.tid==='string'&&n.pending_wizard_node.label===state.wizard_pending_owner.node?.label)
  &&(same(state.wizard_pending_owner.path?.slice(0,-2).map(({tid,label})=>({tid,label})),binding.opening?.workflow_path)
    ||typeof n.pending_wizard_node?.tid==='string'
      &&same(state.wizard_pending_owner.path?.map(({tid,label})=>({tid,label})),[...binding.opening.workflow_path,n.pending_wizard_node]))
  &&Array.isArray(ui?.dialogs)&&ui.dialogs.length===1&&Array.isArray(ui.masks)
  &&ui.masks.every(m=>m.kind==='modal_background'&&m.target_tid===binding.graph_tid.split(';Graph;')[0]&&m.dialog_ref===null);
}

export function boundWizardDeactivationConfirmation(state,binding,requireControls=true) {
 if(!wizardDeactivationDialogOwner(state,binding))return false;
 const ui=state.ui,d=ui.dialogs[0],title='Loginom '+state.loginom_build;
 if(d.title!==title||d.text!==title+' '+question)return false;
 return !requireControls||Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).every(([name,label])=>
  ui.elements.filter(e=>e.tid?.replace(/^msgbox-\d+;/,'msgbox;')==='msgbox;tlb;'+name&&e.label===label&&e.signature?.dialog_ref===d.ref
    &&e.allowed_actions?.includes('click')).length===1);
}

// What Loginom 7.4.2 says in the same shared box when it does not open the settings at all. It only informs, OK changes nothing.
const notice=/^(?:Узел ".+" не существует|Нет способа отобразить ".+"|Конфигурация узла изменилась) OK$/;
export function boundOpeningNotice(state,binding,requireControls=true) {
 if(!binding?.release_opening||!wizardDeactivationDialogOwner(state,binding))return false;
 const ui=state.ui,d=ui.dialogs[0],title='Loginom '+state.loginom_build;
 if(d.title!==title||!d.text.startsWith(title+' ')||!notice.test(d.text.slice(title.length+1)))return false;
 if(!requireControls)return true;
 const buttons=ui.elements.filter(e=>/^msgbox(?:-\d+)?;tlb;/.test(e.tid??''));
 return buttons.length===1&&/;tlb;ok$/.test(buttons[0].tid)&&buttons[0].label==='OK'&&buttons[0].signature?.dialog_ref===d.ref
  &&buttons[0].allowed_actions?.includes('click')===true;
}

export async function openPreparedWizard(channel) {
 let s=await channel.observe({condition:'prepared graph available for settings',ready:s=>s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='graph'&&s.wizard?.status==='absent'&&s.ui.dialogs.length===0&&s.ui.masks.length===0});
 // Closing the schema-inspection wizard clears Loginom's graph selection.
 // Restore only the bound node, then observe its settings before opening once.
 const settings=s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'
  &&s.ui.elements.some(e=>e.tid===s.prepared_node_context.tid+';Setting'&&e.allowed_actions?.includes('begin_wizard'));
 // A cancelled wizard can still be redrawing the graph: a strict no-gesture
 // stale refusal may rebind the same native body once (isPreparedBodyReplacement).
 // The selection draws the settings control, so only then is it known whether the edge of the diagram cuts it: the second
 // round shows the whole node and selects it again.
 for(let round=0;!settings(s)||round<2&&isPreparedNodeCut(s);round++) {
  const selection=await selectPreparedGraphNode(channel,s,'select prepared node before reopening settings',{refreshReplacedBody:true,reached:settings});
  const now=()=>channel.now?.()??Date.now(),deadline=now()+15000;
  // A succeeded click can precede Loginom's asynchronous SVG replacement.
  // Only a proved new body of the same GUID permits one fresh selection.
  const replaced=s=>s.wizard?.status==='absent'&&s.wizard_pending_owner?.status!=='observed'
   &&selection?.receipt?.status==='SUCCEEDED'&&selection.receipt.cleanup_complete===true
   &&isPreparedBodyReplacement({...selection,receipt:{output:s}});
  s=await channel.observe({condition:'prepared node settings available',ready:s=>settings(s)||replaced(s)});
  if(!settings(s)) {
   requireValue(now()<deadline,'Prepared node settings deadline elapsed');
   await selectPreparedGraphNode(channel,s,'select replaced prepared body before reopening settings',{reached:settings});
   requireValue(now()<deadline,'Prepared node settings deadline elapsed');
   s=await channel.observe({condition:'prepared node settings available',timeoutMs:Math.min(15000,deadline-now()),ready:settings});
  }
 }
 const binding=wizardOpenBinding(s);
 let nodeWasInactive=false;
 const openingReceipt=await channel.perform({condition:'open settings of the prepared node',initialObservation:s,
  ready:s=>same(wizardOpenBinding(s),binding),identity:()=>binding,
  resolve:s=>{
   const executionControls=s.ui.elements.filter(e=>e.graph_execution?.node_id===binding.node.node_id);
   nodeWasInactive=executionControls.length===1&&executionControls[0].graph_execution.mode==='execute';
   return {verb:'begin_wizard',ref:s.ui.elements.find(e=>e.tid===binding.graph_tid+';Setting').ref};
  }});
 const wizardReady=s=>s.wizard?.status==='observed'&&s.wizard.owner_context?.status==='observed'
  &&s.prepared_node_context?.surface==='wizard';
 // The local browser receipt contains the settled opening and workflow proof.
 // Use it for verification only. Any later gesture still needs a new snapshot.
 const openedByReceipt=receipt=>{
  const observed=receipt?.output;
  if(receipt?.status==='SUCCEEDED'&&receipt.action_key==='ui.act'&&receipt.action_revision==='1'
   &&receipt.cleanup_complete===true&&observed?.gesture_applied===true&&wizardReady(observed)
   &&observed.ui?.masks?.length===0&&observed.ui?.dialogs?.length===0
   &&receipt.trace?.some(entry=>entry.event==='wizard_open_verified'&&entry.settings_applied===false
    &&entry.wizard_root_ref===observed.wizard.root_ref&&same(entry.owner_node,observed.wizard.owner_context.node)
    &&same(entry.workflow_path,binding.opening.workflow_path)))return observed;
 };
 s=openedByReceipt(openingReceipt)??await channel.observe({
  condition:'prepared wizard or exact deactivation question',wizardConfirmation:binding,
  ready:s=>wizardReady(s)||boundWizardDeactivationConfirmation(s,binding)});
 const deactivationRequired=s.wizard.status==='absent';
 if(deactivationRequired){
  const confirmation=await channel.perform({condition:'confirm only this node deactivation',initialObservation:s,
   ready:s=>boundWizardDeactivationConfirmation(s,binding),identity:()=>binding,
   resolve:s=>({verb:'confirm_wizard_deactivation',ref:s.ui.elements.find(e=>/^msgbox(?:-\d+)?;tlb;yes$/.test(e.tid??'')&&e.signature?.dialog_ref===s.ui.dialogs[0].ref).ref})});
  s=openedByReceipt(confirmation)??await channel.observe({condition:'prepared node wizard opened',ready:wizardReady});
 }
 const after=s;
 const owner=after.wizard.owner_context;
 const n=after.prepared_node_context,normalize=v=>typeof v==='string'?v.replace(/\s/g,''):'';
 const bound=n?.verified===true&&n.surface==='wizard'&&['document_id','workflow_id','node_id'].every(k=>typeof n[k]==='string'&&n[k]===binding.node[k]);
 const ownerMatches=owner.node.tid===binding.opening.workflow_path.at(-1)?.tid+'>'+binding.opening.node.node_label
  ||normalize(binding.graph_label)!==''&&normalize(binding.graph_label)===normalize(owner.node.label)
  ||binding.variables_to_table===true&&after.wizard.stage==='variables_to_table'&&owner.node.label==='Переменные в таблицу'
  ||binding.join_auto_caption===true&&after.wizard.stage==='join'&&owner.node.label===joinDesignTitle
    &&owner.node.tid===binding.opening.workflow_path.at(-1)?.tid+'>'+joinDesignTitle;
 requireValue(bound&&ownerMatches
  &&same(owner.path.slice(0,-2).map(({tid,label})=>({tid,label})),binding.opening.workflow_path),
  'Opened wizard owner differs from the prepared node');
 return {verified:true,deactivation_required:deactivationRequired,node_was_inactive:nodeWasInactive,node_context:after.prepared_node_context,
  owner,settings_applied:false,execution_started:false};
}
