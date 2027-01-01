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
 const point=locator=>wait(async()=>{
  need(await locator.count()===1,'visible control missing or ambiguous');
  return locator.evaluate(e=>{
   const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
   if(r.width>0&&r.height>0&&(hit===e||e.contains(hit))
    &&!e.closest('[aria-disabled="true"],.x-item-disabled,.x-btn-disabled'))return {x,y};
  });
 });
 const click=async locator=>{
  await quiet();const p=await point(locator);effect=true;
  await page.mouse.click(p.x,p.y);
 };
 const input=tid=>find(tid).locator('input:not([type="hidden"])');
 const choose=async(tid,wanted)=>{
  const box=input(tid),current=await box.inputValue({timeout:remaining()});
  if(inspect||wanted===undefined||current===wanted)return current;
  await click(find(tid+';trg_picker'));
  const list=find(tid+';boundlist');
  await list.waitFor({state:'visible',timeout:remaining()});
  const option=list.getByRole('option',{name:wanted,exact:true});
  await click(option);
  await quiet();
  const selected=await box.inputValue({timeout:remaining()});
  need(selected===wanted,'exact dropdown value unavailable');
  return selected;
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
    await point(literal);effect=true;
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
  const originalSeparator=await input(separator).inputValue({timeout:remaining()});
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
    if(record.childNodes.length&&record!==root&&!record.isExpanded?.()){
     const expander=row?.querySelector('.x-tree-expander');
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
  let state=await inventory();
  for(let i=0;state?.expand&&i<32;i++){
   await click(find(state.expand));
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
    if(before.checked!==intended)await click(find(row.tid));
   }
   for(const [key,name] of Object.entries(controls)){
    const wanted=settings[key]??options[key];
    if(await flag(name)!==wanted)await click(find(fields+name+';ValueControl;DisplayEl'));
   }
  }
  const labelSeparator=await choose(separator,settings.label_separator??originalSeparator);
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
