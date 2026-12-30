import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {actionReply,createBridge} from '../lib/bridge.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {makePackageCleanupCode} from '../lib/package-cleanup.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {installLogoutMenu} from './support/logout-menu.mjs';

const op=findStudioOp('dock_visualizer_card');
const request={operation_id:'open-card',document_id:'doc',workflow_id:'flow',node_id:'node',
  output_port:'Output_Data-0',kind:'table'};
const portGuid='11111111-1111-1111-1111-111111111111';
const cardGuid='22222222-2222-2222-2222-222222222222';
const modes={
  table:['Таблица',class BrowseViewVendor {}, class BrowseView {}],
  statistics:['Статистика',class StatViewVendor {}, class StatView {}],
  quality:['Качество данных',class QualityViewVendor {}, class QualityView {}],
};

function fixture({kind='table',outputPort=request.output_port,active=true,socketActive=true,
  lostReply=false,lostAdd=false,existing=false,qualityReady=false,sortingStalls=false,largeCells=false,escapedCells=false,
  delayedLaunch=false, selectedBeforeLaunch=false, redrawnVariable=false, loseOutputTid=false,
  selectionClickRequired=false, redrawLaunch=false, launchOverlay=null, bodyOverlay=false, replaceOutput=false, socketError=null,
  outputTidMissing=false, nestedTable=false, reuseRows=false, alternateCache=false, missingRows=false, pagedTable=false,
  pageRowIndex=(index,offset)=>offset+index,
  qualityInnerTarget=false, qualityStalls=false, nestedQuality=false, lateQuality=false, statisticsVariant='native'}={}) {
  const gestures=[];
  const origin='https://studio.example';
  const prefix='MF;TF-1', viewTid=prefix+';ViewsForm';
  const workflowRef={workflow_id:'flow',prefix,tab_tid:'scenario-tab',
    navigation_path:[{tid:'scenario-crumb',label:'Сценарий'}]};
  const elements=[];
  const components=new Map();
  const element=(tid,parent=null,{shown=()=>true,text=''}={})=>{
    const el={tid,parent,id:'elt-'+elements.length,textContent:text,isConnected:true,
      getAttribute:key=>key==='data-tid'?el.tid:null,
      classList:{contains:key=>tid==='scenario-tab'&&key==='x-tab-active'},
      checkVisibility:()=>el.isConnected&&shown()&&(!parent||parent.checkVisibility()),
      contains:child=>!!child&&(child===el||el.contains(child.parent)),
      closest:selector=>selector==='[data-tid]'?(tid?el:parent?.closest(selector)):null,
      getBoundingClientRect:()=>({x:0,y:0,width:40,height:40}),
      querySelectorAll:query=>elements.filter(child=>child.isConnected&&child!==el&&el.contains(child)
        && (query==='[data-tid]'?child.tid:query==='[data-tid='+JSON.stringify(child.tid)+']'
          || query.startsWith('[data-tid$=')&&child.tid?.endsWith(JSON.parse(query.slice(11,-1)))))};
    elements.push(el);
    return el;
  };
  const dom=el=>({el:{dom:el}});
  const tabEl=element('scenario-tab'), crumb=element('scenario-crumb');
  const graph=element(prefix+';ModelForm;cmpDiagram');
  Object.assign(graph,{scrollLeft:10,scrollTop:5});
  const overlay=element(null,graph);
  const nodeTid=prefix+';Graph;Source';
  let launchPolls=0, launchRequested=false, selectedCells=[];
  const drawing=element(nodeTid,graph), output=element(redrawnVariable||outputTidMissing?null:nodeTid+';'+outputPort,graph);
  if (selectionClickRequired) drawing.getBoundingClientRect=()=>({x:0,y:0,width:56,height:104});
  let launch, launchIcon;
  function drawLaunch() {
    if (launch) launch.isConnected=false;
    launch=element(nodeTid+';Visualizers',graph,{shown:()=>!delayedLaunch || launchRequested && !launchPolls});
    launch.getBoundingClientRect=()=>({x:50,y:0,width:20,height:20});
    launchIcon=element(null,launch);
    gesture(launch,()=>{gestures.push('ViewsForm');tab.Controller.FController=views;tab.Controller.Node.data.node=tree;});
  }
  const packagePath='/fixtures/table.lgp';
  const pkg={ReadOnly:false,PackageFileName:packagePath,Package:{},HasRunningNodes:()=>false};
  const workflow={ParentNode:pkg};
  const socket={Status:Promise.resolve(socketActive?3:2)};
  const node={FGuid:'node',FRunning:!active,data:{Status:Promise.resolve(active?4:2)},FCell:{}};
  if (!delayedLaunch || selectedBeforeLaunch) selectedCells=[node.FCell];
  const port={FGuid:portGuid,parent:node,FCell:{parent:node.FCell},FType:1,
    FSubType:outputPort.startsWith('Output_Var-')?3:1,data:{Socket:Promise.resolve(socket)}};
  const controlCell={parent:node.FCell};
  node.FPorts=[{FCollection:[port]}];
  const rects=new Map([[node.FCell,drawing],[port.FCell,output]]);
  const tree={ParentNode:workflow,FGuid:'node',FModelNode:node.data};
  class ModelForm {}
  class ViewsForm {}
  const scenario=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[node]},
    TestIdentifier:{GetId:cell=>cell===port.FCell?nodeTid+';'+outputPort:cell===controlCell?nodeTid+';Visualizers':null},
    FmxGraph:{container:graph,getSelectionCells:()=>selectedCells,
      getCellAt:(x,y)=>x>=60 && x<=80 && y>=5 && y<=25
        ?launchOverlay==='owned'?controlCell:port.FCell:bodyOverlay?node.FCell:null,
      view:{getState:cell=>launchPolls && cell===node.FCell?null:{shape:{node:rects.get(cell)}}}}}});
  const tab={Controller:{FController:scenario,Node:{data:{node:workflow}}}};
  const root=element(viewTid,null,{shown:()=>tab.Controller.FController===views});
  const settingsVisible=()=>!views.FActiveViewGuid;
  const panel=element(viewTid+';cntPorts;'+portGuid,root,{shown:settingsVisible});
  const [caption,Vendor,View]=modes[kind];
  const vendorEl=element(viewTid+';colVendors_Визуализаторы>Табличное_представление>'+caption.replaceAll(' ','_')+';TreeText',
    root,{shown:settingsVisible});
  const add=element(viewTid+';ViewerAddCard',panel);
  const portPanel=dom(panel);
  const selected=[];
  const views=Object.assign(new ViewsForm(),{FView:dom(root),FModelNode:node.data,
    FCardsContextMenu:{},FViewDescList:{},FPortList:{[portGuid]:{Type:0,Panel:portPanel}},
    Items:{pnlVendors:{...dom(vendorEl),getSelectionModel:()=>({getSelection:()=>selected})}}});
  const gesture=(el,fn,method='click')=>{
    el[method]=async ({trial}={})=>{
      if (!el.checkVisibility()) throw Error('Element not actionably visible');
      if (!trial) await fn();
    };
  };
  gesture(drawing,()=>{if (!selectionClickRequired) {launchRequested=true;launchPolls=2;}},'hover');
  gesture(drawing,()=>{
    gestures.push('select node');
    selectedCells=[node.FCell];
    launchRequested=true;
    launchPolls=2;
  });
  drawLaunch();
  gesture(crumb,()=>{gestures.push('scenario');views.FActiveViewGuid=null;tab.Controller.FController=scenario;tab.Controller.Node.data.node=workflow;});
  gesture(vendorEl,()=>{gestures.push('vendor');selected[0]={data:{text:caption,vendor:{}}};});

  let calculationPolls=0, qualityMaskPolls=0, qualityButton, qualityTarget, qualityMetricPolls=0, finishSort, finishPage;
  function addCard() {
    const card=element(viewTid+';ViewerCard',panel);
    const base=Object.assign(new View(),{FStatus:4});
    const body=element(viewTid+';'+base.constructor.name,root,{shown:()=>views.FActiveViewGuid===cardGuid});
    base.FView=dom(body);
    views.FViewDescList[cardGuid]={PortPanel:portPanel,Vendor:new Vendor(),ViewerCard:{FView:dom(card)},BaseView:base};
    gesture(card,()=>{
      gestures.push('open card');
      views.FActiveViewGuid=cardGuid;
      if (qualityInnerTarget) qualityMaskPolls=2;
    },'dblclick');
    if (kind==='table') {
      const rowValues=pagedTable?Array.from({length:8},(_,i)=>i):[3,1,2], order=[];
      const rowCount=pagedTable?1_000_013:largeCells?12:rowValues.length;
      const pageValues=(offset,direction)=>rowValues.map(index=>direction==='DESC'?rowCount-1-offset-index:offset+index);
      const columnNames=largeCells?['Value','Label','A','B','C','D','E']:['Value','Label'];
      const makeRows=(values,offset=0)=>values.map((n,index)=>({isModel:true,data:{$RowIndex:pageRowIndex(index,offset),
        ...Object.fromEntries(columnNames.map(name=>[name,{ValueText:name==='Value'?String(n):largeCells?(escapedCells?'\x00':'x').repeat(120):'row '+n}]))}}));
      const proxy={FRequiredPrepareViewData:false,FViewDataInvalid:false,FTotalRowCount:rowCount,FPageIndex:0,
        FPageSize:pagedTable?50_000:100};
      const store={$className:'Ext.data.BufferedStore', totalCount:Math.min(proxy.FPageSize,rowCount),
        data:{_pageSize:100,map:{1:{value:makeRows(largeCells?Array.from({length:rowCount},(_,i)=>i):rowValues)}}},
        isLoading:()=>false,getSorters:()=>({getRange:()=>order})};
      if (missingRows) delete store.data.map['1'];
      if (alternateCache) {
        const {value}=store.data.map['1'];
        store.data={};
        store.getAt=index=>value[index];
      }
      const columns=columnNames.map(name=>({...dom(element(name,body,{text:name})),dataIndex:name,
        getSortParam:()=>nestedTable?'native-sort-param':name,isSortable:()=>true,sort(direction){
          gestures.push(name+' '+direction);
          order[0]={getProperty:()=>name,getDirection:()=>nestedTable?direction.toLowerCase():direction};
          if (sortingStalls) return;
          if (pagedTable) {
            proxy.FPageIndex=0;
            store.totalCount=proxy.FPageSize;
            store.data.map['1'].value=makeRows(pageValues(0,direction));
            return;
          }
          const values=direction==='ASC'?[1,2,3]:[3,2,1];
          if (!reuseRows) store.data.map['1'].value=makeRows(values);
          else {
            proxy.FViewDataInvalid=true;
            finishSort=()=>{
              const rows=store.data.map['1'].value;
              rows.splice(0,rows.length,...values.map(value=>rows.find(row=>row.data.Value.ValueText===String(value))));
              rows.forEach((row,index)=>{row.data.$RowIndex=index;});
              proxy.FViewDataInvalid=false;
              if (nestedTable) store.loadCount++;
            };
          }
        }}));
      const getStore=()=>store, headerCt={getGridColumns:()=>columns};
      if (nestedTable) {
        const locked=element(body.tid+';grdData;grd;tbl',body);
        const normal=element(body.tid+';grdData;grd-1;tbl',body);
        components.set(locked.id,{...dom(locked),getStore});
        components.set(normal.id,{...dom(normal),getStore,headerCt});
        store.loadCount=1;
      } else base.Items={grdData:{getStore,normalGrid:{headerCt}}};
      Object.assign(base,{
        FBrowseViewDataProxyController:proxy,FBrowseViewDataSourceController:{FDataStore:store},
        FBrowseViewColumnsController:{FColumnNames:columns.map(c=>c.dataIndex)}});
      if (pagedTable) {
        base.FBrowseViewPagingPanel={Owner:base,SetPageIndex(index){
          gestures.push('page '+(index+1));
          proxy.FPageIndex=index;
          proxy.FRequiredPrepareViewData=true;
          proxy.FViewDataInvalid=true;
          store.isLoading=()=>true;
          finishPage=()=>{
            proxy.FRequiredPrepareViewData=false;
            proxy.FViewDataInvalid=false;
            store.isLoading=()=>false;
            finishPage=()=>{
              const offset=index*proxy.FPageSize;
              store.totalCount=Math.min(proxy.FPageSize,rowCount-offset);
              store.data.map['1'].value=makeRows(pageValues(offset,order[0]?.getDirection()),offset);
            };
          };
        }};
      }
    }
    if (kind==='statistics') {
      const items=[{data:{Name:'Value',DisplayName:'Value',Min:1,Max:3,Mean:2,NullCount:0,UniqueCount:3,Statuses:[0,0,0,0,0]}}];
      Object.assign(base,{Items:{lblRowCount:dom(element('lblRowCount',body))},FRowCount:3,
        FStatisticsStore:{getData:()=>({items}),isLoading:()=>false}});
      const {data}=items[0];
      if (statisticsVariant!=='native') delete data.UniqueCount;
      if (statisticsVariant==='alternate') data.DistinctCount=3;
      if (statisticsVariant==='direct') data.UniqueValuesCount=3;
      if (statisticsVariant==='nan') data.UniqueCount=NaN;
      if (statisticsVariant==='formatted') data.Strings=[null,null,null,null,'3'];
      if (['grid','uncomputed','blank'].includes(statisticsVariant)) {
        const grid=element(body.tid+';grdStatisticsInColumns',body);
        const column={...dom(element(grid.tid+';svitUniqueCount',grid)),dataIndex:'svitUniqueCount'};
        const row={data:{Statistics:items[0]}};
        const cell=element(null,grid,{text:statisticsVariant==='blank'?' ':'3'});
        base.Items.grdStatisticsInColumns={...dom(grid),getStore:()=>({getData:()=>({items:[row]})}),
          getVisibleColumnManager:()=>({getColumns:()=>[column]}),
          getView:()=>({getCell:(record,header)=>record===row && header===column?cell:null})};
        if (statisticsVariant==='uncomputed') Object.assign(data,{UniqueCount:3,Statuses:[0,0,0,0,2]});
      }
    }
    if (kind==='quality') {
      const toolbar=nestedQuality?element(body.tid+';toolbar',body):body;
      const button=element(toolbar.tid+';btnCalculateQualityStatistics',toolbar,{shown:()=>!base.FReadyFlag && !base.FCalculating});
      const inner=qualityInnerTarget||nestedQuality?element(null,button):null;
      qualityButton=button;
      qualityTarget=inner??button;
      button.getBoundingClientRect=()=>({x:100,y:0,width:120,height:40});
      if (inner) inner.getBoundingClientRect=()=>({x:105,y:5,width:40,height:30});
      const report={columns:'2',rows:'3',filled:'100,00%',complete:'100,00%',useful:'2 из 2',rpv:'1,5'};
      const buttonCmp={...dom(button),btnEl:qualityInnerTarget?{dom:inner}:undefined,
        getItemId:()=> 'btnCalculateQualityStatistics',isDisabled:()=>false};
      const store={getById:key=>({data:{ProgressValue:{Text:base.FReadyFlag?report[key]:'Не вычислено'}}})};
      if (nestedQuality) {
        const grid=element(body.tid+';qualityPanel;grdDataSetQuality',body);
        const text=(key,field)=>({[field]:base.FReadyFlag && (key!=='rpv'||!qualityMetricPolls)?report[key]:'Не вычислено'});
        store.getById=()=>null;
        store.getData=()=>({items:[
          {data:{Type:'rpv',...text('rpv','DisplayValue')}},
          {data:{ID:'rows',...text('rows','ProgressValue')}},
          {data:{Metric:'columns',...text('columns','ValueText')}},
          {data:{Id:'useful',...text('useful','DisplayValue')}},
          {data:{Type:'filled',...text('filled','ValueText')}},
          {data:{Id:'complete',...text('complete','ProgressValue')}},
        ]});
        components.set(grid.id,{...dom(grid),getStore:()=>store});
        components.set(button.id,buttonCmp);
      } else Object.assign(base,{FReadyFlag:qualityReady,FCalculating:false,FDataSetQualityStore:store,FColumnsStatsStore:{isLoading:()=>false},
        Items:{grdDataSetQuality:{getStore:()=>store},btnCalculateQualityStatistics:buttonCmp}});
      if (lateQuality) {
        store.isLoading=()=>false;
        store.getById=()=>null;
        store.getData=()=>({items:!base.FReadyFlag || qualityMetricPolls>=4?[]:[
          ...Object.keys(report).reverse().map(key=>({data:{ParamId:key,ProgressValue:{
            Text:qualityMetricPolls===3 && key==='rpv'?'Не вычислено':
              qualityMetricPolls===2 && key==='rpv'?'1,0':report[key],
          }}})),
          {data:{ParamId:'other',ProgressValue:{Text:'0'}}},
        ]});
      }
      base.SetReadyFlag=function(value){gestures.push('clear quality readiness');this.FReadyFlag=value;};
      if (inner) gesture(button,()=>{});
      gesture(qualityTarget,()=>{
        gestures.push('btnCalculateQualityStatistics');
        base.FCalculating=true;
        if (!qualityStalls) calculationPolls=2;
      });
    }
  }
  if (existing) addCard();
  gesture(add,()=>{
    gestures.push('Add');
    addCard();
    if (lostAdd) throw Error('Add acknowledgement lost');
  });

  let packageOpen=true, loggedOut=false;
  const connection={Connected:true,UserName:'worker',Session:{IsPackageModified:async()=>false}};
  const mapTree={FServerConnection:connection,HasRunningNodes:()=>false,
    PackageNodes:{get Count(){return Number(packageOpen);},Items:()=>pkg},
    async ClosePackage(target,suppressEvents,processAfterCall){
      assert.equal(target,pkg);
      assert.equal(target.ReadOnly,false);
      assert.equal(suppressEvents,false);
      assert.equal(processAfterCall,true);
      assert.equal(tab.Controller.FController,scenario);
      gestures.push('ClosePackage');
      packageOpen=tabEl.isConnected=false;
      return true;
    }};
  const app={Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{
    Items:{Workspace:{getActiveTab:()=>tab}},FMapTree:mapTree}}}};
  const document={contains:el=>elements.includes(el)&&el.isConnected,
    querySelectorAll:selector=>elements.filter(el=>el.isConnected&&selector==='[data-tid='+JSON.stringify(el.tid)+']'),
    elementFromPoint:(x,y)=>x>=100?(!qualityMaskPolls && qualityTarget?.checkVisibility()
      ?x>=105 && x<=145 && y>=5 && y<=35?qualityTarget:qualityButton
      :root):
      x>=50?(launch.checkVisibility() && (x!==60 || y!==10)?launchOverlay?overlay:launchIcon:graph):
      bodyOverlay?overlay:
      selectionClickRequired?(y>35 && y<38?drawing:graph):
      x===20 && y===20?graph:drawing};
  const original={phase:'verified',workflowId:'flow',tab:tabEl,packageNode:pkg,stepWorkflowNode:workflow,
    request:JSON.stringify({session:'session'}),stepSession:{account:'worker',connection,nativeSession:connection.Session}};
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'prepare',
    state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,package_ref:{read_only:false},loginom_account:'worker',
      target:{loginom_build:'7.4.2'}}}};
  let clock=globalThis.Date.now();
  const Date=class extends globalThis.Date {static now(){return clock;}};
  const browser={Date,Map,TextEncoder,document,location:{origin,pathname:'/app/'},__loginomDockPreparationV1:{document,id:'doc',receipts:new Map([['prepare',original]])},
    innerWidth:800,innerHeight:600,getComputedStyle:el=>({visibility:el.checkVisibility()?'visible':'hidden'}),
    bg:{app,ext:{IsInitialOrderSorter:()=>false,IsStubSorterConfig:()=>false,
      grid:{column:nestedTable?{}:{Sort:(column,direction)=>column.sort(direction)}}},
      TBGStatViewIndicatorType:{svitMin:0,svitMax:1,svitMean:2,svitNullCount:3,
        ...(statisticsVariant==='alternate'?{svitDistinctCount:4}:statisticsVariant==='direct'?{}:{svitUniqueCount:4})},
      TBGDataSetQuality:{dsqColCount:'columns',dsqRowCount:'rows',dsqFullColumns:'filled',dsqFullRecords:'complete',
        dsqUsefulColumns:'useful',dsqIndexRPV:'rpv'}},
    Ext:{getCmp:id=>id===crumb.id?{...dom(crumb),_node:{data:{node:workflow}}}:components.get(id)},
  };
  function handle(value) {
    return {evaluate:async(fn,input)=>{
      if (input?.stage==='visualizers' && input.expected && redrawLaunch) {
        redrawLaunch=false;
        drawLaunch();
      }
      return fn(value,{...input,expected:input?.expected?.native??input?.expected});
    },
      evaluateHandle:async(fn,input)=>{
        const result=await fn(value,input);
        if (input.stage==='visualizers' && loseOutputTid) output.tid=null;
        if (input.stage==='visualizers' && replaceOutput) port.FCell={parent:node.FCell};
        if (input.stage==='visualizers' && socketError)
          Object.defineProperty(port.data,'Socket',{get(){throw Error(socketError);}});
        return handle(result);
      },dispose:async()=>{},
      asElement:()=>value?.isConnected?{native:value,click:value.click,dblclick:value.dblclick,hover:value.hover}:null};
  }
  const page={
    evaluate:async(fn,arg)=>runInNewContext('('+fn.toString()+')',browser)(arg),
    evaluateHandle:async(fn,arg)=>handle(await runInNewContext('('+fn.toString()+')',browser)(arg)),
    waitForFunction:async(fn,arg)=>{
      for (let poll=0;poll<5;poll++) if (await page.evaluate(fn,arg)) return;
      throw Error('Timed out waiting for package close');
    },
    locator:selector=>({
      click:async()=>assert.match(selector,/btnAvatar/),
      waitFor:async()=>assert.equal(tabEl.isConnected,false),
      locator:()=>({waitFor:async()=>assert.equal(loggedOut,true)}),
      isVisible:async()=>!loggedOut,
    }),
    mouse:{
      move:async (x,y)=>{
        const hit=document.elementFromPoint(x,y);
        if (hit===drawing || bodyOverlay && hit===overlay) await drawing.hover();
      },
      click:async (x,y)=>{
        const hit=document.elementFromPoint(x,y);
        assert.ok(hit===launchIcon||hit===drawing||hit===qualityTarget||hit===overlay && launchOverlay==='owned');
        await (hit===launchIcon||hit===overlay?launch:hit).click();
      },
    },
    waitForTimeout:async ms=>{
      clock+=ms;
      if (finishSort) {
        finishSort();
        finishSort=null;
      }
      if (finishPage) {
        const update=finishPage;
        finishPage=null;
        update();
      }
      if (launchPolls) launchPolls--;
      if (qualityMaskPolls) qualityMaskPolls--;
      if (qualityMetricPolls) qualityMetricPolls--;
      if (calculationPolls && !--calculationPolls) {
        const base=views.FViewDescList[cardGuid].BaseView;
        base.FReadyFlag=true;
        base.FCalculating=nestedQuality?undefined:false;
        if (lateQuality || nestedQuality) qualityMetricPolls=lateQuality?5:2;
      }
    },
  };
  installLogoutMenu(page,document,()=>connection.UserName,()=>{
    loggedOut=true;
    gestures.push('LogOut');
  });
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},
    execute:async code=>{
      const result=await runInNewContext(code,{Date})(page);
      if (lostReply&&!code.includes('"receipt_read":true')) throw Error('Lost MCP response');
      return structuredClone(result);
    },
  });
  return {runtime,gestures,views,run:(override={})=>runtime.runStudioOp(op,{...request,kind,output_port:outputPort,...override}),
    async shutdown(){
      await runtime.closeNodeOperations();
      assert.equal(runtime.hasUnsettledWork(),false);
      runtime.assertPreparationAllowed();
      clock=globalThis.Date.now();
      const code=makePackageCleanupCode({sessionId:'session',documentId:'doc',account:'worker',tabTid:tabEl.tid,
        packagePath,loginomUrl:origin+'/app/',loginomBuild:'7.4.2',cliDiscard:'no_mutations'});
      const result=await runInNewContext(code,{Date})(page);
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.package_closed,true);
      assert.equal(result.logged_out,true);
      assert.equal(pkg.ReadOnly,false);
      assert.deepEqual(gestures.slice(-2),['ClosePackage','LogOut']);
      assert.ok(!gestures.some(gesture=>/save/i.test(gesture)));
    }};
}

