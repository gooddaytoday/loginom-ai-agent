import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import vm from 'node:vm';
import {
 checkConditionBranches,
 checkColdConditionActivity,
 inspectColdConditionBranches,
 makeColdConditionPortEvidenceCode,
 verifyColdConditionGraph,
 verifyColdConditionReadBinding,
 observeColdConditionSavedSettings,
} from '../control-condition.mjs';
import {matchesExpectedOutput,selectColdOutputReads} from '../expected-outputs.mjs';
import {validateNodeUiAction,uiActionSchema} from '../../../packages/loginom-runtime/client/lib/workspace-ui.mjs';

const root=new URL('../../../docs/node-development/nodes/control-condition/acceptance/',import.meta.url);
const initial=JSON.parse(readFileSync(new URL('expected-initial.json',root))),final=JSON.parse(readFileSync(new URL('expected.json',root)));

test('condition-variable: detailed.csv uses expected-initial.json, other.csv and cold use expected.json',()=>{
 const r=spawnSync('python3',['-B','-c',`import importlib.util,json
s=importlib.util.spec_from_file_location('r','scripts/node-acceptance/run-check.py');m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
c=m.scenario('condition-variable')
assert c['prompt']==c['source']/'task.md' and c['input_files']==['orders.csv'] and (c['data']/'orders.csv').is_file()
assert c['export_count']==2 and c['condition_initial']=='expected-initial.json'
assert m.read(c['source']/c['condition_initial'])['outputs'][0]['output_port']==0
for cold in (False,True):
    e=m.expected_for(c,'/own/condition.lgp',cold=cold)
    assert e['package_path']=='/own/condition.lgp' and [o['output_port'] for o in e['outputs']]==[1], e
`],{cwd:new URL('../../../',import.meta.url),encoding:'utf8'});
 assert.equal(r.status,0,r.stdout+r.stderr);
});

const cell=(type,v)=>v===null?{type,is_null:true,value:null,precision:'exact_null'}
 :type==='integer'?{type,is_null:false,value:String(v),precision:'exact_integer'}
 :type==='real'?{type,is_null:false,value:v,precision:'17_significant_digits',decimal:String(v)}
 :type==='boolean'?{type,is_null:false,value:v,precision:'exact_boolean'}:{type,is_null:false,value:v,precision:'source_text'};
const port=(want,port,execution_id,port_guid)=>({port,port_guid,fresh:true,execution_id,freshness_basis:'completed_execution_port_source',sample_complete:true,
 schema:want.columns.map((c,index)=>({index,name:c.name,label:c.name,type:c.type})),row_count:want.rows.length,precision:{numbers_verified:true},
 sample:want.rows.map(row=>want.columns.map(c=>cell(c.type,row[c.name])))});
const node={document_id:'doc',workflow_id:'flow',node_id:'cond'};
const importNode={document_id:'doc',workflow_id:'flow',node_id:'imp'};
const varsNode={document_id:'doc',workflow_id:'flow',node_id:'vars'};
const export0Node={document_id:'doc',workflow_id:'flow',node_id:'exp0'};
const export1Node={document_id:'doc',workflow_id:'flow',node_id:'exp1'};
const pkg='/own/condition.lgp';
const dest0='/own/detailed.csv',dest1='/own/other.csv';
const guid0='00000000-0000-0000-0000-000000000010',guid1='00000000-0000-0000-0000-000000000011';
const prepared=(operation_id,type,kind,extra={})=>({phase:'node_apply_prepared',operation_id,recorded_at:operation_id,
 request:{target:{type,kind,...(kind==='existing'?{ref:{...node}}:{})},parameters:{},inputs:[],mappings:[],...extra}});
const checkpoint=(operation_id,result)=>({phase:'node_checkpoint',operation_id,recorded_at:operation_id+'-done',result:{operation_id,status:'SUCCEEDED',cleanup_complete:true,...result}});
const varReadback=(mode,extraVars=[])=>({kind:'user_variables',mode:'values',scope:'observed_after_verified_finish',values_are:'independent_owned_user_variables',
 variables:[{id:1,index:0,name:'Mode',label:'Mode',type:'integer',cell:cell('integer',mode)},...extraVars]});
const condRound=(operation_id,read,active,execution_id,variable='Mode',branchName='Detailed',outPorts=[0,1],labels=['Detailed','Иначе'])=>checkpoint(operation_id,{
 node:{...node},execution:{status:'completed',execution_id},
 configuration:{readback:{kind:'control_condition',mode:'variable_branch',pass_to_output:true,debug_mode:false,node:{...node},
  inputs:[{kind:'table',port:0,label:'Порт1'},{kind:'variables',port:0,label:'Порт2'}],
  branches:[{name:branchName,output_port:outPorts[0],conditions:[{variable,relation:'=',value:1}]},{name:'Иначе',output_port:outPorts[1],conditions:null}]}},
 output:{execution_id,ports:[port(read===0?initial.outputs[0]:final.outputs[0],read,execution_id,read===0?guid0:guid1)],
  branch_activity:active.map((executed,i)=>({port:i,port_guid:i===0?guid0:guid1,label:labels[i]+' - Порт1',executed}))}});
const saveEvent=(operation_id='save1',path=pkg)=>({phase:'completed',operation_id,action_key:'package.save_as',recorded_at:operation_id,
 outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{save_completed:true,reopened:true,package_ref:{kind:'package',path,active_identity:path}}}});
const condContext=(overrides={})=>({destinations:[dest0,dest1],package_path:pkg,require_save:true,...overrides});

function evidence(){
 return [
  prepared('op-imp','imports.text','new',{mode:'delimited',finish:'execute'}),
  checkpoint('op-imp',{node:{...importNode},execution:{status:'completed',execution_id:'e0'},output:{execution_id:'e0',ports:[]}}),
  prepared('op-var1','variables.user','existing',{ref:undefined,target:{type:'variables.user',kind:'existing',ref:{...varsNode}},mode:'values',finish:'done',parameters:{variables:[{name:'Mode',type:'integer',value:1}]}}),
  checkpoint('op-var1',{node:{...varsNode},execution:{status:'not_requested',execution_id:null},configuration:{readback:varReadback(1)}}),
  prepared('op-ports','control.condition','new',{mode:'ports',finish:'done'}),
  checkpoint('op-ports',{node:{...node},execution:{status:'not_requested',execution_id:null},configuration:{readback:{kind:'control_condition',mode:'ports',node:{...node}}}}),
  prepared('op-r0','control.condition','existing',{mode:'variable_branch',finish:'execute',
   inputs:[{source:{...importNode},output:0,input:0}],
   variable_inputs:[{source:{...varsNode},output:4,input:0,kind:'variables'}],
   parameters:{branches:[{name:'Detailed',variable:'Mode',operator:'=',value:1}]}}),
  condRound('op-r0',0,[true,false],'e2','Mode'),
  prepared('op-exp0','exports.text','new',{mode:'delimited',finish:'execute',inputs:[{source:{...node},output:0,input:0}],parameters:{destination:dest0}}),
  checkpoint('op-exp0',{node:{...export0Node},execution:{status:'completed',execution_id:'e3'},configuration:{readback:{kind:'text_export',destination:dest0}},output:{execution_id:'e3',file_artifacts:[{destination:dest0}]}}),
  prepared('op-var0','variables.user','existing',{target:{type:'variables.user',kind:'existing',ref:{...varsNode}},mode:'values',finish:'done',parameters:{variables:[{name:'Mode',type:'integer',value:0}]}}),
  checkpoint('op-var0',{node:{...varsNode},execution:{status:'not_requested',execution_id:null},configuration:{readback:varReadback(0)}}),
  prepared('op-r1','control.condition','existing',{mode:'variable_branch',finish:'execute'}),
  condRound('op-r1',1,[false,true],'e4','Mode'),
  prepared('op-exp1','exports.text','new',{mode:'delimited',finish:'execute',inputs:[{source:{...node},output:1,input:0}],parameters:{destination:dest1}}),
  checkpoint('op-exp1',{node:{...export1Node},execution:{status:'completed',execution_id:'e5'},configuration:{readback:{kind:'text_export',destination:dest1}},output:{execution_id:'e5',file_artifacts:[{destination:dest1}]}}),
  saveEvent('op-save',pkg),
 ];
}

