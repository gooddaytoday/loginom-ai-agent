import {readPreparedNodeContext} from './node-context.mjs';
import {pollStudioUntil,studioBrowserRuntime} from './studio-ops/shared-browser.mjs';
import {WAREHOUSE_AGGREGATIONS,warehouseFieldKey} from './imports-warehouse-parameters.mjs';

export function resolveWarehouseFields(leaves,requested){
 const seen=new Set();
 return requested.map(field=>{
  const matches=leaves.filter(leaf=>[leaf.name,leaf.path,leaf.label].includes(field.field));
  if(matches.length!==1)throw Error(matches.length?'ambiguous DW field':'DW field not found');
  const [leaf]=matches;
  if(seen.has(leaf.name))throw Error('DW field selected twice');
  seen.add(leaf.name);
  if(Boolean(field.aggregations)!==(leaf.group===5))throw Error('aggregations apply to facts only and are required for each fact');
  return {...leaf,selector:field.field,aggregations:field.aggregations??[]};
 });
}

export function warehouseMappingPlan(fields,requested,columns,key=warehouseFieldKey){
 const sourceNames=fields.flatMap(field=>field.aggregations.length
  ?field.aggregations.map(aggregation=>({field,aggregation,native:aggregation[0].toUpperCase()+aggregation.slice(1)+'_'+field.name}))
  :[{field,native:(field.group===1&&field.process?'S_':'')+field.name}]);
 if(columns.length!==sourceNames.length)throw Error('configured source and output counts differ');
 const rows=sourceNames.map(source=>{
  const matches=columns.filter(column=>column.source===source.native);
  if(matches.length!==1)throw Error('output could not be tied to a selected DW field');
  return {...matches[0],source_field:source.field.name,selector:source.field.selector,aggregation:source.aggregation};
 });
 if(!requested)return rows;
 return requested.map(column=>{
  const row=rows.find(row=>key(row.selector,row.aggregation)===key(column.source_field,column.aggregation));
  if(!row)throw Error('output mapping source is unavailable');
  return {...row,name:column.name,label:column.label};
 });
}

export function makeWarehouseConfigureCode(task){
 return `async page=>(${configureWarehouse})(page,${JSON.stringify(task)},${[
  readPreparedNodeContext,readWarehouseWizard,studioBrowserRuntime,pollStudioUntil,resolveWarehouseFields,warehouseMappingPlan,
  warehouseFieldKey,JSON.stringify(WAREHOUSE_AGGREGATIONS),
 ].map(value=>typeof value==='function'?value.toString():value).join(',')})`;
}

