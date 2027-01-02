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

function createScrollFixture({scrollMax=120,anchorScrollRef='pane',anchorEnabled=true,stuck=false,continueTop=200}={}){
 const root='MF;TF-1;WizrdMCF',expected={layers:'Без скрытых слоев',restarts:1,regularization:0.001,max_epochs:500,continue_training:false,
  tune_structure:false,tune_regularization:false};
 const values={...expected,max_epochs:0,continue_training:true};
 const parameters=['layers','restarts','regularization','max_epochs','continue_training'];
 const tuning=['tune_structure','tune_regularization'];
 let stage='neural_class_training',scrollTop=0,filled=null;
 const calls=[];
 const boxAt=(y,height=22)=>({x:400,y,width:140,height});
 const interactionAt=box=>box.y+box.height/2<0||box.y+box.height/2>=800
  ?{state:'outside_viewport',point:null}
  :{state:'point_observed',point:{x:box.x+box.width/2,y:box.y+box.height/2}};
 const state=()=>{
  const keys=stage==='neural_class_training'?parameters:tuning,control=key=>root+';NativePage;'+key+';ValueControl';
  const fields=Object.fromEntries(keys.map(key=>[key,{tid:control(key),value:values[key]}]));
  const elements=keys.flatMap(key=>{
   const tid=control(key),verbs=typeof values[key]==='boolean'?['set_checked']:['fill','press'];
   if(key==='layers')return [{tid:tid+';trg_picker',ref:'picker',enabled:anchorEnabled,bounding_box:boxAt(260-scrollTop),interaction:interactionAt(boxAt(260-scrollTop)),scroll:{ref:anchorScrollRef,top:scrollTop,max_top:scrollMax},allowed_actions:['click','scroll']}];
   if(key==='restarts')return [{tid,ref:'restarts',enabled:anchorEnabled,bounding_box:boxAt(320-scrollTop),interaction:interactionAt(boxAt(320-scrollTop)),scroll:{ref:anchorScrollRef,top:scrollTop,max_top:scrollMax},allowed_actions:[...verbs,'scroll']}];
   if(key==='max_epochs'){
    const box=boxAt(812-scrollTop);
    return [{tid,ref:'max_epochs',enabled:true,bounding_box:box,interaction:interactionAt(box),scroll:{ref:'pane',top:scrollTop,max_top:scrollMax},allowed_actions:verbs}];
   }
   if(key==='continue_training'){
    const box=boxAt(continueTop-scrollTop);
    return [{tid:tid+';DisplayEl',ref:'continue_training',enabled:true,bounding_box:box,interaction:interactionAt(box),scroll:{ref:'pane',top:scrollTop,max_top:scrollMax},allowed_actions:verbs}];
   }
   return [{tid:typeof values[key]==='boolean'?tid+';DisplayEl':tid,ref:key,enabled:true,bounding_box:boxAt(360-scrollTop),interaction:interactionAt(boxAt(360-scrollTop)),scroll:{ref:'pane',top:scrollTop,max_top:scrollMax},allowed_actions:verbs}];
  });
  elements.push({tid:root+';btnNext',ref:'next',enabled:true,bounding_box:boxAt(750),interaction:{state:'point_observed',point:{x:470,y:761}},allowed_actions:['wizard_step']});
  return {geometry:{viewport:{width:1280,height:800}},wizard:{stage,root_tid:root},node_neural_class:{verified:true,fields},ui:{elements}};
 };
 const channel={
  async observe({ready}){const snapshot=state();assert.equal(ready(snapshot),true);return snapshot;},
  async perform({resolve,ready}){
   const snapshot=state();assert.equal(ready(snapshot),true);
   const action=resolve(snapshot);
   calls.push({...action});
   if(action.verb==='scroll'){
    if(!stuck)scrollTop=Math.max(0,Math.min(scrollMax,scrollTop+action.delta_y));
    return;
   }
   const target=snapshot.ui.elements.find(e=>e.ref===action.ref);
   if(target?.bounding_box&&['fill','set_checked'].includes(action.verb)){
    const centerY=target.bounding_box.y+target.bounding_box.height/2;
    if(centerY<0||centerY>=800)throw Error('UI_REFERENCE_OFFSCREEN: Observed control is outside the viewport');
   }
   if(action.verb==='fill')filled=Number(action.text);
   else if(action.verb==='press'){values[action.ref]=filled;filled=null;}
   else if(action.verb==='set_checked')values[action.ref]=action.checked;
   else if(action.verb==='wizard_step')stage=action.expected_stage;
  },
 };
 return {channel,calls,values,expected};
}

