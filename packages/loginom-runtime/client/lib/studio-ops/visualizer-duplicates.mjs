import {studioObjectSchema} from './shared-browser.mjs';
import {FILTER_OPERATORS} from '../filter-parameters.mjs';
import {exportWarning} from './visualizer-table-layout-helpers.mjs';
import {sameFilterGroups,tableFilter} from './visualizer-table-helpers.mjs';
import {mlOperation,mlBool,mlInt,mlText,mlEnum,mlList,runMlDetail} from './visualizer-ml-common.mjs';
import {duplicatesSurface} from './visualizer-duplicates-browser.mjs';
import {
  cleanupDuplicatesExport,downloadDuplicates,finishDuplicatesExport,prepareDuplicatesExport,startDuplicatesExport,
} from './visualizer-duplicates-export.mjs';

const scalar = {oneOf:[mlText,{type:'number'},mlBool,{const:null},{const:''}]};
const condition = studioObjectSchema({
  field:{type:'string',maxLength:256},operator:mlEnum(...Object.keys(FILTER_OPERATORS)),value:scalar,
  lower:scalar,upper:scalar,values:{...mlList(scalar,20),minItems:1},case_sensitive:mlBool,
},['field','operator']);
const filter = studioObjectSchema({enabled:mlBool,groups:mlList({...mlList(condition,9),minItems:1},6)},['enabled','groups']);
const sort = studioObjectSchema({
  keys:mlList(studioObjectSchema({column:mlText,direction:mlEnum('asc','desc'),case_sensitive:mlBool},['column','direction']),9),
  locale_aware:mlBool,buffer_whole:mlBool,
},['keys']);
const search = studioObjectSchema({query:mlText,scope:mlEnum('by_rows','by_columns','in_column'),
  match:mlEnum('substring','starts_with','whole'),case_sensitive:mlBool,column:mlText,step:mlEnum('first','next')},['query']);
const flagNames = {
  show_row_number:'btnShowRowNo',show_record_number:'btnShowRecNo',show_type_icons:'btnDataGridDataTypeIcon',
  header_word_wrap:'btnHeaderWordWrap',show_nulls:'btnDataGridShowNulls',detail:'btnDataGridDetail',
};
const baseOp = mlOperation({
  key:'visualizer.duplicates',tool:'dock_visualizer_duplicates',kind:'duplicates',
  description:'Inspect duplicate and contradiction rows and field roles. Change the grid, focus, formatting, sorting, '
    + 'filters or search. Export the current result to a verified local XLSX or HTML artifact.',
  actions:{
    read:{}, layout:{...Object.fromEntries(Object.keys(flagNames).map(key=>[key,mlBool])),
      flag:studioObjectSchema({kind:mlEnum('duplicate','contradiction'),visible:mlBool})},
    focus:{row:mlInt(1,1000000000),column:mlText}, go_to_row:{row_number:mlInt(1,1000000000)},
    format:{format_spec:studioObjectSchema({column:mlText,width:mlInt(0,1000),decimals:mlInt(0,20),
      custom_mask:mlText,thousands_separator:mlBool,currency:mlText,scientific:mlBool},['column']),cancel:mlBool},
    sort:{sort,cancel:mlBool}, filter:{filter,cancel:mlBool}, search:{search},
    export:{format:mlEnum('xlsx','html'),file_name:{type:'string',pattern:'^[A-Za-z0-9._-]{1,64}$'},overwrite:mlBool},
  },
  fields:{create_if_missing:mlBool,allow_untrained:mlBool,row_offset:mlInt(0,1000000000),max_rows:mlInt(1,20)},
  validate(q) {
    if (['sort','filter','search','format','export','go_to_row'].includes(q.action)
      && !q[{go_to_row:'row_number',export:'format',format:'format_spec'}[q.action] ?? q.action]) throw Error('ML_VISUALIZER_INVALID_ACTION_OPTIONS');
    if (q.search?.scope === 'in_column' && !q.search.column) throw Error('TABLE_SEARCH_COLUMN_REQUIRED');
    if (q.sort && new Set(q.sort.keys.map(key=>key.column)).size !== q.sort.keys.length) throw Error('DUPLICATES_SORT_INVALID');
    for (const row of q.filter?.groups.flat() ?? []) {
      const arity = FILTER_OPERATORS[row.operator]?.arity ?? 1;
      const fields = arity === 'list' ? ['values'] : arity === 2 ? ['lower','upper'] : arity === 1 ? ['value'] : [];
      if (['value','lower','upper','values'].some(key=>Object.hasOwn(row,key) !== fields.includes(key)))
        throw Error('DUPLICATES_FILTER_INVALID');
    }
    if (q.format_spec?.custom_mask && ['decimals','thousands_separator','currency','scientific'].some(key=>key in q.format_spec))
      throw Error('DUPLICATES_FORMAT_INVALID');
  },
  driver:runMlDetail,
  surface:`(rt,state,control,window)=>(${duplicatesSurface})(rt,state,control,window,(${tableFilter})(),
    ${sameFilterGroups},${JSON.stringify(FILTER_OPERATORS)},${exportWarning})`,
  helpers:[changeDuplicates,downloadDuplicates,flagNames,replaceFilter,sameFilterGroups],
  exportHooks:{beforeExecute:startDuplicatesExport},
});

