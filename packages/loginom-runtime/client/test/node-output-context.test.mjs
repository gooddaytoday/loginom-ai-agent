import {decodePortCell,makeNodeVariableOutputCode} from '../lib/node-port-output.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {chromium} from 'playwright-core';
import {readVariableRecords,readOutputContext,makeNodeOutputContextCode} from '../lib/node-output-context.mjs';
const portGuid='11111111-1111-1111-1111-111111111111',viewGuid='22222222-2222-2222-2222-222222222222';
function fixture(surface='graph') {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;TF-1',navigation_path:[]},node:{node_id:'node'}};
 const base={verified:true,surface,tid:'MF;TF-1;Graph;Import',document_id:'doc',workflow_id:'flow',node_id:'node'};
 const elements=new Map(),el=tid=>{const e={getAttribute:k=>k==='data-tid'?tid:null,contains:x=>e.children?.includes(x)};elements.set(tid,e);return e;};
 const port=el(base.tid+';Output_Data-7');port.querySelectorAll=()=>[{getAttribute:k=>k==='href'?'/output_table_active.svg':null}];
 const cell={},node={FGuid:'node',FCell:cell,FPorts:[{FCollection:[{FGuid:portGuid,FCell:{},FDisplayName:'Data'}]}]};
 const d={FNodes:{FCollection:[node]},FmxGraph:{container:{contains:e=>e===port},getSelectionCells:()=>[cell],view:{getState:()=>({shape:{node:port}})}}};
 const panelEl=el('MF;TF-1;ViewsForm;cntPorts;'+portGuid),panel={el:{dom:panelEl}},nativeCard=el('MF;TF-1;ViewsForm;ViewerCard');panelEl.children=[nativeCard];
 const table=el('MF;TF-1;ViewsForm;BrowseView');class BrowseView{};class BrowseViewVendor{};
 const desc={Vendor:new BrowseViewVendor(),PortPanel:panel,ViewerCard:{FView:{el:{dom:nativeCard}}},BaseView:Object.assign(new BrowseView(),{FView:{el:{dom:table}}})};
 const model={FDiagram:d,FPortList:{[portGuid]:{Type:0,Panel:panel}},FViewDescList:{[viewGuid]:desc},FActiveViewGuid:viewGuid};
 const Workspace={getActiveTab:()=>({Controller:{FController:model}})};
 const app={Application:{FInstance:{FMainForm:{Items:{Workspace}}}}};
 const copies=[];
 const document={querySelectorAll:q=>{const tid=JSON.parse(q.slice(10,-1)),e=elements.get(tid),matches=[...(e?[e]:[]),...copies.filter(c=>c.getAttribute('data-tid')===tid)];return {length:matches.length,...matches,[Symbol.iterator]:function*(){yield*matches;}};}};
 const context=vm.createContext({document,bg:{app}});
 const page={evaluate:(fn,arg)=>structuredClone(vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context))};
 return {binding,base,node,d,model,desc,panelEl,table,port,copies,page,readNode:async()=>({...base})};
}
test('native output IDs retain public order and distinguish selection from activation',async()=>{
 const f=fixture(),r=await readOutputContext(f.page,f.binding,f.readNode);assert.equal(r.verified,true);
 assert.equal(r.ports[0].native_index,7);assert.equal(r.ports[0].index,0);assert.equal(r.ports[0].port_guid,portGuid);
 assert.equal(r.node_selected,true);assert.equal(r.ports[0].active,true);assert.equal(r.execution_freshness_verified,false);
});
test('view descriptors bind the active table to a native port panel, not its title',async()=>{
 const f=fixture('views'),r=await readOutputContext(f.page,f.binding,f.readNode);assert.equal(r.verified,true);
 assert.deepEqual(r.tables.map(t=>[t.port_guid,t.view_guid,t.active]),[[portGuid,viewGuid,true]]);
 assert.equal(r.execution_freshness_verified,false);
});
test('native descriptor without its UI card retains only pending panel proof',async()=>{
 const f=fixture('views');delete f.desc.ViewerCard;
 const r=await readOutputContext(f.page,f.binding,f.readNode);
 assert.equal(r.verified,false);assert.equal(r.reason,'table_card_pending');assert.equal(r.tables.length,0);
 assert.deepEqual(r.pending_tables,[{port_guid:portGuid,view_guid:viewGuid}]);
 assert.equal(r.port_panels[0].port_guid,portGuid);assert.equal(r.node_context.verified,true);
 assert.equal(r.execution_freshness_verified,false);
});
test('missing UI card does not hide a foreign panel or another invalid descriptor',async()=>{
 const f=fixture('views');delete f.desc.ViewerCard;f.desc.PortPanel={el:{dom:f.panelEl}};
 const r=await readOutputContext(f.page,f.binding,f.readNode);assert.equal(r.reason,'table_card_binding');
 assert.equal(r.pending_tables,undefined);
 const g=fixture('views');g.model.FViewDescList['33333333-3333-3333-3333-333333333333']={...g.desc};
 delete g.desc.ViewerCard;g.panelEl.children=[];
 const other=await readOutputContext(g.page,g.binding,g.readNode);
 assert.equal(other.reason,'table_card_binding');assert.equal(other.card_state,'foreign_or_invalid_card');
 assert.equal(other.pending_tables,undefined);
});
for(const [name,change] of Object.entries({
 foreign_panel:f=>f.desc.PortPanel={el:{dom:f.panelEl}},foreign_card:f=>f.panelEl.children=[],
 foreign_table:f=>f.desc.BaseView.FView.el.dom={getAttribute:()=> 'MF;TF-2;ViewsForm;BrowseView'},
 duplicate_port_id:f=>f.model.FPortList.other=f.model.FPortList[portGuid],
}))test('output context rejects '+name,async()=>{const f=fixture('views');change(f);assert.equal((await readOutputContext(f.page,f.binding,f.readNode)).verified,false);});
test('a node change between the two read guards invalidates the result',async()=>{
 const f=fixture();let calls=0;const r=await readOutputContext(f.page,f.binding,async()=>({...f.base,node_id:++calls===1?'node':'other'}));assert.equal(r.reason,'node_context_changed');
});
test('unverified prepared context stops before reading UI data',async()=>{
 let calls=0;const r=await readOutputContext({evaluate:()=>{calls++}}, {},async()=>({verified:false}));assert.equal(r.verified,false);assert.equal(calls,0);
 assert.throws(()=>makeNodeOutputContextCode({}));
});

