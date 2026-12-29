import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {makePackageCleanupCode} from '../lib/package-cleanup.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {installLogoutMenu} from './support/logout-menu.mjs';

const prefix='MF;TF';
const diagramTid=prefix+';ModelForm;cmpDiagram';
const windowTid=prefix+';ModelForm;PreviewWindow';
const tabTid=prefix+';tab';
const nodeTid=prefix+';Graph;Filter';
const packagePath='/analyst/preview.lgp';
const ref={prefix,tab_tid:tabTid,workflow_id:'workflow',navigation_path:[]};
const args={operation_id:'preview',document_id:'document',workflow_id:'workflow',node_id:'node',port_kind:'table',port_index:1};

function fixture({kind='table',values=[17],dataType=typeof values[0]==='string'?5:4,treeValues=[42],allowClose=true,startForm=false,
  hoverTarget,cold=false,selectionOverlay=false,untaggedPort=false,portIndex=1,treeArray=false,directDock=false}={}) {
  const effects=[];
  const elements=[];
  const components=new Map();
  const element=(tid,parent=null,shown=()=>true,onClick)=>{
    let dataTid=tid;
    const el={id:tid,checkVisibility:shown,getAttribute:()=>dataTid,removeAttribute:()=>{dataTid=null;},
      getBoundingClientRect:()=>({x:1,y:1,width:10,height:10}),contains:e=>e===el||!!e&&el.contains(e.parent),
      matches:()=>false,closest:()=>null,classList:{contains:c=>c==='x-tab-active'&&tid===tabTid},
      parent,click:onClick,querySelectorAll:selector=>query(selector).filter(e=>e!==el&&el.contains(e))};
    elements.push(el);
    return el;
  };
  const query=selector=>{
    const [,operator,json]=/^\[data-tid([\^$]?)=(.+)\]$/.exec(selector)??[];
    if(!json)return [];
    const key=JSON.parse(json);
    return elements.filter(e=>{
      const tid=e.getAttribute('data-tid');
      return operator==='^'?tid?.startsWith(key):operator==='$'?tid?.endsWith(key):tid===key;
    });
  };
  let stage='graph',hit,docked=false;
  const preview=()=>['preview','form','pinned'].includes(stage);
  const tab=element(tabTid),root=element(diagramTid),body=element(nodeTid,root);
  const suffix={table:'Data',variables:'Var',tree:'DataTree'}[kind];
  const svg=element(null,root);
  const portEl=element(nodeTid+';Output_'+suffix+'-'+portIndex,svg),otherEl=element(nodeTid+';Output_'+suffix+'-'+(1-portIndex),svg);
  const highlight=element(null,svg);
  for(const shape of [portEl,otherEl,highlight])shape.ownerSVGElement=svg;
  const menu=element('mn',null,()=>stage==='menu');
  element('mn;mniShowDataPreview',menu,()=>stage==='menu',()=>{
    manager.FPreviewForm=form;
    stage=startForm?'form':'preview';
    if(directDock){docked=true;view.parent=panel;}
    effects.push('preview');
  });
  const panel=element(prefix+';ModelForm;pnlDown',null,()=>preview()&&docked);
  components.set(panel.id,{el:{dom:panel},get collapsed(){return docked&&preview()?false:'bottom';}});
  const window=element(windowTid,null,()=>preview()&&(directDock||!docked));
  components.set(window.id,{el:{dom:window},get hidden(){return !preview()||docked;}});
  if(directDock)window.classList.contains=c=>c==='x-hidden-offsets';
  element(windowTid+';p.h;close',window,()=>preview()&&!docked,()=>{if(allowClose)stage='graph';effects.push('close');});

  const node={FGuid:'node',data:{Status:4},FRunning:false,FStatus:0,FIconCls:'bg-vendor-icon-filter',FCell:{el:body}};
  const output=(el,index)=>({FGuid:'port'+index,FType:1,FSubType:{table:1,variables:3,tree:5}[kind],FPortIndex:index,parent:node,
    FCell:{el,parent:node.FCell},data:{Socket:{Status:3}}});
  const other=output(otherEl,1-portIndex),port=output(portEl,portIndex);
  node.FPorts=[{FCollection:[other,port]}];
  const nativeTids=new Map([other,port].map(p=>[p.FCell,p.FCell.el.getAttribute('data-tid')]));
  if(untaggedPort)portEl.removeAttribute('data-tid');
  const graph={container:root,getCellAt:()=>hit===otherEl?other.FCell:port.FCell,
    view:{getState:cell=>({shape:{node:cell.el}})}};

  const view=element(windowTid+';PreviewForm',window,preview);
  const dataset=element(view.id+';DataSetForm',view,()=>preview()&&kind==='table');
  const grid=element(dataset.id+';grdDataTable',dataset,()=>stage==='preview'&&kind==='table');
  const firstCell=element(dataset.id+';normalHeaderCt;Id_0',grid,()=>stage==='preview'&&values.length>0);
  element(dataset.id+';btnForm',dataset,()=>stage==='preview'&&kind==='table',()=>{stage='form';effects.push('form');});
  const formGrid=element(dataset.id+';grdDataForm',dataset,()=>stage==='form');
  element(view.id+';btnDown',view,preview,()=>{stage='pinned';docked=true;view.parent=panel;effects.push('pin');});
  element(view.id+';p.h;btnClose',view,()=>preview()&&docked,()=>{
    if(allowClose)stage='graph';
    effects.push('close panel');
  });
  const schema=[{isModel:true,data:{Name:'Id',DisplayName:'ID',DataType:dataType}}];
  const source={AsVariant:async row=>values[row]};
  const data={FView:{el:{dom:dataset}},FModelNode:node.data,FColumnInfosStore:{isLoading:()=>false,getCount:()=>1,getData:()=>({items:schema})},
    FDataSource:source,FDataTable:{FDataSource:source,FTotalRowCount:values.length}};
  components.set(dataset.id,{el:{dom:dataset},Controller:data});
  components.set(grid.id,{el:{dom:grid},getStore:()=>({isLoading:()=>false})});
  const variables=element(view.id+';VariablesForm',view,()=>preview()&&kind==='variables');
  const varGrid=element(variables.id+';grdValuePreview',variables,()=>preview()&&kind==='variables');
  const items=[{isModel:true,data:{ID:1,Index:0,Name:'Total',DisplayName:'Total',DataType:4,ValueVariant:0}},
    {isModel:true,data:{ID:2,Index:1,Name:'Missing',DisplayName:'Missing',DataType:5,ValueVariant:null}}];
  const varStore={isLoading:()=>false,complete:true,loadCount:1,getCount:()=>2,getTotalCount:()=>2,getData:()=>({items})};
  const varForm={FModelNode:node.data,FVariablesStore:varStore};
  components.set(variables.id,{el:{dom:variables},Controller:varForm});
  components.set(varGrid.id,{el:{dom:varGrid},getStore:()=>varStore});
  const treeGrid=element(view.id+';DataTreeForm;trpTreePreview',view,()=>preview()&&kind==='tree');
  components.set(treeGrid.id,{el:{dom:treeGrid},getStore:()=>({isLoading:()=>false})});
  const rpcSession={};
  const proxy=(name,methods={})=>({...methods,$S:rpcSession,dispose:async()=>resources.push(name)});
  const resources=[];
  const leaves=(treeArray?[]:treeValues).map((value,index)=>proxy('leaf',{
    get_Name:async()=>index===0?'count':'field'+index,get_DisplayName:async()=>index===0?'Count':'Field '+index,
    get_IsContainer:async()=>false,get_IsArray:async()=>false,get_DataType:async()=>typeof value==='string'?5:4,
  }));
  const children=proxy('children',{get_Count:async()=>leaves.length,getItem:async index=>leaves[index]});
  const treeRoot=proxy('root',{get_Name:async()=>'Root',get_DisplayName:async()=>'Root',get_IsContainer:async()=>!treeArray,
    get_IsArray:async()=>treeArray,get_SubNodes:async()=>children,get_DataType:async()=>5});
  const reader=proxy('reader',{GetRowCount:async()=>treeArray?treeValues.length:1,
    AsVariant:async(index,row)=>treeValues[treeArray?row:index-1]});
  const sourceTree=proxy('tree',{$:{ $I:101 },get_RootNodeDef:async()=>treeRoot,GetReader:async()=>reader});
  port.data.$S=rpcSession;
  port.data.get_Output=async()=>proxy('output',{QueryInterface:async()=>sourceTree});
  const form={FCurrentPreviewNode:node,FCurrentPreviewPort:port,FFormCache:{data,varForm},FView:{el:{dom:view}}};
  const manager={get FPreviewVisible(){return preview();},FPreviewWindow:{FView:{el:{dom:window}}},FPreviewForm:cold?null:form};
  const model=Object.assign(new (class ModelForm {})(),{FDiagram:{FmxGraph:graph,FNodes:{FCollection:[node]},TestIdentifier:{GetId:cell=>nativeTids.get(cell)}},
    FPreviewManager:cold?null:manager,FPortContextMenu:{el:{dom:menu}},FCurrentPortMenu:port});
  components.set(menu.id,model.FPortContextMenu);
  let packageOpen=true,loggedOut=false;
  const packageNode={PackageFileName:packagePath,ReadOnly:false,Package:{},HasRunningNodes:()=>false};
  const workflow={ParentNode:packageNode},session={IsPackageModified:async()=>false};
  const connection={Connected:true,UserName:'analyst',Session:session};
  const receipt={phase:'verified',workflowId:ref.workflow_id,tab,packageNode,stepWorkflowNode:workflow,
    request:JSON.stringify({session:'session'}),stepSession:{account:'analyst',connection,nativeSession:session}};
  const card={Controller:{Node:{data:{node:workflow}},FController:model}};
  const main={Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:connection,HasRunningNodes:()=>false,
    PackageNodes:{get Count(){return Number(packageOpen);},Items:()=>packageNode},
    ClosePackage:async (target,suppressEvents,processAfterCall)=>{
      assert.equal(target,packageNode);
      assert.equal(target.ReadOnly,false);
      assert.deepEqual([suppressEvents,processAfterCall],[false,true]);
      effects.push('close package');
      packageOpen=false;
      stage='graph';
      return true;
    }}};
  const document={querySelectorAll:query,contains:el=>el===tab&&packageOpen,
    get activeElement(){return stage==='form'?formGrid:null;},elementFromPoint:()=>stage==='preview'?firstCell:hit};
  const location={origin:'https://example.test',pathname:'/'};
  const context=vm.createContext({document,location,Ext:{getCmp:id=>components.get(id)},innerWidth:100,innerHeight:100,TextEncoder,
    getComputedStyle:el=>({visibility:el.checkVisibility()?'visible':'hidden'}),
    bg:{app:{Version:'7.4.2',ModelForm:model.constructor,Application:{FInstance:{FMainForm:main}}},
      IBGDataTree:{__riid:101},select:value=>value,selectAsync:async value=>callback=>{callback(value);}}});
  const BrowserMap=vm.runInContext('Map',context);
  context.__loginomDockPreparationV1={document,id:'document',receipts:new BrowserMap([['prep',receipt]])};
  let elapsed=0;
  const evaluate=(fn,input)=>vm.runInContext('('+fn.toString()+')',context)(input);
  const page={evaluate:(fn,input)=>evaluate(fn,input?.binding?{...input,binding:input.binding.value}:input),
    evaluateHandle:async fn=>({value:evaluate(fn),dispose:async()=>{}}),
    mouse:{move:async()=>{
      if(cold)model.FPreviewManager=manager;
      effects.push('hover');
      if(hoverTarget){
        portEl.removeAttribute('data-tid');
        if(hoverTarget==='highlight')hit=highlight;
        if(hoverTarget==='other-port')hit=otherEl;
      }
    },click:async(_x,_y,{button}={})=>{
      if(button==='right'){stage='menu';effects.push('contextmenu');}
      else{assert.equal(stage,'preview');effects.push('select first row');}
    }},keyboard:{press:async key=>{
      assert.equal(stage,'form');
      if(key==='Alt+1')stage='preview';
      else assert.equal(key,'Alt+ArrowUp');
      effects.push(key);
    }},waitForTimeout:async()=>{elapsed+=10000;},
    async waitForFunction(fn,input){
      for(let attempt=0;attempt<5;attempt++)if(await this.evaluate(fn,input))return;
      assert.fail('Expected package close readback');
    },
    locator(selector){
      return {locator:()=>({waitFor:async()=>assert.equal(loggedOut,true)}),
        waitFor:async({state})=>{assert.equal(state,'detached');assert.equal(document.contains(tab),false);},
        isVisible:async()=>!loggedOut,
        click:async()=>assert.match(selector,/btnAvatar/)};
    }};
  installLogoutMenu(page,document,()=>connection.UserName,()=>{
    effects.push('logout');
    loggedOut=true;
  });
  vm.runInContext('Date',context).now=()=>Date.now()+elapsed;
  hit=selectionOverlay?highlight:portEl;
  const workspace={loginomUrl:'https://example.test/',metadata:{workspaceReady:true,sessionId:'session',workflowRef:ref,
    workspacePreparation:{operation_id:'prep',state:{status:'READY',document_id:'document',workflow_ref:ref,
      loginom_account:'analyst',target:{loginom_build:'7.4.2'}}}}};
  const redrawPort=()=>{
    const shape=element(null,svg);
    shape.ownerSVGElement=svg;
    port.FCell.el=shape;
    hit=shape;
  };
  return {effects,resources,node,port,workspace,page,nativeTids,redrawPort,graph};
}

