import {studioBrowserRuntime} from './shared-browser.mjs';

const flags={
  create_if_missing:'CreateDBIfNotExists', unicode_nocase:'NoCaseAsUnicode', unicode_case:'LowUpUnicode',
  system_tables:'SystemTables', quote_names:'QuotedObjectNames',
  single_session:'SingleConnectionMode', clear_pool:'ClearPoolOnDeactivate',
  encrypted:'UseEncryption', login_prompt:'LoginPrompt',
};
const choices={
  label_mode:['cbxConnectionTitleMode',{auto:'Автоматическая метка',custom:'Пользовательская метка'}],
  synchronous:['PragmaSynchronous',{default:'По умолчанию',off:'Отключена',normal:'Нормальный',full:'Полная',extra:'Экстра'}],
  journal:['PragmaJournalMode',{default:'По умолчанию',delete:'Удаление файла',truncate:'Очистка содержимого',
    persist:'Обнуление заголовка',memory:'Хранение в памяти',wal:'Упреждающая запись'}],
  temp:['PragmaTempStore',{default:'По умолчанию',file:'Файловая система',memory:'Оперативная память'}],
  like:['LikeMode',{ascii:'Без учёта регистра ASCII символов',sensitive:'С учётом регистра',unicode:'Без учёта регистра'}],
};
const boolean={type:'boolean'};
const properties={
  mode:{enum:['memory','file']},database:{type:'string',maxLength:512},
  title:{type:'string',maxLength:512},comment:{type:'string'},
  cache_size:{type:'integer',minimum:-2147483648,maximum:2147483647},
  timeout:{type:'integer',minimum:0,maximum:2073600},
  ...Object.fromEntries(Object.keys(flags).map(key=>[key,boolean])),
  ...Object.fromEntries(Object.entries(choices).map(([key,[,values]])=>[key,{enum:Object.keys(values)}])),
};
export const sqliteSettings={type:'object',additionalProperties:false,properties:{...properties,without_client:boolean},
  required:[...Object.keys(properties).filter(key=>key!=='title' && key!=='comment'),'without_client']};

const numericInput=range=>({oneOf:[{...range,type:'number'},{type:'string',enum:['']}]});
export const sqlitePatch={...sqliteSettings,required:[],properties:{...properties,
  cache_size:numericInput(properties.cache_size),timeout:numericInput(properties.timeout)}};

