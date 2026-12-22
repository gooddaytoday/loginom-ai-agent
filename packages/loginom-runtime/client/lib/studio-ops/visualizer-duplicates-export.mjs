import {basename,join} from 'node:path';
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync,
} from 'node:fs';
import {
  checkExportDirectory, checkExportEvidence, checkExportTarget, openExportFile, prepareTableExport,
} from './visualizer-table-layout-helpers.mjs';

const directory = 'ml-visualizer-exports';

export function prepareDuplicatesExport(request,metadata) {
  const {artifactDir,tempDir,fileName} = prepareTableExport({...request,file_name:request.file_name ?? 'duplicates'},metadata);
  const exportDir = join(artifactDir,directory);
  const staging = join(exportDir,basename(tempDir));
  return {artifactDir,exportDir,staging,fileName,tempDownloadPath:join(staging,'export')};
}

function within(path,fn) {
  checkExportDirectory(path,path);
  if (process.platform !== 'linux') return fn(path);
  const fd = openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try {
    const ref = '/proc/self/fd/'+fd;
    checkExportDirectory(ref,path);
    return fn(ref);
  } finally {
    closeSync(fd);
  }
}

export function startDuplicatesExport(operation) {
  const paths = operation.exportPaths;
  if (!paths) return;
  within(paths.artifactDir,ref=>{
    try { mkdirSync(join(ref,directory),{mode:0o700}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  });
  within(paths.exportDir,ref=>{
    checkExportTarget(join(ref,paths.fileName),operation.parameters.overwrite);
    mkdirSync(join(ref,basename(paths.staging)),{mode:0o700});
    operation.ownsMlExport = true;
  });
}

export function cleanupDuplicatesExport(operation) {
  if (!operation.ownsMlExport) return;
  const paths = operation.exportPaths;
  within(paths.exportDir,ref=>rmSync(join(ref,basename(paths.staging)),{recursive:true,force:true}));
  operation.ownsMlExport = false;
}

export function finishDuplicatesExport(operation,receipt) {
  const paths = operation.exportPaths;
  if (!paths) return receipt;
  if (receipt.status !== 'SUCCEEDED') {
    cleanupDuplicatesExport(operation);
    return receipt;
  }
  const q = operation.parameters;
  const out = receipt.output;
  const evidence = out.data?.download;
  if (receipt.phase !== 'downloaded' || !receipt.cleanup_complete || receipt.operation_id !== operation.id
    || receipt.action_key !== operation.action.action_key || receipt.action_revision !== '1' || !receipt.effect_possible
    || out.action !== 'export' || !['document_id','workflow_id','node_id','returned_to_scenario'].every(key=>
      out[key] === q[key === 'returned_to_scenario' ? 'return_to_scenario' : key])
    || q.view_guid && out.data.view_guid !== q.view_guid || out.package_saved !== false
    || out.wizard !== 0 || out.save !== 0 || out.save_as !== 0
    || evidence?.format !== q.format || evidence?.file_name !== paths.fileName) throw Error('ML_EXPORT_UNCONFIRMED');
  if (!operation.mlExport && operation.ownsMlExport) {
    operation.mlExport = within(paths.exportDir,ref=>within(paths.staging,staging=>{
      const source = join(staging,'export');
      const target = join(ref,paths.fileName);
      const fd = openExportFile(source);
      try {
        const size = fstatSync(fd).size;
        const proof = checkExportEvidence(fd,q.format,size);
        const stat = lstatSync(source);
        if (!proof || stat.ino !== proof.ino || stat.dev !== proof.dev || stat.nlink !== 1)
          throw Error('ML_EXPORT_INVALID_SIGNATURE');
        if (realpathSync(ref) !== paths.exportDir || realpathSync(staging) !== paths.staging)
          throw Error('ML_EXPORT_DIRECTORY_INVALID');
        checkExportTarget(target,q.overwrite);
        if (q.overwrite) renameSync(source,target);
        else linkSync(source,target);
        return {...evidence, relative_path:directory+'/'+paths.fileName, size_bytes:size, sha256:proof.sha256,
          signature_verified:true};
      } finally {
        closeSync(fd);
      }
    }));
  }
  if (!operation.mlExport) throw Error('ML_EXPORT_UNCONFIRMED');
  cleanupDuplicatesExport(operation);
  const {download,...data} = out.data;
  return {...receipt,phase:'verified',output:{...out,data:{...data,export:{...operation.mlExport,temp_cleaned:true}}}};
}

export async function downloadDuplicates(page,task,ui) {
  const format = task.parameters.format;
  await ui.wait('detail_menu','btnExport');
  const label = 'Экспорт в '+format.toUpperCase();
  const point = await ui.wait('detail_menu_point',['btnExport',label,format === 'xlsx' ? 'mn.ch' : 'mn.ch-1']);
  await ui.wait('detail_export_start');
  let download;
  const receive = transfer=>{ download ??= transfer; };
  page.on('download',receive);
  try {
    ui.markEffect();
    await ui.mouse(point);
    await ui.waitFor('detail_export_download',async probe=>{
      if (await probe('detail_export_warning')) throw Error('ML_EXPORT_WARNING');
      return Boolean(download);
    });
    await download.saveAs(task.tempDownloadPath);
    if (await download.failure()) throw Error('ML_EXPORT_DOWNLOAD_FAILED');
    const done = await ui.wait('detail_export_done');
    if (done.toastClose) {
      await ui.mouse(done.toastClose);
      await ui.wait('ml_cleanup_settled');
    }
    return {download:{format,file_name:task.fileName}};
  } finally {
    page.off('download',receive);
    if (download) await download.delete();
  }
}
