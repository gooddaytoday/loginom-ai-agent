export async function changeSchedulerJobs({task, page, read, wait, succeed, result, readProperties, output}) {
  const {command} = task.parameters;
  const originals = output.items;
  const before = await read('inventory');
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  if (command === 'disable' || command === 'enable') {
    const desired = command === 'enable';
    if (originals.every(item => item.enabled === desired)) return succeed(output);
    if (!originals.every(item => item.enabled !== desired)) return result({status: 'NOT_APPLIED',
      code: 'SCHEDULER_MIXED_SELECTION', message: 'Select tasks with the same initial Enabled flag.'});
  }
  if (command === 'clone' && originals[0].enabled) return result({status: 'NOT_APPLIED',
    code: 'SCHEDULER_CLONE_REFUSED', message: 'Cloning requires a disabled source and verified inactive triggers.'});

  const address = ({user_name, guid}) => ({user_name, guid});
  const scopes = item => ({...task.parameters, command: 'inspect', jobs: [address(item)]});
  const verifyAddress = async parameters => {
    const plan = await read('plan', undefined, parameters);
    if (plan.refused) throw Error(plan.refused);
    await read('select', undefined, parameters);
  };

  async function inspect(item) {
    const parameters = scopes(item);
    await verifyAddress(parameters);
    await read('open_edit', undefined, parameters);
    await wait('editor:wait', 'scheduler properties', parameters);
    try {
      const properties = await readProperties(read, parameters);
      if (properties.main.package_path !== item.package_path ||
          properties.main.node_key !== item.node_key || properties.main.enabled !== item.enabled)
        throw Error('The task editor differs from the addressed definition');
      return properties;
    } finally {
      await read('editor:cancel', undefined, parameters);
      await wait('closed', 'closed task editor');
    }
  }

  let source;
  if (command !== 'disable') {
    for (const original of originals) {
      source = await inspect(original);
      if (source.schedule.edtStartTime !== null || source.schedule.edtEndTime !== null ||
          source.dependencies.length || source.startup !== false || source.execution.chkSavePackage !== false) {
        return result({status: 'NOT_APPLIED', code: 'SCHEDULER_TRIGGER_REFUSED',
          message: 'The task has triggers or could save its package when run.'});
      }
    }
    await verifyAddress(task.parameters);
  }

  if (command === 'clone') {
    await read('clone', before);
    const copy = await wait('cloned', 'new task GUID', task.parameters, before);
    const persisted = await inspect(copy);
    const expected = {...source, main: {...source.main, caption: persisted.main.caption}};
    if (!same(expected, persisted)) throw Error('The cloned task differs from the verified source settings');
    const after = await read('list');
    return succeed({...after, affected: [copy], properties: persisted}, true);
  }

  const {point} = await read('context');
  await page.mouse.click(point.x, point.y, {button: 'right'});
  await wait('set_enabled', 'verified permission command', task.parameters, before);
  const after = await wait('enabled_changed', 'updated scheduler rows', task.parameters, before);
  return succeed(after, true);
}

export async function readSchedulerProperties(read, parameters, patch = false) {
  await read('editor:tab:main', undefined, parameters);
  if (patch) await read('editor:set', undefined, parameters);
  const snapshot = {main: (await read('editor:read:main', undefined, parameters)).value};
  await read('editor:tab:triggers', undefined, parameters);
  for (const name of ['schedule', 'dependencies', 'startup', 'variables', 'execution']) {
    await read('editor:tab:' + name, undefined, parameters);
    snapshot[name] = (await read('editor:read:' + name, undefined, parameters)).value;
  }
  await read('editor:tab:main', undefined, parameters);
  if (JSON.stringify(snapshot).length > 5000) throw Error('Scheduler properties exceed the response budget');
  return snapshot;
}
