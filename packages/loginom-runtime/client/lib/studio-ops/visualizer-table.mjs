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
const selected={oneOf:[nil,shape({row_index:count,column:str,value:cell,value_truncated:bool})]};
const output=shape({
  ...identity,port_guid:view_guid,view_guid,created:bool,returned_to_scenario:bool,package_saved:{const:false},
  fields:array(shape({name:str,label:str,data_type:count})),fields_total:count,fields_truncated:bool,
  paging:shape({page,page_count:page,page_size:page,row_count:count,row_offset:count}),
  sort:shape({keys:sortKeys(),locale_aware:bool,buffer_whole:bool}),
  filter:shape({enabled:bool,condition_count:count,groups:conditions()}),
  table:shape({
    columns:array(shape({name:str,label:str}),{maxItems:20}),rows:array(array(cell,{maxItems:20}),{maxItems:50}),
    column_count:count,row_count:count,rows_truncated:bool,columns_truncated:bool,
  }),
  selected_cell:selected,
  search:shape({...search,column:{oneOf:[name,nil]},matched:bool,visible_match_count:count,selected_cell:selected}),
},[...Object.keys(identity),'port_guid','view_guid','created','returned_to_scenario','package_saved',
  'fields','fields_total','fields_truncated','paging','sort','filter','table','selected_cell']);

