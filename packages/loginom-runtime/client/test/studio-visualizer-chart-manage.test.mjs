import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,readdir,rm,symlink,truncate,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {beforeChartExport,finalizeChartExport,prepareChartExport} from '../lib/studio-ops/visualizer-chart-export.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Dock registers the Chart companion with all lifecycle actions and a bounded description',()=>{
  const op=findStudioOp('dock_visualizer_chart_manage');
  assert.ok(op);
  assert.equal(op.action.action_key,'visualizer.chart.manage');
  assert.equal(op.enabled({userProfile:'studio'}),true);
  assert.equal(op.enabled({}),false);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,[
    'export','cards_list','card_rename','card_clone','card_copy','card_cut','card_paste',
    'card_delete','card_delete_all','report_add','report_show','report_rename','report_delete','report_reload',
    'report_move','report_open','report_set_title','report_source',
  ]);
  assert.ok(Buffer.byteLength(op.tool.description)<=1024);
});

const op=()=>findStudioOp('dock_visualizer_chart_manage');
const files={
  svg:Buffer.from('<?xml version="1.0"?><svg/>'),
  png:Buffer.from('89504e470d0a1a0a','hex'),
  jpg:Buffer.from('ffd8ff','hex'),
  pdf:Buffer.from('%PDF-1.4'),
};
const first='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';

