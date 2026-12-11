import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {adaptCell,temporalProfile} from '../lib/variant-native-values.mjs';
import {decodeVariantFrame} from '../lib/variant-native-decode.mjs';
import {createNativeVariantReader} from '../lib/variant-native-read.mjs';
import {collectNativeRuntime} from '../lib/collapse-native-runtime.mjs';
import {readNativeVariableCells,variantCapability} from '../lib/node-port-output.mjs';
import {makeUserVariablesConfigureCode,makeUserVariablesSnapshotCode} from '../lib/crosstable-variables.mjs';
import {readPreparedNodeContext} from '../lib/node-context.mjs';
import {openPreparedOutputPort} from '../lib/node-port-open.mjs';
import {createHash,webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {nativeCellSchema,nativeVariableCellSchema} from '../lib/variant-native-schema.mjs';

// Logical bytes observed on mas3, Loginom 7.4.2, VarToData vdtrRows.
// Transport padding and unused scalar slots are deliberately omitted.
const observedRows=[
 [20,0,7,0,0,0,0,0,0,0],
 [11,0,0,0,0,0,0,0,0,0],
 [8,0,0,0,0,0,0,0,0,0,12,0,0,0,233,253,208,159,209,128,208,184,208,178,208,181,209,130],
 [7,0,74,238,58,23,4,121,230,64],
 [1,0,0,0,0,0,0,0,0,0],
 [5,0,0,0,0,0,0,0,244,63],
 [8,0,0,0,0,0,0,0,0,0,0,0,0,0],
 [20,0,0,0,0,0,0,0,0,0],
].map((payload,row)=>({row,column:2,tag:payload[0],payload,frame_size:60}));

test('observed eight Variant subtypes retain NULL, empty, zero and FALSE',()=>{
 const cells=observedRows.map(c=>adaptCell(c,{type:'variant'},{dateProfile:temporalProfile}));
 assert.deepEqual(cells.map(c=>c.cell_type),['integer','boolean','string','datetime','null','real','string','integer']);
 assert.deepEqual(cells.map(c=>c.is_null),[false,false,false,false,true,false,false,false]);
 assert.deepEqual(cells.map(c=>c.value),['7',false,'Привет','4aee3a170479e640',null,'1.25','','0']);
});

test('civil datetime is additive; the legacy scalar envelope remains unchanged',()=>{
 const old=adaptCell(observedRows[3],{type:'variant'},{dateProfile:temporalProfile});
 const cell=adaptCell(observedRows[3],{type:'variant'},{dateProfile:temporalProfile,civilTime:{value:'2026-01-02T03:04:05.006',timezone:'UTC'}});
 assert.equal(cell.value,'2026-01-02T03:04:05.006');
 assert.equal(cell.timezone,'UTC');
 assert.equal(cell.decimal,'46024.12783571759');
 assert.equal(cell.native.bytes_le,old.native.bytes_le);
 assert.equal(cell.native.semantic_scope,'browser_civil_time');
 assert.equal(old.value,'4aee3a170479e640');
 assert.equal(old.native.semantic_scope,'native_serial_only');
 const validate=new AjvJsonSchemaValidator().getValidator(nativeCellSchema);
 assert.equal(validate(cell).valid,true);
 assert.equal(validate(old).valid,true);
 for(const bad of [{...cell,timezone:''},{...cell,value:'2026-01-02'}, {...cell,native:{...cell.native,civil_time_verified:false}}])assert.equal(validate(bad).valid,false);
});

function transportFixture({deferred=false,foreign=false,changed=false,unpinned=false,variableValue=false,editableValue=false,treeValue=false,directSource=false,build=directSource||editableValue?'compact':'canonical'}={}){
 const environment={crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,DataView,setTimeout,clearTimeout,decode:decodeVariantFrame,
  frames:observedRows,pins:{},deferred,foreign,changed,unpinned,variableValue,editableValue,treeValue,directSource,build};
 const context=vm.createContext(environment);
 // Exact observed frontend implementations, pinned by the production reader.
 vm.runInContext(`Date.FromOADate=function (d) {
        if (isNaN(d))
            return new Date(d);
        return Date.AddBias(new Date(Math.round((d - 25569) * 86400000)));
    };
 Date.AddBias=function (noBiasDate) {
        var Y = noBiasDate.getUTCFullYear(), M = noBiasDate.getUTCMonth(), D = noBiasDate.getUTCDate();
        var result = new Date(Y, M, D, noBiasDate.getUTCHours(), noBiasDate.getUTCMinutes(), noBiasDate.getUTCSeconds(), noBiasDate.getUTCMilliseconds());
        if (Y >= 0 && Y < 100)
            result.setFullYear(Y, M, D);
        return result;
    };
 var counters={requests:0,releasedRequests:0,releasedResponses:0},next;
 var source={$:{$I:treeValue?166:editableValue?205:variableValue?427:directSource?71:116,$OW:0,$O:9},$S:{$FDisposed:false,$FPendingDisconnect:false,$FTransportStatus:0,$T:{FFinished:false,FDisconnected:false,$FSocket:{readyState:1}},$M:{GetDynamicData(){
  counters.requests++;return {row:0,column:0,set_StaticDataSize(size){if(size!==(variableValue||editableValue?20:32))throw Error('variable parameter size');},InitializeMethodCallMessage(owner,object,method,flag){if(owner!==0||object!==9||method!==(treeValue?7230:editableValue?522:variableValue?1141:directSource?166:321)||flag!==0)throw Error('wrong method');},
   WriteParameter(offset,row){if(offset!==(treeValue?4:0))throw Error('row offset');this.row=row;},WriteParameter$a(offset,column){if(offset!==(treeValue?0:8))throw Error('column offset');this.column=column;},get_MessageID(){return 101;},Release(){counters.releasedRequests++;}};
 }},DispatchMessageAsync(request,exceptions){
  if(exceptions!==false)throw Error('exception unmarshalling');
  return {continueWith(callback){
   const payload=frames[request.row].payload,bytes=new Uint8Array(60);bytes.set(payload,12);
   const complete=()=>callback({getAwaitedResult(){return {...(build==='compact'?{$7:bytes,$8:60}:{$FData:bytes,$FDataSize:60}),get_MessageType(){return 1;},get_MessageID(){return foreign?999:101;},set_StaticDataSize(){},Release(){counters.releasedResponses++;}};}});
   if(deferred)next=complete;else complete();
  }};
 }}};
 var bg={rpc:{TIBGDataTreeReaderRpcCachedInternal_Proxy:{GetAsVariant:function(proxy,index,row){}},TIBGDataSource_Proxy:{prototype:{AsVariant:function(row,column){}}}}};
 source.$FHelper={FBaseProxy:source};
 if(build==='compact'){Object.assign(source.$S,{$r:false,$y:false,$F:0});source.$S.$T.$a=source.$S.$T.$FSocket;delete source.$S.$T.$FSocket;for(const k of ['$FDisposed','$FPendingDisconnect','$FTransportStatus'])delete source.$S[k];}
 var treePins={get_as_variant:''};
 var sourcePins={as_variant:''};
 var slots=build==='compact'?{disposed:'$r',pendingDisconnect:'$y',transportStatus:'$F',socket:'$a',data:'$7',dataSize:'$8',message:{}}
  :{disposed:'$FDisposed',pendingDisconnect:'$FPendingDisconnect',transportStatus:'$FTransportStatus',socket:'$FSocket',data:'$FData',dataSize:'$FDataSize',message:{}};
 var collect=session=>({profile:build,slots,functions:{send:session.DispatchMessageAsync},constants:{},objects:[session,session.$M]});
 var stable=()=>{if(changed&&counters.requests)throw Error('binding changed');};
 var make=${createNativeVariantReader.toString()};`,context);
 const sha=code=>createHash('sha256').update(vm.runInContext(code+'.toString()',context)).digest('hex');
 environment.pins={[build]:{constants:{},functions:{send:sha('source.$S.DispatchMessageAsync')},datetime:{from_oadate:sha('Date.FromOADate'),add_bias:sha('Date.AddBias')}}};
 vm.runInContext('treePins.get_as_variant='+JSON.stringify(createHash('sha256').update(vm.runInContext('bg.rpc.TIBGDataTreeReaderRpcCachedInternal_Proxy.GetAsVariant.toString()',context)).digest('hex')),context);
 vm.runInContext('sourcePins.as_variant='+JSON.stringify(createHash('sha256').update(vm.runInContext('bg.rpc.TIBGDataSource_Proxy.prototype.AsVariant.toString()',context)).digest('hex')),context);
 if(unpinned)environment.pins[build].functions.send='bad';
 return {context,environment,run:(deadline=Date.now()+5000)=>vm.runInContext(`make(source,{deadline:${deadline},stable,variableValue,treeValue,directSource},decode,collect,pins,treePins,sourcePins)`,context)};
}

test('direct interface71 uses its observed method166 and preserves every native Variant subtype',async()=>{
 const f=transportFixture({directSource:true}),reader=await f.run();
 for(let row=0;row<observedRows.length;row++){
  const raw=await reader.read(row,2);
  assert.equal(raw.tag,observedRows[row].tag);
  assert.deepEqual(Array.from(raw.payload),observedRows[row].payload);
 }
 assert.equal(reader.unsettled,false);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context)),{requests:8,releasedRequests:8,releasedResponses:8});
});
for(const mutation of ['source.$S.$r=true','source.$S.$y=true','source.$S.$F=1','source.$S.$T.$a.readyState=3'])test('direct source refuses compact runtime transport state: '+mutation,async()=>{
 const f=transportFixture({directSource:true}),reader=await f.run();
 vm.runInContext(mutation,f.context);
 await assert.rejects(reader.read(0,2),/session transport not live/);
 assert.equal(vm.runInContext('counters.requests',f.context),0);
});
for(const fault of ['wrong-interface','wrong-mode','implementation','replacement','foreign','changed','unpinned'])test('direct source retains exact interface, getter and transport guards: '+fault,async()=>{
 const f=transportFixture({directSource:true,[fault]:true});
 if(fault==='wrong-interface')vm.runInContext('source.$.$I=116',f.context);
 if(fault==='wrong-mode')f.environment.directSource=false;
 if(fault==='implementation')vm.runInContext("sourcePins.as_variant='bad'",f.context);
 const expected={'wrong-interface':/^Error: Variant read: interface71 source required$/,'wrong-mode':/^Error: Variant read: interface116 source required$/,
  implementation:/^Error: Variant read: source getter implementation$/,replacement:/^Error: Variant read: source getter changed$/,
  foreign:/^Error: Variant read: non-value or foreign response$/,changed:/^Error: binding changed$/,unpinned:/^Error: Variant read: loaded implementation changed: send$/}[fault];
 await assert.rejects(async()=>{
  const reader=await f.run();
  if(fault==='replacement')vm.runInContext('bg.rpc.TIBGDataSource_Proxy.prototype.AsVariant=function(){}',f.context);
  await reader.read(0,2);
 },expected);
 const counts=JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context));
 assert.equal(counts.releasedRequests,counts.requests);
 if(['wrong-interface','wrong-mode','implementation','replacement','unpinned'].includes(fault))assert.equal(counts.requests,0);
});

