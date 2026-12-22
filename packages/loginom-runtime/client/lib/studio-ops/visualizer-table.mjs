import {
  makeStudioBrowserCode, makeStudioReceipt, makeStudioVerifyCode, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';
import {previewWireSize, USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';
import {FILTER_OPERATORS} from '../filter-parameters.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';
import {tableSurface} from './visualizer-table-browser.mjs';
import {tableFilter, sameFilterGroups, boundTableReceipt} from './visualizer-table-helpers.mjs';
const actionKey='visualizer.table';
const uncertain='TABLE_RESULT_UNCONFIRMED';
const budget=USER_PREVIEW_WIRE_BUDGET-1000;
const surface=`(rt,state)=>(${tableSurface})(rt,state,(${tableFilter})(),${sameFilterGroups})`;
const {operation_id,document_id,workflow_id,node_id,output_port,view_guid}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port};
const shape=studioObjectSchema;
const str={type:'string'}, bool={type:'boolean'}, nil={const:null};
const name={...str,minLength:1,maxLength:200};
const count={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const page={...count,minimum:1};
const pageAction={enum:['first','prev','next','last']};
const array=(items,limits={})=>({type:'array',items,...limits});
const scalar={oneOf:[str,{type:'number'},bool,nil]};
const cell={oneOf:[str,nil]};
const sortKey={column:name,direction:{enum:['asc','desc']},case_sensitive:{...bool,default:false}};
const sortKeys=(required)=>array(shape(sortKey,required),{maxItems:9});
const opNames=Object.keys(FILTER_OPERATORS);
const condition={
  field:{...str,maxLength:200},operator:{enum:opNames},value:scalar,lower:scalar,upper:scalar,
  values:array(scalar,{minItems:1}),case_sensitive:{...bool,default:false},
};
const conditions=(extra={})=>array(array(shape({...condition,...extra},['field','operator']),{minItems:1}));
const search={
  query:{...str,minLength:1,maxLength:256},
  match:{enum:['substring','starts_with','whole'],default:'substring'},
  scope:{enum:['by_rows','by_columns','in_column'],default:'by_rows'},
  column:name,case_sensitive:{...bool,default:false},step:{enum:['first','next'],default:'first'},
};
const uniqueValues={
  // Accept the row-number sentinel so preflight can report FIELD_UNAVAILABLE.
  field:{oneOf:[name,{const:''}]},search:{...str,maxLength:256},max_values:{...count,maximum:200,default:50},
};
const selected={oneOf:[nil,shape({row_index:count,column:str,value:cell,value_truncated:bool})]};
const output=shape({
  ...identity,port_guid:view_guid,view_guid,created:bool,returned_to_scenario:bool,package_saved:{const:false},
  data_ready:bool,fields:array(shape({name:str,label:str,data_type:count})),fields_total:count,fields_truncated:bool,
  paging:shape({page,page_count:page,page_size:page,row_count:count,row_offset:count,
    navigator_visible:bool,can_first:bool,can_prev:bool,can_next:bool,can_last:bool}),
  sort:shape({keys:sortKeys(),locale_aware:bool,buffer_whole:bool}),
  filter:shape({enabled:bool,condition_count:count,groups:conditions()}),
  table:shape({
    columns:array(shape({name:str,label:str}),{maxItems:20}),rows:array(array(cell,{maxItems:20}),{maxItems:50}),
    column_count:count,row_count:count,rows_truncated:bool,columns_truncated:bool,
  }),
  selected_cell:selected,
  search:shape({...search,column:{oneOf:[name,nil]},matched:bool,visible_match_count:count,selected_cell:selected}),
  unique_values:shape({field:name,available:bool,search:{oneOf:[uniqueValues.search,nil]},
    total_count:count,filtered_count:count,limit_reached:bool,values:array(scalar,{maxItems:200}),values_truncated:bool}),
},[...Object.keys(identity),'port_guid','view_guid','created','returned_to_scenario','package_saved',
  'data_ready','fields','fields_total','fields_truncated','paging','sort','filter','table','selected_cell']);

const codes=[
  'SCENARIO_REQUIRED','VARIABLE_PORT','TREE_PORT','INACTIVE','CARD_NOT_FOUND','CARD_REQUIRED',
  'FIELD_UNAVAILABLE','PAGE_OUT_OF_RANGE','PREFLIGHT',
];
const tableCodes=['SORT_CASE_UNSUPPORTED','FILTER_OPERATOR_UNSUPPORTED','FILTER_VALUE_INVALID','SEARCH_COLUMN_REQUIRED','DATA_NOT_READY','RESULT_UNCONFIRMED'];
const fnArgs=[surface,sameFilterGroups,makeStudioReceipt,boundTableReceipt];
export const visualizerTableOp={
  tool:{
    name:'dock_visualizer_table',
    description:[
      'Table on an active prepared tabular node output. Required: operation_id, document_id, workflow_id, node_id, output_port, action (read/sort/filter/search/unique_values).',
      'view_guid selects an existing card. create_if_missing defaults true for sort/filter/search; return_to_scenario=true. page is 1-based (current by default) and exclusive with page_action (first/prev/next/last), max_rows=20 (0..50), max_columns=10 (1..20).',
      'sort:{keys:[{column,direction:asc/desc,case_sensitive=false}] (0..9),clear=false,locale_aware,buffer_whole}. Omitted settings persist (new cards: locale on, buffer off). clear or [] resets keys.',
      'filter:{groups:[[ {field,operator,value,lower,upper,values,case_sensitive=false,load_unique_values=false,selection_mode:exact/invert/all} ]],clear=false,enabled}. AND within groups, OR across. field="" means row number. groups replaces and enables by default; clear empties and disables by default; enabled alone toggles. exact requires nonempty values, invert excludes values, all forbids values. invert/all require load_unique_values:true.',
      'Operators: '+opNames.join(',')+'.',
      'search:{query (1..256),match:substring (default)/starts_with/whole,scope:by_rows (default)/by_columns/in_column,column,case_sensitive=false,step:first (default)/next}. in_column requires column.',
      'unique_values:{field,search (0..256),max_values=50 (0..200)} inspects the native filter list on an existing card and cancels both dialogs.',
      'selected_cell.value_truncated is true when the receipt budget shortens the selected cell value.',
      'VISUALIZER_ refusals: '+codes.join(',')+'. TABLE_ refusals: '+tableCodes.join(',')+'. Inspect the original operation if unconfirmed. No package Save.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:['read','sort','filter','search','unique_values']},view_guid,create_if_missing:bool,
      return_to_scenario:{...bool,default:true},page,page_action:pageAction,
      max_rows:{...count,maximum:50,default:20},max_columns:{...page,maximum:20,default:10},
      sort:shape({clear:{...bool,default:false},keys:sortKeys(['column','direction']),locale_aware:bool,buffer_whole:bool},[]),
      filter:shape({clear:{...bool,default:false},enabled:bool,groups:{
        ...conditions({load_unique_values:{...bool,default:false},values:array(scalar),
          selection_mode:{enum:['exact','invert','all'],default:'exact'}}),minItems:1,
      }},[]),
      search:shape(search,['query']),
      unique_values:shape(uniqueValues,['field']),
    },['operation_id',...Object.keys(identity),'action']),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:120_000,output_schema:output},
  enabled:({userProfile})=>Boolean(userProfile),
  connectionGuard:'in-receipt',
  uncertainCode:uncertain,
  inspectInstruction:'Inspect the original Table operation before repeating any change.',
  prepare(request,context) {
    const {action,sort,filter}=request;
    const patches=['sort','filter','search','unique_values'].filter(key=>Object.hasOwn(request,key));
    if (action==='read'?patches.length:patches.length!==1 || patches[0]!==action)
      throw Error('Provide exactly the settings for the requested Table action.');
    if (action==='unique_values' && request.create_if_missing) throw Error('Unique values require an existing Table card.');
    if (request.page!==undefined && request.page_action!==undefined) throw Error('Use either page or page_action.');
    if (sort?.clear && sort.keys?.length) throw Error('Cannot combine clear with nonempty sort keys.');
    if (sort?.keys && new Set(sort.keys.map(key=>key.column)).size!==sort.keys.length)
      throw Error('Sort keys must have distinct columns.');
    if (filter?.clear && filter.groups) throw Error('Cannot combine clear with filter groups.');
    if (filter?.groups && !filter.groups.length) throw Error('Provide nonempty filter groups.');
    for (const group of filter?.groups??[]) {
      if (!group.length) throw Error('Provide nonempty filter groups.');
      for (const row of group) {
        const operator=FILTER_OPERATORS[row.operator];
        const list=operator?.arity==='list', mode=row.selection_mode??'exact';
        if (!list && row.selection_mode!==undefined) throw Error('selection_mode requires a list operator.');
        if (list && mode==='exact' && !row.values?.length) throw Error('Provide nonempty filter values.');
        if (list && mode!=='exact' && row.load_unique_values!==true)
          throw Error('invert and all require load_unique_values:true.');
        const keys=list?(mode==='exact' || mode==='invert' && Object.hasOwn(row,'values')?['values']:[])
          :operator?.arity===2?['lower','upper']:operator?.arity===0?[]:['value'];
        if (!operator || ['value','lower','upper','values'].some(key=>keys.includes(key)!==Object.hasOwn(row,key)))
          throw Error('Filter operands and values must match the operator and selection_mode.');
        if (row.load_unique_values && !list) throw Error('Unique values are only available for list operators.');
      }
    }
    const normalized={create_if_missing:['sort','filter','search'].includes(action),
      return_to_scenario:true,max_rows:20,max_columns:10,...request};
    if (request.unique_values) normalized.unique_values={max_values:50,...request.unique_values};
    if (request.search) {
      normalized.search={match:'substring',scope:'by_rows',case_sensitive:false,step:'first',...request.search};
      if (normalized.search.scope!=='in_column' && normalized.search.column!==undefined)
        throw Error('Search column applies only to in_column.');
    }
    return prepareStudioScenario(normalized,context,{extraTask:{actionKey,uncertain,budget,operators:FILTER_OPERATORS}});
  },
  browserCode:task=>makeStudioBrowserCode(runTable,task,...fnArgs),
  verifyCode:task=>makeStudioVerifyCode(runTable,task,...fnArgs),
  validateReceipt({parameters:q},receipt) {
    if (receipt.status!=='SUCCEEDED') return;
    const r=receipt.output, p=r.paging, t=r.table;
    const keys=q.sort?.clear?[]:q.sort?.keys, unique=r.unique_values;
    if (receipt.phase!=='verified' || r.package_saved!==false || Object.keys(identity).some(key=>r[key]!==q[key])
      || q.view_guid && (r.view_guid!==q.view_guid || r.created) || r.created && !q.create_if_missing
      || r.returned_to_scenario!==q.return_to_scenario || q.page!==undefined && q.page!==p.page
      || !r.data_ready && (p.row_count!==0 || p.page!==1 || p.navigator_visible || r.selected_cell!==null
        || q.page_action || q.search || q.unique_values)
      || p.page_count===1 && p.navigator_visible
      || p.can_first!==(p.navigator_visible && p.page>1) || p.can_prev!==p.can_first
      || p.can_last!==(p.navigator_visible && p.page<p.page_count) || p.can_next!==p.can_last
      || q.page_action==='first' && p.page!==1
      || q.page_action==='last' && p.page!==p.page_count
      || p.page>p.page_count || p.page_count!==Math.max(1,Math.ceil(p.row_count/p.page_size))
      || p.row_offset!==(p.page-1)*p.page_size || t.row_count!==p.row_count
      || r.fields.length>r.fields_total || r.fields_truncated!==(r.fields.length<r.fields_total)
      || t.columns.length>Math.min(t.column_count,q.max_columns) || t.columns_truncated!==(t.columns.length<t.column_count)
      || t.rows.length>Math.min(q.max_rows,p.page_size,Math.max(0,p.row_count-p.row_offset))
      || !t.rows_truncated && t.rows.length<Math.min(p.page_size,Math.max(0,p.row_count-p.row_offset))
      || t.rows.some(row=>row.length!==t.columns.length)
      || keys && JSON.stringify(r.sort.keys)!==JSON.stringify(keys.map(({column,direction,case_sensitive=false})=>({column,direction,case_sensitive})))
      || ['locale_aware','buffer_whole'].some(key=>q.sort?.[key]!==undefined && q.sort[key]!==r.sort[key])
      || q.filter?.clear && r.filter.condition_count!==0
      || (q.filter?.enabled??(q.filter?.groups?true:q.filter?.clear?false:r.filter.enabled))!==r.filter.enabled
      || r.filter.groups.flat().length>r.filter.condition_count
      || q.filter?.groups && (q.filter.groups.flat().length!==r.filter.condition_count
        || !sameFilterGroups(r.filter.groups,q.filter.groups,r.fields,true))
      || Boolean(unique)!==(q.action==='unique_values')
      || unique && (!r.data_ready || receipt.effect_possible || unique.field!==q.unique_values.field
        || unique.search!==(q.unique_values.search??null) || unique.total_count>10000
        || unique.filtered_count>unique.total_count || !unique.search && unique.filtered_count!==unique.total_count
        || unique.values.length>Math.min(unique.filtered_count,q.unique_values.max_values)
        || unique.values_truncated!==(unique.values.length<unique.filtered_count)
        || !unique.available && (unique.total_count!==0 || unique.limit_reached))
      || Boolean(r.search)!==(q.action==='search')
      || r.search && (Object.entries(q.search).some(([key,value])=>r.search[key]!==value)
        || r.search.column!==(q.search.column??null)
        || r.search.matched!==(r.search.selected_cell!==null)
        || r.search.matched && q.search.column && r.search.selected_cell?.column!==q.search.column
        || JSON.stringify(r.search.selected_cell)!==JSON.stringify(r.selected_cell))
      || previewWireSize(receipt)+Buffer.byteLength(JSON.stringify(receipt))>budget)
      throw Error('Table receipt differs from the admitted request or exceeds its preview bounds');
  },
};
async function runTable(page,task,runtime,poll,evaluate,surface,groupsMatch,receipt,bound) {
  const q=task.parameters;
  let port, view, opened=false, changed=false, created=false, returned=false, owned=false, stage='scenario';
  const inspect=(step,arg)=>{
    stage=step;
    return evaluate(page,task,runtime,surface,{task,step,arg,port,view});
  };
  const wait=(step,arg,cleanup=false)=>poll(page,task.deadline-(cleanup?0:5000),()=>inspect(step,arg),{label:step});
  const mouse=point=>page.mouse.click(point.x,point.y,point.clickCount?{clickCount:point.clickCount}:undefined);
  const click=async(step,arg,mutation=false)=>{
    const point=await wait(step,arg);
    changed ||= mutation;
    await mouse(point);
  };
  const loadList=async(requireValues)=>{
    const load=await wait('list_load');
    if (!load.available) return null;
    await mouse(load.point);
    const loaded=await wait('list_loaded',{requireValues});
    if (loaded.dismiss) {
      await mouse(loaded.dismiss);
      const ready=await wait('list_loaded',{requireValues,dismissed:true});
      return {...ready,limit_reached:true};
    }
    return {...loaded,limit_reached:false};
  };
  const selectList=async(row,requireValues)=>{
    const mode=row.selection_mode??'exact';
    const loaded=row.load_unique_values?await loadList(requireValues):null;
    if (mode!=='exact' && !loaded?.count) return null;
    let marked=0;
    if (mode!=='all') {
      const clear=await wait('list_clear');
      if (clear.point) await mouse(clear.point);
      await wait('list_exact',[]);
      for (const value of row.values??[]) {
        const choice=await wait('list_choose',{value,onlyLoaded:mode==='invert'});
        if (choice.missing) continue;
        if (choice.point) await mouse(choice.point);
        if (choice.add) {
          await wait('list_enter',{value});
          await page.keyboard.press('Enter');
        }
        await wait('list_selected',{value});
        marked++;
      }
    }
    if (mode==='exact') {
      await wait('list_exact',row.values);
      return row.values;
    }
    await click('list_bulk',mode);
    const values=await wait('list_checked');
    return values.length && values.length===loaded.count-marked?values:null;
  };
  const outcome=(status,code=null,output={},cleanupComplete=true)=>receipt(task,{
    status,code,output,cleanupComplete,actionKey:task.actionKey,effectPossible:changed,
    message:code?code+' (stage='+stage+')':null,
  });
  const graph=async()=>{
    if (!await inspect('stable_graph')) await mouse(await wait('breadcrumb',null,true));
    await wait('stable_graph',null,true);
    returned=true;
  };
  const finish=async(result,state)=>{
    const succeeded=result.status==='SUCCEEDED';
    const keepOpen=q.return_to_scenario===false && result.status==='NOT_APPLIED' && result.effect_possible===false
      && result.error?.code==='VISUALIZER_PAGE_OUT_OF_RANGE' && state?.data_ready===true;
    if (opened && !keepOpen && (!succeeded || q.return_to_scenario)) await graph();
    const needsProof=keepOpen || succeeded;
    if (!await inspect('remember',{result,state:needsProof?state:undefined}) && needsProof)
      throw Error('Table receipt could not be recorded');
    return result;
  };
  const refuse=(code,grid)=>finish(outcome(changed?'AMBIGUOUS':'NOT_APPLIED',code),grid && {
    port,view,page:grid.page,page_count:grid.page_count,data_ready:grid.data_ready,
  });
  if (task.verifyOnly) return inspect('recover');
  try {
    const findTarget=()=>poll(page,Math.min(task.deadline-5000,Date.now()+5000),
      ()=>inspect('target'),{label:'Table target'}).catch(error=>{
      if (error.message==='Timed out waiting for Table target') return null;
      throw error;
    });
    let target=await findTarget();
    if (target?.return_to_graph) {
      opened=true;
      await graph();
      opened=false;
      returned=false;
      target=await findTarget();
    }
    if (!target || target.return_to_graph || target.refusal)
      return await refuse(target?.refusal??'VISUALIZER_SCENARIO_REQUIRED');
    ({port,view}=target);
    if (!view) {
      const position=await wait('select_node');
      if (position.hover) await page.mouse.move(position.hover.x,position.hover.y);
      if (position.point) await mouse(position.point);
      const launch=await wait('launch');
      opened=true;
      await mouse(launch);
      const inventory=await wait('inventory');
      view=q.view_guid??inventory.matches[0];
      if (q.view_guid && !inventory.matches.includes(view)) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      if (!q.view_guid && inventory.matches.length>1) return await refuse('VISUALIZER_CARD_REQUIRED');
      if (!view && !q.create_if_missing) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      if (!view) {
        const preflight=await inspect('source');
        if (preflight?.refusal) return await refuse(preflight.refusal);
        await click('vendor');
        await click('add_card',inventory.all,true);
        view=await wait('new_card',inventory.all);
        created=true;
      }
      await click('card');
    }
    opened=true;
    const before=await wait('grid');
    if (!before.data_ready && (q.search || q.unique_values || q.page>1 || q.page_action))
      return await refuse('TABLE_DATA_NOT_READY');
    if (q.page_action && q.action!=='filter' && !before['can_'+q.page_action])
      return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE',before);
    if (q.page && q.action!=='filter' && q.page>before.page_count)
      return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE',before);
    const invalid=await wait('preflight');
    if (invalid.refusal) return await refuse(invalid.refusal);
    owned=true;
    if (q.action==='sort') {
      await click('open_sort');
      const draft=await wait('sort_draft');
      const valid=await wait('validate_sort');
      if (valid.refusal) {
        await click('cancel_sort');
        return await refuse(valid.refusal);
      }
      const targetSort={
        keys:(q.sort.clear?[]:q.sort.keys?.map(({column,direction,case_sensitive=false})=>({column,direction,case_sensitive})))??before.sort.keys,
        locale_aware:q.sort.locale_aware??before.sort.locale_aware,
        buffer_whole:q.sort.buffer_whole??before.sort.buffer_whole,
      };
      const replaceKeys=JSON.stringify(targetSort.keys)!==JSON.stringify(before.sort.keys)
        || !before.data_ready && q.sort.keys?.length;
      if (replaceKeys || JSON.stringify(targetSort)!==JSON.stringify(before.sort)) {
        if (replaceKeys) {
          for (const key of [...draft.keys].reverse()) await click('sort_delete',key.column);
          for (const key of targetSort.keys) {
            await wait('sort_select',key.column);
            await click('sort_add');
            const row=await wait('sort_row',key.column);
            if (row.direction!==key.direction) await click('sort_direction',key.column);
            if (row.case_sensitive!==key.case_sensitive) await click('sort_case',key.column);
          }
        }
        for (const key of ['locale_aware','buffer_whole'])
          if (targetSort[key]!==draft[key]) await click('sort_flag',key);
        await wait('sort_matches',targetSort);
        await click('apply_sort',null,true);
        await wait('sort_applied',targetSort);
      } else await click('cancel_sort');
    }
    await click('open_filter');
    const initial=await wait('filter_state',{saved:true});
    let unique;
    if (q.unique_values) {
      const {field,search,max_values}=q.unique_values;
      const meta=initial.fields.find(candidate=>candidate.name===field);
      if (!field || !meta) {
        await click('cancel_filter');
        return await refuse('VISUALIZER_FIELD_UNAVAILABLE');
      }
      let loaded=null, sampled={filtered_count:0,values:[]};
      // Studio has no list operators for logical fields (FLAG).
      if (meta.data_type!==1) {
        await click('filter_add');
        await wait('filter_condition',{index:initial.rows,row:{field,operator:'in'}});
        await click('filter_picker');
        loaded=await loadList(before.row_count>0);
        if (loaded && search) await wait('list_search',search);
        if (loaded) sampled=await wait('list_sample',{search,max_values});
        await click('cancel_list');
        await wait('nested_closed');
      }
      unique={field,available:loaded!==null,search:search??null,total_count:loaded?.count??0,
        limit_reached:loaded?.limit_reached??false,...sampled,
        values_truncated:sampled.values.length<sampled.filtered_count};
    }
    if (q.action==='filter') {
      const cancelDraft=async(code,nested=false)=>{
        if (nested) {
          await click('cancel_list');
          await wait('nested_closed');
        }
        await click('cancel_filter');
        return await refuse(code);
      };
      const valid=await wait('validate_filter');
      if (valid.refusal) return await cancelDraft(valid.refusal);
      const groups=q.filter.clear?[]:q.filter.groups??initial.groups;
      const expectedFilter={
        enabled:q.filter.enabled??(q.filter.groups?true:q.filter.clear?false:initial.enabled),
        groups:groups.map(group=>[...group]),
      };
      if (expectedFilter.enabled && !groups.length) return await cancelDraft('TABLE_FILTER_VALUE_INVALID');
      const bulk=groups.some(group=>group.some(row=>row.selection_mode && row.selection_mode!=='exact'));
      const rebuild=bulk || !before.data_ready && Boolean(q.filter.groups);
      if (rebuild || !groupsMatch(initial.groups,groups,initial.fields)) {
        for (let index=initial.rows-1;index>=0;index--) {
          await click('filter_delete',index);
          await wait('filter_rows',index);
        }
        let index=0;
        for (const [groupIndex,group] of groups.entries()) {
          if (groupIndex) {
            await click('filter_or');
            index++;
          }
          for (const [rowIndex,row] of group.entries()) {
            let expectedRow=row;
            await click('filter_add');
            await wait('filter_condition',{index,row});
            if (['between','not_between','in','not_in'].includes(row.operator)) {
              await click('filter_picker');
              if (task.operators[row.operator].arity==='list') {
                const values=await selectList(row,before.row_count>0);
                if (!values) return await cancelDraft('TABLE_FILTER_VALUE_INVALID',true);
                expectedRow={field:row.field,operator:row.operator,case_sensitive:row.case_sensitive,values};
                expectedFilter.groups[groupIndex][rowIndex]=expectedRow;
              } else {
                await wait('interval',row);
              }
              await click('apply_nested');
              await wait('nested_closed');
              await wait('filter_commit',{index,row:expectedRow});
            }
            index++;
          }
        }
      }
      const edited=await wait('filter_state');
      if (edited.enabled!==expectedFilter.enabled) await click('filter_enable');
      await wait('filter_matches',expectedFilter);
      if (rebuild || initial.enabled!==expectedFilter.enabled
        || !groupsMatch(initial.groups,expectedFilter.groups,initial.fields)) {
        await click('apply_filter',null,true);
        await wait('grid');
        await click('open_filter');
        await wait('filter_matches',expectedFilter);
      }
    }
    const filter=unique?initial:await wait('filter_state',{saved:true});
    await click('cancel_filter');
    const current=await wait('grid');
    if (!current.data_ready && (q.page>1 || q.page_action)) return await refuse('TABLE_DATA_NOT_READY');
    if (q.page_action && !current['can_'+q.page_action])
      return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE',current);
    const destination={first:1,prev:current.page-1,next:current.page+1,last:current.page_count}[q.page_action]??q.page;
    if (destination>current.page_count) return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE',current);
    if (destination!==undefined && destination!==current.page) {
      const transition=await wait('change_page',destination);
      if (transition.point) await mouse(transition.point);
      await wait('page_ready',destination);
    }
    let search;
    if (q.action==='search') {
      await wait('search_open');
      const beforeSearch=await wait('search_settings');
      await click('search_submit');
      search=await wait('search_result',beforeSearch);
      if (search.dismiss) {
        await mouse(search.dismiss);
        search={...q.search,column:q.search.column??null,matched:false,visible_match_count:search.visible_match_count};
      }
      const close=await wait('search_close');
      if (close.point) await mouse(close.point);
      await wait('search_closed');
    }
    const sample=await wait('snapshot',{filter,search});
    const result=bound(outcome('SUCCEEDED',null,{
      document_id:q.document_id,workflow_id:q.workflow_id,node_id:q.node_id,output_port:q.output_port,
      port_guid:port,view_guid:view,created,returned_to_scenario:q.return_to_scenario,...sample,...(unique?{unique_values:unique}:{}),
    }),task.budget);
    return await finish(result,{filter,search});
  } catch {
    const failed=stage;
    let clean=!opened || returned;
    if (!clean) {
      try {
        if (owned) {
          for (let remaining=3;remaining>0;remaining--) {
            const cleanup=await wait('cleanup',null,true);
            if (!cleanup.point) break;
            await mouse(cleanup.point);
          }
        }
        await graph();
        clean=true;
      } catch {}
    }
    stage=failed;
    return outcome(changed || !clean?'AMBIGUOUS':'NOT_APPLIED',changed || !clean?task.uncertain:'VISUALIZER_PREFLIGHT',{},clean);
  }
}
