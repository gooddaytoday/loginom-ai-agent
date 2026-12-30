import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightSonnSource} from '../lib/sonn-preflight.mjs';

const source = {document_id: 'document', workflow_id: 'workflow', node_id: 'source'};
const workflow_ref = {workflow_id: source.workflow_id};
const input = {source, input: 0, output: 0};
const selected = [{kind: 'input_field', name: 'X'}, {kind: 'input_field', name: 'Y'}];
const request = {
  document_id: source.document_id,
  workflow_ref,
  target: {kind: 'new'},
  inputs: [input],
  mode: 'kohonen',
  parameters: {features: selected, normalization: 'none'},
};
const node_context = {...source, verified: true, surface: 'graph'};
const progress_state = {verified: true, source: 'native_progress_record', state: 'completed'};
const processSnapshot = {
  verified: true, show_completed: true, inventory_complete: true, root_id: 'process',
  node_context,
  native_state: {locked: false, running: false, active: true},
  processes: [
    {process_id: '1', record_id: 'group', parent_id: null, children_loaded: true, progress_state, error: false},
    {process_id: '1.1', record_id: 'child', parent_id: '1', progress_state, error: false,
      owner: {verified: true, node_id: source.node_id, source: 'native_process_model_identity'}},
  ],
};

function fixture(rows, {pageOwner = () => node_context} = {}) {
  const readOffsets = [];
  const options = {operation: {parameters: request}};
  const result = async () => preflightSonnSource(options, {}, {}, {createProcedure: ({preparedNodeContext}) => {
    assert.deepEqual(preparedNodeContext, {document_id: source.document_id, workflow_ref, node: source});
    return {
      readExistingProcesses: async () => processSnapshot,
      async readOutputPort({execution, port, rowOffset, sampleRows, requireExactNumbers}) {
        assert.equal(execution.execution_id, 'document:process:1');
        assert.equal(execution.process_record_id, 'child');
        assert.equal(port, 0);
        assert.equal(requireExactNumbers, true);
        readOffsets.push(rowOffset);
        const sample = rows.slice(rowOffset, rowOffset + sampleRows).map(row => row.map(value => ({type: 'real', value})));
        return {
          verified: true,
          cleanup_complete: true,
          node_context: pageOwner(rowOffset),
          output: {
            port,
            port_guid: 'source-port',
            execution_id: execution.execution_id,
            fresh: true,
            freshness_basis: 'completed_execution_port_source',
            schema: ['X', 'Y'].map((name, index) => ({name, index, type: 'real'})),
            row_count: rows.length,
            row_offset: rowOffset,
            next_row_offset: rowOffset + sample.length,
            sample_rows: sample.length,
            sample_complete: rowOffset === 0 && sample.length === rows.length,
            sample,
            precision: {numbers_verified: true},
          },
        };
      },
    };
  }});
  return {result, readOffsets};
}

test('SONN rejects a constant feature in the target preflight even when another feature varies', async () => {
  const training = fixture([[5, 0], [5, 1], [5, 2]]);
  await assert.rejects(training.result, error => {
    assert.equal(error.code, 'SONN_CONSTANT_FEATURE');
    assert.match(error.message, /SONN.*constant feature.*X/);
    assert.deepEqual(error.nodePhaseRefusal, {
      phase: 'target', status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true,
    });
    return true;
  });
  assert.deepEqual(training.readOffsets, [0]);
});

test('SONN checks beyond the first source page and refuses a later page from another node', async () => {
  const rows = Array.from({length: 101}, (_, i) => [i === 100 ? 6 : 5, i]);
  const own = fixture(rows);
  assert.equal((await own.result()).verified, true);
  assert.deepEqual(own.readOffsets, [0, 100]);

  const foreign = fixture(rows, {
    pageOwner: offset => offset === 0 ? node_context : {...node_context, node_id: 'other'},
  });
  await assert.rejects(foreign.result, /source page belongs to another node/);
  assert.deepEqual(foreign.readOffsets, [0, 100]);
});

test('SONN stops reading once two different values are proved for every training feature', async () => {
  const training = fixture(Array.from({length: 201}, (_, i) => [i, -i]));
  assert.equal((await training.result()).verified, true);
  assert.deepEqual(training.readOffsets, [0]);
});