// Real collectNativeRuntime on a page whose loaded build is canonical or compact.
// Stubs stand in for the 53 critical functions; pins are hashes of this page's stubs,
// and each build's stub sources differ, so exactly one pin set passes on a page.
const compactSlots={session:{$DoDispatchMessageAsync:'$2',$GetNextMessageID:'$8'},message:{get_$ParametersOffset:'$6',$DoSetDataSize:'$1',$GrowData:'$3'},
 transport:{$SendMessage:'$4',$InvalidateResponseAwaiters:'$1',$CancelResponseAwaiters:'$0'},
 class:{$FSignatureOffset:'$m',$FMessageTypeOffset:'$f',$FMessageFormatVersionOffset:'$d',$FMessageIDOffset:'$e',$FObjectOwnerIDOffset:'$i',$FObjectIDOffset:'$h',$FMethodIDOffset:'$g'}};
function loadedRuntimeFixture({build,interfaceId}){
 const environment={crypto:webcrypto,TextEncoder,TextDecoder,Uint8Array,DataView,setTimeout,clearTimeout,decode:decodeVariantFrame,frames:observedRows,build,interfaceId};
 const context=vm.createContext(environment);
 vm.runInContext(`
 var counters={requests:0,releasedRequests:0,releasedResponses:0};
 var c=build==='compact',slot=(group,key)=>c?(${JSON.stringify(compactSlots)}[group][key]??key):key;
 // Every implementation carries its build in its source, so the two builds hash differently.
 var fn=(name,params='',body='')=>new Function('counters','frames','return function '+name.replace(/\\W/g,'_')+'('+params+'){/* '+build+' '+name+' */'+body+'}')(counters,frames);
 var message={
  set_StaticDataSize:fn('set_StaticDataSize','size','this.size=size;'),InitializeMethodCallMessage:fn('InitializeMethodCallMessage','owner,object,method,flag','this.call=[owner,object,method,flag];'),
  WriteParameter:fn('WriteParameter','offset,value','this.row=value;'),WriteParameter$a:fn('WriteParameter$a','offset,value','this.column=value;'),
  get_MessageID:fn('get_MessageID','','return this.id;'),get_MessageType:fn('get_MessageType','','return this.type;'),
  Release:fn('Release','',"counters[this.response?'releasedResponses':'releasedRequests']++;")};
 for(const name of ['get_$ParametersOffset','$DoSetDataSize','$GrowData','set_MessageID','set_Signature','set_MessageType','set_ObjectOwnerID','set_ObjectID','set_MethodID','CheckSignature','IsSignatureValid','get_Signature','get_MessageFormatVersion'])message[slot('message',name)]=fn(name);
 var Klass=function(){};Klass.prototype=message;Klass.Acquire=fn('Acquire');Klass.BGRemoteMessageSignature=18242;
 [0,2,3,4,8,12,16].forEach((value,i)=>{Klass[slot('class',['$FSignatureOffset','$FMessageTypeOffset','$FMessageFormatVersionOffset','$FMessageIDOffset','$FObjectOwnerIDOffset','$FObjectIDOffset','$FMethodIDOffset'][i])]=value;});
 var rpc={TBGMessageDynamicData:Klass},BitConverter={},ss={Task:function(){},TaskCompletionSource:function(){}};
 for(const name of ['FromInt8','FromUInt8','FromInt16','FromUInt16','FromInt32','FromUInt32','FromBigInt','FromInt64','FromUInt64','ToInt8','ToUInt8','ToInt16','ToUInt16','ToInt32','ToUInt32'])BitConverter[name]=fn(name);
 for(const name of ['continueWith','getAwaitedResult'])ss.Task.prototype[name]=fn(name);
 for(const name of ['setResult','setException'])ss.TaskCompletionSource.prototype[name]=fn(name);
 var transport={FFinished:false,FDisconnected:false};transport[c?'$a':'$FSocket']={readyState:1};
 for(const name of ['SendReceive','$SendMessage','Send','InternalSend','DoReceive','DoReceiveMessage','$InvalidateResponseAwaiters','$CancelResponseAwaiters'])transport[slot('transport',name)]=fn(name);
 var session={$T:transport,$M:{GetDynamicData:(make=>function(){counters.requests++;const m=make();m.id=101;return m;})(()=>new Klass())}};
 Object.assign(session,c?{$r:false,$y:false,$F:0}:{$FDisposed:false,$FPendingDisconnect:false,$FTransportStatus:0});
 var data=c?'$7':'$FData',size=c?'$8':'$FDataSize';
 session.DispatchMessageAsync=function(request,exceptions){
  if(exceptions!==false)throw Error('exceptions');
  if(interfaceId===205&&(request.call.join(',')!=='0,9,522,0'||request.size!==20))throw Error('wrong editable value call');
  return {continueWith(callback){
   const bytes=new Uint8Array(60);bytes.set(frames[request.row??0].payload,12);
   const response=Object.assign(new Klass(),{response:true,id:request.id,type:1,[data]:bytes,[size]:60});
   callback({getAwaitedResult:()=>response});
  }};
 };
 for(const name of ['$DoDispatchMessageAsync','$GetNextMessageID','get_TransportStatus'])session[slot('session',name)]=fn(name);
 Date.FromOADate=function(d){return Date.AddBias(new Date(Math.round((d-25569)*86400000)));};
 Date.AddBias=function(d){return new Date(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate(),d.getUTCHours(),d.getUTCMinutes(),d.getUTCSeconds(),d.getUTCMilliseconds());};
 var source={$:{$I:interfaceId,$OW:0,$O:9},$S:session};
 var bg={rpc:{TIBGDataSource_Proxy:{prototype:{AsVariant:function(row,column){}}}}};
 var collect=${collectNativeRuntime.toString()};
 var make=${createNativeVariantReader.toString()};`,context);
 const sha=code=>createHash('sha256').update(vm.runInContext(code+'.toString()',context)).digest('hex');
 const own=vm.runInContext('collect(session)',context);
 const pins={functions:Object.fromEntries(Object.entries(own.functions).map(([k,fn])=>[k,createHash('sha256').update(Function.prototype.toString.call(fn)).digest('hex')])),
  constants:JSON.parse(JSON.stringify(own.constants)),datetime:{from_oadate:sha('Date.FromOADate'),add_bias:sha('Date.AddBias')}};
 environment.sourcePins={as_variant:sha('bg.rpc.TIBGDataSource_Proxy.prototype.AsVariant')};
 return {context,environment,pins,run:profiles=>{environment.profiles=profiles;
  return vm.runInContext(`make(source,{deadline:Date.now()+5000,stable:()=>{},directSource:interfaceId===71},decode,collect,profiles,undefined,sourcePins)`,context);}};
}
const otherBuild=build=>build==='compact'?'canonical':'compact';
for(const build of ['canonical','compact'])for(const interfaceId of [116,71])test(`interface${interfaceId} on a ${build} build reads through the real runtime collector with that build's pins`,async()=>{
 const f=loadedRuntimeFixture({build,interfaceId}),reader=await f.run({[build]:f.pins});
 for(const row of [2,3,4]){
  const raw=await reader.read(row,2);
  assert.equal(raw.tag,observedRows[row].tag);assert.deepEqual(Array.from(raw.payload),observedRows[row].payload);
 }
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context)),{requests:3,releasedRequests:3,releasedResponses:3});
 assert.equal(vm.runInContext('collect(session).profile',f.context),build);
});
for(const build of ['canonical','compact'])test(`a ${build} build refuses the other build's pin set and an absent profile`,async()=>{
 const f=loadedRuntimeFixture({build,interfaceId:116}),other=loadedRuntimeFixture({build:otherBuild(build),interfaceId:116});
 await assert.rejects(f.run({[build]:other.pins}),/^Error: Variant read: loaded implementation changed: /);
 await assert.rejects(f.run({[otherBuild(build)]:f.pins}),new RegExp('^Error: Variant read: unsupported runtime build: '+build+'$'));
 await assert.rejects(f.run({[build]:{...f.pins,datetime:{...f.pins.datetime,add_bias:'other'}}}),/^Error: Variant read: civil datetime implementation changed$/);
 assert.equal(vm.runInContext('counters.requests',f.context),0);
});
test('compact build binds each message method through its own slot and refuses a replaced slot',async()=>{
 const f=loadedRuntimeFixture({build:'compact',interfaceId:71}),reader=await f.run({compact:f.pins});
 vm.runInContext('session.$M.GetDynamicData=(get=>function(){const m=get();m.$3=function(){};return m;})(session.$M.GetDynamicData)',f.context);
 await assert.rejects(reader.read(0,2),/^Error: Variant read: (message implementation changed|loaded runtime changed)$/);
});
test('compact build refuses its own transport state slots, never the canonical names',async()=>{
 for(const mutation of ['session.$r=true','session.$y=true','session.$F=1','transport.$a.readyState=3']){
  const f=loadedRuntimeFixture({build:'compact',interfaceId:116}),reader=await f.run({compact:f.pins});
  vm.runInContext(mutation,f.context);
  await assert.rejects(reader.read(0,2),/^Error: Variant read: session transport not live$/,mutation);
  assert.equal(vm.runInContext('counters.requests',f.context),0);
 }
});
test('a page mixing build slots is an unknown build and is refused before any request',async()=>{
 const f=loadedRuntimeFixture({build:'compact',interfaceId:71});
 vm.runInContext('session.$DoDispatchMessageAsync=session.$2;delete session.$2',f.context);
 await assert.rejects(f.run({compact:f.pins}),/^Error: Loaded native runtime: unknown runtime build$/);
 assert.equal(vm.runInContext('counters.requests',f.context),0);
});

