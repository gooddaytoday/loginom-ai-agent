export async function webServicesForm(ctx) {
  const {ui, request, wait, clear, find, named, native, visible, point, click, fail, cleanups, button,
    message, pathOf, read, registry, entry, withMenu, target, select, publication, matches, same, state,
    normalizePublishedName, resetEffect} = ctx;
  const {command, file_name: file = null, package_source: source = 'open'} = request;
  const editing = command === 'edit' || request.form === 'edit';
  const cancel = command === 'cancel_form' || request.apply === false;
  const formName = 'PublishedPackagesAddForm';
  const anchor = () => find(formName + ';cbxPackage');
  const before = editing ? target(state, true) : null;
  if (!editing && file && matches(state.roots, file).length) fail('PUBLICATION_DUPLICATE');

  if (editing) {
    select(state, before);
    click(button('btnEdit'));
  } else if (source === 'packages_list') {
    const packages = await entry(file);
    const add = find('PackagesListForm;btnPublish', packages.root);
    if (add) click(add);
    else await withMenu(packages.row, menu => click(ui.inside(menu, 'mn;btnPublish'), {menu}));
  } else {
    click(button('btnAdd'));
  }

  const element = await wait(anchor, 'publication form');
  const prefix = element.getAttribute('data-tid').slice(0, -';cbxPackage'.length);
  const control = name => ui.one(ui.exact(prefix + ';' + name), name);
  const form = element.closest('.x-window,.bg-dialog,[role="dialog"]') ?? ui.one(ui.exact(prefix));
  const modal = form?.matches('.x-window,.bg-dialog,[role="dialog"]') ? form : null;
  // Studio leaves the opening panel marked as masked while its own modal is open.
  const parentTid = prefix.slice(0, prefix.lastIndexOf(';'));
  const parent = modal?.getAttribute('data-tid') === prefix
    ? ui.one(ui.exact(parentTid), 'publication form parent') : null;
  const formParent = named(parent, 'PublishedPackagesListForm') || named(parent, 'PackagesListForm') ? parent : null;
  const allowance = {modal, behind: form, formParent};
  const combo = native(element);
  const disabled = field => field?.disabled === true || field?.isDisabled?.() === true;
  const closeForm = async () => {
    if (!visible(element)) return;
    ui.need(anchor() === element, 'Publication form changed');
    click(control('btnClose'), allowance);
    await wait(() => !visible(element), 'publication form closure');
  };
  cleanups.push(closeForm);
  await wait(() => clear(allowance) && combo, 'ready publication form');
  const title = ui.text(control('p.h;p.t'));
  ui.need(!title || (editing ? /редактирован|изменени/i : /добавлен|публикация/i).test(title),
    'Unexpected publication form title');
  ui.need(!editing || disabled(combo) || combo.readOnly === true, 'Edit form allows replacing the source file');

  const binding = () => {
    const record = combo.getSelection?.();
    const path = record?.get?.('FileName');
    const value = combo.getValue?.();
    const raw = combo.getRawValue?.();
    const recordValue = record?.get?.(combo.valueField ?? 'id');
    if (!file) return !path && !value && !raw;
    if (pathOf(raw) !== file) return false;
    return record ? pathOf(path) === file &&
      (pathOf(value) === file || recordValue != null && value === recordValue)
      : (editing || source === 'packages_list') && pathOf(value) === file;
  };
  if (!editing && file && source === 'open' && !binding()) {
    click(control('cbxPackage;trg_picker'), allowance);
    try {
      const bound = await wait(() => control('cbxPackage;boundlist'), 'open package list');
      const list = native(bound);
      const item = ui.one(ui.all('.x-boundlist-item', bound).filter(el =>
        pathOf(list?.getRecord?.(el)?.get?.('FileName')) === file), 'open package by full path');
      if (!item) fail('PUBLICATION_OPEN_PACKAGE_NOT_FOUND');
      click(item, allowance);
    } finally {
      if (visible(control('cbxPackage;boundlist')) && clear(allowance)) combo.collapse?.();
    }
  } else if (!editing && file && source === 'file') {
    click(control('cbxPackage;trg_trgOpen'), allowance);
    const open = await wait(() => find('DialogForm;btnOpen') ?? find('OpenDialogForm;btnOpen'), 'publication file dialog');
    const dialog = open.closest('.x-window,.bg-dialog,[role="dialog"]');
    ui.need(dialog && dialog !== form, 'Publication file picker is not a separate dialog');
    const picker = {...allowance, modal: dialog};
    const field = find('edtFileName', dialog);
    const close = find('btnCancel', dialog);
    cleanups.push(() => { if (visible(dialog)) click(close, picker); });
    const input = native(field);
    await wait(() => clear(picker) && input, 'ready publication file dialog');
    point(field, picker);
    input.setValue(file);
    ui.need(pathOf(input.getValue?.()) === file && pathOf(input.getRawValue?.()) === file,
      'File picker did not take the exact path');
    click(open, picker);
    await wait(() => !visible(dialog), 'file picker closure');
  }
  await wait(() => clear(allowance) && binding(), 'exact publication file binding');

  const modes = {
    common: 'rdoUseDisNamespace', package: 'rdoGenerateForPackage',
    package_version: 'rdoGenerateForPackageVersion', custom: 'rdoCustom',
  };
  const get = name => native(control(name));
  const value = name => get(name)?.getValue?.();
  const mode = request.namespace_mode;
  if (mode && value(modes[mode]) !== true) click(control(modes[mode] + ';DisplayEl'), allowance);
  const modeValue = () => {
    const checked = Object.keys(modes).filter(name => value(modes[name]) === true);
    return checked.length === 1 ? checked[0] : null;
  };
  await wait(() => mode ? modeValue() === mode : modeValue(), 'namespace radio mode');
  if (mode === 'custom') {
    point(control('edtNamespace'), allowance);
    get('edtNamespace').setValue(request.custom_namespace);
    ui.need(value('edtNamespace') === request.custom_namespace, 'Custom namespace differs from the request');
  }
  const mcp = request.publish_mcp_server;
  if (mcp !== undefined && value('chbPublishMcpServer') !== mcp) {
    ui.need(!disabled(get('chbPublishMcpServer')), 'MCP publishing control is disabled');
    click(control('chbPublishMcpServer;DisplayEl'), allowance);
  }
  const preview = value('edtNamespace') ?? '';
  const formOutput = {namespace_mode: modeValue(), namespace: preview,
    publish_mcp_server: value('chbPublishMcpServer') === true,
    auto_refresh: value('chbRefreshOnSave') === true,
    auto_refresh_disabled: disabled(get('chbRefreshOnSave')),
    file_locked: disabled(combo) || combo.readOnly === true, file_name: file};
  ui.need(binding() && (mcp === undefined || formOutput.publish_mcp_server === mcp),
    'Publication form changed before submission');

  if (cancel) {
    await closeForm();
    if (source === 'packages_list') {
      await ctx.returnToRegistry();
    }
    ui.need(same(await read()), 'Registry changed while cancelling the form');
    return {cancelled: true, form: formOutput};
  }

  const errors = {
    PUBLICATION_EMPTY_NAMESPACE: /^Пространство имен не может быть пустым[.!]?$/i,
    PUBLICATION_DRAFT: /^Не указан путь к файлу пакета[.!]?$/i,
    PUBLICATION_DUPLICATE: /^Пакет\s+.+\s+уже опубликован[.!]?$/i,
    PUBLICATION_NO_METHODS: /^Пакет не содержит ни одного опубликованного узла[.!]?$/i,
  };
  const codeOf = value => Object.keys(errors).find(code => errors[code].test(value));
  click(control('btnPublish'), allowance, true);
  let warning;
  const result = await wait(() => {
    const dialog = message(['ok'], value => !!codeOf(value));
    if (dialog) return dialog;
    return !visible(element) && clear() && {closed: true};
  }, 'publication form result');
  if (!result.closed) {
    const code = codeOf(result.value);
    click(result.ok, {...allowance, modal: result.box});
    await wait(() => !visible(result.box), 'publication message closure');
    if (code !== 'PUBLICATION_NO_METHODS') {
      await closeForm();
      if (source === 'packages_list') await ctx.returnToRegistry();
      ui.need(same(await read()), 'Registry changed after rejected publication');
      resetEffect();
      fail(code);
    }
    warning = code;
  }
  await wait(() => !visible(element), 'applied publication form closure');
  if (source === 'packages_list' && !registry()) await ctx.returnToRegistry();
  const stem = file?.split('/').at(-1).slice(0, -4);
  const name = stem && normalizePublishedName(stem);
  const namespace = formOutput.namespace_mode === 'custom' ? preview :
    preview.split('/').map(part => part === stem ? name : part).join('/');
  const updated = await wait(() => {
    const current = clear() && registry();
    const rows = current && matches(current.roots, file);
    if (rows?.length !== 1) return null;
    const value = publication(rows[0]);
    return value.namespace === namespace && value.publish_mcp_server === formOutput.publish_mcp_server &&
      value.auto_refresh === formOutput.auto_refresh && (stem === name || value.name === name) &&
      (!warning || value.child_count === 0) && value;
  }, 'verified publication settings');
  return {...(warning ? {warning} : {}), publication: updated, form: formOutput};
}

