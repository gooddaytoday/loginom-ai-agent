import * as fs from 'node:fs';
import * as path from 'node:path';
import {createHash} from 'node:crypto';

export const flagButtons={
  show_row_number:'btnShowRowNo',show_record_number:'btnShowRecNo',show_type_icons:'btnDataGridDataTypeIcon',
  header_word_wrap:'btnHeaderWordWrap',show_nulls:'btnDataGridShowNulls',
};
export const formatKeys={
  decimals:'edtDecimalDigit',thousands_separator:'cbThousand',currency:'edtCurrency',scientific:'cbScientific',
};

export function validateLayoutRequest(q) {
  const patches=['columns','format','export'].filter(k=>Object.hasOwn(q,k));
  if (q.action==='read'?patches.length:patches.length!==1 || patches[0]!==q.action)
    throw Error('TABLE_LAYOUT_INVALID: supply only the settings for the requested action');
  if (Object.hasOwn(q,'apply') && (q.action==='read' || q.action==='export'))
    throw Error('TABLE_LAYOUT_INVALID: apply is supported only for columns and format');
  const c=q.columns;
  if (q.apply===false && q.action==='columns' && c
    && ['pin','unpin','unpin_all',...Object.keys(flagButtons)].some(key=>Object.hasOwn(c,key)))
    throw Error('TABLE_LAYOUT_INVALID: apply:false previews Format-dialog column changes only');
  if (c && (['hide','show','order','pin','unpin'].some(key=>c[key] && c[key].length!==new Set(c[key]).size)
    || c.show_row_number===false && c.show_record_number===false || c.order && c.restore_order
    || c.show_all && c.hide_all || c.hide_all && c.pin?.some(n=>!c.show?.includes(n))
    || c.hide?.some(n=>c.show?.includes(n) || c.pin?.includes(n))
    || c.pin?.some(n=>c.unpin?.includes(n))))
    throw Error('TABLE_LAYOUT_INVALID: conflicting column settings');
  const names=q.format?.columns?.map(c=>c.column)??[];
  if (names.length!==new Set(names).size) throw Error('TABLE_FORMAT_INVALID: duplicate column');
  for (const c of q.format?.columns??[]) {
    const standard=Object.keys(formatKeys).some(k=>Object.hasOwn(c,k));
    if (['alignment','horizontal_alignment','vertical_alignment','negative_values_red'].some(k=>Object.hasOwn(c,k)))
      throw Error('TABLE_FORMAT_UNSUPPORTED: alignment and negative-value color');
    const badSample=Object.hasOwn(c,'sample_value') && !(
      (typeof c.sample_value==='string' && c.sample_value.length>0)
      || (typeof c.sample_value==='number' && Number.isFinite(c.sample_value))
    );
    if (c.width!=null && (!Number.isFinite(c.width) || c.width<0 || c.width>1000)
      || c.width!=null && c.width!==0 && c.reset_width || c.decimals<0
      || c.currency==='' || standard && (c.custom_mask || c.date_preset)
      || c.custom_mask && c.date_preset || c.reset_format && (standard || c.custom_mask || c.date_preset || Object.hasOwn(c,'sample_value'))
      || badSample)
      throw Error('TABLE_FORMAT_INVALID: conflicting or unsupported Format value; reset or use a mask to clear currency');
  }
}

