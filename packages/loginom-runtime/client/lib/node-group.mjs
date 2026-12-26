import {isOrderLink} from './foreign-links.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {exportType,isConnection,sideEffects,typeOfVendor} from './node-read-exports.mjs';

// Loginom's own «Свернуть узлы в подмодель» moves finished nodes into one submodel and draws its ports itself. Two kinds of
// selection damage the scenario without a warning, so every refusal here precedes the press; what the button does is recorded
// in docs/testing/loginom-ai-agent/group-button-observation.md.

// The reader of a submodel's wizard takes no more (supernode-context.mjs).
export const GROUP_PORTS=8;
const bodies=/^control\.|^bg-vendor-icon-(modelgeneric|loop|referencenode|execnode)$/;
/** «Узел-ссылка» and «Выполнение узла». They keep their node when it moves into a submodel or out of it. */
export const pointsAtNode=node=>/^bg-vendor-icon-(referencenode|execnode)$/.test(node.type);
const caption=node=>'«'+String(node.label).slice(0,100)+'»';
const captions=nodes=>nodes.slice(0,8).map(caption).join(', ')+(nodes.length>8?' and '+(nodes.length-8)+' more':'');
const portNames=/\|(Output_[^;|]+)\|.*\|(Input_[^;|]+)$/;

// Links the reader cannot type, a connection or an execution order, with the nodes it bound them to.
const foreignEdges=graph=>(graph.foreign_links??[]).map((tid,i)=>{
 const end=graph.foreign_link_ends?.[i],ports=portNames.exec(tid);
 return {tid,source:end?.source,target:end?.target,order:isOrderLink(tid),output:ports?.[1],input:ports?.[2]};
});
const dataEdges=graph=>[...graph.links.map(e=>({...e,kind:e.kind??'table'})),...graph.variable_links??[]];
const reach=(edges,start,from,to)=>{
 const seen=new Set(start),queue=[...start];
 while(queue.length){const id=queue.pop();for(const e of edges)if(e[from]===id&&!seen.has(e[to])){seen.add(e[to]);queue.push(e[to]);}}
 return seen;
};

/** What is wrong with the references after the press; they were read before it. */
export const referenceProblem=(graph,before,after)=>{
 const of=(list,id)=>sorted((list??[]).filter(e=>e.target===id).map(e=>e.source));
 const changed=graph.nodes.filter(node=>pointsAtNode(node)&&!same(of(before,node.ref.node_id),of(after,node.ref.node_id)));
 return changed.length?captions(changed)+' refers to another node now':null;
};

/**
 * The ports Loginom will draw for these nodes; throws, before any gesture, when the collapse would lose or hide something.
 * `references` are the nodes that others refer to, null when they could not be read.
 */