test('VIEW-02 creates one Table, opens it and reports native columns and rows',async()=>{
  assert.equal(op?.enabled({userProfile:true}),true);
  const f=fixture();
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.table.columns,[{name:'Value',label:'Value'},{name:'Label',label:'Label'}]);
  assert.deepEqual(result.output.table.rows,[['3','row 3'],['1','row 1'],['2','row 2']]);
  assert.equal(result.output.created,true);
  assert.equal(result.output.port_guid,portGuid);
  assert.equal(result.output.view_guid,cardGuid);
  assert.equal(f.views.FActiveViewGuid,cardGuid);
  assert.deepEqual(await f.run(),result);
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card']);
});

test('VIEW-05 opens Visualizers on a selected node when only the SVG toolbar is available',async()=>{
  const f=fixture({kind:'statistics',existing:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['ViewsForm','open card']);
});

for (const options of [{loseOutputTid:true},{outputTidMissing:true}])
test('VIEW-05 opens Visualizers with the output SVG data-tid removed '+(options.loseOutputTid?'after admission':'before admission'),async()=>{
  const f=fixture({kind:'statistics',existing:true,...options});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.port_guid,portGuid);
  assert.deepEqual(f.gestures,['ViewsForm','open card']);
});

test('VIEW-05 hovers the native node beneath its overlay and waits for Visualizers',async()=>{
  const f=fixture({kind:'statistics',existing:true,delayedLaunch:true,selectedBeforeLaunch:true,bodyOverlay:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['ViewsForm','open card']);
});

test('VIEW-02 clicks the exposed icon of an already selected, partly covered node to reveal Visualizers',async()=>{
  const f=fixture({delayedLaunch:true,selectedBeforeLaunch:true,selectionClickRequired:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['select node','ViewsForm','vendor','Add','open card']);
});

test('VIEW-05 opens exactly once when mxGraph replaces the captured Visualizers SVG',async()=>{
  const f=fixture({kind:'statistics',existing:true,redrawLaunch:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['ViewsForm','open card']);
});

test('VIEW-05 resolves an overlay hit to the native Visualizers cell',async()=>{
  const f=fixture({kind:'statistics',existing:true,launchOverlay:'owned'});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['ViewsForm','open card']);
});

for (const [options,reason,point] of [
  [{replaceOutput:true},'port_changed',true],
  [{launchOverlay:'foreign'},'hit_test',false],
  [{socketError:'private synthetic browser exception'},'verification_failed',true],
]) test('preflight reports safe diagnostics for '+reason,async()=>{
  const f=fixture(options);
  const result=await f.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.error.code,'VISUALIZER_PREFLIGHT');
  assert.match(result.error.message,new RegExp(
    'reason='+reason+' selected=true vis_count=1 vis_point='+point+'\\.$'));
  assert.doesNotMatch(result.error.message,/Source|private synthetic browser exception/);
  assert.ok(!f.gestures.includes('ViewsForm'));
});

for (const selectedBeforeLaunch of [false,true]) test('VIEW-02 waits for Visualizers through an asynchronous redraw'+
  (selectedBeforeLaunch?' on an already selected node':' after selection'),async()=>{
  const f=fixture({delayedLaunch:true,selectedBeforeLaunch});
  const sort={column:'Value',direction:'desc'};
  const result=await f.run({sort});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.created,true);
  assert.deepEqual(result.output.sort,sort);
  assert.deepEqual(result.output.table.rows.map(row=>row[0]),['3','2','1']);
  assert.deepEqual(f.gestures,[
    'select node','ViewsForm','vendor','Add','open card','Value DESC',
  ]);
});