async function run(f,request=args) {
  const op=findStudioOp('dock_scenario_preview');
  assert.ok(op,'registered scenario preview');
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:f.workspace,execute:async code=>vm.runInNewContext(`(${code})(page)`,{page:f.page,console:undefined})});
  const outcome=await runtime.runStudioOp(op,request);
  assert.equal(runtime.hasUnsettledWork(),outcome.status==='AMBIGUOUS');
  if(outcome.status==='SUCCEEDED')runtime.assertPreparationAllowed();
  return outcome;
}

test('reads the second active table output of a manually executed node and closes the temporary preview',async()=>{
  const f=fixture();
  const result=await run(f);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.port_index,1);
  assert.equal(result.output.ports[0].sample[0][0].value,'17');
  assert.equal(result.output.completeness,'complete');
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('reads an active port under the mxGraph selection overlay before hover',async()=>{
  const f=fixture({selectionOverlay:true});
  const result=await run(f);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.ports[0].sample[0][0].value,'17');
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('reads the first row after a grid preview leaves the same port untagged without a native test ID',async()=>{
  const f=fixture({hoverTarget:'highlight',values:[17,18]});
  f.nativeTids.delete(f.port.FCell);
  const grid=await run(f);
  assert.equal(grid.status,'SUCCEEDED',JSON.stringify(grid.error));
  assert.equal(f.port.FCell.el.getAttribute('data-tid'),null);
  const result=await run(f,{...args,operation_id:'preview-first-row',view:'first_row'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.ports[0].port_guid,grid.output.ports[0].port_guid);
  assert.deepEqual(result.output.ports[0].sample.map(([cell])=>cell.value),['17']);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.execution_started,false);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close','hover','contextmenu','preview','select first row','form','close']);
});

test('reads the first row after a grid preview when only the node body loses data-tid',async()=>{
  const f=fixture({portIndex:0,values:[17,18]});
  const request={...args,port_index:0};
  const grid=await run(f,{...request,view:'grid'});
  assert.equal(grid.status,'SUCCEEDED',JSON.stringify(grid.error));

  f.node.FCell.el.removeAttribute('data-tid');
  f.nativeTids.clear();
  assert.equal(f.port.FCell.el.getAttribute('data-tid'),nodeTid+';Output_Data-0');
  const result=await run(f,{...request,operation_id:'preview-first-row',view:'first_row'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.ports[0].port_guid,grid.output.ports[0].port_guid);
  assert.deepEqual(result.output.ports[0].sample.map(([cell])=>cell.value),['17']);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.execution_started,false);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close','hover','contextmenu','preview','select first row','form','close']);
});

test('reads the first row when the live SVG and the tagged SVG differ after closing the grid',async()=>{
  const f=fixture({portIndex:0,values:[17,18]});
  const request={...args,port_index:0};
  const grid=await run(f,request);
  assert.equal(grid.status,'SUCCEEDED',JSON.stringify(grid.error));

  f.nativeTids.delete(f.port.FCell);
  f.redrawPort();
  const form=await run(f,{...request,operation_id:'preview-first-row',view:'first_row'});
  assert.equal(form.status,'SUCCEEDED',JSON.stringify(form.error));
  assert.equal(form.output.ports[0].port_guid,grid.output.ports[0].port_guid);
  assert.deepEqual(form.output.ports[0].sample.map(([cell])=>cell.value),['17']);
  assert.equal(form.output.execution_started,false);
  assert.equal(form.cleanup_complete,true);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close','hover','contextmenu','preview','select first row','form','close']);
});

test('waits for the same output to render when only its hidden old SVG remains after closing the grid',async()=>{
  const f=fixture({portIndex:0,values:[17,18]});
  const request={...args,port_index:0};
  const grid=await run(f,request);
  assert.equal(grid.status,'SUCCEEDED',JSON.stringify(grid.error));

  f.port.FCell.el.checkVisibility=()=>false;
  f.port.FCell.el=undefined;
  let waits=0;
  f.page.waitForTimeout=async()=>{
    assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
    waits++;
    if(waits===1){
      f.redrawPort();
      f.port.FCell.el.getBoundingClientRect=()=>({x:1,y:1,width:0,height:0});
    }else{
      f.port.FCell.el.getBoundingClientRect=()=>({x:1,y:1,width:10,height:10});
    }
  };
  const form=await run(f,{...request,operation_id:'preview-first-row',view:'first_row'});
  assert.equal(form.status,'SUCCEEDED',JSON.stringify(form.error));
  assert.equal(waits,2);
  assert.equal(form.output.ports[0].port_guid,grid.output.ports[0].port_guid);
  assert.deepEqual(form.output.ports[0].sample.map(([cell])=>cell.value),['17']);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close','hover','contextmenu','preview','select first row','form','close']);
});

test('refuses a replacement native cell while waiting for the output to render',async()=>{
  const f=fixture();
  f.port.FCell.el.checkVisibility=()=>false;
  f.page.waitForTimeout=async()=>{
    assert.deepEqual(f.effects,[]);
    f.port.FCell={...f.port.FCell};
    f.redrawPort();
  };
  const form=await run(f,{...args,view:'first_row'});
  assert.equal(form.status,'NOT_APPLIED');
  assert.match(form.error.message,/\[ready\/port_identity_mismatch\]$/);
  assert.deepEqual(f.effects,[]);
});

test('refuses an old tag over a different untagged output before hover',async()=>{
  const f=fixture();
  const [other]=f.node.FPorts[0].FCollection;
  const stale=f.port.FCell.el;
  f.redrawPort();
  other.FCell.el.removeAttribute('data-tid');
  f.nativeTids.clear();
  delete f.port.FPortIndex;
  delete other.FPortIndex;
  stale.getBoundingClientRect=other.FCell.el.getBoundingClientRect=()=>({x:31,y:1,width:10,height:10});
  f.graph.getCellAt=x=>x>20?other.FCell:f.port.FCell;
  const form=await run(f,{...args,view:'first_row'});
  assert.equal(form.status,'NOT_APPLIED');
  assert.match(form.error.message,/\[ready\/port_tid_missing\]$/);
  assert.deepEqual(f.effects,[]);
});

test('reads an active output when both the node and the port lost data-tid',async t=>{
  for(const kind of ['table','variables','tree'])await t.test(kind,async()=>{
    const f=fixture({kind,untaggedPort:true,selectionOverlay:true});
    f.node.FCell.el.removeAttribute('data-tid');
    const [other]=f.node.FPorts[0].FCollection;
    if(kind==='variables'){
      delete other.FPortIndex;
      delete f.port.FPortIndex;
    }
    if(kind==='tree'){
      other.FSubType=10;
      other.FPortIndex=f.port.FPortIndex;
      other.FCell.el.removeAttribute('data-tid');
    }
    const result=await run(f,{...args,port_kind:kind});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.ports[0].port_guid,'port1');
    assert.equal(result.output.ports[0].port_kind,kind);
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.execution_started,false);
    assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
  });
});

