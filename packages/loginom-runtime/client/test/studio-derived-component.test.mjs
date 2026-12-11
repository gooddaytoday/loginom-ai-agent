import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('the user profile exposes derived component lifecycle through the Studio operation registry', () => {
  const op = findStudioOp('dock_derived_component');
  assert.ok(op);
  assert.equal(op.enabled({userProfile:true}),true);
  assert.equal(typeof op.verifyCode,'function');
});

import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createBridge} from '../lib/bridge.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createActionRuntime} from '../lib/executor.mjs';

const op=findStudioOp('dock_derived_component');
const origin='https://studio.example';
const workflowRef={workflow_id:'wf',prefix:'MF;TF',tab_tid:'tab',navigation_path:[]};
const formTid='MF;TF;ModelForm;ConfigureDerivedVendorForm';
const canvasTid='MF;TF;ModelForm;cmpDiagram';
const create={kind:'create',node_id:'base',allow_execute:false,allow_derived:true};
const request=(change,operation_id='lifecycle')=>({operation_id,document_id:'doc',workflow_id:'wf',change});

function fixture({sourceClass,numberOfNodes=1,studioError=false,linked=false,ignoreRestore=false,badUpdate=false,badReset=false}={}) {
  const gestures=[], dom=new Map(), components=new Map(), keyState=new Set();
  const box=(x=0,y=0,width=800,height=700)=>({x,y,left:x,top:y,width,height,right:x+width,bottom:y+height});
  const el=(id,rect=box())=>({id,isConnected:true,getBoundingClientRect:()=>rect,contains:e=>e?.id===id});
  const tab=el('tab');
  tab.classList={contains:name=>name==='x-tab-active'};
  dom.set('tab',tab);
  const canvas=el('canvas',box(260,30));
  let scroll=27, restoreFails=ignoreRestore;
  Object.defineProperty(canvas,'scrollTop',{get:()=>scroll,set:value=>{
    if (restoreFails && value===27) throw Error('view temporarily unavailable');
    scroll=value;
  }});
  canvas.scrollLeft=13;
  dom.set(canvasTid,canvas);
  const row=el('row',box(20,25,200,30));
  row.closest=()=>null;
  canvas.closest=()=>null;
  const collection=values=>({Count:values.length,Items:i=>values[i]});
  const node=(Guid,GlobalNodeID,DisplayName)=>({Guid,GlobalNodeID,DisplayName});
  const edge=(from,to)=>({SourcePort:{Guid:'out',Parent:{ParentNode:from}},TargetPort:{Guid:'in',Parent:{ParentNode:to}}});
  const workflow=(nodes,edges)=>({Nodes:collection(nodes),ServiceNodes:collection([]),Links:collection(edges),ServiceLinks:collection([])});
  const component=flow=>({Engine:{Model:{WorkFlow:flow}}});
  const sort=node('sort','sort','Sorting'), filter=node('filter','filter','Filter v2'), grouping=node('group','group','Group');
  const baseComponent=component(workflow([sort,filter,grouping],[edge(sort,filter),edge(filter,grouping)]));
  const derivedVendor={Targets:3,BaseComponent:baseComponent};
  let referring;
  const vendorItem={VendorGuid:'vendor',Vendor:derivedVendor};
  const items=[
    {data:{vendorGuid:'vendor',vendor:derivedVendor},getTreeStore:()=>store},
    {data:{vendorGuid:'older'},getTreeStore:()=>store},
  ];
  items[0].parentNode={isExpanded:()=>!folderCollapsed,collapse:()=>{folderCollapsed=true;}};
  let folderCollapsed=true, vendorSelection=[items[1]], offset={x:0,y:5};
  const store={getRoot:()=>({cascadeBy:fn=>items.forEach(fn)})};
  const section=()=>({collapsed:true,expand(){this.collapsed=false;},collapse(){this.collapsed=true;}});
  const panelSection=section(), accordion=section();
  const scroller={getPosition:()=>offset,scrollTo:(x,y)=>{offset={x,y};}};
  const panel={
    getStore:()=>store,getSelection:()=>vendorSelection,getSelectionModel:()=>({
      deselectAll:()=>{vendorSelection=[];},select:records=>{vendorSelection=records;},
    }),
    ensureVisible:()=>{folderCollapsed=false;offset={x:0,y:100};},
    getView:()=>({getNode:()=>row,getRecord:()=>items[0],getScrollable:()=>scroller}),
  };

  class GraphNode {
    constructor(id,data={}) { this.FGuid=id; this.data=data; this.FCell={id}; }
    GetData() { return this.data; }
  }
  class GenericNode extends GraphNode {}
  class GenericInheritedNode extends GenericNode {}
  class ExecuteNode extends GraphNode {}
  class LoopNode extends ExecuteNode {}
  class ReferenceNode extends GraphNode {}
  const classes={GenericNode,GenericInheritedNode,ExecuteNode,LoopNode,ReferenceNode};
  const original=new classes[sourceClass??(linked?'GenericInheritedNode':'GenericNode')]('base');
  const instanceFilter=node('filter','local-filter','Old filter');
  original.data={GlobalNodeID:'instance-global',Guid:'base',VendorModified:true,Vendor:derivedVendor,
    Component:component(workflow([instanceFilter],[]))};
  const graph={
    model:{updateLevel:0,contains:()=>true},view:{getState:()=>({x:10,y:15,width:32,height:32})},
    container:canvas,getSelectionCells:()=>selection,setSelectionCells:cells=>{selection=cells;},getCellAt:()=>null,
  };
  let selection=[];
  const nodes=[original,...Array.from({length:numberOfNodes-1},(_,i)=>new GraphNode('other-'+i))];
  const diagram={FmxGraph:graph,FNodes:{FCollection:nodes},FLinks:{FCollection:[]},FAnnotation:{FCollection:[]},
    SelectItems:chosen=>{gestures.push('select');selection=chosen.map(n=>n.FCell);}};
  const field=value=>({getValue:()=>value,setValue:v=>{value=v;}});
  const closeForm=()=>dom.delete(formTid);
  class ModelForm {
    GetOneSelectedNode() { return nodes.find(n=>selection.length===1 && selection[0]===n.FCell); }
    async OnDeriveModelNode() {
      gestures.push('derive');
      if (studioError) {
        const msg=el('msg'), button=el('dismiss'), root=el('msgbox');
        msg.textContent='Создание производного компонента по данному узлу невозможно';
        msg.closest=()=>root;
        root.contains=e=>e===button||e===msg;
        button.click=()=>{
          gestures.push('dismiss');
          for (const id of ['msgbox','msgbox;cnt;cnt;cmp','msgbox;tlb;ok']) dom.delete(id);
        };
        dom.set('msgbox',root);dom.set('msgbox;cnt;cnt;cmp',msg);dom.set('msgbox;tlb;ok',button);
        return;
      }
      referring=vendorItem;
      const root=el('form');
      const fields={chbAllowExecNode:field(true),chbAllowDerivedNode:field(false),edtGUID:field('{vendor}'),
        btnCancel:{fireEvent:()=>{gestures.push('cancel');referring=null;closeForm();}},
        btnApply:{fireEvent:()=>{
          gestures.push('apply');
          referring.Vendor.Targets=Number(fields.chbAllowExecNode.getValue())+2*Number(fields.chbAllowDerivedNode.getValue());
          closeForm();
        }},
      };
      dom.set(formTid,root);
      components.set(root.id,{itemId:'frmConfigureDerivedVendorForm',el:{dom:root},down:key=>fields[key.slice(1)]});
    }
    async OnUpdateConfiguration() {
      gestures.push('mniUpdateConfiguration');
      const filter=node('filter','local-filter',badUpdate?'Old filter':'Filter v2'), group=node('group','local-group','Group');
      original.data.Component=component(workflow([filter,group],[edge(filter,group)]));
      original.data.VendorModified=false;
      scroll=140;
    }
    async OnResetConfiguration() {
      gestures.push('mniResetConfiguration');
      const restored=node('sort',badReset?'deleted-global':'new-global','Sorting'), kept=node('filter','local-filter','Filter v2');
      const group=node('group','local-group','Group');
      original.data.Component=component(workflow([restored,kept,group],[edge(restored,kept),edge(kept,group)]));
      original.data.VendorModified=false;
    }
    IsDerivedVendorTreeNode(candidate) { return !!candidate.data.vendor; }
  }
  const model=new ModelForm();
  const control=handler=>({handler,scope:model,disabled:false});
  model.Items={btnDeriveModelNode:control(model.OnDeriveModelNode),pnlDerivedVendors:panel,
    pnlDerivedVendorsContainer:panelSection,pnlVendorsAccordeon:accordion};
  model.FDiagram=diagram;
  model.FNodeContextMenu={getComponent:name=>control({mniUpdateConfiguration:model.OnUpdateConfiguration,
    mniResetConfiguration:model.OnResetConfiguration}[name])};
  model.FModelUnit={FindReferringVendor:async data=>data===original.data?referring:null,
    GetReferringVendorItem:async vendor=>vendor===derivedVendor?vendorItem:null};
  // This port editor is a separate surface in the same prepared tab.
  function openPorts() {
    const grid=el('grid');
    dom.set('MF;TF;WizrdMCF;GenericModelComponentWizard;grdModelPorts',grid);
    components.set(grid.id,grid);
    model.FWizardItems={FItems:[{FWizard:{Items:{grdModelPorts:grid},FSocketStore:{getRange:()=>[
      {data:{Name:'Sales',Rank:0,SocketType:0,IsDerived:true}},
      {data:{Name:'Local',Rank:1,SocketType:0,IsDerived:false}},
    ]}}}]};
  }

  const conn={Connected:true,Session:{},FRemoteSession:{},FSession:{},UserName:'worker'};
  const pkg={PackageFileName:null,ReadOnly:false}, tree={ParentNode:pkg};
  const stepSession={connection:conn,nativeSession:conn.Session,remote:conn.FRemoteSession,local:conn.FSession,account:'worker'};
  const receipt={phase:'verified',workflowId:'wf',request:'{"session":"session"}',stepSession,tab,
    packageNode:pkg,boundPackagePath:null,nodeTargetWorkflowNode:tree};
  const state={id:'doc',receipts:new Map([['prepare',receipt]])};
  const controller={Node:{data:{node:tree}},FController:model};
  const context={
    document:{
      querySelectorAll:selector=>selector.startsWith('[data-tid=') ? [dom.get(JSON.parse(selector.slice(10,-1)))].filter(Boolean)
        : [dom.get(formTid),dom.get('msgbox')].filter(Boolean),
      elementFromPoint:x=>x<260?row:canvas,
    },
    location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible'}),innerWidth:1060,innerHeight:740,
    mx:{node:classes},Ext:{getCmp:id=>components.get(id)},SetOf:{in:(bit,mask)=>Boolean((1<<bit)&mask)},
    safeCast:async value=>value,
    bg:{app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:conn},
      Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}},
      IBGModelGenericComponentEngine:{},IBGDerivedModelComponentVendor:{},TBGDerivedModelComponentTarget:{ctExecNode:0,ctDerivedNode:1},
      select:(value,fn)=>value && fn(value),selectAll:(value,fn)=>Array.from({length:value.Count},(_,i)=>fn(value.Items(i))),
      selectAsync:async (value,fn)=>{fn(value);return callback=>callback(value);}},
    __loginomDockPreparationV1:state,
  };
  state.document=context.document;
  const vm=runInNewContext('globalThis',context);
  let dragging=false, dropped=false;
  const page={
    evaluate:async (fn,data)=>structuredClone(await vm.eval('('+fn.toString()+')')(structuredClone(data))),
    waitForTimeout:async ()=>{},
    keyboard:{down:async key=>keyState.add(key),up:async key=>keyState.delete(key)},
    mouse:{down:async()=>{dragging=true;dropped=false;},up:async()=>{dragging=false;},move:async x=>{
      if (!dragging || dropped || x<260) return;
      dropped=true;
      const mode=keyState.has('Control')?'derived':keyState.has('Shift')?'loop':'execute';
      gestures.push('drag:'+mode);
      const Type={derived:GenericInheritedNode,execute:ExecuteNode,loop:LoopNode}[mode];
      nodes.push(new Type('new-node',{Vendor:derivedVendor}));
      scroll=120;
      vendorSelection=[items[0]];
    }},
  };
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'prepare',
    state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,package_ref:{read_only:false,path:null},loginom_account:'worker',
      target:{loginom_build:'7.4.2'}}}};
  const observe={action_key:'workspace.observe',action_revision:'1',operation_id:'read-ui',phase:'observed',status:'SUCCEEDED',
    effect_possible:false,error:null,trace:[],output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:workflowRef,ui:{elements:[]}}};
  const execute=async code=>code.includes('function workspaceUiCapability(')?observe:runInNewContext(code)(page);
  return {metadata,gestures,page,openPorts,execute,get view(){return [canvas.scrollTop,canvas.scrollLeft,offset.y,accordion.collapsed,
    panelSection.collapsed,folderCollapsed,vendorSelection[0]?.data.vendorGuid];},allowRestore:()=>{restoreFails=false;},
    get mask(){return derivedVendor.Targets;},get scenario(){return original.data.Component.Engine.Model.WorkFlow;},
    runtime:createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
      studioWorkspace:{metadata,loginomUrl:origin+'/app/'},execute})};
}

