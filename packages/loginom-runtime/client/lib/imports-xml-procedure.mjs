import {isDeepStrictEqual} from 'node:util';
import {readPreparedNodeContext} from './node-context.mjs';

export const xmlWizardCode=task=>`async page=>(${xmlWizardPage.toString()})(page,${JSON.stringify(task)},${readPreparedNodeContext.toString()})`;

export async function inspectXmlWizard(channel,step,settings,{inspect=false,sourcePath}) {
 const next=async (from,to)=>channel.perform({
  condition:'advance XML import to '+to,ready:s=>s.wizard?.stage===from,
  identity:s=>s.prepared_node_context,
  resolve:s=>{
   const matches=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
   if(matches.length!==1)throw Error('XML import: unique Next control required');
   return {verb:'wizard_step',ref:matches[0].ref,expected_stage:to};
  },
 });
 const source=await step('source',{sourcePath,inspect});
 if(source.source_path!==sourcePath)throw Error('XML import: observed XML path differs from the verified delivery');
 await next('xml_import_source','xml_import_fields');
 const observed=await step('fields',{settings,inspect});
 if(Object.keys(settings).some(key=>!isDeepStrictEqual(settings[key],observed[key])))
  throw Error('XML import: observed QName, leaf selection or options differ');
 if(!inspect){
  await next('xml_import_fields','output_mapping');
  await next('output_mapping','done');
 }
 return {source_path:source.source_path,settings:observed};
}

