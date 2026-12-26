import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';
import {canvasBool, canvasText, canvasEnum, canvasInt, canvasRuntimeOp} from './canvas-runtime-browser.mjs';

const modes = ['read_target_config', 'set_save_own_configuration', 'configure_target', 'loop_threads', 'palette_navigate'];
const actions = canvasEnum('read', 'apply', 'cancel', 'inspect', 'go_to_base');
const path = {type: 'array', minItems: 1, maxItems: 24, items: canvasText};
const maxThreads = {oneOf: [{const: 'autodetect'}, canvasInt(0, 2147483647)]};
const NODE_LOAD_LIMIT = 4096;
const paletteCommands = ['mniGoToDerivedVendor', 'mniGoToDerivedVendors', 'mniGoToBaseNodeOfDerived'];
const nullable = schema => ({oneOf: [schema, {const: null}]});

export const canvasRuntimeTargetsOp = canvasRuntimeOp('targets', modes, {
  node_id: STUDIO_ID_SCHEMA, action: actions, target_path: path, allow_empty: canvasBool, save_own_configuration: canvasBool,
  text_filter: canvasText, description_filter: canvasText, parallel_processing: canvasBool, max_threads: maxThreads, vendor_id: STUDIO_ID_SCHEMA,
}, targets, {
  description: 'Read or change a target for Execute Node, Loop or Reference; inspect Loop parallel processing or locate a derived definition.',
  writable: p => p.mode === 'configure_target' || p.mode === 'set_save_own_configuration'
    || p.mode === 'loop_threads' && p.action !== 'read',
  validate(p) {
    const edits = ['apply', 'cancel'];
    const extra = {
      read_target_config: ['node_id', 'text_filter', 'description_filter'],
      set_save_own_configuration: ['node_id', 'action', 'save_own_configuration'],
      configure_target: ['node_id', 'action', 'target_path', 'allow_empty'],
      loop_threads: ['node_id', 'action', 'parallel_processing', 'max_threads'],
      palette_navigate: ['action', 'vendor_id'],
    }[p.mode];
    if (!extra || Object.keys(p).some(key => !['operation_id', 'document_id', 'workflow_id', 'mode', ...extra].includes(key))
      || (p.mode === 'palette_navigate' ? !p.vendor_id || !['inspect', 'go_to_base'].includes(p.action) : !p.node_id)
      || (p.mode === 'set_save_own_configuration' && (!edits.includes(p.action) || typeof p.save_own_configuration !== 'boolean'))
      || (p.mode === 'configure_target' && (!edits.includes(p.action) || Boolean(p.target_path) === (p.allow_empty === true)))
      || (p.mode === 'loop_threads' && (!['read', ...edits].includes(p.action)
        || (p.action === 'read') === (p.parallel_processing !== undefined || p.max_threads !== undefined)))) {
      throw Error('Supply only the target parameters required by the mode');
    }
  },
  output: {
    node_id: STUDIO_ID_SCHEMA, target_path: nullable(path), label: canvasText, load_limit: {const: NODE_LOAD_LIMIT},
    targets: {type: 'array', items: studioObjectSchema({path, selected: canvasBool})}, save_own_configuration_visible: canvasBool,
    save_own_configuration: nullable(canvasBool), warning: canvasText, applied: canvasBool,
    parallel_processing: canvasBool, max_threads: maxThreads, min_threads: canvasInt(0, 2147483647),
    vendor_id: STUDIO_ID_SCHEMA, commands: {type: 'array', items: studioObjectSchema({name: canvasEnum(...paletteCommands), enabled: canvasBool})}, base_node_id: STUDIO_ID_SCHEMA, target_tab_tid: canvasText,
  },
  helpers: [walkTargetTree, configureLoopThreads, paletteNavigate, finishWizard, wizardNavigation, NODE_LOAD_LIMIT, paletteCommands],
});

