import {packageVariableBrowserCode, packageVariableOp, prepareVariable} from './package-variable.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const text = {type:'string'};
const bool = {type:'boolean'};
const fields = {document_id:STUDIO_ID_SCHEMA};
const rowSchema = studioObjectSchema({
  name:text, type:text, index:{type:'integer'}, display_name:text, description:text,
  hidden:bool, readonly:bool, is_null:bool, variant_type:text,
},['name','type']);

export const packageVariablesListOp = {
  ...packageVariableOp,
  mutates_package:false,
  tool:{
    name:'dock_package_variable_list',
    description:'Read definition properties and native command availability in the prepared writable package. An optional filter matches a substring of the display label ignoring case. Returns the order and NULL state without variable values.',
    inputSchema:studioObjectSchema({operation_id:STUDIO_ID_SCHEMA,...fields,filter:{type:'string',minLength:1,maxLength:128}},
      ['operation_id','document_id']),
    annotations:{...packageVariableOp.tool.annotations,readOnlyHint:true},
  },
  action:{
    ...packageVariableOp.action,action_key:'package.variable.list',capability:'package.variable.list',
    output_schema:studioObjectSchema({
      ...fields,rows:{type:'array',maxItems:128,items:rowSchema},
      commands:studioObjectSchema({add:bool,clone:bool,edit:bool,copy:bool,paste:bool,move_up:bool,move_down:bool},[]),
    }),
  },
  prepare(request,context) {
    return prepareVariable(request,context,'list');
  },
  browserCode:task=>packageVariableBrowserCode(task,readPackageVariables),
  validateReceipt({parameters},{status,output}) {
    if (status==='SUCCEEDED' && output.document_id!==parameters.document_id)
      throw Error('Verified variables list belongs to a different document');
  },
  redactForLog(record) {
    const {parameters,output} = record;
    return {...record,
      ...(parameters && {parameters:{document_id:parameters.document_id}}),
      ...(output?.rows && {output:{document_id:output.document_id,row_count:output.rows.length}}),
    };
  },
};

function readPackageVariables({parameters,types,rows,root,native,all}) {
  const typeNames = Object.keys(types);
  const matching = parameters.filter===undefined ? rows
    : rows.filter(row=>row.DisplayName?.toLowerCase().includes(parameters.filter.toLowerCase()));
  const output = {
    document_id:parameters.document_id,
    rows:matching.map(row=>({
      name:row.Name,type:typeNames[row.DataType-1],
      ...(Number.isInteger(row.Index) && {index:row.Index}),
      ...(typeof row.DisplayName==='string' && {display_name:row.DisplayName}),
      ...(typeof row.Description==='string' && {description:row.Description}),
      ...(typeof row.Hidden==='boolean' && {hidden:row.Hidden}),
      ...(typeof row.Readonly==='boolean' && {readonly:row.Readonly}),
      ...(Object.hasOwn(row,'DataValue') && {is_null:row.DataValue===null}),
      ...(row.DataType===types.variant && row.DataValue && row.DataValue[0]!==types.variant
        && {variant_type:typeNames[row.DataValue[0]-1]}),
    })),
    commands:{},
  };
  const controls = {add:'Add',clone:'Clone',edit:'Edit',copy:'Copy',paste:'Paste',move_up:'MoveUp',move_down:'MoveDown'};
  for (const [command,suffix] of Object.entries(controls)) {
    const elements = all('[data-tid$="PackageVariablesForm;btn'+suffix+'"]',root);
    const cmp = elements.length===1 && native(elements[0]);
    if (cmp && typeof cmp.isDisabled==='function')
      output.commands[command] = !cmp.isDisabled();
  }
  if (output.rows.length>128 || new TextEncoder().encode(JSON.stringify(output)).length>20_000)
    throw Error('Package variable list exceeds the receipt budget');
  return output;
}
