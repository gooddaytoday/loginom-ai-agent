import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const viewGuid='11111111-1111-1111-1111-111111111111';
const componentGuid='22222222-2222-2222-2222-222222222222';
const neighborGuid='33333333-3333-3333-3333-333333333333';
const request={operation_id:'read-report',document_id:'doc',workflow_id:'flow',node_id:'node'};

function fixture({intercept='0,666667',coefficient='1,500000',r2='0,964286',rawValues,constantState='Включена',
  active=true,linear=true,existing=true,replaceComponent=false,lostReturn=false,treeMode=false,infoHidden=false,
  upOnly=false,wrapCells=false,retainedNode=false,blocked=false,replaceCanvasOnReturn=false,arrange}={}) {
  const events=[];
  const prefix='MF;TF-1', viewsTid=prefix+';ViewsForm', nodeTid=prefix+';Graph;Source';
  const workflowRef={workflow_id:'flow',prefix,tab_tid:'scenario-tab',
    navigation_path:[{tid:'scenario-crumb',label:'Сценарий'}]};
  const origin='https://studio.example';
  const elements=[];
  function element(tid,parent,shown=()=>true) {
    const el={id:'element-'+elements.length,tid,parent,isConnected:true,
      classList:{contains:token=>tid==='scenario-tab' && token==='x-tab-active'},
      contains:child=>!!child && (el===child || el.contains(child.parent)),
      checkVisibility:()=>el.isConnected && shown() && (!parent || parent.checkVisibility()),
      getAttribute:name=>name==='data-tid'?tid:null,
      getBoundingClientRect:()=>({x:0,y:0,width:40,height:40,top:0,left:0,bottom:40,right:40}),
      closest:selector=>selector==='[data-tid]'?(tid?el:parent?.closest(selector)):null,
      querySelectorAll:selector=>elements.filter(child=>child!==el && el.contains(child) && matches(child,selector))};
    elements.push(el);
    return el;
  }
  function matches(el,selector) {
    if (!el.isConnected) return false;
    if (selector.startsWith('[role="dialog"]')) return el===dialog;
    if (selector==='[data-tid]') return !!el.tid;
    return selector==='[data-tid='+JSON.stringify(el.tid)+']';
  }
  const dom=el=>({el:{dom:el}});
  const tabEl=element('scenario-tab'), crumb=element('scenario-crumb',null,()=>!upOnly);
  const up=element(prefix+';up',null,()=>upOnly);
  const dialog=element(null,null,()=>blocked);
  const graphEl=element(prefix+';ModelForm;cmpDiagram',null,()=>tab.Controller.FController===scenario);
  const nodeEl=element(nodeTid,graphEl), launch=element(nodeTid+';Visualizers',graphEl);
  const packageNode={ReadOnly:false}, module={ParentNode:packageNode};
  const workflow={ParentNode:module};
  module.FWorkflowNode=workflow;
  const node={FGuid:'node',FIconCls:linear?'bg-vendor-icon-linregression':'bg-vendor-icon-logregression',
    FRunning:false,data:{Status:4},FCell:{}};
  const portDrawings=new Map();
  node.FPorts=[{FCollection:[0,1].map(index=>{
    const port={FGuid:'output-'+index,FType:1,FSubType:1,parent:node,FCell:{parent:node.FCell},
      data:{Socket:{Status:active?3:2}}};
    const drawing=element(nodeTid+';Output_Data-'+index,graphEl);
    drawing.querySelectorAll=selector=>selector==='image'?[{
      getAttribute:name=>name==='href'?(active?'output_table_active.svg':'output_table_warning.svg'):null,
    }]:[];
    portDrawings.set(port.FCell,drawing);
    return port;
  })}];
  class ModelNodeTreeNode {}
  const tree=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflow,FGuid:'node',FModelNode:node.data});
  class ModelForm {}
  class ViewsForm {}
  class LinRegressReportViewVendor {}
  class LinRegressReportView {}
  const graph={container:graphEl,getSelectionCells:()=>[node.FCell],
    view:{getState:cell=>({shape:{node:cell===node.FCell?nodeEl:portDrawings.get(cell)}})}};
  const nodes=[node];
  const scenario=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:nodes},FLinks:{FCollection:[]},FmxGraph:graph}});
  const tab={tab:dom(tabEl),Controller:{FController:scenario,Node:{data:{node:retainedNode?tree:workflow}}}};
  arrange?.({tree,workflow,module,tab,nodes});
  const root=element(viewsTid,null,()=>tab.Controller.FController===views);
  const panelEl=element(viewsTid+';cntPorts;'+componentGuid,root,()=>!views.FActiveViewGuid);
  const panel=dom(panelEl);
  const cardEl=element(viewsTid+';ViewerCard',panelEl);
  const addEl=element(viewsTid+';ViewerAddCard-3',panelEl,()=>!views.FViewDescList[viewGuid]);
  const vendorPanel=element(viewsTid+';pnlVendors',root);
  const vendorEl=element(null,vendorPanel);
  vendorPanel.querySelectorAll=selector=>selector==='.bg-vendor-icon-linregressreportview'?[vendorEl]:[];
  const selected=[];
  const reportEl=element(viewsTid+';LinRegressReportView',root,()=>views.FActiveViewGuid===viewGuid);
  let infoShown=!infoHidden;
  const grid=(id,fields,rows)=>{
    const gridEl=element(reportEl.tid+';'+id,reportEl,()=>id!=='grdModelInfo' || infoShown);
    const columns=fields.map(([itemId,dataIndex])=>({getItemId:()=>itemId,dataIndex}));
    const records=rows.map(row=>({data:Object.fromEntries(row.map((cell,index)=>
      [fields[index][1],index===1?(rawValues?.[cell]??cell):cell]))}));
    const cells=rows.map(row=>row.map(value=>Object.assign(element(null,gridEl),{textContent:value})));
    return {...dom(gridEl),getVisibleColumns:()=>columns,
      getView:()=>({getCell:(record,column)=>{
        const cell=cells[records.indexOf(record)][columns.indexOf(column)];
        return wrapCells?{dom:cell}:cell;
      }}),
      getStore:()=>({
      isLoading:()=>false,getRange:()=>records,getCount:()=>records.length,
    })};
  };
  const base=Object.assign(new LinRegressReportView(),{FView:dom(reportEl),FStatus:4,Items:{
    grdModelInfo:grid('grdModelInfo',[['colModelParam','Name'],['colModelValue','Value']],[
      ['Константа',constantState],['Коэффициент детерминации (скорр.)','0,928571'],
      ['Коэффициент детерминации',r2],
    ]),
    trpReport:grid('trpReport',[[treeMode?'colRepNode':'colRepAttribute','Attribute'],['colRepCoefficient','Coefficient']],
      [...(intercept===null?[]:[['Константа',intercept]]),['n',coefficient]]),
  }});
  const infoButton=element(reportEl.tid+';btnShowModelInfo',reportEl);
  base.Items.btnShowModelInfo={...dom(infoButton),get pressed(){return infoShown;}};
  infoButton.click=async({trial}={})=>{
    if (trial) return;
    infoShown=!infoShown;
    events.push(infoShown?'Show model info':'Hide model info');
  };
  const neighbor={PortPanel:dom(element('table-panel',root)),Vendor:{},ViewerCard:{FView:dom(element('table-card',root))}};
  const linearVendor=new LinRegressReportViewVendor();
  const card={PortPanel:panel,Vendor:linearVendor,ViewerCard:{FView:dom(cardEl)},BaseView:base};
  const views=Object.assign(new ViewsForm(),{FView:dom(root),FModelNode:node.data,FCardsContextMenu:{},
    FViewDescList:{...(existing?{[viewGuid]:card}:{}),[neighborGuid]:neighbor},
    FPortList:{[componentGuid]:{Type:1,Panel:panel}},
    Items:{pnlVendors:{...dom(vendorPanel),getSelectionModel:()=>({getSelection:()=>selected})}}});
  launch.click=async()=>{
    events.push('ViewsForm');
    tab.Controller.FController=views;
    tab.Controller.Node.data.node=tree;
  };
  vendorEl.click=async({trial}={})=>{
    if (trial) return;
    events.push('Linear vendor');
    selected[0]={data:{vendor:linearVendor}};
  };
  addEl.click=async({trial}={})=>{
    if (trial) return;
    events.push('Add on Component');
    views.FViewDescList[viewGuid]=card;
  };
  cardEl.dblclick=async({trial}={})=>{
    if (trial) {
      if (replaceComponent) views.FPortList[componentGuid].Type=0;
      return;
    }
    events.push('Regression report');
    views.FActiveViewGuid=viewGuid;
  };
  crumb.click=async({trial}={})=>{
    if (trial) return;
    events.push('Scenario');
    delete views.FActiveViewGuid;
    tab.Controller.FController=scenario;
    tab.Controller.Node.data.node=workflow;
    if (lostReturn) throw Error('Breadcrumb click reply lost');
  };
  up.click=async({trial}={})=>{
    if (trial) return;
    if (views.FActiveViewGuid) {
      events.push('Up to cards');
      delete views.FActiveViewGuid;
    } else {
      events.push('Up to scenario');
      tab.Controller.FController=scenario;
      tab.Controller.Node.data.node=retainedNode?tree:workflow;
      if (replaceCanvasOnReturn) {
        graphEl.isConnected=false;
        graph.container=element(graphEl.tid);
      }
      if (lostReturn) throw Error('Up click reply lost');
    }
  };
  const connection={Connected:true,Session:{},UserName:'worker'};
  const main={FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>tab,items:{items:[tab,{}]}}}};
  const app={Version:'7.4.2',ModelForm,ModelNodeTreeNode,Application:{FInstance:{FMainForm:main}}};
  const document={querySelectorAll:selector=>elements.filter(el=>matches(el,selector)),elementFromPoint:()=>launch};
  const prepared={phase:'verified',workflowId:'flow',stepWorkflowNode:workflow,packageNode,tab:tabEl,
    request:JSON.stringify({session:'session'}),stepSession:{account:'worker',connection,nativeSession:connection.Session}};
  const prep={document,id:'doc',receipts:new Map([['prepare',prepared]])};
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'prepare',
    state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,package_ref:{read_only:false},loginom_account:'worker',
      target:{loginom_build:'7.4.2'}}}};
  let time=globalThis.Date.now();
  const Date=class extends globalThis.Date {static now(){return time;}};
  const browser={Date,document,location:{origin,pathname:'/app/'},__loginomDockPreparationV1:prep,
    innerWidth:800,innerHeight:600,getComputedStyle:()=>({visibility:'visible'}),
    bg:{app},Ext:{getCmp:id=>id===crumb.id?{...dom(crumb),_node:{data:{node:workflow}}}:null}};
  function handle(value) {
    return {
      evaluate:(fn,input)=>fn(value,{...input,expected:input.expected?.native}),
      evaluateHandle:async(fn,input)=>handle(await fn(value,input)),
      dispose:async()=>{},
      asElement:()=>value?.isConnected?{native:value,click:value.click,dblclick:value.dblclick}:null,
    };
  }
  const page={
    evaluate:async(fn,arg)=>runInNewContext('('+fn.toString()+')',browser)(arg),
    evaluateHandle:async(fn,arg)=>handle(await runInNewContext('('+fn.toString()+')',browser)(arg)),
    mouse:{click:async()=>launch.click()},
    waitForTimeout:async ms=>{time+=ms;},
  };
  const runtime=createActionRuntime({now:Date.now,pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},
    execute:async code=>{
      if (code.includes('function workspaceUiCapability(')) {
        const observed=code.match(/"operation_id":"([^"]+)"/)?.[1];
        return {status:'SUCCEEDED',action_key:'workspace.observe',action_revision:'1',operation_id:observed,
          phase:'observed',effect_possible:false,error:null,trace:[],output:{authenticated:true,origin,
            loginom_build:app.Version,workflow_ref:workflowRef,ui:{elements:[]},nodes:[],links:[]}};
      }
      return structuredClone(await runInNewContext(code,{Date})(page));
    },
  });
  return {events,runtime,views,neighbor,
    get atScenario(){return tab.Controller.FController===scenario;},
    run(override={}) {
      const op=findStudioOp('dock_visualizer_regression_report');
      assert.ok(op?.enabled({userProfile:true}), 'the Dock registry exposes the report reader');
      return runtime.runStudioOp(op,{...request,...override});
    },
  };
}