export function planNodeGroup(graph,ids,label,references=[]) {
 const refuse=message=>{throw Error(message+' Nothing was changed.');};
 const known=new Map(graph.nodes.map(node=>[node.ref.node_id,node])),inside=new Set(ids),name=id=>caption(known.get(id));
 if(graph.nodes.some(node=>node.boundary_role!==undefined))
  refuse('The open scenario is the inside of a submodel, and a submodel inside a submodel is not supported. Leave it first with dock_prepare (graph_navigation direction:"leave").');
 const missing=ids.filter(id=>!known.has(id));
 if(missing.length)refuse('These nodes are not in the open scenario: '+missing.join(', ')+'. Observe the graph again.');
 const nodes=ids.map(id=>known.get(id));
 const takeOut=(found,why)=>{if(found.length)refuse('Leave '+captions(found)+' out of the submodel: '+why);};
 const busy=nodes.filter(node=>node.locked);
 if(busy.length)refuse(captions(busy)+' is locked or executing. Wait until it is idle.');
 takeOut(nodes.filter(node=>node.type==='variables.user'),'Loginom gives the submodel a variables input by itself.');
 const pointers=graph.nodes.filter(node=>pointsAtNode(node)&&!inside.has(node.ref.node_id));
 if(pointers.length&&!references)refuse(captions(pointers)+' refers to another node, and which one could not be read. Leave the nodes as they are.');
 takeOut(nodes.filter(node=>bodies.test(node.type)),'a submodel, a loop, a condition or a node that refers to another one cannot be put into a submodel here.');
 takeOut(nodes.filter(node=>exportType(node.type)),'an export, a program or an SQL script stays visible in the scenario.');
 if(graph.nodes.some(node=>!inside.has(node.ref.node_id)&&node.label===label))
  refuse('Another node of this scenario is already called «'+label+'». Name the submodel by its own result.');

 const foreign=foreignEdges(graph),unnamed=foreign.filter(e=>!known.has(e.source)||!known.has(e.target));
 if(unnamed.length)refuse('The scenario has a link whose nodes could not be read ('+unnamed[0].tid.slice(-120)+'), so losing it could not be noticed.');
 const crosses=e=>inside.has(e.source)!==inside.has(e.target);
 for(const e of foreign.filter(crosses)){
  const pair=name(e.source)+' → '+name(e.target),out=inside.has(e.source)?e.target:e.source;
  refuse(e.order?'The execution order '+pair+' would cross the border of the submodel, where Loginom hides it. Take both nodes or neither.'
   :'Loginom would lose the connection '+pair+' at the border of the submodel. Add '+name(out)+' to the nodes, or leave both out.');
 }

 // The node behind a reference that is not drawn here may be inside any submodel or loop of this scenario.
 const holders=graph.nodes.filter(node=>/^control\.supernode$|-loop$|^control\.loop$/.test(node.type)).map(node=>node.ref.node_id);
 const referring=(references??[]).filter(e=>pointers.some(node=>node.ref.node_id===e.target)).flatMap(e=>(known.has(e.source)?[e.source]:holders).map(source=>({source,target:e.target})));
 const edges=dataEdges(graph),between=(()=>{
  const all=[...edges,...foreign,...referring],down=reach(all,ids,'source','target'),up=reach(all,ids,'target','source');
  return graph.nodes.filter(({ref:{node_id:id}})=>!inside.has(id)&&down.has(id)&&up.has(id));
 })();
 const waiting=between.filter(pointsAtNode);
 if(waiting.length)refuse(captions(waiting)+' refers to the chosen nodes and feeds them, so the submodel would wait for itself. Take out the nodes on one side of it.');
 if(between.length)refuse(captions(between)+' stands between the chosen nodes, and Loginom would cut its links. Add it to the nodes, or take out the nodes on one side of it.');
 const consumed=new Set([...edges,...foreign.filter(e=>!e.order)].map(e=>e.source));
 takeOut(nodes.filter(node=>!consumed.has(node.ref.node_id)),'nothing takes its output, so it is a result, and inside a submodel its output could not be opened.');
 for(const e of edges.filter(crosses)){
  const pair=name(e.source)+' → '+name(e.target);
  if(e.kind==='control'||e.kind==='variables'&&inside.has(e.source))refuse('The variables link '+pair+' cannot cross the border of a submodel here. Take both nodes or neither.');
  if(known.get(e.source).output_kinds?.[e.output]==='tree')refuse('The data tree link '+pair+' cannot cross the border of a submodel here. Take both nodes or neither.');
 }

 // One port for each output outside that feeds the nodes, and for each output inside that somebody outside takes.
 const ports=(edges)=>Object.values(Object.groupBy(edges,e=>JSON.stringify([e.source,e.output,e.kind])))
  .map(group=>({kind:group[0].kind,source:group[0].source,output:group[0].output,targets:group.map(({target,input})=>({target,input}))}));
 const inputs=ports(edges.filter(e=>crosses(e)&&inside.has(e.target))),outputs=ports(edges.filter(e=>crosses(e)&&inside.has(e.source)));
 if(inputs.length+outputs.length>GROUP_PORTS)refuse('The submodel would have '+inputs.length+' inputs and '+outputs.length+' outputs, and more than '+GROUP_PORTS
  +' ports in all are not supported. Choose nodes with fewer links to the rest of the scenario.');
 return {inputs,outputs,inner:[...edges,...foreign].filter(e=>inside.has(e.source)&&inside.has(e.target))};
}

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const sorted=list=>list.map(item=>JSON.stringify(canonical(item))).sort();

/**
 * The graph after the press against the graph before it: the chosen nodes gone, one submodel in their place, every link of
 * theirs to the rest redrawn to one port of it, the rest untouched. `lost` names the links that were not redrawn.
 */
