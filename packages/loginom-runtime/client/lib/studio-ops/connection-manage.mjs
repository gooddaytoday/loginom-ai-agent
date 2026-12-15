import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { connectionCardOp } from './connection-card.mjs';

const key = 'connection.manage';
const access = ['private', 'protected', 'internal', 'public'];
const statuses = ['untested', 'on', 'off', 'error'];
const argumentsByAction = {
  list: [], rename: ['new_label'], reset_label: [], clone: [], set_access: ['access_modifier'],
  test: [], delete: ['confirm_delete'], deactivate_all: ['confirm_deactivate_all'],
};
const label = { type: 'string', minLength: 1, maxLength: 200 };
const bool = { type: 'boolean' };
const guid = STUDIO_GUID_SCHEMA;
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { enum: Object.keys(argumentsByAction) } };
const row = {
  connection_id: guid, provider: { enum: ['sqlite', 'rest', 'xsd', 'other'] }, group: { type: 'string' },
  label: { type: 'string', maxLength: 5000 }, label_redacted: { const: true }, generated_title: bool,
  active: bool, status: { enum: statuses }, access_modifier: { enum: access }, deletable: bool,
};
const rowKeys = Object.keys(row).filter(name => !['label', 'label_redacted'].includes(name));
const count = { type: 'integer', minimum: 0, maximum: 200 };
const outputs = {
  list: ['connections'], clone: [...rowKeys, 'source_connection_id'], rename: rowKeys, reset_label: rowKeys,
  set_access: rowKeys, test: [...rowKeys, 'test_passed'], delete: ['connection_id', 'deleted'],
  deactivate_all: ['deactivated_count', 'active_after'],
};
const usesSelector = action => !['list', 'deactivate_all'].includes(action);

