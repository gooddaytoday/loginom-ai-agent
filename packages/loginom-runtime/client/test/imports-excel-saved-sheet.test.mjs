import test from 'node:test';
import assert from 'node:assert/strict';
import {excelConfigureCapability} from '../lib/imports-excel-procedure.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const columns=[{name:'Id',label:'Id',type:'integer'},{name:'Amount',label:'Amount',type:'integer'}];
const BY_NUMBER='По номеру',BY_NAME='По имени',NAMED='Именованный диапазон';
// The source page of a saved import. onPath mimics Loginom re-reading the new file; refuse is its error on Next.
function wizard(excel,{saved={method:BY_NAME,sheet:'Sales'},existing=true,onPath,refuse,unlisted}={}){
 const root='MF;TF;WizrdMCF',file=root+';ImportExcelFilePreviewWizard;',defs=root+';ImportExcelColumnDefsWizard;',grid=defs+'ColumnDefsTuning;grdSettings;grd-1';
 const method=file+'cbbTableNamingMethod;ValueControl',table=file+'cbbTableName;ValueContainer;cbx',path=file+'edtFileName;ValueControl';
 const checks={[file+'chkAllRows;ValueControl']:saved.extend??false,[file+'chkUsedRange;ValueControl']:true};
 let stage=0,target,open=null,failed=false;const clicks=[];
 const values=new Map([[path,'/own/in/old.xlsx'],[method,saved.method],[table,saved.sheet],
  [file+'cbbActionBlankRow;ValueControl','Импортировать'],[file+'edtTitleRowCount;ValueControl','1'],[defs+'cbbAutoDetectColumnsMode;ValueControl','Нет']]);
 const fields=columns.map(f=>({...f,type:'Целый',data_kind:'Непрерывный',used:true}));
 const locator=tid=>({count:async()=>tid==='masks'||unlisted&&tid.endsWith(';boundlist;'+unlisted)?0:1,locator:()=>locator(tid),getByRole:(_,{name})=>locator(open+';boundlist;'+name),
  inputValue:async()=>values.get(tid)??'',fill:async v=>{values.set(tid,String(v));if(tid===path)onPath?.({set:(m,s)=>{values.set(method,m);values.set(table,s);}});},press:async()=>{},
  getAttribute:async()=>'Sheet is missing',
  evaluate:async fn=>{const code=fn.toString();if(code.includes('getBoundingClientRect')){target=tid;return{x:1,y:1};}
   if(code.includes('x-form-cb-checked'))return checks[tid];return true;},
  isVisible:async()=>tid===root+';btnError'?failed:tid===path?stage===0:tid===file+'edtFileName;VariableControl'?false
   :tid.endsWith(';boundlist')?open!==null&&tid===open+';boundlist':tid===grid?stage===1:tid.includes('ColumnsMappingEngineOutputPortWizard')?stage===2:tid===root+';DoneWizard'?stage===3:true});
 const source=()=>({source_path:values.get(path),sheet_method:values.get(method),sheet:values.get(table),
  ...(values.get(method)===NAMED?{named_range:values.get(table),extend_range:checks[file+'chkAllRows;ValueControl']}:{}),
  header_rows:1,whole_sheet:checks[file+'chkUsedRange;ValueControl'],blank_rows:'Импортировать'});
 const page={locator:s=>s.startsWith('.x-mask')?locator('masks'):locator(JSON.parse(s.slice('[data-tid='.length,-1))),
  mouse:{click:async()=>{clicks.push(target);if(target===root+';btnNext'){if(stage===0&&refuse)failed=true;else stage++;}
   else if(target.endsWith(';trg_picker'))open=target.slice(0,-';trg_picker'.length);
   else if(target.includes(';boundlist;')){const [owner,name]=target.split(';boundlist;');values.set(owner,name);open=null;}
   else if(target.endsWith(';DisplayEl'))checks[target.slice(0,-';DisplayEl'.length)]^=true;}},
  evaluate:async(fn,arg)=>arg?.grid?structuredClone(fields):arg?.file?source():arg?.origin?true:stage,waitForTimeout:async()=>{}};
 const t={deadline:Date.now()+10000,document_id:'doc',workflow_ref:{prefix:'MF;TF'},node:{document_id:'doc',workflow_id:'wf',node_id:'excel'},
  excel:{source_path:'/own/in/new.xlsx',header_rows:1,columns,...excel},origin:'https://test',reaction_ms:100,...(existing?{existing:true}:{})};
 return {clicks,file,run:()=>excelConfigureCapability(page,t,async()=>({verified:true,surface:'wizard',node_id:'excel'}))};
}
const selection=r=>[r.configuration.source.sheet_method,r.configuration.source.sheet];

