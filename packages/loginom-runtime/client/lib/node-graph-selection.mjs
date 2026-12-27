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

// A late graph mask can arrive after materialization but before selection.
// Only an unchanged native target and this graph's own loading mask may wait.
export function isPreparedGraphBusy({receipt,observation,action}) {
  const after=receipt?.output,node=observation?.prepared_node_context,same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if(action?.verb!=='click'||node?.verified!==true||node.surface!=='graph'||node.locked!==false
    ||!same(node,after?.prepared_node_context)||!['origin','loginom_build','workflow_ref','graph_identity'].every(k=>observation[k]!==undefined&&same(observation[k],after[k]))
    ||!observation.dom_epoch?.document||observation.dom_epoch.document!==after.dom_epoch?.document
    ||after.scan?.complete!==true||after.ui?.truncated?.dialogs!==false||after.ui?.truncated?.masks!==false
    ||after.ui.dialogs.length!==0||after.ui.masks.length!==1)return false;
  const mask=after.ui.masks[0],before=observation.ui.elements.filter(e=>e.ref===action.ref),next=after.ui.elements.filter(e=>e.ref===action.ref);
  return before.length===1&&next.length===1&&before[0].scope==='graph'&&['body','label'].includes(before[0].graph_node?.part)
    &&same(before[0].identity,next[0].identity)&&same(before[0].signature,next[0].signature)
    &&next[0].interaction?.state==='point_not_observed'&&next[0].allowed_actions?.includes('click')
    &&mask.kind==='busy'&&!mask.dialog_ref&&mask.target_tid===observation.workflow_ref.prefix+';ModelForm'
    &&typeof mask.graph_loading_owner_ref==='string'&&mask.graph_loading_owner_ref===observation.graph_identity.container_ref;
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

// The key goes to the port a click has just selected, so the pointer rests there. Loginom then shows the hint of the port,
// and beside a node in the corner of the diagram there is no room for it: it covers the port itself. The refused gesture
// pressed nothing and the hint leaves by itself, so wait for the port and press once more. Otherwise the refusal stands.
export async function pressSelectedPort(channel,port,options) {
  try {return await channel.perform(options);}
  catch(error) {
    const r=error?.receipt;
    if(r?.status!=='NOT_APPLIED'||r.effect_possible!==false||r.cleanup_complete!==true||r.error?.code!=='UI_REFERENCE_OBSCURED')throw error;
    const free=await channel.observe({condition:'selected port free of the hint over it',
      ready:s=>options.ready(s)&&s.ui.elements.some(e=>e.tid===port.tid&&e.interaction?.state==='point_observed')}).catch(()=>null);
    if(!free)throw error;
    return channel.perform({...options,initialObservation:free});
  }
}

export async function selectPreparedGraphNode(channel, initialObservation, condition, {refreshReplacedBody=false,settleGraph=false}={}) {
  const node=initialObservation.prepared_node_context;
  const same=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
    &&['document_id','workflow_id','node_id','tid'].every(k=>s.prepared_node_context[k]===node[k]);
  let label=false,selection;
  const refresh={...(refreshReplacedBody?{refreshReplacedBody:isPreparedBodyReplacement}:{}),
    ...(settleGraph?{refreshGraphBusy:isPreparedGraphBusy,confirmIdentity:s=>s.dom_epoch}:{})};
  if(settleGraph)initialObservation=await channel.observe({condition,ready:same,confirmIdentity:s=>s.dom_epoch});
  // D50: a node placed beyond a narrower window (x past the viewport) has no selection point, and one across its edge has
  // no reachable controls. Reveal it first, as port opening and execution do, then select it in the fresh observation.
  initialObservation=await showCutNode(channel,initialObservation,()=>channel.observe({condition:condition+' after revealing the node',
    ready:s=>same(s)&&s.ui.elements.some(e=>(e.tid===node.tid&&e.graph_node?.part==='body'||e.tid===node.tid+';Label;Label'&&e.graph_node?.part==='label')
      &&e.interaction?.state==='point_observed')}));
  let receipt=await channel.perform({condition,initialObservation,ready:same,identity:()=>node,...refresh,resolve:s=>{
    const action=preparedGraphSelection(s);
    selection={observation:structuredClone(s),action};
    label=s.ui.elements.find(e=>e.ref===action.ref)?.graph_node?.part==='label';
    return action;
  }});
  if(label) {
    // Moving to the label dismisses Loginom's hover overlay. A fresh body click
    // then exposes the settings controls just as in the ordinary path.
    const restored=await channel.observe({condition:'prepared body visible after leaving hover controls',ready:s=>same(s)
      &&s.ui.elements.some(e=>e.tid===node.tid&&e.graph_node?.part==='body'&&e.interaction?.state==='point_observed')});
    receipt=await channel.perform({condition:'select prepared body after hover dismissal',initialObservation:restored,ready:same,identity:()=>node,...refresh,
      resolve:s=>{const action=preparedGraphSelection(s);if(s.ui.elements.find(e=>e.ref===action.ref)?.graph_node?.part!=='body')throw Error('Prepared body remains covered');selection={observation:structuredClone(s),action};return action;}});
  }
  return {...selection,receipt};
}
