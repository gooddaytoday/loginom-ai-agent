import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runInContext} from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {origin,scriptGraphFixture} from './support/workspace-ui-fixture.mjs';

const filterType='transform.filter_data';
const prefix='MF;TF-1;Graph;';
const cases={
  filter:{label:'Filter',icon:'filterdata',type:filterType,inputs:[['Sorting',0,0]]},
  savedFilter:{label:'PackageName',icon:'filterdata',type:filterType,inputs:[['Order_ASC',0,0]]},
  join:{label:'Join',icon:'joindata',type:'transform.join_data',inputs:[['Left',2,0],['Right',0,1]],
    settings:{mode:'full',caseSensitive:true,includeJoinedKeys:true,keys:[['LKey','RKey'],['LPart','RPart']]}},
  source:{label:'Import',icon:'importtextfile',type:'imports.text',inputs:[],settings:{separator:';',hasHeader:true}},
  connection:{label:'Request',icon:'restclient',type:'integration.rest_request',inputs:[['Connection',0,0,'Connection']],
    settings:{method:'GET',path:'/example'}},
  variable:{label:'Filter',icon:'filterdata',type:filterType,inputs:[['Variables',0,0,'Var']]},
};
const linkTid=(source,output,target,input,kind='Data')=>prefix+`${source}|Output_${kind}-${output}|${target}|Input_${kind}-${input}`;
const cloneTool='dock_scenario_clone_node';
const recovering=['binding returns after 160 ms','between reads: missing binding','between reads: detached binding','open diagram update'];

function bindPortKind(link,kind) {
  if (kind==='Connection') {
    link.FSourcePort.FSubType=link.FTargetPort.FSubType=6;
  }
  if (kind==='Var') {
    link.FSourcePort.FSubType=link.FTargetPort.FSubType=3;
    const edge=link.FCell;
    edge.source=link.FSourcePort.FCell;
    edge.target=link.FTargetPort.FCell;
    for (const port of [edge.source,edge.target]) (port.edges??=[]).push(edge);
  }
}

