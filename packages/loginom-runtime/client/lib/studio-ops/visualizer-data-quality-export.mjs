import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,linkSync,lstatSync,mkdirSync,openSync,realpathSync,renameSync,rmSync} from 'node:fs';
import {basename,extname,isAbsolute,join,resolve} from 'node:path';
import {checkExportEvidence,openExportFile} from './visualizer-table-layout-helpers.mjs';
import {makeStudioReceipt} from './shared-browser.mjs';

const directory='data-quality-exports';
const invalidDirectory='DQ_EXPORT_DIRECTORY_INVALID';
const exists='DQ_EXPORT_EXISTS';

export function prepareQualityExport({format,file_name='data-quality',operation_id},{artifacts,sessionId}) {
  if (typeof artifacts!=='string' || !isAbsolute(artifacts) || artifacts.includes('\0'))
    throw Error(invalidDirectory);
  const ext=extname(file_name).toLowerCase();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(file_name) || file_name.startsWith('.') || file_name.includes('..')
    || ext && !(format==='xlsx'?['.xlsx']:['.html','.htm']).includes(ext))
    throw Error('DQ_EXPORT_FILE_NAME_INVALID');
  const artifactDir=resolve(artifacts);
  const exportDir=join(artifactDir,directory);
  const hash=createHash('sha256').update(sessionId+':'+operation_id).digest('hex');
  const tempDir=join(exportDir,'.tmp-'+hash.slice(0,16));
  return {artifactDir,exportDir,tempDir,tempDownloadPath:join(tempDir,'export'),fileName:ext?file_name:file_name+'.'+format};
}

function requireDirectory(path) {
  if (!lstatSync(path,{throwIfNoEntry:false})?.isDirectory() || realpathSync(path)!==path)
    throw Error(invalidDirectory);
}

function withDirectory(path,run) {
  requireDirectory(path);
  if (process.platform!=='linux') return run(path);
  const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  const ref='/proc/self/fd/'+fd;
  try {
    if (realpathSync(ref)!==path) throw Error(invalidDirectory);
    return run(ref);
  } finally {
    closeSync(fd);
  }
}

function checkTarget(target,overwrite) {
  const stat=lstatSync(target,{throwIfNoEntry:false});
  if (stat && (!overwrite || !stat.isFile())) throw Error(exists);
}

export function beforeQualityExport(operation) {
  const paths=operation.exportPaths;
  if (!paths) return;
  try {
    withDirectory(paths.artifactDir,ref=>{
      try { mkdirSync(join(ref,directory),{mode:0o700}); }
      catch (error) { if (error.code!=='EEXIST') throw error; }
    });
    withDirectory(paths.exportDir,ref=>{
      checkTarget(join(ref,paths.fileName),operation.parameters.overwrite);
      mkdirSync(join(ref,basename(paths.tempDir)),{mode:0o700});
      operation.ownsExportTemp=true;
      operation.exportTempAdmitted=true;
    });
  } catch (error) {
    if (error.message===exists) throw error;
    throw Error(invalidDirectory,{cause:error});
  }
}

export function cleanupQualityExport(operation,{force=false}={}) {
  if (!operation.ownsExportTemp && !(force && operation.exportTempAdmitted)) return;
  const {exportDir,tempDir}=operation.exportPaths;
  withDirectory(exportDir,ref=>{
    const temp=join(ref,basename(tempDir));
    rmSync(temp,{recursive:true,force:true});
    if (lstatSync(temp,{throwIfNoEntry:false})) throw Error('DQ_EXPORT_CLEANUP_UNCONFIRMED');
    operation.ownsExportTemp=false;
  });
}