test('reads the requested active output when its drawing lost data-tid before hover',async t=>{
  for(const [label,request,steps] of [
    ['table grid',{port_index:0},[]],
    ['first row',{view:'first_row',port_index:0},['select first row','form']],
    ['second Filter output',{port_index:1},[]],
    ['variables',{port_kind:'variables',port_index:0},[]],
    ['tree',{port_kind:'tree',port_index:0},[]],
  ])await t.test(label,async()=>{
    const f=fixture({kind:request.port_kind,portIndex:request.port_index,untaggedPort:true,selectionOverlay:true});
    const result=await run(f,{...args,...request});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    const [port]=result.output.ports;
    assert.equal(port.port_guid,'port'+request.port_index);
    assert.equal(port.port_kind,request.port_kind??'table');
    assert.equal(port.sample_complete,true);
    if(port.port_kind==='table')assert.equal(port.sample[0][0].value,'17');
    if(port.port_kind==='variables')assert.equal(port.variable_count,2);
    if(port.port_kind==='tree')assert.equal(port.tree.node_count,2);
    assert.deepEqual(f.effects,['hover','contextmenu','preview',...steps,'close']);
  });
});

test('reads the first Quick Preview of a fresh session with AsVariant-only table data',async t=>{
  for(const view of ['grid','first_row'])await t.test(view,async()=>{
    const f=fixture({cold:true,values:[0,null,undefined,17]});
    const result=await run(f,{...args,view});
    assert.deepEqual(f.effects.slice(0,3),['hover','contextmenu','preview']);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.output.completeness,'complete');
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.execution_started,false);
    const [port]=result.output.ports;
    assert.equal(port.row_count,4);
    assert.deepEqual(port.sample.map(([cell])=>[cell.type,cell.value,cell.is_null]),view==='grid'
      ?[['integer','0',false],['integer',null,true],['integer',null,true],['integer','17',false]]
      :[['integer','0',false]]);
    assert.deepEqual(f.effects,view==='grid'
      ?['hover','contextmenu','preview','close']
      :['hover','contextmenu','preview','select first row','form','close']);
  });
});

