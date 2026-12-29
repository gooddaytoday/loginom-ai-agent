import {requireStorageDestination, storageDirectories, storagePath} from '../storage-policy.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {readStorageFavorites, storageFavoritesCommand} from './storage-browse-favorites.mjs';
import {storageBrowseModel} from './storage-browse-model.mjs';
import {storageBrowseCommand} from './storage-browse-commands.mjs';
import {storageBrowseMenu, storageBrowseColumn, storageBrowseShare} from './storage-browse-menu.mjs';

const key = 'storage.browse';
const string = {type: 'string', minLength: 1, maxLength: 1024};
const bool = {type: 'boolean'};
const entry = studioObjectSchema({
  path: string, name: string, kind: {enum: ['file', 'folder', 'parent']},
  rendered: bool, selected: bool, checked: bool, focused: bool,
  read_only: {type: ['boolean', 'null']}, size_bytes: {type: ['integer', 'null']},
  file_type: {type: ['string', 'null']}, modified_at: {type: ['string', 'null']},
});

const columns = {
  checked: ['colCheck', 'Checked', 'DESC'],
  name: ['colName', null, 'ASC'],
  type: ['colFileType', 'FileType', 'ASC'],
  size: ['colSize', 'Size', 'DESC'],
  modified: ['colLastChangeDate', 'Time', 'DESC'],
  read_only: ['colReadOnly', 'ReadOnly', 'DESC'],
  path: ['colFilePath', 'FilePath', 'ASC'],
  delete: ['colDelete', null, null],
};
const sortDirection = {enum: ['ASC', 'DESC']};
const direction = {enum: [...sortDirection.enum, null]};

const browserArgs = [storageBrowseModel, readStorageFavorites, storageFavoritesCommand, storageBrowseCommand,
  storageBrowseMenu, storageBrowseColumn, storageBrowseShare, makeStudioReceipt];

