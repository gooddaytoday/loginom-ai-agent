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
 let step='wizard ownership',effect=false,nativeError;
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
 const readError=async()=>{
  await click(root+';btnError');
  const dialog=await wait('SOAP wizard error dialog',()=>page.evaluate(()=>{
   const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
   const windows=[...document.querySelectorAll('.x-window')].filter(visible),win=windows[0];
   if(!win)return null;
   const tid=win.getAttribute('data-tid');
   if(windows.length!==1||!/^msgbox(?:-\d+)?$/.test(tid??'')||Ext.getCmp(win.id)?.el?.dom!==win)
    throw Error('SOAP wizard error dialog owner is unavailable');
   const one=suffix=>{
    const matches=win.querySelectorAll('[data-tid='+JSON.stringify(tid+suffix)+']');
    return matches.length===1&&visible(matches[0])?matches[0]:null;
   };
   const message=one(';cnt;cnt;MessagesView')?.innerText.trim(),ok=one(';tlb;ok');
   if(!message||!ok)return null;
   if(Ext.getCmp(ok.id)?.el?.dom!==ok)throw Error('SOAP wizard error dialog button is unbound');
   return {message,ok:ok.getAttribute('data-tid')};
  }));
  nativeError=dialog.message;
  await guard();
  const p=await point(dialog.ok);
  await guard();await page.mouse.click(p.x,p.y);await quiet();
  throw Error(nativeError);
 };
 const advance=async next=>{
  const before=await pageName();
  await click(root+';btnNext');
  await wait('wizard advance to '+next,async()=>{
   const name=await pageName();
   if(name!==before){need(name===next,'unexpected SOAP wizard page '+name);return true;}
   if(await visible(root+';btnError'))await readError();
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
   // The request cell renders "не связано" as a null, distinct from a field with that name.
   const value=column==='colRequestLink'&&e.querySelector('.bg-cell-null-value')?'':normalize(e.textContent);
   return {tid,path,text:value,leaf,checked,
    checkbox:checkbox?.getAttribute('data-tid'),expander:collapsed?expander.getAttribute('data-tid'):null,
    hint:normalize(e.getAttribute('data-qtip')??text?.getAttribute('data-qtip'))??'',protocols};
  });
 },{name,column});
 const parts=path=>path.filter(segment=>!/^\d+$/.test(segment));
 const matches=(row,path)=>{
  const native=parts(row.path),requested=path.split('>');
  const tail=native.slice(-requested.length);
  return tail.length===requested.length&&tail.every((v,i)=>v===requested[i]||v.replace(/-\d+$/,'')===requested[i]);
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
 const option=async (tid,label)=>{
  if(await value(tid)===label)return;
  const picker=await visible(tid+';trg_picker')?tid+';trg_picker':tid;
  await click(picker);
  const choice=tid+';boundlist;'+label;
  await wait('SOAP option '+label,()=>visible(choice));
  await click(choice);
  await wait('SOAP option readback',async()=>await value(tid)===label);
 };
 const fieldOption=async(tid,field,{commitCell=false}={})=>{
  const read=pick=>find(tid).evaluate((e,{field,pick})=>{
   const combo=e.id&&Ext.getCmp(e.id),store=combo?.getStore?.();
   if(combo?.el?.dom!==e||!store)throw Error('SOAP field editor is unbound');
   if(store.isLoaded?.()!==true||store.isLoading?.())return null;
   const records=store.getRange(),name=record=>{
    const data=record.data, value=data[combo.valueField];
    return data.Name??data.FieldName??data.ColumnName??value?.Name??value;
   };
   const available=records.map(name).filter(n=>typeof n==='string');
   const matches=records.filter(record=>name(record)===field);
   if(matches.length!==1)throw Error((matches.length?'ambiguous':'unknown')+' SOAP input field '+field+'; available fields: '+[...new Set(available)].slice(0,32).join(', '));
   const record=matches[0],label=record.get(combo.displayField);
   if(typeof label!=='string')throw Error('SOAP field caption is unavailable');
   const selected=combo.getSelection?.()===record;
   const picker=combo.picker,root=picker?.el?.dom;
   const expanded=combo.isExpanded===true,shown=root?.checkVisibility({checkVisibilityCSS:true})===true;
   if(!pick)return {label,selected,open:expanded||shown};
   if(!expanded||!shown)return null;
   const row=picker.getNode(record),choice=row?.getAttribute('data-tid');
   if(!row||!root.contains(row)||picker.getRecord(row)!==record||!choice)throw Error('SOAP picker row is unbound for '+field);
   return {choice,label};
  },{field,pick});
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
  return before.label;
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
    const picker=field.isExpanded?field.getPicker():null;
    const candidates=picker?field.getStore().getRange().filter(matches):[];
    if(candidates.length>1)throw Error('SOAP option matches multiple native records');
    const row=candidates.length===1?picker.getNode(candidates[0]):null;
    const tid=row?.getAttribute('data-tid');
    if(row&&(!tid||!picker.el.dom.contains(row)||picker.getRecord(row)!==candidates[0]))
     throw Error('SOAP option row is unbound');
    return {selected:!!selection&&matches(selection),tid:tid??null};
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
   if((await read(key,wanted)).selected)return;
   await click(control(key)+';trg_picker');
   const choice=await wait(key+' option',async()=>(await read(key,wanted)).tid);
   await click(choice);
   await wait(key+' selection',async()=>(await read(key,wanted)).selected);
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
    await setOption('pedCompositeDisplayNameSeparator',separators[settings.label_separator]);
    response.label_separator=settings.label_separator;
   }
   if(settings.default_time_zone?.mode==='named'){
    await setOption('pedTimeZone',settings.default_time_zone.zone_id);
    response.default_time_zone={mode:'named',zone_id:settings.default_time_zone.zone_id};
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
  const operationPath=[service,port,wsdlBinding,name].join('>');
  const matchesOperation=row=>{
   if(!row.leaf)return false;
   if(matches(row,operationPath))return true;
   const path=[...row.path];
   path[path.length-1]=path.at(-1).replace(/\((?:input|output|,|\s)*\)(?=(?:-\d+)?$)/i,'');
   return matches({path},operationPath);
  };
  const methodRows=await expand(methodPage,'colChecker');
  const methods=methodRows.filter(matchesOperation);
  need(methods.length===1,'WSDL operation is missing or ambiguous: '+operationPath+'; visible paths: '+methodRows.slice(0,12).map(r=>parts(r.path).join('>')).join(', '));
  const method=methods[0];
  const nativeBinding=parts(method.path).slice(0,-1);
  const metadata=(await tree(methodPage,'colInfo')).filter(row=>same(parts(row.path),nativeBinding));
  need(metadata.length<=1,'WSDL binding information is ambiguous');
  const hints=[method.hint,...method.protocols,...metadata.flatMap(row=>[row.text,row.hint,...row.protocols])];
  const versions=[...new Set(hints.flatMap(hint=>[...hint.matchAll(/(?:\bSOAP\s*|^)1[._ ]?([12])\b/gi)].map(match=>match[1])))];
  need(versions.length<=1,'WSDL binding version is ambiguous');
  const soap_version=versions.length?'soap_1_'+versions[0]:undefined;
  const wantedVersion=task.operation.soap_version??'soap_1_1';
  need((soap_version??'soap_1_1')===wantedVersion,
   'WSDL binding version differs or is unavailable for '+operationPath+'; requested '+wantedVersion+(soap_version?', observed '+soap_version:''));
  if(!method.checked)await click(method.checkbox??method.tid);
  await wait('selected WSDL operation',async()=>(await tree(methodPage,'colChecker')).filter(row=>row.checked&&matchesOperation(row)).length===1);
  await advance('WSDLRequestWizard');
  const requestPage='WSDLRequestWizard';
  const readInputLinks=()=>tree(requestPage,'colRequestLink');
  let inputRows=await expand(requestPage,'colRequestLink');
  const actualInput=rows=>rows.filter(row=>row.leaf&&row.text).map(row=>({path:parts(row.path).join('>'),field:row.text}));
  if(task.request.kind==='no_input'&&actualInput(inputRows).length){
   await click(pageRoot(requestPage)+';btnLinksDel');
   inputRows=await wait('empty SOAP input mapping',async()=>{
    const rows=await readInputLinks();
    return actualInput(rows).length===0?rows:null;
   });
  }
  const mapping=requireLeaves(inputRows,task.input_mapping.map(m=>m.path));
  const intended=new Map(mapping.map((row,i)=>[row.tid,task.input_mapping[i].field]));
  for(const row of inputRows.filter(row=>row.leaf)){
   const field=intended.get(row.tid);
   if(!field){need(!row.text,'clear the saved mapping before omitting '+parts(row.path).join('>'));continue;}
   if(row.text===field)continue;
   await click(row.tid,true);
   const editor=await wait('bound SOAP field editor',()=>find(pageRoot(requestPage)).evaluate(view=>{
    const editors=[...view.querySelectorAll('[data-tid*=";celleditor;"]')].filter(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.querySelector('input'));
    const controls=editors.filter(e=>{const c=e.id&&Ext.getCmp(e.id);return c?.el?.dom===e&&c.getStore?.();});
    return controls.length===1?controls[0].getAttribute('data-tid'):null;
   }));
   const label=await fieldOption(editor,field,{commitCell:true});
   inputRows=await wait('SOAP input mapping readback',async()=>{
    const next=await readInputLinks();
    return next.find(r=>r.tid===row.tid)?.text===label?next:null;
   });
  }
  const timezoneNames={omit:'Не указывать',omit_date:'Не указывать для даты',always:'Указывать всегда'};
  const timezoneTid=await find(pageRoot(requestPage)).evaluate((view,names)=>{
   const found=[...view.querySelectorAll('[data-tid]')].filter(e=>{
    const c=e.id&&Ext.getCmp(e.id);
    return c?.el?.dom===e&&c.inputEl?.dom&&e.checkVisibility({checkVisibilityCSS:true})
     &&(names.includes(c.inputEl.dom.value)||/Наличие временной зоны/i.test(c.fieldLabel??''));
   });
   if(found.length>1)throw Error('SOAP request timezone control is ambiguous');
   return found[0]?.getAttribute('data-tid')??null;
  },Object.values(timezoneNames));
  if(task.request.timezone){need(timezoneTid,'SOAP request timezone control is unavailable');await option(timezoneTid,timezoneNames[task.request.timezone]);}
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
  const extra=pageRoot('AdditionalParamsWizard'),group=task.request.kind==='group_by_id',radio=extra+';'+(group?'rbComplex':'rbSimple');
  const selected=()=>find(radio).evaluate(e=>{
   const c=e.id&&Ext.getCmp(e.id);
   if(c?.el?.dom!==e||typeof c.checked!=='boolean')throw Error('SOAP request mode is unbound');
   return c.checked;
  });
  if(!await selected())await click(radio+';DisplayEl');
  await wait('SOAP request mode',selected);
  const request={kind:task.request.kind,...(timezonePolicy?{timezone:timezonePolicy}:{})};
  if(group){
   const groupField=extra+';cbxField';
   await fieldOption(groupField,task.request.group_field);
   request.group_field=task.request.group_field;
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
  const input_mapping=actualInput(inputRows);
  return {verified:true,cleanup_complete:true,effect_possible:effect,node_context,
   configuration:{verified:true,node_context,operation:{service,port,binding:wsdlBinding,name,...(soap_version?{soap_version}:{})},
    request,input_mapping,output_fields,fault_fields,...details,...advanced,...(headers?{headers}:{})}};
 }catch(error){
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:nativeError??String(error.message).slice(0,630)+' (SOAP wizard: '+step+')'};
 }
}
