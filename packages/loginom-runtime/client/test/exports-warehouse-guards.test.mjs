import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createUserWorkflowBindings } from '../lib/user-workflow.mjs';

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

test('node-apply release guard treats exports.warehouse as non-repeatable export', async () => {
  const source = await readFile(new URL('../lib/node-apply.mjs', import.meta.url), 'utf8');
  assert.match(source, /exportRelease\s*=\s*\[[^\]]*'exports\.warehouse'/);
  assert.match(source, /warehouse export/i);
});
