// Runs in the observed Studio tab. The controller supplies only the draft name.
export function readPackageVariablePage(name) {
  const app = globalThis.bg?.app
  const controller = app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller
  const pkg = controller?.Node?.data?.node?.ParentNode
  const root = controller?.FController?.FView?.el?.dom
  if (!root?.isConnected || !app?.PackageTreeNode || !(pkg instanceof app.PackageTreeNode) ||
    pkg.ReadOnly !== false || pkg.PackageFileName) return null

  const visible = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible"
  const suffix = `;cnrNaviMode;b.s_Сервер>Пакеты>${name}`
  const crumbs = [...document.querySelectorAll(`[data-tid$=${JSON.stringify(suffix)}]`)].filter(visible)
  if (crumbs.length !== 1) return null
  const crumb = globalThis.Ext?.getCmp?.(crumbs[0].id)
  if (crumb?.el?.dom !== crumbs[0] || crumb?._node?.data?.node !== pkg) return null

  const grids = [...root.querySelectorAll('[data-tid$=";PackageVariablesForm;grdPackageVariables"]')].filter(visible)
  if (grids.length !== 1) return null
  const grid = globalThis.Ext?.getCmp?.(grids[0].id)
  const store = grid?.el?.dom === grids[0] ? grid.getStore?.() : null
  if (store?.isLoading?.() !== false || store.isFiltered?.() !== false || store.isBufferedStore) return null

  const items = store.getData?.()?.items
  if (!Array.isArray(items) || items.length !== store.getCount?.() || items.length !== store.getTotalCount?.()) return null
  const rows = []
  for (const { data } of items) {
    if (typeof data?.Name !== "string" || !data.Name || !Number.isSafeInteger(data.DataType) ||
      !(data.Value === null || typeof data.Value === "string" || typeof data.Value === "boolean" ||
        Number.isFinite(data.Value))) return null
    rows.push({ Name: data.Name, DataType: data.DataType, Value: data.Value })
  }
  return rows
}