for(const saved of [{method:BY_NAME,sheet:'Sales'},{method:BY_NUMBER,sheet:'3'}])
test('an edit without a sheet keeps the saved selection: '+saved.method,async()=>{
 const w=wizard({},{saved}),r=await w.run();
 assert.equal(r.verified,true,r.error);assert.deepEqual(selection(r),[saved.method,saved.sheet]);
});
for(const extend of [true,false])
test('an edit without a sheet keeps the saved named range and its extension: '+extend,async()=>{
 const w=wizard({},{saved:{method:NAMED,sheet:'SalesRange',extend}}),r=await w.run();
 assert.equal(r.verified,true,r.error);assert.deepEqual(selection(r),[NAMED,'SalesRange']);
 assert.equal(r.configuration.source.extend_range,extend);assert.ok(!w.clicks.some(c=>c.includes(';chk')));
});
test('a selection Loginom resets for the new file is put back',async()=>{
 const w=wizard({},{onPath:f=>f.set(BY_NUMBER,'1')}),r=await w.run();
 assert.equal(r.verified,true,r.error);assert.deepEqual(selection(r),[BY_NAME,'Sales']);
});
test('a new file without the saved sheet is refused with its name',async()=>{
 const r=await wizard({},{refuse:true}).run();
 assert.equal(r.verified,false);assert.match(r.error,/saved worksheet "Sales".*Sheet is missing/);
});
test('a new file without the saved named range is refused with its name, not waited for until the deadline',async()=>{
 const w=wizard({},{saved:{method:NAMED,sheet:'SalesRange'},onPath:f=>f.set(NAMED,''),unlisted:'SalesRange'}),started=Date.now(),r=await w.run();
 assert.equal(r.verified,false);assert.match(r.error,/saved named range "SalesRange".*does not list/);
 assert.ok(Date.now()-started<5000);
});
test('a failure on a later page is not blamed on the kept sheet',async()=>{
 const r=await wizard({columns:[...columns,{name:'Extra',label:'Extra',type:'integer'}]}).run();
 assert.equal(r.verified,false);assert.match(r.error,/explicit columns/);assert.doesNotMatch(r.error,/saved worksheet/);
});
test('a new node takes the first sheet, an explicit sheet replaces the saved one',async()=>{
 const fresh=await wizard({},{existing:false,saved:{method:BY_NUMBER,sheet:'3'}}).run();
 assert.equal(fresh.verified,true,fresh.error);assert.deepEqual(selection(fresh),[BY_NUMBER,'1']);
 const named=await wizard({sheet_name:'Data'}).run();
 assert.equal(named.verified,true,named.error);assert.deepEqual(selection(named),[BY_NAME,'Data']);
});

for(const kind of ['new','existing'])test('the wizard step is told whether the '+kind+' Excel node has a saved selection',async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'excel'},request={target:{kind,type:'imports.excel'},document_id:'doc',parameters:{excel:{}},
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF',navigation_path:[{tid:'crumb',label:'flow'}]}};
 const actions=[];let step;
 const operation={id:'op',parameters:request,deadline:Date.now()+10000,nodeApply:{request,node,phases:[],signature:'s'}};
 const driver=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyDriverFactory({operation,now:Date.now,receiptOptions:()=>({}),
  onRecord:async e=>{if(e.phase==='node_step_prepared'){step=e;actions.push(e.action);}return structuredClone(e);},
  execute:async()=>({status:'SUCCEEDED',operation_id:step.internal_operation_id,action_key:'node.excel.configure.internal',cleanup_complete:true,effect_possible:false,output:{verified:true,configuration:{}}})});
 await driver.configureCalculator({document_id:'doc',workflow_ref:request.workflow_ref,node,deadline:operation.deadline},{excel:{source_path:'/own/in/new.xlsx'}});
 assert.equal(actions[0].existing===true,kind==='existing');
});
