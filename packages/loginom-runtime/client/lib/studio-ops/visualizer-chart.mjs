import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {chartSurface} from './visualizer-chart-browser.mjs';
import {boundChartReceipt,renderChartSeries} from './visualizer-chart-preview.mjs';

const actionKey='visualizer.chart', uncertain='CHART_CONFIGURATION_UNCONFIRMED';
const receiptBudget=USER_PREVIEW_WIRE_BUDGET-1000;
const surfaceCode=`(rt,state)=>(${chartSurface})(rt,state,${renderChartSeries})`;
const types=[
  'line','area','spline','column','area_range','area_spline','area_spline_range',
  'bubble','scatter','waterfall','error_bar','polygon','column_range','heatmap',
];
const scales=['linear','log','datetime'];
const extras={y_max:['area_range','area_spline_range','waterfall','error_bar','column_range'],size_field:['bubble']};
const configKeys=['x','horizontal','series_add','series_update','series_move','series_delete'];
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=
  visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'}, index={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const nil={const:null};
const binding={oneOf:[{...str,minLength:1,maxLength:200},nil]};
const list=(items,limits={})=>({type:'array',items,...limits});
const edits=items=>list(items,{minItems:1,maxItems:20});
const links={y:binding,y_max:binding,color_field:binding,size_field:binding};
const seriesPatch={name:{...str,maxLength:200},type:{enum:types},...links};
const xPatch={column:binding,labels_column:binding,scale:{enum:scales}};
const scalar={oneOf:[str,{type:'number'},bool,nil]};
const output=shape({
  ...identity,port_guid:view_guid,view_guid,created:bool,returned_to_scenario:bool,package_saved:{const:false},
  fields:list(shape({name:str,label:str,data_type:str,can_x:bool,can_y:bool,can_labels:bool})),
  fields_total:index,fields_truncated:bool,
  x:shape({column:str,labels_column:str,scale:xPatch.scale}),horizontal:bool,
  series:list(shape({
    index,name:str,type:seriesPatch.type,y:str,y_max:str,color_field:str,size_field:str,visible:bool,
    trace_count:index,point_count:index,sample_points:list(shape({x:scalar,y:scalar,z:scalar},['x','y']),{maxItems:8}),
  })),
  series_total:index,series_truncated:bool,
});

export const visualizerChartOp={
  tool:{
    name:'dock_visualizer_chart',
    description:[
      'Read/configure Chart on active tabular port. view_guid selects card.',
      'create_if_missing defaults to configure. return_to_scenario defaults true.',
      'x:{column,labels_column,scale:linear/log/datetime}, horizontal.',
      'series_add/update:[{y,name,type,y_max,color_field,size_field}] with index for update.',
      'series_move:{from_index,to_index}, series_delete:[indexes] or all. Zero-based.',
      'null clears bindings. y:null needs no numeric field.',
      'fields_total/series_total count all. fields_truncated/series_truncated flag omissions.',
      'Types: line,area,spline,column,area_range,area_spline,area_spline_range,bubble,scatter,waterfall,error_bar,polygon,column_range,heatmap.',
      'y_max for ranges, waterfall, error_bar. size_field for bubble.',
      'VISUALIZER_ refusals: SCENARIO_REQUIRED,VARIABLE_PORT,TREE_PORT,INACTIVE,CARD_NOT_FOUND,CARD_REQUIRED,FIELD_UNAVAILABLE,PREFLIGHT.',
      'CHART_SERIES_OUT_OF_RANGE, CHART_EXTRA_FIELD_UNSUPPORTED, CHART_HEATMAP_DATETIME_UNSUPPORTED.',
      'Inspect CHART_CONFIGURATION_UNCONFIRMED. No package Save.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:['read','configure']},view_guid,create_if_missing:bool,
      return_to_scenario:{...bool,default:true},x:shape(xPatch,[]),horizontal:bool,
      series_add:edits(shape(seriesPatch,[])),series_update:edits(shape({index,...seriesPatch},['index'])),
      series_move:shape({from_index:index,to_index:index}),
      series_delete:{oneOf:[list(index,{minItems:1}),{const:'all'}]},
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:90_000,output_schema:output},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  prepare(request,context) {
    const {action,x,series_update}=request;
    const patches=configKeys.filter(key=>Object.hasOwn(request,key));
    if (action==='configure' ? !patches.length : patches.length)
      throw Error('Provide chart settings only for configure, with at least one setting.');
    if (x && !Object.keys(x).length || series_update?.some(patch=>Object.keys(patch).length===1))
      throw Error('Provide at least one change in x and each series_update item.');
    return prepareStudioScenario({
      create_if_missing:action==='configure',return_to_scenario:true,...request,
    },context,{extraTask:{actionKey,uncertain,types,scales,extras,receiptBudget}});
  },
  browserCode:task=>makeStudioBrowserCode(runChart,task,surfaceCode,planChart,makeStudioReceipt,boundChartReceipt),
  verifyCode:task=>makeStudioVerifyCode(runChart,task,surfaceCode,planChart,makeStudioReceipt,boundChartReceipt),
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const result=outcome.output;
    if (outcome.phase!=='verified' || Object.keys(identity).some(key=>result[key]!==parameters[key])
      || parameters.view_guid && (result.view_guid!==parameters.view_guid || result.created)
      || result.created && !parameters.create_if_missing
      || result.returned_to_scenario!==parameters.return_to_scenario
      || parameters.horizontal!==undefined && result.horizontal!==parameters.horizontal
      || Object.entries(parameters.x??{}).some(([key,value])=>result.x[key]!==(value??''))
      || parameters.series_delete==='all' && (result.series_total!==0 || result.series.length!==0)
      || result.series.some((series,i)=>series.index!==i || series.sample_points.length>series.point_count))
      throw Error('Chart receipt differs from the admitted request');
    if (result.fields.length>result.fields_total
      || result.fields_truncated!==(result.fields.length<result.fields_total)
      || result.series.length>result.series_total
      || result.series_truncated!==(result.series.length<result.series_total)
      || previewWireSize(outcome)+Buffer.byteLength(JSON.stringify(outcome))>receiptBudget)
      throw Error('Chart receipt exceeds its preview bounds');
  },
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original operation before applying Chart settings again.',
};

