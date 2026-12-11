import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {decodePortCell,makeNodePortOutputCode,readNodePortOutput,variantCapability} from '../lib/node-port-output.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {collectNativeRuntime} from '../lib/collapse-native-runtime.mjs';
import {nativeRuntimePins} from '../lib/collapse-native-runtime-pins.mjs';
import {directNativeRuntimePins} from '../lib/direct-source-native-pins.mjs';
import {decodeVariantFrame} from '../lib/variant-native-decode.mjs';
import {adaptCell} from '../lib/variant-native-values.mjs';

const portGuid='11111111-1111-1111-1111-111111111111';
const execution={verified:true,cleanup_complete:true,status:'completed',owner_verified:true,execution_id:'doc:root:1',group_id:'1',process_id:'1.1',process_record_id:'child'};
function fixture({rows=[[{constructor:{name:'Int64'},toString:()=> '9007199254740993'},1.2345678901234567,'']],types=[4,3,5],clock,treeOutput=false,treeRows=1,batch,getValueAsString,build='7.4.2'}={}) {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const rpcCalls=[],uiCalls=[],disposed=[],elements=new Map();
 const el=tid=>{const e={id:tid,getAttribute:k=>k==='data-tid'?tid:null,classList:{contains:k=>k==='x-tab-active'},getBoundingClientRect:()=>({width:100,height:100}),contains:x=>e===x||e.children?.includes(x)};elements.set(tid,e);return e;};
 const crumb=el('MF;TF-1;cnrNaviMode;b.s_Scenario');crumb.textContent='Scenario';
 const tab=el(binding.workflow_ref.tab_tid),graph=el('MF;TF-1;ModelForm;cmpDiagram'),body=el('MF;TF-1;Graph;Import'),portDom=el(body.id+(treeOutput?';Output_DataTree-0':';Output_Data-0'));
 portDom.querySelectorAll=()=>[{getAttribute:k=>k==='href'?'/output_table_active.svg':null}];graph.children=[body,portDom];
 class PackageTreeNode{};class WorkFlowTreeNode{};class ModelForm{};
 const packageNode=new PackageTreeNode(),workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode}),session={};
 const proxy=(name,values)=>({...values,dispose:async()=>{disposed.push(name);}});
 const helper={FBaseProxy:null,$FData:null,$FCacheInitialized:false};
 const columnItems=types.map((type,i)=>proxy(['integerColumn','realColumn','stringColumn'][i]??'column'+i,{get_Name:async()=> ['I','R','S'][i]??'C'+i,get_DisplayName:async()=> ['I','R','S'][i]??'C'+i,get_DataType:async()=>type}));
 const integerColumn=columnItems[0],columns=proxy('columns',{get_Count:async()=>types.length,getItem:async i=>columnItems[i]});
 const dataSource=proxy('dataSource',{$S:session,$:{$OW:0,$O:10,$I:116},$FHelper:helper,get_RowCount:async()=>rows.length,get_Columns:async()=>columns,
  AsVariant:async(row,col)=>{rpcCalls.push([row,col]);helper.$FCacheInitialized=true;helper.$FData??={};return rows[row][col];}});helper.FBaseProxy=dataSource;
 if(batch)dataSource.$.$I=71;
 if(treeOutput){
  dataSource.$.$I=83;
  const scalar=proxy('leaf',{get_Name:async()=> 'flag',get_DisplayName:async()=> 'Flag',get_IsContainer:async()=>false,get_IsArray:async()=>false,get_DataType:async()=>1});
  const children=proxy('treeChildren',{get_Count:async()=>1,getItem:async()=>scalar});
  const treeRoot=proxy('treeRoot',{get_Name:async()=> 'Root',get_DisplayName:async()=> 'Root',get_IsContainer:async()=>true,get_IsArray:async()=>treeRows>1,get_SubNodes:async()=>children});
  const reader=proxy('treeReader',{GetRowCount:async()=>treeRows,GetContainerExists:async()=>true,AsVariant:async()=>false});
  dataSource.get_RootNodeDef=async()=>treeRoot;dataSource.GetReader=async()=>reader;
 }
 const output=proxy('output',{$S:session,$:{$OW:0,$O:9},QueryInterface:async()=>dataSource});
 const node={FGuid:'node',FCell:{},FStatus:1,FRunning:false,FLocked:false,data:{$S:session}};
 const port={FGuid:portGuid,FCell:{visible:true},FStatus:1,FType:1,FSubType:1,FParam:0,FPortIndex:0,parent:node,data:{$S:session,get_Output:async()=>output}};node.FPorts=[{FCollection:[port]}];
 if(treeOutput){port.FSubType=4;port.FCell.parent=node.FCell;}
 const rendered=new Map([[node.FCell,body],[port.FCell,portDom]]);
 const d={FNodes:{FCollection:[node]},FmxGraph:{container:graph,view:{getState:cell=>rendered.has(cell)?{shape:{node:rendered.get(cell)}}:null},getSelectionCells:()=>[node.FCell]}};
 const model=Object.assign(new ModelForm(),{FDiagram:d});
 const child={internalId:'child',data:{id:'1.1',Status:3,ErrorDetails:'',ModelNode:node.data},childNodes:[]};
 const group={internalId:'group',data:{id:'1',Status:3,ErrorDetails:'',loaded:true},childNodes:[child]};
 const root={internalId:'root',data:{loaded:true},childNodes:[group]},store={getRoot:()=>root,isLoading:()=>false};
 const tree=el('ConsoleForm;ProgressForm;trpProgress;treepanel;tree');
 const prep={document:null,id:'doc',receipts:new Map([['prepared',{phase:'verified',workflowId:'flow',tab,packageNode,nodeTargetWorkflowNode:workflow}]])};
 const document={querySelectorAll:q=>{if(q.startsWith('[data-tid^='))return [crumb];const tid=JSON.parse(q.slice(10,-1));return [...elements.values()].filter(e=>e.getAttribute('data-tid')===tid);}};prep.document=document;
 const app={Version:build,PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model,Node:{data:{node:workflow}}}})}}}}}};
 const context=vm.createContext({document,bg:{app,IBGDataSource:{},IBGDataTree:{__riid:83},rpc:{TIBGDataSourceRpcCachedInternal_Proxy:{GetValues:batch},TIBGDataSource_Proxy:{prototype:{GetValueAsString:getValueAsString}}}},Out:class {},location:{origin:'http://example.test'},__loginomDockPreparationV1:prep,Ext:{getCmp:id=>id===tree.id?{getStore:()=>store}:null},TextEncoder,getComputedStyle:()=>({visibility:'visible'}),Date:clock?class extends Date{static now(){return clock.now;}}:Date});
 const page={evaluate:async(fn,arg)=>structuredClone(await vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context))};
 const addPort=(port,tid)=>{
  node.FPorts[0].FCollection.push(port);
  if(tid){const dom=el(body.id+';'+tid);dom.querySelectorAll=portDom.querySelectorAll;graph.children.push(dom);rendered.set(port.FCell,dom);}
 };
 return {page,binding,columnItems,columns,node,port,portDom,integerColumn,dataSource,helper,child,group,root,store,output,disposed,rpcCalls,uiCalls,addPort,run:request=>vm.runInNewContext('('+makeNodePortOutputCode(binding,request,{origin:'http://example.test',build,deadline:Date.now()+10000})+')')(page)};
}

test('a replaced active port refuses before acquiring native data',async()=>{
 const f=fixture(),request={port:0,execution,sampleRows:1,requireExactNumbers:true};
 const foreign=await f.run({...request,expectedPortGuid:'foreign'});
 assert.equal(foreign.reason,'port_binding_changed');
 assert.equal(foreign.cleanup_complete,true);
 assert.deepEqual(f.rpcCalls,[]);
 assert.deepEqual(f.disposed,[]);
 const owned=await f.run({...request,expectedPortGuid:f.port.FGuid});
 assert.equal(owned.verified,true,JSON.stringify(owned));
 assert.equal(owned.output.port_guid,f.port.FGuid);
});

test('tree_io serialized reader retains completed-port ownership and disposes every acquired proxy',async()=>{
 const f=fixture({treeOutput:true}),result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.verified,true,JSON.stringify(result));assert.equal(result.cleanup_complete,true);
 assert.equal(result.output.port_kind,'tree');assert.equal(result.output.tree.instances[1].value,false);
 assert.equal(result.output.freshness_basis,'completed_execution_port_source');assert.equal(result.output.tree.complete,true);
 assert.deepEqual(f.disposed.sort(),['dataSource','leaf','output','treeChildren','treeReader','treeRoot']);
 assert.equal(Object.hasOwn(result.output,'row_count'),false);assert.deepEqual(f.rpcCalls,[]);
});
test('schema-only read returns an incomplete port and never acquires an instance reader',async()=>{
 const f=fixture({treeOutput:true});
 f.dataSource.GetReader=async()=>assert.fail('schema-only read must skip the instance reader');
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true,treeSchemaOnly:true});
 assert.equal(result.verified,true,JSON.stringify(result));
 assert.equal(result.output.sample_complete,false);
 assert.deepEqual(Object.keys(result.output.tree),['schema']);
 assert.deepEqual(f.disposed.sort(),['dataSource','leaf','output','treeChildren','treeRoot']);
});