test('reads an active output after hover removes its SVG data-tid',async t=>{
  for(const [label,request,steps] of [
    ['table grid',{},['close']],
    ['first row',{view:'first_row'},['select first row','form','close']],
    ['variables',{port_kind:'variables'},['close']],
    ['tree',{port_kind:'tree'},['close']],
    ['pin',{pin:true},['pin']],
  ])await t.test(label,async()=>{
    const f=fixture({kind:request.port_kind,hoverTarget:label==='table grid'?'port':'highlight'});
    const result=await run(f,{...args,...request});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.ports[0].port_guid,'port1');
    assert.equal(result.output.pinned,request.pin??false);
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.execution_started,false);
    assert.deepEqual(f.effects,['hover','contextmenu','preview',...steps]);
  });
});

test('refuses the context click when hover moves the hit to another graph port',async()=>{
  const f=fixture({hoverTarget:'other-port'});
  const result=await run(f);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
  assert.match(result.error.message,/\[port\/graph_cell_mismatch\]$/);
  assert.deepEqual(f.effects,['hover']);
});

test('refuses a replacement native cell after hover even when it keeps the same port GUID',async()=>{
  const f=fixture();
  const hover=f.page.mouse.move;
  f.page.mouse.move=async(...point)=>{
    await hover(...point);
    f.port.FCell={...f.port.FCell};
  };
  const result=await run(f);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
  assert.match(result.error.message,/\[port\/port_identity_mismatch\]$/);
  assert.deepEqual(f.effects,['hover']);
});