async function exerciseClone(t,{fault,kind='filter',limits,offscreen=false,finalReadMs,deliveryMs=0,alternatePorts=false,afterSave,
  contextMenu=kind==='savedFilter',changeOnScroll}={}) {
  const example=cases[kind];
  const savedFilter=kind==='savedFilter';
  const {page,tid,node,byTid,model,input,body}=scriptGraphFixture(example.label,'bg-vendor-icon-'+example.icon);
  if (kind==='source') {
    node.FPorts[0].FCollection.length=0;
    input.remove();
  }
  const expectedSettings=example.settings??{conditions:[{column:'PackageName',operator:'not_null',type:'string'}]};
  const requestedNodeId=savedFilter?'00000000-0000-4000-8000-000000000101':'42e7502e-9fbb-4bff-8188-2e907fed167c';
  node.FGuid=requestedNodeId;
  node.FLabel.FRawValue=example.label;
  node.FCell.geometry={x:100,y:100};
  node.data=structuredClone(expectedSettings);
  page.app.Version='7.4.2';
  page.context.innerWidth=1000;
  page.context.innerHeight=800;
  const originalLinks=example.inputs.map(([source,output,input,portKind],index)=>{
    const x=280+index*100;
    page.add('g',prefix+source,'',{x,y:100,width:80,height:60});
    page.add('g',prefix+source+';Label;Label',source,{x,y:80,width:80,height:15});
    const upstream=byTid.get(prefix+source);
    upstream.FGuid=savedFilter?'00000000-0000-4000-8000-000000000102':`f4e7502e-9fbb-4bff-8188-2e907fed167${index}`;
    if (example.type===filterType && portKind!=='Var') upstream.FIconCls='bg-vendor-icon-sorting';
    upstream.FLabel.FRawValue=source;
    upstream.FCell.geometry={x,y:100};
    if (kind==='join' && output===2)
      page.add('g',prefix+source+';Output_Data-0','',{x:x+80,y:125,width:10,height:10});
    const link=linkTid(source,output,example.label,input,portKind);
    page.add('path',link,'',{x:245,y:120+index*12,width:30,height:10});
    const native=model.FDiagram.FLinks.FCollection.at(-1);
    native.FSourcePort.FPortIndex=output;
    native.FTargetPort.FPortIndex=input;
    bindPortKind(native,portKind);
    return link;
  });
  if (afterSave || savedFilter) {
    const csv=savedFilter?'filter1.csv':'CSV';
    const variables=savedFilter?'Переменные_сценария':'Variables';
    for (const [label,icon,x,id] of [
      [csv,'importtextfile',370,savedFilter?'00000000-0000-4000-8000-000000000103':'a4e7502e-9fbb-4bff-8188-2e907fed1670'],
      [variables,savedFilter?'modelvariables':'variables',450,
        savedFilter?'00000000-0000-4000-8000-000000000104':'b4e7502e-9fbb-4bff-8188-2e907fed1670'],
    ]) {
      page.add('g',prefix+label,'',{x,y:200,width:80,height:60});
      page.add('g',prefix+label+';Label;Label',label,{x,y:180,width:80,height:15});
      const extra=byTid.get(prefix+label);
      Object.assign(extra,{FGuid:id,FIconCls:'bg-vendor-icon-'+icon});
      extra.FLabel.FRawValue=label;
      extra.FCell.geometry={x,y:200};
    }
    const csvLink=linkTid(csv,0,example.inputs[0][0],0);
    page.add('path',csvLink,'',{x:360,y:150,width:30,height:55});
    const edge=model.FDiagram.FLinks.FCollection.at(-1);
    edge.FSourcePort.FPortIndex=edge.FTargetPort.FPortIndex=0;
    originalLinks.push(csvLink);
    if (savedFilter) {
      const variableLink=linkTid(variables,4,csv,0,'Var');
      page.add('path',variableLink,'',{x:480,y:240,width:30,height:55});
      const edge=model.FDiagram.FLinks.FCollection.at(-1);
      edge.FSourcePort.FPortIndex=4;
      edge.FTargetPort.FPortIndex=0;
      bindPortKind(edge,'Var');
      originalLinks.push(variableLink);
      const originalLinkIds=['00000000-0000-4000-8000-000000000105','00000000-0000-4000-8000-000000000106',
        '00000000-0000-4000-8000-000000000107'];
      model.FDiagram.FLinks.FCollection.forEach((link,i)=>{link.FGuid=originalLinkIds[i];});
    }
  }
  if (limits) fillGraph(page,model,byTid,limits);
  const {clicks,menuOpens,handlerCalls,decisionReads,holdServerProgress,releaseServerProgress,setSelection}=installNativeClone(page,model,byTid,node,tid,
    {fault,example,finalReadMs,contextMenu});
  // Dock and the native browser fixture share the same operation clock.
  if (finalReadMs!==undefined) t.mock.method(Date,'now',page.context.Date.now);
  t.after(()=>assert.equal(clicks.filter(click=>click==='save'||click==='save as').length,0));
  const graph=model.FDiagram.FmxGraph;
  const alternate=alternatePorts && useAlternatePorts(page,model);
  if (savedFilter) {
    const box=body.getBoundingClientRect();
    await page.mouse.click(box.x+10,box.y+10);
  }
  const atEdge=['partial','manual scroll','rendering after scroll'].includes(offscreen);
  if (atEdge) t.mock.method(Date,'now',page.context.Date.now);
  const nativeHit=graph.getCellAt;
  const scrolls=[];
  if (offscreen) {
    body.box.x=node.FCell.geometry.x=atEdge ? 996 : 1100;
    const hit=page.document.elementFromPoint.bind(page.document);
    page.document.elementFromPoint=(x,y)=>x>=0 && x<page.context.innerWidth ? hit(x,y) : null;
    let scrollLeft=0;
    graph.container.scrollTop=0;
    Object.defineProperty(graph.container,'scrollLeft',{
      get:()=>scrollLeft,
      set:x=>{
        scrolls.push(x-scrollLeft);
        for (const element of graph.container.descendants()) element.box.x-=x-scrollLeft;
        scrollLeft=x;
        if (offscreen==='guid changed') node.FGuid='replacement';
        if (fault==='foreign cell after scroll') {
          const other=byTid.get(prefix+example.inputs[0][0]);
          graph.getCellAt=()=>other.FCell;
        }
        if (offscreen==='rendering after scroll') {
          graph.model??={};
          graph.model.updateLevel=1;
          const wait=page.waitForTimeout;
          page.waitForTimeout=async ms=>{
            assert.deepEqual({menuOpens,handlerCalls,clicks},{menuOpens:[],handlerCalls:[],clicks:[]});
            await wait(ms);
            graph.model.updateLevel=0;
            page.waitForTimeout=wait;
          };
        }
        changeOnScroll?.({page,graph,node,setSelection,other:byTid.get(prefix+example.inputs[0][0])});
      },
    });
    if (savedFilter) {
      assert.deepEqual(graph.getSelectionCells(),[node.FCell]);
      const {x,width}=body.getBoundingClientRect();
      assert.equal(width,100);
      assert.equal(Math.max(0,page.context.innerWidth-x),atEdge ? 4 : 0);
    }
    if (offscreen==='manual scroll') graph.container.scrollLeft=300;
  }
  const scope={scope:'graph'};
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const directory=await mkdtemp(join(tmpdir(),'studio-scn07-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const journal=async()=>(
    (await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))
      .filter(event=>event.operation_id==='clone')
  );
  const timing=[];
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    if (afterSave && params.arguments.code.includes('"operationId":"open"')) {
      // The fixture starts with a native draft receipt. Deliver it through the
      // public preparation tool to exercise its model-facing reference cache.
      const options=JSON.parse(params.arguments.code.slice(params.arguments.code.lastIndexOf('(page, ')+7,-1));
      const target={profile_id:options.profileId,loginom_build:options.expectedBuild,platform:options.platform,browser:'chromium'};
      return {content:[{type:'text',text:JSON.stringify({...initialState,target,
        authenticated:true,created_draft:true,target_verified:true,effect_possible:true})}]};
    }
    const saveId=['first-save','archive-save'].find(id=>params.arguments.code.includes(`"operation_id":"${id}"`));
    if (afterSave==='exact-path' && saveId) {
      const path=saveId==='first-save'?savedPath:'/worker/SCN07/Archive/Filter.lgp';
      // The Loginom Save transport is simulated. The real Dock executor
      // admits the operation and the real user-v1 bridge delivers its receipt.
      const receipt={action_key:'package.save_checkpoint',action_revision:'2',operation_id:saveId,
        status:'NOT_APPLIED',phase:'prepared',effect_possible:false,cleanup_complete:true,output:{},error:null,trace:[]};
      if (params.arguments.code.includes('"mode":"prepare"')) receipt.checkpoint={workflow_ref:workflowRef};
      else {
        saveCount++;
        const navigation_path=rename(path);
        Object.assign(receipt,{status:'SUCCEEDED',phase:'verified',effect_possible:true,output:{
          package_ref:{kind:'package',path,active_identity:path},reopened:false,workflow_preserved:true,
          save_completed:true,persisted_content_verified:false,
          workflow_continuations:[{document_id:'doc',previous_workflow_ref:workflowRef,workflow_ref:{...workflowRef,navigation_path}}] }});
      }
      return {content:[{type:'text',text:JSON.stringify(receipt)}]};
    }
    const result=await runInContext('('+params.arguments.code+')',page.context)(page);
    if (finalReadMs!==undefined && result.action_key==='scenario.clone_node') {
      const ledger=page[Symbol.for('loginom-dock.operation-receipts.v1')];
      const receipt=[...ledger.values()].find(entry=>entry.outcome?.operation_id==='clone');
      assert.equal(receipt?.state,'completed');
      assert.equal(receipt.outcome,result);
      timing.push(['browser receipt',page.elapsed,result.status]);
    }
    return {content:[{type:'text',text:JSON.stringify(result)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  if (finalReadMs!==undefined) {
    const send=serverTransport.send.bind(serverTransport);
    serverTransport.send=async (message,options)=>{
      if (message.result?.content?.some(item=>item.text?.includes('"action_key":"scenario.clone_node"'))) {
        const events=await journal();
        assert.deepEqual(events.map(event=>event.phase),['studio_op_admitted']);
        page.elapsed+=deliveryMs;
        timing.push(['MCP delivery',Date.now()-events[0].deadline_at+30_000]);
      }
      return send(message,options);
    };
  }
  const client=new Client({name:'cli-user-v1',version:'1'});
  const workflowRef={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:page.tab.getAttribute('data-tid'),navigation_path:[]};
  const metadata={client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),sessionId:'session',
    targetIdentity:{loginom_build:'7.4.2'},workspaceReady:true,workflowRef,
    workspacePreparation:{operation_id:'open',state:{operation_id:'open',status:'READY',document_id:'doc',
      workflow_ref:workflowRef,loginom_account:'worker',target:{loginom_build:'7.4.2'},package_ref:{path:null,read_only:false}}}};
  const initialState=metadata.workspacePreparation.state;
  const draft=page.context.__loginomDockPreparationV1.receipts.get('open');
  if (savedFilter) {
    const path='/fixture/scn07/Filter.lgp';
    initialState.package_ref={path,read_only:false};
    draft.packageNode.PackageFileName=draft.boundPackagePath=path;
    draft.packageNode.PackageName='Filter';
  }
  const savedPath='/worker/SCN07/Filter.lgp';
  let rename,saveCount=0;
  if (afterSave) {
    const labels=['Server','Packages','Package1','Module','Scenario'];
    const crumbs=labels.map((label,i)=>page.add('span',workflowRef.prefix+';cnrNaviMode;b.s_'+labels.slice(0,i+1).join('>'),label,
      {x:600+i*70,y:20,width:60,height:15}));
    const path=()=>crumbs.map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
    workflowRef.navigation_path=draft.crumbs=path();
    draft.request=JSON.stringify({session:'session',intent:'new_draft',packagePath:null,workflowRef:null});
    draft.packageNode.PackageName='Package1';
    draft.packageNode.HasRunningNodes=()=>false;
    draft.stepSession.connection.Session.IsPackageModified=async()=>false;
    page.app.Application.FInstance.FMainForm.FMapTree.PackageNodes={Count:1,Items:()=>draft.packageNode};
    initialState.package_ref={path:null,persisted:false,read_only:false};
    delete metadata.workspacePreparation;
    metadata.workspaceReady=false;
    const last=crumbs.at(-1),getCmp=page.context.Ext.getCmp;
    last.id='workflow-crumb';
    page.context.Ext.getCmp=id=>id===last.id?{el:{dom:last},_node:{data:{node:draft.stepWorkflowNode}}}:getCmp(id);
    page.url=()=>origin+'/';
    const locator=page.locator.bind(page);
    page.locator=selector=>{
      const target=locator(selector);
      return {...target,isVisible:async()=>await target.count()===1};
    };
    page.add('div',workflowRef.prefix+';ModelForm;pnlWorkarea','',{x:0,y:50,width:1,height:1});
    Object.assign(page.context,{outerWidth:1000,outerHeight:800,screen:{},screenX:0,screenY:0});
    rename=path=>{
      draft.packageNode.PackageFileName=path;
      draft.packageNode.PackageName='Filter';
      for (const crumb of crumbs) crumb.attrs['data-tid']=crumb.getAttribute('data-tid').replace('Package1','Filter');
      crumbs[2].ownText='Filter';
      return crumbs.map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
    };
  }
  const resources=afterSave?(await createBundledSkillFixture(t)).resources:undefined;
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:origin+'/',stateDir:directory,resources,
      ...(afterSave==='exact-path'?{storageDirectories:{packages:'/worker',inputs:'/worker',exports:'/worker'}}:{}),
      actionManifestUri:release.actionManifestUri,
      actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const observe=async()=>{
      const reply=await client.callTool({name:'dock_workspace_observe',arguments:scope});
      const value=JSON.parse(reply.content[0].text);
      assert.equal(value.status,'SUCCEEDED',JSON.stringify(value));
      return value.output;
    };
    let identity={document_id:'doc',workflow_id:workflowRef.workflow_id};
    const clone=operation_id=>client.callTool({name:cloneTool,arguments:{operation_id,...identity,node_id:requestedNodeId}});
    if (afterSave) {
      const prepare=async args=>{
        const reply=await client.callTool({name:'dock_prepare',arguments:args});
        assert.notEqual(reply.isError,true,JSON.stringify(reply));
        return JSON.parse(reply.content[0].text);
      };
      const initial=await prepare({intent:'new_draft',operation_id:'open'});
      assert.equal(initial.workspace?.status,'READY',JSON.stringify(initial));
      const initialRef={...initial.workspace.workflow_ref,document_id:initial.workspace.document_id};
      const original=await observe();
      assert.equal(original.nodes.length,4);
      assert.equal(original.links.length,2);
      let continuation;
      if (afterSave==='exact-path') {
        const saveArgs={action_key:'package.save_checkpoint',operation_id:'first-save',
          parameters:{path:savedPath,conflict_policy:'fail'}};
        const save=await client.callTool({name:'dock_action_run',arguments:saveArgs});
        assert.notEqual(save.isError,true,JSON.stringify(save));
        const receipt=JSON.parse(save.content[0].text);
        assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
        assert.equal(receipt.output.save_completed,true);
        assert.equal(receipt.output.reopened,false);
        assert.equal(receipt.output.package_ref.path,savedPath);
        [continuation]=receipt.output.workflow_continuations;
        assert.equal(continuation.workflow_ref.navigation_path[2].label,'Filter');
        assert.equal(continuation.workflow_ref.workflow_id,initialRef.workflow_id);
        assert.equal(continuation.document_id,initialRef.document_id);
        t.diagnostic(JSON.stringify({saveArgs,receipt}));
      } else {
        // Model the same native transition without a delivered continuation.
        rename(savedPath);
      }
      const selected=body.getBoundingClientRect();
      await page.mouse.click(selected.x+10,selected.y+10);
      const saved=await observe();
      assert.deepEqual(saved.package_identity,{name:'Filter',path:savedPath});
      assert.deepEqual(saved.nodes.map(n=>n.node_id),original.nodes.map(n=>n.node_id));
      assert.deepEqual(saved.links,original.links);
      const refused=(await clone('stale-clone')).structuredContent;
      assert.equal(refused?.status,'NOT_APPLIED',JSON.stringify(refused));
      assert.equal(refused.effect_possible,false);
      assert.equal(refused.error.code,'SCENARIO_CLONE_PREFLIGHT');
      assert.match(refused.error.message,/Prepared package path changed/);
      assert.deepEqual(clicks,[]);
      assert.deepEqual(graph.getSelectionCells(),[node.FCell]);
      const failureArgs={operation_id:'stale-clone',...identity,node_id:requestedNodeId};
      t.diagnostic(JSON.stringify({failureArgs,refused,observedPackage:saved.package_identity,nodes:saved.nodes.map(n=>n.node_id),links:saved.links}));
      if (afterSave==='hint') {
        assert.match(refused.error.message,/dock_prepare.*open_package/);
        assert.match(refused.error.message,/same scenario and node GUID/);
      }
      const beforeRefresh=await observe();
      assert.deepEqual(beforeRefresh.nodes.map(n=>n.node_id),saved.nodes.map(n=>n.node_id));
      assert.deepEqual(beforeRefresh.links,saved.links);
      if (continuation) {
        const oldArgs={intent:'existing_workflow',operation_id:'old-ref',workflow_ref:initialRef};
        const oldReply=await client.callTool({name:'dock_prepare',arguments:oldArgs});
        assert.equal(oldReply.isError,true);
        assert.match(oldReply.content[0].text,/WORKFLOW_REFERENCE_MISMATCH/);
        const savedArgs={intent:'existing_workflow',operation_id:'save-ref',
          workflow_ref:{...continuation.workflow_ref,document_id:continuation.document_id}};
        const savedPrepare=(await prepare(savedArgs)).workspace;
        assert.equal(savedPrepare.reason,'WORKFLOW_CHANGED');
        assert.equal(savedPrepare.effect_possible,false);
        t.diagnostic(JSON.stringify({oldArgs,oldReply,savedArgs,savedPrepare}));
      }
      const args=afterSave==='exact-path'
        ?{intent:'open_package',operation_id:'bind-filter',package_path:savedPath}
        :{intent:'existing_workflow',operation_id:'bind-filter',workflow_ref:initialRef};
      const prepared=await prepare(args);
      assert.equal(prepared.workspace?.status,'READY',JSON.stringify(prepared));
      const state=prepared.workspace;
      assert.equal(state.effect_possible,false);
      assert.equal(state.package_ref.path,savedPath);
      assert.equal(state.document_id,initial.workspace.document_id);
      assert.equal(state.workflow_ref.tab_tid,initial.workspace.workflow_ref.tab_tid);
      assert.equal(state.workflow_ref.navigation_path[2].label,'Filter');
      assert.equal(state.workflow_ref.navigation_path.at(-1).label,initialRef.navigation_path.at(-1).label);
      if (afterSave==='exact-path') assert.notEqual(state.workflow_ref.workflow_id,initialRef.workflow_id);
      else assert.equal(state.workflow_ref.workflow_id,initialRef.workflow_id);
      identity={document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id};
      const packageNode=draft.stepWorkflowNode.ParentNode;
      if (afterSave==='foreign') {
        draft.stepWorkflowNode.ParentNode=Object.assign(new page.app.PackageTreeNode(),{ReadOnly:false,PackageFileName:'/worker/SCN07/Other.lgp'});
        const other=(await clone('foreign-clone')).structuredContent;
        assert.equal(other?.status,'NOT_APPLIED',JSON.stringify(other));
        assert.equal(other.effect_possible,false);
        assert.match(other.error.message,/Prepared package identity changed/);
        assert.deepEqual(clicks,[]);
        assert.deepEqual(graph.getSelectionCells(),[node.FCell]);
        draft.stepWorkflowNode.ParentNode=packageNode;
        assert.deepEqual((await observe()).links,saved.links);
        const evaluate=page.evaluate.bind(page);
        page.evaluate=(fn,args)=>{
          if (args?.control==='clone') graph.getSelectionCells=()=>[byTid.get(prefix+'Sorting').FCell];
          return evaluate(fn,args);
        };
        const selectionChanged=(await clone('selection-changed')).structuredContent;
        assert.equal(selectionChanged?.status,'NOT_APPLIED',JSON.stringify(selectionChanged));
        assert.equal(selectionChanged.effect_possible,false);
        assert.match(selectionChanged.error.message,/native Clone command is unavailable/);
        assert.deepEqual(clicks,[]);
        t.diagnostic(JSON.stringify({args,state,other,selectionChanged,clicks}));
        return;
      }
      const refreshed=await observe();
      assert.equal(refreshed.nodes.find(n=>n.node_id===requestedNodeId)?.type,filterType);
      assert.deepEqual(graph.getSelectionCells(),[node.FCell]);
      t.diagnostic(JSON.stringify({args,state,observedNode:requestedNodeId}));
      if (fault==='same filename in another directory') {
        const archivePath='/worker/SCN07/Archive/Filter.lgp';
        const save=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',
          operation_id:'archive-save',parameters:{path:archivePath,conflict_policy:'fail'}}});
        const receipt=JSON.parse(save.content[0].text);
        assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
        assert.equal(receipt.output.package_ref.path,archivePath);
        const archived=await observe();
        assert.deepEqual(archived.package_identity,{name:'Filter',path:archivePath});
        const assertRefused=async operation=>{
          const result=(await clone(operation)).structuredContent;
          const after=await observe();
          assert.deepEqual({status:result.status,effectPossible:result.effect_possible,clicks,
            nodes:after.nodes.map(n=>n.node_id),links:after.links},
            {status:'NOT_APPLIED',effectPossible:false,clicks:[],nodes:archived.nodes.map(n=>n.node_id),links:archived.links});
          assert.match(result.error.message,/dock_prepare.*open_package/);
        };
        await assertRefused('stale-path-clone');
        // A node step can refresh host metadata without changing the browser preparation.
        metadata.workspacePreparation.state={...state,package_ref:{...state.package_ref,path:archivePath}};
        await assertRefused('observed-path-clone');
        const rebound=(await prepare({intent:'open_package',operation_id:'bind-archive',package_path:archivePath})).workspace;
        assert.equal(rebound.package_ref.path,archivePath);
        assert.notEqual(rebound.workflow_ref.workflow_id,state.workflow_ref.workflow_id);
        identity={document_id:rebound.document_id,workflow_id:rebound.workflow_ref.workflow_id};
        const observed=await observe();
        assert.equal(observed.nodes.find(n=>n.node_id===requestedNodeId)?.type,filterType);
      }
    }
    if (limits) {
      const {FNodes,FLinks,FmxGraph}=model.FDiagram;
      const snapshot=()=>structuredClone({
        nodes:FNodes.FCollection.map(n=>[n.FGuid,n.FCell.geometry]),
        links:FLinks.FCollection.map(l=>[l.FGuid,FmxGraph.view.getState(l.FCell).shape.node.getAttribute('data-tid')]),
      });
      const before=snapshot();
      const overLimit=before.nodes.length===200 || before.links.length+example.inputs.length>400;
      const result=(await clone('clone')).structuredContent;
      const after=snapshot();
      if (overLimit) {
        assert.deepEqual({status:result?.status,effect:result?.effect_possible,clicks,graphUnchanged:
          JSON.stringify(after)===JSON.stringify(before)},
        {status:'NOT_APPLIED',effect:false,clicks:[],graphUnchanged:true},JSON.stringify(result));
        assert.deepEqual(FmxGraph.getSelectionCells(),[]);
      } else {
        assert.equal(result?.status,'SUCCEEDED',JSON.stringify(result));
        assert.deepEqual(clicks,[node.FGuid]);
        assert.equal(after.nodes.length,before.nodes.length+1);
        assert.equal(after.links.length,before.links.length+example.inputs.length);
        assert.deepEqual(after.nodes.slice(0,before.nodes.length),before.nodes);
        assert.deepEqual(after.links.slice(0,before.links.length),before.links);
      }
      return;
    }
    const before=await observe();
    assert.equal(before.nodes.length,afterSave||savedFilter?4:1+example.inputs.length);
    assert.equal(before.nodes.find(n=>n.node_id===node.FGuid)?.type,example.type);
    if (kind==='filter'||savedFilter)
      assert.equal(before.nodes.find(n=>n.node_id===byTid.get(prefix+example.inputs[0][0]).FGuid)?.type,'transform.sorting');
    assert.deepEqual([...before.links].sort(),[...originalLinks].sort());
    if (savedFilter) assert.equal(before.package_identity.path,draft.boundPackagePath);
    const nativeLinks=()=>model.FDiagram.FLinks.FCollection.map(l=>[l.FGuid,l.FSourcePort.parent.FGuid,l.FSourcePort.FPortIndex,
      l.FTargetPort.parent.FGuid,l.FTargetPort.FPortIndex]);
    const nativeBefore=contextMenu?nativeLinks():null;
    const {tools}=await client.listTools();
    assert.ok(tools.some(tool=>tool.name===cloneTool),'the user profile exposes Clone');
    if (alternatePorts==='foreign') alternate.wrongHit();
    if (alternatePorts==='ambiguous') alternate.addCandidate();
    if (fault==='busy progress queue') {
      const graphSnapshot=({nodes,links})=>({nodes,links});
      holdServerProgress();
      assert.deepEqual(graphSnapshot(await observe()),graphSnapshot(before));
      const refusal=(await clone('clone')).structuredContent;
      const elapsed=page.elapsed;
      await releaseServerProgress();
      assert.deepEqual(clicks,[]);
      assert.deepEqual(handlerCalls,[node.FGuid]);
      if (contextMenu) assert.deepEqual(menuOpens,[node.FGuid]);
      assert.deepEqual(graphSnapshot(await observe()),graphSnapshot(before));
      if (contextMenu) assert.deepEqual(nativeLinks(),nativeBefore);
      const replay=(await clone('clone')).structuredContent;
      const next=await clone('another-clone');
      assert.deepEqual({status:refusal?.status,effect:refusal?.effect_possible,cleanup:refusal?.cleanup_complete,
        next:next.structuredContent?.status}, {status:'NOT_APPLIED',effect:false,cleanup:true,next:'SUCCEEDED'},
        JSON.stringify({refusal,next}));
      assert.equal(elapsed,0,'a native refusal must not wait for graph verification');
      assert.match(refusal.error.message,/refused before execution/);
      assert.deepEqual(replay,refusal);
      assert.deepEqual(clicks,[node.FGuid]);
      assert.deepEqual(handlerCalls,[node.FGuid,node.FGuid]);
      if (contextMenu) assert.deepEqual(menuOpens,[node.FGuid,node.FGuid]);
      return;
    }
    const result=(await clone('clone')).structuredContent;
    if (atEdge) {
      const copies=model.FDiagram.FNodes.FCollection.length-before.nodes.length;
      const {deadline_at:deadline}=(await journal())[0];
      const decisionAt=Date.now();
      t.diagnostic(JSON.stringify({status:result.status,effectPossible:result.effect_possible,scrolls,
        menuOpens:menuOpens.length,cloneCalls:handlerCalls.length,copies,
        saves:clicks.filter(click=>click==='save').length,saveAs:clicks.filter(click=>click==='save as').length,
        elapsed:page.elapsed,beforeDeadline:decisionAt<deadline,error:result.error}));
      if (fault==='foreign cell after scroll') {
        assert.deepEqual({status:result.status,effect:result.effect_possible,cleanup:result.cleanup_complete},
          {status:'NOT_APPLIED',effect:false,cleanup:true});
        assert.equal(result.error.code,'SCENARIO_CLONE_PREFLIGHT');
        assert.deepEqual({menuOpens,handlerCalls,clicks,copies},{menuOpens:[],handlerCalls:[],clicks:[],copies:0});
        assert.equal(scrolls.length,1);
        assert.deepEqual(nativeLinks(),nativeBefore);
        assert.deepEqual((await clone('clone')).structuredContent,result);
        graph.getCellAt=nativeHit;
        const next=(await clone('another-clone')).structuredContent;
        t.diagnostic(JSON.stringify({next:next?.status,elapsed:page.elapsed,beforeOriginalDeadline:Date.now()<deadline}));
        assert.equal(next?.status,'SUCCEEDED',JSON.stringify(next));
        assert.match(result.error.message,/native hit belongs to another cell/);
        assert.ok(decisionAt<deadline && Date.now()<deadline,'refusal and the next Clone must finish before the original deadline');
        return;
      }
      if (changeOnScroll) {
        assert.deepEqual({status:result.status,effectPossible:result.effect_possible,menuOpens,handlerCalls,copies},
          {status:'NOT_APPLIED',effectPossible:false,menuOpens:[],handlerCalls:[],copies:0});
        assert.equal(scrolls.length,1);
        assert.deepEqual(clicks,[]);
        return;
      }
      assert.deepEqual({status:result.status,menuOpens:menuOpens.length,cloneCalls:handlerCalls.length,copies},
        {status:'SUCCEEDED',menuOpens:1,cloneCalls:1,copies:1});
      assert.equal(scrolls.length,1);
      if (offscreen==='rendering after scroll') assert.equal(graph.model.updateLevel,0);
    }
    if (contextMenu) {
      if (savedFilter && offscreen && result?.status==='NOT_APPLIED') {
        const after=await observe();
        assert.deepEqual(after.nodes,before.nodes);
        assert.deepEqual(after.links,before.links);
        assert.deepEqual(nativeLinks(),nativeBefore);
        t.diagnostic('The original graph is unchanged after Clone was refused');
      }
      t.diagnostic(JSON.stringify({result,menuOpens,clicks,scrollLeft:graph.container.scrollLeft}));
      assert.deepEqual(menuOpens,fault==='pre-existing menu'?[]:[requestedNodeId]);
    }
    if (contextMenu && ['missing menu command','duplicate menu command','disabled menu command','foreign menu handler',
      'stale menu selection','stale menu package path','pre-existing menu'].includes(fault)) {
      assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'SCENARIO_CLONE_PREFLIGHT');
      assert.equal(result.effect_possible,false);
      assert.deepEqual(clicks,[]);
      assert.deepEqual(nativeLinks(),nativeBefore);
      assert.deepEqual((await clone('clone')).structuredContent,result);
      return;
    }
    if (alternatePorts==='foreign' || alternatePorts==='ambiguous') {
      assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.match(result.error.message,/Visible port identity is not rendered/);
      assert.deepEqual(graph.getSelectionCells(),[]);
      assert.deepEqual(clicks,[]);
      assert.deepEqual((await clone('clone')).structuredContent,result);
      return;
    }
    if (offscreen==='guid changed') {
      assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(result));
      assert.ok(graph.container.scrollLeft>0,'the fixture must replace the GUID during scroll');
      assert.deepEqual(graph.getSelectionCells(),[]);
      assert.deepEqual(clicks,[]);
      return;
    }
    if (fault==='selection changes before coordinate click') {
      assert.deepEqual({status:result.status,commands:clicks},{
        status:'SUCCEEDED',commands:[requestedNodeId],
      });
    }
    if (['disabled command','native selection disagrees','foreign toolbar handler'].includes(fault)) {
      assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.deepEqual(clicks,[]);
      const after=await observe();
      assert.deepEqual(after.links,before.links);
      assert.equal(after.nodes.length,before.nodes.length);
      return;
    }
    if (fault?.endsWith(' SVG line')) {
      assert.deepEqual(model.FDiagram.FLinks.FCollection.slice(-2).map(link=>link.FGuid),
        ['cloned-link-0','cloned-link-1']);
      const missing=linkTid('Left',2,'Join@0-0',0);
      const present=linkTid('Right',0,'Join@0-0',1);
      const rendered=[...graph.view.getDrawPane().querySelectorAll('[data-tid]')].filter(e=>e.style.visibility!=='hidden');
      assert.deepEqual(rendered.map(e=>e.getAttribute('data-tid')).filter(tid=>tid===missing||tid===present),[present]);
      if (fault.includes('sibling SVG line')) {
        const drawing=graph.container.querySelectorAll('[data-tid]').find(e=>e.getAttribute('data-tid')===missing);
        assert.ok(drawing?.isConnected && drawing.checkVisibility());
      }
      assert.deepEqual(clicks,[node.FGuid]);
      assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
      assert.match(result.error.message,/deadline elapsed/);
    }
    if (fault==='binding never returns') {
      assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
      assert.match(result.error.message,/deadline elapsed/);
      assert.ok(page.elapsed>=30_000);
    }
    if (fault==='binding pending and original link changed') {
      assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
      assert.match(result.error.message,/changed an unexpected part of the graph/);
      assert.equal(page.elapsed,0,'a change to an original link must fail immediately');
    }
    if (fault?.startsWith('binding ')) assert.deepEqual(clicks,[node.FGuid]);
    if (finalReadMs!==undefined) {
      assert.deepEqual(decisionReads,[29_910,29_990]);
      const decisionAt=29_990+finalReadMs;
      assert.deepEqual(timing,[['browser receipt',decisionAt,result.status],['MCP delivery',decisionAt+deliveryMs]]);
      assert.equal(page.elapsed,decisionAt+deliveryMs);
      const events=await journal();
      assert.deepEqual(events.map(event=>event.phase),['studio_op_admitted','studio_op_completed']);
      assert.equal(events[1].deadline_at,events[0].deadline_at);
      assert.equal(Date.now()-events[1].deadline_at,decisionAt+deliveryMs-30_000);
      assert.equal(events[1].outcome.status,result.status);
      assert.deepEqual(events[1].outcome.output,result.output);
      assert.deepEqual((await clone('clone')).structuredContent,result);
      assert.deepEqual(await journal(),events,'retry must reuse the Dock receipt without a browser round trip');
      if (fault==='deadline crossed by final read') {
        assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
        assert.match(result.error.message,/deadline elapsed/);
      }
    }
    if (fault==='original link deleted before decision read') {
      assert.deepEqual(decisionReads,[0,80]);
      assert.deepEqual(graph.getSelectionCells(),[node.FCell]);
      assert.deepEqual((await observe()).links.sort(),
        [...originalLinks.slice(1),linkTid('Left',2,'Join@0-0',0),linkTid('Right',0,'Join@0-0',1)].sort());
      assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
      assert.match(result.error.message,/changed an unexpected part of the graph/);
    }
    if (fault && !['reset join settings','selection changes before coordinate click','same filename in another directory','clone opens label editor'].includes(fault)
      && !recovering.includes(fault)) {
      assert.equal(result?.status,'AMBIGUOUS',JSON.stringify(result));
      assert.equal(result.effect_possible,true);
      assert.deepEqual((await clone('clone')).structuredContent,result);
      assert.match(JSON.stringify(await clone('another-clone')),/pending Dock operation/);
      assert.deepEqual(clicks,[node.FGuid]);
      if (contextMenu && fault==='missing dispatch reply') {
        const beforeIds=new Set(before.nodes.map(n=>n.node_id));
        assert.deepEqual((await observe()).nodes.filter(n=>!beforeIds.has(n.node_id)).map(n=>n.type),[example.type]);
      }
      if (fault==='accepted without graph change') {
        assert.match(result.error.message,/deadline elapsed/);
        const after=await observe();
        assert.deepEqual(after.nodes,before.nodes);
        assert.deepEqual(after.links,before.links);
      }
      return;
    }
    assert.equal(result?.status,'SUCCEEDED',JSON.stringify({result,clicks}));
    if (fault==='clone opens label editor') {
      assert.equal(clicks.escapes(),1);
      assert.equal(graph.cellEditor.editingCell,null);
    }
    assert.deepEqual((await clone('clone')).structuredContent,result);
    if (recovering.includes(fault)) assert.ok(page.elapsed>=160);
    if (offscreen==='manual scroll') assert.equal(graph.container.scrollLeft,300);
    else if (offscreen) assert.ok(graph.container.scrollLeft>0);
    else if (contextMenu) assert.equal(graph.container.scrollLeft,0);
    assert.deepEqual(model.FDiagram.FmxGraph.getSelectionCells(),[node.FCell],
      'the original node must be the only selection when Clone completes');
    const after=await observe();
    const originalIds=new Set(before.nodes.map(n=>n.node_id));
    const added=after.nodes.filter(n=>!originalIds.has(n.node_id));
    const identities=nodes=>nodes.map(n=>[n.node_id,n.type,n.node_ref.node_label]);
    assert.deepEqual(identities(after.nodes.filter(n=>originalIds.has(n.node_id))),identities(before.nodes));
    assert.deepEqual(node.data,expectedSettings);
    assert.equal(added.length,1,'expected exactly one new node after reading the scenario again');
    assert.equal(added[0].type,example.type);
    assert.equal(result.output.clone_node_id,added[0].node_id);
    assert.deepEqual(result.output.clone_link_ids,example.inputs.map((_,index)=>'cloned-link-'+index));
    const cloned=[...byTid.values()].find(n=>n.FGuid===added[0].node_id);
    // The test observes the configuration independently of the Dock graph receipt.
    if (fault==='reset join settings') assert.throws(()=>assert.deepEqual(cloned.data,expectedSettings), {code:'ERR_ASSERTION'});
    else assert.deepEqual(cloned.data,expectedSettings);
    const newLinks=example.inputs.map(([source,output,input,portKind])=>linkTid(source,output,cloned.FLabel.FRawValue,input,portKind));
    if (kind==='join') {
      const cloneDrawings=model.FDiagram.FLinks.FCollection
        .filter(link=>result.output.clone_link_ids.includes(link.FGuid))
        .map(link=>graph.view.getState(link.FCell).shape.node);
      assert.deepEqual(cloneDrawings.map(drawing=>drawing.getAttribute('data-tid')),newLinks);
      assert.ok(cloneDrawings.every(drawing=>graph.view.getDrawPane().contains(drawing)));
    }
    assert.deepEqual([...after.links].sort(),[...originalLinks,...newLinks].sort());
    if (contextMenu) {
      assert.deepEqual(handlerCalls,[requestedNodeId]);
      const newNativeLinks=example.inputs.map(([source,output,input])=>
        ['cloned-link-'+input,byTid.get(prefix+source).FGuid,output,cloned.FGuid,input]);
      assert.deepEqual(nativeLinks(),[...nativeBefore,...newNativeLinks]);
      t.diagnostic(JSON.stringify({before:nativeBefore,after:nativeLinks(),originalSettings:node.data,cloneSettings:cloned.data}));
    }
    assert.deepEqual(clicks,[node.FGuid]);
    if (afterSave) {
      assert.equal(saveCount,fault==='same filename in another directory'?2:afterSave==='exact-path'?1:0);
      t.diagnostic(JSON.stringify({cloneArgs:{operation_id:'clone',...identity,node_id:requestedNodeId},result,
        cloneClicks:clicks.length,initialSaveReceipts:saveCount,additionalSaves:0,links:after.links}));
    }
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
}

