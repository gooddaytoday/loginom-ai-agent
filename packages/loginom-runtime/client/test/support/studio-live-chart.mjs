import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runLive} from './studio-live.mjs';

// Node 24, isolated Studio 7.4.2 account and the pinned Chromium.
// bash scripts/studio-capabilities/run-cli-attempt.sh "$LOCKS" 900 -- node packages/loginom-runtime/client/test/support/studio-live-chart.mjs
async function seedChartSource({page,state,execute},{key,position,rowCount=12,variantOnly=false,inactive=false}) {
  const targetBuild='7.4.2', targetOrigin=new URL(page.url()).origin;
  const redactor=createRedactor();
  const runtime=createActionRuntime({
    targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},execute,onRecord:async event=>event,
    ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const result=await runtime.runNodeApply({
    operation_id:'chart-source-'+key,
    contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,
    target:{kind:'new',type:'programming.javascript',label:'ChartSource-'+key,position},
    mode:'script',inputs:[],mappings:[],finish:inactive?'done':'execute',
    read:{ports:[],sample_rows:0,require_exact_numbers:false},
    budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    parameters:{
      schema_mode:'code',input_state:'unconnected',
      source_text:variantOnly?`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Variant",DataType:DataType.Variant}]);
OutputTable.Append();
OutputTable.Set("Variant","sample");`:`import {OutputTable,DataType} from "builtIn/Data";
const names = ["Step","Repeat","Value","Upper","Other","Size","AltSize","Delta","Zero","NegSize","ZeroBase"];
OutputTable.AssignColumns([
  ...names.map(Name => ({Name,DataType:DataType.Integer})),
  {Name:"Day",DataType:DataType.DateTime}, {Name:"City",DataType:DataType.String},
  {Name:"Flag",DataType:DataType.Boolean}, {Name:"Mixed",DataType:DataType.Variant}
]);
for (let i=0;i<${rowCount};i++) {
  OutputTable.Append();
  const values = [i+1,Math.floor(i/2)+1,[3,7,5,null,9,4,8,2,1,6,3,7][i%12],
    12+i%12,25-i%12,2+i%8,8-i%8,i===2?null:i-4,0,i-2,[0,-1,2,null][i%4]];
  for (const [j,name] of names.entries()) if (values[j]!==null) OutputTable.Set(name,values[j]);
  OutputTable.Set("Day",new Date(2026,0,i+1));
  OutputTable.Set("City",["A","B","C","D"][i%4]);
  OutputTable.Set("Flag",i%2===0);
  OutputTable.Set("Mixed",i%2===0?i:"text");
}`,
    },
  });
  assert.equal(result.status,'SUCCEEDED',result.error?.code);
  return result.output.node.node_id;
}

const tool='dock_visualizer_chart';
const types=findStudioOp(tool).tool.inputSchema.properties.series_add.items.properties.type.enum;
const kindsWithUpper=['area_range','area_spline_range','waterfall','error_bar','column_range'];
const common={returned_to_scenario:true,package_saved:false};
const sourceOrder=['Step','Repeat','Value','Upper','Other','Size','AltSize','Delta','Zero',
  'NegSize','ZeroBase','Day','City','Flag'];

function casesFor(node_id) {
  const identity={node_id,output_port:'Output_Data-0'};
  const step=(id,ids,args,expected={},check)=>({
    id,chart_ids:ids.map(value=>'CHART-'+String(value).padStart(2,'0')),tool,
    args:{...identity,...args},expected:{...common,...expected},check,
  });
  const config=(id,ids,args,expected,check)=>step(id,ids,{action:'configure',...args},expected,check);
  const read=(id,ids,args,expected,check)=>step(id,ids,{action:'read',...args},expected,check);
  const refusal=(caseStep,code)=>({...caseStep,status:'NOT_APPLIED',code,expected:{}});
  return {config,read,refusal};
}

function span(range) {
  assert.ok(range?.length===2 && range.every(Number.isFinite));
  return Math.abs(range[1]-range[0]);
}

function viewportDelta(previous,{x='same',y='same',right=y}={}) {
  return (output,receipts)=>{
    for (const [key,mode] of [['x_range',x],['left_range',y],['right_range',right]]) {
      const current=output.viewport[key], before=receipts.get(previous).viewport[key];
      if (mode==='same') assert.deepEqual(current,before,key);
      else {
        assert.notDeepEqual(current,before,key);
        if (mode==='narrow') assert.ok(span(current)<span(before),key);
        if (mode==='widen') assert.ok(span(current)>span(before),key);
        if (mode==='shift') assert.ok(Math.abs(span(current)-span(before))<0.05*span(before),key);
      }
    }
  };
}

export function chartCases(node_id) {
  const {config,read,refusal}=casesFor(node_id);
  const series_add=types.map(type=>({
    type,y:'Value',name:type==='line'?'':type,color_field:'Upper',
    ...(kindsWithUpper.includes(type)?{y_max:'Upper'}:{}),
    ...(type==='bubble'?{size_field:'Upper'}:{}),
  }));
  const baseSeries=[{type:'line',name:'Value',y:'Value',axis:'left'},{name:'Upper',y:'Upper',axis:'right'}];
  const seriesUpdate=(id,ids,patch,expected=patch,check)=>config(id,ids,{series_update:[{index:0,...patch}]},
    {series:[expected]},check);
  const axis=(id,ids,name,patch,expected=patch,check)=>config(id,ids,{axes:{[name]:patch}},
    {axes:{[name]:expected}},check);
  const options=(id,ids,patch,expected=patch,check)=>config(id,ids,{options:patch},{options:expected},check);
  const panel=(id,ids,patch,expected=patch,check)=>config(id,ids,{fields_panel:patch},{fields_panel:expected},check);
  const viewport=(id,ids,patch,expected={},check)=>config(id,ids,{viewport:patch},{viewport:expected},check);
  const seriesPoints=(output,index=0)=>output.series[index].sample_points;
  const template=(name,pattern)=>(output)=>assert.match(output.series[0][name],pattern);
  const date='2026-01-05T00:00:00.000Z';
  return [
    refusal(read('no-card',[],{}),'VISUALIZER_CARD_NOT_FOUND'),
    read('blank-chart',[],{create_if_missing:true},{created:true,series_total:0}),
    config('all-series',[],{series_add,x:{column:'Step',labels_column:'City'}},{
      series_total:14,series:series_add.map(row=>({...row,trace_count:
        ['area_range','area_spline_range'].includes(row.type)?2:1})),
    }),
    refusal(config('heatmap-datetime-refusal',[],{x:{column:'Day'}}),'CHART_HEATMAP_DATETIME_UNSUPPORTED'),
    config('datetime',[],{
      series_update:[{index:13,type:'line',y:null}],series_move:{from_index:13,to_index:0},
      x:{column:'Day'},horizontal:true,
    },{horizontal:true,x:{column:'Day',labels_column:'City',scale:'datetime'},
      series:[{index:0,type:'line',y:'',trace_count:0,point_count:0},...types.slice(0,13).map(type=>({type}))]}),
    config('delete-all',[],{series_delete:'all'},{series_total:0}),
    read('retained-card',[],{},{created:false,series_total:0,x:{column:'Day',labels_column:'City'}}),
    config('styled-chart',[],{
      axes:{x:{column:'Step',scale:'linear',title:'Шаг'},left:{title:'Значение'},right:{title:'Верхняя граница'}},
      series_add:baseSeries,options:{title:'Проверка оформления',scheme:'plotly_white',
        background_color:'#1266AA',legend:'right',navigator:true},horizontal:false,
    },{series_total:2,series:baseSeries,options:{navigator:true},horizontal:false}),
    read('viewport-baseline',[],{},{series_total:2}),
    viewport('zoom-in',[112],{zoom_action:'zoom_in'},{},viewportDelta('viewport-baseline',{x:'narrow',y:'narrow'})),
    viewport('zoom-out',[113],{zoom_action:'zoom_out'},{},viewportDelta('zoom-in',{x:'widen',y:'widen'})),
    viewport('box-horizontal',[114],{box_zoom:{x0:0.22,x1:0.78}},{drag_mode:'zoom'},
      viewportDelta('zoom-out',{x:'narrow'})),
    viewport('box-vertical',[115],{box_zoom:{y0:0.22,y1:0.78}},{drag_mode:'zoom'},
      viewportDelta('box-horizontal',{y:'narrow'})),
    viewport('box-rectangle',[116],{box_zoom:{x0:0.22,x1:0.78,y0:0.22,y1:0.78}},{drag_mode:'zoom'},
      viewportDelta('box-vertical',{x:'narrow',y:'narrow'})),
    viewport('mode-pan',[277],{drag_mode:'pan'},{drag_mode:'pan'}),
    viewport('pan',[117],{pan:{dx:0.18,dy:-0.19}},{drag_mode:'pan'},
      viewportDelta('box-rectangle',{x:'shift',y:'shift'})),
    read('persist-viewport',[278],{},{},viewportDelta('pan')),
    viewport('mode-zoom',[118],{drag_mode:'zoom'},{drag_mode:'zoom'}),
    viewport('reset-y',[119],{zoom_action:'reset_y'},{},viewportDelta('pan',{y:'widen'})),
    viewport('reset-all',[120],{zoom_action:'reset_all'},{},(output,receipts)=>{
      const baseline=receipts.get('viewport-baseline').viewport;
      assert.deepEqual(output.viewport,baseline);
    }),
    viewport('navigator-left',[110],{navigator:{left:0.22}},{},(output,receipts)=>{
      const before=receipts.get('reset-all').viewport.x_range, after=output.viewport.x_range;
      assert.ok(after[0]>before[0]);
      assert.ok(Math.abs(after[1]-before[1])<span(before)*0.02);
    }),
    viewport('navigator-right',[275],{navigator:{right:0.72}},{},(output,receipts)=>{
      const before=receipts.get('navigator-left').viewport.x_range, after=output.viewport.x_range;
      assert.ok(Math.abs(after[0]-before[0])<span(before)*0.02);
      assert.ok(after[1]<before[1]);
    }),
    viewport('navigator-shift',[111],{navigator:{shift:0.56}},{},(output,receipts)=>{
      const before=receipts.get('navigator-right').viewport.x_range, after=output.viewport.x_range;
      assert.ok(after[0]>before[0] && after[1]>before[1]);
      assert.ok(Math.abs(span(after)-span(before))<span(before)*0.05);
    }),
    panel('fields-hide',[8],{visible:false},{visible:false,visible_field_names:[]},viewportDelta('navigator-shift')),
    panel('fields-show',[182],{visible:true},{visible:true,visible_field_names:sourceOrder},viewportDelta('fields-hide')),
    panel('fields-width',[9],{width:320}),
    panel('fields-asc',[10],{sort:'asc'},{sort:'asc',visible_field_names:['AltSize']},output=>assert.equal(output.fields_panel.visible_field_names[0],'AltSize')),
    panel('fields-desc',[183],{sort:'desc'},{sort:'desc',visible_field_names:['ZeroBase']},output=>assert.equal(output.fields_panel.visible_field_names[0],'ZeroBase')),
    panel('fields-reset-sort',[184],{sort:'none'},{sort:'none',visible_field_names:sourceOrder}),
    panel('fields-filter',[11],{search:'val'},{search:'val',visible_field_names:['Value']}),
    panel('fields-filter-none',[185],{search:'no match'},{search:'no match',visible_field_names:[]}),
    panel('fields-clear-filter',[186],{search:''},{search:'',visible_field_names:sourceOrder}),
    config('hide-series',[105],{series_update:[{index:0,visible:false}]},
      {series:[{visible:false},{visible:true}],series_total:2}),
    config('hide-all-series',[268],{series_update:[{index:1,visible:false}]},
      {series:[{visible:false},{visible:false}],series_total:2}),
    config('restore-series',[269],{series_update:[{index:0,visible:true},{index:1,visible:true}]},
      {series:[{visible:true},{visible:true}],series_total:2}),
    config('front',[30],{series_move:{from_index:0,to_index:'front'}},{series:[{y:'Upper'},{y:'Value'}]}),
    config('back',[31],{series_move:{from_index:1,to_index:'back'}},{series:[{y:'Value'},{y:'Upper'}]}),
    refusal(config('city-as-x',[13],{x:{column:'City'}}),'VISUALIZER_FIELD_UNAVAILABLE'),
    refusal(config('city-as-y',[13],{series_add:[{y:'City'}]}),'VISUALIZER_FIELD_UNAVAILABLE'),
    axis('repeat-x',[19],'x',{column:'Repeat'},{column:'Repeat'},output=>assert.equal(output.series[0].point_count,6)),
    axis('restore-step-x',[187],'x',{column:'Step'},{column:'Step'},output=>assert.equal(output.series[0].point_count,12)),
    axis('clear-x',[20],'x',{column:null},{column:'',labels_column:'City'},
      output=>assert.equal(seriesPoints(output)[0].x,0)),
    axis('flag-labels',[22],'x',{column:'Step',labels_column:'Flag'}),
    axis('city-labels',[188],'x',{labels_column:'City'},{column:'Step',labels_column:'City'}),
    axis('clear-labels',[23],'x',{labels_column:null},{column:'Step',labels_column:''}),
    config('duplicate-y',[26],{series_add:[{name:'Last',y:'Value'}]},
      {series_total:3,series:[{y:'Value'},{y:'Upper'},{name:'Last',y:'Value'}]}),
    config('partial-delete-upper',[32],{series_delete:[1]},
      {series_total:2,series:[{name:'Value'},{name:'Last'}]}),
    config('partial-delete-first',[36],{series_delete:[0]},{series_total:1,series:[{name:'Last'}]}),
    seriesUpdate('unbind-y',[],{y:null},{y:'',point_count:0}),
    seriesUpdate('bind-y',[41],{y:'Value'},{y:'Value',point_count:12}),
    seriesUpdate('zero-y',[194],{y:'Zero'},undefined,output=>assert.ok(seriesPoints(output).every(point=>point.y===0))),
    seriesUpdate('restore-value-y',[195],{y:'Value'},undefined,output=>assert.equal(seriesPoints(output)[0].y,3)),
    seriesUpdate('value-gap',[156],{y:'Value'},undefined,output=>assert.deepEqual(seriesPoints(output)[3],{x:4,y:null})),
    seriesUpdate('delta-gap',[158],{y:'Delta'},undefined,output=>assert.deepEqual(seriesPoints(output)[2],{x:3,y:null})),
    config('delta-as-x',[166],{x:{column:'Delta'},series_update:[{index:0,y:'Upper'}]},{
      x:{column:'Delta'},series:[{point_count:11,sample_points:[{x:-4},{x:-3},{x:-1}]}],
    }),
    axis('step-after-delta',[],'x',{column:'Step'}),
    seriesUpdate('range-crossing',[213],{type:'area_range',y:'Value',y_max:'Size'},
      {type:'area_range',y_max:'Size',trace_count:2}),
    seriesUpdate('range-upper',[],{y_max:'Upper'}),
    options('range-normalize',[214],{rationing:true},undefined,output=>{
      assert.equal(output.series[0].trace_count,2);
      assert.ok(seriesPoints(output).some(point=>Number.isFinite(point.y) && point.y!==3));
      assert.ok(seriesPoints(output).every(point=>point.y===null || point.y>=0 && point.y<=1));
    }),
    options('range-normalize-off',[],{rationing:false}),
    seriesUpdate('spline-range-remember',[],{type:'area_spline'},{type:'area_spline',y_max:''}),
    seriesUpdate('spline-range',[197],{type:'area_spline_range'},{type:'area_spline_range',y_max:'Upper',trace_count:2}),
    seriesUpdate('range-again',[198],{type:'area_range'},{type:'area_range',y_max:'Upper',trace_count:2}),
    seriesUpdate('range-alt-upper',[169],{y_max:'Other'}),
    seriesUpdate('range-clear-upper',[170],{y_max:null},{y_max:''}),
    seriesUpdate('bubble-size',[],{type:'bubble',size_field:'Size'}),
    seriesUpdate('bubble-alt-size',[171],{size_field:'AltSize'},{size_field:'AltSize'},output=>{
      assert.equal(seriesPoints(output)[0].size,1);
      assert.equal(seriesPoints(output)[1].size,0.875);
    }),
    seriesUpdate('bubble-clear-size',[58],{size_field:null},{size_field:''},output=>assert.equal(seriesPoints(output)[0].size,3/9)),
    seriesUpdate('bubble-restore-size',[172],{size_field:'Size'},undefined,output=>assert.equal(seriesPoints(output)[0].size,2/9)),
    seriesUpdate('bubble-negative-size',[215],{size_field:'NegSize'},
      {size_field:'NegSize',sample_points:[{size:null},{size:null},{size:0}]}),
    seriesUpdate('bubble-before-range',[],{size_field:'AltSize'}),
    seriesUpdate('bubble-to-range',[200],{type:'area_range'},{type:'area_range',y_max:'',size_field:''}),
    seriesUpdate('range-back-to-bubble',[199],{type:'bubble'},{type:'bubble',y_max:'',size_field:'AltSize'}),
    seriesUpdate('scatter',[],{type:'scatter'},{type:'scatter',size_field:''}),
    seriesUpdate('scatter-back-to-bubble',[201],{type:'bubble'},{type:'bubble',size_field:'AltSize'}),
    ...['waterfall','error_bar','column_range'].flatMap((type,i)=>[
      seriesUpdate(type+'-start',[],{type,y_max:'Upper'}),
      seriesUpdate(type+'-change',[[202,205,209][i]],{y_max:'Other'}),
      seriesUpdate(type+'-clear',[[203,206,210][i]],{y_max:null},{y_max:''}),
      seriesUpdate(type+'-restore',[[204,207,211][i]],{y_max:'Upper'}),
      ...(type==='error_bar'?[seriesUpdate('error-width',[208],{line_width:5})]:[]),
    ]),
    seriesUpdate('heatmap-color',[],{type:'heatmap',color_field:'Size'}),
    config('heatmap-horizontal',[212],{horizontal:true},{horizontal:true,series:[{type:'heatmap'}]}),
    config('heatmap-vertical',[],{horizontal:false},{horizontal:false}),
    seriesUpdate('heatmap-change-color',[216],{color_field:'Upper'},{color_field:'Upper'},
      output=>assert.equal(seriesPoints(output)[0].z,12)),
    seriesUpdate('heatmap-clear-color',[60],{color_field:null},{color_field:''},
      output=>assert.equal(seriesPoints(output)[0].z,3)),
    seriesUpdate('spline-color-field',[],{type:'spline',color:'#1266AA',color_field:'Size',axis:'right'}),
    seriesUpdate('spline-constant-color',[174],{color:'#8833AA'},{color:'#8833AA',color_field:'Size'}),
    seriesUpdate('spline-clear-color-field',[175],{color_field:null},{color:'#8833AA',color_field:''}),
    seriesUpdate('alpha-series',[303],{color:'#1266AA41'}),
    seriesUpdate('axis-left',[62],{axis:'left'}),
    seriesUpdate('point-size-zero',[223],{point_size:0}),
    seriesUpdate('series-labels-off',[226],{labels_style:'none'}),
    seriesUpdate('label-tooltip-no-binding',[227],{tooltip_style:'label'}),
    axis('label-tooltip-bind',[228],'x',{labels_column:'City'}),
    seriesUpdate('series-tooltip-off',[229],{tooltip_style:'none'}),
    seriesUpdate('series-labels-inherit',[70],{labels_style:'default'}),
    seriesUpdate('series-tooltip-inherit',[230],{tooltip_style:'default'}),
    seriesUpdate('percent-total',[264],{labels_style:'percent_total',tooltip_style:'label_percent_total'},undefined,
      output=>{
        assert.match(output.series[0].text_template,/%\{customdata:%\}<br>\d/);
        template('hover_template',/%\{text\}<br>%\{customdata:%\}<br>\d/)(output);
      }),
    seriesUpdate('zero-total',[157],{y:'Zero'},undefined,template('hover_template',/%\{text\}<br>0$/)),
    config('prepare-axis-cases',[],{
      series_update:[{index:0,type:'line',y:'Value',labels_style:'default',tooltip_style:'default'}],
      series_add:[{type:'line',y:'Upper',axis:'right'}],
    },{series_total:2}),
    axis('grid-x-off',[71],'x',{show_grid:false}),
    axis('grid-x-on',[231],'x',{show_grid:true}),
    axis('scale-x-log',[73],'x',{scale:'log'}),
    axis('log-limits-x',[240],'x',{user_range:true,min:-1,max:30}),
    axis('scale-x-date',[],'x',{column:'Day'},{column:'Day',scale:'datetime'}),
    axis('scale-x-linear',[233],'x',{column:'Step',scale:'linear'}),
    axis('grid-left-off',[76],'left',{show_grid:false}),
    axis('grid-left-on',[234],'left',{show_grid:true}),
    seriesUpdate('all-series-right',[],{axis:'right'}),
    axis('grid-unused-left',[242],'left',{show_grid:false}),
    seriesUpdate('restore-left-series',[],{axis:'left'}),
    axis('scale-left-log',[78],'left',{scale:'log'}),
    axis('scale-left-date',[79],'left',{scale:'datetime'}),
    axis('scale-left-linear',[236],'left',{scale:'linear'}),
    axis('limits-left',[80],'left',{user_range:true,min:0,max:12}),
    axis('reset-limits-left',[243],'left',{user_range:false},{user_range:false,min:null,max:null}),
    axis('dynamic-left-value',[81],'left',{dynamic_data:'value'},undefined,output=>assert.equal(seriesPoints(output)[1].y,4)),
    axis('dynamic-left-percent',[244],'left',{dynamic_data:'percent'},undefined,
      output=>assert.ok(Math.abs(seriesPoints(output)[1].y-4/3)<0.001)),
    axis('dynamic-left-off',[245],'left',{dynamic_data:'none'},undefined,output=>assert.equal(seriesPoints(output)[1].y,7)),
    axis('grid-right-off',[82],'right',{show_grid:false}),
    axis('grid-right-on',[237],'right',{show_grid:true}),
    config('all-series-left',[],{series_update:[{index:1,axis:'left'}]},{series:[{axis:'left'},{axis:'left'}]}),
    axis('free-axis-right-date',[246],'right',{scale:'datetime'}),
    config('apply-right-date',[85],{series_update:[{index:1,axis:'right'}]},
      {axes:{right:{scale:'datetime'}},series:[{axis:'left'},{axis:'right'}]}),
    axis('scale-right-linear',[239],'right',{scale:'linear'}),
    axis('dynamic-right-percent',[87],'right',{dynamic_data:'percent'}),
    axis('dynamic-right-off',[],'right',{dynamic_data:'none'}),
    axis('reversed-right-limits',[88],'right',{user_range:true,min:20,max:5},{user_range:true,min:20,max:5},
      output=>assert.deepEqual(output.viewport.right_range,[5,20])),
    axis('equal-left-limits',[89],'left',{user_range:true,min:4,max:4},undefined,
      output=>assert.deepEqual(output.viewport.left_range,[3,5])),
    axis('equal-right-dates',[250],'right',{scale:'datetime',user_range:true,min:date,max:date},undefined,
      output=>assert.notEqual(...output.viewport.right_range)),
    axis('update-right-date-end',[91],'right',{max:'2026-01-07T12:00:00.000Z'},
      {min:date,max:'2026-01-07T12:00:00.000Z'}),
    axis('clear-right-dates',[],'right',{scale:'linear',user_range:false},{scale:'linear',user_range:false}),
    seriesUpdate('left-zero-base',[],{y:'ZeroBase'}),
    axis('zero-base-percent',[92],'left',{dynamic_data:'percent'},undefined,
      output=>assert.equal(seriesPoints(output)[0].y,null)),
    axis('zero-base-restored',[251],'left',{dynamic_data:'none'},undefined,
      output=>assert.deepEqual(seriesPoints(output).slice(0,4).map(point=>point.y),[0,-1,2,null])),
    config('columns',[],{series_update:[{index:0,type:'column',y:'Value'},{index:1,type:'column',axis:'left'}]},
      {series:[{type:'column'},{type:'column'}]}),
    options('overlay-columns',[98],{grouping:false}),
    options('group-columns',[256],{grouping:true}),
    options('stack-columns',[99],{stacking:'normal'}),
    options('unstack-columns',[258],{stacking:'none'}),
    options('normalized-stack',[],{stacking:'percent',rationing:true}),
    config('rotate-normalized-stack',[261],{horizontal:true},
      {horizontal:true,options:{stacking:'percent',rationing:true}}),
    config('rotate-stack-back',[],{horizontal:false},{horizontal:false}),
    config('unnormalized-lines',[260,270],{options:{stacking:'none',rationing:false},
      series_update:[{index:0,type:'line'},{index:1,type:'line'}]},
      {options:{stacking:'none',rationing:false},series:[{sample_points:[{y:3}]},{sample_points:[{y:12}]}]}),
    config('totals-defaults',[100,101],{options:{labels_style:'percent_total',tooltip_style:'label_percent_total',
      tooltip_shared:true}}, {options:{labels_style:'percent_total',tooltip_style:'label_percent_total',tooltip_shared:true}},
      output=>assert.ok(output.series[0].text_template && output.series[0].hover_template)),
    options('labels-tooltip-off',[262,263,265],{labels_style:'none',tooltip_style:'none',tooltip_shared:false}),
    // CHART-253: Studio 7.4.2 bg.ext.colorfield.Field corrupts translucent chart backgrounds.
    options('opaque-background',[96],{background_color:'#1266AA'}),
    config('rotate-area-with-navigator',[272,273],{horizontal:true,series_update:[{index:0,type:'area'}]},
      {horizontal:true,x:{labels_column:'City'},series:[{type:'area'}]}),
    refusal(viewport('navigator-hidden-while-horizontal',[273],{navigator:{left:0.15}}),'CHART_OPTIONS_CONFLICT'),
    config('rotate-back-with-navigator',[274],{horizontal:false},{horizontal:false,options:{navigator:true}}),
    viewport('restored-navigator-handle',[274],{navigator:{left:0.31}},{},(output,receipts)=>
      assert.notDeepEqual(output.viewport.x_range,receipts.get('rotate-back-with-navigator').viewport.x_range)),
    refusal(config('variant-as-x',[167],{x:{column:'Mixed'}}),'VISUALIZER_FIELD_UNAVAILABLE'),
    refusal(config('variant-as-y',[168],{series_update:[{index:0,y:'Mixed'}]}),'VISUALIZER_FIELD_UNAVAILABLE'),
    options('restore-appearance',[],{title:'',scheme:'default',background_color:null,navigator:false}),
  ];
}

export function chartDatasetCases(node_id,key) {
  const {config,read,refusal}=casesFor(node_id);
  const x={column:'Step',labels_column:'City'};
  const series_add=[{y:'Value'},{y:'Upper',axis:'right'}];
  if (key==='inactive') return [
    refusal(read('inactive-source',[1],{create_if_missing:true}),'VISUALIZER_INACTIVE'),
  ];
  if (key==='variant') return [
    read('variant-card',[295],{create_if_missing:true},{
      fields_total:1,fields:[{name:'Variant',data_type:'dtVariant',can_y:false,can_x:false,can_labels:false}],
      series_total:0,
    }),
    config('variant-null-y',[296],{series_add:[{y:null}]},
      {series:[{y:'',point_count:0,sample_points:[]}]}),
  ];
  if (key==='large') return ['fast','extrema','lttb','fast'].map((decimation,index)=>
    config('decimate-'+index,[94],{options:{decimation},...(index===0?{series_add,x}:{})},
      {options:{decimation},series_total:2},(output,receipts)=>{
        const counts=output.series.map(row=>row.point_count);
        assert.ok(counts.every(count=>count>0 && count<5000));
        if (index>0) assert.deepEqual(counts,receipts.get('decimate-0').series.map(row=>row.point_count));
      }));
  if (key==='one') return [
    config('one-row-setup',[],{series_add,x},{series_total:2}),
    read('one-row',[154],{},{x,series:[
      {point_count:1,sample_points:[{x:1,y:3}]},{point_count:1,sample_points:[{x:1,y:12}]},
    ]}),
  ];
  assert.equal(key,'zero');
  const empty={x,series:[{y:'Value',point_count:0},{y:'Upper',point_count:0}]};
  return [
    config('zero-rows',[155],{series_add,x},empty),
    config('zero-rows-horizontal',[294],{horizontal:true},{...empty,horizontal:true}),
    config('zero-rows-vertical',[294],{horizontal:false},{...empty,horizontal:false}),
  ];
}

if (import.meta.main) {
  const sha=execFileSync('git',['rev-parse','HEAD'],{
    cwd:new URL('../../../../../',import.meta.url),encoding:'utf8',
  }).trim();
  runLive(async context=>{
    const {page,state,execute}=context;
    const metadata={sessionId:'live',workspaceReady:true,workflowRef:state.workflow_ref,
      workspacePreparation:{operation_id:'prepare',state}};
    const runtime=createActionRuntime({
      studioWorkspace:{metadata,loginomUrl:page.url()},pinned:{actions:new Map(),selectors:new Map()},execute,
    });
    const receipts=new Map(), passed=[];
    const run=async cases=>{
      for (const step of cases) {
        const trace={sha,case:step.id,chart_ids:step.chart_ids};
        console.log('CASE',JSON.stringify(trace));
        const result=await runtime.runStudioOp(findStudioOp(step.tool),{
          ...step.args,operation_id:step.id,document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,
        });
        assert.equal(result.error?.code,step.code,step.id+' '+(result.error?.message??''));
        assert.equal(result.status,step.status??'SUCCEEDED',step.id);
        if (step.code) {
          assert.equal(result.effect_possible,false,step.id);
          assert.equal(result.cleanup_complete,true,step.id);
        }
        assert.partialDeepStrictEqual(result.output,step.expected,step.id);
        step.check?.(result.output,receipts);
        receipts.set(step.id,result.output);
        const row={...trace,status:'PASS'};
        passed.push(row);
        console.log('PASS',JSON.stringify(row));
      }
    };
    const node_id=await seedChartSource(context,{key:'main',position:{x:240,y:160}});
    await run(chartCases(node_id));
    const {config,read,refusal}=casesFor(node_id);
    const original=receipts.get('styled-chart').view_guid;
    await run([{
      id:'second-chart-setup',chart_ids:[],tool:'dock_visualizer_chart_manage',
      args:{node_id,output_port:'Output_Data-0',action:'card_clone',view_guid:original},
      expected:{...common,action:'card_clone',view_guid:original},
    }]);
    const clone=receipts.get('second-chart-setup').cloned_view_guid;
    assert.notEqual(clone,original);
    await run([
      refusal(read('ambiguous-chart',[7],{}),'VISUALIZER_CARD_REQUIRED'),
      config('select-chart-guid',[7],{view_guid:clone,options:{title:'Selected chart'}},
        {view_guid:clone,options:{title:'Selected chart'}}),
      read('original-chart-separate',[7],{view_guid:original},{view_guid:original,options:{title:''}}),
    ]);
    const datasets=[
      {key:'inactive',position:{x:240,y:300},inactive:true},
      {key:'zero',position:{x:240,y:440},rowCount:0},
      {key:'one',position:{x:480,y:160},rowCount:1},
      {key:'variant',position:{x:480,y:300},variantOnly:true},
      {key:'large',position:{x:480,y:440},rowCount:5000},
    ];
    for (const dataset of datasets) {
      const fixture=await seedChartSource(context,dataset);
      await run(chartDatasetCases(fixture,dataset.key));
    }
    return passed;
  }).then(report=>{
    console.log(JSON.stringify({sha,...report}));
  }).catch(error=>{
    console.error('Studio Chart smoke failed',error.message);
    process.exitCode=1;
  });
}
