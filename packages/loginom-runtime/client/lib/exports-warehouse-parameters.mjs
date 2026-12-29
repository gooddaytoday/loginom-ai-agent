import {normalizeWarehouseGuid,warehouseImportParametersSchema} from './imports-warehouse-parameters.mjs';

const closed=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
const name=(maxLength,description)=>({type:'string',minLength:1,maxLength,description});
const objectId=/^[^>;|\p{Cc}]+$/u;
export const warehouseExportParametersSchema=closed({warehouse:closed({
 connection_id:{...warehouseImportParametersSchema.properties.warehouse.properties.connection_id,
  description:'GUID of the Firebird DW card in the current module.'},
 object_id:{...name(128,'Exact technical name of the DW dimension, e.g. PRODUCT_EXPORT.'),pattern:'^[^>;|\\u0000-\\u001f\\u007f-\\u009f]+$'},
 links:{type:'array',minItems:1,maxItems:80,description:'Complete manual links, including the dimension key.',
  items:closed({source_column:name(256,'Exact input column name.'),target_field:name(256,'Exact DW field name.')})},
})});

const need=(value,message)=>{if(!value)throw Error('Warehouse export: '+message);};
const hasExactly=(value,schema)=>value&&typeof value==='object'&&!Array.isArray(value)
 &&Object.keys(value).length===schema.required.length&&schema.required.every(key=>Object.hasOwn(value,key));
const clean=(value,max)=>typeof value==='string'&&value.length<=max&&value.trim().length>0&&!/\p{Cc}/u.test(value);

export function validateWarehouseExportParameters(parameters,mode,request){
 need(mode==='dimension','mode must be dimension');
 need(['done','execute'].includes(request.finish),'choose done to configure or execute to write once');
 need(request.inputs.length<=1&&(request.inputs.length===1||request.target.kind==='existing')
  &&request.inputs.every(input=>input.input===0),'requires one table at logical input 0 (native Input_Data-1)');
 need(!request.variable_inputs?.length&&!request.mappings.length&&!request.bindings?.length,'use only warehouse.links for manual mappings');
 need(!request.read.ports.length&&!request.read.variable_ports?.length&&!request.read.sample_rows
  &&!request.read.require_exact_numbers,'there are no readable output ports');
 const schema=warehouseExportParametersSchema;
 need(hasExactly(parameters,schema)&&hasExactly(parameters.warehouse,schema.properties.warehouse),
  'warehouse requires connection_id, object_id and links only');
 const {connection_id,object_id,links}=parameters.warehouse;
 need(normalizeWarehouseGuid(connection_id),'connection_id must be a GUID');
 need(clean(object_id,128)&&objectId.test(object_id),'invalid object_id');
 need(Array.isArray(links)&&links.length>0&&links.length<=80,'links must be a nonempty list of at most 80 mappings');
 const sources=new Set(),targets=new Set();
 for(const link of links){
  need(hasExactly(link,schema.properties.warehouse.properties.links.items)
   &&clean(link.source_column,256)&&clean(link.target_field,256),'invalid manual link');
  const source=link.source_column.toLowerCase(),target=link.target_field.toLowerCase();
  need(!sources.has(source)&&!targets.has(target),'each source and target must occur once');
  sources.add(source);targets.add(target);
 }
}
