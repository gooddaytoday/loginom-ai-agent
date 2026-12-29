import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {releasePendingNode} from '../lib/node-pending-release.mjs';
import {stoppedImportOpen} from './support/stopped-import-open.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]};
for(const type of ['variables.calculator','imports.text','imports.excel'])
for(const fault of [null,'overflow-visible','overflow-other','foreign-node','foreign-dialog','other-question','busy','changed-path','foreign-control','unknown-receipt','foreign-receipt','unsettled','other-gesture','lost-reply'])
test(type+' release cancels only its receipted deactivation before the overflow breadcrumb is visible: '+fault,async()=>{
 const operation={id:'vars-update',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase:'open'},request:{document_id:'doc',workflow_ref:workflow,target:{type}}}};
 const f=stoppedImportOpen(operation,fault,{workflowOnly:true});
 if(fault&&fault!=='overflow-visible'){await assert.rejects(f.run());assert.equal(f.gestures.length,fault==='lost-reply'?1:0);}
 else{const proof=await f.run();assert.equal(proof.cleanup_complete,true);assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'}]);assert.equal(proof.node_context.surface,'graph');}
});
// D48 (live B15 switch-csv, 2026-12-18): after a native error box Ext numbers the shared question box, so the same
// deactivation question arrives as messagebox-1001 with msgbox-1;tlb;yes/no/cancel. It is still this operation's own question.
for(const type of ['imports.text','imports.excel'])
for(const fault of [null,'other-question','foreign-control'])
test('D48 '+type+' release cancels its own numbered msgbox-1 deactivation question: '+fault,async()=>{
 const operation={id:'switch-csv',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase:'open'},request:{document_id:'doc',workflow_ref:workflow,target:{type}}}}
 const f=stoppedImportOpen(operation,fault,{workflowOnly:true,box:'msgbox-1'});
 if(fault){await assert.rejects(f.run());assert.equal(f.gestures.length,0);}
 else{const proof=await f.run();assert.equal(proof.cleanup_complete,true);assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'}]);assert.equal(proof.node_context.surface,'graph');}
});
function fixture(kind,fault,nodeWizard=false,box='msgbox',stage='input_mapping'){
 let mode=kind,lastAction;const gestures=[],events=[];
 const operation={id:'apply',action:{action_key:'node.apply',revision:'1'},deadline:10000,lastReceipt:{id:'apply:opening'},
  nodeApply:{node,pending:{phase:'input_mapping'},request:{document_id:'doc',workflow_ref:workflow}},
  nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node}],links:[],foreign_links:[]})}};
 const state=portal=>{
  const graph=mode==='graph',conflict=mode==='conflict',dialog=conflict||mode==='confirmation';
  const text=conflict?'Loginom 7.4.2 Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить? Удалить и продолжить Не удалять и продолжить Отмена'
   :'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет';
  return {origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
   prepared_node_context:{...node,node_id:fault==='foreign-node'?'other':'node',verified:true,surface:graph?'graph':'wizard',locked:false,
    ...(!graph&&!nodeWizard?{input_port:{direction:'input',port:2,native_index:2,port_guid:'input2',opening_operation_id:fault==='foreign-opening'?'other:n45':'apply:n45'}}:{})},
   wizard:graph?{status:'absent'}:{status:'observed',root_ref:'ui-wizard',root_tid:'W',stage,owner_context:nodeWizard?{status:'observed',node:{tid:fault==='foreign-owner'&&dialog?'other':'saved-node'},path:['package','workflow','node','settings']}:{status:'unobserved'}},
   ui:{truncated:{elements:false,dialogs:false,masks:false},
    dialogs:dialog?[{ref:'ui-dialog',title:portal?(conflict?'Loginom 7.4.2':'Подтвердить'):'',text:portal?(fault==='other-question'?'Удалить пакет?':text):'[outside selected root]'}]:[],
    masks:dialog?[{kind:fault==='busy'?'busy':'modal_background',ref:'ui-wizard'}]:[],
    elements:[...(!graph?[{ref:'ui-close',tid:'W;btnClose',allowed_actions:dialog?[]:['click']}]:[]),
     ...(dialog&&portal?Object.entries(conflict?{yes:'Удалить и продолжить',no:'Не удалять и продолжить',cancel:'Отмена'}:{yes:'Да',no:'Нет'}).map(([name,label])=>
      ({ref:'ui-'+name,tid:box+';tlb;'+name,label,signature:{dialog_ref:fault==='foreign-control'?'other':'ui-dialog'},allowed_actions:['click',...(name==='yes'&&!conflict?['confirm_wizard_close']:[])]})):[])]}};
 };
 const channel=createNodeProcedure({operation,now:()=>1,wait:async()=>{},preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async e=>{events.push(e);if(e.phase==='node_step_prepared')lastAction=e.action;return structuredClone(e);},
  wrapMutation:(code,ref)=>({code,ref}),
  execute:async code=>{
   if(typeof code==='string')return {status:'SUCCEEDED',output:state(code.includes('"root_ref":"ui-dialog"'))};
   gestures.push(lastAction);
   if(fault==='lost-reply')throw Error('Transport response lost');
   if(lastAction.ref==='ui-cancel'){assert.equal(mode,'conflict');mode='wizard';}
   else if(lastAction.ref==='ui-close'){assert.equal(mode,'wizard');mode='confirmation';}
   else{assert.equal(lastAction.verb,'confirm_wizard_close');assert.equal(lastAction.ref,'ui-yes');assert.equal(mode,'confirmation');mode='graph';}
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,effect_possible:true,output:state(false)};
  }});
 return {operation,channel,gestures,events,run:()=>releasePendingNode({operation,channel,readReceipt:async()=>({state:'completed',receipt:{cleanup_complete:true}})})};
}
test('release cancels the exact owned lost-links question before closing its input wizard',async()=>{
 const f=fixture('conflict'),proof=await f.run();
 assert.equal(proof.verified,true);assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,true);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
 assert.equal(proof.node_context.surface,'graph');assert.ok(!f.gestures.some(g=>g.verb==='execute_graph_node'));
});
test('release finishes an already-open owned Close confirmation without repeating Close',async()=>{
 const f=fixture('confirmation'),proof=await f.run();assert.equal(proof.verified,true);
 assert.deepEqual(f.gestures,[{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
for(const fault of ['foreign-node','foreign-opening','other-question','foreign-control','busy'])test('release leaves an unowned or uncertain mapping dialog untouched: '+fault,async()=>{
 const f=fixture('conflict',fault);await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});
test('a lost Cancel reply never replays Cancel, Close or confirmation',async()=>{
 const f=fixture('conflict','lost-reply');await assert.rejects(f.run(),/Transport response lost/);
 assert.equal(f.operation.transportUncertain,true);assert.equal(f.operation.cleanupConfirmed,false);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'}]);
});
test('release cancels the same exact question of its owned node input page without continuing',async()=>{
 const f=fixture('conflict',null,true),proof=await f.run();
 assert.equal(proof.verified,true);assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
for(const fault of ['foreign-node','other-question','foreign-control','busy'])test('node input release keeps foreign or uncertain dialog refusal: '+fault,async()=>{
 const f=fixture('conflict',fault,true);await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});

for(const fault of [null,'foreign-node','foreign-dialog','other-question','busy','changed-path','foreign-control','unknown-receipt','foreign-receipt','unsettled','other-gesture','lost-reply'])
test('LAB-666 releases only its receipted deactivation question: '+fault,async()=>{
 const operation={id:'import-update',deadline:10000,action:{action_key:'node.apply',revision:'1'},
  nodeApply:{node,pending:{phase:'open'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'imports.text'}}}};
 const f=stoppedImportOpen(operation,fault);
 if(fault){await assert.rejects(f.run());assert.equal(f.gestures.length,fault==='lost-reply'?1:0);}
 else{
  const proof=await f.run();assert.equal(proof.cleanup_complete,true);assert.equal(proof.effect_possible,true);
  assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'}]);assert.equal(proof.node_context.surface,'graph');
 }
});

// D48b: the same shared MessageBox questions arrive numbered (msgbox-1;tlb;*) once Loginom's native error box took the plain tid.
for(const nodeWizard of [false,true]){
 test('D48b release cancels the numbered msgbox-1 lost-links question before closing its wizard (node input page: '+nodeWizard+')',async()=>{
  const f=fixture('conflict',null,nodeWizard,'msgbox-1'),proof=await f.run();
  assert.equal(proof.verified,true);assert.equal(proof.cleanup.wizard_closed,true);
  assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
 });
 for(const fault of ['foreign-node','other-question','foreign-control','busy'])
 test('D48b numbered msgbox-1 lost-links question still refuses foreign or uncertain context: '+fault+' (node input page: '+nodeWizard+')',async()=>{
  const f=fixture('conflict',fault,nodeWizard,'msgbox-1');await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
 });
}
test('D48b release finishes an already-open numbered msgbox-1 Close confirmation',async()=>{
 const f=fixture('confirmation',null,false,'msgbox-1'),proof=await f.run();assert.equal(proof.verified,true);
 assert.deepEqual(f.gestures,[{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});

// Live 2026-12-23: Next on the output page of a shortened sliding window asked the same question. The release was refused
// under it, and every later step of the conversation with it.
test('release cancels the lost-links question over the output page of its own node',async()=>{
 const f=fixture('conflict',null,true,'msgbox','output_mapping'),proof=await f.run();
 assert.equal(proof.cleanup.wizard_closed,true);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
for(const fault of ['foreign-node','other-question','foreign-control','busy'])test('the output page release keeps a foreign or uncertain dialog: '+fault,async()=>{
 const f=fixture('conflict',fault,true,'msgbox','output_mapping');await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});

// Hunt run 02a, 2026-12-27: a renaming step stopped while the small «column definition» dialog was open over the output
// page. The dialog hides the wizard's Close, so every release was refused and the whole unsaved draft was lost.
function columnEditorFixture(fault,stage='output_mapping'){
 let mode='editor',lastAction;const gestures=[],tid=stage==='input_mapping'?'EditTuneColumnDefForm':'EditColumnDefForm';
 const operation={id:'apply',action:{action_key:'node.apply',revision:'1'},deadline:10000,lastReceipt:{id:'apply:n236',action_key:'ui.act',operation_id:'apply:n236'},
  nodeApply:{node,pending:{phase:stage},request:{document_id:'doc',workflow_ref:workflow}},
  nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node}],links:[],foreign_links:[]})}};
 const port={direction:stage==='input_mapping'?'input':'output',port:0,native_index:0,port_guid:'port0',opening_operation_id:fault==='foreign-opening'?'other:n209':'apply:n209'};
 const state=()=>{
  const graph=mode==='graph',editor=mode==='editor',confirmation=mode==='confirmation';
  const close=button=>({ref:'ui-'+button,tid:tid+';btn'+(button==='apply'?'Apply':'Cancel'),signature:{dialog_ref:'ui-editor'},allowed_actions:['click',button+'_output_column'],
   column_close:{scope:'output',mode:button,root_ref:'ui-editor',wizard_root_ref:fault==='foreign-wizard'?'ui-other':'ui-wizard'}});
  return {origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
   prepared_node_context:{...node,node_id:fault==='foreign-node'?'other':'node',verified:true,surface:graph?'graph':'wizard',locked:false,
    ...(graph?{}:{[port.direction+'_port']:port})},
   wizard:graph?{status:'absent'}:{status:'observed',root_ref:'ui-wizard',root_tid:'W',stage,owner_context:{status:'unobserved'},
    ...(stage==='output_mapping'?{port_context:{status:'observed',kind:'output_data',node:{ref:'ui-node'},port:{ref:'ui-port'}}}:{}),
    ...(editor?{column_parameters:{status:fault==='ambiguous'?'ambiguous':'observed',root_tid:tid,root_ref:'ui-editor',portal_bound:true,selected_column:{status:'observed',name:'Price'}}}:{})},
   ui:{truncated:{elements:false,dialogs:false,masks:false},
    dialogs:editor?[{ref:fault==='foreign-dialog'?'ui-foreign':'ui-editor',identity:{anchor_tid:tid,path:[]}},...(fault==='second-dialog'?[{ref:'ui-foreign',title:'Ошибка'}]:[])]
     :confirmation?[{ref:'ui-dialog',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'}]:[],
    masks:confirmation?[{kind:'modal_background',ref:'ui-wizard'}]:fault==='busy'&&editor?[{kind:'busy',ref:'ui-wizard'}]:[],
    // The open editor is read as the sole root: the wizard's Close is not among its elements.
    elements:editor?[{ref:'ui-editor',tid,allowed_actions:[]},close('apply'),...(fault==='no-cancel'?[]:[close('cancel')])]
     :confirmation?[['yes','Да'],['no','Нет']].map(([name,label])=>({ref:'ui-'+name,tid:'msgbox;tlb;'+name,label,signature:{dialog_ref:'ui-dialog'},allowed_actions:['click',...(name==='yes'?['confirm_wizard_close']:[])]}))
     :graph?[]:[{ref:'ui-close',tid:'W;btnClose',allowed_actions:['click']}]}};
 };
 const channel=createNodeProcedure({operation,now:()=>1,wait:async()=>{},preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async e=>{if(e.phase==='node_step_prepared')lastAction=e.action;return structuredClone(e);},
  wrapMutation:(code,ref)=>({code,ref}),
  execute:async code=>{
   if(typeof code==='string')return {status:'SUCCEEDED',output:state()};
   gestures.push(lastAction);
   if(fault==='lost-reply')throw Error('Transport response lost');
   if(lastAction.verb==='cancel_output_column'){assert.equal(lastAction.ref,'ui-cancel');assert.equal(mode,'editor');mode=fault==='stays-open'?'editor':'wizard';}
   else if(lastAction.ref==='ui-close'){assert.equal(mode,'wizard');mode='confirmation';}
   else{assert.equal(lastAction.verb,'confirm_wizard_close');assert.equal(mode,'confirmation');mode='graph';}
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,effect_possible:true,output:state()};
  }});
 // The stopped step itself: its field had no visible point, so nothing was typed.
 const receipt={status:'NOT_APPLIED',action_key:'ui.act',operation_id:'apply:n236',phase:'preconditions',effect_possible:false,cleanup_complete:true,
  error:{code:'UI_REFERENCE_OBSCURED'},trace:[],output:state()};
 return {operation,gestures,run:()=>releasePendingNode({operation,channel,readReceipt:async()=>({state:'completed',receipt})})};
}
for(const stage of ['output_mapping','input_mapping'])test('release cancels the open column editor of its own '+stage+' page, then closes the wizard',async()=>{
 const f=columnEditorFixture(null,stage),proof=await f.run();
 assert.equal(proof.verified,true);assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,true);assert.equal(proof.node_context.surface,'graph');
 assert.deepEqual(f.gestures,[{verb:'cancel_output_column',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
for(const fault of ['foreign-dialog','second-dialog','ambiguous','foreign-wizard','foreign-node','foreign-opening','no-cancel','busy'])
test('release leaves a foreign or unproved dialog over the output page: '+fault,async()=>{
 const f=columnEditorFixture(fault);await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});
for(const fault of ['lost-reply','stays-open'])test('release sends one Cancel to the column editor and nothing after it: '+fault,async()=>{
 const f=columnEditorFixture(fault);await assert.rejects(f.run());assert.deepEqual(f.gestures,[{verb:'cancel_output_column',ref:'ui-cancel'}]);
});

// Hunt run 03b, 2026-12-27: Loginom's own error message stayed open over the calculator after a wrong formula. Every release was
// refused under it and the person was asked to close it by hand.
function errorMessageFixture(fault,box='msgbox'){
 let mode='message',lastAction;const gestures=[];
 const operation={id:'apply',action:{action_key:'node.apply',revision:'1'},deadline:10000,lastReceipt:{id:'apply:n61',action_key:'ui.act',operation_id:'apply:n61'},
  nodeApply:{node,pending:{phase:'configure'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'transform.calculator'}}},
  nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node}],links:[],foreign_links:[]})}};
 const button=(tid,ref,label)=>({ref,tid,label,signature:{dialog_ref:fault==='foreign-control'?'ui-other':'ui-dialog'},allowed_actions:['click',...(ref==='ui-yes'?['confirm_wizard_close']:[])]});
 const state=()=>{
  const graph=mode==='graph',message=mode==='message',confirmation=mode==='confirmation';
  return {origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
   prepared_node_context:{...node,node_id:fault==='foreign-node'?'other':'node',verified:true,surface:graph?'graph':'wizard',locked:false},
   wizard:graph?{status:'absent'}:{status:'observed',root_ref:'ui-wizard',root_tid:'W',stage:'calculator',owner_context:{status:'observed',node:{tid:'saved-node'},path:['package','workflow','node','settings']}},
   ui:{truncated:{elements:false,dialogs:false,masks:false},
    dialogs:message?[{ref:'ui-dialog',title:'Loginom 7.4.2',text:'Loginom 7.4.2 Настройка прервана',identity:{anchor_tid:box,path:[]},...(fault==='not-native'?{}:{native_error:true})},
      ...(fault==='second-dialog'?[{ref:'ui-second',title:'Ошибка'}]:[])]
     :confirmation?[{ref:'ui-dialog',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'}]:[],
    masks:message&&fault==='busy'?[{kind:'busy',ref:'ui-wizard'}]:confirmation?[{kind:'modal_background',ref:'ui-wizard'}]:[],
    elements:message?[button(box+';tlb;ok','ui-ok',fault==='other-label'?'Удалить':'OK'),...(fault==='question'?[button(box+';tlb;yes','ui-yes','Да')]:[])]
     :confirmation?[button('msgbox;tlb;yes','ui-yes','Да'),button('msgbox;tlb;no','ui-no','Нет')]:graph?[]:[{ref:'ui-close',tid:'W;btnClose',allowed_actions:['click']}]}};
 };
 const channel=createNodeProcedure({operation,now:()=>1,wait:async()=>{},preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async e=>{if(e.phase==='node_step_prepared')lastAction=e.action;return structuredClone(e);},
  wrapMutation:(code,ref)=>({code,ref}),
  execute:async code=>{
   if(typeof code==='string')return {status:'SUCCEEDED',output:state()};
   gestures.push(lastAction);
   if(fault==='lost-reply')throw Error('Transport response lost');
   if(lastAction.ref==='ui-ok'){assert.equal(mode,'message');mode='wizard';}
   else if(lastAction.ref==='ui-close'){assert.equal(mode,'wizard');mode='confirmation';}
   else{assert.equal(lastAction.verb,'confirm_wizard_close');assert.equal(mode,'confirmation');mode='graph';}
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,effect_possible:true,output:state()};
  }});
 const receipt={status:'AMBIGUOUS',action_key:'ui.act',operation_id:'apply:n61',phase:'observing',effect_possible:true,cleanup_complete:true,error:{code:'UI_EPOCH_CHANGED'},
  trace:[{event:'ui_gesture_applied',verb:'click'}],output:state()};
 return {operation,gestures,run:()=>releasePendingNode({operation,channel,readReceipt:async()=>({state:'completed',receipt})})};
}
for(const box of ['msgbox','msgbox-1'])test('release dismisses the Loginom error message over its own wizard, then closes the wizard: '+box,async()=>{
 const f=errorMessageFixture(null,box),proof=await f.run();
 assert.equal(proof.verified,true);assert.equal(proof.cleanup.wizard_closed,true);assert.equal(proof.node_context.surface,'graph');
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-ok'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
for(const fault of ['not-native','second-dialog','question','other-label','foreign-control','foreign-node','busy'])
test('release never answers a message box that is not a plain Loginom error: '+fault,async()=>{
 const f=errorMessageFixture(fault);await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});
test('a lost reply after dismissing the Loginom error message stops the release',async()=>{
 const f=errorMessageFixture('lost-reply');await assert.rejects(f.run());assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-ok'}]);
});

// Hunt run 12d, 2026-12-27: the question of a Join stayed open over the scheme. Its settings were opened in the phase «finish», and
// only the opening of an import or of a variables calculator was released.
for(const [type,phase] of [['transform.join_data','finish'],['transform.calculator','open'],['transform.group_data','configure']])
for(const fault of [null,'answered-late','refused-answer','foreign-node','foreign-dialog','other-question','busy','changed-path','foreign-control','unknown-receipt','foreign-receipt','unsettled','other-gesture','lost-reply'])
test(type+' release answers No to the deactivation question of its own opening in the phase '+phase+': '+fault,async()=>{
 const operation={id:'again',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase},request:{document_id:'doc',workflow_ref:workflow,target:{type}}}};
 const f=stoppedImportOpen(operation,fault);
 // The opening saw the question and the work was stopped before the answer, or the answer was refused before its gesture.
 if(fault==='answered-late')Object.assign(f.receipt,{status:'SUCCEEDED',error:null});
 if(fault==='refused-answer')Object.assign(f.receipt,{status:'NOT_APPLIED',effect_possible:false,phase:'preconditions',error:{code:'UI_EPOCH_CHANGED'},trace:[]});
 if([null,'answered-late','refused-answer'].includes(fault)){
  const proof=await f.run();assert.equal(proof.cleanup_complete,true);assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-cancel'}]);assert.equal(proof.node_context.surface,'graph');
 }else{await assert.rejects(f.run());assert.equal(f.gestures.length,fault==='lost-reply'?1:0);}
});
for(const text of ['Узел "Условия клиента" не существует','Нет способа отобразить "Условия клиента.Настройка"','Конфигурация узла изменилась'])
test('release closes the notice that Loginom shows instead of the settings: '+text,async()=>{
 const operation={id:'again',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase:'finish'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'transform.join_data'}}}};
 const f=stoppedImportOpen(operation,null,{notice:text}),proof=await f.run();
 assert.equal(proof.cleanup_complete,true);assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-ok'}]);
});
for(const [text,buttons] of [['Пакет Package1 был закрыт из диспетчера',{ok:'OK'}],['Конфигурация узла изменилась',{ok:'OK',cancel:'Отмена'}],['Сеанс потерян. Восстановить сессию?',{yes:'Восстановить',no:'Закрыть'}]])
test('release leaves another message of the shared box and names it by its words: '+text,async()=>{
 const operation={id:'again',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase:'finish'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'transform.join_data'}}}};
 const f=stoppedImportOpen(operation,null,{notice:text,buttons}),labels=Object.values(buttons);
 await assert.rejects(f.run(),error=>{
  for(const said of [error.message,error.userAction]){assert.ok(said.includes('«'+text+'»'),said);for(const label of labels)assert.ok(said.includes('«'+label+'»'),said);}
  return true;
 });
 assert.deepEqual(f.gestures,[]);
 const saved=f.events.find(e=>e.phase==='node_blocking_window_native');
 assert.equal(saved.snapshot.windows[0].text,text);assert.deepEqual(saved.snapshot.windows[0].buttons,labels);
});

// Live 2026-12-27: after No Loginom shows the scheme but leaves «node > Настройка» in the path, and no later step knows its workflow.
for(const leftover of ['asked','person'])for(const fault of [null,'back-only','hidden-crumb'])
test('release returns the path to the scenario after the unopened settings: '+leftover+' '+fault,async()=>{
 const operation={id:'again',deadline:10000,action:{action_key:'node.apply',revision:'1'},nodeApply:{node,pending:{phase:'finish'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'transform.join_data'}}}};
 const f=stoppedImportOpen(operation,fault,{leftover}),answer=leftover==='asked'?[{verb:'click',ref:'ui-cancel'}]:[];
 if(fault==='hidden-crumb'){await assert.rejects(f.run(),error=>/«Scenario»/.test(error.userAction));assert.deepEqual(f.gestures,answer);return;}
 const proof=await f.run();assert.equal(proof.cleanup_complete,true);assert.deepEqual(f.gestures,[...answer,{verb:'click',ref:fault==='back-only'?'ui-back':'ui-scenario'}]);
});
