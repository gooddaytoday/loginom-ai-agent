import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {Page} from '../../../packages/loginom-runtime/client/test/support/executor-fixture.mjs';
import {verifyStaticSourceBytes,observeExportDestinations} from '../static-source-proof.mjs';
import {inspectSavedLgd} from '../lgd-cold.mjs';

const build='7.5.0-beta+build.8672',otherBuild='7.5.0-beta+build.8673',origin='https://loginom.invalid';
const loadRuntime=name=>import(new URL('../../../packages/loginom-runtime/'+name,import.meta.url));

async function csvFixture(t,liveBuild){
 const output=await mkdtemp(join(tmpdir(),'cold-source-pin-'));
 t.after(()=>rm(output,{recursive:true,force:true}));
 const page=new Page(),account='own',name='source.csv',path='/'+account+'/'+name,bytes=Buffer.from('Id\n1\n');
 page.app.Version=liveBuild;
 const tid=page.prefix+';FileStorageForm;colName_'+name;
 const elements=page.elements.bind(page),observe=page.uiSnapshot.bind(page);
 page.elements=()=>[...elements(),page.element(tid,{label:name,kind:'file'})];
 page.uiSnapshot=()=>{
  const state=observe();
  state.loginom_build=page.app.Version;
  state.file_storage={status:'observed',directory:'/'+account};
  state.ui.elements.find(e=>e.tid===tid).storage_entry={kind:'file',bytes:bytes.length,bytes_source:'native_file_store'};
  state.ui.elements.push({ref:'navigation',tid:page.prefix+';NavigationBar;NavigationPanel'});
  return state;
 };
 let download,clicks=0,outcome;
 page.waitForEvent=async()=>new Promise(resolve=>{download=resolve;});
 page.mouse.click=async()=>{
  clicks++;
  download({url:()=>origin+'/download',suggestedFilename:()=>name,saveAs:p=>writeFile(p,bytes),failure:async()=>null});
 };
 const columns=[{name:'Id',label:'Id',type:'integer'}],sha256=createHash('sha256').update(bytes).digest('hex');
 const options={load:loadRuntime,runtime:{observe:async()=>({status:'SUCCEEDED',output:page.uiSnapshot()})},
  execute:async code=>{outcome=await page.execute(code);return outcome;},
  sources:{imports:[{configuration:{source:{source_path:path},output_mapping:{fields:columns}}}]},
  allowed:[{bytes:bytes.length,sha256,columns}],account,origin,output};
 const check=async(proof,matches)=>{
  if(matches){
   const verified=(await proof).get(path);
   assert.equal(verified.sha256,sha256);
   assert.equal(verified.bytes,bytes.length);
   assert.equal(verified.bytes_verified,true);
   assert.equal(clicks,1);
   return;
  }
  await assert.rejects(proof,/source download unconfirmed/);
  assert.equal(outcome.error.code,'DOWNLOAD_CONTEXT_CHANGED');
  assert.equal(outcome.trace[0].checks.build,false);
  assert.equal(clicks,0);
 };
 return {options,check};
}

for(const liveBuild of [build,otherBuild])test('cold CSV source download checks the catalog pin against '+liveBuild,async t=>{
 const {options,check}=await csvFixture(t,liveBuild);
 await check(verifyStaticSourceBytes({...options,build}),liveBuild===build);
});

