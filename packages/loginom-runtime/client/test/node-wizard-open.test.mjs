import test from 'node:test';
import assert from 'node:assert/strict';
import {finishJavascriptWizardOpening} from '../lib/javascript-owned-opening.mjs';
import {wizardOpenBinding,boundWizardDeactivationConfirmation,openPreparedWizard} from '../lib/node-wizard-open.mjs';
import {makeWorkspaceUiCode} from '../lib/workspace-ui.mjs';
import {workspaceUiCapability} from '../lib/workspace-ui.mjs';
import vm from 'node:vm';
import {runInContext} from 'node:vm';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {readPreparedNodeContext} from '../lib/node-context.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {createTabularTransformNodeSupport} from '../lib/calculator-node.mjs';
import {createTreeNodeSupport,treeConfigurationReadback} from '../lib/tree-node.mjs';
import {closePreparedWizard} from '../lib/node-wizard-close.mjs';
import {TREE_LABEL_SEPARATOR_REQUIRES_COMPOSITE,validateTreeParameters} from '../lib/tree-parameters.mjs';
import {scriptGraphFixture,clone,build,origin} from './support/workspace-ui-fixture.mjs';
import {edges,graphEdgeFixture} from './support/graph-edge-fixture.mjs';

// A long source caption overflows into a hidden native pending breadcrumb.
const hiddenPendingSources=[
 {name:'variables calculator',icon:'calcvariables',label:'Params',wizard:'CalcVariablesWizard;btnAddExpr',stage:'variables_calculator'},
 {name:'text import',icon:'importtextfile',label:'Import',wizard:'ImportTextFilePreviewWizard;edtFileName',stage:'text_import_file'},
 {name:'excel import',icon:'importexcelfile',label:'Book',wizard:'ImportExcelFilePreviewWizard;edtFileName',stage:'excel_import_file'},
 // Hunt run 12d, 2026-12-27: deep in a submodel the crumb of a Join was cut off too. Its question was taken for an unknown window.
 {name:'join',icon:'joindata',label:'Terms',wizard:'JoinDataWizard;grdSourceColumns;tbl',stage:'join'},
 {name:'calculator',icon:'calcdata',label:'Debt',wizard:'CalcDataWizard;btnAddExpr',stage:'calculator'}];