export function finalizeQualityExport(operation,receipt) {
  const paths=operation.exportPaths;
  if (!paths) return receipt;
  if (receipt.status!=='SUCCEEDED') {
    cleanupQualityExport(operation,{force:true});
    return receipt;
  }
  operation.studioOp.validateDownload(operation,receipt);
  const verified=()=>({...receipt,phase:'verified',output:{...receipt.output,export:operation.verifiedExport}});
  if (operation.verifiedExport) return verified();
  const complete=()=>{
    cleanupQualityExport(operation);
    operation.verifiedExport={...operation.publishedExport,temp_cleaned:true};
    return verified();
  };
  if (operation.publishedExport) return complete();
  const refuse=code=>{
    cleanupQualityExport(operation,{force:true});
    return makeStudioReceipt({operationId:operation.id},{actionKey:operation.action.action_key,
      status:'NOT_APPLIED',code,output:{package_saved:false,save:0,save_as:0}});
  };
  if (!operation.ownsExportTemp) return refuse('DQ_EXPORT_INTERRUPTED');

  const {format,target,overwrite}=operation.parameters;
  try {
    return withDirectory(paths.exportDir,ref=>withDirectory(paths.tempDir,staging=>{
      const destination=join(ref,paths.fileName);
      const staged=join(staging,basename(paths.tempDownloadPath));
      const stat=lstatSync(staged,{throwIfNoEntry:false});
      if (!stat) return refuse('DQ_EXPORT_INTERRUPTED');
      if (!stat.isFile() || stat.nlink!==1) return refuse('DQ_EXPORT_INVALID_SIGNATURE');
      const fd=openExportFile(staged);
      try {
        const size=fstatSync(fd).size;
        const evidence=checkExportEvidence(fd,format,size);
        const current=lstatSync(staged,{throwIfNoEntry:false});
        if (!evidence || current?.dev!==evidence.dev || current?.ino!==evidence.ino || current.nlink!==1)
          return refuse('DQ_EXPORT_INVALID_SIGNATURE');
        if (realpathSync(ref)!==paths.exportDir || realpathSync(staging)!==paths.tempDir)
          return refuse(invalidDirectory);
        checkTarget(destination,overwrite);
        if (overwrite) renameSync(staged,destination);
        else linkSync(staged,destination);
        operation.publishedExport={format,target,file_name:paths.fileName,relative_path:directory+'/'+paths.fileName,
          size_bytes:size,sha256:evidence.sha256,signature_verified:true,format_signature:format==='xlsx'?'zip_ooxml':'html'};
        return complete();
      } finally {
        closeSync(fd);
      }
    }));
  } catch (error) {
    if (error.code==='EEXIST' || error.message===exists) return refuse(exists);
    if (error.code==='ELOOP' || error.code==='EISDIR') return refuse('DQ_EXPORT_INVALID_SIGNATURE');
    if (error.code==='ENOENT') return refuse('DQ_EXPORT_INTERRUPTED');
    if (error.message===invalidDirectory && !operation.publishedExport) return refuse(invalidDirectory);
    throw error;
  }
}

