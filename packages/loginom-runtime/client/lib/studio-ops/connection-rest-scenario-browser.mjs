// Shared by argument validation and the serialized browser redactor.
export function restUrlCredentials(secretField) {
  const credentialName = /(?:^|[_-])(?:auth|key|sig|signature|credential|code)(?:$|[_-])/i;
  const sensitiveName = key => secretField(key) || credentialName.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  const sensitiveFragment = hash => {
    let fragment;
    try { fragment = decodeURIComponent(hash); } catch { return true; }
    return /token|password|passwd|secret|key|auth|sig|credential|cookie/i.test(fragment) ||
      [...fragment.matchAll(/[?&#;/]([^?&#;/=]+)=/g)].some(([, key]) => sensitiveName(key));
  };
  return { sensitiveName, sensitiveFragment };
}

export async function runRestScenario(page, task, runtime, poll, _evaluate, surface, wizardAction, wizardSurface, receipt, guid, createRedactor, urlCredentials, spec, secrets) {
  const p = task.parameters;
  const { action, document_id, workflow_id } = p;
  let browser, rootReady = false, effect = false, output, error, clean = false, recovering = false, paletteRestored = true;
  const cleanupReserve = 7000;
  const deadline = (waitForWizard = false) => {
    const cutoff = task.deadline - (recovering ? 0 : cleanupReserve);
    return waitForWizard && !recovering ? cutoff : Math.min(Date.now() + 4500, cutoff);
  };
  const read = (phase, value) => browser.evaluate((dispatch, args) => dispatch(...args), [phase, value]);
  const nodeIdleBlockers = new Set([
    'REST_TIMEOUT_WIZ_NODE_IDLE_WHERE',
    'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY',
    'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_DIALOG',
    'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_MENU',
    'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_MASK',
    'REST_TIMEOUT_WIZ_NODE_IDLE_DATA_LOCKED',
    'REST_TIMEOUT_WIZ_NODE_IDLE_NODE_LOCKED',
    'REST_TIMEOUT_WIZ_NODE_IDLE_MODEL_FORM_QUEUE',
    'REST_TIMEOUT_WIZ_NODE_IDLE_UPDATE_MANAGER_QUEUE',
    'REST_TIMEOUT_WIZ_NODE_IDLE_COMMAND_PENDING',
  ]);
  // Only convert a timeout for the phase selected by this operation.
  const phaseError = (failure, phase, code) => failure?.message === 'Timed out waiting for ' + phase
    ? Error(code ?? 'REST_TIMEOUT_' + phase.replace(/[A-Z]/g, letter => '_' + letter).toUpperCase()) : failure;
  const wait = (phase, value) => {
    let nodeIdleCode = 'REST_TIMEOUT_WIZ_NODE_IDLE';
    const step = async () => {
      const observed = await read(phase, value);
      if (phase !== 'wizNodeIdle' || observed === true) return observed;
      nodeIdleCode = nodeIdleBlockers.has(observed) ? observed : 'REST_TIMEOUT_WIZ_NODE_IDLE';
      return false;
    };
    return poll(page, deadline(['wizard', 'wizSubmitted', 'wizNodeIdle'].includes(phase)), step, { label: phase })
      .catch(failure => { throw phaseError(failure, phase, phase === 'wizNodeIdle' ? nodeIdleCode : undefined); });
  };
  const point = async (phase, value, options = {}) => {
    const pos = await wait(phase, value);
    return page.mouse.click(pos.x, pos.y, options);
  };
  const require = (condition, code) => { if (!condition) throw Error(code); };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  async function toModule() {
    if (await read('crumb')) await point('crumb');
    else {
      if (await read('navigator')) await point('navigator');
      await point('navigatorRow');
    }
    await wait('at', 'module');
  }

  async function toScenario() {
    if (await read('at', 'list')) await toModule();
    if (await read('at', 'module')) await point('tile', 'scenario', { clickCount: 2 });
    await wait('at', 'scenario');
    await wait('quiet');
  }

  async function list() {
    await toModule();
    await point('tile', 'connections', { clickCount: 2 });
    return wait('inventory');
  }

  async function resolveCard(id, label) {
    await list();
    const card = await wait('findCard', { id: guid(id), label });
    await toScenario();
    return card;
  }

  async function add(id, command) {
    const before = await wait('graph');
    require(before.nodes.length < 200, 'REST_SCENARIO_CAPACITY');
    async function stableRow() {
      let missing, previous;
      return poll(page, deadline(), async () => {
        const row = await read('paletteRow', id);
        missing = row?.missing === true;
        const current = missing ? null : row;
        const stable = current && previous && same(current, previous);
        previous = current;
        return stable && current;
      }, { label: 'paletteRow' }).catch(failure => {
        const error = phaseError(failure, 'paletteRow');
        if (missing && error.message === 'REST_TIMEOUT_PALETTE_ROW') throw Error('REST_CONNECTION_NOT_FOUND');
        throw error;
      });
    }
    let added = false;
    try {
      const opening = await wait('expandPalette');
      if (opening.header) {
        await page.mouse.click(opening.header.x, opening.header.y);
        await wait('paletteVisible');
      }
      const position = await stableRow();
      await page.mouse.click(position.x, position.y);
      const selected = await stableRow();
      await page.mouse.click(selected.x, selected.y, { button: 'right' });
      const menuClickBuffer = 260;
      await wait('paletteMenu', command);
      await page.waitForTimeout(menuClickBuffer);
      const menu = await wait('paletteMenu', command);
      effect = true;
      await page.mouse.click(menu.x, menu.y);
      const node = await wait('added', { before, id, command });
      await wait('placeAdded', node.node_id);
      added = true;
      return node;
    } finally {
      try {
        try {
          const cutoff = Math.min(Date.now() + 4500, task.deadline);
          const restore = () => read('restorePalette', !added);
          const state = await poll(page, cutoff, restore, { label: 'restorePalette' });
          if (state.header) {
            await page.mouse.click(state.header.x, state.header.y);
            await poll(page, cutoff, async () => await restore() === true, { label: 'restorePalette' });
          }
        } finally {
          await read('finishPaletteRestore');
        }
      } catch {
        paletteRestored = false;
        if (added) throw Error('REST_PALETTE_RESTORE_UNCONFIRMED');
      }
    }
  }

  async function nodeMenu(id, name, changes = false) {
    const selection = await wait('nodeMenu', { id, name });
    if (selection.disabled) return false;
    effect ||= changes;
    require(await read('invokeNode', { id, name }), 'REST_NODE_COMMAND_UNAVAILABLE');
    return true;
  }

  async function deleteItem(id, kind) {
    await wait('selectDelete', { id, kind });
    const absent = async () => {
      const now = await read('graph');
      return now && !now[kind === 'node' ? 'nodes' : 'links'].some(item => item[0] === id);
    };
    await confirmRemoval('removeSelected', 'graphDeleteYes', { id, kind }, absent);
    await poll(page, deadline(), absent);
  }

  async function confirmRemoval(button, confirmation, args, removed) {
    const position = await wait(button, args);
    effect = true;
    try {
      await page.mouse.click(position.x, position.y);
      await point(confirmation, args);
    } catch (failure) {
      if (await removed().catch(() => false)) throw Error('REST_DELETE_EFFECT_OBSERVED');
      throw failure;
    }
  }

  async function editLinks() {
    const before = await wait('graph');
    const observed = await wait('inspectGraph');
    const consumer = observed.consumers.find(item => item.node_id === p.target_node_id);
    require(consumer, 'REST_CONSUMER_NOT_FOUND');
    const adding = action === 'link_consumer', removing = action === 'unlink_consumer';
    if (adding) require(before.links.length < 400, 'REST_SCENARIO_CAPACITY');
    require(adding ? !consumer.link_id : consumer.link_id,
      adding ? 'REST_CONSUMER_INPUT_OCCUPIED' : 'REST_CONSUMER_INPUT_FREE');

    const sources = [...observed.references, ...observed.derived_nodes];
    const old = observed.references.find(node => node.node_id === consumer.source_node_id);
    if (!adding) require(sources.some(node => node.node_id === consumer.source_node_id), 'REST_SOURCE_UNAVAILABLE');
    if (p.remove_old_reference) {
      require(old?.consumers.length === 1, 'REST_OLD_REFERENCE_SHARED_OR_MISSING');
      const incident = graphLink => graphLink[1] === old.node_id || graphLink[4] === old.node_id;
      require(before.links.filter(incident).length === 1, 'REST_OLD_REFERENCE_SHARED_OR_MISSING');
    }
    if (p.source_node_id)
      require(sources.some(node => node.node_id === p.source_node_id && !node.orphaned), 'REST_SOURCE_UNAVAILABLE');
    require(removing || p.connection_id || p.source_node_id !== consumer.source_node_id, 'REST_SOURCE_UNCHANGED');
    const connection_id = p.connection_id ? await resolveCard(p.connection_id) : null;
    const source = connection_id ? (await add(connection_id, 'mniAddConnectionReferenceNode')).node_id : p.source_node_id;
    if (removing) await deleteItem(consumer.link_id, 'link');
    else {
      const endpoints = { source, target: p.target_node_id, old: consumer.link_id };
      const { from, to } = await wait('linkPoints', endpoints);
      const beforeDrag = await wait('graph');
      let ready = false;
      await page.mouse.move(from.x, from.y);
      try {
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 16 });
        let cursor = to;
        await poll(page, deadline(), async () => {
          const target = await read('linkDropState', endpoints);
          if (!target) return false;
          const moved = target.x !== cursor.x || target.y !== cursor.y;
          if (!moved && target.ready) return true;
          if (moved || target.validated) {
            await page.mouse.move(target.x, target.y);
            cursor = target;
          }
          return false;
        }, { label: 'REST link target' });
        effect = true;
        ready = true;
      } finally {
        try {
          if (!ready) await read('cancelDrag');
        } finally {
          try {
            await page.mouse.up();
          } finally {
            const settled = await read('dragSettled').catch(() => null);
            if (!settled || (!ready && !same(beforeDrag, settled))) {
              effect = true;
              throw Error('REST_LINK_DRAG_UNCONFIRMED');
            }
          }
        }
      }
    }

    const result = await poll(page, deadline(), async () => {
      const now = await read('inspectGraph');
      const current = now?.consumers.find(item => item.node_id === consumer.node_id);
      return current && current.source_node_id === (source ?? null) && current.link_id !== consumer.link_id && current;
    });
    if (p.remove_old_reference) {
      const now = await wait('inspectGraph');
      require(now.references.find(node => node.node_id === old.node_id)?.consumers.length === 0, 'REST_OLD_REFERENCE_SHARED_OR_MISSING');
      await deleteItem(old.node_id, 'node');
    }

    const after = await wait('graph');
    require(same(before.links.filter(link => link[0] !== consumer.link_id), after.links.filter(link => link[0] !== result.link_id)),
      'REST_UNEXPECTED_GRAPH_DELTA');
    const remaining = before.nodes.filter(([id]) => !p.remove_old_reference || id !== old.node_id);
    const existing = after.nodes.filter(([id]) => !p.connection_id || id !== source);
    require(same(remaining, existing), 'REST_UNEXPECTED_GRAPH_DELTA');
    return { target_node_id: consumer.node_id, source_node_id: result.source_node_id, link_id: result.link_id,
      ...(connection_id && { connection_id }) };
  }

  async function forceDelete() {
    const before = await wait('inspectGraph');
    const ids = (p.connection_ids ?? [p.connection_id]).map(guid);
    const bindings = new Map(await wait('connectionBindings'));
    const affectedByDeletion = node => !node.orphaned && ids.includes(bindings.get(node.node_id));
    const derivedIds = before.derived_nodes.filter(affectedByDeletion).map(node => node.node_id);
    const dependents = new Set([...before.references.filter(affectedByDeletion).map(node => node.node_id), ...derivedIds]);
    const graph = await wait('graph', derivedIds);
    const rows = await list();
    require(ids.every(id => rows.some(row => row.connection_id === id)), 'REST_CONNECTION_NOT_FOUND');
    await point('listRow', ids[0]);
    if (ids.length > 1) {
      await page.keyboard.down('Control');
      try {
        for (const id of ids.slice(1)) await point('listRow', id);
      } finally { await page.keyboard.up('Control'); }
    }
    await confirmRemoval('deleteCards', 'deleteCardsYes', ids, async () => {
      const current = await read('inventory');
      return current && ids.some(id => !current.some(row => row.connection_id === id));
    });
    await poll(page, deadline(), async () => {
      const after = await read('inventory');
      return after && after.length === rows.length - ids.length &&
        same(after, rows.filter(row => !ids.includes(row.connection_id)));
    });
    await toScenario();
    const after = await poll(page, deadline(), async () => {
      const inventory = await read('inspectGraph');
      return inventory && [...inventory.references, ...inventory.derived_nodes]
        .every(node => !dependents.has(node.node_id) || node.orphaned) && inventory;
    });
    const afterGraph = await wait('graph', derivedIds);
    require(same(graph.nodes, afterGraph.nodes), 'REST_UNEXPECTED_GRAPH_DELTA');
    const unchanged = nodes => nodes.filter(node => !dependents.has(node.node_id));
    const originalPorts = new Map(graph.derivedPorts);
    const originalLinks = new Set(graph.links.map(link => JSON.stringify(link)));
    const expectedLinks = (state, inventory) => {
      const currentLinks = new Set(state.links.map(link => JSON.stringify(link)));
      const currentPorts = new Map(state.derivedPorts);
      if (![...currentLinks].every(link => originalLinks.has(link))) return false;
      return graph.links.every(link => {
        const [, source, , , target, , , targetPort] = link;
        if (currentLinks.has(JSON.stringify(link)) || dependents.has(source)) return true;
        return targetPort && originalPorts.get(target)?.includes(targetPort) &&
          currentPorts.get(target)?.includes(targetPort) === false &&
          inventory.derived_nodes.some(node => node.node_id === target && node.orphaned);
      });
    };
    for (const kind of ['references', 'derived_nodes'])
      require(same(unchanged(after[kind]), unchanged(before[kind])), 'REST_UNEXPECTED_GRAPH_DELTA');
    require(expectedLinks(afterGraph, after), 'REST_UNEXPECTED_GRAPH_DELTA');
    const references = after.references.filter(node => node.orphaned && dependents.has(node.node_id));
    const derived = after.derived_nodes.filter(node => node.orphaned && dependents.has(node.node_id));
    const removed = [];
    if (p.cleanup_orphans) for (const node of references) {
      const current = (await wait('inspectGraph')).references.find(ref => ref.node_id === node.node_id);
      require(current?.orphaned && current.connection_id === null, 'REST_REFERENCE_STILL_IN_USE');
      await deleteItem(node.node_id, 'node');
      removed.push(node.node_id);
    }
    const final = await wait('inspectGraph'), finalGraph = await wait('graph', derivedIds);
    const deletedNodes = new Set(removed);
    const orphanIds = new Set([...references, ...derived].map(node => node.node_id));
    require(same(graph.nodes.filter(([id]) => !deletedNodes.has(id)), finalGraph.nodes) &&
      expectedLinks(finalGraph, final), 'REST_UNEXPECTED_GRAPH_DELTA');
    for (const kind of ['references', 'derived_nodes'])
      require(same(unchanged(final[kind]), unchanged(before[kind])), 'REST_UNEXPECTED_GRAPH_DELTA');
    const affected = new Set(before.consumers.filter(consumer => orphanIds.has(consumer.source_node_id)).map(c => c.node_id));
    require(final.consumers.length === before.consumers.length && before.consumers.every(consumer =>
      final.consumers.some(after => after.node_id === consumer.node_id &&
        (affected.has(consumer.node_id) || same(after, consumer)))), 'REST_UNEXPECTED_GRAPH_DELTA');
    return { deleted_connection_ids: ids, orphaned_references: references, orphaned_derived_nodes: derived,
      removed_orphans: removed, affected_consumers: final.consumers.filter(c => affected.has(c.node_id)) };
  }

  async function execute() {
    if (action === 'inspect_scenario') {
      const graph = await wait('inspectGraph');
      const connections = await list();
      await toScenario();
      require(same(graph, await wait('inspectGraph')), 'REST_UNEXPECTED_GRAPH_DELTA');
      return { connections, ...graph };
    }
    if (action === 'add_derived') {
      const id = await resolveCard(p.connection_id, p.label);
      const node = await add(id, 'mniAddConnectionInheritedNode');
      return { node_id: node.node_id, node_kind: 'derived', connection_id: id,
        output_port: node.output_port, has_control_variables_port: node.has_control_variables_port };
    }
    if (['link_consumer', 'replace_consumer_link', 'unlink_consumer'].includes(action)) return editLinks();
    if (action === 'force_delete') return forceDelete();
    let alternatives;
    if (action === 'retarget_reference') {
      if (p.connection_id) await resolveCard(p.connection_id);
      else {
        alternatives = (await list()).map(row => row.connection_id);
        await toScenario();
      }
    }
    return wizardAction({ p, alternatives, wait, read, point, page, nodeMenu, require, same, guid, mark: () => { effect = true; }, secrets });
  }

  try {
    browser = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${createRedactor},${urlCredentials},${JSON.stringify(spec)},${JSON.stringify(Object.values(secrets))},${wizardSurface})`);
    await poll(page, Math.min(Date.now() + 750, deadline()), () => read('rootScenario'), { label: 'rootScenario' })
      .catch(failure => { throw phaseError(failure, 'rootScenario', 'REST_ROOT_SCENARIO_REQUIRED'); });
    rootReady = true;
    await wait('quiet');
    output = await execute();
    clean = true;
  } catch (failure) {
    const outsideRoot = !rootReady && ['The active Studio workflow changed', 'The original Studio session is unavailable']
      .some(text => String(failure?.message).includes(text));
    error = String(failure?.message).match(/\bREST_[A-Z_]+\b/)?.[0] ??
      (outsideRoot ? 'REST_ROOT_SCENARIO_REQUIRED' : 'REST_SCENARIO_UNCONFIRMED');
    recovering = true;
    if (browser && rootReady) {
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          const close = await poll(page, deadline(), async () => await read('quiet') || read('dismiss'));
          if (close === true) break;
          await page.mouse.click(close.x, close.y);
        }
        await toScenario();
        clean = paletteRestored;
      } catch { clean = false; }
    } else clean = true;
  } finally {
    if (browser) {
      try { await read('clearVersions'); }
      finally { await browser.dispose(); }
    }
  }
  return receipt(task, { actionKey: spec.key, status: output ? 'SUCCEEDED' : effect || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    output: output ? { document_id, workflow_id, action, ...output } : {}, cleanupComplete: clean && (Boolean(output) || !effect), effectPossible: effect, code: error });
}

export function openRestScenario(task, runtime, guid, createRedactor, urlCredentials, spec, known, wizardSurface) {
  const ui = runtime(task), p = task.parameters;
  const writable = p.action !== 'inspect_scenario';
  const session = ui.requireSession({ writable, allowNested: true });
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab } = session;
  let model, diagram, graph, canvas, drag;
  const module = workflow?.ParentNode, connectionTree = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  const exact = (tid, root = document) => ui.one(ui.exact(tid, root));
  function bindCanvas(view) {
    const next = view?.FDiagram;
    const element = exact(prefix + ';ModelForm;cmpDiagram');
    ui.need(view instanceof app.ModelForm && next?.FIsSubmodel !== true && element && next?.FmxGraph?.container === element,
      'REST_ROOT_SCENARIO_REQUIRED');
    model = view;
    diagram = next;
    graph = next.FmxGraph;
    canvas = element;
  }
  const vendor = 'bg-vendor-icon-restclientconnection', input = 'Input_Connection-0';
  const ext = globalThis.bg.ext;
  const { text, secretField } = createRedactor(new Set(known));
  const { sensitiveName, sensitiveFragment } = urlCredentials(secretField);
  const marker = '[redacted]';
  const scrub = raw => text(raw.replace(/\b(?:Bearer|Basic)\s+[^\s,;&}#]+/gi, marker));
  const parts = /(https?:\/\/[^\s<>"`]+|\b(?:access[_-]?token|token|api[_-]?key|password|passwd|secret|auth|key|sig|signature|credential)\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&}]+))/gi;
  const redact = value => String(value ?? '').split(parts).map((part, index) => {
    if (index % 2 === 0) return scrub(part);
    if (!/^https?:\/\//i.test(part)) return part.slice(0, part.indexOf('=') + 1) + marker;
    try {
      const url = new URL(part);
      const original = url.href;
      url.username = '';
      url.password = '';
      for (const segment of url.pathname.split('/')) {
        const decoded = decodeURIComponent(segment);
        if (secretField(decoded.split('=')[0]) ||
          [...decoded.matchAll(/(?:^|;)([^;=]+)=/g)].some(([, key]) => sensitiveName(key)))
          return text(url.origin + '/');
      }
      for (const name of new Set(url.searchParams.keys())) {
        if (sensitiveName(name)) url.searchParams.set(name, marker);
      }
      const query = new URLSearchParams(Array.from(url.searchParams, ([key, value]) => [key, scrub(value)])).toString();
      if (query !== url.searchParams.toString()) url.search = query;
      const fragment = decodeURIComponent(url.hash);
      if (sensitiveFragment(url.hash) || scrub(fragment) !== fragment) url.hash = marker;
      return text(url.href === original ? part : url.href).replaceAll('%5Bredacted%5D', marker);
    } catch { return '[URL omitted: invalid]'; }
  }).join('');
  const privateLabel = value => /https?:\/\//i.test(value) || /(?:^|\s)(?:[A-Za-z]:[\\/]|\/[^\s/])/.test(value) || redact(value) !== value;
  const tid = el => el?.getAttribute('data-tid');
  const within = (root, suffix) => root && ui.one(ui.all('[data-tid]', root).filter(el => tid(el)?.endsWith(';' + suffix)));
  const hit = el => ui.hitPoint(el);
  const reveal = el => {
    const point = hit(el);
    if (point || !el) return point;
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return hit(el);
  };
  const bindingId = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const nodeKind = node => node?.FIconCls !== vendor ? null : { ConnectionReference: 'reference', InheritedNode: 'derived' }[node.constructor.name];
  const ports = node => node.FPorts.flatMap(group => group.FCollection);
  const port = (node, type, sub) => {
    if (!node) return null;
    const matches = ports(node).filter(port => port.FType === type && port.FSubType === sub &&
      port.parent === node && port.FCell?.parent === node.FCell);
    // Persisted ports can omit FPortIndex. Each REST socket is unique within its direction and subtype.
    const indexed = matches.some(port => port.FPortIndex !== undefined);
    return ui.one(indexed ? matches.filter(port => port.FPortIndex === 0) : matches, 'REST port');
  };
  const draw = cell => graph.view.getState(cell)?.shape?.node;
  const at = async (element, cell) => {
    if (!element || !canvas.contains(element)) return null;
    const point = hit(element);
    if (point) return point;
    graph.scrollCellToVisible?.(cell);
    return hit(element);
  };
  const fail = code => { throw Error(code); };
  ui.need(connectionTree && module.FWorkflowNode === workflow && module.ParentNode === pkg, 'REST_ROOT_SCENARIO_REQUIRED');

  function guard() {
    const controller = card.Controller, active = controller?.Node?.data?.node, view = controller?.FController;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      (!writable || pkg.ReadOnly === false) && pkg.PackageFileName === packageFile && main.FReconnecting !== true &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'REST_SCENARIO_SESSION_CHANGED');
    if (active === workflow && view instanceof app.ModelForm) {
      if (view !== model || model.FDiagram !== diagram || !ui.visible(canvas)) bindCanvas(view);
      return { view, active, where: 'scenario' };
    }
    return { view, active, where: active === module ? 'module'
      : active === connectionTree && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list' : null };
  }

  const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
  const nativeType = value => value && Object.getPrototypeOf(value)?.constructor?.name;
  const isInheritanceLink = link => typeof InheritanceLink === 'function' ? link instanceof InheritanceLink
    : nativeType(link) === 'InheritanceLink' && nativeType(link.FSourcePort) === 'InheritancePort' &&
      nativeType(link.FTargetPort) === 'InheritancePort';

  function graphState() {
    const nodes = diagram.FNodes?.FCollection, allLinks = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(allLinks) && allLinks.length <= 400 &&
      new Set(nodes.map(n => n.FGuid)).size === nodes.length && new Set(allLinks.map(l => l.FGuid)).size === allLinks.length,
    'REST_GRAPH_UNAVAILABLE');
    const links = allLinks.filter(link => !isInheritanceLink(link));
    for (const link of links) ui.need(nodes.includes(link.FSourcePort?.parent) && nodes.includes(link.FTargetPort?.parent) &&
      link.FCell?.source === link.FSourcePort.FCell && link.FCell?.target === link.FTargetPort.FCell,
    'REST_GRAPH_UNAVAILABLE');
    return { nodes, links };
  }

  function snapshot(derivedIds) {
    const { nodes, links } = graphState();
    const sort = (left, right) => left[0].localeCompare(right[0]);
    return { nodes: nodes.map(node => {
      const { x, y } = node.FCell.geometry;
      return [node.FGuid, x, y];
    }).sort(sort), links: links.map(l => [l.FGuid,
      l.FSourcePort.parent.FGuid, l.FSourcePort.FType, l.FSourcePort.FPortIndex,
      l.FTargetPort.parent.FGuid, l.FTargetPort.FType, l.FTargetPort.FPortIndex,
      ...(derivedIds ? [l.FTargetPort.FGuid] : [])]).sort(sort),
    ...(derivedIds && { derivedPorts: nodes.filter(node => derivedIds.includes(node.FGuid) && nodeKind(node) === 'derived')
      .map(node => [node.FGuid, ports(node).map(port => port.FGuid)]) }) };
  }

  async function sourceId(node) {
    const data = await node.GetData();
    if (nodeKind(node) === 'derived') {
      const vendor = await data?.Vendor;
      const { bg, safeCast } = globalThis;
      if (vendor && typeof safeCast === 'function') {
        for (const type of [bg.IBGVendorInfo, bg.IBGModelComponentVendorInfo]) {
          if (!type) continue;
          const id = await bindingId(await safeCast(vendor, type));
          if (id) return id;
        }
      }
      return await bindingId(await data?.SourceNode) ?? await bindingId(await node.SourceNode);
    }
    const component = await data?.Component;
    if (!component && !port(node, 1, 6)) return null;
    ui.need(component && globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function', 'REST_BINDING_UNAVAILABLE');
    const ref = await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent);
    ui.need(ref, 'REST_BINDING_UNAVAILABLE');
    return bindingId(await (await ref.Engine)?.ReferencedNode);
  }

  async function inspectGraph() {
    const { nodes, links } = graphState();
    const inventory = [...nodes];
    const result = { references: [], derived_nodes: [], consumers: [] };
    const byId = (a, b) => a.node_id.localeCompare(b.node_id);
    for (const node of inventory) {
      const kind = nodeKind(node);
      if (node.FIconCls === 'bg-vendor-icon-restclient') {
        const inputPort = port(node, 0, 6);
        if (!inputPort) continue;
        const link = ui.one(links.filter(link => link.FTargetPort === inputPort), 'REST input link');
        result.consumers.push({ node_id: node.FGuid, input_port: input, status: link ? 'occupied' : 'free',
          source_node_id: link?.FSourcePort.parent.FGuid ?? null, link_id: link?.FGuid ?? null });
      }
      if (!kind) continue;
      const connected = port(node, 1, 6), undefinedPort = port(node, 1, 0);
      const inherited = kind === 'derived';
      const connection = inherited ? null : await sourceId(node);
      const label = String(node.FLabel?.FRawValue ?? '');
      const out = { node_id: node.FGuid, node_kind: kind, canvas_label: privateLabel(label) ? '[redacted]' : redact(label),
        orphaned: !connected || (!inherited && !connection), output_port: connected ? 'Output_Connection-0'
          : undefinedPort ? 'Output_Undefined-0' : null,
        consumers: links.filter(link => (link.FSourcePort === connected || link.FSourcePort === undefinedPort)
          && link.FTargetPort.parent.FIconCls === 'bg-vendor-icon-restclient'
          && link.FTargetPort === port(link.FTargetPort.parent, 0, 6)).map(link => ({
          target_node_id: link.FTargetPort.parent.FGuid, target_port_id: input, link_id: link.FGuid,
        })).sort((a, b) => a.link_id.localeCompare(b.link_id)) };
      if (inherited) result.derived_nodes.push({ ...out, has_control_variables_port: Boolean(port(node, 0, 3)),
        update_available: Boolean(connected && (await (await node.GetData?.())?.VendorModified) === true) });
      else result.references.push({ ...out, connection_id: connection });
    }
    if (guard().where !== 'scenario' || inventory.length !== nodes.length || inventory.some((node, i) => nodes[i] !== node)) return null;
    for (const rows of Object.values(result)) rows.sort(byId);
    return result;
  }

  function completeRows(store, limit = 200) {
    const source = ext?.GetStoreSource?.(store) ?? store;
    const complete = ui.readCompleteStoreRows(source, { maxItems: limit });
    if (complete.complete) return complete.items;
    const rows = source?.getRange?.();
    if (complete.reason === 'store_not_loaded' && source.isLoaded === undefined && source.complete === undefined &&
      source.loadCount === undefined && Array.isArray(rows) && rows.length === source.getCount?.() &&
      !(source.getTotalCount?.() > rows.length) && !source.isFiltered?.() && rows.length <= limit) return rows;
    return null;
  }

  async function listRows(view) {
    const rows = completeRows(view.Store);
    if (!rows) return null;
    const records = [...rows];
    const inventory = await Promise.all(records.map(async record => ({
      record, id: await bindingId(record.data?.Data),
    })));
    const current = completeRows(view.Store);
    if (guard().view !== view || current?.length !== records.length || !current.every((row, i) => row === records[i])) return null;
    ui.need(inventory.every(item => item.id) && new Set(inventory.map(item => item.id)).size === inventory.length, 'REST_CARD_ID_UNAVAILABLE');
    return inventory.filter(item => item.record.data.IconCls === vendor);
  }

  const cardOutput = ({ id, record: { data } }) => {
    const { Title: label, ConnectionPath: path, Deletable: deletable } = data;
    const status = spec.status[data.ConnectionStatus];
    ui.need(typeof label === 'string' && typeof path === 'string' && status && typeof deletable === 'boolean',
      'REST_CARD_STATE_UNAVAILABLE');
    const label_redacted = privateLabel(label) || Boolean(path.trim() &&
        (data.GeneratedTitle || label.toLowerCase().includes(path.trim().toLowerCase())));
    return { connection_id: id, label: label_redacted ? null : redact(label), label_redacted, status, active: status === 'on', deletable };
  };

  const versions = new Map();
  let paletteRecord, refreshedPaletteRecord, paletteState, paletteAnimation;
  let wizardNode, wizardData, pendingDelete, openedMenu, closeArmed, setupBox, listed;
  let nodeCommand;
  const palette = () => model.Items?.pnlConnections;
  const isCollapsed = value => value === true || (typeof value === 'string' && value.length > 0);
  const validCollapsed = value => value === false || isCollapsed(value);
  const paletteHeader = (key, root) => root && hit(exact(prefix + ';ModelForm;' + key + ';p.h;p.t', root));
  async function paletteRows() {
    const tree = palette();
    const store = tree?.getStore?.(), root = store?.getRoot?.();
    if (root?.data?.loaded !== true || store.isLoading?.()) return null;
    const render = tree.getView?.();
    const group = ui.one(root.childNodes.filter(record => ['Текущий модуль', 'Текущий_модуль'].includes(
      record.data?.text ?? record.data?.Title ?? ui.text(within(render?.getNode(record), 'TreeText')))), 'current module');
    if (!group) return null;
    // The target row belongs directly to this group, so ensureVisible has no other parents to expand.
    for (const parent of [root, group]) {
      if (parent.isExpanded()) continue;
      if (!paletteState.parents.includes(parent)) {
        paletteState.parents.push(parent);
        parent.expand(false);
      }
      return null;
    }
    if (group.isLoading?.() || group.data?.loaded === false) return null;
    const records = [...group.childNodes];
    const rows = await Promise.all(records.map(async record => {
      const data = record.data;
      const id = await bindingId(data.modelNode) ?? await bindingId(data.node) ?? await bindingId(data.Data) ?? await bindingId(data) ??
        [data.guid, data.FGuid, data.connectionGuid, data.ConnectionGuid, data.objectGuid, data.nodeGuid, data.id].map(guid).find(Boolean);
      return { record, id };
    }));
    return guard().where === 'scenario' && palette() === tree && tree.getStore() === store &&
      store.getRoot() === root && root.data.loaded === true && !store.isLoading?.() &&
      root.childNodes.includes(group) && group.isExpanded() && !group.isLoading?.() && group.data?.loaded !== false &&
      records.length === group.childNodes.length && records.every((record, i) => record === group.childNodes[i]) ? rows : null;
  }

  const graphSelection = () => graph.getSelectionCells();
  const onlyCell = cell => graphSelection().length === 1 && graphSelection()[0] === cell;
  const choice = (box, name, caption) => {
    const element = within(box?.el?.dom, 'tlb;' + name);
    return ui.text(element) === caption && ui.native(element) ? hit(element) : null;
  };
  const message = box => box?.cfg?.message ?? box?.cfg?.msg ?? ui.text(within(box?.el?.dom, 'cnt;cnt;cmp'));
  const boxTitle = box => box?.cfg?.title ?? box?.title;
  const modalClear = (root, box, listRoot) => {
    const el = box?.el?.dom;
    if (!el) return false;
    const overlay = ui.classifyOverlays({ ownedWizard: root, expectedModal: el });
    return overlay.dialogs.includes(el) && !overlay.foreignDialogs.length && !overlay.menus.length &&
      overlay.blockingMasks.every(mask => mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') &&
        (mask === listRoot || mask === card.el?.dom || mask === listRoot?.closest('.bg-mask-message')));
  };
  const nodeIdleBlocker = async (node, data) => {
    if (await data?.Locked !== false) return 'REST_TIMEOUT_WIZ_NODE_IDLE_DATA_LOCKED';
    if (node.FLocked === true) return 'REST_TIMEOUT_WIZ_NODE_IDLE_NODE_LOCKED';
    const scope = typeof model.GetUserFormView === 'function' ? model.GetUserFormView() : (model.View ?? model.FView);
    const ownSymbol = (object, name) => object && Object.getOwnPropertySymbols(object).find(key => key.description === name);
    const queues = scope?.[ownSymbol(scope, 'LockQueues')];
    const queueBusy = name => {
      const queue = queues?.[ownSymbol(queues, name)];
      return queue?.IsEmpty === false || Boolean(queue?.FLast);
    };
    if (queueBusy('ModelFormQueue')) return 'REST_TIMEOUT_WIZ_NODE_IDLE_MODEL_FORM_QUEUE';
    if (queueBusy('UpdateManagerQueue')) return 'REST_TIMEOUT_WIZ_NODE_IDLE_UPDATE_MANAGER_QUEUE';
    return null;
  };

  function hideOpenedMenu(menus) {
    if (!openedMenu || menus.length !== 1 || menus[0] !== openedMenu.el?.dom) return false;
    openedMenu.hide();
    return true;
  }

  return async (phase, value) => {
    if (phase === 'clearVersions') {
      versions.clear();
      return true;
    }
    if (phase === 'finishPaletteRestore') {
      try {
        if (paletteAnimation) paletteAnimation.layout.animate = paletteAnimation.animate;
        return true;
      } finally {
        paletteAnimation = paletteState = undefined;
      }
    }
    if (phase === 'restorePalette' && !paletteState) return true;
    const { view, active, where } = guard(), root = view?.FView?.el?.dom;
    if (phase === 'rootScenario') {
      if (where === 'scenario') return true;
      const closingWizard = view?.constructor?.name === 'WizardModelComponentForm' &&
        (active === workflow || active?.ParentNode?.ParentNode === workflow);
      ui.need(closingWizard || (view == null && active === workflow), 'REST_ROOT_SCENARIO_REQUIRED');
      return false;
    }
    const normal = globalThis.Ext.Msg;
    const overlays = ui.classifyOverlays();
    if (phase === 'at') return where === value;
    if (phase === 'quiet') return !nodeCommand?.pending && !overlays.hasBlockingOverlay && Boolean(where);
    if (phase === 'restorePalette') {
      if (value && hideOpenedMenu(overlays.menus)) return null;
      const { accordion, section, activeKey, activeSection, accordionCollapsed, sectionCollapsed, parents } = paletteState;
      if (where !== 'scenario' || overlays.hasBlockingOverlay || view.Items?.pnlVendorsAccordeon !== accordion ||
        view.Items?.pnlConnectionsContainer !== section || (activeSection && view.Items[activeKey] !== activeSection)) return null;
      for (const parent of parents.toReversed()) {
        if (parent.isExpanded()) parent.collapse(false);
      }
      if (activeSection && isCollapsed(activeSection.collapsed)) {
        const header = paletteHeader(activeKey, root);
        return header && { header };
      }
      if (isCollapsed(sectionCollapsed) && section.collapsed === false) section.collapse(null, false);
      if (isCollapsed(accordionCollapsed) && accordion.collapsed === false) accordion.collapse(null, false);
      return validCollapsed(accordion.collapsed) && validCollapsed(section.collapsed) &&
        isCollapsed(accordion.collapsed) === isCollapsed(accordionCollapsed) &&
        isCollapsed(section.collapsed) === isCollapsed(sectionCollapsed) &&
        (!activeSection || activeSection.collapsed === false) && parents.every(parent => !parent.isExpanded());
    }
    if (phase === 'dismiss') {
      if (hideOpenedMenu(overlays.menus)) return null;
      if (pendingDelete && normal?.cfg && normal.cfg !== pendingDelete.cfg &&
        message(normal) === pendingDelete.message && (!pendingDelete.view || boxTitle(normal) === 'Удаление подключения') &&
        modalClear(root, normal, pendingDelete.view && root))
        return choice(normal, 'no', 'Нет');
    }

    if (phase === 'cancelDrag' && where === 'scenario' && drag?.graph === graph) {
      const handler = graph.connectionHandler;
      if (handler?.previous?.cell === drag.from.FCell) handler.reset();
      return true;
    }
    if (phase === 'dragSettled' && where === 'scenario' && drag?.graph === graph)
      return !graph.isMouseDown && !graph.connectionHandler?.first && snapshot();
    if (phase === 'linkDropState' && where === 'scenario' && drag?.graph === graph) {
      const { from, to } = drag, handler = graph.connectionHandler;
      const previous = ui.one(graphState().links.filter(link => link.FTargetPort === to), 'REST input link');
      if ((previous?.FGuid ?? null) !== value.old || handler.previous?.cell !== from.FCell || !handler.first ||
        !graph.isMouseDown || overlays.hasBlockingOverlay) fail('REST_LINK_DRAG_CHANGED');
      const valid = diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
      if (valid === false) fail('REST_LINK_REJECTED');
      const target = draw(to.FCell);
      if (!canvas.contains(target) || !ui.visible(target) || !tid(target)?.endsWith(';' + input)) return null;
      const { x, y, width, height } = target.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2, validated: valid === true,
        ready: valid === true && handler.error == null && handler.marker?.validState?.cell === to.FCell };
    }

    if (phase === 'graphDeleteYes') {
      const { id, kind } = value;
      const caption = kind === 'link' ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?';
      return where === 'scenario' && pendingDelete?.id === id && onlyCell(pendingDelete.cell) &&
        normal?.cfg !== pendingDelete.cfg && modalClear(root, normal) && message(normal) === caption ? choice(normal, 'yes', 'Да') : null;
    }

    if (phase === 'deleteCardsYes') {
      if (where !== 'list' || pendingDelete?.view !== view || normal?.cfg === pendingDelete.cfg ||
        boxTitle(normal) !== 'Удаление подключения' || !modalClear(root, normal, root)) return null;
      const rows = await listRows(view);
      const selection = ext.GetSelectedGridRecords(view.ListView);
      const targets = selection?.map(record => rows?.find(row => row.record === record));
      return targets?.length === value.length && targets.every(row => row && value.includes(row.id)) &&
        message(normal) === 'Действительно удалить подключение ' + targets.map(row => row.record.data.Title).join(', ') + '?' &&
        choice(normal, 'no', 'Нет') && choice(normal, 'yes', 'Удалить');
    }

    if (phase === 'paletteMenu') {
      const menu = ui.one(overlays.menus);
      if (!menu || overlays.blockingMasks.length || overlays.dialogs.length || !paletteRecord) return null;
      const selected = palette()?.getSelectionModel?.().getSelection?.();
      if (selected?.length !== 1 || selected[0] !== paletteRecord) return null;
      openedMenu = ui.native(menu);
      return hit(within(menu, value));
    }

    if (phase === 'wizard' || phase.startsWith('wiz') || phase === 'commandSettled' || phase === 'dismiss') {
      const outcome = await wizardSurface({ phase, value, ui, guard, view, active, root, model, where, prefix,
        workflow, wizardNode, wizardData, p, spec, redact, guid, bindingId, exact, within, hit, tid, completeRows,
        normal, choice, message, modalClear, closeArmed, setupBox, versions, nodeCommand, nodeIdleBlocker,
        armClose: () => { closeArmed = { cfg: normal?.cfg }; } });
      if (phase === 'wizard' && (outcome === 'reference' || outcome === 'derived')) nodeCommand.wizardObserved = true;
      if (outcome || phase !== 'dismiss') return outcome;
    }

    if (overlays.hasBlockingOverlay) return null;
    if (phase === 'crumb') return hit(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
      .filter(el => ui.native(el)?._node?.data?.node === module)));
    if (phase === 'navigator' || phase === 'navigatorRow') {
      const tree = exact('MF;MapTreeForm;tree');
      if (phase === 'navigator') return !tree && hit(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      const render = ui.native(tree)?.getView?.();
      return tree && hit(ui.one(ui.all('[data-tid$=";TreeText"]', tree).filter(el =>
        render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
    }
    if (phase === 'tile') {
      const label = value === 'connections' ? 'Подключения' : task.workflowRef.navigation_path?.at(-1)?.label;
      return where === 'module' && root && hit(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root)
        .filter(el => ui.text(el) === label)));
    }
    if (where === 'list') {
      if (phase === 'listRow') {
        const row = listed?.view === view && listed.rows.find(row => row.id === value);
        const render = view.ListView?.getView?.() ?? view.ListView;
        if (!row || !completeRows(view.Store)?.includes(row.record) || row.record.data.IconCls !== vendor ||
          await bindingId(row.record.data.Data) !== value || guard().view !== view) return null;
        const el = render?.getNode(row.record);
        if (!el) view.ListView?.ensureVisible?.(row.record, { animate: false });
        return el && root.contains(el) && render.getRecord(el) === row.record ? reveal(el) : null;
      }
      const rows = await listRows(view);
      if (!rows) return null;
      if (phase === 'inventory') {
        listed = { view, rows };
        return rows.map(cardOutput).sort((a, b) => a.connection_id.localeCompare(b.connection_id));
      }
      if (phase === 'findCard') {
        const matches = rows.filter(row => value.id ? value.id === row.id : row.record.data.Title === value.label);
        if (matches.length !== 1) fail(matches.length ? 'REST_CONNECTION_LABEL_AMBIGUOUS' : 'REST_CONNECTION_NOT_FOUND');
        return matches[0].id;
      }
      if (phase === 'deleteCards') {
        const selected = ext.GetSelectedGridRecords(view.ListView);
        if (selected?.length !== value.length || !selected.every(record => rows.some(row => row.record === record && value.includes(row.id))))
          return null;
        pendingDelete = { view, cfg: normal?.cfg,
          message: 'Действительно удалить подключение ' + selected.map(record => record.data.Title).join(', ') + '?' };
        return hit(exact(prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', root));
      }
      return null;
    }
    if (where !== 'scenario') return null;
    if (phase === 'graph') return snapshot(value);
    if (phase === 'inspectGraph') return inspectGraph();
    if (phase === 'connectionBindings') {
      const { nodes } = graphState();
      const bindings = await Promise.all(nodes.filter(nodeKind).map(async node => [node.FGuid, await sourceId(node)]));
      return guard().where === 'scenario' ? bindings : null;
    }
    if (phase === 'expandPalette' || phase === 'paletteVisible') {
      const items = model.Items;
      const accordion = items?.pnlVendorsAccordeon, section = items?.pnlConnectionsContainer;
      if (!validCollapsed(accordion?.collapsed) || !validCollapsed(section?.collapsed)) return null;
      if (phase === 'expandPalette' && !paletteState) {
        const activeKey = ['pnlVendorsContainer', 'pnlDerivedVendorsContainer', 'pnlConnectionsContainer']
          .find(key => items[key]?.collapsed === false);
        paletteState = { accordion, section, activeKey, activeSection: items[activeKey],
          accordionCollapsed: accordion.collapsed, sectionCollapsed: section.collapsed, parents: [] };
        const layout = accordion.getLayout?.();
        if (layout) {
          paletteAnimation = { layout, animate: layout.animate };
          layout.animate = false;
        }
      }
      if (phase === 'expandPalette' && isCollapsed(accordion.collapsed)) accordion.expand(false);
      if (accordion.collapsed !== false) return null;
      if (phase === 'expandPalette' && isCollapsed(section.collapsed)) {
        const header = paletteHeader('pnlConnectionsContainer', root);
        return header && { header };
      }
      return section.collapsed === false && ui.visible(palette()?.el?.dom);
    }
    if (phase === 'paletteRow') {
      const rows = await paletteRows();
      if (!rows) return null;
      const row = ui.one(rows.filter(row => row.id === value), 'REST connection card');
      // The completed module list can precede the palette's update after navigation.
      if (!row) return { missing: true };
      const tree = palette(), render = tree.getView();
      const el = render.getNode(row.record);
      const position = el && tree.el.dom.contains(el) && render.getRecord(el) === row.record &&
        reveal(within(el, 'TreeText') ?? el);
      if (!position) {
        if (refreshedPaletteRecord !== row.record) {
          refreshedPaletteRecord = row.record;
          render.refresh?.();
          tree.ensureVisible?.(row.record, { animate: false });
        }
        return null;
      }
      paletteRecord = row.record;
      const { x, y, width, height } = el.getBoundingClientRect();
      return { ...position, row: [x, y, width, height] };
    }
    const { nodes, links } = graphState();
    if (phase === 'added') {
      const before = value.before, added = nodes.filter(node => !before.nodes.some(([id]) => node.FGuid === id));
      if (!added.length) return null;
      const current = snapshot();
      ui.need(added.length === 1 && JSON.stringify(current.links) === JSON.stringify(before.links) &&
        JSON.stringify(current.nodes.filter(([id]) => id !== added[0].FGuid)) === JSON.stringify(before.nodes),
      'REST_UNEXPECTED_GRAPH_DELTA');
      const [node] = added, derived = value.command === 'mniAddConnectionInheritedNode';
      if (nodeKind(node) !== (derived ? 'derived' : 'reference') || !port(node, 1, 6) ||
        (derived && !port(node, 0, 3))) return null;
      const source = await sourceId(node);
      if (source !== value.id || guard().where !== 'scenario') return null;
      return { node_id: node.FGuid, output_port: 'Output_Connection-0', has_control_variables_port: derived };
    }
    if (phase === 'placeAdded') {
      const node = nodes.find(node => node.FGuid === value);
      const geometry = node?.FCell?.geometry;
      const min = 64, max = 10000, step = 8, gap = 16;
      const validRect = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
        rect.width > 0 && rect.height > 0;
      const inBounds = ({ x, y }) => x >= min && x <= max && y >= min && y <= max;
      if (!validRect(geometry)) return null;
      const others = nodes.filter(candidate => node !== candidate).map(n => n.FCell.geometry);
      if (!others.every(validRect)) return null;
      const intersects = (g, r) => g.x < r.x + r.width + gap && r.x < g.x + g.width + gap &&
        g.y < r.y + r.height + gap && r.y < g.y + g.height + gap;
      const overlaps = g => others.some(r => intersects(g, r));
      if (inBounds(geometry) && !overlaps(geometry)) return true;
      if (!graph.isCellMovable(node.FCell)) fail('REST_NODE_POSITION_UNAVAILABLE');

      const snap = coordinate => Math.ceil(coordinate / step) * step;
      let x = snap(Math.max(min, ...others.map(r => r.x + r.width + 2 * gap)));
      let y = snap(Math.max(min, Math.min(max, geometry.y)));
      if (x > max) {
        others.sort((a, b) => a.x - b.x);
        const rowCount = (max - min) / step + 1;
        const { width, height } = geometry;
        for (let row = 0; row < rowCount && x > max; row++) {
          y = y < max ? y + step : min;
          x = min;
          // Skip the blocked interval on this row in one step.
          for (const rect of others) {
            if (intersects({ x, y, width, height }, rect)) x = snap(rect.x + rect.width + gap);
          }
        }
      }
      if (!inBounds({ x, y })) fail('REST_NODE_POSITION_UNAVAILABLE');
      graph.moveCells([node.FCell], x - geometry.x, y - geometry.y);
      const placed = node.FCell.geometry;
      if (!validRect(placed) || !inBounds(placed) || placed.x !== x || placed.y !== y || overlaps(placed))
        fail('REST_NODE_POSITION_UNAVAILABLE');
      return true;
    }
    if (phase === 'linkPoints') {
      const source = nodes.find(node => node.FGuid === value.source && nodeKind(node));
      const target = nodes.find(node => node.FGuid === value.target && node.FIconCls === 'bg-vendor-icon-restclient');
      const from = port(source, 1, 6), to = port(target, 0, 6);
      if (!from || !to) return null;
      const previous = ui.one(links.filter(link => link.FTargetPort === to), 'REST input link');
      if ((previous?.FGuid ?? null) !== value.old) fail('REST_INPUT_CHANGED');
      const fromEl = draw(from.FCell), toEl = draw(to.FCell);
      if (!tid(fromEl)?.endsWith(';Output_Connection-0') || !tid(toEl)?.endsWith(';' + input)) return null;
      const a = await at(fromEl, from.FCell), b = await at(toEl, to.FCell);
      if (!a || !b || !hit(fromEl) || graph.isMouseDown || graph.connectionHandler?.first) return null;
      drag = { graph, from, to };
      return { from: hit(fromEl), to: b };
    }
    if (phase === 'selectDelete') {
      const item = (value.kind === 'link' ? links : nodes).find(item => item.FGuid === value.id);
      if (!item || (value.kind === 'node' && nodeKind(item) !== 'reference')) return null;
      if (value.kind === 'node' && (await sourceId(item)) != null &&
        links.some(link => link.FSourcePort.parent === item)) fail('REST_REFERENCE_STILL_IN_USE');
      if (guard().where !== 'scenario') return null;
      diagram.SelectItems(value.kind === 'node' ? [item] : [], value.kind === 'link' ? [item] : []);
      if (!onlyCell(item.FCell)) return null;
      pendingDelete = { id: value.id, kind: value.kind, cell: item.FCell, cfg: normal?.cfg,
        message: value.kind === 'link' ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?' };
      return true;
    }
    if (phase === 'removeSelected') return pendingDelete?.cell && onlyCell(pendingDelete.cell) &&
      hit(exact(prefix + ';ModelForm;btnRemoveSelected'));
    if (phase === 'nodeMenu' || phase === 'invokeNode') {
      const node = nodes.find(node => node.FGuid === value.id);
      const kind = nodeKind(node ?? {});
      if (!kind || (p.action === 'retarget_reference' ? kind !== 'reference' : kind !== 'derived'))
        fail('REST_NODE_NOT_FOUND');
      const menu = model.FNodeContextMenu, command = menu?.getComponent?.(value.name);
      const data = await node.GetData();
      if (nodeCommand?.pending || await nodeIdleBlocker(node, data) || guard().where !== 'scenario') return null;
      if (phase === 'nodeMenu') {
        diagram.SelectItems([node], []);
        if (!onlyCell(node.FCell) || model.GetOneSelectedNode(false) !== node || !command) return null;
        const update = value.name === 'mniUpdateConfiguration';
        const modified = update && await data?.VendorModified;
        return { disabled: command.disabled === true || (update && modified !== true) };
      }
      if (!onlyCell(node.FCell) || model.GetOneSelectedNode(false) !== node || command?.scope !== model ||
        typeof command.handler !== 'function' || command.disabled === true) fail('REST_NODE_COMMAND_UNAVAILABLE');
      wizardNode = node;
      wizardData = data;
      ui.need(guard().where === 'scenario' && onlyCell(node.FCell) && wizardData, 'REST_NODE_COMMAND_UNAVAILABLE');
      setupBox = [normal?.cfg, ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg];
      closeArmed = undefined;
      const state = nodeCommand = { name: value.name, pending: true, failed: false, wizardObserved: false };
      Promise.resolve().then(() => command.handler.call(model, command))
        .catch(() => { state.failed = true; }).finally(() => { state.pending = false; });
      return true;
    }
    return null;
  };
}

export async function wizardAction({ p, alternatives, wait, read, point, page, nodeMenu, require, same, guid, mark, secrets }) {
  const { action, node_id } = p;
  const before = await wait('inspectGraph');
  const graph = await wait('graph');
  const node = [...before.references, ...before.derived_nodes].find(node => node.node_id === node_id);
  require(node, 'REST_NODE_NOT_FOUND');
  const control = name => point('wizControl', name);
  const close = async () => {
    await control('btnClose');
    const stage = await wait('wizAfterClose');
    if (stage === 'confirm') await control('closeYes');
    await wait('wizNodeIdle');
  };
  const open = async () => {
    require(await nodeMenu(node_id, 'mniSetupNode'), 'REST_NODE_COMMAND_UNAVAILABLE');
    const stage = await wait('wizard');
    if (stage === 'missing') {
      await control('missingOK');
      await wait('quiet');
      throw Error('REST_DERIVED_BASE_MISSING');
    }
    require(stage === (action === 'retarget_reference' ? 'reference' : 'derived'), 'REST_WIZARD_CHANGED');
  };

  if (action === 'retarget_reference') {
    require(node.node_kind === 'reference', 'REST_NODE_NOT_FOUND');
    const expected = guid(p.connection_id);
    if (expected && node.connection_id === expected && !node.orphaned) return { node_id, node_kind: 'reference', connection_id: expected, output_port: node.output_port };
    await open();
    const selected = await wait('wizReferenceSelection');
    if (p.clear_source && selected.checked) {
      // REST-277: clearing the original check alone can retain the original binding on Done.
      const alternative = alternatives.find(id => id !== node.connection_id);
      if (alternative) {
        await control(['referenceToggle', alternative]);
        await wait('wizReferenceReady', alternative);
      }
      await control(['referenceToggle', null]);
    }
    if (expected && !await read('wizReferenceReady', expected)) await control(['referenceToggle', expected]);
    await wait('wizReferenceReady', expected);
    await control('btnNext');
    const step = await wait('wizReferenceNext');
    if (p.clear_source && node.connection_id && step !== 'continue') throw Error('REST_REFERENCE_CLEAR_UNAVAILABLE');
    if (step === 'continue') {
      require(p.clear_source === true, 'REST_REFERENCE_SOURCE_UNVERIFIED');
      await control('referenceContinue');
    }
    const done = await wait('wizControl', 'referenceDone');
    mark();
    await page.mouse.click(done.x, done.y);
    await wait('wizNodeIdle');
    const current = (await wait('inspectGraph')).references.find(item => item.node_id === node_id);
    require(current?.connection_id === expected && (current.output_port === 'Output_Connection-0') === Boolean(expected),
      'REST_REFERENCE_SOURCE_UNVERIFIED');
    const after = await wait('graph');
    const otherLinks = state => state.links.filter(link => link[1] !== node_id);
    const targets = new Set(node.consumers.map(c => c.target_node_id));
    require(same(graph.nodes, after.nodes) && same(otherLinks(graph), otherLinks(after)) &&
      current.consumers.every(consumer => targets.has(consumer.target_node_id)) &&
      (p.clear_source || current.consumers.length === targets.size), 'REST_UNEXPECTED_GRAPH_DELTA');
    return { node_id, node_kind: 'reference', connection_id: expected, output_port: current.output_port };
  }

  require(node.node_kind === 'derived', 'REST_NODE_NOT_FOUND');
  const update = action === 'update_derived_from_base';
  const reconfigure = action === 'restore_derived' || update;
  if (reconfigure) require(!node.orphaned, 'REST_DERIVED_BASE_MISSING');
  if (update) require(node.update_available, 'REST_DERIVED_UPDATE_UNAVAILABLE');
  const fill = async (control, value, commit = 'Tab') => {
    const selector = await wait('wizInput', control);
    const editor = page.locator(selector);
    try {
      await editor.fill(String(value), { timeout: 3500 });
      await editor.press(commit, { timeout: 3500 });
    } catch { throw Error('REST_DERIVED_FIELD_EDIT_FAILED'); }
  };
  const choose = async (name, value, variables = false) => {
    await control(['picker', name, variables]);
    await control(['option', name, value, variables]);
  };
  const edit = async (name, value) => {
    const state = await wait('wizFieldMatches', [name, value]);
    if (state.matches) return;
    if (state.kind === 'choice') await choose(name, value);
    else if (state.kind === 'check') await control(['check', name]);
    else await fill(name, value);
    await wait('wizFieldVerified', [name, value]);
  };
  const bind = async (name, binding) => {
    const variable = binding.mode === 'variable';
    const current = await wait('wizBinding', name);
    require(current.switch_available || (!variable && current.mode === 'direct'), 'REST_VARIABLE_SWITCH_UNAVAILABLE');
    if (variable !== (current.mode === 'variable')) await control(['switch', name]);
    if (variable && !(await read('wizBindingMatches', [name, binding]))) await choose(name, binding.variable, true);
    await wait('wizBindingMatches', [name, binding]);
  };

  const publicAuthFields = ['username', 'cert_path', 'key_path'];
  const secretAuthFields = ['password', 'token', 'key_password'];
  const authNames = [...publicAuthFields, ...secretAuthFields];
  const settings = p.settings ?? {}, credentials = p.auth;
  const bindings = p.variable_bindings ?? {};
  async function authState(apply = false) {
    await control('authOpen');
    await wait('wizAuth');
    if (apply && credentials?.clear_auth_fields) {
      for (const [mode, names] of [['user_password', ['username', 'password']], ['oauth', ['token']],
        ['client_cert_files', ['cert_path', 'key_path', 'key_password']]]) {
        await edit('mode', mode);
        for (const name of names) {
          await bind(name, { mode: 'direct' });
          if (secretAuthFields.includes(name)) await fill(name, '');
          else await edit(name, '');
        }
      }
    }
    if (apply && credentials) await edit('mode', credentials.mode);
    if (apply) for (const name of authNames) {
      if (bindings[name]) await bind(name, bindings[name]);
      const direct = credentials?.[name] ?? secrets[name] ?? (credentials?.['clear_' + name] ? '' : undefined);
      if (direct !== undefined) {
        if (secretAuthFields.includes(name)) {
          await fill(name, direct);
          await wait('wizSecretEdited', [name, direct !== '']);
        } else await edit(name, direct);
      }
    }
    const state = await wait('wizAuth');
    await control(apply ? 'authOK' : 'authCancel');
    await wait('wizard');
    return state;
  }

  async function snapshot() {
    const result = await wait('wizSettings');
    const auth = await authState();
    return { settings: result.settings, example_url: result.example_url, auth: auth.auth,
      variable_bindings: { ...result.bindings, ...auth.bindings },
      available_variables: { ...result.available, ...auth.available }, versions: [result.version, auth.version],
      secretVersion: auth.secretVersion };
  }

  async function synchronize(desired) {
    const params = () => wait('wizParams');
    let rows = await params();
    const replacing = await read('wizReplaceMode');
    if (replacing)
      require(rows.length === desired.length && rows.every(row => desired.some(item => item.name === row.name)),
        'REST_URL_PARAMETERS_UNVERIFIED');
    for (let i = rows.length - 1; i >= 0; i--) {
      if (desired.some(row => row.name === rows[i].name)) continue;
      await control(['paramRow', i]);
      await control(['paramAction', 'btnDelete', i]);
      await wait('wizParamCount', rows.length - 1);
      rows = await params();
    }
    for (const [index, desiredRow] of desired.entries()) {
      rows = await params();
      let position = rows.findIndex(row => row.name === desiredRow.name);
      if (position === -1) {
        const previous = rows.map(row => row.name);
        await control('btnAdd');
        await wait('wizParamCount', rows.length + 1);
        rows = await params();
        const extra = rows.flatMap((row, i) => previous.includes(row.name) ? [] : [i]);
        require(extra.length === 1, 'REST_URL_PARAMETERS_UNVERIFIED');
        [position] = extra;
        const cell = await wait('wizControl', ['paramCell', 'colName', position]);
        await page.mouse.click(cell.x, cell.y, { clickCount: 2 });
        await fill('nameEditor', desiredRow.name, 'Enter');
        await wait('wizParamName', desiredRow.name);
        rows = await params();
        position = rows.findIndex(row => row.name === desiredRow.name);
      }
      require(position >= 0, 'REST_URL_PARAMETERS_UNVERIFIED');
      if (rows[position].type !== desiredRow.type) {
        const cell = await wait('wizControl', ['paramCell', 'colDataType', position]);
        await page.mouse.click(cell.x, cell.y, { clickCount: 2 });
        await choose('typeEditor', desiredRow.type);
        const selector = await read('wizInput', 'typeEditor');
        if (selector) await page.locator(selector).press('Enter', { timeout: 3500 });
        await wait('wizParamType', [position, desiredRow.type]);
      }
      while (position > index) {
        await control(['paramRow', position]);
        await control(['paramAction', 'btnMoveUp', position]);
        position--;
        await wait('wizParamAt', [position, desiredRow.name]);
      }
    }
    require(same((await params()).map(({ name, type }) => ({ name, type })), desired), 'REST_URL_PARAMETERS_UNVERIFIED');
  }

  let original;
  // Opening and closing the wizard can clear VendorModified before the update command.
  if (!update) {
    await open();
    original = await snapshot();
  }
  if (reconfigure) {
    if (!update) await close();
    require(await nodeMenu(node_id, update ? 'mniUpdateConfiguration' : 'mniResetConfiguration', true),
      update ? 'REST_DERIVED_UPDATE_UNAVAILABLE' : 'REST_NODE_COMMAND_UNAVAILABLE');
    const settled = await wait('wizAfterReset', node.update_available).catch(failure => {
      if (failure.message === 'REST_TIMEOUT_WIZ_AFTER_RESET') return 'unverified';
      throw failure;
    });
    if (settled === 'confirm') await control('resetYes');
    await wait('commandSettled', node.update_available);
    await wait('wizNodeIdle');
    const reset = node.update_available && await read('wizVendorReset');
    await open();
    const { versions, secretVersion, ...result } = await snapshot();
    await close();
    const changed = reset || (!update && (!same(original.versions, versions) || original.secretVersion !== secretVersion));
    require(changed, 'REST_DERIVED_CONFIGURATION_UNVERIFIED');
    require(same(graph, await wait('graph')), 'REST_UNEXPECTED_GRAPH_DELTA');
    return { node_id, ...result };
  }
  const editing = action === 'update_derived' || action === 'cancel_derived';
  if (!editing) {
    await close();
    require(same(graph, await wait('graph')), 'REST_UNEXPECTED_GRAPH_DELTA');
    const { versions, secretVersion, ...result } = original;
    return { node_id, ...result };
  }

  for (const name of ['base_url', 'method', 'url_param_mode', 'request_content_type', 'response_content_type', 'timeout_ms', 'skip_cert_verify']) {
    if (bindings[name]) await bind(name, bindings[name]);
    if (Object.hasOwn(settings, name)) await edit(name, settings[name]);
  }
  if (credentials || authNames.some(name => bindings[name])) await authState(true);
  if (settings.extract_url_params) {
    const state = await wait('wizExtract');
    require(state !== 'unavailable', 'REST_URL_EXTRACTION_UNAVAILABLE');
    if (state === 'ready') {
      await control('btnGetURLParam');
      await wait('wizExtractDone');
    }
  }
  if (settings.url_parameters) await synchronize(settings.url_parameters.map(row => ({ name: row.name, type: row.type ?? 'string' })));
  if (settings.refresh_example && await read('wizControl', 'btnExampleURLRefresh')) {
    await control('btnExampleURLRefresh');
    await wait('wizExampleRefreshed');
  }
  const expected = await snapshot();
  if (action === 'cancel_derived') await close();
  else {
    const done = await wait('wizControl', 'btnDone');
    mark();
    await page.mouse.click(done.x, done.y);
    const submitted = await wait('wizSubmitted');
    if (submitted === 'empty') {
      require(p.accept_empty, 'REST_EMPTY_URL_CONFIRMATION_REQUIRED');
      await control('acceptEmpty');
    }
    await wait('wizNodeIdle');
  }
  await open();
  const actual = await snapshot();
  await close();
  require(same(graph, await wait('graph')), 'REST_UNEXPECTED_GRAPH_DELTA');
  const cancelled = action === 'cancel_derived';
  const secretDrift = cancelled && original.secretVersion !== actual.secretVersion;
  const versionDrift = cancelled && !same(original.versions, actual.versions);
  if (secretDrift || versionDrift) mark();
  require(!secretDrift && !versionDrift && (cancelled || same(expected.versions, actual.versions)),
    'REST_DERIVED_SETTINGS_UNVERIFIED');
  const { versions, secretVersion, ...result } = actual;
  return { node_id, ...result, auth: { ...result.auth,
    secret_applied: action === 'update_derived' && Object.keys(secrets).length !== 0 } };
}

export async function wizardSurface(env) {
  const { phase, value, ui, guard, view, active, root, where, prefix, workflow, wizardNode, wizardData, spec, redact,
    guid, bindingId, exact, within, hit, tid, completeRows, normal, choice, message, modalClear, closeArmed,
    setupBox, versions, armClose, nodeCommand, nodeIdleBlocker } = env;
  if (!wizardNode) return null;
  const wizardTid = prefix + ';WizrdMCF', formTid = wizardTid + ';ConnectionWizard';
  const authTid = wizardTid + ';AuthModalWindow';
  const ext = globalThis.bg.ext;
  const locked = (...scopes) => scopes.some(scope => scope && Object.getOwnPropertySymbols(scope)
    .some(symbol => symbol.description === 'LockQueue' && scope[symbol]?.IsEmpty === false));
  const errorBox = ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const missingComponent = /компонент[^.!?]{0,80}не задан|не задан[^.!?]{0,80}компонент/i;
  const missing = () => nodeCommand?.name === 'mniSetupNode' && where === 'scenario' && [errorBox, normal].find((box, index) =>
    box?.cfg && box.cfg !== setupBox?.[index === 0 ? 1 : 0] && modalClear(null, box) &&
    (missingComponent.test(String(message(box))) || missingComponent.test(ui.text(box.el?.dom))));
  const confirmation = nodeCommand?.name === 'mniResetConfiguration' && where === 'scenario' &&
    normal?.cfg && normal.cfg !== setupBox?.[0] && modalClear(null, normal) &&
    /^Восстановить исходную конфигурацию (?:выделенного )?узла\?$/i.test(String(message(normal)));
  const overlayBlocker = () => {
    const overlay = ui.classifyOverlays();
    if (!overlay.hasBlockingOverlay) return null;
    if (overlay.foreignDialogs.length) return 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_DIALOG';
    if (overlay.menus.length) return 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_MENU';
    if (overlay.blockingMasks.length) return 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_MASK';
    return 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY';
  };
  const idleBlocker = async () => {
    if (where !== 'scenario') return 'REST_TIMEOUT_WIZ_NODE_IDLE_WHERE';
    const overlay = overlayBlocker();
    if (overlay) return overlay;
    const blocker = await nodeIdleBlocker(wizardNode, await wizardNode.GetData());
    if (blocker) return blocker;
    if (guard().where !== 'scenario') return 'REST_TIMEOUT_WIZ_NODE_IDLE_WHERE';
    return overlayBlocker();
  };
  const vendorReset = async () => (await (await wizardNode.GetData())?.VendorModified) === false;
  if (phase === 'wizAfterReset' || phase === 'commandSettled') {
    if (nodeCommand.failed) throw Error('REST_NODE_COMMAND_UNCONFIRMED');
    if (phase === 'wizAfterReset' && confirmation) return 'confirm';
    if (phase === 'commandSettled' && !nodeCommand.pending)
      return where === 'scenario' && !ui.classifyOverlays().hasBlockingOverlay;
    // VendorModified was true before the command. Its reset on the idle canvas confirms the update.
    if (value && where === 'scenario' && await vendorReset() && !await idleBlocker()) {
      if (nodeCommand.failed) throw Error('REST_NODE_COMMAND_UNCONFIRMED');
      nodeCommand.pending = false;
      return phase === 'wizAfterReset' ? 'closed' : true;
    }
    return null;
  }
  if (phase === 'wizNodeIdle') {
    const blocker = await idleBlocker();
    if (blocker) return blocker;
    if (nodeCommand.failed) throw Error('REST_NODE_COMMAND_UNCONFIRMED');
    // Setup can outlive its wizard. The owned wizard and idle scenario prove the UI transition.
    if (nodeCommand.wizardObserved) nodeCommand.pending = false;
    return nodeCommand.pending === true ? 'REST_TIMEOUT_WIZ_NODE_IDLE_COMMAND_PENDING' : true;
  }
  if (phase === 'wizVendorReset') return vendorReset();
  if (phase === 'wizControl' && value === 'resetYes') return confirmation && choice(normal, 'yes', 'Да');
  if (phase === 'wizControl' && value === 'missingOK') return choice(missing(), 'ok', 'OK');
  if (phase === 'wizAfterClose' || phase === 'wizSubmitted') {
    if (where === 'scenario' && !ui.classifyOverlays().hasBlockingOverlay) return 'closed';
  }
  if (phase === 'wizard' && missing()) return 'missing';

  const closing = phase === 'dismiss' || phase === 'wizAfterClose' ||
    (phase === 'wizControl' && (value === 'btnClose' || value === 'closeYes'));
  if (view?.constructor?.name !== 'WizardModelComponentForm' || root !== exact(wizardTid) ||
    !root || view.FModelNode !== wizardData || active?.ParentNode?.ParentNode !== workflow ||
    (active.ParentNode.FModelNode && active.ParentNode.FModelNode !== wizardData) ||
    (!closing && locked(view, ui.native(root)))) return null;

  const items = view.FWizardItems;
  const wizardType = item => typeof item === 'string' ? item : item?.constructor?.name;
  const types = Array.isArray(items) ? items.map(wizardType) : [];
  const referenceTid = wizardTid + ';ConnectionReferenceComponentWizard';
  // The reference tree is hidden when the wizard advances to Done.
  const reference = [referenceTid, referenceTid + ';pnlNodesTree'].some(id =>
    root.querySelectorAll('[data-tid=' + JSON.stringify(id) + ']').length > 0) ||
    (types.includes('ConnectionReferenceComponentWizard') && types.includes('DoneWizard'));
  const derived = Boolean(exact(formTid, root) || exact(formTid + ';txtAuth', root)) || types.includes('ConnectionWizard');
  if (!reference && !derived) return null;
  const auth = exact(authTid);
  const overlay = ui.classifyOverlays({ ownedWizard: root, expectedModal: auth ?? root });
  const clean = !overlay.hasBlockingOverlay && !locked(ui.native(auth));
  const btn = name => exact(wizardTid + ';' + name, root);
  const action = (control, expected) => ui.native(control) && (!expected || ui.text(control) === expected) && hit(control);
  const errorTip = () => within(root, 'btnError')?.getAttribute('data-qtip') ?? '';
  const closeYes = () => closeArmed && normal?.cfg && normal.cfg !== closeArmed.cfg && modalClear(root, normal) &&
    message(normal) === 'Вы действительно хотите закрыть мастер настройки?' && choice(normal, 'yes', 'Да');
  if (phase === 'wizAfterClose') return closeYes() && 'confirm';
  if (phase === 'dismiss') {
    if (closeYes()) return closeYes();
    if (auth && clean) return action(within(auth, 'btnCancel'));
    if (clean && !auth) { armClose(); return action(btn('btnClose')); }
    return null;
  }
  if (phase === 'wizard') return clean && !auth && (reference ? 'reference' : 'derived');
  if (phase === 'wizControl' && value === 'closeYes') return closeYes();
  if (phase === 'wizReferenceNext') {
    if (!reference || !clean) return null;
    if (action(btn('btnDone'), 'Готово')) return 'done';
    return ui.text(btn('btnNext')) === 'Всё равно далее' && errorTip().includes('Не выбран целевой узел') && 'continue';
  }

  const [command, name, argument, flag] = Array.isArray(value) ? value : [value];
  if (reference) {
    if (!clean) return null;
    if (phase === 'wizControl') {
      if (command === 'btnClose') { armClose(); return action(btn('btnClose')); }
      if (command === 'btnNext') return action(btn('btnNext'), 'Далее');
      if (command === 'referenceContinue' && errorTip().includes('Не выбран целевой узел'))
        return action(btn('btnNext'), 'Всё равно далее');
      if (command === 'referenceDone') return action(btn('btnDone'), 'Готово');
    }
    const component = ui.one(ui.all('[data-tid]', root).filter(element => {
      const cmp = ui.native(element);
      return tid(element)?.includes(';ConnectionReferenceComponentWizard') && cmp?.isXType?.('treepanel');
    }), 'reference tree');
    const tree = ui.native(component);
    const store = tree?.getStore?.(), treeRoot = store?.getRoot?.(), render = tree?.getView?.();
    if (!treeRoot || !render || store.isLoading?.()) return null;

    const records = [];
    treeRoot.cascadeBy(record => { if (record !== treeRoot && typeof record.data?.checked === 'boolean') records.push(record); });
    const checked = ui.one(records.filter(record => record.data.checked), 'reference source');
    const identify = async record => {
      const data = record?.data;
      return data && (await bindingId(data.modelNode) ?? await bindingId(data.node) ?? await bindingId(data.Data) ?? await bindingId(data) ??
        [data.guid, data.FGuid, data.ConnectionGuid, data.id].map(guid).find(Boolean));
    };
    if (phase === 'wizReferenceSelection') return { checked: Boolean(checked) };
    if (phase === 'wizReferenceReady') return value === null ? !checked : checked && await identify(checked) === value;
    if (phase !== 'wizControl' || command !== 'referenceToggle') return null;
    if (name) {
      const group = ui.one(treeRoot.childNodes.filter(record => ['Текущий модуль', 'Текущий_модуль']
        .includes(record.data?.text ?? record.data?.Title)), 'reference current module');
      if (group && !group.isExpanded()) { group.expand(false); return null; }
    }
    const matches = name ? await Promise.all(records.map(identify)) : [];
    const matching = name ? records.filter((record, index) => matches[index] === name) : [];
    const local = matching.filter(record => ['Текущий модуль', 'Текущий_модуль']
      .includes(record.parentNode?.data?.text ?? record.parentNode?.data?.Title));
    const record = name ? ui.one(local.length ? local : matching, 'reference target') : checked;
    if (!record || guard().view !== view) return null;
    const element = render.getNode(record);
    if (!element) {
      tree.ensureVisible?.(record, { animate: false });
      return null;
    }
    return root.contains(element) && render.getRecord(element) === record && hit(ui.one(ui.all('.x-tree-checkbox', element)));
  }

  const authMode = ['none', 'user_password', 'basic', 'oauth', 'client_cert_store', 'client_cert_files'];
  const enums = { mode: authMode, method: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'], url_param_mode: ['query', 'segments', 'replace'] };
  const typesByIndex = ['boolean', 'datetime', 'real', 'integer', 'string', 'variant'];
  const gridHost = exact(formTid + ';grdParams', root);
  const grid = ui.native(gridHost)?.getStore ? ui.native(gridHost) : ui.native(exact(formTid + ';grdParams;tbl', root))?.ownerGrid;
  if (locked(grid, ui.native(gridHost))) return null;
  const wrap = auth ? authTid + ';AuthenticationForm;' : formTid + ';';
  const owner = auth ?? root;
  const fields = auth ? { mode: 'pedAuthMode', ...spec.authFields } : spec.fields;
  const field = (name, suffix, raw = false) => {
    if (name === 'nameEditor' || name === 'typeEditor') {
      const kind = name === 'nameEditor' ? 'txt' : 'cbx';
      const pattern = new RegExp(';grdParams;tbl;celleditor(?:-\\d+)?;' + kind + '$');
      return ui.one(ui.all('[data-tid]', root).filter(el => pattern.test(tid(el))));
    }
    const selector = wrap + fields[name] + ';' + suffix;
    return raw ? ui.one([...owner.querySelectorAll('[data-tid=' + JSON.stringify(selector) + ']')]) : exact(selector, owner);
  };
  const cmpFor = (name, variable) => ui.native(field(name, variable ? 'VariableControl' : 'ValueControl', true));
  const bindings = name => {
    const toggle = ui.native(field(name, 'SwitchButton', true));
    const combo = cmpFor(name, true);
    const variable = toggle?.pressed === true;
    const selected = variable ? combo?.getRawValue?.() : null;
    return { mode: variable ? 'variable' : 'direct', variable: selected || null,
      switch_available: Boolean(toggle && ui.visible(toggle.el?.dom) && !toggle.disabled) };
  };
  const available = name => {
    const cmp = cmpFor(name, true);
    const rows = completeRows(cmp?.getStore?.(), 500);
    return rows ? rows.map(record => record.get(cmp.displayField || 'field2')).filter(name => typeof name === 'string') : [];
  };
  const direct = name => {
    const raw = cmpFor(name, false)?.getValue?.();
    if (raw === undefined) return undefined;
    if (enums[name]) return enums[name][raw] ?? (enums[name].includes(raw) ? raw : undefined);
    return name === 'timeout_ms' ? raw ?? 0 : raw ?? '';
  };
  const rawMatches = (name, expected) => bindings(name).mode === 'direct' && direct(name) === expected;
  const redactedBinding = name => {
    const binding = bindings(name);
    return { ...binding, variable: binding.variable === null ? null : redact(binding.variable) };
  };
  const version = value => {
    const signature = JSON.stringify(value);
    if (!versions.has(signature)) versions.set(signature, versions.size);
    return versions.get(signature);
  };

  if (phase === 'wizControl' && command === 'option') {
    const cmp = cmpFor(name, flag), picker = cmp?.isExpanded && cmp.getPicker?.();
    if (!picker || !ui.visible(picker.el?.dom) || overlay.foreignDialogs.length || overlay.blockingMasks.length ||
      overlay.menus.some(menu => menu !== picker.el.dom && !picker.el.dom.contains(menu))) return null;
    const records = completeRows(cmp.getStore(), 500);
    const record = records && ui.one(records.filter(record => flag
      ? record.get(cmp.displayField || 'field2') === argument
      : record.get(cmp.valueField) === (name === 'typeEditor' ? typesByIndex.indexOf(argument) + 1 : enums[name]?.indexOf(argument))));
    const row = record && picker.getNode?.(record);
    return row && picker.el.dom.contains(row) && hit(row);
  }
  if (!clean) return null;
  if (phase === 'wizExampleRefreshed') return !auth && !action(within(root, 'btnExampleURLRefresh'));
  if (phase === 'wizSubmitted') return ui.text(btn('btnDone')) === 'Всё равно продолжить' && errorTip().includes('Не указан URL сервиса') && 'empty';
  if (phase === 'wizControl') {
    if (command === 'btnClose') { armClose(); return action(btn('btnClose')); }
    if (command === 'btnDone') return action(btn('btnDone'), 'Готово');
    if (command === 'acceptEmpty' && errorTip().includes('Не указан URL сервиса')) return action(btn('btnDone'), 'Всё равно продолжить');
    if (command === 'authOpen' && !auth) return hit(exact(formTid + ';txtAuth;trg_triggerAuthSettings', root));
    if (auth && ['authOK', 'authCancel'].includes(command)) return action(within(auth, command === 'authOK' ? 'btnOK' : 'btnCancel'));
    if (command === 'switch') return action(field(name, 'SwitchButton'));
    if (command === 'check' || command === 'picker') {
      const el = field(name, argument === true ? 'VariableControl' : 'ValueControl');
      return el && hit(exact(tid(el) + (command === 'check' ? ';DisplayEl' : ';trg_picker'), el));
    }
    if (['btnAdd', 'btnGetURLParam', 'btnExampleURLRefresh'].includes(command))
      return action(within(root, command));
  }
  if (phase === 'wizInput') {
    const cmp = cmpFor(command), input = cmp?.inputEl?.dom;
    return input?.id && !cmp.disabled && !cmp.readOnly && hit(input) && '#' + CSS.escape(input.id);
  }
  if (phase === 'wizFieldMatches') return { matches: rawMatches(command, name),
    kind: enums[command] ? 'choice' : command === 'skip_cert_verify' ? 'check' : 'input' };
  if (phase === 'wizFieldVerified') return rawMatches(command, name);
  if (phase === 'wizSecretEdited') {
    const current = direct(command);
    return auth && current !== undefined && bindings(command).mode === 'direct' && Boolean(current) === name;
  }
  if (phase === 'wizBinding') return bindings(value);
  if (phase === 'wizBindingMatches') {
    const current = bindings(command);
    return current.mode === name.mode && (name.mode === 'direct' || current.variable === name.variable);
  }
  const sources = () => Object.fromEntries(Object.keys(fields).filter(name => name !== 'mode').map(name => [name, redactedBinding(name)]));
  const variables = () => Object.fromEntries(Object.keys(fields).filter(name => name !== 'mode').map(name => [name, available(name).map(redact)]));
  const privateBindings = () => Object.keys(fields).filter(name => name !== 'mode').map(name => [name, bindings(name)]);
  if (phase === 'wizAuth' && auth) {
    const mode = direct('mode');
    if (!mode) return null;
    const configured = name => Boolean(bindings(name).variable || direct(name));
    const authState = { auth_mode: mode, secret_applied: false,
      username_set: ['basic', 'user_password'].includes(mode) && configured('username'),
      client_cert_configured: mode === 'client_cert_files' && configured('cert_path') && configured('key_path') };
    return { auth: authState, bindings: sources(), available: variables(), version: version(['auth', mode,
      direct('username'), direct('cert_path'), direct('key_path'), privateBindings()]),
      secretVersion: version(['secret', mode, direct('password'), direct('token'), direct('key_password')]) };
  }
  if (phase === 'wizReplaceMode') return direct('url_param_mode') === 'replace';
  if (phase === 'wizExtract' || phase === 'wizExtractDone') {
    const el = within(root, 'btnGetURLParam'), enabled = action(el);
    if (phase === 'wizExtractDone') return Boolean(el && !enabled);
    return direct('url_param_mode') !== 'replace' && bindings('url_param_mode').mode === 'direct' ? 'unavailable'
      : enabled ? 'ready' : el ? 'disabled' : null;
  }
  if (auth) return null;
  const records = completeRows(grid?.getStore?.(), 200);
  const columns = grid?.getColumnManager?.()?.getColumns?.() ?? [];
  const keyOf = name => columns.find(column =>
    column.getItemId?.() === name || tid(column.el?.dom)?.endsWith(';' + name))?.dataIndex;
  const nameKey = keyOf('colName'), typeKey = keyOf('colDataType');
  const params = records && nameKey && typeKey && records.map(record => ({
    name: record.get(nameKey), type: typesByIndex[record.get(typeKey) - 1],
  }));
  if (!Array.isArray(params) || params.some(row => typeof row.name !== 'string' || !row.type)) return null;
  if (phase === 'wizSettings') {
    const values = Object.fromEntries(Object.keys(spec.fields).map(name => [name, direct(name)]));
    const example = ui.native(exact(formTid + ';txtExampleURL', root))?.getValue?.();
    if (example === undefined || Object.entries(values).some(([name, value]) => value === undefined &&
      name !== 'request_content_type' && bindings(name).mode === 'direct')) return null;
    const settings = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)
      .map(([name, value]) => [name, typeof value === 'string' ? redact(value) : value]));
    settings.url_parameters = params.map(row => ({ ...row, name: redact(row.name) }));
    return { settings, example_url: redact(example), bindings: sources(), available: variables(),
      version: version(['settings', values, params, example, privateBindings()]) };
  }
  if (phase === 'wizParams') return params.map(row => ({ ...row, name: redact(row.name) }));
  if (phase === 'wizParamCount') return params.length === value;
  if (phase === 'wizParamName') return params.some(row => row.name === value);
  if (phase === 'wizParamAt') return params[command]?.name === name;
  if (phase === 'wizParamType') return params[command]?.type === name;
  if (phase === 'wizControl') {
    const record = records[command === 'paramRow' ? name : argument];
    const render = grid.getView?.(), row = record && render?.getNode(record);
    if (!row || !root.contains(row) || render.getRecord(row) !== record) return null;
    if (command === 'paramRow') return hit(row);
    if (command === 'paramCell') return action(within(row, name + '_' + record.get(nameKey))) ??
      hit(within(row, name + '_' + record.get(nameKey)));
    if (command === 'paramAction') {
      const selected = grid.getSelectionModel?.().getSelection?.() ?? ext.GetSelectedGridRecords?.(grid);
      return selected?.length === 1 && selected[0] === record && action(within(gridHost ?? root, name));
    }
  }
  return null;
}
