import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {userActionInventory} from '../lib/user-workflow.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {compactNodeResult,compactActionResult,userResultSchema} from '../lib/user-results.mjs';
import {actionReply} from '../lib/bridge.mjs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {createSkillLoader} from '../lib/skill.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';

const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const bytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');

test('compact JS delivery bounds only analytical rows and inspection preserves the original effects',()=>{
 const configuration={status:'applied',readback:{kind:'javascript',source:{sha256:'a'.repeat(64),utf8_bytes:771,lf_lines:18},
  receipt_ids:['compact:configure','compact:finish','compact:execute','compact:read'],
  wizard_commit_verified:true,settings_preserved:true,input_mapping:{fields:[{name:'Items',type:'string'}]}}};
 const result={operation_id:'compact',attempt:1,state:'settled',outcome:{operation_id:'compact',status:'SUCCEEDED',
  action_key:'node.apply',phase:'node_ready',effect_possible:true,cleanup_complete:true,output:{configuration,
   phases:[{phase:'read',receipt_id:'compact:read',status:'verified'}],node:{document_id:'doc',workflow_id:'wf',node_id:'js'},
   execution:{status:'completed',execution_id:'execution'},package_saved:false,output:{status:'complete',evidence_ref:'compact:read',
    javascript_source:{policy:'javascript-module-v1',source_operation_id:'compact',source_sha256:'a'.repeat(64)},
    ports:[{port:0,port_guid:'port-guid',fresh:true,execution_id:'execution',row_count:72,sample_rows:72,sample_complete:true,
     schema:[{index:0,name:'Compact',label:'Compact',type:'string'}],
     sample:Array.from({length:72},(_,i)=>[{type:'string',value:i+':'+ 'данные"\\😀'.repeat(45),is_null:false,precision:'source_text',representation:'data_source_string'}])}]}}}};
 const before=structuredClone(result);
 for(const tool of ['dock_node_wait','dock_node_status','dock_node_apply','dock_node_read']){
  const delivered=nodeResultReply(result,{userProfile:true,tool});
  assert.notEqual(delivered.isError,true,tool);assert.ok(bytes(delivered)<=46000);
  const value=JSON.parse(delivered.content[0].text),port=value.output.ports[0];
  assert.deepEqual(value.configuration,configuration);assert.equal(value.status,'SUCCEEDED');assert.equal(value.cleanup_complete,true);
  assert.deepEqual(value.execution,result.outcome.output.execution);assert.equal(value.package_saved,false);
  assert.deepEqual(value.output.javascript_source,result.outcome.output.output.javascript_source);
  assert.ok(port.sample_rows>0&&port.sample_rows<72);assert.equal(port.sample_complete,false);assert.equal(port.row_count,72);
  assert.deepEqual(port.schema,result.outcome.output.output.ports[0].schema);
  assert.deepEqual(port.sample.map(r=>r[0].value),result.outcome.output.output.ports[0].sample.slice(0,port.sample_rows).map(r=>r[0].value));
  assert.ok(value.limitations.some(s=>s.includes('exports.text')));
 }
 for(const state of ['resolved','pending']){
  const inspected={operation_id:'compact',status:'SUCCEEDED',action_key:'operation.inspect',effect_possible:false,output:{
   state,cleanup_confirmed:state==='resolved',effect_state:state==='resolved'?'verified':'partial_or_unverified',
   outcome:result.outcome,next_steps:[{tool:'dock_node_status',arguments:{operation_id:'compact'}}]}};
  const retained=structuredClone(inspected);
  const compact=compactActionResult(inspected,{wireSize:value=>bytes(actionReply(value,{userProfile:true}))});
  const delivered=boundedUserToolReply(actionReply(compact,{userProfile:true}),{tool:'dock_operation_inspect',operationId:'compact'});
  assert.notEqual(delivered.isError,true,state);assert.ok(bytes(delivered)<=46000);
  const value=JSON.parse(delivered.content[0].text),output=value.output.outcome.output;
  assert.deepEqual({...value.output,outcome:null},{...inspected.output,outcome:null});
  assert.deepEqual({...output,output:null,warnings:null},{...result.outcome.output,output:null,warnings:null});
  assert.ok(output.output.ports[0].sample_rows<72);assert.equal(output.output.ports[0].sample_complete,false);
  assert.ok(output.warnings.some(s=>s.includes('never repeat')&&s.includes('exports.text')));
  assert.deepEqual(inspected,retained);
 }
 assert.deepEqual(result,before);
});