export async function downloadQuality(page,task,ui,alreadyOpen=false) {
  const {format,target,calculate_if_needed,field,metric}=task.parameters;
  const unavailable={refusal:'DQ_EXPORT_UNAVAILABLE'};
  if (!alreadyOpen) await ui.click('dq_enter');
  const state=await ui.wait('dq_ready');
  if (!state.ready) {
    if (!calculate_if_needed) return unavailable;
    const calculate=await ui.wait('dq_calculate');
    if (!calculate.point) return unavailable;
    await ui.mouse(calculate.point);
    let started=false, retries=0, waits=0;
    await ui.poll(page,task.deadline-5000,async()=>{
      const state=await ui.read('dq_calculated');
      if (state?.ready) return true;
      started ||= state?.calculating===true;
      if (started || retries===2 || ++waits<6 || !state?.point) return false;
      await ui.mouse(state.point);
      retries++;
      waits=0;
      return false;
    },{intervalMs:250,label:'dq_calculated'});
  }

  async function tab(name) {
    const control=await ui.wait('dq_tab',name);
    if (control.active) return true;
    if (!control.point) return false;
    await ui.mouse(control.point);
    await ui.wait('dq_tab_active',name);
    return true;
  }
  if (target!=='detail' && !await tab(target)) return unavailable;
  if (target==='detail' && field) {
    if (!await tab('summary')) return unavailable;
    const {index}=await ui.wait('dq_field_index',field.trim());
    if (index===null) return unavailable;
    const aliases={
      'Пропуски':'qvitNullCount','Пустые':'qvitEmptyCount','Пробельные':'qvitSpaceCount',
      'Пробелы в конце':'qvitSpaceEnding','Отрицательные':'qvitNegativeCount','Нулевые':'qvitZeroCount',
      'Бесконечности':'qvitInfinityCount','Экстремальные':'qvitExtrCount','Выбросы':'qvitOutCount',
    };
    const id=aliases[metric.trim()]??metric.trim();
    if (!/^qvit[A-Za-z]+$/.test(id)) return unavailable;
    let selected=false;
    for (const name of ['discrete','continuous']) {
      if (!await tab(name)) continue;
      const metricCell={tab:name,id:id+'_'+index};
      const cell=await ui.wait('dq_metric',metricCell);
      if (!cell.point) continue;
      await ui.mouse(cell.point);
      await ui.wait('dq_metric_selected',metricCell);
      selected=true;
      break;
    }
    if (!selected) return unavailable;
    let detail=await ui.wait('dq_detail');
    if (!detail.open && detail.pressed) {
      // Studio can keep the toggle pressed while remounting the preview.
      await ui.waitForPreview();
      detail=await ui.wait('dq_detail');
      if (!detail.open && detail.pressed) {
        if (!detail.point) return unavailable;
        await ui.mouse(detail.point);
        await ui.wait('dq_detail_pressed',false);
        detail=await ui.wait('dq_detail');
      }
    }
    if (!detail.open && !detail.pressed) {
      if (!detail.point) return unavailable;
      await ui.mouse(detail.point);
      await ui.wait('dq_detail_pressed',true);
    }
    await ui.wait('dq_detail_grid');
  }
  const exportButton=await ui.wait('dq_export_button');
  const expectedView=target==='detail'?'detail':'quality';
  if (!exportButton.enabled || exportButton.view!==expectedView) return unavailable;
  const timeout=task.deadline-Date.now()-5000;
  if (timeout<=0) throw Error('Data Quality download deadline exceeded');
  let item;
  if (exportButton.currentFormat!==format) {
    await ui.wait('dq_export_open');
    item=await ui.wait('dq_export_format',format);
  }
  const button=item?null:await ui.wait('dq_export_trigger');
  let delivery, click;
  if (item && exportButton.view==='detail') {
    // EmbeddedBrowseView starts the download directly from its format menu item.
    // Wait only for that download instead of racing and clicking btnExport again.
    const waiting=page.waitForEvent('download',{timeout});
    waiting.catch(()=>{});
    ui.markEffect();
    [delivery,click]=await Promise.allSettled([waiting,ui.mouse(item)]);
  } else {
    if (item) {
      ui.markEffect();
      await ui.mouse(item);
      await ui.wait('dq_export_trigger');
      await page.waitForTimeout(700);
    }
    const trigger=button??await ui.wait('dq_export_trigger');
    const triggerTimeout=task.deadline-Date.now()-5000;
    if (triggerTimeout<=0) throw Error('Data Quality download deadline exceeded');
    const waiting=page.waitForEvent('download',{timeout:triggerTimeout});
    waiting.catch(()=>{});
    ui.markEffect();
    [delivery,click]=await Promise.allSettled([waiting,ui.mouse(trigger)]);
  }
  if (delivery.status==='rejected') return {refusal:'DQ_EXPORT_INTERRUPTED',uncertain:true};
  const download=delivery.value;
  try {
    if (click?.status==='rejected') throw click.reason;
    await download.saveAs(task.tempDownloadPath);
    if (await download.failure()) throw Error('Data Quality download failed');
    await ui.wait('dq_export_done',undefined,true);
    return {format,target,file_name:task.fileName};
  } finally {
    await download.delete();
  }
}
