// Loginom 7.4.2 keeps every column a node uses in the input port of that node, with its type. When the source field gets
// another type, the column loses its source and the node stops with «Порт … не настроен»; neither a rerun nor new settings
// bind it again, only the previous type makes the node run. A column without a role takes the new type by itself.
const TYPES={boolean:1,datetime:2,real:3,integer:4,string:5,variant:6};
const typeName=code=>Object.keys(TYPES).find(name=>TYPES[name]===code)??'another type';

// What a request says about the columns that an existing node gives. at: the column as it stands now, by its name or by the
// header of the file; to: its name after the request; type: its type after it. What is left out stays as it is.
const columns=list=>(Array.isArray(list)?list:[]).filter(c=>c.used!==false).map(c=>({at:c.source_name??c.name,to:c.name,type:c.type}));
const says={
 'transform.calculator':p=>{
  const existing=p.expressions?.filter(e=>e.target.kind==='existing')??[],renamed=existing.some(e=>e.name!==undefined&&e.name!==e.target.name);
  // A new expression takes the place of a present column only when it replaces it or that one is renamed away.
  return [...existing.map(e=>({at:e.target.name,to:e.name,type:e.type})),...p.expressions?.filter(e=>e.target.kind==='new'&&(e.replace===true||renamed)).map(e=>({to:e.name,type:e.type}))??[]];
 },
 'transform.reform_columns':p=>p.changes?.filter(c=>c.excluded!==true).map(c=>({at:c.field.name,to:c.name,type:c.type})),
 // As replacementSources: a kept value of another type makes the result a Variant, and the mode «add» gives it a column of its own.
 'transform.replace_columns':(p,gives)=>p.rules?.flatMap(r=>{
  const name=r.field.name,added=name+'_Replace',result=r.result_type??r.type,type=r.other?.mode==='keep'&&result!==r.type?'variant':result;
  const mode=p.output_mode??(gives(added)?'add':gives(name+'_Replaced')?'replace':undefined);
  return mode==='add'?[{to:name,type:r.type},{to:added,type}]:[{to:name,type,uncertain:mode===undefined}];
 }),
 'imports.text':p=>columns(p.settings?.columns),
 'imports.excel':p=>columns(p.excel?.columns),
 'programming.javascript':p=>p.columns?.map(c=>({to:c.name,type:c.type})),
 'programming.python':p=>p.columns?.map(c=>({to:c.name,type:c.type})),
};
// Where the settings of the node itself name its columns and types. Loginom's own wizards read both imports through this interface.
const definitions=['IBGModelColumnDefsTunningEngine','get_ColumnDefs'];
const settings={'transform.calculator':['IBGCalcData','get_ExprColumns'],'imports.text':definitions,'imports.excel':definitions};

// These give the columns of their input with name and type unchanged. Those of the second list give only fields of their own.
// Any other node may rename or convert a column, so what stands behind it is only possible.
const passes=['transform.sorting','transform.filter_data','control.condition','transform.calculator'];
const own=['transform.group_data','transform.cross_table','transform.collapse_columns','programming.javascript','programming.python'];
// The nodes inside a submodel or a loop, or outside of the open submodel, are not on this scheme.
const elsewhere=node=>['control.supernode','control.loop'].includes(node?.type)||node?.boundary_role!==undefined;

