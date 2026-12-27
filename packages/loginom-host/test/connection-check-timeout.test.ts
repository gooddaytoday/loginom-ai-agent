import { expect, test } from "bun:test"
import { hostError, hostFailure } from "../src/errors"

test("hostError and hostFailure preserve LOGINOM_HOST_TIMEOUT", () => {
  const timeout = new Error("LOGINOM_HOST_TIMEOUT")
  expect(hostError(timeout)).toBe("LOGINOM_HOST_TIMEOUT")
  expect(hostFailure(timeout)).toEqual({ error: "LOGINOM_HOST_TIMEOUT" })
  expect(hostError({ error: "LOGINOM_HOST_TIMEOUT" })).toBe("LOGINOM_HOST_TIMEOUT")
})

test("transport allows connection.check up to its full host budget and keeps default timeout for other methods", async () => {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node) throw Error("Set LOGINOM_AI_AGENT_TEST_NODE to the pinned Node binary")
  const builder = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
        const built = await Bun.build(${JSON.stringify({
          entrypoints: [new URL("../src/transport.ts", import.meta.url).pathname],
          target: "node",
        })});
        if (!built.success) throw new AggregateError(built.logs, "Transport test bundle failed");
        process.stdout.write(await built.outputs[0].text());
      `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [buildExit, bundle, buildErrors] = await Promise.all([
    builder.exited,
    new Response(builder.stdout).text(),
    new Response(builder.stderr).text(),
  ])
  expect(buildExit, buildErrors).toBe(0)
  const errorsBuilder = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
        const built = await Bun.build(${JSON.stringify({
          entrypoints: [new URL("../src/errors.ts", import.meta.url).pathname],
          target: "node",
        })});
        if (!built.success) throw new AggregateError(built.logs, "Errors test bundle failed");
        process.stdout.write(await built.outputs[0].text());
      `,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  const [errorsBuildExit, errorsBundle, errorsBuildErr] = await Promise.all([
    errorsBuilder.exited,
    new Response(errorsBuilder.stdout).text(),
    new Response(errorsBuilder.stderr).text(),
  ])
  expect(errorsBuildExit, errorsBuildErr).toBe(0)

  const transportModule = "data:text/javascript;base64," + Buffer.from(bundle).toString("base64")
  const errorsModule = "data:text/javascript;base64," + Buffer.from(errorsBundle).toString("base64")
  const child = Bun.spawn([node, "--input-type=module"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
  child.stdin.write(`
    import assert from "node:assert/strict";
    import { mock } from "node:test";
    import { EventEmitter } from "node:events";
    import { setImmediate } from "node:timers/promises";
    const { transport, DEFAULT_TRANSPORT_TIMEOUT_MS, CONNECTION_CHECK_TIMEOUT_MS } = await import(${JSON.stringify(transportModule)});
    const { hostError } = await import(${JSON.stringify(errorsModule)});
    assert.equal(DEFAULT_TRANSPORT_TIMEOUT_MS, 180_000);
    assert.equal(CONNECTION_CHECK_TIMEOUT_MS, 490_000);

    mock.timers.enable({ apis: ["setTimeout"] });
    const replies = new EventEmitter();
    const messages = [];
    let delay = 0;
    let replyEnabled = true;
    const client = transport({
      on: replies.on.bind(replies),
      start() {},
      postMessage(message) {
        messages.push(message);
        if (!replyEnabled) return;
        setTimeout(() => {
          replies.emit("message", { data: { id: message.id, result: { ok: true, method: message.method } } });
        }, delay);
      },
    });

    for (const ms of [190_000, 480_000]) {
      delay = ms;
      const pending = client.request("connection.check", {});
      await setImmediate();
      mock.timers.tick(ms);
      assert.deepEqual(await pending, { ok: true, method: "connection.check" });
    }

    replyEnabled = false;
    const checkExpired = client.request("connection.check", {}).catch((error) => error);
    await setImmediate();
    const expiredCheckId = messages.at(-1).id;
    mock.timers.tick(490_001);
    const checkError = await checkExpired;
    assert.equal(checkError.message, "LOGINOM_HOST_TIMEOUT");
    assert.equal(hostError(checkError), "LOGINOM_HOST_TIMEOUT");
    // Late reply after timeout must be ignored without throwing or altering outcome.
    replies.emit("message", { data: { id: expiredCheckId, result: { ok: true, method: "connection.check" } } });

    const statusExpired = client.request("connection.status", {}).catch((error) => error);
    await setImmediate();
    mock.timers.tick(180_001);
    const statusError = await statusExpired;
    assert.equal(statusError.message, "LOGINOM_HOST_TIMEOUT");
    assert.equal(hostError(statusError), "LOGINOM_HOST_TIMEOUT");

    const pendingClose = client.request("connection.check", {}).catch((error) => error);
    await setImmediate();
    client.close();
    assert.equal((await pendingClose).message, "LOGINOM_HOST_CLOSED");
    await assert.rejects(client.request("connection.check", {}), /LOGINOM_HOST_CLOSED/);
    mock.timers.reset();
    assert.deepEqual(
      messages.map((message) => message.method),
      ["connection.check", "connection.check", "connection.check", "connection.status", "connection.check"],
    );
  `)
  child.stdin.end()
  const [exit, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect(exit, output + errors).toBe(0)
}, 15_000)
