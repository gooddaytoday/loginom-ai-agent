// Serialized into the Studio page by both the fixture browser and the live observer.
export function readRenameGraph(model, active = true) {
  const app = window.bg?.app
  model ??= app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController
  if (!app?.ModelForm || !(model instanceof app.ModelForm)) return null
  const diagram = model.FDiagram
  const nodes = diagram?.FNodes?.FCollection
  const links = diagram?.FLinks?.FCollection
  const container = diagram?.FmxGraph?.container
  if (!container?.isConnected || !Array.isArray(nodes) || !Array.isArray(links)) return null
  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible"
  const show = selector => [...document.querySelectorAll(selector)].some(visible)
  const wizard = show('[data-tid$=";WizrdMCF"],[data-tid$=";WizrdMCF;btnClose"]')
  const editor = wizard ? "wizard" :
    active && visible(container) && !show('[aria-modal="true"],.x-window[role="dialog"],.x-message-box') ? "canvas" : "other"
  return {
    editor,
    nodes: nodes.map(node => ({
      id: node.FGuid,
      label: node.FLabel?.FRawValue,
      type: node.FIconCls,
      x: node.FCell?.geometry?.x,
      y: node.FCell?.geometry?.y,
      state: node.FState,
    })),
    links: links.map(link => ({
      id: link.FGuid,
      source: link.FSourcePort?.parent?.FGuid,
      sourcePort: link.FSourcePort?.FGuid,
      target: link.FTargetPort?.parent?.FGuid,
      targetPort: link.FTargetPort?.FGuid,
    })),
  }
}