function useAlternatePorts(page,model) {
  const {FmxGraph:graph,FLinks}=model.FDiagram;
  const {states}=page.graphModels.get(graph.container);
  const {FSourcePort,FTargetPort}=FLinks.FCollection[0];
  const cells=new Map();
  graph.container.scrollTop=graph.container.scrollLeft=0;
  graph.getCellAt=x=>cells.get(x);
  for (const [i,port] of [FSourcePort,FTargetPort].entries()) {
    const signed=states.get(port.FCell).shape.node;
    signed.box.x=600+i*30;
    const alternate=page.add('g',null,'',{...signed.box},graph.container);
    alternate.attrs['data-tid']='';
    states.set(port.FCell,{shape:{node:alternate}});
    port.FCell.visible=true;
    delete port.FPortIndex;
    cells.set(signed.box.x+signed.box.width/2-graph.container.box.x,port.FCell);
  }
  const signedInput=graph.container.querySelector('[data-tid="'+prefix+'Join;Input_Data-0"]');
  return {
    wrongHit:()=>cells.set(signedInput.box.x+signedInput.box.width/2-graph.container.box.x,FSourcePort.FCell),
    addCandidate:()=>{
      const rival=page.add('g',null,'',{...signedInput.box},graph.container);
      rival.attrs['data-tid']=prefix+'Join;Input_Data-2';
    },
  };
}

