import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {preflightUngroup,createUngroupNodeSupport} from '../lib/ungroup-node.mjs';
import {resolveUngroupFields,ungroupOutputFields} from '../lib/ungroup-parameters.mjs';
// LAB-785 shares-1 journal:479,500: the production Preview reader supplies
// names/types only. Native input mappings separately prove data_kind.
const observed=[['Group','Total'],['Group','Item','Share']].map(ns=>ns.map((name,index)=>({index,name,label:name,type:['Total','Share'].includes(name)?'real':'string'})));
const parameters={ungroup:{keys:[{total:'Group',support:'Group'}],value_field:'Total',item_field:'Item',share_field:'Share',rounding:{format:'none'},balance:'none'}};
function run(schemas=observed){
 const calls=[];
 // Substitute the browser read dependency, not the production preflight branch.
 const preflight=vm.runInNewContext('('+preflightUngroup.toString()+')',{
  resolveUngroupFields,ungroupOutputFields,need:(v,m)=>{if(!v)throw Error(m);},
  preflightTabularSource:async(o,cfg,config,options)=>{calls.push(options.inputPort);options.resolve(parameters,schemas[options.inputPort]);return {verified:true,cleanup_complete:true};},
 });
 return {calls,promise:preflight({operation:{parameters:{target:{kind:'new'},parameters,finish:'execute'}}},{},{})};
}
test('ungroup new-source preflight accepts actual Preview schema without inventing data kind',async()=>{
 const f=run(),r=await f.promise;assert.equal(r.verified,true);assert.deepEqual(f.calls,[0,1]);assert.equal(r.proofs.length,2);
 assert.ok(observed.every(fs=>fs.every(f=>f.data_kind===undefined)));
});
test('ungroup preflight still rejects incompatible types and missing fields before target effects',async()=>{
 for(const change of [fs=>fs[0][1].type='string',fs=>fs[1][2].type='string',fs=>fs[1][0].type='integer',fs=>fs[1].pop()]){
  const fs=structuredClone(observed);change(fs);await assert.rejects(run(fs).promise);
 }
});
test('complete native mappings still require continuous numeric total/share roles',()=>{
 const mapped=observed.map(fs=>fs.map(f=>({...f,data_kind:['Total','Share'].includes(f.name)?'Непрерывный':'Дискретный'})));
 assert.doesNotThrow(()=>resolveUngroupFields(parameters.ungroup,mapped));
 for(const [port,index] of [[0,1],[1,2]]){const f=structuredClone(mapped);f[port][index].data_kind='Дискретный';assert.throws(()=>resolveUngroupFields(parameters.ungroup,f),/continuous/);}
});

// D32 B15 reconciliation (materialize transform.ungroup_data computed on a reopened B15 package; lab-3 stand
// 6 of 6): the Calculator feeding input 1 had not run, exposed only its formula fields, the committed input lost
// lease_id/district_code and the apply ended AMBIGUOUS (lost-links question or reopened input columns). Refuse first.
test('D32 an existing Ungroup whose input sources have not run in this session is refused before the target with the run route',async()=>{
 const ref={document_id:'doc',workflow_id:'wf',node_id:'ug'},node=id=>({document_id:'doc',workflow_id:'wf',node_id:id});
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'path',label:'Scenario'}]},target:{kind:'existing',type:'transform.ungroup_data',ref},inputs:[],mappings:[],mode:'computed',parameters:{},finish:'execute'};
 const graph={nodes:[{ref:node('text')},{ref:node('calc')},{ref}],links:[{source:'text',target:'ug',input:0,output:0},{source:'calc',target:'ug',input:1,output:0}]};
 const ran=id=>({cleanup_confirmed:true,request:{target:{type:'x'}},outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{node:node(id),cleanup_complete:true,execution:{status:'completed',execution_id:'e-'+id}}}});
 for(const [history,route] of [[[],/First execute the nodes feeding inputs 0 and 1 via dock_node_apply with its existing ref, inputs:\[\] and finish:"execute"/],
  [[ran('text')],/First execute the node feeding input 1 via dock_node_apply/],[[ran('calc')],/First execute the node feeding input 0 via dock_node_apply/]]){
  let executed=0;
  const options={operation:{id:'op',parameters:request,nodeTargetAdapter:{observe:async()=>structuredClone(graph)}},nodeHistory:()=>history,now:Date.now,onRecord:async event=>event,
   execute:async()=>{executed++;return {};}};
  await assert.rejects(createUngroupNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'}).nodeApplyDriverFactory(options).beforeTarget({deadline:Date.now()+10000}),error=>{
   assert.deepEqual(error.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
   assert.match(error.message,/No node was changed\./);assert.match(error.message,route);return true;
  });
  assert.equal(executed,0);
 }
 const options={operation:{id:'op',parameters:request,nodeTargetAdapter:{observe:async()=>structuredClone(graph)}},nodeHistory:()=>[ran('text'),ran('calc')],now:Date.now,onRecord:async event=>event,execute:async()=>({})};
 assert.equal((await createUngroupNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'}).nodeApplyDriverFactory(options).beforeTarget({deadline:Date.now()+10000}))?.not_applicable??true,true);
});
