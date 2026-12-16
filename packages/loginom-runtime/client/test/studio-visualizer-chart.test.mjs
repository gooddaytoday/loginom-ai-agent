import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {boundChartReceipt} from '../lib/studio-ops/visualizer-chart-preview.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('Dock exposes ChartView read and configure as a separate Studio operation',()=>{
  const op=findStudioOp('dock_visualizer_chart');
  assert.ok(op);
  assert.equal(op.enabled({userProfile:'studio'}),true);
  assert.equal(op.enabled({}),false);
  assert.equal(op.action.action_key,'visualizer.chart');
  assert.equal(op.action.timeout_ms,90_000);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,['read','configure']);
  assert.equal(op.tool.inputSchema.properties.series_add.items.properties.type.enum.length,14);
  assert.ok(Buffer.byteLength(op.tool.description)<=1024);
});

test('read can create an empty chart explicitly and returns to the prepared scenario',async()=>{
  const f=chartFixture();
  const absent=await f.run({action:'read'});
  assert.equal(absent.error?.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(absent.cleanup_complete,true);
  assert.equal(f.atScenario(),true);
  const added=await f.run({action:'read',create_if_missing:true});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.deepEqual(added.output.x,{column:'',labels_column:'',scale:'linear'});
  assert.equal(added.output.view_guid,viewGuid);
  assert.deepEqual(added.output.series,[]);
  assert.equal(added.output.fields_total,7);
  assert.equal(added.output.fields_truncated,false);
  assert.deepEqual(added.output.fields.map(({name,can_x,can_labels})=>[name,can_x,can_labels]),[
    ['Step',true,true],['Value',true,true],['Upper',true,true],['Day',true,true],
    ['City',false,true],['Flag',false,true],['Variant',false,false],
  ]);
  assert.equal(added.output.created,true);
  assert.equal(added.output.package_saved,false);
  assert.equal(f.atScenario(),true);
});

test('configure confirms the order and rendering of all 14 series including duplicates and empty names',async()=>{
  const f=chartFixture();
  const types=findStudioOp('dock_visualizer_chart').tool.inputSchema.properties.series_add.items.properties.type.enum;
  const series_add=types.map(type=>({
    y:'Value',type,name:type==='line'?'':type,color_field:'Upper',
    ...(['area_range','area_spline_range','waterfall','error_bar','column_range'].includes(type)?{y_max:'Upper'}:{}),
    ...(type==='bubble'?{size_field:'Upper'}:{}),
  }));
  const r=await f.run({series_add,x:{column:'Step',labels_column:'City'},series_move:{from_index:13,to_index:0}});
  assert.equal(r.status,'SUCCEEDED',JSON.stringify(r));
  assert.deepEqual(r.output.series.map(row=>row.type),['heatmap',...types.slice(0,-1)]);
  assert.equal(r.output.series[1].name,'');
  assert.equal(r.output.series.find(row=>row.type==='area_range')?.trace_count,2);
  assert.equal(r.output.series.find(row=>row.type==='bubble')?.size_field,'Upper');
  assert.ok(r.output.series.every(row=>row.point_count>0 && row.color_field==='Upper'));
  assert.deepEqual(r.output.series[0].sample_points,[
    {x:1,y:20,z:5},{x:2,y:20,z:6},{x:3,y:20,z:7},
  ]);
  assert.equal(r.output.x.labels_column,'City');

  const refused=await f.run({x:{column:'Day'}});
  assert.equal(refused.error?.code,'CHART_HEATMAP_DATETIME_UNSUPPORTED');
  assert.equal(refused.effect_possible,false);
  assert.equal(f.atScenario(),true);

  const changed=await f.run({
    series_update:[{index:0,type:'line',y:null},{index:1,name:'second'}],series_delete:[2],
    x:{column:'Day'},horizontal:true,
  });
  assert.equal(changed.status,'SUCCEEDED',JSON.stringify(changed));
  assert.equal(changed.output.series[0].y,'');
  assert.equal(changed.output.series[0].trace_count,0);
  assert.equal(changed.output.series[1].name,'second');
  assert.equal(changed.output.series.length,13);
  assert.deepEqual(changed.output.x,{column:'Day',labels_column:'City',scale:'datetime'});
  assert.equal(changed.output.horizontal,true);
  assert.ok(f.events.indexOf('apply-series')<f.events.lastIndexOf('apply-axes'));

  const emptied=await f.run({series_delete:'all',x:{column:null}});
  assert.equal(emptied.status,'SUCCEEDED',JSON.stringify(emptied));
  assert.deepEqual(emptied.output.series,[]);
  assert.equal(emptied.output.x.column,'');
  assert.equal(emptied.output.x.labels_column,'City');
  assert.equal(emptied.output.view_guid,viewGuid);
  assert.equal(emptied.output.created,false);
  assert.equal(f.atScenario(),true);
});

test('heatmap reports points from a flat Plotly trace',async()=>{
  const f=chartFixture({heatmapZ:[5,6,7]});
  const result=await f.run({series_add:[{y:'Value',type:'heatmap'}]});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const [heatmap]=result.output.series;
  assert.equal(heatmap.point_count,3);
  assert.deepEqual(heatmap.sample_points,[{x:1,y:20,z:5},{x:2,y:30,z:6},{x:3,y:40,z:7}]);
});

test('series edits wait for chart redraw masks before editing links and applying',async()=>{
  const f=chartFixture({maskSeriesEdits:true});
  const added=await f.run({series_add:[{y:'Value',type:'heatmap'}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));

  const changed=await f.run({series_update:[{index:0,type:'line',y:null,name:'renamed'}]});
  assert.equal(changed.status,'SUCCEEDED',JSON.stringify(changed));
  assert.equal(changed.output.series[0].y,'');
  assert.equal(changed.output.series[0].name,'renamed');
  assert.deepEqual(f.events.filter(event=>event.startsWith('redraw:')),['redraw:set_link','redraw:apply_enabled']);

  const unchanged=await f.run({series_update:[{index:0,type:'line'}]});
  assert.equal(unchanged.status,'SUCCEEDED',JSON.stringify(unchanged));
  assert.equal(f.events.filter(event=>event==='apply-series').length,2);
});

test('delete finds the check column for a series with an empty name',async()=>{
  const f=chartFixture();
  const added=await f.run({series_add:[{y:'Value',name:''},{y:'Step',name:'keep'}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));

  const deleted=await f.run({series_delete:[0]});
  assert.equal(deleted.status,'SUCCEEDED',JSON.stringify(deleted));
  assert.deepEqual(deleted.output.series.map(row=>row.name),['keep']);
});

test('delete can apply with the disabled series options panel masked',async()=>{
  const f=chartFixture({maskDeletedPanel:true});
  const added=await f.run({series_add:[{y:'Value'}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));

  const deleted=await f.run({series_delete:'all'});
  assert.equal(deleted.status,'SUCCEEDED',JSON.stringify(deleted));
  assert.deepEqual(deleted.output.series,[]);
  assert.equal(f.atScenario(),true);
});

test('delete all and subsequent read accept the local series store with a stale total count',async()=>{
  const f=chartFixture({staleSeriesTotal:true});
  const added=await f.run({series_add:[{y:'Value'},{y:'Step'}],x:{column:'Step',labels_column:'City'}});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));

  for (const request of [{series_delete:'all'},{action:'read'}]) {
    const empty=await f.run(request);
    assert.equal(empty.status,'SUCCEEDED',JSON.stringify(empty));
    assert.deepEqual(empty.output.series,[]);
    assert.equal(empty.output.series_total,0);
    assert.equal(empty.output.series_truncated,false);
    assert.deepEqual(empty.output.x,added.output.x);
  }
});

test('adding a series reopens the menu once if the first click did not open it',async()=>{
  const f=chartFixture({missFirstAddClick:true});
  const result=await f.run({series_add:[{y:'Value'}]});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.series.map(row=>row.y),['Value']);
  assert.equal(f.events.filter(event=>event==='add-click').length,2);
});

test('CHART-296 adds an empty Y on a dtVariant-only output without a series menu',async()=>{
  const f=chartFixture({columns:[['Variant',6]]});
  for (const patch of [{y:null},{}]) {
    const result=await f.run({series_add:[patch]});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    const row=result.output.series.at(-1);
    assert.equal(row.y,'');
    assert.equal(row.point_count,0);
    assert.deepEqual(row.sample_points,[]);
  }
  assert.equal(f.events.filter(event=>event==='add-without-menu').length,2);
  assert.ok(!f.events.includes('series-menu'));
  for (const patch of [
    {y:'Variant'},{type:'area_range',y_max:'Variant'},{color_field:'Variant'},{type:'bubble',size_field:'Variant'},
  ]) {
    const result=await f.run({series_add:[patch]});
    assert.equal(result.error?.code,'VISUALIZER_FIELD_UNAVAILABLE');
    assert.equal(result.effect_possible,false);
  }
});

function assertDelivered(outcome) {
  const tool='dock_visualizer_chart';
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
  const result=compactActionResult(outcome);
  const reply={...actionReply(result,{userProfile:true}),structuredContent:result};
  const delivered=boundedUserToolReply(reply,{tool,operationId:result.operation_id});
  assert.notEqual(delivered.isError,true,delivered.content[0].text);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered))<=46_000);
}

