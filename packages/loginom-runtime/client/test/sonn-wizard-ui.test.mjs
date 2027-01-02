import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {workspaceUiCapability} from '../lib/workspace-ui.mjs';
import {configureSonnSettings} from '../lib/sonn-procedure.mjs';
import {build, origin} from './support/workspace-ui-fixture.mjs';

test('SONNWizard ExtJS 6 DOM extracts loginom_ext radio labels, readOnly combobox value, and wrapped input labels', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.LOGINOM_DOCK_TEST_BROWSER,
    headless: true,
    chromiumSandbox: true,
    args: ['--no-proxy-server'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1280, height: 800}});
  const root = 'MF;TF-1;WizrdMCF';
  const sonn = root + ';SONNWizard';

  await page.route(origin + '/**', r => r.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<!doctype html><style>
      [data-tid], input, span, label, button { box-sizing: border-box; }
      .row { display: block; margin: 4px; min-height: 24px; min-width: 120px; }
      input, span.x-form-radio { display: inline-block; width: 20px; height: 20px; }
      input[type=text], input[role=combobox] { width: 120px; height: 22px; }
    </style>
    <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Account</button>
    <div class="x-tab-active" data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb-1">Сценарий</div>
    <div data-tid="${root}">
      <div data-tid="${sonn}">
        <div class="row x-form-type-radio x-form-cb-checked" data-tid="${sonn};rbKohonen">
          <label id="rb-k-labelEl" for="rb-k-inputEl" style="display:none" class="x-form-item-label"></label>
          <input id="rb-k-inputEl" type="button" data-tid="${sonn};rbKohonen;InputEl" class="x-form-field x-form-radio">
          <span id="rb-k-displayEl" data-tid="${sonn};rbKohonen;DisplayEl" class="x-form-field x-form-radio"></span>
          <label id="rb-k-boxLabelEl" for="rb-k-inputEl" class="x-form-cb-label">Сеть Кохонена</label>
        </div>
        <div class="row x-form-type-radio x-form-cb-checked" data-tid="${sonn};rbNativeMismatch">
          <label id="rb-m-labelEl" for="rb-m-inputEl" style="display:none" class="x-form-item-label"></label>
          <input id="rb-m-inputEl" type="radio" data-tid="${sonn};rbNativeMismatch;InputEl" class="x-form-field x-form-radio">
          <label id="rb-m-boxLabelEl" for="rb-m-inputEl" class="x-form-cb-label">Нейронный газ</label>
        </div>
        <div class="row" data-tid="${sonn};cbxTopology">
          <label class="x-form-item-label">Топология:</label>
          <input type="text" role="combobox" readonly value="1D" data-tid="${sonn};cbxTopology;InputEl">
        </div>
        <div class="row" data-tid="${sonn};pedX">
          <label class="x-form-item-label">X:</label>
          <div data-tid="${sonn};pedX;ValueControl">
            <label style="display:none" class="x-form-item-label">Hidden</label>
            <input type="text" value="3">
          </div>
        </div>
        <div class="row" data-tid="${sonn};RandSeedEdit">
          <label class="x-form-item-label">Random seed:</label>
          <div data-tid="${sonn};RandSeedEdit;edtRandSeed;ValueControl">
            <input type="text" value="42">
          </div>
        </div>
        <div class="row" data-tid="${sonn};multiFieldGroup">
          <label class="x-form-item-label">SharedGroupLabel:</label>
          <input type="text" value="1" data-tid="${sonn};multiFieldGroup;first">
          <input type="text" value="2">
        </div>
      </div>
      <button data-tid="${root};btnNext">Next</button>
    </div>`,
  }));

  await page.goto(origin + '/');
  await page.evaluate(version => {
    globalThis.bg = {app: {Version: version}};
    const radio = document.getElementById('rb-m-inputEl');
    if (radio) radio.checked = false;
  }, build);

  const owner = {verified: true, document_id: 'doc', workflow_id: 'wf', node_id: 'sonn', surface: 'wizard', tid: root};
  const observed = await workspaceUiCapability(
    page,
    {
      mode: 'observe',
      expected_build: build,
      expected_origin: origin,
      prepared_node_context: {node: {node_id: 'sonn'}, workflow_ref: {prefix: 'MF;TF-1', navigation_path: []}},
    },
    async () => owner,
  );
  assert.equal(observed.status, 'SUCCEEDED', JSON.stringify(observed.error));
  assert.equal(observed.output.wizard.stage, 'sonn');

  const elements = observed.output.ui.elements;
  const rbIn = elements.find(e => e.tid === sonn + ';rbKohonen;InputEl');
  const rbDisp = elements.find(e => e.tid === sonn + ';rbKohonen;DisplayEl');
  assert.ok(rbIn && rbDisp);
  assert.equal(rbIn.check_state?.source, 'loginom_ext');
  assert.equal(rbIn.check_state?.checked, true);
  assert.equal(rbIn.label, 'Сеть Кохонена');
  assert.equal(rbDisp.check_state?.source, 'loginom_ext');
  assert.equal(rbDisp.check_state?.checked, true);
  assert.equal(rbDisp.label, 'Сеть Кохонена');
  assert.equal(rbIn.check_state.owner_ref, rbDisp.check_state.owner_ref);

  const rbNativeMismatch = elements.find(e => e.tid === sonn + ';rbNativeMismatch;InputEl');
  assert.ok(rbNativeMismatch);
  assert.equal(rbNativeMismatch.check_state?.source, 'loginom_ext');
  assert.equal(rbNativeMismatch.check_state?.checked, true);
  assert.equal(rbNativeMismatch.label, 'Нейронный газ');

  const topology = elements.find(e => e.tid === sonn + ';cbxTopology;InputEl');
  assert.ok(topology);
  assert.equal(topology.role, 'combobox');
  assert.equal(topology.label, 'Топология');
  assert.equal(topology.signature?.value, '1D');
  assert.ok(!topology.allowed_actions.includes('fill'));

  const sizeX = elements.find(e => e.identity?.anchor_tid === sonn + ';pedX;ValueControl');
  assert.ok(sizeX);
  assert.equal(sizeX.label, 'X');
  assert.equal(sizeX.signature?.value, '3');

  const seed = elements.find(e => e.identity?.anchor_tid === sonn + ';RandSeedEdit;edtRandSeed;ValueControl');
  assert.ok(seed);
  assert.equal(seed.label, 'Random seed');
  assert.equal(seed.signature?.value, '42');

  const firstMulti = elements.find(e => e.tid === sonn + ';multiFieldGroup;first');
  const secondMulti = elements.find(e => e.tid == null && e.identity?.anchor_tid === sonn + ';multiFieldGroup' && e.signature?.value === '2');
  assert.ok(firstMulti && secondMulti);
  assert.notEqual(firstMulti.label, 'SharedGroupLabel');
  assert.notEqual(secondMulti.label, 'SharedGroupLabel');

  // Dual checked radios ('Сеть Кохонена' + 'Нейронный газ') must be refused before unchecking.
  const dualChannel = {
    observe: async ({ready}) => {
      assert.ok(ready(observed.output));
      return observed.output;
    },
    perform: async () => {throw Error('no mutation expected');},
  };
  await assert.rejects(() => configureSonnSettings(dualChannel, {size_x: 3, seed: 42}), /only a verified 1D Kohonen network is supported/);

  // Uncheck the mismatch radio so configureSonnSettings runs cleanly end-to-end against real DOM output.
  await page.evaluate(() => {
    document.querySelector('[data-tid$=";rbNativeMismatch"]')?.classList.remove('x-form-cb-checked');
  });
  const cleanObserved = await workspaceUiCapability(
    page,
    {
      mode: 'observe',
      expected_build: build,
      expected_origin: origin,
      prepared_node_context: {node: {node_id: 'sonn'}, workflow_ref: {prefix: 'MF;TF-1', navigation_path: []}},
    },
    async () => owner,
  );
  assert.equal(cleanObserved.status, 'SUCCEEDED', JSON.stringify(cleanObserved.error));
  const channel = {
    observe: async ({ready}) => {
      assert.ok(ready(cleanObserved.output));
      return cleanObserved.output;
    },
    perform: async () => {throw Error('no mutation expected');},
  };
  assert.deepEqual(await configureSonnSettings(channel, {size_x: 3, seed: 42}), {size_x: 3, seed: 42});
});