export function compareNodeGroup(effect,after) {
 const before=effect.before,ids=effect.parameters.refs.map(ref=>ref.node_id),inside=new Set(ids);
 if(!after.complete||after.dom_epoch!==before.dom_epoch||after.document_id!==before.document_id||!same(after.workflow_ref,before.workflow_ref))return null;
 const added=after.nodes.filter(node=>!before.nodes.some(old=>old.ref.node_id===node.ref.node_id));
 if(added.length!==1||added[0].type!=='control.supernode'||after.nodes.some(node=>inside.has(node.ref.node_id)))return null;
 const block=added[0].ref.node_id,plan=planNodeGroup(before,ids),edges=dataEdges(after);
 const touches=id=>e=>e.source===id||e.target===id,consumers=new Set(plan.outputs.flatMap(p=>p.targets.map(end=>end.target)));
 // A node outside may finish running meanwhile, and a consumer without a name of its own is named anew by its new link.
 const rest=graph=>graph.nodes.filter(node=>!inside.has(node.ref.node_id)&&node.ref.node_id!==block)
  .map(({dom_epoch,locked,label,...node})=>({...node,...(consumers.has(node.ref.node_id)?{}:{label})}));
 const lost=[],used=[],port=(direction,wanted,find)=>{
  const found=wanted.targets.map(end=>edges.filter(e=>find(e,end)));
  wanted.targets.forEach((end,i)=>{if(found[i].length!==1)lost.push({source:wanted.source,target:end.target});});
  const own=[...new Set(found.flat().map(e=>direction==='input'?e.input:e.output))];
  if(own.length!==1)return null;
  used.push(...new Set(found.flat()));
  return {port:own[0],...wanted};
 };
 // All targets of one outer source share the one link to the submodel.
 const inputs=plan.inputs.map(p=>port('input',p,e=>e.target===block&&e.source===p.source&&e.output===p.output&&e.kind===p.kind));
 const outputs=plan.outputs.map(p=>port('output',p,(e,end)=>e.source===block&&e.target===end.target&&e.input===end.input&&e.kind===p.kind));
 const distinct=list=>new Set(list.map(p=>p&&p.kind+p.port)).size===list.length;
 const foreign=(graph,skip)=>sorted(foreignEdges(graph).filter(e=>!skip(e)).map(({source,target,output,input})=>({source,target,output,input})));
 const service=graph=>sorted((graph.rest_connection_links??[]).filter(e=>!inside.has(e.source)).map(({source,target})=>({source,target})));
 const plain=({native_link_guid,...e})=>e;
 const intact=same(rest(before),rest(after))&&distinct(inputs)&&distinct(outputs)&&edges.filter(touches(block)).every(e=>used.includes(e))
  &&same(sorted(dataEdges(before).filter(e=>!inside.has(e.source)&&!inside.has(e.target)).map(plain)),sorted(edges.filter(e=>!touches(block)(e)).map(plain)))
  &&same(foreign(before,e=>inside.has(e.source)),foreign(after,touches(block)))&&same(service(before),service(after));
 return {node_id:block,inputs,outputs,inner:plan.inner,lost,intact:intact&&!lost.length};
}
export function verifyNodeGroup(effect,after) {
 const proof=compareNodeGroup(effect,after);
 return proof?.intact?proof:null;
}

/**
 * What Loginom keeps inside the new submodel against what was drawn before; null when everything is in its place. `native`
 * holds the ports of the links before the press: with them the exact ports are compared, not only the nodes.
 */
export function nodeGroupProblem(effect,proof,reading,native) {
 const ids=effect.parameters.refs.map(ref=>ref.node_id),service=/^IBGModel(Input|Output|Variables)Component/;
 const own=reading.nodes.filter(node=>!service.test(node.vendor)),guid=kind=>reading.nodes.find(node=>node.vendor.startsWith('IBGModel'+kind+'Component'))?.guid;
 if(!same([...ids].sort(),own.map(node=>node.guid).sort()))return 'the nodes inside the submodel are not the chosen ones';
 const pairs=list=>sorted(list.map(({source,target})=>[source,target]));
 const links=reading.links.map(([source,output,target,input])=>({source,output,target,input})),inside=new Set(ids);
 const within=e=>inside.has(e.source)&&inside.has(e.target),ends=(list,node,port)=>sorted(list.map(e=>[e[node],e[port]]));
 // An execution order is drawn between ports that the diagram does not number, so it is compared by its nodes above.
 if(native&&!native.filter(within).every(e=>links.some(l=>same(l,e))))return 'a link inside the submodel leads to another port';
 if(!same(pairs(proof.inner),pairs(links.filter(e=>inside.has(e.source)&&inside.has(e.target)))))return 'a link between the nodes inside the submodel is missing or new';
 for(const [ports,direction,boundary] of [[proof.inputs,'input',guid('Input')],[proof.outputs,'output',guid('Output')]])for(const p of ports){
  const outer=reading.ports.filter(port=>port.direction===direction&&port.kind===p.kind)[p.port];
  const found=links.filter(e=>direction==='input'?e.source===boundary&&e.output===outer?.guid:e.target===boundary&&e.input===outer?.guid);
  const wanted=direction==='input'?p.targets.map(end=>end.target):[p.source];
  if(!outer||!same(sorted(wanted),sorted(found.map(e=>direction==='input'?e.target:e.source))))
   return direction+' '+p.port+' of the submodel does not lead to '+(direction==='input'?'the nodes it fed':'the node it came from');
  if(!native)continue;
  const before=direction==='input'?Object.values(Object.groupBy(native.filter(e=>e.source===p.source&&inside.has(e.target)),e=>e.output)).map(group=>ends(group,'target','input'))
   :native.filter(e=>e.source===p.source&&!inside.has(e.target)).map(e=>ends([e],'source','output'));
  const now=direction==='input'?ends(found,'target','input'):ends(found,'source','output');
  if(!before.some(list=>same(list,now)))return direction+' '+p.port+' of the submodel leads to another port';
 }
 return null;
}

