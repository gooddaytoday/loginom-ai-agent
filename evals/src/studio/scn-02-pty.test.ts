import { expect, test } from "bun:test"
import { superviseProcess } from "../process-supervisor"

test.skipIf(process.platform !== "linux" || !Bun.which("bwrap"))("gives the isolated CLI a terminal while preserving its direct launcher and exit receipt", async () => {
  const cmd = ["/usr/bin/stty", "size"]
  const result = await superviseProcess({
    cmd, cwd: "/tmp", env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color" }, timeoutMs: 8_000,
    sandbox: [Bun.which("bwrap")!, "--unshare-user", "--unshare-pid", "--dev", "/dev", "--proc", "/proc",
      "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
      "--symlink", "usr/lib64", "/lib64", "--json-status-fd", "3", "--", ...cmd],
    terminal: true,
  })
  expect(result.stdout.trim()).toBe("40 140")
  expect(result.exitCode).toBe(0)
  expect(result.processCleanup.status).toBe("confirmed")
})
