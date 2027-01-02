import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm,symlink,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('Dock registers the Data Quality companion with all fifteen actions',()=>{
  const op=findStudioOp('dock_visualizer_data_quality_manage');
  assert.ok(op);
  assert.equal(op.action.action_key,'visualizer.data_quality.manage');
  assert.equal(op.enabled({userProfile:'studio'}),true);
  assert.equal(op.enabled({}),false);
  assert.deepEqual(op.tool.inputSchema.properties.action.enum,[
    'export','cards_list','card_add','card_rename','card_clone','card_copy','card_cut','card_paste',
    'card_delete','card_delete_all','report_add','report_show','report_rename','report_delete','report_reload',
  ]);
  assert.ok(Buffer.byteLength(op.tool.description)<=1024);
});


const op=()=>findStudioOp('dock_visualizer_data_quality_manage');
const files={
  xlsx:Buffer.concat([Buffer.from([0x50,0x4b,3,4]),Buffer.from('[Content_Types].xml')]),
  html:Buffer.from('<!DOCTYPE html><html></html>'),
};
const first='11111111-1111-4111-8111-111111111111';
const second='22222222-2222-4222-8222-222222222222';

async function success(f,action,patch={}) {
  const result=await f.run({action,...patch});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.package_saved,false);
  assert.equal(result.output.save,0);
  assert.equal(result.output.save_as,0);
  return result.output;
}

test('explicit duplicate addition, rename, clone, copy, cut, paste and scoped deletion',async t=>{
  const f=await fixture(t,{other:true});
  assert.deepEqual((await success(f,'cards_list')).cards.map(row=>row.view_guid),[first]);
  const duplicate=(await success(f,'card_add')).view_guid;
  const listed=(await success(f,'cards_list')).cards;
  assert.deepEqual(listed.map(row=>[row.view_guid,row.name]),[
    [first,'Качество данных'],[duplicate,'Качество данных'],
  ]);
  assert.equal((await f.run({action:'card_clone'})).error?.code,'VISUALIZER_CARD_REQUIRED');
  assert.equal((await f.run({action:'card_delete',view_guid:second})).error?.code,'VISUALIZER_CARD_NOT_FOUND');
  await success(f,'card_rename',{view_guid:duplicate,name:'Проверка'});
  const clone=(await success(f,'card_clone',{view_guid:duplicate})).cloned_view_guid;
  const target_output_port='Output_Data-1';
  await success(f,'card_copy',{view_guids:[first,clone]});
  const copied=(await success(f,'card_paste',{target_output_port})).pasted_view_guids;
  assert.equal(copied.length,2);
  await success(f,'card_cut',{view_guid:clone});
  assert.equal((await success(f,'cards_list')).cards_total,3);
  assert.deepEqual((await success(f,'card_paste',{target_output_port})).pasted_view_guids,[clone]);
  assert.equal((await success(f,'cards_list')).cards_total,2);
  assert.deepEqual((await success(f,'card_delete',{output_port:target_output_port,view_guids:copied})).deleted_view_guids,copied);
  assert.equal((await success(f,'card_delete_all')).deleted_total,2);
  assert.equal((await success(f,'cards_list')).cards_total,0);
  assert.deepEqual((await success(f,'cards_list',{output_port:target_output_port})).cards.map(row=>row.view_guid),[clone]);
  assert.equal((await f.run({action:'card_paste'})).error?.code,'DQ_CLIPBOARD_EMPTY');
});

test('card_cut waits for the selected GUID and Cut flag when Paste is already enabled',async t=>{
  const f=await fixture(t,{staggerCut:true});
  const {view_guid}=await success(f,'card_add');
  await success(f,'card_copy',{view_guid:first});

  await success(f,'card_cut',{view_guid});

  assert.deepEqual(await f.clipboardIds(),[view_guid]);
  assert.deepEqual((await success(f,'card_paste',{target_output_port:'Output_Data-1'})).pasted_view_guids,[view_guid]);
  assert.deepEqual(f.cardsByPort().slice(0,2),[[first],[view_guid]]);
});

test('caches the clipboard workflow ObjectId on copy and on paste without clearing it',async t=>{
  const reads=[];
  const f=await fixture(t,{readClipboardWorkflow:flow=>reads.push(flow)});
  await success(f,'card_copy',{view_guid:first});
  const afterCopy=reads.length;
  assert.ok(afterCopy>=1);
  assert.deepEqual(await f.clipboardIds(),[first]);
  await success(f,'card_paste',{target_output_port:'Output_Data-1'});
  const afterPaste=reads.length;
  assert.ok(afterPaste>afterCopy);
  assert.ok(reads.every(flow=>flow===reads[0]));
  assert.deepEqual(await f.clipboardIds(),[first]);
  await success(f,'card_cut',{view_guid:first});
  assert.ok(reads.length>afterPaste);
  assert.ok(reads.every(flow=>flow===reads[0]));
  assert.deepEqual(await f.clipboardIds(),[first]);
});

test('pastes a single Quality card copied through the vendor RPC proxy',async t=>{
  const f=await fixture(t);
  await success(f,'card_copy',{view_guid:first});

  const {pasted_view_guids}=await success(f,'card_paste');

  assert.equal(pasted_view_guids.length,1);
  assert.notEqual(pasted_view_guids[0],first);
  assert.deepEqual(f.cardsByPort()[0],[first,...pasted_view_guids]);
});