export const visualizerDuplicatesOp = {
  ...baseOp,
  prepare(request,context) {
    const q = request.search ? {...request,search:{scope:'by_rows',match:'substring',case_sensitive:false,step:'first',...request.search}} : request;
    const prepared = baseOp.prepare(q,context);
    if (q.action === 'export') {
      prepared.exportPaths = prepareDuplicatesExport(q,context.studioWorkspace.metadata);
      const {fileName,tempDownloadPath} = prepared.exportPaths;
      Object.assign(prepared.browserTask,{fileName,tempDownloadPath});
    }
    return prepared;
  },
  validateDownload(operation,receipt) {
    const {download} = receipt.output?.data ?? {};
    if (operation.parameters.action !== 'export' || !operation.exportPaths || receipt.status !== 'SUCCEEDED'
      || receipt.operation_id !== operation.id || receipt.action_key !== operation.action.action_key
      || receipt.action_revision !== operation.action.revision || !receipt.effect_possible
      || download?.format !== operation.parameters.format || download?.file_name !== operation.exportPaths.fileName)
      throw Error('ML_EXPORT_UNCONFIRMED');
    baseOp.validateReceipt(operation,receipt,'downloaded');
  },
  validateReceipt(operation,receipt) {
    if (operation.transportUncertain && receipt.phase === 'downloaded') return this.validateDownload(operation,receipt);
    baseOp.validateReceipt(operation,receipt);
  },
  finalize(operation,receipt) {
    operation.mlExportReceiptReceived = true;
    return finishDuplicatesExport(operation,receipt);
  },
  cleanup(operation) {
    // A lost browser reply can still have a completed download available for inspect.
    if (!operation.transportUncertain || operation.mlExportReceiptReceived) cleanupDuplicatesExport(operation);
  },
};

async function changeDuplicates(page,task,ui,download,flags,replaceFilter,groupsMatch) {
  const q = task.parameters;
  let evidence = {};
  if (q.action === 'export') return download(page,task,ui);
  if (q.action === 'layout') {
    for (const [key,id] of Object.entries(flags)) await ui.toggle(id,q[key]);
    if (q.flag) {
      ui.markEffect();
      const visibility = await ui.wait('detail_visibility',{flag:q.flag.kind,visible:q.flag.visible});
      if (visibility.refusal) return visibility;
    }
  }
  if (q.action === 'focus' || q.action === 'go_to_row') {
    const go = q.action === 'go_to_row';
    const target = go ? {} : {row:q.row,column:q.column};
    const point = await ui.wait('detail_focus',target);
    if (point.refusal) return point;
    await ui.mouse(point,go ? {button:'right'} : undefined);
    if (go) {
      await ui.click('detail_go_menu');
      const apply = await ui.wait('detail_line',q.row_number);
      if (apply.refusal) {
        await ui.click('detail_cancel');
        await ui.wait('detail_dialog_closed');
        return apply;
      }
      ui.markEffect();
      await ui.mouse(apply);
      await ui.wait('detail_dialog_closed');
      target.row = q.row_number;
    }
    await ui.wait('detail_focused',target);
  }
  if (q.action === 'format') {
    await ui.click('detail_button','btnDataGridFormat');
    const format = await ui.wait('detail_format');
    if (format.refusal) {
      await ui.click('detail_cancel');
      return format;
    }
    if (q.cancel) await ui.click('detail_cancel');
    else await ui.mutate('detail_apply');
    await ui.wait('detail_dialog_closed');
    await ui.click('detail_button','btnDataGridFormat');
    const observed = await ui.wait('detail_format',{readOnly:true});
    await ui.click('detail_cancel');
    await ui.wait('detail_dialog_closed');
    const expected = q.cancel ? format.before : format.after;
    if (observed.refusal || q.format_spec.width !== undefined && (observed.width || 0) !== (expected.width || 0)
      || (q.cancel || q.format_spec.custom_mask !== undefined) && (observed.display_format || '') !== (expected.display_format || ''))
      throw Error('DUPLICATES_FORMAT_UNCONFIRMED');
    evidence = {format:observed,cancelled:Boolean(q.cancel)};
  }
  if (q.action === 'sort') {
    await ui.click('detail_button','btnDataGridSort');
    const before = await ui.wait('detail_sort_state');
    const expected = {...before,...q.sort,keys:q.sort.keys.map(key=>({column:key.column,direction:key.direction,case_sensitive:Boolean(key.case_sensitive)}))};
    const cancel = async refusal=>{
      await ui.click('detail_cancel');
      await ui.wait('detail_dialog_closed');
      return refusal;
    };
    if (JSON.stringify(expected.keys) !== JSON.stringify(before.keys)) {
      for (const key of [...before.keys].reverse()) await ui.click('detail_sort_delete',key.column);
      for (const key of expected.keys) {
        const available = await ui.wait('detail_sort_select',key.column);
        if (available.refusal) return cancel(available);
        await ui.click('detail_sort_add');
        const row = await ui.wait('detail_sort_key',key.column);
        if (row.direction !== key.direction) await ui.click('detail_sort_direction',key.column);
        if (row.case_sensitive !== key.case_sensitive) await ui.click('detail_sort_case',key.column);
      }
    }
    for (const key of ['locale_aware','buffer_whole'])
      if (expected[key] !== before[key]) await ui.click('detail_sort_flag',key);
    const draft = await ui.wait('detail_sort_state');
    if (JSON.stringify(draft) !== JSON.stringify(expected)) return cancel({refusal:'DUPLICATES_SORT_UNCONFIRMED'});
    if (q.cancel) await cancel();
    else {
      await ui.mutate('detail_apply');
      await ui.wait('detail_dialog_closed');
    }
    const observed = await ui.wait('detail_snapshot');
    if (JSON.stringify(observed.sort) !== JSON.stringify(q.cancel ? before : expected))
      throw Error('DUPLICATES_SORT_UNCONFIRMED');
    evidence = {cancelled:Boolean(q.cancel)};
  }
  if (q.action === 'filter') {
    const filtered = await replaceFilter(page,ui,q.filter,q.cancel,groupsMatch);
    if (filtered.refusal) return filtered;
    evidence = {filter:filtered,cancelled:Boolean(q.cancel)};
  }
  if (q.action === 'search') {
    const allowed = await ui.wait('detail_validate_search');
    if (allowed.refusal) return allowed;
    await ui.wait('detail_search_open');
    const before = await ui.wait('detail_search_settings');
    await ui.mutate('detail_search_submit');
    const result = await ui.wait('detail_search_result',before);
    if (result.dismiss) await ui.mouse(result.dismiss);
    const close = await ui.wait('detail_search_close');
    if (close.point) await ui.mouse(close.point);
    await ui.wait('detail_search_closed');
    const {dismiss,...search} = result;
    evidence = {search:{matched:false,...search}};
  }
  return {...await ui.wait('detail_snapshot'),...evidence};
}

