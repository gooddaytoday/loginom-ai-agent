import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {configureNeuralNetReg} from '../lib/neural-net-reg-procedure.mjs';
import {createUserWorkflowBindings,userNodeTool} from '../lib/user-workflow.mjs';

const type='datamining.neural_net_reg';
const workflow={document_id:'doc',workflow_id:'flow'};
const ref=node_id=>({...workflow,node_id});
const request=()=>({
  operation_id:'train1',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
    navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:''}]},
  target:{kind:'new',type,position:{x:96,y:80}},
  inputs:[{source:ref('import'),output:0,input:0}],mode:'manual',
  parameters:{input_field:'X',target_field:'Y',seed:1729},mappings:[],finish:'execute',
  read:{ports:[0],variable_ports:[0],sample_rows:41,require_exact_numbers:true},
  budgets:{configure_ms:1000,execute_ms:1000,total_ms:10000}
});
const admit=r=>validateNodeApplyRequest(r,createCandidateNodeSupport({}).nodeApplyHandlers,{fresh:true});

test('the node tool admits a minimal training request with predictions and the summary',()=>{
  assert.doesNotThrow(()=>admit(request()));
});

test('public manual training admits input_field in both tool profiles',async t=>{
  const full=request();
  const tool=nodeApiTools.find(entry=>entry.name==='dock_node_apply');
  const compactTool=userNodeTool(tool);
  const workflows=createUserWorkflowBindings();
  workflows.remember({document_id:full.document_id,workflow_ref:full.workflow_ref});
  const {budgets,workflow_ref,...parameters}=full;
  const compact={...parameters,workflow_ref:{workflow_id:workflow_ref.workflow_id}};
  const profiles=[
    {name:'full',tool,request:full,expand:args=>args},
    {name:'compact',tool:compactTool,request:compact,expand:args=>{
      validateActionParameters(compactTool.inputSchema,args);
      return workflows.expandNode(args);
    }},
  ];
  for(const profile of profiles) await t.test(profile.name,async()=>{
    const calls=[];
    const runtime={tools:nodeApiTools,startNodeApply:args=>{
      admit(args);
      calls.push(args);
      return {accepted:true};
    }};
    const dispatch=args=>dispatchNodeApi(runtime,tool.name,profile.expand(args));
    const validate=new AjvJsonSchemaValidator().getValidator(profile.tool.inputSchema);
    assert.deepEqual(await dispatch(profile.request),{accepted:true});
    assert.equal(validate(profile.request).valid,true);
    assert.deepEqual(calls[0].parameters,full.parameters);

    const linear={...profile.request,target:{...profile.request.target,type:'datamining.lin_regression'},
      mode:'enter',parameters:{input_fields:['X'],target_field:'Y'}};
    assert.deepEqual(await dispatch(linear),{accepted:true});
    const extraField={...linear,parameters:{...linear.parameters,input_field:'X'}};
    if(profile.name==='full') assert.equal(validate(extraField).valid,false);
    await assert.rejects(dispatch(extraField),/input_field\b/);
    assert.equal(calls.length,2);
  });
});

