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

async function connectionFixture(t,browser,scenario){
 const page=await browser.newPage();t.after(()=>page.close());
 await page.route('http://database.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
 await page.goto('http://database.test/');
 const flow={workflow_id:'wf',tab_tid:'tab',prefix:'MF;TF-1',navigation_path:[{tid:'module',label:'Module'},{tid:'flow',label:'Scenario'}]};
 const ref=node_id=>({document_id:'doc',workflow_id:flow.workflow_id,node_id});
 const edge={tid:flow.prefix+';Graph;Source|Output_Connection-0|Import|Input_Connection-0',source:'source',target:'import',output:'connection:0',input:'connection:0'};
 const reuse=scenario.startsWith('reuse');
 const existing=reuse||scenario.startsWith('orphan');
 const undefinedOutput=scenario==='orphan undefined output';
 const source={ref:ref('source'),type:row.IconCls,locked:false,position:{x:800,y:128},
  other_ports:[undefinedOutput?'Output_Undefined-0':'Output_Connection-0']};
 const target={ref:ref('import'),type:'imports.database',locked:false,position:{x:600,y:64}};
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:flow,dom_epoch:1,
  nodes:existing?[source,target]:[target],links:[],rest_connection_links:existing&&!undefinedOutput?[edge]:[],
  foreign_links:undefinedOutput?[edge.tid.replace('Output_Connection-0','Output_Undefined-0')]:existing?[edge.tid]:[]};
 const thirdReference=scenario==='third reference';
 const firstLinkTid=edge.tid.replace('Source|','↶Demo@0|');
 const secondEdge={...edge,source:'reference-2',target:'import-2',tid:edge.tid.replace('Source|','↶Demo@1|').replace('|Import|','|Import-2|')};
 if(thirdReference){
  graph.nodes.push({...source,ref:ref('reference-1'),position:{x:128,y:536}},
   {...source,ref:ref('reference-2')},{...target,ref:ref('import-2')});
  graph.rest_connection_links=[{...edge,source:'reference-1',tid:firstLinkTid},secondEdge];
  graph.foreign_links=graph.rest_connection_links.map(link=>link.tid);
 }
 await page.evaluate(({flow,row,scenario,other,reuse})=>{
  const make=(tid,label,handler,gesture='onclick')=>{
   const e=document.createElement('button');e.dataset.tid=tid;e.textContent=label;e[gesture]=handler;document.body.append(e);return e;
  };
  const tab=make('tab','Scenario');tab.className='x-tab-active';
  const cardRoot=document.createElement('div');
  cardRoot.textContent='Active workflow';
  document.body.append(cardRoot);
  const module={ParentNode:{ReadOnly:false},FConnectionsNode:{}},workflow={ParentNode:module};
  const reference={ParentNode:module.FConnectionsNode,FConnectionNode:{Guid:row.Guid}};
  const record={data:{...row,Data:reference}};
  const duplicate=scenario==='duplicate GUID labels'||scenario==='duplicate fallback labels';
  const otherTitle=scenario==='reuse mismatched selector'?'Other':row.Title;
  const records=duplicate||scenario==='reuse mismatched selector'?[{data:{...row,Title:otherTitle,Data:{Guid:other}}},record]:[record];
  const store={getRange:()=>records,getCount:()=>records.length,getAt:index=>records[index]};
  const controller={Node:{data:{}},FController:null};
  const audit=window.audit={reference:0,listing:0,workflow:0};
  const title=flow.prefix+';ListViewForm;cntTile;ListView;headercontainer;title_';
  const tile=make(title+'connection','Подключения',()=>{audit.listing++;show(module.FConnectionsNode,'ConnectionsViewWizard');},'ondblclick');
  const workflowTile=make(title+'flow','Scenario',()=>{audit.workflow++;show(workflow,'ModelForm');},'ondblclick');
  make('module','Module',()=>show(module,'ListViewForm'));
  const tid=flow.prefix+';Graph;';
  let source=make(tid+'Source','Source');
  const target=make(tid+'Import','Import');
  const info=make(tid+'Source;ReferenceInfo','Info',()=>{audit.reference++;});
  if(scenario==='reuse with hidden SVG duplicate'){
   source.remove();
   const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
   svg.setAttribute('width','80');
   svg.setAttribute('height','50');
   document.body.append(svg);
   const group=(suffix,fill)=>{
    const g=document.createElementNS(svg.namespaceURI,'g');
    g.dataset.tid=tid+'Source'+suffix;
    const rect=document.createElementNS(svg.namespaceURI,'rect');
    rect.setAttribute('width','80');
    rect.setAttribute('height','50');
    rect.setAttribute('fill',fill);
    rect.setAttribute('stroke','none');
    rect.setAttribute('pointer-events','all');
    g.append(rect);
    svg.append(g);
    return g;
   };
   source=group('','silver');
   group('','silver').style.display='none';
   const controls=group(';NodesControls','none');
   info.hidden=true;
   controls.onpointerenter=()=>{audit.referenceHover=true;info.hidden=false;};
  }
  const nativeTarget={FGuid:'import',FCell:{}};
  const nativeSource={FGuid:'source',FCell:{},Guid:other};
  if(scenario==='orphan null')nativeSource.FConnectionNode=null;
  if(scenario==='reuse'||scenario==='reuse mismatched selector'||scenario==='orphan stale GUID')nativeSource.FReferenceGuid=row.Guid;
  if(scenario==='reuse missing known card')nativeSource.FReferenceGuid=other;
  const referenceType={};
  if(['orphan stale GUID','reuse with hidden SVG duplicate','reuse other module','reuse other module without parent'].includes(scenario)){
   const referencedNode=scenario==='orphan stale GUID'?null:scenario==='reuse other module'?{Guid:other,ParentNode:{}}
    :scenario==='reuse other module without parent'?{Guid:other}:reference;
   nativeSource.GetData=()=>({Component:{Engine:{ReferencedNode:Promise.resolve(referencedNode)}}});
   window.safeCast=(component,type)=>type===referenceType?component:null;
  }
  const diagram={FNodes:{FCollection:[nativeTarget,nativeSource]},
   FmxGraph:{view:{getState:cell=>({shape:{node:cell===nativeTarget.FCell?target:source}})}}};
  let pnlConnections;
  if(!reuse){
   const model=flow.prefix+';ModelForm;';
   const root=model+'pnlConnections;headercontainer;text_Root>Текущий_модуль';
   const rootText=make(root+';TreeText','Current module');
   const expand=make(root+';TreeExpander','Expand');
   const vendors=make(model+'pnlVendorsContainer;p.h;p.t','Components');
   const canvas=document.createElement('div');canvas.dataset.tid=model+'cmpDiagram';
   canvas.style.cssText='position:fixed;left:250px;top:140px;width:900px;height:470px;background:white';
   document.body.append(canvas);canvas.append(target);
   target.style.cssText='position:absolute;left:600px;top:64px;width:56px;height:104px';
   Object.assign(diagram.FmxGraph,{container:canvas});
   Object.assign(diagram.FmxGraph.view,{scale:1,translate:{x:0,y:0}});
   const wrapper=document.createElement('div');
   wrapper.style.cssText='position:fixed;left:20px;top:140px;width:100px;height:40px';
   if(scenario==='clipped row')wrapper.style.overflow='hidden';
   document.body.append(wrapper);
   if(scenario==='duplicate GUID labels')pnlConnections={getView:()=>({
    getRecord:el=>({data:{modelNode:{Guid:Promise.resolve(el.dataset.recordid==='wanted'?row.Guid:other)}}}),
   })};
   let drag=false;
   expand.onclick=()=>{
    if(scenario==='animated row'){
     wrapper.className='x-tree-animator-wrap';
     setTimeout(()=>{wrapper.className='';},350);
    }
    for(const id of duplicate?['other','wanted']:['wanted']){
     const item=make(root+'>Demo;TreeText','Demo');
     const treeRow=document.createElement('div');treeRow.dataset.recordid=id;
     wrapper.append(treeRow);treeRow.append(item);
     if(scenario==='clipped row')item.style.width='340px';
     item.onmousedown=()=>{
      audit.drags=(audit.drags??0)+1;
      audit.draggedRecord=id;
      drag=!item.closest('.x-tree-animator-wrap')&&!wrapper.getAnimations().some(a=>a.playState==='running');
     };
    }
   };
   if(scenario==='sliding accordion'){
    expand.onclick();
    rootText.hidden=wrapper.hidden=true;
    make(model+'pnlConnectionsContainer;p.h;p.t','Connections',()=>{
     rootText.hidden=wrapper.hidden=false;
     wrapper.animate([{transform:'translateY(160px)'},{transform:'none'}],450);
    });
   }
   vendors.onclick=()=>{wrapper.hidden=true;};
   if(scenario==='covered drop point'){
    const cover=document.createElement('div');
    cover.style.cssText='position:fixed;left:360px;top:335px;width:120px;height:80px;background:white';
    document.body.append(cover);
   }
   canvas.onmouseup=()=>{
    if(!drag)return;
    audit.dropped=true;
    if(scenario==='masked graph'){
     const mask=document.createElement('div');mask.className='x-mask-msg';mask.textContent='Loading';
     document.body.append(mask);setTimeout(()=>mask.remove(),350);
    }
   };
  }
  function show(node,kind){
   controller.Node.data.node=node;
   controller.FController={constructor:{name:kind},FView:{el:{dom:document.body}},Store:store,FDiagram:diagram,Items:{pnlConnections}};
   tile.hidden=workflowTile.hidden=node!==module;
  }
  show(workflow,'ModelForm');
  window.bg={IBGReferenceNodeComponent:referenceType,app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller,el:{dom:cardRoot}})}}}}}},
   ext:{GetStoreSource:viewStore=>viewStore}};
  window.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['workflow',{phase:'verified',workflowId:flow.workflow_id,
   nodeTargetWorkflowNode:workflow,tab,packageNode:module.ParentNode}]])};
 },{flow,row,scenario,other,reuse});
 let dropReads=0;
 const boundPage={
  evaluate:async(fn,input)=>{
   if(!input?.types)return page.evaluate(fn,input);
   if(await page.locator(':is([role="dialog"],.bg-mask-message,.x-mask-msg):visible').count())throw Error('Graph is blocked');
   const dropped=await page.evaluate(()=>window.audit.dropped);
   if(!dropped)return graph;
   if(!thirdReference)return {...graph,nodes:[...graph.nodes,source]};
   const firstLink={...graph.rest_connection_links[0],tid:firstLinkTid.replace('@0','@2')};
   const nodes=graph.nodes.map(node=>node.ref.node_id==='reference-1'?{...node,position:{x:136,y:544}}:node);
   nodes.push({...source,other_ports:++dropReads===1?[]:source.other_ports});
   return {...graph,nodes,dom_epoch:2,rest_connection_links:[secondEdge,firstLink],foreign_links:[secondEdge.tid,firstLink.tid]};
  },
  evaluateHandle:(fn,input)=>page.evaluateHandle(fn,input),
  locator:selector=>page.locator(selector),
  waitForTimeout:ms=>page.waitForTimeout(ms),
  mouse:page.mouse,
 };
 const {makePostgresDatabaseConnectionCode}=await import('../lib/imports-database-postgres-connection.mjs');
 const invoke=selector=>{
  const code=makePostgresDatabaseConnectionCode({document_id:'doc',workflow_ref:flow,origin:'http://database.test',build:'7.4.2',
   connection:selector,existing_target:existing?ref('import'):undefined,deadline:Date.now()+4500});
  return new Function('page','return ('+code+')(page)')(boundPage);
 };
 return {page,invoke,graph};
}