test('VIEW-09 reads the linear report, preserves other cards and returns to the scenario',async()=>{
  const studio=fixture();
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual(result.output,{
    document_id:'doc',workflow_id:'flow',node_id:'node',port_guid:componentGuid,view_guid:viewGuid,
    intercept:'0,666667',coefficients:[{predictor:'n',value:'1,500000'}],r_squared:'0,964286',created:false,
    returned_to_scenario:true,
  });
  assert.equal(studio.views.FViewDescList[neighborGuid],studio.neighbor);
  assert.equal(studio.atScenario,true);
  assert.deepEqual(studio.events,['ViewsForm','Regression report','Scenario']);
});

test('VIEW-09 reopens the existing report when Up leaves the model node current on the scenario canvas',async()=>{
  const studio=fixture({upOnly:true,retainedNode:true});
  const cards={...studio.views.FViewDescList};
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual(result.output,{
    document_id:'doc',workflow_id:'flow',node_id:'node',port_guid:componentGuid,view_guid:viewGuid,
    intercept:'0,666667',coefficients:[{predictor:'n',value:'1,500000'}],r_squared:'0,964286',created:false,
    returned_to_scenario:true,
  });
  assert.deepEqual(studio.views.FViewDescList,cards);
  assert.equal(studio.atScenario,true);
  assert.deepEqual(studio.events,['ViewsForm','Regression report','Up to cards','Up to scenario']);
});

