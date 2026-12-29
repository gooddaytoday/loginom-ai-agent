import { createHash } from 'node:crypto';
import {journalCopy} from './execution-journal.mjs';
import {plainPageError} from './page-error.mjs';
import { NODE_ADD_ONLY_MODE, NODE_TYPES, validateNodeTargetRequest } from './node-contracts.mjs';
import {samePlacementGraph} from './node-placement.mjs';
import {normalizeVariablesToTableLinkGraph} from './variables-vartodata-target.mjs';
import {variablesColumnUnionTargetRequest} from './variables-coluniondatavar-parameters.mjs';
import {checkNodeUngroup,compareNodeUngroup,describeNodeUngroup,nodeUngroupProblem,planNodeUngroup} from './node-ungroup.mjs';
import {compareNodeGroup,describeNodeGroup,nodeGroupProblem,nodeGroupRecalculation,planNodeGroup,pointsAtNode,referenceProblem,verifyNodeGroup} from './node-group.mjs';

const joinDesignTitle=NODE_TYPES['transform.join_data'].title;
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
// The native output boundary follows the diagram's right extent on repaint.
// Its horizontal layout is not a graph edit; GUID, role, ports and y remain bound.
const domainNode=({dom_epoch,...value})=>value.type==='control.supernode_output'&&value.boundary_role==='output'&&Number.isFinite(value.position?.x)?{...value,position:{...value.position,x:0}}:value;
export const sameDomainGraph=samePlacementGraph;

export function proveReloadedNode(operation, first, second, {readOnly=false}={}) {
  const state=operation.nodeApply, target=operation.targetPhase;
  const original=target?.final_graph, id=state?.node?.node_id, type=state?.request.target.type;
  const exact=g=>g?.complete===true&&g.workflow_ref&&Array.isArray(g.nodes)&&Array.isArray(g.links)&&Array.isArray(g.foreign_links)
    &&g.nodes.every(n=>n.ref?.document_id===g.document_id&&n.ref?.workflow_id===g.workflow_ref.workflow_id
      &&typeof n.ref.node_id==='string'&&n.ref.node_id.length>0)
    &&new Set(g.nodes.map(n=>n.ref.node_id)).size===g.nodes.length;
  if(state?.pending?.phase!=='configure'||!target?.completed||!id||target.targetId!==id||!exact(original)
    ||!original.nodes.some(n=>same(n.ref,state.node)&&n.type===type)||!exact(first)
    ||first.document_id===original.document_id||first.workflow_ref.workflow_id===original.workflow_ref.workflow_id
    ||first.interaction_ready!==true||first.nodes.some(n=>n.locked!==false)||!same(first,second))return null;
  const localTid=(tid,prefix)=>tid.startsWith(prefix+';')?tid.slice(prefix.length):tid;
  const content=({document_id,workflow_ref,dom_epoch,interaction_ready,nodes,foreign_links,rest_connection_links,...edges},readOnly)=>{
    const tid=value=>localTid(value,workflow_ref.prefix);
    return {path:workflow_ref.navigation_path.map((part,i)=>({tid:tid(part.tid),
      label:i===2&&readOnly?part.label.replace(/ \(только чтение\)$/,''):part.label})),
      nodes:nodes.map(({ref,...n})=>domainNode({...n,node_id:ref.node_id})),
      foreign_links:foreign_links.map(tid),rest_connection_links:(rest_connection_links??[]).map(link=>({...link,tid:tid(link.tid)})),...edges};
  };
  const node=first.nodes.find(n=>n.ref.node_id===id);
  // A missing target can only be explained by reverting this operation's
  // creation. Compare the whole pre-create graph, including unrelated links.
  const expected=node?original:state.request.target.kind==='new'&&target.baseline;
  if(!exact(expected)||!same(content(expected,false),content(first,readOnly)))return null;
  return {node:node?.ref??null,target_state:node?'retained':'absent'};
}

export function normalizeGraphRefusal(effect,receipt){
 if(effect.kind==='connect'&&receipt?.status==='FAILED'&&receipt.action_key==='link.create'
   &&receipt.operation_id===effect.id&&receipt.phase==='preconditions'&&receipt.effect_possible===false
   &&receipt.cleanup_complete===true&&receipt.error?.code==='CAPABILITY_ERROR')
   return {...receipt,status:'NOT_APPLIED',native_status:'FAILED'};
 return receipt;
}
// D40 live P08 №6 (Beta 2, calc-sample): the new node's DOM was rebound twice during the link drag, the native connection
// owner was lost («Link validation drag owner changed: connection_first,source_cell») and the released drag ended
// AMBIGUOUS. A complete, interaction-ready graph equal to the graph before the gesture (no link, nothing moved) proves
// that the drag made no change: settle it like a refused gesture, never as a made link.
// The link capability reports the native connection handler it saw: without a connection source the released mouse
// cannot make an edge. Only that report, with no added link, admits the graph comparison below.
export function lostDragOwner(effect,receipt){
 if(effect?.kind!=='connect'||receipt?.status!=='AMBIGUOUS'||receipt.action_key!=='link.create'||receipt.operation_id!==effect.id
  ||receipt.phase!=='applying'||receipt.cleanup_complete!==true||receipt.output?.added_links?.length)return false;
 const observed=/Link validation drag owner changed: [a-z_,]+; observed=(\{[^}]*\})/.exec(String(receipt.error?.message??''))?.[1];
 try{const o=JSON.parse(observed);return o.connection_first===false&&o.source_cell===false;}catch{return false;}
}
// D74 (the owner's scenario): another node covered the input port, so the held link never found a native target and was
// released over none. The capability reports that state before the release; as above, only an equal graph settles it.
export function releasedOffTarget(effect,receipt){
 if(effect?.kind!=='connect'||receipt?.action_key!=='link.create'||receipt.operation_id!==effect.id
  ||receipt.phase!=='applying'||receipt.cleanup_complete!==true||receipt.output?.added_links?.length
  ||receipt.error?.message!=='Validated link target is no longer ready')return false;
 const events=receipt.trace??[],at=events.findLastIndex(e=>e.event==='link_target_not_ready');
 return at>=0&&events[at].state==='ready'&&events[at].native_target===false&&events.slice(at).some(e=>e.event==='mouse_released');
}
const releasedWithoutLink=(effect,receipt)=>receipt?.status==='AMBIGUOUS'&&(lostDragOwner(effect,receipt)||releasedOffTarget(effect,receipt));
export function unchangedLinkAttempt(effect,receipt,before,after){
 if(!releasedWithoutLink(effect,receipt)||after?.complete!==true||after.interaction_ready!==true
  ||!before||!sameDomainGraph(before,after))return null;
 return {...receipt,status:'NOT_APPLIED',effect_possible:false,native_status:'AMBIGUOUS',refusal_proof:'complete_unchanged_graph'};
}
// The press did nothing: Loginom collapses or expands in half a second, and the gesture waited for it to the end. A gesture
// that was stopped earlier proves nothing yet.
const submodelPress={group_nodes:'nodes_collapsed',ungroup_node:'submodel_expanded'};
const unansweredPress=(effect,receipt)=>!!submodelPress[effect?.kind]&&receipt?.status==='AMBIGUOUS'&&receipt.cleanup_complete===true
  &&String(receipt.error).startsWith('Readiness timeout: '+submodelPress[effect.kind]);
const unchangedAttempt=(effect,receipt,before,after)=>unchangedLinkAttempt(effect,receipt,before,after)
  ??(unansweredPress(effect,receipt)&&after?.complete===true&&after.interaction_ready===true&&before&&sameDomainGraph(before,after)
    ?{...receipt,status:'NOT_APPLIED',effect_possible:false,native_status:'AMBIGUOUS',refusal_proof:'complete_unchanged_graph'}:null);
// Any other finished link drag is judged by the scheme itself. Loginom may draw a link a moment after the mouse is released,
// so a missing one counts only when several looks in a row find the ready scheme exactly as it was.
const finishedLinkDrag=(effect,receipt)=>effect.kind==='connect'&&receipt?.status==='AMBIGUOUS'&&receipt.action_key==='link.create'
 &&receipt.operation_id===effect.id&&receipt.phase==='applying'&&receipt.cleanup_complete===true
 &&!receipt.output?.added_links?.length&&!receipt.output?.added_ports?.length
 &&!!receipt.trace?.some(e=>e.event==='mouse_released');
// Every other gesture waits until its effect is on the scheme. When it waited to the end in vain, the scheme decides as well.
const waitedInVain=(effect,receipt)=>!submodelPress[effect.kind]&&receipt?.status==='AMBIGUOUS'&&receipt.cleanup_complete===true
 &&String(receipt.error).startsWith('Readiness timeout: graph_effect_visible_and_drag_idle');
// The drag of a node changes only its place, so the scheme at rest tells its whole outcome, whatever stopped the gesture.
const finishedMove=(effect,receipt)=>effect.kind==='move'&&receipt?.status==='AMBIGUOUS'&&receipt.cleanup_complete===true;
// Loginom deletes only after «Да» in its question. The browser reports a deletion that stopped before that answer.
const unconfirmedDeletion=(effect,receipt)=>['remove_link','delete_node'].includes(effect.kind)&&receipt?.status==='AMBIGUOUS'
 &&receipt.cleanup_complete===true&&receipt.deletion_unconfirmed===true;
const finishedGesture=(effect,receipt)=>finishedLinkDrag(effect,receipt)||finishedMove(effect,receipt)||waitedInVain(effect,receipt)||unconfirmedDeletion(effect,receipt);
async function settleAttempt(effect,receipt,graph,adapter,look){
 let refused=unchangedAttempt(effect,receipt,effect.before,graph);
 if(refused||!finishedGesture(effect,receipt))return {refused,graph};
 const wait=adapter.wait??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
 const moving=finishedMove(effect,receipt),unchanged=g=>sameDomainGraph(effect.before,g);
 for(let looks=0,still=0,last=effect.before;looks<8&&(moving?!verifyNodeTargetEffect(effect,graph,adapter.positionMatches):unchanged(graph));looks++){
  still=graph.complete!==true||graph.interaction_ready!==true?0:sameDomainGraph(last,graph)?still+1:1;last=graph;
  if(still===3){if(unchanged(graph))refused={...receipt,status:'NOT_APPLIED',effect_possible:false,native_status:'AMBIGUOUS',refusal_proof:'complete_unchanged_graph'};break;}
  await wait(700);graph=await look();
 }
 return {refused,graph};
}
const settledGraphRefusal=(effect,recovery,receipt,graph)=>recovery?.completed===true&&recovery.cleanup_complete===true
 &&receipt?.status==='NOT_APPLIED'&&receipt.effect_possible===false&&receipt.cleanup_complete===true
 &&(receipt.native_status==='FAILED'||effect.kind==='create'||receipt.native_status==='AMBIGUOUS'&&receipt.refusal_proof==='complete_unchanged_graph')
 &&sameDomainGraph(effect.before,graph);

const keepBefore = (effect,request) => effect.kind==='move'||effect.kind==='connect'
  &&(effect.parameters.edge.kind==='variables'||request.target.type==='transform.join_data'&&effect.parameters.edge.input===1);
const conflict = message => Object.assign(Error(message), {code:'NODE_GRAPH_CONFLICT'});
const edgeKey = e => [e.source, e.output, e.target, e.input,...(e.kind?[e.kind]:[])].join('|');
const connectionKeys = ['links','variable_links','rest_connection_links'];
function connectionsTouching(graph, ids) {
  const touches = link => ids.has(link.source) || ids.has(link.target);
  const independentNative = new Set((graph.rest_connection_links??[]).filter(link=>!touches(link)).map(link=>link.tid));
  return {
    links:graph.links.filter(touches),
    variable_links:(graph.variable_links??[]).filter(touches),
    rest_connection_links:(graph.rest_connection_links??[]).filter(touches),
    // An untyped native link does not prove which GUIDs it connects.
    foreign_links:(graph.foreign_links??[]).filter(tid=>!independentNative.has(tid)),
    foreign_link_ends:(graph.foreign_link_ends??[]).filter(touches),
  };
}
const node = (graph, id) => {
  const matches = graph.nodes.filter(n => n.ref.node_id === id);
  if (matches.length !== 1) throw new Error('Node identity is absent or ambiguous');
  return matches[0];
};