async function launchBrowser(t){
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 return browser;
}

test('existing PostgreSQL link is reused using its stored GUID',async t=>{
 const {page,invoke}=await connectionFixture(t,await launchBrowser(t),'reuse');
 const reused=await invoke({connection_label:'Demo'});
 assert.equal(reused.verified,true,JSON.stringify(reused));
 assert.deepEqual(reused.connection,{...match,reference_node_id:'source'});
 assert.equal(reused.effect_possible,false);
 assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:1,workflow:1});
});

test('existing PostgreSQL link is reused with a hidden SVG duplicate and overlapping NodesControls',async t=>{
 const {page,invoke}=await connectionFixture(t,await launchBrowser(t),'reuse with hidden SVG duplicate');
 const reused=await invoke({connection_id:id});
 assert.equal(reused.verified,true,JSON.stringify(reused));
 assert.deepEqual(reused.connection,{...match,reference_node_id:'source'});
 assert.equal(reused.effect_possible,false);
 assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:1,workflow:1});
});

function assertCleanRefusal(result,graph,error){
 assert.equal(result.verified,false,JSON.stringify(result));
 assert.equal(result.cleanup_complete,true,JSON.stringify(result));
 assert.equal(result.effect_possible,false);
 assert.equal(result.pre_target_checkpoint.postgres_refused,true);
 assert.deepEqual(result.pre_target_checkpoint.graph,graph);
 assert.match(result.error,error);
}

