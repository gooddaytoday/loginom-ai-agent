import {observeSavedExecNode,observeExecNodeProcesses} from './execnode-audit.mjs';
import {observeSupernodeSaved,observeLoopForSaved} from './supernode-audit.mjs';
import {verifyN18JavascriptStep} from './n18-cold.mjs';
import {observeSortingSaved} from './sorting-modes.mjs';
import {observeColUnionSavedSettings} from './col-union-settings.mjs';
import {observeAssnRulesExclusionSaved} from './assnrules-exclude.mjs';

import {applyColdExpected,checkApplyRound,observeApplySavedSettings} from './clustering-apply.mjs';
import {checkGmeansRound,checkGmeansSeedRepeat,observeGmeansSavedSettings,gmeansColdExpected} from './clustering-gmeans.mjs';
import {observeLogregNormalizationSaved} from './logreg-normalization.mjs';
import {observeReformCacheSaved} from './reform-cache.mjs';
import {inspectSavedLgd} from './lgd-cold.mjs'
import {observeImportBindingInventory} from './import-bindings.mjs';
import {observeFilterBindingInventory} from './filter-bindings.mjs';
import {inspectSavedExcelNamed} from './imports-excel-named.mjs';
import {inspectSavedExcelAuto} from './imports-excel-auto.mjs';
import {inspectColdConditionBranches,verifyColdConditionGraph,observeColdConditionSavedSettings,verifyColdConditionReadBinding} from './control-condition.mjs';
import {observeTreeConversionSavedSettings} from './tree-conversion.mjs';
import {excelColdExpected,verifyExcelColdSettings,verifyExcelColdBindings} from './exports-excel-cold.mjs'
import {execFileSync} from 'node:child_process'
import {observeSamplingSavedSettings,parseSamplingExpected,checkSamplingCold,checkSamplingGraph,observeSamplingColdMapping} from './sampling-modes.mjs'
import {checkClusteringRound,observeClusteringSavedSettings} from './clustering-normalized.mjs'
import {parseExpectedVariableInventory,parseExpectedExternalEffects,verifyExternalWriteAudit,selectVariableInventoryNode,matchVariableInventoryOutput,matchVariableInventoryLinks,parseExpectedOutputs,matchExpectedOutputs,matchColdXmlTableOutputs,resolveExportInput,parseExportCsvHeader,selectColdOutputReads,selectStage1SeedTree,verifyStage1ColdTreeRead,verifyStage1NativeTreeRead,selectDataminingColdRead} from "./expected-outputs.mjs"
import { isDeepStrictEqual, parseArgs } from "node:util"
import { readFile, mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import {observeStaticSources,verifyStaticSourceBytes,bindColdExecutions,observeExportDestinations} from './static-source-proof.mjs'
import {makeColdSourceRevealCode} from './cold-source-viewport.mjs'
import {readColdNativeOutput,coldNativeEligible,performColdNodeAction,runColdExecution as runOwnedColdExecution,openColdOutputViews,openColdTableFilter,coldProcessObservation,readColdPortWindows} from './cold-reader-policy.mjs'
import {verifyColdReferenceGraph,verifyReferenceTable} from './expected-outputs.mjs'

const treeAuditPath=new URL('./run-check.py',import.meta.url).pathname
const treeAudit=(code,input)=>execFileSync('python3',['-B','-c',
 `import importlib.util,json,sys;spec=importlib.util.spec_from_file_location('runner',sys.argv[1]);r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r);v=json.load(sys.stdin);${code}`,treeAuditPath],
 {input:JSON.stringify(input),stdio:['pipe','pipe','pipe']});
export async function planStage1ColdTreeReads({graph,expected,prepared,load,execute,origin}){
 const union=expected.tree_stage1.scenario==='trees-uniontree';
 if(union||expected.tree_stage1.scenario==='trees-joindatatree'){
  const {readGraph}=await load('client/lib/node-target-browser.mjs');
  const {NODE_TYPES}=await load('client/lib/node-contracts.mjs');
  const request={document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,
   ...(union?{target:{type:'trees.union'}}:{})};
  const task={request,types:NODE_TYPES,origin,build:'7.4.2',track_link_guids:true};
  graph=await execute(`async page=>(${readGraph.toString()})(page,${JSON.stringify(task)})`,{timeout:30_000});
  if(graph?.document_id!==request.document_id||!isDeepStrictEqual(graph.workflow_ref,request.workflow_ref))
   throw Error(union?'COLD_STAGE1_UNION_GRAPH_OWNER':'COLD_STAGE1_JOIN_GRAPH_OWNER');
 }
 const bindings=JSON.parse(treeAudit("print(json.dumps(r.stage1_cold_tree_reads(v['graph'],v['expected'])))",{graph,expected}));
 return bindings.map(binding=>({
  node:graph.nodes.find(n=>n.ref.node_id===binding.node.node_id),
  ports:[{port:0}],treeContract:binding.treeContract,treeBinding:binding,
 }));
}

export async function readColdTreeOutput(channel,{outputPort,execution,treeBinding,unionUserRank}){
 const read=await channel.readOutputPort({port:outputPort,execution,sampleRows:100,requireExactNumbers:true,
  ...(treeBinding?.treeJoin===undefined?{}:{treeJoin:treeBinding.treeJoin})});
 if(!read.verified||!read.cleanup_complete||read.output?.port_kind!=='tree'||read.output?.fresh!==true||read.output.execution_id!==execution.execution_id)throw Error('COLD_TREE_READ_INCOMPLETE');
 if(treeBinding)verifyStage1ColdTreeRead(read,execution,treeBinding);
 const union=treeBinding?.unionTree;
 if(union){
  const metadata=read.union_tree_metadata,context=read.node_context;
  if(context?.verified!==true||!['document_id','workflow_id','node_id'].every(key=>context[key]===treeBinding.node[key])
   ||union.warm_execution_ids.includes(execution.execution_id)
   ||!metadata||(metadata.edge_guid??null)!==union.edge_guid)throw Error('COLD_STAGE1_UNION_READ');
  const rank=JSON.parse(treeAudit("print(json.dumps(r.check_tree(v['port'],v['expected'],union_metadata=v['meta'])))",
   {port:read.output,expected:treeBinding.treeContract,meta:metadata}));
  if(union.alias==='output'&&(!unionUserRank||!isDeepStrictEqual(rank,unionUserRank)))
   throw Error('STAGE1_TREE_UNION_RANK_INHERITANCE');
  return {...read,unionRank:rank};
 }
 return read;
}

if(import.meta.main)await main();

async function main(){
// Независимый oracle приёмки узла. Ожидания берутся из --expected, а не из
// захардкоженных Alpha/Beta. Существующий cold-readback.mjs не меняется.
process.umask(0o077)
async function observeSavedReference({graph,prepared,expected,channelFor,execute,origin,load}){
 const workflow=prepared.workflow_ref;
 const native=await execute(`async page=>page.evaluate(async input=>{
  const bg=globalThis.bg,prep=globalThis.__loginomDockPreparationV1;
  const receipt=[...(prep?.receipts?.values()??[])].find(r=>r.phase==='verified'&&r.workflowId===input.workflow.workflow_id);
  const active=()=>bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();
  const tab=active(),diagram=tab?.Controller?.FController?.FDiagram;
  const owner=()=>location.origin===input.origin&&bg.app.Version==='7.4.2'
   &&prep===globalThis.__loginomDockPreparationV1&&prep.document===document&&prep.id===input.document_id
   &&receipt?.tab===document.querySelector('[data-tid='+JSON.stringify(input.workflow.tab_tid)+']')
   &&receipt?.nodeTargetWorkflowNode&&receipt.nodeTargetWorkflowNode===tab.Controller.Node.data.node
   &&active()===tab&&tab.Controller.FController.FDiagram===diagram
   &&diagram?.FmxGraph?.container===document.querySelector('[data-tid='+JSON.stringify(input.workflow.prefix+';ModelForm;cmpDiagram')+']');
  if(!owner()||diagram.FIsSubmodel===true)throw Error('COLD_REFERENCE_ROOT_SCENARIO');
  const nodes=diagram.FNodes.FCollection,links=diagram.FLinks.FCollection;
  const reference=nodes.filter(n=>n.FGuid===input.reference);
  if(reference.length!==1||!Array.isArray(links))throw Error('COLD_REFERENCE_GRAPH_OWNER');
  const target=reference[0],component=await (await target.GetData()).Component;
  const ref=await globalThis.safeCast(component,bg.IBGReferenceNodeComponent);
  const source=await (await ref?.Engine)?.ReferencedNode;
  if(!source)throw Error('COLD_REFERENCE_SOURCE_IDENTITY');
  const calculators=nodes.filter(n=>input.calculators.includes(n.FGuid));
  const matches=[];
  for(const node of calculators){
   const data=await node.GetData();
   if(data===source||await bg.ObjectEquals(data,source)===true)matches.push(node.FGuid);
  }
  if(!owner()||diagram.FNodes.FCollection!==nodes||diagram.FLinks.FCollection!==links||matches.length!==1)
   throw Error('COLD_REFERENCE_SOURCE_IDENTITY');
  const ports=target.FPorts.flatMap(group=>group.FCollection)
   .filter(p=>p.FType===1&&p.FSubType===1&&p.parent===target&&p.FCell?.parent===target.FCell);
  if(ports.length!==1||!ports[0].FGuid)throw Error('COLD_REFERENCE_PORTS');
  return {root_scenario:true,source_node_id:matches[0],output_port_guid:ports[0].FGuid,
   incoming_link_count:links.filter(link=>link.FTargetPort?.parent===target).length,
   comments:Object.fromEntries(calculators.map(n=>[n.FGuid,n.Comment?.GetNote?.()?.FRawValue]))};
 },${JSON.stringify({origin,workflow,document_id:prepared.document_id,
  reference:graph.nodes.find(n=>n.type==='control.reference_node'&&n.label===expected.outputs[0].output_node_label)?.ref.node_id,
  calculators:graph.nodes.filter(n=>n.type==='transform.calculator').map(n=>n.ref.node_id)})})`);
 const nodes=verifyColdReferenceGraph(graph,native,expected);
 const channel=channelFor(nodes.import.ref,'cold-reference-import-settings');
 const {selectPreparedGraphNode}=await load('client/lib/node-graph-selection.mjs');
 const {openPreparedWizard}=await load('client/lib/node-wizard-open.mjs');
 const {closePreparedWizard}=await load('client/lib/node-wizard-close.mjs');
 const {isTextImportSourceReady}=await load('client/lib/text-import-procedure.mjs');
 const selected=await channel.observe({condition:'saved Reference Node import',ready:s=>s.prepared_node_context?.surface==='graph'});
 await selectPreparedGraphNode(channel,selected,'select saved Reference Node import',{refreshReplacedBody:true});
 await openPreparedWizard(channel);
 let path;
 try{
  const settings=await channel.observe({condition:'saved Reference Node CSV binding',ready:isTextImportSourceReady});
  path=settings.wizard.import_source.fields.source_path.value;
 }finally{
  const closed=await closePreparedWizard(channel);
  if(!closed.verified||!closed.cleanup_complete||closed.settings_applied!==false)throw Error('COLD_REFERENCE_IMPORT_CLEANUP');
 }
 if(typeof path!=='string'||path!==expected.reference_audit.phases.r02.source)throw Error('COLD_REFERENCE_IMPORT_SOURCE');
 return {nodes,portGuid:native.output_port_guid};
}

const args = parseArgs({
  options: {
    config: { type: "string" },
    resources: { type: "string" },
    saved: { type: "string" },
    expected: { type: "string" },
    output: { type: "string" },
    csv: { type: "string" },
    xlsx: { type: "string" },
    "excel-books": { type: "string" },
    "xlsx-expected": { type: "string" },
    'csv-delimiter': { type: "string", default: ',' },
    'csv-header': { type: "string", default: 'names' },
    'csv-encoding': { type: "string", default: 'UTF-8' },
    'text-export-case': { type: 'string' },
    'exact-port-windows': { type: 'boolean', default: false },
    'sampling-baseline': { type: 'string' },
    'external-audit': { type: 'string' },
  },
  strict: true,
}).values
if (!args.config || !args.resources || !args.saved || !args.expected || !args.output)
  throw Error("Required: --config --resources --saved --expected --output")

const root = resolve(args.resources)
const load = (name) => import(pathToFileURL(join(root, "runtime", name)).href)
const { verifyResources } = await load("src/resources.mjs")
const resources = await verifyResources(root)
const compatibilityPlatform = resources.manifest.target?.startsWith("win32-")
  ? "windows"
  : resources.manifest.target?.startsWith("darwin-")
    ? "macos"
    : "linux"
const { loginBrowser } = await load("src/connection-check.mjs")
const { makeWorkspacePrepareCode } = await load("client/lib/workspace.mjs")
const { createNodeTargetBrowserAdapter } = await load("client/lib/node-target-browser.mjs")
const { createNodeProcedure } = await load("client/lib/node-procedure.mjs")
const { createNodeExecutionProcedure,trainConfiguredNode } = await load("client/lib/node-execution-procedure.mjs")
const { createExecutionJournal } = await load("client/lib/execution-journal.mjs")
const { makeSavedPackageStateCode } = await load("client/lib/package-persistence.mjs")
const { withBrowserReceipt } = await load("client/lib/executor.mjs")
const { makePackageCleanupCode,makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode } = await load("client/lib/package-cleanup.mjs")
const { openNewOutputTable, configureTablePrecision, prepareTableRead, returnFromOutputTable } =
  await load("client/lib/node-output-procedure.mjs")
const { readTableOutputPages } = await load("client/lib/table-output-pages.mjs")
const { decodeTableOutput } = await load("client/lib/table-output-values.mjs")

const config = JSON.parse(await readFile(args.config, "utf8"))
const loginPassword = config.workflow_profile?.password ?? ""
if (config.workflow_profile?.passwordless_login === true && loginPassword !== "") throw Error("TEST_PASSWORD_UNAVAILABLE")
if (config.workflow_profile?.passwordless_login !== true && loginPassword === "") throw Error("TEST_PASSWORD_UNAVAILABLE")
if(args['text-export-case']){
 if(!args.csv||!['fixed-width','windows-1252','utf16-le','utf16-be'].includes(args['text-export-case']))throw Error('COLD_TEXT_FILE_REQUIRED');
 execFileSync('python3',['-B',new URL('../../docs/node-development/nodes/text-export/acceptance/modes/oracle.py',import.meta.url).pathname,'--case',args['text-export-case'],'--file',resolve(args.csv)],{stdio:'pipe'});
}
const rawExpected = JSON.parse(await readFile(args.expected, "utf8"))
const excelExpected=excelColdExpected(rawExpected)
if(excelExpected&&rawExpected.excel_books){
 if(!args["excel-books"])throw Error("COLD_EXCEL_BOOKS_REQUIRED");
 const books=JSON.parse(await readFile(resolve(args["excel-books"]),"utf8"));
 if(books.length!==rawExpected.excel_books.length)throw Error("COLD_EXCEL_BOOKS_COUNT");
 for(const book of books)if(rawExpected.excel_variables)execFileSync('python3',['-B',new URL('../../docs/node-development/nodes/exports-excel/acceptance/variables/oracle.py',import.meta.url).pathname,'--verify',book.phase,book.file],{stdio:'pipe'});else execFileSync("python3",["-B",new URL("../../docs/node-development/nodes/exports-excel/acceptance/modes/oracle.py",import.meta.url).pathname,"--case",book.case,"--file",book.file],{stdio:"pipe"});
}else if(excelExpected){
 if(!args.xlsx||!args["xlsx-expected"])throw Error("COLD_XLSX_REQUIRED")
 execFileSync("python3",["-B",new URL("../../docs/node-development/nodes/exports-excel/acceptance/oracle.py",import.meta.url).pathname,"--xlsx",resolve(args.xlsx),"--expected",resolve(args["xlsx-expected"])],{stdio:"pipe"})
}
const expected = excelExpected??(rawExpected.clustering_apply?applyColdExpected(rawExpected):rawExpected.clustering_gmeans?gmeansColdExpected(rawExpected):rawExpected)
const variableInventory=parseExpectedVariableInventory(expected);
const externalEffects=parseExpectedExternalEffects(rawExpected);
let coldExportsExecuted=0;
const sampling=expected.sampling_modes===undefined?null:parseSamplingExpected(expected)
if(sampling&&!args['sampling-baseline'])throw Error('SAMPLING_BASELINE_REQUIRED')
if(!sampling&&args['sampling-baseline'])throw Error('SAMPLING_BASELINE_UNEXPECTED')
const samplingBaseline=sampling?JSON.parse(await readFile(args['sampling-baseline'],'utf8')):null
const datamining = expected.datamining_plan;
if (expected.datamining && !datamining) throw Error('COLD_DATAMINING_WARM_PROOF_REQUIRED');
const {multiple,outputs:expectedOutputs}=datamining ? {multiple:true,outputs:[]} : sampling??parseExpectedOutputs(expected)
const referenceChecks=expected.reference_checks
if(referenceChecks&&(args.csv||args.xlsx||args['excel-books']))throw Error('COLD_REFERENCE_UNEXPECTED_EXPORT')
if(referenceChecks&&(expected.reference_audit?.status!=='PASS'
 ||!expected.reference_audit.nodes||!expected.reference_audit.phases?.r02?.source))
 throw Error('COLD_REFERENCE_PHASE_PROOF_REQUIRED')
if(!['names','labels'].includes(args['csv-header']))throw Error('COLD_EXPORT_CSV_HEADER_MODE_INVALID')
// --csv is the actual runtime-downloaded export, already checked in full by
// the scenario's file oracle. It supplies order only, never cold cell values.
const exportCsv=args.csv&&expectedOutputs.at(-1)?.header!==false?{columns:parseExportCsvHeader(new TextDecoder(args['csv-encoding']??'UTF-8',{fatal:true}).decode(await readFile(resolve(args.csv))),args['csv-delimiter']),
 header:args['csv-header'],delimiter:args['csv-delimiter']}:undefined

const saved = await loadSaved(args.saved)
if (saved.path !== expected.package_path) throw Error("PACKAGE_PATH_MISMATCH")

await mkdir(args.output, { recursive: true, mode: 0o700 })
const session = randomUUID()
const metadata = {
  sessionId: session,
  clientRevision: resources.manifestHash,
  actionManifestDigest: resources.manifest.actionManifestSha256,
}
const knownSecrets = [config.api_key, loginPassword, ...(Array.isArray(config.external_secrets) ? config.external_secrets : [])].filter(Boolean)
const knownSecretVariants = [...new Set(knownSecrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]))]
const record = createExecutionJournal({
  directory: args.output,
  metadata,
  knownSecrets,
})
const state = { prepared: undefined, closed: false, cleanupAttempted: false, currentGraph: null }
const forbiddenColdTypes = new Set(['exports.warehouse', 'exports.xml', ...(typeof externalEffects !== 'undefined' && externalEffects ? [externalEffects.target_node_type] : [])])
// Any dispatched cold Execute dirties the owned package; a failed check then discards it.
const runColdExecution = options => {
  const nodeType = state.currentGraph?.nodes?.find(n => n.ref?.node_id === options?.node?.node_id)?.type
  if (nodeType && forbiddenColdTypes.has(nodeType)) {
    coldExportsExecuted++
    throw Error('COLD_EXPORT_REEXECUTION_FORBIDDEN')
  }
  state.executionDispatched = true
  return runOwnedColdExecution(options)
}
let context, page
const rawExecute = (code) => new Function("page", `return (${code})(page)`)(page)
const execute = (code) => {
  if (state.cancelled) throw Error("COLD_CANCELLED")
  return rawExecute(code)
}
const cancel = (signal) => {
  if (state.cancelled) return
  state.cancelled = signal
  state.failure = "COLD_CANCELLED"
  process.exitCode = signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129
  // Do not close Chromium while the admitted gesture/read is settling. The
  // normal finally owns native cleanup; this bounds an unresponsive transport.
  state.cancelTimer = setTimeout(async () => {
    state.cleanupExpired = true
    const failure = {status:"FAIL", phase:"independent_cold_reopen_readback", path:saved.path,
      error:"COLD_CANCELLED", settingsReapplied:false, cancellation:{signal,
        cleanup_budget_exhausted:true, lock_may_remain:state.cleanup?.package_closed!==true},
      cleanup:{package_closed:state.cleanup?.package_closed===true,logged_out:state.cleanup?.logged_out===true}}
    const forced = setTimeout(() => process.exit(1), 5000)
    try { await writeFile(join(args.output,"result.json"),JSON.stringify(failure,null,2)+"\n") }
    finally { await context?.close().catch(()=>undefined); clearTimeout(forced); process.exit(1) }
  }, 30000)
}
const signals = ["SIGINT","SIGTERM","SIGHUP"]
const handlers = signals.map(signal => () => cancel(signal))
signals.forEach((signal,i) => process.on(signal,handlers[i]))
try {
const authenticated = await loginBrowser({
  browserPath: resources.browserPath,
  profile: join(args.output, "browser"),
  candidate: { url: config.loginom_url, username: config.workflow_profile.loginom_user, password: loginPassword },
  headless: process.env.LOGINOM_AI_AGENT_TEST_HEADLESS !== "0",
  keepOpen: true,
  onContextCreated: created => { context = created },
})
context = authenticated.context
page = context.pages()[0]
  state.openAttempted=true
  state.openDeadline=Date.now()+120000
  let prepared = await execute(
    makeWorkspacePrepareCode({
      loginomUrl: page.url(),
      compatibility: { loginom_build: "7.4.2", platform: compatibilityPlatform, browser: "chromium" },
      sessionId: session,
      operationId: "cold-open",
      intent: "open_package",
      packagePath: saved.path,
    }),
  )
  state.prepared = prepared
  await record({phase:"cold_package_opened",prepared,settings_applied:false})
  if (state.cancelled) throw Error("COLD_CANCELLED")
  if (
    prepared.status !== "READY"
  ) {
    state.openFailure={status:prepared.status,reason:prepared.reason??'OPEN_NOT_READY'}
    throw Error("COLD_PACKAGE_OPEN_NOT_READY")
  }
  if(prepared.package_ref?.path!==saved.path) {
    state.openFailure={status:prepared.status,reason:'PACKAGE_PATH_MISMATCH'}
    throw Error("COLD_PACKAGE_PATH_MISMATCH")
  }
  if(prepared.workflow_ref.navigation_path.some(item=>item.label.endsWith("(только чтение)"))) {
    state.openFailure={status:prepared.status,reason:'PACKAGE_READ_ONLY'}
    throw Error("COLD_PACKAGE_NOT_WRITABLE")
  }

  const origin = new URL(config.loginom_url).origin
  const modifiedOptions={sessionId:session,documentId:prepared.document_id,account:config.workflow_profile.loginom_user,
   packagePath:saved.path,loginomUrl:config.loginom_url,loginomBuild:'7.4.2'};
  await recordColdPackageModified({execute,record,makeSavedPackageStateCode,options:modifiedOptions,stage:'after_open'});
  const adapter = createNodeTargetBrowserAdapter({ execute, origin, build: "7.4.2" })
  let graph = await adapter.observe(
    { document_id: prepared.document_id, workflow_ref: prepared.workflow_ref },
    Date.now() + 30_000,
  )
  state.currentGraph = graph
  const loopFor=expected.outputs.some(o=>o.output_node_type==='control.loop'&&o.columns?.some(c=>c.name==='IterationId'));
  if(expected.nodes.some(n=>n.type==='control.supernode')&&expected.outputs.some(o=>o.output_node_type==='control.supernode'||o.output_node_type==='control.loop'&&o.columns?.some(c=>c.name==='IterationId')))graph=await observeSupernodeSaved({execute,adapter,prepared,origin,session,
   platform:compatibilityPlatform,makeWorkspacePrepareCode,record,loopFor,expectedPath:args.expected,expected:loopFor?{...expected,supernode_variables:[{name:'Page',type:'integer',value:99},{name:'Limit',type:'integer',value:2}]}:expected});
  await recordColdPackageModified({execute,record,makeSavedPackageStateCode,options:modifiedOptions,stage:'after_observe'});
  if(sampling)checkSamplingGraph(expected,graph,samplingBaseline)

  let coldChannelSequence=0;
  const channelFor=(node,id)=>createNodeProcedure({operation:{id:id+'-'+(++coldChannelSequence),action:{action_key:'acceptance.cold_read',revision:'1'},deadline:Date.now()+540000},execute,record,targetOrigin:origin,targetBuild:'7.4.2',maxSteps:4096,
   preparedNodeContext:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node},wrapMutation:(code,receipt)=>withBrowserReceipt(`(${code})(page)`,{receipt_namespace:session,receipt_id:receipt.id,receipt_signature:receipt.signature,operation_id:receipt.id})});
  const reference=expected.reference_checks?await observeSavedReference({graph,prepared,expected,channelFor,execute,origin,load}):null;
  if(reference){
   state.referenceAudit={graph_verified:true,source_node_id:reference.nodes.primary.ref.node_id,reads:{}};
   await record({phase:'cold_reference_saved_settings',...state.referenceAudit,settings_applied:false});
  }
  if(graph.supernode_variable_boundary&&expected.outputs.some(o=>o.output_node_type==='control.loop'&&o.columns?.some(c=>c.name==='IterationId')))graph.loop_for=await observeLoopForSaved({graph,prepared,execute,origin,channelFor,record});
  if(expected.lgd&&!expected.lgd.source_variable&&!expected.lgd.binding)await inspectSavedLgd({load,graph,channelFor,execute,expected,origin});
  if(expected.coarse_frozen){
   const nodes=graph.nodes.filter(n=>n.type==='preprocessing.coarse_classes');
   if(nodes.length!==1)throw Error('COARSE_FROZEN_ONE_SAVED_NODE');
   const {observeCoarseFrozenSavedSettings}=await import('./coarse-classes-frozen.mjs');
   const settings=await observeCoarseFrozenSavedSettings({load,channel:channelFor(nodes[0].ref,'coarse-frozen-saved')});
   await record({phase:'coarse_frozen_saved_settings',node:nodes[0].ref,...settings});
  }
  let staticSources;
  if(expected.static_sources){
   const {readGraph}=await load('client/lib/node-target-browser.mjs');
   const viewportHelpers=await load('client/lib/node-placement.mjs');
   const {NODE_TYPES}=await load('client/lib/node-contracts.mjs');
   const revealSource=async target=>{
    const id='cold-source-reveal-'+target.ref.node_id+'-'+(++coldChannelSequence);
    const code=makeColdSourceRevealCode({node:target.ref,type:target.type,
     request:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},types:NODE_TYPES,
     origin,build:'7.4.2',deadline:Date.now()+30000},{readGraph,...viewportHelpers});
    const result=await execute(withBrowserReceipt(`(${code})(page)`,{
     receipt_namespace:session,receipt_id:id,receipt_signature:id,operation_id:id}));
    await record({phase:'cold_source_viewport',node:target.ref,receipt_id:id,result});
    if(result.status!=='SUCCEEDED'||result.verified!==true||result.graph_unchanged!==true||result.fully_visible!==true||result.settings_applied!==false)
     throw Error('COLD_SOURCE_REVEAL_UNCONFIRMED');
   };
   const {createActionRuntime}=await load('client/lib/executor.mjs');
   const catalog=JSON.parse(await readFile(join(root,'runtime/executor/catalog/actions.json'),'utf8'));
   const selectors=JSON.parse(await readFile(join(root,'runtime/executor/catalog/selectors.json'),'utf8'));
   const runtime=createActionRuntime({pinned:{actions:new Map(catalog.actions.map(a=>[a.action_key,a])),selectors:new Map(selectors.selectors.map(s=>[s.symbol,s])),pins:{}},execute,onRecord:record,targetOrigin:origin,targetBuild:'7.4.2',allowCandidate:true});
   const account=config.workflow_profile.loginom_user;
   const observeSources=graph=>datamining
    ?observeDataminingImport({load,graph,channelFor,revealSource,plan:datamining})
    :observeStaticSources({load,graph,channelFor,account,revealSource});
   const before=await observeSources(datamining?graph:{...graph,nodes:graph.nodes.filter(n=>n.type==='imports.text')});
   const verified=await verifyStaticSourceBytes({load,runtime,execute,sources:before,allowed:expected.static_sources,account,origin,output:args.output});
   const returned=await adapter.activateWorkflow({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},{deadline:Date.now()+30000,receipt_id:'cold-return-from-files'});
   if(returned.status!=='SUCCEEDED'||!returned.verified||!returned.cleanup_complete)throw Error('COLD_SOURCE_RETURN_UNCONFIRMED');
   graph=await adapter.observe({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},Date.now()+30000);
   staticSources=await observeSources(graph);
   for(const source of staticSources.imports){
    const old=before.imports.find(s=>s.node_id===source.node_id);
    if(!old||JSON.stringify(old.configuration.source)!==JSON.stringify(source.configuration.source)||JSON.stringify(old.configuration.format)!==JSON.stringify(source.configuration.format)||JSON.stringify(old.configuration.output_mapping)!==JSON.stringify(source.configuration.output_mapping))throw Error('COLD_SOURCE_SETTINGS_CHANGED');
    source.source=verified.get(source.configuration.source.source_path);
    if(!source.source)throw Error('COLD_SOURCE_PROVENANCE_MISSING');
   }
  }
  if(expected.variable_inventory){
   const links=matchVariableInventoryLinks(graph,variableInventory),outputs=[];
   // Inspect the clean builtin before any executable source can dirty native state.
   for(const want of [...variableInventory.outputs].sort((a,b)=>Number(b.node.type==='variables.user')-Number(a.node.type==='variables.user'))){
    const target=selectVariableInventoryNode(graph,want.node),node=target.ref;
    const operation={id:'cold-variable-'+(++coldChannelSequence),action:{action_key:'acceptance.cold_variables',revision:'1'},deadline:Date.now()+540000};
    const channel=createNodeProcedure({operation,execute,record,targetOrigin:origin,targetBuild:'7.4.2',maxSteps:4096,
     preparedNodeContext:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node},wrapMutation:(code,r)=>withBrowserReceipt(`(${code})(page)`,{receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.id})});
    let result,execution=null;
    if(target.type==='variables.user')result=await channel.readUserVariables();
    else{
     const driver=createNodeExecutionProcedure(channel,node,{allowDeactivate:true});
     execution=await runColdExecution({driver,channel,node,operation,record,readReceipt:async r=>(await execute(withBrowserReceipt('null',{receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.operation_id,receipt_read:true}))).output});
     if(execution.status!=='completed'||execution.verified!==true||execution.owner_verified!==true)throw Error('COLD_VARIABLE_EXECUTION_UNCONFIRMED');
     result=await channel.readVariablePort({port:want.port,execution});
    }
    matchVariableInventoryOutput(result.output,want);
    outputs.push({node,type:target.type,label:target.label,execution,output:result.output});
    await record({phase:'cold_variable_output',node,output:result.output,execution,settings_applied:false});
   }
   graph=await adapter.observe({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},Date.now()+30000);
   const after=matchVariableInventoryLinks(graph,variableInventory);
   if(JSON.stringify(links)!==JSON.stringify(after))throw Error('COLD_VARIABLE_LINK_CHANGED');
   state.variableInventory={outputs,links};
  }
  // A bound text filename resolves through its saved variable source. Execute
  // that source (a builtin is a snapshot) before reading the export, unchanged.
  if(expected.text_binding){
   const links=(graph.variable_links??[]).filter(l=>l.kind==='variables'&&l.input===0&&graph.nodes.some(n=>n.ref.node_id===l.target&&n.type==='exports.text'));
   const sources=links.length===1?graph.nodes.filter(n=>n.ref.node_id===(links[0].source?.node_id??links[0].source)):[];
   if(sources.length!==1)throw Error('TEXT_COLD_VARIABLE_SOURCE');
   if(sources[0].type!=='variables.user'){
    const node=sources[0].ref;
    const operation={id:'cold-text-binding-'+(++coldChannelSequence),action:{action_key:'acceptance.cold_variables',revision:'1'},deadline:Date.now()+540000};
    const channel=createNodeProcedure({operation,execute,record,targetOrigin:origin,targetBuild:'7.4.2',maxSteps:4096,
     preparedNodeContext:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node},wrapMutation:(code,r)=>withBrowserReceipt(`(${code})(page)`,{receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.id})});
    const driver=createNodeExecutionProcedure(channel,node,{allowDeactivate:true});
    const execution=await runColdExecution({driver,channel,node,operation,record,readReceipt:async r=>(await execute(withBrowserReceipt('null',{receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.operation_id,receipt_read:true}))).output});
    if(execution.status!=='completed'||execution.verified!==true||execution.owner_verified!==true)throw Error('TEXT_COLD_VARIABLE_SOURCE_EXECUTION');
    await record({phase:'cold_text_binding_source',node,execution,settings_applied:false});
   }
  }
  // A bound LGD destination needs the saved variable source's fresh value.
  if(expected.binding_inventory)state.bindingInventory=await (expected.binding_inventory.every(b=>['imports.text','imports.excel'].includes(b.node.type))?observeImportBindingInventory:observeFilterBindingInventory)({load,graph,channelFor,expected,record});
  // The existing inventory audit executes/reads it without changing settings.
  if(expected.lgd?.binding)await inspectSavedLgd({load,graph,channelFor,execute,expected});
  const types=new Set(expectedOutputs.map(o=>o.output_node_type));
  const destination=expectedOutputs.find(o=>o.output_node_type==='export_input')?.export_destination;
  const destinations=destination===undefined?undefined:await observeExportDestinations({load,graph,channelFor,execute});
  if(expected.excel_sinks)for(const sink of expected.excel_sinks)verifyExcelColdSettings(destinations,sink);
  else if(expected.xlsx_sink)verifyExcelColdSettings(destinations,expected.xlsx_sink);
  if(expected.excel_bindings)verifyExcelColdBindings(destinations,expected);
  // A saved text filename binding resolves to the last path and keeps its variable.
  if(expected.text_binding){
   const bound=(destinations??[]).filter(d=>d.destination===destination);
   if(bound.length!==1||bound[0].text_binding!==expected.text_binding.variable)throw Error('TEXT_COLD_VARIABLE_BINDING');
  }
  if(destinations)await record({phase:'cold_export_destinations',destinations,settings_applied:false});
  const exportInput=types.has('export_input')?resolveExportInput(graph,{destination,destinations,...(expected.xlsx_sink?{type:'exports.excel'}:{})}):null;
  for (const want of expected.nodes) {
    if(want.alternative_types!==undefined){
      if(expected.n18_javascript_step!==true)throw Error('COLD_NODE_ALTERNATIVE_UNSUPPORTED');
      state.executionDispatched=true;
      const proof=await verifyN18JavascriptStep({graph,requirement:want,load,channelFor});
      await record({phase:'n18_saved_javascript_step',...proof});
    }else if (!graph.nodes.some((node) => node.type === want.type)) throw Error(`COLD_NODE_TYPE_MISSING:${want.type}`)
  }
  // A deleted node must stay absent from the saved graph.
  for(const type of expected.absent_node_types??[])if(graph.nodes.some(node=>node.type===type))throw Error(`COLD_NODE_TYPE_PRESENT:${type}`)
  if(typeof externalEffects!=='undefined'&&externalEffects!==null){
   const targetNodes=graph.nodes.filter(node=>node.type===externalEffects.target_node_type);
   if(targetNodes.length!==1)throw Error('COLD_EXTERNAL_EXPORT_NODE_COUNT');
   if(!Array.isArray(graph.links)||!graph.links.some(link=>link.target===targetNodes[0].ref.node_id))throw Error('COLD_EXTERNAL_EXPORT_LINK_MISSING');
  }

  const execNodeAudit=expected.execnode_stage1
   ?await observeSavedExecNode({graph,want:expected.execnode_stage1,execute,channelFor,origin,load,
    onDispatch:()=>{state.executionDispatched=true;}}):null;
  if(execNodeAudit)await record({phase:'cold_execnode_graph_verified',...execNodeAudit,settings_applied:false});
  let conditionGraph=null;
  if(expected.xml_export||expected.xml_table){
   const contract=expected.xml_export??expected.xml_table;
   const type=expected.xml_export?'exports.xml':contract.target;
   const nodes=graph.nodes.filter(n=>n.type===type);
   if(nodes.length!==1||nodes[0].ref.node_id!==contract.owner?.node_id)
    throw Error('COLD_XML_NODE_IDENTITY');
   let source=nodes[0];
   if(type!=='imports.xml'){
    const links=graph.links.filter(l=>l.target===nodes[0].ref.node_id);
    source=graph.nodes.find(n=>n.ref.node_id===contract.source_node_id&&n.type==='imports.text');
    if(links.length!==1||links[0].input!==0||links[0].output!==0||source?.ref.node_id!==links[0].source)
     throw Error('COLD_XML_DATA_LINK');
   }
   const input=contract.input??contract.stages?.at(-1)?.input;
   await verifyColdXmlSourceSetting({load,channel:channelFor(source.ref,'xml-source-setting'),execute,
    prepared,source,input,record});
   if(expected.xml_export){
    const node=nodes[0].ref;
    await verifyColdXmlExportDestination({load,channel:channelFor(node,'xml-export-destination'),execute,
     prepared,node,destination:contract.destination,record});
   }
   const xmlExport=await verifyColdXmlFiles({contract,load,prepared,execute,origin,session,config,record,output:args.output});
   const restored=await adapter.activateWorkflow({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},
    {deadline:Date.now()+30000,receipt_id:'cold-return-from-xml-files'});
   if(restored.status!=='SUCCEEDED'||!restored.verified||!restored.cleanup_complete)throw Error('COLD_XML_RETURN');
   if(expected.xml_export&&xmlExport)state.xmlExport=xmlExport;
  }
  if(expected.xml_export&&(!state.xmlExport||coldExportsExecuted!==0))throw Error('COLD_XML_EXPORT_AUDIT_MISSING');
  if(expected.condition_audit||expectedOutputs.some(o=>o.output_node_type==='control.condition')){
   conditionGraph=verifyColdConditionGraph(graph,expected.condition_audit??{});
   await record({phase:'cold_condition_graph_verified',...conditionGraph,settings_applied:false});
  }
  const stage1TreeReads=expected.tree_outputs&&expected.tree_stage1&&!expected.tree_stage1_seed
   ?await planStage1ColdTreeReads({graph,expected,prepared,load,execute,origin}):[];
  const reads=expectedOutputs.length===0&&(expected.xml_export||Array.isArray(expected.tree_outputs)&&expected.tree_outputs.length>0
   ||Boolean(variableInventory&&state.variableInventory&&state.variableInventory.outputs.length===variableInventory.outputs.length&&state.variableInventory.outputs.length>0)
   ||(typeof externalEffects!=='undefined'&&externalEffects!==null)||expected.datamining_plan)
   ?[]:selectColdOutputReads(graph,expectedOutputs,{exportInput,savedNode:multiple?undefined:saved.node});
  if(expected.datamining_plan)reads.push(selectDataminingColdRead(graph,expected.datamining_plan));
  if(expected.tree_outputs){
   if(expected.tree_stage1_seed){
    const node=selectStage1SeedTree(graph,expected.tree_stage1_seed);
    reads.push({node,ports:[{port:0}],treeContract:expected.tree_outputs[0]});
   }else if(expected.tree_stage1){
    reads.push(...stage1TreeReads);
   }else for(const contract of expected.tree_outputs){
    const matches=graph.nodes.filter(n=>n.type===contract.output_node_type&&(contract.output_node_label===undefined||n.label===contract.output_node_label));
    if(matches.length!==1)throw Error('COLD_TREE_NODE_AMBIGUOUS');
    reads.unshift({node:matches[0],ports:[{port:contract.output_port??0}],treeContract:contract});
   }
  }
  if(expected.sorting_mode){
   const nodes=graph.nodes.filter(n=>n.type==='transform.sorting');
   if(nodes.length!==1)throw Error('SORTING_MODES_ONE_SAVED_NODE');
   const settings=await observeSortingSaved({load,channel:channelFor(nodes[0].ref,'sorting-saved'),mode:expected.sorting_mode});
   await record({phase:'sorting_saved_settings',node:nodes[0].ref,...settings});
  }
  if(expected.condition_audit&&conditionGraph){
   state.conditionSavedSettings=await observeColdConditionSavedSettings({load,channel:channelFor(conditionGraph.node,'condition-saved'),execute,
    binding:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node:conditionGraph.node},expected:expected.condition_audit});
   await record({phase:'cold_condition_saved_settings',node:conditionGraph.node,...state.conditionSavedSettings});
  }
  if(expected.col_union_settings){
   const nodes=graph.nodes.filter(n=>n.type==='transform.col_union_data');
   if(nodes.length!==1)throw Error('COL_UNION_ONE_SAVED_NODE');
   const settings=await observeColUnionSavedSettings({load,channel:channelFor(nodes[0].ref,'col-union-saved'),expected});
   await record({phase:'col_union_saved_settings',node:nodes[0].ref,...settings});
  }
  if(expected.assnrules_exclusion){
   const nodes=graph.nodes.filter(n=>n.type==='datamining.assn_rules');
   if(nodes.length!==1)throw Error('ASSNRULES_EXCLUDE_ONE_SAVED_NODE');
   state.assnrulesExclusion=await observeAssnRulesExclusionSaved({load,channel:channelFor(nodes[0].ref,'exclusion-saved'),expected});
   await record({phase:'assnrules_exclusion_saved_settings',node:nodes[0].ref,...state.assnrulesExclusion});
  }
  if(expected.logreg_normalization||expected.logreg_kfold){
   const nodes=graph.nodes.filter(n=>n.type==='datamining.log_regression');
   if(nodes.length!==1)throw Error('LOGREG_NORMALIZATION_ONE_SAVED_NODE');
   const settings=await observeLogregNormalizationSaved({load,channel:channelFor(nodes[0].ref,'logreg-normalization-saved'),kfold:expected.logreg_kfold===true});
   await record({phase:expected.logreg_kfold?'logreg_kfold_saved_settings':'logreg_normalization_saved_settings',node:nodes[0].ref,...settings});
  }
  if(expected.reform_cache){
   const nodes=graph.nodes.filter(n=>n.type==='transform.reform_columns');
   if(nodes.length!==1)throw Error('REFORM_CACHE_ONE_SAVED_NODE');
   const settings=await observeReformCacheSaved({load,channel:channelFor(nodes[0].ref,'reform-cache-saved'),target:nodes[0],expected});
   await record({phase:'reform_cache_saved_settings',node:nodes[0].ref,...settings});
  }
  if(expected.clustering_apply||expected.clustering_normalized||expected.clustering_gmeans){
   const nodes=graph.nodes.filter(n=>n.type==='datamining.clustering');
   if(nodes.length!==1)throw Error('CLUSTERING_NORMALIZED_ONE_SAVED_NODE');
   const settings=await (expected.clustering_apply?observeApplySavedSettings:expected.clustering_gmeans?observeGmeansSavedSettings:observeClusteringSavedSettings)({load,channel:channelFor(nodes[0].ref,'clustering-saved'),expected,execute,record});
   await record({phase:'clustering_saved_settings',node:nodes[0].ref,...settings});
  }
  if(expected.sampling_modes?.mode==='uniform'){
   const nodes=graph.nodes.filter(n=>n.type===expected.sampling_modes.node_type);
   if(nodes.length!==1)throw Error('SAMPLING_UNIFORM_ONE_SAVED_NODE');
   const target=nodes[0];
   const settings=await observeSamplingSavedSettings({load,channel:channelFor(target.ref,'uniform-saved'),expected});
   await record({phase:'sampling_saved_settings',node:target.ref,...settings});
  }
  const actual=[],ownedExecutions=[];
  let unionUserRank;
  const readPlans=sampling?[...reads,...reads]:expected.clustering_gmeans?[...reads,...reads.filter(r=>r.node.type==='datamining.clustering')]:reads;
  const gmeansRounds=[];
  for(const [outputIndex,{node:target,ports,treeContract,treeBinding}] of readPlans.entries()){
  if(['exports.warehouse','exports.xml'].includes(target.type)){coldExportsExecuted++;throw Error('COLD_EXPORT_REEXECUTION_FORBIDDEN');}
  const node=target.ref;

  const operation = {
    id: "cold-read-expected-"+outputIndex,
    action: { action_key: "acceptance.cold_read", revision: "1" },
    deadline: Date.now() + 540_000,
    ...(target.type==='research.quality'?{parameters:{target:{type:target.type}}}:{}),
  }
  const coldReadCeiling={operation_id:operation.id,node:structuredClone(node),deadline_at:operation.deadline,total_ms:540_000};
  const processObservation=coldProcessObservation(execute,{node,operation,record});
  const procedure = createNodeProcedure({
    operation,
    execute:processObservation.execute,
    record,
    targetOrigin: origin,
    targetBuild: "7.4.2",
    maxSteps: 4096,
    preparedNodeContext: { document_id: prepared.document_id, workflow_ref: prepared.workflow_ref, node },
    wrapMutation: (code, receipt) =>
      withBrowserReceipt(`(${code})(page)`, {
        receipt_namespace: session,
        receipt_id: receipt.id,
        receipt_signature: receipt.signature,
        operation_id: receipt.id,
      }),
  })
  const channel={...procedure,observe:options=>processObservation.observe(procedure,options),get lastPreparedStep(){return procedure.lastPreparedStep;},
    get steps(){return procedure.steps;},perform:options=>performColdNodeAction(procedure,options,{node,operation,record,readReceipt})};
  const nativeSource=staticSources?.crossTables.find(c=>c.node_id===node.node_id);
  const nativeConfiguration=nativeSource?.configuration;
  if(nativeConfiguration){
   const {prepareCrossTableAncestorExecution}=await load('client/lib/crosstable-ancestor-execution.mjs');
   await prepareCrossTableAncestorExecution({graph,node,sources:staticSources,operation,execute,record,targetOrigin:origin,targetBuild:'7.4.2',
    wrapMutation:(code,r)=>withBrowserReceipt(`(${code})(page)`,{receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.id})});
  }
  const driver = createNodeExecutionProcedure(channel, node, { allowDeactivate: true })
  const readReceipt=async reference=>{
    const observed=await execute(withBrowserReceipt('null',{
      receipt_namespace:session,receipt_id:reference.id,receipt_signature:reference.signature,
      operation_id:reference.operation_id,receipt_read:true,
    }));
    if(observed.status!=='SUCCEEDED'||observed.action_key!=='operation.inspect'
      ||observed.operation_id!==reference.operation_id)throw Error('COLD_RECEIPT_IDENTITY_CHANGED');
    const result=observed.output;
    if(result?.state==='completed'&&(result.receipt?.operation_id!==reference.operation_id
      ||result.receipt?.action_key!==reference.action_key))throw Error('COLD_RECEIPT_IDENTITY_CHANGED');
    return result;
  };
  if(expected.clustering_gmeans&&target.type==='datamining.clustering'){
   const training=await trainConfiguredNode(channel,node);
   await record({phase:'gmeans_seed_repeat_training',node,training,settings_applied:false});
  }
  if(expected.excel_auto&&target.type==='imports.excel'){
   const settings=await inspectSavedExcelAuto({load,channel,execute,graph,node,expected:expected.excel_auto,origin});
   await record({phase:'cold_excel_auto_saved_settings',node,...settings});
  }
  if(expected.excel_named_range&&target.type==='imports.excel'){
   const settings=await inspectSavedExcelNamed({load,channel,execute,graph,node,expected:expected.excel_named_range,origin});
   await record({phase:'cold_excel_named_saved_settings',node,...settings});
  }
  if(expected.tree_settings&&['trees.from_table','trees.to_json'].includes(target.type)){
   const settings=await observeTreeConversionSavedSettings({load,channel,expected:expected.tree_settings,type:target.type});
   await record({phase:'cold_tree_saved_settings',node,...settings});
  }
  let javascriptAdmission;
  if(target.type==='programming.javascript'){
   const {createJavascriptSourceAdmission}=await load('client/lib/javascript-source-admission.mjs');
   const {createJavascriptManagedSourceAdapter}=await load('client/lib/javascript-managed-source-adapter.mjs');
   const {createRedactor}=await load('client/lib/redact.mjs');
   const redactor=createRedactor([config.api_key,loginPassword]);
   const owner={...node,operation_id:operation.id,ui_epoch:Date.now()};
   const receiptOptions=(id,action_key,signature)=>({receipt_namespace:session,receipt_id:id,
    receipt_signature:signature,operation_id:id});
   const admission=retained=>createJavascriptSourceAdmission({kind:'existing',owner,deadline:operation.deadline,redactor,record,
    ...(retained?{expectedSource:Object.fromEntries(['source_sha256','source_utf8_bytes','source_lf_lines'].map(k=>[k,retained.effective_source[k]])),expectedSettings:retained.settings_sha256}:{}),
    sourceAdapter:()=>createJavascriptManagedSourceAdapter({page:{},prepared:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node},
     node,uiEpoch:owner.ui_epoch,deadline:operation.deadline,targetOrigin:origin,execute,record,receiptOptions,redactor,
     channel:()=>procedure,openingBudgetMs:180000})});
   const retained=await admission().admit({});
   javascriptAdmission=admission(retained);
   const receipt=await javascriptAdmission.admit({});
   javascriptAdmission={admission:javascriptAdmission,receipt,owner};
  }
  const run=()=>runColdExecution({driver,channel,node,operation,readReceipt,record});
  if(expected.datamining_plan){
   const datamining=expected.datamining_plan;
   const source=staticSources?.imports.find(s=>s.node_id===datamining.import_node_id);
   if(!source?.source?.bytes_verified)throw Error('COLD_DATAMINING_SOURCE_BYTES');
   const modelBefore=datamining.summary_port===null?null:await readDataminingModelId(channel,node);
   const execution=await run();
   if(execution.status!=='completed'||execution.verified!==true||execution.owner_verified!==true)
    throw Error('COLD_DATAMINING_EXECUTION');
   ownedExecutions.push(execution);
   const output={ports:[],variable_ports:[]};
   for(const {port} of ports){
    const read=await channel.readOutputPort({port,execution,sampleRows:100,requireExactNumbers:true});
    if(!read.verified||!read.cleanup_complete)throw Error('COLD_DATAMINING_TABLE_READ');
    output.ports.push(read.output);
   }
   if(datamining.summary_port!==null){
    const read=await channel.readVariablePort({port:datamining.summary_port,execution});
    if(!read.verified||!read.cleanup_complete)throw Error('COLD_DATAMINING_SUMMARY_READ');
    output.variable_ports.push(read.output);
   }
   const modelAfter=modelBefore===null?null:await readDataminingModelId(channel,node);
   const sourceNode=graph.nodes.find(n=>n.ref.node_id===datamining.import_node_id).ref;
   try {
    execFileSync('python3',['-B','-c',
     "import json,runpy,sys; v=json.load(sys.stdin); runpy.run_path(sys.argv[1])['datamining_cold'](**v)",
     treeAuditPath], {input:JSON.stringify({kind:expected.datamining,rounds:datamining.rounds,actual:{
      node,execution,output,execute_count:ownedExecutions.length,source:{node:sourceNode,path:source.source.destination,
       sha256:source.source.sha256,bytes:source.source.bytes},
      model:{model_id_before_apply:modelBefore,model_id:modelAfter},
     }}),stdio:['pipe','pipe','pipe']});
   }catch(error){
    const code=String(error.stderr??'').match(/(?:ValueError|AssertionError): (DATAMINING_[A-Z_]+)\s*$/)?.[1];
    throw Error(code??'COLD_DATAMINING_ORACLE_MISMATCH');
   }
   await record({phase:'cold_datamining_verified',node,execution,settings_applied:false});
   state.dataminingVerified=true;
   continue;
  }
  let execution = javascriptAdmission
   ?await javascriptAdmission.admission.withEffect({receipt:javascriptAdmission.receipt,owner:javascriptAdmission.owner},run)
   :await run();
  if (execution.status !== "completed" || !execution.verified || !execution.owner_verified)
    throw Error("COLD_EXECUTION_NOT_VERIFIED")
  if(execNodeAudit?.node.node_id===node.node_id){
   const proof=await observeExecNodeProcesses(channel,execute,execNodeAudit,execution);
   await record({phase:'cold_execnode_processes_verified',node,...proof});
  }
  ownedExecutions.push(execution);
  if(expected.reference_checks){
   const read=await channel.readOutputPort({port:0,execution,sampleRows:100,requireExactNumbers:true});
   const data=verifyReferenceTable(read,execution,node,expectedOutputs[0],reference.portGuid);
   state.referenceAudit.reads.reference={node,execution,output:data};
   actual.push({node,type:target.type,label:target.label,output_port:0,execution,data});
   await record({phase:'cold_reference_output',role:'reference',...state.referenceAudit.reads.reference,settings_applied:false});
   continue;
  }
  let conditionBranchActivity=null;
  if(target.type==='control.condition'){
   // Only the branch whose port is read may have executed; its data alone does not prove blocking.
   if(ports.length!==1)throw Error('CONDITION_COLD_PORTS');
   conditionBranchActivity=await inspectColdConditionBranches(channel,ports[0].port,{
    node,load,execute,binding:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node},
   });
  }
  const samplingMappings=new Map();
  if(sampling)for(const {port} of ports){
   const proof=await observeSamplingColdMapping({load,channel,node,port,expected});
   samplingMappings.set(port,proof);
   await record({phase:'sampling_cold_output_definition',...proof});
  }
  if(sampling){
   // Native Cancel can deselect the node and invalidate its materialized ports.
   // The production execution driver reselects this exact node and proves a
   // new completed execution; no stale pre-wizard port proof may be reused.
   execution=await runColdExecution({driver:createNodeExecutionProcedure(channel,node,{allowDeactivate:true}),channel,node,operation,readReceipt,record});
   if(execution.status!=='completed'||!execution.verified||!execution.owner_verified)throw Error('COLD_EXECUTION_NOT_VERIFIED');
   ownedExecutions.push(execution);
   await record({phase:'sampling_cold_reactivated_after_cancel',node,execution,settings_applied:false});
  }

  if(expected.clustering_gmeans&&target.type==='datamining.clustering')gmeansRounds.push([]);
  for(const {port:outputPort,content_candidate} of ports){
  let useNative=false,ownedPreview;
  const ctx={document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node,execution,deadline:operation.deadline,receipt_id:operation.id};
  if(!args['exact-port-windows']&&nativeConfiguration&&outputPort===0){
   const {openOwnedNativePreview,closeOwnedNativePreview}=await load('client/lib/collapse-native-output.mjs');
   ownedPreview=await openOwnedNativePreview(channel,ctx);
   useNative=coldNativeEligible(nativeConfiguration,ownedPreview.preview);
   if(!useNative)await closeOwnedNativePreview(channel,ctx,ownedPreview.port,ownedPreview.preview.root_tid);
  }

  if(treeContract){
   const read=await readColdTreeOutput(channel,{outputPort,execution,treeBinding,unionUserRank});
   if(expected.tree_stage1_seed)verifyStage1NativeTreeRead(read,execution);
   if(treeBinding?.unionTree?.alias==='User')unionUserRank=read.unionRank;
   if(!treeBinding?.unionTree)
    treeAudit("r.check_tree(v['port'],v['expected'])",{port:read.output,expected:treeContract});
   state.treeOutputs??=[];state.treeOutputs.push({node,execution,output:read.output});
   await record({phase:'cold_tree_read_verified',node,execution,output:read.output,
    ...(treeBinding?.unionTree?{operation_id:operation.id}:{})});
   continue;
  }
  let data,openedPortGuid=null;
  if(target.type==='preprocessing.coarse_classes'){
   const read=await readColdNativeOutput(channel,{type:target.type,port:outputPort,execution});
   if(!read.verified||!read.cleanup_complete||read.output?.sample_complete!==true)throw Error('COLD_COARSE_CLASSES_TABLE_INCOMPLETE');
   data=read.output;
  }
  // Variant cells have no exact table-visualizer proof; read them through the completed port.
  const variantPortRead=['transform.replace_columns','transform.group_data','transform.sorting'].includes(target.type)&&expectedOutputs.some(o=>o.columns?.some(c=>c.type==='variant'));
  if(variantPortRead||['trees.to_table','trees.to_json','research.quality','variables.to_table','transform.collapse_columns','imports.lgd'].includes(target.type)){
   // The approved tree cold path executes the saved conversion and reads every
   // resulting table cell through the existing completed-port reader.
   const read=await channel.readOutputPort({port:outputPort,execution,sampleRows:100,requireExactNumbers:true,
    ...(variantPortRead||['variables.to_table','transform.collapse_columns','imports.lgd','trees.to_table'].includes(target.type)?{typedVariants:true}:{}),...(variantPortRead&&target.type==='transform.replace_columns'?{variantEmptyIsNull:true}:{})});
   if(!read.verified||!read.cleanup_complete||read.output?.port_kind==='tree'||read.output?.sample_complete!==true)throw Error(target.type==='research.quality'?'COLD_QUALITY_TABLE_INCOMPLETE':'COLD_TREE_TABLE_INCOMPLETE');
   data=read.output;
  }
  if(expected.xml_table){
   const want=expectedOutputs.find(o=>o.output_port===outputPort);
   data=await readColdPortWindows(channel,{node,execution,port:outputPort,rowCount:want.rows.length});
  }else if(args['exact-port-windows']){
   data=await readColdPortWindows(channel,{node,execution,port:outputPort,rowCount:Math.max(...expectedOutputs.map(o=>o.rows.length))});
  }else if(useNative){
   // Preview enforces the actual 50x8 bound; wide baseline reports retain their
   // existing formatted scalar reader. No native fallback after a failed read.
    const {readCollapseNativeOutput}=await load('client/lib/collapse-native-output.mjs');
    const ancestors=new Set();let upstream=node.node_id;
    for(let depth=0;depth<3;depth++){
     const incoming=graph.links.filter(l=>l.target===upstream);
     if(incoming.length!==1||incoming[0].input!==0||incoming[0].output!==0)throw Error('COLD_STATIC_TOPOLOGY_INVALID');
     upstream=incoming[0].source;if(ancestors.has(upstream))throw Error('COLD_STATIC_CYCLE');ancestors.add(upstream);
     if(staticSources.imports.some(s=>s.node_id===upstream))break;
     if(depth!==0||!staticSources.collapses.some(s=>s.node_id===upstream))throw Error('COLD_STATIC_ANCESTOR_UNSUPPORTED');
    }
    const chain={imports:staticSources.imports.filter(s=>ancestors.has(s.node_id)),collapses:staticSources.collapses.filter(s=>ancestors.has(s.node_id))};
    const coldStaticSources=await bindColdExecutions({execute,sources:chain,ctx,ownedExecutions});
    const read=await readCollapseNativeOutput(channel,{sample_rows:50},ctx,{execute,operation,onRecord:record,now:Date.now,exclusiveNodeOperation:()=>true,coldStaticSources,nativeExecutionProof:execution,ownedPreview},{targetOrigin:origin,targetBuild:'7.4.2'},nativeConfiguration);
    if(!read.cleanup_complete)throw Error('COLD_NATIVE_CLEANUP_UNCONFIRMED');
    data=read.ports[0];
  }
  if(!data){
  const {openManagedJavascriptOutputViews}=target.type==='programming.javascript'?await load('client/lib/javascript-managed-views.mjs'):{};
  const opened = await openNewOutputTable(channel, outputPort,{openViews:args=>target.type==='programming.javascript'
   ?openManagedJavascriptOutputViews({prepared:{document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},node,output:args.output,
     deadline:operation.deadline,targetOrigin:origin,execute,record,receiptOptions:(id,action_key,signature)=>({receipt_namespace:session,
      receipt_id:id,receipt_signature:signature,operation_id:id}),wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{
      receipt_namespace:session,receipt_id:r.id,receipt_signature:r.signature,operation_id:r.id})})
   :openColdOutputViews(channel,args,{node,operation,readReceipt,record})})
  openedPortGuid = opened.port_guid ?? null
  const precision = await configureTablePrecision(channel, opened.table)
  const readSettings = await prepareTableRead(channel, opened.table, {openFilter:args=>openColdTableFilter(channel,args,{node,operation,readReceipt,record})})
  const raw = await readTableOutputPages(channel, opened.table, {
    sampleRows: sampling?.sample_rows??Math.max(10, ...expectedOutputs.map(o=>o.rows.length)),
  })
  const observedColumns=precision.fields.map(f=>({name:f.key,label:f.label,type:f.type}));
  data = decodeTableOutput(raw, {
    formatProof: precision,
    readSettings,
    expectedColumns: observedColumns,
    requireExactNumbers: true,
  })
  // This reader created this temporary visualizer with openNewOutputTable.
  // Its formats are never saved: the verified owned-package cleanup below
  // discards every temporary view. Rewriting every field's original format
  // here duplicated the expensive precision protocol and timed out wide reports.
  // Exact mask application/readback and value decoding remain mandatory.
  await returnFromOutputTable(channel, opened.table)
  }

  if(expected.clustering_gmeans&&target.type==='datamining.clustering'){
   gmeansRounds.at(-1).push({node,type:target.type,output_port:outputPort,execution,data});
   if(gmeansRounds.length===2){
    if(gmeansRounds[1].length===ports.length){
     const proof=checkGmeansSeedRepeat(rawExpected,...gmeansRounds);
     await record({phase:'gmeans_seed_repeat_verified',...proof,settings_applied:false});
    }
    continue;
   }
  }
  if(execNodeAudit?.node.node_id===node.node_id&&(outputPort!==execNodeAudit.output.port
   ||(openedPortGuid??data?.port_guid)!==execNodeAudit.output.port_guid))throw Error('COLD_EXECNODE_OUTPUT_IDENTITY');
  let conditionActivityProof=null;
  if(target.type==='control.condition'){
   conditionActivityProof=verifyColdConditionReadBinding({
    branch_activity:conditionBranchActivity,
    read_port:outputPort,
    opened_port_guid:openedPortGuid??data?.port_guid,
    execution_id:execution.execution_id,
    read_execution_id:data?.execution_id,
   });
   state.conditionBranchActivity={node,...conditionActivityProof};
   await record({phase:'cold_condition_branch_activity',node,...conditionActivityProof,read_verified:true});
  }
  actual.push({node,type:target.type,label:target.label,output_port:outputPort,execution,data,cold_read_ceiling:coldReadCeiling,
   ...(conditionActivityProof?{port_guid:conditionActivityProof.port_guid,branch_activity:conditionActivityProof.branch_activity}:{}),
   ...(sampling?{sampling_mapping:samplingMappings.get(outputPort)}:{}),
   ...(content_candidate?{content_candidate:true}:{})});
  // Preserve independently read values before correspondence can refuse. A
  // failed match is still FAIL; this private checkpoint makes it diagnosable.
  const checkpoint=JSON.stringify({phase:'independent_cold_read_checkpoint',path:saved.path,outputs:actual});
  const checkpointSecrets=typeof knownSecretVariants!=='undefined'?knownSecretVariants:[config?.api_key,loginPassword].filter(Boolean).flatMap(secret=>[secret,JSON.stringify(secret).slice(1,-1)]);
  if(checkpointSecrets.some(secret=>checkpoint.includes(secret)))throw Error('SECRET_IN_RESULT');
  await writeFile(join(args.output,'actual-readback.json'),checkpoint+'\n');
  }
  }
  // LGD sources materialize their output definitions on the first cold Execute.
  if(expected.lgd)await inspectSavedLgd({load,graph,channelFor,execute,expected,origin,outputProperties:true});
  if(expected.lgd?.source_variable)await inspectSavedLgd({load,graph,channelFor,execute,expected,origin});
  // REST-dependent schemas are restored by cold execution. Inspect the saved
  // export input only after its source has executed and its output was read.
  if(exportInput){
   const [savedExport]=await observeExportDestinations({load,channelFor,execute,includeInputFields:true,
    graph:{...graph,nodes:graph.nodes.filter(n=>n.ref.node_id===exportInput.export_node_id)}});
   if(savedExport.node_id!==exportInput.export_node_id)throw Error('COLD_EXPORT_INPUT_MAPPING_CHANGED');
   exportInput.input_fields=savedExport.input_fields;
   await record({phase:'cold_export_input_mapping',...savedExport,settings_applied:false});
   state.exportObservation={node_id:savedExport.node_id,input_fields:savedExport.input_fields,
    ...(exportCsv?{csv_order:exportCsv}: {})};
   if(expectedOutputs.some(o=>o.output_node_type==='export_input'&&o.column_order==='exact'&&o.header!==false)&&!exportCsv)
    throw Error('COLD_EXPORT_CSV_REQUIRED');
  }
  const samplingResult=sampling?checkSamplingCold(expected,actual,samplingBaseline):null;
  if(expected.clustering_apply)checkApplyRound(rawExpected,actual.filter(r=>r.type==='datamining.clustering'),{cold:true});
  if(expected.clustering_gmeans){
   if(gmeansRounds.length!==2||gmeansRounds[1].length!==2)throw Error('CLUSTERING_GMEANS_REPEAT_MISSING');
   checkGmeansRound(expected,actual.filter(r=>r.type==='datamining.clustering'));
  }
  if(expected.clustering_normalized)checkClusteringRound(expected,actual.filter(r=>r.type==='datamining.clustering'));
  let xmlCorrespondence;
  if(expected.xml_table&&expected.xml_table.target!=='imports.xml'){
   const {target,owner,schema,stages,native_diagnostics}=expected.xml_table;
   xmlCorrespondence=matchColdXmlTableOutputs(actual,expectedOutputs,owner);
   const [validator,payload]=target==='integration.data_to_xml'
    ?['verify_generated_xml',{data:actual[0].data,schema_path:schema,stage:stages.at(-1)}]
    :['verify_extracted_xml',{ports:actual.map(a=>a.data),stage:stages.at(-1),native:native_diagnostics??null}];
   execFileSync('python3',['-B','-c',"import json, runpy, sys; audit=runpy.run_path(sys.argv[1]); audit[sys.argv[2]](**json.load(sys.stdin))",treeAuditPath,validator],
    {input:JSON.stringify(payload),stdio:['pipe','pipe','pipe']});
  }
  if(expected.datamining_plan&&!state.dataminingVerified)throw Error('COLD_DATAMINING_READ_MISSING');
  const correspondence=expected.datamining_plan?[]:typeof externalEffects!=='undefined'&&externalEffects&&expectedOutputs.length===0?[]:(xmlCorrespondence??samplingResult?.correspondence??matchExpectedOutputs(actual,expectedOutputs,{allowExtraPortReads:true,exportInput,exportCsv,factorSigns:expected.factor_signs}));
  const matched=correspondence.map(m=>actual.find(a=>a.node.node_id===m.node.node_id&&a.output_port===m.output_port));
  if(typeof externalEffects!=='undefined'&&externalEffects){
   if(!args['external-audit'])throw Error('EXTERNAL_AUDIT_REQUIRED');
   const auditPayload=JSON.parse(await readFile(resolve(args['external-audit']),'utf8'));
   if(!Number.isSafeInteger(auditPayload?.cold_exports_executed)||auditPayload.cold_exports_executed<0)throw Error('EXTERNAL_AUDIT_INVALID');
   const observedColdExports=auditPayload.cold_exports_executed+coldExportsExecuted;
   state.externalWriteAudit=verifyExternalWriteAudit({...auditPayload,cold_exports_executed:observedColdExports},externalEffects);
   await record({phase:'external_write_audit',...state.externalWriteAudit,settings_applied:false});
  }

  if(variableInventory?.outputs.length===0){
   const returned=await adapter.activateWorkflow({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},{deadline:Date.now()+30000,receipt_id:'cold-return-for-variable-links'});
   if(returned.status!=='SUCCEEDED'||!returned.verified||!returned.cleanup_complete)throw Error('COLD_VARIABLE_LINK_RETURN_UNCONFIRMED');
   const graph=await adapter.observe({document_id:prepared.document_id,workflow_ref:prepared.workflow_ref},Date.now()+30000);
   const links=matchVariableInventoryLinks(graph,variableInventory);
   if(JSON.stringify(links)!==JSON.stringify(state.variableInventory.links))throw Error('COLD_VARIABLE_LINK_CHANGED_AFTER_TABLE');
   await record({phase:'cold_variable_links_after_table',links,settings_applied:false});
  }

  // Независимый reader создаёт временные визуализаторы; Loginom помечает пакет dirty.
  // Cleanup проверяет точное владение пакетом/аккаунтом перед discard.
  if (state.cancelled) throw Error("COLD_CANCELLED")
  state.cleanupAttempted=true;
  const cleanup = await execute(
    makePackageCleanupCode({
      sessionId: session,
      documentId: prepared.document_id,
      account: config.workflow_profile.loginom_user,
      packagePath: saved.path,
      loginomUrl: config.loginom_url,
      loginomBuild: "7.4.2",
      tabTid: prepared.workflow_ref.tab_tid,
      diagnosticDiscard: true,
      diagnosticWaitForIdle: true,
    }),
  )
  await writeFile(join(args.output, "cleanup.json"), JSON.stringify(cleanup, null, 2) + "\n")
  state.cleanup=cleanup
  if(cleanup.native_close_readback)await record({phase:'cold_native_close_readback',readback:cleanup.native_close_readback,
    modified_before_close:cleanup.modified_before_close,cleanup_status:cleanup.status,cleanup_reason:cleanup.reason}).catch(()=>undefined)
  if (cleanup.status !== "SUCCEEDED" || !cleanup.package_closed || !cleanup.logged_out)
    throw Error("COLD_CLEANUP_UNCONFIRMED")
  state.closed = true

  const result = {
    status: "PASS",
    phase: "independent_cold_reopen_readback",
    path: saved.path,
    ...(state.exportObservation?{export_observation:state.exportObservation}:{}),
    ...(state.xmlExport?{xml_export_audit:{...state.xmlExport,cold_exports_executed:coldExportsExecuted}}:{}),
    ...(multiple||matched.length===0?{outputs:matched.map(a=>({node:a.node,execution:a.execution,output:{ports:[{...a.data,port:a.output_port,...(a.port_guid?{port_guid:a.port_guid}:{})}]}})),correspondence}
      :{node:matched[0].node,execution:matched[0].execution,output:{ports:[{...matched[0].data,port:matched[0].output_port,...(matched[0].port_guid?{port_guid:matched[0].port_guid}:{})}]}}),
    settingsReapplied: false,
    ...(execNodeAudit?{execnode_identity:{
      node_id:execNodeAudit.node.node_id,
      import_node_id:execNodeAudit.input.node_id,
      base_node_ids:execNodeAudit.bases.map(n=>n.node_id).sort(),
      port_guid:execNodeAudit.output.port_guid,
    }}:{}),
    ...(state.dataminingVerified?{datamining_readback:'PASS'}:{}),
    ...(state.externalWriteAudit?{external_write_audit:state.externalWriteAudit}:{}),
    ...(graph.loop_for?{loop_for:graph.loop_for}:{}),
    ...(graph.supernode_variable_boundary?{supernode_variable_boundary:graph.supernode_variable_boundary}:{}),
    ...(state.assnrulesExclusion?{assnrules_exclusion:state.assnrulesExclusion}:{}),
    ...(state.variableInventory?{variable_inventory:state.variableInventory}:{}),
    ...(state.bindingInventory?{binding_inventory:state.bindingInventory}:{}),
    ...(state.treeOutputs?{tree_outputs:state.treeOutputs}:{}),
    ...(state.conditionBranchActivity?{condition_branch_activity:state.conditionBranchActivity}:{}),
    ...(state.conditionSavedSettings?{condition_saved_settings:state.conditionSavedSettings}:{}),
    ...(state.referenceAudit?{reference_audit:state.referenceAudit}:{}),
    ...(samplingResult?{sampling_invariants:samplingResult.evidence}:{}),
    cleanup: {
      package_closed: cleanup.package_closed === true,
      logged_out: cleanup.logged_out === true,
    },
  }
  const body = JSON.stringify(result, null, 2)
  // run-check no longer writes api_key; an absent key must not match the text "undefined".
  if (knownSecretVariants.some((secret) => body.includes(secret))) throw Error("SECRET_IN_RESULT")
  await writeFile(join(args.output, "result.json"), body + "\n")
  console.log(
    JSON.stringify({
      status: result.status,
      phase: result.phase,
      path: saved.path,
      ...(state.exportObservation?{export_observation:state.exportObservation}:{}),
      settingsReapplied: false,
      cleanup: result.cleanup,
    }),
  )
} catch(error) {
  state.failure=state.cancelled?"COLD_CANCELLED":String(error?.message??error)
  if(state.openAttempted&&state.prepared?.status!=='READY'&&!state.openFailure)
    state.openFailure={status:state.prepared?.status??'UNCONFIRMED',reason:state.prepared?.reason??state.failure}
  const activeSecretVariants = typeof knownSecretVariants !== 'undefined'
    ? knownSecretVariants
    : [config?.api_key, loginPassword].filter(Boolean).flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1)])
  for(const secret of activeSecretVariants){
    state.failure=state.failure.split(secret).join('[REDACTED]')
    if(state.openFailure)state.openFailure.reason=String(state.openFailure.reason).split(secret).join('[REDACTED]')
  }
  if (!state.cancelled) throw Error(state.failure)
} finally {
  // Cold teardown: one native cleanup, then browser, including cancellation.
  try {
  if(state.openFailure&&page&&!state.cleanupExpired) {
    let timer
    const budget=Math.max(0,Math.min(1000,(state.openDeadline??Date.now())-Date.now()))
    let snapshot={status:'unavailable',reason:'open_deadline_exceeded'}
    if(budget>0)try {
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve({status:'unavailable',reason:'diagnostic_timeout'}),budget)})
      snapshot=await Promise.race([timeout,rawExecute(makeColdOpenDiagnosticCode({loginomUrl:config.loginom_url,
        loginomBuild:'7.4.2',account:config.workflow_profile.loginom_user}))])
    } catch {snapshot={status:'unavailable',reason:'diagnostic_read_failed'}} finally {clearTimeout(timer)}
    await record({phase:'cold_open_refused_native',open_failure:state.openFailure,snapshot})
      .catch(()=>{state.openDiagnosticUnconfirmed=true})
  }
  const failedOpen=state.openFailure&&state.prepared?.status!=='READY'
    &&(state.prepared?.effect_possible===true||!state.prepared&&state.openAttempted)
  if (!state.cleanupExpired && !state.closed && !state.cleanupAttempted && (failedOpen || state.prepared?.status === "READY" && state.prepared.package_ref?.path === saved.path)) {
    // A rejected readonly opening owns only this diagnostic copy, never the
    // writer's lock. Native cleanup rechecks its mode and refuses dirty copies.
    const readOnly = state.prepared?.workflow_ref?.navigation_path.some(item => item.label.endsWith("(только чтение)"))
    state.cleanupAttempted=true
    await rawExecute(
      failedOpen?makeFailedOpenCleanupCode({sessionId:session,operationId:'cold-open',account:config.workflow_profile.loginom_user,
        packagePath:saved.path,loginomUrl:config.loginom_url,loginomBuild:'7.4.2'}):makePackageCleanupCode({
        sessionId: session,
        documentId: state.prepared.document_id,
        account: config.workflow_profile.loginom_user,
        packagePath: saved.path,
        loginomUrl: config.loginom_url,
        loginomBuild: "7.4.2",
        tabTid: state.prepared.workflow_ref.tab_tid,
        diagnosticReadOnly: readOnly,
        // Cancellation has no complete persisted-change inventory proving
        // Table-only changes. Never turn package ownership into discard proof.
        // A check failed before any cold Execute preserves its dirty state for
        // diagnosis. After an Execute it discards without save and logs out, so
        // the account's lock cannot make the next cold Open readonly.
        diagnosticDiscard: !readOnly && !state.cancelled && (!state.failure || state.executionDispatched === true),
        diagnosticWaitForIdle: !readOnly && !state.cancelled && (!state.failure || state.executionDispatched === true),
      }),
    )
      .then(async (result) => {
        state.cleanup=result
        if(result.native_close_readback)await record({phase:'cold_native_close_readback',readback:result.native_close_readback,
          modified_before_close:result.modified_before_close,cleanup_status:result.status,cleanup_reason:result.reason}).catch(()=>undefined)
        return writeFile(join(args.output, "cleanup.json"), JSON.stringify(result, null, 2) + "\n")
      })
      .catch(async () => {
        state.cleanup={status:'BLOCKED',reason:'COLD_PACKAGE_CLEANUP_UNCONFIRMED',package_closed:false,logged_out:false}
        await writeFile(join(args.output,'cleanup.json'),JSON.stringify(state.cleanup,null,2)+'\n')
      })
  }
  if(state.failure&&!state.cleanupExpired)await writeFile(join(args.output,'result.json'),JSON.stringify({status:'FAIL',
   phase:'independent_cold_reopen_readback',path:saved.path,settingsReapplied:false,error:state.failure,
   ...(state.openFailure?{reason:state.openFailure.reason,open_failure:state.openFailure}:{}),
   ...(state.openDiagnosticUnconfirmed?{open_diagnostic_recorded:false}:{}),
   ...(state.exportObservation?{export_observation:state.exportObservation}:{}),
   ...(state.cancelled?{cancellation:{signal:state.cancelled,cleanup_budget_exhausted:false,
    lock_may_remain:state.cleanup?.package_closed!==true}}:{}),
   cleanup:{status:state.cleanup?.status??'BLOCKED',reason:state.cleanup?.reason??(state.cleanup?.status==='SUCCEEDED'?null:state.cleanup?'CLEANUP_UNCONFIRMED':'CLEANUP_NOT_ADMITTED'),
    package_closed:state.cleanup?.status==='SUCCEEDED'&&state.cleanup.package_closed===true,
    logged_out:state.cleanup?.status==='SUCCEEDED'&&state.cleanup.logged_out===true}},null,2)+'\n')
  } finally {
    await context?.close()
    clearTimeout(state.cancelTimer)
    signals.forEach((signal,i) => process.off(signal,handlers[i]))
  }
}