// The tid of a foreign link repeats both captions, so a rename changes the text of the links of that node. Compare those
// by their native ends and ports; every other link, or one whose ends are unknown, still by its text.
const foreignLinks=(graph,renamed)=>renamed===undefined?graph.foreign_links:graph.foreign_links?.map((tid,i)=>{
  const end=graph.foreign_link_ends?.[i],ports=/\|(Output_[^;|]+)\|.*\|(Input_[^;|]+)$/.exec(tid);
  return ports&&(end?.source===renamed||end?.target===renamed)?JSON.stringify([end.source,ports[1],end.target,ports[2]]):tid;
}).sort();

// One comparison is shared by immediate verification and lost-reply recovery.
export function verifyNodeTargetEffect(effect, after, positionMatches) {
  const before=effect.before,p=effect.parameters,kind=effect.kind;
  if(kind==='group_nodes')return verifyNodeGroup(effect,after);
  if(kind==='ungroup_node'){const found=compareNodeUngroup(effect,after);return found?.intact?found:null;}
  if(kind==='connect')after=normalizeVariablesToTableLinkGraph(before,after,p.edge);
  if(!after.complete || after.dom_epoch!==before.dom_epoch || after.document_id!==before.document_id || !same(after.workflow_ref,before.workflow_ref))return null;
  const keep=(g,ids,edges=[])=>({nodes:g.nodes.filter(n=>!ids.includes(n.ref.node_id)).map(domainNode),links:g.links.filter(e=>!edges.includes(edgeKey(e))),variable_links:(g.variable_links??[]).filter(e=>!edges.includes(edgeKey(e)))});
  if(kind==='create'){
    if(effect.receipt?.create_mismatch)return null;
    const added=after.nodes.filter(n=>!before.nodes.some(b=>b.ref.node_id===n.ref.node_id));
    if(added.length!==1 || added[0].type!==p.type)return null;
    const id=added[0].ref.node_id,auto=after.links.filter(e=>!before.links.some(b=>edgeKey(b)===edgeKey(e)));
    const autoVariables=(after.variable_links??[]).filter(e=>!(before.variable_links??[]).some(b=>edgeKey(b)===edgeKey(e)));
    // Loginom 7.4.2 also connects a nearby REST reference on a manual drop.
    // Only the native reader's typed GUID pair may explain a new foreign tid.
    const service=(after.rest_connection_links??[]).filter(e=>!(before.foreign_links??[]).includes(e.tid));
    if(service.length>1 || service.some(e=>!['integration.rest_request','integration.soap_request','imports.database'].includes(p.type)||e.target!==id
      ||!before.nodes.some(n=>n.ref.node_id===e.source)||!nativeRestServiceEdge(after,e))
      ||!same(after.foreign_links?.filter(tid=>!service.some(e=>e.tid===tid)),before.foreign_links)
      ||!same((after.rest_connection_links??[]).filter(e=>!service.includes(e)),before.rest_connection_links??[]))return null;
    const autoKeys=[...auto,...autoVariables].map(edgeKey);
    if([...auto,...autoVariables].some(e=>e.source!==id&&e.target!==id) || !same(keep(before,[id],autoKeys),keep(after,[id],autoKeys)))return null;
    if(p.add_only===true){
      // A fresh observation proves the node, but only the completed create
      // receipt can authorize deleting one of its exact native links.
      const owned=(edges,key)=>edges.filter(edge=>typeof edge.native_link_guid==='string'&&edge.native_link_guid
        &&effect.receipt?.status==='SUCCEEDED'&&effect.receipt.cleanup_complete===true
        &&effect.receipt.drop_link_guids?.includes(edge.native_link_guid)
        &&effect.receipt.after?.[key]?.some(original=>same(original,edge)));
      const links=owned(auto,'links'),variables=owned(autoVariables,'variable_links'),services=owned(service,'rest_connection_links');
      return {node_id:id,auto_created_links:links,auto_created_service_links:services,auto_created_variable_links:variables,
        add_only_unowned_links:links.length+variables.length+services.length!==auto.length+autoVariables.length+service.length};
    }
    return {node_id:id,auto_created_links:auto,auto_created_service_links:service,auto_created_variable_links:autoVariables};
  }
  if(kind==='remove_link'&&p.edge.output==='connection:0'&&p.edge.input==='connection:0'){
    const service=(before.rest_connection_links??[]).filter(e=>same(e,p.edge));
    return service.length===1&&nativeRestServiceEdge(before,service[0])
      &&same(after.foreign_links,before.foreign_links.filter(tid=>tid!==service[0].tid))
      &&same(after.rest_connection_links??[],before.rest_connection_links.filter(e=>e!==service[0]))
      &&same(keep(before,[]),keep(after,[]))?{}:null;
  }
  if(kind==='delete_node'){
    // Exactly this node and its own edges disappear. A foreign tid may vanish
    // only as the node's own native REST/DB service edge; others must remain.
    const id=p.ref.node_id,touches=e=>e.source===id||e.target===id;
    if(before.nodes.filter(n=>n.ref.node_id===id).length!==1||after.nodes.some(n=>n.ref.node_id===id))return null;
    const service=(before.rest_connection_links??[]).filter(touches),gone=service.map(e=>e.tid);
    const rest=g=>(g.rest_connection_links??[]).filter(e=>!touches(e));
    // A downstream variable input fed only by the deleted node may disappear
    // natively, renumbering the remaining dynamic ports. Bind survivors by GUID.
    const fed=(before.variable_links??[]).filter(e=>e.source===id);
    const dropped=new Set(fed.map(e=>e.target_port_guid)),narrowed=new Set(fed.map(e=>e.target));
    if(fed.some(e=>typeof e.target_port_guid!=='string'||!e.target_port_guid))return null;
    const port=n=>!narrowed.has(n.ref.node_id)?n:{...n,variable_outputs:n.variable_outputs??[],
      variable_inputs:(n.variable_inputs??[]).filter(v=>!dropped.has(v.port_guid)).map(({kind,port_guid})=>({kind,port_guid})),
      other_ports:(n.other_ports??[]).filter(name=>!/^Input_(?:Var-\d+|ControlVar)$/.test(name))};
    const remaining=g=>({nodes:g.nodes.filter(n=>n.ref.node_id!==id).map(port).map(domainNode),links:g.links.filter(e=>!touches(e)),
      variable_links:(g.variable_links??[]).filter(e=>!touches(e)).map(({input,...e})=>narrowed.has(e.target)?e:{...e,input})});
    return same(after.foreign_links,before.foreign_links.filter(tid=>!gone.includes(tid)))&&same(rest(after),rest(before))
      &&![...after.links,...after.variable_links??[],...after.rest_connection_links??[]].some(touches)&&same(remaining(before),remaining(after))
      ?{removed_links:before.links.filter(touches),removed_variable_links:(before.variable_links??[]).filter(touches),removed_service_links:service}:null;
  }
  const [linksAfter,linksBefore]=[after,before].map(g=>foreignLinks(g,kind==='rename'?p.ref.node_id:undefined));
  if(!same(linksAfter,linksBefore))return null;
  if(kind==='add_variable_input'){
    let current,original;try{current=node(after,p.ref.node_id);original=node(before,p.ref.node_id);}catch{return null;}
    const ports=current.variable_inputs,old=original.variable_inputs;
    if(original.type!=='variables.column_union'||p.input!==2||old?.length!==2||ports?.length!==3
      ||!same(ports.slice(0,2),old)||ports[2].kind!=='variables'||ports[2].port!==2||ports[2].native_index!==2||!ports[2].port_guid
      ||!Array.isArray(original.other_ports)||!same(current.other_ports,[...original.other_ports,'Input_Var-2'].sort()))return null;
    return same(domainNode({...current,variable_inputs:old,other_ports:original.other_ports}),domainNode(original))
      &&same(keep(before,[p.ref.node_id]),keep(after,[p.ref.node_id]))?{}:null;
  }
  if(kind==='reveal_control'){
    let current,original;try{current=node(after,p.ref.node_id);original=node(before,p.ref.node_id);}catch{return null;}
    const control=current.variable_inputs?.filter(v=>v.kind==='control');
    if(control?.length!==1||control[0].port!==0||typeof control[0].port_guid!=='string'
      ||original.variable_inputs?.some(v=>v.kind==='control')
      ||!same(current.variable_inputs.filter(v=>v.kind!=='control'),original.variable_inputs??[])
      ||!same(current.variable_outputs??[],original.variable_outputs??[])
      ||!same(current.other_ports,[...(original.other_ports??[]),'Input_ControlVar'].sort()))return null;
    const restored={...current};for(const key of ['variable_inputs','variable_outputs','other_ports']){
      if(Object.hasOwn(original,key))restored[key]=original[key];else delete restored[key];
    }
    return same(domainNode(restored),domainNode(original))&&same(keep(before,[p.ref.node_id]),keep(after,[p.ref.node_id]))?{}:null;
  }
  if(['rename','move','add_input'].includes(kind)){
    let current,original;try{current=node(after,p.ref.node_id);original=node(before,p.ref.node_id);}catch{return null;}
    const field=kind==='rename'?'label':kind==='move'?'position':'inputs';
    const correct=kind==='rename'?current.label===p.label:kind==='move'?positionMatches(current,p.position,effect):same(current.inputs,[...original.inputs,p.input]);
    return correct && same(domainNode({...current,[field]:original[field]}),domainNode(original)) && same(keep(before,[p.ref.node_id]),keep(after,[p.ref.node_id]))?{}:null;
  }
  if(kind==='connect'||kind==='remove_link'){
    const key=edgeKey(p.edge),present=(p.edge.kind?after.variable_links??[]:after.links).some(e=>edgeKey(e)===key);
    return present===(kind==='connect') && same(keep(before,[],[key]),keep(after,[],[key]))?{}:null;
  }
  return null;
}

function verifyPreparedTargetEffect(effect, after, positionMatches, request, state) {
  const proof=verifyNodeTargetEffect(effect,after,positionMatches);
  if(proof||effect.kind!=='connect'||request?.target?.kind!=='new'||request.target.type!=='transform.join_data')return proof;
  const before=effect.before;
  const receipt=effect.receipt;
  const edge=effect.parameters.edge;
  if(edge.kind||edge.input!==1||edge.target!==state.targetId||after.interaction_ready!==true
    ||receipt?.action_key!=='link.create'||receipt.operation_id!==effect.id||receipt.phase!=='applying'
    ||receipt.status!=='AMBIGUOUS'||receipt.effect_possible!==true||receipt.cleanup_complete!==true
    ||receipt.output?.reason!=='unrelated graph changed'||!same(receipt.output.added_ports,[]))return null;

  // LAB-2082: the second native Join link changes its default caption and
  // rewrites the first link's DOM TID. The native node and first edge must stay.
  const original=before.nodes.find(n=>n.ref.node_id===edge.target);
  const current=after.nodes.find(n=>n.ref.node_id===edge.target);
  if(original?.type!=='transform.join_data'||original.label!==joinDesignTitle||current?.label!=='Левое'
    ||request.target.label!==undefined&&request.target.label!==original.label)return null;
  const incoming=before.links.filter(link=>link.target===edge.target);
  if(incoming.length!==1||incoming[0].input!==0)return null;
  const prior=state.receipts.find(r=>r.verified&&r.kind==='connect'&&same(r.parameters.edge,incoming[0]));
  const priorReceipt=prior?.receipt?.receipt??prior?.receipt;
  const oldSuffix=`|${joinDesignTitle}|Input_Data-0`;
  let firstTid=priorReceipt?.output?.link_ref?.tid;
  // Loginom draws the first link itself when the node lands beside its source (D74 layout): the create receipt proves it.
  if(!prior&&state.auto_created_links?.some(link=>edgeKey(link)===edgeKey(incoming[0]))
    &&state.receipts.some(r=>r.verified&&r.kind==='create')){
    const source=before.nodes.find(n=>n.ref.node_id===incoming[0].source);
    // The same caption encoding as in the executor's link TIDs.
    if(source)firstTid=`${before.workflow_ref.prefix};Graph;${source.label.replace(/\s/g,'_').replace(/,/g,'')}|Output_Data-${incoming[0].output}${oldSuffix}`;
  }else if(priorReceipt?.status!=='SUCCEEDED'||priorReceipt.operation_id!==prior.id)return null;
  if(typeof firstTid!=='string'
    ||!firstTid.startsWith(before.workflow_ref.prefix+';Graph;')||!firstTid.endsWith(oldSuffix))return null;
  const added=receipt.output.added_links;
  if(!Array.isArray(added)||added.length!==2
    ||!added.includes(firstTid.slice(0,-oldSuffix.length)+'|Левое|Input_Data-0')
    ||!added.some(tid=>typeof tid==='string'&&tid.startsWith(before.workflow_ref.prefix+';Graph;')
      &&tid.endsWith('|Левое|Input_Data-1')))return null;

  const links=after.links.filter(link=>edgeKey(link)!==edgeKey(edge));
  const nodes=after.nodes.map(n=>n===current?{...n,label:original.label}:n);
  return after.links.length===links.length+1 && sameDomainGraph(before,{...after,nodes,links})?{}:null;
}