test('refuses ambiguous native IDs for a lost SVG tag before any gesture',async()=>{
  const f=fixture({untaggedPort:true});
  const other=f.node.FPorts[0].FCollection[0];
  other.FCell.el.removeAttribute('data-tid');
  f.nativeTids.set(other.FCell,f.nativeTids.get(f.port.FCell));
  const result=await run(f);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
  assert.match(result.error.message,/\[ready\/port_tid_ambiguous\]$/);
  assert.deepEqual(f.effects,[]);
});

test('refuses conflicting or missing native output indexes before any gesture',async t=>{
  for(const [label,indexes,port_index,reason] of [
    ['conflicting indexes',[1,1],1,'port_tid_ambiguous'],
    ['missing explicit index',[0,2],1,'port_tid_missing'],
    ['ordinal out of range',[undefined,undefined],2,'port_tid_missing'],
  ])await t.test(label,async()=>{
    const f=fixture({untaggedPort:true});
    const [other]=f.node.FPorts[0].FCollection;
    other.FCell.el.removeAttribute('data-tid');
    [other.FPortIndex,f.port.FPortIndex]=indexes;
    f.nativeTids.clear();
    const result=await run(f,{...args,port_index});
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
    assert.ok(result.error.message.endsWith('[ready/'+reason+']'));
    assert.deepEqual(f.effects,[]);
  });
});

