import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { createRedactor } from '../lib/redact.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = {
  operation_id: 'kafka', document_id: 'doc-1', workflow_id: 'wf-1', action: 'update',
  connection_id: '{11111111-1111-4111-8111-111111111111}',
};
const kafka = () => findStudioOp('dock_connection_kafka');
const creationSettings = {
  brokers: '127.0.0.1:1', label_mode: 'manual', title: 'Kafka draft', protocol: 'PLAINTEXT',
};
const navigatorTrace = (...steps) => steps.map(step => ({
  event: 'kafka_navigator_return', stage: 'module_confirm_' + step,
}));

test('Kafka rejects literal credentials and security overrides before browser admission', () => {
  const { workspaceContext } = createStudioFixture();
  const op = kafka();
  assert.ok(op, 'Kafka must be registered in the connections-services domain');
  const settings = { protocol: 'SASL_SSL', username: 'test-user', password_ref: { env: 'LOGINOM_KAFKA_SECRET_TEST' } };
  const admitted = op.prepare({ ...request, settings }, workspaceContext);
  assert.deepEqual(admitted.parameters, {
    document_id: request.document_id, workflow_id: request.workflow_id, action: request.action,
  });
  assert.deepEqual(admitted.browserTask.parameters.settings, settings);
  assert.throws(() => op.prepare({ ...request, settings: { ...settings, password: 'synthetic-only' } }, workspaceContext),
    /KAFKA_INVALID_ARGUMENTS/);
  for (const name of ['security.protocol', 'SASL.PASSWORD', ' bootstrap.servers ', 'ssl.key.location']) {
    assert.throws(() => op.prepare({
      ...request, properties: [{ action: 'add', name, value: 'sample' }],
    }, workspaceContext), /KAFKA_PROPERTY_BLOCKED/);
  }
});

test('both SASL modes require an independently entered password and a nonblank username', async () => {
  const { kafkaSubmissionError } = await import('../lib/studio-ops/connection-kafka-form.mjs');
  for (const protocol of ['SASL_PLAINTEXT', 'SASL_SSL']) {
    const draft = { protocol, username: 'test-user', password: 'synthetic-only', brokers: 'kafka.example.invalid:9092', blockedProperties: false };
    for (const command of ['apply', 'test', 'connect']) {
      assert.equal(kafkaSubmissionError({ ...draft, username: ' ' }, 'synthetic-only', command), 'KAFKA_SASL_INCOMPLETE');
      for (const placeholder of ['', '********', String.fromCharCode(27).repeat(8), 'synthetic-only']) {
        assert.equal(kafkaSubmissionError({ ...draft, password: placeholder }, undefined, command), 'KAFKA_SASL_INCOMPLETE');
      }
      assert.equal(kafkaSubmissionError({ ...draft, password: 'changed-by-editor' }, 'synthetic-only', command),
        'KAFKA_SASL_INCOMPLETE');
      assert.equal(kafkaSubmissionError(draft, 'synthetic-only', command), null);
      assert.equal(kafkaSubmissionError({ ...draft, blockedProperties: true }, 'synthetic-only', command), 'KAFKA_PROPERTY_BLOCKED');
    }
  }
});

test('double-click creates a blank card and drag opens the newly added card', async () => {
  for (const create_via of ['double_click', 'drag']) {
    const fixture = kafkaFixture();
    const receipt = await fixture.run('create', { create_via, settings: {
      brokers: 'new-broker.example.invalid:9092', comment: 'new draft', label_mode: 'manual', title: 'New Kafka',
    } });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
    assert.notEqual(receipt.output.connection_id, request.connection_id.replace(/[{}]/g, ''));
    assert.equal(fixture.cards.length, 2);
    assert.equal(fixture.cards[0].stored.comment, '');
    assert.equal(fixture.cards[1].stored.comment, 'new draft');
  }
});

test('double-click refusal returns to the scenario after a transient list mask', async () => {
  const fixture = kafkaFixture({}, { empty: true, listEntryMaskMs: 4750 });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(receipt.effect_possible, false);
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(receipt.trace, [
    { event: 'kafka_primary_failure', stage: 'open_catalog' },
    { event: 'kafka_recovery_confirmed', stage: 'scenario' },
  ]);
  assert.equal(fixture.cards.length, 0);
  assert.equal(fixture.vendorDoubleClicks(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('drag verifies the new card and returns after the list mask from confirming close', async () => {
  const fixture = kafkaFixture({}, { empty: true, closeConfirm: true, closeMaskMs: 320 });
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.cleanup_complete, true);
  assert.match(receipt.output.connection_id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.partialDeepStrictEqual(receipt.output, {
    status: 'untested', settings_applied: true, package_saved: false,
    settings: { protocol: 'PLAINTEXT', label_mode: 'manual', brokers_set: true },
  });
  assert.equal(fixture.cards.length, 1);
  const [created] = fixture.cards;
  assert.equal(created.data.Data.Guid, receipt.output.connection_id);
  assert.equal(created.data.Title, creationSettings.title);
  assert.equal(created.data.ConnectionPath, creationSettings.brokers);
  assert.equal(fixture.closeYesClicks(), 1);
  assert.equal(fixture.openSurfaces(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('double-click creation returns after a list mask appears during the module navigation trial', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnTrialMaskMs: 320 });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.vendorDoubleClicks(), 1);
  assert.deepEqual(fixture.submissions, ['apply']);
  const navigation = fixture.returnNavigation();
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigation }));
  assert.deepEqual(navigation, { trials: 2, clicks: 1 });
  assert.equal(receipt.cleanup_complete, true);
  const [created] = fixture.cards;
  assert.partialDeepStrictEqual(receipt.output, {
    connection_id: created.data.Data.Guid, status: 'untested', settings_applied: true, package_saved: false,
    settings: { protocol: 'PLAINTEXT', label_mode: 'manual', brokers_set: true },
  });
  assert.equal(created.data.Title, creationSettings.title);
  assert.equal(created.data.ConnectionPath, creationSettings.brokers);
  assert.equal(fixture.openSurfaces(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('a permanently masked list leaves cleanup unconfirmed', async () => {
  const fixture = kafkaFixture({}, { empty: true, listEntryMaskMs: Infinity });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(receipt.effect_possible, true);
  assert.equal(receipt.cleanup_complete, false);
  assert.equal(fixture.cards.length, 0);
  assert.equal(fixture.vendorDoubleClicks(), 0);
  assert.equal(fixture.inScenario(), false);
  assert.deepEqual(receipt.trace, [
    { event: 'kafka_primary_failure', stage: 'open_catalog' },
    { event: 'kafka_module_failure', stage: 'module_route' },
    { event: 'kafka_recovery_failure', stage: 'return_to_module' },
  ]);
});

test('module return refuses a permanent mask or a replacement after the trial', async () => {
  for (const returnFault of [undefined, 'selector', 'element', 'screen']) {
    const fixture = kafkaFixture({}, { empty: true, returnFault, returnTrialMaskMs: returnFault ? 320 : Infinity });
    const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
    assertFailedModuleReturn(fixture, receipt, { trials: 1, clicks: 0 }, 'module_click');
  }
});

test('a submitted module click is never repeated after an unknown outcome or missing confirmation', async () => {
  for (const [returnFault, step] of [['unknown', 'module_click'], ['unconfirmed', 'module_confirm']]) {
    const fixture = kafkaFixture({}, { empty: true, returnFault });
    const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
    assertFailedModuleReturn(fixture, receipt, { trials: 1, clicks: 1 }, step);
  }
});

test('module return prefers the crumb as soon as the connections screen becomes quiet', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'quiet-between-routes' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  const navigator = fixture.navigatorNavigation();
  const crumb = fixture.returnNavigation();
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigator, crumb }));
  assert.deepEqual({ navigator, crumb }, {
    navigator: { opens: 0, trials: 0, clicks: 0 }, crumb: { trials: 1, clicks: 1 },
  });
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.saveClicks(), 0);
  assert.equal(fixture.inScenario(), true);
});

for (const phase of ['open', 'row']) {
  test('module return waits for a list mask after the Navigator ' + phase + ' trial', async () => {
    const fixture = kafkaFixture({}, {
      empty: true, returnFault: 'navigator-backdrop', navigatorClose: 'manual',
      navigatorTrialMask: { phase, ms: 320 },
    });
    const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
    const navigation = fixture.navigatorNavigation();
    const openTrials = fixture.navigatorOpenTrials();
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigation, openTrials }));
    assert.deepEqual(navigation, { opens: 1, trials: 1, clicks: 1 });
    assert.equal(openTrials, 1);
    assert.equal(fixture.navigatorBrowserRowClicks(), 1);
    assert.equal(fixture.navigatorCloses(), 1);
    assert.deepEqual(fixture.returnNavigation(), { trials: 0, clicks: 0 });
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(fixture.inScenario(), true);
    assert.equal(fixture.saveClicks(), 0);
  });
}

for (const [phase, step, navigation] of [
  ['open', 'module_click', { opens: 0, trials: 0, clicks: 0 }],
  ['row', 'module_navigator_row', { opens: 1, trials: 1, clicks: 0 }],
]) {
  for (const [fault, elapsed] of [
    ['permanent', 3000], ['changed-owner', 80], ['same-selector-element', 0],
    ['foreign-mask', 0], ['dialog', 0], ['menu', 0],
  ]) {
    test('module return refuses ' + fault + ' during the list mask at Navigator ' + phase, async () => {
      const fixture = kafkaFixture({}, {
        empty: true, returnFault: 'navigator-backdrop',
        navigatorTrialMask: { phase, fault, ms: fault === 'permanent' ? Infinity : 320 },
      });
      const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
      assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, step, fault === 'dialog' ? 1 : 0);
      assert.deepEqual(fixture.navigatorNavigation(), navigation);
      assert.equal(fixture.navigatorOpenTrials(), 1);
      assert.equal(fixture.navigatorCloses(), 0);
      assert.equal(fixture.gesturesAfterOwnerChange(), 0);
      assert.equal(fixture.navigatorMaskTrialElapsed(), elapsed);
      assert.equal(fixture.saveClicks(), 0);
    });
  }
}

test('module return uses a crumb revealed while waiting for the list mask after the Navigator open trial', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-overflow', navigatorTrialMask: { phase: 'open', ms: 320, fault: 'reveal-crumb' },
  });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 0, trials: 0, clicks: 0 });
  assert.equal(fixture.navigatorOpenTrials(), 1);
  assert.deepEqual(fixture.returnNavigation(), { trials: 1, clicks: 1 });
  assert.equal(fixture.inScenario(), true);
  assert.equal(fixture.saveClicks(), 0);
});

test('an uncertain Navigator open click after the list mask is never repeated', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-overflow', navigatorTrialMask: { phase: 'open', ms: 320 },
    navigatorFault: 'unknown-open-click',
  });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_click');
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 0, clicks: 0 });
  assert.equal(fixture.navigatorOpenTrials(), 1);
  assert.equal(fixture.navigatorVisible(), true);
  assert.equal(fixture.saveClicks(), 0);
});

test('module return uses a crumb that appears during the Navigator open trial', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'crumb-before-open' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  const navigator = fixture.navigatorNavigation();
  const crumb = fixture.returnNavigation();
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigator, crumb }));
  assert.deepEqual({ navigator, crumb }, {
    navigator: { opens: 0, trials: 0, clicks: 0 }, crumb: { trials: 1, clicks: 1 },
  });
  assert.equal(fixture.navigatorOpenTrials(), 1);
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(fixture.inScenario(), true);
  assert.equal(fixture.saveClicks(), 0);
});

for (const [phase, navigatorFault] of [['the row trial', 'late-own-mask'], ['the row click', 'mask-after-row-click']]) {
  test('module return remembers its Navigator backdrop when it first appears during ' + phase, async () => {
    const fixture = kafkaFixture({}, {
      empty: true, returnFault: 'navigator-backdrop', navigatorClose: 'manual', navigatorFault,
    });
    const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
    const navigator = fixture.navigatorNavigation();
    const closes = fixture.navigatorCloses();
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigator, closes }));
    assert.deepEqual(navigator, { opens: 1, trials: 1, clicks: 1 });
    assert.equal(closes, 1);
    assert.equal(receipt.cleanup_complete, true);
    assert.equal(fixture.inScenario(), true);
    assert.equal(fixture.saveClicks(), 0);
  });
}

test('module return refuses an unpressed Navigator even without a backdrop', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-backdrop', navigatorFault: 'unpressed-without-mask',
  });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 0, clicks: 0 });
  assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_navigator_row');
  assert.equal(fixture.saveClicks(), 0);
});

test('crumb overflow dispatches exactly one browser-side Navigator row click', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'navigator-overflow' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorBrowserRowClicks(), 1);
  assert.deepEqual(fixture.returnNavigation(), { trials: 0, clicks: 0 });
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(fixture.inScenario(), true);
  assert.equal(fixture.saveClicks(), 0);
});

test('entry and return can each open their Navigator when their module crumb is unavailable', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'entry-and-return-overflow' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 2, trials: 2, clicks: 2 });
  assert.equal(fixture.navigatorBrowserRowClicks(), 2);
  assert.deepEqual(fixture.returnNavigation(), { trials: 0, clicks: 0 });
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(fixture.inScenario(), true);
  assert.equal(fixture.saveClicks(), 0);
});

test('an uncertain Navigator row click is never repeated', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-overflow', navigatorFault: 'unknown-row-click',
    navigatorTrialMask: { phase: 'row', ms: 320 },
  });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorBrowserRowClicks(), 1);
  assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_navigator_row');
  assert.equal(fixture.saveClicks(), 0);
});

for (const navigatorFault of ['same-selector-row', 'record-rebound', 'ambiguous-rows-after-trial',
  'foreign-mask-after-trial', 'obscured-row', 'changed-list-view', 'replaced-mask-after-trial']) {
  test('crumb overflow sends no row click with ' + navigatorFault, async () => {
    const fixture = kafkaFixture({}, { empty: true, returnFault: 'navigator-overflow', navigatorFault });
    const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
    assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 0 });
    assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_navigator_row');
    assert.equal(fixture.saveClicks(), 0);
  });
}

test('module return reports a missing navigator row after opening the navigator once', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'navigator-row' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_navigator_row');
  assert.equal(fixture.navigatorClicks(), 1);
});

