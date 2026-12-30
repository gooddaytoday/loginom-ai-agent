// Host-selected Loginom directories. These are server paths, never OS homes
// or paths inferred from the authenticated account's name.
import {guardLoginomConnection} from './connection-recovery.mjs';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,lstat,chmod,rm} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {protectWindowsDirectory} from './platform.mjs';
import {fileStatIdentity} from './file-reference.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from './user-preview-budget.mjs';
const purposes = ['packages', 'inputs', 'exports'];

export function storagePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !value.startsWith('/')
      || /[\\%?#\x00-\x1f\x7f]/.test(value)
      || value.slice(1).split('/').some(part => !part || part === '.' || part === '..' || part !== part.trim())) {
    throw Error('An exact absolute Loginom storage path is required');
  }
  return value;
}

export function storageDirectories(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).length !== purposes.length
      || purposes.some(key => !Object.hasOwn(value, key))) throw Error('Explicit Loginom storage directories are required');
  return Object.freeze(Object.fromEntries(purposes.map(key => [key, storagePath(value[key])])));
}

export function requireStorageDestination(path, directories, purpose, { directory = false } = {}) {
  path = storagePath(path);
  const root = storageDirectories(directories)[purpose];
  if (!root || !(directory && path === root) && !path.startsWith(root + '/')) {
    throw Error('Destination is outside the selected Loginom directory');
  }
  if (!directory && purpose === 'packages' && !/\.lgp$/i.test(path)) throw Error('A Loginom package filename is required');
  if (!directory && purpose === 'exports' && !/\.(csv|tsv|txt|xls|xlsx|lgd)$/i.test(path)) throw Error('A CSV, TSV, TXT, XLS, XLSX or LGD filename is required');
  return path;
}

export function storageTidSuffix(name) {
  if (typeof name !== 'string' || !name || /[\/\\\x00-\x1f\x7f]/.test(name)) throw Error('Invalid Loginom entry name');
  // The matching visible label and object kind must also be checked: the
  // native TID conversion is not injective (spaces/underscores and commas).
  return name.replace(/\s/g, '_').replaceAll(',', '');
}

export function createStorageBinding({ sessionId, origin, build, documentId, account, directories }) {
  if (!['http:', 'https:'].includes(new URL(origin).protocol)) throw Error('Observed Loginom origin is required');
  if (![sessionId, documentId, account].every(v => typeof v === 'string' && v.trim() && v.length <= 200)
      || build !== '7.4.2' || new URL(origin).origin !== origin) throw Error('Observed Loginom identity is required');
  return Object.freeze({ version: 1, session_id: sessionId, origin, loginom_build: build,
    document_id: documentId, loginom_account: account, directories: storageDirectories(directories) });
}

// Every browser operation retains the account/document observed by prepare.
// This is an identity guard; destination existence is checked by native UI.
export function withStorageIdentity(code, binding, storageSession, onPendingReconnect, onStorageIdentityRefusal) {
  if (!binding) throw Error('Prepare Loginom before using the selected directories');
  // Private status/cancel/release controls touch the original Page-owned job.
  // Byte accounting and draining must continue while Loginom is disconnected;
  // the source is still checked against the captured session before caching.
  if(storageSession==='download-control')return code;
  const guard=`await (${guardLoginomConnection.toString()})(page,expected,${JSON.stringify(storageSession)});`;
  return `async page=>{
    const expected=${JSON.stringify(binding)};
    ${onStorageIdentityRefusal?`try{ ${guard} }catch{ return ${JSON.stringify(onStorageIdentityRefusal)}; }`:
      onPendingReconnect?`try{ ${guard} }catch(error){
      if(error.code!=='LOGINOM_RECONNECT_PENDING')throw error;
      return (${onPendingReconnect})(page);
    }`:guard}
    return (${code})(page);
  }`;
}

export function requireExportDestination(value, directories = null) {
  if (directories) return requireStorageDestination(value, directories, 'exports');
  // Unchanged scope for legacy acceptance profiles and catalog revisions.
  if (typeof value !== 'string' || !/^\/test-2\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9][A-Za-z0-9_.-]*\.(csv|tsv|txt|xls|xlsx|lgd)$/.test(value)
      || value.length > 512 || value.includes('..')) throw Error('Export requires an explicitly assigned CSV/TSV/TXT/XLS/XLSX/LGD in /test-2');
  return value;
}

