import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode,
  prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {adminData} from './admin-inspect-browser.mjs';

const key = 'admin.inspect';
const sections = ['start', 'users', 'shared_directories', 'dispatcher', 'server_settings'];
const modes = ['preview', 'cancel', 'send'];
const commands = {
  access_status: [],
  navigate: ['section'],
  users_list: [],
  users_search: ['query'],
  user_inspect: ['login'],
  shared_dirs_list: [],
  shared_dir_inspect: ['directory'],
  sessions_list: [],
  sessions_search: ['query'],
  session_inspect: ['target_session'],
  server_settings_list: [],
  server_settings_search: ['query'],
  server_settings_inspect_editor: ['category', 'name'],
  send_message: ['target_session', 'text', 'mode'],
};
const optional = {
  users_search: ['column'],
  shared_dir_inspect: ['login_filter', 'full_name_filter'],
  server_settings_search: ['category', 'column'],
};
const string = {type: 'string', minLength: 1, maxLength: 512, pattern: '^[^\\u0000-\\u001f\\u007f]+$'};
const bool = {type: 'boolean'};
const command = {type: 'string', enum: Object.keys(commands)};
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, command};
const object = {type: 'object', additionalProperties: true};
const args = [adminSurface, adminData, makeStudioReceipt];

export const adminInspectOp = {
  mutates_package: false,
  writable: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_admin_inspect',
    description: 'Inspect Loginom Studio administration and optionally send one explicit private message. See references/studio/admin-inspect.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA, ...identity,
      section: {enum: sections}, login: string, directory: string, query: string,
      column: {enum: ['all', 'login', 'full_name', 'name', 'value']},
      login_filter: string, full_name_filter: string, category: string, name: string,
      target_session: {...string, maxLength: 2048},
      text: {type: 'string', minLength: 1, maxLength: 5000}, mode: {enum: modes},
    }, ['operation_id', ...Object.keys(identity)]),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 20_000,
    output_schema: studioObjectSchema({
      ...identity, package_saved: {const: false}, section: {enum: sections}, access: studioObjectSchema({
        toolbar_visible: bool, tree_visible: bool,
      }),
      items: {type: 'array', items: object}, item: object, controls: object, editor: object,
      search: object, message: studioObjectSchema({
        target_session: {...string, maxLength: 2048}, mode: {enum: modes},
        character_count: {type: 'integer', minimum: 1, maximum: 5000}, confirmed: bool,
      }),
    }, [...Object.keys(identity), 'package_saved']),
  },
  prepare(request, context) {
    const required = Object.hasOwn(commands, request.command) ? commands[request.command] : null;
    if (!required || required.some(field => typeof request[field] !== 'string' || !request[field].trim())
      || Object.keys(request).some(field => !['operation_id', ...Object.keys(identity), ...required,
        ...(optional[request.command] ?? [])].includes(field)))
      throw Error('Provide exactly the arguments for the requested administration command.');
    if (request.command === 'navigate' && !sections.includes(request.section))
      throw Error('Choose a supported administration section.');
    if (request.command === 'send_message' && (!modes.includes(request.mode) ||
      request.text.length > 5000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(request.text)))
      throw Error('Provide an explicit message mode and 1–5000 characters of text.');
    if (request.column && !(request.command === 'users_search' ? ['all', 'login', 'full_name']
      : ['all', 'name', 'value']).includes(request.column))
      throw Error('Choose a search column supported by this section.');
    return prepareStudioScenario(request, context, {writable: false, extraTask: {key}});
  },
  browserCode: task => makeStudioBrowserCode(runAdminInspect, task, ...args),
  verifyCode: task => makeStudioVerifyCode(runAdminInspect, task, ...args),
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    const {command, document_id, workflow_id, section, target_session, mode, text} = parameters;
    if (output.command !== command || output.document_id !== document_id || output.workflow_id !== workflow_id ||
      output.package_saved !== false || (command === 'access_status' && !output.access) ||
      (command === 'navigate' && output.section !== section) ||
      (command === 'send_message' && (output.message?.target_session !== target_session ||
        output.message?.mode !== mode || output.message?.character_count !== text.length ||
        output.message?.confirmed !== (mode === 'send') || result.effect_possible !== (mode === 'send'))))
      throw Error('The administration receipt does not match the admitted request.');
  },
  redactForLog(record) {
    const {parameters, checkpoint, output, ...rest} = record;
    return {...rest, ...(parameters && {parameters: {command: parameters.command}, checkpoint: null}),
      ...(output && {output: {command: output.command, package_saved: output.package_saved}})};
  },
  uncertainCode: 'ADMIN_INSPECT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original administration operation before retrying an unconfirmed action.',
};