export function layoutPlan(rows,flags,q,formatKeys) {
  const c=q.columns??{};
  const nextFlags={...flags};
  for (const key of Object.keys(flags)) if (key in c) nextFlags[key]=c[key];
  if (!nextFlags.show_row_number && !nextFlags.show_record_number) return {refusal:'TABLE_LAYOUT_INVALID'};
  const byName=new Map(rows.map(row=>[row.name,row]));
  const requested=[...(c.hide??[]),...(c.show??[]),...(c.order??[]),...(c.pin??[]),...(c.unpin??[]),
    ...(q.format?.columns??[]).map(row=>row.column)];
  if (requested.some(name=>!byName.has(name))) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
  if (c.order && c.order.length!==rows.length) return {refusal:'TABLE_LAYOUT_INVALID'};
  const order=c.order??(c.restore_order || q.format?.restore_order
    ?[...rows].sort((a,b)=>a.source_index-b.source_index).map(row=>row.name):rows.map(row=>row.name));

  const next=order.map(name=>{
    const row=byName.get(name);
    const visible=c.hide?.includes(name)?false
      :c.show?.includes(name)?true
        :c.hide_all?false
          :c.show_all?true
            :row.visible;
    const pinned=c.pin?.includes(name)?true:c.unpin_all || c.unpin?.includes(name)?false:row.pinned;
    return {name,visible,pinned};
  });
  const anyVisible=next.some(row=>row.visible);
  const anyPinned=next.some(row=>row.pinned);
  const anyVisibleUnpinned=next.some(row=>row.visible && !row.pinned);
  if (q.action==='columns' && (
    (anyVisible && !anyVisibleUnpinned)
    || (!anyVisible && anyPinned)
    || c.pin?.some(name=>!next.find(row=>row.name===name)?.visible)
  )) return {refusal:'TABLE_LAYOUT_INVALID'};
  for (const f of q.format?.columns??[]) {
    const type=byName.get(f.column).data_type;
    const num=[3,4].includes(type);
    const standard=Object.keys(formatKeys).some(k=>k in f);
    if (standard && !num || f.date_preset && type!==2
      || (f.custom_mask || f.reset_format || f.sample_value!==undefined) && !num && type!==2)
      return {refusal:'TABLE_FORMAT_UNSUPPORTED'};
  }
  return {rows:[...next.filter(row=>row.pinned),...next.filter(row=>!row.pinned)],flags:nextFlags};
}

export function editFormat({cmp,record,select,set,resetFormat},patch,formatKeys) {
  const {width,reset_width,reset_format,custom_mask,date_preset}=patch;
  const expected={};
  select(record);
  if (reset_format) {
    // Reset reloads the controls for this record, so update the width afterwards.
    resetFormat(record);
    const toggle=cmp('chb','cntFormat;cnt-1');
    if (toggle?.getValue?.()) set(toggle,false);
    expected.use_custom_format=false;
    expected.display_format=null;
  }
  if (width!==undefined || reset_width) {
    const widthField=cmp('edtWidth');
    set(widthField,width>0?width:0);
    if (widthField.isValid?.()!==true) throw Error('TABLE_FORMAT_INVALID');
    expected.width=width>0?width:null;
    expected.auto_width=expected.width===null;
  }
  if (reset_format) return {expected};
  const standard=Object.keys(formatKeys).filter(key=>key in patch);
  if (!standard.length && !date_preset && !custom_mask) return {expected};
  const formatToggle=cmp('chb','cntFormat;cnt-1');
  set(formatToggle,true);
  const maskToggle=cmp('cbFormatStr');
  if (custom_mask) {
    set(maskToggle,true);
    const mask=cmp('edtFormatStr');
    set(mask,custom_mask);
    if (mask.isValid?.()!==true) throw Error('TABLE_FORMAT_INVALID');
  } else {
    set(maskToggle,false);
    if (date_preset) {
      const presets=cmp('grdDateFormat');
      const preset=presets?.getStore?.().getRange().find(row=>row.data.Format===date_preset);
      if (!preset) throw Error('TABLE_FORMAT_INVALID');
      presets.getSelectionModel().select(preset);
      if (presets.getSelectionModel().getSelection()[0]!==preset) throw Error('TABLE_FORMAT_INVALID');
    }
    // Activating scientific notation can disable grouping, so set it after other fields when enabling it.
    if (patch.scientific===false) set(cmp('cbScientific'),false);
    for (const key of standard.filter(key=>key!=='scientific')) {
      const field=cmp(formatKeys[key]);
      set(field,patch[key]);
      if (field.isValid?.()===false) throw Error('TABLE_FORMAT_INVALID');
    }
    if (patch.scientific===true) set(cmp('cbScientific'),true);
  }
  const mask=cmp('edtFormatStr')?.getValue?.() || date_preset || custom_mask || null;
  expected.display_format=mask;
  expected.use_custom_format=Boolean(mask);
  return {expected,mask:mask??'',sample:cmp('edtSampleResult')?.getValue?.()};
}

