import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {findStudioOp} from '../../lib/studio-ops/registry.mjs';
import {proveXmlXsdLink} from '../../lib/imports-xml-xsd.mjs';
import {createCandidateNodeSupport} from '../../lib/node-support.mjs';

const path = '/fixture/schema.xsd';
const sourceId = 'xsd-reference', targetId = 'xml-target';
const connectionId = 'd0000000-0000-4000-8000-000000000001';
const stop = 'verified XML XSD admission before any node action';
const unbound = 'XML XSD history did not bind the delivered path';

export function xmlHistoryFixture(ui, records) {
  const {metadata, loginomUrl} = ui.workspaceContext.studioWorkspace;
  const {state} = metadata.workspacePreparation;
  const {document_id, workflow_ref, loginom_account, target} = state;
  workflow_ref.navigation_path = [{tid: workflow_ref.prefix + ';cnrNaviMode;b.s_fixture', label: 'Module'},
    {tid: workflow_ref.prefix + ';cnrNaviMode;b.s_scenario', label: 'Scenario'}];
  const scope = {document_id, workflow_id: workflow_ref.workflow_id};
  const origin = new URL(loginomUrl).origin;
  const targetBuild = target.loginom_build;
  const binding = {document_id, session_id: metadata.sessionId, loginom_account, origin, loginom_build: targetBuild};
  const {globals, controller, document, page} = ui;

  const interfaces = Object.fromEntries([
    'IBGModelConnectionComponentEngine', 'IBGXSDFilesConnection',
    'IBGXSDFilesConnectionConfigurator', 'IBGDerivedFileStorage',
  ].map(name => [name, Symbol(name)]));
  Object.assign(globals.bg, interfaces);
  globals.safeCast = (value, type) => value?.[type] ?? null;
  const module = ui.workflow.ParentNode;
  const list = module.FConnectionsNode;
  const nativeNode = records[0].data.Data;
  const nativeCard = nativeNode.ParentNode;
  nativeNode.Guid = '{' + connectionId.toUpperCase() + '}';
  const derived = {UseBaseFileStorage: false};
  const config = {XSDFiles: [path], RootFileStorage: {[interfaces.IBGDerivedFileStorage]: derived}};
  const xsd = {get Connected() {return records[0].data.ConnectionStatus === 1;}};
  const connection = {[interfaces.IBGXSDFilesConnection]: xsd, [interfaces.IBGXSDFilesConnectionConfigurator]: config};
  nativeNode.Component = {Engine: {[interfaces.IBGModelConnectionComponentEngine]: {Connection: connection}}};
  Object.defineProperty(nativeNode, 'Status', {get: () => xsd.Connected ? 4 : 2});
  list.FSubNodes = {FItems: [nativeCard]};

  const query = document.querySelectorAll.bind(document);
  document.querySelectorAll = selector => {
    const prefix = /^\[data-tid\^="([^"]+)"\]$/.exec(selector)?.[1];
    return prefix ? query('[data-tid]').filter(el => el.getAttribute('data-tid').startsWith(prefix)) : query(selector);
  };
  page.evaluate = async (fn, arg) => structuredClone(await runInNewContext(
    typeof fn === 'string' ? fn : `(${fn})(${JSON.stringify(arg)})`, globals));
  const {prefix} = workflow_ref;
  const canvas = ui.addElement(document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  canvas.rect = {x: 5, y: 5, width: 900, height: 550};
  const shapes = new Map(), links = [];
  const reference = {FGuid: sourceId, FIconCls: 'bg-vendor-icon-xsdfilesconnection', data: {SourceNode: nativeNode}};
  const xml = {FGuid: targetId, FIconCls: 'bg-vendor-icon-importxml'};
  ui.addElement(document.body, 'div', {tid: workflow_ref.navigation_path[1].tid, text: 'Scenario'});
  for (const n of [reference, xml]) {
    n.FCell = {geometry: {x: 100, y: 100}};
    n.FLabel = {parent: n, FCell: {parent: n.FCell}, FRawValue: n.FGuid};
    shapes.set(n.FCell, ui.addElement(canvas, 'div', {tid: prefix + ';Graph;' + n.FGuid}));
  }
  function port(parent, name, type, token, x) {
    const p = {parent, FName: name, FType: type, FSubType: 6, FGuid: parent.FGuid + '-port', FCell: {id: token, parent: parent.FCell}};
    parent.FPorts = [{FCollection: [p]}];
    const shape = ui.addElement(canvas, 'div', {tid: prefix + ';Graph;' + parent.FGuid + ';' + token});
    shape.rect = {x, y: 120, width: 20, height: 20};
    shapes.set(p.FCell, shape);
    return p;
  }
  const from = port(reference, 'Connection', 1, 'Output_Connection-0', 150);
  const to = port(xml, 'XSDConnection', 0, 'Input_Connection-2', 225);
  const handler = {marker: {}};
  const graph = {container: canvas, view: {getState: cell => ({shape: {node: shapes.get(cell)}})},
    getSelectionCells: () => [], setSelectionCells: () => {}, connectionHandler: handler};
  const cache = {};
  controller.FController.FDiagram = {FNodes: {FCollection: [reference, xml]}, FLinks: {FCollection: links},
    FmxGraph: graph, FValidatedConnectionsCache: {FCache: cache}};
  let hovering;
  page.mouse = {
    async move(x, y) {
      hovering = [from, to].find(p => shapes.get(p.FCell) === document.elementFromPoint(x, y));
      if (graph.isMouseDown && hovering === to) {
        cache[from.FCell.id] = {[to.FCell.id]: true};
        handler.marker.validState = {cell: to.FCell};
      }
    },
    async down() {
      assert.equal(hovering, from);
      graph.isMouseDown = true;
      handler.first = {x: 0, y: 0};
      handler.previous = {cell: from.FCell};
    },
    async up() {
      if (hovering === to && handler.marker.validState?.cell === to.FCell) {
        const cell = {edge: true, source: from.FCell, target: to.FCell};
        from.FCell.edges = to.FCell.edges = [cell];
        links.push({FGuid: 'xsd-edge', FCell: cell, FSourcePort: from, FTargetPort: to});
        const tid = prefix + ';Graph;' + [sourceId, from.FCell.id, targetId, to.FCell.id].join('|');
        shapes.set(cell, ui.addElement(canvas, 'div', {tid}));
      }
      graph.isMouseDown = false;
      handler.first = handler.previous = null;
    },
  };
  page.keyboard = {async press() {handler.marker.validState = null;}};
  const node = {...scope, node_id: targetId};
  const xsdInput = {connection_id: connectionId, source_node_id: sourceId,
    source: {kind: 'verified_delivery', artifact_id: 'xsd', upload_operation_id: 'xsd-upload'}};
  const support = createCandidateNodeSupport({targetOrigin: origin, targetBuild});
  const options = {...support, targetOrigin: origin, targetBuild, allowCandidate: true, getStorageBinding: () => binding,
    nodeApplyDriverFactory: options => ({
      async verifySource(parameters, ctx) {
        const xsd = parameters.xml_import.xsd, card = await options.xmlXsdCardRead(xsd, ctx);
        if (card?.path !== path) throw Error(unbound);
        await proveXmlXsdLink(options, ctx, xsd, {card});
        throw Object.assign(Error(stop), {nodePhaseRefusal: {
          phase: 'source', status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true,
        }});
      },
      ...Object.fromEntries(['mapPorts', 'openWizard', 'finish', 'finishGraph', 'waitExecution', 'readOutput', 'verifyContinuation']
        .map(name => [name, () => assert.fail('unexpected ' + name)])),
    }),
  };
  const apply = (runtime, read_operation_id, overrides) => runtime.runNodeApply({
    operation_id: 'apply-xml', contract_revision: '1.0.0', document_id, workflow_ref,
    target: {kind: 'existing', type: 'imports.xml', ref: node}, mode: 'xsd', inputs: [], mappings: [], finish: 'execute',
    parameters: {source: {kind: 'verified_delivery', artifact_id: 'xml', upload_operation_id: 'xml-upload'},
      xml_import: {xsd: {...xsdInput, read_operation_id, ...overrides}, namespace: 'urn:xml', root: 'Root', fields: [{path: ['Root', 'Id']}]}},
    read: {ports: [0], sample_rows: 10, require_exact_numbers: true},
    budgets: {configure_ms: 10000, execute_ms: 10000, total_ms: 10000},
  });
  const link = (runtime, extra = {}) => runtime.runStudioOp(findStudioOp('dock_connection_xsd_scenario'), {
    ...scope, operation_id: 'link-xsd', action: 'link_xsd',
    source_node_id: sourceId, target_node_id: targetId, target_port_tid: 'Input_Connection-2', ...extra,
  });
  return {options, link, apply, connectionId, config, derived, links, reference, binding};
}