function manualNormalizationFixture({foreign=false}={}){
  const node={...ref('network'),verified:true};
  const fields=['X','Y'].map((name,index)=>({
    name,label:name,index,type:'real',data_kind:'Непрерывный',field_id:String(index),
    record_id:'role-'+index,usage_type:3+index,
  }));
  const source_fields=fields.map(field=>({...field,record_id:'source-'+field.index}));
  const inputMapping={
    verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'TuneDataSourceMappingWizard',
    node_context:{...node,input_port:{port:0}},source_fields,
    target_fields:fields.map((field,index)=>({...field,source:source_fields[index]})),
  };
  const editorRoot=(foreign?'OtherWizard':'W')+';ColumnsEditForm';
  const selectedField='W;NormTuneWizard;colDisplayName_X',edit='W;NormTuneWizard;btnEdit';
  const picker=editorRoot+';cbxNormType;trg_picker',option=editorRoot+';cbxNormType;boundlist;Нет';
  const apply=editorRoot+';btnApply';
  const valuesByStage={
    learn_partition:{seed:1729},
    neuralnetreg_parameters:{layers:'Без скрытых слоев',restriction:'Нет',regularization:0,resume:false,
      restarts:10,weight_step:0.005,epochs:0},
    neuralnetreg_autofit:{structure:false,regularization:false},
  };
  const record=fields[0].record_id;
  const actions=[];
  let stage='input_mapping',selected=[],editor=null,opening=false,pickerOpen=false,normType=5;
  const openEditor=()=>({root_tid:editorRoot,record_ids:[record],norm_type:normType});
  const element=(tid,verb='click',label)=>({tid,ref:tid,allowed_actions:[verb],label});
  const state=()=>({
    prepared_node_context:node,wizard:{stage,root_tid:'W'},
    node_linregression:{verified:true,node_context:node,inventory_complete:true,
      ...(stage==='normalization'?{kind:stage,selected,editor,fields:fields.map((field,index)=>({
        ...field,norm_type:index===0?normType:0,
      }))}:stage==='learn_partition'?{kind:'partition',values:{train:100,test:0,validation:0},
        sizes:[{unit:'percent'},{unit:'percent'}]}:{fields}),
    },
    node_neural_net_reg:{verified:true,controls:Object.fromEntries(
      Object.entries(valuesByStage[stage]??{}).map(([key,value])=>[key,{value}]),
    )},
    ui:{elements:[element('W;btnNext','wizard_step'),element(selectedField),element(edit),
      ...(editor?[element(picker),element(apply)]:[]),...(pickerOpen?[element(option,'click','Нет')]:[])]},
  });
  const channel={
    async observe({condition,ready}){
      let snapshot=state();
      if(ready(snapshot))return snapshot;
      if(opening){
        // The normalization page is already ready in the first snapshot.
        opening=false;
        editor=openEditor();
        snapshot=state();
        if(ready(snapshot))return snapshot;
      }
      throw Error('Observation expired: '+condition);
    },
    async perform({ready,resolve}){
      const observed=state();
      assert.equal(ready(observed),true);
      const action=resolve(observed);
      if(action.verb==='wizard_step'){
        stage=[action.expected_stage].flat().at(-1);
        return;
      }
      actions.push(action.ref);
      if(action.ref===selectedField)selected=[record];
      else if(action.ref===edit){
        if(foreign)editor=openEditor();
        else opening=true;
      }else if(action.ref===picker)pickerOpen=true;
      else if(action.ref===option){editor={...editor,norm_type:0};pickerOpen=false;}
      else if(action.ref===apply){normType=editor.norm_type;editor=null;}
      else assert.fail('Unexpected normalization action: '+action.ref);
    },
  };
  const args=request();
  return {run:()=>configureNeuralNetReg(channel,args.parameters,{request:args,inputMapping}),
    actions,selectionAndEdit:[selectedField,edit],normalizerEdits:[picker,option,apply]};
}

test('manual training waits for its delayed normalization editor',async()=>{
  const fixture=manualNormalizationFixture();
  const result=await fixture.run();
  assert.equal(result.validation.status,'accepted_by_loginom_next');
  assert.deepEqual(fixture.actions,[...fixture.selectionAndEdit,...fixture.normalizerEdits]);
});

test('manual training refuses another wizard normalization editor even with the same record ID',async()=>{
  const fixture=manualNormalizationFixture({foreign:true});
  await assert.rejects(fixture.run(),/normalizer editor/);
  assert.deepEqual(fixture.actions,fixture.selectionAndEdit);
});

