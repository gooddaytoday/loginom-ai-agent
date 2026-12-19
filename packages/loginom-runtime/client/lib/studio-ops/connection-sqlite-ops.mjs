import {sqliteCode, sqlitePatch, sqliteSettings, sqliteValue} from './connection-sqlite.mjs';
import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, pollStudioUntil, studioBrowserRuntime,
} from './shared-browser.mjs';

const key = 'connection.sqlite';
const scope = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA};
const options = {
  check_provider: [], create: ['gesture', 'settings'], read: ['inspect_file_picker'],
  update: ['settings', 'file_picker', 'accept_empty', 'refresh_title'],
  cancel: ['settings', 'file_picker'], test: ['settings'], connect: ['settings'], disconnect: [],
};
const actionSpec = {enum: Object.keys(options)};
const bool = {type:'boolean'}, string = {type:'string'}, integer = {type:'integer', minimum:0};
const strings = {type:'array', items:string};
const diagnostic = studioObjectSchema({message:string, has_technical_details:bool});
const picker = studioObjectSchema({
  filter_value:string, filter_label:string, path_kind:string,
  visible_files:{type:'array', items:studioObjectSchema({name:string, type:string})},
});
const wizard = studioObjectSchema({
  visible_fields:strings, hidden_fields:strings, spinners:studioObjectSchema({cache_size:bool, timeout:bool}),
  database_hint:string, has_picker:bool, variable_editors_available:integer,
  scroll:studioObjectSchema({scroll_height:integer, client_height:integer, has_scroll:bool}),
  warning:studioObjectSchema({visible:bool, tooltip:string, done_label:string}),
});
const enabled = studioObjectSchema(Object.fromEntries(
  ['without_client','clear_pool','timeout','file_picker','test','finish','connect','login_prompt'].map(name=>[name,bool])));
const identity = {connection_id: STUDIO_GUID_SCHEMA, label: {...string,minLength:1,maxLength:512}};
const input = studioObjectSchema({
  operation_id:STUDIO_ID_SCHEMA, ...scope, action:actionSpec, ...identity, settings:sqlitePatch,
  gesture:{enum:['dblclick','drag']}, inspect_file_picker:bool, file_picker:{enum:['open','cancel']},
  accept_empty:bool, refresh_title:bool,
}, ['operation_id', ...Object.keys(scope), 'action']);

function guid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}

