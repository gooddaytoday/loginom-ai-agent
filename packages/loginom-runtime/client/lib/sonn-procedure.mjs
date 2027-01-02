import {configureClusteringRoles} from './clustering-procedure.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {verifyApplyActivationMode} from './node-activation-mode.mjs';

export async function beforeSonnExecute({operation}, context, _configuration, channel) {
  const request = operation.nodeApply.request;
  if (request.mode === 'apply') {
    return {activation_mode: await verifyApplyActivationMode(channel, context.node)};
  }
  if (request.mode !== 'kohonen') throw Error('SONN: explicit Kohonen training mode required');
  const observeSource = () => observeSonnInput(operation, context);

  const source = await observeSource();
  const owned = state => {
    const node = state.prepared_node_context;
    return node?.verified === true && node.surface === 'graph' && node.locked === false &&
      state.wizard?.status === 'absent' && state.node_outputs?.verified === true &&
      ['document_id', 'workflow_id', 'node_id'].every(key => node[key] === context.node[key]);
  };
  const controls = state => state.ui.elements.filter(element =>
    element.graph_execution?.node_id === context.node.node_id &&
    (element.graph_execution.mode === 'deactivate'
      ? element.allowed_actions.includes('deactivate_graph_node')
      : element.graph_execution.mode === 'execute' && element.allowed_actions.includes('execute_graph_node')));
  const ready = state => owned(state) && state.node_outputs.node_selected === true && controls(state).length === 1;
  const graph = await channel.observe({condition: 'owned SONN graph before training', readOutputs: true, ready: owned});
  if (!graph.node_outputs.node_selected) await selectPreparedGraphNode(channel, graph, 'select SONN before training');
  const selected = await channel.observe({condition: 'native SONN activation state', readOutputs: true, ready});

  // Studio can retain the previous Centers preview if an active SONN is trained.
  const active = state => ready(state) && controls(state)[0].graph_execution.mode === 'deactivate';
  if (active(selected)) {
    await channel.perform({
      condition: 'deactivate SONN before training',
      initialObservation: selected,
      ready: active,
      identity: state => ({node: context.node, deactivation: controls(state)[0].graph_execution}),
      resolve: state => ({verb: 'deactivate_graph_node', ref: controls(state)[0].ref}),
    });
    await channel.observe({
      condition: 'owned SONN inactive before training',
      readOutputs: true,
      ready: state => ready(state) && controls(state)[0].graph_execution.mode === 'execute',
    });
  }

  const checkSource = async () => {
    if (JSON.stringify(await observeSource()) !== JSON.stringify(source))
      throw Error('SONN: training source connection changed');
  };
  await checkSource();
  const training = await trainConfiguredNode(channel, context.node);
  await checkSource();
  return {training: {...training, source: [source]}};
}

export async function observeSonnInput(operation, context) {
  const graph = await operation.nodeTargetAdapter.observe({
    document_id: context.document_id,
    workflow_ref: context.workflow_ref,
  }, context.deadline, context.signal);
  const links = graph.links.filter(link => link.target === context.node.node_id);
  const link = links[0];
  const sources = link ? graph.nodes.filter(entry => entry.ref.node_id === link.source) : [];
  if (!graph.complete || links.length !== 1 || link.input !== 0 || sources.length !== 1)
    throw Error('SONN: one verified source at input 0 is required for training');
  return {node: sources[0].ref, output: link.output, input: link.input};
}

const need = (condition, message) => {
  if (!condition) throw Error('SONN: '+message);
};
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function refuseSavedSonn(channel, state, message, applying = true) {
  const closed = await closePreparedWizard(channel,{initialObservation:state});
  const error = Error('SONN: '+message+(applying?'':'. Wizard draft discarded after verified return to the same node'));
  if (applying) error.nodePhaseRefusal = {
    phase:'configure', status:'FAILED', effect_possible:true, cleanup_complete:true, settings_unchanged:true,
    verification:'sonn_apply_preserved', proof:{closed},
  };
  throw error;
}