async function walkTargetTree(tree, targetFor, limit, expand) {
  const root = tree.getStore().getRoot();
  const leaves = [];
  let count = 0;
  const visit = async (parent, path, visible) => {
    if (expand && !parent.isLeaf?.()) await expand(parent);
    for (const row of parent.childNodes ?? []) {
      if (++count > limit) throw Error('Target inventory exceeds the wizard limit');
      const data = row.data;
      const title = String(data.DisplayName ?? data.text ?? '').trim();
      const shown = visible && data.visible !== false && row.get?.('visible') !== false;
      const next = title && data.hidden !== true && data.root !== true ? [...path, title] : path;
      const target = targetFor(data);
      if (title && target && typeof data.checked === 'boolean' && !row.childNodes?.length) {
        leaves.push({row, path: next, shown: shown && !data.disabled, target});
      }
      await visit(row, next, shown);
    }
  };
  await visit(root, [], true);
  return leaves;
}

async function targets(ui, p, api, walk, loop, palette, finish, navigation, loadLimit, commands) {
  if (p.mode === 'palette_navigate') return palette(ui, p, api, commands);
  if (p.mode === 'loop_threads' && p.max_threads === 0) return api.refuse('CANVAS_RUNTIME_INVALID_LOOP_THREADS');
  const entry = ui.node(p.node_id);
  if (p.mode === 'read_target_config' || p.mode === 'loop_threads' && p.action === 'read') {
    const status = await entry.data.Status;
    const locked = await entry.data.Locked;
    const statuses = bg.TBGModelNodeStatus;
    const activeStatus = statuses?.mnsActive ?? 4;
    // Opening Setup can deactivate the result even if the wizard is later cancelled.
    if (!Number.isInteger(status) || status === activeStatus || status === statuses?.mnsVendorMalfunction || locked === true) {
      return api.refuse('CANVAS_RUNTIME_ACTIVE_NODE_READ_BLOCKED');
    }
  }
  const scope = {node_id: p.node_id};
  const restore = ui.selectionCheckpoint();
  const names = ['ExecNodeComponentWizard', 'ReferenceNodeComponentWizard', 'LoopNodeWizard'];
  const open = () => ui.openWizard(entry, name => names.includes(name));
  const readStatus = async () => {
    const current = ui.node(p.node_id);
    const status = await current.data.Status;
    return Number.isInteger(status)
      ? {status, uiStatus: Number.isInteger(current.FStatus) ? current.FStatus : null}
      : null;
  };
  const beforeStatus = await readStatus();
  const restoreChecked = async () => {
    await restore();
    // Selection restoration cannot undo a node deactivation.
    ui.mutate(() => {});
    const afterStatus = await readStatus();
    if (beforeStatus && afterStatus && afterStatus.status === beforeStatus.status
      && afterStatus.uiStatus === beforeStatus.uiStatus) ui.restored();
  };
  const refuseAfterWizard = async (wizard, reason) => {
    await ui.closeWizard(wizard);
    await restoreChecked();
    ui.need(!ui.effect(), 'Opening Setup changed the node status before refusing');
    return api.refuse(reason);
  };
  const setup = await open();
  if (p.mode === 'loop_threads') return loop(ui, p, refuseAfterWizard, setup, restoreChecked, open, finish, navigation);
  const {wizard, page, controller} = setup;
  const options = {wizard};
  const reference = page.constructor.name === 'ReferenceNodeComponentWizard';
  const check = () => ui.cmp('chkSaveOwnConfguration', wizard);
  const ownVisible = () => {
    const field = check();
    if (!field || field.isVisible?.(true) === false) return false;
    for (let el = field.el.dom; el && el !== wizard; el = el.parentElement) {
      if (!ui.visible(el)) return false;
    }
    return wizard.contains(field.el.dom);
  };
  const proxy = async page => {
    const name = reference ? 'ReferencedNode' : 'ReferencedVendor';
    const component = page.FComponent;
    const direct = await component?.[name];
    if (direct !== undefined) return direct;
    const nodeComponent = await entry.data.Component;
    const engine = reference ? await nodeComponent?.Engine : nodeComponent;
    const type = reference ? bg.IBGReferenceNodeComponentEngine : bg.IBGExecNodeComponent;
    const cast = typeof globalThis.safeCast === 'function' && type ? await globalThis.safeCast(engine, type) : engine;
    const value = await cast?.[name];
    ui.need(value !== undefined, 'Native target binding unavailable');
    return value;
  };
  const graphLabel = () => api.diagnostic(entry.FLabel?.FRawValue).slice(0, 400);
  const treeFor = opened => {
    const panel = opened.page.Items?.pnlNodesTree;
    const tree = panel?.getStore ? panel : ui.one(panel?.query?.('treepanel') ?? [], 'target tree');
    if (!tree || tree.getStore().isLoading?.() || tree.getStore().updating > 0) return null;
    return tree;
  };
  const rowProxy = data => reference ? data.modelNode : data.vendor ?? data.target;
  const tree = await ui.poll(() => ui.idle(options) && treeFor(setup));
  const expand = async row => {
    const ready = () => !row.isLoading?.() && row.isLoaded?.() !== false
      && row.isExpandingOrCollapsing !== true && treeFor(setup) === tree;
    if (!row.isLoading?.() && row.isExpandingOrCollapsing !== true
      && (row.isLoaded?.() === false || row.isExpanded?.() === false)) {
      await ui.poll(() => ui.idle(options) && treeFor(setup) === tree);
      ui.mutate(() => row.expand());
    }
    if (!ready()) await ui.poll(() => ui.idle(options) && ready());
  };
  const leaves = () => walk(tree, rowProxy, loadLimit);
  // The checked target can be in a different branch from the requested target.
  const originalLeaves = await walk(tree, rowProxy, loadLimit, expand);
  const original = await proxy(page);
  const originalLabel = graphLabel();
  const selected = rows => ui.one(rows.filter(item => item.row.data.checked === true), 'selected target');
  const before = selected(originalLeaves);
  const target_path = original === null ? null : before?.path ?? null;
  const save_own_configuration_visible = ownVisible();
  const save_own_configuration = save_own_configuration_visible ? check().getValue() : null;
  if (p.mode === 'set_save_own_configuration' && !save_own_configuration_visible) {
    return refuseAfterWizard(wizard, 'SAVE_OWN_CONFIGURATION_HIDDEN');
  }
  if (p.mode === 'read_target_config') {
    const filters = [['txtTextFilter', p.text_filter], ['txtDescriptionFilter', p.description_filter]]
      .filter(([, value]) => value !== undefined);
    for (const [name, value] of filters) ui.setField(ui.cmp(name, wizard), value, options);
    let stable;
    const reported = await ui.poll(async () => {
      if (!ui.idle(options) || !treeFor(setup)) return null;
      const rows = (filters.length ? await leaves() : originalLeaves).filter(item => item.shown).map(item => ({path: item.path, selected: item.row.data.checked}));
      const stamp = JSON.stringify(rows);
      // The tree filter is applied after the input change event.
      if (filters.length && (!stable || stable.stamp !== stamp)) { stable = {stamp, since: Date.now()}; return null; }
      return !filters.length || Date.now() - stable.since >= 300 ? rows : null;
    });
    await ui.closeWizard(wizard);
    await restoreChecked();
    return {...scope, target_path, label: originalLabel, save_own_configuration_visible,
      save_own_configuration, targets: reported, load_limit: loadLimit};
  }

  const toggle = async item => {
    const view = tree.getView();
    if (!view.getNode(item.row)) ui.mutate(() => tree.ensureVisible(item.row, {select: false, focus: false}));
    const checkbox = await ui.poll(() => {
      if (!ui.idle(options) || !treeFor(setup) || item.row.isExpandingOrCollapsing) return null;
      const row = view.getNode(item.row);
      if (!row || view.getRecord(row) !== item.row) return null;
      const checkbox = row.querySelector('[data-tid$=";TreeCheckbox"],.x-tree-checkbox');
      return ui.usable(checkbox) ? checkbox : null;
    });
    const checked = item.row.data.checked;
    ui.click(checkbox, options);
    await ui.poll(() => item.row.data.checked !== checked && ui.idle(options));
  };
  let expected = before;
  if (p.mode === 'set_save_own_configuration') {
    ui.setField(check(), p.save_own_configuration, options);
    ui.need(check().getValue() === p.save_own_configuration, 'Save-own-configuration draft differs');
  } else if (p.allow_empty) {
    if (before) await toggle(before);
    ui.need(!selected(await leaves()), 'Target remained checked');
    expected = null;
  } else {
    expected = ui.one((await leaves()).filter(item => item.shown && JSON.stringify(item.path) === JSON.stringify(p.target_path)),
      'requested target');
    if (!expected) return refuseAfterWizard(wizard, 'CANVAS_TARGET_NOT_VISIBLE');
    if (!expected.row.data.checked) await toggle(expected);
    ui.need(selected(await leaves())?.row === expected.row, 'Unexpected target selected');
  }
  const apply = p.action === 'apply';
  let warning;
  if (!apply) await ui.closeWizard(wizard);
  else {
    const reason = await finish(ui, wizard, navigation(ui, wizard, controller), {
      allowEmptyWarning: p.allow_empty === true || p.mode === 'set_save_own_configuration' && original === null,
    });
    if (reason) warning = api.diagnostic(reason).slice(0, 400);
  }
  const after = await open();
  const rebound = await proxy(after.page);
  const wanted = !apply || p.mode === 'set_save_own_configuration' ? original : expected?.target ?? null;
  let verified = await ui.same(rebound, wanted);
  if (!verified && rebound && wanted && apply && !reference && expected && !expected.row.data.vendor) {
    const type = bg.IBGDerivedModelComponentVendor;
    const vendor = type && typeof globalThis.safeCast === 'function' ? await globalThis.safeCast(rebound, type) : rebound;
    const actualBase = await vendor?.BaseComponent, expectedBase = await wanted.Component;
    verified = actualBase != null && expectedBase != null && await ui.same(actualBase, expectedBase);
  }
  ui.need(verified, 'Saved target differs from the requested state');
  const expectedFlag = apply && p.mode === 'set_save_own_configuration' ? p.save_own_configuration : save_own_configuration;
  if (save_own_configuration_visible) {
    ui.need(await after.page.FComponent?.SaveOwnConfiguration === expectedFlag
      && ui.cmp('chkSaveOwnConfguration', after.wizard)?.getValue() === expectedFlag,
    'Native and reopened configuration flags disagree');
  }
  const label = graphLabel();
  ui.need(apply && p.mode === 'configure_target' || label === originalLabel, 'Node label changed unexpectedly');
  await ui.closeWizard(after.wizard);
  if (!apply) await restoreChecked();
  return {...scope, target_path: apply && p.mode === 'configure_target' ? expected?.path ?? null : target_path,
    label, save_own_configuration_visible, save_own_configuration: expectedFlag, applied: apply, ...(warning && {warning})};
}

