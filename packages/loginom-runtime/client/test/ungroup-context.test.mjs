import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {makeUngroupContextCode,readUngroupBrowser,readUngroupContext} from '../lib/ungroup-context.mjs';
function fixture(form={}){
 const all=[],components={},base='MF;TF;WizrdMCF;UngroupDataWizard';
 const element=(tid,parent=null)=>{const e={id:'e'+all.length,tid,parent,checkVisibility:()=>true,contains(x){return x===this||!!x.parent&&this.contains(x.parent)}};all.push(e);return e;};
 const wizard=element('MF;TF;WizrdMCF'),root=element(base,wizard);
 const add=(key,value)=>{const e=element(base+';'+key,root);components[e.id]={el:{dom:e},...value};return components[e.id];};
 const records=[['Group','Total'],['Group','Item','Share']].map((names,port)=>names.map((Name,i)=>({isModel:true,internalId:'r'+port+i,data:{Name,DisplayName:Name,DataType:['Total','Share'].includes(Name)?3:5,UsageType:port?[6,4,9][i]:[6,7][i],Index:i,LinkIndex:i===0?0:-1,LinkName:'',GroupField:''}})));
 const stores=records.map(items=>({$className:'Ext.data.Store',getProxy:()=>({$className:'bg.ext.CollectionProxy'}),getData:()=>({items}),getCount:()=>items.length,getTotalCount:()=>items.length}));
 for(const [i,k] of ['grdUngroupColumns','grdSupportColumns'].entries())add(k,{getStore:()=>stores[i],getSelectionModel:()=>({getSelection:()=>[]})});
 const owner={constructor:{name:'UngroupDataWizard'},FWizardForm:form,FColumnsStore:stores[0],FSupportColumnsStore:stores[1],FMissingLinks:false};
 components[root.id]={el:{dom:root},GetController:()=>owner};components[wizard.id]={el:{dom:wizard},Controller:form};
 form.FView=components[wizard.id];
 const filters=['txtUngroupFilterField','txtSupportFilterField'].map(k=>add(k,{getValue:()=>''}));
 const props=[];for(const k of ['pedUngroupMethod','pedRoundFormat','pedRoundParam','pedBalanceMethod']){props.push(add(k,{isDisabled:()=>false,Controller:{FLastViewMode:0,FLastValue:0,FLastVariable:null,FInitializing:false}}));add(k+';ValueControl',{getValue:()=>0});}
 const context={form,wizard,Ext:{getCmp:id=>components[id]},document:{querySelectorAll:q=>all.filter(e=>e.tid===JSON.parse(q.slice(10,-1)))}};
 return {all,components,form,wizard,element,records,stores,owner,root:components[root.id],filters,props,read:()=>vm.runInNewContext('('+readUngroupBrowser.toString()+')("MF;TF",form,wizard)',context)};
}

function showSeasonality(f,multiplier=1) {
 const base=f.root.el.dom.tid+'-1';
 const page=f.element(base,f.wizard);
 f.root.el.dom.checkVisibility=()=>false;
 const values={pedSeasonalityPeriod:0,pedSeasonalityMultiplier:multiplier,pedNumSeasonalIndexes:12,pedMaxRareDensity:0.25,pedAbsentPeriodFraction:1,pedNoveltyPeriodFraction:1,pedMaxDepthPeriodFraction:0,pedAbsentDataPoints:10,pedMaxDepthDataPoints:100};
 const editors={};
 for(const [key,value] of Object.entries(values)) {
  const editor=f.element(base+';'+key,page),input=f.element(editor.tid+';ValueControl',editor);
  const controller={FLastViewMode:0,FLastValue:value,FLastVariable:null,FInitializing:false};
  const disabled=['pedAbsentDataPoints','pedMaxDepthDataPoints'].includes(key);
  f.components[editor.id]={el:{dom:editor},Controller:controller,isDisabled:()=>disabled};
  f.components[input.id]={el:{dom:input},getValue:()=>value};
  editors[key]=controller;
 }
 return {page,values,editors};
}

