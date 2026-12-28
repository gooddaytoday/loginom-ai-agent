import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile, stat } from "node:fs/promises"

// Actual Node IPC, live sockets and a private profile; bridge ACKs are boundary
// inputs only. No browser/Loginom/package-cleanup proof is asserted here.
const CHILD = `
import {createServer} from 'node:net';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
const {closeManagedResources}=await import(process.argv[1]);
const scenario=process.argv[2],calls=[];
const profile=await mkdtemp(join(tmpdir(),'loginom-resource-close-'));
const diagnostic=await mkdtemp(join(tmpdir(),'loginom-resource-diagnostic-'));
await writeFile(join(profile,'owned-profile'),'private unit data');
const server=createServer(),browser=createServer();
server.listen(0,'127.0.0.1');await once(server,'listening');
browser.listen(0,'127.0.0.1');await once(browser,'listening');
const pending=Promise.withResolvers();
const closeSocket=handle=>new Promise((resolve,reject)=>handle.close(error=>error?reject(error):resolve()));
const state={browserProfile:profile,startupCleanupFailed:scenario==='startup-cleanup-failed',
  acceptanceCleanupPackage:['acceptance-refused','acceptance-refused-state-only','acceptance-succeeded-transport-false','acceptance-write-enospc','acceptance-reject-state-only'].includes(scenario)?'/user/acceptance.lgp':null,
  session:{directory:scenario==='diagnostic-unwritable'?join(profile,'owned-profile'):diagnostic},
  client:{async close(){calls.push('client');if(scenario==='client-reject')throw Error('private injected failure');}},
  browserServer:{async close(){calls.push('server');if(scenario==='server-reject')throw Error('private injected failure');await closeSocket(server);}},
  browser:{async close(){calls.push('browser');if(scenario==='browser-reject')throw Error('private injected failure');await closeSocket(browser);}}
};
if(scenario!=='unprepared')state.bridge={async close(){
  calls.push('bridge');
  if(scenario==='reject')throw Error('private injected failure');
  if(scenario==='acceptance-write-enospc'||scenario==='acceptance-reject-reason-only')
    throw Object.assign(Error('ENOSPC: no space left on device'),{code:'ENOSPC',acceptance_cleanup_refused:true});
  if(scenario==='acceptance-reject-state-only')
    throw Object.assign(Error('ENOSPC: no space left on device'),{code:'ENOSPC'});
  if(scenario==='missing')return undefined;
  if(scenario==='acceptance-refused'||scenario==='acceptance-refused-receipt-only')
    return {browser_transport_closed:false,browser_process_terminated:false,clipboard_leases_retained:0,acceptance_cleanup_refused:true,package_cleanup:{status:'BLOCKED'}};
  if(scenario==='acceptance-refused-state-only')
    return {browser_transport_closed:false,browser_process_terminated:false,clipboard_leases_retained:0,package_cleanup:{status:'BLOCKED'}};
  if(scenario==='acceptance-succeeded-transport-false')
    return {browser_transport_closed:false,browser_process_terminated:true,clipboard_leases_retained:0,package_cleanup:{status:'SUCCEEDED',package_closed:true,logged_out:true}};
  return {browser_transport_closed:scenario!=='transport-false',browser_process_terminated:scenario!=='process-false',
    clipboard_leases_retained:scenario==='retained'?1:0,
    ...(scenario==='package-blocked'?{package_cleanup:{policy:'last_confirmed_own_save',status:'BLOCKED'}}:{})};
}};
let closing;
process.on('message',message=>{
  if(message==='release'){pending.resolve();return;}
  if(message==='close'){
    const requests=new Set([pending.promise]);
    closing??=closeManagedResources(state,requests);
    requests.add(new Promise(()=>{})); // The close request is registered after invocation.
    process.send({kind:'closing',calls:[...calls]});
    void closing.then(()=>process.send({kind:'result',closed:true,calls,server:server.listening,browser:browser.listening}),
      error=>process.send({kind:'result',error:error.message,calls,server:server.listening,browser:browser.listening}));
  }
  if(message==='dispose')void (async()=>{
    if(server.listening)await closeSocket(server);if(browser.listening)await closeSocket(browser);
    await rm(profile,{recursive:true,force:true});await rm(diagnostic,{recursive:true,force:true});process.disconnect();
  })();
});
process.send({kind:'ready',profile,diagnostic});
`