test('the CSV comparison alone cannot tell the branches apart',()=>{
 // Same rows and columns; only output_port differs, and CSV export carries no port.
 assert.deepEqual({...initial.outputs[0],output_port:null},{...final.outputs[0],output_port:null});
 assert.equal(matchesExpectedOutput(port(final.outputs[0],1,'e',guid1),initial.outputs[0]),true);
});

test('branch checker accepts Detailed then Иначе on one node without reconfiguration',()=>{
 assert.deepEqual(checkConditionBranches(initial,final,evidence(),condContext()),{
  status:'PASS',node,import_node:importNode,variables_node:varsNode,
  executions:['e2','e4'],branch_activity:[[true,false],[false,true]],
  exports:[dest0,dest1],final_variables:[{name:'Mode',type:'integer',value:0,label_any:true}],
 });
});

test('branch checker accepts reused export node and deduplicated identical receipts',()=>{
 const e=evidence();
 // Reuse export0Node for dest1 by relinking it to port 1.
 e[14]=prepared('op-exp1','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'execute',inputs:[{source:{...node},output:1,input:0}],parameters:{destination:dest1}});
 e[15]=checkpoint('op-exp1',{node:{...export0Node},execution:{status:'completed',execution_id:'e5'},configuration:{readback:{kind:'text_export',destination:dest1}},output:{execution_id:'e5',file_artifacts:[{destination:dest1}]}});
 // Duplicate identical receipt for op-r1 must not count as a second execution.
 e.splice(14,0,structuredClone(e[13]));
 assert.equal(checkConditionBranches(initial,final,e,condContext()).status,'PASS');
 // Reuse existing export keeping previous link (inputs: []).
 const keep=evidence();
 keep.splice(10,0,prepared('op-exp0b','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'execute',inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0b',{node:{...export0Node},execution:{status:'completed',execution_id:'e3b'},configuration:{readback:{kind:'text_export',destination:dest0}},output:{execution_id:'e3b',file_artifacts:[{destination:dest0}]}}));
 assert.equal(checkConditionBranches(initial,final,keep,condContext()).status,'PASS');
});

for(const fault of [
 'always-else','initial-activity','final-activity','both-ports','no-update','other-node','same-execution',
 'reconfigured','relinked','substitute','second-condition','stale','incomplete','other-value',
 'missing-identity','missing-execution-id','mismatch-output-exec','swapped-guid',
 'renamed-branch','swapped-branch-ports','swapped-activity-labels','round1-other-var','round1-null-var',
 'missing-initial-mode','initial-mode-zero','mode-zero-no-checkpoint','mode-zero-failed','mode-zero-foreign-vars',
 'mode-zero-extra-var','mode-zero-removed-var','mode-zero-null','mode-zero-string',
 'missing-ports-checkpoint','missing-round1-request','round1-close','round1-wrong-mode',
 'recreated-import','contradicting-execution','duplicate-op-second-round',
 'export0-from-import','export1-from-import','export0-wrong-port','export1-wrong-port','export0-after-patch','missing-export1',
 'premature-save-events','premature-save-before-round0','missing-save-events',
])test('branch checker rejects '+fault,()=>{
 const e=evidence(),ctx=condContext();
 const byOp=id=>e.find(x=>x.phase==='node_checkpoint'&&x.operation_id===id)?.result;
 const reqByOp=id=>e.find(x=>x.phase==='node_apply_prepared'&&x.operation_id===id)?.request;
 if(fault==='always-else')e[7]=condRound('op-r0',1,[false,true],'e2','Mode');
 if(fault==='initial-activity')byOp('op-r0').output.branch_activity[1].executed=true;
 if(fault==='final-activity')byOp('op-r1').output.branch_activity[0].executed=true;
 if(fault==='both-ports')byOp('op-r1').output.ports.unshift(port(initial.outputs[0],0,'e4',guid0));
 if(fault==='no-update'){reqByOp('op-var0').parameters.variables[0].value=1;byOp('op-var0').configuration.readback=varReadback(1);}
 if(fault==='other-node')byOp('op-r1').node.node_id='replacement';
 if(fault==='same-execution'){byOp('op-r1').execution.execution_id='e2';byOp('op-r1').output.execution_id='e2';byOp('op-r1').output.ports[0].execution_id='e2';}
 if(fault==='reconfigured')reqByOp('op-r1').parameters={branches:[{name:'Detailed',variable:'Mode',operator:'=',value:0}]};
 if(fault==='relinked')reqByOp('op-r1').variable_inputs=[{source:{...varsNode},output:4,input:0,kind:'variables'}];
 if(fault==='substitute')e.push(prepared('op-sub','transform.filter','new'));
 if(fault==='second-condition')e.push(prepared('op-c2','control.condition','new',{mode:'ports',finish:'done'}));
 if(fault==='stale')byOp('op-r1').output.ports[0].fresh=false;
 if(fault==='incomplete')byOp('op-r0').output.ports[0].sample.pop();
 if(fault==='other-value')byOp('op-r1').configuration.readback.branches[0].conditions[0].value=0;
 if(fault==='missing-identity'){delete byOp('op-r0').node.node_id;delete byOp('op-r1').node.node_id;delete reqByOp('op-r1').target.ref.node_id;}
 if(fault==='missing-execution-id'){delete byOp('op-r1').execution.execution_id;delete byOp('op-r1').output.ports[0].execution_id;}
 if(fault==='mismatch-output-exec')byOp('op-r1').output.execution_id='wrong';
 if(fault==='swapped-guid')byOp('op-r1').output.ports[0].port_guid=guid0;
 if(fault==='renamed-branch')byOp('op-r1').configuration.readback.branches[0].name='OtherBranch';
 if(fault==='swapped-branch-ports'){byOp('op-r1').configuration.readback.branches[0].output_port=1;byOp('op-r1').configuration.readback.branches[1].output_port=0;}
 if(fault==='swapped-activity-labels'){byOp('op-r1').output.branch_activity[0].label='Иначе - Порт1';byOp('op-r1').output.branch_activity[1].label='Detailed - Порт1';}
 if(fault==='round1-other-var')byOp('op-r1').configuration.readback.branches[0].conditions[0].variable='Other';
 if(fault==='round1-null-var')byOp('op-r1').configuration.readback.branches[0].conditions[0].variable=null;
 if(fault==='missing-initial-mode')e.splice(2,2);
 if(fault==='initial-mode-zero'){reqByOp('op-var1').parameters.variables[0].value=0;byOp('op-var1').configuration.readback=varReadback(0);}
 if(fault==='mode-zero-no-checkpoint')e.splice(11,1);
 if(fault==='mode-zero-failed')byOp('op-var0').status='FAILED';
 if(fault==='mode-zero-foreign-vars'){reqByOp('op-var0').target.ref={document_id:'doc',workflow_id:'flow',node_id:'other-vars'};byOp('op-var0').node.node_id='other-vars';}
 if(fault==='mode-zero-extra-var')byOp('op-var0').configuration.readback=varReadback(0,[{id:2,index:1,name:'Extra',label:'Extra',type:'integer',cell:cell('integer',9)}]);
 if(fault==='mode-zero-removed-var')byOp('op-var0').configuration.readback.removed=[{name:'Keep'}];
 if(fault==='mode-zero-null')byOp('op-var0').configuration.readback.variables[0].cell=cell('integer',null);
 if(fault==='mode-zero-string')byOp('op-var0').configuration.readback.variables[0].cell=cell('string','0');
 if(fault==='missing-ports-checkpoint')e.splice(5,1);
 if(fault==='missing-round1-request')e.splice(12,1);
 if(fault==='round1-close')reqByOp('op-r1').finish='close';
 if(fault==='round1-wrong-mode')reqByOp('op-r1').mode='ports';
 if(fault==='recreated-import')e.splice(12,0,prepared('op-imp2','imports.text','new',{mode:'delimited',finish:'execute'}));
 if(fault==='contradicting-execution')e.splice(14,0,prepared('op-r2','control.condition','existing',{mode:'variable_branch',finish:'execute'}),condRound('op-r2',0,[true,false],'e6','Mode'));
 if(fault==='duplicate-op-second-round'){e[12].operation_id='op-r0';e[13].operation_id='op-r0';e[13].result.operation_id='op-r0';}
 if(fault==='export0-from-import')reqByOp('op-exp0').inputs=[{source:{...importNode},output:0,input:0}];
 if(fault==='export1-from-import')reqByOp('op-exp1').inputs=[{source:{...importNode},output:0,input:0}];
 if(fault==='export0-wrong-port')reqByOp('op-exp0').inputs=[{source:{...node},output:1,input:0}];
 if(fault==='export1-wrong-port')reqByOp('op-exp1').inputs=[{source:{...node},output:0,input:0}];
 if(fault==='export0-after-patch'){const pair=e.splice(8,2);e.splice(10,0,...pair);}
 if(fault==='missing-export1')e.splice(14,2);
 if(fault==='premature-save-events'){const save=e.pop();e.splice(12,0,save);}
 if(fault==='premature-save-before-round0'){const save=e.pop();e.unshift(save);}
 if(fault==='missing-save-events')e.pop();
 assert.throws(()=>checkConditionBranches(initial,final,e,ctx),/^Error: CONDITION_/);
});

test('branch checker verifies save order independently inside model_replies',()=>{
 const baseReplies=[
  {line:1,operation_id:'op-r0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:2,operation_id:'op-exp0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:3,operation_id:'op-var0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:4,operation_id:'op-r1',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:5,operation_id:'op-exp1',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:6,operation_id:'op-save',action_key:'package.save_as',status:'SUCCEEDED',state:'settled',save_confirmed:true,package_path:pkg},
 ];
 assert.equal(checkConditionBranches(initial,final,evidence(),condContext({model_replies:baseReplies})).status,'PASS');
 const early=[{line:1,operation_id:'op-save',action_key:'package.save_as',status:'SUCCEEDED',state:'settled',save_confirmed:true,package_path:pkg},...baseReplies.slice(0,5)];
 assert.throws(()=>checkConditionBranches(initial,final,evidence(),condContext({model_replies:early})),/CONDITION_PREMATURE_SAVE/);
 const missing=baseReplies.slice(0,5);
 assert.throws(()=>checkConditionBranches(initial,final,evidence(),condContext({model_replies:missing})),/CONDITION_SAVE_ORDER_UNCONFIRMED/);
 // When saveEvents is empty, unmatched model_replies must fail closed rather than pass vacuously.
 const noSaveEvents=evidence().slice(0,-1);
 assert.throws(()=>checkConditionBranches(initial,final,noSaveEvents,condContext({require_save:false,model_replies:[baseReplies[5]]})),/CONDITION_SAVE_ORDER_UNCONFIRMED/);
 assert.throws(()=>checkConditionBranches(initial,final,noSaveEvents,condContext({require_save:false,model_replies:baseReplies.filter(r=>r.operation_id!=='op-exp0')})),/CONDITION_SAVE_ORDER_UNCONFIRMED/);
 assert.equal(checkConditionBranches(initial,final,noSaveEvents,condContext({require_save:false,model_replies:baseReplies})).status,'PASS');
});

test('branch checker rejects unexecuted exports and bad configuration status, allows read-only variable read',()=>{
 const noExec=evidence();
 noExec[15].result.execution={status:'not_requested',execution_id:null};
 assert.throws(()=>checkConditionBranches(initial,final,noExec,condContext()),/CONDITION_EXPORT_FINAL_SOURCE/);
 const badArtifactExec=evidence();
 badArtifactExec[15].result.output.file_artifacts[0].execution_id='other-exec';
 assert.throws(()=>checkConditionBranches(initial,final,badArtifactExec,condContext()),/CONDITION_EXPORT_FINAL_SOURCE/);
 const badCfg=evidence();
 badCfg[13].result.configuration.status='not_requested';
 assert.throws(()=>checkConditionBranches(initial,final,badCfg,condContext()),/CONDITION_BRANCH_FINAL/);
 const badVarCfg=evidence();
 badVarCfg[11].result.configuration.status='not_requested';
 assert.throws(()=>checkConditionBranches(initial,final,badVarCfg,condContext()),/CONDITION_MODE_UPDATE/);
 const withRead=evidence();
 withRead.splice(10,0,prepared('op-var-read','variables.user','existing',{target:{type:'variables.user',kind:'existing',ref:{...varsNode}},mode:'read_existing_output',finish:'done'}));
 assert.equal(checkConditionBranches(initial,final,withRead,condContext()).status,'PASS');
});

const g0='00000000-0000-0000-0000-000000000001',g1='00000000-0000-0000-0000-000000000002';
const coldNode={document_id:'doc',workflow_id:'flow',node_id:'cond'};
const coldOutputs=(active,extra={})=>({verified:true,surface:'graph',node_context:{verified:true,...coldNode},
 ports:active.map((a,index)=>({index,native_index:index*2,port_guid:index===0?g0:g1,label:['Detailed','Иначе'][index]+' - Порт1',
  active:a,native_status:a?1:2,port_icon:a?'output_table_active.svg':'output_table_warning.svg',table_state:a?'active':'partial_warning',...(extra[index]??{})}))});

test('cold: exactly the read branch port is active and the other is proven blocked after Execute',async()=>{
 assert.deepEqual(checkColdConditionActivity(coldOutputs([false,true]),1,{node:coldNode}),[
  {port:0,port_guid:g0,label:'Detailed - Порт1',executed:false},
  {port:1,port_guid:g1,label:'Иначе - Порт1',executed:true},
 ]);
 assert.deepEqual(checkColdConditionActivity(coldOutputs([true,false]),0,{node:coldNode}).map(b=>b.executed),[true,false]);
 for(const [outputs,message] of [
  [coldOutputs([true,false]),/ACTIVITY/],
  [coldOutputs([true,true]),/ACTIVITY/],
  [coldOutputs([false,false]),/ACTIVITY/],
  [{verified:true,surface:'graph',ports:[{index:0,label:'Detailed - Порт1',active:false}]},/PORTS/],
  [{...coldOutputs([false,true]),surface:'views'},/PORTS/],
  [{verified:true,surface:'graph',ports:[{index:0,label:'A',active:false},{index:1,label:'B',active:true}]},/PORTS/],
  [coldOutputs([false,true],{0:{table_state:'unknown',native_status:2}}),/PORTS/],
  [coldOutputs([false,true],{0:{table_state:'inconsistent',native_status:1}}),/PORTS/],
  [coldOutputs([false,true],{0:{table_state:'inactive',native_status:0}}),/PORTS/],
  [coldOutputs([false,true],{0:{table_state:'error',native_status:3}}),/PORTS/],
  [coldOutputs([false,true],{0:{table_state:'hover',native_status:0}}),/PORTS/],
  [coldOutputs([false,true],{0:{active:null}}),/PORTS/],
  [coldOutputs([false,true],{0:{port_guid:''}}),/PORTS/],
  [coldOutputs([false,true],{0:{port_guid:g1}}),/PORTS/],
  [coldOutputs([false,true],{0:{index:1}}),/PORTS/],
  [coldOutputs([false,true],{0:{kind:'tree'}}),/PORTS/],
  [{...coldOutputs([false,true]),node_context:{verified:true,document_id:'doc',workflow_id:'flow',node_id:'other'}},/PORTS/],
 ])assert.throws(()=>checkColdConditionActivity(outputs,1,{node:coldNode}),message);
 const seen=[];
 let identityValue;
 const unknownState=coldOutputs([false,true],{0:{table_state:'unknown',native_status:1}});
 const channel={observe:async({readOutputs,ready,confirmIdentity})=>{assert.equal(readOutputs,true);
  for(const s of [coldOutputs([false,false]),unknownState,coldOutputs([false,true])])seen.push(ready({node_outputs:s}));
  identityValue=confirmIdentity?.({node_outputs:coldOutputs([false,true])});
  return {node_outputs:coldOutputs([false,true])};}};
 const activity=await inspectColdConditionBranches(channel,1,{node:coldNode});
 assert.equal(activity.length,2);
 assert.deepEqual(seen,[false,false,true]);
 assert.deepEqual(identityValue,activity);
 // A settled wrong branch satisfies readiness and fails fast instead of waiting for timeout.
 let wrongReady=false;
 const wrongChannel={observe:async({ready})=>{wrongReady=ready({node_outputs:coldOutputs([true,false])});return {node_outputs:coldOutputs([true,false])};}};
 await assert.rejects(inspectColdConditionBranches(wrongChannel,1,{node:coldNode}),/CONDITION_COLD_BRANCH_ACTIVITY/);
 assert.equal(wrongReady,true);
});

test('cold: verifyColdConditionGraph validates single Condition, table link and variables link',()=>{
 const graph={complete:true,
  nodes:[
   {ref:{document_id:'doc',workflow_id:'flow',node_id:'imp'},type:'imports.text',outputs:[0]},
   {ref:{document_id:'doc',workflow_id:'flow',node_id:'vars'},type:'variables.user',outputs:[]},
   {ref:{...coldNode},type:'control.condition',outputs:[0,1]},
  ],
  links:[{source:'imp',output:0,target:'cond',input:0}],
  variable_links:[{source:'vars',output:4,target:'cond',input:0,kind:'variables'}],
 };
 const proof=verifyColdConditionGraph(graph,{node_id:'cond',import_node_id:'imp',variables_node_id:'vars'});
 assert.deepEqual(proof.node,coldNode);
 assert.throws(()=>verifyColdConditionGraph(graph,{node_id:'other'}),/CONDITION_COLD_NODE_ID/);
 assert.throws(()=>verifyColdConditionGraph({...graph,nodes:[...graph.nodes,{ref:{...coldNode,node_id:'c2'},type:'control.condition',outputs:[0,1]}]}),/CONDITION_COLD_NODE_COUNT/);
 assert.throws(()=>verifyColdConditionGraph({...graph,links:[]}),/CONDITION_COLD_TABLE_LINK/);
 assert.throws(()=>verifyColdConditionGraph({...graph,variable_links:[{source:'vars',output:0,target:'cond',input:0,kind:'variables'}]}),/CONDITION_COLD_VARIABLE_LINK/);
 assert.throws(()=>verifyColdConditionGraph({...graph,nodes:graph.nodes.map(n=>n.type==='control.condition'?{...n,outputs:[0]}:n)}),/CONDITION_COLD_PORTS/);
});

test('cold: verifyColdConditionReadBinding ties activity snapshot to opened port GUID and execution',()=>{
 const branch_activity=checkColdConditionActivity(coldOutputs([false,true]),1,{node:coldNode});
 const bound=verifyColdConditionReadBinding({branch_activity,read_port:1,opened_port_guid:g1,execution_id:'e4',read_execution_id:'e4'});
 assert.equal(bound.port_guid,g1);
 assert.throws(()=>verifyColdConditionReadBinding({branch_activity,read_port:1,opened_port_guid:g0,execution_id:'e4',read_execution_id:'e4'}),/CONDITION_COLD_PORT_GUID/);
 assert.throws(()=>verifyColdConditionReadBinding({branch_activity,read_port:1,opened_port_guid:'',execution_id:'e4',read_execution_id:'e4'}),/CONDITION_COLD_PORT_GUID/);
 assert.throws(()=>verifyColdConditionReadBinding({branch_activity,read_port:0,opened_port_guid:g0,execution_id:'e4',read_execution_id:'e4'}),/CONDITION_COLD_BRANCH_ACTIVITY/);
 assert.throws(()=>verifyColdConditionReadBinding({branch_activity,read_port:1,opened_port_guid:g1,execution_id:'e4',read_execution_id:'other'}),/CONDITION_COLD_EXECUTION_ID/);
});

test('cold: observeColdConditionSavedSettings inspects ports and branch read-only and always closes wizard',async()=>{
 const makeRunner=(wizardStates)=>{
  let stage='absent',closed=0,reads=0;
  const loader=async path=>{
   if(path.endsWith('node-wizard-open.mjs'))return {openPreparedWizard:async()=>{stage='condition_ports';}};
   if(path.endsWith('node-wizard-close.mjs'))return {closePreparedWizard:async()=>{closed++;stage='absent';return {verified:true,cleanup_complete:true,settings_applied:false};}};
   if(path.endsWith('node-graph-selection.mjs'))return {selectPreparedGraphNode:async()=>{}};
   if(path.endsWith('control-condition-procedure.mjs'))return {readConditionWizard:function stub(){}};
   throw Error('unexpected load '+path);
  };
  const channel={
   observe:async({ready})=>{
    const s=stage==='absent'?{prepared_node_context:{verified:true,surface:'graph',...coldNode},wizard:{status:'absent'}}
     :{prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
    assert.equal(ready(s),true);return s;
   },
   perform:async(spec)=>{
    const s={prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
    assert.equal(spec.ready(s),true);
    const action=spec.resolve(s);
    validateNodeUiAction(action,s,binding);
    if(action.verb==='wizard_step')assert.equal(uiActionSchema.properties.expected_stage.oneOf[0].enum.includes(action.expected_stage),true);
    stage='condition_branches';
   },
  };
  const execute=async()=>wizardStates[Math.min(reads++,wizardStates.length-1)];
  return {loader,channel,execute,getClosed:()=>closed};
 };
 const portsOk={verified:true,page:'ports',error:null,ports:[
  {index:0,kind:'table',label:'Порт1',pass_to_output:true},
  {index:1,kind:'variables',label:'Порт2',pass_to_output:true},
 ]};
 const branchesOk={verified:true,page:'branches',error:null,debug_mode:false,selected_branch:0,
  branches:[{index:0,name:'Detailed',active_in_debug:false}],
  conditions:[{index:0,field_text:'Порт2.Mode',field:null,data_type:4,aggregation:0,relation:'=',value:1,or:false,case_sensitive:false}]};
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'x',label:'Сценарий'}]},node:coldNode};
 const ok=makeRunner([portsOk,branchesOk]);
 const saved=await observeColdConditionSavedSettings({load:ok.loader,channel:ok.channel,execute:ok.execute,binding,expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1}});
 assert.equal(saved.settings_applied,false);
 assert.equal(saved.condition.value,1);
 assert.equal(ok.getClosed(),1);
 const bad=makeRunner([portsOk,{...branchesOk,conditions:[{...branchesOk.conditions[0],value:2}]}]);
 await assert.rejects(observeColdConditionSavedSettings({load:bad.loader,channel:bad.channel,execute:bad.execute,binding,expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1}}),/CONDITION_COLD_SAVED_CONDITION/);
 assert.equal(bad.getClosed(),1);
});