test('SCN-36 commits both ConfigureDerivedVendorForm flags and verifies the native vendor',async()=>{
  const f=fixture();
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output,{kind:'create',node_id:'base',vendor_id:'vendor',allow_execute:false,allow_derived:true,
    document_id:'doc',workflow_id:'wf',applied:true,package_saved:false});
  assert.equal(f.mask,2);
  assert.deepEqual(f.gestures,['select','derive','apply']);
});

for (const sourceClass of ['LoopNode','ExecuteNode','ReferenceNode']) {
  test('SCN-36 refuses '+sourceClass+' before any gesture',async()=>{
    const f=fixture({sourceClass});
    const result=await f.runtime.runStudioOp(op,request(create));
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_SOURCE_UNSUPPORTED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    assert.deepEqual(f.gestures,[]);
  });
}

test('SCN-36 closes the known Studio error without retaining a pending operation',async()=>{
  const f=fixture({studioError:true});
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_SOURCE_UNSUPPORTED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(f.gestures,['select','derive','dismiss']);
});

test('recovery cancels the original unsubmitted form and verifies its native rollback',async()=>{
  const f=fixture();
  const evaluate=f.page.evaluate;
  f.page.evaluate=(fn,args)=>{
    if (['apply','cleanup'].includes(args?.name)) throw Error('browser reply interrupted');
    return evaluate(fn,args);
  };
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(f.gestures,['select','derive']);
  await f.runtime.inspect({operationId:'lifecycle'});
  const observed=await f.runtime.observe({scope:'all'});
  const proof=await f.runtime.recover('lifecycle',{strategy:'accept_observed_state',recoveryOperationId:'recovery',
    observationId:observed.output.observation_id});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.equal(proof.effect_possible,false);
  assert.equal(proof.cleanup_complete,true);
  assert.deepEqual(f.gestures,['select','derive','cancel']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const mode of ['execute','loop','derived']) {
  test('SCN-37 drags '+mode+' from the derived palette, verifies its FGuid and restores the view',async()=>{
    const f=fixture();
    const before=f.view;
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode,vendor_id:'vendor'}));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.node_id,'new-node');
    assert.equal(result.output.mode,mode);
    assert.equal(result.output.package_saved,false);
    assert.deepEqual(f.gestures,['drag:'+mode]);
    assert.deepEqual(f.view,before);
  });
}

