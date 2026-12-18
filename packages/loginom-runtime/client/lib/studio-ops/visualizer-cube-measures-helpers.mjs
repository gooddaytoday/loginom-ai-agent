// Plan against a complete native inventory, including available but unchecked displays.
export function planCubeMeasureConfiguration(current, request) {
  const { facts: edits = [], fact_order = [], replace, uncheck_all } = request;
  const byFact = new Map();
  for (const edit of edits) {
    const matches = current.filter(fact => !fact.is_custom && fact.source_name === edit.field);
    if (matches.length !== 1) return { refusal: 'CUBE_FIELD_UNAVAILABLE' };
    const target = matches[0];
    for (const setting of edit.aggregations ?? []) {
      const agg = target.aggregations.find(item => item.agg === setting.agg);
      if (!agg || [...setting.displays, ...(setting.display_order ?? [])].some(
        display => !agg.displays.some(item => item.display === display),
      )) return { refusal: 'CUBE_AGGREGATION_UNSUPPORTED' };
    }
    byFact.set(target, edit);
  }
  if (fact_order.some(name => current.filter(fact => fact.name === name).length !== 1))
    return { refusal: 'CUBE_FIELD_UNAVAILABLE' };

  const ordered = (items, first, key) => [
    ...first.map(id => items.find(item => item[key] === id)),
    ...items.filter(item => !first.includes(item[key])),
  ];
  const facts = current.map(fact => {
    const edit = byFact.get(fact);
    const clear = uncheck_all || replace && !edit || edit?.uncheck_all;
    if (!edit && !clear) return fact;
    const settings = edit?.aggregations ?? [];
    const aggregations = fact.aggregations.map(aggregation => {
      const setting = settings.find(item => item.agg === aggregation.agg);
      const displays = aggregation.displays.map(display => ({
        ...display,
        enabled: setting ? setting.displays.includes(display.display) : edit?.check_all || (!clear && display.enabled),
      }));
      return { ...aggregation, displays: ordered(displays, setting?.display_order ?? [], 'display') };
    });
    return { ...fact, aggregations: ordered(aggregations, settings.map(({ agg }) => agg), 'agg') };
  });
  return { facts: ordered(facts, fact_order, 'name') };
}

export function sameCubeMeasures(left, right) {
  return JSON.stringify(left.map(({ formula, agg_icon, tree_key, ...fact }) => fact))
    === JSON.stringify(right.map(({ formula, agg_icon, tree_key, ...fact }) => fact));
}

export async function readCalculatedFacts(facts, controls) {
  for (const fact of facts.filter(fact => fact.is_custom)) {
    await controls.click('edit_calc', { tree_key: fact.tree_key });
    const details = await controls.wait('calc_read');
    controls.need(details.name === fact.name && details.label === fact.label && details.data_type === fact.data_type);
    fact.agg_icon = details.agg_icon;
    fact.formula = details.formula;
    await controls.click('calc_cancel');
    await controls.wait('tune_ready');
  }
  return facts;
}