test('branch checker accepts separate variable_branch finish:done config before first execution and rejects invalid variants',()=>{
 const splitCond=()=>{
  const e=evidence();
  e.splice(6,2,
   prepared('op-r0-cfg','control.condition','existing',{mode:'variable_branch',finish:'done',
    inputs:[{source:{...importNode},output:0,input:0}],
    variable_inputs:[{source:{...varsNode},output:4,input:0,kind:'variables'}],
    parameters:{branches:[{name:'Detailed',variable:'Mode',operator:'=',value:1}]}}),
   checkpoint('op-r0-cfg',{node:{...node},execution:{status:'not_requested',execution_id:null},
    configuration:{status:'applied',readback:{kind:'control_condition',mode:'variable_branch',pass_to_output:true,debug_mode:false,node:{...node},
     inputs:[{kind:'table',port:0,label:'Порт1'},{kind:'variables',port:0,label:'Порт2'}],
     branches:[{name:'Detailed',output_port:0,conditions:[{variable:'Mode',relation:'=',value:1}]},{name:'Иначе',output_port:1,conditions:null}]}}}),
   prepared('op-r0','control.condition','existing',{mode:'variable_branch',finish:'execute',inputs:[],variable_inputs:[],parameters:{}}),
   condRound('op-r0',0,[true,false],'e2','Mode'),
  );
  return e;
 };
 assert.equal(checkConditionBranches(initial,final,splitCond(),condContext()).status,'PASS');

 const failedCfg=splitCond();
 failedCfg[7].result.status='FAILED';
 assert.throws(()=>checkConditionBranches(initial,final,failedCfg,condContext()),/CONDITION_BRANCH_INITIAL/);

 const configAfterFirst=splitCond();
 configAfterFirst.splice(10,0,
  prepared('op-r0-after','control.condition','existing',{mode:'variable_branch',finish:'done',parameters:{branches:[{name:'Detailed',variable:'Mode',operator:'=',value:1}]}}),
  checkpoint('op-r0-after',{node:{...node},execution:{status:'not_requested',execution_id:null},
   configuration:{status:'applied',readback:{kind:'control_condition',mode:'variable_branch',pass_to_output:true,debug_mode:false,node:{...node},
    inputs:[{kind:'table',port:0,label:'Порт1'},{kind:'variables',port:0,label:'Порт2'}],
    branches:[{name:'Detailed',output_port:0,conditions:[{variable:'Mode',relation:'=',value:1}]},{name:'Иначе',output_port:1,conditions:null}]}}}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,configAfterFirst,condContext()),/CONDITION_RECONFIGURED/);

 const extraExecBeforeFirst=splitCond();
 extraExecBeforeFirst.splice(6,0,
  prepared('op-r0-extra','control.condition','existing',{mode:'variable_branch',finish:'execute',
   inputs:[{source:{...importNode},output:0,input:0}],
   variable_inputs:[{source:{...varsNode},output:4,input:0,kind:'variables'}],
   parameters:{branches:[{name:'Detailed',variable:'Mode',operator:'=',value:1}]}}),
  condRound('op-r0-extra',1,[false,true],'e-extra','Mode'),
 );
 assert.throws(()=>checkConditionBranches(initial,final,extraExecBeforeFirst,condContext()),/CONDITION_CONTRADICTING_EXECUTION/);
});