test('orphaned PostgreSQL links leave a clean pre-target checkpoint',async t=>{
 const browser=await launchBrowser(t);
 const cases=[['orphan null',0],['orphan stale GUID',0],['orphan undefined output',0],['reuse missing known card',1]];
 for(const [scenario,visits] of cases)await t.test(scenario,async t=>{
  const {page,invoke,graph}=await connectionFixture(t,browser,scenario);
  assertCleanRefusal(await invoke({connection_id:id}),graph,/orphaned.*replace_reference/);
  assert.equal(await page.locator('[role="dialog"]:visible').count(),0);
  assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:visits,workflow:visits});
 });
});

test('a live link to another module is refused without treating it as orphaned',async t=>{
 const browser=await launchBrowser(t);
 for(const [scenario,visits] of [['reuse other module',0],['reuse other module without parent',1]])await t.test(scenario,async t=>{
  const {page,invoke,graph}=await connectionFixture(t,browser,scenario);
  const result=await invoke({connection_id:id});
  assertCleanRefusal(result,graph,/belongs to another module/);
  assert.doesNotMatch(result.error,/orphaned|replace_reference/);
  assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:visits,workflow:visits});
 });
});

test('an existing PostgreSQL link refuses a different card in the same inventory',async t=>{
 const {page,invoke,graph}=await connectionFixture(t,await launchBrowser(t),'reuse mismatched selector');
 for(const selector of [{connection_id:other},{connection_label:'Other'},{connection_id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}])
  assertCleanRefusal(await invoke(selector),graph,/Import already links to a different connection/);
 assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:3,workflow:3});
});

