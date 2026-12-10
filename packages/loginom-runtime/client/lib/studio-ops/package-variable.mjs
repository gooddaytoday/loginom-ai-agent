import {isDeepStrictEqual} from 'node:util';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const name = {type:'string', minLength:1, maxLength:128};
const types = {boolean:1, datetime:2, float:3, integer:4, string:5, variant:6};
const labels = ['','Логический','Дата/Время','Вещественный','Целый','Строковый','Переменный'];
const shape = (properties, required = Object.keys(properties)) => ({
  type:'object', additionalProperties:false, properties, required,
});
const scalar = {oneOf:[{type:'boolean'},{type:'number'},{type:'string',maxLength:4096}]};
const valueShapes = [...scalar.oneOf,shape({type:{enum:Object.keys(types).slice(0,5)},value:scalar})];
const value = {oneOf:valueShapes};
const type = {enum:Object.keys(types)};
const actionKey = 'package.variable.create';

function matchesValue(type,value) {
  switch (type) {
    case 'string': return typeof value==='string' && value.length<=4096;
    case 'boolean': return typeof value==='boolean';
    case 'float': return Number.isFinite(value);
    case 'integer': {
      if (typeof value==='number') return Number.isSafeInteger(value);
      if (typeof value!=='string' || !/^-?(0|[1-9]\d{0,18})$/.test(value) || value==='-0') return false;
      const n = BigInt(value);
      return n>=-(2n**63n) && n<2n**63n;
    }
    case 'datetime': {
      if (typeof value!=='string' || !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?$/.test(value)) return false;
      const d = new Date(value+'Z');
      return Number.isFinite(d.getTime()) && d.toISOString()===(value.length===19?value+'.000Z':value+'Z');
    }
    case 'variant': return value && typeof value==='object' && value.type!=='variant'
      && matchesValue(value.type,value.value);
    default: return false;
  }
}

