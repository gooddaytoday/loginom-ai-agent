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

test('reads zero from a unique native seed input and refuses unknown values',()=>{
 const prefix='MF;TF-1',base=prefix+';WizrdMCF',tid=base+';LearnPartitionWizard;RandSeedEdit;edtRandSeed;ValueControl';
 const title={textContent:'Разбиение на множества',checkVisibility:()=>true};
 const input={id:'seed',checkVisibility:()=>true,matches:()=>true,value:'2026'};
 const inputs=[input];
 const root={checkVisibility:()=>true,contains:element=>element===title||inputs.includes(element)};
 const elements=new Map([[base,[root]],[base+';cardWizardPanel;p.h;p.t',[title]],[tid,inputs]]);
 const document={querySelectorAll:selector=>elements.get(JSON.parse(selector.slice('[data-tid='.length,-1)))??[]};
 const observe=value=>vm.runInNewContext('('+readNeuralNetClassBrowser.toString()+')(prefix)',{
  prefix,document,Ext:{getCmp:()=>({el:{dom:input},getValue:()=>value})},
 });
 for(const zero of [0,'0'])assert.equal(observe(zero).fields.seed.value,0);
 for(const invalid of [null,undefined,'','not a number',false,NaN,Infinity,1.5]){
  assert.equal(observe(invalid).verified,false,String(invalid));
 }
 inputs.push({...input,id:'other-seed'});
 assert.equal(observe(2026).verified,false);
});

test('reads NeuralNetAutofitWizard ExtJS 6 BooleanPropEdit, nested checkbox, standalone Checkbox, FieldSet toggle, and ignores hidden card',async t=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1280,height:800}});
 const prefix='MF;TF-1',base=prefix+';WizrdMCF',auto=base+';NeuralNetAutofitWizard';
 await page.setContent(`<!doctype html>
  <div data-tid="${base}">
   <div data-tid="${base};cardWizardPanel;p.h;p.t">Настройка автоматического подбора параметров нейросети</div>
   <div class="x-hidden-offsets" data-tid="${base};NeuralNetParamsWizard">
    <div id="hidden-dup" data-tid="${base};NeuralNetParamsWizard;pedStruct;ValueControl">
     <label class="x-form-item-label">Подобрать структуру</label>
    </div>
   </div>
   <div data-tid="${auto}">
    <div class="item" data-tid="${auto};pedTuneStruct">
     <label class="x-form-item-label">Подобрать структуру:</label>
     <div id="vc-struct" data-tid="${auto};pedTuneStruct;ValueControl">
      <div id="nested-cb" class="x-form-type-checkbox"></div>
      <label class="x-form-cb-label"></label>
     </div>
    </div>
    <div class="item" data-tid="${auto};pedTuneReg">
     <div id="vc-reg" data-tid="${auto};pedTuneReg;ValueControl"></div>
    </div>
   </div>
  </div>`);
 const setupCmp=()=>page.evaluate(()=>{
  const map={
   'hidden-dup':{el:{dom:document.getElementById('hidden-dup')},fieldLabel:'Подобрать структуру',getValue:()=>false},
   'vc-struct':{el:{dom:document.getElementById('vc-struct')},xtype:'booleanpropedit',fieldLabel:'',getValue:()=>true},
   'nested-cb':{el:{dom:document.getElementById('nested-cb')},xtype:'checkboxfield',fieldLabel:'',getValue:()=>true},
   'vc-reg':{el:{dom:document.getElementById('vc-reg')},xtype:'booleanpropedit',fieldLabel:' \u00a0 ',boxLabel:'Подобрать коэффицент регуляризации',getValue:()=>false},
  };
  globalThis.Ext={getCmp:id=>map[id]};
 });
 await setupCmp();
 let res=await page.evaluate(({fn,prefix})=>new Function('return ('+fn+')(arguments[0])')(prefix),{fn:readNeuralNetClassBrowser.toString(),prefix});
 assert.equal(res.verified,true,JSON.stringify(res));
 assert.deepEqual(res.fields.tune_structure,{tid:auto+';pedTuneStruct;ValueControl',value:true});
 assert.deepEqual(res.fields.tune_regularization,{tid:auto+';pedTuneReg;ValueControl',value:false});

 // Standalone Checkbox (no ;ValueControl) and FieldSet checkboxToggle
 await page.setContent(`<!doctype html>
  <div data-tid="${base}">
   <div data-tid="${base};cardWizardPanel;p.h;p.t">Настройка автоматического подбора параметров нейросети</div>
   <div data-tid="${auto}">
    <fieldset>
     <legend>
      <div id="fs-struct" class="x-fieldset-header-checkbox" data-tid="${auto};fsStruct"></div>
      <span class="x-fieldset-header-text">Подобрать структуру</span>
     </legend>
    </fieldset>
    <div id="cb-reg" class="x-form-type-checkbox" data-tid="${auto};cbReg">
     <label class="x-form-cb-label">Подобрать коэффициент регуляризации</label>
    </div>
   </div>
  </div>`);
 await page.evaluate(()=>{
  const map={
   'fs-struct':{el:{dom:document.getElementById('fs-struct')},xtype:'checkboxfield',getValue:()=>false},
   'cb-reg':{el:{dom:document.getElementById('cb-reg')},xtype:'checkboxfield',getValue:()=>true},
  };
  globalThis.Ext={getCmp:id=>map[id]};
 });
 res=await page.evaluate(({fn,prefix})=>new Function('return ('+fn+')(arguments[0])')(prefix),{fn:readNeuralNetClassBrowser.toString(),prefix});
 assert.equal(res.verified,true,JSON.stringify(res));
 assert.deepEqual(res.fields.tune_structure,{tid:auto+';fsStruct',value:false});
 assert.deepEqual(res.fields.tune_regularization,{tid:auto+';cbReg',value:true});

 // Missing match returns verified:false with diagnostic observed controls
 await page.evaluate(()=>{
  const map={
   'cb-reg':{el:{dom:document.getElementById('cb-reg')},xtype:'checkboxfield',getValue:()=>true},
  };
  globalThis.Ext={getCmp:id=>map[id]};
 });
 res=await page.evaluate(({fn,prefix})=>new Function('return ('+fn+')(arguments[0])')(prefix),{fn:readNeuralNetClassBrowser.toString(),prefix});
 assert.equal(res.verified,false);
 assert.equal(res.reason,'neural_class_control_tune_structure');
 assert.ok(Array.isArray(res.observed)&&res.observed.length===1,JSON.stringify(res));
 assert.equal(res.observed[0].tid,';NeuralNetAutofitWizard;cbReg');
});
