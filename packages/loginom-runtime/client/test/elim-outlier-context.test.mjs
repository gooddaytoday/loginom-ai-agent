import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readElimOutlierBrowser,readElimOutlierContext} from '../lib/elim-outlier-context.mjs';
import {selectElimOutlierField,configureElimOutlier} from '../lib/elim-outlier-procedure.mjs';
function fixture(change=()=>{}){
 const prefix='MF;TF-1',base=prefix+';WizrdMCF;ElimOutlierWizard;',elements=new Map(),components=new Map();
 const root={checkVisibility:()=>true,contains:e=>[...elements.values()].includes(e)};
 const add=(name,component)=>{const dom={id:name};elements.set(base+name,dom);components.set(name,{el:{dom},...component});};
 const fields=[{Name:'RowID',DisplayName:'RowID',DataType:4,DataKind:1,ChkUsable:false},{Name:'X',DisplayName:'X',DataType:3,DataKind:1,ChkUsable:true},{Name:'Note',DisplayName:'Note',DataType:5,DataKind:2,ChkUsable:false}].map((data,i)=>({isModel:true,internalId:'f'+i,data}));
 const store={$className:'Ext.data.Store',getData:()=>({items:fields}),getCount:()=>fields.length,getProxy:()=>({$className:'bg.ext.CollectionProxy'}),isLoading:()=>false};
 const selection=[fields[1]],values={pedDetectOSko:1,pedDetectESko:3,pedDetectOKvartil:1.5,pedDetectEKvartil:3,pedActionOut:1,pedActionExtr:1,pedOrderedSample:false,pedUseQuality:false};
 add('grdColumnsSettings',{getStore:()=>store,getSelectionModel:()=>({getSelection:()=>selection})});
 for(const key of Object.keys(values)){add(key+';ValueControl',{getValue:()=>values[key]});add(key+';SwitchButton',{pressed:false});}
 const view={el:{dom:root}},wizardDom={id:'wizard',contains:e=>e===root||e===wizardDom||[...elements.values()].includes(e)},form={},wizardView={el:{dom:wizardDom},Controller:form},queue={IsEmpty:true};
 form.FView=wizardView;
 wizardView[Symbol('LockQueue')]=queue;
 const controller={constructor:{name:'ElimOutlierWizard'},FView:{el:{dom:{}}},FWizardForm:form,FColumnsStore:store,FCurrentRecord:fields[1],FColumnPropEditors:[{}]};
 view.GetController=()=>controller;components.set('root',view);elements.set(prefix+';WizrdMCF',wizardDom);components.set('wizard',wizardView);root.id='root';
 const radios=[true,false];for(const [i,key] of ['radiofield','radiofield-1'].entries())add('pedModeOE;ValueControl;'+key,{getValue:()=>radios[i]});
 change({fields,store,values,radios,selection,components,elements,controller,queue,wizardView,form,wizardDom,add});
 if(controller.FCurrentRecord===fields[1]&&selection.length===1){controller.FCurrentRecord=selection[0];controller.FColumnPropEditors=selection[0].data.ChkUsable?[{}]:null;}
 if(!selection.length)controller.FCurrentRecord=null;
 const context=vm.createContext({document:{querySelectorAll:s=>{const tid=JSON.parse(s.slice(10,-1));return tid===base.slice(0,-1)?[root]:elements.has(tid)?[elements.get(tid)]:[];}},Ext:{getCmp:id=>components.get(id)}});
 return JSON.parse(JSON.stringify(vm.runInContext('('+readElimOutlierBrowser.toString()+')',context)(prefix,form,wizardDom)));
}
test('complete bound native store yields SD/IQR controls and separate field participation',()=>{
 const s=fixture();assert.equal(s.verified,true);assert.equal(s.binding_ready,true);assert.equal(s.fields.length,3);assert.equal(s.selected.name,'X');assert.deepEqual(s.settings,{method:'sd',outlier_factor:1,extreme_factor:3,outlier_policy:'keep',extreme_policy:'keep'});
 assert.equal(fixture(f=>{f.radios[0]=false;f.radios[1]=true;}).settings.method,'iqr');
 assert.equal(fixture(f=>{f.selection[0]=f.fields[0];f.values.pedDetectOSko=null;}).settings,null);
});
test('native replacement codes are read independently for outliers and extremes',()=>{
 for(const [out,policy] of [[1,'keep'],[2,'delete'],[3,'mean'],[4,'median'],[5,'most_probable'],[7,'limit']])for(const [extr,extreme] of [[1,'keep'],[2,'delete'],[3,'mean'],[4,'median'],[5,'most_probable'],[7,'limit']]){
  const s=fixture(f=>{f.values.pedActionOut=out;f.values.pedActionExtr=extr;});
  assert.equal(s.settings.outlier_policy,policy);assert.equal(s.settings.extreme_policy,extreme);
 }
});
test('constant editors are read only for their own active class, with separate values',()=>{
 const setup=f=>{f.values.pedActionOut=6;f.values.pedActionExtr=6;f.add('pedSettedValueOut;ValueContainer;num',{getValue:()=>-7});f.add('pedSettedValueExtr;ValueContainer;num',{getValue:()=>-9});};
 const both=fixture(setup);assert.equal(both.verified,true);
 assert.equal(both.settings.outlier_constant,-7);assert.equal(both.settings.extreme_constant,-9);
 assert.equal(both.settings.outlier_policy,'constant');assert.equal(both.settings.extreme_policy,'constant');
 for(const [key,kind] of [['pedSettedValueOut','outlier'],['pedSettedValueExtr','extreme']]){
  assert.equal(fixture(f=>{setup(f);f.components.delete(key+';ValueContainer;num');}).verified,false);
  for(const value of [null,Infinity,NaN])assert.equal(fixture(f=>{setup(f);f.components.get(key+';ValueContainer;num').getValue=()=>value;}).verified,false);
  const inactive=fixture(f=>{setup(f);f.values[kind==='outlier'?'pedActionOut':'pedActionExtr']=2;f.components.get(key+';ValueContainer;num').getValue=()=>{throw Error('hidden editor must not be read');};});
  assert.equal(inactive.verified,true);assert.equal(Object.hasOwn(inactive.settings,kind+'_constant'),false);
 }
});
test('context refuses partial/filtered/loading cache, duplicate identity, ambiguous selection and invalid controls',()=>{
 for(const change of [f=>f.store.getCount=()=>99,f=>f.store.isLoading=()=>true,f=>f.store.getData=()=>({items:f.fields,getSource:()=>({items:[]})}),f=>f.fields[0].data.Name='X',f=>f.fields[0].internalId='f1',f=>f.selection.push(f.fields[0]),f=>f.radios[1]=true,f=>f.values.pedDetectOSko=Infinity,f=>f.values.pedUseQuality=null,f=>f.fields[0].data.ChkUsable=1,f=>f.components.get('grdColumnsSettings').el.dom={}])assert.equal(fixture(change).verified,false);
 assert.equal(fixture(f=>f.components.get('pedOrderedSample;SwitchButton').pressed=true).switches.pedOrderedSample,true);
});
test('native outlier context refuses ownership drift and port surfaces',async()=>{
 const binding={workflow_ref:{prefix:'x'}},page={evaluate:async()=>({verified:true})};let count=0;
 assert.equal((await readElimOutlierContext(page,binding,async()=>({verified:true,surface:'wizard',node_id:++count}))).reason,'elim_outlier_owner_changed');
 assert.equal((await readElimOutlierContext(page,binding,async()=>({verified:true,surface:'wizard',output_port:{port:0}}))).verified,false);
});
test('initial native wizard may have a complete inventory with no selected field',()=>{
 const result=fixture(f=>f.selection.length=0);
 assert.equal(result.verified,true);assert.equal(result.selected,null);assert.equal(result.settings,null);assert.equal(result.fields.length,3);
});
test('field selection starts with no selected row and binds the chosen record before settings',async()=>{
 const baseline=fixture(),field=baseline.fields[1];
 const state={wizard:{stage:'elim_outlier'},node_elim_outlier:{...baseline,selected:null},ui:{elements:[{ref:'x',elim_outlier_cell:{part:'field',record_id:field.record_id},allowed_actions:['click']}]}};
 let clicks=0;
 const result=await selectElimOutlierField({observe:async o=>{assert.equal(o.ready(state),true);return structuredClone(state);},perform:async o=>{assert.deepEqual(o.resolve(state),{verb:'click',ref:'x'});state.node_elim_outlier.selected=field;clicks++;}},baseline,'X');
 assert.equal(clicks,1);assert.equal(result.node_elim_outlier.selected.record_id,field.record_id);
});
for(const [mode,policies] of [['detect',{}],['edit',{outlier_policy:'mean',extreme_policy:'median'}],['edit',{outlier_policy:'most_probable',extreme_policy:'keep'}],['edit',{outlier_policy:'mean'}],['edit',{extreme_policy:'mean'}],['edit',{outlier_policy:'limit',extreme_policy:'delete'}],['edit',{outlier_policy:'constant',extreme_policy:'constant',outlier_constant:-7,extreme_constant:-9}],['edit',{outlier_policy:'constant',extreme_policy:'delete',outlier_constant:0}]])for(const method of ['sd','iqr'])test('native '+mode+' '+method+' '+JSON.stringify(policies)+' controls use independent policy inputs',async()=>{
 // Native failures: lab552-3-sd/main-1-execution-events.jsonl:453,455;
 // lab552-3-iqr/main-1-execution-events.jsonl:416,418; unused Note retains
 // X's controls: lab552-4-sd/main-1-execution-events.jsonl:458,512,514.
 const baseline=fixture(),field=baseline.fields[1],root='MF;TF-1;WizrdMCF',base=root+';ElimOutlierWizard;';
 const ignored=baseline.fields[2],settings=baseline.settings;
 baseline.fields=[field,ignored];baseline.values.pedActionOut=7;baseline.values.pedActionExtr=7;
 baseline.settings.outlier_policy='limit';baseline.settings.extreme_policy='limit';
 for(const [key,name] of [['pedActionOut','outlier_policy'],['pedActionExtr','extreme_policy']])if(mode==='edit'&&!Object.hasOwn(policies,name)){baseline.values[key]=4;baseline.settings[name]='median';}
 const input=key=>({ref:key,tid:null,identity:{anchor_tid:base+key+';ValueControl',path:[1,0,0,0]},allowed_actions:['click']});
 const controls=[...baseline.fields.map(f=>({ref:'select:'+f.name,elim_outlier_cell:{record_id:f.record_id,part:'field'},allowed_actions:['click']})),input('pedActionOut'),input('pedActionExtr'),...['pedSettedValueOut','pedSettedValueExtr'].map(key=>({ref:key,tid:base+key+';ValueContainer;num',allowed_actions:['fill','press']})),{ref:'iqr',tid:base+'pedModeOE;ValueControl;radiofield-1;DisplayEl',allowed_actions:['click']},{ref:'next',tid:root+';btnNext',allowed_actions:['wizard_step']}];
 const state={wizard:{stage:'elim_outlier',root_tid:root},node_elim_outlier:baseline,ui:{elements:controls}};
 const wanted={outlier_policy:mode==='edit'&&!Object.hasOwn(policies,'outlier_policy')?'median':'keep',extreme_policy:mode==='edit'&&!Object.hasOwn(policies,'extreme_policy')?'median':'keep',...policies},native={keep:[1,'Оставить без изменения'],mean:[3,'Заменять средним'],median:[4,'Заменять медианой'],most_probable:[5,'Заменять наиболее вероятным'],limit:[7,'Ограничивать'],delete:[2,'Удалять записи'],constant:[6,'Заменять заданным значением']};
 const chosen=[];
 const channel={observe:async o=>{assert.equal(o.ready(state),true,o.condition);return structuredClone(state);},perform:async o=>{
  const a=o.resolve(state);
  if(a.ref==='next'){state.wizard.stage='done';return;}
  if(a.ref.startsWith('select:')){baseline.selected=baseline.fields.find(f=>f.name===a.ref.slice(7));baseline.settings=baseline.selected.used?settings:null;return;}
  assert.equal(baseline.selected.name,'X','unused Note must never receive parameter edits');
  if(a.ref==='iqr'){assert.equal(a.verb,'click');baseline.settings.method='iqr';baseline.settings.outlier_factor=baseline.values.pedDetectOKvartil;baseline.settings.extreme_factor=baseline.values.pedDetectEKvartil;return;}
  if(a.ref.startsWith('pedSettedValue')){assert.ok(['fill','press'].includes(a.verb));const name=a.ref==='pedSettedValueOut'?'outlier_constant':'extreme_constant';if(a.verb==='fill')baseline.settings[name]=Number(a.text);else assert.equal(a.key,'Tab');return;}
  const key=a.ref.replace(':option',''),name=key==='pedActionOut'?'outlier_policy':'extreme_policy';assert.ok(['pedActionOut','pedActionExtr'].includes(key));assert.equal(a.verb,'click');
  if(a.ref===key){state.ui.elements=[...controls,{ref:key+':option',tid:base+key+';ValueControl;boundlist;'+native[wanted[name]][1].replaceAll(' ','_'),label:native[wanted[name]][1],allowed_actions:['click']}];return;}
  chosen.push(key);baseline.values[key]=native[wanted[name]][0];baseline.settings[name]=wanted[name];if(wanted[name]==='constant')baseline.settings[name.replace('_policy','_constant')]=0;state.ui.elements=controls;
 }};
 const result=await configureElimOutlier(channel,{outlier:{fields:['X'],method,outlier_factor:method==='sd'?1:1.5,extreme_factor:3,...policies}},{request:{mode},inputMapping:{verified:true,inventory_complete:true,target_fields:baseline.fields}});
 assert.deepEqual(chosen,['pedActionOut','pedActionExtr'].filter(key=>(mode==='detect'||Object.hasOwn(policies,key==='pedActionOut'?'outlier_policy':'extreme_policy'))&&wanted[key==='pedActionOut'?'outlier_policy':'extreme_policy']!=='limit'));assert.equal(result.validation.status,'accepted_by_loginom_next');
 assert.equal(result.configuration.field_settings[0].settings.outlier_policy,wanted.outlier_policy);assert.equal(result.configuration.field_settings[0].settings.extreme_policy,wanted.extreme_policy);
 assert.equal(result.configuration.field_settings[0].settings.method,method);
 assert.deepEqual(result.configuration.field_settings[1],{name:'Note',used:false,settings:null});
});

