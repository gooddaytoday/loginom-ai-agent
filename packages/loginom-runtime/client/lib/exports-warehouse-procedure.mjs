import {readPreparedNodeContext} from './node-context.mjs';
import {pollStudioUntil,studioBrowserRuntime} from './studio-ops/shared-browser.mjs';

export function planWarehouseExportLinks(sources,leaves,links,objectId){
 const keys=leaves.filter(leaf=>leaf.group===1);
 if(keys.length!==1||keys[0].name!==objectId||!links.some(link=>link.target_field===keys[0].name))
  throw Error('Map the exact dimension key');
 return links.map(({source_column,target_field})=>{
  const source=sources.filter(field=>field.name===source_column);
  const target=leaves.filter(field=>field.name===target_field);
  if(source.length!==1)throw Error('Source column is missing or ambiguous');
  if(target.length!==1||![1,6].includes(target[0].group))throw Error('Dimension field is missing, ambiguous or unsupported');
  if(![1,2,3,4,5].includes(source[0].type)||source[0].type!==target[0].type)
   throw Error('Source and dimension field types must match');
  return {source_column:source[0].name,target_field:target[0].name};
 });
}

export function makeWarehouseExportConfigureCode(task){
 return `async page=>(${configureWarehouseExport})(page,${JSON.stringify(task)},${[
  readPreparedNodeContext,readWarehouseExportWizard,studioBrowserRuntime,pollStudioUntil,planWarehouseExportLinks,
 ].map(fn=>fn.toString()).join(',')})`;
}

