import test from 'node:test';
import assert from 'node:assert/strict';
import {restQueryEncoderRequest,createRestRequestNodeSupport} from '../lib/rest-request-node.mjs';
import {createJavascriptCodeNodeSupport} from '../lib/javascript-code-node.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {validateNodeApplyRequest,applyNode} from '../lib/node-apply.mjs';

const request=()=>({operation_id:'rest',contract_revision:'1.0.0',document_id:'doc',
 workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Flow'}]},
 inputs:[{source:{document_id:'doc',workflow_id:'flow',node_id:'import'},output:0,input:0}],
 parameters:{query_parameters:[{name:'Key',field:'Key'}]},budgets:{total_ms:600000}});

function savedPlainInput(connected=false,foreign=false){
 const node={document_id:'doc',workflow_id:'flow',node_id:'rest'};
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:node},
  mode:'request',parameters:{},inputs:[],mappings:[],finish:'execute',read:{ports:[]}};
 const calls=[],graph={complete:true,document_id:foreign?'foreign':'doc',workflow_ref:r.workflow_ref,
  nodes:[{ref:node,type:'integration.rest_request'}],links:connected?[{source:'source',output:0,target:'rest',input:0}]:[],foreign_links:[]};
 const operation={id:r.operation_id,parameters:r,deadline:Date.now()+60000,nodeApply:{request:r,node},
  nodeTargetAdapter:{observe:async()=>{calls.push('graph');return graph;}}};
 const drivers=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,
  now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),execute:async()=>{calls.push('open port');throw Error('native port mapping reached');}});
 return {calls,run:()=>drivers.mapPorts([],{receipt_id:'rest:input_mapping',document_id:'doc',workflow_ref:r.workflow_ref,node,deadline:operation.deadline})};
}
test('saved parameterless REST with no data link skips the unconnected port wizard',async()=>{
 const f=savedPlainInput(),result=await f.run();
 assert.equal(result.verified,true);assert.equal(result.not_applicable,true);
 assert.deepEqual(f.calls,['graph']);
});
test('saved REST with an existing table still uses the native port mapping',async()=>{
 const f=savedPlainInput(true);
 await assert.rejects(f.run(),/native port mapping reached/);
 assert.equal(f.calls.includes('open port'),true);
});
test('absence of a REST data link requires the complete owned graph',async()=>{
 const f=savedPlainInput(false,true);
 await assert.rejects(f.run(),/owned graph/);
 assert.deepEqual(f.calls,['graph']);
});

test('plain GET with a table reaches connection validation without creating a query encoder',async()=>{
 const r={...request(),target:{kind:'new',type:'integration.rest_request'},
  parameters:{connection:{name:'Plain',base_url:'https://httpbin.org/status/200'},query_parameters:[]}};
 const operation={id:r.operation_id,parameters:r},events=[];
 const support=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>{events.push(e);return e;},receiptOptions:()=>({}),
  execute:async code=>{assert.match(code,/rest_connection/);throw Error('connection validation reached');}});
 await assert.rejects(drivers.beforeTarget({deadline:Date.now()+60000}),/connection validation reached/);
 assert.equal(operation.restQueryEncoder,undefined);
 assert.equal(events.some(e=>e.operation_id?.startsWith('rest-url-')),false);
});

function encode(source,rows){
 const output=[];
 const InputTable={RowCount:rows.length,Get:(row,name)=>rows[row][name]};
 const OutputTable={Append:()=>output.push({}),Set:(name,value)=>{output.at(-1)[name]=value;}};
 new Function('InputTable','OutputTable',source.slice(source.indexOf('\n')+1))(InputTable,OutputTable);
 return output;
}

test('C1 query encoder preserves the complete UTF-8 body and NULL without encoding it',()=>{
 const r=request();r.parameters.body_field='Body';
 const child=restQueryEncoderRequest(r,2500,1000);
 const bodies=['{"note":"Привет & + /"}','',null];
 const rows=encode(child.parameters.source_text,bodies.map(Body=>({Key:'a b&я',Body})));
 assert.deepEqual(rows,bodies.map(Body=>({Key:'a%20b%26%D1%8F',Body})));
 assert.deepEqual(child.parameters.columns.map(c=>c.name),['Key','Body']);
});

