// Loginom's client reports its own uncaught failure in a window that asks nothing: «OK» is its only answer and changes nothing.
// A person who does not know Loginom cannot judge it, so the product closes it. Every other window stays the person's.
const buttons=['Технические подробности','Сообщить об ошибке','OK'];
// The words of the JavaScript engine alone. Loginom puts failed formulas, data sources and the code of a JavaScript node into
// the same box, with a text of its own or with the class of the error in front.
const shapes=[
 "Cannot (?:read|set) propert(?:y|ies) (?:'[^']*' )?of (?:null|undefined)(?: \\((?:reading|setting) '[^']*'\\))?",
 '[\\w$.]+ is not a function',
];

async function closeClientErrorWindow(page,{origin,build,document_id,buttons,shapes,answered}) {
 const look=()=>page.evaluate(({origin,build,document_id,buttons,shapes})=>{
  const own=(o,k)=>o&&Object.getOwnPropertyDescriptor(o,k)?.value;
  const visible=e=>{const b=e.getBoundingClientRect();return b.width>0&&b.height>0&&getComputedStyle(e).visibility!=='hidden';};
  const words=text=>(text??'').replace(/\s+/g,' ').trim();
  const box=own(own(globalThis.bg?.ext?.errormessage?.ErrorMsg,'FInstance'),'FMessageBox'),root=own(own(box,'el'),'dom');
  if(!root?.isConnected||!visible(root))return {status:[...document.querySelectorAll('[role="dialog"]')].some(visible)?'other':'absent'};
  const other={status:'other'},tid=root.getAttribute('data-tid')??'',prepared=globalThis.__loginomDockPreparationV1;
  if(location.origin!==origin||globalThis.bg.app?.Version!==build||globalThis.Ext?.getCmp?.(root.id)!==box||!/^msgbox(?:-\d+)?$/.test(tid)
   ||document_id&&(prepared?.document!==document||prepared.id!==document_id))return other;
  if([...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box')].some(e=>visible(e)&&!root.contains(e)&&e.getAttribute('data-tid')!=='toast')
   ||[...document.querySelectorAll('.bg-mask-message,.x-mask-msg')].some(visible))return other;
  const title=words([...root.querySelectorAll('[role="heading"],.x-title-text')].find(visible)?.textContent);
  const answers=[...root.querySelectorAll('[data-tid*=";tlb;"]')].filter(visible).map(e=>e.getAttribute('data-tid'));
  const labels=[...new Set([...root.querySelectorAll('[data-tid*=";tlb;"],.x-btn')].filter(visible).map(e=>words(e.textContent)).filter(Boolean))];
  if(title!=='Loginom '+build||!answers.length||answers.some(answer=>answer!==tid+';tlb;ok')
   ||labels.length!==buttons.length||buttons.some(label=>!labels.includes(label)))return other;
  let text=words(root.innerText);
  if(text.startsWith(title))text=text.slice(title.length).trim();
  for(const label of [...labels].reverse())if(text.endsWith(label))text=text.slice(0,-label.length).trim();
  return text.length<=300&&shapes.some(shape=>new RegExp('^(?:'+shape+')$').test(text))?{status:'client_error',text,ok:tid+';tlb;ok'}:other;
 },{origin,build,document_id,buttons,shapes});
 const seen=await look();
 if(seen.status!=='client_error')return seen;
 const {text}=seen;
 if(answered.includes(text))return {status:'returned',text};
 // The click checks again that this very button is there and nothing covers it. It is given once, whatever comes of it.
 try{await page.locator('[data-tid='+JSON.stringify(seen.ok)+']').click({timeout:1500});}catch{ /* The window itself shows the outcome. */ }
 let gone=0;
 for(const until=Date.now()+2000;Date.now()<until;await page.waitForTimeout(50)){
  const now=await look();
  if(now.status!=='client_error')gone||=Date.now();
  else if(gone)return {status:'returned',text:now.text};
  if(gone&&Date.now()-gone>=500)return {status:'closed',text};
 }
 return {status:'returned',text};
}

export const makeClientErrorCode=({origin,build,document_id,answered})=>
 `async page=>(${closeClientErrorWindow.toString()})(page,${JSON.stringify({origin,build,document_id,buttons,shapes,answered})})`;

// One «OK» for one error in one step, inspection or release (`fresh` begins the next one), and never more than three.
export async function answerClientError(operation,{run,record,origin,build,moment='step',fresh=false}) {
 if(operation.transportUncertain)return null;
 if(fresh)operation.clientErrorsAnswered=[];
 const answered=operation.clientErrorsAnswered??=[];
 if(answered.length>=3)return null;
 const document_id=(operation.checkpoint??operation.nodeApply?.request??operation.parameters)?.document_id;
 let seen;
 try{seen=await run(makeClientErrorCode({origin,build,document_id,answered}));}catch{return null;}
 if(!['closed','returned'].includes(seen?.status))return null;
 const {status,text}=seen;
 // The one that a step found before it began is not the step's own.
 if(moment!=='start'&&!answered.includes(text))answered.push(text);
 (operation.clientErrors??=[]).push({status,text});
 await record({operation_id:operation.id,phase:'client_error_window',moment,status,text});
 return {status,text};
}

export const clientErrorNote=({status,text})=>status==='closed'
 ?'Loginom\'s own client failed with «'+text+'»; Dock closed that window with «OK», which changes nothing, so nobody has to answer it.'
 :'The same failure of Loginom\'s own client, «'+text+'», came back right after «OK», so Dock stopped and does not press it again.';
export const clientErrorNotes=operation=>[...new Set((operation?.clientErrors??[]).map(clientErrorNote))];
// `told` holds the warnings that the same reply already carries.
export const withClientErrors=(operation,output,told=[])=>{
 const notes=clientErrorNotes(operation).filter(note=>!told?.includes(note));
 return notes.length?{...output,warnings:[...output?.warnings??[],...notes]}:output;
};

// Captions and ports follow the settings that this step itself may have changed; its nodes and links do not.
export function sameScheme(before,after) {
 if(before?.complete!==true||after?.complete!==true)return false;
 const shape=graph=>JSON.stringify([graph.nodes.map(n=>n.ref.node_id+'|'+n.type).sort(),
  ...['links','variable_links','rest_connection_links'].map(key=>(graph[key]??[])
   .map(({source,output,target,input,kind})=>[source,output,target,input,kind??''].join('|')).sort()),graph.foreign_links?.length??0]);
 return shape(before)===shape(after);
}
export const lastKnownScheme=operation=>operation.targetPhase?.final_graph??operation.targetPhase?.last_graph??operation.targetPhase?.baseline
 ??operation.preTargetGraph??operation.sourceReadGraph??operation.sourceCheck?.graph;