test('refuses a mixed Cut clipboard before opening Paste or moving either card',async t=>{
  const f=await fixture(t,{other:true,mixedClipboard:true});
  const before=f.cardsByPort();
  const result=await f.run({action:'card_paste',target_output_port:'Output_Data-1'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error?.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(f.pasteInvocations(),0);
  assert.deepEqual(f.cardsByPort(),before);
  assert.deepEqual(await f.clipboardIds(),[first,second]);
});

test('refuses a native clipboard of 41 Quality cards before opening Paste',async t=>{
  const f=await fixture(t,{nativeCopyCount:41});
  const before=f.cardsByPort();
  assert.equal((await f.clipboardIds()).length,41);

  const result=await f.run({action:'card_paste',target_output_port:'Output_Data-1'});

  assert.equal(f.pasteInvocations(),0);
  assert.deepEqual(f.cardsByPort(),before);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'VISUALIZER_PREFLIGHT');
  assert.equal(result.effect_possible,false);
});

test('refuses a Quality Cut from a different source port before opening Paste',async t=>{
  const f=await fixture(t);
  const otherPort='Output_Data-1';
  const foreign=(await success(f,'card_add',{output_port:otherPort})).view_guid;
  await success(f,'card_cut',{output_port:otherPort,view_guid:foreign});
  const before=f.cardsByPort();

  const result=await f.run({action:'card_paste'});

  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(f.pasteInvocations(),0);
  assert.deepEqual(f.cardsByPort(),before);
  assert.deepEqual(await f.clipboardIds(),[foreign]);
});

test('cross-node Cut paste requires the declared source node',async t=>{
  const f=await fixture(t,{secondNode:true});
  await success(f,'card_cut',{view_guid:first});

  const result=await f.run({action:'card_paste',node_id:'target',target_node_id:'source'});
  assert.equal(result.error?.code,'VISUALIZER_CARD_NOT_FOUND');
  assert.equal(result.effect_possible,false);
  assert.equal(f.pasteInvocations(),0);
  assert.deepEqual(f.cardsByPort()[0],[first]);
  assert.deepEqual(f.cardsByPort('target')[0],[]);
  assert.deepEqual(await f.clipboardIds(),[first]);

  const moved=await success(f,'card_paste',{target_node_id:'target'});
  assert.deepEqual(moved.pasted_view_guids,[first]);
  assert.deepEqual(f.cardsByPort()[0],[]);
  assert.deepEqual(f.cardsByPort('target')[0],[first]);
});

test('pasting back onto the Cut source waits for the buffer to clear and returns the original GUID',async t=>{
  const f=await fixture(t,{deferSamePortCut:true});
  await success(f,'card_cut',{view_guid:first});

  const {pasted_view_guids}=await success(f,'card_paste');

  assert.deepEqual(pasted_view_guids,[first]);
  assert.deepEqual(f.cardsByPort()[0],[first]);
  assert.deepEqual(await f.clipboardIds(),[]);
  assert.ok(f.waitedSteps.includes('dq_pasted'));
});

test('card_paste returns all copied Quality GUIDs when cards arrive on successive ticks',async t=>{
  const f=await fixture(t,{staggerPaste:true});
  const {view_guid}=await success(f,'card_add');
  await success(f,'card_copy',{view_guids:[first,view_guid]});

  const {pasted_view_guids}=await success(f,'card_paste',{target_output_port:'Output_Data-1'});

  assert.equal(pasted_view_guids.length,2);
  assert.deepEqual(pasted_view_guids,f.cardsByPort()[1]);
  assert.ok(f.waitedSteps.includes('dq_pasted'));
});

test('can add the first card when Studio has no card descriptor collection yet',async t=>{
  const f=await fixture(t,{empty:true});
  assert.equal((await success(f,'cards_list')).cards_total,0);
  const added=await success(f,'card_add');
  assert.deepEqual((await success(f,'cards_list')).cards.map(row=>row.view_guid),[added.view_guid]);
  await success(f,'card_delete',{view_guid:added.view_guid});
  assert.equal((await success(f,'cards_list')).cards_total,0);
});

test('refuses variable, tree, inactive and incompatible outputs',async t=>{
  const f=await fixture(t);
  for (const [output_port,code] of [['Output_Var-3','VARIABLE_PORT'],['Output_DataTree-2','TREE_PORT']])
    assert.equal((await f.run({action:'card_add',output_port})).error?.code,'VISUALIZER_'+code);
  const inactive=await fixture(t,{inactive:true});
  assert.equal((await inactive.run({action:'cards_list'})).error?.code,'VISUALIZER_INACTIVE');
  const incompatible=await fixture(t,{incompatible:true});
  assert.equal((await incompatible.run({action:'card_add'})).error?.code,'VISUALIZER_INCOMPATIBLE_OUTPUT');
});

test('reports use GUIDs, create nested groups and remove only the registration',async t=>{
  const f=await fixture(t);
  const view_guid=(await success(f,'card_add')).view_guid;
  const group_path=['Quality','Weekly'];
  assert.equal((await f.run({action:'report_add',view_guid,group_path,create_groups:false})).error?.code,
    'DQ_REPORT_GROUP_NOT_FOUND');
  await success(f,'report_add',{view_guid:first});
  await success(f,'report_add',{view_guid});
  assert.equal((await success(f,'report_add',{view_guid})).already_in_group,true);
  await success(f,'report_add',{view_guid,group_path});
  const shown=await success(f,'report_show',{view_guid,group_path});
  assert.equal(shown.reports.length,1);
  assert.equal(shown.reports[0].kind,'Quality');
  await success(f,'report_rename',{view_guid,group_path,name:'Weekly Quality'});
  assert.equal((await success(f,'report_reload',{view_guid,group_path})).reloaded,true);
  assert.equal((await success(f,'report_delete',{view_guid,group_path})).source_card_retained,true);
  assert.equal((await success(f,'report_show',{view_guid:first,group_path:[]})).reports.length,2);
});

test('report_add reopens ViewsForm to find a new parent and places the card only in the leaf',async t=>{
  const f=await fixture(t,{cacheReportGroups:true,omitNestedReports:true});
  const group_path=['Quality','Weekly'];

  const added=await success(f,'report_add',{view_guid:first,group_path,return_to_scenario:false});

  assert.deepEqual(added.group_path,group_path);
  assert.equal(added.returned_to_scenario,false);
  assert.deepEqual(f.reportPlacements(first),[group_path]);
});

test('opens a nested placement from the Reports root when the context menu omits it',async t=>{
  const f=await fixture(t,{omitNestedReports:true});
  const group_path=['Quality','Weekly'];
  await success(f,'report_add',{view_guid:first,group_path});
  const result=await success(f,'report_show',{view_guid:first,group_path});
  assert.deepEqual(result.group_path,group_path);
  assert.equal(result.reports_total,1);
});

test('nested report reload waits for the source menu before falling back to the Reports root',async t=>{
  let deferMenu=false;
  const f=await fixture(t,{omitNestedReports:true,deferSourceMenu:()=>deferMenu});
  const group_path=['Quality','Weekly'];
  await success(f,'report_add',{view_guid:first,group_path});
  deferMenu=true;

  const result=await success(f,'report_reload',{view_guid:first,group_path});

  assert.equal(result.reloaded,true);
  assert.deepEqual(result.group_path,group_path);
  assert.deepEqual(f.waitedSteps,['report_show_button']);
});

test('opens the nested report from the root when the choices omit its top-level group',async t=>{
  const f=await fixture(t,{omitNestedReports:true});
  const group_path=['Quality','Weekly'];
  await success(f,'report_add',{view_guid:first,group_path});
  await success(f,'report_add',{view_guid:first,group_path:[]});
  await success(f,'report_add',{view_guid:first,group_path:['Other']});

  const result=await success(f,'report_show',{view_guid:first,group_path});

  assert.deepEqual(result.group_path,group_path);
  assert.equal(result.reports_total,1);
});

test('refuses disabled report reload without waiting for the disabled command',async t=>{
  const f=await fixture(t,{disabledReload:true});
  await success(f,'report_add',{view_guid:first});
  const result=await f.run({action:'report_reload',view_guid:first});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error?.code,'VISUALIZER_PREFLIGHT');
  assert.equal(f.atGraph(),true);
  assert.deepEqual(f.waitedSteps,[]);
});

