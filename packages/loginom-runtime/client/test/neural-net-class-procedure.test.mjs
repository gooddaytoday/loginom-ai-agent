import test from 'node:test';
import assert from 'node:assert/strict';
import {configureNeuralNetClassTraining} from '../lib/neural-net-class-procedure.mjs';

test('the owned training pages select zero layers, set fit limits and disable both tuning options',async()=>{
 const root='MF;TF-1;WizrdMCF',expected={layers:'Без скрытых слоев',restarts:1,regularization:0.001,max_epochs:500,continue_training:false,
  tune_structure:false,tune_regularization:false};
 const values={...expected,layers:'Один скрытый слой',restarts:10,max_epochs:0,continue_training:true,tune_structure:true,tune_regularization:true};
 const parameters=['layers','restarts','regularization','max_epochs','continue_training'];
 const tuning=['tune_structure','tune_regularization'];
 let stage='neural_class_training',picker=false,filled=null;
 const calls=[];
 const state=()=>{
  const keys=stage==='neural_class_training'?parameters:tuning,control=key=>root+';NativePage;'+key+';ValueControl';
  const fields=Object.fromEntries(keys.map(key=>[key,{tid:control(key),value:values[key]}]));
  const elements=keys.flatMap(key=>{
   const tid=control(key),verbs=typeof values[key]==='boolean'?['set_checked']:['fill','press'];
   return key==='layers'?[{tid:tid+';trg_picker',ref:'picker',allowed_actions:['click']},
    ...(picker?[{tid:tid+';boundlist;Без_скрытых_слоев',ref:'zero',label:expected.layers,allowed_actions:['click']}]:[])]:
    [{tid:typeof values[key]==='boolean'?tid+';DisplayEl':tid,ref:key,allowed_actions:verbs}];
  });
  elements.push({tid:root+';btnNext',ref:'next',allowed_actions:['wizard_step']});
  return {wizard:{stage,root_tid:root},node_neural_class:{verified:true,fields},ui:{elements}};
 };
 const channel={
  async observe({ready}){const snapshot=state();assert.equal(ready(snapshot),true);return snapshot;},
  async perform({resolve,ready}){const snapshot=state();assert.equal(ready(snapshot),true);const action=resolve(snapshot);calls.push([action.ref,action.verb]);
   if(action.ref==='picker')picker=true;
   else if(action.ref==='zero'){values.layers=expected.layers;picker=false;}
   else if(action.verb==='fill')filled=Number(action.text);
   else if(action.verb==='press'){values[action.ref]=filled;filled=null;}
   else if(action.verb==='set_checked')values[action.ref]=action.checked;
   else if(action.ref==='next')stage=action.expected_stage;
  },
 };
 const actual=await configureNeuralNetClassTraining(channel,{restarts:1,regularization:0.001,max_epochs:500});
 assert.deepEqual(values,expected);
 assert.deepEqual(actual,{layers:0,restarts:1,regularization:0.001,max_epochs:500,continue_training:false,
  tune_structure:false,tune_regularization:false});
 assert.equal(calls.some(([ref])=>ref==='regularization'),false);
});
