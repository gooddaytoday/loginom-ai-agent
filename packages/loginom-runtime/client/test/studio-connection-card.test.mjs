import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright-core';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {readLocalDiagnosticReport} from '../lib/local-diagnostics.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {scriptGraphFixture} from './support/workspace-ui-fixture.mjs';

const origin = 'https://studio.example.invalid';
const workflow = {
  workflow_id:'flow', prefix:'tab1', tab_tid:'tab1',
  navigation_path:[{tid:'package',label:'Package'},{tid:'tab1;cnrNaviMode;b.s_module',label:'Module'},{tid:'flow',label:'Сценарий'}],
};
const request = {
  operation_id:'connection-op', document_id:'doc', workflow_id:'flow',
};
const metadata = readOnly => ({
  workspaceReady:true, sessionId:'session', workflowRef:workflow,
  workspacePreparation:{
    operation_id:'prepare',
    state:{
      status:'READY', document_id:'doc', workflow_ref:workflow, loginom_account:'fixture',
      target:{loginom_build:'7.4.2'}, package_ref:{read_only:readOnly},
    },
  },
});

test('CONN-01 rejects blank or invalid SQLite database IDs before any browser call', async () => {
  const op = findStudioOp('dock_connection_card');
  assert.ok(op?.enabled({userProfile:true}), 'Studio profile has no connection-card operation');
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'},
    execute:() => assert.fail('An invalid SQLite database reached the browser'),
  });
  for (const database of ['  ','cache /tenant','cache/tenant?mode=ro','cache\\tenant','cache/tenant-name']) {
    await assert.rejects(runtime.runStudioOp(op, {
      ...request, action:'create', label:'Cache', mode:'memory', database,
    }), /nonblank SQLite database/u);
  }
});

const sqliteId='10000000-0000-4000-8000-000000000001';
const restId='10000000-0000-4000-8000-000000000002';
const newId='10000000-0000-4000-8000-000000000003';
const xsdId='10000000-0000-4000-8000-000000000004';
const sqliteIcon='bg-vendor-icon-sqliteunidacdbconnection';
const restIcon='bg-vendor-icon-restclientconnection';
const xsdIcon='bg-vendor-icon-xsdschemaset';
const secret='fixture confidential data';