test('an oversized delivery retains its verified transfer receipt and reuse flag',()=>{
 for(const reused of [undefined,true]){
  const output={status:'SUCCEEDED',upload_operation_id:'deliver:upload',destination:'/user/sales.csv',
    upload_completion_verified:true,cleanup_complete:true,reused};
  const result={operation_id:'deliver',upload_operation_id:'deliver:upload',state:'settled',
    outcome:{...output,diagnostics:'x'.repeat(50000)}};
  const reply=nodeResultReply(result,{userProfile:true,tool:'dock_artifact_delivery_status'});
  assert.equal(reply.isError,true);
  assert.equal(JSON.parse(reply.content[0].text).error.code,'USER_RESPONSE_BUDGET');
  assert.ok(bytes(reply)<=46000);
  assert.deepEqual(JSON.parse(JSON.stringify(reply.structuredContent)),JSON.parse(JSON.stringify({
    operation_id:'deliver',state:'settled',status:'SUCCEEDED',output,result_delivery:'refused',
  })));
 }
});

test('only user-v1 wait removes the structured table copy and retains the declared output schema',()=>{
 const result={operation_id:'large-js',attempt:1,state:'settled',outcome:{status:'SUCCEEDED',effect_possible:true,
  cleanup_complete:true,action_key:'node.apply',phase:'read',output:{configuration:{verified:true,readback:{kind:'javascript'}},
   output:{status:'complete',ports:[{port:0,schema:Array.from({length:6},(_,index)=>({index,name:'Field'+index,label:'Field'+index,type:'string'})),
    row_count:29,sample_rows:29,sample_complete:true,sample:Array.from({length:29},(_,row)=>Array.from({length:6},(_,column)=>({
     type:'string',is_null:false,value:row+':'+column+':'+ 'данные'.repeat(5),precision:'source_text',representation:'data_source_string'})))}]}}}};
 const before=JSON.stringify(result),value=compactNodeResult(result),original={...reply(value),structuredContent:value};
 assert.ok(bytes(original)>46000);
 const delivered=nodeResultReply(result,{userProfile:true,tool:'dock_node_wait'});
 assert.notEqual(delivered.isError,true);
 assert.ok(bytes(delivered)<=46000);
 assert.deepEqual(JSON.parse(delivered.content[0].text),value);
 const expected=structuredClone(value);delete expected.output.ports;
 assert.deepEqual(delivered.structuredContent,expected);
 assert.equal(new AjvJsonSchemaValidator().getValidator(userResultSchema)(delivered.structuredContent).valid,true);
 assert.equal(JSON.stringify(result),before);
 for(const tool of ['dock_node_apply','dock_node_status','dock_node_resume','dock_node_read','dock_node_cancel','dock_node_stop','dock_operation_inspect',undefined]){
  const bounded=nodeResultReply(result,{userProfile:true,tool});
  assert.notEqual(bounded.isError,true);assert.ok(bytes(bounded)<=46000);
  assert.deepEqual(bounded.structuredContent.configuration,result.outcome.output.configuration);
  assert.ok(bounded.structuredContent.output.ports[0].sample_rows<29);
  assert.deepEqual(nodeResultReply(result,{tool}),nodeResultReply(result));
 }
 // An oversized ordinary cell is omitted as a whole row, never sliced.
 result.outcome.output.output.ports[0].sample[0][0].value='"'.repeat(24000);
 const oversized=JSON.stringify(result),bounded=nodeResultReply(result,{userProfile:true,tool:'dock_node_wait'});
 assert.notEqual(bounded.isError,true);assert.ok(bytes(bounded)<=46000);
 assert.equal(JSON.parse(bounded.content[0].text).output.ports[0].sample_rows,0);
 assert.equal(JSON.stringify(result),oversized);
});

