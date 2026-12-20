export async function statisticsManageSteps(rt, ctx, report) {
  const {state: {task, step, arg, view}, session, binding, root, views, reports, clear, ownedDialog, getName} = ctx;
  const {prepare, model} = session;
  const q = task.parameters;
  if (!step.startsWith('report_statistics_')) {
    if (step === 'report_open_reports_root' || step === 'report_show_choice' && arg?.name === null) return null;
    if (step === 'report_add_open') {
      const current = Object.entries(model.FViewDescList ?? {}).filter(([, desc]) =>
        desc.ViewerCard?.FView?.el?.dom?.classList.contains('bg-visualizers-card-selected'));
      if (current.length !== 1 || current[0][0] !== view) return null;
    }
    const result = await report(rt, ctx);
    if (step === 'report_inventory' && result?.rows) {
      return {...result, rows: result.rows.filter(row => row.report_id === binding.reportTarget.id)
        .map(row => ({...row, kind: 'statistics'}))};
    }
    return result;
  }

  if (reports && step === 'report_statistics_report_cancel') {
    const dialog = ownedDialog(/Вы действительно хотите удалить выделенное\?/i);
    return rt.hitPoint(rt.inside(dialog, 'msgbox;tlb;no'));
  }
  if (reports && step === 'report_statistics_report_state' && clear && binding.reportTarget) {
    const rows = Object.values(model.FReportCards ?? {});
    if (rows.some(row => row.FId == null || !Number.isInteger(row.FStatus))) return null;
    return {target: binding.reportTarget.id, rows: rows.map(row => ({id: row.FId, status: row.FStatus}))};
  }
  if (!views || binding.id !== task.operationId || model.FActiveViewGuid) return null;
  const port = model.FPortList?.[binding.port];
  const portRoot = port?.Panel?.el?.dom;
  const tag = el => el?.getAttribute('data-tid') ?? '';
  if (port?.Type !== 0 || !root.contains(portRoot) || tag(portRoot) !== tag(root) + ';cntPorts;' + binding.port) return null;
  const entries = Object.entries(model.FViewDescList ?? {});
  const ports = new Map(Object.entries(binding.ports).map(([name, guid]) => [model.FPortList?.[guid]?.Panel, name]));
  const cards = entries.map(([guid, desc]) => {
    const card = desc.ViewerCard;
    return {guid, port: ports.get(desc.PortPanel) ?? null, kind: desc.Vendor?.constructor?.name ?? null,
      name: card?.FDisplayName ?? null, status: card?.FStatus ?? null, element: card?.FView?.el?.dom, card};
  });
  const stat = card => card.kind === 'StatViewVendor';
  const matches = cards.filter(card => stat(card) && card.port === (q.target_output_port ?? q.output_port));
  const links = Array.isArray(model.FLinksList) || model.FLinksList && typeof model.FLinksList === 'object'
    ? Object.values(model.FLinksList).map(link => link?.ViewGuid ?? null) : null;
  const snapshot = () => cards.map(({element, card, status, ...identity}) => identity);
  const sameCards = (before, skip = []) => {
    const keep = before.filter(card => !skip.includes(card.guid));
    return keep.every(prior => {
      const current = cards.find(card => card.guid === prior.guid);
      return current && prior.port === current.port && prior.kind === current.kind && prior.name === current.name;
    });
  };
  const button = name => rt.inside(root, tag(root) + ';' + name);
  if (step === 'report_statistics_group_cancel') {
    return rt.hitPoint(rt.inside(ownedDialog(/Создание группы/i), 'msgbox;tlb;cancel'));
  }
  if (step === 'report_statistics_cut_error') {
    return rt.hitPoint(rt.inside(ownedDialog(/Не найден исходный модуль/i), 'msgbox;tlb;ok'));
  }
  if (step === 'report_statistics_confirm') {
    const pattern = arg.all ? /Удалить все визуализаторы\?/i : /Удалить выделенное\?/i;
    const dialog = ownedDialog(pattern);
    return rt.hitPoint(rt.inside(dialog, 'msgbox;tlb;' + (arg.apply ? 'yes' : 'no')));
  }
  if (!clear || !model.FCardsContextMenu) return null;
  if (step === 'report_statistics_inventory') {
    if (cards.some(card => typeof card.name !== 'string' || card.card.FId !== card.guid)) return null;
    return {cards: snapshot(), matches: matches.map(card => card.guid), links,
      copy: Boolean(rt.hitPoint(button('btnCopy'))), cut: Boolean(rt.hitPoint(button('btnCut'))),
      paste: Boolean(rt.hitPoint(button('btnPaste')))};
  }
  if (step === 'report_statistics_select_point') {
    const card = cards.find(card => card.guid === arg);
    return card?.card.FId === arg ? rt.hitPoint(getName(arg)) : null;
  }
  if (step === 'report_statistics_selected') {
    const selected = cards.filter(card => card.element?.classList.contains('bg-visualizers-card-selected'));
    return selected.length === arg.length && arg.every(id => selected.some(card => card.guid === id));
  }
  if (step === 'report_statistics_vendor') return rt.hitPoint(rt.inside(root,
    tag(root) + ';colVendors_Визуализаторы>Табличное_представление>Статистика;TreeText'));
  if (step === 'report_statistics_add') {
    const selected = model.Items?.pnlVendors?.getSelectionModel?.().getSelection();
    if (selected?.length !== 1 || selected[0].data?.text !== 'Статистика' || !selected[0].data.vendor) return null;
    return rt.hitPoint(rt.one(rt.all('[data-tid]', portRoot).filter(el => /;ViewerAddCard(?:-\d+)?$/.test(tag(el)))));
  }
  if (step === 'report_statistics_delta') {
    const {before, add = 0, remove = [], rename, requireLinks = false} = arg;
    if (cards.length !== before.cards.length + add - remove.length || !sameCards(before.cards,
      rename ? [rename.id] : remove)) return null;
    if (remove.some(id => cards.some(card => card.guid === id))) return null;
    if (rename) {
      const current = cards.find(card => card.guid === rename.id);
      const prior = before.cards.find(card => card.guid === rename.id);
      if (!current || current.port !== prior.port || current.kind !== prior.kind || current.name !== rename.name
        || rt.all('[data-tid]', current.element).some(el => tag(el).endsWith(';fldDisplayName'))) return null;
    }
    if (requireLinks && (!links || !before.links || links.includes(null) || before.links.includes(null)
      || arg.linksAbsent && links.some(id => remove.includes(id))
      || JSON.stringify(links.filter(id => !remove.includes(id)).sort())
        !== JSON.stringify(before.links.filter(id => !remove.includes(id)).sort()))) return null;
    const added = cards.filter(card => !before.cards.some(row => row.guid === card.guid));
    if (added.length !== add || added.some(card => card.port !== (q.target_output_port ?? q.output_port)
      || card.card.FId !== card.guid || !card.name || !arg.mixed && !stat(card))) return null;
    if (arg.kinds && JSON.stringify(added.map(card => card.kind).sort()) !== JSON.stringify([...arg.kinds].sort())) return null;
    if (arg.clonedFrom && before.links?.includes(arg.clonedFrom)) {
      if (!links || links.filter(id => id === added[0]?.guid).length !== before.links.filter(id => id === arg.clonedFrom).length) return null;
    }
    return {added: added.map(card => card.guid)};
  }

  if (step === 'report_statistics_cut_empty') {
    const clipboard = globalThis.bg?.viewers?.common?.ModelViewsClipboard;
    const buffer = clipboard?.GetBuffer?.();
    if (buffer?.Cut && buffer.Nodes?.length) {
      clipboard.SetBuffer(buffer);
      return false;
    }
    return Boolean(buffer && Array.isArray(buffer.Nodes) && Array.isArray(buffer.SourcePorts)
      && !buffer.Nodes.length && !buffer.SourcePorts.length);
  }
  if (step === 'report_statistics_clipboard' || step === 'report_statistics_paste_source') {
    const clipboard = globalThis.bg?.viewers?.common?.ModelViewsClipboard;
    if (typeof clipboard?.GetBuffer !== 'function' || typeof clipboard.SetBuffer !== 'function') return null;
    const buffer = clipboard.GetBuffer();
    if (buffer?.Cut) clipboard.SetBuffer(buffer);
    const nodes = buffer?.Nodes;
    const sourcePorts = buffer?.SourcePorts;
    if (!Array.isArray(nodes) || !Array.isArray(sourcePorts) || nodes.length !== sourcePorts.length) return null;
    const ids = await Promise.all(nodes.map(node => node?.get_Guid?.()));
    if (step === 'report_statistics_clipboard') {
      if (ids.length !== arg.ids.length || arg.ids.some(id => !ids.includes(id)) || Boolean(buffer.Cut) !== arg.cut) return null;
      const kinds = ids.map(id => cards.find(card => card.guid === id)?.kind);
      if (kinds.some(kind => !kind)) return null;
      prepare.statisticsClipboard = {ids, kinds, source: q.node_id, port: q.output_port, workflow: buffer.WorkFlow, cut: arg.cut};
      return {ids, cut: arg.cut};
    }
    const own = prepare.statisticsClipboard;
    if (!own || own.source !== q.node_id || own.port !== q.output_port || buffer.WorkFlow !== own.workflow
      || own.cut !== Boolean(buffer.Cut) || ids.length !== own.ids.length || ids.some((id, i) => id !== own.ids[i])) {
      return {refusal: 'STATISTICS_CLIPBOARD_CHANGED'};
    }
    if (own.cut && q.target_node_id !== q.node_id) return {refusal: 'STATISTICS_CUT_DESTINATION_UNAVAILABLE'};
    return {kinds: own.kinds, cut: own.cut};
  }
  return null;
}
