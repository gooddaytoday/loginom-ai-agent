export async function mainMenuTree(ctx) {
  const {ui, before, input, pick, tid, click, wait, clear, snapshot, sameView, unchanged, breadcrumbPath,
    markGesture, disabled, active, activeDialog} = ctx;
  const {need, all, one, inside, native, text} = ui;
  if (!input.command.startsWith('tree_')) return null;
  need(before.panel === 'navigator' && before.panelRoot, 'MAIN_MENU_NAVIGATOR_UNAVAILABLE');
  const root = before.panelRoot;
  const treeTid = 'MF;MapTreeForm;tree';
  const column = 'MF;MapTreeForm;colNavigation_';
  const panelCmp = native(root);
  const cmp = native(inside(root, treeTid));
  const view = cmp?.getView?.() ?? panelCmp?.getView?.() ?? cmp;
  const treeStore = () => view?.getStore?.() ?? cmp?.getStore?.() ?? panelCmp?.getStore?.();
  const store = treeStore();
  const storeRoot = store?.getRoot?.();
  const ready = () => storeRoot && treeStore() === store && store.getRoot() === storeRoot
    && store.isLoading?.() === false;
  need(view?.findItemByChild && view.getRecord && ready() && storeRoot.isRoot?.() === true
    && storeRoot.data?.root === true, 'MAIN_MENU_TREE_UNVERIFIED');

  const recordPath = record => {
    const labels = [];
    for (let node = record; node && labels.length < 32; node = node.parentNode) {
      if (typeof node.data?.text !== 'string' || !node.data.text) return null;
      labels.unshift(node.data.text);
      if (node === storeRoot) return labels;
    }
    return null;
  };
  const rendered = el => {
    const item = view.findItemByChild(el);
    const record = item && root.contains(item) && view.getRecord(item);
    const path = recordPath(record);
    return path && text(el) === path.at(-1) ? {path, record, el} : null;
  };
  const samePath = (a, b) => a && a.length === b.length && a.every((label, index) => label === b[index]);
  const escapedTid = path => column + path.map(label => label.replace(/[\s-]/g, '_')).join('>');
  const row = path => {
    const el = inside(root, escapedTid(path) + ';TreeText');
    const found = el && rendered(el);
    return found && samePath(found.path, path) ? found : null;
  };
  const selectionModel = () => panelCmp?.getSelectionModel?.() ?? cmp?.getSelectionModel?.()
    ?? view?.getSelectionModel?.();
  const selected = () => {
    const list = selectionModel()?.getSelection?.();
    return list?.length === 1 ? list[0] : null;
  };
  const owned = current => current && current.panelRoot === root && sameView(current) && ready();
  if (input.command === 'tree_inspect') {
    return current => owned(current) && clear(current) && {
      ...snapshot(current),
      tree_rows: all('[data-tid]', root).filter(el => tid(el).startsWith(column) && tid(el).endsWith(';TreeText'))
        .map(rendered).filter(Boolean).slice(0, 300).map(({path, record}) => ({
          path, expanded: record.data.expanded === true, leaf: record.data.leaf === true,
        })),
      ...(recordPath(selected()) ? {selection: recordPath(selected())} : {}),
    };
  }

  const target = row(input.path);
  need(target, 'MAIN_MENU_TREE_TARGET_UNVERIFIED');
  const {record, el} = target;
  if (input.command === 'tree_expand') {
    need(typeof record.data.expanded === 'boolean' && record.data.leaf !== true, 'MAIN_MENU_TREE_NOT_EXPANDABLE');
    if (record.data.expanded !== input.expanded) {
      const expander = inside(root, escapedTid(input.path) + ';TreeExpander');
      need(expander && view.findItemByChild(expander) === view.findItemByChild(el), 'MAIN_MENU_TREE_TARGET_UNVERIFIED');
      click(expander, {nativeControl: false});
    }
    return current => owned(current) && clear(current) && row(input.path)?.record === record
      && record.data.loading !== true && record.data.expanded === input.expanded
      && {...snapshot(current), expanded: input.expanded};
  }

  const commands = ['btnShow', 'btnExpand', 'btnCollapse', 'btnExpandToNodes', 'btnFindNode', 'mn.ch',
    'btnAddNode', 'btnPublishPackage', 'btnAddSchedulerJob', 'btnEditProperties', 'btnClosePackage',
    'btnConfigureModelNode', 'btnSetNodeActive', 'btnRemoveNode', 'btnShowViews', 'btnEditVisibility',
    'btnAddSchedulerJobByNode', 'btnShowBaseNode', 'btnShowReferenceSource'];
  const contextRoot = () => one([...new Set(commands.map(name => pick('mn;' + name)?.closest('.x-menu')).filter(Boolean))]);
  const sourcePath = breadcrumbPath(before);
  const rowInView = current => owned(current) && samePath(breadcrumbPath(current), sourcePath) && row(input.path);
  const ownsMenu = (current, menu) => rowInView(current)?.record === record && selected() === record
    && menu && contextRoot() === menu && clear(current, {menu});
  const openMenu = async () => {
    let current = ctx.state();
    const initial = rowInView(current);
    need(initial?.record === record && clear(current) && !contextRoot(),
      'MAIN_MENU_TREE_CONTEXT_UNVERIFIED');
    // ExtJS opens a context menu without selecting the row under the pointer.
    if (selected() !== record) {
      const model = selectionModel();
      need(typeof model?.select === 'function', 'MAIN_MENU_TREE_CONTEXT_UNVERIFIED');
      need(ui.hitPoint(initial.el), 'MAIN_MENU_CONTROL_UNAVAILABLE');
      markGesture();
      model.select(record);
      current = ctx.state();
    }
    const target = rowInView(current);
    need(target?.record === record && selected() === record && clear(current) && !contextRoot(),
      'MAIN_MENU_TREE_CONTEXT_UNVERIFIED');
    const point = ui.hitPoint(target.el);
    need(point, 'MAIN_MENU_CONTROL_UNAVAILABLE');
    markGesture();
    target.el.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true,
      button: 2, clientX: point.x, clientY: point.y}));
    return wait(next => {
      const menu = contextRoot();
      return ownsMenu(next, menu) && menu;
    });
  };
  if (input.command === 'tree_close') {
    need(record.data.node === ctx.prepared.packageNode, 'MAIN_MENU_PACKAGE_UNVERIFIED');
    return ctx.packageDriver(ctx, {
      open: openMenu,
      button: (current, menu) => ownsMenu(current, menu) && inside(menu, 'mn;btnClosePackage'),
    });
  }
  const packageJob = input.command === 'tree_form_cancel' && input.form === 'package_job';
  const nodeJob = input.command === 'tree_form_cancel' && input.form === 'node_job';
  const job = packageJob || nodeJob;
  const pkg = ctx.prepared.packageNode;
  const publish = input.command === 'tree_form_cancel' && input.form === 'publish';
  const publishFile = publish && pkg?.PackageFileName;
  const publishDraft = publish && (publishFile === '' || publishFile === null);
  const publishTarget = () => pkg && record.data.node === pkg && pkg.PackageFileName === publishFile
    && (!publishDraft || pkg.ReadOnly === false);
  if (publish) {
    need(publishTarget() && input.path.length === 3 && input.path[1] === 'Пакеты', 'MAIN_MENU_PACKAGE_UNVERIFIED');
    const file = typeof publishFile === 'string' && '/' + publishFile.replaceAll('\\', '/').replace(/^\/+/, '');
    need(publishDraft ? !ctx.task.packagePath : file && file === ctx.task.packagePath, 'MAIN_MENU_PACKAGE_UNVERIFIED');
  }
  function ownsJobTarget() {
    let node = record.data.node;
    if (packageJob) return pkg && node === pkg;
    if (!node || node === pkg) return false;
    for (let depth = 0; node && depth < 32; depth++, node = node.ParentNode) {
      if (node === pkg) return true;
    }
    return false;
  }
  if (job) need(input.path[1] === 'Пакеты' && Boolean(input.path[2]) && ownsJobTarget(),
    'MAIN_MENU_PACKAGE_UNVERIFIED');
  const menu = await openMenu();
  const item = (name, context = menu) => ownsMenu(ctx.state(), context) && inside(context, 'mn;' + name);
  const dismiss = context => {
    const current = ctx.state();
    need(ownsMenu(current, context) && typeof native(context)?.hide === 'function', 'MAIN_MENU_TREE_CONTEXT_UNVERIFIED');
    native(context).hide();
  };
  if (input.command.startsWith('tree_find')) {
    return ctx.findDriver(ctx, {item, owned, selected, record, recordPath, samePath});
  }
  if (input.command === 'tree_context') {
    need(ownsMenu(ctx.state(), menu), 'MAIN_MENU_TREE_CONTEXT_UNVERIFIED');
    const context_menu = commands.flatMap(name => {
      const el = inside(menu, 'mn;' + name);
      return el ? [{name, label: text(el), enabled: !disabled(el), checked: native(el)?.checked === true}] : [];
    });
    dismiss(menu);
    return current => owned(current) && clear(current) && !contextRoot() && selected() === record
      && {...snapshot(current), selection: input.path, context_menu};
  }
  if (input.command === 'tree_route') {
    const button = {show: 'btnShow', configure: 'btnConfigureModelNode', views: 'btnShowViews'}[input.route];
    const node = input.route === 'show' ? record.data.node : null;
    if (input.route !== 'show') {
      need(!samePath(sourcePath, input.destination) && input.path.every((part, index) => part === input.destination[index]),
        'MAIN_MENU_TREE_TARGET_UNVERIFIED');
    }
    click(item(button));
    return current => clear(current) && !contextRoot()
      && samePath(breadcrumbPath(current), input.destination) && (!node || current.node === node)
      && {...snapshot(current), selection: input.path};
  }
  if (['tree_ports', 'tree_expand_to'].includes(input.command)) {
    need(input.destination.length > input.path.length
      && input.path.every((part, index) => part === input.destination[index]), 'MAIN_MENU_TREE_TARGET_UNVERIFIED');
  }
  if (input.command === 'tree_expand_to') {
    if (Boolean(row(input.destination)) !== input.expanded) click(item('btnExpandToNodes'));
    else dismiss(menu);
    return current => owned(current) && clear(current) && !contextRoot()
      && Boolean(row(input.destination)) === input.expanded && {...snapshot(current), expanded: input.expanded};
  }
  if (input.command === 'tree_ports') {
    const toggle = item('mn.ch');
    const control = native(toggle);
    need(control?.getXType?.() === 'menucheckitem' && typeof control.checked === 'boolean'
      && text(toggle) === 'Отображать все порты', 'MAIN_MENU_TREE_PORTS_UNVERIFIED');
    if (control.checked !== input.open) click(toggle);
    else dismiss(menu);
    await wait(current => owned(current) && clear(current) && !contextRoot()
      && Boolean(row(input.destination)) === input.open && current);
    const check = await openMenu();
    const checked = native(item('mn.ch', check))?.checked;
    dismiss(check);
    need(checked === input.open, 'MAIN_MENU_TREE_PORTS_UNVERIFIED');
    return current => owned(current) && clear(current) && !contextRoot()
      && Boolean(row(input.destination)) === input.open && {...snapshot(current), ports: checked};
  }
  if (input.command === 'tree_form_cancel') {
    const [button, id, label] = {
      link: ['btnAddNode', 'AddPackageLinkForm', 'Добавление ссылки на пакет'],
      publish: ['btnPublishPackage', 'MF;PublishedPackagesAddForm', 'Добавление веб-сервиса'],
      visibility: ['btnEditVisibility', 'SelectVisibilityForm', null],
      package_job: ['btnAddSchedulerJob', 'MF;ModalWindow_JobEditor', null],
      node_job: ['btnAddSchedulerJobByNode', 'MF;ModalWindow_JobEditor', null],
      package_properties: ['btnEditProperties', 'PackageForm', null],
      module_properties: ['btnEditProperties', null, 'Переименование модуля'],
    }[input.form];
    const formWindow = () => activeDialog(id);
    if (input.form === 'link') {
      need(input.path.at(-1) === 'Ссылки' && record.data.node?.constructor?.name === 'ReferencesTreeNode',
        'MAIN_MENU_TREE_TARGET_UNVERIFIED');
    }
    const packageFile = job ? pkg.PackageFileName : null;
    const jobSource = current => rowInView(current)?.record === record && selected() === record
      && ownsJobTarget() && pkg.PackageFileName === packageFile;
    const notices = () => all('[data-tid]').filter(el => /^toast(?:-\d+)?$/.test(tid(el) ?? ''));
    const existingNotices = job && new Map(notices().map(el => [el, text(el)]));
    const noNewNotice = () => notices().every(el => existingNotices.get(el) === text(el));
    const nativeWarning = (box, message) => text(inside(box, 'msgbox;p.h;p.t')) === 'Loginom 7.4.2'
      && inside(box, 'msgbox;cnt;cmp')?.classList.contains('x-message-box-warning')
      && inside(box, 'msgbox;cnt;cnt;cmp')?.textContent === message;
    const warningOk = box => {
      const footer = inside(box, 'msgbox;tlb');
      const ok = inside(footer, 'msgbox;tlb;ok');
      const buttons = footer && all('[data-tid]', footer).filter(el =>
        active(el) && /^msgbox;tlb;[^;]+$/.test(tid(el)));
      return active(ok) && text(ok) === 'OK' && buttons.length === 1 ? ok : null;
    };
    if (job) need(jobSource(ctx.state()), 'MAIN_MENU_PACKAGE_UNVERIFIED');
    const publishSource = current => owned(current) && selected() === record && row(input.path)?.record === record
      && publishTarget();
    if (publish) {
      const current = ctx.state();
      need(publishSource(current) && clear(current, {menu}), 'MAIN_MENU_PACKAGE_UNVERIFIED');
    }
    need(!formWindow(), 'MAIN_MENU_DIALOG_ALREADY_OPEN');
    click(item(button));
    if (publishDraft) {
      const readWarning = current => {
        const box = activeDialog();
        if (!publishSource(current) || !box
          || native(box)?.$className !== 'Ext.window.MessageBox' || !clear(current, {modal: box})
          || formWindow() || !nativeWarning(box, 'Перед публикацией необходимо сохранить пакет "' + input.path.at(-1) + '"')) {
          return null;
        }
        const ok = warningOk(box);
        return ok && {box, ok};
      };
      const warning = await wait(readWarning);
      click(warning.ok);
      return current => publishSource(current) && clear(current) && !active(warning.box) && !formWindow()
        && samePath(breadcrumbPath(current), sourcePath) && {...snapshot(current), publish_result: 'save_required'};
    }
    let quietSince = Date.now();
    let observedDialog = false;
    const response = await wait(current => {
      if (job) {
        need(jobSource(current) && noNewNotice(), 'MAIN_MENU_SCHEDULER_OUTCOME_UNVERIFIED');
        observedDialog ||= ui.classifyOverlays().dialogs.some(active);
        const refusal = activeDialog();
        if (native(refusal)?.$className === 'Ext.window.MessageBox' && clear(current, {modal: refusal}) && !formWindow()) {
          const ok = warningOk(refusal);
          if ((packageFile === '' || packageFile === null)
            && nativeWarning(refusal, 'Перед добавлением задачи необходимо сохранить пакет "' + input.path[2] + '"')
            && ok) {
            return {modal: refusal, ok, scheduler_result: 'save_required'};
          }
          if (text(inside(refusal, 'msgbox;p.h;p.t')) === 'Loginom 7.4.2'
            && /^У текущего пользователя отсутствуют права на пакетное выполнение[.!]?$/.test(
              text(inside(refusal, 'msgbox;cnt;cnt;MessagesView')))) {
            return {modal: refusal, scheduler_denied: true};
          }
        }
        if (!clear(current) || formWindow()) quietSince = Date.now();
        else if (packageFile && !observedDialog && Date.now() - quietSince >= 1000) {
          return {scheduler_result: 'editor_not_observed'};
        }
      }
      const found = formWindow();
      if (!(job ? jobSource(current) : sameView(current)) || !found || !clear(current, {modal: found})) return null;
      if (input.form === 'module_properties') {
        return native(found)?.$className === 'Ext.window.MessageBox'
          && text(inside(found, 'msgbox;p.h;p.t')) === label
          && active(inside(found, 'msgbox;cnt;cnt;txt')) && {modal: found};
      }
      return (!label || text(found).includes(label) || native(found)?.getTitle?.() === label) && {modal: found};
    });
    const {modal, ok: warningButton, ...scheduler} = response;
    if (scheduler.scheduler_result === 'editor_not_observed') {
      return current => jobSource(current) && clear(current) && !formWindow()
        && noNewNotice()
        && {...snapshot(current), ...scheduler};
    }
    if (scheduler.scheduler_result || scheduler.scheduler_denied) {
      const ok = warningButton ?? inside(modal, 'msgbox;tlb;ok');
      const buttons = all('[data-tid]', modal).filter(el => active(el) && /^msgbox;tlb;[^;]+$/.test(tid(el)));
      need(ok && buttons.length === 1 && buttons[0] === ok && text(ok) === 'OK'
        && (!warningButton || warningOk(modal) === warningButton), 'MAIN_MENU_DIALOG_UNVERIFIED');
      click(ok);
      return current => jobSource(current) && clear(current) && !active(modal) && !formWindow() && noNewNotice()
        && {...snapshot(current), ...scheduler};
    }
    const locale = input.form === 'package_properties' && native(inside(modal, id + ';cbxLocale'));
    const localeCode = locale?.getValue?.();
    const localeLabel = locale?.getRawValue?.();
    if (input.form === 'package_properties') {
      need(typeof localeCode === 'string' && localeCode && typeof localeLabel === 'string' && localeLabel,
        'MAIN_MENU_DIALOG_UNVERIFIED');
    }
    const guid = input.form === 'visibility' ? native(inside(modal, id + ';edtGUID'))?.getValue?.() : null;
    const validGuid = typeof guid === 'string'
      && /^(?:\{[0-9a-f-]{36}\}|[0-9a-f-]{36})$/i.test(guid);
    const cancel = inside(modal, {
      publish: id + ';btnClose',
      module_properties: 'msgbox;tlb;cancel',
    }[input.form] ?? id + ';btnCancel');
    need(active(cancel) && text(cancel) === 'Отмена', 'MAIN_MENU_DIALOG_UNVERIFIED');
    click(cancel);
    return current => unchanged(current) && !active(modal) && {
      ...snapshot(current), form_cancelled: input.form, ...(validGuid ? {object_guid: guid} : {}),
      ...(locale ? {locale: {code: localeCode, label: localeLabel}} : {}),
    };
  }
  return null;
}
