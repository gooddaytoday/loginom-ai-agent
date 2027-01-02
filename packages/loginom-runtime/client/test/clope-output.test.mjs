import test from 'node:test';
import assert from 'node:assert/strict';
import {clopeOutputColumns,readClopeOutputs} from '../lib/clope-output.mjs';

const config={roles:{transaction:'tx'},fields:[{name:'Transaction',label:'Custom tx label',type:'string',usage_type:'tx'}]};
const schema=clopeOutputColumns(config);
const observedSchema=[
 [{name:'Cluster',type:'integer',label:'Номер кластера'},{name:'Transaction',type:'string',label:''}],
 [{name:'Cluster',type:'integer',label:'Номер кластера'},...['N','W','S'].map(name=>({name,label:'',type:'integer'}))],
];
const maps={ports:schema.map((columns,port)=>({port,schema:columns}))};
const read={ports:[0,1],sample_rows:100,require_exact_numbers:true};
const ctx={execution:{execution_id:'execute-1'},portExecution:{execution_id:'execute-1',owner_verified:true},receipt_id:'clope:read'};

test('both CLOPE outputs retain native cluster IDs and exact N/W/S from one execution',async()=>{
 const rows=[[['19','T1'],['19','T2'],['23','T3']],[['19','2','2','4'],['23','1','2','2']]];
 const calls=[];
 const channel={async readOutputPort(args){
  calls.push(args);
  const {port}=args;
  return {output:{port,port_guid:'port-'+port,execution_id:'execute-1',fresh:true,
   schema:observedSchema[port],sample_complete:true,sample:rows[port]}};
 }};
 const result=await readClopeOutputs(channel,read,ctx,maps);
 assert.equal(result.status,'complete');
 assert.equal(result.execution_id,'execute-1');
 assert.deepEqual(result.ports.map(port=>port.sample),rows);
 assert.deepEqual(result.ports.map(port=>port.schema),observedSchema);
 assert.deepEqual(calls,read.ports.map(port=>({port,execution:ctx.portExecution,sampleRows:100,requireExactNumbers:true})));

 for(const patch of [
  {execution_id:'teach-1'},
  {port_guid:'port-0'},
  {schema:[...observedSchema[1]].reverse()},
  {schema:[{...observedSchema[1][0],label:'Wrong'},...observedSchema[1].slice(1)]},
 ]){
  await assert.rejects(readClopeOutputs({async readOutputPort(args){
   const {output}=await channel.readOutputPort(args);
   return {output:args.port===1?{...output,...patch}:output};
  }},read,ctx,maps),patch.schema?.[0]?.label==='Wrong'?/on port 1: observed=.*Wrong/:/CLOPE/);
 }
});
