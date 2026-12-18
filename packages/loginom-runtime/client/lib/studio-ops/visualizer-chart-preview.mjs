// Serialized into the Playwright runner, including runtimes without Node globals.
export function boundChartReceipt(receipt,budget) {
  const {fields,series,x}=receipt.output;
  const output={
    ...receipt.output,fields_total:fields.length,fields_truncated:false,
    series_total:series.length,series_truncated:false,
  };
  const result={...receipt,output};
  const bytes=text=>{
    let total=0;
    for (const character of text) {
      const point=character.codePointAt(0);
      total+=point<=0x7f?1:point<=0x7ff?2:point<=0xffff?3:4;
    }
    return total;
  };
  const fits=()=>{
    const json=JSON.stringify(result);
    return bytes(json)+bytes(JSON.stringify({result:json}))<=budget;
  };
  if (fits()) return result;

  output.fields=[];
  if (output.fields_panel) output.fields_panel={...output.fields_panel,visible_field_names:[]};
  output.series=[];
  if (!fits()) {
    // Existing Studio titles can exhaust the budget even without fields or series.
    const trimTitle=settings=>settings?.title?.length>200
      ? {...settings,title:Array.from(settings.title).slice(0,200).join('')}
      : settings;
    output.options=trimTitle(output.options);
    if (output.fields_panel?.search.length>100) output.fields_panel.search=output.fields_panel.search.slice(0,100);
    if (output.axes) {
      output.axes=Object.fromEntries(Object.entries(output.axes).map(([name,axis])=>[name,trimTitle(axis)]));
    }
  }
  const add=(list,item)=>{
    list.push(item);
    if (fits()) return true;
    list.pop();
    return false;
  };
  for (const row of series) {
    if (!add(output.series,{...row,sample_points:[]})) break;
  }
  output.series_truncated=output.series.length<output.series_total;
  if (output.series_truncated) {
    output.fields_truncated=fields.length>0;
    return result;
  }

  const bound=new Set([x.column,x.labels_column,...series.flatMap(row=>[row.y,row.y_max,row.color_field,row.size_field])]);
  bound.delete('');
  for (const field of fields) if (bound.has(field.name)) add(output.fields,field);
  // Keep the samples as prefixes and give every series a chance at each point.
  for (let i=0;i<8;i++) {
    for (const [index,row] of output.series.entries()) {
      const point=series[index].sample_points[i];
      if (point && row.sample_points.length===i) add(row.sample_points,point);
    }
  }
  for (const field of fields) {
    if (!bound.has(field.name) && !add(output.fields,field)) break;
  }
  for (const name of receipt.output.fields_panel?.visible_field_names??[]) {
    if (!add(output.fields_panel.visible_field_names,name)) break;
  }
  output.fields_truncated=output.fields.length<output.fields_total;
  return result;
}

