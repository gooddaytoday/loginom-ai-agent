import {readPreparedNodeContext} from './node-context.mjs';

export const makeSoapWizardCode=task=>`async page=>(${soapWizardCapability.toString()})(page,${JSON.stringify(task)},${readPreparedNodeContext.toString()})`;

export async function soapWizardCapability(page,task,readContext){
 const need=(condition,message)=>{if(!condition)throw Error('SOAP request: '+message);};
 const binding={document_id:task.document_id,workflow_ref:task.workflow_ref,node:task.node};
 const root=task.workflow_ref.prefix+';WizrdMCF';
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const visible=async tid=>await find(tid).count()===1&&await find(tid).isVisible();
 const remaining=()=>{const ms=task.deadline-Date.now();need(ms>0,'operation deadline exceeded');return ms;};
 let step='wizard ownership',effect=false;
 const guard=async()=>{
  remaining();
  const context=await readContext(page,binding);
  need(context.verified&&context.surface==='wizard'&&context.node_id===task.node.node_id&&context.document_id===task.document_id
   &&context.workflow_id===task.workflow_ref.workflow_id,'owned SOAP wizard changed');
  need(await page.evaluate(task=>location.origin===task.origin&&bg.app.Version===task.build,task),'target changed');
  return context;
 };
 const wait=async(label,read)=>{
  step=label;
  while(remaining()>0){
   await guard();
   const value=await read();
   if(value)return value;
   await page.waitForTimeout(Math.min(80,remaining()));
  }
 };
 const quiet=()=>wait('active SOAP wizard idle',()=>page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').evaluateAll((blockers,root)=>blockers.every(mask=>{
  const owner=mask.parentElement,control=owner&&Ext.getCmp(owner.id);
  if(!mask.matches('.x-mask')||control?.el?.dom!==owner||control.disabled!==true)return false;
  const tid=owner.getAttribute('data-tid'),xtype=control.getXType();
  return (tid===root+';TuneDataSourceInputPortWizard;colTargetDelete'&&xtype==='actioncolumn')
   // The disconnected service tree has a disabled-state mask. Connect is outside it.
   ||(tid===root+';RequestMethodWizard;trpServices'&&xtype==='treepanel'&&getComputedStyle(mask).pointerEvents==='none');
 }),root));
 const point=async tid=>{
  need(await visible(tid),'missing or ambiguous control '+tid);
  return find(tid).evaluate(e=>{
   const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
   if(!r.width||!r.height||!hit||!(e===hit||e.contains(hit))||e.closest('.x-item-disabled,.x-btn-disabled'))throw Error('SOAP control is not reachable '+e.getAttribute('data-tid'));
   return {x,y};
  });
 };
 const click=async(tid,double=false)=>{
  await quiet();await guard();
  need(await visible(tid),'missing or ambiguous control '+tid);
  await find(tid).scrollIntoViewIfNeeded({timeout:remaining()});
  await guard();
  const p=await point(tid);
  effect=true;
  await page.mouse[double?'dblclick':'click'](p.x,p.y);
 };
 const fill=async(tid,value)=>{
  await quiet();await guard();await point(tid);
  const input=find(tid).locator('input');
  need(await input.count()===1&&await input.isEditable(),'owned SOAP editor is not editable '+tid);
  effect=true;
  await input.fill(value,{timeout:remaining()});
  await guard();await input.press('Tab',{timeout:remaining()});
 };
 const pageName=()=>find(root).evaluate(e=>{
  const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
  const active=c.FCardLayout?.getActiveItem()?.el?.dom,tid=active?.getAttribute('data-tid');
  if(c.FView?.el?.dom!==e||!active||!e.contains(active)||!tid?.startsWith(e.getAttribute('data-tid')+';'))throw Error('Native SOAP wizard page is unbound');
  return tid.slice(e.getAttribute('data-tid').length+1);
 });
 const wizardError=async()=>{
  await click(root+';btnError');
  const dialog=await wait('SOAP wizard error dialog',()=>page.evaluate(()=>{
   const windows=[...document.querySelectorAll('.x-window')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
   if(!windows.length)return null;
   const window=windows[0],native=Ext.getCmp(window.id);
   const controls=[...window.querySelectorAll('[data-tid$=";tlb;ok"]')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
   const control=controls[0],button=control&&Ext.getCmp(control.id),tid=control?.getAttribute('data-tid');
   if(windows.length!==1||native?.el?.dom!==window||controls.length!==1||button?.el?.dom!==control
    ||!/^(?:msgbox)(?:-\d+)?;tlb;ok$/.test(tid??''))throw Error('SOAP wizard error dialog is unbound');
   const details=window.querySelector('[data-tid$=";MessagesView"]');
   return {tid,text:(details?.textContent?.trim()||native.msg?.el?.dom?.textContent?.trim()||'').slice(0,350)};
  }));
  await guard();
  const p=await point(dialog.tid);
  await page.mouse.click(p.x,p.y);
  await quiet();
  return dialog.text;
 };
 const advance=async next=>{
  const before=await pageName();
  await click(root+';btnNext');
  await wait('wizard advance to '+next,async()=>{
   const name=await pageName();
   if(name!==before){need(name===next,'unexpected SOAP wizard page '+name);return true;}
   if(await visible(root+';btnError')){
    const reason=await wizardError();
    throw Error('Loginom rejected '+before+(reason?': '+reason:''));
   }
   return false;
  });
  await quiet();
 };
 const pageRoot=name=>root+';'+name;
 const tree=(name,column)=>find(pageRoot(name)).evaluate((view,{name,column})=>{
  const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
  const active=c.FCardLayout.getActiveItem().el.dom,base=view.getAttribute('data-tid')+';';
  if(!active.contains(view)||!view.getAttribute('data-tid').endsWith(';'+name))throw Error('SOAP tree belongs to a different wizard page');
  const normalize=s=>s?.trim().replace(/\s+/g,' ');
  const items=[...view.querySelectorAll('[data-tid^='+JSON.stringify(base+column+'_')+']')]
   .filter(e=>e.getAttribute('data-tid').slice((base+column+'_').length).split(';').length===1&&e.checkVisibility({checkVisibilityCSS:true}));
  if(items.length>256)throw Error('SOAP tree exceeds observable row bound');
  return items.map(e=>{
   const tid=e.getAttribute('data-tid'),path=tid.slice((base+column+'_').length).split('>');
   const row=e.closest('[data-recordid]')??e.closest('.x-grid-item,.x-grid-row');
   if(!row||!view.contains(row))throw Error('SOAP tree row identity is unavailable');
   const children=[...row.querySelectorAll('[data-tid]')],part=(suffix)=>children.find(c=>c.getAttribute('data-tid').endsWith(';'+suffix));
   const expander=part('TreeExpander'),checkbox=part('TreeCheckbox'),text=part('TreeText');
   const grid=e.closest('.x-grid-view,.x-tree-view'),treeView=grid?.id&&Ext.getCmp(grid.id);
   const record=treeView?.el?.dom===grid?treeView.getRecord?.(row):null;
   const state=checkbox??e;
   const checkedState='.x-tree-checkbox-checked,.x-form-cb-checked,.x-grid-checkcolumn-checked,[aria-checked="true"],:checked';
   const checked=record?.data?.checked===true||state.matches(checkedState)||!!state.querySelector(checkedState);
   const leaf=typeof record?.data?.leaf==='boolean'?record.data.leaf:!expander||!expander.classList.contains('x-tree-expander');
   const expanded=record?.data?.expanded===true||!!expander?.closest('.x-grid-tree-node-expanded,[aria-expanded="true"]');
   const collapsed=!!expander&&!leaf&&!expanded&&expander.checkVisibility({checkVisibilityCSS:true});
   const protocols=[];
   for(let current=record,level=0;current&&level<8;current=current.parentNode,level++){
    for(const [key,value] of Object.entries(current.data??{}))if(/^(?:soapVersion|protocol|bindingType)$/i.test(key)&&typeof value==='string')protocols.push(value);
   }
   let link;
   const caption=normalize(e.textContent);
   if(column==='colRequestLink'){
    const index=treeView?.getHeaderByCell?.(e)?.dataIndex;
    const data=record?.data;
    const bound=index&&data&&Object.hasOwn(data,index)?data[index]:undefined;
    // Loginom uses ColumnIndex -1 for unbound inputs, including optional repeat indices.
    if((index==='ColumnIndex'&&bound===-1)||e.querySelector('.bg-cell-null-value')||bound===null||bound==='')link=null;
    else if(typeof bound==='string'||Number.isInteger(bound)&&bound>=0)link=bound;
    else if(bound&&typeof (bound.data?.Name??bound.Name)==='string')link=bound.data?.Name??bound.Name;
   }
   return {tid,path,text:caption,link,leaf,checked,
    checkbox:checkbox?.getAttribute('data-tid'),expander:collapsed?expander.getAttribute('data-tid'):null,
    hint:normalize(e.getAttribute('data-qtip')??text?.getAttribute('data-qtip'))??'',protocols};
  });
 },{name,column});
 const parts=path=>path.filter(segment=>!/^\d+$/.test(segment));
 const undecorated=name=>name.replace(/-\d+$/,'');
 const sameName=(observed,requested)=>observed===requested||undecorated(observed)===requested;
 const matches=(row,path)=>{
  const native=parts(row.path),requested=path.split('>');
  const tail=native.slice(-requested.length);
  return tail.length===requested.length&&tail.every((v,i)=>sameName(v,requested[i]));
 };
 const expand=async(name,column)=>{
  const opened=new Set();
  let rows=await tree(name,column);
  for(let branch=rows.find(row=>row.expander);branch;branch=rows.find(row=>row.expander)){
   need(opened.size<40&&!opened.has(branch.expander),'SOAP tree expansion exceeded its bound');
   opened.add(branch.expander);
   await click(branch.expander);
   rows=await wait('SOAP branch expanded',async()=>{
    const next=await tree(name,column);
    return next.some(r=>r.expander===branch.expander)?null:next;
   });
  }
  return rows;
 };
 const requireLeaves=(rows,paths)=>paths.map(path=>{
  const selected=rows.filter(row=>row.leaf&&matches(row,path));
  need(selected.length===1,'WSDL leaf path is missing or ambiguous: '+path);
  return selected[0];
 });
 const selectFields=async(name,requested)=>{
  let rows=await expand(name,'colTreeNode');
  const leaves=()=>rows.filter(row=>row.leaf&&row.checkbox);
  if(requested!==undefined){
   const intended=new Set(requireLeaves(leaves(),requested).map(row=>row.tid));
   for(const row of leaves()){
    const wanted=intended.has(row.tid);
    const current=(await tree(name,'colTreeNode')).find(r=>r.tid===row.tid);
    need(current?.checkbox===row.checkbox,'WSDL leaf changed before selection');
    if(current.checked===wanted)continue;
    await click(row.checkbox);
    await wait('SOAP field selection',async()=>(await tree(name,'colTreeNode')).find(r=>r.tid===row.tid)?.checked===wanted);
   }
   rows=await tree(name,'colTreeNode');
   need(same(leaves().filter(row=>row.checked).map(row=>row.tid),[...intended].sort((a,b)=>rows.findIndex(r=>r.tid===a)-rows.findIndex(r=>r.tid===b))),'selected SOAP leaves differ');
  }
  return leaves().filter(row=>row.checked).map(row=>parts(row.path).join('>'));
 };
 const value=tid=>find(tid).locator('input').inputValue({timeout:Math.min(5000,remaining())});
 const fieldOption=async(tid,field,{commitCell=false,byCaption=false}={})=>{
  const inputLabel=byCaption?undefined:task.input_schema?.find(column=>column.name===field)?.label;
  const read=pick=>find(tid).evaluate((e,{field,pick,byCaption,inputLabel})=>{
   const combo=e.id&&Ext.getCmp(e.id),store=combo?.getStore?.();
   if(combo?.el?.dom!==e||!store)throw Error('SOAP field editor is unbound');
   if(store.isLoaded?.()!==true||store.isLoading?.())return null;
   const records=store.getRange(),name=record=>{
    if(byCaption)return record.get(combo.displayField);
    const data=record.data, value=data[combo.valueField];
    return data.Name??data.FieldName??data.ColumnName??value?.Name??value;
   };
   const available=records.map(name).filter(n=>typeof n==='string');
   const exact=records.filter(record=>name(record)===field);
   const matches=exact.length||!inputLabel?exact:records.filter(record=>record.get(combo.displayField)===inputLabel);
   if(matches.length!==1)throw Error((matches.length?'ambiguous':'unknown')+' SOAP '+(byCaption?'option':'input field')+' '+field+'; available fields: '+[...new Set(available)].slice(0,32).join(', '));
   const record=matches[0],label=record.get(combo.displayField);
   if(typeof label!=='string')throw Error('SOAP field caption is unavailable');
   const selected=combo.getSelection?.()===record||(byCaption&&combo.inputEl?.dom?.value===label);
   const picker=combo.picker,root=picker?.el?.dom;
   const expanded=combo.isExpanded===true,shown=root?.checkVisibility({checkVisibilityCSS:true})===true;
   if(!pick)return {name:byCaption?name(record):field,label,selected,open:expanded||shown};
   if(!expanded||!shown)return null;
   const row=picker.getNode(record),choice=row?.getAttribute('data-tid');
   if(!row||!root.contains(row)||picker.getRecord(row)!==record||!choice)throw Error('SOAP picker row is unbound for '+field);
   return {choice,label};
  },{field,pick,byCaption,inputLabel});
  await quiet();
  const before=await wait('SOAP field store',()=>read(false));
  if(!before.selected){
   if(!before.open)await click(await visible(tid+';trg_picker')?tid+';trg_picker':tid);
   await quiet();
   const {choice}=await wait('SOAP field picker '+field,()=>read(true));
   await click(choice);
  }
  if(commitCell){
   if(await visible(tid))await find(tid).locator('input').press('Tab',{timeout:remaining()});
  }else await wait('SOAP field selection '+field,async()=> (await read(false))?.selected);
  return before;
 };
 const configureAdvanced=async extra=>{
  const control=key=>extra+';'+key+';ValueControl';
  const read=async(key,expectedOption)=>{
   await guard();
   step='SOAP advanced '+key;
   return find(control(key)).evaluate((element,{extra,expectedOption})=>{
    const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
    const active=controller.FCardLayout.getActiveItem().el.dom,field=element.id&&Ext.getCmp(element.id);
    const input=field?.inputEl?.dom;
    if(active.getAttribute('data-tid')!==extra||!active.contains(element)||field?.el?.dom!==element||
     !input||!element.contains(input)||typeof field.getValue!=='function')throw Error('SOAP advanced control is unbound');
    const value=field.getValue();
    if(value!=null&&!['boolean','number','string'].includes(typeof value))throw Error('SOAP advanced value is not a literal');
    const raw=input.value;
    if(expectedOption===undefined)return {value:value??null,raw};
    const matches=record=>[record.get(field.valueField),record.get(field.displayField)]
     .some(option=>typeof option==='string'&&option.replace(/\u00a0/g,' ')===expectedOption);
    const selection=field.getSelection?.();
    if(selection&&matches(selection)){
     const id=selection.get(field.valueField),caption=selection.get(field.displayField);
     return {selected:true,option:typeof id==='string'?id:caption,caption};
    }
    const picker=field.isExpanded?field.getPicker():null;
    if(!picker)return null;
    const store=field.getStore();
    if(store.isLoading?.()||store.isLoaded?.()===false)return null;
    const records=store.getRange(),candidates=records.filter(matches);
    if(candidates.length!==1)throw Error(candidates.length?'SOAP option matches multiple native records':
     'Unknown SOAP option '+expectedOption+'; available options: '+records.slice(0,20).map(record=>record.get(field.displayField)).join(', '));
    const row=picker.getNode(candidates[0]);
    const tid=row?.getAttribute('data-tid');
    if(row&&(!tid||!picker.el.dom.contains(row)||picker.getRecord(row)!==candidates[0]))
     throw Error('SOAP option row is unbound');
    return {tid:tid??null};
   },{extra,expectedOption});
  };
  const setFlag=async(key,wanted)=>{
   const current=await read(key);
   need(typeof current.value==='boolean',key+' must be a checkbox');
   if(current.value===wanted)return current.value;
   await click(control(key)+';DisplayEl');
   const observed=await wait(key+' readback',async()=>{
    const state=await read(key);
    return state.value===wanted?state:null;
   });
   return observed.value;
  };
  const setValue=async(key,text,accept)=>{
   const current=await read(key);
   if(accept(current))return current;
   await fill(control(key),text);
   return wait(key+' readback',async()=>{
    const state=await read(key);
    return accept(state)?state:null;
   });
  };
  const setOption=async(key,wanted)=>{
   const current=await read(key,wanted);
   if(current?.selected)return current;
   if(!current)await click(control(key)+';trg_picker');
   const choice=await wait(key+' option',async()=>(await read(key,wanted))?.tid);
   await click(choice);
   return wait(key+' selection',async()=>{
    const state=await read(key,wanted);
    return state?.selected?state:null;
   });
  };
  const configureFile=async(request,activeMode,inactiveMode,pathKey,flagKey,fieldKey)=>{
   const enabled=await setFlag(flagKey,request.mode===activeMode);
   if(!enabled)return {mode:inactiveMode};
   const path=request[pathKey];
   const actual=await setValue(fieldKey,path,state=>state.value===path);
   return {mode:activeMode,[pathKey]:actual.value};
  };
  const configuration={};
  if(task.response){
   const settings=task.response,response={};
   if(settings.label_separator!==undefined&&settings.composite_labels!==true){
    need((await read('pedCompositeColumnDisplayNames')).value===true,'label_separator requires enabled composite labels');
   }
   for(const [key,checkbox] of [
    ['repeat_parent_values','pedRepeatUniqueValues'],
    ['composite_names','pedCompositeColumnNames'],
    ['composite_labels','pedCompositeColumnDisplayNames'],
   ]){
    if(settings[key]!==undefined)response[key]=await setFlag(checkbox,settings[key]);
   }
   if(settings.xsd_validation!==undefined){
    response.xsd_validation=await setFlag('pedStrictValidation',settings.xsd_validation==='strict')?'strict':'relaxed';
   }
   if(settings.label_separator!==undefined){
    const separators={dot:'.',pipe:'|',space:' ',hyphen:'-',underscore:'_'};
    const observed=await setOption('pedCompositeDisplayNameSeparator',separators[settings.label_separator]);
    response.label_separator=Object.keys(separators).find(key=>[observed.option,observed.caption]
     .some(value=>typeof value==='string'&&value.replace(/\u00a0/g,' ')===separators[key]));
    need(response.label_separator,'native SOAP label separator is unavailable');
   }
   if(settings.default_time_zone?.mode==='named'){
    const observed=await setOption('pedTimeZone',settings.default_time_zone.zone_id);
    need(typeof observed.option==='string'&&observed.option,'native SOAP timezone identity is unavailable');
    response.default_time_zone={mode:'named',zone_id:observed.option};
   }else if(settings.default_time_zone){
    await setValue('pedTimeZone','',state=>state.raw===''&&(state.value===null||state.value===''));
    response.default_time_zone={mode:'unset'};
   }
   configuration.response=response;
  }
  if(task.diagnostics){
   const settings=task.diagnostics,diagnostics={};
   for(const [key,checkbox] of [['produce_error_descriptions','pedProduceErrorDescs'],['produce_raw_output','pedProduceRawOutput']]){
    if(settings[key]!==undefined)diagnostics[key]=await setFlag(checkbox,settings[key]);
   }
   if(settings.overall_timeout?.mode==='seconds'){
    const seconds=settings.overall_timeout.seconds;
    const actual=await setValue('pedTimeout',String(seconds),state=>state.raw!==''&&Number(state.value)===seconds);
    diagnostics.overall_timeout={mode:'seconds',seconds:Number(actual.value)};
   }else if(settings.overall_timeout){
    await setValue('pedTimeout','',state=>state.raw===''&&(state.value===null||state.value===''));
    diagnostics.overall_timeout={mode:'default'};
   }
   if(settings.simulation){
    diagnostics.simulation=await configureFile(settings.simulation,'file','live','file_path','pedUseResponseStub','pedResponseStub');
   }
   if(settings.request_dump){
    diagnostics.request_dump=await configureFile(settings.request_dump,'directory','disabled','directory_path','pedDumpRequest','pedDumpRequestFolder');
   }
   configuration.diagnostics=diagnostics;
  }
  return configuration;
 };
 try{
  await guard();
  const initial=await pageName();
  if(initial==='TuneDataSourceInputPortWizard')await advance('RequestMethodWizard');
  else need(initial==='RequestMethodWizard','unexpected first SOAP wizard page '+initial);
  const methodPage='RequestMethodWizard',connect=pageRoot(methodPage)+';btnConnect';
  await quiet();
  if(await visible(connect)&&await find(connect).isEnabled()){
   const button=await find(connect).innerText();
   if(button.trim()==='Подключить')await click(connect);
  }
  await wait('connected WSDL method tree',async()=>{
   if(await visible(connect)&&(await find(connect).innerText()).trim()!=='Подключено')return false;
   return (await tree(methodPage,'colChecker')).length>0;
  });
  const {service,port,binding:wsdlBinding,name}=task.operation;
  const methodPath=row=>{
   const path=[...row.path];
   path[path.length-1]=path.at(-1).replace(/\((?:inputoutput|input\s*,\s*output|input|output)\)(?=(?:-\d+)?$)/i,'');
   return path;
  };
  const methodRows=await expand(methodPage,'colChecker');
  const bindings=new Map();
  for(const row of methodRows){
   const path=parts(row.path).slice(0,-1),names=path.slice(-3);
   if(!row.leaf||names.length!==3||!sameName(names[0],service)||!sameName(names[1],port))continue;
   const key=JSON.stringify(path);
   if(!bindings.has(key))bindings.set(key,{path,name:names[2],methods:[]});
   bindings.get(key).methods.push(row);
  }
  const available=[...bindings.values()],metadata=await tree(methodPage,'colInfo');
  const availableNames=available.slice(0,12).map(binding=>binding.name).join(', ')||'(none)';
  const bindingVersion=binding=>{
   const info=metadata.filter(row=>same(parts(row.path),binding.path));
   need(info.length<=1,'WSDL binding information is ambiguous; available bindings: '+availableNames);
   const hints=[...binding.methods.flatMap(row=>[row.hint,...row.protocols]),...info.flatMap(row=>[row.text,row.hint,...row.protocols])]
    .map(hint=>hint.replace(/\bhttps?:\/\/[^\s]+/gi,''));
   const versions=[...new Set(hints.flatMap(hint=>[...hint.matchAll(/(?:\bSOAP\s*|^)1[._ ]?([12])\b/gi)].map(match=>match[1])))];
   need(versions.length<=1,'WSDL binding version is ambiguous; available bindings: '+availableNames);
   return versions.length?'soap_1_'+versions[0]:undefined;
  };
  const wantedVersion=task.operation.soap_version??'soap_1_1';
  let candidates,bindingName=wsdlBinding;
  if(bindingName===undefined){
   // The wizard may omit metadata for the default SOAP 1.1 variant.
   candidates=available.filter(binding=>(bindingVersion(binding)??'soap_1_1')===wantedVersion);
  }else{
   candidates=available.filter(binding=>sameName(binding.name,bindingName));
   // Loginom can show the port name at the binding level. Recognize the
   // conventional WSDL "<name>Binding" spelling within this port only.
   if(!candidates.length&&bindingName.endsWith('Binding')){
    bindingName=bindingName.slice(0,-'Binding'.length);
    candidates=available.filter(binding=>sameName(binding.name,bindingName));
   }
  }
  need(candidates.length===1,'WSDL binding is missing or ambiguous: '+[service,port,wsdlBinding??'(omitted)'].join('>')+'; available bindings: '+availableNames);
  const selectedBinding=candidates[0];
  bindingName??=selectedBinding.name;
  const operationPath=[service,port,bindingName,name].join('>');
  const matchesOperation=row=>row.leaf&&matches({path:methodPath(row)},operationPath);
  const methods=selectedBinding.methods.filter(matchesOperation);
  need(methods.length===1,'WSDL operation is missing or ambiguous: '+operationPath+'; visible paths: '+methodRows.slice(0,12).map(r=>parts(r.path).join('>')).join(', '));
  const method=methods[0];
  const soap_version=bindingVersion(selectedBinding);
  need((soap_version??'soap_1_1')===wantedVersion,
   'WSDL binding version differs or is unavailable for '+operationPath+'; requested '+wantedVersion+(soap_version?', observed '+soap_version:''));
  if(!method.checked)await click(method.checkbox??method.tid);
  const selectedMethod=await wait('selected WSDL operation',async()=>{
   const selected=(await tree(methodPage,'colChecker')).filter(row=>row.checked&&row.leaf);
   return selected.length===1&&matchesOperation(selected[0])?selected[0]:null;
  });
  const operationKeys=['service','port','binding','name'];
  const requestedPath=[service,port,bindingName,name];
  const observedOperation=Object.fromEntries(parts(methodPath(selectedMethod)).slice(-4).map((part,i)=>
   [operationKeys[i],part===requestedPath[i]?part:undecorated(part)]));
  await advance('WSDLRequestWizard');
  const requestPage='WSDLRequestWizard';
  const readInputLinks=()=>tree(requestPage,'colRequestLink');
  let inputRows=await expand(requestPage,'colRequestLink');
  const bound=row=>row.leaf&&row.link!=null;
  const observedFields=new Map();
  const fieldOf=row=>{
   if(!bound(row))return null;
   const captured=observedFields.get(row.tid);
   if(captured&&(row.link===captured.name||row.text===captured.label||row.text===captured.name))return captured.name;
   const fields=task.input_schema??[],value=typeof row.link==='string'?row.link:row.text;
   const exact=fields.find(f=>f.name===value);
   const labels=fields.filter(f=>f.label===value||f.label===row.text);
   return exact?.name??(labels.length===1?labels[0].name:null);
  };
  const mapping=requireLeaves(inputRows,task.input_mapping.map(m=>m.path));
  const intended=new Map(mapping.map((row,i)=>[row.tid,task.input_mapping[i].field]));
  // A link on a parameter the request no longer lists can only go with all of
  // them; the requested ones are bound again below.
  if(inputRows.some(row=>bound(row)&&!intended.has(row.tid))){
   await click(pageRoot(requestPage)+';btnLinksDel');
   // Settled once empty, or unchanged twice: a link the button keeps is refused below.
   let seen;
   inputRows=await wait('deleted SOAP input links',async()=>{
    const rows=await readInputLinks(),links=JSON.stringify(rows.filter(bound).map(row=>row.tid)),settled=links==='[]'||links===seen;
    seen=links;return settled?rows:null;
   });
  }
  for(const row of inputRows.filter(row=>row.leaf)){
   const field=intended.get(row.tid);
   if(!field){need(!bound(row),'a saved link remains on '+parts(row.path).join('>')+'; replace this node');continue;}
   if(fieldOf(row)===field)continue;
   await click(row.tid,true);
   const editor=await wait('bound SOAP field editor',()=>find(pageRoot(requestPage)).evaluate(view=>{
    const editors=[...view.querySelectorAll('[data-tid*=";celleditor;"]')].filter(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.querySelector('input'));
    const controls=editors.filter(e=>{const c=e.id&&Ext.getCmp(e.id);return c?.el?.dom===e&&c.getStore?.();});
    return controls.length===1?controls[0].getAttribute('data-tid'):null;
   }));
   const observed=await fieldOption(editor,field,{commitCell:true});
   observedFields.set(row.tid,observed);
   inputRows=await wait('SOAP input mapping readback',async()=>{
    const next=await readInputLinks();
    const current=next.find(r=>r.tid===row.tid);
    return current&&fieldOf(current)===field?next:null;
   });
  }
  const timezoneNames={omit:'Не указывать',omit_date:'Не указывать для Даты',always:'Указывать всегда'};
  const timezoneTid=await find(pageRoot(requestPage)).evaluate((view,names)=>{
   const found=[...view.querySelectorAll('[data-tid]')].filter(e=>{
    const c=e.id&&Ext.getCmp(e.id);
    return c?.el?.dom===e&&c.inputEl?.dom&&e.checkVisibility({checkVisibilityCSS:true})
     &&(names.includes(c.inputEl.dom.value)||/Наличие временной зоны/i.test(c.fieldLabel??''));
   });
   if(found.length>1)throw Error('SOAP request timezone control is ambiguous');
   return found[0]?.getAttribute('data-tid')??null;
  },Object.values(timezoneNames));
  if(task.request.timezone){need(timezoneTid,'SOAP request timezone control is unavailable');await fieldOption(timezoneTid,timezoneNames[task.request.timezone],{byCaption:true});}
  const shownTimezone=timezoneTid?await value(timezoneTid):null;
  const timezonePolicy=Object.keys(timezoneNames).find(key=>timezoneNames[key]===shownTimezone);
  await advance('OperationOutputWizard');
  const output_fields=await selectFields('OperationOutputWizard',task.output_fields);
  await advance('OperationFaultsWizard');
  const fault_fields=await selectFields('OperationFaultsWizard',task.fault_fields);
  await advance('WSDLCustomHeadersWizard');
  const headersPage=pageRoot('WSDLCustomHeadersWizard');
  const readHeaders=()=>find(headersPage).evaluate(e=>{
   const base=e.getAttribute('data-tid')+';';
   const grid=e.querySelector('[data-tid='+JSON.stringify(base+'grdCustomHeaders;tbl')+']');
   if(!grid)throw Error('SOAP HTTP header grid is unavailable');
   const controls=[...grid.querySelectorAll('[data-tid]')],scoped=(key,suffix)=>controls.filter(x=>x.getAttribute('data-tid').startsWith(base+key)&&x.getAttribute('data-tid').endsWith(suffix));
   const names=scoped('colName',';ValueControl'),values=scoped('colHeaderValue',';ValueControl'),deletes=controls.filter(x=>x.getAttribute('data-tid').startsWith(base+'colDelete_'));
   if(names.length!==values.length||names.length!==deletes.length||names.length>32)throw Error('SOAP header rows are unbound');
   const field=x=>{
    const c=x.id&&Ext.getCmp(x.id),input=c?.inputEl?.dom;
    if(c?.el?.dom!==x||!input||!x.contains(input)||!input.checkVisibility({checkVisibilityCSS:true}))throw Error('SOAP header must be a literal');
    return {tid:x.getAttribute('data-tid'),value:c.getValue()};
   };
   return names.map((x,i)=>({name:field(x),value:field(values[i]),remove:deletes[i].getAttribute('data-tid')}));
  });
  let headers;
  if(task.headers!==undefined){
   let rows=await readHeaders();
   const snapshot=()=>rows.map(r=>({name:r.name.value,value:r.value.value}));
   if(!same(snapshot(),task.headers)){
    while(rows.length){
     const count=rows.length;
     await click(rows[0].remove);
     rows=await wait('SOAP header removed',async()=>{const next=await readHeaders();return next.length===count-1?next:null;});
    }
    for(const header of task.headers){
     const count=rows.length;
     await click(headersPage+';btnAddHeader');
     rows=await wait('SOAP header added',async()=>{const next=await readHeaders();return next.length===count+1?next:null;});
     await fill(rows.at(-1).name.tid,header.name);await fill(rows.at(-1).value.tid,header.value);
     rows=await wait('SOAP header readback',async()=>{
      const next=await readHeaders(),last=next.at(-1);
      return last?.name.value===header.name&&last.value.value===header.value?next:null;
     });
    }
   }
   headers=snapshot();need(same(headers,task.headers),'SOAP HTTP header values differ');
  }
  await advance('AdditionalParamsWizard');
  const extra=pageRoot('AdditionalParamsWizard'),group=task.request.kind==='group_by_id';
  const selected=radio=>find(radio).evaluate(e=>{
   const c=e.id&&Ext.getCmp(e.id);
   if(c?.el?.dom!==e||typeof c.checked!=='boolean')throw Error('SOAP request mode is unbound');
   return c.checked;
  });
  const simple=extra+';rbSimple',complex=extra+';rbComplex',radio=group?complex:simple;
  if(!await selected(radio))await click(radio+';DisplayEl');
  await wait('SOAP request mode',()=>selected(radio));
  const observedGroup=await selected(complex);
  need(observedGroup===group&&await selected(simple)!==observedGroup,'native SOAP request mode differs');
  const request={kind:observedGroup?'group_by_id':task.request.kind==='no_input'&&!inputRows.some(bound)?'no_input':'per_row',...(timezonePolicy?{timezone:timezonePolicy}:{})};
  if(group){
   const groupField=extra+';cbxField';
   request.group_field=(await fieldOption(groupField,task.request.group_field)).name;
  }
  const advanced=await configureAdvanced(extra);
  await advance('DoneWizard');
  const details={};
  if(task.comment!==undefined){
   const tid=pageRoot('DoneWizard')+';MarkdownEditor;txtEdit',selector='[data-tid='+JSON.stringify(tid)+']';
   const editor=page.locator('textarea'+selector+','+selector+' textarea');
   await wait('owned SOAP node comment',async()=>await editor.count()===1&&await editor.isEditable());
   const comment=task.comment.replace(/\r\n?/g,'\n');
   if(await editor.inputValue({timeout:remaining()})!==comment){
    await guard();effect=true;await editor.fill(comment,{timeout:remaining()});
    await guard();await editor.press('Tab',{timeout:remaining()});
   }
   await wait('SOAP node comment readback',async()=>await editor.inputValue({timeout:remaining()})===comment);
   details.comment=await editor.inputValue({timeout:remaining()});
  }
  if(task.log_row_count!==undefined){
   const tid=pageRoot('DoneWizard')+';cbxLogRowCount';
   const flag=async()=>await visible(tid)?find(tid).evaluate(e=>e.classList.contains('x-form-cb-checked')):null;
   const before=await wait('owned SOAP row logging option',async()=>{const value=await flag();return value===null?null:{value};});
   if(before.value!==task.log_row_count)await click(tid+';DisplayEl');
   await wait('SOAP node row logging readback',async()=>await flag()===task.log_row_count);
   details.log_row_count=await flag();
  }
  const node_context=await guard();
  const input_mapping=inputRows.filter(bound).map(row=>{
   const field=fieldOf(row);
   need(field,'native SOAP input field identity is unavailable: '+parts(row.path).join('>'));
   return {path:parts(row.path).join('>'),field};
  });
  return {verified:true,cleanup_complete:true,effect_possible:effect,node_context,
   configuration:{verified:true,node_context,operation:{...observedOperation,...(soap_version?{soap_version}:{})},request,input_mapping,output_fields,fault_fields,...details,...advanced,...(headers?{headers}:{})}};
 }catch(error){
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:String(error.message).slice(0,630)+' (SOAP wizard: '+step+')'};
 }
}
