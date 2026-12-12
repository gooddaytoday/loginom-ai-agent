import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('W1-10b exposes a separate Dock operation for ChartView and CubeView',()=>{
  const op=findStudioOp('dock_visualizer_chart_cube');
  assert.ok(op?.enabled({userProfile:true}));
  assert.deepEqual(op.tool.inputSchema.properties.kind.enum,['chart','cube']);
  assert.ok(Buffer.byteLength(op.tool.description)<=1024);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool))<=46_000);
});

const baseRequest={operation_id:'configure-view',document_id:'doc',workflow_id:'flow',node_id:'node',
  output_port:'Output_Data-0',kind:'chart',column:'Value'};
const portGuid='11111111-1111-1111-1111-111111111111';
const viewGuid='22222222-2222-2222-2222-222222222222';

function fixture({kind='chart',existing=false,active=true,socketActive=true,outputPort=baseRequest.output_port,
  values=[20,22,28],noSVG=false,wrongMeasure=false,lostReturn=false,lostReply=false,applyFails=false,
  afterApply='immediate',deferredChartCompletion=false,replaceSettings=false,foreignOnReturn=false}={}) {
  const events=[];
  const prefix='MF;TF-1', viewTid=prefix+';ViewsForm', origin='https://studio.example';
  const nodeTid=prefix+';Graph;Source';
  const workflowRef={workflow_id:'flow',prefix,tab_tid:'scenario-tab',
    navigation_path:[{tid:'scenario-crumb',label:'Сценарий'}]};
  const all=[];
  function element(tid,parent=null,shown=()=>true) {
    const classes=new Set(tid==='scenario-tab'?['x-tab-active']:[]);
    const el={tid,parent,id:'element-'+all.length,textContent:'',isConnected:true,classes,
      classList:{contains:token=>classes.has(token)},
      contains:child=>!!child && (el===child || el.contains(child.parent)),
      checkVisibility:()=>el.isConnected && shown() && (!parent || parent.checkVisibility()),
      getAttribute:name=>name==='data-tid'?tid:null,
      getBoundingClientRect:()=>({x:0,y:0,width:40,height:40,top:0,left:0,bottom:40,right:40}),
      closest:selector=>selector==='[data-tid]'?(tid?el:parent?.closest(selector)):null,
      querySelectorAll:selector=>all.filter(child=>child!==el && el.contains(child) && match(child,selector))};
    all.push(el);
    return el;
  }
  function match(el,selector) {
    if (!el.isConnected) return false;
    if (selector==='[data-tid]') return !!el.tid;
    if (selector.startsWith('[data-tid=')) return selector==='[data-tid='+JSON.stringify(el.tid)+']';
    if (selector.startsWith('[role="dialog"]')) return el.classes.has('x-window');
    return false;
  }
  const dom=el=>({el:{dom:el}});
  function click(el,callback,method='click') {
    el[method]=async({trial}={})=>{
      assert.ok(el.checkVisibility());
      if (!trial) await callback();
    };
  }
  const tabEl=element('scenario-tab'), crumb=element('scenario-crumb');
  const graph=element(prefix+';ModelForm;cmpDiagram');
  const nodeEl=element(nodeTid,graph), portEl=element(nodeTid+';'+outputPort,graph), launch=element(nodeTid+';Visualizers',graph);
  const pkg={ReadOnly:false}, workflow={ParentNode:pkg};
  const socket={Status:Promise.resolve(socketActive?3:2)};
  const node={FGuid:'node',FRunning:!active,data:{Status:Promise.resolve(active?4:2)},FCell:{}};
  const datatypes={dtString:5,dtInteger:4,dtFloat:3};
  const session={};
  const fields=['RowID','Value','cat','val'].map((Name,Index)=>({data:{Name,Index,IsFreeColumn:true,
    DataType:Name==='cat'?datatypes.dtString:datatypes.dtInteger}}));
  const close=label=>async()=>{events.push('release '+label);};
  const columnList={get_Count:async()=>fields.length,getItem:async index=>({
    get_Name:async()=>fields[index].data.Name,get_DataType:async()=>fields[index].data.DataType,
    dispose:close(fields[index].data.Name)}),dispose:close('columns')};
  const source={$S:session,get_Columns:async()=>columnList,dispose:close('source')};
  const output={$S:session,QueryInterface:async()=>source,dispose:close('output')};
  const port={FGuid:portGuid,parent:node,FCell:{parent:node.FCell},FType:1,FSubType:outputPort.includes('Var')?3:1,
    data:{$S:session,Socket:Promise.resolve(socket),get_Output:async()=>output}};
  node.FPorts=[{FCollection:[port]}];
  const tree={ParentNode:workflow,FGuid:'node',FModelNode:node.data};
  class ModelForm {}
  class ViewsForm {}
  const scenario=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[node]},
    TestIdentifier:{GetId:cell=>cell===port.FCell?nodeTid+';'+outputPort:null},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],
      view:{getState:cell=>({shape:{node:cell===node.FCell?nodeEl:portEl}})}}}});
  const tab={Controller:{FController:scenario,Node:{data:{node:workflow}}}};
  const root=element(viewTid,null,()=>tab.Controller.FController===views);
  const overview=()=>!views.FActiveViewGuid;
  const panel=element(viewTid+';cntPorts;'+portGuid,root,overview), portPanel=dom(panel);
  const [caption,Vendor,View]=kind==='chart'?['Диаграмма',class ChartViewVendor {},class ChartView {}]:
    ['Куб',class CubeViewVendor {},class CubeView {}];
  const vendorEl=element(viewTid+';colVendors_Визуализаторы>Табличное_представление>'+caption+';TreeText',root,overview);
  const add=element(viewTid+';ViewerAddCard',panel);
  const card=element(viewTid+';ViewerCard',panel,()=>!!views.FViewDescList[viewGuid]);
  const base=Object.assign(new View(),{FStatus:4});
  const body=element(viewTid+';'+View.name,root,()=>views.FActiveViewGuid===viewGuid);
  base.FView=dom(body);
  const selected=[];
  let modalShown=false, foreignShown=false, render, waited=0;
  const views=Object.assign(new ViewsForm(),{FView:dom(root),FModelNode:node.data,
    FCardsContextMenu:{},FViewDescList:{},FPortList:{[portGuid]:{Type:0,Panel:portPanel}},
    Items:{pnlVendors:{...dom(vendorEl),getSelectionModel:()=>({getSelection:()=>selected})}}});
  function addCard() {
    views.FViewDescList[viewGuid]={PortPanel:portPanel,Vendor:new Vendor(),ViewerCard:{FView:dom(card)},BaseView:base};
  }
  if (existing) addCard();
  click(launch,()=>{events.push('ViewsForm');tab.Controller.FController=views;tab.Controller.Node.data.node=tree;});
  let lost=lostReturn;
  click(crumb,()=>{
    events.push('Сценарий');
    delete views.FActiveViewGuid;
    tab.Controller.FController=scenario;tab.Controller.Node.data.node=workflow;
    if (foreignOnReturn) {
      foreignShown=true;
      render=()=>{foreignShown=false;};
    }
    if (lost) {lost=false;throw Error('Breadcrumb click reply lost');}
  });
  click(vendorEl,()=>{events.push(caption);selected[0]={data:{text:caption,vendor:{}}};});
  click(add,()=>{events.push('Add card');addCard();});
  click(card,()=>{events.push('Open card');views.FActiveViewGuid=viewGuid;},'dblclick');

  const store={getRange:()=>fields,isLoading:()=>false};
  const modal=element(null,null,()=>modalShown);
  modal.classes.add('x-window');
  element(null,null,()=>foreignShown).classes.add('x-window');
  const apply=element('btnApply',modal), cancel=element('btnCancel',modal);
  const dialog={View:dom(modal),Items:{btnApply:dom(apply),btnCancel:dom(cancel)}};
  click(cancel,()=>{events.push('Cancel settings');modalShown=false;});
  function finishApply(renderResult,resolve=()=>{}) {
    const closeSettings=()=>{modalShown=false;if (!deferredChartCompletion) resolve();};
    if (afterApply==='immediate') closeSettings();
    render=()=>{
      if (afterApply!=='stuck' && afterApply!=='immediate') closeSettings();
      renderResult();
      if (afterApply==='foreign') {
        foreignShown=true;
        render=()=>{foreignShown=false;};
      }
      if (afterApply==='replace-view') {
        render=()=>{views.FViewDescList[viewGuid].BaseView=Object.assign(new View(),base);};
      }
      if (deferredChartCompletion) render=resolve;
    };
  }
  if (kind==='chart') {
    const plot=element('plot',body), svgTrace=element(null,plot,()=>!noSVG);
    svgTrace.classes.add('tracefixture');
    svgTrace.querySelector=()=>noSVG?null:{};
    plot.querySelectorAll=selector=>selector==='svg .scatterlayer .trace' && !noSVG?[svgTrace]:[];
    const series=[];
    const renderChart=()=>{
      plot._fullData=[{visible:true,type:'scatter',uid:'fixture',
        x:values.map((_,index)=>index),y:values}];
    };
    base.Items={grdFields:{getStore:()=>store}};
    base.FGridColumnsController={GridColumnsStore:store};
    base.FParametresLinks={XDataColumnName:''};
    base.FSeries={Store:{getRange:()=>series}};
    base.FChart={View:dom(plot),FSeriesControler:{GetSerieByTraceIndex:index=>series[index]}};
    if (existing) {
      series.push({data:{SerieLinks:{YDataColumnName:'Value'}}});
      renderChart();
    }
    let resolveChart;
    base.OnDropSerie=field=>{
      events.push('Drop '+field.data.Name);
      base.FSerieCreator=dialog;
      modalShown=true;
      series.push({data:{SerieLinks:{YDataColumnName:field.data.Name}}});
      return new Promise(resolve=>{resolveChart=resolve;});
    };
    click(cancel,()=>{events.push('Cancel settings');series.pop();modalShown=false;resolveChart();});
    click(apply,()=>{
      events.push('Apply series');
      if (applyFails) throw Error('Apply did not confirm');
      if (afterApply==='released-form') delete base.FSerieCreator;
      finishApply(renderChart,resolveChart);
    });
  } else {
    const zone=dom(element(viewTid+';CubeView;cntRowDropZone',body));
    const tune=element(viewTid+';CubeView;btnTuneCase',body);
    const pivot=element('pivot',body), rowTable=element('row-headers',pivot), cells=element('cells',pivot);
    const cache={RowsDimensions:[],ColsDimensions:[],Cases:[]};
    const subFunctions=[];
    const grid={Elements:{RowHeaderTableEl:rowTable,CellsContentEl:cells}};
    base.Items={cntRowDropZone:zone,btnTuneCase:dom(tune),grdColumns:{getStore:()=>({getSource:()=>store})}};
    base.FColumnsStore=store;
    base.FCachedCubeView=cache;
    base.FPivotGrid=grid;
    base.FPivotDataSource={CaseStore:{SubFunctions:subFunctions}};
    base.FDDController={EmulateDropFromColumnGrid(field,target){
      assert.equal(target,zone);
      events.push('Rows '+field.data.Name);
      cache.RowsDimensions.push({SourceName:field.data.Name});
    }};
    const cases={childNodes:[]};
    const caseStore={getRoot:()=>cases};
    Object.assign(dialog,{FCachedCubeView:cache,FCaseStore:caseStore,
      async OnAddMenuSelect(menu,field) {
        events.push('Add fact '+field.data.Name);
        const fact={data:{NodeType:1,SourceName:field.data.Name,checked:false}};
        const sum={data:{NodeType:4,iconCls:'bg-TBGCubeFunctionType-cfSum',checked:false},parentNode:fact};
        const leaf={data:{NodeType:5,iconCls:'bg-TBGCubeSubFunctionType-csfValue',checked:false},parentNode:sum,
          set(key,value){this.data[key]=value;}};
        fact.childNodes=[sum];
        sum.childNodes=[leaf];
        cases.childNodes.push(fact);
        cache.Cases.push({SourceName:field.data.Name,Name:'native-fact',IsCustomCase:false});
      }});
    dialog.Items.pnlCases={getStore:()=>caseStore,fireEvent(name,leaf,checked){
      assert.equal(name,'checkchange');
      events.push('Check sum');
      leaf.parentNode.data.checked=checked;
      leaf.parentNode.parentNode.data.checked=checked;
    }};
    base.FCasesTunePanel=dialog;
    click(tune,()=>{events.push('btnTuneCase');modalShown=true;});
    click(apply,()=>{
      assert.ok(cases.childNodes[0].childNodes[0].childNodes[0].data.checked);
      events.push('Apply facts');
      finishApply(()=>{
        const measure={CaseName:'native-fact',DisplayFunctionType:wrongMeasure?1:0,Type:0};
        subFunctions.push(measure);
        const labels=cache.RowsDimensions[0].SourceName==='cat'?['A','B','Итого']:['1','2','3','Итого'];
        const totals=labels.length===3?[42,28,70]:[20,22,28,70];
        grid.FRowHeadersRaw=labels.map(Caption=>[{Caption,Level:0}]);
        grid.FColHeadersRaw=[[{CaseNode:measure}]];
        grid.FRowTotalIdx=labels.map((_,i)=>i===labels.length-1);
        grid.FCellEls=totals.map(value=>{
          const el=element(null,cells);
          el.textContent=String(value);
          return [el];
        });
      });
    });
    if (replaceSettings) {
      const clickApply=apply.click;
      apply.click=async options=>{
        await clickApply(options);
        if (options?.trial) base.FCasesTunePanel={...dialog};
      };
    }
  }
  const connection={Connected:true,Session:{},UserName:'worker'};
  const main={FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>tab}}};
  const app={Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:main}}};
  const document={querySelectorAll:selector=>all.filter(el=>match(el,selector)),elementFromPoint:()=>launch};
  const original={phase:'verified',workflowId:'flow',stepWorkflowNode:workflow,packageNode:pkg,tab:tabEl,
    request:JSON.stringify({session:'session'}),stepSession:{account:'worker',connection,nativeSession:connection.Session}};
  const preparation={document,id:'doc',receipts:new Map([['prepare',original]])};
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'prepare',
    state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,package_ref:{read_only:false},loginom_account:'worker',
      target:{loginom_build:'7.4.2'}}}};
  let clock=globalThis.Date.now();
  const Date=class extends globalThis.Date {static now(){return clock;}};
  const browser={Date,document,location:{origin,pathname:'/app/'},__loginomDockPreparationV1:preparation,
    innerWidth:800,innerHeight:600,getComputedStyle:()=>({visibility:'visible'}),
    bg:{app,TBGDataType:datatypes,TBGCubeFunctionType:{cfSum:0},TBGCubeSubFunctionType:{csfValue:0},
      selectAllAsync:async items=>callback=>callback({Count:items.length,Items:index=>items[index]})},
    Ext:{getCmp:id=>id===crumb.id?{...dom(crumb),_node:{data:{node:workflow}}}:null},
  };
  function handle(value) {
    return {evaluate:(fn,input)=>fn(value,{...input,expected:input.expected?.native}),
      evaluateHandle:async(fn,input)=>handle(await fn(value,input)),dispose:async()=>{},
      asElement:()=>value?.isConnected?{native:value,click:value.click,dblclick:value.dblclick}:null};
  }
  const page={
    evaluate:async(fn,arg)=>runInNewContext('('+fn.toString()+')',browser)(arg),
    evaluateHandle:async(fn,arg)=>handle(await runInNewContext('('+fn.toString()+')',browser)(arg)),
    mouse:{click:async()=>launch.click()},
    waitForTimeout:async ms=>{
      clock+=ms;
      waited+=ms;
      const next=render;
      render=null;
      next?.();
    },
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
      const result=await runInNewContext(code,{Date})(page);
      if (lostReply && code.includes('function configureVisualizer(')) throw Error('Lost MCP response');
      return structuredClone(result);
    },
  });
  const request=kind==='chart'?{...baseRequest,output_port:outputPort}:
    {...baseRequest,column:undefined,kind,output_port:outputPort,dimension:'RowID',fact:'Value'};
  if (kind==='cube') delete request.column;
  return {runtime,events,request,run:(override={})=>runtime.runStudioOp(findStudioOp('dock_visualizer_chart_cube'),{...request,...override}),
    get atScenario(){return tab.Controller.FController===scenario;},get modalShown(){return modalShown;},
    get foreignShown(){return foreignShown;},get waited(){return waited;}};
}

