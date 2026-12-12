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
const nullableValue = {oneOf:[...valueShapes,{const:null}]};
const type = {enum:Object.keys(types)};
const variableOutput = shape({document_id:id,name,type,value:nullableValue});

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

function normalizeVariantUpdateValue(value,matchesValue) {
  if (value?.type!=='float' || !Number.isInteger(value.value)) return value;
  const raw = Object.is(value.value,-0) ? 0 : value.value;
  const integer = Number.isSafeInteger(raw) ? raw : String(BigInt(raw));
  return matchesValue('integer',integer) ? {type:'integer',value:integer} : undefined;
}

function withoutValue({value, ...fields}) {
  return fields;
}

export const packageVariableOp = {
  tool: {
    name:'dock_package_variable_create',
    description:'Create one variable in the prepared writable package. Pass document_id, a Latin identifier and a type: boolean, datetime, float, integer, string or variant. Omit value for NULL. Use a local ISO datetime, a decimal string for a large integer and {type,value} for a Variant. Checks the package grid and returns to the prepared scenario. If uncertain, inspect the original operation_id.',
    inputSchema:shape({operation_id:id, document_id:id, name, type, value},['operation_id','document_id','name','type']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action: {
    action_key:'package.variable.create', revision:'1', capability:'package.variable.create', timeout_ms:30_000,
    output_schema:variableOutput,
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    return prepareVariable(request,context,'create');
  },
  browserCode:task=>`(${changeVariable.toString()})(page,${JSON.stringify(task)},args=>(${inspectPackage.toString()})(
    args,${matchesValue.toString()},${normalizeVariantUpdateValue.toString()}))`,
  verifyCode(task) {
    return `async page => ${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED' && !isDeepStrictEqual(outcome.output,parameters))
      throw Error('The confirmed package variable differs from the request');
  },
  redactForLog(record) {
    return {...record,
      ...(record.parameters && {parameters:withoutValue(record.parameters)}),
      ...(record.output && {output:withoutValue(record.output)}),
    };
  },
  uncertainCode:'PACKAGE_VARIABLE_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation before another package variable change. If it is NOT_APPLIED with cleanup incomplete, wait for loading to finish, observe the original tab, and use dock_operation_recover with accept_observed_state.',
};

const editFields = {document_id:id,name};
export const packageVariableUpdateOp = {
  ...packageVariableOp,
  tool:{
    name:'dock_package_variable_update',
    description:'Update one variable in the prepared writable package by case-insensitive Name. Pass type and/or value. Use null to clear the value, or omit value to preserve it when compatible. For Variant pass {type,value}; an integral float can become an integer subtype. Checks the package grid and returns to the prepared scenario. If uncertain, inspect the original operation_id.',
    inputSchema:shape({operation_id:id,...editFields,type,value:nullableValue},['operation_id','document_id','name']),
    annotations:packageVariableOp.tool.annotations,
  },
  action:{...packageVariableOp.action,action_key:'package.variable.update',capability:'package.variable.update'},
  prepare(request,context) {
    return prepareVariable(request,context,'update');
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const output = outcome.output;
    if (output.document_id!==parameters.document_id || output.name.toUpperCase()!==parameters.name.toUpperCase()
      || (parameters.type!==undefined && output.type!==parameters.type)
      || ('value' in parameters && !isDeepStrictEqual(output.value,parameters.value))
      || (output.value!==null && !matchesValue(output.type,output.value)))
      throw Error('The confirmed package variable differs from the request');
  },
};

export const packageVariableDeleteOp = {
  ...packageVariableOp,
  tool:{
    name:'dock_package_variable_delete',
    description:'Delete one user variable in the prepared writable package by case-insensitive Name. Confirms the native deletion, checks the remaining package rows and returns to the prepared scenario. If uncertain, inspect the original operation_id.',
    inputSchema:shape({operation_id:id,...editFields}),
    annotations:{...packageVariableOp.tool.annotations,destructiveHint:true},
  },
  action:{...packageVariableOp.action,action_key:'package.variable.delete',capability:'package.variable.delete',
    output_schema:shape(editFields)},
  prepare(request,context) {
    return prepareVariable(request,context,'delete');
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED' && (outcome.output.document_id!==parameters.document_id
      || outcome.output.name.toUpperCase()!==parameters.name.toUpperCase()))
      throw Error('The confirmed package variable differs from the request');
  },
};

function prepareVariable(request,{studioWorkspace},mode) {
  const {metadata,loginomUrl} = studioWorkspace;
  const source = metadata.workspacePreparation;
  const state = source?.state;
  const pkg = state?.package_ref;
  if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
    || pkg?.read_only!==false || !(pkg.persisted===true && typeof pkg.path==='string' && pkg.path.startsWith('/') ||
      pkg.persisted===false && pkg.path===null && state.created_draft===true)
    || !state.loginom_account || !state.workflow_ref || metadata.workflowRef?.workflow_id!==state.workflow_ref.workflow_id)
    throw Error('A prepared writable package is required');
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(request.name)) throw Error('Invalid variable name');
  if (mode==='update' && request.type===undefined && request.value===undefined)
    throw Error('Specify a package variable type and/or value');
  if ((mode==='create' || request.type!==undefined) && !Object.hasOwn(types,request.type)
    || request.value!==undefined && (mode==='create' || request.value!==null)
      && request.type!==undefined && !matchesValue(request.type,request.value))
    throw Error('Value must match the selected package variable type');
  const url = new URL(loginomUrl);
  let value = mode==='create' ? request.value??null : request.value;
  // JSON sends -0 as 0. Keep the receipt's expected value in the same form.
  if (Object.is(value,-0)) value = 0;
  if (Object.is(value?.value,-0)) value = {...value,value:0};
  if (mode==='update' && value!==undefined) {
    value = normalizeVariantUpdateValue(value,matchesValue);
    if (value===undefined) throw Error('Variant float is outside the native integer range');
  }
  const parameters = {document_id:request.document_id, name:request.name,
    ...(request.type===undefined ? {} : {type:request.type}), ...(value===undefined ? {} : {value})};
  const checkpoint = {source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
    packagePath:pkg.path, origin:url.origin, pathname:url.pathname, build:state.target.loginom_build, workflowRef:state.workflow_ref};
  return {parameters,checkpoint,browserTask:{...checkpoint,parameters,types,labels,mode,actionKey:'package.variable.'+mode}};
}

async function changeVariable(page,task,inspect) {
  const proofKey = Symbol.for('loginom-dock.package-variable-proof.v1');
  let editorDispatched = task.verifyOnly===true && !task.verifyCleanupOnly;
  let returnRequired = false;
  let cleanupComplete = true;
  let lastStage = 'start';
  let ownership;
  const {mode,parameters} = task;
  let output;
  const result = (status,code,message) => ({
    action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    status, phase:status==='SUCCEEDED'?'verified':editorDispatched?'verification':'preconditions',
    effect_possible:editorDispatched, cleanup_complete:cleanupComplete && status!=='AMBIGUOUS', trace:[],
    output:status==='SUCCEEDED'?output:{},
    error:code?{code,message}:null,
  });
  const failureReasons = new Map([
    ['Prepared package changed','package_changed'],
    ['Prepared package tab changed','tab_changed'],
    ['Prepared package breadcrumb changed','package_breadcrumb_changed'],
    ['Unexpected package dialog','unexpected_dialog'],
    ['Prepared scenario unavailable','scenario_unavailable'],
    ['Package navigation changed','navigation_changed'],
    ['Package variables page changed','page_changed'],
    ['Package variable grid owner changed','grid_owner_changed'],
    ['Incomplete package variable grid','incomplete_grid'],
    ['Package variable filter state unavailable','filter_state_unavailable'],
    ['Unexpected package variable field','unexpected_field'],
    ['Package variable field unavailable','field_unavailable'],
    ['Package variable model unavailable','model_unavailable'],
    ['Package variable value representation unavailable','value_representation_unavailable'],
    ['Package variable inventory differs','inventory_changed'],
    ['Package variable Apply was not observed','apply_unobserved'],
    ['Package variables deadline elapsed','deadline_elapsed'],
    ['Package variable store has not loaded','store_not_loaded'],
  ]);
  const diagnostic = (error,prefix='') => {
    const message = String(error?.message ?? '').split('\n',1)[0].replace(/^(?:page\.evaluate(?:Handle)?: )?(?:Error: )?/,'');
    const reason = failureReasons.get(message) ?? (error?.name==='TimeoutError' ? 'deadline_elapsed' : 'native_error');
    return prefix+'stage='+lastStage+' '+prefix+'reason='+reason;
  };
  const remaining = (pending = null) => {
    // Leave time to restore the graph after a preflight wait without extending the action deadline.
    const reserve = editorDispatched || lastStage==='return' || lastStage==='returned' ? 0 : 1000;
    const ms = task.deadline-Date.now()-reserve;
    if (ms<=0) throw Error(pending==='store_not_loaded' ? 'Package variable store has not loaded' : 'Package variables deadline elapsed');
    return ms;
  };
  const observe = (stage,extra={},method='evaluate') => {
    lastStage = stage;
    return page[method](inspect,{task,stage,ownership,...extra});
  };
  const wait = async (stage,extra) => {
    lastStage = stage;
    let pending = null;
    for (;;) {
      remaining(pending);
      pending = await observe(stage,{...extra,poll:true});
      if (pending!==null && pending!=='store_not_loaded') return pending;
      if (pending==='store_not_loaded') returnRequired = true;
      await page.waitForTimeout(Math.min(80,remaining(pending)));
    }
  };
  const returnToScenario = async () => {
    await wait('return');
    await wait('returned');
  };
  // Resolve a unique owned control, then validate the exact handle again after
  // Playwright's actionability checks. No selector is supplied by the caller.
  const gesture = async (stage,action='click',extra={}) => {
    if (await wait(stage,extra)==='native') {
      if (!await observe('showPackage')) throw Error('Package navigation changed');
      return;
    }
    const control = await observe(stage,{...extra,handle:true},'evaluateHandle');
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
          ownership = await observe(stage,{...extra,expected:element,armAdd:true},'evaluateHandle');
          if (!await ownership.evaluate(owner=>owner!==null)) throw Error('Package variable Add is unavailable');
          try {
            const timeout = remaining();
            editorDispatched = true;
            await element[action]({timeout});
          } finally {
            await ownership.evaluate(owner=>owner.stopObserving());
          }
        } else if (stage==='apply' || stage==='confirmDelete') {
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
      lastStage = 'verify';
      const proof = page[proofKey];
      const originalProof = proof?.operationId===task.operationId && proof.sessionId===task.sessionId;
      if (task.verifyCleanupOnly) {
        if (originalProof) throw Error('Unexpected package variable Apply proof');
        await returnToScenario();
        return result('NOT_APPLIED','PACKAGE_VARIABLE_UNAVAILABLE','Studio confirmed the return to the prepared scenario. The variable change was not applied.');
      }
      if (task.verifyNoOp || !originalProof)
        throw Error('Package variable Apply proof unavailable');
      ownership = proof.ownership;
      output = await observe('verify');
      if (!output) throw Error('Package variable result is still unavailable');
      await returnToScenario();
      return result('SUCCEEDED');
    }
    const previous = page[proofKey];
    delete page[proofKey];
    await previous?.ownership.dispose();

    const start = await wait('start');
    returnRequired = true;
    if (start==='scenario') {
      await gesture('package');
    }
    if (typeof start==='string') await gesture('variables','dblclick');
    const before = typeof start==='string' ? await wait('rows') : start;
    const key = parameters.name.toUpperCase();
    if (mode==='create' && before.names.includes(key)) {
      await returnToScenario();
      return result('NOT_APPLIED','PACKAGE_VARIABLE_EXISTS','A variable with this name already exists on the package page.');
    }
    let desired = parameters;
    if (mode==='create') await gesture('add','click',{before:before.snapshot});
    else {
      if (!before.names.includes(key)) {
        await returnToScenario();
        return result('NOT_APPLIED','PACKAGE_VARIABLE_NOT_FOUND','No package variable has this name.');
      }
      ownership = await observe('select',{before:before.snapshot},'evaluateHandle');
      desired = await ownership.evaluate(owner=>owner.output);
      if (!desired) {
        await ownership.dispose();
        ownership = undefined;
        await returnToScenario();
        return result('NOT_APPLIED','PACKAGE_VARIABLE_VALUE_INCOMPATIBLE','Supply a value compatible with the selected type, or null.');
      }
      editorDispatched = true;
      if (!await observe(mode==='delete' ? 'delete' : 'edit'))
        throw Error('Package variable editor did not open');
    }
    if (mode==='delete') await gesture('confirmDelete');
    else {
      const {name,type,value} = desired;
      const scalar = type==='variant' ? value : {type,value};
      await gesture('typePicker');
      await gesture('typeChoice');
      if (mode==='create') {
        await gesture('name','fill',{text:name});
        await gesture('label','fill',{text:name});
      }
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
    }
    output = await wait('verify');
    await returnToScenario();
    return result('SUCCEEDED');
  } catch (error) {
    let details = diagnostic(error);
    if (!task.verifyOnly && !editorDispatched && lastStage!=='return' && lastStage!=='returned') {
      try { await returnToScenario(); } catch (cleanupError) {
        cleanupComplete = !returnRequired;
        details += ' '+diagnostic(cleanupError,'cleanup_');
      }
    } else cleanupComplete = false;
    return editorDispatched
      ? result('AMBIGUOUS','PACKAGE_VARIABLE_UNCONFIRMED','Studio did not confirm the change and return to the scenario. Inspect this operation before making another change. '+details)
      : result('NOT_APPLIED','PACKAGE_VARIABLE_UNAVAILABLE','The prepared package variables controls could not be verified. '+details);
  } finally {
    if (page[proofKey]?.ownership!==ownership) await ownership?.dispose();
  }
}

function inspectPackage({task,stage,expected,handle,before,ownership,armAdd,armApply,poll},matchesValue,normalizeVariantUpdateValue) {
  const {workflowRef:workflow,parameters,types,labels,mode} = task;
  const desired = ownership?.output ?? parameters;
  const {type,value} = desired;
  const scalar = type==='variant' ? value : {type,value};
  if (stage==='verify' && ownership?.applyObserved!==true)
    throw Error('Package variable Apply was not observed');
  const bg = globalThis.bg;
  const nativeVariantType = raw => {
    try { return bg.GetValueType?.(raw); } catch { return undefined; }
  };
  const supportsVariantFloat = (type,value) =>
    type!=='variant' || value?.type!=='float' || nativeVariantType(value.value)===types.float;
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

  const activeBlocker = el => {
    const picker = el.closest('[data-tid="OpenDialogForm"]');
    const component = native(picker);
    return !(component?.$className==='bg.filedialog.view.OpenDialogForm' && component.hidden===true
      && [...prep.receipts.values()].some(receipt=>receipt.openDialogElement===picker && receipt.openDialog===component));
  };
  const dialog = unique(all('[data-tid="PackageVariableEditForm"],[data-tid$=";PackageVariableEditForm"]'));
  const message = globalThis.Ext?.Msg;
  const confirmDialog = ownership?.deletePrompt && message?.cfg===ownership.deletePrompt ? message.el?.dom : null;
  if (all('[role="dialog"],.x-window,.bg-dialog,.x-message-box').some(el=>el!==dialog && !dialog?.contains(el)
    && el!==confirmDialog && !confirmDialog?.contains(el) && activeBlocker(el)))
    throw Error('Unexpected package dialog');
  if (all('.bg-mask-message,.x-mask-msg').some(activeBlocker)) return null;
  const scenario = source.nodeTargetWorkflowNode??source.stepWorkflowNode;
  const showNode = async node => {
    // TabForm.DoShowNode reads record.data.node via the map store.
    const record = controller.FMapStore?.GetNodeByRef?.(node);
    if (record?.data?.node!==node) throw Error('Package navigation changed');
    await controller.DoShowNode(record);
    return true;
  };
  const graphReady = () => {
    const graph = unique(exact(prefix+';ModelForm;cmpDiagram'));
    const bounds = graph?.getBoundingClientRect();
    return bounds?.width>0 && bounds.height>0
      && form instanceof app.ModelForm && form.FDiagram?.FmxGraph?.container===graph;
  };
  const scenarioStage = stage==='return' || stage==='returned' || stage==='verify' && active===scenario;
  if (scenarioStage || stage==='package' || stage==='showPackage') {
    let scenarioPackage = scenario;
    let depth = 0;
    for (; scenarioPackage && depth<32 && !(scenarioPackage instanceof app.PackageTreeNode); depth++)
      scenarioPackage = scenarioPackage.ParentNode;
    if (dialog || !(scenario instanceof app.WorkFlowTreeNode) || scenarioPackage!==pkg)
      throw Error('Prepared scenario unavailable');
    if (stage==='package' || stage==='showPackage') {
      if (active!==scenario) throw Error('Prepared scenario changed');
      if (!graphReady()) return null;
      const crumb = unique(path.flatMap(({tid})=>exact(tid)).filter(el=>native(el)?._node?.data?.node===pkg));
      const expectedCrumb = path.at(-1-depth);
      if (!crumb && expectedCrumb && exact(expectedCrumb.tid).length)
        throw Error('Prepared package breadcrumb changed');
      if (stage==='showPackage') {
        if (crumb) return null;
        return showNode(pkg);
      }
      if (!crumb && !handle && !expected) return 'native';
      return control(crumb);
    }
    if (active===scenario) {
      if (!graphReady()) return null;
      if (stage==='verify' && !ownership?.gridVerified) throw Error('Package variable grid proof unavailable');
      return stage==='verify' ? desired : true;
    }
    if (stage==='returned' || !active) return null;
    if (active!==pkg && active.ParentNode!==pkg || active===pkg && ownership
      || ownership && (ownership.form!==form || !ownership.gridVerified))
      throw Error('Prepared package variables page changed before returning');
    if (!root || !visible(root) || active!==pkg && !(form instanceof app.PackageVariablesForm)) return null;
    return showNode(scenario);
  }
  if (stage==='start') {
    if (dialog) throw Error('Prepared package page required');
    if (!supportsVariantFloat(type,value))
      throw Error('The native Variant editor cannot preserve this float subtype');
    if (active===scenario) return 'scenario';
    if (active===pkg) return 'package';
  }
  if (stage==='variables') {
    if (dialog) throw Error('Package navigation changed');
    if (!active || active===scenario || !root || !visible(root)) return null;
    if (active!==pkg) throw Error('Package navigation changed');
    if (typeof app.PackageListForm==='function' && !(form instanceof app.PackageListForm)) return null;
    const tile = unique(exact(prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные'));
    return control(tile && root.contains(tile) && tile.textContent.trim()==='Переменные' ? tile : null);
  }

  if (!active || active===pkg || !root || !visible(root)) return null;
  if (active.ParentNode!==pkg) throw Error('Package variables page changed');
  if (!(form instanceof app.PackageVariablesForm)) return null;
  const grid = form.Items?.grdPackageVariables;
  const gridElement = grid?.el?.dom;
  if (!gridElement || !visible(gridElement) || !root.contains(gridElement)) return null;
  if (form.FRestricted!==false) throw Error('Writable package variables page required');
  const store = grid.getStore();
  if (!store || !form.FVariablesStore) return null;
  if (store!==form.FVariablesStore || ownership && (ownership.form!==form || ownership.store!==store))
    throw Error('Package variable grid owner changed');
  if (store.isLoading() || store.isLoaded()!==true) return poll ? 'store_not_loaded' : null;
  const proxy = store.getProxy();
  if (!(proxy instanceof bg.ext.CollectionProxy) || proxy.enablePaging!==false
    || store.getRemoteFilter()!==false)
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
  const metadataKeys = ['$id','$self','$inside','id'];
  const exactNumber = n => Object.is(n,-0) ? '-0' : n;
  const snapshotValue = (raw,declaredType) => {
    if (raw===null || raw===undefined) return raw;
    const rawType = typeof raw;
    const isDate = raw instanceof Date;
    let kind = declaredType;
    if (declaredType===types.variant) {
      if (!isDate && !['boolean','number','bigint','string'].includes(rawType))
        return undefined;
      kind = nativeVariantType(raw);
    }
    const int64 = rawType==='bigint' && raw>=-(2n**63n) && raw<2n**63n;
    switch (kind) {
      case types.integer:
        // A number outside the safe range can stand for more than one Int64.
        if (Number.isSafeInteger(raw)) return [kind,'number',exactNumber(raw)];
        if (int64) return [kind,'bigint',String(raw)];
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
    // Keep an exact neighbour snapshot even when Studio cannot classify a loaded numeric Variant.
    // The Variant tag cannot satisfy exactValue's concrete subtype check.
    if (declaredType===types.variant) {
      if (Number.isFinite(raw) && (!Number.isInteger(raw) || Number.isSafeInteger(raw)))
        return [types.variant,'number',exactNumber(raw)];
      if (int64) return [types.variant,'bigint',String(raw)];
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
  const unchanged = (items,original=ownership?.before ?? before) => JSON.stringify(items.map(snapshot))===JSON.stringify(original);
  const localDate = raw => {
    const pad = (n,length=2)=>String(n).padStart(length,'0');
    const date = [pad(raw.getFullYear(),4),pad(raw.getMonth()+1),pad(raw.getDate())].join('-');
    const time = [pad(raw.getHours()),pad(raw.getMinutes()),pad(raw.getSeconds())].join(':');
    return date+'T'+time+'.'+pad(raw.getMilliseconds(),3);
  };
  const exactValue = (raw,declaredType) => {
    if (value===null) return raw===null;
    if (snapshotValue(raw,declaredType)?.[0]!==types[scalar.type]) return false;
    switch (scalar.type) {
      case 'datetime': return localDate(raw)===(scalar.value.length===19?scalar.value+'.000':scalar.value);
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
  if (stage==='select') {
    if (dialog || !unchanged(full)) throw Error('Package variables changed before selection');
    const draft = unique(full.filter(row=>row.data.Name.toUpperCase()===parameters.name.toUpperCase()));
    if (!draft) throw Error('Package variable no longer exists');
    const original = snapshot(draft);
    const owner = {form,store,tab,pkg,before,draft,original,editor:null};
    if (mode==='delete') return {...owner,output:{document_id:parameters.document_id,name:original.Name}};
    const names = Object.keys(types);
    const selectedType = parameters.type ?? names[original.DataType-1];
    let selectedValue = parameters.value;
    if (selectedValue===undefined) {
      const raw = draft.data.DataValue;
      const scalarType = names[original.DataValue?.[0]-1];
      const preserved = raw instanceof Date ? localDate(raw) : typeof raw==='bigint'
        ? Number.isSafeInteger(Number(raw)) ? Number(raw) : String(raw) : raw;
      selectedValue = raw===null || selectedType!=='variant' ? preserved : {type:scalarType,value:preserved};
      if (original.DataType===types.float && selectedType==='variant')
        selectedValue = normalizeVariantUpdateValue(selectedValue,matchesValue);
    }
    const output = selectedValue===null || matchesValue(selectedType,selectedValue) && supportsVariantFloat(selectedType,selectedValue)
      ? {document_id:parameters.document_id,name:original.Name,type:selectedType,value:selectedValue} : null;
    return {...owner,output};
  }
  if (stage==='edit' || stage==='delete') {
    if (dialog || !ownership.output || !full.includes(ownership.draft) || !unchanged(full))
      throw Error('Package variable changed before opening the editor');
    if (stage==='edit') form.StartVariableEdit([ownership.draft],false);
    else {
      const previous = message?.cfg;
      const deletion = form.DoDeleteVariables([ownership.draft]);
      Promise.resolve(deletion).then(()=>{ ownership.deleteComplete = true; },()=>{ ownership.deleteComplete = false; });
      const prompt = globalThis.Ext?.Msg?.cfg;
      if (typeof prompt?.fn!=='function' || prompt===previous) throw Error('Package variable delete prompt did not open');
      ownership.deletePrompt = prompt;
    }
    return true;
  }
  const armConfirmation = button => {
    const trackApply = event => {
      if (!event.isTrusted || !event.composedPath().includes(button)) return;
      try {
        ownership.applyObserved = inspectPackage({task,stage,expected:button,ownership},matchesValue,normalizeVariantUpdateValue)===true;
      } catch {
        ownership.applyObserved = false;
      }
      if (mode!=='create' && !ownership.applyObserved) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('click',trackApply,true);
    ownership.stopObservingApply = () => window.removeEventListener('click',trackApply,true);
  };
  if (stage==='confirmDelete') {
    if (!confirmDialog || !visible(confirmDialog) || dialog || !unchanged(full)
      || !full.includes(ownership.draft) || message.cfg.title!=='Удаление переменных'
      || message.msg?.el?.dom?.textContent.trim()!=='Вы действительно хотите удалить переменные?')
      throw Error('Package variable delete confirmation changed');
    const confirm = message.msgButtons?.yes;
    const button = confirm?.el?.dom;
    if (!button || !visible(button) || !confirmDialog.contains(button) || confirm.getText()!=='Удалить')
      throw Error('Package variable delete confirmation unavailable');
    const confirmControl = control(button);
    if (armApply) armConfirmation(button);
    return confirmControl;
  }
  if (stage==='verify') {
    if (dialog) return null;
    const draft = ownership.draft;
    const present = full.includes(draft);
    const neighbours = full.filter(row=>row!==draft);
    const before = mode==='create' ? ownership.before : ownership.before.filter(row=>row.Name!==desired.name);
    if (mode==='delete' && (ownership.deleteComplete===undefined || confirmDialog && visible(confirmDialog))) return null;
    if (!unchanged(neighbours,before)) throw Error('Package variable inventory differs');
    if (mode==='delete') {
      if (present || !ownership.deleteComplete) throw Error('Package variable deletion was not verified');
      ownership.gridVerified = true;
      return desired;
    }
    if (!present) return null;
    const data = draft.data;
    const {DataType,DataValue,...metadata} = mode==='update' ? snapshot(draft) : {};
    const {DataType:oldType,DataValue:oldValue,...original} = ownership.original ?? {};
    if (data.Name!==desired.name || data.DataType!==types[type] || !exactValue(data.DataValue,data.DataType)
      || mode==='update' && JSON.stringify(metadata)!==JSON.stringify(original))
      throw Error('Package variable inventory differs');
    ownership.gridVerified = true;
    return desired;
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
  const adding = mode==='create';
  const draft = adding ? editor?.GetNewRecord?.() : editor?.GetEditedRecord?.();
  if (!(editor instanceof app.PackageVariableEditForm) || editor.FView!==view || editor.FOwner!==form
    || editor.AddMode!==adding || !draft || draft!==ownership?.draft || !records.includes(draft)
    || ownership.editor && ownership.editor!==editor)
    throw Error('Package variable editor owner unavailable');
  if ((!ownership.editor || stage==='apply') && !unchanged(adding ? full.filter(row=>row!==draft) : full))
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
  const original = ownership.original;
  if (stage!=='apply' || native(field('edtName'))?.getValue()!==desired.name
    || native(field('edtDisplayName'))?.getValue()!==(adding ? desired.name : original.DisplayName ?? '')
    || !adding && ((editor.Items?.edtDescription?.getValue() ?? '')!==(original.Description ?? '')
      || typeof original.Hidden==='boolean' && editor.FHiddenEditor?.getValue()!==original.Hidden
      || typeof original.Readonly==='boolean' && editor.FReadonlyEditor?.getValue()!==original.Readonly)
    || isNull!==(value===null)
    || (!isNull && (!exactValue(variant.Value,types[scalar.type]) || current.getActiveErrors().length)))
    throw Error('Package variable draft changed before confirmation');
  const button = field('btnApply');
  const applyControl = control(button);
  if (armApply && applyControl) armConfirmation(button);
  return applyControl;
}