async function loadSaved(value) {
  // Путь пакета Loginom передаётся напрямую; локальный JSON — {path, node?}.
  if (value.endsWith(".lgp")) return { path: value }
  const parsed = JSON.parse(await readFile(resolve(value), "utf8"))
  if (typeof parsed === "string" && parsed.endsWith(".lgp")) return { path: parsed }
  if (parsed && typeof parsed.path === "string") return { path: parsed.path, node: parsed.node }
  throw Error("SAVED_SHAPE_INVALID")
}

}

async function verifyColdXmlSourceSetting({load,channel,execute,prepared,source,input,record}){
 const {openPreparedWizard}=await load('client/lib/node-wizard-open.mjs');
 const {closePreparedWizard}=await load('client/lib/node-wizard-close.mjs');
 if(!input?.destination)throw Error('COLD_XML_INPUT_PROOF_MISSING');
 await channel.revealGraphNode({target:'body'});
 await openPreparedWizard(channel);
 try{
  let path;
  if(source.type==='imports.text'){
   const {isTextImportSourceReady}=await load('client/lib/text-import-procedure.mjs');
   const state=await channel.observe({condition:'saved XML scenario CSV source',ready:isTextImportSourceReady});
   const field=state.wizard.import_source?.fields?.source_path;
   if(field?.status!=='observed'||field.truncated)throw Error('COLD_XML_INPUT_PATH_UNOBSERVED');
   path=field.value;
  }else{
   const {readPreparedNodeContext}=await load('client/lib/node-context.mjs');
   const binding={document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node:source.ref};
   path=await execute('async page=>('+readColdXmlImportPath.toString()+')(page,'
    +JSON.stringify(binding)+','+readPreparedNodeContext.toString()+')');
  }
  if(path!==input.destination)throw Error('COLD_XML_INPUT_PATH_CHANGED');
 }finally{
  const closed=await closePreparedWizard(channel);
  if(closed.verified!==true||closed.settings_applied!==false)throw Error('COLD_XML_SOURCE_SETTINGS_CANCEL');
 }
 await record({phase:'cold_xml_input_path_verified',node:source.ref,settings_applied:false});
}