test('user-v1 wait preserves replies without ports and measures structured metadata as well as table text',()=>{
 for(const result of [{operation_id:'running',state:'running',progress:{pending_phase:'read'}},
  {operation_id:'settled',state:'settled',outcome:{status:'FAILED',effect_possible:false,cleanup_complete:true,
   error:{code:'TEST_REFUSAL',message:'test'},output:{output:{status:'not_requested'}}}}]){
  assert.deepEqual(nodeResultReply(result,{userProfile:true,tool:'dock_node_wait'}),nodeResultReply(result,{userProfile:true}));
 }
 const result={operation_id:'large-metadata',state:'settled',outcome:{status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,
  output:{configuration:{readback:{kind:'javascript',source:'x'.repeat(24000)}},output:{status:'complete',ports:[]}}}};
 const compact=compactNodeResult(result);
 assert.ok(bytes(reply(compact))<46000);
 assert.equal(nodeResultReply(result,{userProfile:true,tool:'dock_node_wait'}).isError,true);
});
function catalog(types) {
 const config={targetOrigin:'http://loginom.test',targetBuild:'7.4.2',redactor:createRedactor()};
 const handlers=createCandidateNodeSupport(config).nodeApplyHandlers;
 const pins={capabilityAbi:1,executorRevision:'1.3.0',actionCatalogVersion:'fixture',actionCatalogDigest:'a'.repeat(64),
   selectorCatalogDigest:'b'.repeat(64),e2eCommit:'c'.repeat(40),actionManifestDigest:'d'.repeat(64),
   catalogLifecycleStatus:'candidate',acceptanceVerified:false,acceptanceDigest:null,
   compatibilityProfile:{profile_id:'source-fixture-linux',loginom_build:'7.4.2',platform:'linux',browser:'chromium'}};
 return userActionInventory({actions:[],node_types:describeNodeTypes(types??[...[...handlers.keys()].filter(t=>t!=='programming.javascript').slice(0,31),'programming.javascript'],
   {...pins,skillRevision:'e'.repeat(64),loginomProfile:pins.compatibilityProfile},new Map(),handlers,'7.4.2'),session_manifest:pins});
}

async function packedDescribeRecovery(t,types,modes){
 const resources=await createBundledSkillFixture(t),skill=createSkillLoader({resources:resources.resources});
 const description=catalog(types);
 description.node_types=await skill.describeNodes(description.node_types,modes);
 const original=reply(description),before=JSON.stringify(original);
 t.diagnostic(types.length+'-card envelope bytes: '+bytes(original));
 assert.ok(bytes(original)>46000);
 const refused=boundedUserToolReply(original,{tool:'dock_action_describe',modes});
 assert.equal(refused.isError,true);
 const value=JSON.parse(refused.content[0].text),recovery=value.next_step;
 assert.equal(recovery.undeliverable_requests,undefined);
 const requests=[recovery.arguments,...recovery.remaining_requests];
 t.diagnostic('retry requests: '+JSON.stringify(requests));
 // Every type is requested exactly once, in its original relative order, with
 // only the original modes it supports.
 assert.deepEqual(requests.flatMap(request=>request.node_types).sort(),[...types].sort());
 for(const request of requests){
  assert.deepEqual(request.node_types,types.filter(type=>request.node_types.includes(type)));
  assert.deepEqual(request.modes,modes.filter(mode=>request.modes.includes(mode)));
  const batch=catalog(request.node_types);
  batch.node_types=await skill.describeNodes(batch.node_types,request.modes);
  const delivered=reply(batch);
  assert.notEqual(boundedUserToolReply(delivered,{tool:'dock_action_describe',modes:request.modes}).isError,true);
  assert.ok(bytes(delivered)<=46000);
  for(const card of batch.node_types)assert.deepEqual(card,description.node_types.find(node=>node.type===card.type));
 }
 assert.equal(JSON.stringify(original),before);
 return {value,requests};
}

