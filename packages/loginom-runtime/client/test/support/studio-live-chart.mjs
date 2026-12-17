import assert from 'node:assert/strict';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {runLive} from './studio-live.mjs';

// Node 24, isolated Studio 7.4.2 account and the pinned Chromium.
// bash scripts/studio-capabilities/run-cli-attempt.sh "$LOCKS" 900 -- node packages/loginom-runtime/client/test/support/studio-live-chart.mjs
async function seedChartSource({page,state,execute},{variantOnly=false}={}) {
  const targetBuild='7.4.2', targetOrigin=new URL(page.url()).origin;
  const redactor=createRedactor();
  const runtime=createActionRuntime({
    targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},execute,onRecord:async event=>event,
    ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const result=await runtime.runNodeApply({
    operation_id:variantOnly?'chart-variant-source':'chart-smoke-source',
    contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,
    target:{kind:'new',type:'programming.javascript',position:{x:240,y:variantOnly?320:160}},
    mode:'script',inputs:[],mappings:[],finish:'execute',read:{ports:[0],sample_rows:4,require_exact_numbers:false},
    budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    parameters:{
      schema_mode:'code',input_state:'unconnected',
      source_text:variantOnly?`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([{Name:"Variant",DataType:DataType.Variant}]);
OutputTable.Append();
OutputTable.Set("Variant","sample");`:`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"Step",DataType:DataType.Integer},{Name:"Value",DataType:DataType.Float},
  {Name:"Upper",DataType:DataType.Float},{Name:"Day",DataType:DataType.DateTime},
  {Name:"City",DataType:DataType.String}
]);
for (const [step,value,city] of [[1,11,"A"],[2,17,"B"],[3,12,"C"],[4,14,"D"]]) {
  OutputTable.Append();
  OutputTable.Set("Step",step);
  OutputTable.Set("Value",value);
  OutputTable.Set("Upper",value+4);
  OutputTable.Set("Day",new Date(2026,0,step));
  OutputTable.Set("City",city);
}`,
    },
  });
  assert.equal(result.status,'SUCCEEDED',result.error?.code);
  return result.output.node.node_id;
}

export function chartCases(node_id) {
  const tool='dock_visualizer_chart', output_port='Output_Data-0';
  const types=findStudioOp(tool).tool.inputSchema.properties.series_add.items.properties.type.enum;
  const config=(id,args={},expected={})=>({id,tool,args:{node_id,output_port,action:'configure',...args},expected});
  const read=(id,create_if_missing,expected)=>({
    id,tool,args:{node_id,output_port,action:'read',create_if_missing},expected,
  });
  const series_add=types.map(type=>({
    type,y:'Value',name:type==='line'?'':type,color_field:'Upper',
    ...(['area_range','area_spline_range','waterfall','error_bar','column_range'].includes(type)?{y_max:'Upper'}:{}),
    ...(type==='bubble'?{size_field:'Upper'}:{}),
  }));
  const common={returned_to_scenario:true,package_saved:false};
  const styledAxes={
    x:{column:'Step',scale:'linear',title:'Шаг'},
    left:{title:'Значение'},
    right:{title:'Верхняя граница',scale:'log',user_range:true,min:1,max:100,dynamic_data:'value'},
  };
  const styledSeries=[
    {y:'Value',axis:'left',color:'#1266AA',line_width:3,point_size:6},
    {y:'Upper',axis:'right'},
  ];
  const styledOptions={
    title:'Проверка оформления',scheme:'plotly_white',background_color:'#1266AA',legend:'none',navigator:true,
  };
  const resetAxes={
    x:{title:''},left:{title:''},right:{title:'',user_range:false,scale:'linear',dynamic_data:'none'},
  };
  const resetOptions={title:'',scheme:'default',background_color:null,legend:'right',navigator:false};
  return [
    {...read('no-card',false,{}),status:'NOT_APPLIED',code:'VISUALIZER_CARD_NOT_FOUND'},
    read('blank-chart',true,{...common,created:true,series:[]}),
    config('all-series',{series_add,x:{column:'Step',labels_column:'City'}},{
      ...common,created:false,x:{column:'Step',labels_column:'City',scale:'linear'},
      series:series_add.map(row=>({...row,trace_count:['area_range','area_spline_range'].includes(row.type)?2:1})),
    }),
    {...config('heatmap-datetime-refusal',{x:{column:'Day'}}),
      status:'NOT_APPLIED',code:'CHART_HEATMAP_DATETIME_UNSUPPORTED'},
    config('datetime',{
      series_update:[{index:13,type:'line',y:null}],series_move:{from_index:13,to_index:0},
      x:{column:'Day'},horizontal:true,
    },{...common,horizontal:true,x:{column:'Day',labels_column:'City',scale:'datetime'},
      series:[{index:0,type:'line',y:'',trace_count:0,point_count:0},...types.slice(0,13).map(type=>({type}))]}),
    config('delete-all',{series_delete:'all'},{...common,series:[],x:{column:'Day',labels_column:'City'}}),
    read('retained-card',false,{...common,created:false,series:[],x:{column:'Day',labels_column:'City'}}),
    config('axes-style-options',{
      axes:styledAxes,series_add:styledSeries,options:styledOptions,horizontal:false,
    },{
      ...common,axes:styledAxes,series:styledSeries,options:styledOptions,horizontal:false,
    }),
    config('reset-style-options',{
      axes:resetAxes,series_update:[{index:0,color:null,line_width:2,point_size:4}],options:resetOptions,
    },{
      ...common,axes:resetAxes,series:[{y:'Value',color:null,line_width:2,point_size:4},{y:'Upper',axis:'right'}],
      options:resetOptions,
    }),
  ];
}

if (import.meta.main) {
  runLive(async context=>{
    const passed=await context.run(chartCases(await seedChartSource(context)));
    const node_id=await seedChartSource(context,{variantOnly:true});
    return [...passed,...await context.run([{
      id:'CHART-296',tool:'dock_visualizer_chart',
      args:{node_id,output_port:'Output_Data-0',action:'configure',series_add:[{y:null}]},
      expected:{
        returned_to_scenario:true,package_saved:false,fields_total:1,
        fields:[{name:'Variant',data_type:'dtVariant',can_y:false}],
        series:[{y:'',point_count:0,sample_points:[]}],
      },
    }])];
  }).then(report=>{
    console.log(JSON.stringify(report));
  }).catch(error=>{
    console.error('Studio Chart smoke failed',error.name);
    process.exitCode=1;
  });
}
