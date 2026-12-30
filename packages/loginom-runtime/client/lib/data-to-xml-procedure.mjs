const mapping='data_to_xml_mapping', grouping='data_to_xml_grouping';
const need=(ok,message)=>{if(!ok)throw Error('DataToXml: '+message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

const stage=(channel,stages)=>channel.observe({condition:'owned DataToXml wizard '+stages.join('/'),
 ready:s=>stages.includes(s.wizard?.stage)&&s.prepared_node_context?.verified===true
  &&s.prepared_node_context.surface==='wizard'&&!s.prepared_node_context.input_port&&!s.prepared_node_context.output_port});

function mappingRef(page,control,kind,verb){
 if(!control?.ref||!control.record_ref)return null;
 const matches=page.ui.elements.filter(e=>{
  const binding=e.signature?.data_to_xml_mapping;
  return e.ref===control.ref&&e.tid===control.tid&&e.allowed_actions.includes(verb)
   &&binding?.kind===kind&&binding.root_ref===page.wizard.root_ref&&binding.record_ref===control.record_ref;
 });
 return matches.length===1?matches[0].ref:null;
}

async function gesture(channel,s,condition,verb,target,extra={}){
 const root=s.wizard.root_ref,page=s.wizard.stage;
 await channel.perform({condition,initialObservation:s,ready:f=>f.wizard?.root_ref===root&&f.wizard.stage===page,
  identity:f=>({node:f.prepared_node_context,root,page}),resolve:f=>{
   const matches=typeof target==='string'?f.ui.elements.filter(e=>e.tid===target&&e.allowed_actions.includes(verb)):[];
   const ref=typeof target==='string'?(matches.length===1?matches[0].ref:null):mappingRef(f,target,'expander',verb);
   need(ref,'unique observed control required for '+condition);
   return {verb,ref,...extra};
  }});
}

async function next(channel,s,destination){
 await gesture(channel,s,'advance DataToXml to '+destination,'wizard_step',s.wizard.root_tid+';btnNext',{expected_stage:destination});
 return stage(channel,[destination]);
}

async function pick(channel,s,readNative,control,match,description){
 need(control?.tid,'native '+description+' selector is missing');
 await gesture(channel,s,'open '+description,'click',control.tid+';trg_picker');
 const open=await stage(channel,[s.wizard.stage]);
 const inventory=await readNative(open);
 const sameControl=Object.values(inventory.controls).find(c=>c?.tid===control.tid);
 const options=sameControl?.options?.filter(match);
 need(options?.length===1&&options[0].tid,'ambiguous or unavailable '+description);
 await gesture(channel,open,'choose '+description,'click',options[0].tid);
 return stage(channel,[s.wizard.stage]);
}

function eligible(field,leaf){
 return field.type!==null&&leaf.type===field.type;
}
const matches=leaves=>leaves.filter(l=>l.field!==null).map(({path,field})=>({path,field}));
const rootMatches=(actual,expected)=>actual?.name===expected.name&&actual.namespace===expected.namespace;

export async function configureDataToXml(channel,readNative,parameters,{inspect=false}={}){
 let page=await stage(channel,['input_mapping',mapping]);
 if(page.wizard.stage==='input_mapping')page=await next(channel,page,mapping);
 let snapshot=await readNative(page);
 need(snapshot.connection_present,'XSD is disconnected in the wizard');
 if(parameters.root&&!rootMatches(snapshot.controls.root.selected,parameters.root)){
  page=await pick(channel,page,readNative,snapshot.controls.root,r=>rootMatches(r,parameters.root),'XSD root');
  snapshot=await readNative(page);
  need(rootMatches(snapshot.controls.root.selected,parameters.root),'selected XSD root differs from request');
 }
 const root=snapshot.controls.root.selected;
 need(root?.name&&typeof root.namespace==='string','selected qualified XSD root required');

 // Reveal only native collapsed rows of this exact tree. Each click must make
 // one former collapsed path disappear from the inventory.
 for(let count=0;snapshot.collapsed.length;count++){
  const [collapsed]=snapshot.collapsed;
  need(count<128&&collapsed.tid,'XSD tree cannot be fully revealed');
  await gesture(channel,page,'expand exact XSD element','click',collapsed);
  page=await stage(channel,[mapping]);
  snapshot=await readNative(page);
  need(!snapshot.collapsed.some(item=>same(item.path,collapsed.path)),'XSD expansion not verified');
 }
 need(snapshot.complete,'full DataToXml input and XSD mapping inventory required');
 const fields=snapshot.fields,leaves=snapshot.leaves;
 const resolveGroupingField=record=>{
  if(record?.field)return fields.find(f=>f.name===record.field)?.name;
  const byLabel=fields.filter(f=>record?.label===f.name+f.label);
  return byLabel.length===1?byLabel[0].name:undefined;
 };
 const changes=parameters.xml_links;
 let expected=matches(leaves);
 const reread=async()=>{
  page=await stage(channel,[mapping]);
  snapshot=await readNative(page);
  need(snapshot.complete&&snapshot.connection_present&&rootMatches(snapshot.controls.root.selected,root)
   &&same(fields.map(({name,label,type})=>({name,label,type})),snapshot.fields.map(({name,label,type})=>({name,label,type})))
   &&same(leaves.map(({path,label,type})=>({path,label,type})),snapshot.leaves.map(({path,label,type})=>({path,label,type}))),
   'XSD tree or input inventory changed while editing correspondences');
 };
 if(changes?.mode==='clear'){
  if(expected.length){
   await gesture(channel,page,'remove all XML correspondences','click',page.wizard.root_tid+';DataToXmlRequestWizard;btnLinksDel');
   await reread();
  }
  expected=[];
 }
 if(changes?.mode==='automatic'){
  const automatic=leaves.flatMap(leaf=>{
   if(leaf.field!==null)return [];
   const candidates=fields.filter(field=>eligible(field,leaf)&&field.label===leaf.label.replace(/^@/,''));
   need(candidates.length<2,'automatic XML correspondence is ambiguous for '+leaf.path.join('/'));
   return candidates.map(field=>({path:leaf.path,field:field.name}));
  });
  need(new Set(automatic.map(l=>l.field)).size===automatic.length,
   'automatic XML correspondence has multiple destinations for the same label and type');
  if(automatic.length){
   await gesture(channel,page,'match XML labels and types','click',page.wizard.root_tid+';DataToXmlRequestWizard;btnAutoLink');
   await reread();
   expected=[...expected,...automatic];
  }
 }
 if(changes?.mode==='manual'){
  const plan=changes.fields.map(({path,field})=>{
   const sources=fields.filter(f=>f.name===field),targets=leaves.filter(l=>same(l.path,path));
   need(sources.length===1&&targets.length===1&&eligible(sources[0],targets[0]),'missing, ambiguous or type-incompatible XML correspondence');
   return {path,field};
  });
  for(const link of plan){
   const from=snapshot.fields.find(f=>f.name===link.field),to=snapshot.leaves.find(l=>same(l.path,link.path));
   if(to.field===link.field)continue;
   await channel.perform({condition:'link exact input field to XSD path',initialObservation:page,
    ready:f=>f.wizard?.root_ref===page.wizard.root_ref&&f.wizard.stage===mapping,
    identity:f=>({owner:f.prepared_node_context,source:link.field,path:link.path}),
    resolve:f=>{
     const source_ref=mappingRef(f,from,'source','drag'),target_ref=mappingRef(f,to,'leaf','drag');
     need(source_ref&&target_ref,'unique rendered source and XSD target required for drag');
     return {verb:'drag',source_ref,target_ref};
    }});
   await reread();
   expected=[...expected.filter(l=>!same(l.path,link.path)),link];
   need(same(sorted(matches(snapshot.leaves)),sorted(expected)),'manual correspondence changed an unexpected XML link');
  }
 }
 need(same(sorted(matches(snapshot.leaves)),sorted(expected)),'XML correspondence readback differs');

 page=await next(channel,page,grouping);
 let group=await readNative(page);
 const wanted=parameters.grouping;
 if(wanted&&wanted.mode!==group.mode){
  const radio=group.radios?.find(r=>r.mode===wanted.mode);
  if(radio?.tid){
   await gesture(channel,page,'set XML grouping '+wanted.mode,'click',radio.tid);
   page=await stage(channel,[grouping]);
  }else{
   page=await pick(channel,page,readNative,group.controls.mode,r=>r.mode===wanted.mode,'XML grouping');
  }
  group=await readNative(page);
 }
 const field=fields.find(f=>f.name===wanted?.field);
 if(wanted?.mode==='field'){
  need(field&&fields.filter(f=>f.name===wanted.field).length===1,'exact input grouping field required');
  if(resolveGroupingField(group.controls.field?.selected)!==field.name){
   page=await pick(channel,page,readNative,group.controls.field,r=>resolveGroupingField(r)===field.name,'XML grouping field');
   group=await readNative(page);
  }
 }
 const selected=resolveGroupingField(group.controls.field?.selected);
 need(['all','row','field'].includes(group.mode)&&(!wanted||group.mode===wanted.mode)
  &&(group.mode!=='field'||fields.some(f=>f.name===selected)&&(!wanted||selected===wanted.field)),
  'XML grouping readback differs or grouping field is unavailable');
 const configuration={root:{name:root.name,namespace:root.namespace},xml_links:sorted(expected),
  grouping:{mode:group.mode,...(group.mode==='field'?{field:selected}:{})}};
 if(!inspect)await next(channel,page,'done');
 return configuration;
}

const sorted=links=>[...links].sort((a,b)=>JSON.stringify(a.path).localeCompare(JSON.stringify(b.path)));
