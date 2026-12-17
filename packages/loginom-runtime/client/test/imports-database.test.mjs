import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDatabaseImportPath,validateDatabaseImportParameters,databaseImportParametersSchema,readOnlySelect} from '../lib/imports-database-parameters.mjs';
import {databaseImportReadback,createDatabaseImportNodeSupport} from '../lib/imports-database-node.mjs';
import {databaseConnectionCapability} from '../lib/imports-database-connection.mjs';
import {NODE_TYPES,describeNodeTypes} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {nodeApplyInputSchema} from '../lib/node-api.mjs';
import {createActionRuntime} from '../lib/executor.mjs';

const request=(over={})=>({target:{kind:'new',type:'imports.database'},inputs:[],variable_inputs:[],mappings:[],finish:'execute',read:{ports:[0]},...over});
const table={database:{database_path:'/own/people.db',table:'People'}};
const sql={database:{database_path:'/own/people.db',sql:'SELECT Amount, Id, Label FROM People WHERE Active = 1 ORDER BY Id DESC'}};

test('imports.database is a registered import with one table output and an own parameter key',()=>{
 const card=NODE_TYPES['imports.database'];
 assert.equal(card.title,'База данных');assert.equal(card.palette_group,'Импорт');assert.equal(card.icon_class,'bg-vendor-icon-dbimport');
 assert.deepEqual([card.tabular_inputs,card.tabular_outputs,card.modes],[0,1,['table','sql']]);
 assert.match(card.semantics,/SQLite/);
 assert.ok(nodeApplyInputSchema.properties.target.properties.type.enum.includes('imports.database'));
 assert.ok(['table','sql'].every(m=>nodeApplyInputSchema.properties.mode.enum.includes(m)));
 assert.deepEqual(nodeApplyInputSchema.properties.parameters.properties.database,databaseImportParametersSchema.properties.database);
 const support=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 assert.equal(support.nodeApplyHandlers.get('imports.database').revision,'database-import-sqlite-v1');
 const [described]=describeNodeTypes(['imports.database'],{},new Map(),support.nodeApplyHandlers,'7.4.2');
 assert.ok(Buffer.byteLength(JSON.stringify(described))<=12000);
});

test('table and sql modes accept exact settings',()=>{
 validateDatabaseImportParameters(table,'table',request());
 validateDatabaseImportParameters(sql,'sql',request());
 validateDatabaseImportParameters({},'table',request({target:{kind:'existing',type:'imports.database',ref:{}}}));
 validateDatabaseImportParameters(table,'table',request({finish:'done',read:{ports:[]}}));
});

for(const extension of ['.db','.sqlite','.SQLITE3','.db3','.S3DB','.sl3','.sl2']){
 test(`accepts SQLite storage paths ending in ${extension}`,()=>{
  const path=`/own/people${extension}`;
  assert.equal(validateDatabaseImportPath(path),path);
  validateDatabaseImportParameters({database:{...table.database,database_path:path}},'table',request());
 });
}

test('refuses unsupported SQLite extensions and invalid storage paths',()=>{
 const invalidPaths=[
  '/own/people.dat','/own/people.csv','/own/people.txt','/own/people.sdb',
  '/own/people.db.bak','/own/people','/own/people.',
  '/own/../people.sqlite','own/people.db','/own/people?.sqlite','/own/people.sqlite\n',
 ];
 const message=/database_path must be one absolute storage path/;
 for(const path of invalidPaths){
  assert.throws(()=>validateDatabaseImportPath(path),message,JSON.stringify(path));
  assert.throws(()=>validateDatabaseImportParameters({database:{...table.database,database_path:path}},'table',request()),message,JSON.stringify(path));
 }
});

