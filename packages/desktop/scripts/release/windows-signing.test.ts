import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { getConfig } from "../../electron-builder.config"

const script = join(import.meta.dir, "windows-signing.ts")
const fakeSecrets = {
  AZURE_TRUSTED_SIGNING_ENDPOINT: "https://example.invalid",
  AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "fixture",
  AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE: "fixture",
  AZURE_CLIENT_ID: "fixture",
  AZURE_TENANT_ID: "fixture",
  AZURE_CLIENT_SECRET: "fixture",
}
const unsignedEnv = Object.fromEntries(Object.keys(fakeSecrets).map((key) => [key, ""]))

test("the published signing policy is explicit without credentials and incomplete credentials fail the build", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-signing-policy-"))
  try {
    const policy = join(root, "windows-signing.json")
    const run = (values: Record<string, string>, ...options: string[]) =>
      Bun.spawnSync([process.execPath, script, ...options, policy], {
        env: { ...process.env, ...unsignedEnv, ...values },
      })
    const unsigned = run({})
    expect(unsigned.exitCode).toBe(0)
    expect(unsigned.stdout.toString().trim()).toBe("signing: none (как 0.4.5)")
    expect(await Bun.file(policy).json()).toEqual({
      status: "none",
      identity: null,
      notarized: false,
      note: "signing: none (как 0.4.5)",
    })
    const signedEnv = { ...fakeSecrets, LOGINOM_WINDOWS_PUBLISHER: "Fixture publisher" }
    const partial = { AZURE_CLIENT_SECRET: fakeSecrets.AZURE_CLIENT_SECRET }
    const rejected = run(partial)
    expect(rejected.exitCode).not.toBe(0)
    expect(rejected.stderr.toString()).toContain("Incomplete Windows Artifact Signing configuration")
    expect(run(partial, "--verify").exitCode).not.toBe(0)
    expect(run({}, "--verify").exitCode).toBe(0)

    const mismatched = run(signedEnv, "--verify")
    expect(mismatched.exitCode).not.toBe(0)
    expect(mismatched.stderr.toString()).toContain("RELEASE_WINDOWS_SIGNING_MISMATCH")

    const signed = run(signedEnv)
    expect(signed.exitCode).toBe(0)
    expect(signed.stdout.toString().trim()).toBe("signing: authenticode")
    expect(await Bun.file(policy).json()).toEqual({
      status: "authenticode",
      identity: signedEnv.LOGINOM_WINDOWS_PUBLISHER,
      notarized: false,
    })
    expect(run(signedEnv, "--verify").exitCode).toBe(0)
    expect(run({ ...signedEnv, LOGINOM_WINDOWS_PUBLISHER: "Other publisher" }, "--verify").exitCode).not.toBe(0)
    expect(run({}, "--verify").exitCode).not.toBe(0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("Windows packaging calls the signing provider for product binaries with a timestamp", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-signing-hook-"))
  const moduleDir = join(root, "TrustedSigning", "0.5.8")
  const log = join(root, "signed.txt")
  const env = {
    ...unsignedEnv,
    LOGINOM_WINDOWS_PUBLISHER: "Fixture publisher",
    LOGINOM_AI_AGENT_CHANNEL: "prod",
    LOGINOM_AI_AGENT_TARGET: "windows-x64",
    PSModulePath: [root, process.env.PSModulePath].filter(Boolean).join(delimiter),
    LOGINOM_SIGNING_TEST_LOG: log,
  }
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  try {
    await mkdir(moduleDir, { recursive: true })
    await Bun.write(
      join(moduleDir, "TrustedSigning.psd1"),
      "@{ RootModule = 'TrustedSigning.psm1'; ModuleVersion = '0.5.8' }",
    )
    await Bun.write(
      join(moduleDir, "TrustedSigning.psm1"),
      `
      function Invoke-TrustedSigning {
        param($Files, $FileDigest, $TimestampDigest, $TimestampRfc3161)
        if ($FileDigest -ne 'SHA256' -or $TimestampDigest -ne 'SHA256') { throw 'Expected SHA256' }
        Add-Content -LiteralPath $env:LOGINOM_SIGNING_TEST_LOG -Value "$(Split-Path -Leaf $Files) $TimestampRfc3161"
      }
    `,
    )

    Object.assign(process.env, env)
    const unsigned = getConfig().win
    expect(unsigned?.signExecutable).toBe(false)
    expect(unsigned?.signtoolOptions?.sign).toBeUndefined()
    expect(await Bun.file(log).exists()).toBe(false)

    Object.assign(process.env, fakeSecrets)
    const signed = getConfig().win
    expect(signed?.signtoolOptions?.publisherName).toBe("Fixture publisher")
    expect(signed?.verifyUpdateCodeSignature).toBe(true)
    const sign = signed?.signtoolOptions?.sign
    if (!sign) throw Error("Signing hook was not configured")
    const productFiles = [
      "loginom-ai-agent.exe",
      "loginom-ai-agent-cli.exe",
      "loginom-ai-agent-win-x64.__uninstaller.exe",
      "loginom-ai-agent-win-x64.exe",
    ]
    for (const name of [...productFiles, "node.exe", "chrome.exe"]) {
      const file = join(root, name)
      await Bun.write(file, "fixture")
      await sign({ path: file })
    }
    expect((await Bun.file(log).text()).trim().split(/\r?\n/)).toEqual(
      productFiles.map((name) => `${name} http://timestamp.acs.microsoft.com`),
    )
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

test("Authenticode verification rejects a missing timestamp, wrong publisher or untrusted signature", async () => {
  const root = await mkdtemp(join(tmpdir(), "loginom-signature-verification-"))
  try {
    const harness = join(root, "verify.ps1")
    await Bun.write(
      harness,
      `
      param($Verifier, $Status, $Signer, $Timestamp, $Expected)
      function Get-AuthenticodeSignature {
        param($LiteralPath)
        $certificate = [pscustomobject]@{ Thumbprint = 'fixture' }
        $certificate | Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value { $Signer }
        [pscustomobject]@{
          Status = $Status
          SignatureType = 'Authenticode'
          SignerCertificate = $certificate
          TimeStamperCertificate = if ($Timestamp -eq 'yes') { @{ Subject = 'Fixture CA' } }
        }
      }
      & $Verifier -Installer setup.exe -Application app.exe -Cli cli.exe -Uninstaller uninstall.exe -Publisher $Expected
    `,
    )
    const cases = [
      { status: "NotSigned", signer: "", timestamp: "no", publisher: "", pass: true },
      { status: "Valid", signer: "Loginom", timestamp: "yes", publisher: "Loginom", pass: true },
      { status: "Valid", signer: "Loginom", timestamp: "no", publisher: "Loginom", pass: false },
      { status: "Valid", signer: "Other", timestamp: "yes", publisher: "Loginom", pass: false },
      { status: "NotTrusted", signer: "Loginom", timestamp: "yes", publisher: "Loginom", pass: false },
      { status: "NotSigned", signer: "", timestamp: "no", publisher: "Loginom", pass: false },
      { status: "Valid", signer: "Loginom", timestamp: "yes", publisher: "", pass: false },
    ]
    await Promise.all(
      cases.map(async ({ status, signer, timestamp, publisher, pass }) => {
        const verifier = join(import.meta.dir, "verify-windows-signatures.ps1")
        const process = Bun.spawn(
          ["pwsh", "-NoProfile", "-File", harness, verifier, status, signer, timestamp, publisher],
          {
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        const [exit, stdout] = await Promise.all([process.exited, new Response(process.stdout).text()])
        expect(exit === 0).toBe(pass)
        if (pass) expect(JSON.parse(stdout).uninstaller.status).toBe(status)
      }),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
