import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getConfig } from "../../electron-builder.config"
import { finalizeMacDmg, macBuilderEnv, macSigning } from "./mac-signing"
import { verifyMacApplicationSignature } from "./verify-macos"

const secrets = {
  CSC_LINK: "fixture.p12",
  CSC_KEY_PASSWORD: "fixture",
  LOGINOM_MAC_SIGNING_IDENTITY: "Developer ID Application: Fixture (FIXTURE123)",
  APPLE_TEAM_ID: "FIXTURE123",
  APPLE_ID: "fixture@example.invalid",
  APPLE_APP_SPECIFIC_PASSWORD: "fixture",
}

test("Mac packaging omits empty CI secrets in electron-builder and requires a complete release configuration", () => {
  const old = { ...process.env }
  try {
    process.env.LOGINOM_AI_AGENT_TARGET = "darwin-arm64"
    for (const value of [undefined, ""]) {
      for (const name of Object.keys(secrets)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }

      expect(getConfig().mac).toMatchObject({ identity: "-", notarize: false })
      expect(getConfig().dmg.sign).toBe(false)
      const builderEnv = macBuilderEnv()
      for (const name of Object.keys(secrets)) expect(builderEnv).not.toHaveProperty(name)
      expect(builderEnv.LOGINOM_AI_AGENT_TARGET).toBe("darwin-arm64")
    }

    Object.assign(process.env, { CSC_LINK: secrets.CSC_LINK })
    expect(() => getConfig()).toThrow("Incomplete macOS signing configuration")
    Object.assign(process.env, secrets)
    expect(macBuilderEnv()).toMatchObject(secrets)
    expect(getConfig().mac).toMatchObject({
      identity: "Fixture (FIXTURE123)",
      notarize: true,
      sign: expect.any(Function),
    })
    expect(getConfig().dmg.sign).toBe(true)
  } finally {
    for (const name of Object.keys(secrets)) delete process.env[name]
    Object.assign(process.env, old)
    if (!old.LOGINOM_AI_AGENT_TARGET) delete process.env.LOGINOM_AI_AGENT_TARGET
  }
})

test.skipIf(process.platform === "win32")(
  "DMG finalization skips native tools with no secrets, submits then staples with fixture credentials, and stops on rejection",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-mac-dmg-"))
    const old = { ...process.env }
    const dmg = join(directory, "fixture.dmg")
    const record = join(directory, "calls")
    try {
      await writeFile(
        join(directory, "xcrun"),
        `#!/bin/sh
printf '%s %s\\n' "$1" "$2" >> "$RECORD"
if [ "$1" = notarytool ]; then printf '{"status":"%s"}\\n' "$NOTARY_STATUS"; fi
`,
        { mode: 0o755 },
      )
      Object.assign(process.env, secrets, {
        PATH: `${directory}:${old.PATH}`,
        RECORD: record,
        NOTARY_STATUS: "Accepted",
      })
      await writeFile(record, "")
      await finalizeMacDmg(dmg, macSigning({}))
      expect(await Bun.file(record).text()).toBe("")
      await finalizeMacDmg(dmg, macSigning())
      expect(await Bun.file(record).text()).toBe("notarytool submit\nstapler staple\n")
      process.env.NOTARY_STATUS = "Invalid"
      await writeFile(record, "")
      await expect(finalizeMacDmg(dmg, macSigning())).rejects.toThrow("RELEASE_MAC_DMG_NOTARIZATION_REJECTED")
      expect(await Bun.file(record).text()).toBe("notarytool submit\n")
    } finally {
      for (const name of [...Object.keys(secrets), "RECORD", "NOTARY_STATUS"]) delete process.env[name]
      Object.assign(process.env, old)
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test.skipIf(process.platform === "win32")(
  "the application assessment refuses a foreign publisher and a missing or invalid ticket",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "loginom-mac-assessment-"))
    const old = { ...process.env }
    const app = join(directory, "fixture.app")
    const bundleId = "com.loginom.aiagent"
    try {
      await writeFile(
        join(directory, "codesign"),
        `#!/bin/sh
case "$1" in
  -d) printf 'Identifier=com.loginom.aiagent\\n' >&2 ;;
  --verify) for arg; do
      case "$arg" in
        -R=*) case "$arg" in *"$PUBLISHER_TEAM"*"$PUBLISHER_IDENTITY"*) ;; *) exit 11 ;; esac ;;
      esac
    done ;;
  *) exit 12 ;;
esac
`,
        { mode: 0o755 },
      )
      await writeFile(
        join(directory, "xcrun"),
        `#!/bin/sh
test "$1" = stapler && test "$2" = validate && test "$TICKET" = valid
`,
        { mode: 0o755 },
      )
      Object.assign(process.env, {
        PATH: `${directory}:${old.PATH}`,
        PUBLISHER_TEAM: secrets.APPLE_TEAM_ID,
        PUBLISHER_IDENTITY: secrets.LOGINOM_MAC_SIGNING_IDENTITY,
        TICKET: "valid",
      })
      const signing = macSigning(secrets)
      await expect(verifyMacApplicationSignature(app, signing, bundleId)).resolves.toBeUndefined()
      for (const ticket of ["missing", "invalid"]) {
        process.env.TICKET = ticket
        await expect(verifyMacApplicationSignature(app, signing, bundleId)).rejects.toThrow()
      }
      process.env.TICKET = "valid"
      process.env.PUBLISHER_IDENTITY = "Developer ID Application: Foreign (FIXTURE123)"
      await expect(verifyMacApplicationSignature(app, signing, bundleId)).rejects.toThrow()
      process.env.PUBLISHER_IDENTITY = secrets.LOGINOM_MAC_SIGNING_IDENTITY
      process.env.PUBLISHER_TEAM = "FOREIGN123"
      await expect(verifyMacApplicationSignature(app, signing, bundleId)).rejects.toThrow()
    } finally {
      for (const name of ["PUBLISHER_TEAM", "PUBLISHER_IDENTITY", "TICKET"]) delete process.env[name]
      Object.assign(process.env, old)
      await rm(directory, { recursive: true, force: true })
    }
  },
)
