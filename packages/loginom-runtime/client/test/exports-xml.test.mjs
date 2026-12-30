import test from 'node:test';
import assert from 'node:assert/strict';
import { Page } from './support/workspace-ui-fixture.mjs';

test('workspace observation identifies a saved XML export by its native icon and GUID', async () => {
  const page = new Page();
  const tid = 'MF;TF-1;Graph;ConfiguredExport';
  const body = page.add('g', tid);
  const native = page.graphModels.get(body.parentElement).byTid.get(tid);
  const nodeId = 'c0c6b7b0-6a62-413b-8a11-26c21659b736';
  native.FGuid = nodeId;
  native.FIconCls = 'bg-vendor-icon-exportxml';

  const snapshot = await page.observe();
  assert.equal(snapshot.nodes.find(node => node.node_id === nodeId)?.type, 'exports.xml');
  assert.deepEqual(page.events, []);
});
