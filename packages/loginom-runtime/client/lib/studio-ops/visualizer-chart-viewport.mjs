// Serialized into the prepared Studio document. All targets belong to the open ChartView.
export function chartUi(rt,step,arg,{base,chartRoot,component,ending,button,records}) {
  const {need,hitPoint,visible}=rt;
  const cmp=name=>component(chartRoot,name);
  const point=name=>hitPoint(button(chartRoot,name));
  const plot=base.FChart?.View?.el?.dom;
  const layout=plot && chartRoot.contains(plot)?plot._fullLayout:undefined;
  const mode=layout?.dragmode;
  const readAxis=axis=>({
    range:axis?.range?.length===2?Array.from(axis.range,value=>
      typeof value==='string'?value.slice(0,160):Number.isFinite(value)||typeof value==='boolean'?value:null):null,
    auto:typeof axis?.autorange==='boolean'?axis.autorange:null,
  });
  const horizontal=Boolean(base.FParametres?.Data?.Inverted);
  const x=readAxis(layout?.[horizontal?'yaxis':'xaxis']);
  const left=readAxis(layout?.[horizontal?'xaxis':'yaxis']);
  const right=readAxis(layout?.[horizontal?'xaxis2':'yaxis2']);
  const viewport={
    drag_mode:mode==='pan' || !mode && cmp('btnHand')?.pressed?'pan':'zoom',
    x_range:x.range,left_range:left.range,right_range:right.range,
    x_autorange:x.auto,left_autorange:left.auto,right_autorange:right.auto,
  };
  if (step==='viewport_state') return viewport;
  if (step==='viewport_confirm') {
    const {before,test}=arg;
    const axes=['x','left','right'];
    const same=axis=>JSON.stringify(before[axis+'_range'])===JSON.stringify(viewport[axis+'_range']);
    const sameX=same('x'), sameY=same('left') && same('right');
    const reset=axis=>!viewport[axis+'_range'] || viewport[axis+'_autorange']===true || !same(axis);
    if (test==='reset_y') return sameX && reset('left') && reset('right');
    if (test==='reset_all') return axes.every(reset);
    // Box and pan coordinates follow the screen, even when the logical axes are rotated.
    const sameWidth=horizontal?sameY:sameX, sameHeight=horizontal?sameX:sameY;
    if (test==='box_x' || test==='pan_x') return !sameWidth && sameHeight;
    if (test==='box_y' || test==='pan_y') return sameWidth && !sameHeight;
    if (test==='box_xy' || test==='pan_xy') return !sameWidth && !sameHeight;
    if (test==='navigator') return !sameX;
    const span=range=>{
      const numeric=value=>typeof value==='number'?value:Date.parse(value);
      return range?Math.abs(numeric(range[1])-numeric(range[0])):NaN;
    };
    return axes.some(axis=>{
      const current=span(viewport[axis+'_range']), previous=span(before[axis+'_range']);
      return test==='zoom_in'?current<previous:current>previous;
    });
  }
  if (step==='toolbar') {
    const control=cmp(arg);
    if (!control || control.disabled || control.isDisabled?.()) return {unavailable:true};
    const target=point(arg);
    return target?{point:target}:null;
  }
  if (step==='drag_mode') {
    const control=cmp(arg==='zoom'?'btnPointer':'btnHand');
    return layout?.dragmode===arg && control?.pressed===true;
  }
  if (step==='legend') {
    if (!records) return null;
    const record=records[arg.index];
    need(record,'Chart legend series unavailable');
    const traces=plot?._fullData??[], controller=base.FChart?.FSeriesControler;
    const owns=i=>controller?.GetSerieByTraceIndex(i)===record;
    const matches=traces.filter((_,i)=>owns(i));
    const drawn=trace=>trace.visible!==false && trace.visible!=='legendonly';
    const current=arg.verify?record.data.Visible:record.data.Visible!==false;
    if (current===arg.target) {
      return (arg.target?(!matches.length || matches.some(drawn)):!matches.some(drawn))?{done:true}:null;
    }
    if (arg.verify || !layout) return null;
    // Keep distinct legend changes outside Plotly's double-click window.
    if (Date.now()-(plot._legendMouseDownTime??0)<(plot._context?.doubleClickDelay??0)) return null;
    // Plotly binds each legend entry to its trace, including entries in reversed and grouped legends.
    const toggle=Array.from(plot.querySelectorAll('.legend .traces .legendtoggle')).find(element=>{
      const trace=(element.parentElement?.__data__??element.__data__)?.[0]?.trace;
      const index=traces.indexOf(trace);
      return index>=0 && owns(index);
    });
    const target=hitPoint(toggle);
    return target?{point:target}:null;
  }
  if (step==='gesture') {
    if (!layout || !visible(plot)) return null;
    const {box,pan,navigator}=arg;
    if (navigator) {
      if (!layout.xaxis?.rangeslider?.visible) return null;
      const background=plot.querySelector('.rangeslider-bg');
      const min=plot.querySelector('.rangeslider-grabber-min');
      const max=plot.querySelector('.rangeslider-grabber-max');
      if (!visible(background) || !visible(min) || !visible(max)) return null;
      const bounds=background.getBoundingClientRect();
      // Widen the existing selection first when the requested left edge lies beyond it.
      if (navigator.left!==undefined && navigator.right!==undefined
        && bounds.x+navigator.left*bounds.width >= max.getBoundingClientRect().x) return {rightFirst:true};
      const [edge,fraction]=Object.entries(navigator)[0];
      const element=edge==='left'?min:edge==='right'?max:plot.querySelector('.rangeslider-slidebox');
      const from=hitPoint(element);
      if (!from) return null;
      const margin=edge==='shift'?element.getBoundingClientRect().width/2:0;
      const target=bounds.x+fraction*bounds.width;
      const to={x:Math.min(bounds.x+bounds.width-margin,Math.max(bounds.x+margin,target)),y:from.y};
      return {from,to};
    }
    const drag=plot.querySelector('.nsewdrag');
    if (!visible(drag)) return null;
    const rect=drag.getBoundingClientRect();
    const at=(x,y)=>({x:rect.x+x*rect.width,y:rect.y+y*rect.height});
    const from=box?at(box.x0??0.5,box.y0??0.5):at(0.5-(pan.dx??0)/2,0.5-(pan.dy??0)/2);
    const to=box?at(box.x1??0.5,box.y1??0.5):at(0.5+(pan.dx??0)/2,0.5+(pan.dy??0)/2);
    return drag.contains(document.elementFromPoint(from.x,from.y))?{from,to}:null;
  }

  const fieldElement=suffix=>rt.one([...chartRoot.querySelectorAll('[data-tid]')]
    .filter(element=>element.getAttribute('data-tid').endsWith(';'+suffix)),suffix);
  const panel=rt.native(fieldElement('pnlFields')), toggle=cmp('btnShowFieldList');
  const field=fieldElement('txtFilterFields');
  const input=field?.querySelector('input');
  const grid=rt.native(fieldElement('grdFields'));
  const store=grid?.getStore?.()??base.FGridColumnsController?.GridColumnsStore;
  const sorters=store?.getSorters?.();
  const sorter=sorters?.getAt(0);
  const sort=sorter?.getProperty()==='DisplayName'?sorter.getDirection().toLowerCase():'none';
  if (!panel || typeof toggle?.pressed!=='boolean' || toggle.pressed && !input || !store || !sorters) return null;
  const shown=toggle.pressed;
  const names=()=>store.getRange().map(record=>record.data.DisplayName||record.data.Name);
  const fields={
    visible:shown,width:panel.getWidth()||panel.width||0,sort,search:input?.value??'',visible_field_names:shown?names():[],
  };
  if (step==='fields_state') return fields;
  if (step==='fields_confirm') {
    if (!Object.entries(arg).every(([key,value])=>fields[key]===value)) return false;
    if (arg.sort!=='none') return true;
    const actual=store.getRange().map(record=>record.data.Name);
    const listed=new Set(actual);
    const original=base.FColumnsStore.getRange().map(record=>record.data.Name).filter(name=>listed.has(name));
    return JSON.stringify(actual)===JSON.stringify(original);
  }
  if (step==='field_search_input') return arg===''?hitPoint(ending(chartRoot,'trg_ClearFilterTrigger')):hitPoint(input);
  if (step==='field_search_done') {
    const search=arg.toLowerCase();
    const source=store.getSource?.();
    const searchFilter=store.getFilters?.()?.items?.find(filter=>String(filter.getId?.()??'').startsWith('filterfield_'));
    const searchApplied=source || searchFilter
      ?(searchFilter?.getValue?.()??'')===arg
      :!arg || store.isFiltered();
    const expected=(source??base.FColumnsStore).getRange().filter(record=>record.data.DataType!==6)
      .map(record=>record.data.DisplayName||record.data.Name)
      .filter(name=>name.toLowerCase().includes(search));
    const actual=fields.visible_field_names;
    return fields.search===arg && searchApplied && actual.length===expected.length
      && JSON.stringify([...actual].sort())===JSON.stringify(expected.sort());
  }
  need(step==='field_panel_settings' && shown,'Chart fields panel unavailable');
  if (arg.width!==undefined && fields.width!==arg.width) panel.setWidth(arg.width);
  if (arg.sort!==undefined && sort!==arg.sort) {
    if (arg.sort==='none') sorters.clear();
    else store.sort('DisplayName',arg.sort.toUpperCase());
  }
  return true;
}

