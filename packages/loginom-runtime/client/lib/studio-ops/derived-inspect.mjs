import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'studio.derived.inspect';
const id = STUDIO_ID_SCHEMA;
const identity = { document_id: id, workflow_id: id };
const maxNodes = 32;
const nullableId = { oneOf: [id, { const: null }] };
const observedBoolean = { enum: [true, false, null] };
const entry = studioObjectSchema({
  node_id: id,
  global_node_id: nullableId,
  label: { oneOf: [{ type: 'string', maxLength: 256 }, { const: null }] },
  kind: { enum: ['derived', 'execute', 'loop', 'reference', 'other', 'unknown'] },
  vendor_id: nullableId,
  vendor_modified: observedBoolean,
  status_visible: observedBoolean,
  status_svg_visible: observedBoolean,
  inheritance_info_visible: observedBoolean,
  reference_info_visible: observedBoolean,
  canvas_base_node_id: nullableId,
  inheritance_line_visible: observedBoolean,
});

export const derivedInspectOp = {
  mutates_package: false,
  tool: {
    name: 'dock_derived_inspect',
    description: 'Read derived instance state and provenance on the active prepared Studio scenario. The snapshot leaves the current selection and package untouched. See references/studio/derived-inspect.md.',
    inputSchema: studioObjectSchema({
      operation_id: { ...id, description: 'Unique ID for this snapshot. Use a new ID to read the current state again.' },
      document_id: { ...id, description: 'Document ID from the current successful dock_prepare.' },
      workflow_id: { ...id, description: 'Workflow ID from the current successful dock_prepare.' },
      node_ids: {
        type: 'array', minItems: 1, maxItems: maxNodes, uniqueItems: true,
        description: 'Exact node IDs from the active scenario. Results follow this order.',
        items: { ...id, description: 'Graph node ID (node_id), including braces or case as returned by Dock.' },
      },
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 15_000,
    output_schema: studioObjectSchema({
      ...identity,
      selected_node_ids: { oneOf: [{ type: 'array', items: id, uniqueItems: true }, { const: null }] },
      derive_enabled: observedBoolean,
      show_derived_nodes: observedBoolean,
      nodes: { type: 'array', minItems: 1, maxItems: maxNodes, items: entry },
      package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    if (new Set(request.node_ids).size !== request.node_ids.length) {
      throw Error('Use each exact node_id only once in node_ids.');
    }
    try {
      return prepareStudioScenario(request, context, { writable: false });
    } catch (error) {
      throw Error(error.message + '. Prepare the intended scenario and use its current document_id and workflow_id.');
    }
  },
  browserCode: task => makeStudioBrowserCode(runDerivedInspect, task, inspectSurface, makeStudioReceipt, actionKey, id.pattern),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    if (Object.keys(identity).some(key => outcome.output[key] !== parameters[key])
      || JSON.stringify(outcome.output.nodes.map(node => node.node_id)) !== JSON.stringify(parameters.node_ids)) {
      throw Error('The derived snapshot does not match the requested scenario and node IDs');
    }
  },
  uncertainCode: 'DERIVED_INSPECT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id before requesting another derived snapshot.',
};

async function runDerivedInspect(page, task, runtime, poll, evaluate, surface, receipt, actionKey, idPattern) {
  try {
    const snapshot = await poll(page, task.deadline, () => evaluate(page, task, runtime, surface, {
      idPattern, nodeIds: task.parameters.node_ids,
    }), { label: 'an unobstructed derived snapshot on the active scenario' });
    const { document_id, workflow_id } = task.parameters;
    return receipt(task, { actionKey, status: 'SUCCEEDED', output: { document_id, workflow_id, ...snapshot } });
  } catch (error) {
    const reason = String(error?.message ?? error).split('\n')[0].slice(0, 360);
    return receipt(task, {
      actionKey, status: 'NOT_APPLIED', code: 'DERIVED_INSPECT_UNAVAILABLE',
      message: reason + '. Check the active prepared scenario and its current node IDs before retrying.',
    });
  }
}

async function inspectSurface(rt, { idPattern, nodeIds }) {
  const { need, requireSession, exact, one, visible, native, classifyOverlays } = rt;
  const session = requireSession({ writable: false, allowNested: true });
  const { prefix, model, app, prep } = session;
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const root = one(exact(prefix + ';ModelForm;cmpDiagram'), 'active scenario canvas');
  need(model instanceof app.ModelForm && root && graph?.container === root, 'The prepared canvas is unavailable');

  const unobstructed = () => {
    const overlay = classifyOverlays({ prep });
    need(!overlay.foreignDialogs.length && !overlay.menus.length && !exact(prefix + ';WizrdMCF').length,
      'Close any open dialog, menu or wizard to read the canvas');
    return !overlay.blockingMasks.length;
  };
  if (!unobstructed()) return null;

  const settled = () => !graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
    && !graph.model?.updateLevel && !(model.FSynchronizeCount > 0)
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph;
  need(settled(), 'Finish the current canvas action');
  const nodes = diagram.FNodes?.FCollection;
  need(Array.isArray(nodes), 'The native node inventory is unavailable');
  const validId = new RegExp(idPattern);
  const readId = value => typeof value === 'string' && validId.test(value) ? value : null;
  const observed = value => typeof value === 'boolean' ? value : null;
  const targets = nodeIds.map(id => {
    const matches = nodes.filter(node => node.FGuid === id);
    need(matches.length > 0, 'Node ID is absent from the active scenario: ' + id);
    need(matches.length === 1, 'Node ID is ambiguous in the active scenario: ' + id);
    return matches[0];
  });
  const types = globalThis.mx?.node;
  const isType = (node, name) => typeof types?.[name] === 'function'
    ? node instanceof types[name] : node.constructor?.name === name;
  const kindOf = node => {
    if (isType(node, 'LoopNode')) return 'loop';
    if (isType(node, 'ExecuteNode')) return 'execute';
    if (isType(node, 'ReferenceNode') || isType(node, 'ConnectionReference')) return 'reference';
    if (isType(node, 'GenericInheritedNode') || isType(node, 'InheritedNode')) return 'derived';
    return isType(node, 'GenericNode') || isType(node, 'Node') ? 'other' : 'unknown';
  };
  const renderedLabel = node => {
    const cell = node.FLabel?.FCell;
    const label = cell && graph.view?.getState(cell)?.text?.node;
    const content = label && root.contains(label) && visible(label) ? label.textContent?.trim() : null;
    return content && content.length <= 256 ? content : null;
  };
  const readNode = async node => {
    const kind = kindOf(node);
    const data = (await node.GetData?.()) ?? node.data;
    const vendor_modified = kind === 'derived' ? observed(await data?.VendorModified) : null;
    const vendor = kind === 'derived' ? await data?.Vendor : null;
    const vendorId = vendor ? await readVendorId(vendor) : null;
    return {
      node_id: node.FGuid,
      global_node_id: readId(await data?.GlobalNodeID),
      kind,
      vendor_id: vendorId?.replace(/^\{(.*)\}$/, '$1').toLowerCase() || null,
      vendor_modified,
    };
  };
  const snapshots = await Promise.all(targets.map(readNode));
  const current = requireSession({ writable: false, allowNested: true });
  need(current.active === session.active && current.model === model && model.FDiagram === diagram
    && diagram.FmxGraph === graph && one(exact(prefix + ';ModelForm;cmpDiagram'), 'active scenario canvas') === root
    && diagram.FNodes?.FCollection === nodes && targets.every((node, i) => {
      const matches = nodes.filter(item => item.FGuid === nodeIds[i]);
      return matches.length === 1 && matches[0] === node;
    }) && settled() && unobstructed(), 'The active canvas changed during the read');
  const selection = graph.getSelectionCells?.();
  const selected_node_ids = Array.isArray(selection) ? [...new Set(nodes
    .filter(node => selection.includes(node.FCell) || selection.includes(node.FLabel?.FCell))
    .map(node => readId(node.FGuid)).filter(Boolean))] : null;
  const scope = current.card?.el?.dom;
  const button = name => {
    if (!scope?.contains(root)) return {};
    const tid = prefix + ';ModelForm;' + name;
    const shown = exact(tid, scope);
    if (shown.length > 1) return {};
    if (shown.length === 1) {
      const [element] = shown;
      return { element, control: native(element) };
    }
    // Toolbar overflow can hide the original button without changing its native state.
    const hidden = scope.querySelectorAll(`[data-tid=${JSON.stringify(tid)}]`);
    return { control: hidden.length === 1 ? native(hidden[0]) : null };
  };
  const { element: derive, control: deriveControl } = button('btnDeriveModelNode');
  const { control: show } = button('btnShowDerivedNodes');
  const disabled = derive?.disabled || derive?.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
  const disabledState = observed(deriveControl?.disabled);
  const derive_enabled = disabled ? false : disabledState === null ? null : !disabledState;
  const visual = readCanvasProvenance();
  return {
    selected_node_ids,
    derive_enabled,
    show_derived_nodes: observed(show?.pressed),
    nodes: snapshots.map((snapshot, i) => ({
      ...snapshot,
      label: renderedLabel(targets[i]),
      ...visual(targets[i]),
    })),
  };

  async function readVendorId(vendor) {
    const unit = model.FModelUnit;
    return await optionalVendorId(async () => {
      const item = await unit?.GetReferringVendorItem?.(vendor);
      return item?.VendorGuid;
    }) ?? await optionalVendorId(() => vendor.Guid)
      ?? await optionalVendorId(() => vendor.VendorGuid);
  }

  async function optionalVendorId(read) {
    try {
      return readId(await read());
    } catch {
      // External definitions may lack a local entry or reject proxy property reads.
      return null;
    }
  }

  function readCanvasProvenance() {
    const graphPrefix = prefix + ';Graph;';
    const drawing = cell => cell && graph.view?.getState(cell)?.shape?.node;
    const tid = el => el?.getAttribute('data-tid');
    const keyOf = node => {
      const shape = drawing(node.FCell);
      const key = tid(shape);
      return shape && root.contains(shape) && key?.startsWith(graphPrefix) ? key : null;
    };
    const owners = new Map(nodes.map(node => [node.FCell, node]));
    const keys = nodes.map(keyOf);
    const lineShapes = rt.all('[data-tid]', root).filter(el => {
      const key = tid(el);
      return key?.startsWith(graphPrefix) && key.includes('|Inheritance|') && key.endsWith('|Inheritance');
    });
    const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
    const isInheritance = link => (typeof InheritanceLink === 'function'
      ? link instanceof InheritanceLink : link.constructor?.name === 'InheritanceLink')
      && link.FSourcePort?.constructor?.name === 'InheritancePort'
      && link.FTargetPort?.constructor?.name === 'InheritancePort';
    const links = Array.isArray(diagram.FLinks?.FCollection) ? diagram.FLinks.FCollection.filter(isInheritance) : [];
    const sourceOf = node => {
      if (owners.size !== nodes.length || !node.FCell || owners.get(node.FCell) !== node) return null;
      const matches = links.filter(link => link.FTargetPort.FNode === node);
      if (matches.length !== 1) return null;
      const [link] = matches;
      const base = link.FSourcePort.FNode;
      if (!base?.FCell || owners.get(base.FCell) !== base
        || base.FInheritanceOutputPort !== link.FSourcePort || node.FInheritanceInputPort !== link.FTargetPort) return null;
      const from = link.FSourcePort.FCell;
      const to = link.FTargetPort.FCell;
      return from && to && link.FCell?.source === from && link.FCell?.target === to ? { base, link } : null;
    };

    return node => {
      const key = keyOf(node);
      const verifiedKey = key && visible(drawing(node.FCell)) && keys.filter(candidate => candidate === key).length === 1;
      const marker = suffix => verifiedKey ? exact(key + ';' + suffix, root) : null;
      const isShown = matches => matches && matches.length <= 1 ? matches.length === 1 : null;
      const status = marker('Status');
      const status_visible = isShown(status);
      const statusHrefs = status_visible === true
        ? [status[0], ...status[0].querySelectorAll('image')].filter(visible)
          .map(el => el.getAttribute('href') ?? el.getAttribute('xlink:href')).filter(Boolean)
        : [];
      const status_svg_visible = statusHrefs.length
        ? statusHrefs.some(href => /(?:^|\/)status\.svg(?:[?#].*)?$/.test(href))
        : status_visible === false ? false : null;
      const source = sourceOf(node);
      const baseId = readId(source?.base.FGuid);
      const canvas_base_node_id = baseId && nodes.filter(node => node.FGuid === baseId).length === 1 ? baseId : null;
      const baseKey = source && keyOf(source.base);
      const linkShape = source && drawing(source.link.FCell);
      const candidates = verifiedKey ? lineShapes.filter(el =>
        tid(el).endsWith('|Inheritance|' + key.slice(graphPrefix.length) + '|Inheritance')) : null;
      const expectedLineTid = baseKey && verifiedKey && baseKey + '|Inheritance|' + key.slice(graphPrefix.length) + '|Inheritance';
      const inheritance_line_visible = candidates?.length === 0 ? false : candidates?.length === 1
        && linkShape && linkShape.contains(candidates[0]) && tid(candidates[0]) === expectedLineTid ? true : null;
      return {
        inheritance_info_visible: isShown(marker('InheritanceInfo')),
        reference_info_visible: isShown(marker('ReferenceInfo')),
        status_visible,
        status_svg_visible,
        canvas_base_node_id,
        inheritance_line_visible,
      };
    };
  }
}