test('VIEW-07 creates a Chart with the rendered row-index SVG series and returns to the scenario',async()=>{
  const f=fixture({afterApply:'delayed'});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.chart,{column:'Value',point_count:3,points:[{x:0,y:20},{x:1,y:22},{x:2,y:28}]});
  assert.equal(result.output.created,true);
  assert.equal(result.output.view_guid,viewGuid);
  assert.equal(result.output.returned_to_scenario,true);
  assert.equal(f.atScenario,true);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Диаграмма','Add card','Open card','Drop Value','Apply series','Сценарий']);
  assert.deepEqual(await f.run(),result);
  assert.equal(f.events.filter(event=>/Save/i.test(event)).length,0);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('VIEW-07 reuses an existing matching series without a mutation',async()=>{
  const f=fixture({existing:true});
  const result=await f.run({view_guid:viewGuid});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.created,false);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Open card','Сценарий']);
});

test('VIEW-07 verifies the chart when the native handler settles after the form closes',{timeout:1000},async()=>{
  const f=fixture({afterApply:'delayed',deferredChartCompletion:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.chart.points,[{x:0,y:20},{x:1,y:22},{x:2,y:28}]);
  assert.equal(f.atScenario,true);
});

test('VIEW-07 waits for the submitted form to disappear after native teardown starts',async()=>{
  const f=fixture({afterApply:'released-form'});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.atScenario,true);
});

