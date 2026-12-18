import {studioObjectSchema as shape} from './shared-browser.mjs';

const labels=['default','none','value','percent','label','label_percent','label_value',
  'percent_total','label_percent_total','x_value'];
const scales=['linear','log','datetime'];
export const chartFields={
  axis:{
    show_grid:['chbShowGrid','boolean'],
    title:['edtAxisTitle','string'],
    scale:['cbxAxisType',scales],
    // Changing the dynamics clears manual limits in Studio.
    dynamic_data:['cbxDynamicData',['none','value','percent']],
    user_range:['chbUserRange','boolean'],
  },
  series:{
    axis:['cbxSerieAxis',[null,'left','right']],
    color:['clrSerie','color'],
    line_width:['nmbrLineWidth','number',1,30],
    point_size:['nmbrPointSize','number',0,30],
    labels_style:['cbxSerieLabelsStyle',labels],
    tooltip_style:['cbxSerieTooltipStyle',labels],
  },
  options:{
    title:['edtChartTitle','string'],
    decimation:['cbxDecimation',['fast','extrema','lttb']],
    scheme:['cbxScheme',{default:'',plotly_white:'PLOTLY_WHITE',plotly_gray:'PLOTLY_GRAY',
      plotly_dark:'PLOTLY_DARK',ggplot2:'GGPLOT2',seaborn:'SEABORN'}],
    background_color:['clrChart','color'],
    stacking:['cbxStacking',['none','normal','percent']],
    grouping:['chbGrouping','boolean'],
    rationing:['chbRationing','boolean'],
    labels_style:['cbxLabelsStyle',[null,...labels.slice(1)]],
    tooltip_style:['cbxToolTipStyle',[null,...labels.slice(1)]],
    tooltip_shared:['chbTooltipShared','boolean'],
    legend:['cbxLegendAlign',['top_left','top','top_right','left','none','right','bottom_left','bottom','bottom_right']],
    navigator:['chbNavigator','boolean'],
  },
};
const color={oneOf:[{type:'string',pattern:'^#(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$'},{const:null}]};
function schemas(fields, output=false) {
  return Object.fromEntries(Object.entries(fields).map(([key,[,kind,min,max]])=>{
    if (kind==='color') return [key,color];
    if (kind==='number') return [key,output?{oneOf:[{type:'number'},{const:null}]}:
      {type:'number',minimum:min,maximum:max}];
    if (kind==='string') return [key,output?{type:'string'}:{type:'string',maxLength:200}];
    if (kind==='boolean') return [key,{type:'boolean'}];
    return [key,{enum:Array.isArray(kind)?kind.filter(value=>value!==null):Object.keys(kind)}];
  }));
}

export const seriesStyle=schemas(chartFields.series);
export const seriesStyleOutput=schemas(chartFields.series,true);
export const optionsPatch=shape(schemas(chartFields.options),[]);
export const optionsOutput=shape(schemas(chartFields.options,true));
export function axesSchema(xBindings,output=false) {
  const {dynamic_data,...axis}=schemas(chartFields.axis,output);
  const range={oneOf:[{type:'number'},{type:'string',maxLength:40},...(output?[{const:null}]:[])]};
  const common={...axis,min:range,max:range};
  const x={...common,...xBindings}, y={...common,dynamic_data};
  return shape({x:shape(x,output?Object.keys(x):[]),
    left:shape(y,output?Object.keys(y):[]),right:shape(y,output?Object.keys(y):[])},output?['x','left','right']:[]);
}

export function chartValue(key,value) {
  if ((key==='color' || key==='background_color') && typeof value==='string') {
    const hex=value.toUpperCase();
    return hex.length===9 && hex.endsWith('FF')?hex.slice(0,7):hex;
  }
  if ((key==='min' || key==='max') && typeof value==='string') {
    const parts=/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
    if (!parts) return undefined;
    const day=new Date(parts[1]);
    if (!Number.isFinite(+day) || day.toISOString().slice(0,10)!==parts[1]) return undefined;
    const date=new Date(value.includes('T') && !parts[2]?value+'Z':value);
    return Number.isFinite(+date)?date.toISOString():undefined;
  }
  return value;
}

export function chartX({column,labels_column,scale}) {
  return {column,labels_column,scale};
}