function nativeRestServiceEdge(graph,edge){
  const source=graph.nodes.filter(n=>n.ref.node_id===edge.source),target=graph.nodes.filter(n=>n.ref.node_id===edge.target);
  return edge.output==='connection:0'&&edge.input==='connection:0'&&graph.foreign_links?.filter(tid=>tid===edge.tid).length===1
    &&source.length===1&&target.length===1&&(source[0].type==='bg-vendor-icon-restclientconnection'&&target[0].type==='integration.rest_request'
     ||source[0].type==='bg-vendor-icon-wsdlclientconnection'&&target[0].type==='integration.soap_request'
     ||source[0].type==='bg-vendor-icon-sqliteunidacdbconnection'&&target[0].type==='imports.database')
    &&source[0].other_ports?.includes('Output_Connection-0')&&target[0].other_ports?.includes('Input_Connection-0')
    &&[source[0],target[0]].every(n=>n.ref.document_id===graph.document_id&&n.ref.workflow_id===graph.workflow_ref.workflow_id);
}

// Two drawings of 88 by 104 model units, a node with its ports and one line of caption, must not lie on each other.
const nodeUnder=(graph,current)=>graph.nodes.find(n=>n!==current&&Number.isFinite(n.position?.x)&&Number.isFinite(n.position?.y)
  &&Math.abs(n.position.x-current.position.x)<88&&Math.abs(n.position.y-current.position.y)<104);
const placeWarning=place=>'The new node stands at '+JSON.stringify(place.observed)+' instead of the requested '+JSON.stringify(place.requested)
  +'. Its place changes nothing in the calculation, and it covers no other node.';
// A completed drag can miss the requested grid point. Settle only that known
// effect: no other graph change and no unknown browser cleanup may be released.
// The place of a node made by this step is cosmetic: it stays where it landed ('accepted') unless it lies on another node.
async function settleMoveMismatch({operation,state,effect,receipt,graph,adapter,record}){
  const made=effect.kind==='move'&&effect.parameters.ref.node_id===state.targetId&&state.receipts.some(r=>r.verified&&r.kind==='create');
  if(effect.kind!=='move'||!(receipt?.status==='SUCCEEDED'||receipt?.status==='AMBIGUOUS'&&graph.interaction_ready===true)||receipt.cleanup_complete!==true
    ||!verifyNodeTargetEffect(effect,graph,()=>true))return false;
  const current=node(graph,effect.parameters.ref.node_id),original=node(effect.before,current.ref.node_id);
  if(!Number.isFinite(current.position?.x)||!Number.isFinite(current.position?.y)
    ||receipt.status==='AMBIGUOUS'&&same(current.position,original.position)
    ||adapter.positionMatches(current,effect.parameters.position,{...effect,receipt})
    ||!sameDomainGraph(effect.before,{...graph,nodes:graph.nodes.map(n=>n===current?{...n,position:original.position}:n)}))return false;
  const under=made&&nodeUnder(graph,current);
  if(made&&!under){state.place={requested:structuredClone(effect.parameters.position),observed:structuredClone(current.position)};return 'accepted';}
  const mismatch={id:effect.id,requested_position:structuredClone(effect.parameters.position),observed_position:structuredClone(current.position),receipt:structuredClone(receipt)};
  const settled={...structuredClone(state),pending:null,last_graph:structuredClone(graph),move_mismatch:mismatch,
    result:{status:'FAILED',phase:'target_incomplete',error:'Completed node move position mismatch: requested '+JSON.stringify(mismatch.requested_position)
      +', observed '+JSON.stringify(mismatch.observed_position)+(under?', where it covers «'+under.label+'»':'')+'; gesture will not be repeated',
      node_id:state.targetId,partial_effect:true,cleanup_complete:true,pending:null,
      effects:state.receipts.map(({id,kind,verified})=>({id,kind,verified})),configured:false,executed:false,package_saved:false}};
  const event={operation_id:operation.id,phase:'node_target_checkpoint',internal_provenance:'node_target_v1',target_state:settled};
  const ack=await record(event);
  if(!same(ack?.target_state,journalCopy(event,ack).target_state))throw Error('Node target journal acknowledgement differs');
  Object.assign(state,settled);
  return true;
}

// Loginom has collapsed the nodes, but not as planned: nothing repeats or undoes the press, because «Развернуть» does not
// bring a lost link back. The reply names what is different and the session goes on.
async function settleGroupFailure({operation,state,graph,record,node_id,error}){
  const settled={...structuredClone(state),pending:null,last_graph:structuredClone(graph),group_failure:true,targetId:node_id,
    result:{status:'FAILED',phase:'target_incomplete',error,node_id,partial_effect:true,cleanup_complete:true,pending:null,
      effects:state.receipts.map(({id,kind,verified})=>({id,kind,verified})),configured:false,executed:false,package_saved:false}};
  const event={operation_id:operation.id,phase:'node_target_checkpoint',internal_provenance:'node_target_v1',target_state:settled};
  const ack=await record(event);
  if(!same(ack?.target_state,journalCopy(event,ack).target_state))throw Error('Node target journal acknowledgement differs');
  Object.assign(state,settled);
  return true;
}
async function settleGroupMismatch({operation,state,effect,receipt,graph,record}){
  if(effect.kind==='ungroup_node'&&['SUCCEEDED','AMBIGUOUS'].includes(receipt?.status)&&receipt.cleanup_complete===true&&compareNodeUngroup(effect,graph)?.intact===false)
    return settleGroupFailure({operation,state,graph,record,node_id:null,error:'Loginom expanded the submodel, but changed something else in the scenario'
      +(receipt.message?'. Loginom said: '+receipt.message:'')+'. The press is not repeated'});
  if(effect.kind!=='group_nodes'||!['SUCCEEDED','AMBIGUOUS'].includes(receipt?.status)||receipt.cleanup_complete!==true)return false;
  const found=compareNodeGroup(effect,graph);
  if(!found||found.intact)return false;
  const label=id=>'«'+(effect.before.nodes.find(n=>n.ref.node_id===id)?.label??id)+'»';
  return settleGroupFailure({operation,state,graph,record,node_id:found.node_id,error:'Loginom collapsed the nodes, but '
    +(found.lost.length?'lost the links '+found.lost.map(e=>label(e.source)+' → '+label(e.target)).join(', '):'changed something else in the scenario')
    +(receipt.message?'. Loginom said: '+receipt.message:'')+'. The new submodel '+found.node_id+' stays in the scenario; the press is not repeated'
    +(found.lost.length?' and «Развернуть» would not bring the links back':'')});
}

function rememberCreatedTarget(state,proof){
  state.targetId=proof.node_id;
  state.auto_created_links=proof.auto_created_links;
  state.auto_created_service_links=proof.auto_created_service_links;
  state.auto_created_variable_links=proof.auto_created_variable_links;
  if(proof.add_only_unowned_links)state.add_only_unowned_links=true;
}

async function reconcileTargetEffect(adapter,effect,graph,deadline,signal){
  const recovery=await adapter.reconcile(effect,graph,deadline,signal);
  const receipt=recovery?.receipt;
  if(effect.kind==='create'&&effect.parameters.add_only===true
    &&recovery?.completed===true&&recovery.verified===true&&recovery.cleanup_complete===false
    &&receipt?.add_only_window_pending===true&&receipt.add_only_window_node_id){
    const proof=verifyNodeTargetEffect({...effect,receipt},graph,adapter.positionMatches);
    if(proof?.node_id===receipt.add_only_window_node_id&&await adapter.verifyAddOnlyCleanup?.(graph,deadline)===true)
      return {...recovery,cleanup_complete:true,add_only_window_reobserved:true};
  }
  return recovery;
}

