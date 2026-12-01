import {alignReadSchema} from './node-read-contract.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from './user-preview-budget.mjs';

// A full native read (read.coverage=full) binds its complete exact table to the
// execution in binding. Both the delivered rows and their count use this one
// provenance check; without it only the ordinary sample counts as read.
export function deliveredOutputRows(port,executionId) {
 return typeof executionId==='string'&&!!executionId&&port?.exact_table?.complete===true
  &&port.exact_table.rows?.length===port.row_count&&port.binding?.port_guid===port.port_guid
  &&port.binding.execution?.status==='completed'&&port.binding.execution.execution_id===executionId
  ?port.exact_table.rows:port?.sample;
}

// Only the projection of delivered rows accepts a full read; a live reread and
// a linked input still require the ordinary port source.
export function confirmedTablePort(port,executionId,{fullRead=false}={}) {
 const bound=port?.freshness_basis==='completed_execution_port_source'
  ||fullRead&&Array.isArray(port?.exact_table?.rows)&&deliveredOutputRows(port,executionId)===port.exact_table.rows;
 return typeof executionId==='string'&&!!executionId&&port?.fresh===true&&bound&&port.execution_id===executionId
  &&typeof port.port_guid==='string'&&!!port.port_guid&&Number.isSafeInteger(port.port)&&port.port>=0
  &&Number.isSafeInteger(port.row_count)&&port.row_count>=0&&Array.isArray(port.schema)
  &&Array.isArray(port.sample)&&port.sample.length<=Math.min(100,port.row_count);
}

// Credentials are text. A numeric, boolean or date column named after them (a
// token count, a password length) holds no secret and keeps its delivered rows.
export function sensitiveOutputColumn(column) {
 if(['integer','real','boolean','datetime'].includes(column.type))return false;
 return [column.name,column.label].some(name=>{
  if(typeof name!=='string')return false;
  const words=name.replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2');
  return /password|passwd|token(?!i[sz](?:e|ing|ation))|(?:api|access|private).?key|authorization|cookie|credential|пароль|токен/iu.test(words)
   || /secret(?:s|key|value)?(?=$|[^\p{L}])/iu.test(words)
   || /^ключ$/iu.test(words.trim())
   || /(?:^|[^\p{L}\p{N}])(?:pwd|pass|ключ[^\p{L}\p{N}]+(?:api|доступа)|секретн\p{L}*[^\p{L}\p{N}]+ключ)(?=$|[^\p{L}\p{N}])/iu.test(words);
 });
}

const cellPayloadFields=['value','decimal','display_text','timezone','native'];
const cellMetadataFields=new Set(['type','cell_type','is_null','precision','representation','non_finite']);

export function redactOutputRows(rows,schema,redactor) {
 // The reader owns the cell schema. Only the payload enters the redactor,
 // with all rows in one batch so discovered secrets apply across cells.
 const payload=rows.map(row=>row.map(cell=>cellPayloadFields.map(field=>cell[field])));
 const cleaned=redactor.redact(payload,{preserveJsonText:true,preserveUnredacted:true});
 if(!Array.isArray(cleaned))return null;
 const sensitive=schema.map(sensitiveOutputColumn);
 return cleaned.map((row,rowIndex)=>row.map((values,columnIndex)=>{
  const original=rows[rowIndex][columnIndex];
  // A variant cell with a confirmed non-text subtype holds no credential.
  if(sensitive[columnIndex]&&original.is_null!==true&&!['integer','real','boolean','datetime'].includes(original.cell_type))
   return {type:original.type,is_null:false,value:'[redacted]'};
  const cell=Object.fromEntries(Object.entries(original).flatMap(([field,value])=>{
   const index=cellPayloadFields.indexOf(field);
   if(index>=0)return [[field,values[index]]];
   return cellMetadataFields.has(field)?[[field,value]]:[];
  }));
  if(Object.hasOwn(cell,'native')&&JSON.stringify(cell)!==JSON.stringify(original)){
   const {native,...visible}=cell;
   return visible;
  }
  return cell;
 }));
}

export function sampleFromReceipt(port,result,redactor) {
 const output=result?.output;
 if(result?.verified!==true||result.cleanup_complete!==true||!confirmedTablePort(output,port.execution_id)
  ||output.port_guid!==port.port_guid||output.port!==port.port||output.row_count!==port.row_count)return null;
 if(output.schema.some((column,index)=>column.name!==port.schema[index]?.name))return null;
 try{alignReadSchema(output.schema,port.schema);}catch{return null;}
 const rows=redactOutputRows(output.sample,output.schema,redactor);
 if(!rows)return null;
 const targetRows=Math.min(100,port.row_count);
 let bytes=2,length=0;
 for(const row of rows.slice(0,targetRows)){
  bytes+=Buffer.byteLength(JSON.stringify(row),'utf8')+Number(length>0);
  if(bytes>USER_PREVIEW_WIRE_BUDGET)break;
  length++;
 }
 return {rows:rows.slice(0,length),...(length<targetRows?{limitation:'preview_limit'}:{})};
}