async function runAdminInspect(page, task, runtime, poll, _evaluate, surface, data, receipt) {
  const step = stage => {
    const args = ['(' + runtime + ')(' + JSON.stringify(task) + ')', JSON.stringify(task), JSON.stringify(stage), data];
    return page.evaluate('(' + surface + ')(' + args.join(',') + ')');
  };
  const {document_id, workflow_id, command, mode} = task.parameters;
  const success = result => receipt(task, {actionKey: task.key, status: 'SUCCEEDED',
    effectPossible: result.effect, output: {document_id, workflow_id, command, ...result.output}});
  let owned = false;
  let cleaned = false;
  let possible = false;
  const cleanup = () => poll(page, task.deadline, () => step('cleanup'));
  try {
    if (task.verifyOnly) {
      if (!task.verifyCleanupOnly) return success(await step('verify'));
      await step('verify_cleanup');
      return receipt(task, {actionKey: task.key, status: 'NOT_APPLIED'});
    }
    await step('begin');
    owned = true;
    possible = command === 'send_message' && mode === 'send';
    const cleanupBudget = Math.min(2500, Math.floor((task.deadline - Date.now()) / 3));
    await poll(page, task.deadline - cleanupBudget, () => step('run'));
    await cleanup();
    return success(await step('finish'));
  } catch {
    if (owned) {
      if (possible) {
        try {
          if (await step('dispatch_possible') === false) possible = false;
        } catch {
          // Keep dispatch uncertain when the original browser state is unavailable.
        }
      }
      try {
        const result = await cleanup();
        possible = result.effect;
        if (!possible) await step('release');
        cleaned = true;
      } catch {
        // A foreign overlay or disconnected session can prevent verified cancellation.
      }
    }
    return receipt(task, {actionKey: task.key, status: possible ? 'AMBIGUOUS' : 'NOT_APPLIED',
      effectPossible: possible, cleanupComplete: cleaned || !owned && !task.verifyOnly,
      code: possible ? 'ADMIN_INSPECT_UNCONFIRMED' : 'ADMIN_INSPECT_PRECONDITION',
      message: possible ? 'Message dispatch is unconfirmed. Inspect the operation before retrying.'
        : 'The requested administration view, target or cleanup could not be verified.'});
  }
}