test('scrolls down to reveal offscreen max_epochs on 1280x800 and scrolls back up for continue_training',async()=>{
 const {channel,calls,values,expected}=createScrollFixture({continueTop:40});
 const actual=await configureNeuralNetClassTraining(channel,{restarts:1,regularization:0.001,max_epochs:500});
 assert.deepEqual(values,expected);
 assert.equal(actual.max_epochs,500);
 const downScroll=calls.findIndex(c=>c.verb==='scroll'&&c.delta_y>0);
 const fillEpochs=calls.findIndex(c=>c.verb==='fill'&&c.ref==='max_epochs');
 const upScroll=calls.findIndex(c=>c.verb==='scroll'&&c.delta_y<0);
 const disableContinue=calls.findIndex(c=>c.verb==='set_checked'&&c.ref==='continue_training');
 assert.ok(downScroll>=0&&downScroll<fillEpochs,'expected scroll down before filling max_epochs');
 assert.ok(upScroll>fillEpochs&&upScroll<disableContinue,'expected scroll up before disabling continue_training');
});

test('fails closed before editing offscreen max_epochs when anchor is missing, foreign or scroll is stuck',async()=>{
 for(const [name,opts,pattern] of [
  ['missing anchor',{anchorEnabled:false},/scroll anchor/],
  ['foreign scroll ref',{anchorScrollRef:'other-pane'},/scroll anchor/],
  ['stuck pane',{stuck:true},/pane did not scroll/],
 ]){
  const {channel,calls}=createScrollFixture(opts);
  await assert.rejects(()=>configureNeuralNetClassTraining(channel,{restarts:1,regularization:0.001,max_epochs:500}),pattern,name);
  assert.equal(calls.some(c=>c.verb==='fill'&&c.ref==='max_epochs'),false,name+' must not attempt offscreen fill');
 }
});

test('NodeReadinessTimeout from neural_class_tuning preserves type and includes reason and observed controls',async()=>{
 const {NodeReadinessTimeout}=await import('../lib/node-procedure.mjs');
 const root='MF;TF-1;WizrdMCF';
 const channel={
  async observe({condition,ready}){
   if(condition==='owned NeuralnetClass training settings'){
    return {wizard:{stage:'neural_class_training',root_tid:root},node_neural_class:{verified:true,fields:{
     layers:{tid:root+';l',value:'Без скрытых слоев'},
     restarts:{tid:root+';r',value:1},
     regularization:{tid:root+';reg',value:0.001},
     max_epochs:{tid:root+';e',value:500},
     continue_training:{tid:root+';c',value:false},
    }},ui:{elements:[]}};
   }
   const failing={wizard:{stage:'neural_class_tuning',title:'Autofit',root_tid:root},
    node_neural_class:{verified:false,reason:'neural_class_control_tune_structure',observed:[{tid:';cbReg',xtype:'checkboxfield',labels:['подобрать']}]},
    ui:{elements:[]}};
   assert.equal(ready(failing),false);
   throw new NodeReadinessTimeout(condition);
  },
  async perform(){},
 };
 await assert.rejects(
  ()=>configureNeuralNetClassTraining(channel,{restarts:1,regularization:0.001,max_epochs:500}),
  err=>err instanceof NodeReadinessTimeout
   &&err.message.includes('neural_class_control_tune_structure')
   &&err.message.includes('cbReg'),
 );
});

test('disable supports a checkbox with null tid and matching identity.anchor_tid',async()=>{
 const root='MF;TF-1;WizrdMCF';
 const values={layers:'Без скрытых слоев',restarts:1,regularization:0.001,max_epochs:500,continue_training:false,
  tune_structure:true,tune_regularization:false};
 let stage='neural_class_training';
 const state=()=>{
  const keys=stage==='neural_class_training'?['layers','restarts','regularization','max_epochs','continue_training']:['tune_structure','tune_regularization'];
  const fields=Object.fromEntries(keys.map(k=>[k,{tid:root+';'+k,value:values[k]}]));
  const elements=stage==='neural_class_tuning'
   ?[{tid:null,identity:{anchor_tid:root+';tune_structure'},ref:'ts',allowed_actions:['set_checked']},
     {tid:root+';tune_regularization',ref:'tr',allowed_actions:['set_checked']}]
   :[{tid:root+';btnNext',ref:'next',allowed_actions:['wizard_step']}];
  return {wizard:{stage,root_tid:root},node_neural_class:{verified:true,fields},ui:{elements}};
 };
 const channel={
  async observe({ready}){const s=state();assert.equal(ready(s),true);return s;},
  async perform({resolve}){const a=resolve(state());if(a.verb==='wizard_step')stage=a.expected_stage;else if(a.verb==='set_checked'&&a.ref==='ts')values.tune_structure=a.checked;},
 };
 const actual=await configureNeuralNetClassTraining(channel,{restarts:1,regularization:0.001,max_epochs:500});
 assert.equal(actual.tune_structure,false);
});