// Internal graph phase of node.apply. The enclosing runtime owns the gate and
// operation ID; adapters invoke fixed local primitives, never dock_action_run.
// Effects are committed one at a time. A possible effect never retries a gesture.
export async function prepareNodeTarget({ request, operation, adapter, record, signal, now = Date.now, beforeTarget, blocks = [] }) {
  validateNodeTargetRequest(request);
  const addOnly=operation.parameters?.mode===NODE_ADD_ONLY_MODE;
  if(request.target.type==='variables.column_union'&&request.target.kind==='new'&&request.target.label===undefined){
    signal?.throwIfAborted();
    request=variablesColumnUnionTargetRequest(request,operation.targetPhase?.baseline??await adapter.observe(request,operation.deadline,signal));
    validateNodeTargetRequest(request);
  }
  const signature = digest(request);
  const state = operation.targetPhase ??= { signature, receipts: [], baseline: null, targetId: null, effect_possible: false };
  if (state.signature !== signature) throw new Error('Operation ID reused with a different node target');
  const budget = () => { signal?.throwIfAborted(); if (!(now() < operation.deadline)) throw new Error('Node target deadline exceeded'); };
  const save = async (phase, detail) => {
    const event = { operation_id: operation.id, phase, internal_provenance: 'node_target_v1', ...structuredClone(detail) };
    const ack = await record(event);
    const expected = journalCopy(event, ack);
    if (!ack || !same(ack[phase === 'node_target_effect_prepared' ? 'effect' : phase === 'node_target_refusal_observed' ? 'refusal' : 'target_state'], expected[phase === 'node_target_effect_prepared' ? 'effect' : phase === 'node_target_refusal_observed' ? 'refusal' : 'target_state'])) throw new Error('Node target journal acknowledgement differs');
  };
  const observe = async () => {
    budget();
    const graph = await adapter.observe(request, operation.deadline, signal);
    if (!graph.complete || graph.document_id !== request.document_id || !same(graph.workflow_ref, request.workflow_ref)) throw new Error('Complete graph in the original prepared workflow required');
    if (graph.nodes.length > 200 || graph.links.length > 400 || new Set(graph.nodes.map(n => n.ref.node_id)).size !== graph.nodes.length
      || new Set(graph.links.map(edgeKey)).size !== graph.links.length) throw new Error('Graph exceeds bounds or contains ambiguous identities');
    for (const n of graph.nodes) {
      if (n.ref.document_id !== graph.document_id || n.ref.workflow_id !== graph.workflow_ref.workflow_id) throw new Error('Graph contains foreign node identity');
    }
    return graph;
  };
  const commit = async () => save('node_target_checkpoint', { target_state: state });
  // Private REST preflight authorizes only inserting its generated encoder
  // between the caller-confirmed raw source and the same existing REST node,
  // in place of the direct link or of the encoder it generated there before.
  const retiredRestEncoder = (graph,p,raw) => {
    const own=graph.nodes.filter(n=>n.ref.node_id===p.retired.node_id),into=graph.links.filter(e=>e.target===p.retired.node_id);
    return own.length===1&&own[0].type==='programming.javascript'&&/^URL[ _]query[ _]encoding[ _][0-9a-f]{32}$/.test(own[0].label??'')
      &&own[0].ref.document_id===request.document_id&&own[0].ref.workflow_id===request.workflow_ref.workflow_id
      &&into.length===1&&into[0].source===raw.source.node_id&&into[0].output===raw.output&&into[0].input===0
      &&graph.links.every(e=>e.source!==p.retired.node_id||same(e,p.edge))
      &&!(graph.variable_links??[]).some(e=>e.source===p.retired.node_id||e.target===p.retired.node_id);
  };
  const restInputReplacement = graph => {
    const p=operation.restQueryInput,r=operation.parameters;
    if(!p||r?.finish!=='execute'||r.mode!=='request'||!r.parameters?.connection||!(r.parameters.query_parameters?.length||r.parameters.body_field)
      ||r.target.kind!=='existing'||r.target.type!=='integration.rest_request'
      ||!same(r.target,request.target)||r.document_id!==request.document_id||!same(r.workflow_ref,request.workflow_ref)
      ||r.inputs.length!==1||request.inputs.length!==1)return false;
    const raw=r.inputs[0],encoded=request.inputs[0];
    return p.edge.target===request.target.ref.node_id&&p.edge.input===0&&raw.input===0&&encoded.input===0&&encoded.output===0
      &&(p.retired?p.edge.source===p.retired.node_id&&p.edge.output===0&&retiredRestEncoder(graph,p,raw):p.edge.source===raw.source.node_id&&p.edge.output===raw.output)&&same(encoded.source,p.encoder)
      &&p.encoder.document_id===request.document_id&&p.encoder.workflow_id===request.workflow_ref.workflow_id
      &&node(graph,p.encoder.node_id).type==='programming.javascript'
      &&graph.links.filter(e=>e.target===p.encoder.node_id&&e.input===0).length===1
      &&graph.links.some(e=>e.source===raw.source.node_id&&e.output===raw.output&&e.target===p.encoder.node_id&&e.input===0);
  };
  const sameTarget = (before,after) => before.document_id===after.document_id
    && before.workflow_ref.workflow_id===after.workflow_ref.workflow_id;
  const graphRefusal = (before,after,message,options) => sameTarget(before,after)&&!samePlacementGraph(before,after,{...options,contentOnly:true})
    ? conflict(message):Error(message);
  const beforeGestureRefusal = (before,after,message,options) => {
    const refusal=graphRefusal(before,after,message,options);
    // Two complete observations of the same ready workflow, before dispatch.
    if(refusal.code==='NODE_GRAPH_CONFLICT'&&before.interaction_ready&&after.interaction_ready
      &&!samePlacementGraph(before,after,{contentOnly:true}))
      state.manualEditObserved=true;
    return refusal;
  };
  const lateNativeCaption = (checkpoint,graph) => {
    const prior=state.receipts.at(-1),edge=prior?.parameters?.edge;
    if(prior?.kind!=='connect'||!prior.verified||edge?.target!==state.targetId||!prior.before||!graph.interaction_ready)return false;
    if(edge.kind==='variables'){
      const normalized=normalizeVariablesToTableLinkGraph(prior.before,graph,edge);
      return normalized!==graph&&sameDomainGraph(checkpoint,normalized);
    }
    if(request.target.kind!=='new'||request.target.type!=='transform.join_data'||edge.kind||edge.input!==1
      ||!prior.before.links.some(link=>link.target===edge.target&&link.input===0))return false;
    const previous=node(checkpoint,edge.target),current=graph.nodes.find(n=>n.ref.node_id===edge.target);
    return previous.label===joinDesignTitle&&current?.label==='Левое'
      &&sameDomainGraph(checkpoint,{...graph,nodes:graph.nodes.map(n=>n===current?{...n,label:previous.label}:n)});
  };
  // The replacement whose removed link a proved-refused connect is restoring (2.4).
  let restoring=null;
  const change = async (kind, parameters, verify = () => true) => {
    let original = await observe();
    const checkpoint=state.last_graph??state.baseline;
    if(checkpoint&&!sameDomainGraph(checkpoint,original)&&!lateNativeCaption(checkpoint,original))
      throw beforeGestureRefusal(checkpoint,original,'Graph changed since the last verified target checkpoint');
    for(let refresh=0;refresh<3;refresh++){
      budget();
      const before=refresh===0?original:await observe();
      const refreshOptions={allowOutputBoundaryRelayout:false};
      if(!sameDomainGraph(original,before,refreshOptions)&&!lateNativeCaption(original,before))
        throw beforeGestureRefusal(original,before,'Graph target changed before local refresh',refreshOptions);
      if(addOnly&&kind==='remove_link'&&![...before.links,...before.variable_links??[],...before.rest_connection_links??[]]
        .some(edge=>same(edge,parameters.edge)))throw Error('Owned add-only link identity changed before deletion');
      if(['remove_link','connect'].includes(kind)&&state.replacements?.some(r=>r.created.target===parameters.edge.target&&r.created.input===parameters.edge.input)){
        if(!sameDomainGraph(state.last_graph??state.baseline,before)
          ||!state.replacements.some(r=>same(kind==='remove_link'||restoring===r?r.removed:r.created,parameters.edge)))
          throw Error('Named input replacement authorization changed before graph effect');
      }
      if(kind==='remove_link'&&parameters.edge.output==='connection:0'
        &&(request.target.kind!=='new'||parameters.edge.target!==state.targetId
          ||!(state.auto_created_service_links??[]).some(e=>same(e,parameters.edge))))throw Error('Unowned REST service connection');
      if(operation.restQueryInput&&['remove_link','connect'].includes(kind)&&parameters.edge.target===request.target.ref.node_id
        &&(!restInputReplacement(before)||kind==='remove_link'&&!same(parameters.edge,operation.restQueryInput.edge)))
        throw Error('REST encoder input authorization changed before graph effect');
      const effect = { id: operation.id + ':graph:' + (state.receipts.length+(state.refusals?.length??0)), kind, parameters: structuredClone(parameters), before };
      await save('node_target_effect_prepared', { effect });
      budget();
      state.pending = effect;
      const priorEffect=state.effect_possible;
      state.effect_possible = true;
      let receipt;
      try { receipt = normalizeGraphRefusal(effect,await adapter.mutate(effect, operation.deadline, signal)); }
      catch (error) { await commit(); throw error; }
      if(releasedWithoutLink(effect,receipt)||unansweredPress(effect,receipt)||finishedGesture(effect,receipt)){
        state.pending.receipt=structuredClone(receipt);await commit();
        receipt=(await settleAttempt(effect,receipt,await observe(),adapter,()=>{budget();return observe();})).refused??receipt;
      }
      if (receipt?.status === 'NOT_APPLIED' && receipt.effect_possible === false && receipt.cleanup_complete === true) {
        // Confirm the same live graph before accepting a pre-dispatch refusal.
        // An unrelated change or lost observation keeps this effect pending.
        const after=await observe();
        const provedEdit=(receipt.error_code??receipt.error?.code)==='NODE_GRAPH_CONFLICT';
        const changed=!lateNativeCaption(before,after)&&(!sameDomainGraph(before,after)||provedEdit
          ||['connect_graph_changed','connect_binding_graph_changed'].includes(receipt.reason));
        const refusal=provedEdit?conflict('Graph changed before the refused gesture')
          :graphRefusal(before,after,'Graph changed around the refused gesture');
        if(changed&&!after.interaction_ready)throw refusal;
        await save('node_target_refusal_observed',{refusal:{effect,receipt:structuredClone(receipt),after_graph:after}});
        (state.refusals??=[]).push({id:effect.id,kind,receipt:structuredClone(receipt)});
        state.pending = null; state.last_graph=structuredClone(changed?before:after);state.effect_possible=priorEffect;
        await commit();
        if(changed)throw refusal;
        // New receipt ID, same graph identity and original deadline. No retry
        // is allowed unless this exact gesture was proved not dispatched.
        // A refused deletion or collapse is reported, never re-dispatched under a new receipt.
        // Unreachable ports repeat the same navigation result; do not retry.
        // A gesture that acted and changed nothing repeats only where a second one can do no harm.
        const repeats=receipt.native_status!=='AMBIGUOUS'||['connect','rename'].includes(kind)?2:kind==='move'||receipt.deletion_unconfirmed===true?1:0;
        if(refresh<repeats&&!['delete_node',...Object.keys(submodelPress)].includes(kind)&&receipt.reason!=='link_ports_unreachable'&&!receipt.placement_refusal?.suggested_position){original=after;continue;}
        throw Object.assign(new Error('Graph gesture refused before effect: '+plainPageError((typeof receipt.error==='string'?receipt.error:receipt.error?.message)??'unknown precondition')),
          releasedOffTarget(effect,receipt)?{graph_refusal:'link_target_covered'}:{},
          receipt.placement_refusal?.suggested_position?{suggested_position:structuredClone(receipt.placement_refusal.suggested_position)}:{});
      }
      state.pending.receipt = structuredClone(receipt);
      await commit();
      const after = await observe();
      const landed=await settleMoveMismatch({operation,state,effect,receipt,graph:after,adapter,record}),accepted=landed==='accepted';
      if(!accepted&&(landed||await settleGroupMismatch({operation,state,effect,receipt,graph:after,record})))throw Error(state.result.error);
      const proof=accepted?{}:verifyPreparedTargetEffect({...effect,receipt},after,adapter.positionMatches,request,state);
      if (receipt?.cleanup_complete !== true || !proof || !accepted&&!verify(before, after, effect,proof)) {
        if(kind==='connect'&&receipt?.error?.message==='Validated link target is no longer ready'){
          // Omit user captions and foreign tids; hashes still expose changes.
          const snapshot=g=>({complete:g.complete,document_id:g.document_id,workflow_id:g.workflow_ref.workflow_id,dom_epoch:g.dom_epoch,
            nodes:g.nodes.map(n=>({ref:n.ref,type:n.type,label_digest:digest(n.label),dom_epoch:n.dom_epoch,position:n.position,
              inputs:n.inputs,outputs:n.outputs,variable_inputs:n.variable_inputs,variable_outputs:n.variable_outputs,
              other_ports_digest:digest(n.other_ports??[]),boundary_role:n.boundary_role,locked:n.locked})),
            links:g.links,variable_links:g.variable_links??[],foreign_links_digest:digest(g.foreign_links??[])});
          try{await record({operation_id:effect.id,phase:'node_target_link_graph_refused',internal_provenance:'node_target_v1',before:snapshot(before),after:snapshot(after)});}
          catch{/* Keep the original reconciliation refusal if evidence is unavailable. */}
        }
        throw new Error(receipt?.create_mismatch?receipt.error:'Graph effect needs reconciliation');
      }
      state.receipts.push({ id: effect.id, kind, parameters: effect.parameters, verified: true, receipt: structuredClone(receipt),...(keepBefore(effect,request)?{before:effect.before}:{}) });
      state.pending = null; state.last_graph=structuredClone(after);
      await commit();
      return after;
    }
  };
  const unchangedExcept = (before, after, ids, edges = []) => {
    const retained = g => ({ nodes: g.nodes.filter(n => !ids.includes(n.ref.node_id)).map(domainNode), links: g.links.filter(e => !edges.includes(edgeKey(e))),variable_links:(g.variable_links??[]).filter(e=>!edges.includes(edgeKey(e))), foreign_links: foreignLinks(g, ids[0]) });
    return same(retained(before), retained(after));
  };
  if(beforeTarget){
    if(state.baseline||state.last_graph||state.pending||state.targetId||state.receipts.length)
      throw Error('Source preflight already started; release without replay');
    // Keep the original graph before preflight can open a wizard or deactivate a node.
    // An unfinished preflight can be released with browser proof but cannot be replayed.
    state.last_graph=structuredClone(await observe());
    await commit();budget();
    await beforeTarget();
  }
  try {
    let graph = await observe();
    const checkpoint=state.last_graph??state.baseline;
    if(state.graph_conflict_reconciled&&!state.pending&&!state.completed&&!sameDomainGraph(checkpoint,graph))
      throw beforeGestureRefusal(checkpoint,graph,'Graph changed again after the checked target checkpoint');
    if(state.move_mismatch||state.group_failure)return structuredClone(state.result);
    if (state.pending) {
      // Adapter reads the receipt; it is never allowed to reissue the gesture.
      const recovery = await reconcileTargetEffect(adapter,state.pending,graph,operation.deadline,signal);
      const settled=await settleAttempt(state.pending,recovery?.receipt,graph,adapter,()=>{budget();return observe();});
      graph=settled.graph;
      const finished=recovery?.completed===true&&recovery.cleanup_complete===true;
      const landed=finished&&await settleMoveMismatch({operation,state,effect:state.pending,receipt:recovery.receipt,graph,adapter,record}),accepted=landed==='accepted';
      if(finished&&!accepted&&(landed||await settleGroupMismatch({operation,state,effect:state.pending,receipt:recovery.receipt,graph,record})))return structuredClone(state.result);
      const refused=settled.refused??normalizeGraphRefusal(state.pending,recovery?.receipt);
      if(settledGraphRefusal(state.pending,recovery,refused,graph)){
        await save('node_target_refusal_observed',{refusal:{effect:state.pending,receipt:structuredClone(refused),after_graph:graph}});
        (state.refusals??=[]).push({id:state.pending.id,kind:state.pending.kind,receipt:structuredClone(refused)});
        state.pending=null;state.last_graph=structuredClone(graph);state.effect_possible=state.receipts.length>0;
        await commit();graph=await observe();
      }else{
      const proof=accepted?{}:verifyPreparedTargetEffect({...state.pending,receipt:recovery.receipt},graph,adapter.positionMatches,request,state);
      if (!recovery?.verified || recovery.cleanup_complete !== true || !proof) throw new Error('Pending graph effect is unresolved');
      state.receipts.push({ id: state.pending.id, kind: state.pending.kind, parameters: state.pending.parameters, verified: true, receipt: recovery,...(keepBefore(state.pending,request)?{before:state.pending.before}:{}) });
      if (state.pending.kind === 'create') rememberCreatedTarget(state,proof);
      state.pending = null;state.last_graph=structuredClone(graph); await commit(); graph = await observe();
      }
    }
    if (state.completed) {
      if (!same(state.final_graph, graph)) throw new Error('Completed node target has changed');
      await commit();
      return { ...structuredClone(state.result), replayed: true };
    }
    if(request.target.kind==='delete'){
      // All refusals precede the one native deletion gesture; it is never repeated.
      const ref=request.target.ref;
      if(!state.baseline){
        const owned=graph.nodes.filter(n=>n.ref.node_id===ref.node_id);
        if(owned.length!==1)throw Error('Node to delete is absent or its identity is ambiguous; nothing was deleted');
        const target=owned[0];
        // LAB-1904 e-r5/model.stdout:116: workspace_observe names a node by its data-tid
        // form, the caption with whitespace as '_'. It is the same caption of this node.
        if(request.target.label!==undefined&&target.label!==request.target.label&&target.label.replace(/\s/g,'_')!==request.target.label)
          throw Error('Node to delete has a different caption; nothing was deleted');
        if(target.locked)throw Error('Node to delete is locked or executing; nothing was deleted');
        if(target.boundary_role!==undefined||['control.supernode_output','bg-vendor-icon-nullvendor'].includes(target.type))
          throw Error('Service boundary node of a Supernode or Loop cannot be deleted; nothing was deleted');
        if(!graph.interaction_ready)throw Error('Graph is not ready for node deletion; nothing was deleted');
        state.baseline=structuredClone(graph);await commit();
      }
      const deleted=node(state.baseline,ref.node_id);
      if(!state.receipts.some(r=>r.kind==='delete_node'))graph=await change('delete_node',{ref},(before,after)=>
        !!verifyNodeTargetEffect({kind:'delete_node',parameters:{ref},before},after,adapter.positionMatches));
      const proof=verifyNodeTargetEffect({kind:'delete_node',parameters:{ref},before:state.baseline},graph,adapter.positionMatches);
      if(!proof)throw Error('Graph effect needs reconciliation');
      state.completed=true;state.final_graph=structuredClone(graph);
      state.result={status:'SUCCEEDED',phase:'target_deleted',node:null,
        deleted_node:{ref:deleted.ref,type:deleted.type,label:deleted.label},...proof,
        effects:state.receipts.map(({id,kind,verified})=>({id,kind,verified})),configured:false,executed:false,package_saved:false};
      await commit();return structuredClone(state.result);
    }
    if(request.target.kind==='group'){
      const {refs,label}=request.target;
      if(state.refusals?.some(r=>r.kind==='group_nodes'))throw Error('Loginom did not collapse the nodes. Nothing was changed.');
      if(!state.baseline){
        if(!graph.interaction_ready)throw Error('Graph is not ready for collapsing nodes. Nothing was changed.');
        if(graph.nodes.some(pointsAtNode))state.references=(await adapter.readNodeGroup(undefined,operation.deadline,signal)).references;
        planNodeGroup(graph,refs.map(ref=>ref.node_id),label,state.references);
        state.native_links=await adapter.observeNativeLinks(request,operation.deadline)??null;
        state.baseline=structuredClone(graph);await commit();
      }
      if(!state.receipts.some(r=>r.kind==='group_nodes'))graph=await change('group_nodes',{refs});
      const effect={kind:'group_nodes',parameters:{refs},before:state.baseline},proof=verifyNodeGroup(effect,graph);
      if(!proof)throw Error('Graph effect needs reconciliation');
      state.targetId=proof.node_id;
      const reading=await adapter.readNodeGroup(proof.node_id,operation.deadline,signal),problem=nodeGroupProblem(effect,proof,reading,state.native_links)??referenceProblem(graph,state.references,state.references&&reading.references);
      const fail=async error=>{await settleGroupFailure({operation,state,graph,record,node_id:proof.node_id,error});return structuredClone(state.result);};
      if(problem)return await fail('Loginom collapsed the nodes, but '+problem+'. The new submodel '+proof.node_id+' stays in the scenario; the press is not repeated');
      if(node(graph,proof.node_id).label!==label){
        try{graph=await change('rename',{ref:node(graph,proof.node_id).ref,label,after_collapse:true});}
        catch(error){
          if(state.pending||!String(error.message).startsWith('Graph gesture refused before effect'))throw error;
          return await fail('The nodes are collapsed into the submodel '+proof.node_id+', but it is still called «'+node(graph,proof.node_id).label+'»: '+error.message.split('\n')[0]
            +'. Name it by dock_node_apply with target.label «'+label+'»');
        }
      }
      const message=state.receipts.map(r=>(r.receipt?.receipt??r.receipt)?.message).filter(Boolean).join(' ')||undefined;
      state.completed=true;state.final_graph=structuredClone(graph);
      state.result={status:'SUCCEEDED',phase:'target_grouped',node:node(graph,proof.node_id),...describeNodeGroup(state.baseline,refs,proof),
        recalculation:nodeGroupRecalculation(graph,[proof.node_id,...blocks],reading),...(message?{message}:{}),
        effects:state.receipts.map(({id,kind,verified})=>({id,kind,verified})),configured:false,executed:false,package_saved:false};
      await commit();return structuredClone(state.result);
    }
    if(request.target.kind==='ungroup'){
      const {ref,label}=request.target;
      if(state.refusals?.some(r=>r.kind==='ungroup_node'))throw Error('Loginom did not expand the submodel. Nothing was changed.');
      if(!state.baseline){
        if(!graph.interaction_ready)throw Error('Graph is not ready for expanding a submodel. Nothing was changed.');
        const block=checkNodeUngroup(graph,ref.node_id,label);
        state.ungroup={label:block.label,...planNodeUngroup(graph,ref.node_id,await adapter.readNodeGroup(ref.node_id,operation.deadline,signal))};
        state.baseline=structuredClone(graph);await commit();
      }
      const plan=state.ungroup;
      if(!state.receipts.some(r=>r.kind==='ungroup_node'))graph=await change('ungroup_node',{ref,nodes:plan.nodes});
      if(!compareNodeUngroup({parameters:{ref,nodes:plan.nodes},before:state.baseline},graph)?.intact)throw Error('Graph effect needs reconciliation');
      const reading=await adapter.readNodeGroup(undefined,operation.deadline,signal);
      if(!reading.drawn)throw Error('The links after the expansion could not be read');
      const problem=nodeUngroupProblem(plan,graph,reading.drawn)??referenceProblem(graph,plan.references,reading.references),message=state.receipts.map(r=>(r.receipt?.receipt??r.receipt)?.message).filter(Boolean).join(' ')||undefined;
      if(problem){
        await settleGroupFailure({operation,state,graph,record,node_id:null,error:'Loginom expanded the submodel «'+plan.label+'», but '+problem+(message?'. Loginom said: '+message:'')+'. The press is not repeated'});
        return structuredClone(state.result);
      }
      state.completed=true;state.final_graph=structuredClone(graph);
      state.result={status:'SUCCEEDED',phase:'target_ungrouped',node:null,label:plan.label,nodes:describeNodeUngroup(graph,plan),
        recalculation:nodeGroupRecalculation(graph,[...plan.nodes,...blocks],reading),...(message?{message}:{}),
        effects:state.receipts.map(({id,kind,verified})=>({id,kind,verified})),configured:false,executed:false,package_saved:false};
      await commit();return structuredClone(state.result);
    }
    if (!state.baseline) {
     for(let refresh=0;;refresh++){
      budget();
      if(refresh)graph=await observe();
      // Validate all source ports, target type/license and input topology BEFORE
      // creating anything. Schema/mapping validation belongs to the type handler.
      for (const input of request.inputs) {
        const source = node(graph, input.source.node_id);
        if (!source.outputs.includes(input.output)) throw new Error('Source tabular output does not exist');
        const targetKind=NODE_TYPES[request.target.type].input_kinds?.[input.input]??'data';
        const sourceKind=source.output_kinds?.[input.output]??'data';
        if(!['data','tree'].includes(sourceKind)||sourceKind!==targetKind)throw Error('Incompatible source and target port kinds');
        if(request.target.kind==='existing'&&(node(graph,request.target.ref.node_id).input_kinds?.[input.input]??'data')!==targetKind)
          throw Error('Observed target port kind differs from its contract');
      }
      for(const input of request.variable_inputs??[]){
        const source=node(graph,input.source.node_id),outputs=source.variable_outputs?.filter(p=>p.kind==='variables'&&p.port===input.output);
        if(outputs?.length!==1)throw Error('Source variable output does not exist');
        if(request.target.kind==='new')continue;
        const target=node(graph,request.target.ref.node_id),ports=target.variable_inputs?.filter(p=>p.kind===input.kind&&p.port===input.input);
        const third=target.type==='variables.column_union'&&input.kind==='variables'&&input.input===2&&target.variable_inputs?.length===2;
        if(ports?.length!==1&&input.kind!=='control'&&!third)throw Error('Target variable input does not exist');
        const occupied=(graph.variable_links??[]).filter(e=>e.target===target.ref.node_id&&e.kind===input.kind&&e.input===input.input);
        if(occupied.length>1||occupied.some(e=>e.source!==source.ref.node_id||e.output!==input.output))throw Error('Requested variable input is occupied by an unowned link');
      }
      await adapter.preflight(request, graph, operation.deadline, signal);
      if (request.target.kind === 'existing') {
        const existing = node(graph, request.target.ref.node_id);
        if (existing.type !== request.target.type) throw new Error('Existing node has a different component type');
        if(operation.restQueryInput&&(!restInputReplacement(graph)||!graph.links.some(e=>edgeKey(e)===edgeKey(operation.restQueryInput.edge))))
          throw Error('REST encoder input authorization differs from the existing graph');
        for(const input of request.inputs){
          const incoming=graph.links.filter(e=>e.target===existing.ref.node_id&&e.input===input.input);
          if(incoming.length>1)throw Error('Requested input has ambiguous incoming links');
          const occupied=incoming[0];
          if(occupied&&(occupied.source!==input.source.node_id||occupied.output!==input.output)
            &&input.replace_existing!==true
            &&!(restInputReplacement(graph)&&edgeKey(occupied)===edgeKey(operation.restQueryInput.edge)))throw new Error('Requested input is occupied by an unowned link'
            // LAB-1904: a replaced REST still feeds this consumer until it is deleted.
            +(node(graph,occupied.source).type==='integration.rest_request'&&request.inputs.some(i=>i.source.node_id!==occupied.source&&node(graph,i.source.node_id).type==='integration.rest_request')
              ?'. Input '+input.input+' is still fed by REST '+occupied.source+'. When the new REST replaces it, first dock_node_delete REST '+occupied.source+' and its generated URL encoder, then repeat this request with a NEW operation_id; nothing was changed.':'')
            +(existing.type==='exports.text'?'. dock_node_apply does not replace existing connections. Keep this Export and its link: correct the existing upstream chain, or complete final formatting before the Export is first connected. Then reconfigure the same Export with inputs:[] and a NEW operation_id. Do not create a second Export for the same destination. If the result needs a new upstream node and the task names a different destination, add a new Export from that node to that destination and leave this one; otherwise report the connection limitation.':''));
        }
        // beta-stabilize 1a: a named removal must be the single observed link on its input.
        state.removals=(request.remove_inputs??[]).map(r=>{
          const incoming=graph.links.filter(e=>e.target===existing.ref.node_id&&e.input===r.input),named=r.source.node_id+' output '+r.output;
          if(!incoming.length)throw Error('LINK_REMOVAL_REFUSED: input '+r.input+' of the target has no table link from '+named+'; nothing was changed');
          if(incoming.length>1)throw Error('LINK_REMOVAL_REFUSED: input '+r.input+' of the target has '+incoming.length+' incoming links, so the link to remove is ambiguous; nothing was changed');
          if(incoming[0].source!==r.source.node_id||incoming[0].output!==r.output)throw Error('LINK_REMOVAL_REFUSED: input '+r.input
            +' of the target is fed by '+incoming[0].source+' output '+incoming[0].output+', not by '+named+'; nothing was changed');
          return structuredClone(incoming[0]);
        });
        state.targetId = existing.ref.node_id;
      }
let capacity=request.target.kind==='new'?NODE_TYPES[request.target.type].tabular_inputs+(NODE_TYPES[request.target.type].tree_inputs??0):node(graph,state.targetId).inputs.length;
      for(const input of request.inputs.map(i=>i.input).filter(i=>i>=capacity).sort((a,b)=>a-b)){
        if(request.target.type==='control.supernode'){
          const captions=new Map(graph.nodes.map(n=>[n.ref.node_id,n.label]));
          throw Error('Target tabular input does not exist: input '+input+'. The inputs of this submodel: '+(node(graph,state.targetId).inputs.map(i=>{
            const link=graph.links.find(e=>e.target===state.targetId&&e.input===i);
            return i+(link?' (from «'+String(captions.get(link.source)).slice(0,100)+'», output '+link.output+')':' (not connected)');
          }).join(', ')||'none')+'. Repeat with one of these numbers and a NEW operation_id');
        }
        if(!NODE_TYPES[request.target.type].additional_tabular_inputs||input!==capacity)throw new Error('Additional tabular inputs must be contiguous');
        capacity++;
      }
      // The program owns the layout: a place named in the request is kept only when it is free and right of its
      // sources, otherwise the new node goes where its links lead (D74).
      if(request.target.kind==='new' && (!request.target.position||typeof adapter.choosePosition==='function')){
        if(typeof adapter.choosePosition!=='function')throw Error('target.position: automatic placement is unavailable in this driver');
        try{state.newPosition=await adapter.choosePosition(request,graph,operation.deadline,signal,undefined,operation.layoutSource);}
        catch(error){
          // Placement only observed the graph: re-admit the sources and palette
          // on a fresh complete graph before preparing any effect or gesture.
          if(error.code!=='NODE_PLACEMENT_GRAPH_CHANGED'||refresh>=2||state.pending||state.targetId
            ||state.effect_possible||state.receipts.length)throw error;
          continue;
        }
        validateNodeTargetRequest({...request,target:{...request.target,position:state.newPosition}});
        if(!state.newPosition)throw Error('target.position: no verified free position available');
      }
      state.replacements=request.target.kind!=='existing'?[]:request.inputs.filter(i=>i.replace_existing===true).flatMap(i=>{
        const removed=graph.links.find(e=>e.target===state.targetId&&e.input===i.input);
        const created={source:i.source.node_id,output:i.output,target:state.targetId,input:i.input};
        return removed&&edgeKey(removed)!==edgeKey(created)?[{removed:structuredClone(removed),created}]:[];
      });
      state.baseline = structuredClone(graph); await commit();
      break;
     }
    }
    if (!state.targetId) {
      const create=()=>change('create', {...request.target,position:state.newPosition??request.target.position,...(addOnly?{add_only:true}:{})}, (_before, _after, _effect, proof) => {
        rememberCreatedTarget(state,proof);
        return true;
      });
      try{graph=await create();}
      catch(error){
        // The canvas cannot show the chosen place even at minimum zoom; nothing was created. Take the free place
        // that the refusal measured instead of handing the choice to the model.
        if(!state.newPosition||!error.suggested_position||state.pending||state.targetId)throw error;
        state.newPosition=error.suggested_position;
        graph=await create();
      }
    }
    if(state.add_only_unowned_links)throw Error('The new node has links that were not proved by its create receipt. Release this operation to preserve them.');
    // An automatic service choice is not the caller's requested connection.
    // Remove only this creation's proven edge through the existing native
    // deletion procedure; the REST handler subsequently binds its own choice.
    for(const edge of state.auto_created_service_links??[]){
      if(!(graph.rest_connection_links??[]).some(e=>same(e,edge)))continue;
      graph=await change('remove_link',{edge},(before,after)=>!!verifyNodeTargetEffect({kind:'remove_link',parameters:{edge},before},after,adapter.positionMatches));
    }
    let target = node(graph, state.targetId);
    if (request.target.label !== undefined && target.label !== request.target.label) {
      graph = await change('rename', { ref: target.ref, label: request.target.label }, (before, after) => {
        const current = node(after, state.targetId), original = node(before, state.targetId);
        return current.label === request.target.label && same(domainNode({ ...current, label: original.label }), domainNode(original))
          && unchangedExcept(before, after, [state.targetId]);
      });
    }
    target = node(graph, state.targetId);
    const moveTarget=position=>change('move', { ref: target.ref, position }, (before, after, effect) => {
      const current = node(after, state.targetId), original = node(before, state.targetId);
      return adapter.positionMatches(current, position, effect) && same(domainNode({ ...current, position: original.position }), domainNode(original))
        && unchangedExcept(before, after, [state.targetId]);
    });
    const wanted=state.newPosition??request.target.position;
    const moved=state.receipts.findLast(r=>r.kind==='move'&&same(r.parameters.ref,target.ref)&&same(r.parameters.position,wanted));
    if (wanted && !same(state.place?.requested,wanted) && !adapter.positionMatches(target, wanted,moved?{...moved,receipt:moved.receipt.receipt??moved.receipt}:undefined)){
      try{graph = await moveTarget(wanted);}
      catch(error){
        // Nothing was moved, and the node made by this step stands complete on the unchanged scheme: go on where it stands.
        if(request.target.kind!=='new'||state.pending||state.move_mismatch||!String(error.message).startsWith('Graph gesture refused before effect'))throw error;
        const still=await observe(),current=node(still,state.targetId),under=nodeUnder(still,current);
        if(!sameDomainGraph(state.last_graph,still))throw error;
        if(under)throw Error(error.message+'; the new node stands at '+JSON.stringify(current.position)+', where it covers «'+under.label+'»');
        state.place={requested:structuredClone(wanted),observed:structuredClone(current.position)};await commit();graph=still;
      }
    }
    const desired = request.inputs.map(i => ({ source: i.source.node_id, output: i.output, target: state.targetId, input: i.input }));
    // Deleting a pre-existing link first is irreversible here: refuse while it
    // remains if its new pair cannot share the canvas even at minimum zoom.
    const replaced=graph.links.filter(e=>(state.replacements??[]).some(r=>same(r.removed,e))
      ||restInputReplacement(graph)&&edgeKey(e)===edgeKey(operation.restQueryInput.edge));
    for(const edge of desired.filter(d=>replaced.some(e=>e.target===d.target&&e.input===d.input)&&!graph.links.some(e=>edgeKey(e)===edgeKey(d)))){
      if(typeof adapter.probeLink!=='function')break;
      // A redraw can stale the observed binding; only geometry is a refusal.
      let probe;
      for(let attempt=0;attempt<3&&probe?.reachable!==true&&probe?.reason!=='link_ports_unreachable';attempt++){
        budget();
        const before=attempt?await adapter.observe(request,operation.deadline,signal):graph;
        probe=await adapter.probeLink({id:operation.id+':probe:'+edgeKey(edge)+':'+attempt,kind:'connect',parameters:{edge},before},operation.deadline,signal);
      }
      if(probe.reachable!==true)throw Error((probe.reason==='link_ports_unreachable'?probe.error:'Graph changed before link probe')+'; the existing link was kept');
    }
    for (const edge of graph.links.filter(e => (e.target === state.targetId || addOnly && e.source===state.targetId)
      && !desired.some(d => edgeKey(d) === edgeKey(e)))) {
      const owned = (state.auto_created_links ?? []).some(a => addOnly?same(a,edge):edgeKey(a)===edgeKey(edge))
        ||(state.replacements??[]).some(r=>same(r.removed,edge))
        ||(state.removals??[]).some(r=>same(r,edge))
        ||restInputReplacement(graph)&&edgeKey(edge)===edgeKey(operation.restQueryInput.edge);
      // Other existing links not mentioned by the caller are preserved.
      // Conflicting links require permission for this exact named input.
      if (!owned) {
        if (desired.some(d => d.input === edge.input)) throw new Error('Requested input is occupied by an unowned link');
        continue;
      }
      graph = await change('remove_link', { edge }, (before, after) => !after.links.some(e => edgeKey(e) === edgeKey(edge))
        && unchangedExcept(before, after, [], [edgeKey(edge)]));
    }
    // Another node drawn over this input takes the released link (D74). Every attempt is proved to leave the graph
    // unchanged; then move this target to a free place once and draw the link there.
    let clearedInput=false;
    const connectClear=async edge=>{
      try{return await change('connect',{edge});}
      catch(error){
        if(clearedInput||error.graph_refusal!=='link_target_covered'||typeof adapter.choosePosition!=='function')throw error;
        clearedInput=true;
        const position=await adapter.choosePosition({...request,target:{...request.target,kind:'existing',ref:node(graph,state.targetId).ref}},graph,operation.deadline,signal);
        if(!position)throw error;
        target=node(graph,state.targetId);graph=await moveTarget(position);
        return change('connect',{edge});
      }
    };
    for (const edge of desired) {
      if (graph.links.some(e => edgeKey(e) === edgeKey(edge))) continue;
      target = node(graph, state.targetId);
      if (!target.inputs.includes(edge.input)) {
        if (!NODE_TYPES[target.type].additional_tabular_inputs || edge.input !== Math.max(-1, ...target.inputs) + 1) throw new Error('Additional input must be the next observed tabular input');
        graph = await change('add_input', { ref: target.ref, input: edge.input }, (before, after) => {
          const current = node(after, state.targetId), original = node(before, state.targetId);
          return same(current.inputs, [...original.inputs, edge.input]) && same(domainNode({ ...current, inputs: original.inputs }), domainNode(original))
            && unchangedExcept(before, after, [state.targetId]);
        });
      }
      try { graph = await connectClear(edge); }
      catch (error) {
        // 2.4: the old link was removed first. Only a connect proved refused before any effect lets
        // this request reconnect that same link; an uncertain connect stays pending and never repeats.
        const replacement=(state.replacements??[]).find(r=>same(r.created,edge));
        if(!replacement||!String(error.message).startsWith('Graph gesture refused before effect')
          ||(await observe()).links.some(e=>same(e,replacement.removed)))throw error;
        restoring=replacement;
        try { graph = await change('connect', { edge: replacement.removed }); }
        catch (restoreError) {
          throw new Error(error.message+'; the replaced link was removed and could not be restored: '+String(restoreError.message).slice(0,300));
        }
        finally { restoring=null; }
        throw new Error(error.message+'; the replaced link was restored');
      }
    }
    const variableDesired=(request.variable_inputs??[]).map(i=>({source:i.source.node_id,output:i.output,target:state.targetId,input:i.input,kind:i.kind}));
    if(request.target.type==='variables.column_union'){
      if(variableDesired.some(e=>e.kind==='variables'&&e.input===2)&&node(graph,state.targetId).variable_inputs?.length===2){
        graph=await change('add_variable_input',{ref:node(graph,state.targetId).ref,input:2},(before,after)=>
          !!verifyNodeTargetEffect({kind:'add_variable_input',parameters:{ref:node(before,state.targetId).ref,input:2},before},after,adapter.positionMatches));
      }
      if(operation.parameters?.parameters?.column_union?.disconnect_input===2){
        if(request.target.kind!=='existing'||variableDesired.length)throw Error('Third input disconnection requires an existing union and no new links');
        const edges=(graph.variable_links??[]).filter(e=>e.target===state.targetId&&e.kind==='variables'&&e.input===2);
        if(edges.length!==1)throw Error('Exactly one observed third input link required');
        const edge=edges[0];graph=await change('remove_link',{edge},(before,after)=>
          !!verifyNodeTargetEffect({kind:'remove_link',parameters:{edge},before},after,adapter.positionMatches));
      }
    }
    if(addOnly||variableDesired.length)for(const edge of state.auto_created_variable_links??[]){
      if(variableDesired.some(d=>edgeKey(d)===edgeKey(edge))||!(graph.variable_links??[]).some(e=>addOnly?same(e,edge):edgeKey(e)===edgeKey(edge)))continue;
      graph=await change('remove_link',{edge},(before,after)=>!!verifyNodeTargetEffect({kind:'remove_link',parameters:{edge},before},after,adapter.positionMatches));
    }
    if(variableDesired.some(e=>e.kind==='control')&&!node(graph,state.targetId).variable_inputs?.some(p=>p.kind==='control'&&p.port===0)){
      graph=await change('reveal_control',{ref:node(graph,state.targetId).ref},(before,after)=>!!verifyNodeTargetEffect({kind:'reveal_control',parameters:{ref:node(before,state.targetId).ref},before},after,adapter.positionMatches));
    }
    for(const edge of variableDesired){
      const ports=node(graph,state.targetId).variable_inputs?.filter(p=>p.kind===edge.kind&&p.port===edge.input);
      if(ports?.length!==1)throw Error('Target variable input does not exist after creation or reveal');
      const occupied=(graph.variable_links??[]).filter(e=>e.target===edge.target&&e.kind===edge.kind&&e.input===edge.input&&edgeKey(e)!==edgeKey(edge));
      for(const old of occupied){
        if(!(state.auto_created_variable_links??[]).some(e=>edgeKey(e)===edgeKey(old)))throw Error('Requested variable input is occupied by an unowned link');
        graph=await change('remove_link',{edge:old},(before,after)=>!!verifyNodeTargetEffect({kind:'remove_link',parameters:{edge:old},before},after,adapter.positionMatches));
      }
    }

    for(const edge of variableDesired){
      if((graph.variable_links??[]).some(e=>edgeKey(e)===edgeKey(edge)))continue;
      graph=await change('connect',{edge},(before,after)=>(after.variable_links??[]).some(e=>edgeKey(e)===edgeKey(edge))
        &&unchangedExcept(before,normalizeVariablesToTableLinkGraph(before,after,edge),[],[edgeKey(edge)]));
    }
    // Native links derive these default captions. Preserve an explicitly
    // requested label after the owned transitions, without relinking.
    if(request.target.kind==='new'&&['transform.join_data','variables.to_table','variables.column_union'].includes(request.target.type)
      &&state.receipts.at(-1)?.kind==='connect'){
      const current=await observe();
      if(!sameDomainGraph(graph,current)&&!lateNativeCaption(graph,current))throw Error('Graph effect needs reconciliation');
      graph=current;
    }
    const finalTarget=node(graph,state.targetId);
    const joinCaption=request.target.type==='transform.join_data'&&request.target.label===joinDesignTitle&&finalTarget.label==='Левое';
    if(request.target.kind==='new'&&(joinCaption||['variables.to_table','variables.column_union'].includes(request.target.type))
      &&request.target.label!==undefined&&finalTarget.label!==request.target.label){
      graph=await change('rename',{ref:finalTarget.ref,label:request.target.label});
    }
    if(addOnly){
      const quiet=await observe();
      const addedNode=new Set([state.targetId]);
      const linksUnchanged=state.graph_conflict_reconciled
        ?same(connectionsTouching(quiet,addedNode),connectionsTouching(state.baseline,addedNode))
        :[...connectionKeys,'foreign_links'].every(key=>same(quiet[key]??[],state.baseline[key]??[]));
      if(!quiet.interaction_ready||!sameDomainGraph(graph,quiet)||!linksUnchanged)
        throw Error('Complete quiet graph without new connections required');
      graph=quiet;
    }
    // The replaced encoder feeds nothing now. One made in this session goes away; an older one, which the user could have
    // edited, and one whose deletion was refused before any gesture stay and are named in the reply.
    if(operation.restQueryInput?.retired&&operation.restQueryInput.delete_retired&&!graph.links.some(e=>e.source===operation.restQueryInput.retired.node_id)&&retiredRestEncoder(graph,operation.restQueryInput,operation.parameters.inputs[0])){
      const ref=operation.restQueryInput.retired;
      try{graph=await change('delete_node',{ref},(before,after)=>!!verifyNodeTargetEffect({kind:'delete_node',parameters:{ref},before},after,adapter.positionMatches));operation.restQueryInput.deleted=true;}
      catch(error){if(state.pending||!String(error.message).startsWith('Graph gesture refused before effect'))throw error;}
    }
    if((state.removals??[]).some(r=>graph.links.some(e=>edgeKey(e)===edgeKey(r))))throw Error('Graph effect needs reconciliation: a removed link is still present');
    state.completed=true;state.final_graph=structuredClone(graph);
    state.result = { status: 'SUCCEEDED', phase: 'target_ready', node: node(graph, state.targetId),
      created: request.target.kind === 'new', links: desired,...(variableDesired.length?{variable_links:graph.variable_links.filter(e=>variableDesired.some(d=>edgeKey(d)===edgeKey(e)))}:{}), auto_created_links: state.auto_created_links ?? [],
      ...((state.replacements??[]).length?{replaced_links:structuredClone(state.replacements)}:{}),
      ...((state.removals??[]).length?{removed_links:structuredClone(state.removals)}:{}),
      ...(state.place?{warnings:[placeWarning(state.place)]}:{}),
      effects: state.receipts.map(({ id, kind, verified }) => ({ id, kind, verified })), ...(addOnly?{unconnected_verified:true}:{}), configured: false, executed: false, package_saved: false };
    await commit(); return structuredClone(state.result);
  } catch (error) {
    if(state.move_mismatch||state.group_failure)return structuredClone(state.result);
    return { status: state.effect_possible ? 'AMBIGUOUS' : 'NOT_APPLIED', phase: 'target_incomplete',
      error: String(error?.message ?? error), ...(error?.code==='NODE_GRAPH_CONFLICT'?{error_code:error.code}:{}),
      node_id: state.targetId, partial_effect: state.effect_possible,
      cleanup_complete: !state.pending,
      pending: state.pending?.id ?? null, effects: state.receipts.map(({ id, kind, verified }) => ({ id, kind, verified })),
      configured: false, executed: false, package_saved: false };
  }
}

