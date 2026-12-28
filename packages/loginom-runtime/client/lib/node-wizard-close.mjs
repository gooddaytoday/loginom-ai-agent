const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const requireValue=(value,message)=>{if(!value)throw Error(message);};

export function wizardCloseBinding(state) {
 const w=state.wizard,n=state.prepared_node_context;
 const input=n?.input_port?.direction==='input'&&Number.isInteger(n.input_port.port)&&n.input_port.port>=0&&n.input_port.port<100&&Number.isInteger(n.input_port.native_index)&&n.input_port.native_index>=0
  &&typeof n.input_port.port_guid==='string'&&n.input_port.port_guid.length>0&&typeof n.input_port.opening_operation_id==='string'&&n.input_port.opening_operation_id.length>0&&w?.stage==='input_mapping';
 const output=n?.output_port?.direction==='output'&&Number.isInteger(n.output_port.port)&&n.output_port.port>=0&&n.output_port.port<100&&Number.isInteger(n.output_port.native_index)&&n.output_port.native_index>=0
  &&typeof n.output_port.port_guid==='string'&&n.output_port.port_guid.length>0&&typeof n.output_port.opening_operation_id==='string'&&n.output_port.opening_operation_id.length>0
  &&w?.stage==='output_mapping'&&w.port_context?.status==='observed'&&w.port_context.kind==='output_data'&&w.port_context.node?.ref&&w.port_context.port?.ref;
 requireValue(w?.status==='observed' && (w.owner_context?.status==='observed'||input||output)
  && n?.verified===true && n.surface==='wizard','A prepared wizard is required for cancellation');
 return {kind:'close',root_ref:w.root_ref,root_tid:w.root_tid,stage:w.stage,
  owner:structuredClone(input?{input_port:n.input_port}:output?{output_port:n.output_port,port_context:w.port_context}:w.owner_context),node:{document_id:n.document_id,workflow_id:n.workflow_id,node_id:n.node_id}};
}

export function wizardCloseDialogOwner(state,binding) {
 if(binding?.kind!=='close')return false;
 const w=state.wizard,n=state.prepared_node_context,ui=state.ui;
 if(w?.status!=='observed'||w.root_ref!==binding.root_ref||w.root_tid!==binding.root_tid
  ||w.stage!==binding.stage||!same(binding.owner?.input_port?{input_port:n?.input_port}:binding.owner?.output_port?{output_port:n?.output_port,port_context:w.port_context}:w.owner_context,binding.owner)||n?.verified!==true
  ||!['document_id','workflow_id','node_id'].every(k=>n[k]===binding.node?.[k]))return false;
 if(!Array.isArray(ui?.dialogs)||ui.dialogs.length!==1||!Array.isArray(ui.masks)
  ||ui.masks.some(m=>m.kind!=='modal_background'||m.ref!==binding.root_ref))return false;
 return true;
}

export function boundWizardCloseConfirmation(state,binding,requireControls=true) {
 if(!wizardCloseDialogOwner(state,binding))return false;
 const ui=state.ui,dialog=ui.dialogs[0];
 if(dialog.title!=='Подтвердить'||dialog.text!=='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет')return false;
 if(!requireControls)return true;
 const yes=ui.elements.filter(e=>/^msgbox(?:-1)?;tlb;yes$/.test(e.tid)
  &&e.signature?.dialog_ref===dialog.ref);
 if(yes.length!==1)return false;
 return ['yes','no'].every(name=>ui.elements.filter(e=>e.tid===yes[0].tid.replace(/;yes$/,';'+name)
  &&e.signature?.dialog_ref===dialog.ref&&e.label===(name==='yes'?'Да':'Нет')
  &&e.allowed_actions?.includes('click')).length===1);
}

