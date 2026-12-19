import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {previewWireSize,USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {chartSurface} from './visualizer-chart-browser.mjs';
import {applyChartUi,chartUi} from './visualizer-chart-viewport.mjs';
import {boundChartReceipt,renderChartSeries} from './visualizer-chart-preview.mjs';
import {
  axesSchema,chartControls,chartFields,chartValue,chartX,optionsOutput,optionsPatch,
  planChart,seriesStyle,seriesStyleOutput,
} from './visualizer-chart-options.mjs';

const actionKey='visualizer.chart', uncertain='CHART_CONFIGURATION_UNCONFIRMED';
const receiptBudget=USER_PREVIEW_WIRE_BUDGET-1000;
const surfaceCode=`(rt,state)=>(${chartSurface})(rt,state,${renderChartSeries},${chartControls},${chartUi})`;
const types=[
  'line','area','spline','column','area_range','area_spline','area_spline_range',
  'bubble','scatter','waterfall','error_bar','polygon','column_range','heatmap',
];
const scales=chartFields.axis.scale[1];
const extras={y_max:['area_range','area_spline_range','waterfall','error_bar','column_range'],size_field:['bubble']};
const configKeys=['x','axes','options','horizontal','series_add','series_update','series_move','series_delete','viewport','fields_panel'];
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
const seriesPatch={name:{...str,maxLength:200},type:{enum:types},...links,...seriesStyle};
const xPatch={column:binding,labels_column:binding,scale:{enum:scales}};
const xBindings={column:str,labels_column:str};
const scalar={oneOf:[str,{type:'number'},bool,nil]};
const dragMode={enum:['zoom','pan']};
const zoomAction={enum:['zoom_in','zoom_out','reset_y','reset_all']};
const fraction=(minimum,maximum)=>({type:'number',minimum,maximum});
const boxEdge=fraction(0.02,0.98), panDelta=fraction(-0.8,0.8), navigatorEdge=fraction(0,1);
const viewportPatch=shape({
  drag_mode:dragMode,zoom_action:zoomAction,
  box_zoom:shape({x0:boxEdge,x1:boxEdge,y0:boxEdge,y1:boxEdge},[]),
  pan:shape({dx:panDelta,dy:panDelta},[]),
  navigator:shape({left:navigatorEdge,right:navigatorEdge,shift:navigatorEdge},[]),
},[]);
const range={oneOf:[list(scalar,{minItems:2,maxItems:2}),nil]};
const autorange={oneOf:[bool,nil]};
const fieldPanel={
  visible:bool,width:{type:'integer',minimum:120,maximum:800},
  sort:{enum:['none','asc','desc']},search:{...str,maxLength:100},
};
const output=shape({
  ...identity,port_guid:view_guid,view_guid,created:bool,returned_to_scenario:bool,package_saved:{const:false},
  fields:list(shape({name:str,label:str,data_type:str,can_x:bool,can_y:bool,can_labels:bool})),
  fields_total:index,fields_truncated:bool,
  viewport:shape({
    drag_mode:dragMode,x_range:range,left_range:range,right_range:range,
    x_autorange:autorange,left_autorange:autorange,right_autorange:autorange,
  }),
  fields_panel:shape({...fieldPanel,width:{type:'number'},search:str,visible_field_names:list(str)}),
  x:shape({...xBindings,scale:xPatch.scale}),axes:axesSchema(xBindings,true),options:optionsOutput,horizontal:bool,
  series:list(shape({
    index,name:str,type:seriesPatch.type,y:str,y_max:str,color_field:str,size_field:str,visible:bool,...seriesStyleOutput,
    trace_count:index,point_count:index,text_template:{...str,maxLength:120},hover_template:{...str,maxLength:120},
    sample_points:list(shape({x:scalar,y:scalar,z:scalar,size:{oneOf:[{type:'number'},nil]}},['x','y']),{maxItems:8}),
  },['index','name','type','y','y_max','color_field','size_field','visible',...Object.keys(seriesStyleOutput),
    'trace_count','point_count','sample_points'])),
  series_total:index,series_truncated:bool,
});

export const visualizerChartOp={
  tool:{
    name:'dock_visualizer_chart',
    description:[
      'Read/configure Chart on active table output. view_guid selects card. No package Save.',
      'create_if_missing defaults to configure. return_to_scenario defaults true.',
      'axes:{x,left,right} controls bindings, scales, bounds and Y dynamics. Use x or axes.x.',
      'options sets appearance, stacking, legend and navigator. horizontal sets orientation.',
      'viewport controls drag mode, zoom/reset, box selection, pan and navigator. fields_panel controls visibility, width, sorting and search.',
      'series_add/update sets type, bindings and style. series_update.visible uses the legend. Null clears bindings or resets colors.',
      'series_move:{from_index,to_index} accepts a zero-based index, front or back. series_delete takes indexes or all.',
      'Receipt totals and truncation flags show omissions. See references/studio/visualizer-chart.md for enums and refusals.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:['read','configure']},view_guid,create_if_missing:bool,
      return_to_scenario:{...bool,default:true},horizontal:bool,
      x:shape(xPatch,[]),axes:axesSchema({column:binding,labels_column:binding}),options:optionsPatch,
      series_add:edits(shape(seriesPatch,[])),series_update:edits(shape({index,...seriesPatch,visible:bool},['index'])),
      series_move:shape({from_index:index,to_index:{oneOf:[index,{enum:['front','back']}]}}),
      viewport:viewportPatch,fields_panel:shape(fieldPanel,[]),
      series_delete:{oneOf:[list(index,{minItems:1}),{const:'all'}]},
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:90_000,output_schema:output},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  prepare(request,context) {
    const {action,x,axes,options,series_update,viewport,fields_panel}=request;
    const patches=configKeys.filter(key=>Object.hasOwn(request,key));
    if (action==='configure' ? !patches.length : patches.length)
      throw Error('Provide chart settings only for configure, with at least one setting.');
    if (x && axes?.x) throw Error('Use either x or axes.x.');
    const settings=[x,axes,options,viewport,fields_panel,...Object.values(axes??{})];
    if (settings.some(patch=>patch && !Object.keys(patch).length)
      || series_update?.some(patch=>Object.keys(patch).length===1))
      throw Error('Provide at least one change in each settings object and series_update item.');
    return prepareStudioScenario({
      create_if_missing:action==='configure',return_to_scenario:true,...request,
    },context,{extraTask:{actionKey,uncertain,types,extras,chartFields,receiptBudget}});
  },
  browserCode:task=>makeStudioBrowserCode(runChart,task,surfaceCode,planChart,chartValue,chartX,makeStudioReceipt,boundChartReceipt,applyChartUi),
  verifyCode:task=>makeStudioVerifyCode(runChart,task,surfaceCode,planChart,chartValue,chartX,makeStudioReceipt,boundChartReceipt,applyChartUi),
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const result=outcome.output;
    const agrees=(actual,patch)=>Object.entries(patch??{}).every(([key,value])=>
      actual[key]===(['column','labels_column'].includes(key)?value??'':chartValue(key,value)));
    const requestedView=parameters.viewport;
    const mode=requestedView?.drag_mode??(requestedView?.box_zoom?'zoom':requestedView?.pan?'pan':null);
    const visibility=new Map((parameters.series_update??[]).filter(row=>row.visible!==undefined)
      .map(row=>[row.index,row.visible]));
    const deleted=Array.isArray(parameters.series_delete)?new Set(parameters.series_delete):new Set();
    const moved=parameters.series_move;
    const to=moved?.to_index==='front'?result.series_total+deleted.size-1:moved?.to_index==='back'?0:moved?.to_index;
    const visibilityMismatch=parameters.series_delete!=='all' && [...visibility].some(([index,target])=>{
      let position=index;
      if (moved) {
        if (index===moved.from_index) position=to;
        else if (index>moved.from_index && index<=to) position--;
        else if (index<moved.from_index && index>=to) position++;
      }
      if (deleted.has(position)) return false;
      const row=result.series[position-[...deleted].filter(i=>i<position).length];
      return row && row.visible!==target;
    });
    if (outcome.phase!=='verified' || Object.keys(identity).some(key=>result[key]!==parameters[key])
      || parameters.view_guid && (result.view_guid!==parameters.view_guid || result.created)
      || result.created && !parameters.create_if_missing
      || result.returned_to_scenario!==parameters.return_to_scenario
      || parameters.horizontal!==undefined && result.horizontal!==parameters.horizontal
      || !agrees(result.x,chartX(result.axes.x)) || !agrees(result.x,parameters.x)
      || Object.entries(parameters.axes??{}).some(([name,patch])=>!agrees(result.axes[name],patch))
      || !agrees(result.options,parameters.options)
      || !agrees(result.fields_panel,parameters.fields_panel)
      || mode && result.viewport.drag_mode!==mode
      || visibilityMismatch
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

async function runChart(page,task,runtime,poll,evaluate,surface,plan,normalize,projectX,receipt,boundReceipt,applyUi) {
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
  const mutate=async action=>{
    effect=true;
    return action();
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
  const readEditor=async(kind,step)=>{
    await editor(kind);
    const state=await wait(step);
    await close();
    return state;
  };
  const applyFields=async(step,arg)=>{
    const {point}=await wait(step,arg);
    if (point) {
      await mouse(point);
      if ((await wait(step,arg)).point) throw Error('Chart color did not reset');
    }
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
    const style=Object.fromEntries(Object.keys(task.chartFields.series)
      .filter(key=>Object.hasOwn(row,key)).map(key=>[key,row[key]]));
    if (Object.keys(style).length) await applyFields('set_series_style',style);
  };

  if (task.verifyOnly) {
    const result=await inspect('recover');
    if (result.status!=='SUCCEEDED' || result.output.returned_to_scenario) return result;
    ({port_guid:port,view_guid:view}=result.output);
    try {
      const axes=await readEditor('axes','axis_state');
      const rows=await readEditor('series','series_state');
      const options=await readEditor('options','options_state');
      return await inspect('recover_settings',{axes,rows,options});
    } finally {
      if (modal && await inspect('editor_present')) await close();
    }
  }
  try {
    if (!await inspect('on_graph')) return outcome('NOT_APPLIED','VISUALIZER_SCENARIO_REQUIRED');
    const target=await wait('target');
    if (target.refusal) return await refuse(target.refusal);
    port=target.guid;
    const source=await wait('source');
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
        const axis={scale:'linear',user_range:false,min:null,max:null};
        const blank={axes:{x:{...axis,column:'',labels_column:''},left:axis,right:axis},
          options:{stacking:'none'},series:[],horizontal:false};
        const preflight=plan(task,blank,source.fields,normalize);
        if (preflight.refusal) return await refuse(preflight.refusal);
      }
      await click('vendor');
      await click('add_card',inventory.all,{mutation:true});
      view=await wait('new_card',inventory.all);
      created=true;
    }
    await click('card');
    const info=await wait('chart');
    let axes=await readEditor('axes','axis_state'), rows=await readEditor('series','series_state');
    let options=await readEditor('options','options_state');
    let x=projectX(axes.x);
    let horizontal=info.horizontal;
    if (q.action==='configure') {
      const expected=plan(task,{...info,axes,options,series:rows,horizontal},info.fields,normalize);
      if (expected.refusal) {
        if (effect) throw Error(expected.refusal);
        return await refuse(expected.refusal);
      }
      if (q.viewport && rows.length && !q.series_add?.length) {
        const {box_zoom,pan,drag_mode,zoom_action}=q.viewport;
        const mode=drag_mode??(box_zoom?'zoom':pan?'pan':null);
        const zoomButtons={zoom_in:'btnZoomIn',zoom_out:'btnZoomOut',reset_y:'btnZoomYReset',reset_all:'btnZoomReset'};
        const controls=[mode==='zoom'?'btnPointer':mode==='pan'?'btnHand':null,zoomButtons[zoom_action]];
        for (const control of controls.filter(Boolean)) {
          if (!(await wait('toolbar',control)).unavailable) continue;
          if (effect) throw Error('Chart viewport unavailable');
          return await refuse('CHART_VIEWPORT_UNAVAILABLE');
        }
      }
      const applyAxes=async()=>{
        if (JSON.stringify(axes)===JSON.stringify(expected.axes)) return;
        await editor('axes');
        for (const [name,target] of Object.entries(expected.axes)) {
          const patch=Object.fromEntries(Object.entries(target).filter(([key,value])=>axes[name][key]!==value));
          if (!Object.keys(patch).length) continue;
          if (name==='x' && ('column' in patch || 'labels_column' in patch)) {
            await wait('axis_tab','x');
            await setLinks({LinkEditor:patch.column,'LinkEditor-1':patch.labels_column});
          }
          if (('scale' in patch || 'dynamic_data' in patch) && target.user_range) {
            const {min=target.min,max=target.max,...settings}=patch;
            // Studio can clear manual bounds after processing a scale or dynamics change.
            await wait('set_axis',{name,patch:{...settings,user_range:false}});
            await page.waitForTimeout?.(150);
            Object.assign(patch,{min,max});
          }
          await wait('set_axis',{name,patch:{...patch,scale:target.scale,user_range:target.user_range}});
        }
        await close((await wait('apply_enabled')).enabled);
        axes=await readEditor('axes','axis_state');
        x=projectX(axes.x);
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
        rows=await readEditor('series','series_state');
      }
      let optionsApplied=false;
      if (q.options) {
        const patch=Object.fromEntries(Object.keys(q.options).map(key=>[key,expected.options[key]]));
        await editor('options');
        await applyFields('set_options',{patch,horizontal:expected.horizontal});
        optionsApplied=(await wait('apply_enabled')).enabled;
        await close(optionsApplied);
        options=await readEditor('options','options_state');
        horizontal=(await wait('chart',expected.horizontal)).horizontal;
        if (Object.entries(patch).some(([key,value])=>options[key]!==value)) throw Error('Unexpected chart options');
      } else if (horizontal!==expected.horizontal) {
        await click('invert',null,{mutation:true});
        optionsApplied=true;
        horizontal=(await wait('chart',expected.horizontal)).horizontal;
        options=await readEditor('options','options_state');
      }
      if (optionsApplied) {
        axes=await readEditor('axes','axis_state');
        x=projectX(axes.x);
      }
      if (!expected.axesFirst || optionsApplied) await applyAxes();
      if (JSON.stringify(axes)!==JSON.stringify(expected.axes) || expected.series.length!==rows.length
        || expected.series.some((row,i)=>Object.entries(row).some(([key,value])=>rows[i][key]!==value)))
        throw Error('Unexpected chart settings');
      const refusal=await applyUi(page,{q,expected,wait,click,mutate});
      if (refusal) {
        if (effect) throw Error(refusal);
        return await refuse(refusal);
      }
    }
    const observation={x,axes,rows,options,rowCount:source.rowCount,horizontal};
    let signature;
    const series=await poll(page,task.deadline-5000,async()=>{
      const current=await inspect('render',observation);
      if (!current) return null;
      const next=JSON.stringify(current);
      const stable=signature===next;
      signature=next;
      return stable?current:null;
    },{label:'render'});
    const viewport=await wait('viewport_state');
    const fields_panel=await wait('fields_state');
    const result=boundReceipt(outcome('SUCCEEDED',null,{
      document_id,workflow_id,node_id,output_port,port_guid:port,view_guid:view,created,
      returned_to_scenario:q.return_to_scenario,fields:info.fields,x,axes,options,horizontal,series,viewport,fields_panel,
    }),task.receiptBudget);
    // Keep the full observations for recovery, including rows and samples omitted from the receipt.
    await remember({result,observation,viewport,fields_panel,series:q.return_to_scenario?undefined:series});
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