export const packageVariableOp = {
  tool: {
    name:'dock_package_variable_create',
    description:'Create one package variable in the prepared writable draft or saved package. Use its document_id and select boolean, datetime, float, integer, string or variant. Omit value for NULL. For variant pass {type,value} with a scalar type. Use a local ISO date/time and pass a large integer as a decimal string. Verifies the package grid after adding. Saving the package is a separate operation. Inspect the original operation_id if the outcome is uncertain. When offered, observe the same Variables tab and use accept_observed_state to verify the result.',
    inputSchema:shape({operation_id:id, document_id:id, name, type, value},['operation_id','document_id','name','type']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action: {
    action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:30_000,
    output_schema:shape({document_id:id,name,type,value:{oneOf:[...valueShapes,{const:null}]}}),
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const source = metadata.workspacePreparation;
    const state = source?.state;
    const pkg = state?.package_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || pkg?.read_only!==false || !(pkg.persisted===true && typeof pkg.path==='string' && pkg.path.startsWith('/') ||
        pkg.persisted===false && pkg.path===null && state.created_draft===true)
      || !state.loginom_account || !state.workflow_ref || metadata.workflowRef?.workflow_id!==state.workflow_ref.workflow_id)
      throw Error('A prepared writable package is required');
    if (!/^[\p{L}_][\p{L}\p{N}_]{0,127}$/u.test(request.name)) throw Error('Invalid variable name');
    if (!Object.hasOwn(types,request.type) || request.value!==undefined && !matchesValue(request.type,request.value))
      throw Error('Value must match the selected package variable type');
    const url = new URL(loginomUrl);
    let value = request.value??null;
    // JSON sends -0 as 0. Keep the receipt's expected value in the same form.
    if (Object.is(value,-0)) value = 0;
    if (request.type==='variant' && Object.is(value?.value,-0)) value = {...value,value:0};
    const parameters = {document_id:request.document_id, name:request.name, type:request.type, value};
    const checkpoint = {source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      packagePath:pkg.path, origin:url.origin, pathname:url.pathname, build:state.target.loginom_build, workflowRef:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,types,labels,actionKey}};
  },
  browserCode:task=>`(${createVariable.toString()})(page,${JSON.stringify(task)},${inspectPackage.toString()})`,
  verifyCode(task) {
    return `async page => ${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED' && !isDeepStrictEqual(outcome.output,parameters))
      throw Error('The confirmed package variable differs from the request');
  },
  uncertainCode:'PACKAGE_VARIABLE_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation. Do not retry creating the variable while its outcome is uncertain.',
};

async function createVariable(page,task,inspect) {
  const proofKey = Symbol.for('loginom-dock.package-variable-proof.v1');
  let editorDispatched = task.verifyOnly===true;
  let ownership;
  const {name,type,value} = task.parameters;
  const scalar = type==='variant' ? value : {type,value};
  const result = (status,code,message) => ({
    action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    status, phase:status==='SUCCEEDED'?'verified':editorDispatched?'verification':'preconditions',
    effect_possible:editorDispatched, cleanup_complete:status!=='AMBIGUOUS', trace:[],
    output:status==='SUCCEEDED'?task.parameters:{},
    error:code?{code,message}:null,
  });
  const remaining = () => {
    const ms = task.deadline-Date.now();
    if (ms<=0) throw Error('Package variables deadline elapsed');
    return ms;
  };
  const observe = (stage,extra={}) => page.evaluate(inspect,{task,stage,ownership,...extra});
  const wait = async (stage,extra) => {
    for (;;) {
      remaining();
      const observed = await observe(stage,extra);
      if (observed!==null) return observed;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  // Resolve a unique owned control, then validate the exact handle again after
  // Playwright's actionability checks. No selector is supplied by the caller.
  const gesture = async (stage,action='click',extra={}) => {
    await wait(stage,extra);
    const control = await page.evaluateHandle(inspect,{task,stage,ownership,...extra,handle:true});
    try {
      const element = control.asElement();
      if (!element) throw Error('Package variable control disappeared');
      if (action==='fill') {
        if (!await observe(stage,{...extra,expected:element})) throw Error('Package variable field changed');
        await element.fill(extra.text,{timeout:remaining()});
        if (!await observe(stage,{...extra,expected:element})) throw Error('Package variable field changed');
        await element.press('Tab',{timeout:remaining()});
      } else {
        await element[action]({trial:true,timeout:remaining()});
        if (stage==='add') {
          ownership = await page.evaluateHandle(inspect,{task,stage,...extra,expected:element,armAdd:true});
          if (!await ownership.evaluate(owner=>owner!==null)) throw Error('Package variable Add is unavailable');
          try {
            const timeout = remaining();
            editorDispatched = true;
            await element[action]({timeout});
          } finally {
            await ownership.evaluate(owner=>owner.stopObserving());
          }
        } else if (stage==='apply') {
          if (!await observe(stage,{...extra,expected:element,armApply:true}))
            throw Error('Package variable Apply is unavailable');
          // Keep the original identities even if Playwright loses the click reply.
          page[proofKey] = {operationId:task.operationId,sessionId:task.sessionId,ownership};
          try {
            await element[action]({timeout:remaining()});
          } finally {
            await ownership.evaluate(owner=>owner.stopObservingApply());
          }
        } else {
          if (!await observe(stage,{...extra,expected:element})) throw Error('Package variable control changed');
          await element[action]({timeout:remaining()});
        }
      }
    } finally { await control.dispose(); }
  };
  try {
    if (task.verifyOnly) {
      const proof = page[proofKey];
      if (task.verifyNoOp || proof?.operationId!==task.operationId || proof.sessionId!==task.sessionId)
        throw Error('Package variable Apply proof unavailable');
      ownership = proof.ownership;
      if (!await observe('verify')) throw Error('Package variable result is still unavailable');
      return result('SUCCEEDED');
    }
    const previous = page[proofKey];
    delete page[proofKey];
    await previous?.ownership.dispose();

    const start = await wait('start');
    if (start==='scenario') {
      await gesture('package');
    }
    if (typeof start==='string') await gesture('variables','dblclick');
    const before = typeof start==='string' ? await wait('rows') : start;
    const key = name.toUpperCase();
    if (before.names.includes(key)) {
      return result('NOT_APPLIED','PACKAGE_VARIABLE_EXISTS','A variable with this name already exists on the package page.');
    }
    await gesture('add','click',{before:before.snapshot});
    await gesture('typePicker');
    await gesture('typeChoice');
    await gesture('name','fill',{text:name});
    await gesture('label','fill',{text:name});
    if (await wait('nullValue')!==(value===null)) await gesture('toggleNull');
    if (value!==null) {
      if (type==='variant') {
        await gesture('subtypePicker');
        await gesture('subtypeChoice');
      }
      if (!await wait('valueMatches')) {
        if (scalar.type==='boolean') {
          if (type==='variant') {
            await gesture('booleanPicker');
            await gesture('booleanChoice');
          } else await gesture('booleanRadio');
        } else await gesture('value','fill',{text:String(scalar.value)});
      }
    }
    await gesture('apply');
    await wait('verify');
    return result('SUCCEEDED');
  } catch {
    return editorDispatched
      ? result('AMBIGUOUS','PACKAGE_VARIABLE_UNCONFIRMED','The package page did not confirm the requested addition. Inspect this operation before making another change.')
      : result('NOT_APPLIED','PACKAGE_VARIABLE_UNAVAILABLE','The prepared package variables controls could not be verified.');
  } finally {
    if (page[proofKey]?.ownership!==ownership) await ownership?.dispose();
  }
}

function inspectPackage({task,stage,expected,handle,before,ownership,armAdd,armApply}) {
  const {workflowRef:workflow,parameters,types,labels} = task;
  const {type,value} = parameters;
  const scalar = type==='variant' ? value : {type,value};
  if (stage==='verify' && ownership?.applyObserved!==true)
    throw Error('Package variable Apply was not observed');
  const bg = globalThis.bg;
  const prep = globalThis.__loginomDockPreparationV1;
  const app = bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const source = prep?.receipts?.get(task.source);
  const pkg = source?.packageNode;
  const owner = source?.stepSession;
  const file = pkg?.PackageFileName;
  const packagePath = file ? '/'+file.replaceAll('\\','/').replace(/^\/+/, '') : null;
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==parameters.document_id
    || source?.phase!=='verified' || source.workflowId!==workflow.workflow_id || JSON.parse(source.request).session!==task.sessionId
    || !owner || !conn?.Session || conn.Connected!==true || conn.UserName!==task.account || main.FReconnecting===true
    || owner.account!==task.account || owner.connection!==conn || owner.nativeSession!==conn.Session
    || owner.remote!==conn.FRemoteSession || owner.local!==conn.FSession
    || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
    || [...prep.receipts.values()].some(receipt=>receipt.restore?.pending || receipt.restore?.replaced)
    || !(pkg instanceof app.PackageTreeNode) || pkg.ReadOnly!==false || packagePath!==task.packagePath)
    throw Error('Prepared package changed');

  const visible = el => el.isConnected && el.getClientRects().length>0 && getComputedStyle(el).visibility!=='hidden';
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  const exact = tid => all('[data-tid='+JSON.stringify(tid)+']');
  const unique = matches => {
    if (matches.length>1) throw Error('Ambiguous package variable control');
    return matches[0];
  };
  const native = el => {
    const cmp = el && globalThis.Ext?.getCmp?.(el.id);
    return cmp?.el?.dom===el ? cmp : null;
  };
  const control = el => {
    if (!el) return null;
    if (expected && expected!==el) throw Error('Package variable control changed');
    return handle ? el : true;
  };
  const tab = unique(exact(workflow.tab_tid));
  if (tab!==source.tab || !tab.classList.contains('x-tab-active') || ownership && (ownership.tab!==tab || ownership.pkg!==pkg))
    throw Error('Prepared package tab changed');
  const controller = main.Items.Workspace.getActiveTab()?.Controller;
  const active = controller?.Node?.data?.node;
  const form = controller?.FController;
  const root = form?.FView?.el?.dom;
  const {prefix,navigation_path:path} = workflow;
  const pkgCrumb = unique(path.flatMap(({tid})=>exact(tid)).filter(el=>native(el)?._node?.data?.node===pkg));
  if (!pkgCrumb) throw Error('Prepared package breadcrumb changed');

  const activeBlocker = el => {
    const picker = el.closest('[data-tid="OpenDialogForm"]');
    const component = native(picker);
    return !(component?.$className==='bg.filedialog.view.OpenDialogForm' && component.hidden===true
      && [...prep.receipts.values()].some(receipt=>receipt.openDialogElement===picker && receipt.openDialog===component));
  };
  const dialog = unique(all('[data-tid="PackageVariableEditForm"],[data-tid$=";PackageVariableEditForm"]'));
  if (all('[role="dialog"],.x-window,.bg-dialog,.x-message-box').some(el=>el!==dialog && !dialog?.contains(el) && activeBlocker(el)))
    throw Error('Unexpected package dialog');
  if (all('.bg-mask-message,.x-mask-msg').some(activeBlocker)) return null;
  const scenario = source.nodeTargetWorkflowNode??source.stepWorkflowNode;
  if (stage==='start') {
    if (dialog) throw Error('Prepared package page required');
    if (type==='variant' && value?.type==='float' && bg.GetValueType(value.value)!==types.float)
      throw Error('The native Variant editor cannot preserve this float subtype');
    if (active===scenario) return 'scenario';
    if (active===pkg) return 'package';
  }
  if (stage==='package') {
    if (dialog || active!==scenario) throw Error('Prepared scenario changed');
    return control(pkgCrumb);
  }
  if (stage==='variables') {
    if (active===scenario) return null;
    if (dialog || active!==pkg || !root || !visible(root)) throw Error('Package navigation changed');
    const tile = unique(exact(prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные'));
    return control(tile && root.contains(tile) && tile.textContent.trim()==='Переменные' ? tile : null);
  }

  if (active===pkg) return null;
  if (active?.ParentNode!==pkg || !root || !visible(root)) throw Error('Package variables page changed');
  if (!(form instanceof app.PackageVariablesForm) || form.FRestricted!==false)
    throw Error('Writable package variables page required');
  const grid = form.Items.grdPackageVariables;
  const gridElement = grid?.el?.dom;
  if (!gridElement || !visible(gridElement) || !root.contains(gridElement)) return null;
  const store = grid.getStore();
  if (store!==form.FVariablesStore || ownership && (ownership.form!==form || ownership.store!==store))
    throw Error('Package variable grid owner changed');
  if (store.isLoading()) return null;
  const proxy = store.getProxy();
  if (!(proxy instanceof bg.ext.CollectionProxy) || proxy.enablePaging!==false
    || store.isLoaded()!==true || store.getRemoteFilter()!==false)
    throw Error('Incomplete package variable grid');
  const filtered = store.isFiltered();
  if (typeof filtered!=='boolean') throw Error('Package variable filter state unavailable');
  // The empty search retains a disabled DisplayName filter in the store.
  if (filtered) {
    const filters = store.getFilters().items;
    if (!Array.isArray(filters) || !filters.length || filters.some(filter=>filter?.getDisabled?.()!==true))
      throw Error('Incomplete package variable grid');
  }
  const data = store.getData();
  const records = data.items;
  const unfiltered = data.getSource();
  // Compare against the live local collection. The last load total can lag after Add.
  const full = (unfiltered===null ? data : unfiltered)?.items;
  if (!Array.isArray(records) || records.length!==store.getCount()
    || !Array.isArray(full) || full.length!==records.length)
    throw Error('Incomplete package variable grid');
  const sourceRecords = new Set(full);
  if (records.some(record=>!sourceRecords.delete(record))) throw Error('Incomplete package variable grid');
  const fields = ['Index','Name','DisplayName','Description','DataType','DataValue','Hidden','Readonly'];
  // IPackageVariableModel.Fields defines the saved fields. The store adds these record keys.
  const metadataKeys = ['$id','$self','$inside'];
  const exactNumber = n => Object.is(n,-0) ? '-0' : n;
  const snapshotValue = (raw,declaredType) => {
    if (raw===null || raw===undefined) return raw;
    const rawType = typeof raw;
    const isDate = raw instanceof Date;
    let kind = declaredType;
    if (declaredType===types.variant) {
      // An integral JS number can represent either a native integer or an integral float.
      if (Number.isInteger(raw) || !isDate && !['boolean','number','bigint','string'].includes(rawType))
        return undefined;
      kind = bg.GetValueType(raw);
    }
    switch (kind) {
      case types.integer:
        // A number outside the safe range can stand for more than one Int64.
        if (Number.isSafeInteger(raw)) return [kind,'number',exactNumber(raw)];
        if (rawType==='bigint' && raw>=-(2n**63n) && raw<2n**63n) return [kind,'bigint',String(raw)];
        break;
      case types.float:
        if (Number.isFinite(raw)) return [kind,exactNumber(raw)];
        break;
      case types.datetime: {
        const time = isDate ? Date.prototype.getTime.call(raw) : NaN;
        if (Number.isFinite(time)) return [kind,time];
        break;
      }
      case types.boolean:
        if (rawType==='boolean') return [kind,raw];
        break;
      case types.string:
        if (rawType==='string') return [kind,raw];
        break;
    }
    return undefined;
  };
  const snapshot = ({data}) => {
    if (Reflect.ownKeys(data).some(key=>!fields.includes(key) && !metadataKeys.includes(key)))
      throw Error('Unexpected package variable field');
    const model = Object.fromEntries(fields.flatMap(key=>{
      const property = Object.getOwnPropertyDescriptor(data,key);
      if (!property) return [];
      if (property.value===undefined) throw Error('Package variable field unavailable');
      return [[key,property.value]];
    }));
    if (typeof model.Name!=='string' || !Object.values(types).includes(model.DataType)
      || (Object.hasOwn(model,'Index') && !Number.isSafeInteger(model.Index))
      || [model.DisplayName,model.Description].some(text=>text!=null && typeof text!=='string')
      || [model.Hidden,model.Readonly].some(flag=>flag!==undefined && typeof flag!=='boolean'))
      throw Error('Package variable model unavailable');
    if (Object.hasOwn(model,'Index')) model.Index = exactNumber(model.Index);
    if (Object.hasOwn(model,'DataValue')) {
      model.DataValue = snapshotValue(model.DataValue,model.DataType);
      if (model.DataValue===undefined) throw Error('Package variable value representation unavailable');
    }
    return model;
  };
  const unchanged = items => JSON.stringify(items.map(snapshot))===JSON.stringify(ownership?.before ?? before);
  const exactValue = (raw,declaredType) => {
    if (value===null) return raw===null;
    if (snapshotValue(raw,declaredType)?.[0]!==types[scalar.type]) return false;
    switch (scalar.type) {
      case 'datetime': {
        const pad = (n,length=2)=>String(n).padStart(length,'0');
        const date = [pad(raw.getFullYear(),4),pad(raw.getMonth()+1),pad(raw.getDate())].join('-');
        const time = [pad(raw.getHours()),pad(raw.getMinutes()),pad(raw.getSeconds())].join(':');
        return date+'T'+time+'.'+pad(raw.getMilliseconds(),3)===(scalar.value.length===19?scalar.value+'.000':scalar.value);
      }
      case 'integer':
        return !Object.is(raw,-0) && BigInt(raw)===BigInt(scalar.value);
      default: return Object.is(raw,scalar.value);
    }
  };
  if (stage==='start' || stage==='rows') {
    if (dialog) return null;
    const original = full.map(snapshot);
    return {names:full.map(row=>row.data.Name.toUpperCase()),snapshot:original};
  }
  if (stage==='verify') {
    if (dialog) return null;
    const draft = ownership.draft;
    const present = full.includes(draft);
    if (!unchanged(present ? full.filter(row=>row!==draft) : full)) throw Error('Package variable inventory differs');
    if (!present) return null;
    const data = draft.data;
    if (data.Name!==parameters.name || data.DataType!==types[type] || !exactValue(data.DataValue,data.DataType))
      throw Error('Package variable inventory differs');
    return true;
  }
  if (stage==='add') {
    if (dialog || !unchanged(full)) throw Error('Package variables changed before opening the editor');
    const component = form.Items.btnAdd;
    const button = component?.el?.dom;
    if (!button || !visible(button) || !root.contains(button) || component.isDisabled())
      throw Error('Package variable Add is unavailable');
    const buttonControl = control(button);
    if (!armAdd) return buttonControl;
    // OnAdd inserts the record synchronously, then awaits sync before showing its editor.
    const collection = unfiltered ?? data;
    let click;
    const owner = {form,store,tab,pkg,before,draft:null,editor:null,stopObserving};
    const trackClick = event => {
      if (event.isTrusted && event.composedPath().includes(button)) click = event;
    };
    const trackRecord = (_,details) => {
      if (click?.eventPhase && details.items.length===1 && !details.next && !details.replaced)
        owner.draft = details.items[0];
    };
    function stopObserving() {
      window.removeEventListener('click',trackClick,true);
      collection.un('add',trackRecord);
    }
    collection.on('add',trackRecord,null,{single:true});
    window.addEventListener('click',trackClick,true);
    return owner;
  }
  if (!dialog) {
    if (ownership?.editor) throw Error('Package variable editor closed before Apply');
    return null;
  }
  const view = native(dialog);
  const editor = view?.Controller;
  // Native Add syncs one provisional record before opening the editor.
  const draft = editor?.GetNewRecord?.();
  if (!(editor instanceof app.PackageVariableEditForm) || editor.FView!==view || editor.FOwner!==form
    || editor.AddMode!==true || !draft || draft!==ownership?.draft || !records.includes(draft)
    || ownership.editor && ownership.editor!==editor)
    throw Error('Package variable editor owner unavailable');
  if ((!ownership.editor || stage==='apply') && !unchanged(full.filter(row=>row!==draft)))
    throw Error('Package variables changed while editing the draft');
  ownership.editor ??= editor;
  const field = suffix => {
    const tid = 'PackageVariableEditForm;'+suffix;
    return unique([...dialog.querySelectorAll('[data-tid]')].filter(el=>{
      const actual = el.getAttribute('data-tid');
      return visible(el) && (actual===tid || actual.endsWith(';'+tid));
    }));
  };
  const input = suffix => {
    const el = field(suffix);
    return el ? unique([...el.querySelectorAll('input')].filter(visible)) : null;
  };
  const pick = (picker,value,label) => {
    if (!picker?.el?.dom || !visible(picker.el.dom)) return null;
    const items = picker.getStore().getData().items;
    const choice = unique(items.filter(({data})=>data.Value===value || data.DisplayText===label));
    if (choice?.data.Value!==value || choice.data.DisplayText!==label) throw Error('Native picker entry differs');
    const item = picker.getNode(choice);
    const text = item?.querySelector('.bg-combo-item-content') ?? item;
    if (!item || !visible(item) || !picker.el.dom.contains(item) || picker.getRecord(item)!==choice
      || text.innerText.trim()!==label) throw Error('Visible picker entry differs from its store');
    return control(item);
  };
  const combo = native(field('cbxDataType'));
  if (stage==='typePicker') {
    const trigger = field('cbxDataType;trg_picker');
    return control(combo?.el.dom.contains(trigger) ? trigger : null);
  }
  if (stage==='typeChoice') {
    if (combo?.picker?.getStore()!==combo?.getStore()) throw Error('Type picker store changed');
    return pick(combo.picker,types[type],labels[types[type]]);
  }
  if (combo?.getValue()!==types[type]) throw Error('Package variable type not confirmed');
  const isNull = native(field('cbxNullValue'))?.getValue();
  if (stage==='name') return control(input('edtName'));
  if (stage==='label') return control(input('edtDisplayName'));
  if (typeof isNull!=='boolean') throw Error('Package variable NULL state unavailable');
  if (stage==='nullValue') return isNull;
  if (stage==='toggleNull') {
    const fieldElement = field('cbxNullValue');
    const toggle = native(fieldElement)?.displayEl?.dom;
    return control(toggle && fieldElement.contains(toggle) && visible(toggle) ? toggle : null);
  }

  const variant = editor.FVariantEditor;
  const current = variant?.CurrentEditor;
  const owned = el => control(el && visible(el) && current?.el.dom.contains(el) && dialog.contains(el) ? el : null);
  if (value!==null && (isNull || !current?.el.dom || !dialog.contains(current.el.dom)))
    throw Error('Package variable value editor unavailable');
  const inner = variant?.FVariantEditor;
  if (stage==='subtypePicker') return owned(inner?.GetDataTypeTrigger()?.el.dom);
  if (stage==='subtypeChoice') {
    const picker = inner?.FDataTypeList;
    return picker?.pickerField===current ? pick(picker,types[scalar.type],labels[types[scalar.type]]) : null;
  }
  if (type==='variant' && value!==null && inner?.GetDataType()!==types[scalar.type])
    throw Error('Package variable subtype not confirmed');
  if (stage==='valueMatches') return exactValue(variant.Value,types[scalar.type]);
  if (stage==='value') return owned(current.inputEl?.dom);
  if (stage==='booleanRadio') {
    const radio = unique(current.items.items.filter(item=>item.inputValue===bg.BooleanToString(value)));
    return owned(radio?.displayEl?.dom);
  }
  if (stage==='booleanPicker') return owned(current.getTrigger('picker')?.el.dom);
  if (stage==='booleanChoice') return pick(current.picker,scalar.value,bg.BooleanToString(scalar.value));
  if (stage!=='apply' || native(field('edtName'))?.getValue()!==parameters.name
    || native(field('edtDisplayName'))?.getValue()!==parameters.name || isNull!==(value===null)
    || (!isNull && (!exactValue(variant.Value,types[scalar.type]) || current.getActiveErrors().length)))
    throw Error('Package variable draft changed before confirmation');
  const button = field('btnApply');
  const applyControl = control(button);
  if (armApply && applyControl) {
    const trackApply = event => {
      if (!event.isTrusted || !event.composedPath().includes(button)) return;
      try {
        ownership.applyObserved = inspectPackage({task,stage,expected:button,ownership})===true;
      } catch {
        ownership.applyObserved = false;
      }
    };
    window.addEventListener('click',trackApply,true);
    ownership.stopObservingApply = () => window.removeEventListener('click',trackApply,true);
  }
  return applyControl;
}
