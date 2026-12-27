import { expect, test } from "bun:test"
import { CONNECTION_CHECK_TIMEOUT_MS } from "@loginom-ai-agent/loginom-host/transport"
import { hostError } from "@loginom-ai-agent/loginom-host/errors"
import type { launchNodeHost } from "@loginom-ai-agent/loginom-host/node-client"
import { loginomManagement, setupCandidate } from "../../src/cli/loginom-management"
import type { Loginom } from "@opencode-ai/schema/loginom"

function stubHost(request: Awaited<ReturnType<typeof launchNodeHost>>["request"]): Awaited<ReturnType<typeof launchNodeHost>> {
  return {
    port: { postMessage() {}, on() {}, start() {} },
    exited: Promise.resolve({ code: 0, signal: null }),
    alive: true,
    close: async () => undefined,
    request,
  }
}

const current: Loginom.View = {
  revision: 4,
  generation: 2,
  url: "http://example.test/app/",
  username: "user",
  folder: "/user",
  hasPassword: true,
  state: "ready",
}

test("stdin setup distinguishes missing secrets, explicit empty password and replacements", () => {
  expect(setupCandidate("{}", current)).toEqual({
    revision: 4,
    url: "http://example.test/app/",
    username: "user",
    password: { operation: "preserve" },
  })
  expect(setupCandidate('{"password":""}', current).password).toEqual({ operation: "empty" })
  expect(setupCandidate('{"password":"new-password"}', current).password).toEqual({
    operation: "replace",
    value: "new-password",
  })
  // Older setup scripts may still send a key; the built-in knowledge key replaced it.
  for (const json of ['{"apiKey":"old-key"}', '{"apiKey":""}'])
    expect(setupCandidate(json, current)).not.toHaveProperty("apiKey")
  expect(() => setupCandidate('{"password":null}', current)).toThrow("CLI_SETUP_INVALID")
  expect(() => setupCandidate('{"folder":"/not-a-setup-field"}', current)).toThrow("CLI_SETUP_INVALID")
  expect(() => setupCandidate("secret-broken-json", current)).toThrow("CLI_SETUP_INVALID")
})

test("stdin setup requires an explicit password choice for a new connection identity", () => {
  for (const edit of [{ url: "http://other.example/app/" }, { username: "User" }]) {
    expect(() => setupCandidate(JSON.stringify(edit), current)).toThrow("LOGINOM_PASSWORD_REQUIRED")
    expect(setupCandidate(JSON.stringify({ ...edit, password: "" }), current).password).toEqual({ operation: "empty" })
    expect(setupCandidate(JSON.stringify({ ...edit, password: "fixture-new" }), current).password).toEqual({
      operation: "replace",
      value: "fixture-new",
    })
  }
  expect(() => setupCandidate("{}", { ...current, generation: 0 })).toThrow("LOGINOM_PASSWORD_REQUIRED")
  expect(
    setupCandidate('{"url":"http://EXAMPLE.test/?testable=true"}', {
      ...current, url: "http://example.test", hasPassword: false,
    }).password,
  ).toEqual({ operation: "preserve" })
})

test("setup finishes resource verification before minting its validation token", async () => {
  const source = new URL("../../src/cli/loginom-management.ts", import.meta.url).href
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { loginomManagement } from ${JSON.stringify(source)};
    const calls=[];
    const current=${JSON.stringify(current)};
    const host={async request(method,input){
      calls.push(method);
      if(method==='connection.status'||method==='connection.save')return current;
      if(method==='connection.verify-resources')return {verified:true};
      if(method==='connection.check')return {validationId:'fresh',expiresAt:Date.now()+300000};
      throw Error('UNEXPECTED_METHOD');
    }};
    await loginomManagement(host,'setup',{stdinJSON:true,acknowledge:false});
    process.stdout.write(JSON.stringify(calls));
  `,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  child.stdin.write('{"password":""}')
  child.stdin.end()
  const [exit, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect({ exit, errors }).toEqual({ exit: 0, errors: "" })
  expect(JSON.parse(output)).toEqual([
    "connection.status",
    "connection.verify-resources",
    "connection.check",
    "connection.save",
  ])
})

test("check and setup pass CONNECTION_CHECK_TIMEOUT_MS to connection.check", async () => {
  const timeouts: Array<{ method: string; timeout: number | undefined }> = []
  const host = stubHost(async (method, _input, timeout) => {
    timeouts.push({ method, timeout })
    if (method === "connection.status" || method === "connection.save") return current
    if (method === "connection.verify-resources") return { verified: true }
    if (method === "connection.check") return { validationId: "fresh", expiresAt: Date.now() + 300_000 }
    throw Error("UNEXPECTED_METHOD")
  })
  await loginomManagement(host, "check", { stdinJSON: false, acknowledge: false })
  expect(timeouts.find((entry) => entry.method === "connection.check")).toEqual({
    method: "connection.check",
    timeout: CONNECTION_CHECK_TIMEOUT_MS,
  })

  const setupSource = new URL("../../src/cli/loginom-management.ts", import.meta.url).href
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
    import { loginomManagement } from ${JSON.stringify(setupSource)};
    const timeouts=[];
    const current=${JSON.stringify(current)};
    const host={async request(method,_input,timeout){
      if(method==='connection.check')timeouts.push(timeout);
      if(method==='connection.status'||method==='connection.save')return current;
      if(method==='connection.verify-resources')return {verified:true};
      if(method==='connection.check')return {validationId:'fresh',expiresAt:Date.now()+300000};
      throw Error('UNEXPECTED_METHOD');
    }};
    await loginomManagement(host,'setup',{stdinJSON:true,acknowledge:false});
    process.stdout.write(JSON.stringify(timeouts));
  `,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  )
  child.stdin.write('{"password":""}')
  child.stdin.end()
  const [exit, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect({ exit, errors }).toEqual({ exit: 0, errors: "" })
  expect(JSON.parse(output)).toEqual([CONNECTION_CHECK_TIMEOUT_MS])
})

test("check timeout propagates LOGINOM_HOST_TIMEOUT through hostError", async () => {
  const host = stubHost(async (method) => {
    if (method === "connection.status") return current
    if (method === "connection.check") throw new Error("LOGINOM_HOST_TIMEOUT")
    throw Error("UNEXPECTED_METHOD")
  })
  const caught = await loginomManagement(host, "check", { stdinJSON: false, acknowledge: false }).catch(
    (error: unknown) => error,
  )
  expect(caught).toBeInstanceOf(Error)
  expect(hostError(caught)).toBe("LOGINOM_HOST_TIMEOUT")
})
