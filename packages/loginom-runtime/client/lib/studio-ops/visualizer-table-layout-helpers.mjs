import * as fs from 'node:fs';
import * as path from 'node:path';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';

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
  const c=q.columns;
  if (c && (['hide','show','order','pin','unpin'].some(key=>c[key] && c[key].length!==new Set(c[key]).size)
    || c.show_row_number===false && c.show_record_number===false || c.order && c.restore_order
    || c.hide?.some(n=>c.show?.includes(n) || c.pin?.includes(n))
    || c.pin?.some(n=>c.unpin?.includes(n))))
    throw Error('TABLE_LAYOUT_INVALID: conflicting column settings');
  const names=q.format?.columns?.map(c=>c.column)??[];
  if (names.length!==new Set(names).size) throw Error('TABLE_FORMAT_INVALID: duplicate column');
  for (const c of q.format?.columns??[]) {
    const standard=Object.keys(formatKeys).some(k=>Object.hasOwn(c,k));
    if (['alignment','horizontal_alignment','vertical_alignment','negative_values_red'].some(k=>Object.hasOwn(c,k)))
      throw Error('TABLE_FORMAT_UNSUPPORTED: alignment and negative-value color');
    if (c.width!=null && (!Number.isFinite(c.width) || c.width<0 || c.width>1000)
      || c.width!=null && c.width!==0 && c.reset_width || c.decimals<0
      || c.currency==='' || standard && (c.custom_mask || c.date_preset)
      || c.custom_mask && c.date_preset || c.reset_format && (standard || c.custom_mask || c.date_preset))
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
    const visible=c.hide?.includes(name)?false:c.show_all || c.show?.includes(name)?true:row.visible;
    const pinned=c.pin?.includes(name)?true:c.unpin_all || c.unpin?.includes(name)?false:row.pinned;
    return {name,visible,pinned};
  });
  if (q.action==='columns' && (!next.some(row=>row.visible && !row.pinned)
    || c.pin?.some(name=>!next.find(row=>row.name===name)?.visible))) return {refusal:'TABLE_LAYOUT_INVALID'};
  for (const f of q.format?.columns??[]) {
    const type=byName.get(f.column).data_type;
    const num=[3,4].includes(type);
    const standard=Object.keys(formatKeys).some(k=>k in f);
    if (standard && !num || f.date_preset && type!==2 || (f.custom_mask || f.reset_format) && !num && type!==2)
      return {refusal:'TABLE_FORMAT_UNSUPPORTED'};
  }
  return {rows:[...next.filter(row=>row.pinned),...next.filter(row=>!row.pinned)],flags:nextFlags};
}

export function editFormat({cmp,record,select,set},patch,formatKeys) {
  const {width,reset_width,reset_format,custom_mask,date_preset}=patch;
  const expected={};
  select(record);
  if (width!==undefined || reset_width) {
    const widthField=cmp('edtWidth');
    set(widthField,width>0?width:0);
    if (widthField.isValid?.()!==true) throw Error('TABLE_FORMAT_INVALID');
    expected.width=width>0?width:null;
    expected.auto_width=expected.width===null;
  }
  if (reset_format) {
    const toggle=cmp('chb','cntFormat;cnt-1');
    if (toggle?.getValue?.()) set(toggle,false);
    return {expected:{...expected,use_custom_format:false,display_format:null}};
  }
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
  return {expected,sample:cmp('edtSampleResult')?.getValue?.()};
}

export function exportPath({format,destination_path,overwrite},base) {
  const invalid=()=>{throw Error('TABLE_EXPORT_PATH_INVALID');};
  if (typeof destination_path!=='string' || !destination_path.trim() || destination_path.includes('\0')
    || !(format==='xlsx'?['.xlsx']:['.html','.htm']).includes(path.extname(destination_path).toLowerCase())
    || destination_path.split(/[\\/]/).includes('..')) invalid();
  const root=base??fs.realpathSync(process.cwd());
  const resolved=path.resolve(root,destination_path);
  const rel=path.relative(root,resolved);
  if (!rel || rel==='..' || rel.startsWith('..'+path.sep) || path.isAbsolute(rel)) invalid();
  const parent=path.dirname(resolved);
  try {
    if (parent!==fs.realpathSync(parent) || !fs.statSync(parent).isDirectory()) invalid();
  } catch {
    invalid();
  }
  checkExportTarget(resolved,overwrite);
  return resolved;
}

