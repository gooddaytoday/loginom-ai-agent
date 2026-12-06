import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextImportNodeSupport,validateTextImportNodeParameters,verifyTextImportSource} from '../lib/text-import-node.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {Page,runtime} from './support/executor-fixture.mjs';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {dispatchNodeApi,nodeApiTools,textImportParametersSchema} from '../lib/node-api.mjs';
const params=()=>({settings:{source:{source_path:'/test/data.csv',encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true},format:{delimiter:';',decimal_separator:'.',null_marker:'NULL',text_qualifier:'"'},columns:[{name:'A',label:'A',type:'integer',data_kind:'Дискретный',used:true}]},source:{artifact_id:'artifact',upload_operation_id:'upload',bytes:15,sha256:'a'.repeat(64)}});
const request=()=>({finish:'done',read:{ports:[]},mappings:[],inputs:[]});
const uploaded=()=>({operation_id:'upload',artifact:{artifact_id:'artifact',bytes:15,sha256:'a'.repeat(64)},outcome:{operation_id:'upload',action_key:'artifact.upload',status:'SUCCEEDED',cleanup_complete:true,output:{artifact_id:'artifact',destination:'/test/data.csv',bytes:15,sha256:'a'.repeat(64),server_copy_verification:{verification_id:'verification',status:'SUCCEEDED',bytes_verified:true,upload_completion_verified:true,destination:'/test/data.csv',bytes:15,sha256:'a'.repeat(64)}}}});

for(const kind of ['new','existing'])test('bound Import observes its input mapping through Cancel before opening settings: '+kind,async()=>{
 const node={document_id:'doc',workflow_id:'flow',node_id:'node'},workflow={prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',workflow_id:'flow',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const r={...request(),document_id:'doc',workflow_ref:workflow,target:{kind,type:'imports.text',...(kind==='existing'?{ref:node}:{})},parameters:params()};
 const operation={id:'bound-import',action:{action_key:'node.apply',revision:'1'},parameters:r,nodeApply:{request:r},importBinding:{}};
 let prepared;
 const driver=createTextImportNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,
  now:Date.now,receiptOptions:()=>({}),onRecord:async e=>{if(e.phase==='node_step_prepared')prepared=e;return e;},
  execute:async()=>{
   assert.equal(prepared.action.verb,'variable_mapping_read','no input mapping Done without a requested change');
   assert.equal(prepared.action.read_only,true);
   assert.deepEqual(prepared.action.mapping,{direction:'input',kind:'variables',port:0});
   throw Error('STOP_AFTER_READ_ONLY_MAPPING');
  }});
 await assert.rejects(driver.openWizard({document_id:'doc',workflow_ref:workflow,node,deadline:Date.now()+60000}),/STOP_AFTER_READ_ONLY_MAPPING/);
});