test('oversized real node cards supply exact deliverable retries with only matching modes',async t=>{
 const types=['imports.text','programming.javascript','integration.rest_request','transform.calculator'];
 const modes=['delimited','script','request','expression'];
 const {requests}=await packedDescribeRecovery(t,types,modes);
 assert.ok(requests.length>1&&requests.length<types.length,JSON.stringify(requests));
});

// LAB-2008: six cards were split into six single requests although three fit
// together (bh-a10, lab2006-1 model.stdout:33, lab2006-3 model.stdout:41).
test('six-card refusal groups deliverable cards into fewer requests that fit',async t=>{
 const types=['imports.text','imports.excel','transform.join_data','transform.group_data','transform.sorting','exports.text'];
 const modes=['delimited','xlsx','inner','aggregate','keys'];
 const {value,requests}=await packedDescribeRecovery(t,types,modes);
 assert.ok(requests.length<=3,JSON.stringify(requests));
 assert.ok(Math.max(...requests.map(request=>request.node_types.length))>=2);
 assert.match(value.next_step.instruction,new RegExp(`^The 6 deliverable node cards are grouped into ${requests.length} node requests that each fit one reply\\. Run arguments`));
 assert.match(value.error.message,/next_step groups the cards into requests that fit\./);
 assert.doesNotMatch(JSON.stringify(value),/fewest|Up to/);
});

test('an oversized single card is reported without an identical retry or lost modes',()=>{
 const description=catalog(['imports.text']);
 description.node_types[0].guidance='"'.repeat(24000);
 const original=reply(description),before=JSON.stringify(original);
 const refused=boundedUserToolReply(original,{tool:'dock_action_describe',modes:['delimited']});
 const next=JSON.parse(refused.content[0].text).next_step;
 assert.equal(refused.isError,true);assert.equal(next.tool,undefined);assert.equal(next.arguments,undefined);
 assert.deepEqual(next.undeliverable_requests,[{node_types:['imports.text'],modes:['delimited']}]);
 // With no deliverable request the refusal does not promise a grouped next_step.
 const message=JSON.parse(refused.content[0].text).error.message;
 assert.equal(message,'Description exceeds the delivery budget; no cards delivered. Schemas and rules are intact.');
 assert.match(next.instruction,/No smaller verified request is available/);
 assert.equal(JSON.stringify(original),before);
});

test('mixed overflow splits saving actions from nodes, omits absent modes and does not retry oversized cards',()=>{
 const description=catalog(['imports.text','transform.calculator']);
 description.node_types[0].guidance='"'.repeat(24000);
 description.actions=[{action_key:'package.save_checkpoint',revision:'1',description:'Save the package'}];
 const refused=boundedUserToolReply(reply(description),{tool:'dock_action_describe'});
 const next=JSON.parse(refused.content[0].text).next_step;
 assert.deepEqual(next.arguments,{node_types:['transform.calculator']});
 assert.deepEqual(next.remaining_requests,[{action_keys:['package.save_checkpoint']}]);
 assert.deepEqual(next.undeliverable_requests,[{node_types:['imports.text']}]);
 // A single deliverable card needs no grouping sentence.
 assert.match(next.instruction,/^Run arguments/);
 assert.ok(bytes(refused)<2000);
});

