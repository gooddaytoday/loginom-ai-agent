import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {observeExecNodeProcesses,observeSavedExecNode,verifyExecNodeGraph,verifyExecNodeProcesses} from '../execnode-audit.mjs';

const ref=node_id=>({document_id:'document',workflow_id:'workflow',node_id});
const node=(node_id,type,label)=>({ref:ref(node_id),type,label,inputs:[0],outputs:[0]});
const nodes=[
 node('main','transform.calculator','Расчёт'),node('decoy','transform.calculator','Расчёт'),
 node('exec','control.exec_node','Повторный расчёт'),node('old','imports.text','Базовые данные'),
 node('new','imports.text','Новые данные'),
];
const links=[['old','main'],['old','decoy'],['new','exec']].map(([source,target])=>({source,target,output:0,input:0}));
const graph={complete:true,document_id:'document',workflow_ref:{workflow_id:'workflow'},nodes,links};
const expected={
 base:{label:'Расчёт',description:'Основной источник',upstream_label:'Базовые данные'},
 decoy:{label:'Расчёт',description:'Контрольный дубль',upstream_label:'Базовые данные'},
 exec_node:{label:'Повторный расчёт',save_own_configuration:false,input:{source_label:'Новые данные',source_port:0,target_port:0},output_port:0},
};
const native={node:ref('exec'),vendor_id:'vendor',base_ref:ref('main'),save_own_configuration:false,
 input:{port:0,port_guid:'data-in'},output:{port:0,port_guid:'data-out'},
 calculators:[{node:ref('main'),description:'Основной источник'},{node:ref('decoy'),description:'Контрольный дубль'}]};

test('cold graph audit proves the intended same-caption base and independent tabular link',()=>{
 assert.deepEqual(verifyExecNodeGraph(graph,expected,native).bases,[ref('main'),ref('decoy')]);
 for(const bad of [{...native,base_ref:ref('decoy')},{...native,save_own_configuration:true},
  {...native,calculators:[native.calculators[0],native.calculators[0]]}])
  assert.throws(()=>verifyExecNodeGraph(graph,expected,bad),/COLD_EXECNODE/);
 assert.throws(()=>verifyExecNodeGraph({...graph,links:links.slice(0,2)},expected,native),/COLD_EXECNODE/);
});

test('process proof requires complete children of the fresh owned execution group',()=>{
 const audited=verifyExecNodeGraph(graph,expected,native);
 const execution={root_id:'root',group_id:'7',group_record_id:'group',process_id:'7.2',
  process_record_id:'owned',execution_id:'document:root:7',owner_verified:true,verified:true,status:'completed'};
 const journal={root_id:'root',group_id:'7',group_record_id:'group',complete:true,children:[
  {process_id:'7.1',record_id:'import',node_id:'new'},{process_id:'7.2',record_id:'owned',node_id:'exec'},
 ]};
 assert.equal(verifyExecNodeProcesses(audited,execution,journal).base_nodes_executed,0);
 for(const id of ['main','decoy',null]){
  const children=[...journal.children,{process_id:'7.3',record_id:'extra',node_id:id}];
  assert.throws(()=>verifyExecNodeProcesses(audited,execution,{...journal,children}),/COLD_EXECNODE/);
 }
 assert.throws(()=>verifyExecNodeProcesses(audited,execution,{...journal,group_record_id:'stale'}),/COLD_EXECNODE/);
});

test('cold process ownership matches numeric Studio record IDs to string snapshot IDs',async()=>{
 const audited=verifyExecNodeGraph(graph,expected,native);
 const execution={group_id:'7',group_record_id:'101',process_id:'7.2',process_record_id:'103',
  execution_id:'document:100:7',owner_verified:true,verified:true,status:'completed'};
 const snapshot={verified:true,inventory_complete:true,show_completed:true,node_context:audited.node,root_id:'100',processes:[
  {process_id:'7',record_id:'101',parent_id:null,children_loaded:true,state:'completed'},
  {process_id:'7.1',record_id:'102',parent_id:'7'},
  {process_id:'7.2',record_id:'103',parent_id:'7'},
 ]};
 const collection=[{FGuid:'new',data:{}},{FGuid:'exec',data:{}}];
 const tree={internalId:100,childNodes:[{internalId:101,data:{id:'7'},childNodes:[
  {internalId:102,data:{id:'7.1',ModelNode:collection[0].data}},
  {internalId:103,data:{id:'7.2',ModelNode:collection[1].data}},
 ]}]};
 const view={id:'process-tree'};
 const workspace={getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:collection}}}}})};
 const sandbox={
  document:{querySelectorAll:()=>[view]},
  Ext:{getCmp:()=>({el:{dom:view},getStore:()=>({getRoot:()=>tree})})},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:workspace}}}}}},
  __loginomDockPreparationV1:{id:'document'},
 };
 const execute=code=>runInNewContext(`(${code})`,sandbox)({evaluate:(reader,args)=>reader(args)});
 assert.deepEqual(await observeExecNodeProcesses({readExistingProcesses:async()=>snapshot},execute,audited,execution),
  {execution_id:'document:100:7',group_record_id:'101',base_nodes_executed:0});
});

test('cold graph audit resolves the native reader from the candidate build',async()=>{
 const absent=Error('candidate ExecNode reader unavailable');
 await assert.rejects(observeSavedExecNode({
  graph,want:expected,
  load:path=>{
   assert.equal(path,'client/lib/control-execnode-context.mjs');
   throw absent;
  },
  execute:()=>assert.fail('The browser should not run without the candidate reader'),
 }),error=>error===absent);
});

