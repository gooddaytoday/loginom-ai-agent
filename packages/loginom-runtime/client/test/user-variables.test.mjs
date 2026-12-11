import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createUserVariablesNodeSupport,validateUserVariablesParameters,readUserVariablesSnapshot,makeUserVariablesSnapshotCode,makeUserVariablesConfigureCode} from '../lib/crosstable-variables.mjs';
import {buildNodeReadRequest,nodeReadHandler,NODE_READ_MODE} from '../lib/node-read-contract.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {actionReply} from '../lib/bridge.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {NodeProcedureStepError} from '../lib/node-procedure.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'user'};
const binding={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:''}]},node};
const request=()=>({operation_id:'values',contract_revision:'1.0.0',document_id:'doc',workflow_ref:binding.workflow_ref,
 target:{kind:'existing',type:'variables.user',ref:node},inputs:[],mode:'values',parameters:{variables:[{name:'limit',type:'integer',value:3}]},mappings:[],finish:'done',
 read:{ports:[],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:1000,execute_ms:1000,total_ms:5000}});
const support=createUserVariablesNodeSupport({});
test('production builtin driver satisfies the executor lifecycle interface without enabling Execute',async()=>{
 const drivers=support.nodeApplyDriverFactory({operation:{id:'values',parameters:request()},execute:()=>assert.fail('No browser access at construction')});
 for(const name of ['verifySource','mapPorts','openWizard','finish','waitExecution','readOutput'])assert.equal(typeof drivers[name],'function',name);
 await assert.rejects(drivers.waitExecution(),/cannot execute/);
});
test('user values refuses unsafe types and unsupported operations before any UI driver',()=>{
 assert.doesNotThrow(()=>validateNodeApplyRequest(request(),support.nodeApplyHandlers));
 for(const v of [{name:'x',type:'integer',value:9007199254740992},{name:'x',type:'integer',value:1.5},{name:'x',type:'real',value:Infinity},
  {name:'x',type:'boolean',value:0},{name:'x',type:'string',value:false},{name:'x',type:'string'},{name:'x',type:'string',value:'',extra:true}]){
  const r=request();r.parameters.variables=[v];assert.throws(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers));
 }
 for(const change of [r=>r.target.kind='new',r=>r.finish='execute',r=>r.target.label='renamed',r=>r.read.variable_ports=[4],
  r=>r.parameters.variables.push({...r.parameters.variables[0]}),r=>r.mappings=[{direction:'input',port:0}]]){
  const r=request();change(r);assert.throws(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers));
 }
 for(const [type,value] of [['integer',null],['integer',0],['integer',-7],['integer',Number.MAX_SAFE_INTEGER],['boolean',false],['string','']])
  assert.doesNotThrow(()=>validateUserVariablesParameters({variables:[{name:'x',type,value}]}));
 assert.throws(()=>makeUserVariablesSnapshotCode(binding,{variables:[]}));
});
test('real and civil whole-second dates validate before UI; invalid or lossy input refuses',()=>{
 for(const [type,value] of [['real',0.15],['real',0.12345678901234566],['real',-0],['real',null],['datetime',null],
  ['datetime','2026-10-31T23:59:59'],['datetime','2024-02-29T00:00:00.000']]){
  const r=request();r.parameters.variables=[{name:'x',type,value}];assert.doesNotThrow(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers));
 }
 for(const value of ['', '2026-10-31','2026-10-31T23:59:59.123','2026-10-31T23:59:59Z','2026-10-31T23:59:59+03:00',
  '2026-02-29T00:00:00','2026-04-31T00:00:00','2026-01-01T24:00:00','2026-01-01T00:60:00',0])
  assert.throws(()=>validateUserVariablesParameters({variables:[{name:'date',type:'datetime',value}]}));
 for(const value of ['', '0,15','0.15',NaN,Infinity,-Infinity,false])
  assert.throws(()=>validateUserVariablesParameters({variables:[{name:'threshold',type:'real',value}]}));
});
test('builtin lifecycle never executes; clean and dirty snapshots bypass values configuration',async()=>{
 for(const mode of ['done','close','snapshot','dirty snapshot']){
  const snapshot=mode.endsWith('snapshot');
  const r=request(),calls=[],operation={id:'values'};
  const handler=snapshot?nodeReadHandler(support.nodeApplyHandlers.get('variables.user')):support.nodeApplyHandlers.get('variables.user');
  if(snapshot){r.mode=NODE_READ_MODE;r.parameters={source_operation_id:'prior'};r.read.variable_ports=[4];}else r.finish=mode;
  if(mode==='close')r.parameters={variables:[]};
  const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
  const drivers={verifySource:async()=>verified({}),prepareTarget:async()=>verified({node}),mapPorts:async()=>verified({}),openWizard:async()=>verified({}),
   configureValues:async()=>{calls.push('configure');return verified({independent_readback:true,variables:[],changed:[]});},
   finish:async finish=>verified({mode:finish,execution_id:null,execution_started:false,settings_applied:finish==='done',draft_discarded:finish==='close'}),
   finishGraph:async finish=>verified({mode:finish,execution_id:null,execution_started:false,settings_applied:false}),
   waitExecution:async()=>{throw Error('Execute forbidden');},readOutput:async()=>{calls.push('read');return verified({status:'complete',source:'snapshot',native_source:'VariablesEditValuesWizard',execution_id:null,evidence_ref:'read',ports:[],variable_ports:[{
    port:4,kind:'variables',source:'snapshot',native_source:'VariablesEditValuesWizard',execution_id:null,read_id:'read',fresh:true,complete:true,package_modified:mode==='dirty snapshot',
    count:0,variables:[],completeness:{loaded:true,count:0,store_count:0,unique_ids:0}}]});}};
  const result=await applyNode({request:r,operation,handlers:new Map([['variables.user',handler]]),drivers,record:async e=>e});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.deepEqual(result.execution,{status:'not_requested',execution_id:null});
  assert.deepEqual(calls,snapshot?['read']:['configure']);
  if(mode==='close'){
   const snapshotRequest=buildNodeReadRequest({operation_id:'read',source_operation_id:r.operation_id,read:{ports:[],variable_ports:[4]}},
    {parameters:r,outcome:{status:result.status,cleanup_complete:result.cleanup_complete,output:result}});
   assert.equal(snapshotRequest.mode,NODE_READ_MODE);
   assert.deepEqual(snapshotRequest.target.ref,node);
  }
 }
});
test('builtin node releases the stopped phase after an owned Cancel receipt',async(t)=>{
 for(const phase of ['configure','read'])await t.test(phase,async()=>{
  const r=request(),operation={id:r.operation_id,cleanupConfirmed:true},steps=[];
  let handler=support.nodeApplyHandlers.get('variables.user');
  if(phase==='read'){
   r.mode=NODE_READ_MODE;r.parameters={source_operation_id:'prior'};r.read.variable_ports=[4];
   handler=nodeReadHandler(handler);
  }
  const browserPhase=phase==='read'?'user_snapshot':'user_values';
  const receipt={operation_id:r.operation_id+':n1',action_key:'node.variables.'+browserPhase+'.internal',
   phase:browserPhase,status:'FAILED',effect_possible:true,cleanup_complete:true,
   output:{status:'FAILED',verified:false,cleanup_complete:true,draft_discarded:true,settings_applied:false,
    node_context:{...node,verified:true,surface:'graph',locked:false}},
   error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Variable value unavailable'}};
  operation.lastReceipt={operation_id:receipt.operation_id,action_key:receipt.action_key};
  const reject=async()=>{throw new NodeProcedureStepError(receipt);};
  const quiet=async(extra={})=>({verified:true,cleanup_complete:true,effect_possible:false,...extra});
  const drivers={verifySource:()=>quiet(),prepareTarget:()=>quiet({node}),mapPorts:()=>quiet(),openWizard:()=>quiet(),
   configureValues:reject,readOutput:reject,finish:()=>assert.fail('Unexpected Done'),finishGraph:mode=>quiet({mode,settings_applied:false,execution_started:false,execution_id:null})};
  const result=await applyNode({request:r,operation,handlers:new Map([['variables.user',handler]]),drivers,
   record:async e=>{steps.push(e);return e;}});
  assert.equal(result.status,'FAILED',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.pending_phase,null);
  assert.equal(result.package_saved,false);
  assert.match(result.error.message,/Variable value unavailable/);
  assert.ok(steps.some(e=>e.phase==='node_phase_refused'&&e.receipt.phase===phase));
 });
});
for(const [label,value,truncateWait,truncateInspect,count=1] of [
 ['ordinary text','Keep "this" text',false,false],
 ['8,000 ASCII characters','abCD012?'.repeat(1000),false,false],
 ['8,000 quotes','"'.repeat(8000),true,false],
 ['8,000 U+001B characters','\u001b'.repeat(8000),true,true],
 ['eight neighbors with 1,024 U+001B characters each','\u001b'.repeat(1024),true,true,8],
 ['four neighbors with 1,024 U+001B characters each','\u001b'.repeat(1024),true,false,4],
 ['eighty short neighbors with supplementary Unicode characters','a😀'.repeat(120),true,true,80],
])test('a port 4 Done edit delivers its Variant neighbors within the MCP budget: '+label,async t=>{
 const r=request(),operation={id:r.operation_id};
 const utf8_hex=Buffer.from(value,'utf8').toString('hex');
 const cell={type:'variant',cell_type:'string',is_null:false,value,precision:'exact_native',representation:'native_string',
  native:{tag:8,encoding:'utf8',utf8_hex}};
 const variables=[{id:0,index:0,name:'limit',label:'Limit',type:'integer',cell:{type:'integer',is_null:false,value:'3',precision:'exact'}},
  ...Array.from({length:count},(_,i)=>({id:i+1,index:i+1,name:`Text${i}`,label:`Text ${i}`,type:'variant',cell}))];
 const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
 const drivers={verifySource:async()=>verified({}),prepareTarget:async()=>verified({node}),mapPorts:async()=>verified({}),openWizard:async()=>verified({}),
  configureValues:async parameters=>{
   assert.deepEqual(parameters.variables,[{name:'limit',type:'integer',value:3}]);
   return verified({effect_possible:true,independent_readback:true,variables,changed:['limit']});
  },
  finish:async mode=>{
   assert.equal(mode,'done');
   return verified({mode,execution_id:null,execution_started:false,settings_applied:true,draft_discarded:false});
  }};
 const local=await applyNode({request:r,operation,handlers:support.nodeApplyHandlers,drivers,record:async event=>event});
 assert.equal(local.status,'SUCCEEDED',JSON.stringify(local.error));
 assert.equal(local.package_saved,false);
 const outcome={operation_id:r.operation_id,status:local.status,action_key:'node.apply',phase:'node_ready',
  cleanup_complete:local.cleanup_complete,effect_possible:local.effect_possible,output:local};
 const job={operation_id:r.operation_id,state:'settled',outcome};
 const wireSize=reply=>Buffer.byteLength(JSON.stringify(reply),'utf8');
 const check=(reply,readOutcome,expectTruncation,localVariables,subtest)=>{
  const delivered=JSON.parse(reply.content[0].text);
  assert.equal(reply.isError,undefined,delivered.error?.code);
  if(reply.structuredContent){
   assert.deepEqual(reply.structuredContent.configuration,delivered.configuration);
   assert.deepEqual(reply.structuredContent.output.variable_ports,delivered.output.variable_ports);
  }
  assert.ok(!JSON.stringify(reply).includes('"utf8_hex"'),'Public reply includes native string hex');
  const {status,package_saved,configuration,output}=readOutcome(delivered);
  assert.equal(status,'SUCCEEDED');
  assert.equal(package_saved,false);
  if(configuration?.readback?.kind==='user_variables')assert.deepEqual(configuration.readback.changed,['limit']);
  const publicVariables=configuration?.readback?.variables??output.variable_ports[0].variables;
  assert.deepEqual(publicVariables.map(v=>v.name),variables.map(v=>v.name));
  assert.equal(publicVariables[0].cell.value,'3');
  const publicCells=publicVariables.slice(1).map(v=>v.cell);
  assert.equal(publicCells.some(cell=>cell.truncated===true),expectTruncation);
  if(count>1)assert.ok(publicCells.some(cell=>cell.value===value));
  const native={tag:8,encoding:'utf8'};
  for(const publicCell of publicCells){
   if(publicCell.truncated)assert.deepEqual(publicCell,{type:'variant',cell_type:'string',is_null:false,native,
    subtype:'string',length:value.length,truncated:true});
   else assert.deepEqual(publicCell,{...cell,native});
  }
  assert.ok(wireSize(reply)<=46_000);
  assert.equal(localVariables.length,variables.length);
  for(const {cell:localCell} of localVariables.slice(1)){
   assert.equal(localCell.value,value);
   assert.equal(localCell.native.utf8_hex,utf8_hex);
   assert.equal(localCell.truncated,undefined);
  }
  subtest.diagnostic(`Serialized MCP reply: ${wireSize(reply)} bytes`);
 };
 await t.test('dock_node_wait',subtest=>{
  check(nodeResultReply(job,{userProfile:true,tool:'dock_node_wait'}),value=>value,truncateWait,local.configuration.readback.variables,subtest);
 });
 await t.test('dock_operation_inspect',subtest=>{
  const inspection={operation_id:r.operation_id,status:'SUCCEEDED',action_key:'operation.inspect',output:{state:'resolved',outcome}};
  const wireReply=result=>actionReply(result,{userProfile:true});
  const compact=compactActionResult(inspection,{wireSize:result=>wireSize(wireReply(result))});
  check(boundedUserToolReply(wireReply(compact)),value=>value.output.outcome.output,truncateInspect,local.configuration.readback.variables,subtest);
 });
 await t.test('dock_node_read',async subtest=>{
  const readRequest=buildNodeReadRequest({operation_id:'read',source_operation_id:r.operation_id},{parameters:r,outcome});
  const handler=nodeReadHandler(support.nodeApplyHandlers.get('variables.user'));
  const port={port:4,kind:'variables',source:'snapshot',native_source:'VariablesEditValuesWizard',execution_id:null,
   read_id:'read',fresh:true,complete:true,package_modified:true,count:variables.length,variables,
   completeness:{loaded:true,count:variables.length,store_count:variables.length,unique_ids:variables.length}};
  const snapshot=await applyNode({request:readRequest,operation:{id:'read'},handlers:new Map([['variables.user',handler]]),drivers:{...drivers,
   finishGraph:async mode=>verified({mode,execution_id:null,execution_started:false,settings_applied:false}),
   readOutput:async()=>verified({status:'complete',source:port.source,native_source:port.native_source,execution_id:null,
    evidence_ref:'read',ports:[],variable_ports:[port]})},record:async event=>event});
  assert.equal(snapshot.status,'SUCCEEDED',JSON.stringify(snapshot.error));
  const readJob={operation_id:'read',state:'settled',outcome:{...outcome,status:snapshot.status,output:snapshot}};
  check(nodeResultReply(readJob,{userProfile:true,tool:'dock_node_read'}),value=>value,truncateWait,snapshot.output.variable_ports[0].variables,subtest);
 });
});
test('read-only builtin snapshot cancels without editing and requires unchanged package modification state',async()=>{
 for(const [before,after] of [[false,false],[true,true],[false,true],[true,false]]){
  const calls=[];let reads=0;
  const locator=s=>({count:async()=>0,click:async()=>{calls.push(s);}});
  const page={locator,waitForFunction:async()=>{},evaluate:async(_fn,{mode})=>mode==='dirty'?(++reads===1?before:after):{port_guid:'port',variables:[],count:0,complete:true,completeness:{loaded:true,count:0,store_count:0,unique_ids:0}}};
  const context=async()=>({verified:true,surface:'graph',locked:false});
  const open=async()=>{calls.push('open');return {status:'SUCCEEDED',effect_possible:true};};
  const result=await readUserVariablesSnapshot(page,{binding,deadline:Date.now()+5000,operation_id:'read'},context,open,()=>{},()=>{});
  assert.ok(calls.some(s=>s.includes(';btnClose')));assert.ok(!calls.some(s=>s.includes(';btnDone')||s.includes('btnApply')));
  assert.equal(result.status,before===after?'SUCCEEDED':'NOT_APPLIED');
  if(before===after){assert.equal(result.output.package_modified,before);assert.equal(result.output.execution_id,null);}
 }
});
test('equal real/date patches retain millisecond neighbours; mixed type changes refuse before edits',async()=>{
 const variables=[{id:1,index:0,name:'threshold',label:'Порог',type:'real',cell:{type:'real',is_null:false,value:0.15}},
  {id:2,index:1,name:'report_date',label:'Дата',type:'datetime',cell:{type:'datetime',is_null:false,value:'2026-10-31T00:00:00.000'}},
  {id:3,index:2,name:'saved_clock',label:'Часы',type:'datetime',cell:{type:'datetime',is_null:false,value:'2026-11-05T05:47:52.160'}}];
 for(const changedType of [false,true]){
  const calls=[],page={locator:s=>({count:async()=>0,click:async()=>calls.push(s)}),waitForFunction:async()=>{},
   evaluate:async(_fn,{mode})=>{assert.ok(['dirty','inventory'].includes(mode),'No editor inspection for no-op or mismatched patch');return mode==='dirty'?false:{port_guid:'port',variables:structuredClone(variables)};}};
  const result=await readUserVariablesSnapshot(page,{binding,deadline:Date.now()+5000,operation_id:'patch',finish:'done',variables:[
   {name:'threshold',type:'real',value:changedType?0.2:0.15},{name:'report_date',type:changedType?'string':'datetime',value:'2026-10-31T00:00:00'}]},
   async()=>({verified:true,surface:'graph',locked:false}),async()=>({status:'SUCCEEDED',effect_possible:true}),()=>{},()=>{});
  if(changedType){assert.match(result.error,/type differs/);assert.equal(calls.length,0);}
  else {assert.equal(result.status,'SUCCEEDED');assert.deepEqual(result.changed,[]);assert.deepEqual(result.variables,variables);assert.equal(calls.length,1);}
 }
});

const removeInventory=()=>[{id:1,index:0,name:'amount',label:'amount',type:'integer',cell:{type:'integer',is_null:false,value:'7'}},
 {id:2,index:1,name:'empty',label:'empty',type:'string',cell:{type:'string',is_null:false,value:''}},
 {id:3,index:2,name:'enabled',label:'enabled',type:'boolean',cell:{type:'boolean',is_null:false,value:false}}];
test('remove is additive: calls without it validate as before; bad remove refuses before the UI driver',()=>{
 const ok=r=>assert.doesNotThrow(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers));
 ok(request());
 let r=request();r.parameters={variables:[],remove:['empty']};ok(r);
 r=request();r.parameters={remove:['empty']};ok(r);
 r=request();r.parameters={variables:[{name:'limit',type:'integer',value:3}],remove:['empty','skip']};ok(r);
 for(const remove of [[],'empty',['empty','EMPTY'],['LIMIT'],['1bad'],[''],['a'.repeat(129)],Array(129).fill('x').map((x,i)=>x+i),[7],[{name:'empty'}]]){
  r=request();r.parameters={variables:[{name:'limit',type:'integer',value:3}],remove};assert.throws(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers),/User variables|remove/,JSON.stringify(remove).slice(0,40));
 }
 r=request();r.parameters={variables:[],remove:['empty'],extra:1};assert.throws(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers));
 assert.throws(()=>validateUserVariablesParameters({}));
 assert.throws(()=>validateUserVariablesParameters({variables:[{name:'x',type:'integer',value:1},{name:'X',type:'integer',value:2}]}),/duplicate/);
});
test('remove of an unknown name refuses before any gesture; known name is deleted once with exact readback',async()=>{
 for(const known of [false,true]){
  let inventory=removeInventory();const calls=[];
  const page={locator:s=>({count:async()=>0,click:async()=>calls.push(s)}),waitForFunction:async()=>{},mouse:{click:async(x,y)=>calls.push('mouse:'+x+','+y)},
   evaluate:async(_fn,{mode,extra})=>{
    if(mode==='dirty')return false;
    if(mode==='inventory')return {port_guid:'port',variables:structuredClone(inventory)};
    if(mode==='row')return {x:1,y:2};
    if(mode==='delete'){assert.deepEqual(extra,{name:'EMPTY'});return {x:10,y:20};}
    if(mode==='confirm')return {present:false,gone:!inventory.some(v=>v.name.toUpperCase()===extra.name)};
    throw Error('unexpected '+mode);
   }};
  const mouse=page.mouse.click;page.mouse.click=async(x,y)=>{await mouse(x,y);if(x===10)inventory=inventory.filter(v=>v.name!=='empty').map((v,index)=>({...v,id:index+1,index}));};
  const result=await readUserVariablesSnapshot(page,{binding,deadline:Date.now()+5000,operation_id:'rm',finish:'done',variables:[],remove:[known?'EMPTY':'ghost']},
   async()=>({verified:true,surface:'graph',locked:false}),async()=>({status:'SUCCEEDED',effect_possible:true}),()=>{},()=>{});
  if(!known){assert.match(result.error,/no edits applied/);assert.equal(calls.length,0);}
  else {assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(result.removed,['EMPTY']);assert.deepEqual(result.changed,[]);
   assert.deepEqual(result.variables.map(v=>[v.id,v.name,v.index]),[[1,'amount',0],[2,'enabled',1]]);assert.deepEqual(calls.filter(c=>c.startsWith('mouse')),['mouse:1,2','mouse:10,20']);}
 }
});

test('independent readback after finish repeats no removal',()=>{
 const code=makeUserVariablesConfigureCode(binding,{variables:[],remove:['empty'],finish:'done',operation_id:'rm',deadline:1});
 assert.ok(code.includes("{...task,variables:[],remove:[],finish:'close'"));
 assert.ok(code.includes('"remove":["empty"]'));
});
