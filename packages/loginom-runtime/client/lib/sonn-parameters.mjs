// Match the existing seed limit in the public Apply request.
export const SONN_MAX_EXPLICIT_SEED = 2147483647;

const trainParameters = new Set(['features', 'size_x', 'seed', 'normalization']);

export function validateSonnParameters(parameters, mode, request) {
  requireSonn(mode === 'kohonen' || mode === 'apply', 'use mode kohonen to train or apply to execute an existing model');
  requireSonn(request.mappings.length === 0, 'use native output columns, without mappings');
  if (request.finish === 'execute') {
    const {ports} = request.read;
    requireSonn(ports.length === 2 && ports.includes(0) && ports.includes(1), 'execute requires both ports 0 and 1');
  }
  requireSonn(parameters && typeof parameters === 'object' && !Array.isArray(parameters) &&
    Object.keys(parameters).every(key => trainParameters.has(key)),
  'unsupported parameter for 1D Kohonen training');

  if (mode === 'apply') {
    requireSonn(request.target.kind === 'existing', 'apply requires an existing trained node');
    requireSonn(Object.keys(parameters).length === 0, 'use parameters:{} to retain the saved model settings');
    requireSonn(request.inputs.length === 0, 'apply preserves the connections');
    requireSonn(request.target.label === undefined && request.target.position === undefined, 'apply preserves the node caption and position');
    requireSonn(request.finish === 'execute', 'apply requires finish execute');
    return;
  }

  const creating = request.target.kind === 'new';
  requireSonn(request.inputs.every(input => input.input === 0) && request.inputs.length <= 1 &&
    (!creating || request.inputs.length === 1), 'connect one table to input 0');

  const {features, size_x, seed, normalization} = parameters;
  requireSonn(Array.isArray(features) && features.length > 0 && features.length <= 128 &&
      features.every(field => field?.kind === 'input_field' && Object.keys(field).length === 2 &&
        Object.hasOwn(field, 'name') && typeof field.name === 'string' && field.name.length > 0 && field.name.length <= 128) &&
      new Set(features.map(field => field.name)).size === features.length,
  'features must list distinct input_field names');
  if (creating || size_x !== undefined)
    requireSonn(Number.isSafeInteger(size_x) && size_x >= 2 && size_x <= 100, 'size_x must be an integer from 2 to 100');
  if (creating || seed !== undefined)
    requireSonn(Number.isSafeInteger(seed) && seed > 0 && seed <= SONN_MAX_EXPLICIT_SEED,
      'seed must be an integer from 1 to '+SONN_MAX_EXPLICIT_SEED);
  requireSonn(normalization === undefined || normalization === 'none', 'normalization must be none');
}

function requireSonn(condition, message) {
  if (!condition) throw Error('SONN: ' + message);
}
