import test from 'node:test';
import assert from 'node:assert/strict';
import {Page} from './support/workspace-ui-fixture.mjs';
function fixture({build='7.4.2',optionBase}={}){
 const page=new Page(),form=page.add('div','MF;TF-1;WizrdMCF'),wizardBase='MF;TF-1;WizrdMCF;SortingWizard',base=wizardBase+';SortingColumnCollection';
 page.app.Version=build;
 const execute=page.execute.bind(page);
 page.execute=options=>execute({expected_build:build,...options});
 const optBase=optionBase??(build==='7.4.2'?base:wizardBase);
 page.add('div',base+';grdSorting;tbl','',undefined,form);
 const root=page.add('div',base,'',undefined,form),fields={};
 for(const [key,value] of [['cbxMaxThreadCount','Автоопределение']]){
  const property=page.add('div',optBase+';'+key,'',undefined,root),owner=page.add('div',optBase+';'+key+';ValueControl','',undefined,property);
  const input=page.add('input',null,'',undefined,owner);input.value=value;fields[key]={input,owner};
  page.add('div',optBase+';'+key+';ValueControl;trg_picker','▼',undefined,owner);
 }
 const ownerTid=fields.cbxMaxThreadCount.owner.getAttribute('data-tid');
 const list=page.add('div',ownerTid+';boundlist','',{x:200,y:200,width:220,height:60});
 page.add('div',ownerTid+';boundlist;2','2',{x:205,y:205,width:210,height:20},list);
 return{page,fields,list};
}
test('sorting maximum selection confirms the changed native label in its original settings field',async()=>{
 const {page,fields,list}=fixture(),snapshot=await page.observe();
 assert.equal(snapshot.wizard.stage,'sorting');
 const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);fields.cbxMaxThreadCount.input.value='2';list.remove();};
 const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(fields.cbxMaxThreadCount.input.value,'2');
 assert.deepEqual(page.events,['click']);
});
test('sorting maximum selection refuses unchanged labels and replacement native inputs',async()=>{
 for(const fault of ['unchanged','replacement']){
  const {page,fields,list}=fixture(),snapshot=await page.observe();
  const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option'),click=page.mouse.click;
  page.mouse.click=async(...args)=>{await click(...args);list.remove();if(fault==='replacement'){fields.cbxMaxThreadCount.input.remove();page.add('input',null,'',undefined,fields.cbxMaxThreadCount.owner).value='2';}};
  const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
  assert.equal(result.status,'AMBIGUOUS');assert.equal(result.error.code,'WIZARD_OPTION_NOT_CONFIRMED');assert.deepEqual(page.events,['click']);
 }
});

test('sorting picker keeps its exact field owner in bounded-list observations',async()=>{
 const {page}=fixture();const roots=await page.execute({mode:'observe',discover_roots:true});
 const root=roots.output.ui.elements.find(e=>e.tid?.endsWith(';boundlist'));assert.ok(root);
 const narrow=await page.execute({mode:'observe',root_ref:root.ref});assert.equal(narrow.status,'SUCCEEDED');
 const option=narrow.output.ui.elements.find(e=>e.tid?.endsWith(';boundlist;2'));assert.ok(option,JSON.stringify({wizard:narrow.output.wizard,ui:narrow.output.ui.elements}));
 assert.equal(option.wizard_combo?.field.scope,'sorting');assert.equal(option.wizard_combo?.field.name,'max_threads');
 assert.ok(option.allowed_actions.includes('select_wizard_option'));
});
test('sorting auto display suffix maps to the exact native Auto option and reads back its primary label',async()=>{
 const {page,fields,list}=fixture();fields.cbxMaxThreadCount.input.value='2';
 list.children[0].attrs['data-tid']=fields.cbxMaxThreadCount.owner.getAttribute('data-tid')+';boundlist;Автоопределение';
 list.children[0].ownText='Автоопределение (0)';
 const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
 assert.equal(option.wizard_combo.label,'Автоопределение');
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);fields.cbxMaxThreadCount.input.value='Автоопределение';list.remove();};
 const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
});