test('private schema-only requests require tree port 0, zero rows and no windows',()=>{
 const f=fixture({treeOutput:true}),opts={origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000};
 const request={port:0,execution,sampleRows:0,requireExactNumbers:true,treeSchemaOnly:true};
 for(const extra of [{port:1},{sampleRows:1},{rowOffset:0},{treePreview:true},{treeSchemaOnly:false}]){
  assert.throws(()=>makeNodePortOutputCode(f.binding,{...request,...extra},opts),/Exact bounded/);
 }
});

test('completed native execution returns the ordered first 256 tree instances as a preview',async()=>{
 for(const rows of [127,257]){
  const f=fixture({treeOutput:true,treeRows:rows});
  const result=await f.run({port:0,execution,sampleRows:100,requireExactNumbers:true,treePreview:true});
  assert.equal(result.verified,true,JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.sample_complete,rows===127);
  const tree=result.output.tree;
  assert.equal(tree.complete,rows===127);
  assert.equal(tree.node_count,rows===127?255:256);
  assert.equal(tree.node_count,tree.instances.length);
  assert.equal(tree.instances[2].path,'/0/flag');
  assert.equal(tree.instances.at(-1).path,rows===127?'/126/flag':'/127');
  assert.ok(tree.instances.every(n=>n.children?.every(i=>tree.instances[i].parent===n.index)??true));
 }
});

for(const interfaceId of [141,71,116,undefined])test('tree source rejects an interface other than the requested native tree '+interfaceId,async()=>{
 const f=fixture({treeOutput:true});f.dataSource.$.$I=interfaceId;
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.reason,'source_binding');assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.disposed.sort(),['dataSource','output']);
});
test('tree source keeps session identity and the latest completed execution bound throughout reading',async()=>{
 for(const [change,cleanup] of [[f=>{f.dataSource.$S={};},true],[f=>{f.dataSource.$.$O++;},true],[f=>{f.child.data.Status=2;},false],[f=>{f.child.data.ModelNode={};},false]]){
  const f=fixture({treeOutput:true}),get=f.dataSource.get_RootNodeDef;
  f.dataSource.get_RootNodeDef=async()=>{const root=await get();change(f);return root;};
  const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
  assert.equal(result.verified,false);assert.equal(result.cleanup_complete,cleanup);assert.equal(Object.hasOwn(result,'output'),false);
 }
});
test('tree_io native schema RPC failure retains server text privately behind its bounded stage',async()=>{
 const f=fixture({treeOutput:true}),get=f.dataSource.get_RootNodeDef;
 f.dataSource.get_RootNodeDef=async()=>{const root=await get();root.get_Name=async()=>{throw Error('private server text');};return root;};
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.reason,'tree_rpc_schema_name');assert.equal(result.cleanup_complete,true);
 assert.equal(result.reason.includes('private server text'),false);
 assert.deepEqual(result.read_diagnostic,{stage:'schema_name',parameters:{},native_response:{name:'Error',message:'private server text'}});
 assert.deepEqual(f.disposed.sort(),['dataSource','output','treeRoot']);
});
test('serialized tree reader admits scalar arrays with owned source cleanup',async()=>{
 const f=fixture({treeOutput:true}),get=f.dataSource.get_RootNodeDef;
 f.dataSource.get_RootNodeDef=async()=>{const root=await get(),children=await root.get_SubNodes(),leaf=await children.getItem(0);
  leaf.get_IsArray=async()=>true;return root;};
 f.dataSource.GetReader=async()=>({GetRowCount:async()=>1,
  GetRowRange:async(index,parent,start,size)=>{assert.equal(index,1);assert.equal(parent,0);start.$=7;size.$=2;},
  AsVariant:async(index,row)=>{assert.equal(index,1);return row===7?false:true;},dispose:async()=>f.disposed.push('treeReader')});
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.verified,true,JSON.stringify(result));assert.equal(result.cleanup_complete,true);
 assert.deepEqual(result.output.tree.instances.slice(2).map(n=>n.value),[false,true]);
 assert.deepEqual(f.disposed.sort(),['dataSource','leaf','output','treeChildren','treeReader','treeRoot']);
});
test('tree_io bounds Saltarelle native exception messages in the private diagnostic',async()=>{
 const f=fixture({treeOutput:true}),get=f.dataSource.get_RootNodeDef;
 f.dataSource.get_RootNodeDef=async()=>{const root=await get();root.get_Name=async()=>{throw {constructor:{__typeName:'rpc.NativeException'},get_message:()=> 'x'.repeat(2000)};};return root;};
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.reason,'tree_rpc_schema_name');assert.equal(result.read_diagnostic.native_response.name,'rpc.NativeException');
 assert.equal(result.read_diagnostic.native_response.message,'x'.repeat(512));assert.equal(result.cleanup_complete,true);
});
test('tree_io late acquired schema is disposed when the original deadline expires',async()=>{
 const clock={now:Date.now()},f=fixture({treeOutput:true,clock}),get=f.dataSource.get_RootNodeDef;
 f.dataSource.get_RootNodeDef=async()=>{const root=await get();clock.now+=20000;return root;};
 const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.reason,'deadline');assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.disposed.sort(),['dataSource','output','treeRoot']);
});
test('tree_io rejects a foreign completed process before acquiring the tree source',async()=>{
 const f=fixture({treeOutput:true});f.child.data.ModelNode={};
 assert.equal((await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true})).verified,false);
 assert.deepEqual(f.disposed,[]);
});
test('reads a completed interface 71 table in one server batch at the requested offset',async()=>{
 const integer={constructor:{name:'Int64'},toString:()=> '9007199254740993'};
 const f=fixture({rows:[[],[],[]],types:[5,3,4,5,1],batch:async(source,offset,count,...out)=>{
  assert.equal(source,f.dataSource);assert.equal(offset,1);assert.equal(count,2);
  const values=[[[false,true],[false,false],[false,false],[false,false],[false,true]],[[true,false]],[],[[-0,1.2345678901234567]],[[integer,0]],[['one',''],['two','three']],[]];
  out.forEach((result,index)=>{result.value=values[index];});
 }});
 const result=await f.run({port:0,execution,rowOffset:1,sampleRows:2,requireExactNumbers:true});
 assert.equal(result.verified,true,JSON.stringify(result));assert.equal(result.cleanup_complete,true);
 assert.deepEqual(result.output.sample.map(row=>row.map(cell=>cell.value??null)),[['one',-0,'9007199254740993','two',true],[null,1.2345678901234567,'0','three',null]]);
 assert.equal(result.output.sample[0][1].decimal,'-0');assert.deepEqual(f.rpcCalls,[]);
});

test('interface 71 reads full text from the bound source when the column only exposes metadata',async()=>{
 const text='{"response":"'+'я'.repeat(7000)+'"}',prefix=text.slice(0,4999)+'…',calls=[];
 const f=fixture({rows:[[],[]],types:[4,5],batch:async(_source,_offset,_count,...out)=>{
  const matrices=[[[false],[false]],[],[],[],[[0]],[[prefix]],[]];
  out.forEach((arg,i)=>{arg.value=matrices[i];});
 },getValueAsString:async function(row,column,out){
  assert.equal(this,f.dataSource);calls.push([row,column]);out.$=text;return true;
 }});
 const r=await f.run({port:0,execution,rowOffset:1,sampleRows:1,requireExactNumbers:true});
 assert.equal(r.verified,true,JSON.stringify(r));assert.equal(r.output.sample[0][1].value,text);
 assert.deepEqual(calls,[[1,1]]);assert.equal(r.cleanup_complete,true);
});

test('interface 71 rejects a missing full string without publishing the batch prefix',async()=>{
 const f=fixture({rows:[[]],types:[5],batch:async(_source,_offset,_count,...out)=>{
  const matrices=[[[false]],[],[],[],[],[['prefix…']],[]];
  out.forEach((arg,i)=>{arg.value=matrices[i];});
 },getValueAsString:async(_row,_column,out)=>{out.$='';return false;}});
 const r=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(r.verified,false);assert.equal(r.output,undefined);assert.equal(r.cleanup_complete,true);
});

