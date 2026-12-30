import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {workspaceTabsState} from './workspace-tabs-state.mjs';
import {workspaceTabsInStudio} from './workspace-tabs-browser.mjs';
import {closeWorkspaceTab} from './workspace-tabs-close.mjs';
import {navigateWorkspaceTabs} from './workspace-tabs-navigation.mjs';
import {workspaceHomeAction} from './workspace-tabs-home.mjs';
import {readWorkspaceGrid} from './workspace-tabs-grid.mjs';
import {activateWorkspacePackage} from './workspace-tabs-packages.mjs';
import {requireStorageDestination, storageDirectories} from '../storage-policy.mjs';
import {parseShareUrl, shareTargetPatterns} from './package-open-url.mjs';

const actionKey = 'workspace.tabs';
const text = {type: 'string'};
const bool = {type: 'boolean'};
const integer = {type: 'integer', minimum: 0};
const nullable = schema => ({anyOf: [schema, {type: 'null'}]});
const list = items => ({type: 'array', items});
const scalar = {type: ['string', 'number', 'boolean', 'null']};
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA,
  command: {enum: ['inspect', 'select', 'close', 'close_package', 'home', 'about',
    'scroll', 'history', 'breadcrumb', 'return_parent', 'tab_key', 'home_dialog_cancel', 'home_create_draft',
    'home_open_file', 'recent_open', 'recent_remove', 'packages', 'package_list_activate', 'package_list_open_cancel']}};
const tabId = {type: 'string', pattern: '^MF;cntMain;cntWorkspace;Workspace;t\\.br;tb(?:-[1-9][0-9]*)?$'};
const snapshot = {
  observation_id: STUDIO_ID_SCHEMA,
  tabs: list(studioObjectSchema({
    tab_tid: tabId, card_tid: text, title: text, icon: nullable(text), form_tid: nullable(text),
    active: bool, focused: bool, closable: bool, close_label: nullable(text), tooltip: nullable(text),
    visibility: {enum: ['full', 'partial', 'clipped']},
    package_index: nullable(integer), package_path: nullable(text), navigation_path: list(studioObjectSchema({tid: text, label: text})),
  })),
  packages: list(studioObjectSchema({name: text, path: nullable(text), read_only: nullable(bool)})),
  active_tab_tid: nullable(tabId),
  active_focus: {enum: ['header', 'diagram', 'card', 'outside']},
  document_title: text,
  scroll_left: {type: 'number'},
  blocked: bool,
  route_consistent: nullable(bool),
};

async function runWorkspaceTabs(page, task, runtime, _poll, _evaluate, state, browser, receipt, parseShare, sharePatterns, closeTab, navigate, homeAction, readGrid, activatePackage) {
  const serialized = JSON.stringify(task);
  const first = await page.evaluate(`(async () => {
    const prep = globalThis.__loginomDockPreparationV1;
    const iterator = (${browser})((${runtime})(${serialized}), ${serialized}, ${state}, ${parseShare},
      ${JSON.stringify(sharePatterns)}, ${closeTab}, ${navigate}, ${homeAction}, ${readGrid}, ${activatePackage});
    const next = await iterator.next();
    if (!next.done) {
      prep.workspaceTabsGesture = {id: ${JSON.stringify(task.operationId)}, iterator};
    }
    return next;
  })()`);
  if (first.done) return receipt(task, {actionKey: task.actionKey, ...first.value});

  let clicked = false;
  try {
    const {x, y, button} = first.value;
    if (Date.now() < task.deadline) {
      await page.mouse.click(x, y, {button});
      clicked = true;
    }
  } catch {
    // Let the browser settle the failed gesture with effect_possible set.
  }
  const next = await page.evaluate(`(async () => {
    const prep = globalThis.__loginomDockPreparationV1;
    const pending = prep?.workspaceTabsGesture;
    if (pending?.id !== ${JSON.stringify(task.operationId)}) return null;
    delete prep.workspaceTabsGesture;
    return pending.iterator.next(${clicked});
  })()`);
  if (next?.done) return receipt(task, {actionKey: task.actionKey, ...next.value});
  return receipt(task, {actionKey: task.actionKey, status: 'AMBIGUOUS', effectPossible: true,
    cleanupComplete: false, code: 'WORKSPACE_RECENT_GESTURE_UNCONFIRMED'});
}

