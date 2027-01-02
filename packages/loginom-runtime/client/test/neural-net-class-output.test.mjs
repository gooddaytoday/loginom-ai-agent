import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyNeuralNetClassPredictions} from '../lib/neural-net-class-readback.mjs';

test('prediction readback preserves native rows and rejects posterior outside the probability range',()=>{
 const settings={input_fields:['X','Y'],target_field:'Class'};
 const schema=[['PredictedClsID','integer'],['ActualClsID','integer'],['Class_predicted','string'],
  ['PredictedClsProb','real'],['GiniIndex','real'],['X','real'],['Y','real'],['Class','string']]
  .map(([name,type],index)=>({index,name,type,label:name}));
 const output={schema,sample:[[null,null,null,{type:'real',is_null:false,value:'0.990000000000001'}]]};
 assert.equal(verifyNeuralNetClassPredictions(output,settings),output);
 assert.throws(()=>verifyNeuralNetClassPredictions({...output,sample:[[null,null,null,{type:'real',is_null:false,value:1.02}]]},settings),/posterior/);
 assert.throws(()=>verifyNeuralNetClassPredictions({...output,schema:schema.toReversed()},settings),/prediction schema/);
});