test('refuses non-SELECT or compound SQL before any gesture',()=>{
 for(const q of ['DELETE FROM People','INSERT INTO People VALUES (7)','SELECT 1; DROP TABLE People','WITH x AS (SELECT 1) DELETE FROM People',
  'ATTACH DATABASE \'/x.db\' AS x','PRAGMA table_info(People)','SELECT * FROM People -- comment','SELECT /* c */ 1','UPDATE People SET Id=1',
  'SELECT * FROM People WHERE Id = :id','SELECT * FROM %Table%','select 1;select 2','  ','VACUUM','SELECT load_extension(\'x\')'])
  assert.throws(()=>validateDatabaseImportParameters({database:{database_path:'/own/people.db',sql:q}},'sql',request()),/Database import/,q);
 assert.equal(readOnlySelect("SELECT 'DELETE; --' AS t FROM \"Update\""),true);
 assert.equal(readOnlySelect('SELECT Id FROM People ORDER BY Id;'),true);
});

test('refuses mode mixes and unsupported request shapes',()=>{
 const bad=[
  [{database:{database_path:'/own/people.db',table:'People',sql:'SELECT 1'}},'table'],
  [{database:{database_path:'/own/people.db',sql:'SELECT 1'}},'table'],
  [{database:{database_path:'/own/people.db',table:'People'}},'sql'],
  [{database:{database_path:'/own/people.db',table:'People',fields:['Id']}},'table'],
  [{database:{database_path:'/own/people.db'}},'table'],
  [{},'table'],
  [{database:{database_path:'/own/people.db',table:'People'},source:{}},'table'],
 ];
 for(const [p,m] of bad)assert.throws(()=>validateDatabaseImportParameters(p,m,request()),/Database import/,JSON.stringify(p));
 assert.throws(()=>validateDatabaseImportParameters(table,'table',request({inputs:[{source:{},output:0,input:0}]})),/no table input/);
 assert.throws(()=>validateDatabaseImportParameters(table,'table',request({read:{ports:[1]}})),/output 0/);
 assert.throws(()=>validateDatabaseImportParameters(table,'table',request({mappings:[{direction:'output',port:0}]})),/mapping/);
});

test('readback reports observed connection, source and output fields of this node',()=>{
 const node={document_id:'d',workflow_id:'w',node_id:'n'},op='op';
 const ctx={...node,verified:true};
 const field=(name,type)=>({name,label:name,type,data_kind:type==='string'?'Дискретный':'Непрерывный',record_id:name});
 const fields=[field('Id','integer'),field('Label','string')];
 const phase=(phase,value)=>({phase,status:'verified',receipt_id:op+':'+phase,value:{verified:true,cleanup_complete:true,...value}});
 const phases=[
  phase('configure',{configuration:{verified:true,node_context:ctx,mode:'table',table:'People',database_path:'/own/people.db',connection:{database_path:'/own/people.db',reference_node_id:'c'}}}),
  phase('node_finish',{settings_applied:true,mode:'done',node_context:ctx}),
  phase('output_mapping',{native_mapping:{verified:true,inventory_complete:true,source_identity_verified:true,autosync:true,source_fields:fields,
   target_fields:fields.map((f,index)=>({...f,index,excluded:false,source:f}))},finish:{verified:true}}),
  phase('finish',{settings_applied:true,mode:'execute',node_context:ctx}),
 ];
 const r=databaseImportReadback({node,phases,operation_id:op});
 assert.equal(r.kind,'database_import');assert.equal(r.mode,'table');assert.equal(r.table,'People');
 assert.deepEqual(r.connection,{database_path:'/own/people.db',reference_node_id:'c'});
 assert.deepEqual(r.output_mapping.fields.map(f=>[f.name,f.type]),[['Id','integer'],['Label','string']]);
 assert.throws(()=>databaseImportReadback({node:{...node,node_id:'other'},phases,operation_id:op}),/Database import/);
});

test('node support exposes the connection preflight and link before inputs',()=>{
 const support=createDatabaseImportNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation:{id:'op',parameters:{...request(),parameters:table,mode:'table'}},execute:async()=>{},onRecord:async v=>v,now:Date.now,receiptOptions:()=>({})});
 assert.equal(typeof drivers.beforeTarget,'function');assert.equal(typeof drivers.mapPorts,'function');
});

