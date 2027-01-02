import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {chromium} from 'playwright-core';
import {xmlWizardCode} from '../lib/imports-xml-procedure.mjs';

const origin='http://xml-wizard.test',build='7.4.2',prefix='MF;TF-1',root=prefix+';WizrdMCF';
const fields=root+';ImportXmlFieldsWizard;';
const binding={document_id:'document',workflow_ref:{workflow_id:'workflow',prefix,
 tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:prefix+';cnrNaviMode;b.s_Draft',label:'Draft'}]},
 node:{document_id:'document',workflow_id:'workflow',node_id:'xml-node'}};
const settings={namespace:'urn:orders',root:'Order',fields:[{path:['Order','@id']}],label_separator:'|',
 composite_names:true,composite_labels:false,repeat_parents:false};

async function fixture(t) {
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,
  chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route('**/*',route=>route.request().url()===origin+'/'
  ?route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}):route.abort());
 await page.goto(origin+'/');
 await page.evaluate(({binding,build,root,fields,settings})=>{
  const add=(parent,tag,tid)=>{const e=document.createElement(tag);if(tid)e.dataset.tid=tid;parent.append(e);return e;};
  const tab=add(document.body,'div',binding.workflow_ref.tab_tid);
  tab.className='x-tab-active';
  const crumb=binding.workflow_ref.navigation_path[0];
  add(document.body,'div',crumb.tid).textContent=crumb.label;
  const wizard=add(document.body,'div',root);
  for(const [name,value] of [['cbxNamespace',settings.namespace],['cbxRoot',settings.root]])
   add(add(wizard,'div',fields+name),'input').value=value;
  // Realistic ExtJS ComboBox for pedCompositeDisplayNameSeparator: valueField is single char,
  // visible <input> and boundlist options show localized RU labels.
  const sepTid=fields+'pedCompositeDisplayNameSeparator;ValueControl';
  const sepLabels=[['.','Точка (.)'],['|','Вертикальная черта (|)'],[' ','Пробел ( )'],['-','Дефис (-)'],['_','Подчёркивание (_)']];
  const sepOwner=add(wizard,'div',sepTid);sepOwner.id='xml-sep';
  const sepInput=add(sepOwner,'input');sepInput.value=sepLabels.find(([v])=>v===settings.label_separator)[1];
  const sepTrigger=add(sepOwner,'div',sepTid+';trg_picker');sepTrigger.style.cssText='width:16px;height:16px;display:inline-block';
  const sepList=add(wizard,'ul',sepTid+';boundlist');sepList.style.display='none';
  let sepValue=settings.label_separator;
  const sepRecords=sepLabels.map(([v,d])=>{
   const li=add(sepList,'li',sepTid+';boundlist;'+d.replaceAll(' ','_'));
   li.setAttribute('role','option');li.textContent=d;li.style.cssText='width:180px;height:20px;display:block';
   const rec={get:k=>k==='val'?v:d,_el:li};
   li.onclick=()=>{sepValue=v;sepInput.value=d;sepList.style.display='none';};
   return rec;
  });
  sepTrigger.onclick=()=>{sepList.style.display='block';};
  const sepCmp={el:{dom:sepOwner},valueField:'val',getValue:()=>sepValue,getRawValue:()=>sepInput.value,
   getStore:()=>({getRange:()=>sepRecords}),getPicker:()=>({el:{dom:sepList},getNode:r=>r._el})};
  for(const [name,selected] of [['pedCompositeColumnNames',true],['pedCompositeColumnDisplayNames',false],
   ['pedRepeatUniqueValues',false],['pedStrictValidation',false],['pedSchematronValidation',false]]){
   const tid=fields+name+';ValueControl',owner=add(wizard,'div',tid);
   owner.classList.add('x-form-type-checkbox');
   owner.classList.toggle('x-form-cb-checked',selected);
   const input=add(owner,'input',tid+';InputEl');
   input.type='button';
   input.className='x-form-checkbox';
   input.setAttribute('role','checkbox');
   const display=add(owner,'span',tid+';DisplayEl');
   display.className='x-form-checkbox';
   display.textContent='Toggle';
   display.onclick=()=>owner.classList.toggle('x-form-cb-checked');
  }
  const tree=add(wizard,'div',fields+'trpXmlTree');
  tree.id='xml-tree';
  const row=add(tree,'div');
  add(row,'span',fields+'colTreeNode_0>Order>@id;TreeCheckbox').textContent='@id';
  const leaf={childNodes:[],get:key=>key==='checked'?true:undefined};
  const view={getStore:()=>({getRoot:()=>({childNodes:[leaf]})}),getNode:()=>row,getRecord:()=>leaf};
  const treeComponent={el:{dom:tree},getView:()=>view};
  globalThis.Ext={getCmp:id=>id===tree.id?treeComponent:id===sepOwner.id?sepCmp:undefined};
  class PackageTreeNode{} class WorkFlowTreeNode{} class ModelNodeTreeNode{} class WizardModelComponentForm{}
  const packageNode=new PackageTreeNode();
  const workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
  const node=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflow,FGuid:binding.node.node_id,FModelNode:{}});
  const model=Object.assign(new WizardModelComponentForm(),{FModelNode:node.FModelNode});
  const card={Controller:{Node:{data:{node}},FController:model}};
  globalThis.bg={app:{Version:build,PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,
   Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}};
  globalThis.__loginomDockPreparationV1={document,id:binding.document_id,receipts:new Map([['receipt',{
   phase:'verified',workflowId:binding.workflow_ref.workflow_id,tab,packageNode,nodeTargetWorkflowNode:workflow,
  }]])};
 },{binding,build,root,fields,settings});
 const run=(wanted=settings,inspect=false)=>runInNewContext(xmlWizardCode({
  binding,origin,build,settings:wanted,inspect,stage:'fields',deadline:Date.now()+5000,
 }))(page);
 return {page,run};
}