test('chart receipts respect the exact UTF-8 budget in a clean VM',()=>{
  const field={name:'Поле😀',label:'値\ud800x\udc00'};
  const receipt={output:{fields:[field],series:[],x:{column:'',labels_column:''}}};
  const full={output:{
    ...receipt.output,fields_total:1,fields_truncated:false,series_total:0,series_truncated:false,
  }};
  const json=JSON.stringify(full);
  const budget=Buffer.byteLength(json,'utf8')+Buffer.byteLength(JSON.stringify({result:json}),'utf8');
  const bound=runInNewContext(`(${boundChartReceipt})`);
  assert.equal(JSON.stringify(bound(receipt,budget)),json);
  assert.equal(bound(receipt,budget-1).output.fields_truncated,true);
});

test('wide chart read and configure receipts retain bound fields within the MCP budget',async()=>{
  const columns=Array.from({length:240},(_,i)=>[`NumericColumn_${i}`,4]);
  const f=chartFixture({columns});
  const bound=columns.slice(-6).map(([name])=>name);
  const [column,labels_column,y,y_max,color_field,size_field]=bound;
  assertDelivered(await f.run({
    x:{column,labels_column},
    series_add:[{type:'area_range',y,y_max,color_field},{type:'bubble',y,size_field}],
  }));
  for (const request of [{action:'read'},{horizontal:true}]) {
    const result=await f.run(request);
    assertDelivered(result);
    assert.equal(result.output.fields_total,240);
    assert.equal(result.output.fields_truncated,true);
    const names=result.output.fields.map(field=>field.name);
    assert.ok(names.length<240);
    assert.deepEqual(names.slice(0,bound.length),bound);
    assert.deepEqual(names.slice(bound.length),columns.slice(0,names.length-bound.length).map(([name])=>name));
    if (request.horizontal) assert.equal(result.output.horizontal,true);
  }
});