for(const source of hiddenPendingSources)
for(const fault of [null,'node','document','workflow','native','component','label','hidden','icon','question','button','duplicate','parent'])
test(source.name+' hidden native pending breadcrumb uses the existing deactivation confirmation: '+fault,async()=>{
 const f=scriptGraphFixture(source.label,'bg-vendor-icon-'+source.icon),{page,body}=f;f.node.FGuid='node';
 const base='MF;TF-1;',panel=page.add('div',base+'NavigationBar;NavigationPanel');const path=[];let chain='',mode='graph',dialog,mask,crumb;
 for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']){
  chain+=(chain?'>':'')+label;const tid=base+'cnrNaviMode;b.s_'+chain;path.push({tid,label});const e=page.add('a',tid,label,undefined,panel);
  if(label==='Сценарий')page.add('span',null,'',undefined,e).attrs.class='maptree-icon-workflow';
 }
 const pending={tid:path.at(-1).tid+'>'+source.label,label:source.label};
 class ModelNodeTreeNode{};page.app.ModelNodeTreeNode=ModelNodeTreeNode;const native=new ModelNodeTreeNode();native.FGuid=fault==='native'?'foreign':'node';
 const workflow={};native.ParentNode=fault==='parent'?{}:workflow;
 page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>({Controller:{FController:f.model,Node:{data:{node:mode==='wizard'?native:workflow}}}});
 const reader=async()=>({verified:true,document_id:fault==='document'&&mode!=='graph'?'other':'doc',workflow_id:fault==='workflow'&&mode!=='graph'?'other':'flow',node_id:fault==='node'&&mode!=='graph'?'other':'node',
  surface:mode==='wizard'?'wizard':'graph',tid:base+(mode==='wizard'?'WizrdMCF':'Graph;'+source.label),locked:false,...(mode==='question'?{pending_wizard_node:pending}:{})});
 page.execute=async options=>clone(await vm.runInContext('('+workspaceUiCapability.toString()+')',page.context)(page,{expected_build:build,expected_origin:origin,kind:'workspace-ui',prepared_node_context:{document_id:'doc',node:{node_id:'node'},workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',navigation_path:path}},...options},reader));
 const initial=await page.observe(),settings=initial.ui.elements.find(e=>e.wizard_open),binding=wizardOpenBinding(initial),click=page.mouse.click;
 page.mouse.click=async(...args)=>{await click(...args);
  if(mode==='graph'){
   mode='question';crumb=page.add('a',pending.tid,fault==='label'?'Other':source.label,undefined,panel);crumb.style.display='none';crumb.id='pending-source';if(fault==='hidden')crumb.attrs.hidden='';page.add('span',null,'',undefined,crumb).attrs.class='bg-vendor-icon-'+(fault==='icon'?'sorting':source.icon);
   page.context.Ext={getCmp:id=>id===crumb.id&&fault!=='component'?{el:{dom:crumb},_node:{data:{node:native}}}:null};
   mask=page.add('div','MF;TF-1','Загрузка');mask.attrs.class='bg-mask-message';
   dialog=page.add('div',null,'',{x:400,y:200,width:500,height:260});dialog.attrs.class='x-window x-message-box';page.add('h1',null,'Loginom '+build,undefined,dialog).attrs.role='heading';
   page.add('span',null,fault==='question'?'Удалить пакет?':'Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?',undefined,dialog);
   let x=420;for(const [id,label] of Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'})){page.add('a','msgbox;tlb;'+id,fault==='button'&&id==='yes'?'Продолжить':label,{x,y:350,width:110,height:30},dialog);x+=125;}
   if(fault==='duplicate')page.add('a','msgbox;tlb;yes','Да',{x:420,y:390,width:80,height:30},dialog);
  }else{
   assert.equal(mode,'question');mode='wizard';dialog.remove();mask.remove();body.parentElement.remove();
   const wizard=page.add('div',base+'WizrdMCF');page.add('button',base+'WizrdMCF;'+source.wizard,'',undefined,wizard);
   const settings=page.add('a',pending.tid+'>Настройка','Настройка',undefined,panel);page.add('span',null,'',undefined,settings).attrs.class='maptree-icon-wizard';
  }
 };
 const opened=await page.execute({mode:'act',operation_id:'begin',action:{verb:'begin_wizard',ref:settings.ref},snapshot:initial});
 assert.equal(opened.status,fault?'AMBIGUOUS':'SUCCEEDED',String(fault)+JSON.stringify({error:opened.error,pending:opened.output.wizard_pending_owner,navigation:opened.output.workflow_navigation}));assert.equal(page.events.filter(e=>e==='click').length,1);
 if(fault==='question')assert.match(opened.error.message,/Loginom shows: «.*Удалить пакет\?/);
 if(!fault){
  const s=opened.output,yes=s.ui.elements.find(e=>e.tid==='msgbox;tlb;yes');assert.ok(yes.wizard_deactivation_confirmation);assert.ok(yes.allowed_actions.includes('confirm_wizard_deactivation'));s.node_wizard_confirmation=binding;
  const confirmed=await page.execute({mode:'act',operation_id:'confirm',action:{verb:'confirm_wizard_deactivation',ref:yes.ref},snapshot:s});
  assert.equal(confirmed.status,'SUCCEEDED',JSON.stringify(confirmed.error));assert.equal(confirmed.output.wizard.stage,source.stage);assert.equal(page.events.filter(e=>e==='click').length,2);
 }
});
const fixture=(box='msgbox')=>{
 const node={verified:true,surface:'graph',document_id:'doc',workflow_id:'flow',node_id:'node',tid:'MF;TF-1;Graph;Import'};
 const path=[{tid:'flow',label:'Scenario'}];
 const state={loginom_build:'7.4.2',prepared_node_context:node,wizard:{status:'absent'},navigation_context:{status:'observed',path},
  ui:{masks:[],dialogs:[],elements:[{tid:node.tid+';Setting',allowed_actions:['begin_wizard'],wizard_open:{node:{node_label:'Import',part:'settings'},workflow_path:path}}]}};
 const binding=wizardOpenBinding(state);
 state.wizard_pending_owner={status:'observed',node:{tid:'flow>Import'},path:[...path,{tid:'flow>Import',label:'Import'},{tid:'flow>Import>Settings',label:'Settings'}]};
 state.ui.dialogs=[{ref:'question',title:'Loginom 7.4.2',text:'Loginom 7.4.2 Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет'}];
 state.ui.elements=Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).map(([id,label])=>({tid:box+';tlb;'+id,ref:'ui-'+id,label,signature:{dialog_ref:'question'},allowed_actions:['click']}));
 return {state,binding};
};
test('deactivation requires the exact prepared graph, workflow, question and three button meanings',()=>{
 const {state,binding}=fixture();assert.equal(boundWizardDeactivationConfirmation(state,binding),true);
 for(const change of [s=>s.prepared_node_context.node_id='foreign',s=>s.prepared_node_context.surface='wizard',
  s=>s.wizard_pending_owner.path=[],s=>s.ui.dialogs[0].text='Закрыть мастер?',s=>s.ui.dialogs[0].title='Восстановление сессии',
  s=>s.ui.elements[0].label='Да, больше не спрашивать',s=>s.ui.elements[0].signature.dialog_ref='foreign',
  s=>s.ui.elements.pop(),s=>s.ui.elements[0].allowed_actions=[],s=>s.ui.dialogs.push({...s.ui.dialogs[0]}),
  s=>s.ui.masks.push({kind:'busy',ref:'question'})]) {
  const bad=structuredClone(state);change(bad);assert.equal(boundWizardDeactivationConfirmation(bad,binding),false);
 }
});

test('receipted variables calculator cleanup tolerates only its exact pending overflow crumb becoming observable',()=>{
 const {state}=fixture();Object.assign(state,{origin:'https://app.loginom.ai/',active_tab_ref:'tab',workflow_ref:{prefix:'MF;TF-1'},dom_epoch:{document:'browser'}});
 const n=state.prepared_node_context;n.locked=false;n.pending_wizard_node={tid:'flow>Import',label:'Import'};
 const path=[{tid:'flow',label:'Scenario'}];state.workflow_navigation={status:'observed',path,current_path:path};
 const binding={kind:'deactivation',release_opening:{node:structuredClone(n),workflow_ref:state.workflow_ref,document:'browser',origin:state.origin,build:state.loginom_build,active_tab_ref:'tab',navigation:structuredClone(state.workflow_navigation),dialog:structuredClone(state.ui.dialogs[0]),native_pending_overflow:true}};
 state.workflow_navigation.current_path=[...path,n.pending_wizard_node];assert.equal(boundWizardDeactivationConfirmation(state,binding),true);
 for(const change of [s=>s.workflow_navigation.current_path.at(-1).label='Other',s=>s.workflow_navigation.current_path.push({tid:'other'}),s=>s.workflow_navigation.path=undefined,s=>s.dom_epoch.document='other',s=>s.prepared_node_context.node_id='other',s=>s.ui.elements[0].signature.dialog_ref='other']){
  const bad=structuredClone(state);change(bad);assert.equal(boundWizardDeactivationConfirmation(bad,binding),false);
 }
 const unflagged=structuredClone(binding);delete unflagged.release_opening.native_pending_overflow;assert.equal(boundWizardDeactivationConfirmation(state,unflagged),false);
});
test('question discovery cannot replace button verification',()=>{
 const {state,binding}=fixture();state.ui.elements=[];
 assert.equal(boundWizardDeactivationConfirmation(state,binding,false),true);
 assert.equal(boundWizardDeactivationConfirmation(state,binding),false);
});
test('settings opening requires one control of the prepared graph node',()=>{
 const {state}=fixture();assert.throws(()=>wizardOpenBinding(state));
});

test('tree separator refusal proves inactivity only from the native Run button for the sole selected node',async t=>{
 const cases=[
  {name:'prepared node alone',select:own=>[own],mode:'execute'},
  {name:'prepared node and another cell',select:(own,other)=>[own,other]},
  {name:'active node with owner-bound deactivation prompt',select:own=>[own],mode:'deactivate',deactivation:true},
 ];
 for(const {name,select,mode,deactivation=false} of cases)await t.test(name,async()=>{
  const {state}=fixture(),f=scriptGraphFixture('Import','bg-vendor-icon-treetotable'),{page}=f;
  const context=state.prepared_node_context;
  context.locked=false;
  f.node.FGuid=context.node_id;
  const otherTid='MF;TF-1;Graph;Other';
  page.add('g',otherTid);
  f.model.FDiagram.FmxGraph.getSelectionCells=()=>select(f.node.FCell,f.byTid.get(otherTid).FCell);
  const runTid='MF;TF-1;ModelForm;btnToggleActivateCurrent';
  const button=page.add('button',runTid,'',{x:400,y:50,width:30,height:25});
  button.id='run-button';
  button.attrs['data-qtip']=mode==='deactivate'?'Деактивировать узел':'Выполнить узел (F9)';
  page.add('span',null,'',{x:405,y:55,width:10,height:10},button).attrs.class=mode==='deactivate'?'bg-icon-stop':'bg-icon-run_current';
  page.context.Ext={getCmp:id=>id===button.id?{el:{dom:button},disabled:false,tooltip:'Выполнить узел'}:null};
  const observe=runInContext('('+workspaceUiCapability.toString()+')',page.context);
  const observation=await observe(page,{expected_build:build,expected_origin:origin,mode:'observe',
   prepared_node_context:{node:{node_id:context.node_id},workflow_ref:{navigation_path:[],prefix:'MF;TF-1'}}},async()=>context);
  assert.equal(observation.status,'SUCCEEDED');
  const run=clone(observation.output.ui.elements.find(e=>e.tid===runTid));
  assert.equal(run.graph_execution?.mode,mode);

  // Keep the wizard transition in the host fixture and carry over the browser's actual toolbar observation.
  const path=state.navigation_context.path;
  const question=structuredClone(state);
  question.ui.elements[0].ref='yes';
  state.ui={masks:[],dialogs:[],elements:[run,
   {ref:'settings',tid:context.tid+';Setting',allowed_actions:['begin_wizard'],wizard_open:{node:{node_label:'Import'},workflow_path:path}}]};
  delete state.wizard_pending_owner;
  const owner={tid:'flow>Import',label:'Import'},root='MF;TF-1;WizrdMCF';
  const wizard={...state,prepared_node_context:{...context,tid:root,surface:'wizard'},
   wizard:{status:'observed',root_ref:'wizard',root_tid:root,stage:'tree_table',owner_context:{status:'observed',node:owner,
    path:[...path,owner,{tid:owner.tid+'>Settings',label:'Settings'}]}},
   node_tree:{verified:true,composite_labels:false,label_separator:'.'},
   ui:{masks:[],dialogs:[],elements:[{ref:'close',tid:root+';btnClose',allowed_actions:['click']}]}};
  const gestures=[];
  let current=state;
  const channel={
   async observe({ready,condition}){assert.ok(ready(current),condition);return current;},
   async perform({resolve,ready,condition}){
    assert.ok(ready(current),condition);
    const action=resolve(current);
    gestures.push([action.verb,action.ref]);
    if(action.verb==='begin_wizard')current=deactivation?question:wizard;
    else if(action.verb==='confirm_wizard_deactivation')current=wizard;
    else current=state;
   },
  };
  const verified={verified:true,cleanup_complete:true,effect_possible:false};
  const createTransform=vm.runInNewContext('('+createTabularTransformNodeSupport.toString()+')',{
   calculatorConfigurationReadback:()=>{},calculatorParametersSchema:{},verified:value=>({...verified,...value}),
   createNodeProcedure:()=>channel,createNodeExecutionProcedure:()=>({prepare:async()=>{}}),openPreparedWizard,
  });
  const owned=s=>s.prepared_node_context?.verified&&s.prepared_node_context.surface==='wizard';
  const createTree=vm.runInNewContext('('+createTreeNodeSupport.toString()+')',{
   createTabularTransformNodeSupport:createTransform,treeToTableParametersSchema:{},validateTreeParameters,treeConfigurationReadback,
   owned,ready:s=>owned(s)&&s.node_tree?.verified,closePreparedWizard,TREE_LABEL_SEPARATOR_REQUIRES_COMPOSITE,
  });
  const support=createTree({}, {json:false}),operation={id:'tree-separator-open'};
  const node={document_id:context.document_id,workflow_id:context.workflow_id,node_id:context.node_id};
  const request={operation_id:operation.id,contract_revision:'1.0.0',document_id:node.document_id,
   workflow_ref:{workflow_id:node.workflow_id,tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:path},
   target:{kind:'existing',type:'trees.to_table',ref:node},mode:'selected_nodes',parameters:{label_separator:'_'},
   inputs:[],mappings:[],finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},
   budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000}};
  const {openWizard,configureCalculator}=support.nodeApplyDriverFactory({operation});
  const result=await applyNode({request,operation,handlers:support.nodeApplyHandlers,record:async event=>event,now:()=>1,drivers:{
   verifySource:async()=>verified,prepareTarget:async()=>({...verified,node}),mapPorts:async()=>verified,
   openWizard,configureCalculator,
   finish:async()=>assert.fail('Done must not run'),finishGraph:async()=>assert.fail('Graph finish must not run'),
  }});
  const inactive=mode==='execute';
  assert.deepEqual([result.status,result.effect_possible,result.cleanup_complete,result.pending_phase],
   [inactive?'NOT_APPLIED':'FAILED',!inactive,true,null]);
  assert.deepEqual(result.error,{code:'REQUEST_REJECTED',message:TREE_LABEL_SEPARATOR_REQUIRES_COMPOSITE});
  assert.deepEqual(gestures,[['begin_wizard','settings'],...(deactivation?[['confirm_wizard_deactivation','yes']]:[]),['click','close']]);
 });
});

for(const fault of [null,'node','component','path','owner TID','caption']){
 test('LAB-2082 host binds the Join design name to its exact automatic graph caption: '+fault,async()=>{
  const {state}=fixture();
  const graphNode=state.prepared_node_context;
  graphNode.tid='MF;TF-1;Graph;Левое';
  const path=state.navigation_context.path;
  state.ui={masks:[],dialogs:[],elements:[
   {ref:'settings',tid:graphNode.tid+';Setting',allowed_actions:['begin_wizard'],
    wizard_open:{node:{node_label:'Левое'},workflow_path:path}},
   {tid:graphNode.tid+';Label;Label',label:fault==='caption'?'Правое':'Левое',graph_node:{part:'label'},
    signature:{native_graph:{status:'non_script',icon:fault==='component'?'bg-vendor-icon-calcdata':'bg-vendor-icon-joindata'}}},
  ]};
  const after=structuredClone(state);
  after.prepared_node_context.surface='wizard';
  after.prepared_node_context.tid='MF;TF-1;WizrdMCF';
  if(fault==='node')after.prepared_node_context.node_id='foreign';
  const node={tid:fault==='owner TID'?'flow>Другой':'flow>Слияние',label:'Слияние'};
  const wizardPath=fault==='path'?[{tid:'other',label:'Another scenario'}]:path;
  after.wizard={status:'observed',stage:'join',owner_context:{status:'observed',node,
   path:[...wizardPath,node,{tid:node.tid+'>Настройка',label:'Настройка'}]}};
  let gestures=0;
  const channel={
   observe:async step=>{
    const current=gestures?after:state;
    assert.equal(step.ready(current),true);
    return current;
   },
   perform:async step=>{
    assert.equal(step.ready(state),true);
    assert.deepEqual(step.resolve(state),{verb:'begin_wizard',ref:'settings'});
    gestures++;
   },
  };
  if(fault)await assert.rejects(openPreparedWizard(channel),/Opened wizard owner differs/);
  else assert.equal((await openPreparedWizard(channel)).node_context.node_id,graphNode.node_id);
  assert.equal(gestures,1);
 });
}

test('deactivation gestures cannot run without a native prepared-node binding',()=>{
 for(const verb of ['begin_wizard','confirm_wizard_deactivation'])assert.throws(()=>
  makeWorkspaceUiCode({mode:'act',action:{verb,ref:'ui-question'}}),/prepared native node binding/);
});


test('wizard opening reconciles duplicate native keys through the exact prepared GUID and label',async()=>{
 for(const fault of [null,'node','document','workflow','label','path','receipt','receipt-owner']){
  const {state}=fixture();state.ui={masks:[],dialogs:[],elements:[
   {ref:'settings',tid:state.prepared_node_context.tid+';Setting',allowed_actions:['begin_wizard'],wizard_open:{node:{node_label:'Import@1'},workflow_path:[{tid:'flow',label:'Scenario'}]}},
   {tid:state.prepared_node_context.tid+';Label;Label',label:'Import',graph_node:{part:'label'}}]};
  const after=structuredClone(state);after.prepared_node_context.surface='wizard';
  after.wizard={status:'observed',root_ref:'wizard',owner_context:{status:'observed',node:{tid:'flow>Import-3',label:'Import'},path:[{tid:'flow',label:'Scenario'},{tid:'flow>Import-3',label:'Import'},{tid:'flow>Import-3>Settings',label:'Settings'}]}};
  if(['node','document','workflow'].includes(fault))after.prepared_node_context[fault+'_id']='foreign';
  if(fault==='receipt-owner')after.prepared_node_context.node_id='foreign';
  if(fault==='label')after.wizard.owner_context.node.label='Foreign';if(fault==='path')after.wizard.owner_context.path[0].tid='foreign';
  let opened=false,gestures=0,observations=0;
  const channel={observe:async options=>{
   observations++;const current=opened?after:state;
   assert.ok(options.ready(current));return current;
  },perform:async()=>{
   opened=true;gestures++;
   if(fault?.startsWith('receipt'))return {status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',
    cleanup_complete:true,output:{...after,gesture_applied:true},trace:[{event:'wizard_open_verified',settings_applied:false,
     wizard_root_ref:after.wizard.root_ref,owner_node:after.wizard.owner_context.node,workflow_path:state.navigation_context.path}]};
  }};
  if(fault&&fault!=='receipt')await assert.rejects(openPreparedWizard(channel),/owner differs/);
  else assert.equal((await openPreparedWizard(channel)).verified,true);
  assert.equal(gestures,1);
  assert.equal(observations,fault?.startsWith('receipt')?1:2,
   'the receipted wizard is already observed; otherwise take one post-open observation');
 }
});

test('duplicate deactivation breadcrumb requires native pending owner binding, never label alone',()=>{
 const {state,binding}=fixture();binding.opening.node.node_label='Import@1';
 state.wizard_pending_owner.node={tid:'flow>Import-3',label:'Import'};
 assert.equal(boundWizardDeactivationConfirmation(state,binding),false);
 state.prepared_node_context.pending_wizard_node={tid:'flow>Import-3',label:'Import'};
 assert.equal(boundWizardDeactivationConfirmation(state,binding),true);
 for(const fault of ['tid','label','node','document','workflow']){
  const bad=structuredClone(state);
  if(['tid','label'].includes(fault))bad.prepared_node_context.pending_wizard_node[fault]='foreign';
  else bad.prepared_node_context[fault+'_id']='foreign';
  assert.equal(boundWizardDeactivationConfirmation(bad,binding),false,fault);
 }
});

for(const fault of [null,'unconfirmed','foreign','mask'])test('reopen after Import schema inspection restores the prepared selection: '+fault,async()=>{
 const {state}=fixture(),node=state.prepared_node_context;
 state.wizard_pending_owner={status:'unobserved'};
 state.ui={dialogs:[],masks:[],elements:[
  {ref:'body',tid:node.tid,graph_node:{part:'body'},allowed_actions:['click'],interaction:{state:'point_observed'}},
  {tid:node.tid+';Label;Label',label:'Import',graph_node:{part:'label'}}]};
 const selected=structuredClone(state);
 selected.ui.elements.push({ref:'settings',tid:node.tid+';Setting',allowed_actions:['begin_wizard'],
  wizard_open:{node:{node_label:'Import'},workflow_path:[{tid:'flow',label:'Scenario'}]}});
 const opened=structuredClone(selected);opened.prepared_node_context.surface='wizard';
 opened.wizard={status:'observed',owner_context:{status:'observed',node:{tid:'flow>Import',label:'Import'},
  path:[{tid:'flow',label:'Scenario'},{tid:'flow>Import',label:'Import'},{tid:'flow>Import>Settings',label:'Settings'}]}};
 if(fault==='mask')state.ui.masks=[{kind:'busy'}];
 const gestures=[];let current=state;
 const channel={observe:async options=>{
  assert.ok(options.ready(current),options.condition);return structuredClone(current);
 },perform:async options=>{
  const fresh=structuredClone(current);
  if(fault==='foreign')fresh.prepared_node_context.node_id='foreign';
  assert.ok(options.ready(fresh),options.condition);
  const action=options.resolve(fresh);gestures.push(action);
  if(fault==='unconfirmed')throw Error('unconfirmed selection');
  current=action.verb==='click'?selected:opened;
 }};
 if(fault)await assert.rejects(openPreparedWizard(channel));
 else {
  assert.equal((await openPreparedWizard(channel)).verified,true);
  assert.deepEqual(gestures,[{verb:'click',ref:'body'},{verb:'begin_wizard',ref:'settings'}]);
 }
 if(fault==='unconfirmed')assert.deepEqual(gestures,[{verb:'click',ref:'body'}]);
if(['foreign','mask'].includes(fault))assert.deepEqual(gestures,[]);
});

function lateBodyReplacement(fault) {
 const {state}=fixture(),node=state.prepared_node_context;
 node.locked=false;
 Object.assign(state,{origin:'https://app.loginom.ai/',workflow_ref:{workflow_id:'flow'},
  graph_identity:{status:'observed',container_ref:'graph'},dom_epoch:{document:'doc',revision:1},scan:{complete:true}});
 state.wizard_pending_owner={status:'unobserved'};
 state.ui={dialogs:[],masks:[],truncated:{dialogs:false,masks:false},elements:[
  {ref:'old-body',tid:node.tid,scope:'graph',identity:{anchor_tid:node.tid,path:[]},signature:{tag:'g',native_graph:{node_id:'node'}},
   graph_node:{part:'body'},allowed_actions:['click'],interaction:{state:'point_observed'}}]};
 const fresh=structuredClone(state);fresh.ui.elements[0].ref='fresh-body';fresh.dom_epoch.revision++;
 const selected=structuredClone(fresh);
 selected.ui.elements.push({ref:'settings',tid:node.tid+';Setting',allowed_actions:['begin_wizard'],
  wizard_open:{node:{node_label:'Import'},workflow_path:[{tid:'flow',label:'Scenario'}]}});
 const opened=structuredClone(selected);opened.prepared_node_context.surface='wizard';
 opened.wizard={status:'observed',owner_context:{status:'observed',node:{tid:'flow>Import',label:'Import'},
  path:[{tid:'flow',label:'Scenario'},{tid:'flow>Import',label:'Import'},{tid:'flow>Import>Settings',label:'Settings'}]}};
 if(fault==='same-body')fresh.ui.elements[0].ref='old-body';
 if(fault==='foreign-guid')fresh.prepared_node_context.node_id='other';
 if(fault==='foreign-document')fresh.dom_epoch.document='other';
 if(fault==='foreign-workflow')fresh.workflow_ref.workflow_id='other';
 if(fault==='signature')fresh.ui.elements[0].signature.native_graph.node_id='other';
 if(fault==='label')fresh.ui.elements[0].graph_node.part='label';
 if(fault==='mask')fresh.ui.masks.push({kind:'busy'});
 if(fault==='dialog')fresh.ui.dialogs.push({});
 if(fault==='incomplete')fresh.scan.complete=false;
 if(fault==='locked')fresh.prepared_node_context.locked=true;
 if(fault==='covered')fresh.ui.elements[0].interaction.state='point_not_observed';
 if(fault==='duplicate')fresh.ui.elements.push({...fresh.ui.elements[0]});
 let current=state,clock=0,reads=0;
 const gestures=[],settingsTimeouts=[];
 const channel={now:()=>clock,observe:async options=>{
  if(options.condition==='prepared node settings available')settingsTimeouts.push(options.timeoutMs??15000);
  const deadline=clock+(options.timeoutMs??15000);
  do {
   if(gestures.length===1&&++reads>=3)current=fresh;
   if(options.ready(current))return structuredClone(current);
   clock+=200;
  } while(clock<deadline);
  throw Error('readiness timeout');
 },perform:async options=>{
  assert.ok(options.ready(current));const action=options.resolve(structuredClone(current));gestures.push(action);
  if(action.verb==='begin_wizard')current=opened;
  else if(gestures.length===1&&fault==='lost-reply')throw Error('transport reply lost');
  else if(gestures.length>1) {
   current=fault==='second-replacement'?structuredClone(fresh):selected;
   if(fault==='second-replacement')current.ui.elements[0].ref='third-body';
  }
  return {status:fault==='unknown'?'UNKNOWN':'SUCCEEDED',cleanup_complete:fault!=='cleanup',effect_possible:true};
 }};
 return {channel,gestures,settingsTimeouts};
}

test('settled selection followed by a late body replacement selects the fresh body and opens settings once',async()=>{
 const f=lateBodyReplacement();assert.equal((await openPreparedWizard(f.channel)).verified,true);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'old-body'},{verb:'click',ref:'fresh-body'},{verb:'begin_wizard',ref:'settings'}]);
 assert.ok(f.settingsTimeouts[1]<f.settingsTimeouts[0],'replacement must not reset the settings deadline');
});
for(const fault of ['same-body','foreign-guid','foreign-document','foreign-workflow','signature','label','mask','dialog',
 'incomplete','locked','covered','duplicate','lost-reply','unknown','cleanup','second-replacement'])
 test('late settings selection refuses unproved or repeated replacement: '+fault,async()=>{
  const f=lateBodyReplacement(fault);await assert.rejects(openPreparedWizard(f.channel));
  assert.deepEqual(f.gestures,fault==='second-replacement'?[{verb:'click',ref:'old-body'},{verb:'click',ref:'fresh-body'}]:[{verb:'click',ref:'old-body'}]);
 });

