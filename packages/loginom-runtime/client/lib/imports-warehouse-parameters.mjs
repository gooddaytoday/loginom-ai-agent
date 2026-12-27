export function normalizeWarehouseGuid(value){
 const match=typeof value==='string'&&/^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
 return match&&Boolean(match[1])===Boolean(match[3])?match[2].toLowerCase():null;
}

export const WAREHOUSE_AGGREGATIONS = ['sum','min','max','avg','count'];
const text=(maxLength,description)=>({type:'string',minLength:1,maxLength,description});
const closed=(properties,required=[])=>({type:'object',additionalProperties:false,properties,required});
const aggregation={type:'string',enum:WAREHOUSE_AGGREGATIONS,description:'Native fact aggregation.'};
export const warehouseImportParametersSchema=closed({
 warehouse:closed({
  connection_id:text(38,'GUID of an existing Firebird DW card in the current module. Prefer the GUID returned by dock_connection_warehouse.'),
  connection_label:text(256,'Exact unique label of that card. Use one selector. Existing linked nodes can omit both.'),
  object_id:text(128,'Exact technical DW object ID in the process or dimension group, e.g. SALES or PRODUCT.'),
  fields:{type:'array',minItems:1,maxItems:80,description:'Ordered output leaves. Select a fact once and list its aggregations.',items:closed({
   field:text(256,'Exact technical leaf name or UI leaf path separated by > (e.g. Product>Product).'),
   aggregations:{type:'array',minItems:1,maxItems:5,uniqueItems:true,items:aggregation},
  },['field'])},
  output_columns:{type:'array',minItems:1,maxItems:80,description:'Complete final column order. Use the same field strings as fields; one column per selected aggregation or leaf.',items:closed({
   source_field:text(256,'Field selector from fields.'),aggregation,name:text(200,'Output technical name.'),label:text(200,'Output display label.'),
  },['source_field','name','label'])},
 },['object_id','fields']),
});
warehouseImportParametersSchema.description='Firebird DW read-only import. For an existing linked node, parameters:{} and finish:execute retain its settings. Keep inputs and mappings empty.';

const need=(value,message)=>{if(!value)throw Error('Warehouse import: '+message);};
const object=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
const clean=(value,max)=>typeof value==='string'&&value.length<=max&&value.trim().length>0&&!/\p{Cc}/u.test(value);
export const warehouseFieldKey=(name,aggregation=null)=>JSON.stringify([name,aggregation]);

export function unchangedWarehouseExecution(request){
 return request.target?.kind==='existing'&&['process','dimension'].includes(request.mode)&&request.finish==='execute'
  &&Object.keys(request.parameters??{}).length===0&&!request.inputs.length&&!request.mappings.length
  &&!(request.variable_inputs??[]).length;
}

export function validateWarehouseImportParameters(parameters,mode,request){
 need(['process','dimension'].includes(mode),'mode must be process or dimension');
 need(!request.inputs.length&&!(request.variable_inputs??[]).length,'do not supply table or variable inputs');
 need(!request.mappings.length&&!(request.bindings??[]).length,'use warehouse.output_columns for edits');
 need(request.read.ports.every(port=>port===0)&&!(request.read.variable_ports??[]).length,'only output 0 is available');
 need(object(parameters,['warehouse']),'only parameters.warehouse is supported');
 if(!Object.hasOwn(parameters,'warehouse')){
  need(request.target.kind==='existing','a new node requires warehouse settings');
  need(unchangedWarehouseExecution({...request,parameters,mode}),'empty parameters require finish:execute');
  return;
 }
 const settings=parameters.warehouse;
 need(object(settings,Object.keys(warehouseImportParametersSchema.properties.warehouse.properties)),'unsupported warehouse setting');
 const selectors=['connection_id','connection_label'].filter(key=>Object.hasOwn(settings,key));
 need(selectors.length<=1&&(request.target.kind==='existing'||selectors.length===1),'supply exactly one connection selector for a new node');
 if(selectors[0]==='connection_id')need(normalizeWarehouseGuid(settings.connection_id),'connection_id must be a GUID');
 if(selectors[0]==='connection_label')need(clean(settings.connection_label,256),'invalid connection_label');
 need(clean(settings.object_id,128)&&!/[>;|]/.test(settings.object_id),'invalid object_id');
 need(Array.isArray(settings.fields)&&settings.fields.length>0&&settings.fields.length<=80,'fields must be a nonempty ordered list');
 const selectorsSeen=new Set(), expected=new Set();
 for(const field of settings.fields){
  need(object(field,['field','aggregations'])&&clean(field.field,256)&&!selectorsSeen.has(field.field),'fields require unique leaf selectors');
  selectorsSeen.add(field.field);
  const aggregates=field.aggregations;
  if(Object.hasOwn(field,'aggregations'))need(mode==='process'&&Array.isArray(aggregates)&&aggregates.length>0
   &&new Set(aggregates).size===aggregates.length&&aggregates.every(a=>WAREHOUSE_AGGREGATIONS.includes(a)),'invalid aggregations');
  for(const a of aggregates??[null])expected.add(warehouseFieldKey(field.field,a));
 }
 need(expected.size<=80,'at most 80 output columns are supported');
 if(!Object.hasOwn(settings,'output_columns'))return;
 const columns=settings.output_columns;
 need(Array.isArray(columns)&&columns.length===expected.size,'output_columns must list every output exactly once');
 const names=new Set();
 for(const column of columns){
  need(object(column,['source_field','aggregation','name','label'])&&clean(column.name,200)&&clean(column.label,200),'invalid output column');
  need(!Object.hasOwn(column,'aggregation')||WAREHOUSE_AGGREGATIONS.includes(column.aggregation),'invalid output aggregation');
  const key=warehouseFieldKey(column.source_field,column.aggregation);
  need(expected.delete(key),'output_columns must list every output exactly once');
  const name=column.name.toLowerCase();
  need(!names.has(name),'output names must be unique');
  names.add(name);
 }
}