function normalizeGuid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function sensitiveLabel(value) {
  return /:\/\/|[^\s:@]+:[^\s:@]+@|^\s*(?:[/\\]|[a-z]:[/\\]|(?:https?|ftp|mailto|file):|www\.|REST:\s*\S)/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_])(?:(?:password|passwd|pwd|token|secret|(?:api|access|private)[_-]?key|auth(?:orization)?|key|пароль|токен|секрет|ключ)\s*[:=]|bearer\s+\S)/iu.test(value)
    || /(?:^|[^\p{L}\p{N}_.-])(?:(?:localhost|(?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/?#]|:\d)|(?:\d{1,3}\.){3}\d{1,3}(?![\p{L}\p{N}_.-]))/iu.test(value);
}

export const connectionManageOp = {
  tool: {
    name: 'dock_connection_manage',
    description: [
      'Manage connections of the prepared root module without saving. list reads all cards, including read-only packages.',
      'Use an exact label or connection_id GUID for rename (new_label), reset_label (automatic label), clone (one inactive copy),',
      'set_access (access_modifier: private, protected, internal, public), test (inactive local card), and delete (confirm_delete: true).',
      'deactivate_all takes confirm_deactivate_all: true and no selector. Never supply secrets or private URLs.',
      'Prefer GUIDs for hidden or duplicate labels (CONNECTION_NOT_FOUND, CONNECTION_LABEL_AMBIGUOUS).',
      'Delete refuses consumers or unverified submodels (CONNECTION_HAS_CONSUMERS, CONNECTION_CONSUMERS_UNVERIFIABLE).',
      'Test refuses active cards (CONNECTION_TEST_UNAVAILABLE), file SQLite (CONNECTION_TEST_USE_SQLITE_WIZARD, use dock_connection_card test_sqlite),',
      'configured network providers (CONNECTION_EXTERNAL_TEST_BLOCKED), and password prompts (CONNECTION_PASSWORD_PROMPT_REQUIRED).',
      'test_passed reports the local result. Inspect the same operation_id after uncertainty.',
    ].join(' '),
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: guid, label, new_label: label,
      access_modifier: row.access_modifier, confirm_delete: { const: true }, confirm_deactivate_all: { const: true },
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 35_000,
    output_schema: studioObjectSchema({
      ...scope, ...row, connections: { type: 'array', maxItems: 200, items: studioObjectSchema(row, rowKeys) },
      source_connection_id: guid, deleted: { const: true }, test_passed: bool, deactivated_count: count,
      active_after: { const: 0 }, package_saved: { const: false },
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const { document_id: _document, workflow_id: _workflow, operation_id: _operation, action, ...args } = request;
    const fields = Object.hasOwn(argumentsByAction, action) && argumentsByAction[action];
    const selectors = ['connection_id', 'label'];
    if (!fields || Object.keys(args).some(name => !fields.includes(name) && !selectors.includes(name))
      || selectors.filter(name => Object.hasOwn(args, name)).length !== Number(usesSelector(action))
      || fields.some(name => !Object.hasOwn(args, name))
      || fields.some(name => name.startsWith('confirm_') && args[name] !== true)
      || (action === 'set_access' && !access.includes(args.access_modifier))
      || (Object.hasOwn(args, 'connection_id') && !normalizeGuid(args.connection_id)))
      throw Error('Supply only the arguments and confirmations required for the selected connection action');
    for (const name of ['label', 'new_label'].filter(name => Object.hasOwn(args, name))) {
      const value = args[name];
      if (typeof value !== 'string' || value.length > 200 || !value.trim() || sensitiveLabel(value)
        || /[;|<>"'\\\p{Cc}]/u.test(value)) throw Error('Use a safe nonblank label of at most 200 characters, or select by GUID');
    }
    const readOnly = context.studioWorkspace.metadata.workspacePreparation?.state?.package_ref?.read_only;
    if (typeof readOnly !== 'boolean') throw Error('Studio package access could not be verified');
    const prepared = prepareStudioScenario(request, context, { writable: action !== 'list', extraTask: { readOnly, key } });
    const { label: _label, new_label: _newLabel, ...recordParameters } = prepared.parameters;
    return { ...prepared, parameters: recordParameters };
  },
  browserCode(task) {
    const code = makeStudioBrowserCode(runManage, task, openSurface, makeStudioReceipt, normalizeGuid, sensitiveLabel, access, statuses);
    if (task.parameters.action !== 'test') return code;
    const probe = connectionCardOp.browserCode({ ...task, workflow: task.workflowRef,
      parameters: { ...task.parameters, action: 'read_sqlite' } });
    return `((readSqlite) => ${code})(async page => (${probe}))`;
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output, required = [...Object.keys(scope), 'package_saved', ...outputs[p.action]];
    const hasSafeLabel = item => typeof item.label === 'string'
      ? !sensitiveLabel(item.label) && item.label_redacted === undefined : item.label_redacted === true;
    const selected = p.action === 'clone' ? o.source_connection_id : o.connection_id;
    const cards = p.action === 'list' ? o.connections : o.provider ? [o] : [];
    const labelsAllowed = Boolean(o.provider);
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.package_saved !== false
      || required.some(name => !Object.hasOwn(o, name))
      || Object.keys(o).some(name => !required.includes(name) && !(labelsAllowed && ['label', 'label_redacted'].includes(name)))
      || (p.connection_id && selected !== normalizeGuid(p.connection_id))
      || !cards.every(item => normalizeGuid(item.connection_id) === item.connection_id && hasSafeLabel(item) && item.active === (item.status === 'on'))
      || new Set(cards.map(item => item.connection_id)).size !== cards.length
      || (p.action === 'list' && outcome.effect_possible !== false)
      || (p.action === 'clone' && (!normalizeGuid(selected) || selected === o.connection_id || o.status !== 'untested'))
      || (p.action === 'rename' && (o.label !== browserTask.parameters.new_label || o.generated_title !== false))
      || (p.action === 'reset_label' && o.generated_title !== true)
      || (p.action === 'set_access' && o.access_modifier !== p.access_modifier)
      || (p.action === 'test' && o.status !== (o.test_passed ? 'off' : 'error'))
      || (p.action === 'delete' && (o.deleted !== true || !normalizeGuid(o.connection_id)))
      || (p.action === 'deactivate_all' && (o.active_after !== 0 || !Number.isInteger(o.deactivated_count)
        || o.deactivated_count < 0 || o.deactivated_count > 200 || outcome.effect_possible !== (o.deactivated_count > 0))))
      throw Error('The connection management receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const strip = ({ label, ...row }) => row;
    const output = strip(outcome.output);
    if (output.connections) output.connections = output.connections.map(strip);
    return { ...outcome, output };
  },
  uncertainCode: 'CONNECTION_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before making another change.',
};

async function runManage(page, task, runtime, poll, _evaluate, surface, receipt, guid, sensitive, access, statuses) {
  const { action, document_id, workflow_id, new_label, access_modifier } = task.parameters;
  let handle, changed = false, clean = false, output, failure, restoring = false;
  const read = (phase, value) => handle.evaluate((dispatch, [phase, value]) => dispatch(phase, value), [phase, value]);
  const deadline = () => Math.min(Date.now() + 4500, task.deadline - (restoring ? 0 : 6500));
  const until = fn => poll(page, deadline(), fn);
  const step = async (phase, value, { method = 'click', options, input, edit, arm } = {}) => {
    const end = deadline();
    const selector = await poll(page, end, () => read(phase, value));
    const locator = page.locator(selector);
    if (method !== 'fill') await locator[method]({ ...options, trial: true, timeout: end - Date.now() });
    if (await read(phase, value) !== selector || Date.now() >= end) throw Error('Studio control changed');
    if (arm) await read('arm', arm);
    if (edit) changed = true;
    if (method === 'fill') await locator.fill(input, { timeout: end - Date.now() });
    else await locator[method]({ ...options, timeout: end - Date.now() });
  };
  const module = async () => {
    if (!await read('crumb')) {
      if (await read('navigator')) await step('navigator');
      await step('navigatorRow');
    } else await step('crumb');
    await until(async () => await read('where') === 'module');
  };
  const button = (name, options) => step('toolbar', name, options);
  const dialog = (name, options) => step('dialogControl', name, options);
  const select = async () => {
    await step('row');
    await until(() => read('selected'));
  };
  const menu = async () => {
    await step('row', null, { options: { button: 'right' }, arm: 'menu' });
  };
  const close = async () => {
    for (let i = 0; i < 3; i++) {
      if (await read('quiet')) return;
      if (!await read('dismiss')) break;
      await step('dismiss');
    }
    await until(() => read('quiet'));
  };
  const restore = async () => {
    await close();
    if (await read('where') === 'list') await module();
    if (await read('where') === 'module') await step('tile', task.workflowRef.navigation_path.at(-1).label, { method: 'dblclick' });
    await until(async () => await read('where') === 'scenario' && await read('quiet'));
  };
  const openList = async () => {
    await module();
    await step('tile', 'Подключения', { method: 'dblclick', arm: 'entry' });
  };
  try {
    handle = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${sensitive},${JSON.stringify(access)},${JSON.stringify(statuses)})`);
    await until(() => read('quiet'));
    if (action === 'delete') await read('consumers');
    await openList();
    const admission = await until(() => read('inventory'));
    if (admission.sqlite) {
      // A file can have a package-relative path indistinguishable from a memory ID in the list.
      await restore();
      const proof = await readSqlite(page);
      if (proof.status !== 'SUCCEEDED' || !proof.cleanup_complete || proof.output.connection_id !== admission.sqlite
        || proof.output.settings?.mode !== 'memory') {
        failure = 'CONNECTION_TEST_USE_SQLITE_WIZARD';
      } else {
        await openList();
        await until(() => read('refreshTarget'));
      }
    }
    if (admission.code) failure = admission.code;
    else if (admission.output) output = admission.output;
    else if (!failure) {
      await select();
      switch (action) {
        case 'clone':
          await button('btnCloneConnection', { edit: true });
          break;
        case 'rename':
          await menu();
          await step('menuItem', 'btnRenameConnection', { arm: 'rename' });
          await dialog('txt', { method: 'fill', input: new_label });
          await dialog('ok', { edit: true });
          break;
        case 'reset_label':
          await menu();
          await step('menuItem', 'btnToggleGenerateTitleMode', { edit: true });
          await close();
          break;
        case 'set_access':
          await button('btnAccessModification', { arm: 'access' });
          await dialog(access_modifier);
          await dialog('apply', { edit: true });
          if (await until(() => read('accessResult')) === 'error') {
            await close();
            if (await read('unchanged')) changed = false;
            failure = 'CONNECTION_ACCESS_NOT_APPLIED';
          }
          break;
        case 'test': {
          if (!await read('toolbar', 'btnTestConnection')) {
            failure = 'CONNECTION_TEST_UNAVAILABLE';
            break;
          }
          await button('btnTestConnection', { edit: true, arm: 'test' });
          const result = await until(() => read('testResult'));
          if (result === 'password') {
            await dialog('cancel');
            await until(() => read('passwordCancelled'));
            await dialog('ok');
            await until(() => read('quiet'));
            changed = false;
            failure = 'CONNECTION_PASSWORD_PROMPT_REQUIRED';
          } else await dialog('ok');
          break;
        }
        case 'deactivate_all':
          await menu();
          await step('menuItem', 'btnDeactivateAll', { edit: true });
          break;
        case 'delete':
          await button('btnDeleteConnection', { arm: 'delete' });
          await dialog('yes', { edit: true });
          break;
      }
      if (!failure) {
        output = await until(() => read('verify'));
        if (action === 'set_access') {
          await button('btnAccessModification', { arm: 'access' });
          await until(() => read('accessChecked'));
          await dialog('cancel');
        }
      }
    }
  } catch {
    failure ??= action === 'delete' && !changed ? 'CONNECTION_DELETE_UNAVAILABLE' : 'CONNECTION_MANAGE_UNCONFIRMED';
  } finally {
    try {
      restoring = true;
      if (handle) {
        await restore();
        clean = true;
      }
    } catch { failure ??= 'CONNECTION_RESTORE_UNCONFIRMED'; }
    try { await handle?.dispose(); } catch {}
  }
  return receipt(task, {
    actionKey: task.key, status: !clean || (failure && changed) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    output: clean && !failure ? { document_id, workflow_id, action, ...output } : {},
    effectPossible: changed, cleanupComplete: clean, code: failure,
  });
}

function openSurface(task, runtime, guid, sensitive, access, statuses) {
  const ui = runtime(task);
  const writable = task.parameters.action !== 'list';
  const session = ui.requireSession({ writable });
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app } = session;
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode;
  const { action, label, connection_id, new_label, access_modifier } = task.parameters;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg
    && session.model?.FDiagram && session.model.FDiagram.FIsSubmodel !== true, 'A prepared root scenario is required');
  const ext = globalThis.bg.ext;
  const errorBox = () => ext.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const selectOne = ui.one;
  const tid = (el) => el?.getAttribute('data-tid');
  const selector = (el, component = ui.native(el)) => {
    if (!ui.visible(el) || el.disabled || component?.disabled
      || el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    if (el.id) return '#' + CSS.escape(el.id) + ':visible';
    return tid(el) && ui.exact(tid(el)).length === 1 ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null;
  };
  const errorTitle = 'Loginom ' + task.build;
  const message = box => box?.cfg?.message ?? box?.cfg?.msg ?? box?.msg?.el?.dom?.textContent?.trim() ?? box?.msg;
  const title = box => box?.cfg?.title ?? box?.title;
  const inventoryError = code => ({ code: 'CONNECTION_' + code });
  const provider = icon => icon === 'bg-vendor-icon-sqliteunidacdbconnection' ? 'sqlite'
    : icon === 'bg-vendor-icon-restclientconnection' ? 'rest'
    : /^bg-vendor-icon-(?:xsdfilesconnection|(?:xsd|xsdschema)(?:connection|set)?)$/.test(icon) ? 'xsd' : 'other';
  const cardGuid = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const display = ({ record: _record, path, rawLabel, ...data }) => {
    const trimmedPath = path.trim();
    const privatePath = trimmedPath !== ''
      && (data.provider !== 'sqlite' || /[/\\]|^[a-z]:/i.test(trimmedPath) || sensitive(trimmedPath));
    const exposesPath = privatePath
      && (data.generated_title === true || rawLabel.toLowerCase().includes(trimmedPath.toLowerCase()));
    return exposesPath || rawLabel.length > 5000 || sensitive(rawLabel)
      ? { ...data, label_redacted: true } : { ...data, label: rawLabel };
  };
  const props = ['path', 'rawLabel', 'group', 'provider', 'generated_title', 'status', 'access_modifier', 'deletable'];
  const unchanged = (a, b, skip = []) => b && props.every(name => skip.includes(name) || a[name] === b[name]);
  let initial, target, consumers, expected, menuOpened = false, beforeDialog, testPassed;
  const guard = () => {
    const controller = card.Controller, active = controller?.Node?.data?.node;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
      && globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep
      && prep.receipts.get(task.sourceOperation) === prepare && prepare.packageNode === pkg
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && main.Items.Workspace.getActiveTab() === card && ui.visible(session.tab)
      && session.tab.classList.contains('x-tab-active') && [workflow, module, connections].includes(active)
      && pkg.ReadOnly === task.readOnly && pkg.PackageFileName === packageFile
      && main.FReconnecting !== true && main.FMapTree.FServerConnection === conn && conn.Connected === true
      && conn.UserName === task.account && conn.Session === session.owner.nativeSession
      && conn.FRemoteSession === session.owner.remote && conn.FSession === session.owner.local,
    'The original Studio session is unavailable');
    return [active === workflow ? 'scenario' : active === module ? 'module' : 'list', controller.FController];
  };
  const packageFile = pkg.PackageFileName;
  const snapshot = async view => {
    const source = ext.GetStoreSource(view.Store);
    const read = () => {
      const store = view.Store;
      const items = source?.getRange?.();
      if (!Array.isArray(items) || items.length > 200 || items.length !== source.getCount?.()
        || source.getTotalCount?.() > items.length || source.isLoading?.() || source.isBufferedStore
        || store?.isLoading?.() || store?.isBufferedStore || store?.getRemoteFilter?.() || store?.getProxy?.()?.enablePaging) return null;
      return items;
    };
    const range = read();
    if (!range) return null;
    const items = [...range];
    const rows = await Promise.all(items.map(async record => {
      const row = record.data, status = statuses[row.ConnectionStatus], modifier = access[await row.Data?.Visibility];
      const id = await cardGuid(row.Data);
      ui.need(id && status && modifier && typeof row.Title === 'string' && typeof row.ConnectionPath === 'string'
        && typeof row.Group === 'string' && typeof row.IconCls === 'string'
        && typeof row.Deletable === 'boolean' && typeof row.GeneratedTitle === 'boolean', 'Connection fields unavailable');
      return { record, connection_id: id, rawLabel: row.Title, path: row.ConnectionPath, group: row.Group,
        provider: provider(row.IconCls), status, active: status === 'on', access_modifier: modifier,
        generated_title: row.GeneratedTitle, deletable: row.Deletable };
    }));
    const current = read();
    return guard()[1] === view && ext.GetStoreSource(view.Store) === source
      && current?.length === items.length && current.every((record, i) => record === items[i])
      && new Set(rows.map(row => row.connection_id)).size === rows.length ? rows : null;
  };

  return async (phase, value) => {
    const [where, view] = guard();
    const root = view?.FView?.el?.dom;
    const overlay = ui.classifyOverlays();
    if (phase === 'where') return where;
    if (phase === 'quiet') return !overlay.hasBlockingOverlay;
    if (phase === 'arm') {
      if (value === 'menu') menuOpened = true;
      else { expected = value; beforeDialog = [globalThis.Ext.Msg?.cfg, errorBox()?.cfg]; }
      return true;
    }
    const menu = selectOne(ui.exact('mn'));
    const form = root && selectOne(ui.all('[data-tid$=";ConnectionsViewWizard;SelectVisibilityForm"]'));
    const formCmp = ui.native(form);
    const normal = globalThis.Ext.Msg, error = errorBox();
    const normalEl = normal?.el?.dom, errorEl = error?.el?.dom;
    const prompt = selectOne(ui.exact('DBLoginPromptForm'));
    const box = overlay.dialogs.includes(errorEl) ? error : overlay.dialogs.includes(normalEl) ? normal : null;
    const boxEl = box?.el?.dom;
    const knownForm = expected === 'access' && formCmp?.modal === true
      && title(formCmp) === 'Выбор модификатора доступа';
    const promptOwned = expected === 'test' && overlay.dialogs.includes(prompt);
    const boxOwned = box && Boolean(expected) && (box === normal ? box.cfg !== beforeDialog[0] : box.cfg !== beforeDialog[1]);
    const clearExcept = modal => modal && overlay.dialogs.includes(modal)
      && !ui.classifyOverlays({ ownedWizard: root, expectedModal: modal }).hasBlockingOverlay;
    const within = (el, name) => selectOne(ui.all('[data-tid$=";' + name + '"]', el));
    const msgControl = (name, caption) => {
      if (!boxEl) return null;
      const button = selectOne(ui.all('[data-tid]', boxEl).filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(tid(el))));
      return ui.native(button) && (!caption || ui.text(button) === caption) ? selector(button) : null;
    };
    if (phase === 'dismiss') {
      if (menuOpened && menu && overlay.menus.length === 1 && overlay.menus[0] === menu) ui.native(menu)?.hide?.();
      if (promptOwned && clearExcept(prompt)) return selector(within(prompt, 'btnCancel'));
      if (boxOwned && expected === 'entry') {
        const label = task.workflowRef.navigation_path.at(-2)?.label;
        return where === 'module' && clearExcept(boxEl) && box === error && title(box) === errorTitle
          && message(box) === 'При переходе на "' + label + '.Подключения" возникла ошибка.' && msgControl('ok', 'OK');
      }
      if (boxOwned && (clearExcept(boxEl) || (knownForm && overlay.dialogs.length === 2 && overlay.dialogs.includes(form))))
        return box === error && title(box) === errorTitle ? msgControl('ok', 'OK') : msgControl('no', 'Нет') ?? msgControl('cancel', 'Отмена');
      return knownForm && clearExcept(form) ? selector(within(form, 'btnCancel')) : null;
    }
    if (phase === 'accessResult') return boxOwned && box === error && knownForm ? 'error' : !overlay.hasBlockingOverlay && 'closed';
    if (phase === 'testResult') {
      if (promptOwned && clearExcept(prompt)) return 'password';
      if (boxOwned && clearExcept(boxEl) && title(box) === errorTitle) {
        if (box === error) { testPassed = false; return 'result'; }
        if (message(box) === 'Тестирование соединения прошло успешно') { testPassed = true; return 'result'; }
      }
      return null;
    }
    if (phase === 'passwordCancelled') return boxOwned && box === error && clearExcept(boxEl)
      && title(box) === errorTitle && (message(box) === 'Подключение прервано' || ui.text(boxEl).includes('Подключение прервано'));
    if (phase === 'dialogControl' || phase === 'accessChecked') {
      const list = view?.ListView, selected = ext.GetSelectedGridRecords(list);
      if (selected?.length !== 1 || selected[0] !== target.record || await cardGuid(target.record.data.Data) !== target.connection_id
        || guard()[1] !== view) return null;
      if (promptOwned && clearExcept(prompt) && value === 'cancel') return selector(within(prompt, 'btnCancel'));
      if (knownForm && clearExcept(form)) {
        const id = ui.native(within(form, 'edtGUID'));
        if (id?.readOnly !== true || guid(id.getValue?.()) !== target.connection_id) return null;
        const names = ['rdoPrivate', 'rdoPrivateEx', 'rdoInternal', 'rdoPublic'];
        if (phase === 'accessChecked') {
          const radio = ui.native(within(form, names[access.indexOf(access_modifier)]));
          return radio?.getValue?.() === true || radio?.checked === true;
        }
        if (value === 'apply' || value === 'cancel') {
          const radio = ui.native(within(form, names[access.indexOf(access_modifier)]));
          if (value === 'apply' && radio?.getValue?.() !== true && radio?.checked !== true) return null;
          return selector(within(form, value === 'apply' ? 'btnApply' : 'btnCancel'));
        }
        return selector(within(form, names[access.indexOf(value)]));
      }
      if (!boxOwned || !clearExcept(boxEl)) return null;
      if (expected === 'test' && value === 'ok' && title(box) === errorTitle && (testPassed !== undefined || box === error)) {
        return msgControl('ok', 'OK');
      }
      if (expected === 'delete' && value === 'yes' && box === normal && title(box) === 'Удаление подключения'
        && message(box) === 'Действительно удалить подключение ' + target.rawLabel + '?'
        && target.record.data.Deletable === true && target.record.data.Title === target.rawLabel
        && msgControl('no', 'Нет')) return msgControl('yes', 'Удалить');
      if (expected !== 'rename' || box !== normal || title(box) !== 'Переименование подключения' || message(box) !== 'Метка:') return null;
      const field = selectOne(ui.all('[data-tid]', boxEl).filter(el => /^msgbox(?:-\d+)?;cnt;cnt;txt$/.test(tid(el))));
      const input = ui.native(field)?.inputEl?.dom ?? field;
      return value === 'txt' ? selector(input) : input?.value === new_label ? msgControl('ok', 'OK') : null;
    }
    if (phase === 'menuItem') {
      if (!menuOpened || !menu || overlay.menus.length !== 1 || overlay.menus[0] !== menu
        || overlay.dialogs.length || overlay.blockingMasks.length) return null;
      const el = selectOne(ui.exact('mn;' + value)), cmp = ui.native(el);
      const selected = ext.GetSelectedGridRecords(view.ListView);
      if (!cmp || selected?.length !== 1 || selected[0] !== target.record) return null;
      if (value === 'btnToggleGenerateTitleMode' && (cmp.checked !== false || target.record.data.GeneratedTitle !== false)) return null;
      if (value === 'btnDeactivateAll' && ui.text(el) !== 'Деактивировать все') return null;
      return selector(el, cmp);
    }
    if (overlay.hasBlockingOverlay) return null;
    if (phase === 'consumers') {
      const nodes = view.FDiagram?.FNodes?.FCollection;
      const subItems = workflow.FSubNodes ? workflow.FSubNodes.FItems : [];
      consumers = { ids: [], incomplete: true };
      if (!Array.isArray(nodes) || nodes.length > 200) return true;
      const isSubmodel = node => node?.FIsSubmodel === true || node?.FIconCls === 'bg-vendor-icon-modelgeneric';
      consumers.incomplete = !Array.isArray(subItems) || nodes.some(isSubmodel) || subItems.some(item =>
        isSubmodel(item) || Boolean(item?.UnitTreeNode?.WorkflowNode)
        || (typeof app.ModelGenericNodeTreeNode === 'function' && item instanceof app.ModelGenericNodeTreeNode)
        || (typeof app.WorkFlowTreeNode === 'function' && item instanceof app.WorkFlowTreeNode));
      const observedNodes = [...nodes];
      try {
        consumers.ids = await Promise.all(observedNodes.map(async node => {
          const data = await node.GetData?.() ?? node.data;
          let source = await (data?.SourceNode ?? node.data?.SourceNode ?? node.SourceNode);
          if (source == null) {
            const component = await data?.Component;
            if (component) {
              ui.need(globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function', 'Reference lookup unavailable');
              const ref = await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent);
              if (ref) source = await (await ref.Engine)?.ReferencedNode;
              if (ref && source == null) consumers.incomplete = true;
            }
          }
          const id = await cardGuid(source);
          if (source != null ? !id : !data) consumers.incomplete = true;
          return id;
        }));
        if (guard()[1] !== view || nodes !== view.FDiagram.FNodes.FCollection
          || observedNodes.length !== nodes.length || observedNodes.some((node, i) => node !== nodes[i])) consumers.incomplete = true;
      } catch { consumers.incomplete = true; }
      return true;
    }
    if (phase === 'crumb') return selector(selectOne(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
      .filter(el => ui.native(el)?._node?.data?.node === module)));
    const tree = selectOne(ui.exact('MF;MapTreeForm;tree'));
    if (phase === 'navigator') return !tree && selector(selectOne(ui.exact('MF;cntMain;tlbMainToolbar;btnNavigator')));
    if (phase === 'navigatorRow' && tree) {
      const list = ui.native(tree), render = list?.getView?.() ?? list;
      return selector(selectOne(ui.all('[data-tid$=";TreeText"]', tree).filter(el => {
        const item = render?.findItemByChild?.(el) ?? el.closest('[data-recordid]');
        return item && render?.getRecord?.(item)?.data?.node === module;
      })));
    }
    if (phase === 'tile') return where === 'module' && root && selector(selectOne(
      ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === value)));
    if (where !== 'list' || view?.constructor?.name !== 'ConnectionsViewWizard' || !ui.visible(root)) return null;
    const list = view.ListView, render = list.getView?.() ?? list;
    const selected = () => {
      const records = ext.GetSelectedGridRecords(list);
      return records?.length === 1 && records[0] === target.record;
    };
    if (phase === 'selected') return selected();
    if (phase === 'row') {
      const el = render.getNode(target.record);
      return el && root.contains(el) && selector(el);
    }
    if (phase === 'toolbar') {
      if (!selected() || await cardGuid(target.record.data.Data) !== target.connection_id || guard()[1] !== view) return null;
      if (value === 'btnTestConnection' && (target.record.data.ConnectionStatus === 1
        || target.record.data.ConnectionPath !== target.path || provider(target.record.data.IconCls) !== target.provider)) return null;
      const el = selectOne(ui.exact(prefix + ';ConnectionsViewWizard;tbrActions;' + value, root));
      const cmp = ui.native(el);
      return cmp && Object.values(view.FCustomItems ?? {}).includes(cmp) ? selector(el, cmp) : null;
    }
    const rows = await snapshot(view);
    if (!rows) return null;
    if (phase === 'inventory') {
      initial = rows;
      if (action === 'list') return { output: { connections: rows.map(display) } };
      if (action === 'deactivate_all' && !rows.some(row => row.active))
        return { output: { deactivated_count: 0, active_after: 0 } };
      const matches = rows.filter(row => connection_id ? row.connection_id === guid(connection_id) : row.rawLabel === label);
      if (action !== 'deactivate_all' && matches.length !== 1)
        return inventoryError(matches.length ? 'LABEL_AMBIGUOUS' : 'NOT_FOUND');
      target = action === 'deactivate_all' ? rows[0] : matches[0];
      if (action === 'clone' && rows.length === 200) return inventoryError('CAPACITY');
      if (action === 'rename' && display({ ...target, rawLabel: new_label, generated_title: false }).label_redacted)
        return inventoryError('RENAME_LABEL_UNSAFE');
      if (action === 'reset_label' && target.generated_title || action === 'set_access' && target.access_modifier === access_modifier)
        return { output: display(target) };
      if (action === 'delete') {
        if (consumers.ids.includes(target.connection_id)) return inventoryError('HAS_CONSUMERS');
        if (consumers.incomplete) return inventoryError('CONSUMERS_UNVERIFIABLE');
        if (!target.deletable) return inventoryError('DELETE_UNAVAILABLE');
      }
      if (action === 'test') {
        if (target.active) return inventoryError('TEST_UNAVAILABLE');
        if (target.provider === 'sqlite' && /^(?:[/\\]|[a-z]:[/\\])/i.test(target.path)) return inventoryError('TEST_USE_SQLITE_WIZARD');
        if (target.provider !== 'sqlite' && target.provider !== 'xsd' && target.path !== ''
          || target.provider === 'xsd' && /:\/\/|^[/\\]{2}/.test(target.path)) return inventoryError('EXTERNAL_TEST_BLOCKED');
        if (target.provider === 'sqlite' && target.path.trim()) return { sqlite: target.connection_id };
      }
      return {};
    }
    const byId = new Map(rows.map(row => [row.connection_id, row]));
    if (phase === 'unchanged') return initial.length === rows.length && initial.every(old => unchanged(old, byId.get(old.connection_id)));
    if (phase === 'refreshTarget') {
      if (rows.length !== initial.length || !initial.every(old => unchanged(old, byId.get(old.connection_id)))) return null;
      const id = target.connection_id;
      initial = rows;
      target = byId.get(id);
      return true;
    }
    const current = byId.get(target.connection_id);
    const sameOthers = () => initial.every(old => old === target || unchanged(old, byId.get(old.connection_id)));
    if (action === 'deactivate_all') {
      return rows.length === initial.length && initial.every(old => {
        const updated = byId.get(old.connection_id);
        return unchanged(old, updated, ['status']) && updated.status === (old.active ? 'off' : old.status);
      }) && { deactivated_count: initial.filter(old => old.active).length, active_after: 0 };
    }
    if (!sameOthers()) return null;
    if (action === 'delete') return rows.length === initial.length - 1 && !current && { connection_id: target.connection_id, deleted: true };
    if (action === 'clone') {
      if (rows.length !== initial.length + 1 || !unchanged(target, current)) return null;
      const added = rows.find(candidate => !initial.some(old => old.connection_id === candidate.connection_id));
      return added?.provider === target.provider && added.access_modifier === target.access_modifier && added.status === 'untested'
        && { ...display(added), source_connection_id: target.connection_id };
    }
    if (!current || rows.length !== initial.length) return null;
    if (action === 'set_access') return unchanged(target, current, ['access_modifier'])
      && current.access_modifier === access_modifier && display(current);
    if (action === 'test') return testPassed !== undefined && unchanged(target, current, ['status'])
      && current.status === (testPassed ? 'off' : 'error') && { ...display(current), test_passed: testPassed };
    return unchanged(target, current, ['rawLabel', 'generated_title']) && (action === 'rename'
      ? !current.generated_title && current.rawLabel === new_label : current.generated_title) && display(current);
  };
}