function planChart(task,state,fields) {
  const request=task.parameters;
  const refusal=code=>({refusal:code});
  const unavailable=()=>refusal('VISUALIZER_FIELD_UNAVAILABLE');
  const hasField=(value,role)=>value==null || fields.some(field=>field.name===value && field[role]);
  const x={...state.x};
  for (const [key,value] of Object.entries(request.x??{})) {
    if (key==='scale') continue;
    if (!hasField(value,key==='column'?'can_x':'can_labels')) return unavailable();
    x[key]=value??'';
  }
  const pickedDate=Boolean(request.x?.column && request.x.column!==state.x.column
    && fields.some(field=>field.name===request.x.column && field.data_type==='dtDateTime'));
  x.scale=request.x?.scale??(pickedDate?'datetime':x.scale);

  const series=state.series.map(row=>({...row}));
  const updates=[], additions=[];
  for (const patch of [...request.series_update??[],...request.series_add??[]]) {
    const {index,...changes}=patch;
    const old=index===undefined?null:series[index];
    if (index!==undefined && !old) return refusal('CHART_SERIES_OUT_OF_RANGE');
    const type=changes.type??old?.type??'line';
    for (const key of ['y','y_max','color_field','size_field']) {
      if (!Object.hasOwn(changes,key)) continue;
      if (task.extras[key] && !task.extras[key].includes(type)) return refusal('CHART_EXTRA_FIELD_UNSUPPORTED');
      if (!hasField(changes[key],'can_y')) return unavailable();
      changes[key]??='';
    }
    const row={...old,...changes,type};
    if (!old) {
      additions.push(row);
      series.push(row);
    } else {
      updates.push({index,row:{name:old.name,...changes,type}});
      series[index]=row;
    }
  }
  const move=request.series_move;
  if (move) {
    if (move.from_index>=series.length || move.to_index>=series.length) return refusal('CHART_SERIES_OUT_OF_RANGE');
    series.splice(move.to_index,0,series.splice(move.from_index,1)[0]);
  }
  const deletes=request.series_delete==='all'?series.map((_,i)=>i):[...new Set(request.series_delete??[])];
  if (deletes.some(i=>i>=series.length)) return refusal('CHART_SERIES_OUT_OF_RANGE');
  const remaining=series.filter((_,i)=>!deletes.includes(i));
  const heatmap=remaining.some(row=>row.type==='heatmap');
  if (x.scale==='datetime' && heatmap) return refusal('CHART_HEATMAP_DATETIME_UNSUPPORTED');
  return {
    x,series:remaining,updates,additions,move,deletes,
    axesFirst:state.x.scale==='datetime' && heatmap,
    horizontal:request.horizontal??state.horizontal,
  };
}