export function boundInputMappingConflict(state,binding,requireControls=true) {
 const nodeInput=binding?.stage==='input_mapping'&&binding.owner?.status==='observed'
  &&!state.prepared_node_context?.input_port&&!state.prepared_node_context?.output_port;
 // The same question follows Next on the node's own output page.
 const nodeOutput=binding?.stage==='output_mapping'&&binding.owner?.status==='observed'
  &&!state.prepared_node_context?.input_port&&!state.prepared_node_context?.output_port;
 if(!(binding?.owner?.input_port||nodeInput||nodeOutput)||!wizardCloseDialogOwner(state,binding))return false;
 const ui=state.ui,dialog=ui.dialogs[0];
 if(state.loginom_build!=='7.4.2'||dialog.title!=='Loginom 7.4.2'
  ||dialog.text!=='Loginom 7.4.2 Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить? Удалить и продолжить Не удалять и продолжить Отмена')return false;
 if(!requireControls)return true;
 return Object.entries({yes:'Удалить и продолжить',no:'Не удалять и продолжить',cancel:'Отмена'}).every(([name,label])=>
  ui.elements.filter(e=>e.tid?.replace(/^msgbox-\d+;/,'msgbox;')==='msgbox;tlb;'+name&&e.label===label&&e.signature?.dialog_ref===dialog.ref&&e.allowed_actions?.includes('click')).length===1);
}

// Loginom's own error message over this wizard. It only reports: OK is its single answer and changes nothing.
export function boundNativeError(state,binding,requireControls=true) {
 if(!wizardCloseDialogOwner(state,binding))return false;
 const dialog=state.ui.dialogs[0],tid=dialog.identity?.anchor_tid;
 if(dialog.native_error!==true||!/^msgbox(?:-\d+)?$/.test(tid??''))return false;
 if(!requireControls)return true;
 const buttons=state.ui.elements.filter(e=>e.tid?.startsWith(tid+';tlb;'));
 return buttons.length===1&&buttons[0].tid===tid+';tlb;ok'&&buttons[0].label==='OK'
  &&buttons[0].signature?.dialog_ref===dialog.ref&&buttons[0].allowed_actions?.includes('click')===true;
}

export function cancelledWizardReady(state,binding) {
 const node=state.prepared_node_context;
 return state.wizard?.status==='absent' && node?.verified===true && node.surface==='graph'
  && node.locked===false && ['document_id','workflow_id','node_id'].every(k=>node[k]===binding.node[k])
  && state.ui?.dialogs?.length===0 && state.ui?.masks?.length===0;
}

const closeControl=s=>s.wizard?.status==='observed'
 &&s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnClose'&&e.allowed_actions?.includes('click')).length===1;
// An open combo list of this wizard is read as the sole observation root and
// hides btnClose. Only options proved by tid and root_ref to belong to it count.
const ownedListOptions=(s,owner=s.wizard)=>{
 if(s.wizard?.status!=='observed'||s.wizard.root_ref!==owner?.root_ref||s.wizard.root_tid!==owner.root_tid)return [];
 // JSON source-column options have no wizard_combo metadata in 7.4.2.
 // Bind only the observed source-column portal of this exact owned wizard.
 const jsonList=owner.root_tid+';JSONToTreeWizard;pedSourceColumn;ValueControl;boundlist';
 const json=s.wizard.stage==='json_tree'&&s.observation_root?.identity?.anchor_tid===jsonList;
 return s.ui.elements.filter(e=>e.allowed_actions?.includes('press')
  &&(e.wizard_combo?.kind==='option'&&e.wizard_combo.field?.root_ref===owner.root_ref&&e.tid?.startsWith(owner.root_tid+';')
   ||json&&e.role==='option'&&e.tid?.startsWith(jsonList+';')&&e.tid.slice(jsonList.length+1).length>0&&!e.tid.slice(jsonList.length+1).includes(';')));
};

// The small editor of one output column opens over this wizard's mapping page and is read as the sole observation root.
// Only its own Cancel, bound to this wizard and to the single open dialog, is returned; an unapplied edit is dropped.
const ownedColumnCancel=(s,binding)=>{
 const editor=s.wizard?.column_parameters;
 if(!wizardCloseDialogOwner(s,binding)||editor?.status!=='observed'||s.ui.dialogs[0].ref!==editor.root_ref)return null;
 const controls=s.ui.elements.filter(e=>e.column_close?.scope==='output'&&e.column_close.mode==='cancel'
  &&e.column_close.root_ref===editor.root_ref&&e.column_close.wizard_root_ref===binding.root_ref
  &&e.signature?.dialog_ref===editor.root_ref&&e.allowed_actions?.includes('cancel_output_column'));
 return controls.length===1?controls[0]:null;
};

