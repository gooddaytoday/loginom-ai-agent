export async function mainMenuFind(ctx, tree) {
  const {ui, input, pick, click, wait, clear, snapshot, unchanged, guard, markGesture, disabled} = ctx;
  const {item, owned, selected, record, recordPath, samePath} = tree;
  const {need, inside, native, text, one, all, visible} = ui;
  const id = 'MF;FindNodeForm';
  need(!pick(id), 'MAIN_MENU_DIALOG_ALREADY_OPEN');
  click(item('btnFindNode'));
  const modal = await wait(current => owned(current) && pick(id) && clear(current, {modal: pick(id)}) && pick(id));
  const field = name => inside(modal, id + ';' + name);
  const component = name => native(field(name));
  const active = current => owned(current) && selected() === record && pick(id) === modal && clear(current, {modal});
  const apply = () => field('btnApply');
  const cancel = () => {
    const current = ctx.state();
    need(current && active(current) && text(field('btnCancel')) === 'Отмена', 'MAIN_MENU_DIALOG_UNVERIFIED');
    click(field('btnCancel'));
  };
  if (input.command === 'tree_find_cancel') {
    need(apply() && disabled(apply()), 'MAIN_MENU_SEARCH_NOT_EMPTY');
    cancel();
    return current => unchanged(current) && !pick(id) && selected() === record
      && {...snapshot(current), search_result: 'cancelled'};
  }

  const types = {
    all: [0, 'Все'], scenario: [1, 'Узел сценария'], derived: [2, 'Производный компонент'], connection: [3, 'Подключение'],
  };
  const criteria = {label: [0, 'По метке'], name: [1, 'По имени'], guid: [2, 'По GUID']};
  const match = (name, [value, label]) => {
    const cmp = component(name);
    return String(cmp?.getValue?.()) === String(value) && cmp?.getRawValue?.() === label;
  };
  const choose = async (name, option) => {
    const current = ctx.state();
    need(current && active(current), 'MAIN_MENU_SEARCH_UNVERIFIED');
    if (match(name, option)) return;
    const cmp = component(name);
    need(cmp && typeof cmp.getPicker === 'function', 'MAIN_MENU_SEARCH_UNVERIFIED');
    click(inside(modal, id + ';' + name + ';trg_picker'), {nativeControl: false});
    const picker = await wait(next => {
      const shown = cmp.getPicker().el?.dom;
      return active(next) && visible(shown) && shown;
    });
    const row = one(all('.x-boundlist-item', picker).filter(el => text(el) === option[1]));
    click(row, {nativeControl: false});
    await wait(next => active(next) && match(name, option) && !visible(picker));
  };
  if (input.command === 'tree_find_reset') {
    const initial = input.node_type === 'all' ? types.scenario : types.all;
    await choose('cbxNodeType', initial);
    await choose('cbxSearchBy', criteria.name);
    await choose('cbxNodeType', types[input.node_type]);
    await wait(current => active(current) && match('cbxSearchBy', criteria.label));
    await choose('cbxSearchBy', criteria[input.criterion]);
    cancel();
    return current => unchanged(current) && !pick(id) && selected() === record && {
      ...snapshot(current), search_result: 'criterion_reset', criterion_after_reset: 'label',
      criterion_after_choice: input.criterion,
    };
  }
  await choose('cbxNodeType', types[input.node_type]);
  await choose('cbxSearchBy', criteria[input.criterion]);
  const checkbox = component('chkFindFromSelection');
  const checked = checkbox?.getValue?.();
  need(typeof checked === 'boolean', 'MAIN_MENU_SEARCH_UNVERIFIED');
  if (checked !== input.from_selection) {
    const checkboxInput = checkbox.inputEl?.dom;
    need(field('chkFindFromSelection')?.contains(checkboxInput), 'MAIN_MENU_SEARCH_UNVERIFIED');
    click(checkboxInput, {nativeControl: false});
    await wait(current => active(current) && component('chkFindFromSelection')?.getValue?.() === input.from_selection);
  }

  const name = {label: 'edtLabel', name: 'edtName', guid: 'edtGUID'}[input.criterion];
  const editor = component(name)?.inputEl?.dom;
  guard();
  need(active(ctx.state()) && field(name)?.contains(editor) && ui.hitPoint(editor)
    && !editor.readOnly && !editor.disabled, 'MAIN_MENU_SEARCH_UNVERIFIED');
  editor.focus();
  need(document.activeElement === editor, 'MAIN_MENU_SEARCH_UNVERIFIED');
  markGesture();
  editor.value = input.query;
  editor.dispatchEvent(new Event('input', {bubbles: true}));
  const button = await wait(current => active(current) && editor.value === input.query && !disabled(apply()) && apply());
  const noMatch = () => one(all('[data-tid]').filter(el => /^toast(?:-\d+)?$/.test(ctx.tid(el) ?? '')
    && text(el).includes('Ничего не найдено.') && native(el)?.$className === 'Ext.window.Toast'));
  need(!noMatch(), 'MAIN_MENU_SEARCH_UNVERIFIED');
  click(button);
  if (input.command === 'tree_find_miss') {
    await wait(current => owned(current) && pick(id) === modal && selected() === record && noMatch());
    // The form's own Cancel is safe once its native notice no longer intercepts it.
    await wait(active);
    cancel();
    return current => unchanged(current) && !pick(id) && selected() === record
      && {...snapshot(current), search_result: 'miss'};
  }
  return current => owned(current) && clear(current) && !pick(id)
    && samePath(recordPath(selected()), input.destination) && {
      ...snapshot(current), search_result: 'found', selection: input.destination,
    };
}
