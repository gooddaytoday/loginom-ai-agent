import test from 'node:test';
import assert from 'node:assert/strict';
import {configureSonn, configureSonnSettings} from '../lib/sonn-procedure.mjs';
import {validateUiAction} from '../lib/workspace-ui.mjs';

test('SONN changes only the requested X size on the owned 1D Kohonen page', async () => {
  const root_tid = 'MF;TF-1;WizrdMCF';
  const base = root_tid+';SONNWizard;';
  let size = '3';
  const actions = [];
  const observed = () => ({
    wizard:{stage:'sonn', root_tid},
    prepared_node_context:{verified:true, surface:'wizard', document_id:'doc', workflow_id:'wf', node_id:'sonn'},
    ui:{elements:[
      {label:'Сеть Кохонена', ref:'ui-network', tid:base+'network', check_state:{checked:true}},
      {role:'combobox', ref:'ui-topology', tid:base+'topology', signature:{value:'1D'}},
      {label:'X', ref:'ui-x', tid:base+'size', signature:{tag:'input', value:size}, allowed_actions:['fill','press']},
      {label:'Random seed', ref:'ui-seed', tid:base+'seed', signature:{tag:'input', value:'42'}, allowed_actions:['fill','press']},
      {label:'X', ref:'ui-foreign', tid:root_tid+';OtherWizard;x', signature:{tag:'input', value:'50'}, allowed_actions:['fill','press']},
    ]},
  });
  const channel = {
    observe:async ({ready})=>{const state=observed(); assert.ok(ready(state)); return state;},
    perform:async ({resolve})=>{
      const action=resolve(observed());
      actions.push(action);
      if(action.verb==='fill')size=action.text;
    },
  };
  assert.deepEqual(await configureSonnSettings(channel,{size_x:4}), {size_x:4,seed:42});
  assert.deepEqual(actions, [{verb:'fill',ref:'ui-x',text:'4'},{verb:'press',ref:'ui-x',key:'Tab'}]);
});