// The verified creation and its input dependencies must survive reconciliation.
// Edits to connections between independent nodes do not change that proof.
function canKeepCreatedTarget(request,state,checkpoint,graph) {
  if(request.target.kind!=='new'||!state.targetId||state.completed||state.add_only_unowned_links
    ||!state.receipts.some(effect=>effect.kind==='create'&&effect.verified===true)
    ||graph.complete!==true||graph.interaction_ready!==true||graph.nodes.some(node=>node.locked!==false))return false;
  const bound=new Set([state.targetId,...[...request.inputs,...request.variable_inputs??[]].map(input=>input.source.node_id)]);
  for(const edge of [...(state.auto_created_links??[]),...(state.auto_created_variable_links??[]),
    ...(state.auto_created_service_links??[]),...state.receipts.map(effect=>effect.parameters?.edge).filter(Boolean)]){
    bound.add(edge.source);
    bound.add(edge.target);
  }
  const inputs=new Map();
  for(const key of connectionKeys)for(const {source,target} of checkpoint[key]??[]){
    if(!inputs.has(target))inputs.set(target,[]);
    inputs.get(target).push(source);
  }
  // Set iteration visits newly discovered sources, including across data and
  // variable links. Cycles terminate because a GUID is visited only once.
  for(const id of bound)for(const source of inputs.get(id)??[])bound.add(source);
  const captions=new Map(checkpoint.nodes.map(node=>[node.ref.node_id,node.label]));
  const nodes=graph.nodes.map(node=>bound.has(node.ref.node_id)||!captions.has(node.ref.node_id)
    ?node:{...node,label:captions.get(node.ref.node_id)});
  return sameDomainGraph({...checkpoint,...connectionsTouching(checkpoint,bound)},
    {...graph,...connectionsTouching(graph,bound),nodes});
}