function serializedFixture() {
 class PackageTreeNode {}
 class WorkFlowTreeNode {}
 class ModelNodeTreeNode {}
 class WizardModelComponentForm {}
 const packageNode = new PackageTreeNode();
 const workflowNode = Object.assign(new WorkFlowTreeNode(), {ParentNode:packageNode});
 const prefix = 'MF;TF';
 const tab = {tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',classList:{contains:()=>true}};
 const crumb = {tid:prefix+';cnrNaviMode;b.s_Scenario',textContent:'Scenario',getAttribute(){return this.tid;}};
 const binding = {document_id:'document',workflow_ref:{prefix,tab_tid:tab.tid,workflow_id:'workflow',navigation_path:[{tid:crumb.tid,label:crumb.textContent}]},
  node:{document_id:'document',workflow_id:'workflow',node_id:'ungroup-A'}};
 const masters = ['A','B'].map(label=>{
  const f=fixture(new WizardModelComponentForm()),model={};
  const node=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflowNode,FGuid:'ungroup-'+label,FModelNode:model});
  f.form.FModelNode=model;
  f.wizard.getBoundingClientRect=()=>({width:100,height:100});
  const total=f.records[0][1].data;
  total.Name=total.DisplayName=label+'_Value';
  return {...f,node};
 });
 const document={};
 const receipt={phase:'verified',workflowId:'workflow',tab,packageNode,nodeTargetWorkflowNode:workflowNode};
 const read=async (...visibleMasters)=>{
  let sample=0;
  const page={evaluate:(callback,arg)=>{
   const f=masters[visibleMasters[Math.min(sample++,visibleMasters.length-1)]];
   document.querySelectorAll=selector=>{
    const [,op,value]=/^\[data-tid(\^?=)(.+)\]$/.exec(selector);
    return [tab,crumb,...f.all].filter(e=>op==='='?e.tid===JSON.parse(value):e.tid.startsWith(JSON.parse(value)));
   };
   const card={Controller:{FController:f.form,Node:{data:{node:f.node}}}};
   const app={PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}};
   return vm.runInNewContext(typeof callback==='string'?callback:'('+callback.toString()+')(arg)',{
    arg,document,bg:{app},Ext:{getCmp:id=>f.components[id]},getComputedStyle:()=>({visibility:'visible'}),
    __loginomDockPreparationV1:{document,id:'document',receipts:new Map([['receipt',receipt]])},
   });
  }};
  return vm.runInNewContext(makeUngroupContextCode(binding))(page);
 };
 return {masters,read};
}