function validate(request) {
  const {action, settings:p = {}, connection_id, label, file_picker, accept_empty, refresh_title} = request;
  const selectors = Number(Boolean(connection_id)) + Number(Boolean(label));
  if (!options[action] || (['create','check_provider'].includes(action) ? selectors !== 0 : selectors !== 1)
    || connection_id && !guid(connection_id) || label && !label.trim()
    || Object.keys(request).some(name=>!['operation_id','document_id','workflow_id','action',
      ...(!['create','check_provider'].includes(action) ? ['connection_id','label'] : []),...options[action]].includes(name)))
    throw Error('Supply only the arguments for this SQLite action and one exact selector for an existing card.');
  for (const [name,min,max] of [['timeout',0,2073600],['cache_size',-2147483648,2147483647]]) {
    if (p[name] !== undefined && p[name] !== '' && (!Number.isFinite(p[name]) || p[name] < min || p[name] > max))
      throw Error(`${name} must be in ${min}..${max}`);
  }
  if ('login' in p || 'password' in p || p.login_prompt === false && p.encrypted !== false)
    throw Error('SQLITE_SAVED_PASSWORD_UNSUPPORTED');
  if (p.encrypted === false && p.login_prompt === true) throw Error('The SQLite password prompt requires encryption.');
  if (action === 'connect' && request.settings && (p.create_if_missing !== true || Object.keys(p).length !== 1))
    throw Error('Connect settings may only confirm create_if_missing: true.');
  if (p.database !== undefined && !sqliteValue(p.database, p.mode, true, true))
    throw Error('SQLite mode and database differ. Supply a memory ID or Studio file path.');
  if (accept_empty && p.database !== '') throw Error('accept_empty requires an explicitly empty database.');
  if (p.title !== undefined && (!p.title.trim() || /[;|<>"'\\\p{Cc}]/u.test(p.title) || p.label_mode === 'auto')
    || refresh_title && p.title !== undefined) throw Error('Supply a nonblank custom SQLite title.');
  if (file_picker && (p.mode === 'memory' || (action === 'cancel' ? file_picker !== 'cancel' : file_picker !== 'open' || !p.database)))
    throw Error('The SQLite file picker requires file mode and an address for Open.');
  if (['update','cancel'].includes(action) && !Object.keys(p).length && !file_picker && !refresh_title)
    throw Error('Supply a SQLite settings patch, file picker action, or title refresh.');
}

export const connectionSqliteOp = {
  tool: {
    name:'dock_connection_sqlite',
    description:'Inspect the SQLite provider, create an inactive card, read or update its wizard, discard a trial edit, test, connect, or disconnect in the prepared module. Select one existing card by GUID or exact label. Testing can create a file or change its journal even if edits are discarded. Explicitly confirm file creation in settings. Enter any required password directly in Studio.',
    inputSchema:input,
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false},
  },
  action: {
    action_key:key, capability:key, revision:'1', timeout_ms:60_000,
    output_schema:studioObjectSchema({
      ...scope, action:actionSpec, ...identity, provider:{const:'sqlite'}, active:bool,
      status:{enum:['on','off','untested','error']}, package_saved:{const:false},
      sqlite_available:bool, database_providers:strings, wizard_opened:bool,
      settings:sqliteSettings, tested_settings:sqliteSettings, enabled, wizard_state:wizard,
      file_picker:picker, trial_title:string, diagnostic, test_passed:bool, policy_warning_seen:bool,
      file_creation_possible:bool, journal_change_possible:bool,
    }, [...Object.keys(scope),'action','package_saved']),
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  uncertainCode:'SQLITE_WIZARD_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation_id before taking another action.',
  prepare(request, context) {
    validate(request);
    const writable = !['check_provider','read'].includes(request.action);
    const readOnly = context.studioWorkspace.metadata.workspacePreparation?.state?.package_ref?.read_only;
    if (typeof readOnly !== 'boolean') throw Error('Studio package access is unknown.');
    const prepared = prepareStudioScenario(request, context, {writable, extraTask:{sqliteWizard:true,writable,readOnly}});
    const {document_id, workflow_id, action, connection_id} = prepared.parameters;
    return {...prepared, checkpoint:{...prepared.checkpoint, packagePath:null},
      parameters:{document_id, workflow_id, action, ...(connection_id && {connection_id})}};
  },
  browserCode(task) {
    return `(${runSqlite})(page,${JSON.stringify(task)},${studioBrowserRuntime},${pollStudioUntil},${sqliteConnectionSurface},${makeStudioReceipt},${guid},${sqliteValue},${sqliteCode()})`;
  },
  validateReceipt(operation, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const p = operation.browserTask.parameters, o = outcome.output;
    if (o.package_saved !== false || o.action !== p.action || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || (p.connection_id && o.connection_id !== guid(p.connection_id))
      || (p.action === 'check_provider' ? typeof o.sqlite_available !== 'boolean' || o.sqlite_available !== o.database_providers?.includes('SQLite')
        : o.provider !== 'sqlite' || !guid(o.connection_id) || o.active !== (p.action === 'connect')))
      throw Error('The SQLite receipt differs from the admitted request.');
    const {action} = p;
    if ((action === 'read' && (!o.settings || !o.enabled || !o.wizard_state))
      || (action === 'test' && (!o.settings || !o.tested_settings || typeof o.test_passed !== 'boolean'
        || typeof o.policy_warning_seen !== 'boolean' || !o.diagnostic))
      || (['update','connect','cancel'].includes(action) && !o.settings)
      || (action === 'create' && (p.settings ? !o.settings : typeof o.wizard_opened !== 'boolean')))
      throw Error('The SQLite operation is missing a verified result.');

  },
  redactForLog(outcome) {
    const {label, settings, tested_settings, file_picker, trial_title, wizard_state,
      database_hint, 'data-qtip':qtip, ...output} = outcome.output ?? {};
    const checkpoint = outcome.checkpoint;
    return {...outcome, ...(checkpoint && {checkpoint:{...checkpoint, packagePath:null}}), output};
  },
};

function sqliteConnectionSurface(task, runtime, guid, safeDatabase, driver) {
  const ui = runtime(task), ext = globalThis.bg.ext;
  const {workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab} =
    ui.requireSession({writable:task.writable});
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg &&
    card.Controller.FController?.FDiagram?.FIsSubmodel !== true, 'A prepared module scenario is required');
  const errorInstance = () => ext.errormessage?.ErrorMsg?.FInstance;
  const errorBox = () => errorInstance()?.FMessageBox;
  const id = async node => guid(await node?.Guid) || guid(await node?.FConnectionNode?.Guid);
  const tid = el => el?.getAttribute('data-tid');
  const exact = name => ui.one(ui.exact(name));
  const inside = (root,name) => root && ui.one(ui.all('[data-tid$='+JSON.stringify(';'+name)+']',root));
  const selector = el => {
    if (!ui.visible(el) || el.disabled || ui.native(el)?.disabled ||
      el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')) return null;
    return el.id ? '#'+CSS.escape(el.id) : tid(el) && exact(tid(el)) === el ? '[data-tid='+JSON.stringify(tid(el))+']' : null;
  };
  const guard = () => {
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname &&
      globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep &&
      prep.document === document && prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced) &&
      main.Items.Workspace.getActiveTab() === card && ui.visible(tab) && tab.classList.contains('x-tab-active') &&
      pkg.ReadOnly === task.readOnly && pkg.PackageFileName === packageFile && module.FConnectionsNode === connections &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account &&
      main.FReconnecting !== true && conn.Session === owner.nativeSession &&
      conn.FRemoteSession === owner.remote && conn.FSession === owner.local, 'The original Studio session is unavailable');
  };
  const queueBusy = queue=>queue?.IsEmpty === false || Boolean(queue?.FLast);
  const scopeBusy = scope=>Object.getOwnPropertySymbols(scope).some(symbol=>{
    if (symbol.description === 'LockQueue') return queueBusy(scope[symbol]);
    if (symbol.description !== 'LockQueues') return false;
    const queues = scope[symbol];
    return queues && Reflect.ownKeys(queues).some(key=>queueBusy(queues[key]));
  });
  const state = {target:null, drag:false, beforeIds:new Set(), close:null, details:null};
  return async (phase, args = {}, opening = null) => {
    guard();
    const controller = card.Controller, current = controller.Node?.data?.node, view = controller.FController;
    const root = view?.FView?.el?.dom, list = view?.ListView, wizardCard = current?.ParentNode;
    const candidate = wizardCard?.ParentNode === connections && view?.FModelNode === wizardCard.FConnectionNode;
    const wizardId = candidate ? await id(wizardCard) : null;
    guard();
    const stable = () => card.Controller === controller && controller.Node?.data?.node === current && controller.FController === view;
    if (!stable()) return null;
    const wizard = wizardId && (state.drag ? !state.beforeIds.has(wizardId) : state.target === wizardId)
      && exact(prefix+';WizardModelConnectionForm');
    const where = current === workflow ? 'scenario' : current === module ? 'module'
      : current === connections && view?.constructor?.name === 'ConnectionsViewWizard' ? 'list' : wizard ? 'wizard' : null;
    if (phase === 'where') return where;
    const overlays = ui.classifyOverlays({prep,ownedWizard:wizard});
    const {dialogs,hasBlockingOverlay} = overlays;
    const busy = wizard && [ui.native(wizard),view,view?.GetActivePage?.()?.View].filter(Boolean).some(scopeBusy);
    if (phase === 'quiet') return !hasBlockingOverlay && !busy;
    const field = name => inside(wizard,name);
    const messageBox = (box, previousConfigs, verb, priorInfo) => {
      const [dialog] = dialogs;
      const instance = box && box === errorBox() ? errorInstance() : null;
      const info = instance?.FErrorMessageInfo;
      const banner = box?.msg?.el?.dom;
      const message = ui.visible(banner) ? banner : instance?.FMessages?.el?.dom;
      const control = box?.msgButtons?.[verb], button = control?.el?.dom;
      if (dialogs.length !== 1 || box?.el?.dom !== dialog || ui.native(dialog) !== box ||
        !box.cfg || previousConfigs.includes(box.cfg) || instance && (!info || info === priorInfo) ||
        !ui.visible(message) || !dialog.contains(message) ||
        !dialog.contains(button) || ui.native(button) !== control || (verb === 'ok' && control.disabled !== false) ||
        /^msgbox(?:-\d+)?;tlb;(yes|no|ok)$/.exec(tid(button))?.[1] !== verb ||
        ui.classifyOverlays({prep,ownedWizard:wizard,expectedModal:dialog}).hasBlockingOverlay) return null;
      const target = selector(button);
      return target && {dialog,message,caption:ui.text(button),selector:target,cfg:box.cfg,info};
    };
    if (phase === 'confirm' && wizard && state.close?.wizard === wizard) {
      const box = messageBox(globalThis.Ext.Msg,[state.close.prior],'yes');
      return box?.caption === 'Да' && ui.text(box.message).includes('Вы действительно хотите закрыть мастер настройки?')
        ? box.selector : null;
    }
    if (phase === 'detailsOK' && wizard && state.details?.wizard === wizard && !state.details.dismissed) {
      const details = state.details;
      const box = messageBox(errorBox(),[details.prior],'ok',details.priorInfo);
      if (box?.caption !== 'OK') return null;
      details.result ??= {cfg:box.cfg, info:box.info};
      if (box.cfg !== details.result.cfg || box.info !== details.result.info) return null;
      if (args.dismiss) details.dismissed = true;
      if (args.cleanup || args.dismiss) return box.selector;
      const detail = ui.text(box.message);
      const message = /Не указана строка подключения/iu.test(detail) ? 'Не указана строка подключения'
        : /не найден|не существует|no such file|not found|does not exist/iu.test(detail) ? 'Файл не найден'
        : 'Предупреждение мастера SQLite';
      return {selector:box.selector,diagnostic:{message,has_technical_details:Boolean(inside(box.dialog,'btnDetais'))}};
    }
    if (phase === 'fieldValidation' && wizard && opening?.wizard === wizard) {
      const nativeBox = dialogs[0] === globalThis.Ext.Msg?.el?.dom ? globalThis.Ext.Msg : errorBox();
      const box = messageBox(nativeBox,[opening.normal,opening.error],'ok',opening.priorInfo);
      if (box?.caption !== 'OK' || nativeBox.cfg.title !== 'Loginom '+task.build) return null;
      const message = ui.text(box.message);
      const invalid = args.key === 'timeout'
        ? /Значение не может быть отрицательным|не может быть больше 2073600/u.test(message)
        : args.key === 'cache_size' && /свойства ["«]CacheSize["»].*диапазон/iu.test(message);
      return invalid ? box.selector : null;
    }
    const modal = ['sqliteDialog','sqlitePickerDialog','sqlitePasswordPrompt'].includes(phase);
    const adapt = nativeCard => driver.surface({task,phase,args,field,native:ui.native,selector,exact,
      opening,wizard:wizard || undefined,windows:dialogs,view,card:nativeCard,errorBox,fields:driver.fields,runtime,safeDatabase});
    if (wizard && (modal || !hasBlockingOverlay && !busy)) {
      if (phase === 'wizardId') return wizardId;
      if (phase === 'armValidation') return {wizard,normal:globalThis.Ext.Msg?.cfg,error:errorBox()?.cfg,
        priorInfo:errorInstance()?.FErrorMessageInfo};
      if (phase === 'close') return selector(field('btnClose'));
      if (phase === 'armClose') { state.close = {wizard,prior:globalThis.Ext.Msg?.cfg}; return true; }
      if (phase === 'armDetails') {
        state.details = {wizard,prior:errorBox()?.cfg,priorInfo:errorInstance()?.FErrorMessageInfo};
        return true;
      }
      if (phase === 'details') {
        const button = field('btnError');
        return ui.text(field('btnDone')) === 'Всё равно продолжить' && ui.text(button) === 'Подробнее...' &&
          selector(button);
      }
      if (phase.startsWith('sqlite')) return adapt(wizardCard.FConnectionNode);
    }
    if (hasBlockingOverlay && !modal) return null;
    if (['module','navigator','navigatorRow'].includes(phase) && ['scenario','list'].includes(where)) {
      if (phase === 'module') return selector(ui.one(ui.all('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')
        .filter(el=>ui.native(el)?._node?.data?.node === module)));
      const tree = exact('MF;MapTreeForm;tree');
      if (phase === 'navigator') return !tree && selector(exact('MF;cntMain;tlbMainToolbar;btnNavigator'));
      const native = ui.native(tree), render = native?.getView?.() ?? native;
      return tree && selector(ui.one(ui.all('[data-tid$=";TreeText"]',tree).filter(el=>
        render?.getRecord?.(render.findItemByChild?.(el) ?? el.closest('[data-recordid]'))?.data?.node === module)));
    }
    if (where === 'module' && phase === 'tile') {
      return selector(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]',root)
        .filter(el=>ui.text(el) === args.label)));
    }
    if (where !== 'list' || !ui.visible(root)) return null;
    const branch = ';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных';
    const providers = ui.all('[data-tid*='+JSON.stringify(branch+'>')+'][data-tid$=";TreeText"]',root)
      .filter(el=>!tid(el).slice(tid(el).indexOf(branch)+branch.length+1,-9).includes('>'));
    const expander = ui.one(ui.all('[data-tid$='+JSON.stringify(branch+';TreeExpander')+']',root));
    const expanded = Boolean(providers.length || expander?.closest('[aria-expanded]')?.getAttribute('aria-expanded') === 'true');
    if (phase === 'providers') {
      if (!expander && !providers.length) return null;
      return {names:providers.map(ui.text),collapsed:!expanded};
    }
    if (phase === 'expand') return !expanded && selector(expander);
    const store = view.Store;
    const storeReady = () => store && !store.isLoading?.() && !(store.updating > 0) &&
      !store.getRemoteFilter?.() && !store.isBufferedStore && !store.getProxy?.()?.enablePaging;
    if (!storeReady()) return null;
    const source = ext.GetStoreSource(store);
    const readRows = () => {
      const incomplete = {complete:false,items:[]};
      const result = ui.readCompleteStoreRows(source,{maxItems:200});
      if (result.complete) return result;
      // Studio can return an Ext collection without load tracking for a local store.
      if (result.reason !== 'store_not_loaded' || source.isLoaded !== undefined ||
        source.complete !== undefined || source.loadCount !== undefined || source.isFiltered?.()) return incomplete;
      const range = source.getRange?.();
      if (!Array.isArray(range) || range.length !== source.getCount?.() || range.length > 200 ||
        source.getTotalCount?.() > range.length || (store.getTotalCount?.() ?? store.totalCount) > range.length) return incomplete;
      return {complete:true,items:[...range]};
    };
    const snapshot = readRows();
    if (!snapshot.complete) return null;
    const rows = await Promise.all(snapshot.items.map(async ({data})=>({
      connection_id:await id(data.Data), label:data.Title, database:data.ConnectionPath,
      sqlite:data.IconCls === 'bg-vendor-icon-sqliteunidacdbconnection',
      status:['untested','on','off','error'][data.ConnectionStatus], active:data.ConnectionStatus === 1,
    })));
    guard();
    if (!stable() || view.Store !== store || !storeReady() || ext.GetStoreSource(store) !== source) return null;
    const currentRows = readRows();
    if (!currentRows.complete ||
      currentRows.items.length !== rows.length || currentRows.items.some((record,i)=>record !== snapshot.items[i]) ||
      rows.some(row=>!row.connection_id || !row.status || typeof row.label !== 'string') ||
      new Set(rows.map(row=>row.connection_id)).size !== rows.length) return null;
    if (phase === 'rows') return rows;
    if (phase === 'vendor' || phase === 'drop' || phase === 'armDrag') {
      if (rows.length >= 200 || JSON.stringify(rows) !== JSON.stringify(args.before)) return null;
      if (phase === 'armDrag') {
        state.drag = true;
        state.beforeIds = new Set(rows.map(row=>row.connection_id));
        return true;
      }
      return selector(phase === 'drop' ? inside(root,'cntTile;ListView')
        : ui.one(providers.filter(el=>tid(el).endsWith(branch+'>SQLite;TreeText'))));
    }
    if (phase === 'target') { state.target = args.id; state.drag = false; return true; }
    const index = rows.findIndex(row=>row.connection_id === state.target && row.sqlite), record = snapshot.items[index];
    if (!record) return null;
    const row = rows[index];
    if (phase === 'sqliteConnected') return row.active;
    if (phase === 'sqliteDialog' && args.phase === 'sqliteConnect') return adapt(record.data.Data);
    const render = list.getView?.() ?? list, element = render.getNode?.(record);
    const owned = element && root.contains(element) && render.getRecord?.(element) === record;
    if (phase === 'row') return owned ? selector(element) : null;
    const selected = ext.GetSelectedGridRecords(list);
    if (selected?.length !== 1 || selected[0] !== record) return null;
    if (modal) return adapt(record.data.Data);
    if (phase === 'configure' && !row.active) return selector(inside(root,'tbrActions;btnConfigConnection'));
    if (phase === 'disconnect' && row.active) return selector(inside(root,'tbrActions;btnConnect'));
    return null;
  };
}