function fixture({readOnly=false,initial=[],incomplete=false,otherScenario=false,failedConnect=false,
  wrongSource=false,loseReply=false,neighbor=false,existingLink=false,connectionsError,memoryFailure,
  sqliteWarning=false,delayedTitle=false,decimalSeparator=',',sqliteError=false,journal=0,foreignDeletion=false,displayHidden=false,loseApplyReply=false,onRecord,
  comboOpenDelay=0,foreignComboPicker,sqlitePolicy=false,sqlitePolicyError,sqlitePolicyAfterOk,
  sqliteActivationPrompt=false,sqlitePromptMismatch,sqliteFinishTransition=false,sqlitePasswordEnabledOnReopen=false,
  sqliteFinishOnGuid,sqliteStickyLoginPrompt=false,sqliteLoginPromptEnabledWithoutEncryption=false,
  collapsedPalette=false,unpaintedPalette=false,staleCheckboxPaint=false,checkboxError=false,
  slowWizard=false,applyFailure,idlessPaletteRow=false,delayedPaletteLayout=false,paletteRowTimeout=false,
  labelOnlyPalette=false,activeVendors=false,sectionCollapseDirection,accordionCollapseDirection,
  nativeReferenceSource,restReadbackMismatch,restFillError=false,
  xsdExternalReference=false,xsdReadbackMismatch=false,xsdTestMismatch=false,xsdBrowser,createdXsdIcon=xsdIcon,
  xsdMask,xsdPickerFailure,xsdTestTitle='Loginom 7.4.2',packageFileName,xsdFileName}={}) {
  let clock=Date.now(), navigatorOpen=false, selected, paletteRecord, wizard, draft, groupOpen=false, paletteOpen=false, menuOpen=false;
  let errorVisible=false, sqlitePromptOpen=false, promptDatabase, promptHeading;
  let pickerOpen=false, pickerCancelled=false, pickedPath='', xsdTestOpen=false, fixtureFile;
  let browserCalls=0;
  let pendingTitle;
  const scheduleTitle=title=>{
    pendingTitle={draft,title,readyAt:clock+850};
  };
  const scheduleAutoTitle=()=>{
    if (delayedTitle && draft.cbxConnectionTitleMode===0) {
      scheduleTitle(draft.path || 'SQLite');
    }
  };
  let maskUntil=0, commitUntil=0, labelCommitted=false;
  const failsApply=reason=>labelCommitted && applyFailure===reason;
  const gestures=[];
  const schemaPath='/fixture/inputs/test-schema.xsd';
  let connectionHeaderClicks=0;
  const pkg={ReadOnly:readOnly,PackageFileName:packageFileName}, module={ParentNode:pkg}, connections={ParentNode:module};
  const scenario={ParentNode:module};
  Object.assign(module,{FConnectionsNode:connections,FWorkflowNode:scenario});
  const controller={Node:{data:{}},FController:null};
  let activeController=controller;
  const connection={Connected:true,Session:{},FRemoteSession:{},FSession:{},UserName:'fixture'};
  const elements=[], components=new Map();
  function find(candidates,selector) {
    if (selector.startsWith('#')) return candidates.filter(e=>e.id===selector.slice(1));
    if (selector==='input') return candidates.filter(e=>e.input);
    if (selector==='[data-recordid]') return candidates.filter(e=>e.record);
    if (selector==='.x-boundlist-item') return candidates.filter(e=>e.classes.includes('x-boundlist-item'));
    if (selector.startsWith('.x-window')) return candidates.filter(e=>e.classes.includes('x-window'));
    if (selector.startsWith('.x-mask') || selector.startsWith('.bg-mask-message')) return candidates.filter(e=>selector.split(',').some(cls=>e.classes.includes(cls.slice(1))));
    const filters=[...selector.matchAll(/\[data-tid([\^*\$]?=)("(?:[^"\\]|\\.)*")\]/g)];
    if (!filters.length) return [];
    return candidates.filter(e=>filters.every(([,op,encoded])=>{
      const value=JSON.parse(encoded);
      if (op==='=') return e.tid===value;
      if (op==='^=') return e.tid?.startsWith(value);
      if (op==='$=') return e.tid?.endsWith(value);
      return e.tid?.includes(value);
    }));
  }
  function element(tid,{parent,when=()=>true,caption='',click,classes=[],hidden=false}={}) {
    const node={
      tid, id:'element'+elements.length, caption, parent, parentElement:parent, click, classes,
      get textContent(){return this.caption;},
      get innerText(){return this.caption;},
      get isConnected(){return when();},
      checkVisibility:()=>when() && !hidden,
      getBoundingClientRect:()=>({width:hidden?0:100,height:hidden?0:30}),
      classList:{contains:cls=>classes.includes(cls)},
      matches(selector){
        const [required,...excluded]=selector.split(':not(');
        return classes.includes(required.slice(1)) && excluded.every(value=>!classes.includes(value.slice(1,-1)));
      },
      getAttribute:name=>name==='data-tid'?tid:null,
      contains(other){
        for (let cursor=other;cursor;cursor=cursor.parent) if (cursor===node) return true;
        return false;
      },
      querySelectorAll(selector){return find(elements.filter(e=>e!==node&&node.contains(e)&&e.isConnected),selector);},
      querySelector(selector){
        return selector==='input'?elements.find(e=>e.parent===node&&e.input):this.querySelectorAll(selector)[0];
      },
      closest(selector){
        if (selector==='[data-recordid]') return node.record?node:node.parent;
        return null;
      },
    };
    elements.push(node);
    return node;
  }
  const doc={
    querySelectorAll:selector=>find(elements.filter(e=>e.isConnected),selector),
    querySelector:selector=>doc.querySelectorAll(selector)[0],
  };
  function bind(node,fields={}) {
    const component={el:{dom:node},disabled:false,...fields};
    components.set(node.id,component);
    return component;
  }
  function open(node,view) {
    controller.Node.data.node=node;
    controller.FController=view;
  }
  const at=node=>()=>controller.Node.data.node===node;
  const tab=element('tab1',{classes:['x-tab-active']});
  const canvas=element('tab1;ModelForm;cmpDiagram',{when:at(scenario)});
  const modelRoot=element('tab1;ModelForm',{when:at(scenario)});
  const drawings=new Map();
  const nodes=[], links=[];
  class ReferenceNodeComponent {
    constructor(source) {
      this.Engine=Promise.resolve({ReferencedNode:Promise.resolve(source)});
    }
  }
  const graph={
    container:canvas,view:{getState:cell=>({shape:{node:drawings.get(cell)}})},
    isCellMovable:()=>true,
    moveCells([cell],dx,dy){cell.geometry.x+=dx;cell.geometry.y+=dy;gestures.push('move reference');},
  };
  const modelView={FDiagram:{FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph}};
  function node(id,source) {
    const FCell={geometry:{x:64,y:64,width:80,height:42}};
    const added={FGuid:id,FCell,FLabel:{FRawValue:id},FIconCls:'fixture',data:{SourceNode:source}};
    nodes.push(added);
    if (source) {
      const port={FCell:{parent:FCell},FType:1,FSubType:6,FPortIndex:0};
      added.FPorts=[{FCollection:[port]}];
      drawings.set(port.FCell,element('tab1;Graph;reference;Output_Connection-0',{parent:canvas}));
    }
    return added;
  }
  if (neighbor) {
    const first=node('neighbor');
    if (existingLink) {
      const second=node('another-neighbor');
      second.FCell.geometry.x=320;
      links.push({FGuid:'old-edge',FSourcePort:{parent:first,FPortIndex:0},FTargetPort:{parent:second,FPortIndex:0}});
    }
  }

  const moduleRoot=element('tab1;ListViewForm',{when:at(module)});
  class ListViewForm { FView={el:{dom:moduleRoot}}; }
  const moduleView=new ListViewForm();
  const crumb=element(workflow.navigation_path[1].tid,{hidden:true,
    when:()=>at(scenario)()||at(connections)(),click:()=>open(module,moduleView)});
  bind(crumb,{_node:{data:{node:module}}});
  element('MF;cntMain;tlbMainToolbar;btnNavigator',{click:()=>{navigatorOpen=true;}});
  const navigatorTree=element('MF;MapTreeForm;tree',{when:()=>navigatorOpen});
  const moduleRow=element('MF;MapTreeForm;colNavigation_module;TreeText',{
    parent:navigatorTree,when:()=>navigatorOpen,click:()=>open(module,moduleView),
  });
  bind(navigatorTree,{findItemByChild:()=>moduleRow,getRecord:()=>({data:{node:module}})});
  element('tab1;ListViewForm;cntTile;ListView;headercontainer;title_scenario',{
    parent:moduleRoot,when:at(module),caption:'Сценарий',click:()=>open(scenario,modelView),
  });

  const cards=[];
  const listRoot=element('tab1;ConnectionsViewWizard',{when:at(connections)});
  class ConnectionsViewWizard {
    FView={el:{dom:listRoot}};
    Store={getRange:()=>cards,getCount:()=>cards.length+Number(incomplete),isLoading:()=>false};
    ListView={getNode:record=>record.row,getRecord:row=>row.record};
    FCustomItems={};
  }
  const listView=new ConnectionsViewWizard();
  const dialog=element('msgbox',{when:()=>errorVisible,classes:['x-window']});
  const message=element(null,{parent:dialog,when:()=>errorVisible,
    caption:connectionsError==='foreign'?'Ошибка фоновой операции.':'При переходе на "Module.Подключения" возникла ошибка.'});
  const errorDetail=element(null,{parent:dialog,when:()=>errorVisible});
  Object.defineProperty(dialog,'textContent',{get:()=>message.caption+' '+errorDetail.caption});
  element('msgbox;p.h;p.t',{parent:dialog,when:()=>errorVisible,caption:'Loginom 7.4.2'});
  const ok=bind(element('msgbox;tlb;ok',{parent:dialog,when:()=>errorVisible,caption:'OK',click:()=>{
    errorVisible=false;
    gestures.push(errorDetail.caption?'close SQLite error':'close connections error');
    if (sqlitePolicyAfterOk==='changed' && errorDetail.caption===sqlitePolicyError) draft.BusyTimeout++;
  }}));
  const errorBox=bind(dialog,{cfg:{},msg:{el:{dom:message}},msgButtons:{ok}});
  const showSqliteError=(heading,detail)=>{
    message.caption=heading;
    errorDetail.caption=detail;
    errorBox.cfg={title:'Loginom 7.4.2'};
    errorVisible=true;
  };
  let policyRejections=0;
  const rejectAfterDisabling=(button,heading)=>{
    if (!sqlitePolicyError || !selected.settings?.UseEncryption || draft.UseEncryption) return false;
    if (policyRejections++ && sqlitePolicyAfterOk!=='rejected-again') return false;
    gestures.push('reject '+button);
    showSqliteError(heading,sqlitePolicyError);
    return true;
  };
  let confirmAction;
  const prompt=element('msgbox-1',{when:()=>!!confirmAction,classes:['x-window']});
  const promptText=element(null,{parent:prompt,when:()=>prompt.isConnected});
  const yes=element('msgbox-1;tlb;yes',{parent:prompt,when:()=>prompt.isConnected,click:()=>{
    const accept=confirmAction;
    confirmAction=null;
    accept();
  }});
  const msg=bind(prompt,{msg:{el:{dom:promptText}},msgButtons:{yes:bind(yes)}});
  function confirm(title,text,caption,accept) {
    msg.cfg={title};
    promptText.caption=text;
    yes.caption=caption;
    confirmAction=accept;
  }
  let attempts=0;
  element('tab1;ListViewForm;cntTile;ListView;headercontainer;title_connections',{
    parent:moduleRoot,when:at(module),caption:'Подключения',click:()=>{
      if (connectionsError && attempts++===0) {
        errorVisible=true;
        if (connectionsError!=='stale') errorBox.cfg={};
      } else open(connections,listView);
    },
  });
  const group='tab1;ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль';
  let accordionOpen=!collapsedPalette, palettePainted=!unpaintedPalette, vendorsOpen=activeVendors;
  let accordionCollapsed=true, sectionCollapsed=true;
  let paletteOpenedAt;
  const layoutReady=ms=>!delayedPaletteLayout || clock>=paletteOpenedAt+ms;
  const treeElement=element(collapsedPalette?'alternate-tree':'tab1;ModelForm;pnlConnections;tree',{
    parent:modelRoot,when:()=>at(scenario)()&&accordionOpen&&paletteOpen,
  });
  treeElement.getBoundingClientRect=()=>layoutReady(160)?{width:100,height:30}:{width:0,height:0};
  const groupRecord={
    data:{text:'Текущий модуль'},
    isExpanded:()=>groupOpen, expand:()=>{groupOpen=true;}, collapse:()=>{groupOpen=false;},
  };
  const otherGroup={data:{text:'Другой модуль'}};
  const otherRow={data:{text:'Cache'},parentNode:otherGroup};
  const treeRoot={data:{get loaded(){return layoutReady(240);},get expanded(){return layoutReady(320);}},
    get childNodes(){return layoutReady(400)?[groupRecord,otherGroup]:[];},isExpanded:()=>true,cascadeBy:visit=>{
    visit(treeRoot);
    visit(groupRecord);
    cards.forEach(card=>visit(card.leaf.record));
    visit(otherGroup);
    visit(otherRow);
  }};
  groupRecord.parentNode=treeRoot;
  const tree=bind(treeElement,{
    findItemByChild:e=>e.parent,getRecord:e=>e.record,
    getSelectionModel:()=>({getSelection:()=>paletteRecord?[paletteRecord]:[]}),
    getStore:()=>({getRoot:()=>treeRoot}),
    getView:()=>tree, getNode:record=>palettePainted&&!paletteRowTimeout?record.card?.leaf:null,
    refresh:()=>{
      assert.ok(treeElement.isConnected && groupOpen && layoutReady(400));
      palettePainted=true;
      gestures.push('refresh palette');
    },
  });
  const openPalette=()=>{
    paletteOpen=true;
    sectionCollapsed=sectionCollapseDirection??true;
    vendorsOpen=false;
    if (paletteRowTimeout) clock+=29_800;
    paletteOpenedAt=clock;
  };
  modelView.Items={
    pnlConnections:tree,
    pnlVendorsAccordeon:{
      get collapsed(){return accordionOpen?false:accordionCollapsed;},
      expand:()=>{accordionOpen=true;},
      collapse:()=>{accordionOpen=false;accordionCollapsed=accordionCollapseDirection??true;},
    },
    pnlConnectionsContainer:{
      get collapsed(){return paletteOpen?false:sectionCollapsed;},
      expand:()=>{if (!labelOnlyPalette) openPalette();}, collapse:()=>{paletteOpen=false;},
    },
    ...(activeVendors?{pnlVendorsContainer:{
      get collapsed(){return vendorsOpen?false:sectionCollapseDirection??true;},
      expand:()=>{},
    }}:{}),
  };
  element('tab1;ModelForm;pnlConnectionsContainer;p.h;p.t',{
    parent:modelRoot,when:()=>at(scenario)()&&accordionOpen,click:()=>{connectionHeaderClicks++;openPalette();},
  });
  if (activeVendors) element('tab1;ModelForm;pnlVendorsContainer;p.h;p.t',{
    parent:modelRoot,
    when:()=>at(scenario)()&&accordionOpen&&(!paletteRowTimeout||!paletteOpen||clock>=paletteOpenedAt+400),
    click:()=>{gestures.push('restore vendors');vendorsOpen=true;paletteOpen=false;},
  });
  const renderedGroup=collapsedPalette?'tree;custom-group':group;
  element(renderedGroup+';TreeText',{parent:treeElement,when:()=>treeElement.isConnected&&palettePainted});
  element(renderedGroup+';TreeExpander',{
    parent:treeElement,when:()=>treeElement.isConnected&&palettePainted,click:()=>{groupOpen=true;},
  });
  bind(element('mn;mniAddConnectionReferenceNode',{when:()=>at(scenario)()&&menuOpen,click:()=>{
    menuOpen=false;
    gestures.push('add reference');
    const card=paletteRecord.card;
    const source=card.id;
    const added=node('reference',wrongSource?newId:source);
    if (nativeReferenceSource) {
      added.data={Component:Promise.resolve(new ReferenceNodeComponent(nativeReferenceSource(card,cards)))};
      added.GetData=()=>added.data;
    } else if (collapsedPalette) {
      delete added.data.SourceNode;
      added.GetData=()=>({SourceNode:Promise.resolve(card.data.Data)});
    }
    if (card.data.IconCls===restIcon) added.FLabel.FRawValue=card.data.Title;
  }}));

  function card({id=sqliteId,label='Cache',IconCls=sqliteIcon,value='old_db',memory=true,status=2,paletteData}={}) {
    const Data={Guid:Promise.resolve(id),Password:secret,headers:{Authorization:secret}};
    const record={id,data:{Title:label,IconCls,ConnectionPath:value,ConnectionStatus:status,Data,Deletable:true},memory};
    const row=element('row:'+id,{parent:listRoot,when:()=>at(connections)()&&cards.includes(record),click:()=>{selected=record;}});
    row.record=record;
    row.matches=selector=>selector===(record.data.ConnectionStatus===1?'.bg-icon-connection_on':'.bg-icon-connection_off');
    record.row=row;
    const leaf=element(null,{parent:treeElement,when:()=>treeElement.isConnected&&palettePainted&&groupOpen&&cards.includes(record)});
    record.leaf=leaf;
    leaf.record={parentNode:groupRecord,card:record,data:paletteData??(labelOnlyPalette?{text:label}:{node:{Guid:id}})};
    leaf.click=button=>{
      paletteRecord=leaf.record;
      if (button==='right') menuOpen=true;
    };
    const text=element(renderedGroup+'>'+id+';TreeText',{parent:leaf,when:()=>leaf.isConnected,caption:label,click:leaf.click});
    if (idlessPaletteRow) leaf.id=text.id='';
    cards.push(record);
  }
  initial.forEach(card);
  element('tab1;ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>SQLite;TreeText',{
    parent:listRoot,when:at(connections),click:()=>{gestures.push('create card');card({id:newId,label:'SQLite',value:'',memory:false,status:0});},
  });
  element('tab1;ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>REST-сервис;TreeText',{
    parent:listRoot,when:at(connections),click:()=>{gestures.push('create REST');card({id:newId,label:'REST',IconCls:restIcon,value:'',status:0});},
  });
  element('tab1;ConnectionsViewWizard;pnlConnectionsTree;headercontainer;text_Источники_данных>Файлы>Набор_XSD-схем;TreeText',{
    parent:listRoot,when:at(connections),caption:'Набор XSD-схем',click:()=>{
      gestures.push('create XSD');
      card({id:newId,label:'XSD',IconCls:createdXsdIcon,value:'',status:0});
    },
  });
  const toolbar=(name,click,caption)=>bind(element('tab1;ConnectionsViewWizard;tbrActions;'+name,{
    parent:listRoot,when:at(connections),click,caption,
  }));
  listView.FCustomItems.btnDeleteConnection=toolbar('btnDeleteConnection',()=>{
    const removed=selected;
    gestures.push('open delete');
    confirm(foreignDeletion?'Другой запрос':'Удаление подключения',
      'Действительно удалить подключение '+removed.data.Title+'?','Удалить',()=>{
        gestures.push('delete card');
        cards.splice(cards.indexOf(removed),1);
        selected=null;
      });
  });
  listView.FCustomItems.btnConnect=toolbar('btnConnect',()=>{
    gestures.push('toggle');
    if (failedConnect) throw Error(secret);
    if (sqliteActivationPrompt && selected.settings?.UseEncryption && selected.data.ConnectionStatus!==1)
      return openPasswordPrompt(selected.data.ConnectionPath,'Подключение к БД');
    selected.data.ConnectionStatus=selected.data.ConnectionStatus===1?2:1;
  });
  listView.FCustomItems.btnConfigConnection=toolbar('btnConfigConnection',()=>{
    const cardNode={ParentNode:connections,FConnectionNode:selected.data.Data};
    wizard={ParentNode:cardNode};
    draft={cbxConnectionTitleMode:1,PragmaJournalMode:journal,PragmaCacheSize:-32,BusyTimeout:31,fldDescription:'',...selected.settings,label:selected.data.Title,path:selected.data.ConnectionPath,memory:selected.memory};
    if (selected.data.IconCls===restIcon) {
      draft.method='GET';
      draft.url=selected.restUrl??'';
      draft.auth=selected.restAuth??'Не требуется';
      if (draft.url && restReadbackMismatch==='label') draft.label+=' (changed)';
      gestures.push('open REST settings');
    }
    if (selected.data.IconCls===createdXsdIcon) {
      draft.schemas=selected.schemas?.slice()??[];
      gestures.push('open XSD settings');
    }
    if (slowWizard) maskUntil=clock+80;
    open(wizard,{FModelNode:selected.data.Data,FView:{el:{dom:wizardRoot}}});
  });

  const wizardRoot=element('tab1;WizardModelConnectionForm',{when:()=>wizard&&at(wizard)()&&!!controller.FController});
  element(null,{when:()=>wizardRoot.isConnected && clock<maskUntil,classes:['x-mask']});
  const setting=(suffix,click)=>element('tab1;WizardModelConnectionForm;'+suffix,{
    parent:wizardRoot,when:()=>wizardRoot.isConnected,click,
  });
  const schemas=setting('grdFiles;tbl');
  bind(schemas,{
    getColumnManager:()=>({getColumns:()=>[{text:'Имя файла',dataIndex:'FileName'}]}),
    getStore:()=>({getRange:()=>draft.schemas.map(FileName=>({data:{FileName}})),getCount:()=>draft.schemas.length}),
  });
  const setPickerOpen=open=>{
    pickerOpen=open;
    if (['wizard','wizard-plus-foreign','wizard-x-mask-msg','native-modal'].includes(xsdMask)) {
      if (open) wizardRoot.classes.push(xsdMask==='wizard-x-mask-msg'?'x-mask-msg':'bg-mask-message');
      else wizardRoot.classes.pop();
    }
  };
  setting('pedDatabasePath;ValueControl;trg_picker',()=>{setPickerOpen(true);gestures.push('pick database');});
  setting('fldLabel;trg_trgReturnDefaultConnectionTitle',()=>{
    if (delayedTitle) scheduleTitle('SQLite');
    else draft.label='SQLite';
    gestures.push('refresh title');
  });
  bind(setting('btnAdd',()=>{setPickerOpen(true);gestures.push('pick schema');}));
  const modalBody=element('MF');
  doc.body=modalBody;
  const modalMask=element(null,{parent:modalBody,when:()=>xsdTestOpen || (pickerOpen && xsdMask==='native-modal'),classes:['x-mask']});
  element(null,{when:()=>pickerOpen && ['foreign','wizard-plus-foreign'].includes(xsdMask),classes:['bg-mask-message']});
  element('other;OpenDialogForm',{when:()=>pickerOpen && xsdMask==='other-window',classes:['x-window']});
  const picker=element('OpenDialogForm',{parent:modalBody,when:()=>pickerOpen,classes:['x-window']});
  const windowManager={
    mask:{dom:xsdPickerFailure==='foreign-backdrop'?null:modalMask},
    getActive:()=>sqlitePromptOpen && sqlitePromptMismatch!=='inactive'?dbPromptComponent:pickerOpen?pickerComponent:null,
  };
  const pickerComponent=bind(picker,{$className:'bg.filedialog.view.OpenDialogForm',modal:true,zIndexManager:windowManager});
  const promptTid='DBLoginPromptForm';
  const dbPrompt=element(promptTid,{parent:modalBody,when:()=>sqlitePromptOpen,classes:['x-window']});
  const dbPromptComponent=bind(dbPrompt,{
    $className:sqlitePromptMismatch==='class'?'Other':'bg.app.view.DBLoginPromptForm',
    modal:sqlitePromptMismatch!=='modeless',title:'Подключение к БД',
    zIndexManager:sqlitePromptMismatch==='manager'?{}:windowManager,
  });
  const promptField=(name,fields,caption,click)=>bind(element(promptTid+';'+name,{
    parent:dbPrompt,when:()=>sqlitePromptOpen,caption,click,
  }),fields);
  promptField('edtDatabaseTag',{readOnly:sqlitePromptMismatch!=='tag'});
  promptField('edtDatabasePath',{readOnly:sqlitePromptMismatch!=='editable-path',
    getValue:()=>sqlitePromptMismatch==='path'?'anotherDB':promptDatabase});
  promptField('edtLogin',{disabled:sqlitePromptMismatch!=='login',getValue:()=>sqlitePromptMismatch==='user'?'other':''});
  promptField('edtPassword',{readOnly:sqlitePromptMismatch==='password',inputType:'password',
    getValue:()=>assert.fail('Read the password prompt value')});
  promptField('btnApply',{disabled:sqlitePromptMismatch==='apply'},'Подключиться',()=>assert.fail('Submitted password prompt'));
  promptField('btnCancel',{},sqlitePromptMismatch==='cancel'?'Закрыть':'Отмена',()=>{
    sqlitePromptOpen=false;
    gestures.push('cancel password prompt');
    showSqliteError(promptHeading,'Подключение прервано');
  });
  element(null,{when:()=>sqlitePromptOpen && sqlitePromptMismatch==='mask',classes:['x-mask-msg']});
  function openPasswordPrompt(database,heading) {
    promptDatabase=database;
    promptHeading=heading;
    sqlitePromptOpen=true;
    gestures.push('password prompt');
  }
  const filename=element('OpenDialogForm;edtFileName',{parent:picker,when:()=>pickerOpen});
  const filenameInput=element(null,{parent:filename,when:()=>pickerOpen});
  filenameInput.input=true;
  filenameInput.type='text';
  filenameInput.fill=value=>{
    if (xsdPickerFailure!=='blank-input') pickedPath=value;
  };
  Object.defineProperty(filenameInput,'value',{get:()=>pickedPath});
  bind(filename,{inputEl:{dom:filenameInput},getValue:()=>xsdPickerFailure==='native-value'?'':pickedPath});
  bind(element('OpenDialogForm;btnCancel',{parent:picker,when:()=>pickerOpen,caption:'Отмена',click:()=>{
    pickerCancelled=true;
    setPickerOpen(false);
    gestures.push('cancel schema picker');
  }}));
  const pickerOpenButton=element('OpenDialogForm;btnOpen',{parent:picker,when:()=>pickerOpen,click:()=>{
    if (!draft.schemas) {
      draft.path=pickedPath;
      setPickerOpen(false);
      return;
    }
    draft.schemas.push(xsdPickerFailure==='wrong-row'?'other.xsd':xsdFileName??pickedPath);
    setPickerOpen(false);
    gestures.push('add schema');
    if (xsdPickerFailure==='open-closed-reply') throw Error('button reply lost');
  }});
  Object.defineProperty(bind(pickerOpenButton),'disabled',{get:()=>xsdMask==='native-modal' && pickedPath===''});
  const testBox=element('msgbox',{when:()=>xsdTestOpen,classes:['x-window']});
  const testText=element(null,{parent:testBox,when:()=>xsdTestOpen,
    caption:xsdTestMismatch?'Cannot test '+schemaPath:'Тестирование соединения прошло успешно'});
  const testOk=bind(element('msgbox;tlb;ok',{parent:testBox,when:()=>xsdTestOpen,caption:'OK',click:()=>{
    xsdTestOpen=false;
    globals.Ext.Msg=msg;
  }}));
  const testMessage=bind(testBox,{msg:{el:{dom:testText}},msgButtons:{ok:testOk}});
  listView.FCustomItems.test=toolbar('test',async()=>{
    assert.equal(selected.data.IconCls,createdXsdIcon);
    assert.deepEqual(selected.schemas,[xsdFileName??schemaPath]);
    assert.ok(xsdBrowser?await xsdBrowser.evaluate(()=>globalThis.schemaOpen):fixtureFile);
    gestures.push('local schema test');
    selected.data.ConnectionStatus=2;
    globals.Ext.Msg=testMessage;
    testMessage.cfg={title:xsdTestTitle};
    xsdTestOpen=true;
  },'Тестировать');
  const mode=setting('pedInMemoryDB;ValueControl',()=>{});
  mode.classList.contains=cls=>cls==='x-form-cb-checked' && draft.memory && !staleCheckboxPaint;
  const checkbox=element(mode.tid+';InputEl',{parent:mode,when:()=>mode.isConnected});
  const display=element(mode.tid+';DisplayEl',{parent:mode,when:()=>mode.isConnected,hidden:displayHidden,click:()=>{
    if (checkboxError) throw Error(secret);
    assert.ok(clock>=maskUntil);
    if (memoryFailure!=='ignored') draft.memory=!draft.memory;
    if (slowWizard) maskUntil=clock+160;
    gestures.push('toggle memory');
  }});
  display.matches=selector=>selector==='.x-form-checkbox';
  checkbox.input=true;
  checkbox.matches=selector=>selector.split(',').includes('input.x-form-checkbox');
  checkbox.click=display.click;
  const checkboxComponent=bind(mode,{inputEl:{dom:checkbox},displayEl:{dom:display},
    getValue:()=>!failsApply('mode') && draft.memory});
  Object.defineProperty(checkboxComponent,'checked',{get:()=>draft.memory});
  for (const [suffix,key] of [['pedDatabasePath;ValueControl','path'],['fldLabel','label'],
    ['pedURL;ValueControl','url'],['pedVerb;ValueControl','method'],['txtAuth','auth']]) {
    const parent=setting(suffix), input=element(null,{parent,when:()=>parent.isConnected});
    let committed, focused=false;
    bind(parent,{inputEl:{dom:input},getValue:()=>{
      if (failsApply(key) || (clock<commitUntil && committed!==undefined)) return committed;
      if (key==='label') labelCommitted=true;
      return draft[key];
    }});
    input.input=true;
    input.focus=()=>{focused=true;};
    input.fill=value=>{
      if (key==='url' && restFillError) throw Error('Cannot fill '+value);
      assert.ok(clock>=maskUntil && clock>=commitUntil);
      committed=draft[key];
      draft[key]=value;
      input.focus();
      gestures.push('fill '+key);
    };
    input.press=button=>{
      if (key==='path' && focused && button==='Tab') scheduleAutoTitle();
      focused=false;
      if (key==='path' && memoryFailure==='reset-on-blur') draft.memory=false;
      if (slowWizard) {
        maskUntil=clock+80;
        commitUntil=clock+240;
      }
    };
    Object.defineProperties(input,{
      value:{get:()=>draft[key]},
      disabled:{get:()=>key==='path' && (failsApply('editable') || (draft.memory && memoryFailure==='path-disabled'))},
    });
  }
  const sqliteField=name=>setting(name.startsWith('fld')||name.startsWith('cbx')?name:'ped'+name+';ValueControl');
  bind(sqliteField('WithoutClient'),{disabled:true,getValue:()=>false});
  bind(sqliteField('Login'),{disabled:true,getValue:()=>''});
  const password=bind(sqliteField('Password'),{
    getValue:()=>assert.fail('Read the SQLite password'),
    getRawValue:()=>assert.fail('Read the raw SQLite password'),
  });
  Object.defineProperty(password,'disabled',{get:()=>!draft.UseEncryption || !!draft.LoginPrompt
    && !(sqlitePasswordEnabledOnReopen && selected.settings?.UseEncryption && selected.settings?.LoginPrompt)});
  for (const name of ['UseEncryption','LoginPrompt','fldDescription','PragmaCacheSize','BusyTimeout','CreateDBIfNotExists','NoCaseAsUnicode',
    'LowUpUnicode','SystemTables','QuotedObjectNames','ClearPoolOnDeactivate','SingleConnectionMode']) {
    const parent=sqliteField(name);
    const input=element(null,{parent,when:()=>parent.isConnected,click:()=>{
      draft[name]=!draft[name];
      if (name==='UseEncryption' && !sqliteStickyLoginPrompt) draft.LoginPrompt=sqlitePolicy && draft.UseEncryption;
      if (['UseEncryption','LoginPrompt'].includes(name)) gestures.push('toggle '+name);
    }});
    input.fill=value=>{
      if (name==='fldDescription') draft[name]=value;
      else {
        gestures.push('number '+value);
        draft[name]=Math.round(parseFloat(value.replace(decimalSeparator,'.')||'0'));
      }
    };
    const cmp=bind(parent,{decimalSeparator,inputEl:{dom:input},displayEl:{dom:input},getValue:()=>draft[name]??false});
    if (name==='LoginPrompt') Object.defineProperty(cmp,'disabled',{
      get:()=>sqlitePolicy || (!draft.UseEncryption && !sqliteLoginPromptEnabledWithoutEncryption),
    });
    if (name==='ClearPoolOnDeactivate') Object.defineProperty(cmp,'disabled',{get:()=>draft.SingleConnectionMode});
  }
  for (const [name,labels] of Object.entries({
    cbxConnectionTitleMode:['Автоматическая метка','Пользовательская метка'],
    PragmaSynchronous:['По умолчанию','Отключена','Нормальный','Полная','Экстра'],
    PragmaJournalMode:['По умолчанию','Удаление файла','Очистка содержимого','Обнуление заголовка','Хранение в памяти','Упреждающая запись'],
    PragmaTempStore:['По умолчанию','Файловая система','Оперативная память'],
    LikeMode:['Без учёта регистра ASCII символов','С учётом регистра','Без учёта регистра'],
  })) {
    const items=labels.map(label=>({get:()=>label}));
    const store={getCount:()=>items.length,getData:()=>({items}),isLoaded:()=>true};
    const parent=sqliteField(name);
    const input=element(null,{parent,when:()=>parent.isConnected});
    let openingDraft, opensAt;
    const expanded=()=>parent.isConnected && openingDraft===draft && clock>=opensAt;
    element(parent.tid+';trg_picker',{parent,when:()=>parent.isConnected,click:()=>{
      gestures.push('combo open '+name);
      openingDraft=draft;
      opensAt=clock+comboOpenDelay;
    }});
    const pickerHost=name===foreignComboPicker?wizardRoot.tid+';pedOther;ValueControl':parent.tid;
    const list=element(pickerHost+';boundlist',{when:expanded});
    for (const [index,label] of labels.entries()) {
      element(list.tid+';'+label.replaceAll(' ','_'),{parent:list,when:expanded,caption:label,
        classes:['x-boundlist-item'],click:()=>{
          gestures.push('combo select '+name);
          draft[name]=index;
          openingDraft=undefined;
          if (name==='cbxConnectionTitleMode') scheduleAutoTitle();
        }});
    }
    const combo=bind(parent,{inputEl:{dom:input},getPicker:()=>({el:{dom:list}}),getStore:()=>store,
      getSelection:()=>items[draft[name]??0],getRawValue:()=>labels[draft[name]??0]});
    Object.defineProperty(combo,'isExpanded',{get:expanded});
  }
  bind(setting('btnTestConnection',()=>{
    gestures.push('test SQLite');
    if (rejectAfterDisabling('test','Тестирование соединения')) return;
    if (sqliteError || draft.UseEncryption && !draft.path.trim()) {
      showSqliteError('Тестирование соединения','Ошибка строки подключения');
      return;
    }
    if (draft.UseEncryption && draft.LoginPrompt) return openPasswordPrompt(draft.path,'Тестирование соединения');
    globals.Ext.Msg=testMessage;
    testMessage.cfg={title:'Тестирование соединения'};
    xsdTestOpen=true;
  }));
  bind(setting('btnExecute',()=>{
    gestures.push('connect SQLite');
    if (sqliteActivationPrompt && draft.UseEncryption) return openPasswordPrompt(draft.path,'Подключение к БД');
    selected.data.ConnectionStatus=1;
    open(connections,listView);
  }));
  const applyButton=setting('btnDone',()=>{
    if (rejectAfterDisabling('done','Ошибка применения параметров')) return;
    if (sqliteWarning && applyButton.caption==='Готово') {
      gestures.push('warning');
      applyButton.caption='Всё равно продолжить';
      return;
    }
    assert.ok(clock>=maskUntil && clock>=commitUntil);
    selected.data.Title=draft.label;
    selected.data.ConnectionPath=draft.path;
    selected.memory=draft.memory;
    selected.settings={...draft};
    if (selected.data.IconCls===restIcon) {
      selected.restUrl=restReadbackMismatch==='URL'?'https://example.invalid/changed':draft.url;
      selected.restAuth=draft.auth;
    }
    if (selected.data.IconCls===createdXsdIcon) selected.schemas=xsdReadbackMismatch?[]:draft.schemas.slice();
    gestures.push('finish card');
    if (sqliteFinishOnGuid) {
      const card=selected.data.Data, guid=card.Guid;
      let reads=0;
      card.Guid={then(resolve){
        // The first GUID read checks the wizard warning. The next inspects the dialog.
        if (++reads===2) {
          card.Guid=guid;
          open(connections,listView);
          if (sqliteFinishOnGuid==='new-controller') activeController=Object.create(controller);
        }
        resolve(guid);
      }};
    } else if (sqliteFinishTransition) controller.FController=null;
    else open(connections,listView);
    if (loseApplyReply) throw Error(secret);
  });
  applyButton.caption='Готово';
  Object.defineProperty(bind(applyButton),'disabled',{get:()=>failsApply('btn_disabled')});
  if (applyFailure==='btn_missing') Object.defineProperty(applyButton,'isConnected',{get:()=>false});
  setting('btnClose',()=>{
    const close=()=>open(connections,listView);
    if (memoryFailure || pickerCancelled || applyButton.caption==='Всё равно продолжить') {
      gestures.push('cancel wizard');
      confirm('Подтвердить','Вы действительно хотите закрыть мастер настройки?','Да',()=>{
        gestures.push('confirm cancel');
        close();
      });
    } else close();
  });
  for (const [button,action] of [['btnSave','Save'],['btnSaveAs','Save As']]) {
    element(button,{click:()=>{gestures.push(action);assert.fail(`Package ${action} was called`);}});
  }

  open(otherScenario?{ParentNode:{ParentNode:pkg}}:scenario,modelView);
  const preparation={document:doc,id:'doc',receipts:new Map([['prepare',{
    stepSession:{connection,nativeSession:connection.Session,remote:connection.FRemoteSession,
      local:connection.FSession,account:'fixture'},
    stepWorkflowNode:scenario,workflowId:'flow',phase:'verified',request:'{"session":"session"}',tab,packageNode:pkg,
  }]])};
  const globals={
    Date:{now:()=>clock}, document:doc, location:{origin,pathname:'/app/'}, CSS:{escape:key=>key},
    safeCast:(value,type)=>value instanceof type ? value : null,
    __loginomDockPreparationV1:preparation,
    Ext:{getCmp:key=>components.get(key),Msg:msg,WindowManager:windowManager},
    getComputedStyle:node=>({zIndex:node===picker?'10000':node===modalMask
      ? xsdPickerFailure==='backdrop-over-picker'?'10001':'9996' : 'auto'}),
    bg:{
      IBGReferenceNodeComponent:ReferenceNodeComponent,
      ext:{GetStoreSource:store=>store,GetSelectedGridRecords:()=>selected?[selected]:[],
        errormessage:{ErrorMsg:{FInstance:{FMessageBox:errorBox}}}},
      app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{
        FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:activeController})}},
      }}}},
    },
  };
  const page={
    evaluate:code=>runInNewContext(code,globals),
    evaluateHandle:async code=>{
      if (xsdBrowser && code.includes('phase:"providerPreflight"')) return xsdBrowser.evaluateHandle(code);
      const opening=await runInNewContext(code,globals);
      return {
        evaluate:fn=>{
          const expression=String(fn);
          return typeof fn==='function'?runInNewContext('('+expression+')',globals)(opening):runInNewContext(expression,globals);
        },
        dispose:async()=>{},
      };
    },
    waitForTimeout:async ms=>{
      clock+=ms;
      if (sqliteFinishTransition && at(wizard)() && controller.FController===null) open(connections,listView);
      if (pendingTitle && clock>=pendingTitle.readyAt) {
        pendingTitle.draft.label=pendingTitle.title;
        pendingTitle=undefined;
      }
    },
    locator:selector=>{
      const el=doc.querySelector(selector);
      const click=async ({trial,button,timeout}={})=>{
        if (trial && el===pickerOpenButton && xsdPickerFailure==='open-hit-timeout') {
          clock+=timeout;
          throw Error('button hit-test timeout');
        }
        if (trial && el===pickerOpenButton && xsdPickerFailure==='open-control-replaced') bind(pickerOpenButton);
        if (!trial) await el.click(button);
      };
      return {click,dblclick:click,fill:async value=>el.fill(value),press:async key=>el.press?.(key),focus:async()=>el.focus()};
    },
  };
  const content=xsdExternalReference?'<xs:include schemaLocation="https://example.invalid/another.xsd"/>':'<xs:element name="demo" type="xs:string"/>';
  const xml='<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">'+content+'</xs:schema>';
  const bytes=new TextEncoder().encode(xml);
  connection.Session.get_FileStorage=()=>({
    GetFileInfo:path=>path===schemaPath?{Size:bytes.length}:null,
    OpenFile:(path,mode,share)=>{
      assert.deepEqual([path,mode,share],[schemaPath,0,1]);
      assert.equal(fixtureFile,undefined);
      fixtureFile={ReadBuffer:buffer=>{buffer.set(bytes);}};
      return fixtureFile;
    },
  });
  Object.assign(globals,{
    TextDecoder,
    ReleaseObject:value=>{if (value===fixtureFile) fixtureFile=undefined;},
    DOMParser:class {
      parseFromString(text) {
        assert.equal(text,xml);
        const namespaceURI='http://www.w3.org/2001/XMLSchema';
        const documentElement={localName:'schema',namespaceURI,attributes:[]};
        return {documentElement, getElementsByTagName:()=>[documentElement,
          {localName:xsdExternalReference?'include':'element',namespaceURI,attributes:[]}]};
      }
    },
  });
  Object.assign(globals.bg,{TBGFileOpenMode:{fomRead:0},TBGShareFileMode:{sfmShareDenyWrite:1}});
  const storageBinding={session_id:'session',document_id:'doc',loginom_account:'fixture',origin,loginom_build:'7.4.2',
    directories:{inputs:'/fixture/inputs',packages:'/fixture/packages',exports:'/fixture/exports'}};
  const execute=async code=>{
    browserCalls++;
    const value=await runInNewContext(code,{Date:{now:()=>clock}})(page);
    if (loseReply && !code.includes('"receipt_read":true')) throw Error('reply lost');
    return structuredClone(value);
  };
  const runtime=createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    now:()=>clock,
    studioWorkspace:{metadata:metadata(readOnly), loginomUrl:origin+'/app/'},
    getStorageBinding:()=>storageBinding,
    onRecord,
    execute,
  });
  return {
    run:parameters=>runtime.runStudioOp(findStudioOp('dock_connection_card'),{...request,...parameters}),
    inspect:()=>runtime.inspect({operationId:request.operation_id}),
    current:()=>controller.Node.data.node===scenario,
    palette:()=>({accordionOpen,paletteOpen,groupOpen,vendorsOpen}), connectionHeaderClicks:()=>connectionHeaderClicks,
    nodes, links, cards, gestures, schemaPath, storageBinding, execute,
    fileOpen:()=>!!fixtureFile, xsdTestOpen:()=>xsdTestOpen, browserCalls:()=>browserCalls,
  };
}

