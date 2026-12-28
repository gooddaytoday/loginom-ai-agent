// Loginom 7.4.2 keeps every column a node uses in the input port of that node, with its type. When the source field gets
// another type, the column loses its source and the node stops with «Порт … не настроен»; neither a rerun nor new settings
// bind it again, only the previous type makes the node run. A column without a role takes the new type by itself.
const TYPES={boolean:1,datetime:2,real:3,integer:4,string:5};
const typeName=code=>Object.keys(TYPES).find(name=>TYPES[name]===code)??'another type';

// The fields of an existing node that the request gives a type, by the names they have in its output.
const columns=list=>(Array.isArray(list)?list:[]).filter(c=>c.used!==false).map(c=>({names:[c.name,c.source_name].filter(Boolean),type:c.type,
 // A header is not a technical name: the node below carries it as the label of the column.
 ...(c.name===undefined?{label:c.source_name}:{})}));
const typed={
 'transform.calculator':p=>p.expressions?.filter(e=>e.target.kind==='existing'||e.replace===true).map(e=>({names:[e.target.name??e.name],type:e.type})),
 'transform.reform_columns':p=>p.changes?.map(c=>({names:[c.field.name],type:c.type})),
 // Without output_mode the saved one stays, and it may add a field beside this one.
 'transform.replace_columns':p=>p.output_mode==='add'?[]:p.rules?.map(r=>({names:[r.field.name],type:r.result_type??r.type,...(p.output_mode?{}:{uncertain:true})})),
 'imports.text':p=>columns(p.settings?.columns),
 'imports.excel':p=>columns(p.excel?.columns),
 'programming.javascript':p=>columns(p.columns),
 'programming.python':p=>columns(p.columns),
};

// Nodes that give their input columns further. The first ones keep name and type; the others may rename, replace or
// convert a column, so what stands behind them is only possible. Any other node gives fields of its own.
const passes=['transform.sorting','transform.filter_data','transform.calculator'];
const mayPass=['transform.reform_columns','transform.replace_columns','transform.join_data','transform.union_data','transform.col_union_data',
 'transform.enrich_data','transform.date_time','transform.sliding_window','preprocessing.data_recovery','preprocessing.sampling',
 'preprocessing.data_partition','research.duplicates'];
// The nodes inside a submodel or a loop, or outside of the open submodel, are not on this scheme.
const elsewhere=node=>['control.supernode','control.loop'].includes(node?.type)||node?.boundary_role!==undefined;