test('observed W1 interface427/method1141 uses no row/column parameters and retains int32 subtype',async()=>{
 const f=transportFixture({variableValue:true});
 f.environment.frames=[{tag:3,payload:[3,0,2,0,0,0,0,0,1,0],frame_size:60}];
 const reader=await f.run(),raw=await reader.read(0,0);
 const cell=adaptCell(raw,{type:'variant'},{variableValue:true});
 assert.equal(cell.value,'2');assert.equal(cell.cell_type,'integer');
 assert.deepEqual(cell.native,{tag:3,encoding:'signed-int32-le',bytes_le:'02000000',bits:32});
 assert.equal(new AjvJsonSchemaValidator().getValidator(nativeVariableCellSchema)(cell).valid,true);
 assert.equal(new AjvJsonSchemaValidator().getValidator(nativeCellSchema)(cell).valid,false);
 assert.throws(()=>adaptCell(raw,{type:'variant'}),/unsupported native tag/);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context)),{requests:1,releasedRequests:1,releasedResponses:1});
});

for(const fault of ['foreign','changed','unpinned'])test('fixed1141 retains the native binding/implementation guard: '+fault,async()=>{
 const f=transportFixture({variableValue:true,[fault]:true});
 await assert.rejects(async()=>{const reader=await f.run();await reader.read(0,0);});
 const counters=JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context));
 assert.equal(counters.releasedRequests,counters.requests);
});

