import {studioObjectSchema} from './shared-browser.mjs';
import {mlOperation, mlBool, mlInt, mlText, mlEnum, mlList, runMlDetail} from './visualizer-ml-common.mjs';
import {clusterProfilesSurface} from './visualizer-cluster-profiles-browser.mjs';

const indicators = ['cpitImportance','cpitHistogram','cpitMin','cpitMax','cpitMean','cpitSum','cpitStdDev',
  'cpitRange','cpitNullCount','cpitNotNullCount','cpitUniqueCount','cpitClusterCenter'];
const number = {type:'number'};
const position = studioObjectSchema({row:{oneOf:[mlText,mlInt(-1,1000000000)]},column:mlText});

export const visualizerClusterProfilesOp = mlOperation({
  key:'visualizer.cluster_profiles', tool:'dock_visualizer_cluster_profiles', kind:'cluster_profiles',
  description:'Inspect the Cluster Profiles matrix, switch axes and indicators, filter ranges, compare up to seven '
    + 'cells of one field, and inspect histograms or detail rows.',
  actions:{
    read:{},
    layout:{axis:mlEnum('cgpRows','cgpColumns'),indicator:mlEnum(...indicators),heat_map:mlBool,
      filter_panel:mlBool,comparison_panel:mlBool,detail_panel:mlBool,
      column_menu:studioObjectSchema({column:mlText,command:mlEnum('ascItem','descItem','clearItem','lockItem','unlockItem')})},
    filter:{range:studioObjectSchema({target:mlEnum('cluster','column','cell'),enabled:mlBool,min:number,max:number},['target']),
      hide_unused:mlBool},
    compare:{cells:{...mlList(position,7),minItems:1,uniqueItems:true},scale:mlEnum('hsSizeScale','hsBarScale','hsNoScale'),
      null_bar:mlBool,residue_bar:mlBool,total_histogram:mlBool,stacked:mlBool},
    detail:{mode:mlEnum('dtBrowse','dtForm','dtStatistics'),record:mlEnum('first','previous','next','last')},
  },
  fields:{create_if_missing:mlBool,allow_untrained:mlBool,row_offset:mlInt(0,1000000000),max_rows:mlInt(1,20)},
  validate(q) {
    if (q.range && (q.range.min > q.range.max || q.range.enabled === false
      && (q.range.min !== undefined || q.range.max !== undefined))) throw Error('CLUSTER_INVALID_RANGE');
    if (q.record && q.mode !== 'dtForm') throw Error('ML_VISUALIZER_INVALID_ACTION_OPTIONS');
  },
  driver:runMlDetail, surface:clusterProfilesSurface, helpers:[changeClusterProfiles],
});

async function changeClusterProfiles(page,task,ui) {
  const q = task.parameters;
  const toggles = {heat_map:'btnImportanceHeatMap',filter_panel:'btnFilter',comparison_panel:'btnComparison',
    detail_panel:'btnDetailing',hide_unused:'btnHideUnused',null_bar:'btnNullBar',residue_bar:'btnResidueBar',
    total_histogram:'btnTotalHistogram',stacked:'btnStackedHistogram'};
  if (q.axis) await ui.menu('btnClusterGridPosition',q.axis);
  if (q.indicator) await ui.menu('btnIndicator',q.indicator);
  if (q.action === 'filter') await ui.toggle('btnFilter',true);
  if (q.action === 'compare') {
    if (q.cells) {
      const field = await ui.wait('detail_axis') === 'cgpRows' ? 'column' : 'row';
      if (q.cells.some(cell=>cell[field] !== q.cells[0][field])) return {refusal:'CLUSTER_COMPARE_ONE_FIELD'};
      for (const address of q.cells) {
        const available = await ui.wait('detail_cell_exists',address);
        if (available.refusal) return available;
      }
    }
    await ui.toggle('btnComparison',true);
  }
  if (q.action === 'detail') {
    await ui.wait('detail_track_mode',q.mode);
    await ui.toggle('btnDetailing',true);
  }
  if (q.range) {
    const suffix = {cluster:'Cluster',column:'Column',cell:'Cell'}[q.range.target];
    const changeBounds = q.range.min !== undefined || q.range.max !== undefined;
    if (changeBounds || q.range.enabled !== undefined) await ui.toggle('btnFilter'+suffix,
      !(q.range.enabled ?? changeBounds));
    if (changeBounds) {
      ui.markEffect();
      const bounds = await ui.wait('detail_bounds',q.range);
      if (bounds.refusal) return bounds;
    }
  }
  if (q.column_menu) {
    const header = await ui.wait('detail_column_header',q.column_menu);
    if (header.refusal) return header;
    await page.mouse.move(header.x,header.y);
    const point = await ui.wait('detail_column_menu',q.column_menu);
    if (point.refusal) return point;
    await ui.mouse(point);
    await ui.mutate('detail_column_menu_point',q.column_menu.command);
    await ui.wait('detail_column_verified',q.column_menu);
  }
  if (q.cells) {
    await ui.wait('detail_track_selection',q.cells);
    for (const [i,address] of q.cells.entries()) {
      const point = await ui.wait('detail_cell',address);
      if (point.refusal) return point;
      if (i) await page.keyboard.down('Control');
      try {
        ui.markEffect();
        await ui.mouse(point);
      } finally {
        if (i) await page.keyboard.up('Control');
      }
    }
    await ui.wait('detail_selected',q.cells);
  }
  if (q.mode) await ui.menu('btnDetailingType',q.mode);
  if (q.record) {
    const target = await ui.wait('detail_record_target',q.record);
    if (target.refusal) return target;
    if (!target.boundary) {
      ui.markEffect();
      await ui.mouse(target.point);
      await ui.wait('detail_record_changed',target);
    }
  }
  if (q.scale) await ui.menu('btnHistogramScale',q.scale);
  for (const [key,id] of Object.entries(toggles)) await ui.toggle(id,q[key]);
  const snapshot = await ui.wait('detail_snapshot');
  return q.cells ? {...snapshot,selected_cells:q.cells} : snapshot;
}