test('XML wizard keeps a selected Ext checkbox without clicking it',async t=>{
 const {page,run}=await fixture(t);
 const input=page.locator('[data-tid$="pedCompositeColumnNames;ValueControl;InputEl"]');
 assert.equal(await input.evaluate(e=>e.checked),false);
 const result=await run();
 assert.equal(result.verified,true,result.error);
 assert.deepEqual(structuredClone(result.value),settings);
 assert.equal(result.effect_possible,false);
});

test('XML wizard reads changed Ext options after toggling them in both directions',async t=>{
 const {run}=await fixture(t);
 const wanted={...settings,composite_names:false,composite_labels:true};
 const result=await run(wanted);
 assert.equal(result.verified,true,result.error);
 assert.equal(result.effect_possible,true);
 assert.deepEqual(structuredClone(result.value),wanted);
 const inspection=await run(wanted,true);
 assert.equal(inspection.verified,true,inspection.error);
 assert.equal(inspection.effect_possible,false);
 assert.deepEqual(structuredClone(inspection.value),wanted);
});

test('XML wizard refuses each enabled Ext validation flag',async t=>{
 const {page,run}=await fixture(t);
 for(const name of ['pedStrictValidation','pedSchematronValidation']){
  const flag=page.locator('[data-tid='+JSON.stringify(fields+name+';ValueControl')+']');
  await flag.evaluate(e=>{
   e.querySelector('input').setAttribute('aria-checked','false');
   e.classList.add('x-form-cb-checked');
  });
  const result=await run();
  assert.equal(result.verified,false,name);
  assert.match(result.error,/validation flags to be off/);
  assert.equal(result.effect_possible,false);
  await flag.evaluate(e=>e.classList.remove('x-form-cb-checked'));
 }
});

test('XML wizard refuses an ambiguous Ext validation flag before editing',async t=>{
 const {page,run}=await fixture(t);
 const input=page.locator('[data-tid$="pedStrictValidation;ValueControl;InputEl"]');
 await input.evaluate(e=>e.after(e.cloneNode()));
 const result=await run();
 assert.equal(result.verified,false);
 assert.match(result.error,/flag state is unknown: pedStrictValidation/);
 assert.equal(result.effect_possible,false);
});

