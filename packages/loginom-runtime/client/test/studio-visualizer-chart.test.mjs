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

test('chart inventory waits for the switch from the scenario to ViewsForm',async()=>{
  const f=chartFixture({deferViewsForm:true});
  const absent=await f.run({action:'read'});
  assert.equal(absent.error?.code,'VISUALIZER_CARD_NOT_FOUND',JSON.stringify(absent.error));
  assert.equal(absent.cleanup_complete,true);
  assert.equal(f.atScenario(),true);
  const result=await f.run({action:'read',create_if_missing:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(f.atScenario(),true);
});

test('a viewport request on an empty chart is refused before creating a card',async()=>{
  const f=chartFixture();
  const result=await f.run({viewport:{drag_mode:'pan'}});
  assert.equal(result.error?.code,'CHART_VIEWPORT_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.events,[]);
});

test('legend toggles the requested series across range traces and duplicates',async()=>{
  const f=chartFixture();
  const added=await f.run({series_add:[
    {type:'area_range',name:'Same',y:'Value',y_max:'Upper'}, {type:'line',name:'Same',y:'Upper'},
  ]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added.error));
  const hidden=await f.run({series_update:[{index:1,visible:false}]});
  assert.deepEqual(hidden.output.series?.map(row=>row.visible),[true,false]);
  const all=await f.run({series_update:[{index:0,visible:false}]});
  assert.deepEqual(all.output.series?.map(row=>row.visible),[false,false]);
  const show=await f.run({series_update:[{index:1,visible:true}],series_move:{from_index:1,to_index:'back'}});
  assert.deepEqual(show.output.series?.map(row=>[row.type,row.visible]),[['line',true],['area_range',false]]);
  const front=await f.run({series_move:{from_index:0,to_index:'front'}});
  assert.deepEqual(front.output.series?.map(row=>row.type),['area_range','line']);
  const refused=await f.run({options:{legend:'none'},series_update:[{index:0,visible:true}]});
  assert.equal(refused.error?.code,'CHART_OPTIONS_CONFLICT');
  assert.equal(refused.effect_possible,false);
});

test('viewport zooms, pans, resets, and keeps the selected area on reopen',async()=>{
  const f=chartFixture();
  const configure=async viewport=>{
    const result=await f.run({viewport});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    return result.output.viewport;
  };
  await f.run({series_add:[{y:'Value'},{y:'Upper',axis:'right'}]});
  const baseline=(await f.run({action:'read'})).output.viewport;
  const zoomed=await configure({zoom_action:'zoom_in'});
  assert.deepEqual(zoomed.x_range,[2.5,7.5]);
  assert.deepEqual(zoomed.right_range,[10,30]);
  assert.deepEqual((await configure({zoom_action:'zoom_out'})).x_range,baseline.x_range);
  const xOnly=await configure({box_zoom:{x0:0.25,x1:0.75}});
  assert.deepEqual(xOnly.x_range,[2.5,7.5]);
  assert.deepEqual(xOnly.left_range,baseline.left_range);
  const yOnly=await configure({box_zoom:{y0:0.25,y1:0.75}});
  assert.deepEqual(yOnly.x_range,xOnly.x_range);
  assert.deepEqual(yOnly.left_range,[5,15]);
  assert.deepEqual(yOnly.right_range,[10,30]);
  const box=await configure({box_zoom:{x0:0.25,x1:0.75,y0:0.25,y1:0.75}});
  assert.deepEqual(box.x_range,[3.75,6.25]);
  assert.deepEqual(box.left_range,[7.5,12.5]);
  const pan=await configure({pan:{dx:0.5,dy:-0.5}});
  assert.equal(pan.drag_mode,'pan');
  assert.deepEqual(pan.x_range,[5,7.5]);
  assert.deepEqual((await f.run({action:'read'})).output.viewport,pan);
  const resetY=await configure({zoom_action:'reset_y'});
  assert.deepEqual(resetY.x_range,pan.x_range);
  assert.deepEqual(resetY.left_range,baseline.left_range);
  assert.deepEqual(resetY.right_range,baseline.right_range);
  assert.equal((await configure({drag_mode:'zoom'})).drag_mode,'zoom');
  assert.deepEqual(await configure({zoom_action:'reset_all'}),baseline);
});

test('a box zoom with a subpixel edge is refused before editing the chart',async()=>{
  const f=chartFixture();
  const baseline=await f.run({series_add:[{y:'Value'}],viewport:{drag_mode:'pan'}});
  assert.equal(baseline.status,'SUCCEEDED',JSON.stringify(baseline.error));
  assert.equal(baseline.output.viewport.drag_mode,'pan');
  for (const box_zoom of [{x0:0.5,x1:0.5004},{x0:0.25,x1:0.75,y0:0.5,y1:0.5004}]) {
    const result=await f.run({options:{title:'Keep original'},viewport:{box_zoom}});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
  }
  const read=await f.run({action:'read'});
  assert.equal(read.output.options.title,baseline.output.options.title);
  assert.deepEqual(read.output.viewport,baseline.output.viewport);
});

test('horizontal chart reads the category and value ranges from their rotated axes',async()=>{
  const f=chartFixture();
  const added=await f.run({horizontal:true,series_add:[{y:'Value'},{y:'Upper',axis:'right'}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added.error));
  const read=await f.run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read.error));
  assert.deepEqual(read.output.viewport,{
    drag_mode:'zoom',x_range:[0,10],left_range:[0,20],right_range:[0,40],
    x_autorange:true,left_autorange:true,right_autorange:true,
  });
});

test('horizontal chart resets value axes and confirms gestures along the screen axes',async()=>{
  const f=chartFixture();
  const added=await f.run({
    horizontal:true,series_add:[{y:'Value'},{y:'Upper',axis:'right'}],viewport:{zoom_action:'zoom_in'},
  });
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added.error));
  const reset=await f.run({viewport:{zoom_action:'reset_y'}});
  assert.equal(reset.status,'SUCCEEDED',JSON.stringify(reset.error));
  assert.deepEqual(reset.output.viewport,{
    drag_mode:'zoom',x_range:[2.5,7.5],left_range:[0,20],right_range:[0,40],
    x_autorange:false,left_autorange:true,right_autorange:true,
  });
  const box=await f.run({viewport:{box_zoom:{x0:0.25,x1:0.75}}});
  assert.equal(box.status,'SUCCEEDED',JSON.stringify(box.error));
  assert.deepEqual(box.output.viewport,{
    drag_mode:'zoom',x_range:[2.5,7.5],left_range:[5,15],right_range:[10,30],
    x_autorange:false,left_autorange:false,right_autorange:false,
  });
  const pan=await f.run({viewport:{pan:{dy:0.5}}});
  assert.equal(pan.status,'SUCCEEDED',JSON.stringify(pan.error));
  assert.deepEqual(pan.output.viewport,{...box.output.viewport,drag_mode:'pan',x_range:[5,10]});
});

