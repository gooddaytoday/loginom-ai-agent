const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const name = {type:'string', minLength:1, maxLength:128};
const value = {type:'string', maxLength:4096};
const shape = (properties, required = Object.keys(properties)) => ({
  type:'object', additionalProperties:false, properties, required,
});

export const packageStringVariableOp = {
  tool: {
    name:'dock_package_string_variable_create',
    description:'Create one string variable on the prepared new draft’s Package → Variables page. Use document_id from preparation. Omit value if the user did not specify one. The tool rereads the package grid to verify the new row. It does not save the package. Inspect the original operation_id if the outcome is uncertain.',
    inputSchema:shape({operation_id:id, document_id:id, name, value},['operation_id','document_id','name']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action: {
    action_key:'package.variable.create_string', revision:'1', capability:'package.variable.create_string', timeout_ms:30_000,
    output_schema:shape({document_id:id,name,type:{const:'string'},value:{oneOf:[value,{const:null}]}}),
  },
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const source = metadata.workspacePreparation;
    const state = source?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || !state.created_draft || state.package_ref?.persisted!==false || state.package_ref.read_only!==false
      || !state.loginom_account || !state.workflow_ref || metadata.workflowRef?.workflow_id!==state.workflow_ref.workflow_id)
      throw Error('A prepared writable new draft is required');
    if (!/^[\p{L}_][\p{L}\p{N}_]{0,127}$/u.test(request.name)) throw Error('Invalid variable name');
    const url = new URL(loginomUrl);
    const parameters = {document_id:request.document_id, name:request.name, value:request.value??null};
    const checkpoint = {source:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin:url.origin, pathname:url.pathname, build:state.target.loginom_build, workflow:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`(${createVariable.toString()})(page,${JSON.stringify(task)},${inspectDraft.toString()})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED' && Object.entries(parameters).some(([key,value])=>outcome.output[key]!==value))
      throw Error('The confirmed package variable differs from the request');
  },
  uncertainCode:'PACKAGE_VARIABLE_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation. Do not retry creating the variable while its outcome is uncertain.',
};

async function createVariable(page,task,inspect) {
  let editorDispatched = false;
  const {name,value} = task.parameters;
  const result = (status,code,message) => ({
    action_key:'package.variable.create_string', action_revision:'1', operation_id:task.operationId,
    status, phase:status==='SUCCEEDED'?'verified':editorDispatched?'verification':'preconditions',
    effect_possible:editorDispatched, cleanup_complete:status!=='AMBIGUOUS', trace:[],
    output:status==='SUCCEEDED'?{...task.parameters,type:'string'}:{},
    error:code?{code,message}:null,
  });
  const remaining = () => {
    const ms = task.deadline-Date.now();
    if (ms<=0) throw Error('Package variables deadline elapsed');
    return ms;
  };
  const observe = (stage,extra={}) => page.evaluate(inspect,{task,stage,...extra});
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
    const control = await page.evaluateHandle(inspect,{task,stage,...extra,handle:true});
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
        if (!await observe(stage,{...extra,expected:element})) throw Error('Package variable control changed');
        const timeout = remaining();
        // After Add, the owned editor or its write can be left unresolved.
        if (stage==='add') editorDispatched = true;
        await element[action]({timeout});
      }
    } finally { await control.dispose(); }
  };
  try {
    const start = await wait('start');
    if (start==='scenario') {
      await gesture('package');
      await gesture('variables','dblclick');
    }
    const before = start==='scenario' ? await wait('rows') : start;
    const key = name.toLowerCase();
    if (before.some(row=>row.key===key)) {
      return result('NOT_APPLIED','PACKAGE_VARIABLE_EXISTS','A variable with this name already exists on the package page.');
    }
    await gesture('add','click',{before});
    await gesture('typePicker');
    await gesture('string');
    await gesture('name','fill',{text:name});
    await gesture('label','fill',{text:name});
    if (await wait('nullValue')!==(value===null)) await gesture('toggleNull');
    if (value!==null) await gesture('value','fill',{text:value});
    await gesture('apply','click',{before});
    await wait('verify',{before});
    return result('SUCCEEDED');
  } catch {
    return editorDispatched
      ? result('AMBIGUOUS','PACKAGE_VARIABLE_UNCONFIRMED','The package page did not confirm the requested addition. Inspect this operation before making another change.')
      : result('NOT_APPLIED','PACKAGE_VARIABLE_UNAVAILABLE','The prepared package variables controls could not be verified.');
  }
}

function inspectDraft({task,stage,expected,handle,before}) {
  const {workflow,parameters} = task;
  const prep = globalThis.__loginomDockPreparationV1;
  const app = globalThis.bg?.app;
  const main = app?.Application?.FInstance?.FMainForm;
  const conn = main?.FMapTree?.FServerConnection;
  const source = prep?.receipts?.get(task.source);
  const pkg = source?.packageNode;
  const owner = source?.stepSession;
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==parameters.document_id
    || source?.phase!=='verified' || source.workflowId!==workflow.workflow_id || JSON.parse(source.request).session!==task.sessionId
    || !owner || !conn?.Session || conn.Connected!==true || conn.UserName!==task.account || main.FReconnecting===true
    || owner.account!==task.account || owner.connection!==conn || owner.nativeSession!==conn.Session
    || owner.remote!==conn.FRemoteSession || owner.local!==conn.FSession
    || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
    || [...prep.receipts.values()].some(receipt=>receipt.restore?.pending || receipt.restore?.replaced)
    || !(pkg instanceof app.PackageTreeNode) || pkg.ReadOnly!==false || pkg.PackageFileName)
    throw Error('Prepared draft changed');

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
  if (tab!==source.tab || !tab.classList.contains('x-tab-active')) throw Error('Prepared tab changed');
  const controller = main.Items.Workspace.getActiveTab()?.Controller;
  const active = controller?.Node?.data?.node;
  const root = controller?.FController?.FView?.el?.dom;
  const {prefix,navigation_path:path} = workflow;
  const pkgCrumb = unique(exact(path.at(-3).tid));
  if (native(pkgCrumb)?._node?.data?.node!==pkg) throw Error('Prepared package breadcrumb changed');

  const dialog = unique(exact('PackageVariableEditForm'));
  if (all('[role="dialog"],.x-window,.bg-dialog,.x-message-box').some(el=>el!==dialog && !dialog?.contains(el)))
    throw Error('Unexpected package dialog');
  if (all('.bg-mask-message,.x-mask-msg').length) return null;
  const scenario = source.nodeTargetWorkflowNode??source.stepWorkflowNode;
  if (stage==='start') {
    if (dialog || active===pkg) throw Error('Prepared scenario or variables page required');
    if (active===scenario) return 'scenario';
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
  const gridElement = unique(exact(prefix+';PackageVariablesForm;grdPackageVariables'));
  const grid = native(gridElement);
  if (!grid || !root.contains(gridElement)) return null;
  const store = grid.getStore();
  if (store.isLoading()) return null;
  const rows = store.getData().items.map(({data})=>{
    if (typeof data.Name!=='string') throw Error('Package variable name unavailable');
    return {key:data.Name.toLowerCase(), record:JSON.stringify(data), type:data.DataType, value:data.Value};
  });
  if (store.isFiltered?.() || rows.length!==store.getCount() || rows.length!==store.getTotalCount())
    throw Error('Incomplete package variable grid');
  const sameRows = (a,b) => JSON.stringify(a.map(row=>row.record).sort())===JSON.stringify(b.map(row=>row.record).sort());
  if (stage==='start' || stage==='rows') return dialog ? null : rows;
  if (stage==='verify') {
    if (dialog) return null;
    const matches = rows.filter(row=>row.key===parameters.name.toLowerCase());
    if (!matches.length && sameRows(rows,before)) return null;
    const exactName = matches.length===1 && JSON.parse(matches[0].record).Name===parameters.name;
    if (!exactName || matches[0].type!==5 || matches[0].value!==parameters.value
      || !sameRows(rows.filter(row=>row!==matches[0]),before)) throw Error('Package variable inventory differs');
    return true;
  }
  if (stage==='add') {
    if (dialog || !sameRows(rows,before)) throw Error('Package variables changed before opening the editor');
    const button = unique(exact(prefix+';PackageVariablesForm;btnAdd'));
    const component = native(button);
    return control(component && root.contains(button) && !component.disabled ? button : null);
  }
  if (!dialog) return null;
  if (!native(dialog)) throw Error('Package variable editor owner unavailable');
  const field = suffix => {
    const el = unique(exact('PackageVariableEditForm;'+suffix));
    return el && dialog.contains(el) ? el : null;
  };
  const input = suffix => {
    const el = field(suffix);
    return el ? unique([...el.querySelectorAll('input')].filter(visible)) : null;
  };
  const combo = native(field('cbxDataType'));
  if (stage==='typePicker') return control(field('cbxDataType;trg_picker'));
  if (stage==='string') {
    const choices = combo?.getStore().getData().items ?? [];
    const choice = unique(choices.filter(item=>item.data.Value===5 && item.data.DisplayText==='Строковый'));
    const picker = combo?.picker;
    const item = choice && picker?.getNode(choice);
    return control(item && visible(item) && picker.el.dom.contains(item) && picker.getRecord(item)===choice ? item : null);
  }
  if (combo?.getValue()!==5) throw Error('String type not confirmed');
  const isNull = native(field('cbxNullValue'))?.getValue();
  if (stage==='name') return control(input('edtName'));
  if (stage==='label') return control(input('edtDisplayName'));
  if (typeof isNull!=='boolean') throw Error('Package variable NULL state unavailable');
  if (stage==='nullValue') return isNull;
  if (stage==='toggleNull') return control(field('cbxNullValue'));
  if (stage==='value') return control(input('pgcValue;txt'));
  if (!sameRows(rows,before) || native(field('edtName'))?.getValue()!==parameters.name
    || native(field('edtDisplayName'))?.getValue()!==parameters.name || isNull!==(parameters.value===null)
    || (!isNull && native(field('pgcValue;txt'))?.getValue()!==parameters.value))
    throw Error('Package variable draft changed before confirmation');
  return control(field('btnApply'));
}