function retrainingWizard(topology, {loseConfirmation = false} = {}) {
  const root = 'MF;TF-1;WizrdMCF';
  const norm = root+';NormTuneWizard;';
  const editor = root+';NormalizerEditor';
  const node = {document_id:'doc', workflow_id:'wf', node_id:'sonn'};
  const dialog = {ref:'ui-dialog', title:'Подтвердить',
    text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'};
  const field = {index:0, field_id:'1', record_id:'x-role', name:'X', label:'X', type:'real',
    data_kind:'Непрерывный', usage_type:3};
  const source = {record_id:'source-x', name:'X', field_id:'1'};
  const target_fields = [{...field, source}];
  const inputMapping = {verified:true, inventory_complete:true, source_identity_verified:true,
    mapping_wizard:'TuneDataSourceMappingWizard', node_context:{...node, verified:true, input_port:{port:0}},
    target_fields, source_fields:[source]};
  const request = {mode:'kohonen', target:{kind:'existing', ref:node}, inputs:[], finish:'execute'};
  const parameters = {features:[{kind:'input_field', name:'X'}], normalization:'none'};
  const actions = [];
  let stage = 'input_mapping', confirming = false, normType = 1, selected = false, draftType, picking = false;
  const click = (ref, tid, fields) => ({ref:'ui-'+ref, tid, allowed_actions:['click'], ...fields});
  const step = (button, direction) => ({ref:'ui-'+direction, tid:root+';'+button, allowed_actions:['wizard_step'],
    wizard_step:{direction, stage, root_ref:'ui-wizard'}});
  const snapshot = () => {
    const graph = stage === 'graph';
    const context = {...node, surface:graph?'graph':'wizard', verified:true, locked:false};
    return {
      wizard:graph?{status:'absent'}:{status:'observed', stage, root_tid:root, root_ref:'ui-wizard',
        sonn_page:true, owner_context:{status:'observed'}},
      prepared_node_context:context,
      node_clustering:stage==='input_mapping'?{verified:true, inventory_complete:true, fields:[field], node_context:context}:
        stage==='normalization'?{verified:true, kind:'normalization', fields:[{name:'X', record_id:'x-norm', norm_type:normType}],
          selected:selected?['x-norm']:[], ...(draftType!==undefined?{editor:{root_tid:editor, record_ids:['x-norm'], norm_type:draftType}}:{})}:undefined,
      ui:{dialogs:confirming?[dialog]:[], masks:[], elements:graph?[]:confirming?[
        click('yes','msgbox;tlb;yes',{label:'Да',signature:{dialog_ref:dialog.ref},allowed_actions:['click','confirm_wizard_close']}),
        click('no','msgbox;tlb;no',{label:'Нет',signature:{dialog_ref:dialog.ref}}),
      ]:[
        step('btnNext','next'), step('btnPrev','previous'), click('close',root+';btnClose'),
        ...(stage==='normalization'?[
          click('normalizer',norm+'colDisplayName_X'), click('edit',norm+'btnEdit'),
          click('picker',editor+';cbxNormType;trg_picker'), click('apply',editor+';btnApply'),
          ...(picking?[click('none',editor+';cbxNormType;boundlist;none',{label:'Нет'})]:[]),
        ]:[]),
        ...(stage==='sonn'?[
          {tid:root+';SONNWizard;network',label:'Сеть Кохонена',check_state:{checked:true}},
          {tid:root+';SONNWizard;topology',role:'combobox',signature:{value:topology}},
          {tid:root+';SONNWizard;x',label:'X',ref:'ui-x',signature:{tag:'input',value:'3'},allowed_actions:['fill','press']},
          {tid:root+';SONNWizard;seed',label:'Random seed',ref:'ui-seed',signature:{tag:'input',value:'42'},allowed_actions:['fill','press']},
        ]:[]),
      ]},
    };
  };
  const channel = {
    async observe({condition,ready}) {
      const state = snapshot();
      if (!ready(state)) throw Error('Observation unconfirmed: '+condition);
      return state;
    },
    async perform({ready,resolve}) {
      const state = snapshot();
      assert.ok(ready(state));
      const action = resolve(state);
      validateUiAction(action,state);
      actions.push(action);
      if (action.verb==='wizard_step') stage = action.expected_stage;
      else if (action.ref==='ui-normalizer') selected = true;
      else if (action.ref==='ui-edit') draftType = normType;
      else if (action.ref==='ui-picker') picking = true;
      else if (action.ref==='ui-none') draftType = 0;
      else if (action.ref==='ui-apply') {normType = draftType; draftType = undefined;}
      else if (action.ref==='ui-close') confirming = true;
      else if (action.ref==='ui-yes'&&!loseConfirmation) {confirming = false; stage = 'graph';}
    },
  };
  return {actions, snapshot, configure:()=>configureSonn(channel,parameters,{request,inputMapping})};
}

test('SONN 2D retraining discards the owned wizard before applying a normalizer', async () => {
  const wizard = retrainingWizard('2D прямоугольная');
  await assert.rejects(wizard.configure, /1D Kohonen.*Wizard draft discarded/);
  assert.deepEqual(wizard.actions.map(action=>action.ref), ['ui-next','ui-next','ui-close','ui-yes']);
  assert.equal(wizard.snapshot().prepared_node_context.surface, 'graph');
});

test('SONN 2D retraining reports an unconfirmed Close when the wizard stays open', async () => {
  const wizard = retrainingWizard('2D', {loseConfirmation:true});
  await assert.rejects(wizard.configure, /Observation unconfirmed: cancelled wizard returned/);
  assert.deepEqual(wizard.actions.map(action=>action.ref), ['ui-next','ui-next','ui-close','ui-yes']);
  assert.equal(wizard.snapshot().prepared_node_context.surface, 'wizard');
});

test('SONN 1D retraining returns from inspection and applies the requested normalization', async () => {
  const wizard = retrainingWizard('1D');
  const result = await wizard.configure();
  assert.deepEqual(wizard.actions.map(action=>action.ref), [
    'ui-next','ui-next','ui-previous','ui-previous',
    'ui-next','ui-normalizer','ui-edit','ui-picker','ui-none','ui-apply','ui-next','ui-next',
  ]);
  assert.equal(wizard.snapshot().wizard.stage, 'done');
  assert.equal(result.configuration.normalization, 'none');
  assert.equal(result.configuration.size_x, 3);
  assert.equal(result.configuration.seed, 42);
});

test('SONN accepts paired loginom_ext InputEl/DisplayEl with same owner_ref and readOnly combobox without fill', async () => {
  const root_tid = 'MF;TF-1;WizrdMCF';
  const base = root_tid + ';SONNWizard;';
  const observed = () => ({
    wizard: {stage: 'sonn', root_tid},
    prepared_node_context: {verified: true, surface: 'wizard', document_id: 'doc', workflow_id: 'wf', node_id: 'sonn'},
    ui: {elements: [
      {label: 'Сеть Кохонена', ref: 'ui-net-in', tid: base + 'rbKohonen;InputEl', check_state: {kind: 'radio', checked: true, source: 'loginom_ext', owner_ref: 'owner-kohonen'}},
      {label: 'Сеть Кохонена', ref: 'ui-net-disp', tid: base + 'rbKohonen;DisplayEl', check_state: {kind: 'radio', checked: true, source: 'loginom_ext', owner_ref: 'owner-kohonen'}},
      {role: 'combobox', ref: 'ui-topology', tid: base + 'cbxTopology', signature: {tag: 'input', value: '1D'}, allowed_actions: ['click', 'press']},
      {label: 'X', ref: 'ui-x', tid: base + 'pedX;ValueControl', signature: {tag: 'input', value: '3'}, allowed_actions: ['fill', 'press']},
      {label: '', ref: 'ui-seed', tid: base + 'RandSeedEdit;edtRandSeed;ValueControl', signature: {tag: 'input', value: '42'}, allowed_actions: ['fill', 'press']},
    ]},
  });
  const channel = {
    observe: async ({ready}) => {const state = observed(); assert.ok(ready(state)); return state;},
    perform: async () => {throw Error('no mutation expected');},
  };
  assert.deepEqual(await configureSonnSettings(channel, {size_x: 3, seed: 42}), {size_x: 3, seed: 42});
});

test('SONN rejects distinct checked radios and missing 1D topology with observed diagnostics', async () => {
  const root_tid = 'MF;TF-1;WizrdMCF';
  const base = root_tid + ';SONNWizard;';
  const makeChannel = elements => ({
    observe: async ({ready}) => {
      const state = {
        wizard: {stage: 'sonn', root_tid},
        prepared_node_context: {verified: true, surface: 'wizard', document_id: 'doc', workflow_id: 'wf', node_id: 'sonn'},
        ui: {elements},
      };
      assert.ok(ready(state));
      return state;
    },
    perform: async () => {throw Error('no mutation expected');},
  });

  await assert.rejects(
    () => configureSonnSettings(makeChannel([
      {label: 'Сеть Кохонена', ref: 'ui-net-1', tid: base + 'rbA;InputEl', check_state: {kind: 'radio', checked: true, source: 'loginom_ext', owner_ref: 'owner-1'}},
      {label: 'Сеть Кохонена', ref: 'ui-net-2', tid: base + 'rbB;InputEl', check_state: {kind: 'radio', checked: true, source: 'loginom_ext', owner_ref: 'owner-2'}},
      {role: 'combobox', ref: 'ui-topology', tid: base + 'cbxTopology', signature: {tag: 'input', value: '1D'}},
    ]), {}),
    error => /only a verified 1D Kohonen network is supported; observed=/.test(error.message)
      && error.message.includes('owner-1') && error.message.includes('owner-2'),
  );

  await assert.rejects(
    () => configureSonnSettings(makeChannel([
      {label: 'Сеть Кохонена', ref: 'ui-net', tid: base + 'rbKohonen;InputEl', check_state: {kind: 'radio', checked: true, source: 'loginom_ext', owner_ref: 'owner-1'}},
      {role: 'combobox', ref: 'ui-topology', tid: base + 'cbxTopology', signature: {tag: 'input', value: '2D'}},
    ]), {}),
    error => /observed=/.test(error.message)
      && error.message.includes('"value":"2D"') && error.message.includes('"role":"combobox"')
      && error.message.includes('"tid":"' + base + 'cbxTopology"') && error.message.includes('"checked":true'),
  );
});
