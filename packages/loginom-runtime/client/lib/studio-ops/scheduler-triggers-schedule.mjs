export function triggersSchedule(stage, ctx) {
  const {ui, input, element, field, enabled, value, click, set, picker, tab} = ctx;
  const ids = {
    start_time: 'edtStartTime', end_time: 'edtEndTime', repeat: 'chkRepeat',
    start_if_missed: 'chkStartIfMissedSchedule', period_count: 'edtPeriodCount', period_type: 'cbbPeriodType',
  };
  const timeFields = {start: 'edtTimeFilterStart', end: 'edtTimeFilterEnd'};
  const panel = 'pnlScheduleFilters';
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const buttons = {
    days_of_week: weekdays.map(day => 'btn' + day),
    days_of_month: Array.from({length: 31}, (_, i) => 'btnDay' + (i + 1)),
    months: months.map(month => 'btn' + month),
  };
  const tabs = {time: 'tabTime', days_of_week: 'tabWeek', days_of_month: 'tabDaysOfMonth', months: 'tabMonth'};
  const available = id => enabled(field(tabs[id]).tab ?? field(tabs[id]));
  const pressed = id => {
    const cmp = field(id);
    return (cmp.getPressed?.() ?? cmp.pressed) === true;
  };
  const collapsed = () => Boolean(field(panel).getCollapsed());
  const clock = id => {
    const date = field(id).getValue();
    if (date == null) return null;
    ui.need(Number.isFinite(date.getTime?.()), 'Invalid schedule clock');
    const parts = [date.getHours(), date.getMinutes(), date.getSeconds()].map(x => String(x).padStart(2, '0'));
    if (parts[2] === '00') parts.pop();
    return parts.join(':');
  };
  const setDate = (id, desired, timeOnly) => {
    const cmp = field(id);
    if (desired === null) {
      if (cmp.getValue() === null) return true;
      return click(element(id + ';trg_clear'));
    }
    const date = timeOnly ? new Date(1899, 11, 30, ...desired.split(':').map(Number)) : new Date(desired);
    ui.need(Number.isFinite(date.getTime()), 'Invalid schedule date');
    return set(cmp, date, {focus: true});
  };

  if (stage === 'default_filter_tab') {
    if (!ui.visible(element(panel))) return {};
    return {default_filter_tab: ctx.activeTab(tabs)};
  }
  const timeWindow = () => Object.fromEntries(Object.entries(timeFields).map(([name, id]) => [name, clock(id)]));
  if (stage === 'period_state') {
    const period_type = value(ids.period_type);
    const filters_visible = ui.visible(element(panel));
    const timeTab = filters_visible ? field(tabs.time) : null;
    return {period_type, filters_visible, time_disabled: (timeTab?.tab ?? timeTab)?.isDisabled?.(),
      time: period_type === 4 && filters_visible ? timeWindow() : null};
  }
  if (stage === 'read') {
    const schedule = Object.fromEntries(Object.entries(ids).map(([key, id]) => [key, value(id)]));
    schedule.browser_timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const visible = ui.visible(element(panel));
    schedule.filters = {
      visible, collapsed: collapsed(),
      tabs: Object.fromEntries(Object.entries(tabs).map(([key, tid]) => {
        const cmp = field(tid);
        return [key, {visible: ui.visible(cmp.tab?.el?.dom ?? cmp.el.dom), enabled: available(key)}];
      })),
      time: timeWindow(),
      days_of_week: buttons.days_of_week.filter(pressed).map(name => name.slice(3, 6).toLowerCase()),
      days_of_month: buttons.days_of_month.flatMap((id, i) => pressed(id) ? [i + 1] : []),
      last_day_of_month: pressed('btnLastDayOfMonth'),
      months: buttons.months.flatMap((id, i) => pressed(id) ? [i + 1] : []),
    };
    return schedule;
  }
  if (stage === 'date_hover') {
    const el = element(ids[input] ?? timeFields[input]);
    ui.need(ui.visible(el), 'Schedule date field is hidden');
    return ctx.point(el);
  }
  if (stage === 'set') {
    const {name, desired} = input;
    if (name === 'repeat') {
      const cmp = field(ids.repeat);
      if (cmp.getValue() === desired) return true;
      ui.need(enabled(cmp) && cmp.readOnly !== true, 'Scheduler field is disabled');
      const display = element(ids.repeat + ';DisplayEl');
      ui.need(ui.visible(display), 'Scheduler Repeat control is unavailable');
      return click(display);
    }
    return ['start_time', 'end_time'].includes(name) ? setDate(ids[name], desired, false)
      : set(field(ids[name]), desired);
  }
  if (stage === 'confirm') {
    const {name, desired} = input;
    if (name === 'repeat') {
      if (value(ids.repeat) !== desired) return null;
      if (value(ids.start_time) !== null && ui.visible(element(ids.end_time)) !== desired) return null;
      return true;
    }
    const expected = desired === null ? null : new Date(desired).toISOString();
    if (value(ids[name]) !== expected) return null;
    if (name === 'start_time') {
      return [ids.repeat, ids.start_if_missed].every(id => enabled(field(id)) === (expected !== null)) || null;
    }
    return true;
  }
  if (stage === 'period_open') return click(element(ids.period_type + ';trg_picker'));
  if (stage === 'period_pick') {
    const cmp = field(ids.period_type);
    const chosen = picker(cmp, 'JobEditor;cbbPeriodType;boundlist', 'Value', input);
    if (chosen) cmp.inputEl?.dom?.blur();
    return chosen;
  }
  if (stage === 'collapse') {
    if (!ui.visible(element(panel))) return {unavailable: true};
    if (collapsed() === input) return true;
    return click(element(panel + ';p.h;expand-bottom')) ?? null;
  }
  if (stage === 'collapsed') return collapsed() === input ? true : null;
  if (stage === 'filter_tab') {
    if (!ui.visible(element(panel)) || !available(input)) return {unavailable: true};
    return tab(tabs[input]);
  }
  if (stage === 'time_set') return setDate(timeFields[input.name], input.desired, true);
  if (stage === 'time_check') {
    for (const [name, id] of Object.entries(timeFields)) {
      const expected = input[name]?.length === 8 && input[name].endsWith(':00') ? input[name].slice(0, 5) : input[name];
      if (Object.hasOwn(input, name) && clock(id) !== expected) return null;
    }
    for (const id of Object.values(timeFields))
      if (field(id).getErrors?.().length) return {invalid: true};
    return true;
  }
  if (stage === 'toggle_set') {
    const {kind, selection, last_day_of_month} = input;
    const group = buttons[kind];
    const bulk = {days_of_week: 'DaysOfWeek', days_of_month: 'Days', months: 'Months'};
    if (typeof selection === 'string') {
      const desired = selection === 'select_all';
      if (group.some(id => pressed(id) !== desired)) {
        const verb = desired ? 'Select' : 'Deselect';
        if (!click(element('btn' + verb + 'All' + bulk[kind]))) return null;
      }
      ui.need(group.every(id => pressed(id) === desired), 'Bulk schedule filter did not take effect');
    } else if (selection) {
      for (const [index, id] of group.entries()) {
        const desired = selection.includes(kind === 'days_of_week' ? weekdays[index].slice(0, 3).toLowerCase() : index + 1);
        if (pressed(id) !== desired && !click(element(id))) return null;
        ui.need(pressed(id) === desired, 'Schedule filter selection did not take effect');
      }
    }
    if (last_day_of_month !== undefined && pressed('btnLastDayOfMonth') !== last_day_of_month) {
      if (!click(element('btnLastDayOfMonth'))) return null;
      ui.need(pressed('btnLastDayOfMonth') === last_day_of_month, 'Last day filter did not take effect');
    }
    return true;
  }
  throw Error('Unknown schedule step');
}