test('drag returns through the module row while the Navigator backdrop is shown', async () => {
  const fixture = kafkaFixture({}, { empty: true, returnFault: 'navigator-backdrop' });
  assert.equal(fixture.cards.length, 0);
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.vendorDrags(), 1);
  assert.deepEqual(fixture.submissions, ['apply']);
  const navigation = fixture.navigatorNavigation();
  assert.equal(navigation.opens, 1);
  assert.deepEqual(fixture.returnNavigation(), { trials: 0, clicks: 0 });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, navigation }));
  assert.deepEqual(navigation, { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorCloseTrials(), 0);
  assert.equal(fixture.navigatorCloses(), 0);
  assert.equal(receipt.cleanup_complete, true);
  const [created] = fixture.cards;
  assert.partialDeepStrictEqual(receipt.output, {
    connection_id: created.data.Data.Guid, status: 'untested', settings_applied: true, package_saved: false,
    settings: { protocol: 'PLAINTEXT', label_mode: 'manual', brokers_set: true },
  });
  assert.equal(created.data.Title, creationSettings.title);
  assert.equal(created.data.ConnectionPath, creationSettings.brokers);
  assert.equal(fixture.openSurfaces(), 0);
  assert.equal(fixture.saveClicks(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('drag returns when the Navigator hides during trial before its own backdrop clears', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-backdrop', navigatorClose: 'auto-with-backdrop',
  });
  assert.equal(fixture.cards.length, 0);
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });

  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.vendorDrags(), 1);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorOpenTrials(), 1);
  assert.equal(fixture.navigatorCloseTrials(), 1);
  assert.equal(fixture.navigatorCloses(), 0);
  assert.deepEqual(fixture.navigatorAfterTrial(), { inModule: true, hidden: true, ownMask: true });
  assert.equal(fixture.saveClicks(), 0);
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(receipt.trace, [
    ...navigatorTrace('poll', 'trial', 'recheck', 'wait_hidden'),
    { event: 'kafka_recovery_confirmed', stage: 'scenario' },
  ]);
  const [created] = fixture.cards;
  assert.partialDeepStrictEqual(receipt.output, {
    connection_id: created.data.Data.Guid, status: 'untested', settings_applied: true, package_saved: false,
    settings: { protocol: 'PLAINTEXT', label_mode: 'manual', brokers_set: true },
  });
  assert.equal(created.data.Title, creationSettings.title);
  assert.equal(created.data.ConnectionPath, creationSettings.brokers);
  assert.equal(fixture.navigatorVisible(), false);
  assert.equal(fixture.visibleMasks(), 0);
  assert.equal(fixture.openSurfaces(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('drag waits without a closing trial when the Navigator hides before the first return poll', async () => {
  const fixture = kafkaFixture({}, {
    empty: true, returnFault: 'navigator-backdrop', navigatorClose: 'auto-before-close-poll',
  });
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });

  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(receipt.trace, [
    ...navigatorTrace('poll', 'wait_hidden'),
    { event: 'kafka_recovery_confirmed', stage: 'scenario' },
  ]);
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorOpenTrials(), 1);
  assert.equal(fixture.navigatorCloseTrials(), 0);
  assert.equal(fixture.navigatorCloses(), 0);
  assert.equal(fixture.visibleMasks(), 0);
  assert.equal(fixture.saveClicks(), 0);
  assert.equal(fixture.inScenario(), true);
});

for (const [hiddenNavigatorFault, waits] of [
  ['foreign-mask', false], ['second-mask', false], ['dialog', false], ['menu', false],
  ['permanent-mask', true], ['replaced-panel', true], ['lost-owner', true],
]) {
  test('drag leaves the return unconfirmed after Navigator autohide with ' + hiddenNavigatorFault, async () => {
    const fixture = kafkaFixture({}, {
      empty: true, returnFault: 'navigator-backdrop', navigatorClose: 'auto-with-backdrop', hiddenNavigatorFault,
    });
    const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });

    assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
    assert.equal(receipt.error.code, 'KAFKA_UNCONFIRMED');
    assert.equal(receipt.cleanup_complete, false);
    assert.deepEqual(receipt.trace, [
      ...navigatorTrace('poll', 'trial', 'recheck', ...(waits ? ['wait_hidden'] : [])),
      { event: 'kafka_module_failure', stage: 'module_confirm' },
      { event: 'kafka_recovery_failure', stage: 'return_to_module' },
    ]);
    assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
    assert.equal(fixture.navigatorOpenTrials(), 1);
    assert.equal(fixture.navigatorCloseTrials(), 1);
    assert.equal(fixture.navigatorCloses(), 0);
    assert.equal(fixture.gesturesAfterOwnerChange(), 0);
    assert.deepEqual(fixture.submissions, ['apply']);
    assert.equal(fixture.saveClicks(), 0);
    assert.equal(fixture.inScenario(), false);
  });
}

for (const navigatorFault of ['foreign-mask', 'second-mask', 'x-mask-msg', 'bg-mask-message', 'window', 'dialog',
  'menu', 'foreign-module', 'ambiguous-rows', 'disabled-row', 'changed-session', 'changed-tab']) {
  test('drag refuses the Navigator row with ' + navigatorFault, async () => {
    const replaceOwner = navigatorFault === 'changed-session' ? 'session'
      : navigatorFault === 'changed-tab' ? 'tab' : undefined;
    const fixture = kafkaFixture({}, { empty: true, returnFault: 'navigator-backdrop', navigatorFault, replaceOwner });
    const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
    const openSurfaces = ['window', 'dialog'].includes(navigatorFault) ? 1 : 0;
    assertFailedModuleReturn(fixture, receipt, { trials: 0, clicks: 0 }, 'module_navigator_row', openSurfaces);
    assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: replaceOwner ? 1 : 0, clicks: 0 });
    assert.equal(fixture.vendorDrags(), 1);
    assert.equal(fixture.saveClicks(), 0);
    assert.equal(fixture.gesturesAfterOwnerChange(), 0);
  });
}

test('drag cannot succeed if the reopened card shows a different security protocol', async () => {
  const fixture = kafkaFixture({}, { empty: true, reopenProtocol: 2 });
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
  assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_UNCONFIRMED');
  assert.equal(receipt.effect_possible, true);
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.openSurfaces(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('an unknown outcome for Yes on close is never retried', async () => {
  const fixture = kafkaFixture({}, { empty: true, closeConfirm: true, loseCloseAnswer: true });
  const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
  assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_UNCONFIRMED');
  assert.equal(receipt.cleanup_complete, false);
  assert.equal(fixture.closeYesClicks(), 1);
  assert.equal(fixture.inScenario(), false);
  assert.deepEqual(receipt.trace, [
    { event: 'kafka_primary_failure', stage: 'close_wizard' },
    { event: 'kafka_recovery_failure', stage: 'close_wizard' },
  ]);
});

test('a session or tab owner change during a navigation trial stops subsequent gestures', async () => {
  for (const replaceOwner of ['session', 'tab']) {
    const fixture = kafkaFixture({}, { empty: true, replaceOwner });
    const receipt = await fixture.run('create', { create_via: 'drag', settings: creationSettings });
    assertFailedModuleReturn(fixture, receipt, { trials: 1, clicks: 0 }, 'module_click');
    assert.equal(fixture.gesturesAfterOwnerChange(), 0);
  }
});

function assertFailedModuleReturn(fixture, receipt, navigation, step, openSurfaces = 0) {
  assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_UNCONFIRMED');
  assert.equal(receipt.cleanup_complete, false);
  assert.deepEqual(receipt.trace, [
    { event: 'kafka_module_failure', stage: step },
    { event: 'kafka_recovery_failure', stage: 'return_to_module' },
  ]);
  assert.deepEqual(fixture.returnNavigation(), navigation);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.openSurfaces(), openSurfaces);
  assert.equal(fixture.inScenario(), false);
}

test('second Kafka creation leaves an expanded catalog branch open while its list leaf appears', async () => {
  const fixture = kafkaFixture({}, { catalogLeaf: 'between-reads' });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: {
    ...creationSettings, protocol: 'SSL',
  } });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({
    receipt, expanderClicks: fixture.expanderClicks(), doubleClicks: fixture.vendorDoubleClicks(),
    cards: fixture.cards.length,
  }));
  assert.equal(fixture.expanderClicks(), 0);
  assert.equal(fixture.vendorDoubleClicks(), 1);
  assert.equal(fixture.cards.length, 2);
  assert.equal(fixture.cards[0].stored.protocol, 0);
  assert.equal(fixture.cards[1].data.Data.Guid, receipt.output.connection_id);
  assert.equal(receipt.output.settings.protocol, 'SSL');
  assert.equal(fixture.saveClicks(), 0);
});

test('both Kafka gestures wait for a ready catalog and toggle only a collapsed branch', async t => {
  for (const create_via of ['double_click', 'drag']) {
    for (const [catalogLeaf, delayCatalog, toggles] of [
      ['between-reads', false, 0],
      ['late', false, 0],
      ['collapsed', false, 1],
      ['trial', false, 0],
      [undefined, true, 0],
    ]) {
      await t.test(create_via + ' / ' + (catalogLeaf ?? 'hidden'), async () => {
        const fixture = kafkaFixture({}, { empty: true, catalogLeaf, delayCatalog });
        const receipt = await fixture.run('create', { create_via, settings: creationSettings });
        assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
        assert.equal(fixture.expanderClicks(), toggles);
        assert.equal(fixture.vendorDoubleClicks(), Number(create_via === 'double_click'));
        assert.equal(fixture.vendorDrags(), Number(create_via === 'drag'));
        assert.equal(fixture.cards.length, 1);
        assert.equal(fixture.cards[0].data.Data.Guid, receipt.output.connection_id);
        assert.equal(fixture.saveClicks(), 0);
      });
    }
  }
});

test('create waits for the control that opens a closed vendor catalog', async () => {
  const fixture = kafkaFixture({}, { empty: true, delayCatalog: true });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.vendorDoubleClicks(), 1);
  assert.equal(fixture.inScenario(), true);
});

test('cleanup waits for a temporarily unrecognized connections list', async () => {
  const fixture = kafkaFixture({}, { empty: true, interruptVendorTrial: true });
  const receipt = await fixture.run('create', { create_via: 'double_click', settings: creationSettings });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(receipt.cleanup_complete, true);
  assert.equal(fixture.vendorDoubleClicks(), 0);
  assert.equal(fixture.inScenario(), true);
});

test('editing an active Kafka card requires explicit deactivation permission', async () => {
  const fixture = kafkaFixture({}, { active: true });
  const denied = await fixture.run('update', { settings: { comment: 'proposed' } });
  assert.equal(denied.error.code, 'KAFKA_ACTIVE_CARD');
  assert.equal(fixture.cards[0].data.ConnectionStatus, 1);
  const updated = await fixture.run('update', { allow_deactivate: true, settings: { comment: 'accepted' } });
  assert.equal(updated.status, 'SUCCEEDED', JSON.stringify(updated));
  assert.equal(updated.output.deactivated_for_edit, true);
  assert.equal(updated.output.connected, false);
  assert.equal(fixture.cards[0].stored.comment, 'accepted');
});

test('connect with empty settings and properties leaves an active Kafka card connected', async () => {
  const fixture = kafkaFixture({ protocol: 3 }, { active: true });
  for (const allow of [{}, { allow_deactivate: true }]) {
    for (const patch of [{}, { settings: {} }, { properties: [] }, { settings: {}, properties: [] }]) {
      const receipt = await fixture.run('connect', { ...allow, ...patch });
      assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
      assert.equal(receipt.cleanup_complete, true);
      assert.equal(receipt.output.deactivated_for_edit, undefined);
      assert.partialDeepStrictEqual(receipt.output, {
        status: 'on', connected: true, settings_applied: false, package_saved: false,
      });
    }
  }
  assert.equal(fixture.wizardOpens(), 0);
  assert.equal(fixture.cards[0].data.ConnectionStatus, 1);
  assert.equal(fixture.inScenario(), true);
  assert.deepEqual(fixture.submissions, []);
});

test('active connect still requires permission for a patch, including a secret-only patch', async t => {
  const env = 'LOGINOM_KAFKA_SECRET_ACTIVE_FIXTURE';
  const original = process.env[env];
  process.env[env] = 'synthetic-active-fixture';
  t.after(() => {
    if (original === undefined) delete process.env[env];
    else process.env[env] = original;
  });
  const fixture = kafkaFixture({ protocol: 3 }, { active: true });
  for (const patch of [
    { settings: { comment: 'proposed' } },
    { properties: [{ action: 'add', name: 'client.id', value: 'sample' }] },
    { settings: { password_ref: { env } } },
    { settings: { key_password_ref: { env } } },
  ]) {
    const receipt = await fixture.run('connect', patch);
    assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
    assert.equal(receipt.error.code, 'KAFKA_ACTIVE_CARD');
    assert.equal(receipt.cleanup_complete, true);
  }
  assert.equal(fixture.wizardOpens(), 0);
  assert.equal(fixture.cards[0].data.ConnectionStatus, 1);
  assert.deepEqual(fixture.submissions, []);
  assert.doesNotMatch(JSON.stringify(fixture.journal), /synthetic-active-fixture|LOGINOM_KAFKA_SECRET_/);

  for (const action of ['test', 'connect']) {
    for (const patch of [{ settings: {} }, { properties: [] }]) {
      await assert.rejects(fixture.run(action, { scope: 'list', ...patch }), { code: 'KAFKA_INVALID_ARGUMENTS' });
    }
  }
});

test('update refuses a SASL username on a card that inherits PLAINTEXT', async () => {
  const fixture = kafkaFixture();
  const receipt = await fixture.run('update', { settings: { username: 'test-user' } });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_SASL_PROTOCOL_REQUIRED');
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(fixture.submissions, []);
  assert.equal(fixture.stored().protocol, 0);
  assert.equal(fixture.stored().username, '');
});

test('SASL fields are refused before editing or submitting a non-SASL card', async t => {
  const env = 'LOGINOM_KAFKA_SECRET_PROTOCOL_FIXTURE';
  const original = process.env[env];
  process.env[env] = 'synthetic-protocol-fixture';
  t.after(() => {
    if (original === undefined) delete process.env[env];
    else process.env[env] = original;
  });
  const saslPatches = [{ username: 'test-user' }, { mechanism: 'SCRAM-SHA-256' }, { password_ref: { env } }];
  for (const protocol of [0, 2]) {
    const fixture = kafkaFixture({ protocol });
    for (const action of ['update', 'test', 'connect']) {
      for (const patch of saslPatches) {
        const receipt = await fixture.run(action, { settings: { comment: 'proposed', ...patch } });
        assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
        assert.equal(receipt.error.code, 'KAFKA_SASL_PROTOCOL_REQUIRED');
        assert.equal(receipt.effect_possible, false);
        assert.equal(receipt.cleanup_complete, true);
        assert.doesNotMatch(JSON.stringify(receipt), /synthetic-protocol-fixture|LOGINOM_KAFKA_SECRET_/);
      }
    }
    assert.deepEqual(fixture.fieldEdits, []);
    assert.deepEqual(fixture.submissions, []);
    assert.equal(fixture.stored().protocol, protocol);
    assert.equal(fixture.inScenario(), true);
    assert.doesNotMatch(JSON.stringify(fixture.journal), /synthetic-protocol-fixture|LOGINOM_KAFKA_SECRET_/);
  }

  const fixture = kafkaFixture({ protocol: 3 }, { active: true });
  const error = { code: 'KAFKA_SASL_PROTOCOL_REQUIRED' };
  for (const patch of saslPatches) {
    await assert.rejects(fixture.run('create', { settings: { ...creationSettings, ...patch } }), error);
    await assert.rejects(fixture.run('create', { settings: patch }), error);
    for (const action of ['update', 'test', 'connect']) {
      await assert.rejects(fixture.run(action, {
        allow_deactivate: true, settings: { protocol: 'SSL', ...patch },
      }), error);
    }
  }
  assert.deepEqual(fixture.journal, []);
  assert.equal(fixture.cards.length, 1);
  assert.equal(fixture.cards[0].data.ConnectionStatus, 1);
  assert.equal(fixture.wizardOpens(), 0);
});

