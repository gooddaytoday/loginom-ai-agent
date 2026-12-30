export function paletteSettings(rt, task, surface, {phase, settingActions}) {
  const state = surface(rt, task, {allowMenus: phase !== 'trigger'});
  if (!state) return null;
  const panel = state.control('pnlVendorsAccordeon');
  const section = state.control('pnlVendorsContainer');
  const button = state.control('btnSettingComponents');
  if (!section || !button || !panel?.contains(section) || !section.contains(button) ||
    rt.native(section)?.collapsed !== false) return null;
  const owner = rt.native(button);
  if (!owner) return null;
  if (phase === 'trigger') return rt.hitPoint(button);
  const menu = owner.getMenu?.() ?? owner.menu;
  const element = menu?.el?.dom;
  const {menus} = state.overlays;
  if (!element || rt.native(element) !== menu ||
    element.getAttribute('data-tid') !== button.getAttribute('data-tid') + ';mn') return null;
  if (menus.length && rt.one(menus, 'palette settings menu') !== element)
    throw Error('Another Studio menu is visible');
  if (phase === 'menu' && menus.length === 0) return null;
  const prefix = state.form.getAttribute('data-tid');
  const item = name => rt.one([...element.querySelectorAll('[data-tid]')].filter(el => {
    const tid = el.getAttribute('data-tid');
    return [prefix + ';' + name, element.getAttribute('data-tid') + ';' + name].includes(tid);
  }), 'palette setting');
  const checked = rt.native(item('mniFrequentlyUsedVisibility'))?.checked;
  const frequent_visible = typeof checked === 'boolean' ? checked : null;
  const settings = [...new Set(Object.values(settingActions).filter(Boolean))].filter(name => item(name));
  if (phase === 'menu') {
    const name = settingActions[task.parameters.action];
    return {frequent_visible, settings, command: name ? rt.hitPoint(item(name)) : null};
  }
  const action = task.parameters.action;
  if ((action === 'show_frequent' && frequent_visible !== true) ||
    (action === 'hide_frequent' && frequent_visible !== false)) return null;
  if (menus.length) {
    rt.need(typeof menu.hide === 'function', 'The palette settings menu cannot be dismissed');
    menu.hide();
  }
  return {frequent_visible, settings};
}

export function paletteModeMenu(rt, task, surface, seen) {
  const state = surface(rt, task, {allowMenus: seen !== null});
  if (!state) return null;
  const section = state.control('pnlVendorsContainer');
  const field = state.control('txtVendorFilterField');
  if (!section?.contains(field) || rt.native(section)?.collapsed !== false || !rt.native(field)) return null;
  const captions = ['Фильтровать', 'Искать'];
  const buttons = rt.all('.x-btn-inner').filter(el => captions.includes(rt.text(el))).map(label => {
    let element = label;
    while (element && !rt.native(element)) element = element.parentElement;
    return {element, label: rt.text(label)};
  }).filter(({element}) => element);
  if (seen === null) return buttons.map(({element}) => element.id);

  const menu = rt.one(state.overlays.menus, 'standard palette mode menu');
  const caption = captions[task.parameters.mode === 'filter' ? 0 : 1];
  if (menu) {
    const cmp = rt.native(menu);
    const owner = cmp?.ownerCmp?.el?.dom;
    rt.need(cmp && (!owner || field.contains(owner)), 'Another Studio menu is visible');
    const choices = captions.map(label => rt.one(rt.all('[id]', menu).filter(el => rt.native(el) &&
      rt.text(el) === label), 'palette mode option'));
    rt.need(choices.every(Boolean), 'The palette mode options are unavailable');
    return rt.hitPoint(choices[captions.indexOf(caption)]);
  }
  const visible = buttons.filter(({element}) => !seen.includes(element.id));
  const options = captions.map(label => rt.one(visible.filter(button => button.label === label), 'palette mode button'));
  if (options.some(button => !button)) return null;
  const [filterOwners, searchOwners] = options.map(({element}) => {
    const chain = new Set();
    for (let cmp = rt.native(element)?.ownerCt; cmp && chain.size < 16 && !chain.has(cmp); cmp = cmp.ownerCt)
      chain.add(cmp);
    return chain;
  });
  const container = [...filterOwners].find(cmp => searchOwners.has(cmp));
  const ownerElement = container?.el?.dom;
  if (!ownerElement) return null;
  const owner = container.ownerCmp?.el?.dom;
  const anchor = field.getBoundingClientRect();
  const box = ownerElement.getBoundingClientRect();
  const attached = Math.abs(box.x - anchor.x) < anchor.width &&
    Math.abs(box.y - anchor.y) <= anchor.height * 2;
  return (owner ? field.contains(owner) : attached) ? rt.hitPoint(options[captions.indexOf(caption)].element) : null;
}

export function paletteSplitter(rt, task, surface) {
  const state = surface(rt, task);
  const panel = state?.control('pnlVendorsAccordeon');
  if (!panel) return null;
  const frame = panel.getBoundingClientRect();
  const splitter = rt.one(rt.all('.x-splitter-vertical', state.form).filter(element => {
    const box = element.getBoundingClientRect();
    const cmp = rt.native(element);
    return cmp && !cmp.disabled && Math.abs(box.x - (frame.x + frame.width)) <= 8 &&
      Math.min(box.y + box.height, frame.y + frame.height) - Math.max(box.y, frame.y) >= frame.height / 2;
  }), 'palette splitter');
  const point = rt.hitPoint(splitter);
  if (!point) return null;
  const form = state.form.getBoundingClientRect();
  const end = Math.max(form.x + 4, Math.min(point.x + task.parameters.width_delta, form.x + form.width - 4,
    (globalThis.innerWidth ?? Infinity) - 4));
  return Math.abs(end - point.x) >= 4 ? {...point, end} : null;
}