test('FOR query encoder accepts safe integer offsets, preserving strings, NULL and raw body types',()=>{
 // live2a-rest execution-events.jsonl:777: integer Limit/Skip reached the string-only encoder.
 const r=request();r.parameters.query_parameters=[{name:'limit',field:'Limit'},{name:'skip',field:'Skip'}];
 const child=restQueryEncoderRequest(r,2500,1000);
 assert.deepEqual(encode(child.parameters.source_text,[{Limit:2,Skip:0},{Limit:2,Skip:2},{Limit:2,Skip:4}]),
  [{Limit:'2',Skip:'0'},{Limit:'2',Skip:'2'},{Limit:'2',Skip:'4'}]);
 assert.deepEqual(encode(child.parameters.source_text,[{Limit:Number.MAX_SAFE_INTEGER,Skip:null}]),[{Limit:'9007199254740991',Skip:null}]);
 for(const Limit of [1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,true,{}])assert.throws(()=>encode(child.parameters.source_text,[{Limit,Skip:0}]),/raw string/);
 r.parameters.body_field='Body';
 assert.throws(()=>encode(restQueryEncoderRequest(r,2500,1000).parameters.source_text,[{Limit:2,Skip:0,Body:3}]),/raw string/);
});

test('REST-generated codec preserves raw query values through URL parsing, including ampersands and UTF-8',()=>{
 const original=request(),before=structuredClone(original),child=restQueryEncoderRequest(original,2500,1000);
 const raw=['a b&я','x/y?','%26+#+=','😀\r\n','',null];
 const rows=encode(child.parameters.source_text,raw.map(Key=>({Key})));
 assert.deepEqual(rows.map(r=>r.Key===null?null:new URL('https://echo.test/?Key='+r.Key).searchParams.get('Key')),raw);
 assert.equal(rows[0].Key,'a%20b%26%D1%8F');
 assert.equal(rows[2].Key,'%2526%2B%23%2B%3D');
 assert.throws(()=>encode(child.parameters.source_text,[{Key:1.5}]),/raw string/);
 assert.deepEqual(original,before);
 assert.deepEqual(child.budgets,{configure_ms:1500,execute_ms:1500,total_ms:1500});
 assert.equal(child.finish,'execute');
 assert.deepEqual(child.read.ports,[]);
});

test('codec deduplicates bound fields and quotes their technical names as data',()=>{
 const r=request(),name='Key");throw Error("injected");/*';
 r.parameters.query_parameters=[{name:'a',field:name},{name:'b',field:name}];
 const child=restQueryEncoderRequest(r,2500,1000);
 assert.equal(child.parameters.columns.length,1);
 assert.deepEqual(encode(child.parameters.source_text,[{[name]:'&'}]),[{[name]:'%26'}]);
 assert.throws(()=>restQueryEncoderRequest({...r,inputs:[]},2500,1000),/explicit table input/);
 assert.throws(()=>restQueryEncoderRequest(r,1000,1000),/deadline elapsed/);
});

test('generated child request uses the installed JavaScript contract and bounded operation IDs',()=>{
 const r=request();r.operation_id='x'.repeat(128);
 const child=restQueryEncoderRequest(r,2500,1000);
 const support=createJavascriptCodeNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2',redactor:createRedactor()});
 assert.doesNotThrow(()=>validateNodeApplyRequest(child,support.nodeApplyHandlers));
 assert.ok(child.operation_id.length<=128);
 assert.notEqual(child.operation_id,restQueryEncoderRequest({...r,operation_id:'y'.repeat(128)},2500,1000).operation_id);
});

test('D17 third REST encoder does not reuse the two preceding rendered node labels',()=>{
 const children=['rest-ruble','rest-weather','rest-currency'].map(operation_id=>
  restQueryEncoderRequest({...request(),operation_id},2500,1000));
 const labels=children.map(child=>child.target.label);
 assert.equal(new Set(labels).size,3,'independent encoders must not rename to the same rendered label');
 assert.equal(restQueryEncoderRequest({...request(),operation_id:'rest-currency'},3500,1100).target.label,labels[2]);
 const support=createJavascriptCodeNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2',redactor:createRedactor()});
 for(const child of children)assert.doesNotThrow(()=>validateNodeApplyRequest(child,support.nodeApplyHandlers));
 assert.equal(new Set(children.map(child=>child.operation_id)).size,3);
 assert.ok(children.every(child=>child.parameters.source_text===children[0].parameters.source_text));
});