// Browser-only observation of the complete FileStore in the exact active Files
// folder. The native exporter still checks the destination when it writes.
export async function readStorageDestination(page,task){
 return page.evaluate(({binding,workflow,directory,destination})=>{
  const fail=()=>({verified:false});
  const app=globalThis.bg?.app,main=app?.Application?.FInstance?.FMainForm;
  const connection=main?.FMapTree?.FServerConnection;
  const form=main?.Items?.Workspace?.getActiveTab?.()?.Controller?.FController,sender=form?.FFileSenderManager;
  const prep=globalThis.__loginomDockPreparationV1;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const tabs=exact(workflow.tab_tid),grids=exact(workflow.prefix+';FileStorageForm;pnlFileStorage;tbl');
  if(location.origin!==binding.origin||app?.Version!==binding.loginom_build||prep?.document!==document||prep.id!==binding.document_id
   ||connection?.Connected!==true||connection.UserName!==binding.loginom_account||main.FReconnecting===true
   ||tabs.length!==1||!tabs[0].classList.contains('x-tab-active')||grids.length!==1
   ||form?.constructor?.name!=='FileStorageForm'||sender?.constructor?.name!=='FileSenderManager'
   ||sender.CurrentDirectory!==directory+'/'||!form.FView?.el?.dom?.contains(grids[0]))return fail();
  const component=globalThis.Ext?.getCmp?.(grids[0].id),store=component?.getStore?.();
  if(component?.el?.dom!==grids[0]||store?.$className!=='bg.filedialog.FileStore'||store.isBufferedStore||store.isLoading?.()!==false)return fail();
  const records=store.getRange?.(),data=store.getData?.(),source=data?.getSource?.();
  if(!Array.isArray(records)||records.length>10000||store.getCount?.()!==records.length||store.getTotalCount?.()!==records.length
   ||!Array.isArray(data?.items)||data.items.length!==records.length||store.isFiltered?.())return fail();
  const set=new Set(records);
  if(set.size!==records.length||data.items.some(record=>!set.has(record))
   ||source&&(!Array.isArray(source.items)||source.items.length!==records.length||source.items.some(record=>!set.has(record)))
   ||records.some(record=>record?.isModel!==true||typeof record.data?.FileName!=='string'))return fail();
  const name=destination.slice(destination.lastIndexOf('/')+1);
  const matches=records.filter(({data:r})=>r.FileName===name||r.FilePath===destination||r.id===destination);
  if(matches.length>1||matches.some(({data:r})=>r.FileName!==name||r.FilePath!==destination||r.id!==destination))return fail();
  return {verified:true,destination,exists:matches.length===1};
 },task);
}