test('does not return a fresh table when the server batch omits a null flag',async()=>{
 const f=fixture({rows:[[]],types:[5],batch:async(_source,_offset,_count,...out)=>{
  const values=[[Array(1)],[],[],[],[],[['visible']],[]];
  out.forEach((result,index)=>{result.value=values[index];});
 }});
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.deepEqual(result,{verified:false,cleanup_complete:true,reason:'source_batch_shape'});
});

test('reads_bound_port_without_table',async()=>{
 const f=fixture(),result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);
 assert.equal(result.output.freshness_basis,'completed_execution_port_source');
 assert.deepEqual(result.output.sample[0].map(c=>c.value),['9007199254740993',1.2345678901234567,'']);
 assert.deepEqual(f.uiCalls,[]);
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.disposed.sort(),['columns','dataSource','integerColumn','output','realColumn','stringColumn']);
});

test('internal windows read shifted native rows without changing the default response',async()=>{
 const f=fixture({rows:[[1,0,'first'],[2,-0,'middle'],[3,1e-300,'last']]});
 const request={port:0,execution,sampleRows:2,requireExactNumbers:true};
 const initial=await f.run(request);
 assert.equal(Object.hasOwn(initial.output,'row_offset'),false);
 assert.equal(Object.hasOwn(initial.output,'window_binding'),false);
 f.rpcCalls.length=0;
 const shifted=await f.run({...request,rowOffset:1});
 assert.equal(shifted.verified,true);assert.equal(shifted.cleanup_complete,true);
 assert.deepEqual(shifted.output.sample.map(row=>row.map(c=>c.value)),[['2',-0,'middle'],['3',1e-300,'last']]);
 assert.equal(shifted.output.sample[0][1].decimal,'-0');
 assert.equal(shifted.output.row_offset,1);assert.equal(shifted.output.next_row_offset,3);
 assert.equal(shifted.output.sample_complete,false);
 assert.equal(shifted.output.window_binding.process_record_id,execution.process_record_id);
 assert.deepEqual(f.rpcCalls,[[1,0],[1,1],[1,2],[2,0],[2,1],[2,2]]);
 assert.equal(JSON.stringify(await f.run(request)),JSON.stringify(initial));
});

test('internal offset preserves per-window ownership and rejects invalid bounds',async()=>{
 const request={port:0,execution,sampleRows:1,requireExactNumbers:true};
 for(const rowOffset of [-1,0.5,NaN,undefined,Number.MAX_SAFE_INTEGER+1])
  assert.throws(()=>fixture().run({...request,rowOffset}),/Exact bounded/);
 const f=fixture();
 const outside=await f.run({...request,rowOffset:2});
 assert.equal(outside.verified,false);assert.equal(outside.reason,'row_offset');
 assert.deepEqual(f.rpcCalls,[]);
 f.port.parent={...f.node};
 assert.equal((await f.run({...request,rowOffset:0})).verified,false);
});

test('cold stitches production byte-limited windows and rejects a changed execution at the boundary',async()=>{
 const {readColdPortWindows}=await import('../../../../scripts/node-acceptance/cold-reader-policy.mjs');
 const {matchExpectedOutputs}=await import('../../../../scripts/node-acceptance/expected-outputs.mjs');
 const rows=Array.from({length:100},(_,i)=>[i+1,i%7===0?-0:1e-300,('row '+i+' ').padEnd(6000,'я')]);
 const f=fixture({rows});f.columnItems[2].AsString=async i=>rows[i][2];
 const node=f.binding.node,offsets=[];
 const channel={async readOutputPort(request){offsets.push(request.rowOffset);
  return JSON.parse(JSON.stringify(await f.run(request)));}};
 const data=await readColdPortWindows(channel,{node,execution,port:0,rowCount:100});
 assert.ok(offsets.length>1);assert.equal(offsets[0],0);
 assert.equal(data.sample.length,100);assert.equal(data.sample_complete,true);
 for(let i=0;i<100;i++){
  assert.equal(data.sample[i][0].value,String(i+1));assert.equal(data.sample[i][2].value,rows[i][2]);
  assert.equal(data.sample[i][1].decimal,i%7===0?'-0':'1e-300');
 }
 const want={output_node_type:'transform.calculator',ordered:true,columns:data.schema,rows:rows.map(r=>({I:r[0],R:r[1],S:r[2]}))};
 const actual={node,type:want.output_node_type,output_port:0,data};
 assert.equal(matchExpectedOutputs([actual],[want]).length,1);
 const bad=structuredClone(actual);bad.data.sample[99][2].value=rows[99][2].slice(0,-1);
 assert.throws(()=>matchExpectedOutputs([bad],[want]));
 offsets.length=0;
 const changed={async readOutputPort(request){if(request.rowOffset>0)f.child.data.Status=2;return channel.readOutputPort(request);}};
 await assert.rejects(()=>readColdPortWindows(changed,{node,execution,port:0,rowCount:100}),/COLD_PORT_WINDOW/);
 assert.equal(offsets.length,2);
});

test('full count comes from the completed data source even above the million-row UI buffer cap',async()=>{
 const f=fixture();f.dataSource.get_RowCount=async()=>7692308;
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(result.output.row_count,7692308);
 assert.equal(result.output.sample_rows,1);assert.equal(result.output.sample_complete,false);
 assert.deepEqual(f.uiCalls,[]);assert.equal(result.cleanup_complete,true);
});

for(const boundary of ['name','label','type'])for(const change of ['deadline','session'])test('stops metadata RPCs after '+boundary+' when '+change+' changes',async()=>{
 const clock={now:Date.now()},f=fixture({clock}),sent=[];
 for(const [method,step] of [['get_Name','name'],['get_DisplayName','label'],['get_DataType','type']]){
  const read=f.integerColumn[method];
  f.integerColumn[method]=async()=>{
   sent.push(step);const result=await read();
   if(step===boundary){if(change==='deadline')clock.now+=20000;else f.dataSource.$S={};}
   return result;
  };
 }
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.deepEqual(sent,['name','label','type'].slice(0,['name','label','type'].indexOf(boundary)+1));
 assert.deepEqual(result,{verified:false,cleanup_complete:true,reason:change==='deadline'?'deadline':'source_session'});
 assert.deepEqual(f.rpcCalls,[]);
 assert.deepEqual(f.disposed.sort(),['columns','dataSource','integerColumn','output']);
});

test('reads native tabular output with FParam 2',async()=>{
 const f=fixture();f.port.FParam=2;
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(result.cleanup_complete,true);
 assert.deepEqual(result.output.sample[0].map(c=>c.value),['9007199254740993',1.2345678901234567,'']);
 assert.equal(result.output.port_guid,portGuid);assert.equal(f.rpcCalls.length,3);
});

for(const [property,wrong] of [['FType',0],['FSubType',0],['FPortIndex',1]])test('FParam 2 preserves '+property+' guard',async()=>{
 const f=fixture();f.port.FParam=2;f.port[property]=wrong;
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.deepEqual(f.rpcCalls,[]);
});

test('refuses foreign port ownership without publishing values',async()=>{
 const f=fixture();f.port.parent={...f.node};
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.deepEqual(f.rpcCalls,[]);
});

test('refuses inactive output before data RPC',async()=>{
 const f=fixture();f.portDom.querySelectorAll=()=>[{getAttribute:()=>'/output_table_inactive.svg'}];
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.deepEqual(f.rpcCalls,[]);assert.equal(result.cleanup_complete,true);
});

test('refuses an older execution when the node has a newer process group',async()=>{
 const f=fixture();f.root.childNodes.push({internalId:'next',data:{id:'2',Status:3,ErrorDetails:'',loaded:true},childNodes:[{internalId:'next-child',data:{id:'2.1',ModelNode:f.node.data,Status:3,ErrorDetails:''},childNodes:[]}]});
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.deepEqual(f.rpcCalls,[]);
});

test('cache replacement during reading refuses values and disposes all proxies',async()=>{
 const f=fixture(),read=f.dataSource.AsVariant;
 f.dataSource.AsVariant=async(row,column)=>{const raw=await read(row,column);if(column===1)f.helper.$FData={};return raw;};
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.reason,'cache_changed');assert.equal(result.output,undefined);
 assert.equal(result.cleanup_complete,true);assert.equal(f.disposed.length,6);
});

test('cache reset during reading refuses values without exposing proxy state',async()=>{
 const f=fixture(),read=f.dataSource.AsVariant;
 f.dataSource.AsVariant=async(row,column)=>{const raw=await read(row,column);if(column===1)f.helper.$FCacheInitialized=false;return raw;};
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.reason,'cache_changed');assert.equal(result.output,undefined);
 assert.doesNotMatch(JSON.stringify(result),/\$FData|\$S|\$OW|\$O|cookie|session|9007199254740993/);
});


