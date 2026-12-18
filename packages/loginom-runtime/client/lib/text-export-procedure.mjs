import {makeTextExportContextCode,readTextExportContext,readTextExportBrowser} from './text-export-context.mjs';
import {readPreparedNodeContext} from './node-context.mjs';
import {EXPORT_FIELDS,nativeExportValue,requireTextExportBindingSource,validateExportDestination,validateNativeExportFormat,validateNativeExportParams} from './text-export-parameters.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {createHash} from 'node:crypto';
const need=(v,m)=>{if(!v)throw Error(m);},same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// The only specialized lifecycle gesture is Next on the file path page: native
// Loginom may ask an exact-path overwrite question instead of advancing.
export function makeExportNextCode(task){
 need(Number.isSafeInteger(task.deadline)&&task.deadline>0,'Bounded export Next deadline required');
 return `async page=>(${exportNext.toString()})(page,${JSON.stringify(task)},${readPreparedNodeContext.toString()},${readTextExportContext.toString()},${readTextExportBrowser.toString()},${JSON.stringify(EXPORT_FIELDS)})`;
}
export async function exportNext(page,task,readNode,readContext,readBrowser,fields){
 const started=Date.now(),trace=[];
 const record=(event,details={})=>{if(trace.length===24)trace.splice(2,1);trace.push({event,elapsed_ms:Date.now()-started,...details});};
 let effect=false;const result=(status,code,output={},cleanup=false)=>({status,action_key:'node.export.next',action_revision:'1',operation_id:task.operation_id,phase:'export_next',effect_possible:effect,cleanup_complete:cleanup,output,error:code?{code,message:code}:null,trace});
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),base=task.binding.workflow_ref.prefix+';WizrdMCF;';
 const remaining=()=>{if(page[Symbol.for('loginom-dock.text-export-cancel')]?.has(task.operation_id))throw Error('Export Next cancelled');const n=task.deadline-Date.now();if(!Number.isSafeInteger(task.deadline)||n<=0)throw Error('Export Next deadline elapsed');return n;};
 const read=async()=>{remaining();const r=await readContext(page,task.binding,readNode,readBrowser,fields,task.variableMapping??null);remaining();return r;};
 try{
  remaining();
  if(!task.change_binding&&!['reject','replace'].includes(task.overwrite)||!await page.evaluate(origin=>location.origin===new URL(origin).origin,task.origin))return result('NOT_APPLIED','EXPORT_NEXT_SCOPE',{},true);
  remaining();
  const before=await read();if(!before.verified||before.stage!=='text_export_params'||!same(before,task.before)||!task.change_binding&&before.values.destination.value!==task.destination)return result('NOT_APPLIED','EXPORT_NEXT_CONTEXT',{},true);
  const click=async(tid,label)=>{
   remaining();const l=page.locator('[data-tid='+JSON.stringify(tid)+']');if(await l.count()!==1)throw Error('ambiguous control');remaining();
   const h=await l.elementHandle();try{
    remaining();const ok=await h.evaluate((e,label)=>{const b=e.getBoundingClientRect(),hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return e.isConnected&&b.width>0&&b.height>0&&!e.classList.contains('x-item-disabled')&&(!label||e.textContent.trim()===label)&&!!hit&&(hit===e||e.contains(hit));},label);
    const timeout=Math.min(5000,remaining());if(!ok)throw Error('control blocked');effect=true;await h.click({timeout});remaining();
   }finally{await h.dispose();}
  };
  if(task.change_binding){
   // Switch the filename editor to one exact mapped string variable (or back
   // to its literal editor), then prove only that field changed.
   const name=task.change_binding.variable,tid=base+'ExportTextFileParamsWizard;edtFileName';
   const source=name===null?[]:(task.variableMapping?.fields??[]).filter(f=>f.name===name&&f.source&&f.type===5&&f.is_null===false&&typeof f.value==='string');
   if(task.change_binding.key!=='destination'||name!==null&&source.length!==1)return result('NOT_APPLIED','EXPORT_BINDING_SCOPE',{},true);
   if(before.values.destination.variable!==(name!==null)){record('binding_switch_started');await click(tid+';SwitchButton');record('binding_switch_completed');}
   if(name!==null){
    const caption=(source[0].label??name)+' ( '+source[0].value+' )';
    await page.locator('[data-tid='+JSON.stringify(tid+';VariableControl;trg_picker')+']').waitFor({state:'visible',timeout:Math.min(5000,remaining())});remaining();
    record('binding_picker_started');await click(tid+';VariableControl;trg_picker');record('binding_picker_completed');
    const choice=await page.evaluate(({tid,caption})=>{
     const es=document.querySelectorAll('[data-tid='+JSON.stringify(tid+';VariableControl')+']'),c=es.length===1&&Ext.getCmp(es[0].id);
     const rows=c?.getStore?.()?.getData?.()?.items;
     if(!Array.isArray(rows)||rows.filter(r=>r.data.field2===caption).length!==1)return null;
     const root=c.getPicker?.()?.el?.dom,options=root?[...root.querySelectorAll('[data-tid]')].filter(e=>e.checkVisibility({checkVisibilityCSS:true})&&e.textContent.trim()===caption):[];
     return options.length===1&&options[0].getAttribute('data-tid').startsWith(tid+';VariableControl;boundlist;')?options[0].getAttribute('data-tid'):null;
    },{tid,caption});
    if(!choice)throw Error('unique native variable option required');record('binding_choice_started');await click(choice,caption);record('binding_choice_completed');
   }
   const after=await read();
   if(!after.verified||after.stage!=='text_export_params'||after.values.destination.variable!==(name!==null)||name!==null&&after.values.destination.variable_name!==name
    ||Object.keys(before.values).some(k=>k!=='destination'&&!same(before.values[k],after.values[k])))throw Error('binding readback differs');
   return result('SUCCEEDED',null,{verified:true,configuration:after},true);
  }
  record('export_next_click_started');await click(base+'btnNext');record('export_next_clicked');let answered=false,decision=null,lastState=null;
  while(remaining()>0){
   const owner=await readNode(page,task.binding);if(!owner.verified||owner.surface!=='wizard'||owner.node_id!==task.binding.node.node_id)throw Error('owner changed');
   remaining();
   const question=await page.evaluate(destination=>{
    const windows=[...document.querySelectorAll('.x-window')].filter(e=>e.checkVisibility({checkVisibilityCSS:true}));
    if(!windows.length)return {present:false};if(windows.length!==1)return {present:true,exact:false};
    // The shared MessageBox is numbered (msgbox-1) once Loginom's native error box took the plain tid.
    const w=windows[0],own=part=>[...w.querySelectorAll('[data-tid^="msgbox"]')].filter(e=>new RegExp('^msgbox(?:-\\d+)?;'+part+'$').test(e.getAttribute('data-tid')??'')),
     qs=own('cnt;cnt;cmp'),titles=own('p\\.h;p\\.t'),q=qs[0],title=titles[0],box=q?.getAttribute('data-tid').split(';')[0];
    return {present:true,box,exact:qs.length===1&&titles.length===1&&title.getAttribute('data-tid').split(';')[0]===box&&title.textContent.trim()==='Loginom 7.4.2'&&q.textContent.trim()==='Файл с именем '+destination+' существует. Записать поверх?'};
   },task.destination);
   remaining();
   if(question.present){
    if(!question.exact||answered||!/^msgbox(?:-\d+)?$/.test(question.box??''))throw Error('unexpected export dialog');
    const current=await read();if(!same(current,before))throw Error('export parameters changed before decision');
    decision=task.overwrite;answered=true;await click(question.box+';tlb;'+(decision==='replace'?'yes':'no'),decision==='replace'?'Да':'Нет');
    continue;
   }
   const current=await read();
   const state=JSON.stringify({verified:current.verified,stage:current.stage??null,reason:current.reason??null});
   if(state!==lastState){record('export_next_observed',JSON.parse(state));lastState=state;}
   // The owned page proves this single transition even while its fields load.
   // Full format validation follows the procedure's existing owned-mask wait.
   if(current.stage==='text_export_format'&&(current.verified||current.node_context?.verified===true&&same(current.node_context,owner)))return result('SUCCEEDED',null,{verified:true,destination:task.destination,overwrite:task.overwrite,existed:answered,decision,format_page:current,node_context:owner},true);
   if(answered&&decision==='reject'&&same(current,before))return result('SUCCEEDED',null,{verified:true,destination:task.destination,overwrite:'reject',existed:true,decision:'reject',rejected:true,node_context:owner},true);
   await page.waitForTimeout(Math.min(100,remaining()));
  }
  return result('AMBIGUOUS','EXPORT_NEXT_UNSETTLED');
 }catch{record('export_next_stopped',{reason:task.deadline<=Date.now()?'deadline':page[Symbol.for('loginom-dock.text-export-cancel')]?.has(task.operation_id)?'cancelled':'transition_refused'});return result(effect?'AMBIGUOUS':'NOT_APPLIED','EXPORT_NEXT_UNCONFIRMED',{},!effect);}
}

