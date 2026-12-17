const need=(v,m)=>{if(!v)throw Error('Database import: '+m);};
const text=(maxLength,description)=>({type:'string',minLength:1,maxLength,description});
const sqliteExtensions='.db, .sqlite, .sqlite3, .db3, .s3db, .sl3, .sl2';
const sources=['database_path','connection_id','connection_label'];
const guid=/^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\})$/i;
const databaseProperties={
  database_path:text(512,'Exact SQLite file path in storage. Creates or reuses the module connection.'),
  connection_id:{...text(38,'GUID of an existing PostgreSQL connection in this module. Prefer for duplicate or auto labels.'),pattern:guid.source.replaceAll('[0-9a-f]','[0-9a-fA-F]')},
  connection_label:text(256,'Exact unique label of an existing PostgreSQL connection in this module.'),
  table:text(256,'mode=table: exact table/view or PostgreSQL schema.table. All fields in source order. No controls or semicolon.'),
  sql:text(8000,'mode=sql: one read-only SELECT. No WITH, writes, comments, parameters or macros. ORDER BY fixes order. PostgreSQL client filter blocks unquoted pg_*, lo_*, sequence, session-changing, dblink and XML query function calls. For server isolation use a read-only PostgreSQL role with restricted function privileges.'),
};
export const databaseImportParametersSchema={type:'object',additionalProperties:false,properties:{
 database:{type:'object',additionalProperties:false,properties:databaseProperties,
 oneOf:sources.map(key=>({type:'object',required:[key],additionalProperties:false,
  properties:{[key]:databaseProperties[key],table:databaseProperties.table,sql:databaseProperties.sql}})),
 description:'Exactly one source selector and table or sql. Passwords must stay in Studio. Existing {} keeps saved settings.'},
}};
// Tokens outside quoted literals/identifiers. The extended PostgreSQL list
// stays separate because SQLite permits some of these as unquoted names.
const WRITE=/\b(insert|update|delete|replace|upsert|create|drop|alter|attach|detach|pragma|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|load_extension)\b/i;
const POSTGRES_WRITE=/\b(into|truncate|grant|revoke|copy|call|do|execute|prepare|deallocate|set|reset|lock|listen|notify|unlisten|discard|checkpoint|cluster|comment|refresh|merge|reassign|security|import|explain)\b|\b(for\s+(?:key\s+)?share)\b/i;
const POSTGRES_FUNCTION=/\b(pg_\w+|lo_\w+|dblink\w*|set_config|setval|nextval|currval|lastval|txid_current\w*|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*)\s*\(/i;
const unquote=(sql,postgres)=>sql.replace(postgres?/'(?:[^']|'')*'|"(?:[^"]|"")*"/g:/'(?:[^']|'')*'|"(?:[^"]|"")*"|\x60(?:[^\x60]|\x60\x60)*\x60|\[[^\]]*\]/g,' q ');
function postgresCallRefusal(sql){
 const callSurface=sql.replace(/'(?:[^']|'')*'|(\bu&)?"((?:[^"]|"")*)"/gi,(_,unicode,name)=>{
  if(unicode)return ' U&" ';
  return /^\w+$/.test(name??'')?' '+name+' ':' q ';
 });
 if(/\bu&"/i.test(callSurface))return 'PostgreSQL Unicode-escaped identifiers are refused';
 const call=callSurface.match(POSTGRES_FUNCTION)?.[1];
 if(call)return 'PostgreSQL function call '+JSON.stringify(call)+' is refused';
}
export function readOnlySelect(sql,postgres=true){
 if(typeof sql!=='string'||sql.length>8000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(sql)||postgres&&sql.includes('\\'))return false;
 const bare=unquote(sql,postgres);
 if((postgres?/['"\x60]/:/['"\x60[\]]/).test(bare)||/--|\/\*|\*\//.test(bare))return false;
 const body=bare.trim().replace(/;\s*$/,'');
 return /^select\b/i.test(body)&&!body.includes(';')&&!WRITE.test(body)
  &&!(postgres&&(POSTGRES_WRITE.test(body)||postgresCallRefusal(sql)))
  &&!/[:@$?]\w*/.test(body.replace(/::/g,''))&&!/%\w+%/.test(body);
}
// Reason text only; readOnlySelect alone decides.
export function sqlRefusal(sql,postgres=true){
 const bare=typeof sql==='string'?unquote(sql,postgres):'';
 if(/^\s*with\b/i.test(bare))return 'WITH is refused, even a reading one; write one SELECT with subqueries';
 const refusal=postgres&&typeof sql==='string'&&postgresCallRefusal(sql);
 if(refusal)return refusal;
 const word=bare.match(WRITE)?.[0]??(postgres?bare.match(POSTGRES_WRITE)?.[0]:undefined);
 if(word)return 'word '+JSON.stringify(word)+' outside quotes is refused; quote a column or table with that name ("'+word+'")';
 return 'sql must be exactly one read-only SELECT without comments, parameters, macros or a second statement';
}
export function validateDatabaseImportPath(path){
 need(typeof path==='string'&&path.length<=512&&/^\/(?!\/)/.test(path)&&/\.(?:db|sqlite|sqlite3|db3|s3db|sl3|sl2)$/i.test(path)
  &&!/[|*?%\\\x00-\x1f]/.test(path)&&path.split('/').slice(1).every(s=>s&&s!=='.'&&s!=='..'),
  `database_path must be one absolute storage path of a SQLite file with an allowed extension (${sqliteExtensions})`);
 return path;
}
export function validateDatabaseImportParameters(p,mode,r){
 need(['table','sql'].includes(mode),'mode must be table or sql');
 need(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>k==='database'),'only parameters.database is supported');
 const d=p.database;
 if(d===undefined)need(r.target?.kind==='existing','a new import requires a database source and table (mode table) or sql (mode sql)');
 else{
  need(d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).every(k=>[...sources,'table','sql'].includes(k)),
   'database accepts database_path, connection_id, connection_label, table and sql only');
  need(sources.filter(key=>Object.hasOwn(d,key)).length===1,'specify exactly one of database_path, connection_id or connection_label');
  const postgres=!Object.hasOwn(d,'database_path');
  if(!postgres)validateDatabaseImportPath(d.database_path);
  else if(Object.hasOwn(d,'connection_id'))
   need(typeof d.connection_id==='string'&&guid.test(d.connection_id),'connection_id must be a PostgreSQL connection GUID');
  else need(typeof d.connection_label==='string'&&d.connection_label.trim().length>0&&d.connection_label.length<=256
   &&!/[\x00-\x1f\x7f-\x9f]/.test(d.connection_label),'connection_label must be one exact PostgreSQL connection label');
  if(mode==='table'){
   need(d.sql===undefined&&typeof d.table==='string'&&d.table.trim()===d.table&&d.table.length>0&&d.table.length<=256&&!/[\x00-\x1f\x7f-\x9f;]/.test(d.table),'mode table requires one exact table or view name and no sql');
  }else{
   need(d.table===undefined&&typeof d.sql==='string','mode sql requires sql and no table');
   need(readOnlySelect(d.sql,postgres),'sql must be exactly one read-only SELECT without comments, parameters, macros or a second statement ('+sqlRefusal(d.sql,postgres)+'); nothing was changed');
  }
 }
 need(r.inputs.length===0&&!(r.variable_inputs??[]).length,'import has no table input; connect nothing to it');
 need(r.mappings.length===0,'output mapping edits are outside this stage');
 need(['done','execute','close'].includes(r.finish)&&r.read.ports.length<=1&&r.read.ports.every(port=>port===0),'only output 0 is available');
 need(r.finish==='execute'||r.read.ports.length===0,'reading output 0 requires finish execute');
}
