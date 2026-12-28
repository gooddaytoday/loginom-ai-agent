import {tableToTreeParametersSchema} from './tree-conversion-parameters.mjs';
import {nativeCellSchema,nativeVariableCellSchema,nativePortProperties} from './variant-native-schema.mjs';
import {soapResponseSchema,soapDiagnosticsSchema} from './soap-request-parameters.mjs';
// Public result data, including partial effects. Validation is not an independent
// acceptance audit: a valid schema alone never proves the user's goal complete.
const str={type:'string'},bool={type:'boolean'},integer={type:'integer',minimum:0};
const values=(...enumValues)=>({type:'string',enum:enumValues});
const object=(properties,required=Object.keys(properties),additionalProperties=false)=>({type:'object',properties,required,additionalProperties});
const array=items=>({type:'array',items});
const nullable=schema=>({anyOf:[schema,{type:'null'}]});
const ref=object({document_id:str,workflow_id:str,node_id:str});
const javascriptNativeError=object({kind:values('javascript_wizard'),stage:values('code_next','done'),node:ref,
 source_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},tooltip:{type:'string',maxLength:2048},tooltip_truncated:bool,
 dialog_text:{type:'string',maxLength:2048},dialog_text_truncated:bool,dialog_closed:{type:'boolean',const:true},
 error_class:{anyOf:[object({status:values('unrecognized')}),object({status:values('recognized'),
  name:values('SyntaxError','TypeError','ReferenceError','RangeError','EvalError','URIError','Error')})]},
 location:{anyOf:[object({status:values('unrecognized')}),object({status:values('recognized'),
  line:{type:'integer',minimum:1},column:{type:'integer',minimum:1}})]},
 technical_details:object({text:{type:'string',maxLength:2048},truncated:bool,expanded:{type:'boolean',const:true}})},
 ['kind','stage','node','source_sha256','tooltip','tooltip_truncated','dialog_text','dialog_text_truncated','dialog_closed','error_class','location']);
const error=object({code:str,message:str,cause:object({code:str,message:str}),native:javascriptNativeError},['code','message']);
const phase=values('validate','source','workflow','target','input_mapping','open','configure','node_finish','materialization_start','materialization_execute','output_mapping','finish','execute','read');
const execution={anyOf:[object({status:values('not_requested','pending','completed','cancelled','unknown'),execution_id:nullable(str),stop_verified:bool,waited_ms:integer},['status','execution_id']),
 object({status:values('failed'),execution_id:str,failure_verified:{type:'boolean',const:true},root_id:str,group_id:str,group_record_id:str})]};
const receipt=object({phase,receipt_id:str,status:values('pending','verified','not_requested'),effect_possible:bool});
const legacyCell=object({type:str,is_null:bool,value:{type:['string','number','boolean','null']},decimal:str,
 representation:str,precision:{type:'string',pattern:'^(?!exact_native$)'},display_text:str,timezone:str,non_finite:values('NaN','Infinity','-Infinity')},['type','is_null','precision']);
const cell={anyOf:[legacyCell,nativeCellSchema]};
const column=object({index:integer,name:str,label:str,type:str,header_tid:str,data_kind:str},['index','name','label','type'],true);
const port=object({...nativePortProperties,port:integer,port_guid:str,fresh:bool,freshness_basis:str,execution_id:str,
 table:object({view_guid:str,port_guid:str,table_tid:str}),schema:array(column),row_count:integer,
 sample:{type:'array',items:array(cell),maxItems:100},sample_rows:{type:'integer',minimum:0,maximum:100},sample_complete:bool,
 precision:object({numbers_verified:bool,limitations:array(str),strings:str}),table_schema_id:str,filter_enabled:bool},
 ['port','port_guid','fresh','execution_id','schema','row_count','sample','sample_rows','sample_complete','precision'],true);
const treeSchemaNode=object({index:integer,parent:nullable(integer),path:str,name:str,label:str,type:str,is_container:bool,is_array:bool,children:array(integer)});
const treeInstance=object({cell_type:values('null','integer','real','string','boolean','datetime'),native:{anyOf:nativeCellSchema.anyOf.map(s=>s.properties.native)},index:integer,parent:nullable(integer),schema_index:integer,path:str,type:str,children:array(integer),
 is_null:bool,value:{type:['string','number','boolean','null']},precision:str,representation:str,decimal:str,timezone:str,non_finite:values('NaN','Infinity','-Infinity')},['index','parent','schema_index','path','type']);
const treePort=object({port:integer,port_guid:str,port_kind:values('tree'),fresh:bool,freshness_basis:values('completed_execution_port_source'),execution_id:str,
 tree:object({schema:{...array(treeSchemaNode),minItems:1,maxItems:256},instances:{...array(treeInstance),minItems:1,maxItems:256},
 complete:bool,node_count:{type:'integer',minimum:1,maximum:256},max_depth:{type:'integer',minimum:0,maximum:16},
 limits:object({max_nodes:{const:256},max_depth:{const:16},max_bytes:{const:1048576}})}),sample_complete:bool});
treePort.allOf=[{if:{properties:{sample_complete:{const:true}}},
 then:{properties:{tree:{properties:{complete:{const:true}}}}},
 else:{properties:{tree:{properties:{complete:{const:false}}}}}}];
export const nodeOutputPortSchema=port;
export const nodeTreeOutputPortSchema=treePort;
const fileArtifact=object({artifact_id:str,destination:str,bytes:integer,sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},execution_id:str,verification_id:str,
 freshness_basis:values('explicit_replace_and_completed_native_execution','native_absence_check_and_completed_execution')});
export const nodeVariableOutputSchema=object({port:integer,kind:values('variables'),port_guid:str,fresh:{const:true},source:values('execution','snapshot'),native_source:values('VariablesForm','VariablesEditValuesWizard'),read_id:str,execution_id:nullable(str),complete:{const:true},count:{type:'integer',minimum:0,maximum:128},variables:{...array({anyOf:[object({id:{type:['integer','string']},index:integer,name:str,label:str,type:values('integer','real','boolean','string','datetime'),cell}),object({id:{type:['integer','string']},index:integer,name:str,label:str,type:{const:'variant'},cell:{allOf:[nativeVariableCellSchema,{properties:{type:{const:'variant'}}}]}})]}),maxItems:128},completeness:object({count:integer,store_count:integer,unique_ids:integer,loaded:{const:true}})},undefined,true);
const output=object({status:values('not_refreshed','partial','complete'),evidence_ref:nullable(str),execution_id:nullable(str),variable_ports:array(nodeVariableOutputSchema),ports:array({anyOf:[port,treePort]}),file_artifacts:{...array(fileArtifact),maxItems:1},
 verified:bool,cleanup_complete:bool,effect_possible:bool,no_output_requested:bool,
 javascript_source:object({source_operation_id:str,source_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},
  source_utf8_bytes:{type:'integer',minimum:0,maximum:32768},source_lf_lines:{type:'integer',minimum:1,maximum:1024},
  settings_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},policy:values('javascript-module-v1')})},['status','evidence_ref'],true);
const readbackColumn=object({index:integer,name:str,label:str,type:str,data_kind:str,used:bool});
const readbackMappingField=object({index:integer,name:str,label:str,type:str,data_kind:str,source_name:str});
const boundedFields=items=>({...array(items),maxItems:1000});
const importConfigurationReadback=object({kind:values('text_import'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:3,maxItems:3},values_are:values('observed_ui_values'),
 source:object({source_path:str,connection:str,encoding:str,rows_to_skip:str,first_line_as_title:bool}),
 format:object({delimiter:str,text_qualifier:str,null_marker:str,decimal_separator:str,multiple_delimiters:bool,variant_as_general_type:bool,date_format:str,date_separator:str},['delimiter','text_qualifier','null_marker','decimal_separator']),
 columns:boundedFields(readbackColumn),output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 package_persistence_verified:{type:'boolean',const:false}});
const variablesCalculatorConfigurationReadback=object({kind:values('variables_calculator'),scope:values('observed_before_verified_finish'),node:ref,receipt_ids:{...array(str),minItems:2,maxItems:2},values_are:values('observed_ui_values'),mode:values('expression'),expressions:{...array(object({index:integer,name:str,label:str,type:values('integer','real','string','boolean'),formula:str,description:str,intermediate:bool})),minItems:1,maxItems:32},syntax_validation:values('accepted_by_loginom_next'),package_persistence_verified:{const:false}});
const variablesCalculatorModesConfigurationReadback=object({kind:values('variables_calculator'),scope:values('observed_before_verified_finish'),node:ref,receipt_ids:{type:'array',items:str,minItems:2,maxItems:2},values_are:values('observed_ui_values'),mode:values('expression'),expressions:{type:'array',items:object({index:integer,name:str,label:str,type:values('integer','real','string','boolean','datetime'),formula:str,description:str,intermediate:bool}),minItems:1,maxItems:32},syntax_validation:values('accepted_by_loginom_next'),package_persistence_verified:{const:false}});
const textImportFilesConfigurationReadback=object({...importConfigurationReadback.properties,source:object({...importConfigurationReadback.properties.source.properties,file_info:str,parallel_processing:bool},importConfigurationReadback.properties.source.required)});
const textImportParallelConfigurationReadback=object({...textImportFilesConfigurationReadback.properties,source:object({...textImportFilesConfigurationReadback.properties.source.properties,max_threads:str},[...importConfigurationReadback.properties.source.required,'max_threads'])});
const textImportDetectionConfigurationReadback=object({...textImportParallelConfigurationReadback.properties,
 source:object(textImportParallelConfigurationReadback.properties.source.properties,importConfigurationReadback.properties.source.required),
 format:object({...importConfigurationReadback.properties.format.properties,auto_detect_columns:str,analysis_rows:str},importConfigurationReadback.properties.format.required)});
