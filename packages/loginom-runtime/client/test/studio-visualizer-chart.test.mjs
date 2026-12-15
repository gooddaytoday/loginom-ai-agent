import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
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

function chartFixture({rowCount=3}={}) {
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
  const rows=[
    ['Step',4],['Value',3],['Upper',3],['Day',2],['City',5],['Flag',1],
  ].map(([Name,DataType],Index)=>({data:{Name,DisplayName:Name,DataType,Index}}));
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
  const rerender=()=>{
    base.FSeries.Store=makeStore(series);
    const traces=[], owners=[];
    const horizontal=base.FParametres.Data.Inverted;
    for (const row of series) {
      if (!row.data.SerieLinks.YDataColumnName || !rowCount) continue;
      const type=row.data.Type;
      const range=type===4 || type===6;
      const kind=type===3||type===12?'bar':type===9?'waterfall':type===13?'heatmap':'scatter';
      for (let i=0;i<(range?2:1);i++) {
        const trace={uid:String(traces.length),type:kind,visible:true,
          x:horizontal?[20,30,40]:[1,2,3],y:horizontal?[1,2,3]:[20,30,40]};
        if (range) trace.fill=i?'tonexty':'none';
        if (type===10) Object.assign(trace,{mode:'none',error_x:{},error_y:{}});
        if (type===12) trace.base=[10,20,30];
        if (type===13) trace.z=[[5,6,7]];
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
    const checks=new Map();
    const addCheck=record=>{
      const check=el(dialog,null,()=>{
        assert.ok(realMouse,'Deleting a row requires a mouse gesture');
        record.data.Deleted=true;dirty();
      });
      checks.set(record,check);
    };
    draft.forEach(addCheck);
    el(dialog,modalTid+';grdSeries',null,{
      getStore:()=>makeStore(draft),getSelectionModel:()=>({
        select:index=>{selected=draft[index];},getSelection:()=>selected?[selected]:[],
      }),
      getView:()=>({getNode:record=>({querySelector:()=>checks.get(record)})}),
    });
    const add=el(dialog,modalTid+';btnAddSerie',()=>{
      const menu=el(document.body,null);
      menu.className='x-menu';
      const items=numeric.map(({data:{Name}})=>{
        const item=el(menu,null,()=>{
          const row={data:{Name,Type:0,SerieLinks:{...emptyLinks(),YDataColumnName:Name}}};
          draft.push(row);
          addCheck(row);
          dirty();
          menu.remove();
        });
        return {text:Name,el:{dom:item}};
      });
      components.get(add.id).menu={el:{dom:menu},items:{items}};
    },{});
    for (const [suffix,delta] of [['btnMoveUp',-1],['btnMoveDown',1]]) {
      el(dialog,modalTid+';'+suffix,()=>{
        const i=draft.indexOf(selected);
        draft.splice(i+delta,0,draft.splice(i,1)[0]);dirty();
      },{});
    }
    input('cbxSerieType',()=>selected?.data.Type,value=>{selected.data.Type=value;},enumRows(14));
    input('edtSerieTitle',()=>selected?.data.Name,value=>{selected.data.Name=value;});
    for (const [i,key] of Object.keys(emptyLinks()).entries()) {
      link('LinkEditor-'+(i+2),()=>selected?.data.SerieLinks[key],value=>{selected.data.SerieLinks[key]=value;},numeric);
    }
  }
  el(chartRoot,viewsTid+';ChartView;btnAxesOptions',()=>openEditor(true),{});
  el(chartRoot,viewsTid+';ChartView;btnSeriesOptions',()=>openEditor(false),{});
  let observedStep, waited=0;
  const page={
    evaluate:async code=>{
      observedStep=code.match(/"step":"([a-z_]+)"/)?.[1];
      return structuredClone(await runInNewContext(code,globals));
    },
    waitForTimeout:async()=>{
      if (observedStep!=='render' || waited++>10) throw Error('Fixture unexpectedly waited');
    },
    mouse:{click:async(x,y)=>{
      realMouse=true;
      try { await document.elementFromPoint(x,y).click(); } finally { realMouse=false; }
    }},
  };
  const execute=async code=>structuredClone(await runInNewContext(code)(page));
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