// References are minted only from native, row-bound FileStore observations in
// this prepared session. A model-supplied path/size/time is never a receipt.
export function createServerSourceRegistry({getBinding}) {
  const sources=new Map(),index=new Map();
  const entries=outcome=>outcome?.status==='SUCCEEDED'&&outcome.output?.file_storage?.status==='observed'
    ?(outcome.output.ui?.elements??[]).map(e=>e.storage_entry).filter(e=>e?.kind==='file'
      &&e.bytes_source==='native_file_store'&&Number.isSafeInteger(e.bytes)&&e.bytes>=0
      &&typeof e.mtime==='string'&&e.mtime.length>0&&e.mtime.length<=128&&typeof e.path==='string'
      &&e.path.slice(0,e.path.lastIndexOf('/'))===outcome.output.file_storage.directory):[];
  const identity=entry=>({path:entry.path,bytes:entry.bytes,mtime:entry.mtime});
  return {
    retain(outcome) {
      const binding=getBinding();if(!binding)return;
      for(const entry of entries(outcome)) {
        try{requireStorageDestination(entry.path,binding.directories,'inputs');}catch{continue;}
        // Pagination reobserves the same native row. A freshly minted token
        // would itself change the snapshot revision and invalidate every page.
        const key=JSON.stringify([binding,identity(entry)]),ref=index.get(key)??'storage-'+randomUUID();
        if(!sources.has(ref)){sources.set(ref,{binding:structuredClone(binding),...identity(entry),key});index.set(key,ref);}
        if(sources.size>10000){const oldest=sources.keys().next().value;index.delete(sources.get(oldest).key);sources.delete(oldest);}
        entry.server_source_ref=ref;
      }
    },
    peek(ref) {
      const source=sources.get(ref);
      if(!source)throw Error('Verified storage source reference is missing');
      return structuredClone(source);
    },
    markReopen(ref) {
      const source=sources.get(ref);
      if(source)source.reopen=true;
    },
    referenceForPath(path) {
      const binding=getBinding();
      const entry=[...sources.entries()].findLast(([,s])=>s.path===path&&JSON.stringify(s.binding)===JSON.stringify(binding));
      if(!entry)throw Error('LOGINOM_FILE_CHANGED: observe the delivered file in Files before switching its source');
      return entry[0];
    },
    async inspect(ref,observe) {
      const source=this.peek(ref),name=source.path.slice(source.path.lastIndexOf('/')+1);
      const roots=await observe({discover_roots:true,storage_name:name});
      const tid=roots.output?.workflow_ref?.prefix+';FileStorageForm;colName_'+storageTidSuffix(name);
      const matches=roots.output?.ui?.elements?.filter(e=>e.tid===tid)??[];
      if(roots.status!=='SUCCEEDED'||matches.length!==1||typeof matches[0].ref!=='string')
        throw Error('LOGINOM_FILE_CHANGED: storage file row is missing or ambiguous; observe the file again');
      // Roots carry only navigation refs. Read the exact row to obtain its
      // native FileStore binding; a root discovery is never source evidence.
      return this.resolve(ref,await observe({root_ref:matches[0].ref}));
    },
    resolve(ref,outcome) {
      const source=this.peek(ref),binding=getBinding();
      if(JSON.stringify(source.binding)!==JSON.stringify(binding))throw Error('LOGINOM_FILE_CHANGED: storage source account or session changed');
      const matches=entries(outcome).filter(entry=>entry.path===source.path);
      if(matches.length!==1||JSON.stringify(identity(matches[0]))!==JSON.stringify(identity(source)))
        throw Error('LOGINOM_FILE_CHANGED: native storage size/mtime or path changed; observe the file again');
      return {verified:true,kind:'storage',server_source_ref:ref,destination:source.path,bytes:source.bytes,mtime:source.mtime,
        // The durable journal serializes URL witnesses as href. Keep this
        // receipt stable across its ACK; the private binding retains origin.
        origin:new URL(binding.origin).href,account:binding.loginom_account,document_id:binding.document_id,coverage:'preview'};
    },
  };
}

// File-name filter of dock_storage_list: `*` only, case-sensitive, exactly as
// text-import verifies a source_mask against its verified sources.
export function storageListPattern(value) {
  if(value===undefined)return null;
  if(typeof value!=='string'||!value||value.length>200||/[\/\\\x00-\x1f\x7f?\[\]{}|%]/.test(value))
    throw Error('pattern is one file-name mask with * only, for example *.csv');
  return new RegExp('^'+value.split('*').map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('.*')+'$');
}