// Run 05c: the click before had already selected the node, and Loginom drew its controls while the second click was about to act.
test('a selection refused because the node is already selected opens the settings at once',async()=>{
 for(const [selected,foreign] of [[true,false],[false,false],[true,true]]){
  const f=graphEdgeFixture({x:700}),perform=f.channel.perform;let refused=0;
  f.channel.perform=async options=>{
   if(refused++)return perform(options);
   if(selected)await perform(options);
   const output=await f.channel.observe({condition:'page after the refusal',ready:()=>true});
   if(foreign)output.prepared_node_context.node_id='foreign';
   const receipt={status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,phase:'preconditions',trace:[],output,error:{code:'UI_REFERENCE_STALE',message:'Observed control is detached, hidden, disabled, or replaced'}};
   if(options.reached?.(output))return receipt;
   throw Object.assign(Error('refused'),{receipt});
  };
  if(selected&&!foreign)assert.equal((await openPreparedWizard(f.channel)).verified,true);else await assert.rejects(openPreparedWizard(f.channel),/refused/);
  assert.equal(f.calls.includes('begin_wizard ;Setting'),selected&&!foreign);
 }
});
// LAB-1619: #1095 cold :33-:35. A cancelled wizard leaves Loginom redrawing the
// graph; the prepared body is replaced between observation and the selection
// click. Only the strict no-gesture refusal may rebind the same native body once.
for(const fault of [null,'twice','effect'])test('reopen selects a body replaced before its click and opens settings once: '+(fault??'none'),async()=>{
 const f=scriptGraphFixture('Import','bg-vendor-icon-importtextfile'),{page}=f;f.node.FGuid='node';Object.assign(page.context,{innerWidth:1000,innerHeight:800});
 const base='MF;TF-1;',bar={x:0,y:0,width:100,height:20},panel=page.add('div',base+'NavigationBar;NavigationPanel','',bar);const path=[];let chain='',mode='graph';
 for(const label of ['Сервер','Пакеты','Package1','Модуль1','Сценарий']){
  chain+=(chain?'>':'')+label;const tid=base+'cnrNaviMode;b.s_'+chain;path.push({tid,label});const e=page.add('a',tid,label,bar,panel);
  if(label==='Сценарий')page.add('span',null,'',bar,e).attrs.class='maptree-icon-workflow';
 }
 class ModelNodeTreeNode{};page.app.ModelNodeTreeNode=ModelNodeTreeNode;const native=new ModelNodeTreeNode(),workflow={};native.FGuid='node';native.ParentNode=workflow;
 page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>({Controller:{FController:f.model,Node:{data:{node:mode==='wizard'?native:workflow}}}});
 page.context.readOwnedContext=async()=>({verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:mode,tid:base+(mode==='wizard'?'WizrdMCF':'Graph;Import'),locked:false});
 // A closed wizard clears the native selection: settings appear only after a body click.
 const settingBox=f.setting.box,container=f.body.parentElement;f.setting.remove();
 let body=f.body,replacements=0;const clicks=[],click=page.mouse.click;
 page.mouse.click=async(x,y,options)=>{
  const target=page.document.elementFromPoint(x,y)?.getAttribute('data-tid');await click(x,y,options);clicks.push(target);
  if(target===f.tid)page.add('g',f.tid+';Setting','',settingBox,container);
  else if(target===f.tid+';Setting'){
   mode='wizard';container.remove();
   const wizard=page.add('div',base+'WizrdMCF');page.add('button',base+'WizrdMCF;ImportTextFilePreviewWizard;edtFileName','',undefined,wizard);
   for(const [tid,label,icon] of [[path.at(-1).tid+'>Import','Import','bg-vendor-icon-importtextfile'],[path.at(-1).tid+'>Import>Настройка','Настройка','maptree-icon-wizard']])
    page.add('span',null,'',undefined,page.add('a',tid,label,undefined,panel)).attrs.class=icon;
  }
 };
 const binding={document_id:'doc',node:{document_id:'doc',workflow_id:'flow',node_id:'node'},
  workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:page.tab.getAttribute('data-tid'),navigation_path:path}};
 const operation={id:'cold-bindings',deadline:540000,action:{action_key:'acceptance.cold_read',revision:'1'}},records=[];
 const channel=createNodeProcedure({operation,preparedNodeContext:binding,targetOrigin:origin,targetBuild:build,
  now:()=>page.clock.Date.now()+1,wait:async ms=>page.clock.advance(ms??100),
  record:async e=>{records.push(structuredClone(e));return structuredClone(e);},wrapMutation:code=>code,
  execute:async code=>{
   const select=code.includes('"mode":"act"')&&code.includes('"verb":"click"');
   if(select&&replacements<(fault==='twice'?2:1)){
    // Loginom redraws the graph after the observation: same native body, new SVG element.
    replacements++;const box=body.box;body.remove();body=page.add('g',f.tid,'',box,container);
   }
   const result=await runInContext('('+code.replaceAll(readPreparedNodeContext.toString(),'readOwnedContext')+')',page.context)(page);
   if(select&&fault==='effect'&&result.status==='NOT_APPLIED')result.effect_possible=true;
   return result;
  }});
 const refresh=()=>records.filter(e=>e.phase==='node_step_refresh_authorized');
 const stale=()=>records.filter(e=>e.phase==='node_step_completed'&&e.outcome.status==='NOT_APPLIED'&&e.outcome.error?.code==='UI_REFERENCE_STALE');
 if(fault){
  await assert.rejects(openPreparedWizard(channel),/did not confirm completion/);
  assert.deepEqual(clicks,[]);assert.equal(mode,'graph');
  assert.equal(refresh().length,fault==='twice'?1:0);assert.equal(stale().length,fault==='twice'?2:1);
  return;
 }
 const opened=await openPreparedWizard(channel);
 assert.equal(opened.verified,true);assert.equal(opened.node_context.surface,'wizard');
 assert.deepEqual(clicks,[f.tid,f.tid+';Setting'],'one body selection click, then one settings click');
 assert.equal(refresh().length,1);assert.equal(refresh()[0].reason,'prepared_graph_body_replaced');
 assert.equal(stale().length,1);assert.equal(stale()[0].outcome.effect_possible,false);assert.equal(stale()[0].outcome.phase,'preconditions');
});