export function checkExportTarget(target,overwrite) {
  let stat;
  try {
    stat=fs.lstatSync(target,{throwIfNoEntry:false});
  } catch {
    throw Error('TABLE_EXPORT_PATH_INVALID');
  }
  if (stat && (overwrite!==true || !stat.isFile())) throw Error('TABLE_EXPORT_EXISTS');
}

const linux=process.platform==='linux';
const directoryFlags=fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW;

export function checkExportDirectory(ref,expected) {
  try {
    if (fs.realpathSync(ref)===expected && fs.statSync(ref).isDirectory()) return;
  } catch (cause) {
    throw Error('TABLE_EXPORT_PATH_INVALID',{cause});
  }
  throw Error('TABLE_EXPORT_PATH_INVALID');
}

function openExportDirectory(ref) {
  if (!linux) {
    checkExportDirectory(ref,ref);
    return {ref,close:()=>{}};
  }
  const fd=fs.openSync(ref,directoryFlags);
  return {ref:`/proc/self/fd/${fd}`,close:()=>fs.closeSync(fd)};
}

export function openExportParent(root,parent) {
  const relative=path.relative(root,parent);
  if (relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))
    throw Error('TABLE_EXPORT_PATH_INVALID');
  if (!linux) return openExportDirectory(parent);
  let dir;
  try {
    dir=openExportDirectory(root);
    // Keep each directory anchored until the next component is open.
    for (const part of relative.split(path.sep).filter(Boolean)) {
      const next=openExportDirectory(path.join(dir.ref,part));
      dir.close();
      dir=next;
    }
    checkExportDirectory(dir.ref,parent);
    return dir;
  } catch (cause) {
    dir?.close();
    throw Error('TABLE_EXPORT_PATH_INVALID',{cause});
  }
}

export function createExportStaging(root,artifacts) {
  for (const candidate of [artifacts,tmpdir()]) {
    if (!candidate) continue;
    let canon;
    try {
      canon=fs.realpathSync(candidate);
      const relative=path.relative(root,canon);
      if (!(relative==='..' || relative.startsWith('..'+path.sep) || path.isAbsolute(relative))) continue;
      checkExportDirectory(canon,canon);
    } catch {
      continue;
    }
    return fs.mkdtempSync(path.join(canon,'.table-export-'));
  }
  throw Error('TABLE_EXPORT_PATH_INVALID');
}

export function publishExport(stagedFd,dir,target,overwrite) {
  const parent=path.dirname(target);
  const destRef=path.join(dir.ref,path.basename(target));
  checkExportTarget(destRef,overwrite);
  checkExportDirectory(dir.ref,parent);
  const writeRef=path.join(dir.ref,'.table-export-'+randomBytes(6).toString('hex')+'.tmp');
  const flags=fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW??0);
  const fd=fs.openSync(writeRef,flags,0o600);
  try {
    try {
      const buffer=Buffer.alloc(64*1024);
      let offset=0, read;
      while ((read=fs.readSync(stagedFd,buffer,0,buffer.length,offset))>0) {
        fs.writeFileSync(fd,buffer.subarray(0,read));
        offset+=read;
      }
    } finally {
      fs.closeSync(fd);
    }
    checkExportTarget(destRef,overwrite);
    checkExportDirectory(dir.ref,parent);
    if (overwrite===true) fs.renameSync(writeRef,destRef);
    else fs.linkSync(writeRef,destRef);
  } finally {
    fs.rmSync(writeRef,{force:true});
  }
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

export function readExportSignature(file,format,size) {
  const fd=openExportFile(file);
  try {
    return checkExportSignature(fd,format,size);
  } finally {
    fs.closeSync(fd);
  }
}

export function checkExportSignature(fd,format,size) {
  const stat=fs.fstatSync(fd);
  if (!stat.isFile() || stat.size!==size) return false;
  const signature=tableSignature(format);
  const buffer=Buffer.alloc(64*1024);
  let read;
  do {
    read=fs.readSync(fd,buffer);
    signature.add(buffer.subarray(0,read));
  } while (read);
  const result=signature.finish();
  return result.valid && result.size===size;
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
    return {format:q.format,destination_path:q.destination_path,size_bytes:size,signature_verified:true,
      format_signature:q.format==='xlsx'?'zip_ooxml':'html'};
  } finally {
    if (download ?? transfer) {
      await (download??transfer).delete();
    }
  }
}