test('VIEW-03 sorts the same existing Table both ways and verifies the returned order',async()=>{
  const f=fixture({existing:true});
  for (const [direction,values] of [['desc',['3','2','1']],['asc',['1','2','3']]]) {
    const sort={column:'Value',direction};
    const result=await f.run({operation_id:direction,view_guid:cardGuid,sort});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.table.rows.map(row=>row[0]),values);
    assert.deepEqual(result.output.sort,sort);
    assert.equal(result.output.created,false);
  }
  assert.deepEqual(f.gestures,['ViewsForm','open card','Value DESC','scenario','ViewsForm','open card','Value ASC']);
});

for (const nestedTable of [true,false]) test('VIEW-02 sorts reused BufferedStore records from '+
  (nestedTable?'the locked and normal DOM views':'the native Items grid without a load counter'),async()=>{
  const f=fixture({nestedTable,reuseRows:true});
  const sort={column:'Value',direction:'asc'};
  const result=await f.run({sort});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.sort,sort);
  assert.deepEqual(result.output.table,{
    columns:[{name:'Value',label:'Value'},{name:'Label',label:'Label'}],
    rows:[['1','row 1'],['2','row 2'],['3','row 3']],
    row_count:3,column_count:2,row_offset:0,truncated:false,
  });
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card','Value ASC']);
});