test('sql readback has no output mapping: its schema materializes on Execute',async()=>{
 const node={document_id:'d',workflow_id:'w',node_id:'n'},op='op',ctx={...node,verified:true};
 const phase=(phase,value)=>({phase,status:'verified',receipt_id:op+':'+phase,value:{verified:true,cleanup_complete:true,...value}});
 const phases=[
  phase('configure',{configuration:{verified:true,node_context:ctx,mode:'sql',sql:'SELECT Id FROM People',database_path:'/own/people.db',connection:null}}),
  phase('node_finish',{settings_applied:true,mode:'done',node_context:ctx}),
  phase('output_mapping',{deferred_schema:true,not_applicable:true,scope:'sql_schema_materialized_on_execute'}),
  phase('finish',{settings_applied:true,mode:'execute',node_context:ctx}),
 ];
 const r=databaseImportReadback({node,phases,operation_id:op});
 assert.equal(r.mode,'sql');assert.equal(r.output_mapping,null);assert.equal(r.receipt_ids.length,4);
 const postgres={provider:'postgres',connection_id:'01234567-89ab-cdef-0123-456789abcdef',label:'Demo',reference_node_id:'c'};
 const configured=phases[0].value.configuration;
 const pg=databaseImportReadback({node,operation_id:op,phases:[
  phase('configure',{configuration:{...configured,database_path:'pg.example.test:5432:demo',connection:postgres}}),...phases.slice(1),
 ]});
 assert.deepEqual(pg.connection,postgres);assert.equal(Object.hasOwn(pg,'database_path'),false);
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {validateActionParameters}=await import('../lib/action-catalog.mjs');
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 const result=readback=>({operation_id:op,status:'SUCCEEDED',effect_possible:true,phases:[],node,
  execution:{status:'not_requested',execution_id:null},
  output:{status:'not_refreshed',evidence_ref:null,execution_id:null,ports:[]},
  package_saved:false,cleanup_complete:true,warnings:[],configuration:{status:'applied',readback}});
 const sqlite={...r,connection:{database_path:r.database_path,reference_node_id:'c'}};
 for(const readback of [r,sqlite,pg]){
  assert.doesNotThrow(()=>validateActionParameters(nodeApplyResultSchema,result(readback)));
  const validation=validate(result(readback));
  assert.equal(validation.valid,true,validation.errorMessage);
 }
 for(const readback of [sqlite,pg]){
  assert.equal(validate(result({...readback,connection:{...readback.connection,password:'fixture-only'}})).valid,false);
 }
 // A table import still requires the native mapping inventory.
 assert.throws(()=>databaseImportReadback({node,phases:phases.map(p=>p.phase==='configure'?phase('configure',{configuration:{...p.value.configuration,mode:'table',table:'People'}}):p),operation_id:op}),/Database import/);
});

// Existing node with parameters:{} keeps its saved source. The Node side checks
// that source after the configure step, before node_finish and Execute.
async function configureExisting(saved,mode){
 const calls=[];
 const req={...request({target:{kind:'existing',type:'imports.database',ref:{}}}),document_id:'d',workflow_ref:{workflow_id:'w',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},parameters:{},mode};
 const node={document_id:'d',workflow_id:'w',node_id:'n'};
 const operation={id:'op',parameters:req,deadline:Date.now()+60000,nodeApply:{request:req,node,phases:[]}};
 const execute=async code=>{calls.push(code);
  return {status:'SUCCEEDED',operation_id:'op:n1',action_key:'node.database.configure.internal',phase:'configure',effect_possible:true,cleanup_complete:true,
   output:{verified:true,cleanup_complete:true,effect_possible:true,configuration:{verified:true,node_context:{...node,verified:true},database_path:'/own/people.db',pages:['DoneWizard'],...saved}},error:null,trace:[]};};
 const support=createDatabaseImportNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation,execute,onRecord:async v=>v,now:Date.now,receiptOptions:()=>({})});
 const result=drivers.configureCalculator({document_id:'d',workflow_ref:req.workflow_ref,node,deadline:operation.deadline},{});
 return {result,calls};
}
const noExecute=calls=>{assert.equal(calls.length,1);assert.ok(calls.every(c=>!/btnExecute|execute_wizard|btnDone|finish_wizard/.test(c)));};