function wizardNavigation(ui, wizard, controller) {
  const options = {wizard};
  const activeCard = () => {
    const card = controller.FCardLayout?.getActiveItem?.()
      ?? controller.Items?.cardWizardPanel?.getLayout?.()?.getActiveItem?.();
    return card?.el?.dom ?? card;
  };
  const visibleStep = () => ui.all('[data-tid]', wizard).map(el => el.getAttribute('data-tid'))
    .filter(tid => /(?:Wizard(?:-\d+)?|;pnlNodesTree|;pedLoopKind;ValueControl|;pedParallelProcessing;ValueControl)$/.test(tid))
    .join('|') + ui.text(ui.tid('cardWizardPanel;p.h;p.t', wizard));
  const done = () => ui.tid('btnDone', wizard);
  const next = () => ui.tid('btnNext', wizard);
  const warningVisible = () => controller.IgnoreAbortExceptions === true && ui.usable(ui.tid('btnError', wizard));
  const advance = async (button, {acknowledging = false, ready = () => false} = {}) => {
    const movingNext = button === next();
    const beforeCard = activeCard();
    const beforeStep = visibleStep();
    const beforeDone = ui.usable(done());
    ui.click(button, options);
    return ui.poll(() => {
      if (ui.wizardClosed(wizard)) return 'closed';
      if (!ui.idle(options)) return null;
      if (warningVisible()) return acknowledging ? null : 'warning';
      return movingNext && (ready() || activeCard() !== beforeCard || visibleStep() !== beforeStep
        || ui.usable(done()) && (!beforeDone || !ui.usable(next()))) ? 'advanced' : null;
    });
  };
  return {next, done, warningVisible, advance, controller};
}

