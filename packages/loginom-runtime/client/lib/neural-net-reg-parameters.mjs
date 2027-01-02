export const neuralNetRegType = 'datamining.neural_net_reg';

const fieldName = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/[\x00-\x1f]/.test(value);

export class NeuralNetRegRefusal extends Error {}

export function requireNeuralNetReg(condition, message) {
  if (!condition) throw new NeuralNetRegRefusal('NeuralnetReg: ' + message);
}

export function validateNeuralNetRegParameters(parameters, mode, request) {
  requireNeuralNetReg(['manual', 'apply'].includes(mode), 'use manual to train or apply to execute an existing model');
  requireNeuralNetReg(parameters && typeof parameters === 'object' && !Array.isArray(parameters), 'provide an object of settings');
  if (mode === 'manual') {
    requireNeuralNetReg(Object.keys(parameters).length === 3 && fieldName(parameters.input_field) && fieldName(parameters.target_field)
      && parameters.input_field.toLowerCase() !== parameters.target_field.toLowerCase(),
    'provide one numeric input_field, one distinct numeric target_field and seed. Other settings are fixed by the minimal network');
    requireNeuralNetReg(Number.isInteger(parameters.seed) && parameters.seed >= 1 && parameters.seed <= 2147483647,
      'choose a positive 32-bit seed');
    requireNeuralNetReg(request.inputs.length <= 1 && request.inputs.every(link => link.input === 0)
      && (request.target.kind === 'existing' || request.inputs.length === 1), 'connect one table to input 0');
  } else {
    requireNeuralNetReg(Object.keys(parameters).length === 0 && request.target.kind === 'existing'
      && request.inputs.length === 0 && request.finish === 'execute' && request.target.label === undefined && request.target.position === undefined,
    'apply requires an existing model, parameters:{}, unchanged node and connections, and finish:execute');
  }
  requireNeuralNetReg(request.mappings.length === 0, 'use the native automatic mappings');
  requireNeuralNetReg(request.read.ports.every(port => port === 0) && (request.read.variable_ports ?? []).every(port => port === 0),
    'request predictions in read.ports:[0] and the summary in read.variable_ports:[0] (native port 1)');
}
