import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {withBrowserReceipt} from '../lib/executor.mjs';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {releasePendingNode} from '../lib/node-pending-release.mjs';
import {node,workflow,request,fixture} from './support/node-pending-release-fixture.mjs';

// Hunt run 04a, 2026-12-27: the name field of a new expression lost the focus while it was typed. The small expression
// editor stayed open over the Calculator and hid its Close, so every release was refused.
function expressionEditorFixture(fault,window='editor'){
 let mode=window,lastAction;const gestures=[],tid='W;ExprDataEditForm';
 const operation={id:'apply',action:{action_key:'node.apply',revision:'1'},deadline:10000,lastReceipt:{id:'apply:n104',action_key:'ui.act',operation_id:'apply:n104'},
  nodeApply:{node,pending:{phase:'configure'},request:{document_id:'doc',workflow_ref:workflow}},
  nodeTargetAdapter:{observe:async()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node}],links:[],foreign_links:[]})}};
 const row={status:'observed',row_ref:'ui-row',name:'Expr6',label:'Выражение6',type_label:'Вещественный'};
 const state=()=>{
  const graph=mode==='graph',editor=mode==='editor',preview=mode==='preview',confirmation=mode==='confirmation';
  const close=button=>({ref:'ui-'+button,tid:tid+';btn'+(button==='apply'?'Apply':'Cancel'),signature:{dialog_ref:'ui-editor'},allowed_actions:['click',button+'_expression_parameters'],
   ['expression_'+button]:{root_ref:'ui-editor',wizard_root_ref:fault==='foreign-wizard'?'ui-other':'ui-wizard'}});
  return {origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
   prepared_node_context:{...node,...(fault==='foreign-node'?{node_id:'other'}:{}),verified:true,surface:graph?'graph':'wizard',locked:false},
   wizard:graph?{status:'absent'}:{status:'observed',root_ref:'ui-wizard',root_tid:'W',stage:'calculator',owner_context:{status:'observed',node:{tid:'owner'}},expression_selection:row,
    ...(editor?{expression_parameters:{status:'observed',root_ref:'ui-editor',selected_expression:{ref:'ui-name',tid:'W;CalcDataWizard;colExpressionName_Expr6',label:'Expr6'},fields:{name:{value:'A'}}}}:{}),
    calculator_preview:preview?{status:'observed',root_ref:fault==='foreign-preview'?'ui-other':'ui-preview',root_tid:'W;CalcPreviewForm',errors:[]}:{status:'absent'}},
   ui:{truncated:{elements:false,dialogs:false,masks:false},
    dialogs:editor?[{ref:'ui-editor',identity:{anchor_tid:tid,path:[]}},...(fault==='second-dialog'?[{ref:'ui-prompt',identity:{anchor_tid:null,path:[1,6]}}]:[])]
     :preview?[{ref:'ui-preview',identity:{anchor_tid:'W;CalcPreviewForm',path:[]}}]
     :confirmation?[{ref:'ui-dialog',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'}]:[],
    masks:editor||preview||confirmation?[{kind:'modal_background',ref:'ui-wizard',target_tid:'W',dialog_ref:null}]:[],
    elements:editor?[{ref:'ui-editor',tid,allowed_actions:[]},close('apply'),...(fault==='no-cancel'?[]:[close('cancel')])]
     :preview?[{ref:'ui-preview-close',tid:'W;CalcPreviewForm;p.h;close',signature:{dialog_ref:'ui-preview'},allowed_actions:['click']}]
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
   if(lastAction.verb==='cancel_expression_parameters'){assert.equal(lastAction.ref,'ui-cancel');assert.equal(mode,'editor');if(fault!=='stays-open')mode='wizard';
    if(['redrawn-row','stays-open'].includes(fault))return {status:'AMBIGUOUS',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,effect_possible:true,output:state(),
     error:{code:'EXPRESSION_CANCEL_NOT_CONFIRMED',message:'Expression row did not confirm name, label and type after closing parameters'}};}
   else if(lastAction.ref==='ui-preview-close'){assert.equal(mode,'preview');mode='wizard';}
   else if(lastAction.ref==='ui-close'){assert.equal(mode,'wizard');mode='confirmation';}
   else{assert.equal(lastAction.verb,'confirm_wizard_close');assert.equal(mode,'confirmation');mode='graph';}
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,effect_possible:true,output:state()};
  }});
 const receipt={status:'AMBIGUOUS',action_key:'ui.act',operation_id:'apply:n104',phase:'applying',effect_possible:true,cleanup_complete:true,
  error:{code:'WIZARD_FIELD_CHANGED',message:'Wizard field lost focus before edit completion'},trace:[],output:state()};
 return {operation,gestures,run:()=>releasePendingNode({operation,channel,readReceipt:async()=>({state:'completed',receipt})})};
}
// Live: Loginom redraws the row of the expression after Cancel, so the gesture itself is not confirmed although the editor is closed.
for(const fault of [null,'redrawn-row'])test('release cancels the open expression editor of its own Calculator, then closes the wizard: '+fault,async()=>{
 const f=expressionEditorFixture(fault),proof=await f.run();
 assert.equal(proof.verified,true);assert.equal(proof.cleanup.wizard_closed,true);assert.equal(proof.node_context.surface,'graph');
 assert.deepEqual(f.gestures,[{verb:'cancel_expression_parameters',ref:'ui-cancel'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
test('release sends one Cancel to an expression editor that stays open',async()=>{
 const f=expressionEditorFixture('stays-open');await assert.rejects(f.run());assert.deepEqual(f.gestures,[{verb:'cancel_expression_parameters',ref:'ui-cancel'}]);
});
for(const fault of ['second-dialog','foreign-wizard','foreign-node','no-cancel'])test('release leaves an unproved expression editor: '+fault,async()=>{
 const f=expressionEditorFixture(fault);await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});

// Run 09a: the step stopped right after it had opened the preview of its formulas. The window hides Close as the editor does.
test('release closes the open formula preview of its own Calculator, then the wizard',async()=>{
 const f=expressionEditorFixture(null,'preview'),proof=await f.run();
 assert.equal(proof.cleanup.wizard_closed,true);assert.equal(proof.node_context.surface,'graph');
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-preview-close'},{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
});
test('release leaves a preview window that is not of its own Calculator',async()=>{
 const f=expressionEditorFixture('foreign-preview','preview');await assert.rejects(f.run());assert.deepEqual(f.gestures,[]);
});

// The step stopped at a refused gesture, and Loginom redrew the wizard afterwards: its snapshot no longer matches.
function stoppedAtField({personTouched,draft='wizard_structure'}={}) {
 const type='transform.calculator',state={open:true,gestures:[]};
 const surface=()=>state.open?{wizard:{status:'observed',root_ref:'ui-w',root_tid:'W',stage:'calculator',owner_context:{status:'observed',node:{tid:'owner'}}},
   prepared_node_context:{...node,verified:true,surface:'wizard'},ui:{elements:[{tid:'W;btnClose',ref:'ui-close',allowed_actions:['click']}],dialogs:[],masks:[]}}
  :{wizard:{status:'absent'},prepared_node_context:{...node,verified:true,surface:'graph',locked:false},ui:{elements:[],dialogs:[],masks:[]}};
 const channel={observe:async({ready})=>{const s=surface();assert.ok(ready(s));return s;},
  perform:async({resolve,initialObservation})=>{state.gestures.push(resolve(initialObservation));state.open=false;}};
 const refused={status:'AMBIGUOUS',action_key:'ui.act',action_revision:'1',operation_id:'apply:n1',phase:'applying',effect_possible:true,cleanup_complete:true,output:{},trace:[],
  error:{code:'WIZARD_FIELD_CHANGED',message:'Wizard field lost focus before edit completion'}},page={};
 const f=fixture({type,retainedWorkspace:{origin:'http://test',pathname:'/app',expectedBuild:'7.4.2',sessionId:'session'},personTouched,
  execute:async code=>code.includes("action_key:'workspace.step'")
   ?{status:'SUCCEEDED',action_key:'workspace.step',action_revision:'1',phase:'observed',effect_possible:false,error:null,trace:[],output:{draft}}
   :vm.runInNewContext('('+code+')')(page),
  release:()=>releasePendingNode({operation:f.context().operation,channel,readReceipt:f.context().readReceipt})});
 f.handler.modes=['expression'];
 f.handler.configure=async()=>{
  const {execute,receiptOptions}=f.context();
  const receipt=await execute(withBrowserReceipt('('+JSON.stringify(refused)+')',{...receiptOptions('apply:n1','ui.act','signature'),operation_id:'apply:n1'}));
  throw Object.assign(Error(receipt.error.message),{receipt});
 };
 return {f,state,async stop(){
  f.runtime.startNodeApply({...request(),mode:'expression',target:{...request().target,type}});
  const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.equal(outcome.status,'AMBIGUOUS');assert.equal(outcome.output.pending_phase,'configure');assert.match(outcome.error.message,/lost focus/);
 },inspect:async()=>(await f.runtime.inspect({operationId:'apply'})).output,
 recover:id=>f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:id})};
}
for(const draft of ['wizard_structure','snapshot_unavailable','snapshot_missing'])test('the inspection offers to release the agent\'s own draft in a window nobody touched: '+draft,async()=>{
 const since=[],t=stoppedAtField({draft,personTouched:async time=>{since.push(time);return false;}}),before=Date.now();
 await t.stop();
 const inspected=await t.inspect();
 assert.deepEqual(inspected.recovery_options,['abandon_operation']);assert.equal(inspected.retained_draft_check,undefined);
 assert.equal(inspected.next_steps[0].tool,'dock_operation_recover');assert.ok(since.every(time=>time>=before));
 const released=await t.recover('release');
 assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));
 assert.equal(released.output.original_outcome.output.configuration.status,'discarded');
 assert.deepEqual(t.state.gestures,[{verb:'click',ref:'ui-close'}]);assert.equal(t.f.runtime.hasUnsettledWork(),false);
});
for(const touched of [true,undefined])test('a changed draft stays the person\'s when the window was touched or that is unknown: '+touched,async()=>{
 const t=stoppedAtField({personTouched:async()=>touched});await t.stop();
 const inspected=await t.inspect();
 assert.deepEqual(inspected.recovery_options,[]);assert.deepEqual(inspected.retained_draft_check,{status:'changed',check:'wizard_structure'});
 await assert.rejects(t.recover('release'),/save or discard/);
 assert.deepEqual(t.state.gestures,[]);assert.equal(t.f.runtime.hasUnsettledWork(),true);
});
test('a person who comes to the window after the inspection keeps the draft',async()=>{
 let touched=false;const t=stoppedAtField({personTouched:async()=>touched});await t.stop();
 assert.deepEqual((await t.inspect()).recovery_options,['abandon_operation']);
 touched=true;
 await assert.rejects(t.recover('release'),/save or discard/);
 assert.deepEqual(t.state.gestures,[]);assert.deepEqual((await t.inspect()).recovery_options,[]);
});