test('CheckedMenu selects XLSX/HTML after calculating a QualityView with an empty overview mask',async t=>{
  const f=await fixture(t,{overviewMask:true});
  for (const [format,target] of [['xlsx','continuous'],['html','summary'],['xlsx','discrete']]) {
    const patch={format,target,file_name:target,operation_id:'export-'+target};
    const output=await success(f,'export',patch);
    const e=output.export, bytes=files[format];
    assert.deepEqual(e,{
      format,target,file_name:target+'.'+format,relative_path:'data-quality-exports/'+target+'.'+format,
      size_bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
      signature_verified:true,temp_cleaned:true,format_signature:format==='xlsx'?'zip_ooxml':'html',
    });
    assert.deepEqual(await readFile(join(f.artifacts,e.relative_path)),bytes);
    assert.deepEqual(await success(f,'export',patch),output);
    assert.equal(f.atGraph(),true);
  }
  assert.deepEqual(f.exportSteps,[
    'calculate','click:xlsx:continuous','calculate','menu:summary','select:html','click:html:summary',
    'calculate','menu:discrete','select:xlsx','click:xlsx:discrete',
  ]);
  assert.equal(f.downloadDeletes(),3);
  assert.ok((await f.exportFiles()).every(name=>!name.startsWith('.tmp-')));
});

test('export retries an ignored calculation click before starting one download',async t=>{
  const f=await fixture(t,{overviewMask:true,ignoreFirstCalculation:true});
  await success(f,'export',{format:'xlsx'});
  assert.deepEqual(f.exportSteps,['calculate','calculate','click:xlsx:summary']);
  assert.equal(f.downloads(),1);
  assert.equal(f.atGraph(),true);
});

test('an empty overview mask permits export to refuse when calculation is disabled',async t=>{
  const f=await fixture(t,{overviewMask:true});
  const result=await f.run({action:'export',format:'xlsx',calculate_if_needed:false});
  assert.equal(result.error?.code,'DQ_EXPORT_UNAVAILABLE');
  assert.deepEqual(f.waitedSteps,[]);
  assert.deepEqual(f.exportSteps,[]);
  assert.equal(f.downloads(),0);
});

test('summary reuses the current export format and switches in both directions',async t=>{
  const f=await fixture(t,{ready:true});
  for (const [index,format] of ['xlsx','html','html','xlsx'].entries()) {
    const result=await success(f,'export',{format,target:'summary',file_name:'summary-'+index});
    assert.deepEqual(await readFile(join(f.artifacts,result.export.relative_path)),files[format]);
  }
  assert.deepEqual(f.exportSteps,[
    'click:xlsx:summary','menu:summary','select:html','click:html:summary','click:html:summary',
    'menu:summary','select:xlsx','click:xlsx:summary',
  ]);
  assert.equal(f.downloads(),4);
});

test('closes both export toasts after saving and before leaving QualityView',async t=>{
  for (const target of ['summary','detail']) {
    for (const returnToGraph of [false,true]) {
      const f=await fixture(t,{detail:true,ready:true,exportToast:true});
      await success(f,'export',{format:'xlsx',target,return_to_scenario:returnToGraph});
      const expected=['saved:'+target,'closed:'+target];
      if (returnToGraph) expected.push('views');
      assert.deepEqual(f.popupSteps,expected);
      assert.equal(f.atGraph(),returnToGraph);
    }
  }
});

test('hides an open export menu before returning to the graph after a failed switch',async t=>{
  const f=await fixture(t,{ready:true,missingHtmlChoice:true});
  const result=await f.run({action:'export',format:'html',target:'summary'});
  assert.equal(result.error?.code,'DQ_EXPORT_FAILED');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.popupSteps,['menu hidden','views']);
  assert.equal(f.atGraph(),true);
});

test('retries selection when the node visualizer launcher has not appeared',async t=>{
  const f=await fixture(t,{delayedLaunch:true});
  await success(f,'cards_list');
  assert.equal(f.nodeSelections(),2);
  assert.equal(f.atGraph(),true);
});

test('opens Visualizers on a selected node after NodesControls appears over its drawing',async t=>{
  const f=await fixture(t,{coveredLauncher:true});
  await success(f,'card_add');
  assert.equal(f.nodeSelections(),1);
  assert.equal(f.cardsByPort()[0].length,2);
  assert.equal(f.atGraph(),true);
});

test('a loading message or a mask outside the overview grid still blocks calculation',async t=>{
  for (const blockingMask of ['loading','outside']) {
    const f=await fixture(t,{overviewMask:true,blockingMask});
    const result=await f.run({action:'export',format:'xlsx'});
    assert.equal(result.error?.message,'DQ_MANAGE_UNCONFIRMED (stage=dq_ready)');
    assert.equal(f.waitedSteps[0],'dq_ready');
    assert.deepEqual(f.exportSteps,[]);
    assert.equal(f.downloads(),0);
  }
});

test('detail targets the embedded table and supports a field and metric selection',async t=>{
  const selected=await fixture(t);
  const result=await success(selected,'export',{format:'html',target:'detail',field:'Label',metric:'Пропуски'});
  assert.deepEqual(await readFile(join(selected.artifacts,result.export.relative_path)),files.html);
  assert.deepEqual(selected.exportSteps,['calculate','menu:detail','select:html','early:html']);
  assert.equal(selected.downloads(),1);
  const already=await fixture(t,{detail:true,ready:true});
  await success(already,'export',{format:'xlsx',target:'detail',calculate_if_needed:false});
  assert.deepEqual(already.exportSteps,['click:xlsx:detail']);
  const absent=await fixture(t);
  assert.equal((await absent.run({action:'export',format:'xlsx',target:'detail'})).error?.code,'DQ_EXPORT_UNAVAILABLE');
  assert.equal((await absent.run({action:'export',format:'xlsx',calculate_if_needed:false})).error?.code,'DQ_EXPORT_UNAVAILABLE');
  assert.equal(absent.downloads(),0);
  assert.deepEqual(await absent.exportFiles(),[]);
});

test('detail export uses the numeric field label when the overview store is incomplete',async t=>{
  const f=await fixture(t,{numericField:true,overviewStore:'partial'});
  const result=await success(f,'export',{
    format:'html',target:'detail',field:'0',metric:'Пропуски',
  });
  assert.match(await readFile(join(f.artifacts,result.export.relative_path),'utf8'),/<td>87<\/td>/);
});

test('finds a suffixed EmbeddedBrowseView and the export menu item by its label',async t=>{
  const f=await fixture(t,{detail:true,ready:true,suffixedDetail:true});
  const result=await success(f,'export',{format:'html',target:'detail'});
  assert.deepEqual(await readFile(join(f.artifacts,result.export.relative_path)),files.html);
  assert.deepEqual(f.exportSteps,['menu:detail','select:html','early:html']);
});

test('delayed detail export waits for the menu-triggered download without clicking export a second time',async t=>{
  const f=await fixture(t,{detail:true,ready:true,detailDownloadDelayMs:1000});
  const result=await success(f,'export',{format:'html',target:'detail'});
  assert.deepEqual(await readFile(join(f.artifacts,result.export.relative_path)),files.html);
  assert.deepEqual(f.exportSteps,['menu:detail','select:html','early:html']);
  assert.equal(f.downloads(),1);
  assert.equal(f.downloadDeletes(),1);
  assert.equal(f.waitedSteps.includes('dq_export_trigger'),false);
});