async function finishWizard(ui, wizard, {next, done, warningVisible, advance, controller}, {allowEmptyWarning}) {
  const continueAnyway = button => /^Всё равно (?:далее|продолжить)$/iu.test(ui.text(button));
  let warning;
  for (let step = 0; step < 6; step++) {
    if (ui.wizardClosed(wizard)) return warning;
    const movingNext = ui.usable(next());
    const button = movingNext ? next() : done();
    ui.need(!warningVisible(), 'Wizard already shows a warning');
    const outcome = await advance(button);
    if (outcome === 'closed') return warning;
    if (outcome === 'warning') {
      ui.need(allowEmptyWarning, 'Unexpected wizard warning');
      const errorEl = ui.tid('btnError', wizard);
      const error = ui.native(errorEl);
      const tip = error?.getTooltip?.() ?? error?.tooltip;
      const reason = (typeof tip === 'string' ? tip : tip?.text)
        ?? errorEl?.getAttribute('data-qtip') ?? errorEl?.getAttribute('title')
        ?? controller.FException?.Message ?? globalThis.bg?.GetExceptionMsg?.(controller.FException);
      const confirmation = movingNext ? next() : done();
      ui.need(/Не выбран целевой (?:компонент|узел)/iu.test(reason)
        && continueAnyway(confirmation), 'Unexpected wizard warning');
      warning = reason;
      await advance(confirmation, {acknowledging: true});
    }
  }
  ui.need(ui.wizardClosed(wizard), 'Wizard did not close');
  return warning;
}

