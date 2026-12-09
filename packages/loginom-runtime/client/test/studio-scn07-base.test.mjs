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
import {origin,scriptGraphFixture} from './support/workspace-ui-fixture.mjs';

const filterType='transform.filter_data';
const originalLink='MF;TF-1;Graph;Sorting|Output_Data-0|Filter|Input_Data-0';
const cloneTool='dock_scenario_clone_filter';

async function exerciseClone(t,{fault,inactiveFlagDiffers=false}={}) {
  const {page,tid,node,byTid,model}=scriptGraphFixture('Filter','bg-vendor-icon-filterdata');
  const conditions=inactiveFlagDiffers
    ? [{column:'PackageName',type:5,operator:7,caseSensitive:false}]
    : [{column:'Amount',type:4,operator:2,value:100,caseSensitive:false}];
  node.FGuid='42e7502e-9fbb-4bff-8188-2e907fed167c';
  node.FLabel.FRawValue='Filter';
  node.FCell.geometry={x:100,y:100};
  node.data={conditions:structuredClone(conditions)};
  page.app.Version='7.4.2';
  page.context.innerWidth=1000;
  page.context.innerHeight=800;
  page.add('g','MF;TF-1;Graph;Sorting','',{x:350,y:100,width:100,height:60});
  page.add('g','MF;TF-1;Graph;Sorting;Label;Label','Sorting',{x:350,y:80,width:100,height:15});
  const sorting=byTid.get('MF;TF-1;Graph;Sorting');
  sorting.FGuid='f4e7502e-9fbb-4bff-8188-2e907fed167c';
  sorting.FIconCls='bg-vendor-icon-sorting';
  sorting.FLabel.FRawValue='Sorting';
  sorting.FCell.geometry={x:350,y:100};
  page.add('path',originalLink,'',{x:245,y:120,width:100,height:10});
  const {clicks,openings}=installNativeClone(page,model,byTid,node,tid,{fault,inactiveFlagDiffers});
  const scope={scope:'graph'};
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const directory=await mkdtemp(join(tmpdir(),'studio-scn07-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const result=await runInContext('('+params.arguments.code+')',page.context)(page);
    return {content:[{type:'text',text:JSON.stringify(result)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'cli-user-v1',version:'1'});
  const workflowRef={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:page.tab.getAttribute('data-tid'),navigation_path:[]};
  const metadata={client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),sessionId:'session',
    targetIdentity:{loginom_build:'7.4.2'},workspaceReady:true,workflowRef,
    workspacePreparation:{operation_id:'open',state:{operation_id:'open',status:'READY',document_id:'doc',
      workflow_ref:workflowRef,loginom_account:'worker',target:{loginom_build:'7.4.2'},package_ref:{read_only:false}}}};
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:origin+'/',stateDir:directory, actionManifestUri:release.actionManifestUri,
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
    const before=await observe();
    assert.equal(before.nodes.length,2);
    assert.equal(before.nodes.find(n=>n.node_id===node.FGuid)?.type,filterType);
    assert.equal(before.nodes.find(n=>n.node_id===sorting.FGuid)?.type,'transform.sorting');
    assert.deepEqual(before.links,[originalLink]);
    const {tools}=await client.listTools();
    if (tools.some(tool=>tool.name===cloneTool)) {
      const result=await client.callTool({name:cloneTool,arguments:{operation_id:'clone',document_id:'doc',
        workflow_id:workflowRef.workflow_id,node_id:node.FGuid}});
      if (fault==='unloaded settings') {
        assert.equal(result.structuredContent?.status,'NOT_APPLIED',JSON.stringify(result));
        assert.deepEqual(clicks,[]);
        assert.deepEqual(openings,[node.FGuid]);
        await observe();
        return;
      }
      if (fault) {
        assert.equal(result.structuredContent?.status,'AMBIGUOUS',JSON.stringify(result));
        assert.equal(result.structuredContent?.effect_possible,true);
        const replay=await client.callTool({name:cloneTool,arguments:{operation_id:'clone',document_id:'doc',
          workflow_id:workflowRef.workflow_id,node_id:node.FGuid}});
        assert.deepEqual(replay.structuredContent,result.structuredContent);
        const retry=await client.callTool({name:cloneTool,arguments:{operation_id:'another-clone',document_id:'doc',
          workflow_id:workflowRef.workflow_id,node_id:node.FGuid}});
        assert.match(JSON.stringify(retry),/pending Dock operation/);
        assert.deepEqual(clicks,[node.FGuid]);
        return;
      }
      assert.equal(result.structuredContent?.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(model.FDiagram.FmxGraph.getSelectionCells(),[node.FCell],
        'the original filter must be the only selection after the last wizard closes');
    } else {
      // Probe the existing route for opening the node's native context menu.
      const graphRef=before.ui.elements.find(e=>e.tid===tid)?.ref;
      assert.ok(graphRef,'the public observation must identify the original filter');
      await assert.rejects(client.callTool({name:'dock_ui_action',arguments:{operation_id:'open-filter-menu',
        observation_id:before.observation_id,action:{verb:'right_click',ref:graphRef}}}),/Unknown Dock tool/);
      t.diagnostic('user-v1 has no clone tool and refused opening the native node menu (Unknown Dock tool)');
    }
    const after=await observe();
    const originalIds=new Set(before.nodes.map(n=>n.node_id));
    const added=after.nodes.filter(n=>!originalIds.has(n.node_id));
    const identities=nodes=>nodes.map(n=>[n.node_id,n.type,n.node_ref.node_label]);
    assert.deepEqual(identities(after.nodes.filter(n=>originalIds.has(n.node_id))),identities(before.nodes));
    assert.ok(after.links.includes(originalLink));
    assert.deepEqual(node.data.conditions,conditions);
    assert.equal(added.length,1,'expected exactly one new node after reading the scenario again');
    assert.equal(added[0].type,filterType);
    const cloneConditions=[...byTid.values()].find(n=>n.FGuid===added[0].node_id)?.data?.conditions;
    assert.deepEqual(cloneConditions, inactiveFlagDiffers ? [{...conditions[0],caseSensitive:true}] : conditions);
    assert.equal(after.links.length,2);
    assert.ok(after.links.includes('MF;TF-1;Graph;Sorting|Output_Data-0|'+added[0].node_ref.node_label+'|Input_Data-0'));
    assert.deepEqual(clicks,[node.FGuid]);
    assert.deepEqual(openings,[node.FGuid,node.FGuid,added[0].node_id]);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
}

test('SCN-07 duplicates a configured filter and its incoming link in user-v1', async t=>exerciseClone(t));
test('SCN-07 accepts equivalent PackageName not_null conditions with different inactive case flags',
  async t=>exerciseClone(t,{inactiveFlagDiffers:true}));
test('SCN-07 never clones a filter whose saved conditions have not loaded', async t=>exerciseClone(t,{fault:'unloaded settings'}));
test('SCN-07 leaves an unknown click pending and never repeats it', async t=>exerciseClone(t,{fault:'lost click'}));
test('SCN-07 leaves differing filter settings pending after delayed readback', async t=>exerciseClone(t,{fault:'different settings'}));
test('SCN-07 leaves a clone with a different source pending', async t=>exerciseClone(t,{fault:'different source'}));

function installNativeClone(page,model,byTid,node,tid,{fault,inactiveFlagDiffers}) {
  const prefix='MF;TF-1';
  const {app,document}=page;
  const diagram=model.FDiagram;
  const graph=diagram.FmxGraph;
  const controls=new Map(), clicks=[], openings=[];
  let selected=[],wizard;
  const form=page.add('div',prefix+';ModelForm','',{x:0,y:0,width:0,height:0});
  graph.container.remove();
  form.append(graph.container);
  model.FView={el:{dom:form}};
  model.FCreateDraggedNodeStarted=false;
  model.FDraggingOverGraph=false;
  graph.getSelectionCells=()=>selected;
  const clone=page.add('button',prefix+';ModelForm;btnClone','',{x:420,y:30,width:20,height:20},form);
  clone.id='clone';
  controls.set(clone.id,{el:{dom:clone}});
  const messageBox={$className:'Ext.window.MessageBox',el:{}};
  page.context.Ext={getCmp:id=>controls.get(id),Msg:messageBox};
  page.evaluateHandle=async (read,args)=>{
    const state=read(args);
    return {evaluate:async project=>project(state),dispose:async()=>{},state};
  };
  page.evaluate=async (read,args)=>read(args?.closing?{...args,closing:args.closing.state}:args);
  page.location.pathname='/';
  const start=Date.now();
  class Clock extends Date { static now() { return start+page.elapsed; } }
  page.elapsed=0;
  page.context.Date=Clock;
  page.waitForTimeout=async ms=>{page.elapsed+=ms;};
  for (const [name,link] of diagram.FLinks.FCollection.entries()) link.FGuid='original-'+name;

  app.PackageTreeNode=class PackageTreeNode {};
  app.WorkFlowTreeNode=class WorkFlowTreeNode {};
  app.ModelNodeTreeNode=class ModelNodeTreeNode {};
  app.WizardTreeNode=class WizardTreeNode {};
  class WizardModelComponentForm {}
  const packageNode=Object.assign(new app.PackageTreeNode(),{ReadOnly:false});
  const workflow=Object.assign(new app.WorkFlowTreeNode(),{ParentNode:packageNode});
  const connection={Connected:true,Session:{},UserName:'worker'};
  const main=app.Application.FInstance.FMainForm;
  main.FMapTree={FServerConnection:connection};
  const active={Controller:{Node:{data:{node:workflow}},FController:model}};
  main.FItems.Workspace.getActiveTab=()=>active;
  page.context.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['open',{
    request:JSON.stringify({session:'session'}),phase:'verified',workflowId:'wf',tab:page.tab,packageNode,
    stepWorkflowNode:workflow,nodeTargetWorkflowNode:workflow,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
  }]])};
  function openSettings(target) {
    openings.push(target.FGuid);
    const root=page.add('div',prefix+';WizrdMCF','',{x:200,y:200,width:600,height:400});
    const close=page.add('button',prefix+';WizrdMCF;btnClose','',{x:410,y:500,width:30,height:20},root);
    close.id='close';
    controls.set(close.id,{el:{dom:close}});
    const panel=page.add('div',prefix+';WizrdMCF;FilterDataWizard;FilterDataPanel','',
      {x:250,y:250,width:300,height:200},root);
    panel.id='filter-panel';
    panel.checkVisibility=()=>panel.isConnected;
    const condition=target.data.conditions[0];
    const store=items=>({$className:'Ext.data.Store',getData:()=>({items}),getCount:()=>items.length,
      getProxy:()=>({$className:'bg.ext.CollectionProxy'})});
    const loadedAt=page.elapsed+80;
    const rows=[{isModel:true,internalId:'record-'+target.FGuid,get data() {
      const unloaded=fault==='unloaded settings'||(fault==='different settings'&&page.elapsed<loadedAt);
      return {Name:unloaded?'':condition.column,DataType:unloaded?0:condition.type,RowNumberer:0,
        RelationType:condition.operator,CaseSensitive:condition.caseSensitive,UseVariables:0,CompareValue:unloaded?undefined:condition.value};
    }}];
    const filters=store(rows);
    filters.isLoading=()=>fault!=='unloaded settings'&&fault!=='different settings'&&page.elapsed<loadedAt;
    const fields=store([{isModel:true,internalId:'column',data:{RowNumberer:0,Value:condition.column,
      Name:condition.column,DisplayText:condition.column,DataType:condition.type}}]);
    const component={$className:'bg.components.filterdata.view.FilterDataPanel',el:{dom:panel},
      getStore:()=>filters,getSelectionModel:()=>({getSelection:()=>[]})};
    component.Controller={FView:component,FFilterItemsStore:filters,FColumnInfoStore:fields};
    controls.set(panel.id,component);
    const nodeTree=Object.assign(new app.ModelNodeTreeNode(),{ParentNode:workflow,FGuid:target.FGuid,FModelNode:target.data});
    const wizardTree=Object.assign(new app.WizardTreeNode(),{ParentNode:nodeTree});
    const wizardModel=Object.assign(new WizardModelComponentForm(),{FModelNode:target.data,FView:{el:{dom:root}}});
    active.Controller={Node:{data:{node:wizardTree}},FController:wizardModel};
    wizard=root;
  }
  function closeSettings() {
    const dialog=page.add('div','msgbox','',{x:450,y:200,width:300,height:180});
    dialog.attrs.role='dialog';
    dialog.innerText='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет';
    messageBox.el.dom=dialog;
    messageBox.cfg={fn() {}};
    for (const [which,label,x] of [['yes','Да',480],['no','Нет',520]]) {
      const button=page.add('button','msgbox;tlb;'+which,label,{x,y:310,width:30,height:20},dialog);
      button.innerText=label;
      button.id=which;
      controls.set(which,{el:{dom:button}});
    }
  }
  page.mouse.click=async (x,y)=>{
    const hit=document.elementFromPoint(x,y);
    const hitTid=hit?.getAttribute('data-tid');
    if (hit===clone) {
      assert.deepEqual(selected,[node.FCell]);
      clicks.push(node.FGuid);
      const label='Filter@0-0', cloneTid=tid.replace(/Filter$/,label);
      page.add('g',cloneTid,'',{x:540,y:100,width:100,height:60});
      page.add('g',cloneTid+';Label;Label',label,{x:540,y:80,width:100,height:15});
      page.add('g',cloneTid+';Setting','',{x:540,y:170,width:20,height:20});
      const added=byTid.get(cloneTid);
      added.FGuid='f7a9016c-a80a-41eb-952c-e56e8da60e4d';
      added.FIconCls=node.FIconCls;
      added.FLabel.FRawValue=label;
      added.FCell.geometry={x:540,y:100};
      added.data=structuredClone(node.data);
      if (fault==='different settings') added.data.conditions[0].value++;
      if (inactiveFlagDiffers) added.data.conditions[0].caseSensitive=true;
      const source=fault==='different source'?'Filter':'Sorting';
      page.add('path',prefix+';Graph;'+source+'|Output_Data-0|'+label+'|Input_Data-0','',
        {x:440,y:120,width:45,height:10});
      const edge=diagram.FLinks.FCollection.at(-1);
      edge.FGuid='cloned-link';
      edge.FTargetPort.FGuid=diagram.FLinks.FCollection[0].FTargetPort.FGuid;
      if (fault==='lost click') throw Error('Click response lost');
    } else if (hitTid===prefix+';WizrdMCF;btnClose') {
      closeSettings();
    } else if (hitTid==='msgbox;tlb;yes') {
      messageBox.el.dom.remove();
      wizard.remove();
      active.Controller={Node:{data:{node:workflow}},FController:model};
      selected=[];
    } else if (hitTid?.endsWith(';Setting')) {
      const target=byTid.get(hitTid.slice(0,-';Setting'.length));
      assert.deepEqual(selected,[target.FCell]);
      openSettings(target);
    } else if (byTid.has(hitTid)) {
      selected=[byTid.get(hitTid).FCell];
    }
  };
  return {clicks,openings};
}
