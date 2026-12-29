export async function mainMenuAddress(ctx) {
  const {ui, before, input, task, pick, tid, click, wait, clear, snapshot,
    crumbText, breadcrumbPath, sameView, unchanged, markGesture, active, disabled} = ctx;
  const {need, inside, native, one, all, text} = ui;
  const samePath = (actual, path) =>
    actual.length === path.length && actual.every((label, index) => label === path[index]);
  const isPath = (current, path) => samePath(breadcrumbPath(current), path);
  const priorPath = breadcrumbPath(before);
  const priorTabLabel = text(before.tab);
  const crumb = path => {
    const element = one(before.crumbs.filter(el => tid(el) === before.crumbPrefix + path.join('>')));
    const labels = breadcrumbPath(before);
    need(element && path.every((label, index) => labels[index] === label),
      'MAIN_MENU_BREADCRUMB_UNVERIFIED');
    return element;
  };
  const atPath = path => {
    const needsViewChange = path.length > 2 && !samePath(priorPath, path);
    const serverRoot = path.length === 1 && path[0] === 'Сервер';
    return current => {
      if (!clear(current) || current.panel) return false;
      const emptyServerRoot = serverRoot && current.crumbs.length === 1
        && tid(current.crumbs[0]) === current.crumbPrefix + 'Сервер' && !crumbText(current.crumbs[0]);
      if (!isPath(current, path) && !emptyServerRoot) return false;
      // The card's repaint mask can be visible even when ExtJS isMasked() is false.
      const root = current.card?.el?.dom;
      const mask = '.bg-mask-message';
      if ((active(root) && root.matches(mask)) || (root && all(mask, root).some(active))) return false;
      if (needsViewChange && sameView(current)) {
        const label = text(current.tab);
        if (label === priorTabLabel || label !== path.at(-1)) return false;
      }
      // Report the verified route even when Studio leaves the server caption empty.
      return {...snapshot(current), breadcrumbs: path};
    };
  };
  const historyDisabled = (current, direction) => {
    const control = current.addressButton(direction);
    return active(control) && disabled(control);
  };

  if (input.command === 'backspace_outside') {
    const path = breadcrumbPath(before);
    const url = location.href;
    const noBrowserBack = () => {
      const canGoBack = globalThis.navigation?.canGoBack;
      return canGoBack === false || (canGoBack === undefined && globalThis.history?.length === 1);
    };
    const safe = current => unchanged(current) && current.panelRoot === before.panelRoot
      && !current.addressButton('cnrEditMode') && historyDisabled(current, 'back')
      && isPath(current, path) && location.href === url && document.activeElement === document.body
      && noBrowserBack();
    need((!before.panel || before.panel === 'packages') && path.length === 2 && path[0] === 'Сервер'
      && ['Начало', 'Пакеты'].includes(path[1]) && safe(before), 'MAIN_MENU_BACKSPACE_UNVERIFIED');
    await ctx.pressKey(document.body, 'Backspace', safe);
    return current => safe(current) && {...snapshot(current), backspace_unchanged: true};
  }

  if (input.command === 'history' || input.command === 'breadcrumb') {
    need(!before.panel && !before.addressButton('cnrEditMode'), 'MAIN_MENU_ADDRESS_BLOCKED');
    if (input.command === 'history') click(before.addressButton(input.direction));
    else click(crumb(input.path));
    return atPath(input.path);
  }
  if (input.command === 'breadcrumb_child') {
    need(!before.panel && !before.addressButton('cnrEditMode'), 'MAIN_MENU_ADDRESS_BLOCKED');
    const ancestor = crumb(input.path);
    const menuTid = tid(ancestor) + ';mn';
    need(!pick(menuTid), 'MAIN_MENU_ADDRESS_BLOCKED');
    const findArrow = () => one(all('.x-btn-wrap.x-btn-split.x-btn-split-right', ancestor));
    const arrow = findArrow();
    const unavailable = 'MAIN_MENU_BREADCRUMB_ARROW_UNAVAILABLE';
    need(arrow, unavailable);
    const arrowPoint = current => {
      if (!current || current.panel || current.addressButton('cnrEditMode') || !sameView(current)
        || !current.crumbs.includes(ancestor) || pick(menuTid) || !clear(current)
        || findArrow() !== arrow || !native(ancestor) || disabled(ancestor)) return null;
      const rect = arrow.getBoundingClientRect();
      if (rect.width <= 12) return null;
      const x = rect.x + rect.width - 6;
      const y = rect.y + rect.height / 2;
      return arrow.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
    };
    await wait(arrowPoint, unavailable);
    need(Date.now() < task.deadline - 300, unavailable);
    const point = arrowPoint(ctx.state());
    need(point, unavailable);
    markGesture();
    arrow.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, clientX: point.x, clientY: point.y}));
    const item = await wait(current => {
      const menu = pick(menuTid);
      if (!sameView(current) || !menu || !clear(current, {menu})) return false;
      const choice = inside(menu, menuTid + ';' + input.child);
      return text(choice) === input.child && choice;
    });
    click(item);
    return atPath([...input.path, input.child]);
  }

  const backspace = input.command === 'address_backspace';
  const cancelTyped = backspace || input.command === 'address_cancel';
  if (!cancelTyped && !['address_edit', 'address_apply', 'address_reject', 'address_empty'].includes(input.command)) return null;
  need(!before.panel, 'MAIN_MENU_ADDRESS_BLOCKED');
  const unavailable = 'MAIN_MENU_CONTROL_UNAVAILABLE';
  if (input.command === 'address_empty') need(active(before.addressButton('up')), unavailable);
  const addressParts = (root, id) => root?.querySelectorAll('[data-tid=' + JSON.stringify(id) + ']') ?? [];
  const addressPart = (root, id) => {
    const matches = addressParts(root, id);
    return matches.length === 1 ? matches[0] : null;
  };
  const ownedPanel = current => {
    const toolbar = native(current.bar);
    const panel = native(current.nav);
    return toolbar && panel?.ownerCt === toolbar ? panel : null;
  };
  const editorOpen = current =>
    [...addressParts(current.nav, current.prefix + ';cnrEditMode')].some(active);
  const field = current => {
    const panel = ownedPanel(current);
    if (!panel) return null;
    const editor = addressPart(current.nav, current.prefix + ';cnrEditMode');
    const owner = native(editor);
    if (!active(editor) || owner?.ownerCt !== panel || disabled(editor)) return null;
    const root = addressPart(editor, current.prefix + ';inputItem');
    const cmp = native(root);
    const el = cmp?.inputEl?.dom;
    return cmp?.ownerCt === owner && cmp.getXType?.() === 'combobox' && active(root) && !disabled(root)
      && active(el) && root.contains(el) && el.tagName === 'INPUT' && !el.readOnly && !disabled(el)
      ? el : null;
  };
  const switchControl = current => {
    const panel = ownedPanel(current);
    if (!panel || editorOpen(current)) return null;
    const mode = addressPart(current.nav, current.prefix + ';cnrNaviMode');
    const owner = native(mode);
    if (!active(mode) || owner?.ownerCt !== panel || disabled(mode)) return null;
    const buttons = mode.querySelectorAll('.navigation-panel-btn-switch');
    if (buttons.length !== 1) return null;
    const button = buttons[0];
    const component = native(button);
    return active(button) && mode.contains(button) && component?.ownerCt === owner && !disabled(button)
      ? {button, component, mode, owner, panel} : null;
  };
  const cursorControl = current => {
    const model = current.card.Controller?.FController?.FView?.el?.dom;
    return one([current.prefix + ';ModelForm;btnCursor', 'ModelForm;btnCursor']
      .map(id => inside(model, id)).filter(Boolean));
  };
  const cursor = cancelTyped && input.cancel_with === 'cursor' ? cursorControl(before) : null;
  const priorHistory = cancelTyped ? JSON.stringify(snapshot(before).history) : null;
  if (cancelTyped) {
    need(!editorOpen(before) && before.crumbs.length && (input.cancel_with !== 'cursor'
      || cursor && ui.hitPoint(cursor) && typeof native(cursor)?.focus === 'function'),
    'MAIN_MENU_ADDRESS_BLOCKED');
  }
  const alreadyOpen = editorOpen(before);
  let el;
  if (alreadyOpen) {
    el = field(before);
    need(el, unavailable);
  } else {
    const target = switchControl(before);
    need(target, unavailable);
    click(target.button, {stillOwned: () => {
      const current = ctx.state();
      if (!current || current.tab !== before.tab || current.nav !== before.nav || current.bar !== before.bar
        || !unchanged(current) || current.panel) return false;
      const found = switchControl(current);
      return found?.button === target.button && found.component === target.component
        && found.mode === target.mode && found.owner === target.owner && found.panel === target.panel;
    }});
    el = await wait(current => unchanged(current) && field(current));
  }
  const original = el.value;
  const readyField = () => {
    const current = ctx.state();
    return current && unchanged(current) && field(current) === el && ui.hitPoint(el);
  };
  const key = (value, code = 'MAIN_MENU_ADDRESS_BLOCKED') => {
    need(readyField(), code);
    el.focus();
    need(document.activeElement === el, 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
    markGesture();
    const keyCode = value === 'Enter' ? 13 : 27;
    el.dispatchEvent(new KeyboardEvent('keydown', {key: value, code: value, keyCode,
      which: keyCode, bubbles: true, cancelable: true}));
  };
  if (input.command === 'address_edit') {
    key('Escape', alreadyOpen ? unavailable : 'MAIN_MENU_ADDRESS_BLOCKED');
    return current => unchanged(current) && !editorOpen(current)
      && (!priorPath.length || isPath(current, priorPath))
      && {...snapshot(current), editor_path: original, editor_open: false, address_result: 'cancelled'};
  }

  const address = input.command === 'address_empty' ? '' : input.address;
  if (cancelTyped) need(el.tagName === 'INPUT' && el.type === 'text', 'MAIN_MENU_ADDRESS_BLOCKED');
  need(readyField(), alreadyOpen ? unavailable : 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
  el.focus();
  need(document.activeElement === el, 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
  markGesture();
  el.value = address;
  el.dispatchEvent(new Event('input', {bubbles: true}));
  if (cancelTyped) {
    const ownsEditor = current => unchanged(current) && field(current) === el
      && el.tagName === 'INPUT' && el.type === 'text';
    if (backspace) {
      need(el.value === address, 'MAIN_MENU_ADDRESS_BLOCKED');
      await ctx.backspaceAtEnd(el, ownsEditor);
      key('Escape');
    } else if (cursor) {
      const unverified = 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED';
      const readyCursor = () => {
        const current = ctx.state();
        const component = native(cursor);
        need(current && ownsEditor(current) && el.value === address && document.activeElement === el
          && cursorControl(current) === cursor && typeof component?.focus === 'function', unverified);
        return ui.hitPoint(cursor) && component;
      };
      await ctx.waitFor(readyCursor, unverified);
      const component = readyCursor();
      need(component && Date.now() < task.deadline - 300, unverified);
      component.focus();
    } else {
      await ctx.pressKey(el, 'Escape', current => ownsEditor(current) && el.value === address);
    }
    return current => {
      if (!unchanged(current) || editorOpen(current) || !isPath(current, priorPath)) return false;
      const focus = document.activeElement;
      if (cursor && (cursorControl(current) !== cursor || !focus || !cursor.contains(focus)
        && focus !== inside(current.card.el?.dom, current.prefix + ';ModelForm;cmpDiagram'))) return false;
      const output = snapshot(current);
      return JSON.stringify(output.history) === priorHistory
        && {...output, editor_open: false, address_result: backspace ? 'backspace_verified' : 'cancelled'};
    };
  }
  key('Enter');

  if (input.command === 'address_apply') {
    const applied = atPath(input.path);
    return current => {
      const output = !editorOpen(current) && applied(current);
      return output && {...output, editor_open: false, address_result: 'applied'};
    };
  }
  if (input.command === 'address_empty') return current => unchanged(current) && !editorOpen(current)
    && isPath(current, ['']) && historyDisabled(current, 'up')
    && {...snapshot(current), editor_open: false, address_result: 'empty'};

  const earliest = Date.now() + 3000;
  need(earliest < task.deadline - 300, 'MAIN_MENU_UNCONFIRMED');
  return current => Date.now() >= earliest && unchanged(current) && field(current)?.value === address
    && !all('.bg-notify-msg-color-error,.bg-notify-msg-color-warning').length
    && {...snapshot(current), editor_open: true, address_result: 'rejected'};
}