test('prediction read uses the completed execution and keeps the observed name, label and row order',async()=>{
  const {readNeuralNetRegPredictions}=await import('../lib/neural-net-reg-output.mjs');
  const execution={execution_id:'execute-holdout'};
  const fields=[
    {name:'RowID',label:'RowID',type:'integer',data_kind:'Непрерывный',usage_type:0},
    {name:'X',label:'X',type:'real',data_kind:'Непрерывный',usage_type:3},
    {name:'Y',label:'Y',type:'real',data_kind:'Непрерывный',usage_type:4},
    {name:'IsTest',label:'IsTest',type:'boolean',data_kind:'Дискретный',usage_type:0}
  ];
  const schema=[
    {name:'Y_predicted',label:'Y|Прогноз',type:'real'},
    ...fields.map(({name,label,type})=>({name,label,type}))
  ];
  const sample=[[6.5,104,1.75,6.5,true],[-0.5,101,-1.75,-0.5,true]];
  const output={port:0,schema:schema.map((field,index)=>({...field,index})),sample,row_count:2,sample_complete:true};
  const channel={async readOutputPort(args) {
    assert.deepEqual(args,{port:0,execution,sampleRows:41,requireExactNumbers:true});
    return {output};
  }};
  const result=await readNeuralNetRegPredictions(channel,request().read,{
    execution,portExecution:execution,receipt_id:'readback'
  },fields);
  assert.equal(result.execution_id,execution.execution_id);
  assert.deepEqual(result.ports[0].sample,sample);
  assert.deepEqual(result.ports[0].schema.map(({name,label,type})=>({name,label,type})),schema);
});

test('existing-model apply accepts the discarded inspection draft and a separate Execute receipt',async()=>{
  const r=request(), node=ref('network');
  r.target={kind:'existing',type,ref:node};
  r.mode='apply';
  r.parameters={};
  r.inputs=[];
  r.read={ports:[],sample_rows:0,require_exact_numbers:true};
  const verified=extra=>({verified:true,cleanup_complete:true,effect_possible:false,...extra});
  const drivers={
    verifySource:async()=>verified(),
    prepareTarget:async()=>verified({node}),
    mapPorts:async()=>verified(),
    openWizard:async()=>verified(),
    configureCalculator:async()=>verified({
      configuration:{verified:true,mode:'apply',node_context:node,seed:1729,restarts:10,weight_step:0.005,epochs:0,
        fields:[{name:'X',usage_type:3},{name:'Y',usage_type:4}]},
      validation:{status:'accepted_by_loginom_next'},
    }),
    finish:async()=>verified({mode:'close',settings_applied:false,draft_discarded:true,execution_started:false}),
    finishGraph:async()=>verified({
      mode:'execute',settings_applied:false,execution_started:true,execution_id:'holdout-execution',
      input_source:{node:ref('import'),output:0,input:0},
    }),
    waitExecution:async()=>verified({status:'completed',execution_id:'holdout-execution'}),
    readOutput:async()=>verified({status:'complete',ports:[],evidence_ref:'readback',execution_id:'holdout-execution'}),
  };
  const handlers=createCandidateNodeSupport({}).nodeApplyHandlers;
  const result=await applyNode({request:r,operation:{id:r.operation_id},handlers,drivers,record:async event=>event,now:()=>1});
  assert.equal(result.status,'SUCCEEDED',result.error?.message);
  assert.deepEqual(result.configuration.readback.training,{status:'not_requested'});
  assert.equal(result.configuration.readback.input_source.node.node_id,'import');
  assert.equal(result.configuration.readback.package_persistence_verified,false);
});