// Reads the rows of the one open Files folder. File rows keep the row-bound
// native size/mtime and the server_source_ref minted by observation; a list
// is complete only when the native FileStore count or the scroll end proves it.
// LIST_SCROLL_PX is the ui.act scroll bound. The rendered row span (from the
// whole internal page geometry, LAB-1843) keeps successive reads overlapping.
const LIST_ENTRIES=200,LIST_BYTES=24000,LIST_REPLY_ENVELOPE=512,LIST_SCROLLS=64,LIST_SCROLL_PX=1000,LIST_SEEN=4000;
export async function listStorageDirectory({destination,pattern,guard,ready,roots,read,act}) {
  const filter=storageListPattern(pattern),seen=new Map();
  let native=null,end=false,owner=null,lastTop=null,direction=null,parent=0,previous=null;
  // Loginom 7.4.2 renders the parent link as a `..` row of unknown kind
  // (LAB-1468 stage 0); it is a FileStore record but not a folder entry.
  const isUp=e=>e.label==='..'&&e.storage_entry.kind==='unknown';
  const isRow=(s,e)=>typeof e.tid==='string'&&e.tid.startsWith(s.workflow_ref?.prefix+';FileStorageForm;colName_')&&e.storage_entry;
  for(let step=0;;step++){
    guard();
    const state=await ready(async()=>{
      const r=await roots(),tables=r.ui.elements.filter(e=>e.tid===r.workflow_ref?.prefix+';FileStorageForm;pnlFileStorage;tbl');
      return tables.length===1?read({rootRef:tables[0].ref,observationId:r.observation_id,allPages:true}):null;
    },s=>s.file_storage?.status==='observed'&&s.file_storage.directory===destination
      &&s.ui.elements.filter(e=>isRow(s,e)).every(e=>isUp(e)||e.storage_entry.kind==='folder'
        ||e.storage_entry.kind==='file'&&typeof e.storage_entry.server_source_ref==='string'));
    const rows=state.ui.elements.filter(e=>isRow(state,e));
    // A scroll that rendered no previously read row may have skipped rows.
    if(previous&&!rows.some(e=>previous.has(e.storage_entry.kind+':'+e.label)))throw Error('Server storage listing skipped rows');
    previous=new Set(rows.map(e=>e.storage_entry.kind+':'+e.label));
    for(const e of rows){
      const entry=e.storage_entry;
      if(Number.isSafeInteger(entry.directory_entries))native=entry.directory_entries;
      if(isUp(e)){parent=1;continue;}
      seen.set(entry.kind+':'+e.label,entry.kind==='file'
        ?{name:e.label,kind:'file',path:entry.path,bytes:entry.bytes,mtime:entry.mtime,server_source_ref:entry.server_source_ref}
        :{name:e.label,kind:'folder',path:(destination==='/'?'':destination)+'/'+e.label});
    }
    // The reply is bounded separately (LIST_ENTRIES/LIST_BYTES). Reading stops
    // only at the native count, the scroll end or LIST_SCROLLS (~2700 rows of
    // 24 px), so sorted-last files of a 1000+ entry folder are reached.
    if(native!==null&&seen.size+parent>=native||seen.size>=LIST_SEEN)break;
    const anchors=rows.filter(e=>e.scroll&&e.allowed_actions?.includes('scroll')&&e.interaction?.state==='point_observed');
    const scroll=anchors[0]?.scroll;
    if(!scroll||step>=LIST_SCROLLS)break;
    if(owner===null){owner=scroll.ref;direction=scroll.top>0?'up':'down';}
    if(scroll.ref!==owner||anchors.some(a=>a.scroll.ref!==owner))throw Error('Server storage listing scroll owner changed');
    if(lastTop!==null&&(direction==='up'?scroll.top>=lastTop:scroll.top<=lastTop))throw Error('Server storage listing scroll did not advance');
    if(direction==='up'&&scroll.top===0){direction='down';lastTop=null;}
    if(direction==='down'&&scroll.top>=scroll.max_top){end=true;break;}
    // Step by the observed row span minus one row, so successive reads overlap.
    const boxes=rows.map(e=>e.bounding_box).filter(b=>b&&b.height>0);
    const span=boxes.length?Math.max(...boxes.map(b=>b.y+b.height))-Math.min(...boxes.map(b=>b.y))-Math.max(...boxes.map(b=>b.height)):0;
    const stride=span>0?Math.min(LIST_SCROLL_PX,span):LIST_SCROLL_PX/2;
    const delta=direction==='up'?-Math.min(stride,scroll.top):Math.min(stride,scroll.max_top-scroll.top);
    lastTop=scroll.top;await act(state,anchors[0],'scroll',{delta_y:delta});
  }
  const order=(a,b)=>a.name<b.name?-1:a.name>b.name?1:0,all=[...seen.values()];
  const folders=all.filter(e=>e.kind==='folder').sort(order),files=all.filter(e=>e.kind==='file').sort(order);
  const matched=filter?files.filter(e=>filter.test(e.name)):files;
  let entries=[...matched,...folders],truncated=false;
  if(entries.length>LIST_ENTRIES){entries=entries.slice(0,LIST_ENTRIES);truncated=true;}
  // UTF-8 bytes of the whole reply (Cyrillic names are 2 bytes per letter);
  // LIST_REPLY_ENVELOPE covers the executor fields around output.
  const reply=()=>({directory:destination,...(pattern!==undefined?{pattern}:{}),entries,files_matched:matched.length,
    files_other:files.length-matched.length,folders:folders.length,native_entry_count:native,
    complete:native!==null?seen.size+parent>=native:end,truncated,
    next_step:matched.length>16?'More than 16 matching files: a text-import mask accepts at most 16 verified sources; narrow the pattern.'
      :'1 matching file: imports.text with source kind:"storage" and its server_source_ref. 2-16 files of one structure: ONE imports.text with settings.source.source_mask "<directory>/<pattern>" and source kind:"verified_sources" listing these refs in name order.'});
  // The delivered MCP reply carries the receipt twice: as escaped text and as structuredContent.
  const wire=value=>{const text=JSON.stringify(value);return Buffer.byteLength(JSON.stringify(text))+Buffer.byteLength(text);};
  while(entries.length&&(Buffer.byteLength(JSON.stringify(reply()))+LIST_REPLY_ENVELOPE>LIST_BYTES
    ||wire(reply())+3*LIST_REPLY_ENVELOPE>USER_PREVIEW_WIRE_BUDGET)){entries.pop();truncated=true;}
  return reply();
}