async function configureLoopThreads(ui, p, refuseAfterWizard, setup, restoreChecked, open, finish, navigation) {
  const {wizard, page, controller} = setup;
  ui.need(page.constructor.name === 'LoopNodeWizard', 'Loop wizard required');
  const options = {wizard};
  const reach = async ({wizard, controller}) => {
    const options = {wizard};
    const {next, warningVisible, advance} = navigation(ui, wizard, controller);
    const ready = () => ui.tid('LoopParamsWizard;pedParallelProcessing;ValueControl', wizard);
    for (let step = 0; step <= 6; step++) {
      await ui.poll(() => ui.idle(options));
      if (warningVisible()) return {refused: 'LOOP_TARGET_UNCONFIGURED'};
      if (ready()) {
        const page = await ui.poll(() => ui.idle(options) && ready() && controller.FWizardItems.FItems
          .map(item => item.FWizard).find(item => item?.constructor?.name === 'LoopParamsWizard'));
        const field = name => page.FItems?.[name]?.Controller?.Items?.ValueControl
          ?? ui.cmp('LoopParamsWizard;' + name + ';ValueControl', wizard);
        return {parallel: field('pedParallelProcessing'), threads: field('pedMaxThreadCount')};
      }
      if (step === 6 || !ui.usable(next())) break;
      const outcome = await advance(next(), {ready});
      ui.need(outcome !== 'closed', 'Loop wizard closed before its parameters were available');
    }
    return {refused: 'LOOP_PARAMS_UNAVAILABLE'};
  };
  const fields = await reach(setup);
  if (fields.refused) return refuseAfterWizard(wizard, fields.refused);
  const {parallel, threads} = fields;
  const loopInterface = globalThis.bg?.BG_LoopComponentIntf;
  const autoValue = loopInterface?.LoopMaxThreadCountAutodetect ?? -1;
  const read = ({parallel, threads}) => {
    const value = threads?.getValue();
    const auto = value === autoValue || value === '' || value === 'Определять автоматически' || value === 'autodetect';
    const min_threads = Number.isInteger(threads?.minValue) ? threads.minValue
      : loopInterface?.LoopMaxThreadCountMinValue ?? 1;
    const parallel_processing = parallel?.getValue();
    ui.need(typeof parallel_processing === 'boolean' && Number.isInteger(min_threads)
      && (auto || Number.isInteger(value) && value >= min_threads), 'Loop thread state unavailable');
    return {parallel_processing, max_threads: auto ? 'autodetect' : value, min_threads};
  };
  const before = read(fields);
  const automatic = p.max_threads === 'autodetect';
  const want = automatic ? autoValue : p.max_threads;
  const rejectThreads = () => refuseAfterWizard(wizard, 'INVALID_LOOP_THREAD_COUNT');
  if (want !== undefined && ((!automatic && want < before.min_threads) || threads.getErrors?.(want)?.length)) {
    return rejectThreads();
  }
  if (p.parallel_processing !== undefined && p.parallel_processing !== before.parallel_processing) {
    ui.setField(parallel, p.parallel_processing, options);
  }
  let expectedThreads = p.max_threads ?? before.max_threads;
  const current = read(fields);
  if (current.max_threads !== expectedThreads) {
    if (ui.usable(threads?.el?.dom)) {
      ui.setField(threads, want, options);
      if (threads.isValid?.() === false) return rejectThreads();
    } else if (p.action === 'cancel' && !current.parallel_processing) {
      // Serial Loop disables the maximum field. Cancel still discards the draft.
      expectedThreads = current.max_threads;
    } else {
      return refuseAfterWizard(wizard, 'LOOP_THREAD_CONTROL_UNAVAILABLE');
    }
  }
  const draft = read(fields);
  ui.need(draft.parallel_processing === (p.parallel_processing ?? before.parallel_processing)
    && draft.max_threads === expectedThreads, 'Loop thread draft differs');
  const apply = p.action === 'apply';
  if (apply) await finish(ui, wizard, navigation(ui, wizard, controller), {allowEmptyWarning: false});
  else await ui.closeWizard(wizard);
  if (p.action !== 'read') {
    const reopened = await open();
    const fields = await reach(reopened);
    if (fields.refused) {
      if (!ui.wizardClosed(reopened.wizard)) await ui.closeWizard(reopened.wizard);
      ui.need(false, fields.refused);
    }
    const after = read(fields);
    ui.need(JSON.stringify(after) === JSON.stringify(apply ? draft : before), 'Reopened Loop thread settings differ');
    await ui.closeWizard(reopened.wizard);
  }
  if (!apply) await restoreChecked();
  return {node_id: p.node_id, ...(apply ? draft : before), applied: apply};
}