test('navigator drags each handle and translates the selected interval',async()=>{
  const f=chartFixture();
  await f.run({series_add:[{y:'Value'}],options:{navigator:true}});
  for (const [navigator,range] of [
    [{left:0.2},[2,10]],[{right:0.6},[2,6]],[{shift:0.6},[4,8]],[{left:0.85,right:0.98},[8.5,9.8]],
  ]) {
    const result=await f.run({viewport:{navigator}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.deepEqual(result.output.viewport.x_range.map(value=>Number(value.toFixed(5))),range);
  }
  const rejected=await f.run({horizontal:true,viewport:{navigator:{left:0.1}}});
  assert.equal(rejected.error?.code,'CHART_OPTIONS_CONFLICT');
  assert.equal(rejected.effect_possible,false);
});

test('invalid viewport combinations and disabled controls make no chart edits',async()=>{
  const f=chartFixture({viewportDisabled:true});
  await f.run({series_add:[{y:'Value'}]});
  for (const viewport of [
    {drag_mode:'pan',box_zoom:{x0:0.2,x1:0.5}},{drag_mode:'zoom',pan:{dy:0.4}},
    {box_zoom:{x0:0.2}},{box_zoom:{x0:0.5,x1:0.2}},{pan:{dx:0}},{navigator:{left:0.2}},
  ]) {
    const result=await f.run({options:{title:'Keep original'},viewport});
    assert.equal(result.error?.code,'CHART_OPTIONS_CONFLICT');
    assert.equal(result.effect_possible,false);
  }
  for (const viewport of [{zoom_action:'zoom_in'},{drag_mode:'pan'}]) {
    const result=await f.run({options:{title:'Keep original'},viewport});
    assert.equal(result.error?.code,'CHART_VIEWPORT_UNAVAILABLE');
    assert.equal(result.effect_possible,false);
  }
  assert.equal((await f.run({action:'read'})).output.options.title,'');
});

test('fields panel searches and sorts its chained store while keeping the complete source inventory',async()=>{
  const f=chartFixture();
  const panel=async fields_panel=>{
    const result=await f.run({fields_panel});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
    assert.equal(result.output.fields.length,7);
    assert.equal(result.output.fields.at(-1).data_type,'dtVariant');
    return result.output.fields_panel;
  };
  const filtered=await panel({search:'val'});
  assert.deepEqual(filtered.visible_field_names,['Value']);
  assert.deepEqual((await f.run({action:'read'})).output.fields_panel,filtered);
  assert.deepEqual((await panel({search:'no match'})).visible_field_names,[]);
  assert.deepEqual((await panel({search:''})).visible_field_names,
    ['Step','Value','Upper','Day','City','Flag']);
  assert.deepEqual(await panel({visible:false}),{
    visible:false,width:0,sort:'none',search:'',visible_field_names:[],
  });
  const refused=await f.run({fields_panel:{width:320}});
  assert.equal(refused.error?.code,'CHART_OPTIONS_CONFLICT');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual((await panel({visible:true,width:320,sort:'asc'})).visible_field_names,
    ['City','Day','Flag','Step','Upper','Value']);
  assert.deepEqual((await panel({sort:'desc'})).visible_field_names,
    ['Value','Upper','Step','Flag','Day','City']);
  assert.deepEqual(await panel({sort:'none'}),{
    visible:true,width:320,sort:'none',search:'',
    visible_field_names:['Step','Value','Upper','Day','City','Flag'],
  });
});

test('reading a hidden fields panel reports a numeric zero width',async()=>{
  const f=chartFixture();
  const hidden=await f.run({fields_panel:{visible:false}});
  assert.equal(hidden.status,'SUCCEEDED',JSON.stringify(hidden.error));
  assert.equal(hidden.output.fields_panel.width,0);
  const read=await f.run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read.error));
  assert.partialDeepStrictEqual(read.output.fields_panel,{visible:false,width:0});
});

test('bubble receipts expose negative and zero sizes and the rendered templates',async()=>{
  const templates={texttemplate:'%{customdata:%}<br>44.00',hovertemplate:'ж'.repeat(126)};
  const f=chartFixture({markerSizes:[null,0,1],templates});
  const result=await f.run({series_add:[{type:'bubble',y:'Value',size_field:'Upper'}]});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  const [bubble]=result.output.series;
  assert.deepEqual(bubble.sample_points.map(point=>point.size),[null,0,1]);
  assert.equal(bubble.text_template,templates.texttemplate);
  assert.equal(bubble.hover_template,'ж'.repeat(120));
});

test('receipt validation refuses mismatched viewport, panel and moved-series visibility',async()=>{
  const op=findStudioOp('dock_visualizer_chart');
  const f=chartFixture();
  await f.run({series_add:[{y:'Value'},{y:'Upper'}]});
  const patch={
    viewport:{drag_mode:'pan'},fields_panel:{width:320},
    series_update:[{index:0,visible:false}],series_move:{from_index:0,to_index:'front'},
  };
  const result=await f.run(patch);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  const {document_id,workflow_id,node_id,output_port}=result.output;
  const task={parameters:{...patch,document_id,workflow_id,node_id,output_port,return_to_scenario:true}};
  op.validateReceipt(task,result);
  for (const change of [
    output=>{output.viewport.drag_mode='zoom';},
    output=>{output.fields_panel.width=260;},
    output=>{output.series[1].visible=true;},
  ]) {
    const wrong=structuredClone(result);
    change(wrong.output);
    assert.throws(()=>op.validateReceipt(task,wrong),/differs/);
  }
});

test('configure returns axis settings and preserves the legacy X receipt',async()=>{
  const f=chartFixture();
  const x={column:'Step',labels_column:'City',scale:'linear'};
  const settings={title:'Шаг',show_grid:false,...x};
  const result=await f.run({axes:{x:settings}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.x,x);
  for (const [key,value] of Object.entries(settings)) assert.equal(result.output.axes.x[key],value);
  assert.ok(result.output.axes.left);
  assert.ok(result.output.axes.right);
  assert.equal(result.output.package_saved,false);
  assert.equal(f.atScenario(),true);
});

test('all axes preserve their own scale, bounds, grid, title and dynamics',async()=>{
  const f=chartFixture();
  const request={
    x:{column:'Day',labels_column:'City',title:'Дата',show_grid:false,scale:'datetime',user_range:true,
      min:'2026-03-01T10:00:00+03:00',max:'2026-03-02'},
    left:{title:'Слева',show_grid:false,scale:'linear',user_range:true,min:-3.5,max:29.25,dynamic_data:'percent'},
    right:{title:'Справа',show_grid:true,scale:'log',user_range:true,min:1,max:100,dynamic_data:'value'},
  };
  const axes={...request,x:{...request.x,min:'2026-03-01T07:00:00.000Z',max:'2026-03-02T00:00:00.000Z'}};
  for (const patch of [{axes:request},{action:'read'}]) {
    const result=await f.run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.axes,axes);
    assert.deepEqual(result.output.x,{column:'Day',labels_column:'City',scale:'datetime'});
  }
  const switched=await f.run({axes:{right:{dynamic_data:'percent'}}});
  assert.equal(switched.status,'SUCCEEDED',JSON.stringify(switched));
  axes.right={...axes.right,dynamic_data:'percent'};
  assert.deepEqual(switched.output.axes,axes);

  const adjusted=await f.run({axes:{left:{max:90},right:{title:'',user_range:false}}});
  assert.equal(adjusted.status,'SUCCEEDED',JSON.stringify(adjusted));
  assert.deepEqual(adjusted.output.axes,{...axes,left:{...axes.left,max:90},
    right:{...axes.right,title:'',user_range:false,min:null,max:null}});
});