async function runSqlite(page, task, runtime, poll, surface, receipt, guid, safeDatabase, driver) {
  const p = task.parameters, {action, document_id, workflow_id, settings:patch = {}} = p;
  const state = {handle:null, effect:false, cleanup:false, restoring:false, output:{}, failure:null};
  const refusal = code=>Object.assign(Error(code),{sqliteCode:code});
  const read = (phase,args = {},opening = null)=>state.handle.evaluate((fn,input)=>fn(...input),[phase,args,opening]);
  const capture = (phase,args)=>state.handle.evaluateHandle((fn,input)=>fn(...input),[phase,args]);
  const remaining = ()=>Math.max(1, Math.min(5000, task.deadline-Date.now()-(state.restoring?0:9000)));
  const wait = fn=>poll(page,Date.now()+remaining(),fn);
  const stage = phase=>{ if (!state.restoring) state.phase = phase; };
  const waitAt = (phase,fn = ()=>read(phase))=>{
    stage(phase);
    return wait(fn);
  };
  const where = ()=>read('where');
  const at = location=>waitAt(location,async()=>await where() === location && await read('quiet'));
  const gesture = async (phase,args = {},{opening,method = 'click',mutation,beforeClick} = {})=>{
    stage(phase);
    const get = async()=>{
      const value = await read(phase,args,opening);
      return typeof value === 'string' ? value : value?.selector;
    };
    const selector = await wait(get), locator = page.locator(selector);
    await locator[method]({trial:true,timeout:remaining()});
    if (await get() !== selector) throw Error('SQLite control changed');
    await beforeClick?.(selector);
    if (mutation) state.effect = true;
    await locator[method]({timeout:remaining()});
  };
  const module = async()=>{
    if (await read('module')) await gesture('module');
    else {
      if (await read('navigator')) await gesture('navigator');
      await gesture('navigatorRow');
    }
    await at('module');
  };
  const rows = ()=>waitAt('rows');
  const settings = ()=>waitAt('sqliteSettings');
  const same = (left,right)=>JSON.stringify(left) === JSON.stringify(right);
  const close = async()=>{
    await gesture('close',{}, {beforeClick:()=>read('armClose')});
    const result = await wait(async()=>await where() === 'list' ? 'list' : await read('confirm') && 'confirm');
    if (result === 'confirm') await gesture('confirm');
    await at('list');
  };
  const dismissDetails = async()=>{
    await gesture('detailsOK',{cleanup:true},{beforeClick:async selector=>{
      if (await read('detailsOK',{dismiss:true}) !== selector) throw Error('SQLite details changed');
    }});
    await at('wizard');
  };
  const select = async id=>{
    await wait(()=>read('target',{id}));
    await gesture('row');
  };
  const open = async id=>{
    const target = (await rows()).find(row=>row.connection_id === id);
    if (!target?.sqlite || target.active) throw Error('SQLite card is unavailable');
    await select(id);
    await gesture('configure');
    await at('wizard');
    return await waitAt('sqliteSettings',async()=>{
      const current = await read('sqliteSettings');
      return current?.database === target.database ? current : null;
    });
  };
  const picker = async inspect=>{
    const args = {kind:'picker',control:'name'};
    const holder = {};
    try {
      await gesture('sqlitePicker',args,{beforeClick:async selector=>{
        holder.opening = await capture('sqlitePickerOpening',{...args,selector});
        if (!await holder.opening.evaluate(value=>!!value)) throw Error('File picker changed');
      }});
      await wait(()=>read('sqlitePickerDialog',args,holder.opening));
      try {
        return inspect ? await wait(()=>read('sqlitePickerDialog',{...args,control:'inspect'},holder.opening)) : null;
      } finally {
        await gesture('sqlitePickerDialog',{...args,control:'cancel'},{opening:holder.opening});
        await at('wizard');
      }
    } finally { await holder.opening?.dispose(); }
  };
  const providers = async()=>{
    const current = await waitAt('providers');
    if (!current.collapsed) return current.names;
    await gesture('expand');
    return await waitAt('providers',async()=>{
      const next = await read('providers');
      return next && !next.collapsed ? next.names : null;
    });
  };
  const create = async before=>{
    if (before.length >= 200) throw refusal('CONNECTION_CAPACITY');
    if (!(await providers()).includes('SQLite')) throw refusal('SQLITE_PROVIDER_UNAVAILABLE');
    if (p.gesture === 'drag') {
      const pair = await wait(async()=>{
        const from = await read('vendor',{before}), to = await read('drop',{before});
        return from && to ? [from,to] : null;
      });
      const [from,to] = pair.map(selector=>page.locator(selector));
      await from.scrollIntoViewIfNeeded({timeout:remaining()});
      await to.scrollIntoViewIfNeeded({timeout:remaining()});
      const [start,end] = await Promise.all([from.boundingBox(),to.boundingBox()]);
      if (!start || !end || await read('vendor',{before}) !== pair[0] || await read('drop',{before}) !== pair[1] ||
        !await read('armDrag',{before})) throw Error('SQLite drag changed');
      await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
      await page.mouse.down();
      state.effect = true;
      try { await page.mouse.move(end.x+end.width/2,end.y+Math.min(20,end.height/2),{steps:12}); }
      finally { await page.mouse.up(); }
      await at('wizard');
      state.output.wizard_opened = true;
      state.dragId = await wait(()=>read('wizardId'));
      await close();
    } else {
      await gesture('vendor',{before},{method:'dblclick',mutation:true});
      state.output.wizard_opened = false;
    }
    return await wait(async()=>{
      const current = await rows(), added = current.filter(row=>!before.some(old=>old.connection_id === row.connection_id));
      return added.length === 1 && (!state.dragId || added[0].connection_id === state.dragId) && added[0].sqlite &&
        added[0].status === 'untested' && added[0].database === '' &&
        same(current.filter(row=>row !== added[0]),before) ? added[0] : null;
    });
  };
  const run = async()=>{
    state.handle = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${safeDatabase},${driver.source})`);
    await at('scenario');
    await module();
    await gesture('tile',{label:'Подключения'},{method:'dblclick'});
    await at('list');
    if (action === 'check_provider') {
      const names = await providers();
      Object.assign(state.output,{sqlite_available:names.includes('SQLite'),database_providers:names});
      return;
    }
    const before = await rows();
    const matches = before.filter(row=>p.connection_id ? row.connection_id === guid(p.connection_id) : row.label === p.label);
    if (action !== 'create' && matches.length !== 1)
      throw refusal(matches.length ? 'CONNECTION_LABEL_AMBIGUOUS' : 'CONNECTION_NOT_FOUND');
    const target = action === 'create' ? await create(before) : matches[0];
    const id = target.connection_id;
    const verifyRow = active=>wait(async()=>{
      const current = await rows(), row = current.find(row=>row.connection_id === id);
      return row?.sqlite && row.active === active &&
        same(current.filter(row=>row.connection_id !== id),before.filter(row=>row.connection_id !== id)) ? row : null;
    });
    const outputRow = row=>Object.assign(state.output,{connection_id:id,label:row.label,provider:'sqlite',active:row.active,status:row.status});
    if (!target.sqlite) throw refusal('CONNECTION_PROVIDER_MISMATCH');
    if (action === 'disconnect') {
      if (target.active) { await select(id); await gesture('disconnect',{}, {mutation:true}); }
      outputRow(await verifyRow(false));
      return;
    }
    if (target.active) throw refusal('SQLITE_WIZARD_ACTIVE_CARD');
    outputRow(target);
    if (action === 'create' && !p.settings) return;
    const initial = await open(id);
    if (initial.database !== target.database) throw Error('SQLite row changed before opening');
    if (action === 'read') {
      const {login,password,...enabled} = await wait(()=>read('sqliteEnabled'));
      Object.assign(state.output,{settings:driver.receiptSettings(p,initial),enabled,wizard_state:await wait(()=>read('sqliteWizardState'))});
      if (p.inspect_file_picker && initial.mode === 'file') state.output.file_picker = await picker(true);
      return;
    }
    const repair = ['update','cancel'].includes(action) && (patch.encrypted === false || driver.expectedPatch(patch).login_prompt === true);
    if (initial.encrypted !== initial.login_prompt && !repair) throw refusal('SQLITE_SAVED_PASSWORD_UNSUPPORTED');
    const configure = action !== 'connect' && (Object.keys(patch).length || p.file_picker === 'open' || p.refresh_title);
    const controls = {page,target,initial,wait,remaining,read:()=>read('sqliteSettings'),safeDatabase,
      control:key=>read('sqliteControl',{key}),inspect:read,capture,gesture,location:where,stage:()=>{},dedicated:true};
    const desired = {...initial,...driver.expectedPatch(patch)};
    if (!safeDatabase(desired.database,desired.mode,true,true) || p.file_picker && desired.mode !== 'file')
      throw refusal('SQLITE_MODE_DATABASE_MISMATCH');
    if (desired.label_mode === 'custom' && !desired.title?.trim()) throw refusal('SQLITE_CUSTOM_TITLE_REQUIRED');
    if (desired.encrypted !== desired.login_prompt) throw refusal('SQLITE_SAVED_PASSWORD_UNSUPPORTED');
    const proveRefusal = async (beforeEffect,code)=>{
      if (await where() === 'wizard') await close();
      await verifyRow(false);
      if (!same(await open(id),initial)) throw Error('SQLite settings changed after refusal');
      await close();
      state.effect = beforeEffect;
      throw refusal(code);
    };
    const configureDraft = async (initial,patch,options)=>{
      try {
        return await driver.configure({...controls,initial,patch,...options});
      } catch (error) {
        if (error.sqliteCode !== 'SQLITE_WIZARD_VALIDATION') throw error;
        const beforeEffect = state.effect;
        state.effect = true;
        return await proveRefusal(beforeEffect,error.sqliteCode);
      }
    };
    const submit = async (phase,baseline,trial,{acceptEmpty = false, preserveEmptyDatabase = false} = {})=>{
      const beforeEffect = state.effect;
      const result = await driver.submit({...controls,initial:baseline,phase,settings:trial});
      if (result === 'password_required') return await proveRefusal(beforeEffect,'SQLITE_PASSWORD_PROMPT_REQUIRED');
      if (result === 'list') return;
      if (result === 'warning') {
        if (acceptEmpty) {
          await gesture('sqliteAcceptEmpty',{target,settings:trial},{mutation:true});
          return;
        }
        await gesture('details',{}, {beforeClick:()=>read('armDetails')});
        const {diagnostic} = await wait(()=>read('detailsOK'));
        await dismissDetails();
        if (preserveEmptyDatabase && diagnostic.message === 'Не указана строка подключения') {
          await gesture('sqliteAcceptEmpty',{target,settings:trial,preserveEmptyDatabase},{mutation:true});
          return;
        }
        state.output.diagnostic = diagnostic;
        if (diagnostic.message === 'Предупреждение мастера SQLite')
          throw Error('Unknown SQLite wizard warning');
        return await proveRefusal(beforeEffect,phase === 'sqliteConnect' ? 'SQLITE_WIZARD_VALIDATION' : 'SQLITE_WIZARD_WARNING');
      }
      if (phase === 'sqliteTest') {
        const {tested_settings,...test} = result;
        Object.assign(state.output,{policy_warning_seen:false,...test,tested_settings:driver.receiptSettings(p,tested_settings)});
        return;
      }
      state.output.diagnostic = result.diagnostic;
      if (!result.diagnostic || result.diagnostic.message === 'SQLite connection failed')
        throw Error('Unknown SQLite wizard error');
      return await proveRefusal(beforeEffect,'SQLITE_WIZARD_VALIDATION');
    };
    const applying = action === 'create' || action === 'update';
    const poolChanged = desired.clear_pool !== initial.clear_pool;
    if (applying && poolChanged && initial.single_session && desired.single_session)
      throw refusal('SQLITE_POOL_SETTINGS_CHANGED');

    let baseline = initial;
    let pending = patch;
    if (applying && poolChanged && !initial.single_session && desired.single_session) {
      // SaveConfig skips the clear-pool editor once single-session disables it.
      if (initial.encrypted !== initial.login_prompt) throw refusal('SQLITE_SAVED_PASSWORD_UNSUPPORTED');
      if (driver.effects(initial).file_creation_possible && patch.create_if_missing !== true)
        throw refusal('SQLITE_CREATION_REQUIRES_PERMISSION');
      const pool = await configureDraft(initial,{clear_pool:desired.clear_pool});
      // A new card can still have an empty address on the clear-pool-only save.
      await submit('sqliteFinish',initial,pool,{
        acceptEmpty:Boolean(p.accept_empty),
        preserveEmptyDatabase:initial.database === '' && desired.database !== '',
      });
      await at('list');
      baseline = await open(id);
      if (!same(baseline,pool)) throw Error('SQLite clear-pool setting differs after reopening');
      const {clear_pool,...remainingPatch} = patch;
      pending = remainingPatch;
    }
    const trial = configure ? await configureDraft(baseline,pending,{
      picker:p.file_picker === 'open' ? 'open' : undefined,refresh:p.refresh_title}) : initial;
    if (patch.single_session !== undefined && (trial.clear_pool !== desired.clear_pool || trial.timeout !== desired.timeout))
      throw refusal('SQLITE_POOL_SETTINGS_CHANGED');
    if (p.file_picker === 'cancel') {
      await picker(false);
      const afterPicker = await settings();
      if (!same(afterPicker,trial)) throw refusal('SQLITE_PICKER_CANCEL_CHANGED_SETTINGS');
      state.output.trial_title = afterPicker.title;
    }
    const effects = driver.effects(trial);
    if (action !== 'cancel') {
      Object.assign(state.output,effects);
      if (effects.file_creation_possible && patch.create_if_missing !== true)
        throw refusal('SQLITE_CREATION_REQUIRES_PERMISSION');
    }
    if (action === 'connect' && (!safeDatabase(initial.database,initial.mode,false,true)
      || patch.create_if_missing && !effects.file_creation_possible)) throw refusal('SQLITE_MODE_DATABASE_MISMATCH');
    if (applying || action === 'connect' || action === 'test') {
      const phase = applying ? 'sqliteFinish' : action === 'connect' ? 'sqliteConnect' : 'sqliteTest';
      await submit(phase,baseline,trial,{acceptEmpty:applying && p.accept_empty});
    }
    if (action === 'connect') {
      await at('list');
      outputRow(await verifyRow(true));
      state.output.settings = driver.receiptSettings(p,initial);
      return;
    }
    if (!applying) await close();
    await at('list');
    const actual = await open(id);
    if (!same(actual,applying?trial:initial)) throw Error('SQLite settings differ after reopening');
    await close();
    state.output.settings = driver.receiptSettings(p,actual);
    outputRow(await verifyRow(false));
  };
  try { await run(); }
  catch (error) { state.failure = error.sqliteCode ?? 'SQLITE_WIZARD_UNCONFIRMED'; }
  finally {
    state.restoring = true;
    try {
      if (state.handle && await read('detailsOK',{cleanup:true})) await dismissDetails();
      if (await where() === 'wizard') await close();
      if (await where() === 'list') await module();
      if (await where() === 'module') await gesture('tile',{label:task.workflowRef.navigation_path.at(-1).label},{method:'dblclick'});
      await at('scenario');
      state.cleanup = true;
    } catch { state.failure ??= 'SQLITE_WIZARD_UNCONFIRMED'; }
    await state.handle?.dispose();
  }
  const status = !state.cleanup || state.failure && state.effect ? 'AMBIGUOUS' : state.failure ? 'NOT_APPLIED' : 'SUCCEEDED';
  return receipt(task,{
    actionKey:'connection.sqlite',status,cleanupComplete:state.cleanup,effectPossible:state.effect || !state.cleanup,
    code:state.failure,message:state.failure === 'SQLITE_WIZARD_UNCONFIRMED' && state.phase ? 'SQLite operation unconfirmed at '+state.phase : null,output:state.failure ? (state.output.diagnostic ? {diagnostic:state.output.diagnostic} : {})
      : {action,document_id,workflow_id,...state.output},
  });
}