export async function assertXmlHistoryAdmission(f, {afterLink, xsd, loseLinkReply, error = stop} = {}) {
  const {runReceipt, runtime, xml} = f;
  const read = await runReceipt('read', {connection_id: xml.connectionId});
  assert.equal(read.status, 'SUCCEEDED', JSON.stringify([read.error, f.gestures]));
  assert.equal(read.output.active, false);
  assert.deepEqual(read.output.settings.files, [path]);
  assert.equal(read.output.settings.use_base_file_storage_icon, false);
  const connect = await runReceipt('connect', {connection_id: xml.connectionId});
  assert.equal(connect.status, 'SUCCEEDED');
  assert.equal(connect.output.active, true);
  assert.equal(connect.effect_possible, true);
  xml.loseLinkReply = loseLinkReply;
  const link = await xml.link(runtime);
  if (loseLinkReply) {
    assert.equal(xml.links.length, 1, 'native link was made before the reply was lost');
    assert.equal(link.status, 'AMBIGUOUS');
    assert.equal(link.cleanup_complete, false);
    await assert.rejects(xml.apply(runtime, read.operation_id), /operation remains pending/);
    return;
  }
  assert.equal(link.status, 'SUCCEEDED', JSON.stringify(link.error));
  assert.equal(link.output.link.target_port, 'Input_Connection-2');
  await afterLink?.(f);
  const gestures = f.gestures.length;
  const outcome = await xml.apply(runtime, read.operation_id, xsd);
  assert.equal(outcome.error.message, error);
  assert.equal(f.gestures.length, gestures, 'XML admission must use only read-only observations');
}