test('switching X from linear to log clears its previous manual range',async()=>{
  const f=chartFixture();
  const before=await f.run({axes:{x:{user_range:true,min:1,max:10}}});
  assert.equal(before.status,'SUCCEEDED',JSON.stringify(before));
  assert.partialDeepStrictEqual(before.output.axes.x,{scale:'linear',user_range:true,min:1,max:10});

  const result=await f.run({axes:{x:{scale:'log'}}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output.axes.x,{scale:'log',user_range:false,min:null,max:null});
});

test('switching X between numbers and dates resets implicit bounds and validates explicit bounds',async()=>{
  const numeric={scale:'linear',user_range:true,min:1,max:10};
  const dates={user_range:true,min:'2026-03-01',max:'2026-03-02'};
  for (const [before,request,scale] of [
    [numeric,{x:{column:'Day'}},'datetime'],
    [numeric,{x:{scale:'datetime'}},'datetime'],
    [{...dates,scale:'datetime'},{axes:{x:{scale:'linear'}}},'linear'],
  ]) {
    const f=chartFixture();
    assert.equal((await f.run({axes:{x:before}})).status,'SUCCEEDED');
    const result=await f.run(request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output.axes.x,{scale,user_range:false,min:null,max:null});
  }

  const f=chartFixture();
  assert.equal((await f.run({axes:{x:numeric}})).status,'SUCCEEDED');
  for (const bounds of [{user_range:true},{min:dates.min},{min:1,max:10}]) {
    const result=await f.run({axes:{x:{scale:'datetime',...bounds}}});
    assert.equal(result.error?.code,'CHART_AXIS_RANGE_INVALID',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
  }
  const result=await f.run({axes:{x:{scale:'datetime',min:dates.min,max:dates.max}}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output.axes.x,{
    scale:'datetime',user_range:true,min:'2026-03-01T00:00:00.000Z',max:'2026-03-02T00:00:00.000Z',
  });
});

test('switching a manual right axis to datetime reapplies the explicit bounds',async()=>{
  const f=chartFixture();
  const before=await f.run({axes:{right:{scale:'linear',user_range:true,min:1,max:10}}});
  assert.equal(before.status,'SUCCEEDED',JSON.stringify(before));
  assert.partialDeepStrictEqual(before.output.axes.right,{scale:'linear',user_range:true,min:1,max:10});

  const right={scale:'datetime',user_range:true,min:'2026-03-01T00:00:00.000Z',max:'2026-03-02T00:00:00.000Z'};
  const result=await f.run({axes:{right}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output.axes.right,right);
});

test('range and axis input errors are rejected before creating a card or applying an editor',async()=>{
  const f=chartFixture();
  for (const left of [
    {user_range:true,min:1},
    {user_range:true,min:'2026-03-01',max:2},
    {scale:'datetime',user_range:true,min:'2026-02-30',max:'2026-03-01'},
    {scale:'datetime',user_range:true,min:1,max:2},
    {user_range:false,min:1,max:2},
    {min:1,max:2},
  ]) {
    const result=await f.run({axes:{left}});
    assert.equal(result.error?.code,'CHART_AXIS_RANGE_INVALID',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
  }
  await assert.rejects(f.run({axes:{x:{dynamic_data:'none'}}}),/unknown field dynamic_data/);
  await assert.rejects(f.run({x:{column:'Step'},axes:{x:{title:'Шаг'}}}),/either x or axes\.x/);
  assert.deepEqual(f.events,[]);
  assert.equal(f.atScenario(),true);
});

test('Chart rejects titles over 200 characters before opening Studio',async()=>{
  const f=chartFixture();
  const title='Ж'.repeat(201);
  for (const patch of [{options:{title}},...['x','left','right'].map(name=>({axes:{[name]:{title}}}))]) {
    await assert.rejects(f.run(patch),/title: string is too long/);
  }
  assert.deepEqual(f.events,[]);
  assert.equal(f.atScenario(),true);
});

test('series styling follows the selected row and resets color with the undo gesture',async()=>{
  const f=chartFixture();
  const style={axis:'right',color:'#1266AAA6',line_width:7,point_size:0,labels_style:'label_value',tooltip_style:'x_value'};
  const added=await f.run({series_add:[{y:'Step'},{y:'Value',...style}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.partialDeepStrictEqual(added.output.series,[{axis:'left',color:null},style]);

  const colored=await f.run({series_update:[{index:1,color:'#1266aa'}],series_move:{from_index:1,to_index:0}});
  assert.equal(colored.status,'SUCCEEDED',JSON.stringify(colored));
  assert.partialDeepStrictEqual(colored.output.series,[{...style,color:'#1266AA'},{axis:'left',color:null}]);

  for (let i=0;i<2;i++) {
    const result=await f.run({series_update:[{index:0,color:null}]});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output.series,[{...style,color:null},{axis:'left',color:null}]);
  }
  assert.deepEqual(f.events.filter(event=>event.startsWith('undo:')),['undo:SerieOptionsAdvanced;clrSerie']);
  assert.equal(f.events.filter(event=>event==='apply-series').length,3);
});

test('a series color can be read and reset after reopening ChartView',async t=>{
  const f=chartFixture({unhydratedColorOnReopen:true});
  const added=await f.run({series_add:[{y:'Value',color:'#1266AA'}]});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.equal(f.atScenario(),true);

  await t.test('reads the custom color stored in the series',async()=>{
    const read=await f.run({action:'read'});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.equal(read.output.series[0].color,'#1266AA');
  });

  await t.test('resets the custom color with a mouse click and keeps the reset on reopen',async()=>{
    const reset=await f.run({series_update:[{index:0,color:null}]});
    assert.equal(reset.status,'SUCCEEDED',JSON.stringify(reset));
    assert.equal(reset.output.series[0].color,null);
    assert.deepEqual(f.events.filter(event=>event.startsWith('undo:')),['undo:SerieOptionsAdvanced;clrSerie']);
    const read=await f.run({action:'read'});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.equal(read.output.series[0].color,null);
  });
});

test('series type restrictions reject unavailable sizes before any change',async()=>{
  const f=chartFixture();
  for (const type of ['column','column_range','waterfall','bubble','heatmap','error_bar']) {
    for (const size of [{point_size:4},...(type==='error_bar'?[]:[{line_width:2}])]) {
      const result=await f.run({series_add:[{y:'Value',type,...size}]});
      assert.equal(result.error?.code,'CHART_EXTRA_FIELD_UNSUPPORTED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
    }
  }
  assert.deepEqual(f.events,[]);
  assert.equal((await f.run({series_add:[{y:'Value',type:'error_bar',line_width:3}]})).status,'SUCCEEDED');
  const changed=await f.run({series_update:[{index:0,type:'heatmap',line_width:3}]});
  assert.equal(changed.error?.code,'CHART_EXTRA_FIELD_UNSUPPORTED');
  assert.equal(changed.effect_possible,false);
  assert.equal(f.events.filter(event=>event==='apply-series').length,1);
});

test('general settings and legend round-trip and background reset uses undo',async()=>{
  const f=chartFixture();
  const options={title:'Итоги мая',decimation:'lttb',scheme:'seaborn',background_color:'#1266AAA6',
    stacking:'none',grouping:false,rationing:true,labels_style:'percent_total',tooltip_style:'x_value',
    tooltip_shared:true,legend:'none',navigator:true};
  const added=await f.run({options});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.deepEqual(added.output.options,options);
  for (const patch of [{stacking:'percent',legend:'top_left',background_color:null,title:''},
    {stacking:'none',grouping:true,legend:'bottom_right'},{background_color:null}]) {
    const result=await f.run({options:patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    Object.assign(options,patch);
    assert.deepEqual(result.output.options,options);
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.returned_to_scenario,true);
  }
  assert.deepEqual(f.events.filter(event=>event.startsWith('undo:')),['undo:ParametresEditor;clrChart']);
  assert.equal(f.events.filter(event=>event==='apply-options').length,3);
});

test('configure keeps manual bounds after changing stacking and orientation',async()=>{
  const f=chartFixture();
  const left={min:0,max:30,user_range:true};
  const options={stacking:'normal',background_color:'#F3E9D7'};
  const configured=await f.run({horizontal:true,options,axes:{left}});
  assert.equal(configured.status,'SUCCEEDED',JSON.stringify(configured));
  assert.partialDeepStrictEqual(configured.output.axes.left,left);

  const read=await f.run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.horizontal,true);
  assert.partialDeepStrictEqual(read.output.options,options);
  assert.partialDeepStrictEqual(read.output.axes.left,left);
  assert.deepEqual(f.events.filter(event=>['apply-axes','apply-options'].includes(event)),
    ['apply-options','apply-axes']);
});

test('inverting the chart restores bounds applied before creating a heatmap',async()=>{
  const f=chartFixture();
  const before=await f.run({axes:{x:{column:'Day',scale:'datetime'}}});
  assert.equal(before.status,'SUCCEEDED',JSON.stringify(before));

  const left={min:0,max:30,user_range:true};
  const configured=await f.run({
    horizontal:true,axes:{x:{column:'Step',scale:'linear'},left},series_add:[{y:'Value',type:'heatmap'}],
  });
  assert.equal(configured.status,'SUCCEEDED',JSON.stringify(configured));
  const mutations=f.events.filter(event=>event.startsWith('apply-') || event==='invert');
  assert.deepEqual(mutations.slice(-4),['apply-axes','apply-series','invert','apply-axes']);

  const read=await f.run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.horizontal,true);
  assert.partialDeepStrictEqual(read.output.axes.left,left);
});

test('the final stacking and orientation control conflicts before chart or series changes',async()=>{
  const f=chartFixture();
  for (const patch of [{options:{stacking:'normal',grouping:false}},{horizontal:true,options:{navigator:true}}]) {
    const result=await f.run(patch);
    assert.equal(result.error?.code,'CHART_OPTIONS_CONFLICT',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
  }
  assert.deepEqual(f.events,[]);
  assert.equal((await f.run({options:{stacking:'normal',navigator:true}})).status,'SUCCEEDED');
  assert.equal((await f.run({horizontal:true})).status,'SUCCEEDED');
  for (const options of [{grouping:true},{navigator:true}]) {
    const result=await f.run({options,series_add:[{y:'Value'}]});
    assert.equal(result.error?.code,'CHART_OPTIONS_CONFLICT',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.ok(!f.events.includes('apply-series'));
  }
  const switched=await f.run({horizontal:false,options:{stacking:'none',grouping:true,navigator:true}});
  assert.equal(switched.status,'SUCCEEDED',JSON.stringify(switched));
  assert.equal(switched.output.horizontal,false);
  assert.partialDeepStrictEqual(switched.output.options,{stacking:'none',grouping:true,navigator:true});
  const disabled=await f.run({horizontal:true,options:{navigator:false}});
  assert.equal(disabled.status,'SUCCEEDED',JSON.stringify(disabled));
  assert.equal(disabled.output.horizontal,true);
  assert.equal(disabled.output.options.navigator,false);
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

for (const trace_count of [1,2]) {
  test(`clearing a range upper bound confirms rendering with ${trace_count} trace(s)`,async()=>{
    const f=chartFixture({emptyRangeUpperTrace:trace_count===2});
    const setup=await f.run({series_add:[{type:'area_range',y:'Value',y_max:'Upper'}]});
    assert.equal(setup.status,'SUCCEEDED',JSON.stringify(setup.error));
    assert.equal(setup.output.series[0].trace_count,2);
    const result=await f.run({series_update:[{index:0,y_max:null}]});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output.series[0],{type:'area_range',y_max:'',trace_count,point_count:3});
    assert.deepEqual(result.output.series[0].sample_points.map(point=>point.y),[20,30,40]);
  });
}

test('percent dynamics at a zero base confirm rendering with null points',async()=>{
  const f=chartFixture({rowCount:4,columns:[['ZeroBase',3]]});
  const setup=await f.run({series_add:[{y:'ZeroBase'}]});
  assert.equal(setup.status,'SUCCEEDED',JSON.stringify(setup.error));
  assert.deepEqual(setup.output.series[0].sample_points.map(point=>point.y),[0,-1,2,null]);
  const result=await f.run({axes:{left:{dynamic_data:'percent'}}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.axes.left.dynamic_data,'percent');
  assert.partialDeepStrictEqual(result.output.series[0],{trace_count:1,point_count:4});
  assert.deepEqual(result.output.series[0].sample_points.map(point=>point.y),[null,null,null,null]);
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
  assert.ok(outcome.output.viewport);
  assert.ok(outcome.output.fields_panel);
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

test('Chart read delivers a bounded receipt for oversized titles already in Studio',async()=>{
  const f=chartFixture();
  const title='Ж'.repeat(12_000);
  assertDelivered(await f.run({axes:{right:{title:'Правая'}}}));

  f.setChartTitle(title);
  const chartRead=await f.run({action:'read'});
  assertDelivered(chartRead);
  assert.equal(chartRead.output.options.title,title.slice(0,200));
  assert.equal(chartRead.output.axes.right.title,'Правая');

  f.setChartTitle('Диаграмма');
  f.setAxisTitle(0,title);
  const axisRead=await f.run({action:'read'});
  assertDelivered(axisRead);
  assert.equal(axisRead.output.axes.x.title,title.slice(0,200));
  assert.equal(axisRead.output.options.title,'Диаграмма');
});

test('wide chart read and configure receipts retain bound fields within the MCP budget',async()=>{
  const columns=Array.from({length:240},(_,i)=>[`NumericColumn_${i}`,4]);
  const f=chartFixture({columns});
  const bound=columns.slice(-6).map(([name])=>name);
  const [column,labels_column,y,y_max,color_field,size_field]=bound;
  assertDelivered(await f.run({
    x:{column,labels_column},
    series_add:[{type:'area_range',y,y_max,color_field},{type:'bubble',y,size_field},
      ...Array.from({length:12},(_,i)=>({name:'Series '+i,y}))],
  }));
  for (const request of [{action:'read'},{horizontal:true}]) {
    const result=await f.run(request);
    assertDelivered(result);
    assert.equal(result.output.series_total,14);
    assert.equal(result.output.series_truncated,false);
    assert.equal(result.output.fields_total,240);
    const panel=result.output.fields_panel.visible_field_names;
    assert.ok(panel.length<240);
    assert.deepEqual(panel,columns.slice(0,panel.length).map(([name])=>name));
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
    axis:i%2?'right':'left',color:'#1266AAA6',line_width:10,point_size:12,labels_style:'percent',tooltip_style:'value',
  }));
  const f=chartFixture({columns});
  const axes={left:{title:'Левая '.padEnd(160,'Я')},right:{title:'Правая '.padEnd(160,'Я')}};
  const options={title:'Диаграмма '.padEnd(200,'Я'),scheme:'plotly_gray',background_color:'#1266AA'};
  assertDelivered(await f.run({series_add,axes,options}));
  for (const request of [{action:'configure',horizontal:true},{action:'read'}]) {
    const result=await f.run(request);
    assertDelivered(result);
    assert.equal(result.output.horizontal,true);
    assert.partialDeepStrictEqual(result.output,{axes,options});
    assert.equal(result.output.series_total,20);
    assert.equal(result.output.series_truncated,true);
    const {series}=result.output;
    assert.ok(series.length>0 && series.length<20);
    assert.partialDeepStrictEqual(series,series_add.slice(0,series.length).map((row,index)=>({index,...row})));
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

test('verification of an open chart refuses an altered title even with the same render samples',async()=>{
  const f=chartFixture();
  const op=findStudioOp('dock_visualizer_chart');
  const args=f.request({options:{title:'Original'},return_to_scenario:false});
  const {browserTask}=op.prepare(args,f.workspaceContext);
  const task={...browserTask,operationId:args.operation_id,deadline:Date.now()+10_000};
  const result=await f.execute('async page=>'+op.browserCode(task));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(await f.execute(op.verifyCode(task)),result);
  f.setChartTitle('Changed in Studio');
  await assert.rejects(f.execute(op.verifyCode(task)),/Chart settings changed/);
  assert.equal(f.atScenario(),false);
  assert.equal(f.events.filter(event=>event==='apply-options').length,1);
});

const portGuid='11111111-1111-1111-1111-111111111111';
const viewGuid='22222222-2222-2222-2222-222222222222';

function chartFixture({
  rowCount=3,heatmapZ=[[5,6,7]],maskSeriesEdits=false,maskDeletedPanel=false,staleSeriesTotal=false,
  missFirstAddClick=false,tracePoints,unhydratedColorOnReopen=false,markerSizes,templates,viewportDisabled=false,
  deferViewsForm=false,emptyRangeUpperTrace=false,
  columns:fieldSpecs=[['Step',4],['Value',3],['Upper',3],['Day',2],['City',5],['Flag',1],['Variant',6]],
}={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,components,workspaceContext,makeStore}=ui;
  const scenario=controller.FController;
  const prefix='MF;TF-1', nodeTid=prefix+';Graph;Source', viewsTid=prefix+';ViewsForm';
  const events=[];
  let seq=0, operation=0;
  let axisRangeReset;
  let realMouse=false;
  let returnedToScenario=false;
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
    FStatus:4,FView:dom(chartRoot),FColumnsStore:{...makeStore(rows),getRange:()=>rows},
    FGridColumnsController:{GridColumnsStore:{...makeStore(rows),getRange:()=>rows,getSorters:()=>({getAt:()=>null})}},
    FParametresLinks:{XDataColumnName:'',LabelsColumnName:''},FParametres:{Data:{Inverted:false}},
    FSeries:{Store:makeStore([])},
  });
  const blankAxis={grid:true,title:'',scale:0,manual:false,min:null,max:null,dynamic:0};
  const defaultColor=()=>({r:0,g:0,b:0,a:0,mask:128});
  let axes=Array.from({length:3},()=>({...blankAxis}));
  const resetManualRanges=()=>{
    axes=axes.map(axis=>({...axis,manual:false,min:null,max:null}));
  };
  let options={title:'',decimation:0,scheme:'',color:defaultColor(),stacking:0,grouping:true,
    rationing:false,labels:1,tooltip:2,shared:false,legend:5,navigator:false,inverted:false};
  let series=[], vendorSelected=[];
  const vendor=el(root,viewsTid+';colVendors_Визуализаторы>Табличное_представление>Диаграмма;TreeText',
    ()=>{vendorSelected=[{data:{text:'Диаграмма',vendor:true}}];});
  const nativePanel=dom(panel);
  const views=Object.assign(new ViewsForm(),{
    FView:dom(root),FModelNode:nativeNode.data,FPortList:{[portGuid]:{Type:0,Panel:nativePanel}},
    FViewDescList:{},FCardsContextMenu:{},Items:{pnlVendors:{...dom(vendor),getSelectionModel:()=>({
      getSelection:()=>vendorSelected,
    })}},
  });
  let openingViews=false;
  const openViews=()=>{
    openingViews=false;
    graph.remove();
    document.body.appendChild(root);
    controller.FController=views;
    controller.Node.data.node={ParentNode:workflow,FGuid:'source',FModelNode:nativeNode.data};
  };
  el(graph,nodeTid+';Visualizers',()=>{
    if (deferViewsForm) openingViews=true;
    else openViews();
  });
  const crumbTid='MF;SourceBreadcrumb';
  el(document.body,crumbTid,()=>{
    returnedToScenario=true;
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
  let fieldsVisible=true, width=260, search='', direction='';
  const fieldPanelTid=viewsTid+';ChartView;';
  const panelCmp={setWidth(value){width=value;},getWidth:()=>fieldsVisible?width:0};
  const fieldsPanel=el(chartRoot,fieldPanelTid+'pnlFields',null,panelCmp);
  fieldsPanel.checkVisibility=()=>fieldsPanel.isConnected && fieldsVisible;
  const fieldsToggle=el(chartRoot,fieldPanelTid+'btnShowFieldList',()=>{fieldsVisible=!fieldsVisible;},{});
  Object.defineProperty(components.get(fieldsToggle.id),'pressed',{get:()=>fieldsVisible});
  const fieldFilter=el(fieldsPanel,fieldPanelTid+'txtFilterFields');
  const fieldInput=el(fieldFilter,null,()=>{},null,'input');
  Object.defineProperty(fieldInput,'value',{get:()=>search});
  fieldFilter.querySelector=selector=>selector==='input'?fieldInput:null;
  el(fieldFilter,fieldPanelTid+'txtFilterFields;trg_ClearFilterTrigger',()=>{search='';});
  const sourceStore=base.FGridColumnsController.GridColumnsStore;
  const searchFilter={getId:()=>'filterfield_DisplayName',getValue:()=>search};
  const commonTypesFilter={getId:()=>'commonTypes'};
  const sorters={
    getAt:()=>direction?{getProperty:()=>'DisplayName',getDirection:()=>direction}:undefined,
    clear:()=>{direction='';},
  };
  const gridStore={
    getSource:()=>sourceStore,
    getFilters:()=>({items:search?[commonTypesFilter,searchFilter]:[commonTypesFilter]}),
    getSorters:()=>sorters,
    sort(property,value){assert.equal(property,'DisplayName');direction=value;},
    isFiltered:()=>true,
    getRange(){
      const result=sourceStore.getRange().filter(row=>row.data.DataType!==6
        && row.data.DisplayName.toLowerCase().includes(search.toLowerCase()));
      return direction?result.sort((a,b)=>(direction==='ASC'?1:-1)*a.data.DisplayName.localeCompare(b.data.DisplayName)):result;
    },
  };
  el(fieldsPanel,fieldPanelTid+'grdFields',null,{getStore:()=>gridStore});
  const dragArea=el(plot,null), sliderBG=el(plot,null), slideBox=el(plot,null);
  const sliderLeft=el(plot,null), sliderRight=el(plot,null);
  dragArea.rect={x:170,y:100,width:400,height:300};
  sliderBG.rect={x:170,y:450,width:400,height:36};
  const initialRanges=[[0,10],[0,20],[0,40]];
  const viewRanges=initialRanges.map(range=>[...range]);
  const autorange=[true,true,true];
  let dragMode='zoom', mousePoint, dragStart;
  const setRange=(axis,range)=>{
    viewRanges[axis]=range;
    autorange[axis]=false;
  };
  const zoomBy=factor=>viewRanges.forEach(([min,max],axis)=>{
    const inset=(max-min)*(1-factor)/2;
    setRange(axis,[min+inset,max-inset]);
  });
  const reset=axes=>axes.forEach(axis=>{
    viewRanges[axis]=[...initialRanges[axis]];
    autorange[axis]=true;
  });
  for (const [mode,button] of [['zoom','btnPointer'],['pan','btnHand']]) {
    const control=el(chartRoot,fieldPanelTid+button,()=>{dragMode=mode;rerender();},{
      isDisabled:()=>viewportDisabled || !series.length,
    });
    Object.defineProperty(components.get(control.id),'pressed',{get:()=>dragMode===mode});
  }
  for (const [button,action] of [
    ['btnZoomIn',()=>zoomBy(0.5)],['btnZoomOut',()=>zoomBy(2)],
    ['btnZoomReset',()=>reset([0,1,2])],['btnZoomYReset',()=>reset([1,2])],
  ]) {
    el(chartRoot,fieldPanelTid+button,()=>{action();rerender();},{isDisabled:()=>viewportDisabled || !series.length});
  }
  plot.querySelector=selector=>({
    '.nsewdrag':dragArea,'.rangeslider-bg':sliderBG,'.rangeslider-slidebox':slideBox,
    '.rangeslider-grabber-min':sliderLeft,'.rangeslider-grabber-max':sliderRight,
  })[selector]??null;
  let legend=[];
  const emptyLinks=()=>({YDataColumnName:'',YHighDataColumnName:'',YColorDataColumnName:'',BubbleDataColumnName:''});
  let lastSeriesCount=0;
  const rerender=()=>{
    const totalCount=staleSeriesTotal?Math.max(lastSeriesCount,series.length):series.length;
    base.FSeries.Store=makeStore(series,{totalCount});
    lastSeriesCount=series.length;
    const traces=[], owners=[];
    for (const item of legend) item.remove();
    legend=[];
    const horizontal=base.FParametres.Data.Inverted;
    for (const row of series) {
      const {YDataColumnName,YHighDataColumnName}=row.data.SerieLinks;
      if (!YDataColumnName || !rowCount) continue;
      const type=row.data.Type;
      const range=type===4 || type===6;
      const kind=type===3||type===12?'bar':type===9?'waterfall':type===13?'heatmap':'scatter';
      const traceCount=range && (YHighDataColumnName || emptyRangeUpperTrace)?2:1;
      for (let i=0;i<traceCount;i++) {
        const trace={uid:String(traces.length),type:kind,visible:row.data.Visible===false?'legendonly':true,
          x:tracePoints??(horizontal?[20,30,40]:[1,2,3]),y:tracePoints??(horizontal?[1,2,3]:[20,30,40])};
        const valueAxis=horizontal?'x':'y';
        if (range && i===1 && !YHighDataColumnName) trace[valueAxis]=Array(rowCount).fill(null);
        if (YDataColumnName==='ZeroBase') {
          trace[horizontal?'y':'x']=[1,2,3,4];
          trace[valueAxis]=axes[row.data.axis].dynamic===2?[null,null,null,null]:[0,-1,2,null];
        }
        if (type===7 && markerSizes) trace.marker={size:markerSizes};
        if (templates) Object.assign(trace,templates);
        if (!i && options.legend!==0) {
          const toggle=el(plot,null,()=>{
            assert.ok(realMouse,'Click the Plotly legend');
            row.data.Visible=row.data.Visible===false;
            rerender();
          });
          toggle.__data__=[{trace}];
          legend.unshift(toggle);
        }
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
    const axis={type:['linear','log','date'][axes[0].scale],
      ticktext:base.FParametresLinks.LabelsColumnName?['A','B','C']:[]};
    plot._fullLayout={dragmode:dragMode,[horizontal?'yaxis':'xaxis']:axis};
    const layoutAxes=horizontal?['yaxis','xaxis','xaxis2']:['xaxis','yaxis','yaxis2'];
    for (const [i,key] of layoutAxes.entries()) {
      plot._fullLayout[key]={...plot._fullLayout[key],range:viewRanges[i],autorange:autorange[i]};
    }
    plot._fullLayout.xaxis.rangeslider={visible:options.navigator && !horizontal,range:initialRanges[0]};
    const [min,max]=viewRanges[0].map(value=>170+40*value);
    sliderLeft.rect={x:min-5,y:450,width:10,height:36};
    sliderRight.rect={x:max-5,y:450,width:10,height:36};
    slideBox.rect={x:min+5,y:450,width:max-min-10,height:36};
    plot.querySelectorAll=selector=>selector==='.legend .traces .legendtoggle'?legend:
      traces.filter(trace=>trace.visible===true && selector.includes('.'+trace.type+'layer')).map(trace=>({
      classList:{contains:cls=>cls==='trace'+trace.uid},
      querySelector:()=>trace[horizontal?'x':'y'].every(value=>value===null)?null:{},
    }));
    base.FChart={View:dom(plot),FSeriesControler:{GetSerieByTraceIndex:i=>owners[i]}};
  };
  rerender();
  el(chartRoot,viewsTid+';ChartView;btnInvert',()=>{
    base.FParametres.Data.Inverted=options.inverted=!options.inverted;
    resetManualRanges();
    events.push('invert');
    rerender();
  },{});

  for (const suffix of ['btnSave','btnSaveAs']) {
    el(document.body,'MF;'+suffix,()=>assert.fail('Chart must not save the package'),{});
  }

  function openEditor(kind) {
    const modalTid=viewsTid+';ChartView;ModalWindow_'+kind;
    const dialog=el(document.body,modalTid,null,{modal:true});
    dialog.className='x-window';
    const apply=el(dialog,modalTid+';btnApply',()=>{
      assert.ok(!applyCmp.disabled);
      if (kind==='AxesEditor') {
        base.FParametresLinks=links;
        axes=draftAxes.map(axis=>axis.manual && (axis.min==null || axis.max==null)?{...axis,manual:false}:axis);
      } else if (kind==='ParametresEditor') {
        if (options.stacking!==draftOptions.stacking || options.inverted!==draftOptions.inverted) resetManualRanges();
        options=draftOptions;
        base.FParametres.Data.Inverted=options.inverted;
      } else series=draft.filter(row=>!row.data.Deleted);
      events.push('apply-'+({AxesEditor:'axes',SeriesEditor:'series',ParametresEditor:'options'})[kind]);
      rerender();
      dialog.remove();
    },{disabled:true});
    const applyCmp=components.get(apply.id);
    const dirty=()=>{applyCmp.disabled=false;};
    el(dialog,modalTid+';btnCancel',()=>dialog.remove(),{});
    base['F'+kind]={View:dom(dialog),FModalWindowContent:{}};

    const numeric=rows.filter(row=>row.data.DataType>=2&&row.data.DataType<=4);
    const enumRows=n=>Array.from({length:n},(_,Value)=>({data:{Value}}));
    const input=(suffix,read,set,options=[],disabled=()=>false)=>el(dialog,modalTid+';'+suffix,null,{
      getValue:read,isDisabled:disabled,
      setValue(value){assert.equal(disabled(),false);set(value);dirty();},
      fireEvent(){},getStore:()=>({getRange:()=>options}),
    });
    const colorInput=(suffix,get,set,palette='')=>{
      let unhydrated=unhydratedColorOnReopen && returnedToScenario && Boolean(palette) && !(get().mask & 128);
      const field=el(dialog,modalTid+';'+suffix,null,{
        getValue:()=>unhydrated?'':get().mask & 128?palette:'1266AA',
        getColor:()=>{
          if (unhydrated) return {r:0,g:0,b:0,a:0};
          const {r,g,b,a,mask}=get();
          if (mask & 128 && palette) {
            return {r:parseInt(palette.slice(0,2),16),g:parseInt(palette.slice(2,4),16),
              b:parseInt(palette.slice(4,6),16),a:1};
          }
          return {r,g,b,a};
        },
        setColor:value=>{
          unhydrated=false;
          undo.disabled=false;
          set({...value,mask:0});
          dirty();
        },
        setValue:()=>assert.fail('Use the native color picker API'),
      });
      const undo=el(field,null,()=>{
        assert.ok(realMouse,'Resetting a color requires a mouse gesture');
        if (undo.disabled) return;
        set(palette?defaultColor():{...get(),mask:128});dirty();
        events.push('undo:'+suffix);
      });
      undo.disabled=unhydrated;
      const trigger=unhydrated?{component:{...dom(undo),get disabled(){return undo.disabled;}}}:dom(undo);
      components.get(field.id).triggers={undo:trigger};
      return [field,undo];
    };
    const link=(suffix,read,set,options)=>{
      const combo=input(suffix+';cbxColumn',read,set,options);
      const remove=el(dialog,modalTid+';'+suffix+';btnDelete',()=>{
        assert.ok(realMouse,'Clearing a link requires a mouse gesture');
        set('');dirty();
      },{});
      return [combo,remove];
    };
    const links={...base.FParametresLinks};
    const draftAxes=structuredClone(axes), draftOptions=structuredClone(options);
    const draft=structuredClone(series);
    let selected=draft[0];
    if (kind==='AxesEditor') {
      let activeAxis=0;
      const tabs=draftAxes.map((axis,i)=>{
        const id=i?'AxisEditor-'+i:'AxisEditor';
        const field=(tid,key,choices=[])=>input(id+';'+tid,()=>axis[key],value=>{axis[key]=value;},choices);
        const controls=[
          field('chbShowGrid','grid'),field('edtAxisTitle','title'),
          input(id+';cbxAxisType',()=>axis.scale,value=>{
            if (axis.scale!==value && axis.manual) axisRangeReset=axis;
            axis.scale=value;
          },enumRows(3)),
          field('chbUserRange','manual'),
        ];
        for (const [prefix,date] of [['dtfld',true],['nmbr',false]]) {
          for (const [edge,suffix] of [['min','Min'],['max','Max']]) {
            const field=input(id+';'+prefix+'Axis'+suffix,()=>axis[edge],value=>{axis[edge]=value;});
            field.checkVisibility=()=>field.isConnected && activeAxis===i && axis.manual && (axis.scale===2)===date;
          }
        }
        if (i) controls.push(input(id+';cbxDynamicData',()=>axis.dynamic,value=>{
          axis.dynamic=value;
          axis.manual=false;
        },enumRows(3)));
        else {
          controls.push(...link(id+';ParametresLinksEditor;LinkEditor',()=>links.XDataColumnName,value=>{
            links.XDataColumnName=value;
            if (value==='Day') axis.scale=2;
          },numeric));
          controls.push(...link(id+';ParametresLinksEditor;LinkEditor-1',()=>links.LabelsColumnName,
            value=>{links.LabelsColumnName=value;},rows));
        }
        return controls;
      });
      const activate=index=>{
        activeAxis=index;
        tabs.forEach((controls,i)=>controls.forEach(field=>{field.style.display=i===index?'':'none';}));
      };
      activate(0);
      el(dialog,modalTid+';tabAxes',null,{setActiveTab:activate});
      return;
    }
    if (kind==='ParametresEditor') {
      const field=(suffix,key,choices=[],disabled)=>input('ParametresEditor;'+suffix,
        ()=>draftOptions[key],value=>{draftOptions[key]=value;},choices,disabled);
      field('edtChartTitle','title');
      field('cbxDecimation','decimation',enumRows(3));
      field('cbxScheme','scheme',['','PLOTLY_WHITE','PLOTLY_GRAY','PLOTLY_DARK','GGPLOT2','SEABORN']
        .map(Value=>({data:{Value}})));
      colorInput('ParametresEditor;clrChart',()=>draftOptions.color,value=>{draftOptions.color=value;});
      field('cbxStacking','stacking',enumRows(3));
      field('chbGrouping','grouping',[],()=>draftOptions.stacking!==0);
      field('chbRationing','rationing');
      field('cbxLabelsStyle','labels',enumRows(10).slice(1));
      field('cbxToolTipStyle','tooltip',enumRows(10).slice(1));
      field('chbTooltipShared','shared');
      field('cbxLegendAlign','legend',enumRows(9));
      field('chbNavigator','navigator',[],()=>draftOptions.inverted);
      field('chbInverted','inverted');
      return;
    }
    const basic=[], advanced=new Map();
    const activateSeriesTab=index=>{
      basic.forEach(field=>{field.style.display=index===0?'':'none';});
      for (const [row,fields] of advanced)
        fields.forEach(field=>{field.style.display=index===1 && row===selected?'':'none';});
    };
    const optionsPanel=el(dialog,modalTid+';pnlSerieOptions',null,{setActiveTab:activateSeriesTab});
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
      const row={data:{Name,Type:0,SerieLinks:{...emptyLinks(),YDataColumnName},
        axis:1,Color:defaultColor(),width:2,size:4,labels:0,tooltip:0}};
      draft.push(row);
      addCheck(row);
      addAdvanced(row,draft.length-1);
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
    basic.push(input('cbxSerieType',()=>selected?.data.Type,value=>{
      if (maskSeriesEdits && selected.data.Type===13) beginRedraw();
      selected.data.Type=value;
    },enumRows(14)));
    basic.push(input('edtSerieTitle',()=>selected?.data.Name,value=>{
      if (maskSeriesEdits) beginRedraw();
      selected.data.Name=value;
    }));
    for (const [i,key] of Object.keys(emptyLinks()).entries()) {
      basic.push(...link('LinkEditor-'+(i+2),()=>selected?.data.SerieLinks[key],
        value=>{selected.data.SerieLinks[key]=value;},numeric));
    }
    function addAdvanced(row,index) {
      const prefix=(index?'SerieOptionsAdvanced-'+index:'SerieOptionsAdvanced')+';';
      const data=row.data;
      const noWidth=()=>[3,7,9,12,13].includes(data.Type);
      const field=(tid,key,choices=[],disabled)=>input(prefix+tid,()=>data[key],
        value=>{data[key]=value;},choices,disabled);
      const fields=[field('cbxSerieAxis','axis',enumRows(3).slice(1)),
        ...colorInput(prefix+'clrSerie',()=>data.Color,value=>{data.Color=value;},index?'FF7F0EFF':'1F77B4FF'),
        field('nmbrLineWidth','width',[],noWidth),
        field('nmbrPointSize','size',[],()=>noWidth() || data.Type===10),
        field('cbxSerieLabelsStyle','labels',enumRows(10)),
        field('cbxSerieTooltipStyle','tooltip',enumRows(10))];
      fields.forEach(field=>{field.style.display='none';});
      advanced.set(row,fields);
    }
    draft.forEach(addAdvanced);
    activateSeriesTab(0);
  }
  el(chartRoot,viewsTid+';ChartView;btnAxesOptions',()=>openEditor('AxesEditor'),{});
  el(chartRoot,viewsTid+';ChartView;btnSeriesOptions',()=>openEditor('SeriesEditor'),{});
  el(chartRoot,viewsTid+';ChartView;btnChartOptions',()=>openEditor('ParametresEditor'),{});
  let observedStep, waited=0, menuWait=0;
  const clock={Date:class extends Date {
    static now() {return Date.now()+menuWait;}
  }};
  const page={
    evaluate:async code=>{
      observedStep=code.match(/"step":"([a-z_]+)"/)?.[1];
      const evaluation=runInNewContext(code,globals);
      if (axisRangeReset) {
        Object.assign(axisRangeReset,{manual:false,min:null,max:null});
        axisRangeReset=undefined;
      }
      if (openingViews && observedStep==='inventory') openViews();
      return structuredClone(await evaluation);
    },
    waitForTimeout:async ms=>{
      if (observedStep==='set_axis') return;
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
      if (deferViewsForm && observedStep==='inventory' && controller.FController===views && waited++===0) return;
      if (observedStep!=='render' || waited++>10) throw Error('Fixture unexpectedly waited');
    },
    keyboard:{
      press:async key=>assert.equal(key,'ControlOrMeta+a'),
      type:async text=>{search=text;},
    },
    mouse:{
      click:async(x,y)=>{
        realMouse=true;
        try { await document.elementFromPoint(x,y).click(); } finally { realMouse=false; }
      },
      move:async(x,y)=>{mousePoint={x,y};},
      down:async()=>{dragStart=mousePoint;},
      up:async()=>{
        const {x,y}=dragStart, dx=mousePoint.x-x, dy=mousePoint.y-y;
        const hit=document.elementFromPoint(x,y);
        const [min,max]=viewRanges[0];
        if (hit===sliderLeft) setRange(0,[min+dx/40,max]);
        else if (hit===sliderRight) setRange(0,[min,max+dx/40]);
        else if (hit===slideBox) setRange(0,[min+dx/40,max+dx/40]);
        else {
          assert.equal(hit,dragArea);
          const horizontal=base.FParametres.Data.Inverted;
          const rect=dragArea.rect;
          viewRanges.forEach(([lo,hi],i)=>{
            const alongY=horizontal?i===0:i!==0;
            const delta=alongY?dy:dx;
            if (!delta) return;
            const size=alongY?rect.height:rect.width;
            const shift=(hi-lo)*delta/size;
            if (dragMode==='pan') setRange(i,[lo+shift,hi+shift]);
            else {
              const offset=(alongY?y-rect.y:x-rect.x)/size*(hi-lo);
              setRange(i,[lo+offset,lo+offset+shift]);
            }
          });
        }
        rerender();
      },
    },
  };
  const execute=async code=>{
    waited=0;
    return structuredClone(await runInNewContext(code,clock)(page));
  };
  const runtime=createActionRuntime({
    ...workspaceContext,pinned:{actions:new Map(),selectors:new Map()},execute,
  });
  const request=patch=>({
    action:'configure',operation_id:'chart-'+(++operation),document_id:globals.__loginomDockPreparationV1.id,
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch,
  });
  return {events,workspaceContext,execute,request,atScenario:()=>controller.FController===scenario,
    setChartTitle:title=>{options.title=title;},
    setAxisTitle:(index,title)=>{axes[index].title=title;},
    run:patch=>runtime.runStudioOp(findStudioOp('dock_visualizer_chart'),request(patch))};
}