test('SCN-37 admits the 200th node and refuses the 201st before touching the view',async()=>{
  const instantiate={kind:'instantiate',mode:'derived',vendor_id:'vendor'};
  const f=fixture({numberOfNodes:199});
  const result=await f.runtime.runStudioOp(op,request(instantiate));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const before=f.view;
  const refused=await f.runtime.runStudioOp(op,request(instantiate,'one-more'));
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'DERIVED_NODE_LIMIT');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(f.view,before);
  assert.deepEqual(f.gestures,['drag:derived']);
});

test('SCN-37 protects the uniquely identified native IsDerived socket',async()=>{
  const f=fixture();
  f.openPorts();
  const run=name=>f.runtime.runStudioOp(op,request({kind:'delete_socket',direction:'input',name},name));
  const inherited=await run('Sales');
  assert.equal(inherited.status,'NOT_APPLIED',JSON.stringify(inherited));
  assert.equal(inherited.error.code,'DERIVED_SOCKET_PROTECTED');
  assert.equal(inherited.effect_possible,false);
  assert.equal(inherited.cleanup_complete,true);
  assert.equal((await run('Local')).error.code,'DERIVED_SOCKET_NOT_PROVEN');
  assert.deepEqual(f.gestures,[]);
});

const update={kind:'update',node_id:'base',locally_deleted_node_ids:['sort']};
const reset={kind:'reset',node_id:'base',removed_nodes:[{node_id:'sort',previous_global_node_id:'deleted-global'}]};