// Serialized into the prepared Studio document by visualizer-chart.mjs.
export function renderChartSeries({chart,chartRoot,store,visible,extras,x,rows,rowCount,horizontal}) {
  const plot=chart?.View?.el?.dom;
  const traces=plot?._fullData??[], controller=chart?.FSeriesControler;
  const rendered=new Set();
  const hasPoint=value=>value!=null && (typeof value!=='number' || Number.isFinite(value));
  if (rows.some((row,i)=>row.y && store[i].data.Visible!==false) && rowCount) {
    if (!visible(plot) || !chartRoot.contains(plot) || !controller) return null;
    const axis=plot._fullLayout?.[horizontal?'yaxis':'xaxis'];
    if (traces.some(trace=>trace.visible!==false && trace.visible!=='legendonly')) {
      if (axis?.type!==(x.scale==='datetime'?'date':x.scale)) return null;
      if (x.labels_column && !axis?.ticktext?.length) return null;
    }
    for (const type of ['scatter','bar','waterfall','heatmap']) {
      const live=traces.filter(trace=>trace.type===type && trace.visible!==false && trace.visible!=='legendonly');
      const nodes=[...plot.querySelectorAll(type==='heatmap'?'svg .heatmaplayer image':'svg .'+type+'layer .trace')];
      live.forEach((trace,i)=>{
        const node=type==='scatter'?nodes.find(el=>el.classList.contains('trace'+trace.uid)):nodes[i];
        if (node && (type==='heatmap' || node.querySelector('path[d]:not([d=""])'))) rendered.add(trace);
      });
    }
  }
  const result=rows.map((row,index)=>{
    const own=traces.filter((_,i)=>controller?.GetSerieByTraceIndex(i)===store[index]);
    const shown=trace=>trace.visible!==false && trace.visible!=='legendonly';
    const visible=store[index].data.Visible!==false && (!own.length || own.some(shown));
    const info={index,...row,visible,trace_count:0,point_count:0,sample_points:[]};
    for (const [key,types] of Object.entries(extras)) if (!types.includes(row.type)) info[key]='';
    if (!row.y || !rowCount || !visible && !own.length) return info;
    const type=row.type;
    const ranges=type==='area_range'||type==='area_spline_range';
    const kind=type==='column'||type==='column_range'?'bar':type==='waterfall'||type==='heatmap'?type:'scatter';
    const minTraces=ranges && row.y_max!==''?2:1;
    const maxTraces=ranges?2:1;
    const hasData=trace=>{
      if (kind!=='heatmap') return (horizontal?trace.x:trace.y)?.some(hasPoint);
      return trace.z?.some(values=>Array.isArray(values) || ArrayBuffer.isView(values)
        ?values.some(hasPoint):hasPoint(values));
    };
    if (own.length<minTraces || own.length>maxTraces ||
      own.some(trace=>trace.type!==kind || shown(trace) && hasData(trace) && !rendered.has(trace))) return null;
    const [trace,upper]=own;
    if ((ranges && (trace.fill!=='none' || upper && upper.fill!=='tonexty' && !(horizontal && upper.fill==='tonextx'))) ||
      (type==='error_bar' && (trace.mode!=='none' || !(horizontal?trace.error_x:trace.error_y))) ||
      (type==='column_range' && trace.base==null) ||
      (horizontal && (kind==='bar'||kind==='waterfall') && trace.orientation!=='h')) return null;
    const scalar=value=>typeof value==='string'?value.slice(0,160):
      Number.isFinite(value)||typeof value==='boolean'?value:null;
    for (const [key,template] of [['text_template',trace.texttemplate],['hover_template',trace.hovertemplate]]) {
      if (typeof template==='string') info[key]=template.slice(0,120);
    }
    const point=(i,j=i)=>({
      x:scalar(trace.x?trace.x[i]:!horizontal && !x.column?i:null),
      y:scalar(trace.y?trace.y[j]:horizontal && !x.column?j:null),
      ...(type==='bubble'?{size:Number.isFinite(trace.marker?.size?.[i])?trace.marker.size[i]:null}:{}),
    });
    info.trace_count=own.length;
    if (kind==='heatmap') {
      const addPoint=(value,i,j)=>{
        const z=scalar(value);
        if (z==null) return;
        info.point_count++;
        if (info.sample_points.length<8) info.sample_points.push({...point(i,j),z});
      };
      for (let j=0;j<(trace.z?.length??0);j++) {
        const row=trace.z[j];
        if (Array.isArray(row) || ArrayBuffer.isView(row)) {
          for (let i=0;i<row.length;i++) addPoint(row[i],i,j);
        } else addPoint(row,j,j);
      }
    } else {
      info.point_count=(horizontal?trace.x:trace.y)?.length??0;
      for (let i=0;i<Math.min(info.point_count,8);i++) info.sample_points.push(point(i));
    }
    return info.point_count?info:null;
  });
  return result.every(Boolean)?result:null;
}