// Serialized into the Playwright runner.
export function planChart(task,state,fields,normalize) {
  const request=task.parameters;
  const refusal=code=>({refusal:code});
  const unavailable=()=>refusal('VISUALIZER_FIELD_UNAVAILABLE');
  const hasField=(value,role)=>value==null || fields.some(field=>field.name===value && field[role]);
  const xPatch=request.axes?.x??request.x??{};
  for (const [key,role] of [['column','can_x'],['labels_column','can_labels']])
    if (Object.hasOwn(xPatch,key) && !hasField(xPatch[key],role)) return unavailable();
  const axes={};
  for (const [name,old] of Object.entries(state.axes)) {
    const patch=name==='x'?xPatch:request.axes?.[name]??{};
    const axis={...old,...patch};
    if (name==='x') {
      axis.column??='';
      axis.labels_column??='';
      if (patch.scale===undefined && axis.column!==old.column &&
        fields.some(field=>field.name===axis.column && field.data_type==='dtDateTime')) axis.scale='datetime';
    }
    const hasLimits=Object.hasOwn(patch,'min') || Object.hasOwn(patch,'max');
    const changedDomain=(old.scale==='datetime')!==(axis.scale==='datetime');
    if (old.scale!==axis.scale && patch.user_range===undefined && !hasLimits) axis.user_range=false;
    const invalid=()=>refusal('CHART_AXIS_RANGE_INVALID');
    if (!axis.user_range) {
      if (hasLimits) return invalid();
      axis.min=axis.max=null;
    } else {
      if ((changedDomain || patch.user_range===true) && (patch.min===undefined || patch.max===undefined))
        return invalid();
      for (const key of ['min','max']) {
        axis[key]=normalize(key,axis[key]);
        if (axis.scale==='datetime'?typeof axis[key]!=='string':!Number.isFinite(axis[key])) return invalid();
      }
    }
    axes[name]=axis;
  }

  const horizontal=request.horizontal??state.horizontal;
  const options={...state.options,...request.options};
  if (Object.hasOwn(request.options??{},'grouping') && options.stacking!=='none'
    || request.options?.navigator===true && horizontal) return refusal('CHART_OPTIONS_CONFLICT');
  options.background_color=normalize('background_color',options.background_color);

  const {viewport,fields_panel:panel}=request;
  if (viewport) {
    const {box_zoom:box,pan,navigator,drag_mode}=viewport;
    const validPair=(start,end)=>start===undefined && end===undefined || end>=start+0.002;
    if (box && (pan || drag_mode==='pan' || !validPair(box.x0,box.x1)
        || !validPair(box.y0,box.y1) || box.x0===undefined && box.y0===undefined)
      || pan && (drag_mode==='zoom' || !pan.dx && !pan.dy)
      || navigator && (!options.navigator || horizontal || !Object.keys(navigator).length
        || navigator.left!==undefined && navigator.right!==undefined && navigator.left>=navigator.right))
      return refusal('CHART_OPTIONS_CONFLICT');
  }
  if (panel && (panel.visible??state.fields_panel?.visible)===false
    && Object.keys(panel).some(key=>key!=='visible')) return refusal('CHART_OPTIONS_CONFLICT');

  const series=state.series.map(row=>({...row}));
  const visibility=state.series.map((_,i)=>({current:state.seriesVisibility?.[i]??true}));
  const updates=[], additions=[];
  for (const patch of [...request.series_update??[],...request.series_add??[]]) {
    const {index,visible,...changes}=patch;
    const old=index===undefined?null:series[index];
    if (index!==undefined && !old) return refusal('CHART_SERIES_OUT_OF_RANGE');
    const type=changes.type??old?.type??'line';
    for (const key of ['y','y_max','color_field','size_field']) {
      if (!Object.hasOwn(changes,key)) continue;
      if (task.extras[key] && !task.extras[key].includes(type)) return refusal('CHART_EXTRA_FIELD_UNSUPPORTED');
      if (!hasField(changes[key],'can_y')) return unavailable();
      changes[key]??='';
    }
    const noWidth=['column','column_range','waterfall','bubble','heatmap'].includes(type);
    const noPoint=noWidth || type==='error_bar';
    if (noWidth && Object.hasOwn(changes,'line_width') || noPoint && Object.hasOwn(changes,'point_size'))
      return refusal('CHART_EXTRA_FIELD_UNSUPPORTED');
    if (Object.hasOwn(changes,'color')) changes.color=normalize('color',changes.color);
    const row={...old,...changes,type};
    if (old && old.type!==type) {
      // Disabled size fields can disappear when Studio rebuilds the series editor.
      if (changes.line_width===undefined) delete row.line_width;
      if (changes.point_size===undefined) delete row.point_size;
    }
    if (!old) {
      additions.push(row);
      series.push(row);
      visibility.push({current:true});
    } else {
      if (visible!==undefined) visibility[index].target=visible;
      if (Object.keys(changes).length) updates.push({index,row:{name:old.name,...changes,type}});
      series[index]=row;
    }
  }
  const requestedMove=request.series_move;
  const move=requestedMove && {from_index:requestedMove.from_index,
    to_index:requestedMove.to_index==='front'?series.length-1:requestedMove.to_index==='back'?0:requestedMove.to_index};
  if (move) {
    if (move.from_index>=series.length || move.to_index>=series.length) return refusal('CHART_SERIES_OUT_OF_RANGE');
    series.splice(move.to_index,0,series.splice(move.from_index,1)[0]);
    visibility.splice(move.to_index,0,visibility.splice(move.from_index,1)[0]);
  }
  const deletes=request.series_delete==='all'?series.map((_,i)=>i):[...new Set(request.series_delete??[])];
  if (deletes.some(i=>i>=series.length)) return refusal('CHART_SERIES_OUT_OF_RANGE');
  const remaining=series.filter((_,i)=>!deletes.includes(i));
  const visibilityEdits=visibility.filter((_,i)=>!deletes.includes(i)).flatMap(({current,target},index)=>
    target===undefined?[]:[{index,current,target}]);
  if (options.legend==='none' && visibilityEdits.some(({current,target})=>current!==target))
    return refusal('CHART_OPTIONS_CONFLICT');
  if (viewport && !remaining.length) return refusal('CHART_VIEWPORT_UNAVAILABLE');
  const heatmap=remaining.some(row=>row.type==='heatmap');
  if (axes.x.scale==='datetime' && heatmap) return refusal('CHART_HEATMAP_DATETIME_UNSUPPORTED');
  return {
    axes,options,series:remaining,updates,additions,move,deletes,horizontal,visibilityEdits,
    axesFirst:state.axes.x.scale==='datetime' && heatmap,
  };
}