test('reports the current stage without exposing an upstream exception',async()=>{
  const f=fixture();
  f.page.evaluate=async()=>{throw Error('SCENARIO_PORT_INACTIVE private upstream data');};
  const result=await run(f);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
  assert.match(result.error.message,/\[ready\/unexpected_error\]$/);
  assert.doesNotMatch(result.error.message,/private upstream data/);
  assert.deepEqual(f.effects,[]);
});

test('first-row form returns just the selected record, and an empty table returns no record',async()=>{
  for(const values of [[17,18],[]]){
    const f=fixture({values});
    const result=await run(f,{...args,view:'first_row'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.ports[0].row_count,values.length);
    assert.deepEqual(result.output.ports[0].sample.map(row=>row[0].value),values.length?['17']:[]);
    assert.equal(result.output.completeness,'complete');
    assert.deepEqual(f.effects,values.length?['hover','contextmenu','preview','select first row','form','close']:['hover','contextmenu','preview','close']);
  }
});

test('table grid and first-row form read displayable Variant values',async t=>{
  for(const view of ['grid','first_row'])await t.test(view,async()=>{
    const f=fixture({values:[10,false,'',null],dataType:6});
    const result=await run(f,{...args,view});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.output.completeness,'complete');
    const [port]=result.output.ports;
    assert.equal(port.schema[0].type,'variant');
    const displayed=['10','false',''].map(display_text=>({
      type:'variant',is_null:false,display_text,representation:'formatted_display',precision:'unverified',
    }));
    assert.deepEqual(port.sample.map(([cell])=>cell),view==='grid'
      ?[...displayed,{type:'variant',is_null:true,value:null,precision:'exact_null'}]
      :displayed.slice(0,1));
    assert.deepEqual(f.effects,view==='grid'
      ?['hover','contextmenu','preview','close']
      :['hover','contextmenu','preview','select first row','form','close']);
  });
});

