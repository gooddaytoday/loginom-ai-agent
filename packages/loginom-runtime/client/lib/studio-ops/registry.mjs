import {STORAGE_STUDIO_OPS} from './registry-storage.mjs';
import {PACKAGES_MODULES_STUDIO_OPS} from './registry-packages-modules.mjs';
import {SCENARIO_STUDIO_OPS} from './registry-scenario.mjs';
import {PREVIEW_STUDIO_OPS} from './registry-preview.mjs';
import {VISUALIZERS_TABLE_CUBE_STUDIO_OPS} from './registry-visualizers-table-cube.mjs';
import {VISUALIZERS_CHARTS_ML_STUDIO_OPS} from './registry-visualizers-charts-ml.mjs';
import {VARIABLES_STUDIO_OPS} from './registry-variables.mjs';
import {CONNECTIONS_DB_STUDIO_OPS} from './registry-connections-db.mjs';
import {CONNECTIONS_SERVICES_STUDIO_OPS} from './registry-connections-services.mjs';
import {SCHEDULER_STUDIO_OPS} from './registry-scheduler.mjs';
import {COLLABORATION_STUDIO_OPS} from './registry-collaboration.mjs';
import {ADMIN_WORKSPACE_STUDIO_OPS} from './registry-admin-workspace.mjs';

export const STUDIO_OPS = Object.freeze([
  ...STORAGE_STUDIO_OPS,
  ...PACKAGES_MODULES_STUDIO_OPS,
  ...SCENARIO_STUDIO_OPS,
  ...PREVIEW_STUDIO_OPS,
  ...VISUALIZERS_TABLE_CUBE_STUDIO_OPS,
  ...VISUALIZERS_CHARTS_ML_STUDIO_OPS,
  ...VARIABLES_STUDIO_OPS,
  ...CONNECTIONS_DB_STUDIO_OPS,
  ...CONNECTIONS_SERVICES_STUDIO_OPS,
  ...SCHEDULER_STUDIO_OPS,
  ...COLLABORATION_STUDIO_OPS,
  ...ADMIN_WORKSPACE_STUDIO_OPS,
]);
const byTool = new Map(STUDIO_OPS.map(op => [op.tool.name, op]));
export const findStudioOp = name => byTool.get(name) ?? null;

// Module scenario receipt reads and navigation cannot approve a reconnect gesture.
export function withConnectedStudio(code,binding) {
  if (!binding) throw Error('Prepare the Loginom storage binding first');
  return `async page=>{
    const connected=await page.evaluate(b=>{
      const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
      const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
      return prep?.document===document && prep.id===b.document_id && location.origin===b.origin
        && app?.Version===b.loginom_build && conn?.Connected===true && conn.UserName===b.loginom_account
        && main.FReconnecting!==true && !prep.connectionGuard?.get(b.session_id)?.pending;
    },${JSON.stringify(binding)});
    if (!connected) throw Error('Original Studio connection unavailable');
    return (${code})(page);
  }`;
}