test('oversized series lists deliver a verified ordered prefix on configure and read',async()=>{
  const columns=Array.from({length:240},(_,i)=>[`Столбец ${i} `.padEnd(160,'Д'),4]);
  const [y,y_max,color_field]=columns.slice(-3).map(([name])=>name);
  const series_add=Array.from({length:20},(_,i)=>({
    name:`Серия ${i} `.padEnd(160,'С'),type:'area_range',y,y_max,color_field,
  }));
  const f=chartFixture({columns});
  const op=findStudioOp('dock_visualizer_chart');
  const args=f.request({series_add});
  const {browserTask}=op.prepare(args,f.workspaceContext);
  const task={...browserTask,operationId:args.operation_id,deadline:Date.now()+10_000};
  const setup=await f.execute('async page=>'+op.browserCode(task));
  assert.equal(setup.status,'SUCCEEDED',JSON.stringify(setup.error));
  for (const request of [{action:'configure',horizontal:true},{action:'read'}]) {
    const result=await f.run(request);
    assertDelivered(result);
    assert.equal(result.output.horizontal,true);
    assert.equal(result.output.series_total,20);
    assert.equal(result.output.series_truncated,true);
    const {series}=result.output;
    assert.ok(series.length>0 && series.length<20);
    assert.deepEqual(series.map(({index,name})=>[index,name]),
      series_add.slice(0,series.length).map(({name},index)=>[index,name]));
    assert.ok(series.every(row=>row.sample_points.length===0));
    assert.deepEqual(result.output.fields,[]);
    assert.equal(result.output.fields_total,240);
    assert.equal(result.output.fields_truncated,true);
  }
});