const sonnRadioOwnerKey = element =>
  element.check_state?.owner_ref ?? element.tid?.replace(/;(?:Display|Input)El$/, '') ?? element.ref ?? element.label;

function selectedSonnOptions(controls) {
  const radios = new Map();
  const values = [];
  for (const element of controls) {
    if (element.check_state?.checked === true) {
      const key = sonnRadioOwnerKey(element);
      if (!radios.has(key) || !radios.get(key) && element.label) radios.set(key, element.label);
    } else if (element.role === 'combobox') {
      values.push(element.signature?.value);
    }
  }
  return [...radios.values(), ...values];
}

function observedSonnControls(controls) {
  return JSON.stringify(controls.slice(0, 30).map(e => ({
    tid: e.tid ?? null,
    anchor_tid: e.identity?.anchor_tid ?? null,
    tag: e.signature?.tag ?? null,
    role: e.role ?? null,
    type: e.signature?.type ?? null,
    label: e.label ?? null,
    value: e.signature?.value ?? null,
    checked: e.check_state?.checked ?? null,
    check_source: e.check_state?.source ?? null,
    owner_ref: e.check_state?.owner_ref ?? null,
    enabled: e.enabled ?? null,
    actions: e.allowed_actions ?? [],
  })));
}

function sonnPageControls(state) {
  need(state.wizard?.stage === 'sonn' && state.prepared_node_context?.verified === true &&
    state.prepared_node_context.surface === 'wizard', 'owned SONNWizard required');
  const prefix = state.wizard.root_tid+';SONNWizard;';
  return state.ui.elements.filter(element =>
    (element.tid ?? element.identity?.anchor_tid)?.startsWith(prefix));
}