// D48b: the private JavaScript opening resolves its Yes button from the same bound question; a numbered msgbox-1 box must not crash the lookup.
for(const box of ['msgbox','msgbox-1'])for(const fault of [null,'foreign-dialog','extra-dialog'])
test('D48b private JavaScript opening answers the deactivation question of '+box+(fault?' only for its own dialog: '+fault:''),async()=>{
 const {state,binding}=fixture(box);
 if(fault==='foreign-dialog')state.ui.elements[0].signature.dialog_ref='foreign';
 if(fault==='extra-dialog')state.ui.dialogs.push({ref:'other',title:'Other',text:'Other'});
 const node=state.prepared_node_context,reference={document_id:'doc',workflow_id:'flow',node_id:'node'};
 const wizard={wizard:{status:'observed',owner_context:{status:'observed'}},prepared_node_context:{...node,surface:'wizard'},ui:{dialogs:[],masks:[],elements:[]}};
 let current=state;const actions=[];
 const channel={observe:async({ready})=>{assert.equal(ready(current),true,'observation returned an unready state');return structuredClone(current);},
  perform:async({ready,resolve,initialObservation})=>{assert.equal(ready(initialObservation),true);actions.push(resolve(initialObservation));current=wizard;}};
 const page={evaluate:async()=>({ready:true,deactivation:true})};
 const lifecycle={openingDispatched:true,confirmation:binding};
 const open=()=>finishJavascriptWizardOpening(page,{binding:{},node:{id:'node'},reference,prepared:{},deadline:Date.now()+5000,record:async()=>{},channel,lifecycle});
 if(fault){await assert.rejects(open());assert.deepEqual(actions,[]);return;}
 const result=await open();
 assert.equal(result.verified,true);assert.equal(result.deactivation_required,true);
 assert.deepEqual(actions,[{verb:'confirm_wizard_deactivation',ref:'ui-yes'}]);
});