test('VIEW-02 reads the locked Table via getAt when the cache lacks the native page map',async()=>{
  const result=await fixture({nestedTable:true,alternateCache:true}).run();
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.deepEqual(result.output.table.rows,[['3','row 3'],['1','row 1'],['2','row 2']]);
});

test('VIEW-02 reads pages 2 and 21 with absolute row indexes and returns to the scenario',async()=>{
  const f=fixture({pagedTable:true,existing:true});
  for (const [page,offset] of [[2,50_000],[21,1_000_000],[1,0]]) {
    const result=await f.run({operation_id:'read-page-'+page,...(page===1?{}:{page}),return_to_scenario:true});
    assert.equal(result.phase,'verified',JSON.stringify(result));
    assert.equal(result.output.table.row_offset,offset);
    assert.deepEqual(result.output.table.rows.map(row=>row[0]),Array.from({length:8},(_,index)=>String(offset+index)));
    assert.equal(result.output.returned_to_scenario,true);
    assert.equal(f.views.FActiveViewGuid,null);
  }
  assert.deepEqual(f.gestures,[2,21,1].flatMap(page=>['ViewsForm','open card','page '+page,'scenario']));
  await f.shutdown();
});

for (const [page,offset] of [[2,50_000],[21,1_000_000]]) test('VIEW-02 reads page '+page+' with page-relative row indexes',async()=>{
  const f=fixture({pagedTable:true,existing:true,pageRowIndex:index=>index});
  const result=await f.run({page});
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.equal(result.output.table.row_offset,offset);
  assert.deepEqual(result.output.table.rows.map(row=>row[0]),Array.from({length:8},(_,index)=>String(offset+index)));
});