export function sameObservedNodeGraph(observed,graph) {
  // Add-only additionally tracks native link GUIDs in its private receipts.
  const publicGraph={...graph};
  for(const key of connectionKeys)if(graph[key])publicGraph[key]=graph[key].map(({native_link_guid,...link})=>link);
  return sameDomainGraph(observed,publicGraph);
}

// Read-only reconciliation: inspect must never continue the remaining gestures.
export async function inspectNodeTarget({request,operation,adapter,record,deadline,signal,graphConflict=false,checkedGraph}) {
  const state=structuredClone(operation.targetPhase);
  if(!state)throw new Error('Node target has no checkpoint');
  signal?.throwIfAborted();
  // No target gesture was prepared. Release must verify the interrupted preflight.
  if(state.last_graph&&!state.baseline)return {status:'AMBIGUOUS',phase:'target_incomplete',cleanup_complete:false,pending:null};
  let graph=await adapter.observe(request,deadline,signal);
  signal?.throwIfAborted();
  if(checkedGraph&&!sameObservedNodeGraph(checkedGraph,graph))throw Error('Graph changed since step state observation');
  if(state.pending){
    const effect=state.pending;
    const recovery=await reconcileTargetEffect(adapter,effect,graph,deadline,signal);
    const settled=await settleAttempt(effect,recovery.receipt,graph,adapter,()=>{signal?.throwIfAborted();return adapter.observe(request,deadline,signal);});
    graph=settled.graph;
    const finished=recovery.completed===true&&recovery.cleanup_complete===true;
    const landed=finished&&await settleMoveMismatch({operation,state,effect,receipt:recovery.receipt,graph,adapter,record}),accepted=landed==='accepted';
    if(finished&&!accepted&&(landed||await settleGroupMismatch({operation,state,effect,receipt:recovery.receipt,graph,record}))){
      operation.targetPhase=state;return structuredClone(state.result);
    }
    const refused=settled.refused??normalizeGraphRefusal(effect,recovery.receipt);
    if(settledGraphRefusal(effect,recovery,refused,graph)){
      (state.refusals??=[]).push({id:effect.id,kind:effect.kind,receipt:structuredClone(refused)});
      state.pending=null;state.last_graph=structuredClone(graph);state.effect_possible=state.receipts.length>0;
    }else{
    const proof=accepted?{}:verifyPreparedTargetEffect({...effect,receipt:recovery.receipt},graph,adapter.positionMatches,request,state);
    if(!recovery.verified || recovery.cleanup_complete!==true || !proof)return {status:'AMBIGUOUS',phase:'target_incomplete',cleanup_complete:recovery.cleanup_complete===true,pending:effect.id};
    if(effect.kind==='create')rememberCreatedTarget(state,proof);
    state.receipts.push({id:effect.id,kind:effect.kind,parameters:effect.parameters,verified:true,receipt:recovery,...(keepBefore(effect,request)?{before:effect.before}:{})});
    state.pending=null;state.last_graph=structuredClone(graph);
    }
  }else{
    const checkpoint=state.completed?state.final_graph:(state.last_graph??state.baseline);
    // Loginom redraws the nodes around a new or an expanded submodel; that is not an edit.
    const matches=checkpoint&&(state.graph_conflict_reconciled||['group','ungroup'].includes(request.target.kind)?sameDomainGraph(checkpoint,graph):same(checkpoint,graph));
    if(!matches){
      if(!graphConflict||!checkpoint||!canKeepCreatedTarget(request,state,checkpoint,graph))
        throw Error('Partial node target graph changed');
      const confirmed=await adapter.observe(request,deadline,signal);
      signal?.throwIfAborted();
      if(!sameDomainGraph(graph,confirmed))throw Error('Graph changed during target reconciliation');
      state.last_graph=structuredClone(confirmed);
    }
    if(graphConflict&&!state.completed)state.graph_conflict_reconciled=true;
  }
  if(state.completed && !same(state.final_graph,graph))throw new Error('Completed node target changed');
  const event={operation_id:operation.id,phase:'node_target_checkpoint',internal_provenance:'node_target_v1',target_state:structuredClone(state)};
  const ack=await record(event);if(!same(ack?.target_state,journalCopy(event,ack).target_state))throw new Error('Node target journal acknowledgement differs');
  operation.targetPhase=state;
  if(state.move_mismatch||state.group_failure)return structuredClone(state.result);
  return state.completed?{...structuredClone(state.result),cleanup_complete:true}:{status:'AMBIGUOUS',phase:'target_partial',cleanup_complete:true,pending:null,node_id:state.targetId,
    resume_available:!state.add_only_unowned_links};
}