for(const fault of ['none','metadata','count','implementation','owner','port-owner','release'])test('W1 native chain binds metadata and releases proxies without partial publication: '+fault,async()=>{
 const f=transportFixture({variableValue:true,changed:fault==='owner'});
 f.environment.frames=[{payload:[3,0,2,0,0,0,0,0,1,0]}];f.environment.fault=fault;
 vm.runInContext(`
 var disposed=0;
 var proxy=(id,object,extra)=>Object.assign({$S:source.$S,$:{$I:id,$OW:0,$O:object},async dispose(){disposed++;if(fault==='release')throw Error('release failed');}},extra);
 var value=source;value.get_AsVariant=function(){};value.dispose=async()=>{disposed++;};
 var item=proxy(511,4,{async get_ID(){return 7;},async get_Index(){return 0;},async get_Name(){return fault==='metadata'?'other':'V';},async get_DisplayName(){return 'Value';},async get_DataType(){return 6;},async get_Value(){return value;}});
 var variables=proxy(541,3,{async get_Count(){if(fault==='port-owner')port.data.$.$O++;return fault==='count'?2:1;},async getItem(){return item;}});
 var output=proxy(0,2,{async QueryInterface(){return variables;}});
 var port={data:proxy(1081,1,{async get_Output(){return output;}})};
 var bg={IBGVariables:{}};
 var metadata={complete:true,count:1,variables:[{id:7,index:0,name:'V',label:'Value',type:'variant'}]};
 var functions={port_output:port.data.get_Output,query:output.QueryInterface,count:variables.get_Count,item:variables.getItem,value:item.get_Value,as_variant:value.get_AsVariant};
 var variablePins={};
 var runVariables=${readNativeVariableCells.toString()};
 `,f.context);
 for(const key of ['port_output','query','count','item','value','as_variant'])
  vm.runInContext(`variablePins.${key}=${JSON.stringify(createHash('sha256').update(vm.runInContext(`functions.${key}.toString()`,f.context)).digest('hex'))}`,f.context);
 if(fault==='implementation')vm.runInContext("variablePins.item='bad'",f.context);
 f.environment.capability={read:createNativeVariantReader.toString(),decode:decodeVariantFrame.toString(),adapt:adaptCell.toString(),collect:vm.runInContext('collect.toString()',f.context),pins:f.environment.pins,variablePins:vm.runInContext('variablePins',f.context)};
 const result=await vm.runInContext(`runVariables(port,metadata,{deadline:Date.now()+5000,stable},capability)`,f.context);
 if(fault==='none'){assert.equal(result.cells[0].value,'2');assert.equal(result.cells[0].native.tag,3);assert.equal(result.error,undefined);}
 else{assert.ok(result.error);assert.equal(result.cells,undefined);assert.equal(result.pending,fault==='release');}
 assert.ok(vm.runInContext('disposed',f.context)>0);
 const counts=JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context));
 assert.equal(counts.releasedRequests,counts.requests);assert.equal(counts.releasedResponses,fault==='owner'?0:counts.requests);
});

