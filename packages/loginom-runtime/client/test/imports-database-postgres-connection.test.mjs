import test from 'node:test';
import assert from 'node:assert/strict';
import {selectPostgresConnection} from '../lib/imports-database-postgres-connection.mjs';

const id='01234567-89ab-cdef-0123-456789abcdef';
const other='fedcba98-7654-3210-fedc-ba9876543210';
const row={Guid:'{'+id.toUpperCase()+'}',Title:'Demo',ConnectionPath:'pg.example.test:5432:demo',
 IconCls:'bg-vendor-icon-postgresunidacdbconnection',Group:'PostgreSQL'};
const select=(rows,selector,linked)=>selectPostgresConnection(rows,selector,linked);
const match={kind:'postgres',connection_id:id,label:'Demo',connection_path:row.ConnectionPath};

test('module inventory resolves a PostgreSQL connection by GUID or exact label',async()=>{
 assert.deepEqual(await select([row],{connection_id:id}),match);
 assert.deepEqual(await select([{...row,Guid:undefined,FConnectionNode:{Guid:Promise.resolve(id)}}],{connection_label:'Demo'}),match);
 await assert.rejects(select([row],{connection_label:'demo'}),/not found/);
 await assert.rejects(select([row,{...row,Guid:other}],{connection_label:'Demo'}),/ambiguous/);
 await assert.rejects(select([{...row,IconCls:'bg-vendor-icon-sqliteunidacdbconnection'}],{connection_id:id}),/not PostgreSQL/);
 await assert.rejects(select([{...row,ConnectionPath:''}],{connection_id:id}),/empty/);
});

test('already linked import only admits the exact requested source GUID',async()=>{
 assert.deepEqual(await select([row],{connection_label:'Demo'},id),match);
 assert.deepEqual(await select([row],{},id),match);
 await assert.rejects(select([row],{connection_id:id},other),/different connection/);
});

test('existing PostgreSQL link is reused after ReferenceInfo proves its GUID',async t=>{
 const {chromium}=await import('playwright-core');
 const {makePostgresDatabaseConnectionCode}=await import('../lib/imports-database-postgres-connection.mjs');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route('http://database.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
 await page.goto('http://database.test/');
 const flow={workflow_id:'wf',tab_tid:'tab',prefix:'MF;TF-1',navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Scenario'}]};
 const ref=node_id=>({document_id:'doc',workflow_id:flow.workflow_id,node_id});
 const edge={tid:flow.prefix+';Graph;Source|Output_Connection-0|Import|Input_Connection-0',source:'source',target:'import',output:'connection:0',input:'connection:0'};
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:flow,dom_epoch:1,
  nodes:[{ref:ref('source'),type:row.IconCls,locked:false},{ref:ref('import'),type:'imports.database',locked:false}],
  links:[],rest_connection_links:[edge],foreign_links:[edge.tid]};
 await page.evaluate(({flow,row})=>{
  const make=(tid,label,handler,gesture='onclick')=>{
   const e=document.createElement('button');e.dataset.tid=tid;e.textContent=label;e[gesture]=handler;document.body.append(e);return e;
  };
  const tab=make('tab','Scenario');tab.className='x-tab-active';
  const module={ParentNode:{ReadOnly:false},FConnectionsNode:{}},workflow={ParentNode:module};
  const reference={ParentNode:module.FConnectionsNode,FConnectionNode:{Guid:row.Guid}};
  const record={data:{...row,Data:reference}};
  const store={getRange:()=>[record],getCount:()=>1,getAt:()=>record};
  const controller={Node:{data:{}},FController:null};
  const audit=window.audit={reference:0,listing:0,workflow:0};
  const title=flow.prefix+';ListViewForm;cntTile;ListView;headercontainer;title_';
  const tile=make(title+'connection','Подключения',()=>{audit.listing++;show(module.FConnectionsNode,'ConnectionsViewWizard');},'ondblclick');
  const scenario=make(title+'flow','Scenario',()=>{audit.workflow++;show(workflow,'ModelForm');},'ondblclick');
  make('module','Module',()=>show(module,'ListViewForm'));
  const tid=flow.prefix+';Graph;';
  make(tid+'Source','Source');
  const target=make(tid+'Import','Import');
  make(tid+'Source;ReferenceInfo','Info',()=>{audit.reference++;show(reference,'ConnectionsViewWizard');});
  const nativeTarget={FGuid:'import',FCell:{}};
  const diagram={FNodes:{FCollection:[nativeTarget]},FmxGraph:{view:{getState:()=>({shape:{node:target}})}}};
  function show(node,kind){
   controller.Node.data.node=node;
   controller.FController={constructor:{name:kind},FView:{el:{dom:document.body}},Store:store,FDiagram:diagram};
   tile.hidden=scenario.hidden=node!==module;
  }
  show(workflow,'ModelForm');
  window.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}},
   ext:{GetStoreSource:viewStore=>viewStore}};
  window.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['workflow',{phase:'verified',workflowId:flow.workflow_id,
   nodeTargetWorkflowNode:workflow,tab,packageNode:module.ParentNode}]])};
 },{flow,row});
 const boundPage={
  evaluate:(fn,input)=>input?.types?graph:page.evaluate(fn,input),
  evaluateHandle:(fn,input)=>page.evaluateHandle(fn,input),
  locator:selector=>page.locator(selector),
  waitForTimeout:ms=>page.waitForTimeout(ms),
 };
 const invoke=selector=>{
  const code=makePostgresDatabaseConnectionCode({document_id:'doc',workflow_ref:flow,origin:'http://database.test',build:'7.4.2',
   connection:selector,existing_target:ref('import'),deadline:Date.now()+2500});
  return new Function('page','return ('+code+')(page)')(boundPage);
 };
 const reused=await invoke({connection_label:'Demo'});
 assert.equal(reused.verified,true,JSON.stringify(reused));
 assert.deepEqual(reused.connection,{...match,reference_node_id:'source'});
 assert.equal(reused.effect_possible,false);
 const refused=await invoke({connection_id:other});
 assert.equal(refused.verified,false);assert.equal(refused.cleanup_complete,true);
 assert.equal(refused.pre_target_checkpoint.postgres_refused,true);
 assert.deepEqual(await page.evaluate(()=>window.audit),{reference:2,listing:2,workflow:2});
});
