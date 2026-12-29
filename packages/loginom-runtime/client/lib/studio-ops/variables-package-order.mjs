import {
  STUDIO_ID_SCHEMA, STUDIO_NAME_SCHEMA, studioObjectSchema, prepareStudioScenario,
  studioBrowserRuntime, makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'package.variable.order';
const identity = {document_id:STUDIO_ID_SCHEMA,workflow_id:STUDIO_ID_SCHEMA};
const maxRows = 128;
const names = {type:'array',items:STUDIO_NAME_SCHEMA,maxItems:maxRows,uniqueItems:true};
const order = {type:'array',items:studioObjectSchema({name:STUDIO_NAME_SCHEMA,index:{type:'integer'}}),maxItems:maxRows};
const mode = {enum:['move','selection','sort']};

export const packageVariableOrderOp = {
  tool:{
    name:'dock_package_variable_order',
    description:'Organize the package Variables grid in a prepared Studio scenario. Move two or more exact names one native step up or down. Selection checks hidden selection under a label search. Sort checks the native Name view order. Returns to the prepared scenario.',
    inputSchema:studioObjectSchema({
      operation_id:STUDIO_ID_SCHEMA,...identity,mode,names:{...names,minItems:2},
      direction:{enum:['up','down']},restore:{type:'boolean'},filter:{type:'string',minLength:1,maxLength:128},
    },['operation_id',...Object.keys(identity),'mode']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:studioObjectSchema({
    ...identity,mode,before:order,after:order,selected:names,boundary:{type:'boolean'},
    restored:order,reopened:order,reopened_selection:names,filtered_selection:names,visible_selection:names,
    visible_names:names,sort_direction:{enum:['ASC','DESC']},sortable_columns:{type:'array',items:{type:'string'},maxItems:6},
    package_saved:{const:false},
  },[...Object.keys(identity),'mode','before','after','package_saved'])},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    const {mode,names,direction,restore,filter} = request;
    if (mode==='move' && (!names || !direction || filter!==undefined) ||
      mode==='selection' && (!names || !filter?.trim() || direction!==undefined || restore!==undefined) ||
      mode==='sort' && [names,direction,restore,filter].some(value=>value!==undefined))
      throw Error('Move requires names and direction. Selection requires names and filter. Sort takes no additional fields.');
    return prepareStudioScenario(request,context);
  },
  browserCode(task) {
    const script = `(${organize})(${JSON.stringify(task)},${studioBrowserRuntime},${makeStudioReceipt},${JSON.stringify(actionKey)},${maxRows})`;
    return `page.evaluate(${JSON.stringify(script)})`;
  },
  verifyCode(task) {
    return `async page=>${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},{status,output}) {
    if (status==='SUCCEEDED' && ['document_id','workflow_id','mode'].some(key=>output[key]!==parameters[key]))
      throw Error('Verified variable order belongs to a different request');
  },
  redactForLog(record) {
    const {parameters,output} = record;
    const safe = ({document_id,workflow_id,mode}) => ({document_id,workflow_id,mode});
    return {...record,...(parameters && {parameters:safe(parameters)}),
      ...(output?.before && {output:{...safe(output),row_count:output.before.length,package_saved:false}})};
  },
  uncertainCode:'PACKAGE_VARIABLE_ORDER_UNCONFIRMED',
  inspectInstruction:'Inspect the same operation and observe the package variables before any further changes.',
};

async function organize(task,runtime,receipt,actionKey,maxRows) {
  const {document_id,workflow_id,mode,names,direction} = task.parameters;
  const ui = runtime(task);
  const output = {document_id,workflow_id,mode};
  const step = direction==='up' ? -1 : 1;
  let stage = 'session', session, variablesNode, navigated = false, effectPossible = false;
  let integrityLost = false, restoreView, inventory, originalIndexes;
  class Refusal extends Error {}
  const deadline = task.deadline-Math.min(2500,Math.floor((task.deadline-Date.now())/4));
  const require = (condition,message) => {
    if (!condition) throw new Refusal(message);
  };
  const same = (left,right) => JSON.stringify(left)===JSON.stringify(right);
  const wait = async (probe,until=deadline) => {
    while (Date.now()<until) {
      const result = probe();
      if (result) return result;
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    throw new Refusal('Verification did not settle');
  };

  const guard = () => {
    const {app,prep,prepare,main,conn,pkg,path,card,controller,tab} = session;
    const currentPath = pkg.PackageFileName ? '/'+pkg.PackageFileName.replaceAll('\\','/').replace(/^\/+/, '') : null;
    require(Date.now()<task.deadline && globalThis.__loginomDockPreparationV1===prep &&
      prep.receipts.get(task.sourceOperation)===prepare && !prep.stepActivation &&
      !prep.connectionGuard?.get(task.sessionId)?.pending &&
      ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced) &&
      app.Version===task.build && pkg.ReadOnly===false && currentPath===path &&
      main.Items.Workspace.getActiveTab()===card && card.Controller===controller && card.tab?.el?.dom===tab &&
      ui.visible(tab) && tab.classList.contains('x-tab-active') && main.FReconnecting!==true &&
      main.FMapTree.FServerConnection===conn && conn.Connected===true && conn.UserName===task.account &&
      conn.Session===session.owner.nativeSession && conn.FRemoteSession===session.owner.remote &&
      conn.FSession===session.owner.local, 'The prepared Studio context changed');
    const overlays = ui.classifyOverlays({prep});
    require(!overlays.dialogs.length && !overlays.menus.length, 'An unexpected Studio dialog or menu is open');
    return !overlays.hasBlockingOverlay;
  };
  const active = () => session.controller.Node?.data?.node;
  const form = () => session.controller.FController;
  const root = () => form()?.FView?.el?.dom;
  const byTid = (suffix,container) =>
    ui.one(ui.all('[data-tid]',container).filter(el=>el.getAttribute('data-tid').endsWith('PackageVariablesForm;'+suffix)),suffix);
  const showNode = async node => {
    const {controller,pkg,workflow} = session;
    require(guard() && active() && [pkg,workflow,variablesNode].includes(active()),'Package navigation changed');
    const record = controller.FMapStore?.GetNodeByRef?.(node);
    require(record?.data?.node===node,'Prepared node is unavailable in the map');
    navigated = true;
    await controller.DoShowNode(record);
  };
  const scenarioReady = () => guard() && active()===session.workflow && form() instanceof session.app.ModelForm
    && ui.visible(form().FDiagram?.FmxGraph?.container);
  const showScenario = async () => {
    if (active()!==session.workflow) await showNode(session.workflow);
    await wait(scenarioReady,task.deadline);
  };
  const view = () => {
    if (!guard() || !(form() instanceof session.app.PackageVariablesForm) || !ui.visible(root())) return null;
    require(active()?.ParentNode===session.pkg && (!variablesNode || variablesNode===active()) &&
      form().FRestricted===false,'The variables page owner changed');
    variablesNode = active();
    const gridElement = byTid('grdPackageVariables',root());
    const grid = ui.native(gridElement);
    const store = grid?.getStore?.();
    if (!store || store.isLoading() || !store.isLoaded()) return null;
    require(store===form().FVariablesStore && typeof grid.getSelectionModel==='function',
      'The variables store owner changed');
    const proxy = store.getProxy();
    require(proxy instanceof globalThis.bg.ext.CollectionProxy && proxy.enablePaging===false &&
      store.getRemoteFilter()===false && store.getRemoteSort()===false && !store.isBufferedStore,
      'The variables store is not a complete local collection');
    const gridView = ui.native(byTid('grdPackageVariables;tbl',gridElement));
    require(gridView===grid.getView() && gridView?.getStore()===store,'The rendered variables table owner changed');
    return {grid,store};
  };
  const showVariables = async () => {
    await showNode(session.pkg);
    const tile = await wait(() => guard() && active()===session.pkg && ui.visible(root()) &&
      ui.one(ui.exact(session.prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные',root()),'Variables tile'));
    require(guard() && active()===session.pkg && root()?.contains(tile) && ui.visible(tile) &&
      ui.text(tile)==='Переменные','The Variables tile is unavailable');
    tile.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true,detail:2}));
    return wait(view);
  };
  const entries = records => records.map(({data})=>({name:data.Name,index:data.Index}));
  const indexOrder = rows => rows.every((row,i)=>Number.isSafeInteger(row.index) && (!i || row.index>rows[i-1].index));
  const exactNames = rows => rows.every(row=>typeof row.name==='string' && /^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(row.name)) &&
    new Set(rows.map(row=>row.name.toUpperCase())).size===rows.length;
  const filters = store => store.getFilters().items.filter(filter=>filter.getDisabled()!==true);
  const search = () => ui.native(byTid('edtFilter',root()));
  const inIndexView = store => {
    const sorters = store.getSorters().items;
    return sorters.length===0 || sorters.length===1 && sorters[0].getProperty()==='Index'
      && sorters[0].getDirection()==='ASC';
  };
  const completeRows = store => {
    // The local CollectionProxy's last-load count is not the live inventory after edits.
    const complete = ui.readCompleteStoreRows({
      isLoaded:()=>store.isLoaded() && !store.isLoading(),
      getData:()=>store.getData(),
      getCount:()=>store.getCount(),
      isFiltered:()=>filters(store).length>0,
    },{maxItems:maxRows});
    if (!complete.complete) return null;
    const rows = store.getRange();
    return rows.length===complete.items.length && rows.every((row,i)=>row===complete.items[i]) ? rows : null;
  };
  const readComplete = store => {
    const rows = completeRows(store);
    require(rows,'The full variable inventory is unavailable');
    return rows;
  };
  const value = raw => {
    if (raw===null || raw===undefined || ['boolean','string'].includes(typeof raw)) return [typeof raw,raw];
    if (typeof raw==='number' || typeof raw==='bigint') return [typeof raw,Object.is(raw,-0)?'-0':String(raw)];
    if (raw instanceof Date) return ['Date',String(raw.getTime())];
    if (raw?.constructor?.name==='Int64' && [raw.hi,raw.lo].every(n=>Number.isInteger(n) && n>=0 && n<=0xFFFFFFFF))
      return ['bigint',String(BigInt.asIntN(64,(BigInt(raw.hi)<<32n)|BigInt(raw.lo)))];
    throw new Refusal('A variable value cannot be verified');
  };
  const fingerprint = ({data}) =>
    JSON.stringify([data.DisplayName,data.Description,data.DataType,data.DataValue,data.Hidden,data.Readonly].map(value));
  const checkInventory = (rows,checkIndexes = false) => {
    integrityLost = true;
    integrityLost = rows.length!==inventory.size || !exactNames(entries(rows)) ||
      rows.some(row=>inventory.get(row.data.Name)!==fingerprint(row) ||
        checkIndexes && originalIndexes.get(row.data.Name)!==row.data.Index);
    require(!integrityLost,'Variable data, definitions or indexes changed or could not be verified. Stop and inspect the package.');
  };
  const readExpectedOrder = (store,result) => {
    const rows = readComplete(store);
    checkInventory(rows,mode!=='move');
    const actual = entries(rows);
    require(same(actual,mode==='sort'?result.before:result.restored??result.after) &&
      inIndexView(store) && search()?.getValue()==='' && !filters(store).length,
      'The expected variable order could not be verified');
    return actual;
  };
  const readReopened = async result => {
    const {grid,store} = await showVariables();
    const reopened = readExpectedOrder(store,result);
    const reopened_selection = grid.getSelectionModel().getSelection().map(row=>row.data.Name);
    require(!reopened_selection.length,'The selection did not clear after scenario navigation');
    return {reopened,reopened_selection};
  };
  const owners = () => ({
    prep:session.prep,pkg:session.pkg,workflow:session.workflow,card:session.card,controller:session.controller,
    connection:session.conn,nativeSession:session.conn.Session,remote:session.conn.FRemoteSession,local:session.conn.FSession,
  });
  const retainProof = result => {
    // Keep value fingerprints in the original browser document, outside the receipt and journal.
    session.prepare.packageVariableOrderProof = {
      id:task.operationId,request:JSON.stringify(task.parameters),owners:owners(),
      session,variablesNode,inventory,originalIndexes,result:{...result},effectPossible,
    };
  };

  try {
    const proof = task.verifyOnly &&
      globalThis.__loginomDockPreparationV1?.receipts?.get(task.sourceOperation)?.packageVariableOrderProof;
    const fromVariables = proof?.variablesNode &&
      proof.session?.controller.Node?.data?.node===proof.variablesNode;
    session = fromVariables ? proof.session : ui.requireSession();
    require(session.pkg instanceof session.app.PackageTreeNode && (fromVariables || scenarioReady()),
      'A prepared package scenario is required');
    let ancestor = session.workflow;
    for (let i=0; ancestor && ancestor!==session.pkg && i<32; i++) ancestor = ancestor.ParentNode;
    require(ancestor===session.pkg,'The scenario belongs to a different package');

    if (task.verifyOnly) {
      stage = 'recovery';
      require(proof?.id===task.operationId && proof.request===JSON.stringify(task.parameters) &&
        Object.entries(owners()).every(([key,owner])=>proof.owners[key]===owner) &&
        !(task.verifyNoOp && proof.effectPossible),'The original variable order evidence is unavailable');
      ({variablesNode,inventory,originalIndexes,effectPossible} = proof);
      if (fromVariables) {
        const {prep,app,prepare,owner,pkg,path,workflow,main,conn,tab} = session;
        // Recovery has a fresh deadline, but must keep the original browser and preparation.
        require(location.origin===task.origin && location.pathname===task.pathname &&
          prep.document===document && prep.id===task.documentId && app===globalThis.bg?.app &&
          main===app.Application?.FInstance?.FMainForm && prepare.phase==='verified' &&
          prepare.workflowId===task.workflowRef?.workflow_id && JSON.parse(prepare.request).session===task.sessionId &&
          prepare.packageNode===pkg && (prepare.nodeTargetWorkflowNode??prepare.stepWorkflowNode)===workflow &&
          prepare.stepSession===owner && owner.account===task.account && owner.connection===conn && Boolean(conn.Session) &&
          path===task.packagePath && (prepare.boundPackagePath===undefined || prepare.boundPackagePath===path) &&
          prepare.tab===tab && ui.one(ui.exact(task.workflowRef.tab_tid),'active workflow tab')===tab,
          'The original Studio session is unavailable');
        await wait(view);
        const current = view();
        require(current,'The original variables page is unavailable');
        readExpectedOrder(current.store,proof.result);
        await showScenario();
      }
      const reopened = await readReopened(proof.result);
      await showScenario();
      return receipt(task,{actionKey,status:'SUCCEEDED',output:{...proof.result,...reopened},effectPossible});
    }

    delete session.prepare.packageVariableOrderProof;
    stage = 'preflight';
    const {grid,store} = await showVariables();
    require(search()?.getValue()==='' && filters(store).length===0 && inIndexView(store),
      'A complete Index-ordered variable list without search or view sort is required');
    const records = readComplete(store);
    const before = entries(records);
    require(indexOrder(before) && exactNames(before),'The native names or indexes are ambiguous');
    const orderBytes = JSON.stringify(before).length;
    const nameBytes = JSON.stringify(before.map(row=>row.name)).length;
    const estimate = 3*orderBytes + (mode==='selection'?4*nameBytes:mode==='move'?nameBytes:0)
      + (task.parameters.restore?orderBytes:0);
    require(estimate<=18_000,'The full variable evidence exceeds the receipt budget');
    inventory = new Map(records.map(row=>[row.data.Name,fingerprint(row)]));
    originalIndexes = new Map(before.map(row=>[row.name,row.index]));
    output.before = before;

    if (mode==='sort') {
      stage = 'sort';
      const columns = ['DisplayName','Name','Value','Description','Hidden','Readonly'];
      const column = name => ui.native(byTid('col'+name,root()));
      require(columns.every(name=>column(name)?.isSortable()===true) && column('Delete')?.isSortable()===false,
        'Package variable column sorting differs from the Studio passport');
      const property = column('Name').getSortParam();
      require(records.length && property==='Name','Local Name sorting is unavailable');
      const originalSorters = store.getSorters().items.slice();
      restoreView = async () => {
        require(view()?.store===store && !filters(store).length && search()?.getValue()==='',
          'The sorting context changed');
        const sorters = store.getSorters().items;
        if (sorters.length===1 && sorters[0].getProperty()==='Name') {
          if (!originalSorters.length) store.sort('Index','ASC','replace');
          store.setSorters(originalSorters);
        }
        await wait(() => {
          if (view()?.store!==store) return null;
          const live = readComplete(store);
          checkInventory(live,true);
          return inIndexView(store) && store.getSorters().items.length===originalSorters.length
            && same(entries(live),before);
        },task.deadline);
      };
      const sorted = async direction => {
        require(view()?.store===store && !filters(store).length && search()?.getValue()==='',
          'The sorting context changed');
        store.sort(property,direction,'replace');
        return wait(() => {
          if (view()?.store!==store) return null;
          const sorters = store.getSorters().items;
          const [sorter] = sorters;
          if (sorters.length!==1 || sorter.getProperty()!==property || sorter.getDirection()!==direction) return null;
          const live = readComplete(store);
          checkInventory(live,true);
          const compare = globalThis.Ext.util.Sorter.createComparator(sorters);
          return live.every((row,i)=>!i || compare(live[i-1],row)<=0) ? entries(live) : null;
        });
      };
      const ascending = await sorted('ASC');
      output.sort_direction = records.length>1 && same(ascending,before) ? 'DESC' : 'ASC';
      output.after = output.sort_direction==='DESC' ? await sorted('DESC') : ascending;
      require(records.length===1 || !same(output.after,before),'The displayed sequence did not change');
      output.sortable_columns = columns;
      await restoreView();
      restoreView = null;
    } else {
      stage = 'selection';
      const selection = grid.getSelectionModel();
      const group = records.filter(row=>names.includes(row.data.Name));
      require(group.length===names.length && selection.getSelection().length===0,'The exact group cannot be selected');
      const query = task.parameters.filter;
      if (mode==='selection') {
        const positions = group.map(row=>records.indexOf(row));
        require(positions.every((position,i)=>!i || position>positions[i-1]+1),
          'Choose non-adjacent rows for the selection check');
      }
      selection.select(group,false);
      const groupSelected = () => {
        const selected = selection.getSelection();
        return selected.length===group.length && group.every(row=>selected.includes(row));
      };
      require(groupSelected(),
        'The selected group differs from the request');
      output.selected = group.map(row=>row.data.Name);

      if (mode==='selection') {
        stage = 'filter';
        const field = search();
        const matches = records.filter(row=>row.data.DisplayName?.toLowerCase().includes(query.toLowerCase()));
        const visibleGroup = group.filter(row=>matches.includes(row));
        require(visibleGroup.length===group.length-1,'The label search must hide exactly one selected row');
        restoreView = async () => {
          require(view()?.store===store && search()===field,'The filter owner changed');
          if (field.getValue()===query) {
            const clear = byTid('edtFilter;trg_ClearFilterTrigger',field.el.dom);
            require(clear,'The native clear-search trigger is unavailable');
            clear.click();
          } else require(field.getValue()==='', 'The label search changed');
          await wait(()=>view()?.store===store && field.getValue()==='' && !filters(store).length,task.deadline);
          const live = readComplete(store);
          checkInventory(live,true);
          require(same(entries(live),before),'Index order changed during label search');
        };
        field.setValue(query);
        await wait(() => {
          if (view()?.store!==store || field.getValue()!==query || filters(store).length!==1) return null;
          const live = store.getRange();
          if (live.length!==matches.length || !live.every((row,i)=>row===matches[i])) return null;
          const original = store.getData().getSource()?.items;
          require(Array.isArray(original),'The unfiltered variable inventory is unavailable');
          checkInventory(original,true);
          require(groupSelected(),
            'Studio did not retain the hidden selection');
          output.filtered_selection = group.map(row=>row.data.Name);
          output.visible_selection = visibleGroup.map(row=>row.data.Name);
          output.visible_names = live.map(row=>row.data.Name);
          return true;
        });
        await restoreView();
        restoreView = null;
        output.after = before;
      } else {
        const move = async (delta,current,expected) => {
          const button = byTid(delta<0?'btnMoveUp':'btnMoveDown',root());
          const command = ui.native(button);
          require(typeof command?.isDisabled==='function','The native move command is unavailable');
          const edge = current.at(delta<0?0:-1).name;
          const boundary = names.includes(edge);
          require(command.isDisabled()===boundary,'The native move availability differs from the Index boundary');
          if (boundary) return {boundary,rows:current};
          require(guard() && view()?.store===store && filters(store).length===0 &&
            search()?.getValue()==='' && inIndexView(store),'The variable grid changed before dispatch');
          const live = readComplete(store);
          checkInventory(live);
          require(same(entries(live),current) && groupSelected(),'The variable grid changed before dispatch');
          effectPossible = true;
          // A restored order also matches the starting state, so it needs a verified reverse.
          if (!task.parameters.restore) retainProof({...output,boundary:false,after:expected});
          button.click();
          const rows = await wait(() => {
            if (view()?.store!==store) return null;
            const live = completeRows(store);
            if (!live) return null;
            checkInventory(live);
            const actual = entries(live);
            return inIndexView(store) && !filters(store).length && same(actual,expected) ? actual : null;
          });
          return {boundary,rows};
        };
        stage = 'move';
        const target = records.slice();
        for (const row of step<0?group:[...group].reverse()) {
          const i = target.indexOf(row);
          if (i+step<0 || i+step>=target.length) break;
          [target[i],target[i+step]] = [target[i+step],target[i]];
        }
        const expected = target.map((row,i)=>({name:row.data.Name,index:before[i].index}));
        const moved = await move(step,before,expected);
        Object.assign(output,{boundary:moved.boundary,after:moved.rows});
        if (task.parameters.restore && !moved.boundary) {
          stage = 'reverse';
          const reversed = await move(-step,moved.rows,before);
          require(!reversed.boundary,'The reverse move reached an unexpected boundary');
          output.restored = reversed.rows;
        }
      }
      require(groupSelected(),'The group selection is unavailable before leaving Variables');
    }
    stage = 'reopen';
    retainProof(output);
    await showScenario();
    Object.assign(output,await readReopened(output));
    stage = 'return';
    await showScenario();
    return receipt(task,{actionKey,status:'SUCCEEDED',output,effectPossible});
  } catch (error) {
    let cleanupComplete = !navigated;
    if (integrityLost) delete session.prepare.packageVariableOrderProof;
    if (navigated && (task.verifyOnly || !effectPossible) && !integrityLost) {
      try {
        if (restoreView) await restoreView();
        await showScenario();
        cleanupComplete = true;
      } catch {
        cleanupComplete = false;
      }
    }
    const status = effectPossible || !cleanupComplete || integrityLost ? 'AMBIGUOUS' : 'NOT_APPLIED';
    return receipt(task,{actionKey,status,effectPossible,cleanupComplete,
      code:integrityLost?'PACKAGE_VARIABLE_INTEGRITY_LOST':'PACKAGE_VARIABLE_ORDER_UNCONFIRMED',
      message:integrityLost ? 'Variable data or definitions changed or could not be verified. Stop and inspect the package.'
        : (error instanceof Refusal?error.message:'Could not verify the package variables')+' ('+stage+').'});
  }
}