test('a second native Table card retains descriptor identity with its numbered tid',async()=>{
 const f=fixture('views');f.desc.ViewerCard.FView.el.dom.getAttribute=()=> 'MF;TF-1;ViewsForm;ViewerCard-1';
 const r=await readOutputContext(f.page,f.binding,f.readNode);assert.equal(r.verified,true);assert.equal(r.tables[0].view_guid,viewGuid);
});
for(const suffix of ['-other',';foreign','-1;child'])test('card suffix refuses '+suffix,async()=>{
 const f=fixture('views');f.desc.ViewerCard.FView.el.dom.getAttribute=()=> 'MF;TF-1;ViewsForm;ViewerCard'+suffix;
 assert.equal((await readOutputContext(f.page,f.binding,f.readNode)).verified,false);
});

for(const suffix of ['', '_no_automapping'])for(const state of ['active','inactive','warning','error','hover','unknown'])
test('output activity with icon '+state+suffix,async()=>{
 const f=fixture();f.port.querySelectorAll=()=>[{getAttribute:k=>k==='href'?'/output_table_'+state+suffix+'.svg':null}];
 const r=await readOutputContext(f.page,f.binding,f.readNode);assert.equal(r.verified,true);assert.equal(r.ports[0].active,state==='active');
});

for(const [label,href,status,wantIcon,wantActive,wantState] of [
 ['active+1','/output_table_active.svg',1,'output_table_active.svg',true,'active'],
 ['active_no_automapping+1','/output_table_active_no_automapping.svg',1,'output_table_active_no_automapping.svg',true,'active'],
 ['warning+2','/output_table_warning.svg',2,'output_table_warning.svg',false,'partial_warning'],
 ['warning_no_automapping+2','/output_table_warning_no_automapping.svg',2,'output_table_warning_no_automapping.svg',false,'partial_warning'],
 ['warning+1 contradiction','/output_table_warning.svg',1,'output_table_warning.svg',false,'inconsistent'],
 ['active+2 contradiction','/output_table_active.svg',2,'output_table_active.svg',true,'inconsistent'],
 ['unknown+1','/unknown.svg',1,'unknown.svg',false,'unknown'],
 ['unknown+2','/unknown.svg',2,'unknown.svg',false,'unknown'],
 ['missing href/xlink:href',null,2,null,false,'unknown'],
 ['empty href','',2,null,false,'unknown'],
 ['active without FStatus','/output_table_active.svg',undefined,'output_table_active.svg',true,'unknown'],
 ['inactive+0','/output_table_inactive.svg',0,'output_table_inactive.svg',false,'inactive'],
 ['inactive+1 contradiction','/output_table_inactive.svg',1,'output_table_inactive.svg',false,'inconsistent'],
 ['error+3','/output_table_error.svg',3,'output_table_error.svg',false,'error'],
 ['error+1 contradiction','/output_table_error.svg',1,'output_table_error.svg',false,'inconsistent'],
 ['hover+0','/output_table_hover.svg',0,'output_table_hover.svg',false,'hover'],
 ['hover+1 contradiction','/output_table_hover.svg',1,'output_table_hover.svg',false,'inconsistent'],
])test('output table_state classifies '+label,async()=>{
 const f=fixture();
 f.node.FPorts[0].FCollection[0].FStatus=status;
 f.port.querySelectorAll=()=>[{getAttribute:k=>k==='href'?href:null}];
 const r=await readOutputContext(f.page,f.binding,f.readNode);
 assert.equal(r.verified,true);
 assert.equal(r.ports[0].port_icon,wantIcon);
 assert.equal(r.ports[0].native_status,status===undefined?null:status);
 assert.equal(r.ports[0].active,wantActive);
 assert.equal(r.ports[0].table_state,wantState);
});