const sourceId={type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9_.:-]+$'};
export const importSourceSchema={oneOf:[
  {type:'object',properties:{kind:{const:'storage'},server_source_ref:sourceId},required:['kind','server_source_ref'],additionalProperties:false},
  {type:'object',properties:{kind:{const:'verified_delivery'},artifact_id:sourceId,upload_operation_id:sourceId,
    bytes:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},
    required:['artifact_id','upload_operation_id'],additionalProperties:false},
]};
export function validateImportSource(source) {
  const id=value=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(value);
  const valid=source&&typeof source==='object'&&!Array.isArray(source)&&(source.kind==='storage'
    ?Object.keys(source).sort().join(',')==='kind,server_source_ref'&&id(source.server_source_ref)
    :(source.kind===undefined||source.kind==='verified_delivery')
      &&Object.keys(source).every(k=>['kind','artifact_id','upload_operation_id','bytes','sha256'].includes(k))
      &&id(source.artifact_id)&&id(source.upload_operation_id)
      &&(source.bytes===undefined||Number.isSafeInteger(source.bytes)&&source.bytes>=0)
      &&(source.sha256===undefined||typeof source.sha256==='string'&&/^[a-f0-9]{64}$/.test(source.sha256)));
  if(!valid)throw Error('Verified source identity required: storage reference or verified delivery IDs');
}

export function serverDownloadBudget(bytes) {
  if(!Number.isSafeInteger(bytes)||bytes<0)throw Error('Native server size is required');
  // Local hard ceiling at 1 MiB/s, including validation and the disk copy.
  // Actual Chromium byte growth renews the shorter no-progress allowance.
  return Math.min(7200000,120000+Math.ceil(bytes/(1024*1024)*1000));
}

export function requireServerDownloadFormat(path) {
  if(!/\.(csv|tsv|txt|xls|xlsx)$/i.test(path))throw Error('LOGINOM_DOWNLOAD_FORMAT_UNSUPPORTED');
}