test('ordinary source column names do not introduce a new sensitive-name refusal',async()=>{
 const f=fixture();f.integerColumn.get_Name=async()=> 'TokenCount';
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(result.output.schema[0].name,'TokenCount');
});

test('shared channel reads the actual serialized native callback and keeps private handles out of its journal',async()=>{
 const {createNodeProcedure}=await import('../lib/node-procedure.mjs'),f=fixture(),records=[],calls=[];
 const operation={id:'shared',deadline:Date.now()+10000,cleanupConfirmed:true,action:{action_key:'node.apply',revision:'1'}};
 const channel=createNodeProcedure({operation,preparedNodeContext:f.binding,targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async r=>{records.push(r);return structuredClone(r)},execute:async code=>{calls.push(code);return vm.runInNewContext('('+code+')')(f.page);}});
 const result=await channel.readOutputPort({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(calls.length,1);assert.equal(operation.cleanupConfirmed,true);
 assert.deepEqual(result.output.sample[0].map(c=>c.value),['9007199254740993',1.2345678901234567,'']);
 assert.doesNotMatch(JSON.stringify(records),/\$FData|\$S|\$OW|\$O|cookie|session|dispose|QueryInterface/);
});

test('an already initialized cache cannot be replaced while metadata is read',async()=>{
 const f=fixture(),read=f.dataSource.get_Columns;f.helper.$FCacheInitialized=true;f.helper.$FData={};
 f.dataSource.get_Columns=async()=>{f.helper.$FData={};return read();};
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.equal(result.reason,'cache_changed');
 assert.equal(result.cleanup_complete,true);
});


for(const nativeNull of [true,false])test('Calculator cached NULL requires the current native NULL, nativeNull='+nativeNull,async()=>{
 const f=fixture({rows:[[null,0,false,'']],types:[4,4,1,5]});
 f.node.FIconCls='bg-vendor-icon-calcdata';
 f.dataSource.nativeNull=nativeNull;f.dataSource.nullChecks=[];
 const capability={read:(async function(source,{stable}){
  return {unsettled:false,async read(row,column){stable();source.nullChecks.push([row,column]);return {tag:source.nativeNull?1:20};}};
 }).toString()};
 const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:1,requireExactNumbers:true},
  {origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,capability);
 assert.equal(result.verified,nativeNull,JSON.stringify(result));
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.dataSource.nullChecks.map(row=>Array.from(row)),[[0,0]]);
 if(nativeNull)assert.deepEqual(result.output.sample[0].map(c=>c.value),[null,'0',false,'']);
 else {assert.match(result.reason,/calculator_output_cache_not_current/);assert.equal(result.output,undefined);}
 assert.ok(f.disposed.includes('dataSource'));assert.ok(f.disposed.includes('output'));
 assert.deepEqual(f.uiCalls,[]);
});

test('Calculator native NULL verification retains an unsettled getter and its proxies',async()=>{
 const f=fixture({rows:[[null]],types:[4]});f.node.FIconCls='bg-vendor-icon-calcdata';
 const capability={read:(async function(){return {unsettled:true,async read(){throw Error('native pending');}};}).toString()};
 const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:1,requireExactNumbers:true},
  {origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,capability);
 assert.equal(result.verified,false);assert.equal(result.cleanup_complete,false);
 assert.equal(result.reason,'variant_native_pending');assert.deepEqual(f.disposed,[]);
});

test('preserves_native_scalar_values',()=>{
 for(const type of ['integer','real','string','boolean','datetime','variant'])for(const raw of [null,undefined]){
  assert.deepEqual(decodePortCell(raw,type),{cell:{type,is_null:true,value:null,precision:'exact_null'},limitations:[]});
 }
 for(const text of ['-9223372036854775808','9223372036854775807','9007199254740993']){
  const integer=decodePortCell({constructor:{name:'Int64'},toString:()=>text},'integer');
  assert.deepEqual(integer,{cell:{type:'integer',is_null:false,value:text,representation:'decimal_integer',precision:'exact_integer'},limitations:[]});
 }
 for(const raw of [1.2345678901234567,5e-324,Number.MAX_VALUE,-0]){
  const real=decodePortCell(raw,'real');
  assert.ok(Object.is(real.cell.value,raw));
  assert.ok(Object.is(Number(JSON.parse(JSON.stringify(real.cell)).decimal),raw));
  assert.equal(real.cell.representation,'binary64');assert.equal(real.cell.precision,'17_significant_digits');
  assert.deepEqual(real.limitations,[]);
 }
 for(const raw of ['', ' ', '\u00a0', '\r\n']){
  const string=decodePortCell(raw,'string');
  assert.equal(string.cell.value,raw);assert.equal(string.cell.representation,'data_source_string');
  assert.equal(string.cell.precision,'source_text');assert.equal(Object.hasOwn(string.cell,'display_text'),false);
 }
 for(const raw of [true,false]){
  const boolean=decodePortCell(raw,'boolean');
  assert.equal(boolean.cell.value,raw);assert.equal(boolean.cell.representation,'data_source_boolean');
  assert.equal(boolean.cell.precision,'exact_boolean');assert.equal(Object.hasOwn(boolean.cell,'display_text'),false);
 }
});


test('marks_variant_unverified_and_nonfinite_exact',async()=>{
 // v040-nan-exact: non-finite binary64 is exact with an explicit marker.
 for(const raw of [NaN,Infinity,-Infinity]){
  const decoded=decodePortCell(raw,'real');
  assert.deepEqual(decoded,{cell:{type:'real',is_null:false,value:null,non_finite:String(raw),representation:'binary64_non_finite',precision:'exact_non_finite'},limitations:[]});
 }
 for(const [raw,text] of [[1,'1'],[-0,'-0'],['',''],[' \u00a0\r\n',' \u00a0\r\n'],[true,'true'],[false,'false'],[{constructor:{name:'UInt64'},toString:()=> '18446744073709551615'},'18446744073709551615']]){
  assert.deepEqual(decodePortCell(raw,'variant'),{cell:{type:'variant',is_null:false,display_text:text,representation:'formatted_display',precision:'unverified'},limitations:['variant_display_precision']});
 }
 const unknown={secret:'must not leak',toString:()=>{throw Error('VT_UNKNOWN is not text')}};
 assert.deepEqual(decodePortCell(unknown,'variant'),{cell:{type:'variant',is_null:false,representation:'formatted_display',precision:'unverified'},limitations:['variant_display_precision']});
 const rows=[[NaN,Infinity,-Infinity,1,unknown,null]],types=[3,3,3,6,6,6];
 const f=fixture({rows,types}),result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:false});
 assert.equal(result.verified,true);assert.equal(result.output.precision.numbers_verified,false);
 assert.deepEqual(result.output.precision.limitations,['variant_display_precision']);
 assert.equal(result.output.precision.strings,'data source text; existing secret redaction applies; original byte encoding is not attested');
 assert.doesNotMatch(JSON.stringify(result),/must not leak/);
 for(const [raw,type] of [[1,6],[unknown,6]]){
  const strict=await fixture({rows:[[raw]],types:[type]}).run({port:0,execution,sampleRows:1,requireExactNumbers:true});
  assert.equal(strict.verified,false);assert.equal(strict.output,undefined);assert.equal(strict.cleanup_complete,true);
 }
 const nulls=await fixture({rows:[[null]],types:[6]}).run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(nulls.verified,true);assert.equal(nulls.output.precision.numbers_verified,true);
});

test('rereads_strings_one_row_at_a_time',async()=>{
 const full='x'.repeat(20000),cached='x'.repeat(4999)+'…',f=fixture({rows:[[cached,cached],[cached,cached]],types:[5,6]});
 const started=[],pending=[],rowStarted=Promise.withResolvers();
 f.columnItems.forEach((column,i)=>{column.AsString=row=>{
  const deferred=Promise.withResolvers();started.push([row,i]);pending.push(deferred);
  if(started.length===2)rowStarted.resolve();
  return deferred.promise;
 };});
 const reading=f.run({port:0,execution,sampleRows:2,requireExactNumbers:false});
 await Promise.race([rowStarted.promise,reading]);
 assert.deepEqual(started,[[0,0],[0,1]]);assert.deepEqual(f.rpcCalls,[[0,0],[0,1]]);assert.deepEqual(f.disposed,[]);
 pending[0].resolve(full);pending[1].resolve(full);
 // A second row starts only after every full string in the first row settles.
 const secondRow=Promise.withResolvers();
 f.columnItems.forEach((column,i)=>{column.AsString=async row=>{started.push([row,i]);if(i===1)secondRow.resolve();return full;};});
 await secondRow.promise;
 const result=await reading;
 assert.equal(result.verified,true);assert.equal(result.output.sample[0][0].value,full);
 assert.equal(result.output.sample[0][1].display_text,full);assert.equal(result.output.sample_rows,2);
 assert.deepEqual(started,[[0,0],[0,1],[1,0],[1,1]]);assert.equal(f.disposed.length,5);
});