test('table grid and first-row form flag potentially truncated AsVariant text',async t=>{
  const original='x'.repeat(10_001);
  for(const view of ['grid','first_row'])await t.test(view,async viewTest=>{
    for(const ellipsis of ['...','…'])await viewTest.test(ellipsis,async()=>{
      const cached=original.slice(0,5000-ellipsis.length)+ellipsis;
      const result=await run(fixture({values:[cached]}),{...args,view});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      const [port]=result.output.ports;
      const [[cell]]=port.sample;
      assert.equal(result.output.completeness,'truncated');
      assert.equal(port.sample_complete,false);
      assert.equal(cell.truncated,true);
      assert.notEqual(cell.precision,'source_text');
      assert.equal(cell.display_text,cached);
    });
    for(const [raw,value,precision] of [['short...','short...','source_text'],[0,'0','exact_integer'],[null,null,'exact_null']]){
      const result=await run(fixture({values:[raw]}),{...args,view});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      const [port]=result.output.ports;
      const [[cell]]=port.sample;
      assert.equal(result.output.completeness,'complete');
      assert.equal(port.sample_complete,true);
      assert.equal(cell.truncated,undefined);
      assert.equal(cell.precision,precision);
      assert.equal(cell.value,value);
    }
  });
});

test('explicit pin leaves the same preview docked and never dispatches close',async()=>{
  const f=fixture({selectionOverlay:true,untaggedPort:true});
  const result=await run(f,{...args,pin:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.pinned,true);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.execution_started,false);
  const next=await run(f,{...args,operation_id:'next-preview'});
  assert.equal(next.status,'NOT_APPLIED');
  assert.equal(next.error.code,'SCENARIO_PREVIEW_UNAVAILABLE');
  assert.match(next.error.message,/\[ready\/preview_already_open\]$/);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','pin']);
});

test('reads a preview mounted directly in the bottom panel and honors pin',async t=>{
  for(const pin of [false,true])await t.test('pin='+pin,async()=>{
    const f=fixture({directDock:true});
    const result=await run(f,{...args,pin});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.pinned,pin);
    assert.equal(result.output.ports[0].sample[0][0].value,'17');
    assert.deepEqual(f.effects,['hover','contextmenu','preview',...(pin?[]:['close panel'])]);
  });
});

test('CLI cleanup closes a writable package without Save after a pinned or temporary preview',async t=>{
  for(const pin of [true,false])await t.test('pin='+pin,async()=>{
    const f=fixture({selectionOverlay:true,untaggedPort:true});
    const result=await run(f,{...args,pin});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.execution_started,false);
    const code=makePackageCleanupCode({sessionId:'session',documentId:'document',account:'analyst',packagePath,
      loginomUrl:f.workspace.loginomUrl,loginomBuild:'7.4.2',tabTid,cliDiscard:'no_mutations'});
    const cleanup=await vm.runInThisContext(code)(f.page);
    assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
    assert.equal(cleanup.package_closed,true);
    assert.equal(cleanup.packages_after,0);
    assert.equal(cleanup.unsaved_changes_discarded,false);
    assert.deepEqual(f.effects,['hover','contextmenu','preview',pin?'pin':'close','close package','logout']);
  });
});