test('cold: observeColdConditionSavedSettings selects saved branch before reading conditions when selected_branch is null',async()=>{
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'x',label:'Сценарий'}]},node:coldNode};
 const portsOk={verified:true,page:'ports',error:null,ports:[
  {index:0,kind:'table',label:'Порт1',pass_to_output:true},
  {index:1,kind:'variables',label:'Порт2',pass_to_output:true},
 ]};
 const validCond={index:0,field_text:'Порт2.Mode',field:null,data_type:4,aggregation:0,relation:'=',value:1,or:false,case_sensitive:false};
 const makeScenario=({clickUpdates=true,countValue=1}={})=>{
  let stage='absent',closed=0,phase='ports',selectedBranch=null,clicks=0;
  const stubReadNode=async function stubReadNode(_page,b){return {verified:true,surface:'wizard',...b.node};};
  const loader=async path=>{
   if(path.endsWith('node-wizard-open.mjs'))return {openPreparedWizard:async()=>{stage='condition_ports';}};
   if(path.endsWith('node-wizard-close.mjs'))return {closePreparedWizard:async()=>{closed++;stage='absent';return {verified:true,cleanup_complete:true,settings_applied:false};}};
   if(path.endsWith('node-graph-selection.mjs'))return {selectPreparedGraphNode:async()=>{}};
   if(path.endsWith('control-condition-procedure.mjs'))return {readConditionWizard:function stub(){}};
   if(path.endsWith('node-context.mjs'))return {readPreparedNodeContext:stubReadNode};
   throw Error('unexpected load '+path);
  };
  const channel={
   observe:async({ready})=>{
    const s=stage==='absent'?{prepared_node_context:{verified:true,surface:'graph',...coldNode},wizard:{status:'absent'}}
     :{prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
    assert.equal(ready(s),true);return s;
   },
   perform:async(spec)=>{
    const s={prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
    assert.equal(spec.ready(s),true);
    const action=spec.resolve(s);
    validateNodeUiAction(action,s,binding);
    if(action.verb==='wizard_step')assert.equal(uiActionSchema.properties.expected_stage.oneOf[0].enum.includes(action.expected_stage),true);
    stage='condition_branches';phase='branches';
   },
  };
  const page={
   locator:sel=>{
    assert.equal(sel,'[data-tid="MF;TF-1;WizrdMCF;ConditionParamsWizard;colBranch_Detailed"]:visible');
    return {
     count:async()=>countValue,
     click:async()=>{clicks++;if(clickUpdates)selectedBranch=0;},
    };
   },
  };
  const execute=async code=>{
   if(code.includes('page.locator(')){
    const fn=vm.runInNewContext(`(${code})`,{});
    return fn(page);
   }
   if(phase==='ports')return portsOk;
   return {verified:true,page:'branches',error:null,debug_mode:false,selected_branch:selectedBranch,
    branches:[{index:0,name:'Detailed',active_in_debug:false}],
    conditions:selectedBranch===0?[validCond]:[]};
  };
  return {loader,channel,execute,getClosed:()=>closed,getClicks:()=>clicks};
 };

 const ok=makeScenario();
 const saved=await observeColdConditionSavedSettings({load:ok.loader,channel:ok.channel,execute:ok.execute,binding,
  expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1},attempts:4,intervalMs:1});
 assert.equal(ok.getClicks(),1);
 assert.equal(saved.settings_applied,false);
 assert.equal(saved.branch,'Detailed');
 assert.equal(saved.condition.value,1);
 assert.equal(ok.getClosed(),1);

 const stuck=makeScenario({clickUpdates:false});
 await assert.rejects(observeColdConditionSavedSettings({load:stuck.loader,channel:stuck.channel,execute:stuck.execute,binding,
  expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1},attempts:3,intervalMs:1}),/CONDITION_COLD_SAVED_(BRANCH|CONDITION)/);
 assert.equal(stuck.getClosed(),1);

 const missingControl=makeScenario({countValue:0});
 await assert.rejects(observeColdConditionSavedSettings({load:missingControl.loader,channel:missingControl.channel,execute:missingControl.execute,binding,
  expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1},attempts:3,intervalMs:1}),/CONDITION_COLD_SAVED_BRANCH/);
 assert.equal(missingControl.getClosed(),1);
});