export async function previewFormatSample({cmp,panel,record,set},patch,editResult) {
  if (patch.sample_value===undefined && editResult.mask===undefined) return {};
  const source=cmp('edtSampleSource');
  const resultField=cmp('edtSampleResult');
  const formatStr=cmp('edtFormatStr');
  if (patch.sample_value!==undefined) {
    if (!source || typeof panel?.TestDisplayFormat!=='function') throw Error('TABLE_FORMAT_INVALID');
    const rawValue=String(patch.sample_value);
    const textValue=typeof patch.sample_value==='number' && globalThis.Ext?.util?.Format?.decimalSeparator===','
      ?rawValue.replace('.',','):rawValue;
    set(source,textValue);
    if (source.isValid?.()===false) throw Error('TABLE_FORMAT_INVALID');
  }
  const effectiveMask=editResult.mask!==undefined?editResult.mask:(record.data.DisplayFormat || '');
  if (typeof panel?.TestDisplayFormat==='function') {
    try { await panel.TestDisplayFormat(effectiveMask); }
    catch { throw Error('TABLE_FORMAT_INVALID'); }
  }
  const sampleResult=resultField?.getValue?.();
  if (patch.sample_value!==undefined) {
    if (source.isValid?.()===false || (editResult.mask!==undefined && formatStr?.isValid?.()===false)
      || typeof sampleResult!=='string' || !sampleResult.length)
      throw Error('TABLE_FORMAT_INVALID');
    return {sampleValue:String(source.getValue?.()??''),sampleResult};
  }
  if (typeof sampleResult==='string' && sampleResult) return {sampleResult};
  if (typeof editResult.sample==='string') return {sampleResult:editResult.sample};
  return {};
}

export function prepareTableExport({format,file_name='table',operation_id},{artifacts,sessionId}={}) {
  if (typeof artifacts!=='string' || !path.isAbsolute(artifacts) || artifacts.includes('\0'))
    throw Error('TABLE_EXPORT_DIRECTORY_INVALID');
  if (typeof file_name!=='string' || !/^[A-Za-z0-9._-]{1,64}$/.test(file_name)
    || file_name.startsWith('.') || file_name.includes('..'))
    throw Error('TABLE_EXPORT_FILE_NAME_INVALID');
  const ext=path.extname(file_name).toLowerCase();
  if (ext && !(format==='xlsx'?['.xlsx']:['.html','.htm']).includes(ext))
    throw Error('TABLE_EXPORT_FILE_NAME_INVALID');
  const fileName=ext?file_name:file_name+'.'+format;
  const artifactDir=path.resolve(artifacts);
  const exportDir=path.join(artifactDir,'table-exports');
  const hash=createHash('sha256').update(sessionId+':'+operation_id).digest('hex');
  const tempDir=path.join(exportDir,'.tmp-'+hash.slice(0,16));
  return {artifactDir,exportDir,tempDir,tempDownloadPath:path.join(tempDir,'export'),fileName};
}

export function tableExportError(error,code='TABLE_EXPORT_DIRECTORY_INVALID') {
  return /^(?:TABLE_EXPORT|TABLE_LAYOUT)_[A-Z_]+$/.test(error.message)?error:Error(code,{cause:error});
}

function directoryFs(run) {
  try { return run(); }
  catch (error) { throw tableExportError(error); }
}

export function requireExportDirectory(directory) {
  const stat=directoryFs(()=>fs.lstatSync(directory,{throwIfNoEntry:false}));
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw Error('TABLE_EXPORT_DIRECTORY_INVALID');
}

export function checkExportTarget(target,overwrite) {
  const stat=directoryFs(()=>fs.lstatSync(target,{throwIfNoEntry:false}));
  if (stat && (overwrite!==true || !stat.isFile())) throw Error('TABLE_EXPORT_EXISTS');
}

export function checkExportDirectory(ref,expected) {
  if (directoryFs(()=>fs.realpathSync(ref)===expected && fs.statSync(ref).isDirectory())) return;
  throw Error('TABLE_EXPORT_DIRECTORY_INVALID');
}

export function openTableExportDirectory({artifactDir,exportDir}) {
  requireExportDirectory(artifactDir);
  requireExportDirectory(exportDir);
  if (process.platform!=='linux') {
    checkExportDirectory(exportDir,exportDir);
    return {ref:exportDir,close:()=>{}};
  }
  const flags=fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW;
  return directoryFs(()=>{
    const rootFd=fs.openSync(artifactDir,flags);
    try {
      const fd=fs.openSync('/proc/self/fd/'+rootFd+'/table-exports',flags);
      const ref='/proc/self/fd/'+fd;
      try {
        checkExportDirectory(ref,exportDir);
        return {ref,close:()=>fs.closeSync(fd)};
      } catch (error) {
        fs.closeSync(fd);
        throw error;
      }
    } finally {
      fs.closeSync(rootFd);
    }
  });
}