test('long chart samples fit the MCP budget without dropping series or point counts',async()=>{
  const long='Ж😀"\\\u0000'.repeat(100);
  const points=Array(8).fill(long);
  const f=chartFixture({rowCount:points.length,tracePoints:points});
  const series_add=Array.from({length:20},()=>({y:'Value',name:long.slice(0,200)}));
  const op=findStudioOp('dock_visualizer_chart');
  const args=f.request({series_add,return_to_scenario:false});
  const {browserTask}=op.prepare(args,f.workspaceContext);
  const task={...browserTask,operationId:args.operation_id,deadline:Date.now()+10_000};
  const result=await f.execute('async page=>'+op.browserCode(task));
  assertDelivered(result);
  assert.equal(result.output.series.length,20);
  assert.equal(result.output.series_total,20);
  assert.equal(result.output.series_truncated,false);
  assert.ok(result.output.series.every(row=>row.point_count===8 && row.name===series_add[0].name));
  assert.ok(result.output.series.some(row=>row.sample_points.length<row.point_count));
  assert.deepEqual(await f.execute(op.verifyCode(task)),result);
});

test('preflight rejects invalid roles, indexes and extra bindings before adding a chart',async()=>{
  const f=chartFixture();
  for (const [args,code] of [
    [{x:{column:'City'}},'VISUALIZER_FIELD_UNAVAILABLE'],
    [{series_add:[{y:'City'}]},'VISUALIZER_FIELD_UNAVAILABLE'],
    [{series_update:[{index:0,y:'Value'}]},'CHART_SERIES_OUT_OF_RANGE'],
    [{series_move:{from_index:0,to_index:1}},'CHART_SERIES_OUT_OF_RANGE'],
    [{series_delete:[0]},'CHART_SERIES_OUT_OF_RANGE'],
    [{series_add:[{y:'Value',type:'line',y_max:'Upper'}]},'CHART_EXTRA_FIELD_UNSUPPORTED'],
  ]) {
    const result=await f.run(args);
    assert.equal(result.error?.code,code,JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.atScenario(),true);
  }
  assert.ok(!f.events.includes('created'));
  await assert.rejects(f.run({series_add:[{y:123}]}),/permitted request shape/);
});

test('changing type preserves the saved Y max when its control becomes visible again',async()=>{
  const f=chartFixture();
  for (const patch of [
    {series_add:[{y:'Value',type:'area_range',y_max:'Upper'}]},
    {series_update:[{index:0,type:'line'}]},
  ]) {
    const result=await f.run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  }
  const restored=await f.run({series_update:[{index:0,type:'area_range'}]});
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.equal(restored.output.series[0].y_max,'Upper');
});