test('CONN-10 creates one inactive REST GET card and rereads its own settings', async()=>{
  const f=fixture({initial:[{}],neighbor:true,existingLink:true});
  const parameters={action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo',authentication:'none'};
  const result=await f.run(parameters);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output,{
    document_id:'doc',workflow_id:'flow',action:'create_rest',connection_id:newId,
    provider:'rest',active:false,method:'GET',authentication:'none',url_verified:true,
  });
  assert.deepEqual(f.cards.map(({id,data,restUrl})=>[id,data.Title,restUrl]),[
    [sqliteId,'Cache',undefined],[newId,'Demo REST',parameters.base_url],
  ]);
  assert.deepEqual(f.gestures,['create REST','open REST settings','fill url','fill label','finish card','open REST settings']);
  assert.equal(f.nodes.length,2);
  assert.equal(f.links.length,1);
  assert.equal(f.current(),true);
  assert.deepEqual(await f.run(parameters),result);
  assert.equal(f.cards.length,2);
});

test('CONN-10 refuses Basic before opening Studio or creating a card',async()=>{
  const f=fixture({initial:[{}, {id:restId,label:'Neighbor',IconCls:restIcon}]});
  const parameters={action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo',authentication:'basic'};
  const error=await f.run(parameters).catch(error=>error);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.browserCalls(),0);
  assert.deepEqual(f.cards.map(({id})=>id),[sqliteId,restId]);
  assert.equal(f.current(),true);
  assert.match(error.message,/Basic.*cannot verify.*password field is empty/u);
});

test('CONN-10 asks for an explicit authentication choice before opening Studio',async()=>{
  const f=fixture({initial:[{}]});
  await assert.rejects(f.run({action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo'}),
    /Ask the user to choose REST GET authentication explicitly/u);
  assert.equal(f.browserCalls(),0);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.cards.map(({id})=>id),[sqliteId]);
});

test('CONN-11 rereads a native XSD card and accepts the Loginom 7.4.2 test dialog', async()=>{
  const f=fixture({initial:[{}],neighbor:true,existingLink:true,createdXsdIcon:'bg-vendor-icon-xsdfilesconnection',xsdMask:'native-modal'});
  const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output,{
    document_id:'doc',workflow_id:'flow',action:'create_xsd',connection_id:newId,
    provider:'xsd',active:false,xsd_path_verified:true,local_test_passed:true,
  });
  assert.deepEqual(f.cards.map(({id,data,schemas})=>[id,data.Title,schemas]),[
    [sqliteId,'Cache',undefined],[newId,'Demo XSD',[f.schemaPath]],
  ]);
  assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','add schema',
    'fill label','finish card','open XSD settings','local schema test']);
  assert.equal(f.nodes.length,2);
  assert.equal(f.links.length,1);
  assert.equal(f.current(),true);
  assert.equal(f.xsdTestOpen(),false);
  assert.equal(f.fileOpen(),false);
});

test('CONN-11 resolves the schema FileName against the saved package directory', async t=>{
  for (const [name,packageFileName,xsdFileName,accepted] of [
    ['saved package','/fixture/demo.lgp','inputs/test-schema.xsd',true],
    ['native separators and dot segments','fixture\\packages\\demo.lgp','..\\inputs\\.\\test-schema.xsd',true],
    ['absolute native path',undefined,'\\fixture\\inputs\\test-schema.xsd',true],
    ['different resolved path','/fixture/demo.lgp','../inputs/test-schema.xsd',false],
    ['draft with relative FileName',undefined,'inputs/test-schema.xsd',false],
  ]) await t.test(name,async()=>{
    const f=fixture({packageFileName,xsdFileName});
    const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
    if (accepted) {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.xsd_path_verified,true);
      assert.equal(result.output.local_test_passed,true);
      return;
    }
    assert.equal(result.status,'AMBIGUOUS');
    assert.match(result.error.message,/\[stage=xsd_picker_readback\]/u);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','add schema']);
    assert.equal(f.fileOpen(),false);
  });
});

test('CONN-11 cancels its own picker and removes the provisional card on failure before Open is dispatched',async()=>{
  for (const [xsdPickerFailure,stage] of [
    ['blank-input','xsd_picker_binding'],['native-value','xsd_picker_binding'],['open-hit-timeout','xsd_picker_confirm'],
  ]) {
    const f=fixture({initial:[{}],xsdMask:'native-modal',xsdPickerFailure});
    const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.ok(result.error.message.includes(`[stage=${stage}]`));
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','cancel schema picker',
      'cancel wizard','confirm cancel','open delete','delete card']);
    assert.deepEqual(f.cards.map(({id})=>id),[sqliteId]);
    assert.equal(f.current(),true);
    assert.equal(f.fileOpen(),false);
  }
});

test('CONN-11 leaves the picker alone under competing windows or unowned masks',async()=>{
  for (const xsdMask of ['foreign','wizard-plus-foreign','wizard-x-mask-msg','other-window']) {
    const f=fixture({initial:[{}],xsdMask});
    const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
    assert.equal(result.status,'AMBIGUOUS',xsdMask);
    assert.match(result.error.message,/\[stage=xsd_picker_input\]/u);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema']);
    assert.equal(f.fileOpen(),false);
  }
});

test('CONN-11 refuses a backdrop outside its modal stack and rechecks the native Open control after the hit-test',async()=>{
  for (const [xsdPickerFailure,stage] of [
    ['foreign-backdrop','xsd_picker_input'],['backdrop-over-picker','xsd_picker_input'],
    ['open-control-replaced','xsd_picker_confirm'],
  ]) {
    const f=fixture({initial:[{}],xsdMask:'native-modal',xsdPickerFailure});
    const parameters={action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath};
    const result=await f.run(parameters);
    assert.equal(result.status,'AMBIGUOUS',xsdPickerFailure);
    assert.ok(result.error.message.includes(`[stage=${stage}]`));
    assert.equal(result.cleanup_complete,false);
    assert.deepEqual(await f.run(parameters),result);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema']);
    assert.deepEqual(f.cards.map(({id})=>id),[sqliteId,newId]);
    assert.equal(f.fileOpen(),false);
  }
});

test('CONN-11 leaves the wizard pending after an unconfirmed file selection',async()=>{
  for (const [xsdPickerFailure,stage] of [['open-closed-reply','xsd_picker_confirm'],['wrong-row','xsd_picker_readback']]) {
    const f=fixture({initial:[{}],xsdMask:'wizard',xsdPickerFailure});
    const parameters={action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath};
    const result=await f.run(parameters);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.ok(result.error.message.includes(`[stage=${stage}]`));
    assert.equal(result.cleanup_complete,false);
    assert.deepEqual(await f.run(parameters),result);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','add schema']);
    assert.deepEqual(f.cards.map(({id})=>id),[sqliteId,newId]);
    assert.equal(f.fileOpen(),false);
  }
});

