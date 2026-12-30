export async function runClickHouseConsumer(page, task, runtime, poll, _evaluate, bind, receipt) {
  const { action, document_id, workflow_id, target_node_id, reference_node_id, old_reference_node_id, expected_address } = task.parameters;
  let handle, changed = false, clean = false, cleaning = false, output, failure;
  const read = (command, value) => handle.evaluate((dispatch, args) => dispatch(...args), [command, value]);
  const wait = (command, value) => poll(page, Math.min(Date.now() + 5000, task.deadline - (cleaning ? 0 : 8000)),
    () => read(command, value));
  const click = async (button, effect = false) => {
    const selector = await wait('control', button);
    const locator = page.locator(selector);
    const timeout = () => Math.max(1, Math.min(3000, task.deadline - Date.now()));
    await locator.click({ trial: true, timeout: timeout() });
    if (Date.now() >= task.deadline || await read('control', button) !== selector) throw Error();
    if (effect) changed = true;
    await locator.click({ timeout: timeout() });
  };
  const close = async () => {
    if (await read('ownMenu')) await page.keyboard.press('Escape');
    if (await read('canvas')) return;
    if (!await read('control', 'confirmClose')) await click('btnClose');
    const stage = await poll(page, Math.min(task.deadline, Date.now() + 3000), async () =>
      await read('canvas') ? 'canvas' : await read('control', 'confirmClose') && 'confirm');
    if (stage === 'confirm') await click('confirmClose');
    await wait('canvas');
  };
  const open = async () => {
    const { x, y } = await wait('setupPoint');
    await page.mouse.click(x, y, { button: 'right' });
    await click('setup');
    const { kind } = await wait('wizard');
    if (kind === 'export') await click('btnNext');
    return kind;
  };
  const moveLink = async before => {
    const { from } = await wait('linkPoints', before);
    await page.mouse.move(from.x, from.y);
    // Hover may redraw the SVG port.
    const points = await wait('linkPoints', before);
    await page.mouse.move(points.from.x, points.from.y);
    await page.mouse.down();
    let pointer = points.to;
    try {
      await page.mouse.move(pointer.x, pointer.y, { steps: 16 });
      await poll(page, Math.min(task.deadline - 8000, Date.now() + 5000), async () => {
        const drop = await read('dropReady');
        if (!drop) return false;
        if (drop.x !== pointer.x || drop.y !== pointer.y) {
          pointer = drop;
          await page.mouse.move(drop.x, drop.y);
          return false;
        }
        return drop.ready;
      });
      changed = true;
    } catch (error) {
      // Cancel the native drag at its origin, without releasing over the consumer.
      try { await page.mouse.move(points.from.x, points.from.y); }
      catch { changed = true; }
      throw error;
    } finally {
      await page.mouse.up();
    }
  };
  const configureImport = async before => {
    const { sql, ignore_errors } = task.parameters;
    const initial = await wait('importOptions');
    if (initial.mode !== 'sql') await click('sqlMode');
    if (!await read('queryMatches')) {
      await click('sqlEditor');
      await wait('sqlFocus');
      await page.keyboard.press('Control+A');
      await wait('sqlFocus');
      await page.keyboard.insertText(sql);
      await wait('queryMatches');
    }
    if (ignore_errors !== undefined && ignore_errors !== initial.ignore_errors) await click('ignoreErrors');
    const settings = await wait('importOptions');
    if (settings.mode !== 'sql' || settings.preview_enabled ||
        (ignore_errors !== undefined && ignore_errors !== settings.ignore_errors)) throw Error();
    await click('btnNext');
    await wait('importColumns');
    await click('btnNext');
    await wait('importDescription');
    await click('btnDone', true);
    await wait('canvas');
    await wait('sameGraph', before);
    if (await open() !== 'import') throw Error();
    const verified = await wait('consumer', { orphaned: false });
    await wait('queryMatches');
    const options = await wait('importOptions');
    if (JSON.stringify(options) !== JSON.stringify(settings)) throw Error();
    await close();
    await wait('sameGraph', before);
    return { ...verified, import_options: { ...options, query_verified: true } };
  };
  const fillFilter = async (control, value) => {
    const selector = await wait('control', control);
    if (await read('control', control) !== selector) throw Error();
    await page.locator(selector).fill(value, { timeout: Math.max(1, Math.min(3000, task.deadline - Date.now())) });
  };
  const inspectImport = async consumer => {
    const settings = await wait('importOptions');
    consumer.import_options = settings;
    const filters = task.parameters.table_filters;
    if (!filters && settings.mode !== 'table') return;
    if (settings.mode !== 'table') await click('tableMode');
    let options = await wait('tableOptions');
    if (filters) {
      if (!options.no_connection || options.table_count !== 0 || options.object_count !== 0) throw Error();
      await fillFilter('tablesFilter', filters.tables);
      await fillFilter('fieldsFilter', filters.fields);
      await wait('filtersMatch');
      options = await wait('tableOptions');
      if (!options.no_connection || options.table_count !== 0 || options.object_count !== 0) throw Error();
    }
    consumer.table_options = { ...options, ...(filters && { filters_verified: true }) };
  };

  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime})`);
    const before = await wait('snapshot');
    if (!before.valid) throw Error('CLICKHOUSE_CONSUMER_LINK_MISMATCH');
    const kind = await open();
    const prior = await wait('consumer', { orphaned: before.orphaned });
    const consumer = { kind, target_node_id, reference_node_id, ...prior };
    if (action === 'configure_import') {
      if (kind !== 'import') throw Error('CLICKHOUSE_CONSUMER_LINK_MISMATCH');
      Object.assign(consumer, await configureImport(before));
    } else {
      if (action === 'inspect_consumer' && kind === 'export') {
        if (task.parameters.table_filters) throw Error('CLICKHOUSE_CONSUMER_LINK_MISMATCH');
        consumer.export_options = { ...await wait('exportOptions'), data_linked: before.dataLinked };
      }
      if (action === 'inspect_consumer' && kind === 'import') await inspectImport(consumer);
      await close();
      await wait('sameGraph', before);
      if (task.parameters.table_filters) {
        await open();
        await wait('consumer', { orphaned: before.orphaned });
        if (JSON.stringify(await wait('importOptions')) !== JSON.stringify(consumer.import_options)) throw Error();
        await close();
        await wait('sameGraph', before);
      }
    }
    if (action === 'replace_consumer_link') {
      await moveLink(before);
      const after = await wait('replaced', before);
      if (await open() !== kind) throw Error();
      const verified = await wait('consumer', { orphaned: false });
      await close();
      await wait('sameGraph', after);
      Object.assign(consumer, verified, { neighbors_preserved: true });
      if (old_reference_node_id !== undefined) consumer.old_reference_node_id = old_reference_node_id;
    }
    output = { action, document_id, workflow_id, scope: 'wizard', provider: 'clickhouse', consumer };
  } catch (error) {
    failure = error.message === 'CLICKHOUSE_CONSUMER_LINK_MISMATCH' ? error.message : 'CLICKHOUSE_CONSUMER_UNCONFIRMED';
  } finally {
    if (handle) {
      cleaning = true;
      try {
        await close();
        clean = true;
      } catch {
        failure = 'CLICKHOUSE_CONSUMER_UNCONFIRMED';
      }
      await handle.dispose().catch(() => {});
    }
  }
  return receipt(task, {
    actionKey: 'connection.clickhouse', status: !clean || (failure && changed) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    cleanupComplete: clean, effectPossible: !clean || changed, code: failure, output,
  });
}