test('generic fixed321 reader reads observed frames and releases every request and response',async()=>{
 const f=transportFixture(),reader=await f.run();
 for(let row=0;row<observedRows.length;row++){
  const raw=await reader.read(row,2);
  assert.equal(raw.tag,observedRows[row].tag);
  assert.deepEqual(Array.from(raw.payload),observedRows[row].payload);
  if(row===3)assert.equal(raw.civilTime.value,'2026-01-02T03:04:05.006');
 }
 assert.equal(reader.pending,0);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context)),{requests:8,releasedRequests:8,releasedResponses:8});
});

function userPortFixture(){
 const f=loadedRuntimeFixture({build:'compact',interfaceId:205});
 const binding={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'MF;TF-1;cnrNaviMode.b.s_Сервер',label:''}]},node:{document_id:'doc',workflow_id:'wf',node_id:'builtin'}};
 f.environment.binding=binding;
 vm.runInContext(`
 const prefix=binding.workflow_ref.prefix+';WizrdMCF', gridTid=prefix+';VariablesEditValuesWizard;grdTargetColumns';
 const pkg={}, actions=[];
 const nativeSession={$S:session,async IsPackageModified(p){if(p!==pkg)throw Error('wrong package');return true;}};
 const makeFrame=(tag,payload)=>({tag,payload:[tag,0,...payload],frame_size:60});
 const rows=[
  ['AreaTag',null,'east'],['VariantInt',makeFrame(20,[1,0,0,0,0,0,32,0])],
  ['VariantEmpty',frames[6]],['TmpDel',null,'delete-me'],['VariantReal',frames[5]],
  ['VariantDate',frames[3]],['VariantBool',frames[1]],['VariantNull',frames[4]],['CoercedOne',makeFrame(3,[1,0,0,0,0,0,0,0])]
 ].map(([name,frame,display],Index)=>({isModel:true,data:{Name:name,DisplayName:name,DataType:frame?6:5,
  ID:2*Index+1,Index,OriginType:1,ValueIsNull:frame?.tag===1,DisplayValue:frame?'localized display':display,
  $self:{$S:session,$:{$I:304},async get_Name(){return name.toUpperCase();},async get_DataType(){return frame?6:5;},
   async get_Value(){frames=[frame];return source;}}
 }}));
 let disposed=0,editValue,editName,editLabel,selected,wizardOpen=false,creating=false;
 // The Studio bundle exposes the generated value classes on bg.rpc and the
 // message class on the separate global rpc. This delegator matches its pin.
 function qQ(){}
 qQ.prototype.get_AsVariant=function(){};
 bg.rpc.TIBGValue_Proxy=qQ;
 bg.rpc.TIBGEditableValue_Proxy={prototype:{get_AsVariant:function(){return qQ.prototype.get_AsVariant.call(this);}}};
 source.get_AsVariant=bg.rpc.TIBGEditableValue_Proxy.prototype.get_AsVariant;source.dispose=async()=>{disposed++;};
 const elements=new Map(),components=new Map();
 const element=(tid,x,children=[])=>{
  const el={id:tid,checkVisibility:()=>true,classList:{contains:()=>false},getBoundingClientRect:()=>({x,y:0,width:2,height:2}),
   getAttribute:key=>key==='data-tid'?tid:null,contains:n=>children.includes(n),querySelectorAll:()=>children};
  elements.set(tid,el);return el;
 };
 const tab=element(binding.workflow_ref.tab_tid,0);tab.classList.contains=c=>c==='x-tab-active';
 const gridEl=element(gridTid,0),editButton=element(prefix+';VariablesEditValuesWizard;btnEditMappingColumn',10);
 const addButton=element(prefix+';VariablesEditValuesWizard;btnAddMappingColumn',12);
 const closeButton=element(prefix+';btnClose',11);
 const root=element(prefix,0,[gridEl,editButton,addButton,closeButton]);
 root.checkVisibility=()=>wizardOpen;
 components.set(closeButton.id,{el:{dom:closeButton},disabled:false});
 const store={getData:()=>({items:rows}),getCount:()=>rows.length,isLoading:()=>false};
 const nodes=new Map();
 for(const [i,row] of rows.entries()){
  const delImg=element('delete-'+i,50+i),delCell=element('colTargetDelete_'+row.data.Name,0,[delImg]);
  nodes.set(row,element('row-'+i,20+i,[delCell]));
 }
 const grid={el:{dom:gridEl},getStore:()=>store,getView:()=>({getNode:r=>nodes.get(r),getRecord:e=>[...nodes].find(([,el])=>el===e)?.[0]})};
 components.set(gridTid,grid);components.set(editButton.id,{el:{dom:editButton}});components.set(addButton.id,{el:{dom:addButton}});
 class ModelForm{};class ModelUnitItemTreeNode{};class WizardTreeNode{};
 const graph=new ModelForm();graph.FDiagram={FNodes:{FCollection:[{FGuid:'builtin',FIconCls:'bg-vendor-icon-modelvariables',FStatus:1}]}};
 const workflow={ParentNode:new ModelUnitItemTreeNode()},nodeData={},portData={},node={},port={FGuid:'port',parent:node};
 const nodeTree={FModelNode:nodeData},portTree={ParentNode:{ParentNode:nodeTree},FModelNodePort:portData};
 const wizardTree=new WizardTreeNode();wizardTree.ParentNode=portTree;
 const wizard={FView:{el:{dom:root}},FModelSocket:{}};
 const card={Controller:{FController:graph,Node:{data:{node:workflow}}}};
 const main={Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:{
  Session:nativeSession,FSession:nativeSession,FRemoteSession:nativeSession}}};
 bg.app={Version:'7.4.2',Application:{FInstance:{FMainForm:main}},ModelForm,ModelUnitItemTreeNode,WizardTreeNode};
 var Ext={getCmp:id=>components.get(id)},location={origin:'https://studio.invalid'},innerWidth=200,innerHeight=200;
 var document={querySelectorAll(s){
  if(!s.startsWith('[data-tid='))return [];
  const tid=JSON.parse(s.slice(10,-1));return elements.has(tid)?[elements.get(tid)]:[];
 },elementFromPoint(x){return [...elements.values()].find(e=>e.getBoundingClientRect().x===x-1);}};
 var __loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prep',{phase:'verified',workflowId:'wf',tab,nodeTargetWorkflowNode:workflow,
  packageNode:{Package:pkg,HasRunningNodes:()=>false}}]]),outputPortOpenReceipts:new Map()};
 var testPage={
  async readNode(){return {...binding.node,verified:true,surface:wizardOpen?'wizard':'graph',locked:false};},
  async openPort(task){
   if(task.port!==4||task.kind!=='variables'||wizardOpen)throw Error('unexpected port open');
   wizardOpen=true;card.Controller.FController=wizard;card.Controller.Node.data.node=wizardTree;
   __loginomDockPreparationV1.outputPortOpenReceipts.set(task.operation_id,{phase:'verified',operation_id:task.operation_id,kind:'variables',
    node_id:'builtin',workflow,wizard,enginePort:wizard.FModelSocket,node,port,portGuid:'port',nodeTree,portTree,nodeData,portData});
   return {status:'SUCCEEDED',effect_possible:true};
  },
  async evaluate(fn,arg){
   if(arg.mode==='type'&&creating&&arg.extra.value===5)return {x:14,y:1};
   if(['dialog','null'].includes(arg.mode)){
    if(creating)return arg.mode==='dialog';
    if(selected?.data.Name!=='AreaTag'||arg.extra.variable.toLowerCase()!=='areatag')throw Error('wrong editor row');
    return arg.mode==='dialog';
   }
   return fn(arg);
  },
  mouse:{async click(x){
   if(x===11){creating=false;actions.push('edit');return;}
   if(x===13){creating=true;actions.push('add');return;}
   if(x===14&&creating)return;
   if(x>=51){
    if(selected?.data.Name!=='TmpDel'||x!==54)throw Error('wrong delete row');
    rows.splice(rows.indexOf(selected),1);actions.push('remove');return;
   }
   selected=[...nodes].find(([,el])=>el.getBoundingClientRect().x===x-1)?.[0];
   if(!selected)throw Error('missing selected row');
  }},
  async waitForFunction(){},
  locator(s){return {count:async()=>s.includes('EditVariableForm')?1:0,waitFor:async()=>{},locator(){return this;},
   async fill(v){
    if(s.includes('edtName'))editName=v;
    else if(s.includes('edtDisplayName'))editLabel=v;
    else editValue=v;
   },async press(){},
   async click(){
    if(s.includes('trg_picker')&&creating)return;
    if(s.includes('btnApply')){
     if(creating){
      const last=rows.at(-1).data;
      rows.push({isModel:true,data:{Name:editName,DisplayName:editLabel,DisplayValue:editValue,
       DataType:5,ID:last.ID+1,Index:last.Index+1,OriginType:1,ValueIsNull:false}});
     }else selected.data.DisplayValue=editValue;
     return;
    }
    if(s.includes('btnDone')||s.includes('btnClose')){
     actions.push(s.includes('btnDone')?'done':'close');
     rows.forEach((row,index)=>{row.data.ID=index;row.data.Index=index;});
     wizardOpen=false;card.Controller.FController=graph;card.Controller.Node.data.node=workflow;return;
    }
    throw Error('unexpected control '+s);
   }
  };}
 };`,f.context);
 const digest=expr=>createHash('sha256').update(vm.runInContext(expr+'.toString()',f.context)).digest('hex');
 assert.equal(digest('source.get_AsVariant'),variantCapability.variablePins.editable_as_variant);
 const cap={...variantCapability,pins:{compact:f.pins},
  variablePins:{...variantCapability.variablePins,compact_as_variant:digest('bg.rpc.TIBGValue_Proxy.prototype.get_AsVariant')}};
 const run=async code=>JSON.parse(JSON.stringify(await vm.runInContext('('+code
  .replace(readPreparedNodeContext.toString(),'((page)=>page.readNode())')
  .replace(openPreparedOutputPort.toString(),'((page,task)=>page.openPort(task))')
  .replace(JSON.stringify(variantCapability),JSON.stringify(cap))+')(testPage)',f.context)));
 const options={origin:'https://studio.invalid',build:'7.4.2',deadline:Date.now()+10000};
 return {run,f,binding,options};
}