const chromiumPath=process.env.LOGINOM_DOCK_TEST_BROWSER??chromium.executablePath();
test('CONN-11 accepts text documentation in Chromium before running the local schema test', {
  skip:!existsSync(chromiumPath) && 'Pinned Chromium is unavailable',
}, async t=>{
  const browser=await chromium.launch({executablePath:chromiumPath,chromiumSandbox:true,args:['--no-proxy-server']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const unexpectedRequests=[];
  await page.route('**/*',route=>{
    if (route.request().url()!==origin+'/app/') {
      unexpectedRequests.push(route.request().url());
      return route.abort();
    }
    return route.fulfill({contentType:'text/html',body:
      '<div data-tid="tab1" class="x-tab-active"></div><div data-tid="tab1;ModelForm;cmpDiagram"></div>'});
  });
  await page.goto(origin+'/app/');
  await page.evaluate(()=>{
    const tab=document.querySelector('[data-tid="tab1"]');
    const canvas=document.querySelector('[data-tid="tab1;ModelForm;cmpDiagram"]');
    const pkg={ReadOnly:false}, module={ParentNode:pkg,FConnectionsNode:{}};
    const scenario={ParentNode:module};
    module.FWorkflowNode=scenario;
    const controller={Node:{data:{node:scenario}},FController:{FDiagram:{FmxGraph:{container:canvas}}}};
    const path='/fixture/inputs/test-schema.xsd';
    const schemaBytes=()=>new TextEncoder().encode(globalThis.schemaXml);
    const file={ReadBuffer:buffer=>buffer.set(schemaBytes())}, info={get Size(){return schemaBytes().length;}};
    globalThis.released=[];
    globalThis.ReleaseObject=value=>{
      if (value===file) globalThis.schemaOpen=false;
      globalThis.released.push(value===file?'stream':'info');
    };
    const session={get_FileStorage:()=>({
      OpenFile:(name,mode,share)=>{
        if (name!==path || mode!==0 || share!==1) return null;
        globalThis.schemaOpen=true;
        return file;
      },
      GetFileInfo:name=>name===path?info:null,
    })};
    const connection={Connected:true,UserName:'fixture',Session:session};
    globalThis.__loginomDockPreparationV1={document,id:'doc',receipts:new Map([['prepare',{
      stepSession:{connection,nativeSession:session,account:'fixture'},stepWorkflowNode:scenario,
      workflowId:'flow',phase:'verified',request:'{"session":"session"}',tab,packageNode:pkg,
    }]])};
    globalThis.bg={TBGFileOpenMode:{fomRead:0},TBGShareFileMode:{sfmShareDenyWrite:1},
      app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{
        FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}},
      }}}}};
  });
  const annotated=annotation=>'<x:schema xmlns:x="http://www.w3.org/2001/XMLSchema">'+annotation+
    '<x:element name="demo" type="x:string"/></x:schema>';
  const documentation=text=>'<x:annotation><x:documentation>'+text+'</x:documentation></x:annotation>';
  const verify=async xml=>{
    await page.evaluate(xml=>{
      globalThis.schemaXml=xml;
      globalThis.released=[];
    },xml);
    const f=fixture({xsdBrowser:page});
    const outcome=await f.run({action:'create_xsd',label:'Documented XSD',xsd_path:f.schemaPath});
    return {f,outcome,released:await page.evaluate(()=>globalThis.released)};
  };
  const valid=annotated(documentation('Демонстрация &amp; examples'));
  for (const [name,xml] of [
    ['no language',valid],
    ['Russian',valid.replace('<x:documentation>','<x:documentation xml:lang="ru">')],
    ['English',annotated('<x:annotation><x:documentation xml:lang="en">Example</x:documentation></x:annotation>')],
  ]) {
    const accepted=await verify(xml);
    assert.equal(accepted.outcome.status,'SUCCEEDED',`${name}: ${JSON.stringify(accepted.outcome)}`);
    assert.equal(accepted.outcome.output.local_test_passed,true,name);
    assert.equal(accepted.outcome.output.xsd_path_verified,true,name);
    assert.ok(accepted.f.gestures.includes('local schema test'),name);
    assert.deepEqual(accepted.released,['info','stream'],name);
  }

  for (const [name,xml] of [
    ['source with language',valid.replace('<x:documentation>','<x:documentation xml:lang="ru" source="https://example.invalid/docs">')],
    ['schemaLocation',valid.replace('<x:documentation>','<x:documentation schemaLocation="https://example.invalid/docs">')],
    ['unqualified lang',valid.replace('<x:documentation>','<x:documentation lang="ru">')],
    ['foreign lang',valid.replace('<x:documentation>','<x:documentation xmlns:d="urn:demo" d:lang="ru">')],
    ['other XML attribute',valid.replace('<x:documentation>','<x:documentation xml:space="preserve">')],
    ['language on annotation',valid.replace('<x:annotation>','<x:annotation xml:lang="ru">')],
    ['markup',annotated(documentation('<x:element name="nested" type="x:string"/>'))],
    ['foreign namespace',annotated(documentation('<span xmlns="http://www.w3.org/1999/xhtml">demo</span>'))],
    ['application information',annotated('<x:annotation><x:appinfo>demo</x:appinfo></x:annotation>')],
    ['external reference',annotated('<x:include schemaLocation="https://example.invalid/demo.xsd"/>')],
    ['DTD','<!DOCTYPE x:schema>'+valid],
  ]) {
    const rejected=await verify(xml);
    assert.equal(rejected.outcome.status,'NOT_APPLIED',name);
    assert.match(rejected.outcome.error.message,/stage=xsd_verify_source/u,name);
    assert.deepEqual(rejected.f.gestures,[],name);
    assert.deepEqual(rejected.released,['info','stream'],name);
  }
  await page.evaluate(()=>{globalThis.__loginomDockPreparationV1.id='foreign-doc';});
  const foreign=await verify(valid);
  assert.equal(foreign.outcome.status,'AMBIGUOUS');
  assert.deepEqual(foreign.f.gestures,[]);
  assert.deepEqual(foreign.released,[]);
  assert.deepEqual(unexpectedRequests,[]);
});

test('new providers refuse credentials, unsafe URLs and paths outside personal inputs before browser work', async()=>{
  const f=fixture();
  const rest={action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo',authentication:'none'};
  for (const base_url of ['file:///demo','https://fixture@example.invalid/demo','https://example.invalid/demo?query=1',
    'https://example.invalid/demo#fragment']) {
    await assert.rejects(f.run({...rest,base_url}),/without credentials, query or fragment/u);
  }
  await assert.rejects(f.run({...rest,password:secret}),/unknown field password/u);
  await assert.rejects(f.run({action:'create_xsd',label:'Demo XSD',xsd_path:'/fixture/exports/test-schema.xsd'}),/outside the selected Loginom directory/u);
  await assert.rejects(f.run({action:'create_xsd',label:'Demo XSD',xsd_path:'/fixture/inputs/another.txt'}),/exactly one XSD file/u);
  assert.equal(f.browserCalls(),0);
  assert.deepEqual(f.cards,[]);
});

test('REST and XSD keep arguments out of local Dock replies and durable records',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'dock-connection-mcp-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  let f=fixture();
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>({content:[
    {type:'text',text:JSON.stringify(await f.execute(params.arguments.code))},
  ]}));
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  t.after(()=>browser.close());
  const sessionMetadata={...metadata(false),client:'1',skillRevision:'fixture',
    targetIdentity:{loginom_build:'7.4.2'},storageBinding:f.storageBinding};
  const bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl:origin+'/app/',stateDir:directory,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata:sessionMetadata,artifactStore:await createArtifactStore({directory:join(directory,'inputs')}),
      save:async()=>{}},{browserTransport});
  t.after(()=>bridge.close());
  const client=new Client({name:'connection-fixture',version:'1'});
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  t.after(()=>client.close());
  const tool='dock_connection_card';
  const call=(operation_id,input)=>client.callTool({name:tool,arguments:{...request,operation_id,...input}});
  const rest={action:'create_rest',label:'Fixture REST',base_url:'https://example.invalid/rest-fixture-segment'};
  const xsd={action:'create_xsd',label:'Fixture XSD',xsd_path:f.schemaPath};
  const markers=/rest-fixture-segment|test-schema\.xsd|invalid-url-segment|outside-fixture\.xsd/u;
  const unpack=reply=>{
    assert.doesNotMatch(JSON.stringify(reply),markers);
    return JSON.parse(reply.content[0].text);
  };
  for (const [id,input,error] of [
    ['blocked-basic',{...rest,authentication:'basic'},/Basic.*cannot verify.*password field is empty/u],
    ['missing-auth',rest,/Ask the user to choose REST GET authentication explicitly/u],
    ['invalid-url',{...rest,authentication:'none',base_url:'https://example.invalid/invalid-url-segment?query=fixture'},/without credentials, query or fragment/u],
    ['invalid-path',{...xsd,xsd_path:'/fixture/exports/outside-fixture.xsd'},/outside the selected Loginom directory/u],
  ]) {
    const reply=await call(id,input);
    assert.equal(reply.isError,true);
    assert.match(unpack(reply).error.message,error);
  }
  assert.equal(f.browserCalls(),0);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.cards,[]);

  const restResult=unpack(await call('valid-rest',{...rest,authentication:'none'}));
  assert.equal(restResult.status,'SUCCEEDED');
  assert.equal(restResult.output.url_verified,true);
  assert.equal(restResult.output.active,false);
  assert.equal(restResult.output.method,'GET');
  assert.equal(restResult.output.authentication,'none');
  assert.equal(f.cards[0].restUrl,rest.base_url);
  assert.deepEqual(f.gestures,['create REST','open REST settings','fill url','fill label','finish card','open REST settings']);

  f=fixture();
  const xsdResult=unpack(await call('valid-xsd',xsd));
  assert.equal(xsdResult.status,'SUCCEEDED');
  assert.equal(xsdResult.output.xsd_path_verified,true);
  assert.equal(xsdResult.output.local_test_passed,true);
  const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'valid-xsd'}});
  assert.equal(unpack(inspected).output.outcome.status,'SUCCEEDED');

  f=fixture({restFillError:true});
  const badRest=unpack(await call('rest-fill-error',{...rest,authentication:'none'}));
  assert.equal(badRest.status,'NOT_APPLIED');
  assert.match(badRest.error.message,/stage=rest_url/u);
  assert.deepEqual(f.cards,[]);

  f=fixture({xsdTestMismatch:true});
  const badXsd=unpack(await call('xsd-local-error',xsd));
  assert.equal(badXsd.status,'AMBIGUOUS');
  assert.match(badXsd.error.message,/stage=xsd_local_test/u);
  assert.equal(f.gestures.filter(gesture=>gesture==='finish card').length,1);

  const report=await readLocalDiagnosticReport(directory,'dock:session');
  const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  const diagnostics=await readFile(join(report.directory,'events.jsonl'),'utf8');
  assert.doesNotMatch(journal,markers);
  assert.doesNotMatch(diagnostics,markers);
  const ids=['valid-rest','valid-xsd','rest-fill-error','xsd-local-error'];
  const records=journal.trim().split('\n').map(line=>JSON.parse(line));
  const results=diagnostics.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(records.filter(row=>row.phase==='studio_op_admitted').map(row=>row.operation_id),ids);
  assert.deepEqual(results.filter(row=>row.tool_name===tool).map(row=>row.result.operation_id),ids);
  const {tools}=await client.listTools();
  assert.match(tools.find(item=>item.name===tool).description,/chat history/u);
});

test('CONN-10 refuses a duplicate label without adding or changing any card', async()=>{
  const f=fixture({initial:[{label:'Demo REST'}]});
  const result=await f.run({action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo',authentication:'none'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.error.code,'CONNECTION_LABEL_AMBIGUOUS');
  assert.deepEqual(f.cards.map(({id,data})=>[id,data.Title,data.ConnectionPath]),[[sqliteId,'Demo REST','old_db']]);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.current(),true);
});

for (const restReadbackMismatch of ['URL','label']) {
  test(`CONN-10 keeps a changed post-Apply ${restReadbackMismatch} uncertain and does not insert again`, async()=>{
    const records=[];
    const f=fixture({restReadbackMismatch,onRecord:record=>records.push(record)});
    const parameters={action:'create_rest',label:'Demo REST',base_url:'https://example.invalid/demo',authentication:'none'};
    const result=await f.run(parameters);
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(result.effect_possible,true);
    assert.deepEqual(result.output,{});
    assert.deepEqual(await f.run(parameters),result);
    assert.equal(f.cards.length,1);
    assert.equal(f.gestures.filter(gesture=>gesture==='finish card').length,1);
    assert.doesNotMatch(JSON.stringify(records),/example\.invalid\/demo|example\.invalid\/changed|fixture confidential/u);
  });
}

test('CONN-11 releases a schema with an external dependency without adding a card or testing it', async()=>{
  const f=fixture({xsdExternalReference:true});
  const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.cards,[]);
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.current(),true);
  assert.equal(f.fileOpen(),false);
});

test('CONN-11 leaves a foreign test dialog open and does not repeat the operation', async t=>{
  for (const [name,options] of [
    ['different title',{xsdTestTitle:'Loginom 7.4.1'}],
    ['different message',{xsdTestMismatch:true}],
  ]) await t.test(name,async()=>{
    const records=[];
    const f=fixture({...options,onRecord:record=>records.push(record)});
    const parameters={action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath};
    const result=await f.run(parameters);
    assert.equal(result.status,'AMBIGUOUS');
    assert.match(result.error.message,/\[stage=xsd_local_test\]/u);
    assert.deepEqual(result.output,{});
    assert.deepEqual(await f.run(parameters),result);
    assert.equal(f.cards.length,1);
    assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','add schema',
      'fill label','finish card','open XSD settings','local schema test']);
    assert.equal(f.xsdTestOpen(),true);
    assert.equal(f.fileOpen(),false);
    assert.doesNotMatch(JSON.stringify(records),/test-schema\.xsd|fixture confidential/u);
  });
});

test('CONN-11 never tests a card whose reopened settings do not confirm exactly the prepared schema',async()=>{
  const f=fixture({initial:[{}],xsdReadbackMismatch:true});
  const result=await f.run({action:'create_xsd',label:'Demo XSD',xsd_path:f.schemaPath});
  assert.equal(result.status,'AMBIGUOUS');
  assert.match(result.error.message,/\[stage=provider_readback\]/u);
  assert.deepEqual(f.gestures,['create XSD','open XSD settings','pick schema','add schema',
    'fill label','finish card','open XSD settings']);
  assert.equal(f.fileOpen(),false);
});

test('CONN-03 reads a slash-containing SQLite ID in both writable and read-only packages', async()=>{
  for (const readOnly of [false,true]) {
    const f=fixture({readOnly,initial:[{value:'cache/tenant'}]});
    const result=await f.run({action:'read',label:'Cache'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output,{document_id:'doc',workflow_id:'flow',action:'read',
      connection_id:sqliteId,provider:'sqlite',active:false,database:'cache/tenant'});
    assert.equal(f.current(),true);
    assert.deepEqual(f.gestures,[]);
  }
});

test('CONN-01 creates only a SQLite card in the chosen mode and replays its verified receipt', async()=>{
  for (const [mode,database,displayHidden] of [
    ['memory','cache/tenant',false],['memory','cache/tenant',true],['file','/workspace/sample.sqlite',false],
  ]) {
    const f=fixture({initial:[{label:'Keep'}],displayHidden});
    const args={action:'create',label:'New card',mode,database};
    const result=await f.run(args);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.connection_id,newId);
    assert.equal(result.output.database,database);
    assert.equal(f.cards[0].data.Title,'Keep');
    assert.equal(f.cards[1].memory,mode==='memory');
    assert.equal(f.cards[1].data.Title,'New card');
    assert.equal(f.current(),true);
    assert.equal(f.nodes.length,0);
    assert.deepEqual(await f.run(args),result);
    assert.equal(f.gestures.filter(action=>action==='create card').length,1);
  }
});

test('CONN-01 refuses an unrelated deletion prompt and retains an uncertain Apply', async()=>{
  const f=fixture({initial:[{label:'SQLite'}],memoryFailure:'ignored',foreignDeletion:true});
  const request={action:'create',label:'New card',mode:'memory',database:'cache/tenant'};
  const blocked=await f.run(request);
  assert.equal(blocked.status,'AMBIGUOUS',JSON.stringify(blocked));
  assert.deepEqual(f.gestures,['create card','toggle memory','cancel wizard','confirm cancel','open delete']);
  assert.equal(f.cards.length,2);

  const lost=fixture({loseApplyReply:true});
  const uncertain=await lost.run(request);
  assert.equal(uncertain.status,'AMBIGUOUS',JSON.stringify(uncertain));
  assert.equal(JSON.stringify(uncertain).includes(secret),false);
  assert.deepEqual(lost.gestures,['create card','toggle memory','fill path','fill label','finish card']);
  assert.equal(lost.cards[0].data.Title,request.label);
});