/** Refuses, before any action, a request that gives another type to a field a node below uses. */
export async function refuseRetypedFields({operation,execute,now=Date.now},ctx){
 const request=operation.parameters;
 const fields=(typed[request.target.type]?.(request.parameters)??[]).filter(f=>TYPES[f.type]).map(f=>({...f,type:TYPES[f.type]}));
 if(!fields.length)return;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 const node=id=>graph.nodes.find(n=>n.ref.node_id===id),start=request.target.ref.node_id,edges=[];
 for(const sources=[start],seen=new Set(sources);sources.length;){
  const source=sources.shift();
  for(const target of new Set(graph.links.filter(e=>e.source===source).map(e=>e.target))){
   edges.push({source,target,calculator:node(target)?.type==='transform.calculator',elsewhere:elsewhere(node(target))});
   if(!seen.has(target)&&[...passes,...mayPass].includes(node(target)?.type)){seen.add(target);sources.push(target);}
  }
 }
 if(!edges.length)return;
 const budgetMs=Math.max(1,Math.min(15000,ctx.deadline-now()));
 // The read itself changes nothing. Without its facts the step goes on with a warning: a wrong refusal would lock the work.
 const inputs=await execute(`async page=>page.evaluate(${readInputColumns.toString()},${JSON.stringify({edges:edges.slice(0,40),fields,budgetMs})})`,
  {timeout:budgetMs+5000}).catch(()=>null);
 ctx.signal?.throwIfAborted();
 const users=fields.map((field,index)=>({field,found:findUsers(index,field)})).filter(u=>u.found.size);
 const certain=users.map(u=>({...u,found:new Map([...u.found].filter(([,hit])=>hit.certain))})).filter(u=>u.found.size);
 if(certain.length)refuse(request.target.type,certain);
 if(users.length)operation.nodeApply.below_warnings=['The new type of '+list(users.map(u=>shown(u)+' ('+typeName(u.field.type)+')'))
  +' may take this column from nodes below: '+labels(users)+'. Whether they use it was not established. If one of them stops with «Порт … не настроен», '
  +'set the previous type here first, before any change of that node.'];

 function findUsers(index,field){
  const found=new Map(),seen=new Set();
  // made: the fields that the calculators on the way make or take into a formula. One that has not run yet gives only these,
  // and that says nothing about the others.
  const walk=(source,certain,made=[])=>{
   for(const [i,edge] of edges.entries()){
    if(edge.source!==source||seen.has(i+':'+certain))continue;seen.add(i+':'+certain);
    const input=Array.isArray(inputs)?inputs[i]:null;
    const waiting=input?.given?.every(name=>made.includes(name));
    // A column of the new type fits already; one whose source has another type now was lost before this request.
    const lost=input?.columns.filter(c=>c.field===index&&c.type!==field.type&&(c.role>2||edge.elsewhere)
     &&(!c.present||c.present===c.type))??[];
    if(!input||lost.length){
     const sure=certain&&!field.uncertain&&lost.some(c=>c.role>2&&(c.present!==null||waiting));
     if(!found.get(edge.target)?.certain)found.set(edge.target,{certain:sure,label:node(edge.target)?.label,column:lost[0]});
    }else walk(edge.target,certain&&passes.includes(node(edge.target)?.type)
     &&(!edge.calculator||input.expressions?.every(name=>!field.names.some(n=>n.toLowerCase()===name.toLowerCase()))===true),
     [...made,...input.expressions??[],...input.taken??[]]);
   }
  };
  walk(start,true);
  return found;
 }
}

const list=values=>values.slice(0,6).join(', ')+(values.length>6?' and '+(values.length-6)+' more':'');
const shown=({field,found})=>String([...found.values()].find(hit=>hit.column)?.column.name??field.names[0]).slice(0,60);
const labels=users=>list([...new Set(users.flatMap(u=>[...u.found.values()].map(hit=>'«'+String(hit.label).slice(0,60)+'»')))]);

function refuse(type,users){
 const adds={'transform.calculator':'expression','programming.javascript':'column','programming.python':'column'}[type];
 const instruction=(adds?'Leave these fields as they are and add a NEW '+adds+' of the type you need under its own name; then set each node named above to the new field, one request per node. '
   +'To replace those nodes instead, first take away their input link (remove_inputs) or delete them. '
  :'Keep the type and compute a field of the type you need in a new transform.calculator behind this node, link the nodes named above to it (inputs[].replace_existing:true) and set them to that field. '
   +'If the type itself has to change, those nodes must be made anew: take away their input link (remove_inputs) or delete them, repeat this request, then create them with complete settings. ')
  +'Use a NEW operation_id.';
 const error=Error('This request gives another type to fields that nodes below use: '+users.slice(0,6).map(u=>shown(u)
   +' ('+typeName([...u.found.values()][0].column.type)+' → '+typeName(u.field.type)+') in '+labels([u])).join('; ')
  +(users.length>6?'; and '+(users.length-6)+' more fields':'')+'. Loginom would take these columns from them, and they would stop with «Порт … не настроен». Nothing was changed. '+instruction);
 error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
 throw error;
}

