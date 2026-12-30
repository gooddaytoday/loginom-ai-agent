// Loginom's own «Развернуть подмодель»: the nodes inside come back to the scenario with their identifiers and settings, and
// the two halves of every link at a port of the submodel become one link again. What the button does is recorded in
// docs/testing/loginom-ai-agent/group-button-observation.md.

import {pointsAtNode} from './node-group.mjs';

const caption=node=>'«'+String(node?.label).slice(0,100)+'»';
const service=/^IBGModel(Input|Output|Variables)Component/;
const key=e=>JSON.stringify([e.source,e.output,e.target,e.input]);

/**
 * The nodes that will come back and every link of the scenario after it, by the GUIDs of their ports. `reading` is the inside of
 * the submodel and the links drawn now. Throws, before any gesture, when the expansion would lose something.
 */
export function planNodeUngroup(graph,id,reading) {
 const refuse=message=>{throw Error(message+' Nothing was changed.');};
 const pointers=graph.nodes.filter(pointsAtNode);
 if(pointers.length&&!reading.references)refuse(pointers.map(caption).join(', ')+' refers to another node, and which one could not be read, so the reference might be lost.');
 if(!reading.drawn)refuse('A link of the scenario could not be read, so losing it could not be noticed.');
 const own=reading.nodes.filter(node=>!service.test(node.vendor)),nodes=own.map(node=>node.guid),inside=new Set(nodes);
 const role=kind=>reading.nodes.find(node=>node.vendor.startsWith('IBGModel'+kind+'Component'))?.guid;
 if(!nodes.length)refuse('The submodel has no nodes inside, so there is nothing to bring back; expanding would delete it.');
 const links=reading.links.map(([source,output,target,input])=>({source,output,target,input})),into=role('Input'),out=role('Output');
 const name=id=>caption(graph.nodes.find(node=>node.ref.node_id===id)),touching=reading.drawn.filter(e=>e.source===id||e.target===id);
 if(links.some(e=>e.source===role('Variables')))refuse('A node inside is linked to the variables of the scenario inside the submodel, and Loginom would lose that link.');
 // An execution order or a connection at the border has no port that both sides share.
 const border=touching.find(e=>!reading.ports.some(port=>port.guid===(e.source===id?e.output:e.input)));
 if(border)refuse('The link '+name(border.source)+' → '+name(border.target)+' is an execution order or a connection of the submodel itself, and Loginom might lose it.');
 // Each port of the submodel is the port of its input or output node inside: the two halves of a link meet there.
 for(const through of links.filter(e=>e.source===into&&e.target===out)){
  const from=touching.find(e=>e.input===through.output),to=touching.find(e=>e.output===through.input);
  if(from&&to)refuse('The link '+name(from.source)+' → '+name(to.target)+' goes straight through the submodel, past its nodes, and Loginom would lose it.');
 }
 const joined=[
  ...touching.filter(e=>e.target===id).flatMap(e=>links.filter(l=>l.source===into&&l.output===e.input&&l.target!==out).map(l=>({source:e.source,output:e.output,target:l.target,input:l.input}))),
  ...links.filter(l=>l.target===out&&l.source!==into).flatMap(l=>touching.filter(e=>e.source===id&&e.output===l.input).map(e=>({source:l.source,output:l.output,target:e.target,input:e.input}))),
 ];
 return {nodes,references:reading.references,links:[...reading.drawn.filter(e=>e.source!==id&&e.target!==id),...links.filter(e=>inside.has(e.source)&&inside.has(e.target)),...joined]};
}

/** What the scenario itself already forbids, before anything is read from Loginom. */
export function checkNodeUngroup(graph,id,label) {
 const refuse=message=>{throw Error(message+' Nothing was changed.');};
 if(graph.nodes.some(node=>node.boundary_role!==undefined))
  refuse('The open scenario is the inside of a submodel. Leave it first with dock_prepare (graph_navigation direction:"leave") and expand the outer submodel; one inside it stays a submodel and can be expanded next.');
 const block=graph.nodes.find(node=>node.ref.node_id===id);
 if(!block)refuse('This submodel is not in the open scenario: '+id+'. Observe the graph again.');
 if(block.type!=='control.supernode')refuse(caption(block)+' is not a submodel, so it cannot be expanded.');
 // workspace_observe names a node by its data-tid form, the caption with whitespace as '_'.
 if(block.label!==label&&block.label.replace(/\s/g,'_')!==label)refuse('This submodel is called '+caption(block)+', not «'+label+'». Take the reference of the right one.');
 if(block.locked)refuse(caption(block)+' is locked or executing. Wait until it is idle.');
 return block;
}

/** The scenario after the press: the submodel gone, its nodes in place, the rest untouched; null while that is not drawn. */
export function compareNodeUngroup(effect,after) {
 const before=effect.before,{ref,nodes}=effect.parameters,back=new Set(nodes);
 if(!after.complete||after.dom_epoch!==before.dom_epoch||after.document_id!==before.document_id||JSON.stringify(after.workflow_ref)!==JSON.stringify(before.workflow_ref))return null;
 if(after.nodes.some(node=>node.ref.node_id===ref.node_id)||nodes.some(id=>after.nodes.filter(node=>node.ref.node_id===id).length!==1))return null;
 // A node may finish running meanwhile, and a consumer without a name of its own is named anew by its new link.
 const consumers=new Set([...before.links,...before.variable_links??[]].filter(e=>e.source===ref.node_id).map(e=>e.target));
 const rest=(graph,skip)=>graph.nodes.filter(node=>!skip(node.ref.node_id)).map(({dom_epoch,locked,label,...node})=>JSON.stringify([node.ref.node_id,node.type,node.position,consumers.has(node.ref.node_id)?null:label])).sort();
 return {intact:JSON.stringify(rest(before,id=>id===ref.node_id))===JSON.stringify(rest(after,id=>back.has(id)))};
}

/** The links Loginom drew against the planned ones; null when they are the same. */
export function nodeUngroupProblem(plan,graph,links) {
 const wanted=new Set(plan.links.map(key)),drawn=new Set(links.map(key)),name=id=>caption(graph.nodes.find(node=>node.ref.node_id===id)??{label:id});
 const list=links=>links.map(e=>name(e.source)+' → '+name(e.target)).join(', ');
 // An execution order that the border of the submodel hid is drawn again, and that is right.
 const lost=plan.links.filter(e=>!drawn.has(key(e))),added=links.filter(e=>!wanted.has(key(e))&&!e.order);
 return [lost.length&&'lost the links '+list(lost),added.length&&'drew the links '+list(added)+' that were not there'].filter(Boolean).join(' and ')||null;
}

/** The nodes that came back, for the receipt. */
export const describeNodeUngroup=(graph,plan)=>plan.nodes.map(id=>{const {type,label}=graph.nodes.find(node=>node.ref.node_id===id);return {node_id:id,type,label};});