test('finalizeChartExport preserves button_format only when provided',async t=>{
  const artifacts=await mkdtemp(join(tmpdir(),'chart-export-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  const parameters={format:'png',operation_id:'export-png'};
  for (const metadata of [{}, {button_format:'png'}]) {
    const operation={
      parameters,
      exportPaths:prepareChartExport(parameters,{artifacts,sessionId:'test-session'}),
      studioOp:{validateDownload() {}},
    };
    await beforeChartExport(operation);
    await writeFile(operation.exportPaths.tempDownloadPath,files.png);
    const outcome={status:'SUCCEEDED',output:{export:{format:'png',...metadata}}};
    assert.equal((await finalizeChartExport(operation,outcome)).status,'SUCCEEDED');
    assert.equal(Object.hasOwn(operation.verifiedExport,'button_format'),Object.hasOwn(metadata,'button_format'));
    assert.equal(operation.verifiedExport.button_format,metadata.button_format);
  }
});

test('exports all four formats, retries the same operation without downloading, and preserves earlier files',async t=>{
  const f=await fixture(t);
  for (const [format,bytes] of Object.entries(files)) {
    const patch={action:'export',format,file_name:'sales.other',operation_id:'export-'+format};
    const result=await f.run(patch);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.export,{
      format,button_format:format,file_name:'sales.'+format,relative_path:'chart-exports/sales.'+format,size_bytes:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex'),signature_verified:true,temp_cleaned:true,
    });
    assert.deepEqual(await readFile(join(f.artifacts,result.output.export.relative_path)),bytes);
    assert.deepEqual(await f.run(patch),result);
    assert.equal(result.output.package_saved,false);
    assert.equal(result.output.returned_to_scenario,true);
  }
  const other=await f.run({action:'export',format:'pdf',file_name:'sales'});
  assert.equal(other.output.export.file_name,'sales-2.pdf');
  assert.equal(f.downloads(),5);
  assert.equal(f.downloadDeletes(),5);
  assert.ok(!JSON.stringify(other).includes(f.artifacts));
  assert.deepEqual((await f.exportFiles()).sort(),['sales-2.pdf','sales.jpg','sales.pdf','sales.png','sales.svg']);

  const recovered=await fixture(t,{onRecord(record) {
    if (record.phase==='studio_op_completed') throw Error('test journal unavailable');
  }});
  const operation_id='published-before-inspect';
  const unconfirmed=await recovered.run({action:'export',format:'pdf',operation_id});
  assert.equal(unconfirmed.error?.code,'CHART_MANAGE_UNCONFIRMED');
  const checked=await recovered.runtime.inspect({operationId:operation_id});
  assert.equal(checked.output.state,'resolved');
  assert.equal(checked.output.outcome.status,'SUCCEEDED');
  assert.equal(checked.output.outcome.output.export.file_name,'chart.pdf');
  assert.deepEqual(await recovered.exportFiles(),['chart.pdf']);
  assert.equal(recovered.downloads(),1);
});

test('a download with a different export button format is not published',async t=>{
  const f=await fixture(t,{exportButtonFormat:'PNG'});
  const result=await f.run({action:'export',format:'pdf'});
  assert.equal(result.error?.code,'CHART_EXPORT_FAILED');
  assert.deepEqual(await f.exportFiles(),[]);
});

test('rejects invalid bytes and cleans export temporary directories',async t=>{
  const f=await fixture(t,{bytes:Buffer.from('bogus')});
  const result=await f.run({action:'export',format:'png'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'CHART_EXPORT_INVALID_SIGNATURE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await f.exportFiles(),[]);

  for (const size of [0,25*1024*1024+1]) {
    const invalid=await fixture(t,{size});
    assert.equal((await invalid.run({action:'export',format:'png'})).error?.code,'CHART_EXPORT_INVALID_SIGNATURE');
    assert.deepEqual(await invalid.exportFiles(),[]);
  }
  const disabled=await fixture(t,{exportDisabled:true});
  assert.equal((await disabled.run({action:'export',format:'svg'})).error?.code,'CHART_EXPORT_UNAVAILABLE');
  assert.equal(disabled.atGraph(),true);
  assert.deepEqual(await disabled.exportFiles(),[]);
});

test('a canceled export cleans up and immediately unblocks Dock',async t=>{
  const failed=await fixture(t,{downloadFailure:true});
  const result=await failed.run({action:'export',format:'png',operation_id:'canceled'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'CHART_EXPORT_FAILED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(failed.atGraph(),true);
  assert.deepEqual(await failed.exportFiles(),[]);
  assert.equal(failed.downloadDeletes(),1);
  assert.equal((await failed.runtime.inspect({operationId:'canceled'})).output.state,'resolved');
  assert.equal((await failed.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('rejects traversal, a symlink export directory, and leaves browser untouched',async t=>{
  const f=await fixture(t);
  for (const file_name of ['../test','a/b','a\\b','.hidden','a..b','a\0b','a'.repeat(65)]) {
    await assert.rejects(f.run({action:'export',format:'svg',file_name}),/CHART_EXPORT_FILE_NAME_INVALID/);
  }
  await symlink(f.artifacts,join(f.artifacts,'chart-exports'),'dir');
  await assert.rejects(f.run({action:'export',format:'svg'}),/CHART_EXPORT_DIRECTORY_INVALID/);
  assert.equal(f.downloads(),0);
  assert.equal(f.atGraph(),true);
});

test('inspect resolves an interrupted export after temporary download cleanup and unblocks Dock',async t=>{
  const f=await fixture(t,{disconnect:true});
  const result=await f.run({action:'export',format:'jpg',operation_id:'interrupted'});
  assert.equal(result.error?.code,'CHART_MANAGE_UNCONFIRMED');
  assert.equal(f.atGraph(),true);
  assert.deepEqual(await f.exportFiles(),[]);
  const checked=await f.runtime.inspect({operationId:'interrupted'});
  const {state,outcome}=checked.output;
  assert.equal(outcome.error?.code,'CHART_EXPORT_INTERRUPTED',JSON.stringify(outcome));
  assert.equal(outcome.status,'NOT_APPLIED');
  assert.equal(outcome.phase,'preconditions');
  assert.deepEqual(outcome.output,{});
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(state,'resolved');
  assert.deepEqual(await f.exportFiles(),[]);
  assert.equal((await f.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('inspect removes temporary bytes written after the interrupted export was first cleaned up',async t=>{
  const saving=Promise.withResolvers();
  const resume=Promise.withResolvers();
  const transport=new AbortController();
  const f=await fixture(t,{async beforeSaveAs(path) {
    saving.resolve(path);
    await resume.promise;
    await mkdir(dirname(path),{recursive:true});
  }});
  const operationId='late-export';
  const exporting=f.run({action:'export',format:'pdf',operation_id:operationId},{signal:transport.signal});
  const path=await Promise.race([saving.promise,exporting.then(()=>{
    throw Error('Export completed before saveAs started');
  })]);
  const tempDir=dirname(path);
  transport.abort();
  try {
    assert.equal((await exporting).error?.code,'CHART_MANAGE_UNCONFIRMED');
    await assert.rejects(lstat(tempDir),{code:'ENOENT'});
  } finally {
    resume.resolve();
    assert.equal((await f.browserCall()).phase,'downloaded');
  }
  assert.deepEqual(await readFile(path),files.pdf);

  const {output:{state,outcome}}=await f.runtime.inspect({operationId});
  assert.equal(outcome.error?.code,'CHART_EXPORT_INTERRUPTED');
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(state,'resolved');
  await assert.rejects(lstat(tempDir),{code:'ENOENT'});
  assert.deepEqual(await f.exportFiles(),[]);
  assert.equal((await f.run({action:'cards_list'})).status,'SUCCEEDED');
});

test('card lifecycle selects labels, keeps cut originals until paste and supports a target port menu',async t=>{
  const f=await fixture(t,{guidPasteMenu:true});
  const a=async (action,patch={})=>{
    const result=await f.run({action,...patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    return result.output;
  };
  assert.deepEqual((await a('cards_list')).cards,[{view_guid:first,name:'Sales',kind:'Chart',output_port:'Output_Data-0'}]);
  assert.equal((await a('card_rename',{name:' Quarterly '})).name,'Quarterly');
  const clone=(await a('card_clone')).cloned_view_guid;
  const selection=[first,clone];
  assert.deepEqual((await a('card_copy',{view_guids:selection})).view_guids,selection);
  const incompatible=await f.run({action:'card_paste',target_output_port:'Output_DataTree-2'});
  assert.equal(incompatible.error?.code,'VISUALIZER_INCOMPATIBLE_OUTPUT');
  assert.equal(incompatible.status,'NOT_APPLIED');
  assert.equal(incompatible.effect_possible,false);
  const target={target_output_port:'Output_Data-1'};
  const {pasted_view_guids:pasted,incompatible_skipped}=await a('card_paste',target);
  assert.equal(incompatible_skipped,false);
  assert.equal(pasted.length,2);
  assert.deepEqual((await a('card_cut',{view_guids:selection})).view_guids,selection);
  assert.equal((await a('cards_list')).cards_total,2);
  await a('card_paste',target);
  assert.equal((await a('cards_list')).cards_total,0);
  assert.deepEqual((await a('card_delete',{output_port:'Output_Data-1',view_guids:pasted})).deleted_view_guids,pasted);
  assert.equal((await a('card_delete_all',{output_port:'Output_Data-1'})).deleted_total,2);
  assert.equal((await a('cards_list',{output_port:'Output_Data-1'})).cards_total,0);
  assert.equal((await f.run({action:'card_paste'})).error?.code,'CHART_CLIPBOARD_EMPTY');
  await assert.rejects(f.run({action:'card_rename',name:'   '}),/CHART_CARD_NAME_INVALID/);
  assert.equal(f.chartEntries(),0);
});

test('copy and cut cache the clipboard workflow ObjectIds for draft cleanup',async t=>{
  const f=await fixture(t,{nativeClipboard:true});
  for (const action of ['card_copy','card_cut']) {
    const result=await f.run({action,view_guid:first});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    f.assertClipboardReady();
  }
});

for (const partialPaste of [false,true]) {
  test(`paste after native toolbar copy caches workflow ObjectIds (partial=${partialPaste})`,async t=>{
    const f=await fixture(t,{nativeClipboard:true,partialPaste});
    const clone=await f.run({action:'card_clone'});
    f.copyViaToolbar([first,clone.output.cloned_view_guid]);
    const result=await f.run({action:'card_paste',target_output_port:'Output_Data-1'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.incompatible_skipped,partialPaste);
    assert.equal(result.output.pasted_view_guids.length,partialPaste?1:2);
    f.assertClipboardReady();
  });
}

for (const missing of ['ModelViewsClipboard','selectAsyncValue']) {
  test(`copy and paste succeed without ${missing}`,async t=>{
    const f=await fixture(t,{nativeClipboard:true,missing});
    assert.equal((await f.run({action:'card_copy',view_guid:first})).status,'SUCCEEDED');
    assert.equal((await f.run({action:'card_paste'})).status,'SUCCEEDED');
  });
}

test('pasting a cut on the same port may keep the existing card GUID',async t=>{
  const f=await fixture(t);
  assert.equal((await f.run({action:'card_cut',view_guid:first})).status,'SUCCEEDED');
  const paste=await f.run({action:'card_paste'});
  assert.equal(paste.status,'SUCCEEDED',JSON.stringify(paste));
  assert.deepEqual(paste.output.pasted_view_guids,[]);
  assert.equal((await f.run({action:'cards_list'})).output.cards[0].view_guid,first);
  assert.equal((await f.run({action:'card_paste'})).error?.code,'CHART_CLIPBOARD_EMPTY');
});

test('paste acknowledges incompatible cards and reports the cards actually inserted',async t=>{
  const f=await fixture(t,{partialPaste:true});
  const clone=await f.run({action:'card_clone'});
  const copied=await f.run({action:'card_copy',view_guids:[first,clone.output.cloned_view_guid]});
  assert.equal(copied.status,'SUCCEEDED');
  const result=await f.run({action:'card_paste',target_output_port:'Output_Data-1'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.incompatible_skipped,true);
  const inserted=await f.run({action:'cards_list',output_port:'Output_Data-1'});
  assert.equal(inserted.output.cards_total,1);
  assert.deepEqual(result.output.pasted_view_guids,inserted.output.cards.map(row=>row.view_guid));
});

test('paste settles a mixed selection before reporting inserted cards and the warning toast',async t=>{
  const f=await fixture(t,{warningPaste:true});
  const cloned=[];
  for (let i=0;i<2;i++) {
    const clone=await f.run({action:'card_clone',view_guid:first});
    assert.equal(clone.status,'SUCCEEDED',JSON.stringify(clone));
    cloned.push(clone.output.cloned_view_guid);
  }
  assert.equal((await f.run({action:'card_copy',view_guids:[first,...cloned]})).status,'SUCCEEDED');
  const result=await f.run({action:'card_paste',target_output_port:'Output_Data-1'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.incompatible_skipped,true);
  assert.equal(result.output.pasted_view_guids.length,2);
  const inserted=await f.run({action:'cards_list',output_port:'Output_Data-1'});
  assert.deepEqual(result.output.pasted_view_guids,inserted.output.cards.map(row=>row.view_guid));

  const refused=await f.run({action:'card_paste',target_output_port:'Output_DataTree-2'});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error?.code,'VISUALIZER_INCOMPATIBLE_OUTPUT');
  assert.equal(refused.effect_possible,false);

  const compatible=await f.run({action:'card_paste'});
  assert.equal(compatible.status,'SUCCEEDED',JSON.stringify(compatible));
  assert.equal(compatible.output.incompatible_skipped,false);
  assert.equal(compatible.output.pasted_view_guids.length,3);
  const listed=await f.run({action:'cards_list'});
  assert.partialDeepStrictEqual(listed.output,{cards_total:6,cards_truncated:false});
  assert.equal(listed.output.cards.length,6);
});

test('clicking the already selected node reveals its visualizers when hover shows a tooltip',async t=>{
  const f=await fixture(t,{hoverTooltip:true});
  const result=await f.run({action:'cards_list'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cards[0].view_guid,first);
});

test('report_add selects the source with a left click before opening the toolbar menu',async t=>{
  const f=await fixture(t);
  const result=await f.run({action:'report_add'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.sourceClicks,['left','right']); // Placement, then verification via «Показать в Отчетах».
});

test('report_add traverses existing groups in one menu opening',async t=>{
  const f=await fixture(t);
  const parent=['North','Quarterly'];
  const seeded=await f.run({action:'report_add',group_path:parent});
  assert.equal(seeded.status,'SUCCEEDED',JSON.stringify(seeded));
  const before=f.addMenuOpens();
  const group_path=[...parent,'Weekly'];
  const added=await f.run({action:'report_add',group_path});
  assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  assert.deepEqual(added.output.group_path,group_path);
  assert.equal(f.addMenuOpens()-before,1);

  const repeated=await f.run({action:'report_add',group_path,create_groups:false});
  assert.equal(repeated.status,'SUCCEEDED',JSON.stringify(repeated));
  assert.equal(repeated.output.already_in_group,true);
  assert.equal(f.addMenuOpens()-before,2);
});

test('report_add closes an unfocused toolbar menu on a missing group',async t=>{
  const f=await fixture(t);
  const result=await f.run({action:'report_add',group_path:['Missing'],create_groups:false});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'CHART_REPORT_GROUP_NOT_FOUND');
  assert.equal(f.atGraph(),true);
});

test('report operations handle dynamic menus, both show shapes, and preserve the source on removal',async t=>{
  const f=await fixture(t);
  const a=async (action,patch={})=>{
    const result=await f.run({action,...patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    return result.output;
  };
  const missing=await f.run({action:'report_show'});
  assert.equal(missing.error?.code,'CHART_REPORT_NOT_FOUND',JSON.stringify(missing));
  await assert.rejects(f.run({action:'report_add',group_path:[' ']}),/CHART_REPORT_GROUP_INVALID/);
  assert.equal((await f.run({action:'report_add',group_path:['Missing'],create_groups:false})).error?.code,'CHART_REPORT_GROUP_NOT_FOUND');
  assert.equal((await a('report_add')).already_in_group,false);
  assert.deepEqual((await a('report_show',{group_path:[]})).group_path,[]);
  assert.equal((await a('report_add')).already_in_group,true);
  const group_path=['North','Quarterly'];
  await a('report_add',{group_path});
  const shown=await a('report_show',{group_path});
  assert.deepEqual(shown.group_path,group_path);
  assert.equal(shown.view_guid,first);
  assert.deepEqual(shown.reports,[{report_id:'report-'+first,name:'Sales',kind:'Chart'}]);
  const missingSubgroup=await f.run({action:'report_show',group_path:['North','Missing']});
  assert.equal(missingSubgroup.status,'NOT_APPLIED');
  assert.equal(missingSubgroup.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(f.atGraph(),true);
  await a('report_rename',{group_path,name:'Shared name'});
  assert.equal((await a('cards_list')).cards[0].name,'Shared name');
  assert.equal((await a('report_reload',{group_path})).reloaded,true);
  assert.equal((await a('report_delete',{group_path})).source_card_retained,true);
  assert.equal((await f.run({action:'report_show',group_path})).error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal((await a('report_show',{group_path:[]})).reports[0].name,'Shared name');
  const leftOpen=await f.run({action:'report_show',group_path:[],return_to_scenario:false});
  assert.equal(leftOpen.output.returned_to_scenario,false);
  assert.equal((await a('cards_list')).cards[0].view_guid,first);
  assert.ok(f.dynamicIds()>10);
});

test('report_reload refuses the disabled Studio command immediately and closes its menu',async t=>{
  const f=await fixture(t,{reloadDisabled:true});
  const group_path=['Weekly'];
  assert.equal((await f.run({action:'report_add',group_path})).status,'SUCCEEDED');
  for (const return_to_scenario of [false,true]) {
    const result=await f.run({action:'report_reload',group_path,return_to_scenario});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error?.code,'VISUALIZER_PREFLIGHT');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.reportCommandWaits(),0);
    assert.equal(f.hasOpenMenu(),false);
    assert.equal(f.atGraph(),return_to_scenario);
  }
});

test('report_delete refuses a subgroup containing only a different chart with the same name',async t=>{
  const f=await fixture(t);
  assert.equal((await f.run({action:'card_rename',name:'Диаграмма'})).status,'SUCCEEDED');
  const clone=await f.run({action:'card_clone'});
  const cloneId=clone.output.cloned_view_guid;
  const group_path=['North','Weekly'];
  assert.equal((await f.run({action:'report_add',view_guid:first,group_path:['North']})).status,'SUCCEEDED');
  assert.equal((await f.run({action:'report_add',view_guid:cloneId,group_path})).status,'SUCCEEDED');

  const deleted=await f.run({action:'report_delete',view_guid:first,group_path});
  assert.equal(deleted.status,'NOT_APPLIED',JSON.stringify(deleted));
  assert.equal(deleted.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(deleted.effect_possible,false);
  assert.equal(deleted.cleanup_complete,true);
  assert.equal(f.atGraph(),true);
  const leftOpen=await f.run({action:'report_delete',view_guid:first,group_path,return_to_scenario:false});
  assert.equal(leftOpen.error?.code,'CHART_REPORT_NOT_FOUND');
  assert.equal(f.atGraph(),false);
  const shown=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.deepEqual(shown.output.reports,[{report_id:'report-'+cloneId,name:'Диаграмма',kind:'Chart'}]);
});

test('reports distinguish same-name charts within a subgroup',async t=>{
  const f=await fixture(t);
  const clone=await f.run({action:'card_clone'});
  const cloneId=clone.output.cloned_view_guid;
  const group_path=['North','Quarterly'];
  for (const patch of [{view_guid:first},{view_guid:first,group_path},{view_guid:cloneId,group_path}]) {
    const added=await f.run({action:'report_add',...patch});
    assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
  }
  const shown=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.deepEqual(shown.output.reports.map(row=>row.report_id),['report-'+first,'report-'+cloneId]);

  const deletion=await f.run({action:'report_delete',view_guid:first,group_path});
  assert.equal(deletion.status,'SUCCEEDED',JSON.stringify(deletion));
  assert.equal(deletion.output.source_card_retained,true);
  assert.equal(f.atGraph(),true);
  const remaining=await f.run({action:'report_show',view_guid:cloneId,group_path});
  assert.deepEqual(remaining.output.reports.map(row=>row.report_id),['report-'+cloneId]);
});

test('multi-report add partitions requested GUIDs by existing placement',async t=>{
  const f=await fixture(t);
  const group_path=['Charts'];
  const {output:{cloned_view_guid}}=await f.run({action:'card_clone'});
  const view_guids=[cloned_view_guid,first];
  assert.equal((await f.run({action:'report_add',view_guid:first,group_path})).status,'SUCCEEDED');
  await assert.rejects(f.run({action:'report_add',view_guid:first,view_guids,group_path}),/unique view_guids/);
  await assert.rejects(f.run({action:'report_add',view_guids:[first,first],group_path}),/unique view_guids/);
  await assert.rejects(f.run({action:'report_add',view_guids:[],group_path}),/view_guids/);
  await assert.rejects(f.run({action:'report_add',view_guids:Array(41).fill(first),group_path}),/view_guids/);
  for (const added_view_guids of [[cloned_view_guid],[]]) {
    const result=await f.run({action:'report_add',view_guids,group_path});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output,{view_guids,group_path,in_reports:true,added_view_guids,
      already_in_group_view_guids:view_guids.filter(id=>!added_view_guids.includes(id))});
    assert.equal(result.effect_possible,added_view_guids.length>0);
  }
});

test('report_move moves the only placement from a parent report group into its child',async t=>{
  const f=await fixture(t,{topLevelReportsOnly:true});
  const group_path=['Сводка'], target_group_path=['Сводка','Детали'];
  const {output:{cloned_view_guid}}=await f.run({action:'card_clone'});
  assert.equal((await f.run({action:'card_rename',view_guid:cloned_view_guid,name:'Seed chart'})).status,'SUCCEEDED');
  const add=await f.run({action:'report_add',view_guid:cloned_view_guid,group_path:target_group_path});
  assert.equal(add.status,'SUCCEEDED',JSON.stringify(add));
  assert.equal((await f.run({action:'report_add',view_guid:first,group_path})).status,'SUCCEEDED');
  const moved=await f.run({action:'report_move',view_guid:first,group_path,target_group_path});
  assert.equal(moved.status,'SUCCEEDED',JSON.stringify(moved));
  assert.deepEqual(moved.output.target_group_path,target_group_path);
  const shown=await f.run({action:'report_show',view_guid:first,group_path:target_group_path});
  assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
  assert.deepEqual(shown.output.group_path,target_group_path);
  assert.ok(shown.output.reports.some(row=>row.report_id==='report-'+first));
  assert.equal((await f.run({action:'report_show',view_guid:first,group_path})).error?.code,'CHART_REPORT_NOT_FOUND');
});

for (const [menu,placements] of [
  ['disabled',[]],
  ['missing the target group',[['Other'],[]]],
  ['linked directly to another group',[['Other']]],
]) {
  test(`report_add and report_show confirm a nested placement when Show in Reports is ${menu}`,async t=>{
    const f=await fixture(t,{topLevelReportsOnly:true});
    const group_path=['Сводка','Детали'];
    const {output:{cloned_view_guid}}=await f.run({action:'card_clone'});
    assert.equal((await f.run({action:'report_add',view_guid:cloned_view_guid,group_path})).status,'SUCCEEDED');
    for (const path of [...placements,group_path]) {
      const added=await f.run({action:'report_add',view_guid:first,group_path:path});
      assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
    }
    const shown=await f.run({action:'report_show',view_guid:first,group_path});
    assert.equal(shown.status,'SUCCEEDED',JSON.stringify(shown));
    assert.deepEqual(shown.output.group_path,group_path);
    assert.ok(shown.output.reports.some(row=>row.report_id==='report-'+first));
  });
}

for (const noReportsRoot of [false,true]) {
  test(`report_show refuses a missing nested placement (root unavailable=${noReportsRoot})`,async t=>{
    const f=await fixture(t,{topLevelReportsOnly:true,noReportsRoot});
    // Both groups exist. Creating a subgroup places the clone in its parent as well.
    const group_path=['Сводка','Детали'];
    const {output:{cloned_view_guid}}=await f.run({action:'card_clone'});
    const added=await f.run({action:'report_add',view_guid:cloned_view_guid,group_path});
    assert.equal(added.status,'SUCCEEDED',JSON.stringify(added));
    const shown=await f.run({action:'report_show',view_guid:first,group_path});
    assert.equal(shown.status,'NOT_APPLIED',JSON.stringify(shown));
    assert.equal(shown.error?.code,'CHART_REPORT_NOT_FOUND');
    assert.equal(f.atGraph(),true);
  });
}

test('report_add recognizes a numbered error toast when group creation conflicts',async t=>{
  const f=await fixture(t,{groupConflict:true});
  const result=await f.run({action:'report_add',group_path:['Charts']});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'CHART_REPORT_GROUP_CONFLICT');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.atGraph(),true);
});

test('report_move verifies group, subgroup, root and a conflict with the source retained',async t=>{
  const f=await fixture(t);
  const {output:{cloned_view_guid}}=await f.run({action:'card_clone'});
  const place=async(view_guid,group_path)=>{
    assert.equal((await f.run({action:'report_add',view_guid,group_path})).status,'SUCCEEDED');
  };
  await place(first,[]);
  await place(cloned_view_guid,['Other','Sub']);
  const move=(group_path,target_group_path)=>f.run({action:'report_move',view_guid:first,group_path,target_group_path});
  await assert.rejects(move([],[]),/CHART_REPORT_GROUP_INVALID/);
  const missing=await move([],['Missing']);
  assert.equal(missing.status,'NOT_APPLIED',JSON.stringify(missing));
  assert.equal(missing.error?.code,'CHART_REPORT_GROUP_NOT_FOUND');
  const conflict=await move([],['Other','Sub']);
  assert.equal(conflict.status,'NOT_APPLIED',JSON.stringify(conflict));
  assert.equal(conflict.error?.code,'CHART_REPORT_GROUP_CONFLICT');
  assert.equal(conflict.effect_possible,false);
  assert.equal((await f.run({action:'report_show',view_guid:first,group_path:[]})).status,'SUCCEEDED');
  await f.run({action:'card_rename',view_guid:cloned_view_guid,name:'Distinct'});
  for (const [source,target] of [[[],['Other']],[['Other'],['Other','Sub']],[['Other','Sub'],[]]]) {
    const result=await move(source,target);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output,{view_guid:first,group_path:source,target_group_path:target,in_reports:true});
  }
});

test('reports open a live chart, edit and clear the shared title, return to its source and reset Y',async t=>{
  const f=await fixture(t);
  const view_guid=first,group_path=['Charts'];
  const report=async(action,patch={})=>{
    const result=await f.run({action,view_guid,group_path,...patch});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    return result.output;
  };
  await report('report_add');
  const opened=await report('report_open',{return_to_scenario:false});
  assert.partialDeepStrictEqual(opened,{title:'Initial',series_count:1,series_names:['Revenue'],
    viewport:{x_range:[0,5],left_range:[2,4],right_range:null},returned_to_scenario:false});
  assert.equal(f.atGraph(),false);
  assert.equal((await report('report_set_title',{title:'Shared'})).title,'Shared');
  assert.equal((await report('report_set_title',{title:''})).title,'');
  assert.equal((await report('report_open')).title,'');
  const source=await report('report_source',{return_to_scenario:false});
  assert.equal(source.source_name,'Sales');
  assert.equal(source.returned_to_scenario,false);
  const reloaded=await report('report_reload',{reset_y:true});
  assert.partialDeepStrictEqual(reloaded,{reloaded:true,y_reset:true,
    viewport:{x_range:[0,5],left_range:[0,10],right_range:null}});
});

test('reports read horizontal chart ranges and reset value axes without changing X',async t=>{
  const f=await fixture(t,{reportInverted:true});
  assert.equal((await f.run({action:'report_add'})).status,'SUCCEEDED');
  const opened=await f.run({action:'report_open'});
  assert.equal(opened.status,'SUCCEEDED',JSON.stringify(opened));
  assert.deepEqual(opened.output.viewport,{x_range:[0,5],left_range:[2,4],right_range:[20,40]});
  const reloaded=await f.run({action:'report_reload',reset_y:true});
  assert.equal(reloaded.status,'SUCCEEDED',JSON.stringify(reloaded));
  assert.partialDeepStrictEqual(reloaded.output,{reloaded:true,y_reset:true,
    viewport:{x_range:[0,5],left_range:[0,10],right_range:[0,100]}});
});

test('reports read and update a chart after a series was removed from its local store',async t=>{
  const f=await fixture(t,{reportSeriesTotal:2});
  assert.equal((await f.run({action:'report_add'})).status,'SUCCEEDED');
  const opened=await f.run({action:'report_open'});
  assert.equal(opened.status,'SUCCEEDED',JSON.stringify(opened));
  assert.partialDeepStrictEqual(opened.output,{series_count:1,series_names:['Revenue']});
  const edited=await f.run({action:'report_set_title',title:'After deletion'});
  assert.equal(edited.status,'SUCCEEDED',JSON.stringify(edited));
  assert.equal(edited.output.title,'After deletion');
});

test('report_set_title requires proof that the underlying chart was updated',async t=>{
  const f=await fixture(t,{reportTitleDetached:true});
  assert.equal((await f.run({action:'report_add'})).status,'SUCCEEDED');
  const result=await f.run({action:'report_set_title',title:'Detached'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error?.code,'CHART_MANAGE_UNCONFIRMED');
});

test('a progress mask prevents confirming card deletion',async t=>{
  const f=await fixture(t,{busyDialog:true});
  const result=await f.run({action:'card_delete'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.confirmations(),0);
});

async function fixture(t,options={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,pkg,components,workspaceContext}=ui;
  const artifacts=await mkdtemp(join(tmpdir(),'chart-manage-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  const metadata=workspaceContext.studioWorkspace.metadata;
  metadata.artifacts=artifacts;
  const body=document.body, prefix='MF;TF-1', nodeTid=prefix+';Graph;Source';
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
  let seq=0, operation=0, downloaded=0, downloadDeletes=0, chartEntries=0, menuIds=0, confirmations=0;
  let viewsRoot, reportRoot, currentReport, chartRoot, clipboard, dialog, editor, edit, selected=[], control=false;
  let resolveDownload, lost=options.disconnect, lastStep, interruptedBrowserCall, settlePaste;
  const menus=[];
  const sourceClicks=[];
  let addMenuOpens=0, errorToast;
  let reportCommandWaits=0;
  const dismiss=()=>{ for (const menu of menus.splice(0)) menu.el.dom.remove(); };
  const el=(parent,tid,click,{ext={},tag='div',text='',className=''}={})=>{
    const element=ui.addElement(parent,tag,{tid,text,className,ext});
    element.rect={x:20+seq++*26,y:40,width:24,height:24};
    element.click=click??(()=>{});
    element.querySelector=selector=>element.querySelectorAll(selector)[0]??null;
    element.focus=()=>{editor=element;};
    return element;
  };
  const cmp=element=>components.get(element.id);
  const showErrorToast=text=>{
    errorToast=el(body,'toast-1',undefined,{className:'x-window bg-notify-msg-color-error',
      ext:{$className:'Ext.window.Toast',modal:false},text});
  };
  const graph=el(body,prefix+';ModelForm;cmpDiagram');
  const drawing=el(graph,nodeTid);
  const node={FGuid:'source',FCell:{},data:{}};
  const outputs=['Output_Data-0','Output_Data-1','Output_DataTree-2'];
  const ports=outputs.map((name,index)=>({
    FGuid:'port-'+index,FType:1,parent:node,FCell:{parent:node.FCell,tid:nodeTid+';'+name},
  }));
  node.FPorts=[{FCollection:ports}];
  scenario.FDiagram={FNodes:{FCollection:[node]},TestIdentifier:{GetId:cell=>cell.tid},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],view:{getState:()=>({shape:{node:drawing}})}}};
  const activeViews={FGuid:'source',FModelNode:node.data,ParentNode:workflow};
  class ViewsForm {}
  class ReportsForm {}
  class ReportsView {}
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  class ReportViewTreeNode {}
  class ChartViewVendor {}
  class ChartView {}
  const sourceRows=new Map([[first,{name:'Sales',port:0}]]);
  const reportsTree=Object.assign(new ReportsTreeNode(),{ParentNode:pkg,entries:new Set(),children:new Map()});
  const getGroup=(parent,name)=>parent.children.get(name);
  const nextId=()=>second.slice(0,-5)+String(++seq).padStart(5,'0');
  const objectIds=new Set();
  const clipboardWorkflow={};
  if (options.nativeClipboard) {
    const {bg}=globals;
    Object.assign(globals,{setTimeout,clearTimeout});
    bg.viewers={common:{}};
    if (options.missing!=='ModelViewsClipboard')
      bg.viewers.common.ModelViewsClipboard={WorkFlow:clipboardWorkflow,GetWorkflow:()=>clipboardWorkflow};
    bg.objectId=value=>value;
    if (options.missing!=='selectAsyncValue') {
      bg.selectAsyncValue=async (value,select,ready)=>{
        objectIds.add(select(value)[0]);
        ready();
      };
    }
  }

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
  const launch=el(graph,nodeTid+';Visualizers',openViews);
  if (options.hoverTooltip) {
    launch.style.display='none';
    drawing.hover=()=>el(graph,null,undefined,{className:'x-window',text:'Подсказка узла'});
    drawing.click=()=>{launch.style.display='';};
  }

  function drawCards(root,model,rows) {
    model.FViewDescList={};
    for (const [id,row] of rows) {
      const panel=model.FPortList?.[ports[row.port].FGuid]?.Panel;
      const card=el(panel?.el.dom??root,root.getAttribute('data-tid')+';ViewerCard-'+seq,options=>{
        if (options?.clickCount===2) openChart(model,desc,id);
      });
      const desc={Vendor:new ChartViewVendor(),PortPanel:panel,ViewerCard:{FView:dom(card),FGuid:id}};
      model.FViewDescList[id]=desc;
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        if (options?.button!=='right' || !selected.includes(id)) selected=control?[...selected,id]:[id];
        sourceClicks.push(options?.button??'left');
        model.Items.btnAddToReports.disabled=false;
        for (const name of ['btnRename','btnClone']) model.Items[name].disabled=selected.length>1;
        if (options?.button==='right') sourceContext(id);
      },{text:row.name});
    }
  }

  function buttons(root,entries) {
    for (const [key,invoke] of Object.entries(entries)) {
      const button=cmp(el(root,root.getAttribute('data-tid')+';'+key,invoke));
      const {Items}=controller.FController;
      if (Items) Items[key]=button;
    }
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
    const busy=options.busyDialog?el(root,null,undefined,{className:'x-mask-msg'}):null;
    dialog=el(body,'dialog',undefined,{className:'x-window x-message-box',text});
    let input;
    if (withInput) {
      const holder=el(dialog,'msgbox;cnt;cnt;txt');
      input=el(holder,null,()=>input.focus(),{tag:'input'});
    }
    el(dialog,'msgbox;tlb;'+button,()=>{
      confirmations++;
      dialog.remove();
      dialog=null;
      root.className='x-panel';
      busy?.remove();
      invoke(input?.value);
    });
  }
  function openViews() {
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    chartRoot=null;
    graph.style.display='none';
    viewsRoot=el(body,viewsTid);
    controller.Node.data.node=activeViews;
    selected=[];
    const model=Object.assign(new ViewsForm(),{FView:dom(viewsRoot),FModelNode:node.data,FCardsContextMenu:{},Items:{},FPortList:{}});
    model.FReports=reportsTree;
    if (!options.noReportsRoot) model.DoShowNode=openReport;
    controller.FController=model;
    for (const [index,port] of ports.entries()) {
      const panel=el(viewsRoot,viewsTid+';cntPorts;'+port.FGuid);
      model.FPortList[port.FGuid]={Panel:{...dom(panel),title:options.guidPasteMenu?null:'Port '+index}};
    }
    const addToReports=cmp(el(viewsRoot,viewsTid+';btnAddToReports',undefined,{ext:{disabled:true}}));
    addToReports.showMenu=()=>{
      addMenuOpens++;
      addToReports.menu=menu(addGroups([...selected],reportsTree));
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
      btnDelete:()=>removeCards([...selected]),btnDeleteAll:()=>removeCards([...sourceRows.keys()]),
    });
    function setClipboard(cut) {
      objectIds.clear();
      clipboard={cut,ids:[...selected]};
      paste.disabled=false;
      paste.menu={};
    }
    function removeCards(ids) {
      modal('Удалить карточки?','yes',()=>{
        for (const id of ids) sourceRows.delete(id);
        openViews();
      });
    }
    function pasteInto(port) {
      dismiss();
      const warn=()=>el(body,'toast-1',undefined,{className:'x-window bg-notify-msg-color-warning',
        ext:{$className:'Ext.window.Toast',modal:false},
        text:'Визуализаторы, которые не совместимы с портом, не были добавлены'});
      if (port===2) {
        if (options.warningPaste) warn();
        else modal('Выбран несовместимый с портом визуализатор','ok',()=>{});
        return;
      }
      const add=id=>{
        const row=sourceRows.get(id);
        if (clipboard.cut) row.port=port;
        else sourceRows.set(nextId(),{...row,port});
      };
      if (options.warningPaste && port===1) {
        const [firstId,nextId]=clipboard.ids;
        add(firstId);
        openViews();
        settlePaste=()=>{
          add(nextId);
          openViews();
          warn();
        };
        return;
      }
      const partial=options.partialPaste && port===1;
      for (const id of partial?clipboard.ids.slice(0,1):clipboard.ids) add(id);
      if (clipboard.cut) clipboard=null;
      openViews();
      if (partial) modal('Выбран несовместимый с портом визуализатор','ok',()=>{});
    }
    const paste=cmp(el(viewsRoot,viewsTid+';btnPaste',()=>pasteInto(0),{ext:{disabled:!clipboard,menu:clipboard?{}:null}}));
    paste.showMenu=()=>{paste.menu=menu(outputs.map((_,i)=>({
      label:'Port '+i,invoke:()=>pasteInto(i),
      itemId:options.guidPasteMenu && i!==1?ports[i].FGuid:undefined,
      suffix:options.guidPasteMenu && i===1?'btnPasteMenu;'+ports[i].FGuid:undefined,
    })));};
  }

  function openChart(model,desc,id) {
    chartEntries++;
    chartRoot=el(viewsRoot,viewsTid+';ChartView');
    desc.BaseView=Object.assign(new ChartView(),{FStatus:4,FView:dom(chartRoot),
      FParametres:{Data:{Title:sourceRows.get(id).title??'Initial'}}});
    model.FActiveViewGuid=id;
    el(chartRoot,prefix+';Navigation>Визуализаторы',openViews);
    const button=cmp(el(chartRoot,viewsTid+';ChartView;spltBtnExport',undefined,{ext:{disabled:options.exportDisabled??false}}));
    button.showMenu=()=>{
      button.menu=menu(Object.keys(files).map(format=>({label:'Экспорт в '+format.toUpperCase(),invoke:()=>{
        dismiss();
        button.text=options.exportButtonFormat??format.toUpperCase();
        button.getText=()=>button.text;
        downloaded++;
        resolveDownload({
          async saveAs(path) {
            if (options.beforeSaveAs) await options.beforeSaveAs(path);
            await writeFile(path,options.bytes??files[format]);
            if (options.size!==undefined) await truncate(path,options.size);
          },
          async failure() { return options.downloadFailure?'canceled':null; },
          async delete() { downloadDeletes++; },
          suggestedFilename:()=>'/browser/chart.'+format,
        });
      }})));
    };
  }

  function menu(specs,prefix='mn') {
    const root=el(body,prefix,undefined,{className:'x-menu'});
    const result={...dom(root),items:{items:[]}};
    menus.push(result);
    for (const {label,invoke,children,suffix,disabled,itemId} of specs) {
      const item=cmp(el(root,prefix+';'+(suffix??'mn.i-'+(++menuIds)),invoke,{text:label,ext:{text:label,disabled,itemId}}));
      if (children) {
        item.menu={};
        item.showMenu=()=>{item.menu=menu(children());};
        item.el.dom.hover=()=>{if (!item.menu.el) item.showMenu();};
      }
      result.items.items.push(item);
    }
    return result;
  }

  function addGroups(ids,parent) {
    function addHere(group) {
      dismiss();
      if (ids.some(id=>group.entries.has(id))) {
        const toast=ui.showInfoToast();
        toast.textContent='Визуализатор уже добавлен';
        toast.querySelectorAll('[data-tid]').forEach(node=>{node.rect={x:0,y:0,width:0,height:0};});
      }
      for (const id of ids) group.entries.add(id);
    }
    return [
      {label:'Без группы',invoke:()=>addHere(parent)},
      {label:'Создать группу...',invoke:()=>modal('Создание группы','ok',name=>{
        if (options.groupConflict) {
          showErrorToast('Группа с именем "'+name+'" уже существует');
          return;
        }
        const group=Object.assign(new ReportsGroupTreeNode(),{FDisplayName:name,ParentNode:parent,entries:new Set(),children:new Map()});
        parent.children.set(name,group);
        addHere(group);
      },true)},
      ...[...parent.children].map(([label,group])=>({label,children:()=>addGroups(ids,group)})),
    ];
  }

  function sourceContext(id) {
    dismiss();
    const placements=group=>[
      ...(group.entries.has(id)?[group]:[]),
      ...[...group.children.values()].flatMap(placements),
    ];
    const matches=options.topLevelReportsOnly
      ? [reportsTree,...reportsTree.children.values()].filter(group=>group.entries.has(id))
      : placements(reportsTree);
    const choices=[...reportsTree.children].filter(([,group])=>options.topLevelReportsOnly
      ? group.entries.has(id)
      : placements(group).length)
      .map(([label,group])=>({label,invoke:()=>openReport(group,id)}));
    if (reportsTree.entries.has(id))
      choices.push({label:'Без группы',invoke:()=>openReport(reportsTree,id)});
    const controls=menu([
      {label:'Показать в Отчетах',suffix:'ShowInReportsItemId',disabled:!matches.length || selected.length>1,
        invoke:()=>openReport(matches[0],id),children:matches.length>1?()=>choices:undefined},
    ]);
    controls.items.items[0].hasMenu=matches.length>1;
  }
  function reportContext() {
    dismiss();
    controller.FController.FViewersContextMenu=menu([
      {label:'Перейти к исходному визуализатору',suffix:'mn.i',invoke:openViews},
      {label:'Перечитать данные',suffix:'btnReloadViewData',disabled:options.reloadDisabled,invoke:()=>{
        modal('Перевыполнение расчетов может занять продолжительное время. Продолжить?','yes',()=>{});
      }},
      {label:'Удалить',suffix:'btnDelete',invoke:()=>{
        modal('Вы действительно хотите удалить выделенное?','yes',()=>{
          for (const id of selected) currentReport.entries.delete(id);
          openReport(currentReport);
        });
      }},
    ]);
    controller.FController.FViewersContextMenu.hide=dismiss;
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
        if (options?.clickCount===2) openReportChart(id,group);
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
    const move=cmp(el(reportRoot,reportsTid+';btnMoveData',()=>move.showMenu()));
    function moveTo(target) {
      dismiss();
      const [id]=selected;
      if ([...target.entries].some(other=>sourceRows.get(other).name===sourceRows.get(id).name)) {
        showErrorToast('ОшибкаЭлемент с именем "'+sourceRows.get(id).name+'" уже существует в этой группе');
        return;
      }
      currentReport.entries.delete(id);
      target.entries.add(id);
      openReport(currentReport);
    }
    const moveChoices=parent=>[...parent.children].map(([label,group])=>({
      label,invoke:()=>moveTo(group),children:group.children.size?()=>moveChoices(group):undefined,
    }));
    move.showMenu=()=>{move.menu=menu([
      {label:'Перенести в "Отчеты"',invoke:()=>moveTo(reportsTree)},...moveChoices(reportsTree),
    ]);};
    move.hideMenu=dismiss;
    el(reportRoot,reportsTid+';btnReloadViewData').style.display='none';
  }

  function openReportChart(id,group) {
    dismiss();
    reportRoot.remove();
    reportRoot=el(body,prefix+';ReportsView');
    const root=el(reportRoot,prefix+';ReportsView;ChartView');
    const plot=el(root,null);
    const categories={range:[0,5]}, left={range:[2,4],autorange:false};
    plot._fullLayout=options.reportInverted
      ?{yaxis:categories,xaxis:left,xaxis2:{range:[20,40],autorange:false}}
      :{xaxis:categories,yaxis:left};
    const series=[{data:options.reportSeriesTotal?{Name:'Revenue'}:{DisplayName:'Revenue'}}];
    const data={Title:sourceRows.get(id).title??'Initial',Inverted:options.reportInverted??false};
    const viewer=Object.assign(new ChartView(),{FStatus:4,FView:dom(root),FParametres:{Data:data},
      FSeries:{Store:{isLoaded:()=>true,getData:()=>({items:series}),getCount:()=>series.length,
        getTotalCount:()=>options.reportSeriesTotal??series.length}},
      FChart:{View:dom(plot)}});
    controller.Node.data.node=Object.assign(new ReportViewTreeNode(),{ParentNode:group});
    controller.FController=Object.assign(new ReportsView(),{FView:dom(reportRoot),FViewer:viewer});
    el(root,root.getAttribute('data-tid')+';btnZoomYReset',()=>{
      if (data.Inverted) {
        plot._fullLayout.xaxis={range:[0,10],autorange:true};
        plot._fullLayout.xaxis2={range:[0,100],autorange:true};
      } else {
        plot._fullLayout.yaxis={range:[0,10],autorange:true};
      }
    });
    el(root,root.getAttribute('data-tid')+';btnChartOptions',()=>{
      const tid=root.getAttribute('data-tid')+';ModalWindow_ParametresEditor';
      dialog=el(body,tid,undefined,{className:'x-window'});
      let value=data.Title;
      el(dialog,tid+';ParametresEditor;edtChartTitle',undefined,{ext:{
        getValue:()=>value,setValue:next=>{value=next;},
      }});
      el(dialog,tid+';btnApply',()=>{
        data.Title=value;
        if (!options.reportTitleDetached) sourceRows.get(id).title=value;
        dialog.remove();
      });
    });
  }

  const page={
    async evaluate(code) {
      lastStep=typeof code==='string'?code.match(/"step":"([a-z_]+)"/)?.[1]:undefined;
      const value=typeof code==='string'?runInNewContext(code,globals):runInNewContext('('+code+')()',globals);
      return structuredClone(await value);
    },
    async waitForTimeout(ms) {
      if (lastStep==='report_command') reportCommandWaits++;
      if (errorToast && ['clean_views','scenario_tree_return','scenario_crumb'].includes(lastStep)) {
        errorToast.remove();
        errorToast=undefined;
        return;
      }
      if (ms!==500 || lastStep!=='paste_result') throw Error('Fixture unexpectedly waited at '+lastStep);
      const settle=settlePaste;
      settlePaste=undefined;
      settle?.();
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
  const execute=async (code,{signal}={})=>{
    const browserCall=runInNewContext(code)(page);
    if (signal) interruptedBrowserCall=browserCall;
    const result=await (signal
      ? Promise.race([browserCall,once(signal,'abort').then(()=>signal.throwIfAborted())])
      : browserCall);
    if (lost && result.phase==='downloaded') {
      lost=false;
      throw Error('test transport disconnected');
    }
    return structuredClone(result);
  };
  const runtime=createActionRuntime({...workspaceContext,execute,onRecord:options.onRecord,pinned:{actions:new Map(),selectors:new Map()}});
  const run=(patch,settings)=>runtime.runStudioOp(op(),{operation_id:'manage-'+(++operation),document_id:'doc-1',
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch},settings);
  const copyViaToolbar=ids=>{
    openViews();
    selected=ids;
    controller.FController.Items.btnCopy.el.dom.click();
    graphOnly();
  };
  return {run,runtime,artifacts,browserCall:()=>interruptedBrowserCall,downloads:()=>downloaded,downloadDeletes:()=>downloadDeletes,chartEntries:()=>chartEntries,
    copyViaToolbar,assertClipboardReady:()=>assert.deepEqual([...objectIds],[clipboardWorkflow,workflow]),
    confirmations:()=>confirmations,sourceClicks,addMenuOpens:()=>addMenuOpens,
    reportCommandWaits:()=>reportCommandWaits,hasOpenMenu:()=>menus.length>0,
    dynamicIds:()=>menuIds,atGraph:()=>controller.FController===scenario,exportFiles:()=>readdir(join(artifacts,'chart-exports'))};
}