for (const [indexMode,pageRowIndex] of [
  ['absolute then page-relative',(index,offset)=>offset && index<4?offset+index:index],
  ['page-relative then absolute',(index,offset)=>offset && index>=4?offset+index:index],
  ['foreign',(index,offset)=>offset && index===7?offset-1:offset+index],
]) test('VIEW-02 refuses page 2 with '+indexMode+' row indexes and allows shutdown without saving',async()=>{
  const f=fixture({pagedTable:true,existing:true,pageRowIndex});
  const result=await f.run({page:2});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.output.table,undefined);
  assert.equal(result.error.code,'VISUALIZER_TABLE_UNAVAILABLE');
  await f.shutdown();
});

test('VIEW-03 reads the requested page after a sort resets the native Table to page 1',async()=>{
  const f=fixture({pagedTable:true,existing:true});
  assert.equal((await f.run({page:21})).output.table.row_offset,1_000_000);
  const sort={column:'Value',direction:'desc'};
  const result=await f.run({operation_id:'sort-page-21',page:21,sort});
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.equal(result.output.table.row_offset,1_000_000);
  assert.deepEqual(result.output.table.rows.map(row=>row[0]),['12','11','10','9','8','7','6','5']);
  assert.deepEqual(result.output.sort,sort);
  assert.deepEqual(f.gestures.slice(-2),['Value DESC','page 21']);
});

