import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createUserWorkflowBindings } from '../lib/user-workflow.mjs';
import { buildNodeReadRequest } from '../lib/node-read-contract.mjs';

test('exports.warehouse requests zero output ports when finish is execute', () => {
  const workflow = createUserWorkflowBindings();
  workflow.remember({
    document_id: 'doc-1',
    workflow_ref: { workflow_id: 'wf-1', tab_tid: 't1', prefix: 'p', navigation_path: [{ label: 'Main' }] },
  });
  const expanded = workflow.expandNode({
    document_id: 'doc-1',
    workflow_ref: { workflow_id: 'wf-1' },
    target: { kind: 'new', type: 'exports.warehouse' },
    finish: 'execute',
    parameters: {},
  });
  assert.deepEqual(expanded.read.ports, []);
  assert.equal(expanded.read.sample_rows, 0);
});

test('node-read-contract rejects re-reading or recovering exports.warehouse', () => {
  const ref = { document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'n1' };
  const completedSource = {
    operation_id: 'op-1',
    action: { action_key: 'node.apply' },
    parameters: {
      contract_revision: '1',
      document_id: 'doc-1',
      workflow_ref: { workflow_id: 'wf-1', tab_tid: 't1', prefix: 'p', navigation_path: [] },
      target: { kind: 'new', type: 'exports.warehouse' },
    },
    outcome: {
      status: 'SUCCEEDED',
      cleanup_complete: true,
      output: {
        cleanup_complete: true,
        execution: { status: 'completed', execution_id: 'exec-1' },
        node: ref,
        output: { ports: [] },
      },
    },
  };
  assert.throws(
    () => buildNodeReadRequest({ operation_id: 'read-1', source_operation_id: 'op-1' }, completedSource),
    /completed local table node operation/,
  );

  const recoveredReceipt = {
    kind: 'browser_recovery',
    status: 'continuable',
    facts: ['node_released_on_quiet_graph'],
    node: ref,
    request: completedSource.parameters,
  };
  assert.throws(
    () => buildNodeReadRequest({ operation_id: 'read-2', source_operation_id: 'op-1' }, recoveredReceipt),
    /no readable table node/,
  );
});

test('node-apply release guard treats exports.warehouse as non-repeatable export', async () => {
  const source = await readFile(new URL('../lib/node-apply.mjs', import.meta.url), 'utf8');
  assert.match(source, /exportRelease\s*=\s*\[[^\]]*'exports\.warehouse'/);
  assert.match(source, /warehouse export/i);
});
