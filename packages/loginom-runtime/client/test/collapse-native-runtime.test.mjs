import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import {createHash} from 'node:crypto';
import {bindLoadedNativeRuntime,collectNativeRuntime,verifyLoadedNativeRuntime} from '../lib/collapse-native-runtime.mjs';
import {nativeRuntimePins} from '../lib/collapse-native-runtime-pins.mjs';
import {readCollapseNativeOutput} from '../lib/collapse-native-output.mjs';
import {verifiedNativeReadRefusal} from '../lib/native-read-refusal.mjs';
// Load the frozen observation as test data, never as operational instructions.
const sources=JSON.parse(fs.readFileSync(new URL('../../tools/loginom-acceptance/collapse/review-fix/loaded-runtime-sources.json',import.meta.url)));
const proof={binding_id:'binding_id',document_id:'doc',profile:'canonical',sources:sources.sources,constants:sources.constants};
test('actual loaded function hashes and constants must match every pinned implementation',()=>{
 assert.equal(Object.keys(verifyLoadedNativeRuntime(proof,proof).functions).length,53);
 for(const change of [p=>p.sources['session.DispatchMessageAsync']='function changed(){}',p=>delete p.sources['transport.InternalSend'],p=>p.constants.$FMethodIDOffset=32,p=>p.document_id='foreign',p=>p.binding_id='other',p=>delete p.profile,p=>p.profile='other',p=>p.profile='compact']){const p=structuredClone(proof);change(p);assert.throws(()=>verifyLoadedNativeRuntime(p,proof));}
});
function fixture(){
 const s={$FDisposed:false,$FPendingDisconnect:false,$FTransportStatus:0,$M:{},$T:{FFinished:false,FDisconnected:false,$FSocket:{readyState:1}}};
 const message={};const globals={BitConverter:{},ss:{Task:function(){},TaskCompletionSource:function(){}},rpc:{TBGMessageDynamicData:function(){}},document:{},location:{origin:'http://test'},bg:{app:{Version:'7.4.2'}}};
 globals.rpc.TBGMessageDynamicData.prototype=message;
 for(const [key,source] of Object.entries(sources.sources)){const [group,name]=key.split('.');const o={session:s,manager:s.$M,message,class:globals.rpc.TBGMessageDynamicData,transport:s.$T,bit:globals.BitConverter,task:globals.ss.Task.prototype,completion:globals.ss.TaskCompletionSource.prototype}[group];o[name]=vm.runInNewContext('('+source+')');}
 Object.assign(globals.rpc.TBGMessageDynamicData,sources.constants);
 globals.__loginomDockPreparationV1={document:globals.document,id:'doc'};
 globals.bg.app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:[{FGuid:'node',data:{$S:s}}]}}}}})}}}}};
 const ctx=vm.createContext(globals);const page={evaluate:(fn,arg)=>{ctx.arg=arg;return vm.runInContext('('+fn.toString()+')(arg)',ctx);}};
 return {page,ctx,s,message};
}
test('document guard binds actual session, socket, functions and message methods throughout a read',async()=>{
 const f=fixture(),a={binding_id:'binding_id',document_id:'doc',origin:'http://test',node_id:'node'};
 const p=await bindLoadedNativeRuntime(f.page,a);verifyLoadedNativeRuntime(p,a);
 const g=f.ctx.__loginomDockCollapseRuntimeV1;assert.equal(g.check(f.s),true);
 const old=f.s.DispatchMessageAsync;f.s.DispatchMessageAsync=()=>{};assert.throws(()=>g.check(f.s),/implementation/);f.s.DispatchMessageAsync=old;
 assert.throws(()=>g.check(f.s,{...f.message,WriteParameter:()=>{}}),/message implementation/);
 f.s.$T.$FSocket.readyState=3;assert.throws(()=>g.check(f.s),/transport/);f.s.$T.$FSocket.readyState=1;
 f.s.$T.$FSocket={readyState:1};assert.throws(()=>g.check(f.s),/objects/);
});

test('compact build is detected from the loaded runtime: all 53 canonical keys bind to its own slots and actual socket',()=>{
 const f=fixture();f.ctx.session=f.s;
 const read=()=>vm.runInContext('('+collectNativeRuntime.toString()+')(session)',f.ctx);
 const before=read(),move=(object,key,slot)=>{object[slot]=object[key];delete object[key];};
 assert.equal(before.profile,'canonical');assert.equal(before.objects[3],f.s.$T.$FSocket);
 move(f.s,'$DoDispatchMessageAsync','$2');move(f.s,'$GetNextMessageID','$8');
 assert.throws(read,/unknown runtime build/);
 move(f.message,'get_$ParametersOffset','$6');move(f.message,'$DoSetDataSize','$1');move(f.message,'$GrowData','$3');
 move(f.s.$T,'$SendMessage','$4');move(f.s.$T,'$InvalidateResponseAwaiters','$1');move(f.s.$T,'$CancelResponseAwaiters','$0');
 move(f.s.$T,'$FSocket','$a');
 const klass=f.ctx.rpc.TBGMessageDynamicData;
 for(const [key,slot] of [['$FSignatureOffset','$m'],['$FMessageTypeOffset','$f'],['$FMessageFormatVersionOffset','$d'],['$FMessageIDOffset','$e'],['$FObjectOwnerIDOffset','$i'],['$FObjectIDOffset','$h'],['$FMethodIDOffset','$g']])move(klass,key,slot);
 const observed=read();
 assert.equal(observed.profile,'compact');
 assert.deepEqual({...observed.slots,message:{...observed.slots.message}},{disposed:'$r',pendingDisconnect:'$y',transportStatus:'$F',socket:'$a',data:'$7',dataSize:'$8',message:{get_$ParametersOffset:'$6',$DoSetDataSize:'$1',$GrowData:'$3'}});
 assert.equal(Object.keys(observed.functions).length,53);
 for(const [key,fn] of Object.entries(before.functions))assert.equal(observed.functions[key],fn,key);
 assert.deepEqual(observed.constants,before.constants);assert.equal(observed.objects[3],f.s.$T.$a);
 const both=()=>{Object.assign(klass,before.constants);f.s.$DoDispatchMessageAsync=f.s.$2;f.message.$GrowData=f.message.$3;};
 both();assert.throws(read,/unknown runtime build/);
 for(const k of Object.keys(before.constants).slice(1))delete klass[k];delete f.s.$DoDispatchMessageAsync;delete f.message.$GrowData;
 assert.equal(read().profile,'compact');
 delete f.s.$T.$4;assert.throws(read,/missing transport\.\$4$/);
});