test('D82 existing connected REST refuses before effects and directs changed queries to a separate connection',async()=>{
 for(const [source,output] of [['owned-encoder',0],['foreign-source',0],['import',1]]) {
  const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
   mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false},
   budgets:{configure_ms:600000,execute_ms:600000,total_ms:600000}};
  r.parameters.connection={name:'Echo',base_url:'https://echo.test/anything'};
  const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,
   nodes:[{ref:r.target.ref,type:'integration.rest_request'},{ref:{node_id:source},type:'programming.javascript'}],
   links:[{source,output,target:'rest',input:0}]},before=structuredClone(graph),calls=[],events=[];
  const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>{calls.push('observe');return graph;}}};
  const support=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
  const drivers=support.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),
   execute:async()=>assert.fail('No browser mutation or encoder operation may start')});
  const result=await applyNode({request:r,operation,handlers:support.nodeApplyHandlers,
   drivers:{...drivers,prepareTarget:async(_,ctx)=>drivers.beforeTarget(ctx)},record:async e=>{events.push(e);return e;}});
  assert.equal(result.status,'NOT_APPLIED');assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
  assert.deepEqual(calls,['observe']);assert.deepEqual(graph,before);
  assert.match(result.error.message,/next_step: 1\) dock_node_apply with a NEW operation_id/);
  assert.match(result.error.message,/dock_node_delete the replaced REST rest/);
  assert.match(result.error.message,/NEW integration.rest_request target/);assert.match(result.error.message,/NEW unique connection name and base_url/);
  assert.match(result.error.message,/reuse.*only.*unchanged/);
  assert.doesNotThrow(()=>validateNodeApplyRequest({...r,target:{kind:'new',type:'integration.rest_request'},
   parameters:{...r.parameters,connection:{name:'Echo with Source',base_url:'https://echo.test/anything'}}},support.nodeApplyHandlers));
  assert.equal(events.some(e=>e.operation_id!==r.operation_id),false);
  assert.doesNotThrow(()=>validateNodeApplyRequest({...r,inputs:[],parameters:{},finish:'done'},support.nodeApplyHandlers));
 }
});

test('D19 empty inputs names the executable same-source retry instead of reading empty settings',()=>{
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
  mode:'request',finish:'execute',inputs:[],mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:600000,execute_ms:600000,total_ms:600000}};
 r.parameters.connection={name:'Echo',base_url:'https://echo.test/anything'};
 const support=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 assert.throws(()=>validateNodeApplyRequest(r,support.nodeApplyHandlers),/next_step:.*same raw source.*finish=execute/);
});

test('D88 the explicitly confirmed connected source is preserved before connection validation',async()=>{
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
  mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 r.parameters.connection={name:'Echo',base_url:'https://echo.test/anything'};
 const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,nodes:[
  {ref:r.target.ref,type:'integration.rest_request',inputs:[0],outputs:[0,1]},
  {ref:r.inputs[0].source,type:'imports.text',inputs:[],outputs:[0]}],links:[{source:'import',output:0,target:'rest',input:0}]};
 const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>graph}};
 const events=[];
 const support=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>{events.push(e);return e;},receiptOptions:()=>({}),execute:async code=>{assert.match(code,/rest_connection/);throw Error('connection validation reached');}});
 await assert.rejects(drivers.beforeTarget({deadline:Date.now()+60000}),/connection validation reached/);
 assert.equal(operation.restQueryEncoder,undefined,'the confirmed input must not get another encoder');
 assert.equal(operation.restQueryInput,undefined,'the existing data edge must not be authorized for replacement');
 assert.equal(events.some(e=>e.operation_id?.startsWith('rest-url-')),false);
});