test('grid selection is not ready until native editor binding and wizard queue settle',()=>{
 // mas3 lab569-2-sd/main-1-execution-events.jsonl:474-480: Note selected,
 // Next acknowledged, wizard still elim_outlier. Native PrepareViewAfterColumnSelect
 // awaits SaveSettingsFrame before updating FCurrentRecord under LockQueue.
 const stale=fixture(f=>{f.selection[0]=f.fields[2];f.controller.FCurrentRecord={...f.fields[1]};});
 assert.equal(stale.verified,false);assert.equal(stale.reason,'elim_outlier_binding_pending');
 const pending=fixture(f=>{f.selection[0]=f.fields[2];f.queue.IsEmpty=false;});
 assert.equal(pending.verified,false);assert.equal(pending.reason,'elim_outlier_binding_pending');
 const settled=fixture(f=>{f.selection[0]=f.fields[2];f.store.getModifiedRecords=()=>[f.fields[1]];});
 assert.equal(settled.verified,true);assert.equal(settled.binding_ready,true);
 assert.equal(settled.selected.name,'Note');assert.equal(settled.settings,null);
 for(const change of [f=>f.controller.FColumnsStore={},f=>f.controller.FWizardForm.FView={},f=>delete f.wizardView[Object.getOwnPropertySymbols(f.wizardView)[0]]])assert.equal(fixture(change).verified,false);
});
