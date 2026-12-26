export async function runSoapWizard(page, task, runtime, poll, _evaluate, surface, receipt, guid, spec, secrets, redactor) {
  const p = task.parameters;
  const { action, document_id, workflow_id } = p;
  const settings = p.settings ?? {};
  const patch = action === 'create' && settings.title !== undefined && settings.label_mode === undefined
    ? { ...settings, label_mode: 'custom' } : settings;
  const applying = action === 'create' || action === 'update';
  const localWsdl = patch.wsdl_source?.startsWith('/');
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  let browser, initial, target, result, failure, row, effect = false, clean = false, restoring = false;
  let closeSent = false, closeAnswered = false, resultAnswered = false, deactivationAnswered = false;
  const send = (phase, value) => browser.evaluate((dispatch, args) => dispatch(...args), [phase, value]);
  const wait = (step, long = false) => poll(page,
    Math.min(long ? Infinity : Date.now() + 4500, task.deadline - (restoring ? 0 : 8000)), step);
  const control = command => send('control', command);
  const state = where => wait(async () => await send('where') === where && await send('quiet'));
  const inventory = () => wait(() => send('rows'));
  const current = () => wait(async () => (await inventory()).find(item => item.connection_id === target.connection_id));

  async function gesture(command, { method = 'click', value, arm, before } = {}) {
    const selector = await wait(() => control(command));
    const locator = page.locator(selector);
    const options = { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) };
    if (method === 'click' || method === 'dblclick') await locator[method]({ ...options, trial: true });
    if (await control(command) !== selector) throw Error('SOAP_CONTROL_CHANGED');
    if (arm) await send('arm', arm);
    before?.();
    if (method === 'focusAndTab') {
      await locator.focus(options);
      await locator.press('Tab', options);
      return;
    }
    if (method !== 'fill' && method !== 'secret') {
      await locator[method](options);
      return;
    }
    try {
      await locator.fill(String(value ?? ''), options);
      await locator.press('Tab', options);
    } catch {
      throw Error(method === 'secret' ? 'SOAP_SECRET_FILL_FAILED' : 'SOAP_EDIT_UNAVAILABLE');
    }
  }

  async function toModule() {
    if (await control('crumb')) await gesture('crumb');
    else {
      if (await control('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await state('module');
  }

  async function select() {
    await send('target', target.connection_id);
    await gesture('row');
  }

  async function answerDeactivation(accepted) {
    await gesture(accepted ? 'deactivateYes' : 'deactivateNo', { before() {
      deactivationAnswered = true;
      if (accepted) effect = true;
    } });
  }

  async function open() {
    const active = (await current()).status === 'on';
    if (active && !p.allow_deactivate) throw Error('SOAP_DEACTIVATION_REQUIRED');
    await select();
    closeSent = closeAnswered = deactivationAnswered = false;
    await gesture('btnConfigConnection', { arm: 'configure', before() {
      // Studio can deactivate immediately when confirmation was disabled.
      if (active && p.allow_deactivate === true) effect = true;
    } });
    const stage = await wait(async () => await send('where') === 'wizard' ? 'wizard'
      : await control('deactivateNo') ? 'deactivate' : null);
    if (stage === 'deactivate') {
      await answerDeactivation(p.allow_deactivate === true);
      if (!p.allow_deactivate) {
        await state('list');
        throw Error('SOAP_DEACTIVATION_REQUIRED');
      }
    }
    await state('wizard');
  }

  async function close() {
    if (!closeSent) {
      await gesture('btnClose', { arm: 'close', before() { closeSent = true; } });
    }
    if (!closeAnswered) {
      const stage = await wait(async () => await send('where') === 'list' ? 'list'
        : await control('closeYes') ? 'confirm' : null);
      if (stage === 'confirm') await gesture('closeYes', { before() { closeAnswered = true; } });
    }
    await state('list');
  }

  async function edit(name, value) {
    const field = () => send('matches', [name, value]);
    if (await field()) return;
    if (['label_mode', 'mode', 'file_mode'].includes(name)) {
      const wire = name === 'label_mode' ? value === 'auto' : name === 'mode' ? spec.authModes.indexOf(value) : value;
      await gesture(['picker', name]);
      await gesture(['option', name, wire]);
    } else if (['reserve_enabled', 'xslt_enabled', 'skip_cert_verify', 'client_uses_wsdl_auth'].includes(name)) {
      await gesture(['check', name]);
    } else {
      await gesture(['input', name], { method: 'fill', value });
    }
    await wait(field);
  }

  async function source(name, value) {
    if (await send('matches', [name, value])) return;
    if (!value.startsWith('/')) return edit(name, value);
    await gesture(['picker', name], { arm: ['file', name] });
    await wait(() => control('fileCancel'));
    if (await send('hasFileMode')) await edit('file_mode', 0);
    await edit('file_name', value);
    if (await send('hasFilePreview')) await wait(() => send('matches', ['file_preview', value]));
    await gesture('fileOpen', { arm: 'fileOpen' });
    await wait(() => send('fileSelected', [name, value]));
    await send('releasePopup', 'file');
    // The picker sets the path, but the source field commits it on blur.
    await gesture(['input', name], { method: 'focusAndTab' });
    await wait(() => send('matches', [name, value]));
  }

  async function authentication(name, change) {
    await gesture(['authOpen', name], { arm: ['auth', name] });
    await wait(() => send('auth'));
    if (change) {
      await edit('mode', change.mode);
      for (const field of ['username', 'cert_path', 'key_path']) {
        if (change[field] !== undefined) await edit(field, change[field]);
      }
      for (const field of spec.secretFields) {
        if (!Object.hasOwn(secrets[name] ?? {}, field) && !change['clear_' + field]) continue;
        await gesture(['input', field], { method: 'secret', value: secrets[name]?.[field] ?? '' });
      }
    }
    const observed = await wait(() => send('auth'));
    await gesture(change ? 'authOK' : 'authCancel');
    // A second AuthModalWindow can cover the first. Only the front window receives the patch.
    if (await control('authCancel')) await gesture('authCancel');
    await state('wizard');
    await send('releasePopup', 'auth');
    return observed;
  }

  async function snapshot(verifyAutoTitle) {
    const { settings, version } = await wait(() => send('snapshot', verifyAutoTitle));
    const wsdl = await authentication('wsdl_auth');
    const client = settings.client_uses_wsdl_auth ? null : await authentication('client_auth');
    const summary = auth => auth && {
      mode: auth.mode, username_set: auth.username_set, client_cert_configured: auth.client_cert_configured,
      secret_applied: false,
    };
    return {
      version: [version, wsdl.version, client?.version ?? null],
      output: {
        settings, wsdl_auth: summary(wsdl), ...(client ? { client_auth: summary(client) } : {}),
        effective_client_auth_mode: (client ?? wsdl).mode,
      },
    };
  }

  async function configure() {
    if (patch.wsdl_source !== undefined) await source('wsdl_source', patch.wsdl_source);
    for (const [enabled, field] of [['reserve_enabled', 'reserve_source'], ['xslt_enabled', 'xslt_source']]) {
      if (patch[field] !== undefined && !await send('matches', [field, patch[field]])) {
        const wasEnabled = await send('matches', [enabled, true]);
        await edit(enabled, true);
        await source(field, patch[field]);
        await edit(enabled, patch[enabled] ?? wasEnabled);
      } else if (patch[enabled] !== undefined) await edit(enabled, patch[enabled]);
    }
    for (const name of ['comment', 'timeout_ms', 'skip_cert_verify', 'client_uses_wsdl_auth', 'label_mode', 'title']) {
      if (patch[name] !== undefined) await edit(name, patch[name]);
    }
    if (p.refresh_title) {
      if (!await send('matches', ['label_mode', 'custom'])) throw Error('SOAP_EDIT_UNAVAILABLE');
      await gesture('titleHover', { method: 'hover' });
      await gesture('titleReset');
      await wait(async () => await send('matches', ['title', 'SOAP-сервис']) &&
        await send('matches', ['label_mode', 'custom']));
    }
    if (patch.title !== undefined && !await send('matches', ['label_mode', 'custom'])) throw Error('SOAP_EDIT_UNAVAILABLE');
    if ((patch.wsdl_source !== undefined || patch.label_mode === 'auto') &&
        await send('matches', ['label_mode', 'auto'])) {
      await wait(() => send('autoTitle'));
    }
    if (p.client_auth && await send('matches', ['client_uses_wsdl_auth', true])) {
      throw Error('SOAP_CLIENT_AUTH_INHERITED');
    }
    const auth = {};
    for (const name of spec.authNames) if (p[name]) auth[name] = await authentication(name, p[name]);
    for (const [name, value] of Object.entries(patch)) {
      if (!await send('matches', [name, value])) throw Error('SOAP_EDIT_UNAVAILABLE');
    }
    const trial = await snapshot();
    if ((auth.wsdl_auth && auth.wsdl_auth.version !== trial.version[1]) ||
        (auth.client_auth && auth.client_auth.version !== trial.version[2])) throw Error('SOAP_EDIT_UNAVAILABLE');
    return trial;
  }

  async function acknowledgeResult() {
    await gesture('resultOK', { before() { resultAnswered = true; } });
  }

  async function network(command, testing, scope) {
    resultAnswered = false;
    await gesture(command, { arm: testing ? 'test' : action, before() { effect = true; } });
    const expected = action === 'disconnect' ? 'off' : 'on';
    const observed = await wait(async () => {
      const observed = await send('result');
      if (observed) return observed;
      if (!testing && await send('where') === 'list') {
        return (await send('rows'))?.find(item => item.connection_id === target.connection_id && item.status === expected);
      }
      return null;
    }, true);
    if (observed.connection_id) return {};
    await acknowledgeResult();
    await state(scope);
    if (scope === 'list') {
      await wait(async () => (await current()).status === (observed.test_passed ? 'off' : 'error'), true);
    }
    return testing ? observed : { diagnostic: observed.diagnostic };
  }

  async function execute() {
    browser = await page.evaluateHandle(
      `(${surface})(${JSON.stringify(task)},${runtime},${guid},${JSON.stringify(spec)},(${redactor})(new Set(${
        JSON.stringify(Object.values(secrets).flatMap(Object.values))})).text)`,
    );
    await state('scenario');
    await toModule();
    await gesture('connections', { method: 'dblclick' });
    await state('list');
    initial = await inventory();
    if (action === 'create') {
      if (initial.length >= 200) throw Error('SOAP_EDIT_UNAVAILABLE');
      if (!await control('vendor') && !await control('vendorExpand') && await control('showVendors')) {
        await gesture('showVendors');
      }
      if (await wait(async () => await control('vendor') ? 'visible' : await control('vendorExpand') && 'collapsed') === 'collapsed') {
        await gesture('vendorExpand');
      }
      await gesture('vendor', { method: 'dblclick', before() { effect = true; } });
      target = await wait(async () => {
        const rows = await inventory();
        const added = rows.filter(item => !initial.some(old => old.connection_id === item.connection_id));
        return rows.length === initial.length + 1 && added.length === 1 && added[0].blank ? added[0] : null;
      });
    } else {
      const matches = initial.filter(item => p.connection_id ? item.connection_id === guid(p.connection_id) : item.matches_label);
      if (matches.length > 1) throw Error('CONNECTION_LABEL_AMBIGUOUS');
      target = matches[0];
      if (!target?.soap) throw Error('CONNECTION_NOT_FOUND');
    }

    if ((action === 'connect' && target.status === 'on') || (action === 'disconnect' && target.status !== 'on')) {
      result = {};
      row = target;
      return;
    }
    if (action === 'disconnect' || (action === 'connect' && p.scope === 'list') ||
        (action === 'test' && p.scope === 'list')) {
      if (action === 'test' && target.status === 'on') throw Error('SOAP_DEACTIVATION_REQUIRED');
      await select();
      result = await network(action === 'test' ? 'btnTestConnection' : 'btnConnect', action === 'test', 'list');
      row = await current();
      return;
    }
    await open();
    if (action === 'connect') {
      result = await network('btnExecute', false, 'list');
      row = await current();
      return;
    }

    const before = await snapshot();
    if (action === 'read') {
      await close();
      result = before.output;
      row = await current();
      return;
    }
    const trial = await configure();
    if (applying) {
      const empty = trial.output.settings.wsdl_source === '';
      if (empty && p.accept_empty !== true) throw Error('SOAP_EMPTY_SOURCE');
      await gesture('btnDone', { before() { effect = true; } });
      if (empty) {
        const stage = await wait(async () => await send('where') === 'list' ? 'list'
          : await control('acceptEmptySource') ? 'warning' : null);
        if (stage === 'warning') await gesture('acceptEmptySource');
      }
      await state('list');
    }
    const source = p.source ?? 'primary';
    const tested = action === 'test' ? await network(source === 'reserve' ? 'btnReserveTest' : 'btnSourceTest', true, 'wizard') : null;
    if (!applying) await close();
    if ((await current()).status === 'on') throw Error('SOAP_UNCONFIRMED');
    await open();
    const verified = await snapshot(applying && localWsdl);
    if (!same(verified.version, (applying ? trial : before).version)) throw Error('SOAP_UNCONFIRMED');
    await close();
    result = verified.output;
    if (applying) {
      for (const name of spec.authNames) {
        if (result[name]) result[name].secret_applied = Object.keys(secrets[name] ?? {}).length > 0;
      }
    }
    if (tested) Object.assign(result, tested, { source, tested_settings: trial.output.settings });
    row = await current();
  }

  try {
    await execute();
    const mayChangeStatus = action === 'connect' || action === 'disconnect' || p.scope === 'list' ||
      (p.allow_deactivate && target.status === 'on') || ['create', 'update'].includes(action);
    if ((row.status === 'on' && action !== 'connect') || (!mayChangeStatus && row.status !== target.status) ||
        (!['create', 'update'].includes(action) && row.version !== target.version)) throw Error('SOAP_UNCONFIRMED');
  } catch (error) {
    const codes = ['CONNECTION_NOT_FOUND', 'CONNECTION_LABEL_AMBIGUOUS', 'SOAP_DEACTIVATION_REQUIRED',
      'SOAP_EMPTY_SOURCE', 'SOAP_CLIENT_AUTH_INHERITED', 'SOAP_SECRET_FILL_FAILED', 'SOAP_UNCONFIRMED'];
    failure = codes.includes(error.message) ? error.message : effect ? 'SOAP_UNCONFIRMED' : 'SOAP_EDIT_UNAVAILABLE';
  } finally {
    restoring = true;
    try {
      if (browser) {
        if (!resultAnswered && await control('resultOK')) await acknowledgeResult();
        if (!deactivationAnswered && await control('deactivateNo')) await answerDeactivation(false);
        if (await control('fileCancel')) await gesture('fileCancel');
        if (await control('authCancel')) await gesture('authCancel');
        if (await send('where') === 'wizard') await close();
        if (await send('where') === 'list') await toModule();
        if (await send('where') === 'module') await gesture('scenario', { method: 'dblclick' });
        await state('scenario');
      }
      clean = Boolean(browser);
    } catch {
      failure ??= 'SOAP_UNCONFIRMED';
    }
    try { await browser?.dispose(); } catch {}
  }
  return receipt(task, {
    actionKey: 'connection.soap', status: !clean || (failure && effect) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    effectPossible: effect || !clean, cleanupComplete: clean, code: failure,
    output: clean && !failure ? {
      ...result, document_id, workflow_id, action, connection_id: row.connection_id, provider: 'soap',
      ...(row.label_redacted ? { label_redacted: true } : { label: row.label }),
      status: row.status, active: row.status === 'on', ...(p.scope ? { scope: p.scope } : {}),
    } : {},
  });
}

export function soapSurface(task, runtime, guid, spec, redact) {
  const ui = runtime(task);
  const start = ui.requireSession();
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = start;
  const module = workflow.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared root scenario is required');
  const ext = globalThis.bg.ext;
  const listTid = prefix + ';ConnectionsViewWizard';
  const wizardTid = prefix + ';WizardModelConnectionForm';
  const inner = wizardTid + ';ConnectionWizard;';
  const vendorPath = listTid + ';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы';
  const icon = 'bg-vendor-icon-wsdlclientconnection';
  const redactSoapText = value => redact(value.replace(/https?:\/\/\S+/gi, raw => {
    try {
      const url = new URL(raw);
      url.username = '';
      url.password = '';
      // Existing cards may carry signed URLs with provider-specific parameter names.
      if (!/^\?wsdl$/i.test(url.search)) url.search = '';
      url.hash = '';
      return url.href;
    } catch {
      return '[URL omitted: invalid]';
    }
  }));
  const settingsFields = {
    wsdl_source: 'pedWSDLSource;ValueControl', reserve_enabled: 'pedReserveWSDLSourceOn;ValueControl',
    reserve_source: 'pedReserveWSDLSource;ValueControl', xslt_enabled: 'pedXSLTOn;ValueControl',
    xslt_source: 'pedXSLT;ValueControl', label_mode: 'cbxConnectionTitleMode', title: 'fldLabel',
    comment: 'fldDescription', timeout_ms: 'pedTimeOut;ValueControl',
    skip_cert_verify: 'pedIgnoreCertificateErrors;ValueControl', client_uses_wsdl_auth: 'pedClientUsesWSDLAuth;ValueControl',
  };
  const authFields = {
    mode: 'pedAuthMode', username: 'pedUserName', password: 'pedPassword', token: 'pedToken',
    cert_path: 'pedSSLCert', key_path: 'pedSSLKey', key_password: 'pedSSLKeyPassword',
  };
  const authTriggers = {
    wsdl_auth: 'txtWSDLAuth;trg_triggerWSDLAuthSettings', client_auth: 'txtAuth;trg_triggerAuthSettings',
  };
  const fileFields = { file_mode: 'cbbPathKind', file_name: 'edtFileName', file_preview: 'edtAdjustedFileName' };
  const tid = el => el?.getAttribute('data-tid');
  const exact = (name, root = document) => ui.inside(root, name);
  const tagged = root => root ? ui.all('[data-tid]', root) : [];
  const suffix = (root, end) => ui.one(tagged(root).filter(el => tid(el).endsWith(end)));
  const unavailable = (el, cmp) => !ui.visible(el) || el.disabled || cmp?.disabled || cmp?.readOnly ||
    el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  const selector = (el, cmp = ui.native(el)) => {
    if (unavailable(el, cmp)) return null;
    return el.id ? '#' + CSS.escape(el.id) : tid(el) && exact(tid(el)) === el
      ? '[data-tid=' + JSON.stringify(tid(el)) + ']' : null;
  };
  const id = async node => guid(await node?.Guid) ?? guid(await node?.FConnectionNode?.Guid);
  const complete = (store, limit = 200) => {
    const read = ui.readCompleteStoreRows(store, { maxItems: limit });
    if (read.complete) return read.items;
    // Studio's local data source can expose getRange without load tracking.
    const rows = store?.getRange?.();
    if (read.reason === 'store_not_loaded' && store?.isLoaded === undefined && store?.complete === undefined &&
        store?.loadCount === undefined && Array.isArray(rows) && rows.length === store.getCount?.() &&
        rows.length <= limit && !(store.getTotalCount?.() > rows.length) && !store.isFiltered?.()) return rows;
    return null;
  };
  const versions = new Map();
  const version = value => {
    const key = JSON.stringify(value);
    if (!versions.has(key)) versions.set(key, versions.size);
    return versions.get(key);
  };
  let target, submission, authSlot, fileSlot;
  return async (phase, value) => {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && prepare.packageNode === pkg && !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === false && pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
    const controller = card.Controller, current = controller?.Node?.data?.node, view = controller?.FController;
    const stable = () => card.Controller === controller && controller.Node?.data?.node === current && controller.FController === view;
    const parent = current?.ParentNode;
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list'
      : target && parent?.ParentNode === connections && view?.FModelNode === parent.FConnectionNode &&
        await id(parent) === target ? 'wizard' : null;
    if (!stable()) return null;

    const root = view?.FView?.el?.dom, wizard = where === 'wizard' ? exact(wizardTid) : null;
    const overlay = ui.classifyOverlays();
    const dialogs = overlay.dialogs;
    const activeWindow = globalThis.Ext.WindowManager?.getActive?.();
    const active = activeWindow?.el?.dom;
    const pickerEl = exact('OpenDialogForm') ??
      (active?.isConnected && tid(active) === 'OpenDialogForm' ? active : null);
    const fileForm = ui.native(pickerEl);
    const nativePicker = fileForm?.$className === 'bg.filedialog.view.OpenDialogForm' && fileForm.modal === true;
    const pickerHidden = nativePicker && fileForm.isVisible?.() === false;
    const pickerClosing = pickerHidden && activeWindow === fileForm;
    const hiddenPicker = pickerHidden && !pickerClosing ? pickerEl : null;
    const picker = pickerHidden ? null : pickerEl;
    const normal = globalThis.Ext.Msg, error = ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
    const permitted = (dialog, underlying = []) => {
      if (!dialog || pickerClosing || (active && active !== dialog)) return false;
      const overlays = ui.classifyOverlays({ ownedWizard: wizard ?? root, expectedModal: dialog });
      return overlays.foreignDialogs.every(el => el === hiddenPicker || underlying.includes(el)) &&
        overlays.blockingMasks.every(el => el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') &&
          (underlying.includes(el) || (!wizard && [root, tab, card.el?.dom].includes(el))));
    };
    const authWindows = wizard && authSlot ? dialogs.filter(el =>
      tid(el)?.startsWith(wizardTid + ';') && /^AuthModalWindow(?:-\d+)?$/.test(tid(el).split(';').at(-1)) &&
      ui.native(el)?.$className === 'bg.connections.webservice.view.AuthModalWindow') : [];
    const frontAuth = authWindows.includes(active) ? active : !active && authWindows.length === 1 ? authWindows[0] : null;
    const authWindow = permitted(frontAuth, authWindows) ? frontAuth : null;
    const file = wizard && fileSlot && nativePicker ? picker : null;
    const fileWindow = permitted(file, authWindows) ? file : null;
    const modal = dialogs.find(el => {
      const cmp = ui.native(el);
      return cmp && (cmp === normal || cmp === error) && permitted(el, file ? [file, ...authWindows] : authWindows);
    });
    const box = ui.native(modal);
    const ownNormal = box && box === normal && submission && box.cfg !== submission.normal;
    const ownError = box && box === error && submission && box.cfg !== submission.error;
    const message = () => ui.text(box?.msg?.el?.dom ?? suffix(modal, ';cnt;cnt;cmp') ?? modal);
    const answer = (key, caption) => {
      const el = suffix(modal, ';tlb;' + key);
      return /^msgbox(?:-\d+)?;tlb;/.test(tid(el) ?? '') && ui.text(el) === caption && selector(el);
    };
    const [command, name, argument] = Array.isArray(value) ? value : [value];
    if (phase === 'arm') {
      submission = { type: command, normal: normal?.cfg, error: error?.cfg };
      if (command === 'auth') authSlot = name;
      if (command === 'file') fileSlot = name;
      return true;
    }
    if (phase === 'releasePopup') {
      if (value === 'auth') authSlot = null;
      if (value === 'file') fileSlot = null;
      return true;
    }
    if (phase === 'where') return where;
    const quiet = !picker && !pickerClosing && !overlay.foreignDialogs.some(el => el !== hiddenPicker) &&
      !overlay.menus.length && !overlay.blockingMasks.length && (where !== 'wizard' || Boolean(wizard));
    if (phase === 'quiet') return quiet;
    if (phase === 'target') { target = value; return true; }

    const pending = submission?.type;
    const testing = pending === 'test';
    const resultError = ownError && (testing || ['connect', 'disconnect', 'fileOpen'].includes(pending));
    const title = box?.cfg?.title ?? box?.title;
    const passed = ownNormal && testing && ['Тестирование соединения', 'Loginom ' + task.build].includes(title) &&
      message() === 'Тестирование соединения прошло успешно';
    if (phase === 'result' && (passed || resultError) && pending !== 'fileOpen') {
      if (passed) return { test_passed: true };
      const detail = message() + ' ' + ui.text(modal);
      const diagnostic = detail.match(/HTTP(?:\s+Error)?\s+[45]\d{2}/i)?.[0] ??
        (/XML|libxml/i.test(detail) ? 'SOAP_XML_ERROR' : 'SOAP_WSDL_ERROR');
      return { ...(testing ? { test_passed: false } : {}), diagnostic };
    }
    if (phase === 'control') {
      if (command === 'resultOK') return (passed || resultError) && answer('ok', 'OK');
      if (command === 'closeYes' && pending === 'close' && wizard && ownNormal) {
        const confirm = ui.findCloseConfirmDialog({ prep, ownedWizard: wizard });
        return confirm ? selector(confirm.yesButton)
          : message().includes('Вы действительно хотите закрыть мастер настройки?') && answer('yes', 'Да');
      }
      if (['deactivateNo', 'deactivateYes'].includes(command) && where === 'list' && pending === 'configure' &&
          ownNormal && message().includes('Настройка узла приведет к его деактивации.')) {
        return command === 'deactivateNo' ? answer('cancel', 'Нет')
          : task.parameters.allow_deactivate === true && answer('yes', 'Да');
      }
      if (!overlay.menus.length && fileWindow && command === 'fileCancel') return selector(exact('OpenDialogForm;btnCancel', fileWindow));
      if (!overlay.menus.length && fileWindow && command === 'fileOpen') return selector(exact('OpenDialogForm;btnOpen', fileWindow));
      if (!overlay.menus.length && authWindow && ['authOK', 'authCancel'].includes(command)) {
        return selector(exact(tid(authWindow) + (command === 'authOK' ? ';btnOK' : ';btnCancel'), authWindow));
      }
    }

    const wizardField = field => settingsFields[field] && (exact(inner + settingsFields[field], wizard) ??
      exact(wizardTid + ';' + settingsFields[field], wizard));
    const fieldEl = field => {
      if (fileWindow) return fileFields[field] && exact('OpenDialogForm;' + fileFields[field], fileWindow);
      if (authWindow) return authFields[field] && exact(tid(authWindow) +
        ';AuthenticationForm;' + authFields[field] + ';ValueControl', authWindow);
      return wizardField(field);
    };
    const read = field => {
      if (spec.secretFields.includes(field)) return undefined;
      const cmp = ui.native(fieldEl(field));
      if (!cmp?.getValue) return undefined;
      const raw = cmp.getValue();
      if (field === 'label_mode') return raw === true ? 'auto' : raw === false ? 'custom' : undefined;
      if (field === 'mode') return spec.authModes[raw];
      if (field === 'timeout_ms') return raw === '' ? null : raw;
      if (field === 'file_preview') return typeof raw === 'string' ? raw.replaceAll('\\', '/') : undefined;
      return raw ?? '';
    };
    if (phase === 'fileSelected') return Boolean(wizard && fileSlot === command && quiet && read(command) === name);
    if (phase === 'hasFileMode') return Boolean(fileWindow && ui.native(fieldEl('file_mode'))?.getValue);
    if (phase === 'hasFilePreview') return Boolean(fileWindow && ui.native(fieldEl('file_preview'))?.getValue);
    if (phase === 'auth' && authWindow) {
      const mode = read('mode');
      if (!mode) return null;
      const username = ['user_password', 'basic'].includes(mode) ? read('username') : undefined;
      const paths = mode === 'client_cert_files' ? [read('cert_path'), read('key_path')] : [];
      return {
        mode, username_set: Boolean(username), client_cert_configured: paths.length === 2 && paths.every(Boolean),
        version: version([authSlot, mode, username, paths]),
      };
    }

    if (phase === 'control' && command === 'option') {
      const cmp = ui.native(fieldEl(name)), picker = cmp?.isExpanded && cmp.getPicker?.();
      const el = picker?.el?.dom;
      const overlays = ui.classifyOverlays({ ownedWizard: wizard, expectedModal: authWindow ?? fileWindow });
      if (pickerClosing || !ui.visible(el) || overlays.menus.some(menu => menu !== el && !el.contains(menu)) ||
          overlays.foreignDialogs.some(dialog => dialog !== hiddenPicker && !authWindows.includes(dialog) && dialog !== el) ||
          overlays.blockingMasks.length) return null;
      const record = ui.one((complete(cmp.getStore(), 50) ?? []).filter(row => row.get(cmp.valueField) === argument));
      const option = record && (picker.getNode?.(record) ??
        ui.one(ui.all('.x-boundlist-item', el).filter(item => ui.text(item) === String(record.get(cmp.displayField)))));
      return el.contains(option) && selector(option);
    }

    if ((quiet && wizard) || (!overlay.menus.length && (authWindow || fileWindow))) {
      if (phase === 'matches') return read(command) === name;
      if (phase === 'control' && ['input', 'check', 'picker'].includes(command)) {
        const el = fieldEl(name), cmp = ui.native(el);
        if (!cmp || unavailable(el, cmp)) return null;
        return selector(command === 'input' ? cmp.inputEl?.dom
          : exact(tid(el) + (command === 'check' ? ';DisplayEl' : ';trg_picker'), el));
      }
    }
    if (!quiet) return null;
    if (wizard) {
      const autoTitle = source => source ? 'SOAP: ' + source : 'SOAP-сервис';
      if (phase === 'autoTitle') {
        return read('title') === autoTitle(read('wsdl_source'));
      }
      if (phase === 'snapshot') {
        const settings = {};
        for (const name of Object.keys(settingsFields)) {
          const value = read(name);
          if (value === undefined && name === 'skip_cert_verify') continue;
          if (value === undefined) return null;
          settings[name] = value;
        }
        if (value && settings.label_mode === 'auto' && settings.title !== autoTitle(settings.wsdl_source)) return null;
        const identity = version(settings);
        for (const [key, value] of Object.entries(settings)) {
          if (typeof value !== 'string') continue;
          const sanitized = redactSoapText(value);
          if (key === 'title' && sanitized !== value) delete settings.title;
          else settings[key] = sanitized;
        }
        return { settings, version: identity };
      }
      if (phase !== 'control') return null;
      if (command === 'authOpen' && authTriggers[name] &&
          (name !== 'client_auth' || read('client_uses_wsdl_auth') === false)) {
        return selector(exact(inner + authTriggers[name], wizard));
      }
      if (command === 'titleHover') return selector(ui.native(wizardField('title'))?.inputEl?.dom);
      if (command === 'titleReset') return selector(suffix(wizard, ';fldLabel;trg_trgReturnDefaultConnectionTitle'));
      if (['btnSourceTest', 'btnReserveTest'].includes(command)) return selector(exact(inner + command, wizard));
      if (command === 'acceptEmptySource' && task.parameters.accept_empty === true && read('wsdl_source') === '') {
        const button = exact(wizardTid + ';btnDone', wizard);
        return ui.text(button) === 'Всё равно продолжить' ? selector(button) : null;
      }
      if (['btnDone', 'btnClose', 'btnExecute'].includes(command)) {
        const button = exact(wizardTid + ';' + command, wizard);
        if (command === 'btnDone' && ui.text(button) !== 'Готово') return null;
        return selector(button);
      }
      return null;
    }

    if (phase === 'control' && ['scenario', 'list'].includes(where)) {
      if (command === 'crumb') return selector(ui.one(tagged(document).filter(el =>
        tid(el).startsWith(prefix + ';cnrNaviMode;b.s_') && ui.native(el)?._node?.data?.node === module)));
      const tree = exact('MF;MapTreeForm;tree');
      if (command === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      if (command === 'navigatorRow' && tree) {
        const cmp = ui.native(tree), render = cmp?.getView?.() ?? cmp;
        return selector(ui.one(tagged(tree).filter(el => tid(el).endsWith(';TreeText') &&
          render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
      }
    }
    if (where === 'module' && phase === 'control' && ['connections', 'scenario'].includes(command)) {
      const label = command === 'connections' ? 'Подключения' : task.workflowRef.navigation_path?.at(-1)?.label;
      return selector(ui.one(tagged(root).filter(el =>
        tid(el).includes(';ListView;headercontainer;title_') && ui.text(el) === label)));
    }
    if (where !== 'list' || !ui.visible(root) || view.Store?.isLoading?.() || view.Store?.getRemoteFilter?.()) return null;
    const store = ext.GetStoreSource?.(view.Store) ?? view.Store;
    const records = complete(store);
    if (!records) return null;
    const rows = await Promise.all(records.map(async ({ data }) => {
      const soap = data.IconCls === icon && data.Group === 'SOAP-сервис';
      const status = spec.statuses[data.ConnectionStatus];
      const rawLabel = String(data.Title ?? '');
      const label = (soap ? redactSoapText : redact)(rawLabel);
      return {
        connection_id: await id(data.Data), soap, status,
        ...(label === rawLabel ? { label } : { label_redacted: true }),
        matches_label: data.Title === task.parameters.label, version: version([data.Title, data.GeneratedTitle]),
        blank: soap && status === 'untested' && data.Title === 'SOAP-сервис' && data.ConnectionPath === '' &&
          data.GeneratedTitle === true && data.Deletable === true,
      };
    }));
    const currentRecords = complete(ext.GetStoreSource?.(view.Store) ?? view.Store);
    if (!stable() || currentRecords?.length !== records.length || !records.every((record, i) => currentRecords[i] === record) ||
        rows.some(row => !row.connection_id || !row.status) || new Set(rows.map(row => row.connection_id)).size !== rows.length) return null;
    if (phase === 'rows') return rows;
    if (phase !== 'control') return null;
    if (command === 'vendor' && rows.length < 200) {
      const el = exact(vendorPath + '>SOAP-сервис;TreeText', root);
      return ui.text(el) === 'SOAP-сервис' && selector(el);
    }
    if (command === 'vendorExpand') return selector(exact(vendorPath + ';TreeExpander', root));
    if (command === 'showVendors' && !exact(listTid + ';pnlConnectionsTree', root)) {
      return selector(exact(listTid + ';tbrActions;btnShowVendors', root));
    }
    const index = rows.findIndex(row => row.soap && row.connection_id === target);
    const record = records[index];
    if (!record) return null;
    const list = view.ListView, render = list?.getView?.() ?? list, element = render?.getNode?.(record);
    if (command === 'row') return root.contains(element) && render.getRecord?.(element) === record && selector(element);
    if (!['btnConfigConnection', 'btnTestConnection', 'btnConnect'].includes(command)) return null;
    const selected = ext.GetSelectedGridRecords?.(list);
    const on = rows[index].status === 'on';
    if (selected?.length !== 1 || selected[0] !== record || (command === 'btnTestConnection' && on) ||
        (command === 'btnConfigConnection' && on && !task.parameters.allow_deactivate) ||
        (command === 'btnConnect' && on !== (task.parameters.action === 'disconnect'))) return null;
    return selector(exact(listTid + ';tbrActions;' + command, root));
  };
}
