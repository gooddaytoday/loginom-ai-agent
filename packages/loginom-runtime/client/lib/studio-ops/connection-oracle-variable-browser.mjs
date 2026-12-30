export function oracleVariableSurface(ui, root, panel, locator, spec, request, command, argument) {
  const name = request.variable_field ?? 'without_client';
  const suffix = name === 'password' ? 'pedPassword' : spec.controls[name]?.replace(/;ValueControl$/, '');
  if (!suffix?.startsWith('ped')) return null;
  const exact = tail => ui.one(ui.all('[data-tid]', panel).filter(el => el.getAttribute('data-tid').endsWith(';' + tail)));
  const cmp = tail => ui.native(exact(tail));
  const toggle = exact(suffix + ';SwitchButton');
  const button = ui.native(toggle);
  const combo = cmp(suffix + ';VariableControl');
  const picker = combo?.isExpanded && (combo.getPicker?.() ?? null);
  const pickerRoot = picker?.el?.dom;
  const pickerOpen = ui.visible(pickerRoot);
  const overlays = ui.classifyOverlays({ ownedWizard: root, expectedModal: root });
  if (overlays.foreignDialogs.length || overlays.blockingMasks.length
    || overlays.menus.some(menu => !pickerOpen || menu !== pickerRoot && !pickerRoot.contains(menu))) return null;
  const pressed = button?.getPressed?.() ?? button?.pressed;
  const protectedField = name === 'password' || name === 'login_prompt';
  const selected = combo?.getRawValue?.();
  const matches = text => typeof text === 'string' && (text === argument || text.startsWith(argument + ' ('));
  if (command === 'variableState') {
    if (!button || typeof pressed !== 'boolean') return null;
    const available = !protectedField && Boolean(locator(toggle, button));
    return { bound: pressed, available, picker_open: pickerOpen };
  }
  if (command === 'variableMatched') return pressed === true && matches(selected);
  if (command === 'variableDirect') {
    if (typeof pressed !== 'boolean') return null;
    const timeout = cmp('pedConnectionTimeout;ValueControl');
    const control = timeout?.inputEl?.dom;
    if (!ui.visible(control) || typeof timeout.getValue !== 'function') return null;
    const effective = Boolean(locator(control, timeout));
    const literal = cmp('pedWithoutClient;ValueControl')?.getValue?.();
    if (!pressed && (typeof literal !== 'boolean' || literal !== effective)) return null;
    return { bound: pressed, effective, ...(argument !== undefined && { matched: pressed && matches(selected) }) };
  }
  if (protectedField) return null;
  if (command === 'variableToggle' && !pickerOpen) return locator(toggle, button);
  if (!pressed || !combo) return null;
  if (command === 'variablePicker' && !pickerOpen) return locator(exact(suffix + ';VariableControl;trg_picker'), combo);
  if (!pickerOpen) return null;
  if (command === 'variableInput') return locator(combo.inputEl?.dom, combo);
  const records = ui.readCompleteStoreRows(picker.getStore?.() ?? combo.getStore?.());
  if (!records.complete) return null;
  if (command === 'variableChoices') return { count: records.items.length };
  if (command === 'variableOption') {
    const record = ui.one(records.items.filter(item => matches(String(item.get?.(combo.displayField) ?? ''))),
      'Oracle variable option');
    if (!record) return null;
    const label = String(record.get(combo.displayField)).trim();
    return locator(ui.one(ui.all('.x-boundlist-item', pickerRoot).filter(el => ui.text(el) === label), 'Oracle variable option'));
  }
  return null;
}