test('SCN-38 and SCN-39 preserve the deletion on Update and restore its FGuid with a new GlobalNodeID on Reset',async()=>{
  const f=fixture({linked:true});
  const initial=f.view;
  const updated=await f.runtime.runStudioOp(op,request(update,'update'));
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.equal(updated.output.node_id,'base');
  assert.equal(f.scenario.Nodes.Count,2);
  assert.equal(f.scenario.Nodes.Items(0).DisplayName,'Filter v2');
  assert.equal(f.scenario.Nodes.Items(0).GlobalNodeID,'local-filter');
  const restored=await f.runtime.runStudioOp(op,request(reset,'reset'));
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.equal(restored.output.node_id,'base');
  assert.deepEqual(restored.output.restored_nodes,[{node_id:'sort',global_node_id:'new-global'}]);
  assert.equal(f.scenario.Links.Count,2);
  assert.deepEqual(f.gestures,['select','mniUpdateConfiguration','select','mniResetConfiguration']);
  assert.deepEqual(f.view,initial);
});

for (const [option,change] of [['badUpdate',update],['badReset',reset]]) {
  test('the native completion alone cannot prove '+change.kind,async()=>{
    const f=fixture({linked:true,[option]:true});
    f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
    const result=await f.runtime.runStudioOp(op,request(change));
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(f.runtime.hasUnsettledWork(),true);
    assert.equal(f.gestures.length,2);
  });
}

