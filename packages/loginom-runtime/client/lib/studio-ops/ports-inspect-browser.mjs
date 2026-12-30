export function portsInspectSurface(rt, {step, point, node_id, port_suffix, operationId, source}) {
  const {need, requireSession, exact, one, all, visible, native} = rt;
  if (step === 'release') {
    const prep = globalThis.__loginomDockPreparationV1;
    const receipt = prep?.document === document ? prep.receipts.get(source) : null;
    if (receipt?.portsInspection?.operationId === operationId) delete receipt.portsInspection;
    return true;
  }
  const {prefix, model, app, prep, prepare} = requireSession({writable: false});
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const canvas = one(exact(prefix + ';ModelForm;cmpDiagram'), 'active scenario canvas');
  need(model instanceof app.ModelForm && canvas && graph?.container === canvas,
    'The prepared canvas is unavailable');
  const overlays = rt.classifyOverlays({prep});
  need(!overlays.foreignDialogs.length && !overlays.blockingMasks.length && !exact(prefix + ';WizrdMCF').length,
    'A Studio dialog or mask covers the canvas');
  const shown = el => !el.closest('.x-hidden-offsets,.x-hide-offsets,[aria-hidden="true"]');
  const mn = exact('mn').filter(shown);
  const menus = [...new Set([...overlays.menus.filter(shown), ...mn])];
  if (['observe', 'point', 'tooltip'].includes(step))
    need(!menus.length, 'Close the existing Studio menu before inspecting ports');
  need(!graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph, 'The canvas is busy');

  const nodes = diagram.FNodes?.FCollection;
  need(Array.isArray(nodes), 'The native node inventory is unavailable');
  const node = one(nodes.filter(node => node.FGuid === node_id), 'native node ID');
  const drawing = cell => cell && graph.view.getState(cell)?.shape?.node;
  const nodeDrawing = drawing(node?.FCell);
  const nodeTid = nodeDrawing?.getAttribute('data-tid');
  need(visible(nodeDrawing) && canvas.contains(nodeDrawing) && nodeTid?.startsWith(prefix + ';Graph;'),
    'The native node has no visible drawing in the prepared scenario');
  need(Array.isArray(node.FPorts) && node.FPorts.every(group => Array.isArray(group.FCollection)),
    'The node’s native port inventory is unavailable');

  const idPattern = /^[A-Za-z0-9_.:{}-]{1,128}$/;
  const suffixPattern = /^(Input|Output)_[A-Za-z][A-Za-z0-9_]*(?:-[0-9]+)?$/;
  const frame = one(all('rect[stroke]', nodeDrawing).filter(el =>
    Number(el.getAttribute('width') ?? el.getBoundingClientRect().width) >= 40), 'node frame');
  const frameBox = frame?.getBoundingClientRect();
  const strokeValue = frame?.getAttribute('stroke')?.toLowerCase();
  const stroke = /^#[a-f0-9]{6}$/.test(strokeValue) ? strokeValue : null;
  const frameStatus = {'#9a9faf': 'inactive', '#39b54a': 'active', '#ff0000': 'error'}[stroke] ?? null;
  const nodeFrame = {stroke, selected: stroke === '#71b1e4' ? true : frameStatus ? false : null, status: frameStatus};
  const nativePorts = new Set([
    ...node.FPorts.flatMap(group => group.FCollection),
    ...[node.FOrderInputPort, node.FOrderOutputPort].filter(Boolean),
  ]);
  const readPort = port => {
    const shape = drawing(port.FCell);
    if (!canvas.contains(shape ?? null) || !visible(shape)) return null;
    need(port.parent === node && port.FCell.parent === node.FCell && [0, 1].includes(port.FType)
      && shape.tagName.toLowerCase() === 'g' && shape.parentElement === nodeDrawing.parentElement,
    'The visible port does not match the native node');
    const direction = port.FType === 0 ? 'input' : 'output';
    const directionTag = port.FType === 0 ? 'Input' : 'Output';
    const tag = shape.getAttribute('data-tid');
    const suffix = tag?.startsWith(nodeTid + ';') ? tag.slice(nodeTid.length + 1) : null;
    need(tag === null || (suffix?.startsWith(directionTag + '_') && suffix.length <= 80 && suffixPattern.test(suffix)),
      'The visible port tag does not match its native node and direction');
    const ordinary = /^\w+_(DataTree|Data|Var|Connection)-[0-9]+$/.exec(suffix)?.[1];
    const spec = {Data: ['table', 1], Var: ['variables', 3], Connection: ['connection', 6]}[ordinary];
    const tree = ordinary === 'DataTree' && Number.isInteger(port.FSubType)
      && ![0, 1, 3, 4, 6, 9, 10].includes(port.FSubType);
    const kind = port.FSubType === 10 ? 'add'
      : [4, 9].includes(port.FSubType) ? 'service'
      : tree ? 'tree' : spec && spec[1] === port.FSubType ? spec[0] : 'unknown';
    const images = all('image', shape);
    const image = images.length === 1 ? images[0] : null;
    const href = image?.getAttribute('href') ?? image?.getAttribute('xlink:href') ?? '';
    const path = href.startsWith(location.origin + '/') ? href.slice(location.origin.length) : href;
    const icon = /^\/(?!\/)(?:[^?#]*\/)?bg\/app\/css\/images\/ports\/([a-z0-9_]{1,96}\.svg)(?:[?#].*)?$/.exec(path)?.[1] ?? null;
    const markers = /^(optional_)?(input|output)_(table|variable|datatree|connection)_(error|warning|inactive|active)(_no_automapping)?\.svg$/.exec(icon);
    const iconKind = {table: 'table', variable: 'variables', datatree: 'tree', connection: 'connection'}[markers?.[3]];
    const known = markers && markers[2] === direction && iconKind === kind && (direction === 'input' || !markers[1]);
    const inactiveSpecial = (kind === 'add' && icon === 'add_inactive.svg')
      || (port.FSubType === 9 && icon === 'orderport_inactive.svg');
    const status = known ? markers[4] : inactiveSpecial ? 'inactive' : null;
    const size = (width, height) => Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      ? {width, height} : null;
    const box = image?.getBoundingClientRect();
    const center = box && frameBox ? (box.x + box.width / 2) - (frameBox.x + frameBox.width / 2) : 0;
    const info = {
      suffix, port_id: typeof port.FGuid === 'string' && idPattern.test(port.FGuid) ? port.FGuid : null, direction, kind,
      side: center < 0 ? 'left' : center > 0 ? 'right' : null,
      icon, status, optional: known && direction === 'input' ? Boolean(markers[1]) : null,
      no_automapping: known ? Boolean(markers[5]) : null,
      svg_size: image ? size(Number(image.getAttribute('width')), Number(image.getAttribute('height'))) : null,
      rendered_size: box ? size(box.width, box.height) : null,
    };
    return {port, shape, box, info, ordinary: Boolean(known)};
  };
  const targetPoint = ({port, shape, box}) => {
    const bounds = canvas.getBoundingClientRect();
    for (const fx of [0.5, 0.2, 0.8]) {
      for (const fy of [0.5, 0.2, 0.8]) {
        const x = box.x + box.width * fx;
        const y = box.y + box.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (hit && shape.contains(hit) && graph.getCellAt?.(x - bounds.x + (canvas.scrollLeft ?? 0),
          y - bounds.y + (canvas.scrollTop ?? 0)) === port.FCell) return {x, y};
      }
    }
    throw Error('The exact port is outside the viewport or covered. Expose its socket on the canvas');
  };
  const confirmTarget = target => {
    need(target?.ordinary && target.info.port_id && target.info.suffix === port_suffix,
    'The suffix does not identify a confirmed ordinary port. Read the visible ports first and choose an ordinary socket');
  };
  if (step === 'observe') {
    const entries = [...nativePorts].map(readPort).filter(Boolean);
    need(entries.length <= 128, 'The node has too many visible ports for this inspection');
    const snapshot = {node_frame: nodeFrame, ports: entries.map(entry => entry.info)};
    if (!port_suffix) return snapshot;
    const target = one(entries.filter(entry => entry.info.suffix === port_suffix), 'visible port suffix');
    confirmTarget(target);
    const point = targetPoint(target);
    prepare.portsInspection = {
      operationId, model, canvas, node, nodeCell: node.FCell, graph, port: target.port,
      portCell: target.port.FCell, portId: target.info.port_id, priorTips: new Set(all('.x-tip').filter(shown)),
    };
    return {...snapshot, target: target.info, point};
  }

  const bound = prepare.portsInspection;
  need(bound?.operationId === operationId && bound.model === model && bound.graph === graph && bound.canvas === canvas
    && bound.node === node && bound.nodeCell === node.FCell && nativePorts.has(bound.port)
    && bound.portCell === bound.port.FCell && bound.portId === bound.port.FGuid,
  'The original native port or scenario changed');
  const target = readPort(bound.port);
  confirmTarget(target);
  if (step === 'point') return targetPoint(target);
  if (step === 'tooltip') {
    const current = targetPoint(target);
    need(current.x === point.x && current.y === point.y, 'The input moved after hover');
    const tips = all('.x-tip').filter(shown);
    if (tips.length !== 1 || bound.priorTips.has(tips[0])) return null;
    const text = tips[0].innerText ?? rt.text(tips[0]);
    const optional = /(?:^|[^а-яё])необязательный порт/i.test(text);
    const required = /(?:^|[^а-яё])обязательный порт/i.test(text);
    return optional === required ? null : optional ? 'optional' : 'required';
  }

  if (!menus.length) return step === 'menu' || step === 'left_menu' ? null : true;
  const menu = model.FPortContextMenu;
  const dom = one(mn, 'visible port menu');
  need(menu && menus.length === 1 && dom && menus[0] === dom && native(dom) === menu
    && model.FCurrentPortMenu === bound.port, 'A foreign or ambiguous Studio menu is open');
  if (step === 'left_menu') return true;
  if (step === 'closed') return false;
  if (step === 'hide') {
    need(typeof menu.hide === 'function', 'The inspected port menu cannot be dismissed through its native control');
    menu.hide();
    return true;
  }
  const items = all('[data-tid]', dom).filter(el => shown(el) && el.offsetParent !== null)
    .map(el => {
      const id = /^mn;(mni[A-Za-z0-9_]{1,61})$/.exec(el.getAttribute('data-tid'))?.[1];
      return id ? {
        id, enabled: !el.disabled && native(el)?.disabled !== true
          && !el.closest('.x-menu-item-disabled,.x-item-disabled,[aria-disabled="true"]'),
        main: el.matches('.bg-menuitem-main') || all('.bg-menuitem-main', el).length > 0,
      } : null;
    }).filter(Boolean);
  need(items.length <= 40 && new Set(items.map(item => item.id)).size === items.length, 'Ambiguous port menu items');
  return items.length ? items : null;
}