for (const [dimension,fact,groups] of [
  ['RowID','Value',[{label:'1',value:'20'},{label:'2',value:'22'},{label:'3',value:'28'}]],
  ['cat','val',[{label:'A',value:'42'},{label:'B',value:'28'}]],
]) test('VIEW-08 reads Cube groups for '+dimension+' and confirms the Sum total',async()=>{
  const f=fixture({kind:'cube',afterApply:'delayed'});
  const result=await f.run({dimension,fact});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.cube,{dimension,fact,aggregation:'sum',groups,total:'70'});
  assert.equal(result.output.returned_to_scenario,true);
  assert.equal(f.atScenario,true);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Куб','Add card','Open card','Rows '+dimension,
    'btnTuneCase','Add fact '+fact,'Check sum','Apply facts','Сценарий']);
  assert.equal(f.events.filter(event=>/Save/i.test(event)).length,0);
});

for (const [options,request,code] of [
  [{active:false},{},'VISUALIZER_INACTIVE'],
  [{socketActive:false},{},'VISUALIZER_INACTIVE'],
  [{outputPort:'Output_Var-0'},{},'VISUALIZER_VARIABLE_PORT'],
  [{outputPort:'Output_DataTree-0'},{},'VISUALIZER_TREE_PORT'],
  [{},{column:'Missing'},'VISUALIZER_FIELD_UNAVAILABLE'],
  [{},{column:'cat'},'VISUALIZER_FIELD_UNAVAILABLE'],
  [{kind:'cube'},{dimension:'Missing'},'VISUALIZER_FIELD_UNAVAILABLE'],
  [{kind:'cube'},{fact:'Missing'},'VISUALIZER_FIELD_UNAVAILABLE'],
  [{kind:'cube'},{fact:'cat'},'VISUALIZER_FIELD_UNAVAILABLE'],
]) test('refuses '+JSON.stringify({...options,...request})+' before opening ViewsForm',async()=>{
  const f=fixture(options);
  const result=await f.run(request);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.atScenario,true);
  assert.deepEqual(f.events.filter(event=>!event.startsWith('release ')),[]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('an absent requested card closes ViewsForm without adding another one',async()=>{
  const f=fixture();
  const result=await f.run({view_guid:viewGuid});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.atScenario,true);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Сценарий']);
});

for (const options of [{noSVG:true},{kind:'cube',wrongMeasure:true}]) test('withholds success without rendered proof '+JSON.stringify(options),async()=>{
  const f=fixture(options);
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.atScenario,true);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(await f.run(),result);
  await assert.rejects(f.run({operation_id:'new-op'}),/pending Dock operation/);
  const observed=await f.runtime.observe({scope:'all'});
  await assert.rejects(f.runtime.recover(f.request.operation_id,{strategy:'accept_observed_state',
    recoveryOperationId:'unproved',observationId:observed.output.observation_id}),/original_visualizer_proof_unavailable/);
  assert.equal(f.events.filter(event=>/Save/i.test(event)).length,0);
});