test('builtin port 4 reads, creates, edits and deletes alongside exact Variant neighbors in a dirty package',async()=>{
 const {run,f,binding,options}=userPortFixture();
 const first=await run(makeUserVariablesSnapshotCode(binding,{...options,operation_id:'read-before'}));
 assert.equal(first.status,'SUCCEEDED',first.error);
 assert.equal(first.output.package_modified,true);
 const variants=rows=>rows.filter(r=>r.type==='variant').map(r=>[r.name,r.cell]);
 assert.deepEqual(variants(first.output.variables).map(([name,cell])=>[name,cell.cell_type,cell.value]),[
  ['VariantInt','integer','9007199254740993'],['VariantEmpty','string',''],['VariantReal','real','1.25'],
  ['VariantDate','datetime','2026-01-02T03:04:05.006'],['VariantBool','boolean',false],
  ['VariantNull','null',null],['CoercedOne','integer','1'],
 ]);
 const result=await run(makeUserVariablesConfigureCode(binding,{...options,operation_id:'change',finish:'done',
  variables:[{name:'aReAtAg',type:'string',value:'west'},{name:'Added',type:'string',value:'new'}],remove:['TMPDEL']}));
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(result.independent_readback,true);
 assert.deepEqual(result.variables.map(r=>r.id),[0,1,2,3,4,5,6,7,8]);
 assert.equal(result.variables[0].name,'AreaTag');
 assert.equal(result.variables[0].cell.value,'west');
 assert.equal(result.variables.some(r=>r.name==='TmpDel'),false);
 assert.equal(result.variables.find(r=>r.name==='Added').cell.value,'new');
 assert.deepEqual(variants(result.variables),variants(first.output.variables));
 assert.deepEqual(Array.from(vm.runInContext('actions',f.context)),['close','remove','edit','add','done','close']);
 assert.ok(vm.runInContext('disposed===counters.requests&&disposed===counters.releasedRequests&&disposed===counters.releasedResponses',f.context));
});