test('KAFKA-40: an incomplete SSL to SASL update stops before editing the form', async () => {
  const fixture = kafkaFixture({ protocol: 2, password: '' }, {
    doneDisabled: draft => draft.protocol === 1 && !draft.username && !draft.password,
  });
  const receipt = await fixture.run('update', { settings: { protocol: 'SASL_PLAINTEXT' } });
  assert.deepEqual({
    status: receipt.status, code: receipt.error?.code, trace: receipt.trace,
    effectPossible: receipt.effect_possible, cleanupComplete: receipt.cleanup_complete,
    fieldEdits: fixture.fieldEdits, disabledDoneProtocols: [...fixture.disabledDoneProtocols],
    submissions: fixture.submissions, saveClicks: fixture.saveClicks(), inScenario: fixture.inScenario(),
    storedProtocol: fixture.stored().protocol,
  }, {
    status: 'NOT_APPLIED', code: 'KAFKA_SASL_INCOMPLETE', trace: [
      { event: 'kafka_primary_failure', stage: 'edit_settings' },
      { event: 'kafka_recovery_confirmed', stage: 'scenario' },
    ],
    effectPossible: false, cleanupComplete: true, fieldEdits: [], disabledDoneProtocols: [],
    submissions: [], saveClicks: 0, inScenario: true, storedProtocol: 2,
  });
});

test('E8004: return closes the owned Navigator left open over the reached module', async () => {
  const fixture = kafkaFixture({ protocol: 2, password: '' }, {
    returnFault: 'navigator-backdrop', navigatorClose: 'manual',
  });
  const receipt = await fixture.run('update', { settings: { protocol: 'SASL_PLAINTEXT' } });
  assert.deepEqual({
    status: receipt.status, code: receipt.error?.code, trace: receipt.trace,
    effectPossible: receipt.effect_possible, cleanupComplete: receipt.cleanup_complete,
    inScenario: fixture.inScenario(), inModule: fixture.inModule(),
    fieldEdits: fixture.fieldEdits, submissions: fixture.submissions, saves: fixture.saveClicks(),
    navigation: fixture.navigatorNavigation(), closes: fixture.navigatorCloses(),
    panelVisible: fixture.navigatorVisible(), masks: fixture.visibleMasks(), storedProtocol: fixture.stored().protocol,
  }, {
    status: 'NOT_APPLIED', code: 'KAFKA_SASL_INCOMPLETE', trace: [
      { event: 'kafka_primary_failure', stage: 'edit_settings' },
      ...navigatorTrace('poll', 'trial', 'recheck', 'wait_hidden'),
      { event: 'kafka_recovery_confirmed', stage: 'scenario' },
    ],
    effectPossible: false, cleanupComplete: true, inScenario: true, inModule: false,
    fieldEdits: [], submissions: [], saves: 0,
    navigation: { opens: 1, trials: 1, clicks: 1 }, closes: 1,
    panelVisible: false, masks: 0, storedProtocol: 2,
  });
  assert.equal(fixture.navigatorCloseTrials(), 1);
});

test('E8004: the Navigator auto-closes during the closing trial without another toggle', async () => {
  const fixture = kafkaFixture({ protocol: 2, password: '' }, {
    returnFault: 'navigator-backdrop', navigatorClose: 'auto-during-trial',
  });
  const receipt = await fixture.run('update', { settings: { protocol: 'SASL_PLAINTEXT' } });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_SASL_INCOMPLETE');
  assert.equal(receipt.effect_possible, false);
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
  assert.equal(fixture.navigatorCloseTrials(), 1);
  assert.equal(fixture.navigatorCloses(), 0);
  assert.equal(fixture.navigatorVisible(), false);
  assert.equal(fixture.inScenario(), true);
});

for (const [navigatorClose, { trials = 0, closes = 0, visible = true }] of [
  ['missed-module', {}], ['foreign-mask', {}], ['replaced-mask', {}], ['second-mask', {}], ['dialog', {}],
  ['changed-owner', { trials: 1 }], ['replaced-panel', { trials: 1 }], ['replaced-toggle', { trials: 1 }],
  ['blocked-during-trial', { trials: 1 }], ['obscured-toggle', { trials: 1 }],
  ['unknown', { trials: 1, closes: 1, visible: false }], ['unconfirmed', { trials: 1, closes: 1 }],
  ['lingering-mask', { trials: 1, closes: 1, visible: false }],
]) {
  test('E8004: return stays unconfirmed with Navigator close condition ' + navigatorClose, async () => {
    const fixture = kafkaFixture({ protocol: 2, password: '' }, {
      returnFault: 'navigator-backdrop', navigatorClose,
    });
    const receipt = await fixture.run('update', { settings: { protocol: 'SASL_PLAINTEXT' } });
    assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
    assert.equal(receipt.error.code, 'KAFKA_SASL_INCOMPLETE');
    assert.equal(receipt.effect_possible, true);
    assert.equal(receipt.cleanup_complete, false);
    assert.deepEqual(receipt.trace, [
      { event: 'kafka_primary_failure', stage: 'edit_settings' },
      ...navigatorTrace('poll', ...(trials ? ['trial', 'recheck'] : []),
        ...(['unconfirmed', 'lingering-mask'].includes(navigatorClose) ? ['wait_hidden'] : [])),
      { event: 'kafka_module_failure', stage: 'module_confirm' },
      { event: 'kafka_recovery_failure', stage: 'return_to_module' },
    ]);
    assert.deepEqual(fixture.navigatorNavigation(), { opens: 1, trials: 1, clicks: 1 });
    assert.equal(fixture.navigatorCloseTrials(), trials);
    assert.equal(fixture.navigatorCloses(), closes);
    assert.equal(fixture.navigatorVisible(), visible);
    assert.equal(fixture.inScenario(), false);
    assert.equal(fixture.gesturesAfterOwnerChange(), 0);
    assert.deepEqual(fixture.fieldEdits, []);
    assert.deepEqual(fixture.submissions, []);
    assert.equal(fixture.saveClicks(), 0);
  });
}