// Use the owned wizard and its native readbacks. All writes are visible browser gestures.
async function xmlWizardPage(page,task,readContext) {
 const {binding,origin,build,deadline,stage,sourcePath,settings,inspect}=task;
 const root=binding.workflow_ref.prefix+';WizrdMCF';
 const file=root+';ImportXmlPreviewWizard;',fields=root+';ImportXmlFieldsWizard;';
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 const need=(ok,message)=>{if(!ok)throw Error('XML import: '+message);};
 const remaining=()=>{const left=deadline-Date.now();need(left>0,'wizard deadline exceeded');return left;};
 let effect=false;
 const guard=async()=>{
  remaining();
  const context=await readContext(page,binding);
  need(context.verified&&context.surface==='wizard'&&!context.output_port&&!context.input_port&&context.tid===root,
   'prepared XML wizard owner changed');
  need(await page.evaluate(({origin,build})=>location.origin===origin&&globalThis.bg?.app?.Version===build,{origin,build}),
   'prepared XML workspace changed');
 };
 const wait=async collect=>{
  for(;;){
   await guard();
   const value=await collect();
   if(value!==undefined)return value;
   await page.waitForTimeout(Math.min(80,remaining()));
  }
 };
 const quiet=()=>wait(async()=>await page.locator('.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible,[role="dialog"]:visible').count()===0?true:undefined);
 const separatorLabels={'.':'Точка (.)','|':'Вертикальная черта (|)',' ':'Пробел ( )','-':'Дефис (-)','_':'Подчёркивание (_)'};
 const separatorByLabel=Object.fromEntries(Object.entries(separatorLabels).map(([k,v])=>[v,k]));
 const point=(locator,label='control')=>wait(async()=>{
  const count=await locator.count();
  need(count===1,'visible control missing or ambiguous ('+stage+': '+label+', count='+count+')');
  await locator.scrollIntoViewIfNeeded({timeout:remaining()});
  await guard();
  return locator.evaluate(e=>{
   const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
   if(r.width>0&&r.height>0&&(hit===e||e.contains(hit))
    &&!e.closest('[aria-disabled="true"],.x-item-disabled,.x-btn-disabled'))return {x,y};
  });
 });
 const click=async(locator,label='control')=>{
  await quiet();const p=await point(locator,label);effect=true;
  await page.mouse.click(p.x,p.y);
 };
 const input=tid=>find(tid).locator('input:not([type="hidden"])');
 const readCombo=async(tid,byValue=false)=>{
  const box=input(tid);
  const raw=await box.inputValue({timeout:remaining()});
  const native=await find(tid).evaluate(owner=>{
   const cmp=owner&&globalThis.Ext?.getCmp?.(owner.id);
   if(!cmp||cmp.el?.dom!==owner||typeof cmp.getValue!=='function')return null;
   const value=cmp.getValue(),display=typeof cmp.getRawValue==='function'?cmp.getRawValue():null;
   return {value:value==null?'':String(value),display:display==null?null:String(display)};
  });
  const value=native?native.value:(byValue?(separatorByLabel[raw]??raw):raw);
  const display=native?.display??raw;
  return {value,display};
 };
 const choose=async(tid,wanted,byValue=false)=>{
  const current=await readCombo(tid,byValue);
  const currentKey=byValue?current.value:current.display;
  if(inspect||wanted===undefined||currentKey===wanted)return currentKey;
  await click(find(tid+';trg_picker'),tid+';trg_picker');
  const list=find(tid+';boundlist');
  await list.waitFor({state:'visible',timeout:remaining()});
  const displayWanted=byValue?(separatorLabels[wanted]??wanted):wanted;
  const settleUntil=Math.min(deadline,Date.now()+2000);
  const resolved=await wait(async()=>{
   const probe=await find(tid).evaluate((owner,{target,displayWanted,byValue})=>{
    const cmp=owner&&globalThis.Ext?.getCmp?.(owner.id);
    const store=cmp?.getStore?.(),picker=cmp?.getPicker?.();
    if(!cmp||cmp.el?.dom!==owner||!store||!picker||typeof store.getRange!=='function')return {mode:'dom'};
    if(typeof store.isLoading==='function'&&store.isLoading())return {mode:'loading'};
    const records=store.getRange(),field=byValue?cmp.valueField:(cmp.displayField??cmp.valueField);
    const matches=records.filter(r=>{
     const raw=r.get?.(field);
     return raw!=null&&(byValue?String(raw)===target:String(raw).trim()===displayWanted);
    });
    if(matches.length>1)return {mode:'ambiguous',count:matches.length};
    if(matches.length===1){
     const node=picker.getNode?.(matches[0]);
     if(!node||!picker.el?.dom?.contains(node))return {mode:'loading'};
     if(typeof picker.getRecord==='function'&&picker.getRecord(node)!==matches[0])return {mode:'loading'};
     const itemTid=node.getAttribute?.('data-tid')??null;
     if(itemTid&&document.querySelectorAll('[data-tid='+JSON.stringify(itemTid)+']').length===1)return {mode:'tid',tid:itemTid};
     const items=[...picker.el.dom.querySelectorAll('.x-boundlist-item,[role="option"]')];
     const index=items.indexOf(node);
     return index>=0?{mode:'index',index}:{mode:'loading'};
    }
    const sample=records.slice(0,10).map(r=>String(r.get?.(cmp.displayField??field)??'').trim());
    return {mode:'missing',count:0,storeCount:records.length,sample};
   },{target:wanted,displayWanted,byValue});
   if(probe.mode==='tid'||probe.mode==='index'||probe.mode==='ambiguous')return probe;
   if(probe.mode==='dom'){
    const dom=await list.evaluate((el,expected)=>{
     const items=[...el.querySelectorAll('.x-boundlist-item,[role="option"]')];
     const hits=items.flatMap((n,index)=>n.textContent.trim()===expected?[index]:[]);
     return {count:hits.length,index:hits[0],domCount:items.length,sample:items.slice(0,10).map(n=>n.textContent.trim())};
    },displayWanted);
    if(dom.count===1)return {mode:'index',index:dom.index};
    if(dom.count>1)return {mode:'ambiguous',count:dom.count};
    if(Date.now()>=settleUntil)return {mode:'missing',count:0,domCount:dom.domCount,sample:dom.sample};
    return undefined;
   }
   if(probe.mode==='missing'&&Date.now()>=settleUntil)return probe;
   return undefined;
  });
  need(resolved.mode==='tid'||resolved.mode==='index','visible control missing or ambiguous ('+stage+': '+tid+';boundlist:'+displayWanted
   +', count='+(resolved.count??0)+(resolved.sample?', sample='+JSON.stringify(resolved.sample):'')+')');
  const option=resolved.mode==='tid'?find(resolved.tid):list.locator('.x-boundlist-item,[role="option"]').nth(resolved.index);
  await click(option,resolved.tid??(tid+';boundlist:'+displayWanted));
  await quiet();
  const selected=await wait(async()=>{
   const after=await readCombo(tid,byValue);
   return (byValue?after.value:after.display)===wanted?after:undefined;
  });
  need((byValue?selected.value:selected.display)===wanted,'exact dropdown value unavailable ('+tid+': '+wanted+')');
  return byValue?selected.value:selected.display;
 };
 const flag=async name=>{
  const tid=fields+name+';ValueControl',loc=find(tid);
  need(await loc.count()===1&&await loc.isVisible(),'flag is missing: '+name);
  const state=await loc.evaluate(e=>{
   const checks=[...e.querySelectorAll('input[type="checkbox"],[role="checkbox"]')];
   if(e.matches('input[type="checkbox"],[role="checkbox"]'))checks.push(e);
   if(checks.length!==1)return null;
   const c=checks[0];
   if(c.matches('input[type="checkbox"]'))return c.indeterminate?null:c.checked;
   const aria=c.getAttribute('aria-checked');
   if(aria==='mixed')return null;
   // Loginom paints Ext checkbox state on the owner of the input button.
   if(c.matches('input[type="button"][role="checkbox"]')
    &&(e.classList.contains('x-form-type-checkbox')||e.classList.contains('x-form-cb-wrap')))
    return e.classList.contains('x-form-cb-checked');
   if(aria==='true'||aria==='false')return aria==='true';
   return null;
  });
  need(typeof state==='boolean','flag state is unknown: '+name);
  return state;
 };
 try{
  await quiet();
  if(stage==='source'){
   const literal=input(file+'edtFileName;ValueControl');
   need(await literal.count()===1&&await literal.isVisible()
    &&!await find(file+'edtFileName;VariableControl').isVisible(),'a literal XML filename is required');
   const original=await literal.inputValue({timeout:remaining()});
   if(!inspect&&original!==sourcePath){
    await point(literal,file+'edtFileName;ValueControl');effect=true;
    await literal.fill(sourcePath,{timeout:remaining()});
    await literal.press('Tab',{timeout:remaining()});
   }
   await quiet();await guard();
   return {verified:true,cleanup_complete:true,effect_possible:effect,value:{source_path:await literal.inputValue({timeout:remaining()})}};
  }
  need(stage==='fields','unexpected XML wizard step');
  const controls={composite_names:'pedCompositeColumnNames',composite_labels:'pedCompositeColumnDisplayNames',
   repeat_parents:'pedRepeatUniqueValues'};
  const separator=fields+'pedCompositeDisplayNameSeparator;ValueControl';
  const options=Object.fromEntries(await Promise.all(Object.entries(controls).map(async([key,name])=>[key,await flag(name)])));
  const originalSeparator=(await readCombo(separator,true)).value;
  need(!await flag('pedStrictValidation')&&!await flag('pedSchematronValidation'),'this slice requires saved XSD and Schematron validation flags to be off');
  const namespace=await choose(fields+'cbxNamespace',settings.namespace);
  const rootName=await choose(fields+'cbxRoot',settings.root);
  need(namespace===settings.namespace&&rootName===settings.root,'the exact XML namespace or root differs');
  await quiet();
  const tree=fields+'trpXmlTree';
  const inventory=()=>page.evaluate(({tree,fields,rootName})=>{
   const exact=tid=>document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
   const [owner]=exact(tree),component=owner&&globalThis.Ext?.getCmp(owner.id),view=component?.getView?.();
   const store=view?.getStore?.(),root=store?.getRoot?.();
   if(exact(tree).length!==1||component?.el?.dom!==owner||!view||!root||store.isLoading?.())return null;
   const pending=[root],seen=new Set(),rows=[];
   while(pending.length){
    const record=pending.pop();
    if(!record||seen.has(record)||seen.size>=256||!Array.isArray(record.childNodes))return null;
    seen.add(record);
    pending.push(...[...record.childNodes].reverse());
    const row=view.getNode?.(record),checked=record.get?.('checked');
    if((record.childNodes.length||record.isLeaf?.()===false)&&record!==root&&!record.isExpanded?.()){
     const expander=row?.querySelector('[data-tid$=";TreeExpander"]')??row?.querySelector('.x-tree-expander');
     const tid=expander?.getAttribute('data-tid');
     if(!tid||!tid.startsWith(fields+'colTreeNode_')||view.getRecord(row)!==record||!owner.contains(row))return null;
     return {expand:tid};
    }
    if(typeof checked!=='boolean')continue;
    const boxes=row?.querySelectorAll('[data-tid$=";TreeCheckbox"]');
    const tid=boxes?.length===1&&boxes[0].getAttribute('data-tid');
    if(!tid||!tid.startsWith(fields+'colTreeNode_')||view.getRecord(row)!==record||!owner.contains(row))return null;
    const path=tid.slice((fields+'colTreeNode_').length,-';TreeCheckbox'.length).split('>');
    if(path.shift()!=='0'||path[0]!==rootName)return null;
    rows.push({tid,path,checked,leaf:record.childNodes.length===0});
   }
   if(new Set(rows.map(r=>JSON.stringify(r.path))).size!==rows.length)return null;
   return {rows};
  },{tree,fields,rootName});
  let state=await wait(async()=>{
   const result=await inventory();
   return result?.expand||result?.rows?.length?result:undefined;
  });
  for(let i=0;state?.expand&&i<32;i++){
   await click(find(state.expand),state.expand);
   const previous=state.expand;
   state=await wait(async()=>{
    const result=await inventory();
    return result?.expand!==previous?result??undefined:undefined;
   });
  }
  need(state?.rows?.length,'complete XML tree is unavailable');
  const keys=settings.fields.map(f=>JSON.stringify(f.path));
  need(keys.every(key=>state.rows.some(r=>r.leaf&&JSON.stringify(r.path)===key)),'exact element or attribute leaf unavailable');
  if(!inspect){
   for(const row of state.rows){
    const intended=keys.includes(JSON.stringify(row.path));
    if(row.checked===intended)continue;
    const before=(await inventory())?.rows?.find(r=>r.tid===row.tid);
    need(before,'XML tree changed before selection');
    if(before.checked!==intended)await click(find(row.tid),row.tid);
   }
   for(const [key,name] of Object.entries(controls)){
    const wanted=settings[key]??options[key];
    if(await flag(name)!==wanted)await click(find(fields+name+';ValueControl;DisplayEl'),fields+name+';ValueControl;DisplayEl');
   }
  }
  const labelSeparator=await choose(separator,settings.label_separator??originalSeparator,true);
  await quiet();await guard();
  const observed=(await inventory())?.rows;
  need(observed&&observed.filter(r=>r.checked).every(r=>r.leaf),'only exact XML leaves may be selected');
  const readback=Object.fromEntries(await Promise.all(Object.entries(controls).map(async([key,name])=>[key,await flag(name)])));
  need(Object.keys(options).every(k=>readback[k]===(settings[k]??options[k]))
   &&labelSeparator===(settings.label_separator??originalSeparator),'compound options changed');
  return {verified:true,cleanup_complete:true,effect_possible:effect,value:{namespace,root:rootName,
   fields:observed.filter(r=>r.checked).map(({path})=>({path})),...readback,label_separator:labelSeparator}};
 }catch(error){
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,error:String(error.message).slice(0,1000)};
 }
}
