import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';

const origin = 'https://studio.example';
const prefix = 'MF;TF-1';
const packagePath = 'Сервер>Пакеты>Черновик';
const workflowRef = {
  workflow_id: 'workflow', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix,
  navigation_path: [
    ['Сервер', ''], ['Сервер>Пакеты', 'Пакеты'], [packagePath, 'Черновик'],
    [packagePath+'>Модуль1', 'Модуль1'], [packagePath+'>Модуль1>Сценарий', 'Сценарий'],
  ].map(([path,label]) => ({tid:prefix+';cnrNaviMode;b.s_'+path, label})),
};
const nestedWorkflowRef = {
  ...workflowRef, workflow_id:'nested-workflow',
  navigation_path:[...workflowRef.navigation_path,...['Подмодель','Модуль','Сценарий'].map((label,index,labels)=>({
    tid:workflowRef.navigation_path.at(-1).tid+'>'+labels.slice(0,index+1).join('>'),label,
  }))],
};

function loadDraft({workflowRef, path, readOnly, delayGridAfterApply}) {
  const {prefix,tab_tid,navigation_path} = workflowRef;
  document.body.innerHTML = `
    <span data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">worker</span>
    <button id="tab" class="x-tab-active" data-tid="${tab_tid}">Черновик</button>
    <button id="other-tab" data-tid="MF;cntMain;cntWorkspace;Workspace;t.br;tb-2">Другая вкладка</button>
    <div id="crumbs">${navigation_path.map(({tid,label},index) =>
      `<button id="crumb${index}" data-tid="${tid}">${label}</button>`).join('')}</div>
    <div id="surface"></div>
    <div id="dialogs"></div>`;
  const surface = document.querySelector('#surface');
  const dialogs = document.querySelector('#dialogs');
  const tab = document.querySelector('#tab');
  const otherTab = document.querySelector('#other-tab');
  tab.onclick = () => { otherTab.classList.remove('x-tab-active'); tab.classList.add('x-tab-active'); };
  otherTab.onclick = () => { tab.classList.remove('x-tab-active'); otherTab.classList.add('x-tab-active'); };
  const components = new Map();
  const bind = (id, fields = {}) => {
    const element = document.getElementById(id);
    components.set(id,{el:{dom:element},...fields});
    return element;
  };
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  class PackageListForm {}
  class PackageVariablesForm {}
  class PackageVariableEditForm {}
  class CollectionProxy { enablePaging = false; }
  const getValueType = value => value instanceof Date ? 2 : ({
    boolean:1, number:Number.isInteger(value) ? 4 : 3, bigint:4, string:5,
  })[typeof value];
  const pkg = Object.assign(new PackageTreeNode(),{ReadOnly:readOnly,PackageFileName:path});
  const module = {ParentNode:pkg};
  const outerWorkflow = Object.assign(new WorkFlowTreeNode(),{ParentNode:module});
  const scenarioNodes = [module,outerWorkflow];
  if (navigation_path.length>5) {
    const submodel = {ParentNode:outerWorkflow};
    const submodelModule = {ParentNode:submodel};
    scenarioNodes.push(submodel,submodelModule,Object.assign(new WorkFlowTreeNode(),{ParentNode:submodelModule}));
  }
  const workflow = scenarioNodes.at(-1);
  const variables = {ParentNode:pkg};
  const connection = {Connected:true, Session:{}, UserName:'worker'};
  const treeRecords = new Map([pkg,...scenarioNodes,variables].map(node=>[node,{data:{node}}]));
  const controller = {Node:treeRecords.get(workflow), FMapStore:{GetNodeByRef:node=>treeRecords.get(node)}, async DoShowNode(record) {
    // Studio resolves the Ext tree record before changing the view.
    if (!record?.data) {
      dialogs.innerHTML = `<div role="dialog" class="x-message-box">Cannot read properties of undefined (reading 'node')</div>`;
      return;
    }
    const node = record.data.node;
    if (node===pkg) return showPackage();
    if (node!==workflow) throw Error('Wrong workflow');
    showScenario();
  }};
  window.Ext = {getCmp:id=>components.get(id)};
  window.bg = {GetValueType:getValueType,BooleanToString:String,ext:{CollectionProxy},
    app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,PackageListForm,PackageVariablesForm,PackageVariableEditForm,Application:{FInstance:{FMainForm:{
    FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}},
  }}}}};
  window.__loginomDockPreparationV1 = {id:'doc', document, receipts:new Map([['prepare',{
    phase:'verified', workflowId:workflowRef.workflow_id, tab:document.querySelector('#tab'), packageNode:pkg,
    ...(scenarioNodes.length>2 ? {nodeTargetWorkflowNode:workflow} : {stepWorkflowNode:workflow}),
    stepSession:{account:'worker',connection,nativeSession:connection.Session},
    request:JSON.stringify({session:'session',intent:path?'open_package':'new_draft',packagePath:path}),
  }]])};
  if (path) {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="package-picker" role="dialog" data-tid="OpenDialogForm">
        <div class="x-message-box" data-tid="OpenDialogForm;error">Open package</div>
      </div>`);
    const picker = bind('package-picker',{$className:'bg.filedialog.view.OpenDialogForm',hidden:true});
    Object.assign(window.__loginomDockPreparationV1.receipts.get('prepare'),{
      openDialogElement:picker,openDialog:components.get(picker.id),
    });
  }
  const actions = window.packageVariableActions = {add:0,apply:0,save:0,filteredReads:0};
  window.packageVariableTableReads = 0;
  window.packageVariableLoadChecks = 0;
  window.packageVariableSaveAs = 0;
  window.packageVariableFilters = [];
  window.packageVariableFilterUnknown = false;
  window.packageVariableVisibleCount = undefined;
  window.packageVariableSourceUnavailable = false;
  window.packageVariableReverseGrid = false;
  window.packageVariableReplacement = undefined;
  const rows = window.packageRows = [
    {Index:0,Name:'Keep',DisplayName:'Existing',Description:'First',DataType:4,DataValue:7,Hidden:false,Readonly:true},
    {Index:1,Name:'Another',DisplayName:'Another',Description:'Second',DataType:5,DataValue:'unchanged',Hidden:false,Readonly:false},
  ];
  const records = new Map(rows.map(data=>[data,{data}]));
  const collectionListeners = new Set();
  let gridLoading = false;
  window.completePackageVariableGridRefresh = () => { gridLoading = false; };
  window.replacePackageVariableRecord = () => {
    const data = rows.at(-1);
    records.set(data,{data});
  };
  const allRecords = () => rows.map(data=>{
    if (!records.has(data)) records.set(data,{data});
    return records.get(data);
  });
  const render = (orderedRows=rows) => document.querySelector('#grid').replaceChildren(...orderedRows.map(row=>{
    const item = document.createElement('div');
    item.textContent = row.Name;
    return item;
  }));
  function openEditor(form, manual = false, existing, group, clone) {
    if (!existing) actions.add++;
    else window.packageVariableEdits = (window.packageVariableEdits ?? 0)+1;
    dialogs.innerHTML = `<div id="editor" role="dialog" data-tid="PackageVariableEditForm">
      <label id="name" data-tid="PackageVariableEditForm;edtName">Имя<input></label>
      <label id="label" data-tid="PackageVariableEditForm;edtDisplayName">Метка<input></label>
      <label id="description" data-tid="PackageVariableEditForm;edtDescription">Описание<textarea></textarea></label>
      <label id="hidden" data-tid="PackageVariableEditForm;cnt;chb">Скрытая<input type="checkbox"></label>
      <label id="readonly" data-tid="PackageVariableEditForm;cnt;chb-1">Только чтение<input type="checkbox"></label>
      <div id="kind" data-tid="PackageVariableEditForm;cbxDataType">
        <button id="choose" data-tid="${prefix};PackageVariableEditForm;cbxDataType;trg_picker">Тип</button>
      </div>
      <label id="null" data-tid="PackageVariableEditForm;cbxNullValue">
        NULL<input type="checkbox" checked>
      </label>
      <label id="value" data-tid="PackageVariableEditForm;pgcValue;txt">Значение<input></label>
      <button id="apply" data-tid="PackageVariableEditForm;btnApply">OK</button>
      <button id="cancel" data-tid="PackageVariableEditForm;btnCancel">Отмена</button>
    </div>`;
    const pending = clone ?? existing?.data ?? {Name:'Variable1',DisplayName:'Variable1',DataType:4,DataValue:null,Hidden:false};
    if (!existing) {
      rows.push(pending);
      records.set(pending,{data:pending});
      for (const listener of collectionListeners) {
        collectionListeners.delete(listener);
        listener(null,{items:[records.get(pending)]});
      }
    }
    let kind = pending.DataType, subtype = getValueType(pending.DataValue) ?? 5, current;
    const multiline = typeof pending.DataValue==='string' && /[\r\n]/.test(pending.DataValue);
    let valueEdited = false;
    let pendingEditor = false;
    const transition = phase => { pendingEditor = window.packageVariableEditorTransition===phase; };
    const field = id => document.querySelector('#'+id+' input');
    const labels = ['Логический','Дата/Время','Вещественный','Целый','Строковый','Переменный'];
    const choiceList = (choices,select) => {
      const picker = document.createElement('div');
      picker.hidden = true;
      const store = {getData:()=>({items:choices})};
      dialogs.append(picker);
      const nodes = choices.map(item=>{
        const choice = document.createElement('button');
        choice.textContent = item.data.DisplayText;
        choice.onclick = () => { picker.hidden = true; select(item.data.Value); };
        picker.append(choice);
        return choice;
      });
      return {el:{dom:picker},getStore:()=>store,getNode:item=>nodes[choices.indexOf(item)],
        getRecord:node=>choices[nodes.indexOf(node)]};
    };
    const types = labels.map((DisplayText,i)=>({data:{Value:i+1,DisplayText}}));
    const picker = choiceList(types,type=>{kind=type; renderValue(); transition('type');});
    window.packageVariablePicker = picker;
    const scalar = () => kind===6 ? subtype : kind;
    const raw = () => {
      if (multiline && window.preserveMultilineDraft && !valueEdited) return pending.DataValue;
      const text = field('value').value;
      if (scalar()===2 && window.nativeRussianDate) {
        const parts = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}:\d{2}:\d{2})$/.exec(text);
        return new Date(parts ? parts[3]+'-'+parts[2]+'-'+parts[1]+'T'+parts[4] : NaN);
      }
      return [null,()=>text==='true',()=>new Date(text),()=>Number(text),()=>BigInt(text),()=>text][scalar()]();
    };
    const variant = {
      get CurrentEditor() {
        if (!pendingEditor) return current;
        pendingEditor = false;
        return undefined;
      },
      get Value(){return raw();},
    };
    const container = bind('value');
    function renderValue() {
      const type = scalar();
      container.innerHTML = '<div id="scalar"><input><button id="value-pick">▼</button></div>';
      field('value').value = ({1:'false',2:'2000-01-01T00:00:00',3:'0',4:'0',5:''})[type];
      if (multiline) field('value').oninput = () => {
        valueEdited = true;
        window.multilineValueEdits = (window.multilineValueEdits ?? 0)+1;
      };
      bind('scalar',{inputEl:{dom:field('value')},getActiveErrors:()=>[],getTrigger:()=>({el:{dom:document.querySelector('#value-pick')}})});
      current = components.get('scalar');
      if (type===2 && window.nativeRussianDate) {
        current.format = 'd.m.Y H:i';
        current.altFormats = 'd.m.Y H:i:s';
      }
      if (kind===6 && type===1) {
        current.isXType = xtype=>xtype==='combobox';
        current.picker = choiceList([false,true].map(Value=>({data:{Value,DisplayText:String(Value)}})),value=>{
          field('value').value=String(value);
        });
        document.querySelector('#value-pick').onclick = () => { current.picker.el.dom.hidden = false; };
      } else if (type===1) {
        current.items = {items:[false,true].map(value=>{
          const radio = document.createElement('button');
          radio.textContent = String(value);
          radio.onclick = () => { field('value').value=String(value); };
          current.el.dom.append(radio);
          return {inputValue:String(value),displayEl:{dom:radio}};
        })};
      }
      if(kind===6) {
        const inner = variant.FVariantEditor = {GetDataType:()=>subtype};
        const trigger = document.createElement('button');
        trigger.textContent = 'Подтип';
        current.el.dom.append(trigger);
        inner.GetDataTypeTrigger = () => ({el:{dom:trigger}});
        inner.FDataTypeList = choiceList(types.slice(0,5),value=>{subtype=value; renderValue(); transition('subtype');});
        inner.FDataTypeList.pickerField = current;
        trigger.onclick = () => { inner.FDataTypeList.el.dom.hidden = false; };
      }
    }
    const editorElement = bind('editor',{getTitle:()=>group?'Групповое редактирование':''});
    const description = document.querySelector('#description textarea');
    description.value = pending.Description ?? '';
    const flag = id => {
      const key = id==='hidden'?'Hidden':'Readonly';
      const flags = new Set(group?.map(row=>row.data[key] ?? false));
      let mixed = flags.size>1;
      field(id).onchange = () => { mixed = false; };
      bind(id,{getValue:()=>mixed?null:field(id).checked,displayEl:{dom:field(id)}});

      return components.get(id);
    };
    field('hidden').checked = pending.Hidden ?? false;
    field('readonly').checked = pending.Readonly ?? false;
    const editor = Object.assign(new PackageVariableEditForm(),{
      FView:components.get('editor'),FOwner:form,AddMode:!existing,
      GetNewRecord:()=>existing ? null : records.get(pending),GetEditedRecord:()=>existing,
      FVariantEditor:variant,Items:{edtDescription:{getValue:()=>description.value}},
      FHiddenEditor:flag('hidden'),FReadonlyEditor:flag('readonly'),
    });
    components.get('editor').Controller = editor;
    for (const id of ['name','label']) bind(id,{getValue:()=>field(id).value,isDisabled:()=>Boolean(group)});
    bind('description',{isDisabled:()=>Boolean(group)});
    field('null').onchange = () => transition('null');
    bind('null',{getValue:()=>field('null').checked,displayEl:{dom:field('null')}});
    bind('kind',{getValue:()=>kind,getStore:picker.getStore,picker});
    bind('choose').onclick = () => {
      window.packageTypePickerClicks = (window.packageTypePickerClicks ?? 0)+1;
      if (!manual && window.packageVariableReplacement==='editor') {
        replaceEditor(form,pending);
        return;
      }
      if (!manual && window.packageVariableReplacement==='record') {
        const data = {...pending};
        const replacement = {data};
        rows.splice(rows.indexOf(pending),1,data);
        records.set(data,replacement);
        editor.GetNewRecord = () => replacement;
        field('name').value = 'ManualDraft';
      }
      picker.el.dom.hidden = false;
    };
    if (window.duplicateTypePicker) {
      const duplicate = document.querySelector('#choose').cloneNode();
      duplicate.removeAttribute('id');
      duplicate.textContent = 'Второй тип';
      editorElement.append(duplicate);
    }
    if (window.mismatchTypePicker) picker.getNode(types[4]).textContent = 'Другой тип';
    renderValue();
    field('name').value = pending.Name;
    field('label').value = pending.DisplayName;
    if (existing || clone) {
      let linked = pending.DisplayName===pending.Name;
      field('label').onchange = () => { linked = field('label').value===field('name').value; };
      field('name').onchange = () => { if (linked) field('label').value = field('name').value; };
      field('null').checked = pending.DataValue===null;
      if (pending.DataValue!==null) field('value').value = String(pending.DataValue);
    }
    if (manual) {
      field('name').value = 'ManualDraft';
      picker.el.dom.hidden = false;
    }
    bind('apply').onclick = () => {
      actions.apply++;
      gridLoading = delayGridAfterApply;
      delayGridAfterApply = false;
      if (group) {
        for (const row of group) {
          Object.assign(row.data,{DataType:kind,DataValue:field('null').checked ? null : raw()});
          for (const [component,key] of [[editor.FHiddenEditor,'Hidden'],[editor.FReadonlyEditor,'Readonly']])
            if (component.getValue()!==null) row.data[key] = component.getValue();
        }
        dialogs.replaceChildren();
        render();
        return;
      }
      const record = editor.GetEditedRecord() ?? editor.GetNewRecord();
      Object.assign(record.data,{Name:field('name').value,DisplayName:field('label').value,DataType:kind,
        DataValue:field('null').checked ? null : raw()});
      if (description.value || Object.hasOwn(record.data,'Description')) record.data.Description = description.value;
      if (field('hidden').checked || Object.hasOwn(record.data,'Hidden')) record.data.Hidden = field('hidden').checked;
      if (field('readonly').checked || Object.hasOwn(record.data,'Readonly')) record.data.Readonly = field('readonly').checked;
      if (kind===6 && typeof record.data.DataValue==='bigint' && Number.isSafeInteger(Number(record.data.DataValue)))
        record.data.DataValue = Number(record.data.DataValue);
      if (Object.hasOwn(window,'packageVariableAppliedValue'))
        record.data.DataValue = window.packageVariableAppliedValue;
      if (window.changeOtherRow) rows[0].DataValue = 99;
      if (window.replaceKeepNegativeZero) rows[0].DataValue = 0;
      if (window.replaceKeepDateWithString) rows[0].DataValue = rows[0].DataValue.toISOString();
      dialogs.replaceChildren();
      render();
    };
    bind('cancel').onclick = () => {
      if (!existing) rows.splice(rows.indexOf(pending),1);
      dialogs.replaceChildren();
      render();
    };
    return pending;
  }
  function replaceEditor(form,pending) {
    rows.splice(rows.indexOf(pending),1);
    openEditor(form,true);
  }

  window.packageVariableOwner = pkg;
  function showScenario() {
    controller.Node = treeRecords.get(workflow);
    document.title = 'pkg.lgp — Loginom';
    for (const [offset,node] of scenarioNodes.entries()) {
      const index = offset+3;
      const {tid,label} = navigation_path[index];
      if (!document.getElementById('crumb'+index))
        document.querySelector('#crumbs').insertAdjacentHTML('beforeend',`<button id="crumb${index}" data-tid="${tid}">${label}</button>`);
      bind('crumb'+index,{_node:treeRecords.get(node)}).hidden = index>=6 && matchMedia('(max-width: 1280px)').matches;
    }
    surface.innerHTML = `<section id="scenario"><div id="graph" style="height:1px" data-tid="${prefix};ModelForm;cmpDiagram"></div></section>`;
    controller.FController = Object.assign(new ModelForm(),{
      FView:{el:{dom:document.querySelector('#scenario')}},FDiagram:{FmxGraph:{container:document.querySelector('#graph')}},
    });
  }
  showScenario();
  bind('crumb2',{_node:treeRecords.get(pkg)}).onclick = showPackage;
  function showPackage() {
    controller.Node = treeRecords.get(pkg);
    document.title = 'Черновик';
    for (const crumb of [...document.querySelector('#crumbs').children].slice(3)) crumb.remove();
    surface.innerHTML = `<section id="package">
      <button id="variables" data-tid="${prefix};PackageListForm;cntTile;ListView;headercontainer;title_Переменные">Переменные</button>
    </section>`;
    controller.FController = Object.assign(new PackageListForm(),{FView:{el:{dom:document.querySelector('#package')}}});
    document.querySelector('#variables').ondblclick = () => {
      if (window.packageVariableSeparateMoveOrder) rows.sort((a,b)=>a.Index-b.Index);
      controller.Node = treeRecords.get(variables);
      document.title = 'Черновик > Переменные';
      surface.innerHTML = `<section id="vars">
        <button id="add" data-tid="${prefix};PackageVariablesForm;btnAdd">Добавить</button>
        <button id="clone" data-tid="${prefix};PackageVariablesForm;btnClone">Клонировать</button>
        <button id="up" data-tid="${prefix};PackageVariablesForm;btnMoveUp">Вверх</button>
        <button id="down" data-tid="${prefix};PackageVariablesForm;btnMoveDown">Вниз</button>
        <button id="save">Сохранить</button>
        <button id="save-as">Сохранить как</button>
        <label id="package-search" data-tid="PackageVariablesForm;edtFilter">
          Поиск<input><button id="clear-package-search" data-tid="PackageVariablesForm;edtFilter;trg_ClearFilterTrigger">×</button>
        </label>
        <div id="grid" data-tid="${prefix};PackageVariablesForm;grdPackageVariables"></div>
      </section>`;
      const form = controller.FController = Object.assign(new PackageVariablesForm(),{
        FView:{el:{dom:document.querySelector('#vars')}},FRestricted:false,Items:{},
        StartVariableEdit(records,addMode) {
          if (addMode) throw Error('Expected to edit an existing record');
          openEditor(this,false,records[0],records.length>1 ? records : undefined);
        },
        async DoDeleteVariables(targets) {
          if (!targets.length) throw Error('Expected a package variable selection');
          window.packageVariableDeletePrompts = (window.packageVariableDeletePrompts ?? 0)+1;
          const scope = window.packageVariableFilters.length ? ' все' : '';
          const label = scope ? 'Да' : 'Удалить';
          dialogs.innerHTML = `<div id="delete-dialog" class="x-message-box" role="dialog">
            <p id="delete-message">Вы действительно хотите удалить${scope} переменные?</p>
            <button id="delete-yes">${label}</button><button id="delete-no">Нет</button>
          </div>`;
          const confirm = bind('delete-yes',{getText:()=>label});
          const decline = bind('delete-no',{getText:()=> 'Нет'});
          const choice = new Promise(resolve=>{
            window.Ext.Msg = {el:{dom:document.querySelector('#delete-dialog')},msg:{el:{dom:document.querySelector('#delete-message')}},
              cfg:{title:'Удаление переменных',fn:resolve},msgButtons:{yes:components.get('delete-yes'),no:components.get('delete-no')}};
            confirm.onclick = () => resolve('yes');
            decline.onclick = () => resolve('no');
          });
          if (await choice==='yes') {
            window.packageVariableDeletes = (window.packageVariableDeletes ?? 0)+1;
            for (const target of targets) rows.splice(rows.indexOf(target.data),1);
            if (window.changeOtherRow) rows[0].DataValue = 99;
          }
          dialogs.replaceChildren();
          render();
        },
      });
      const proxy = new CollectionProxy();
      const search = document.querySelector('#package-search input');
      bind('package-search',{getValue:()=>search.value});
      search.oninput = () => {
        setTimeout(() => {
          window.packageVariableFilters = search.value ? [{getDisabled:()=>false}] : [];
        },120);
      };
      document.querySelector('#clear-package-search').onclick = () => {
        search.value = '';
        window.packageVariableFilters = [];
      };
      let advanceMove;
      let temporarilyRemoved;
      const visibleRecords = () => {
        const visible = allRecords()
          .filter(row=>row.data!==temporarilyRemoved)
          .filter(row=>!window.packageVariableFilters.length || row.data.DisplayName.toLowerCase().includes(search.value.toLowerCase()))
          .slice(0,window.packageVariableVisibleCount);
        if (window.packageVariableSeparateMoveOrder && !advanceMove) visible.sort((a,b)=>a.data.Index-b.data.Index);
        return window.packageVariableReverseGrid ? visible.reverse() : visible;
      };
      const full = {
        get items(){return allRecords();},
        on:(event,listener)=>collectionListeners.add(listener),
        un:(event,listener)=>collectionListeners.delete(listener),
      };
      const store = form.FVariablesStore = {
        getProxy:()=>proxy,
        isLoading:()=>gridLoading,
        isLoaded:()=>++window.packageVariableLoadChecks>(window.packageVariableInitialLoadChecks??0),
        getRemoteFilter:()=>false,
        isFiltered:()=>{
          if (window.packageVariableFilters.length) actions.filteredReads++;
          if (window.packageVariableFilterUnknown) return undefined;
          return window.packageVariableFilters.length>0;
        },
        getFilters:()=>({items:window.packageVariableFilters}),
        getData:()=>{
          window.packageVariableTableReads++;
          advanceMove?.();
          return {
            ...full,
            items:visibleRecords(),
            getSource:()=>{
              if (window.packageVariableSourceUnavailable) return undefined;
              return window.packageVariableFilters.length ? full : null;
            },
          };
        },
        getCount:()=>visibleRecords().length,getTotalCount:()=>2,
      };
      let selected=window.packageVariableStaleSelection ? allRecords().slice(0,3) : [];
      const selection={select:record=>{selected=[record];},getSelection:()=>selected};
      bind('grid',{getStore:()=>store,getSelectionModel:()=>selection});
      form.Items.grdPackageVariables = components.get('grid');
      bind('add',{isDisabled:()=>window.disableAdd===true}).onclick = () => {
        const pending = openEditor(form);
        if (window.packageVariableReplacement==='early-editor') queueMicrotask(()=>replaceEditor(form,pending));
      };
      form.Items.btnAdd = components.get('add');
      bind('clone',{isDisabled:()=>selected.length!==1}).onclick = () => {
        const original=selected[0].data;
        const proposed = window.packageVariableCloneProposal ?? {Name:original.Name+'2',DisplayName:original.DisplayName+'2'};
        openEditor(form,false,null,null,{...original,...proposed,Index:rows.length});
      };
      form.Items.btnClone=components.get('clone');
      for (const [direction,command,delta] of [['up','btnMoveUp',-1],['down','btnMoveDown',1]]) {
        const adjacent=()=>{
          const visible = visibleRecords();
          return visible[visible.indexOf(selected[0])+delta]?.data;
        };
        bind(direction,{isDisabled:()=>selected.length!==1 || !adjacent()}).onclick = () => {
          const row=selected[0].data, other=adjacent();
          if (window.packageVariableMoveTransitions) {
            const index = other.Index;
            other.Index = row.Index;
            // Expose one observed ExtJS phase per store read.
            const phases = [
              () => {},
              () => { row.Index = index; },
              () => { temporarilyRemoved = row; },
              () => { temporarilyRemoved = undefined; advanceMove = undefined; },
            ];
            advanceMove = () => {
              phases.shift()();
              render(visibleRecords().map(record=>record.data));
            };
            return;
          }
          [row.Index,other.Index]=[other.Index,row.Index];
          if (!window.packageVariableSeparateMoveOrder) rows.sort((a,b)=>a.Index-b.Index);
          render(visibleRecords().map(record=>record.data));
        };
        form.Items[command]=components.get(direction);
      }
      document.querySelector('#save').onclick = () => { actions.save++; };
      document.querySelector('#save-as').onclick = () => { window.packageVariableSaveAs++; };
      render();
    };
  }
}

const browserTest = {
  timeout: 40_000, skip:!process.env.LOGINOM_DOCK_TEST_BROWSER && 'Pinned Chromium is required',
};

async function openDraft(t,{path=null,readOnly=false,delayGridAfterApply=false,nested=false,closeOnShutdown=false}={}) {
  const ref = nested ? nestedWorkflowRef : workflowRef;
  const directory = await mkdtemp(join(tmpdir(),'studio-package-variable-'));
  t.after(() => rm(directory,{recursive:true,force:true}));
  const chromiumProcess = await chromium.launch({
    executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox:true,headless:true,
  });
  t.after(() => chromiumProcess.close());
  const page = await chromiumProcess.newPage();
  await page.route(origin+'/app/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto(origin+'/app/');
  const reset = () => page.evaluate(loadDraft,{workflowRef:ref,path,readOnly,delayGridAfterApply});
  await reset();
  const browser = new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  t.after(() => browser.close());
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let droppedApplyReply = false;
  let browserCalls = 0;
  browser.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    browserCalls++;
    const value = await Function('return ('+params.arguments.code+')')()(page);
    if (!droppedApplyReply && value?.action_key==='package.variable.create'
      && value.operation_id==='lost-after-apply' && value.status==='SUCCEEDED') {
      droppedApplyReply = true;
      throw Error('Fixture dropped the browser reply after Apply');
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const metadata = {sessionId:'session',workspaceReady:true,workflowRef:ref,client:'test',
    clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),targetIdentity:{loginom_build:'7.4.2'},
    workspacePreparation:{operation_id:'prepare',state:{status:'READY',created_draft:path===null,
      document_id:'doc',loginom_account:'worker',workflow_ref:ref,target:{loginom_build:'7.4.2'},
      package_ref:{path,persisted:path!==null,read_only:readOnly}}},
    storageBinding:{origin,session_id:'session',document_id:'doc',loginom_build:'7.4.2',loginom_account:'worker'},
  };
  if (closeOnShutdown) Object.assign(metadata.workspacePreparation,{
    attempted:true,identity:JSON.stringify({intent:'new_draft'}),
  });
  const bridge = await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    closeSavedPackageOnShutdown:closeOnShutdown,
    loginomUrl:origin+'/app/',stateDir:directory,storageDirectories:{inputs:'/user',packages:'/user',exports:'/user'},
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
  t.after(() => bridge.close());
  const client = new Client({name:'studio-agent',version:'1'});
  t.after(() => client.close());
  const [agentTransport,bridgeTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);

  return {page,client,bridge,reset,directory,browserCalls:()=>browserCalls,
    readRows:()=>page.evaluate(()=>window.packageRows.map(row=>({...row,DataValue:typeof row.DataValue==='bigint'
      ? Number.isSafeInteger(Number(row.DataValue)) ? Number(row.DataValue) : String(row.DataValue) : row.DataValue}))),
    readActions:()=>page.evaluate(()=>window.packageVariableActions)};
}

const tool = 'dock_package_variable_create';
const request = {name:tool,arguments:{operation_id:'create-area-tag',document_id:'doc',name:'AreaTag',type:'string'}};
const areaTag = {Name:'AreaTag',DisplayName:'AreaTag',DataType:5,DataValue:null,Hidden:false};

test('VAR-05/06/07 return to the prepared submodel when Studio hides its trailing breadcrumbs at 1280px', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t,{nested:true});
  assert.equal(page.viewportSize().width,1280);
  const title = await page.title();
  assert.equal(title,'pkg.lgp — Loginom');
  const before = await readRows();
  for (const [op,extra] of [['create',{type:'string'}],['update',{value:'new'}],['delete',{}]]) {
    assert.equal(await page.locator('#crumb7').isVisible(),false);
    const reply = (await client.callTool({name:'dock_package_variable_'+op,arguments:{
      operation_id:op+'-from-submodel',document_id:'doc',name:'AreaTag',...extra,
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.equal(await page.title(),title);
    assert.equal(await page.locator('#graph').count(),1);
  }
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:1,apply:2,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

test('VAR-06 recovers from a loading mask before editing and lets the CLI close the draft', {...browserTest,timeout:60_000}, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t,{closeOnShutdown:true});
  const before = await readRows();
  await page.locator('#crumb2').click();
  await page.locator('#variables').evaluate(tile=>tile.addEventListener('dblclick',()=>{
    document.body.insertAdjacentHTML('beforeend','<div class="x-mask-msg">Loading</div>');
  },{once:true}));
  const operation_id = 'update-with-loading-mask';
  const reply = (await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id,document_id:'doc',name:'Keep',value:8,
  }})).structuredContent;
  assert.equal(reply?.status,'NOT_APPLIED',JSON.stringify(reply));
  assert.equal(reply.effect_possible,false);
  assert.equal(reply.cleanup_complete,false);
  assert.equal(bridge.hasUnsettledWork(),true);
  assert.equal(await page.locator('#grid').count(),1);
  await page.locator('.x-mask-msg').evaluate(mask=>mask.remove());

  const read = async (name,args)=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
  assert.equal((await read('dock_operation_inspect',{operation_id})).output.state,'pending');
  const observation = await read('dock_workspace_observe',{});
  const recovered = await read('dock_operation_recover',{
    operation_id,recovery_operation_id:'return-after-mask',observation_id:observation.output.observation_id,
    strategy:'accept_observed_state',
  });
  assert.equal(recovered.status,'NOT_APPLIED',JSON.stringify(recovered));
  assert.equal(recovered.effect_possible,false);
  assert.equal(recovered.cleanup_complete,true);
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal((await read('dock_operation_inspect',{operation_id})).output.state,'resolved');
  assert.equal(await page.locator('#graph').count(),1);
  assert.deepEqual(await readRows(),before);
  assert.equal(await page.evaluate(()=>window.packageVariableEdits??0),0);

  const cleanup = await shutdownDraft(page,bridge);
  assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
  assert.equal(cleanup.package_closed,true);
  assert.equal(cleanup.logged_out,true);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

async function shutdownDraft(page,bridge) {
  await page.evaluate(()=>{
    const prepared = window.__loginomDockPreparationV1.receipts.get('prepare');
    prepared.packageInventoryBefore = 0;
    const pkg = prepared.packageNode;
    pkg.HasRunningNodes = ()=>false;
    const map = window.bg.app.Application.FInstance.FMainForm.FMapTree;
    map.HasRunningNodes = ()=>false;
    map.FServerConnection.Session.IsPackageModified = async ()=>false;
    map.PackageNodes = {Count:1,Items:()=>pkg};
    map.ClosePackage = async node=>{
      if (node!==pkg) throw Error('Wrong package');
      map.PackageNodes.Count = 0;
      prepared.tab.remove();
      return true;
    };
    const avatar = document.querySelector('[data-tid="MF;cntMain;tlbMainToolbar;btnAvatar"]');
    avatar.onclick = ()=>{
      document.body.insertAdjacentHTML('beforeend',`
        <div data-tid="MF;AppMenuForm">
          <div data-tid="MF;AppMenuForm;p.h;p.t">worker</div>
          <button data-tid="MF;AppMenuForm;btnLogOut">Log out</button>
        </div>`);
      document.querySelector('[data-tid="MF;AppMenuForm;btnLogOut"]').onclick = ()=>{
        avatar.remove();
        document.body.insertAdjacentHTML('beforeend','<div data-tid="LoginForm;Login;edtUsername"><input></div>');
      };
    };
  });
  return (await bridge.close()).package_cleanup;
}

test('VAR-05 returns to the prepared graph even when started on the Variables page', browserTest, async t => {
  const {page,client} = await openDraft(t);
  await page.locator('#crumb2').click();
  await page.locator('#variables').dblclick();
  assert.equal((await client.callTool(request)).structuredContent?.status,'SUCCEEDED');
  assert.equal(await page.locator('#graph').count(),1);
});

test('VAR-05 uses native package navigation when the package breadcrumb is hidden at 1280px', browserTest, async t => {
  const {page,client,readRows} = await openDraft(t,{nested:true});
  assert.equal(page.viewportSize().width,1280);
  const breadcrumb = page.locator('#crumb2');
  await breadcrumb.evaluate(element=>{ element.style.display = 'none'; });
  assert.equal(await breadcrumb.isVisible(),false);
  const reply = (await client.callTool(request)).structuredContent;
  assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
  assert.deepEqual((await readRows()).at(-1),areaTag);
  assert.equal(await page.locator('#graph').isVisible(),true);
});

test('VAR-05 waits for the package variable store before reading rows', browserTest, async t => {
  const {page,client,readRows} = await openDraft(t,{path:'/packages/pkg.lgp'});
  await page.evaluate(()=>{ window.packageVariableInitialLoadChecks = 2; });
  const reply = (await client.callTool(request)).structuredContent;
  assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
  assert.deepEqual((await readRows()).at(-1),areaTag);
  assert.equal(await page.locator('#graph').isVisible(),true);
});

test('VAR-05/06/07 preserve saved package rows with ExtJS IDs and an Integer Variant neighbour', browserTest, async t => {
  const {page,client,reset,readRows,readActions} = await openDraft(t,{path:'/packages/pkg.lgp'});
  for (const rawVariant of [1,1n]) {
    await reset();
    await page.evaluate(raw=>{
      window.packageRows.splice(0,window.packageRows.length,
        {id:'record-1',Index:0,Name:'AreaTag',DisplayName:'AreaTag',DataType:5,DataValue:'pkg_old'},
        {id:'record-2',Index:1,Name:'KeepNote',DisplayName:'KeepNote',DataType:5,DataValue:'keep'},
        {id:'record-3',Index:2,Name:'KeepVariant',DisplayName:'KeepVariant',DataType:6,DataValue:raw},
      );
      window.bg.GetValueType = typeof raw==='number' ? undefined : ()=>-1;
    },rawVariant);
    const [target,...neighbours] = await readRows();
    for (const [mode,name,args,expectedRows] of [
      ['update','AreaTag',{value:'pkg_new'},[{...target,DataValue:'pkg_new'},...neighbours]],
      ['delete','AreaTag',{},neighbours],
      ['create','SubCheck',{type:'string'},[...neighbours,{...areaTag,Name:'SubCheck',DisplayName:'SubCheck'}]],
    ]) {
      const reply = (await client.callTool({name:'dock_package_variable_'+mode,arguments:{
        operation_id:mode+'-saved-'+typeof rawVariant,document_id:'doc',name,...args,
      }})).structuredContent;
      assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
      assert.deepEqual(await readRows(),expectedRows);
      assert.equal(await page.locator('#graph').isVisible(),true);
    }
    assert.equal((await readActions()).save,0);
    assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
  }
});

test('VAR-05 requires the native subtype to confirm the changed Variant', browserTest, async t => {
  const {page,client,readActions} = await openDraft(t);
  await page.evaluate(()=>{ delete window.bg.GetValueType; });
  const reply = (await client.callTool({name:tool,arguments:{
    ...request.arguments,type:'variant',value:{type:'integer',value:1},
  }})).structuredContent;
  assert.equal(reply?.status,'AMBIGUOUS',JSON.stringify(reply));
  assert.match(reply.error.message,/stage=verify reason=inventory_changed/);
  assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
});

test('VAR-06 edits only the existing package row selected by case-insensitive Name', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t);
  await page.evaluate(row=>{
    Object.assign(window.packageRows[1],{DataType:6,DataValue:1});
    window.packageRows.push({...row,DisplayName:'User label',Description:'Keep me'});
  },areaTag);
  const before = await readRows();
  const reply = await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id:'update-area-tag',document_id:'doc',name:'areatag',type:'integer',value:7,
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',name:'AreaTag',type:'integer',value:7});
  assert.deepEqual(await readRows(),[...before.slice(0,-1),{...before.at(-1),DataType:4,DataValue:7}]);
  assert.equal(await page.locator('#graph').count(),1);
  assert.deepEqual(await readActions(),{add:0,apply:1,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

test('VAR-06 delivers the variable value through MCP and omits it from both journals', browserTest, async t => {
  const {page,client,directory,readActions} = await openDraft(t);
  await page.evaluate(row=>window.packageRows.push(row),areaTag);
  const operation_id = 'update-private-value';
  const scalar = 'secret-var-value-4893';
  const value = {type:'string',value:scalar};
  const updated = await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id,document_id:'doc',name:'AreaTag',type:'variant',value,
  }});
  assert.equal(updated.structuredContent?.status,'SUCCEEDED',JSON.stringify(updated.content));
  assert.deepEqual(updated.structuredContent.output.value,value);
  const inspected = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id}});
  const inspection = JSON.parse(inspected.content[0].text);
  assert.equal(inspection.output.state,'resolved');
  assert.deepEqual(inspection.output.outcome.output.value,value);
  assert.deepEqual(await readActions(),{add:0,apply:1,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);

  const diagnosticId = createHash('sha256').update('dock:session').digest('hex');
  const execution = await readFile(join(directory,'execution-events.jsonl'),'utf8');
  const diagnostics = await readFile(join(directory,'diagnostics',diagnosticId,'events.jsonl'),'utf8');
  const entries = source=>source.trim().split('\n').map(line=>JSON.parse(line));
  const journal = entries(execution).filter(entry=>entry.operation_id===operation_id);
  assert.ok(journal.some(entry=>entry.phase==='studio_op_admitted'));
  assert.ok(journal.some(entry=>entry.phase==='studio_op_completed'));
  const results = entries(diagnostics).filter(entry=>entry.result?.operation_id===operation_id);
  assert.ok(results.some(entry=>entry.tool_name==='dock_package_variable_update'));
  const inspectionLog = results.find(entry=>entry.tool_name==='dock_operation_inspect');
  assert.equal(inspectionLog?.result.output.outcome.status,'SUCCEEDED');
  assert.deepEqual({
    execution:execution.includes(scalar),diagnostics:diagnostics.includes(scalar),
    inspection:JSON.stringify(inspectionLog).includes(scalar),
  },{execution:false,diagnostics:false,inspection:false});
});

test('VAR-06 exposes optional type and value properties and refuses an update without either', browserTest, async t => {
  const {client,readActions} = await openDraft(t);
  const name = 'dock_package_variable_update';
  const reply = await client.callTool({name,arguments:{operation_id:'empty-update',document_id:'doc',name:'AreaTag'}});
  assert.equal(reply.isError,true);
  assert.match(reply.content[0].text,/Specify a package variable type and\/or value/);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});

  const {tools} = await client.listTools();
  const {inputSchema} = tools.find(tool=>tool.name===name);
  assert.ok(inputSchema.properties.type);
  assert.ok(inputSchema.properties.value);
  assert.ok(inputSchema.properties.name);
  assert.ok(inputSchema.properties.names);
  assert.deepEqual(inputSchema.required,['operation_id','document_id']);
  assert.equal(Object.hasOwn(inputSchema,'anyOf'),false);
});

test('VARS-37/38/57 rename a linked label and edit description and flags while preserving values', browserTest, async t => {
  const {client,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const reply = await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id:'edit-definition',document_id:'doc',name:'Another',new_name:'Renamed',
    description:'First line\nSecond line',hidden:true,readonly:true,
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(await readRows(),[before[0],{...before[1],Name:'Renamed',DisplayName:'Renamed',
    Description:'First line\nSecond line',Hidden:true,Readonly:true}]);
  assert.deepEqual(await readActions(),{add:0,apply:1,save:0,filteredReads:0});
});

test('VAR-07 confirms deletion of one case-insensitive package Name and returns from Variables to its graph', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>Object.assign(window.packageRows[1],{DataType:6,DataValue:1}));
  const neighbours = await readRows();
  await page.evaluate(row=>{
    window.packageRows.splice(1,0,row);
    window.moduleUserVariables = {AreaTag:'local'};
  },areaTag);
  await page.locator('#crumb2').click();
  await page.locator('#variables').dblclick();
  const reply = await client.callTool({name:'dock_package_variable_delete',arguments:{
    operation_id:'delete-area-tag',document_id:'doc',name:'AREATAG',
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',name:'AreaTag'});
  assert.deepEqual(await readRows(),neighbours);
  assert.deepEqual(await page.evaluate(()=>window.moduleUserVariables),{AreaTag:'local'});
  assert.equal(await page.locator('#graph').count(),1);
  assert.equal(await page.evaluate(()=>window.packageVariableDeletes),1);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

test('VARS-28/31 opens and cancels an owned Add, returning the proposed name without any provisional row', browserTest, async t => {
  const {client,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const reply = await client.callTool({name:tool,arguments:{...request.arguments,cancel:true}});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',cancelled:true,suggested_name:'Variable1',is_null:true});
  assert.equal(reply.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:1,apply:0,save:0,filteredReads:0});
});

test('VARS-31 cancels an owned edit after entering a new description', browserTest, async t => {
  const {client,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const reply = await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id:'decline-edit',document_id:'doc',name:'Another',description:'Unapplied description',cancel:true,
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',cancelled:true});
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
});

test('VARS-40 applies only the requested flag while preserving mixed values, NULL and Readonly', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    Object.assign(window.packageRows[0],{DataType:5,DataValue:'different'});
    window.packageRows.push({Index:2,Name:'Unset',DisplayName:'Unset',DataType:5,DataValue:null,Hidden:true,Readonly:false});
    window.packageRows.push({Index:3,Name:'Outside',DisplayName:'Outside',DataType:4,DataValue:99,Hidden:false,Readonly:true});
  });
  const before = await readRows();
  const names = ['Keep','Another','Unset'];
  const name = 'dock_package_variable_update';
  const grouped = await client.callTool({name,arguments:{
    operation_id:'flags-only-group',document_id:'doc',names,hidden:true,
  }});
  const refused = grouped.structuredContent ?? JSON.parse(grouped.content[0].text);
  assert.equal(refused.error?.code,'REQUEST_REJECTED');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(await readRows(),before);
  for (const target of names) {
    const reply = await client.callTool({name,arguments:{
      operation_id:'hide-'+target,document_id:'doc',name:target,hidden:true,
    }});
    assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  }
  assert.deepEqual(await readRows(),before.map(row=>names.includes(row.Name)?{...row,Hidden:true}:row));
  assert.deepEqual(await readActions(),{add:0,apply:3,save:0,filteredReads:0});
});

test('VARS-02/45 keeps a cancelled clone label in the receipt and omits it from diagnostics', browserTest, async t => {
  const {client,page,readRows,directory} = await openDraft(t);
  const label='Synthetic label for the cancelled clone';
  await page.evaluate(label=>{
    Object.assign(window.packageRows[0],{DataType:5,DataValue:'different'});
    window.packageRows.find(row=>row.Name==='Another').DisplayName=label;
  },label);
  const before = await readRows();
  const clone = (operation_id,clone_from,cancel) => client.callTool({
    name:tool,arguments:{operation_id,document_id:'doc',clone_from,cancel},
  });
  const cancelled=await clone('cancel-clone','Another',true);
  assert.equal(cancelled.structuredContent?.status,'SUCCEEDED',JSON.stringify(cancelled.content));
  assert.equal(cancelled.structuredContent.output.suggested_name,'Another2');
  assert.equal(cancelled.structuredContent.output.suggested_display_name,label+'2');
  assert.deepEqual(await readRows(),before);
  const diagnosticId=createHash('sha256').update('dock:session').digest('hex');
  const diagnostics=await readFile(join(directory,'diagnostics',diagnosticId,'events.jsonl'),'utf8');
  const entry=diagnostics.trimEnd().split('\n').map(line=>JSON.parse(line))
    .find(event=>event.tool_name===tool && event.result?.operation_id==='cancel-clone');
  assert.equal(entry?.result.output.suggested_name,'Another2');
  assert.equal(Object.hasOwn(entry.result.output,'suggested_display_name'),false);
  assert.equal(diagnostics.includes(label),false);
  const execution=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  assert.equal(execution.includes(label),false);
  const applied=await clone('apply-clone','Keep',false);
  assert.equal(applied.structuredContent?.status,'SUCCEEDED',JSON.stringify(applied.content));
  assert.deepEqual(applied.structuredContent.output,{document_id:'doc',name:'Keep2',display_name:'Existing2'});
  assert.deepEqual(await readRows(),[...before,{...before[0],Name:'Keep2',DisplayName:'Existing2',Index:2}]);
  assert.equal(await page.locator('#graph').count(),1);
});

for (const [source,label,expectedName,expectedLabel,occupied=[]] of [
  ['Rate1','Rate1','Rate2','Rate2'],
  ['Var_001','Var_001','Var_2','Var_2'],
  ['Var_001','Var_001','Var_3','Var_3',['vAR_2','Var_002','Var_003']],
  ['Rate','Ставка','Rate2','Ставка2'],
  ['Rate1','Ставка 01','Rate2','Ставка 2'],
  ['Rate1','Ставка','Rate2','Ставка'],
  ['Rate','Ставка 1','Rate2','Ставка 1'],
  ['Rate1','Ставка 5','Rate2','Ставка 5'],
]) {
  test(`VARS-02 clones ${source} / ${label} as ${expectedName} / ${expectedLabel}`, browserTest, async t => {
    const {client,page,readRows,readActions} = await openDraft(t);
    await page.evaluate(({source,label,expectedName,expectedLabel,occupied})=>{
      const rows = window.packageRows;
      Object.assign(rows[0],{Name:source,DisplayName:label,DataType:5,DataValue:'source value'});
      for (const Name of occupied) rows.push({...rows[1],Name,DisplayName:Name,Index:rows.length});
      window.packageVariableCloneProposal = {Name:expectedName,DisplayName:expectedLabel};
    },{source,label,expectedName,expectedLabel,occupied});
    const before = await readRows();
    const reply = (await client.callTool({name:tool,arguments:{
      operation_id:'clone-defaults',document_id:'doc',clone_from:source,
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.deepEqual(reply.output,{document_id:'doc',name:expectedName,display_name:expectedLabel});
    assert.deepEqual(await readRows(),[...before,{
      ...before[0],Name:expectedName,DisplayName:expectedLabel,Index:before.length,
    }]);
    assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
    assert.equal(await page.locator('#graph').isVisible(),true);
  });
}

for (const [condition,sourceLabel,proposal,failedCleanup] of [
  ['wrong name','Rate1',{Name:'Rate12',DisplayName:'Rate12'},false],
  ['wrong label','Ставка',{Name:'Rate2',DisplayName:'Ставка2'},false],
  ['unverified Cancel','Rate1',{Name:'Rate12',DisplayName:'Rate12'},true],
]) {
  test(`VARS-02 rejects a clone before Apply and verifies Cancel (${condition})`, browserTest, async t => {
    const {client,page,bridge,readRows,readActions} = await openDraft(t);
    await page.evaluate(({sourceLabel,proposal,failedCleanup})=>{
      Object.assign(window.packageRows[0],{Name:'Rate1',DisplayName:sourceLabel,DataType:5,DataValue:'source value'});
      window.packageVariableCloneProposal = proposal;
      window.cancelClicks = 0;
      document.querySelector('#dialogs').addEventListener('click',event=>{
        if (event.target.id!=='cancel') return;
        window.cancelClicks++;
        if (failedCleanup) window.packageRows[1].DataValue = 'changed during Cancel';
      });
    },{sourceLabel,proposal,failedCleanup});
    const before = await readRows();
    const reply = (await client.callTool({name:tool,arguments:{
      operation_id:'reject-clone-defaults',document_id:'doc',clone_from:'Rate1',
    }})).structuredContent;
    assert.equal(reply?.status,failedCleanup?'AMBIGUOUS':'NOT_APPLIED',JSON.stringify(reply));
    assert.equal(reply.effect_possible,failedCleanup);
    assert.equal(reply.cleanup_complete,!failedCleanup);
    assert.equal(bridge.hasUnsettledWork(),failedCleanup);
    assert.equal(await page.evaluate(()=>window.cancelClicks),1);
    assert.deepEqual(await readActions(),{add:1,apply:0,save:0,filteredReads:0});
    assert.deepEqual(await readRows(),failedCleanup
      ? [before[0],{...before[1],DataValue:'changed during Cancel'}] : before);
    assert.equal(await page.locator('#editor').count(),0);
    assert.equal(await page.locator('#graph').isVisible(),!failedCleanup);
  });
}

test('VARS-02 leaves an unverified clone pending after Apply without clicking Cancel', browserTest, async t => {
  const {client,page,bridge,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    Object.assign(window.packageRows[0],{DataType:5,DataValue:'source value'});
    window.changeOtherRow = true;
    window.cancelClicks = 0;
    document.addEventListener('click',event=>{
      if (event.target.id==='cancel') window.cancelClicks++;
    },true);
  });
  const reply = (await client.callTool({name:tool,arguments:{
    operation_id:'unverified-clone-apply',document_id:'doc',clone_from:'Keep',
  }})).structuredContent;
  assert.equal(reply?.status,'AMBIGUOUS',JSON.stringify(reply));
  assert.equal(reply.effect_possible,true);
  assert.equal(reply.cleanup_complete,false);
  assert.equal(bridge.hasUnsettledWork(),true);
  assert.equal(await page.evaluate(()=>window.cancelClicks),0);
  assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
  assert.equal((await readRows()).at(-1).Name,'Keep2');
});

async function openMoveDraft(t) {
  const {client,page,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    const rows = window.packageRows;
    rows.splice(0,rows.length,...['Anchor','Rate','Tax','Neighbor'].map((Name,Index)=>({
      Index,Name,DisplayName:Name+' label',Description:Name+' description',
      DataType:4,DataValue:Index*10,Hidden:Index===0,Readonly:Index===3,
    })));
    window.packageVariableSeparateMoveOrder = true;
    window.packageVariableFilters = [{getDisabled:()=>true}];
    window.packageVariableMoveClicks = 0;
    document.addEventListener('click',event=>{
      if (['up','down'].includes(event.target.id)) window.packageVariableMoveClicks++;
    });
  });
  const move = (operation_id,move,name='Tax') => client.callTool({
    name:'dock_package_variable_update',arguments:{operation_id,document_id:'doc',name,move},
  });
  const list = operation_id => client.callTool({
    name:'dock_package_variable_list',arguments:{operation_id,document_id:'doc'},
  });
  return {page,readRows,readActions,move,list};
}

test('VARS-43 exchanges adjacent indices, re-reads both orders and refuses invalid moves', browserTest, async t => {
  const {page,readRows,readActions,move,list} = await openMoveDraft(t);
  const before = await readRows();
  const first = await move('move-up','up');
  assert.equal(first.structuredContent?.status,'SUCCEEDED',JSON.stringify(first.content));
  assert.deepEqual(first.structuredContent.output,{document_id:'doc',name:'Tax',index:1});
  const shifted = [before[0],{...before[2],Index:1},{...before[1],Index:2},before[3]];
  assert.deepEqual(await readRows(),[shifted[0],shifted[2],shifted[1],shifted[3]]);
  const readShifted = await list('read-shifted');
  assert.equal(readShifted.structuredContent?.status,'SUCCEEDED',JSON.stringify(readShifted.content));
  assert.deepEqual(readShifted.structuredContent.output.rows.map(row=>[row.name,row.index]),
    shifted.map(row=>[row.Name,row.Index]));
  const boundary = await move('move-blocked','up','Anchor');
  assert.equal(boundary.structuredContent?.status,'NOT_APPLIED',JSON.stringify(boundary.content));
  assert.equal(boundary.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),shifted);
  const last = await move('move-back','down');
  assert.equal(last.structuredContent?.status,'SUCCEEDED',JSON.stringify(last.content));
  assert.deepEqual(last.structuredContent.output,{document_id:'doc',name:'Tax',index:2});
  assert.deepEqual(await readRows(),[before[0],before[2],before[1],before[3]]);
  const readRestored = await list('read-restored');
  assert.equal(readRestored.structuredContent?.status,'SUCCEEDED',JSON.stringify(readRestored.content));
  assert.deepEqual(readRestored.structuredContent.output.rows.map(row=>[row.name,row.index]),
    before.map(row=>[row.Name,row.Index]));
  await page.evaluate(()=>{
    window.packageVariableReverseGrid=true;
    window.packageVariableFilters=[];
  });
  const sorted = await list('read-sorted');
  assert.equal(sorted.structuredContent?.status,'SUCCEEDED',JSON.stringify(sorted.content));
  assert.deepEqual(sorted.structuredContent.output.rows.map(row=>[row.name,row.index]),
    before.toReversed().map(row=>[row.Name,row.Index]));
  await page.evaluate(()=>{window.packageVariableFilters=[{getDisabled:()=>true}];});
  const refused = await move('move-foreign-sort','up');
  assert.equal(refused.structuredContent?.status,'NOT_APPLIED',JSON.stringify(refused.content));
  assert.equal(refused.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),before);
  assert.equal(await page.locator('#graph').count(),1);
  const {add,apply,save} = await readActions();
  assert.deepEqual([add,apply,save],[0,0,0]);
  assert.deepEqual(await page.evaluate(()=>[window.packageVariableMoveClicks,window.packageVariableSaveAs]),[2,0]);
});

test('VARS-43 verifies the move after the current collection restores the target row', browserTest, async t => {
  const {page,readRows,move} = await openMoveDraft(t);
  const before = await readRows();
  await page.evaluate(()=>{window.packageVariableMoveTransitions=true;});
  const reply = (await move('move-during-grid-refresh','up')).structuredContent;
  assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
  assert.equal(reply.cleanup_complete,true);
  assert.deepEqual(reply.output,{document_id:'doc',name:'Tax',index:1});
  assert.deepEqual(await readRows(),[before[0],{...before[1],Index:2},{...before[2],Index:1},before[3]]);
  assert.equal(await page.locator('#graph').count(),1);
  assert.equal(await page.evaluate(()=>window.packageVariableMoveClicks),1);
});

test('VARS-43 leaves an adjacent exchange unconfirmed when an untouched neighbour changes', browserTest, async t => {
  const {page,readRows,move} = await openMoveDraft(t);
  const before = await readRows();
  await page.evaluate(()=>{
    document.addEventListener('click',event=>{
      if (event.target.id==='up') window.packageRows.find(row=>row.Name==='Neighbor').DataValue = 99;
    });
  });
  const reply = (await move('move-with-changed-neighbour','up')).structuredContent;
  assert.equal(reply?.status,'AMBIGUOUS',JSON.stringify(reply));
  assert.equal(reply.error.code,'PACKAGE_VARIABLE_UNCONFIRMED');
  assert.match(reply.error.message,/stage=verify reason=inventory_changed/);
  assert.equal(reply.effect_possible,true);
  assert.equal(reply.cleanup_complete,false);
  assert.deepEqual(await readRows(),[before[0],{...before[1],Index:2},{...before[2],Index:1},{...before[3],DataValue:99}]);
  assert.equal(await page.evaluate(()=>window.packageVariableMoveClicks),1);
});

test('VARS-39 applies and cancels edits for an exact group without changing the neighbour', browserTest, async t => {
  const {client,page,readRows} = await openDraft(t);
  await page.evaluate(()=>{
    Object.assign(window.packageRows[0],{DataType:5,DataValue:'alpha'});
    window.packageRows.push({Name:'Control',DisplayName:'Control',DataType:5,DataValue:'gamma'});
  });
  const before = await readRows();
  const update = (operation_id,value,cancel=false) => client.callTool({
    name:'dock_package_variable_update',arguments:{
      operation_id,document_id:'doc',names:['keep','Another'],type:'string',value,cancel,
    },
  });
  const cancelled = await update('group-cancel','cancelled',true);
  assert.equal(cancelled.structuredContent?.status,'SUCCEEDED',JSON.stringify(cancelled.content));
  assert.deepEqual(await readRows(),before);
  const applied = await update('group-apply','common');
  assert.equal(applied.structuredContent?.status,'SUCCEEDED',JSON.stringify(applied.content));
  assert.deepEqual(applied.structuredContent.output.updated_names,['Keep','Another']);
  assert.deepEqual(await readRows(),before.map((row,index)=>index<2?{...row,DataValue:'common'}:row));

  const cleared = await update('group-null',null);
  assert.equal(cleared.structuredContent?.status,'SUCCEEDED',JSON.stringify(cleared.content));
  assert.deepEqual((await readRows()).map(row=>row.DataValue),[null,null,'gamma']);
});

test('VARS-51 enters an exact local date through the Studio Russian seconds format', browserTest, async t => {
  const {client,page,readRows} = await openDraft(t);
  await page.evaluate(()=>{window.nativeRussianDate=true;});
  const value = '2026-03-04T05:06:07';
  const reply = await client.callTool({name:tool,arguments:{...request.arguments,type:'datetime',value}});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.equal(+((await readRows()).at(-1).DataValue),+new Date(value));
});

test('VARS-51 rejects an unrepresentable date and releases its editor before the next operation', browserTest, async t => {
  const {client,page,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    window.nativeRussianDate = true;
    Object.assign(window.packageRows[0],{DataType:2,DataValue:new Date(2026,1,1)});
    Object.assign(window.packageRows[1],{DataType:6,DataValue:new Date(2026,1,1)});
  });
  const before = await readRows();
  const date = '2026-03-04T05:06:07.123';
  const impossible = '2026-02-31T05:06:07';
  for (const [index,[name,value]] of [
    ['Keep',date],['Another',{type:'datetime',value:date}],
    ['Keep',impossible],['Another',{type:'datetime',value:impossible}],
  ].entries()) {
    const reply = await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'decline-date-'+index,document_id:'doc',name,value,
    }});
    assert.equal(reply.structuredContent?.status,'NOT_APPLIED',JSON.stringify(reply.content));
    assert.equal(reply.structuredContent.effect_possible,false);
    assert.equal(reply.structuredContent.cleanup_complete,true);
    assert.equal(await page.locator('#graph').count(),1);
    assert.deepEqual(await readRows(),before);
  }
  const created = await client.callTool({name:tool,arguments:{...request.arguments,type:'datetime',value:date}});
  assert.equal(created.structuredContent?.status,'NOT_APPLIED',JSON.stringify(created.content));
  assert.equal(created.structuredContent.cleanup_complete,true);
  assert.deepEqual(await readRows(),before);
  const next = await client.callTool({name:'dock_package_variable_update',arguments:{
    operation_id:'next-date',document_id:'doc',name:'Keep',value:'2026-03-04T05:06:07',
  }});
  assert.equal(next.structuredContent?.status,'SUCCEEDED',JSON.stringify(next.content));
  assert.equal((await readActions()).apply,1);
});

test('VARS-01/26/27 lists owned package definitions, order, and command availability without writing', browserTest, async t => {
  const {client,page,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const reply = await client.callTool({name:'dock_package_variable_list',arguments:{
    operation_id:'list-definitions',document_id:'doc',
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output.rows,[
    {index:0,name:'Keep',display_name:'Existing',description:'First',type:'integer',is_null:false,hidden:false,readonly:true},
    {index:1,name:'Another',display_name:'Another',description:'Second',type:'string',is_null:false,hidden:false,readonly:false},
  ]);
  assert.equal(reply.structuredContent.output.commands.add,true);
  assert.equal(await page.locator('#graph').count(),1);
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
});

test('VARS-47 preserves both Int64 boundaries across grid reloads and definition edits', browserTest, async t => {
  const {client,page,readRows,readActions} = await openDraft(t);
  const neighbours = await readRows();
  await page.evaluate(()=>{
    class Int64 {
      constructor(value) {
        const bits = BigInt.asUintN(64,value);
        this.hi = Number(bits>>32n);
        this.lo = Number(bits&0xFFFFFFFFn);
      }

      toString() {
        return String(BigInt.asIntN(64,(BigInt(this.hi)<<32n)|BigInt(this.lo)));
      }
    }

    const reloadIntegers = () => {
      for (const row of window.packageRows) {
        if (row.DataType===4 && typeof row.DataValue==='bigint') row.DataValue = new Int64(row.DataValue);
      }
    };
    document.getElementById('surface').addEventListener('dblclick',event=>{
      if (event.target.id==='variables') reloadIntegers();
    },true);
    document.getElementById('dialogs').addEventListener('click',event=>{
      if (event.target.id==='apply' && window.packageRows.some(row=>row.Description?.endsWith(' bound')))
        reloadIntegers();
    });
  });
  const bounds = [['IntMin','-9223372036854775808'],['IntMax','9223372036854775807']];
  const call = async (operation,operation_id,fields={}) => {
    const reply = (await client.callTool({name:'dock_package_variable_'+operation,arguments:{
      operation_id,document_id:'doc',...fields,
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.equal(await page.locator('#graph').count(),1);
    return reply.output;
  };
  for (const [name,value] of bounds) {
    const output = await call('create','create-'+name,{name,type:'integer',value});
    assert.equal(output.value,value);
    assert.equal(await page.evaluate(()=>typeof window.packageRows.at(-1).DataValue),'bigint');
    const list = await call('list','list-'+name);
    assert.ok(list.rows.some(row=>row.name===name && row.type==='integer' && !row.is_null));
  }
  const readBounds = () => page.evaluate(()=>window.packageRows.slice(-2).map(row=>[row.Name,String(row.DataValue)]));
  assert.deepEqual(await readBounds(),bounds);
  for (const [name,value] of bounds) {
    const output = await call('update','describe-'+name,{name,description:name+' bound'});
    assert.equal(output.value,value);
  }
  assert.deepEqual(await readBounds(),bounds);
  const list = await call('list','list-edited');
  for (const [name] of bounds)
    assert.equal(list.rows.find(row=>row.name===name).description,name+' bound');
  assert.deepEqual((await readRows()).slice(0,neighbours.length),neighbours);
  assert.deepEqual(await readActions(),{add:2,apply:4,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

test('VARS-47 lists a Variant containing the native Int64 object without losing either bound', browserTest, async t => {
  const {client,page,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    class Int64 {
      constructor(hi,lo) {
        this.hi = hi;
        this.lo = lo;
      }

      valueOf() { throw Error('Int64 must not be coerced to Number'); }
    }
    const rows = window.packageRows;
    Object.assign(rows[0],{DataType:6,DataValue:new Int64(0x80000000,0)});
    Object.assign(rows[1],{DataType:6,DataValue:new Int64(0x7FFFFFFF,0xFFFFFFFF)});
  });
  const reply = (await client.callTool({name:'dock_package_variable_list',arguments:{
    operation_id:'list-int64-variants',document_id:'doc',
  }})).structuredContent;
  assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
  assert.deepEqual(reply.output.rows.map(row=>[row.name,row.type,row.variant_type,row.is_null]),[
    ['Keep','variant','integer',false],['Another','variant','integer',false],
  ]);
  assert.deepEqual(await page.evaluate(()=>window.packageRows.map(row=>[row.DataValue.hi,row.DataValue.lo])),
    [[0x80000000,0],[0x7FFFFFFF,0xFFFFFFFF]]);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  assert.equal(await page.locator('#graph').count(),1);
});

test('VARS-49 reads definitions alongside both native float infinities', browserTest, async t => {
  const {client,page,readRows} = await openDraft(t);
  await page.evaluate(()=>{
    window.packageRows.push(
      {Name:'Positive',DisplayName:'Positive',DataType:3,DataValue:Infinity},
      {Name:'Negative',DisplayName:'Negative',DataType:3,DataValue:-Infinity},
    );
  });
  const result = await client.callTool({name:'dock_package_variable_list',arguments:{
    operation_id:'list-infinite',document_id:'doc',
  }});
  assert.equal(result.structuredContent?.status,'SUCCEEDED',JSON.stringify(result.content));
  assert.deepEqual(result.structuredContent.output.rows.slice(-2).map(({name,type,is_null})=>[name,type,is_null]),
    [['Positive','float',false],['Negative','float',false]]);
  assert.deepEqual((await readRows()).slice(-2).map(row=>row.DataValue),[Infinity,-Infinity]);
});

test('VARS-64/65 cancels the scoped deletion of two non-adjacent definitions', browserTest, async t => {
  const {client,page,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>window.packageRows.push({Name:'Hidden',DisplayName:'Hidden',Hidden:true,DataType:4,DataValue:1}));
  const before = await readRows();
  const reply = await client.callTool({name:'dock_package_variable_delete',arguments:{
    operation_id:'decline-deletion',document_id:'doc',names:['keep','hidden'],cancel:true,
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',cancelled:true});
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await page.evaluate(()=>[window.packageVariableDeletePrompts,window.packageVariableDeletes??0]),[1,0]);
  assert.equal((await readActions()).save,0);
});

test('VARS-66 filtered delete clears the search and retains all four out-of-scope rows', browserTest, async t => {
  const {client,page,readRows,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    window.packageVariableStaleSelection = true;
    window.packageRows.push(
      {Name:'Beta',DisplayName:'Beta',DataType:4,DataValue:1},
      {Name:'GammaHidden',DisplayName:'Gamma',Hidden:true,DataType:4,DataValue:2},
      {Name:'OnlyMatch',DisplayName:'Alpha',DataType:4,DataValue:3},
    );
  });
  const before = await readRows();
  const declined = await client.callTool({name:'dock_package_variable_delete',arguments:{
    operation_id:'decline-filtered',document_id:'doc',scope:'filtered',filter:'Alpha',cancel:true,
  }});
  assert.equal(declined.structuredContent?.status,'SUCCEEDED',JSON.stringify(declined.content));
  assert.deepEqual(await readRows(),before);
  assert.equal(await page.locator('#graph').count(),1);
  const reply = await client.callTool({name:'dock_package_variable_delete',arguments:{
    operation_id:'delete-filtered',document_id:'doc',scope:'filtered',filter:'Alpha',
  }});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify(reply.content));
  assert.deepEqual(reply.structuredContent.output,{document_id:'doc',deleted_names:['OnlyMatch']});
  assert.deepEqual(await readRows(),before.slice(0,4));
  assert.equal(await page.evaluate(()=>window.packageVariableFilters.length),0);
  assert.equal((await readActions()).save,0);
});

test('VARS-66 refuses empty matches and a conflicting user search before confirmation', browserTest, async t => {
  const {client,page,readRows} = await openDraft(t);
  const before = await readRows();
  const remove = (operation_id,filter) => client.callTool({name:'dock_package_variable_delete',arguments:{
    operation_id,document_id:'doc',scope:'filtered',filter,
  }});
  const empty = await remove('empty-filter','Missing');
  assert.equal(empty.structuredContent?.status,'NOT_APPLIED',JSON.stringify(empty.content));
  assert.equal(await page.locator('#graph').count(),1);
  await page.locator('#crumb2').click();
  await page.locator('#variables').dblclick();
  await page.locator('#package-search input').fill('Existing');
  await page.waitForFunction(()=>window.packageVariableFilters.length===1);
  const mismatch = await remove('foreign-filter','Another');
  assert.equal(mismatch.structuredContent?.status,'NOT_APPLIED',JSON.stringify(mismatch.content));
  assert.equal(await page.evaluate(()=>window.packageVariableDeletePrompts??0),0);
  assert.deepEqual(await readRows(),before);
});

test('VARS-53 waits for the current field after type, subtype and NULL changes', browserTest, async t => {
  const {client,page,reset,readRows,readActions} = await openDraft(t);
  for (const [phase,fields,expected] of [
    ['type',{type:'integer',value:42},42],
    ['null',{value:'after NULL'},'after NULL'],
    ['subtype',{type:'variant',value:{type:'string',value:'after subtype'}},'after subtype'],
  ]) {
    await reset();
    await page.evaluate(phase=>{
      window.packageVariableEditorTransition = phase;
      if (phase==='null') window.packageRows[1].DataValue = null;
    },phase);
    const before = await readRows();
    const reply = (await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'editor-transition-'+phase,document_id:'doc',name:'Another',...fields,
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.deepEqual(await readRows(),[before[0],{...before[1],
      DataType:phase==='type' ? 4 : phase==='subtype' ? 6 : 5, DataValue:expected,
    }]);
    assert.deepEqual(await readActions(),{add:0,apply:1,save:0,filteredReads:0});
    assert.equal(await page.locator('#graph').count(),1);
  }
});

test('VAR-06 re-reads all six types, a value-only NULL and a compatible type-only change', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t);
  await page.evaluate(row=>window.packageRows.push(row),areaTag);
  const cases = [
    [{type:'boolean',value:true},'boolean',true,1,true],
    [{type:'datetime',value:'2026-03-04T05:06:07.008'},'datetime','2026-03-04T05:06:07.008',2],
    [{type:'float',value:1.75},'float',1.75,3,1.75],
    [{type:'integer',value:7},'integer',7,4,7],
    [{type:'float'},'float',7,3,7],
    [{type:'string',value:''},'string','',5,''],
    [{type:'variant',value:{type:'float',value:1.0}},'variant',{type:'integer',value:1},6,1],
    [{value:null},'variant',null,6,null],
  ];
  await page.locator('#crumb2').click();
  await page.locator('#variables').dblclick();
  for (const [i,[args,type,value,kind,raw]] of cases.entries()) {
    const reply = (await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'typed-update-'+i,document_id:'doc',name:'areatag',...args,
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.deepEqual(reply.output,{document_id:'doc',name:'AreaTag',type,value});
    const row = (await readRows()).at(-1);
    assert.equal(row.DataType,kind);
    if (type==='datetime') assert.equal(row.DataValue.getTime(),new Date(value).getTime());
    else assert.equal(row.DataValue,raw);
    if (kind===6 && raw===1) assert.equal(await page.evaluate(()=>typeof window.packageRows.at(-1).DataValue),'number');
    assert.equal(await page.locator('#graph').count(),1);
  }
  assert.deepEqual(await readActions(),{add:0,apply:cases.length,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
});

for (const value of [1,7]) {
  test('VAR-06 preserves a type-only Variant update from an integral Float '+value, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    await page.evaluate(row=>{
      window.packageRows.push(row);
      window.moduleUserVariables = {AreaTag:'local'};
    },{...areaTag,DataType:3,DataValue:value});
    const before = await readRows();
    const reply = (await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'type-only-variant',document_id:'doc',name:'areatag',type:'variant',
    }})).structuredContent;
    assert.equal(reply?.status,'SUCCEEDED',JSON.stringify(reply));
    assert.deepEqual(reply.output,{document_id:'doc',name:'AreaTag',type:'variant',value:{type:'integer',value}});
    assert.deepEqual(await readRows(),[...before.slice(0,-1),{...before.at(-1),DataType:6}]);
    assert.deepEqual(await page.evaluate(()=>window.moduleUserVariables),{AreaTag:'local'});
    assert.equal(await page.locator('#graph').count(),1);
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.deepEqual(await readActions(),{add:0,apply:1,save:0,filteredReads:0});
    assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
  });
}

for (const [label,value] of [
  ['outside Int64',2**63],['unclassified fraction',1.25],['non-finite',Infinity],
]) {
  test('VAR-06 refuses a type-only Variant update before the editor for a Float '+label, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    await page.evaluate(({row,unclassified})=>{
      window.packageRows.push(row);
      if (unclassified) {
        const getValueType = window.bg.GetValueType;
        window.bg.GetValueType = raw=>raw===row.DataValue ? undefined : getValueType(raw);
      }
    },{row:{...areaTag,DataType:3,DataValue:value},unclassified:label==='unclassified fraction'});
    const before = await readRows();
    const reply = (await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'incompatible-type-only-variant',document_id:'doc',name:'areatag',type:'variant',
    }})).structuredContent;
    assert.equal(reply?.status,'NOT_APPLIED',JSON.stringify(reply));
    assert.equal(reply.effect_possible,false);
    assert.equal(reply.cleanup_complete,true);
    assert.deepEqual(await readRows(),before);
    assert.equal(await page.locator('#graph').count(),1);
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal(await page.evaluate(()=>window.packageVariableEdits??0),0);
    assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
    assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
  });
}

test('VAR-06 and VAR-07 resolve a missing package Name and let the CLI close the draft', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t,{closeOnShutdown:true});
  const before = await readRows();
  await page.locator('#crumb2').click();
  await page.locator('#variables').dblclick();
  for (const [mode,extra] of [['delete',{}],['update',{value:'new'}]]) {
    const arguments_ = {operation_id:'missing-'+mode,document_id:'doc',name:'AreaTag',...extra};
    const reply = (await client.callTool({name:'dock_package_variable_'+mode,arguments:arguments_})).structuredContent;
    assert.equal(reply?.status,'NOT_APPLIED',JSON.stringify(reply));
    assert.equal(reply.effect_possible,false);
    assert.equal(reply.cleanup_complete,true,JSON.stringify(reply));
    assert.equal(reply.error.code,'PACKAGE_VARIABLE_NOT_FOUND');
    assert.equal(bridge.hasUnsettledWork(),false);
    const inspection = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:arguments_.operation_id}});
    assert.equal(JSON.parse(inspection.content[0].text).output.state,'resolved');
    assert.equal(await page.locator('#graph').count(),1);
  }
  const cleanup = await shutdownDraft(page,bridge);
  assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
  assert.equal(cleanup.package_closed,true);
  assert.equal(cleanup.logged_out,true);
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
  assert.equal(await page.evaluate(()=>window.packageVariableDeletePrompts??0),0);
});

for (const mode of ['update','delete']) {
  test(`VAR-06/07 recovers a confirmed ${mode} from the original grid without replaying it`, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    const original = await readRows();
    await page.evaluate(row=>{
      window.packageRows.push(row);
      window.changeOtherRow = true;
    },areaTag);
    const operation_id = 'recover-'+mode;
    const mutation = {name:'dock_package_variable_'+mode,arguments:{operation_id,document_id:'doc',name:'areatag',
      ...(mode==='update' ? {type:'variant',value:{type:'float',value:1.0}} : {})}};
    assert.equal((await client.callTool(mutation)).structuredContent?.status,'AMBIGUOUS');
    const read = reply=>JSON.parse(reply.content[0].text);
    const inspected = read(await client.callTool({name:'dock_operation_inspect',arguments:{operation_id}}));
    assert.equal(inspected.output.state,'pending');
    assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
    await page.evaluate(()=>{window.packageRows[0].DataValue = 7;});
    const observation = read(await client.callTool({name:'dock_workspace_observe',arguments:{}}));
    const recovered = read(await client.callTool({name:'dock_operation_recover',arguments:{
      operation_id,recovery_operation_id:'verified-'+mode,observation_id:observation.output.observation_id,
      strategy:'accept_observed_state',
    }}));
    assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
    assert.equal(await page.locator('#graph').count(),1);
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal((await client.callTool(mutation)).structuredContent?.status,'SUCCEEDED');
    assert.deepEqual(await readRows(),mode==='update' ? [...original,{...areaTag,DataType:6,DataValue:1}] : original);
    assert.deepEqual(await readActions(),{add:0,apply:mode==='update'?1:0,save:0,filteredReads:0});
    assert.equal(await page.evaluate(()=>window.packageVariableEdits??0),mode==='update'?1:0);
    assert.equal(await page.evaluate(()=>window.packageVariableDeletePrompts??0),mode==='delete'?1:0);
    assert.equal(await page.evaluate(()=>window.packageVariableDeletes??0),mode==='delete'?1:0);
    assert.equal(await page.evaluate(()=>window.packageVariableSaveAs),0);
  });
}

for (const replacement of ['early-editor','editor','record']) {
  test('VAR-05 preserves ManualDraft after '+replacement+' replacement', browserTest, async t => {
    const {page,client,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    await page.evaluate(replacement=>{window.packageVariableReplacement = replacement;},replacement);

    const reply = (await client.callTool(request)).structuredContent;
    const actions = await readActions();
    const name = await page.locator('#name input').count() ? await page.locator('#name input').inputValue() : null;
    const rows = await readRows();
    t.diagnostic(JSON.stringify({reply:reply?.status,actions,name,rows}));
    assert.equal(reply?.status,'AMBIGUOUS');
    assert.equal(name,'ManualDraft');
    assert.deepEqual(rows.slice(0,-1),before);
    assert.equal(rows.at(-1).Name,'Variable1');
    assert.deepEqual(actions,{add:replacement==='record'?1:2,apply:0,save:0,filteredReads:0});
  });
}

test('VAR-05 creates an unset AreaTag with the disabled DisplayName filter', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t);
  await page.evaluate(() => {
    window.packageVariableFilters = [{property:'DisplayName',value:'',getDisabled:()=>true}];
    for (const [index,row] of window.packageRows.entries()) {
      const name = 'Control1_'+(index+1);
      Object.assign(row,{Name:name,DisplayName:name,DataType:5,DataValue:'test-1-'+(index+1)});
    }
  });
  const before = await readRows();
  const reply = (await client.callTool(request)).structuredContent;
  const after = await readRows();
  const {add,apply,save} = await readActions();
  t.diagnostic(JSON.stringify({reply,before,after,add,apply,save}));
  assert.equal(reply?.status,'SUCCEEDED');
  assert.deepEqual(reply.output,{document_id:'doc',name:'AreaTag',type:'string',value:null});
  assert.deepEqual(after,[...before,areaTag]);
  assert.deepEqual({add,apply,save},{add:1,apply:1,save:0});
});

for (const change of ['metadata','value']) {
  test('VAR-05 preserves model fields with Studio metadata, change='+change, browserTest, async t => {
    const {page,client,readActions} = await openDraft(t);
    const readFields = () => page.evaluate(() => window.packageRows.map(
      ({Index,Name,DisplayName,Description,DataType,DataValue,Hidden,Readonly}) =>
        ({Index,Name,DisplayName,Description,DataType,DataValue,Hidden,Readonly})));
    const before = await readFields();
    await page.evaluate(change => {
      const row = window.packageRows[0];
      const cycle = {};
      cycle.self = cycle;
      window.metadataReads = 0;
      window.metadataLabel = 'before';
      for (const key of ['$id','$self','$inside']) {
        Object.defineProperty(row,key,{enumerable:true,get() {
          window.metadataReads++;
          return key==='$id' ? window.metadataLabel : cycle;
        }});
      }
      document.addEventListener('click',event=>{
        if (event.target.id!=='apply') return;
        window.metadataLabel = 'after';
        if (change==='value') row.DataValue = 99;
      });
    },change);
    const reply = (await client.callTool(request)).structuredContent;
    assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
    assert.deepEqual((await readFields()).slice(0,2),[
      {...before[0],DataValue:change==='value' ? 99 : before[0].DataValue},before[1],
    ]);
    assert.equal(await page.evaluate(()=>window.metadataLabel),'after');
    assert.equal(reply?.status,change==='value' ? 'AMBIGUOUS' : 'SUCCEEDED');
    assert.equal(await page.evaluate(()=>window.metadataReads),0);
  });
}

for (const order of ['source','grid']) {
  test('VAR-05 verifies order in the full source, reordered='+order, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    await page.evaluate(order=>{
      window.packageVariableFilters = [{getDisabled:()=>true}];
      document.addEventListener('click',event=>{
        if (event.target.id!=='apply') return;
        if (order==='grid') window.packageVariableReverseGrid = true;
        else {
          const rows = window.packageRows;
          [rows[0],rows[1]] = [rows[1],rows[0]];
        }
      });
    },order);
    const reply = (await client.callTool(request)).structuredContent;
    assert.deepEqual(await readRows(),[...(order==='source' ? before.toReversed() : before),areaTag]);
    assert.equal(reply?.status,order==='source' ? 'AMBIGUOUS' : 'SUCCEEDED');
    assert.equal(bridge.hasUnsettledWork(),order==='source');
    if (order==='source') {
      const repeated = await client.callTool(request);
      assert.equal(repeated.structuredContent?.status,'AMBIGUOUS');
      const next = await client.callTool({...request,arguments:{...request.arguments,operation_id:'next-write',name:'Next'}});
      assert.match(next.content[0].text,/pending Dock operation/);
    }
    const {add,apply,save} = await readActions();
    assert.deepEqual({add,apply,save},{add:1,apply:1,save:0});
  });
}

for (const [key,value] of [
  ['Index',9],['Name','Renamed'],['DisplayName','Relabeled'],['Description','Rewritten'],
  ['DataType',3],['DataValue',99],['Hidden',true],['Readonly',false],
]) {
  test('VAR-05 detects a change to '+key, browserTest, async t => {
    const {page,client,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    await page.evaluate(({key,value})=>{
      document.getElementById('dialogs').addEventListener('click',event=>{
        if (event.target.id==='apply') window.packageRows[0][key] = value;
      });
    },{key,value});
    const reply = (await client.callTool(request)).structuredContent;
    assert.deepEqual(await readRows(),[{...before[0],[key]:value},before[1],areaTag],key);
    assert.equal(reply?.status,'AMBIGUOUS',key);
    assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0},key);
  });
}

const instant = new Date('2026-03-04T05:06:07.008Z');
for (const [label,kind,original,replacement,status] of [
  ['missing-to-null',5,undefined,null,'AMBIGUOUS'],
  ['null-to-empty',5,null,'','AMBIGUOUS'],
  ['variant-null-to-empty',6,null,'','AMBIGUOUS'],
  ['variant-integer-to-string',6,7n,'7','AMBIGUOUS'],
  ['variant-boolean-to-string',6,false,'false','AMBIGUOUS'],
  ['variant-adjacent-int64',6,9223372036854775806n,9223372036854775807n,'AMBIGUOUS'],
  ['integer-unchanged-int64',4,9007199254740993n,9007199254740993n,'SUCCEEDED'],
  ['variant-adjacent-float',6,1.0000000000000002,1.0000000000000004,'AMBIGUOUS'],
  ['datetime-adjacent-ms',2,instant,new Date(instant.getTime()+1),'AMBIGUOUS'],
  ['datetime-same-ms',2,instant,new Date(instant.getTime()),'SUCCEEDED'],
]) {
  test('VAR-05 compares typed values, '+label, browserTest, async t => {
    const {page,client,readRows,readActions} = await openDraft(t);
    await page.evaluate(({kind,original,replacement})=>{
      const row = window.packageRows[0];
      row.DataType = kind;
      if (original===undefined) delete row.DataValue;
      else row.DataValue = original;
      document.getElementById('dialogs').addEventListener('click',event=>{
        if (event.target.id==='apply') row.DataValue = replacement;
      });
    },{kind,original,replacement});
    const reply = (await client.callTool(request)).structuredContent;
    assert.equal(reply?.status,status,label);
    assert.deepEqual((await readRows()).at(-1),areaTag,label);
    assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0},label);
  });
}

test('VAR-05 refuses an unknown field or value before Add', browserTest, async t => {
  const {page,client,bridge,reset,readActions} = await openDraft(t);
  for (const condition of ['unknown-field','unknown-value','untyped-int64','invalid-int64-word','unsafe-integer','unsafe-variant-integer']) {
    await reset();
    await page.evaluate(condition=>{
      const row = window.packageRows[0];
      window.unknownReads = 0;
      if (condition==='unknown-field') {
        Object.defineProperty(row,'UnknownField',{enumerable:true,get() {
          window.unknownReads++;
          return 'unknown';
        }});
      }
      if (condition==='unknown-value') row.DataValue = {decimal:'7'};
      if (condition==='untyped-int64') row.DataValue = {hi:0,lo:7};
      if (condition==='invalid-int64-word') row.DataValue = Object.assign(new (class Int64 {})(),{hi:0,lo:2**32});
      if (condition==='unsafe-integer') row.DataValue = Number.MAX_SAFE_INTEGER+1;
      if (condition==='unsafe-variant-integer') Object.assign(row,{DataType:6,DataValue:Number.MAX_SAFE_INTEGER+1});
    },condition);
    const reply = (await client.callTool({...request,arguments:{...request.arguments,operation_id:condition}})).structuredContent;
    assert.equal(reply?.status,'NOT_APPLIED',condition);
    assert.equal(reply.error.code,'PACKAGE_VARIABLE_UNAVAILABLE',condition);
    assert.match(reply.error.message,condition==='unknown-field'
      ? /stage=rows reason=unexpected_field/ : /stage=rows reason=value_representation_unavailable/,condition);
    assert.equal(reply.effect_possible,false,condition);
    assert.equal(bridge.hasUnsettledWork(),false,condition);
    assert.equal(await page.evaluate(()=>window.unknownReads),0,condition);
    assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0},condition);
  }
});

test('VAR-05 reports the failed stage without including native error text', browserTest, async t => {
  const {page,client,readActions} = await openDraft(t);
  const privateValue = 'fixture package variable value';
  await page.evaluate(value=>{
    Object.defineProperty(window,'packageVariableVisibleCount',{get() { throw Error(value); }});
  },privateValue);
  const reply = (await client.callTool(request)).structuredContent;
  assert.equal(reply?.error.code,'PACKAGE_VARIABLE_UNAVAILABLE');
  assert.match(reply.error.message,/stage=rows reason=native_error/);
  assert.equal(reply.error.message.includes(privateValue),false);
  assert.equal(reply.effect_possible,false);
  assert.equal(reply.cleanup_complete,true);
  assert.equal(await page.locator('#graph').isVisible(),true);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
});

test('VARS-28/50 cancels an owned draft after the value changes before Apply', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  await page.evaluate(()=>{
    document.addEventListener('change',event=>{
      if (event.target.closest('#value')) event.target.value = 'changed during fill';
    });
    document.addEventListener('click',event=>{
      if (event.target.id==='cancel') window.cancelClicks = (window.cancelClicks ?? 0)+1;
    },true);
  });
  const reply = (await client.callTool({name:tool,arguments:{...request.arguments,value:'exact'}})).structuredContent;
  assert.equal(reply?.status,'NOT_APPLIED',JSON.stringify(reply));
  assert.equal(reply.effect_possible,false);
  assert.equal(reply.cleanup_complete,true);
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal(await page.evaluate(()=>window.cancelClicks),1);
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:1,apply:0,save:0,filteredReads:0});
  assert.equal(await page.locator('#editor').count(),0);
  assert.equal(await page.locator('#graph').count(),1);
});

test('VARS-28/50 keeps cleanup pending if an owned Cancel changes a neighbour', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  await page.evaluate(()=>{
    document.addEventListener('change',event=>{
      if (event.target.closest('#value')) event.target.value = 'changed during fill';
    });
    document.querySelector('#dialogs').addEventListener('click',event=>{
      if (event.target.id!=='cancel') return;
      window.cancelClicks = (window.cancelClicks ?? 0)+1;
      window.packageRows[0].DataValue = 99;
    });
  });
  const reply = (await client.callTool({name:tool,arguments:{...request.arguments,value:'exact'}})).structuredContent;
  assert.equal(reply?.status,'AMBIGUOUS',JSON.stringify(reply));
  assert.equal(reply.effect_possible,true);
  assert.equal(reply.cleanup_complete,false);
  assert.equal(bridge.hasUnsettledWork(),true);
  assert.equal(await page.evaluate(()=>window.cancelClicks),1);
  assert.deepEqual(await readRows(),[{...before[0],DataValue:99},before[1]]);
  assert.deepEqual(await readActions(),{add:1,apply:0,save:0,filteredReads:0});
  assert.equal(await page.locator('#graph').count(),0);
});

test('VAR-05 leaves an unknown value after Apply pending', browserTest, async t => {
  const {page,client,bridge,readActions} = await openDraft(t);
  await page.evaluate(()=>{
    document.addEventListener('click',event=>{
      if (event.target.id==='apply') window.packageRows[0].DataValue = {decimal:'7'};
    });
  });
  const reply = (await client.callTool(request)).structuredContent;
  assert.equal(reply?.status,'AMBIGUOUS');
  assert.equal(reply.error.code,'PACKAGE_VARIABLE_UNCONFIRMED');
  assert.equal(bridge.hasUnsettledWork(),true);
  const inspected = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:request.arguments.operation_id}});
  assert.equal(JSON.parse(inspected.content[0].text).output.state,'pending');
  assert.equal((await client.callTool(request)).structuredContent?.status,'AMBIGUOUS');
  const next = await client.callTool({...request,arguments:{...request.arguments,operation_id:'next-write',name:'Next'}});
  assert.match(next.content[0].text,/pending Dock operation/);
  assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
});

test('VAR-05 refuses an active filter, unproven inventory or duplicate before Add', browserTest, async t => {
  const {page,client,bridge,reset,readRows,readActions} = await openDraft(t);
  for (const [condition,code] of [
    ['active','PACKAGE_VARIABLE_UNAVAILABLE'],
    ['incomplete','PACKAGE_VARIABLE_UNAVAILABLE'],
    ['unknown-source','PACKAGE_VARIABLE_UNAVAILABLE'],
    ['unknown-filter','PACKAGE_VARIABLE_UNAVAILABLE'],
    ['unknown-filter-state','PACKAGE_VARIABLE_UNAVAILABLE'],
    ['duplicate','PACKAGE_VARIABLE_EXISTS'],
  ]) {
    await reset();
    await page.evaluate(condition=>{
      window.packageVariableFilters = [{
        property:'DisplayName',value:condition==='active' ? 'Existing' : '',
        getDisabled:()=>condition==='unknown-filter' ? undefined : !['active','unknown-filter-state'].includes(condition),
      }];
      if (condition==='unknown-filter-state') window.packageVariableFilterUnknown = true;
      if (condition==='incomplete') window.packageVariableVisibleCount = 1;
      if (condition==='unknown-source') window.packageVariableSourceUnavailable = true;
      if (condition==='duplicate') window.packageRows[1].Name = 'areatag';
    },condition);
    const before = await readRows();
    const reply = (await client.callTool({name:tool,arguments:{...request.arguments,operation_id:condition}})).structuredContent;
    const after = await readRows();
    const {add,apply,save} = await readActions();
    t.diagnostic(JSON.stringify({condition,reply,before,after,add,apply,save}));
    assert.equal(reply?.status,'NOT_APPLIED',condition);
    assert.equal(reply.error.code,code,condition);
    assert.equal(reply.effect_possible,false,condition);
    assert.equal(bridge.hasUnsettledWork(),false,condition);
    assert.deepEqual(after,before,condition);
    assert.deepEqual({add,apply,save},{add:0,apply:0,save:0},condition);
  }
});

test('VAR-05 handles new requests on the open package variables page', browserTest, async t => {
  const {page,client,reset,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const exposed = (await client.listTools()).tools.some(entry=>entry.name===tool);
  const reply = await client.callTool(request).catch(error=>({error:error.message}));
  const after = await readRows();
  t.diagnostic(JSON.stringify({exposed,before,after,status:reply.structuredContent?.status,error:reply.error??reply.structuredContent?.error}));
  assert.deepEqual(after, [...before,areaTag]);
  assert.equal(exposed,true);
  assert.equal(reply.structuredContent?.status,'SUCCEEDED');
  assert.equal(await page.locator('#graph').count(),1);
  assert.equal((await client.callTool(request)).structuredContent.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),after);

  const repeated = await client.callTool({...request,arguments:{...request.arguments,operation_id:'repeat-area-tag'}});
  const afterRepeated = await readRows();
  const next = await client.callTool({...request,arguments:{...request.arguments,operation_id:'create-next-tag',name:'NextTag'}});
  const afterNext = await readRows();
  t.diagnostic(JSON.stringify({repeated:repeated.structuredContent,next:next.structuredContent,afterRepeated,afterNext}));
  assert.equal(repeated.structuredContent?.status,'NOT_APPLIED');
  assert.equal(repeated.structuredContent?.error.code,'PACKAGE_VARIABLE_EXISTS');
  assert.deepEqual(afterRepeated,after);
  assert.equal(next.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(afterNext,[...after,{Name:'NextTag',DisplayName:'NextTag',DataType:5,DataValue:null,Hidden:false}]);

  await page.evaluate(() => { window.__loginomDockPreparationV1.id = 'foreign-doc'; });
  const foreignDocument = await client.callTool({...request,arguments:{...request.arguments,operation_id:'foreign-doc',name:'OtherTag'}});
  assert.equal(foreignDocument.structuredContent?.status,'NOT_APPLIED');
  assert.equal(foreignDocument.structuredContent.effect_possible,false);

  await page.evaluate(() => {
    window.__loginomDockPreparationV1.id = 'doc';
    window.Ext.getCmp('crumb2')._node.data.node = {};
  });
  const foreignPackage = await client.callTool({...request,arguments:{...request.arguments,operation_id:'foreign-package',name:'OtherTag'}});
  assert.equal(foreignPackage.structuredContent?.status,'NOT_APPLIED');
  assert.equal(foreignPackage.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),afterNext);
  assert.deepEqual(await readActions(),{add:2,apply:2,save:0,filteredReads:0});

  await reset();
  await page.evaluate(() => {
    window.packageRows.push({Name:'AreaTag',DisplayName:'Existing tag',DataType:5,DataValue:'original'});
  });
  const withExisting = await readRows();
  const duplicate = await client.callTool({...request,arguments:{...request.arguments,operation_id:'duplicate'}});
  assert.equal(duplicate.structuredContent?.error.code,'PACKAGE_VARIABLE_EXISTS');
  assert.equal(duplicate.structuredContent.effect_possible,false);
  assert.deepEqual(await readRows(),withExisting);

  await reset();
  await page.evaluate(() => { window.changeOtherRow = true; });
  const changed = await client.callTool({...request,arguments:{...request.arguments,operation_id:'changed',value:'pkg'}});
  assert.equal(changed.structuredContent?.status,'AMBIGUOUS');
  assert.equal(changed.structuredContent.cleanup_complete,false);
  assert.deepEqual((await readRows()).at(-1),{Name:'AreaTag',DisplayName:'AreaTag',DataType:5,DataValue:'pkg',Hidden:false});
});

for (const replaceDate of [false,true]) {
  test('VAR-05 ' + (replaceDate ? 'detects a changed Variant subtype' : 'preserves existing Variant subtypes'), browserTest, async t => {
    const {page,client,readRows,readActions} = await openDraft(t);
    const date = new Date('2026-12-09T14:26:37.045Z');
    await page.evaluate(({date,replaceDate})=>{
      Object.assign(window.packageRows[0],{DataType:6,DataValue:date});
      Object.assign(window.packageRows[1],{DataType:6,DataValue:date.toISOString()});
      window.replaceKeepDateWithString = replaceDate;
    },{date,replaceDate});
    const before = await readRows();
    assert.deepEqual(before.map(row=>[row.Name,row.DataType,row.DataValue]),[
      ['Keep',6,date],['Another',6,date.toISOString()],
    ]);

    const reply = await client.callTool(request);
    const after = await readRows();
    const actions = await readActions();
    t.diagnostic(JSON.stringify({status:reply.structuredContent?.status,actions,
      keepBefore:typeof before[0].DataValue,keepAfter:typeof after[0].DataValue}));
    assert.deepEqual(after,[
      {...before[0],DataValue:replaceDate ? date.toISOString() : date},before[1],areaTag,
    ]);
    assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
    assert.equal(reply.structuredContent?.status,replaceDate ? 'AMBIGUOUS' : 'SUCCEEDED');
  });
}

for (const changed of [false,true]) {
  test('VAR-05 verifies signed zero in an existing Float, changed='+changed, browserTest, async t => {
    const {page,client,readRows,readActions} = await openDraft(t);
    await page.evaluate(changed=>{
      Object.assign(window.packageRows[0],{DataType:3,DataValue:-0});
      window.replaceKeepNegativeZero = changed;
    },changed);
    const before = await readRows();
    assert.ok(Object.is(before[0].DataValue,-0));

    const reply = (await client.callTool(request)).structuredContent;
    const after = await readRows();
    const actions = await readActions();
    t.diagnostic(JSON.stringify({reply:reply?.status,negativeZero:Object.is(after[0].DataValue,-0),actions}));
    assert.deepEqual(after,[{...before[0],DataValue:changed?0:-0},before[1],areaTag]);
    assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
    assert.equal(reply?.status,changed?'AMBIGUOUS':'SUCCEEDED');
  });
}

for (const [type,value,DataType,expectedValue,loseReply] of [
  ['integer',-0,4,0,false],
  ['float',-0,3,0,false],
  ['variant',{type:'integer',value:-0},6,{type:'integer',value:0},false],
  ['integer',-0,4,0,true],
]) {
  test('VAR-05 confirms numeric -0 for '+type+(loseReply ? ' after a lost Apply reply' : ''), browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    const operation_id = loseReply ? 'lost-after-apply' : 'create-zero';
    const reply = await client.callTool({name:tool,arguments:{operation_id,document_id:'doc',name:'Zero',type,value}});
    const after = await readRows();
    const actions = await readActions();
    const pending = bridge.hasUnsettledWork();
    const inspected = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id}});
    const receipt = JSON.parse(inspected.content[0].text).output;
    t.diagnostic(JSON.stringify({reply:reply.structuredContent?.status,actions,pending,receipt:receipt.state,
      outcome:receipt.outcome?.status,storedValue:after.at(-1)?.DataValue}));
    assert.deepEqual(after,[...before,{Name:'Zero',DisplayName:'Zero',DataType,DataValue:0,Hidden:false}]);
    if (type==='variant') {
      assert.equal(await page.evaluate(()=>window.bg.GetValueType(window.packageRows.at(-1).DataValue)),4);
    }
    assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
    assert.deepEqual(await readActions(),actions);
    assert.deepEqual(await readRows(),after);
    assert.equal(reply.structuredContent?.status,loseReply ? 'AMBIGUOUS' : 'SUCCEEDED');
    assert.equal(pending,loseReply);
    assert.equal(receipt.state,'resolved');
    assert.equal(receipt.outcome.status,'SUCCEEDED');
    assert.deepEqual(receipt.outcome.output,{document_id:'doc',name:'Zero',type,value:expectedValue});
    assert.equal(bridge.hasUnsettledWork(),false);
  });
}

test('VAR-05 rejects a rounded Variant Integer whose decimal text matches', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  const value = '1000000000000000100';
  await page.evaluate(value=>{window.packageVariableAppliedValue = Number(value);},value);
  const reply = (await client.callTool({name:tool,arguments:{...request.arguments,type:'variant',
    value:{type:'integer',value}}})).structuredContent;
  const rows = await readRows();
  const actions = await readActions();
  const raw = rows.at(-1).DataValue;
  const exact = String(BigInt(raw));
  t.diagnostic(JSON.stringify({requested:value,decimalText:String(raw),exact,status:reply?.status,actions}));
  assert.equal(String(raw),value);
  assert.equal(exact,'1000000000000000128');
  assert.deepEqual(rows.slice(0,-1),before);
  assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
  assert.equal(reply?.status,'AMBIGUOUS');
  assert.equal(bridge.hasUnsettledWork(),true);
});

for (const [label,type,input,observed,status] of [
  ['largest safe Int64 number','integer','9007199254740991',9007199254740991,'SUCCEEDED'],
  ['exact but unsafe Int64 number','integer','9007199254740992',9007199254740992,'AMBIGUOUS'],
  ['rounded adjacent Int64 number','integer','9007199254740993',9007199254740992,'AMBIGUOUS'],
  ['exact adjacent Int64 bigint','integer','9007199254740993',9007199254740993n,'SUCCEEDED'],
  ['exact large Variant Integer bigint','variant',{type:'integer',value:'1000000000000000100'},1000000000000000100n,'SUCCEEDED'],
  ['native Variant Int64 number','variant',{type:'integer',value:7},7,'SUCCEEDED'],
  ['Variant Integer stored as a string','variant',{type:'integer',value:7},'7','AMBIGUOUS'],
  ['Float positive zero','float',0,0,'SUCCEEDED'],
  ['Float negative zero','float',0,-0,'AMBIGUOUS'],
]) {
  test('VAR-05 reads the exact numeric value and type: '+label, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    await page.evaluate(value=>{window.packageVariableAppliedValue = value;},observed);
    const reply = (await client.callTool({name:tool,arguments:{...request.arguments,type,value:input}})).structuredContent;
    const rows = await readRows();
    const {declaredType,valueType,exact,reads} = await page.evaluate(()=>{
      const {DataType,DataValue} = window.packageRows.at(-1);
      return {declaredType:DataType,valueType:typeof DataValue,reads:window.packageVariableTableReads,
        exact:Object.is(DataValue,-0) ? '-0' : Number.isInteger(DataValue) ? String(BigInt(DataValue)) : String(DataValue)};
    });
    const actions = await readActions();
    t.diagnostic(JSON.stringify({input,declaredType,valueType,exact,reads,status:reply?.status,actions}));
    assert.deepEqual(rows.slice(0,-1),before);
    assert.equal(valueType,typeof observed);
    assert.ok(Object.is(rows.at(-1).DataValue,typeof observed==='bigint'?String(observed):observed));
    assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
    assert.equal(reply?.status,status);
    assert.equal(bridge.hasUnsettledWork(),status==='AMBIGUOUS');
    await page.evaluate(()=>{delete window.packageVariableAppliedValue;});
    const following = {...request,arguments:{...request.arguments,operation_id:'next-add',name:'NextTag'}};
    const next = await client.callTool(following);
    if (status==='SUCCEEDED') {
      assert.equal(next.structuredContent?.status,'SUCCEEDED');
      assert.deepEqual((await readRows()).slice(0,-1),rows);
    } else {
      assert.match(next.content[0].text,/pending Dock operation/);
      assert.deepEqual(await readActions(),actions);
    }
  });
}

for (const [condition,expectedReads] of [
  ['original',1],['document',0],['tab',0],['package',0],['editor',0],
  ['untrusted click',0],['record',1],['incomplete collection',1],
]) {
  test('VAR-05 recovers a lost Apply click reply with '+condition, browserTest, async t => {
    const {page,client,bridge,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    const evaluateHandle = page.evaluateHandle.bind(page);
    page.evaluateHandle = async (fn,args)=>{
      const handle = await evaluateHandle(fn,args);
      if (args?.stage==='apply' && args.handle) {
        const click = handle.click.bind(handle);
        handle.click = async options=>{
          if (options.trial) return click(options);
          if (condition==='editor') await page.evaluate(()=>{
            const view = window.Ext.getCmp('editor');
            const original = view.Controller;
            view.Controller = Object.assign(Object.create(Object.getPrototypeOf(original)),original);
          });
          if (condition==='untrusted click') await handle.evaluate(button=>button.click());
          else await click(options);
          throw Error('Fixture lost the Apply click reply after dispatch');
        };
      }
      return handle;
    };
    const operation_id = request.arguments.operation_id;
    const initial = (await client.callTool(request)).structuredContent;
    assert.equal(initial?.status,'AMBIGUOUS');
    const inspect = {name:'dock_operation_inspect',arguments:{operation_id}};
    const pending = JSON.parse((await client.callTool(inspect)).content[0].text).output;
    assert.equal(pending.state,'pending');
    assert.deepEqual(pending.recovery_options,['accept_observed_state']);
    const next = {...request,arguments:{...request.arguments,operation_id:'next-add',name:'NextTag'}};
    assert.match((await client.callTool(next)).content[0].text,/pending Dock operation/);
    const observed = await client.callTool({name:'dock_workspace_observe',arguments:{}});
    const {observation_id,operation} = JSON.parse(observed.content[0].text).output;
    assert.equal(operation.operation_id,operation_id);
    await page.evaluate(condition=>{
      const prep = window.__loginomDockPreparationV1;
      if (condition==='document') prep.id = 'foreign-doc';
      if (condition==='tab') document.querySelector('#other-tab').click();
      if (condition==='package') {
        const source = prep.receipts.get('prepare');
        const original = source.packageNode;
        source.packageNode = Object.assign(Object.create(Object.getPrototypeOf(original)),original);
      }
      if (condition==='record') window.replacePackageVariableRecord();
      if (condition==='incomplete collection') window.packageVariableSourceUnavailable = true;
      window.packageVariableTableReads = 0;
    },condition);
    const recovered = await client.callTool({name:'dock_operation_recover',arguments:{
      operation_id,recovery_operation_id:'recover-lost-click',strategy:'accept_observed_state',observation_id,
    }});
    const receipt = JSON.parse(recovered.content[0].text);
    const {tableReads,saveAs} = await page.evaluate(()=>({
      tableReads:window.packageVariableTableReads,saveAs:window.packageVariableSaveAs,
    }));
    const rows = await readRows();
    const actions = await readActions();
    t.diagnostic(JSON.stringify({condition,initial:initial.status,recovered:receipt.status,error:receipt.error?.code,
      pending:bridge.hasUnsettledWork(),tableReads,rows,actions,saveAs}));
    assert.deepEqual(rows,[...before,areaTag]);
    assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
    assert.equal(saveAs,0);
    assert.equal(tableReads,expectedReads);
    if (condition==='original') {
      assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
      assert.deepEqual(receipt.output,{document_id:'doc',name:areaTag.Name,type:'string',value:null});
      assert.equal(bridge.hasUnsettledWork(),false);
      assert.equal((await client.callTool(request)).structuredContent?.status,'SUCCEEDED');
    } else {
      assert.equal(receipt.error?.code,'REQUEST_REJECTED',JSON.stringify(receipt));
      assert.equal(bridge.hasUnsettledWork(),true);
      assert.equal(JSON.parse((await client.callTool(inspect)).content[0].text).output.state,'pending');
      assert.match((await client.callTool(next)).content[0].text,/pending Dock operation/);
    }
    assert.deepEqual(await readActions(),actions);
  });
}

test('VAR-05 recovers the original Apply after a delayed grid refresh', {...browserTest,timeout:60_000}, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t,{delayGridAfterApply:true});
  const before = await readRows();
  const operation_id = 'delayed-count';
  const create = {name:tool,arguments:{operation_id,document_id:'doc',name:'Count',type:'integer',value:7}};
  const inspect = {name:'dock_operation_inspect',arguments:{operation_id}};
  const readOutput = reply => JSON.parse(reply.content[0].text).output;

  const added = (await client.callTool(create)).structuredContent;
  assert.equal(added?.status,'AMBIGUOUS');
  await page.evaluate(()=>window.completePackageVariableGridRefresh());
  const pending = readOutput(await client.callTool(inspect));
  assert.equal(pending.state,'pending');
  const next = {...request,arguments:{...request.arguments,operation_id:'after-delayed-count'}};
  assert.match((await client.callTool(next)).content[0].text,/pending Dock operation/);

  const observed = await client.callTool({name:'dock_workspace_observe',arguments:{}});
  const state = readOutput(observed);
  assert.equal(state?.authenticated,true,JSON.stringify(observed));
  assert.deepEqual(state.workflow_ref,{tab_tid:workflowRef.tab_tid,prefix:workflowRef.prefix});
  assert.equal(state.operation.operation_id,operation_id);
  assert.equal(state.operation.state,'pending');
  const recovered = await client.callTool({name:'dock_operation_recover',arguments:{
    operation_id, recovery_operation_id:'recover-delayed-count', strategy:'accept_observed_state',
    observation_id:state.observation_id,
  }});
  const proof = JSON.parse(recovered.content[0].text);
  const rows = await readRows();
  const actions = await readActions();
  t.diagnostic(JSON.stringify({initial:added.status,pending:pending.state,recovery_options:pending.recovery_options,
    workflow_ref:state.workflow_ref,observed_operation:state.operation,proof,rows,actions}));
  assert.deepEqual(rows,[...before,{Name:'Count',DisplayName:'Count',DataType:4,DataValue:7,Hidden:false}]);
  assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.deepEqual(proof.output,{document_id:'doc',name:'Count',type:'integer',value:7});
  assert.equal(readOutput(await client.callTool(inspect)).state,'resolved');
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal((await client.callTool(create)).structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readActions(),actions);
  assert.deepEqual(pending.recovery_options,['accept_observed_state']);
  assert.equal((await client.callTool(next)).structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readActions(),{...actions,add:2,apply:2});
});

test('VAR-05 recovery refuses a changed tab, package, inventory or record', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const operation_id = request.arguments.operation_id;
  await page.evaluate(()=>{window.changeOtherRow = true;});
  assert.equal((await client.callTool(request)).structuredContent?.status,'AMBIGUOUS');
  const readOutput = reply => JSON.parse(reply.content[0].text).output;
  const observe = async () => readOutput(await client.callTool({name:'dock_workspace_observe',arguments:{}}));
  const assertUnresolved = async (condition, observation) => {
    const reply = await client.callTool({name:'dock_operation_recover',arguments:{
      operation_id,recovery_operation_id:'reject-'+condition,strategy:'accept_observed_state',
      observation_id:observation.observation_id,
    }});
    const rejected = JSON.parse(reply.content[0].text);
    t.diagnostic(JSON.stringify({condition,error:rejected.error?.code,state:rejected.output?.operation?.state}));
    assert.equal(rejected.error?.code,'REQUEST_REJECTED',JSON.stringify(rejected));
    assert.equal(bridge.hasUnsettledWork(),true);
    assert.deepEqual(await readActions(),{add:1,apply:1,save:0,filteredReads:0});
  };
  await assertUnresolved('changed-inventory',await observe());
  await page.evaluate(()=>{window.packageRows[0].DataValue = 7;});
  const original = await observe();
  await page.locator('#other-tab').click();
  await assertUnresolved('tab-at-recovery',original);
  await assertUnresolved('foreign-observation',await observe());
  await page.locator('#tab').click();
  await page.evaluate(()=>{window.packageVariableOwner.PackageFileName = 'Other.lgp';});
  await assertUnresolved('package',await observe());
  await page.evaluate(()=>{window.packageVariableOwner.PackageFileName = null;});
  await page.evaluate(()=>{window.packageVariableVisibleCount = 1;});
  await assertUnresolved('incomplete-inventory',await observe());
  await page.evaluate(()=>{window.packageVariableVisibleCount = undefined;});
  const complete = await readRows();
  await page.evaluate(()=>window.replacePackageVariableRecord());
  assert.deepEqual(await readRows(),complete);
  await assertUnresolved('record-with-identical-values',await observe());
});

test('VAR-05 settles a filtered preflight and recovers a lost Apply reply without replay', browserTest, async t => {
  const {page,client,bridge,readRows,readActions} = await openDraft(t);
  const before = await readRows();
  await page.evaluate(() => {
    window.packageVariableFilters = [{property:'DisplayName',value:'Existing',getDisabled:()=>false}];
  });

  const filtered = await client.callTool(request);
  const refusedActions = await readActions();
  t.diagnostic(JSON.stringify({filtered:filtered.structuredContent,actions:refusedActions,pending:bridge.hasUnsettledWork()}));
  assert.deepEqual(refusedActions,{add:0,apply:0,save:0,filteredReads:1});
  assert.deepEqual(await readRows(),before);
  assert.equal(filtered.structuredContent?.status,'NOT_APPLIED');
  assert.equal(filtered.structuredContent.effect_possible,false);
  assert.equal(filtered.structuredContent.cleanup_complete,true);
  assert.equal(bridge.hasUnsettledWork(),false);

  await page.evaluate(() => { window.packageVariableFilters = []; });
  const recovered = await client.callTool({...request,arguments:{...request.arguments,operation_id:'after-filter'}});
  assert.equal(recovered.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),[...before,areaTag]);

  const nextTag = {Name:'NextTag',DisplayName:'NextTag',DataType:5,DataValue:null,Hidden:false};
  const retry = {...request,arguments:{...request.arguments,operation_id:'lost-after-apply',name:nextTag.Name}};
  const lost = await client.callTool(retry);
  assert.equal(lost.structuredContent?.status,'AMBIGUOUS');
  assert.equal(bridge.hasUnsettledWork(),true);
  assert.deepEqual(await readRows(),[...before,areaTag,nextTag]);
  assert.deepEqual(await readActions(),{add:2,apply:2,save:0,filteredReads:1});

  const repeated = await client.callTool(retry);
  assert.equal(repeated.structuredContent?.status,'AMBIGUOUS');
  const next = {...request,arguments:{...request.arguments,operation_id:'after-recovery',name:'ThirdTag'}};
  const blocked = await client.callTool(next);
  assert.match(blocked.content[0].text,/pending Dock operation/);
  assert.deepEqual(await readActions(),{add:2,apply:2,save:0,filteredReads:1});

  const inspected = await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'lost-after-apply'}});
  assert.equal(JSON.parse(inspected.content[0].text).output.outcome.status,'SUCCEEDED');
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal((await client.callTool(retry)).structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),[...before,areaTag,nextTag]);
  assert.deepEqual(await readActions(),{add:2,apply:2,save:0,filteredReads:1});
  assert.equal((await client.callTool(next)).structuredContent?.status,'SUCCEEDED');
});


test('VAR-05 creates a variable in a saved writable package with its retained native-hidden picker', browserTest, async t => {
  const {page,client,readRows,readActions} = await openDraft(t,{path:'/user/Personal.lgp'});
  for (const selector of ['#package-picker','#package-picker .x-message-box']) {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box?.width>0 && box.height>0,selector);
  }
  const before = await readRows();
  const input = {...request.arguments,name:'Count',type:'integer',value:7};
  const reply = await client.callTool({name:tool,arguments:input});
  const actions = await readActions();
  t.diagnostic(JSON.stringify({reply:reply.structuredContent ?? reply.content,actions}));
  assert.equal(reply.structuredContent?.status,'SUCCEEDED');
  assert.deepEqual(await readRows(),[...before,{Name:'Count',DisplayName:'Count',DataType:4,DataValue:7,Hidden:false}]);
  assert.deepEqual(actions,{add:1,apply:1,save:0,filteredReads:0});
});

test('VAR-05 refuses active and foreign dialogs before Add even when offscreen', browserTest, async t => {
  const {page,client,reset,readRows,readActions} = await openDraft(t,{path:'/user/Personal.lgp'});
  const before = await readRows();
  for (const [kind,offscreen] of [
    ['active-picker',false],['active-picker',true],['foreign-dialog',false],['foreign-dialog',true],
    ['foreign-element',false],['foreign-component',false],['different-class',false],['remounted-picker',false],
  ]) {
    await reset();
    const box = await page.evaluate(({kind,offscreen})=>{
      const receipt = window.__loginomDockPreparationV1.receipts.get('prepare');
      const picker = receipt.openDialogElement;
      const component = receipt.openDialog;
      let blocker = picker;
      switch (kind) {
        case 'active-picker': component.hidden = false; break;
        case 'foreign-dialog':
          blocker = document.createElement('div');
          blocker.setAttribute('role','dialog');
          blocker.textContent = 'Other dialog';
          document.body.append(blocker);
          break;
        case 'foreign-element': receipt.openDialogElement = picker.cloneNode(); break;
        case 'foreign-component': receipt.openDialog = {...component}; break;
        case 'different-class': component.$className = 'OtherDialog'; break;
        case 'remounted-picker': component.el.dom = picker.cloneNode(); break;
      }
      if (offscreen) blocker.style.cssText = 'position:fixed;left:-2000px;width:200px';
      const {width,height,right} = blocker.getBoundingClientRect();
      return {width,height,right};
    },{kind,offscreen});
    const id = kind+(offscreen?'-offscreen':'');
    assert.ok(box.width>0 && box.height>0 && (offscreen ? box.right<0 : box.right>0),id);
    const reply = await client.callTool({name:tool,arguments:{...request.arguments,
      operation_id:id,name:'Count',type:'integer',value:7}});
    assert.equal(reply.structuredContent?.status,'NOT_APPLIED',id);
    assert.equal(reply.structuredContent?.error.code,'PACKAGE_VARIABLE_UNAVAILABLE',id);
    assert.equal(reply.structuredContent?.effect_possible,false,id);
    assert.deepEqual(await readRows(),before,id);
    assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0},id);
  }
});

const vars101Warning={color:'warning',tid:'toast-3',modal:null,autoClose:true,autoCloseDelay:16_510};
for (const [kind,notice] of [
  ['copy-toasts',{}],
  ['VARS-101 warning at start',vars101Warning],
  ['VARS-101 warning on return',{...vars101Warning,onReturn:true}],
  ['transient-warning-with-error',{...vars101Warning,withError:true}],
  ['warning-choice',{...vars101Warning,withButtons:true}],
  ['warning-without-buttons',{color:'warning'}],
  ['warning with autoClose disabled',{...vars101Warning,autoClose:false}],
  ['warning with zero autoCloseDelay',{...vars101Warning,autoCloseDelay:0}],
  ['warning with infinite autoCloseDelay',{...vars101Warning,autoCloseDelay:Infinity}],
  ['error-toast',{color:'error'}],
  ['foreign-alert',{role:'alertdialog',className:'',componentClass:null}],
  ['alertdialog-toast',{role:'alertdialog'}],
  ['aria-modal-toast',{ariaModal:true}],
  ['modal-toast',{modal:true}],
  ['message-box-toast',{className:'x-window x-message-box'}],
  ['bg-dialog-toast',{className:'x-window bg-dialog'}],
  ['foreign-window',{componentClass:'Ext.window.Window'}],
  ['unrelated-toast-tid',{tid:'toast-popup'}],
]) {
  test('package variable list handles '+kind,browserTest,async t=>{
    const {page,client,readRows,readActions}=await openDraft(t);
    const before=await readRows();
    await page.evaluate(({copyNotices,tid='toast',color='info',className='x-window',
      componentClass='Ext.window.Toast',role,ariaModal,modal,withButtons,onReturn,withError,autoClose,autoCloseDelay})=>{
      const lookup=Ext.getCmp;
      const notices=new Map();
      Ext.getCmp=id=>notices.get(id)??lookup(id);
      const entries=copyNotices?[['toast','info'],['toast-1','success'],['toast-2','success']]:[[tid,color]];
      if (withError) entries.push(['toast-2','error']);
      for (const [noticeTid,noticeColor] of entries) {
        const element=document.createElement('div');
        element.id='notice-'+noticeTid;
        element.dataset.tid=noticeTid;
        if (className) {
          element.className=className+' bg-notify-msg-color-'+noticeColor+
            ' x-layer x-window-default x-closable x-window-closable x-window-default-closable x-border-box';
        }
        if (componentClass) notices.set(element.id,{$className:componentClass,modal,autoClose,autoCloseDelay,el:{dom:element}});
        if (role) element.setAttribute('role',role);
        if (ariaModal) element.setAttribute('aria-modal','true');
        element.textContent=copyNotices?'Скопировано 2 записи':'Другое окно';
        if (withButtons) {
          for (const label of ['Да','Нет']) element.appendChild(document.createElement('button')).textContent=label;
        }
        if (onReturn) {
          const workspace=bg.app.Application.FInstance.FMainForm.Items.Workspace;
          const controller=workspace.getActiveTab().Controller;
          const showNode=controller.DoShowNode.bind(controller);
          controller.DoShowNode=async record=>{
            await showNode(record);
            if (document.querySelector('#graph')) document.body.append(element);
          };
        } else {
          document.body.append(element);
        }
      }
    },{...notice,copyNotices:kind==='copy-toasts'});
    const {structuredContent:result}=await client.callTool({name:'dock_package_variable_list',arguments:{
      operation_id:'list-after-copy',document_id:'doc',
    }});
    if (kind.startsWith('VARS-101')) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.rows,[
        {index:0,name:'Keep',display_name:'Existing',description:'First',type:'integer',is_null:false,hidden:false,readonly:true},
        {index:1,name:'Another',display_name:'Another',description:'Second',type:'string',is_null:false,hidden:false,readonly:false},
      ]);
      assert.equal(result.cleanup_complete,true);
      assert.equal(await page.locator('#graph').count(),1);
      assert.equal(await page.locator('#notice-toast-3').count(),1);
    } else if (kind==='copy-toasts') {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.rows.map(row=>row.name),before.map(row=>row.Name));
    } else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'PACKAGE_VARIABLE_UNAVAILABLE');
      assert.match(result.error.message,/stage=start reason=unexpected_dialog/);
      assert.equal(result.effect_possible,false);
    }
    if (notice.withError) assert.equal(await page.locator('#notice-toast-3').count(),1);
    assert.deepEqual(await readRows(),before);
    assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  });
}

test('VAR-05 independently reads typed values and typed NULL in a new draft', browserTest, async t => {
  const {client,readRows,readActions} = await openDraft(t);
  const expected = await readRows();
  const cases = [
    ['AreaTag','string',undefined,5,null],
    ['Count','integer',7,4,7],
    ['Maximum','integer','9223372036854775807',4,'9223372036854775807'],
    ['Zero','integer',0,4,0],
    ['Disabled','boolean',false,1,false],
    ['Enabled','boolean',true,1,true],
    ['EmptyText','string','',5,''],
    ['Scale','float',-2.5,3,-2.5],
    ['StartDate','datetime','2026-12-09T14:26:37.045',2,new Date('2026-12-09T14:26:37.045')],
    ['Unset','variant',undefined,6,null],
    ['VariantText','variant',{type:'string',value:'7'},6,'7'],
    ['VariantInteger','variant',{type:'integer',value:7},6,7],
    ['VariantFloat','variant',{type:'float',value:2.5},6,2.5],
    ['VariantBoolean','variant',{type:'boolean',value:true},6,true],
  ];
  for (const [name,type,value,DataType,DataValue] of cases) {
    const input = {operation_id:'create-'+name,document_id:'doc',name,type,
      ...(value===undefined ? {} : {value})};
    const reply = await client.callTool({name:tool,arguments:input})
      .catch(error=>assert.fail(name+' '+error.message));
    assert.equal(reply.structuredContent?.status,'SUCCEEDED',name+' '+JSON.stringify(reply.content));
    assert.deepEqual(reply.structuredContent.output,{document_id:'doc',name,type,value:value??null});
    expected.push({Name:name,DisplayName:name,DataType,DataValue,Hidden:false});
    assert.deepEqual(await readRows(),expected,name);
  }
  assert.deepEqual(await readActions(),{add:cases.length,apply:cases.length,save:0,filteredReads:0});
});

test('VARS-50 refuses CR/LF in a string value before opening the package page', browserTest, async t => {
  const {client,page,readRows,readActions,browserCalls} = await openDraft(t);
  const before = await readRows();
  const value = '  "строка"\nΩ  ';
  const update = 'dock_package_variable_update';
  for (const [index,[name,fields]] of [
    [tool,{name:'Text',type:'string',value}],
    [tool,{name:'Text',type:'variant',value:{type:'string',value}}],
    [update,{name:'Another',value:'before\rafter'}],
    [update,{name:'Another',value:{type:'string',value}}],
    [update,{names:['Keep','Another'],type:'variant',value:{type:'string',value}}],
  ].entries()) {
    const reply = await client.callTool({name,arguments:{
      operation_id:'multiline-'+index,document_id:'doc',...fields,
    }});
    const receipt = reply.structuredContent ?? JSON.parse(reply.content[0].text);
    assert.equal(receipt.error?.code,'REQUEST_REJECTED',JSON.stringify(receipt));
    assert.equal(receipt.effect_possible,false);
  }
  assert.equal(browserCalls(),0);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
  assert.deepEqual(await readRows(),before);
  assert.equal(await page.locator('#graph').count(),1);
});

for (const [type,preserve] of [['string',true],['variant',true],['string',false]]) {
  test('VARS-50 edits multiline metadata without filling the value field: '+type+' preserve='+preserve,browserTest,async t=>{
    const {page,client,readRows,readActions}=await openDraft(t);
    const value='  "строка"\nΩ  ';
    await page.evaluate(({type,preserve,value})=>{
      window.preserveMultilineDraft=preserve;
      Object.assign(window.packageRows[1],{DataType:type==='string'?5:6,DataValue:value});
    },{type,preserve,value});
    const before=await readRows();
    const {structuredContent:result}=await client.callTool({name:'dock_package_variable_update',arguments:{
      operation_id:'edit-multiline-label',document_id:'doc',name:'Another',display_name:'Новая метка',
    }});
    assert.equal(result.status,preserve?'SUCCEEDED':'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.equal(await page.evaluate(()=>window.multilineValueEdits??0),0);
    assert.deepEqual(await readRows(),preserve?[before[0],{...before[1],DisplayName:'Новая метка'}]:before);
    assert.deepEqual(await readActions(),{add:0,apply:preserve?1:0,save:0,filteredReads:0});
  });
}

test('VAR-05 checks input, native write access and saved package path before Add', browserTest, async t => {
  const saved = '/user/Personal.lgp';
  const {page,client,readRows,readActions} = await openDraft(t,{path:saved});
  const before = await readRows();
  for (const [i,args] of [
    {name:'Область'},
    {type:'unknown'}, {type:'integer',value:7.5}, {type:'integer',value:'9223372036854775808'},
    {type:'boolean',value:'false'}, {type:'datetime',value:'2026-02-31T12:00:00'},
    {type:'variant',value:{type:'string',value:false}},
  ].entries()) {
    const invalid = await client.callTool({name:tool,arguments:{...request.arguments,...args,operation_id:'invalid-'+i}})
      .catch(error=>({isError:true,content:[{text:error.message}]}));
    assert.equal(invalid.isError,true,JSON.stringify(invalid.content));
  }

  for (const [field,value,issue] of [
    ['ReadOnly',true,'read-only'], ['PackageFileName','/user/Other.lgp','foreign-path'],
    ['UserName','other','foreign-account'], ['disableAdd',true,'disabled-add'],
  ]) {
    await page.evaluate(([field,value])=>{
      const target = field==='UserName' ? window.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection
        : field==='disableAdd' ? window : window.packageVariableOwner;
      target[field] = value;
    },[field,value]);
    const refused = await client.callTool({name:tool,arguments:{...request.arguments,operation_id:issue}});
    assert.equal(refused.structuredContent?.status,'NOT_APPLIED',issue);
    assert.equal(refused.structuredContent?.effect_possible,false,issue);
    await page.evaluate(([field,saved])=>{
      const target = field==='UserName' ? window.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection
        : field==='disableAdd' ? window : window.packageVariableOwner;
      target[field] = ({ReadOnly:false,PackageFileName:saved,UserName:'worker',disableAdd:false})[field];
    },[field,saved]);
  }
  assert.deepEqual(await readRows(),before);
  assert.deepEqual(await readActions(),{add:0,apply:0,save:0,filteredReads:0});
});

for (const [fault,clicks] of [['duplicateTypePicker',0],['mismatchTypePicker',1]]) {
  test('VAR-05 cancels the draft without Apply on '+fault,browserTest,async t=>{
    const {page,client,readRows,readActions} = await openDraft(t);
    const before = await readRows();
    await page.evaluate(key=>{window[key]=true;},fault);
    const refused = await client.callTool(request);
    assert.equal(refused.structuredContent?.status,'NOT_APPLIED');
    assert.equal(refused.structuredContent.cleanup_complete,true);
    assert.deepEqual(await readRows(),before);
    assert.equal(await page.locator('#graph').count(),1);
    assert.equal(await page.evaluate(()=>window.packageTypePickerClicks??0),clicks);
    assert.deepEqual(await readActions(),{add:1,apply:0,save:0,filteredReads:0});
  });
}
