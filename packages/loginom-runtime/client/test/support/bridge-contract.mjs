import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {javascriptContextReceiptSchema,javascriptContextReply} from '../../lib/javascript-context-read.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import { createArtifactStore } from '../../lib/artifacts.mjs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { Client as ProtocolClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as workspace from '../../lib/workspace.mjs';
import { Page, nodeParameters } from './executor-fixture.mjs';
import { createBundledSkillFixture } from './bundled-skill-fixture.mjs';
import { createActionCatalogFixture } from './action-catalog-fixture.mjs';
import {nativeErrorKnownValue,nativeErrorPlainTexts,nativeErrorRedactionCases,nativeErrorRedactionClasses,
  nativeErrorRedactionFailures} from './native-error-redaction-cases.mjs';
import {createActionRuntime,executorTools,makeArtifactUploadCode,makeNativeOutputDownloadCode,makeArtifactDownloadCode,
  rebindNodeTargetLinkEpochs,readNodeTargetLinkValidation,makeCapabilityCode,withBrowserReceipt,parseCapabilityResult} from '../../lib/executor.mjs';

// The SDK client compiles every advertised outputSchema on each listTools().
// The bridge advertises several identical large schemas, so compile each
// distinct schema once per client; every tool keeps the same Ajv validation.
class SchemaCachingValidator extends AjvJsonSchemaValidator {
  #validators = new Map();
  getValidator(schema) {
    const key = JSON.stringify(schema);
    if (!this.#validators.has(key)) this.#validators.set(key, super.getValidator(schema));
    return this.#validators.get(key);
  }
}

// Exercise the actual bridge request handler and MCP Server/Client protocol.
// Only external services, catalog delivery and browser transport are replaced;
// no localhost listener, real browser, credentials or model is involved.
test('MCP application refusals remain typed normal content and the same connection can create a node afterwards', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-bridge-contract-'));
  const resources = await createBundledSkillFixture(t);
  const page = new Page(); let browserCalls = 0, preparationPath=[];
  const sourceCalls=[];
  let browserPause, nodePause, actionRuntime, nodeHandlers, recordExecution;
  const catalog = await createActionCatalogFixture();
  const compatibility = catalog.compatibility;
  const fault = process.env.LOGINOM_TEST_CATALOG_FAULT;
  let failures = 0, preparedDrafts = 0;
  const diagnostics = [];
  const fail = phase => {
    const target = fault?.split('-')[0];
    const limit = fault?.endsWith('-two') ? 2 : 1;
    if (target !== phase || failures >= limit) return;
    failures++;
    throw fault?.includes('semantic') ? Error('invalid catalog') : Object.assign(Error('TLS EOF'), { code: 'ECONNRESET' });
  };
  class ExternalClient {
    constructor(identity) { this.browser = identity.name === 'loginom-dock-browser'; }
    async connect(transport) { this.transport = transport; if (!this.browser) fail('initialize'); }
    async close() { this.transport?.onclose?.(); }
    async listTools() { if (!this.browser) fail('list'); return { tools: [{ name: this.browser ? 'browser_run_code_unsafe' : 'read', inputSchema: { type: 'object', additionalProperties: true } }] }; }
    async callTool(request) {
      if (!this.browser) {
        fail('read');
        assert.equal(request.name, 'read');
        const text = catalog.files.get(request.arguments.uris[0]);
        assert.equal(typeof text, 'string');
        return { content: [{ type: 'text', text }] };
      }
      assert.equal(this.browser, true);
      assert.equal(request.name, 'browser_run_code_unsafe');
      if(browserPause){const pause=browserPause;browserPause=null;pause.enter();await pause.wait;}
      browserCalls++;
      const code = request.arguments.code;
      if (code.includes('async function prepareWorkspace(')) preparedDrafts++;
      const output = code.includes('async function prepareWorkspace(')
        ? { status: 'READY', target: compatibility, authenticated: true, created_draft: true, effect_possible: true, document_id: 'fixture-document', target_verified: true, package_ref: {path:null,persisted:false}, workflow_ref: { tab_tid: page.tabTid, prefix: page.prefix, workflow_id: 'fixture-workflow', navigation_path: preparationPath } }
        : code.includes('async function observeGeometry(')
        ? { version:1, source:'prepare_same_browser_page', observed:{document_id:'fixture-document'}, fixture:true }
        : await page.execute(code);
      return { content: [{ type: 'text', text: JSON.stringify(output) }] };
    }
  }
  let browserEnvironment;
  class ExternalTransport { constructor(options) { if (options?.env) browserEnvironment = options.env; } }
  mock.module('@modelcontextprotocol/sdk/client/index.js', { namedExports: { Client: ExternalClient } });
  mock.module('@modelcontextprotocol/sdk/client/stdio.js', { namedExports: { StdioClientTransport: ExternalTransport, getDefaultEnvironment: () => ({}) } });
  mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js', { namedExports: { StreamableHTTPClientTransport: ExternalTransport } });
  // The external browser fixture represents the pinned Mac target even when
  // this protocol test runs on the Linux build host. Keep real preparation and
  // target validation; supply only that explicit simulated client platform.
  mock.module(new URL('../../lib/workspace.mjs', import.meta.url).href, { namedExports: { ...workspace,
    makeWorkspacePrepareCode: options => workspace.makeWorkspacePrepareCode({ ...options, platform: 'darwin' }),
  } });
  mock.module(new URL('../../lib/executor.mjs', import.meta.url).href, { namedExports: {
    executorTools,makeArtifactUploadCode,makeNativeOutputDownloadCode,makeArtifactDownloadCode,
    rebindNodeTargetLinkEpochs,readNodeTargetLinkValidation,makeCapabilityCode,withBrowserReceipt,parseCapabilityResult,
    createActionRuntime: options => {
      recordExecution=options.onRecord;
      return actionRuntime=createActionRuntime({...options,
        nodeApplyHandlers:nodeHandlers=new Map(options.nodeApplyHandlers),
        nodeApplyDriverFactory:input=>input.operation.id==='bridge-background'
          ?Object.fromEntries(['verifySource','mapPorts','openWizard','finish','waitExecution','readOutput','verifyContinuation']
            .map(name=>[name,()=>{throw Error('Unexpected background browser driver: '+name);}])):options.nodeApplyDriverFactory(input),
        onRecord:async event=>{
          const recorded=await options.onRecord(event);
          if(nodePause&&event.operation_id==='bridge-background'&&event.phase==='prepared'){
            const pause=nodePause;nodePause=null;pause.enter();await pause.wait;
          }
          return recorded;
        },
        nodeTargetAdapterFactory:()=>({observe:async request=>{
          assert.equal(request.target.kind,'existing');assert.equal(request.target.type,'programming.javascript');
          sourceCalls.push('graph');return {nodes:[{ref:request.target.ref,type:'programming.javascript'}],links:[]};
        }}),
        javascriptSourceAdapterFactory: () => ({active:false,uncertain:false,
        async open({owner}) {sourceCalls.push('open');return {owner};},
        async read(handle,{owner}) {assert.deepEqual(handle.owner,owner);sourceCalls.push('read');
          return {owner,source:'const sample = "Привет 😀";\n',settings:{generation:true}};},
        async discard(handle,{owner}) {assert.deepEqual(handle.owner,owner);sourceCalls.push('discard');
          return {closed:true,owner};}})});
    },
  } });
  const { createBridge } = await import('../../lib/bridge.mjs');
  const session = { directory, browserCli: '/unit/browser.mjs', browserConfig: '/unit/browser.json', browserRoot: '/unit/browser',
    metadata: { client: '0.1.0-test', clientRevision: 'd'.repeat(64), sessionId: 'unit-bridge-session' }, async save() {} };
  const config = { resources: resources.resources, endpoint: 'https://dock.invalid/mcp', apiKey: 'UNIT-NONSECRET', loginomUrl: 'https://loginom.invalid/?testable=true', mode: 'executor-replay',
    actionManifestUri: catalog.manifestUri, actionManifestSha256: catalog.manifestSha256 };
  let bridge, client;
  try {
    session.artifactStore=await createArtifactStore({directory:join(directory,'input')});
    const sourcePath=join(directory,'private-source.csv');await writeFile(sourcePath,'abc');
    const admitted=await session.artifactStore.admit({sourcePath,name:'sales.csv',bytes:3,
      sha256:createHash('sha256').update('abc').digest('hex')});
    const connectionValue='fixture-journal-connection-value',shortValue='~z';
    const starting = createBridge(config, session, {browserSecrets:[connectionValue,shortValue,nativeErrorKnownValue],
      startup: { onFailure: (error, detail) => diagnostics.push({ error, ...detail }) } });
    if (fault?.endsWith('-two') || fault?.includes('semantic')) {
      await assert.rejects(starting, /TLS EOF|invalid catalog/);
      assert.equal(failures, fault.endsWith('-two') ? 2 : 1);
      assert.equal(preparedDrafts, 0); assert.equal(browserCalls, 0);
      assert.equal(diagnostics.length, failures);
      return;
    }
    bridge = await starting;
    const odbc='ODBC: PWD={sample-first;sample-second,sample-third}}sample-last};UID=reader';
    const unbraced='ODBC: pWd=sample phrase, second part;UID=reader\nPWD=sample tail with spaces';
    const driverPassword='Driver: Password=fixture several words;UID=reader\nPASSWORD=fixture last words';
    const doubledQuotes=['Password="fixture double"";masked double tail";UID=reader',
      "PWD='fixture single'';masked single tail';UID=reader"].join('\n');
    const profile=`Файл «${win32.join('C:\\','Users','Example Name','input.csv')}» недоступен`;
    const classVariants=Object.values(nativeErrorRedactionClasses).flat();
    await recordExecution({operation_id:'journal-native-error',phase:'node_execution_error_toast_observed',
      failure:{code:'NODE_EXECUTION_FAILED',message:'Safe failure',
        native:{source:'loginom_error_toast',message:driverPassword+'\n'+doubledQuotes}},
      native_processes:{processes:[{error_details:'Console: '+connectionValue+'; https://example.test/private-path'},
        {error_details:'Short: '+shortValue},{error_details:odbc},{error_details:unbraced},
        ...nativeErrorRedactionCases.map(([,message])=>({error_details:message})),
        ...classVariants.map(variant=>({error_details:variant.message})),
        ...nativeErrorPlainTexts.map(message=>({error_details:message}))]},
      outcome:{output:{ui:{dialogs:[{error_toast:{kind:'error',message:`Toast: ${connectionValue}; ${odbc}; ${profile}\n${unbraced}`}}]}}}});
    const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
    const evidence=journal.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.operation_id==='journal-native-error');
    assert.ok(evidence,'the native observation must be durable');
    assert.equal(evidence.failure.message,'Safe failure');
    assert.equal(evidence.failure.native.message,
      'Driver: Password= [redacted];UID=reader\nPASSWORD= [redacted]\nPassword= [redacted];UID=reader\n[redacted];UID=reader');
    assert.equal(evidence.native_processes.processes[0].error_details,'Console: [redacted]; [URL скрыт]');
    assert.equal(evidence.native_processes.processes[1].error_details,'[сообщение скрыто]');
    assert.equal(evidence.native_processes.processes[2].error_details,'ODBC: [redacted];UID=reader');
    assert.equal(evidence.native_processes.processes[3].error_details,'ODBC: [redacted];UID=reader\n[redacted]');
    const recorded=evidence.native_processes.processes.slice(4).map(process=>process.error_details);
    assert.deepEqual(recorded.slice(0,nativeErrorRedactionCases.length),nativeErrorRedactionCases.map(([, ,expected])=>expected));
    const classFailures=nativeErrorRedactionFailures(classVariants,
      (variant,index)=>recorded[nativeErrorRedactionCases.length+index]);
    assert.deepEqual(classFailures.slice(0,5),[],`${classFailures.length} of ${classVariants.length} JSONL variants failed`);
    assert.deepEqual(recorded.slice(nativeErrorRedactionCases.length+classVariants.length),nativeErrorPlainTexts);
    assert.doesNotMatch(journal,/qz7(?:left|right|file|host|path|user|known)/);
    // The procedure compares the journal copy of a sanitized failure with the
    // failure itself; any rewrite turns a verified failure into NODE_APPLY_STOPPED.
    const sanitize=createRedactor([nativeErrorKnownValue],{sanitizeNativeErrors:true}).nativeText;
    const sanitizedFailures=classVariants.flatMap(variant=>{
      const message=sanitize(variant.message);
      return [{code:'NODE_EXECUTION_FAILED',message,native:{source:'loginom_error_toast',message}},
        {code:'NODE_EXECUTION_FAILED',message:('Loginom сообщил после запуска: '+message).slice(0,1000),
          native:{source:'loginom_post_launch_error_toast',attribution:'own_action_wait',message}}];
    });
    const acknowledged=await recordExecution({operation_id:'journal-native-failures',phase:'node_execution_error_toast_observed',
      failures:sanitizedFailures});
    const changed=acknowledged.failures.filter((failure,index)=>JSON.stringify(failure)!==JSON.stringify(sanitizedFailures[index]));
    assert.deepEqual(changed.slice(0,3),[],`${changed.length} of ${sanitizedFailures.length} sanitized failures changed in the journal`);
    assert.equal(evidence.outcome.output.ui.dialogs[0].error_toast.message,
      'Toast: [redacted]; ODBC: [redacted];UID=reader; Файл «[путь скрыт]» недоступен\nODBC: [redacted];UID=reader\n[redacted]');
    assert.doesNotMatch(journal,/sample-(?:first|second|third|last)|sample (?:phrase|tail)|second part|with spaces|Example Name/);
    assert.doesNotMatch(journal,/fixture (?:several|last)|several words|last words/);
    assert.doesNotMatch(journal,/fixture (?:double|single)|masked (?:double|single) tail/);
    assert.ok(!journal.includes(connectionValue));
    assert.ok(!journal.includes(shortValue));
    if (fault) { assert.equal(failures, 1); assert.equal(diagnostics.length, 1); assert.equal(diagnostics[0].retry, true); }
    for (const key of ['DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'WAYLAND_DISPLAY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP']) {
      if (process.platform === 'linux' && process.env[key] && !process.env[key].startsWith('()'))
        assert.equal(browserEnvironment[key], process.env[key]);
      else assert.equal(Object.hasOwn(browserEnvironment, key), false);
    }
    assert.equal(browserEnvironment.PLAYWRIGHT_BROWSERS_PATH, session.browserRoot);
    assert.equal(browserEnvironment.DOCK_TEST_SECRET, undefined);
    client = new ProtocolClient({ name: 'test-agent', version: '1.0.0' }, { jsonSchemaValidator: new SchemaCachingValidator() });
    const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);
    assert.match(client.getInstructions(), /activate.*loginom-automation/i);
    assert.match(client.getInstructions(), /Help, diagnostics, and package reports do not require/i);
    const listed = await client.listTools();
    const describeTool=listed.tools.find(tool=>tool.name==='dock_action_describe');
    assert.match(describeTool.description,/never combine action_key/);
    assert.equal(new AjvJsonSchemaValidator().getValidator(describeTool.inputSchema)({action_key:'package.save_checkpoint',node_types:['imports.text']}).valid,false);
    assert.ok(Buffer.byteLength(JSON.stringify(describeTool))<46000);
    assert.ok(listed.tools.some(tool => tool.name === 'dock_operation_recover'));
    assert.ok(listed.tools.some(tool => tool.name === 'dock_artifact_upload'));
    assert.ok(listed.tools.some(tool => tool.name === 'dock_artifact_verify'));
    for(const name of ['dock_node_apply','dock_node_resume','dock_node_status','dock_node_wait','dock_node_cancel','dock_node_stop',
      'dock_artifact_deliver','dock_artifact_delivery_status','dock_artifact_delivery_resume'])
      assert.ok(listed.tools.some(tool=>tool.name===name),name);
    const caption=listed.tools.find(tool=>tool.name==='dock_node_apply').inputSchema.properties.target.properties.label;
    assert.match(caption.description,/No ; \| < >/);
    assert.equal(new AjvJsonSchemaValidator().getValidator(caption)('Debt > 0').valid,false);
    assert.ok(Buffer.byteLength(JSON.stringify(caption))<2000);
    const rejectedVerify=await client.callTool({name:'dock_artifact_verify',arguments:{operation_id:'u',verification_id:'v',
      observation_id:'o',file_ref:'r',download_path:'/private/replaced'}});
    assert.equal(JSON.parse(rejectedVerify.content[0].text).error.code,'REQUEST_REJECTED');
    assert.equal(browserCalls,0);
    const rejectedUpload=await client.callTool({name:'dock_artifact_upload',arguments:{artifact_id:'a',upload_grant_id:'g',
      observation_id:'o',operation_id:'u',destination:'/other'}});
    assert.equal(JSON.parse(rejectedUpload.content[0].text).error.code,'REQUEST_REJECTED');
    assert.equal(browserCalls,0);
    const unpreparedCards=await client.callTool({name:'dock_action_describe',arguments:{node_types:['imports.text','transform.calculator']}});
    assert.notEqual(unpreparedCards.isError,true,JSON.stringify(unpreparedCards));
    assert.equal(JSON.parse(unpreparedCards.content[0].text).node_types.length,2);
    const available = await client.callTool({ name: 'dock_action_describe', arguments: {} });
    assert.notEqual(available.isError, true);
    assert.deepEqual(JSON.parse(available.content[0].text).available_actions, ['node.add', 'link.create', 'package.save_as', 'node.configure_text_import', 'package.save_checkpoint']);
    assert.equal(browserCalls, 0);

    // Bootstrap starts from a known blank browser page, before mocked preparation.
    page.url = () => 'about:blank';
    let releaseBrowser,enteredBrowser,timer;
    const entered=new Promise(resolve=>{enteredBrowser=resolve;});
    browserPause={enter:enteredBrowser,wait:new Promise(resolve=>{releaseBrowser=resolve;})};
    const bootstrapPending=client.callTool({ name: 'dock_workspace_observe', arguments: { scope: 'bootstrap' } });
    await entered;
    const describePending=client.callTool({name:'dock_action_describe',arguments:{node_types:['imports.text']}});
    let descriptionAvailable;
    try{
      descriptionAvailable=await Promise.race([describePending.then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),2000);})]);
    }finally{clearTimeout(timer);releaseBrowser();}
    const bootstrap=await bootstrapPending;
    assert.notEqual((await describePending).isError,true);
    assert.equal(descriptionAvailable,true,'diagnostic describe must not queue behind browser work');
    const initial = JSON.parse(bootstrap.content[0].text);
    assert.equal(initial.status, 'SUCCEEDED');
    assert.equal(initial.output.bootstrap, true);
    assert.equal(initial.effect_possible, false);
    assert.equal(browserCalls, 1);
    assert.equal(session.metadata.workspaceReady, undefined);
    assert.equal(session.metadata.archiveActive, undefined);
    assert.equal(page.drops, 0);
    const premature = await client.callTool({ name: 'dock_workspace_observe', arguments: { scope: 'graph' } });
    assert.equal(JSON.parse(premature.content[0].text).status, 'FAILED');
    assert.equal(browserCalls, 1);

    const prepareSchema=listed.tools.find(tool=>tool.name==='dock_prepare').inputSchema;
    assert.match(prepareSchema.properties.intent.description,/first use open_package/);
    assert.match(prepareSchema.properties.workflow_ref.description,/THIS runtime/);
    assert.ok(Buffer.byteLength(JSON.stringify(prepareSchema))<46000);
    const invalidPreparation = await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:'../bad.lgp'}});
    assert.equal(invalidPreparation.isError,true);
    assert.equal(session.metadata.workspacePreparation,undefined);
    assert.equal(browserCalls,1);
    const prepared = await client.callTool({ name: 'dock_prepare', arguments: {} });
    assert.notEqual(prepared.isError, true, JSON.stringify(prepared));
    const metadata = JSON.parse(prepared.content[0].text);
    assert.equal(metadata.prepared, true);
    assert.equal(preparedDrafts, 1, 'catalog retry must never repeat draft creation');
    assert.equal(metadata.source, 'bundled');
    assert.match(metadata.skillRevision, /^[a-f0-9]{64}$/);
    assert.equal(session.metadata.skillPath, resources.directory);
    assert.equal(metadata.workspace.browser_geometry.source,'prepare_same_browser_page');
    assert.deepEqual(metadata.input_artifacts,[admitted]);
    assert.equal(JSON.stringify(metadata.input_artifacts).includes(sourcePath),false);
    assert.deepEqual(metadata.executor.available_actions, ['node.add', 'link.create', 'package.save_as', 'node.configure_text_import', 'package.save_checkpoint']);
    assert.equal(prepared.content.length, 1);
    assert.equal(metadata.skillPath, resources.directory);
    assert.equal(Object.hasOwn(metadata, 'skillUri'), false);
    const beforeInvalid = browserCalls;
    assert.ok(metadata.executor.candidate_operation_tools.includes('dock_node_apply'));
    assert.ok(metadata.executor.candidate_operation_tools.includes('dock_artifact_deliver'));
    const sourceRequest={kind:'source',operation_id:'bridge-source',document_id:'fixture-document',
      workflow_ref:{workflow_id:'fixture-workflow',tab_tid:page.tabTid,prefix:page.prefix,
        navigation_path:[{tid:page.prefix+';scenario',label:'Scenario'}]},
      node:{document_id:'fixture-document',workflow_id:'fixture-workflow',node_id:'source-node'}};
    const beforeSource=browserCalls;
    const sourceResponse=await client.callTool({name:'dock_node_read',arguments:sourceRequest});
    assert.notEqual(sourceResponse.isError,true,JSON.stringify(sourceResponse).slice(0,1000));
    const sourceReceipt=JSON.parse(sourceResponse.content[0].text);
    assert.equal(sourceReceipt.kind,'source');
    assert.equal(sourceReceipt.source_text,'const sample = "Привет 😀";\n');
    assert.equal(sourceReceipt.source_sha256,createHash('sha256').update(sourceReceipt.source_text).digest('hex'));
    assert.deepEqual(sourceResponse.structuredContent,sourceReceipt);
    assert.deepEqual(sourceCalls,['graph','open','read','read','read','discard']);
    assert.equal(browserCalls,beforeSource,'the fixture adapter owns the source path without output Execute');
    const replay=await client.callTool({name:'dock_node_read',arguments:sourceRequest});
    assert.deepEqual(replay.structuredContent,sourceReceipt);
    assert.deepEqual(sourceCalls,['graph','open','read','read','read','discard']);
    const undescribed=await client.callTool({name:'dock_node_apply',arguments:{operation_id:'without-card',target:{kind:'new',type:'imports.text'}}});
    assert.equal(undescribed.isError,true);
    assert.equal(JSON.parse(undescribed.content[0].text).error.code,'REQUEST_REJECTED');
    assert.equal(browserCalls,beforeSource);
    const diagnosticTypes=metadata.executor.available_node_types;
    const largeCards=await client.callTool({name:'dock_action_describe',arguments:{node_types:diagnosticTypes}});
    assert.notEqual(largeCards.isError,true);
    assert.ok(Buffer.byteLength(JSON.stringify(largeCards))>46000);
    assert.equal(JSON.parse(largeCards.content[0].text).node_types.length,diagnosticTypes.length);
    const cards=await client.callTool({name:'dock_action_describe',arguments:{node_types:['imports.text','transform.calculator']}});
    const nodeCards=JSON.parse(cards.content[0].text).node_types;
    assert.equal(nodeCards[0].candidate_node_apply_available,true);
    assert.equal(nodeCards[0].full_node_apply_available,false);
    assert.equal(nodeCards[1].candidate_node_apply_available,true);
    assert.equal(nodeCards[1].full_node_apply_available,false);
    assert.deepEqual(nodeCards[1].parameter_schema.required,['expressions']);
    for(const [name,args] of [['dock_node_apply',{}],['dock_node_wait',{operation_id:'missing',timeout_ms:0}],
      ['dock_artifact_deliver',{operation_id:'test',artifact_id:admitted.artifact_id,upload_grant_id:'missing',budget_ms:1000}]]) {
      const response=await client.callTool({name,arguments:args});
      assert.equal(JSON.parse(response.content[0].text).request_rejected,true);
    }
    assert.equal(browserCalls,beforeInvalid);
    for (const key of ['canvas.add_node', 'node.rename', 'workflow.create']) {
      const response = await client.callTool({ name: 'dock_action_run', arguments: { action_key: key, parameters: {} } });
      assert.notEqual(response.isError, true);
      const outcome = JSON.parse(response.content[0].text);
      assert.equal(outcome.status, 'FAILED');
      assert.equal(outcome.error.code, 'REQUEST_REJECTED');
      assert.equal(outcome.request_rejected, true);
      assert.equal(outcome.effect_possible, false);
      assert.equal(response.content.length, 2);
      assert.equal(response.content[1].type, 'text');
      assert.equal(Object.hasOwn(outcome, 'knowledge_context'), false);
      assert.deepEqual(outcome.output.available_actions, ['node.add', 'link.create', 'package.save_as', 'node.configure_text_import', 'package.save_checkpoint']);
    }
    assert.equal(browserCalls, beforeInvalid);
    const succeeded = await client.callTool({ name: 'dock_action_run', arguments: { action_key: 'node.add', parameters: nodeParameters, operation_id: 'after-three-refusals' } });
    assert.notEqual(succeeded.isError, true);
    assert.equal(JSON.parse(succeeded.content[0].text).status, 'SUCCEEDED');
    assert.equal(succeeded.content.length, 2);
    const verification = JSON.parse(succeeded.content[1].text);
    assert.equal(verification.kind, 'dock_outcome_verification');
    assert.equal(verification.operation_id, 'after-three-refusals');
    assert.equal(verification.domain_effect.state, 'verified');
    assert.equal(verification.goal.state, 'not_verified');
    assert.equal(page.drops, 1);
    assert.deepEqual(page.nodes.map(node => node.label), ['Источник']);
    const observed = await client.callTool({ name: 'dock_workspace_observe', arguments: { scope: 'roots' } });
    const observedReceipt = JSON.parse(observed.content[0].text);
    const observedUsage = JSON.parse(observed.content[1].text);
    assert.equal(observedReceipt.status, 'SUCCEEDED');
    assert.equal(observedUsage.kind, 'dock_observation_usage');
    assert.equal(observedUsage.observation_id, observedReceipt.output.observation_id);
    assert.notEqual(observedUsage.observation_id, observedReceipt.operation_id);
    assert.equal(JSON.parse(observed.content[2].text).kind, 'dock_outcome_verification');
    for (const args of observedUsage.root_read_arguments ?? []) {
      assert.ok(observedReceipt.output.ui.elements.some(e => e.ref === args.root_ref && e.kind === 'region' && e.allowed_actions.length === 0));
      assert.equal(args.observation_id, observedReceipt.output.observation_id);
    }
    await client.close();client=null;
    await bridge.close();bridge=null;
    preparationPath=[{tid:page.prefix+';scenario',label:'Scenario'}];
    sourceCalls.length=0;
    const compactDirectory=join(directory,'compact');await mkdir(compactDirectory);
    const compactSession={directory:compactDirectory,browserCli:session.browserCli,browserConfig:session.browserConfig,
      browserRoot:session.browserRoot,metadata:{...session.metadata,sessionId:'unit-bridge-compact'},async save(){},
      artifactStore:await createArtifactStore({directory:join(compactDirectory,'input')})};
    bridge=await createBridge({...config,resultProfile:'user-v1',stateDir:compactDirectory},compactSession);
    client=new ProtocolClient({name:'test-compact-agent',version:'1.0.0'},{jsonSchemaValidator:new SchemaCachingValidator()});
    const [compactAgentTransport,compactBridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(compactBridgeTransport),client.connect(compactAgentTransport)]);
    const compactTools=await client.listTools(),contextTool=compactTools.tools.find(t=>t.name==='dock_node_read');
    const compactDescribe=compactTools.tools.find(tool=>tool.name==='dock_action_describe');
    assert.match(compactDescribe.description,/never combine action_key/);
    assert.equal(new AjvJsonSchemaValidator().getValidator(compactDescribe.inputSchema)({action_key:'package.save_checkpoint',node_types:['imports.text']}).valid,false);
    assert.ok(Buffer.byteLength(JSON.stringify(compactDescribe))<46000);
    assert.deepEqual(contextTool.outputSchema.oneOf[2],javascriptContextReceiptSchema);
    const sourceField={index:0,name:'Value',label:'Value',type:'integer',required:true,field_id:'0'};
    const contextReceipt=javascriptContextReply({owner:sourceReceipt.owner,source:sourceReceipt.source_text,
      settings:{generation:true},redactor:createRedactor(),ports:['input','output'].map(direction=>({direction,port:0,
        port_guid:direction+'-guid',autosync:true,native_reciprocity_verified:true,source_fields:[sourceField],
        target_fields:[{...sourceField,required:false,source:{...sourceField}}]}))});
    const compactReadValidator=new AjvJsonSchemaValidator().getValidator(contextTool.outputSchema);
    assert.equal(compactReadValidator(contextReceipt).valid,true);
    assert.equal(compactReadValidator(sourceReceipt).valid,true);
    assert.equal(compactReadValidator({...contextReceipt,cleanup_complete:false}).valid,false);
    const missingContext=structuredClone(contextReceipt);delete missingContext.ports;
    assert.equal(compactReadValidator(missingContext).valid,false);
    const compactCaption=compactTools.tools.find(tool=>tool.name==='dock_node_apply').inputSchema.properties.target.properties.label;
    assert.deepEqual(compactCaption,caption);
    assert.equal(new AjvJsonSchemaValidator().getValidator(compactCaption)('Debt > 0').valid,false);
    await client.callTool({name:'dock_workspace_observe',arguments:{scope:'bootstrap'}});
    const compactPreparation=compactTools.tools.find(tool=>tool.name==='dock_prepare').inputSchema;
    assert.deepEqual(compactPreparation,prepareSchema);
    const compactPrepare=await client.callTool({name:'dock_prepare',arguments:{}});
    assert.equal(JSON.parse(compactPrepare.content[0].text).prepared,true);
    const graphReply=await client.callTool({name:'dock_workspace_observe',arguments:{scope:'graph'}});
    const graphReceipt=JSON.parse(graphReply.content[0].text);
    assert.equal(graphReceipt.status,'SUCCEEDED');
    assert.equal(graphReceipt.action_key,'workspace.observe');
    assert.match(graphReceipt.operation_id,/^[0-9a-f-]{36}$/);
    assert.notEqual(graphReceipt.operation_id,graphReceipt.output.observation_id);
    assert.deepEqual(graphReply.structuredContent,{operation_id:graphReceipt.operation_id});
    const compactRequest={...sourceRequest,operation_id:'bridge-compact-source',
      workflow_ref:{workflow_id:'fixture-workflow'}};
    const beforeCompact=browserCalls;
    const compactResponse=await client.callTool({name:'dock_node_read',arguments:compactRequest});
    assert.notEqual(compactResponse.isError,true,JSON.stringify(compactResponse).slice(0,1000));
    const compactReceipt=JSON.parse(compactResponse.content[0].text);
    assert.equal(compactReceipt.kind,'source');
    assert.equal(compactReceipt.source_text,sourceReceipt.source_text);
    assert.deepEqual(compactResponse.structuredContent,compactReceipt);
    assert.deepEqual(sourceCalls,['graph','open','read','read','read','discard']);
    assert.equal(browserCalls,beforeCompact);
    nodeHandlers.set('programming.javascript',{revision:'1',modes:['script'],validate:()=>{},
      configure:async()=>({verified:true,cleanup_complete:true})});
    let releaseNode, enterNode;
    const enteredNode=new Promise(resolve=>{enterNode=resolve;});
    nodePause={enter:enterNode,wait:new Promise(resolve=>{releaseNode=resolve;})};
    const background=actionRuntime.startNodeApply({operation_id:'bridge-background',contract_revision:'1.0.0',
      document_id:sourceRequest.document_id,workflow_ref:sourceRequest.workflow_ref,
      target:{kind:'existing',type:'programming.javascript',ref:sourceRequest.node},inputs:[],mode:'script',
      parameters:{},mappings:[],finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},
      budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
    assert.equal(background.state,'running');
    try {
      await Promise.race([enteredNode,actionRuntime.waitNodeApply('bridge-background',{timeoutMs:1000}).then(job=>{
        assert.equal(job.state,'running',JSON.stringify(job));
      })]);
      const beforeRefusal=browserCalls;
      const rejected=await client.callTool({name:'dock_node_read',arguments:{operation_id:'competing-read',
        source_operation_id:'bridge-background',execution:'existing'}});
      assert.notEqual(rejected.isError,true);
      assert.equal(rejected.structuredContent.error.code,'REQUEST_REJECTED');
      assert.equal(rejected.structuredContent.request_rejected,true);
      assert.equal(rejected.structuredContent.next_step.tool,'dock_node_wait');
      assert.equal(rejected.structuredContent.next_step.rejected_operation_id,'competing-read');
      assert.equal(browserCalls,beforeRefusal,'the competing read must not reach the browser');
      const waiting=await client.callTool({name:'dock_node_wait',arguments:{operation_id:'bridge-background',timeout_ms:1}});
      assert.equal(waiting.structuredContent.state,'running');
      assert.equal(bridge.hasActiveWork(),true);
    } finally {
      actionRuntime.cancelNodeApply('bridge-background');
      releaseNode();
      await actionRuntime.waitNodeApply('bridge-background',{timeoutMs:1000});
    }
    const afterRefusal=await client.callTool({name:'dock_node_read',arguments:{...compactRequest,operation_id:'after-refusal'}});
    assert.equal(afterRefusal.structuredContent.source_text,sourceReceipt.source_text);
  } finally {
    await client?.close();
    await bridge?.close();
    mock.restoreAll();
    await rm(directory, { recursive: true, force: true });
  }
});