test('CONN-01 creates the card when SQLite checkbox paint lags behind its native value', async()=>{
  const f=fixture({staleCheckboxPaint:true});
  const result=await f.run({action:'create',label:'New card',mode:'memory',database:'cache/tenant'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.database,'cache/tenant');
  assert.equal(f.cards[0].memory,true);
  assert.deepEqual(f.gestures,['create card','toggle memory','fill path','fill label','finish card']);
});

test('CONN-01 waits for SQLite masks and native commits even when the input already shows the new value', async()=>{
  const f=fixture({slowWizard:true});
  const result=await f.run({action:'create',label:'New card',mode:'memory',database:'cache/tenant'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.cards[0].data.Title,'New card');
  assert.equal(f.cards[0].data.ConnectionPath,'cache/tenant');
  assert.deepEqual(f.gestures,['create card','toggle memory','fill path','fill label','finish card']);
});

test('CONN-01 reports precise static Apply blockers and rolls back its provisional card',async()=>{
  const label='Private fixture label', database='private_fixture_db';
  for (const applyFailure of ['mode','editable','path','label','btn_missing','btn_disabled']) {
    const f=fixture({applyFailure});
    const result=await f.run({action:'create',label,mode:'memory',database});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.ok(result.error.message.endsWith(`[stage=sqlite_apply_${applyFailure}]`),result.error.message);
    assert.ok(!JSON.stringify(result).includes(label) && !JSON.stringify(result).includes(database));
    assert.equal(f.current(),true);
    assert.equal(f.cards.length,0);
    assert.ok(!f.gestures.includes('finish card'));
  }
});

test('CONN-01 reports a static preflight stage and strips the native error', async()=>{
  const f=fixture({checkboxError:true});
  const result=await f.run({action:'create',label:'New card',mode:'memory',database:'cache/tenant'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'CONNECTION_CARD_PREFLIGHT');
  assert.match(result.error.message,/\[stage=sqlite_checkbox\]$/u);
  assert.equal(JSON.stringify(result).includes(secret),false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.cards.length,0);
});

test('CONN-01 cancels and removes its provisional card when the memory mode cannot be verified', async()=>{
  for (const [memoryFailure,stage] of [
    ['ignored','sqlite_checkbox'],['path-disabled','database_field'],['reset-on-blur','label_field'],
  ]) {
    const f=fixture({initial:[{label:'SQLite'}],memoryFailure});
    const original=[...f.cards];
    const result=await f.run({action:'create',label:'New card',mode:'memory',database:'cache/tenant'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify({memoryFailure,result}));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.ok(result.error.message.endsWith(`[stage=${stage}]`));
    assert.equal(f.current(),true);
    assert.deepEqual(f.cards,original);
    assert.deepEqual(f.gestures,['create card','toggle memory',
      ...(memoryFailure==='reset-on-blur'?['fill path']:[]),
      'cancel wizard','confirm cancel','open delete','delete card']);
    const next=await f.run({action:'read',connection_id:sqliteId,operation_id:'read-after-cancel'});
    assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  }
});

test('SQLite memory IDs reject a leading slash and round-trip through create, read, update and activation', async()=>{
  const f=fixture({initial:[]});
  const create={action:'create',label:'Cache',mode:'memory'};
  await assert.rejects(f.run({...create,database:'/cache//tenant',operation_id:'invalid-create'}),/SQLite database ID/u);
  assert.deepEqual(f.gestures,[]);

  const created=await f.run({...create,database:'cache/tenant',operation_id:'create'});
  assert.equal(created.status,'SUCCEEDED',JSON.stringify(created));
  const connection_id=created.output.connection_id;
  assert.equal(created.output.database,'cache/tenant');
  const read=await f.run({action:'read',connection_id,operation_id:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.database,'cache/tenant');

  const update={action:'update',connection_id};
  const before=f.gestures.length;
  await assert.rejects(f.run({...update,database:'/cache/tenant',operation_id:'invalid-update'}),/SQLite database ID/u);
  assert.equal(f.gestures.length,before);
  const updated=await f.run({...update,database:'cache//other',operation_id:'update'});
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.equal(updated.output.database,'cache//other');
  const activated=await f.run({action:'set_active',connection_id,active:true,operation_id:'activate'});
  assert.equal(activated.status,'SUCCEEDED',JSON.stringify(activated));
  assert.equal(activated.output.active,true);
  assert.equal(activated.output.database,'cache//other');
});

test('CONN-02 changes only the selected in-memory ID and preserves the mode', async()=>{
  const f=fixture({initial:[{}, {id:restId,value:'old_db'}]});
  const result=await f.run({action:'update',connection_id:sqliteId,database:'cache/tenant'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.database,'cache/tenant');
  assert.equal(f.cards[0].memory,true);
  assert.equal(f.cards[1].data.ConnectionPath,'old_db');
  assert.equal(f.current(),true);
  assert.deepEqual(f.gestures,['fill path','finish card']);
});

test('CONN-02 changes an in-memory ID only when SQLite does not store a password',async()=>{
  for (const [encrypted,loginPrompt] of [[true,false],[true,true],[false,false]]) {
    const f=fixture({initial:[{}]});
    const flags={UseEncryption:encrypted,LoginPrompt:loginPrompt};
    f.cards[0].settings=flags;
    const result=await f.run({action:'update',connection_id:sqliteId,database:'new_db'});
    if (encrypted && !loginPrompt) {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'SQLITE_SAVED_PASSWORD_UNSUPPORTED');
      assert.equal(result.effect_possible,false);
      assert.equal(f.cards[0].data.ConnectionPath,'old_db');
      assert.deepEqual(f.gestures,[]);
    } else {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.database,'new_db');
      assert.equal(f.cards[0].data.ConnectionPath,'new_db');
    }
    assert.partialDeepStrictEqual(f.cards[0].settings,flags);
    assert.ok(f.current());
  }
});

test('CONN-02 refuses a file-mode card and returns to the scenario', async()=>{
  const f=fixture({initial:[{memory:false,value:'/workspace/sample.sqlite'}]});
  const result=await f.run({action:'update',connection_id:sqliteId,database:'different_db'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'CONNECTION_MODE_UNSUPPORTED');
  assert.equal(f.current(),true);
  assert.deepEqual(f.gestures,[]);
});

test('CONN-02 cancels before Apply when leaving the ID input clears the memory mode', async()=>{
  const f=fixture({initial:[{}],memoryFailure:'reset-on-blur'});
  const result=await f.run({action:'update',connection_id:sqliteId,database:'different_db'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.cards[0].data.ConnectionPath,'old_db');
  assert.equal(f.cards[0].memory,true);
  assert.equal(f.current(),true);
  assert.deepEqual(f.gestures,['fill path','cancel wizard','confirm cancel']);
});

test('CONN-05 sets activation with one toggle and verifies the state of the selected card', async()=>{
  for (const active of [true,false]) {
    const f=fixture({initial:[{status:active?2:1,value:'cache/tenant'}, {id:restId}]});
    const result=await f.run({action:'set_active',connection_id:sqliteId,active});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.active,active);
    assert.equal(f.cards[0].data.ConnectionStatus,active?1:2);
    assert.equal(f.cards[1].data.ConnectionStatus,2);
    assert.equal(f.current(),true);
    assert.deepEqual(f.gestures,['toggle']);
  }
  const f=fixture({initial:[{status:1}]});
  assert.equal((await f.run({action:'set_active',connection_id:sqliteId,active:true})).effect_possible,false);
  assert.deepEqual(f.gestures,[]);
});

test('CONN-08 adds exactly one bound reference for SQLite and REST, preserving the existing graph', async()=>{
  for (const [id,IconCls] of [[sqliteId,sqliteIcon],[restId,restIcon]]) {
    const f=fixture({initial:[{id,IconCls}],neighbor:true,existingLink:true});
    const neighbors=f.nodes.map(n=>({...n.FCell.geometry}));
    const links=[...f.links];
    const args={action:'add_reference',connection_id:id};
    const result=await f.run(args);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(result.output.node_id,'reference');
    assert.equal(f.nodes.length,3);
    const ref=f.nodes[2];
    assert.equal(await ref.data.SourceNode,id);
    assert.deepEqual(ref.FPorts.flatMap(group=>group.FCollection).map(p=>[p.FType,p.FSubType,p.FPortIndex]),[[1,6,0]]);
    assert.deepEqual(f.nodes.slice(0,2).map(n=>n.FCell.geometry),neighbors);
    assert.ok(ref.FCell.geometry.x>Math.max(...neighbors.map(n=>n.x+n.width)));
    assert.deepEqual(f.links,links);
    assert.equal(f.current(),true);
    assert.deepEqual(await f.run(args),result);
    assert.deepEqual(f.gestures,['add reference','move reference']);
  }
});

test('CONN-08 refuses an unprepared module and does not accept a mismatched native SourceNode',async()=>{
  const other=fixture({initial:[{}],otherScenario:true});
  assert.equal((await other.run({action:'add_reference',label:'Cache'})).status,'NOT_APPLIED');
  assert.deepEqual(other.gestures,[]);
  const wrong=fixture({initial:[{}],wrongSource:true});
  const originalPalette=wrong.palette();
  const result=await wrong.run({action:'add_reference',label:'Cache'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.deepEqual(wrong.palette(),originalPalette);
  await assert.rejects(wrong.run({action:'add_reference',label:'Cache',operation_id:'retry'}),/pending Dock operation/u);
  assert.deepEqual(wrong.gestures,['add reference']);
});

test('CONN-08 verifies the GUID from the native reference component and restores the palette',async()=>{
  for (const [id,IconCls] of [[sqliteId,sqliteIcon],[restId,restIcon]]) {
    const f=fixture({initial:[{id,IconCls}],nativeReferenceSource:card=>card.data.Data,
      activeVendors:true,sectionCollapseDirection:'top'});
    const originalPalette=f.palette();
    const args={action:'add_reference',connection_id:id};
    const result=await f.run(args);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.connection_id,id);
    assert.equal(result.output.node_id,'reference');
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.nodes.length,1);
    assert.equal(f.links.length,0);
    assert.equal(f.current(),true);
    assert.deepEqual(f.palette(),originalPalette);
    assert.deepEqual(await f.run(args),result);
    assert.deepEqual(f.gestures,['add reference','restore vendors']);
  }
});

test('CONN-08 inspects a lost reply after native source verification without adding another reference',async()=>{
  const f=fixture({initial:[{}],nativeReferenceSource:card=>card.data.Data,loseReply:true});
  const args={action:'add_reference',connection_id:sqliteId};
  assert.equal((await f.run(args)).status,'AMBIGUOUS');
  assert.equal((await f.inspect()).output.state,'resolved');
  const recovered=await f.run(args);
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.connection_id,sqliteId);
  assert.equal(recovered.cleanup_complete,true);
  assert.equal(f.nodes.length,1);
  assert.deepEqual(f.gestures,['add reference']);
});

test('CONN-08 leaves an unknown or foreign native source pending without moving or reinserting the reference',async()=>{
  for (const nativeReferenceSource of [()=>null,(_card,cards)=>cards[1].data.Data]) {
    const f=fixture({initial:[{}, {id:restId,IconCls:restIcon}],nativeReferenceSource,neighbor:true,
      activeVendors:true,sectionCollapseDirection:'top'});
    const originalPalette=f.palette();
    const args={action:'add_reference',connection_id:sqliteId};
    const result=await f.run(args);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
    assert.equal((await f.inspect()).output.state,'pending');
    await assert.rejects(f.run({...args,operation_id:'retry'}),/pending Dock operation/u);
    assert.equal(f.nodes.length,2);
    assert.equal(f.links.length,0);
    assert.equal(f.current(),true);
    assert.deepEqual(f.palette(),originalPalette);
    assert.deepEqual(f.gestures,['add reference','restore vendors']);
  }
});

test('CONN-08 uses the bound TreeText when the native row has no id',async()=>{
  const f=fixture({initial:[{}],idlessPaletteRow:true});
  const originalPalette=f.palette();
  const result=await f.run({action:'add_reference',connection_id:sqliteId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.nodes[0].data.SourceNode,sqliteId);
  assert.deepEqual(f.gestures,['add reference']);
  assert.deepEqual(f.palette(),originalPalette);
});

test('CONN-08 opens the Connections header and binds label-only SQLite and XSD rows in the current module',async()=>{
  for (const [provider,id,IconCls] of [['sqlite',sqliteId,sqliteIcon],['xsd',xsdId,xsdIcon]]) {
    const f=fixture({initial:[{id,IconCls},{id:restId,IconCls:restIcon,label:'Other'}],
      labelOnlyPalette:true,collapsedPalette:true});
    const originalPalette=f.palette();
    const result=await f.run({action:'add_reference',connection_id:id});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.provider,provider);
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(result.output.connection_id,id);
    assert.equal(f.nodes.length,1);
    assert.equal(await (await f.nodes[0].GetData().SourceNode).Guid,id);
    assert.equal(f.connectionHeaderClicks(),1);
    assert.deepEqual(f.palette(),originalPalette);
  }
});

for (const accordionCollapseDirection of [undefined,'left','right']) {
  test(`CONN-08 restores the Components palette with ExtJS collapse directions (${accordionCollapseDirection??'section only'})`,async()=>{
    const f=fixture({initial:[{}],labelOnlyPalette:true,activeVendors:true,sectionCollapseDirection:'top',
      collapsedPalette:!!accordionCollapseDirection,accordionCollapseDirection});
    const originalPalette=f.palette();
    const result=await f.run({action:'add_reference',connection_id:sqliteId});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(result.output.node_id,'reference');
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.nodes.length,1);
    const ref=f.nodes[0];
    const source=await (ref.GetData?.()??ref.data).SourceNode;
    assert.equal(await (source.Guid??source),sqliteId);
    assert.equal(f.links.length,0);
    assert.deepEqual(f.palette(),originalPalette);
    assert.deepEqual(f.gestures,['add reference','restore vendors']);
  });
}

test('CONN-08 prefers a string GUID and refuses duplicate palette labels before changing the graph',async()=>{
  const sameTitle={id:restId,IconCls:restIcon,label:'Other',paletteData:{text:'Cache'}};
  const ambiguous=fixture({initial:[{paletteData:{text:'Cache'}},sameTitle]});
  const result=await ambiguous.run({action:'add_reference',connection_id:sqliteId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/\[detail=palette_record_multi\]$/u);
  assert.deepEqual(ambiguous.nodes,[]);
  const byId=fixture({initial:[{paletteData:{connectionGuid:sqliteId}},sameTitle]});
  const added=await byId.run({action:'add_reference',connection_id:sqliteId});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.equal(byId.nodes[0].data.SourceNode,sqliteId);
});

for (const [field, model] of [
  ['modelNode', id=>({Guid:Promise.resolve(id)})],
  ['Node', id=>({FConnectionNode:{Guid:Promise.resolve('{'+id+'}')}})],
]) {
  test(`CONN-08 selects the second of two equally titled rows by ${field}`,async()=>{
    const f=fixture({initial:[
      {id:restId,IconCls:restIcon,value:'other_db',paletteData:{id:1,text:'Cache',[field]:model(restId)}},
      {paletteData:{id:2,text:'Cache',[field]:model(sqliteId)}},
    ]});
    const result=await f.run({action:'add_reference',connection_id:sqliteId});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(f.nodes.map(node=>node.data.SourceNode),[sqliteId]);
  });
}

for (const [label, nativeFields] of [
  ['only numeric IDs', {}],
  ['the same target GUID', {modelNode:{Guid:Promise.resolve(sqliteId)}}],
]) {
  test(`CONN-08 refuses equally titled rows with ${label} before adding a reference`,async()=>{
    const f=fixture({initial:[
      {id:restId,IconCls:restIcon,value:'other_db',paletteData:{id:1,text:'Cache',...nativeFields}},
      {paletteData:{id:2,text:'Cache',...nativeFields}},
    ]});
    const result=await f.run({action:'add_reference',connection_id:sqliteId});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.error.code,'CONNECTION_CARD_PREFLIGHT');
    assert.match(result.error.message,/\[stage=palette_row\]/u);
    assert.deepEqual(f.nodes,[]);
    assert.ok(!f.gestures.includes('add reference'));
  });
}

test('CONN-08 restores the palette after the row wait exhausts the action deadline before any graph change',async()=>{
  const f=fixture({initial:[{}],activeVendors:true,paletteRowTimeout:true,neighbor:true});
  const originalPalette=f.palette(), originalGraph=[...f.nodes];
  const result=await f.run({action:'add_reference',connection_id:sqliteId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/\[stage=palette_row\] \[detail=palette_row_missing\]$/u);
  assert.deepEqual(f.palette(),originalPalette);
  assert.deepEqual(f.nodes,originalGraph);
  assert.deepEqual(f.gestures,['refresh palette','restore vendors']);
  const read=await f.run({action:'read',connection_id:sqliteId,operation_id:'read-after-palette-timeout'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
});

for (const [provider,id,IconCls] of [['sqlite',sqliteId,sqliteIcon],['xsd',xsdId,xsdIcon]]) {
  test(`CONN-08 finds the ${provider} reference by GUID in a collapsed palette with different row selectors`,async()=>{
    const f=fixture({collapsedPalette:true,initial:[{id:restId,IconCls:restIcon},{id,IconCls}]});
    const originalPalette=f.palette();
    const result=await f.run({action:'add_reference',connection_id:id});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.provider,provider);
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(result.output.connection_id,id);
    assert.equal(f.nodes.length,1);
    assert.equal(await (await f.nodes[0].GetData().SourceNode).Guid,id);
    assert.equal(f.links.length,0);
    assert.deepEqual(f.palette(),originalPalette);
    assert.deepEqual(f.gestures,['add reference']);
  });
}

for (const [provider,id,IconCls] of [['sqlite',sqliteId,sqliteIcon],['rest',restId,restIcon],['xsd',xsdId,xsdIcon]]) {
  test(`CONN-08 waits for a loaded unpainted palette to lay out and refreshes once to add the ${provider} reference`,async()=>{
    const f=fixture({collapsedPalette:true,unpaintedPalette:true,delayedPaletteLayout:true,initial:[{id,IconCls}]});
    const originalPalette=f.palette();
    const result=await f.run({action:'add_reference',connection_id:id});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.provider,provider);
    assert.equal(result.output.connection_id,id);
    assert.equal(result.output.port,'Output_Connection-0');
    assert.equal(f.nodes.length,1);
    assert.equal(await (await f.nodes[0].GetData().SourceNode).Guid,id);
    assert.deepEqual(f.palette(),originalPalette);
    assert.deepEqual(f.gestures,['refresh palette','add reference']);
  });
}

test('CONN-08 keeps REST URL paths out of receipts, graph observations and durable diagnostics',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'dock-connection-journal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const record=createExecutionJournal({directory,metadata:{}});
  for (const [prefix,path,segment] of [
    ['','/token-abc123/v1','token-abc123'],
    ['REST: ','/opaque-endpoint-456/v1','opaque-endpoint-456'],
    ['','/odata/Items(\'sample-id\',Region=\'test\')/part','sample-id'],
  ]) {
    const url='https://example.invalid'+path;
    const label=prefix+url;
    const f=fixture({initial:[{id:restId,IconCls:restIcon,label,value:url}],onRecord:record});
    const receipt=await f.run({action:'add_reference',...(prefix?{label}:{connection_id:restId})});
    assert.equal(receipt.status,'SUCCEEDED');
    assert.equal(receipt.output.connection_id,restId);
    const rawCaption=f.nodes[0].FLabel.FRawValue;
    assert.equal(rawCaption,label);
    const graph=scriptGraphFixture(rawCaption.replaceAll(' ','_'),restIcon);
    graph.node.FGuid=newId;
    graph.node.FLabel.FRawValue=rawCaption;
    graph.page.add('g',graph.tid+';Output_Connection-0');
    graph.page.add('g',graph.tid+'|Output_Connection-0|Consumer|Input_Connection-0');
    const observation=await graph.page.observe();
    const node=observation.nodes.find(item=>item.node_id===newId);
    await record({phase:'observation_completed',receipt,observation});
    await record({phase:'browser_diagnostic',detail:'REST connection-ref label: '+url,connection_id:restId});
    await record({phase:'browser_diagnostic',detail:'Rendered '+graph.tid,connection_id:restId});
    const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
    for (const [surface,value] of Object.entries({receipt,observation,journal}))
      assert.equal(JSON.stringify(value).includes(segment),false,surface+' exposed the REST URL path');
    assert.equal(receipt.output.node_label,'REST connection reference');
    assert.equal(node?.label_text,'REST connection reference');
    assert.ok(node.node_ref.node_label.includes(newId));
    assert.ok(node.ports.some(port=>port.tid.endsWith(';Output_Connection-0')));
    assert.ok(observation.links.some(link=>link.includes(newId)&&link.endsWith('|Consumer|Input_Connection-0')));
  }
});

test('duplicate labels require a GUID and only a complete inventory can prove absence',async()=>{
  const initial=[{}, {id:restId,IconCls:restIcon}];
  const duplicate=fixture({initial});
  const result=await duplicate.run({action:'add_reference',label:'Cache'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'CONNECTION_LABEL_AMBIGUOUS');
  assert.equal(duplicate.current(),true);
  assert.deepEqual(duplicate.gestures,[]);
  const byId=await duplicate.run({action:'add_reference',connection_id:restId,operation_id:'with-guid'});
  assert.equal(byId.status,'SUCCEEDED',JSON.stringify(byId));
  assert.equal(duplicate.nodes[0].data.SourceNode,restId);
  for (const incomplete of [false,true]) {
    const f=fixture({initial,incomplete});
    const missing=await f.run({action:'read',label:'Missing'});
    assert.equal(missing.status,'NOT_APPLIED');
    assert.equal(missing.error.code,incomplete?'CONNECTION_CARD_PREFLIGHT':'CONNECTION_NOT_FOUND');
    assert.equal(f.current(),true);
    assert.deepEqual(f.gestures,[]);
  }
});

test('a current Connections navigation error closes and restores the scenario without pending work',async()=>{
  const f=fixture({initial:[{}],connectionsError:'owned'});
  const result=await f.run({action:'add_reference',connection_id:sqliteId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.current(),true);
  assert.deepEqual(f.gestures,['close connections error']);
  const next=await f.run({action:'read',connection_id:sqliteId,operation_id:'next-after-error'});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
});

test('an unrelated or stale dialog cannot be dismissed as the Connections navigation error',async()=>{
  for (const connectionsError of ['foreign','stale']) {
    const f=fixture({initial:[{}],connectionsError});
    const result=await f.run({action:'add_reference',connection_id:sqliteId});
    assert.equal(result.status,'AMBIGUOUS');
    assert.deepEqual(f.gestures,[]);
  }
});

test('reads and failures discard native secrets, and activation cannot contact an external provider',async()=>{
  const f=fixture({initial:[{id:restId,IconCls:restIcon,label:'https://'+secret,value:'https://'+secret}]});
  const read=await f.run({action:'read',connection_id:restId});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.database,undefined);
  assert.ok(!JSON.stringify(read).includes(secret));
  const warehouse = fixture({initial:[{id:restId,IconCls:'bg-vendor-icon-fbddwconnection',label:'Warehouse'}]});
  const warehouseRead = await warehouse.run({action:'read',connection_id:restId});
  assert.equal(warehouseRead.status,'SUCCEEDED',JSON.stringify(warehouseRead));
  assert.equal(warehouseRead.output.provider,'warehouse');
  const remote=await f.run({action:'set_active',connection_id:restId,active:true,operation_id:'activation'});
  assert.equal(remote.error.code,'CONNECTION_EXTERNAL_ACTIVATION');
  assert.deepEqual(f.gestures,[]);
  const failed=fixture({initial:[{}],failedConnect:true});
  const uncertain=await failed.run({action:'set_active',connection_id:sqliteId,active:true});
  assert.equal(uncertain.status,'AMBIGUOUS');
  assert.ok(!JSON.stringify(uncertain).includes(secret));
  assert.deepEqual(failed.gestures,['toggle']);
  assert.equal(failed.current(),true);
});

test('a lost transport reply is inspected without replaying the card mutation',async()=>{
  const f=fixture({initial:[{}],loseReply:true});
  const args={action:'set_active',label:'Cache',active:true};
  assert.equal((await f.run(args)).status,'AMBIGUOUS');
  assert.equal((await f.inspect()).output.state,'resolved');
  assert.equal((await f.run(args)).status,'SUCCEEDED');
  assert.deepEqual(f.gestures,['toggle']);
});

test('creation and reference addition refuse before mutating at their verification limit',async()=>{
  const initial=Array.from({length:200},(_,i)=>({id:'10000000-0000-4000-8000-'+String(i+10).padStart(12,'0')}));
  const fullList=fixture({initial});
  const create=await fullList.run({action:'create',label:'New card',mode:'memory',database:'new_db'});
  assert.equal(create.status,'NOT_APPLIED',JSON.stringify(create));
  assert.equal(create.error.code,'CONNECTION_CAPACITY');
  assert.equal(fullList.current(),true);
  assert.equal(fullList.cards.length,200);
  assert.deepEqual(fullList.gestures,[]);

  const fullGraph=fixture({initial:[{}],neighbor:true});
  const [neighbor]=fullGraph.nodes;
  for (let i=1;i<200;i++) fullGraph.nodes.push({...neighbor,FGuid:'neighbor-'+i});
  const add=await fullGraph.run({action:'add_reference',label:'Cache'});
  assert.equal(add.status,'NOT_APPLIED',JSON.stringify(add));
  assert.equal(add.error.code,'CONNECTION_CAPACITY');
  assert.equal(fullGraph.nodes.length,200);
  assert.deepEqual(fullGraph.gestures,[]);
});

test('W2 SQLite set_active refuses unconfirmed file creation and preserves safe toggles',async()=>{
  for (const [memory,createIfMissing,active] of [[false,true,true],[false,false,true],[true,true,true],[false,true,false]]) {
    const f=fixture({initial:[{memory,value:memory?'old_db':'/fixture/example.db',status:active?2:1}]});
    f.cards[0].settings={CreateDBIfNotExists:createIfMissing};
    const result=await f.run({action:'set_active',connection_id:sqliteId,active});
    if (active && !memory && createIfMissing) {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
      assert.equal(result.effect_possible,false);
      assert.equal(f.cards[0].data.ConnectionStatus,2);
      assert.ok(!f.gestures.includes('toggle'));
    } else {
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.active,active);
      assert.equal(f.gestures.filter(name=>name==='toggle').length,1);
    }
    assert.ok(f.current());
  }
});

for (const database of ['cache/../tenant','.','..']) {
  test(`W2 SQLite creates, activates and reads memory ID ${database}`,async()=>{
    const f=fixture();
    const created=await f.run({action:'create',label:'Cache',mode:'memory',database});
    assert.equal(created.status,'SUCCEEDED',JSON.stringify(created));
    assert.equal(created.output.database,database);

    const connection_id=created.output.connection_id;
    const activated=await f.run({action:'set_active',connection_id,active:true,operation_id:'activate-memory'});
    assert.equal(activated.status,'SUCCEEDED',JSON.stringify(activated));
    assert.partialDeepStrictEqual(activated.output,{active:true,database});

    const read=await f.run({action:'read',connection_id,operation_id:'read-memory'});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.equal(read.output.database,database);
    assert.equal(f.gestures.filter(name=>name==='toggle').length,1);
  });
}

const maxRelativeSqlitePath=['data','a'.repeat(252),'b'.repeat(251)+'.db'].join('/');
for (const [description,value] of [
  ['plain','sample.db'],
  ['512-character nested',maxRelativeSqlitePath],
  ['512-character single-segment','a'.repeat(509)+'.db'],
  ['Cyrillic and spaces','папка с данными/sample.db'],
]) {
  test('W2 SQLite set_active and read accept a '+description+' package-relative file',async()=>{
    const f=fixture({initial:[{memory:false,value,status:2}]});
    f.cards[0].settings={CreateDBIfNotExists:false};
    const result=await f.run({action:'set_active',connection_id:sqliteId,active:true});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output,{active:true,database:value});
    const read=await f.run({action:'read',connection_id:sqliteId,operation_id:'read-relative'});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.equal(read.output.database,value);
    assert.equal(f.gestures.filter(name=>name==='toggle').length,1);
    assert.ok(f.current());
  });
}

test('W2 SQLite set_active refuses unconfirmed creation for a 512-character package-relative file',async()=>{
  const f=fixture({initial:[{memory:false,value:maxRelativeSqlitePath,status:2}]});
  f.cards[0].settings={CreateDBIfNotExists:true};
  const result=await f.run({action:'set_active',connection_id:sqliteId,active:true});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
  assert.equal(result.effect_possible,false);
  assert.equal(f.cards[0].data.ConnectionStatus,2);
  assert.ok(!f.gestures.includes('toggle'));
  assert.ok(f.current());
});

test('W2 SQLite set_active refuses empty and malformed file paths',async()=>{
  for (const value of [
    '',maxRelativeSqlitePath+'b','nested/../sample.db','nested/./sample.db',
    '.','..','nested//sample.db','sample.db/',':memory:',
  ]) {
    const f=fixture({initial:[{memory:false,value,status:2}]});
    f.cards[0].settings={CreateDBIfNotExists:false};
    const result=await f.run({action:'set_active',connection_id:sqliteId,active:true});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify({value,result}));
    assert.equal(result.effect_possible,false);
    assert.equal(f.cards[0].data.ConnectionStatus,2);
    assert.ok(!f.gestures.includes('toggle'));
    assert.ok(f.current());
  }
});

test('W2 SQLite read and set_active reject receipts with invalid package-relative paths',async()=>{
  const op=findStudioOp('dock_connection_card');
  const invalidPaths=[
    maxRelativeSqlitePath+'b','папка/../sample.db','папка/./sample.db',
    '/nested/../sample.db','папка//sample.db','папка/sample.db/',
  ];
  for (const parameters of [{action:'read'},{action:'set_active',active:true}]) {
    const args={...parameters,connection_id:sqliteId};
    const f=fixture({initial:[{memory:false,value:'sample.db',status:2}]});
    const prepared=op.prepare({...request,...args},
      {studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'}});
    const result=await f.run(args);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    for (const database of invalidPaths) {
      assert.throws(()=>op.validateReceipt(prepared,{...result,output:{...result.output,database}}),
        /connection receipt differs/,database);
    }
  }
});

test('W2 SQLite reads wizard settings without applying changes or exposing credentials',async()=>{
  const f=fixture({initial:[{memory:false,value:'/fixture/example.db'}, {id:restId,label:'Other',IconCls:restIcon}]});
  const result=await f.run({action:'read_sqlite',connection_id:sqliteId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.settings.mode,'file');
  assert.equal(result.output.settings.database,'/fixture/example.db');
  assert.equal(result.output.settings.journal,'default');
  assert.equal(result.output.settings.cache_size,-32);
  assert.equal(result.output.settings.timeout,31);
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.deepEqual(f.gestures,[]);
  assert.ok(f.current());
});

test('W2 SQLite reads encryption and available controls on a card with a saved password',async()=>{
  const records=[];
  const f=fixture({initial:[{}],onRecord:record=>records.push(record)});
  f.cards[0].settings={UseEncryption:true,LoginPrompt:false};
  const result=await f.run({action:'read_sqlite',connection_id:sqliteId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,{encrypted:true,login_prompt:false});
  assert.partialDeepStrictEqual(result.output.enabled,{login_prompt:true,login:false,password:true});
  assert.ok(!JSON.stringify({result,records}).includes(secret));
  assert.ok(f.current());
});

test('W2 SQLite enables encryption with and without a forced prompt and discards encryption edits',async()=>{
  for (const sqlitePolicy of [false,true]) {
    const f=fixture({initial:[{}],sqlitePolicy});
    const run=(action,operation_id,settings)=>f.run({action,operation_id,connection_id:sqliteId,settings});
    const file={mode:'file',database:'/fixture/example.db',encrypted:true};
    const updated=await run('update_sqlite','encrypted-file',file);
    assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated.error));
    assert.partialDeepStrictEqual(updated.output.settings,{...file,login_prompt:true});
    assert.equal(f.gestures.includes('toggle LoginPrompt'),!sqlitePolicy);
    const cancelled=await run('cancel_sqlite','discard-unencrypted',{mode:'memory',database:'Other',encrypted:false});
    assert.equal(cancelled.status,'SUCCEEDED',JSON.stringify(cancelled.error));
    assert.partialDeepStrictEqual(cancelled.output.settings,{...file,login_prompt:true});
    const disabled=await run('update_sqlite','unencrypted-memory',{mode:'memory',database:'Other',encrypted:false});
    assert.equal(disabled.status,'SUCCEEDED',JSON.stringify(disabled.error));
    assert.partialDeepStrictEqual(disabled.output.settings,{mode:'memory',database:'Other',encrypted:false,login_prompt:false});
    const discarded=await run('cancel_sqlite','discard-encryption',{encrypted:true});
    assert.equal(discarded.status,'SUCCEEDED',JSON.stringify(discarded.error));
    assert.partialDeepStrictEqual(discarded.output.settings,{encrypted:false,login_prompt:false});
  }
});

test('W2 SQLite uses a reopened encrypted card with an enabled password control',async()=>{
  const f=fixture({initial:[{}],sqlitePasswordEnabledOnReopen:true});
  f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
  const flags={encrypted:true,login_prompt:true};
  const run=(action,args={})=>f.run({action,connection_id:sqliteId,operation_id:action,...args});

  const read=await run('read_sqlite');
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.partialDeepStrictEqual(read.output,{settings:flags,enabled:{login:false,password:true}});
  const prompted=await run('test_sqlite');
  assert.equal(prompted.status,'NOT_APPLIED',JSON.stringify(prompted));
  assert.equal(prompted.error.code,'SQLITE_PASSWORD_PROMPT_REQUIRED',JSON.stringify(prompted));
  assert.equal(prompted.effect_possible,false);
  assert.equal(prompted.cleanup_complete,true);
  assert.deepEqual(f.gestures,['test SQLite','password prompt','cancel password prompt','close SQLite error']);

  const blank=await run('test_sqlite',{operation_id:'test-blank',settings:{database:''}});
  assert.equal(blank.status,'SUCCEEDED',JSON.stringify(blank));
  assert.partialDeepStrictEqual(blank.output,{test_passed:false,tested_settings:{...flags,database:''},
    settings:{...flags,database:'old_db'}});
  assert.equal(f.gestures.filter(gesture=>gesture==='password prompt').length,1);

  const updated=await run('update_sqlite',{settings:{timeout:32}});
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.partialDeepStrictEqual(updated.output.settings,{...flags,timeout:32});
  const connected=await run('connect_sqlite');
  assert.equal(connected.status,'SUCCEEDED',JSON.stringify(connected));
  assert.partialDeepStrictEqual(connected.output,{active:true,settings:flags});
  const disconnected=await run('set_active',{operation_id:'disconnect',active:false});
  assert.equal(disconnected.status,'SUCCEEDED',JSON.stringify(disconnected));
  assert.equal(disconnected.output.active,false);
  const activated=await run('set_active',{active:true});
  assert.equal(activated.status,'SUCCEEDED',JSON.stringify(activated));
  assert.equal(activated.output.active,true);
});

test('W2 SQLite ignores a disabled LoginPrompt left checked after disabling encryption',async()=>{
  const f=fixture({initial:[{}],sqliteStickyLoginPrompt:true});
  f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
  const cleared={encrypted:false,login_prompt:false};
  const run=(action,args={})=>f.run({action,connection_id:sqliteId,operation_id:action,...args});

  const decrypted=await run('update_sqlite',{operation_id:'decrypt',settings:cleared});
  assert.equal(decrypted.status,'SUCCEEDED',JSON.stringify(decrypted));
  assert.partialDeepStrictEqual(decrypted.output.settings,cleared);
  assert.partialDeepStrictEqual(f.cards[0].settings,{UseEncryption:false,LoginPrompt:true});
  const read=await run('read_sqlite');
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.partialDeepStrictEqual(read.output,{settings:cleared,enabled:{login_prompt:false}});
  const tested=await run('test_sqlite');
  assert.equal(tested.status,'SUCCEEDED',JSON.stringify(tested));
  assert.partialDeepStrictEqual(tested.output,{test_passed:true,tested_settings:cleared});
  assert.ok(!f.gestures.includes('password prompt'));

  const renamed=await run('update',{database:'new_db'});
  assert.equal(renamed.status,'SUCCEEDED',JSON.stringify(renamed));
  assert.equal(renamed.output.database,'new_db');
  assert.partialDeepStrictEqual(f.cards[0].settings,{UseEncryption:false,LoginPrompt:true});
  const encrypted={encrypted:true,login_prompt:true};
  const restored=await run('update_sqlite',{settings:encrypted});
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.partialDeepStrictEqual(restored.output.settings,{...encrypted,database:'new_db'});
  assert.deepEqual(f.gestures.filter(gesture=>gesture.startsWith('toggle ')),['toggle UseEncryption','toggle UseEncryption']);
});

test('W2 SQLite rejects password arguments and unsafe flag combinations before Studio',async()=>{
  const f=fixture({initial:[{}]});
  for (const settings of [
    {encrypted:false,login_prompt:true},{encrypted:true,login_prompt:false},{login_prompt:false},
    {encrypted:true,password:'fixture input'},
  ]) {
    await assert.rejects(f.run({action:'update_sqlite',connection_id:sqliteId,settings}),/encryption|stored password|schema|password/i);
  }
  assert.equal(f.browserCalls(),0);
});

test('W2 SQLite refuses to use a card with a saved password and permits only edits that repair it',async()=>{
  for (const action of ['update_sqlite','cancel_sqlite','test_sqlite','connect_sqlite','set_active']) {
    const f=fixture({initial:[{}]});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:false};
    const extra=action==='set_active'?{active:true}:action==='connect_sqlite'?{}:
      {settings:action==='test_sqlite'?{encrypted:false}:{timeout:32}};
    const result=await f.run({action,connection_id:sqliteId,...extra});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'SQLITE_SAVED_PASSWORD_UNSUPPORTED');
    assert.equal(result.effect_possible,false);
    assert.deepEqual(f.gestures,[]);
    assert.ok(f.current());
  }
  for (const settings of [{encrypted:false},{login_prompt:true}]) {
    const f=fixture({initial:[{}]});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:false};
    const discarded=await f.run({action:'cancel_sqlite',connection_id:sqliteId,settings});
    assert.equal(discarded.status,'SUCCEEDED',JSON.stringify(discarded));
    assert.partialDeepStrictEqual(discarded.output.settings,{encrypted:true,login_prompt:false});
    const repaired=await f.run({action:'update_sqlite',operation_id:'repair',connection_id:sqliteId,settings});
    assert.equal(repaired.status,'SUCCEEDED',JSON.stringify(repaired));
    assert.partialDeepStrictEqual(repaired.output.settings,settings);
  }
});

