// Native canvas coordinates and bounded, UI-only viewport navigation.
export function samePlacementGraph(before,after,{allowOutputBoundaryRelayout=true,contentOnly=false}={}) {
 // Channel serialization can enumerate native workflow/port fields differently.
 // Ignore node SVG epochs. Navigation can also refresh the native output
 // boundary's automatic horizontal layout while its y stays bound.
 const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
 const shape=({dom_epoch,interaction_ready,workflow_ref,...graph})=>canonical({
  ...graph,...(contentOnly?{workflowId:workflow_ref?.workflow_id}:{dom_epoch,interaction_ready,workflow_ref}),
  nodes:graph.nodes.map(({dom_epoch,locked,...node})=>{
   const value=contentOnly?node:{...node,locked};
   return allowOutputBoundaryRelayout&&value.type==='control.supernode_output'&&value.boundary_role==='output'&&Number.isFinite(value.position?.x)
    ?{...value,position:{...value.position,x:0}}:value;
  }),
 });
 return JSON.stringify(shape(before))===JSON.stringify(shape(after));
}
export function nodePlacementViewport(element,nodeId) {
 const d=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram;
 const g=d?.FmxGraph,b=element.getBoundingClientRect();
 if(g?.container!==element||!g.view||!Number.isFinite(g.view.scale)||g.view.scale<=0||!Number.isFinite(g.view.translate?.x)||!Number.isFinite(g.view.translate?.y))throw Error('Native canvas transform unavailable');
 let nodeBounds;
 if(nodeId!==undefined){
  // Links reveal both port footprints; full node labels/bodies can exceed
  // the canvas at minimum zoom even when the ports fit together.
  const ids=Array.isArray(nodeId)?nodeId:[nodeId];
  const boxes=ids.flatMap(id=>{
   const nodes=d.FNodes?.FCollection?.filter(n=>n.FGuid===(typeof id==='object'?id.node_id:id));
   if(nodes?.length!==1)throw Error('Placement node identity unavailable');
   const body=g.view.getState(nodes[0].FCell)?.shape?.node,tid=body?.getAttribute('data-tid');
   if(!tid||!element.contains(body))throw Error('Placement node drawing unavailable');
   const drawings=[...element.querySelectorAll('[data-tid]')].filter(e=>{const id=e.getAttribute('data-tid');return id===tid||id.startsWith(tid+';');});
   if(drawings.length>128||!drawings.includes(body))throw Error('Placement node drawing bound exceeded');
   // The open comment tooltip is positioned independently of the node.
   const note=tid+';Note';
   // Existing Export settings open targets the full native body, not its label/ports.
   const footprint=id?.body_only===true?[body]:id?.connection_only===true?drawings.filter(e=>/^(?:Input|Output)_Connection-0$/.test(e.getAttribute('data-tid').slice(tid.length+1))):id?.ports_only===true
    ?drawings.filter(e=>/^(?:(?:Input|Output)_(?:Data(?:Tree)?|Var)-\d+|Input_ControlVar)$/.test(e.getAttribute('data-tid').slice(tid.length+1)))
    :drawings.filter(e=>{const part=e.getAttribute('data-tid');return part!==note&&!part.startsWith(note+';');});
   const bounds=footprint.map(e=>e.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
   if(!bounds.length)throw Error('Placement node has no rendered bounds');
   return bounds;
  });
  if(!boxes.length)throw Error('Placement node has no rendered bounds');
  const x=Math.min(...boxes.map(r=>r.x)),y=Math.min(...boxes.map(r=>r.y));
  nodeBounds={x,y,width:Math.max(...boxes.map(r=>r.x+r.width))-x,height:Math.max(...boxes.map(r=>r.y+r.height))-y};
 }
 return {...(nodeBounds?{node_bounds:nodeBounds}:{}),x:b.x,y:b.y,width:b.width,height:b.height,viewportWidth:innerWidth,viewportHeight:innerHeight,
  scale:g.view.scale,translate:{x:g.view.translate.x,y:g.view.translate.y},scroll:{x:element.scrollLeft,y:element.scrollTop},
  scroll_end:{x:element.scrollLeft+element.clientWidth>=element.scrollWidth-1,y:element.scrollTop+element.clientHeight>=element.scrollHeight-1}};
}
export function nodePlacementPoint(view,position) {
 if(![view.x,view.y,view.scale,view.translate?.x,view.translate?.y,view.scroll?.x,view.scroll?.y,position?.x,position?.y].every(Number.isFinite)||view.scale<=0)throw Error('Invalid native canvas transform');
 // Snap in model space first. Rounding fractional screen pixels can otherwise
 // cross the half-grid boundary at non-unit scale.
 return {x:view.x+(Math.round(position.x/8)*8+view.translate.x)*view.scale-view.scroll.x,
  y:view.y+(Math.round(position.y/8)*8+view.translate.y)*view.scale-view.scroll.y};
}
export function nodePlacementPosition(view,point) {
 if(![view.x,view.y,view.scale,view.translate?.x,view.translate?.y,view.scroll?.x,view.scroll?.y,point?.x,point?.y].every(Number.isFinite)||view.scale<=0)throw Error('Invalid native canvas transform');
 return {x:Math.round(((point.x-view.x+view.scroll.x)/view.scale-view.translate.x)/8)*8,
  y:Math.round(((point.y-view.y+view.scroll.y)/view.scale-view.translate.y)/8)*8};
}
// Conservative initial drawing envelope from the observed REST/encoder case:
// native REST body 56x104, plus its label, ports and selection controls. Keep
// another 64 model units clear of existing rendered drawings/hover sources.
// This is reserved space, not a claim about an uncreated native node's bounds.
export function nodePlacementGap(view,point,occupied){
 if(![view.scale,point?.x,point?.y].every(Number.isFinite)||view.scale<=0
   ||occupied.some(r=>![r.left,r.right,r.top,r.bottom].every(Number.isFinite)||r.left>r.right||r.top>r.bottom))throw Error('Invalid placement clearance bounds');
 const s=view.scale;
 return !occupied.some(r=>point.x-32*s<r.right+64*s&&point.x+96*s>r.left-64*s
   &&point.y-40*s<r.bottom+64*s&&point.y+160*s>r.top-64*s);
}
// A crowded viewport does not imply a crowded model. Choose a fresh row below
// every observed drawing; the existing guarded UI navigation reveals it before
// any creation gesture. This helper is serialized into the browser evaluator.
export function nodePlacementOverflow(view,occupied,min,max,clearance=0,requested,accept) {
 if(![view.x,view.y,view.scale,view.translate?.x,view.translate?.y,view.scroll?.x,view.scroll?.y,min,max,clearance].every(Number.isFinite)||view.scale<=0||clearance<0
  ||occupied.some(r=>![r.left,r.right,r.top,r.bottom].every(Number.isFinite)||r.left>r.right||r.top>r.bottom))throw Error('Invalid placement overflow bounds');
 if(requested){
  if(![requested.x,requested.y,view.width,view.height,view.viewportWidth,view.viewportHeight].every(Number.isFinite)||typeof accept!=='function')throw Error('Invalid requested placement bounds');
  const left=Math.ceil(Math.max(min,(Math.max(view.x,0)+8-view.x+view.scroll.x)/view.scale-view.translate.x)/8)*8;
  const right=Math.floor(Math.min(max,(Math.min(view.x+view.width,view.viewportWidth)-8-view.x+view.scroll.x)/view.scale-view.translate.x)/8)*8;
  const top=Math.ceil(Math.max(min,(Math.max(view.y,0)+8-view.y+view.scroll.y)/view.scale-view.translate.y)/8)*8;
  const bottom=Math.floor(Math.min(max,(Math.min(view.y+view.height,view.viewportHeight)-8-view.y+view.scroll.y)/view.scale-view.translate.y)/8)*8;
  let best=null,distance=Infinity;
  for(let y=top;y<=bottom;y+=8)for(let x=left;x<=right;x+=8){
   const d=(x-requested.x)**2+(y-requested.y)**2;
   if(d>=distance)continue;
   const point={x:view.x+(x+view.translate.x)*view.scale-view.scroll.x,y:view.y+(y+view.translate.y)*view.scale-view.scroll.y};
   if(!accept(point))continue;
   best={x,y};distance=d;
  }
  return best;
 }
 if(!occupied.length)return null;
 const x=Math.round(Math.max(min,(80+view.scroll.x)/view.scale-view.translate.x)/8)*8;
 const bottom=Math.max(...occupied.map(r=>(r.bottom-view.y+view.scroll.y)/view.scale-view.translate.y));
 const y=Math.ceil(Math.max(min,bottom+128/view.scale+clearance)/8)*8;
 if(x<min||y<min||x>max||y>max)return null;
 return {x,y};
}
export async function revealNodePlacement({page,root,position,prefix,guard,remaining,readViewport,project,nodeId,scrollNode=false,destination}) {
 // A move (destination) reveals the node at both its current and requested origin. Once a dragged node leaves the
 // client area Loginom extends and scrolls the canvas on every step, and the node lands far away. Keep both
 // footprints clear of the client edges: 40 px also covers a native scrollbar on the right/bottom; scrolling
 // left/up needs a positive scroll offset.
 const footprint=(v,p)=>{
  const bounds=nodeId===undefined?{x:p.x,y:p.y,width:0,height:0}:v.node_bounds;
  if(!bounds||!Object.values(bounds).every(Number.isFinite))throw Error('Placement footprint unavailable');
  if(!destination)return bounds;
  const dx=(Math.round(destination.x/8)*8-position.x)*v.scale,dy=(Math.round(destination.y/8)*8-position.y)*v.scale;
  if(!Number.isFinite(dx)||!Number.isFinite(dy))throw Error('Placement destination unavailable');
  return {x:bounds.x+Math.min(dx,0),y:bounds.y+Math.min(dy,0),width:bounds.width+Math.abs(dx),height:bounds.height+Math.abs(dy)};
 };
 const inset=v=>destination?{left:v.scroll.x>0?24:8,top:v.scroll.y>0?24:8,right:40,bottom:40}:{left:8,top:8,right:8,bottom:8};
 const inside=(b,v,m=inset(v))=>{
  // The complete drawing may sit exactly at the eight CSS pixel inset.
  return b.x>=Math.max(v.x,0)+m.left&&b.y>=Math.max(v.y,0)+m.top
   &&b.x+b.width<=Math.min(v.x+v.width,v.viewportWidth)-m.right&&b.y+b.height<=Math.min(v.y+v.height,v.viewportHeight)-m.bottom;
 };
 const within=(v,p)=>inside(footprint(v,p),v);
 // The nearest requested origin whose footprint shares this view with the node's current footprint.
 const reachableDestination=v=>{
  const b=v.node_bounds,m=inset(v),s=v.scale;
  if(!inside(b,v))return null;
  const range=(axis,size,low,high,requested)=>{
   const min=Math.max(64,Math.ceil((position[axis]+(low+m[axis==='x'?'left':'top']-b[axis])/s)/8)*8);
   const max=Math.min(10000,Math.floor((position[axis]+(high-m[axis==='x'?'right':'bottom']-b[axis]-b[size])/s)/8)*8);
   return min<=max?Math.min(max,Math.max(min,Math.round(requested/8)*8)):null;
  };
  const x=range('x','width',Math.max(v.x,0),Math.min(v.x+v.width,v.viewportWidth),destination.x);
  const y=range('y','height',Math.max(v.y,0),Math.min(v.y+v.height,v.viewportHeight),destination.y);
  return x===null||y===null?null:{x,y};
 };
 let view=await root.evaluate(readViewport,nodeId),point=project(view,position),opened=false,steps=0,error,zoom;
 const navigationSteps=[];
 // A rejected gesture reply does not prove that the native UI stayed unchanged.
 // Preserve that uncertainty even if a later owned-menu cleanup succeeds.
 const gesture=async(dispatch,action)=>{
  remaining();const before=await root.evaluate(readViewport,nodeId);
  try{const result=await dispatch();navigationSteps.push({action,before,after:await root.evaluate(readViewport,nodeId)});return result;}
  catch(e){e.placement_navigation_unverified=true;throw e;}
 };
 const scroll=async()=>{
  await guard();remaining();const b=footprint(view,point);
  await gesture(()=>root.evaluate((e,delta)=>{e.scrollLeft+=delta.x;e.scrollTop+=delta.y;},
   {x:b.x+b.width/2-(Math.max(view.x,0)+Math.min(view.x+view.width,view.viewportWidth))/2,
    y:b.y+b.height/2-(Math.max(view.y,0)+Math.min(view.y+view.height,view.viewportHeight))/2}),'scroll');
  await guard();view=await root.evaluate(readViewport,nodeId);point=project(view,position);
 };
 const toggle=page.locator('[data-tid='+JSON.stringify(prefix+';ModelForm;btnShowOutline')+']');
 const setOutline=async opening=>{
  if(await toggle.count()!==1)throw Error('Canvas outline control unavailable');
  if(await toggle.isVisible()){
   await guard();await gesture(()=>toggle.click({timeout:remaining()}),opening?'outline_open':'outline_close');if(opening)opened=true;return;
  }
  // At 1280px the native toolbar moves this button into its own overflow
  // menu. Bind that portal by the prepared form, never by a global label.
  if(await toggle.getAttribute('data-qtip')!=='Показать карту сценария')throw Error('Canvas outline control unavailable');
  const trigger=page.locator('[data-tid='+JSON.stringify(prefix+';ModelForm;tlbModel;b')+']');
  const menu=page.locator('[data-tid='+JSON.stringify(prefix+';ModelForm;tlbModel;b;mn')+']');
  if(await trigger.count()!==1||!await trigger.isVisible()||await menu.count()>1||await menu.isVisible())throw Error('Owned canvas outline menu unavailable');
  // Ext suppresses menu reopening for 250ms after hide. A drop can need a
  // second reveal immediately; settle before its single opening gesture.
  await page.waitForTimeout(Math.min(300,remaining()));await guard();remaining();
  if(await menu.isVisible())throw Error('Owned canvas outline menu changed');
  await guard();await gesture(()=>trigger.click({timeout:remaining()}),'outline_menu_open');
  try {
   await menu.waitFor({state:'visible',timeout:Math.min(2000,remaining())});
   const item=menu.locator('[role="menuitem"][data-qtip="Показать карту сценария"]');
   if(await menu.count()!==1||await item.count()!==1||!await item.isVisible()||await item.locator('.bg-icon-preview').count()!==1)throw Error('Owned canvas outline menu item unavailable');
   await guard();await gesture(()=>item.click({timeout:remaining()}),opening?'outline_open':'outline_close');if(opening)opened=true;
  } finally {
   // Native check items keep the menu open and can cover the outline.
   if(await menu.isVisible()){
    try {await guard();await gesture(()=>trigger.click({timeout:remaining()}),'outline_menu_close');await menu.waitFor({state:'hidden',timeout:Math.min(2000,remaining())});}
    catch(e){e.placement_navigation_unverified=true;throw e;}
   }
  }
 };
 // Loginom allocates outline IDs per form (cnt, cnt-1, ...). A global
 // cnt lookup can select a hidden outline belonging to another workflow.
 try {
  // Opted-in targets and new positions can already have native scroll space.
  // Zooming first can shrink away the free overflow row.
  if(scrollNode&&!within(view,point))await scroll();
  if(!within(view,point)) {
   await guard();remaining();
   const owner=page.locator('[data-tid='+JSON.stringify(prefix+';ModelForm;cntDiagram')+']');
   if(await owner.count()!==1||!await owner.isVisible())throw Error('Owned canvas outline container unavailable');
   // Zooming out shrinks a small positive top/left inset towards zero. Grow
   // that inset instead, then use native scroll to reveal the enlarged node.
   const b=footprint(view,point),left=Math.max(view.x,0),top=Math.max(view.y,0);
   const grow=nodeId!==undefined&&b.width<Math.min(view.x+view.width,view.viewportWidth)-left-16
    &&b.height<Math.min(view.y+view.height,view.viewportHeight)-top-16
    &&(view.scroll.x===0&&b.x>=left&&b.x<left+8||view.scroll.y===0&&b.y>=top&&b.y<top+8);
   const tip=grow?'Увеличить масштаб':'Уменьшить масштаб';
   zoom=owner.locator('.bg-workflow-outline-toolbar [data-tid$=";tlb;'+(grow?'b-1':'b')+'"]');
   if(await zoom.count()>1)throw Error('Owned canvas zoom-out control is ambiguous');
   if(await zoom.count()===0||!await zoom.isVisible()){
    await setOutline(true);
    await zoom.waitFor({state:'visible',timeout:Math.min(2000,remaining())});
   }
   if(await zoom.count()!==1||!await zoom.isVisible()||await zoom.getAttribute('data-qtip')!==tip)throw Error('Exact canvas zoom-out control unavailable');
   while(!within(view,point)&&steps<12){
    if(grow&&(footprint(view,point).width>=Math.min(view.x+view.width,view.viewportWidth)-left-16
     ||footprint(view,point).height>=Math.min(view.y+view.height,view.viewportHeight)-top-16))break;
    await guard();remaining();const old=view.scale;
    await gesture(()=>zoom.click({timeout:remaining()}),grow?'zoom_in':'zoom_out');steps++;
    const end=Math.min(Date.now()+1500,Date.now()+remaining());
    do {view=await root.evaluate(readViewport,nodeId);if(view.scale!==old)break;await page.waitForTimeout(Math.min(50,Math.max(0,end-Date.now())));}while(Date.now()<end);
    // While a node is selected, the native zoom redraws the scheme but leaves the canvas at the size of the previous scale.
    // The next change of the model, often in the middle of a drag, corrects that size and shifts the scheme under the pointer.
    // Only the view is touched here: the same native call that Loginom itself makes after a zoom without a selection.
    await root.evaluate(element=>{
     const g=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController?.FDiagram?.FmxGraph;
     if(g?.container===element)g.sizeDidChange?.();
    });
    view=await root.evaluate(readViewport,nodeId);
    await guard();
    navigationSteps[navigationSteps.length-1].after=view;
    if(!(grow?view.scale>old:view.scale<old)){
     // Minimum zoom can still leave a drawing or placement point clipped.
     // Native scroll remains bounded by the canvas and the same graph guards.
     if(!grow)await scroll();
     break;
    }
    point=project(view,position);
    if(grow&&!within(view,point))await scroll();
   }
  }
 }catch(e){error=e;}
 finally {
  if(opened) {
   try {await guard();await setOutline(false);await zoom.waitFor({state:'hidden',timeout:Math.min(2000,remaining())});}
   catch(e){e.placement_navigation_unverified=true;error=e;}
  }
 }
 if(error)throw error;
 await guard();view=await root.evaluate(readViewport,nodeId);point=project(view,position);
 // Loginom ends the canvas just past the last node, inside a submodel 3 px closer to it. After the smallest scale and the full
 // scroll less than eight pixels can remain there, with the whole drawing in view and nothing further to scroll to.
 const fully=within(view,point)||nodeId!==undefined&&!destination
  &&inside(footprint(view,point),view,{left:8,top:8,right:view.scroll_end?.x?0:8,bottom:view.scroll_end?.y?0:8}),suggested=destination&&!fully?reachableDestination(view):null;
 return {view,point,zoom_steps:steps,outline_closed:opened,fully_visible:fully,navigation_steps:navigationSteps,...(suggested?{suggested_destination:suggested}:{})};
}

// View navigation only: retain the prepared document and every graph setting.
export async function revealPreparedGraphNode(page,args,read,reveal,readViewport,project,sameGraph,observe=(page,task,read)=>read(page,task)) {
 const need=(v,m)=>{if(!v)throw Error('Prepared node viewport: '+m);};
 const task={request:{document_id:args.binding.document_id,workflow_ref:args.binding.workflow_ref},
  types:args.types,origin:args.origin,build:args.build};
 const remaining=()=>{const n=args.deadline-Date.now();need(n>0,'deadline');return n;};
 remaining();const before=await observe(page,{...task,deadline:args.deadline},read,{maskOnly:true}),ref=args.binding.node;
 need(before.complete===true&&before.interaction_ready===true,'complete idle graph');
 const nodes=before.nodes.filter(n=>n.ref.node_id===ref.node_id);
 need(nodes.length===1&&nodes[0].locked===false&&['document_id','workflow_id','node_id'].every(k=>nodes[0].ref[k]===ref[k]),'node owner');
 const position=nodes[0].position;
 need(['x','y'].every(k=>Number.isFinite(position?.[k])&&position[k]>=0&&position[k]<=10000),'bounded position');
 const root=page.locator('[data-tid='+JSON.stringify(args.binding.workflow_ref.prefix+';ModelForm;cmpDiagram')+']');
 need(await root.count()===1&&await root.isVisible(),'owned canvas');
 const guard=async()=>{remaining();need(sameGraph(before,await read(page,task)),'graph changed during navigation');};
 const navigation=await reveal({page,root,position,nodeId:args.target==='body'?{node_id:ref.node_id,body_only:true}:ref.node_id,prefix:args.binding.workflow_ref.prefix,scrollNode:args.scroll===true,
  remaining,guard,readViewport,project});
 await guard();const visible=navigation.fully_visible===true;
 return {status:visible?'SUCCEEDED':'FAILED',verified:visible,node:ref,graph_unchanged:true,settings_applied:false,
  fully_visible:visible,cleanup_complete:true,effect_possible:navigation.zoom_steps>0||navigation.navigation_steps?.length>0,
  zoom_steps:navigation.zoom_steps,outline_closed:navigation.outline_closed,viewport:navigation.view,navigation_steps:navigation.navigation_steps};
}