test('timed-out detail export stays uncertain without clicking export a second time',async t=>{
  const f=await fixture(t,{detail:true,ready:true,detailDownloadNeverArrives:true});
  const result=await f.run({action:'export',format:'html',target:'detail'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,true);
  assert.equal(result.error?.code,'DQ_EXPORT_INTERRUPTED');
  assert.deepEqual(f.exportSteps,['menu:detail','select:html','early:html']);
  assert.equal(f.downloads(),0);
  assert.deepEqual(await f.exportFiles(),[]);
});

test('unconfirmed detail export view refuses before opening the menu or starting a download',async t=>{
  const f=await fixture(t,{detail:true,ready:true,unconfirmedExportView:true});
  const result=await f.run({action:'export',format:'html',target:'detail'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error?.code,'DQ_EXPORT_UNAVAILABLE');
  assert.equal(f.downloads(),0);
  assert.deepEqual(f.exportSteps,[]);
});

test('detail export resolves the exact field name in the overview store',async t=>{
  const f=await fixture(t,{numericField:true,overviewStore:'complete'});
  const result=await success(f,'export',{
    format:'html',target:'detail',field:'NumericField',metric:'Пропуски',
  });
  assert.match(await readFile(join(f.artifacts,result.export.relative_path),'utf8'),/<td>87<\/td>/);
});

test('finds a virtualized field and scrolls to the metric before exporting its detail rows',async t=>{
  const f=await fixture(t,{offscreenDetail:true});
  const result=await success(f,'export',{
    format:'html',target:'detail',field:'Late field',metric:'Пропуски',
  });
  assert.equal(await readFile(join(f.artifacts,result.export.relative_path),'utf8'),
    '<!DOCTYPE html><html><table><tr><td>12</td></tr><tr><td>87</td></tr></table></html>');
});

test('keeps an open detail selection for a second export of the same view',async t=>{
  const f=await fixture(t);
  const firstExport=await success(f,'export',{
    format:'xlsx',target:'detail',field:'Label',metric:'qvitNullCount',
    view_guid:first,return_to_scenario:false,
  });
  assert.equal(firstExport.returned_to_scenario,false);
  assert.equal(f.atGraph(),false);
  const secondExport=await success(f,'export',{
    format:'html',target:'detail',view_guid:first,calculate_if_needed:false,
  });
  assert.deepEqual(await readFile(join(f.artifacts,secondExport.export.relative_path)),files.html);
  assert.deepEqual(f.exportSteps,['calculate','click:xlsx:detail','menu:detail','select:html','early:html']);
  assert.equal(f.downloads(),2);
  assert.equal(f.downloadDeletes(),2);
  assert.deepEqual((await f.exportFiles()).sort(),['data-quality.html','data-quality.xlsx']);
  assert.equal(f.atGraph(),true);
});

test('exports detail again after returning to the graph while the pressed preview loads',async t=>{
  const f=await fixture(t,{detailReentry:'async'});
  const detail={target:'detail',field:'Label',metric:'qvitNullCount',return_to_scenario:true};
  await success(f,'export',{...detail,format:'xlsx'});
  assert.equal(f.atGraph(),true);
  const result=await success(f,'export',{...detail,format:'html'});
  assert.deepEqual(await readFile(join(f.artifacts,result.export.relative_path)),files.html);
  assert.deepEqual(f.previewClicks,[true]);
  assert.equal(f.downloads(),2);
  assert.equal(f.atGraph(),true);
});

test('reopens the pressed preview once if its detail grid stays empty',async t=>{
  const f=await fixture(t,{detailReentry:'retoggle'});
  const detail={target:'detail',field:'Label',metric:'qvitNullCount',return_to_scenario:true};
  await success(f,'export',{...detail,format:'xlsx'});
  const result=await success(f,'export',{...detail,format:'html'});
  assert.deepEqual(await readFile(join(f.artifacts,result.export.relative_path)),files.html);
  assert.deepEqual(f.previewClicks,[true,false,true]);
  assert.equal(f.downloads(),2);
  assert.equal(f.atGraph(),true);
});

test('refuses unsafe names and symlinks, preserves existing data and permits explicit overwrite',async t=>{
  const f=await fixture(t);
  for (const file_name of ['../test','.hidden','a..b','a\\b','a'.repeat(65),'wrong.xlsx'])
    await assert.rejects(f.run({action:'export',format:'html',file_name}),/DQ_EXPORT_FILE_NAME_INVALID/);
  const folder=join(f.artifacts,'data-quality-exports');
  await mkdir(folder);
  const name='result.htm', destination=join(folder,name);
  await writeFile(destination,'original');
  const patch={action:'export',format:'html',file_name:name};
  await assert.rejects(f.run(patch),/DQ_EXPORT_EXISTS/);
  assert.equal(await readFile(destination,'utf8'),'original');
  assert.equal((await success(f,'export',{...patch,overwrite:true})).export.file_name,name);
  const outside=join(f.artifacts,'outside');
  await writeFile(outside,'original');
  await symlink(outside,join(folder,'other.html'));
  await assert.rejects(f.run({...patch,file_name:'other',overwrite:true}),/DQ_EXPORT_EXISTS/);
  assert.equal(await readFile(outside,'utf8'),'original');
  assert.equal(f.downloads(),1);

  const unsafe=await fixture(t);
  await symlink(unsafe.artifacts,join(unsafe.artifacts,'data-quality-exports'),'dir');
  await assert.rejects(unsafe.run(patch),/DQ_EXPORT_DIRECTORY_INVALID/);
  assert.equal(unsafe.downloads(),0);
  const staged=await fixture(t,{stageSymlink:outside});
  assert.equal((await staged.run(patch)).error?.code,'DQ_EXPORT_INVALID_SIGNATURE');
  assert.deepEqual(await staged.exportFiles(),[]);
});

test('failed or invalid downloads leave no file and clean temporary directories',async t=>{
  for (const [options,code] of [
    [{bytes:Buffer.from('bad')},'DQ_EXPORT_INVALID_SIGNATURE'],
    [{bytes:Buffer.alloc(0)},'DQ_EXPORT_INVALID_SIGNATURE'],
    [{downloadFailure:true},'DQ_EXPORT_FAILED'],
  ]) {
    const f=await fixture(t,options);
    const result=await f.run({action:'export',format:'html'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error?.code,code);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(await f.exportFiles(),[]);
    assert.equal(f.downloadDeletes(),1);
    assert.equal(f.atGraph(),true);
  }
});

test('publication refuses a file created after admission without touching its bytes',async t=>{
  const f=await fixture(t,{beforeSaveAs:async()=>{
    await writeFile(join(f.artifacts,'data-quality-exports','data-quality.html'),'concurrent file');
  }});
  const result=await f.run({action:'export',format:'html'});
  assert.equal(result.error?.code,'DQ_EXPORT_EXISTS');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await f.exportFiles(),['data-quality.html']);
  assert.equal(await readFile(join(f.artifacts,'data-quality-exports','data-quality.html'),'utf8'),'concurrent file');
});

test('inspection resolves a transport interruption after staging cleanup',async t=>{
  const f=await fixture(t,{disconnect:true});
  const operation_id='interrupted';
  const result=await f.run({action:'export',format:'html',operation_id});
  assert.equal(result.error?.code,'DQ_MANAGE_UNCONFIRMED');
  assert.deepEqual(await f.exportFiles(),[]);
  const inspection=await f.runtime.inspect({operationId:operation_id});
  assert.equal(inspection.output.state,'resolved');
  assert.equal(inspection.output.outcome.error?.code,'DQ_EXPORT_INTERRUPTED');
  assert.equal(inspection.output.outcome.cleanup_complete,true);
  await success(f,'cards_list');
});

async function fixture(t,options={}) {
  const ui=createStudioFixture();
  const {document,globals,controller,workflow,pkg,components,workspaceContext}=ui;
  const artifacts=await mkdtemp(join(tmpdir(),'quality-manage-'));
  t.after(()=>rm(artifacts,{recursive:true,force:true}));
  const metadata=workspaceContext.studioWorkspace.metadata;
  metadata.artifacts=artifacts;
  Object.assign(globals,{setTimeout,clearTimeout});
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
  let seq=0, operation=0, downloaded=0, downloadDeletes=0, qualityEntries=0, menuIds=0, confirmations=0;
  let viewsRoot, reportRoot, currentReport, qualityRoot, clipboard, dialog, editor, edit, selected=[], control=false;
  let resolveDownload, lost=options.disconnect, lastStep, completePaste, pendingSourceMenu;
  let finishExportSwitch, qualityExportFormat='xlsx';
  let previewPressed=false, flushPreview, finishPreviewToggle;
  const previewClicks=[];
  const pendingCut=[];
  const exportSteps=[], popupSteps=[];
  const menus=[];
  const sourceClicks=[], waitedSteps=[];
  let addMenuOpens=0, pasteInvocations=0, nodeSelections=0, clockOffset=0;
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
  graph.scrollLeft=graph.scrollTop=0;
  const outputs=['Output_Data-0','Output_Data-1','Output_DataTree-2','Output_Var-3'];
  let node;
  const drawings=new Map();
  const hitCells=new Map();
  const nodes=(options.secondNode?['source','target']:['source']).map(id=>{
    const tid=prefix+';Graph;'+id;
    const item={FGuid:id,FCell:{},data:{Status:options.inactive?1:4}};
    item.FPorts=[{FCollection:outputs.map((name,index)=>({
      FGuid:'port-'+index,FType:1,data:{Socket:{Status:3}},parent:item,FCell:{parent:item.FCell,tid:tid+';'+name},
    }))}];
    const drawing=el(graph,tid,()=>{
      node=item;
      nodeSelections++;
      if (options.delayedLaunch && nodeSelections===2) launcher.style.display='';
      if (options.coveredLauncher) {
        launcher.style.display='';
        const controls=el(graph,tid+';NodesControls',undefined,{tag:'g'});
        controls.rect={...drawing.rect};
        const controlsCell={parent:item.FCell,tid:tid+';NodesControls'};
        hitCells.set(controls,controlsCell);
        const launchHit=el(controls,null,open,{tag:'path'});
        launchHit.rect={...launcher.rect};
        hitCells.set(launchHit,{parent:controlsCell,tid:tid+';Visualizers'});
      }
    },{tag:'g'});
    drawings.set(item.FCell,drawing);
    const open=()=>{
      assert.equal(node,item);
      openViews();
    };
    const launcher=el(graph,tid+';Visualizers',open,{tag:'g'});
    if (options.delayedLaunch || options.coveredLauncher) launcher.style.display='none';
    return item;
  });
  node=nodes[0];
  scenario.FDiagram={FNodes:{FCollection:nodes},TestIdentifier:{GetId:cell=>cell.tid},
    FmxGraph:{container:graph,getSelectionCells:()=>[node.FCell],view:{getState:cell=>({shape:{node:drawings.get(cell)}})},
      getCellAt:(x,y)=>hitCells.get(document.elementFromPoint(x+graph.rect.x,y+graph.rect.y)),
    }};
  class ViewsForm {}
  class ReportsForm {}
  class ReportsTreeNode {}
  class ReportsGroupTreeNode {}
  class QualityViewVendor {}
  class ChartViewVendor {}
  class QualityView {}
  const sourceRows=new Map(options.empty?[]:[[first,{name:'Качество данных',port:0,node:'source'}]]);
  if (options.other) sourceRows.set(second,{name:'Chart',port:0,node:'source',other:true});
  globals.bg.IBGQualityViewVendor=Symbol('IBGQualityViewVendor');
  if (options.readClipboardWorkflow) {
    globals.bg.objectId=flow=>{
      assert.equal(flow,workflow);
      return 'workflow-object-id';
    };
    globals.bg.selectAsyncValue=async(flow,select,callback)=>{
      assert.equal(flow,workflow);
      assert.equal(select(flow)[0],'workflow-object-id');
      options.readClipboardWorkflow(flow);
      callback(flow);
    };
  }
  function makeClipboard(cut,ids) {
    return {Cut:cut,WorkFlow:workflow,Nodes:ids.map(id=>({
      get_Guid:async()=>id,
      get_Vendor:async()=>({
        QueryInterface:async iface=>iface===globals.bg.IBGQualityViewVendor && !sourceRows.get(id)?.other,
      }),
    }))};
  }
  if (options.mixedClipboard) clipboard=makeClipboard(true,[first,second]);
  if (options.nativeCopyCount) {
    const ids=Array.from({length:options.nativeCopyCount},(_,index)=>
      '33333333-3333-4333-8333-'+String(index).padStart(12,'0'));
    for (const id of ids) sourceRows.set(id,{...sourceRows.get(first)});
    clipboard=makeClipboard(false,ids);
  }
  globals.bg.viewers={common:{ModelViewsClipboard:{
    IsPastable() { return Boolean(clipboard && !clipboard.Cut); },
    GetBuffer() {
      const current=clipboard;
      if (current?.Cut) clipboard=null;
      return current;
    },
    SetBuffer(buffer) { clipboard=buffer; },
  }}};
  const reportsTree=Object.assign(new ReportsTreeNode(),{ParentNode:pkg,entries:new Set(),children:new Map()});
  const getGroup=(parent,name)=>parent.children.get(name);
  const nextId=()=>second.slice(0,-5)+String(++seq).padStart(5,'0');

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

  function drawCards(root,model,rows,ports) {
    const {deferSourceMenu}=options;
    if (!rows.size && options.empty) return;
    model.FViewDescList={};
    for (const [id,row] of rows) {
      const panel=model.FPortList?.[ports[row.port].FGuid]?.Panel;
      const card=el(panel?.el.dom??root,root.getAttribute('data-tid')+';ViewerCard-'+seq,options=>{
        if (options?.clickCount===2) openQuality(model,desc,id);
      });
      const desc={Vendor:row.other?new ChartViewVendor():new QualityViewVendor(),PortPanel:panel,ViewerCard:{FView:dom(card),FGuid:id}};
      model.FViewDescList[id]=desc;
      el(card,card.getAttribute('data-tid')+';dspViewerDisplayName',options=>{
        selected=control?[...selected,id]:[id];
        sourceClicks.push(options?.button??'left');
        model.Items.btnAddToReports.disabled=false;
        if (options?.button==='right') {
          if (deferSourceMenu?.()) pendingSourceMenu=()=>sourceContext(id);
          else sourceContext(id);
        }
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
    const ports=node.FPorts[0].FCollection;
    const rows=[...sourceRows].filter(([,row])=>row.node===node.FGuid);
    crumb.style.display='';
    dismiss();
    viewsRoot?.remove();
    reportRoot?.remove();
    qualityRoot=null;
    graph.style.display='none';
    viewsRoot=el(body,viewsTid);
    controller.Node.data.node={FGuid:node.FGuid,FModelNode:node.data,ParentNode:workflow};
    selected=[];
    const model=Object.assign(new ViewsForm(),{FView:dom(viewsRoot),FModelNode:node.data,FCardsContextMenu:{},Items:{},FPortList:{}});
    controller.FController=model;
    model.FReports=reportsTree;
    model.DoShowNode=group=>{
      openReport(group);
      // A late menu can still appear after navigation has already started.
      flushSourceMenu();
    };
    for (const [index,port] of ports.entries()) {
      const panel=el(viewsRoot,viewsTid+';cntPorts;'+port.FGuid);
      model.FPortList[port.FGuid]={Panel:{...dom(panel),title:'Port '+index}};
    }
    const addToReports=cmp(el(viewsRoot,viewsTid+';btnAddToReports',undefined,{ext:{disabled:true}}));
    const newGroups=new Set();
    addToReports.showMenu=()=>{
      addMenuOpens++;
      addToReports.menu=menu(addGroups(selected[0],reportsTree,newGroups));
    };
    addToReports.hideMenu=()=>{if (menus.includes(addToReports.menu)) dismiss();};
    model.Items.btnAddToReports=addToReports;
    let vendorSelected=false;
    model.Items.pnlVendors={getSelectionModel:()=>({
      getSelection:()=>vendorSelected?[{data:{text:'Качество данных',vendor:new QualityViewVendor()}}]:[],
    })};
    el(viewsRoot,viewsTid+';colVendors_Визуализаторы>Табличное_представление>Качество_данных;TreeText',
      ()=>{vendorSelected=true;});
    for (const [index,port] of ports.entries()) {
      if (options.incompatible) continue;
      const panel=model.FPortList[port.FGuid].Panel.el.dom;
      el(panel,panel.getAttribute('data-tid')+';ViewerAddCard',()=>{
        assert.ok(vendorSelected);
        sourceRows.set(nextId(),{name:'Качество данных',port:index,node:node.FGuid});
        openViews();
      });
    }
    drawCards(viewsRoot,model,new Map(rows),ports);
    buttons(viewsRoot,{
      btnRename:()=>rename(viewsRoot,openViews),
      btnClone:()=>{
        sourceRows.set(nextId(),{...sourceRows.get(selected[0])});
        openViews();
      },
      btnCopy:()=>setClipboard(false),btnCut:()=>setClipboard(true),
      btnDelete:()=>removeCards([...selected]),btnDeleteAll:()=>removeCards(rows.map(([id])=>id)),
    });
    function setClipboard(cut) {
      if (cut && options.staggerCut) {
        assert.ok(!paste.disabled && clipboard && !clipboard.Cut);
        pendingCut.push(makeClipboard(false,selected),{...clipboard,Cut:true},makeClipboard(true,selected));
        return;
      }
      clipboard=makeClipboard(cut,selected);
      paste.disabled=false;
      paste.menu={};
    }
    function removeCards(ids) {
      modal('Удалить карточки?','yes',()=>{
        for (const id of ids) sourceRows.delete(id);
        openViews();
      });
    }
    async function pasteInto(port) {
      pasteInvocations++;
      dismiss();
      if (port===2) {
        modal('Выбран несовместимый с портом визуализатор','ok',()=>{});
        return;
      }
      if (options.deferSamePortCut && clipboard.Cut) {
        completePaste=()=>{ clipboard=null; };
        return;
      }
      const {Cut,Nodes}=clipboard;
      const ids=await Promise.all(Nodes.map(card=>card.get_Guid()));
      const pasteCard=id=>{
        const row=sourceRows.get(id);
        if (Cut) Object.assign(row,{port,node:node.FGuid});
        else sourceRows.set(nextId(),{...row,port,node:node.FGuid});
      };
      if (options.staggerPaste && ids.length>1) {
        pasteCard(ids[0]);
        completePaste=()=>{
          ids.slice(1).forEach(pasteCard);
          openViews();
        };
      } else {
        ids.forEach(pasteCard);
      }
      if (Cut) clipboard=null;
      openViews();
    }
    const paste=cmp(el(viewsRoot,viewsTid+';btnPaste',()=>pasteInto(0),{ext:{disabled:!clipboard,menu:clipboard?{}:null}}));
    paste.showMenu=()=>{
      pasteInvocations++;
      paste.menu=menu(outputs.map((_,i)=>({label:'Port '+i,invoke:()=>pasteInto(i)})));
    };
  }

  function openQuality(model,desc,id) {
    qualityEntries++;
    const viewTid=viewsTid+';QualityView';
    qualityRoot=el(viewsRoot,viewTid);
    const base=Object.assign(new QualityView(),{FStatus:4,FView:dom(qualityRoot),FReadyFlag:options.ready??false});
    desc.BaseView=base;
    model.FActiveViewGuid=id;
    el(qualityRoot,prefix+';Navigation>Визуализаторы',()=>{
      if (options.exportToast || options.missingHtmlChoice) popupSteps.push('views');
      openViews();
    });
    const toolbar=el(qualityRoot,viewTid+';tlbQualityTools');
    let active='summary', detailRows=null;
    const tabs=[];
    const grids=Object.fromEntries(Object.entries({
      summary:'grdOverviewFields',discrete:'grdDiscreteFields',continuous:'grdContinueFields',
    }).map(([target,tid])=>[target,el(qualityRoot,viewTid+';'+tid,undefined,{ext:{}})]));
    let overviewMask;
    if (options.overviewMask && !base.FReadyFlag) {
      const grid=el(grids.summary,viewTid+';grdOverviewFields;grd-1',undefined,{
        className:'x-panel grid-quality-overview empty-mask',
      });
      overviewMask=el(grid,null,undefined,{className:'x-mask x-border-box'});
      if (options.blockingMask==='loading') el(grid,null,undefined,{className:'x-mask-msg'});
      if (options.blockingMask==='outside') el(qualityRoot,null,undefined,{className:'x-mask'});
    }
    function summaryRow(index,label) {
      const row=el(grids.summary,null,undefined,{tag:'tr'});
      el(row,viewTid+';colOverviewIndex_'+index,undefined,{tag:'td',text:String(index)});
      el(row,viewTid+';colOverviewName_'+index,undefined,{tag:'td',text:label});
      return row;
    }
    const row=summaryRow(0,options.numericField?'Customer':'Label');
    if (options.numericField) summaryRow(1,'0');
    if (options.overviewStore) {
      const records=options.overviewStore==='partial'?[{data:{Index:0,Name:'0',DisplayName:'Customer'}}]:[
        {data:{Index:0,Name:'Customer',DisplayName:'Customer'}},
        {data:{Index:'1',Name:'NumericField',DisplayName:'0'}},
      ];
      cmp(grids.summary).getStore=()=>({
        isLoaded:()=>true,getCount:()=>records.length,getTotalCount:()=>2,
        getData:()=>({items:records}),getRange:()=>records,
      });
    }
    let lateRow;
    if (options.offscreenDetail) {
      const records=[{index:0},{index:29}];
      Object.assign(cmp(grids.summary),{
        getStore:()=>({getRange:()=>records}),
        getView:()=>({getNode:record=>record===records[0]?row:lateRow}),
        ensureVisible(record,{callback}) {
          assert.equal(record,records[1]);
          row.remove();
          lateRow=summaryRow(29,'Late field');
          callback?.(true,record,lateRow);
        },
      });
    }
    const index=options.offscreenDetail?29:0;
    const metric=el(grids.discrete,viewTid+';qvitNullCount_'+index,()=>{
      metric.className='x-grid-cell-focused';
      detailRows=options.offscreenDetail?[12,87]:[];
      if (options.detailReentry==='async' && previewPressed)
        flushPreview=()=>{if (previewPressed) showDetail();};
    });
    if (options.numericField) {
      const numeric=el(grids.discrete,viewTid+';qvitNullCount_1',()=>{
        numeric.className='x-grid-cell-focused';
        detailRows=[87];
      });
    }
    const setTab=target=>{
      active=target;
      for (const [name,grid] of Object.entries(grids)) grid.style.display=name===target?'':'none';
    };
    setTab(active);
    if (options.offscreenDetail) {
      let clipped=true;
      const elementFromPoint=document.elementFromPoint.bind(document);
      document.elementFromPoint=(x,y)=>{
        const hit=elementFromPoint(x,y);
        return hit===metric && clipped?grids.discrete:hit;
      };
      metric.scrollIntoView=()=>{clipped=false;};
    }
    for (const [target,key] of Object.entries({
      summary:'btnOverview',discrete:'btnDiscreteFields',continuous:'btnContinueFields',
    })) {
      const button=cmp(el(toolbar,viewTid+';'+key,()=>{
        setTab(target);
        for (const tab of tabs) tab.pressed=tab===button;
      },{ext:{pressed:target==='summary'}}));
      tabs.push(button);
    }
    el(toolbar,viewTid+';btnCalculateQualityStatistics',()=>{
      exportSteps.push('calculate');
      if (options.ignoreFirstCalculation && exportSteps.length===1) return;
      base.FReadyFlag=true;
      overviewMask?.remove();
      main.disabled=Boolean(options.exportDisabled);
    });
    function makeExport(root,tid,detail) {
      let format=detail?'xlsx':qualityExportFormat;
      function deliver() {
        downloaded++;
        const target=detail?'detail':active;
        if (options.exportToast) {
          const toastTid=viewTid+(detail?';EmbeddedBrowseView':'')+';toast';
          const toast=ui.showInfoToast(detail?'Экспорт из Таблицы':'Экспорт из Качества данных');
          toast.setAttribute('data-tid',toastTid);
          toast.rect={x:20,y:90,width:200,height:28};
          const close=el(toast,toastTid+';p.h;close',()=>{
            popupSteps.push('closed:'+target);
            toast.remove();
          });
          close.rect={x:190,y:91,width:20,height:24};
        }
        resolveDownload?.({
          async saveAs(path) {
            await options.beforeSaveAs?.();
            if (options.stageSymlink) await symlink(options.stageSymlink,path);
            else {
              const records=detail && detailRows?.length
                ? '<!DOCTYPE html><html><table>'+detailRows.map(id=>'<tr><td>'+id+'</td></tr>').join('')+'</table></html>'
                : files[format];
              await writeFile(path,options.bytes??records);
            }
            if (options.exportToast) popupSteps.push('saved:'+target);
          },
          async failure() { return options.downloadFailure?'canceled':null; },
          async delete() { downloadDeletes++; },
        });
        resolveDownload=null;
      }
      const wrapper=el(root,tid,undefined,{ext:{
        disabled:!base.FReadyFlag || options.exportDisabled,text:format.toUpperCase(),
      }});
      const button=cmp(wrapper);
      const mainClick=el(wrapper,null,()=>{
        exportSteps.push('click:'+format+':'+(detail?'detail':active));
        if (!finishExportSwitch) deliver();
      },{className:'x-btn-button'});
      mainClick.rect={...wrapper.rect};
      button.btnEl={dom:mainClick};
      button.showMenu=()=>{
        exportSteps.push('menu:'+(detail?'detail':active));
        const formats=options.missingHtmlChoice?['xlsx']
          :detail && options.suffixedDetail?['html','xlsx']:Object.keys(files);
        button.menu=menu(formats.map((value,index)=>({
          suffix:index?'mn.ch-1':'mn.ch',
          label:'Экспорт в '+value.toUpperCase(),
          invoke:()=>{
            dismiss();
            if (value===format) {
              exportSteps.push('early:'+format);
              deliver();
              return;
            }
            format=value;
            if (!detail) qualityExportFormat=value;
            button.text=value.toUpperCase();
            exportSteps.push('select:'+value);
            finishExportSwitch=()=>{
              wrapper.rect.x+=16;
              wrapper.rect.width=8;
              mainClick.rect={...wrapper.rect};
            };
            if (detail) {
              exportSteps.push('early:'+format);
              if (options.detailDownloadNeverArrives) return;
              if (options.detailDownloadDelayMs) {
                setTimeout(deliver, options.detailDownloadDelayMs);
                return;
              }
              deliver();
            }
          },
        })),tid+';CheckedMenu');
        button.menu.hide=()=>{
          popupSteps.push('menu hidden');
          dismiss();
        };
      };
      return button;
    }
    const main=makeExport(toolbar,viewTid+';tlbQualityTools;btnExport',false);
    let panel;
    function showDetail() {
      panel=el(qualityRoot,viewTid+';pnlPreview');
      const browseTid=viewTid+';pnlPreview;EmbeddedBrowseView'+(options.suffixedDetail?'-1':'');
      el(panel,browseTid+';grdData');
      const exportTid=options.unconfirmedExportView?viewTid+';pnlPreview;CustomExport;btnExport':browseTid+';btnExport';
      makeExport(panel,exportTid,true);
    }
    if (options.detail) showDetail();
    const previewToggle=cmp(el(toolbar,viewTid+';btnShowPreview',()=>{
      assert.ok(detailRows);
      const next=!previewToggle.pressed;
      previewClicks.push(next);
      const apply=()=>{
        previewToggle.pressed=previewPressed=next;
        if (next) showDetail();
        else panel?.remove();
      };
      if (options.detailReentry==='retoggle' && qualityEntries>1) {
        assert.ok(clockOffset>=3000,'preview was toggled before the grid had time to load');
        finishPreviewToggle=()=>{
          apply();
          previewToggle.el.dom.rect.x=20+seq++*26;
        };
      } else apply();
    },{ext:{text:'Детализация',pressed:previewPressed || Boolean(options.detail)}}));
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
        const group=Object.assign(new ReportsGroupTreeNode(),{FDisplayName:name,ParentNode:parent,entries:new Set(),children:new Map()});
        parent.children.set(name,group);
        if (options.cacheReportGroups) newGroups.add(group);
        addHere(group);
      },true)},
      ...[...parent.children].filter(([,group])=>!newGroups.has(group))
        .map(([label,group])=>({label,children:()=>addGroups(id,group,newGroups)})),
    ];
  }

  function flushSourceMenu() {
    const open=pendingSourceMenu;
    pendingSourceMenu=null;
    open?.();
  }
  function sourceContext(id) {
    dismiss();
    const placements=group=>[
      ...(group.entries.has(id)?[group]:[]),
      ...[...group.children.values()].flatMap(placements),
    ];
    const visiblePlacements=group=>options.omitNestedReports
      ? (group.entries.has(id)?[group]:[])
      : placements(group);
    const matches=options.omitNestedReports
      ? [reportsTree,...reportsTree.children.values()].flatMap(visiblePlacements)
      : placements(reportsTree);
    const choices=[...reportsTree.children].filter(([,group])=>visiblePlacements(group).length)
      .map(([label,group])=>({label,invoke:()=>openReport(group,id)}));
    if (reportsTree.entries.has(id))
      choices.push({label:'Без группы',invoke:()=>openReport(reportsTree,id)});
    const controls=menu([
      {label:'Показать в Отчетах',suffix:'ShowInReportsItemId',disabled:!matches.length,
        invoke:()=>openReport(matches[0],id),children:matches.length>1?()=>choices:undefined},
    ]);
    controls.items.items[0].hasMenu=matches.length>1;
  }
  function reportContext() {
    dismiss();
    controller.FController.FViewersContextMenu=menu([
      {label:'Перейти к исходному визуализатору',suffix:'mn.i',invoke:openViews},
      {label:'Перечитать данные',suffix:'btnReloadViewData',disabled:options.disabledReload,invoke:()=>{
        modal('Перевыполнение расчетов может занять продолжительное время. Продолжить?','yes',()=>{});
      }},
      {label:'Удалить',suffix:'btnDelete',invoke:()=>{
        modal('Вы действительно хотите удалить выделенное?','yes',()=>{
          for (const id of selected) currentReport.entries.delete(id);
          openReport(currentReport);
        });
      }},
    ]);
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
      const card=el(reportRoot,reportsTid+';ReportAnalyticCard-'+seq);
      const name=sourceRows.get(id).name;
      model.FReportCards[reportId]={
        FId:reportId,FDisplayName:name,FView:dom(card),FSelectionState:Number(id===selectedId),FStatus:4,
        FVendor:sourceRows.get(id).other?new ChartViewVendor():new QualityViewVendor(),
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
    async waitForTimeout(ms) {
      waitedSteps.push(lastStep);
      if (lastStep==='dq_export_done') return;
      if (lastStep==='dq_calculated' && options.ignoreFirstCalculation) {
        clockOffset+=ms;
        return;
      }
      if (lastStep==='dq_detail_grid' && options.detailReentry) {
        clockOffset+=ms;
        const flush=flushPreview;
        flushPreview=null;
        flush?.();
        return;
      }
      if (lastStep==='dq_detail_pressed' && finishPreviewToggle) {
        const finish=finishPreviewToggle;
        finishPreviewToggle=null;
        finish();
        return;
      }
      if (lastStep==='launch' && options.delayedLaunch) {
        clockOffset+=ms;
        return;
      }
      if (lastStep==='dq_export_trigger' && finishExportSwitch && ms>=450) {
        finishExportSwitch();
        finishExportSwitch=null;
        return;
      }
      if (lastStep==='report_show_button' && pendingSourceMenu) {
        flushSourceMenu();
        return;
      }
      if (lastStep==='dq_clipboard_ready' && pendingCut.length) {
        clipboard=pendingCut.shift();
        return;
      }
      if (lastStep==='dq_pasted' && completePaste) {
        const complete=completePaste;
        completePaste=null;
        complete();
        return;
      }
      throw Error('Fixture unexpectedly waited at '+lastStep);
    },
    waitForEvent() {
      return new Promise((resolve,reject)=>{
        resolveDownload=resolve;
        const rejectLater=()=>{
          if (resolveDownload!==resolve) return;
          resolveDownload=null;
          reject(Error('Fixture download was not triggered'));
        };
        if (options.detailDownloadDelayMs) return;
        if (options.detailDownloadNeverArrives) {
          setTimeout(rejectLater,20);
          return;
        }
        setImmediate(rejectLater);
      });
    },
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
  const execute=async code=>{
    const result=await runInNewContext(code,{Date:class extends Date {
      static now() { return Date.now()+clockOffset; }
    }})(page);
    if (lost && result.phase==='downloaded') {
      lost=false;
      throw Error('test transport disconnected');
    }
    return structuredClone(result);
  };
  const runtime=createActionRuntime({...workspaceContext,execute,onRecord:options.onRecord,pinned:{actions:new Map(),selectors:new Map()}});
  const run=(patch,settings)=>runtime.runStudioOp(op(),{operation_id:'manage-'+(++operation),document_id:'doc-1',
    workflow_id:'wf-1',node_id:'source',output_port:'Output_Data-0',...patch},settings);
  const reportPlacements=(id,group=reportsTree,path=[])=>[
    ...(group.entries.has(id)?[path]:[]),
    ...[...group.children].flatMap(([name,child])=>reportPlacements(id,child,[...path,name])),
  ];
  return {run,runtime,artifacts,downloads:()=>downloaded,downloadDeletes:()=>downloadDeletes,exportSteps,popupSteps,
    waitedSteps,previewClicks,pasteInvocations:()=>pasteInvocations,nodeSelections:()=>nodeSelections,reportPlacements,
    cardsByPort:(nodeId='source')=>outputs.map((_,port)=>[...sourceRows]
      .filter(([,row])=>row.node===nodeId && row.port===port).map(([id])=>id)),
    clipboardIds:()=>Promise.all((clipboard?.Nodes??[]).map(card=>card.get_Guid())),
    atGraph:()=>controller.FController===scenario,exportFiles:()=>readdir(join(artifacts,'data-quality-exports'))};
}