// LAB-1904 r5/model.stdout:65→80: the refusal named only "a NEW REST", so the
// continuation left the old REST and duplicated union, Calculator and Export.
test('LAB-1904 refusal names the replaced REST, its generated encoder and each consumer to reconnect',async()=>{
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
  mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:600000,execute_ms:600000,total_ms:600000}};
 r.parameters.connection={name:'Echo audience',base_url:'https://echo.test/anything/audience'};
 const id=node_id=>({document_id:'doc',workflow_id:'flow',node_id});
 const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,nodes:[
  {ref:id('rest'),type:'integration.rest_request'},{ref:id('import'),type:'imports.text'},
  {ref:id('old'),type:'programming.javascript',label:'URL query encoding '+'d'.repeat(32)},
  {ref:id('union'),type:'transform.col_union_data'},{ref:id('calc'),type:'transform.calculator'}],
  // The old encoder reads another table than the request names.
  links:[{source:'sheet',output:0,target:'old',input:0},{source:'old',output:0,target:'rest',input:0},
   {source:'rest',output:1,target:'union',input:1},{source:'rest',output:0,target:'union',input:0},
   {source:'import',output:0,target:'union',input:2},{source:'union',output:0,target:'calc',input:0}],
  rest_connection_links:[{tid:'t',source:'conn',target:'rest',output:'connection:0',input:'connection:0'}]},before=structuredClone(graph);
 graph.nodes.push({ref:id('conn'),type:'bg-vendor-icon-restclientconnection',label:'↶Echo'});before.nodes.push(structuredClone(graph.nodes.at(-1)));
 const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>structuredClone(graph)}};
 const support=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),
  execute:async()=>assert.fail('No browser mutation or encoder operation may start')});
 const error=await drivers.beforeTarget({deadline:Date.now()+60000}).then(()=>assert.fail('must refuse'),e=>e);
 assert.equal(error.nodePhaseRefusal.effect_possible,false);assert.equal(operation.restQueryEncoder,undefined);
 assert.match(error.message,/dock_node_delete the replaced REST rest and then its generated URL encoder old, then its connection reference conn that no other REST uses \(NodeRef only, no label\)\./);
 assert.match(error.message,/transform\.col_union_data union inputs:\[\{output:0,input:0\},\{output:1,input:1\}\]/);
 assert.doesNotMatch(error.message,/calc|import inputs|existing REST and its input are preserved/);
 assert.match(error.message,/Do not duplicate the union, Calculator or Export/);
 // ab-1904-f r5/model.stdout:70→161: an unlabeled new REST took 'REST-запрос@0' beside the old one and the Save graph check failed.
 assert.match(error.message,/NEW integration.rest_request target with a NEW unique target.label/);
 assert.deepEqual(graph,before);
 // A reference shared with another REST is never offered for deletion.
 graph.rest_connection_links.push({tid:'t2',source:'conn',target:'other',output:'connection:0',input:'connection:0'});
 const sharedError=await drivers.beforeTarget({deadline:Date.now()+60000}).then(()=>null,e=>e);
 assert.doesNotMatch(sharedError.message,/connection reference/);
 graph.nodes[2].label='Parse response';
 const user=await createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation:{...operation,restQueryEncoder:undefined},now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),execute:async()=>assert.fail('no effect')})
  .beforeTarget({deadline:Date.now()+60000}).then(()=>null,e=>e);
 assert.doesNotMatch(user.message,/URL encoder old/,'a user JavaScript node is never offered for deletion');
});

// LAB-1904: a new URL on the REST input already fed by its encoder reaches the
// saved-connection refusal (rest-connection.mjs:148); it must name the replacement.
test('LAB-1904 changed connection on an existing REST names the same replacement steps',async()=>{
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
  inputs:[{source:{document_id:'doc',workflow_id:'flow',node_id:'old'},output:0,input:0}],
  mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 r.parameters.connection={name:'Echo audience',base_url:'https://echo.test/anything/audience'};
 const id=node_id=>({document_id:'doc',workflow_id:'flow',node_id});
 const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,nodes:[
  {ref:id('rest'),type:'integration.rest_request'},{ref:id('import'),type:'imports.text'},
  {ref:id('old'),type:'programming.javascript',label:'URL query encoding '+'d'.repeat(32)},{ref:id('union'),type:'transform.col_union_data'}],
  links:[{source:'import',output:0,target:'old',input:0},{source:'old',output:0,target:'rest',input:0},
   {source:'rest',output:0,target:'union',input:0},{source:'rest',output:1,target:'union',input:1},{source:'import',output:0,target:'union',input:2}]};
 const before=structuredClone(graph),calls=[];
 const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>{calls.push('observe');return structuredClone(graph);}}};
 const refusal=message=>async()=>{calls.push('connection');return {status:'NOT_APPLIED',action_key:'node.rest.connection.internal',operation_id:operation.id+':n'+operation.nodeStepSequence,
  phase:'connection',effect_possible:false,cleanup_complete:true,error:{message},output:{verified:false}};};
 const run=async message=>{operation.nodeStepSequence=0;calls.length=0;
  const drivers=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),execute:refusal(message)});
  return drivers.beforeTarget({deadline:Date.now()+60000}).then(()=>assert.fail('must refuse'),e=>e);};
 const error=await run('REST connection: requested connection differs from the existing REST reference; use a new REST target and operation_id');
 assert.match(error.message,/requested connection differs.*next_step: 1\) dock_node_apply with a NEW operation_id/);
 assert.match(error.message,/dock_node_delete the replaced REST rest and then its generated URL encoder old \(NodeRef only, no label\)\./);
 assert.match(error.message,/transform\.col_union_data union inputs:\[\{output:0,input:0\},\{output:1,input:1\}\]/);
 assert.deepEqual(calls,['observe','connection','observe']);assert.deepEqual(graph,before);
 // #1408: a changed query list on the saved connection is the same replacement case.
 const other=await run('REST connection: saved query parameters differ; use a NEW connection name for another query list');
 assert.match(other.message,/saved query parameters differ.*next_step: 1\) dock_node_apply with a NEW operation_id/);
 assert.deepEqual(calls,['observe','connection','observe']);assert.deepEqual(graph,before);
 const foreign=await run('REST connection: package, module or active tab changed');
 assert.equal(foreign.message,'REST connection: package, module or active tab changed');assert.deepEqual(calls,['observe','connection']);
});