test('the MCP route inspects, observes and recovers after view restoration fails, then closes the transport without saving',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'studio-derived-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const f=fixture({linked:true,ignoreRestore:true});
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const value=await f.execute(params.arguments.code);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'derived-component-test',version:'1'});
  const metadata={...f.metadata,client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    targetIdentity:{loginom_build:'7.4.2'}};
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:origin+'/app/',stateDir:directory,actionManifestUri:release.actionManifestUri,
      actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call=async(name,args)=>{
      const result=await client.callTool({name,arguments:args});
      assert.equal(result.isError,undefined,JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const pending=await call(op.tool.name,request(update));
    assert.equal(pending.status,'AMBIGUOUS',JSON.stringify(pending));
    assert.equal(pending.cleanup_complete,false);
    assert.equal(f.view[0],140);
    assert.equal(bridge.hasUnsettledWork(),true);
    const inspected=await call('dock_operation_inspect',{operation_id:'lifecycle'});
    assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
    f.allowRestore();
    const observed=await call('dock_workspace_observe',{scope:'all'});
    const proof=await call('dock_operation_recover',{operation_id:'lifecycle',strategy:'accept_observed_state',
      recovery_operation_id:'recovery',observation_id:observed.output.observation_id});
    assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
    assert.equal(proof.cleanup_complete,true);
    assert.equal(proof.output.package_saved,false);
    assert.equal(f.view[0],27);
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.deepEqual(f.gestures,['select','mniUpdateConfiguration']);
    const closed=await bridge.close();
    assert.equal(closed.browser_transport_closed,true);
    assert.equal(closed.clipboard_leases_retained,0);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});
