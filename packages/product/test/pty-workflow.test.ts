import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import { trackedSnapshot } from "./tracked"

// B5.1f: the pty build workflow and its setup action carry the pins that make the binary portable (glibc 2.30 on
// Linux, baseline CPU, static CRT on Windows). Nothing else runs them before CI, so the pins are guarded here.
const { read } = trackedSnapshot(resolve(import.meta.dir, "../../.."))
const workflow = read(".github/workflows/loginom-pty.yml")
const action = read(".github/actions/setup-rust-pty/action.yml")
const smoke = read(".github/actions/setup-rust-pty/smoke/action.yml")
const doc: any = (Bun as any).YAML.parse(workflow)
const job = doc.jobs.pty

describe("loginom-pty workflow", () => {
  test("builds the three product platforms as separate artifacts", () => {
    expect(doc.on.workflow_call.inputs.targets.default).toBe("")
    expect(job.strategy.matrix.target).toContain("fromJSON(inputs.targets ||")
    const defaults = /'([^']+)'/.exec(job.strategy.matrix.target)?.[1] ?? ""
    expect(JSON.parse(defaults)).toEqual(["x86_64-unknown-linux-gnu", "aarch64-apple-darwin", "x86_64-pc-windows-msvc"])
    expect(job["runs-on"]).toContain("contains(matrix.target, 'linux') && 'ubuntu-22.04'")
    expect(job["runs-on"]).toContain("contains(matrix.target, 'apple') && 'macos-15'")
    expect(job["runs-on"]).toContain("|| 'windows-2022'")
    expect(workflow).toContain("name: loginom-ai-agent-pty-${{ matrix.target }}")
    expect(Object.keys(doc.on)).toContain("workflow_call")
  })

  test("Linux is linked against glibc 2.30 and verified with readelf", () => {
    expect(doc.env.GNU_GLIBC_VERSION).toBe("2.30")
    expect(workflow).toContain('cargo zigbuild --locked --release --target "$TARGET.$GNU_GLIBC_VERSION"')
    expect(workflow).toContain("readelf --version-info")
  })

  test("the smoke step checks the product name, a play session and the shipped artifact", () => {
    expect(smoke).toContain('"loginom-ai-agent-pty $version (protocol $protocol)"')
    expect(smoke).toContain('play --runtime-dir "$runtime" --name smoke')
    expect(workflow).toContain("if-no-files-found: error")
    expect(workflow).not.toContain("opencode-pty")
  })

  test("the setup action pins the toolchains the package pins", () => {
    const toolchain = /channel = "([^"]+)"/.exec(read("packages/process-daemon/rust-toolchain.toml"))?.[1]
    expect(action).toContain(`rustup toolchain install ${toolchain} `)
    expect(action).toContain("version: 0.16.0")
    expect(action).toContain("OPENCODE_ZIG_CPU=baseline")
    expect(action).toContain("target-feature=+crt-static")
    expect(action).toContain("OPENCODE_REAL_ZIG")
  })

  test("tag pushes use the verified Zig download and skip the Zig and Rust cache actions", () => {
    const steps = (Bun as any).YAML.parse(action).runs.steps
    for (const prefix of ["mlugg/setup-zig@", "Swatinem/rust-cache@"]) {
      expect(steps.find((step: { uses?: string }) => step.uses?.startsWith(prefix)).if).toBe(
        "github.event_name != 'push' || github.ref_type != 'tag'",
      )
    }
    const download = steps.find((step: { name?: string }) => step.name === "Download verified Zig")
    expect(download.if).toBe("github.event_name == 'push' && github.ref_type == 'tag'")
    expect(download.run).toContain("version=0.16.0")
  })

  test("the upstream process-daemon check runs on a hosted macOS runner and expects the product name", () => {
    const check = read(".github/workflows/check-process-daemon.yml")
    expect(check).not.toContain("blacksmith")
    expect(check).toContain("macos-15")
    expect(check).not.toContain("opencode-pty")
  })

  test("both Windows pty builds keep Zig's working directory below MAX_PATH", () => {
    // Zig starts its generators deep inside OUT_DIR. Under the checkout path that is 261 characters, and the start fails.
    const check: any = (Bun as any).YAML.parse(read(".github/workflows/check-process-daemon.yml"))
    const steps: { run?: string }[] = check.jobs.windows.steps
    const short = steps.findIndex((step) => /CARGO_TARGET_DIR=.*RUNNER_TEMP.*'pt'/.test(step.run ?? ""))
    expect(short).toBeGreaterThanOrEqual(0)
    expect(short).toBeLessThan(steps.findIndex((step) => step.run?.startsWith("cargo ")))
    expect(action).toContain('CARGO_TARGET_DIR=$(cygpath -m "$RUNNER_TEMP")/pt')
  })

  test("each candidate builds only its own platform's pty", () => {
    const own = { linux: "x86_64-unknown-linux-gnu", macos: "aarch64-apple-darwin", windows: "x86_64-pc-windows-msvc" }
    for (const [name, target] of Object.entries(own)) {
      const consumer: any = (Bun as any).YAML.parse(read(`.github/workflows/loginom-${name}.yml`))
      expect(consumer.jobs.pty.with.targets).toBe(JSON.stringify([target]))
      expect(read(`.github/workflows/loginom-${name}.yml`)).toContain(`name: loginom-ai-agent-pty-${target}`)
    }
  })

  test("a cache hit needs one runner and skips the build, but runs smoke before upload", () => {
    expect(Object.keys(doc.jobs)).toEqual(["pty"])
    expect(job.steps.filter((step: { uses?: string }) => step.uses?.startsWith("actions/checkout@"))).toHaveLength(1)
    const restores = job.steps.filter((step: { uses?: string }) => step.uses?.startsWith("actions/cache/restore@"))
    expect(restores).toHaveLength(1)
    expect(restores[0].if).toBe("github.event_name != 'push' || github.ref_type != 'tag'")
    expect(restores[0].with["lookup-only"]).toBeUndefined()
    for (const name of ["Install glibc baseline linker", "Build", "Verify glibc baseline", "Collect"]) {
      expect(job.steps.find((step: { name?: string }) => step.name === name).if).toContain(
        "steps.pty-cache.outputs.cache-hit != 'true'",
      )
    }
    const smokeIndex = job.steps.findIndex((step: { name?: string }) => step.name === "Smoke test")
    const uploadIndex = job.steps.findIndex((step: { uses?: string }) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    )
    expect(smokeIndex).toBeGreaterThan(-1)
    expect(smokeIndex).toBeLessThan(uploadIndex)
    expect(job.steps[smokeIndex].if).toBeUndefined()
    expect(job.steps[uploadIndex].with.name).toBe("loginom-ai-agent-pty-${{ matrix.target }}")
  })

  test("the cache key covers every input of the binary and the target, and is saved only after the smoke test", () => {
    const restore = job.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/cache/restore@"))
    expect(restore.with.key).toContain("pty-${{ matrix.target }}-")
    for (const input of [
      "packages/process-daemon/**",
      ".github/actions/setup-rust-pty/action.yml",
      ".github/workflows/loginom-pty.yml",
    ])
      expect(restore.with.key).toContain(`'${input}'`)
    const saveIndex = job.steps.findIndex((step: { uses?: string }) => step.uses?.startsWith("actions/cache/save@"))
    const save = job.steps[saveIndex]
    expect(save.with.key).toBe("${{ steps.pty-cache.outputs.cache-primary-key }}")
    expect(save.if).toBe(
      "steps.pty-cache.outputs.cache-primary-key != '' && steps.pty-cache.outputs.cache-hit != 'true'",
    )
    expect(saveIndex).toBeGreaterThan(job.steps.findIndex((step: { name?: string }) => step.name === "Smoke test"))
    for (const step of [restore, save]) expect(step.with.enableCrossOsArchive).toBe(true)
  })
})
