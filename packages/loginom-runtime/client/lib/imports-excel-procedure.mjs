import {readPreparedNodeContext} from './node-context.mjs';
export const makeExcelConfigureCode=t=>`async page=>(${excelConfigureCapability.toString()})(page,${JSON.stringify(t)},${readPreparedNodeContext.toString()})`;
// Read-only W1 filename observation for an independent binding readback.
export const makeExcelSourceReadCode=(c,o)=>`async page=>{const r=await (${makeExcelConfigureCode({document_id:c.document_id,workflow_ref:c.workflow_ref,node:c.node,
 excel:{},inspect:true,source_only:true,origin:o.origin,build:o.build,deadline:o.deadline})})(page);return {...r,status:r.verified?'SUCCEEDED':'NOT_APPLIED',node_context:r.configuration?.node_context};}`;

// One owned native Excel wizard. Mutations use trusted UI gestures; native
// inspection is read-only and never assigns Loginom objects or prototypes.
export async function excelConfigureCapability(page,t,readContext){
 const need=(v,m)=>{if(!v)throw Error(m.startsWith('LOGINOM_')?m:'Excel import: '+m);};
 const remaining=()=>{const n=t.deadline-Date.now();need(n>0,'operation deadline exceeded');return n;};
 const binding={document_id:t.document_id,workflow_ref:t.workflow_ref,node:t.node};
 const root=t.workflow_ref.prefix+';WizrdMCF',file=root+';ImportExcelFilePreviewWizard;',defs=root+';ImportExcelColumnDefsWizard;',grid=defs+'ColumnDefsTuning;grdSettings;grd-1';
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 let effect=false,waitingFor=null,observedAuto,kept;
 const NAMED='Именованный диапазон';
 // One path, a U+FF5C-joined ordered list or one mask in the native input.
 const e=t.excel??{},want=e.source_paths?e.source_paths.join('｜'):e.source_mask??e.source_path,multi=want?.includes('｜')||want?.includes('*');
 const threadLabel=e.max_threads==='auto'?'Автоопределение':e.max_threads===undefined?undefined:String(e.max_threads);
 try{
  const guard=async()=>{remaining();const b=await readContext(page,binding);need(b.verified&&b.surface==='wizard'&&b.node_id===t.node.node_id,'owned wizard changed');
   need(await page.evaluate(t=>location.origin===t.origin&&bg.app.Version===t.build,t),'target changed');return b;};
  const wait=async(label,read)=>{try{while(remaining()>0){await guard();const v=await read();if(v)return v;await page.waitForTimeout(Math.min(80,remaining()));}}
   catch(error){if(/operation deadline exceeded$/.test(error.message))error.message+=' ['+label+']';throw error;}throw Error(label+' did not settle');};
  // D29: the UI reaction to one gesture (a list opening, the chosen value, an editor) settles in seconds. Bound it, so
  // a missed click or a redraw ends the step instead of holding the whole operation deadline (P08 №2: 10 minutes).
  const reactionMs=Number.isSafeInteger(t.reaction_ms)&&t.reaction_ms>0?t.reaction_ms:12000;
  const react=(label,read,soft=false)=>{const until=Date.now()+reactionMs;return wait(label,async()=>{const v=await read();if(v)return v;
   if(Date.now()<until)return null;if(soft)return {missed:true};throw Error('LOGINOM_EXCEL_UI_UNRESPONSIVE: '+label+' did not follow the gesture within '+reactionMs+' ms');}).then(v=>v?.missed?null:v);};
  const quiet=()=>wait('wizard loading',()=>{
   const masks=page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible');
   if(observedAuto!=='Все')return masks.count().then(n=>n===0);
   // All makes the mapping delete header permanently disabled. Its own native
   // control mask is not a loading mask (native C8 probe, Loginom 7.4.2).
   return masks.evaluateAll((es,tid)=>es.every(e=>{
    const header=e.parentElement,c=header&&Ext.getCmp(header.id);
    return e.classList.contains('x-mask')&&header.getAttribute('data-tid')===tid
     &&document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']').length===1
     &&header.classList.contains('x-item-disabled')&&c?.disabled===true&&c.el.dom===header;
   }),root+';ColumnsMappingEngineOutputPortWizard;colTargetDelete');
  });
  const point=(locator,settled)=>{
   waitingFor=String(locator);
   return wait('Excel control reachable: '+locator,async()=>{
   await quiet();await guard();
   if(settled&&await settled())return {selected:true};
   const count=await locator.count();
   // Choosing a named object remounts dependent controls after the native mask
   // has gone. Wait before a gesture; multiple owners still refuse immediately.
   if(count===0&&(t.excel.named_range!==undefined||kept?.method===NAMED))return null;
   need(count===1,'control missing or ambiguous: '+locator);
   return locator.evaluate(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
    if(r.width<=0||r.height<=0||!hit||!(hit===e||e.contains(hit))||e.closest('.x-item-disabled,.x-btn-disabled'))return null;return{x,y};});
   }).then(p=>{waitingFor=null;return p;});
  };
  const click=async(locator,double=false,settled)=>{await quiet();await guard();const p=await point(locator,settled);if(p.selected)return;effect=true;if(double)await page.mouse.dblclick(p.x,p.y);else await page.mouse.click(p.x,p.y);};
  // A saved U+FF5C list survives a plain fill (the mask is appended): clear first.
  const fill=async(locator,value,clear)=>{await quiet();await guard();await point(locator);effect=true;if(clear){await locator.press('Control+A');await locator.press('Backspace');}await locator.fill(String(value));await locator.press('Tab');await react('field readback',()=>locator.inputValue().then(v=>v===String(value)));};
  const choose=async(owner,value,optionTid)=>{
   const input=find(owner).locator('input:not([type="hidden"])');
   if(await input.inputValue()===value)return;
   const picker=find(owner+';trg_picker');await click(picker);
   const portal=find(owner+';boundlist');
   const selected=optionTid?()=>input.inputValue().then(v=>v===value):undefined;
   const opened=async()=>selected&&await selected()||await portal.isVisible();
   // D29: one more picker click when the list did not open, then a bounded refusal.
   if(!await react('owned dropdown',opened,true)){await click(picker);await react('owned dropdown',opened);}
   const option=optionTid?find(optionTid):portal.getByRole('option',{name:value,exact:true});
   if(optionTid&&kept)need(await react('saved named range in the list',()=>option.count().then(n=>n===1),true),'the new file does not list this named range');
   await click(option,false,selected);await react('selected dropdown value',()=>input.inputValue().then(v=>v===value));
   if(optionTid&&await portal.isVisible()){
    await quiet();await guard();await point(input);effect=true;await input.press('Escape');
    await react('named dropdown closed',async()=>!await portal.isVisible());
   }
  };
  const panel=()=>page.evaluate(()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FCardLayout.getActiveItem().id);
  const advance=async()=>{const before=await panel();await click(find(root+';btnNext'));await wait('wizard page transition',async()=>{
   const error=find(root+';btnError');if(await error.count()===1&&await error.isVisible())throw Error((await error.getAttribute('data-qtip'))??'Loginom refused the Excel page');return await panel()!==before;
  });await quiet();};
  // A variable-bound filename hides the literal path behind its VariableControl.
  await wait('Excel source page',async()=>await find(file+'edtFileName;ValueControl').isVisible()||await find(file+'edtFileName;VariableControl').isVisible());
  if(!t.inspect){
  // An existing node keeps its saved worksheet or named range unless the request names one. Read it before the file changes.
  const current=key=>find(file+key).locator('input:not([type="hidden"])').inputValue();
  const checked=e=>e.classList.contains('x-form-cb-checked');
  if(t.existing&&t.excel.sheet_name===undefined&&t.excel.named_range===undefined){
   await quiet();
   const method=await current('cbbTableNamingMethod;ValueControl'),name=await current('cbbTableName;ValueContainer;cbx');
   if(name)kept={method,name,...(method===NAMED?{extend:await find(file+'chkAllRows;ValueControl').evaluate(checked)}:{})};
  }
  if(t.binding){
   // Select the mapped variable; its independently read value is the file.
   const name=file+'edtFileName;',chosen=c=>c===t.binding.label||c===t.binding.label+' ( '+t.binding.value+' )';
   const caption=()=>page.evaluate(({name})=>{const es=document.querySelectorAll('[data-tid='+JSON.stringify(name+'SwitchButton')+']'),sw=es.length===1&&Ext.getCmp(es[0].id);
    if(typeof sw?.pressed!=='boolean')throw Error('Excel filename mode owner changed');if(!sw.pressed)return null;
    const vs=document.querySelectorAll('[data-tid='+JSON.stringify(name+'VariableControl')+']'),c=vs.length===1&&Ext.getCmp(vs[0].id);
    if(c?.el?.dom!==vs[0])throw Error('Excel filename variable owner changed');return c.getStore().getData().items.filter(r=>r.data.field1===c.getValue()).map(r=>r.data.field2)[0]??'';},{name});
   let current=await caption();
   if(current===null){await click(find(name+'SwitchButton'));current=(await react('filename variable mode',()=>caption().then(c=>c===null?null:{c}))).c;}
   if(!chosen(current)){
    const variables=()=>find(name+'VariableControl;boundlist').isVisible();
    await click(find(name+'VariableControl;trg_picker'));
    if(!await react('filename variable list',variables,true)){await click(find(name+'VariableControl;trg_picker'));await react('filename variable list',variables);}
    const tid=await page.evaluate(({name,label})=>{const es=document.querySelectorAll('[data-tid='+JSON.stringify(name+'VariableControl')+']'),c=es.length===1&&Ext.getCmp(es[0].id),picker=c?.getPicker?.();
     const rows=c?c.getStore().getData().items.filter(r=>r.data.field2===label||String(r.data.field2).startsWith(label+' ( ')):[],item=rows.length===1&&picker?.getNode(rows[0]);
     return item&&picker.getRecord(item)===rows[0]&&picker.el.dom.contains(item)?item.getAttribute('data-tid'):null;},{name,label:t.binding.label});
    need(typeof tid==='string'&&tid.startsWith(name+'VariableControl;boundlist;'),'BINDING_VARIABLE_MISSING: filename variable option ambiguous');
    await click(find(tid));await react('selected filename variable',()=>caption().then(chosen));
   }
  }else{
  const pathInput=find(file+'edtFileName;ValueControl').locator('input');
  const saved=await pathInput.inputValue();
  if(saved!==want)await fill(pathInput,want,saved.includes('｜'));
  }
  if(kept){
   // Loginom may reset the selection while it reads another file: put the saved one back.
   await choose(file+'cbbTableNamingMethod;ValueControl',kept.method);
   const tid=file+'cbbTableName;ValueContainer;cbx';
   if(await current('cbbTableName;ValueContainer;cbx')!==kept.name){
    if(kept.method===NAMED)await choose(tid,kept.name,tid+';boundlist;'+kept.name);
    else await fill(find(tid).locator('input'),kept.name);
   }
  }else if(!t.preserve||t.excel.sheet_name!==undefined){
  await choose(file+'cbbTableNamingMethod;ValueControl',t.excel.named_range!==undefined?'Именованный диапазон':t.excel.sheet_name===undefined?'По номеру':'По имени');
  if(t.excel.named_range!==undefined)await choose(file+'cbbTableName;ValueContainer;cbx',t.excel.named_range,file+'cbbTableName;ValueContainer;cbx;boundlist;'+t.excel.named_range);
  else{
   const sheet=find(file+'cbbTableName;ValueContainer;cbx').locator('input');
   await fill(sheet,t.excel.sheet_name??'1');
  }
  }
  }
  if(!t.inspect&&!t.preserve){
  if(t.excel.named_range!==undefined||kept?.method===NAMED){
   const all=find(file+'chkAllRows;ValueControl');
   if(await all.evaluate(e=>e.classList.contains('x-form-cb-checked'))!==(kept?.extend??t.excel.extend_range??false))await click(find(file+'chkAllRows;ValueControl;DisplayEl'));
  }else{
   const whole=find(file+'chkUsedRange;ValueControl');
   if(!await whole.evaluate(e=>e.classList.contains('x-form-cb-checked')))await click(whole);
  }
  await choose(file+'cbbActionBlankRow;ValueControl','Импортировать');
  await fill(find(file+'edtTitleRowCount;ValueControl').locator('input'),t.excel.header_rows);
  if(multi){
   // Lists and masks are read sequentially unless parallel reading is asked.
   const parallel=find(file+'chkParallelProcessing;ValueControl'),checked=()=>parallel.evaluate(e=>e.classList.contains('x-form-cb-checked'));
   if(await checked()!==(e.parallel_processing===true)){await click(find(file+'chkParallelProcessing;ValueControl;DisplayEl'));
    await react('parallel processing readback',async()=>await checked()===(e.parallel_processing===true));}
   if(threadLabel!==undefined)await choose(file+'cbbMaxThreadCount;ValueControl',threadLabel);
  }
  }
  await quiet();await guard();
  const source=await page.evaluate(({file})=>{const input=key=>{const a=document.querySelectorAll('[data-tid='+JSON.stringify(file+key)+'] input');if(a.length!==1)throw Error('Excel source field ambiguous');return a[0].value;};
   const method=input('cbbTableNamingMethod;ValueControl'),name=input('cbbTableName;ValueContainer;cbx');
   const sw=document.querySelectorAll('[data-tid='+JSON.stringify(file+'edtFileName;SwitchButton')+']');let binding_field;
   if(sw.length===1&&Ext.getCmp(sw[0].id)?.pressed===true){
    const vs=document.querySelectorAll('[data-tid='+JSON.stringify(file+'edtFileName;VariableControl')+']'),c=vs.length===1&&Ext.getCmp(vs[0].id),store=c?.getStore?.();
    if(c?.el?.dom!==vs[0]||!store||store.isLoading?.()||c.inputEl?.dom&&c.inputEl.dom.value!==c.getRawValue())throw Error('Excel filename variable unavailable');
    const rows=store.getData().items.filter(r=>r.data.field1===c.getValue()),caption=rows[0]?.data.field2;
    if(rows.length!==1||typeof caption!=='string'||caption.length>2304)throw Error('Excel selected filename variable unavailable');
    const at=caption.lastIndexOf(' ( /')>=1?caption.lastIndexOf(' ( /'):caption.lastIndexOf(' ( '),value=at>=1&&caption.endsWith(' )')?caption.slice(at+3,-2):'';
    binding_field={status:'observed',variable_mode:true,variable_caption:caption,row_id:String(rows[0].internalId),value,value_length_utf16:value.length,truncated:false};
   }
   const flag=key=>{const es=document.querySelectorAll('[data-tid='+JSON.stringify(file+key)+']');return es.length===1?es[0].classList.contains('x-form-cb-checked'):undefined;};
   const threads=document.querySelectorAll('[data-tid='+JSON.stringify(file+'cbbMaxThreadCount;ValueControl')+'] input');
   const region=()=>{const es=document.querySelectorAll('[data-tid='+JSON.stringify(file+'chkAllRows;ValueControl')+']');if(es.length!==1)throw Error('Excel range extension ambiguous');return {named_range:name,extend_range:es[0].classList.contains('x-form-cb-checked')};};
   return {source_path:binding_field?binding_field.value:input('edtFileName;ValueControl'),...(binding_field?{binding_field}:{}),sheet_method:method,sheet:name,...(method==='Именованный диапазон'?region():{}),header_rows:Number(input('edtTitleRowCount;ValueControl')),
    whole_sheet:document.querySelector('[data-tid='+JSON.stringify(file+'chkUsedRange;ValueControl')+']')?.classList.contains('x-form-cb-checked'),blank_rows:input('cbbActionBlankRow;ValueControl'),
    parallel_processing:flag('chkParallelProcessing;ValueControl'),max_threads:threads.length===1?threads[0].value:undefined};},{file});
  if(t.binding){const f=source.binding_field;
   need(f&&(f.variable_caption===t.binding.label||f.variable_caption===t.binding.label+' ( '+t.binding.value+' )'),'BINDING_SOURCE_UNVERIFIED: selected Excel filename variable differs');
   source.source_path=t.binding.value;}
  if(t.source_only)return {verified:true,cleanup_complete:true,effect_possible:effect,configuration:{verified:true,node_context:{...t.node,verified:true},source}};
  const named=source.sheet_method==='Именованный диапазон';
  need((t.inspect||source.source_path===want&&(!multi||t.preserve||source.parallel_processing===(e.parallel_processing===true)&&(threadLabel===undefined||source.max_threads===threadLabel))&&(kept?source.sheet_method===kept.method&&source.sheet===kept.name&&(kept.extend===undefined||source.extend_range===kept.extend)
    :t.preserve&&t.excel.sheet_name===undefined||source.sheet===(t.excel.named_range??t.excel.sheet_name??'1')))
   &&(t.inspect||t.preserve||source.header_rows===t.excel.header_rows)
   &&(named?typeof source.extend_range==='boolean':source.whole_sheet)&&source.blank_rows==='Импортировать','source settings differ');
  if(!t.inspect&&!t.preserve&&t.excel.named_range!==undefined)need(named&&source.named_range===t.excel.named_range&&source.extend_range===(t.excel.extend_range??false),'named range settings differ');
  await advance();await wait('Excel column page',()=>find(grid).isVisible());
  kept=undefined; // The source page is behind: later failures are not about the saved selection.
  const modes={none:'Нет',new:'Только новые',all:'Все'};
  if(!t.inspect&&(!t.preserve||e.auto_detect!==undefined))await choose(defs+'cbbAutoDetectColumnsMode;ValueControl',modes[e.auto_detect??'none']);
  const types={integer:'Целый',real:'Вещественный',string:'Строковый',datetime:'Дата/Время',boolean:'Логический'};
  const read=async()=>{await quiet();await guard();return page.evaluate(({grid,root})=>{
   const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
   const elements=exact(grid),form=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
   if(elements.length!==1||exact(root).length!==1||form.FView.el.dom!==exact(root)[0]||!form.FCardLayout.getActiveItem().el.dom.contains(elements[0]))throw Error('Excel column grid owner changed');
   const cmp=Ext.getCmp(elements[0].id),store=cmp?.getStore();
   if(cmp?.el?.dom!==elements[0]||!store||store.loading||store.getCount()!==5)throw Error('Excel column grid is not ready');
   const base=grid+';normalHeaderCt;',headers=[...document.querySelectorAll('[data-tid^='+JSON.stringify(base)+']')].filter(e=>/^\d+$/.test(e.getAttribute('data-tid').slice(base.length)));
   if(headers.length<1||headers.length>64)throw Error('Excel supports 1..64 columns');
   return headers.map((h,i)=>{if(h.getAttribute('data-tid')!==base+i)throw Error('Excel source column order differs');
    const cells=[0,1,2,3,4].map(row=>{const es=exact(base+i+'_'+row);if(es.length!==1||!elements[0].contains(es[0]))throw Error('Excel column cell ambiguous');return es[0];});
    const checks=cells[4].querySelectorAll('.x-grid-checkcolumn');if(checks.length!==1)throw Error('Excel used flag unavailable');
    return {name:cells[0].textContent.trim(),label:cells[1].textContent.trim(),type:cells[2].textContent.trim(),data_kind:cells[3].textContent.trim(),used:checks[0].classList.contains('x-grid-checkcolumn-checked')};});
  },{grid,root});};
  let current=await read();
  if(!t.inspect&&!t.preserve&&e.columns){
  need(current.length===t.excel.columns.length,'explicit columns must cover the whole worksheet schema');
  need(current.every((f,i)=>f.name===(t.excel.columns[i].source_name??t.excel.columns[i].name)||f.label===(t.excel.columns[i].source_name??t.excel.columns[i].name)),'source column names differ; use exact source_name headers. Observed source columns in order: '+JSON.stringify(current.map(f=>f.name)).slice(0,1200));
  for(let i=0;i<t.excel.columns.length;i++){
   const c=t.excel.columns[i],expected={name:c.name,label:c.label,type:types[c.type],data_kind:c.data_kind??(['string','boolean'].includes(c.type)?'Дискретный':'Непрерывный'),used:true};
   for(const [row,key] of ['name','label','type','data_kind','used'].entries()){
    if(current[i][key]===expected[key])continue;
    const before=JSON.stringify(current),cell=find(grid+';normalHeaderCt;'+i+'_'+row);
    await quiet();await guard();
    await cell.scrollIntoViewIfNeeded({timeout:remaining()});
    await guard();
    if(key==='used')await click(cell);
    else{
     await click(cell,true);
     const editors=page.locator('[data-tid^='+JSON.stringify(grid+';tbl;celleditor')+'][data-tid$=";'+(row<2?'txt':'cbx')+'"]:visible');
     await react('column editor',()=>editors.count().then(n=>n===1));
     need(await cell.evaluate(e=>e.classList.contains('x-grid-cell-selected')),'editor is not bound to the requested cell');
     if(row<2){const input=editors.locator('input');await guard();effect=true;await input.fill(expected[key]);await input.press('Enter');}
     else{const tid=await editors.getAttribute('data-tid');await choose(tid,expected[key]);}
     await react('column editor closed',()=>editors.count().then(n=>n===0));
    }
    current=await read();
    // A renamed native field may update its associated label. Only that same
    // requested field can change; every other column must remain identical.
    need(current.every((f,j)=>j===i||JSON.stringify(f)===JSON.parse(before).map(v=>JSON.stringify(v))[j]),'another Excel column changed');
    need(current[i][key]===expected[key],'column edit was not applied');
   }
   need(Object.keys(expected).every(k=>current[i][k]===expected[k]),'explicit column settings differ');
  }
  }
  const auto=await find(defs+'cbbAutoDetectColumnsMode;ValueControl').locator('input').inputValue();
  observedAuto=auto;
  need(Object.values(modes).includes(auto)&&(t.inspect||auto===modes[e.auto_detect??'none']),
   'LOGINOM_IMPORT_SCHEMA_CHANGED: automatic column policy differs');
  await advance();await wait('Excel output mapping',()=>find(root+';ColumnsMappingEngineOutputPortWizard;btnAddMappingColumn').isVisible());
  await advance();await wait('Excel completion page',()=>find(root+';DoneWizard').isVisible());
  const reverse=Object.fromEntries(Object.entries(types).map(([k,v])=>[v,k]));
  return {verified:true,cleanup_complete:true,effect_possible:effect,configuration:{verified:true,node_context:{...t.node,verified:true},source,auto_detect:auto,columns:current.map(f=>({...f,type:reverse[f.type]}))}};
 }catch(error){
  if(kept)error.message='Excel import: the saved '+(kept.method===NAMED?'named range':'worksheet')+' "'+kept.name+'" was to be kept; '+error.message
   +'. If the new file has no such '+(kept.method===NAMED?'range':'worksheet')+', name one with excel.sheet_name or excel.named_range';
  // Private failure evidence, journaled by node_step_completed. No gestures or
  // arbitrary field values: capture only this still-owned wizard's DOM controls.
  let diagnostic;
  if(waitingFor&&t.excel.named_range!==undefined)try{
   const before=await readContext(page,binding);
   need(before.verified&&before.surface==='wizard'&&before.node_id===t.node.node_id,'diagnostic owner changed');
   need(await page.evaluate(t=>location.origin===t.origin&&bg.app.Version===t.build,t),'diagnostic target changed');
   const dom=await page.evaluate(({root})=>{
    const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    if(exact(root).length!==1)throw Error('diagnostic wizard ambiguous');
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
    const all=[...document.querySelectorAll('[data-tid]')].filter(e=>e.getAttribute('data-tid').startsWith(root+';'));
    return {wizard_tid:root,visible_panels:['ImportExcelFilePreviewWizard','ImportExcelColumnDefsWizard','ColumnsMappingEngineOutputPortWizard','DoneWizard']
     .map(p=>root+';'+p).filter(tid=>exact(tid).length===1&&visible(exact(tid)[0])),total_controls:all.length,truncated:all.length>256,
     controls:all.slice(0,256).map(e=>{const r=e.getBoundingClientRect();return {tid:e.getAttribute('data-tid'),tag:e.tagName.toLowerCase(),role:e.getAttribute('role'),
      class_name:String(e.className).slice(0,256),visible:visible(e),disabled:e.matches(':disabled')||Boolean(e.closest('.x-item-disabled,.x-btn-disabled')),
      input_type:e.getAttribute('type'),rect:{x:r.x,y:r.y,width:r.width,height:r.height}};})};
   },{root});
   const after=await readContext(page,binding);
   need(JSON.stringify(before)===JSON.stringify(after),'diagnostic owner changed');
   diagnostic={status:'observed',waiting_for:waitingFor,...dom};
  }catch{diagnostic={status:'unavailable',waiting_for:waitingFor};}
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:String(error.message+(waitingFor?' ['+waitingFor+']':'')).slice(0,1000),...(diagnostic?{diagnostic}:{})};
 }
}