test('XML wizard reads the live checked property of a native checkbox',async t=>{
 const {page,run}=await fixture(t);
 const input=page.locator('[data-tid$="pedCompositeColumnNames;ValueControl;InputEl"]');
 await input.evaluate(e=>{e.type='checkbox';e.checked=true;});
 assert.equal((await run(settings,true)).value?.composite_names,true);
 await input.evaluate(e=>{e.checked=false;});
 assert.equal((await run({...settings,composite_names:false},true)).value?.composite_names,false);
});

test('XML wizard treats an indeterminate native validation checkbox as unknown',async t=>{
 const {page,run}=await fixture(t);
 const input=page.locator('[data-tid$="pedStrictValidation;ValueControl;InputEl"]');
 await input.evaluate(e=>{e.type='checkbox';e.indeterminate=true;});
 const result=await run(settings,true);
 assert.equal(result.verified,false);
 assert.match(result.error,/flag state is unknown: pedStrictValidation/);
 assert.equal(result.effect_possible,false);
});

test('XML wizard switches localized separator combo by canonical value and reads it back',async t=>{
 const {page,run}=await fixture(t);
 // Start from default '.' ('Точка (.)'), switch to '|' ('Вертикальная черта (|)'), then inspect.
 await page.evaluate(()=>{
  const owner=document.querySelector('[data-tid$="pedCompositeDisplayNameSeparator;ValueControl"]');
  const dot=[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent==='Точка (.)');
  owner.querySelector('[data-tid$=";trg_picker"]').click();
  dot.click();
 });
 const omitted=await run({...settings,label_separator:undefined},true);
 assert.equal(omitted.verified,true,omitted.error);
 assert.equal(omitted.value.label_separator,'.');
 const switched=await run({...settings,label_separator:'|'});
 assert.equal(switched.verified,true,switched.error);
 assert.equal(switched.effect_possible,true);
 assert.equal(switched.value.label_separator,'|');
 const reopened=await run({...settings,label_separator:'|'},true);
 assert.equal(reopened.verified,true,reopened.error);
 assert.equal(reopened.effect_possible,false);
 assert.equal(reopened.value.label_separator,'|');
});

test('XML wizard reports stage, label and count on missing or ambiguous control',async t=>{
 const {page,run}=await fixture(t);
 await page.evaluate(()=>{
  const trigger=document.querySelector('[data-tid$="pedCompositeDisplayNameSeparator;ValueControl;trg_picker"]');
  trigger.after(trigger.cloneNode());
  const dot=[...document.querySelectorAll('[role="option"]')].find(e=>e.textContent==='Точка (.)');
  document.querySelector('[data-tid$="pedCompositeDisplayNameSeparator;ValueControl;trg_picker"]').click();
  dot.click();
 });
 const result=await run({...settings,label_separator:'|'});
 assert.equal(result.verified,false);
 assert.match(result.error,/^XML import: visible control missing or ambiguous \(fields: .*pedCompositeDisplayNameSeparator;ValueControl;trg_picker, count=2\)$/);
});

test('XML wizard treats a mixed ARIA validation checkbox as unknown',async t=>{
 const {page,run}=await fixture(t);
 const input=page.locator('[data-tid$="pedSchematronValidation;ValueControl;InputEl"]');
 await input.evaluate(e=>e.setAttribute('aria-checked','mixed'));
 const result=await run(settings,true);
 assert.equal(result.verified,false);
 assert.match(result.error,/flag state is unknown: pedSchematronValidation/);
 assert.equal(result.effect_possible,false);
});