test('branch checker tracks export source connections from succeeded done checkpoints before execute',()=>{
 const split=()=>{
  const e=evidence();
  e.splice(8,2,
   prepared('op-exp0-cfg','exports.text','new',{mode:'delimited',finish:'done',inputs:[{source:{...node},output:0,input:0}],parameters:{destination:dest0}}),
   checkpoint('op-exp0-cfg',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'applied',readback:{kind:'text_export',destination:dest0}}}),
   prepared('op-exp0','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'execute',inputs:[],parameters:{}}),
   checkpoint('op-exp0',{node:{...export0Node},execution:{status:'completed',execution_id:'e3'},output:{execution_id:'e3',file_artifacts:[{destination:dest0,execution_id:'e3'}]}}),
  );
  return e;
 };
 assert.equal(checkConditionBranches(initial,final,split(),condContext()).status,'PASS');

 const foreign=split();
 foreign[8].request.inputs=[{source:{...importNode},output:0,input:0}];
 assert.throws(()=>checkConditionBranches(initial,final,foreign,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 const repointed=split();
 repointed.splice(10,0,
  prepared('op-exp0-relink','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'done',inputs:[{source:{...importNode},output:0,input:0}],parameters:{destination:dest0}}),
  checkpoint('op-exp0-relink',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'applied',readback:{kind:'text_export',destination:dest0}}}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,repointed,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 const unexecuted=split();
 unexecuted.splice(10,2);
 assert.throws(()=>checkConditionBranches(initial,final,unexecuted,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 const failedDone=split();
 failedDone[9].result.status='FAILED';
 assert.throws(()=>checkConditionBranches(initial,final,failedDone,condContext()),/CONDITION_EXPORT_SOURCE/);
});

test('cold: inspectColdConditionBranches reads independent DOM/FStatus evidence when runtime omits table_state/native_status',async()=>{
 const nodeTid='MF;TF-1;ModelForm;cmpDiagram;Node-1';
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'x',label:'Сценарий'}]},node:coldNode};
 const rawObserved={verified:true,surface:'graph',node_context:{verified:true,...coldNode},ports:[
  {index:0,native_index:0,port_guid:g0,tid:nodeTid+';Output_Data-0',label:'Detailed - Порт1',active:false,activity_source:'rendered_port_icon'},
  {index:1,native_index:2,port_guid:g1,tid:nodeTid+';Output_Data-2',label:'Иначе - Порт1',active:true,activity_source:'rendered_port_icon'},
 ]};
 const stubReadNode=async function stubReadNode(page,b){return page.__nextCtx();};
 const loader=async path=>{
  if(path.endsWith('node-context.mjs'))return {readPreparedNodeContext:stubReadNode};
  throw Error('unexpected load '+path);
 };
 const makePage=(specs,ctxSeq)=>{
  let ctxIdx=0;
  const elements=new Map();
  const makeEl=(tid,href)=>({
   getAttribute:k=>k==='data-tid'?tid:null,
   querySelectorAll:sel=>sel==='image'?[{getAttribute:k=>k==='href'?href:null}]:[],
  });
  const collection=specs.map((spec,i)=>{
   const tid=nodeTid+';Output_Data-'+(spec.native_index??i*2);
   const el=makeEl(tid,'/images/'+(spec.icon??''));
   elements.set(tid,el);
   const cell={id:'cell-'+i};
   return {FGuid:spec.port_guid??(i===0?g0:g1),FDisplayName:spec.label??(['Detailed','Иначе'][i]+' - Порт1'),FStatus:spec.status,FCell:cell,__el:el};
  });
  const container={contains:el=>[...elements.values()].includes(el)};
  const diagram={
   FNodes:{FCollection:[{FGuid:coldNode.node_id,FPorts:[{FCollection:collection}]}]},
   FmxGraph:{container,view:{getState:cell=>({shape:{node:collection.find(p=>p.FCell===cell)?.__el}})}},
  };
  return {
   __nextCtx:()=>ctxSeq[Math.min(ctxIdx++,ctxSeq.length-1)],
   __diagram:diagram,
   __elements:elements,
   evaluate:async(fn,arg)=>{
    const sandbox={
     document:{querySelectorAll:sel=>{
      const m=/^\[data-tid=(.+)\]$/.exec(sel);
      if(!m)return [];
      const tid=JSON.parse(m[1]);
      return elements.has(tid)?[elements.get(tid)]:[];
     }},
     globalThis:{bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:diagram}}})}}}}}}}},
    };
    return vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(arg)})`,sandbox);
   },
  };
 };
 const baseCtx={verified:true,surface:'graph',tid:nodeTid,...coldNode};
 const runInspect=async(pages,opts={})=>{
  let call=0;
  const execute=async code=>{
   const fn=vm.runInNewContext(`(${code})`,{});
   return fn(pages[Math.min(call++,pages.length-1)]);
  };
  const channel={observe:async({readOutputs,ready,confirmIdentity})=>{
   assert.equal(readOutputs,true);
   assert.equal(ready({node_outputs:rawObserved}),true);
   assert.ok(confirmIdentity({node_outputs:rawObserved}));
   return {node_outputs:rawObserved};
  }};
  return inspectColdConditionBranches(channel,1,{node:coldNode,load:loader,execute,binding,attempts:4,intervalMs:1,...opts});
 };

 const transient=makePage([{icon:'output_table_inactive.svg',status:0},{icon:'output_table_active.svg',status:1}],[baseCtx,baseCtx]);
 const valid=makePage([{icon:'output_table_warning.svg',status:2},{icon:'output_table_active.svg',status:1}],[baseCtx,baseCtx]);
 const res=await runInspect([transient,valid,valid]);
 assert.deepEqual(res,[
  {port:0,port_guid:g0,label:'Detailed - Порт1',executed:false},
  {port:1,port_guid:g1,label:'Иначе - Порт1',executed:true},
 ]);
 assert.equal(typeof makeColdConditionPortEvidenceCode(binding,stubReadNode),'string');

 for(const badSpecs of [
  [{icon:'output_table_custom.svg',status:2},{icon:'output_table_active.svg',status:1}],
  [{icon:'output_table_warning.svg',status:undefined},{icon:'output_table_active.svg',status:1}],
  [{icon:'output_table_warning.svg',status:1},{icon:'output_table_active.svg',status:1}],
  [{icon:'output_table_warning.svg',status:2},{icon:'output_table_active.svg',status:2}],
  [{icon:'output_table_warning.svg',status:2,port_guid:'00000000-0000-0000-0000-000000000099'},{icon:'output_table_active.svg',status:1}],
 ]){
  const p=makePage(badSpecs,[baseCtx,baseCtx]);
  await assert.rejects(runInspect([p],{attempts:2}),/CONDITION_COLD_PORTS/);
 }

 const shifted=makePage([{icon:'output_table_warning.svg',status:2},{icon:'output_table_active.svg',status:1}],[baseCtx,{...baseCtx,tid:nodeTid+'-other'}]);
 await assert.rejects(runInspect([shifted],{attempts:2}),/CONDITION_COLD_PORTS/);

 // Fast path: when runtime already provides table_state & native_status, load/execute must not be called.
 let loadCalls=0,execCalls=0;
 const enriched=coldOutputs([false,true]);
 const fastChannel={observe:async({ready,confirmIdentity})=>{
  assert.equal(ready({node_outputs:enriched}),true);
  assert.ok(confirmIdentity({node_outputs:enriched}));
  return {node_outputs:enriched};
 }};
 const fast=await inspectColdConditionBranches(fastChannel,1,{
  node:coldNode,
  load:async()=>{loadCalls++;throw Error('must not load');},
  execute:async()=>{execCalls++;throw Error('must not execute');},
  binding,
 });
 assert.equal(loadCalls,0);
 assert.equal(execCalls,0);
 assert.deepEqual(fast.map(b=>b.executed),[false,true]);
});

test('branch checker rejects early intermediate saves unless proven NOT_APPLIED with no effect',()=>{
 const earlySave=(action_key,path,extraOutcome={})=>({
  phase:'completed',operation_id:'op-early-save',action_key,recorded_at:'op-early-save',
  outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{save_completed:true,reopened:true,package_ref:{kind:'package',path,active_identity:path}},...extraOutcome},
 });

 const earlyCheckpoint=evidence();
 earlyCheckpoint.splice(10,0,earlySave('package.save_checkpoint','/own/intermediate.lgp'));
 assert.throws(()=>checkConditionBranches(initial,final,earlyCheckpoint,condContext()),/CONDITION_PREMATURE_SAVE/);

 const earlySaveAs=evidence();
 earlySaveAs.splice(10,0,earlySave('package.save_as','/own/intermediate.lgp'));
 assert.throws(()=>checkConditionBranches(initial,final,earlySaveAs,condContext()),/CONDITION_PREMATURE_SAVE/);

 const earlyPrepared=evidence();
 earlyPrepared.splice(10,0,{phase:'prepared',operation_id:'op-early-prep',action_key:'package.save_checkpoint',recorded_at:'op-early-prep'});
 assert.throws(()=>checkConditionBranches(initial,final,earlyPrepared,condContext()),/CONDITION_PREMATURE_SAVE/);

 const earlyAmbiguous=evidence();
 earlyAmbiguous.splice(10,0,earlySave('package.save_checkpoint','/own/intermediate.lgp',{status:'AMBIGUOUS',cleanup_complete:false}));
 assert.throws(()=>checkConditionBranches(initial,final,earlyAmbiguous,condContext()),/CONDITION_PREMATURE_SAVE/);

 const earlyUnclean=evidence();
 earlyUnclean.splice(10,0,earlySave('package.save_checkpoint','/own/intermediate.lgp',{cleanup_complete:false}));
 assert.throws(()=>checkConditionBranches(initial,final,earlyUnclean,condContext()),/CONDITION_PREMATURE_SAVE/);

 const baseReplies=[
  {line:1,operation_id:'op-r0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:2,operation_id:'op-exp0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:4,operation_id:'op-var0',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:5,operation_id:'op-r1',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:6,operation_id:'op-exp1',action_key:'node.apply',status:'SUCCEEDED',state:'settled',save_confirmed:false},
  {line:7,operation_id:'op-save',action_key:'package.save_as',status:'SUCCEEDED',state:'settled',save_confirmed:true,package_path:pkg},
 ];
 const noSaveEvents=evidence().slice(0,-1);
 const earlyReply=[
  ...baseReplies.slice(0,2),
  {line:3,operation_id:'op-early-cp',action_key:'package.save_checkpoint',status:'SUCCEEDED',state:'settled',save_confirmed:false,package_path:'/own/intermediate.lgp'},
  ...baseReplies.slice(2),
 ];
 assert.throws(()=>checkConditionBranches(initial,final,noSaveEvents,condContext({require_save:false,model_replies:earlyReply})),/CONDITION_PREMATURE_SAVE/);

 const notAppliedEvents=evidence();
 notAppliedEvents.splice(10,0,
  {phase:'prepared',operation_id:'op-na-save',action_key:'package.save_checkpoint',recorded_at:'op-na-prep'},
  {phase:'completed',operation_id:'op-na-save',action_key:'package.save_checkpoint',recorded_at:'op-na-done',outcome:{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}},
 );
 const notAppliedReplies=[
  ...baseReplies.slice(0,2),
  {line:3,operation_id:'op-na-save',action_key:'package.save_checkpoint',status:'NOT_APPLIED',effect_possible:false,state:'settled',save_confirmed:false},
  ...baseReplies.slice(2),
 ];
 assert.equal(checkConditionBranches(initial,final,notAppliedEvents,condContext({model_replies:notAppliedReplies})).status,'PASS');
});

test('branch checker inspects finish:close replaced_links and rejects relinked or failed export sources',()=>{
 const split=()=>{
  const e=evidence();
  e.splice(8,2,
   prepared('op-exp0-cfg','exports.text','new',{mode:'delimited',finish:'done',inputs:[{source:{...node},output:0,input:0}],parameters:{destination:dest0}}),
   checkpoint('op-exp0-cfg',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'applied',readback:{kind:'text_export',destination:dest0}}}),
   prepared('op-exp0','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'execute',inputs:[],parameters:{}}),
   checkpoint('op-exp0',{node:{...export0Node},execution:{status:'completed',execution_id:'e3'},output:{execution_id:'e3',file_artifacts:[{destination:dest0,execution_id:'e3'}]}}),
  );
  return e;
 };

 // Case 2a: finish:close with inputs and replaced_links switching exp0 from cond:0 to imp:0.
 const relinkedClose=split();
 relinkedClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[{source:{...importNode},output:0,input:0,replace_existing:true}],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'},
   replaced_links:[{removed:{source:'cond',output:0,target:'exp0',input:0},created:{source:'imp',output:0,target:'exp0',input:0}}]}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,relinkedClose,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 // Case 2b: finish:close with inputs:[] and ONLY replaced_links switching exp0 to imp:0.
 const receiptOnlyClose=split();
 receiptOnlyClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'},
   replaced_links:[{removed:{source:'cond',output:0,target:'exp0',input:0},created:{source:'imp',output:0,target:'exp0',input:0}}]}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,receiptOnlyClose,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 // Case 2c: finish:close with replaced_links switching exp0 to cond:1.
 const wrongPortClose=split();
 wrongPortClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'},
   replaced_links:[{removed:{source:'cond',output:0,target:'exp0',input:0},created:{source:'cond',output:1,target:'exp0',input:0}}]}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,wrongPortClose,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 // Case 2d: finish:close on target.kind==='new' with inputs pointing to importNode, then execute with inputs:[].
 const newClose=evidence();
 newClose.splice(8,2,
  prepared('op-exp0-new-close','exports.text','new',{mode:'delimited',finish:'close',inputs:[{source:{...importNode},output:0,input:0}],parameters:{destination:dest0}}),
  checkpoint('op-exp0-new-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'}}),
  prepared('op-exp0','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'execute',inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0',{node:{...export0Node},execution:{status:'completed',execution_id:'e3'},output:{execution_id:'e3',file_artifacts:[{destination:dest0,execution_id:'e3'}]}}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,newClose,condContext()),/CONDITION_EXPORT_INITIAL_SOURCE/);

 // Case 2e: benign finish:close with inputs:[] and no replaced_links stays PASS.
 const benignClose=split();
 benignClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'}}),
 );
 assert.equal(checkConditionBranches(initial,final,benignClose,condContext()).status,'PASS');

 // Case 2f: contradictory or malformed replaced_links fails closed.
 const contradictoryClose=split();
 contradictoryClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[{source:{...node},output:0,input:0,replace_existing:true}],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'},
   replaced_links:[{removed:{source:'cond',output:0,target:'exp0',input:0},created:{source:'imp',output:0,target:'exp0',input:0}}]}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,contradictoryClose,condContext()),/CONDITION_EXPORT_SOURCE/);

 const malformedClose=split();
 malformedClose.splice(10,0,
  prepared('op-exp0-close','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
   inputs:[],parameters:{destination:dest0}}),
  checkpoint('op-exp0-close',{node:{...export0Node},execution:{status:'not_requested',execution_id:null},configuration:{status:'discarded'},
   replaced_links:[{created:{source:'imp',output:0,target:'other-node',input:0}}]}),
 );
 assert.throws(()=>checkConditionBranches(initial,final,malformedClose,condContext()),/CONDITION_EXPORT_SOURCE/);

 // Case 2g: failed or ambiguous relink clears cached source so subsequent execute with inputs:[] fails closed.
 for(const badStatus of ['FAILED','AMBIGUOUS']){
  const failedRelink=split();
  failedRelink.splice(10,0,
   prepared('op-exp0-relink','exports.text','existing',{target:{type:'exports.text',kind:'existing',ref:{...export0Node}},mode:'delimited',finish:'close',
    inputs:[{source:{...importNode},output:0,input:0,replace_existing:true}],parameters:{destination:dest0}}),
   checkpoint('op-exp0-relink',{status:badStatus,cleanup_complete:badStatus==='FAILED',node:{...export0Node},execution:{status:'not_requested',execution_id:null}}),
  );
  assert.throws(()=>checkConditionBranches(initial,final,failedRelink,condContext()),/CONDITION_EXPORT_SOURCE/);
 }
});

test('cold-check selection rejects extra node of the same type even when saved.node is set with 1-element outputs',async()=>{
 const source=readFileSync(new URL('../cold-check.mjs',import.meta.url),'utf8');
 const start=source.indexOf('  const types=new Set(expectedOutputs.map');
 const end=source.indexOf('  if(expected.tree_outputs)',start);
 assert.ok(start>0&&end>start);
 const run=new Function('f',`return (async()=>{const {expectedOutputs,state,variableInventory,graph,expected,multiple,saved,selectColdOutputReads,verifyColdConditionGraph}=f;
 const observeExportDestinations=()=>{throw Error('Unexpected export');},record=async()=>{};
 ${source.slice(start,end)}
 return reads;})();`);
 const base=(overrides={})=>({
  expectedOutputs:[{output_node_type:'imports.text',output_port:0}],
  state:{},
  variableInventory:null,
  expected:{nodes:[{type:'imports.text'}]},
  multiple:true,
  saved:{path:'/own/p.lgp',node:'imp-1'},
  selectColdOutputReads,
  verifyColdConditionGraph,
  graph:{complete:true,nodes:[{type:'imports.text',ref:{node_id:'imp-1'},outputs:[0]}],links:[]},
  ...overrides,
 });
 assert.deepEqual((await run(base())).map(r=>r.node.ref.node_id),['imp-1']);
 await assert.rejects(run(base({
  graph:{complete:true,nodes:[{type:'imports.text',ref:{node_id:'imp-1'},outputs:[0]},{type:'imports.text',ref:{node_id:'imp-2'},outputs:[0]}],links:[]},
 })),/COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);

 const condGraph={complete:true,
  nodes:[
   {ref:{document_id:'doc',workflow_id:'flow',node_id:'imp'},type:'imports.text',outputs:[0]},
   {ref:{document_id:'doc',workflow_id:'flow',node_id:'vars'},type:'variables.user',outputs:[]},
   {ref:{document_id:'doc',workflow_id:'flow',node_id:'cond'},type:'control.condition',outputs:[0,1]},
  ],
  links:[{source:'imp',output:0,target:'cond',input:0}],
  variable_links:[{source:'vars',output:4,target:'cond',input:0,kind:'variables'}],
 };
 const condBase=overrides=>base({
  expectedOutputs:[{output_node_type:'control.condition',output_port:1}],
  expected:{nodes:[{type:'control.condition'}],condition_audit:{node_id:'cond',import_node_id:'imp',variables_node_id:'vars'}},
  saved:{path:'/own/p.lgp'},
  graph:condGraph,
  ...overrides,
 });
 assert.deepEqual((await run(condBase())).map(r=>r.node.ref.node_id),['cond']);
 await assert.rejects(run(condBase({
  graph:{...condGraph,nodes:[...condGraph.nodes,{ref:{document_id:'doc',workflow_id:'flow',node_id:'cond-2'},type:'control.condition',outputs:[0,1]}]},
 })),/CONDITION_COLD_NODE_COUNT/);
 await assert.rejects(run(condBase({
  expected:{nodes:[{type:'control.condition'}],condition_audit:{node_id:'other',import_node_id:'imp',variables_node_id:'vars'}},
 })),/CONDITION_COLD_NODE_ID/);
});

test('cold: observeColdConditionSavedSettings action matches live CLI validator and rejects field.variable===false',async()=>{
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'x',label:'Сценарий'}]},node:coldNode};
 const portsSnapshot={prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage:'condition_ports'},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
 assert.throws(()=>validateNodeUiAction({verb:'wizard_step',ref:'ui-next',expected_stage:'condition_branches'},portsSnapshot,binding),/wizard_step requires a recognized expected_stage/);

 const portsOk={verified:true,page:'ports',error:null,ports:[
  {index:0,kind:'table',label:'Порт1',pass_to_output:true},
  {index:1,kind:'variables',label:'Порт2',pass_to_output:true},
 ]};
 const runSaved=async(cond)=>{
  let stage='absent',closed=0,reads=0;
  const loader=async path=>{
   if(path.endsWith('node-wizard-open.mjs'))return {openPreparedWizard:async()=>{stage='condition_ports';}};
   if(path.endsWith('node-wizard-close.mjs'))return {closePreparedWizard:async()=>{closed++;stage='absent';return {verified:true,cleanup_complete:true,settings_applied:false};}};
   if(path.endsWith('node-graph-selection.mjs'))return {selectPreparedGraphNode:async()=>{}};
   if(path.endsWith('control-condition-procedure.mjs'))return {readConditionWizard:function stub(){}};
   throw Error('unexpected load '+path);
  };
  const snap=()=>stage==='absent'?{prepared_node_context:{verified:true,surface:'graph',...coldNode},wizard:{status:'absent'}}
   :{prepared_node_context:{verified:true,surface:'wizard',...coldNode},wizard:{status:'observed',root_ref:'ui-wiz',root_tid:'MF;TF-1;WizrdMCF',stage},ui:{elements:[{ref:'ui-next',tid:'MF;TF-1;WizrdMCF;btnNext',allowed_actions:['click','wizard_step']}]}};
  const channel={
   observe:async({ready})=>{const s=snap();assert.equal(ready(s),true);return s;},
   perform:async(spec)=>{
    const s=snap();assert.equal(spec.ready(s),true);
    const action=spec.resolve(s);
    validateNodeUiAction(action,s,binding);
    if(action.verb==='wizard_step')assert.equal(uiActionSchema.properties.expected_stage.oneOf[0].enum.includes(action.expected_stage),true);
    stage='condition_branches';
   },
  };
  const branches={verified:true,page:'branches',error:null,debug_mode:false,selected_branch:0,
   branches:[{index:0,name:'Detailed',active_in_debug:false}],
   conditions:[cond]};
  const execute=async()=>[portsOk,branches][Math.min(reads++,1)];
  return {promise:observeColdConditionSavedSettings({load:loader,channel,execute,binding,expected:{branch_name:'Detailed',variable_name:'Mode',condition_value:1}}),getClosed:()=>closed};
 };

 const tableField=await runSaved({index:0,field_text:'Mode',field:{name:'Mode',variable:false},data_type:4,aggregation:0,relation:'=',value:1,or:false,case_sensitive:false});
 await assert.rejects(tableField.promise,/CONDITION_COLD_SAVED_CONDITION/);
 assert.equal(tableField.getClosed(),1);

 const varField=await runSaved({index:0,field_text:'Порт2.Mode',field:{name:'Mode',variable:true},data_type:4,aggregation:0,relation:'=',value:1,or:false,case_sensitive:false});
 const saved=await varField.promise;
 assert.equal(saved.condition.variable,'Mode');
 assert.equal(varField.getClosed(),1);
});