async function runChart(page,task,runtime,poll,evaluate,surface,plan,receipt,boundReceipt) {
  const q=task.parameters;
  const {document_id,workflow_id,node_id,output_port}=q;
  let port, view, modal, effect=false, launched=false, entered=false, returned=false, created=false, stage='scenario';
  const inspect=(step,arg)=>{
    stage=step;
    return evaluate(page,task,runtime,surface,{task,step,arg,port,view,modal});
  };
  const wait=(step,arg,deadline=task.deadline-5000)=>{
    stage=step;
    return poll(page,deadline,()=>inspect(step,arg),{label:step});
  };
  const mouse=point=>page.mouse.click(point.x,point.y,point.clickCount?{clickCount:point.clickCount}:undefined);
  const click=async(step,arg,{mutation=false,cleanup=false}={})=>{
    const point=await wait(step,arg,cleanup?task.deadline:undefined);
    effect ||= mutation;
    await mouse(point);
  };
  const outcome=(status,code=null,output={},cleanupComplete=true)=>receipt(task,{
    actionKey:task.actionKey,status,output,effectPossible:effect,cleanupComplete,code,
    message:code?code+' (stage='+stage+')':null,
  });
  const close=async(apply=false)=>{
    await click(apply?'apply':'cancel',null,{mutation:apply,cleanup:!apply});
    await wait('editor_closed',null,task.deadline);
    modal=undefined;
  };
  const returnToGraph=async()=>{
    if (await inspect('on_graph')) {
      if (!entered || !await inspect('stable_graph')) throw Error('Graph transition unconfirmed');
    } else {
      await click('breadcrumb',null,{cleanup:true});
      await wait('stable_graph',null,task.deadline);
    }
    returned=true;
  };
  const remember=result=>inspect('remember',result);
  const refuse=async code=>{
    if (launched) await returnToGraph();
    const result=outcome('NOT_APPLIED',code);
    await remember(result);
    return result;
  };
  const editor=async kind=>{
    modal=kind;
    await click('open_editor',kind);
    await wait('editor_ready');
  };
  const setLinks=async values=>{
    for (const [suffix,value] of Object.entries(values)) {
      if (value===undefined) continue;
      const {clear}=await wait('set_link',{suffix,value});
      if (clear) {
        await mouse(clear);
        await wait('check_cleared',suffix);
      }
    }
  };
  const axis=async target=>{
    await editor('axes');
    const initial=await wait('axis_state');
    if (!target || Object.keys(target).every(key=>target[key]===initial[key])) {
      await close();
      return initial;
    }
    await setLinks({LinkEditor:target.column,'LinkEditor-1':target.labels_column});
    await wait('set_scale',target.scale);
    await close(true);
    return axis();
  };
  const seriesState=async()=>{
    await editor('series');
    const rows=await wait('series_state');
    await close();
    return rows;
  };
  const editSeries=async(index,row)=>{
    const editable=await wait('select_series',{index,type:row.type});
    await setLinks({
      'LinkEditor-2':row.y,
      'LinkEditor-3':editable.y_max?row.y_max:undefined,
      'LinkEditor-4':row.color_field,
      'LinkEditor-5':editable.size_field?row.size_field:undefined,
    });
    if (row.name!==undefined) await wait('set_title',row.name);
  };

  if (task.verifyOnly) return inspect('recover');
  try {
    if (!await inspect('on_graph')) return outcome('NOT_APPLIED','VISUALIZER_SCENARIO_REQUIRED');
    const target=await wait('target');
    if (target.refusal) return await refuse(target.refusal);
    port=target.guid;
    const source=await inspect('source');
    const position=await wait('select_node');
    if (position.hover) {
      await page.mouse.move(position.hover.x,position.hover.y);
    }
    const selection=position.hover?await wait('select_node'):position;
    if (selection.point) await mouse(selection.point);
    const launch=await wait('launch');
    launched=true;
    await mouse(launch);
    const inventory=await wait('inventory');
    entered=true;
    view=q.view_guid??inventory.matches[0];
    if (q.view_guid && !inventory.matches.includes(view)) return await refuse('VISUALIZER_CARD_NOT_FOUND');
    if (!q.view_guid && inventory.matches.length>1) return await refuse('VISUALIZER_CARD_REQUIRED');
    if (!view && !q.create_if_missing) return await refuse('VISUALIZER_CARD_NOT_FOUND');

    if (!view) {
      if (q.action==='configure') {
        const blank={x:{column:'',labels_column:'',scale:'linear'},series:[],horizontal:false};
        const preflight=plan(task,blank,source.fields);
        if (preflight.refusal) return await refuse(preflight.refusal);
      }
      await click('vendor');
      await click('add_card',inventory.all,{mutation:true});
      view=await wait('new_card',inventory.all);
      created=true;
    }
    await click('card');
    const info=await wait('chart');
    let x=await axis(), rows=await seriesState();
    let horizontal=info.horizontal;
    if (q.action==='configure') {
      const expected=plan(task,{x,series:rows,horizontal},info.fields);
      if (expected.refusal) {
        if (effect) throw Error(expected.refusal);
        return await refuse(expected.refusal);
      }
      const applyAxes=async()=>{
        if (JSON.stringify(x)!==JSON.stringify(expected.x)) x=await axis(expected.x);
      };
      if (expected.axesFirst) {
        await applyAxes();
        await wait('render',{x,rows,rowCount:source.rowCount,horizontal});
      }
      if (expected.updates.length || expected.additions.length || expected.deletes.length
        || expected.move && expected.move.from_index!==expected.move.to_index) {
        await editor('series');
        for (const {index,row} of expected.updates) await editSeries(index,row);
        for (const row of expected.additions) {
          const index=await wait('editor_count');
          const {point,hasMenu}=await wait('add_series');
          await mouse(point);
          if (hasMenu) {
            const label=info.fields.find(field=>field.name===row.y)?.label;
            const menuWaitMs=2000, reopenAt=Date.now()+menuWaitMs;
            const choice=await poll(page,task.deadline-5000,()=>
              inspect('series_choice',{label,reopen:Date.now()>=reopenAt}),{label:'series_choice'});
            await mouse(choice);
            if (choice.reopen) {
              const deadline=Math.min(task.deadline-5000,Date.now()+menuWaitMs);
              await mouse(await wait('series_choice',{label},deadline));
            }
          }
          await wait('series_added',index);
          await editSeries(index,row);
        }
        const move=expected.move;
        if (move) {
          const delta=Math.sign(move.to_index-move.from_index);
          for (let i=move.from_index;i!==move.to_index;i+=delta) {
            await click('move_series',{index:i,delta});
            await wait('verify_move',{to:i+delta});
          }
        }
        for (const index of expected.deletes) {
          await click('delete_series',index);
          await wait('verify_delete',index);
        }
        const {enabled}=await wait('apply_enabled');
        await close(enabled);
        rows=await seriesState();
      }
      if (!expected.axesFirst) await applyAxes();
      if (horizontal!==expected.horizontal) {
        await click('invert',null,{mutation:true});
        horizontal=(await wait('chart',expected.horizontal)).horizontal;
      }
      if (JSON.stringify(x)!==JSON.stringify(expected.x) || expected.series.length!==rows.length
        || expected.series.some((row,i)=>Object.entries(row).some(([key,value])=>rows[i][key]!==value)))
        throw Error('Unexpected chart settings');
    }
    const observation={x,rows,rowCount:source.rowCount,horizontal};
    let signature;
    const series=await poll(page,task.deadline-5000,async()=>{
      const current=await inspect('render',observation);
      if (!current) return null;
      const next=JSON.stringify(current);
      const stable=signature===next;
      signature=next;
      return stable?current:null;
    },{label:'render'});
    const result=boundReceipt(outcome('SUCCEEDED',null,{
      document_id,workflow_id,node_id,output_port,port_guid:port,view_guid:view,created,
      returned_to_scenario:q.return_to_scenario,fields:info.fields,x,horizontal,series,
    }),task.receiptBudget);
    // An open chart is rechecked against the original render, including omitted samples.
    await remember({result,observation,series:q.return_to_scenario?undefined:series});
    if (q.return_to_scenario) await returnToGraph();
    return result;
  } catch {
    const failedStage=stage;
    let clean=!launched || returned;
    if (launched && !returned) {
      try {
        if (modal) {
          if (await inspect('editor_present')) await close();
          modal=undefined;
        }
        await returnToGraph();
        clean=true;
      } catch {}
    }
    stage=failedStage;
    return effect || !clean
      ?outcome('AMBIGUOUS',task.uncertain,{},clean)
      :outcome('NOT_APPLIED','VISUALIZER_PREFLIGHT',{},true);
  }
}