test('SCN-07 clones both JoinData inputs with alternate SVG shapes at both ends of one link',
  async t=>exerciseClone(t,{kind:'join',alternatePorts:true}));
for (const alternatePorts of ['foreign','ambiguous']) {
  test('SCN-07 refuses a JoinData port with '+alternatePorts+' hit-testing before Clone',
    async t=>exerciseClone(t,{kind:'join',alternatePorts}));
}
test('SCN-07 clones a selected JoinData node through the same user tool', async t=>exerciseClone(t,{kind:'join'}));
for (const fault of ['missing SVG line','detached SVG line','unidentified SVG line','hidden SVG line','sibling SVG line']) {
  test('SCN-07 keeps a two-input JoinData clone pending with '+fault,
    async t=>exerciseClone(t,{kind:'join',fault}));
}
test('SCN-07 waits for the visible JoinData line to regain its native binding after 160 ms',
  async t=>exerciseClone(t,{kind:'join',fault:'binding returns after 160 ms'}));
test('SCN-07 leaves a visible JoinData line pending through the deadline without its native binding',
  async t=>exerciseClone(t,{kind:'join',fault:'binding never returns'}));
test('SCN-07 detects a changed original link even while a clone link is awaiting its native binding',
  async t=>exerciseClone(t,{kind:'join',fault:'binding pending and original link changed'}));
