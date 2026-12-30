import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readNeuralNetClassBrowser} from '../lib/neural-net-class-context.mjs';

test('observes controls by exact caption and owned Ext input, refusing a duplicate',()=>{
 const prefix='MF;TF-1',base=prefix+';WizrdMCF';
 const items=[
  ['HiddenLayers','Количество скрытых слоёв','Один скрытый слой'],
  ['Attempts','Количество рестартов',10],
  ['Decay','Коэффициент регуляризации','0,001'],
  ['EpochCap','Максимальное количество эпох',500],
  ['pedContinueTraining','Продолжить обучение',false],
 ];
 const input=[],components=new Map();
 const root={checkVisibility:()=>true,contains:e=>input.includes(e)||e===title,querySelectorAll:()=>input};
 const title={textContent:'Настройка параметров нейросети',checkVisibility:()=>true};
 for(const [id,label,value] of items){
  const element={id,checkVisibility:()=>true,getAttribute:()=>base+';NeuralForm;'+id+';ValueControl'};
  input.push(element);components.set(id,{el:{dom:element},getFieldLabel:()=>label,getValue:()=>value,getRawValue:()=>value});
 }
 const document={querySelectorAll:selector=>selector==='[data-tid='+JSON.stringify(base)+']'?[root]:
  selector==='[data-tid='+JSON.stringify(base+';cardWizardPanel;p.h;p.t')+']'?[title]:[]};
 const observe=()=>JSON.parse(JSON.stringify(vm.runInNewContext('('+readNeuralNetClassBrowser.toString()+')('+JSON.stringify(prefix)+')',
  {document,Ext:{getCmp:id=>components.get(id)}})));
 const actual=observe();
 assert.equal(actual.verified,true);
 assert.equal(actual.fields.layers.value,'Один скрытый слой');
 assert.deepEqual(actual.fields.regularization,{tid:base+';NeuralForm;Decay;ValueControl',value:0.001});
 input.push(input[2]);
 assert.equal(observe().verified,false);
});