// Runs in the page and only calls getters of the native model: no wizard and no gesture. Each getter is a server round trip.
// Per edge: the columns of the target's input that the request names, or null when they could not be read.
export async function readInputColumns({edges,fields,budgetMs}){
 const bg=globalThis.bg,workspace=bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace,card=workspace?.getActiveTab?.();
 const controller=card?.Controller?.FController,diagram=controller?.FDiagram,links=diagram?.FLinks?.FCollection,deadline=Date.now()+budgetMs;
 const live=()=>Date.now()<deadline&&workspace.getActiveTab()===card&&controller.FDiagram===diagram&&diagram.FLinks.FCollection===links;
 const read=async edge=>{
  const ports=links.filter(l=>l.FSourcePort?.parent?.FGuid===edge.source&&l.FTargetPort?.parent?.FGuid===edge.target
   &&l.FTargetPort.FType===0&&l.FTargetPort.FSubType===1).map(l=>l.FTargetPort);
  if(!ports.length)throw Error('The link is not on the open scheme');
  const acquired=new Set();
  const own=async get=>{
   if(!live())throw Error('The read expired');
   const proxy=await get();
   if(typeof proxy?.dispose!=='function')throw Error('The proxy is unavailable');
   acquired.add(proxy);
   if(proxy.$S!==ports[0].data.$S)throw Error('The proxy is foreign');
   return proxy;
  };
  const rows=async(collection,visit)=>{
   const count=await collection.get_Count(),found=[];
   if(!Number.isSafeInteger(count)||count<0||count>1000)throw Error('The list is outside the bound');
   for(let at=0;at<count;at+=16){
    // Even a failed parallel read has to settle before its proxies are released.
    const batch=await Promise.allSettled(Array.from({length:Math.min(16,count-at)},async(_,i)=>visit(await own(()=>collection.getItem(at+i)))));
    for(const row of batch){if(row.status==='rejected')throw row.reason;if(row.value)found.push(row.value);}
   }
   return found;
  };
  let released=true;const result={columns:[]};
  try{
   for(const port of ports){
    const socket=await own(()=>port.data.get_Socket()),tuned=await own(()=>socket.QueryInterface(bg.IBGTuneDataSourceSocket));
    const source=await own(()=>tuned.get_TuneDataSource());
    const columns=await rows(await own(()=>source.get_ColumnDefs()),async item=>{
     const name=await item.get_Name(),label=fields.some(f=>f.label!==undefined)?await item.get_DisplayName():undefined;
     const field=[f=>f.names[0]===name,f=>f.names.includes(name),f=>f.label!==undefined&&f.label===label].map(same=>fields.findIndex(same)).find(i=>i>=0);
     if(field===undefined&&!edge.calculator)return;
     const role=await item.get_UsageType();
     if(edge.calculator&&role>2)(result.taken??=[]).push(name);
     return field!==undefined&&{field,name,type:await item.get_DataType(),role};
    });
    if(columns.some(c=>c.type!==fields[c.field].type&&(c.role>2||edge.elsewhere))){
     const present=await (async()=>{
      const input=await own(()=>source.get_InputDataSource());
      return rows(await own(()=>input.get_ColumnDefs()),async item=>({name:await item.get_Name(),type:await item.get_DataType()}));
     })().catch(()=>undefined);
     // A source that has not run yet can show no columns at all: that says nothing about the present type.
     if(present?.length){
      for(const c of columns)c.present=present.find(p=>p.name===c.name)?.type??null;
      (result.given??=[]).push(...present.map(p=>p.name));
     }
    }
    result.columns.push(...columns);
   }
   if(edge.calculator)result.expressions=await (async()=>{
    const component=await own(()=>ports[0].parent.data.get_Component()),engine=await own(()=>component.get_Engine());
    const calculator=await own(()=>engine.QueryInterface(bg.IBGCalcData));
    return rows(await own(()=>calculator.get_ExprColumns()),item=>item.get_Name());
   })().catch(()=>undefined);
  }finally{
   for(const proxy of [...acquired].reverse())try{await proxy.dispose();}catch{released=false;}
  }
  if(!released)throw Error('The release of a proxy is unconfirmed');
  return result;
 };
 const inputs=[];
 for(const edge of edges)inputs.push(Array.isArray(links)&&live()?await read(edge).catch(()=>null):null);
 return inputs;
}