function readWarehouseWizard(task,command,value,runtime){
 if(location.origin!==task.origin||globalThis.bg?.app?.Version!==task.build)throw Error('Warehouse workspace changed');
 const ui=runtime({});
 const root=task.workflow_ref.prefix+';WizrdMCF';
 const forms=['DWObjectWizard','DWImportWizard','ColumnsMappingEngineOutputPortWizard','DoneWizard'];
 const wizard=ui.one(ui.exact(root));
 const page=form=>ui.inside(wizard,root+';'+form);
 const stage=forms.findIndex(form=>page(form));
 const active=page(forms[stage]),base=root+';'+forms[stage];
 const own=tid=>ui.inside(active,tid);
 const component=tid=>ui.native(own(tid));
 const overlays=ui.classifyOverlays({ownedWizard:wizard});
 const onscreen=el=>{
  const bounds=el.getBoundingClientRect();
  return bounds.width>0&&bounds.height>0&&bounds.right>0&&bounds.bottom>0&&bounds.left<innerWidth&&bounds.top<innerHeight;
 };
 const dialogs=overlays.dialogs.filter(onscreen), menus=overlays.menus.filter(onscreen);
 const allowed=new Set(['FactorEditDialog','EditColumnDefForm','DBLoginPromptForm']);
 const dialog=dialogs.length===1 ? dialogs[0] : null;
 const dialogTid=dialog?.getAttribute('data-tid');
 const lostButtons={yes:'Удалить и продолжить',no:'Не удалять и продолжить',cancel:'Отмена'};
 const lostControl=key=>dialog&&ui.one(ui.all('[data-tid]',dialog).filter(el=>
  new RegExp('^msgbox(?:-\\d+)?;tlb;'+key+'$').test(el.getAttribute('data-tid'))&&ui.text(el)===lostButtons[key]));
 const lostBody=dialog?.innerText?.replace(/\s+/g,' ');
 const lost=stage===2&&dialog&&/Обнаружены связи с несуществующими объектами\.\s*Вы хотите удалить все потерянные связи и продолжить\?/.test(lostBody)
  &&Object.keys(lostButtons).every(key=>Boolean(lostControl(key)))&&!menus.length
  &&!ui.classifyOverlays({ownedWizard:wizard,expectedModal:dialog}).blockingMasks.some(onscreen);
 const kind=dialogTid?.split(';').at(-1);
 const ownedDialog=lost?'lost':allowed.has(kind)?kind:null;
 const clean=!menus.length&&!dialogs.length&&!overlays.blockingMasks.some(onscreen);
 const selector=element=>element?.id ? '[id='+JSON.stringify(element.id)+']:visible'
  :element ? '[data-tid='+JSON.stringify(element.getAttribute('data-tid'))+']:visible' : null;
 const grid=name=>{
  const tid=base+';'+name;
  // The source grid remains bound to the mapping page in its default table view.
  const element=ui.one([...(active?.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')??[])]);
  return ui.native(element);
 };
 const records=name=>{
  const store=grid(name)?.getStore?.(), rows=store?.getRange?.();
  return Array.isArray(rows)&&!store.isLoading?.()&&!store.isBufferedStore&&rows.length===store.getCount?.()?rows:null;
 };
 const tree=name=>component(base+';'+name);
 const treeRows=name=>{
  const cmp=tree(name), view=cmp?.getView?.();
  if(!view||cmp.getStore?.()?.isLoading?.())return null;
  return ui.all('[data-tid$=";TreeText"]',cmp.el.dom).flatMap(el=>{
   const row=el.closest('[data-recordid]'), record=row&&view.getRecord?.(row);
   return record?[{el,row,record,tid:el.getAttribute('data-tid')}]:[];
  });
 };
 if(command==='state'){
  const connect=stage===0&&own(base+';btnConnect');
  const connection=stage===0&&component(base+';edtConnection');
  const value=connection?.getValue?.();
  const nativeError=connection?.getActiveError?.()||connection?.el?.dom?.querySelector('[data-errorqtip]')?.getAttribute('data-errorqtip')
   ||connection?.el?.dom?.getAttribute('data-errorqtip');
  const connectionError=/no such file|while trying to open file/i.test(nativeError??'')?'database file unavailable'
   :/password|user name|authentication/i.test(nativeError??'')?'authentication failed'
    :nativeError||ui.inside(wizard,root+';btnError')?'Studio reported a connection error':null;
  return {stage,clean,dialog:ownedDialog,connect:ui.text(connect),connection_error:connectionError,
   connection_present:typeof value==='string'&&value.trim()!==''&&value.trim()!=='Нет подключения'};
 }
 if(command==='dialogControl'&&ownedDialog===value.kind&&dialog){
  if(ownedDialog==='lost')return selector(lostControl(value.control));
  return selector(ui.inside(dialog,dialogTid+';'+value.control));
 }
 if(command==='factor'&&ownedDialog==='FactorEditDialog'){
  const flags=ui.all('[data-tid]',dialog).filter(el=>/^chb(?:-[1-4])?$/.test(el.getAttribute('data-tid').split(';').at(-1)))
   .map(el=>ui.native(el)).filter(cmp=>cmp?.name==='factor');
  return flags.length===5&&flags.every((cmp,i)=>Number(cmp.inputValue)===i)?flags.map(cmp=>cmp.getValue()):null;
 }
 if(!clean||!wizard||!active)return null;
 if(command==='control')return selector((value==='btnNext'||value==='btnPrev')?ui.inside(wizard,root+';'+value):own(base+';'+value));
 if(command==='object'){
  const cmp=tree('trpObjectsTree'), rows=treeRows('trpObjectsTree');
  const branch=rows?.find(row=>row.tid.endsWith(';colTree_0>'+value.group+';TreeText'));
  if(!branch||cmp.getStore?.()?.isLoading?.())return null;
  if(!branch.record.isExpanded())return {expand:selector(ui.one(ui.exact(branch.tid.replace(/;TreeText$/,';TreeExpander'),branch.row)))};
  if(branch.record.isLoading?.())return null;
  const item=ui.one(rows.filter(row=>row.tid.endsWith(';colTree_0>'+value.group+'>'+value.id+';TreeText')));
  const selection=cmp.getSelectionModel?.(), selected=selection?.getSelection?.();
  if(!Array.isArray(selected)||selected.length>1)return null;
  return {item:selector(item?.el),selected:!!item&&selected[0]===item.record,has_selection:selected[0]?.isLeaf()===true};
 }
 if(command==='treeFields'){
  const rows=treeRows('trpMDFields');
  if(!rows)return null;
  const leaves=[],branches=[];
  for(const {record,el,tid,row} of rows){
   const path=/;colMDNode_(.+);TreeText$/.exec(tid)?.[1];
   if(!path)continue;
   if(!record.isLeaf()){
    if(!record.isExpanded())branches.push(selector(ui.one(ui.exact(tid.replace(/;TreeText$/,';TreeExpander'),row))));
    continue;
   }
   const data=record.data, native=data.DWImportModel;
   const name=native?.data?.Name??native?.Name;
   if(typeof name==='string'&&name)
    leaves.push({name,path:path.split('>').slice(1).join('>'),label:ui.text(el),
     group:data.MDGroupType,control:selector(el)});
  }
  return {leaves,branches:branches.filter(Boolean)};
 }
 if(command==='fields'){
  const rows=records('grdFields');
  if(!rows)return null;
  return rows.map(({data})=>({name:data.Name,label:data.DisplayName,checked:data.Checked,order:data.Order,
   mask:data.FuncAggregates,group:data.MDGroupType,filter:data.FilterType,use_variables:data.UseVariables,
   filter_params:Boolean(Array.isArray(data.FilterParams)?data.FilterParams.length:data.FilterParams)}));
 }
 if(command==='mapping'){
  const rows=records('grdTargetColumns'), sources=records('grdSourceColumns');
  if(!rows||!sources)return null;
  return rows.map(record=>({id:String(record.internalId),name:record.data.Name,label:record.data.DisplayName,
   source:sources.includes(record.data.ConnectedRecord)&&record.data.ConnectedRecord.data.ConnectedRecord===record
    ?record.data.ConnectedRecord.data.Name:null,
   type:record.data.DataType,broken:record.data.Broken===true}));
 }
 if(command==='cell'||command==='removeStaleOutput'){
  const [gridName,name,tid]=value;
  const record=ui.one((records(gridName)??[]).filter(row=>row.data.Name===name));
  const view=grid(gridName)?.getView?.(), row=record&&view?.getNode(record);
  if(!row||view.getRecord(row)!==record)return null;
  const element=ui.one(ui.exact(base+';'+tid+name,row)), control=selector(element);
  if(command==='cell')return control;
  const sourceRows=records('grdSourceColumns');
  if(stage!==2||gridName!=='grdTargetColumns'||tid!=='colTargetDelete_'||!sourceRows
   ||record.data.IsDerived||record.data.Broken||sourceRows.includes(record.data.ConnectedRecord))return null;
  const icon=element&&ui.one(ui.all('img[role="button"]',element));
  return icon&&ui.hitPoint(icon)?control+' img[role="button"]:visible':null;
 }
 return null;
}

export async function configureWarehouse(page,t,readNode,inspect,runtime,poll,resolveFields,planMapping,fieldKey,aggregations){
 let stage='object selection',effect=false,refusal,owner;
 const binding={document_id:t.document_id,workflow_ref:t.workflow_ref,node:t.node};
 const fail=reason=>{refusal=reason;throw Error(reason);};
 const remaining=()=>Math.max(1,t.deadline-Date.now());
 const read=async(command,value)=>{
  const current=await readNode(page,binding);
  if(current.verified!==true||current.surface!=='wizard'||current.input_port||current.output_port)throw Error('Owned wizard unavailable');
  owner=current;
  return page.evaluate(`(${inspect})(${JSON.stringify(t)},${JSON.stringify(command)},${JSON.stringify(value??null)},${runtime})`);
 };
 const settle=(command,value,predicate=()=>true)=>poll(page,t.deadline,async()=>{
  const data=await read(command,value);
  return data&&predicate(data)?data:null;
 },{label:command});
 const click=async(command,value,double=false)=>{
  const selector=await settle(command,value), locator=page.locator(selector);
  const method=double?'dblclick':'click', options={timeout:Math.min(5000,remaining())};
  await locator[method]({...options,trial:true});
  if(await read(command,value)!==selector)throw Error('Warehouse control changed');
  effect=true;
  await locator[method](options);
 };
 const direct=async(selector,double=false)=>{
  const locator=page.locator(selector),method=double?'dblclick':'click';
  await locator[method]({trial:true,timeout:Math.min(5000,remaining())});
  if(!(await read('state')).clean||await locator.count()!==1)throw Error('Warehouse control changed');
  effect=true;
  await locator[method]({timeout:Math.min(5000,remaining())});
 };
 const fields=()=>settle('fields');
 const rejectFieldConditions=rows=>{
  if(rows.some(field=>field.filter||field.filter_params||field.use_variables))fail('existing field filters and variables are unsupported');
 };
 const mapping=()=>settle('mapping');
 const cell=(grid,name,tid,double=false)=>click('cell',[grid,name,tid],double);
 const control=key=>click('control',key);
 const dialogControl=(kind,control)=>click('dialogControl',{kind,control});
 const next=()=>control('btnNext');
 const stateFor=stage=>settle('state',null,s=>s.stage===stage&&s.clean);
 const object={group:t.mode==='process'?0:1,id:t.settings.object_id};
 const targetObject=async()=>{
  let target=await settle('object',object);
  if(target.expand){
   await direct(target.expand);
   target=await settle('object',object,value=>!value.expand);
  }
  if(!target.item)fail('DW object was not found in the selected mode');
  return target;
 };
 try{
  const ready=s=>s.stage===0&&(s.connect==='Активировано'&&s.clean || s.connect==='Активировать'&&s.clean || s.dialog==='DBLoginPromptForm');
  let state=await settle('state',null,ready);
  if(!state.connection_present&&state.dialog!=='DBLoginPromptForm')fail('no Firebird connection is available in the wizard');
  if(state.connect==='Активировать'&&state.clean){
   await control('btnConnect');
   state=await settle('state',null,s=>s.stage===0&&(s.connect==='Активировано'&&s.clean||s.connection_error||s.dialog==='DBLoginPromptForm'));
  }
  if(state.dialog==='DBLoginPromptForm')fail('connection requires credentials; activate the Firebird card before retrying');
  if(state.connection_error||state.connect!=='Активировано')fail('Firebird connection did not activate'+(state.connection_error?' ('+state.connection_error+')':''));
  let target=await targetObject();
  if(t.existing&&!target.selected&&target.has_selection){
   // Studio clears grdFields when the object changes. Read the saved draft first.
   stage='existing field conditions';
   await next();
   await stateFor(1);
   rejectFieldConditions(await fields());
   await control('btnPrev');
   await stateFor(0);
   stage='object selection';
   target=await targetObject();
  }
  if(!target.selected)await direct(target.item);
  await settle('object',object,target=>target.selected);
  await next();
  stage='field selection';
  await stateFor(1);
  const firstFields=await fields();
  rejectFieldConditions(firstFields);

  let inventory=await settle('treeFields');
  // Bare technical names must resolve uniquely, including in collapsed branches.
  const expanded=new Set();
  while(inventory.branches.length){
   const branch=inventory.branches.find(item=>!expanded.has(item));
   if(!branch)break;
   if(expanded.size>=100)fail('DW field tree exceeds the supported bound');
   await direct(branch);
   expanded.add(branch);
   inventory=await settle('treeFields',null,value=>!value.branches.includes(branch));
  }
  let selected;
  try{selected=resolveFields(inventory.leaves,t.settings.fields).map(field=>({...field,process:t.mode==='process',
   aggregations:aggregations.filter(aggregation=>field.aggregations.includes(aggregation))}));}
  catch(error){fail(error.message);}
  for(const saved of firstFields.filter(field=>field.checked&&!selected.some(leaf=>leaf.name===field.name))){
   await cell('grdFields',saved.name,'colChecked_');
   await settle('fields',null,rows=>rows.some(row=>row.name===saved.name&&!row.checked));
  }
  for(const field of selected){
   const saved=(await fields()).find(row=>row.name===field.name);
   if(!saved)await direct(field.control,true);
   else if(!saved.checked)await cell('grdFields',field.name,'colChecked_');
   const current=await settle('fields',null,rows=>rows.some(row=>row.name===field.name&&row.checked));
   const observed=current.find(row=>row.name===field.name);
   if(observed.group!==field.group)fail('native field identity changed');
   if(observed.group!==5)continue;
   const wanted=aggregations.map(aggregation=>field.aggregations.includes(aggregation));
   const mask=wanted.reduce((bits,on,index)=>bits+(on?1<<index:0),0);
   if(observed.mask===mask)continue;
   await cell('grdFields',field.name,'colValue_',true);
   const flags=await settle('factor');
   for(const [index,on] of wanted.entries())if(flags[index]!==on)
    await dialogControl('FactorEditDialog','grpFactors;chb'+(index?'-'+index:'')+';DisplayEl');
   await settle('factor',null,flags=>flags.every((value,index)=>value===wanted[index]));
   await dialogControl('FactorEditDialog','btnApply');
   await settle('fields',null,rows=>rows.some(row=>row.name===field.name&&row.mask===mask));
  }

  const order=rows=>rows.filter(row=>row.checked).sort((a,b)=>a.order-b.order);
  let ordered=order(await fields());
  for(const [index,field] of selected.entries()){
   for(let moves=0;ordered[index]?.name!==field.name;moves++){
    if(moves>=80||ordered.findIndex(row=>row.name===field.name)<index)fail('DW field order was not verified');
    const before=JSON.stringify(ordered);
    await cell('grdFields',field.name,'colField_');
    await control('btnUp');
    ordered=order(await settle('fields',null,rows=>JSON.stringify(order(rows))!==before));
   }
  }
  if(ordered.length!==selected.length)fail('DW selected fields differ');
  await next();
  stage='output mapping';
  await stateFor(2);
  let columns=await mapping();
  if(columns.some(column=>column.broken||!column.source)){
   stage='lost output links';
   await next();
   const moved=await settle('state',null,s=>s.dialog==='lost'||s.stage===3);
   if(moved.dialog!=='lost')fail('stale mappings were not identified by Studio');
   await dialogControl('lost','yes');
   const clean=await settle('state',null,s=>s.clean&&(s.stage===2||s.stage===3));
   if(clean.stage===3){await control('btnPrev');await stateFor(2);}
   columns=await mapping();
   stage='stale output removal';
   // Studio removes the lost links but can retain manually edited output
   // definitions. Remove only those unbound rows in this owned mapping draft.
   for(const orphan of columns.filter(column=>!column.source&&!column.broken)){
    const expected=columns.filter(column=>column.id!==orphan.id);
    const target=['grdTargetColumns',orphan.name,'colTargetDelete_'];
    const hover=await settle('cell',target);
    await page.locator(hover).hover({timeout:Math.min(5000,remaining())});
    await click('removeStaleOutput',target);
    columns=await settle('mapping',null,rows=>JSON.stringify(rows)===JSON.stringify(expected));
   }
  }
  stage='output layout';
  const wanted=planMapping(selected,t.settings.output_columns,columns,fieldKey);
  const edit=async(row,name,label)=>{
   await cell('grdTargetColumns',row.name,'colName_',true);
   const set=async(key,value)=>{
    const selector=await settle('dialogControl',{kind:'EditColumnDefForm',control:key});
    const input=page.locator(selector).locator('input:visible');
    if(await input.count()!==1)throw Error('Warehouse mapping editor input unavailable');
    await input.fill(value,{timeout:remaining()});
    await input.press('Tab',{timeout:remaining()});
   };
   await set('edtName',name);
   await set('edtDisplayName',label);
   await dialogControl('EditColumnDefForm','btnApply');
   return settle('mapping',null,rows=>rows.some(value=>value.source===row.source&&value.name===name&&value.label===label));
  };
  // Move conflicting names aside first to support swaps without overwriting a column.
  const reserved=new Set([...columns,...wanted].map(row=>row.name.toLowerCase()));
  for(const [index,row] of wanted.entries()){
   const holder=columns.find(value=>value.source!==row.source&&value.name.toLowerCase()===row.name.toLowerCase());
   if(!holder)continue;
   let name='DockWarehouseColumn'+index;
   while(reserved.has(name.toLowerCase()))name+='_';
   reserved.add(name.toLowerCase());
   columns=await edit(holder,name,holder.label);
  }
  for(const [index,row] of wanted.entries()){
   const current=columns.find(value=>value.source===row.source);
   if(current.name!==row.name||current.label!==row.label)columns=await edit(current,row.name,row.label);
   for(let position=columns.findIndex(value=>value.source===row.source);position>index;position--){
    await cell('grdTargetColumns',row.name,'colName_');
    await control('btnMoveMappingColumnUp');
    columns=await settle('mapping',null,rows=>rows[position-1]?.source===row.source);
   }
  }
  if(columns.length!==wanted.length||!columns.every((row,index)=>['name','label','source','type'].every(key=>row[key]===wanted[index][key])&&!row.broken))
   fail('DW output settings differ');
  await next();
  stage='completion';
  await stateFor(3);
  const types={1:'boolean',2:'datetime',3:'real',4:'integer',5:'string',6:'variant'};
  if(columns.some(column=>!types[column.type]))fail('unknown native DW output type');
  return {verified:true,cleanup_complete:true,effect_possible:effect,configuration:{node_context:owner,mode:t.mode,object_id:object.id,
   fields:ordered.map(row=>({field:row.name,path:selected.find(field=>field.name===row.name).path,
    aggregations:row.group===5?aggregations.filter((_,index)=>row.mask&(1<<index)):[]})),
   output_mapping:{port:0,fields:columns.map(({name,label,type},index)=>({name,label,type:types[type],source_field:wanted[index].source_field,
    ...(wanted[index].aggregation?{aggregation:wanted[index].aggregation}:{})}))}}};
 }catch{
  const state=await read('state').catch(()=>null);
  if(state?.dialog)await dialogControl(state.dialog,state.dialog==='lost'?'cancel':'btnCancel').catch(()=>{});
  return {verified:false,cleanup_complete:false,effect_possible:effect,
   error:'Warehouse import: '+(refusal??'could not verify '+stage)};
 }
}
