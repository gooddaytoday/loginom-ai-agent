import {createHash} from 'node:crypto';
import {createStepState,followStepProgress} from './step-progress.mjs';
import {NODE_READ_MODE} from './node-read-contract.mjs';

const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'
 ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const digest=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const checkId=id=>{if(typeof id!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(id))throw Error('Stable node operation ID required');};

// Host lifecycle only: a wait timeout never aborts the worker or starts another
// operation. The original runtime retains the mutation gate through cleanup.
export function createNodeOperationRunner({run,validate,progress,admitResume}) {
 const jobs=new Map();
 let closing=false;
 const find=id=>{checkId(id);const job=jobs.get(id);if(!job)throw Error('Unknown node operation');return job;};
 const snapshot=job=>structuredClone({operation_id:job.id,attempt:job.attempt,state:job.state,
  cancel_requested:job.controller.signal.aborted,server_stop_requested:job.stopController.signal.aborted,
  progress:progress(job.id),outcome:job.outcome??null,error:job.error??null});
 const launch=(request,signature,attempt,resume,previous,{scanReceipt=previous?.scanReceipt,readDefaults=previous?.readDefaults,continuation}={})=>{
  const job={id:request.operation_id,request:structuredClone(request),scanReceipt:structuredClone(scanReceipt),
   readDefaults:structuredClone(readDefaults),signature,attempt,state:'running',controller:new AbortController(),stopController:new AbortController()};
  const step=job.step=createStepState('waiting',request.target?.type);
  jobs.set(job.id,job);
  followStepProgress(step);
  // Claim the local ID before calling run, including its synchronous validation.
  // Both rejection and success settle this promise; no unhandled background error.
  let execution;
  try{execution=step.run(()=>run(request,{signal:job.controller.signal,stopSignal:job.stopController.signal,resume,
   scanReceipt:job.scanReceipt,...(continuation?{continuation}:{})}));}catch(error){execution=Promise.reject(error);}
  job.completion=Promise.resolve(execution).then(
   outcome=>{job.outcome=structuredClone(outcome);job.state='settled';},
   error=>{
    // A refused continuation is not a new browser outcome. Keep the original
    // checkpoint and uncertainty so status/wait still expose a recovery route.
    job.outcome=previous?.outcome?structuredClone(previous.outcome):null;
    job.error={code:'NODE_WORKER_REJECTED',message:String(error.message).slice(0,1000),
     ...(job.outcome?.error?{original_error:structuredClone(job.outcome.error)}:{})};
    job.state='settled';
   });
  return snapshot(job);
 };
 return Object.freeze({
  has:id=>jobs.has(id),
  verificationRequest(id){
   const request=jobs.get(id)?.request;
   return request&&{kind:'node',execute:request.finish==='execute',tableRead:!!request.read?.ports?.length};
  },
  readSelection(id){
   const job=jobs.get(id),request=job?.request;
   if(request?.mode===NODE_READ_MODE)
    return {ports:[...request.read.ports],variablePorts:[...(request.read.variable_ports??[])],
     ...(job.readDefaults&&{defaults:structuredClone(job.readDefaults)})};
  },
  workflow(id){
   const request=jobs.get(id)?.request;
   return request?.workflow_ref?structuredClone({document_id:request.document_id,workflow_ref:request.workflow_ref}):null;
  },
  get busy(){return [...jobs.values()].some(job=>job.state==='running');},
  get active(){const job=[...jobs.values()].find(job=>job.state==='running');return job?snapshot(job):null;},
  get unsettled(){return [...jobs.values()].some(job=>job.state==='running'||job.outcome?.status==='AMBIGUOUS'
    ||job.outcome?.effect_possible===true&&job.outcome?.cleanup_complete!==true);},
  start(request,{resume=false,scanReceipt,readDefaults,continuation}={}) {
   if(closing)throw Error('Node operation runner is closing');
   request=structuredClone(request);checkId(request.operation_id);
   if(resume&&Object.keys(request).length===1)request=structuredClone(find(request.operation_id).request);
   const old=jobs.get(request.operation_id);
   const signature=digest({request,handler_revision:validate(request,{fresh:!old&&!resume})});
   if(old) {
    if(old.signature!==signature)throw Error('Node operation ID was used with different parameters');
    if(!resume||old.state==='running'||old.outcome?.status==='SUCCEEDED'||old.outcome?.output?.execution?.status==='cancelled'
      ||old.outcome?.status==='FAILED'&&old.outcome.cleanup_complete===true&&old.outcome.output?.execution?.status==='failed'
        &&old.outcome.output.execution.failure_verified===true)return snapshot(old);
    if([...jobs.values()].some(job=>job.state==='running'))throw Error('Another node operation is running');
    // Заведомо невозможное продолжение отклоняется до новой попытки: иначе
    // вызывающий видит running, а воркер тут же отвечает NODE_WORKER_REJECTED.
    admitResume?.(request.operation_id);
    return launch(request,signature,old.attempt+1,true,old,{continuation});
   }
   if(resume)throw Error('Cannot resume an unknown node operation');
   if([...jobs.values()].some(job=>job.state==='running'))throw Error('Another node operation is running');
   return launch(request,signature,1,false,undefined,{scanReceipt,readDefaults});
  },
  // A verified runtime release replaces the retained AMBIGUOUS outcome of a
  // settled job. It never starts work or touches a running job.
  settle(id,outcome) {
   const job=find(id);
   if(job.state!=='settled')throw Error('Only a settled node job can receive a released outcome');
   job.outcome=structuredClone(outcome);delete job.error;
   return snapshot(job);
  },
  status(id){return snapshot(find(id));},
  async wait(id,{timeoutMs=1000,signal}={}) {
   const job=find(id);
   if(!Number.isInteger(timeoutMs)||timeoutMs<0||timeoutMs>60000)throw Error('Node wait timeout must be 0..60000 ms');
   signal?.throwIfAborted();
   if(job.state!=='running'||timeoutMs===0)return snapshot(job);
   followStepProgress(job.step);
   let timer,onAbort;
   const interrupted=new Promise((resolve,reject)=>{
    timer=setTimeout(resolve,timeoutMs);
    if(signal){onAbort=()=>reject(signal.reason??new Error('Node wait cancelled'));signal.addEventListener('abort',onAbort,{once:true});}
   });
   try{await Promise.race([job.completion,interrupted]);return snapshot(job);}
   finally{clearTimeout(timer);if(onAbort)signal.removeEventListener('abort',onAbort);}
  },
  stop(id) {
   const job=find(id);
   if(job.stopController.signal.aborted||job.state!=='running')return snapshot(job);
   const state=progress(job.id);
   // A long run is launched and holds its node before its process is identified: the driver identifies it for the stop.
   const launched=['target','finish','materialization_start'].includes(state?.pending_phase)&&!!state.execution?.started_at;
   if(!launched&&!['execute','materialization_execute'].includes(state?.pending_phase)||state.execution?.status!=='pending'||!launched&&!state.execution.execution_id)
    throw Error('Server stop requires an identified execution currently being awaited');
   job.stopController.abort(new Error('Server node stop requested'));
   return snapshot(job);
  },
  cancel(id) {
   const job=find(id);
   if(job.state==='running')job.controller.abort(new Error('Local node cancellation requested'));
   return snapshot(job);
  },
  async close() {
   closing=true;
   const active=[...jobs.values()].filter(job=>job.state==='running');
   // Local cancellation never sends native Stop or settles an unknown effect.
   // The worker retains its original deadline and gate until its receipt lands.
   for(const job of active)job.controller.abort(new Error('Local node shutdown requested'));
   await Promise.all(active.map(job=>job.completion));
  },
 });
}
