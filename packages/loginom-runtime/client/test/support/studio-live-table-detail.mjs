import {runMatrix} from './studio-live.mjs';

// Upload this fixture to the isolated attempt directory and keep it there through cold reopen.
// Import with UTF-8, header row, comma, decimal point, double quote and '?' as the null marker.
export const tableDetailCsv=[
  'ID,City,Amount',
  '1,Alpha,1.25',
  '2,<b>tag</b>,2.5',
  '3,?,3.75',
  '4,"",4.25',
  '5,'+'x'.repeat(580)+',5.5',
  '',
].join('\n');

export function tableDetailImport(state,{destination,...source}) {
  return {
    operation_id:'detail-native-source',contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,target:{kind:'new',type:'imports.text',label:'Detail source',position:{x:240,y:160}},
    mode:'delimited',inputs:[],mappings:[],finish:'execute',read:{ports:[0],sample_rows:5,require_exact_numbers:false},
    budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    parameters:{source,settings:{
      source:{source_path:destination,encoding:'UTF-8 (65001)',rows_to_skip:0,first_line_as_title:true},
      format:{delimiter:',',decimal_separator:'.',null_marker:'?',text_qualifier:'"'},
      columns:[
        {name:'ID',label:'ID',type:'integer',data_kind:'Дискретный',used:true},
        {name:'City',label:'City',type:'string',data_kind:'Дискретный',used:true},
        {name:'Amount',label:'Amount',type:'real',data_kind:'Непрерывный',used:true},
      ],
    }},
  };
}

export function tableDetailCases(node_id,{view_guid,reopened=false}={}) {
  const target={node_id,output_port:'Output_Data-0',...(view_guid?{view_guid}:{})};
  const action=(id,action,patch={},expected={})=>({
    id:'detail-'+id,tool:'dock_visualizer_table_detail',args:{...target,action,...patch},
    expected:{package_saved:false,...expected},
  });
  const refuse=(id,op,patch,code)=>({...action(id,op,patch),status:'NOT_APPLIED',code,expected:{}});
  const table=(id,action,patch,expected)=>({
    id:'detail-'+id,tool:'dock_visualizer_table',args:{...target,action,...patch},expected:{package_saved:false,...expected},
  });
  const copy=(id,column,row,surface,expected)=>action(id,'copy_cell',{column,row,surface},expected);
  return [
    ...(reopened?[]:[table('create-card','read',{create_if_missing:true,max_rows:0},{created:true})]),
    action('read','read',{}, {row_count:5}),
    action('open-both','configure',{open:true,show_labels:true,show_names:true,return_to_scenario:false},
      {open:true,show_labels:true,show_names:true}),
    action('names','configure',{show_labels:false},{show_labels:false,show_names:true}),
    refuse('neither','configure',{show_labels:false,show_names:false},'TABLE_DETAIL_INVALID'),
    action('labels','configure',{show_labels:true,show_names:false},{show_labels:true,show_names:false}),
    action('move-up','configure',{move_field:{column:'City',direction:'up'}},{field_order:['City','ID','Amount'],moved:true}),
    action('boundary','configure',{move_field:{column:'City',direction:'up'}},{field_order:['City','ID','Amount'],moved:false}),
    action('move-down','configure',{move_field:{column:'City',direction:'down'}},{field_order:['ID','City','Amount'],moved:true}),
    action('go','go_to_row',{row:2},{selected_row:2,open:true}),
    refuse('out-of-range','go_to_row',{row:6},'TABLE_ROW_OUT_OF_RANGE'),
    copy('grid-tags','City',2,'grid',{display_text:'<b>tag</b>',copied_text:'<b>tag</b>',is_null:false}),
    copy('panel-alpha','City',1,'detail',{display_text:'Alpha',copied_text:'Alpha',is_null:false}),
    copy('panel-null','City',3,'detail',{copied_text:'',is_null:true}),
    copy('grid-empty','City',4,'grid',{display_text:'',copied_text:'',is_null:false}),
    copy('grid-long','City',5,'grid',{copied_text:'x'.repeat(512),value_truncated:true}),
    {id:'detail-format',tool:'dock_visualizer_table_layout',
      args:{...target,action:'format',format:{columns:[{column:'Amount',decimals:0}]}},expected:{package_saved:false}},
    copy('formatted','Amount',1,'grid',{copied_text:'1',is_null:false}),
    table('zero-filter','filter',{filter:{groups:[[{field:'ID',operator:'>',value:100}]]}},
      {paging:{row_count:0},returned_to_scenario:true}),
    action('zero-read','read',{}, {open:true,row_count:0,selected_row:null,returned_to_scenario:true}),
    refuse('empty','go_to_row',{row:1},'TABLE_EMPTY'),
    table('clear-filter','filter',{filter:{clear:true,enabled:false}},
      {paging:{row_count:5},filter:{enabled:false,condition_count:0},returned_to_scenario:true}),
    action('close','configure',{open:false},{open:false}),
  ];
}

// The caller owns preparation, the optional checkpoint, cold reopening and cleanup.
// After reopening, execute the existing native Import and pass reopened:true.
export function runLiveTableDetail(runtime,state,source,options) {
  return runMatrix(runtime,state,tableDetailCases(source.node_id,options));
}
