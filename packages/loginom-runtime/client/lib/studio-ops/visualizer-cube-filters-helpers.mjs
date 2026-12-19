export const FACT_RELATIONS = [
  'top_n', 'bottom_n', 'share_percent', 'lt', 'lte', 'gt', 'gte', 'eq', 'neq',
  'is_null', 'not_null', 'between', 'not_between', 'is_true', 'is_false',
];
export const MASK_CONDITIONS = [
  'contains', 'not_contains', 'starts_with', 'not_starts_with', 'ends_with', 'not_ends_with', 'equals', 'not_equals',
];
export const MASK_ACTIONS = ['check', 'uncheck', 'add', 'remove'];
export const FILTER_INVALID = 'CUBE_FILTER_INVALID';

export function factFilterArguments(q) {
  const operands = ['value', 'min', 'max', 'top_n', 'share_percent'];
  const present = keys => keys.filter(key => Object.hasOwn(q, key));
  if (q.clear === true) {
    return present(['dimension', 'fact', 'agg', 'relation', ...operands]).length ? null : {};
  }
  const relation = FACT_RELATIONS.indexOf(q.relation);
  if (!q.dimension || !q.fact || !Number.isInteger(q.agg) || q.agg < 0 || relation < 0) return null;
  let fields = {};
  if (relation <= 1) {
    if (!Number.isInteger(q.top_n) || q.top_n < 0 || q.top_n > 2 ** 31 - 1) return null;
    fields = { top_n: q.top_n };
  } else if (relation === 2) {
    if (!Number.isFinite(q.share_percent) || q.share_percent < 0 || q.share_percent > 100) return null;
    fields = { share_percent: q.share_percent };
  } else if (relation <= 8) {
    if (!factOperand(q.value)) return null;
    fields = { value: q.value };
  } else if (relation === 11 || relation === 12) {
    if (!factOperand(q.min) || !factOperand(q.max) || typeof q.min !== typeof q.max) return null;
    if (typeof q.min === 'number' && q.min > q.max) return null;
    fields = { min: q.min, max: q.max };
  }
  if (present(operands).some(key => !Object.hasOwn(fields, key))) return null;
  return { relation, fields };
}

function factOperand(value) {
  return typeof value === 'string' && value.trim() !== '' || typeof value === 'boolean' || Number.isFinite(value);
}

// Keep search state to an index so repeated captions can be visited independently.
export function cubeMemberWindow(items, q, previousMatch) {
  const { offset, limit, search, search_step } = q;
  const needle = search?.toLocaleLowerCase();
  const matches = needle ? items.filter(item => item.label.toLocaleLowerCase().includes(needle)) : [];
  let hit = matches[0] ?? null;
  if (search_step === 'next' && previousMatch !== undefined) {
    hit = matches.find(item => item.index > previousMatch) ?? null;
  }
  if (search_step === 'prev') {
    hit = matches.findLast(item => previousMatch === undefined || item.index < previousMatch) ?? null;
  }
  return {
    items: items.slice(offset, offset + limit), offset, total: items.length,
    items_truncated: offset > 0 && items.length > 0 || offset + limit < items.length,
    search_matches: matches.length, match: hit,
  };
}

export function trimCubeFilterReceipt(output) {
  const values = output.values;
  if (values?.items.length) {
    values.items.length = Math.floor(values.items.length / 2);
    values.items_truncated = true;
    return true;
  }
  if (!values?.match) return false;
  values.match = null;
  values.items_truncated = true;
  return true;
}

export function cubeValueChecks(items, q) {
  const replacing = q.set_values ?? q.apply_values;
  const include = new Set(q.include_values);
  const exclude = new Set(q.exclude_values);
  const replacement = replacing === undefined ? null : new Set(replacing);
  const known = new Map();
  for (const { value } of items) known.set(value, (known.get(value) ?? 0) + 1);
  for (const values of [include, exclude, replacement]) {
    if (values && [...values].some(value => known.get(value) !== 1)) return { refusal: 'CUBE_FILTER_VALUE_NOT_FOUND' };
  }

  return {
    checks: items.map(({ value, checked }) => {
      if (exclude.has(value)) return false;
      if (include.has(value) || q.select_all) return true;
      if (q.clear_all) return false;
      if (q.invert) return !checked;
      return replacement ? replacement.has(value) : checked;
    }),
  };
}