test('a PostgreSQL link with unavailable identity is refused on the workflow',async t=>{
 const {page,invoke,graph}=await connectionFixture(t,await launchBrowser(t),'reuse unknown identity');
 assertCleanRefusal(await invoke({connection_id:id}),graph,/PostgreSQL reference identity unavailable/);
 assert.deepEqual(await page.evaluate(()=>window.audit),{reference:0,listing:0,workflow:0});
});

test('adds one PostgreSQL reference from the palette to a reachable canvas point',async t=>{
 const browser=await launchBrowser(t);
 for(const scenario of ['sliding accordion','animated row','clipped row','covered drop point','masked graph','third reference'])await t.test(scenario,async t=>{
  const {page,invoke}=await connectionFixture(t,browser,scenario);
  const result=await invoke({connection_label:'Demo'});
  assert.equal(result.verified,true,JSON.stringify(result));
  assert.deepEqual(result.connection,{...match,reference_node_id:'source'});
  assert.equal(await page.evaluate(()=>window.audit.drags),1);
 });
});

test('palette drag selects the exact modelNode GUID when labels and data-tids are duplicated',async t=>{
 const browser=await launchBrowser(t);
 const {page,invoke}=await connectionFixture(t,browser,'duplicate GUID labels');
 const result=await invoke({connection_id:id});
 assert.equal(result.verified,true,JSON.stringify(result));
 assert.deepEqual(result.connection,{...match,reference_node_id:'source'});
 assert.equal(await page.evaluate(()=>window.audit.draggedRecord),'wanted');
});

test('palette drag refuses duplicate labels when the tree exposes no GUID',async t=>{
 const {page,invoke}=await connectionFixture(t,await launchBrowser(t),'duplicate fallback labels');
 const result=await invoke({connection_id:id});
 assert.equal(result.verified,false);
 assert.match(result.error,/Connection palette label is ambiguous/);
 assert.equal(result.effect_possible,false);
 assert.equal(await page.evaluate(()=>window.audit.drags),undefined);
});