// The small editor of one Calculator expression hides Close in the same way. Its Cancel is bound like that of a column.
const ownedExpressionCancel=(s,binding)=>{
 const editor=s.wizard?.expression_parameters;
 if(!wizardCloseDialogOwner(s,binding)||editor?.status!=='observed'||s.ui.dialogs[0].ref!==editor.root_ref)return null;
 const controls=s.ui.elements.filter(e=>e.expression_cancel?.root_ref===editor.root_ref&&e.expression_cancel.wizard_root_ref===binding.root_ref
  &&e.signature?.dialog_ref===editor.root_ref&&e.allowed_actions?.includes('cancel_expression_parameters'));
 return controls.length===1?controls[0]:null;
};

// The preview of the Calculator's formulas stays over the wizard when the step stops between opening and closing it.
const ownedPreviewClose=(s,binding)=>{
 const preview=s.wizard?.calculator_preview;
 if(!wizardCloseDialogOwner(s,binding)||preview?.status!=='observed'||s.ui.dialogs[0].ref!==preview.root_ref)return null;
 const controls=s.ui.elements.filter(e=>e.tid===preview.root_tid+';p.h;close'&&e.signature?.dialog_ref===preview.root_ref&&e.allowed_actions?.includes('click'));
 return controls.length===1?controls[0]:null;
};