// #1408: a new query list on an existing REST without a data link reached the saved-connection refusal
// only after the generated encoder existed; that child effect then kept release from settling.
test('#1408 existing REST checks its saved connection before creating a query encoder',async()=>{
 const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'flow',node_id:'rest'}},
  mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 r.parameters.connection={name:'Echo',base_url:'https://echo.test/anything'};
 const id=node_id=>({document_id:'doc',workflow_id:'flow',node_id});
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:r.workflow_ref,
  nodes:[{ref:id('rest'),type:'integration.rest_request'},{ref:id('import'),type:'variables.to_table'}],links:[]};
 const before=structuredClone(graph),calls=[],events=[];
 const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>{calls.push('observe');return structuredClone(graph);}}};
 const drivers=createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,now:Date.now,
  onRecord:async e=>{events.push(e);return e;},receiptOptions:()=>({}),
  execute:async code=>{
   if(!/rest_connection/.test(code))throw Error('encoder started before the saved connection check');
   calls.push('connection');
   return {status:'AMBIGUOUS',action_key:'node.rest.connection.internal',action_revision:'1',operation_id:operation.id+':n'+operation.nodeStepSequence,
    phase:'connection',effect_possible:true,cleanup_complete:true,
    output:{verified:false,effect_possible:true,cleanup_complete:true,pre_target_checkpoint:{graph:before,connection:r.parameters.connection}},
    error:{code:'REST_STEP_UNCONFIRMED',message:'REST connection: saved query parameters differ; use a NEW connection name for another query list'},trace:[]};
  }});
 const error=await drivers.beforeTarget({deadline:Date.now()+60000}).then(()=>assert.fail('must refuse'),e=>e);
 assert.match(error.message,/saved query parameters differ.*next_step: 1\) dock_node_apply with a NEW operation_id/);
 assert.deepEqual(calls,['observe','connection','observe']);
 assert.equal(operation.restQueryEncoder,undefined);
 assert.equal(events.some(e=>e.operation_id?.startsWith('rest-url-')),false);
 assert.deepEqual(graph,before);
});