for (const existing of [true,false]) test('VIEW-02 refuses a page beyond the native row count on an '+
  (existing?'existing':'added')+' Table',async()=>{
  const f=fixture({pagedTable:true,existing});
  const result=await f.run({page:22,return_to_scenario:true});
  assert.equal(result.status,existing?'NOT_APPLIED':'FAILED',JSON.stringify(result));
  assert.equal(result.error?.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  if (!existing) {
    assert.equal(result.phase,'card_created');
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,true);
    assert.equal(result.output.created,true);
    assert.equal(result.output.view_guid,cardGuid);
    assert.equal(result.output.table_error.code,'VISUALIZER_PAGE_OUT_OF_RANGE');
  }
  assert.deepEqual(f.gestures,['ViewsForm',...(existing?[]:['vendor','Add']),'open card','scenario']);
});

test('VIEW-03 lets a corrected sort reuse the Table created for an unavailable column',async()=>{
  const f=fixture();
  const unavailable=await f.run({sort:{column:'Missing',direction:'asc'}});
  const sort={column:'Value',direction:'asc'};
  const result=await f.run({operation_id:'retry-sort',view_guid:cardGuid,sort});

  assert.equal(unavailable.status,'FAILED');
  assert.equal(unavailable.error?.code,'VISUALIZER_COLUMN_UNAVAILABLE');
  assert.equal(unavailable.phase,'card_created');
  assert.equal(unavailable.cleanup_complete,true);
  assert.equal(unavailable.effect_possible,true);
  assert.equal(unavailable.output.created,true);
  assert.equal(unavailable.output.view_guid,cardGuid);
  assert.equal(unavailable.output.sort_error.code,'VISUALIZER_COLUMN_UNAVAILABLE');
  assert.equal(Object.hasOwn(unavailable.output,'sort'),false);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.created,false);
  assert.equal(result.output.view_guid,cardGuid);
  assert.deepEqual(result.output.sort,sort);
  assert.deepEqual(result.output.table.rows.map(row=>row[0]),['1','2','3']);
  assert.deepEqual((await f.runtime.inspect({operationId:request.operation_id})).output.outcome,unavailable);
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card','scenario','ViewsForm','open card','Value ASC']);
});

for (const existing of [false,true]) test('VIEW-02 reports a stale sort and permits saved-package shutdown on an '+
  (existing?'existing':'added')+' Table',async()=>{
  const f=fixture({existing,sortingStalls:true});
  const result=await f.run({sort:{column:'Value',direction:'asc'}});
  assert.equal(result.status,'FAILED',JSON.stringify(result));
  assert.equal(result.phase,existing?'snapshot_unavailable':'card_created');
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,true);
  assert.equal(result.output.created,!existing);
  assert.equal(result.output.table,undefined);
  assert.equal(result.output.sort,undefined);
  assert.equal(result.error?.code,'VISUALIZER_TABLE_UNAVAILABLE');
  assert.equal(result.error?.message,result.output.table_error.message);
  const {code,message}=result.output.table_error;
  assert.equal(code,'VISUALIZER_TABLE_UNAVAILABLE');
  assert.match(message,/stage=snapshot reason=sort_refresh/);
  for (const field of ['has_grid=true','has_store=true','loading=false','view_invalid=false','req_prepare=false',
    'applied=true','sorter_count=1','total_count=3','row_count=3','has_records=true']) assert.ok(message.includes(field),message);
  assert.doesNotMatch(message,/Value|row [123]/);
  assert.equal((await f.runtime.inspect({operationId:request.operation_id})).output.state,'resolved');
  assert.deepEqual(f.gestures,['ViewsForm',...(existing?[]:['vendor','Add']),'open card','Value ASC','scenario']);
  await f.shutdown();
});