test('accept_observed_state verifies a completed return after a lost breadcrumb acknowledgement',async()=>{
  const f=fixture({lostReturn:true});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(f.atScenario,true);
  const inspected=await f.runtime.inspect({operationId:f.request.operation_id});
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  const observed=await f.runtime.observe({scope:'all'});
  const recovered=await f.runtime.recover(f.request.operation_id,{strategy:'accept_observed_state',
    recoveryOperationId:'recover-proof',observationId:observed.output.observation_id});
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.deepEqual(recovered.output.chart.points,[{x:0,y:20},{x:1,y:22},{x:2,y:28}]);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.equal(f.events.filter(event=>event==='Сценарий').length,1);
  assert.equal(f.events.filter(event=>event==='Add card').length,1);
  assert.equal(f.events.filter(event=>/Save/i.test(event)).length,0);
});

test('inspection reconciles a lost tool reply against the browser receipt',async()=>{
  const f=fixture({lostReply:true});
  assert.equal((await f.run()).status,'AMBIGUOUS');
  const inspected=await f.runtime.inspect({operationId:f.request.operation_id});
  assert.equal(inspected.output.outcome.status,'SUCCEEDED',JSON.stringify(inspected));
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.equal(f.events.filter(event=>event==='Add card').length,1);
  assert.equal(f.events.filter(event=>event==='Сценарий').length,1);
});