// The steps by which a check looks at a source: select a port or node, open and close its preview or wizard, move the view.
// Database, REST and variable steps are not among them: what they change is not on the scheme.
const LOOKING_STEPS=new Set(['ui.act','node.viewport.reveal.internal','node.input_port.open.internal','node.output_port.open.internal',
  'node.javascript.preview.capture.internal','node.javascript.preview.select.internal','node.javascript.preview.open.internal','javascript.selection.body']);
export const refusedBeforeAct=receipt=>receipt?.status==='NOT_APPLIED'&&receipt.effect_possible===false&&receipt.cleanup_complete===true;
// A check stops at its first step that is not confirmed. So when the last one is confirmed or was refused before the act, all
// of them are known, and the scheme from before the check decides whether anything changed.
export const sourceCheckKnown=(operation,receipt)=>!!operation.sourceCheck&&operation.nodeApply?.target_preflight_effect_possible!==true
  &&[receipt?.action_key,...operation.sourceCheck.steps].every(key=>LOOKING_STEPS.has(key))
  &&(refusedBeforeAct(receipt)||receipt?.status==='SUCCEEDED'&&receipt.cleanup_complete===true);

// A pre-target release observes only. In particular, it cannot finish creation,
// repair links, cancel a foreign draft or infer a target from its label.
export async function releaseNodeTarget({operation,adapter,record,readReceipt,settleChild,deadline,signal,now=Date.now,checkedPreCreateGraph,deletedSource}) {
  const state=operation.nodeApply,request=state.request;
  const phase=state.pending?.phase??(state.target_reconciled?'target':null);
  if(state.node||state.result||!['source','workflow','target'].includes(phase)||operation.transportUncertain)
    throw Error('Pre-target release boundary is unavailable');
  const checkpointedExistingPreflight=phase==='target'&&request.target.kind==='existing'
    &&operation.targetPhase?.last_graph&&!operation.targetPhase.baseline;
  const preflightBlocker=(message,waitForReceipt=false)=>{
    const error=Error(message);
    if(!checkpointedExistingPreflight)return error;
    return Object.assign(error,{userOnly:true,userAction:
      (waitForReceipt?'Once the original browser call has finished, inspect the same operation and retry abandon_operation with a new recovery_operation_id. If the receipt still cannot be confirmed, ask':'Ask')
      +' the user to verify the scenario in Loginom. Once all browser work has stopped, they can preserve the current package with Save As to a separate file and open the copy in a new Dock session.'});
  };
  const check=()=>{signal?.throwIfAborted();if(now()>=deadline)throw Error('Pre-target release deadline elapsed');};
  check();
  let childCleanup,checkKnown=false;
  const receiptRequired='Pre-target release requires confirmed browser completion and cleanup';
  if(checkpointedExistingPreflight&&!operation.lastReceipt&&(operation.nodeEffectPossible||state.target_preflight_effect_possible))
    throw preflightBlocker(receiptRequired,true);
  if(operation.lastReceipt){
    let response;
    try{response=await readReceipt(operation.lastReceipt);}
    catch(error){
      check();
      if(!checkpointedExistingPreflight)throw error;
      throw preflightBlocker(receiptRequired,true);
    }
    check();
    if(response?.state==='completed'&&response.receipt
      &&phase==='target'&&!operation.targetPhase&&operation.preTargetGraph&&settleChild){
      const proof=await settleChild(response.receipt,{deadline,signal});
      if(proof?.verified===true&&proof.cleanup_complete===true)childCleanup=proof;
    }
    if(response?.state!=='completed'||response.receipt?.cleanup_complete!==true&&!childCleanup)
      throw preflightBlocker(receiptRequired,true);
    checkKnown=operation.nodeEffectPossible===true&&sourceCheckKnown(operation,response.receipt);
  }
  // Reading the source of a binding only opens and closes it: its last gesture has confirmed the cleanup above, and the
  // graph from before it is compared below.
  if(!operation.targetPhase&&operation.nodeEffectPossible===true&&operation.cleanupConfirmed!==true&&!childCleanup&&!checkKnown
    &&!(operation.lastReceipt&&operation.sourceReadGraph))
    throw Error('Pre-target child effects have no settled checkpoint');
  check();
  const ctx={deadline,signal};
  const value={document_id:request.document_id,workflow_ref:request.workflow_ref};
  if(phase==='workflow')await verifyPendingWorkflowReceipt({operation,adapter,deadline,signal,now});
  const active=await adapter.verifyWorkflow(value,ctx);
  check();
  if(active?.verified!==true||active.status!=='SUCCEEDED'||active.cleanup_complete!==true||active.effect_possible!==false
    ||active.document_id!==request.document_id||!same(active.workflow_ref,request.workflow_ref))
    throw Error('Original prepared workflow is not quiet and active');
  if(operation.targetPhase?.pending)
    await inspectNodeTarget({request,operation,adapter,record,deadline});
  check();
  const target=operation.targetPhase;
  if(target?.pending){
    const receipt=target.pending.receipt;
    if(receipt?.create_mismatch)throw Error(receipt.error+'; inspect the unexpected node in the original workflow before continuing');
    throw Error('Original target effect remains unresolved');
  }
  const first=await adapter.observe(value,deadline,signal);
  check();
  const quiet=g=>g?.complete===true&&g.interaction_ready===true&&g.document_id===request.document_id&&same(g.workflow_ref,request.workflow_ref)
    &&g.nodes.every(n=>n.locked===false&&n.ref.document_id===request.document_id&&n.ref.workflow_id===request.workflow_ref.workflow_id)
    &&new Set(g.nodes.map(n=>n.ref.node_id)).size===g.nodes.length;
  if(!quiet(first))throw Error('Complete quiet original graph required for pre-target release');
  let baseline=target?.final_graph??target?.last_graph??target?.baseline??operation.preTargetGraph??operation.sourceReadGraph??(checkKnown?operation.sourceCheck.graph:undefined);
  // The person deleted the source that this step was running, before the step had drawn anything: the rest of the scheme is compared.
  if(deletedSource&&baseline&&!target){
    const kept=links=>links?.filter(e=>e.source!==deletedSource&&e.target!==deletedSource);
    baseline={...baseline,nodes:baseline.nodes.filter(n=>n.ref.node_id!==deletedSource),links:kept(baseline.links),...(baseline.variable_links&&{variable_links:kept(baseline.variable_links)})};
  }
  if(checkedPreCreateGraph?!sameObservedNodeGraph(checkedPreCreateGraph,first):baseline&&!sameDomainGraph(baseline,first))
    throw preflightBlocker('Pre-target graph differs from its settled checkpoint');
  if(!baseline&&(target?.effect_possible||target?.receipts?.length||target?.targetId))
    throw Error('Target effects have no settled graph checkpoint');
  const id=target?.targetId??(request.target.kind==='existing'?request.target.ref.node_id:null);
  const matches=id?first.nodes.filter(n=>n.ref.node_id===id):[];
  if(id&&(matches.length!==1||matches[0].type!==request.target.type))throw Error('Original target node is absent or changed');
  // No target phase/effect means this procedure never created its new target.
  // Any known partial target is retained, never removed or recreated.
  if(!id&&(target?.effect_possible||target?.receipts?.length))throw Error('Created target identity is not proved');
  const second=await adapter.observe(value,deadline,signal);
  check();
  if(!quiet(second)||!same(first,second))throw preflightBlocker('Graph changed during pre-target release');
  // The data input of a REST request may run through an encoder node, so its requested link says nothing here.
  const requested=[...request.target.type==='integration.rest_request'?[]:request.inputs??[],...request.variable_inputs??[]];
  const linked=i=>(i.kind?second.variable_links??[]:second.links).some(e=>edgeKey(e)===edgeKey({source:i.source.node_id,output:i.output,target:id,input:i.input,kind:i.kind}));
  const absent=matches.length&&target?requested.filter(i=>!linked(i))
    .map(i=>'The scheme has no link from output '+i.output+' of «'+(second.nodes.find(n=>n.ref.node_id===i.source.node_id)?.label??'')+'» ('+i.source.node_id+') to '+(i.kind?i.kind+' ':'')+'input '+i.input+' of this node.'):[];
  const drawn=matches.length?(target?.auto_created_links??[]).filter(l=>second.links.some(e=>edgeKey(e)===edgeKey(l))
      &&!(request.inputs??[]).some(i=>edgeKey(l)===edgeKey({source:i.source.node_id,output:i.output,target:id,input:i.input})))
    .map(l=>'Loginom itself linked output '+l.output+' of «'+(second.nodes.find(n=>n.ref.node_id===l.source)?.label??'')+'» ('+l.source+') to input '+l.input+' of this node when it was made, and that link is still there. '
      +'To give this input its source, name that source in inputs with replace_existing:true; to only take the link off, use remove_inputs.'):[];
  return {verified:true,cleanup_complete:true,node:matches[0]?.ref??null,graph:second,...(childCleanup?{child_cleanup:childCleanup}:{}),
    target_state:id?'found':'not_created',warnings:[...operation.preTargetWarnings??[],...target?.place?[placeWarning(target.place)]:[],...absent,...drawn],cleanup:{wizard_closed:false,read_view_restored:false,views_returned:false}};
}

// Activation uses its own browser ledger, not operation.lastReceipt. A visible
// active tab is not proof that its original native click finished.
export async function verifyPendingWorkflowReceipt({operation,adapter,deadline,signal,now=Date.now}) {
  const state=operation.nodeApply,pending=state?.pending;
  const check=()=>{signal?.throwIfAborted();if(now()>=deadline)throw Error('Workflow receipt deadline elapsed');};
  check();
  if(pending?.phase!=='workflow'||pending.receipt_id!==operation.id+':workflow'||typeof adapter?.readWorkflowReceipt!=='function')
    throw Error('Original workflow activation receipt is unavailable');
  const value={document_id:state.request.document_id,workflow_ref:state.request.workflow_ref};
  const response=await adapter.readWorkflowReceipt(value,{deadline,signal,receipt_id:pending.receipt_id});
  check();
  const receipt=response?.output?.receipt;
  if(response?.output?.state!=='completed'||receipt?.status!=='SUCCEEDED'||receipt.verified!==true
    ||receipt.cleanup_complete!==true||receipt.document_id!==value.document_id||!same(receipt.workflow_ref,value.workflow_ref))
    throw Error('Original workflow activation has no confirmed completion and cleanup');
}
