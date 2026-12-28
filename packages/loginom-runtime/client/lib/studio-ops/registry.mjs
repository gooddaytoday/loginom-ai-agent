import {storageCopyOp} from './storage-copy.mjs';
import {moduleScenarioOp} from './module-scenario.mjs';
import {scenarioLinkOp} from './scenario-link.mjs';
import {packageVariableOp, packageVariableUpdateOp, packageVariableDeleteOp} from './package-variable.mjs';
import {packageVariablesListOp} from './variables-package-list.mjs';
import {scenarioLinkRemoveOp} from './scenario-link-remove.mjs';
import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';
import {scenarioRenameOp} from './scenario-rename.mjs';
import {canvasNodesViewOp} from './canvas-nodes-view.mjs';
import {canvasNodesLayoutOp} from './canvas-nodes-layout.mjs';
import {canvasNodesViewportOp} from './canvas-nodes-viewport.mjs';
import {nodesPaletteItemOp} from './nodes-palette-item.mjs';
import {nodesPaletteNavigationOp} from './nodes-palette-navigation.mjs';
import {nodesPaletteSourceOp} from './nodes-palette-source.mjs';
import {nodesPaletteOp} from './nodes-palette.mjs';
import {canvasNodesPaletteOp} from './canvas-nodes-palette.mjs';
import {canvasNodesLabelOp} from './canvas-nodes-label.mjs';
import {canvasNodesSetupOp} from './canvas-nodes-setup.mjs';
import {canvasNodesLabelEditOp} from './canvas-nodes-label-edit.mjs';
import {canvasNodesCommandsOp} from './canvas-nodes-commands.mjs';
import {canvasNodesClipboardOp} from './canvas-nodes-clipboard.mjs';
import {canvasNodesPortLabelOp} from './canvas-nodes-port-label.mjs';
import {canvasNodesQuickAccessOrderOp} from './canvas-nodes-quick-access-order.mjs';
import {canvasNodesQuickAccessOp} from './canvas-nodes-quick-access.mjs';
import {canvasNodesLinkLabelOp} from './canvas-nodes-link-label.mjs';
import {canvasNodesDeleteOp} from './canvas-nodes-delete.mjs';
import {canvasNodesInspectorOp} from './canvas-nodes-inspector.mjs';
import {scenarioClipboardOp} from './scenario-clipboard.mjs';
import {scenarioLinkRetargetOp} from './scenario-link-retarget.mjs';
import {connectionCardOp} from './connection-card.mjs';
import {connectionManageOp} from './connection-manage.mjs';
import {connectionUiOp} from './connection-ui.mjs';
import {connectionSelectionOp} from './connection-selection.mjs';
import {connectionDialogOp} from './connection-dialog.mjs';
import {connectionSqliteOp} from './connection-sqlite-ops.mjs';
import {connectionSqliteManageOp} from './connection-sqlite-manage.mjs';
import {connectionPostgresOp} from './connection-postgres.mjs';
import {connectionPostgresManageOp} from './connection-postgres-manage.mjs';
import {connectionWarehouseManageOp} from './connection-warehouse-manage.mjs';
import {connectionRestWizardOp} from './connection-rest-wizard.mjs';
import {connectionRestScenarioOp} from './connection-rest-scenario.mjs';
import {connectionWarehouseOp} from './connection-warehouse.mjs';
import {connectionSoapOp} from './connection-soap.mjs';
import {connectionXsdScenarioOp} from './connection-xsd-scenario.mjs';
import {connectionXsdWizardOp} from './connection-xsd-wizard.mjs';
import {scenarioPortsOrderOp} from './scenario-ports-order.mjs';
import {canvasPortsReadOp} from './canvas-ports-read.mjs';
import {scenarioVariableReadOp} from './scenario-variable-read.mjs';
import {variablesMappingOp} from './variables-mapping.mjs';
import {variablesScenarioLinkOp} from './variables-scenario-link.mjs';
import {variablesCopyOp} from './variables-copy.mjs';
import {packageOpenUrlOp} from './package-open-url.mjs';
import {storageBrowseOp} from './storage-browse.mjs';
import {collaborationShareOp} from './collaboration-share.mjs';
import {visualizerRegressionReportOp} from './visualizer-regression-report.mjs';
import {visualizerRegressionOp} from './visualizer-regression.mjs';
import {visualizerRocOp} from './visualizer-roc.mjs';
import {visualizerChartCubeOp} from './visualizer-chart-cube.mjs';
import {visualizerChartManageOp} from './visualizer-chart-manage.mjs';
import {visualizerChartOp} from './visualizer-chart.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {visualizerStatisticsOp} from './visualizer-statistics.mjs';
import {submodelStructureOp} from './submodel-structure.mjs';
import {submodelAccessOp} from './submodel-access.mjs';
import {collaborationAutosaveOp} from './collaboration-autosave.mjs';
import {collaborationWorkspaceOp} from './collaboration-workspace.mjs';
import {scenarioInsertAutolinkOp} from './scenario-insert-autolink.mjs';
import {derivedComponentOp} from './derived-component.mjs';
import {scenarioPreviewOp} from './scenario-preview.mjs';
import {storageFilesZipOp} from './storage-files-zip.mjs';
import {storageFilesRenameOp, storageFilesMoveOp, storageFilesDeleteOp} from './storage-files-mutate.mjs';
import {storageFilesCreateDirectoryOp} from './storage-files.mjs';
import {storageFilesCopyToOp} from './storage-files-copy.mjs';
import {previewPanelOp} from './preview-panel.mjs';
import {scenarioExecutionOp} from './scenario-execution.mjs';
import {visualizerTableOp} from './visualizer-table.mjs';
import {visualizerTableLayoutOp} from './visualizer-table-layout.mjs';
import {visualizerTableManageOp} from './visualizer-table-manage.mjs';
import {visualizerTableDetailOp} from './visualizer-table-detail.mjs';
import {previewTableOp, previewStructuredOp} from './preview-table.mjs';
import {visualizerCubeLayoutOp} from './visualizer-cube-layout.mjs';
import {visualizerCubeManageOp} from './visualizer-cube-manage.mjs';
import {visualizerCubeDetailStatsOp} from './visualizer-cube-detail-stats.mjs';
import {visualizerCubeDetailRecordsOp} from './visualizer-cube-detail-records.mjs';
import {visualizerCubeMeasuresOp} from './visualizer-cube-measures.mjs';
import {visualizerCubeFormatOp} from './visualizer-cube-format.mjs';
import {visualizerCubeFiltersOp} from './visualizer-cube-filters.mjs';
import {visualizerCubeChartsOp} from './visualizer-cube-charts.mjs';
import { scenarioNotesOp } from './scenario-notes.mjs';
import {accessManageOp} from './access-manage.mjs';
import {visualizerDataQualityOp} from './visualizer-data-quality.mjs';
import {visualizerDataQualityManageOp} from './visualizer-data-quality-manage.mjs';
import {visualizerMlManageOp} from './visualizer-ml-manage.mjs';
import {visualizerCoarseClassesOp} from './visualizer-coarse-classes.mjs';
import {visualizerClusterProfilesOp} from './visualizer-cluster-profiles.mjs';
import {visualizerDuplicatesOp} from './visualizer-duplicates.mjs';
import {schedulerJobsOp} from './scheduler-jobs.mjs';
import {schedulerSessionsOp, schedulerRunOp} from './scheduler-sessions.mjs';
import {visualizerTableWizardPreviewOp} from './visualizer-table-wizard-preview.mjs';
import {schedulerTriggersOp} from './scheduler-triggers.mjs';
import {adminInspectOp} from './admin-inspect.mjs';
import {webServicesOp} from './web-services.mjs';
import {webServicesModesOp} from './web-services-modes.mjs';

