import {STUDIO_ID_SCHEMA as id, studioObjectSchema as shape} from './shared-browser.mjs';
import {canvasBool as bool, canvasText as text, canvasEnum as choice, canvasInt, canvasRuntimeOp} from './canvas-runtime-browser.mjs';

const modes = ['read_target_config', 'set_save_own_configuration', 'configure_target', 'loop_threads', 'palette_navigate'];
const actions = choice('read', 'apply', 'cancel', 'inspect', 'go_to_base');
const path = {type: 'array', minItems: 1, maxItems: 24, items: text};
const maxThreads = {oneOf: [{const: 'autodetect'}, canvasInt(0, 2147483647)]};
const nullable = schema => ({oneOf: [schema, {const: null}]});

export const canvasRuntimeTargetsOp = canvasRuntimeOp('targets', modes, {
  node_id: id, action: actions, target_path: path, allow_empty: bool, save_own_configuration: bool,
  text_filter: text, description_filter: text, parallel_processing: bool, max_threads: maxThreads, vendor_id: id,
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
    node_id: id, target_path: nullable(path), label: text, load_limit: {const: 4096},
    targets: {type: 'array', items: shape({path, selected: bool})}, save_own_configuration_visible: bool,
    save_own_configuration: nullable(bool), warning: text, applied: bool,
    parallel_processing: bool, max_threads: maxThreads, min_threads: canvasInt(0, 2147483647),
    vendor_id: id, commands: {type: 'array', items: shape({name: choice('mniGoToDerivedVendor', 'mniGoToDerivedVendors'), enabled: bool})}, base_node_id: id,
  },
  helpers: [walkTargetTree, configureLoopThreads, paletteNavigate],
});

function walkTargetTree(tree, targetFor) {
  const root = tree.getStore().getRoot();
  const leaves = [];
  let count = 0;
  const visit = (parent, path, visible) => {
    for (const row of parent.childNodes ?? []) {
      if (++count > 16_384) throw Error('Target inventory exceeds the wizard limit');
      const data = row.data;
      const title = String(data.DisplayName ?? data.text ?? '').trim();
      const shown = visible && data.visible !== false && row.get?.('visible') !== false;
      const next = title && data.hidden !== true && data.root !== true ? [...path, title] : path;
      const target = targetFor(data);
      if (title && target && typeof data.checked === 'boolean' && !row.childNodes?.length) {
        leaves.push({row, path: next, shown: shown && !data.disabled, target});
      }
      visit(row, next, shown);
    }
  };
  visit(root, [], true);
  return leaves;
}