test('VIEW-02 reports missing rows after opening a Table without sorting and permits shutdown',async()=>{
  const f=fixture({nestedTable:true,missingRows:true});
  const result=await f.run();
  assert.equal(result.status,'FAILED',JSON.stringify(result));
  assert.equal(result.error?.code,'VISUALIZER_TABLE_UNAVAILABLE');
  assert.equal(result.phase,'card_created',JSON.stringify(result));
  assert.equal(result.output.table,undefined);
  assert.match(result.error.message,/stage=snapshot reason=rows_unavailable .*row_count=3 has_records=false/);
  assert.match(result.output.table_error.message,/stage=snapshot reason=rows_unavailable .*row_count=3 has_records=false/);
  await f.shutdown();
});

test('VIEW-05 reads min, max and mean from StatView',async()=>{
  const f=fixture({kind:'statistics'});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.statistics.row_count,3);
  assert.deepEqual(result.output.statistics.fields,[{
    name:'Value',label:'Value',min:1,max:3,mean:2,null_count:0,unique_count:3,
  }]);
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card']);
});

for (const [statisticsVariant,expected] of [
  ['alternate',3],['direct',3],['formatted',3],['grid',3],['uncomputed',null],['blank',null],['nan',null],
]) test('VIEW-05 reads the native unique count for '+statisticsVariant,async()=>{
  const result=await fixture({kind:'statistics',statisticsVariant}).run();
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.equal(result.output.statistics.fields[0].unique_count,expected);
});

for (const existing of [false,true]) test('VIEW-06 clicks Calculate and waits for QualityView'+(existing?' on an existing card':''),async()=>{
  const f=fixture({kind:'quality',existing,qualityReady:existing,qualityInnerTarget:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.quality,{columns:'2',rows:'3',full_columns:'100,00%',full_records:'100,00%',useful_columns:'2 из 2',rpv:'1,5'});
  assert.deepEqual(f.gestures,existing?['ViewsForm','open card','clear quality readiness','btnCalculateQualityStatistics']:
    ['ViewsForm','vendor','Add','open card','btnCalculateQualityStatistics']);
});

test('VIEW-06 calculates six metrics through nested QualityView controls with unset initial flags',async()=>{
  const f=fixture({kind:'quality',nestedQuality:true});
  const result=await f.run();
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.deepEqual(result.output.quality,{columns:'2',rows:'3',full_columns:'100,00%',full_records:'100,00%',useful_columns:'2 из 2',rpv:'1,5'});
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card','btnCalculateQualityStatistics']);
});

test('VIEW-06 waits for all six late metrics to stabilize on the first calculation',async()=>{
  const f=fixture({kind:'quality',lateQuality:true});
  const result=await f.run({return_to_scenario:true});
  assert.equal(result.phase,'verified',JSON.stringify(result));
  assert.deepEqual(result.output.quality,{columns:'2',rows:'3',full_columns:'100,00%',full_records:'100,00%',useful_columns:'2 из 2',rpv:'1,5'});
  assert.equal(result.output.returned_to_scenario,true);
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card','btnCalculateQualityStatistics','scenario']);
});

for (const existing of [true,false]) test('VIEW-06 allows teardown after stalled calculation on an '+(existing?'existing':'added')+' card',async()=>{
  const f=fixture({kind:'quality',existing,qualityStalls:true});
  const result=await f.run();
  assert.equal(result.status,existing?'NOT_APPLIED':'FAILED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,!existing);
  assert.equal(result.error?.code,'VISUALIZER_QUALITY_UNAVAILABLE');
  assert.match(result.error.message,/stage=snapshot reason=calculating has_btn=true has_store=true ready_flag=(false|unset) calculating=true metric_count=0/);
  assert.doesNotMatch(result.error.message,/Не вычислено|100,00%/);
  if (!existing) {
    assert.equal(result.phase,'card_created');
    assert.equal(result.output.created,true);
    assert.equal(result.output.view_guid,cardGuid);
    assert.equal(result.output.quality_error.code,'VISUALIZER_QUALITY_UNAVAILABLE');
    assert.equal(result.output.quality_error.message,result.error.message);
  }
  assert.deepEqual(Object.keys(f.views.FViewDescList),[cardGuid]);
  assert.deepEqual(f.gestures,[
    'ViewsForm',...(existing?[]:['vendor','Add']),'open card','btnCalculateQualityStatistics','scenario',
  ]);
  assert.equal(f.views.FActiveViewGuid,null);
  assert.equal((await f.runtime.inspect({operationId:request.operation_id})).output.state,'resolved');
  await f.shutdown();
});

test('bridge confirms a verified FAILED visualizer card creation as an unsaved mutation without blocking shutdown',async t=>{
  const origin='https://studio.example';
  const packagePath='/fixtures/table.lgp';
  const workflowRef={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'scenario-tab',
    navigation_path:[{tid:'scenario-crumb',label:'Сценарий'}]};
  const metadata={
    client:'test',clientRevision:'d'.repeat(64),sessionId:'session',workspaceReady:true,
    skillRevision:'a'.repeat(64),workflowRef,targetIdentity:{loginom_build:'7.4.2'},
    storageBinding:{document_id:'doc',loginom_account:'worker',
      directories:{packages:'/fixtures',inputs:'/fixtures',exports:'/fixtures'}},
    workspacePreparation:{operation_id:'open',attempted:true,state:{
      status:'READY',document_id:'doc',session_id:'session',loginom_account:'worker',
      package_ref:{path:packagePath,read_only:false},workflow_ref:workflowRef,
      target:{loginom_build:'7.4.2'},
    }},
  };
  const directory=await mkdtemp(join(tmpdir(),'studio-visualizer-card-bridge-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const resources=await createBundledSkillFixture(t);
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'visualizer-card-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[
    {name:'browser_run_code_unsafe',inputSchema:{type:'object'}},
  ]}));
  let discardPolicy;
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const {code}=params.arguments;
    if (code.includes('function closeOwnedPackage')) {
      const options=JSON.parse(code.match(/\)\(page,(\{[^\n]+\}),\d+\)$/)[1]);
      discardPolicy=options.cliDiscard;
      return {content:[{type:'text',text:JSON.stringify({
        version:1,session_id:options.sessionId,document_id:options.documentId,
        account:options.account,package_path:options.packagePath,status:'SUCCEEDED',reason:null,
        package_closed:true,logged_out:true,unsaved_changes_discarded:true,
        unsaved_mutations_discarded:options.cliDiscard==='unsaved_mutations',packages_before:1,packages_after:0,
      })}]};
    }
    if (code.includes('"operation_id":"own-save"')) {
      const preparing=code.includes('"mode":"prepare"');
      return {content:[{type:'text',text:JSON.stringify({
        action_key:'package.save_checkpoint',action_revision:'2',operation_id:'own-save',
        status:preparing?'NOT_APPLIED':'SUCCEEDED',phase:preparing?'prepared':'verified',
        effect_possible:!preparing,cleanup_complete:true,error:null,trace:[],
        ...(preparing?{checkpoint:{workflow_ref:workflowRef},output:{}}:{output:{
          package_ref:{kind:'package',path:packagePath,active_identity:packagePath},reopened:false,
          workflow_preserved:true,save_completed:true,persisted_content_verified:false,
        }}),
      })}]};
    }
    const err={code:'VISUALIZER_QUALITY_UNAVAILABLE',message:'stage=snapshot reason=calculating'};
    return {content:[{type:'text',text:JSON.stringify({
      status:'FAILED',action_key:'visualizer.card',action_revision:'1',operation_id:'failed-quality',
      phase:'card_created',effect_possible:true,cleanup_complete:true,error:err,trace:[],
      output:{document_id:'doc',workflow_id:'flow',node_id:'node',output_port:'Output_Data-0',
        kind:'quality',port_guid:portGuid,view_guid:cardGuid,created:true,quality_error:err},
    })}]};
  });
  const [browserTransport,browserServer]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'visualizer-agent',version:'1'});
  let bridge;
  try {
    await browser.connect(browserServer);
    bridge=await createBridge({
      mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:origin+'/app/',stateDir:directory,resources:resources.resources,
      closeSavedPackageOnShutdown:true,
      actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256,
    },{
      directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),
      save:async()=>{},
    },{browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(agentTransport),bridge.server.connect(bridgeTransport)]);
    const save=await client.callTool({name:'dock_action_run',arguments:{
      operation_id:'own-save',action_key:'package.save_checkpoint',
      parameters:{path:packagePath,conflict_policy:'replace'},
    }});
    assert.equal(JSON.parse(save.content[0].text).status,'SUCCEEDED',JSON.stringify(save));
    const reply=await client.callTool({name:'dock_visualizer_card',arguments:{
      ...request,operation_id:'failed-quality',kind:'quality',
    }});
    assert.equal(reply.structuredContent?.status,'FAILED',JSON.stringify(reply));
    assert.equal(reply.structuredContent?.error?.code,'VISUALIZER_QUALITY_UNAVAILABLE');
    assert.equal(bridge.hasUnsettledWork(),false);
    const {package_cleanup:cleanup}=await bridge.close();
    assert.equal(cleanup.save_operation_id,'own-save');
    assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
    assert.equal(discardPolicy,'unsaved_mutations');
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});