function adminSurface(ui, task, stage, data) {
  const {need, one, all, exact, native, visible, text} = ui;
  const {parameters: request, operationId: id} = task;
  const prep = globalThis.__loginomDockPreparationV1;
  const prepared = prep?.receipts?.get(task.sourceOperation);
  const owner = prepared?.stepSession;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const card = main?.Items?.Workspace?.getActiveTab?.();
  const tab = card?.tab?.el?.dom;
  const tabTid = tab?.getAttribute('data-tid');
  const prefix = 'MF;TF' + (tabTid?.match(/;tb(-\d+)?$/)?.[1] ?? '');
  // Administration occupies other workspace cards while the prepared scenario remains open.
  need(Date.now() < task.deadline && prep?.document === document && prep.id === task.documentId &&
    location.origin === task.origin && location.pathname === task.pathname && app?.Version === task.build &&
    prepared?.phase === 'verified' && prepared.workflowId === task.workflowRef.workflow_id &&
    JSON.parse(prepared.request).session === task.sessionId && !prep.stepActivation &&
    !prep.connectionGuard?.get(task.sessionId)?.pending &&
    ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
    prepared.tab?.isConnected && prepared.tab.getAttribute('data-tid') === task.workflowRef.tab_tid &&
    conn?.Connected === true && conn.Session && main.FReconnecting !== true &&
    conn.UserName === task.account && owner?.account === task.account && owner.connection === conn &&
    owner.nativeSession === conn.Session && owner.remote === conn.FRemoteSession && owner.local === conn.FSession &&
    visible(tab) && tab.classList.contains('x-tab-active'), 'The original Studio session is unavailable');
  if (tab === prepared.tab) ui.requireSession({writable: false, allowNested: true});

  const find = (tid, root = document) => one(exact(tid, root));
  const suffix = (root, tid, {includeHidden = false} = {}) => root && one([...root.querySelectorAll('[data-tid]')].filter(el => {
    const value = el.getAttribute('data-tid');
    return (value === tid || value.endsWith(';' + tid)) && (includeHidden || visible(el));
  }));
  const mainButton = name => find('MF;cntMain;tlbMainToolbar;btn' + name);
  const sections = {
    start: ['AdminStartForm', ''],
    users: ['UserListForm', 'Пользователи'],
    shared_directories: ['SharedDirectoriesForm', 'Общие_папки'],
    dispatcher: ['SessionsManagerForm', 'Диспетчер'],
    server_settings: ['ServerSettingsForm', 'Параметры'],
  };
  const views = Object.entries(sections).map(([name, [form]]) => [name, find(prefix + ';' + form)])
    .filter(([, el]) => el && (card.el?.dom?.contains(el) || card.Controller?.FController?.FView?.el?.dom === el));
  const [section, form] = one(views, 'active administration form') ?? [];
  const navigator = find('MF;MapTreeForm');
  const adminPath = 'Сервер>Администрирование';
  const tree = label => find('MF;MapTreeForm;colNavigation_' + adminPath + (label ? '>' + label : '') + ';TreeText');
  const admin = mainButton('Admin');
  const navigatorToggle = mainButton('Navigator');
  const disabled = el => {
    if (!el) return null;
    const cmp = native(el);
    return cmp?.isDisabled?.() === true || cmp?.disabled === true || el.disabled === true ||
      !!el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]');
  };
  let state = prep.adminInspect;
  const owned = state?.id === id;

  const overlay = expected => ui.classifyOverlays({expectedModal: expected, ownedWizard: expected});
  const idle = (expected, menu = null) => {
    const blocked = overlay(expected);
    need(!blocked.foreignDialogs.length && blocked.menus.every(el => el === menu),
      'Another Studio dialog or menu is open');
    return blocked.blockingMasks.length === 0;
  };
  const clickable = el => {
    need(el && disabled(el) === false && ui.hitPoint(el), 'The administration control is unavailable');
    return el;
  };
  const click = el => clickable(el).click();
  if (stage === 'verify') {
    const proof = prep.adminInspectProof;
    need(idle(navigator), 'The administration cleanup is unconfirmed');
    if (proof?.id === id && proof.tab === tab) return proof.result;
    // The send step records its result before cleanup, which can be blocked by a foreign overlay.
    need(owned && state.dispatched && state.output?.message?.confirmed &&
      (tab === prepared.tab || tab === state.tab) && !visible(state.dialog),
      'The administration receipt is unavailable');
    const result = {output: state.output, effect: true};
    prep.adminInspectProof = {id, tab, result};
    delete prep.adminInspect;
    return result;
  }
  if (stage === 'verify_cleanup') {
    need((!state || owned && !state.dispatched && !(state.navigatorOpened && navigator) &&
      !visible(state.dialog) && !visible(state.menu) && !visible(state.search) && !state.cellEditor?.editing) &&
      idle(navigator), 'The administration cleanup is unconfirmed');
    if (state?.cellEditor) {
      // Recovery observes the scenario tab, so the original settings card can be hidden.
      need(state.form?.isConnected && disabled(suffix(state.form, 'btnSave', {includeHidden: true})) === true,
        'The server settings table is not clean');
    }
    if (owned) delete prep.adminInspect;
    return true;
  }
  if (stage === 'begin') {
    need(!state && prep.adminInspectProof?.id !== id, 'An administration operation is already active');
    state = prep.adminInspect = {id, form, tab, entered: false, navigatorOpened: false};
    return true;
  }
  need(owned, 'The administration operation is unavailable');
  if (stage === 'dispatch_possible') return !!state.dispatched;
  if (state.navigatorOpened && navigator) state.navigatorSeen = true;

  const closeNavigator = () => {
    if (!state.navigatorOpened) return true;
    if (!navigator) return state.navigatorSeen === true;
    if (!idle(navigator)) return false;
    if (!state.navigatorClosing) {
      // The toggle may be under the Navigator's own backdrop.
      if (disabled(navigatorToggle) !== false) return false;
      state.navigatorClosing = true;
      navigatorToggle.click();
    }
    return false;
  };
  const closeDialog = () => {
    if (!state.dialog || !visible(state.dialog)) return true;
    const dialog = state.dialog;
    // Cancel remains the only dialog gesture permitted during cleanup, including under an error.
    if (state.dialogClosing) return false;
    const cancel = suffix(dialog, 'btnCancel') ?? suffix(dialog, 'msgbox;tlb;cancel') ??
      (state.dismissWithHeader ? suffix(dialog, 'p.h;close') : null);
    if (!cancel || disabled(cancel) || !ui.hitPoint(cancel)) return false;
    state.dialogClosing = true;
    click(cancel);
    return !visible(dialog);
  };
  if (stage === 'cleanup') {
    const pending = state.dialogExpected && !state.dialog;
    if (pending) {
      const expected = data({stage: 'owned_dialog', ui, state, request, suffix, overlay});
      if (expected) state.dialog = expected;
      else return null;
    }
    if (!closeDialog() || !closeNavigator()) return null;
    if (state.menu && visible(state.menu)) {
      native(state.menu)?.hide?.();
      if (visible(state.menu)) return null;
    }
    if (state.search && visible(state.search)) {
      const picker = native(suffix(state.search, 'cbxColumns'));
      picker?.collapse?.();
      native(state.search)?.hide?.();
      if (visible(state.search)) return null;
    }
    if (state.cellEditor?.editing) {
      if (state.cellEditor.context?.record !== state.setting) return null;
      state.cellEditor.cancelEdit();
      if (state.cellEditor.editing) return null;
    }
    if (!idle(navigator)) return null;
    if (state.output?.editor?.opened && section === 'server_settings' &&
      !data({stage: 'settings_clean', ui, state, request, section, form, suffix, disabled, idle})) return null;
    return {effect: !!state.dispatched};
  }
  if (stage === 'finish' || stage === 'release') {
    const result = {output: state.output, effect: !!state.dispatched};
    if (stage === 'finish') {
      prep.adminInspectProof = {id, tab, result};
    }
    delete prep.adminInspect;
    return result;
  }

  if (request.command === 'access_status') {
    if (!idle(navigator)) return null;
    if (!navigator && navigatorToggle && !state.navigatorOpened) {
      clickable(navigatorToggle);
      state.navigatorOpened = true;
      navigatorToggle.click();
      return null;
    }
    if (state.navigatorOpened && !navigator) return null;
    state.output = {access: {toolbar_visible: !!admin, tree_visible: !!tree('')}};
    return true;
  }

  if (request.command === 'navigate') {
    if (!idle(navigator)) return null;
    if (section === request.section) {
      state.output = {section};
      return true;
    }
    const label = sections[request.section][1];
    const breadcrumb = find(prefix + ';cnrNaviMode;b.s_' + adminPath);
    if (section === 'start' && !navigator) {
      const local = suffix(form, 'MapTreeForm;colNavigation_' + adminPath + '>' + label + ';TreeText');
      if (state.entered === 'section') return null;
      if (local) {
        state.entered = 'section';
        click(local);
        return null;
      }
      const title = one(all('[data-tid]', form).filter(el =>
        /;title_\d+$/.test(el.getAttribute('data-tid')) && text(el) === label.replaceAll('_', ' ')));
      clickable(title);
      state.entered = 'section';
      title.dispatchEvent(new MouseEvent('dblclick', {bubbles: true, detail: 2}));
      return null;
    }
    const destination = navigator ? tree(label) ?? (!state.entered && tree('')) : breadcrumb ?? admin;
    if (destination) {
      const target = navigator && label && destination === tree(label) ? 'section' : 'start';
      if (state.entered === target) {
        if (section === 'start') closeNavigator();
        return null;
      }
      state.entered = target;
      click(destination);
      return null;
    }
    if (section === 'start' && navigator) {
      closeNavigator();
      return null;
    }
    if (!navigator && !state.navigatorOpened && navigatorToggle) {
      clickable(navigatorToggle);
      state.navigatorOpened = true;
      navigatorToggle.click();
      return null;
    }
    if (state.navigatorOpened && !navigator || state.entered) return null;
    need(false, 'No administration entry is available');
  }

  need(form && form === state.form && tab === state.tab, 'Open the requested administration section first');
  const result = data({stage, ui, state, request, section, form, suffix, disabled, click, clickable, idle, overlay, account: task.account});
  if (!result) return null;
  state.output = {section, ...result};
  return true;
}