test('SCN-07 keeps a JoinData clone with swapped inputs pending',
  async t=>exerciseClone(t,{kind:'join',fault:'swapped inputs'}));
test('SCN-07 keeps a JoinData clone pending when SVG inputs disagree with native indexes',
  async t=>exerciseClone(t,{kind:'join',fault:'swapped SVG inputs'}));
test('SCN-07 keeps a JoinData clone pending when an SVG link points to a different source',
  async t=>exerciseClone(t,{kind:'join',fault:'different SVG source'}));
test('SCN-07 keeps a JoinData clone pending when an SVG link points to a different output',
  async t=>exerciseClone(t,{kind:'join',fault:'different SVG output'}));
test('SCN-07 independent settings check detects a reset JoinData configuration',
  async t=>exerciseClone(t,{kind:'join',fault:'reset join settings'}));
test('SCN-07 duplicates a source with no incoming links', async t=>exerciseClone(t,{kind:'source'}));
test('SCN-07 graph limit refuses Clone before adding node 201',
  async t=>exerciseClone(t,{limits:{nodes:200}}));
test('SCN-07 graph limit refuses Clone before adding link 401',
  async t=>exerciseClone(t,{limits:{links:400}}));
test('SCN-07 graph limit reserves room for both inputs of a Join',
  async t=>exerciseClone(t,{kind:'join',limits:{links:399}}));
