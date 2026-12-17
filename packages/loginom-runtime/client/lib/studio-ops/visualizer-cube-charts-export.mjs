import { basename, join } from 'node:path';
import {
  beforeChartExport, chartExportFormats, cleanupChartExport, finalizeChartExport, prepareChartExport,
} from './visualizer-chart-export.mjs';

export const cubeChartFormats = [...chartExportFormats, 'jpeg'];
export { beforeChartExport, cleanupChartExport };

export function prepareCubeChartExport(request, metadata) {
  const paths = prepareChartExport({ file_name: 'cube-chart', ...request }, metadata);
  const exportDir = join(paths.artifactDir, 'cube-charts');
  const tempDir = join(exportDir, basename(paths.tempDir));
  return { ...paths, exportDir, tempDir, tempDownloadPath: join(tempDir, basename(paths.tempDownloadPath)) };
}

export async function finalizeCubeChartExport(operation, outcome) {
  const result = await finalizeChartExport(operation, outcome);
  if (operation.verifiedExport) {
    operation.verifiedExport.relative_path = 'cube-charts/' + operation.verifiedExport.file_name;
  }
  return result;
}

// Runs in the Playwright VM.
export async function downloadCubeChart(page, task, trigger) {
  const timeout = task.deadline - Date.now() - 5000;
  if (timeout <= 0) throw Error('Cube chart download deadline exceeded');
  const waiting = page.waitForEvent('download', { timeout });
  const [delivery, clicked] = await Promise.allSettled([waiting, trigger()]);
  if (delivery.status === 'rejected') throw delivery.reason;
  const download = delivery.value;
  try {
    if (clicked.status === 'rejected') throw clicked.reason;
    await download.saveAs(task.tempDownloadPath);
    if (await download.failure()) throw Error('Cube chart download failed');
  } finally {
    await download.delete().catch(() => {});
  }
  return { format: task.parameters.format, file_name: task.fileName };
}
