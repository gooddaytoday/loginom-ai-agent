import {alignReadSchema} from './node-read-contract.mjs';
import {USER_PREVIEW_WIRE_BUDGET} from './user-preview-budget.mjs';

// A full native read (read.coverage=full) binds its complete exact table to the
// execution in binding. Only the projection of delivered rows accepts it; a
// live reread and a linked input still require the ordinary port source.
export function confirmedTablePort(port,executionId,{fullRead=false}={}) {
 const bound=port?.freshness_basis==='completed_execution_port_source'
  ||fullRead&&port?.exact_table?.complete===true&&port.exact_table.rows?.length===port.row_count
   &&port.binding?.port_guid===port.port_guid&&port.binding.execution?.status==='completed'
   &&port.binding.execution.execution_id===executionId;
 return typeof executionId==='string'&&!!executionId&&port?.fresh===true&&bound&&port.execution_id===executionId
  &&typeof port.port_guid==='string'&&!!port.port_guid&&Number.isSafeInteger(port.port)&&port.port>=0
  &&Number.isSafeInteger(port.row_count)&&port.row_count>=0&&Array.isArray(port.schema)
  &&Array.isArray(port.sample)&&port.sample.length<=Math.min(100,port.row_count);
}

// Credentials are text. Real, boolean and date columns hold none; an integer
// column (a PIN, a one-time code) does unless its name counts or measures them.
export function sensitiveOutputColumn(column) {
 if(['real','boolean','datetime'].includes(column.type))return false;
 return [column.name,column.label].some(name=>{
  if(typeof name!=='string')return false;
  const words=name.replace(/(\p{Ll})(\p{Lu})/gu,'$1 $2');
  if(column.type==='integer'&&/(?:^|[^\p{L}])(?:count|counts|cnt|qty|quantity|total|used|usage|limit|length|len|size|tokens|количество|кол-во|число|длина|токенов)(?=$|[^\p{L}])/iu.test(words))return false;
  return /password|passwd|token(?!i[sz](?:e|ing|ation))|(?:api|access|private).?key|authorization|cookie|credential|пароль|токен/iu.test(words)
   || /secret(?:s|key|value)?(?=$|[^\p{L}])/iu.test(words)
   || /^ключ$/iu.test(words.trim())
   || /(?:^|[^\p{L}\p{N}])(?:pwd|pass|ключ[^\p{L}\p{N}]+(?:api|доступа)|секретн\p{L}*[^\p{L}\p{N}]+ключ)(?=$|[^\p{L}\p{N}])/iu.test(words);
 });
}

export function redactOutputRows(rows,schema,redactor) {
 const cleaned=redactor.redact(rows,{preserveJsonText:true,preserveUrls:true});
 if(!Array.isArray(cleaned))return null;
 const sensitive=schema.map(sensitiveOutputColumn);
 return cleaned.map((row,rowIndex)=>row.map((cell,columnIndex)=>{
  if(sensitive[columnIndex]&&cell.is_null!==true)return {type:cell.type,is_null:false,value:'[redacted]'};
  if(Object.hasOwn(cell,'native')&&JSON.stringify(cell)!==JSON.stringify(rows[rowIndex][columnIndex])){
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