async function paletteNavigate(ui, p, api, names) {
  const tree = ui.model.Items?.pnlDerivedVendors;
  if (!tree?.getStore) return api.refuse('DERIVED_PALETTE_UNAVAILABLE');
  const section = ui.model.Items.pnlDerivedVendorsContainer;
  const expanded = () => !Boolean(section?.collapsed) && ui.visible(tree.el?.dom)
    && (tree.el?.dom?.getBoundingClientRect?.()?.height ?? 0) > 40;
  if (!expanded()) {
    ui.need(typeof section?.expand === 'function' && ui.idle(), 'Derived palette is hidden');
    ui.mutate(() => section.expand());
  }
  const root = await ui.poll(() => {
    if (!expanded() || !ui.idle()) return null;
    const store = tree.getStore();
    const root = store?.getRoot();
    return root && !store.isLoading?.() && !(store.updating > 0) && !root.data?.loading ? root : null;
  });
  const matches = [];
  root.cascadeBy(row => {
    if (ui.model.IsDerivedVendorTreeNode(row) && String(row.data.vendorGuid).toLowerCase() === p.vendor_id.toLowerCase()) {
      matches.push(row);
    }
  });
  ui.need(matches.length > 0, 'Derived definition unavailable');
  const firstVendor = matches.find(row => row.data.vendor != null)?.data.vendor;
  for (const {data: {vendor}} of matches) {
    if (vendor != null) ui.need(await ui.same(firstVendor, vendor), 'Ambiguous derived definition');
  }
  const view = tree.getView();
  const visible = matches.filter(row => ui.visible(view.getNode(row)));
  const candidates = visible.length ? visible : matches;
  const row = candidates.find(row => {
    for (let parent = row.parentNode; parent; parent = parent.parentNode) {
      if ((parent.data?.text ?? parent.data?.Title) === 'Текущий модуль') return true;
    }
    return false;
  }) ?? candidates[0];
  const menu = await ui.rowMenu(tree, row, {menuTid: 'mn'});
  const commands = names.map(name => ({
    name, enabled: ui.usable(ui.tid(name, menu)),
  }));
  const result = {vendor_id: p.vendor_id, commands};
  if (p.action === 'inspect') {
    await ui.closeMenu(menu);
    return result;
  }
  const go = ui.tid('mniGoToBaseNodeOfDerived', menu);
  ui.need(ui.usable(go), 'Go to base is unavailable');
  const selectedVendor = row.data.vendor ?? firstVendor;
  const vendor = typeof globalThis.safeCast === 'function'
    ? await globalThis.safeCast(selectedVendor, bg.IBGDerivedModelComponentVendor) : selectedVendor;
  const base_id = await (await (await vendor?.BaseComponent)?.ParentNode)?.Guid;
  ui.need(base_id, 'Native base identity is unavailable');
  ui.click(go, {menu});
  const destination = await ui.poll(() => api.readDestination(base_id));
  return {...result, ...destination};
}
