import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readNodeVariableOutput,decodePortCell} from '../lib/node-port-output.mjs';
import {readVariableRecords} from '../lib/node-output-context.mjs';
function fixture(active=true,redraw,{redrawing=0,covered=0,stuck,disabled=false,deadline=10000}={}){
 const prefix='MF;TF-1',root=prefix+';ModelForm;PreviewWindow',els=new Map(),cmps=new Map();let stage='graph',clicks=0;
 const el=(tid,shown=()=>true)=>{const e={id:tid,closest:()=>null,checkVisibility:shown,classList:{contains:()=>true},getAttribute:k=>k==='data-tid'?tid:null,getBoundingClientRect:()=>({x:0,y:0,width:10,height:10}),contains:x=>x===e||x?.id?.startsWith(tid+';')};els.set(tid,e);return e;};
 const tab=el(prefix),nodeEl=el(prefix+';Graph;Vars'),portTid=nodeEl.id+';Output_Var-4',nativeTagged=redraw==='duplicate-native';
 const portEl=el(nativeTagged?portTid:'unlabelled');if(!nativeTagged)portEl.getAttribute=()=>null;
 const rendered=redraw&&!nativeTagged&&el(portTid),glyph=rendered&&el(portTid+';image'),foreign=redraw==='foreign'&&el('foreign');
 if(rendered)rendered.getBoundingClientRect=()=>({x:4,y:0,width:10,height:10});
 const duplicate=nativeTagged?{...portEl}:redraw==='duplicate'?{...rendered}:null;
 const n={FGuid:'node',FIconCls:'bg-vendor-icon-modelvariables',FCell:{},data:{},FPorts:[{FCollection:[]}]};
 for(let i=0;i<5;i++)n.FPorts[0].FCollection.push({FGuid:'guid'+i,FType:1,FSubType:3,FStatus:active?1:0,parent:n,FCell:{parent:n.FCell},data:{}});
 const port=n.FPorts[0].FCollection[4],container={contains:e=>e===portEl?redraw!=='outside-graph':[nodeEl,rendered,glyph,foreign,duplicate].includes(e),getBoundingClientRect:()=>({x:0,y:0}),scrollLeft:0,scrollTop:0};
 const cells=new Map([[5,redraw==='native-wrong-cell'?n.FCell:port.FCell],[9,redraw==='redraw-wrong-cell'?n.FCell:port.FCell]]);
 if(redraw?.startsWith('small'))for(const x of [5,9])cells.set(x,redraw==='small-link'?{edge:true}:null);
 const g={container,getCellAt:(x,y)=>y===5?cells.get(x):null,view:{getState:cell=>({shape:{node:cell===n.FCell?nodeEl:portEl}})}};
 const window=el(root,()=>stage==='preview'),menu=el('mn',()=>stage==='menu'),command=el('mn;mniShowDataPreview',()=>stage==='menu'),close=el(root+';p.h;close',()=>stage==='preview');
 const formEl=el(root+';PreviewForm;VariablesForm',()=>stage==='preview'),gridEl=el(formEl.id+';grdValuePreview',()=>stage==='preview');
 const items=[{isModel:true,data:{ID:7,Index:0,Name:'CsvPath',DisplayName:'CsvPath',DataType:5,ValueVariant:'/own/a.csv'}}];
 if(disabled)command.closest=()=>command;
 const store={complete:true,loadCount:1,getData:()=>({items}),getCount:()=>items.length,getTotalCount:()=>items.length,isLoading:()=>false,getRange:()=>items};
 class VariablesForm{};const form=Object.assign(new VariablesForm(),{FView:{el:{dom:formEl}},FModelNode:n.data,FVariablesStore:store});
 cmps.set(formEl.id,{Controller:form});cmps.set(gridEl.id,{el:{dom:gridEl},getStore:()=>store});
 class ModelForm{};const m=Object.assign(new ModelForm(),{FDiagram:{FmxGraph:g,FNodes:{FCollection:[n]}},FCurrentPortMenu:port,FPortContextMenu:{el:{dom:menu}},FPreviewManager:{FPreviewWindow:{FView:{el:{dom:window}}},FPreviewForm:{FCurrentPreviewNode:n,FCurrentPreviewPort:port,FFormCache:{vars:form}}}});
 cmps.set(menu.id,m.FPortContextMenu);
 const workflow={},record={phase:'verified',workflowId:'flow',tab,packageNode:{},nodeTargetWorkflowNode:workflow,nodeTargetPortIdentities:new WeakMap([[port,{graph:g,node:n,cell:port.FCell,guid:port.FGuid,data:port.data,nodeTid:nodeEl.id,type:1,subtype:3,tid:nodeEl.id+';Output_Var-4'}]])};
 const document={querySelectorAll:q=>{const tid=JSON.parse(q.slice(10,-1)),e=els.get(tid);return e?(duplicate&&tid===portTid?[e,duplicate]:[e]):[];},elementFromPoint:x=>stage==='menu'?command:stage==='preview'?covered-->0?tab:close:foreign||(glyph&&x>=4&&x<14?glyph:portEl)};
 const context=vm.createContext({TextEncoder,document,location:{origin:'https://app.loginom.ai'},innerWidth:1000,innerHeight:1000,Ext:{getCmp:id=>cmps.get(id)},bg:{app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:m,Node:{data:{node:workflow}}}})}}}}}}},__loginomDockPreparationV1:{document,id:'doc',receipts:new Map([['r',record]])}});
 const page={evaluate:async(fn,arg)=>structuredClone(await vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context)),locator:()=>({waitFor:async()=>{}}),waitForFunction:async()=>{},waitForTimeout:async()=>{},keyboard:{press:async()=>{if(stuck!=='menu')stage='graph';}},mouse:{click:async(x,y,o)=>{clicks++;stage=o?.button==='right'?'menu':stage==='menu'||stuck==='preview'?'preview':'graph';}}};
 // A page error arrives with the call stack in its message.
 const raw=page.evaluate;page.evaluate=async(...a)=>{try{return await raw(...a);}catch(e){throw Error('page.evaluate: Error: '+e.message+'\n    at snapshot (eval at evaluate (:367:30))');}};
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix,tab_tid:prefix},node:{node_id:'node'}};
 const task={binding,builtin_snapshot:true,port:4,port_guid:'guid4',origin:'https://app.loginom.ai',build:'7.4.2',operation_id:'op',deadline:Date.now()+deadline};
 const readNode=async()=>clicks===3&&redrawing-->0?{verified:false,surface_pending:true}:{verified:true,surface:'graph',document_id:'doc',workflow_id:'flow',node_id:'node'};
 return {run:()=>readNodeVariableOutput(page,task,readNode,async()=>{throw Error('Executable reader must not run for builtin snapshot');},readVariableRecords,decodePortCell),port,record,store,get clicks(){return clicks;},get stage(){return stage;}};
}
test('inactive builtin preflight refuses before any gesture and never opens values settings',async()=>{const f=fixture(false),r=await f.run();assert.equal(r.verified,true,r.error);assert.equal(r.source_active,false);assert.equal(r.effect_possible,false);assert.equal(f.clicks,0);});
test('active builtin uses the owned VariablesForm, closes it and preserves computed source',async()=>{const f=fixture(),r=await f.run();assert.equal(r.verified,true,r.error);assert.equal(r.source_active,true);assert.equal(r.independent_readback,true);assert.equal(r.variables[0].cell.value,'/own/a.csv');assert.equal(r.output.source,'snapshot');assert.equal(r.output.execution_id,null);assert.equal(f.port.FStatus,1);assert.equal(f.stage,'graph');assert.equal(f.clicks,3);});
test('foreign cached port identity refuses before gestures',async()=>{const f=fixture();f.record.nodeTargetPortIdentities.get(f.port).guid='foreign';const r=await f.run();assert.equal(r.verified,false);assert.equal(f.clicks,0);assert.equal(r.cleanup_complete,true);});
test('failed typed store read closes the owned preview in cleanup',async()=>{const f=fixture();f.store.getTotalCount=()=>2;const r=await f.run();assert.equal(r.verified,false);assert.equal(r.cleanup_complete,true);assert.equal(f.stage,'graph');assert.equal(r.variables,undefined);assert.equal(f.clicks,3);assert.match(r.error,/preview total/); });