test('SCN-07 graph limit permits filling the last node slot without incoming links',
  async t=>exerciseClone(t,{kind:'source',limits:{nodes:199}}));
test('SCN-07 graph limit permits a Join that fills the last two link slots',
  async t=>exerciseClone(t,{kind:'join',limits:{links:398}}));
test('SCN-07 graph limit permits cloning a source at 400 links',
  async t=>exerciseClone(t,{kind:'source',limits:{links:400}}));
test('SCN-07 duplicates a connection port link', async t=>exerciseClone(t,{kind:'connection'}));
test('SCN-07 duplicates an ordinary variable port link', async t=>exerciseClone(t,{kind:'variable'}));
test('SCN-07 does not count a Join line moved to a sibling SVG between reads',
  async t=>exerciseClone(t,{kind:'join',fault:'between reads: sibling SVG line'}));
for (const fault of ['between reads: missing binding','between reads: detached binding']) {
  test('SCN-07 waits for a Join line with '+fault, async t=>exerciseClone(t,{kind:'join',fault}));
}
test('SCN-07 waits for the native variable link binding after Clone',
  async t=>exerciseClone(t,{kind:'variable',fault:'between reads: missing binding'}));
test('SCN-07 waits for a diagram update before comparing the original links',
  async t=>exerciseClone(t,{kind:'join',fault:'open diagram update'}));
test('SCN-07 refuses an extra copy of an incoming link', async t=>exerciseClone(t,{fault:'extra link'}));
test('SCN-07 never clicks the disabled native Clone command', async t=>exerciseClone(t,{fault:'disabled command'}));
test('SCN-07 rejects a stable Join if the decision read returns at 30,010 ms',
  async t=>exerciseClone(t,{kind:'join',fault:'deadline crossed by final read',finalReadMs:20}));
test('SCN-07 accepts a stable Join if the decision read returns at 29,999 ms',
  async t=>exerciseClone(t,{kind:'join',finalReadMs:9}));
test('SCN-07 delivers the 29,999 ms browser receipt to Dock at 30,010 ms',
  async t=>exerciseClone(t,{kind:'join',finalReadMs:9,deliveryMs:11}));
test('SCN-07 rejects the deletion of Left:2 → Join:0 before the decision read with the original still selected',
  async t=>exerciseClone(t,{kind:'join',fault:'original link deleted before decision read'}));
test('SCN-07 duplicates a configured filter and its incoming link in user-v1', async t=>exerciseClone(t));
test('SCN-07 LAB-4389 clones the saved PackageName Filter with the toolbar hidden and the node menu available',
  async t=>exerciseClone(t,{kind:'savedFilter'}));
test('SCN-07 dismisses the inline label editor opened on a duplicated Filter clone',
  async t=>exerciseClone(t,{kind:'savedFilter',fault:'clone opens label editor'}));
test('SCN-07 does not press Escape when a foreign node label editor is open after Clone',
  async t=>exerciseClone(t,{kind:'savedFilter',fault:'foreign label editor after clone'}));
test('SCN-07 reveals the already selected offscreen Filter for Clone through the node menu',
  async t=>exerciseClone(t,{kind:'savedFilter',offscreen:true}));
test('SCN-07 reveals the selected Filter with only four pixels visible before opening its menu',
  async t=>exerciseClone(t,{kind:'savedFilter',offscreen:'partial'}));
test('SCN-07 clones the same four-pixel Filter after a manual scroll',
  async t=>exerciseClone(t,{kind:'savedFilter',offscreen:'manual scroll'}));
test('SCN-07 releases Dock before the deadline when the revealed Filter has a foreign native hit',
  async t=>exerciseClone(t,{kind:'savedFilter',offscreen:'partial',fault:'foreign cell after scroll'}));
test('SCN-07 waits for the diagram update after revealing the four-pixel Filter',
  async t=>exerciseClone(t,{kind:'savedFilter',offscreen:'rendering after scroll'}));
for (const [changed,changeOnScroll] of Object.entries({
  'package path':({page})=>{
    page.context.__loginomDockPreparationV1.receipts.get('open').packageNode.PackageFileName='/fixture/Other.lgp';
  },
  workflow:({page})=>{
    const active=page.app.Application.FInstance.FMainForm.FItems.Workspace.getActiveTab();
    active.Controller.Node.data.node=new page.app.WorkFlowTreeNode();
  },
  GUID:({node})=>{node.FGuid='replacement';},
  selection:({setSelection,other})=>{setSelection([other.FCell]);},
})) {
  test('SCN-07 refuses Clone if revealing the four-pixel Filter changes the '+changed,
    async t=>exerciseClone(t,{kind:'savedFilter',offscreen:'partial',changeOnScroll}));
}
for (const fault of ['missing menu command','duplicate menu command','disabled menu command','foreign menu handler',
  'stale menu selection','stale menu package path','pre-existing menu']) {
  test('SCN-07 refuses Clone with '+fault, async t=>exerciseClone(t,{kind:'savedFilter',fault}));
}
test('SCN-07 keeps a context-menu Clone pending after losing its dispatch reply',
  async t=>exerciseClone(t,{kind:'savedFilter',fault:'missing dispatch reply'}));
test('SCN-07 keeps a context-menu Clone pending if its handler throws after copying',
  async t=>exerciseClone(t,{kind:'savedFilter',fault:'lost click'}));
test('SCN-07 preserves Full Join settings and the sources of both inputs through the node menu',
  async t=>exerciseClone(t,{kind:'join',contextMenu:true}));
test('SCN-07 explains the stale binding and resumes the same saved workflow',
  async t=>exerciseClone(t,{afterSave:'hint'}));
test('SCN-07 binds the exact Save receipt path before cloning Filter',
  async t=>exerciseClone(t,{afterSave:'exact-path'}));
test('SCN-07 rejects the same filename in another directory after Save As',
  async t=>exerciseClone(t,{afterSave:'exact-path',fault:'same filename in another directory'}));
test('SCN-07 refuses a different package or changed selection before Clone',
  async t=>exerciseClone(t,{afterSave:'foreign'}));