test('full_text_threshold_preserves_string_and_variant_values',async()=>{
 const texts=['a'.repeat(4999),'b'.repeat(5000),'c'.repeat(5001),'d'.repeat(20000),'real suffix…','🙂'.repeat(5001)];
 for(const type of [5,6]){
  const rows=texts.map(text=>[text]),f=fixture({rows,types:[type]}),calls=[];
  f.columnItems[0].AsString=async row=>{calls.push(row);return texts[row];};
  const result=await f.run({port:0,execution,sampleRows:rows.length,requireExactNumbers:type===5});
  assert.equal(result.verified,true);assert.deepEqual(result.output.sample.map(row=>row[0].value??row[0].display_text),texts);
  assert.deepEqual(calls,[1,2,3,4,5]);
 }
});

test('failed_full_text_waits_for_all_started_rpcs_and_publishes_no_prefix',async()=>{
 const f=fixture({rows:[['prefix…','prefix…'],['next…','next…']],types:[5,5]}),pending=[],started=Promise.withResolvers();
 let unsettled=0,disposedBeforeSettlement=false;
 f.columnItems.forEach(column=>{
  const dispose=column.dispose;column.dispose=async()=>{disposedBeforeSettlement||=unsettled>0;await dispose();};
  column.AsString=()=>{
   unsettled++;const deferred=Promise.withResolvers();pending.push(deferred);if(pending.length===2)started.resolve();
   return deferred.promise.finally(()=>unsettled--);
  };
 });
 const reading=f.run({port:0,execution,sampleRows:2,requireExactNumbers:true});
 await Promise.race([started.promise,reading]);assert.equal(pending.length,2);
 pending[0].reject(Error('AsString failed'));
 // Let the rejection propagate without settling the other controlled RPC.
 await new Promise(setImmediate);assert.deepEqual(f.disposed,[]);
 pending[1].resolve('complete text');
 const result=await reading;
 assert.equal(result.verified,false);assert.equal(result.output,undefined);assert.equal(result.cleanup_complete,true);
 assert.equal(disposedBeforeSettlement,false);assert.deepEqual(f.rpcCalls,[[0,0],[0,1]]);assert.equal(f.disposed.length,5);
});

test('empty_sources_and_zero_requested_rows_make_no_cell_rpc',async()=>{
 for(const rows of [[],[['unused…']]]){
  const f=fixture({rows,types:[5]});f.columnItems[0].AsString=()=>{throw Error('No cell read expected')};
  const result=await f.run({port:0,execution,sampleRows:0,requireExactNumbers:true});
  assert.equal(result.verified,true);assert.deepEqual(result.output.sample,[]);assert.deepEqual(f.rpcCalls,[]);
  assert.equal(result.output.sample_complete,rows.length===0);assert.equal(result.output.schema.length,1);
 }
 const f=fixture({rows:[],types:[5]}),result=await f.run({port:0,execution,sampleRows:100,requireExactNumbers:true});
 assert.equal(result.output.sample_complete,true);assert.deepEqual(f.rpcCalls,[]);
});

test('byte_budget_counts_full_utf8_values_and_stops_at_the_first_whole_row',async()=>{
 const exact='Ж'.repeat(262141);
 assert.equal(new TextEncoder().encode(JSON.stringify([[exact]])).length,524288);
 for(const first of [exact,exact+'x']){
  const f=fixture({rows:[['cached…'],['second…'],['third…']],types:[5]}),started=[];
  f.columnItems[0].AsString=async row=>{started.push(row);return row===0?first:'x'.repeat(20000);};
  const result=await f.run({port:0,execution,sampleRows:3,requireExactNumbers:true});
  assert.equal(result.verified,true);assert.equal(result.output.sample_complete,false);
  assert.equal(result.output.read_limit,'preview_cell_or_byte_budget');
  assert.equal(result.output.sample_rows,first===exact?1:0);assert.deepEqual(started,first===exact?[0,1]:[0]);
  if(first===exact)assert.equal(result.output.sample[0][0].value,exact);
 }
});

test('row_and_cell_limits_count_values_without_typed_metadata',async()=>{
 const unknown={secret:'not serialized'};
 for(const total of [100,101]){
  const f=fixture({rows:Array.from({length:100},()=>Array(total).fill(unknown)),types:Array(total).fill(6)});
  const result=await f.run({port:0,execution,sampleRows:100,requireExactNumbers:false});
  assert.equal(result.verified,true);assert.equal(result.output.sample_rows,total===100?100:99);
  assert.equal(result.output.sample_complete,total===100);assert.equal(f.rpcCalls.length,total===100?10000:9999);
  assert.equal(result.output.read_limit,total===100?undefined:'preview_cell_or_byte_budget');
  assert.equal(result.output.sample[0][0].is_null,false);assert.equal(Object.hasOwn(result.output.sample[0][0],'display_text'),false);
  assert.doesNotMatch(JSON.stringify(result),/not serialized/);
 }
 const f=fixture({rows:Array.from({length:101},()=>[null]),types:[5]});
 const result=await f.run({port:0,execution,sampleRows:100,requireExactNumbers:true});
 assert.equal(result.output.sample_rows,100);assert.equal(result.output.sample_complete,false);assert.equal(f.rpcCalls.length,100);
});