test('existing node: saved non-SELECT SQL is refused after configure, before Done and Execute',async()=>{
 for(const sql of ['DELETE FROM People','PRAGMA table_info(People)','WITH x AS (SELECT 1) DELETE FROM People']){
  const {result,calls}=await configureExisting({mode:'sql',sql},'sql');
  await assert.rejects(result,/Database import: saved sql of this node is not one read-only SELECT.*nothing was executed/,sql);
  noExecute(calls);
 }
});

test('existing node: saved mode must match the requested mode',async()=>{
 let r=await configureExisting({mode:'sql',sql:'SELECT Id FROM People'},'table');
 await assert.rejects(r.result,/configured in mode sql, the request has mode table/);noExecute(r.calls);
 r=await configureExisting({mode:'table',table:'People'},'sql');
 await assert.rejects(r.result,/configured in mode table, the request has mode sql/);noExecute(r.calls);
 r=await configureExisting({mode:'sql',sql:'SELECT Id FROM People ORDER BY Id'},'sql');
 assert.equal((await r.result).configuration.sql,'SELECT Id FROM People ORDER BY Id');
 r=await configureExisting({mode:'table',table:'People'},'table');
 assert.equal((await r.result).configuration.table,'People');
});

test('SQL refusal names the forbidden word and the WITH rule',()=>{
 const refusal=q=>{try{validateDatabaseImportParameters({database:{database_path:'/own/people.db',sql:q}},'sql',request());}catch(e){return e.message;}assert.fail(q);};
 assert.match(refusal('SELECT replace(Label,\'a\',\'b\') FROM People'),/word "replace" outside quotes is refused; quote/);
 assert.match(refusal('SELECT Begin FROM People'),/"Begin"/);
 assert.match(refusal('WITH x AS (SELECT 1) SELECT * FROM x'),/WITH is refused, even a reading one/);
 assert.equal(readOnlySelect('SELECT "Begin", "Release" FROM People'),true);
});