// The browser writes to disk; the registry transports only paths and metadata.
// Cache identity is private authority for the backend exact-scan receipt.
export function createServerDownloadRegistry({directory,inspect,download,recover,now=Date.now,navigationPending=()=>true,withSource=(_ref,_options,read)=>read()}) {
  const jobs=new Map();
  const native=s=>JSON.stringify([s.destination,s.bytes,s.mtime,s.origin,s.account,s.document_id]);
  const find=id=>{const job=jobs.get(id);if(!job)throw Error('Unknown server download operation');return job;};
  const unresolvedNavigation=job=>job.navigationOperationId&&navigationPending(job.navigationOperationId);
  const cleanupComplete=job=>job.state==='settled'&&job.cleanup!==false&&!unresolvedNavigation(job);
  const snapshot=(job,onWorkflowReturn)=>{
    if(job.status==='SUCCEEDED'&&job.workflowReturn==='refused')onWorkflowReturn?.(job.workflowReturn);
    return {result_version:'user-v1',operation_id:job.request.operation_id,state:job.state,
      ...(job.status?{status:job.status}:{}),action_key:'storage.download',phase:job.phase,
      cancel_requested:job.controller.signal.aborted,cleanup_complete:cleanupComplete(job),
      effect_possible:!!job.navigationOperationId,progress:{bytes:job.bytes??0,total_bytes:job.source?.bytes??null,
        elapsed_ms:Math.max(0,now()-job.started),deadline_at:job.deadline??null,
        byte_progress:'native_blob_or_chromium_received_bytes'},output:job.output??{},error:job.error??null,
      ...(unresolvedNavigation(job)?{next_step:{tool:'dock_operation_inspect',arguments:{operation_id:job.navigationOperationId},
        instruction:'Inspect this navigation operation, then follow its recovery steps.'}}:{})};
  };
  const remove=async job=>{if(job.directory)await rm(job.directory,{recursive:true,force:true});};
  return {
    get busy(){return [...jobs.values()].some(j=>j.state==='running');},
    // The executor owns the navigation gate and admits read-only recovery.
    get unsettled(){return [...jobs.values()].some(j=>j.state==='running'||j.cleanup===false);},
    start(request,{onWorkflowReturn}={}) {
      if(!request||Object.keys(request).some(k=>!['operation_id','server_source_ref'].includes(k))
        ||![request.operation_id,request.server_source_ref].every(v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(v)))
        throw Error('Server download requires operation_id and server_source_ref only');
      const old=jobs.get(request.operation_id);
      if(old){if(old.request.server_source_ref!==request.server_source_ref)throw Error('Download ID has different parameters');return snapshot(old,onWorkflowReturn);}
      if(this.unsettled)throw Error('Another server download is running or its cleanup is unconfirmed');
      if(jobs.size>=128)throw Error('Server download capacity reached');
      const job={request:structuredClone(request),state:'running',phase:'validating',controller:new AbortController(),started:now()};
      jobs.set(request.operation_id,job);
      job.completion=(async()=>{
        let timer;
        const arm=()=>{
          clearTimeout(timer);
          // Native Blob bytes can be complete while Chromium/saveAs still
          // finalizes the copy. Keep the original absolute deadline then;
          // no further byte growth is possible or required for this stage.
          const stalledAt=job.bytes===job.source.bytes?job.deadline:job.lastProgress+120000;
          const deadline=Math.min(job.deadline,stalledAt);
          const code=job.deadline<=stalledAt?'LOGINOM_DOWNLOAD_DEADLINE':'LOGINOM_DOWNLOAD_NO_PROGRESS';
          if(now()>=deadline){job.controller.abort(Error(code));return;}
          timer=setTimeout(()=>job.controller.abort(Error(code)),deadline-now());
        };
        try {
          const {after,copy}=await withSource(request.server_source_ref,{signal:job.controller.signal,
            onWorkflowReturn:state=>{job.workflowReturn=state;}},async()=>{
            job.source=await inspect(request.server_source_ref,{signal:job.controller.signal,storageSession:'capture'});job.controller.signal.throwIfAborted();
            job.deadline=job.started+serverDownloadBudget(job.source.bytes);
            if(now()>=job.deadline)throw Error('LOGINOM_DOWNLOAD_DEADLINE');
            job.lastProgress=job.started;arm();job.controller.signal.throwIfAborted();
            requireServerDownloadFormat(job.source.destination);
            await mkdir(directory,{recursive:true,mode:0o700});
            const root=await lstat(directory);
            // Windows reports POSIX-like 0o777 for every directory: privacy is
            // its ACL. Replace inherited access with the current user and SYSTEM
            // only after refusing links (icacls would act on a link target).
            if(root.isSymbolicLink()||!root.isDirectory()||process.platform!=='win32'&&(root.mode&0o077)!==0)throw Error('LOGINOM_DOWNLOAD_CACHE_NOT_PRIVATE');
            try{protectWindowsDirectory(directory);}catch{throw Error('LOGINOM_DOWNLOAD_CACHE_NOT_PRIVATE');}
            job.directory=await mkdtemp(join(directory,'source-'));await chmod(job.directory,0o700);
            job.path=join(job.directory,basename(job.source.destination));job.phase='downloading';
            await download({source:structuredClone(job.source),path:job.path,operation_id:request.operation_id,
              signal:job.controller.signal,deadline:job.deadline,onProgress:bytes=>{
                // Check expiry before accepting growth: late or repeated status
                // replies cannot revive a stalled transfer.
                arm();job.controller.signal.throwIfAborted();
                if(!Number.isSafeInteger(bytes)||bytes<0||bytes>job.source.bytes)throw Error('LOGINOM_DOWNLOAD_FAILED');
                if(bytes>(job.bytes??0)){job.bytes=bytes;job.lastProgress=now();arm();}
              }});
            job.controller.signal.throwIfAborted();job.phase='verifying';
            const after=await inspect(request.server_source_ref,{signal:job.controller.signal,deadline:job.deadline,
              storageSession:'verify',operation_id:request.operation_id}),copy=await lstat(job.path);
            if(native(after)!==native(job.source)||!copy.isFile()||copy.isSymbolicLink()||copy.size!==job.source.bytes)
              throw Error('LOGINOM_FILE_CHANGED');
            await chmod(job.path,0o600);job.identity=fileStatIdentity(await lstat(job.path,{bigint:true}));
            job.controller.signal.throwIfAborted();
            if(now()>=job.deadline)throw Error('LOGINOM_DOWNLOAD_DEADLINE');
            clearTimeout(timer);
            return {after,copy};
          });
          job.bytes=copy.size;job.status='SUCCEEDED';job.phase='cached';
          job.output={path:job.path,server_source_ref:request.server_source_ref,bytes:copy.size,
            native_size:after.bytes,native_mtime:after.mtime,coverage:'downloaded_copy',
            next_step:'loginom_file_profile on path, then loginom_file_scan and loginom_file_sample. Upload only the sample; switch back to the original storage ref.'};
        }catch(error){
          job.navigationOperationId=error.storageNavigationOperationId;
          job.status=job.navigationOperationId?'AMBIGUOUS':'FAILED';job.phase='failed';
          job.error=job.navigationOperationId?{code:'STORAGE_SOURCE_REFUSED',message:'Server storage navigation was not confirmed.'}
            :{code:job.controller.signal.aborted?(['LOGINOM_DOWNLOAD_DEADLINE','LOGINOM_DOWNLOAD_NO_PROGRESS'].includes(job.controller.signal.reason?.message)
            ?job.controller.signal.reason.message:'LOGINOM_DOWNLOAD_CANCELLED'):/^LOGINOM_[A-Z_]+$/.test(error.message)?error.message:'LOGINOM_DOWNLOAD_FAILED',
            message:'Server cache is invalid; no full calculation is authorized. Observe the original file and start a new operation.'};
          if(['browser_start_refused','save_failed','browser_transfer_failed'].includes(error.details?.reason))
            job.error.details={reason:error.details.reason,...(/^[A-Z_]{1,80}$/.test(error.details.code??'')?{code:error.details.code}:{})};
          if(error.cleanupUnconfirmed)job.browserUnsettled=true;
          try{if(job.browserUnsettled)throw Error('Browser transfer is unsettled');await remove(job);}
          catch{job.cleanup=false;job.output={cleanup_error:{code:'LOGINOM_DOWNLOAD_CLEANUP_FAILED',message:'Partial cache cleanup failed or browser transfer is unsettled'}};}
        }finally{clearTimeout(timer);job.state='settled';}
      })();
      return snapshot(job);
    },
    status:(id,{onWorkflowReturn}={})=>snapshot(find(id),onWorkflowReturn),
    async wait(id,{timeoutMs=1000,signal,onWorkflowReturn}={}) {
      if(!Number.isInteger(timeoutMs)||timeoutMs<0||timeoutMs>60000)throw Error('Download wait must be 0..60000 ms');
      signal?.throwIfAborted();const job=find(id);let timer,abort;
      try{await Promise.race([job.completion,new Promise((resolve,reject)=>{
        timer=setTimeout(resolve,timeoutMs);
        if(signal){abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});}
      })]);return snapshot(job,onWorkflowReturn);}
      finally{clearTimeout(timer);if(abort)signal.removeEventListener('abort',abort);}
    },
    cancel(id,{onWorkflowReturn}={}){const job=find(id);if(job.state==='running')job.controller.abort(Error('LOGINOM_DOWNLOAD_CANCELLED'));return snapshot(job,onWorkflowReturn);},
    async bind(source,receipt) {
      if(!receipt||receipt.basis!=='backend_exact_scan'||receipt.bytes!==source.bytes
        ||!/^[a-f0-9]{64}$/.test(receipt.sha256??''))return source;
      for(const job of jobs.values()) {
        if(job.status!=='SUCCEEDED'||job.phase!=='cached'||native(job.source)!==native(source)
          ||receipt.identity?.canonical_path!==job.path||JSON.stringify(localIdentity(receipt.identity))!==JSON.stringify(job.identity))continue;
        const copy=await lstat(job.path,{bigint:true}).catch(()=>null);
        if(!copy||copy.isSymbolicLink()||!copy.isFile()||JSON.stringify(fileStatIdentity(copy))!==JSON.stringify(job.identity))return source;
        return {...source,sha256:receipt.sha256,cache_binding:{server_source_ref:source.server_source_ref,
          download_source_ref:job.source.server_source_ref,native_size:source.bytes,native_mtime:source.mtime,copy_bytes:Number(copy.size),identity:receipt.identity}};
      }
      return source;
    },
    async cleanup(id) {
      const selected=id?[find(id)]:[...jobs.values()];
      for(const job of selected)if(job.state==='running')job.controller.abort(Error('LOGINOM_DOWNLOAD_CANCELLED'));
      await Promise.all(selected.map(j=>j.completion));
      for(const job of selected){
        if(job.browserUnsettled){if(!recover)throw Error('Original browser download cleanup is unconfirmed');await recover(job.request.operation_id);job.browserUnsettled=false;}
        await remove(job);job.phase='removed';job.output={cache_removed:true};job.cleanup=true;
      }
      const complete=selected.every(cleanupComplete);
      return {result_version:'user-v1',operation_id:id??'storage-cache-cleanup',status:complete?'SUCCEEDED':'AMBIGUOUS',
        cleanup_complete:complete,output:{cache_removed:true}};
    },
  };
}