test('a_nonfitting_row_does_not_change_admitted_precision',async()=>{
 const first='x'.repeat(524272);
 assert.equal(new TextEncoder().encode(JSON.stringify([[first,null,null]])).length,524288);
 const f=fixture({rows:[['first…',null,null],['second…',1,Infinity]],types:[5,6,3]}),strings=[];
 f.columnItems[0].AsString=async row=>{strings.push(row);return row===0?first:'x'.repeat(20000);};
 const result=await f.run({port:0,execution,sampleRows:2,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(result.output.sample_rows,1);assert.equal(result.output.sample_complete,false);
 assert.equal(result.output.read_limit,'preview_cell_or_byte_budget');assert.equal(result.output.precision.numbers_verified,true);
 assert.deepEqual(result.output.precision.limitations,[]);assert.deepEqual(strings,[0,1]);
});

test('a_single_full_string_over_two_mebibytes_returns_the_row_budget',async()=>{
 const f=fixture({rows:[['prefix…']],types:[5]});f.columnItems[0].AsString=async()=> 'x'.repeat(2*1024*1024+1);
 const result=await f.run({port:0,execution,sampleRows:1,requireExactNumbers:true});
 assert.equal(result.verified,true);assert.equal(result.cleanup_complete,true);assert.deepEqual(result.output.sample,[]);
 assert.equal(result.output.sample_complete,false);assert.equal(result.output.read_limit,'preview_cell_or_byte_budget');
});


test('reader_applies_datetime_limitations_without_downgrading_numeric_precision',async()=>{
 // Browser date integration verifies this decoder result; here verify its reader contract.
 const ambiguousDate=()=>({cell:{type:'datetime',is_null:false,display_text:'2010-03-28T03:30:00.000',representation:'formatted_display',precision:'unverified'},limitations:['datetime_display_precision']});
 for(const requireExactNumbers of [false,true]){
  const f=fixture({rows:[[new Date('2010-03-28T00:30:00.000Z')]],types:[2]});
  const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:1,requireExactNumbers},{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,ambiguousDate);
  assert.equal(result.verified,!requireExactNumbers);assert.equal(result.cleanup_complete,true);
  if(requireExactNumbers){assert.equal(result.output,undefined);assert.equal(result.reason,'unverified_precision');continue;}
  assert.equal(result.output.precision.numbers_verified,true);
  assert.deepEqual(result.output.precision.limitations,['datetime_display_precision']);
 }
});

// Keep browser/UI boundaries inert while exercising the actual shared driver
// lifecycle and the real schema/materialization contracts.
async function sharedOutputFixture({cross=false,mapped=false,native=false,override=false,autosync}={}){
 const {createTabularTransformNodeSupport}=await import('../lib/calculator-node.mjs');
 const {alignReadSchema}=await import('../lib/node-read-contract.mjs');
 const {materializeCrossTableOutput}=await import('../lib/crosstable-output.mjs');
 const node={document_id:'doc',workflow_id:'wf',node_id:'node'},calls=[];
 const schema=[{index:0,name:'Region',label:'Region',type:'string',data_kind:'Дискретный'},
  {index:1,name:'C_1',label:'A',type:'real',data_kind:'Непрерывный'}];
 const configuration={kind:'crosstable',node_context:node,category_mode:'sliding',row_keys:[schema[0]],
  column:{name:'Category',label:'Category',type:'string'},facts:[{name:'Amount',label:'Amount',type:'real',functions:['sum']}],
  options:{separator:'|',unique_names:false,limit:0,min_values:0}};
 if(mapped){
  const sources=schema.map((field,index)=>({...field,record_id:String(index),required:true}));
  configuration.output_mapping={verified:true,inventory_complete:true,source_identity_verified:true,node_context:{...node,output_port:{port:0}},
   source_fields:sources,target_fields:schema.map((field,index)=>({...field,source:sources[index]}))};
 }
 const execution={verified:true,owner_verified:true,status:'completed',execution_id:'e',process_id:'1.1',process_record_id:'child'};
 const output={port:0,port_guid:'port',fresh:true,execution_id:'e',freshness_basis:'completed_execution_port_source',
  schema:schema.map(c=>({index:c.index,name:c.name,label:c.label,type:c.type,...(!cross?{data_kind:'poisoned untrusted kind'}:{})})),row_count:1,sample_rows:1,sample_complete:true,
  sample:[[{type:'string',value:'Europe',is_null:false,precision:'source_text',representation:'data_source_string'},
   {type:'real',value:-0,decimal:'-0',is_null:false,precision:'17_significant_digits',representation:'binary64'}]],
  precision:{numbers_verified:true,limitations:[]}};
 const channel={observe:async()=>({prepared_node_context:node,wizard:{root_tid:'wizard'},ui:{elements:[]}}),
  perform:async()=>{},openOutputPort:async()=>{},readOutputPort:async request=>{calls.push(structuredClone(request));return {output:structuredClone(output)};}};
 const context={structuredClone,calculatorConfigurationReadback:()=>{},calculatorParametersSchema:{},alignReadSchema,
  requireValue:(ok,message)=>{if(!ok)throw Error(message);},verified:value=>({verified:true,cleanup_complete:true,effect_possible:false,...value}),
  createNodeProcedure:()=>channel,createNodeExecutionProcedure:()=>({prepare:async()=>{},waitCompleted:async()=>execution}),
  selectPreparedGraphNode:async()=>{},openPreparedWizard:async()=>{},readOutputDefinitionPages:async()=>({fields:schema,total_columns:2}),
  openNewOutputTable:()=>assert.fail('Ordinary read must not open Table'),readCollapseNativeOutput:async()=>{calls.push('native');return {ports:[structuredClone(output)]};}};
 const implementation={type:cross?'transform.cross_table':'transform.group_data',revision:'test',configure:async()=>({configuration}),
  configureOutput:async()=>({native_mapping:{target_fields:schema,autosync}}),...(cross?{materializedSchema:materializeCrossTableOutput}:{}),
  ...(native?{nativeFullOutput:true}:{}),...(override?{configureAllOutputs:async()=>({verified:true}),readOutputs:async()=>{calls.push('override');return {override:true};}}:{})};
 const support=vm.runInNewContext('('+createTabularTransformNodeSupport.toString()+')',context)({},implementation);
 const ctx={node,document_id:'doc',workflow_ref:{workflow_id:'wf'},deadline:10000,execution:{status:'completed',execution_id:'e'}};
 const drivers=support.nodeApplyDriverFactory({operation:{id:'shared',nodeApply:{phases:[],request:{parameters:{},target:{kind:'new'},finish:'execute'}}},now:()=>1});
 await drivers.openWizard(ctx);await drivers.configureCalculator(ctx,{});await drivers.mapPorts([],ctx);await drivers.waitExecution(ctx);
 return {drivers,ctx,calls,output,schema,execution};
}

test('shared ordinary output passes the full execution receipt, preserves exact values and mapping data kinds',async()=>{
 const f=await sharedOutputFixture();
 for(const strict of [false,true]){
  const result=await f.drivers.readOutput({ports:[0],sample_rows:10,require_exact_numbers:strict},f.ctx);
  assert.equal(result.ports[0].freshness_basis,'completed_execution_port_source');
  assert.deepEqual(structuredClone(result.ports[0].schema),f.schema);assert.deepEqual(result.ports[0].sample,f.output.sample);
  assert.equal(Object.hasOwn(result,'workflow_return'),false);
  assert.deepEqual(f.calls.at(-1),{port:0,sampleRows:10,requireExactNumbers:strict,execution:f.execution});
 }
 f.output.schema[1].type='integer';
 await assert.rejects(f.drivers.readOutput({ports:[0],sample_rows:1,require_exact_numbers:true},f.ctx),{code:'NODE_READ_SCHEMA_CHANGED'});
});

test('shared tabular reads accept native order with autosync and require the complete field schema',async()=>{
 const read={ports:[0],sample_rows:1,require_exact_numbers:true};
 const autosynced=await sharedOutputFixture({autosync:true});
 const ordered=await sharedOutputFixture({autosync:false});
 const reverse=fields=>fields.toReversed().map((field,index)=>({...field,index}));
 for(const f of [autosynced,ordered]){
  f.output.schema=reverse(f.output.schema);
  f.output.sample=f.output.sample.map(row=>row.toReversed());
 }
 const result=await autosynced.drivers.readOutput(read,autosynced.ctx);
 assert.deepEqual(structuredClone(result.ports[0].schema),reverse(autosynced.schema));
 assert.deepEqual(result.ports[0].sample,autosynced.output.sample);
 await assert.rejects(ordered.drivers.readOutput(read,ordered.ctx),/output field order differs/i);

 const [first,second]=autosynced.output.schema;
 for(const schema of [
  [first],
  [first,{...first,index:1}],
  [first,{...second,name:'Foreign'}],
  [first,{...second,label:'Foreign'}],
  [first,{...second,type:'integer'}],
 ]){
  autosynced.output.schema=schema;
  await assert.rejects(autosynced.drivers.readOutput(read,autosynced.ctx),{code:'NODE_READ_SCHEMA_CHANGED'});
 }
});

test('shared CrossTable ordinary read materializes its observed schema; native full and overrides retain dispatch',async()=>{
 const f=await sharedOutputFixture({cross:true});
 const result=await f.drivers.readOutput({ports:[0],sample_rows:1,require_exact_numbers:true},f.ctx);
 assert.equal(result.ports[0].category_fields[0].category,'A');
 assert.ok(JSON.parse(JSON.stringify(result.ports[0].schema)).every(field=>!Object.hasOwn(field,'data_kind')));
 const mapped=await sharedOutputFixture({cross:true,mapped:true});
 const mappedResult=await mapped.drivers.readOutput({ports:[0],sample_rows:1,require_exact_numbers:true},mapped.ctx);
 assert.deepEqual(structuredClone(mappedResult.ports[0].schema),mapped.schema);
 const full=await sharedOutputFixture({native:true});
 await full.drivers.readOutput({ports:[0],coverage:'full'},full.ctx);assert.deepEqual(full.calls,['native']);
 const overridden=await sharedOutputFixture({override:true});
 await overridden.drivers.readOutput({ports:[0]},overridden.ctx);assert.deepEqual(overridden.calls,['override']);
});

test('shared ordinary output refuses reordered fields and cells even when every field identity remains known',async()=>{
 const f=await sharedOutputFixture();
 f.output.schema=f.output.schema.toReversed().map((field,index)=>({...field,index}));
 f.output.sample=f.output.sample.map(row=>row.toReversed());
 await assert.rejects(f.drivers.readOutput({ports:[0],sample_rows:1,require_exact_numbers:true},f.ctx),
  /Output field order differs from the configured output/);
});

test('typedVariants read failure names its real cause while ordinary reads keep the generic reason',async()=>{
 const rows=[['x']],typed=fixture({rows,types:[6]}),plain=fixture({rows,types:[6]});
 const bad=await typed.run({port:0,execution,sampleRows:1,requireExactNumbers:true,typedVariants:true});
 assert.equal(bad.verified,false);assert.match(bad.reason,/^read_failed: \w+: .+/);assert.ok(bad.reason.length<=480);
 const ordinary=await plain.run({port:0,execution,sampleRows:1,requireExactNumbers:false});
 assert.equal(ordinary.verified,true);
});
test('typedVariants refusal lists every unreadable Variant cell with its ordinary value kind',async()=>{
 const rows=[['a'],[null],['c']],f=fixture({rows,types:[6]});
 const variant={read:'async(source,options,decode)=>({pending:0,unsettled:false,read:async row=>{if(row===1)decode([0],60);return {tag:8};}})',
  decode:'()=>{throw Error("unknown/interface tag 0 frame 60");}',adapt:'()=>({type:"variant",is_null:false,value:"x",cell_type:"string",precision:"exact_native"})',collect:'()=>({})',pins:{}};
 const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:3,requireExactNumbers:true,typedVariants:true},{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,variant);
 assert.equal(result.verified,false);assert.equal(result.cleanup_complete,true);
 assert.match(result.reason,/variant_cells r1c0 null unknown\/interface tag 0 frame 60$/);
});

