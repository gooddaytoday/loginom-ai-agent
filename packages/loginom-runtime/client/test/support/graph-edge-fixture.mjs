// One node of a scenario near the edge of the visible diagram. The boxes are those of a live window of 1512 × 862 whose
// diagram takes x 324…1506, y 100…856: a 6 px splitter and the window end follow on the right and at the bottom.
const canvas={left:324,top:100,right:1506,bottom:856},page={width:1512,height:862},tid='MF;TF-1;Graph;Sum';
const parts={'':[0,0,46,63,'body'],';Label;Label':[-21,-30,88,26,'label'],';Input_Data-0':[-13,9,12,20],';Output_Data-0':[47,21,12,20]};
const controls={';Setting':[25,9,20,20,'settings'],';Visualizers':[2,33,20,20,'visualizers']};

export function graphEdgeFixture({x,y=193,selected=false,without=[],keepsSelection=true,locate}={}) {
 const node={verified:true,surface:'graph',locked:false,document_id:'doc',workflow_id:'flow',node_id:'node',tid},path=[{tid:'flow',label:'Scenario'}],calls=[];
 let mode='graph',revision=0;
 // The same nine points as the product: inside the part of the box that is within the window.
 const interaction=([bx,by,width,height])=>{
  if(bx>=page.width||by>=page.height||bx+width<=0||by+height<=0)return {state:'outside_viewport',point:null};
  const left=Math.max(0,bx),right=Math.min(page.width,bx+width),top=Math.max(0,by),bottom=Math.min(page.height,by+height),covering=[];
  for(const fy of [.5,.25,.75])for(const fx of [.5,.25,.75]){
   const point={x:left+(right-left)*fx,y:top+(bottom-top)*fy};
   if(point.x>=canvas.left&&point.x<canvas.right&&point.y>=canvas.top&&point.y<canvas.bottom)return {state:'point_observed',point};
   covering.push({tag:'div',tid:'MF;TF-1;ModelForm;pnlWorkarea;bordersplitter',anchor_tid:null,role:null});
  }
  return {state:'point_not_observed',point:null,covering:covering.slice(0,1)};
 };
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1'},dom_epoch:{document:'dom',revision},
  graph_identity:{status:'observed',container_tid:'MF;TF-1;ModelForm;cmpDiagram',native_prefix:'MF;TF-1;Graph;'},
  prepared_node_context:{...node,surface:mode},wizard:mode==='wizard'?{status:'observed',root_ref:'wizard',owner_context:{status:'observed',node:{tid:'flow>Sum',label:'Sum'},
   path:[...path,{tid:'flow>Sum',label:'Sum'},{tid:'flow>Sum>Настройка',label:'Настройка'}]}}:{status:'absent'},
  node_outputs:{verified:true,surface:'graph',node_selected:selected},
  ui:{masks:[],dialogs:[],elements:mode==='wizard'?[]:Object.entries({...parts,...(selected?controls:{})}).filter(([name])=>!without.includes(name)).map(([name,[dx,dy,width,height,part]])=>{
   const box=[x+dx,y+dy,width,height];
   return {ref:name||'body',tid:tid+name,scope:'graph',bounding_box:{x:box[0],y:box[1],width,height},interaction:interaction(box),...(part?{graph_node:{part}}:{}),
    allowed_actions:['click',...(name===';Setting'?['begin_wizard']:name===';Visualizers'?['open_node_views']:[])],
    ...(name===';Setting'?{wizard_open:{node:{node_label:'Sum',part:'settings'},workflow_path:path}}:{})};})}});
 const channel={now:()=>0,
  observe:async o=>{const s=state();if(o.ready(s)!==true)throw Error('Not observed: '+o.condition);return s;},
  // The navigation shows the whole drawing.
  revealGraphNode:async()=>{calls.push('reveal');({x,y}=locate??{x:700,y:300});if(!keepsSelection)selected=false;revision++;},
  perform:async o=>{const s=state();if(o.ready(s)!==true)throw Error('Not ready: '+o.condition);
   const action=o.resolve(s),target=s.ui.elements.find(e=>e.ref===action.ref);
   // The protection of the product: only a verified visible point is clicked.
   if(target.interaction.state!=='point_observed')throw Object.assign(Error('The observed control has no verified visible interaction point: '+target.tid),{code:'UI_REFERENCE_OBSCURED'});
   calls.push(action.verb+' '+action.ref);revision++;
   if(action.verb==='click')selected=true;if(action.verb==='begin_wizard')mode='wizard';
   return {status:'SUCCEEDED',cleanup_complete:true};}};
 return {channel,calls,state};
}
export const edges={right:{x:1501},'right under the splitter':{x:1496},'right, body under the splitter':{x:1505},'right, body outside':{x:1514},
 left:{x:300},bottom:{y:830,x:700},'bottom, body outside':{y:870,x:700},top:{y:60,x:700}};
