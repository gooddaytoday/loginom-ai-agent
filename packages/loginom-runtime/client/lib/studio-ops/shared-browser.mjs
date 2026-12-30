export const STUDIO_ID_SCHEMA = {
  type: 'string',
  pattern: '^[A-Za-z0-9_.:{}-]{1,128}$',
};

export const STUDIO_GUID_SCHEMA = {
  type: 'string',
  pattern: '^([0-9a-fA-F-]{36}|\\{[0-9a-fA-F-]{36}\\})$',
};

export const STUDIO_NAME_SCHEMA = {
  type: 'string',
  pattern: '^[A-Za-z_][A-Za-z0-9_]{0,127}$',
};

export function studioObjectSchema(properties, required = Object.keys(properties)) {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    required,
  };
}

export function prepareStudioScenario(
  request,
  context,
  { writable = true, headlessOnly = false, build = '7.4.2', extraTask = null } = {},
) {
  const { metadata, loginomUrl } = context.studioWorkspace;
  if (headlessOnly && metadata.browserWindowMode !== 'headless') {
    throw Error('This Studio operation requires an isolated headless CLI browser');
  }
  const source = metadata.workspacePreparation;
  const state = source?.state;
  const workflowRef = state?.workflow_ref;
  const hasMatchingWorkspace =
    metadata.workspaceReady &&
    state?.status === 'READY' &&
    state.document_id === request.document_id &&
    workflowRef?.workflow_id === request.workflow_id &&
    metadata.workflowRef?.workflow_id === request.workflow_id &&
    Boolean(state.loginom_account) &&
    (!build || state.target?.loginom_build === build) &&
    (!writable || state.package_ref?.read_only === false);

  if (!hasMatchingWorkspace) {
    throw Error(
      writable
        ? 'A matching writable prepared Studio scenario is required'
        : 'A matching prepared Studio scenario is required',
    );
  }

  const { operation_id: _operationId, ...parameters } = request;
  const url = new URL(loginomUrl);
  const checkpoint = {
    sourceOperation: source.operation_id,
    documentId: state.document_id,
    workflowRef,
    sessionId: metadata.sessionId,
    account: state.loginom_account,
    build: state.target?.loginom_build ?? build,
    packagePath: state.package_ref?.path ?? null,
    origin: url.origin,
    pathname: url.pathname,
  };
  const browserTask = {
    ...checkpoint,
    parameters,
    ...(extraTask ?? {}),
  };
  return { parameters, checkpoint, browserTask };
}

export function makeStudioReceipt(
  task,
  {
    actionKey,
    revision = '1',
    status,
    output = {},
    effectPossible = false,
    cleanupComplete = true,
    code = null,
    message = null,
    phase = null,
    trace = [],
    allowPackageSaved = false,
  },
) {
  const resolvedPhase =
    phase ??
    (status === 'SUCCEEDED' ? 'verified' : effectPossible ? 'unverified' : 'preconditions');
  const hasPackageSaved =
    output && typeof output === 'object' && output.package_saved !== undefined;
  const packageSavedAllowed = allowPackageSaved === true && output?.package_saved === true;
  if (
    status === 'SUCCEEDED' &&
    hasPackageSaved &&
    output.package_saved !== false &&
    !packageSavedAllowed
  ) {
    return {
      status: 'AMBIGUOUS',
      output: { ...output },
      action_key: actionKey,
      action_revision: revision,
      operation_id: task.operationId,
      phase: 'unverified',
      effect_possible: true,
      cleanup_complete: false,
      trace,
      error: {
        code: 'UNEXPECTED_PACKAGE_SAVE',
        message: 'Studio operation cannot return SUCCEEDED when package_saved is not false',
      },
    };
  }
  const safeOutput =
    status === 'SUCCEEDED'
      ? { ...output, package_saved: packageSavedAllowed ? true : false }
      : output;
  return {
    status,
    output: safeOutput,
    action_key: actionKey,
    action_revision: revision,
    operation_id: task.operationId,
    phase: resolvedPhase,
    effect_possible: effectPossible,
    cleanup_complete: cleanupComplete,
    trace,
    error: code ? { code, message: message ?? code } : null,
  };
}