export const storageBrowseOp = {
  mutates_package: false,
  tool: {
    name: 'dock_storage_browse',
    description: 'Browse assigned Studio Files and Favorites, including exact-path bookmarks. '
      + 'Use open with directory: "/", then navigate one level at a time (enter a visible child folder or configured assigned root first, then its subfolder; do not skip levels from /). '
      + 'See references/studio/storage-browse.md.',
    inputSchema: studioObjectSchema({
      operation_id: STUDIO_ID_SCHEMA,
      command: {enum: [
        'inspect', 'open', 'refresh', 'select', 'extend', 'navigate', 'check_all', 'search', 'check', 'range', 'move',
        'sort', 'return', 'favorites', 'favorites_open', 'favorites_view', 'favorite_add', 'favorite_remove',
        'favorite_go', 'favorite_clear_cancel', 'open_package', 'full_paths', 'context', 'cancel_service', 'column', 'share',
      ]},
      tab_tid: string,
      directory: {...string, description: 'Exact current Files directory. For open, use "/".'},
      name: string,
      destination: {...string, description: 'Exact target folder for navigate: a visible child folder, a visible ancestor breadcrumb, or a configured assigned root (do not skip levels from / to a nested subfolder).'},
      path: string, confirm: bool, on_missing: {enum: ['keep', 'remove']},
      checked: bool, query: {type: 'string', maxLength: 255},
      group: bool, visible: bool, service: {enum: ['publish', 'job']},
      view: {enum: ['tile', 'table']},
      column: {enum: Object.keys(columns).filter(column => column !== 'delete')},
      direction: {...sortDirection, description: 'Exact sort direction. Omit to toggle the visible column.'},
      movement: {enum: ['first', 'last', 'previous', 'next']},
    }, ['operation_id', 'command', 'tab_tid']),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {action_key: key, revision: '1', capability: key, timeout_ms: 10000,
    output_schema: studioObjectSchema({
      document_id: string, tab_tid: string, directory: {type: ['string', 'null']}, complete: bool,
      entry_count: {type: 'integer'}, entries: {type: 'array', items: entry}, package_saved: bool,
      sorters: {type: 'array', items: studioObjectSchema({property: {type: ['string', 'null']}, direction})},
      columns: {type: 'array', items: studioObjectSchema({column: {enum: Object.keys(columns)}, direction})},
      favorites: studioObjectSchema({
        view: {enum: ['tile', 'table']}, count: {type: 'integer'},
        entries: {type: 'array', items: studioObjectSchema({name: string, path: string, kind: {enum: ['file', 'folder']}})},
      }),
      tree: {type: 'array', items: studioObjectSchema({path: string, expanded: bool, leaf: bool})},
      share: studioObjectSchema({absolute: {type: 'string'}, relative: {type: ['string', 'null']}}),
      menu: {type: 'array', items: studioObjectSchema({command: string, label: {type: 'string'}, enabled: bool})},
      service_cancelled: {enum: ['publish', 'job']},
      full_paths: {type: 'string'},
      bookmark_result: {enum: ['removed', 'cancelled', 'missing_kept', 'missing_removed', 'navigated', 'added', 'already_present']},
      controls: {type: 'array', items: studioObjectSchema({control: string, enabled: bool})},
      package_ref: studioObjectSchema({path: string, read_only: bool, already_open: bool}),
      matches: {type: 'array', items: string},
    }, ['document_id', 'tab_tid', 'directory', 'complete', 'entry_count', 'entries', 'sorters', 'columns', 'package_saved']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, {getStorageBinding, studioWorkspace}) {
    const binding = getStorageBinding();
    const metadata = studioWorkspace?.metadata;
    const source = metadata?.workspacePreparation;
    const state = source?.state;
    const {operation_id, ...parameters} = request;
    const url = studioWorkspace?.loginomUrl ? new URL(studioWorkspace.loginomUrl) : null;
    if (!binding?.document_id || !source?.operation_id || !metadata.workspaceReady || state?.status !== 'READY'
      || binding.document_id !== state.document_id || binding.session_id !== metadata.sessionId
      || binding.origin !== url?.origin || binding.loginom_account !== state.loginom_account
      || binding.loginom_build !== '7.4.2' || binding.loginom_build !== state.target?.loginom_build)
      throw Error('A matching prepared Studio storage binding is required');
    const dirs = storageDirectories(binding.directories);
    const roots = [...new Set(Object.values(dirs))];
    function admitDirectory(path) {
      if (path === '/') return;
      const admitted = Object.keys(dirs).some(purpose => {
        try {
          requireStorageDestination(path, dirs, purpose, {directory: true});
          return !/^\/(?:common|temp)(?:\/|$)/i.test(path);
        } catch { return false; }
      });
      if (!admitted) throw Error('The Files directory is outside the assigned directories');
    }
    function admitNativeName(path) {
      const split = path?.lastIndexOf('/') ?? -1;
      const name = path?.slice(split + 1);
      if (!name?.includes('#')) return admitDirectory(path);

      // Allow # only in the final native name under an assigned parent.
      const parent = path.slice(0, split);
      admitDirectory(parent);
      storagePath(parent + '/' + name.replaceAll('#', 'x'));
    }
    if (['favorites', 'favorites_view', 'favorite_remove', 'favorite_go', 'favorite_clear_cancel'].includes(parameters.command)) {
      if (parameters.directory !== undefined) throw Error('Favorites has no current Files directory');
    } else {
      if (parameters.directory !== undefined) admitNativeName(parameters.directory);
      if (parameters.command === 'open' && parameters.directory !== '/')
        throw Error('Open Files expects the root destination /');
      if (parameters.directory === undefined && !['favorites_open', 'return'].includes(parameters.command))
        throw Error('Supply the exact current Files directory');
    }
    if (parameters.command === 'favorite_clear_cancel'
      && (parameters.confirm !== undefined || parameters.path !== undefined)) throw Error('Clear workflow only permits cancellation');
    if (['favorite_add', 'favorite_remove', 'favorite_go'].includes(parameters.command)) {
      if (!parameters.path || parameters.path === '/') throw Error('Choose one exact bookmark path');
      admitNativeName(parameters.path.replace(/\/$/, ''));
      if (parameters.command === 'favorite_remove' && typeof parameters.confirm !== 'boolean')
        throw Error('Choose whether to confirm or cancel bookmark removal');
    }
    if (parameters.command === 'navigate') {
      if (parameters.destination === undefined)
        throw Error('Navigate requires both the current Files directory and a target destination');
      admitNativeName(parameters.destination);
    }
    if (parameters.direction !== undefined && parameters.command !== 'sort')
      throw Error('Direction is only supported by sort');
    if (parameters.command === 'cancel_service' && !['publish', 'job'].includes(parameters.service))
      throw Error('Choose an explicit service form to open and cancel');
    const packagePath = ['open_package', 'cancel_service'].includes(parameters.command)
      ? requireStorageDestination(parameters.directory + '/' + parameters.name, dirs, 'packages') : null;
    if (packagePath && (parameters.name.includes('/') || !/\.lgp$/i.test(parameters.name)))
      throw Error('Supply one exact package file name in the assigned packages directory');
    const checkpoint = {
      sourceOperation: source.operation_id, documentId: binding.document_id, sessionId: binding.session_id,
      origin: binding.origin, pathname: url.pathname, build: binding.loginom_build, account: binding.loginom_account,
      workflowRef: {
        tab_tid: parameters.tab_tid,
        prefix: 'MF;TF' + (parameters.tab_tid.match(/;tb(-\d+)?$/)?.[1] ?? ''),
      },
    };
    return {parameters, checkpoint, browserTask: {...checkpoint, roots, parameters, columns, key, packagePath}};
  },
  browserCode: task => makeStudioBrowserCode(runStorageBrowse, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runStorageBrowse, task, ...browserArgs),
  matchesRecoveryObservation(snapshot, _source, operation) {
    if (!['open', 'return', 'open_package', 'favorites_open', 'favorite_add'].includes(operation.parameters.command)) return;
    const target = operation.outcome?.output?.recovery_tab;
    if (!target && operation.parameters.command === 'favorite_add') return;
    return !!target && snapshot.workflow_ref?.tab_tid === target.tab_tid && snapshot.workflow_ref.prefix === target.prefix;
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const {document_id, tab_tid, directory, complete, entry_count, entries, package_saved} = outcome.output;
    const request = operation.parameters;
    const changesTab = ['open', 'return'].includes(request.command);
    const flexibleTab = ['favorites_open', 'open_package', 'favorite_go', 'favorite_add'].includes(request.command);
    const rootNoOp = request.command === 'open' && directory === '/' && outcome.effect_possible === false;
    const {bookmark_result: result, favorites} = outcome.output;
    let expectedDirectory = request.directory ?? null;
    if (request.command === 'navigate') expectedDirectory = request.destination;
    if (['return', 'open_package', 'favorites_open', 'favorite_add'].includes(request.command)) expectedDirectory = null;
    if (request.command === 'favorite_go' && result === 'navigated')
      expectedDirectory = request.path.slice(0, request.path.lastIndexOf('/'));
    if (document_id !== operation.checkpoint.documentId
      || (!flexibleTab && !rootNoOp && (tab_tid === request.tab_tid) === changesTab)
      || directory !== expectedDirectory || !complete || entry_count !== entries.length || package_saved)
      throw Error('Storage browse receipt differs from the admitted view');
    const containsPath = favorites?.entries.some(entry => entry.path === request.path);
    if ((favorites && favorites.count !== favorites.entries.length)
      || (request.command === 'favorites_open' && !favorites)
      || (request.command === 'favorite_add' && (!['added', 'already_present'].includes(result) || !containsPath))
      || (request.command === 'favorite_remove'
        && (result !== (request.confirm ? 'removed' : 'cancelled') || containsPath !== !request.confirm))
      || (request.command === 'favorite_go' && result !== 'navigated'
        && (request.on_missing === 'remove' ? result !== 'missing_removed' || containsPath !== false
          : result !== 'missing_kept' || !containsPath))
      || (request.command === 'favorite_clear_cancel' && (result !== 'cancelled' || !favorites)))
      throw Error('Favorites receipt differs from the admitted bookmark action');
    if (request.command === 'open_package' && outcome.output.package_ref?.path !== operation.browserTask.packagePath)
      throw Error('Storage package receipt differs from the admitted path');
  },
  redactForLog(record) {
    if (record.status === 'SUCCEEDED') return {...record, output: {
      complete: record.output.complete, entry_count: record.output.entry_count, package_saved: record.output.package_saved,
    }};
    if (record.parameters) return {...record, parameters: {command: record.parameters.command}, checkpoint: null};
    return record;
  },
  uncertainCode: 'STORAGE_BROWSE_UNCONFIRMED',
  inspectInstruction: 'Inspect the same storage operation ID before further action.',
};

async function runStorageBrowse(page, task, runtime, poll, _evaluate, model, readFavorites, favoritesCommand, command, menu, column, share, receipt) {
  function probe(ui, task, model, readFavorites, favoritesCommand, command, menu, column, share, verify) {
    ui.filesOverlays = (formEl, options) => {
      const overlays = ui.classifyOverlays(options);
      const shown = el => !el.closest('.x-hidden-offsets');
      const {expectedModal, expectedMenu} = options ?? {};
      const maskHosts = [formEl, ...(options?.maskHosts ?? [])].filter(Boolean);
      const navigatorModal = expectedModal?.getAttribute('data-tid') === 'MF;MapTreeForm';
      // The navigator uses a sibling mask under MF, outside ExtJS window management.
      const masks = navigatorModal ? overlays.masks : overlays.blockingMasks;
      const blockingMasks = [...new Set([...masks, ...ui.all('.bg-mask-message,.bg-mask-slow')])]
        .filter(mask => {
          if (!shown(mask)) return false;
          if (expectedModal && maskHosts.includes(mask)
            && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg):not(.bg-mask-slow)')) return false;
          if (!mask.matches('.x-mask:not(.x-mask-msg):not(.bg-mask-message):not(.bg-mask-slow)') || ui.text(mask))
            return true;
          const parent = mask.parentElement;
          if (navigatorModal) return parent?.getAttribute('data-tid') !== 'MF' || !parent.contains(expectedModal);
          const headerMask = formEl?.contains(mask) && parent?.matches('.x-column-header');
          const modalMask = expectedModal && (expectedModal.contains(mask) || parent?.contains(expectedModal)
            || formEl && parent?.contains(formEl));
          return !headerMask && !modalMask;
        });
      const dialogs = overlays.dialogs.filter(shown);
      const foreignDialogs = overlays.foreignDialogs.filter(shown);
      const menus = overlays.menus.filter(menu => shown(menu) && menu !== expectedMenu);
      return {dialogs, foreignDialogs, menus, blockingMasks,
        hasBlockingOverlay: !!(foreignDialogs.length || menus.length || blockingMasks.length)};
    };
    const request = task.parameters;
    const changesTab = ['open', 'return', 'open_package', 'favorites_open', 'favorite_go', 'favorite_add'].includes(request.command);
    const output = (state, details = {}) => {
      if (state.favorites) state.prep.storageBrowseFavorites = {
        prepared: state.prepared, card: state.card, tab: state.tab, view: state.favorites,
      };
      return {
        document_id: task.documentId, tab_tid: state.tabTid, directory: state.directory ?? null, complete: true,
        entry_count: state.entries?.length ?? 0, entries: state.entries ?? [],
        sorters: state.sorters ?? [], columns: (state.headers ?? []).map(({column, direction}) => ({column, direction})),
        ...(state.favorites ? {favorites: {view: state.favorites.mode, count: state.favorites.entries.length,
          entries: state.favorites.entries}} : {}),
        ...(state.tree ? {tree: state.tree} : {}),
        ...(state.controls ? {controls: state.controls} : {}),
        ...details,
      };
    };
    let started = verify;
    try {
      const prep = globalThis.__loginomDockPreparationV1;
      const attempt = verify ? prep?.storageBrowseAttempt ?? prep?.storageBrowseVerified : null;
      const planInFlight = attempt?.id === task.operationId ? attempt.plan : null;
      const expectedModal = planInFlight?.dialog?.();
      const expectedMenu = planInFlight?.menu?.();
      const current = model(ui, task, readFavorites, {expectedModal, expectedMenu}, verify);
      const context = {card: current.card, tab: current.tab, form: current.form, directory: current.directory};
      if (verify) {
        ui.need(attempt?.id === task.operationId && attempt.workspace === current.workspace
          && attempt.prepared === current.prepared && attempt.command === request.command, 'The Files preparation changed');
        const transition = {card: current.card, tab: current.tab, controller: current.controller,
          form: current.controller?.FController, workflow: current.controller?.Node?.data?.node,
          package: current.activePackage, tab_tid: current.tabTid, prefix: current.prefix};
        // Retain native objects from the original gesture. Recovery can only read this binding.
        if (!task.verifyOnly && !attempt.transition && attempt.plan.recoveryTarget?.(current))
          attempt.transition = transition;
        if (task.verifyOnly && ['favorites_open', 'favorite_add'].includes(request.command) && attempt.plan.perform)
          ui.need(attempt.transition, 'No Favorites surface was bound by the opening gesture');
        if (attempt.transition)
          ui.need(Object.keys(transition).every(key => transition[key] === attempt.transition[key]),
            'The bound transition target changed');
        const waitingFor = attempt.transition ? {tab_tid: current.tabTid, prefix: current.prefix} : null;
        const waiting = () => {
          const permissionDenied = attempt.plan.permissionDenied?.() === true;
          return permissionDenied || waitingFor ? {waiting: true, waitingFor, permissionDenied} : null;
        };
        if (current.busy) return waiting();
        if (attempt.verified) {
          const prior = attempt.verified;
          ui.need(prior.card === current.card && prior.tab === current.tab && prior.form === current.form
            && prior.directory === current.directory, 'The verified Files view changed');
        } else if ((task.verifyOnly && !attempt.transition) || !changesTab) {
          ui.need(attempt.card === current.card && attempt.tab === current.tab, 'The original Files tab changed');
          if (!changesTab)
            ui.need(current.form === attempt.form && [attempt.directory, attempt.plan.destination].includes(current.directory),
              'The Files form or address changed');
        }
        if (!task.verifyOnly && attempt.plan.advance?.(current, expectedModal))
          return attempt.plan.permissionDenied?.() === true ? waiting() : null;
        if (expectedModal || expectedMenu
          || ((attempt.plan.perform || attempt.plan.verified) && !attempt.plan.verified?.(current))) return waiting();
        const serviceForbidden = attempt.plan.permissionDenied?.() === true;
        const result = serviceForbidden ? null : output(current, attempt.plan.result?.(current) ?? attempt.plan.details);
        current.prep.storageBrowseVerified = {...attempt, verified: context};
        delete current.prep.storageBrowseAttempt;
        return {output: result, started: !!attempt.plan.perform, serviceForbidden};
      }
      ui.need(!current.busy && current.tabTid === request.tab_tid
        && (request.command === 'open'
          || (request.directory === undefined && ['return', 'favorites_open'].includes(request.command))
          || current.directory === request.directory),
        'Expected an idle Files tab at the exact requested directory');
      ui.need(!current.prep.storageBrowseAttempt, 'A previous Files gesture is unverified');
      if (request.command === 'favorites') ui.need(current.favorites, 'The active Favorites model is unavailable');
      const handlers = {favorites_open: favoritesCommand, favorite_add: favoritesCommand, favorite_remove: favoritesCommand,
        favorite_go: favoritesCommand, favorite_clear_cancel: favoritesCommand, context: menu, cancel_service: menu,
        column, share};
      const readOnly = ['inspect', 'favorites'].includes(request.command);
      const plan = readOnly ? {} : (handlers[request.command] ?? command)(ui, current, request, task, readFavorites);
      const reservation = {id: task.operationId, command: request.command,
        prepared: current.prepared, workspace: current.workspace, ...context, plan};
      if (!plan.perform) {
        current.prep.storageBrowseVerified = {...reservation, verified: context};
        return {output: output(current, plan.details)};
      }
      current.prep.storageBrowseAttempt = reservation;
      started = true;
      plan.perform();
      return {started};
    } catch {
      return {failed: true, started};
    }
  }

  const step = verify => {
    const serialized = JSON.stringify(task);
    const args = ['(' + runtime + ')(' + serialized + ')', serialized, model, readFavorites, favoritesCommand, command, menu, column, share, verify];
    return page.evaluate('(' + probe + ')(' + args.join(',') + ')');
  };
  let recoveryTab;
  let permissionDenied = task.verifyOnly && task.verifyCleanupOnly === true
    && task.parameters.command === 'cancel_service' && task.parameters.service === 'job';
  const checkResult = async () => {
    const result = await step(true);
    if (result?.permissionDenied) permissionDenied = true;
    if (result?.waitingFor) recoveryTab = result.waitingFor;
    return result?.waiting ? null : result;
  };
  let effectPossible = false;
  try {
    effectPossible = task.verifyOnly ? !task.verifyNoOp && !task.verifyCleanupOnly
      : !['inspect', 'favorites', 'full_paths'].includes(task.parameters.command);
    let result;
    if (task.verifyOnly) {
      result = await poll(page, task.deadline, checkResult, {label: 'verified Files state'});
      effectPossible = result.started === true;
    } else {
      const initial = await step(false);
      effectPossible = initial.started === true;
      result = initial.failed || !effectPossible
        ? initial : await poll(page, task.deadline, checkResult, {label: 'verified Files state'});
    }
    if (result.serviceForbidden) return receipt(task, {actionKey: task.key, status: 'NOT_APPLIED',
      effectPossible: false, cleanupComplete: true, code: 'STORAGE_SERVICE_FORBIDDEN',
      message: 'The current Loginom user lacks permission to schedule package execution. The dialog was closed.'});
    if (result.output) return receipt(task, {actionKey: task.key, status: 'SUCCEEDED',
      effectPossible, output: result.output});
  } catch {
    // A disconnected evaluation can lose its response after dispatching the gesture.
  }
  if (!task.verifyOnly && task.parameters.command === 'share') {
    try {
      // The gesture deadline must not prevent closing its own popup.
      const {cleaned} = await page.evaluate(operationId => {
        const prep = globalThis.__loginomDockPreparationV1;
        const attempt = prep?.storageBrowseAttempt;
        if (attempt?.id !== operationId || attempt.command !== 'share') return {cleaned: false};
        if (!attempt.plan.cleanup() || attempt.plan.menu()) return {cleaned: false};
        delete prep.storageBrowseAttempt;
        return {cleaned: true};
      }, task.operationId);
      if (cleaned) return receipt(task, {actionKey: task.key, status: 'NOT_APPLIED',
        effectPossible: false, cleanupComplete: true, code: 'STORAGE_BROWSE_PRECONDITION',
        message: 'The Share popup did not populate before the deadline and was closed.'});
    } catch {
      // Leave the gesture unconfirmed when the cleanup response is unavailable.
    }
  }
  if (permissionDenied) return receipt(task, {actionKey: task.key, status: 'NOT_APPLIED',
    effectPossible: false, cleanupComplete: false, code: 'STORAGE_SERVICE_FORBIDDEN',
    message: 'The current Loginom user lacks permission to schedule package execution. Waiting for the dialog to close.'});
  return receipt(task, {actionKey: task.key, effectPossible, cleanupComplete: !effectPossible,
    status: effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED',
    output: recoveryTab ? {recovery_tab: recoveryTab} : {},
    code: effectPossible ? 'STORAGE_BROWSE_UNCONFIRMED' : 'STORAGE_BROWSE_PRECONDITION',
    message: effectPossible ? 'The Files gesture was not verified. Inspect this operation before continuing.'
      : 'The exact tab, address, model or control could not be verified.'});
}