test('XML wizard selects cbxRoot via native Ext store after async load without role=option and waits for tree',async t=>{
 const {page,run}=await fixture(t);
 await page.evaluate(({fields})=>{
  const rootOwner=document.querySelector('[data-tid="'+fields+'cbxRoot"]');
  rootOwner.id='xml-root';
  const rootInput=rootOwner.querySelector('input');
  rootInput.value='';
  const trigger=document.createElement('div');
  trigger.dataset.tid=fields+'cbxRoot;trg_picker';
  trigger.style.cssText='width:16px;height:16px;display:inline-block';
  rootOwner.append(trigger);
  const list=document.createElement('ul');
  list.dataset.tid=fields+'cbxRoot;boundlist';
  list.style.display='none';
  rootOwner.parentElement.append(list);

  let loading=false,records=[],treeLoading=true;
  const itemNode=document.createElement('li');
  itemNode.className='x-boundlist-item';
  itemNode.dataset.tid=fields+'cbxRoot;boundlist;Order';
  itemNode.textContent='Order';
  let value='';
  const rec={get:f=>f==='name'?'Order':1};
  itemNode.onclick=()=>{
   value='Order';rootInput.value='Order';list.style.display='none';
   setTimeout(()=>{treeLoading=false;},60);
  };
  trigger.onclick=()=>{
   list.style.display='block';
   if(records.length===0){
    loading=true;
    setTimeout(()=>{records=[rec];list.append(itemNode);loading=false;},60);
   }
  };
  const prevGetCmp=window.Ext.getCmp;
  window.Ext.getCmp=id=>{
   if(id==='xml-root')return {
    el:{dom:rootOwner},valueField:'name',displayField:'name',
    getValue:()=>value,getRawValue:()=>value,
    getStore:()=>({isLoading:()=>loading,getRange:()=>records}),
    getPicker:()=>({el:{dom:list},getNode:r=>r===rec?itemNode:null,getRecord:n=>n===itemNode?rec:null}),
   };
   const cmp=prevGetCmp(id);
   if(cmp&&cmp.getRootNode){
    const origStore=cmp.getStore?.();
    return {...cmp,getStore:()=>({...(origStore||{}),isLoading:()=>treeLoading}),getRootNode:()=>treeLoading?{childNodes:[]}:cmp.getRootNode()};
   }
   return cmp;
  };
 },{fields});
 const missing=await run({...settings,root:'Missing'});
 assert.equal(missing.verified,false);
 assert.match(missing.error,/cbxRoot;boundlist:Missing, count=0, sample=\["Order"\]/);
 // Reload fixture cleanly for positive async Order + tree test
 const f2=await fixture(t);
 await f2.page.evaluate(({fields})=>{
  const rootOwner=document.querySelector('[data-tid="'+fields+'cbxRoot"]');
  rootOwner.id='xml-root';
  const rootInput=rootOwner.querySelector('input');
  rootInput.value='';
  const trigger=document.createElement('div');
  trigger.dataset.tid=fields+'cbxRoot;trg_picker';
  trigger.style.cssText='width:16px;height:16px;display:inline-block';
  rootOwner.append(trigger);
  const list=document.createElement('ul');
  list.dataset.tid=fields+'cbxRoot;boundlist';
  list.style.display='none';
  rootOwner.parentElement.append(list);

  let loading=false,records=[],treeReady=false;
  const itemNode=document.createElement('li');
  itemNode.className='x-boundlist-item';
  itemNode.dataset.tid=fields+'cbxRoot;boundlist;Order';
  itemNode.textContent='Order';
  let value='';
  const rec={get:f=>f==='name'?'Order':1};
  itemNode.onclick=()=>{
   value='Order';rootInput.value='Order';list.style.display='none';
   setTimeout(()=>{treeReady=true;},60);
  };
  trigger.onclick=()=>{
   list.style.display='block';
   if(records.length===0){
    loading=true;
    setTimeout(()=>{records=[rec];list.append(itemNode);loading=false;},60);
   }
  };
  const treeEl=document.querySelector('[data-tid="'+fields+'trpXmlTree"]');
  const treeId=treeEl?.id;
  const prevGetCmp=window.Ext.getCmp;
  window.Ext.getCmp=id=>{
   if(id==='xml-root')return {
    el:{dom:rootOwner},valueField:'name',displayField:'name',
    getValue:()=>value,getRawValue:()=>value,
    getStore:()=>({isLoading:()=>loading,getRange:()=>records}),
    getPicker:()=>({el:{dom:list},getNode:r=>r===rec?itemNode:null,getRecord:n=>n===itemNode?rec:null}),
   };
   const cmp=prevGetCmp(id);
   if(treeId&&id===treeId&&!treeReady)return {...cmp,getRootNode:()=>({childNodes:[]})};
   return cmp;
  };
 },{fields});
 const ok=await f2.run(settings);
 assert.equal(ok.verified,true,ok.error);
 assert.equal(ok.value.root,'Order');
});