test('SCN-07 scrolls to the observed GUID at x=1100 in a 1000px viewport before cloning',
  async t=>exerciseClone(t,{offscreen:true}));
test('SCN-07 refuses selection when the observed GUID is replaced during scroll',
  async t=>exerciseClone(t,{offscreen:'guid changed'}));
test('SCN-07 dispatches to the original GUID before selection can change between browser calls',
  async t=>exerciseClone(t,{fault:'selection changes before coordinate click'}));
test('SCN-07 refuses a Clone when the native resolver disagrees with the graph selection',
  async t=>exerciseClone(t,{fault:'native selection disagrees'}));
test('SCN-07 refuses a Clone with a foreign toolbar handler',
  async t=>exerciseClone(t,{fault:'foreign toolbar handler'}));
test('SCN-07 releases Dock when the native progress queue refuses Clone before execution',
  async t=>exerciseClone(t,{fault:'busy progress queue'}));
test('SCN-07 releases Dock when the native progress queue refuses Clone from the node menu',
  async t=>exerciseClone(t,{kind:'savedFilter',fault:'busy progress queue'}));
test('SCN-07 leaves an accepted Clone pending when its dispatch reply is missing',
  async t=>exerciseClone(t,{fault:'missing dispatch reply'}));
test('SCN-07 leaves an accepted Clone pending when the graph still matches at the deadline',
  async t=>exerciseClone(t,{fault:'accepted without graph change'}));
test('SCN-07 leaves an unknown click pending and never repeats it', async t=>exerciseClone(t,{fault:'lost click'}));
test('SCN-07 leaves a clone with a different source pending', async t=>exerciseClone(t,{fault:'different source'}));
test('SCN-07 refuses a clone if the original selection changed', async t=>exerciseClone(t,{fault:'selection lost'}));
test('SCN-07 refuses a clone if the original node changed', async t=>exerciseClone(t,{fault:'original changed'}));

function fillGraph(page,model,byTid,{nodes,links}) {
  const addNode=label=>{
    const x=820,y=620;
    page.add('g',prefix+label,'',{x,y,width:60,height:30});
    page.add('g',prefix+label+';Label;Label',label,{x,y:y-15,width:60,height:15});
    const node=byTid.get(prefix+label);
    node.FLabel.FRawValue=label;
    node.FCell.geometry={x,y};
    return label;
  };
  if (links) {
    const from=Array.from({length:20},(_,i)=>addNode('From'+i));
    const to=Array.from({length:20},(_,i)=>addNode('To'+i));
    const native=model.FDiagram.FLinks.FCollection;
    for (let i=0,count=links-native.length;i<count;i++) {
      const sourceIndex=Math.floor(i/20);
      page.add('path',linkTid(from[sourceIndex],0,to[i%20],sourceIndex),'',{x:790,y:610,width:20,height:10});
    }
  }
  while (model.FDiagram.FNodes.FCollection.length<nodes) addNode('Extra'+byTid.size);
}