export async function changeCubeMeasures(q, before, io, plan, same, readCalculated) {
  const { wait, click, write, need, dirty, reset } = io;
  const refuse = (refusal, message) => ({ refusal, message });
  let facts = before;
  let calculated;
  if (q.action === 'configure') {
    const edits = q.facts ?? [];
    const missing = edits.filter(edit => !before.some(fact => !fact.is_custom && fact.source_name === edit.field));
    const inventory = missing.length ? await wait('fields') : [];
    const unsupportedByType = {
      1: ['sum', 'avg', 'stddev', 'sum_sq'],
      2: ['sum', 'sum_sq'],
      5: ['sum', 'avg', 'stddev', 'sum_sq'],
      6: ['sum', 'avg', 'min', 'max', 'stddev', 'sum_sq'],
    };
    for (const { field, aggregations = [] } of missing) {
      const match = inventory.find(item => item.name === field);
      if (!match || match.free === false || field === 'CountCase') return refuse('CUBE_FIELD_UNAVAILABLE');
      if (aggregations.some(({ agg }) => unsupportedByType[match.type]?.includes(agg)))
        return refuse('CUBE_AGGREGATION_UNSUPPORTED');
    }
    const names = [...before.map(fact => fact.name), ...missing.map(edit => edit.field)];
    if (q.fact_order?.some(name => names.filter(candidate => candidate === name).length !== 1))
      return refuse('CUBE_FIELD_UNAVAILABLE');
    const preflight = plan(before, { facts: edits.filter(edit => !missing.includes(edit)) });
    if (preflight.refusal) return preflight;
    for (const { field } of missing) {
      await write('add_field', field);
      facts = await wait('inventory_facts', null, list =>
        list.some(fact => !fact.is_custom && fact.source_name === field));
    }
    const result = plan(facts, q);
    if (result.refusal) return result;
    return result;
  }

  if (q.action === 'delete_fact') {
    if (q.name === 'CountCase') return refuse('CUBE_BUILTIN_FACT_PROTECTED');
    const matches = before.filter(fact => fact.name === q.name
      && (q.is_custom === undefined || q.is_custom === fact.is_custom));
    if (matches.length !== 1) return refuse('CUBE_FIELD_UNAVAILABLE');
    const [target] = matches;
    const wasDirty = dirty();
    await click('delete', { tree_key: target.tree_key }, true);
    const result = await wait('delete_result', target.tree_key);
    if (result.target) {
      await io.mouse(result.target);
      await wait('tune_ready');
      if (!q.confirm_dependants) {
        need(same(await wait('inventory_facts'), before));
        reset(wasDirty);
        return refuse(result.code, result.message);
      }
    }
    facts = await wait('inventory_facts', null, list => !list.some(fact => fact.key === target.key));
    need(same(facts, before.filter(fact => fact !== target)));
    return { facts, deleted: target };
  }

  const target = q.action === 'edit_calculated' ? before.find(fact => fact.is_custom && fact.name === q.name) : null;
  if (q.action === 'edit_calculated' && !target) return refuse('CUBE_FIELD_UNAVAILABLE');
  const expectedName = q.new_name ?? q.name;
  const name = expectedName.toUpperCase();
  const oldName = target?.name.toUpperCase();
  if (oldName !== name && (name === 'COUNTCASE' || before.some(fact => fact !== target && fact.name.toUpperCase() === name)))
    return refuse('CUBE_CASE_NAME_CONFLICT');
  const warnings = [];
  if (oldName !== name) {
    const shadowsColumn = (await wait('fields')).some(field => field.free === true && field.name.toUpperCase() === name);
    const risks = [];
    if (target) risks.push([oldName, 'renamed_fact_dependants', `Renaming ${target.name} to ${expectedName}`]);
    if (shadowsColumn) risks.push([name, 'shadowed_fact_formulas', `Shadowing ${expectedName}`]);
    const others = before.filter(fact => fact !== target && fact.is_custom);
    if (risks.length) await readCalculated(others.filter(fact => typeof fact.formula !== 'string'), io);
    for (const [referenceName, warning, action] of risks) {
      const affected = others.filter(fact => {
        // Match comments and strings together so delimiters inside either are ignored.
        const expression = fact.formula.replace(/\/\/[^\n]*|\/\*.*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gs, ' ');
        const references = expression.match(/(?:\.\s*)?[\p{L}\p{M}\p{N}_$]+/gu) ?? [];
        return references.some(reference => reference.toUpperCase() === referenceName);
      }).map(fact => fact.name);
      if (affected.length) {
        const message = `${action} can leave these calculated facts empty: ${affected.join(', ')}`;
        if (q.confirm_dependants !== true) return refuse('CUBE_DEPENDANTS_CONFIRMATION_REQUIRED', message);
        warnings.push(`${warning}: ${message}`);
      }
    }
  }
  await click(target ? 'edit_calc' : 'add_calc', target && { tree_key: target.tree_key });
  const original = await wait('calc_read');
  const expected = {
    name: expectedName, label: q.label ?? original.label, data_type: q.data_type ?? original.data_type,
    agg_icon: q.agg_icon ?? original.agg_icon, formula: q.expression ?? original.formula,
  };
  if (target && JSON.stringify(expected) === JSON.stringify(original)) {
    await click('calc_cancel');
    await wait('tune_ready');
  } else {
    const editor = await io.inspect('calc_fill', expected);
    need(editor && JSON.stringify(editor) === JSON.stringify(expected));
    const wasDirty = dirty();
    await click('calc_apply', null, true);
    const result = await wait('calc_result');
    if (result.target) {
      await io.mouse(result.target);
      await click('calc_cancel');
      await wait('tune_ready');
      need(same(await wait('inventory_facts'), before));
      reset(wasDirty);
      return refuse(result.code, result.message);
    }
  }
  const rename = target && target.name !== expected.name ? { from: target.name, to: expected.name } : null;
  facts = await wait('inventory_facts', rename, list => list.some(fact => fact.name === expected.name && fact.is_custom));
  const row = facts.find(fact => fact.is_custom && fact.name === expected.name);
  need(row.label === expected.label && row.data_type === expected.data_type
    && same(facts.filter(fact => fact !== row), before.filter(fact => fact !== target)));
  const priorDisplays = target?.aggregations.flatMap(agg => agg.displays) ?? [];
  const requested = q.displays ?? priorDisplays.filter(display => display.enabled).map(display => display.display);
  let configured = row;
  if (q.displays || target) {
    const available = row.aggregations.flatMap(agg => agg.displays.map(d => d.display));
    if (requested.some(display => !available.includes(display))) return refuse('CUBE_AGGREGATION_UNSUPPORTED');
    configured = { ...row, aggregations: row.aggregations.map(agg => {
      const prior = (target?.aggregations.find(item => item.agg === agg.agg)
        ?? (target?.aggregations.length === 1 ? target.aggregations[0] : null))?.displays ?? [];
      return {
        ...agg, displays: [
          ...prior.flatMap(old => agg.displays.filter(d => d.display === old.display)),
          ...agg.displays.filter(d => !prior.some(old => old.display === d.display)),
        ].map(d => ({
          ...d, enabled: q.displays ? requested.includes(d.display)
            : prior.find(old => old.display === d.display)?.enabled ?? d.enabled,
        })),
      };
    }) };
  }
  calculated = { ...configured, ...expected };
  return { facts: facts.map(fact => fact === row ? configured : fact), calculated, rename, warnings };
}

export async function applyCubeMeasureTree(desired, current, { write, click, wait, need }) {
  const order = async (rows, key, path) => {
    for (const [i, row] of rows.entries()) {
      const reference = { ...path, [key]: row[key] };
      let { index } = await wait('position', reference);
      need(index >= i);
      while (index > i) {
        await click('reorder', reference, true);
        ({ index } = await wait('position', reference, value => value.index === index - 1));
      }
    }
  };
  await order(desired, 'tree_key', {});
  for (const fact of desired) {
    const existing = current.find(row => row.key === fact.key);
    const { tree_key } = existing;
    await order(fact.aggregations, 'agg', { tree_key });
    for (const group of fact.aggregations) {
      const { agg } = group;
      const previous = existing.aggregations.find(item => item.agg === agg);
      await order(group.displays, 'display', { tree_key, agg });
      for (const { display, enabled } of group.displays) {
        if (previous.displays.find(item => item.display === display).enabled !== enabled)
          await write('check', { tree_key, agg, display, enabled });
      }
    }
  }
}