// Numeric and logical dimensions may localize captions.
export function cubeMemberValue(label, type, types) {
  if (label === null) return null;
  if (type !== undefined && (type === types.dtInteger || type === types.dtFloat)) {
    const number = label.replace(/[\u0020\u00a0\u202f]/g, '').replace(',', '.');
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(number) && Number.isFinite(Number(number))) {
      return type === types.dtInteger && !Number.isSafeInteger(Number(number)) ? label : Number(number);
    }
  }
  if (type !== undefined && type === types.dtBoolean) {
    if (/^(true|да|истина)$/i.test(label)) return true;
    if (/^(false|нет|ложь)$/i.test(label)) return false;
  }
  return label;
}

// The native selectRange query uses absolute indexes and returns Count for the whole collection.
export async function readCubeMembers(list, valueOf, offset = 0, limit = Infinity) {
  const bg = globalThis.bg;
  const count = await list.get_Count();
  if (!Number.isSafeInteger(count) || count < 0) throw Error('CUBE_RESULT_UNCONFIRMED');
  const end = Math.min(count, offset + limit);
  const items = [];
  for (let start = offset; start < end; start += 2048) {
    const stop = Math.min(end, start + 2048);
    const read = await bg.selectAsync(list, source => [
      source.Count,
      bg.selectRange(source, start, stop, item => [
        item, item.Index, item.DisplayName, item.Usable, ...(item.Value === undefined ? [] : [item.Value]),
      ]),
    ]);
    read(data => {
      if (data.Count !== count) throw Error('CUBE_RESULT_UNCONFIRMED');
      for (let i = start; i < stop; i++) {
        const item = data.Items(i);
        if (!item || !Number.isSafeInteger(item.Index) || typeof item.Usable !== 'boolean'
          || item.DisplayName !== null && typeof item.DisplayName !== 'string') throw Error('CUBE_RESULT_UNCONFIRMED');
        items.push({
          native: item, index: item.Index, label: item.DisplayName ?? '',
          value: item.Value === null ? null : valueOf(item.DisplayName),
          checked: item.Usable,
        });
      }
    });
    if (items.length !== stop - offset) throw Error('CUBE_RESULT_UNCONFIRMED');
  }
  return { count, items };
}

export function cubeFactMatches(state, q, args) {
  const { fact_filter: current } = state;
  if (q.clear === true) return !current?.enabled;
  if (!current?.enabled || current.relation !== args.relation
    || ![current.dimension?.source_name, current.dimension?.name, current.dimension?.label].includes(q.dimension)
    || ![current.fact?.source_name, current.fact?.name, current.fact?.label].includes(q.fact)
    || current.cube_function?.display_function_type !== q.agg) return false;
  return Object.entries(args.fields).every(([key, value]) => {
    if (key === 'top_n') return current.top_bottom_n === value;
    if (key === 'share_percent') return typeof current.part_of_total === 'number'
      && (Math.abs(current.part_of_total - value / 100) < 1e-12
        || Math.abs(current.part_of_total - Math.fround(value / 100)) < 1e-7);
    const observed = current[key];
    return observed === value || state.warnings?.includes('fact_filter_' + key + '_normalized_to_iso')
      && typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)
      && typeof observed === 'string' && Date.parse(observed) === Date.parse(value);
  });
}

export async function writeCubeClipboard(ctrl, text) {
  const bg = globalThis.bg;
  const state = ctrl.FNewState;
  const list = ctrl.FValueList;
  const cookie = new globalThis.Ref();
  const operation = await list.AcquireClipboardOperation(
    2_000_000_000, 10_000, bg.LINE_BREAK, bg.TBGClipboardAdapterMode.camWrite, bg.TBGClipboardFormat.cfText,
    state.FilterType, state.Exclusive, state.CheckedIndex, cookie,
  );
  let abort = true;
  try {
    for (let offset = 0; offset < text.length; offset += 10_000) {
      const accepted = await operation.WriteNext(text.slice(offset, offset + 10_000));
      if (!accepted && offset + 10_000 < text.length) return false;
    }
    abort = false;
  } finally {
    await operation.EndOperation(cookie, abort);
  }
  const result = await list.get_ClipboardWriteResult();
  if (result.RejectedCount || result.UnrecognizedCount) return false;
  if (state.FilterType !== 0 && result.CheckedIndex >= 0) state.CheckedIndex = result.CheckedIndex;
  return true;
}

export function cubeFilterScalar(value) {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (typeof value.toISOString === 'function' && Number.isFinite(value.getTime?.())) return value.toISOString();
  const integer = String(value);
  if (/^[+-]?\d+$/.test(integer)) return Number.isSafeInteger(Number(integer)) ? Number(integer) : integer;
  throw Error('CUBE_RESULT_UNCONFIRMED');
}