// Serialized into the Playwright runner. Mutations go through the scoped ChartView surface.
export async function applyChartUi(page,{q,expected,wait,click,mutate}) {
  const toolbar=async name=>{
    const target=await wait('toolbar',name);
    if (target.unavailable) return false;
    await mutate(()=>page.mouse.click(target.point.x,target.point.y));
    return true;
  };
  for (const edit of expected.visibilityEdits) {
    const target=await wait('legend',edit);
    if (target.done) continue;
    await mutate(()=>page.mouse.click(target.point.x,target.point.y));
    await wait('legend',{...edit,verify:true});
  }
  const panel=q.fields_panel;
  if (panel) {
    const before=await wait('fields_state');
    if (panel.visible!==undefined && before.visible!==panel.visible) {
      if (!await toolbar('btnShowFieldList')) throw Error('Chart fields toolbar unavailable');
      await wait('fields_confirm',{visible:panel.visible});
    }
    const {width,sort,search}=panel;
    if (width!==undefined || sort!==undefined) {
      await mutate(()=>wait('field_panel_settings',{width,sort}));
      await wait('fields_confirm',Object.fromEntries(Object.entries({width,sort}).filter(([,value])=>value!==undefined)));
    }
    if (search!==undefined && search!==before.search) {
      await click('field_search_input',search,{mutation:true});
      if (search) {
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type(search);
      }
      await wait('field_search_done',search);
    }
  }
  const request=q.viewport;
  if (!request) return;
  const {box_zoom:box,pan,navigator,zoom_action:zoom}=request;
  const mode=request.drag_mode??(box?'zoom':pan?'pan':null);
  const unavailable='CHART_VIEWPORT_UNAVAILABLE';
  if (mode) {
    const tool=mode==='zoom'?'btnPointer':'btnHand';
    if ((await wait('toolbar',tool)).unavailable) return unavailable;
    if ((await wait('viewport_state')).drag_mode!==mode && !await toolbar(tool)) return unavailable;
    await wait('drag_mode',mode);
  }
  const observe=async(before,test)=>{
    await wait('viewport_confirm',{before,test});
  };
  if (zoom) {
    const before=await wait('viewport_state');
    const tools={zoom_in:'btnZoomIn',zoom_out:'btnZoomOut',reset_y:'btnZoomYReset',reset_all:'btnZoomReset'};
    if (!await toolbar(tools[zoom])) return unavailable;
    await observe(before,zoom);
  }
  const drag=async({from,to},test)=>{
    if (!test.startsWith('box_') && Math.hypot(to.x-from.x,to.y-from.y)<1) return;
    const before=await wait('viewport_state');
    await page.mouse.move(from.x,from.y);
    await mutate(async()=>{
      await page.mouse.down();
      try {
        await page.mouse.move(to.x,to.y,{steps:12});
      } finally {
        await page.mouse.up();
      }
    });
    await observe(before,test);
  };
  if (box || pan) {
    const horizontal=box?box.x0!==undefined:Boolean(pan.dx), vertical=box?box.y0!==undefined:Boolean(pan.dy);
    const test=(box?'box':'pan')+'_'+(horizontal?'x':'')+(vertical?'y':'');
    await drag(await wait('gesture',{box,pan}),test);
  }
  if (navigator) {
    let order=['left','right','shift'];
    if (navigator.left!==undefined && navigator.right!==undefined
      && (await wait('gesture',{navigator:{left:navigator.left,right:navigator.right}})).rightFirst)
      order=['right','left','shift'];
    for (const edge of order) {
      if (navigator[edge]===undefined) continue;
      await drag(await wait('gesture',{navigator:{[edge]:navigator[edge]}}),'navigator');
    }
  }
}
