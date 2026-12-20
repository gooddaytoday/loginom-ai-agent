import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {addAbortListener} from 'node:events';
import {lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {crc32} from 'node:zlib';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const op = () => findStudioOp('dock_visualizer_cube_manage');

test('Dock registers the Cube tool with all lifecycle actions and XLSX/HTML export', () => {
  assert.ok(op());
  assert.equal(op().action.action_key, 'visualizer.cube.manage');
  assert.deepEqual(op().tool.inputSchema.properties.action.enum, [
    'export', 'cards_list', 'card_rename', 'card_clone', 'card_copy', 'card_cut', 'card_paste',
    'card_delete', 'card_delete_all', 'report_add', 'report_show', 'report_open', 'report_rename', 'report_delete', 'report_reload',
  ]);
  assert.deepEqual(op().tool.inputSchema.properties.format.enum, ['xlsx', 'html']);
});

const first = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const html = Buffer.from('<!DOCTYPE html><html><title>Кросс-таблица</title><table></table></html>');

function xlsx(names = ['[Content_Types].xml', 'xl/workbook.xml']) {
  const local = [], central = [];
  let offset = 0;
  for (const name of names.map(value => Buffer.from(value))) {
    const data = Buffer.from('<?xml version="1.0"?><test/>');
    const header = Buffer.alloc(30), record = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 28);
    record.writeUInt32LE(offset, 42);
    offset += header.length + name.length + data.length;
    local.push(header, name, data);
    central.push(record, name);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

const files = {html, xlsx: xlsx()};

test('exports the current summary in both formats, verifies bytes and replays the receipt', async t => {
  const f = await fixture(t);
  for (const [format, bytes] of Object.entries(files)) {
    const request = {action:'export', format, operation_id:'export-'+format};
    const output = await f.success(request);
    assert.deepEqual(output.export, {
      format, file_name:'cube.'+format, relative_path:'cube-exports/cube.'+format,
      size_bytes:bytes.length, sha256:createHash('sha256').update(bytes).digest('hex'),
      signature_verified:true, temp_cleaned:true, repeat_headers:true,
    });
    assert.deepEqual(await readFile(join(f.artifacts, output.export.relative_path)), bytes);
    assert.deepEqual(await f.success(request), output);
  }
  assert.equal((await f.success({action:'export', format:'html', file_name:'cube.xlsx'})).export.file_name,'cube-2.html');
  assert.deepEqual((await f.exportFiles()).sort(), ['cube-2.html','cube.html','cube.xlsx']);
  assert.equal(f.downloads(), 3);
  assert.equal(f.downloadDeletes(), 3);
  assert.equal(f.atGraph(), true);
});

test('export waits for rendered pivot headers and cells before opening the menu', async t => {
  const f = await fixture(t, {delayedPivotGrid:true});
  await f.success({action:'export', format:'xlsx'});
  assert.equal(f.downloads(), 1);
});

test('export leaves the requested view open and reports disabled export', async t => {
  const f = await fixture(t, {repeatHeaders:false,domMenu:true});
  assert.equal((await f.success({action:'export', format:'html', return_to_scenario:false})).export.repeat_headers, false);
  assert.equal(f.atGraph(), false);
  await f.success({action:'cards_list'});
  assert.equal(f.atGraph(), true);

  const disabled = await fixture(t, {exportDisabled:true,delayedPivotGrid:true});
  await disabled.refuse({action:'export', format:'html'}, 'CUBE_EXPORT_UNAVAILABLE');
  assert.deepEqual(await disabled.exportFiles(), []);
});

test('export rejects invalid format, filenames, groups and invalid action parameters before touching Studio', async t => {
  const f = await fixture(t);
  for (const [patch, error] of [
    [{action:'export'}, /CUBE_EXPORT_FORMAT_INVALID/],
    [{action:'export', format:'pdf'}, /parameters.format/],
    [{action:'export', format:'html', file_name:'../x'}, /parameters.file_name/],
    [{action:'export', format:'html', file_name:'.hidden'}, /parameters.file_name/],
    [{action:'export', format:'html', file_name:'x'.repeat(65)}, /parameters.file_name/],
    [{action:'cards_list', format:'html'}, /Invalid parameter/],
    [{action:'card_rename', name:' '}, /CUBE_CARD_NAME_INVALID/],
    [{action:'card_copy', view_guids:[first, first]}, /unique/],
    [{action:'report_add', group_path:['  ']}, /CUBE_REPORT_GROUP_INVALID/],
    [{action:'cards_list', document_id:'other-doc'}, /VISUALIZER_PREFLIGHT/],
  ]) await assert.rejects(f.run(patch), error);
  assert.equal(f.browserCalls(), 0);
});

test('export cleans up a failed, interrupted, oversized or invalid download', async t => {
  for (const [format, options, code] of [
    ['xlsx', {bytes:xlsx(['[Content_Types].xml'])}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['xlsx', {bytes:Buffer.from('PK\x03\x04[Content_Types].xmlxl/workbook.xml')}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {bytes:Buffer.from('plain text')}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {bytes:Buffer.concat([html, Buffer.from([0])])}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {bytes:Buffer.concat([html, Buffer.from([255])])}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {size:0}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {size:25*1024*1024+1}, 'CUBE_EXPORT_INVALID_SIGNATURE'],
    ['html', {downloadFailure:true}, 'CUBE_EXPORT_FAILED'],
    ['html', {missingDownload:true}, 'CUBE_EXPORT_INTERRUPTED'],
  ]) {
    const f = await fixture(t, options);
    await f.refuse({action:'export', format}, code);
    assert.deepEqual(await f.exportFiles(), []);
    assert.equal(f.atGraph(), true);
  }
});

test('export refuses a symlink directory and mismatched downloaded file without touching the target', async t => {
  const outside = await mkdtemp(join(tmpdir(), 'cube-outside-'));
  t.after(() => rm(outside, {recursive:true, force:true}));
  const target = join(outside, 'untouched.html');
  await writeFile(target, html);
  const f = await fixture(t, {async saveAs(path) {
    assert.equal((await stat(dirname(path))).mode & 0o777, 0o700);
    await symlink(target, path);
  }});
  await f.refuse({action:'export', format:'html'}, 'CUBE_EXPORT_INVALID_SIGNATURE');
  assert.deepEqual(await f.exportFiles(), []);
  const linked = await fixture(t);
  await symlink(outside, join(linked.artifacts, 'cube-exports'), 'dir');
  await assert.rejects(linked.run({action:'export', format:'html'}), /CUBE_EXPORT_DIRECTORY_INVALID/);
  assert.deepEqual(await readFile(target), html);
  assert.deepEqual(await readdir(outside), ['untouched.html']);
  assert.equal(linked.browserCalls(), 0);
});

test('inspect reuses the downloaded receipt without issuing another download', async t => {
  const f = await fixture(t, {disconnect:true});
  const operation_id = 'interrupted';
  const original = await f.run({action:'export', format:'html', operation_id});
  assert.equal(original.error?.code, 'CUBE_MANAGE_UNCONFIRMED');
  const resolved = await f.runtime.inspect({operationId:operation_id});
  assert.equal(resolved.output.state, 'resolved');
  assert.equal(resolved.output.outcome.error?.code, 'CUBE_EXPORT_INTERRUPTED');
  assert.deepEqual(await f.exportFiles(), []);
  assert.equal(f.downloads(), 1);
  await f.success({action:'cards_list'});
});

test('inspect cleans temporary files recreated by a late Playwright save', async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const controller = new AbortController();
  const f = await fixture(t, {async saveAs(path) {
    started.resolve(path);
    await resume.promise;
    await mkdir(dirname(path), {recursive:true});
    await writeFile(path, html);
  }});
  const operation_id = 'late-download';
  const exporting = f.run({action:'export', format:'html', operation_id}, {signal:controller.signal});
  const path = await Promise.race([started.promise, exporting.then(result=>{
    assert.fail(JSON.stringify(result));
  })]);
  try {
    controller.abort();
    assert.equal((await exporting).error?.code,'CUBE_MANAGE_UNCONFIRMED');
    await assert.rejects(lstat(dirname(path)), {code:'ENOENT'});
  } finally {
    resume.resolve();
    await f.browserCall();
  }
  assert.deepEqual(await readFile(path),html);
  const resolved = await f.runtime.inspect({operationId:operation_id});
  assert.equal(resolved.output.outcome.error?.code,'CUBE_EXPORT_INTERRUPTED');
  assert.equal(resolved.output.outcome.cleanup_complete,true);
  assert.deepEqual(await f.exportFiles(),[]);
});

test('cards_list waits for the node activation mask to clear', async t => {
  const f = await fixture(t);
  f.showActivationMask();
  const result = await f.success({action:'cards_list'});
  assert.deepEqual(result.cards.map(card=>card.view_guid), [first]);
  assert.equal(f.atGraph(), true);
});

test('card lifecycle selects only Cube GUIDs and leaves non-Cubes and other ports intact', async t => {
  const f = await fixture(t, {otherCard:true});
  const list = await f.success({action:'cards_list'});
  assert.deepEqual(list.cards.map(row=>[row.view_guid,row.kind]), [[first,'Cube'],[other,'Chart']]);
  assert.equal(list.cards_total, 2);
  assert.equal(list.cards_truncated, false);
  await f.refuse({action:'card_paste'}, 'CUBE_CLIPBOARD_EMPTY');
  await f.refuse({action:'card_delete', view_guid:other}, 'VISUALIZER_CARD_NOT_FOUND');
  await f.refuse({action:'card_rename', output_port:'Output_Data-1', name:'Missing'}, 'VISUALIZER_CARD_NOT_FOUND');
  assert.equal((await f.success({action:'card_rename', name:'Summary'})).view_guid, first);
  const {cloned_view_guid} = await f.success({action:'card_clone', operation_id:'clone'});
  assert.equal((await f.success({action:'card_clone', operation_id:'clone'})).cloned_view_guid, cloned_view_guid);
  await f.refuse({action:'card_copy'}, 'VISUALIZER_CARD_REQUIRED');
  await f.success({action:'card_copy', view_guid:first});
  await f.refuse({action:'card_paste', target_output_port:'Output_DataTree-2'}, 'VISUALIZER_INCOMPATIBLE_OUTPUT');
  const paste = await f.success({action:'card_paste', target_node_id:'target'});
  assert.equal(paste.target_node_id, 'target');
  await f.success({action:'card_cut', view_guids:[cloned_view_guid]});
  assert.ok((await f.success({action:'cards_list'})).cards.some(row=>row.view_guid===cloned_view_guid));
  const moved = await f.success({action:'card_paste', target_output_port:'Output_Data-1'});
  assert.deepEqual(moved.pasted_view_guids, [cloned_view_guid]);
  assert.deepEqual((await f.success({action:'card_delete', node_id:'target', view_guids:paste.pasted_view_guids})).deleted_view_guids,
    paste.pasted_view_guids);
  assert.equal((await f.success({action:'card_delete_all'})).deleted_total, 1);
  assert.deepEqual((await f.success({action:'cards_list'})).cards.map(row=>row.kind), ['Chart']);
  assert.equal((await f.success({action:'cards_list', output_port:'Output_Data-1'})).cards[0].view_guid, cloned_view_guid);
  assert.equal((await f.success({action:'card_delete_all', output_port:'Output_Data-1'})).deleted_total, 1);
});

test('card_paste returns both copied Cube GUIDs when Studio adds the cards on successive ticks', async t => {
  const f = await fixture(t, {staggerPaste:true});
  const {cloned_view_guid} = await f.success({action:'card_clone'});
  await f.success({action:'card_copy', view_guids:[first, cloned_view_guid]});

  const {pasted_view_guids} = await f.success({action:'card_paste', target_node_id:'target'});
  assert.equal(pasted_view_guids.length, 2);
  const {cards} = await f.success({action:'cards_list', node_id:'target'});
  assert.deepEqual(pasted_view_guids, cards.map(row=>row.view_guid));
});

test('card_cut confirms the Cut buffer and card_paste moves the Cube to another node', async t => {
  const f = await fixture(t, {delayedCut:true});
  await f.success({action:'card_copy'});
  const cut = await f.success({action:'card_cut', return_to_scenario:false});
  assert.deepEqual(cut.view_guids, [first]);
  assert.deepEqual(f.cutClipboard(), [first]);

  const paste = await f.success({action:'card_paste', target_node_id:'target'});
  assert.deepEqual(paste.pasted_view_guids, [first]);
  assert.deepEqual((await f.success({action:'cards_list'})).cards, []);
});

test('a second card_cut waits for the selected Cube to replace the previous Cut buffer', async t => {
  const f = await fixture(t, {delayedCut:true});
  const {cloned_view_guid} = await f.success({action:'card_clone'});
  await f.success({action:'card_cut', view_guid:first});

  await f.success({action:'card_cut', view_guid:cloned_view_guid});

  assert.deepEqual(f.cutClipboard(), [cloned_view_guid]);
});

test('card_paste back onto the Cut source port waits for completion and returns the original GUID', async t => {
  const f = await fixture(t, {delayedPaste:true});
  await f.success({action:'card_cut'});

  const {pasted_view_guids} = await f.success({action:'card_paste'});

  assert.deepEqual(pasted_view_guids, [first]);
  assert.equal(f.cutClipboard(), null);
});

test('card_paste refuses a cut Chart before activating Paste', async t => {
  const f = await fixture(t, {otherCard:true, cutClipboard:[other]});
  await f.refuse({action:'card_paste', target_node_id:'target'}, 'VISUALIZER_INCOMPATIBLE_OUTPUT');
  assert.equal(f.pasteActivations(), 0);
  assert.deepEqual(f.cutClipboard(), [other]);
  assert.ok((await f.success({action:'cards_list'})).cards.some(row=>row.view_guid===other && row.kind==='Chart'));
  assert.deepEqual((await f.success({action:'cards_list', node_id:'target'})).cards, []);
});

test('nested report lifecycle works after intermediate placements are removed', async t => {
  const f = await fixture(t, {otherCard:true});
  const group_path = ['Cube smoke', 'Weekly'];
  await f.refuse({action:'report_show'}, 'CUBE_REPORT_NOT_FOUND');
  await f.refuse({action:'report_add', group_path, create_groups:false}, 'CUBE_REPORT_GROUP_NOT_FOUND');
  await f.refuse({action:'report_add', group_path:['Conflict']}, 'CUBE_REPORT_GROUP_CONFLICT');
  assert.equal((await f.success({action:'report_add', group_path})).in_reports,true);
  await f.refuse({action:'report_show', group_path:group_path.slice(0, 1)}, 'CUBE_REPORT_NOT_FOUND');
  const shown = await f.success({action:'report_show', group_path, return_to_scenario:false});
  assert.deepEqual(shown.group_path, group_path);
  assert.deepEqual(shown.reports.map(row=>row.kind), ['Cube']);
  assert.equal(f.atGraph(), false);
  assert.equal((await f.success({action:'report_add', group_path})).already_in_group,true);
  assert.equal((await f.success({action:'report_rename', group_path, name:'Weekly Cube'})).name,'Weekly Cube');
  assert.equal((await f.success({action:'cards_list'})).cards.find(row=>row.view_guid===first).name,'Weekly Cube');
  assert.equal((await f.success({action:'report_reload', group_path})).reloaded,true);
  const deletion = await f.success({action:'report_delete', group_path});
  assert.equal(deletion.in_reports,false);
  assert.equal(deletion.source_card_retained,true);
  assert.ok((await f.success({action:'cards_list'})).cards.some(row=>row.view_guid===first));
  await f.refuse({action:'report_show', group_path}, 'CUBE_REPORT_NOT_FOUND');
});

test('report_open refuses transpose when the source axes must be preserved', async t => {
  const f = await fixture(t);
  const group_path = ['Weekly'];
  await f.success({action:'report_add', view_guid:first, group_path});
  const request = {action:'report_open', view_guid:first, group_path};
  const reportBefore = await f.success({...request, return_to_scenario:false});
  const sourceBefore = structuredClone(f.sourceAxes);
  const browserCalls = f.browserCalls();

  await assert.rejects(f.run({...request, transpose:true, preserve_source_axes:true}), /CUBE_REPORT_SHARED_AXES/);
  assert.equal(f.browserCalls(), browserCalls);
  assert.equal(f.atReportView(), true);
  assert.deepEqual(f.sourceAxes, sourceBefore);

  const reportAfter = await f.success({...request, preserve_source_axes:true});
  assert.deepEqual(reportAfter.axes, reportBefore.axes);
  assert.deepEqual(reportAfter.matrix, reportBefore.matrix);
});

test('report_open reads and transposes the shared layout of the report and its source', async t => {
  const f = await fixture(t);
  const group_path = ['Cube smoke', 'Weekly'];
  await f.success({action:'report_add', view_guid:first, group_path});
  const request = {action:'report_open', view_guid:first, group_path, max_rows:1, max_cols:1};
  const opened = await f.success({...request, return_to_scenario:false});
  assert.equal(f.atReportView(), true);
  assert.deepEqual(opened.axes, {rows:['Region'],columns:['Period'],filters:['Year']});
  assert.equal(opened.matrix.rows_total, 2);
  assert.equal(opened.matrix.rows_truncated, true);
  assert.equal(opened.matrix.rows[0].parts[0].caption, 'East');
  assert.equal(opened.matrix.cells[0][0].numeric_value, 80);
  assert.deepEqual(f.sourceAxes, opened.axes);
  const transposed = await f.success({...request, transpose:true});
  assert.equal(transposed.view_guid, first);
  assert.deepEqual(transposed.axes, {rows:['Period'],columns:['Region'],filters:['Year']});
  assert.equal(transposed.matrix.cols_total, 2);
  assert.equal(transposed.matrix.cols_truncated, true);
  assert.equal(transposed.matrix.columns[0].parts[0].caption, 'East');
  assert.equal(transposed.matrix.cells[0][0].numeric_value, 80);
  assert.deepEqual(f.sourceAxes, transposed.axes);
  assert.equal(f.atGraph(), true);
  const reopened = await f.success(request);
  assert.deepEqual(reopened.axes, transposed.axes);
  assert.deepEqual(reopened.matrix, transposed.matrix);
});

test('report_reload refuses the disabled Studio command and closes its menu', async t => {
  const f = await fixture(t, {reloadDisabled:true});
  const group_path = ['Weekly'];
  await f.success({action:'report_add', group_path});
  for (const return_to_scenario of [false, true]) {
    const result = await f.run({action:'report_reload', group_path, return_to_scenario});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error?.code, 'VISUALIZER_PREFLIGHT');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(f.hasOpenMenu(), false);
    assert.equal(f.atGraph(), return_to_scenario);
  }
});

test('report_reload closes the report menu before recovering from a failed command lookup', async t => {
  const f = await fixture(t, {reloadMissing:true});
  const group_path = ['Weekly'];
  await f.success({action:'report_add', group_path});
  await f.refuse({action:'report_reload', group_path}, 'VISUALIZER_PREFLIGHT');
  assert.equal(f.hasOpenMenu(), false);
  assert.equal(f.atGraph(), true);
});

test('one report_add clears only placements created in intermediate groups', async t => {
  const f = await fixture(t);
  const parent = ['Sales'];
  const group_path = [...parent, 'Weekly'];
  const added = await f.success({action:'report_add', group_path, return_to_scenario:false});
  assert.equal(added.in_reports, true);
  assert.deepEqual(added.group_path, group_path);
  assert.equal(f.atViews(), true);
  assert.equal((await f.success({action:'report_show', group_path})).reports_total, 1);
  await f.refuse({action:'report_show', group_path:parent}, 'CUBE_REPORT_NOT_FOUND');

  const monthly = [...parent, 'Monthly'];
  await f.success({action:'report_add', group_path:[...monthly, 'January']});
  await f.refuse({action:'report_show', group_path:monthly}, 'CUBE_REPORT_NOT_FOUND');

  await f.success({action:'report_add', group_path:parent});
  const branch = [...parent, 'Quarterly'];
  const leaf = [...branch, 'Week 1', 'Detail'];
  await f.success({action:'report_add', group_path:leaf});
  assert.equal(f.atGraph(), true);
  assert.equal((await f.success({action:'report_show', group_path:leaf})).reports_total, 1);
  await f.refuse({action:'report_show', group_path:branch}, 'CUBE_REPORT_NOT_FOUND');
  await f.refuse({action:'report_show', group_path:leaf.slice(0, -1)}, 'CUBE_REPORT_NOT_FOUND');
  assert.equal((await f.success({action:'report_show', group_path:parent})).reports_total, 1);
});

test('report_show finds a nested placement when the menu only lists another group', async t => {
  const f = await fixture(t);
  await f.success({action:'report_add', group_path:['Other']});
  const group_path = ['Cube smoke', 'Weekly'];
  await f.success({action:'report_add', group_path});
  assert.deepEqual((await f.success({action:'report_show', group_path:['Other']})).group_path, ['Other']);
  assert.deepEqual((await f.success({action:'report_show', group_path})).group_path, group_path);
});

test('report_show resolves identical leaf names by their full group paths', async t => {
  const f = await fixture(t);
  const paths = [['A', 'Weekly'], ['B', 'Weekly']];
  for (const group_path of paths) await f.success({action:'report_add', group_path});
  for (const group_path of paths) {
    const shown = await f.success({action:'report_show', group_path});
    assert.deepEqual(shown.group_path, group_path);
    assert.equal(shown.reports_total, 1);
  }
});

test('report_show returns to the scenario when a nested group path is missing', async t => {
  const f = await fixture(t);
  await f.success({action:'report_add', group_path:['Cube smoke', 'Weekly']});
  for (const group_path of [['Missing', 'Weekly'], ['Cube smoke', 'Missing']]) {
    await f.refuse({action:'report_show', group_path}, 'CUBE_REPORT_NOT_FOUND');
    assert.equal(f.atGraph(), true);
  }
});

async function fixture(t,options={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,pkg,components,workspaceContext}=ui;
  const artifacts=await mkdtemp(join(tmpdir(),'cube-manage-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  const metadata=workspaceContext.studioWorkspace.metadata;
  metadata.artifacts=artifacts;
  const body=document.body, prefix='MF;TF-1';
  const viewsTid=prefix+';ViewsForm', reportsTid=prefix+';ReportsForm';
  const crumbTid=prefix+';Navigation>Сценарий';
  class TabForm {
    SetNode(record) {
      assert.equal(record.data.node,workflow);
      graphOnly();
    }
  }
  globals.bg.app.TabForm=TabForm;
  Object.setPrototypeOf(controller,TabForm.prototype);
  controller.FMapStore={GetNodeByRef:node=>({data:{node}})};
  metadata.workflowRef.navigation_path=[{tid:crumbTid}];
  const scenario=controller.FController;
  const dom=el=>({el:{dom:el}});
  let seq=0, operation=0, downloaded=0, downloadDeletes=0, menuIds=0, browserCalls=0;
  let viewsRoot, reportRoot, currentReport, cubeRoot, dialog, editor, edit, selected=[], control=false;
  let clipboard;
  const pendingStudioUpdates=[];
  let pasteActivations=0;
  let resolveDownload, lost=options.disconnect, lastStep, pivotGrid;
  const menus=[];
  const dismiss=()=>{ for (const menu of menus.splice(0)) menu.el.dom.remove(); };
  globals.Ext.menu={Manager:{hideAll:dismiss}};
  const el=(parent,tid,click,{ext={},tag='div',text='',className=''}={})=>{
    const element=ui.addElement(parent,tag,{tid,text,className,ext});
    element.rect={x:20+seq++*26,y:40,width:24,height:24};
    element.click=click??(()=>{});
    element.querySelector=selector=>element.querySelectorAll(selector)[0]??null;
    element.focus=()=>{editor=element;};
    return element;
  };
  const cmp=element=>components.get(element.id);
  const graph=el(body,prefix+';ModelForm;cmpDiagram');
  const outputs=['Output_Data-0','Output_Data-1','Output_DataTree-2'];
  let node, ports, activeViews, selectedCell;
  const nodes=['source','target'].map(id=>{
    const tid=prefix+';Graph;'+id;
    const value={FGuid:id,FCell:{},data:{}};
    const drawing=el(graph,tid,()=>{selectedCell=value.FCell;});
    value.FCell.drawing=drawing;
    const available=outputs.map((name,index)=>({
      FGuid:'port-'+index,FType:1,parent:value,FCell:{parent:value.FCell,tid:tid+';'+name},
    }));
    value.FPorts=[{FCollection:available}];
    el(graph,tid+';Visualizers',()=>{
      node=value;
      ports=available;
      activeViews={FGuid:id,FModelNode:value.data,ParentNode:workflow};
      openViews();
    });
    return value;
  });
  scenario.FDiagram={FNodes:{FCollection:nodes},TestIdentifier:{GetId:cell=>cell.tid},
    FmxGraph:{container:graph,getSelectionCells:()=>selectedCell?[selectedCell]:[],
      view:{getState:cell=>({shape:{node:cell.drawing}})}}};
  class ViewsForm {}
  class ReportsForm {}
  class ReportsView {}
  class ReportViewTreeNode {}
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  const cubeVendorInterface=Symbol('IBGCubeViewVendor');
  globals.bg.IBGCubeViewVendor=cubeVendorInterface;
  class CubeViewVendor {
    async QueryInterface(iid) { return iid===cubeVendorInterface?this:null; }
  }
  class ChartViewVendor {
    async QueryInterface() { return null; }
  }
  class CubeView {}
  const sourceRows=new Map([[first,{name:'Sales',port:0,node:'source',
    axes:{rows:['Region'],columns:['Period'],filters:['Year']}}]]);
  if (options.otherCard) sourceRows.set(other,{name:'Sales',port:0,node:'source',chart:true});
  const clipboardBuffer=(ids,Cut)=>({Cut,Nodes:ids.map(id=>({
    id,
    get_Guid:async()=>id,
    get_Vendor:async()=>sourceRows.get(id).chart?new ChartViewVendor():new CubeViewVendor(),
  }))});
  if (options.cutClipboard) clipboard=clipboardBuffer(options.cutClipboard,true);
  globals.bg.viewers={common:{ModelViewsClipboard:{
    IsPastable:()=>Boolean(clipboard && !clipboard.Cut),
    GetBuffer:()=>{
      const buffer=clipboard;
      if (buffer?.Cut) clipboard=null;
      return buffer;
    },
    SetBuffer:buffer=>{clipboard=buffer;},
  }}};
  const reportsTree=Object.assign(new ReportsTreeNode(),{ParentNode:pkg,entries:new Set(),children:new Map()});
  const nextId=()=>other.slice(0,-5)+String(++seq).padStart(5,'0');

  function graphOnly() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    controller.Node.data.node=workflow;
    controller.FController=scenario;
    graph.style.display='';
  }
  const crumb=el(body,crumbTid,graphOnly,{ext:{_node:{data:{node:workflow}}}});

  function drawCards(root,model,rows) {
    model.FViewDescList={};
    for (const [id,row] of rows) {
      if (row.node!==node.FGuid) continue;
      const panel=model.FPortList?.[ports[row.port].FGuid]?.Panel;
      const card=el(panel?.el.dom??root,root.getAttribute('data-tid')+';ViewerCard-'+seq,options=>{
        if (options?.clickCount===2) openCube(model,desc,id);
      });
      const desc={Vendor:row.chart?new ChartViewVendor():new CubeViewVendor(),PortPanel:panel,ViewerCard:{FView:dom(card),FGuid:id}};
      model.FViewDescList[id]=desc;
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=control?[...selected,id]:[id];
        model.Items.btnAddToReports.disabled=false;
        if (options?.button==='right') sourceContext(id);
      },{text:row.name});
    }
  }

  function buttons(root,entries) {
    for (const [key,invoke] of Object.entries(entries)) el(root,root.getAttribute('data-tid')+';'+key,invoke);
  }
  function rename(root,redraw) {
    const field=el(root,root.getAttribute('data-tid')+';fldDisplayName');
    const input=el(field,null,undefined,{tag:'input'});
    input.value=sourceRows.get(selected[0]).name;
    edit=()=>{
      sourceRows.get(selected[0]).name=input.value;
      redraw();
    };
  }
  function modal(text,button,invoke,withInput=false) {
    dismiss();
    const root=controller.FController.FView.el.dom;
    root.className='x-panel bg-mask-message';
    dialog=el(body,'dialog',undefined,{className:'x-window x-message-box',text});
    let input;
    if (withInput) {
      const holder=el(dialog,'msgbox;cnt;cnt;txt');
      input=el(holder,null,()=>input.focus(),{tag:'input'});
    }
    el(dialog,'msgbox;tlb;'+button,()=>{
      dialog.remove();
      dialog=null;
      root.className='x-panel';
      invoke(input?.value);
    });
  }
  function openViews() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    cubeRoot=null;
    graph.style.display='none';
    viewsRoot=el(body,viewsTid);
    controller.Node.data.node=activeViews;
    selected=[];
    const model=Object.assign(new ViewsForm(),{
      FView:dom(viewsRoot),FModelNode:node.data,FCardsContextMenu:{hide:dismiss},Items:{},FPortList:{},
      FReports:reportsTree,
      async DoShowNode(group) {
        assert.equal(group,reportsTree);
        assert.equal(menus.length,0);
        openReport(group);
      },
    });
    controller.FController=model;
    for (const [index,port] of ports.entries()) {
      const panel=el(viewsRoot,viewsTid+';cntPorts;'+port.FGuid);
      model.FPortList[port.FGuid]={Panel:{...dom(panel),title:'Port '+index}};
    }
    const addToReports=cmp(el(viewsRoot,viewsTid+';btnAddToReports',undefined,{ext:{disabled:true}}));
    // Groups created in this ViewsForm are missing from its Add to Reports menu.
    const newGroups=new Set();
    addToReports.showMenu=()=>{
      addToReports.menu=menu(addGroups(selected[0],reportsTree,newGroups));
    };
    addToReports.hideMenu=()=>{if (menus.includes(addToReports.menu)) dismiss();};
    model.Items.btnAddToReports=addToReports;
    drawCards(viewsRoot,model,sourceRows);
    buttons(viewsRoot,{
      btnRename:()=>rename(viewsRoot,openViews),
      btnClone:()=>{
        sourceRows.set(nextId(),{...sourceRows.get(selected[0])});
        openViews();
      },
      btnCopy:()=>setClipboard(false),btnCut:()=>setClipboard(true),
      btnDelete:()=>removeCards([...selected]),btnDeleteAll:()=>removeCards(Object.keys(model.FViewDescList)),
    });
    function setClipboard(cut) {
      const ids=[...selected];
      const update=()=>{
        clipboard=clipboardBuffer(ids,cut);
        paste.disabled=false;
        paste.menu={};
      };
      if (options.delayedCut && cut) pendingStudioUpdates.push(update);
      else update();
    }
    function removeCards(ids) {
      modal('Удалить карточки?','yes',()=>{
        for (const id of ids) sourceRows.delete(id);
        openViews();
      });
    }
    function pasteInto(port) {
      dismiss();
      if (options.delayedPaste) pendingStudioUpdates.push(()=>applyPaste(port));
      else applyPaste(port);
    }
    function applyPaste(port) {
      if (port===2) {
        modal('Выбран несовместимый с портом визуализатор','ok',()=>{});
        return;
      }
      for (const [index,{id}] of clipboard.Nodes.entries()) {
        const row=sourceRows.get(id);
        if (clipboard.Cut) Object.assign(row,{port,node:node.FGuid});
        else if (options.staggerPaste && index>0) pendingStudioUpdates.push(()=>{
          sourceRows.set(nextId(),{...row,port,node:node.FGuid});
          openViews();
        });
        else sourceRows.set(nextId(),{...row,port,node:node.FGuid});
      }
      if (clipboard.Cut) clipboard=null;
      openViews();
    }
    const paste=cmp(el(viewsRoot,viewsTid+';btnPaste',()=>{
      pasteActivations++;
      pasteInto(0);
    },{ext:{disabled:!clipboard,menu:clipboard?{}:null}}));
    paste.showMenu=()=>{
      pasteActivations++;
      paste.menu=menu(outputs.map((_,i)=>({label:'Port '+i,invoke:()=>pasteInto(i)})));
    };
  }

  function openCube(model,desc,id) {
    cubeRoot=el(viewsRoot,viewsTid+';CubeView');
    desc.BaseView=Object.assign(new CubeView(),{FStatus:4,FView:dom(cubeRoot),FCachedCubeView:{FRepeatHeaders:options.repeatHeaders??true}});
    if (options.delayedPivotGrid) {
      pivotGrid={FRowHeadersRaw:null,FColHeadersRaw:null,FCellEls:[]};
      desc.BaseView.FPivotGrid=pivotGrid;
      desc.BaseView.FPivotDataSource={RowHeaderStore:{ItemsCount:3},ColHeaderStore:{ItemsCount:1}};
    }
    model.FActiveViewGuid=id;
    el(cubeRoot,prefix+';Navigation>Визуализаторы',openViews);
    const button=cmp(el(cubeRoot,viewsTid+';CubeView;btnExport',undefined,{ext:{disabled:options.exportDisabled??false}}));
    button.showMenu=()=>{
      if (options.delayedPivotGrid) {
        assert.ok(pivotGrid.FRowHeadersRaw?.length && pivotGrid.FColHeadersRaw?.length && pivotGrid.FCellEls.length);
      }
      const exportMenu=menu(Object.keys(files).map(format=>({label:'Экспорт в '+format.toUpperCase(),invoke:()=>{
        dismiss();
        downloaded++;
        resolveDownload({
          async saveAs(path) {
            if (options.saveAs) return options.saveAs(path);
            if (options.missingDownload) return;
            await writeFile(path,options.bytes??files[format]);
            if (options.size!==undefined) await truncate(path,options.size);
          },
          async failure() { return options.downloadFailure?'canceled':null; },
          async delete() { downloadDeletes++; },
        });
      }})), viewsTid+';CubeView;btnExport;CheckedMenu');
      if (!options.domMenu) button.menu=exportMenu;
    };
    button.hideMenu=dismiss;
  }

  function menu(specs,prefix='mn') {
    const root=el(body,prefix,undefined,{className:'x-menu'});
    const result={...dom(root),items:{items:[]}};
    menus.push(result);
    for (const {label,invoke,children,suffix,disabled} of specs) {
      const item=cmp(el(root,prefix+';'+(suffix??'mn.i-'+(++menuIds)),invoke,{text:label,ext:{text:label,disabled}}));
      if (children) {
        item.menu={};
        item.showMenu=()=>{item.menu=menu(children());};
        item.el.dom.hover=()=>{if (!item.menu.el) item.showMenu();};
      }
      result.items.items.push(item);
    }
    return result;
  }

  function addGroups(id,parent,newGroups) {
    function addHere(group) {
      dismiss();
      if (group.entries.has(id)) {
        const toast=ui.showInfoToast();
        toast.textContent='Визуализатор уже добавлен';
        toast.querySelectorAll('[data-tid]').forEach(node=>{node.rect={x:0,y:0,width:0,height:0};});
      } else group.entries.add(id);
    }
    return [
      {label:'Без группы',invoke:()=>addHere(parent)},
      {label:'Создать группу...',invoke:()=>modal('Создание группы','ok',name=>{
        if (name==='Conflict') {
          modal('Группа уже существует','ok',()=>{});
          return;
        }
        const group=Object.assign(new ReportsGroupTreeNode(),{FDisplayName:name,ParentNode:parent,entries:new Set(),children:new Map()});
        newGroups.add(group);
        parent.children.set(name,group);
        addHere(group);
      },true)},
    ...[...parent.children].filter(([,group])=>!newGroups.has(group))
      .map(([label,group])=>({label,children:()=>addGroups(id,group,newGroups)})),
    ];
  }

  function sourceContext(id) {
    dismiss();
    // FindReportsByView in Studio 7.4.2 sees only root and first-level placements.
    const matches=[reportsTree,...reportsTree.children.values()].filter(group=>group.entries.has(id));
    const choices=matches.map(group=>({
      label:group.FDisplayName??'Без группы',invoke:()=>openReport(group,id),
    }));
    const hasMenu=matches.some(group=>group!==reportsTree);
    const controls=menu([
      {label:'Показать в Отчетах',suffix:'ShowInReportsItemId',disabled:!matches.length,
        invoke:()=>openReport(matches[0],id),children:hasMenu?()=>choices:undefined},
    ]);
    controls.items.items[0].hasMenu=hasMenu;
  }
  function reportContext() {
    dismiss();
    controller.FController.FViewersContextMenu=menu([
      {label:'Перейти к исходному визуализатору',suffix:'mn.i',invoke:openViews},
      ...options.reloadMissing ? [] : [{label:'Перечитать данные',suffix:'btnReloadViewData',disabled:options.reloadDisabled,invoke:()=>{
        assert.ok(!options.reloadDisabled);
        modal('Перевыполнение расчетов может занять продолжительное время. Продолжить?','yes',()=>{});
      }}],
      {label:'Удалить',suffix:'btnDelete',invoke:()=>{
        modal('Вы действительно хотите удалить выделенное?','yes',()=>{
          for (const id of selected) currentReport.entries.delete(id);
          openReport(currentReport);
        });
      }},
    ]);
  }
  function openReportCube(group,id) {
    reportRoot.remove();
    reportRoot=el(body,prefix+';ReportsView');
    const root=el(reportRoot,prefix+';ReportsView;CubeView');
    const viewer=Object.assign(new CubeView(),{FStatus:3,FView:dom(root)});
    const source=sourceRows.get(id);
    const collection=names=>({
      get_Count:()=>names.length,
      getItem:i=>({get_SourceName:()=>names[i]}),
    });
    function update() {
      const {axes}=source;
      viewer.FCachedCubeView={RowsDimensions:collection(axes.rows),ColsDimensions:collection(axes.columns),
        FreeDimensions:collection(axes.filters)};
      const regions=[[{Caption:'East'}],[{Caption:'West'}]], periods=[[{Caption:'Q1'}]];
      const regionsOnRows=axes.rows.includes('Region');
      viewer.FPivotGrid={
        FRowHeadersRaw:regionsOnRows?regions:periods,
        FColHeadersRaw:regionsOnRows?periods:regions,
        FCellRawData:regionsOnRows?[[80],[32]]:[[80,32]],
      };
      viewer.FStatus=4;
    }
    pendingStudioUpdates.push(update);
    el(root,root.getAttribute('data-tid')+';btnTranspose',()=>{
      const {rows,columns,filters}=source.axes;
      source.axes={rows:columns,columns:rows,filters};
      pendingStudioUpdates.push(update);
    });
    controller.Node.data.node=Object.assign(new ReportViewTreeNode(),{ParentNode:group});
    controller.FController=Object.assign(new ReportsView(),{FView:dom(reportRoot),FViewer:viewer});
  }

  function openReport(group,selectedId) {
    crumb.style.display='none';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    reportRoot=el(body,reportsTid);
    currentReport=group;
    controller.Node.data.node=group;
    selected=selectedId?[selectedId]:[];
    const model=Object.assign(new ReportsForm(),{FView:dom(reportRoot),FReportCards:{},FGroupCards:{}});
    controller.FController=model;
    for (const id of group.entries) {
      const reportId='report-'+id;
      const card=el(reportRoot,reportsTid+';ReportAnalyticCard-'+seq,options=>{
        if (options?.clickCount===2) openReportCube(group,id);
      });
      const name=sourceRows.get(id).name;
      model.FReportCards[reportId]={
        FId:reportId,FDisplayName:name,FView:dom(card),FSelectionState:Number(id===selectedId),FStatus:4,
        FData:{get_Guid:async()=>reportId,get_ViewNode:async()=>({get_Guid:async()=>id})},
      };
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=[id];
        if (options?.button==='right') reportContext();
      },{text:name});
    }
    for (const [name,child] of group.children) {
      const card=el(reportRoot,reportsTid+';ReportGroupCard-'+seq,options=>{
        if (options?.clickCount===2) openReport(child);
      });
      model.FGroupCards[name]={FId:name,FDisplayName:name,FView:dom(card)};
    }
    buttons(reportRoot,{
      btnRename:()=>rename(reportRoot,()=>openReport(currentReport)),
    });
    el(reportRoot,reportsTid+';btnReloadViewData').style.display='none';
  }

  const page={
    async evaluate(code) {
      lastStep=typeof code==='string'?code.match(/"step":"([a-z_]+)"/)?.[1]:undefined;
      const value=typeof code==='string'?runInNewContext(code,globals):runInNewContext('('+code+')()',globals);
      return structuredClone(await value);
    },
    async waitForTimeout() {
      if (pendingStudioUpdates.length) {
        pendingStudioUpdates.shift()();
        return;
      }
      if (options.delayedPivotGrid && !options.exportDisabled && lastStep==='report_export_button') {
        if (!pivotGrid.FRowHeadersRaw) pivotGrid.FRowHeadersRaw=[];
        else if (!pivotGrid.FRowHeadersRaw.length) pivotGrid.FRowHeadersRaw=['row'];
        else if (!pivotGrid.FColHeadersRaw?.length) pivotGrid.FColHeadersRaw=['column'];
        else if (!pivotGrid.FCellEls.length) pivotGrid.FCellEls=[{}];
        else throw Error('Fixture waited after pivot grid was ready');
        return;
      }
      throw Error('Fixture unexpectedly waited at '+lastStep);
    },
    waitForEvent() { return new Promise(resolve=>{resolveDownload=resolve;}); },
    mouse:{
      click:async(x,y,options)=>document.elementFromPoint(x,y).click(options),
      move:async(x,y)=>document.elementFromPoint(x,y).hover?.(),
    },
    keyboard:{
      down:async key=>{assert.equal(key,'Control'); control=true;},
      up:async key=>{assert.equal(key,'Control'); control=false;},
      async press(key) {
        if (key==='Escape') {
          // A toolbar menu opened with showMenu() has no keyboard focus.
          if (!menus.includes(controller.FController.Items?.btnAddToReports?.menu)) dismiss();
        }
        else if (key==='Control+a') editor.value='';
        else if (key==='Enter') edit();
      },
      async insertText(value) { editor.value=value; },
    },
  };
  let interruptedCall;
  const execute=async (code,{signal}={})=>{
    browserCalls++;
    const browserCall=runInNewContext(code)(page);
    let result;
    if (signal) {
      interruptedCall=browserCall;
      const aborted=Promise.withResolvers();
      const listener=addAbortListener(signal,()=>aborted.reject(signal.reason));
      try {
        result=await Promise.race([browserCall,aborted.promise]);
      } finally {
        listener[Symbol.dispose]();
      }
    } else {
      result=await browserCall;
    }
    if (lost && result.phase==='downloaded') {
      lost=false;
      throw Error('test transport disconnected');
    }
    return structuredClone(result);
  };
  const runtime=createActionRuntime({...workspaceContext,execute,pinned:{actions:new Map(),selectors:new Map()}});
  const run=(patch,settings)=>runtime.runStudioOp(op(),{operation_id:'cube-'+(++operation),document_id:'doc-1',
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch},settings);
  const success=async patch=>{
    const result=await run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.returned_to_scenario,patch.return_to_scenario??true);
    return result.output;
  };
  const refuse=async (patch,code)=>{
    const result=await run(patch);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error?.code,code,JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
  };
  return {run,success,refuse,runtime,artifacts,browserCall:()=>interruptedCall,browserCalls:()=>browserCalls,downloads:()=>downloaded,
    downloadDeletes:()=>downloadDeletes,atGraph:()=>controller.FController===scenario,
    get sourceAxes() { return sourceRows.get(first).axes; },
    atReportView:()=>controller.FController instanceof ReportsView,
    atViews:()=>controller.FController instanceof ViewsForm,hasOpenMenu:()=>menus.length>0,
    showActivationMask() {
      const mask=el(body,undefined,undefined,{className:'x-mask-msg'});
      pendingStudioUpdates.push(()=>mask.remove());
    },
    pasteActivations:()=>pasteActivations,cutClipboard:()=>clipboard?.Cut?clipboard.Nodes.map(node=>node.id):null,
    exportFiles:()=>readdir(join(artifacts,'cube-exports'))};
}