test('builtin port 4 cancels its untouched wizard when initial Variant reading fails',async(t)=>{
 for(const writing of [false,true])await t.test(writing?'apply':'read',async()=>{
  const {run,f,binding,options}=userPortFixture();
  vm.runInContext(writing?'rows[1].data.$self.$S={}':'rows[1].data.$self.get_Value=async()=>{throw Error("Variable value unavailable");}',f.context);
  const result=await run(writing
   ?makeUserVariablesConfigureCode(binding,{...options,operation_id:'failed-apply',finish:'done',
    variables:[{name:'AreaTag',type:'string',value:'west'}],remove:['TmpDel']})
   :makeUserVariablesSnapshotCode(binding,{...options,operation_id:'failed-read'}));
  assert.match(result.error,writing?/Owned user variable RPC proxy required/:/Variable value unavailable/);
  assert.deepEqual(Array.from(vm.runInContext('actions',f.context)),['close']);
  assert.equal(vm.runInContext('wizardOpen',f.context),false);
  assert.equal(result.status,'FAILED');
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.draft_discarded,true);
  assert.equal(result.settings_applied,false);
  assert.equal(result.node_context.surface,'graph');
  assert.equal(result.output,undefined);
  assert.equal(vm.runInContext('rows[0].data.DisplayValue',f.context),'east');
  assert.ok(vm.runInContext('rows.some(row=>row.data.Name==="TmpDel")',f.context));
 });
});
for(const mode of ['foreign','changed','unpinned'])test('generic fixed321 refuses '+mode+' without publishing a cell',async()=>{
 const f=transportFixture({[mode]:true});
 if(mode==='unpinned')await assert.rejects(f.run(),/loaded implementation changed/);
 else{const reader=await f.run();await assert.rejects(reader.read(0,2));assert.equal(reader.pending,0);}
 const counts=JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context));
 assert.equal(counts.releasedRequests,counts.requests);assert.equal(counts.releasedResponses,mode==='foreign'?1:0);
});
test('generic fixed321 timeout retains native ownership until the late callback releases buffers',async()=>{
 const f=transportFixture({deferred:true}),reader=await f.run(Date.now()+100);
 await assert.rejects(reader.read(0,2),/deadline/);assert.equal(reader.pending,1);
 vm.runInContext('next()',f.context);assert.equal(reader.pending,0);
 await assert.rejects(reader.read(1,2),/retired/);
 assert.deepEqual(JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context)),{requests:1,releasedRequests:1,releasedResponses:1});
});