// The host signal is mirrored only for this in-flight native transition. Keep
// its marker if transport completion is unknown; a late gesture must still stop.
export async function runExportNext(task,ctx,options){
 const {execute,onRecord,operation,receiptOptions}=options;
 const guard=()=>{ctx.signal?.throwIfAborted();need(Date.now()<task.deadline,'Export Next deadline elapsed');};
 const signature=createHash('sha256').update(JSON.stringify(task)).digest('hex');
 let issued=false,settled=false,cancellation=null,markerError=null;
 const cancel=()=>{cancellation??=execute(`async page=>{(page[Symbol.for('loginom-dock.text-export-cancel')]??=new Set()).add(${JSON.stringify(task.operation_id)});return true;}`).catch(e=>{markerError=e;});};
 guard();ctx.signal?.addEventListener('abort',cancel,{once:true});
 try{
  guard();await onRecord({phase:'text_export_next_prepared',operation_id:operation.id,task,signature});guard();
  issued=true;const result=await execute(withBrowserReceipt('('+makeExportNextCode(task)+')(page)',{...receiptOptions(task.operation_id,'node.export.next',signature),operation_id:task.operation_id}));settled=true;
  await onRecord({phase:'text_export_next_completed',operation_id:operation.id,outcome:result});guard();return result;
 }finally{
  ctx.signal?.removeEventListener('abort',cancel);if(cancellation)await cancellation;
  if(cancellation&&(!issued||settled)&&!markerError)await execute(`async page=>{page[Symbol.for('loginom-dock.text-export-cancel')]?.delete(${JSON.stringify(task.operation_id)});return true;}`);
  if(markerError)throw markerError;
 }
}