for (const [reason,options,code='REGRESSION_SCENARIO_REQUIRED'] of [
  ['different node data with the requested GUID',{arrange:({tree})=>{tree.FModelNode={...tree.FModelNode};}}],
  ['a parent from another scenario',{arrange:({tree,workflow})=>{tree.ParentNode={...workflow};}}],
  ['another graph node sharing the same data',{arrange:({nodes})=>{nodes.push({...nodes[0],FGuid:'other'});}}],
  ['a module that no longer owns the workflow',{arrange:({module})=>{module.FWorkflowNode={};}}],
  ['a different active native tab',{arrange:({tab})=>{tab.tab={el:{dom:{}}};}}],
  ['an open dialog',{blocked:true}],
  ['inactive outputs',{active:false},'REGRESSION_REPORT_INACTIVE'],
]) test('VIEW-09 refuses a retained model node with '+reason,async()=>{
  const studio=fixture({retainedNode:true,...options});
  const result=await studio.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(studio.events,[]);
});

test('VIEW-09 cannot confirm return to a replacement canvas with the same test identifier',async()=>{
  const studio=fixture({upOnly:true,retainedNode:true,replaceCanvasOnReturn:true});
  const result=await studio.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(studio.events,['ViewsForm','Regression report','Up to cards','Up to scenario']);
});