test('serialized Ungroup read refuses a different node between two confirmations of the requested wizard',async()=>{
 const f=serializedFixture();
 const own=await f.read(0,0,0);
 assert.equal(own.verified,true);
 assert.equal(own.node_context.node_id,'ungroup-A');
 assert.equal(own.ungroup.value_fields[0],'A_Value');
 const changed=await f.read(0,1,0);
 assert.deepEqual([changed.verified,changed.reason,changed.input_fields],[false,'ungroup_node_surface',undefined],JSON.stringify(changed));
 assert.equal((await f.read(0,0,1)).reason,'ungroup_node_changed');
});
test('serialized Ungroup seasonality refuses a different node between two confirmations',async()=>{
 const f=serializedFixture();
 showSeasonality(f.masters[0]);
 showSeasonality(f.masters[1],2);
 const own=await f.read(0,0,0);
 assert.equal(own.verified,true);
 assert.equal(own.node_context.node_id,'ungroup-A');
 assert.equal(own.kind,'seasonality');
 assert.equal(own.values.pedSeasonalityMultiplier,1);
 const changed=await f.read(0,1,0);
 assert.deepEqual([changed.verified,changed.reason,changed.values],[false,'ungroup_node_surface',undefined],JSON.stringify(changed));
});
for(const seasonal of [false,true])test(`serialized Ungroup ${seasonal?'seasonality':'settings'} requires the active form and owned page DOM`,async()=>{
 const f=serializedFixture(),[a,b]=f.masters;
 const page=seasonal?showSeasonality(a).page:a.root.el.dom;
 const reason=seasonal?'ungroup_seasonality_owner':'ungroup_owner_or_pending';
 assert.equal((await f.read(0)).verified,true);
 const view=a.form.FView;
 a.form.FView=b.form.FView;
 assert.equal((await f.read(0)).reason,reason);
 a.form.FView=view;
 view.Controller=b.form;
 assert.equal((await f.read(0)).reason,reason);
 view.Controller=a.form;
 page.parent=b.wizard;
 assert.equal((await f.read(0)).reason,reason);
});
test('ungroup reads the TID controller only while it belongs to the active wizard',()=>{
 const f=fixture();
 assert.equal(f.read().verified,true);
 f.root.GetController=()=>({...f.owner,FWizardForm:{}});
 assert.equal(f.read().reason,'ungroup_owner_or_pending');
});
test('ungroup reads two owned complete schemas, reciprocal links, roles and policies',()=>{
 const c=fixture().read();assert.equal(c.verified,true);assert.equal(c.method,'shares');
 assert.deepEqual(JSON.parse(JSON.stringify(c.ungroup)),{keys:[{total:'Group',support:'Group'}],value_fields:['Total'],item_fields:['Item'],share_fields:['Share'],order_fields:[[],[]],rounding:{format:'none'},balance:'none'});
 assert.equal(c.settings_applied,false);
});
test('ungroup never dereferences engine or native link proxies',()=>{const f=fixture();for(const k of ['FEngine','FLinks','FTimeAxisLink'])Object.defineProperty(f.owner,k,{get(){throw Error('RPC getter forbidden');}});assert.equal(f.read().verified,true);});
test('ungroup refuses partial/foreign/filtered inventories and invalid reciprocal links',()=>{
 for(const mutate of [f=>f.owner.FColumnsStore={},f=>f.stores[0].getTotalCount=()=>3,f=>f.stores[1].isLoading=()=>true,f=>f.filters[0].getValue=()=>'G',f=>f.records[0][0].data.LinkIndex=9,f=>f.records[1][0].data.LinkIndex=-1,f=>f.records[1][0].data.DataType=4,f=>f.records[1][1].data.Name='GROUP',f=>f.records[1][0].data.UsageType=0,f=>f.records[1][2].data.GroupField='G']){
  const f=fixture();mutate(f);assert.equal(f.read().verified,false);
 }
});
test('ungroup refuses pending and variable-bound properties',()=>{for(const mutate of [f=>f.owner.FMissingLinks=true,f=>f.props[0].Controller.FLastViewMode=1,f=>f.props[2].Controller.FInitializing=true,f=>f.props[1].Controller.FLastValue=2,f=>f.props[3].Controller.FLastVariable='V']){const f=fixture();mutate(f);assert.equal(f.read().verified,false);}});
test('ungroup context refuses owner changes and separate port forms',async()=>{
 let i=0;assert.equal((await readUngroupContext({evaluate:async()=>({verified:true})},{workflow_ref:{prefix:'MF;TF'}},async()=>({verified:true,surface:'wizard',node_id:++i}))).verified,false);
 assert.equal((await readUngroupContext({}, {},async()=>({verified:true,surface:'wizard',output_port:{}}))).reason,'ungroup_node_surface');
});
test('ungroup seasonal reads order roles on both inputs and its seasonality page',()=>{
 const f=fixture();f.records[0].push({isModel:true,internalId:'r02',data:{Name:'Period',DisplayName:'Period',DataType:2,UsageType:8,Index:2,LinkIndex:-1,LinkName:'',GroupField:''}});
 f.records[1].push({isModel:true,internalId:'r13',data:{Name:'Period',DisplayName:'Period',DataType:2,UsageType:8,Index:3,LinkIndex:-1,LinkName:'',GroupField:''}});
 assert.deepEqual(JSON.parse(JSON.stringify(f.read().ungroup.order_fields)),[['Period'],['Period']]);
 const {values,editors}=showSeasonality(f),read=f.read;
 const r=read();assert.equal(r.verified,true);assert.equal(r.kind,'seasonality');assert.deepEqual(JSON.parse(JSON.stringify(r.values)),values);
 editors.pedMaxRareDensity.FLastValue=0.5;assert.equal(read().reason,'ungroup_seasonality_pending');
 editors.pedMaxRareDensity.FLastValue=0.25;editors.pedSeasonalityPeriod.FLastVariable='V';assert.equal(read().verified,false);
});