async function readColdXmlImportPath(page,binding,readOwner){
 const before=await readOwner(page,binding);
 if(!before.verified||before.surface!=='wizard')throw Error('COLD_XML_WIZARD_OWNER');
 const value=await page.evaluate(prefix=>{
  const tid=prefix+';WizrdMCF;ImportXmlPreviewWizard;edtFileName;ValueControl';
  const matches=[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')]
   .filter(el=>el.getClientRects().length>0);
  const field=matches.length===1&&globalThis.Ext?.getCmp(matches[0].id);
  if(field?.el?.dom!==matches[0]||typeof field?.getValue!=='function')throw Error('COLD_XML_INPUT_PATH_UNOBSERVED');
  return field.getValue();
 },binding.workflow_ref.prefix);
 const after=await readOwner(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))throw Error('COLD_XML_WIZARD_OWNER_CHANGED');
 return value;
}

async function verifyColdXmlExportDestination({load,channel,execute,prepared,node,destination,record}){
 const {openPreparedWizard,boundWizardDeactivationConfirmation}=await load('client/lib/node-wizard-open.mjs');
 const {closePreparedWizard,cancelledWizardReady}=await load('client/lib/node-wizard-close.mjs');
 const {readPreparedNodeContext}=await load('client/lib/node-context.mjs');
 const binding={document_id:prepared.document_id,workflow_ref:prepared.workflow_ref,node};
 await channel.revealGraphNode({target:'body'});
 let deactivation;
 try{
  await openPreparedWizard({...channel,perform:step=>channel.perform({...step,resolve:s=>{
   const action=step.resolve(s);
   if(action.verb!=='confirm_wizard_deactivation')return action;
   deactivation={snapshot:s,opening:step.identity(s)};
   throw Error('COLD_XML_EXPORT_DESTINATION_DEACTIVATION_REQUIRED');
  }})});
 }catch(error){
  if(!deactivation)throw error;
  const verified=await declineColdXmlExportDeactivation(channel,deactivation,boundWizardDeactivationConfirmation,cancelledWizardReady)
   .catch(()=>false);
  await record({phase:'cold_xml_export_deactivation_cancel',node,verified}).catch(()=>undefined);
  throw error;
 }
 let observed;
 try{
  // The runtime has no supported wizard_step from input_mapping to this page.
  // Read only a rendered native field. An unavailable field cannot attest a saved path.
  observed=await execute('async page=>('+readColdXmlExportPath.toString()+')(page,'
   +JSON.stringify(binding)+','+readPreparedNodeContext.toString()+')');
  if(observed!==destination)throw Error('COLD_XML_EXPORT_DESTINATION_CHANGED');
 }finally{
  const closed=await closePreparedWizard(channel);
  if(closed.verified!==true||closed.settings_applied!==false)throw Error('COLD_XML_EXPORT_SETTINGS_CANCEL');
 }
 await record({phase:'cold_xml_export_destination_verified',node,destination:observed,settings_applied:false});
}