for (const scenario of ["success", "package-blocked", "transport-false", "process-false", "retained", "missing", "reject", "client-reject", "server-reject", "browser-reject", "startup-cleanup-failed", "acceptance-refused", "acceptance-refused-state-only", "acceptance-refused-receipt-only", "acceptance-write-enospc", "acceptance-reject-state-only", "acceptance-reject-reason-only", "acceptance-succeeded-transport-false", "unprepared", "diagnostic-unwritable"]) {
  test(`managed resource close drains admitted work and checks bridge ACK: ${scenario}`, async (t) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", CHILD,
      new URL("../src/managed-resources-close.mjs", import.meta.url).href, scenario],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] })
    t.after(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, "exit")
      child.kill("SIGKILL")
      await exited
    })
    const message = () => once(child, "message", { signal: AbortSignal.timeout(5000) }).then(([value]) => value)
    const ready = await message()
    assert.equal(ready.kind, "ready")
    const closing = message()
    child.send("close")
    assert.deepEqual(await closing, { kind: "closing", calls: [] }, "resources cannot close before admitted work drains")
    assert.equal((await stat(ready.profile)).isDirectory(), true)
    const result = message()
    child.send("release")
    const actual = await result
    assert.equal(actual.kind, "result")
    const earlyAcceptance = ["acceptance-refused", "acceptance-refused-state-only", "acceptance-refused-receipt-only", "acceptance-write-enospc", "acceptance-reject-state-only", "acceptance-reject-reason-only"].includes(scenario)
    if (["success", "unprepared", "diagnostic-unwritable"].includes(scenario)) {
      assert.equal(actual.closed, true)
      assert.equal(actual.server, false)
      assert.equal(actual.browser, false)
      assert.deepEqual(actual.calls, scenario !== "unprepared" ? ["client", "bridge", "server", "browser"] : ["client", "server", "browser"])
      await assert.rejects(stat(ready.profile), { code: "ENOENT" })
    } else if (earlyAcceptance) {
      assert.equal(actual.error, "LOGINOM_RUNTIME_CLEANUP_FAILED")
      assert.equal(actual.closed, undefined)
      assert.equal(JSON.stringify(actual).includes("ENOSPC"), false)
      assert.equal(actual.server, true)
      assert.equal(actual.browser, true)
      assert.deepEqual(actual.calls, ["client", "bridge"])
      assert.equal((await stat(ready.profile)).isDirectory(), true)
    } else {
      assert.equal(actual.error, "LOGINOM_RUNTIME_CLEANUP_FAILED")
      assert.equal(actual.closed, undefined)
      assert.equal(JSON.stringify(actual).includes("private injected failure"), false)
      assert.equal(actual.server, scenario === "server-reject")
      assert.equal(actual.browser, scenario === "browser-reject")
      assert.deepEqual(actual.calls, ["client", "bridge", "server", "browser"])
      assert.equal((await stat(ready.profile)).isDirectory(), true)
    }
    if (scenario !== "diagnostic-unwritable") {
      const file = ready.diagnostic + "/resource-close.jsonl"
      const records = (await readFile(file, "utf8")).trim().split("\n").map((line) => JSON.parse(line))
      // Windows mode bits do not represent the native DACL.
      if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600)
      assert.equal(JSON.stringify(records).includes("private injected failure"), false)
      assert.equal(JSON.stringify(records).includes("ENOSPC"), false)
      for (const row of records) assert.deepEqual(Object.keys(row).sort(), ["recorded_at", "stage", "status", "version"])
      const last = records.at(-1)
      const bridgeFailed = ["transport-false", "process-false", "retained", "missing", "reject", "acceptance-succeeded-transport-false"].includes(scenario)
      const succeeded = ["success", "unprepared"].includes(scenario)
      if (earlyAcceptance) {
        assert.equal(records.some(row => ["browser_server", "browser", "profile", "complete"].includes(row.stage)), false)
        assert.equal(last.stage, "bridge_ack")
        assert.equal(last.status, "rejected")
      } else {
        if (!succeeded) assert.equal(records.some(row => row.stage === "profile"), false)
        if (bridgeFailed) {
          assert.ok(records.some(row => row.stage === "bridge_ack" && row.status === "rejected"))
          assert.ok(records.some(row => row.stage === "browser_server"))
          assert.ok(records.some(row => row.stage === "browser"))
        }
        if (scenario === "browser-reject") {
          assert.ok(records.some(row => row.stage === "browser" && row.status === "rejected"))
        }
        assert.equal(last.stage, "complete")
        assert.equal(last.status, succeeded ? "fulfilled" : "rejected")
      }
    }
    const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) })
    child.send("dispose")
    assert.deepEqual(await exited, [0, null], "test resource disposal exits normally; it cannot promote a failed runtime result")
  })
}