test('builtin preview reads CsvPath through the owned redrawn variable port',async()=>{
 const browser=fixture(true,'owned'),result=await browser.run();
 assert.equal(result.verified,true,result.error);
 assert.equal(result.variables.find(value=>value.name==='CsvPath')?.cell.value,'/own/a.csv');
 assert.equal(browser.clicks,3);assert.equal(browser.stage,'graph');
});

// Inside a submodel Loginom draws the graph 3 px away from its own coordinates: at a scale of 0.4 the centre of a port, 6 px wide, is past it.
for(const redraw of ['small-link','small-nothing'])test('builtin preview opens a port with a '+redraw+' at its centre',async()=>{
 const browser=fixture(true,redraw),result=await browser.run();
 assert.equal(result.verified,true,result.error);assert.equal(browser.clicks,3);
});

for(const redraw of ['foreign','duplicate','duplicate-native','outside-graph','native-wrong-cell','redraw-wrong-cell'])test('builtin preview refuses '+redraw+' redraw before clicking',async()=>{
 const browser=fixture(true,redraw),result=await browser.run();
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.cleanup_complete,true);assert.equal(browser.clicks,0);
});

// Run 03c: the variables were read, but the scheme was still being redrawn when the closing was checked, and the step ended without a reason.
for(const [name,options] of [['the scheme is still redrawn',{redrawing:2}],['the Close button is covered for a moment',{covered:2}]])
test('a read whose closing is proved by a later look returns its variables: '+name,async()=>{
 const f=fixture(true,undefined,options),r=await f.run();
 assert.deepEqual([r.status,r.cleanup_complete,r.node_context?.surface],['SUCCEEDED',true,'graph'],r.error);
 assert.equal(r.variables[0].cell.value,'/own/a.csv');assert.equal(f.clicks,3);assert.equal(f.stage,'graph');
});
for(const [name,options,reason] of [['the scheme never comes back',{redrawing:Infinity},/variables were read.*not confirmed closed.*scheme/],
 ['the preview stays open',{stuck:'preview'},/variables were read.*not confirmed closed.*still open/],
 ['the menu stays open',{stuck:'menu',disabled:true},/Owned variable preview command required.*not confirmed closed.*still open/]])
test('a read whose closing is not proved stays unknown and names the reason: '+name,async()=>{
 const f=fixture(true,undefined,{...options,deadline:300}),r=await f.run();
 assert.deepEqual([r.status,r.effect_possible,r.cleanup_complete,r.verified,r.node_context],['AMBIGUOUS',true,false,false,null]);
 assert.match(r.error??'',reason);assert.doesNotMatch(r.error,/\n/);assert.equal(r.variables,undefined);
});
