import {sqliteCode, sqlitePatch, sqliteSettings, validSqliteReceipt} from './connection-sqlite.mjs';
import {configureRest, restSurface, restVendor, validateRestUrl} from './connection-rest.mjs';
import {configureXsd, xsdSurface, validateXsdPath} from './connection-xsd.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const guid = {type:'string', pattern:'^([0-9a-fA-F-]{36}|\\{[0-9a-fA-F-]{36}\\})$'};
const label = {type:'string', minLength:1, maxLength:200};
const database = {type:'string', minLength:1, maxLength:512};
const shape = (properties, required = Object.keys(properties)) => ({
  type:'object', additionalProperties:false, properties, required,
});
const actions = ['create','update','read','set_active','add_reference','create_rest','create_xsd','read_sqlite','update_sqlite','cancel_sqlite','test_sqlite','connect_sqlite'];
const webAddress = {type:'string',minLength:1,maxLength:2048};
const xsdPath = {type:'string',minLength:1,maxLength:1024};
const authentication = {enum:['none','basic'],description:'Required for create_rest. Use none only when the user explicitly requests «Не требуется». Basic is rejected before opening Studio.'};
const providers = {create_rest:'rest',create_xsd:'xsd'};
const fields = {
  create:['label','mode','database'],
  create_rest:['label','base_url','authentication'],
  create_xsd:['label','xsd_path'],
  update:['connection_id','label','database'],
  test_sqlite:['connection_id','label','settings','file_picker'],
  cancel_sqlite:['connection_id','label','settings','file_picker'],
  update_sqlite:['connection_id','label','settings','file_picker','accept_empty','refresh_title'],
  read_sqlite:['connection_id','label'],
  connect_sqlite:['connection_id','label','settings'],
  read:['connection_id','label'],
  set_active:['connection_id','label','active'],
  add_reference:['connection_id','label'],
};
const actionKey = 'connection.card';
const limits = {cards:200,nodes:200,links:400};

// SQLite values are plain IDs or Studio storage paths, never connection URIs.
function sqliteValue(value, mode, allowEmpty=false, allowRelative=false) {
  if (typeof value!=='string' || value.length>512) return false;
  if (allowEmpty && (value==='' || mode!=='file' && /^ +$/.test(value))) return true;
  if (value.trim()!==value || !value) return false;
  // The Studio list exposes the path without the memory flag.
  const absolute = value.startsWith('/');
  const memoryId = value===':memory:' || /^[\p{L}\p{N}_.! -]+$/u.test(value) || /^[A-Za-z0-9/_.]+$/.test(value);
  if (mode==='memory') return !absolute && memoryId;
  if (mode===undefined && !absolute && memoryId) return true;
  const segment = part => /^[\p{L}\p{N}_. -]+$/u.test(part)
    && part!=='.' && part!=='..' && part.trim()===part;
  return (absolute || allowRelative) && value.slice(absolute?1:0).split('/').every(segment);
}

function connectionGuid(value) {
  return typeof value==='string' && /^(?:\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value)
    ? value.replace(/[{}]/g,'').toLowerCase() : null;
}

