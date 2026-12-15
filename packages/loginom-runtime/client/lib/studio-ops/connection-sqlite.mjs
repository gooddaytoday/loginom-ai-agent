import {studioBrowserRuntime} from './shared-browser.mjs';

const flags={
  create_if_missing:'CreateDBIfNotExists', unicode_nocase:'NoCaseAsUnicode', unicode_case:'LowUpUnicode',
  system_tables:'SystemTables', quote_names:'QuotedObjectNames',
  single_session:'SingleConnectionMode', clear_pool:'ClearPoolOnDeactivate',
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

function expectedPatch(settings) {
  const result={...settings};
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
    const allowed=sqliteReceiptSettings(parameters,settings);
    for (const key of ['title','comment']) {
      if (parameters.label ? !Object.hasOwn(settings,key) : settings[key]!==allowed[key]) return false;
    }
  }
  return action==='cancel_sqlite' || Object.entries(expectedPatch(parameters.settings)).every(([key,value])=>actual[key]===value);
}

export function sqliteCode() {
  const source=`{surface:${sqliteSurface},runtime:${studioBrowserRuntime},fields:${JSON.stringify({flags,choices})}}`;
  return `{source:${JSON.stringify(source)},configure:${configureSqlite},expectedPatch:${expectedPatch},effects:${sqliteEffects},receiptSettings:${sqliteReceiptSettings},test:${testSqlite}}`;
}

async function testSqlite({page,settings,target,gesture,surfaceCode,inspect,wait,read,stage}) {
  let opening;
  try {
    await gesture('sqliteTest',{target,settings},{mutation:true,beforeClick:async selector=>{
      opening=await page.evaluateHandle(surfaceCode('sqliteOpening',{target,settings,selector}));
      if (!await opening.evaluate(value=>!!value)) throw Error('Test ownership changed');
    }});
    stage('sqlite_result');
    const result=await wait(()=>inspect('sqliteDialog',{target},opening));
    await gesture('sqliteDialog',{target,result},{opening});
    await wait(read);
    return {test_passed:result.passed,tested_settings:settings};
  } finally { await opening?.dispose(); }
}