test('W2 SQLite blocks mutations when LoginPrompt is checked and enabled without encryption',async()=>{
  for (const [action,args] of [
    ['update',{database:'new_db'}],['set_active',{active:true}],['test_sqlite',{}],
    ['update_sqlite',{settings:{timeout:32}}],['connect_sqlite',{}],
  ]) {
    const f=fixture({initial:[{}],sqliteLoginPromptEnabledWithoutEncryption:true});
    f.cards[0].settings={UseEncryption:false,LoginPrompt:true};
    const result=await f.run({action,connection_id:sqliteId,...args});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.cards[0].data.ConnectionPath,'old_db');
    assert.equal(f.cards[0].data.ConnectionStatus,2);
    assert.deepEqual(f.cards[0].settings,{UseEncryption:false,LoginPrompt:true});
    assert.ok(!f.gestures.some(gesture=>['finish card','test SQLite','connect SQLite'].includes(gesture)));
  }
});

test('W2 SQLite advertises encryption settings and directs password entry to Studio',()=>{
  const {description}=findStudioOp('dock_connection_card').tool;
  assert.match(description,/encrypted: true requires login_prompt: true/u);
  assert.match(description,/stored passwords are unsupported/u);
  assert.match(description,/SQLITE_PASSWORD_PROMPT_REQUIRED.*enter the password directly in Studio.*keep it out of chat/u);
});