export function sqliteValue(value, mode, allowEmpty=false, allowRelative=false) {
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

function expectedPatch(settings) {
  const result={...settings};
  if (typeof result.encrypted==='boolean') result.login_prompt=result.encrypted;
  for (const key of ['cache_size','timeout']) {
    if (Object.hasOwn(result,key)) result[key]=Math.round(Number(result[key]));
  }
  return result;
}

function sqliteEffects(settings) {
  return {
    file_creation_possible:settings.mode==='file' && settings.create_if_missing,
    journal_change_possible:settings.mode==='file' && settings.journal!=='default',
  };
}

function sqliteReceiptSettings(parameters,settings) {
  if (parameters.label) return settings;
  const result={...settings};
  for (const key of ['title','comment']) {
    if (result[key]!==parameters.settings?.[key]) delete result[key];
  }
  return result;
}

export function validSqliteReceipt(parameters,output) {
  const action=parameters.action;
  const test=action==='test_sqlite';
  if (!test && (Object.hasOwn(output,'tested_settings') || Object.hasOwn(output,'test_passed'))) return false;
  const actual=test?output.tested_settings:output.settings;
  if (test && (!actual || typeof output.test_passed!=='boolean')) return false;
  if (test || action==='update_sqlite' || action==='connect_sqlite') {
    if (!actual || !Object.entries(sqliteEffects(actual)).every(([key,value])=>output[key]===value)) return false;
  } else if (Object.hasOwn(output,'file_creation_possible') || Object.hasOwn(output,'journal_change_possible')) return false;
  if (Object.hasOwn(output,'enabled')!==(action==='read_sqlite')) return false;
  if (!action.endsWith('_sqlite')) return output.settings===undefined;
  if (output.active!==(action==='connect_sqlite') || output.provider!=='sqlite' || !output.settings) return false;
  for (const settings of test?[output.settings,actual]:[output.settings]) {
    if (typeof settings.encrypted!=='boolean' || typeof settings.login_prompt!=='boolean') return false;
    if (action!=='read_sqlite' && action!=='cancel_sqlite' && settings.encrypted!==settings.login_prompt) return false;
    const allowed=sqliteReceiptSettings(parameters,settings);
    for (const key of ['title','comment']) {
      if (parameters.label ? !Object.hasOwn(settings,key) : settings[key]!==allowed[key]) return false;
    }
  }
  return action==='cancel_sqlite' || Object.entries(expectedPatch(parameters.settings)).every(([key,value])=>actual[key]===value);
}

export function sqliteCode() {
  const source=`{surface:${sqliteSurface},runtime:${studioBrowserRuntime},fields:${JSON.stringify({flags,choices})}}`;
  return `{source:${JSON.stringify(source)},configure:${configureSqlite},expectedPatch:${expectedPatch},effects:${sqliteEffects},receiptSettings:${sqliteReceiptSettings},submit:${submitSqlite},cancelPrompt:${cancelSqlitePrompt}}`;
}

async function submitSqlite({page,phase,initial,settings,target,gesture,surfaceCode,inspect,wait,read,location,stage,beforeDispatch,dedicated=false,
  capture=(name,value)=>page.evaluateHandle(surfaceCode(name,value))}) {
  const testing=phase==='sqliteTest';
  const removingEncryption=initial.encrypted && !settings.encrypted;
  const args={target,settings,phase,removingEncryption};
  for (const mayRetry of [true,false]) {
    let opening;
    try {
      await gesture(phase,args,{mutation:true,beforeClick:async selector=>{
        opening=await capture('sqliteOpening',{...args,selector});
        if (!await opening.evaluate(value=>!!value)) throw Error('SQLite action ownership changed');
        beforeDispatch?.();
      }});
      if (testing) stage('sqlite_result');
      const result=await wait(async()=>{
        if (dedicated && phase!=='sqliteFinish' && await inspect('sqlitePasswordPrompt',args,opening)) return 'prompt';
        if (!testing) {
          if (await location()==='list' && (!dedicated || await inspect('quiet') &&
            (phase!=='sqliteConnect' || await inspect('sqliteConnected',{target})))) return 'list';
          if ((phase==='sqliteFinish' || dedicated && phase==='sqliteConnect') &&
            await inspect('sqliteWarning',{target})) return 'warning';
          if (phase==='sqliteFinish' && !removingEncryption && !dedicated) return null;
        }
        if (phase!=='sqliteFinish' && settings.encrypted && !dedicated && await inspect('sqlitePasswordPrompt',args,opening)) return 'prompt';
        return inspect('sqliteDialog',args,opening);
      });
      if (result==='prompt') {
        await this.cancelPrompt({args,opening,wait,gesture,inspect});
        if (testing) await wait(read);
        return 'password_required';
      }
      if (typeof result==='string') return result;
      if (result.kind==='policy' && !mayRetry) throw Error('SQLite password prompt policy still blocks the change');
      await gesture('sqliteDialog',{...args,result},{opening});
      if (dedicated && phase==='sqliteConnect' && await location()==='list') {
        await wait(async()=>await location()==='list' && await inspect('quiet'));
      } else {
        await wait(read);
      }
      if (result.kind!=='policy') {
        return {test_passed:result.kind==='passed',tested_settings:settings,
          ...(result.diagnostic && {diagnostic:result.diagnostic,policy_warning_seen:!mayRetry})};
      }
    } finally { await opening?.dispose(); }
  }
}

async function cancelSqlitePrompt({args,opening,wait,gesture,inspect}) {
  await gesture('sqlitePasswordPrompt',args,{opening});
  const cancelled={...args,passwordCancelled:true};
  const result=await wait(()=>inspect('sqliteDialog',cancelled,opening));
  await gesture('sqliteDialog',{...cancelled,result},{opening});
}

async function configureSqlite({page,patch,initial,read,wait,remaining,safeDatabase,control,stage,
  picker,refresh,gesture,inspect,target,surfaceCode,dedicated=false,
  capture=(name,value)=>page.evaluateHandle(surfaceCode(name,value))}) {
  if (picker!=='cancel' && !safeDatabase(patch.database??initial.database,patch.mode??initial.mode,true,dedicated))
    throw Error('SQLite mode and database differ');
  const expected=this.expectedPatch(patch);
  // Studio commits the address before it updates the automatic label.
  const titleReady=settings=>settings.label_mode!=='auto' || settings.title===(settings.database || 'SQLite');
  let settings=initial;
  // Apply the label mode before editing a custom title.
  const deferred=Object.hasOwn(patch,'single_session');
  const keys=[...Object.keys(initial).filter(key=>key!=='title' && (!deferred || key!=='single_session')),'title'];
  if (deferred && patch.single_session) {
    // ClearPoolOnDeactivate must be set before the toggle, BusyTimeout after it.
    keys.push('single_session',...keys.splice(keys.indexOf('timeout'),1));
  }
  if (deferred && !patch.single_session) {
    keys.unshift('single_session');
    // Studio disables BusyTimeout as soon as single-session mode is turned off.
    if (initial.single_session && Object.hasOwn(expected,'timeout'))
      keys.unshift(...keys.splice(keys.indexOf('timeout'),1));
  }
  for (const key of keys) {
    if (key==='database' && picker) {
      stage('sqlite_picker');
      let opening;
      const args={target,kind:'picker'};
      try {
        await gesture('sqlitePicker',args,{beforeClick:async selector=>{
          opening=await capture('sqlitePickerOpening',{...args,selector});
          if (!await opening.evaluate(value=>!!value)) throw Error('Picker changed');
        }});
        const input=await wait(()=>inspect('sqlitePickerDialog',{...args,control:'name'},opening));
        if (picker==='open') await page.locator(input).fill(patch.database,{timeout:remaining()});
        await gesture('sqlitePickerDialog',{...args,control:picker},{opening});
        settings=await wait(async()=>{
          const result=await read();
          return result && (picker==='cancel' || result.database===patch.database)?result:null;
        });
        if (picker==='open' && !titleReady(settings)) {
          // OpenDialogForm commits the path before the database field's blur refreshes the label.
          const item=await wait(()=>control('database'));
          const input=page.locator(item.selector);
          await input.focus({timeout:remaining()});
          await input.press('Tab',{timeout:remaining()});
          settings=await wait(async()=>{
            const result=await read();
            return result && titleReady(result)?result:null;
          });
        }
      } catch (error) {
        const cancel={...args,control:'cancel'};
        if ((dedicated || picker==='open') && opening && await inspect('sqlitePickerDialog',cancel,opening)) {
          await gesture('sqlitePickerDialog',cancel,{opening});
          await wait(read);
        }
        throw error;
      } finally { await opening?.dispose(); }
      if (picker==='cancel') return settings;
      continue;
    }
    if (!Object.hasOwn(expected,key) || expected[key]===settings[key]) continue;
    stage('sqlite_'+key);
    const get=async()=>control(key);
    const item=await wait(get);
    const locator=page.locator(item.selector);
    const options=()=>({timeout:remaining()});
    if (item.type==='checkbox' || item.type==='combo') {
      await locator.click({trial:true,...options()});
      if ((await get())?.selector!==item.selector) throw Error('Changed SQLite control');
      await locator.click(options());
      if (item.type==='combo') {
        const option=await wait(()=>inspect('sqliteOption',{target,key}));
        await page.locator(option).click(options());
      }
    } else {
      const text=String(patch[key]);
      const validation=dedicated && ['timeout','cache_size'].includes(key) ? await capture('armValidation',{target,key}) : null;
      try {
        await locator.fill(typeof patch[key]==='number'?text.replace('.',item.decimalSeparator??'.'):text,options());
        await locator.press('Tab',options());
        if (validation) {
          const outcome=await wait(async()=>await inspect('fieldValidation',{key},validation) ? 'dialog'
            : (await read())?.[key]===expected[key] ? 'ok' : null);
          if (outcome==='dialog') {
            await gesture('fieldValidation',{key},{opening:validation});
            throw Object.assign(Error('SQLite field validation failed'),{sqliteCode:'SQLITE_WIZARD_VALIDATION'});
          }
        }
      } finally { await validation?.dispose(); }
    }
    settings=await wait(async()=>{
      const current=await read();
      if (!current || current[key]!==expected[key]) return null;
      if (key==='encrypted' && !current.encrypted && current.login_prompt) return null;
      return (key==='database' || key==='label_mode') && !titleReady(current)?null:current;
    });
  }
  if (refresh) {
    if (dedicated && settings.label_mode==='auto') return settings;
    if (settings.label_mode!=='custom') throw Error('Only a custom title can be refreshed');
    stage('sqlite_refresh_title');
    await gesture('sqliteRefresh',{target});
    settings=await wait(async()=>{
      const current=await read();
      return current?.label_mode==='custom' && current.title==='SQLite'?current:null;
    });
  }
  if (!Object.keys(expected).every(key=>settings[key]===expected[key])) throw Error('SQLite settings changed');
  return settings;
}

function sqliteSurface({task,phase,args,field,native,selector,exact,opening,wizard,windows,view,card,errorBox,fields,runtime,safeDatabase}) {
  const ui=runtime(task);
  const errorInstance=()=>globalThis.bg.ext.errormessage?.ErrorMsg?.FInstance;
  if (phase==='sqliteRefresh') return selector(field('fldLabel;trg_trgReturnDefaultConnectionTitle'));
  if (phase==='sqlitePicker' || phase==='sqlitePickerOpening') {
    const id=selector(field('pedDatabasePath;ValueControl;trg_picker'));
    if (phase==='sqlitePicker') return id;
    return id && args.selector===id?{wizard,view,card}:null;
  }
  if (['sqliteDialog','sqlitePickerDialog','sqlitePasswordPrompt'].includes(phase)) {
    const [dialog]=windows;
    const sameView=wizard===opening?.wizard && view===opening?.view;
    const connectList=!wizard && opening?.wizard && args.phase==='sqliteConnect';
    if (!opening || (!sameView && !connectList) || card!==opening.card || windows.length!==1
      || ui.classifyOverlays({ownedWizard:wizard,expectedModal:dialog}).hasBlockingOverlay) return null;
    if (phase==='sqlitePasswordPrompt') {
      const tid='DBLoginPromptForm';
      const manager=globalThis.Ext.WindowManager, prompt=native(dialog);
      if (dialog!==exact(tid) || prompt?.$className!=='bg.app.view.DBLoginPromptForm' || prompt.modal!==true
        || prompt.title!=='Подключение к БД' || manager?.getActive?.()!==prompt || prompt.zIndexManager!==manager) return null;
      const control=name=>{
        const el=exact(tid+';'+name);
        return el && dialog.contains(el)?el:null;
      };
      const tag=native(control('edtDatabaseTag')), path=native(control('edtDatabasePath'));
      const login=native(control('edtLogin')), password=native(control('edtPassword'));
      const apply=control('btnApply'), cancel=control('btnCancel');
      if (tag?.readOnly!==true || path?.readOnly!==true || path.getValue?.()!==args.settings.database
        || login?.disabled!==true || login.getValue?.()!=='' || password?.disabled!==false || password.readOnly
        || password.inputType!=='password' || native(apply)?.disabled!==false || apply.textContent.trim()!=='Подключиться'
        || native(cancel)?.disabled!==false || cancel.textContent.trim()!=='Отмена') return null;
      if (!opening.prompt) {
        opening.prompt=prompt;
        opening.promptError=errorBox()?.cfg;
        opening.promptInfo=errorInstance()?.FErrorMessageInfo;
      }
      return opening.prompt===prompt?selector(cancel):null;
    }
    if (phase==='sqlitePickerDialog') {
      const manager=globalThis.Ext.WindowManager, picker=native(dialog);
      if (!picker?.modal || dialog!==exact('OpenDialogForm') || manager?.getActive?.()!==picker
        || picker.$className!=='bg.filedialog.view.OpenDialogForm' || picker.zIndexManager!==manager) return null;
      const input=native(exact('OpenDialogForm;edtFileName'));
      const el=input?.inputEl?.dom;
      if (!el || el.disabled || el.readOnly || !dialog.contains(el)) return null;
      if (args.control==='name') {
        opening.picker??=picker;
        opening.input??=input;
        return opening.picker===picker && opening.input===input?selector(el):null;
      }
      if (picker!==opening.picker || input!==opening.input) return null;
      if (task.sqliteWizard && args.control==='inspect') {
        const filter=native(exact('OpenDialogForm;cbxFileType'));
        const path=native(exact('OpenDialogForm;cbbPathKind'));
        const grid=exact('OpenDialogForm;pnlFileStorage');
        const filter_value=filter?.getValue?.(), filter_label=filter?.getRawValue?.(), path_kind=path?.getRawValue?.();
        if (!grid || !dialog.contains(grid) || ![filter_value,filter_label,path_kind].every(v=>typeof v==='string')) return null;
        const gridCmp=native(grid), gridStore=gridCmp?.getStore?.();
        if (!gridStore || gridStore.isLoading?.() || gridStore.isLoaded?.() === false) return null;
        const gridView=gridCmp.getView?.();
        const visible_files=ui.all('[data-tid*=";colName_"]',grid).flatMap(cell=>{
          const name=ui.text(cell);
          if (!name || name==='.' || name==='..' || /[\/\\]/u.test(name)) return [];
          const row=gridView?.findItemByChild?.(cell) ?? cell.closest('[data-recordid]');
          const record=row && gridView?.getRecord?.(row);
          const entryType=record?.data?.Type ?? record?.data?.type;
          if (entryType===1 || entryType===2 || record?.data?.IsDirectory===true) return [];
          const type=/\.([a-z0-9]+)$/iu.exec(name)?.[1]?.toLowerCase() ?? '';
          return [{name,type}];
        }).sort((a,b)=>a.name.localeCompare(b.name));
        return {filter_value,filter_label,path_kind,visible_files};
      }
      const cancel=args.control==='cancel';
      const button=exact('OpenDialogForm;'+(cancel?'btnCancel':'btnOpen'));
      if (!cancel && (el.value!==task.parameters.settings.database || input.getValue()!==el.value)) return null;
      return button && dialog.contains(button) && native(button)?.disabled===false?selector(button):null;
    }
    const passed=dialog===globalThis.Ext.Msg?.el?.dom;
    const box=passed?globalThis.Ext.Msg:errorBox();
    const instance=task.sqliteWizard && !passed ? errorInstance() : null;
    const info=instance?.FErrorMessageInfo;
    const banner=box?.msg?.el?.dom, messages=instance?.FMessages?.el?.dom;
    const message=instance && !ui.visible(banner) ? messages : banner;
    const ok=box?.msgButtons?.ok, button=ok?.el?.dom;
    if (box?.el?.dom!==dialog || native(dialog)!==box || !box.cfg || box.cfg===(passed?opening.prior:opening.error)
      || instance && (!info || info===opening.errorInfo)
      || box.cfg.title!==(passed?'Тестирование соединения':'Loginom '+task.build)
      || !dialog.contains(message) || instance && !ui.visible(message)
      || !dialog.contains(button) || native(button)!==ok || ok.disabled!==false
      || button.textContent.trim()!=='OK' || !/^msgbox(?:-\d+)?;tlb;ok$/.test(button.getAttribute('data-tid'))) return null;
    const detail=instance ? ui.text(message) + (messages!==message && dialog.contains(messages) && ui.visible(messages)
      ? ' ' + ui.text(messages) : '') : dialog.textContent.replace(/\s+/gu,' ').trim();
    const testing=args.phase==='sqliteTest';
    const connectFailed=task.sqliteWizard && args.phase==='sqliteConnect' && !passed;
    const cancelled=args.passwordCancelled && opening.prompt && !passed && box.cfg!==opening.promptError
      && (!instance || info!==opening.promptInfo)
      && (!testing || ui.text(banner)==='Тестирование соединения') && /Подключение прервано/iu.test(detail);
    if (args.passwordCancelled && !cancelled) return null;
    const policy=!cancelled && args.removingEncryption && !passed &&
      /(?:нельзя|запрещено|запрещается|запрет(?: на)?|не допускается|не разрешено) отключ(?:ать|ить|ение) запроса? пароля|отключение запроса пароля (?:запрещено|не допускается|не разрешено)/iu.test(detail);
    const validation=task.sqliteWizard && /Значение не может быть отрицательным|не может быть больше 2073600|свойства ["«]CacheSize["»].*диапазон/iu.test(detail);
    if (!cancelled && !policy && !validation && !connectFailed && (!testing ||
      ui.text(banner)!==(passed?'Тестирование соединения прошло успешно':'Тестирование соединения') &&
      !(instance && !ui.visible(banner)))) return null;
    const id=selector(button);
    if (!id) return null;
    const kind=cancelled?'cancelled':policy?'policy':passed?'passed':'failed';
    if (!args.result) {
      opening.resultConfig=box.cfg;
      opening.resultInfo=info;
      if (!task.sqliteWizard) return {selector:id,kind};
      const message=passed?'Тестирование соединения прошло успешно'
        : /file is not a database/iu.test(detail)?'file is not a database'
        : /unable to open database file|cannot open|no such file|не удалось открыть|не найден|not exist|not found/iu.test(detail)?'Database file is unavailable'
        : /Не указана строка подключения/iu.test(detail)?'Не указана строка подключения'
        : /CacheSize/iu.test(detail)?'CacheSize is outside the supported range'
        : validation?'BusyTimeout is outside the supported range':'SQLite connection failed';
      return {selector:id,kind,diagnostic:{message,has_technical_details:Boolean(dialog.querySelector('[data-tid$=";btnDetais"]'))}};
    }
    return args.result.selector===id && args.result.kind===kind && box.cfg===opening.resultConfig && info===opening.resultInfo?id:null;
  }
  if (phase==='sqliteWarning') return field('btnDone')?.textContent.trim()==='Всё равно продолжить' &&
    (!task.sqliteWizard || field('btnError')) ? 'warning' : null;
  const editor=name=>name.startsWith('fld') || name.startsWith('cbx')?name:'ped'+name+';ValueControl';
  const component=name=>native(field(editor(name)));
  if (phase==='sqliteWizardState') {
    const rows=[...wizard.querySelectorAll('[data-tid]')].flatMap(el=>{
      const match=/;SQLiteUniDACDBConnectionWizard(?:;cntParams)?;(ped[A-Za-z]+)$/.exec(el.getAttribute('data-tid'));
      return match ? [[match[1],el,el.getBoundingClientRect()]] : [];
    });
    if (!rows.length) return null;
    const visible_fields=rows.filter(([,el,r])=>ui.visible(el) && r.width>0 && r.height>0).map(([name])=>name);
    const hidden_fields=rows.filter(([,,r])=>r.width===0 && r.height===0).map(([name])=>name);
    const one=name=>rows.find(([key])=>name===key)?.[1];
    const spinner=name=>Boolean(one(name) && ['up','down'].every(direction=>ui.all('.x-form-spinner-'+direction,one(name)).length>0));
    const container=field('SQLiteUniDACDBConnectionWizard;cntParams');
    const form=field('SQLiteUniDACDBConnectionWizard');
    const scroll=[container,form].find(el=>el?.scrollHeight>el?.clientHeight) ?? container ?? form;
    if (!scroll) return null;
    const scroll_height=scroll.scrollHeight, client_height=scroll.clientHeight;
    const address=one('pedDatabasePath'), error=field('btnError');
    const hint=address?.matches('[data-qtip]')?address:address?.querySelector('[data-qtip]');
    return {visible_fields,hidden_fields,spinners:{cache_size:spinner('pedPragmaCacheSize'),timeout:spinner('pedBusyTimeout')},
      database_hint:hint?.getAttribute('data-qtip')??'',has_picker:Boolean(field('pedDatabasePath;ValueControl;trg_picker')),
      variable_editors_available:ui.all('[data-tid$=";VariableControl"]',wizard)
        .filter(el=>native(el)?.disabled===false).length,
      scroll:{scroll_height,client_height,has_scroll:scroll_height>client_height},
      warning:{visible:Boolean(error),tooltip:error?.getAttribute('data-qtip')==='Не указана строка подключения'
        ? 'Не указана строка подключения':'',done_label:ui.text(field('btnDone'))}};
  }
  if (phase==='sqliteEnabled') {
    const enabled=cmp=>cmp?.disabled===false && !cmp.readOnly;
    return {without_client:enabled(component('WithoutClient')),clear_pool:enabled(component('ClearPoolOnDeactivate')),
      timeout:enabled(component('BusyTimeout')),login_prompt:enabled(component('LoginPrompt')),
      login:enabled(component('Login')),password:enabled(component('Password')),file_picker:!!field('pedDatabasePath;ValueControl;trg_picker'),
      test:enabled(native(field('btnTestConnection'))),finish:enabled(native(field('btnDone'))),
      connect:enabled(native(field('btnExecute')))};
  }
  if (phase==='sqliteControl' || phase==='sqliteOption') {
    const key=args.key;
    const choice=fields.choices[key];
    const name=fields.flags[key]??choice?.[0]??{mode:'InMemoryDB',database:'DatabasePath',
      title:'fldLabel',comment:'fldDescription',cache_size:'PragmaCacheSize',timeout:'BusyTimeout'}[key];
    const suffix=editor(name);
    const host=field(suffix);
    const cmp=native(host);
    if (!cmp || cmp.disabled || cmp.readOnly) return null;
    if (choice) {
      const text=choice[1][task.parameters.settings[key]];
      if (phase==='sqliteOption') {
        if (cmp.isExpanded!==true) return null;
        const picker=cmp.getPicker?.()?.el?.dom;
        if (picker?.getAttribute('data-tid')!==host.getAttribute('data-tid')+';boundlist') return null;
        const matches=ui.all('.x-boundlist-item',picker).filter(el=>el.textContent.trim()===text);
        return matches.length===1?selector(matches[0]):null;
      }
      const rows=ui.readCompleteStoreRows(cmp.getStore());
      const index=rows.items.findIndex(row=>row.get(cmp.displayField)===text);
      const trigger=field(suffix+';trg_picker');
      const id=host.contains(trigger) && selector(trigger);
      return id && rows.complete && index>=0?{selector:id,type:'combo'}:null;
    }
    const check=key==='mode'||fields.flags[key];
    const el=check?cmp.displayEl?.dom:cmp.inputEl?.dom;
    const id=el && host.contains(el) && selector(el);
    return id?{selector:id,type:check?'checkbox':'input',decimalSeparator:cmp.decimalSeparator}:null;
  }
  const value=name=>component(name)?.getValue?.();
  const number=name=>{
    const current=value(name);
    return current===null && component(name)?.getRawValue?.()===''?0:current;
  };
  const mode=value('InMemoryDB');
  const database=value('DatabasePath');
  const encrypted=value('UseEncryption');
  const loginPromptControl=component('LoginPrompt');
  const rawLoginPrompt=loginPromptControl?.getValue?.();
  if (typeof encrypted!=='boolean' || typeof rawLoginPrompt!=='boolean') return null;
  // Studio can retain the checked state when turning encryption off disables LoginPrompt.
  const login_prompt=!encrypted && loginPromptControl?.disabled===true ? false : rawLoginPrompt;
  const secureFlags=encrypted===login_prompt;
  if (phase==='sqliteActivation') {
    const create=value(fields.flags.create_if_missing);
    if (typeof mode!=='boolean' || typeof database!=='string' || database!==args.target.database
      || !mode && typeof create!=='boolean') return null;
    if (!safeDatabase(database,mode?'memory':'file',false,true)) return null;
    const savedPassword=encrypted && !login_prompt;
    return savedPassword || secureFlags?{file_creation_possible:!mode && create,savedPassword,encrypted}:null;
  }
  if (typeof mode!=='boolean' || typeof database!=='string') return null;
  const settings={mode:mode?'memory':'file',database,title:value('fldLabel'),comment:value('fldDescription'),
    cache_size:number('PragmaCacheSize'),timeout:number('BusyTimeout'),without_client:value('WithoutClient')};
  if (!safeDatabase(database,undefined,true,task.parameters.action==='set_active' || task.sqliteWizard)) return null;
  for (const [key,name] of Object.entries(fields.flags)) settings[key]=value(name);
  settings.login_prompt=login_prompt;
  for (const [key,[name,options]] of Object.entries(fields.choices)) {
    const combo=component(name);
    const rows=ui.readCompleteStoreRows(combo?.getStore?.());
    if (!rows.complete || rows.items.length!==Object.keys(options).length) return null;
    const selected=combo.getSelection?.();
    const text=selected?.get(combo.displayField);
    if (!rows.items.includes(selected) || combo.getRawValue()!==text) return null;
    settings[key]=Object.keys(options).find(option=>options[option]===text);
  }
  if (Object.values(settings).some(v=>v==null)) return null;
  if (['sqliteTest','sqliteOpening','sqliteConnect','sqliteFinish','sqliteAcceptEmpty'].includes(phase)) {
    const action=phase==='sqliteOpening'?args.phase:phase;
    const accept=action==='sqliteAcceptEmpty';
    const finish=action==='sqliteFinish' || accept;
    const preserveEmpty=task.sqliteWizard && args.preserveEmptyDatabase &&
      ['create','update'].includes(task.parameters.action) && args.target.database==='' && task.parameters.settings?.database;
    if (!secureFlags || !Object.keys(settings).every(k=>args.settings[k]===settings[k])
      || accept && (database!=='' || !task.parameters.accept_empty && !preserveEmpty)) return null;
    const button=field(finish?'btnDone':action==='sqliteConnect'?'btnExecute':'btnTestConnection');
    if (native(button)?.disabled!==false || finish
      && button.textContent.trim()!==(accept?'Всё равно продолжить':'Готово')) return null;
    const id=selector(button);
    if (phase!=='sqliteOpening') return id;
    return id && id===args.selector?{wizard,view,card,prior:globalThis.Ext.Msg?.cfg,error:errorBox()?.cfg,
      errorInfo:errorInstance()?.FErrorMessageInfo}:null;
  }
  return settings;
}