// Hunt run 01a: a repeated edit of an existing node stopped twice in phase «open» with UI_REFERENCE_OBSCURED. Zooming to
// another node had left this one across the right edge: a 5 px sliver of the body and the label had a selection point, so
// no reveal ran, and the settings button drawn by the selection lay past the window.
for(const [edge,place] of Object.entries(edges))for(const [name,extra] of Object.entries({unselected:{},'already selected':{selected:true},
 'losing its selection with the navigation':{keepsSelection:false},'without ports':{without:[';Input_Data-0',';Output_Data-0']}}))
 test('settings of a node cut by the edge open after the whole node is shown: '+edge+', '+name,async()=>{
  const f=graphEdgeFixture({...place,...extra});assert.equal((await openPreparedWizard(f.channel)).verified,true);
  assert.equal(f.calls.filter(call=>call==='reveal').length<=1,true);assert.equal(f.calls.at(-1),'begin_wizard ;Setting');
 });
test('the reported geometry is revealed once and a node in the middle is opened without navigation',async()=>{
 const cut=graphEdgeFixture(edges.right);await openPreparedWizard(cut.channel);
 assert.deepEqual(cut.calls,['reveal','click body','begin_wizard ;Setting']);
 const middle=graphEdgeFixture({x:700});await openPreparedWizard(middle.channel);
 assert.deepEqual(middle.calls,['click body','begin_wizard ;Setting']);
});
