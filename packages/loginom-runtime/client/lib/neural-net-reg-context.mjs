import {readPreparedNodeContext, validatePreparedNodeContext} from './node-context.mjs';

const settings = {
  learn_partition:{seed:'RandSeedEdit;edtRandSeed'},
  neuralnetreg_parameters:{
    layers:'Количество скрытых слоев', restriction:'Ограничение на значение выходов',
    regularization:'Коэффициент регуляризации', resume:'Продолжить обучение',
    restarts:'Количество рестартов', weight_step:'pedWStep', epochs:'Максимальное количество эпох',
  },
  neuralnetreg_autofit:{structure:'Подобрать структуру', regularization:'Подобрать коэффициент регуляризации'},
};

const cards = {
  learn_partition:'LearnPartitionWizard',
  neuralnetreg_parameters:'NeuralNetParamsWizard',
  neuralnetreg_autofit:'NeuralNetAutofitWizard',
};

export function makeNeuralNetRegContextCode(binding, stage) {
  validatePreparedNodeContext(binding);
  return `async page=>(${readNeuralNetRegContext.toString()})(page,${JSON.stringify(binding)},${JSON.stringify(cards[stage])},${JSON.stringify(settings[stage])},${readPreparedNodeContext.toString()},${readNeuralNetRegControls.toString()})`;
}

async function readNeuralNetRegContext(page, binding, card, names, readNode, readControls) {
  const before = await readNode(page, binding);
  if (!before.verified || before.surface !== 'wizard' || before.input_port || before.output_port)
    return {verified:false, reason:'neuralnetreg_node_surface'};
  const result = await page.evaluate(readControls, {base:binding.workflow_ref.prefix + ';WizrdMCF;' + card, names});
  const after = await readNode(page, binding);
  return JSON.stringify(before) === JSON.stringify(after) ? {...result, node_context:after}
    : {verified:false, reason:'neuralnetreg_node_changed'};
}

// Only cached controls owned by the active native card are read. Combobox
// meanings come from their displayed labels, without assuming native enum IDs.
export function readNeuralNetRegControls({base, names}) {
  const get = tid => [...document.querySelectorAll('[data-tid=' + JSON.stringify(tid) + ']')];
  const component = element => {
    const item = globalThis.Ext?.getCmp?.(element.id);
    return item?.el?.dom === element ? item : null;
  };
  const tidy = label => String(label ?? '').trim().replace(/:$/, '').replaceAll('ё', 'е');
  const fail = reason => ({verified:false, reason});
  const roots = get(base);
  if (roots.length !== 1 || !roots[0].checkVisibility({checkVisibilityCSS:true})) return fail('neuralnetreg_card');
  const root = roots[0];
  const candidates = [...root.querySelectorAll('[data-tid$=";ValueControl"]')];
  if (candidates.length > 40) return fail('neuralnetreg_controls');
  const controls = {};
  for (const [key, name] of Object.entries(names)) {
    const matches = candidates.filter(element => {
      const tid = element.getAttribute('data-tid');
      if (!tid.startsWith(base + ';') || !element.checkVisibility({checkVisibilityCSS:true})) return false;
      const ownerTid = tid.slice(0, -';ValueControl'.length);
      if (ownerTid === base + ';' + name) return true;
      const owners = get(ownerTid);
      const owner = owners.length === 1 && root.contains(owners[0]) ? owners[0] : null;
      const control = component(element);
      const labels = owner ? [...owner.querySelectorAll('.x-form-item-label-text,.x-form-cb-label')] : [];
      return [control?.getFieldLabel?.(), ...labels.map(label => label.textContent)].some(label => tidy(label) === name);
    });
    if (matches.length !== 1) return fail('neuralnetreg_control_' + key);
    const element = matches[0], control = component(element), tid = element.getAttribute('data-tid');
    if (!control || typeof control.getValue !== 'function' || typeof control.isDisabled !== 'function' || control.isDisabled())
      return fail('neuralnetreg_value_' + key);
    const switches = get(tid.replace(/;ValueControl$/, ';SwitchButton'));
    if (switches.length > 1 || switches.some(item => component(item)?.pressed !== false))
      return fail('neuralnetreg_switch_' + key);
    const raw = control.getValue();
    const choice = ['layers','restriction'].includes(key);
    const checkbox = key === 'resume' || base.endsWith(';NeuralNetAutofitWizard');
    const value = choice ? tidy(control.getRawValue?.()) : checkbox ? raw
      : typeof raw === 'string' && /^\d+(?:[.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : raw;
    if (choice ? !value : checkbox ? typeof value !== 'boolean' : !Number.isFinite(value))
      return fail('neuralnetreg_unreadable_' + key);
    controls[key] = {tid, value};
  }
  return {verified:true, controls};
}