const textImportTitleConfigurationReadback=object({...importConfigurationReadback.properties,
 source:{anyOf:[importConfigurationReadback.properties.source,textImportFilesConfigurationReadback.properties.source,textImportParallelConfigurationReadback.properties.source]},
 node_title:object({mode:values('automatic','custom'),label:{type:'string',minLength:1,maxLength:240}})});
const calculatorConfigurationReadback=object({kind:values('calculator'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('expression'),
 expressions:{...array(object({index:integer,name:str,label:str,type:str,formula:str,replace:bool,intermediate:bool,cached:bool,description:str})),minItems:1,maxItems:128},
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 input_fields:boundedFields(object({name:str,label:str,type:str})),syntax_validation:values('accepted_by_loginom_next'),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const calculatorSyntaxConfigurationReadback=object({...calculatorConfigurationReadback.properties,syntax:values('expression','javascript')});
const groupingConfigurationReadback=object({kind:values('grouping'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('aggregate'),
 group_by:{...array(object({name:str,label:str,type:str,order:integer})),minItems:1,maxItems:128},
 measures:{...array(object({name:str,label:str,type:str,order:integer,functions:integer,
  concat:object({separator:str,wrapper:str,unique:bool,sort:bool,direction:integer})},['name','label','type','order','functions'])),minItems:0,maxItems:256},
 options:object({pedDimCache:object({value:bool,switch_pressed:bool}),pedSortResult:object({value:bool,switch_pressed:bool})}),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const sortingConfigurationReadback=object({kind:values('sorting'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('keys'),
 keys:{...array(object({name:str,label:str,type:str,order:integer,direction:values('ASC','DESC'),case_sensitive:bool})),minItems:1,maxItems:128},
 options:object({chkLocaleAware:object({value:bool,switch_pressed:bool}),chkBufferWhole:object({value:bool,switch_pressed:bool}),cbxMaxThreadCount:object({value:integer,switch_pressed:bool})}),
 comparison:object({mode:values('binary','user_locale'),locale:nullable(str),locale_verified:bool,case_insensitivity:values('latin_only','locale_dependent')}),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const replacementValue=object({type:values('string','integer','real'),value:{type:['string','number','null']}});
const replacementRule=object({field:object({kind:values('input_field'),name:str}),type:values('string','integer','real'),pairs:{...array(object({from:replacementValue,to:replacementValue})),maxItems:256},other:object({mode:values('keep','null','value'),value:replacementValue},['mode']),case_sensitive:bool,precision:{const:0}},['field','type','pairs','other']);
const replacementConfigurationReadback=object({kind:values('replacement'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('exact'),
 rules:{...array(replacementRule),minItems:1,maxItems:128},output_mode:values('replace','add'),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const regexReplacementValue=object({type:values('string'),value:str});
const regexReplacementRule=object({field:object({kind:values('input_field'),name:str}),type:values('string'),pairs:{...array(object({from:regexReplacementValue,to:regexReplacementValue})),minItems:1,maxItems:256},other:object({mode:values('keep','null')})});
const regexReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,mode:values('regex'),rules:{...array(regexReplacementRule),minItems:1,maxItems:128}});
const convertedReplacementValueSchema=object({type:values('string','integer','real','datetime'),value:{type:['string','number','null']}});
const convertedReplacementRuleSchema=object({...replacementRule.properties,result_type:values('string','integer','real','datetime'),pairs:{type:'array',items:object({from:convertedReplacementValueSchema,to:convertedReplacementValueSchema}),maxItems:256},other:object({mode:values('keep','null','value'),value:convertedReplacementValueSchema},['mode'])},['field','type','pairs','other']);
const convertedReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,rules:{type:'array',items:convertedReplacementRuleSchema,minItems:1,maxItems:128}});
const nearestReplacementRuleSchema=object({...convertedReplacementRuleSchema.properties,precision:{type:'number',minimum:0}},['field','type','pairs','other']);
const nearestReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,rules:{type:'array',items:nearestReplacementRuleSchema,minItems:1,maxItems:128}});
const booleanReplacementValueSchema=object({type:values('boolean'),value:{type:['boolean','null']}});
const booleanReplacementRuleSchema=object({...nearestReplacementRuleSchema.properties,result_type:values('boolean'),pairs:array(object({from:convertedReplacementValueSchema,to:booleanReplacementValueSchema})),other:object({mode:values('null')})},['field','type','result_type','pairs','other']);
const booleanReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,rules:{type:'array',items:{anyOf:[nearestReplacementRuleSchema,booleanReplacementRuleSchema]},minItems:1,maxItems:128}});
const keepVariantReplacementRuleSchema=object({...booleanReplacementRuleSchema.properties,other:object({mode:values('keep')})},['field','type','result_type','pairs','other']);
const keepVariantReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,rules:{type:'array',items:keepVariantReplacementRuleSchema,minItems:1,maxItems:128}});
const mixedReplacementValueSchema=object({type:values('string'),value:{type:['string','null']}});
const mixedReplacementRuleSchema=object({field:replacementRule.properties.field,type:values('string'),result_type:values('string'),pairs:array(object({from:mixedReplacementValueSchema,to:mixedReplacementValueSchema})),regex_pairs:array(object({from:regexReplacementValue,to:regexReplacementValue})),case_sensitive:bool,other:object({mode:values('keep','null')})},['field','type','pairs','regex_pairs','case_sensitive','other']);
// Mixed mode also reports saved exact rules the request left alone (numbers, converted results), with no regex rows.
const retainedExactRuleSchemas=[nearestReplacementRuleSchema,booleanReplacementRuleSchema,keepVariantReplacementRuleSchema].map(rule=>object({...rule.properties,regex_pairs:{type:'array',maxItems:0}},[...rule.required,'regex_pairs']));
const mixedReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,mode:values('mixed'),rules:{type:'array',items:{anyOf:[mixedReplacementRuleSchema,...retainedExactRuleSchemas]},minItems:1,maxItems:128}});
const collapseConfigurationReadback=object({kind:values('collapse'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('unpivot'),
 information:{...array(object({name:str,label:str,type:str,order:integer})),maxItems:128},
 transposed:{...array(object({name:str,label:str,type:str,order:integer})),minItems:1,maxItems:128},ignore_empty:bool,
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const reformConfigurationReadback=object({kind:values('field_parameters'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),
 fields:boundedFields(object({index:integer,field_id:str,name:str,label:str,type:str,data_kind:str,
  usage_type:{type:'integer',enum:[0,3,4,6,7,8,9]},caching_method:{type:'integer',minimum:0,maximum:2},excluded:bool,
  input_field:object({field_id:str,name:str,label:str,type:str,index:integer,source_name:str,source_field_id:str})})),
 caching:object({value:{type:'integer',minimum:0,maximum:3},display:str,variable:bool}),
 preservation:object({unrequested_fields:bool,unrequested_properties:bool,caching:bool}),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,field_id:str}))}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const parameterBindingReadback=object({parameter:str,mode:values('variable'),row_id:str,
 variable:{anyOf:[object({kind:values('control','variables'),input:integer,id:integer,name:str,type:values('integer','string','boolean'),is_null:{const:false}}),
  object({kind:values('control'),input:{const:0},id:integer,name:str,type:values('real'),is_null:bool}),
  object({kind:values('control'),input:{const:0},id:integer,name:str,type:values('datetime'),is_null:{const:false}})]},
 source:object({ref,type:str,output:integer,variable_id:integer}),input_port_guid:str,connected:{const:true},verified:{const:true}});
const filterConfigurationReadback=object({kind:values('row_filter'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),groups:{type:'array',minItems:1,maxItems:64,items:{type:'array',minItems:1,maxItems:128,items:{type:'object'}}},
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mappings:{...array(object({port:{type:'integer',minimum:0,maximum:1},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))})),minItems:2,maxItems:2},
 package_persistence_verified:{type:'boolean',const:false}});