export async function pollStudioUntil(
  page,
  deadline,
  stepFn,
  { intervalMs = 80, label = 'Studio state' } = {},
) {
  while (Date.now() < deadline) {
    const value = await stepFn();
    if (value !== null && value !== undefined && value !== false) return value;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await page.waitForTimeout(Math.min(intervalMs, remaining));
  }
  throw Error(`Timed out waiting for ${label}`);
}

export function evaluateStudio(page, task, runtimeFn, surfaceFn, payload = {}) {
  const expr = `(${surfaceFn.toString()})((${runtimeFn.toString()})(${JSON.stringify(task)}),${JSON.stringify(payload)})`;
  return page.evaluate(expr);
}

export function makeStudioBrowserCode(runnerFn, task, ...extraFns) {
  const extras = extraFns.map((fn) => (typeof fn === 'function' ? fn.toString() : JSON.stringify(fn)));
  const args = [
    'page',
    JSON.stringify(task),
    studioBrowserRuntime.toString(),
    pollStudioUntil.toString(),
    evaluateStudio.toString(),
    ...extras,
  ];
  return `(${runnerFn.toString()})(${args.join(',')})`;
}

export function makeStudioVerifyCode(runnerFn, task, ...extraFns) {
  return `async page=>${makeStudioBrowserCode(runnerFn, { ...task, verifyOnly: true }, ...extraFns)}`;
}