// A REST edit (headers, for one) repeats the raw table, while input 0 holds the
// encoder this runtime generated from it: that is the same source.
test('an existing REST behind its own query encoder keeps it while the bindings stay and gets a new one for others',async()=>{
 const id=node_id=>({document_id:'doc',workflow_id:'flow',node_id});let made=0;const all=[];
 const support=()=>createRestRequestNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2',prepareRestQueryEncoder:async()=>{all.at(-1).push('encoder');return {source:id('fresh'+ ++made),output:0,input:0};}});
 const run=async(node,{change=()=>{},parameters={},enc='enc',method='GET',edited}={})=>{
  const r={...request(),target:{kind:'existing',type:'integration.rest_request',ref:id('rest')},mode:'request',finish:'execute',mappings:[],read:{ports:[],sample_rows:0,require_exact_numbers:false}};
  r.parameters={connection:{name:'Echo'},query_parameters:[{name:'Key',field:'Source'}],headers:[{name:'X-Trace',value:'2'}],...parameters};
  const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,
   nodes:[{ref:id('rest'),type:'integration.rest_request'},{ref:id('import'),type:'imports.text'},{ref:id(enc),type:'programming.javascript',label:'URL query encoding '+'d'.repeat(32)}],
   links:[{source:'import',output:0,target:enc,input:0},{source:enc,output:0,target:'rest',input:0}]};
  change(graph);const calls=[];all.push(calls);
  const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>structuredClone(graph)}};
  const drivers=node.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),
   execute:async code=>{assert.match(code,/rest_connection/);calls.push('connection');return {status:'SUCCEEDED',action_key:'node.rest.connection.internal',action_revision:'1',operation_id:operation.id+':n'+operation.nodeStepSequence,
    phase:'connection',effect_possible:false,cleanup_complete:true,output:{verified:true,effect_possible:false,cleanup_complete:true,connection:{name:'Echo',method},...(edited?{connection_edited:{before:{method:'GET',base_url:'https://echo.test/get',query_parameters:['Key'],...edited}}}:{})},error:null,trace:[]};}});
  const result=await drivers.beforeTarget({deadline:Date.now()+60000}).catch(error=>error);
  return {result,operation,calls,input:result.target_inputs?.[0].source.node_id};
 };
 // An encoder of an earlier session: headers and another URL leave it, another query list or method does not.
 for(const [edited,method] of [[undefined,'GET'],[{base_url:'https://echo.test/other'},'GET']]){
  const kept=await run(support(),{edited,method});assert.equal(kept.input,'enc');assert.deepEqual(kept.calls,['connection']);
  assert.equal(kept.operation.restQueryInput,undefined);assert.equal(kept.operation.restEncodedInput,true);
 }
 for(const [edited,method] of [[{query_parameters:['Old']},'GET'],[{method:'POST'},'GET']]){
  const swapped=await run(support(),{edited,method});assert.deepEqual(swapped.calls,['connection','encoder']);
  assert.deepEqual(swapped.operation.restQueryInput,{edge:{source:'enc',output:0,target:'rest',input:0},encoder:id(swapped.input),retired:id('enc'),delete_retired:false});assert.equal(swapped.operation.restEncodedInput,false);
 }
 // One made in this session is known by its columns: another column, one more or a body asks for a new one, the same ones do not.
 for(const [parameters,again] of [[{},false],[{query_parameters:[{name:'Key',field:'Other'}]},true],[{query_parameters:[{name:'Key',field:'Source'},{name:'Two',field:'Other'}]},true],[{body_field:'Body'},true]]){
  const node=support(),first=await run(node,{edited:{query_parameters:[]}}),second=await run(node,{enc:first.input,parameters});
  assert.deepEqual(second.calls,again?['connection','encoder']:['connection'],JSON.stringify(parameters));assert.equal(second.input===first.input,!again);
  if(again)assert.equal(second.operation.restQueryInput.delete_retired,true,'the encoder of this session goes away with its bindings');
 }
 // Not this runtime's encoder, or an encoder of another table: still refused.
 for(const change of [g=>g.nodes[2].label='Parse',g=>g.links[0].source='other',g=>g.links[0].output=1,g=>g.links.push({source:'enc',output:0,target:'else',input:0})]){
  const refused=await run(support(),{change});
  assert.match(refused.result.message,/different raw source or output/);assert.deepEqual(refused.calls,[]);
 }
 // The first query list of a REST fed by its raw table puts an encoder in between; one the user feeds himself stays direct.
 const direct=g=>{g.nodes.splice(2);g.links=[{source:'import',output:0,target:'rest',input:0}];};
 const first=await run(support(),{change:direct,edited:{query_parameters:[]}});
 assert.deepEqual(first.calls,['connection','encoder']);assert.deepEqual(first.operation.restQueryInput,{edge:{source:'import',output:0,target:'rest',input:0},encoder:id(first.input)});
 // The connection is changed but the encoder did not come up: the repeated request must not send the raw values.
 const node=support(),again=await run(node,{change:direct,edited:{query_parameters:[]}});assert.deepEqual(again.calls,['connection','encoder']);
 const repeated=await run(node,{change:direct});assert.deepEqual(repeated.calls,['connection','encoder']);assert.equal(repeated.operation.restQueryInput.edge.source,'import');
 const own=await run(support(),{change:direct,edited:{query_parameters:['Old']}});
 assert.deepEqual(own.calls,['connection']);assert.equal(own.input,'import');
});