export function tableSignature(format) {
  const xlsx=format==='xlsx', magic=[0x50,0x4b,3,4], marker='[Content_Types].xml';
  const utf8Bom=[0xef,0xbb,0xbf];
  let size=0, zip=true, match=0, prefix='', bom=0, skippedBom=false;
  return {
    add(chunk) {
      for (const byte of chunk) {
        if (xlsx) {
          if (size<magic.length && byte!==magic[size]) zip=false;
          if (zip && match<marker.length) {
            if (byte===marker.charCodeAt(match)) match++;
            else match=byte===91?1:0;
          }
        } else if (prefix.length<32) {
          if (!skippedBom && bom<3 && byte===utf8Bom[bom]) bom++;
          else {
            if (!skippedBom && bom>0 && bom<3) prefix='?';
            skippedBom=true;
            const char=String.fromCharCode(byte);
            if (/\s/.test(char)) {
              if (prefix && !prefix.endsWith(' ')) prefix+=' ';
            } else prefix+=char;
          }
        }
        size++;
      }
    },
    finish() {
      const valid=size>0 && (xlsx?zip && match===marker.length:/^(?:<!doctype html\b|<html\b)/i.test(prefix));
      return {size,valid};
    },
  };
}

export function openExportFile(file) {
  const {O_RDONLY,O_NOFOLLOW=0,O_NONBLOCK=0}=fs.constants;
  return fs.openSync(file,O_RDONLY|O_NOFOLLOW|O_NONBLOCK);
}

export function readExportEvidence(file,format,size) {
  const fd=openExportFile(file);
  try {
    return checkExportEvidence(fd,format,size);
  } finally {
    fs.closeSync(fd);
  }
}

export function checkExportEvidence(fd,format,size) {
  const stat=fs.fstatSync(fd);
  if (!stat.isFile() || size<1 || stat.size!==size) return null;
  const signature=tableSignature(format);
  const buffer=Buffer.alloc(64*1024);
  const hash=createHash('sha256');
  let offset=0;
  while (offset<size) {
    const read=fs.readSync(fd,buffer,0,Math.min(buffer.length,size-offset),offset);
    if (!read) return null;
    const chunk=buffer.subarray(0,read);
    hash.update(chunk);
    signature.add(chunk);
    offset+=read;
  }
  if (!signature.finish().valid || fs.fstatSync(fd).size!==size) return null;
  return {sha256:hash.digest('hex'),dev:stat.dev,ino:stat.ino};
}

export function exportWarning(text) {
  return /(?:100\s*(?:[МM][БB]|M(?:i)?B)|(?:строк|столбц|rows|columns).*(?:excel|xlsx|огранич|превыш)|(?:excel|xlsx|огранич|превыш).*(?:строк|столбц|rows|columns))/iu.test(text);
}

export async function downloadTable(page,task,step,poll,signature) {
  const q=task.parameters.export;
  const point=await poll(()=>step('export_menu',q.format));
  const pending=page.waitForEvent('download',{timeout:Math.max(1,task.deadline-Date.now()-3000)});
  let transfer, failure, download;
  pending.then(value=>{transfer=value;},error=>{failure=error;});
  try {
    await page.mouse.click(point.x,point.y);
    const started=await poll(async()=>{
      if (failure) throw failure;
      const warning=await step('export_warning',q.confirm_large_export);
      if (warning?.refusal || warning?.handled || transfer) return {warning};
      return null;
    });
    if (started.warning?.refusal) throw Error(started.warning.refusal);
    if (started.warning?.handled) {
      await poll(()=>step('export_warning_closed'));
      if (!q.confirm_large_export) throw Error('TABLE_EXPORT_CONFIRMATION_REQUIRED');
    }
    download=await pending;
    const check=signature(q.format);
    const stream=await download.createReadStream();
    for await (const chunk of stream) check.add(chunk);
    const {size,valid}=check.finish();
    if (!valid) throw Error('TABLE_EXPORT_INVALID_SIGNATURE');
    await poll(()=>step('export_done'));
    // The host verifies the staged download before writing to the admitted directory.
    await download.saveAs(task.exportStaging);
    return {format:q.format,file_name:q.file_name,size_bytes:size,signature_verified:true,
      format_signature:q.format==='xlsx'?'zip_ooxml':'html'};
  } finally {
    if (download ?? transfer) {
      await (download??transfer).delete();
    }
  }
}
