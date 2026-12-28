import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode,
  makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {workspaceTabsState} from './workspace-tabs-state.mjs';
import {workspaceTabsInStudio} from './workspace-tabs-browser.mjs';
import {closeWorkspaceTab} from './workspace-tabs-close.mjs';
import {navigateWorkspaceTabs} from './workspace-tabs-navigation.mjs';
import {parseShareUrl, shareTargetPatterns} from './package-open-url.mjs';

const actionKey = 'workspace.tabs';
const text = {type: 'string'};
const bool = {type: 'boolean'};
const integer = {type: 'integer', minimum: 0};
const nullable = schema => ({anyOf: [schema, {type: 'null'}]});
const list = items => ({type: 'array', items});
const identity = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA,
  command: {enum: ['inspect', 'select', 'close', 'close_package', 'home', 'about',
    'scroll', 'history', 'breadcrumb', 'return_parent', 'tab_key']}};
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

async function runWorkspaceTabs(page, task, runtime, _poll, _evaluate, state, browser, receipt, parseShare, sharePatterns, closeTab, navigate) {
  const serialized = JSON.stringify(task);
  const result = await page.evaluate(
    `(${browser})((${runtime})(${serialized}), ${serialized}, ${state}, ${parseShare}, ${JSON.stringify(sharePatterns)}, ${closeTab}, ${navigate})`,
  );
  return receipt(task, {actionKey: task.actionKey, ...result});
}

const browserArgs = [workspaceTabsState, workspaceTabsInStudio, makeStudioReceipt,
  parseShareUrl, shareTargetPatterns, closeWorkspaceTab, navigateWorkspaceTabs];
const closeModes = ['keep_package', 'close_clean_package', 'cancel_package_close', 'dismiss_save_prompt', 'discard_package'];

export const workspaceTabsOp = {
  mutates_package: false,
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  tool: {
    name: 'dock_workspace_tabs',
    description: 'Inspect the full Studio tab strip and package owners, or select or close an observed tab. Close keeps the package by default. See references/studio/workspace-tabs.md.',
    inputSchema: studioObjectSchema({operation_id: STUDIO_ID_SCHEMA, ...identity,
      observation_id: STUDIO_ID_SCHEMA, tab_tid: tabId,
      close_mode: {enum: closeModes}, confirm_discard: {const: true},
      direction: {enum: ['left', 'right', 'back', 'forward', 'up']},
      crumb_tid: {type: 'string', maxLength: 2048},
    }, ['operation_id', 'document_id', 'command']),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 15_000,
    output_schema: studioObjectSchema({...identity, workflow_id: nullable(STUDIO_ID_SCHEMA), ...snapshot, package_saved: {const: false},
      close_result: {enum: ['tab_closed', 'package_retained', 'package_unloaded']},
    }, [...Object.keys(identity), ...Object.keys(snapshot), 'package_saved']),
  },
  prepare(request, context) {
    const needsTarget = ['select', 'close', 'close_package'].includes(request.command);
    if ((request.command !== 'inspect') !== Boolean(request.observation_id) || needsTarget !== Boolean(request.tab_tid)) {
      throw Error('Commands require a current observation_id. Select and close also require tab_tid.');
    }
    const directions = ['scroll', 'tab_key'].includes(request.command) ? ['left', 'right']
      : request.command === 'history' ? ['back', 'forward', 'up'] : [];
    if (directions.length ? !directions.includes(request.direction) : Object.hasOwn(request, 'direction')) {
      throw Error('Scroll and tab_key require left/right. History requires back/forward/up.');
    }
    if ((request.command === 'breadcrumb') !== Boolean(request.crumb_tid)) {
      throw Error('Breadcrumb requires an observed crumb_tid');
    }
    if (Object.hasOwn(request, 'close_mode') && (request.command !== 'close' || !closeModes.includes(request.close_mode))
      || (request.close_mode === 'discard_package') !== (request.confirm_discard === true)) {
      throw Error('An explicit close mode is required for package unload; discard requires confirm_discard:true');
    }
    const {metadata, loginomUrl} = context.studioWorkspace;
    const preparation = metadata.workspacePreparation;
    const state = preparation?.state;
    if (state?.workflow_ref || request.workflow_id) {
      return prepareStudioScenario(request, context, {writable: false, extraTask: {actionKey}});
    }
    if (metadata.workspaceReady !== true || state?.status !== 'READY' || state.document_id !== request.document_id
      || state.target?.loginom_build !== '7.4.2' || !state.loginom_account || !metadata.sessionId || !preparation.operation_id) {
      throw Error('A matching prepared Studio document is required');
    }
    // Share may prepare a package page without issuing a graph reference.
    const {origin, pathname} = new URL(loginomUrl);
    const checkpoint = {origin, pathname, documentId: state.document_id, workflowRef: {},
      account: state.loginom_account, sessionId: metadata.sessionId, sourceOperation: preparation.operation_id,
      build: state.target.loginom_build};
    const {operation_id: _operationId, ...parameters} = request;
    return {parameters, checkpoint, browserTask: {...checkpoint, parameters, actionKey}};
  },
  browserCode: task => makeStudioBrowserCode(runWorkspaceTabs, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runWorkspaceTabs, task, ...browserArgs),
  validateReceipt({parameters}, result) {
    if (result.status !== 'SUCCEEDED') return;
    const {output} = result;
    if (Object.keys(identity).some(key => (parameters[key] ?? null) !== output[key])
      || output.package_saved !== false || (parameters.command === 'inspect' && result.effect_possible)
      || (parameters.command === 'select' && output.active_tab_tid !== parameters.tab_tid)
      || (parameters.command === 'home' && !output.tabs.find(tab => tab.active)?.form_tid?.endsWith(';HomePage'))
      || (parameters.command === 'about' && !output.tabs.find(tab => tab.active)?.form_tid?.endsWith(';About'))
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
