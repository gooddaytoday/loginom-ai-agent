import test from 'node:test';
import assert from 'node:assert/strict';
import {readSonnOutputs} from '../lib/sonn-output.mjs';

const fields = [
  {name: 'RowID', label: 'RowID', type: 'integer', usage_type: 0},
  {name: 'X', label: 'X', type: 'real', usage_type: 3},
  {name: 'Y', label: 'Y', type: 'real', usage_type: 3},
];
const cluster = {name: 'Cluster', label: 'Номер кластера', type: 'integer'};
const node = {name: 'Node', label: 'Номер узла', type: 'integer'};
const distance = {name: 'Distance', label: 'Расстояние до узла', type: 'real'};
const [rowId, x, y] = fields.map(({name, label, type}) => ({name, label, type}));

const execution = {execution_id: 'execute-1'};
const read = {ports: [0, 1], sample_rows: 12, require_exact_numbers: true};
const context = {portExecution: execution, execution, receipt_id: 'operation:read'};
const configuration = {fields, size_x: 3};
const coordinates = [[1, 0, 0, 0], [3, 0, 0, 20], [2, 1, 20, 0]];
const partition = [[0, 1, 0.123456789012345, 102, 0.123456789012345, 0], [1, 2, 0, 101, 20, 0]];

function nativePorts() {
  const sources = [
    {schema: [cluster, node, distance, rowId, x, y], sample: partition, port_guid: 'partition'},
    {schema: [node, cluster, x, y], sample: coordinates, port_guid: 'coordinates'},
  ];
  return sources.map((source, port) => ({
    ...structuredClone(source),
    port,
    row_count: source.sample.length,
    sample_rows: source.sample.length,
    sample_complete: true,
    fresh: true,
    execution_id: execution.execution_id,
    freshness_basis: 'completed_execution_port_source',
  }));
}

test('SONN reads both native outputs in order with the same execution and full-precision values', async () => {
  const ports = nativePorts();
  const calls = [];
  const channel = {readOutputPort: async request => {
    calls.push(request);
    return {output: ports[request.port]};
  }};

  const result = await readSonnOutputs(channel, read, context, configuration);
  assert.equal(result.status, 'complete');
  assert.equal(result.execution_id, execution.execution_id);
  assert.deepEqual(result.ports, ports);
  assert.deepEqual(calls, [0, 1].map(port => ({
    port, execution, sampleRows: 12, requireExactNumbers: true,
  })));
});

test('SONN refuses to combine an earlier centers read or a repeated native port with the current partition', async () => {
  for (const [change, message] of [
    [{execution_id: 'previous-execute'}, /execution/],
    [{fresh: false}, /execution/],
    [{port_guid: 'partition'}, /distinct native ports/],
    [{port: 0}, /output port/],
  ]) {
    const ports = nativePorts();
    Object.assign(ports[1], change);
    const channel = {readOutputPort: async ({port}) => ({output: ports[port]})};
    await assert.rejects(() => readSonnOutputs(channel, read, context, configuration), message);
  }
});

test('SONN rejects a centers table that omits nodes even when its native sample is complete', async () => {
  const ports = nativePorts();
  ports[1].sample.pop();
  ports[1].row_count = ports[1].sample_rows = 2;
  const channel = {readOutputPort: async ({port}) => ({output: ports[port]})};

  await assert.rejects(() => readSonnOutputs(channel, read, context, configuration), /size_x/);
});

test('SONN schema mismatch reports observed and expected columns', async () => {
  const ports = nativePorts();
  ports[0].schema = [node, cluster, distance, rowId, x, y];
  const channel = {readOutputPort: async ({port}) => ({output: ports[port]})};
  await assert.rejects(
    () => readSonnOutputs(channel, read, context, configuration),
    error => /port 0; observed=/.test(error.message) && / expected=/.test(error.message)
      && error.message.includes('"name":"Node"') && error.message.includes('"name":"Cluster"'),
  );
});

test('SONN unknown port reports schema mismatch instead of crashing on null schema', async () => {
  const ports = nativePorts();
  ports[0].port = 2;
  const channel = {readOutputPort: async () => ({output: ports[0]})};
  await assert.rejects(
    () => readSonnOutputs(channel, {...read, ports: [2]}, context, configuration),
    /port 2; observed=.* expected=null/,
  );
});