test('VIEW-09 preserves visible precision, decimal separator and sign with Ext JS cell wrappers',async()=>{
  const studio=fixture({intercept:'44,266667',coefficient:'−4,028571',r2:'0,956814',
    treeMode:true,wrapCells:true,
    rawValues:{'44,266667':44.266666666666666,'−4,028571':-4.028571428571428,'0,956814':0.9568139800763014}});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.intercept,'44,266667');
  assert.deepEqual(result.output.coefficients,[{predictor:'n',value:'−4,028571'}]);
  assert.equal(result.output.r_squared,'0,956814');
});

test('VIEW-09 refuses before opening a card if Studio replaces its Component port',async()=>{
  const studio=fixture({replaceComponent:true});
  const result=await studio.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(studio.events,['ViewsForm','Scenario']);
});

for (const [options,code] of [
  [{active:false},'REGRESSION_REPORT_INACTIVE'],
  [{linear:false},'REGRESSION_LINEAR_NODE_REQUIRED'],
]) test('VIEW-09 refuses before navigation with '+code,async()=>{
  const studio=fixture(options);
  const result=await studio.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(studio.events,[]);
});

test('VIEW-09 adds the linear report on Component when absent and preserves neighboring cards',async()=>{
  const studio=fixture({existing:false});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.effect_possible,true);
  assert.equal(result.output.created,true);
  assert.equal(studio.atScenario,true);
  assert.equal(studio.views.FViewDescList[neighborGuid],studio.neighbor);
  assert.deepEqual(studio.events,['ViewsForm','Linear vendor','Add on Component','Regression report','Scenario']);
});

