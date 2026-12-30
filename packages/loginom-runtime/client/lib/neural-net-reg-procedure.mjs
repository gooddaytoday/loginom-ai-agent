import {configureLinRegressionRoles, configureLinRegressionPartition} from './linregression-procedure.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {NeuralNetRegRefusal,requireNeuralNetReg} from './neural-net-reg-parameters.mjs';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function control(state, tid, verb) {
  const elements = state.ui.elements.filter(element =>
    (element.tid === tid || ['fill','press'].includes(verb) && element.identity?.anchor_tid === tid)
    && element.allowed_actions.includes(verb));
  requireNeuralNetReg(elements.length === 1, 'one owned ' + verb + ' control is required');
  return elements[0].ref;
}

async function next(channel, stage, expected_stage) {
  await channel.perform({
    condition:'verify neural regression wizard transition',
    ready:state => state.wizard?.stage === stage,
    identity:state => state.prepared_node_context,
    resolve:state => ({
      verb:'wizard_step', ref:control(state, state.wizard.root_tid + ';btnNext', 'wizard_step'), expected_stage,
    }),
  });
}

async function setControl(channel, stage, key, initial, wanted) {
  const ready = state => state.wizard?.stage === stage && state.node_neural_net_reg?.verified === true;
  const observe = condition => channel.observe({condition, readNeuralNetReg:true, ready});
  let state = initial;
  const action = async (value, suffix = '') => {
    await channel.perform({
      condition:'set neural regression ' + key, initialObservation:state, ready,
      identity:current => ({node:current.prepared_node_context, control:current.node_neural_net_reg.controls[key]}),
      resolve:current => {
        const tid = current.node_neural_net_reg.controls[key].tid + suffix;
        return {...value, ref:control(current, tid, value.verb)};
      },
    });
    state = await observe('read back neural regression ' + key);
  };
  if (state.node_neural_net_reg.controls[key].value !== wanted) {
    if (typeof wanted === 'boolean') {
      await action({verb:'set_checked', checked:wanted}, ';DisplayEl');
    } else if (typeof wanted === 'number') {
      await action({verb:'fill', text:String(wanted)});
      await action({verb:'press', key:'Tab'});
    } else {
      await action({verb:'click'}, ';trg_picker');
      const suffix = wanted.replace(/\s/g, '_');
      const owner = state.node_neural_net_reg.controls[key].tid;
      const option = element => element.tid?.startsWith(owner + ';boundlist;')
        && element.tid.split(';').at(-1).replaceAll('ё', 'е') === suffix
        && element.label.replaceAll('ё', 'е') === wanted && element.allowed_actions.includes('click');
      state = await channel.observe({
        condition:'exact neural regression option', readNeuralNetReg:true,
        ready:current => ready(current) && current.ui.elements.filter(option).length === 1,
      });
      await channel.perform({
        condition:'select neural regression ' + key, initialObservation:state, ready,
        identity:current => ({node:current.prepared_node_context, control:current.node_neural_net_reg.controls[key]}),
        resolve:current => {
          const options = current.ui.elements.filter(option);
          requireNeuralNetReg(options.length === 1, 'one owned neural regression option is required');
          return {verb:'click', ref:options[0].ref};
        },
      });
      state = await observe('read back neural regression option');
    }
  }
  requireNeuralNetReg(state.node_neural_net_reg.controls[key].value === wanted, key + ' differs from the requested value');
  return state;
}

async function normalize(channel, used, applying) {
  const ready = state => state.wizard?.stage === 'normalization' && state.node_linregression?.kind === 'normalization'
    && state.node_linregression.verified === true;
  const observe = condition => channel.observe({condition, readLinRegression:true, ready});
  let state = await observe('complete neural regression normalization');
  const before = state.node_linregression.fields;
  requireNeuralNetReg(before.length === used.length && before.every(field =>
    used.some(role => ['name','label','type','index'].every(key => role[key] === field[key]))),
  'the normalization inventory must match the predictor and target');
  const click = (tid, predicate = ready) => channel.perform({
    condition:'edit owned neural regression normalizer', initialObservation:state, ready:predicate,
    identity:s => ({node:s.prepared_node_context, normalization:s.node_linregression}),
    resolve:s => ({verb:'click', ref:control(s, tid, 'click')}),
  });
  for (const original of before) {
    const field = state.node_linregression.fields.find(entry => entry.record_id === original.record_id);
    requireNeuralNetReg(field, 'normalizer identity changed');
    if (field.norm_type === 0) continue;
    requireNeuralNetReg(!applying, 'saved model must use no normalization');
    const wizardTid = state.wizard.root_tid;
    const base = wizardTid + ';NormTuneWizard;';
    await click(base + 'colDisplayName_' + field.name.replace(/\s/g, '_').replace(/,/g, ''));
    state = await observe('neural regression normalizer row selected');
    requireNeuralNetReg(same(state.node_linregression.selected, [field.record_id]), 'normalizer row selection changed');
    await click(base + 'btnEdit');
    const editorTid = wizardTid + ';ColumnsEditForm';
    const editor = s => ready(s) && s.wizard.root_tid === wizardTid
      && s.node_linregression.editor?.root_tid === editorTid
      && same(s.node_linregression.editor.record_ids, [field.record_id]);
    state = await channel.observe({condition:'bound neural regression normalizer editor', readLinRegression:true, ready:editor});
    await click(editorTid + ';cbxNormType;trg_picker', editor);
    const option = editorTid + ';cbxNormType;boundlist;Нет';
    state = await channel.observe({
      condition:'owned no-normalization option', readLinRegression:true,
      ready:s => editor(s) && s.ui.elements.some(e => e.tid === option && e.label === 'Нет'),
    });
    await click(option, editor);
    state = await observe('observed neural regression normalizer choice');
    requireNeuralNetReg(state.node_linregression.editor?.norm_type === 0, 'no-normalization editor setting unconfirmed');
    await click(editorTid + ';btnApply', editor);
    state = await observe('observed neural regression normalizer commit');
    requireNeuralNetReg(!state.node_linregression.editor, 'normalization editor remains open');
  }
  const after = state.node_linregression.fields;
  const withoutNorm = fields => fields.map(({norm_type, ...field}) => field);
  requireNeuralNetReg(after.every(field => field.norm_type === 0) && same(withoutNorm(after), withoutNorm(before)),
    'normalization readback differs or other field settings changed');
}

