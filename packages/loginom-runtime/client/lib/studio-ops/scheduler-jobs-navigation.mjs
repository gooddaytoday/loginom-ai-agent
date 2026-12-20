export function schedulerDestination(ui, {card, app, overlays, target, request}) {
  const {need, visible, native, one, all} = ui;
  if (!overlays.dialogs.length && overlays.hasBlockingOverlay) return null;
  need(!overlays.hasBlockingOverlay, 'Studio declined navigation or displayed a foreign dialog');
  const model = card?.Controller?.FController;
  const path = target.package_path;
  if (request.command === 'show_file') {
    const sender = model?.FFileSenderManager;
    if (model?.constructor?.name !== 'FileStorageForm' || sender?.constructor?.name !== 'FileSenderManager') return null;
    const directory = path.slice(0, path.lastIndexOf('/') + 1);
    if (sender.CurrentDirectory !== directory) return null;
    const grid = one(all('[data-tid]', model.FView.el.dom).filter(el =>
      el.getAttribute('data-tid').endsWith(';FileStorageForm;pnlFileStorage;tbl')), 'destination Files grid');
    const cmp = native(grid);
    const store = cmp?.getStore?.();
    const picked = cmp?.getSelectionModel?.().getSelection?.();
    if (store?.$className !== 'bg.filedialog.FileStore' || store.isLoading?.() !== false || picked?.length !== 1)
      return null;
    const record = picked[0];
    const view = cmp.getView?.();
    const row = view?.getNode?.(record);
    const name = path.slice(directory.length);
    if (record.data?.FilePath !== path || record.data?.FileName !== name ||
        record.data?.id !== path || view?.getRecord?.(row) !== record || !visible(row)) return null;
    return {package_path: path, directory};
  }

  if (!(model instanceof app.ModelForm)) return null;
  const diagram = model.FDiagram;
  const graph = diagram?.FmxGraph;
  if (!visible(graph?.container) || !graph.container.getAttribute('data-tid')?.endsWith(';ModelForm;cmpDiagram'))
    return null;
  let tree = card.Controller.Node?.data?.node;
  const workflow = tree instanceof app.WorkFlowTreeNode ? tree : null;
  for (let depth = 0; tree && !(tree instanceof app.PackageTreeNode) && depth < 32; depth++) tree = tree.ParentNode;
  if (!(tree instanceof app.PackageTreeNode) || !workflow) return null;
  const observed = '/' + String(tree.PackageFileName ?? '').replaceAll('\\', '/').replace(/^\/+/, '');
  if (path !== observed) return null;
  if (request.command === 'open_package') return {package_path: observed};

  const guid = value => String(value ?? '').replace(/[{}]/g, '').toLowerCase();
  const nodes = diagram.FNodes?.FCollection;
  if (!Array.isArray(nodes) || !target.node_guid) return null;
  const hits = nodes.filter(node => guid(node.FGuid) === guid(target.node_guid));
  const [node] = hits;
  const cells = graph.getSelectionCells?.();
  if (hits.length !== 1 || cells?.length !== 1 || cells[0] !== node.FCell ||
      !visible(graph.view?.getState?.(node.FCell)?.shape?.node)) return null;
  return {package_path: observed, node_guid: target.node_guid};
}