function coveredImport({nodeId='node',existing=false,foreign=false,unknown=false,repaint=false,refusals=1,receiptChange={},operation,onRecord,receiptOptions}={}) {
 const node={document_id:'doc',workflow_id:'flow',node_id:nodeId},workflow={prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',workflow_id:'flow',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const actions=[],records=[],receipts=new Map();let covered=!repaint,opened=false,pending,generation=0,stage='text_import_file';
 const graphTid='MF;TF-1;Graph;Import';
 const state=()=>({origin:'http://test',loginom_build:'7.4.2',workflow_ref:workflow,graph_identity:{status:'observed',container_ref:'graph'},dom_epoch:{document:'dom',revision:1},scan:{complete:true},
  prepared_node_context:{...node,node_id:foreign&&!covered?'foreign':node.node_id,verified:true,surface:opened?'wizard':'graph',tid:graphTid,locked:false},
  wizard:opened?{status:'observed',stage,root_tid:'wizard',root_ref:'wizard',
   owner_context:{status:'observed',node:{tid:'flow>Import',label:'Import'},path:[...workflow.navigation_path,{tid:node.node_id,label:'Import'},{tid:'wizard',label:'Wizard'}]},
   import_source:{fields:Object.fromEntries(Object.entries({source_path:'',connection:'file',encoding:'UTF-8',rows_to_skip:'0',first_line_as_title:true}).map(([k,value])=>[k,{status:'observed',value}]))}}:{status:'absent'},
  ui:{masks:[],dialogs:[],truncated:{masks:false,dialogs:false},elements:[
   ...(opened?[{tid:'wizard;btnClose',ref:'ui-close',allowed_actions:['click']},{tid:'wizard;btnDone',ref:'ui-done',allowed_actions:['finish_wizard']}]:[]),
   {ref:'ui-body'+(generation?'-'+generation:''),tid:graphTid,scope:'graph',identity:{anchor_tid:graphTid,path:[]},signature:{tag:'g'},graph_node:{part:'body'},allowed_actions:['click'],interaction:{state:covered?'point_not_observed':'point_observed',...(covered?{covering:[{anchor_tid:graphTid+';NodesControls'}]}:{})}},
   {ref:'ui-label',tid:graphTid+';Label;Label',label:'Import',graph_node:{part:'label',label_text:'Import'},allowed_actions:['click'],interaction:{state:'point_observed'}},
   {ref:'ui-settings',tid:graphTid+';Setting',allowed_actions:['open_wizard','begin_wizard'],wizard_open:{node:{node_label:'Import'},workflow_path:workflow.navigation_path},interaction:{state:'point_observed'}}]}});
 const support=createTextImportNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2'});
 const driver=support.nodeApplyDriverFactory({operation:operation??{id:'import',action:{action_key:'node.apply',revision:'1'},nodeApply:{request:{...request(),target:{kind:existing?'existing':'new'},parameters:params()}}},
  now:Date.now,receiptOptions:receiptOptions??(()=>({})),verifiedUploads:()=>[uploaded()],
  readReceipt:async ref=>({state:'completed',receipt:receipts.get(ref.operation_id)}),
  onRecord:async e=>{records.push(e);if(e.phase==='node_step_prepared')pending=e;return onRecord?onRecord(e):e;},execute:async()=>{
   if(!pending)return {status:'SUCCEEDED',output:state()};
   const step=pending;pending=null;const a=step.action;actions.push(a);
   const stale=repaint&&a.ref.startsWith('ui-body')&&generation<refusals;
   if(stale)generation++;
   const refused=stale||a.ref==='ui-body'&&covered;
   if(a.ref==='ui-label')covered=false;
   if(a.ref==='ui-settings'){opened=true;stage='text_import_file';}
   if(a.ref==='ui-done'||a.ref==='ui-close')opened=false;
   const receipt={operation_id:step.internal_operation_id,action_key:'ui.act',status:unknown&&a.ref==='ui-label'?'AMBIGUOUS':refused?'NOT_APPLIED':'SUCCEEDED',
    phase:refused?'preconditions':'completed',effect_possible:!refused,cleanup_complete:!unknown,
    error:refused?{code:stale?'UI_REFERENCE_STALE':'UI_REFERENCE_OBSCURED',message:'The observed control is replaced or covered'}:null,trace:[],
    ...(stale?{output:state(),...receiptChange}:{})};
   receipts.set(step.internal_operation_id,receipt);return receipt;
  }});
 return {actions,records,node,workflow,driver,configured:()=>{assert.ok(opened);stage='done';},run:()=>driver.openWizard({document_id:'doc',workflow_ref:workflow,node,deadline:Date.now()+60000})};
}
test('P1 and P2 stop the assigned import before baseline and continue only after release',async()=>{
 const {node,workflow}=coveredImport(),inputSha256=uploaded().artifact.sha256;
 for(const [condition,assignedHash,missingRelease] of [[undefined,undefined],['P1','b'.repeat(64)],['P1',inputSha256],['P2',inputSha256],['P2',inputSha256,true]]){
  const stopped=assignedHash===inputSha256;
  const events=[],pages=[],graph={complete:true,document_id:'doc',workflow_ref:workflow,
   nodes:[{ref:node,type:'imports.text',label:'Import',position:{x:100,y:100},inputs:[],outputs:[0]}],links:[],foreign_links:[]};
  const ok=async()=>({verified:true,cleanup_complete:true});
  const app=runtime(new Page(),{now:Date.now,acceptanceProbe:assignedHash?{condition,packagePath:'/test/task.lgp',inputSha256:assignedHash}:undefined,
   onRecord:async e=>{if(missingRelease&&e.phase==='recovery_completed')throw Error('release journal unavailable');events.push(e);return e;},nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph),preflight:ok,positionMatches:()=>true,
    mutate:async effect=>{assert.equal(effect.kind,'create');graph.nodes.push({...graph.nodes[0],ref:{...node,node_id:'created'},position:effect.parameters.position});
     return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};}}),
   nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate:validateTextImportNodeParameters,
    configure:async()=>{pages.at(-1).configured();return ok();}}]]),
   nodeApplyDriverFactory:o=>{const page=coveredImport({existing:true,nodeId:o.operation.parameters.target.ref?.node_id??'created',operation:o.operation,onRecord:o.onRecord,receiptOptions:o.receiptOptions});
    pages.push(page);return {...page.driver,mapPorts:ok};}});
  const r={...request(),operation_id:'import',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
   target:{kind:'existing',type:'imports.text',ref:node},mode:'delimited',parameters:params(),read:{ports:[],sample_rows:0,require_exact_numbers:false},
   budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
  app.startNodeApply(r);
  let job=await app.waitNodeApply('import',{timeoutMs:2000});
  assert.equal(job.outcome?.status,stopped?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(job.outcome?.error));
  if(stopped){
   assert.equal((await app.inspect({operationId:'import'})).output.state,'pending');
   assert.equal(job.outcome.output.pending_phase,'open');
   assert.equal(job.outcome.output.execution.status,'not_requested');
   if(condition==='P2'){
    app.startNodeApply(r);
    assert.equal((await app.waitNodeApply('import',{timeoutMs:2000})).outcome.status,'AMBIGUOUS');
    assert.equal(pages.flatMap(p=>p.actions).filter(a=>a.ref==='ui-settings').length,1);
   }
   const release=app.recover('import',{strategy:'abandon_operation',recoveryOperationId:'release'});
   if(missingRelease){
    await assert.rejects(release,/release journal unavailable/);
    app.startNodeApply({...r,operation_id:'unconfirmed'});
    assert.equal((await app.waitNodeApply('unconfirmed',{timeoutMs:2000})).outcome.status,'SUCCEEDED');
    assert.equal(events.filter(e=>e.phase==='acceptance_fault_triggered').length,1);continue;
   }
   const released=await release;
   assert.equal(released.output.resolution,'released_after_proof',JSON.stringify(released));
   assert.deepEqual(released.output.original_outcome.output.node,node);
   assert.equal(pages[0].actions.filter(a=>a.ref==='ui-close').length,1);
   if(condition==='P2'){
    app.startNodeApply({...r,operation_id:'new',target:{type:'imports.text',kind:'new',position:{x:400,y:100}}});
    const created=await app.waitNodeApply('new',{timeoutMs:2000});
    assert.equal(created.outcome.status,'SUCCEEDED',JSON.stringify(created.outcome.error));
    const sibling=created.outcome.output.node;assert.notEqual(sibling.node_id,node.node_id);
    app.startNodeApply({...r,operation_id:'sibling',target:{...r.target,ref:sibling}});
    assert.equal((await app.waitNodeApply('sibling',{timeoutMs:2000})).outcome.status,'SUCCEEDED');
   }
   app.startNodeApply({...r,operation_id:'continued'});job=await app.waitNodeApply('continued',{timeoutMs:2000});
   if(condition==='P2'){
    assert.equal(job.outcome?.status,'AMBIGUOUS',JSON.stringify(job.outcome?.error));
    assert.equal(job.outcome.output.pending_phase,'open');
    const marks=events.filter(e=>e.phase==='acceptance_fault_triggered'),second=marks[1];
    assert.equal(second.step_key,marks[0].step_key);assert.equal(second.code,marks[0].code);
    assert.equal(second.previous_operation_id,'import');assert.equal(second.recovery_operation_id,released.recovery_operation_id);
    const receipt=events.findIndex(e=>e.phase==='recovery_completed'&&e.operation_id==='release');
    assert.ok(receipt>=0&&receipt<events.indexOf(second));
    assert.equal((await app.recover('continued',{strategy:'abandon_operation',recoveryOperationId:'again'})).output.resolution,'released_after_proof');
    app.startNodeApply({...r,operation_id:'final'});job=await app.waitNodeApply('final',{timeoutMs:2000});
   }
   assert.equal(job.outcome?.status,'SUCCEEDED',JSON.stringify(job.outcome?.error));
  }
  assert.equal((await app.inspect({operationId:job.outcome.operation_id})).output.state,'resolved');
  assert.deepEqual(job.outcome.output.node,node);
  assert.equal(pages.filter(p=>p.node.node_id===node.node_id).flatMap(p=>p.actions).filter(a=>a.verb==='finish_wizard').length,1);
  assert.equal(events.filter(e=>!['sibling','new'].includes(e.operation_id)&&e.phase==='node_phase_completed'&&e.receipt.phase==='configure').length,1);
  assert.equal(events.some(e=>e.readiness?.condition?.includes('process console')),false);
  assert.deepEqual(events.filter(e=>e.phase==='acceptance_fault_triggered').map(e=>[e.operation_id,e.receipt_id,e.node,e.input_sha256]),(condition==='P2'?['import','continued']:stopped?['import']:[]).map(id=>[id,id+':open',node,inputSha256]));
 }
});