// LAB-1595: a saved connection labelled by its long .db path renders a TreeText
// wider than the clipping palette panel (x=108…715.81, panel ends at x=318).
// Its full-element centre lies over the graph SVG; only the visible part hits.
const document_={documentElement:{}};
const wideLabel=async({visible=true}={})=>{
 const tid='module',svg={},panel={},wrap={},calls=[];
 const el={getBoundingClientRect:()=>({x:108,y:226,left:108,top:226,right:715.81,bottom:244,width:607.81,height:18}),parentElement:wrap,
  closest:s=>s==='[data-tid]'?el:null,getAttribute:()=>tid,contains:n=>n===el};
 wrap.parentElement=panel;panel.parentElement=svg.parentElement=document_.documentElement;
 panel.getBoundingClientRect=()=>({left:0,top:100,right:318,bottom:700});
 const styles=new Map([[wrap,{overflowX:'visible',overflowY:'visible'}],[panel,{overflowX:'hidden',overflowY:'auto'}]]);
 const saved={document:globalThis.document,innerWidth:globalThis.innerWidth,innerHeight:globalThis.innerHeight,getComputedStyle:globalThis.getComputedStyle};
 Object.assign(globalThis,{document:{...document_,elementFromPoint:(x,y)=>visible&&x>=108&&x<318&&y>=226&&y<244?el:svg},innerWidth:1280,innerHeight:800,getComputedStyle:a=>styles.get(a)});
 const locator=sel=>({count:async()=>sel.includes('x-mask')?0:1,evaluate:async fn=>fn(el),evaluateAll:async()=>[],isVisible:async()=>false,locator});
 const page={evaluateHandle:async()=>({dispose(){}}),evaluate:async()=>true,locator,waitForTimeout:ms=>new Promise(r=>setTimeout(r,Math.min(ms,5))),
  mouse:{click:async(x,y)=>{calls.push({x,y});throw Error('stop after first click');}}};
 const flow={workflow_id:'flow',tab_tid:'tab',prefix:'MF;TF-1',navigation_path:[{tid,label:'Module'},{tid:'flow',label:'Flow'}]};
 const readGraph=async()=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref:flow,nodes:[]});
 try{return {calls,result:await databaseConnectionCapability(page,{deadline:Date.now()+300,document_id:'doc',workflow_ref:flow,connection:{name:'/x.db',database_path:'/x.db'}},readGraph)};}
 finally{Object.assign(globalThis,saved);}
};
test('a control wider than its clipping panel is clicked inside its visible part',async()=>{
 const {calls,result}=await wideLabel();
 assert.equal(calls.length,1,JSON.stringify(result));
 assert.ok(calls[0].x>=108&&calls[0].x<318&&calls[0].y===235,JSON.stringify(calls[0]));
 assert.match(result.error,/stop after first click/);
});

test('an unreachable control times out naming the wait it was in, without a click',async()=>{
 const {calls,result}=await wideLabel({visible:false});
 assert.deepEqual(calls,[]);
 assert.equal(result.verified,false);
 assert.match(result.error,/^Database connection: operation deadline exceeded while waiting for reachable module$/);
});

test('PostgreSQL import admits exactly one existing source selector and safe SELECT syntax',()=>{
 const id='{01234567-89AB-CDEF-0123-456789ABCDEF}';
 const label='PostgreSQL demo';
 for(const source of [{connection_id:id},{connection_label:label}]){
  validateDatabaseImportParameters({database:{...source,table:'analytics.metrics'}},'table',request());
  validateDatabaseImportParameters({database:{...source,sql:'SELECT id::text, "into" FROM public.demo_items'}},'sql',request());
 }
 for(const source of [{},{connection_id:'bad'},{connection_label:' '},{connection_id:id,connection_label:label},
  {connection_id:id,database_path:'/own/people.db'},{connection_label:label,password:'sentinel'}]){
  assert.throws(()=>validateDatabaseImportParameters({database:{...source,table:'demo_items'}},'table',request()),/Database import:/);
 }
 for(const sql of ['INSERT INTO t VALUES (1)','UPDATE t SET x=1','DELETE FROM t','DROP TABLE t','TRUNCATE t',
  'COPY t TO STDOUT','CALL f()','DO NULL','SELECT id INTO t FROM s','GRANT SELECT ON t TO admin','SET ROLE admin',
  'EXPLAIN SELECT 1','SELECT 1; SELECT 2','WITH t AS (SELECT 1) SELECT * FROM t','SELECT 1 FROM t FOR SHARE']){
  assert.throws(()=>validateDatabaseImportParameters({database:{connection_id:id,sql}},'sql',request()),/Database import:/,sql);
 }
 validateDatabaseImportParameters({database:{database_path:'/own/people.db',sql:'SELECT comment FROM People'}},'sql',request());
});

