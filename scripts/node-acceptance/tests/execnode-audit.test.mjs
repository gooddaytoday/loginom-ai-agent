import assert from 'node:assert/strict';
import test from 'node:test';
import {observeSavedExecNode,verifyExecNodeGraph,verifyExecNodeProcesses} from '../execnode-audit.mjs';

const ref=node_id=>({document_id:'document',workflow_id:'workflow',node_id});
const node=(node_id,type,label)=>({ref:ref(node_id),type,label,inputs:[0],outputs:[0]});
const nodes=[
 node('main','transform.calculator','Расчёт'),node('decoy','transform.calculator','Расчёт'),
 node('exec','control.exec_node','Повторный расчёт'),node('old','imports.text','Базовые данные'),
 node('new','imports.text','Новые данные'),
];
const links=[['old','main'],['old','decoy'],['new','exec']].map(([source,target])=>({source,target,output:0,input:0}));
const graph={complete:true,document_id:'document',workflow_ref:{workflow_id:'workflow'},nodes,links};
const expected={
 base:{label:'Расчёт',description:'Основной источник',upstream_label:'Базовые данные'},
 decoy:{label:'Расчёт',description:'Контрольный дубль',upstream_label:'Базовые данные'},
 exec_node:{label:'Повторный расчёт',save_own_configuration:false,input:{source_label:'Новые данные',source_port:0,target_port:0},output_port:0},
};
const native={node:ref('exec'),vendor_id:'vendor',base_ref:ref('main'),save_own_configuration:false,
 input:{port:0,port_guid:'data-in'},output:{port:0,port_guid:'data-out'},
 calculators:[{node:ref('main'),description:'Основной источник'},{node:ref('decoy'),description:'Контрольный дубль'}]};

test('cold graph audit proves the intended same-caption base and independent tabular link',()=>{
 assert.deepEqual(verifyExecNodeGraph(graph,expected,native).bases,[ref('main'),ref('decoy')]);
 for(const bad of [{...native,base_ref:ref('decoy')},{...native,save_own_configuration:true},
  {...native,calculators:[native.calculators[0],native.calculators[0]]}])
  assert.throws(()=>verifyExecNodeGraph(graph,expected,bad),/COLD_EXECNODE/);
 assert.throws(()=>verifyExecNodeGraph({...graph,links:links.slice(0,2)},expected,native),/COLD_EXECNODE/);
});

test('process proof requires complete children of the fresh owned execution group',()=>{
 const audited=verifyExecNodeGraph(graph,expected,native);
 const execution={root_id:'root',group_id:'7',group_record_id:'group',process_id:'7.2',
  process_record_id:'owned',execution_id:'document:root:7',owner_verified:true,verified:true,status:'completed'};
 const journal={root_id:'root',group_id:'7',group_record_id:'group',complete:true,children:[
  {process_id:'7.1',record_id:'import',node_id:'new'},{process_id:'7.2',record_id:'owned',node_id:'exec'},
 ]};
 assert.equal(verifyExecNodeProcesses(audited,execution,journal).base_nodes_executed,0);
 for(const id of ['main','decoy',null]){
  const children=[...journal.children,{process_id:'7.3',record_id:'extra',node_id:id}];
  assert.throws(()=>verifyExecNodeProcesses(audited,execution,{...journal,children}),/COLD_EXECNODE/);
 }
 assert.throws(()=>verifyExecNodeProcesses(audited,execution,{...journal,group_record_id:'stale'}),/COLD_EXECNODE/);
});

test('cold graph audit resolves the native reader from the candidate build',async()=>{
 const absent=Error('candidate ExecNode reader unavailable');
 await assert.rejects(observeSavedExecNode({
  graph,want:expected,
  load:path=>{
   assert.equal(path,'client/lib/control-execnode-context.mjs');
   throw absent;
  },
  execute:()=>assert.fail('The browser should not run without the candidate reader'),
 }),error=>error===absent);
});
