import {createHash} from 'node:crypto';

// Every call of the browser server is a program of its own: the server compiles its text in a new vm context, and V8 keeps the text and
// the compiled code in its cache. The same half a megabyte of our functions went with each call and the process of a conversation grew by
// gigabytes. Now a function goes once per page and stays there; a call carries a reference to it and its own arguments.
// Only for functions that run in the browser server and take the page as an argument: a function for the Loginom window is sent as text.
const store="page[Symbol.for('loginom-dock.code-library.v1')]";
const missing=JSON.stringify({code_library:'missing'});
const bodies=response=>(response?.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text);
const isMissing=response=>bodies(response).some(text=>text.startsWith('### Result\n'+missing));

// The server also keeps every network request of the page until a navigation, and Loginom never navigates.
const trim=`const tab=page[Object.getOwnPropertySymbols(page).find(key=>key.description==='tabSymbol')];
  if(tab?._requests?.length>200){tab._requests.length=0;if(Array.isArray(tab._recentEventEntries))tab._recentEventEntries.length=0;}`;

// Runs in the browser server. A reading of the screen is one function of 436 KB for the Loginom window. As text it was parsed by the
// browser library and compiled by the window at every call. Now the window keeps it and a call carries a reference and its argument.
// Only the browser protocol holds the reference, the scripts of the page do not see it.
export function keepLargeFunctions(page){
  const name=Symbol.for('loginom-dock.page-functions.v1');
  if(page[name]||typeof page.evaluateHandle!=='function')return;
  const send=page.evaluate.bind(page),kept=page[name]=new Map();
  page.evaluate=async(fn,argument)=>{
    const source=typeof fn==='function'?String(fn):'';
    if(source.length<16384)return send(fn,argument);
    if(!kept.has(source))kept.set(source,page.evaluateHandle('('+source+')').catch(()=>undefined));
    const reference=await kept.get(source);
    if(reference)try{return await send(([run,value])=>run(value),[reference,argument]);}
    // Refused before the function started: the document changed, or the library dropped its oldest references. The library's own words
    // stand right after the name of the call; an error of the page has «Error: » there and is never run again.
    catch(error){if(!/^page\.evaluate: (?:JSHandles can be evaluated only in the context they were created|JSHandle is disposed|(?:arg\.handles\[0\]: )?no object with guid |(?:arg\.handles\[0\]: )?The object has been collected to prevent)/.test(String(error?.message)))throw error;}
    kept.delete(source);
    return send(fn,argument);
  };
}

export function withCodeLibrary(client,functions){
  const library=functions.map(fn=>{const source=fn.toString();return {source,key:createHash('sha256').update(source).digest('hex').slice(0,16)};});
  const sent=new Map(),call=client.callTool.bind(client);
  const send=({key,source},schema,options)=>{
    const code=`async page=>{(${store}??=new Map()).set(${JSON.stringify(key)},(${source}));(${keepLargeFunctions.toString()})(page);return 'kept';}`;
    const pending=call({name:'browser_run_code_unsafe',arguments:{code}},schema,options)
      .then(response=>response?.isError!==true&&bodies(response).some(text=>text.startsWith('### Result\n"kept"')));
    sent.set(key,pending);
    pending.then(kept=>{if(!kept)sent.delete(key);},()=>sent.delete(key));
    return pending;
  };
  client.callTool=async(request,schema,options)=>{
    const code=request?.name==='browser_run_code_unsafe'?request.arguments?.code:undefined;
    const used=typeof code==='string'?library.filter(({source})=>code.includes(source)):[];
    if(!used.length)return call(request,schema,options);
    let short=code;
    for(const {key,source} of used)short=short.split(source).join(`codeLibrary.get(${JSON.stringify(key)})`);
    short=`async page=>{const codeLibrary=${store};
  if(!${JSON.stringify(used.map(({key})=>key))}.every(key=>codeLibrary?.has(key)))return ${missing};
  ${trim}
  return (${short})(page);}`;
    // A new page has no library yet: such a call has not started, so it is sent again after the functions.
    for(let attempt=0;attempt<2;attempt++){
      const kept=await Promise.all(used.map(item=>sent.get(item.key)??send(item,schema,options))).catch(()=>[false]);
      if(!kept.every(Boolean))break;
      const response=await call({...request,arguments:{...request.arguments,code:short}},schema,options);
      if(!isMissing(response))return response;
      for(const {key} of used)sent.delete(key);
    }
    return call(request,schema,options);
  };
  return client;
}