// Self-contained browser runtime serialized into Playwright page.evaluate calls.
// Covers the shared Studio 7.4.2 ExtJS invariants so component ops stay small and uniform.
export function studioBrowserRuntime(task) {
  const need = (condition, message) => {
    if (!condition) throw Error(message);
  };

  const text = (element) => element?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const visible = (element) => {
    if (!element || !element.isConnected) return false;
    if (typeof element.checkVisibility === 'function') {
      return element.checkVisibility({ checkVisibilityCSS: true });
    }
    const style = typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(element) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    const rect = typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null;
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  };

  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);

  const exact = (tid, root = document) => all(`[data-tid=${JSON.stringify(tid)}]`, root);

  const one = (list, label = 'Studio control') => {
    need(list.length <= 1, `Ambiguous ${label}`);
    return list[0] ?? null;
  };

  const inside = (root, tid) => (root ? one(exact(tid, root), tid) : null);

  const native = (element) => {
    if (!element?.id) return null;
    const cmp = globalThis.Ext?.getCmp?.(element.id);
    return cmp?.el?.dom === element ? cmp : null;
  };

  const isDisabled = (element, cmp) =>
    Boolean(
      element.disabled ||
        cmp?.disabled === true ||
        element.closest?.('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'),
    );

  const control = (root, tid, expectedLabel = null) => {
    const el = inside(root, tid);
    const cmp = native(el);
    need(el && cmp && !isDisabled(el, cmp) && (!expectedLabel || text(el) === expectedLabel),
      `Owned Studio control unavailable: ${tid}`);
    return el;
  };

  const hitPoint = (element, { double = false } = {}) => {
    if (!visible(element) || isDisabled(element, native(element))) return null;
    const rect = element.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (typeof document.elementFromPoint === 'function') {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !element.contains(hit)) return null;
    }
    return double ? { x, y, clickCount: 2 } : { x, y };
  };

  const normalizePackagePath = (file) =>
    file ? '/' + String(file).replaceAll('\\', '/').replace(/^\/+/, '') : null;

  const requireSession = ({ writable = true, allowNested = false } = {}) => {
    const prep = globalThis.__loginomDockPreparationV1;
    const app = globalThis.bg?.app;
    const prepare = prep?.receipts?.get(task.sourceOperation);
    const owner = prepare?.stepSession;
    const main = app?.Application?.FInstance?.FMainForm;
    const conn = main?.FMapTree?.FServerConnection;
    const pkg = prepare?.packageNode;
    const path = normalizePackagePath(pkg?.PackageFileName);
    const workflow = prepare?.nodeTargetWorkflowNode ?? prepare?.stepWorkflowNode;
    const card = main?.Items?.Workspace?.getActiveTab?.();
    const controller = card?.Controller;
    const active = controller?.Node?.data?.node;
    const model = controller?.FController;
    const prefix = task.workflowRef?.prefix ?? '';
    const tabTid = task.workflowRef?.tab_tid;
    const tab = tabTid ? one(exact(tabTid), 'active workflow tab') : null;
    const activeCardTab = card?.tab?.el?.dom ?? null;

    let preparedSessionId = null;
    try {
      preparedSessionId = prepare?.request ? JSON.parse(prepare.request).session : null;
    } catch {
      preparedSessionId = null;
    }

    const noPendingRestore =
      prep?.receipts &&
      ![...prep.receipts.values()].some((entry) => entry.restore?.pending || entry.restore?.replaced);

    const sessionValid =
      Date.now() < task.deadline &&
      location.origin === task.origin &&
      location.pathname === task.pathname &&
      (!task.build || app?.Version === task.build) &&
      prep?.document === document &&
      prep.id === task.documentId &&
      prepare?.phase === 'verified' &&
      prepare.workflowId === task.workflowRef?.workflow_id &&
      preparedSessionId === task.sessionId &&
      !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      noPendingRestore &&
      Boolean(owner) &&
      conn?.Connected === true &&
      Boolean(conn.Session) &&
      main?.FReconnecting !== true &&
      owner.account === task.account &&
      conn.UserName === task.account &&
      owner.connection === conn &&
      owner.nativeSession === conn.Session &&
      owner.remote === conn.FRemoteSession &&
      owner.local === conn.FSession &&
      (!writable || pkg?.ReadOnly === false) &&
      (task.packagePath == null ? path === null : path === task.packagePath) &&
      (prepare.boundPackagePath === undefined || path === prepare.boundPackagePath) &&
      Boolean(tab && card && controller) &&
      tab === prepare.tab &&
      activeCardTab === tab &&
      tab.classList?.contains?.('x-tab-active') === true;

    need(sessionValid, 'The original Studio session is unavailable');

    if (!allowNested) {
      need(active === workflow, 'The active Studio workflow changed');
    } else if (active !== workflow) {
      const chain = [];
      for (let node = active; node && chain.length < 32 && !chain.includes(node); node = node.ParentNode) {
        chain.push(node);
      }
      need(chain.includes(workflow), 'The active Studio workflow changed');
    }

    return { prep, app, prepare, owner, pkg, path, workflow, main, conn, card, controller, active, model, tab, prefix };
  };

  const isInfoToast = (element) => {
    if (!element) return false;
    if (element.matches?.('.x-message-box,.bg-dialog,.bg-notify-msg-color-error,[aria-modal="true"]')) {
      return false;
    }
    const cmp = native(element);
    if (cmp?.modal === true) return false;
    return Boolean(
      element.matches?.('.bg-notify-msg-color-info') ||
        (cmp?.$className === 'Ext.window.Toast' && !element.matches?.('.bg-notify-msg-color-error')),
    );
  };

  const isHiddenOwnedOpenDialog = (element, prep) => {
    const picker = element?.closest?.('[data-tid="OpenDialogForm"]');
    if (!picker || !prep?.receipts) return false;
    return [...prep.receipts.values()].some(
      (receipt) => receipt.openDialogElement === picker && receipt.openDialog?.hidden === true,
    );
  };

  const modalBackdropDom = (dialog) => {
    const cmp = native(dialog);
    const manager = cmp?.zIndexManager ?? globalThis.Ext?.WindowManager;
    if (!cmp || !manager) return null;
    const active = typeof manager.getActive === 'function' ? manager.getActive() : manager.front;
    if (active && active !== cmp) return null;
    return manager.mask?.dom ?? null;
  };

  const classifyOverlays = ({ prep = globalThis.__loginomDockPreparationV1, ownedWizard = null, expectedModal = null } = {}) => {
    const rawWindows = all('.x-window,.bg-dialog,.x-message-box,[role="dialog"],[role="alertdialog"]');
    const infoToasts = [];
    const dialogs = [];
    const errorDialogs = [];

    for (const el of rawWindows) {
      if (isHiddenOwnedOpenDialog(el, prep)) continue;
      if (isInfoToast(el)) {
        infoToasts.push(el);
        continue;
      }
      dialogs.push(el);
      if (el.matches?.('.bg-notify-msg-color-error') || el.getAttribute?.('role') === 'alertdialog') {
        errorDialogs.push(el);
      }
    }

    const menus = all('.x-menu,[role="menu"]');
    const masks = all('.bg-mask-message,.x-mask,.x-mask-msg');
    const allowedBackdrop = expectedModal ? modalBackdropDom(expectedModal) : null;

    const blockingMasks = masks.filter((mask) => {
      if (mask.matches?.('.x-mask-msg')) return true;
      if (expectedModal) {
        const isWizardRootMask =
          ownedWizard &&
          mask === ownedWizard &&
          mask.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
        if (isWizardRootMask) return false;
        const isExpectedBackdrop =
          mask.matches?.('.x-mask:not(.x-mask-msg)') &&
          !text(mask) &&
          (mask === allowedBackdrop ||
            mask.parentElement === document.body ||
            mask.parentElement?.getAttribute?.('data-tid') === 'MF' ||
            mask.parentElement === ownedWizard);
        if (isExpectedBackdrop) return false;
      }
      return true;
    });

    const foreignDialogs = expectedModal ? dialogs.filter((d) => d !== expectedModal) : dialogs;
    const hasBlockingOverlay = foreignDialogs.length > 0 || menus.length > 0 || blockingMasks.length > 0;

    return {
      dialogs,
      foreignDialogs,
      errorDialogs,
      infoToasts,
      menus,
      masks,
      blockingMasks,
      hasBlockingOverlay,
    };
  };

  const findCloseConfirmDialog = ({ prep, ownedWizard }) => {
    if (!ownedWizard) return null;
    const initial = classifyOverlays({ prep, ownedWizard });
    if (initial.dialogs.length !== 1) return null;
    const dialog = initial.dialogs[0];
    const messageEl = inside(dialog, 'msgbox;cnt;cnt') ?? inside(dialog, 'msgbox;cnt;cnt;cmp');
    const yesButton = inside(dialog, 'msgbox;tlb;yes');
    if (
      !yesButton ||
      isDisabled(yesButton, native(yesButton)) ||
      text(yesButton) !== 'Да' ||
      !text(messageEl ?? dialog).includes('Вы действительно хотите закрыть мастер настройки?')
    ) {
      return null;
    }
    const verified = classifyOverlays({ prep, ownedWizard, expectedModal: dialog });
    if (verified.hasBlockingOverlay) return null;
    return { dialog, yesButton };
  };

  const readCompleteStoreRows = (store, { maxItems = 200 } = {}) => {
    if (
      !store ||
      store.isLoading?.() === true ||
      store.getRemoteFilter?.() === true ||
      store.isBufferedStore === true ||
      store.getProxy?.()?.enablePaging === true
    ) {
      return { complete: false, reason: 'store_loading_or_remote', items: [] };
    }
    const loadedByMethod = typeof store.isLoaded === 'function' ? store.isLoaded() === true : null;
    const loadedByFlags =
      typeof store.complete === 'boolean' || typeof store.loadCount === 'number'
        ? store.complete === true && (typeof store.loadCount !== 'number' || store.loadCount >= 1)
        : null;
    if (
      loadedByMethod === false ||
      loadedByFlags === false ||
      (loadedByMethod === null && loadedByFlags === null)
    ) {
      return { complete: false, reason: 'store_not_loaded', items: [] };
    }
    const collection = store.getData?.();
    const items = collection?.items;
    const count = store.getCount?.();
    const totalCount = typeof store.getTotalCount === 'function' ? store.getTotalCount() : count;
    if (
      !Array.isArray(items) ||
      items.length !== count ||
      (typeof totalCount === 'number' && totalCount > items.length) ||
      items.length > maxItems
    ) {
      return { complete: false, reason: 'store_count_or_limit', items: [] };
    }
    // Check effective completeness by comparing against the unfiltered source collection,
    // tolerating Studio's built-in empty DisplayName filter without inspecting ExtJS private fields.
    const source = collection?.getSource?.();
    if (source && Array.isArray(source.items)) {
      if (source.items.length !== items.length) {
        return { complete: false, reason: 'store_filtered', items: [] };
      }
      const remaining = new Set(source.items);
      const exactMatch = items.every((record) => remaining.delete(record)) && remaining.size === 0;
      if (!exactMatch) {
        return { complete: false, reason: 'store_source_mismatch', items: [] };
      }
    } else if (store.isFiltered?.() === true) {
      return { complete: false, reason: 'store_filtered', items: [] };
    }
    return { complete: true, reason: null, items: [...items] };
  };

  return {
    need,
    text,
    visible,
    all,
    exact,
    one,
    inside,
    native,
    control,
    hitPoint,
    requireSession,
    isInfoToast,
    isHiddenOwnedOpenDialog,
    classifyOverlays,
    findCloseConfirmDialog,
    readCompleteStoreRows,
  };
}