test('verifyCode recovers the completed operation without repeating creation or edits',async()=>{
  const f=chartFixture({rowCount:0});
  const op=findStudioOp('dock_visualizer_chart');
  const args=f.request({series_add:[{y:'Value'}]});
  const {browserTask}=op.prepare(args,f.workspaceContext);
  const task={...browserTask,operationId:args.operation_id,deadline:Date.now()+10_000};
  const result=await f.execute('async page=>'+op.browserCode(task));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.series[0].point_count,0);
  const before=f.events.slice();
  assert.deepEqual(await f.execute(op.verifyCode(task)),result);
  assert.deepEqual(f.events,before);
});

const portGuid='11111111-1111-1111-1111-111111111111';
const viewGuid='22222222-2222-2222-2222-222222222222';

function chartFixture({
  rowCount=3,heatmapZ=[[5,6,7]],maskSeriesEdits=false,maskDeletedPanel=false,staleSeriesTotal=false,
  missFirstAddClick=false,tracePoints,
  columns:fieldSpecs=[['Step',4],['Value',3],['Upper',3],['Day',2],['City',5],['Flag',1],['Variant',6]],
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,components,workspaceContext,makeStore}=ui;
  const scenario=controller.FController;
  const prefix='MF;TF-1', nodeTid=prefix+';Graph;Source', viewsTid=prefix+';ViewsForm';
  const events=[];
  let seq=0, operation=0;
  let realMouse=false;
  const el=(parent,tid,click,ext=null,tag='div')=>{
    const node=ui.addElement(parent,tag,{tid,ext});
    node.rect={x:20+seq++*28,y:40,width:24,height:24};
    if (click) node.click=click;
    return node;
  };
  const dom=el=>({el:{dom:el}});
  const graph=el(document.body,prefix+';ModelForm;cmpDiagram');
  const node=el(graph,nodeTid), output=el(graph,nodeTid+';Output_Data-0');
  const rows=fieldSpecs.map(([Name,DataType],Index)=>({
    data:{Name,DisplayName:Name,DataType,Index,AsX:false,AsLabels:false},
  }));
  const pkgSession={};
  const close=async()=>{};
  const columns={get_Count:()=>rows.length,getItem:index=>({
    get_Name:()=>rows[index].data.Name,get_DisplayName:()=>rows[index].data.DisplayName,
    get_DataType:()=>rows[index].data.DataType,dispose:close,
  }),dispose:close};
  const source={$S:pkgSession,get_RowCount:()=>rowCount,get_Columns:()=>columns,dispose:close};
  const sourceOutput={$S:pkgSession,QueryInterface:()=>source,dispose:close};
  const sock={Status:3};
  const nativeNode={FGuid:'source',FCell:{},data:{Status:4}};
  const nativePort={FGuid:portGuid,parent:nativeNode,FCell:{parent:nativeNode.FCell},FType:1,
    data:{$S:pkgSession,Socket:sock,get_Output:()=>sourceOutput}};
  nativeNode.FPorts=[{FCollection:[nativePort]}];
  scenario.FDiagram={FNodes:{FCollection:[nativeNode]},TestIdentifier:{GetId:()=>nodeTid+';Output_Data-0'},
    FmxGraph:{container:graph,getSelectionCells:()=>[nativeNode.FCell],
      view:{getState:cell=>({shape:{node:cell===nativeNode.FCell?node:output}})}}};
  const root=el(document.body,viewsTid);
  root.remove();
  const panel=el(root,viewsTid+';cntPorts;'+portGuid);
  const chartRoot=el(root,viewsTid+';ChartView');
  chartRoot.remove();
  let redrawMask;
  const beginRedraw=()=>{
    redrawMask=el(chartRoot,null);
    redrawMask.className='x-mask';
  };
  class ViewsForm {}
  class ChartViewVendor {}
  class ChartView {}
  const base=Object.assign(new ChartView(),{
    FStatus:4,FView:dom(chartRoot),FGridColumnsController:{GridColumnsStore:makeStore(rows)},
    FParametresLinks:{XDataColumnName:'',LabelsColumnName:''},FParametres:{Data:{Inverted:false}},
    FSeries:{Store:makeStore([])},
  });
  let series=[], scale=0, vendorSelected=[];
  const vendor=el(root,viewsTid+';colVendors_Визуализаторы>Табличное_представление>Диаграмма;TreeText',
    ()=>{vendorSelected=[{data:{text:'Диаграмма',vendor:true}}];});
  const nativePanel=dom(panel);
  const views=Object.assign(new ViewsForm(),{
    FView:dom(root),FModelNode:nativeNode.data,FPortList:{[portGuid]:{Type:0,Panel:nativePanel}},
    FViewDescList:{},FCardsContextMenu:{},Items:{pnlVendors:{...dom(vendor),getSelectionModel:()=>({
      getSelection:()=>vendorSelected,
    })}},
  });
  el(graph,nodeTid+';Visualizers',()=>{
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:'source',FModelNode:nativeNode.data};
  });
  const crumbTid='MF;SourceBreadcrumb';
  el(document.body,crumbTid,()=>{
    views.FActiveViewGuid=null;
    chartRoot.remove();
    root.remove();
    document.body.appendChild(graph);
    controller.FController=scenario;
    controller.Node.data.node=workflow;
  },{_node:{data:{node:workflow}}});
  for (const ref of [workspaceContext.studioWorkspace.metadata.workflowRef,
    workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref])
    ref.navigation_path=[{tid:crumbTid,label:'Сценарий'}];

  el(panel,viewsTid+';ViewerAddCard',()=>{
    const card=el(panel,viewsTid+';ViewerCard',()=>{
      views.FActiveViewGuid=viewGuid;
      root.appendChild(chartRoot);
    });
    views.FViewDescList[viewGuid]={PortPanel:nativePanel,Vendor:new ChartViewVendor(),ViewerCard:{FView:dom(card)},BaseView:base};
    events.push('created');
  });

  const plot=el(chartRoot,viewsTid+';ChartView;plot');
  const emptyLinks=()=>({YDataColumnName:'',YHighDataColumnName:'',YColorDataColumnName:'',BubbleDataColumnName:''});
  let lastSeriesCount=0;
  const rerender=()=>{
    const totalCount=staleSeriesTotal?Math.max(lastSeriesCount,series.length):series.length;
    base.FSeries.Store=makeStore(series,{totalCount});
    lastSeriesCount=series.length;
    const traces=[], owners=[];
    const horizontal=base.FParametres.Data.Inverted;
    for (const row of series) {
      if (!row.data.SerieLinks.YDataColumnName || !rowCount) continue;
      const type=row.data.Type;
      const range=type===4 || type===6;
      const kind=type===3||type===12?'bar':type===9?'waterfall':type===13?'heatmap':'scatter';
      for (let i=0;i<(range?2:1);i++) {
        const trace={uid:String(traces.length),type:kind,visible:true,
          x:tracePoints??(horizontal?[20,30,40]:[1,2,3]),y:tracePoints??(horizontal?[1,2,3]:[20,30,40])};
        if (range) trace.fill=i?'tonexty':'none';
        if (type===10) Object.assign(trace,{mode:'none',error_x:{},error_y:{}});
        if (type===12) trace.base=[10,20,30];
        if (type===13) trace.z=heatmapZ;
        if (horizontal) trace.orientation='h';
        traces.push(trace);
        owners.push(row);
      }
    }
    plot._fullData=traces;
    const axis={type:['linear','log','date'][scale],
      ticktext:base.FParametresLinks.LabelsColumnName?['A','B','C']:[]};
    plot._fullLayout={[horizontal?'yaxis':'xaxis']:axis};
    plot.querySelectorAll=selector=>traces.filter(trace=>selector.includes('.'+trace.type+'layer')).map(trace=>({
      classList:{contains:cls=>cls==='trace'+trace.uid},querySelector:()=>({}),
    }));
    base.FChart={View:dom(plot),FSeriesControler:{GetSerieByTraceIndex:i=>owners[i]}};
  };
  rerender();
  el(chartRoot,viewsTid+';ChartView;btnInvert',()=>{
    base.FParametres.Data.Inverted=!base.FParametres.Data.Inverted;rerender();
  },{});

  function openEditor(axes) {
    const kind=axes?'AxesEditor':'SeriesEditor';
    const modalTid=viewsTid+';ChartView;ModalWindow_'+kind;
    const dialog=el(document.body,modalTid,null,{modal:true});
    dialog.className='x-window';
    const apply=el(dialog,modalTid+';btnApply',()=>{
      assert.ok(!applyCmp.disabled);
      if (axes) {
        base.FParametresLinks=links;
        scale=axisType;
      } else series=draft.filter(row=>!row.data.Deleted);
      events.push(axes?'apply-axes':'apply-series');
      rerender();
      dialog.remove();
    },{disabled:true});
    const applyCmp=components.get(apply.id);
    const dirty=()=>{applyCmp.disabled=false;};
    el(dialog,modalTid+';btnCancel',()=>dialog.remove(),{});
    base['F'+kind]={View:dom(dialog),FModalWindowContent:{}};

    const numeric=rows.filter(row=>row.data.DataType>=2&&row.data.DataType<=4);
    const enumRows=n=>Array.from({length:n},(_,Value)=>({data:{Value}}));
    const input=(suffix,read,set,options=[])=>el(dialog,modalTid+';'+suffix,null,{
      getValue:read,setValue(value){set(value);dirty();},fireEvent(){},getStore:()=>({getRange:()=>options}),
    });
    const link=(suffix,read,set,options)=>{
      input(suffix+';cbxColumn',read,set,options);
      el(dialog,modalTid+';'+suffix+';btnDelete',()=>{
        assert.ok(realMouse,'Clearing a link requires a mouse gesture');
        set('');dirty();
      },{});
    };
    const links={...base.FParametresLinks};
    let axisType=scale;
    const draft=structuredClone(series);
    let selected=draft[0];
    if (axes) {
      input('cbxAxisType',()=>axisType,value=>{axisType=value;},enumRows(3));
      link('LinkEditor',()=>links.XDataColumnName,value=>{
        links.XDataColumnName=value;
        if (value==='Day') axisType=2;
      },numeric);
      link('LinkEditor-1',()=>links.LabelsColumnName,value=>{links.LabelsColumnName=value;},rows);
      return;
    }
    const optionsPanel=el(dialog,modalTid+';pnlSerieOptions');
    const gridRows=new Map();
    const addCheck=record=>{
      const cellTid=record.data.Name?modalTid+';colDeleted_'+record.data.Name:null;
      const cell=el(dialog,cellTid,null,null,'td');
      cell.setAttribute('data-columnid','colDeleted');
      const check=el(cell,null,()=>{
        assert.ok(realMouse,'Deleting a row requires a mouse gesture');
        record.data.Deleted=true;dirty();
        if (maskDeletedPanel && record===selected) el(optionsPanel,null).className='x-mask';
      });
      check.className='x-grid-checkcolumn';
      gridRows.set(record,{querySelector:selector=>{
        const [cellSelector,checkSelector]=selector.split(' ');
        const matches=cellSelector==='td[data-tid*=";colDeleted_"]'?Boolean(cellTid):cell.matches(cellSelector);
        return matches && check.matches(checkSelector)?check:null;
      }});
    };
    draft.forEach(addCheck);
    el(dialog,modalTid+';grdSeries',null,{
      getStore:()=>makeStore(draft),getSelectionModel:()=>({
        select:index=>{selected=draft[index];},getSelection:()=>selected?[selected]:[],
      }),
      getView:()=>({getNode:record=>gridRows.get(record)}),
    });
    const addRow=(Name,YDataColumnName)=>{
      const row={data:{Name,Type:0,SerieLinks:{...emptyLinks(),YDataColumnName}}};
      draft.push(row);
      addCheck(row);
      dirty();
    };
    const add=el(dialog,modalTid+';btnAddSerie',()=>{
      if (!numeric.length) {
        events.push('add-without-menu');
        addRow('Серия','');
        return;
      }
      if (missFirstAddClick) {
        const first=!events.includes('add-click');
        events.push('add-click');
        if (first) return;
      }
      const menu=el(document.body,null);
      menu.className='x-menu';
      events.push('series-menu');
      const items=numeric.map(({data:{Name}})=>{
        const item=el(menu,null,()=>{
          addRow(Name,Name);
          menu.remove();
        });
        return {text:Name,el:{dom:item}};
      });
      components.get(add.id).menu={el:{dom:menu},items:{items}};
    },{menu:numeric.length?{}:null});
    for (const [suffix,delta] of [['btnMoveUp',-1],['btnMoveDown',1]]) {
      el(dialog,modalTid+';'+suffix,()=>{
        const i=draft.indexOf(selected);
        draft.splice(i+delta,0,draft.splice(i,1)[0]);dirty();
      },{});
    }
    input('cbxSerieType',()=>selected?.data.Type,value=>{
      if (maskSeriesEdits && selected.data.Type===13) beginRedraw();
      selected.data.Type=value;
    },enumRows(14));
    input('edtSerieTitle',()=>selected?.data.Name,value=>{
      if (maskSeriesEdits) beginRedraw();
      selected.data.Name=value;
    });
    for (const [i,key] of Object.keys(emptyLinks()).entries()) {
      link('LinkEditor-'+(i+2),()=>selected?.data.SerieLinks[key],value=>{selected.data.SerieLinks[key]=value;},numeric);
    }
  }
  el(chartRoot,viewsTid+';ChartView;btnAxesOptions',()=>openEditor(true),{});
  el(chartRoot,viewsTid+';ChartView;btnSeriesOptions',()=>openEditor(false),{});
  let observedStep, waited=0, menuWait=0;
  const clock={Date:class extends Date {
    static now() {return Date.now()+menuWait;}
  }};
  const page={
    evaluate:async code=>{
      observedStep=code.match(/"step":"([a-z_]+)"/)?.[1];
      return structuredClone(await runInNewContext(code,globals));
    },
    waitForTimeout:async ms=>{
      if (redrawMask) {
        redrawMask.remove();
        redrawMask=undefined;
        events.push('redraw:'+observedStep);
        return;
      }
      if (missFirstAddClick && observedStep==='series_choice' && menuWait<2500) {
        menuWait+=ms;
        return;
      }
      if (observedStep!=='render' || waited++>10) throw Error('Fixture unexpectedly waited');
    },
    mouse:{click:async(x,y)=>{
      realMouse=true;
      try { await document.elementFromPoint(x,y).click(); } finally { realMouse=false; }
    }},
  };
  const execute=async code=>structuredClone(await runInNewContext(code,clock)(page));
  const runtime=createActionRuntime({
    ...workspaceContext,pinned:{actions:new Map(),selectors:new Map()},execute,
  });
  const request=patch=>({
    action:'configure',operation_id:'chart-'+(++operation),document_id:globals.__loginomDockPreparationV1.id,
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch,
  });
  return {events,workspaceContext,execute,request,atScenario:()=>controller.FController===scenario,
    run:patch=>runtime.runStudioOp(findStudioOp('dock_visualizer_chart'),request(patch))};
}