async function replaceFilter(page,ui,filter,cancel,groupsMatch) {
  await ui.click('detail_button','btnDataGridFilter');
  const before = await ui.wait('detail_filter_state',{saved:true});
  const close = async ()=>{
    await ui.click('detail_cancel_filter');
    await ui.wait('detail_dialog_closed');
  };
  if (before.enabled === filter.enabled && groupsMatch(before.groups,filter.groups,before.fields)) {
    await close();
    return {enabled:before.enabled,groups:before.groups};
  }
  const valid = await ui.wait('detail_validate_filter');
  if (valid.refusal) {
    await close();
    return valid;
  }
  if (filter.enabled && !filter.groups.length) {
    await close();
    return {refusal:'DUPLICATES_FILTER_INVALID'};
  }
  for (let i=before.rows-1;i>=0;i--) {
    await ui.click('detail_filter_delete',i);
    await ui.wait('detail_filter_rows',i);
  }
  let index = 0;
  for (const [i,group] of filter.groups.entries()) {
    if (i) {
      await ui.click('detail_filter_or');
      await ui.wait('detail_filter_rows',++index);
    }
    for (const row of group) {
      await ui.click('detail_filter_add');
      await ui.wait('detail_filter_rows',index+1);
      await ui.wait('detail_filter_condition',{index,row});
      if (row.values || Object.hasOwn(row,'lower')) {
        await ui.click('detail_filter_picker');
        if (row.values) {
          const clear = await ui.wait('detail_list_clear',{});
          if (clear.point) await ui.mouse(clear.point);
          for (const value of row.values) {
            const choice = await ui.wait('detail_list_choose',{value});
            if (choice.point) await ui.mouse(choice.point);
            if (choice.add) {
              await ui.wait('detail_list_enter',{value});
              await page.keyboard.press('Enter');
            }
            await ui.wait('detail_list_selected',{value});
          }
          await ui.wait('detail_list_exact',row.values);
        } else await ui.wait('detail_interval',row);
        await ui.click('detail_apply_nested');
        await ui.wait('detail_nested_closed');
        await ui.wait('detail_filter_commit',{index,row});
      }
      index++;
    }
  }
  const edited = await ui.wait('detail_filter_state');
  if (edited.enabled !== filter.enabled) await ui.click('detail_filter_enable');
  await ui.wait('detail_filter_matches',filter);
  if (cancel) await close();
  else {
    if (!filter.groups.length && (await ui.wait('detail_filter_apply_state')).disabled) {
      await close();
      return {refusal:'DUPLICATES_FILTER_UNCONFIRMED'};
    }
    await ui.mutate('detail_apply_filter');
    await ui.wait('detail_dialog_closed');
    await ui.wait('detail_rows_ready');
  }
  await ui.click('detail_button','btnDataGridFilter');
  const persisted = await ui.wait('detail_filter_state',{saved:true});
  await ui.wait('detail_filter_matches',cancel ? before : filter);
  await close();
  return {enabled:persisted.enabled,groups:persisted.groups};
}