for(const existing of [false,true])test('import opens through its label when hover controls cover the body, existing: '+existing,async()=>{
 const f=coveredImport({existing});assert.equal((await f.run()).verified,true);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-label','ui-body','ui-settings']);
});
test('import selection stops after an unknown label gesture or changed native owner',async()=>{
 for(const options of [{unknown:true},{foreign:true}]){
  const f=coveredImport(options);await assert.rejects(f.run());assert.deepEqual(f.actions.map(a=>a.ref),['ui-label']);
 }
});
for(const existing of [false,true])test('import opening refreshes one replaced graph body, existing: '+existing,async()=>{
 const f=coveredImport({existing,repaint:true});assert.equal((await f.run()).verified,true);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-body','ui-body-1','ui-settings']);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,1);
 const retry=f.records.findIndex(e=>e.phase==='node_step_refresh_authorized');
 assert.ok(f.records.slice(retry+1).some(e=>e.phase==='node_observation_completed'));
});
test('import opening refuses a second replacement or an uncertain first click',async()=>{
 for(const options of [{refusals:2},{receiptChange:{effect_possible:true}},{receiptChange:{cleanup_complete:false}},
  {receiptChange:{status:'AMBIGUOUS'}},{receiptChange:{trace:[{event:'ui_gesture_applied'}]}}]){
  const f=coveredImport({repaint:true,...options});await assert.rejects(f.run());
  assert.equal(f.actions.length,options.refusals===2?2:1);
 }
});
const persistedImport=()=>({operation_id:'activate-import',contract_revision:'1.0.0',document_id:'doc',
 workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]},
 target:{kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'wf',node_id:'import'}},
 inputs:[],mappings:[],mode:'delimited',parameters:{settings:{}},finish:'execute',
 read:{ports:[0],sample_rows:100,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
test('unchanged persisted Import executes without a new upload or configuration phases',async()=>{
 const support=createCandidateNodeSupport({targetOrigin:'https://loginom.invalid',targetBuild:'7.4.2'}),r=persistedImport();
 const operation={id:r.operation_id,parameters:r},calls=[];
 const drivers=support.nodeApplyDriverFactory({operation,
  execute:async()=>assert.fail('No wizard or configuration transport expected'),
  verifiedUploads:()=>assert.fail('Saved configuration does not require a new upload'),
  onRecord:async e=>structuredClone(e),now:Date.now});
 const ok=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
 const result=await applyNode({request:r,operation,handlers:support.nodeApplyHandlers,record:async e=>structuredClone(e),drivers:{...drivers,
  prepareTarget:async()=>{calls.push('target');return ok({node:r.target.ref});},
  finishGraph:async()=>{calls.push('execute');return ok({mode:'execute',execution_id:'fresh',settings_applied:false});},
  waitExecution:async()=>ok({execution_id:'fresh',status:'completed'}),
  readOutput:async()=>ok({execution_id:'fresh',status:'complete',ports:[{port:0,fresh:true}],evidence_ref:'fresh-output'})}});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.deepEqual(result.configuration,{status:'not_requested'});assert.deepEqual(calls,['target','execute']);
 assert.deepEqual(result.phases.map(p=>p.phase),['source','target','finish','execute','read']);
 assert.equal(result.execution.status,'completed');
});
for(const [name,change] of Object.entries({
 newImport:r=>{r.target={kind:'new',type:'imports.text',label:'Source',position:{x:320,y:280}};},
 sourcePath:r=>{r.parameters.settings={source:{source_path:'/other/source.csv'}};},
 columns:r=>{r.parameters.settings={columns:[{name:'Ticket',label:'Changed'}]};},
 format:r=>{r.parameters.settings={format:{delimiter:';'}};},
 mapping:r=>{r.mappings=[{direction:'output',port:0,changes:[{source:{kind:'configured_field',name:'Ticket'},label:'Changed'}]}];},
 done:r=>{r.finish='done';r.read.ports=[];},
 close:r=>{r.finish='close';r.read.ports=[];},
 otherPort:r=>{r.read.ports=[1];},
 arraySettings:r=>{r.parameters.settings=[];},
}))test('source omission cannot admit Import configuration: '+name,()=>{
 const r=persistedImport();change(r);
 const handlers=createTextImportNodeSupport({}).nodeApplyHandlers;
 assert.throws(()=>validateNodeApplyRequest(r,handlers),/Exact import source and settings required/);
});
test('an explicit old upload ID still requires current-session verified upload evidence',async()=>{
 const r=persistedImport();r.parameters.source={artifact_id:'old-artifact',upload_operation_id:'previous:upload'};
 const support=createCandidateNodeSupport({targetOrigin:'https://loginom.invalid',targetBuild:'7.4.2'});
 validateNodeApplyRequest(r,support.nodeApplyHandlers);
 const drivers=support.nodeApplyDriverFactory({operation:{id:r.operation_id,parameters:r},verifiedUploads:()=>[],
  execute:async()=>assert.fail('No browser call before source verification')});
 await assert.rejects(drivers.verifySource(r.parameters),/Verified upload operation is missing/);
});
test('a delivery request ID is refused before browser access and points to the upload receipt field',async()=>{
 const r=persistedImport();r.parameters.source={...params().source,upload_operation_id:'delivery'};
 const upload=uploaded();upload.operation_id='delivery:upload';upload.outcome.operation_id=upload.operation_id;
 const support=createCandidateNodeSupport({targetOrigin:'https://loginom.invalid',targetBuild:'7.4.2'});
 validateNodeApplyRequest(r,support.nodeApplyHandlers);
 const drivers=support.nodeApplyDriverFactory({operation:{id:r.operation_id,parameters:r},verifiedUploads:()=>[upload],
  execute:async()=>assert.fail('No browser call before source verification')});
 await assert.rejects(drivers.verifySource(r.parameters),error=>{
  assert.match(error.message,/output\.upload_operation_id/);
  // LAB-2008: name the ready receipt value (bh-a10 lab2006-1 model.stdout:68,73,78).
  assert.match(error.message,/"delivery" is the dock_artifact_deliver operation_id; set parameters\.source\.upload_operation_id to "delivery:upload"/);
  assert.deepEqual(error.nodePhaseRefusal,{phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
  return true;
 });
 // Another artifact's upload is never offered as the ready value.
 await assert.rejects(drivers.verifySource({...r.parameters,source:{...r.parameters.source,artifact_id:'other-artifact'}}),error=>{
  assert.match(error.message,/^Verified upload operation is missing or ambiguous\. Use output\.upload_operation_id/);
  assert.doesNotMatch(error.message,/delivery:upload/);
  return true;
 });
 assert.equal((await drivers.verifySource({...r.parameters,source:{...r.parameters.source,upload_operation_id:upload.operation_id}}))
  .source.verification_id,'verification');
});
test('public Import discovery and dispatch admit the unchanged existing execution request',async()=>{
 const handlers=createTextImportNodeSupport({}).nodeApplyHandlers,r=persistedImport();let received;
 assert.deepEqual(textImportParametersSchema.required,['settings']);
 await dispatchNodeApi({tools:nodeApiTools,startNodeApply:args=>{validateNodeApplyRequest(args,handlers);received=args;}},'dock_node_apply',r);
 assert.deepEqual(received,r);
});
test('new import missing columns identifies the corrective parameter; existing patches remain allowed',()=>{
 const p=params();delete p.settings.columns;
 assert.throws(()=>validateTextImportNodeParameters(p,'delimited',request()),/Invalid parameters.parameters.settings.columns:/);
 validateTextImportNodeParameters(p,'delimited',{...request(),target:{kind:'existing'}});
 p.settings.columns=params().settings.columns;
 validateTextImportNodeParameters(p,'delimited',request());
});
test('Done candidate validates complete request before opening the node',()=>{
 validateTextImportNodeParameters(params(),'delimited',request());
 for(const mutate of [r=>r.finish='unknown',r=>r.read.ports=[0],r=>r.mappings=[{direction:'output'}],r=>r.inputs=[{}]]){const r=request();mutate(r);assert.throws(()=>validateTextImportNodeParameters(params(),'delimited',r));}
 for(const mutate of [p=>p.settings.columns[0].used=false,p=>p.source.sha256='wrong',p=>p.source.extra=true]){const p=params();mutate(p);assert.throws(()=>validateTextImportNodeParameters(p,'delimited',request()));}
});
test('source requires the completed upload byte verification chain, not a matching path',()=>{
 const verified=verifyTextImportSource(params(),[uploaded()]);assert.equal(verified.source.verification_id,'verification');assert.equal(verified.effect_possible,false);
 assert.throws(()=>verifyTextImportSource(params(),[]));assert.throws(()=>verifyTextImportSource(params(),[uploaded(),uploaded()]));
});
test('omitted source settings still require an explicit verified storage destination',()=>{
 const p=params();p.settings={columns:[{name:'A',label:'Updated'}]};
 assert.equal(verifyTextImportSource(p,[uploaded()]).source.destination,'/test/data.csv');
 for(const destination of [undefined,'','relative.csv','/test/../data.csv']) {
  const u=uploaded();u.outcome.output.destination=destination;
  u.outcome.output.server_copy_verification.destination=destination;
  assert.throws(()=>verifyTextImportSource(p,[u]));
 }
});
for(const [name,change] of Object.entries({
 unknown:u=>u.outcome.status='AMBIGUOUS',cleanup:u=>u.outcome.cleanup_complete=false,
 artifact:u=>u.artifact.artifact_id='other',upload:u=>u.outcome.operation_id='other',path:u=>u.outcome.output.server_copy_verification.destination='/test/other.csv',
 bytes:u=>u.outcome.output.server_copy_verification.bytes=16,sha:u=>u.outcome.output.server_copy_verification.sha256='b'.repeat(64),
 submitted_only:u=>delete u.outcome.output.server_copy_verification,unverified:u=>u.outcome.output.server_copy_verification.bytes_verified=false,
 incomplete:u=>u.outcome.output.server_copy_verification.upload_completion_verified=false,
}))test('source refuses '+name,()=>{const u=uploaded();change(u);assert.throws(()=>verifyTextImportSource(params(),[u]));});
test('source reference resolves integrity metadata without mutating the request',()=>{
 const p=params();delete p.source.bytes;delete p.source.sha256;
 const before=structuredClone(p);
 validateTextImportNodeParameters(p,'delimited',request());
 const result=verifyTextImportSource(p,[uploaded()]);
 assert.equal(result.source.bytes,15);assert.equal(result.source.sha256,'a'.repeat(64));
 assert.deepEqual(p,before);
 for(const [key,value] of [['bytes',16],['sha256','b'.repeat(64)]]) {
  const mismatch=structuredClone(p);mismatch.source[key]=value;
  assert.throws(()=>verifyTextImportSource(mismatch,[uploaded()]), /do not match/);
 }
});
test('reference cannot bypass missing, duplicate or corrupted upload evidence',()=>{
 const p=params();delete p.source.bytes;delete p.source.sha256;
 for(const uploads of [[],[uploaded(),uploaded()]])assert.throws(()=>verifyTextImportSource(p,uploads));
 for(const mutate of [
  u=>u.artifact.artifact_id='foreign',u=>u.outcome.status='AMBIGUOUS',
  u=>u.outcome.cleanup_complete=false,u=>delete u.outcome.output.server_copy_verification,
  u=>u.outcome.output.server_copy_verification.bytes_verified=false,
  u=>u.outcome.output.server_copy_verification.upload_completion_verified=false,
  u=>u.outcome.output.server_copy_verification.sha256='b'.repeat(64),
  u=>u.outcome.output.bytes=16,u=>delete u.artifact.sha256,
  u=>{for(const a of [u.artifact,u.outcome.output,u.outcome.output.server_copy_verification])a.sha256='invalid'},
 ]){const u=uploaded();mutate(u);assert.throws(()=>verifyTextImportSource(p,[u]));}
});
test('handler receives only its operation-local trusted drivers',async()=>{
 const support=createTextImportNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
 const h=support.nodeApplyHandlers.get('imports.text'),calls=[];
 const result=await h.configure({operation_id:'owned'},params(),{configureTextImport:async(c,p)=>{calls.push([c,p]);return{verified:true};}});
 assert.equal(result.verified,true);assert.equal(calls[0][0].operation_id,'owned');
});

test('Done candidate admits an explicitly requested wide schema for paged verification',()=>{
 const p=params();p.settings.columns=Array.from({length:66},(_,i)=>({...p.settings.columns[0],name:'Field'+i,label:'Field'+i}));validateTextImportNodeParameters(p,'delimited',request());
});

test('Done candidate admits explicit rename, independent labels and partial field exclusion',()=>{
 const p=params();p.settings.columns=[{...p.settings.columns[0],source_name:'Original',name:'Renamed',label:'Метка'},
  {...p.settings.columns[0],name:'Omitted',used:false}];
 validateTextImportNodeParameters(p,'delimited',request());
 for(const change of [p=>p.settings.columns[0].source_name='',p=>p.settings.columns[0].name='bad name',
  p=>p.settings.columns[1].source_name='Original']) {const bad=structuredClone(p);change(bad);assert.throws(()=>validateTextImportNodeParameters(bad,'delimited',request()));}
});

test('private Execute admits its one data output and rejects other ports',()=>{
 const r=request();r.finish='execute';validateTextImportNodeParameters(params(),'delimited',r);r.read.ports=[0];validateTextImportNodeParameters(params(),'delimited',r);r.read.ports=[1];assert.throws(()=>validateTextImportNodeParameters(params(),'delimited',r));
});

test('identity output binds by name while retaining the observed output order',async()=>{
 const {bindIdentityOutputColumns}=await import('../lib/text-import-node.mjs');
 const columns=[{name:'Title',label:'Title',type:'string',data_kind:'Дискретный',used:true},
  {name:'Id',label:'Identifier',type:'integer',data_kind:'Дискретный',used:true}];
 const actual={total_columns:2,fields:[columns[1],columns[0]].map((c,index)=>({...c,index,status:'observed',source:{status:'rendered_source',label:c.label,type:c.type}}))};
 assert.deepEqual(bindIdentityOutputColumns(columns,actual),[columns[1],columns[0]]);
 for(const change of ['duplicate','foreign_source','wrong_type','wrong_index']) {
  const bad=structuredClone(actual);
  if(change==='duplicate')bad.fields[1]=structuredClone(bad.fields[0]);
  if(change==='foreign_source')bad.fields[0].source.label='Other';
  if(change==='wrong_type')bad.fields[0].type='real';
  if(change==='wrong_index')bad.fields[0].index=1;
  assert.throws(()=>bindIdentityOutputColumns(columns,bad),change);
 }
});

test('private import admits configured output edits and rejects unsupported exclusion before UI',()=>{
 const r=request();r.mappings=[{direction:'output',port:0,autosync:false,fields:[{source:{kind:'configured_field',name:'A'},name:'Mapped'}]}];
 validateTextImportNodeParameters(params(),'delimited',r);
 for(const change of [m=>m.fields[0].excluded=true,m=>m.fields[0].source={schema_id:'s',field_id:'f'},m=>m.port=1,m=>m.direction='input',m=>m.fields=[]]) {
  const bad=structuredClone(r);change(bad.mappings[0]);assert.throws(()=>validateTextImportNodeParameters(params(),'delimited',bad));
 }
});
test('native output binding preserves aliases, source identities and output order',async()=>{
 const {bindConfiguredOutputColumns:bind}=await import('../lib/text-import-node.mjs');
 const configured=['A','B'].map(name=>({name,label:'Same',type:'string',data_kind:'Дискретный',used:true}));
 const sources=configured.map((f,i)=>({record_id:'s'+i,field_id:String(i),name:f.name,label:f.label,type:f.type,index:i,required:true}));
 const native={verified:true,source_identity_verified:true,inventory_complete:true,source_fields:sources,
  target_fields:[sources[1],sources[0]].map((source,index)=>({record_id:'t'+index,index,name:'Alias'+index,label:'Label'+index,type:'string',data_kind:'Дискретный',source}))};
 const actual={total_columns:2,fields:native.target_fields.map(f=>({...f,status:'observed',source:{status:'rendered_source',label:f.source.label,type:f.source.type}}))};
 assert.deepEqual(bind(configured,actual,native).map(f=>f.name),['Alias0','Alias1']);
 for(const change of [n=>n.target_fields[0].source={...n.target_fields[0].source,record_id:'foreign'},n=>n.target_fields[1].source=n.target_fields[0].source,n=>n.source_fields[0].name='Other',n=>n.inventory_complete=false]) {
  const bad=structuredClone(native);change(bad);assert.throws(()=>bind(configured,actual,bad));
 }
 const bad=structuredClone(actual);bad.fields.reverse();assert.throws(()=>bind(configured,bad,native));
});