function installNativeClone(page,model,byTid,node,tid,{fault,example,finalReadMs,contextMenu}) {
  const prefix='MF;TF-1';
  const {app,document}=page;
  const diagram=model.FDiagram;
  const graph=diagram.FmxGraph;
  const clicks=[];
  const menuOpens=[];
  const handlerCalls=[];
  let selected=[];
  diagram.FAnnotation={FCollection:[]};
  const form=page.add('div',prefix+';ModelForm','',{x:0,y:0,width:0,height:0});
  graph.container.remove();
  form.append(graph.container);
  const svg=page.add('svg',null,'',{x:0,y:0,width:0,height:0},graph.container);
  const drawPane=page.add('g',null,'',{x:0,y:0,width:0,height:0},svg);
  const siblingPane=fault?.includes('sibling SVG line')
    ? page.add('svg',null,'',{x:0,y:0,width:0,height:0},graph.container) : null;
  graph.view.getDrawPane=()=>drawPane;
  model.FView={el:{dom:form}};
  model.FCreateDraggedNodeStarted=false;
  model.FDraggingOverGraph=false;
  graph.getSelectionCells=()=>selected;
  const clone=page.add('button',prefix+';ModelForm;btnClone','',{x:420,y:30,width:20,height:20},form);
  const save=page.add('button',prefix+';btnSave','',{x:460,y:30,width:20,height:20},form);
  const saveAs=page.add('button',prefix+';btnSaveAs','',{x:490,y:30,width:20,height:20},form);
  clone.id='clone';
  clone.disabled=fault==='disabled command';
  const toolbarClone={el:{dom:clone},disabled:clone.disabled,scope:model};
  model.Items={btnClone:toolbarClone};
  page.context.Ext={getCmp:id=>id===clone.id?toolbarClone:null};
  let transition,progress,finishProgressRead;
  // Model the 7.4.2 maskless OnServerProgress lock and the Clone handler's
  // synchronous refusal while that same ModelForm queue is occupied.
  const holdServerProgress=()=>{
    progress=new Promise(resolve=>{finishProgressRead=resolve;}).finally(()=>{progress=null;});
  };
  const releaseServerProgress=async()=>{
    finishProgressRead();
    await progress;
  };
  const decisionReads=[];
  let decisionReadDone=false;
  const trackDecision=finalReadMs!==undefined || fault==='original link deleted before decision read';
  page.evaluate=async (read,args)=>{
    const graphRead=args?.track_link_guids || typeof read==='string' && read.includes('track_link_guids');
    if (graphRead) {
      transition?.();
      if (progress && page.elapsed>=160) await releaseServerProgress();
    }
    if (finalReadMs!==undefined && typeof read==='string' && graphRead && !clicks.length)
      start=Number(/"deadline":(\d+)/.exec(read)[1])-30_000;
    const final=trackDecision && decisionReads.length===2 && !decisionReadDone;
    if (final) decisionReadDone=true;
    if (final && fault==='original link deleted before decision read') {
      // Model a completed SyncModelDiagramLines(istDelete) between browser calls.
      const [link]=diagram.FLinks.FCollection.splice(0,1);
      const {states}=page.graphModels.get(graph.container);
      states.get(link.FCell).shape.node.remove();
      states.delete(link.FCell);
    }
    const result=typeof read==='string' ? runInContext(read,page.context) : read(args);
    if (trackDecision && clicks.length===1 && graphRead && decisionReads.length<2)
      decisionReads.push(page.elapsed);
    if (final && finalReadMs!==undefined) page.elapsed+=finalReadMs;
    if (fault==='missing dispatch reply' && ['clone','clone-menu'].includes(args?.control) && result?.dispatched)
      return undefined;
    return result;
  };
  page.location.pathname='/';
  let start=Date.now();
  class Clock extends Date { static now() { return start+page.elapsed; } }
  page.elapsed=0;
  page.context.Date=Clock;
  page.waitForTimeout=async ms=>{page.elapsed+=ms;};
  for (const [name,link] of diagram.FLinks.FCollection.entries()) {
    link.FGuid??='original-'+name;
    const drawing=graph.view.getState(link.FCell).shape.node;
    drawing.remove();
    drawPane.append(drawing);
    drawing.checkVisibility=()=>true;
  }

  app.PackageTreeNode=class PackageTreeNode {};
  app.WorkFlowTreeNode=class WorkFlowTreeNode {};
  const packageNode=Object.assign(new app.PackageTreeNode(),{ReadOnly:false});
  const workflow=Object.assign(new app.WorkFlowTreeNode(),{ParentNode:packageNode});
  const connection={Connected:true,Session:{},UserName:'worker'};
  const main=app.Application.FInstance.FMainForm;
  main.FMapTree={FServerConnection:connection};
  const active={Controller:{Node:{data:{node:workflow}},FController:model}};
  main.FItems.Workspace.getActiveTab=()=>active;
  page.context.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['open',{
    request:JSON.stringify({session:'session'}),phase:'verified',workflowId:'wf',tab:page.tab,packageNode,boundPackagePath:null,
    stepWorkflowNode:workflow,nodeTargetWorkflowNode:workflow,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
  }]])};
  app.ModelForm.prototype.GetOneSelectedNode=function () {
    if (fault==='native selection disagrees') return byTid.get(prefix+';Graph;Sorting');
    return selected.length===1 ? diagram.FNodes.FCollection.find(n=>n.FCell===selected[0]) : false;
  };
  const copySelectedNode=()=>{
    assert.deepEqual(selected,[node.FCell]);
    clicks.push(node.FGuid);
    if (fault==='accepted without graph change') return;
    const label=example.label+'@0-0', cloneTid=tid.slice(0,-example.label.length)+label;
    page.add('g',cloneTid,'',{x:540,y:100,width:100,height:60});
    const cloneLabel=page.add('g',cloneTid+';Label;Label',label,{x:540,y:80,width:100,height:15});
    page.add('g',cloneTid+';Setting','',{x:540,y:170,width:20,height:20});
    const added=byTid.get(cloneTid);
    added.FGuid='f7a9016c-a80a-41eb-952c-e56e8da60e4d';
    added.FIconCls=node.FIconCls;
    added.FLabel.FRawValue=label;
    added.FCell.geometry={x:540,y:100};
    added.data=structuredClone(node.data);
    if (fault==='clone opens label editor') {
      added.FLabel.FCell.visible=true;
      cloneLabel.style.visibility='hidden';
      graph.cellEditor={editingCell:added.FLabel.FCell};
      let escapes=0;
      page.keyboard={press:async key=>{
        assert.equal(key,'Escape');
        escapes++;
        if (graph.cellEditor?.editingCell===added.FLabel.FCell) {
          graph.cellEditor.editingCell=null;
          cloneLabel.style.visibility='visible';
        }
      }};
      clicks.escapes=()=>escapes;
    }
    if (fault==='foreign label editor after clone') {
      added.FLabel.FCell.visible=true;
      cloneLabel.style.visibility='hidden';
      graph.cellEditor={editingCell:node.FLabel.FCell};
      page.keyboard={press:async ()=>{ assert.fail('Escape must not be pressed for a foreign label editor'); }};
    }
    if (fault==='reset join settings') added.data={...added.data,mode:'inner',keys:[]};
    for (const [source,output,input,portKind] of example.inputs) {
      const cloneInput=['swapped inputs','swapped SVG inputs'].includes(fault)?1-input:input;
      const drawing=page.add('path',linkTid(fault==='different source'?example.label:source,output,label,cloneInput,portKind),'',
        {x:440,y:120+input*12,width:45,height:0},input===0 && fault==='sibling SVG line' ? siblingPane : drawPane);
      drawing.checkVisibility=()=>drawing.style.visibility!=='hidden';
      const edge=diagram.FLinks.FCollection.at(-1);
      edge.FGuid='cloned-link-'+input;
      edge.FTargetPort.FPortIndex=fault==='swapped SVG inputs'?input:cloneInput;
      if (input===0 && fault?.startsWith('binding ')) {
        const getState=graph.view.getState;
        graph.view.getState=cell=>cell===edge.FCell && (fault!=='binding returns after 160 ms' || page.elapsed<160)
          ? undefined : getState(cell);
      }
      if (input===0 && fault==='between reads: sibling SVG line') {
        transition=()=>{
          if (page.elapsed<80) return;
          drawing.remove();
          siblingPane.append(drawing);
          transition=null;
        };
      }
      if (input===0 && fault?.startsWith('between reads:') && recovering.includes(fault)) {
        const states=page.graphModels.get(graph.container).states;
        let stable=states.get(edge.FCell);
        transition=()=>{
          if (page.elapsed>=160) {
            states.set(edge.FCell,stable);
            transition=null;
          } else if (fault==='between reads: missing binding') {
            states.delete(edge.FCell);
          } else if (drawing.isConnected) {
            const replacement=page.add('path',null,'',drawing.box,drawPane);
            replacement.attrs['data-tid']=drawing.getAttribute('data-tid');
            replacement.checkVisibility=()=>true;
            drawing.remove();
            stable={shape:{node:replacement}};
          }
        };
      }
      if (input===0) {
        if (fault==='missing SVG line' || fault==='detached SVG line') drawing.remove();
        if (fault==='missing SVG line') page.graphModels.get(graph.container).states.delete(edge.FCell);
        if (fault==='unidentified SVG line') delete drawing.attrs['data-tid'];
        if (fault==='hidden SVG line') drawing.style.visibility='hidden';
      }
      if (input===0 && fault==='different SVG source') drawing.attrs['data-tid']=linkTid('Right',0,label,cloneInput);
      if (input===0 && fault==='different SVG output') drawing.attrs['data-tid']=linkTid(source,0,label,cloneInput);
      bindPortKind(edge,portKind);
      if (fault==='extra link') diagram.FLinks.FCollection.push({...edge,FGuid:'extra-link'});
    }
    if (fault==='open diagram update') {
      const links=diagram.FLinks.FCollection;
      const original=links.shift();
      graph.model={updateLevel:1};
      transition=()=>{
        if (page.elapsed<160) return;
        links.unshift(original);
        graph.model.updateLevel=0;
        transition=null;
      };
    }
    if (finalReadMs!==undefined) page.elapsed=29_910;
    if (fault==='lost click') throw Error('Click response lost');
    if (fault==='selection lost') selected=[added.FCell];
    if (fault==='original changed') node.FCell.geometry.x++;
    if (fault==='binding pending and original link changed') diagram.FLinks.FCollection[0].FGuid='replaced-original';
  };
  app.ModelForm.prototype.OnCloneNode=function () {
    assert.equal(this,model);
    handlerCalls.push(node.FGuid);
    if (progress) return undefined;
    copySelectedNode();
    return Promise.resolve();
  };
  toolbarClone.handler=fault==='foreign toolbar handler'
    ? ()=>assert.fail('The unbound handler was called')
    : model.OnCloneNode;
  if (contextMenu) clone.style.visibility='hidden';
  page.mouse.click=async (x,y,{button}={})=>{
    const hit=document.elementFromPoint(x,y);
    const hitTid=hit?.getAttribute('data-tid');
    if (button==='right') {
      assert.ok(contextMenu);
      assert.equal(hitTid,tid);
      assert.deepEqual(selected,[node.FCell]);
      menuOpens.push(node.FGuid);
      const root=page.add('div','mn','',{x,y,width:120,height:50});
      const menu={el:{dom:root},items:{items:[]},hide:()=>root.remove()};
      model.FNodeContextMenu=menu;
      root.id='node-menu';
      const count=fault==='missing menu command'?0:fault==='duplicate menu command'?2:1;
      for (let i=0;i<count;i++) {
        const item=page.add('div','mn;mniCloneNode','Клонировать узел',{x,y:y+i*25,width:120,height:25},root);
        item.id='node-menu-clone-'+i;
        const handler=fault==='foreign menu handler' ? ()=>assert.fail('The unbound handler was called') : model.OnCloneNode;
        const component={el:{dom:item},disabled:fault==='disabled menu command',handler,scope:model};
        item.click=()=>{
          menu.hide();
          try {
            component.handler.call(component.scope,component);
          } catch (error) {
            // A DOM click does not propagate an exception thrown by its listener.
            if (fault!=='lost click' || error.message!=='Click response lost') throw error;
          }
        };
        menu.items.items.push(component);
      }
      const getCmp=page.context.Ext.getCmp;
      page.context.Ext.getCmp=id=>id===root.id?menu:menu.items.items.find(item=>item.el.dom.id===id)??getCmp(id);
      if (fault==='stale menu selection') selected=[byTid.get(prefix+';Graph;'+example.inputs[0][0]).FCell];
      if (fault==='stale menu package path') packageNode.PackageFileName='/multica-studio-reviewer/Another/Filter.lgp';
      return;
    }
    if (hit===clone) {
      // Model a selection change in a browser turn after the coordinate read.
      if (fault==='selection changes before coordinate click') {
        const sorting=byTid.get(prefix+';Graph;Sorting');
        selected=[sorting.FCell];
        clicks.push(sorting.FGuid);
        const sortingClone=prefix+';Graph;Sorting@0-0';
        page.add('g',sortingClone,'',{x:540,y:100,width:100,height:60});
        page.add('g',sortingClone+';Label;Label','Sorting@0-0',{x:540,y:80,width:100,height:15});
        Object.assign(byTid.get(sortingClone),{FGuid:'wrong-clone',FIconCls:sorting.FIconCls});
        return;
      }
      toolbarClone.handler.call(model,toolbarClone);
    } else if (hit===save) {
      clicks.push('save');
    } else if (hit===saveAs) {
      clicks.push('save as');
    } else if (byTid.has(hitTid)) {
      selected=[byTid.get(hitTid).FCell];
    } else {
      assert.fail('Unexpected click on '+hitTid);
    }
  };
  if (contextMenu) {
    graph.container.scrollLeft=graph.container.scrollTop=0;
    graph.getCellAt=()=>node.FCell;
    if (fault==='pre-existing menu') page.add('div','mn','',{x:720,y:260,width:120,height:50});
  }
  return {clicks,menuOpens,handlerCalls,decisionReads,holdServerProgress,releaseServerProgress,
    setSelection:cells=>{selected=cells;}};
}