// The loaded compact build keeps the same objects under its own slot names.
function compact(f){
 const move=(object,key,slot)=>{object[slot]=object[key];delete object[key];};
 for(const [key,slot] of [['$FDisposed','$r'],['$FPendingDisconnect','$y'],['$FTransportStatus','$F'],['$DoDispatchMessageAsync','$2'],['$GetNextMessageID','$8']])move(f.s,key,slot);
 for(const [key,slot] of [['get_$ParametersOffset','$6'],['$DoSetDataSize','$1'],['$GrowData','$3']])move(f.message,key,slot);
 for(const [key,slot] of [['$SendMessage','$4'],['$InvalidateResponseAwaiters','$1'],['$CancelResponseAwaiters','$0'],['$FSocket','$a']])move(f.s.$T,key,slot);
 for(const [key,slot] of [['$FSignatureOffset','$m'],['$FMessageTypeOffset','$f'],['$FMessageFormatVersionOffset','$d'],['$FMessageIDOffset','$e'],['$FObjectOwnerIDOffset','$i'],['$FObjectIDOffset','$h'],['$FMethodIDOffset','$g']])move(f.ctx.rpc.TBGMessageDynamicData,key,slot);
 return f;
}
test('a compact build binds, guards its own session slots and verifies only against the compact pins',async()=>{
 const f=compact(fixture()),a={binding_id:'binding_id',document_id:'doc',origin:'http://test',node_id:'node'};
 const p=await bindLoadedNativeRuntime(f.page,a);
 assert.equal(p.profile,'compact');
 const guard=f.ctx.__loginomDockCollapseRuntimeV1;
 assert.equal(guard.check(f.s),true);assert.equal(guard.check(f.s,f.message),true);
 assert.deepEqual([guard.slots.data,guard.slots.dataSize],['$7','$8']);
 assert.throws(()=>guard.check(f.s,{...f.message,$3:()=>{}}),/message implementation/);
 for(const [object,slot,dead] of [[f.s,'$r',true],[f.s,'$y',true],[f.s,'$F',1],[f.s.$T.$a,'readyState',3]]){
  const live=object[slot];object[slot]=dead;assert.throws(()=>guard.check(f.s),/session transport not live/);object[slot]=live;
 }
 // Pins are hashes of this page's functions; the frozen observation is canonical.
 const own={functions:Object.fromEntries(Object.entries(p.sources).map(([k,v])=>[k,createHash('sha256').update(v).digest('hex')])),constants:p.constants};
 const profiles={canonical:{functions:{},constants:{}},compact:own};
 assert.equal(Object.keys(verifyLoadedNativeRuntime(p,a,profiles).functions).length,53);
 assert.throws(()=>verifyLoadedNativeRuntime({...p,profile:'canonical'},a,profiles),/supported profile/);
 // The real compact pins refuse a page whose functions are not the observed compact ones.
 assert.throws(()=>verifyLoadedNativeRuntime(p,a),/supported profile/);
});

test('full exact read on a compact build is refused before the Preview opens, with a verified clean refusal',async()=>{
 const f=compact(fixture()),node={document_id:'doc',workflow_id:'w',node_id:'node'},execution={status:'completed',execution_id:'doc:1:2'};
 const channel={observe:async({ready})=>{const s={prepared_node_context:{...node,verified:true,surface:'graph'},wizard:{status:'absent'}};assert.ok(ready(s));return s;},
  perform:async()=>assert.fail('no gesture is allowed')};
 const read={coverage:'full',ports:[0],sample_rows:50,require_exact_numbers:true};
 const error=await readCollapseNativeOutput(channel,read,{node,execution,document_id:'doc'},
  {operation:{id:'op'},execute:async code=>vm.runInThisContext('('+code+')')(f.page),exclusiveNodeOperation:()=>true},
  {targetOrigin:'http://test'}).then(()=>assert.fail('read was not refused'),e=>e);
 assert.match(error.message,/compact Loginom build.*without read\.coverage "full"/);
 assert.equal(verifiedNativeReadRefusal(error.nodePhaseRefusal,node,execution,read),true);
 for(const change of [r=>r.proof.node_context.node_id='other',r=>r.proof.binding.execution.execution_id='doc:1:3',r=>r.proof.binding.node_id='other',r=>r.cleanup_complete=false]){
  const r=structuredClone(error.nodePhaseRefusal);change(r);assert.equal(verifiedNativeReadRefusal(r,node,execution,read),false);
 }
});