test('variable preview preserves typed zero and explicit NULL',async()=>{
  const f=fixture({kind:'variables'});
  const result=await run(f,{...args,port_kind:'variables'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(result.output.ports[0].variables.map(v=>[v.name,v.cell.type,v.cell.value,v.cell.is_null]),
    [['Total','integer','0',false],['Missing','string',null,true]]);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('tree preview returns typed hierarchy, releases its proxies and closes',async()=>{
  const f=fixture({kind:'tree'});
  const result=await run(f,{...args,port_kind:'tree'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  const {schema,instances}=result.output.ports[0].tree;
  assert.equal(schema[1].name,'count');
  assert.deepEqual(instances[0].children,[1]);
  assert.equal(instances[1].value,'42');
  assert.equal(result.output.completeness,'complete');
  assert.deepEqual(f.resources,['reader','leaf','children','root','tree','output']);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('budget-truncated tree previews settle with a valid receipt',async t=>{
  for(const [label,treeValues] of [
    ['40 nodes',Array(39).fill('a'.repeat(1000))],
    ['24,000-character leaf',[42,'a'.repeat(24_000)]],
    ['mixed UTF-8 widths',Array(39).fill('aé€🙂\ud800'.repeat(100))],
  ]){
    for(const pin of [false,true])await t.test(label+' with pin='+pin,async()=>{
      const f=fixture({kind:'tree',treeValues});
      const result=await run(f,{...args,port_kind:'tree',pin});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.output.completeness,'truncated');
      assert.equal(result.output.pinned,pin);
      assert.equal(result.output.package_saved,false);
      assert.equal(result.output.execution_started,false);
      const [port]=result.output.ports;
      assert.equal(port.sample_complete,false);
      assert.equal(port.tree.complete,false);
      assert.equal(port.tree.instances.length,port.tree.node_count);
      assert.ok(port.tree.node_count>=1&&port.tree.node_count<treeValues.length+1);
      assert.deepEqual(port.tree.instances[0].children,port.tree.instances.slice(1).map(node=>node.index));
      const wire={content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
      assert.ok(Buffer.byteLength(JSON.stringify(wire))+2000<=46000);
      assert.deepEqual(f.effects,['hover','contextmenu','preview',pin?'pin':'close']);
    });
  }
});

test('trims a near-megabyte, 256-node tree and closes Quick Preview within 500 ms',{timeout:500},async t=>{
  const f=fixture({kind:'tree',treeArray:true,treeValues:Array(255).fill('a'.repeat(3800))});
  const started=performance.now();
  const result=await run(f,{...args,port_kind:'tree'});
  const elapsed=performance.now()-started;
  t.diagnostic(`Strict VM preview: ${elapsed.toFixed(1)} ms`);
  assert.ok(elapsed<500,`Expected preview to settle within 500 ms, took ${elapsed.toFixed(1)} ms`);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.completeness,'truncated');
  assert.equal(result.output.package_saved,false);
  const {instances,node_count}=result.output.ports[0].tree;
  assert.ok(node_count>1&&node_count<256);
  assert.equal(instances.length,node_count);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('readiness requires both server statuses and a nonrunning node before any gesture',async()=>{
  for(const deactivate of [f=>{f.port.data.Socket.Status=2;},f=>{f.node.data.Status=3;},f=>{f.node.FRunning=true;}]){
    const f=fixture();
    f.node.FStatus=1;
    f.port.FStatus=1;
    deactivate(f);
    const result=await run(f);
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.error.code,'SCENARIO_PORT_INACTIVE');
    assert.deepEqual(f.effects,[]);
  }
});

test('all three export types refuse before UI effects',async()=>{
  for(const icon of ['exporttextfile','exportexcelfile','exportnative']){
    const f=fixture();
    f.node.FIconCls='bg-vendor-icon-'+icon;
    const result=await run(f);
    assert.equal(result.error.code,'SCENARIO_EXPORT_PREVIEW_FORBIDDEN');
    assert.deepEqual(f.effects,[]);
  }
});

test('large table samples are budgeted and flagged as truncated',async()=>{
  const result=await run(fixture({values:Array(30).fill('Я'.repeat(1000))}),{...args,sample_rows:30});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.completeness,'truncated');
  const port=result.output.ports[0];
  assert.ok(port.sample_rows>0&&port.sample_rows<port.row_count);
  assert.equal(port.sample_complete,false);
  const wire={content:[{type:'text',text:JSON.stringify(result)}],structuredContent:result};
  assert.ok(Buffer.byteLength(JSON.stringify(wire))<=46000);
});

test('rejects invalid scalar types without leaving the temporary window',async()=>{
  const f=fixture({values:[1.5]});
  const result=await run(f);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('the public tool fits the advertised limits and admits only the active preview request',()=>{
  const tool=findStudioOp('dock_scenario_preview').tool;
  assert.ok(tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(tool.inputSchema))<=20000);
  assert.doesNotThrow(()=>validateActionParameters(tool.inputSchema,args));
  for(const extra of [{execution:'execute'},{source_operation_id:'older'},{port_index:-1},{port_kind:'unknown'},{pin:'yes'},{position:0}]){
    assert.throws(()=>validateActionParameters(tool.inputSchema,{...args,...extra}));
  }
});

test('an unconfirmed close retains the original operation and withholds its data',async()=>{
  const f=fixture({allowClose:false});
  const result=await run(f);
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(result.output,{});
  assert.deepEqual(f.effects,['hover','contextmenu','preview','close']);
});

test('uses the requested table view even if Studio opens the port in form mode',async()=>{
  for(const [request,key] of [[args,'Alt+1'],[{...args,view:'first_row'},'Alt+ArrowUp']]){
    const f=fixture({startForm:true});
    const result=await run(f,request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.deepEqual(f.effects,['hover','contextmenu','preview',key,'close']);
  }
});