async function declineColdXmlExportDeactivation(channel,{snapshot,opening},boundWizardDeactivationConfirmation,cancelledWizardReady){
 // Use the runtime's negative-answer binding for this exact native portal.
 const cancellation={kind:'deactivation',release_opening:{node:snapshot.prepared_node_context,
  workflow_ref:snapshot.workflow_ref,document:snapshot.dom_epoch.document,origin:snapshot.origin,
  build:snapshot.loginom_build,active_tab_ref:snapshot.active_tab_ref,package_identity:snapshot.package_identity,
  navigation:snapshot.workflow_navigation,dialog:snapshot.ui.dialogs[0]}};
 const question=await channel.observe({condition:'same export deactivation question before declining',
  wizardConfirmation:cancellation,ready:s=>boundWizardDeactivationConfirmation(s,cancellation)
   &&boundWizardDeactivationConfirmation(s,opening)});
 const no=question.ui.elements.find(e=>e.tid==='msgbox;tlb;cancel'&&e.label==='Нет'
  &&e.signature?.dialog_ref===cancellation.release_opening.dialog.ref&&e.allowed_actions?.includes('click'));
 // One act uses the fresh snapshot and its receipt. A lost reply permits no replay.
 const declined=await channel.act({verb:'click',ref:no.ref});
 if(declined.output?.gesture_applied!==true)return false;
 await channel.observe({condition:'export node graph after declining deactivation',quietGraph:true,
  ready:s=>cancelledWizardReady(s,opening)&&s.wizard_pending_owner?.status!=='observed'
   &&!s.prepared_node_context.pending_wizard_node});
 return true;
}

