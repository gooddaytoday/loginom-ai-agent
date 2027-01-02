import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readEmClustOutputs} from '../lib/em-clust-output.mjs';
import {decodePortCell} from '../lib/node-port-output.mjs';

const fields = [
 {name:'RowID',label:'RowID',type:'integer',usage_type:0},
 {name:'X',label:'X',type:'real',data_kind:'Непрерывный',usage_type:3},
 {name:'Y',label:'Y',type:'real',data_kind:'Непрерывный',usage_type:3},
];
const columns = [
 [['Cluster','Номер кластера','integer'],['Probability','Вероятность принадлежности','real'],['RowID','RowID','integer'],['X','X','real'],['Y','Y','real']],
 [['Cluster','Номер кластера','integer'],['X','X','real'],['Y','Y','real']],
];
const values = [[[0,0.8765432101234,101,-9.75,-10],[1,1,102,9.75,10]], [[0,-10,-10],[1,10,10]]];
const execution = {execution_id:'execute-1'};
const context = {portExecution:execution,execution,receipt_id:'operation:read'};
const read = {ports:[0,1],sample_rows:16,require_exact_numbers:true};

function studioOutput(port) {
 const schema = columns[port].map(([name,label,type],index)=>({index,name,label,type}));
 const sample = values[port].map(row=>row.map((value,index)=>decodePortCell(value,schema[index].type).cell));
 return {port,port_guid:'native-port-'+port,fresh:true,execution_id:execution.execution_id,schema,sample,
  row_count:sample.length,sample_rows:sample.length,sample_complete:true};
}

test('reads the ordered assignment and center tables from one completed execution',async()=>{
 const requests = [];
 const result = await readEmClustOutputs({async readOutputPort(request){
  requests.push(request);
  return {output:studioOutput(request.port)};
 }},read,context,{fields});
 assert.deepEqual(requests,[0,1].map(port=>({port,execution,sampleRows:16,requireExactNumbers:true})));
 assert.equal(result.status,'complete');
 assert.equal(result.execution_id,'execute-1');
 assert.equal(result.evidence_ref,'operation:read');
 assert.deepEqual(result.ports.map(port=>port.port_guid),['native-port-0','native-port-1']);
 assert.deepEqual(result.ports.map(port=>port.schema.map(field=>field.name)),
  [['Cluster','Probability','RowID','X','Y'],['Cluster','X','Y']]);
 assert.deepEqual(result.ports[0].sample.map(row=>row.map(cell=>cell.value)),
  [['0',0.8765432101234,'101',-9.75,-10],['1',1,'102',9.75,10]]);
 assert.deepEqual(result.ports[1].sample.map(row=>row.map(cell=>cell.value)),[['0',-10,-10],['1',10,10]]);
});

test('rejects a probability outside the closed unit interval even within an oracle tolerance',async()=>{
 await assert.rejects(readEmClustOutputs({async readOutputPort(portRequest){
  const output = studioOutput(portRequest.port);
  output.sample[0][1] = decodePortCell(1 + 1e-10,'real').cell;
  return {output};
 }},{...read,ports:[0]},context,{fields}),/finite probability in \[0,1\]/);
});

test('refuses outputs that reuse the same native port',async()=>{
 await assert.rejects(readEmClustOutputs({async readOutputPort(portRequest){
  return {output:{...studioOutput(portRequest.port),port_guid:'same-port'}};
 }},read,context,{fields}),/distinct native port/);
});

test('refuses a centers table returned from a different execution',async()=>{
 await assert.rejects(readEmClustOutputs({async readOutputPort({port}){
  const output=studioOutput(port);
  return {output:port===1?{...output,execution_id:'previous-execute'}:output};
 }},read,context,{fields}),/current execution/);
});
