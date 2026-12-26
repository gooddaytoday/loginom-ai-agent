import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { connectionCardOp } from './connection-card.mjs';

const key = 'connection.manage';
const batchTimeout = 90_000;
const singleTimeout = 35_000;
const access = ['private', 'protected', 'internal', 'public'];
const statuses = ['untested', 'on', 'off', 'error'];
const argumentsByAction = {
  list: [], rename: ['new_label'], reset_label: [], clone: [], read_access: [], set_access: ['access_modifier'],
  test: [], batch_test: [], set_active: ['active'], batch_set_active: ['active'], batch_reset_label: [],
  delete: ['confirm_delete'], batch_delete: ['confirm_delete'], deactivate_all: ['confirm_deactivate_all'],
};
const publicNamePattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}(?![\s\S])/.source;
const validPublicName = value => typeof value === 'string' && (value === '' || new RegExp(publicNamePattern).test(value));
const readOnlyActions = ['list', 'read_access'];
const label = { type: 'string', minLength: 1, maxLength: 200 };
const bool = { type: 'boolean' };
const guid = STUDIO_GUID_SCHEMA;
const array = (items, minItems = 0) => ({ type: 'array', minItems, maxItems: 200, items });
const scope = { document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, action: { enum: Object.keys(argumentsByAction) } };
const row = {
  connection_id: guid, provider: { enum: ['sqlite', 'rest', 'xsd', 'warehouse', 'soap', 'other'] }, group: { type: 'string' },
  label: { type: 'string', maxLength: 5000 }, label_redacted: { const: true }, generated_title: bool,
  active: bool, status: { enum: statuses }, access_modifier: { enum: access }, deletable: bool,
};
const rowKeys = Object.keys(row).filter(name => !['label', 'label_redacted'].includes(name));
const count = { type: 'integer', minimum: 0, maximum: 200 };
const outputs = {
  list: ['connections'], clone: [...rowKeys, 'source_connection_id'], rename: rowKeys, reset_label: rowKeys,
  read_access: [...rowKeys, 'visibility_description', 'public_name_available', 'public_name'],
  set_access: rowKeys, test: [...rowKeys, 'test_passed'], delete: ['connection_id', 'deleted'],
  batch_test: ['results', 'all_passed'], set_active: rowKeys, batch_set_active: ['results'], batch_reset_label: ['connections'],
  batch_delete: ['deleted_ids', 'deleted'], deactivate_all: ['deactivated_count', 'active_after'],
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
      'read_access (including read-only), set_access (access_modifier: private, protected, internal, public; public_name for public), test (inactive local card), and delete (confirm_delete: true).',
      'batch_test, batch_set_active, batch_reset_label and batch_delete take 1–200 connection_ids or exact labels.',
      'batch_reset_label also accepts all: true alone. set_active and batch_set_active take active: true or false.',
      'Activation is limited to local XSD and verified SQLite memory (CONNECTION_EXTERNAL_ACTIVATION).',
      'delete and batch_delete can take force_delete: true with confirm_delete: true to allow known root consumers.',
      'deactivate_all takes confirm_deactivate_all: true and no selector. Never supply secrets or private URLs.',
      'Prefer GUIDs for hidden or duplicate labels (CONNECTION_NOT_FOUND, CONNECTION_LABEL_AMBIGUOUS).',
      'Rename refuses a new label containing the connection path (CONNECTION_RENAME_LABEL_UNSAFE).',
      'Delete refuses consumers or unverified submodels (CONNECTION_HAS_CONSUMERS, CONNECTION_CONSUMERS_UNVERIFIABLE).',
      'Test refuses active cards (CONNECTION_TEST_UNAVAILABLE), file SQLite (CONNECTION_TEST_USE_SQLITE_WIZARD, use dock_connection_card test_sqlite),',
      'configured network providers (CONNECTION_EXTERNAL_TEST_BLOCKED), and password prompts (CONNECTION_PASSWORD_PROMPT_REQUIRED).',
      'test_passed reports the local result. Inspect the same operation_id after uncertainty.',
    ].join(' '),
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...scope, connection_id: guid, label, new_label: label,
      connection_ids: array(guid, 1), labels: array(label, 1), all: { const: true }, active: bool, force_delete: bool,
      access_modifier: row.access_modifier, public_name: { type: 'string' }, confirm_delete: { const: true }, confirm_deactivate_all: { const: true },
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: batchTimeout,
    output_schema: studioObjectSchema({
      ...scope, ...row, connections: array(studioObjectSchema(row, rowKeys)),
      results: array(studioObjectSchema({ ...row, test_passed: bool }, rowKeys), 1), all_passed: bool,
      deleted_ids: array(guid, 1), affected_consumer_ids: array(guid),
      visibility_description: { type: 'string', maxLength: 500 }, public_name_available: bool,
      public_name: { type: ['string', 'null'] }, source_connection_id: guid, deleted: { const: true }, test_passed: bool, deactivated_count: count,
      active_after: { const: 0 }, package_saved: { const: false },
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const { document_id: _document, workflow_id: _workflow, operation_id: _operation, action, ...args } = request;
    const fields = Object.hasOwn(argumentsByAction, action) && argumentsByAction[action];
    const selectors = typeof action === 'string' && action.startsWith('batch_') ? ['connection_ids', 'labels'] : ['connection_id', 'label'];
    if (action === 'batch_reset_label') selectors.push('all');
    const optional = action === 'set_access' && args.access_modifier === 'public' ? ['public_name']
      : action === 'delete' || action === 'batch_delete' ? ['force_delete'] : [];
    const has = name => Object.hasOwn(args, name);
    if (!fields || Object.keys(args).some(name => !fields.includes(name) && !selectors.includes(name) && !optional.includes(name))
      || selectors.filter(name => Object.hasOwn(args, name)).length !== Number(usesSelector(action))
      || fields.some(name => !Object.hasOwn(args, name))
      || fields.some(name => name.startsWith('confirm_') && args[name] !== true)
      || (action === 'set_access' && !access.includes(args.access_modifier))
      || (has('connection_id') && !normalizeGuid(args.connection_id))
      || (has('active') && typeof args.active !== 'boolean') || (has('force_delete') && typeof args.force_delete !== 'boolean')
      || (has('all') && args.all !== true) || (has('public_name') && typeof args.public_name !== 'string'))
      throw Error('Supply only the arguments and confirmations required for the selected connection action');
    for (const name of ['connection_ids', 'labels'].filter(has)) {
      if (!Array.isArray(args[name]) || !args[name].length || args[name].length > 200)
        throw Error('Supply 1–200 connection selectors');
    }
    if (has('connection_ids')) {
      const ids = args.connection_ids.map(normalizeGuid);
      if (ids.includes(null) || new Set(ids).size !== ids.length) throw Error('Use unique connection GUIDs');
    }
    for (const value of [...['label', 'new_label'].filter(has).map(name => args[name]), ...(args.labels ?? [])]) {
      if (typeof value !== 'string' || value.length > 200 || !value.trim() || sensitiveLabel(value)
        || /[;|<>"'\\\p{Cc}]/u.test(value)) throw Error('Use a safe nonblank label of at most 200 characters, or select by GUID');
    }
    const readOnly = context.studioWorkspace.metadata.workspacePreparation?.state?.package_ref?.read_only;
    if (typeof readOnly !== 'boolean') throw Error('Studio package access could not be verified');
    const prepared = prepareStudioScenario(request, context, { writable: !readOnlyActions.includes(action), extraTask: { readOnly, key } });
    const { label: _label, labels: _labels, new_label: _newLabel, public_name: _publicName, ...recordParameters } = prepared.parameters;
    return { ...prepared, parameters: recordParameters };
  },
  browserCode(task) {
    const { action, active, document_id, workflow_id } = task.parameters;
    if (!action.startsWith('batch_')) task = { ...task, deadline: task.deadline - batchTimeout + singleTimeout };
    const code = makeStudioBrowserCode(runManage, task, openSurface, makeStudioReceipt, normalizeGuid, sensitiveLabel,
      access, statuses, publicNamePattern);
    if (!['test', 'batch_test'].includes(action) && !(['set_active', 'batch_set_active'].includes(action) && active)) return code;
    const probe = connectionCardOp.browserCode({ ...task, deadline: task.deadline - 6500, workflow: task.workflowRef,
      parameters: { document_id, workflow_id, action: 'read_sqlite', connection_id: null } });
    // The target may have been resolved from a label. Bind only the verified GUID into the existing reader.
    return `((readSqlite) => ${code})(async (page, connectionId) => (${probe.replace('"connection_id":null', '"connection_id":connectionId')}))`;
  },
  validateReceipt({ parameters: p, browserTask }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output, required = [...Object.keys(scope), 'package_saved', ...outputs[p.action]];
    const publicName = browserTask?.parameters.public_name;
    if (p.action === 'set_access' && publicName !== undefined) required.push('public_name', 'public_name_available');
    const hasSafeLabel = item => typeof item.label === 'string'
      ? !sensitiveLabel(item.label) && item.label_redacted === undefined : item.label_redacted === true;
    if (p.force_delete) {
      required.push('affected_consumer_ids');
      if (p.action === 'delete') required.push('deleted_ids');
    }
    const selected = p.action === 'clone' ? o.source_connection_id : o.connection_id;
    const cards = o.connections ?? o.results ?? (o.provider ? [o] : []);
    const ids = o.deleted_ids ?? cards.map(item => item.connection_id);
    const validIds = values => values.every(id => normalizeGuid(id) === id) && new Set(values).size === values.length;
    const labelsAllowed = Boolean(o.provider);
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.package_saved !== false
      || required.some(name => !Object.hasOwn(o, name))
      || Object.keys(o).some(name => !required.includes(name) && !(labelsAllowed && ['label', 'label_redacted'].includes(name)))
      || (p.connection_id && selected !== normalizeGuid(p.connection_id))
      || !cards.every(item => normalizeGuid(item.connection_id) === item.connection_id && hasSafeLabel(item) && item.active === (item.status === 'on'))
      || !validIds(ids) || (o.affected_consumer_ids && !validIds(o.affected_consumer_ids))
      || (p.connection_ids && (p.connection_ids.length !== ids.length || !p.connection_ids.every(id => ids.includes(normalizeGuid(id)))))
      || (browserTask?.parameters.labels && browserTask.parameters.labels.length !== ids.length)
      || (o.results && !o.results.every(item => p.action === 'batch_test'
        ? typeof item.test_passed === 'boolean' && (item.test_passed ? ['off', 'on'].includes(item.status) : item.status === 'error')
        : item.test_passed === undefined))
      || (p.action === 'batch_test' && o.all_passed !== cards.every(item => item.test_passed))
      || (p.action === 'batch_reset_label' && !cards.every(item => item.generated_title))
      || (Object.hasOwn(p, 'active') && !cards.every(item => item.active === p.active || (p.active && item.status === 'error')))
      || (readOnlyActions.includes(p.action) && outcome.effect_possible !== false)
      || (Object.hasOwn(o, 'public_name') && (o.public_name_available !== (typeof o.public_name === 'string')
        || (typeof o.public_name === 'string' && !validPublicName(o.public_name))))
      || (p.action === 'read_access' && sensitiveLabel(o.visibility_description))
      || (publicName !== undefined && o.public_name !== publicName)
      || (p.action === 'clone' && (!normalizeGuid(selected) || selected === o.connection_id || o.status !== 'untested'))
      || (p.action === 'rename' && (o.label !== browserTask.parameters.new_label || o.generated_title !== false))
      || (p.action === 'reset_label' && o.generated_title !== true)
      || (p.action === 'set_access' && o.access_modifier !== p.access_modifier)
      || (p.action === 'test' && o.status !== (o.test_passed ? 'off' : 'error'))
      || (p.action === 'delete' && (o.deleted !== true || !normalizeGuid(o.connection_id)
        || (p.force_delete && (ids.length !== 1 || ids[0] !== o.connection_id))))
      || (p.action === 'deactivate_all' && (o.active_after !== 0 || !Number.isInteger(o.deactivated_count)
        || o.deactivated_count < 0 || o.deactivated_count > 200 || outcome.effect_possible !== (o.deactivated_count > 0))))
      throw Error('The connection management receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    if (!outcome.output) return outcome;
    const strip = ({ label, labels, new_label, public_name, ...row }) => row;
    const output = strip(outcome.output);
    if (output.connections) output.connections = output.connections.map(strip);
    if (output.results) output.results = output.results.map(strip);
    return { ...outcome, output };
  },
  uncertainCode: 'CONNECTION_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and prepared module before making another change.',
};

async function runManage(page, task, runtime, poll, _evaluate, surface, receipt, guid, sensitive, access, statuses, publicNamePattern) {
  const { action, document_id, workflow_id, new_label, access_modifier, public_name, all, connection_ids, labels } = task.parameters;
  const batch = action.startsWith('batch_');
  const deleting = action === 'delete' || action === 'batch_delete';
  const activation = action === 'set_active' || action === 'batch_set_active';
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
  const cancelPassword = async () => {
    await dialog('cancel');
    failure = 'CONNECTION_PASSWORD_PROMPT_REQUIRED';
    const result = await until(async () => await read('passwordCancelled') ? 'message'
      : await read('quiet') && 'closed');
    if (result === 'message') await dialog('ok');
    await until(() => read('quiet'));
    if (await read('unchanged')) changed = false;
  };
  const select = async () => {
    const visibility = await until(() => read('checkRows'));
    if (visibility.code) return visibility.code;
    if (batch) {
      await until(() => read('selectBatch'));
    } else await step('row');
    await until(() => read('selected'));
  };
  const menu = async (fromBackground = false) => {
    // ExtJS buffers menu clicks for 250 ms.
    await poll(page, deadline(), async () => {
      if (await read('menuOpened')) return true;
      if (fromBackground) {
        const background = await read('background');
        if (!background) return false;
        await read('arm', 'menu');
        await page.locator(background).dispatchEvent('contextmenu', { button: 2, bubbles: true, cancelable: true });
      } else {
        if (!await read('row')) return false;
        await step('row', null, { options: { button: 'right' }, arm: 'menu' });
      }
      return read('menuOpened');
    }, fromBackground ? { intervalMs: 260 } : undefined);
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
    handle = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${sensitive},${JSON.stringify(access)},${JSON.stringify(statuses)},${JSON.stringify(publicNamePattern)})`);
    await until(() => read('quiet'));
    if (deleting) await until(() => read('consumers'));
    await openList();
    const admission = await until(() => read('inventory'));
    if (admission.sqlite?.length) {
      // A file can have a package-relative path indistinguishable from a memory ID in the list.
      await restore();
      for (const id of admission.sqlite) {
        const proof = await readSqlite(page, id);
        if (proof.status !== 'SUCCEEDED' || proof.effect_possible === true || !proof.cleanup_complete
          || proof.output.connection_id !== id || proof.output.settings?.mode !== 'memory') {
          failure = activation ? 'CONNECTION_EXTERNAL_ACTIVATION' : 'CONNECTION_TEST_USE_SQLITE_WIZARD';
          break;
        }
        if (proof.output.settings.encrypted === true && proof.output.settings.login_prompt !== true) {
          failure = 'SQLITE_SAVED_PASSWORD_UNSUPPORTED';
          break;
        }
      }
      if (!failure) {
        await openList();
        await until(() => read('refreshTarget'));
      }
    }
    if (admission.code) failure = admission.code;
    else if (admission.output) output = admission.output;
    else if (!failure) {
      failure = await select();
    }
    if (!failure && !output) {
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
        case 'batch_reset_label':
          await menu(all || (connection_ids ?? labels)?.length === 1);
          await step('menuItem', 'mniAutogenerateSelectedTitles', { edit: true });
          await close();
          break;
        case 'read_access': {
          await button('btnAccessModification', { arm: 'access' });
          const details = await until(() => read('accessDetails'));
          await dialog('cancel');
          output = { ...await until(() => read('verify')), ...details };
          break;
        }
        case 'set_access': {
          await button('btnAccessModification', { arm: 'access' });
          const before = public_name === undefined ? null : await until(() => read('accessDetails'));
          await dialog(access_modifier);
          if (public_name !== undefined) {
            const field = await until(() => read('publicNameField'));
            if (!field.available) {
              failure = 'CONNECTION_PUBLIC_NAME_UNAVAILABLE';
              break;
            }
            await dialog('publicName', { method: 'fill', input: public_name });
          }
          const rejected = public_name !== undefined && await read('publicNameInvalid');
          if (rejected) {
            failure = 'CONNECTION_PUBLIC_NAME_INVALID';
            break;
          }
          await dialog('apply', { edit: true });
          const result = await until(() => read('accessResult'));
          if (result !== 'closed') {
            failure = result;
            await close();
            if (await read('unchanged')) {
              if (before) {
                await button('btnAccessModification', { arm: 'access' });
                const after = await until(() => read('accessDetails'));
                await dialog('cancel');
                changed = after.access_modifier !== before.access_modifier || after.public_name !== before.public_name;
              } else changed = false;
            }
          }
          break;
        }
        case 'test':
        case 'batch_test': {
          if (!await read('toolbar', 'btnTestConnection')) {
            failure = 'CONNECTION_TEST_UNAVAILABLE';
            break;
          }
          await button('btnTestConnection', { edit: true, arm: 'test' });
          const result = await until(() => read('testResult'));
          if (result === 'password') await cancelPassword();
          else await dialog('ok');
          break;
        }
        case 'set_active':
        case 'batch_set_active': {
          await button('btnConnect', { edit: true, arm: 'activate' });
          const result = await until(() => read('activationResult'));
          if (result === 'password') await cancelPassword();
          else if (result === 'error') await dialog('ok');
          break;
        }
        case 'deactivate_all':
          await menu();
          await step('menuItem', 'btnDeactivateAll', { edit: true });
          break;
        case 'delete':
        case 'batch_delete':
          await button('btnDeleteConnection', { arm: 'delete' });
          await dialog('yes', { edit: true });
          break;
      }
      if (!failure && !output) {
        output = await until(() => read('verify'));
        if (action === 'set_access') {
          await button('btnAccessModification', { arm: 'access' });
          const saved = await until(() => read('accessChecked'));
          await dialog('cancel');
          if (public_name !== undefined) output = { ...output, ...saved };
        }
      }
    }
  } catch {
    failure ??= deleting && !changed ? 'CONNECTION_DELETE_UNAVAILABLE' : 'CONNECTION_MANAGE_UNCONFIRMED';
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

function openSurface(task, runtime, guid, sensitive, access, statuses, publicNamePattern) {
  const ui = runtime(task);
  const writable = !['list', 'read_access'].includes(task.parameters.action);
  const session = ui.requireSession({ writable });
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app } = session;
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode;
  const { action, label, connection_id, labels, connection_ids, new_label, access_modifier,
    public_name, active, all, force_delete } = task.parameters;
  const batch = action.startsWith('batch_');
  const deleting = action === 'delete' || action === 'batch_delete';
  const testing = action === 'test' || action === 'batch_test';
  const activation = action === 'set_active' || action === 'batch_set_active';
  const safePublicName = value => typeof value === 'string' && (value === '' || new RegExp(publicNamePattern).test(value));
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
    : icon === 'bg-vendor-icon-fbddwconnection' ? 'warehouse'
    : icon === 'bg-vendor-icon-wsdlclientconnection' ? 'soap'
    : /^bg-vendor-icon-(?:xsdfilesconnection|(?:xsd|xsdschema)(?:connection|set)?)$/.test(icon) ? 'xsd' : 'other';
  const cardGuid = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const display = ({ record: _record, path, rawLabel, ...data }) => {
    const trimmedPath = path.trim();
    const exposesPath = trimmedPath !== ''
      && (data.generated_title === true || rawLabel.toLowerCase().includes(trimmedPath.toLowerCase()));
    return exposesPath || rawLabel.length > 5000 || sensitive(rawLabel)
      ? { ...data, label_redacted: true } : { ...data, label: rawLabel };
  };
  const props = ['path', 'rawLabel', 'group', 'provider', 'generated_title', 'status', 'access_modifier', 'deletable'];
  const unchanged = (a, b, skip = []) => b && props.every(name => skip.includes(name) || a[name] === b[name]);
  let initial, target, targets, selectedTargets, consumers, affected = [], expected, menuOpened = false,
    beforeDialog, testPassed, deleteSelection;
  const selectedRecords = view => ext.GetSelectedGridRecords(view?.ListView);
  const selectionMatches = records => Array.isArray(records) && records.length === selectedTargets?.length
    && selectedTargets.every(row => records.includes(row.record));
  const idle = (...scopes) => scopes.every(scope => !scope || Object.getOwnPropertySymbols(scope)
    .filter(symbol => symbol.description === 'LockQueue').every(symbol => scope[symbol]?.IsEmpty !== false));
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
    const ready = () => idle(view, view?.FView, view?.ListView, card.Controller);
    if (phase === 'where') return where;
    if (phase === 'quiet') return !overlay.hasBlockingOverlay;
    if (phase === 'arm') {
      if (value === 'menu') menuOpened = true;
      else {
        expected = value;
        beforeDialog = [globalThis.Ext.Msg?.cfg, errorBox()?.cfg];
        if (value === 'delete') {
          const selected = selectedRecords(view);
          ui.need(selectionMatches(selected), 'Connection selection changed');
          deleteSelection = [...selected];
        }
      }
      return true;
    }
    const menu = overlay.menus.length === 1 && /^mn(?:-\d+)?$/.test(tid(overlay.menus[0]))
      ? overlay.menus[0] : null;
    const form = root && selectOne(ui.all('[data-tid$=";ConnectionsViewWizard;SelectVisibilityForm"]'));
    const formCmp = ui.native(form);
    const normal = globalThis.Ext.Msg, error = errorBox();
    const normalEl = normal?.el?.dom, errorEl = error?.el?.dom;
    const prompt = selectOne(ui.exact('DBLoginPromptForm'));
    const box = overlay.dialogs.includes(errorEl) ? error : overlay.dialogs.includes(normalEl) ? normal : null;
    const boxEl = box?.el?.dom;
    const knownForm = expected === 'access' && formCmp?.modal === true
      && title(formCmp) === 'Выбор модификатора доступа';
    const promptOwned = ['activate', 'test'].includes(expected) && overlay.dialogs.includes(prompt);
    const boxOwned = box && Boolean(expected) && (box === normal ? box.cfg !== beforeDialog[0] : box.cfg !== beforeDialog[1]);
    const onlyOwnedMasks = masks => masks.every(mask => [card.el?.dom, root].includes(mask)
      && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'));
    const clearExcept = (modal, also) => {
      if (!modal || !overlay.dialogs.includes(modal)) return false;
      const state = ui.classifyOverlays({ ownedWizard: root, expectedModal: modal });
      return state.foreignDialogs.every(dialog => dialog === also) && !state.menus.length && onlyOwnedMasks(state.blockingMasks);
    };
    const within = (el, name) => selectOne(ui.all('[data-tid$=";' + name + '"]', el));
    const msgControl = (name, caption) => {
      if (!boxEl) return null;
      const button = selectOne(ui.all('[data-tid]', boxEl).filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(tid(el))));
      return ui.native(button) && (!caption || ui.text(button) === caption) ? selector(button) : null;
    };
    if (phase === 'dismiss') {
      if (menuOpened && menu) ui.native(menu)?.hide?.();
      if (promptOwned && clearExcept(prompt)) return selector(within(prompt, 'btnCancel'));
      if (boxOwned && expected === 'entry') {
        const publicNamePattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}(?![\s\S])/.source;
const validPublicName = value => typeof value === 'string' && (value === '' || new RegExp(publicNamePattern).test(value));
const readOnlyActions = ['list', 'read_access'];
const label = task.workflowRef.navigation_path.at(-2)?.label;
        return where === 'module' && clearExcept(boxEl) && box === error && title(box) === errorTitle
          && message(box) === 'При переходе на "' + label + '.Подключения" возникла ошибка.' && msgControl('ok', 'OK');
      }
      if (boxOwned && clearExcept(boxEl, knownForm ? form : undefined)) {
        if (title(box) === errorTitle && (box === error || ['activate', 'test'].includes(expected))) return msgControl('ok', 'OK');
        return msgControl('no', 'Нет') ?? msgControl('cancel', 'Отмена');
      }
      return knownForm && clearExcept(form) ? selector(within(form, 'btnCancel')) : null;
    }
    if (phase === 'accessResult') {
      if (!overlay.hasBlockingOverlay) return 'closed';
      if (!boxOwned || box !== error || !knownForm || title(box) !== errorTitle) return null;
      const diagnostic = [message(box), ui.text(boxEl)].join(' ');
      if (public_name !== undefined) {
        if (/таким именем.*существует|имя.*уже (?:занято|используется)/iu.test(diagnostic)) return 'CONNECTION_PUBLIC_NAME_DUPLICATE';
        if (/идентификатор|недопустимое имя/iu.test(diagnostic)) return 'CONNECTION_PUBLIC_NAME_INVALID';
      }
      return 'CONNECTION_ACCESS_NOT_APPLIED';
    }
    if (phase === 'activationResult') {
      if (promptOwned && clearExcept(prompt)) return 'password';
      if (boxOwned && clearExcept(boxEl) && box === error && title(box) === errorTitle) return 'error';
      return !overlay.hasBlockingOverlay && ready() && 'closed';
    }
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
    if (['dialogControl', 'accessChecked', 'accessDetails', 'publicNameField', 'publicNameInvalid'].includes(phase)) {
      // Cleanup controls must remain reachable even if Studio changes selection under a modal.
      if (promptOwned && clearExcept(prompt) && value === 'cancel') return selector(within(prompt, 'btnCancel'));
      if (knownForm && clearExcept(form) && value === 'cancel') return selector(within(form, 'btnCancel'));
      const identityMatches = async () => (await Promise.all(selectedTargets.map(async row =>
        await cardGuid(row.record.data.Data) === row.connection_id))).every(Boolean);
      const closingResult = value === 'ok' && ['test', 'activate'].includes(expected);
      if (!closingResult && (!selectionMatches(selectedRecords(view)) || !await identityMatches() || guard()[1] !== view)) return null;
      if (knownForm && clearExcept(form)) {
        const id = ui.native(within(form, 'edtGUID'));
        if (id?.readOnly !== true || guid(id.getValue?.()) !== target.connection_id) return null;
        const names = ['rdoPrivate', 'rdoPrivateEx', 'rdoInternal', 'rdoPublic'];
        const radios = names.map(name => within(form, name));
        const checked = radio => ui.native(radio)?.getValue?.() === true || ui.native(radio)?.checked === true;
        const selected = radios.filter(checked);
        if (selected.length !== 1) return null;
        const modifier = access[radios.indexOf(selected[0])];
        const fieldEl = within(form, 'edtName'), field = ui.native(fieldEl);
        const input = field?.inputEl?.dom ?? fieldEl;
        const fieldSelector = field && !field.readOnly && selector(input, field);
        const name = field?.getValue?.() ?? input?.value;
        const publicFields = { public_name_available: Boolean(fieldSelector), public_name: fieldSelector && safePublicName(name) ? name : null };
        if (phase === 'publicNameField') return modifier === 'public' && { available: Boolean(fieldSelector) };
        if (phase === 'publicNameInvalid') return Boolean(fieldSelector) && field.isValid?.() === false;
        if (phase === 'accessDetails') {
          const radio = ui.native(selected[0]);
          const text = ui.text(selected[0]) || String(radio?.getBoxLabel?.() ?? radio?.boxLabel ?? '').trim();
          if (text.length > 500 || sensitive(text) || (fieldSelector && !safePublicName(name))) return null;
          return { ...publicFields, access_modifier: modifier, visibility_description: text };
        }
        if (phase === 'accessChecked') return modifier === access_modifier
          && (public_name === undefined || publicFields.public_name === public_name) && publicFields;
        if (value === 'publicName') return fieldSelector;
        if (value === 'apply') return modifier === access_modifier && (public_name === undefined || name === public_name)
          && selector(within(form, 'btnApply'));
        if (value === 'cancel') return selector(within(form, 'btnCancel'));
        return selector(radios[access.indexOf(value)]);
      }
      if (!boxOwned || !clearExcept(boxEl)) return null;
      if (closingResult && title(box) === errorTitle && (testPassed !== undefined || box === error)) {
        return msgControl('ok', 'OK');
      }
      if (expected === 'delete' && value === 'yes' && box === normal && title(box) === 'Удаление подключения'
        && deleteSelection.every((record, i) => selectedRecords(view)[i] === record)) {
        const renderedMessage = box?.msg?.el?.dom?.textContent;
        const deleteMessage = typeof renderedMessage === 'string' ? renderedMessage : message(box);
        const expectedMessage = 'Действительно удалить подключение ' + deleteSelection.map(record => record.data.Title).join(', ') + '?';
        if (deleteMessage === expectedMessage
          && selectedTargets.every(row => row.record.data.Deletable === true && row.record.data.Title === row.rawLabel)
          && msgControl('no', 'Нет')) return msgControl('yes', 'Удалить');
      }
      if (expected !== 'rename' || box !== normal || title(box) !== 'Переименование подключения' || message(box) !== 'Метка:') return null;
      const field = selectOne(ui.all('[data-tid]', boxEl).filter(el => /^msgbox(?:-\d+)?;cnt;cnt;txt$/.test(tid(el))));
      const input = ui.native(field)?.inputEl?.dom ?? field;
      return value === 'txt' ? selector(input) : input?.value === new_label ? msgControl('ok', 'OK') : null;
    }
    if (phase === 'menuOpened') return menuOpened && Boolean(menu);
    if (phase === 'menuItem') {
      if (!menuOpened || !menu || overlay.dialogs.length || overlay.blockingMasks.length || !ready()) return null;
      const el = selectOne(ui.exact(tid(menu) + ';' + value, menu)), cmp = ui.native(el);
      if (!cmp || !selectionMatches(selectedRecords(view))) return null;
      if (value === 'btnToggleGenerateTitleMode' && (cmp.checked !== false || target.record.data.GeneratedTitle !== false)) return null;
      if (value === 'btnDeactivateAll' && ui.text(el) !== 'Деактивировать все') return null;
      if (value === 'mniAutogenerateSelectedTitles') {
        // With no selection, Studio applies this command to the full source, even under a view filter.
        const records = all ? ext.GetStoreSource(view.Store)?.getRange?.() : view.Store.getRange();
        if (ui.text(el) !== 'Сгенерировать автоматические метки' || !Array.isArray(records)
          || (all && records.length !== targets.length)
          || !(all ? targets : selectedTargets).every(row => records.includes(row.record))) return null;
      }
      return selector(el, cmp);
    }
    if (overlay.hasBlockingOverlay || !ready()) return null;
    if (phase === 'consumers') {
      const nodes = view.FDiagram?.FNodes?.FCollection;
      const subItems = workflow.FSubNodes ? workflow.FSubNodes.FItems : [];
      consumers = { links: [], incomplete: true };
      if (!Array.isArray(nodes) || nodes.length > 200) return true;
      const isSubmodel = node => node?.FIsSubmodel === true || node?.FIconCls === 'bg-vendor-icon-modelgeneric';
      consumers.incomplete = !Array.isArray(subItems) || nodes.some(isSubmodel) || subItems.some(item =>
        isSubmodel(item) || Boolean(item?.UnitTreeNode?.WorkflowNode)
        || (typeof app.ModelGenericNodeTreeNode === 'function' && item instanceof app.ModelGenericNodeTreeNode)
        || (typeof app.WorkFlowTreeNode === 'function' && item instanceof app.WorkFlowTreeNode));
      const observedNodes = [...nodes];
      try {
        consumers.links = await Promise.all(observedNodes.map(async node => {
          const data = await node.GetData?.() ?? node.data;
          let source = await (data?.SourceNode ?? node.data?.SourceNode ?? node.SourceNode);
          if (source == null) {
            const component = await data?.Component;
            if (component) {
              ui.need(globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function', 'Reference lookup unavailable');
              const ref = await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent);
              if (ref) {
                const engine = await ref.Engine;
                source = engine ? await engine.ReferencedNode : undefined;
                if (source === undefined) consumers.incomplete = true;
              }
            }
          }
          const id = await cardGuid(source);
          if (source != null ? !id : !data) consumers.incomplete = true;
          return { connection_id: id, consumer_id: guid(node.FGuid) ?? await cardGuid(node) };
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
    const inStore = row => view.Store.getRange().includes(row.record);
    const visibleRow = row => {
      const el = render.getNode(row.record);
      return el && root.contains(el) && render.getRecord?.(el) === row.record && ui.visible(el) ? el : null;
    };
    if (phase === 'checkRows') {
      for (const row of selectedTargets) {
        if (!inStore(row)) return inventoryError('HIDDEN_BY_VIEW_FILTER');
        let el = visibleRow(row);
        if (!el && list.ensureVisible) {
          list.ensureVisible(row.record, { animate: false, select: false, focus: false });
          el = visibleRow(row);
        }
        el?.scrollIntoView?.({ block: 'nearest' });
        if (!visibleRow(row)) return inventoryError('HIDDEN_BY_VIEW_FILTER');
      }
      return {};
    }
    if (phase === 'selectBatch') {
      const selection = list.getSelectionModel?.();
      if (!selection || !selectedTargets.every(inStore)) return null;
      if (selectedTargets.length) selection.select(selectedTargets.map(row => row.record), false);
      else selection.deselectAll();
      return true;
    }
    if (phase === 'selected') return selectionMatches(selectedRecords(view));
    if (phase === 'background') {
      if (action !== 'batch_reset_label' || selectedTargets.length > 1 || !selectionMatches(selectedRecords(view))) return null;
      const bgEl = render.el?.dom ?? list.el?.dom;
      return bgEl && root.contains(bgEl) && selector(bgEl);
    }
    if (phase === 'row') {
      const row = selectedTargets[0];
      if (!row || !inStore(row)) return null;
      if (!visibleRow(row)) list.ensureVisible?.(row.record, { animate: false, select: false, focus: false });
      return selector(visibleRow(row));
    }
    if (phase === 'toolbar') {
      if (!selectionMatches(selectedRecords(view)) || !selectedTargets.every(inStore)
        || !(await Promise.all(selectedTargets.map(async row => await cardGuid(row.record.data.Data) === row.connection_id))).every(Boolean)
        || guard()[1] !== view || !ready()) return null;
      if (value === 'btnTestConnection' || value === 'btnConnect') {
        if (!selectedTargets.every(row => {
          const data = row.record.data;
          return (data.ConnectionStatus === 1) === (value === 'btnConnect' && !active)
            && data.ConnectionPath === row.path && provider(data.IconCls) === row.provider;
        })) return null;
      }
      const el = selectOne(ui.exact(prefix + ';ConnectionsViewWizard;tbrActions;' + value, root));
      const cmp = ui.native(el);
      return cmp && Object.values(view.FCustomItems ?? {}).includes(cmp) ? selector(el, cmp) : null;
    }
    const rows = await snapshot(view);
    if (!rows) return null;
    if (phase === 'inventory') {
      initial = rows;
      if (public_name !== undefined && !safePublicName(public_name)) return inventoryError('PUBLIC_NAME_INVALID');
      if (action === 'list') return { output: { connections: rows.map(display) } };
      if (action === 'deactivate_all' && !rows.some(row => row.active))
        return { output: { deactivated_count: 0, active_after: 0 } };
      if (all || action === 'deactivate_all') targets = all ? rows : [rows[0]];
      else {
        const keys = connection_ids ?? labels ?? [connection_id ?? label];
        const byGuid = Boolean(connection_ids || connection_id);
        if (!byGuid && new Set(keys).size !== keys.length) return inventoryError('LABEL_AMBIGUOUS');
        targets = [];
        for (const key of keys) {
          const matches = rows.filter(row => byGuid ? row.connection_id === guid(key) : row.rawLabel === key);
          if (matches.length !== 1) return inventoryError(matches.length ? 'LABEL_AMBIGUOUS' : 'NOT_FOUND');
          targets.push(matches[0]);
        }
      }
      target = targets[0];
      selectedTargets = all ? [] : activation ? targets.filter(row => row.active !== active) : targets;
      if (action === 'clone' && rows.length === 200) return inventoryError('CAPACITY');
      if (action === 'rename' && display({ ...target, rawLabel: new_label, generated_title: false }).label_redacted)
        return inventoryError('RENAME_LABEL_UNSAFE');
      if (action === 'reset_label' && target.generated_title || action === 'set_access' && target.access_modifier === access_modifier && public_name === undefined)
        return { output: display(target) };
      if (action === 'batch_reset_label' && targets.every(row => row.generated_title))
        return { output: { connections: targets.map(display) } };
      if (deleting) {
        const links = (consumers.links ?? []).filter(link => targets.some(row => row.connection_id === link.connection_id));
        if (!force_delete && links.length) return inventoryError('HAS_CONSUMERS');
        if (consumers.incomplete || links.some(link => !link.consumer_id)) return inventoryError('CONSUMERS_UNVERIFIABLE');
        if (targets.some(row => !row.deletable)) return inventoryError('DELETE_UNAVAILABLE');
        affected = [...new Set(links.map(link => link.consumer_id))];
      }
      if (testing && targets.some(row => row.active)) return inventoryError('TEST_UNAVAILABLE');
      const sqlite = [];
      if (testing || (activation && active)) {
        for (const row of activation ? selectedTargets : targets) {
          const path = row.path.trim();
          if (row.provider === 'sqlite') {
            if ((activation && !path) || /^(?:[/\\]|[a-z]:[/\\])/i.test(path))
              return inventoryError(activation ? 'EXTERNAL_ACTIVATION' : 'TEST_USE_SQLITE_WIZARD');
            // An already active SQLite cannot open the wizard and will not be toggled.
            if (path && !row.active) sqlite.push(row.connection_id);
          } else if (row.provider !== 'xsd' ? activation || row.path !== ''
            : /:\/\/|^[/\\]{2}|^(?:https?|ftp|smb):/i.test(path)) {
            return inventoryError(activation ? 'EXTERNAL_ACTIVATION' : 'EXTERNAL_TEST_BLOCKED');
          }
        }
      }
      if (activation && !selectedTargets.length)
        return { output: batch ? { results: targets.map(display) } : display(target) };
      return { sqlite };
    }
    const byId = new Map(rows.map(row => [row.connection_id, row]));
    if (phase === 'unchanged') return initial.length === rows.length && initial.every(old => unchanged(old, byId.get(old.connection_id)));
    if (phase === 'refreshTarget') {
      if (rows.length !== initial.length || !initial.every(old => unchanged(old, byId.get(old.connection_id)))) return null;
      initial = rows;
      const refresh = items => items.map(row => byId.get(row.connection_id));
      targets = refresh(targets);
      selectedTargets = refresh(selectedTargets);
      target = targets[0];
      return true;
    }
    const ids = new Set(targets.map(row => row.connection_id));
    if (action !== 'deactivate_all' && !initial.every(old => ids.has(old.connection_id) || unchanged(old, byId.get(old.connection_id)))) return null;
    if (deleting) {
      if (rows.length !== initial.length - targets.length || targets.some(row => byId.has(row.connection_id))) return null;
      return { ...(batch || force_delete ? { deleted_ids: [...ids] } : {}), ...(!batch ? { connection_id: target.connection_id } : {}),
        deleted: true, ...(force_delete ? { affected_consumer_ids: affected } : {}) };
    }
    if (activation || action === 'batch_test' || action === 'batch_reset_label') {
      if (rows.length !== initial.length) return null;
      const updated = targets.map(row => byId.get(row.connection_id));
      if (action === 'batch_reset_label') {
        return targets.every((before, i) => unchanged(before, updated[i], ['rawLabel', 'generated_title']) && updated[i].generated_title)
          && { connections: updated.map(display) };
      }
      if (!targets.every((before, i) => unchanged(before, updated[i], ['status']))) return null;
      if (activation) {
        if (!targets.every((before, i) => {
          const status = updated[i].status;
          if (before.active === active) return status === before.status;
          return active ? status === 'on' || status === 'error' : status === 'off';
        })) return null;
        return batch ? { results: updated.map(display) } : display(updated[0]);
      }
      if (updated.some(row => row.status === 'untested') || testPassed !== updated.every(row => row.status !== 'error')) return null;
      return { results: updated.map(row => ({ ...display(row), test_passed: row.status !== 'error' })), all_passed: testPassed };
    }
    const current = byId.get(target.connection_id);
    if (action === 'deactivate_all') {
      return rows.length === initial.length && initial.every(old => {
        const updated = byId.get(old.connection_id);
        return unchanged(old, updated, ['status']) && updated.status === (old.active ? 'off' : old.status);
      }) && { deactivated_count: initial.filter(old => old.active).length, active_after: 0 };
    }
    if (action === 'clone') {
      if (rows.length !== initial.length + 1 || !unchanged(target, current)) return null;
      const added = rows.find(candidate => !initial.some(old => old.connection_id === candidate.connection_id));
      return added?.provider === target.provider && added.access_modifier === target.access_modifier && added.status === 'untested'
        && { ...display(added), source_connection_id: target.connection_id };
    }
    if (!current || rows.length !== initial.length) return null;
    if (action === 'read_access') return unchanged(target, current) && display(current);
    if (action === 'set_access') return unchanged(target, current, ['access_modifier'])
      && current.access_modifier === access_modifier && display(current);
    if (action === 'test') return testPassed !== undefined && unchanged(target, current, ['status'])
      && current.status === (testPassed ? 'off' : 'error') && { ...display(current), test_passed: testPassed };
    return unchanged(target, current, ['rawLabel', 'generated_title']) && (action === 'rename'
      ? !current.generated_title && current.rawLabel === new_label : current.generated_title) && display(current);
  };
}