async function readColdXmlExportPath(page,binding,readOwner){
 const before=await readOwner(page,binding);
 if(!before.verified||before.surface!=='wizard'||before.input_port||before.output_port
    ||!['document_id','workflow_id','node_id'].every(key=>before[key]===binding.node[key]))
  throw Error('COLD_XML_EXPORT_DESTINATION_OWNER');
 const value=await page.evaluate(rootTid=>{
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const visible=element=>element.checkVisibility({checkVisibilityCSS:true});
  const roots=exact(rootTid);
  const forms=exact(rootTid+';ExportXmlParamsWizard').filter(visible);
  if(roots.length!==1||forms.length!==1||!roots[0].contains(forms[0]))return null;
  const fields=exact(rootTid+';ExportXmlParamsWizard;edtFileName;ValueControl').filter(visible);
  if(fields.length!==1||!forms[0].contains(fields[0]))return null;
  const field=globalThis.Ext?.getCmp?.(fields[0].id);
  return field?.el?.dom===fields[0]&&typeof field.getValue==='function'?field.getValue():null;
 },before.tid);
 const after=await readOwner(page,binding);
 if(JSON.stringify(before)!==JSON.stringify(after))throw Error('COLD_XML_EXPORT_DESTINATION_OWNER');
 if(typeof value!=='string'||value.length===0)throw Error('COLD_XML_EXPORT_DESTINATION_UNOBSERVED');
 return value;
}

