import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSonnParameters} from '../lib/sonn-parameters.mjs';

const request = {
  target: {kind: 'new'},
  inputs: [{input: 0}],
  mappings: [],
  finish: 'execute',
  read: {ports: [0, 1]},
};
const parameters = {
  features: [{kind: 'input_field', name: 'X'}, {kind: 'input_field', name: 'Y'}],
  size_x: 3,
  seed: 42,
  normalization: 'none',
};

test('SONN admits only the 1D Kohonen training slice before a node is changed', () => {
  for (const size_x of [2, 3, 100])
    assert.doesNotThrow(() => validateSonnParameters({...parameters, size_x}, 'kohonen', request));

  for (const [invalid, message] of [
    [{size_x: 1}, /size_x/],
    [{size_x: 101}, /size_x/],
    [{size_x: 2.5}, /size_x/],
    [{size_y: 3}, /unsupported parameter/],
    [{topology: '2D'}, /unsupported parameter/],
    [{seed: 0}, /seed/],
    [{seed: undefined}, /seed/],
    [{normalization: 'standardize'}, /normalization/],
    [{features: []}, /features/],
    [{features: [parameters.features[0], parameters.features[0]]}, /features/],
  ]) assert.throws(() => validateSonnParameters({...parameters, ...invalid}, 'kohonen', request), message);
  assert.throws(() => validateSonnParameters(parameters, 'neural_gas', request), /mode/);
  assert.throws(() => validateSonnParameters(parameters, 'kohonen', {...request, inputs: []}), /input/);
  assert.throws(() => validateSonnParameters(parameters, 'kohonen', {...request, read: {ports: [2]}}), /ports/);
});

test('SONN apply requires an existing node and cannot change its settings or connections', () => {
  const apply = {...request, target: {kind: 'existing'}, inputs: []};

  assert.doesNotThrow(() => validateSonnParameters({}, 'apply', apply));
  for (const [invalid, message] of [
    [{target: {kind: 'new'}}, /existing/],
    [{inputs: [{input: 0}]}, /connections/],
    [{mappings: [{port: 0}]}, /mappings/],
    [{finish: 'done'}, /execute/],
  ]) assert.throws(() => validateSonnParameters({}, 'apply', {...apply, ...invalid}), message);
  assert.throws(() => validateSonnParameters({seed: 43}, 'apply', apply), /parameters/);
});