test('VIEW-09 refuses a requested GUID on a neighboring port without adding a card',async()=>{
  const studio=fixture({existing:false});
  const result=await studio.run({view_guid:neighborGuid});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'REGRESSION_REPORT_CARD_REQUIRED');
  assert.equal(result.effect_possible,false);
  assert.equal(studio.atScenario,true);
  assert.deepEqual(studio.events,['ViewsForm','Scenario']);
});

test('VIEW-09 restores the original visibility of the model metrics',async()=>{
  const studio=fixture({infoHidden:true});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.r_squared,'0,964286');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(studio.events,['ViewsForm','Regression report','Show model info','Hide model info','Scenario']);
});

test('VIEW-09 follows the observed Up controls if the scenario breadcrumb is unavailable',async()=>{
  const studio=fixture({upOnly:true});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(studio.atScenario,true);
  assert.deepEqual(studio.events,['ViewsForm','Regression report','Up to cards','Up to scenario']);
});

for (const [retainedNode,returnEvents] of [
  [false,['Scenario']],
  [true,['Up to cards','Up to scenario']],
]) test('VIEW-09 recovers the original read after a lost '+(retainedNode?'Up':'breadcrumb')+' acknowledgement',async()=>{
  const studio=fixture({lostReturn:true,retainedNode,upOnly:retainedNode});
  const result=await studio.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal(studio.atScenario,true);
  assert.deepEqual(await studio.run(),result);
  await assert.rejects(studio.run({operation_id:'new-read'}),/pending Dock operation/);
  const observed=await studio.runtime.observe({scope:'all'});
  const recovered=await studio.runtime.recover(request.operation_id,{strategy:'accept_observed_state',
    recoveryOperationId:'recover-report',observationId:observed.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.r_squared,'0,964286');
  assert.equal(studio.runtime.hasUnsettledWork(),false);
  assert.deepEqual(studio.events,['ViewsForm','Regression report',...returnEvents]);
});

for (const intercept of [null,'']) test('VIEW-09 reads an excluded intercept '+(intercept===null?'without a row':'with an empty cell'),async()=>{
  const studio=fixture({intercept,constantState:'Исключена'});
  const result=await studio.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.intercept,null);
  assert.deepEqual(result.output.coefficients,[{predictor:'n',value:'1,500000'}]);
});

test('VIEW-09 requires a numeric intercept unless Studio marks it excluded or disabled',async()=>{
  for (const [intercept,constantState] of [['bad','Исключена'],['','Включена']]) {
    const result=await fixture({intercept,constantState}).run();
    assert.equal(result.error?.code,'REGRESSION_REPORT_UNAVAILABLE',JSON.stringify(result));
  }
});