for (const [scenario,settings] of [['updating settings',{timeout:32}],['removing encryption',{encrypted:false}]]) {
  test(`W2 SQLite confirms Done through a controller-less tick when ${scenario}`,async()=>{
    const removingEncryption=settings.encrypted===false;
    const f=fixture({initial:[{}],sqliteFinishTransition:true,
      sqlitePolicyError:removingEncryption?'Запрещено отключать запрос пароля':undefined});
    if (removingEncryption) f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
    const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.partialDeepStrictEqual(result.output.settings,settings);
    assert.equal(f.current(),true);
    assert.equal(f.gestures.filter(gesture=>gesture==='finish card').length,1);
  });
}

test('W2 SQLite confirms removal of encryption when the wizard closes during the GUID read',async()=>{
  const f=fixture({initial:[{}],sqliteFinishOnGuid:'same-controller'});
  f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
  const settings={encrypted:false,login_prompt:false};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output.settings,settings);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.gestures,['toggle UseEncryption','finish card']);
});

test('W2 SQLite leaves the change unconfirmed when the active controller changes during the GUID read',async()=>{
  const f=fixture({initial:[{}],sqliteFinishOnGuid:'new-controller'});
  f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
  const settings={encrypted:false,login_prompt:false};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'CONNECTION_CARD_UNCONFIRMED');
  assert.match(result.error.message,/\[stage=sqlite_finish\]/u);
  assert.equal(result.effect_possible,true);
  assert.deepEqual(f.gestures,['toggle UseEncryption','finish card']);
});

test('W2 SQLite acknowledges the policy refusal and retries Done or Test exactly once',async()=>{
  for (const action of ['update_sqlite','test_sqlite']) {
    const f=fixture({initial:[{}],sqlitePolicy:true,sqlitePolicyError:'Запрещено отключать запрос пароля'});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
    const result=await f.run({action,connection_id:sqliteId,settings:{encrypted:false}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(f.gestures,action==='update_sqlite'
      ?['toggle UseEncryption','reject done','close SQLite error','finish card']
      :['toggle UseEncryption','test SQLite','reject test','close SQLite error','test SQLite']);
    assert.equal((result.output.tested_settings??result.output.settings).encrypted,false);
    assert.ok(f.current());
  }
});

test('W2 SQLite does not repeat the policy retry or dispatch after settings drift',async()=>{
  for (const sqlitePolicyAfterOk of ['rejected-again','changed']) {
    const f=fixture({initial:[{}],sqlitePolicyError:'Отключение запроса пароля запрещено',sqlitePolicyAfterOk});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
    const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{encrypted:false}});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.deepEqual(f.gestures,['toggle UseEncryption','reject done','close SQLite error',
      ...(sqlitePolicyAfterOk==='rejected-again'?['reject done']:[])]);
    assert.equal(f.cards[0].settings.UseEncryption,true);
  }
});

test('W2 SQLite does not retry Test or dismiss a foreign Done error when disabling encryption',async()=>{
  for (const action of ['update_sqlite','test_sqlite']) {
    const f=fixture({initial:[{}],sqlitePolicyError:'Не указана строка подключения'});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
    const result=await f.run({action,connection_id:sqliteId,settings:{encrypted:false}});
    if (action==='test_sqlite') {
      assert.equal(result.output.test_passed,false);
      assert.equal(f.gestures.filter(gesture=>gesture==='test SQLite').length,1);
    } else {
      assert.equal(result.status,'AMBIGUOUS');
      assert.deepEqual(f.gestures,['toggle UseEncryption','reject done']);
    }
    assert.equal(f.cards[0].settings.UseEncryption,true);
  }
});

test('W2 SQLite cancels its password prompt and verifies rollback without a possible effect',async()=>{
  for (const settings of [
    {encrypted:true,database:'PromptMemory'},
    {encrypted:true,mode:'file',database:'/fixture/prompt.db',create_if_missing:true},
  ]) {
    const f=fixture({initial:[{}]});
    const result=await f.run({action:'test_sqlite',connection_id:sqliteId,settings});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'SQLITE_PASSWORD_PROMPT_REQUIRED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(f.gestures.slice(-4),['test SQLite','password prompt','cancel password prompt','close SQLite error']);
    const read=await f.run({action:'read_sqlite',operation_id:'after-prompt',connection_id:sqliteId});
    assert.partialDeepStrictEqual(read.output.settings,{mode:'memory',database:'old_db',encrypted:false,login_prompt:false});
  }
});

test('SQLITE-72 reports an empty address error before a password prompt',async()=>{
  const f=fixture({initial:[{}]});
  const result=await f.run({action:'test_sqlite',connection_id:sqliteId,settings:{database:'',encrypted:true}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.test_passed,false);
  assert.partialDeepStrictEqual(result.output.tested_settings,{database:'',encrypted:true,login_prompt:true});
  assert.ok(!f.gestures.includes('password prompt'));
});

test('W2 SQLite leaves a password form untouched when ownership or its controls differ',async()=>{
  for (const sqlitePromptMismatch of ['path','tag','editable-path','login','user','password','apply','cancel','mask','class','modeless','inactive','manager']) {
    const f=fixture({initial:[{}],sqlitePromptMismatch});
    const result=await f.run({action:'test_sqlite',connection_id:sqliteId,settings:{encrypted:true}});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify({sqlitePromptMismatch,result}));
    assert.equal(result.cleanup_complete,false);
    assert.ok(!f.gestures.includes('cancel password prompt'),sqlitePromptMismatch);
  }
});

test('W2 SQLite connects and activates encrypted cards and cancels an unexpected password prompt',async()=>{
  for (const action of ['connect_sqlite','set_active']) {
    for (const sqliteActivationPrompt of [false,true]) {
      const f=fixture({initial:[{}],sqliteActivationPrompt});
      f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
      const args={action,connection_id:sqliteId,...(action==='set_active'?{active:true}:{})};
      const result=await f.run(args);
      if (sqliteActivationPrompt) {
        assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
        assert.equal(result.error.code,'SQLITE_PASSWORD_PROMPT_REQUIRED');
        assert.equal(result.effect_possible,false);
        assert.equal(result.cleanup_complete,true);
        assert.equal(f.cards[0].data.ConnectionStatus,2);
        assert.equal(f.gestures.filter(gesture=>gesture==='cancel password prompt').length,1);
      } else {
        assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
        assert.equal(result.output.active,true);
      }
      assert.ok(f.current());
    }
    const f=fixture({initial:[{memory:false,value:'/fixture/prompt.db'}]});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:true,CreateDBIfNotExists:true};
    const blocked=await f.run({action,connection_id:sqliteId,...(action==='set_active'?{active:true}:{})});
    assert.equal(blocked.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
    assert.deepEqual(f.gestures,[]);
    if (action==='connect_sqlite') {
      const connected=await f.run({action,connection_id:sqliteId,operation_id:'confirmed-creation',
        settings:{create_if_missing:true}});
      assert.equal(connected.status,'SUCCEEDED',JSON.stringify(connected));
      assert.partialDeepStrictEqual(connected.output,{active:true,file_creation_possible:true,
        settings:{encrypted:true,login_prompt:true}});
    }
  }
});

test('W2 SQLite scopes text in GUID receipts and removes SQLite text from action records',async()=>{
  const records=[];
  const title='Fixture stored label', comment='Fixture stored comment', database='private_fixture_db';
  const f=fixture({initial:[{label:title,value:database}],onRecord:record=>records.push(record)});
  f.cards[0].settings={fldDescription:comment};
  const run=(action,selector,settings)=>f.run({operation_id:'sqlite-text-'+f.browserCalls(),action,
    ...selector,...(settings?{settings}:{})});
  const byId={connection_id:sqliteId};
  const read=await run('read_sqlite',byId);
  assert.equal(read.status,'SUCCEEDED');
  for (const key of ['title','comment']) assert.ok(!Object.hasOwn(read.output.settings,key),key);
  assert.partialDeepStrictEqual((await run('read_sqlite',{label:title})).output.settings,{title,comment,database});

  const edit={title:'Fixture requested title',comment:'Fixture requested comment',label_mode:'custom'};
  const tested=await run('test_sqlite',byId,edit);
  assert.equal(tested.status,'SUCCEEDED',JSON.stringify(tested.error));
  assert.partialDeepStrictEqual(tested.output.tested_settings,edit);
  for (const key of ['title','comment']) assert.ok(!Object.hasOwn(tested.output.settings,key),key);
  const canceled=await run('cancel_sqlite',byId,edit);
  assert.equal(canceled.status,'SUCCEEDED',JSON.stringify(canceled.error));
  for (const key of ['title','comment']) assert.ok(!Object.hasOwn(canceled.output.settings,key),key);
  const updated=await run('update_sqlite',byId,edit);
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated.error));
  assert.partialDeepStrictEqual(updated.output.settings,edit);
  const connected=await run('connect_sqlite',byId);
  assert.equal(connected.status,'SUCCEEDED');
  for (const key of ['title','comment']) assert.ok(!Object.hasOwn(connected.output.settings,key),key);

  const recorded=records.find(record=>record.outcome?.output?.tested_settings);
  assert.equal(recorded.outcome.output.tested_settings.label_mode,'custom');
  const log=JSON.stringify(records);
  for (const value of [title,comment,database,edit.title,edit.comment]) assert.ok(!log.includes(value),value);
});

test('W2 SQLite direct matrix runs the registered tool and checks the live result',async()=>{
  const {runMatrix}=await import('./support/studio-live.mjs');
  const f=fixture({initial:[{}]});
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'},execute:f.execute});
  const check={id:'read',tool:'dock_connection_card',args:{action:'read_sqlite',connection_id:sqliteId},
    expected:{settings:{cache_size:1000}}};
  await assert.rejects(runMatrix(runtime,metadata(false).workspacePreparation.state,[check]),/read/);
  assert.ok(f.browserCalls()>0);
});

test('W2 SQLite applies a partial patch, reopens the same card and preserves neighbors',async()=>{
  const f=fixture({initial:[{}, {id:restId,label:'Other',IconCls:restIcon}]});
  const settings={database:'Склад-1',mode:'memory',journal:'wal',cache_size:32,temp:'file',
    single_session:true,timeout:42,comment:'line 1\nline 2',system_tables:true};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,{...settings,clear_pool:false});
  assert.equal(f.cards[0].data.ConnectionPath,settings.database);
  assert.equal(f.cards[1].data.Title,'Other');
  assert.equal(f.gestures.filter(v=>v==='finish card').length,1);
  assert.ok(f.current());
});

test('W2 SQLite selects each requested value after its BoundList expands',async()=>{
  const f=fixture({initial:[{}],comboOpenDelay:80});
  f.cards[0].settings={cbxConnectionTitleMode:0};
  const settings={label_mode:'custom',synchronous:'full',journal:'memory',temp:'memory',like:'unicode'};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,settings);
  const names=['cbxConnectionTitleMode','PragmaSynchronous','PragmaJournalMode','PragmaTempStore','LikeMode'];
  assert.deepEqual(f.gestures.filter(step=>step.startsWith('combo ')),
    names.flatMap(name=>['combo open '+name,'combo select '+name]));
  assert.ok(f.current());
});

test('W2 SQLite refuses a foreign BoundList even when it contains the requested text',async()=>{
  const f=fixture({initial:[{}],foreignComboPicker:'PragmaJournalMode'});
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{journal:'memory'}});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'CONNECTION_CARD_PREFLIGHT');
  assert.match(result.error.message,/\[stage=sqlite_journal\]$/u);
  assert.deepEqual(f.gestures,['combo open PragmaJournalMode']);
  assert.ok(f.current());
});

