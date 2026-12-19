import {createHash} from 'node:crypto';
import {link,lstat,mkdir,readFile,rm,unlink} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';

export const chartExportFormats=['svg','png','jpg','pdf'];
const maxSize=25*1024*1024;
const hash=value=>createHash('sha256').update(value).digest('hex');
const signatures={
  png:Buffer.from('89504e470d0a1a0a','hex'),
  jpg:Buffer.from('ffd8ff','hex'),
  pdf:Buffer.from('%PDF-'),
};

export function prepareChartExport(q,{artifacts,sessionId}) {
  if (typeof artifacts!=='string' || !isAbsolute(artifacts) || artifacts.includes('\0')) throw Error('CHART_EXPORT_DIRECTORY_INVALID');
  const {format,file_name,operation_id}=q;
  if (!chartExportFormats.includes(format)) throw Error('CHART_EXPORT_FORMAT_INVALID');
  if (file_name!==undefined && (!/^[A-Za-z0-9._-]{1,64}$/.test(file_name)
    || file_name.startsWith('.') || file_name.includes('..'))) throw Error('CHART_EXPORT_FILE_NAME_INVALID');
  const stem=(file_name??'chart').replace(/\.[A-Za-z0-9_-]+$/,'');
  const artifactDir=resolve(artifacts);
  const exportDir=join(artifactDir,'chart-exports');
  const tempDir=join(exportDir,'.tmp-'+hash(sessionId+':'+operation_id).slice(0,16));
  return {artifactDir,exportDir,tempDir,tempDownloadPath:join(tempDir,'chart.'+format),fileName:stem+'.'+format};
}

async function requireDirectory(path) {
  const stat=await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('CHART_EXPORT_DIRECTORY_INVALID');
}

async function checkExportDirectory(operation) {
  await requireDirectory(operation.exportPaths.artifactDir);
  await requireDirectory(operation.exportPaths.exportDir);
}

export async function beforeChartExport(operation) {
  const paths=operation.exportPaths;
  if (!paths) return;
  try {
    await requireDirectory(paths.artifactDir);
    await mkdir(paths.exportDir,{mode:0o700}).catch(error=>{if (error.code!=='EEXIST') throw error;});
    await checkExportDirectory(operation);
    await mkdir(paths.tempDir,{mode:0o700});
    operation.ownsExportTemp=true;
    operation.exportTempAdmitted=true;
    await requireDirectory(paths.tempDir);
  } catch {
    throw Error('CHART_EXPORT_DIRECTORY_INVALID');
  }
}

export async function cleanupChartExport(operation,{force=false}={}) {
  if (!operation.ownsExportTemp && !(force && operation.exportTempAdmitted)) return;
  await checkExportDirectory(operation);
  await rm(operation.exportPaths.tempDir,{recursive:true,force:true});
  if (await lstat(operation.exportPaths.tempDir).catch(error=>{
    if (error.code!=='ENOENT') throw error;
  })) throw Error('CHART_EXPORT_CLEANUP_UNCONFIRMED');
  operation.ownsExportTemp=false;
}

export async function finalizeChartExport(operation,outcome) {
  if (!operation.exportPaths) return outcome;
  if (outcome.status!=='SUCCEEDED') {
    await cleanupChartExport(operation,{force:true});
    return outcome;
  }
  operation.studioOp.validateDownload(operation,outcome);
  const verified=()=>({...outcome,phase:'verified',output:{...outcome.output,export:operation.verifiedExport}});
  if (operation.verifiedExport) return verified();
  const refuse=async code=>{
    await cleanupChartExport(operation,{force:true});
    return {...outcome,status:'NOT_APPLIED',phase:'preconditions',output:{},effect_possible:false,
      cleanup_complete:true,error:{code,message:code}};
  };
  if (!operation.ownsExportTemp) return refuse('CHART_EXPORT_INTERRUPTED');

  const {tempDir,tempDownloadPath,exportDir,fileName}=operation.exportPaths;
  await checkExportDirectory(operation);
  const stat=await requireDirectory(tempDir).then(()=>lstat(tempDownloadPath)).catch(error=>{
    if (error.code!=='ENOENT') throw error;
  });
  if (!stat) return refuse('CHART_EXPORT_INTERRUPTED');
  const data=stat.isFile() && !stat.isSymbolicLink() && stat.size>0 && stat.size<=maxSize
    ?await readFile(tempDownloadPath):null;
  const {format}=operation.parameters;
  const svg=/^(?:<\?xml\s[^?]*\?>\s*)?<svg(?=[\s/>])/;
  const magic=signatures[format];
  if (!data || data.length!==stat.size || !(format==='svg'?svg.test(data.toString('utf8').trimStart()):
    data.subarray(0,magic.length).equals(magic))) {
    return refuse('CHART_EXPORT_INVALID_SIGNATURE');
  }

  const stem=fileName.slice(0,-format.length-1);
  let name=fileName;
  for (let suffix=2;;suffix++) {
    try {
      // A hard link publishes the complete file without replacing an earlier export.
      await link(tempDownloadPath,join(exportDir,name));
      break;
    } catch (error) {
      if (error.code!=='EEXIST') throw error;
      name=stem+'-'+suffix+'.'+format;
    }
  }
  try {
    await cleanupChartExport(operation);
  } catch (error) {
    await unlink(join(exportDir,name));
    throw error;
  }
  const buttonFormat=outcome.output.export?.button_format;
  operation.verifiedExport={format,...(buttonFormat!==undefined?{button_format:buttonFormat}:{}),
    file_name:name,relative_path:'chart-exports/'+name,size_bytes:data.length,
    sha256:hash(data),signature_verified:true,temp_cleaned:true};
  return verified();
}

// Runs in the Playwright VM, with the destination supplied by the Node admission.
export async function downloadChart(page,task,ui,view) {
  await ui.click('enter_chart',view);
  await ui.wait('chart_ready',view);
  const button=await ui.wait('export_button',view);
  if (button.disabled) return {refusal:'CHART_EXPORT_UNAVAILABLE'};
  await ui.read('export_menu',view);
  const point=await ui.wait('export_format',task.parameters.format);
  const timeout=task.deadline-Date.now()-5000;
  if (timeout<=0) throw Error('Chart download deadline exceeded');
  const waiting=page.waitForEvent('download',{timeout});
  ui.markEffect();
  // Observe both outcomes even if the click fails after emitting the download.
  const [delivery,click]=await Promise.allSettled([waiting,ui.mouse(point)]);
  if (delivery.status==='rejected') throw delivery.reason;
  const download=delivery.value;
  try {
    if (click.status==='rejected') throw click.reason;
    await download.saveAs(task.tempDownloadPath);
    if (await download.failure()) throw Error('Chart download failed');
    const format=task.parameters.format;
    const button_format=await ui.wait('export_button_format',format);
    return {export:{format,button_format,file_name:task.fileName,suggested_filename:download.suggestedFilename()}};
  } finally {
    await download.delete().catch(()=>{});
  }
}