test('makeNodeOutputContextCode executes cleanly in a fresh VM without external helpers',async()=>{
 const f=fixture();
 f.node.FPorts[0].FCollection[0].FStatus=2;
 f.port.querySelectorAll=()=>[{getAttribute:k=>k==='xlink:href'?'/icons/output_table_warning.svg':null}];
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'x',label:'Flow'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const code=makeNodeOutputContextCode(binding);
 const fn=new Function('return ('+code+')')();
 const origEval=f.page.evaluate;
 const r=await fn({evaluate:async(inner,arg)=>{
  if(inner.toString().includes('tableIconStates'))return origEval(inner,arg);
  return {...f.base};
 }});
 assert.equal(r.verified,true);
 assert.equal(r.ports[0].port_icon,'output_table_warning.svg');
 assert.equal(r.ports[0].native_status,2);
 assert.equal(r.ports[0].table_state,'partial_warning');
});

for(const inside of [false,true])test('graph output inventory '+(inside?'rejects a duplicate inside the native canvas':'ignores an outline copy outside the native canvas'),async()=>{
 const f=fixture(),copy={getAttribute:k=>f.port.getAttribute(k)};f.copies.push(copy);
 f.d.FmxGraph.container.contains=e=>e===f.port||(inside&&e===copy);
 const r=await readOutputContext(f.page,f.binding,f.readNode);
 assert.equal(r.verified,!inside);if(inside)assert.equal(r.reason,'port_identity');else assert.equal(r.ports.length,1);
});