test('E8004: the already-open masked Navigator outside this operation blocks module routing', async () => {
  const fixture = kafkaFixture({ protocol: 2, password: '' }, {
    returnFault: 'navigator-backdrop', navigatorClose: 'already-open',
  });
  const receipt = await fixture.run('update', { settings: { protocol: 'SASL_PLAINTEXT' } });
  assert.equal(receipt.status, 'AMBIGUOUS', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_SASL_INCOMPLETE');
  assert.equal(receipt.cleanup_complete, false);
  assert.deepEqual(receipt.trace, [
    { event: 'kafka_primary_failure', stage: 'edit_settings' },
    { event: 'kafka_module_failure', stage: 'module_route' },
    { event: 'kafka_recovery_failure', stage: 'return_to_module' },
  ]);
  assert.deepEqual(fixture.navigatorNavigation(), { opens: 0, trials: 0, clicks: 0 });
  assert.deepEqual(fixture.returnNavigation(), { trials: 0, clicks: 0 });
  assert.equal(fixture.navigatorCloses(), 0);
  assert.equal(fixture.navigatorVisible(), true);
  assert.equal(fixture.inScenario(), false);
  assert.deepEqual(fixture.submissions, []);
  assert.equal(fixture.saveClicks(), 0);
});

test('KAFKA-40: a fresh SASL password without a username stops before editing the form', async t => {
  const env = 'LOGINOM_KAFKA_SECRET_COMMAND_FIXTURE';
  const original = process.env[env];
  process.env[env] = 'synthetic-command-fixture';
  t.after(() => {
    if (original === undefined) delete process.env[env];
    else process.env[env] = original;
  });

  const fixture = kafkaFixture({ protocol: 2, username: '', password: '' });
  const receipt = await fixture.run('update', {
    settings: { protocol: 'SASL_PLAINTEXT', password_ref: { env } },
  });
  assert.deepEqual({
    status: receipt.status, code: receipt.error?.code,
    effectPossible: receipt.effect_possible, cleanupComplete: receipt.cleanup_complete,
    fieldEdits: fixture.fieldEdits, disabledDoneProtocols: [...fixture.disabledDoneProtocols],
    submissions: fixture.submissions, saveClicks: fixture.saveClicks(), inScenario: fixture.inScenario(),
    storedProtocol: fixture.stored().protocol,
  }, {
    status: 'NOT_APPLIED', code: 'KAFKA_SASL_INCOMPLETE', effectPossible: false, cleanupComplete: true,
    fieldEdits: [], disabledDoneProtocols: [], submissions: [], saveClicks: 0, inScenario: true, storedProtocol: 2,
  });

  const usernameCases = [['', {}], ['test-user', { username: '' }], ['test-user', { username: '  ' }]];
  for (const protocol of [1, 3]) {
    for (const action of ['update', 'test', 'connect']) {
      for (const [initialUsername, patch] of usernameCases) {
        const fixture = kafkaFixture({ protocol, username: initialUsername });
        const receipt = await fixture.run(action, { settings: { ...patch, comment: 'trial', password_ref: { env } } });
        assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
        assert.equal(receipt.error.code, 'KAFKA_SASL_INCOMPLETE');
        assert.equal(receipt.effect_possible, false);
        assert.equal(receipt.cleanup_complete, true);
        assert.deepEqual(fixture.fieldEdits, []);
        assert.deepEqual(fixture.submissions, []);
        assert.equal(fixture.saveClicks(), 0);
        assert.equal(fixture.stored().username, initialUsername);
        assert.equal(fixture.inScenario(), true);
      }
    }
  }
});

test('both explicit and inherited SASL need a fresh password before update, test or connect', async () => {
  for (const [mode, protocol] of [[1, 'SASL_PLAINTEXT'], [3, 'SASL_SSL']]) {
    const inherited = kafkaFixture({ protocol: mode, username: 'test-user' });
    const explicit = kafkaFixture({ protocol: 2, username: 'test-user' });
    for (const action of ['update', 'test', 'connect']) {
      for (const [fixture, patch] of [[inherited, {}], [explicit, { protocol }]]) {
        const receipt = await fixture.run(action, { settings: { ...patch, comment: 'trial' } });
        assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
        assert.equal(receipt.error.code, 'KAFKA_SASL_INCOMPLETE');
        assert.equal(receipt.effect_possible, false);
        assert.equal(receipt.cleanup_complete, true);
        assert.deepEqual(fixture.fieldEdits, []);
        assert.deepEqual(fixture.submissions, []);
        assert.equal(fixture.stored().comment, '');
        assert.equal(fixture.inScenario(), true);
      }
    }
  }
});

test('blocked properties take precedence over a missing SASL password', async () => {
  const fixture = kafkaFixture({ protocol: 3, username: 'test-user',
    properties: [{ Name: 'security.protocol', Value: 'SASL_SSL' }] });
  for (const action of ['update', 'test', 'connect']) {
    const receipt = await fixture.run(action, { settings: { comment: 'trial' } });
    assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
    assert.equal(receipt.error.code, 'KAFKA_PROPERTY_BLOCKED');
    assert.equal(receipt.effect_possible, false);
    assert.equal(receipt.cleanup_complete, true);
  }
  assert.deepEqual(fixture.fieldEdits, []);
  assert.deepEqual(fixture.submissions, []);
  assert.equal(fixture.inScenario(), true);
});

test('clearing only the SASL password can apply after switching to SSL', async () => {
  const fixture = kafkaFixture({ protocol: 3, username: 'test-user', password: 'stored-sasl-fixture',
    key_password: 'stored-key-fixture' });
  const result = await fixture.run('update', { settings: { protocol: 'SSL', clear_password: true } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(fixture.stored().protocol, 2);
  assert.equal(fixture.stored().password, '');
  assert.equal(fixture.stored().key_password, 'stored-key-fixture');
  assert.doesNotMatch(JSON.stringify(result), /stored-(?:sasl|key)-fixture/);
});

test('each indirect password reaches its own enabled editor and stays out of receipts', async t => {
  const saslRef = 'LOGINOM_KAFKA_SECRET_SASL_FIXTURE';
  const keyRef = 'LOGINOM_KAFKA_SECRET_KEY_FIXTURE';
  const previous = [process.env[saslRef], process.env[keyRef]];
  process.env[saslRef] = 'synthetic-sasl-fixture';
  process.env[keyRef] = 'synthetic-key-fixture';
  t.after(() => {
    for (const [index, name] of [saslRef, keyRef].entries()) {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    }
  });
  const fixture = kafkaFixture({ protocol: 3, username: 'test-user' });
  const receipt = await fixture.run('update', { settings: {
    password_ref: { env: saslRef }, key_password_ref: { env: keyRef },
  } });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.equal(fixture.stored().password, 'synthetic-sasl-fixture');
  assert.equal(fixture.stored().key_password, 'synthetic-key-fixture');
  assert.doesNotMatch(JSON.stringify([receipt, fixture.journal]), /synthetic-(?:sasl|key)-fixture|LOGINOM_KAFKA_SECRET_/);

  const cancelled = await fixture.run('cancel', { settings: { username: 'trial-user' } });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.equal(fixture.stored().username, 'test-user');
  assert.deepEqual(fixture.submissions, ['apply']);
});

test('a fresh SASL password works with a confirmed or explicit username in each wizard command', async t => {
  const env = 'LOGINOM_KAFKA_SECRET_COMMAND_FIXTURE';
  const original = process.env[env];
  process.env[env] = 'synthetic-command-fixture';
  t.after(() => {
    if (original === undefined) delete process.env[env];
    else process.env[env] = original;
  });

  for (const protocol of [1, 3]) {
    for (const [action, command] of [['update', 'apply'], ['test', 'test'], ['connect', 'connect']]) {
      for (const [initialUsername, patch] of [['test-user', {}], ['', { username: 'explicit-user' }]]) {
        const fixture = kafkaFixture({ protocol, username: initialUsername });
        const receipt = await fixture.run(action, { settings: { ...patch, password_ref: { env } } });
        assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
        assert.deepEqual(fixture.fieldEdits, [...Object.keys(patch), 'password']);
        assert.deepEqual(fixture.submissions, [command]);
        assert.equal(fixture.saveClicks(), 0);
        assert.equal(fixture.inScenario(), true);
      }
    }
  }

  const blockedButton = kafkaFixture({ protocol: 3, username: 'test-user' }, { doneDisabled: () => true });
  const receipt = await blockedButton.run('update', { settings: { password_ref: { env } } });
  assert.equal(receipt.status, 'NOT_APPLIED', JSON.stringify(receipt));
  assert.equal(receipt.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(receipt.effect_possible, false);
  assert.equal(receipt.cleanup_complete, true);
  assert.deepEqual(blockedButton.fieldEdits, ['password']);
  assert.deepEqual([...blockedButton.disabledDoneProtocols], [3]);
  assert.deepEqual(blockedButton.submissions, []);
  assert.equal(blockedButton.inScenario(), true);
});

test('read and cancel still work with SASL and no fresh password', async () => {
  const fixture = kafkaFixture({ protocol: 3, username: 'test-user' });
  assert.equal((await fixture.run('read')).status, 'SUCCEEDED');
  const cancelled = await fixture.run('cancel', { settings: { comment: 'trial' } });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.deepEqual(fixture.fieldEdits, ['comment']);
  assert.deepEqual(fixture.submissions, []);
  assert.equal(fixture.stored().comment, '');
  assert.equal(fixture.inScenario(), true);
});

test('applies property edits, moves and deletes by current row identity and hides the values', async () => {
  const fixture = kafkaFixture({ properties: [{ Name: 'client.id', Value: 'old-fixture-id' },
    { Name: 'socket.timeout.ms', Value: '2000' }] });
  const result = await fixture.run('update', { properties: [
    { action: 'move', index: 1, direction: 'up' },
    { action: 'edit', index: 0, name: 'request.timeout.ms', value: '8000' },
    { action: 'delete', index: 1 },
    { action: 'add', name: 'client.id', value: 'new-fixture-id' },
  ] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.property_count, 2);
  assert.deepEqual(fixture.stored().properties, [
    { Name: 'request.timeout.ms', Value: '8000' }, { Name: 'client.id', Value: 'new-fixture-id' },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /old-fixture-id|new-fixture-id|8000/);
});

test('Escape discards the edited property cell and the confirmed clear removes all rows', async () => {
  const fixture = kafkaFixture({ properties: [{ Name: 'client.id', Value: 'old-fixture-id' }] });
  const cancelled = await fixture.run('cancel', { properties: [
    { action: 'edit', index: 0, name: 'client.id', value: 'trial-fixture-id', discard: true },
  ] });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.deepEqual(fixture.stored().properties, [{ Name: 'client.id', Value: 'old-fixture-id' }]);
  const cleared = await fixture.run('update', { properties: [{ action: 'clear', confirm: true }] });
  assert.equal(cleared.status, 'SUCCEEDED', JSON.stringify(cleared));
  assert.equal(cleared.output.settings.property_count, 0);
  assert.deepEqual(fixture.propertyGestures, ['clear-yes']);
});

test('table deletion applies to the selected rows through both toolbar and context menu', async () => {
  const fixture = kafkaFixture({ properties: [1, 2, 3, 4].map(number => ({ Name: 'client.id', Value: String(number) })) });
  const result = await fixture.run('update', { properties: [
    { action: 'delete_selected', selection: 'control', indices: [1, 3], via: 'toolbar' },
    { action: 'delete', index: 0, via: 'menu' },
  ] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(fixture.stored().properties, [{ Name: 'client.id', Value: '3' }]);
});

const kafkaProperties = [
  { Name: 'client.id', Value: 'fixture-client' },
  { Name: 'socket.timeout.ms', Value: '2000' },
  { Name: 'request.timeout.ms', Value: '8000' },
];
const moveEditDeleteProperties = { properties: [
  { action: 'move', index: 1, direction: 'up' },
  { action: 'edit', index: 1, name: 'request.timeout.ms', value: '9000' },
  { action: 'delete', index: 2, via: 'cell' },
] };

test('KAFKA-29 edits the moved property grid when cell suffixes repeat across rows', async () => {
  const fixture = kafkaFixture({ properties: kafkaProperties }, { propertyCellSuffixesAfterMove: [0, 0, 2] });
  const result = await fixture.run('update', moveEditDeleteProperties);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(fixture.stored().properties, [
    kafkaProperties[1], { Name: 'request.timeout.ms', Value: '9000' },
  ]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

test('KAFKA-29 updates moved properties with repeated data-tid and no cell ids', async () => {
  const properties = [kafkaProperties[0], kafkaProperties[1], { Name: 'ssl.ca.location', Value: 'fixture-ca.pem' }];
  const fixture = kafkaFixture({ properties }, {
    propertyCellSuffixesAfterMove: [0, 0, 2], propertyCellsWithoutId: true,
  });
  const result = await fixture.run('update', moveEditDeleteProperties);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(fixture.stored().properties, [
    properties[1], { Name: 'request.timeout.ms', Value: '9000' },
  ]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

test('KAFKA-29 deletes only the target row when its delete cell shares a data-tid and has no id', async () => {
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    propertyCellSuffixesAfterMove: [0, 0, 2], propertyCellsWithoutId: true,
  });
  const result = await fixture.run('update', { properties: [
    { action: 'move', index: 1, direction: 'up' },
    { action: 'delete', index: 1, via: 'cell' },
  ] });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(fixture.stored().properties, [kafkaProperties[1], kafkaProperties[2]]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

for (const [propertyRowFault, propertyCellsWithoutId] of [
  ['duplicate name cell', false], ['foreign record', false],
  ['missing row id', true], ['duplicate name cell', true], ['foreign record', true],
]) {
  const cellIds = propertyCellsWithoutId ? 'without cell ids' : 'with cell ids';
  test('KAFKA-29 refuses a property edit after moving rows: ' + propertyRowFault + ' ' + cellIds, async () => {
    const fixture = kafkaFixture({ properties: kafkaProperties }, {
      propertyCellSuffixesAfterMove: [0, 0, 2], propertyCellsWithoutId, propertyRowFault,
    });
    const result = await fixture.run('update', moveEditDeleteProperties);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'KAFKA_EDIT_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(fixture.draftProperties(), [kafkaProperties[1], kafkaProperties[0], kafkaProperties[2]]);
    assert.deepEqual(fixture.stored().properties, kafkaProperties);
    assert.deepEqual(fixture.submissions, []);
    assert.equal(fixture.saveClicks(), 0);
  });
}

test('KAFKA-151 clears one or three properties through the row menu and «Удалить»', async t => {
  for (const count of [1, 3]) {
    await t.test(count + ' → 0', async () => {
      const fixture = kafkaFixture({ properties: kafkaProperties.slice(0, count) }, {
        propertyClearViaMenu: true, propertyClearCaption: 'Удалить',
      });
      const result = await fixture.run('update', { properties: [{ action: 'clear', confirm: true }] });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.settings.property_count, 0);
      assert.deepEqual(fixture.stored().properties, []);
      assert.deepEqual(fixture.propertyGestures, [{ row: 0, button: 'right' }, 'menu-clear', 'clear-yes']);
      assert.deepEqual(fixture.submissions, ['apply']);
      assert.equal(fixture.saveClicks(), 0);
    });
  }
});

test('KAFKA-151 cancels the clear dialog when the yes button has a foreign caption', async t => {
  for (const caption of ['OK', 'Нет']) {
    await t.test(caption, async () => {
      const properties = kafkaProperties.slice(0, 1);
      const fixture = kafkaFixture({ properties }, { propertyClearViaMenu: true, propertyClearCaption: caption });
      const result = await fixture.run('update', { properties: [{ action: 'clear', confirm: true }] });
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'KAFKA_EDIT_UNAVAILABLE');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(fixture.stored().properties, properties);
      assert.deepEqual(fixture.propertyGestures, [{ row: 0, button: 'right' }, 'menu-clear', 'clear-no']);
      assert.deepEqual(fixture.submissions, []);
      assert.equal(fixture.saveClicks(), 0);
    });
  }
});

const deleteOuterProperties = {
  properties: [{ action: 'delete_selected', selection: 'control', indices: [0, 2], via: 'toolbar' }],
};
const deleteOuterPropertyGestures = [
  { row: 0, modifiers: [] }, { row: 2, modifiers: ['ControlOrMeta'] }, { button: 'delete', indices: [0, 2] },
];

test('KAFKA-33 waits for a complete property grid after one toolbar deletion', async () => {
  let loadChecks = 0;
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: () => ({ isLoading: () => ++loadChecks === 1 }),
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.ok(loadChecks > 1);
  assert.deepEqual(fixture.stored().properties, [kafkaProperties[1]]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

test('KAFKA-33 waits for a missing selection model and never confirms an unknown selection', async () => {
  let selectionChecks = 0;
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    propertySelectionModel: () => { selectionChecks++; return null; },
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.ok(selectionChecks > 1, 'a missing model must time out instead of throwing on the first read');
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures.slice(0, 2));
  assert.deepEqual(fixture.submissions, []);
  assert.deepEqual(fixture.stored().properties, kafkaProperties);
  assert.equal(fixture.saveClicks(), 0);
});

const stalePropertyTotal = {
  getProxy: () => ({ $className: 'bg.ext.CollectionProxy', enablePaging: false }),
  getTotalCount: () => 3,
};

test('KAFKA-33 accepts an unchanged middle pair when the local total stays at three', async () => {
  const counts = [];
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: rows => ({
      ...stalePropertyTotal,
      getTotalCount: () => {
        counts.push(rows.length);
        return 3;
      },
    }),
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.ok(counts.length > 1 && counts.every(count => count === 1));
  assert.deepEqual(fixture.stored().properties, [kafkaProperties[1]]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

const withoutPropertySource = rows => ({ items: rows, getSource: () => null });

test('KAFKA-33 accepts an unchanged middle pair from an unfiltered local store without a source', async () => {
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: (rows, previousRows) => {
      assert.equal(previousRows.length, 3);
      assert.equal(rows.length, 1);
      assert.equal(rows[0], previousRows[1]);
      assert.deepEqual(rows[0].pair, kafkaProperties[1]);
      return {
        ...stalePropertyTotal,
        isFiltered: () => false,
        getData: () => withoutPropertySource(rows),
      };
    },
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.settings.property_count, 1);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(fixture.stored().properties, [kafkaProperties[1]]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

async function assertPropertyDeletionRefused(fixture, properties = kafkaProperties) {
  const result = await fixture.run('update', deleteOuterProperties);
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(fixture.submissions, []);
  assert.deepEqual(fixture.stored().properties, properties);
  assert.equal(fixture.saveClicks(), 0);
}

test('KAFKA-33 refuses a replacement record even when its pair matches', async () => {
  await assertPropertyDeletionRefused(kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: rows => {
      rows[0] = { ...rows[0] };
      return stalePropertyTotal;
    },
  }));
});

test('KAFKA-33 accepts an unfiltered Memory store without a source collection', async () => {
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: rows => ({
      ...stalePropertyTotal,
      getProxy: () => ({ $className: 'Ext.data.proxy.Memory' }),
      getData: () => ({ items: rows }),
    }),
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(fixture.stored().properties, [kafkaProperties[1]]);
  assert.deepEqual(fixture.submissions, ['apply']);
  assert.equal(fixture.saveClicks(), 0);
});

test('KAFKA-33 refuses a changed value on the original middle record', async () => {
  await assertPropertyDeletionRefused(kafkaFixture({ properties: kafkaProperties }, {
    afterPropertyDelete: rows => {
      rows[0].pair.Value = 'unexpected-fixture-value';
      return stalePropertyTotal;
    },
  }));
});

test('KAFKA-33 refuses a stale 3/1 total without a complete local collection', async t => {
  const cases = {
    'still loading': () => ({ isLoading: () => true }),
    'not loaded': () => ({ isLoaded: () => false }),
    'incomplete': () => ({ complete: false }),
    'no recorded load': () => ({ loadCount: 0 }),
    'remote filter': () => ({ getRemoteFilter: () => true }),
    'paging': () => ({ getProxy: () => ({ $className: 'bg.ext.CollectionProxy', enablePaging: true }) }),
    'buffered': () => ({ isBufferedStore: true }),
    'unknown proxy': () => ({ getProxy: () => ({}) }),
    'filtered CollectionProxy without a source': rows => ({
      getData: () => withoutPropertySource(rows),
      isFiltered: () => true,
    }),
    'unknown filter state without a source': rows => ({
      getData: () => withoutPropertySource(rows),
      isFiltered: () => undefined,
    }),
    'different range record with the same pair': rows => ({
      getData: () => withoutPropertySource(rows),
      getRange: () => [{ ...rows[0] }],
    }),
    'unknown store class': rows => ({
      getData: () => withoutPropertySource(rows),
      $className: 'Ext.data.AbstractStore',
    }),
    'existing source without items': rows => ({
      getData: () => ({ items: rows, getSource: () => ({}) }),
    }),
    'filtered Memory without a source': rows => ({
      getProxy: () => ({ $className: 'Ext.data.proxy.Memory' }),
      getData: () => ({ items: rows }),
      isFiltered: () => true,
    }),
    'filtered collection with a larger source': rows => ({
      getData: () => ({ items: rows, getSource: () => ({ items: [...rows, {}] }) }),
      isFiltered: () => true,
    }),
    'different source record with the same pair': rows => ({
      getData: () => ({ items: rows, getSource: () => ({ items: [{ ...rows[0] }] }) }),
    }),
  };
  for (const [name, overrides] of Object.entries(cases)) {
    await t.test(name, async () => {
      await assertPropertyDeletionRefused(kafkaFixture({ properties: kafkaProperties }, {
        afterPropertyDelete: rows => ({ ...stalePropertyTotal, ...overrides(rows) }),
      }));
    });
  }
});

test('KAFKA-33 refuses the same range records in a different order', async () => {
  const properties = [...kafkaProperties, { Name: 'message.timeout.ms', Value: '5000' }];
  await assertPropertyDeletionRefused(kafkaFixture({ properties }, {
    afterPropertyDelete: rows => ({
      ...stalePropertyTotal,
      getTotalCount: () => properties.length,
      getData: () => withoutPropertySource(rows),
      getRange: () => rows.slice().reverse(),
    }),
  }), properties);
});

test('KAFKA-33 refuses to delete when only one of the requested rows is selected', async () => {
  const fixture = kafkaFixture({ properties: kafkaProperties }, {
    propertySelectionModel: getSelection => ({ getSelection: () => getSelection().slice(0, 1) }),
  });
  const result = await fixture.run('update', deleteOuterProperties);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_EDIT_UNAVAILABLE');
  assert.deepEqual(fixture.propertyGestures, deleteOuterPropertyGestures.slice(0, 2));
  assert.deepEqual(fixture.submissions, []);
  assert.deepEqual(fixture.stored().properties, kafkaProperties);
  assert.equal(fixture.saveClicks(), 0);
});

test('each SSL picker commits its own file and supports trial cancellation', async () => {
  const fixture = kafkaFixture({ protocol: 2, key_path: '/test-fixtures/previous.key' });
  const result = await fixture.run('update', { settings: {
    select_files: true, cert_path: '/test-fixtures/new.pem', key_path: '/test-fixtures/new.key',
  } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(fixture.stored().cert_path, '/test-fixtures/new.pem');
  assert.equal(fixture.stored().key_path, '/test-fixtures/new.key');
  assert.doesNotMatch(JSON.stringify(result), /test-fixtures/);
  const cancelled = await fixture.run('cancel', { settings: {
    select_files: true, cancel_file_selection: true, cert_path: '/test-fixtures/trial.pem',
  } });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.equal(fixture.stored().cert_path, '/test-fixtures/new.pem');
  assert.equal(fixture.stored().key_path, '/test-fixtures/new.key');
});

test('existing conflicting properties prevent test even with PLAINTEXT in the editor', async () => {
  const fixture = kafkaFixture({ properties: [{ Name: 'security.protocol', Value: 'SASL_PLAINTEXT' },
    { Name: 'sasl.password', Value: 'private-surface-fixture' }] });
  const read = await fixture.run('read');
  assert.equal(read.status, 'SUCCEEDED');
  assert.equal(read.output.settings.blocked_properties, true);
  assert.doesNotMatch(JSON.stringify(read), /private-surface-fixture|SASL_PLAINTEXT/);
  const tested = await fixture.run('test');
  assert.equal(tested.status, 'NOT_APPLIED', JSON.stringify(tested));
  assert.equal(tested.error.code, 'KAFKA_PROPERTY_BLOCKED');
  assert.deepEqual(fixture.submissions, []);
});

for (const [name, initialStatus, wizardConnectResult] of [
  ['KAFKA-53 / E8007 wizard connect confirms a fresh 0 to 3 rejection', 0, 'silent'],
  ['wizard connect confirms a 3 to 0 to 3 rejection after reading the intermediate status', 3, 'retry-error'],
]) {
  test(name, async () => {
    const fixture = kafkaFixture({}, { initialStatus, wizardConnectResult });
    const settings = { brokers: 'next-kafka.example.invalid:9092', comment: 'Kafka trial' };
    const receipt = await fixture.run('connect', { settings });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
    assert.partialDeepStrictEqual(receipt.output, {
      status: 'error', settings_applied: true, connected: false, diagnostic: 'KAFKA_STUDIO_REJECTED',
      package_saved: false,
    });
    if (wizardConnectResult === 'retry-error') {
      const connection_id = request.connection_id.replace(/[{}]/g, '');
      assert.partialDeepStrictEqual(fixture.retryRows[0], { connection_id, status: 'untested' });
      assert.partialDeepStrictEqual(fixture.retryRows.at(-1), { connection_id, status: 'error' });
    }
    assert.partialDeepStrictEqual(fixture.stored(), settings);
    assert.equal(fixture.wizardOpens(), 2);
    assert.equal(fixture.resultOkClicks(), 0);
    assert.deepEqual(fixture.submissions, ['connect']);
    assert.equal(fixture.inScenario(), true);
    assert.equal(fixture.saveClicks(), 0);
  });
}

for (const [name, args, wizardConnectResult, diagnostic, resultOkClicks] of [
  ['silent', {}, 'silent', 'KAFKA_STUDIO_REJECTED', 0],
  ['fresh ErrorMsg', { scope: 'wizard' }, undefined, 'KAFKA_TRANSPORT_ERROR', 1],
]) {
  test('KAFKA-53 wizard connect reports a ' + name + ' rejection after verification resets the row', async () => {
    const fixture = kafkaFixture({}, { wizardConnectResult, statusAfterVerification: 0 });
    const settings = { comment: 'Kafka trial' };
    const receipt = await fixture.run('connect', { ...args, settings });
    const browserReceipt = fixture.browserReceipt();

    assert.equal(fixture.statusBeforeVerification(), 3);
    assert.equal(fixture.cards[0].data.ConnectionStatus, 0);
    assert.partialDeepStrictEqual(fixture.stored(), settings);
    assert.equal(fixture.wizardOpens(), 2);
    assert.deepEqual(fixture.submissions, ['connect']);
    assert.equal(fixture.resultOkClicks(), resultOkClicks);
    assert.equal(fixture.saveClicks(), 0);
    assert.equal(browserReceipt.status, 'SUCCEEDED', JSON.stringify(browserReceipt));
    assert.partialDeepStrictEqual(browserReceipt.output, {
      connection_id: request.connection_id.slice(1, -1),
      status: 'untested', connected: false, settings_applied: true,
      diagnostic, package_saved: false,
    });
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify({ receipt, journalPhase: fixture.journal.at(-1)?.phase }));
    assert.deepEqual(receipt, browserReceipt);
  });
}

test('wizard connect treats an unchanged error without busy or a dialog as unconfirmed', async () => {
  const fixture = kafkaFixture({}, { initialStatus: 3, wizardConnectResult: 'silent' });
  const result = await fixture.run('connect', { settings: { comment: 'Kafka trial' } });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'KAFKA_UNCONFIRMED');
  assert.equal(fixture.networkElapsed(), 45_000);
  assert.equal(fixture.cards[0].data.ConnectionStatus, 3);
  assert.equal(fixture.wizardOpens(), 1);
  assert.equal(fixture.resultOkClicks(), 0);
  assert.deepEqual(fixture.submissions, ['connect']);
  assert.equal(fixture.saveClicks(), 0);
});

test('connection attempt reports applied fields and a current transport failure separately', async () => {
  const fixture = kafkaFixture();
  const receipt = await fixture.run('connect', { settings: { comment: 'Kafka trial' } });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.partialDeepStrictEqual(receipt.output, {
    status: 'error', settings_applied: true, connected: false, diagnostic: 'KAFKA_TRANSPORT_ERROR',
    package_saved: false,
  });
  assert.equal(fixture.stored().comment, 'Kafka trial');
  assert.deepEqual(fixture.submissions, ['connect']);
});

test('wizard connect waits for late ErrorMsg while the row stays in error', async () => {
  const fixture = kafkaFixture({}, { initialStatus: 3, wizardConnectResult: 'late-dialog', resultDelay: 500 });
  const result = await fixture.run('connect', { settings: { comment: 'Kafka trial' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.diagnostic, 'KAFKA_TRANSPORT_ERROR');
  assert.equal(fixture.resultOkClicks(), 1);
  assert.equal(fixture.wizardOpensAtNetworkResult(), 1);
  assert.deepEqual(fixture.submissions, ['connect']);
});

test('wizard connect leaves a late active connection running even when deactivation is allowed', async () => {
  const fixture = kafkaFixture({}, { initialStatus: 3, wizardConnectResult: 'late-on', resultDelay: 500 });
  const result = await fixture.run('connect', { allow_deactivate: true, settings: { comment: 'Kafka trial' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, {
    status: 'on', connected: true, settings_applied: true, package_saved: false,
  });
  assert.equal(result.output.deactivated_for_edit, undefined);
  assert.equal(fixture.cards[0].data.ConnectionStatus, 1);
  assert.equal(fixture.wizardOpens(), 1);
  assert.equal(fixture.deactivations(), 0);
  assert.equal(fixture.resultOkClicks(), 0);
  assert.deepEqual(fixture.submissions, ['connect']);
});

test('the result and subsequent quiet list share one network deadline', async () => {
  for (const [wizardConnectResult, resultDelay, status] of [
    ['error-then-dialog', 240, 'SUCCEEDED'], ['late-dialog', 42_000, 'AMBIGUOUS'],
  ]) {
    const fixture = kafkaFixture({}, { wizardConnectResult, resultDelay, resultMaskMs: 6000 });
    const result = await fixture.run('connect', { settings: { comment: 'Kafka trial' } });
    assert.equal(result.status, status, JSON.stringify(result));
    assert.equal(fixture.resultOkClicks(), 1);
    if (status === 'AMBIGUOUS') {
      assert.equal(result.cleanup_complete, false);
      assert.equal(fixture.networkElapsed(), 45_000);
    }
  }
});

test('wizard connect accepts a matching active row and refuses unproven error rows', async t => {
  for (const outcome of ['on', 'foreign-dialog', 'unmatched']) await t.test(outcome, async () => {
    const fixture = kafkaFixture({}, { wizardConnectResult: outcome });
    const result = await fixture.run('connect', { settings: { comment: 'Kafka trial' } });
    assert.equal(result.status, outcome === 'on' ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result));
    if (outcome === 'on') {
      assert.equal(result.output.connected, true);
      assert.equal(result.output.diagnostic, undefined);
    } else {
      assert.equal(result.error.code, 'KAFKA_UNCONFIRMED');
      assert.equal(fixture.wizardOpens(), 1);
    }
    assert.equal(fixture.resultOkClicks(), 0);
    assert.deepEqual(fixture.submissions, ['connect']);
    assert.equal(fixture.saveClicks(), 0);
  });
});

test('unknown outcome of a Kafka result OK never sends a second answer', async () => {
  const fixture = kafkaFixture({}, { loseResultAnswer: true });
  const result = await fixture.run('connect');
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.equal(fixture.resultOkClicks(), 1);
  assert.deepEqual(fixture.submissions, ['connect']);
});

test('wizard submission refuses a changed draft at arm', async t => {
  for (const action of ['update', 'test', 'connect']) {
    await t.test(action, async () => {
      const fixture = kafkaFixture({}, { beforeArm: () => ({ comment: 'different draft' }) });
      const result = await fixture.run(action, { settings: { comment: 'verified draft' } });
      assert.deepEqual(fixture.submissions, []);
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(fixture.stored().comment, '');
      assert.equal(result.cleanup_complete, true);
      assert.equal(fixture.saveClicks(), 0);
    });
  }
});

test('list submission refuses a changed Kafka row when locating or arming the control', async t => {
  for (const action of ['test', 'connect']) {
    for (const changeListRowAt of ['selector', 'arm']) {
      await t.test(action + ' / ' + changeListRowAt, async () => {
        const fixture = kafkaFixture({}, {
          changeListRowAt, listNetworkResult: { finalStatus: 3, dialog: true },
        });
        const result = await fixture.run(action, { scope: 'list' });
        assert.deepEqual(fixture.submissions, []);
        assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
        assert.equal(fixture.listNetworkTrials(), Number(changeListRowAt === 'arm'));
        assert.equal(result.cleanup_complete, true);
        assert.equal(fixture.saveClicks(), 0);
      });
    }
  }
});

test('list submission refuses a store replaced while resolving the target GUID', async () => {
  const fixture = kafkaFixture({}, {
    replaceListStoreOnArm: true, listNetworkResult: { finalStatus: 2, dialog: 'pass' },
  });
  const result = await fixture.run('test', { scope: 'list' });
  assert.deepEqual(fixture.submissions, []);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(fixture.listNetworkTrials(), 1);
  assert.equal(result.cleanup_complete, true);
});

test('list network commands distinguish new results from unchanged status', async t => {
  const cases = [
    { action: 'connect', initialStatus: 2, finalStatus: 1, status: 'on' },
    { action: 'connect', initialStatus: 2, finalStatus: 3, status: 'error', diagnostic: 'KAFKA_STUDIO_REJECTED' },
    { action: 'connect', initialStatus: 3, finalStatus: 3, busy: true, status: 'error', diagnostic: 'KAFKA_STUDIO_REJECTED' },
    { action: 'connect', initialStatus: 3, finalStatus: 3, dialog: true, status: 'error', diagnostic: 'KAFKA_TRANSPORT_ERROR' },
    { action: 'connect', initialStatus: 3, finalStatus: 3 },
    { action: 'connect', initialStatus: 3, finalStatus: 3, busy: true, foreign: true },
    { action: 'test', initialStatus: 2, finalStatus: 2, busy: true },
    { action: 'test', initialStatus: 2, finalStatus: 2, dialog: 'pass', status: 'off' },
    { action: 'test', initialStatus: 2, finalStatus: 3, dialog: true, status: 'error', diagnostic: 'KAFKA_TRANSPORT_ERROR' },
  ];
  for (const scenario of cases) await t.test(JSON.stringify(scenario), async () => {
    const { action, initialStatus, status, diagnostic, dialog } = scenario;
    const fixture = kafkaFixture({}, { initialStatus, listNetworkResult: scenario });
    const result = await fixture.run(action, { scope: 'list' });
    assert.equal(result.status, status ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result));
    if (status) {
      assert.equal(result.output.status, status);
      assert.equal(result.output.diagnostic, diagnostic);
      assert.equal(result.output.settings_applied, false);
      if (action === 'test') assert.equal(result.output.test_passed, !diagnostic);
    } else {
      assert.equal(result.trace[0].stage, 'list_' + action);
    }
    assert.equal(fixture.resultOkClicks(), dialog ? 1 : 0);
    assert.deepEqual(fixture.submissions, ['list-' + action]);
    assert.equal(fixture.saveClicks(), 0);
  });
});

test('list test confirms a dialog result while the matching card stays untested', async t => {
  for (const dialog of ['pass', 'error']) {
    await t.test(dialog, async () => {
      const fixture = kafkaFixture({}, { listNetworkResult: { finalStatus: 0, dialog } });
      const result = await fixture.run('test', { scope: 'list' });
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.partialDeepStrictEqual(result.output, {
        status: 'untested', test_passed: dialog === 'pass', settings_applied: false,
      });
      assert.equal(fixture.resultOkClicks(), 1);
      assert.deepEqual(fixture.submissions, ['list-test']);
      assert.equal(fixture.saveClicks(), 0);
    });
  }
});

test('listConnect validation requires error when a diagnostic is present', async () => {
  const fixture = kafkaFixture({}, { listNetworkResult: { finalStatus: 3 } });
  const result = await fixture.run('connect', { scope: 'list' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, {
    status: 'error', diagnostic: 'KAFKA_STUDIO_REJECTED', connected: false, settings_applied: false,
  });
  assert.deepEqual(fixture.submissions, ['list-connect']);
  const operation = { browserTask: { parameters: { ...request, action: 'connect', scope: 'list' } } };
  assert.throws(() => kafka().validateReceipt(operation, {
    ...result, output: { ...result.output, status: 'untested' },
  }), /Kafka receipt differs from admitted action/);
});

test('disconnect refuses an active row that reappears after list confirmation', async () => {
  for (const reactivates of [false, true]) {
    const fixture = kafkaFixture({}, { initialStatus: 1, listNetworkResult: { finalStatus: 2, reactivates } });
    const result = await fixture.run('disconnect');
    assert.equal(result.status, reactivates ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
    if (!reactivates) assert.equal(result.output.connected, false);
    assert.deepEqual(fixture.submissions, ['list-connect']);
    assert.equal(fixture.saveClicks(), 0);
  }
  assert.throws(() => kafka().validateReceipt(
    { browserTask: { parameters: { ...request, action: 'disconnect' } } },
    { status: 'SUCCEEDED', output: { ...request, connection_id: request.connection_id.slice(1, -1),
      action: 'disconnect', status: 'on', connected: true, settings_applied: false } },
  ), /differs from admitted action/);
});

test('declining close keeps the settings draft before an explicit discard', async () => {
  const fixture = kafkaFixture({}, { closeConfirm: true });
  const result = await fixture.run('cancel', { close_decision: 'keep_then_discard', settings: { comment: 'trial' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.kept_open, true);
  assert.equal(result.output.settings.comment_set, false);
  assert.equal(fixture.stored().comment, '');
});

for (const action of ['cancel', 'test']) {
  test('wizard ' + action + ' verifies discarded settings when the original error resets', async () => {
    const fixture = kafkaFixture({}, { initialStatus: 3, statusAfterVerification: 0 });
    const result = await fixture.run(action, { settings: { comment: 'temporary edit' } });
    assert.equal(fixture.statusBeforeVerification(), 3);
    assert.equal(fixture.cards[0].data.ConnectionStatus, 0);
    assert.equal(fixture.stored().comment, '');
    assert.equal(fixture.wizardOpens(), 2);
    assert.deepEqual(fixture.submissions, action === 'test' ? ['test'] : []);
    assert.equal(fixture.resultOkClicks(), action === 'test' ? 1 : 0);
    assert.equal(fixture.saveClicks(), 0);
    assert.equal(fixture.inScenario(), true);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output, {
      status: 'untested', connected: false, settings_applied: false, package_saved: false,
      settings: { comment_set: false },
    });
    if (action === 'test') assert.partialDeepStrictEqual(result.output, {
      test_passed: false, diagnostic: 'KAFKA_TRANSPORT_ERROR', tested_settings: { comment_set: true },
    });
  });
}

test('wizard cancel and test reject other changes during verification', async t => {
  for (const action of ['cancel', 'test']) {
    for (const [initialStatus, statusAfterVerification] of [[3, 1], [3, 2], [0, 3], [2, 0]]) {
      await t.test(action + ': ' + initialStatus + ' to ' + statusAfterVerification, async () => {
        const fixture = kafkaFixture({}, { initialStatus, statusAfterVerification });
        const result = await fixture.run(action, { settings: { comment: 'temporary edit' } });
        assert.equal(fixture.statusBeforeVerification(), initialStatus);
        assert.equal(fixture.cards[0].data.ConnectionStatus, statusAfterVerification);
        assert.equal(result.status, action === 'cancel' ? 'NOT_APPLIED' : 'AMBIGUOUS', JSON.stringify(result));
        assert.equal(result.error.code, action === 'cancel' ? 'KAFKA_EDIT_UNAVAILABLE' : 'KAFKA_UNCONFIRMED');
        assert.equal(result.cleanup_complete, true);
        assert.equal(fixture.stored().comment, '');
        assert.deepEqual(fixture.submissions, action === 'test' ? ['test'] : []);
        assert.equal(fixture.saveClicks(), 0);
      });
    }
  }
});

test('wizard status verification preserves applying and deactivation exceptions', async () => {
  const update = kafkaFixture({}, { initialStatus: 3, statusAfterVerification: 2 });
  const applied = await update.run('update', { settings: { comment: 'applied edit' } });
  assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied));
  assert.partialDeepStrictEqual(applied.output, { status: 'off', settings_applied: true });
  assert.equal(update.stored().comment, 'applied edit');
  assert.equal(update.saveClicks(), 0);

  for (const statusAfterVerification of [0, 1]) {
    const cancel = kafkaFixture({}, { initialStatus: 1, statusAfterVerification });
    const result = await cancel.run('cancel', { allow_deactivate: true, settings: { comment: 'discarded edit' } });
    assert.equal(cancel.deactivations(), 1);
    assert.equal(cancel.stored().comment, '');
    assert.equal(cancel.saveClicks(), 0);
    if (statusAfterVerification === 0) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.partialDeepStrictEqual(result.output, {
        status: 'untested', deactivated_for_edit: true, settings_applied: false,
      });
    } else {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.error.code, 'KAFKA_UNCONFIRMED');
    }
  }
});

test('wizard test waits for its own reply and discards the temporary edit', async () => {
  const fixture = kafkaFixture();
  const receipt = await fixture.run('test', { settings: { comment: 'temporary edit' } });
  assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
  assert.partialDeepStrictEqual(receipt.output, {
    status: 'untested', settings_applied: false, connected: false, test_passed: false,
    diagnostic: 'KAFKA_TRANSPORT_ERROR', package_saved: false,
    settings: { comment_set: false }, tested_settings: { comment_set: true },
  });
  assert.equal(fixture.stored().comment, '');
  assert.deepEqual(fixture.submissions, ['test']);
});

function kafkaFixture(initial = {}, {
  active = false, closeConfirm = false, closeMaskMs = 0, delayCatalog = false, empty = false, listEntryMaskMs = 0,
  catalogLeaf, interruptVendorTrial = false, loseCloseAnswer = false, navigatorClose, navigatorFault, hiddenNavigatorFault,
  navigatorTrialMask, reopenProtocol, replaceOwner, returnFault, returnTrialMaskMs = 0,
  doneDisabled = () => false, afterPropertyDelete,
  propertyClearViaMenu = false, propertyClearCaption = 'Да',
  propertySelectionModel = getSelection => ({ getSelection }),
  propertyCellSuffixesAfterMove, propertyCellsWithoutId = false, propertyRowFault,
  initialStatus = active ? 1 : 0, wizardConnectResult, listNetworkResult, loseResultAnswer = false,
  resultDelay = 240, resultMaskMs = 0, statusAfterVerification, beforeArm, changeListRowAt, replaceListStoreOnArm,
} = {}) {
  const f = createStudioFixture();
  const { controller, workflow, pkg, document, globals, components, WindowManager, main } = f;
  const workflowRef = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  workflowRef.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = workflowRef.prefix;
  const listTid = prefix + ';ConnectionsViewWizard';
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const innerTid = wizardTid + ';KafkaConnectionWizard';
  const connections = {};
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;

  const handlers = new Map(), inputs = new Map(), keyHandlers = new Map(), submissions = [], journal = [];
  const fieldEdits = [], disabledDoneProtocols = new Set(), propertyGestures = [], retryRows = [];
  const add = (root, tid, options = {}) => f.addElement(root, 'div', { tid, ...options });
  const control = (root, tid, text, click, ext = {}) => {
    const el = add(root, tid, { text, ext });
    handlers.set(el, click);
    return el;
  };
  const cmp = el => components.get(el.id);
  const view = dom => ({ FView: { el: { dom } } });
  const moduleRoot = add(document.body, 'module');
  const listRoot = add(document.body, listTid);
  const scenario = controller.FController;
  scenario.FDiagram = {};
  class ConnectionsViewWizard {}
  let tick = Date.now(), opId = 0, selected, wizard, draft, pending, listMaskUntil = 0, vendorDoubleClicks = 0;
  let closeYesClicks = 0, wizardOpens = 0, deactivations = 0, resultOkClicks = 0, readsAfterListNetwork = 0;
  let resultDue, resultMask, releaseResultAt, networkStarted, wizardOpensAtNetworkResult;
  let statusBeforeVerification, browserReceipt, listNetworkTrials = 0;
  let ownerChanged = false, gesturesAfterOwnerChange = 0;
  let returnTrials = 0, returnClicks = 0, navigatorClicks = 0, returnMaskObserved = false;
  let dismissNavigator, navigatorOpenTrials = 0, navigatorCloses = 0, navigatorCloseTrials = 0;
  let navigatorRowTrials = 0, navigatorRowClicks = 0, navigatorBrowserRowClicks = 0, vendorDrags = 0, saveClicks = 0;
  let navigatorMaskTrialStarted;
  const navigatorRecords = new Map();
  const cards = [];
  function newCard(guid, settings = {}, status = 0) {
    const stored = {
      brokers: '', label_mode: true, title: 'Kafka', comment: '',
      protocol: 0, mechanism: 0, username: '', cert_path: '', key_path: '', properties: [],
      password: String.fromCharCode(27).repeat(8), key_password: String.fromCharCode(27).repeat(8),
      ...settings,
    };
    const data = {
      Data: { Guid: guid, ParentNode: connections, FConnectionNode: {} },
      Group: 'Kafka', IconCls: 'bg-vendor-icon-kafkaconnection', ConnectionStatus: status,
      Title: stored.title, ConnectionPath: stored.brokers, LongDesc: stored.comment, GeneratedTitle: stored.label_mode,
      ConnectionConfig: { secret: 'private-surface-fixture' },
    };
    const record = { data, stored };
    record.el = control(drop, listTid + ';tile;' + guid, data.Title, () => { selected = record; });
    cards.push(record);
    return record;
  }
  const drop = add(listRoot, listTid + ';cntTile;ListView');
  const existing = !empty && newCard(request.connection_id, {
    brokers: 'kafka.example.invalid:9092', label_mode: false, title: 'Kafka trial', ...initial,
  }, initialStatus);
  const treeTid = listTid + ';pnlConnectionsTree';
  const branchTid = treeTid + ';headercontainer;text_Источники_данных>Веб-сервисы';
  let expanded = catalogLeaf !== 'collapsed' && catalogLeaf !== 'trial';
  let leafReady = !catalogLeaf, catalogRead = false, expanderClicks = 0;
  const branch = { isExpanded: () => expanded };
  const branchStore = { isLoading: () => false };
  const tree = add(listRoot, treeTid, { ext: {
    getStore: () => branchStore,
    getView: () => ({ getRecord: row => row === branchRow ? branch : null }),
  } });
  const branchRow = f.addElement(tree, 'tr', { text: 'Другие' });
  const vendor = control(tree, branchTid + '>Kafka;TreeText',
    'Kafka', () => { selected = newCard('22222222-2222-4222-8222-222222222222'); });
  const updateCatalog = () => {
    branchRow.setAttribute('aria-expanded', expanded);
    if (expanded) branchRow.classList.add('x-grid-tree-node-expanded');
    else branchRow.classList.remove('x-grid-tree-node-expanded');
    vendor.style.display = tree.style.display !== 'none' && expanded && leafReady ? '' : 'none';
  };
  const expander = control(branchRow, branchTid + ';TreeExpander', '', () => {
    expanderClicks++;
    expanded = !expanded;
    leafReady = true;
    updateCatalog();
  });
  let showVendors;
  if (delayCatalog) {
    tree.style.display = 'none';
    showVendors = control(listRoot, listTid + ';tbrActions;btnShowVendors', 'Источники данных', () => {
      tree.style.display = '';
      updateCatalog();
    });
    showVendors.classList.add('x-btn-disabled');
  }
  updateCatalog();
  const list = Object.assign(new ConnectionsViewWizard(), view(listRoot), {
    Items: { pnlConnectionsTree: cmp(tree) },
    Store: { ...f.makeStore(cards), getCount: () => cards.length, getTotalCount: () => cards.length,
      getRange: () => cards, getData: () => f.makeStore(cards).getData() },
    ListView: { getNode: record => record.el, getRecord: el => cards.find(record => record.el === el) },
  });
  const error = {};
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  globals.Ext.Msg = { cfg: {} };
  globals.bg.ext = {
    GetStoreSource: store => store,
    GetSelectedGridRecords: () => selected ? [selected] : [],
    errormessage: { ErrorMsg: { FInstance: error } },
  };

  function move(node, model) {
    controller.Node.data.node = node;
    controller.FController = model;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
    if (['navigator-row', 'navigator-backdrop', 'crumb-before-open', 'navigator-overflow',
      'entry-and-return-overflow'].includes(returnFault)) {
      crumb.style.display = node === connections || (node === workflow && returnFault === 'entry-and-return-overflow')
        ? 'none' : '';
    }
  }
  const enterModule = () => move(module, view(moduleRoot));
  const crumbTid = prefix + ';cnrNaviMode;b.s_module';
  const addCrumb = id => control(document.body, crumbTid, 'Module', enterModule,
    { id, _node: { data: { node: module } } });
  const crumb = addCrumb();
  for (const name of ['btnSavePackage', 'btnSaveAsPackage']) {
    control(document.body, 'MF;MainMenuForm;' + name, name, () => { saveClicks++; });
  }
  const navigatorTid = 'MF;cntMain;tlbMainToolbar;btnNavigator';
  const addBackdrop = () => add(document.body, null, { className: 'x-mask x-border-box', attrs: { role: 'presentation' } });
  let navigatorPanel, navigatorBackdrop, autoHideNavigator, navigatorAfterTrial;
  let replaceNavigatorBackdrop, replaceNavigatorRow, addDuplicateNavigatorRow;
  function showNavigator() {
    let backdrop = (returnFault === 'navigator-backdrop' &&
      !['late-own-mask', 'mask-after-row-click', 'unpressed-without-mask'].includes(navigatorFault)) ||
      navigatorFault === 'replaced-mask-after-trial' ? addBackdrop() : null;
    navigatorBackdrop = backdrop;
    if (navigatorFault === 'second-mask') addBackdrop();
    if (navigatorFault === 'x-mask-msg' || navigatorFault === 'bg-mask-message') backdrop.classList.add(navigatorFault);
    const blockerClass = { window: 'x-window', dialog: 'bg-dialog', menu: 'x-menu' }[navigatorFault];
    if (blockerClass) add(document.body, null, { className: blockerClass });
    cmp(navigatorToggle).pressed = navigatorFault !== 'unpressed-without-mask';
    const panel = navigatorPanel = add(document.body, 'MF;MapTreeForm', {
      className: 'bg-maptree-panel x-layer x-tree-panel',
      ext: {
        $className: 'bg.app.view.MapTreeForm',
        zIndexManager: { mask: { dom: navigatorFault === 'foreign-mask' ? null : backdrop } },
      },
    });
    replaceNavigatorBackdrop = () => {
      backdrop?.remove();
      backdrop = navigatorBackdrop = addBackdrop();
      cmp(panel).zIndexManager.mask.dom = backdrop;
    };
    const tree = add(panel, 'MF;MapTreeForm;tree', { ext: {
      getRecord: item => navigatorRecords.get(item),
      findItemByChild: el => navigatorRecords.has(el) ? el : null,
    } });
    dismissNavigator = () => {
      panel.remove();
      backdrop?.remove();
      cmp(navigatorToggle).pressed = false;
      dismissNavigator = null;
    };
    autoHideNavigator = () => {
      panel.style.display = 'none';
      cmp(navigatorToggle).pressed = false;
      dismissNavigator = null;
      if (hiddenNavigatorFault === 'foreign-mask') {
        backdrop.remove();
        addBackdrop();
      }
      if (hiddenNavigatorFault === 'second-mask') addBackdrop();
      if (hiddenNavigatorFault === 'dialog') add(document.body, null, { className: 'x-window' });
      if (hiddenNavigatorFault === 'menu') add(document.body, null, { className: 'x-menu' });
      if (hiddenNavigatorFault === 'permanent-mask') return;
      pending = () => {
        backdrop.remove();
        if (hiddenNavigatorFault === 'replaced-panel') {
          const { $className, zIndexManager } = cmp(panel);
          panel.remove();
          add(document.body, 'MF;MapTreeForm', { ext: { $className, zIndexManager } }).style.display = 'none';
        }
        if (hiddenNavigatorFault === 'lost-owner') {
          main.FMapTree.FServerConnection.Session = null;
          ownerChanged = true;
        }
      };
    };
    const addRow = (path, node, id) => {
      const chooseRow = () => {
        if (!navigatorClose) dismissNavigator();
        if (navigatorClose === 'missed-module') return;
        enterModule();
        if (navigatorClose === 'auto-before-close-poll') autoHideNavigator();
        if (navigatorFault === 'mask-after-row-click') replaceNavigatorBackdrop();
        if (navigatorClose === 'foreign-mask') cmp(panel).zIndexManager.mask.dom = null;
        if (navigatorClose === 'replaced-mask') {
          backdrop.remove();
          backdrop = addBackdrop();
          cmp(panel).zIndexManager.mask.dom = backdrop;
        }
        if (navigatorClose === 'second-mask') addBackdrop();
        if (navigatorClose === 'dialog') add(document.body, null, { className: 'x-window' });
        if (navigatorFault === 'unknown-row-click') throw Error('synthetic browser exception after the row click');
      };
      const row = control(tree, 'MF;MapTreeForm;colNavigation_Сервер>Пакеты>' + path + ';TreeText', 'Module', chooseRow, { id });
      row.rect = { x: 400, y: 20, width: 120, height: 28 };
      row.click = () => {
        navigatorBrowserRowClicks++;
        navigatorRowClicks++;
        assert.ok(!listMaskUntil, 'The connections list must be ready before clicking the Navigator row');
        if (ownerChanged) gesturesAfterOwnerChange++;
        chooseRow();
      };
      if (navigatorFault === 'disabled-row') row.disabled = true;
      navigatorRecords.set(row, { data: { node } });
      return row;
    };
    if (returnFault !== 'navigator-row') {
      const row = addRow('Module', navigatorFault === 'foreign-module' ? { ParentNode: pkg } : module);
      replaceNavigatorRow = () => {
        row.remove();
        addRow('Module', module, row.id);
      };
      addDuplicateNavigatorRow = () => addRow('Other>Module', module);
      if (navigatorFault === 'ambiguous-rows') addDuplicateNavigatorRow();
    }
  }
  function toggleNavigator() {
    if (!dismissNavigator) {
      navigatorClicks++;
      assert.ok(!listMaskUntil, 'The connections list must be ready before opening the Navigator');
      showNavigator();
      if (navigatorFault === 'unknown-open-click') throw Error('synthetic browser exception after opening');
      return;
    }
    navigatorCloses++;
    if (navigatorClose === 'unconfirmed') return;
    dismissNavigator();
    if (navigatorClose === 'lingering-mask') addBackdrop();
    if (navigatorClose === 'unknown') throw Error('synthetic browser exception after closing');
  }
  const navigatorToggle = control(document.body, navigatorTid, 'Navigator', toggleNavigator, { pressed: false });
  navigatorToggle.click = toggleNavigator;
  navigatorToggle.rect = { x: 200, y: 20, width: 120, height: 28 };
  function maskListFor(ms) {
    listRoot.classList.add('bg-mask-message');
    listMaskUntil = tick + ms;
  }
  function maskNavigatorTrial(phase, timeout) {
    if (navigatorTrialMask?.phase !== phase) return;
    const { ms, fault } = navigatorTrialMask;
    navigatorMaskTrialStarted = tick;
    // Spend part of the original deadline inside the trial itself.
    if (fault === 'permanent') tick += Math.min(240, timeout);
    maskListFor(ms);
    if (fault === 'reveal-crumb') pending = () => { crumb.style.display = ''; };
    if (fault === 'changed-owner') {
      pending = () => {
        main.FMapTree.FServerConnection.Session = {};
        ownerChanged = true;
      };
    }
    if (fault === 'same-selector-element') {
      if (phase === 'row') replaceNavigatorRow();
      else {
        const { id, rect } = navigatorToggle;
        navigatorToggle.remove();
        const replacement = control(document.body, navigatorTid, 'Navigator', toggleNavigator, { id, pressed: false });
        replacement.rect = rect;
        replacement.click = toggleNavigator;
      }
    }
    if (fault === 'foreign-mask') addBackdrop();
    if (fault === 'dialog' || fault === 'menu') {
      add(document.body, null, { className: fault === 'dialog' ? 'bg-dialog' : 'x-menu' });
    }
  }
  control(moduleRoot, prefix + ';ListView;headercontainer;title_0', 'Подключения', () => {
    move(connections, list);
    if (showVendors) pending = () => showVendors.classList.remove('x-btn-disabled');
    if (listEntryMaskMs) {
      maskListFor(listEntryMaskMs);
      vendor.style.display = 'none';
    }
  });
  control(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Scenario', () => move(workflow, scenario));
  control(listRoot, listTid + ';tbrActions;btnConfigConnection', 'Настроить', () => {
    if (selected.data.ConnectionStatus !== 1) return open();
    const { dialog, mask, yesButton } = f.showCloseConfirm(null, { message: 'Настройка узла приведет к его деактивации.' });
    const normal = cmp(dialog);
    globals.Ext.Msg = normal;
    normal.cfg = {};
    WindowManager.front = normal;
    handlers.set(yesButton, () => {
      deactivations++;
      selected.data.ConnectionStatus = 2;
      dialog.remove();
      mask.remove();
      WindowManager.front = null;
      open();
    });
  });

  function showResult(mask, passed = false) {
    const dialog = f.showErrorDialog(passed ? 'Тестирование соединения прошло успешно'
      : 'Не удалось подключится к кластеру Kafka. private-surface-fixture');
    const box = cmp(dialog);
    box.cfg = passed ? { title: 'Тестирование соединения' } : {};
    if (passed) {
      globals.Ext.Msg = box;
      box.msg = { el: { dom: add(dialog, 'msgbox;cnt;cnt', { text: 'Тестирование соединения прошло успешно' }) } };
    } else {
      error.FMessageBox = box;
    }
    WindowManager.front = box;
    control(dialog, 'msgbox;tlb;ok', 'OK', () => {
      resultOkClicks++;
      if (loseResultAnswer) throw Error('synthetic result click failure');
      dialog.remove();
      if (resultMaskMs) {
        resultMask = mask ?? add(document.body, null, { className: 'x-mask-msg' });
        releaseResultAt = tick + resultMaskMs;
      } else {
        mask?.remove();
      }
      WindowManager.front = null;
    });
  }

  function listNetwork(action) {
    submissions.push('list-' + action);
    const { finalStatus, busy, dialog, foreign } = listNetworkResult;
    const finish = mask => {
      selected.data.ConnectionStatus = finalStatus;
      if (dialog) showResult(mask, dialog === 'pass');
      else mask?.remove();
    };
    if (busy) {
      const mask = add(document.body, null, { className: 'x-mask-msg' });
      const unrelated = foreign && f.showErrorDialog();
      pending = () => {
        if (unrelated) unrelated.remove();
        finish(mask);
      };
    } else {
      finish();
    }
  }
  control(listRoot, listTid + ';tbrActions;btnConnect', 'Подключить', () => listNetwork('connect'));
  control(listRoot, listTid + ';tbrActions;btnTestConnection', 'Тестировать', () => listNetwork('test'));

  function close() {
    if (wizardOpens === 2 && statusAfterVerification !== undefined) selected.data.ConnectionStatus = statusAfterVerification;
    wizard.remove();
    wizard = null;
    move(connections, list);
  }
  function submit(action) {
    submissions.push(action);
    if (action !== 'test') {
      selected.stored = structuredClone(draft);
      Object.assign(selected.data, { Title: draft.title, ConnectionPath: draft.brokers, LongDesc: draft.comment,
        GeneratedTitle: draft.label_mode });
      close();
    }
    if (action === 'apply') return;
    if (action === 'connect' && wizardConnectResult) {
      networkStarted = tick;
      if (['late-dialog', 'late-on', 'retry-error', 'error-then-dialog'].includes(wizardConnectResult)) {
        if (wizardConnectResult === 'retry-error') selected.data.ConnectionStatus = 0;
        if (wizardConnectResult === 'error-then-dialog') selected.data.ConnectionStatus = 3;
        resultDue = tick + resultDelay;
        return;
      }
      selected.data.ConnectionStatus = wizardConnectResult === 'on' ? 1 : 3;
      if (wizardConnectResult === 'unmatched') selected.data.LongDesc = 'different';
      if (wizardConnectResult === 'foreign-dialog') {
        const dialog = f.showErrorDialog('Не удалось подключится к кластеру Kafka');
        control(dialog, 'msgbox;tlb;ok', 'OK', () => { resultOkClicks++; });
      }
      return;
    }
    const mask = add(document.body, null, { className: 'x-mask-msg' });
    pending = () => {
      if (action === 'connect') selected.data.ConnectionStatus = 3;
      showResult(mask);
    };
  }
  function open() {
    wizardOpens++;
    if (wizardOpens === 2) statusBeforeVerification = selected.data.ConnectionStatus;
    draft = structuredClone(selected.stored);
    if (reopenProtocol !== undefined && submissions.includes('apply')) draft.protocol = reopenProtocol;
    wizard = f.addWizard(wizardTid);
    wizard.classList.add('bg-mask-message');
    const inner = add(wizard, innerTid);
    move({ ParentNode: selected.data.Data }, { ...view(wizard), FModelNode: selected.data.Data.FConnectionNode });
    const fields = {
      brokers: 'edtServer;ValueControl', label_mode: 'cbxConnectionTitleMode', title: 'fldLabel', comment: 'fldDescription',
      protocol: 'AuthForm;pedSecurityProtocol;ValueControl', mechanism: 'AuthForm;pedSaslMechanism;ValueControl',
      username: 'AuthForm;pedUsername;ValueControl', password: 'AuthForm;pedPassword;ValueControl',
      cert_path: 'AuthForm;pedSSLCert;ValueControl', key_path: 'AuthForm;pedSSLKey;ValueControl',
      key_password: 'AuthForm;pedSSLKeyPassword;ValueControl',
    };
    for (const [name, field] of Object.entries(fields)) {
      const fieldTid = innerTid + ';' + field;
      const fieldEl = add(inner, fieldTid, { ext: { getValue: () => draft[name] } });
      if (name === 'password') Object.defineProperty(cmp(fieldEl), 'disabled', {
        get: () => ![1, 3].includes(draft.protocol),
      });
      if (name === 'protocol' || name === 'label_mode') {
        control(fieldEl, fieldTid + ';trg_picker', '', () => {
          const picker = add(document.body, fieldTid + ';picker');
          const choicesForField = name === 'protocol' ? [0, 1, 2, 3] : [true, false];
          const records = choicesForField.map(value => ({ get: () => value }));
          const choices = records.map((record, i) => control(picker, fieldTid + ';picker;' + i, String(i), () => {
            fieldEdits.push(name);
            draft[name] = record.get();
            cmp(fieldEl).isExpanded = false;
            picker.remove();
          }));
          Object.assign(cmp(fieldEl), {
            isExpanded: true,
            getPicker: () => ({ el: { dom: picker }, getNode: record => choices[records.indexOf(record)] }),
            getStore: () => ({ getRange: () => records }),
          });
        });
      }
      if (['cert_path', 'key_path'].includes(name)) {
        control(fieldEl, fieldTid + ';trg_picker', 'Выбрать', () => {
          const file = add(document.body, 'OpenDialogForm', {
            className: 'x-window', ext: { $className: 'bg.filedialog.view.OpenDialogForm', modal: true },
          });
          WindowManager.front = cmp(file);
          const editor = add(file, 'OpenDialogForm;edtFileName', { ext: {} });
          const input = f.addElement(editor, 'input', { tid: 'OpenDialogForm;edtFileName;input' });
          cmp(editor).inputEl = { dom: input };
          let candidate;
          inputs.set(input, value => { candidate = value; });
          function dismiss() {
            file.remove();
            WindowManager.front = null;
          }
          control(file, 'OpenDialogForm;btnOpen', 'Открыть', () => { draft[name] = candidate; dismiss(); });
          control(file, 'OpenDialogForm;btnCancel', 'Отмена', dismiss);
        });
      }
      const input = f.addElement(fieldEl, 'input', { tid: fieldTid + ';input',
        attrs: { type: name.includes('password') ? 'password' : 'text' } });
      Object.defineProperty(input, 'value', { get: () => draft[name] });
      cmp(fieldEl).inputEl = { dom: input };
      inputs.set(input, value => { fieldEdits.push(name); draft[name] = value; });
    }
    const gridTid = innerTid + ';ParametersList';
    const records = draft.properties.map(pair => ({ get: name => pair[name], pair }));
    const nodes = new Map();
    const store = {
      ...f.makeStore(records),
      $className: 'Ext.data.Store',
      getCount: () => records.length,
      getTotalCount: () => records.length,
      getRange: () => records.slice(),
      getData: () => ({ items: records, getSource: () => ({ items: records }) }),
    };
    let selectedProperties = [], foreignPropertyRow;
    const grid = add(inner, gridTid + ';grdParams', {
      ext: {
        getStore: () => store,
        getView: () => ({
          getNode: record => nodes.get(record),
          getRecord: el => el === foreignPropertyRow ? records[0] : records.find(record => nodes.get(record) === el),
        }),
        getSelectionModel: () => propertySelectionModel(() => selectedProperties),
      },
    });
    function deleteSelected(toolbar = false) {
      if (toolbar) {
        propertyGestures.push({ button: 'delete', indices: selectedProperties.map(record => records.indexOf(record)) });
      }
      const previousRecords = records.slice();
      records.splice(0, records.length, ...records.filter(record => !selectedProperties.includes(record)));
      selectedProperties = [];
      if (toolbar) Object.assign(store, afterPropertyDelete?.(records, previousRecords));
      updateGrid();
    }
    function updateGrid(cellSuffixes = []) {
      draft.properties = records.map(record => record.pair);
      for (const element of nodes.values()) element.remove();
      nodes.clear();
      foreignPropertyRow = undefined;
      for (const [index, record] of records.entries()) {
        const fault = cellSuffixes.length && index === 1 ? propertyRowFault : undefined;
        const row = control(grid, gridTid + ';row_' + index, '', options => {
          if (options?.button === 'right') {
            const menu = add(document.body, 'mn', { className: 'x-menu' });
            if (propertyClearViaMenu) {
              propertyGestures.push({ row: index, button: 'right' });
              control(menu, 'mn;btnDeleteAll', 'Удалить все...', () => {
                propertyGestures.push('menu-clear');
                menu.remove();
                showClearConfirm();
              });
              return;
            }
            assert.ok(selectedProperties.includes(record));
            control(menu, 'mn;btnDelete', 'Удалить', () => { menu.remove(); deleteSelected(); });
          } else {
            const modifiers = [...(options?.modifiers ?? [])];
            propertyGestures.push({ row: index, modifiers });
            if (modifiers.includes('ControlOrMeta')) selectedProperties.push(record);
            else selectedProperties = [record];
          }
        }, fault === 'missing row id' ? null : {});
        nodes.set(record, row);
        if (fault === 'foreign record') foreignPropertyRow = row;
        const suffix = cellSuffixes[index] ?? index;
        const cellExt = propertyCellsWithoutId ? null : {};
        for (const column of ['Name', 'Value']) {
          const cell = control(row, gridTid + ';col' + column + '_' + suffix, '', () => {
            const editor = add(inner, null, { className: 'x-grid-editor' });
            const input = f.addElement(editor, 'input', { attrs: { type: 'text' }, ext: {} });
            let value;
            inputs.set(input, next => { value = next; });
            keyHandlers.set(input, key => {
              if (key === 'Enter') record.pair[column] = value;
              editor.remove();
            });
          }, cellExt);
          if (fault === 'duplicate name cell' && column === 'Name') {
            const duplicateSuffix = propertyCellsWithoutId ? suffix : 1;
            control(row, gridTid + ';colName_' + duplicateSuffix, '', handlers.get(cell), cellExt);
          }
        }
        control(row, gridTid + ';colDelete_' + suffix, '', () => {
          records.splice(index, 1);
          updateGrid();
        }, cellExt);
      }
    }
    control(inner, gridTid + ';btnAdd', 'Добавить', () => {
      const pair = { Name: 'param' + records.length, Value: '' };
      records.push({ get: name => pair[name], pair });
      updateGrid();
    });
    control(inner, gridTid + ';btnMoveUp', 'Выше', () => {
      const index = records.indexOf(selectedProperties[0]);
      records.splice(index - 1, 0, ...records.splice(index, 1));
      updateGrid(propertyCellSuffixesAfterMove);
    });
    control(inner, gridTid + ';btnDelete', 'Удалить', () => deleteSelected(true));
    function showClearConfirm() {
      const { dialog, mask, yesButton } = f.showCloseConfirm(wizard,
        { dualMask: false, message: 'Вы действительно хотите удалить все параметры?' });
      const box = cmp(dialog);
      box.cfg = { title: 'Удаление' };
      globals.Ext.Msg = box;
      yesButton.textContent = propertyClearCaption;
      function dismiss() {
        dialog.remove();
        mask.remove();
        WindowManager.front = null;
      }
      handlers.set(yesButton, () => {
        propertyGestures.push('clear-yes');
        dismiss();
        records.length = 0;
        selectedProperties = [];
        updateGrid();
      });
      control(dialog, 'msgbox;tlb;no', 'Нет', () => {
        propertyGestures.push('clear-no');
        dismiss();
      });
    }
    const clear = control(inner, gridTid + ';btnDeleteAll', 'Удалить все...', showClearConfirm);
    if (propertyClearViaMenu) clear.style.display = 'none';
    updateGrid();
    const done = control(wizard, wizardTid + ';btnDone', 'Готово', () => submit('apply'));
    Object.defineProperty(cmp(done), 'disabled', {
      get() {
        const disabled = doneDisabled(draft);
        if (disabled) disabledDoneProtocols.add(draft.protocol);
        return disabled;
      },
    });
    control(wizard, wizardTid + ';btnExecute', 'Подключить', () => submit('connect'));
    control(inner, innerTid + ';btnTestConnection', 'Тестировать', () => submit('test'));
    control(wizard, wizardTid + ';btnError', 'Подробнее...', () => assert.fail('Unexpected historical error lookup'));
    control(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      if (!closeConfirm) return close();
      const { dialog, mask, yesButton } = f.showCloseConfirm(wizard);
      const box = cmp(dialog);
      box.cfg = {};
      globals.Ext.Msg = box;
      function dismiss() {
        dialog.remove();
        mask.remove();
        WindowManager.front = null;
      }
      handlers.set(yesButton, () => {
        closeYesClicks++;
        if (loseCloseAnswer) throw Error('synthetic browser exception');
        dismiss();
        close();
        if (closeMaskMs) maskListFor(closeMaskMs);
      });
      control(dialog, 'msgbox;tlb;no', 'Нет', dismiss);
    });
  }
  move(workflow, scenario);

  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return {
        async evaluate(fn, arg) {
          const firstMaskedRoute = returnFault === 'quiet-between-routes' && !returnMaskObserved &&
            controller.Node.data.node === connections && submissions.includes('apply') &&
            (arg[0] === 'crumb' || arg[0] === 'moduleRoute');
          if (firstMaskedRoute) listRoot.classList.add('bg-mask-message');
          if (listNetworkResult?.reactivates && submissions.includes('list-connect') &&
              ['rows', 'networkRow'].includes(arg[0]) && ++readsAfterListNetwork === 3) {
            selected.data.ConnectionStatus = 1;
          }
          const firstCatalog = !catalogRead && catalogLeaf === 'between-reads' && ['vendor', 'catalog'].includes(arg[0]);
          if (firstCatalog) listRoot.classList.add('bg-mask-message');
          if (wizard && arg[0] === 'arm' && ['apply', 'test', 'connect'].includes(arg[1]) && beforeArm) {
            Object.assign(draft, beforeArm());
          }
          if (selected && controller.Node.data.node === connections &&
              ((changeListRowAt === 'selector' && ['listTest', 'listConnect'].includes(arg[0])) ||
              (changeListRowAt === 'arm' && arg[0] === 'arm' && ['test', 'connect'].includes(arg[1])))) {
            selected.data.LongDesc = 'changed list row';
          }
          if (replaceListStoreOnArm && arg[0] === 'arm' && arg[1] === 'test' && !wizard) {
            const data = selected.data.Data;
            const guid = data.Guid;
            Object.defineProperty(data, 'Guid', {
              configurable: true,
              get: () => Promise.resolve().then(() => {
                list.Store = { ...list.Store };
                Object.defineProperty(data, 'Guid', { value: guid, configurable: true });
                return guid;
              }),
            });
          }
          const result = await fn(dispatch, arg);
          if (firstCatalog) {
            catalogRead = leafReady = true;
            listRoot.classList.remove('bg-mask-message');
            updateCatalog();
          }
          if (wizardConnectResult === 'retry-error' && arg[0] === 'networkRow' && result) retryRows.push(result);
          if (firstMaskedRoute) {
            listRoot.classList.remove('bg-mask-message');
            returnMaskObserved = true;
          }
          if (!catalogRead && catalogLeaf === 'late' && ['vendor', 'catalog'].includes(arg[0])) {
            catalogRead = true;
            pending = () => {
              leafReady = true;
              updateCatalog();
            };
          }
          if (navigatorClose === 'auto-with-backdrop' && arg[0] === 'navigatorReturn' && arg[1].selector) {
            const masks = [...document.querySelectorAll('.x-mask')].filter(mask => mask.checkVisibility());
            navigatorAfterTrial = {
              inModule: controller.Node.data.node === module,
              hidden: !navigatorPanel.checkVisibility(),
              ownMask: masks.length === 1 && masks[0] === navigatorBackdrop &&
                cmp(navigatorPanel).zIndexManager.mask.dom === navigatorBackdrop,
            };
          }
          if (navigatorClose === 'already-open' && arg[0] === 'quiet' && result === true &&
              wizardOpens && !wizard && controller.Node.data.node === connections && !dismissNavigator) showNavigator();
          return structuredClone(result);
        },
        async dispose() {},
      };
    },
    async waitForTimeout(ms) {
      tick += ms;
      if (resultDue && tick >= resultDue) {
        resultDue = undefined;
        wizardOpensAtNetworkResult = wizardOpens;
        selected.data.ConnectionStatus = wizardConnectResult === 'late-on' ? 1 : 3;
        if (['late-dialog', 'error-then-dialog'].includes(wizardConnectResult)) showResult();
      }
      if (resultMask && tick >= releaseResultAt) {
        resultMask.remove();
        resultMask = undefined;
      }
      if (listMaskUntil && tick >= listMaskUntil) {
        listRoot.classList.remove('bg-mask-message');
        listMaskUntil = 0;
        if (listEntryMaskMs) vendor.style.display = '';
      }
      const run = pending;
      pending = null;
      run?.();
    },
    locator(selector) {
      selector = selector.replace(/:visible$/, '');
      const scoped = /^#(\S+) (\[data-tid=.+\])$/.exec(selector);
      let el;
      if (scoped) {
        const [, id, cellSelector] = scoped;
        const rows = document.querySelectorAll('[id=' + JSON.stringify(id) + ']');
        assert.equal(rows.length, 1, selector);
        const cells = rows[0].querySelectorAll(cellSelector).filter(cell => cell.checkVisibility());
        assert.equal(cells.length, 1, selector);
        [el] = cells;
      } else {
        el = selector.startsWith('#') ? components.get(selector.slice(1))?.el.dom : document.querySelectorAll(selector)[0];
      }
      assert.ok(el?.checkVisibility(), selector);
      const click = async options => {
        if (options.trial && /;tbrActions;btn(?:TestConnection|Connect)$/.test(el.getAttribute('data-tid'))) {
          listNetworkTrials++;
        }
        const isNavigatorRow = navigatorRecords.has(el);
        if (isNavigatorRow) {
          if (options.trial) {
            navigatorRowTrials++;
            maskNavigatorTrial('row', options.timeout);
            if (['late-own-mask', 'replaced-mask-after-trial'].includes(navigatorFault)) replaceNavigatorBackdrop();
            if (navigatorFault === 'same-selector-row') replaceNavigatorRow();
            if (navigatorFault === 'record-rebound') navigatorRecords.set(el, { data: { node: module } });
            if (navigatorFault === 'ambiguous-rows-after-trial') addDuplicateNavigatorRow();
            if (navigatorFault === 'foreign-mask-after-trial') addBackdrop();
            if (navigatorFault === 'obscured-row') add(document.body, null).rect = el.rect;
            if (navigatorFault === 'changed-list-view') controller.FController = Object.assign(new ConnectionsViewWizard(), list);
          } else navigatorRowClicks++;
        }
        if (el.getAttribute('data-tid') === crumbTid && controller.Node.data.node === connections) {
          if (options.trial) {
            returnTrials++;
            if (returnTrialMaskMs && returnTrials === 1) {
              maskListFor(returnTrialMaskMs);
              pending = () => {
                if (returnFault === 'screen') enterModule();
                if (returnFault === 'element' || returnFault === 'selector') {
                  crumb.remove();
                  addCrumb(returnFault === 'element' ? crumb.id : undefined);
                }
              };
            }
          } else {
            returnClicks++;
            assert.ok(!listMaskUntil, 'The connections list must be ready before a real return click');
            if (returnFault === 'unknown') {
              enterModule();
              throw Error('synthetic browser exception after click');
            }
            if (returnFault === 'unconfirmed') return;
          }
        }
        if (options.trial) {
          if (el === navigatorToggle && !dismissNavigator) {
            navigatorOpenTrials++;
            maskNavigatorTrial('open', options.timeout);
            if (returnFault === 'crumb-before-open') crumb.style.display = '';
          }
          if (el === navigatorToggle && dismissNavigator) {
            navigatorCloseTrials++;
            if (navigatorClose === 'auto-during-trial') dismissNavigator();
            if (navigatorClose === 'auto-with-backdrop') autoHideNavigator();
            if (navigatorClose === 'changed-owner') {
              main.FMapTree.FServerConnection.Session = {};
              ownerChanged = true;
            }
            if (navigatorClose === 'replaced-panel') {
              const { $className, zIndexManager } = cmp(navigatorPanel);
              navigatorPanel.remove();
              add(document.body, 'MF;MapTreeForm', { ext: { $className, zIndexManager } });
            }
            if (navigatorClose === 'replaced-toggle') {
              navigatorToggle.remove();
              const replacement = control(document.body, navigatorTid, 'Navigator', toggleNavigator, { pressed: true });
              replacement.click = toggleNavigator;
            }
            if (navigatorClose === 'blocked-during-trial') addBackdrop();
            if (navigatorClose === 'obscured-toggle') add(document.body, null).rect = navigatorToggle.rect;
          }
          if (el === expander && catalogLeaf === 'trial') {
            expanded = leafReady = true;
            updateCatalog();
          }
          if (el === vendor && interruptVendorTrial) {
            move(connections, view(listRoot));
            pending = () => move(connections, list);
            throw Error('synthetic browser exception');
          }
          if ((el === crumb || isNavigatorRow) && replaceOwner && controller.Node.data.node === connections) {
            if (replaceOwner === 'session') main.FMapTree.FServerConnection.Session = {};
            else main.Items.Workspace.getActiveTab = () => ({});
            ownerChanged = true;
          }
          return;
        }
        if (ownerChanged) gesturesAfterOwnerChange++;
        await handlers.get(el)(options);
      };
      const dblclick = async options => {
        if (!options.trial && el === vendor) vendorDoubleClicks++;
        await click(options);
      };
      return { click, dblclick, fill: async value => inputs.get(el)(value), async press(key) { keyHandlers.get(el)?.(key); }, element: el,
        async elementHandle() { return { click, element: el, async dispose() {} }; },
        async evaluate(fn, handle) { return fn(page.locator(selector).element, handle.element); },
        async dragTo(destination) {
          assert.equal(el, vendor);
          assert.equal(destination.element, drop);
          vendorDrags++;
          await handlers.get(el)();
          open();
        },
      };
    },
  };
  const runtime = createActionRuntime({
    ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, redactor: createRedactor(), onRecord: record => journal.push(record),
    async execute(code) {
      const result = await runInNewContext(code, { Date: globals.Date })(page);
      browserReceipt = structuredClone(result);
      return result;
    },
  });
  return { submissions, journal, cards, fieldEdits, disabledDoneProtocols, propertyGestures, retryRows,
    stored: () => existing.stored,
    draftProperties: () => draft.properties,
    wizardOpens: () => wizardOpens,
    statusBeforeVerification: () => statusBeforeVerification,
    browserReceipt: () => browserReceipt,
    deactivations: () => deactivations,
    wizardOpensAtNetworkResult: () => wizardOpensAtNetworkResult,
    vendorDoubleClicks: () => vendorDoubleClicks,
    expanderClicks: () => expanderClicks,
    closeYesClicks: () => closeYesClicks,
    resultOkClicks: () => resultOkClicks,
    listNetworkTrials: () => listNetworkTrials,
    networkElapsed: () => tick - networkStarted,
    gesturesAfterOwnerChange: () => gesturesAfterOwnerChange,
    returnNavigation: () => ({ trials: returnTrials, clicks: returnClicks }),
    navigatorClicks: () => navigatorClicks,
    navigatorCloses: () => navigatorCloses,
    navigatorOpenTrials: () => navigatorOpenTrials,
    navigatorMaskTrialElapsed: () => tick - navigatorMaskTrialStarted,
    navigatorBrowserRowClicks: () => navigatorBrowserRowClicks,
    navigatorCloseTrials: () => navigatorCloseTrials,
    navigatorAfterTrial: () => navigatorAfterTrial,
    navigatorVisible: () => [...document.querySelectorAll('[data-tid="MF;MapTreeForm"]')]
      .some(panel => panel.checkVisibility()),
    visibleMasks: () => [...document.querySelectorAll('.x-mask')].filter(mask => mask.checkVisibility()).length,
    inModule: () => controller.Node.data.node === module,
    navigatorNavigation: () => ({ opens: navigatorClicks, trials: navigatorRowTrials, clicks: navigatorRowClicks }),
    vendorDrags: () => vendorDrags,
    saveClicks: () => saveClicks,
    openSurfaces: () => document.querySelectorAll('[data-tid="' + wizardTid + '"],.x-window,.bg-dialog,.x-message-box').length,
    inScenario: () => controller.Node.data.node === workflow,
    run(action, args = {}) {
      const { connection_id, ...scope } = request;
      return runtime.runStudioOp(kafka(), { ...scope, operation_id: 'kafka-' + ++opId, action,
        ...(action === 'create' ? {} : { connection_id }), ...args });
    },
  };
}