import {soapRequestOp} from './soap-request.mjs';
export const STUDIO_OPS = Object.freeze([
  soapRequestOp,
  schedulerJobsOp, schedulerSessionsOp, schedulerRunOp,
  schedulerTriggersOp,
  adminInspectOp,
  webServicesOp,
  webServicesModesOp,
  storageCopyOp, moduleScenarioOp, scenarioLinkOp, packageVariableOp, scenarioLinkRemoveOp, scenarioCloneNodeOp, connectionCardOp, scenarioRenameOp, scenarioClipboardOp, scenarioLinkRetargetOp,
  canvasNodesViewOp,
  canvasNodesLayoutOp,
  canvasNodesViewportOp,
  canvasNodesPaletteOp, nodesPaletteOp, nodesPaletteItemOp, nodesPaletteNavigationOp, nodesPaletteSourceOp,
  canvasNodesLabelOp,
  canvasNodesSetupOp,
  canvasNodesLabelEditOp,
  canvasNodesInspectorOp,
  canvasNodesDeleteOp,
  canvasNodesLinkLabelOp,
  canvasNodesQuickAccessOp, canvasNodesQuickAccessOrderOp,
  canvasNodesPortLabelOp,
  canvasNodesClipboardOp,
  canvasNodesCommandsOp,
  packageVariableUpdateOp,
  packageVariableDeleteOp,
  packageVariablesListOp,
  scenarioPortsOrderOp,
  canvasPortsReadOp,
  scenarioVariableReadOp,
  variablesMappingOp,
  variablesScenarioLinkOp,
  variablesCopyOp,
  packageOpenUrlOp,
  storageBrowseOp,
  collaborationShareOp,
  visualizerRegressionReportOp,
  visualizerRegressionOp,
  visualizerRocOp,
  visualizerChartCubeOp,
  visualizerChartOp,
  visualizerChartManageOp,
  visualizerCardOp,
  visualizerStatisticsOp,
  submodelStructureOp,
  submodelAccessOp,
  collaborationAutosaveOp,
  collaborationWorkspaceOp,
  scenarioInsertAutolinkOp,
  derivedComponentOp,
  scenarioPreviewOp,
  storageFilesZipOp,
  storageFilesRenameOp,
  storageFilesMoveOp,
  storageFilesDeleteOp,
  storageFilesCreateDirectoryOp,
  storageFilesCopyToOp,
  previewPanelOp,
  scenarioExecutionOp,
  connectionManageOp,
  connectionUiOp,
  connectionSelectionOp,
  connectionDialogOp,
  connectionSqliteManageOp,
  visualizerTableOp,
  connectionPostgresOp,
  connectionPostgresManageOp,
  connectionWarehouseManageOp,
  connectionSqliteOp,
  visualizerTableLayoutOp,
  visualizerTableManageOp,
  visualizerTableDetailOp,
  previewTableOp, previewStructuredOp,
  connectionRestWizardOp,
  connectionRestScenarioOp,
  connectionWarehouseOp,
  connectionSoapOp,
  connectionXsdScenarioOp,
  connectionXsdWizardOp,
  visualizerCubeLayoutOp,
  visualizerCubeManageOp,
  visualizerCubeDetailStatsOp,
  visualizerCubeDetailRecordsOp,
  visualizerCubeMeasuresOp,
  visualizerCubeFormatOp,
  visualizerCubeFiltersOp,
  visualizerCubeChartsOp,
  scenarioNotesOp,
  accessManageOp,
  visualizerDataQualityOp,
  visualizerDataQualityManageOp,
  visualizerTableWizardPreviewOp,
  visualizerMlManageOp,
  visualizerCoarseClassesOp,
  visualizerClusterProfilesOp,
  visualizerDuplicatesOp,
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