function variableStore(){
 const values=[[1,false],[4,0],[5,''],[5,null]];
 const items=values.map(([DataType,ValueVariant],Index)=>({isModel:true,data:{ID:Index,Index,Name:'v'+Index,DisplayName:'V'+Index,DataType,ValueVariant,DisplayValue:ValueVariant,ValueIsNull:ValueVariant===null,OriginType:1}}));
 return {items,complete:true,loadCount:1,getTotalCount:()=>items.length,isLoading:()=>false,getCount:()=>items.length,getData:()=>({items})};
}
test('W1 Variant requires native cells for the full inventory and never falls back to the JS number',()=>{
 const s=variableStore();s.items[1].data.DataType=6;s.items[1].data.ValueVariant=2;
 assert.throws(()=>readVariableRecords(s,'preview',decodePortCell),/metadata/);
 const metadata=readVariableRecords(s,'preview',decodePortCell,false,{metadataOnly:true});
 assert.equal(metadata.variables[1].type,'variant');assert.equal(metadata.variables[1].cell,undefined);
 const cell={type:'variant',cell_type:'integer',value:'2',precision:'exact_native',is_null:false,native:{tag:3,encoding:'signed-int32-le',bytes_le:'02000000',bits:32}};
 const cells=Array(s.items.length);cells[1]=cell;
 assert.equal(readVariableRecords(s,'preview',decodePortCell,false,{variantCells:cells}).variables[1].cell,cell);
 for(const bad of [[],[cell],Array(s.items.length).fill({...cell,precision:'unverified'}),Array(s.items.length).fill({...cell,cell_type:undefined})])
  assert.throws(()=>readVariableRecords(s,'preview',decodePortCell,false,{variantCells:bad}),/native Variant/);
 assert.equal(readVariableRecords(s,'values',decodePortCell,false,{variantCells:cells}).variables[1].cell,cell);
 assert.throws(()=>readVariableRecords(s,'values',decodePortCell),/metadata/);
 s.items[1].data.ValueVariant=undefined;
 assert.throws(()=>readVariableRecords(s,'preview',decodePortCell,false,{variantCells:cells}),/not loaded/);
});
for(const mode of ['preview','values'])test('W1 complete native variable inventory distinguishes NULL, false, zero and empty string: '+mode,()=>{
 const s=variableStore(),r=readVariableRecords(s,mode,decodePortCell);
 assert.deepEqual(r.variables.map(v=>v.cell.value),[false,'0','',null]);assert.deepEqual(r.variables.map(v=>v.cell.is_null),[false,false,false,true]);
 assert.deepEqual(r.completeness,{count:4,store_count:4,unique_ids:4,loaded:true});
});
for(const fault of ['loading','truncated','duplicate-id','duplicate-name','unsupported','unloaded','unsafe-integer','foreign-origin'])test('W1 refuses unproved variable inventory: '+fault,()=>{
 const s=variableStore();
 if(fault==='loading')s.isLoading=()=>true;if(fault==='truncated')s.getCount=()=>5;
 if(fault==='duplicate-id')s.items[1].data.ID=0;if(fault==='duplicate-name')s.items[1].data.Name='v0';
 if(fault==='unsupported')s.items[0].data.DataType=6;if(fault==='unloaded')s.items[1].data.ValueVariant=undefined;
 if(fault==='unsafe-integer')s.items[1].data.ValueVariant=Number.MAX_SAFE_INTEGER+1;if(fault==='foreign-origin')s.items[0].data.OriginType=0;
 assert.throws(()=>readVariableRecords(s,fault==='foreign-origin'?'values':'preview',decodePortCell));
});
test('W1 executable variable reader refuses a fabricated execution before any browser call',()=>{
 assert.throws(()=>makeNodeVariableOutputCode({document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'tab',navigation_path:[]},node:{document_id:'doc',workflow_id:'wf',node_id:'n'}},{port:0,execution:{execution_id:'fake'}}));
});

test('W1 real values and preview use the existing finite binary64 decoder',()=>{
 const s=variableStore();s.items[1].data.DataType=3;s.items[1].data.ValueVariant=3.5;
 assert.equal(readVariableRecords(s,'preview',decodePortCell).variables[1].cell.value,3.5);
 s.items[1].data.DisplayValue=3.5;assert.equal(readVariableRecords(s,'values',decodePortCell).variables[1].cell.value,3.5);
 s.items[1].data.ValueVariant=Infinity;assert.equal(readVariableRecords(s,'preview',decodePortCell).variables[1].cell.non_finite,'Infinity');
 for(const patch of [{complete:false},{loadCount:0},{getTotalCount:()=>8}])assert.throws(()=>readVariableRecords({...variableStore(),...patch},'preview',decodePortCell));
});
test('W1 local datetime values retain civil milliseconds and typed NULL through W2 decoder',{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:30000,
},async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});t.after(()=>browser.close());
 for(const timezoneId of ['UTC','Europe/Moscow']){
  const context=await browser.newContext({timezoneId});t.after(()=>context.close());const page=await context.newPage();
  const results=await page.evaluate(({storeCode,readCode,decodeCode})=>{
   const store=eval('('+storeCode+')')(),read=eval('('+readCode+')'),decode=eval('('+decodeCode+')');
   store.items[1].data.DataType=2;store.items[1].data.DisplayValue=new Date(2026,10,5,5,47,52,160);
   const value=read(store,'values',decode).variables[1];store.items[1].data.ValueIsNull=true;
   return [value,read(store,'values',decode).variables[1]];
  },{storeCode:variableStore.toString(),readCode:readVariableRecords.toString(),decodeCode:decodePortCell.toString()});
  assert.equal(results[0].type,'datetime');assert.equal(results[0].cell.value,'2026-11-05T05:47:52.160');assert.equal(results[0].cell.precision,'millisecond');assert.equal(results[1].cell.is_null,true);
 }
});

test('native delete leaves old Index values: tolerated only with the explicit option and only in increasing order',()=>{
 const s=variableStore();s.items.splice(1,1);
 assert.throws(()=>readVariableRecords(s,'values',decodePortCell),/record metadata/);
 const r=readVariableRecords(s,'values',decodePortCell,true);
 assert.deepEqual(r.variables.map(v=>[v.name,v.index]),[['v0',0],['v2',1],['v3',2]]);
 s.items.reverse();assert.throws(()=>readVariableRecords(s,'values',decodePortCell,true),/record metadata/);
});
