import {requireNeuralNetReg} from './neural-net-reg-parameters.mjs';

export function neuralNetRegReadback({node, phases, operation_id}) {
  const phase = name => {
    const matches = phases.filter(entry => entry.phase === name);
    const [entry] = matches;
    requireNeuralNetReg(matches.length === 1 && entry.status === 'verified'
      && entry.receipt_id === operation_id + ':' + name && entry.value?.verified === true
      && entry.value.cleanup_complete === true, 'verified ' + name + ' receipt required');
    return entry;
  };
  const input = phase('input_mapping'), configured = phase('configure'), saved = phase('node_finish');
  const mapped = phase('output_mapping'), finished = phase('finish');
  const config = configured.value.configuration;
  const applying = config?.mode === 'apply';
  const training = finished.value.training ?? {status:'not_requested'};
  requireNeuralNetReg(config?.verified === true
    && ['document_id','workflow_id','node_id'].every(key => config.node_context[key] === node[key])
    && configured.value.validation?.status === 'accepted_by_loginom_next', 'unconfirmed wizard readback');
  requireNeuralNetReg(applying
    ? saved.value.draft_discarded === true && saved.value.settings_applied === false && finished.value.settings_applied === false
    : saved.value.settings_applied === true && finished.value.settings_applied === true, 'wizard finish differs from the requested mode');
  if (finished.value.mode === 'execute') {
    requireNeuralNetReg(finished.value.input_source?.input === 0 && (applying ? training.status === 'not_requested'
      : training.status === 'trained' && training.execution_id !== finished.value.execution_id), 'unconfirmed training or apply provenance');
  }
  return {
    kind:'neural_net_reg',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node:structuredClone(node),
    receipt_ids:[input,configured,saved,mapped,finished].map(entry => entry.receipt_id),
    mode:config.mode,input_field:config.fields.find(field => field.usage_type === 3).name,
    target_field:config.fields.find(field => field.usage_type === 4).name,seed:config.seed,
    hidden_layers:0,normalization:'none',regularization:0,validation:'none',restriction:'none',
    autofit:false,continue_training:false,train_percent:100,test_percent:0,
    restarts:config.restarts,weight_step:config.weight_step,epochs:config.epochs,
    training:structuredClone(training),
    ...(finished.value.input_source ? {input_source:structuredClone(finished.value.input_source)} : {}),
    package_persistence_verified:false,
  };
}
