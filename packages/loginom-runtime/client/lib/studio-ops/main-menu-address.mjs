export async function mainMenuAddress(ctx) {
  const {ui, before, input, task, pick, tid, click, wait, clear, snapshot,
    crumbText, sameView, unchanged, guard, markGesture} = ctx;
  const {need, inside, native, one, all, visible, text} = ui;
  const labels = current => current.crumbs.map(crumbText);
  const isPath = (current, path) => {
    const actual = labels(current);
    return actual.length === path.length && actual.every((label, index) => label === path[index]);
  };
  const crumb = path => {
    const element = one(before.crumbs.filter(el => tid(el) === before.crumbPrefix + path.join('>')));
    need(element && path.every((label, index) => labels(before)[index] === label),
      'MAIN_MENU_BREADCRUMB_UNVERIFIED');
    return element;
  };
  const atPath = path => current => clear(current) && !current.panel
    && isPath(current, path) && snapshot(current);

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
    const arrow = one(all('.x-btn-wrap.x-btn-split.x-btn-split-right', ancestor));
    const rect = arrow?.getBoundingClientRect();
    const x = rect && rect.x + rect.width - 6;
    const y = rect && rect.y + rect.height / 2;
    guard();
    need(rect?.width > 12 && native(ancestor) && !ctx.disabled(ancestor)
      && arrow.contains(document.elementFromPoint(x, y)), 'MAIN_MENU_BREADCRUMB_ARROW_UNAVAILABLE');
    markGesture();
    arrow.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, clientX: x, clientY: y}));
    const item = await wait(current => {
      const menu = pick(menuTid);
      if (!sameView(current) || !menu || !clear(current, {menu})) return false;
      const choice = inside(menu, menuTid + ';' + input.child);
      return text(choice) === input.child && choice;
    });
    click(item);
    return atPath([...input.path, input.child]);
  }

  if (!['address_edit', 'address_apply', 'address_reject', 'address_empty'].includes(input.command)) return null;
  need(!before.panel && before.bar, 'MAIN_MENU_ADDRESS_BLOCKED');
  const field = current => {
    const editor = current.addressButton('cnrEditMode');
    const cmp = native(inside(editor, current.prefix + ';cnrEditMode;inputItem'));
    const el = cmp?.inputEl?.dom;
    return cmp?.getXType?.() === 'combobox' && visible(el) && editor.contains(el) && !el.readOnly && !el.disabled
      ? el : null;
  };
  const editorOpen = current => Boolean(current.addressButton('cnrEditMode'));
  if (!editorOpen(before)) click(before.addressButton('cnrNaviMode;b-3'));
  const el = await wait(current => unchanged(current) && field(current));
  const original = el.value;
  const key = value => {
    guard();
    const live = ctx.state();
    need(live && sameView(live) && clear(live) && field(live) === el && ui.hitPoint(el),
      'MAIN_MENU_ADDRESS_BLOCKED');
    el.focus();
    need(document.activeElement === el, 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
    markGesture();
    const keyCode = value === 'Enter' ? 13 : 27;
    el.dispatchEvent(new KeyboardEvent('keydown', {key: value, code: value, keyCode,
      which: keyCode, bubbles: true, cancelable: true}));
  };
  if (input.command === 'address_edit') {
    key('Escape');
    return current => unchanged(current) && !editorOpen(current)
      && (!before.crumbs.length || isPath(current, labels(before)))
      && {...snapshot(current), editor_path: original, editor_open: false, address_result: 'cancelled'};
  }

  const address = input.command === 'address_empty' ? '' : input.address;
  need(ui.hitPoint(el), 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
  guard();
  el.focus();
  need(document.activeElement === el, 'MAIN_MENU_ADDRESS_FOCUS_UNVERIFIED');
  markGesture();
  el.value = address;
  el.dispatchEvent(new Event('input', {bubbles: true}));
  key('Enter');

  if (input.command === 'address_apply') return current => !editorOpen(current) && atPath(input.path)(current)
    && {...snapshot(current), editor_open: false, address_result: 'applied'};
  if (input.command === 'address_empty') return current => unchanged(current) && !editorOpen(current)
    && isPath(current, ['']) && ctx.disabled(current.addressButton('up'))
    && {...snapshot(current), editor_open: false, address_result: 'empty'};

  const earliest = Date.now() + 3000;
  need(earliest < task.deadline - 300, 'MAIN_MENU_UNCONFIRMED');
  return current => Date.now() >= earliest && unchanged(current) && field(current)?.value === address
    && !all('.bg-notify-msg-color-error,.bg-notify-msg-color-warning').length
    && {...snapshot(current), editor_open: true, address_result: 'rejected'};
}
