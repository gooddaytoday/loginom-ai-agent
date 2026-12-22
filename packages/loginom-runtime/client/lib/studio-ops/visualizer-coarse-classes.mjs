import {studioObjectSchema} from './shared-browser.mjs';
import {mlOperation, mlBool, mlInt, mlText, mlEnum, runMlDetail} from './visualizer-ml-common.mjs';
import {coarseClassesSurface} from './visualizer-coarse-classes-browser.mjs';

export const visualizerCoarseClassesOp = mlOperation({
  key:'visualizer.coarse_classes', tool:'dock_visualizer_coarse_classes', kind:'coarse_classes',
  description:'Inspect Coarse Classes, choose a field, switch counts, charts or statistics source, and read intervals. '
    + 'Actual statistics are returned only after Studio loads them.',
  actions:{
    read:{}, field:{field:mlText, field_source:mlEnum('sidebar','fine_chart')},
    layout:{sidebar:mlBool,counts:mlBool,presentation:mlEnum('grid','charts'),
      chart:studioObjectSchema({kind:mlEnum('fine','woe','iv'),expanded:mlBool})},
    statistics:{sample:mlEnum('trained','actual','trained_actual')},
  },
  fields:{create_if_missing:mlBool,allow_untrained:mlBool,row_offset:mlInt(0,1000000000),max_rows:mlInt(1,20)},
  validate(q) {
    if (q.action === 'field' && !q.field || q.action === 'statistics' && !q.sample)
      throw Error('ML_VISUALIZER_INVALID_ACTION_OPTIONS');
  },
  driver:runMlDetail, surface:coarseClassesSurface, helpers:[changeCoarseClasses],
});

async function changeCoarseClasses(page,task,ui) {
  const q = task.parameters;
  let field;
  if (q.action === 'field') {
    ui.markEffect();
    const selection = await ui.wait('detail_select',{field:q.field,source:q.field_source ?? 'sidebar'});
    if (selection.refusal) return selection;
    field = selection.field;
  }
  if (q.action === 'layout') {
    await ui.toggle('btnShowSideBar',q.sidebar);
    await ui.toggle('btnShowEventRate',q.counts);
    if (q.presentation)
      await ui.toggle(q.presentation === 'grid' ? 'btnShowClassParamsGrid' : 'btnShowClassParamsCharts',true);
    if (q.chart) {
      const {kind:chart,expanded} = q.chart;
      const name = {fine:'Fine',woe:'Woe',iv:'Iv'}[chart];
      if (!await ui.read('detail_chart_state',{chart,expanded})) {
        await ui.mutate('detail_button','btn'+(expanded ? 'Expand' : 'Collapse')+name+'Chart');
        await ui.wait('detail_chart_state',{chart,expanded});
      }
    }
  }
  if (q.sample) await ui.menu('btnClassParamsViewMode',{trained:'mniTrained',actual:'mniActual',trained_actual:'mniTrainedActual'}[q.sample]);
  return ui.wait('detail_snapshot',{sample:q.sample,field});
}