async function configureSqlite({page,patch,initial,read,wait,remaining,safeDatabase,control,stage,
  picker,refresh,gesture,inspect,target,surfaceCode}) {
  if (picker!=='cancel' && !safeDatabase(patch.database??initial.database,patch.mode??initial.mode,true))
    throw Error('SQLite mode and database differ');
  const expected=this.expectedPatch(patch);
  // Studio commits the address before it updates the automatic label.
  const titleReady=settings=>settings.label_mode!=='auto' || settings.title===(settings.database || 'SQLite');
  let settings=initial;
  // Apply the label mode before editing a custom title.
  for (const key of [...Object.keys(initial).filter(key=>key!=='title'),'title']) {
    if (key==='database' && picker) {
      stage('sqlite_picker');
      let opening;
      const args={target,kind:'picker'};
      try {
        await gesture('sqlitePicker',args,{beforeClick:async selector=>{
          opening=await page.evaluateHandle(surfaceCode('sqlitePickerOpening',{...args,selector}));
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
        if (picker==='open' && opening && await inspect('sqlitePickerDialog',cancel,opening)) {
          await gesture('sqlitePickerDialog',cancel,{opening});
          await wait(read);
        }
        throw error;
      } finally { await opening?.dispose(); }
      if (picker==='cancel') return settings;
      continue;
    }
    if (!Object.hasOwn(patch,key) || patch[key]===settings[key]) continue;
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
      await locator.fill(typeof patch[key]==='number'?text.replace('.',item.decimalSeparator??'.'):text,options());
      await locator.press('Tab',options());
    }
    settings=await wait(async()=>{
      const current=await read();
      if (!current || current[key]!==expected[key]) return null;
      return (key==='database' || key==='label_mode') && !titleReady(current)?null:current;
    });
  }
  if (refresh) {
    if (settings.label_mode!=='custom') throw Error('Only a custom title can be refreshed');
    stage('sqlite_refresh_title');
    await gesture('sqliteRefresh',{target});
    settings=await wait(async()=>{
      const current=await read();
      return current?.label_mode==='custom' && current.title==='SQLite'?current:null;
    });
  }
  if (!Object.keys(patch).every(key=>settings[key]===expected[key])) throw Error('SQLite settings changed');
  return settings;
}

function sqliteSurface({task,phase,args,field,native,selector,exact,opening,wizard,windows,view,card,errorBox,fields,runtime,safeDatabase}) {
  const ui=runtime(task);
  if (phase==='sqliteRefresh') return selector(field('fldLabel;trg_trgReturnDefaultConnectionTitle'));
  if (phase==='sqlitePicker' || phase==='sqlitePickerOpening') {
    const id=selector(field('pedDatabasePath;ValueControl;trg_picker'));
    if (phase==='sqlitePicker') return id;
    return id && args.selector===id?{wizard,view,card}:null;
  }
  if (phase==='sqliteDialog' || phase==='sqlitePickerDialog') {
    const [dialog]=windows;
    if (!opening || wizard!==opening.wizard || view!==opening.view || card!==opening.card
      || windows.length!==1 || ui.classifyOverlays({ownedWizard:wizard,expectedModal:dialog}).hasBlockingOverlay) return null;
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
      const cancel=args.control==='cancel';
      const button=exact('OpenDialogForm;'+(cancel?'btnCancel':'btnOpen'));
      if (!cancel && (el.value!==task.parameters.settings.database || input.getValue()!==el.value)) return null;
      return button && dialog.contains(button) && native(button)?.disabled===false?selector(button):null;
    }
    const passed=dialog===globalThis.Ext.Msg?.el?.dom;
    const box=passed?globalThis.Ext.Msg:errorBox();
    const message=box?.msg?.el?.dom, button=box?.msgButtons?.ok?.el?.dom;
    if (box?.el?.dom!==dialog || native(dialog)!==box || box.cfg===(passed?opening.prior:opening.error)
      || box.cfg?.title!==(passed?'Тестирование соединения':'Loginom '+task.build) || !dialog.contains(message) || !dialog.contains(button)
      || button.textContent.trim()!=='OK' || !/^msgbox(?:-\d+)?;tlb;ok$/.test(button.getAttribute('data-tid'))) return null;
    if (message.textContent.trim()!==(passed?'Тестирование соединения прошло успешно':'Тестирование соединения')) return null;
    const id=selector(button);
    if (!id) return null;
    return args.result?args.result.selector===id && args.result.passed===passed?id:null:{selector:id,passed};
  }
  if (phase==='sqliteWarning') return field('btnDone')?.textContent.trim()==='Всё равно продолжить'?'warning':null;
  const editor=name=>name.startsWith('fld') || name.startsWith('cbx')?name:'ped'+name+';ValueControl';
  const component=name=>native(field(editor(name)));
  if (phase==='sqliteEnabled') {
    const enabled=cmp=>cmp?.disabled===false && !cmp.readOnly;
    return {without_client:enabled(component('WithoutClient')),clear_pool:enabled(component('ClearPoolOnDeactivate')),
      timeout:enabled(component('BusyTimeout')),file_picker:!!field('pedDatabasePath;ValueControl;trg_picker'),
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
  if (phase==='sqliteActivation') {
    const create=value(fields.flags.create_if_missing);
    if (typeof mode!=='boolean' || typeof database!=='string' || database!==args.target.database
      || !mode && typeof create!=='boolean') return null;
    if (!safeDatabase(database,mode?'memory':'file',false,true)) return null;
    return {file_creation_possible:!mode && create};
  }
  if (typeof mode!=='boolean' || typeof database!=='string') return null;
  const settings={mode:mode?'memory':'file',database,title:value('fldLabel'),comment:value('fldDescription'),
    cache_size:number('PragmaCacheSize'),timeout:number('BusyTimeout'),without_client:value('WithoutClient')};
  if (!safeDatabase(database,undefined,true)) return null;
  for (const [key,name] of Object.entries(fields.flags)) settings[key]=value(name);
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
  if (['sqliteTest','sqliteOpening','sqliteConnect'].includes(phase)) {
    const button=field(phase==='sqliteConnect'?'btnExecute':'btnTestConnection');
    if (value('UseEncryption')!==false || value('LoginPrompt')!==false
      || !Object.keys(settings).every(k=>args.settings[k]===settings[k]) || native(button)?.disabled!==false) return null;
    const id=selector(button);
    return phase!=='sqliteOpening'?id:id && id===args.selector?{wizard,view,card,prior:globalThis.Ext.Msg?.cfg,error:errorBox()?.cfg}:null;
  }
  if (phase==='sqliteFinish' || phase==='sqliteAcceptEmpty') {
    const accept=phase==='sqliteAcceptEmpty';
    if (value('UseEncryption')!==false || value('LoginPrompt')!==false
      || accept && (!task.parameters.accept_empty || database!=='')) return null;
    const button=field('btnDone');
    return Object.keys(settings).every(k=>args.settings[k]===settings[k]) && !native(button)?.disabled
      && button?.textContent.trim()===(accept?'Всё равно продолжить':'Готово')?selector(button):null;
  }
  return settings;
}