test('PostgreSQL SELECT refuses restricted function calls and accepts ordinary reads',()=>{
 const pg=sql=>validateDatabaseImportParameters({database:{connection_label:'Demo',sql}},'sql',request());
 for(const call of ["pg_terminate_backend(1)","pg_read_file('/fixture/input')","pg_sleep(1)",
  "lo_import('/fixture/input')","set_config('work_mem','1MB',false)","nextval('s')","setval('s',1)",
  "currval('s')","lastval()","dblink('demo','SELECT 1')","txid_current_snapshot()",
  "query_to_xml('SELECT 1',true,false,'')","cursor_to_xml('c',1,true,false,'')",
  "table_to_xml('t',true,false,'')","pg_catalog.NEXTVAL ('s')"]){
  assert.throws(()=>pg('SELECT '+call),/PostgreSQL function call .* is refused/,call);
 }
 pg("SELECT COUNT(*), SUM(amount)::double precision, COALESCE(label, 'pg_sleep(1)'), DATE_TRUNC('day', ts) FROM public.demo_items");
 pg('SELECT pg_status, "lo_status" FROM public.demo_items');
 validateDatabaseImportParameters({database:{database_path:'/own/people.db',sql:'SELECT pg_status(id) FROM People'}},'sql',request());
 for(const source of [{connection_label:'Demo'},{database_path:'/own/people.db'}])
  assert.throws(()=>validateDatabaseImportParameters({database:{...source,sql:'WITH x AS (SELECT 1) SELECT * FROM x'}},'sql',request()),
   /WITH is refused/);
});

test('PostgreSQL SELECT refuses restricted functions named with double quotes',()=>{
 const pg=sql=>validateDatabaseImportParameters({database:{connection_label:'Demo',sql}},'sql',request());
 for(const [sql,fn] of [
  ['SELECT "pg_backend_pid"()','pg_backend_pid'],
  [`SELECT "nextval"('s')`,'nextval'],
  ['SELECT pg_catalog."pg_sleep"(1)','pg_sleep'],
 ]){
  assert.throws(()=>pg(sql),new RegExp(`PostgreSQL function call "${fn}" is refused`),sql);
 }
 pg(`SELECT "pg_status", "nextval", 'nextval(1)' AS note FROM "public"."demo_items"`);
 pg(`SELECT "nextval(1)", "owner's name" FROM "public"."demo_items"`);
 validateDatabaseImportParameters({database:{database_path:'/own/people.db',sql:'SELECT "nextval"(id) FROM People'}},'sql',request());
});

test('PostgreSQL SELECT refuses Unicode-escaped identifiers with a specific reason',()=>{
 const pg=sql=>validateDatabaseImportParameters({database:{connection_label:'Demo',sql}},'sql',request());
 for(const sql of ['SELECT U&"pg_sleep"(1)',`SELECT U&"!0070g_sleep" UESCAPE '!'(1)`]){
  assert.throws(()=>pg(sql),/PostgreSQL Unicode-escaped identifiers are refused/,sql);
 }
 pg(`SELECT 'U&"pg_sleep"(1)' AS note FROM public.demo_items`);
});