/** Refuses, before any action, a request that gives another type to a field a node below uses. */
export async function refuseRetypedFields({operation,execute,now=Date.now},ctx){
 const request=operation.parameters,type=request.target.type,start=request.target.ref.node_id;
 const said=gives=>(says[type]?.(request.parameters,gives)??[]).filter(s=>s.type!==undefined||s.to!==undefined&&s.at!==undefined&&s.to!==s.at);
 if(!said(()=>false).length)return;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 const node=id=>graph.nodes.find(n=>n.ref.node_id===id),edges=[];
 for(const sources=[start],seen=new Set(sources);sources.length;){
  const source=sources.shift();
  for(const target of new Set(graph.links.filter(e=>e.source===source).map(e=>e.target))){
   edges.push({source,target,calculator:node(target)?.type==='transform.calculator',elsewhere:elsewhere(node(target)),behind:source!==start});
   if(!seen.has(target)&&!own.includes(node(target)?.type)){seen.add(target);sources.push(target);}
  }
 }
 if(!edges.length)return;
 // The reads change nothing. Without their facts the step goes on with a warning: a wrong refusal would lock the work.
 const read=async task=>{
  const budgetMs=Math.max(1,Math.min(15000,ctx.deadline-now()));
  const value=await execute(`async page=>page.evaluate(${readInputColumns.toString()},${JSON.stringify({...task,budgetMs})})`,{timeout:budgetMs+10000}).catch(()=>null);
  ctx.signal?.throwIfAborted();
  return value;
 };
 const link=graph.links.find(e=>e.target===start),into=link&&{source:link.source,target:start,calculator:type==='transform.calculator'};
 const present=await read({edited:{node_id:start,below:edges.filter(e=>!e.behind),names:said(()=>false).map(s=>s.to??s.at),
  settings:settings[type],...(type==='transform.reform_columns'&&into?{into}:{})}});
 const changes=changesOf(type,said(name=>present?.given?.some(c=>c.name===name)),present??{});
 if(!changes.length)return;
 // The input of a calculator tells what it only hands over; one that has not run yet does not give that.
 const inner=into?.calculator?[into]:[],asked=[...inner,...edges].slice(0,40);
 const answer=present&&await read({edges:asked,fields:changes.map(({name,type,from})=>({name,type,from}))});
 const input=edge=>answer?.inputs?.[asked.indexOf(edge)],mine=inner.length?input(into):undefined;
 const gives=[...present?.given??[],...type==='transform.reform_columns'?[]:(present?.origin??[]).filter(o=>!present.given?.some(g=>g.name===o.name))];
 for(const change of changes)if(change.handed)change.from=mine?.columns.find(c=>c.name===change.name)?.type;
 const users=changes.filter(c=>c.from!==c.type).map(change=>({change,found:findUsers(change)})).filter(u=>u.found.size);
 const certain=users.map(u=>({...u,found:new Map([...u.found].filter(([,hit])=>hit.certain))})).filter(u=>u.found.size);
 if(certain.length)refuse(type,certain);
 if(users.length)operation.nodeApply.below_warnings=['The new type of '+list(users.map(({change})=>change.name.slice(0,60)+' ('+typeName(change.type)+')'))
  +' may take this column from nodes below: '+labels(users)+'. Whether they use it was not established. If one of them stops with «Порт … не настроен», '
  +'set the previous type here first, before any change of that node.'];

 function findUsers(change){
  const found=new Map(),seen=new Set();
  // A column of the new type fits already, and one of a third type was lost before this request.
  const fits=c=>change.from===undefined?c.type!==change.type:c.type===change.from;
  // made: the fields that the calculators on the way make or take into a formula. One that has not run yet gives only these,
  // and that says nothing about the others.
  const walk=(source,certain,made)=>{
   for(const [i,edge] of edges.entries()){
    if(edge.source!==source||seen.has(i+':'+certain))continue;seen.add(i+':'+certain);
    const read=input(edge),given=edge.behind?read?.given:gives.length?gives:undefined,at=given?.find(g=>g.name===change.name);
    const waiting=!given||made.length>0&&given.every(g=>made.includes(g.name));
    const used=read?.columns.filter(c=>(c.role>2||edge.elsewhere)&&fits(c))??[];
    const named=used.find(c=>c.name===change.name&&(!at||at.type===c.type));
    // The node below may hold it under a name of its own: such a column is not among those its source gives.
    const other=used.find(c=>c.role>2&&c.name!==change.name&&!given?.some(g=>g.name===c.name)&&(c.label===change.label||change.from!==undefined&&!waiting));
    if(named||other||!read||read.partial){
     // The present type may come from behind a node that only passes the column, when no node right below could be read.
     const sure=certain&&change.certain&&(change.from!==undefined||edge.behind&&!!at)&&named?.role>2&&(!!at||waiting);
     if(!found.get(edge.target)?.certain)found.set(edge.target,{certain:sure,label:node(edge.target)?.label,from:named?.type});
    }
    // What passes a column passes it whether its own input could be read or not; a calculator only if its expressions are known.
    if(!named&&!own.includes(node(edge.target)?.type))walk(edge.target,certain&&passes.includes(node(edge.target)?.type)
     &&(!edge.calculator||read?.expressions?.every(name=>name.toLowerCase()!==change.name.toLowerCase())===true),[...made,...read?.expressions??[],...edge.calculator?read?.taken??[]:[]]);
   }
  };
  walk(start,true,type==='transform.calculator'?[...(present?.origin??[]).map(o=>o.name),...mine?.expressions??[],...mine?.taken??[]]:[]);
  return found;
 }
}