test('model descriptions retain JS schema/pins and route detailed knowledge to the prepared reference',()=>{
 for(const types of [['programming.javascript'],['imports.text','programming.javascript']]){
  const value=reply(catalog(types)),before=JSON.stringify(value);
  assert.equal(boundedUserToolReply(value,{tool:'dock_action_describe'}),value);
  assert.equal(JSON.stringify(value),before);assert.ok(bytes(value)<=46000);
  const card=JSON.parse(value.content[0].text).node_types.find(node=>node.type==='programming.javascript');
  assert.equal(card.javascript_knowledge,undefined);
  assert.equal(card.knowledge_reference,'references/nodes/programming.javascript.md');
  assert.ok(card.parameter_schema.properties.source_text);assert.ok(card.session_manifest.skillRevision);
  assert.equal(card.knowledge_sha256.length,64);
  assert.equal(card.validated_for.loginom_build,'7.4.2');
  assert.equal(card.limitations,undefined,'guidance is delivered from the verified reference');
 }
 const all=reply(catalog()),before=JSON.stringify(all);assert.equal(JSON.parse(all.content[0].text).node_types.length,32);
 assert.ok(bytes(all)>46000);
 const refused=boundedUserToolReply(all,{tool:'dock_action_describe'}),value=JSON.parse(refused.content[0].text);
 assert.equal(refused.isError,true);assert.equal(value.result_delivery,'refused');
 assert.equal(value.error.scope,'whole_response');assert.equal(value.next_step.tool,'dock_action_describe');
 assert.match(value.next_step.instruction,/modes/);
 assert.ok(bytes(refused)<2000);assert.equal(JSON.stringify(all),before);
});

test('exact 46000-byte final MCP boundary includes escaped text and every additional block',()=>{
 const edge={content:[{type:'text',text:''}]};edge.content[0].text='x'.repeat(46000-bytes(edge));
 assert.equal(bytes(edge),46000);assert.equal(boundedUserToolReply(edge),edge);
 for(const changed of [{content:[{type:'text',text:edge.content[0].text+'x'}]},
   {...edge,structuredContent:{retained:'x'}},
   {content:[...edge.content,{type:'text',text:'advice'}]}]){
  assert.ok(bytes(changed)>46000);assert.equal(boundedUserToolReply(changed).isError,true);
 }
 for(const text of ['"'.repeat(24000),'\\'.repeat(24000),'\u0001'.repeat(12000),'😀'.repeat(12000)]){
  const value={content:[{type:'text',text}]};assert.ok(bytes(value)>46000);
  assert.equal(boundedUserToolReply(value).isError,true);
 }
});

test('consumer line boundary measures joined text including inter-block LF',()=>{
 const edge={content:[{type:'text',text:Array(2000).fill('x').join('\n')}]};
 assert.ok(bytes(edge)<46000);assert.equal(boundedUserToolReply(edge),edge);
 const extra={content:[{type:'text',text:edge.content[0].text+'\nx'}]};
 assert.equal(boundedUserToolReply(extra).isError,true);
 assert.equal(boundedUserToolReply({content:[...edge.content,{type:'text',text:'advice'}]}).isError,true);
});

test('JS card has an independent 20000-byte envelope budget even when the whole batch fits',()=>{
 const value=catalog(['programming.javascript']);
 value.node_types[0].session_manifest.skillRevision='"'.repeat(5000);
 const large=reply(value);assert.ok(bytes(large)<46000);assert.ok(bytes(large)>20000);
 const refused=boundedUserToolReply(large,{tool:'dock_action_describe'});
 assert.equal(refused.isError,true);assert.equal(JSON.parse(refused.content[0].text).error.scope,'javascript_description');
 assert.equal(JSON.parse(refused.content[0].text).next_step.tool,undefined);
 assert.equal(value.node_types[0].session_manifest.skillRevision,'"'.repeat(5000));
});

