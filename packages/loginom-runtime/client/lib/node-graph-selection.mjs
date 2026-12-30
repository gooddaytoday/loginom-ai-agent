// A selected node's hover controls can cover the entire SVG body. Its observed
// label remains a native selection target; never click the execution overlay.
export function preparedGraphSelection(state) {
  const node=state.prepared_node_context;
  if(node?.verified!==true||node.surface!=='graph'||typeof node.tid!=='string')throw Error('Prepared graph node required for selection');
  for(const [part,tid] of [['body',node.tid],['label',node.tid+';Label;Label']]) {
    const matches=state.ui.elements.filter(e=>e.tid===tid&&e.graph_node?.part===part
      &&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed');
    if(matches.length>1)throw Error('Prepared graph selection is ambiguous');
    if(matches.length===1)return {verb:'click',ref:matches[0].ref};
  }
  throw Error('Prepared graph node has no observed selection point');
}

// A failed graph selection may observe a new SVG body for the same native node.
// Do not generalize this proof to labels, controls, hidden bodies or uncertain effects.
export function isPreparedBodyReplacement({receipt,observation,action}) {
  const after=receipt?.output,a=observation?.prepared_node_context,b=after?.prepared_node_context;
  const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  if(action?.verb!=='click'||a?.verified!==true||b?.verified!==true
    ||a.surface!=='graph'||b.surface!=='graph'||a.locked!==false||b.locked!==false
    ||!['document_id','workflow_id','node_id','tid'].every(k=>typeof a[k]==='string'&&a[k].length>0&&a[k]===b[k])
    ||!['origin','loginom_build','workflow_ref','graph_identity'].every(k=>observation[k]!==undefined&&same(observation[k],after[k]))
    ||typeof observation.dom_epoch?.document!=='string'||observation.dom_epoch.document!==after.dom_epoch?.document
    ||after.scan?.complete!==true||!Array.isArray(after.ui?.elements)
    ||!['dialogs','masks'].every(k=>Array.isArray(after.ui[k])&&after.ui[k].length===0&&after.ui.truncated?.[k]===false))return false;
  const before=observation.ui?.elements?.filter(e=>e.ref===action.ref&&e.tid===a.tid)??[];
  const fresh=after.ui.elements.filter(e=>e.tid===a.tid);
  if(before.length!==1||fresh.length!==1)return false;
  const old=before[0],next=fresh[0];
  return typeof next.ref==='string'&&next.ref!==old.ref
    &&[old,next].every(e=>e.scope==='graph'&&e.graph_node?.part==='body'
      &&e.allowed_actions?.includes('click')&&e.interaction?.state==='point_observed')
    &&same(old.identity,next.identity)&&same(old.signature,next.signature);
}

// A part of the prepared node lies past the window, or under the splitter or a panel beside the diagram. A sliver of the
// body or the label can still have a point, while the settings button, the visualizers or a port cannot be clicked.
// What lies over the diagram (hover controls, a tooltip, the console) is not its edge; a loading mask passes by itself.
// The label and the floating note do not count: nothing but the selection uses the label, and at the very top it cannot be shown.
export function isPreparedNodeCut(state) {
  const {tid}=state.prepared_node_context;
  return state.ui.elements.some(e=>(e.tid===tid||e.tid?.startsWith(tid+';')&&!/^(?:Label|Note)(?:;|$)/.test(e.tid.slice(tid.length+1)))
    &&(e.interaction?.state==='outside_viewport'||e.interaction?.beyond_diagram===true&&!state.ui.masks?.length));
}

// Every gesture on the node or its controls starts from the whole node: navigate the view once, then observe again.
// Scrolling comes before the zoom: at the smallest scale a node beside a scrolled view is reached no other way.
export async function showCutNode(channel,state,observe) {
  if(!isPreparedNodeCut(state)||typeof channel.revealGraphNode!=='function')return state;
  await channel.revealGraphNode({scroll:true});
  return observe();
}

// The source of a node that does not exist yet: a view left at the other end of a long scheme hides it. If it cannot be shown,
// only the view has moved, so the refusal is settled and leaves nothing to inspect or release.
export async function showCutSource(channel,state,observe) {
  try {return await showCutNode(channel,state,observe);}
  catch(error) {
    if(error?.receipt?.action_key!=='node.viewport.reveal.internal'||error.receipt.cleanup_complete!==true)throw error;
    const refusal=Error('The source node cannot be brought into view at the smallest scale. No node or link was created. '
      +'Move the source closer to the other nodes (dock_node_apply on it with target.position), execute it, then repeat this request with a NEW operation_id.');
    refusal.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
    throw refusal;
  }
}

export async function selectPreparedGraphNode(channel, initialObservation, condition, {refreshReplacedBody=false,settleGraph=false,reached}={}) {
  const node=initialObservation.prepared_node_context;
  const same=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
    &&['document_id','workflow_id','node_id','tid'].every(k=>s.prepared_node_context[k]===node[k]);
  let label=false,selection;
  const refresh={...(refreshReplacedBody?{refreshReplacedBody:isPreparedBodyReplacement}:{}),
    ...(settleGraph?{confirmIdentity:s=>s.dom_epoch}:{})};
  if(settleGraph)initialObservation=await channel.observe({condition,ready:same,confirmIdentity:s=>s.dom_epoch});
  // D50: a node placed beyond a narrower window (x past the viewport) has no selection point, and one across its edge has
  // no reachable controls. Reveal it first, as port opening and execution do, then select it in the fresh observation.
  initialObservation=await showCutNode(channel,initialObservation,()=>channel.observe({condition:condition+' after revealing the node',
    ready:s=>same(s)&&s.ui.elements.some(e=>(e.tid===node.tid&&e.graph_node?.part==='body'||e.tid===node.tid+';Label;Label'&&e.graph_node?.part==='label')
      &&e.interaction?.state==='point_observed')}));
  let receipt=await channel.perform({condition,initialObservation,ready:same,identity:()=>node,...refresh,...(reached?{reached:s=>same(s)&&reached(s)}:{}),resolve:s=>{
    const action=preparedGraphSelection(s);
    selection={observation:structuredClone(s),action};
    label=s.ui.elements.find(e=>e.ref===action.ref)?.graph_node?.part==='label';
    return action;
  }});
  if(label&&receipt?.status!=='NOT_APPLIED') {
    // Moving to the label dismisses Loginom's hover overlay. A fresh body click
    // then exposes the settings controls just as in the ordinary path.
    const restored=await channel.observe({condition:'prepared body visible after leaving hover controls',ready:s=>same(s)
      &&s.ui.elements.some(e=>e.tid===node.tid&&e.graph_node?.part==='body'&&e.interaction?.state==='point_observed')});
    receipt=await channel.perform({condition:'select prepared body after hover dismissal',initialObservation:restored,ready:same,identity:()=>node,...refresh,
      resolve:s=>{const action=preparedGraphSelection(s);if(s.ui.elements.find(e=>e.ref===action.ref)?.graph_node?.part!=='body')throw Error('Prepared body remains covered');selection={observation:structuredClone(s),action};return action;}});
  }
  return {...selection,receipt};
}

// Select the output of a source before F3. A press can move the scheme under the pointer: once a node is deleted, Loginom corrects
// the canvas only with the next change of the selection. Then no port is selected and F3 would open a window that asks to choose a
// node. The scheme stands still after that, so select again; a selection changes nothing else.
// Loginom also ignores a press on the port whose preview was the last thing opened: its node is selected in between.
export async function selectSourcePort(channel,state,port,node) {
  const graph=s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent';
  const controls=(s,verb)=>s.ui.elements.filter(e=>e.tid===port.tid&&e.allowed_actions.includes(verb));
  const body=s=>s.ui.elements.filter(e=>e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'&&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed');
  for(let attempt=0;attempt<3;attempt++) {
    if(attempt&&body(state).length===1) {
      await channel.perform({condition:'select the source node before its output',initialObservation:state,ready:s=>graph(s)&&body(s).length===1,
        identity:()=>node,resolve:s=>({verb:'click',ref:body(s)[0].ref})});
      state=await channel.observe({condition:'source output after its node was selected',readOutputs:true,ready:s=>graph(s)&&controls(s,'click').length===1});
    }
    await channel.perform({condition:'select upstream output for schema preview',initialObservation:state,ready:s=>graph(s)&&controls(s,'click').length===1,
      identity:()=>({node,port_guid:port.port_guid}),resolve:s=>({verb:'click',ref:controls(s,'click')[0].ref})});
    state=await channel.observe({condition:'selected upstream output preview command',readOutputs:true,
      ready:s=>graph(s)&&s.node_outputs?.verified===true&&controls(s,'press').length>0});
    if([undefined,port.port_guid].includes(state.node_outputs.selected_port_guid))return state;
  }
  const error=Error('The upstream output could not be selected in the scheme, so its fields were not read. No node or link was created; retry with a NEW operation_id.');
  error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;
}