for(const reader of ['ambiguous-headers-cold-check','matrix-cold-check','txt-cold-check'])
for(const liveBuild of ['7.4.2','7.4.3'])test(reader+' checks saved bytes against '+liveBuild,async t=>{
 const {options,check}=await csvFixture(t,liveBuild);
 const lines=(await readFile(new URL('../../../docs/node-development/nodes/text-import/acceptance/'+reader+'.mjs',import.meta.url),'utf8')).split('\n').map(line=>line.trim());
 // Exercise the caller's actual admission, runtime and download arguments.
 // The fixture changes the observed version at the file read, after admission.
 const calls=[];
 const exports={
  ...options,expected:{source:options.allowed[0],columns:options.allowed[0].columns},columns:options.allowed[0].columns,
  catalog:{actions:[]},selectors:{selectors:[]},session:'cold',record:()=>{},store:{},storageDirectories:{},
  saved:{path:'/own/fixture.lgp'},config:{loginom_url:origin},page:{url:()=>origin+'/app/'},
  bindPrepared:async value=>value,
  makeWorkspacePrepareCode:args=>{calls.push(args.compatibility);return null;},
  createNodeTargetBrowserAdapter:args=>calls.push(args.build),
  createCandidateNodeSupport:args=>{calls.push(args.targetBuild);return {};},
  createActionRuntime:args=>{calls.push(args.targetBuild);return options.runtime;},
  execute:code=>code===null?Promise.resolve({}):options.execute(code),
  verifyStaticSourceBytes,
 };
 const statements=['identity','prepared','adapter','runtime','proofs'].map(name=>{
  const line=lines.find(line=>line.startsWith('const '+name+'='));
  assert.ok(line,name);
  return name==='proofs'?'onIdentity(identity.loginomBuild);\n'+line:line;
 });
 const pin=lines.filter(line=>/^const (compatibility|build)=/.test(line));
 const proof=runInNewContext(`(async()=>{${[...pin,...statements].join('\n')}
  return proofs;})()`,{...exports,onIdentity:value=>calls.push(value)});
 await check(proof,liveBuild==='7.4.2');
 assert.deepEqual(calls.slice(1),['7.4.2','7.4.2','7.4.2','7.4.2']);
 assert.deepEqual({...calls[0]},{loginom_build:'7.4.2',platform:'linux',browser:'chromium'});
});

for(const variant of ['LGD filename','export destination'])
for(const liveBuild of [build,otherBuild])test('cold '+variant+' variable mapping checks the catalog pin against '+liveBuild,async()=>{
 const ref={document_id:'doc',workflow_id:'wf',node_id:'node'};
 const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'home',label:'Workflow'}]};
 const exportDestination=variant==='export destination',target={type:exportDestination?'exports.lgd':'imports.lgd',ref};
 const graph={workflow_ref,nodes:[target],variable_links:[{target:ref.node_id,kind:'variables',input:0}]};
 const context={...ref,verified:true,surface:'graph',locked:false,tid:'node-tid'};
 const channel={revealGraphNode:async()=>{},observe:async()=>({prepared_node_context:context,
  active_identity:'Workflow',workflow_navigation:{status:'observed',path:workflow_ref.navigation_path},
  wizard:{status:'absent'},ui:{masks:[],dialogs:[],elements:[
   {tid:context.tid,graph_node:{part:'body'},interaction:{state:'point_observed'}},
   {tid:context.tid+';Setting',allowed_actions:['begin_wizard'],interaction:{state:'point_observed'}}
  ]}})};
 const helpers={'client/lib/node-wizard-open.mjs':{openPreparedWizard:()=>assert.fail('stopped before the settings wizard')},
  'client/lib/node-wizard-close.mjs':{closePreparedWizard:async()=>({verified:true,settings_applied:false})},
  'client/lib/node-graph-selection.mjs':{selectPreparedGraphNode:async()=>{}}};
 // Run the real port-opening guard, stopping before inventory or gestures.
 const beyondPin='fixture reached native workflow lookup';
 const document={querySelectorAll:()=>{throw Error(beyondPin);}};
 const env={document,location:{origin},bg:{app:{Version:liveBuild}},
  __loginomDockPreparationV1:{document,id:ref.document_id,receipts:new Map()}};
 const page={evaluate:async(fn,arg)=>arg?.task
  ?runInNewContext('('+fn.toString()+')(arg)',{...env,arg}):context};
 let outcome;
 const execute=async code=>{
  if(code==='async page=>new URL(page.url()).origin')return origin;
  outcome=await runInNewContext('('+code+')(page)',{page});
  return outcome;
 };
 const options={load:name=>helpers[name]??loadRuntime(name),graph,channelFor:()=>channel,execute,origin,build};
 await assert.rejects(exportDestination?observeExportDestinations(options):inspectSavedLgd({...options,expected:{lgd:{source_variable:'SourceFile'}}}),
  exportDestination?/saved LGD variables unavailable/:/LGD_COLD_VARIABLE_MAPPING/);
 assert.equal(outcome.error,liveBuild===build?beyondPin:'Port opening document changed');
 assert.equal(outcome.effect_possible,false);
});