export async function configureNeuralNetReg(channel, parameters, {request, inputMapping}) {
  const applying = request.mode === 'apply';
  const roleOptions = {
    condition:'complete neural regression input roles', readLinRegression:true,
    ready:state => state.wizard?.stage === 'input_mapping' && state.node_linregression?.verified === true,
  };
  const roles = (await channel.observe(roleOptions)).node_linregression;
  if (request.finish === 'close') {
    return {verified:true,cleanup_complete:true,effect_possible:false,configuration:roles,draft_edits_skipped:true};
  }
  try {
    const fields = applying ? roles.fields
      : (await configureLinRegressionRoles(channel, {
        input_fields:[parameters.input_field], target_field:parameters.target_field,
      }, inputMapping)).configuration.fields;
    const used = fields.filter(field => field.usage_type !== 0);
    requireNeuralNetReg(used.length === 2 && used.some(field => field.usage_type === 3) && used.some(field => field.usage_type === 4)
      && used.every(field => ['integer','real'].includes(field.type) && field.data_kind === 'Непрерывный'),
    'one continuous numeric predictor and one continuous numeric target are required');

    const observe = stage => channel.observe({
      condition:'complete neural regression ' + stage, readNeuralNetReg:true,
      ready:state => state.wizard?.stage === stage && state.node_neural_net_reg?.verified === true,
    });
    const check = async (stage, wanted, initial) => {
      let state = initial ?? await observe(stage);
      for (const [key, value] of Object.entries(wanted)) {
        if (!applying) state = await setControl(channel, stage, key, state, value);
        requireNeuralNetReg(state.node_neural_net_reg.controls[key].value === value, 'unsupported saved ' + key);
      }
      requireNeuralNetReg(Object.entries(wanted).every(([key, value]) => state.node_neural_net_reg.controls[key].value === value),
        'configuration changed while setting another control');
      return Object.fromEntries(Object.entries(state.node_neural_net_reg.controls).map(([key, control]) => [key, control.value]));
    };

    await next(channel, 'input_mapping', 'normalization');
    await normalize(channel, used, applying);
    await next(channel, 'normalization', 'learn_partition');
    let savedPartition;
    if (applying) {
      savedPartition = await channel.observe({
        condition:'complete saved neural regression partition', readLinRegression:true, readNeuralNetReg:true,
        ready:state => state.wizard?.stage === 'learn_partition' && state.node_linregression?.verified === true
          && state.node_linregression.kind === 'partition' && state.node_neural_net_reg?.verified === true,
      });
      const {sizes,values} = savedPartition.node_linregression;
      requireNeuralNetReg(values.validation === 0, 'saved model must use no validation');
      requireNeuralNetReg(sizes.every(size => size.unit === 'percent') && values.train === 100 && values.test === 0,
        'saved model must use a 100/0 training partition');
    } else {
      await configureLinRegressionPartition(channel, undefined);
    }
    const partition = await check('learn_partition', applying ? {} : {seed:parameters.seed}, savedPartition);
    requireNeuralNetReg(Number.isInteger(partition.seed) && partition.seed > 0, 'positive seed required');
    await next(channel, 'learn_partition', 'neuralnetreg_parameters');
    const network = await check('neuralnetreg_parameters',{
      layers:'Без скрытых слоев', restriction:'Нет', regularization:0, resume:false,
    });
    await next(channel, 'neuralnetreg_parameters', 'neuralnetreg_autofit');
    await check('neuralnetreg_autofit', {structure:false, regularization:false});
    await next(channel, 'neuralnetreg_autofit', ['output_mapping','done']);
    const destination = await channel.observe({
      condition:'accepted neural regression settings',
      ready:state => ['output_mapping','done'].includes(state.wizard?.stage),
    });
    if (destination.wizard.stage === 'output_mapping') await next(channel, 'output_mapping', 'done');
    const done = await channel.observe({condition:'accepted neural regression configuration', ready:s => s.wizard?.stage === 'done'});
    return {
      verified:true,cleanup_complete:true,effect_possible:!applying,
      configuration:{verified:true,fields,mode:request.mode,seed:partition.seed,
        restarts:network.restarts,weight_step:network.weight_step,epochs:network.epochs,node_context:done.prepared_node_context},
      validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context},
    };
  } catch (error) {
    // Only read-only inspection refusals can be resolved by cancelling here.
    if (!applying || !(error instanceof NeuralNetRegRefusal)) throw error;
    const closed = await closePreparedWizard(channel);
    error.nodePhaseRefusal = {
      phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,
      settings_unchanged:true,verification:'neuralnetreg_apply_preserved',proof:{closed},
    };
    throw error;
  }
}