export async function closePreparedWizard(channel,{initialObservation}={}) {
 let s=initialObservation??await channel.observe({condition:'prepared wizard can be cancelled',
  ready:s=>closeControl(s)||ownedListOptions(s).length>0});
 const binding=wizardCloseBinding(s);
 if(!closeControl(s)&&ownedListOptions(s,binding).length) {
  // Dismiss the owned list natively without choosing an option; Close and its
  // checks below stay unchanged and refuse as before if it remains open.
  await channel.perform({condition:'dismiss the owned wizard list before Close',initialObservation:s,
   ready:s=>same(wizardCloseBinding(s),binding)&&ownedListOptions(s,binding).length>0,identity:()=>binding,
   resolve:s=>({verb:'press',ref:ownedListOptions(s,binding)[0].ref,key:'Escape'})});
  s=await channel.observe({condition:'owned wizard list dismissed',
   ready:s=>same(wizardCloseBinding(s),binding)&&(closeControl(s)||ownedListOptions(s,binding).length>0)});
 }
 if(boundNativeError(s,binding)) {
  await channel.perform({condition:'dismiss the Loginom error message before Close',initialObservation:s,
   ready:s=>boundNativeError(s,binding),identity:()=>binding,
   resolve:s=>({verb:'click',ref:s.ui.elements.find(e=>e.tid===s.ui.dialogs[0].identity.anchor_tid+';tlb;ok').ref})});
  s=await channel.observe({condition:'Loginom error message dismissed',
   ready:s=>s.wizard?.status==='observed'&&same(wizardCloseBinding(s),binding)&&s.ui.dialogs.length===0&&s.ui.masks.length===0&&closeControl(s)});
 }
 if(ownedColumnCancel(s,binding)) {
  await channel.perform({condition:'cancel the owned column editor before Close',initialObservation:s,
   ready:s=>!!ownedColumnCancel(s,binding),identity:()=>binding,
   resolve:s=>({verb:'cancel_output_column',ref:ownedColumnCancel(s,binding).ref})});
  s=await channel.observe({condition:'owned column editor cancelled',
   ready:s=>s.wizard?.status==='observed'&&same(wizardCloseBinding(s),binding)&&s.ui.dialogs.length===0&&closeControl(s)});
 }
 if(ownedPreviewClose(s,binding)) {
  await channel.perform({condition:'close the owned formula preview before Close',initialObservation:s,
   ready:s=>!!ownedPreviewClose(s,binding),identity:()=>binding,resolve:s=>({verb:'click',ref:ownedPreviewClose(s,binding).ref})});
  s=await channel.observe({condition:'owned formula preview closed',
   ready:s=>s.wizard?.status==='observed'&&same(wizardCloseBinding(s),binding)&&s.ui.dialogs.length===0&&closeControl(s)});
 }
 if(ownedExpressionCancel(s,binding)) {
  await channel.perform({condition:'cancel the owned expression editor before Close',initialObservation:s,
   ready:s=>!!ownedExpressionCancel(s,binding),identity:()=>binding,
   resolve:s=>({verb:'cancel_expression_parameters',ref:ownedExpressionCancel(s,binding).ref})}).catch(error=>{
   // Loginom can redraw the expression row after Cancel. This close needs only the closed editor, which the next observation proves.
   if(error.receipt?.error?.code!=='EXPRESSION_CANCEL_NOT_CONFIRMED'||error.receipt.cleanup_complete!==true)throw error;
  });
  s=await channel.observe({condition:'owned expression editor cancelled',
   ready:s=>s.wizard?.status==='observed'&&same(wizardCloseBinding(s),binding)&&s.ui.dialogs.length===0&&closeControl(s)});
 }
 if(boundInputMappingConflict(s,binding)) {
  // Cancel only this exact owned mapping warning; neither affirmative answer
  // is a cleanup action, since both continue the unfinished mapping.
  await channel.perform({condition:'cancel the owned lost-links mapping question',initialObservation:s,
   ready:s=>boundInputMappingConflict(s,binding),identity:()=>binding,
   resolve:s=>({verb:'click',ref:s.ui.elements.find(e=>/^msgbox(?:-\d+)?;tlb;cancel$/.test(e.tid??'')&&e.signature?.dialog_ref===s.ui.dialogs[0].ref).ref})});
  s=await channel.observe({condition:'mapping question cancelled without continuing',
   ready:s=>cancelledWizardReady(s,binding)||s.wizard?.status==='observed'&&same(wizardCloseBinding(s),binding)
    &&s.ui.dialogs.length===0&&s.ui.masks.length===0});
 }
 if(!cancelledWizardReady(s,binding)&&!boundWizardCloseConfirmation(s,binding)) {
 await channel.perform({condition:'close the prepared wizard draft',initialObservation:s,
  ready:s=>same(wizardCloseBinding(s),binding),identity:()=>binding,
  resolve:s=>{
   const controls=s.ui.elements.filter(e=>e.tid===binding.root_tid+';btnClose'&&e.allowed_actions?.includes('click'));
   requireValue(controls.length===1,'The prepared wizard Close control is unavailable or ambiguous');
   return {verb:'click',ref:controls[0].ref};
  }});
 s=await channel.observe({condition:'wizard close confirmation or closed graph',wizardConfirmation:binding,
  ready:s=>s.wizard?.status==='absent'&&s.prepared_node_context?.surface==='graph'||boundWizardCloseConfirmation(s,binding)});
 }
 const confirmationRequired=s.wizard.status!=='absent';
 if(confirmationRequired) {
  await channel.perform({condition:'confirm cancellation of this wizard draft',initialObservation:s,
   ready:s=>boundWizardCloseConfirmation(s,binding),identity:()=>binding,
   resolve:s=>({verb:'confirm_wizard_close',ref:s.ui.elements.find(e=>/^msgbox(?:-1)?;tlb;yes$/.test(e.tid)&&e.signature?.dialog_ref===s.ui.dialogs[0].ref).ref})});
 }
 const after=await channel.observe({condition:'cancelled wizard returned to the same unlocked node',
  ready:s=>cancelledWizardReady(s,binding)});
 return {verified:true,cleanup_complete:true,effect_possible:true,mode:'close',execution_started:false,
  settings_applied:false,draft_discarded:true,confirmation_required:confirmationRequired,
  node_context:after.prepared_node_context,package_saved:false,reopen_performed:false};
}