async function verifyColdXmlFiles({contract,load,prepared,execute,origin,session,config,record,output}){
 const {createActionRuntime}=await load('client/lib/executor.mjs');
 const {createStorageBinding,requireStorageDestination}=await load('client/lib/storage-policy.mjs');
 const {prepareStorageFiles,storageFilesSession}=await load('client/lib/studio-ops/storage-files-session.mjs');
 const {connectionXsdScenarioOp}=await load('client/lib/studio-ops/connection-xsd-scenario.mjs');
 const {connectionXsdWizardOp}=await load('client/lib/studio-ops/connection-xsd-wizard.mjs');
 const directory=config.workflow_profile?.package_directory?.replace(/\/$/,'');
 const binding=createStorageBinding({sessionId:session,origin,build:'7.4.2',documentId:prepared.document_id,
  account:prepared.loginom_account,directories:{inputs:directory,exports:directory,packages:directory}});
 const studioWorkspace={loginomUrl:config.loginom_url,metadata:{
  sessionId:session,workspaceReady:true,workflowRef:prepared.workflow_ref,
  workspacePreparation:{operation_id:'cold-open',state:prepared},
 }};
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},execute,onRecord:record,
  targetOrigin:origin,targetBuild:'7.4.2',getStorageBinding:()=>binding,allowCandidate:true,
  cacheDirectory:join(output,'xml-source-cache'),studioWorkspace});
 const ids={document_id:prepared.document_id,workflow_id:prepared.workflow_ref.workflow_id};
 const {link,file,connection_id}=contract.xsd??{};
 if(!file?.destination||!link?.link_id||!connection_id)throw Error('COLD_XML_XSD_PROOF_MISSING');
 const snapshot=await runtime.runStudioOp(connectionXsdScenarioOp,{...ids,operation_id:'cold-xml-links',action:'inspect_nodes'});
 const links=snapshot.output?.nodes?.flatMap(n=>n.outgoing_xsd).filter(l=>l.target_node_id===contract.owner.node_id);
 if(snapshot.status!=='SUCCEEDED'||snapshot.cleanup_complete!==true||links?.length!==1
    ||Object.keys(link).some(key=>link[key]!==links[0][key]))throw Error('COLD_XML_XSD_LINK_CHANGED');
 const card=await runtime.runStudioOp(connectionXsdWizardOp,{...ids,operation_id:'cold-xml-card',action:'read',connection_id});
 const files=card.output?.settings?.files;
 if(card.status!=='SUCCEEDED'||card.cleanup_complete!==true||files?.length!==1||files[0]!==file.destination)
  throw Error('COLD_XML_XSD_CARD_CHANGED');
 const checkBoundFile=(want,isExport)=>{
  if(!want||typeof want.destination!=='string'||want.destination.endsWith('/')||/[*?]/.test(want.destination))
   throw Error('COLD_XML_FILE_UNLOCATED');
  const normalized=requireStorageDestination(want.destination,binding.directories,'inputs');
  if(isExport&&!normalized.startsWith(binding.directories.exports+'/'))
   throw Error('Destination is outside the selected Loginom directory');
  if(!Number.isSafeInteger(want.bytes)||want.bytes<0||want.bytes>16777216
     ||typeof want.sha256!=='string'||!/^[0-9a-f]{64}$/.test(want.sha256))
   throw Error('COLD_XML_SOURCE_BYTES_CHANGED');
  return normalized;
 };
 let exportFile;
 try{
  const wanted=[file,contract.input??contract.stages?.at(-1)?.input];
  if(contract.effects?.kind==='create_xml'){
   checkBoundFile({destination:contract.destination,bytes:contract.actual_bytes?.bytes,sha256:contract.actual_bytes?.sha256},true);
   const exportDirectory=contract.destination.slice(0,contract.destination.lastIndexOf('/'));
   const listOnlyEntry=async (path,operation_id)=>{
    const listed=await runtime.serverDownload({operation_id,path},'dock_storage_list');
    const inventory=listed.output;
    if(listed.status!=='SUCCEEDED'||listed.cleanup_complete!==true||inventory?.complete!==true
       ||inventory.truncated!==false||inventory.directory!==path||inventory.entries?.length!==1)
     throw Error('COLD_XML_EXPORT_DIRECTORY_DIFF');
    return inventory.entries[0];
   };
   const separator=exportDirectory.lastIndexOf('/');
   const parentEntry=await listOnlyEntry(exportDirectory.slice(0,separator),'cold-xml-parent-inventory');
   if(parentEntry?.kind!=='folder'||parentEntry.name!==exportDirectory.slice(separator+1))
    throw Error('COLD_XML_EXPORT_DIRECTORY_DIFF');
   const entry=await listOnlyEntry(exportDirectory,'cold-xml-inventory');
   if(entry?.kind!=='file'||entry.path!==contract.destination||entry.bytes!==contract.actual_bytes?.bytes)
    throw Error('COLD_XML_EXPORT_DIRECTORY_DIFF');
   exportFile={destination:entry.path,bytes:entry.bytes,sha256:contract.actual_bytes.sha256};
   wanted.push(exportFile);
  }
  const privateXmlFiles=[];
  const publicDownloadFiles=[];
  for(const want of wanted){
   const isExport=want.destination===contract.destination;
   const path=checkBoundFile(want,isExport);
   if(/\.(?:xml|xsd)$/i.test(path))privateXmlFiles.push({...want,destination:path,isExport});
   else publicDownloadFiles.push({...want,destination:path,isExport});
  }
  // Decision A1 (stage1-batch5-cold-xml-calctree-r01-2026): verify XML/XSD bytes
  // privately in the browser via storageBinding without widening storage-policy downloads.
  if(privateXmlFiles.length>0){
   const preparedSession=prepareStorageFiles({getStorageBinding:()=>binding,studioWorkspace});
   const task={...preparedSession,deadline:Date.now()+60000,
    files:privateXmlFiles.map(want=>({path:want.destination,bytes:want.bytes,sha256:want.sha256}))};
   const proof=await execute('async page=>page.evaluate(({task})=>('
    +verifyColdXmlBytesInBrowser.toString()+')(task,'+storageFilesSession.toString()+'),'+JSON.stringify({task})+')');
   if(proof?.cleanup_complete!==true)throw Error('COLD_XML_DOWNLOAD_CLEANUP');
   if(proof?.verified!==true)throw Error(proof?.error_code||'COLD_XML_SOURCE_BYTES_CHANGED');
   if(!Array.isArray(proof.files)||proof.files.length!==privateXmlFiles.length)
    throw Error('COLD_XML_SOURCE_BYTES_CHANGED');
   for(const [i,want] of privateXmlFiles.entries()){
    const actual=proof.files[i];
    if(actual?.path!==want.destination||actual?.bytes!==want.bytes
       ||actual?.sha256!==want.sha256||!Number.isFinite(actual?.mtime))
     throw Error('COLD_XML_SOURCE_BYTES_CHANGED');
    await record({phase:want.isExport?'cold_xml_export_verified':'cold_xml_source_verified',
     ...ids,destination:want.destination,bytes:want.bytes,sha256:want.sha256,
     transport:'private_storage_binding_hash'});
   }
  }
  for(const [i,want] of publicDownloadFiles.entries()){
   const source=await runtime.serverDownload({operation_id:'cold-xml-source-'+i,path:want.destination},'dock_storage_source');
   const located=source.output?.source;
   const ref=located?.server_source_ref;
   if(source.status!=='SUCCEEDED'||source.cleanup_complete!==true||!ref
      ||located.path!==want.destination||located.bytes!==want.bytes)throw Error('COLD_XML_FILE_UNLOCATED');
   const operation_id='cold-xml-download-'+i;
   let receipt=await runtime.serverDownload({operation_id,server_source_ref:ref},'dock_storage_download_start');
   if(receipt.state!=='settled')receipt=await runtime.serverDownload({operation_id,timeout_ms:60000},'dock_storage_download_wait');
   if(receipt.status!=='SUCCEEDED'||receipt.cleanup_complete!==true||receipt.output?.coverage!=='downloaded_copy')
    throw Error('COLD_XML_DOWNLOAD_UNCONFIRMED');
   const bytes=await readFile(receipt.output.path);
   if(bytes.length!==want.bytes||createHash('sha256').update(bytes).digest('hex')!==want.sha256)
    throw Error('COLD_XML_SOURCE_BYTES_CHANGED');
   await record({phase:want.isExport?'cold_xml_export_verified':'cold_xml_source_verified',
    ...ids,destination:want.destination,bytes:want.bytes,sha256:want.sha256});
  }
 }finally{
  if((await runtime.cleanupServerCache())?.cleanup_complete!==true)throw Error('COLD_XML_DOWNLOAD_CLEANUP');
 }
 return exportFile;
}