// The present columns that get another type: given is what the node gives now, origin what its own settings name.
function changesOf(type,said,{given,origin}){
 const reform=type==='transform.reform_columns',known=[...given??[],...reform?[]:(origin??[]).filter(o=>!given?.some(g=>g.name===o.name))];
 const changes=new Map(),named=name=>known.find(c=>c.name===name);
 const take=(name,to,column,certain=true)=>{
  if(TYPES[to]===undefined&&typeof to!=='number')return;
  const next=TYPES[to]??to;
  if(column?.type===next)return changes.has(name)||changes.set(name,null);
  if(!changes.get(name)?.certain)changes.set(name,{name,label:column?.label??name,type:next,from:column?.type,certain});
 };
 // Which of the columns given now the request means, and whether that is certain.
 const meant=ref=>{
  const source=origin?.find(o=>o.name===ref),renamed=origin?(given??[]).filter(c=>!origin.some(o=>o.name===c.name)):[];
  if(reform){
   // The input name is asked, the output one is given. The same name is the same column if nothing was renamed and its label is not that of another.
   const same=named(ref);
   if(source&&same&&(same.label===source.label||!renamed.length&&!origin.some(o=>o.name!==ref&&o.label===same.label)))return {found:[same],certain:true};
   return {found:source||!same?known.filter(c=>c.name===ref||!source||c.label===source.label||renamed.includes(c)):[same],certain:false};
  }
  // An import whose output renames columns gives none with the name of its settings.
  if(source&&settings[type]===definitions&&!given?.some(c=>c.name===ref)&&renamed.length)return {found:[source,...renamed],certain:false};
  if(named(ref))return {found:[named(ref)],certain:true};
  const found=known.filter(c=>c.label===ref);
  return {found,certain:found.length===1};
 };
 const results=said.map(s=>s.to??s.at);
 for(const s of said){
  const at=s.at===undefined?{found:[]}:meant(s.at);
  if(s.to!==undefined&&(s.to!==s.at||!at.found.length)){
   const now=named(s.to),to=s.type??at.found[0]?.type;
   // A calculator that has not run yet does not name the input field that its new expression replaces.
   if(!now&&type==='transform.calculator'&&s.at===undefined)changes.set(s.to,{name:s.to,label:s.to,type:TYPES[s.type],certain:true,handed:true});
   else take(s.to,to,now,!s.uncertain&&(!reform||at.certain));
   // The former name goes away together with its column.
   if(s.type!==undefined)for(const c of at.found)if(c.name!==s.to&&!results.includes(c.name))take(c.name,s.type,c,at.certain);
  }else if(at.found.length)for(const c of at.found)take(c.name,s.type,c,at.certain);
  // A header that no column carries may mean any of them; the name of an expression is exact even when nothing could be read.
  else if(known.length&&settings[type]===definitions)for(const c of known)take(c.name,s.type,c,false);
  else take(s.at,s.type,undefined,type==='transform.calculator');
 }
 return [...changes.values()].filter(Boolean);
}

const list=values=>values.slice(0,6).join(', ')+(values.length>6?' and '+(values.length-6)+' more':'');
const labels=users=>list([...new Set(users.flatMap(u=>[...u.found.values()].map(hit=>'«'+String(hit.label).slice(0,60)+'»')))]);

function refuse(type,users){
 const adds={'transform.calculator':'expression','programming.javascript':'column','programming.python':'column'}[type];
 const instruction=(adds?'Leave these fields as they are and add a NEW '+adds+' of the type you need under its own name; then set each node named above to the new field, one request per node. '
   +'To replace those nodes instead, first take away their input link (remove_inputs) or delete them. '
  :'Keep the type and compute a field of the type you need in a new transform.calculator behind this node, link the nodes named above to it (inputs[].replace_existing:true) and set them to that field. '
   +'If the type itself has to change, those nodes must be made anew: take away their input link (remove_inputs) or delete them, repeat this request, then create them with complete settings. ')
  +'Use a NEW operation_id.';
 const error=Error('This request gives another type to fields that nodes below use: '+users.slice(0,6).map(u=>u.change.name.slice(0,60)
   +' ('+typeName([...u.found.values()][0].from)+' → '+typeName(u.change.type)+') in '+labels([u])).join('; ')
  +(users.length>6?'; and '+(users.length-6)+' more fields':'')+'. Loginom would take these columns from them, and they would stop with «Порт … не настроен». Nothing was changed. '+instruction);
 error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
 throw error;
}