export const xmlHistoryCases = [
  ['admits a real inactive read, activation and link', {}],
  ['refuses a link whose browser reply was lost', {loseLinkReply: true}],
  ['refuses a second connect even if already active', {
    async afterLink({runReceipt, xml}) {
      const repeat = await runReceipt('connect', {connection_id: xml.connectionId});
      assert.equal(repeat.status, 'SUCCEEDED');
      assert.equal(repeat.effect_possible, false);
    }, error: unbound,
  }],
  ['refuses a link from another reference', {xsd: {source_node_id: 'another-reference'}, error: unbound}],
  ['refuses a disconnected card', {
    async afterLink({runReceipt, xml}) {
      assert.equal((await runReceipt('disconnect', {connection_id: xml.connectionId})).status, 'SUCCEEDED');
    }, error: unbound,
  }],
  ['refuses a changed session', {
    afterLink({xml}) {xml.binding.session_id = 'other-session';}, error: unbound,
  }],
  ['refuses a different active path with the same basename', {
    afterLink({xml}) {xml.config.XSDFiles = ['/other/schema.xsd'];},
    error: 'XML import: active XSD settings differ or could not be verified',
  }],
  ['refuses a change of active storage mode', {
    afterLink({xml}) {xml.derived.UseBaseFileStorage = true;},
    error: 'XML import: active XSD settings differ or could not be verified',
  }],
  ['refuses an edge replaced after linking', {
    afterLink({xml}) {xml.links[0].FGuid = 'different-edge';},
    error: 'XML import: verify the existing XSD edge on Input_Connection-2 before configuration',
  }],
];
