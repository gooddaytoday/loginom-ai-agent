import { prepareNodeTarget } from '../../lib/node-target.mjs';

export const ref = id => ({ document_id: 'doc', workflow_id: 'wf', node_id: id });
export const workflow = { workflow_id: 'wf', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix: 'MF;TF-1', navigation_path: [{tid:'path',label:'Scenario'}] };
export const source = { ref: ref('source'), type: 'imports.text', label: 'Source', position: {x:8,y:8}, inputs: [], outputs: [0] };
export const request = () => ({ document_id:'doc', workflow_ref:workflow, target:{kind:'new',type:'transform.union_data',label:'Target',position:{x:160,y:160}}, inputs:[{source:ref('source'),output:0,input:0},{source:ref('source'),output:0,input:1},{source:ref('source'),output:0,input:2}] });

export function fixture() {
 let graph={complete:true,document_id:'doc',workflow_ref:workflow,nodes:[structuredClone(source)],links:[]};
 const calls=[],events=[],operation={id:'op',deadline:Date.now()+10000};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),
  reconcile:async()=>({verified:false}),mutate:async(effect)=>{
   calls.push(effect.kind);const p=effect.parameters;
   if(effect.kind==='create')graph.nodes.push({ref:ref('target'),type:p.type,label:'Union',position:p.position,inputs:[0,1],outputs:[0]});
   if(effect.kind==='rename')graph.nodes[1].label=p.label;
   if(effect.kind==='move')graph.nodes[1].position=p.position;
   if(effect.kind==='connect')graph.links.push(p.edge);
   if(effect.kind==='add_input')graph.nodes[1].inputs.push(p.input);
   if(effect.kind==='remove_link')graph.links=graph.links.filter(e=>JSON.stringify(e)!==JSON.stringify(p.edge));
   return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  }};
 return {adapter,operation,calls,events,get graph(){return graph;},run:(r=request())=>prepareNodeTarget({request:r,operation,adapter,record:async e=>{events.push(e);return e;}})};
}