test('Chart bounds the rendered sample and serialized MCP result',async()=>{
  const f=fixture({values:Array.from({length:100},(_,i)=>i+1)});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.chart.point_count,100);
  assert.equal(result.output.chart.points.length,8);
  const compact=compactActionResult(result);
  const wire={...actionReply(compact,{userProfile:true}),structuredContent:compact};
  assert.ok(Buffer.byteLength(JSON.stringify(wire))<=46_000);
});

test('VIEW-08 reuses the rendered dimension and Sum without duplicating them',async()=>{
  const f=fixture({kind:'cube',existing:true});
  assert.equal((await f.run()).status,'SUCCEEDED');
  const before=f.events.length;
  const reused=await f.run({operation_id:'verify-cube',view_guid:viewGuid});
  assert.equal(reused.status,'SUCCEEDED',JSON.stringify(reused));
  assert.equal(reused.effect_possible,false);
  assert.equal(reused.output.cube.total,'70');
  assert.deepEqual(f.events.slice(before+7),['ViewsForm','Open card','Сценарий']);
});

test('an unconfirmed Apply keeps the original edit pending without retrying or saving',async()=>{
  const f=fixture({applyFails:true});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,true);
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.modalShown,true);
  assert.deepEqual(await f.run(),result);
  await assert.rejects(f.run({operation_id:'repeat-apply'}),/pending Dock operation/);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Диаграмма','Add card','Open card','Drop Value','Apply series']);
});