export async function configureTextExport(channel,p,ctx,options){
 const binding={document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node};
 const {execute,onRecord,operation,receiptOptions}=options;
 const guard=()=>{ctx.signal?.throwIfAborted();need(Date.now()<ctx.deadline,'Export configuration deadline elapsed');};
 const native=async()=>{guard();const r=await execute(makeTextExportContextCode(binding,options.variableMapping??null));guard();need(r.verified,'Export context unavailable: '+r.reason);await onRecord({phase:'text_export_native_read',operation_id:operation.id,configuration:r});guard();return r;};
 const initial={},configured={};
 const readUi=stage=>channel.observe({condition:'bound '+stage,ready:s=>s.wizard?.stage===stage});
 const one=es=>{need(es.length===1,'Unique export control required');return es[0];};
 for(const stage of ['text_export_params','text_export_format']){
  if(stage==='text_export_format'){guard();await readUi(stage);guard();}
  let current=await native();need(current.stage===stage,'Wrong export stage');initial[stage]=current;
  if(stage==='text_export_params'&&(p.file_name_variable||p.destination!==undefined&&current.values.destination.variable)){
   const wanted=p.file_name_variable?.name??null;
   // Every requested binding is checked before the first gesture of this page.
   if(wanted!==null)try{requireTextExportBindingSource(wanted,options.variableMapping,options.storageDirectories);}
   catch(error){
    guard();const closed=await options.close(channel);guard();
    need(closed?.cleanup_complete===true&&closed.draft_discarded===true&&closed.settings_applied===false,'Unsupported export draft was not discarded');
    const e=Error(error.message);e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'text_export_unsupported_retained'};throw e;
   }
   if(current.values.destination.variable!==(wanted!==null)||wanted!==null&&current.values.destination.variable_name!==wanted){
    const result=await runExportNext({binding,before:current,variableMapping:options.variableMapping??null,change_binding:{key:'destination',variable:wanted},origin:options.targetOrigin,operation_id:operation.id+':export-bind',deadline:Math.min(ctx.deadline,Date.now()+15000)},ctx,options);
    need(result.status==='SUCCEEDED'&&result.cleanup_complete,'Export filename binding unconfirmed');
    current=await native();need(current.stage===stage&&current.values.destination.variable===(wanted!==null),'Export filename binding differs');
   }
  }
  if(stage==='text_export_format'&&ctx.mode&&(current.format??'delimited')!==ctx.mode){
   const mode=ctx.mode,tid=binding.workflow_ref.prefix+';WizrdMCF';
   const option=tid+';ExportTextFilePreviewWizard;edtFormatType;ValueControl;radiofield'+(mode==='fixed_width'?'-1':'')+';DisplayEl';
   await channel.perform({condition:'export representation',ready:s=>s.wizard?.stage===stage,
    identity:()=>({node:ctx.node,mode}),resolve:s=>({verb:'set_checked',ref:one(s.ui.elements.filter(e=>e.tid===option&&e.check_state?.kind==='radio'&&e.allowed_actions.includes('set_checked'))).ref,checked:true})});
   const after=await native();need(after.format===mode,'Export format differs');
   for(const key of Object.keys(current.values))need(same(current.values[key],after.values[key]),'Unrequested export setting changed: '+key);
   current=after;
  }
  // Selecting native UTF-16 enables BOM itself. Resolve that observed default
  // before applying the requested BOM, or restoring the omitted patch value.
  const settings=stage==='text_export_format'&&['UTF-16 LE','UTF-16 BE'].includes(p.encoding)
   ?[...Object.entries(p).filter(([key])=>key!=='bom'),['bom',p.bom??current.values.bom.value]]:Object.entries(p);
  for(const [key,value]of settings){
   if(key==='delimiter'&&(ctx.mode??current.format)==='fixed_width')continue;
   if(key==='overwrite'||EXPORT_FIELDS[key]?.[0]!== (stage==='text_export_params'?'ExportTextFileParamsWizard':'ExportTextFilePreviewWizard'))continue;
   const expected=nativeExportValue(key,value);if(current.values[key].value===expected)continue;
   const tid=current.values[key].tid;let s=await readUi(stage);
   if(key==='bom'){
    const control=one(s.ui.elements.filter(e=>e.tid===tid+';DisplayEl'&&e.allowed_actions.includes('set_checked')));
    await channel.perform({condition:'export BOM',initialObservation:s,ready:s=>s.wizard?.stage===stage,identity:()=>({node:ctx.node,key,value}),resolve:()=>({verb:'set_checked',ref:control.ref,checked:value})});
   }else if(key==='destination'){
    const control=one(s.ui.elements.filter(e=>e.wizard_field?.scope==='export_format'&&e.wizard_field.name===key&&e.allowed_actions.includes('set_wizard_field')));
    await channel.perform({condition:'export destination',initialObservation:s,ready:s=>s.wizard?.stage===stage,identity:()=>({node:ctx.node,key,value}),resolve:()=>({verb:'set_wizard_field',ref:control.ref,text:value})});
   }else if(key==='time_format'&&value==='hh:nn:ss.zzz'){
    // Native 7.4.2 accepts this mask in its editable combo, but has no preset.
    const field=s=>one(s.ui.elements.filter(e=>e.wizard_field?.scope==='export_format'&&e.wizard_field.name===key&&e.allowed_actions.includes('set_wizard_field')));
    await channel.perform({condition:'export time_format',initialObservation:s,ready:s=>s.wizard?.stage===stage,
     identity:s=>({node:ctx.node,key,tid:field(s).tid,field:field(s).wizard_field,value:field(s).value}),
     resolve:s=>({verb:'set_wizard_field',ref:field(s).ref,text:value})});
   }else{
    const picker=s=>one(s.ui.elements.filter(e=>e.tid===tid+';trg_picker'&&e.allowed_actions.includes('click')));
    await channel.perform({condition:'export options '+key,initialObservation:s,refreshWizardBusy:key==='header',
     ready:s=>s.wizard?.stage===stage&&s.ui.elements.some(e=>e.tid===tid+';trg_picker'&&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed'),
     identity:s=>({node:ctx.node,key,field:tid,name:picker(s).wizard_combo?.field?.name,wizard:s.wizard.root_ref,root:s.wizard.root_tid,value:picker(s).wizard_combo?.field?.value}),
     resolve:s=>({verb:'click',ref:picker(s).ref})});
    s=await channel.observe({condition:'export option '+key,ready:s=>s.wizard?.stage===stage&&s.ui.elements.some(e=>e.allowed_actions.includes('select_wizard_option'))});
    const labels={encoding:{'UTF-8':'UTF-8 (65001)','Windows-1251':'Кириллическая (1251)','Windows-1252':'Западноевропейская (1252)','UTF-16 LE':'UTF-16 LE (1200)','UTF-16 BE':'UTF-16 BE (1201)'}[value],delimiter:{';':'Точка с запятой',',':'Запятая','\t':'Символ табуляции'}[value],header:{none:'Нет строки заголовков',names:'Имена полей',labels:'Метки полей'}[value],line_ending:{LF:'Unix (LF)',CRLF:'Windows (CRLF)'}[value],text_qualifier:value===''?'Нет':'Двойная кавычка (")',decimal_separator:{'.':'Точка (.)',',':'Запятая (,)'}[value],date_separator:{'.':'Точка (.)','/':'Слэш (/)','\\':'Обратный слэш (\\)','-':'Дефис (-)'}[value],time_separator:{':':'Двоеточие (:)','.':'Точка (.)'}[value],null_marker:value===''?'Пустая строка':value};
    const label=labels[key]??value,choice=one(s.ui.elements.filter(e=>e.allowed_actions.includes('select_wizard_option')&&e.label===label&&e.tid.startsWith(tid+';boundlist;')));
    await channel.perform({condition:'choose export '+key,initialObservation:s,ready:s=>s.wizard?.stage===stage,identity:()=>({node:ctx.node,key,value}),resolve:()=>({verb:'select_wizard_option',ref:choice.ref})});
   }
   const after=await native();need(after.values[key].value===expected,'Export setting differs: '+key);
   for(const other of Object.keys(current.values))if(other!==key){
    const nativeBom=key==='encoding'&&[1200,1201].includes(expected)&&other==='bom'
     &&current.values[other].value===false&&after.values[other].value===true;
    need(same(nativeBom?{...current.values[other],value:true,display:after.values[other].display}:current.values[other],after.values[other]),'Unrequested export setting changed: '+other);
   }
   current=after;
  }
  configured[stage]=current;
  if(ctx.finish!=='close'){
   try{(stage==='text_export_params'?validateNativeExportParams:validateNativeExportFormat)(current.values,options.storageDirectories);}
   catch(error){
    guard();const closed=await options.close(channel);guard();
    need(closed?.cleanup_complete===true&&closed.draft_discarded===true&&closed.settings_applied===false,'Unsupported export draft was not discarded');
    // D16: an owner package may keep its destination relative to the package. Name it and give the route.
    const retained=current.values.destination?.value,exportsRoot=options.storageDirectories?.exports;
    const relative=stage==='text_export_params'&&p.destination===undefined&&!p.file_name_variable&&current.values.destination?.variable!==true
     &&typeof retained==='string'&&retained!==''&&!retained.startsWith('/')&&typeof exportsRoot==='string';
    const e=Error(relative?'Saved export destination «'+retained+'» is relative to the package: Loginom would write it beside the package. Dock writes exports only to an absolute path in the exports folder '
     +exportsRoot+'. Submit parameters.destination with an absolute path there (for example '+exportsRoot+'/'+retained.split(/[\\/]/).at(-1)+') and tell the user the new file location; nothing was changed.':error.message);e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'text_export_unsupported_retained'};throw e;
   }
  }
  if(stage==='text_export_params'){
   const destination=validateExportDestination(current.values.destination.value,options.storageDirectories);
   const id=operation.id+':export-next',task={binding,before:current,...(current.values.destination.variable?{variableMapping:options.variableMapping}:{}),destination,overwrite:p.overwrite??'reject',origin:options.targetOrigin,operation_id:id,deadline:Math.min(ctx.deadline,Date.now()+15000)};
   const result=await runExportNext(task,ctx,options);
   need(result.status==='SUCCEEDED'&&result.cleanup_complete,'Export Next or overwrite decision uncertain');
   if(result.output.rejected){const closed=await options.close(channel);const e=Error('Export destination exists; reject policy preserved it');e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:closed.cleanup_complete,settings_unchanged:true,verification:'text_export_conflict_rejected'};throw e;}
   configured.destination_check=result.output;
  }
 }
 const destination=configured.text_export_params.values.destination.value;
 if(ctx.finish!=='close')await channel.perform({condition:'finish export configuration',ready:s=>s.wizard?.stage==='text_export_format',identity:()=>ctx.node,resolve:s=>({verb:'wizard_step',ref:one(s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'))).ref,expected_stage:'done'})});
 return {verified:true,cleanup_complete:true,effect_possible:true,configuration:{initial,configured,destination},source_identity_verified:true};
}