function emptyVariantCapability(){
 // Real decoder and adapter; only the transport is faked: row 1 is a VT_EMPTY frame, the others Boolean true.
 return {read:'async(source,options,decode)=>({pending:0,unsettled:false,read:async(row,column)=>{const payload=Array(48).fill(0);if(row===1){payload[0]=0;payload.fill(7,2,10);}else{payload[0]=11;payload[2]=1;}const d=decode(payload,60);return {row,column,tag:d.tag,payload:payload.slice(0,d.consumed_bytes),frame_size:60};}})',
  decode:decodeVariantFrame.toString(),adapt:adaptCell.toString(),collect:'()=>({})',pins:{}};
}
const emptyRequest=extra=>({port:0,execution,sampleRows:3,requireExactNumbers:true,typedVariants:true,...extra});
const readEmpty=(f,extra)=>readNodePortOutput(f.page,f.binding,emptyRequest(extra),{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,emptyVariantCapability());
test('Replacement option reads VT_EMPTY as NULL; other typedVariants paths still refuse it',async()=>{
 const f=fixture({rows:[['a'],[null],['c']],types:[6]});
 const refused=await readEmpty(f);
 assert.equal(refused.verified,false);assert.match(refused.reason,/variant_cells r1c0 null unknown\/interface tag 0/);
 const read=await readEmpty(fixture({rows:[['a'],[null],['c']],types:[6]}),{variantEmptyIsNull:true});
 assert.equal(read.verified,true,JSON.stringify(read));
 assert.deepEqual(read.output.sample.map(r=>[r[0].cell_type,r[0].value]),[['boolean',true],['null',null],['boolean',true]]);
 assert.equal(read.output.sample[1][0].is_null,true);assert.equal(read.output.sample[1][0].precision,'exact_native');
 assert.throws(()=>makeNodePortOutputCode(f.binding,emptyRequest({typedVariants:false,variantEmptyIsNull:true}),{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000}),/Exact bounded/);
});
test('typedVariants guard or transport failure stops at once with its Variant read cause and no diagnostic RPC',async()=>{
 for(const [message,unsettled] of [['Variant read: session transport not live',false],['Variant read: deadline; native cancellation unproven',false],['socket reset',true],['socket reset',false]]){
  const f=fixture({rows:[['a'],['b'],['c']],types:[6]});
  const variant={read:`async()=>{const r={pending:0,unsettled:false,read:async row=>{if(row===1){r.unsettled=${unsettled};throw Error(${JSON.stringify(message)});}return {tag:8};}};return r;}`,
   decode:'()=>({})',adapt:'()=>({type:"variant",is_null:false,value:"x",cell_type:"string",precision:"exact_native"})',collect:'()=>({})',pins:{}};
  const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:3,requireExactNumbers:true,typedVariants:true},{origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,variant);
  assert.equal(result.verified,false);assert.deepEqual(f.rpcCalls,[],message);
  if(message.startsWith('Variant read:'))assert.equal(result.reason,message);else assert.doesNotMatch(result.reason,/variant_cells/);
 }
});

// Logical payloads observed on the completed Collapse port (variant-reader plan.md, Values 0..14).
const collapseObserved={
 20:[[20,0,10,0,0,0,0,0,0,0],'integer','10'],
 5:[[5,0,0,0,0,0,0,0,244,63],'real','1.25'],
 8:[[8,0,0,0,0,0,0,0,0,0,0,0,0,0],'string',''],
 11:[[11,0,1,0,0,0,0,0,0,0],'boolean',true],
 7:[[7,0,0,0,0,0,176,159,230,64],'datetime','2026-11-07T12:00:00.000'],
 1:[[1,0,0,0,0,0,0,0,0,0],'null',null],
};
const observedCapability=tag=>({read:`async(source,options,decode)=>({pending:0,unsettled:false,read:async(row,column)=>{
 const frame=[...${JSON.stringify(collapseObserved[tag][0])},...Array(${48-collapseObserved[tag][0].length}).fill(0)],d=decode(frame,60);
 return {row,column,tag:d.tag,payload:frame.slice(0,d.consumed_bytes),frame_size:60,...(d.tag===7?{civilTime:{value:'2026-11-07T12:00:00.000',timezone:'America/New_York'}}:{})};}})`,
 decode:decodeVariantFrame.toString(),adapt:adaptCell.toString(),collect:'()=>({})',pins:{}});
test('typed interface71 output passes the shipped per-build pin profiles and its source getter pin to its exact reader',async()=>{
 const f=fixture({rows:[[false]],types:[6],batch:async(_source,_offset,_count,...out)=>{
  [ [[false]],[],[],[],[],[],[[false]] ].forEach((value,index)=>{out[index].value=value;});
 }}),observed=observedCapability(11);
 // Shipped capability; only the browser transport is replaced by the observed frame.
 const variant={...variantCapability,decode:observed.decode,adapt:observed.adapt};
 const expected=JSON.stringify({profiles:{
  canonical:{...nativeRuntimePins,datetime:{from_oadate:'e35fbf955d5d95bd97724063fb6e40fbdbc6235e4cb34b00860d9611ff75949c',add_bias:'bbabbc4e121b32ea7f93ff900a4fb7cf47ec5853be1a200fc86b993e62262d19'}},
  compact:{...directNativeRuntimePins,datetime:{from_oadate:'14292d68490bb88f1854f21afa81b1e59ec81176f80c2f7abd37adf722c52ce8',add_bias:'7b799065c792dfb45686d73a8a751a0a0de4ed564827860fa1fa8b2d69fd4486'}}},
  source:{as_variant:'cbad2c6d75a8fa3b54bc73acc3002172622c8ac329b5be6f505e4440294f855a'}});
 assert.notEqual(JSON.stringify(nativeRuntimePins.functions),JSON.stringify(directNativeRuntimePins.functions));
 variant.read=`async(source,options,decode,collect,pins,treePins,sourcePins)=>{
  if(source.$.$I!==71||options.directSource!==true||options.treeValue||options.variableValue||treePins!==undefined)throw Error('wrong direct source mode');
  if(JSON.stringify({profiles:pins,source:sourcePins})!==${JSON.stringify(expected)})throw Error('wrong direct source pins');
  if(collect.toString()!==${JSON.stringify(collectNativeRuntime.toString())})throw Error('wrong runtime collector');
  return (${observed.read})(source,options,decode);
 }`;
 const result=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:1,requireExactNumbers:true,typedVariants:true},
  {origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},undefined,undefined,undefined,undefined,null,variant);
 assert.equal(result.verified,true,JSON.stringify(result));assert.equal(result.cleanup_complete,true);
 assert.equal(result.output.sample[0][0].cell_type,'boolean');assert.equal(result.output.sample[0][0].value,true);
 assert.deepEqual(f.rpcCalls,[]);assert.ok(f.disposed.includes('dataSource'));
});
for(const tag of [1,5,7,8,11,20])test('exact completed-port read keeps value with subtype for observed native tag '+tag,async()=>{
 const options={origin:'http://example.test',build:'7.4.2',deadline:Date.now()+10000},rows=[[1,tag===1?null:'shown']];
 if(tag!==1){
  const plain=await readNodePortOutput(fixture({rows,types:[4,6]}).page,fixture().binding,{port:0,execution,sampleRows:1,requireExactNumbers:true},options);
  assert.equal(plain.verified,false);assert.equal(plain.reason,'unverified_precision');
 }
 const f=fixture({rows,types:[4,6]});
 const read=await readNodePortOutput(f.page,f.binding,{port:0,execution,sampleRows:1,requireExactNumbers:true,typedVariants:true},options,undefined,undefined,undefined,undefined,null,observedCapability(tag));
 assert.equal(read.verified,true,JSON.stringify(read));
 const cell=read.output.sample[0][1],[,cellType,value]=collapseObserved[tag];
 assert.deepEqual([cell.type,cell.cell_type,cell.value,cell.is_null,cell.precision,cell.native.tag],['variant',cellType,value,tag===1,'exact_native',tag]);
 assert.deepEqual(read.output.sample[0][0].value,'1');assert.deepEqual(read.output.precision.limitations,[]);
});