// Serialized into the Studio document. All fields are scoped to the owned editor.
export function chartControls(task,rt,dialog,component,choose) {
  const {need,hitPoint}=rt;
  const fields=task.chartFields;
  const disabled=cmp=>cmp.disabled || cmp.isDisabled?.();
  const encode=(values,key)=>Array.isArray(values)?values.indexOf(key):values[key];
  const decode=(values,raw)=>Array.isArray(values)?values[raw]:Object.keys(values).find(key=>values[key]===raw);
  const colorHex=(cmp,record)=>{
    const rec=record?.data?.Color;
    const value=cmp.getValue(), color=rec??cmp.getColor?.();
    // On reopening ChartView, clrSerie may be empty even when the series has a custom color.
    const isDefault=record
      ? Boolean(rec?.mask & 128)
      : Boolean(color?.mask & 128) || value==null || value==='';
    if (isDefault) return null;
    if (color && [color.r,color.g,color.b].every(Number.isFinite)) {
      const alpha=Number.isFinite(color.a)?Math.round(255*color.a):255;
      const bytes=alpha===255?[color.r,color.g,color.b]:[color.r,color.g,color.b,alpha];
      return '#'+bytes.map(byte=>byte.toString(16).padStart(2,'0')).join('').toUpperCase();
    }
    need(typeof value==='string' && /^#?[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value),'Unknown Chart color');
    const hex=value.replace(/^#/,'').toUpperCase();
    return '#'+(hex.length===8 && hex.endsWith('FF')?hex.slice(0,6):hex);
  };
  const requireField=tid=>{
    const cmp=component(dialog,tid);
    need(cmp,'Chart field unavailable: '+tid);
    return cmp;
  };
  const read=(definitions,prefix='',record)=>Object.fromEntries(Object.entries(definitions).map(([key,[tid,kind]])=>{
    const cmp=component(dialog,prefix+tid);
    if (!cmp && (key==='line_width' || key==='point_size')) return [key,null];
    need(cmp,'Chart field unavailable: '+tid);
    if (kind==='color') return [key,colorHex(cmp,record)];
    const raw=cmp.getValue();
    if (kind==='string') return [key,raw??''];
    if (kind==='number') return [key,Number.isFinite(raw)?raw:null];
    if (kind==='boolean') return [key,Boolean(raw)];
    const value=decode(kind,raw??'');
    need(value!=null,'Unknown Chart enum: '+tid);
    return [key,value];
  }));
  function set(cmp,value) {
    if (cmp.getValue()===value || value instanceof Date && +cmp.getValue()===+value) return;
    need(!disabled(cmp),'Chart field is disabled');
    cmp.setValue(value);
  }
  function write(definitions,patch,prefix='',record) {
    for (const [key,[tid,kind]] of Object.entries(definitions)) {
      if (!Object.hasOwn(patch,key)) continue;
      const cmp=requireField(prefix+tid), value=patch[key];
      if (kind==='color') {
        if (colorHex(cmp,record)===value) continue;
        need(!disabled(cmp),'Chart color disabled');
        if (value===null) {
          const trigger=cmp.triggers?.undo;
          const rec=record?.data?.Color;
          if (trigger?.component?.disabled && rec && [rec.r,rec.g,rec.b].every(Number.isFinite)) {
            cmp.setColor({r:rec.r,g:rec.g,b:rec.b,a:Number.isFinite(rec.a)?rec.a:1});
          }
          const undo=trigger?.component?.el?.dom??trigger?.el?.dom;
          const point=cmp.el.dom.contains(undo)?hitPoint(undo):null;
          return point?{point}:null;
        }
        const bytes=value.slice(1).match(/../g).map(hex=>parseInt(hex,16));
        const [r,g,b,a=255]=bytes;
        cmp.setColor({r,g,b,a:a/255});
      } else if (typeof kind==='object') choose(cmp,encode(kind,value),cmp.valueField??'Value');
      else set(cmp,value);
    }
    return {point:null};
  }
  const axisTab=(name)=>requireField('tabAxes').setActiveTab(['x','left','right'].indexOf(name));
  const axisState=(name,links)=>{
    axisTab(name);
    const {dynamic_data,...common}=fields.axis;
    const axis=read(name==='x'?common:fields.axis);
    const prefix=axis.scale==='datetime'?'dtfldAxis':'nmbrAxis';
    for (const edge of ['min','max']) {
      const raw=axis.user_range?requireField(prefix+(edge==='min'?'Min':'Max')).getValue():null;
      axis[edge]=axis.scale==='datetime' && Number.isFinite(raw?.getTime?.())?raw.toISOString():raw??null;
    }
    if (name==='x') Object.assign(axis,{column:links.XDataColumnName||'',labels_column:links.LabelsColumnName||''});
    return axis;
  };
  const setAxis=({name,patch})=>{
    axisTab(name);
    write(fields.axis,patch);
    if (patch.user_range && (patch.min!==undefined || patch.max!==undefined)) {
      for (const [edge,suffix] of [['min','Min'],['max','Max']]) {
        if (patch[edge]===undefined) continue;
        const date=patch.scale==='datetime';
        set(requireField((date?'dtfldAxis':'nmbrAxis')+suffix),date?new Date(patch[edge]):patch[edge]);
      }
    }
    return true;
  };
  const seriesTab=index=>requireField('pnlSerieOptions').setActiveTab(index);
  const seriesState=record=>{
    seriesTab(1);
    const state=read(fields.series,'',record);
    seriesTab(0);
    return state;
  };
  const setSeries=(patch,record)=>{
    seriesTab(1);
    return write(fields.series,patch,'',record);
  };
  const prefix='ParametresEditor;';
  const setOptions=({patch,horizontal})=>{
    const orientation=requireField(prefix+'chbInverted');
    if (patch.navigator===false && requireField(prefix+'chbNavigator').getValue()) {
      set(orientation,false);
      set(requireField(prefix+'chbNavigator'),false);
    }
    set(orientation,horizontal);
    return write(fields.options,patch,prefix);
  };
  return {axisTab,axisState,setAxis,seriesTab,seriesState,setSeries,setOptions,optionsState:()=>read(fields.options,prefix)};
}