test('cold audit executes the shared base import before either Calculator wizard and always cancels drafts',async t=>{
 for(const [fault,title] of [
  [null,'both Calculator wizards are inspected and cancelled'],
  ['read','the wizard is cancelled on a formula read error'],
  ['lost-links','an import is marked as dispatched before launch even if the wizard reports lost links'],
  ['already-on-formula','the formula page can open directly'],
 ])await t.test(title,async()=>{
  const actions=[];
  const state={executionDispatched:false};
  const importSteps=['prepare import','launch import','identify import','complete import'];
  const importChannel={};
  const readError=Error('formula observation failed');
  const params={
   graph,want:{...expected,base:{...expected.base,expression:'X+1'},decoy:{...expected.decoy,expression:'X+2'}},
   onDispatch(){state.executionDispatched=true;},
   load:async path=>{
    if(path==='client/lib/control-execnode-context.mjs')return {makeExecNodeReadCode:()=>null};
    assert.equal(path,'client/lib/node-execution-procedure.mjs');
    return {createNodeExecutionProcedure(channel,node,options){
     assert.equal(channel,importChannel);
     assert.deepEqual(node,ref('old'));
     assert.deepEqual(options,{allowDeactivate:true});
     return {
      async prepare(){actions.push('prepare import');},
      async launchGraph(){
       assert.equal(state.executionDispatched,true,'The import must be marked before launchGraph');
       actions.push('launch import');
      },
      async identify(){actions.push('identify import');},
      async waitCompleted(){
       actions.push('complete import');
       return {status:'completed',verified:true,owner_verified:true};
      },
     };
    }};
   },execute:async()=>native,
   channelFor(ref){
    if(ref.node_id==='old')return importChannel;
    const context={...ref,verified:true,tid:'Graph;Node',locked:false};
    const owner={status:'observed',node:{tid:'Workflow>Расчёт',label:'Расчёт'},path:[{tid:'Workflow',label:'Workflow'},{},{}]};
    const opening={node:{node_label:'Расчёт'},workflow_path:[{tid:'Workflow',label:'Workflow'}]};
    const graphState={prepared_node_context:{...context,surface:'graph'},wizard:{status:'absent'},
     ui:{dialogs:[],masks:[],elements:[{tid:'Graph;Node;Setting',ref:'open',wizard_open:opening,allowed_actions:['begin_wizard']}]}};
    const button=(tid,ref,allowed_actions,extra={})=>({tid,ref,allowed_actions,...extra});
    const root='Wizard';
    const wizardState=stage=>({loginom_build:'7.4.2',prepared_node_context:{...context,surface:'wizard'},
     wizard:{status:'observed',root_tid:root,root_ref:'wizard',stage,owner_context:owner},
     ui:{dialogs:[],masks:[],elements:[button(root+';btnNext','next',['wizard_step'],{enabled:true}),
      button(root+';btnClose','close',['click'])]}});
    let state=graphState;
    return {
     async observe({ready,readCalculator}){
      if(readCalculator&&fault==='read')throw readError;
      const observed=readCalculator&&state.wizard.stage==='calculator'?{...state,node_calculator:{verified:true,
       inventory_complete:true,node_context:context,expressions:[{name:'Y',formula:ref.node_id==='main'?'X + 1':'X + 2'}]}}:state;
      assert.equal(ready(observed),true,'Unexpected observation on '+state.wizard.stage);
      if(readCalculator)actions.push('read');
      return observed;
     },
     async perform({ready,resolve}){
      assert.ok(ready(state));
      const action=resolve(state);
      actions.push(action.ref==='open'?'open '+ref.node_id:action.ref);
      if(action.ref==='open')state=wizardState(fault==='already-on-formula'?'calculator':'input_mapping');
      if(action.ref==='next'){
       assert.equal(action.expected_stage,'calculator');
       if(fault==='lost-links'){
        const dialog={ref:'dialog',title:'Loginom 7.4.2',
         text:'Loginom 7.4.2 Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить? Удалить и продолжить Не удалять и продолжить Отмена'};
        state={...state,ui:{dialogs:[dialog],masks:[],elements:Object.entries({yes:'Удалить и продолжить',
         no:'Не удалять и продолжить',cancel:'Отмена'}).map(([name,label])=>
          button('msgbox;tlb;'+name,name,['click'],{label,signature:{dialog_ref:dialog.ref}}))}};
        throw Object.assign(Error('step not confirmed'),{receipt:{status:'AMBIGUOUS',cleanup_complete:true,
         error:{code:'WIZARD_STEP_NOT_CONFIRMED'}}});
       }
       state=wizardState('calculator');
      }
      if(action.ref==='cancel')state=wizardState('input_mapping');
      if(action.ref==='close')state=graphState;
     },
    };
   },
  };
  if(fault==='read'){
   await assert.rejects(observeSavedExecNode(params),error=>error===readError);
   assert.deepEqual(actions,[...importSteps,'open main','next','close']);
  }else if(fault==='lost-links'){
   await assert.rejects(observeSavedExecNode(params),/COLD_EXECNODE_CALCULATOR_LOST_LINKS/);
   assert.deepEqual(actions,[...importSteps,'open main','next','cancel','close']);
  }else{
   await observeSavedExecNode(params);
   const steps=fault==='already-on-formula'?['read','close']:['next','read','close'];
   assert.deepEqual(actions,[...importSteps,'open main',...steps,'open decoy',...steps]);
  }
 });
});