async function applyWithSavedPartition(values,{transportError}={}){
  const node=ref('network');
  const args={...request(),target:{kind:'existing',type,ref:node},mode:'apply',parameters:{},inputs:[]};
  const operation={id:args.operation_id};
  const handlers=createCandidateNodeSupport({}).nodeApplyHandlers;
  const fields=['X','Y'].map((name,index)=>({
    name,label:name,index,type:'real',data_kind:'Непрерывный',usage_type:3+index,norm_type:0,
  }));
  const actions=[];
  const journal=[];
  let stage='input_mapping';
  const state=()=>({
    prepared_node_context:{...node,verified:true,surface:stage==='closed'?'graph':'wizard',locked:false},
    wizard:stage==='closed'?{status:'absent'}:{
      status:'observed',stage,root_ref:'wizard',root_tid:'W',owner_context:{status:'observed'},
    },
    node_linregression:{
      verified:true,
      ...(stage==='learn_partition'?{kind:'partition',values,sizes:[{unit:'percent'},{unit:'percent'}]}
        :{kind:stage,fields}),
    },
    node_neural_net_reg:{verified:true,controls:{seed:{value:1729}}},
    ui:{dialogs:[],masks:[],elements:[
      {tid:'W;btnNext',ref:'next',allowed_actions:['wizard_step']},
      {tid:'W;btnClose',ref:'close',allowed_actions:['click']},
    ]},
  });
  const channel={
    async observe({ready,readLinRegression}){
      if(stage==='learn_partition'&&readLinRegression&&transportError){
        operation.transportUncertain=true;
        throw transportError;
      }
      const observed=state();
      assert.equal(ready(observed),true);
      return observed;
    },
    async perform({ready,resolve}){
      const observed=state();
      assert.equal(ready(observed),true);
      const action=resolve(observed);
      actions.push(action);
      if(action.verb==='wizard_step'&&action.ref==='next') stage=action.expected_stage;
      else if(action.verb==='click'&&action.ref==='close') stage='closed';
      else assert.fail('Unexpected wizard gesture: '+JSON.stringify(action));
    },
  };
  const verified=extra=>({verified:true,cleanup_complete:true,effect_possible:false,...extra});
  const drivers={
    verifySource:async()=>verified(),
    prepareTarget:async()=>verified({node}),
    mapPorts:async()=>verified(),
    openWizard:async()=>verified({effect_possible:true}),
    configureCalculator:async parameters=>configureNeuralNetReg(channel,parameters,{request:args}),
    finish:()=>assert.fail('Refused Apply must not finish the wizard'),
    finishGraph:()=>assert.fail('Refused Apply must not execute or train'),
  };
  const runtime={tools:nodeApiTools,startNodeApply:request=>applyNode({
    request,operation,handlers,drivers,record:async event=>{journal.push(event);return event;},now:()=>1,
  })};
  const result=await dispatchNodeApi(runtime,'dock_node_apply',args);
  return {result,actions,journal};
}

test('public Apply discards the owned draft when the saved training partition is unsupported',async t=>{
  for(const [name,partition,reason] of [
    ['validation',{train:100,test:0,validation:10},/validation/i],
    ['holdout',{train:80,test:20,validation:0},/partition/i],
  ]) await t.test(name,async()=>{
    const {result,actions,journal}=await applyWithSavedPartition(partition);
    assert.equal(result.status,'FAILED',result.error?.message);
    assert.match(result.error.message,reason);
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.pending_phase,null);
    assert.equal(result.package_saved,false);
    assert.deepEqual(actions,[
      {verb:'wizard_step',ref:'next',expected_stage:'normalization'},
      {verb:'wizard_step',ref:'next',expected_stage:'learn_partition'},
      {verb:'click',ref:'close'},
    ]);
    const refusal=journal.find(event=>event.phase==='node_phase_refused')?.receipt;
    assert.equal(refusal?.verification,'neuralnetreg_apply_preserved');
    assert.equal(refusal.settings_unchanged,true);
    assert.equal(refusal.proof.closed.draft_discarded,true);
    assert.equal(refusal.proof.closed.settings_applied,false);
    assert.equal(refusal.proof.closed.execution_started,false);
    assert.equal(refusal.proof.closed.node_context.node_id,'network');
  });
});

test('public Apply retains an unknown partition transport outcome for recovery',async t=>{
  for(const message of ['Linear regression: validation is unsupported','NeuralnetReg: saved model must use no validation'])
    await t.test(message,async()=>{
      const {result,actions,journal}=await applyWithSavedPartition(
        {train:100,test:0,validation:0},{transportError:Error(message)},
      );
      assert.equal(result.status,'AMBIGUOUS');
      assert.equal(result.pending_phase,'configure');
      assert.equal(result.cleanup_complete,false);
      assert.equal(result.package_saved,false);
      assert.deepEqual(actions.map(action=>action.verb),['wizard_step','wizard_step']);
      assert.equal(journal.some(event=>event.phase==='node_phase_refused'),false);
    });
});