test('PostgreSQL authentication refusal closes the owned DBImportWizard and releases runNodeApply',async()=>{
 const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
 const node={document_id:'doc',workflow_id:'wf',node_id:'import'};
 const root_tid=workflow_ref.prefix+';WizrdMCF';
 const graph={complete:true,interaction_ready:true,document_id:node.document_id,workflow_ref,
  nodes:[{ref:node,type:'imports.database',label:'Import',position:{x:128,y:64},inputs:[],outputs:[0],locked:false}],
  links:[],foreign_links:[]};
 const config={targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'};
 const support=createDatabaseImportNodeSupport(config);
 const verified={verified:true,cleanup_complete:true,effect_possible:false};
 const records=[],gestures=[];
 let surface='graph';
 const observe=()=>{
  const wizard=surface==='graph'?{status:'absent'}:{status:'observed',root_tid,root_ref:'wizard',
   stage:null,stage_status:'unrecognized',owner_context:{status:'observed'}};
  const ui={elements:[],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}};
  if(surface==='wizard')ui.elements.push({ref:'ui-close',tid:root_tid+';btnClose',allowed_actions:['click']});
  if(surface==='confirmation'){
   ui.dialogs.push({ref:'question',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'});
   ui.masks.push({ref:'wizard',kind:'modal_background'});
   ui.elements=['yes','no'].map((name,i)=>({ref:'ui-'+name,tid:'msgbox;tlb;'+name,label:i?'Нет':'Да',
    signature:{dialog_ref:'question'},allowed_actions:i?['click']:['click','confirm_wizard_close']}));
  }
  return {status:'SUCCEEDED',output:{wizard,ui,workflow_ref,origin:config.targetOrigin,loginom_build:config.targetBuild,
   dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,verified:true,surface:surface==='graph'?'graph':'wizard',locked:surface!=='graph'}}};
 };
 const runtime=createActionRuntime({
  pinned:{actions:new Map(),selectors:new Map()},
  execute:async()=>assert.fail('Unexpected public transport'),
  onRecord:async record=>{records.push(record);return record;},
  nodeTargetAdapterFactory:()=>({
   observe:async()=>structuredClone(graph),preflight:async()=>{},
   verifyWorkflow:async()=>({status:'SUCCEEDED',...verified,document_id:node.document_id,workflow_ref}),
  }),
  nodeApplyHandlers:support.nodeApplyHandlers,
  nodeApplyDriverFactory:options=>{
   const drivers=support.nodeApplyDriverFactory({...options,execute:async code=>{
    const step=records.findLast(record=>record.phase==='node_step_prepared');
    const receipt={status:'SUCCEEDED',operation_id:step?.internal_operation_id,effect_possible:true,cleanup_complete:true};
    if(code.includes('node.database.connection.internal'))return {...receipt,action_key:'node.database.connection.internal',
     effect_possible:false,output:{...verified,connection:{kind:'postgres',connection_id:'pg',label:'Demo',
      connection_path:'pg.example.test:5432:demo',reference_node_id:'reference'}}};
    if(code.includes('node.database.configure.internal')){
     assert.equal(surface,'wizard');
     return {...receipt,status:'AMBIGUOUS',action_key:'node.database.configure.internal',
      output:{verified:false,effect_possible:true,cleanup_complete:true,login_prompt_cancelled:true},
      error:{message:'Database import: PostgreSQL requested authentication. Enter the password directly in Studio, then retry.'}};
    }
    if(code.includes('"mode":"observe"'))return observe();
    assert.match(code,/"mode":"act"/);
    gestures.push(step.action.verb);
    if(step.action.ref==='ui-close'){
     assert.equal(surface,'wizard');
     surface='confirmation';
    }else{
     assert.equal(step.action.ref,'ui-yes');
     assert.equal(surface,'confirmation');
     surface='graph';
    }
    return {...receipt,action_key:'ui.act'};
   }});
   return {...drivers,mapPorts:async()=>verified,openWizard:async()=>{surface='wizard';return verified;},
    finish:async()=>assert.fail('Authentication refusal must stop before applying settings')};
  },
 });
 const req=request({contract_revision:'1.0.0',document_id:node.document_id,workflow_ref,
  target:{kind:'existing',type:'imports.database',ref:node},mode:'table',
  parameters:{database:{connection_label:'Demo',table:'public.people'}},read:{ports:[0],sample_rows:5,require_exact_numbers:false},
  budgets:{configure_ms:10000,execute_ms:1000,total_ms:15000}});
 for(const operation_id of ['import-first','import-next']){
  const result=await runtime.runNodeApply({...req,operation_id});
  assert.match(result.error?.message??'',/PostgreSQL requested authentication/);
  assert.equal(surface,'graph');
  assert.equal(result.status,'FAILED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.pending_phase,null);
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.ok(records.some(record=>record.operation_id===operation_id&&record.phase==='node_phase_refused'
   &&record.receipt.phase==='configure'&&record.receipt.cleanup_complete===true
   &&record.receipt.verification==='database_import_login_prompt_refused'));
 }
 assert.deepEqual(gestures,['click','confirm_wizard_close','click','confirm_wizard_close']);
});