export async function webServicesNavigate(ctx) {
  const {navigation, request, ui, entry, withMenu, find, clear, click, wait, native, visible, point,
    registry, selected, matches, root, record, cell, named, activeView, activeCard, rememberTab, pathOf, fail} = ctx;
  const file = request.file_name;
  if (navigation === 'show_in_published') {
    const source = await entry(file);
    const available = el => visible(el) && native(el)?.isDisabled?.() !== true && ui.hitPoint(el) && el;
    const toolbar = () => available(find('PackagesListForm;btnShowInPublished', source.root));
    const label = 'available Show in Published control';
    try {
      const target = await wait(() => clear() && (toolbar() || (ui.hitPoint(source.row) && source.row)), label);
      if (target !== source.row) click(target);
      else {
        const usedMenu = await withMenu(source.row, async menu => {
          const item = await wait(() => clear({menu}) &&
            (available(ui.inside(menu, 'mn;btnShowInPublished')) || toolbar()), label);
          if (!menu.contains(item)) return false;
          click(item, {menu});
          return true;
        });
        if (!usedMenu) click(await wait(() => clear() && toolbar(), label));
      }
    } catch (error) {
      if (error.message === `Timed out waiting for ${label}` ||
          error.message === 'Timed out waiting for publication context menu') fail('PUBLICATION_CONTROL_UNAVAILABLE');
      throw error;
    }
    await wait(() => {
      const current = clear() && registry();
      const hits = current && matches(current.roots, file);
      return hits?.length === 1 && selected(current, hits[0]);
    }, 'selected publication in registry');
    rememberTab('PublishedPackagesListForm');
    return {kind: navigation, file_name: file};
  }

  const command = {
    open_package: 'pmiOpenPackage', reveal_in_explorer: 'pmiRevealInExplorer', open_node: 'pmiOpenNode',
  }[navigation];
  let item = record;
  if (navigation === 'open_node') {
    item = ui.one(record.childNodes.filter(child => child.data.leaf === true &&
      String(child.data.GlobalNodeID) === request.global_node_id), 'published method');
    ui.need(item, 'Published method not found');
    point(cell(record));
    record.expand();
  }
  const pathCell = await wait(() => {
    if (navigation !== 'open_node') return cell(item);
    if (!clear() || record.isExpanded() !== true) return null;
    const el = cell(item);
    if (!visible(el)) return null;
    const bounds = find('trpPublishedPackagesList;tree', activeView())?.getBoundingClientRect();
    const {x, y, width, height} = el.getBoundingClientRect();
    if (bounds && (x < bounds.x || y < bounds.y ||
        x + width > bounds.x + bounds.width || y + height > bounds.y + bounds.height)) {
      el.scrollIntoView?.({block: 'nearest'});
    }
    const ready = cell(item);
    return ui.hitPoint(ready) && ready;
  }, 'publication path cell');
  await withMenu(pathCell, menu => {
    const current = registry();
    ui.need(current?.roots.includes(record) && record.data.IsFileAccess === true &&
      pathOf(record.data.FileName) === root.file_name && selected(current, record),
    'Publication changed before navigation');
    click(ui.inside(menu, 'mn;' + command), {menu});
  });

  return wait(async () => {
    if (!clear()) return null;
    const view = activeView();
    if (navigation === 'reveal_in_explorer') {
      if (!named(view, 'FileStorageForm')) return null;
      rememberTab('FileStorageForm');
      const grid = native(find('FileStorageForm;pnlFileStorage;tbl', view));
      const store = grid?.getStore?.() ?? grid?.ownerGrid?.getStore?.();
      const selection = (grid?.getSelectionModel?.() ?? grid?.ownerGrid?.getSelectionModel?.())?.getSelection?.();
      const row = selection?.[0];
      if (store?.isLoading?.() !== false || selection?.length !== 1 || pathOf(row?.data?.FilePath) !== file ||
          !visible((grid.getView?.() ?? grid).getNode?.(row))) return null;
      return {kind: navigation, file_name: file};
    }
    if (!named(view, 'ModelForm')) return null;
    const controller = activeCard()?.Controller;
    let node = controller?.Node?.data?.node;
    const globalId = navigation === 'open_node' ? await node?.FModelNode?.GlobalNodeID : null;
    for (let depth = 0; node && !node.PackageFileName && depth < 32; depth++) node = node.ParentNode;
    if (pathOf(node?.PackageFileName) !== file) return null;
    if (navigation === 'open_package') return {kind: navigation, file_name: file};
    const graph = controller?.FController?.FDiagram?.FmxGraph;
    const nodes = controller?.FController?.FDiagram?.FNodes?.FCollection;
    const selected = graph?.getSelectionCell?.();
    const activeNode = Array.isArray(nodes) && nodes.find(node => selected && node.FCell === selected);
    const selectedId = await activeNode?.FModelNode?.GlobalNodeID;
    if ([globalId, selectedId].some(id => id != null && String(id) === request.global_node_id)) {
      return {kind: navigation, file_name: file, global_node_id: request.global_node_id};
    }
    return null;
  }, 'verified publication navigation destination');
}