// Runs in the page and only calls getters of the native model: no wizard and no gesture. Each getter is a server round trip,
// so what does not depend on each other is asked together, and proxies are released in batches too.
// edited: what that node gives now (given) and what its settings name (origin). edges: per link, the columns of the target's
// input that have a role or are named, what its source gives, and for a calculator what it makes and takes into a formula.
export async function readInputColumns({edited,edges=[],fields=[],budgetMs}){
 const bg=globalThis.bg,workspace=bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace,card=workspace?.getActiveTab?.(),size=16;
 const controller=card?.Controller?.FController,diagram=controller?.FDiagram,links=diagram?.FLinks?.FCollection,deadline=Date.now()+budgetMs;
 const live=()=>Date.now()<deadline&&workspace.getActiveTab()===card&&controller.FDiagram===diagram&&diagram.FLinks.FCollection===links;
 const together=async reads=>{
  // Even a failed parallel read has to settle before its proxies are released.
  const settled=await Promise.allSettled(reads);
  return settled.map(r=>{if(r.status==='rejected')throw r.reason;return r.value;});
 };
 const using=async(model,visit)=>{
  const acquired=new Set();
  const own=async get=>{
   if(!live())throw Error('The read expired');
   const proxy=await get();
   if(typeof proxy?.dispose!=='function')throw Error('The proxy is unavailable');
   acquired.add(proxy);
   if(proxy.$S!==model.$S)throw Error('The proxy is foreign');
   return proxy;
  };
  const rows=async(get,row)=>{
   const collection=await own(get),count=await collection.get_Count(),read=[];
   if(!Number.isSafeInteger(count)||count<0||count>1000)throw Error('The list is outside the bound');
   for(let at=0;at<count;at+=size)
    read.push(...await together(Array.from({length:Math.min(size,count-at)},async(_,i)=>row(await own(()=>collection.getItem(at+i))))));
   return read;
  };
  try{return await visit(own,rows);}
  finally{
   const proxies=[...acquired].reverse();
   for(let at=0;at<proxies.length;at+=size)await Promise.allSettled(proxies.slice(at,at+size).map(proxy=>proxy.dispose()));
  }
 };
 const ports=edge=>links.filter(l=>l.FSourcePort?.parent?.FGuid===edge.source&&l.FTargetPort?.parent?.FGuid===edge.target
  &&l.FTargetPort.FType===0&&l.FTargetPort.FSubType===1).map(l=>l.FTargetPort);
 const tuned=async(own,port)=>{
  const socket=await own(()=>port.data.get_Socket()),input=await own(()=>socket.QueryInterface(bg.IBGTuneDataSourceSocket));
  return own(()=>input.get_TuneDataSource());
 };
 const describe=async item=>{const [name,type,label]=await together([item.get_Name(),item.get_DataType(),item.get_DisplayName()]);return {name,type,label};};
 const givenTo=async(own,rows,source)=>{const input=await own(()=>source.get_InputDataSource());return rows(()=>input.get_ColumnDefs(),describe);};
 const defined=async(own,rows,model,[kind,getter],row)=>{
  const component=await own(()=>model.get_Component()),engine=await own(()=>component.get_Engine()),typed=await own(()=>engine.QueryInterface(bg[kind]));
  return rows(()=>typed[getter](),row);
 };
 const result={inputs:[]};
 if(!Array.isArray(links))return result;
 if(edited){
  // Every node below is given the same, so the first one that answers is enough.
  for(const port of edited.below.flatMap(ports)){
   result.given=await using(port.data,async(own,rows)=>givenTo(own,rows,await tuned(own,port))).catch(()=>undefined);
   if(result.given)break;
  }
  const model=diagram.FNodes?.FCollection?.find(n=>n.FGuid===edited.node_id)?.data,port=edited.into&&ports(edited.into)[0];
  if(port)result.origin=await using(port.data,async(own,rows)=>{const source=await tuned(own,port);return rows(()=>source.get_ColumnDefs(),describe);}).catch(()=>undefined);
  else if(edited.settings&&model&&edited.names.some(name=>!result.given?.some(c=>c.name===name)))
   result.origin=await using(model,(own,rows)=>defined(own,rows,model,edited.settings,describe)).catch(()=>undefined);
 }
 for(const edge of edges){
  const found=ports(edge),input={columns:[],taken:[]};result.inputs.push(input);
  // What was read before the time ran out is a fact, only the rest is not established.
  if(!found.length||!live()){input.partial=true;continue;}
  await using(found[0].data,async(own,rows)=>{
   for(const port of found){
    const source=await tuned(own,port);
    await rows(()=>source.get_ColumnDefs(),async item=>{
     const [name,role]=await together([item.get_Name(),item.get_UsageType()]);
     if(role>2)input.taken.push(name);
     if(role<=2&&!fields.some(f=>f.name===name))return;
     const [type,label]=await together([item.get_DataType(),item.get_DisplayName()]);
     input.columns.push({name,role,type,label});
    });
    if(edge.behind&&input.columns.some(c=>fields.some(f=>f.from===undefined?c.type!==f.type:c.type===f.from)))
     input.given=[...input.given??[],...await givenTo(own,rows,source).catch(()=>[])];
   }
   const model=found[0].parent.data;
   if(edge.calculator)input.expressions=await defined(own,rows,model,['IBGCalcData','get_ExprColumns'],item=>item.get_Name()).catch(()=>undefined);
  }).catch(()=>{input.partial=true;});
  if(input.given&&!input.given.length)delete input.given;
 }
 return result;
}
