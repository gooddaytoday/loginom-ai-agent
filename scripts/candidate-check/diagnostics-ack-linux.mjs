import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { unlink, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { diagnosticsCommand } from "../../packages/loginom-host/src/diagnostics-cli.ts"
import { zipCommand } from "./diagnostics-linux.mjs"

export async function auditSessionAck({ loginom, sessionID, evidence, secretVariants }) {
  const basename = `runtime-close-42-${randomUUID()}.json`
  const source = join(loginom, "runtime", basename)
  const foreign = { session_id: randomUUID(), attempt_id: randomUUID() }
  const expected = { version: 1, pid: 42, closed_ack: true, exit_code: 0, exit_signal: null, request_error: null }
  await writeFile(source, JSON.stringify({ ...expected, ...foreign }), { mode: 0o600, flag: "wx" })

  const zip = join(evidence, "log01-chat-ack.zip")
  const data = dirname(loginom)
  try {
    const code = await diagnosticsCommand(
      ["diagnostics", "export", "--session", sessionID, "--no-chat", "--output", zip],
      { root: data, data, loginom },
      { stdout: () => {}, stderr: () => {} },
    )
    assert.equal(code, 0, "Session diagnostics export failed")
  } finally {
    await unlink(source)
  }
  await zipCommand("-tq", zip)
  const names = (await zipCommand("-Z1", zip)).toString().trim().split("\n")
  const member = `runtime/${basename}`
  assert.equal(names.filter((name) => name === member).length, 1, "Session ZIP must contain the seeded ACK")
  const manifest = JSON.parse(await zipCommand("-p", zip, "manifest.json"))
  assert.equal(manifest.selection, "session")
  assert.equal(manifest.session, createHash("sha256").update(sessionID).digest("hex").slice(0, 16))
  assert.equal(manifest.knownSecrets, "ok")
  const archive = names.join("\n") + "\n" + (await zipCommand("-p", zip)).toString()
  const foreignMatches = Object.values(foreign).filter((value) => archive.includes(value)).length
  const findings = [...secretVariants].filter((value) => archive.includes(value)).length
  assert.equal(foreignMatches, 0, "Session ZIP contains foreign ACK UUIDs")
  assert.equal(findings, 0, "Session ZIP contains fixture secrets")
  const ack = JSON.parse(await zipCommand("-p", zip, member))
  assert.deepEqual(ack, expected, "Session ZIP must preserve the safe ACK fields")
  return { members: names.length, selection: manifest.selection, sessionHashPrefix: manifest.session,
    ackMembers: 1, allowedFields: Object.keys(ack).length, foreignMatches, findings }
}