function sonnNetworkSelection(state) {
  const choices = selectedSonnOptions(sonnPageControls(state));
  const networks = choices.filter(value=>value==='Сеть Кохонена'||value==='Нейронный газ');
  const topologies = choices.filter(value=>value==='1D'||value==='3D'||/^2D(?:$|[ (])/.test(value));
  return {networks,topologies};
}

function settingsControls(state) {
  const controls = sonnPageControls(state);
  const {networks, topologies} = sonnNetworkSelection(state);
  const diag = () => ' observed=' + observedSonnControls(controls);
  need(networks.length === 1 && networks[0] === 'Сеть Кохонена' &&
    topologies.length === 1 && topologies[0] === '1D',
  'only a verified 1D Kohonen network is supported;' + diag());
  const field = (label, minimum, maximum, tidSuffix = null) => {
    const matches = controls.filter(element =>
      (element.label === label || tidSuffix && (element.tid ?? element.identity?.anchor_tid)?.endsWith(tidSuffix))
      && element.signature?.tag === 'input'
      && element.allowed_actions?.includes('fill') && element.allowed_actions.includes('press'));
    need(matches.length === 1, 'unique owned '+label+' input is unverified;' + diag());
    const control = matches[0], text = control.signature.value;
    const value = typeof text === 'string' && /^\d+$/.test(text) ? Number(text) : NaN;
    need(Number.isSafeInteger(value) && value >= minimum && value <= maximum, 'invalid observed '+label+';' + diag());
    return {control, value};
  };
  return {size_x:field('X',2,100), seed:field('Random seed',1,Number.MAX_SAFE_INTEGER,';RandSeedEdit;edtRandSeed;ValueControl')};
}

export async function configureSonnSettings(channel, parameters, applying=false) {
  const ready = state => state.wizard?.stage === 'sonn' && state.prepared_node_context?.verified === true;
  const observe = condition => channel.observe({condition, ready});
  let state = await observe('owned SONN network settings');
  if (applying) {
    const {networks,topologies} = sonnNetworkSelection(state);
    if (networks.length===1 && (networks[0]==='Нейронный газ' || topologies.length===1 && topologies[0]!=='1D'))
      await refuseSavedSonn(channel,state,'saved model must be a 1D Kohonen network');
    need(networks.length===1&&topologies.length===1,'saved network and topology selections are unverified; observed='+observedSonnControls(sonnPageControls(state)));
  }
  const previous = settingsControls(state);
  const desired = {size_x:parameters.size_x ?? previous.size_x.value, seed:parameters.seed ?? previous.seed.value};
  for (const [field, value] of Object.entries(desired)) {
    if (settingsControls(state)[field].value === value) continue;
    const initial = settingsControls(state)[field].control.identity ?? settingsControls(state)[field].control.tid;
    const edit = async action => channel.perform({
      condition:'SONN '+field+' '+action.verb, initialObservation:state, ready,
      identity:current=>({node:current.prepared_node_context, field:settingsControls(current)[field].control.identity
        ?? settingsControls(current)[field].control.tid}),
      resolve:current=>{
        const {control} = settingsControls(current)[field];
        need(same(control.identity ?? control.tid, initial), 'native settings control changed');
        return {...action, ref:control.ref};
      },
    });
    await edit({verb:'fill', text:String(value)});
    state = await observe('SONN setting before commit');
    await edit({verb:'press', key:'Tab'});
    state = await observe('SONN setting readback');
  }
  const after = settingsControls(state);
  need(Object.entries(desired).every(([key,value])=>after[key].value===value &&
    same(after[key].control.identity ?? after[key].control.tid, previous[key].control.identity ?? previous[key].control.tid)),
  'settings or control ownership differ after readback');
  return desired;
}

const wizard = stage => state => state.wizard?.stage === stage
  && state.prepared_node_context?.verified === true && state.prepared_node_context.surface === 'wizard';
const actionControl = (state, tid, verb) => {
  const elements = state.ui.elements.filter(element=>element.tid === tid && element.allowed_actions.includes(verb));
  need(elements.length === 1, 'unique '+verb+' control unavailable on '+state.wizard.stage);
  return elements[0].ref;
};
async function stepSonnWizard(channel, stage, expected_stage, button = 'btnNext') {
  await channel.perform({
    condition:'SONN '+stage+' to '+expected_stage, ready:wizard(stage),
    identity:state=>state.prepared_node_context,
    resolve:state=>({verb:'wizard_step', ref:actionControl(state,state.wizard.root_tid+';'+button,'wizard_step'), expected_stage}),
  });
}

async function normalizeSonn(channel, fields, change, applying) {
  const ready = state => wizard('normalization')(state) && state.node_clustering?.verified === true
    && state.node_clustering.kind === 'normalization';
  const observe = condition => channel.observe({condition, readClustering:true, ready});
  let state = await observe('SONN normalizer inventory');
  const baseline = state.node_clustering.fields;
  const aligned = same(baseline.map(field=>field.name),fields.map(field=>field.name));
  const alignmentError = 'normalizers differ from selected features';
  if (applying && !aligned) await refuseSavedSonn(channel,state,alignmentError);
  need(aligned,alignmentError);
  if (applying && baseline.some(field=>field.norm_type !== 0))
    await refuseSavedSonn(channel,state,'saved model must use no normalization');
  if (change) for (const field of baseline.filter(entry=>entry.norm_type !== 0)) {
    const click = async (condition, tid, guard=ready) => channel.perform({
      condition, initialObservation:state, ready:guard, identity:current=>({node:current.prepared_node_context,field}),
      resolve:current=>({verb:'click', ref:actionControl(current,tid,'click')}),
    });
    const base = state.wizard.root_tid+';NormTuneWizard;';
    await click('select SONN normalizer',base+'colDisplayName_'+field.name.replace(/\s/g,'_').replace(/,/g,''));
    state = await observe('confirm selected SONN normalizer');
    const chosen = current => ready(current) && same(current.node_clustering.selected,[field.record_id]);
    need(chosen(state),'normalizer selection changed');
    await click('open owned SONN normalizer',base+'btnEdit',chosen);
    state = await observe('owned SONN normalizer editor');
    const editor = current => chosen(current) && same(current.node_clustering.editor?.record_ids,[field.record_id]);
    need(editor(state),'normalizer editor has a different owner');
    const root = state.node_clustering.editor.root_tid;
    await click('open SONN normalizer options',root+';cbxNormType;trg_picker',editor);
    state = await channel.observe({condition:'observed None option', readClustering:true,
      ready:current=>editor(current)&&current.ui.elements.some(e=>e.label==='Нет'&&e.allowed_actions.includes('click')&&e.tid?.startsWith(root+';cbxNormType;boundlist;'))});
    const options = state.ui.elements.filter(e=>e.label==='Нет'&&e.tid?.startsWith(root+';cbxNormType;boundlist;'));
    need(options.length===1,'None option is ambiguous');
    await click('choose None for SONN',options[0].tid,editor);
    state = await observe('None read back in owned editor');
    const none = current=>editor(current)&&current.node_clustering.editor.norm_type===0;
    need(none(state),'None selection is unconfirmed');
    await click('commit SONN normalizer',root+';btnApply',none);
    state = await observe('SONN normalizer committed');
    need(!state.node_clustering.editor,'SONN normalizer editor still open');
  }
  const after = state.node_clustering.fields;
  need(after.every(field=>field.norm_type===0) &&
    same(after.map(({norm_type,...field})=>field),baseline.map(({norm_type,...field})=>field)),
  'expected None for each feature and unchanged remaining normalization settings');
}

export async function configureSonn(channel, parameters, {request,inputMapping}) {
  const applying = request.mode === 'apply';
  const ready = state => wizard('input_mapping')(state) && state.node_clustering?.verified === true;
  const roles = () => channel.observe({condition:'owned SONN input roles', readClustering:true, ready});
  if (request.finish === 'close') {
    await roles();
    return {verified:true, cleanup_complete:true, effect_possible:false, draft_edits_skipped:true};
  }
  if (!applying && request.target.kind === 'existing') {
    // Inspect the saved topology before opening either draft editor.
    await stepSonnWizard(channel,'input_mapping','normalization');
    await stepSonnWizard(channel,'normalization','sonn');
    const state = await channel.observe({condition:'saved SONN network before retraining edits', ready:wizard('sonn')});
    const {networks,topologies} = sonnNetworkSelection(state);
    if (!same(networks,['Сеть Кохонена']) || !same(topologies,['1D']))
      await refuseSavedSonn(channel,state,'retraining requires a verified 1D Kohonen network',false);
    await stepSonnWizard(channel,'sonn','normalization','btnPrev');
    await stepSonnWizard(channel,'normalization','input_mapping','btnPrev');
  }
  const saved = applying ? await roles() : null;
  const result = saved ? {configuration:saved.node_clustering} : await configureClusteringRoles(channel,parameters,inputMapping);
  const fields = result.configuration.fields.filter(field=>field.usage_type===3);
  const validFeatures = fields.length>0&&fields.every(field=>['integer','real'].includes(field.type)&&field.data_kind==='Непрерывный');
  const roleError = 'selected features must be continuous numeric input fields';
  if (saved && !validFeatures) await refuseSavedSonn(channel,saved,roleError);
  need(validFeatures,roleError);
  await stepSonnWizard(channel,'input_mapping','normalization');
  await normalizeSonn(channel,fields,!applying&&(request.target.kind==='new'||parameters.normalization==='none'),applying);
  await stepSonnWizard(channel,'normalization','sonn');
  const settings = await configureSonnSettings(channel,parameters,applying);
  await stepSonnWizard(channel,'sonn','done');
  const done = await channel.observe({condition:'SONN settings accepted by Next', ready:wizard('done')});
  return {
    ...result,
    verified:true, cleanup_complete:true, effect_possible:!applying, settings_applied:false,
    configuration:{...result.configuration,...settings,mode:request.mode,normalization:'none',node_context:done.prepared_node_context},
    validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context},
  };
}

export async function inspectSonnInput(channel) {
  await channel.openInputPort(0);
  const state = await channel.observe({condition:'owned SONN input mapping',
    readMappings:true, ready:current=>wizard('input_mapping')(current)&&current.node_mapping?.verified===true
      &&current.prepared_node_context.input_port?.port===0});
  const close = await closePreparedWizard(channel);
  return {verified:true, cleanup_complete:true, effect_possible:close.effect_possible,
    native_mapping:state.node_mapping};
}