export const connectionCardOp = {
  tool:{
    name:'dock_connection_card',
    description:'Manage one connection in the prepared module scenario. Select an exact label or connection_id (GUID). SQLite create needs label, mode memory/file and database (ID or Studio storage path). For create_rest, ask the user to specify authentication if it is missing. Only an explicit request for «Не требуется» permits authentication none and creates one inactive REST GET card with an unused label and nonsecret base_url, without contacting the service. Refuse Basic before opening Studio or creating a card because Studio cannot verify that the password field is empty. Do not substitute none. Use create_xsd with an unused label and one synthetic xsd_path in your prepared inputs directory for a local schema test. The user’s chat history can retain base_url and xsd_path. Use only nonsecret values, without private URLs, keys, tokens or other confidential data. Update an inactive SQLite memory ID with database. For an inactive SQLite wizard use read_sqlite, update_sqlite or cancel_sqlite with a settings patch, test_sqlite (check test_passed, discards edits) or connect_sqlite. '
      +'SQLite settings support encrypted and login_prompt (encrypted: true requires login_prompt: true and stored passwords are unsupported), and on SQLITE_PASSWORD_PROMPT_REQUIRED ask the user to enter the password directly in Studio and keep it out of chat. '
      +'Testing can create a file or change WAL even after cancellation. Require explicit permission for create_if_missing. For set_active activation of a file with creation enabled, use connect_sqlite with explicit permission. Read safe fields, set_active with active, or add_reference for any existing provider. Inspect the same operation_id after uncertainty.',
    inputSchema:shape({
      operation_id:id, document_id:id, workflow_id:id, action:{enum:actions},
      connection_id:guid, label, mode:{enum:['memory','file']}, database, active:{type:'boolean'},
      base_url:webAddress, authentication, xsd_path:xsdPath, file_picker:{enum:['open','cancel']}, accept_empty:{type:'boolean'}, refresh_title:{type:'boolean'},
      settings:sqlitePatch,
    },['operation_id','document_id','workflow_id','action']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{
    action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:30_000,
    output_schema:shape({
      document_id:id, workflow_id:id, action:{enum:actions}, connection_id:guid,
      provider:{enum:['sqlite','rest','xsd','warehouse','soap','other']}, active:{type:'boolean'}, database,
      enabled:shape(Object.fromEntries(['without_client','clear_pool','timeout','file_picker','test','finish','connect','login_prompt','login','password']
        .map(key=>[key,{type:'boolean'}]))),
      settings:sqliteSettings, tested_settings:sqliteSettings, test_passed:{type:'boolean'},
      file_creation_possible:{type:'boolean'}, journal_change_possible:{type:'boolean'},
      node_id:id, node_label:{const:'REST connection reference'}, port:{const:'Output_Connection-0'},
      method:{const:'GET'}, authentication:{const:'none'}, url_verified:{const:true},
      xsd_path_verified:{const:true}, local_test_passed:{const:true},
    },['document_id','workflow_id','action','connection_id','provider']),
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace,getStorageBinding}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    const readOnly=state?.package_ref?.read_only;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || typeof readOnly!=='boolean' || (request.action!=='read' && readOnly))
      throw Error('A matching prepared module scenario is required, with write access for changes');
    const {operation_id,document_id,workflow_id,action,...args}=request;
    const provider=providers[action];
    if (provider==='rest' && !Object.hasOwn(args,'authentication'))
      throw Error('Ask the user to choose REST GET authentication explicitly before creating a card. Use none only when the user requests «Не требуется».');
    if (provider==='rest' && args.authentication==='basic')
      throw Error('Basic authentication is unsupported for REST GET card creation because Studio cannot verify that the password field is empty. No connection card was created.');
    if (action==='connect_sqlite' && args.settings && (args.settings.create_if_missing!==true || Object.keys(args.settings).length!==1))
      throw Error('Connect can only confirm the existing create_if_missing flag. Apply all edits first.');
    const {encrypted,login_prompt}=args.settings??{};
    if (encrypted===false && login_prompt===true) throw Error('The SQLite password prompt requires encryption.');
    if (login_prompt===false && encrypted!==false) throw Error('SQLite encryption with a stored password is unsupported.');
    if (args.refresh_title && (args.settings?.title!==undefined || args.settings?.label_mode==='auto'))
      throw Error('Refresh the existing custom label without supplying another title');
    if (['update_sqlite','cancel_sqlite'].includes(action) && !args.refresh_title && !Object.keys(args.settings??{}).length) throw Error('Supply SQLite settings');
    if (args.file_picker && (args.settings?.mode!=='file' || args.file_picker==='open' && !args.settings.database
      || args.file_picker==='cancel' && action!=='cancel_sqlite')) throw Error('File picker requires a file path. Cancel only in cancel_sqlite.');
    const empty=args.settings?.database==='' || args.settings?.mode==='memory' && /^ +$/.test(args.settings.database);
    if (args.accept_empty && !empty) throw Error('Only an explicitly empty address can be left unconfigured');
    if (args.settings?.database!==undefined
      && !sqliteValue(args.settings.database,args.settings.mode,action!=='update_sqlite' || args.accept_empty))
      throw Error('Use a plain SQLite ID or Studio storage path');
    if (args.settings?.title!==undefined && (args.settings.label_mode==='auto' || !args.settings.title.trim()
      || /[;|<>"'\\\p{Cc}]/u.test(args.settings.title))) throw Error('Use a nonblank custom SQLite title without Studio delimiters');
    const creating=action==='create' || !!provider;
    if (!fields[action] || Object.keys(args).some(key=>!fields[action].includes(key))
      || (creating ? !args.label || fields[action].some(key=>!Object.hasOwn(args,key)) : Number(!!args.label)+Number(!!args.connection_id)!==1)
      || (action==='set_active' && typeof args.active!=='boolean'))
      throw Error('Supply only the arguments for the requested connection action and one exact selector');
    if (args.connection_id && !connectionGuid(args.connection_id)) throw Error('Invalid connection GUID');
    if (args.label && (!args.label.trim() || (creating && /[;|<>"'\\\p{Cc}]/u.test(args.label))))
      throw Error('Use a nonblank connection label without Studio delimiters when creating a card');
    if (['create','update'].includes(action) && !sqliteValue(args.database, args.mode??'memory'))
      throw Error('Use a nonblank SQLite database ID without a leading slash or an absolute Studio storage path for file mode');
    if (provider==='rest') validateRestUrl(args.base_url);
    const {origin,pathname}=new URL(loginomUrl);
    const parameters={document_id,workflow_id,action,...args, ...(provider?{provider}:{})};
    const checkpoint={sourceOperation:source.operation_id, sessionId:metadata.sessionId,
      account:state.loginom_account, build:state.target.loginom_build, workflow:state.workflow_ref,
      origin, pathname, readOnly};
    if (provider==='xsd') validateXsdPath(args.xsd_path,getStorageBinding(),{...checkpoint,documentId:document_id});
    // Connection labels can be generated from URLs. Keep them out of action records.
    const recordParameters={document_id,workflow_id,action};
    for (const key of ['connection_id','mode','database','active','authentication']) {
      if (Object.hasOwn(args,key)) recordParameters[key]=args[key];
    }
    return {parameters:recordParameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode(task) {
    const provider=task.parameters.provider;
    const {action,active}=task.parameters;
    const sqlite=action.endsWith('_sqlite') || action==='set_active' && active?sqliteCode():'null';
    const adapter=provider==='rest'?`{configure:${configureRest.toString()},surface:${restSurface.toString()},vendor:${JSON.stringify(restVendor)}}`
      : provider==='xsd'?`{configure:${configureXsd.toString()},surface:${xsdSurface.toString()},localFile:true}`:'null';
    return `(${operateConnection.toString()})(page,${JSON.stringify(task)},${connectionSurface.toString()},${connectionGuid.toString()},${sqliteValue.toString()},${JSON.stringify(limits)},${adapter},${sqlite})`;
  },
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const p=operation.parameters, o=outcome.output;
    const allowRelative=p.action==='read' || p.action==='set_active';
    if (o.document_id!==p.document_id || o.workflow_id!==p.workflow_id || o.action!==p.action
      || (p.connection_id && o.connection_id!==connectionGuid(p.connection_id))
      || (p.database!==undefined && (o.provider!=='sqlite' || o.database!==p.database))
      || (p.active!==undefined && o.active!==p.active)
      || !validSqliteReceipt(operation.browserTask.parameters,o)
      || (p.action==='create_rest' && (o.provider!=='rest' || o.active!==false
        || o.method!=='GET' || o.authentication!==p.authentication || o.url_verified!==true))
      || (p.action!=='create_rest' && ['method','authentication','url_verified'].some(key=>Object.hasOwn(o,key)))
      || (p.action==='create_xsd' && (o.provider!=='xsd' || o.active!==false
        || o.xsd_path_verified!==true || o.local_test_passed!==true))
      || (p.action!=='create_xsd' && ['xsd_path_verified','local_test_passed'].some(key=>Object.hasOwn(o,key)))
      || (p.action==='add_reference' && (!o.node_id || o.port!=='Output_Connection-0'))
      || (o.database!==undefined && (o.provider!=='sqlite'
        || !sqliteValue(o.database,p.mode??(p.action==='update'?'memory':undefined),false,allowRelative))))
      throw Error('The connection receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    if (!outcome.output?.action?.endsWith('_sqlite')) return outcome;
    const {database,...output}=outcome.output;
    for (const key of ['settings','tested_settings']) {
      if (!output[key]) continue;
      const {title,comment,database,...settings}=output[key];
      output[key]=settings;
    }
    return {...outcome,output};
  },
  uncertainCode:'CONNECTION_CARD_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation_id and the prepared module before making another change.',
};

async function operateConnection(page, task, surface, guid, safeDatabase, limits, adapter, sqlite) {
  const {document_id,workflow_id,action,label,mode,database,active,provider:creatingProvider}=task.parameters;
  const creating=action==='create' || !!adapter;
  let effect=false, leftScenario=false, restoring=false, canCancelWizard=false;
  let providerDialogPending=false;
  let before, target, provisional, connectionsOpening, connectionsOpened=false, fileLease, fileCleanupPending=false;
  let palettePending=false, stage='scenario', paletteDetail;
  const surfaceCode=(phase,args,opening='null')=>
    `(${surface.toString()})({task:${JSON.stringify(task)},phase:${JSON.stringify(phase)},args:${JSON.stringify(args)},guid:${guid.toString()},safeDatabase:${safeDatabase.toString()},limits:${JSON.stringify(limits)},opening:${opening},providerSurface:${adapter?.surface.toString()??'null'},vendor:${JSON.stringify(adapter?.vendor??null)},sqlite:${sqlite?.source??"null"}})`;
  const inspect=(phase,args={},opening=phase==='connectionsError'?connectionsOpening:null)=>opening
    ? opening.evaluate(Function('opening','return '+surfaceCode(phase,args,'opening')))
    : page.evaluate(surfaceCode(phase,args));
  const remaining=(deadline=task.deadline)=>{
    const ms=deadline-Date.now();
    if (ms<=0) throw Error('deadline');
    return ms;
  };
  const wait=async (read,deadline=task.deadline)=>{
    const until=Math.min(Date.now()+6500,deadline);
    for (;;) {
      remaining(until);
      const value=await read();
      if (value) return value;
      await page.waitForTimeout(Math.min(80,remaining(until)));
    }
  };
  const location=()=>inspect('location');
  const control=async (phase,args={})=>{
    const selector=await wait(()=>inspect(phase,args));
    return page.locator(selector);
  };
  const inspectPalette=async (phase,args,opening)=>{
    const result=await inspect(phase,args,opening);
    paletteDetail=result?.detail;
    return paletteDetail?null:result;
  };
  const gesture=async (phase,args={}, {method='click', options={}, mutation=false, opening, beforeClick, deadline=task.deadline}={})=>{
    const read=async()=>{
      if (phase.startsWith('palette') || phase==='referenceMenu') return inspectPalette(phase,args,opening);
      const result=await inspect(phase,args,opening);
      if (phase!=='sqliteApply') return result;
      if (result?.stage) stage=result.stage;
      return result?.selector;
    };
    const selector=await wait(read,deadline);
    const locator=page.locator(selector);
    await locator[method]({...options,trial:true,timeout:remaining(deadline)});
    if (await read()!==selector) throw Error('control changed');
    if (phase==='moduleTile' && args.entry==='connections')
      connectionsOpening=await page.evaluateHandle(surfaceCode('connectionsOpening',{selector}));
    const timeout=remaining(deadline);
    await beforeClick?.(selector);
    if (mutation) effect=true;
    await locator[method]({...options,timeout});
  };
  const confirm=async (phase,args,{allowDirectClose=false}={})=>{
    let opening;
    try {
      await gesture(phase,args,{beforeClick:async selector=>{
        opening=await page.evaluateHandle(surfaceCode(phase,{...args,captureConfirmation:selector}));
        if (!await opening.evaluate(value=>!!value)) throw Error('confirmation owner changed');
      }});
      const result=await wait(async()=>allowDirectClose && await location()==='list'
        ? 'closed' : inspect('confirm',{},opening));
      if (result!=='closed') await gesture('confirm',{}, {opening});
    } finally {
      await opening?.dispose();
    }
  };
  const releaseFile=async()=>{
    if (!fileLease) return;
    const lease=fileLease;
    fileLease=null;
    fileCleanupPending=true;
    try {
      await lease.evaluate(async value=>{
        try { if (value?.info) await globalThis.ReleaseObject(value.info,true); }
        finally { if (value?.stream) await globalThis.ReleaseObject(value.stream,true); }
      });
    } finally { await lease.dispose(); }
    fileCleanupPending=false;
  };
  const openModule=async()=>{
    if (await inspect('moduleCrumb')) {
      await gesture('moduleCrumb');
      return;
    }
    if (await inspect('navigatorToggle')) await gesture('navigatorToggle');
    await gesture('navigatorModule');
  };
  const readList=args=>inspect('list',args);
  const otherIds=rows=>rows.map(row=>row.connection_id).sort().join(',');
  const originalInventory=rows=>rows && rows.length===before.length && before.every(old=>{
    const current=rows.find(row=>row.connection_id===old.connection_id);
    return current?.provider===old.provider && current.status===old.status
      && current.database===old.database && current.match===old.match;
  });
  const restore=async()=>{
    restoring=true;
    let where=await location();
    if (!where && connectionsOpening && !connectionsOpened && await inspect('connectionsError')) {
      await gesture('connectionsError');
      await wait(async()=>await location()==='module');
      where='module';
    }
    if (where==='wizard' && canCancelWizard) {
      await confirm('wizardControl',{target,field:'btnClose'},{allowDirectClose:true});
      await wait(async()=>await location()==='list');
      where='list';
    }
    if (where==='list') {
      if (provisional) {
        // The vendor gesture adds a blank tile before the settings wizard opens.
        // Delete only that proven addition, then verify the original inventory.
        const rows=await wait(()=>readList());
        if (rows.some(row=>row.connection_id===provisional.connection_id)) {
          if (!originalInventory(rows.filter(row=>row.connection_id!==provisional.connection_id)))
            throw Error('connection inventory changed');
          await gesture('cardRow',{target:provisional});
          await confirm('listButton',{target:provisional,name:'btnDeleteConnection',rollbackIds:otherIds(rows)});
        }
        await wait(async()=>originalInventory(await readList()));
        provisional=null;
        effect=false;
      } else if (canCancelWizard && !adapter) {
        await wait(async()=>originalInventory(await readList()));
      }
      await openModule();
      await wait(async()=>await location()==='module');
      where='module';
    }
    if (where==='module') {
      await gesture('moduleTile',{entry:'scenario'},{method:'dblclick'});
      await wait(async()=>await location()==='scenario');
      where='scenario';
    }
    if (where!=='scenario') throw Error('workspace not restored');
    leftScenario=false;
  };
  const fail=(code,message)=>({code,message});
  const savedPasswordError=()=>fail('SQLITE_SAVED_PASSWORD_UNSUPPORTED',
    'SQLite cards with a saved password require enabling the password prompt or turning off encryption.');
  let error, output, providerOutput;
  try {
    if (await location()!=='scenario') throw Error('wrong scenario');
    if (adapter?.localFile) {
      stage='xsd_verify_source';
      fileCleanupPending=true;
      fileLease=await page.evaluateHandle(surfaceCode('providerPreflight',{}));
      if (!await fileLease.evaluate(value=>value?.verified===true))
        throw Error('schema safety could not be verified');
    }
    // Resolve against the unfiltered module inventory, including for links.
    leftScenario=true;
    stage='module';
    await openModule();
    stage='connections_entry';
    await gesture('moduleTile',{entry:'connections'},{method:'dblclick'});
    stage='connections_inventory';
    before=await wait(async()=>{
      const rows=await readList();
      if (!rows && await inspect('connectionsError')) throw Error('Connections navigation failed');
      return rows;
    });
    connectionsOpened=true;
    const matches=before.filter(row=>row.match);
    if (matches.length>1 || (creating && matches.length))
      error=fail('CONNECTION_LABEL_AMBIGUOUS','The label is already used or ambiguous in this module. Select an existing card by connection_id or choose an unused label.');
    else if (!creating && !matches.length)
      error=fail('CONNECTION_NOT_FOUND','The connection was not found in the complete inventory of the prepared module.');
    else if (creating && before.length>=limits.cards)
      error=fail('CONNECTION_CAPACITY','The module connection list is at the verification limit.');
    if (error) {
      await restore();
      await releaseFile();
      return receipt('NOT_APPLIED');
    }
    target=matches[0];
    if (creating) {
      stage=adapter?'provider_vendor':'sqlite_vendor';
      await gesture(adapter?'providerVendor':'sqliteVendor',adapter?{before}:{}, {method:'dblclick',mutation:true});
      stage=adapter?'provider_new_card':'sqlite_new_card';
      target=await wait(async()=>{
        const rows=await readList();
        if (!rows) return null;
        const added=rows.filter(row=>!before.some(old=>old.connection_id===row.connection_id));
        if (!added.length) return null;
        if (added.length!==1 || added[0].provider!==(creatingProvider??'sqlite')
          || (adapter ? !originalInventory(rows.filter(row=>row!==added[0]))
            : otherIds(rows.filter(row=>row!==added[0]))!==otherIds(before))) throw Error('unexpected connection addition');
        return added[0];
      });
      provisional=target;
    }
    if (adapter) {
      const openSettings=async()=>{
        await gesture('cardRow',{target});
        canCancelWizard=true;
        await gesture('listButton',{target,name:'btnConfigConnection'});
      };
      const fill=async(field,value)=>{
        const args={target,field};
        const selector=await wait(()=>inspect('providerInput',args));
        const input=page.locator(selector);
        await input.fill(value,{timeout:remaining()});
        if (await inspect('providerInput',args)!==selector) throw Error('field changed');
        await input.press('Tab',{timeout:remaining()});
        await wait(()=>inspect('providerCommit',{...args,value}));
      };
      const withDialog=async(kind,use,{deadline}={})=>{
        const args={target,kind};
        const inWizard=kind!=='test';
        let opening, confirming=false;
        const read=control=>inspect('providerDialog',{...args,control},opening);
        const click=(control,options)=>gesture('providerDialog',{...args,control},{opening,deadline,...options});
        try {
          await gesture('providerButton',args,{deadline,beforeClick:async selector=>{
            opening=await page.evaluateHandle(surfaceCode('providerOpening',{...args,selector}));
            if (!await opening.evaluate(value=>!!value)) throw Error('dialog owner changed');
            // Outer rollback needs a verified return from the child dialog.
            if (inWizard) providerDialogPending=true;
          }});
          try {
            await use({read,click,confirm:control=>click(control,{beforeClick:()=>{confirming=true;}}),
              verify:()=>inspect('providerCheck',args,opening)});
          } catch (error) {
            if (inWizard && !confirming) {
              try {
                await click('cancel',{deadline:task.deadline});
                await wait(()=>inspect('providerClosed',args,opening));
                providerDialogPending=false;
              } catch {}
            }
            throw error;
          }
          if (inWizard) providerDialogPending=false;
        } finally { await opening?.dispose(); }
      };
      stage='provider_settings';
      if (target.active!==false) throw Error('new card is not inactive');
      await openSettings();
      await adapter.configure({target,parameters:task.parameters,fill,wait,inspect,withDialog,page,remaining,stage:value=>{stage=value;}});
      stage='provider_label';
      await fill('fldLabel',label);
      stage='provider_apply';
      await gesture('providerApply',{target},{mutation:true,beforeClick:()=>{
        canCancelWizard=false;
        provisional=null;
      }});
      const readSaved=async()=>{
        const rows=await readList();
        const saved=rows?.find(row=>row.connection_id===target.connection_id);
        if (!saved || saved.provider!==creatingProvider || saved.active!==false || !saved.match) return null;
        if (!originalInventory(rows.filter(row=>row!==saved))) throw Error('connection inventory changed');
        return saved;
      };
      stage='provider_readback';
      target=await wait(readSaved);
      await openSettings();
      providerOutput=await wait(()=>inspect('providerCheck',{target,configured:true}));
      await confirm('wizardControl',{target,field:'btnClose'},{allowDirectClose:true});
      canCancelWizard=false;
      target=await wait(readSaved);
      if (adapter.localFile) {
        stage='xsd_local_test';
        await gesture('cardRow',{target});
        await withDialog('test',({click})=>click('testOk'));
        target=await wait(async()=>{
          const tested=await readSaved();
          return tested?.status==='off'?tested:null;
        });
        providerOutput={...providerOutput,local_test_passed:true};
      }
      await releaseFile();
    }
    const openSqlite=async()=>{
      await gesture('cardRow',{target});
      canCancelWizard=true;
      await gesture('listButton',{target,name:'btnConfigConnection'});
    };
    const closeSqlite=async()=>{
      await confirm('wizardControl',{target,field:'btnClose'},{allowDirectClose:true});
      canCancelWizard=false;
      await wait(async()=>await location()==='list');
    };
    const readSqlite=()=>inspect('sqliteSettings',{target});
    const verifySqlite=async(expected,unchanged=false)=>{
      stage='sqlite_verify_card';
      target=await wait(async()=>{
        const rows=await readList();
        const saved=rows?.find(row=>row.connection_id===target.connection_id);
        return saved?.active===false && saved.provider==='sqlite' && otherIds(rows)===otherIds(before)
          && (!unchanged || originalInventory(rows))?saved:null;
      });
      await openSqlite();
      stage='sqlite_verify_settings';
      const verified=await wait(async()=>{
        const actual=await readSqlite();
        return actual && Object.keys(expected).every(k=>actual[k]===expected[k])?actual:null;
      });
      await closeSqlite();
      return verified;
    };
    const passwordRequired=async initial=>{
      stage='sqlite_cancel';
      if (await wait(location)==='wizard') {
        canCancelWizard=true;
        await closeSqlite();
      }
      await verifySqlite(initial,true);
      effect=false;
      return fail('SQLITE_PASSWORD_PROMPT_REQUIRED','Enter the SQLite password directly in Studio when prompted.');
    };
    if (action.endsWith('_sqlite')) {
      if (target.provider!=='sqlite' || target.active!==false) {
        error=fail('CONNECTION_EDIT_UNAVAILABLE','Select an inactive SQLite card.');
      } else {
        const read=readSqlite;
        stage='sqlite_read_settings';
        await openSqlite();
        const initial=await wait(async()=>{
          const current=await read();
          return current && (target.database===undefined || current.database===target.database)?current:null;
        });
        const patch=task.parameters.settings??{};
        const setStage=value=>{stage=value;};
        const editing=action==='update_sqlite' || action==='cancel_sqlite';
        const unsafeSaved=initial.encrypted && !initial.login_prompt && action!=='read_sqlite'
          && !(editing && (patch.encrypted===false || sqlite.expectedPatch(patch).login_prompt===true));
        const settings=unsafeSaved || action==='read_sqlite' || action==='connect_sqlite'?initial:
          await sqlite.configure({page,patch,initial,read,wait,remaining,safeDatabase,
            picker:task.parameters.file_picker,refresh:task.parameters.refresh_title,gesture,inspect,target,surfaceCode,
            control:key=>inspect('sqliteControl',{target,key}),stage:setStage});
        const applying=action==='update_sqlite';
        const testing=action==='test_sqlite';
        const connecting=action==='connect_sqlite';
        const effects=applying || testing || connecting?sqlite.effects(settings):{};
        if (unsafeSaved) {
          error=savedPasswordError();
        } else if (effects.file_creation_possible && patch.create_if_missing!==true) {
          error=fail('SQLITE_CREATION_REQUIRES_PERMISSION','The action may create a database. Explicitly supply create_if_missing or turn it off.');
        } else if (connecting) {
          stage='sqlite_connect';
          if (!safeDatabase(initial.database,initial.mode) || patch.create_if_missing && !initial.create_if_missing)
            throw Error('Invalid address or unexpected creation flag');
          const state=await sqlite.submit({page,phase:'sqliteConnect',initial,settings,target,gesture,
            surfaceCode,inspect,wait,read,location,stage:setStage,beforeDispatch:()=>{canCancelWizard=false;}});
          if (state==='password_required') {
            error=await passwordRequired(initial);
          } else {
            target=await wait(async()=>{
              const rows=await readList({checkIcon:target.connection_id});
              const saved=rows?.find(row=>row.connection_id===target.connection_id);
              return saved?.provider==='sqlite' && saved.active && saved.iconMatches && otherIds(rows)===otherIds(before)?saved:null;
            });
            providerOutput={settings,...effects};
          }
        } else if (action==='read_sqlite') {
          providerOutput={settings,enabled:await wait(()=>inspect('sqliteEnabled',{target}))};
        } else {
          if (testing) {
            stage='sqlite_test';
            const result=await sqlite.submit({page,phase:'sqliteTest',initial,settings,target,gesture,
              surfaceCode,inspect,wait,read,location,stage:setStage});
            if (result==='password_required') error=await passwordRequired(initial);
            else providerOutput=result;
          }
          if (applying) {
            stage='sqlite_finish';
            const state=await sqlite.submit({page,phase:'sqliteFinish',initial,settings,target,gesture,
              surfaceCode,inspect,wait,read,location,stage:setStage,beforeDispatch:()=>{canCancelWizard=false;}});
            if (state==='warning' && task.parameters.accept_empty) {
              await gesture('sqliteAcceptEmpty',{target,settings},{mutation:true});
            } else if (state==='warning') {
              canCancelWizard=true;
              effect=false;
              error=fail('SQLITE_WIZARD_WARNING','Studio did not accept the settings. Correct the database path or ID.');
            }
          }
          if (error?.code!=='SQLITE_PASSWORD_PROMPT_REQUIRED') {
            if (!applying || error) {
              stage='sqlite_cancel';
              await closeSqlite();
            }
            const expected=applying && !error?settings:initial;
            const verified=await verifySqlite(expected);
            providerOutput={...providerOutput,...effects,settings:verified};
          }
        }
      }
    }
    if (['create','update'].includes(action)) {
      if (target.provider!=='sqlite' || target.active!==false) {
        error=fail('CONNECTION_EDIT_UNAVAILABLE','SQLite settings can be edited on an inactive card.');
      } else {
        stage='sqlite_settings';
        await gesture('cardRow',{target});
        canCancelWizard=true;
        await gesture('listButton',{target,name:'btnConfigConnection'});
        stage='sqlite_checkbox';
        const current=await wait(()=>inspect('sqliteFields',{target}));
        if (action==='update' && current.saved_password) {
          error=savedPasswordError();
        } else if (action==='update' && !current.memory) {
          error=fail('CONNECTION_MODE_UNSUPPORTED','Updating a database ID requires a SQLite in-memory card.');
        } else {
          const memory=action==='update'||mode==='memory';
          if (current.memory!==memory)
            await gesture('wizardControl',{target,field:'pedInMemoryDB;ValueControl',expectedChecked:current.memory});
          await wait(async()=>(await inspect('sqliteFields',{target}))?.memory===memory);
          for (const [field,value] of [
            ['pedDatabasePath;ValueControl',database], ...(action==='create'?[['fldLabel',label]]:[]),
          ]) {
            stage=field==='fldLabel'?'label_field':'database_field';
            const input=await control('wizardControl',{target,field,input:true,verifiedMode:memory});
            await input.fill(value,{timeout:remaining()});
            await input.press('Tab',{timeout:remaining()});
            await wait(()=>inspect('sqliteCommit',{target,field}));
          }
          stage='sqlite_apply';
          const created=provisional;
          await gesture('sqliteApply',{target,field:'btnDone',verifiedMode:memory},{mutation:true,beforeClick:()=>{
            canCancelWizard=false;
            provisional=null;
          }});
          const state=await wait(async()=>await location()==='list'?'list':inspect('sqliteWarning',{target}));
          if (state==='warning') {
            canCancelWizard=true;
            provisional=created;
            effect=false;
            error=fail('SQLITE_WIZARD_WARNING','Studio did not accept the settings. Correct the database path or ID.');
          } else {
            stage='sqlite_readback';
            const expectedIds=action==='create'?[...before,target]:before;
            target=await wait(async()=>{
              const rows=await readList({verifiedDatabaseMode:{id:target.connection_id,mode:memory?'memory':'file'}});
              const saved=rows?.find(row=>row.connection_id===target.connection_id);
              if (!saved || saved.database!==database || (action==='create' && !saved.match)) return null;
              if (otherIds(rows)!==otherIds(expectedIds)) throw Error('connection inventory changed');
              return saved;
            });
          }
        }
      }
    }
    if (action==='set_active' && target.active!==active) {
      stage='activation';
      let initial;
      // Activating a network provider can ask the Studio server to contact it.
      if (target.active===undefined) {
        error=fail('CONNECTION_STATUS_UNAVAILABLE','Studio did not report a known activation state for this card.');
      } else if (active && (target.provider!=='sqlite' || !target.database)) {
        error=fail('CONNECTION_EXTERNAL_ACTIVATION','Activation is available for local SQLite connections.');
      } else if (active) {
        await openSqlite();
        const activation=await wait(()=>inspect('sqliteActivation',{target}));
        if (activation.savedPassword) {
          error=savedPasswordError();
        } else if (activation.file_creation_possible) {
          error=fail('SQLITE_CREATION_REQUIRES_PERMISSION','The action may create a database. Use connect_sqlite with explicit permission or turn creation off.');
        } else {
          if (activation.encrypted) initial=await wait(readSqlite);
          await closeSqlite();
        }
      }
      if (!error) {
        await gesture('cardRow',{target});
        const listButton={target,name:'btnConnect'};
        const args={target,settings:initial};
        let opening;
        try {
          await gesture('listButton',listButton,{mutation:true,beforeClick:initial?async selector=>{
            opening=await page.evaluateHandle(surfaceCode('listButton',{...listButton,captureSqlite:selector}));
            if (!await opening.evaluate(value=>!!value)) throw Error('SQLite activation ownership changed');
          }:undefined});
          const saved=await wait(async()=>{
            if (opening && await inspect('sqlitePasswordPrompt',args,opening)) return 'prompt';
            const rows=await readList({checkIcon:target.connection_id});
            const result=rows?.find(row=>row.connection_id===target.connection_id);
            if (!result || result.active!==active || result.status!==(active?'on':'off') || !result.iconMatches) return null;
            if (otherIds(rows)!==otherIds(before)) throw Error('connection inventory changed');
            return result;
          });
          if (saved==='prompt') {
            await sqlite.cancelPrompt({args,opening,wait,gesture,inspect});
            error=await passwordRequired(initial);
          } else target=saved;
        } finally { await opening?.dispose(); }
      }
    }
    stage='restore_scenario';
    await restore();
    if (error) return receipt(effect?'AMBIGUOUS':'NOT_APPLIED');
    const {connection_id:resolvedId,provider}=target;
    output={document_id,workflow_id,action,connection_id:resolvedId,provider,...providerOutput};
    if (action.endsWith('_sqlite')) {
      for (const key of ['settings','tested_settings']) {
        if (output[key]) output[key]=sqlite.receiptSettings(task.parameters,output[key]);
      }
    }
    if (action==='add_reference') {
      stage='reference_graph';
      const graph=await inspect('graph');
      if (graph.nodes.length>=limits.nodes) {
        error=fail('CONNECTION_CAPACITY','The scenario is at the graph verification limit.');
        return receipt('NOT_APPLIED');
      }
      stage='palette_group';
      await wait(()=>inspectPalette('paletteReady'));
      const palette=await page.evaluateHandle(surfaceCode('paletteOpening',{}));
      try {
        if (!await palette.evaluate(value=>!!value)) throw Error('palette changed');
        palettePending=true;
        const {needsHeader}=await wait(()=>inspectPalette('paletteExpand',{},palette));
        if (needsHeader) await gesture('paletteHeader',{}, {opening:palette});
        stage='palette_row';
        const args={target};
        await gesture('paletteRow',args,{opening:palette});
        await gesture('paletteRow',args,{opening:palette,options:{button:'right'}});
        stage='reference_menu';
        await gesture('referenceMenu',args,{opening:palette,mutation:true});
        stage='reference_verify';
        const reference=()=>inspect('reference',{target,graph});
        let node=await wait(reference);
        if (node.needsPlacement) {
          if (!await inspect('placeReference',{target,graph})) throw Error('reference move unconfirmed');
          node=await wait(async()=>{
            const placed=await reference();
            return placed?.node_id ? placed : null;
          });
        }
        output={...output,...node,...(provider==='rest'?{node_label:'REST connection reference'}:{})};
      } finally {
        if (palettePending) {
          try {
            // The browser transport keeps five seconds beyond the action deadline.
            const deadline=Math.min(Date.now()+2500,task.deadline+2500);
            const restorePalette=()=>inspect('paletteRestore',{deadline},palette);
            const restoreControl=await wait(async()=>{
              const next=await restorePalette();
              return next===true || typeof next==='string' ? next:null;
            },deadline);
            if (restoreControl!==true) {
              const header=page.locator(restoreControl);
              await header.click({trial:true,timeout:remaining(deadline)});
              const current=await restorePalette();
              if (current!==true) {
                if (current!==restoreControl) throw Error('palette restore control changed');
                await header.click({timeout:remaining(deadline)});
              }
              await wait(async()=>await restorePalette()===true,deadline);
            }
            palettePending=false;
          } catch { paletteDetail='palette_restore_failed'; }
        }
        try { await palette.dispose(); } catch {}
      }
      if (palettePending) {
        stage='palette_cleanup';
        throw Error('palette not restored');
      }
    } else {
      if (target.active!==undefined) output.active=target.active;
      if (target.database!==undefined) output.database=target.database;
    }
    return receipt('SUCCEEDED');
  } catch {
    // Native errors may contain connection strings, URLs or credentials.
    if (leftScenario && !restoring && !providerDialogPending) {
      try { await restore(); } catch {}
    }
    try { await releaseFile(); } catch {}
    const unconfirmed=effect||leftScenario||palettePending||fileCleanupPending;
    const diagnostic=`[stage=${stage}]${paletteDetail?` [detail=${paletteDetail}]`:''}`;
    error??=unconfirmed
      ? fail('CONNECTION_CARD_UNCONFIRMED',`The connection change requires inspection before any retry. ${diagnostic}`)
      : fail('CONNECTION_CARD_PREFLIGHT',`The original module, complete inventory or required Studio control could not be verified. ${diagnostic}`);
    return receipt(unconfirmed?'AMBIGUOUS':'NOT_APPLIED');
  } finally {
    try { await connectionsOpening?.dispose(); } catch {}
  }
  function receipt(status) {
    const unconfirmed=effect||leftScenario||palettePending||fileCleanupPending;
    return {
      status, action_key:'connection.card', action_revision:'1', operation_id:task.operationId,
      phase:status==='SUCCEEDED'?'verified':unconfirmed?'unverified':'preconditions',
      effect_possible:unconfirmed, cleanup_complete:!leftScenario && !palettePending && !fileCleanupPending && status!=='AMBIGUOUS',
      error:error??null, output:status==='SUCCEEDED'?output:{}, trace:[],
    };
  }
}

async function connectionSurface({task,phase,args,guid,safeDatabase,limits,opening,providerSurface,vendor,sqlite}) {
  const {workflow,parameters}=task;
  const prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const original=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const module=original?.ParentNode, connections=module?.FConnectionsNode, pkg=receipt?.packageNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const controller=main?.Items?.Workspace?.getActiveTab()?.Controller, current=controller?.Node?.data?.node;
  const view=controller?.FController, graph=view?.FDiagram?.FmxGraph;
  const all=selector=>[...document.querySelectorAll(selector)];
  const byTid=tid=>'[data-tid='+JSON.stringify(tid)+']';
  const exact=tid=>{
    const elements=all(byTid(tid));
    return elements.length===1 ? elements[0] : null;
  };
  const visible=e=>e?.isConnected && e.checkVisibility({checkVisibilityCSS:true})
    && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0;
  const masked=()=>all('.x-mask,.x-mask-msg,.bg-mask-message').some(visible);
  const native=e=>e?.id && globalThis.Ext?.getCmp(e.id);
  const selector=(e,allowTid=true)=>{
    if (!visible(e) || e.closest('.x-item-disabled,.x-btn-disabled')) return null;
    const key=e.id && '#'+CSS.escape(e.id);
    if (key && all(key).length===1 && document.querySelector(key)===e) return key;
    const tid=allowTid && e.getAttribute('data-tid');
    return tid && exact(tid)===e ? byTid(tid) : null;
  };
  const tab=exact(workflow.tab_tid);
  const canvas=exact(workflow.prefix+';ModelForm;cmpDiagram');
  const sameController=()=>main?.Items?.Workspace?.getActiveTab()?.Controller===controller;
  const sameSurface=()=>sameController()
    && controller?.Node?.data?.node===current && controller?.FController===view;
  const requireOwnership=(checkSurface=true)=>{
    const deadline=phase==='paletteRestore'?args.deadline:task.deadline;
    if (!(checkSurface?sameSurface():sameController()) || Date.now()>=deadline
      || location.origin!==task.origin || location.pathname!==task.pathname
      || app?.Version!==task.build || prep?.document!==document || prep.id!==parameters.document_id
      || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
      || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      || receipt?.phase!=='verified' || receipt.workflowId!==workflow.workflow_id
      || JSON.parse(receipt.request).session!==task.sessionId || !owner || conn?.Connected!==true
      || !conn.Session || owner.connection!==conn || owner.nativeSession!==conn.Session
      || owner.remote!==conn.FRemoteSession || owner.local!==conn.FSession || main.FReconnecting===true
      || conn.UserName!==task.account || owner.account!==task.account || pkg?.ReadOnly!==task.readOnly
      || !connections || module?.FWorkflowNode!==original || module.ParentNode!==pkg
      || !tab?.isConnected || receipt.tab!==tab || !tab.classList.contains('x-tab-active'))
      throw Error('workspace changed');
  };
  requireOwnership();

  const isWizard=!!view && current?.ParentNode?.ParentNode===connections && view.constructor?.name!=='ConnectionsViewWizard';
  const where=current===original && canvas && graph?.container===canvas && view.FDiagram.FIsSubmodel!==true ? 'scenario'
    : current===module && view?.constructor?.name==='ListViewForm' ? 'module'
    : current===connections && ['ConnectionsViewWizard','ListViewForm'].includes(view?.constructor?.name) ? 'list'
    : isWizard ? 'wizard' : null;
  const root=view?.FView?.el?.dom;
  const childDialog=args.kind==='auth' || args.kind==='picker';
  const readWindows=()=>all('.x-window,[role="dialog"],[role="alertdialog"]'
    +(childDialog?',.bg-dialog,.x-message-box,[aria-modal="true"]':'')).filter(visible);
  const windows=readWindows();
  const xsdPicker=parameters.provider==='xsd' && args.kind==='picker';
  const errorBox=()=>globalThis.bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const sqliteIcon='bg-vendor-icon-sqliteunidacdbconnection';
  const providerOf=icon=>icon===sqliteIcon?'sqlite'
    : icon==='bg-vendor-icon-restclientconnection'?'rest'
    : icon==='bg-vendor-icon-fbddwconnection'?'warehouse'
    : icon==='bg-vendor-icon-wsdlclientconnection'?'soap'
    : icon==='bg-vendor-icon-xsdfilesconnection' || /^bg-vendor-icon-(?:xsd|xsdschema)(?:connection|set)?$/.test(icon)?'xsd':'other';
  const blankTile=row=>providerOf(row?.IconCls)===(parameters.provider??'sqlite') && row?.ConnectionPath==='' && row.Deletable===true
    && row.ConnectionStatus!==1;
  const confirmationOpening=(control,details)=>control && control===args.captureConfirmation
    ? {controller,view,current,root,prior:globalThis.Ext?.Msg?.cfg,...details} : null;
  if (phase==='confirm') {
    const [dialog]=windows, box=globalThis.Ext?.Msg;
    const message=box?.msg?.el?.dom, yes=box?.msgButtons?.yes, button=yes?.el?.dom;
    if (!opening || opening.controller!==controller || opening.view!==view || opening.current!==current
      || opening.root!==root || (opening.wizard && !visible(opening.wizard))
      || windows.length!==1 || box?.el?.dom!==dialog || native(dialog)!==box
      || !box.cfg || box.cfg===opening.prior || box.cfg.title!==opening.title
      || !dialog.contains(message) || message.textContent.trim()!==opening.message
      || !dialog.contains(button) || native(button)!==yes || yes.disabled!==false
      || !/^msgbox(?:-\d+)?;tlb;yes$/.test(button.getAttribute('data-tid')) || button.textContent.trim()!==opening.caption)
      return null;
    if (opening.record) {
      const selected=globalThis.bg.ext.GetSelectedGridRecords(view.ListView);
      const currentRecords=opening.store.getRange();
      if (selected?.length!==1 || selected[0]!==opening.record || opening.record.data.Data!==opening.nativeCard
        || globalThis.bg.ext.GetStoreSource?.(view.Store)!==opening.store || opening.store.isLoading?.()
        || currentRecords?.length!==opening.records.length || currentRecords.some((record,i)=>record!==opening.records[i])
        || !blankTile(opening.record.data)
        || 'Действительно удалить подключение '+opening.record.data.Title+'?'!==opening.message) return null;
    }
    return selector(button);
  }
  if (phase==='connectionsError') {
    const [dialog]=windows, box=errorBox(), message=box?.msg?.el?.dom, button=box?.msgButtons?.ok, ok=button?.el?.dom;
    const tid=/^(msgbox(?:-\d+)?);tlb;ok$/.exec(ok?.getAttribute('data-tid')??'')?.[1];
    const title=tid && exact(tid+';p.h;p.t');
    const expected='При переходе на "'+workflow.navigation_path.at(-2)?.label+'.Подключения" возникла ошибка.';
    return opening && where==='module' && controller===opening.controller && view===opening.view
      && root===opening.root && root?.isConnected && opening.tile.isConnected && root.contains(opening.tile)
      && windows.length===1 && box?.el?.dom===dialog && native(dialog)===box && box.cfg && box.cfg!==opening.previousError
      && title && dialog.contains(title) && title.textContent.trim()==='Loginom '+task.build
      && message && dialog.contains(message) && message.innerText.trim()===expected
      && ok && dialog.contains(ok) && native(ok)===button && button.disabled===false && ok.textContent.trim()==='OK'
      ? selector(ok) : null;
  }
  const sqliteModal=['sqliteDialog','sqlitePickerDialog','sqlitePasswordPrompt'].includes(phase);
  if (!sqliteModal && ((windows.length && phase!=='providerDialog')
    || (!(xsdPicker && phase==='providerDialog') && all('.x-mask-msg,.bg-mask-message').some(visible)))) return null;
  if (phase==='location') return where;
  if (!where) return null;
  if (phase==='providerPreflight') return where==='scenario' && !masked()
    ? providerSurface({phase,parameters,session:conn.Session,requireOwnership}):null;
  if (phase==='connectionsOpening') {
    const tile=document.querySelector(args.selector);
    if (where!=='module' || !visible(root) || !visible(tile) || !root.contains(tile)
      || tile.textContent.trim()!=='Подключения') throw Error('Connections entry changed');
    return {controller,view,root,tile,previousError:errorBox()?.cfg};
  }
  const rowOf=(element,container)=>{
    if (!container?.contains(element)) return null;
    for (let e=element;e&&container.contains(e);e=e.parentElement) {
      const component=native(e);
      if (component?.el?.dom!==e) continue;
      const list=component.getView?.()??component;
      const item=list.findItemByChild?.(element)??element.closest('[data-recordid]');
      const record=item && list.getRecord?.(item);
      if (record) return {record,item};
    }
    return null;
  };
  const cardGuid=async node=>guid(await Promise.resolve(node?.Guid))??guid(await Promise.resolve(node?.FConnectionNode?.Guid));
  if (phase==='moduleCrumb') {
    if (!['list','scenario'].includes(where)) return null;
    const crumbs=all('[data-tid^='+JSON.stringify(workflow.prefix+';cnrNaviMode;b.s_')+']')
      .filter(e=>native(e)?.el?.dom===e && native(e)?._node?.data?.node===module);
    return crumbs.length===1 ? selector(crumbs[0]) : null;
  }
  if (['navigatorToggle','navigatorModule'].includes(phase)) {
    if (!['list','scenario'].includes(where)) return null;
    const tree=exact('MF;MapTreeForm;tree');
    if (phase==='navigatorToggle') return visible(tree) ? null : selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
    if (!visible(tree)) return null;
    // The global Navigator remains available when the module breadcrumb overflows.
    const rows=[...tree.querySelectorAll('[data-tid^="MF;MapTreeForm;colNavigation_"][data-tid$=";TreeText"]')]
      .filter(e=>visible(e) && rowOf(e,tree)?.record.data?.node===module);
    return rows.length===1 ? selector(rows[0]) : null;
  }
  if (phase==='moduleTile') {
    if (where!=='module' || !visible(root)) return null;
    const expected=args.entry==='connections'?'Подключения':workflow.navigation_path.at(-1).label;
    const matches=[...root.querySelectorAll('[data-tid*=";ListView;headercontainer;title_"]')]
      .filter(e=>visible(e) && e.textContent.trim()===expected);
    return matches.length===1?selector(matches[0]):null;
  }
  const xsdListTest=parameters.provider==='xsd' && args.kind==='test'
    && ['providerButton','providerOpening','providerDialog'].includes(phase);
  if (xsdListTest || sqliteModal && where==='list' || ['list','cardRow','listButton','sqliteVendor','providerVendor'].includes(phase)) {
    if (where!=='list' || !visible(root)) return null;
    const store=globalThis.bg.ext.GetStoreSource?.(view.Store);
    const records=store?.getRange?.();
    if (!Array.isArray(records) || records.length>limits.cards || records.length!==store.getCount?.()
      || store.isBufferedStore || store.getTotalCount?.()>records.length || view.Store.isLoading?.() || store.isLoading?.()) return null;
    const list=view.ListView, render=list.getView?.()??list;
    const statuses=globalThis.bg.wizards?.connection?.ConnectionStatus;
    const allowRelative=parameters.action==='read' || parameters.action==='set_active';
    const rows=[];
    for (const record of records) {
      const row=record.data, connection_id=await cardGuid(row?.Data);
      if (!connection_id || typeof row.Title!=='string' || typeof row.IconCls!=='string' || rows.some(r=>r.connection_id===connection_id))
        return null;
      const provider=providerOf(row.IconCls);
      const status=row.ConnectionStatus===1?'on':row.ConnectionStatus===(statuses?.Tested??2)?'off'
        : row.ConnectionStatus===(statuses?.Untested??0)?'untested'
        : typeof statuses?.Error==='number' && row.ConnectionStatus===statuses.Error?'error':null;
      const database=provider==='sqlite'?row.ConnectionPath:undefined;
      const mode=args.verifiedDatabaseMode?.id===connection_id?args.verifiedDatabaseMode.mode:undefined;
      const match=parameters.connection_id?connection_id===guid(parameters.connection_id):row.Title===parameters.label;
      let iconMatches;
      if (args.checkIcon===connection_id && (status==='on' || status==='off')) {
        const card=render.getNode?.(record), icon='.bg-icon-connection_'+status;
        iconMatches=!!(card && root.contains(card) && render.getRecord?.(card)===record
          && (card.matches(icon) || card.querySelector(icon)));
      }
      rows.push({connection_id,provider,status,match,iconMatches,
        ...(phase==='list' && parameters.action==='add_reference' && match
          && records.filter(entry=>entry.data?.Title===row.Title).length===1?{title:row.Title}:{}),
        ...(status?{active:status==='on'}:{}),
        ...(safeDatabase(database,mode,false,allowRelative)?{database}:{})});
    }
    requireOwnership(false);
    if (!sameSurface()) return null;
    const latest=store.getRange();
    if (latest.length!==records.length || latest.some((record,i)=>record!==records[i])) return null;
    if (phase==='list') return rows;
    if (phase==='sqliteVendor' || phase==='providerVendor') {
      if (rows.length>=limits.cards) return null;
      if (phase==='providerVendor' && JSON.stringify(rows)!==JSON.stringify(args.before)) return null;
      const tid=vendor??';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>SQLite;TreeText';
      const candidates=parameters.provider==='xsd'
        ? [...root.querySelectorAll('[data-tid*=";pnlConnectionsTree;headercontainer;text_Источники_данных"][data-tid$=";TreeText"]')]
          .filter(element=>element.textContent.trim()==='Набор XSD-схем')
        : [...root.querySelectorAll('[data-tid$='+JSON.stringify(tid)+']')];
      const vendors=candidates.filter(visible);
      return vendors.length===1?selector(vendors[0]):null;
    }
    const index=rows.findIndex(r=>r.connection_id===args.target.connection_id);
    const record=records[index], row=rows[index];
    if (xsdListTest) {
      const selected=globalThis.bg.ext.GetSelectedGridRecords(list);
      if (!row?.match || row.provider!=='xsd' || row.active!==false || selected?.length!==1 || selected[0]!==record) return null;
      if (phase==='providerDialog') {
        if (!opening || opening.controller!==controller || opening.view!==view || opening.current!==current
          || opening.root!==root || opening.nativeCard!==record.data.Data) return null;
        return providerSurface({phase,args,native,selector,windows,opening,build:task.build});
      }
      if (row.status!==args.target.status || masked()) return null;
      const controls=[...new Set(Object.values(view.FCustomItems??{}))].flatMap(button=>{
        const element=button?.el?.dom;
        if (!element || !root.contains(element) || native(element)!==button || button.disabled!==false
          || !(element.textContent.trim()==='Тестировать' || button.getTooltip?.()==='Тестировать')) return [];
        const control=selector(element);
        return control?[control]:[];
      });
      if (controls.length!==1) return null;
      if (phase==='providerOpening') return controls[0]===args.selector
        ? {controller,view,current,root,nativeCard:record.data.Data,prior:globalThis.Ext?.Msg?.cfg}:null;
      return controls[0];
    }
    if (!record || row.status!==args.target.status || row.provider!==args.target.provider) return null;
    if (sqliteModal) {
      const selected=globalThis.bg.ext.GetSelectedGridRecords(list);
      if (row.provider!=='sqlite' || selected?.length!==1 || selected[0]!==record) return null;
      return sqlite?.surface({task,phase,args,native,selector,exact,opening,windows,view,card:record.data.Data,
        errorBox,runtime:sqlite.runtime});
    }
    if (phase==='cardRow') {
      const element=render.getNode?.(record);
      return element && root.contains(element) && render.getRecord?.(element)===record?selector(element,false):null;
    }
    if (args.name==='btnDeleteConnection' && (!blankTile(record.data)
      || rows.map(entry=>entry.connection_id).sort().join(',')!==args.rollbackIds)) return null;
    const selected=globalThis.bg.ext.GetSelectedGridRecords(list);
    const button=view.FCustomItems?.[args.name], element=button?.el?.dom;
    const control=selected?.length===1 && selected[0]===record && button?.disabled===false
      && native(element)===button && root.contains(element) ? selector(element):null;
    if (args.captureSqlite) return control===args.captureSqlite && row.provider==='sqlite'
      ? {view,card:record.data.Data,error:errorBox()?.cfg}:null;
    if (args.captureConfirmation) return confirmationOpening(control,{
      record,nativeCard:record.data.Data,store,records:[...records],
      title:'Удаление подключения',message:'Действительно удалить подключение '+record.data.Title+'?',caption:'Удалить',
    });
    return control;
  }
  if (phase.startsWith('provider') || phase.startsWith('sqlite') || phase==='wizardControl') {
    const card=current?.ParentNode;
    if (where!=='wizard' || await cardGuid(card)!==args.target.connection_id || card.ParentNode!==connections
      || view?.FModelNode!==card.FConnectionNode) return null;
    requireOwnership(false);
    if (!sameSurface()) return null;
    if (phase!=='providerDialog' && !sqliteModal && masked()) return null;
    const wizardTid=workflow.prefix+';WizardModelConnectionForm';
    const wizard=exact(wizardTid);
    if (!visible(wizard)) return null;
    const field=suffix=>{
      const matches=[...wizard.querySelectorAll('[data-tid$='+JSON.stringify(';'+suffix)+']')].filter(visible);
      return matches.length===1?matches[0]:null;
    };
    if (sqlite && phase.startsWith('sqlite'))
      return sqlite.surface({task,phase,args,field,native,selector,exact,opening,wizard,windows,view,card:card.FConnectionNode,errorBox,fields:sqlite.fields,runtime:sqlite.runtime,safeDatabase});
    if (phase==='sqliteWarning') return field('btnDone')?.textContent.trim()==='Всё равно продолжить'?'warning':null;
    const element=args.field && field(args.field);
    const committed=(fieldElement,value)=>{
      const input=fieldElement?.querySelector('input'), control=native(fieldElement);
      if (!visible(input) || input.value!==value) return false;
      if (control?.el?.dom!==fieldElement) return !control;
      return (control.getValue?.()??control.value??input.value)===value
        && (control.lastValue===undefined || control.lastValue===value);
    };
    if (phase==='sqliteCommit')
      return committed(element,args.field==='fldLabel'?parameters.label:parameters.database);
    if (args.field==='btnClose') {
      const control=selector(element);
      if (args.captureConfirmation) return confirmationOpening(control,{
        wizard,title:'Подтвердить',message:'Вы действительно хотите закрыть мастер настройки?',caption:'Да',
      });
      return control;
    }
    if (phase==='providerInput') {
      const input=element?.querySelector('input');
      return input && !input.disabled && !input.readOnly ? selector(input):null;
    }
    if (phase==='providerCommit') return committed(element,args.value);
    if (phase.startsWith('provider')) {
      const pickerOpener=xsdPicker && field('btnAdd');
      const dialogState=()=>{
        if (opening.controller!==controller || opening.view!==view || opening.current!==current
          || opening.root!==view?.FView?.el?.dom || opening.wizard!==wizard || opening.kind!==args.kind
          || exact(wizardTid)!==wizard || !visible(wizard)) return false;
        const currentWindows=readWindows();
        if (xsdPicker && (opening.card!==card || pickerOpener!==opening.pickerOpener
          || field('btnAdd')!==pickerOpener || native(pickerOpener)!==opening.pickerOpenerComponent)) return false;
        if (phase!=='providerDialog') return currentWindows.length===0 && !masked()
          && (!xsdPicker || (opening.picker && !visible(opening.picker)
            && globalThis.Ext?.WindowManager===opening.pickerManager
            && opening.pickerManager.getActive()!==opening.pickerComponent));
        if (currentWindows.length!==1 || currentWindows[0]!==windows[0]) return false;
        const masks=all(xsdPicker?'.x-mask,.x-mask-msg,.bg-mask-message':'.x-mask-msg,.bg-mask-message').filter(visible);
        if (!masks.length) return true;
        if (!xsdPicker || !masks.includes(wizard) || wizard!==root || wizard.contains(windows[0])
          || !wizard.classList.contains('bg-mask-message') || wizard.classList.contains('x-mask')
          || masks.some(mask=>mask.classList.contains('x-mask-msg'))) return false;
        if (masks.length===1) return true;
        // Ext places the active modal's own backdrop below the picker, alongside it under the Studio body.
        const [picker]=currentWindows;
        const backdrop=masks.find(mask=>mask!==wizard);
        const manager=globalThis.Ext?.WindowManager, component=native(picker);
        const body=document.body;
        if (masks.length!==2 || !backdrop.classList.contains('x-mask') || backdrop.classList.contains('bg-mask-message')
          || component?.zIndexManager!==manager || manager?.mask?.dom!==backdrop
          || picker.parentElement!==body || backdrop.parentElement!==body || body?.getAttribute('data-tid')!=='MF') return false;
        const pickerZ=Number.parseInt(getComputedStyle(picker).zIndex,10);
        const backdropZ=Number.parseInt(getComputedStyle(backdrop).zIndex,10);
        return backdropZ<pickerZ;
      };
      if ((phase==='providerDialog' && !opening) || (opening && !dialogState())) return null;
      if (phase==='providerClosed') return true;
      const packageFile=parameters.provider==='xsd'?pkg?.PackageFileName:null;
      const packagePath=typeof packageFile==='string' && packageFile
        ? '/'+packageFile.replaceAll('\\','/').replace(/^\/+/, '') : null;
      const read=await providerSurface({phase:phase==='providerOpening'?'providerButton':phase,
        field,committed,parameters,configured:phase==='providerApply'||args.configured,
        args,native,selector,visible,exact,all,wizard,windows,opening,packagePath});
      requireOwnership();
      if (opening && !dialogState()) return null;
      if (phase==='providerOpening') return read===args.selector && !readWindows().length && !masked()
        && exact(wizardTid)===wizard && visible(wizard) && view?.FView?.el?.dom===root
        ? {controller,view,current,root,wizard,kind:args.kind,prior:globalThis.Ext?.Msg?.cfg,
          ...(xsdPicker?{card,pickerOpener,pickerOpenerComponent:native(pickerOpener)}:{})}:null;
      if (phase!=='providerApply') return read;
      const done=field('btnDone');
      return read && native(done)?.el?.dom===done && native(done).disabled===false ? selector(done) : null;
    }
    const mode=field('pedInMemoryDB;ValueControl'), checkbox=native(mode);
    // The checkbox's CSS class can lag the value used by the wizard.
    const checked=checkbox?.getValue?.()??checkbox?.checked;
    if (checkbox?.el?.dom!==mode || typeof checked!=='boolean')
      return phase==='sqliteApply'?{stage:'sqlite_apply_mode'}:null;
    if (args.field==='pedInMemoryDB;ValueControl') {
      if (checkbox.disabled===true || checked!==args.expectedChecked) return null;
      const display=checkbox.displayEl?.dom??field('pedInMemoryDB;ValueControl;DisplayEl');
      const input=checkbox.inputEl?.dom;
      const painted=display && mode.contains(display) && display.matches('.x-form-checkbox') ? selector(display) : null;
      return painted ?? (input && mode.contains(input) && input.matches('input.x-form-checkbox,input[type="checkbox"]')
        && !input.disabled ? selector(input) : null);
    }
    if (phase==='sqliteFields' || (phase==='sqliteApply' && parameters.action==='update')) {
      const encrypted=native(field('pedUseEncryption;ValueControl'))?.getValue?.();
      const loginPromptControl=native(field('pedLoginPrompt;ValueControl'));
      const rawLoginPrompt=loginPromptControl?.getValue?.();
      if (typeof encrypted!=='boolean' || typeof rawLoginPrompt!=='boolean') return null;
      const loginPrompt=!encrypted && loginPromptControl?.disabled===true ? false : rawLoginPrompt;
      if (phase==='sqliteFields') return {memory:checked,saved_password:encrypted && !loginPrompt};
      if (encrypted!==loginPrompt) return {stage:'sqlite_apply_encryption'};
    }
    const pathField=field('pedDatabasePath;ValueControl'), path=pathField?.querySelector('input');
    const databaseEditable=!!selector(path) && !path.disabled && !path.readOnly;
    if (phase==='sqliteApply') {
      if (checked!==args.verifiedMode) return {stage:'sqlite_apply_mode'};
      if (!databaseEditable) return {stage:'sqlite_apply_editable'};
      if (!committed(pathField,parameters.database)) return {stage:'sqlite_apply_path'};
      if (parameters.action==='create' && !committed(field('fldLabel'),parameters.label))
        return {stage:'sqlite_apply_label'};
      if (!element) return {stage:'sqlite_apply_btn_missing'};
      if (native(element)?.disabled===true || element.disabled===true || element.closest('.x-item-disabled,.x-btn-disabled'))
        return {stage:'sqlite_apply_btn_disabled'};
      const button=selector(element);
      return button?{selector:button,stage:'sqlite_apply'}:{stage:'sqlite_apply_btn_missing'};
    }
    if (checked!==args.verifiedMode || !databaseEditable) return null;
    const input=element?.querySelector('input');
    return args.input ? (!input?.disabled && !input?.readOnly ? selector(input) : null) : selector(element);
  }
  if (where!=='scenario' || !visible(canvas)) return null;
  if (phase.startsWith('palette') || phase==='referenceMenu') {
    const items=view.Items;
    const tree=items?.pnlConnections, accordion=items?.pnlVendorsAccordeon, section=items?.pnlConnectionsContainer;
    // ExtJS can report the collapse direction instead of true.
    const isCollapsed=value=>value===true || (typeof value==='string' && value.length>0);
    const validCollapsed=value=>value===false || isCollapsed(value);
    if (!tree?.getStore || !validCollapsed(accordion?.collapsed) || !validCollapsed(section?.collapsed))
      return {detail:'palette_accordion'};
    const headerSelector=name=>{
      const model=workflow.prefix+';ModelForm';
      const header=exact(model+';'+name+';p.h;p.t');
      return exact(model)?.contains(header)?selector(header):null;
    };
    if (phase==='paletteReady') return true;
    if (phase==='paletteOpening') {
      const activeKey=['pnlVendorsContainer','pnlDerivedVendorsContainer','pnlConnectionsContainer']
        .find(key=>items[key]?.collapsed===false);
      return {tree,accordion,section,activeKey,activeSection:items[activeKey],accordionCollapsed:accordion.collapsed,
        sectionCollapsed:section.collapsed,parents:[]};
    }
    if (!opening || opening.tree!==tree || opening.accordion!==accordion || opening.section!==section) return null;
    if (phase==='paletteExpand') {
      if (isCollapsed(accordion.collapsed)) accordion.expand(false);
      if (accordion.collapsed!==false || !validCollapsed(section.collapsed)) return {detail:'palette_accordion'};
      return {needsHeader:isCollapsed(section.collapsed)};
    }
    if (phase==='paletteHeader') {
      return (isCollapsed(section.collapsed) && headerSelector('pnlConnectionsContainer')) || {detail:'palette_selector_missing'};
    }
    if (phase==='paletteRestore') {
      for (const parent of opening.parents.toReversed()) {
        if (parent.isExpanded()) parent.collapse(false);
      }
      if (opening.activeSection) {
        if (items[opening.activeKey]!==opening.activeSection || !validCollapsed(opening.activeSection.collapsed)) return null;
        if (isCollapsed(opening.activeSection.collapsed)) return headerSelector(opening.activeKey);
      }
      if (isCollapsed(opening.sectionCollapsed) && section.collapsed===false) section.collapse(null,false);
      if (isCollapsed(opening.accordionCollapsed) && accordion.collapsed===false) accordion.collapse(null,false);
      return validCollapsed(accordion.collapsed) && validCollapsed(section.collapsed)
        && isCollapsed(accordion.collapsed)===isCollapsed(opening.accordionCollapsed)
        && isCollapsed(section.collapsed)===isCollapsed(opening.sectionCollapsed)
        && (!opening.activeSection || opening.activeSection.collapsed===false)
        && opening.parents.every(parent=>!parent.isExpanded());
    }
    const treeElement=tree.el?.dom;
    if (isCollapsed(accordion.collapsed) || isCollapsed(section.collapsed) || !visible(treeElement)) return {detail:'palette_tree_hidden'};
    const store=tree.getStore(), treeRoot=store?.getRoot?.(), render=tree.getView?.();
    if (!treeRoot?.data?.loaded || !treeRoot.data.expanded || !treeRoot.childNodes || !render || store.isLoading?.() || masked())
      return {detail:'palette_store_loading'};
    const rowFor=record=>{
      const row=render.getNode(record);
      return visible(row) && treeElement.contains(row) && render.getRecord(row)===record ? row:null;
    };
    const groupTid=workflow.prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль;TreeText';
    const groups=treeRoot.childNodes.filter(record=>record.data?.text==='Текущий модуль'
      || record.data?.Title==='Текущий модуль' || rowFor(record)?.querySelector(byTid(groupTid)));
    const group=groups.length===1 ? groups[0]:null;
    const expandParents=first=>{
      const parents=[];
      for (let parent=first;parent;parent=parent.parentNode) parents.unshift(parent);
      for (const parent of parents) {
        if (parent.isExpanded() || opening.parents.includes(parent)) continue;
        opening.parents.push(parent);
        parent.expand(false);
      }
      return parents.every(parent=>parent.isExpanded());
    };
    if (phase==='paletteRow' && group && !expandParents(group)) return {detail:'palette_store_loading'};
    const candidates=[];
    treeRoot.cascadeBy(record=>{if (record!==treeRoot && record.data) candidates.push(record);});
    const ids=await Promise.all(candidates.map(async ({data})=>
      await cardGuid(data.node)??await cardGuid(data.Data)??await cardGuid(data)
      ??[data.node,data.Data,data.guid,data.FGuid,data.connectionGuid,data.ConnectionGuid,
        data.objectGuid,data.nodeGuid,data.id].map(guid).find(Boolean)
      ??await cardGuid(await data.modelNode)??await cardGuid(await data.Node)));
    requireOwnership();
    if (tree.getStore()?.getRoot?.()!==treeRoot || store.isLoading?.()) return {detail:'palette_store_loading'};
    const treeText='[data-tid$=";TreeText"]';
    let matches=candidates.filter((_,index)=>ids[index]===args.target.connection_id);
    if (!matches.length && group && args.target.title!==undefined) {
      matches=candidates.filter(record=>record.parentNode===group
        && (record.data.text===args.target.title || record.data.Title===args.target.title
          || rowFor(record)?.querySelector(treeText)?.textContent.trim()===args.target.title));
      if (matches.length===1 && ids[candidates.indexOf(matches[0])]) return {detail:'palette_record_0'};
    }
    const record=matches.length===1 ? matches[0]:null;
    if (phase==='paletteRow' && record && !expandParents(record.parentNode)) return {detail:'palette_store_loading'};
    if (phase==='paletteRow' && !opening.refreshed && treeRoot.childNodes.length
      && (!treeElement.querySelector(treeText) || (record && !rowFor(record)))) {
      opening.refreshed=true;
      render.refresh();
      return {detail:'palette_row_missing'};
    }
    if (!record) return {detail:matches.length?'palette_record_multi':'palette_record_0'};
    if (opening.record && (record!==opening.record || treeRoot!==opening.root)) return {detail:'palette_record_0'};
    const row=rowFor(record);
    if (phase==='paletteRow') {
      if (!opening.record) {
        opening.record=record;
        opening.root=treeRoot;
        tree.ensureVisible?.(record,{animate:false});
      }
      if (!row) return {detail:'palette_row_missing'};
      const texts=[...row.querySelectorAll(treeText)].filter(visible);
      return (texts.length===1 && selector(texts[0])) || selector(row) || {detail:'palette_selector_missing'};
    }
    if (!opening.record || !row || view.FDiagram.FNodes?.FCollection?.length>=limits.nodes) return null;
    const menu=exact('mn;mniAddConnectionReferenceNode'), button=native(menu);
    const selected=tree.getSelectionModel?.().getSelection?.()??render.getSelectionModel?.().getSelection?.();
    return selected?.length===1 && selected[0]===record && button?.el?.dom===menu && !button.disabled
      ?selector(menu):null;
  }

  const diagram=view.FDiagram, before=args.graph;
  const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
  if (!Array.isArray(nodes) || !Array.isArray(links) || nodes.length>limits.nodes || links.length>limits.links) throw Error('unbounded graph');
  const geometry=node=>{
    const {x,y,width,height}=node.FCell.geometry;
    if (![x,y,width,height].every(Number.isFinite) || width<=0 || height<=0) throw Error('invalid node geometry');
    return {x,y,width,height};
  };
  const snapshot=(existing,edges)=>({
    nodes:existing.map(n=>[n.FGuid,geometry(n)]).sort((a,b)=>a[0].localeCompare(b[0])),
    links:edges.map(l=>[l.FGuid,l.FSourcePort?.parent?.FGuid,l.FSourcePort?.FPortIndex,
      l.FTargetPort?.parent?.FGuid,l.FTargetPort?.FPortIndex]).sort((a,b)=>a[0].localeCompare(b[0])),
  });
  if (phase==='graph') return snapshot(nodes,links);
  const existing=nodes.filter(n=>before.nodes.some(([id])=>id===n.FGuid));
  if (JSON.stringify(snapshot(existing,links))!==JSON.stringify(before)) throw Error('pre-existing graph changed');
  const added=nodes.filter(n=>!existing.includes(n));
  if (!added.length) return null;
  if (added.length!==1) throw Error('unexpected graph additions');
  const [node]=added;
  const data=await node.GetData?.();
  let source=await Promise.resolve(data?.SourceNode??node.data?.SourceNode??node.SourceNode);
  if (source==null && globalThis.bg?.IBGReferenceNodeComponent && typeof globalThis.safeCast==='function') {
    // Studio's "Go to reference source" resolves the source on the reference component engine.
    const component=await (data??node.data)?.Component;
    if (component) {
      requireOwnership();
      const reference=await globalThis.safeCast(component,globalThis.bg.IBGReferenceNodeComponent);
      const engine=await reference?.Engine;
      source=await engine?.ReferencedNode;
    }
  }
  const sourceId=guid(source)??await cardGuid(source);
  requireOwnership();
  if (source==null) return null;
  if (sourceId!==args.target.connection_id) throw Error('reference source changed');
  const ports=(node.FPorts??[]).flatMap(group=>group.FCollection??[]);
  const [port]=ports;
  if (ports.length!==1 || port.FType!==1 || port.FSubType!==6 || port.FPortIndex!==0 || port.FCell?.parent!==node.FCell)
    throw Error('unexpected reference ports');
  const drawing=graph.view.getState(port.FCell)?.shape?.node;
  if (!canvas.contains(drawing) || !drawing.getAttribute('data-tid')?.endsWith(';Output_Connection-0')) return null;

  const positionBefore=geometry(node), occupied=existing.map(geometry);
  const free=({x,y,width,height})=>occupied.every(r=>x+width+16<=r.x || r.x+r.width+16<=x
    || y+height+16<=r.y || r.y+r.height+16<=y);
  if (free(positionBefore)) return {node_id:node.FGuid,port:'Output_Connection-0'};
  if (phase==='placeReference') {
    const x=Math.ceil(Math.max(...occupied.map(r=>r.x+r.width+32),64)/8)*8;
    const y=Math.ceil(Math.max(...occupied.map(r=>r.y+r.height+32),64)/8)*8;
    const position=x<=10000?{x,y:Math.max(64,positionBefore.y)}:{x:Math.max(64,positionBefore.x),y};
    if (position.x>10000 || position.y>10000 || !free({...positionBefore,...position}) || !graph.isCellMovable(node.FCell))
      throw Error('no free reference position');
    graph.moveCells([node.FCell],position.x-positionBefore.x,position.y-positionBefore.y);
    return true;
  }
  return {needsPlacement:true};
}