function readWarehouseExportWizard(task,command,value,runtime){
 if(location.origin!==task.origin||globalThis.bg?.app?.Version!==task.build)throw Error('Warehouse workspace changed');
 const ui=runtime({});
 const root=task.workflow_ref.prefix+';WizrdMCF',wizard=ui.one(ui.exact(root));
 const forms=['TuneDataSourceInputPortWizard','DWObjectWizard','DWExportWizard','DoneWizard'];
 const active=ui.one(forms.map(form=>ui.inside(wizard,root+';'+form)).filter(Boolean));
 const base=active?.getAttribute('data-tid'),stage=forms.find(form=>base===root+';'+form);
 const exact=(tid,parent=wizard)=>ui.inside(parent,tid);
 const component=name=>ui.native(exact(base+';'+name,active));
 const selector=el=>el?.id?'[id='+JSON.stringify(el.id)+']:visible'
  :el?'[data-tid='+JSON.stringify(el.getAttribute('data-tid'))+']:visible':null;
 const overlay=ui.classifyOverlays({ownedWizard:wizard});
 const onscreen=el=>{
  const r=el.getBoundingClientRect();
  return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
 };
 const dialogs=overlay.dialogs.filter(onscreen), dialog=dialogs.length===1?dialogs[0]:null;
 const dialogTid=dialog?.getAttribute('data-tid');
 const messages=dialog&&ui.one(ui.all('[data-tid$=";MessagesView"]',dialog));
 const body=dialog?.innerText?.replace(/\s+/g,' ')??'';
 const dialogButton=(key,label)=>dialog&&ui.one(ui.all('[data-tid]',dialog).filter(el=>
  new RegExp('^msgbox(?:-\\d+)?;tlb;'+key+'$').test(el.getAttribute('data-tid'))&&ui.text(el)===label));
 const quiet=expectedModal=>{
  const current=expectedModal?ui.classifyOverlays({ownedWizard:wizard,expectedModal}):overlay;
  return !current.foreignDialogs.some(onscreen)&&!current.menus.some(onscreen)
   &&!current.blockingMasks.some(mask=>onscreen(mask)&&!(stage==='TuneDataSourceInputPortWizard'&&
    mask.parentElement?.getAttribute('data-tid')===base+';colTargetDelete'&&mask.matches('.x-mask:not(.x-mask-msg)')&&!ui.text(mask)));
 };
 const kind=dialog&&quiet(dialog) ? (
  dialogTid?.endsWith('DBLoginPromptForm')?'login':
  /^msgbox(?:-\d+)?$/.test(dialogTid)&&stage==='TuneDataSourceInputPortWizard'
   &&body.includes('Обнаружены связи с несуществующими объектами. Вы хотите удалить все потерянные связи и продолжить?')
   &&dialogButton('yes','Удалить и продолжить')&&dialogButton('cancel','Отмена')?'lost':
  /^msgbox(?:-\d+)?$/.test(dialogTid)&&stage==='DWExportWizard'
   &&/удалить все связи/i.test(body)&&(dialogButton('yes','Удалить')||dialogButton('ok','Удалить'))?'clear':
  messages&&/^msgbox(?:-\d+)?$/.test(dialogTid)?'error':null) : null;
 const connect=stage==='DWObjectWizard'?component('edtConnection'):null;
 const connectionValue=connect?.getValue?.(),fieldDom=connect?.el?.dom;
 const error=Boolean(connectionValue==='Ошибка'||connect?.getActiveError?.()||fieldDom?.getAttribute('data-errorqtip')
  ||fieldDom?.querySelector('[data-errorqtip]')?.getAttribute('data-errorqtip'));
 const errorButton=exact(root+';btnError');
 if(command==='state')return {stage,quiet:quiet(),dialog:kind,btn_error:!!errorButton,
  ...(stage==='DWObjectWizard'?{connected:ui.text(exact(base+';btnConnect'))==='Активировано',
   can_connect:ui.text(exact(base+';btnConnect'))==='Активировать',
   connection_present:typeof connectionValue==='string'&&connectionValue.trim()!==''&&connectionValue!=='Нет подключения',
   connection_error:error}:{})};
 if(command==='modal'&&kind===value.kind){
  if(kind==='login')return selector(exact(dialogTid+';btnCancel',dialog));
  if(kind==='lost')return selector(dialogButton(value.cancel?'cancel':'yes',value.cancel?'Отмена':'Удалить и продолжить'));
  if(kind==='clear')return selector(value.cancel
   ?dialogButton('cancel','Отмена')??dialogButton('no','Нет')??exact(dialogTid+';p.h;close',dialog)
   :dialogButton('yes','Удалить')??dialogButton('ok','Удалить'));
  if(kind==='error'){
   // MessagesView can contain credentials and filesystem paths. Categorize it here.
   const message=ui.text(messages);
   if(value.read)return /не указано поле из источника данных/i.test(message)?'dimension key is not mapped':'Studio rejected the wizard step';
   return selector(dialogButton('ok','OK')??dialogButton('ok','ОК')??exact(dialogTid+';p.h;close',dialog));
  }
 }
 if(!quiet()||!stage)return null;
 if(command==='control')return selector(['btnNext','btnError'].includes(value)?exact(root+';'+value):exact(base+';'+value,active));
 const treeRows=name=>{
  const tree=component(name),view=tree?.getView?.();
  if(!view||tree?.getStore?.()?.isLoading?.())return null;
  const rows=ui.all('[data-tid$=";TreeText"]',tree.el.dom).flatMap(el=>{
   const row=el.closest('[data-recordid]'),record=row&&view.getRecord?.(row);
   return record?[{record,el,row,tid:el.getAttribute('data-tid')}]:[];
  });
  return {tree,rows};
 };
 const expander=({row,tid})=>selector(ui.one(ui.exact(tid.replace(/;TreeText$/,';TreeExpander'),row)));
 if(command==='object'&&stage==='DWObjectWizard'){
  const observed=treeRows('trpObjectsTree');
  const branch=ui.one(observed?.rows.filter(row=>row.tid===base+';colTree_0>1;TreeText')??[]);
  if(!branch||branch.record.isLoading?.())return null;
  if(!branch.record.isExpanded())return {expand:expander(branch)};
  const match=ui.one(observed.rows.filter(({record,tid})=>record.isLeaf()&&record.data.Name===task.settings.object_id
   &&tid===base+';colTree_0>1>'+task.settings.object_id+';TreeText'));
  const selected=observed.tree.getSelectionModel?.().getSelection?.();
  return {item:selector(match?.el),id:match&&selected?.length===1&&selected[0]===match.record?match.record.data.Name:null};
 }
 if(command==='links'&&stage==='DWExportWizard'){
  const grid=component('grdFields'),store=grid?.getStore?.(),rows=store?.getRange?.(),view=grid?.getView?.();
  const target=treeRows('trpMDFields');
  if(!target||!Array.isArray(rows)||store.isLoading?.()||store.isBufferedStore||rows.length!==store.getCount?.())return null;
  const sources=rows.map(record=>{
   const row=view?.getNode(record),name=record.data.Name;
   const cell=row&&view.getRecord(row)===record?ui.one(ui.exact(base+';colField_'+name,row)):null;
   return {name,type:record.data.DataType,index:record.data.Index,control:selector(cell)};
  });
  const leaves=[],branches=[];
  for(const entry of target.rows.filter(row=>row.tid.startsWith(base+';colMDNode_'))){
   const {record,el}=entry;
   if(!record.isLeaf()){
    if(!record.isExpanded())branches.push(expander(entry));
    continue;
   }
   const data=record.data,linked=data.LinkedRecord,source=linked?.data;
   leaves.push({name:data.Name,type:data.DataType,group:data.MDGroupType,control:selector(el),
    linked:source?{name:source.Name,index:source.Index,type:source.DataType,current:rows.includes(linked)}:null});
  }
  return leaves.length||branches.length?{sources,leaves,branches}:null;
 }
 return null;
}