const lines=(graph,proof)=>{
 const node=id=>{const n=graph.nodes.find(n=>n.ref.node_id===id);return {node_id:id,label:n?.label};};
 return [...proof.inputs.map(p=>({direction:'input',port:p.port,kind:p.kind,from:{...node(p.source),output:p.output},to:p.targets.map(end=>({...node(end.target),input:end.input}))})),
  ...proof.outputs.map(p=>({direction:'output',port:p.port,kind:p.kind,from:{...node(p.source),output:p.output},to:p.targets.map(end=>({...node(end.target),input:end.input}))}))];
};
/** The receipt of a collapse: what is inside and where each port leads. */
export const describeNodeGroup=(before,refs,proof)=>({
 // «Не соответствуют условию» of a filter is nearly always free and says nothing new.
 closed_outputs:refs.flatMap(ref=>{const n=before.nodes.find(n=>n.ref.node_id===ref.node_id);return n.type==='transform.filter_data'?[]
  :n.outputs.filter(output=>!before.links.some(e=>e.source===ref.node_id&&e.output===output)).map(output=>({node_id:ref.node_id,label:n.label,output}));}),
 nodes:refs.map(ref=>{const n=before.nodes.find(n=>n.ref.node_id===ref.node_id);return {node_id:ref.node_id,type:n.type,label:n.label};}),
 ports:lines(before,proof)});

/**
 * Loginom drops the results of the collapsed nodes and of everything below. Calculating them again also runs whatever stands
 * before them and has no result now, and nobody is asked about a query or a program. So the results to calculate are named
 * only when nothing of that reaches outside the scenario. An export, or a node this runtime cannot run, is represented by the
 * node before it. `blocks` are all submodels collapsed in this scenario so far.
 */
export function nodeGroupRecalculation(graph,blocks,reading) {
 const known=new Map(graph.nodes.map(node=>[node.ref.node_id,node])),data=dataEdges(graph),edges=[...data,...foreignEdges(graph)];
 const done=new Set(reading.computed),visible=id=>!!NODE_TYPES[known.get(id).type]&&!exportType(known.get(id).type);
 const finals=[...reach(data,blocks.filter(id=>known.has(id)),'source','target')].filter(id=>!done.has(id)&&visible(id)&&data.every(e=>e.source!==id||!visible(e.target)));
 const outward=[...reach(edges,finals,'target','source')].filter(id=>{
  const {type}=known.get(id);
  if(done.has(id)||isConnection(type))return false;
  if(type!=='control.supernode')return sideEffects(type);
  const inside=reading.bodies[id];
  return !inside||inside.map(typeOfVendor).some(type=>!isConnection(type)&&!/^bg-vendor-icon-model(input|output|variables)$/.test(type)&&sideEffects(type));
 }).map(id=>known.get(id));
 return outward.length?{allowed:false,because:outward.map(node=>({node_id:node.ref.node_id,label:node.label,type:node.type}))}
  :{allowed:true,results:finals.map(id=>({node_id:id,type:known.get(id).type,label:known.get(id).label}))};
}

/**
 * Runs in the Loginom window: the nodes, links and ports of one submodel read from the live scenario without entering it, what
 * the other submodels hold, which nodes have a result, every drawn link by the GUIDs of its ports, an execution order (its
 * ports have subtype 9) included, and the nodes that others refer to; `drawn` is null when a link has no identity. Without
 * node_id the inside is empty. Reads only.
 */