test('VIEW-08 withholds Apply when the native facts form changes after button validation',async()=>{
  const f=fixture({kind:'cube',replaceSettings:true});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(f.atScenario,false);
  assert.equal(f.modalShown,true);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Куб','Add card','Open card','Rows RowID',
    'btnTuneCase','Add fact Value','Check sum']);
});

test('withholds success if another native view supplies the second snapshot sample',async()=>{
  const f=fixture({afterApply:'replace-view'});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(f.atScenario,true);
  assert.equal(f.runtime.hasUnsettledWork(),true);
});

test('a foreign dialog during the return leaves the operation pending',async()=>{
  const f=fixture({foreignOnReturn:true});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(f.atScenario,true);
  assert.equal(f.foreignShown,true);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.equal(f.events.filter(event=>event==='Сценарий').length,1);
});

test('a foreign dialog replacing the submitted form is left open without retrying',async()=>{
  const f=fixture({kind:'cube',afterApply:'foreign'});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(result.output,{});
  assert.equal(f.modalShown,false);
  assert.equal(f.foreignShown,true);
  assert.equal(f.atScenario,false);
  assert.deepEqual(await f.run(),result);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Куб','Add card','Open card','Rows RowID',
    'btnTuneCase','Add fact Value','Check sum','Apply facts']);
});

test('a submitted form still open at the deadline leaves the edit pending',async()=>{
  const f=fixture({afterApply:'stuck'});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.modalShown,true);
  assert.equal(f.atScenario,false);
  assert.ok(f.waited>=54_000 && f.waited<56_000,f.waited);
  assert.deepEqual(f.events.slice(7),['ViewsForm','Диаграмма','Add card','Open card','Drop Value','Apply series']);
});