const codes=[
  'SCENARIO_REQUIRED','VARIABLE_PORT','TREE_PORT','INACTIVE','CARD_NOT_FOUND','CARD_REQUIRED',
  'FIELD_UNAVAILABLE','PAGE_OUT_OF_RANGE','PREFLIGHT',
];
const tableCodes=['SORT_CASE_UNSUPPORTED','FILTER_OPERATOR_UNSUPPORTED','FILTER_VALUE_INVALID','SEARCH_COLUMN_REQUIRED','RESULT_UNCONFIRMED'];
const fnArgs=[surface,sameFilterGroups,makeStudioReceipt,boundTableReceipt];
export const visualizerTableOp={
  tool:{
    name:'dock_visualizer_table',
    description:[
      'Table on an active prepared tabular node output. Required: operation_id, document_id, workflow_id, node_id, output_port, action (read/sort/filter/search).',
      'view_guid selects an existing card. create_if_missing defaults true except read; return_to_scenario=true. page is 1-based (current by default), max_rows=20 (0..50), max_columns=10 (1..20).',
      'sort:{keys:[{column,direction:asc/desc,case_sensitive=false}] (0..9),clear=false,locale_aware,buffer_whole}. Omitted settings persist (new cards: locale on, buffer off). clear or [] resets keys.',
      'filter:{groups:[[ {field,operator,value,lower,upper,values,case_sensitive=false,load_unique_values=false} ]],clear=false,enabled}. AND within groups, OR across. field="" means row number. groups replaces and enables by default; clear empties and disables by default; enabled alone toggles. Empty values invalid.',
      'Operators: '+opNames.join(',')+'.',
      'search:{query (1..256),match:substring (default)/starts_with/whole,scope:by_rows (default)/by_columns/in_column,column,case_sensitive=false,step:first (default)/next}. in_column requires column.',
      'selected_cell.value_truncated is true when the receipt budget shortens the selected cell value.',
      'VISUALIZER_ refusals: '+codes.join(',')+'. TABLE_ refusals: '+tableCodes.join(',')+'. Inspect the original operation if unconfirmed. No package Save.',
    ].join(' '),
    inputSchema:shape({
      operation_id,...identity,action:{enum:['read','sort','filter','search']},view_guid,create_if_missing:bool,
      return_to_scenario:{...bool,default:true},page,
      max_rows:{...count,maximum:50,default:20},max_columns:{...page,maximum:20,default:10},
      sort:shape({clear:{...bool,default:false},keys:sortKeys(['column','direction']),locale_aware:bool,buffer_whole:bool},[]),
      filter:shape({clear:{...bool,default:false},enabled:bool,groups:{
        ...conditions({load_unique_values:{...bool,default:false}}),minItems:1,
      }},[]),
      search:shape(search,['query']),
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
    const patches=['sort','filter','search'].filter(key=>Object.hasOwn(request,key));
    if (action==='read'?patches.length:patches.length!==1 || patches[0]!==action)
      throw Error('Provide exactly the settings for the requested Table action.');
    if (sort?.clear && sort.keys?.length) throw Error('Cannot combine clear with nonempty sort keys.');
    if (sort?.keys && new Set(sort.keys.map(key=>key.column)).size!==sort.keys.length)
      throw Error('Sort keys must have distinct columns.');
    if (filter?.clear && filter.groups) throw Error('Cannot combine clear with filter groups.');
    if (filter?.groups && !filter.groups.length) throw Error('Provide nonempty filter groups.');
    for (const group of filter?.groups??[]) {
      if (!group.length) throw Error('Provide nonempty filter groups.');
      for (const row of group) {
        const operator=FILTER_OPERATORS[row.operator];
        const keys=operator?.arity==='list'?['values']:operator?.arity===2?['lower','upper']:operator?.arity===0?[]:['value'];
        if (keys.includes('values') && !row.values?.length) throw Error('Provide nonempty filter values.');
        if (!operator || ['value','lower','upper','values'].some(key=>keys.includes(key)!==Object.hasOwn(row,key)))
          throw Error('Filter operands must match the operator.');
        if (row.load_unique_values && !keys.includes('values')) throw Error('Unique values are only available for list operators.');
      }
    }
    const normalized={create_if_missing:action!=='read',return_to_scenario:true,max_rows:20,max_columns:10,...request};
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
    const keys=q.sort?.clear?[]:q.sort?.keys;
    if (receipt.phase!=='verified' || r.package_saved!==false || Object.keys(identity).some(key=>r[key]!==q[key])
      || q.view_guid && (r.view_guid!==q.view_guid || r.created) || r.created && !q.create_if_missing
      || r.returned_to_scenario!==q.return_to_scenario || q.page!==undefined && q.page!==p.page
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
    if (opened && (result.status!=='SUCCEEDED' || q.return_to_scenario)) await graph();
    if (!await inspect('remember',{result,state}) && result.status==='SUCCEEDED')
      throw Error('Table receipt could not be recorded');
    return result;
  };
  const refuse=code=>finish(outcome(changed?'AMBIGUOUS':'NOT_APPLIED',code));
  if (task.verifyOnly) return inspect('recover');
  try {
    const target=await inspect('target');
    if (!target || target.refusal) return await refuse(target?.refusal??'VISUALIZER_SCENARIO_REQUIRED');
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
    if (q.page && q.action!=='filter' && q.page>before.page_count) return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE');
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
      if (JSON.stringify(targetSort)!==JSON.stringify(before.sort)) {
        if (JSON.stringify(targetSort.keys)!==JSON.stringify(before.sort.keys)) {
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
    if (q.action==='filter') {
      const valid=await wait('validate_filter');
      if (valid.refusal) {
        await click('cancel_filter');
        return await refuse(valid.refusal);
      }
      const groups=q.filter.clear?[]:q.filter.groups??initial.groups;
      const expectedFilter={enabled:q.filter.enabled??(q.filter.groups?true:q.filter.clear?false:initial.enabled),groups};
      if (expectedFilter.enabled && !groups.length) {
        await click('cancel_filter');
        return await refuse('TABLE_FILTER_VALUE_INVALID');
      }
      if (!groupsMatch(initial.groups,groups,initial.fields)) {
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
          for (const row of group) {
            await click('filter_add');
            await wait('filter_condition',{index,row});
            if (['between','not_between','in','not_in'].includes(row.operator)) {
              await click('filter_picker');
              if (row.values) {
                const load=row.load_unique_values?await wait('list_load'):null;
                if (load?.point) await mouse(load.point);
                const clear=await wait('list_clear',{requireValues:Boolean(load?.point && before.row_count>0)});
                if (clear.point) await mouse(clear.point);
                for (const value of row.values) {
                  const choice=await wait('list_choose',{value});
                  if (choice.point) await mouse(choice.point);
                  if (choice.add) {
                    await wait('list_enter',{value});
                    await page.keyboard.press('Enter');
                  }
                  await wait('list_selected',{value});
                }
                await wait('list_exact',row.values);
              } else {
                await wait('interval',row);
              }
              await click('apply_nested');
              await wait('nested_closed');
              await wait('filter_commit',{index,row});
            }
            index++;
          }
        }
      }
      const edited=await wait('filter_state');
      if (edited.enabled!==expectedFilter.enabled) await click('filter_enable');
      await wait('filter_matches',expectedFilter);
      if (initial.enabled!==expectedFilter.enabled || !groupsMatch(initial.groups,groups,initial.fields)) {
        await click('apply_filter',null,true);
        await wait('grid');
        await click('open_filter');
        await wait('filter_matches',expectedFilter);
      }
    }
    const filter=await wait('filter_state',{saved:true});
    await click('cancel_filter');
    const current=await wait('grid');
    if (q.page && q.page>current.page_count) return await refuse('VISUALIZER_PAGE_OUT_OF_RANGE');
    if (q.page && q.page!==current.page) {
      await wait('change_page',q.page);
      await wait('page_ready',q.page);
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
      port_guid:port,view_guid:view,created,returned_to_scenario:q.return_to_scenario,...sample,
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
