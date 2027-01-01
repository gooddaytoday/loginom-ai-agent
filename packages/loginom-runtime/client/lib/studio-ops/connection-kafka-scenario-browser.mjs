export function kafkaPortProof(source, target, from, to, fromTid, toTid, edge) {
  return Boolean(from && to && from.parent === source && to.parent === target &&
    from.FCell?.parent === source.FCell && to.FCell?.parent === target.FCell &&
    from.FType === 1 && to.FType === 0 && from.FSubType === 6 && to.FSubType === 6 &&
    [undefined, 0].includes(from.FPortIndex) && [undefined, 0].includes(to.FPortIndex) &&
    fromTid?.endsWith(';Output_Connection-0') && toTid?.endsWith(';Input_Connection-0') &&
    (!edge || edge.FSourcePort === from && edge.FTargetPort === to &&
      edge.FCell?.source === from.FCell && edge.FCell?.target === to.FCell));
}

export function kafkaAddressProof(field, expected) {
  return field?.readOnly === true && field.disabled === true && field.getValue?.() === expected;
}

export async function runKafkaScenario(page, task, runtime, poll, _evaluate, bind, receipt, key, addressProof, portProof) {
  const request = task.parameters;
  let handle, changed = false, clean = false, result, failure, restoring = false, closing = false;
  const read = command => handle.evaluate((dispatch, phase) => dispatch(phase), command);
  const wait = (fn, options) => poll(page, Math.min(Date.now() + 4500, task.deadline - (restoring ? 0 : 6500)), fn, options);
  const until = command => wait(() => read(command));
  async function click(command) {
    const selector = await until(command);
    const locator = page.locator(selector);
    await locator.click({ trial: true, timeout: 2000 });
    if (selector !== await read(command)) throw Error('KAFKA_SCENARIO_UNCONFIRMED');
    await locator.click({ timeout: 2000 });
  }
  async function close() {
    if (!closing) {
      closing = true;
      await click('close');
    }
    const stage = await wait(async () => await read('root') ? 'root' : await read('closeYes') ? 'confirm' : null);
    if (stage === 'confirm') await click('closeYes');
    await until('root');
    closing = false;
  }
  async function wizard(verify) {
    const point = await until('target');
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await click('setup');
    const pageState = await wait(async () => await read('address') ?? (await read('next') ? 'next' : null));
    if (pageState === 'next') await click('next');
    let observed;
    if (verify) {
      const label = 'Kafka connection address';
      let addressRead = false;
      try {
        observed = await wait(async () => {
          const state = await read('address');
          if (!state) return null;
          addressRead = true;
          return state.matches ? state : null;
        }, { label });
      } catch (error) {
        if (addressRead && error.message === `Timed out waiting for ${label}`) throw Error('KAFKA_ADDRESS_MISMATCH');
        throw error;
      }
    } else {
      observed = await until('address');
    }
    await close();
    if (!verify && !observed.empty) throw Error('KAFKA_INPUT_OCCUPIED');
    return observed;
  }
  async function link() {
    const before = await until('points');
    await page.mouse.move(before.source.x, before.source.y);
    let release = false;
    try {
      await page.mouse.down();
      await page.mouse.move(before.target.x, before.target.y, { steps: 16 });
      let cursor = before.target;
      await wait(async () => {
        const next = await read('dropReady');
        if (!next) return null;
        if (next.x !== cursor.x || next.y !== cursor.y) {
          await page.mouse.move(next.x, next.y);
          cursor = next;
          return null;
        }
        return next.ready;
      });
      release = changed = true;
    } finally {
      try {
        if (!release && !await read('cancelDrag')) changed = true;
      } catch (error) {
        changed = true;
        throw error;
      } finally {
        await page.mouse.up();
      }
    }
  }
  try {
    handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${addressProof},${portProof})`);
    await until('root');
    const baseline = await until('baseline');
    if (request.action === 'link' && !baseline.link_id) {
      await wizard(false);
      await link();
    }
    const { link_id } = await until('linkProof');
    const state = await wizard(true);
    if ((await until('linkProof')).link_id !== link_id) throw Error('KAFKA_SCENARIO_UNCONFIRMED');
    const { brokers, ...identity } = request;
    result = { ...identity, link_id, address_verified: true, activation_available: state.activationAvailable,
      output_port: 'Output_Connection-0', input_port: 'Input_Connection-0' };
  } catch (error) {
    const known = ['KAFKA_SOURCE_UNAVAILABLE', 'KAFKA_INPUT_OCCUPIED', 'KAFKA_ADDRESS_MISMATCH',
      'KAFKA_PORT_UNAVAILABLE', 'KAFKA_PORT_REJECTED'];
    failure = known.includes(error.message) ? error.message : 'KAFKA_SCENARIO_UNCONFIRMED';
  } finally {
    restoring = true;
    try {
      if (handle) {
        if (closing || await read('close')) await close();
        await until('restore');
        clean = true;
      }
    } catch {
      failure ??= 'KAFKA_SCENARIO_UNCONFIRMED';
    }
    try { await handle?.dispose(); } catch {}
  }
  return receipt(task, {
    actionKey: key, status: !clean || (changed && failure) ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    cleanupComplete: clean, effectPossible: changed || !clean, code: failure, output: !failure && clean ? result : {},
  });
}

export function bindKafkaScenario(task, runtime, addressProof, portProof) {
  const ui = runtime(task);
  const request = task.parameters;
  const sessionOptions = { allowNested: true };
  const initial = ui.requireSession(sessionOptions);
  const { active, model, prep, prepare, prefix, app } = initial;
  const diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const canvas = graph?.container;
  const rootTid = prefix + ';WizrdMCF';
  const wizardName = request.consumer === 'import' ? 'KafkaImportWizard' : 'KafkaExportWizard';
  const tid = el => el?.getAttribute('data-tid');
  const menuTag = ';mniSetupNode';
  const need = ui.need;
  let source, target, from, to, targetModel, original, baselineLink, wizard, draggedTo;
  need(model instanceof app.ModelForm && ui.visible(canvas) && tid(canvas) === prefix + ';ModelForm;cmpDiagram' &&
    model.ReadOnly !== true, 'KAFKA_SCENARIO_UNCONFIRMED');
  const selection = graph.getSelectionCells?.();
  const drawing = item => item && graph.view.getState(item.FCell)?.shape?.node;
  const exact = (name, root = document) => ui.inside(root, name);
  const nativeEquals = (a, b) => a != null && b != null && (a === b || globalThis.bg.ObjectEqualsCached?.(a, b) === true);
  const selector = el => {
    if (!ui.visible(el) || el.disabled || ui.native(el)?.disabled ||
        el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    return el.id ? '#' + CSS.escape(el.id) + ':visible'
      : tid(el) && exact(tid(el)) === el ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null;
  };
  const point = item => {
    const el = drawing(item);
    if (!el || !canvas.contains(el)) return null;
    const initial = ui.hitPoint(el);
    if (initial) return initial;
    graph.scrollCellToVisible?.(item.FCell);
    return ui.hitPoint(drawing(item));
  };
  const port = (node, suffix) => ui.one(node?.FPorts?.flatMap(group => group.FCollection)
    .filter(port => tid(drawing(port))?.endsWith(';' + suffix)) ?? []);
  const state = () => {
    const nodes = diagram.FNodes?.FCollection, links = diagram.FLinks?.FCollection;
    need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400 &&
      new Set(nodes.map(item => item.FGuid)).size === nodes.length &&
      new Set(links.map(item => item.FGuid)).size === links.length, 'KAFKA_SCENARIO_UNCONFIRMED');
    return { nodes, links, snapshot: [
      nodes.map(item => [item.FGuid, item.FCell?.geometry?.x, item.FCell?.geometry?.y]).sort(),
      links.map(item => [item.FGuid, item.FSourcePort?.parent?.FGuid, item.FSourcePort?.FGuid,
        item.FTargetPort?.parent?.FGuid, item.FTargetPort?.FGuid]).sort(),
    ] };
  };
  const idle = () => !graph.isMouseDown && !graph.connectionHandler?.first;
  const valid = () => port(source, 'Output_Connection-0') === from &&
    port(target, 'Input_Connection-0') === to &&
    portProof(source, target, from, to, tid(drawing(from)), tid(drawing(to)));
  const incoming = links => links.filter(link => link.FTargetPort === to);
  const connectionId = value => String(value ?? '').replace(/^\{|\}$/g, '').toLowerCase();
  async function readSource() {
    const component = await (await source.GetData?.())?.Component;
    const type = globalThis.bg.IBGReferenceNodeComponent;
    const ref = component && type && await globalThis.safeCast?.(component, type);
    const binding = ref && await (await ref.Engine)?.ReferencedNode;
    return connectionId(typeof binding === 'string' ? binding : await binding?.Guid ?? await binding?.FConnectionNode?.Guid);
  }

  return async command => {
    const session = ui.requireSession(sessionOptions);
    need(session.prepare === prepare && session.pkg === initial.pkg && session.owner === initial.owner &&
      session.card === initial.card && session.model?.ReadOnly !== true && model.FDiagram === diagram &&
      diagram.FmxGraph === graph, 'KAFKA_SCENARIO_UNCONFIRMED');
    const root = session.active === active && session.model === model && ui.visible(canvas);
    const nested = session.active?.ParentNode?.ParentNode === active &&
      session.model?.constructor?.name === 'WizardModelComponentForm' && nativeEquals(session.model.FModelNode, targetModel);
    const wizardRoot = nested && (exact(rootTid) ?? exact('WizrdMCF'));
    if (wizardRoot && session.model.FView?.el?.dom === wizardRoot) {
      need(!wizard || wizard === wizardRoot, 'KAFKA_SCENARIO_UNCONFIRMED');
      wizard = wizardRoot;
    }
    if (root) wizard = null;
    const overlay = ui.classifyOverlays({ ownedWizard: wizard });
    const quiet = !overlay.hasBlockingOverlay;
    if (command === 'root') return root && quiet && idle();
    if (wizard && wizard === wizardRoot) {
      const prefix = tid(wizard);
      if (command === 'closeYes') return selector(ui.findCloseConfirmDialog({ prep, ownedWizard: wizard })?.yesButton);
      if (!quiet) return null;
      if (command === 'close') return selector(exact(prefix + ';btnClose', wizard));
      const inner = exact(prefix + ';' + wizardName, wizard);
      if (command === 'next' && request.consumer === 'export' && !inner &&
          exact(prefix + ';TuneDataSourceInputPortWizard', wizard)) {
        return selector(exact(prefix + ';btnNext', wizard));
      }
      if (command !== 'address' || !inner) return null;
      const fieldTid = prefix + ';' + wizardName + ';edtConnection';
      const value = ui.native(exact(fieldTid + ';ValueControl', inner)) ?? ui.native(exact(fieldTid, inner));
      if (!value?.getValue) return null;
      return {
        matches: addressProof(value, request.brokers),
        empty: value.getValue() === 'Нет подключения' || value.getValue() === '',
        activationAvailable: Boolean(selector(exact(prefix + ';' + wizardName + ';btnConnect', inner))),
      };
    }
    if (!root) return null;
    const graphMenu = model.FNodeContextMenu?.el?.dom;
    if (command === 'setup' && overlay.menus.length === 1 && overlay.menus[0] === graphMenu &&
        !overlay.blockingMasks.length && !overlay.foreignDialogs.length && model.GetOneSelectedNode?.(false) === target) {
      return selector(ui.one(ui.all('[data-tid]', graphMenu).filter(el => tid(el)?.endsWith(menuTag))));
    }
    const handler = graph.connectionHandler;
    if (command === 'cancelDrag') {
      if (from && handler?.previous?.cell === from.FCell) handler.reset();
      return !handler?.first;
    }
    if (!quiet) return null;
    if (command === 'restore' && idle()) {
      if (selection) graph.setSelectionCells?.(selection);
      return true;
    }
    const { nodes, links, snapshot } = state();
    if (command === 'baseline') {
      source = nodes.find(node => node.FGuid === request.source_node_id);
      target = nodes.find(node => node.FGuid === request.target_node_id);
      need(source?.FIconCls === 'bg-vendor-icon-kafkaconnection' && source.constructor?.name === 'ConnectionReference' &&
        target && !source.FLocked && !target.FLocked &&
        await readSource() === connectionId(request.connection_id), 'KAFKA_SOURCE_UNAVAILABLE');
      targetModel = await target.GetData?.();
      const sessionNow = ui.requireSession(sessionOptions);
      if (!targetModel || sessionNow.active !== active || sessionNow.model !== model || ui.classifyOverlays().hasBlockingOverlay) return null;
      from = port(source, 'Output_Connection-0');
      to = port(target, 'Input_Connection-0');
      need(valid(), 'KAFKA_PORT_UNAVAILABLE');
      if (request.consumer === 'export') {
        const data = port(target, 'Input_Data-1');
        need(data && incomingFor(data, links), 'KAFKA_PORT_UNAVAILABLE');
      }
      const current = incoming(links);
      need(!current.length || current.length === 1 && current[0].FSourcePort === from, 'KAFKA_INPUT_OCCUPIED');
      baselineLink = current[0]?.FGuid;
      original = snapshot;
      return { link_id: baselineLink ?? null };
    }
    if (command === 'target') return nodes.includes(target) && point(target);
    const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
    if (command === 'linkProof') {
      const current = incoming(links);
      if (!idle() || !valid() || current.length !== 1 || !portProof(source, target, from, to, tid(drawing(from)), tid(drawing(to)), current[0])) return null;
      const id = current[0].FGuid;
      const proven = baselineLink ? id === baselineLink && same(snapshot, original)
        : same(snapshot[0], original[0]) && same(snapshot[1].filter(row => row[0] !== id), original[1]);
      if (!proven) return null;
      need(await readSource() === connectionId(request.connection_id), 'KAFKA_SOURCE_UNAVAILABLE');
      return { link_id: id };
    }
    if (!valid() || !same(snapshot, original)) return null;
    if (command === 'points' && idle() && !incoming(links).length && links.length < 400) {
      const target = point(to), source = point(from);
      return target && source && { target, source };
    }
    if (command === 'dropReady' && handler?.previous?.cell === from.FCell && handler.first && graph.isMouseDown) {
      const allowed = diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
      need(allowed !== false, 'KAFKA_PORT_REJECTED');
      const el = drawing(to);
      const next = canvas.contains(el) && ui.hitPoint(el);
      if (!next) return null;
      const atSamePoint = draggedTo?.x === next.x && draggedTo?.y === next.y;
      draggedTo = next;
      return { ...next, ready: atSamePoint && allowed === true &&
        handler.error == null && handler.marker?.validState?.cell === to.FCell };
    }
    return null;
  };

  function incomingFor(port, links) {
    const matches = links.filter(link => link.FTargetPort === port);
    return matches.length === 1 && matches[0].FCell?.target === port.FCell &&
      matches[0].FCell?.source === matches[0].FSourcePort?.FCell;
  }
}