for (const [options,code] of [
  [{outputPort:'Output_Var-0'},'VISUALIZER_VARIABLE_PORT'],
  [{outputPort:'Output_Var-0',redrawnVariable:true},'VISUALIZER_VARIABLE_PORT'],
  [{outputPort:'Output_DataTree-0'},'VISUALIZER_TREE_PORT'],
  [{active:false},'VISUALIZER_INACTIVE'],
  [{socketActive:false},'VISUALIZER_INACTIVE'],
]) test('refuses '+JSON.stringify(options)+' before changing Studio',async()=>{
  const f=fixture(options);
  const result=await f.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  if (code==='VISUALIZER_TREE_PORT') assert.match(result.error.message,/Быстрый просмотр/);
  assert.deepEqual(f.gestures,[]);
});

test('an uncertain Add is never reissued, even under a different operation ID',async()=>{
  const f=fixture({lostAdd:true});
  const result=await f.run();
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(await f.run(),result);
  await assert.rejects(f.run({operation_id:'repeat-add'}),/pending Dock operation/);
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add']);
});

test('inspection reconciles a lost MCP result without reissuing Add',async()=>{
  const f=fixture({lostReply:true});
  assert.equal((await f.run()).status,'AMBIGUOUS');
  assert.equal((await f.runtime.inspect({operationId:request.operation_id})).output.outcome.status,'SUCCEEDED');
  assert.deepEqual(f.gestures,['ViewsForm','vendor','Add','open card']);
});

test('preview limits and the Dock schema fit their budgets',async()=>{
  assert.ok(op.tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<=20_000);
  const f=fixture({largeCells:true});
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.table.rows.length,8);
  assert.equal(result.output.table.columns.length,6);
  assert.equal(result.output.table.rows[0][1].length,96);
  assert.equal(result.output.table.truncated,true);
  const escaped=await fixture({largeCells:true,escapedCells:true}).run();
  assert.equal(escaped.status,'SUCCEEDED',JSON.stringify(escaped));
  assert.ok(escaped.output.table.rows.length>0&&escaped.output.table.rows.length<8);
  const compact=compactActionResult(escaped);
  const wire={...actionReply(compact,{userProfile:true}),structuredContent:compact};
  assert.ok(Buffer.byteLength(JSON.stringify(wire))<=46_000);
});