async function verifyColdXmlBytesInBrowser(task,storageFilesSession){
 let cleanup_complete=true;
 const need=(condition,code='COLD_XML_SOURCE_BYTES_CHANGED')=>{if(!condition)throw Error(code);};
 const verified_files=[];
 try{
  const {guard:guardSession,main,conn}=storageFilesSession({need:ok=>need(ok,'COLD_XML_SESSION_CHANGED')},task);
  const workspace=main?.Items?.Workspace;
  const tab=workspace?.getActiveTab?.();
  const controller=tab?.Controller;
  const workflow=controller?.Node?.data?.node;
  const guard=()=>{
   guardSession();
   need(workflow&&main.Items.Workspace===workspace&&workspace.getActiveTab()===tab
    &&tab.Controller===controller&&controller.Node?.data?.node===workflow,'COLD_XML_SESSION_CHANGED');
  };
  const withResource=async(open,read)=>{
   guard();
   let resource;
   try{resource=await open();}
   catch(error){cleanup_complete=false;throw error;}
   need(resource,'COLD_XML_FILE_UNLOCATED');
   try{return await read(resource);}
   finally{
    try{need(await globalThis.ReleaseObject(resource,true)!==false,'COLD_XML_DOWNLOAD_CLEANUP');}
    catch(error){cleanup_complete=false;throw error;}
   }
  };
  guard();
  const mode=globalThis.bg?.TBGFileOpenMode?.fomRead;
  const share=globalThis.bg?.TBGShareFileMode?.sfmShareDenyWrite;
  need(Number.isInteger(mode)&&Number.isInteger(share)&&typeof globalThis.ReleaseObject==='function'
   &&typeof globalThis.crypto?.subtle?.digest==='function','COLD_XML_FILE_READ_UNAVAILABLE');
  const storage=await conn.Session.get_FileStorage();
  need(storage&&typeof storage.FileExists==='function'&&typeof storage.GetFileInfo==='function'
   &&typeof storage.OpenFile==='function','COLD_XML_FILE_READ_UNAVAILABLE');
  for(const {path,bytes,sha256} of task.files){
   need(await storage.FileExists(path)===true,'COLD_XML_FILE_UNLOCATED');
   const stamp=()=>withResource(()=>storage.GetFileInfo(path),async info=>{
    need(await info.Size===bytes,'COLD_XML_SOURCE_BYTES_CHANGED');
    const time=(await info.Time)?.getTime();
    need(Number.isFinite(time),'COLD_XML_SOURCE_BYTES_CHANGED');
    return time;
   });
   const before=await stamp();
   await withResource(()=>storage.OpenFile(path,mode,share),async stream=>{
    need(typeof stream.ReadBuffer==='function','COLD_XML_FILE_READ_UNAVAILABLE');
    const content=new Uint8Array(bytes);
    for(let offset=0;offset<bytes;offset+=16384){
     guard();
     const block=content.subarray(offset,offset+16384);
     const count=await stream.ReadBuffer(block);
     need(count==null||count===block.length,'COLD_XML_SOURCE_BYTES_CHANGED');
    }
    need(await stamp()===before,'COLD_XML_SOURCE_BYTES_CHANGED');
    const digest=await globalThis.crypto.subtle.digest('SHA-256',content);
    const actual=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
    need(actual===sha256,'COLD_XML_SOURCE_BYTES_CHANGED');
    verified_files.push({path,bytes,sha256:actual,mtime:before});
   });
  }
  guard();
  return {verified:true,cleanup_complete,files:verified_files};
 }catch(error){
  return {verified:false,cleanup_complete,error_code:typeof error?.message==='string'?error.message:'COLD_XML_SOURCE_BYTES_CHANGED'};
 }
}