function localIdentity(identity) {
  return {size:identity?.size,mtime:identity?.mtime,ctime:identity?.ctime,file_id:identity?.file_id};
}

const downloadId={type:'string',minLength:1,maxLength:128,pattern:'^[A-Za-z0-9_.:-]+$'};
export const serverDownloadTools=[
  {name:'dock_storage_list',description:'List one server folder in the assigned inputs directory when file names are unknown. Navigates the native Files UI to the exact folder path; returns files with native size/mtime and a server_source_ref each (the same proof as dock_storage_source), then subfolders. Optional pattern filters file names with * only (e.g. *.csv), like source_mask. Read-only: never uploads, imports, creates or deletes. Bounded: complete:false or truncated:true means entries may be missing.',
    properties:{operation_id:downloadId,path:{type:'string',minLength:1,maxLength:1024},pattern:{type:'string',minLength:1,maxLength:200}},required:['operation_id','path']},
  {name:'dock_storage_source',description:'Locate an existing CSV/TSV/TXT/XLSX by its exact path in the assigned inputs directory. Navigates the native Files UI and returns an opaque server_source_ref with native size/mtime. Does not upload or import. Use this before preview/download when the CLI starts on the workflow graph.',
    properties:{operation_id:downloadId,path:{type:'string',minLength:1,maxLength:1024}},required:['operation_id','path']},
  {name:'dock_storage_download_start',description:'Download an observed server_source_ref once to a private local cache through the authenticated browser. First call dock_storage_source to open its exact Files directory (also after a preview returned to the graph). Asynchronous: status/wait/cancel use the SAME operation_id. Native size/mtime and copy size are checked before authorizing local profiling. Never uploads the full file. Received native Blob or Chromium bytes renew a 120-second no-progress limit within a size-derived hard deadline; disk-copy completion is verified separately.',
    properties:{operation_id:downloadId,server_source_ref:downloadId},required:['operation_id','server_source_ref']},
  {name:'dock_storage_download_status',description:'Read the original server download progress and terminal cache path.',properties:{operation_id:downloadId},required:['operation_id']},
  {name:'dock_storage_download_wait',description:'Wait at most 60 seconds for the original download; a wait timeout does not cancel it.',properties:{operation_id:downloadId,timeout_ms:{type:'integer',minimum:0,maximum:60000}},required:['operation_id']},
  {name:'dock_storage_download_cancel',description:'Cancel the original download. Wait for cleanup_complete before another browser action.',properties:{operation_id:downloadId},required:['operation_id']},
  {name:'dock_storage_download_cleanup',description:'Remove this completed cache after the full calculation, or cancel and drain its transfer before removing partials.',properties:{operation_id:downloadId},required:['operation_id']},
].map(({properties,required,...tool})=>({...tool,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint:tool.name==='dock_storage_list',destructiveHint:false,openWorldHint:false}}));

export const isServerDownloadTool=name=>serverDownloadTools.some(tool=>tool.name===name);