test('observed serial retains 006ms in UTC and Europe/Moscow',async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox:true,args:['--no-proxy-server']});
 try{
  for(const timezoneId of ['UTC','Europe/Moscow']){
   const context=await browser.newContext({timezoneId});
   try{
    const page=await context.newPage();
    const civilTime=await page.evaluate(()=>{
     // Observed FromOADate + AddBias, independent of the production adapter.
     const linear=new Date(Math.round((46024.12783571759-25569)*86400000));
     const local=new Date(linear.getUTCFullYear(),linear.getUTCMonth(),linear.getUTCDate(),linear.getUTCHours(),linear.getUTCMinutes(),linear.getUTCSeconds(),linear.getUTCMilliseconds());
     const pad=(n,w=2)=>String(n).padStart(w,'0');
     return {value:pad(local.getFullYear(),4)+'-'+pad(local.getMonth()+1)+'-'+pad(local.getDate())+'T'+pad(local.getHours())+':'+pad(local.getMinutes())+':'+pad(local.getSeconds())+'.'+pad(local.getMilliseconds(),3),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone};
    });
    const cell=adaptCell(observedRows[3],{type:'variant'},{dateProfile:temporalProfile,civilTime});
    assert.equal(cell.value,'2026-01-02T03:04:05.006');
    assert.equal(cell.timezone,timezoneId);
    assert.equal(decodeVariantFrame([...observedRows[3].payload,...Array(38).fill(0)],60).oadate,46024.12783571759);
   }finally{await context.close();}
  }
 }finally{await browser.close();}
});

for(const fault of ['none','foreign','changed','unpinned','getter','helper','interface'])test('tree reader166 fixed7230 retains subtype and native guards: '+fault,async()=>{
 const f=transportFixture({treeValue:true,[fault]:true});
 if(fault==='getter')vm.runInContext('bg.rpc.TIBGDataTreeReaderRpcCachedInternal_Proxy.GetAsVariant=function changed(){}',f.context);
 if(fault==='helper')vm.runInContext('source.$FHelper.FBaseProxy={}',f.context);
 if(fault==='interface')vm.runInContext('source.$.$I=2178',f.context);
 if(fault!=='none'){
  await assert.rejects(async()=>{const reader=await f.run();await reader.read(0,2);});
 }else{
  const reader=await f.run();
  for(let row=0;row<observedRows.length;row++){
   const raw=await reader.read(row,2),cell=adaptCell(raw,{type:'variant'},{dateProfile:temporalProfile});
   assert.equal(raw.column,2);assert.equal(cell.cell_type,['integer','boolean','string','datetime','null','real','string','integer'][row]);
  }
 }
 const counters=JSON.parse(vm.runInContext('JSON.stringify(counters)',f.context));
 assert.equal(counters.releasedRequests,counters.requests);assert.equal(counters.releasedResponses,fault==='changed'?0:counters.requests);
});
test('tree fixed7230 rechecks getter binding across an awaited response',async()=>{
 const f=transportFixture({treeValue:true,deferred:true}),reader=await f.run(),pending=reader.read(0,2);
 const rejected=assert.rejects(pending,/getter changed/);
 vm.runInContext('bg.rpc.TIBGDataTreeReaderRpcCachedInternal_Proxy.GetAsVariant=function changed(){};next()',f.context);
 await rejected;
 assert.equal(reader.unsettled,false);
});