async function observeDataminingImport({load,graph,channelFor,revealSource,plan}) {
 selectDataminingColdRead(graph,plan);
 const target=graph.nodes.find(n=>n.ref.node_id===plan.import_node_id);
 const channel=channelFor(target.ref,'cold-datamining-import');
 const {openPreparedWizard}=await load('client/lib/node-wizard-open.mjs');
 const {closePreparedWizard}=await load('client/lib/node-wizard-close.mjs');
 const {isTextImportSourceReady}=await load('client/lib/text-import-procedure.mjs');
 const {selectPreparedGraphNode}=await load('client/lib/node-graph-selection.mjs');
 const {showMissingValuesMappingTable}=await load('client/lib/missing-values-output.mjs');
 await revealSource(target);
 const selected=await channel.observe({condition:'cold saved import selection',
  ready:s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'&&s.wizard?.status==='absent'});
 await selectPreparedGraphNode(channel,selected,'cold select saved import',{refreshReplacedBody:true});
 const cancel=async()=>{
  const closed=await closePreparedWizard(channel);
  if(!closed.verified||!closed.cleanup_complete||closed.settings_applied!==false)
   throw Error('COLD_DATAMINING_IMPORT_CANCEL');
 };
 await openPreparedWizard(channel);
 let source_path;
 try {
  const {wizard}=await channel.observe({condition:'cold saved import source',ready:isTextImportSourceReady});
  source_path=wizard.import_source.fields.source_path.value;
  if(source_path!==Object.values(plan.rounds).at(-1).source.path)throw Error('COLD_DATAMINING_IMPORT_PATH');
 }finally{await cancel();}
 await channel.openOutputPort(0);
 try {
  await showMissingValuesMappingTable(channel);
  const {node_mapping}=await channel.observe({condition:'cold saved import schema',readMappings:true,
   ready:s=>s.node_mapping?.verified===true&&s.node_mapping.inventory_complete===true});
  const fields=node_mapping.target_fields.filter(f=>!f.excluded).map(({name,label,type})=>({name,label,type}));
  return {imports:[{node_id:target.ref.node_id,configuration:{source:{source_path},output_mapping:{fields}}}],
   collapses:[],crossTables:[]};
 }finally{await cancel();}
}

async function readDataminingModelId(channel,node) {
 // Require a native model observation tied to this node. A process, node or
 // saved package identity cannot serve as the identity of the fitted model.
 const observed=await channel.observe({condition:'cold saved model identity',readModelIdentity:true,ready:s=>
  s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'&&s.wizard?.status==='absent'});
 const model=observed.node_model_identity;
 if(model?.verified!==true||model.source!=='native_saved_model'||typeof model.model_id!=='string'||!model.model_id.trim()
  ||!['document_id','workflow_id','node_id'].every(k=>model.node?.[k]===node[k]))
  throw Error('COLD_DATAMINING_NATIVE_MODEL_ID_UNAVAILABLE');
 return model.model_id;
}

async function recordColdPackageModified({execute,record,makeSavedPackageStateCode,options,stage}) {
 let modified=null;
 try {
  const state=await execute(makeSavedPackageStateCode(options));
  if(typeof state?.modified==='boolean'&&state.read_only===true&&state.package_path===options.packagePath)modified=state.modified;
 } catch { /* Diagnostic failure must not replace an existing scenario outcome. */ }
 await record({phase:'cold_package_modified_observed',stage,package_path:options.packagePath,
  modified,available:modified!==null,read_only:true,settings_applied:false});
}