test('W2 SQLite cancel discards changed mode and fields and verifies the original values',async()=>{
  const f=fixture({initial:[{}]});
  const settings={database:'/fixture/missing.db',mode:'file',journal:'delete',cache_size:0,create_if_missing:true};
  const result=await f.run({action:'cancel_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output,{settings:{mode:'memory',database:'old_db',journal:'default',cache_size:-32}});
  assert.ok(f.gestures.includes('fill path'));
  assert.ok(!f.gestures.includes('finish card'));
  assert.equal(f.cards[0].memory,true);
  assert.ok(f.current());
});

test('W2 SQLite tests a transient file with explicit creation, warns about disk effects and cancels',async()=>{
  const f=fixture({initial:[{}]});
  const settings={mode:'file',database:'/fixture/new.db',create_if_missing:true,journal:'wal'};
  const result=await f.run({action:'test_sqlite',connection_id:sqliteId,settings});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output,{test_passed:true,file_creation_possible:true,journal_change_possible:true,
    settings:{mode:'memory',database:'old_db'},tested_settings:settings});
  assert.equal(f.gestures.filter(value=>value==='test SQLite').length,1);
  assert.ok(!f.gestures.includes('finish card'));
  assert.ok(f.current());
});

test('W2 SQLite selects a preceding journal entry from WAL and verifies its persisted value',async()=>{
  const f=fixture({initial:[{}],journal:5});
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{journal:'persist'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.settings.journal,'persist');
});

test('W2 SQLite distinguishes a rejected test from an uncertain dispatch and discards changes',async()=>{
  const f=fixture({initial:[{}],sqliteError:true});
  const result=await f.run({action:'test_sqlite',connection_id:sqliteId,settings:{mode:'file',database:'/fixture/no.db'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.test_passed,false);
  assert.equal(result.output.file_creation_possible,false);
  assert.equal(result.output.settings.mode,'memory');
  assert.ok(f.current());
});

test('W2 SQLite refuses invalid boundaries before navigation and accepts Studio ID syntax',async()=>{
  const f=fixture({initial:[{}]});
  for (const settings of [{timeout:-1},{timeout:2073601},{cache_size:2147483648},{cache_size:-2147483649},
    {database:'   '},{database:'file:x?key=private'},{title:''},{title:'bad;label'},{label_mode:'auto',title:'manual'},
    {database:'/fixture/../a.db',mode:'file'},{password:'fixture'},{journal:'unknown'}]) {
    await assert.rejects(f.run({action:'update_sqlite',connection_id:sqliteId,settings}));
  }
  assert.equal(f.browserCalls(),0);
  for (const database of ['Ab_1.db','Ab/c','Ab-й','bad id!',':memory:','00123','a'.repeat(512)]) {
    const result=await f.run({operation_id:'id-'+database.length+'-'+f.browserCalls(),action:'update_sqlite',
      connection_id:sqliteId,settings:{database}});
    assert.equal(result.output.settings.database,database);
  }
});

test('W2 SQLite live matrix reports no successful case for a rejected connection test',async()=>{
  const {runMatrix}=await import('./support/studio-live.mjs');
  const f=fixture({initial:[{}],sqliteError:true});
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'},execute:f.execute});
  const step={id:'test',tool:'dock_connection_card',args:{action:'test_sqlite',connection_id:sqliteId},expected:{}};
  await assert.rejects(runMatrix(runtime,metadata(false).workspacePreparation.state,[step]),/test/);
});

test('W2 SQLite does not test file creation implicitly',async()=>{
  const f=fixture({initial:[{value:'/fixture/missing.db',memory:false}]});
  const update=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{create_if_missing:true}});
  assert.equal(update.output.settings.create_if_missing,true);
  const result=await f.run({operation_id:'test-no-permission',action:'test_sqlite',connection_id:sqliteId});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
  assert.ok(!f.gestures.includes('test SQLite'));
  assert.ok(f.current());
});

test('W2 SQLite live matrix reads encrypted settings with and without a forced prompt',async()=>{
  const {sqliteCases}=await import('./support/studio-live-sqlite.mjs');
  const {runMatrix}=await import('./support/studio-live.mjs');
  const step=sqliteCases('/fixture/pilot.db').find(({id})=>id==='read-encrypted');
  for (const sqlitePolicy of [false,true]) {
    const f=fixture({initial:[{label:'SQLitePilot',value:'Pilot'}],sqlitePolicy});
    f.cards[0].settings={UseEncryption:true,LoginPrompt:true};
    const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
      studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'},execute:f.execute});
    const applied=await runMatrix(runtime,metadata(false).workspacePreparation.state,[step]);
    assert.deepEqual(applied,['read-encrypted']);
  }
});

test('W2 SQLite direct run covers the complete set of visible list values and both mode transitions',async()=>{
  const {sqliteCases}=await import('./support/studio-live-sqlite.mjs');
  const f=fixture({initial:[],delayedTitle:true});
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'},execute:f.execute});
  const {runMatrix}=await import('./support/studio-live.mjs');
  const cases=sqliteCases('/fixture/pilot.db');
  const steps=cases.filter(({id})=>id.startsWith('range-')
    || ['create','custom','picker-auto','open-picker','picker-custom','refresh','title','auto'].includes(id));
  assert.ok(steps.some(({id})=>id==='open-picker'));
  const applied=await runMatrix(runtime,metadata(false).workspacePreparation.state,steps);
  assert.equal(applied.length,steps.length);
  assert.equal(f.cards[0].data.Title,'Ab_1.db');
  assert.equal(f.cards[0].memory,true);
  assert.equal(f.cards[0].settings.PragmaJournalMode,0);
  assert.equal(f.cards[0].settings.BusyTimeout,2073600);
});

test('W2 SQLite rejects receipts with a requested value changed or a disk warning suppressed',async()=>{
  const op=findStudioOp('dock_connection_card');
  const settings={mode:'file',database:'/fixture/test.db',create_if_missing:true,journal:'wal'};
  const prepared=op.prepare({...request,action:'test_sqlite',connection_id:sqliteId,settings},
    {studioWorkspace:{metadata:metadata(false),loginomUrl:origin+'/app/'}});
  const result=await fixture({initial:[{}]}).run({action:'test_sqlite',connection_id:sqliteId,settings});
  op.validateReceipt(prepared,result);
  for (const change of [{tested_settings:{...result.output.tested_settings,journal:'delete'}},
    {settings:{...result.output.settings,title:'Saved label'}},
    {tested_settings:{...result.output.tested_settings,comment:'Saved comment'}},
    {file_creation_possible:false},{journal_change_possible:false}]) {
    assert.throws(()=>op.validateReceipt(prepared,{...result,output:{...result.output,...change}}));
  }
});

test('W2 SQLite can return to a pool before enabling cleanup and preserves the prior waiting value',async()=>{
  const f=fixture({initial:[{}]});
  await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{single_session:true}});
  const r=await f.run({operation_id:'pool',action:'update_sqlite',connection_id:sqliteId,
    settings:{single_session:false,clear_pool:true}});
  assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
  assert.partialDeepStrictEqual(r.output.settings,{clear_pool:true,single_session:false,timeout:31});
});

test('W2 SQLite discards an unaccepted warning without forcing an invalid definition',async()=>{
  const f=fixture({initial:[{}],sqliteWarning:true});
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{mode:'file',database:'/fixture/missing.db'}});
  assert.equal(result.error.code,'SQLITE_WIZARD_WARNING');
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(f.gestures.filter(g=>g==='warning').length,1);
  assert.ok(f.current());
  assert.equal(f.cards[0].data.ConnectionPath,'old_db');
});

test('W2 SQLite legacy card edits roll back when Finish reports a warning',async t=>{
  for (const [action,args,rollback] of [
    ['create',{mode:'file',label:'Missing file',database:'/fixture/missing.db'},['open delete','delete card']],
    ['update',{connection_id:sqliteId,database:'new_id'},[]],
  ]) await t.test(action,async()=>{
    const f=fixture({initial:[{}],sqliteWarning:true});
    const result=await f.run({action,...args});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));
    assert.equal(result.error.code,'SQLITE_WIZARD_WARNING');
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.deepEqual(f.gestures.slice(f.gestures.indexOf('warning')),['warning','cancel wizard','confirm cancel',...rollback]);
    assert.deepEqual(f.cards.map(({id,data})=>[id,data.ConnectionPath]),[[sqliteId,'old_db']]);
    assert.equal(f.current(),true);
  });
});

test('W2 SQLite executes Connect from the wizard and verifies the active card icon',async()=>{
  const f=fixture({initial:[{}]});
  const result=await f.run({action:'connect_sqlite',connection_id:sqliteId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.active,true);
  assert.equal(f.cards[0].data.ConnectionStatus,1);
  assert.deepEqual(f.gestures,['connect SQLite']);
  assert.ok(f.current());
});

test('W2 SQLite selects an existing file through the native picker and checks the reopened wizard',async()=>{
  const f=fixture({initial:[{}]});
  const settings={mode:'file',database:'/fixture/example.db'};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings,file_picker:'open'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,settings);
  assert.ok(f.gestures.includes('pick database'));
  assert.ok(!f.gestures.includes('fill path'));
  assert.ok(f.current());
});

test('W2 SQLite cancels the file selection and the edit, even with the wizard masked',async()=>{
  const f=fixture({initial:[{}],xsdMask:'native-modal'});
  const result=await f.run({action:'cancel_sqlite',connection_id:sqliteId,
    settings:{mode:'file',database:'/fixture/example.db'},file_picker:'cancel'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,{mode:'memory',database:'old_db'});
  assert.ok(f.gestures.includes('cancel schema picker'));
  assert.ok(f.current());
});

test('W2 SQLite verifies PRAGMA against one fresh database result, not just the applied wizard settings',async()=>{
  const {verifyPragma}=await import('./support/studio-live-sqlite.mjs');
  const cells=['3.46.1','UTF-8','2','delete','1','1','normal','1'].map(display_text=>({display_text,is_null:false}));
  cells[0]={value:"3.46.1",is_null:false};
  cells[5]={value:"1",is_null:false};
  const port={fresh:true,row_count:1,sample_complete:true,sample:[cells]};
  const validate=()=>verifyPragma({verified:true,ports:[port]},['2','delete','1']);
  validate();
  port.fresh=false;
  assert.throws(validate);
  port.fresh=true;
  cells[3].display_text='wal';
  assert.throws(validate);
  cells[3].display_text='delete';
  cells[5].value='0';
  assert.throws(validate);
});

test('W2 SQLite PRAGMA matrix checks the default cache size after applying zero',async()=>{
  const {sqlitePragmaCases}=await import('./support/studio-live-sqlite.mjs');
  const cases=sqlitePragmaCases();
  const index=cases.findIndex(({id})=>id==='f4');
  assert.equal(cases[index].cache_size,0);
  assert.deepEqual(cases[index].expected,['2','persist','1']);
  assert.match(cases[index].sql,/pragma_cache_size\) = -2000 AS cache_ok/u);
  assert.ok([1,32,-32].includes(cases[index-1].cache_size));
  for (const id of ['after-reset','discarded-wal']) {
    assert.match(cases.find(step=>step.id===id).sql,/pragma_cache_size\) = -2000 AS cache_ok/u);
  }
});

test('W2 SQLite refuses implicit creation on Finish and advertises file side effects before reconnecting',async()=>{
  const f=fixture({initial:[{value:'/fixture/missing.db',memory:false}]});
  const apply=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{create_if_missing:true,journal:'wal'}});
  assert.partialDeepStrictEqual(apply.output,{file_creation_possible:true,journal_change_possible:true});
  const refused=await f.run({operation_id:'edit-existing',action:'update_sqlite',connection_id:sqliteId,settings:{temp:'file'}});
  assert.equal(refused.status,'NOT_APPLIED');
  assert.equal(refused.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
  assert.equal(f.cards[0].settings.PragmaTempStore,undefined);
  assert.ok(f.current());
});

test('W2 SQLite can keep an explicitly unconfigured definition only after its own empty-address warning',async()=>{
  const f=fixture({initial:[{}],sqliteWarning:true});
  const request={action:'update_sqlite',connection_id:sqliteId,accept_empty:true};
  await assert.rejects(f.run({...request,settings:{database:'nonempty'}}));
  const saved=await f.run({...request,settings:{mode:'memory',database:''}});
  assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved.error));
  assert.equal(saved.output.settings.database,'');
  assert.equal(f.cards[0].data.ConnectionPath,'');
  assert.equal(f.gestures.filter(step=>step==='warning').length,1);
  assert.ok(f.current());
});

test('W2 SQLite waits for delayed label changes before Finish and readback',async t=>{
  for (const [name,mode,value,labelMode,args,title] of [
    ['typed file','file','/fixture/old.db',0,{settings:{database:'/fixture/new.sqlite'}},'/fixture/new.sqlite'],
    ['picker file','file','/fixture/old.db',0,{file_picker:'open',settings:{mode:'file',database:'/fixture/new.sqlite'}},'/fixture/new.sqlite'],
    ['picker with custom title','file','/fixture/old.db',0,
      {file_picker:'open',settings:{mode:'file',database:'/fixture/new.sqlite',label_mode:'custom',title:'New cache'}},'New cache'],
    ['typed ID','memory','old_db',0,{settings:{database:'Ab/c'}},'Ab/c'],
    ['switch to auto','memory','Ab_1.db',1,{settings:{label_mode:'auto'}},'Ab_1.db'],
    ['switch file to auto','file','/fixture/old.db',1,{settings:{label_mode:'auto'}},'/fixture/old.db'],
    ['refresh custom','file','/fixture/old.db',1,{refresh_title:true},'SQLite'],
  ]) {
    await t.test(name,async()=>{
      const f=fixture({initial:[{memory:mode==='memory',value}],delayedTitle:true});
      f.cards[0].settings={cbxConnectionTitleMode:labelMode};
      const result=await f.run({action:'update_sqlite',label:'Cache',...args});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
      assert.partialDeepStrictEqual(result.output.settings,{...args.settings,title});
      assert.equal(f.cards[0].data.Title,title);
      assert.equal(f.gestures.filter(name=>name==='finish card').length,1);
    });
  }
});

test('W2 SQLite refreshes the title through its own trigger and keeps custom mode',async()=>{
  const f=fixture({initial:[{}]});
  const result=await f.run({action:'update_sqlite',label:'Cache',refresh_title:true,settings:{label_mode:'custom'}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.partialDeepStrictEqual(result.output.settings,{title:'SQLite',label_mode:'custom'});
  assert.equal(f.gestures.filter(name=>name==='refresh title').length,1);
  assert.equal(f.cards[0].data.Title,'SQLite');
});

test('W2 SQLite commits Russian decimal input through Tab and verifies cleared numeric fields as zero',async()=>{
  const f=fixture({initial:[{}]});
  const edit=(operation_id,value)=>f.run({operation_id,action:'update_sqlite',connection_id:sqliteId,
    settings:{cache_size:value,timeout:value}});
  assert.partialDeepStrictEqual((await edit('fraction',1.5)).output.settings,{cache_size:2,timeout:2});
  assert.ok(f.gestures.includes('number 1,5'));
  assert.partialDeepStrictEqual((await edit('clear','')).output.settings,{cache_size:0,timeout:0});
  assert.ok(f.gestures.includes('number '));
  await assert.rejects(edit('invalid','10.5'));
});

test('W2 SQLite uses the numeric editor decimal separator even in the Russian interface',async()=>{
  const f=fixture({initial:[{}],decimalSeparator:'.'});
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{cache_size:1.5}});
  assert.equal(result.output.settings?.cache_size,2);
  assert.ok(f.gestures.includes('number 1.5'));
});

test('W2 SQLite reads disabled client and pool controls without reading password or hidden fields',async()=>{
  const f=fixture({initial:[{}]});
  await f.run({action:'update_sqlite',connection_id:sqliteId,settings:{single_session:true}});
  const result=await f.run({operation_id:'available',action:'read_sqlite',connection_id:sqliteId});
  assert.equal(result.output.settings.without_client,false);
  assert.partialDeepStrictEqual(result.output.enabled,{without_client:false,clear_pool:false,timeout:true});
  assert.ok(!Object.hasOwn(result.output.settings,'password'));
  await assert.rejects(f.run({operation_id:'immutable',action:'update_sqlite',connection_id:sqliteId,settings:{without_client:true}}));
});

test('W2 SQLite closes its own file dialog on rejected input without opening the wrong path',async()=>{
  const f=fixture({initial:[{}],xsdPickerFailure:'native-value'});
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,file_picker:'open',
    settings:{mode:'file',database:'/fixture/own.db'}});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(f.cards[0].data.ConnectionPath,'old_db');
  assert.ok(f.gestures.includes('cancel schema picker'));
  assert.ok(f.current());
});

test('W2 SQLite can cancel the native picker without supplying a filename',async()=>{
  const f=fixture({initial:[{}]});
  const result=await f.run({action:'cancel_sqlite',connection_id:sqliteId,settings:{mode:'file'},file_picker:'cancel'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.settings.database,'old_db');
  assert.ok(f.current());
});

test('W2 SQLite keeps a whitespace-only memory ID distinct from an empty definition on explicit request',async()=>{
  const f=fixture({initial:[{}],sqliteError:true});
  const settings={mode:'memory',database:'   '};
  const result=await f.run({action:'update_sqlite',connection_id:sqliteId,settings,accept_empty:true});
  assert.equal(result.output.settings.database,'   ');
  const check=await f.run({action:'test_sqlite',connection_id:sqliteId,operation_id:'check-spaces'});
  assert.equal(check.output.test_passed,false);
  assert.equal(check.output.settings.database,'   ');
  assert.ok(f.current());
});

test('W2 SQLite Connect requires fresh permission for an existing create-if-missing flag',async()=>{
  const f=fixture({initial:[{memory:false,value:'/fixture/test.db'}]});
  const settings={create_if_missing:true};
  await f.run({action:'update_sqlite',connection_id:sqliteId,settings});
  const connect={action:'connect_sqlite',connection_id:sqliteId};
  const refused=await f.run({...connect,operation_id:'no-create'});
  assert.equal(refused.error.code,'SQLITE_CREATION_REQUIRES_PERMISSION');
  assert.ok(!f.gestures.includes('connect SQLite'));
  const confirmed=await f.run({...connect,operation_id:'allow-create',settings});
  assert.equal(confirmed.output.active,true);
  assert.equal(confirmed.output.file_creation_possible,true);
  assert.ok(f.current());
});