const browserArgs = [workspaceTabsState, workspaceTabsInStudio, makeStudioReceipt,
  parseShareUrl, shareTargetPatterns, closeWorkspaceTab, navigateWorkspaceTabs, workspaceHomeAction, readWorkspaceGrid,
  activateWorkspacePackage];
const closeModes = ['keep_package', 'close_clean_package', 'cancel_package_close', 'dismiss_save_prompt', 'discard_package'];
const packageGestures = ['double_click', 'enter', 'ctrl_enter', 'alt_enter', 'shift_enter'];

export const workspaceTabsOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_workspace_tabs',
    description: 'Inspect the full Studio tab strip and package owners, or select or close an observed tab. Close keeps the package by default. See references/studio/workspace-tabs.md.',
    inputSchema: studioObjectSchema({operation_id: STUDIO_ID_SCHEMA, ...identity,
      observation_id: {...STUDIO_ID_SCHEMA, description: 'Required for every command except inspect; omit for inspect.'},
      tab_tid: {...tabId, description: 'Required only for select, close, and close_package; omit for all other commands including return_parent.'},
      close_mode: {enum: closeModes, description: 'Optional for close only (default keep_package); omit for close_package and all other commands.'},
      confirm_discard: {const: true, description: 'Required (true) only when close_mode is discard_package; omit otherwise.'},
      direction: {enum: ['left', 'right', 'back', 'forward', 'up'],
        description: 'Required for scroll/tab_key ("left" | "right") and history ("back" | "forward" | "up"); omit otherwise.'},
      crumb_tid: {type: 'string', maxLength: 2048,
        description: 'Required for breadcrumb only (observed navigation_path tid); omit otherwise.'},
      dialog: {enum: ['create', 'open'], description: 'Required for home_dialog_cancel only ("create" | "open"); omit otherwise.'},
      modifier: {enum: ['plain', 'ctrl', 'middle', 'context'],
        description: 'Required for home_dialog_cancel, home_create_draft, home_open_file, packages ("plain" | "ctrl") and recent_open ("plain" | "ctrl" | "middle" | "context"); omit otherwise.'},
      package_path: {type: 'string', maxLength: 1024, description: 'Required for home_open_file, recent_open, and recent_remove; omit otherwise.'},
      row_id: {type: 'string', minLength: 1, maxLength: 1024,
        description: 'Required for recent_open, recent_remove, and package_list_activate; omit otherwise.'},
      gesture: {enum: packageGestures, description: 'Required for package_list_activate only; omit otherwise.'},
    }, ['operation_id', 'document_id', 'command']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 15_000,
    output_schema: studioObjectSchema({...identity, workflow_id: nullable(STUDIO_ID_SCHEMA), ...snapshot, package_saved: {const: false},
      close_result: {enum: ['tab_closed', 'package_retained', 'package_unloaded']},
      recent: list(studioObjectSchema({id: text, path: text, name: text, favorite: bool, opened_at: text})),
      package_list: studioObjectSchema({
        rows: list(studioObjectSchema({id: text, package_index: integer, path: nullable(text), name: text,
          index: {type: 'integer'}, version: scalar, locale: scalar, published: scalar})),
        selected_ids: list(text),
        controls: studioObjectSchema({
          btnCreate: nullable(bool), btnOpen: nullable(bool), btnAutoSave: nullable(bool), btnPublish: nullable(bool),
          btnEdit: nullable(bool), btnSave: nullable(bool), btnSaveAll: nullable(bool), btnClose: nullable(bool), btnCloseAll: nullable(bool),
        }),
      }),
      file_unchanged: {const: true},
      package_list_result: studioObjectSchema({row_id: text, list_tab_tid: tabId, package_index: integer, activated: bool}),
    }, [...Object.keys(identity), ...Object.keys(snapshot), 'package_saved']),
  },
  prepare(request, context) {
    const inspect = request.command === 'inspect';
    if (inspect && Object.hasOwn(request, 'observation_id')) {
      throw Error('Omit observation_id for inspect.');
    }
    if (!inspect && !request.observation_id) {
      throw Error('Supply a current observation_id from inspect or the previous dock_workspace_tabs response.');
    }
    const needsTarget = ['select', 'close', 'close_package'].includes(request.command);
    if (needsTarget && !request.tab_tid) {
      throw Error('Supply tab_tid for select, close, and close_package.');
    }
    if (!needsTarget && Object.hasOwn(request, 'tab_tid')) {
      throw Error('Omit tab_tid for commands other than select, close, and close_package.');
    }
    const directions = ['scroll', 'tab_key'].includes(request.command) ? ['left', 'right']
      : request.command === 'history' ? ['back', 'forward', 'up'] : [];
    if (directions.length ? !directions.includes(request.direction) : Object.hasOwn(request, 'direction')) {
      throw Error('Scroll and tab_key require left/right. History requires back/forward/up.');
    }
    if ((request.command === 'breadcrumb') !== Boolean(request.crumb_tid)) {
      throw Error('Breadcrumb requires an observed crumb_tid');
    }
    const cancelsPicker = request.command === 'home_dialog_cancel';
    const opensRecent = request.command === 'recent_open';
    const targetsRecent = opensRecent || request.command === 'recent_remove';
    const opensFile = request.command === 'home_open_file';
    const activatesPackage = request.command === 'package_list_activate';
    const modifiesClick = cancelsPicker || opensRecent || opensFile || ['home_create_draft', 'packages'].includes(request.command);
    const modifiers = opensRecent ? ['plain', 'ctrl', 'middle', 'context'] : ['plain', 'ctrl'];
    if (cancelsPicker !== Object.hasOwn(request, 'dialog')
      || (cancelsPicker && !['create', 'open'].includes(request.dialog))) {
      throw Error('Supply dialog ("create" | "open") for home_dialog_cancel; omit dialog otherwise.');
    }
    if (modifiesClick && !modifiers.includes(request.modifier)) {
      throw Error(`Supply modifier (${modifiers.join(' | ')}) for ${request.command}.`);
    }
    if (!modifiesClick && Object.hasOwn(request, 'modifier')) {
      throw Error(`Omit modifier for ${request.command}.`);
    }
    if ((targetsRecent || opensFile) !== Boolean(request.package_path)
      || (targetsRecent || activatesPackage) !== Boolean(request.row_id)) {
      throw Error('Use the exact package_path for a file and an observed row_id for a grid action');
    }
    if (activatesPackage !== packageGestures.includes(request.gesture)) {
      throw Error('Package list activation requires a row gesture');
    }
    if (Object.hasOwn(request, 'close_mode')) {
      if (request.command !== 'close') {
        throw Error('Omit close_mode for close_package and other commands; close_mode is valid only for close.');
      }
      if (!closeModes.includes(request.close_mode)) throw Error('Invalid close_mode for close.');
    }
    if (request.close_mode === 'discard_package' ? request.confirm_discard !== true : Object.hasOwn(request, 'confirm_discard')) {
      throw Error('discard_package requires confirm_discard: true; omit confirm_discard otherwise.');
    }
    const {metadata, loginomUrl} = context.studioWorkspace;
    const preparation = metadata.workspacePreparation;
    const state = preparation?.state;
    const {origin, pathname} = new URL(loginomUrl);
    const binding = context.getStorageBinding?.();
    const directories = binding && binding.document_id === request.document_id
      && binding.session_id === metadata.sessionId && binding.origin === origin
      && binding.loginom_build === state?.target?.loginom_build && binding.loginom_account === state?.loginom_account
      ? storageDirectories(binding.directories) : null;
    if (targetsRecent || opensFile) requireStorageDestination(request.package_path, directories, 'packages');
    const extraTask = {actionKey, packagesRoot: directories?.packages ?? null};
    if (state?.workflow_ref || request.workflow_id) {
      return prepareStudioScenario(request, context, {writable: false, extraTask});
    }
    if (metadata.workspaceReady !== true || state?.status !== 'READY' || state.document_id !== request.document_id
      || state.target?.loginom_build !== '7.4.2' || !state.loginom_account || !metadata.sessionId || !preparation.operation_id) {
      throw Error('A matching prepared Studio document is required');
    }
    // Share may prepare a package page without issuing a graph reference.
    const checkpoint = {origin, pathname, documentId: state.document_id, workflowRef: {},
      account: state.loginom_account, sessionId: metadata.sessionId, sourceOperation: preparation.operation_id,
      build: state.target.loginom_build};
    const {operation_id: _operationId, ...parameters} = request;
    return {parameters, checkpoint, browserTask: {...checkpoint, parameters, ...extraTask}};
  },
  browserCode: task => makeStudioBrowserCode(runWorkspaceTabs, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runWorkspaceTabs, task, ...browserArgs),
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    const listResult = output.package_list_result;
    const activates = ['double_click', 'enter'].includes(parameters.gesture);
    const activeTab = output.tabs.find(tab => tab.active);
    const listTab = output.tabs.find(tab => tab.tab_tid === listResult?.list_tab_tid);
    if (Object.keys(identity).some(key => (parameters[key] ?? null) !== output[key])
      || output.package_saved !== false || (parameters.command === 'inspect' && result.effect_possible)
      || (parameters.command === 'select' && output.active_tab_tid !== parameters.tab_tid)
      || (parameters.command === 'home' && !output.tabs.find(tab => tab.active)?.form_tid?.endsWith(';HomePage'))
      || (parameters.command === 'about' && !output.tabs.find(tab => tab.active)?.form_tid?.endsWith(';About'))
      || (['packages', 'package_list_open_cancel'].includes(parameters.command)
        && (!output.package_list || !output.tabs.find(tab => tab.active)?.form_tid?.endsWith(';PackagesListForm')))
      || (parameters.command === 'recent_remove' && (!result.effect_possible || output.file_unchanged !== true
        || !output.recent || output.recent.some(row => row.id === parameters.row_id)))
      || (parameters.command === 'package_list_activate'
        && (!result.effect_possible || listResult?.row_id !== parameters.row_id || listResult.activated !== activates
          || (activates
            ? activeTab?.package_index !== listResult.package_index || !activeTab?.form_tid
              || activeTab.form_tid.endsWith(';PackagesListForm')
              || (listResult.list_tab_tid === output.active_tab_tid || !listTab
                ? ![';PackageListForm', ';PackageForm', ';ModelForm'].some(suffix => activeTab.form_tid.endsWith(suffix))
                : !listTab?.form_tid?.endsWith(';PackagesListForm'))
            : output.active_tab_tid !== listResult.list_tab_tid || !listTab?.form_tid?.endsWith(';PackagesListForm'))))

      || (['home_create_draft', 'home_open_file', 'recent_open'].includes(parameters.command)
        && (!result.effect_possible || output.tabs.find(tab => tab.active)?.package_path !== (parameters.package_path ?? null)
          || output.tabs.some(tab => tab.form_tid?.endsWith(';HomePage')) !== ['ctrl', 'middle'].includes(parameters.modifier)))
      || (parameters.command === 'close' && (!result.effect_possible || !output.close_result
        || output.tabs.some(tab => tab.tab_tid === parameters.tab_tid)))
      || (parameters.command === 'close_package' && (!result.effect_possible || output.close_result !== 'package_unloaded'
        || output.tabs.some(tab => tab.tab_tid === parameters.tab_tid)))
      || (output.tabs.find(tab => tab.active)?.tab_tid ?? null) !== output.active_tab_tid) {
      throw Error('Workspace tab receipt differs from the admitted request');
    }
  },
  uncertainCode: 'WORKSPACE_TABS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original workspace tab operation before issuing another command.',
};
