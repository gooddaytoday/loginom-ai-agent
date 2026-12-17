import assert from 'node:assert/strict';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createJavascriptCodeNodeSupport} from '../../lib/javascript-code-node.mjs';
import {createRedactor} from '../../lib/redact.mjs';
import {runLive} from './studio-live.mjs';

// Run via run-cli-attempt.sh with the isolated Studio 7.4.2 configuration.
async function seed({page,state,execute}) {
  const targetBuild='7.4.2', targetOrigin=new URL(page.url()).origin, redactor=createRedactor();
  const runtime=createActionRuntime({
    targetBuild,targetOrigin,redactor,allowCandidate:true,
    pinned:{actions:new Map(),selectors:new Map()},execute,onRecord:async event=>event,
    ...createJavascriptCodeNodeSupport({targetBuild,targetOrigin,redactor}),
  });
  const result=await runtime.runNodeApply({
    operation_id:'table-smoke-source',contract_revision:'1.0.0',document_id:state.document_id,
    workflow_ref:state.workflow_ref,target:{kind:'new',type:'programming.javascript',position:{x:240,y:160}},
    mode:'script',inputs:[],mappings:[],finish:'execute',read:{ports:[0],sample_rows:5,require_exact_numbers:false},
    budgets:{configure_ms:180000,execute_ms:60000,total_ms:300000},
    parameters:{
      schema_mode:'code',input_state:'unconnected',
      source_text:`import {OutputTable,DataType} from "builtIn/Data";
OutputTable.AssignColumns([
  {Name:"ID",DataType:DataType.Integer},{Name:"City",DataType:DataType.String},
  {Name:"Amount",DataType:DataType.Float}
]);
for (const [id,city,amount] of [[1,"Alpha",1.25],[2,"alpha",2.5],[3,"Alpha",3.75],[4,"",5],[5,null,6]]) {
  OutputTable.Append();
  OutputTable.Set("ID",id);
  OutputTable.Set("City",city);
  OutputTable.Set("Amount",amount);
}`,
    },
  });
  assert.equal(result.status,'SUCCEEDED',result.error?.code);
  return result.output.node.node_id;
}

export function tableCases(node_id) {
  const tool='dock_visualizer_table', output_port='Output_Data-0';
  const step=(id,action,patch,expected)=>({
    id,tool,args:{node_id,output_port,action,...patch},expected:{package_saved:false,...expected},
  });
  const keys=[{column:'City',direction:'asc',case_sensitive:true},{column:'ID',direction:'desc',case_sensitive:false}];
  const groups=[[{field:'City',operator:'in',values:['Alpha',''],case_sensitive:true}],
    [{field:'Amount',operator:'between',lower:2.5,upper:2.5}]];
  const rowNumber=[[{field:'',operator:'<',value:4}]];
  const listFilter=value=>({groups:[[{field:'City',operator:'in',values:[value],load_unique_values:true}]]});
  const search={scope:'in_column',column:'City',match:'whole',case_sensitive:true};
  return [
    step('table-sort','sort',{sort:{keys}},{created:true,sort:{keys}}),
    step('table-sort-again','sort',{sort:{keys}},{created:false,sort:{keys}}),
    step('table-filter','filter',{filter:{groups:[[{
      ...groups[0][0],load_unique_values:true,
    }],groups[1]]}},{paging:{row_count:4},filter:{enabled:true,condition_count:2}}),
    step('table-disable','filter',{filter:{enabled:false}},{filter:{enabled:false,condition_count:2}}),
    step('table-reenable','filter',{filter:{enabled:true}},{filter:{enabled:true,condition_count:2}}),
    step('table-empty','filter',{filter:{groups:[[{field:'ID',operator:'>',value:100}]]}},
      {paging:{page:1,page_count:1,row_count:0},table:{rows:[]}}),
    step('table-row-number','filter',{filter:{groups:rowNumber},return_to_scenario:false},
      {paging:{row_count:3},filter:{groups:rowNumber}}),
    step('table-list-empty-text','filter',{filter:listFilter(''),return_to_scenario:false},
      {paging:{row_count:1},filter:{groups:[[{field:'City',operator:'in',values:['']}]]}}),
    step('table-list-null','filter',{filter:listFilter(null)},
      {paging:{row_count:0},filter:{groups:[[{field:'City',operator:'in',values:[null]}]]}}),
    step('table-clear','filter',{filter:{clear:true,enabled:false}},
      {paging:{row_count:5},filter:{enabled:false,condition_count:0,groups:[]}}),
    step('table-search-lowercase','search',{search:{...search,query:'alpha'},return_to_scenario:false},
      {returned_to_scenario:false,search:{matched:true,selected_cell:{column:'City',value:'alpha'}}}),
    step('table-first','search',{search:{...search,query:'Alpha'},return_to_scenario:false},
      {returned_to_scenario:false,search:{matched:true,selected_cell:{column:'City',value:'Alpha'}}}),
    step('table-next','search',{search:{...search,query:'Alpha',step:'next'}},
      {returned_to_scenario:true,search:{matched:true,selected_cell:{column:'City',value:'Alpha'}}}),
    step('table-no-match','search',{search:{query:'missing'}},{search:{matched:false,selected_cell:null}}),
    step('table-clear-sort','sort',{sort:{clear:true}},{sort:{keys:[]}}),
    step('table-read','read',{page:1,max_rows:0},{paging:{page:1,row_count:5},table:{rows:[],rows_truncated:true}}),
  ];
}

if (import.meta.main) {
  runLive(async context=>context.run(tableCases(await seed(context)))).then(report=>{
    console.log(JSON.stringify(report));
  }).catch(error=>{
    console.error('Studio Table smoke failed',error.name);
    process.exitCode=1;
  });
}