async function targets(ui, p, api, walk, loop, palette) {
  if (p.mode === 'palette_navigate') return palette(ui, p, api);
  const entry = ui.node(p.node_id);
  const scope = {node_id: p.node_id};
  const restore = ui.selectionCheckpoint();
  const names = ['ExecNodeComponentWizard', 'ReferenceNodeComponentWizard', 'LoopNodeWizard'];
  const open = () => ui.openWizard(entry, name => names.includes(name));
  const setup = await open();
  if (p.mode === 'loop_threads') return {...scope, ...await loop(ui, p, setup, restore, open)};
  const {wizard, page, controller} = setup;
  const options = {wizard};
  const reference = page.constructor.name === 'ReferenceNodeComponentWizard';
  const component = page.FComponent;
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
  const same = (left, right) => left === right || left != null && right != null && bg.ObjectEqualsCached?.(left, right) === true;
  const treeFor = opened => {
    const panel = opened.page.Items?.pnlNodesTree;
    const tree = panel?.getStore ? panel : ui.one(panel?.query?.('treepanel') ?? [], 'target tree');
    if (!tree || tree.getStore().isLoading?.() || tree.getStore().updating > 0) return null;
    return tree;
  };
  const rowProxy = data => reference ? data.modelNode : data.vendor ?? data.target;
  const tree = await ui.poll(() => ui.idle(options) && treeFor(setup));
  const leaves = () => walk(tree, rowProxy);
  const original = await proxy(page);
  const originalLabel = graphLabel();
  const selected = () => ui.one(leaves().filter(item => item.row.data.checked === true), 'selected target');
  const before = selected();
  const target_path = original === null ? null : before?.path ?? null;
  const save_own_configuration_visible = ownVisible();
  const save_own_configuration = save_own_configuration_visible ? check().getValue() : null;
  if (p.mode === 'set_save_own_configuration' && !save_own_configuration_visible) {
    await ui.closeWizard(wizard);
    await restore();
    return api.refuse('SAVE_OWN_CONFIGURATION_HIDDEN');
  }
  if (p.mode === 'read_target_config') {
    const filters = [['txtTextFilter', p.text_filter], ['txtDescriptionFilter', p.description_filter]]
      .filter(([, value]) => value !== undefined);
    for (const [name, value] of filters) ui.setField(ui.cmp(name, wizard), value, options);
    let stable;
    const reported = await ui.poll(() => {
      if (!ui.idle(options) || !treeFor(setup)) return null;
      const rows = leaves().filter(item => item.shown).map(item => ({path: item.path, selected: item.row.data.checked}));
      const stamp = JSON.stringify(rows);
      // The tree filter is applied after the input change event.
      if (filters.length && (!stable || stable.stamp !== stamp)) { stable = {stamp, since: Date.now()}; return null; }
      return !filters.length || Date.now() - stable.since >= 300 ? rows : null;
    });
    await ui.closeWizard(wizard);
    await restore();
    return {...scope, target_path, label: originalLabel, save_own_configuration_visible,
      save_own_configuration, targets: reported.slice(0, 4096), load_limit: 4096};
  }

  const toggle = async item => {
    const view = tree.getView();
    if (!view.getNode(item.row)) ui.mutate(() => tree.ensureVisible(item.row, {select: false, focus: false}));
    const checkbox = await ui.poll(() => {
      if (!ui.idle(options) || !treeFor(setup) || item.row.isExpandingOrCollapsing) return null;
      const row = view.getNode(item.row);
      return row && view.getRecord(row) === item.row ? row.querySelector('[data-tid$=";TreeCheckbox"],.x-tree-checkbox') : null;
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
    ui.need(!selected(), 'Target remained checked');
    expected = null;
  } else {
    expected = ui.one(leaves().filter(item => item.shown && JSON.stringify(item.path) === JSON.stringify(p.target_path)),
      'requested target');
    if (!expected) {
      await ui.closeWizard(wizard);
      await restore();
      return api.refuse('CANVAS_TARGET_NOT_VISIBLE');
    }
    if (!expected.row.data.checked) await toggle(expected);
    ui.need(selected()?.row === expected.row, 'Unexpected target selected');
  }
  const apply = p.action === 'apply';
  let warning;
  if (!apply) await ui.closeWizard(wizard);
  else {
    const advance = () => {
      const next = ui.tid('btnNext', wizard);
      return ui.usable(next) ? next : ui.tid('btnDone', wizard);
    };
    ui.click(advance(), options);
    if (p.allow_empty) {
      const transition = await ui.poll(() => {
        if (!ui.idle(options) || controller.IgnoreAbortExceptions !== true) return null;
        const button = advance(), error = ui.cmp('btnError', wizard);
        const reason = error?.getTooltip?.() ?? error?.tooltip;
        return ui.usable(button) && /Всё равно (?:далее|продолжить)/iu.test(ui.text(button))
          && /Не выбран целевой (?:компонент|узел)/iu.test(reason) ? {button, reason} : null;
      });
      warning = api.diagnostic(transition.reason).slice(0, 400);
      ui.click(transition.button, options);
    }
    const next = await ui.poll(() => ui.wizardClosed(wizard) ? 'closed'
      : ui.idle(options) && ui.usable(ui.tid('btnDone', wizard)) && !ui.visible(tree.el?.dom) ? 'done' : null);
    if (next === 'done') ui.click(ui.tid('btnDone', wizard), options);
    await ui.poll(() => ui.wizardClosed(wizard));
  }
  const after = await open();
  const rebound = await proxy(after.page);
  const wanted = !apply || p.mode === 'set_save_own_configuration' ? original : expected?.target ?? null;
  let verified = same(rebound, wanted);
  if (!verified && rebound && wanted && apply && !reference && expected && !expected.row.data.vendor) {
    const vendor = typeof globalThis.safeCast === 'function'
      ? await globalThis.safeCast(rebound, bg.IBGDerivedModelComponentVendor) : rebound;
    const actualBase = await vendor?.BaseComponent, expectedBase = await wanted.Component;
    verified = actualBase != null && expectedBase != null && same(actualBase, expectedBase);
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
  if (!apply) await restore();
  return {...scope, target_path: apply && p.mode === 'configure_target' ? expected?.path ?? null : target_path,
    label, save_own_configuration_visible, save_own_configuration: expectedFlag, applied: apply, ...(warning && {warning})};
}

async function configureLoopThreads(ui, p, setup, restore, open) {
  const {wizard, page} = setup;
  ui.need(page.constructor.name === 'LoopNodeWizard', 'Loop wizard required');
  const options = {wizard};
  const reach = async ({wizard, controller}) => {
    const options = {wizard};
    const loop = () => controller.FWizardItems.FItems.map(item => item.FWizard)
      .find(item => item?.constructor?.name === 'LoopParamsWizard');
    if (!ui.tid('LoopParamsWizard;pedParallelProcessing;ValueControl', wizard)) {
      ui.click(ui.tid('btnNext', wizard), options);
    }
    const page = await ui.poll(() => ui.idle(options) && loop() && ui.tid('LoopParamsWizard;pedParallelProcessing;ValueControl', wizard)
      ? loop() : null);
    const field = name => page.FItems?.[name]?.Controller?.Items?.ValueControl
      ?? ui.cmp('LoopParamsWizard;' + name + ';ValueControl', wizard);
    return {parallel: field('pedParallelProcessing'), threads: field('pedMaxThreadCount')};
  };
  const fields = await reach(setup);
  const {parallel, threads} = fields;
  const read = ({parallel, threads}) => {
    const value = threads?.getValue();
    const auto = value === 0 || value === 'autodetect' || value === 'Авто';
    const min_threads = threads?.minValue;
    const parallel_processing = parallel?.getValue();
    ui.need(typeof parallel_processing === 'boolean' && Number.isInteger(min_threads)
      && (auto || Number.isInteger(value) && value >= min_threads), 'Loop thread state unavailable');
    return {parallel_processing, max_threads: auto ? 'autodetect' : value, min_threads};
  };
  const before = read(fields);
  if (p.parallel_processing !== undefined) ui.setField(parallel, p.parallel_processing, options);
  if (p.max_threads !== undefined) {
    const want = p.max_threads === 'autodetect' ? 0 : p.max_threads;
    ui.need((want === 0 && p.max_threads === 'autodetect' || want >= before.min_threads)
      && (!threads.getErrors || threads.getErrors(want).length === 0), 'Invalid Loop thread count');
    ui.setField(threads, want, options);
    ui.need(threads.isValid?.() !== false, 'Invalid Loop thread count');
  }
  const draft = read(fields);
  ui.need(draft.parallel_processing === (p.parallel_processing ?? before.parallel_processing)
    && draft.max_threads === (p.max_threads ?? before.max_threads), 'Loop thread draft differs');
  const apply = p.action === 'apply';
  if (apply) {
    ui.click(ui.tid('btnDone', wizard), options);
    await ui.poll(() => ui.wizardClosed(wizard));
  } else await ui.closeWizard(wizard);
  if (p.action !== 'read') {
    const reopened = await open();
    const after = read(await reach(reopened));
    ui.need(JSON.stringify(after) === JSON.stringify(apply ? draft : before), 'Reopened Loop thread settings differ');
    await ui.closeWizard(reopened.wizard);
  }
  if (!apply) await restore();
  return {...(apply ? draft : before), applied: apply};
}

async function paletteNavigate(ui, p, api) {
  const tree = ui.model.Items?.pnlDerivedVendors;
  if (!tree?.getStore) return api.refuse('DERIVED_PALETTE_UNAVAILABLE');
  if (!ui.visible(tree.el?.dom)) {
    const section = ui.model.Items.pnlDerivedVendorsContainer;
    ui.need(section?.collapsed && typeof section.expand === 'function' && ui.idle(), 'Derived palette is hidden');
    ui.mutate(() => section.expand());
  }
  const matches = [];
  tree.getStore().getRoot().cascadeBy(row => {
    if (ui.model.IsDerivedVendorTreeNode(row) && String(row.data.vendorGuid).toLowerCase() === p.vendor_id.toLowerCase()) {
      matches.push(row);
    }
  });
  const row = ui.one(matches, 'derived definition');
  ui.need(row, 'Derived definition unavailable');
  const menu = await ui.rowMenu(tree, row);
  const commands = ['mniGoToDerivedVendor', 'mniGoToDerivedVendors'].map(name => ({
    name, enabled: ui.usable(ui.tid(name, menu)),
  }));
  const result = {vendor_id: p.vendor_id, commands};
  if (p.action === 'inspect') {
    await ui.closeMenu(menu);
    return result;
  }
  const go = commands.find(command => command.enabled);
  ui.need(go, 'Go to base is unavailable');
  const vendor = typeof globalThis.safeCast === 'function'
    ? await globalThis.safeCast(row.data.vendor, bg.IBGDerivedModelComponentVendor) : row.data.vendor;
  const base_id = await (await (await vendor?.BaseComponent)?.ParentNode)?.Guid;
  ui.need(base_id, 'Native base identity is unavailable');
  ui.click(ui.tid(go.name, menu), {menu});
  const base = await ui.poll(() => {
    const canvas = ui.bound(true).model;
    const selected = canvas?.FDiagram?.GetSelectedNodes?.();
    const candidate = selected?.length === 1 ? selected[0] : null;
    return candidate && ui.idle() && String(candidate.FGuid).toLowerCase() === String(base_id).toLowerCase()
      ? candidate : null;
  });
  return {...result, base_node_id: base.FGuid};
}