const ungroupConfigurationReadback=object({kind:values('ungroup'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('shares','computed','seasonal'),
 ungroup:object({keys:array(object({total:str,support:str})),value_field:str,item_field:str,share_field:str,rounding:object({format:values('none','precision','multiple'),value:integer},['format']),balance:values('none','last','proportional','equal'),
  total_order_field:str,support_order_field:str},['keys','value_field','item_field','share_field','rounding','balance']),
 seasonality:object({period:values('year'),multiplier:{type:'number'},index_count:integer,rare_density:{type:'number'},absent_periods:{type:'number'},novelty_periods:{type:'number'},max_history_periods:{type:'number'}}),
 input_mappings:{...array(object({port:{type:'integer',minimum:0,maximum:1},autosync:bool,fields:boundedFields(readbackMappingField)})),minItems:2,maxItems:2},
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}},
 ['kind','scope','node','receipt_ids','values_are','mode','ungroup','input_mappings','output_mapping','package_persistence_verified']);
const joinConfigurationReadback=object({kind:values('join'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('inner','left','right','full','difference'),
 keys:{...array(object({left:str,right:str})),minItems:0,maxItems:1000},case_sensitive:bool,include_joined_keys:bool,
 input_mappings:{...array(object({port:{type:'integer',minimum:0,maximum:1},autosync:bool,fields:boundedFields(readbackMappingField)})),minItems:2,maxItems:2},
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
joinConfigurationReadback.anyOf=[{properties:{mode:{const:'full'}}},{properties:{keys:{minItems:1}}}];
const colUnionConfigurationReadback=object({kind:values('col_union'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{type:'array',items:str,minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('positional'),
 settings:object({row_count:values('minimum','maximum','input'),padding:values('null','repeat','last'),determining_input:values('main','attached','third')},['row_count','padding']),
 input_mappings:{type:'array',items:object({port:{type:'integer',minimum:0,maximum:2},autosync:bool,fields:{type:'array',items:readbackMappingField,maxItems:1000}}),minItems:2,maxItems:3},
 output_mapping:object({port:{const:0},autosync:bool,fields:{type:'array',items:object({...readbackMappingField.properties,excluded:bool}),maxItems:1000}}),package_persistence_verified:{const:false}});
const enrichConfigurationReadback=object({kind:values('enrich'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{type:'array',items:str,minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('left'),
 prefixes:object({enabled:bool,name:str,label:str}),
 tables:{type:'array',items:object({port:{type:'integer',minimum:1,maximum:14},native_index:integer,
  keys:{type:'array',items:object({main:str,lookup:str}),minItems:1,maxItems:128}}),minItems:1,maxItems:14},
 input_mappings:{type:'array',items:object({port:{type:'integer',minimum:0,maximum:14},native_index:integer,port_guid:str,
  source:object({node:ref,output:integer}),autosync:bool,fields:{type:'array',items:readbackMappingField,maxItems:1000}}),minItems:2,maxItems:15},
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:{type:'array',items:object({...readbackMappingField.properties,excluded:bool}),maxItems:1000}}),
 package_persistence_verified:{type:'boolean',const:false}});
const unionConfigurationReadback=object({kind:values('union'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('append_all'),
 prefixes:object({enabled:bool,name:str,label:str}),tables:{...array(object({port:{type:'integer',minimum:1,maximum:14},fields:boundedFields(object({source:str,main:nullable(str)}))})),minItems:1,maxItems:14},
 input_mappings:{...array(object({port:{type:'integer',minimum:0,maximum:14},autosync:bool,fields:boundedFields(readbackMappingField)})),minItems:2,maxItems:15},
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const excelExportConfigurationReadback=object({kind:values('excel_export'),scope:values('observed_before_verified_finish'),node:ref,receipt_ids:{...array(str),minItems:3,maxItems:3},values_are:values('observed_ui_values'),destination:str,settings:object({destination:str,sheet_name:str,file_type:{type:'integer',enum:[0,1]},header:{type:'integer',enum:[0,1,2]},number_format:{type:'integer',enum:[0,1]},decimal_count:{type:'number'},divide_thousands:bool}),input_mapping:object({port:{const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),package_persistence_verified:{const:false}});
const exportConfigurationReadback=object({kind:values('text_export'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:3,maxItems:3},values_are:values('observed_ui_values'),destination:str,settings:object({destination:str,text_qualifier:values('"',''),decimal_separator:values('.',','),date_separator:str,time_separator:str,true_value:str,false_value:str,null_marker:str,date_format:str,time_format:str,delimiter:values(';',',','\t'),encoding:{type:'integer',enum:[65001,1251,1252,1200,1201]},bom:bool,line_ending:{type:'integer',enum:[0,1]},header:{type:'integer',enum:[0,1,2]}}),input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),package_persistence_verified:{type:'boolean',const:false}});
exportConfigurationReadback.properties.format=values('delimited','fixed_width');
// Present only for a variable-bound filename; destination is its resolved value.
exportConfigurationReadback.properties.file_name_variable=object({kind:values('variable'),name:str});
exportConfigurationReadback.properties.destination_check=object({destination:str,overwrite:values('reject','replace'),existed:bool});
const missingValuesThreshold={type:'integer',minimum:0,maximum:100};
const disabled={type:'boolean',const:false};
const missingValuesField={name:str,label:str,type:str,data_kind:str};
const missingValuesConfigurationReadback=object({kind:values('missing_values'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('impute'),
 fields:{...boundedFields({anyOf:[
  object({...missingValuesField,used:disabled}),
  object({...missingValuesField,type:values('integer','real'),data_kind:values('Непрерывный'),used:{type:'boolean',const:true},method:values('mean')}),
  object({...missingValuesField,type:values('string'),data_kind:values('Дискретный'),used:{type:'boolean',const:true},method:values('constant'),value:str}),
 ]}),minItems:1},ordered:disabled,max_nulls_percent:missingValuesThreshold,
 options:object({pedUseQuality:object({value:disabled,switch_pressed:disabled}),pedOrderedSample:object({value:disabled,switch_pressed:disabled}),
  pedMaxNullsPercent:object({value:missingValuesThreshold,switch_pressed:disabled}),
  'RandSeedEdit;edtRandSeed':object({value:{type:'string',maxLength:32},switch_pressed:disabled})}),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:disabled});
const missingValuesZeroConfigurationReadback=object({...missingValuesConfigurationReadback.properties,
 fields:{...missingValuesConfigurationReadback.properties.fields,items:{anyOf:[
  ...missingValuesConfigurationReadback.properties.fields.items.anyOf,
  object({...missingValuesField,type:values('integer','real'),data_kind:values('Непрерывный','Дискретный'),used:{type:'boolean',const:true},method:values('zero')}),
 ]}}});
const missingValuesModesConfigurationReadback=object({...missingValuesZeroConfigurationReadback.properties,ordered:bool,
 fields:{...missingValuesZeroConfigurationReadback.properties.fields,items:{anyOf:[
  ...missingValuesZeroConfigurationReadback.properties.fields.items.anyOf,
  object({...missingValuesField,type:values('integer','real'),data_kind:values('Непрерывный'),used:{type:'boolean',const:true},method:values('median','previous','delete','random','linear')}),
  object({...missingValuesField,type:values('string'),data_kind:values('Дискретный'),used:{type:'boolean',const:true},method:values('most_probable')}),
 ]}},
 options:object({...missingValuesConfigurationReadback.properties.options.properties,pedOrderedSample:object({value:bool,switch_pressed:disabled})})});
const smoothingConfigurationReadback=object({kind:values('smoothing'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{type:'array',items:str,minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('hodrick_prescott'),
 smoothing:{type:'array',items:object({field:str,lambda:{type:'number'},period:{type:'number'},strength:values('lambda','period')}),maxItems:128},
 output_port:{type:'integer',const:0},fields:{type:'array',items:object({name:str,label:str,type:str,source_field:str,smoothed:bool,excluded:bool}),maxItems:1000},package_persistence_verified:disabled});
const smoothingWaveletConfigurationReadback=object({...smoothingConfigurationReadback.properties,mode:values('wavelet'),
 smoothing:{type:'array',items:object({field:str,family:values('daubechies'),order:{const:1},depth:{type:'integer',enum:[1,2]},boundary:values('symmetric')}),maxItems:128}});
const smoothingFiltersConfigurationReadback=object({...smoothingConfigurationReadback.properties,mode:values('wavelet'),
 smoothing:{type:'array',items:object({field:str,family:values('daubechies','coiflet','cdf_9_7'),order:nullable({type:'integer',enum:[1,2]}),depth:{type:'integer',enum:[1,2]},boundary:values('symmetric','zero','reflect')}),maxItems:128}});
const slidingWindowConfigurationReadback=object({kind:values('sliding_window'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{type:'array',items:str,minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('lag'),
 incomplete_records:values('keep_incomplete','drop_added','drop_all_incomplete'),windows:{type:'array',items:object({field:str,history:integer,horizon:integer}),maxItems:1000},
 output_port:{type:'integer',const:0},fields:{type:'array',items:object({name:str,label:str,type:str,source_field:str,offset:{type:'integer'},excluded:bool}),maxItems:1000},package_persistence_verified:disabled});
const dateTimeConfigurationReadback=object({kind:values('date_time'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),mode:values('calendar'),
 fields:{...boundedFields(object({name:str,matrix:{...array(object({index:integer,record_id:str,func:{type:'integer',minimum:0,maximum:18},iso:bool,
  first:bool,last:bool,number:bool,string:bool,string_format:str})),minItems:29,maxItems:29}})),minItems:1},
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const duplicatesConfigurationReadback=object({kind:values('duplicates'),scope:values('observed_before_verified_finish'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},values_are:values('observed_ui_values'),
 fields:boundedFields(object({index:integer,field_id:str,name:str,label:str,type:str,data_kind:str,
  usage_type:{type:'integer',enum:[0,3,4]},
  input_field:object({field_id:str,name:str,label:str,type:str,index:integer,source_name:str,source_field_id:str})})),
 input_mapping:object({port:{type:'integer',const:0},fields:boundedFields(object({name:str,source_name:str}))}),
 output_mapping:object({port:{type:'integer',const:0},fields:boundedFields(object({name:str,label:str,type:str,source_name:str}))}),
 package_persistence_verified:{type:'boolean',const:false}});
const crossTableCategoryField=object({category:nullable(str),category_kind:values('null','other','value'),fact:str,function:values('sum','count','min','max','avg','stddev','sum_squares','unique_count','null_count','first','last'),field:str,label:str,type:str,categories:array(object({dimension:str,caption:str,kind:values('null','other','value'),value:nullable(str)})),reserved_possible:bool,category_identity_source:values('observed_caption')},['category','category_kind','fact','function','field','label','type']);
const crossTableConfigurationReadback=object({kind:values('crosstable'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:7},mode:values('pivot'),category_mode:values('fixed','sliding'),
 row_keys:{...array(object({name:str,label:str,type:str,order:integer})),maxItems:128},column:nullable(object({name:str,label:str,type:str})),columns:{...array(object({name:str,label:str,type:str,order:integer})),maxItems:128},
 facts:{...array(object({name:str,label:str,type:values('integer','real','string','boolean','datetime','variant'),order:integer,functions:{...array(values('sum','count','min','max','avg','stddev','sum_squares','unique_count','null_count','first','last')),minItems:1,maxItems:11}})),minItems:1,maxItems:128},
 options:object({separator:values('|','.','->',' '),unique_names:bool,limit:integer,min_values:integer,min_values_by_dimension:array(object({field:str,value:integer})),variable_bindings:object({limit:object({name:str,id:integer,type:{const:4},value:integer,selected_proxy_equal:{const:true}}),unique_names:object({name:str,id:integer,type:{const:1},value:bool,selected_proxy_equal:{const:true}}),separator:object({name:str,id:integer,type:{const:5},value:str,selected_proxy_equal:{const:true}})},[]),include_null:bool,include_other:bool},['separator','unique_names','limit','min_values','include_null','include_other']),
 output_mapping:object({verified:{const:true},inventory_complete:{const:true},source_identity_verified:{const:true},autosync:bool,
  node_context:object({...ref.properties,verified:{const:true},output_port:object({port:{const:0}})}),
  source_fields:array(object({record_id:str,name:str,label:str,type:str,required:bool})),
  target_fields:array(object({index:integer,name:str,label:str,type:str,excluded:bool,source:object({record_id:str,name:str,label:str,type:str})}))}),
 output_scope:values('not_materialized','observed_after_verified_execution'),execution_id:nullable(str),category_fields:array(crossTableCategoryField),
 package_persistence_verified:{const:false}},['kind','scope','values_are','node','receipt_ids','mode','category_mode','row_keys','column','columns','facts','options','output_scope','execution_id','category_fields','package_persistence_verified']);
const javascriptReadbackProperties={kind:values('javascript'),scope:values('observed_after_verified_finish'),node:ref,
 values_are:values('independent_owned_source_readback'),schema_mode:values('code'),
 source:object({sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},utf8_bytes:{type:'integer',minimum:0,maximum:32768},lf_lines:{type:'integer',minimum:1,maximum:1024}}),
 settings_preserved:{type:'boolean',const:true},wizard_commit_verified:{type:'boolean',const:true},
 package_persistence_verified:{type:'boolean',const:false}};
const javascriptConfigurationReadback=object({...javascriptReadbackProperties,receipt_ids:{...array(str),minItems:6,maxItems:9},
 execution_effects:object({explicit_execute_requested:{type:'boolean',const:false},internal_execution_started:{type:'null'}})});
const javascriptExecutedConfigurationReadback=object({...javascriptReadbackProperties,receipt_ids:{...array(str),minItems:12,maxItems:13},
 execution_effects:object({explicit_execute_requested:{type:'boolean',const:true},internal_execution_started:{type:'null'}}),
 input_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),
 output_mapping:object({port:{type:'integer',const:0},autosync:bool,fields:boundedFields(object({...readbackMappingField.properties,excluded:bool}))})});
const javascriptDeclaredConfigurationReadback=object({...javascriptExecutedConfigurationReadback.properties,
 schema_mode:values('declared'),columns:{...array(object({index:integer,name:str,label:str,
 type:values('integer','real','string','boolean','datetime'),data_kind:values('Неопределенное','Непрерывный','Дискретный'),
 usage:values('Не задано','Активное','Выходное','Группа','Показатель','Транзакция','Элемент'),
 usage_type:integer,default_usage_type:integer,required:bool})),minItems:1,maxItems:64}});
const javascriptDeclaredDoneReadback=object({...javascriptConfigurationReadback.properties,
 schema_mode:values('declared'),columns:javascriptDeclaredConfigurationReadback.properties.columns});
const javascriptUnconnectedInputReadback=object({port:{const:0},autosync:bool,fields:{type:'array',maxItems:0},
 input_state:{const:'unconnected'},no_incoming_links_verified:{const:true}});
const javascriptUnconnectedConfigurationReadback=object({...javascriptExecutedConfigurationReadback.properties,
 input_state:{const:'unconnected'},input_mapping:javascriptUnconnectedInputReadback});
const javascriptUnconnectedDeclaredReadback=object({...javascriptDeclaredConfigurationReadback.properties,
 input_state:{const:'unconnected'},input_mapping:javascriptUnconnectedInputReadback});
const javascriptUnconnectedDoneReadback=object({...javascriptConfigurationReadback.properties,input_state:{const:'unconnected'}});
const javascriptUnconnectedDeclaredDoneReadback=object({...javascriptDeclaredDoneReadback.properties,input_state:{const:'unconnected'}});
const restConfigurationReadback=object({kind:values('rest_request'),scope:values('observed_before_verified_finish'),node:ref,values_are:values('observed_ui_values'),method:values('GET','POST','PUT','PATCH','DELETE'),body_field:str,
 headers:array(object({name:str,value:str})),
 connection:nullable(object({name:str,base_url:str,method:values('GET','POST','PUT','PATCH','DELETE'),url_mode:values('query'),authentication:values('none'),verify_server_certificate:{const:true},query_parameters:array(str),reference_node_id:str,request_content_type:values('application/json','text/plain'),response_content_type:values('application/json','text/html')},['name','base_url','method','url_mode','authentication','verify_server_certificate','query_parameters','reference_node_id'])),
 query_parameters:array(object({name:str,field:str})),notes:array(str),receipt_ids:{...array(str),minItems:2,maxItems:2},package_persistence_verified:{const:false}},['kind','scope','node','values_are','method','connection','query_parameters','receipt_ids','package_persistence_verified']);
const restVariablesConfigurationReadback=object({...restConfigurationReadback.properties,
 headers:array(object({name:str,value:{anyOf:[str,object({variable:str})]}}))},restConfigurationReadback.required);
const restSimulationConfigurationReadback=object({...restVariablesConfigurationReadback.properties,simulation:object({enabled:bool,file_path:str})},restVariablesConfigurationReadback.required);
const restContentTypesConfigurationReadback=object({...restSimulationConfigurationReadback.properties,
 connection:nullable(object({...restConfigurationReadback.properties.connection.anyOf[0].properties,
  request_content_type:values('application/json','text/plain','application/xml'),response_content_type:values('application/json','text/html','text/plain','*/*')
 },restConfigurationReadback.properties.connection.anyOf[0].required))},restSimulationConfigurationReadback.required);
const restErrorDescriptionsConfigurationReadback=object({...restContentTypesConfigurationReadback.properties,produce_error_descriptions:bool},restContentTypesConfigurationReadback.required);
const clusteringConfigurationReadback=object({kind:values('clustering'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('k_means'),features:{...array(str),minItems:1,maxItems:128},clusters:{type:'integer',minimum:2,maximum:1000},seed:{type:'integer',minimum:0,maximum:2147483647},normalization:values('none','standardize','scale_minus_one_one','scale_zero_one','absolute_scale'),
 training:{anyOf:[restConfigurationReadback,object({status:values('not_requested')}),object({status:values('trained'),node:ref,execution_id:str,source:{...array(object({node:ref,output:integer,input:{type:'integer',const:0}})),minItems:1,maxItems:1}})]},package_persistence_verified:{type:'boolean',const:false}});
const clusteringApplyConfigurationReadback=object({...clusteringConfigurationReadback.properties,mode:values('apply'),normalization:values('none'),training:object({status:values('not_requested')})});
const clusteringGmeansConfigurationReadback=object({kind:values('clustering'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:clusteringConfigurationReadback.properties.receipt_ids,mode:values('g_means'),features:clusteringConfigurationReadback.properties.features,min_clusters:{type:'integer',minimum:1,maximum:1000},max_clusters:{type:'integer',minimum:1,maximum:1000},threshold:{type:'number',exclusiveMinimum:0},seed:clusteringConfigurationReadback.properties.seed,normalization:clusteringConfigurationReadback.properties.normalization,
 training:clusteringConfigurationReadback.properties.training,package_persistence_verified:{const:false}});
const factorAnalysisConfigurationReadback=object({kind:values('factor_analysis'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:clusteringConfigurationReadback.properties.receipt_ids,mode:values('pca_fixed'),features:{...array(str),minItems:2,maxItems:128},factors:{type:'integer',minimum:1,maximum:128},rotation:values('none','varimax','quartimax'),training:clusteringConfigurationReadback.properties.training,
 output_mappings:array(object({port:integer,fields:array(object({index:integer,name:str,label:str,type:str,data_kind:str,source_name:str}))})),package_persistence_verified:{const:false}});
const factorAnalysisModesConfigurationReadback=object({...factorAnalysisConfigurationReadback.properties,
 mode:values('pca_fixed','pca_eigenvalue','pca_variance'),criterion:values('fixed','eigenvalue','variance'),
 eigenvalue:{type:'number',minimum:0.1,maximum:1.5},variance_percent:{type:'number',minimum:1,maximum:100},
 output_factors:{anyOf:[{const:false},{type:'integer',minimum:1,maximum:128}]}},
 [...factorAnalysisConfigurationReadback.required,'criterion','output_factors']);
const factorAnalysisApplyConfigurationReadback=object({...factorAnalysisModesConfigurationReadback.properties,mode:values('apply'),training:object({status:values('not_requested')})},factorAnalysisModesConfigurationReadback.required);
const assnRulesConfigurationReadback=object({kind:values('assn_rules'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:clusteringConfigurationReadback.properties.receipt_ids,mode:values('fp_growth','apply'),transaction_field:str,item_field:str,min_support_pct:{type:'number',minimum:0,maximum:100},min_confidence_pct:{type:'number',minimum:0,maximum:100},max_items:{type:'integer',minimum:2,maximum:3},min_lift:{type:'number',minimum:0},exclude_support_above_pct:{oneOf:[{type:'number',minimum:0,maximum:100},{const:null}]},singletons:{const:true},consequence_limit:{type:'integer',minimum:1,maximum:2},training:clusteringConfigurationReadback.properties.training,package_persistence_verified:{const:false}});
const logRegressionConfigurationReadback=object({weight_field:str,kind:values('log_regression'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:clusteringConfigurationReadback.properties.receipt_ids,mode:values('enter','forward','backward','stepwise','ridge','apply','lasso','elastic_net'),regularization:{anyOf:[object({lambda_ridge:{type:'number',exclusiveMinimum:0}},['lambda_ridge']),object({lambda_lasso:{type:'number',exclusiveMinimum:0}},['lambda_lasso']),object({lambda_lasso:{type:'number',exclusiveMinimum:0},lambda_ridge:{type:'number',exclusiveMinimum:0}},['lambda_lasso','lambda_ridge'])]},selection:object({criterion:values('deviance','aic','aicc','bic','hqic'),entry_significance:{type:'number',minimum:0,exclusiveMaximum:1},removal_significance:{type:'number',exclusiveMinimum:0,exclusiveMaximum:1}},['criterion']),input_fields:{type:'array',items:str,minItems:1,maxItems:128},target_field:str,
 classes:{type:'array',items:object({index:integer,label:str}),minItems:2,maxItems:2},event:str,threshold:{type:'number',minimum:0,maximum:1},intercept:{const:true},epsilon:{const:1e-10},
 normalization:values('none','standardize'),train_percent:{type:'number',exclusiveMinimum:0,maximum:100},partition:object({method:values('sequential'),train_percent:{type:'number',exclusiveMinimum:0,exclusiveMaximum:100},test_percent:{type:'number',exclusiveMinimum:0,exclusiveMaximum:100},train_count:integer,test_count:integer,total_count:integer},['method','train_percent','test_percent']),validation:{anyOf:[values('none'),object({method:values('kfold'),folds:{type:'integer',minimum:2},sampling:values('sequential')})]},calibration:values('train'),training:{anyOf:[clusteringConfigurationReadback.properties.training,object({status:values('trained'),node:ref,execution_id:str,source:{...array(object({node:ref,output:integer,input:{const:0}})),minItems:1,maxItems:1},validation:object({status:values('completed'),source:values('native_validation_summary'),execution_id:str,read_id:str,folds:{type:'integer',minimum:2},samples_per_fold:{type:'integer',minimum:1}})})]},package_persistence_verified:{const:false}},['kind','scope','values_are','node','receipt_ids','mode','input_fields','target_field','classes','event','threshold','intercept','epsilon','normalization','train_percent','validation','calibration','training','package_persistence_verified']);
const linRegressionConfigurationReadback=object({kind:values('lin_regression'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:clusteringConfigurationReadback.properties.receipt_ids,mode:values('enter','apply','forward','backward','stepwise','ridge','lasso'),regularization:{anyOf:[object({setup:values('manual'),lambda_l2:{type:'number',minimum:0}},['setup','lambda_l2']),object({setup:values('manual'),lambda_l1:{type:'number',minimum:0}},['setup','lambda_l1'])]},selection:object({criterion:values('f','r2','adjusted_r2','aic','aicc','bic','hqc'),add_significance:{type:'number'},remove_significance:{type:'number'}},['criterion']),epsilon:{const:1e-10},input_fields:{...array(str),minItems:1,maxItems:128},target_field:str,intercept:{type:'boolean',const:true},normalization:values('none'),
 training:clusteringConfigurationReadback.properties.training,package_persistence_verified:{type:'boolean',const:false}},['kind','scope','values_are','node','receipt_ids','mode','input_fields','target_field','intercept','normalization','training','package_persistence_verified']);
const linRegressionStatisticsConfigurationReadback=object({...linRegressionConfigurationReadback.properties,mode:values('enter'),statistics:values('coefficients','full'),confidence_level:{type:'number'}},[...linRegressionConfigurationReadback.required,'statistics']);
const linRegressionPartitionConfigurationReadback=object({...linRegressionStatisticsConfigurationReadback.properties,partition:object({method:values('sequential'),train_count:{type:'integer',minimum:1},test_count:{type:'integer',minimum:0}})},[...linRegressionStatisticsConfigurationReadback.required,'partition']);
const linRegressionIndicatorConfigurationReadback=object({...linRegressionPartitionConfigurationReadback.properties,statistics:values('full'),indicators:{...array(object({field:str,method:values('indicator'),reference:values('first'),reference_value:str})),minItems:1,maxItems:128},show_reference_coefficients:{const:true}},[...linRegressionStatisticsConfigurationReadback.required,'indicators','show_reference_coefficients']);
const linRegressionElasticConfigurationReadback=object({...linRegressionConfigurationReadback.properties,mode:values('elastic'),regularization:object({setup:values('manual'),lambda_l1:{type:'number',minimum:0},lambda_l2:{type:'number',minimum:0}}),epsilon:{const:1e-12}},[...linRegressionConfigurationReadback.required,'regularization','epsilon']);
const excelConfigurationReadback=object({kind:values('excel_import'),scope:values('observed_before_verified_finish'),node:ref,values_are:values('observed_ui_values'),source:object({source_path:str,sheet_method:str,sheet:str,header_rows:integer,whole_sheet:bool,blank_rows:str,named_range:str,extend_range:bool},['source_path','sheet_method','sheet','header_rows','whole_sheet','blank_rows']),auto_detect:values('Нет'),columns:array(object({name:str,label:str,type:str,data_kind:str,used:bool})),receipt_ids:array(str),package_persistence_verified:{const:false}});
const excelDetectedConfigurationReadback=object({...excelConfigurationReadback.properties,auto_detect:values('Только новые','Все'),
 dynamic_schema:object({scope:values('observed_after_verified_execute'),execution_id:str,fields:array(object({index:integer,name:str,label:str,type:str,data_kind:str},['index','name','label','type']))})});
const elimOutlierConfigurationReadback=object({kind:values('elim_outlier'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('detect'),fields:{...array(object({name:str,method:values('sd','iqr'),outlier_factor:{type:'number',minimum:0},extreme_factor:{type:'number',minimum:0},outlier_policy:values('keep'),extreme_policy:values('keep')})),minItems:1,maxItems:128},ordered:bool,training_basis:values('current_input'),training:clusteringConfigurationReadback.properties.training,output_mappings:array(object({port:integer,fields:array(object({index:integer,name:str,label:str,type:str,data_kind:str,source_name:str}))})),package_persistence_verified:{const:false}});
const elimOutlierEditConfigurationReadback=object({kind:values('elim_outlier'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('edit'),fields:{...array(object({name:str,method:values('sd','iqr'),outlier_factor:{type:'number',minimum:0},extreme_factor:{type:'number',minimum:0},outlier_policy:values('keep','mean','median','most_probable','limit','delete','constant'),extreme_policy:values('keep','mean','median','most_probable','limit','delete','constant'),outlier_constant:{type:'number'},extreme_constant:{type:'number'}},['name','method','outlier_factor','extreme_factor','outlier_policy','extreme_policy'])),minItems:1,maxItems:128},ordered:bool,training_basis:values('current_input'),training:clusteringConfigurationReadback.properties.training,output_mappings:array(object({port:integer,fields:array(object({index:integer,name:str,label:str,type:str,data_kind:str,source_name:str}))})),package_persistence_verified:{const:false}});
const autoCorrelationConfigurationReadback=object({kind:values('auto_correlation'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{type:'array',items:str,minItems:5,maxItems:5},mode:values('time_domain'),field:str,lag_count:{type:'integer',minimum:1,maximum:9007199254740991},domain:values('time'),pacf:{const:false},output_port:{const:0},fields:array(object({name:str,label:str,type:str})),package_persistence_verified:{const:false}});
const qualityConfigurationReadback=object({kind:values('quality'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('profile'),fields:array(object({name:str,label:str,type:values('integer','real','string'),data_kind:values('Непрерывный','Дискретный')})),hidden_settings:values('not_exposed_by_native_wizard'),output_schema_scope:values('verified_on_read'),package_persistence_verified:{const:false}});
const corrAnalysisConfigurationReadback=object({kind:values('corr_analysis'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('pearson'),first_set:{...array(str),minItems:1,maxItems:128},second_set:{...array(str),minItems:1,maxItems:128},coefficients:array(values('pearson')),package_persistence_verified:{const:false}});
const corrAnalysisRanksConfigurationReadback=object({kind:values('corr_analysis'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('spearman','kendall'),first_set:{...array(str),minItems:1,maxItems:128},second_set:{...array(str),minItems:1,maxItems:128},coefficients:{...array(values('spearman','kendall')),minItems:1,maxItems:1},package_persistence_verified:{const:false}});
const samplingConfigurationReadback=object({kind:values('sampling','data_partition'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('sequential'),counts:array(integer),groups:array(str),output_mappings:array(object({port:integer,fields:boundedFields(readbackMappingField)})),package_persistence_verified:disabled});
const samplingUniformConfigurationReadback=object({...samplingConfigurationReadback.properties,mode:values('uniform'),seed:integer,strata_fields:array(str),bias_field:nullable(str),bias_factors:array(object({value:str,factor:{type:'number'}})),test_priority:bool,group_size_rows:array(integer),test_priority_position:nullable(values('beginning','end','algorithm'))},['kind','scope','values_are','node','receipt_ids','mode','counts','groups','output_mappings','package_persistence_verified','seed','group_size_rows','test_priority']);
const coarseClassSchema=object({number:integer,mark:str,woe:{type:'number'},iv:{type:'number'}});
const coarseClassesModelSchema=object({state:values('settings','materialized'),classes:array(coarseClassSchema),total_iv:nullable({type:'number'})});
const coarseClassesConfigurationReadback=object({kind:values('coarse_classes'),scope:values('observed_before_verified_finish','observed_after_verified_execute'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{type:'array',items:str,minItems:5,maxItems:6},mode:values('internal','apply'),input_field:str,target_field:str,event_value:str,partition:values('automatic','manual'),min_class_percent:{type:'number',minimum:0,maximum:50},max_classes:{type:'integer',minimum:1,maximum:1000},uniformity_percent:{type:'number',minimum:0,maximum:100},roles:array(object({name:str,role:values('unused','input','target')})),state:coarseClassesModelSchema.properties.state,classes:coarseClassesModelSchema.properties.classes,total_iv:coarseClassesModelSchema.properties.total_iv,
 training:{anyOf:[object({status:values('not_requested')}),object({status:values('trained'),node:ref,execution_id:str,source:{type:'array',items:object({node:ref,output:integer,input:{const:0}}),minItems:1,maxItems:1},model:coarseClassesModelSchema})]},output_mappings:array(object({port:integer,fields:array(readbackMappingField)})),package_persistence_verified:{const:false}});
const coarseClassesFrozenConfigurationReadback=object({...coarseClassesConfigurationReadback.properties,frozen:{const:true},frozen_partition:object({input_field:str,locked:{const:true},edited:bool,classes:array(object({number:integer,lower:nullable({type:'number'}),upper:nullable({type:'number'})}))})});
const binningBound={anyOf:[{type:'number'},{type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}$'}]};
const binningInterval=object({number:integer,lower:binningBound,upper:binningBound,label:str,lower_included:bool,upper_included:bool});
const binningModel=object({state:values('settings','materialized'),intervals:array(binningInterval)});
const binningConfigurationReadback=object({kind:values('binning'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('internal','apply'),field:str,type:values('integer','real','datetime'),method:values('count','width','frequency','sd'),size:nullable({type:'number',exclusiveMinimum:0}),sd_coefficient:nullable({type:'integer',enum:[1,2,3]}),limits:nullable({...array(binningBound),minItems:2,maxItems:2}),rounding:{const:false},open_ends:bool,ties:nullable(values('next','current')),state:binningModel.properties.state,intervals:binningModel.properties.intervals,
 training:{anyOf:[object({status:values('not_requested')}),object({status:values('trained'),node:ref,execution_id:str,source:{...array(object({node:ref,output:integer,input:{const:0}})),minItems:1,maxItems:1},model:binningModel})]},output_mappings:array(object({port:integer,fields:array(readbackMappingField)})),package_persistence_verified:{const:false}});
const samplingModesConfigurationReadback=object({kind:values('sampling','data_partition'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('random','stratified','biased'),seed:integer,strata_fields:array(str),bias_field:nullable(str),bias_factors:array(object({value:str,factor:{type:'number',minimum:0,maximum:1}})),test_priority:disabled,counts:array(integer),groups:array(str),output_mappings:array(object({port:integer,fields:boundedFields(readbackMappingField)})),package_persistence_verified:disabled});
const jsonTreeConfigurationReadback=object({kind:values('json_to_tree'),mode:values('auto_structure'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),
 node:ref,receipt_ids:array(str),package_persistence_verified:{const:false},json_field:str,root_mode:values('auto'),auto_structure:{const:true},strict:{const:true},exclude_root:{const:false}});
const treeTableConfigurationReadback=object({kind:values('tree_to_table'),mode:values('selected_nodes'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),
 node:ref,receipt_ids:array(str),package_persistence_verified:{const:false},selected_paths:{...array(str),minItems:1,maxItems:64},repeat_parents:bool,
 composite_names:bool,composite_labels:bool,label_separator:values('.','|',' ','-','_'),global_index_paths:{...array(str),maxItems:1}});
const databaseImportConfigurationReadback=object({kind:values('database_import'),scope:values('observed_before_verified_finish'),node:ref,values_are:values('observed_ui_values'),mode:values('table','sql'),table:str,sql:str,database_path:str,
 connection:nullable(object({database_path:str,reference_node_id:str})),output_mapping:nullable(object({port:{const:0},autosync:bool,fields:boundedFields(readbackMappingField)})),receipt_ids:array(str),package_persistence_verified:{const:false}},
 ['kind','scope','node','values_are','mode','database_path','connection','output_mapping','receipt_ids','package_persistence_verified']);
const lgdImportConfigurationReadback=object({kind:values('lgd_import'),scope:values('observed_before_verified_finish'),node:ref,values_are:values('observed_ui_values'),source:object({source_path:str,source_variable:str,checksum:bool,compression:str,bitness:str,written_checksum:str,connection:values('Локальное')},['source_path','checksum','compression','bitness','written_checksum','connection']),output_mapping:object({port:{const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),receipt_ids:array(str),package_persistence_verified:{const:false}});
const lgdExportConfigurationReadback=object({kind:values('lgd_export'),scope:values('observed_before_verified_finish'),node:ref,receipt_ids:{...array(str),minItems:3,maxItems:3},values_are:values('observed_ui_values'),destination:str,settings:object({destination:str,compression:{const:2},checksum:{const:1},string_cache_max_size:{const:131072}}),input_mapping:object({port:{const:0},autosync:bool,fields:boundedFields(readbackMappingField)}),package_persistence_verified:{const:false}});
const tableTreeConfigurationReadback=object({kind:values('table_to_tree'),mode:values('manual_structure'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,input_port:{const:0},output_port:{const:0},receipt_ids:array(str),package_persistence_verified:{const:false},nodes:tableToTreeParametersSchema.properties.nodes});
const treeJsonConfigurationReadback=object({kind:values('tree_to_json'),mode:values('serialize'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,input_port:{const:0},output_port:{const:0},receipt_ids:array(str),package_persistence_verified:{const:false},exclude_root:{const:true},pretty:{const:false},keys:values('names'),multi_row:{const:false},datetime:values('iso8601')});
const variablesReplaceConfigurationReadback=object({kind:values('variables_replace'),mode:values('exact','rules'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:array(str),rules:array(object({variable:object({kind:values('input_variable'),name:str}),type:values('integer','real','string','boolean'),pairs:array(object({from:{type:['number','string','boolean','null']},to:{type:['number','string','boolean','null']}})),regex_pairs:array(object({pattern:str,replacement:str})),other:values('keep','null'),case_sensitive:{type:'boolean'},precision:{type:'number',minimum:0}},['variable','type','pairs','other'])),output_variables:array(object({index:integer,name:str,label:str,type:values('integer','real','string','boolean','datetime')})),package_persistence_verified:{const:false}});
const variablesToTableConfigurationReadback=object({kind:values('variables_to_table'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('columns','rows'),
 variable_input:object({kind:values('variables'),source:ref,output:integer,input:{const:0},source_port_guid:str,target_port_guid:str}),
 output_mapping:object({port:{const:0},autosync:bool,fields:{...boundedFields(object({...readbackMappingField.properties,excluded:bool})),minItems:1,maxItems:128},
  followed_source:object({added:array(str),removed:array(str)})},['port','autosync','fields']),
 package_persistence_verified:{const:false}});
const userVariablesConfigurationReadback=object({kind:values('user_variables'),mode:values('values'),scope:values('observed_after_verified_finish'),values_are:values('independent_owned_user_variables'),node:ref,receipt_ids:array(str),variables:nodeVariableOutputSchema.properties.variables,changed:array(str),removed:array(str),package_persistence_verified:{const:false}},['kind','mode','scope','values_are','node','receipt_ids','variables','changed','package_persistence_verified']);
const dataToVarConfigurationReadback=object({kind:values('variables_from_table'),mode:values('aggregate'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:array(str),fields:array(object({name:str,label:str,type:values('integer','real','string','boolean','datetime','variant'),order:integer,aggregations:array(values('sum','count','min','max','avg','median','mode','standard_deviation','unique_count','null_count','first','last','only','concat'))})),input_mapping:object({port:{const:0},autosync:bool,fields:array(object({index:integer,name:str,label:str,type:str,source_name:str}))}),output_port:{const:0},port_kind:values('variables'),package_persistence_verified:{const:false}});
const variablesColumnUnionConfigurationReadback=object({kind:values('variables_column_union'),mode:values('append_variables'),mapping:values('automatic'),input_count:{const:2},node:ref,scope:values('observed_after_verified_finish'),values_are:values('observed_ui_values'),receipt_ids:array(str),inputs:array(object({kind:values('variables'),input:integer,output:integer,source:ref,source_port_guid:str,target_port_guid:str})),output_names:array(str),mapping_fields:array(object({input:integer,source_name:str,output_name:str})),package_persistence_verified:{const:false}},['kind','mode','mapping','input_count','node','scope','values_are','receipt_ids','inputs','package_persistence_verified']);
const variablesColumnUnionThreeInputsConfigurationReadback=object({...variablesColumnUnionConfigurationReadback.properties,input_count:{const:3}},variablesColumnUnionConfigurationReadback.required);
const variablesColumnUnionManualConfigurationReadback=object({...variablesColumnUnionConfigurationReadback.properties,mapping:values('manual'),fields:array(object({input:integer,source:str,name:str,label:str,type:values('integer','real','string','boolean')}))},[...variablesColumnUnionConfigurationReadback.required,'fields']);
const externalReplacementRuleSchema=object({field:replacementRule.properties.field,type:values('string'),case_sensitive:bool,other:object({mode:values('keep','null')}),external:object({port:{const:1},value:str,replacement:str,information:array(str),unused:array(str)})});
const externalReplacementConfigurationReadback=object({...replacementConfigurationReadback.properties,kind:values('replacement_external'),mode:values('external'),rules:array({anyOf:[externalReplacementRuleSchema,nearestReplacementRuleSchema,mixedReplacementRuleSchema]}),input_mappings:{...array(object({port:{type:'integer',minimum:0,maximum:1},autosync:bool,fields:boundedFields(readbackMappingField)})),minItems:2,maxItems:2},external_sources:array(object({field:str,source:str}))});
const supernodeConfigurationReadback=object({kind:values('supernode'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:array(str),mode:values('tabular_boundary'),boundary:object({input:object({kind:values('table'),name:str,label:str,requirement:values('required')}),output:{type:'object',properties:{kind:{const:'table'},name:str,label:str},required:['kind','name','label'],additionalProperties:false}}),package_persistence_verified:{const:false}});
const supernodeVariableConfigurationReadback={...supernodeConfigurationReadback,properties:{...supernodeConfigurationReadback.properties,mode:values('variable_boundary'),boundary:object({input:object({kind:values('variables'),name:str,label:str,port_guid:str,definitions:array(object({id:integer,index:integer,name:str,label:str,type:values('integer'),value:{type:'integer'},is_null:{const:false}}))}),output:supernodeConfigurationReadback.properties.boundary.properties.output})}};
const supernodePortsConfigurationReadback=object({kind:values('supernode'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:array(str),mode:values('tabular_boundary','variable_boundary'),ports:array(object({direction:values('input','output'),kind:values('table','variables'),name:str,label:str})),package_persistence_verified:{const:false}});
const pythonConfigurationReadback=object({kind:values('python'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:{...array(str),minItems:5,maxItems:5},mode:values('script'),execution_mode:values('external_process'),schema_mode:values('code','declared'),
 columns:{...array(object({name:str,label:str,type:values('integer','real','string','boolean','datetime','variant')})),maxItems:64},source_sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},source_utf8_bytes:integer,source_lf_lines:integer,separate_process:bool,package_persistence_verified:{const:false}},
 ['kind','scope','values_are','node','receipt_ids','mode','execution_mode','schema_mode','source_sha256','source_utf8_bytes','source_lf_lines','separate_process','package_persistence_verified']);
const conditionConfigurationReadback=object({kind:values('control_condition'),mode:values('ports','variable_branch'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,receipt_ids:array(str),inputs:array(object({kind:values('table','variables'),port:integer,label:str})),branches:array(object({name:str,output_port:integer,conditions:nullable(array(object({variable:nullable(str),relation:values('='),value:{type:['integer','string','null']}})))})),pass_to_output:{const:true},debug_mode:{const:false},package_persistence_verified:{const:false}});
const loopConfigurationReadback=object({kind:values('loop'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),mode:values('group_rows'),node:ref,receipt_ids:array(str),body:object({ref,label:str}),derived_component:object({module:str,instance:{type:'integer'}}),group_size:{const:1},input_port:object({direction:values('input'),index:{const:0},guid:str,label:str,kind:values('table')}),parallel:{const:false},iteration_identifiers:{const:false},ignore_errors:{const:false},save_configuration:{const:false},ports:array(object({direction:values('input','output'),index:{const:0},guid:str,label:str,kind:values('table')})),package_persistence_verified:{const:false}});
const loopForVariable=object({port_guid:str,definition_id:{type:'integer'},name:str,type:values('integer'),proxy:object({module:str,instance:{type:'integer'}})});
const loopForPort=object({direction:values('input','output'),index:{const:0},guid:str,label:str,kind:values('table','variables')});
const loopForConfigurationReadback=object({kind:values('loop'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),mode:values('for'),node:ref,receipt_ids:array(str),body:object({ref,label:str}),derived_component:object({module:str,instance:{type:'integer'}}),count:{type:'integer',minimum:1},variable:loopForVariable,input_port:loopForPort,parallel:{const:false},iteration_identifiers:{type:'boolean'},ignore_errors:{const:false},save_configuration:{const:false},ports:array(loopForPort),package_persistence_verified:{const:false}});
const soapConfigurationReadback=object({kind:values('soap_request'),scope:values('observed_before_verified_finish'),values_are:values('observed_ui_values'),node:ref,
 connection:object({name:str,wsdl_url:str,reference_node_id:str}),operation:object({service:str,port:str,binding:str,name:str}),
 request:object({kind:values('per_row','group_by_id','no_input'),group_field:str,timezone:values('omit','omit_date','always')},['kind']),
 input_mapping:array(object({path:str,field:str})),output_fields:array(str),fault_fields:array(str),headers:array(object({name:str,value:str})),
 response:soapResponseSchema,diagnostics:soapDiagnosticsSchema,
 receipt_ids:array(str),package_persistence_verified:{const:false}},
 ['kind','scope','values_are','node','connection','operation','request','input_mapping','output_fields','fault_fields','receipt_ids','package_persistence_verified']);
const soapSourceReadback={anyOf:[object({kind:values('url'),url:str}),object({kind:values('file'),path:str})]};
const soapOptionalSourceReadback={anyOf:[object({mode:values('off')}),object({mode:values('on'),source:soapSourceReadback},['mode'])]};
// Access readback never carries passwords, tokens or key passwords.
const soapAuthModes=['none','username_password','basic','oauth_token','client_certificate_files','client_certificate_store'];
const soapAuthReadback=(...extra)=>object({mode:values(...soapAuthModes,...extra),username:str,certificate_path:str,key_path:str},['mode']);
const soapStage3ConfigurationReadback=object({...soapConfigurationReadback.properties,
 connection:object({name:str,wsdl_url:str,reference_node_id:str,wsdl:soapSourceReadback,reserve_wsdl:soapOptionalSourceReadback,wsdl_xslt:soapOptionalSourceReadback,
  label:{anyOf:[object({mode:values('automatic')}),object({mode:values('custom'),text:str})]},comment:str,
  wsdl_auth:soapAuthReadback(),operation_auth:soapAuthReadback('same_as_wsdl'),verify_server_certificate:bool,connect_timeout_ms:integer},['name','reference_node_id']),
 operation:object({service:str,port:str,binding:str,name:str,soap_version:values('soap_1_1','soap_1_2')},['service','port','binding','name']),
 comment:str,log_row_count:bool},soapConfigurationReadback.required);
const configurationReadback={anyOf:[soapConfigurationReadback,soapStage3ConfigurationReadback,restErrorDescriptionsConfigurationReadback,excelDetectedConfigurationReadback,restContentTypesConfigurationReadback,loopForConfigurationReadback,restSimulationConfigurationReadback,loopConfigurationReadback,supernodeConfigurationReadback,supernodeVariableConfigurationReadback,supernodePortsConfigurationReadback,pythonConfigurationReadback,restVariablesConfigurationReadback,databaseImportConfigurationReadback,conditionConfigurationReadback,textImportDetectionConfigurationReadback,externalReplacementConfigurationReadback,textImportParallelConfigurationReadback,textImportTitleConfigurationReadback,coarseClassesFrozenConfigurationReadback,textImportFilesConfigurationReadback,smoothingFiltersConfigurationReadback,variablesColumnUnionThreeInputsConfigurationReadback,smoothingWaveletConfigurationReadback,variablesColumnUnionManualConfigurationReadback,booleanReplacementConfigurationReadback,keepVariantReplacementConfigurationReadback,mixedReplacementConfigurationReadback,variablesReplaceConfigurationReadback,variablesColumnUnionConfigurationReadback,variablesCalculatorConfigurationReadback,variablesCalculatorModesConfigurationReadback,dataToVarConfigurationReadback,variablesToTableConfigurationReadback,userVariablesConfigurationReadback,qualityConfigurationReadback,colUnionConfigurationReadback,lgdImportConfigurationReadback,lgdExportConfigurationReadback,coarseClassesConfigurationReadback,factorAnalysisConfigurationReadback,factorAnalysisApplyConfigurationReadback,factorAnalysisModesConfigurationReadback,tableTreeConfigurationReadback,treeJsonConfigurationReadback,assnRulesConfigurationReadback,enrichConfigurationReadback,ungroupConfigurationReadback,nearestReplacementConfigurationReadback,convertedReplacementConfigurationReadback,smoothingConfigurationReadback,binningConfigurationReadback,samplingModesConfigurationReadback,autoCorrelationConfigurationReadback,excelExportConfigurationReadback,jsonTreeConfigurationReadback,treeTableConfigurationReadback,elimOutlierConfigurationReadback,elimOutlierEditConfigurationReadback,regexReplacementConfigurationReadback,corrAnalysisConfigurationReadback,corrAnalysisRanksConfigurationReadback,logRegressionConfigurationReadback,samplingConfigurationReadback,samplingUniformConfigurationReadback,restConfigurationReadback,excelConfigurationReadback,linRegressionConfigurationReadback,clusteringConfigurationReadback,clusteringGmeansConfigurationReadback,clusteringApplyConfigurationReadback,crossTableConfigurationReadback,exportConfigurationReadback,collapseConfigurationReadback,missingValuesConfigurationReadback,missingValuesZeroConfigurationReadback,missingValuesModesConfigurationReadback,slidingWindowConfigurationReadback,dateTimeConfigurationReadback,replacementConfigurationReadback,importConfigurationReadback,calculatorConfigurationReadback,javascriptConfigurationReadback,javascriptDeclaredDoneReadback,javascriptExecutedConfigurationReadback,javascriptDeclaredConfigurationReadback,javascriptUnconnectedConfigurationReadback,javascriptUnconnectedDeclaredReadback,javascriptUnconnectedDoneReadback,javascriptUnconnectedDeclaredDoneReadback,groupingConfigurationReadback,sortingConfigurationReadback,reformConfigurationReadback,filterConfigurationReadback,joinConfigurationReadback,unionConfigurationReadback,duplicatesConfigurationReadback,calculatorSyntaxConfigurationReadback,linRegressionStatisticsConfigurationReadback,linRegressionElasticConfigurationReadback,linRegressionPartitionConfigurationReadback,linRegressionIndicatorConfigurationReadback]};
const variableMappingReadback=object({kind:values('variables','control'),direction:values('input'),port:integer,native_index:integer,port_guid:str,node:ref,
 source_identity_verified:{const:true},independent_readback:{const:true},count:integer,store_count:integer,unique_ids:integer,autosync:bool,
 fields:array(object({id:integer,index:integer,name:str,label:str,type:integer,origin_type:integer,usage:integer,description:str,
  value:{type:['string','number','boolean','null']},is_null:bool,source:nullable(object({id:integer,name:str,label:str,type:integer}))}))});
const linkEndpoint=object({source:str,output:integer,target:str,input:integer});
export const replacedLinksSchema=array(object({removed:linkEndpoint,created:linkEndpoint}));
export const removedLinksSchema=array(linkEndpoint);
export const nodeApplyResultSchema=object({operation_id:str,status:values('SUCCEEDED','FAILED','NOT_APPLIED','AMBIGUOUS'),
 replaced_links:replacedLinksSchema,removed_links:removedLinksSchema,
 effect_possible:bool,phases:array(receipt),node:nullable(ref),execution,output,
 package_saved:{type:'boolean',const:false},cleanup_complete:bool,warnings:array(str),
 configuration:object({status:values('applied','discarded','not_requested','unknown'),readback:configurationReadback,variable_mappings:array(variableMappingReadback),bindings:{...array(parameterBindingReadback),maxItems:32}},['status']),
 checkpoint_kind:values('local_node_checkpoint','local_node_cancellation','local_node_stopped','local_node_failed','local_node_released'),
 persisted_package_verified:{type:'boolean',const:false},pending_phase:nullable(phase),released_phase:phase,error,
 next_step:object({tool:values('dock_node_apply','dock_node_read','dock_action_run'),original_operation_id:str,instruction:str})},
 ['operation_id','status','effect_possible','phases','node','execution','output','package_saved','cleanup_complete','warnings']);
const outcome=object({status:values('SUCCEEDED','FAILED','NOT_APPLIED','AMBIGUOUS'),action_key:{type:'string',const:'node.apply'},
 action_revision:str,operation_id:str,phase:str,effect_possible:bool,cleanup_complete:bool,
 output:nodeApplyResultSchema,error:nullable(error),trace:array({type:'object'})});
const progress=object({node:nullable(ref),execution,accepted_phases:array(phase),pending_phase:nullable(phase),effect_possible:bool,cleanup_complete:bool});
export const nodeJobResultSchema=object({operation_id:str,attempt:{type:'integer',minimum:1},state:values('running','settled'),
 cancel_requested:bool,server_stop_requested:bool,progress:nullable(progress),outcome:nullable(outcome),error:nullable(error)});
export const deliveryJobResultSchema=object({operation_id:str,state:values('running','settled'),phase:str,upload_operation_id:str,
 status:values('authorizing','staging','uploading','verifying_size','ready','cancelling','cancelled','failed','uncertain'),bytes:integer,total_bytes:integer,percent:{type:'number',minimum:0,maximum:100},elapsed_ms:integer,deadline_at:integer,poll_after_ms:integer,
 outcome:nullable(object({status:values('SUCCEEDED','FAILED','NOT_APPLIED','AMBIGUOUS'),upload_operation_id:str,
  destination:str,bytes:integer,sha256:str,verification_id:str,cleanup_complete:bool,upload_completion_verified:bool,
  code:str,effect_possible:bool},['status'],true)),error:nullable(object({code:str,message:str},['message'],true))},['operation_id','state','phase','upload_operation_id','outcome','error']);