export async function readNodeGroup(page,task) {
 return page.evaluate(async({request,node_id,origin,build,budget})=>{
  const bg=globalThis.bg,form=bg?.app?.Application?.FInstance?.FMainForm,tab=form?.Items?.Workspace?.getActiveTab(),diagram=tab?.Controller?.FController?.FDiagram;
  const connection=form?.FMapTree?.FServerConnection,session=connection?.Session,deadline=Date.now()+budget;
  const ask=(object,method,...args)=>{
   if(Date.now()>=deadline||location.origin!==origin||bg.app.Version!==build||globalThis.__loginomDockPreparationV1?.id!==request.document_id
    ||form.Items.Workspace.getActiveTab()!==tab||form.FReconnecting===true||connection.Connected!==true||connection.Session!==session)throw Error('Submodel read lost its owner');
   return object[method](...args);
  };
  const all=async collection=>{
   const count=await ask(collection,'get_Count');
   if(!Number.isSafeInteger(count)||count<0||count>400)throw Error('Submodel inventory outside bound');
   return Promise.all(Array.from({length:count},(_,index)=>ask(collection,'getItem',index)));
  };
  const both=async(flow,...methods)=>(await Promise.all(methods.map(async method=>all(await ask(flow,method))))).flat();
  const flowOf=async node=>{
   const component=await ask(node.data,'get_Component'),engine=component&&await ask(component,'get_Engine');
   const generic=engine&&await ask(engine,'QueryInterface',bg.IBGModelGenericComponentEngine);
   if(!generic)throw Error('Submodel body unavailable');
   return ask(await ask(generic,'get_Model'),'get_WorkFlow');
  };
  const vendorOf=async node=>{
   const vendor=await ask(node,'get_Vendor'),info=vendor&&await ask(vendor,'QueryInterface',bg.IBGClassVendorInfo);
   return info?await ask(info,'get_Name'):'';
  };
  const drawn=diagram.FNodes.FCollection,own=drawn.filter(node=>node.FGuid===node_id);
  if(own.length!==(node_id?1:0))throw Error('Submodel identity unavailable');
  const flow=node_id&&await flowOf(own[0]),nodes=node_id?await both(flow,'get_Nodes','get_ServiceNodes'):[];
  const end=async(link,method)=>{const port=await ask(link,method);
   return Promise.all([(async()=>ask(await ask(await ask(port,'get_Parent'),'get_ParentNode'),'get_Guid'))(),ask(port,'get_Guid')]);};
  const [inside,links,others]=await Promise.all([
   Promise.all(nodes.map(async node=>{const [guid,vendor]=await Promise.all([ask(node,'get_Guid'),vendorOf(node)]);return {guid,vendor};})),
   (node_id?both(flow,'get_Links','get_ServiceLinks'):Promise.resolve([])).then(list=>Promise.all(list.map(async link=>(await Promise.all([end(link,'get_SourcePort'),end(link,'get_TargetPort')])).flat()))),
   Promise.all(drawn.filter(node=>node!==own[0]&&node.FIconCls==='bg-vendor-icon-modelgeneric')
    .map(async node=>[node.FGuid,await Promise.all((await both(await flowOf(node),'get_Nodes','get_ServiceNodes')).map(vendorOf))])),
  ]);
  const kinds={1:'table',3:'variables'},scenario=tab.Controller.FController.FWorkFlow;
  // A reference is a service link of the scenario, drawn (ports of subtypes 7 and 8) only while its node is on the diagram.
  const references=scenario?(await Promise.all((await both(scenario,'get_ServiceLinks')).map(async link=>{
   const port=await ask(link,'get_TargetPort'),[name,[source],[target]]=await Promise.all([ask(port,'get_Name'),end(link,'get_SourcePort'),end(link,'get_TargetPort')]);
   return name==='SynchronizationInputPort'?[]:[{source,target}];
  }))).flat():null;
  const drawnLinks=diagram.FLinks.FCollection.filter(({FSourcePort:from})=>from?.FSubType!==7&&from?.FSubType!==8).map(({FSourcePort:from,FTargetPort:to})=>({source:from?.parent?.FGuid,output:from?.FGuid,target:to?.parent?.FGuid,input:to?.FGuid,...(from?.FSubType===9?{order:true}:{})}));
  const known=drawnLinks.length<=400&&drawnLinks.every(e=>[e.source,e.output,e.target,e.input].every(guid=>typeof guid==='string'&&guid));
  return {nodes:inside,links,references,drawn:known?drawnLinks:null,bodies:{...Object.fromEntries(others),...(node_id?{[node_id]:inside.map(node=>node.vendor)}:{})},computed:drawn.filter(node=>node.FStatus===1).map(node=>node.FGuid),
   ports:(own[0]?.FPorts??[]).flatMap(group=>group.FCollection??[]).filter(port=>port.parent===own[0]&&port.FGuid&&kinds[port.FSubType])
    .map(port=>({direction:port.FType===0?'input':'output',kind:kinds[port.FSubType],guid:port.FGuid}))};
 },task);
}