test('whole structured output overflow preserves the actual operation ID and makes no effect claims',()=>{
 const value={operation_id:'retained',state:'settled',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,
   exact_table:{rows:[['x'.repeat(30000)]]}};
 const original={...reply(value),structuredContent:value},before=JSON.stringify(original);
 const refused=boundedUserToolReply(original,{operationId:'competing'}),error=JSON.parse(refused.content[0].text);
 assert.equal(refused.isError,true);assert.equal(error.original_operation_id,'retained');
 assert.equal(error.status,undefined);assert.equal(error.effect_possible,undefined);assert.equal(error.cleanup_complete,undefined);
 assert.deepEqual(error.next_step.arguments,{operation_id:'retained'});assert.equal(JSON.stringify(original),before);
});

test('an oversized workspace observation does not offer operation inspection for a read-only receipt',()=>{
 const observation=actionReply({status:'SUCCEEDED',action_key:'workspace.observe',operation_id:'workspace-receipt',
   output:{details:'x'.repeat(50000)}},{observe:true,userProfile:true});
 const refused=boundedUserToolReply(observation,{tool:'dock_workspace_observe'});
 assert.equal(refused.isError,true);
 const reason=JSON.parse(refused.content[0].text);
 assert.equal(reason.error.code,'USER_RESPONSE_BUDGET');
 assert.equal(reason.original_operation_id,undefined);
 assert.equal(reason.next_step.tool,undefined);
});

test('full user node output is refused without removing rows or changing the retained checkpoint',()=>{
 // Delivery-only stress fixture; it does not attest native/UI provenance.
 const result={operation_id:'completed-js',attempt:1,state:'settled',outcome:{status:'SUCCEEDED',effect_possible:true,
   cleanup_complete:true,action_key:'node.apply',phase:'read',output:{configuration:{verified:true,readback:{kind:'javascript'}},
   output:{status:'refreshed',ports:[{port:0,schema:[{index:0,name:'Value',label:'Value',type:'string'}],
     row_count:1,sample_rows:1,sample_complete:true,read_coverage:{mode:'full'},
     sample:[[{type:'string',value:'"'.repeat(20000),is_null:false,precision:'display_text'}]]}]}}}};
 const before=JSON.stringify(result),full=nodeResultReply(result),small=nodeResultReply(result,{userProfile:true});
 assert.ok(bytes(full)>46000);assert.equal(full.isError,undefined);assert.equal(small.isError,true);
 assert.equal(JSON.parse(small.content[0].text).original_operation_id,'completed-js');
 assert.equal(JSON.stringify(result),before);assert.equal(result.outcome.output.output.ports[0].sample.length,1);
});

test('JS full configuration is retained for bounded delivery instead of a readback summary',()=>{
 const result={operation_id:'configured-js',attempt:1,state:'settled',outcome:{status:'SUCCEEDED',effect_possible:true,
   cleanup_complete:true,action_key:'node.apply',phase:'read',output:{configuration:{verified:true,mode:'script',
     readback:{kind:'javascript',output_mapping:{target_fields:Array.from({length:100},(_,index)=>({name:'Field'+index,label:'"'.repeat(240)}))}}},
     output:{status:'not_requested',ports:[]}}}};
 const before=JSON.stringify(result),refused=nodeResultReply(result,{userProfile:true});
 assert.equal(refused.isError,true);assert.equal(JSON.parse(refused.content[0].text).original_operation_id,'configured-js');
 assert.equal(JSON.stringify(result),before);assert.equal(result.outcome.output.configuration.readback_summary,undefined);
});

