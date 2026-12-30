export async function runOdbc(page, task, runtime, poll, _evaluate, bind, bindWizard, bindDialogs, receipt, guid, spec) {
  const { action, document_id, workflow_id, connection_id, node_id } = task.parameters;
  let closing = false, deactivated = false, dsnOpened = false, awaitingReadback = false;
  let draftTarget;
  let handle, output, effect = false, pending = false, vendorOpened = false, branchOpened = false, failure = 'ODBC_WORKSPACE_UNAVAILABLE', restoring = false, clean = true;
  const send = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (step, ms = 4500) => poll(page, Math.min(Date.now() + ms, task.deadline - (restoring ? 0 : 8000)), step);
  const control = name => send('control', name);
  const click = async (name, method = 'click', arm) => {
    const selector = await wait(() => control(name));
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    await locator[method]({ ...options, trial: true });
    if (await control(name) !== selector) throw Error('ODBC_CONTROL_CHANGED');
    const armed = arm && await send('arm', arm);
    if (arm && !armed) fail('ODBC_CONTROL_CHANGED');
    if (['done', 'insert', 'test'].includes(arm) || armed?.deactivation) pending = true;
    if (arm === 'close') closing = true;
    if (arm === 'dsn') dsnOpened = true;
    await locator[method](options);
    return armed;
  };
  const at = where => wait(() => send('ready', where));
  const goModule = async () => {
    if (await control('crumb')) await click('crumb');
    else {
      if (await control('navigator')) await click('navigator');
      await click('navigatorRow');
    }
    await at('module');
  };
  const edit = async (name, value) => {
    const field = await wait(() => send('editControl', name));
    if (field.blocked) fail('ODBC_FIELD_LOCKED');
    if (field.current) return;
    if (field.mode === 'pick') {
      await click('labelPicker');
      await click('labelChoice');
    } else if (field.mode === 'check') await click(name);
    else {
      const locator = page.locator(field.selector);
      const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
      if ((await send('editControl', name))?.selector !== field.selector) fail('ODBC_FIELD_LOCKED');
      await locator.fill(String(value), options);
      await locator.press('Tab', options);
    }
    await wait(async () => (await send('editControl', name))?.current);
  };
  const fail = code => { throw Error(code); };
  const inventory = () => wait(() => send('inventory'));
  const restoreVendors = async () => {
    if (branchOpened) {
      await click('vendorExpand');
      branchOpened = false;
    }
    if (vendorOpened) {
      await click('vendorsToggle');
      vendorOpened = false;
    }
  };
  const create = async () => {
    const before = await wait(() => send('allIds'));
    if (before.length >= 200) fail('ODBC_VENDOR_UNAVAILABLE');
    if (!await control('vendor')) {
      if (!await control('vendorExpand')) {
        await click('vendorsToggle');
        vendorOpened = true;
      }
      const visibility = await wait(async () => await control('vendor') ? 'ready' : await control('vendorExpand'));
      if (visibility !== 'ready') {
        await click('vendorExpand');
        branchOpened = true;
      }
    }
    await click('vendor', 'dblclick', 'insert');
    const card = await wait(async () => {
      const after = await send('allIds');
      if (!after || after.length !== before.length + 1 || !before.every(id => after.includes(id))) return null;
      const added = after.find(id => !before.includes(id));
      return (await send('inventory'))?.find(row => row.connection_id === added && row.status === 'untested');
    });
    effect = true;
    pending = false;
    await restoreVendors();
    return card;
  };
  const closeDsn = async () => {
    const input = await control('dsnInput');
    if (input) await page.locator(input).press('Escape', { timeout: 2500 });
    await wait(() => send('dsnClosed'));
    dsnOpened = false;
  };
  const closeWizard = async () => {
    if (dsnOpened) await closeDsn();
    if (!closing) {
      await click('close', 'click', 'close');
      const transition = await wait(async () => await send('ready', 'list') ? 'list' : await control('closeYes'));
      if (transition !== 'list') await click('closeYes');
    }
    await at('list');
    closing = false;
  };
  const test = async (target, open) => {
    const list = task.parameters.scope === 'list';
    if (list) {
      await send('target', target.connection_id);
      await click('row');
    } else await open();
    await click(list ? 'listTest' : 'wizardTest', 'click', 'test');
    let result = await wait(() => send('testResult'), 56_000);
    const required = result.prompt;
    if (required) {
      await click('promptCancel');
      result = await wait(async () => {
        const value = await send('testResult');
        return value && !value.prompt && value;
      });
    }
    if (await control('testDetails')) {
      await click('testDetails');
      await send('markDetails');
      result = await wait(() => send('testResult'));
    }
    await click('testOK');
    await at(list ? 'list' : 'wizard');
    pending = false;
    effect = list;
    if (!list) await closeWizard();
    const card = (await inventory()).find(row => row.connection_id === target.connection_id);
    if (!await send('matchedCardStatus') || !card || card.active ||
        list && (result.category === null ? card.status !== 'off' : card.status !== 'error')) {
      fail('ODBC_READBACK_UNVERIFIED');
    }
    const category = required ? 'prompt_required' : result.category;
    return { card, test_passed: category === null,
      ...(category ? { test_category: category, test_hint: spec.testMessages[category] } : {}) };
  };
  const scenario = async () => {
    if (await send('where') === 'list') await goModule();
    if (await send('where') === 'module') await click('scenario', 'dblclick');
    await at('scenario');
  };
  const commonAction = async rows => {
    const target = rows.find(row => row.connection_id === connection_id);
    if (action !== 'inspect_references' && !target) fail('ODBC_CARD_NOT_FOUND');
    if (action === 'delete') {
      if (target.active) fail('ODBC_ACTIVE_CARD');
      await send('target', connection_id);
      if (await send('deleteScope') !== true) fail('ODBC_DEPENDENCIES_UNVERIFIED');
    }
    await scenario();
    const nodes = ['inspect_references', 'replace_reference'].includes(action) ? await wait(() => send('odbcNodes')) : [];
    if (action === 'replace_reference' && !nodes.includes(node_id)) fail('ODBC_REFERENCE_NOT_FOUND');
    pending = task.writable;
    const result = await runFamily(page);
    effect = result.effect_possible === true;
    clean = result.cleanup_complete === true;
    pending = result.status === 'AMBIGUOUS' || !clean;
    if (result.status !== 'SUCCEEDED') {
      const code = result.error?.code;
      if (code === 'CONNECTION_HAS_CONSUMERS') fail('ODBC_HAS_CONSUMERS');
      if (code === 'CONNECTION_CONSUMERS_UNVERIFIABLE') fail('ODBC_DEPENDENCIES_UNVERIFIED');
      fail('ODBC_COMMON_ACTION_REFUSED');
    }
    const data = result.output;
    const unsaved = data.package_saved === false ||
      action === 'add_reference' && !Object.hasOwn(data, 'package_saved');
    if (!unsaved || data.document_id !== document_id || data.workflow_id !== workflow_id) {
      fail('ODBC_READBACK_UNVERIFIED');
    }
    if (action === 'inspect_references') {
      return { references: data.references.filter(row => nodes.includes(row.node_id)).map(row => ({
        node_id: row.node_id, connection_id: row.source_connection_id, broken: row.broken, consumer_count: row.consumers.length,
      })) };
    }
    if (action === 'replace_reference') {
      if (data.target_connection_id !== connection_id || data.node_id !== node_id || !data.consumers_preserved) {
        fail('ODBC_READBACK_UNVERIFIED');
      }
      return { connection_id, node_id, consumers_preserved: true };
    }
    if (action === 'clone') {
      if (data.source_connection_id !== connection_id || !guid(data.connection_id) || data.connection_id === connection_id) {
        fail('ODBC_READBACK_UNVERIFIED');
      }
      await goModule();
      await click('connections', 'dblclick');
      const card = (await inventory()).find(row => row.connection_id === data.connection_id && row.status === 'untested');
      if (!card) fail('ODBC_READBACK_UNVERIFIED');
      return { card, connection_id: card.connection_id };
    }
    if (data.connection_id !== connection_id) fail('ODBC_READBACK_UNVERIFIED');
    if (action === 'delete') return { connection_id, deleted: data.deleted };
    if (action === 'add_reference') {
      if (!clean || !effect || result.phase !== 'verified' || data.action !== action ||
          !guid(data.node_id) || data.port !== 'Output_Connection-0') {
        fail('ODBC_READBACK_UNVERIFIED');
      }
      return { connection_id, node_id: data.node_id };
    }
    if (action === 'read_access' || action === 'set_access') return { connection_id, access_modifier: data.access_modifier };
    return { connection_id };
  };
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${bindWizard},${bindDialogs},${guid},${JSON.stringify(spec)})`);
    await at('scenario');
    await goModule();
    await click('connections', 'dblclick');
    await at('list');
    failure = 'ODBC_INVENTORY_UNVERIFIED';
    const rows = await inventory();
    if (action === 'list') output = { connections: rows };
    if (['read', 'create', 'update', 'cancel', 'test'].includes(action)) {
      let target = rows.find(row => row.connection_id === connection_id);
      if (action === 'create') {
        failure = 'ODBC_VENDOR_UNAVAILABLE';
        target = await create();
      }
      if (!target) fail('ODBC_CARD_NOT_FOUND');
      if (target.active && task.parameters.allow_deactivate !== true) fail('ODBC_ACTIVE_CARD');
      failure = 'ODBC_WIZARD_UNAVAILABLE';
      const open = async () => {
        await send('target', target.connection_id);
        await click('row');
        const opened = await click('configure', 'click', 'configure');
        if (opened.deactivation) {
          const transition = await wait(async () => await send('ready', 'wizard') ? 'wizard' : await control('deactivateYes'));
          if (transition !== 'wizard') await click('deactivateYes');
        }
        await at('wizard');
        if (opened.deactivation) {
          deactivated = effect = true;
          pending = false;
        }
        const settings = await wait(() => send('snapshot'));
        await wait(() => send('pathMatch'));
        return settings;
      };
      if (action === 'test') output = await test(target, open);
      else {
        let settings = await open();
        if (task.parameters.settings) {
          failure = 'ODBC_DRAFT_UNVERIFIED';
          await wait(() => send('baseline'));
          draftTarget = target;
          const patch = task.parameters.settings;
          const sessionOrder = patch.single_session === false
            ? ['busy_timeout', 'single_session', 'clear_pool']
            : ['single_session', 'clear_pool', 'busy_timeout'];
          const order = [...sessionOrder, 'connection_timeout',
            'connection_string', 'login', 'login_prompt', 'system_tables', 'quote_names', 'comment', 'label_mode', 'title'];
          for (const name of order) if (Object.hasOwn(patch, name)) await edit(name, patch[name]);
          const verified = await wait(() => send('draft'));
          if (verified.code) fail(verified.code);
          if (action === 'cancel') await closeWizard();
          else {
            await click('done', 'click', 'done');
            const transition = await wait(async () => await send('ready', 'list') ? 'list' : await control('emptyDone'));
            if (transition !== 'list') await click('emptyDone');
            await at('list');
            effect = true;
            pending = false;
          }
          draftTarget = null;
          awaitingReadback = true;
          failure = 'ODBC_READBACK_UNVERIFIED';
          settings = await open();
          await wait(() => send(action === 'cancel' ? 'cancelled' : 'readback'));
        }
        let dsn_count;
        if (task.parameters.include_dsn_count === true) {
          failure = 'ODBC_DSN_UNVERIFIED';
          await click('dsnPicker', 'click', 'dsn');
          ({ count: dsn_count } = await wait(() => send('dsnCount')));
          await closeDsn();
        }
        await closeWizard();
        failure = 'ODBC_READBACK_UNVERIFIED';
        const card = (await inventory()).find(row => row.connection_id === target.connection_id);
        if (!card || action === 'read' &&
            (!await send('matchedCardStatus') || JSON.stringify(card) !== JSON.stringify(target))) {
          fail(failure);
        }
        effect ||= action === 'cancel' && card.status !== target.status;
        if (deactivated && card.active) fail('ODBC_READBACK_UNVERIFIED');
        awaitingReadback = false;
        output = { card, settings, ...(deactivated ? { deactivated_for_edit: true } : {}),
          ...(dsn_count === undefined ? {} : { dsn_count }) };
      }
    }
    if (!output) {
      failure = 'ODBC_COMMON_ACTION_REFUSED';
      output = await commonAction(rows);
    }
    failure = null;
  } catch (error) {
    if (Object.hasOwn(spec.corrections, error?.message)) failure = error.message;
  } finally {
    restoring = true;
    if (handle) {
      try {
        if (pending) clean = await send('ready', 'scenario');
        else {
          if (draftTarget) awaitingReadback = true;
          if (await send('where') === 'wizard') await closeWizard();
          if (draftTarget) {
            // Studio can reset the test status when it discards a changed address.
            const status = await wait(() => send('matchedCardStatus')).catch(() => null);
            if (status) {
              effect ||= status !== draftTarget.status;
              awaitingReadback = false;
            }
          }
          if (await send('where') === 'list') await restoreVendors();
          await scenario();
        }
      } catch {
        clean = false;
      }
      try { await handle.dispose(); } catch { clean = false; }
    }
  }
  const uncertain = !clean || pending || awaitingReadback;
  const code = uncertain ? 'ODBC_UNCONFIRMED' : failure;
  const message = uncertain && draftTarget && failure === 'ODBC_FIELD_LOCKED'
    ? 'A requested field was locked. ' + spec.corrections[code] : spec.corrections[code];
  return receipt(task, {
    actionKey: task.key, status: uncertain ? 'AMBIGUOUS' : code ? effect ? 'FAILED' : 'NOT_APPLIED' : 'SUCCEEDED',
    effectPossible: effect || pending || awaitingReadback, cleanupComplete: clean, code, message,
    output: code ? {} : { action, document_id, workflow_id, provider: 'odbc', ...output },
  });
}
