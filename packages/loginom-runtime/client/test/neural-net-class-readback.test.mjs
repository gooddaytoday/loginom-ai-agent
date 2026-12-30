import test from 'node:test';
import assert from 'node:assert/strict';
import {neuralNetClassConfigurationReadback,readNeuralNetClassSummary} from '../lib/neural-net-class-readback.mjs';
import {readVariableRecords} from '../lib/node-output-context.mjs';
import {decodePortCell} from '../lib/node-port-output.mjs';

const execution={
 status:'completed',verified:true,owner_verified:true,execution_id:'doc:root:7',process_id:'7.1',process_record_id:'child',
};
const predictorNames=['X','Y'];
const records=[
 ['TotalSamples','Всего примеров',4,36],
 ['TotalSelectedSamples','Отобрано примеров',4,36],
 ['TrainSamples','Обучающих примеров',4,36],
 ['TrainRMSError','Среднеквадратичная ошибка',3,0.0123456],
 ['TrainClsErrorPercentage','Ошибка классификации',3,0],
 ['TrainAvgCE','Кросс-энтропия',3,0.0123456],
 ['GTest_X','X|G-тест',3,0.125],
 ['GTestDF_X','X|Число степеней свободы G-теста',4,1],
 ['GTestPValue_X','X|P-значение G-теста',3,0.5],
 ['MutualInf_X','X|Взаимная информация',3,0.25],
 ['GTest_Y','Y|G-тест',3,0.25],
 ['GTestDF_Y','Y|Число степеней свободы G-теста',4,1],
 ['GTestPValue_Y','Y|P-значение G-теста',3,0.25],
 ['MutualInf_Y','Y|Взаимная информация',3,0.125],
];

function nativeSummary(rows=records,id=execution.execution_id){
 const items=rows.map(([Name,DisplayName,DataType,ValueVariant],Index)=>({
  isModel:true,data:{ID:Index,Index,Name,DisplayName,DataType,ValueVariant},
 }));
 const store={complete:true,loadCount:1,isLoading:()=>false,getData:()=>({items}),
  getCount:()=>items.length,getTotalCount:()=>items.length};
 return {status:'SUCCEEDED',verified:true,cleanup_complete:true,output:{
  ...readVariableRecords(store,'preview',decodePortCell),
  port:0,port_guid:'11111111-1111-1111-1111-111111111111',kind:'variables',
  native_source:'VariablesForm',source:'execution',fresh:true,execution_id:id,
  freshness_basis:'completed_execution_variables_preview',
 }};
}

test('reads Summary via variable output 0 and preserves actual typed values and display labels',async()=>{
 const native=nativeSummary();
 const channel={async readVariablePort(request){
  assert.deepEqual(request,{port:0,execution});
  return native;
 }};
 const result=await readNeuralNetClassSummary(channel,{execution,predictorNames});
 assert.deepEqual(result.variables.map(variable=>[variable.name,variable.label]),records.map(row=>row.slice(0,2)));
 assert.deepEqual(result.variables.slice(0,4).map(variable=>[variable.type,variable.cell.value]),
  [['integer','36'],['integer','36'],['integer','36'],['real',0.0123456]]);
});

test('rejects Summary from a different execution even when the schema and values agree',async()=>{
 const channel={async readVariablePort(){return nativeSummary(records,'doc:root:6');}};
 await assert.rejects(readNeuralNetClassSummary(channel,{execution,predictorNames}),/fresh native Summary/);
});

test('rejects a Summary with missing, reordered or mistyped native variables',async()=>{
 const reordered=[records[1],records[0],...records.slice(2)];
 const mistyped=records.map((row,index)=>index===1?[row[0],row[1],3,row[3]]:row);
 for(const rows of [records.slice(0,-1),reordered,mistyped]){
  const channel={async readVariablePort(){return nativeSummary(rows);}};
  await assert.rejects(readNeuralNetClassSummary(channel,{execution,predictorNames}),/Summary schema/);
 }
});


test('a configuration receipt cannot stand in for the native training execution',()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'nn'},source={...node,node_id:'source'};
 const configuration={node_context:node,fields:[{name:'X',usage_type:3},{name:'Y',usage_type:3},{name:'Class',usage_type:4}],
  normalization:[{name:'X',norm_type:0},{name:'Y',norm_type:0}],
  partition:{seed:2026,train_percent:100,test_percent:0,validation:'none'},
  training:{layers:0,restarts:1,regularization:0.001,max_epochs:500,continue_training:false,tune_structure:false,tune_regularization:false}};
 const phase=(name,value={})=>({phase:name,receipt_id:'nn:'+name,status:'verified',
  value:{verified:true,cleanup_complete:true,...value}});
 const readback=training=>neuralNetClassConfigurationReadback({node,operation_id:'nn',phases:[
  phase('input_mapping'),phase('configure',{configuration,validation:{status:'accepted_by_loginom_next'}}),
  phase('node_finish',{settings_applied:true}),phase('output_mapping'),
  phase('finish',{settings_applied:true,mode:'execute',execution_id:'prediction',training}),
 ]});
 const training={status:'trained',node,source:[{node:source,input:0,output:0}]};
 assert.throws(()=>readback(training),/explicit training/);
 assert.throws(()=>readback({...training,execution_id:'prediction'}),/explicit training/);
 const current=readback({...training,execution_id:'fit'});
 assert.equal(current.training.execution_id,'fit');
 assert.equal(current.model_identity_verified,false);
 assert.equal(current.package_persistence_verified,false);
});