test('source-bound JS preview reread omits oversized rows while preserving its source binding',()=>{
 const javascript_source={source_operation_id:'created-js',source_sha256:'a'.repeat(64),source_utf8_bytes:80,
  source_lf_lines:3,settings_sha256:'b'.repeat(64),policy:'javascript-module-v1'};
 const result={operation_id:'reread-js',attempt:1,state:'settled',outcome:{status:'SUCCEEDED',effect_possible:true,
  cleanup_complete:true,action_key:'node.apply',phase:'read',output:{configuration:{status:'not_requested'},
   output:{status:'complete',javascript_source,ports:[{port:0,schema:[{index:0,name:'Value',label:'Value',type:'string'}],
    row_count:1,sample_rows:1,sample_complete:true,
    sample:[[{type:'string',value:'"'.repeat(20000),is_null:false,precision:'display_text'}]]}]}}}};
 const before=JSON.stringify(result),bounded=nodeResultReply(result,{userProfile:true});
 assert.notEqual(bounded.isError,true);assert.ok(bytes(bounded)<=46000);
 assert.deepEqual(bounded.structuredContent.output.javascript_source,javascript_source);
 assert.equal(bounded.structuredContent.output.ports[0].sample_rows,0);
 assert.equal(bounded.structuredContent.output.ports[0].sample_complete,false);
 assert.equal(JSON.stringify(result),before);assert.equal(result.outcome.output.output.ports[0].sample.length,1);
 result.outcome.output.output.ports[0].sample[0][0].value='value';
 const delivered=nodeResultReply(result,{userProfile:true});assert.equal(delivered.isError,undefined);
 assert.deepEqual(delivered.structuredContent.output.javascript_source,javascript_source);
 assert.equal(delivered.structuredContent.configuration.status,'not_requested');
});

test('real bridge MCP protocol retains knowledge after a refused prepare and continues after describe overflow',async()=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
   new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,env:{...process.env,NODE_TEST_CONTEXT:undefined}});
 assert.match(result.stdout,/# pass 1/);
 assert.match(result.stdout,/# fail 0/);
});

test('bridge describe retries fit and preserve session description admission after a refused batch',async()=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
   new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
   env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_DESCRIBE_BATCH:'1'}});
 assert.match(result.stdout,/# pass 1/);assert.match(result.stdout,/# fail 0/);
});

test('local open_package delivers its first full knowledge bundle and retains geometry only locally',async()=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
   new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
   env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_OPEN_PACKAGE:'1'}});
 assert.match(result.stdout,/# pass 1/);
 assert.match(result.stdout,/# fail 0/);
});

for(const failure of ['ordinary','oversized'])test('confirmed local package upload survives an '+failure+' open failure',async()=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
  new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
  env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_PACKAGE_OPEN_FAILURE:failure}});
 assert.match(result.stdout,/# pass 1/);
 assert.match(result.stdout,/# fail 0/);
});

for(const scenario of ['s4','union-auto-match'])test(scenario+' three-file prepare retains knowledge and inputs with 3000 bytes of headroom',async()=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
  new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
  env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_THREE_FILES:scenario}});
 assert.match(result.stdout,/# pass 1/);assert.match(result.stdout,/# fail 0/);
});


test('smoothing HP two-file prepare delivers full knowledge and native workspace within the wire budget',async t=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
  new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
  env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_SMOOTHING_HP:'1'}});
 t.diagnostic(result.stdout.match(/smoothing-hp prepare envelope bytes: [0-9]+/)[0]);
 assert.match(result.stdout,/# pass 1/);assert.match(result.stdout,/# fail 0/);
});

test('seven-file prepare delivers readiness, original operation and all authorized inputs',async t=>{
 const result=await promisify(execFile)(process.execPath,['--test','--test-reporter=tap','--experimental-test-module-mocks',
  new URL('./support/bridge-budget.mjs',import.meta.url).pathname],{maxBuffer:200000,
  env:{...process.env,NODE_TEST_CONTEXT:undefined,LOGINOM_TEST_SEVEN_FILES:'1'}});
 t.diagnostic(result.stdout.match(/seven-file prepare envelope bytes: [0-9]+/)[0]);
 assert.match(result.stdout,/# pass 1/);assert.match(result.stdout,/# fail 0/);
});