test('sorting Auto confirms the observed native numeric editor value zero',async()=>{
 const {page,fields,list}=fixture();fields.cbxMaxThreadCount.input.value='2';
 list.children[0].attrs['data-tid']=fields.cbxMaxThreadCount.owner.getAttribute('data-tid')+';boundlist;Автоопределение';
 list.children[0].ownText='Автоопределение (0)';
 const snapshot=await page.observe(),option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);fields.cbxMaxThreadCount.input.value='0';list.remove();};
 const result=await page.act({verb:'select_wizard_option',ref:option.ref},snapshot);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(fields.cbxMaxThreadCount.input.value,'0');
});
for (const build of ['7.5.0-beta+build.8672','7.5.0-alpha+build.9001','7.5.0']) test('sorting picker and FormatDataTid on '+build,async()=>{
 const {page,fields,list}=fixture({build});
 const form=page.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]')[0];
 const grid=page.add('div','MF;TF-1;WizrdMCF;SortingWizard;SortingColumnCollection;grdFields;tbl','',{x:10,y:50,width:120,height:40},form);
 grid.id='grid-fields-75';grid.attrs.id='grid-fields-75';
 const row=page.add('table',null,'',{x:10,y:50,width:120,height:20},grid);
 row.attrs.class='x-grid-item';row.attrs['data-recordindex']='0';row.attrs['data-recordid']='rec-1';row.attrs['data-boundview']='grid-fields-75';
 page.add('td','MF;TF-1;WizrdMCF;SortingWizard;SortingColumnCollection;colFieldDisplayName_Total_Net','Total-Net',{x:10,y:50,width:120,height:20},row);
 const record={isModel:true,internalId:'rec-1',data:{Name:'Total-Net',DisplayName:'Total-Net',DataType:3}};
 const store={$className:'Ext.data.ChainedStore',isLoading:()=>false,getData:()=>({items:[record]})};
 const collection=page.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF;SortingWizard;SortingColumnCollection"]')[0];
 const bindOwner=page.add('div','MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;VariableControl','',{x:10,y:100,width:120,height:20},collection);
 bindOwner.id='sort-bind-75';bindOwner.attrs.id='sort-bind-75';
 const bindList=page.add('div','MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;VariableControl;boundlist','',{x:10,y:130,width:120,height:30},form);
 const bindRow=page.add('li',null,'Flag',{x:10,y:130,width:120,height:20},bindList);bindRow.attrs['data-recordid']='var-1';bindRow.attrs.role='option';
 const varRec={internalId:'var-1',get:()=>({DataType:1,DisplayName:'Flag',Index:0}),getFields:()=>[{},{},{getName:()=>'v'}]};
 const bindPicker={el:{dom:bindList},getRecord:e=>e===bindRow?varRec:null};
 const bindCmp={el:{dom:bindOwner},picker:bindPicker,getStore:()=>({isLoading:()=>false,getData:()=>({items:[varRec]})})};
 bindPicker.pickerField=bindCmp;
 page.context.Ext={getCmp:id=>id==='grid-fields-75'?{el:{dom:grid},getStore:()=>store}:id==='sort-bind-75'?bindCmp:null};
 const snapshot=await page.observe();
 assert.equal(snapshot.wizard.stage,'sorting');
 assert.equal(snapshot.wizard.settings?.fields?.max_threads?.value,'Автоопределение');
 const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
 assert.equal(option.tid,'MF;TF-1;WizrdMCF;SortingWizard;cbxMaxThreadCount;ValueControl;boundlist;2');
 const fieldCell=snapshot.ui.elements.find(e=>e.sorting_field?.field_key==='Total-Net');assert.ok(fieldCell);
 assert.equal(fieldCell.tid,'MF;TF-1;WizrdMCF;SortingWizard;SortingColumnCollection;colFieldDisplayName_Total_Net');
 const boundVar=snapshot.ui.elements.find(e=>e.boolean_binding?.name==='Flag');assert.ok(boundVar);
 assert.equal(boundVar.boolean_binding.record_id,'var-1');
 const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);fields.cbxMaxThreadCount.input.value='2';list.remove();};
 const result=await page.execute({mode:'act',operation_id:'test-primitive',action:{verb:'select_wizard_option',ref:option.ref},snapshot});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 const stale75=await fixture({build,optionBase:'MF;TF-1;WizrdMCF;SortingWizard;SortingColumnCollection'}).page.observe();
 assert.equal(stale75.wizard.settings,undefined);
 assert.equal(stale75.ui.elements.some(e=>e.wizard_combo?.kind==='option'),false);
 const stale74=await fixture({build:'7.4.2',optionBase:'MF;TF-1;WizrdMCF;SortingWizard'}).page.observe();
 assert.equal(stale74.wizard.settings,undefined);
 assert.equal(stale74.ui.elements.some(e=>e.wizard_combo?.kind==='option'),false);
});
test('Studio 7.5 refuses sorting max_threads and boolean binding controls outside SortingColumnCollection',async()=>{
 const {page,fields}=fixture({build:'7.5.0-beta+build.8672'});
 const form=page.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]')[0];
 const snapshot=await page.observe();
 const option=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='option');assert.ok(option);
 // Move cbxMaxThreadCount outside SortingColumnCollection (same wizard form, same TID) before act.
 const property=fields.cbxMaxThreadCount.owner.parentElement;
 property.remove();form.append(property);
 const result=await page.execute({mode:'act',operation_id:'test-primitive',expected_build:'7.5.0-beta+build.8672',action:{verb:'select_wizard_option',ref:option.ref},snapshot});
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
 assert.deepEqual(page.events,[]);
 const detached=await page.observe();
 assert.equal(detached.wizard.settings,undefined);
 assert.equal(detached.ui.elements.some(e=>e.wizard_combo?.kind==='option'),false);
 // A chkLocaleAware VariableControl outside SortingColumnCollection must not bind either.
 const foreignBind=page.add('div','MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;VariableControl','',{x:10,y:100,width:120,height:20},form);
 foreignBind.id='foreign-bind-75';
 const foreignList=page.add('div','MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;VariableControl;boundlist','',{x:10,y:130,width:120,height:30},form);
 const foreignRow=page.add('li',null,'Flag',{x:10,y:130,width:120,height:20},foreignList);foreignRow.attrs['data-recordid']='var-1';foreignRow.attrs.role='option';
 const varRec={internalId:'var-1',get:()=>({DataType:1,DisplayName:'Flag',Index:0}),getFields:()=>[{},{},{getName:()=>'v'}]};
 const picker={el:{dom:foreignList},getRecord:e=>e===foreignRow?varRec:null};
 const cmp={el:{dom:foreignBind},picker,getStore:()=>({isLoading:()=>false,getData:()=>({items:[varRec]})})};
 picker.pickerField=cmp;page.context.Ext={getCmp:id=>id==='foreign-bind-75'?cmp:null};
 assert.equal((await page.observe()).ui.elements.some(e=>e.boolean_binding),false);
});
test('Studio 7.5 refuses sorting max_threads trg_picker moved outside its registered field owner',async()=>{
 const {page,fields}=fixture({build:'7.5.0-beta+build.8672'});
 const form=page.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]')[0];
 const snapshot=await page.observe();
 const picker=snapshot.ui.elements.find(e=>e.wizard_combo?.kind==='picker');assert.ok(picker);
 // Move only trg_picker outside cbxMaxThreadCount;ValueControl and SortingColumnCollection.
 const trigger=page.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF;SortingWizard;cbxMaxThreadCount;ValueControl;trg_picker"]')[0];
 trigger.remove();form.append(trigger);
 const result=await page.execute({mode:'act',operation_id:'test-primitive',expected_build:'7.5.0-beta+build.8672',action:{verb:'click',ref:picker.ref},snapshot});
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
 assert.deepEqual(page.events,[]);
 assert.equal((await page.observe()).ui.elements.some(e=>e.wizard_combo?.kind==='picker'),false);
 assert.ok(fields.cbxMaxThreadCount.owner.parentElement);
 // Detached chkLocaleAware DisplayEl with aria-checked outside SortingColumnCollection must not expose set_checked.
 const detachedLocale=page.add('span','MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;ValueControl;DisplayEl','',{x:10,y:170,width:20,height:20},form);
 detachedLocale.attrs.class='x-form-checkbox';detachedLocale.attrs.role='checkbox';detachedLocale.attrs['aria-checked']='true';
 const localeSnap=await page.observe();
 const localeEl=localeSnap.ui.elements.find(e=>e.tid==='MF;TF-1;WizrdMCF;SortingWizard;chkLocaleAware;ValueControl;DisplayEl');
 assert.equal(localeEl?.allowed_actions.includes('set_checked')??false,false);
 assert.equal(localeEl?.signature?.check_state??null,null);
});