async function configureWarehouseExport(page,task,readContext,inspect,runtime,poll,plan){
 let stage='open wizard',reason,effect=false,owner,diagnosticDeadline;
 const binding={document_id:task.document_id,workflow_ref:task.workflow_ref,node:task.node};
 const refuse=message=>{reason=message;throw Error(message);};
 const read=async(command,value=null)=>{
  const context=await readContext(page,binding);
  if(!context.verified||context.surface!=='wizard'||context.input_port||context.output_port)
   throw Error('Owned export wizard unavailable');
  owner=context;
  return page.evaluate(`(${inspect})(${JSON.stringify(task)},${JSON.stringify(command)},${JSON.stringify(value)},${runtime})`);
 };
 const wait=(command,value=null,ready=()=>true,deadline=task.deadline)=>poll(page,deadline,async()=>{
  const result=await read(command,value);
  return result&&ready(result)?result:null;
 },{label:command});
 const timeout=(deadline=task.deadline)=>Math.max(1,Math.min(5000,deadline-Date.now()));
 const click=async(command,value,select=value=>value,deadline=task.deadline)=>{
  const control=select(await wait(command,value,select,deadline)),locator=page.locator(control);
  if(Date.now()>=deadline)throw Error('Warehouse control deadline exceeded');
  await locator.click({trial:true,timeout:timeout(deadline)});
  if(select(await read(command,value))!==control||Date.now()>=deadline)throw Error('Warehouse control changed');
  effect=true;
  await locator.click({timeout:timeout(deadline)});
 };
 // Leave the last second of the task for discarding the prepared wizard.
 const diagnosticEnd=()=>Math.min(task.deadline-1000,Date.now()+5000);
 const diagnose=async state=>{
  if(state.dialog!=='error'&&(!state.quiet||!state.btn_error))return null;
  diagnosticDeadline=diagnosticEnd();
  try{
   if(state.dialog!=='error')await click('control','btnError',undefined,diagnosticDeadline);
   const message=await wait('modal',{kind:'error',read:true},undefined,diagnosticDeadline);
   await click('modal',{kind:'error'},undefined,diagnosticDeadline).catch(()=>{});
   return message;
  }catch{return null;}
 };
 const next=async (expected,{allowLost=false}={})=>{
  await click('control','btnNext');
  let state=await wait('state',null,s=>s.stage===expected&&s.quiet||s.btn_error||s.dialog);
  if(state.dialog==='lost'&&allowLost){
   await click('modal',{kind:'lost'});
   state=await wait('state',null,s=>s.stage===expected&&s.quiet||s.btn_error||s.dialog);
  }
  if(state.stage!==expected||!state.quiet||state.btn_error)refuse(await diagnose(state)??'Studio rejected the wizard step');
 };
 try{
  let state=await wait('state',null,s=>s.stage&&s.quiet);
  if(state.stage==='TuneDataSourceInputPortWizard')await next('DWObjectWizard',{allowLost:task.replace_source});
  stage='Firebird activation';
  state=await wait('state',null,s=>s.stage==='DWObjectWizard'&&(s.quiet||s.dialog==='login'));
  if(!state.connection_present)refuse('DW connection port is unavailable');
  if(!state.connected&&state.can_connect&&state.quiet){
   await click('control','btnConnect');
   state=await wait('state',null,s=>s.connected&&s.quiet||s.connection_error||s.btn_error||s.dialog);
  }
  if(state.dialog==='login')refuse('Firebird requires credentials. Activate the card before retrying');
  if(!state.connected||state.connection_error||state.btn_error){
   await diagnose(state);
   refuse('Firebird connection did not activate');
  }
  stage='dimension selection';
  const object=await wait('object');
  if(object.expand)await click('object',null,data=>data?.expand);
  const selection=await wait('object',null,data=>!data.expand);
  if(!selection.item)refuse('DW dimension not found by exact technical name');
  if(!selection.id)await click('object',null,data=>data?.item);
  const {id:object_id}=await wait('object',null,data=>data.id===task.settings.object_id);
  await next('DWExportWizard');
  stage='manual dimension links';
  let inventory=await wait('links');
  for(let count=0;inventory.branches.length;count++){
   if(count===80||!inventory.branches[0])refuse('Dimension tree could not be fully opened');
   const [branch]=inventory.branches;
   await click('links',null,data=>data?.branches.includes(branch)?branch:null);
   inventory=await wait('links',null,data=>!data.branches.includes(branch));
  }
  let wanted;
  try{wanted=plan(inventory.sources,inventory.leaves,task.settings.links,object_id);}
  catch(error){refuse(error.message);}
  const verifies=(data,requested)=>!data.branches.length&&data.leaves.filter(leaf=>leaf.linked).length===requested.length
   &&requested.every(link=>{
    const target=data.leaves.find(leaf=>leaf.name===link.target_field);
    const source=data.sources.find(field=>field.name===link.source_column);
    return target?.linked?.current&&source&&target.linked.name===source.name&&target.linked.index===source.index
     &&target.linked.type===source.type&&target.type===source.type;
   });
  if(!verifies(inventory,wanted)){
   if(inventory.leaves.some(leaf=>leaf.linked)){
    await click('control','btnClearLinks');
    await click('modal',{kind:'clear'});
    await wait('links',null,data=>verifies(data,[]));
   }
   for(const [index,link] of wanted.entries()){
    const pair=data=>{
     const source=data?.sources.find(field=>field.name===link.source_column);
     const target=data?.leaves.find(field=>field.name===link.target_field);
     return source?.control&&target?.control&&target.type===source.type?[source.control,target.control]:null;
    };
    const [source,target]=pair(await wait('links',null,pair));
    const from=page.locator(source),to=page.locator(target);
    await to.scrollIntoViewIfNeeded({timeout:timeout()});
    await from.hover({timeout:timeout()});
    const box=await to.boundingBox({timeout:timeout()});
    if(!box||box.width<=0||box.height<=0||JSON.stringify(pair(await read('links')))!==JSON.stringify([source,target])||Date.now()>=task.deadline)
     throw Error('Dimension link identity changed');
    effect=true;
    await page.mouse.down();
    try{await page.mouse.move(box.x+box.width/2,box.y+box.height/2,{steps:12});}
    finally{await page.mouse.up();}
    await wait('links',null,data=>verifies(data,wanted.slice(0,index+1)));
   }
  }
  const observed=await wait('links',null,data=>verifies(data,wanted));
  const links=observed.leaves.filter(leaf=>leaf.linked).map(leaf=>({source_column:leaf.linked.name,target_field:leaf.name}));
  stage='completion';
  await next('DoneWizard');
  return {verified:true,cleanup_complete:true,effect_possible:effect,configuration:{node_context:owner,object_id,links}};
 }catch{
  const state=await read('state').catch(()=>null);
  if(['login','lost','clear','error'].includes(state?.dialog)){
   const deadline=state.dialog==='error'?(diagnosticDeadline??diagnosticEnd()):task.deadline;
   await click('modal',{kind:state.dialog,cancel:true},undefined,deadline).catch(()=>{});
  }
  return {verified:false,cleanup_complete:false,effect_possible:effect,error:'Warehouse export: '+(reason??'could not verify '+stage)};
 }
}