// v040-nan-exact (LAB-1314 seasonal UngroupQuality, execution-events:944,2212):
// a native non-finite Real is an exact marked value, never NULL nor display text.
test('exact read returns native Real NaN and infinities as marked exact cells, distinct from NULL',async()=>{
 const f=fixture({rows:[[NaN],[Infinity],[-Infinity],[null],[1.5]],types:[3]});
 const result=await f.run({port:0,execution,sampleRows:5,requireExactNumbers:true});
 assert.equal(result.verified,true,result.reason);assert.equal(result.output.precision.numbers_verified,true);assert.deepEqual(result.output.precision.limitations,[]);
 assert.deepEqual(result.output.sample.map(r=>[r[0].is_null,r[0].value,r[0].non_finite??null,r[0].precision]),
  [[false,null,'NaN','exact_non_finite'],[false,null,'Infinity','exact_non_finite'],[false,null,'-Infinity','exact_non_finite'],[true,null,null,'exact_null'],[false,1.5,null,'17_significant_digits']]);
 assert.equal(JSON.stringify(result.output.sample).includes('null,"non_finite":"NaN"'),true);
 assert.deepEqual(decodePortCell(NaN,'variant').cell.non_finite,'NaN');assert.deepEqual(decodePortCell(2.5,'real').limitations,[]);
});

const siblingGuid='33333333-3333-3333-3333-333333333333';
const readFirst={port:0,execution,sampleRows:1,requireExactNumbers:false};
for(const build of ['7.4.2','7.5.0-beta+build.8672'])for(const subtype of [1,2,4])
test(`missing visible output TID (subtype ${subtype}) on ${build} refuses the same-schema sibling before get_Output`,async()=>{
 const treeOutput=subtype!==1;
 const f=fixture({build,treeOutput}),accessed=[];
 const outputFor=i=>async()=>{accessed.push(i);return f.output;};
 f.port.FSubType=subtype;
 f.port.data.get_Output=outputFor(0);
 f.addPort({...f.port,FGuid:siblingGuid,FPortIndex:1,FCell:{...f.port.FCell},data:{...f.port.data,get_Output:outputFor(1)}},treeOutput?'Output_DataTree-1':'Output_Data-1');
 const originalTid=f.portDom.getAttribute;
 for(const wrongTid of [null,'MF;TF-1;Graph;Neighbour;Output_Data-0']){
  f.portDom.getAttribute=()=>wrongTid;
  const result=await f.run(readFirst);
  assert.deepEqual({result:{...result},accessed},{result:{verified:false,cleanup_complete:true,reason:'port_identity'},accessed:[]});
 }
 f.portDom.getAttribute=originalTid;
 for(const [FType,FSubType,visible] of [[0,1,true],[0,4,true],[1,3,true],[1,1,false],[1,2,false],[1,4,false],[1,10,true]])
  f.addPort({FType,FSubType,FCell:{visible}});
 const result=await f.run(readFirst);
 assert.equal(result.verified,true,JSON.stringify(result));
 assert.equal(result.output.port_guid,portGuid);
 assert.deepEqual(accessed,[0]);
});

test('Read passes only the requested port GUID from an owned completed source to the native reader',async()=>{
 const f=fixture();let accesses=0;
 f.port.data.get_Output=async()=>{accesses++;return f.output;};
 const source={parameters:{operation_id:'source',document_id:'doc',workflow_ref:f.binding.workflow_ref,
  target:{kind:'existing',type:'transform.sorting',ref:f.binding.node}},outcome:{status:'SUCCEEDED',cleanup_complete:true,
  output:{operation_id:'source',node:f.binding.node,cleanup_complete:true,execution,
   output:{evidence_ref:'source:read',execution_id:execution.execution_id,ports:[
    {port:0,port_guid:siblingGuid,fresh:true,freshness_basis:'completed_execution_port_source',execution_id:execution.execution_id,
     schema:[{name:'I',label:'I',type:'integer'}]}]}}}};
 const build=source=>buildNodeReadRequest({operation_id:'read',source_operation_id:'source',read:{ports:[0]}},source);
 const request=build(source),operation={id:'read',parameters:request,deadline:Date.now()+10000,action:{action_key:'node.apply',revision:'1'}};
 const channel=createNodeProcedure({operation,preparedNodeContext:f.binding,targetOrigin:'http://example.test',targetBuild:'7.4.2',
  execute:code=>vm.runInNewContext('('+code+')')(f.page),record:async event=>event});
 await assert.rejects(channel.readOutputPort(readFirst),error=>error.code==='NODE_OUTPUT_READ_REFUSED'&&/port_binding_changed/.test(error.message));
 assert.equal(accesses,0);
 source.outcome.output.output.ports[0].port_guid=portGuid;
 operation.parameters=build(source);
 assert.equal((await channel.readOutputPort(readFirst)).output.port_guid,portGuid);
 assert.equal(accesses,1);
 for(const change of [s=>s.outcome.output.operation_id='foreign',s=>s.outcome.output.node={...f.binding.node,node_id:'neighbour'},
  s=>s.outcome.output.output.evidence_ref='foreign:read',s=>s.outcome.output.output.ports[0].fresh=false,
  s=>s.outcome.output.output.ports[0].execution_id='old',s=>s.outcome.output.output.ports[0].port=1]){
  const foreign=structuredClone(source);change(foreign);
  if(foreign.outcome.output.output.ports[0].port===1)assert.throws(()=>build(foreign),/choose ports present/);
  else assert.equal(build(foreign).parameters.schemas[0].port_guid,undefined);
 }
});

test('Read preserves port GUID from verified full native Collapse receipts and refuses foreign native bindings',async()=>{
 const f=fixture();let accesses=0;
 f.port.data.get_Output=async()=>{accesses++;return f.output;};
 const nativePort=guid=>({port:0,port_guid:guid,fresh:true,execution_id:execution.execution_id,
  schema:[{name:'I',label:'I',type:'integer'}],exact_table:{rows:[],complete:true},
  read_coverage:{cells_read:0,rows_read:0,columns_read:1,table_complete:true},
  cell_precision:{cells:'exact_native',temporal:'native_serial_only'},
  read_consistency:{kind:'observed_local',changed:false,exclusive_operation:true,stability_basis:'owned_static_completed_fixture',atomic_snapshot:false,unobserved_aba_excluded:false},
  binding:{read_id:'read-1',document_id:f.binding.node.document_id,workflow_id:f.binding.node.workflow_id,package_id:'pkg',node_id:f.binding.node.node_id,port_guid:guid,
   execution:{status:'completed',execution_id:execution.execution_id}}});
 const source={parameters:{operation_id:'source',document_id:'doc',workflow_ref:f.binding.workflow_ref,
  target:{kind:'existing',type:'transform.collapse',ref:f.binding.node}},outcome:{status:'SUCCEEDED',cleanup_complete:true,
  output:{operation_id:'source',node:f.binding.node,cleanup_complete:true,execution,
   output:{evidence_ref:'source:read',execution_id:execution.execution_id,ports:[nativePort(siblingGuid)]}}}};
 const build=(s,extra={})=>buildNodeReadRequest({operation_id:'read',source_operation_id:'source',read:{ports:[0]},...extra},s);
 const operation={id:'read',parameters:build(source),deadline:Date.now()+10000,action:{action_key:'node.apply',revision:'1'}};
 const channel=createNodeProcedure({operation,preparedNodeContext:f.binding,targetOrigin:'http://example.test',targetBuild:'7.4.2',
  execute:code=>vm.runInNewContext('('+code+')')(f.page),record:async event=>event});
 await assert.rejects(channel.readOutputPort(readFirst),error=>error.code==='NODE_OUTPUT_READ_REFUSED'&&/port_binding_changed/.test(error.message));
 assert.equal(accesses,0);
 source.outcome.output.output.ports=[nativePort(portGuid)];
 operation.parameters=build(source);
 assert.equal((await channel.readOutputPort(readFirst)).output.port_guid,portGuid);
 assert.equal(accesses,1);
 assert.equal(build(source,{execution:'execute'}).parameters.schemas[0].port_guid,undefined);
 for(const mutate of [p=>p.freshness_basis='grid',p=>p.exact_table.complete=false,p=>p.read_coverage.table_complete=false,
  p=>p.cell_precision.cells='display',p=>p.cell_precision.temporal='civil',p=>p.read_consistency.kind='remote',
  p=>p.read_consistency.changed=true,p=>p.read_consistency.exclusive_operation=false,
  p=>p.read_consistency.stability_basis='external',p=>p.binding.document_id='other',p=>p.binding.workflow_id='other',
  p=>p.binding.node_id='neighbour',p=>p.binding.port_guid=siblingGuid,p=>p.binding.execution.status='running',
  p=>p.binding.execution.execution_id='old',p=>delete p.binding]){
  const bad=structuredClone(source);mutate(bad.outcome.output.output.ports[0]);
  assert.equal(build(bad).parameters.schemas[0].port_guid,undefined);
 }
});
