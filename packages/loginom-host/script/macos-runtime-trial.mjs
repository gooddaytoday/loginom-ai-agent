import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, realpath } from "node:fs/promises"
import { join } from "node:path"

const [, , candidate, scratch] = process.argv
const root = await realpath(await mkdtemp(join(scratch, "macos-runtime-")))
const home = join(root, "home")
const paths = {
  HOME: home,
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_DATA_HOME: join(home, "data"),
  XDG_CACHE_HOME: join(home, "cache"),
  XDG_STATE_HOME: join(home, "state"),
  XDG_RUNTIME_DIR: join(home, "runtime"),
  TMPDIR: join(root, "tmp"),
}
for (const path of Object.values(paths)) await mkdir(path, { mode: 0o700, recursive: true })
const env = {
  ...paths,
  PATH: process.env.PATH,
  LOGINOM_AI_AGENT_DISABLE_MODELS_FETCH: "1",
  LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER: "1",
  LOGINOM_AI_AGENT_DISABLE_AUTOUPDATE: "1",
  LOGINOM_AI_AGENT_SYSTEM_PROXY: "off",
  HTTP_PROXY: "http://127.0.0.1:1",
  HTTPS_PROXY: "http://127.0.0.1:1",
  NO_PROXY: "127.0.0.1,localhost",
}
async function run(args, input) {
  const child = Bun.spawn(args, { env, cwd: root, stdin: input ? new Blob([input]) : "ignore", stdout: "pipe",
    stderr: "pipe", timeout: 180_000 })
  const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()])
  console.log(`${args[0]} ${args.slice(1).join(" ")} exited ${code}`)
  assert.equal(code, 0, stdout + stderr)
  return JSON.parse(stdout)
}

const { destination, launcher } = await run([join(candidate, "install.sh")])
let loginCount = 0
const chromiumFlags = []
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url)
    if (pathname === "/login" && request.method === "POST") {
      const credentials = await request.json()
      if (credentials.username !== "fixture" || credentials.password !== "") return new Response(null, { status: 403 })
      loginCount++
      const ps = Bun.spawnSync(["/bin/ps", "-axww", "-o", "command="], { stdout: "pipe" })
      assert.equal(ps.exitCode, 0)
      const chrome = ps.stdout.toString().split("\n").find(line =>
        line.startsWith(destination + "/") && line.includes(".app/Contents/MacOS/Google Chrome for Testing") &&
        !line.includes("--type="))
      if (chrome) chromiumFlags.push(Array.from(chrome.matchAll(/--disable-features=(\S+)/g), match => match[1]))
      return new Response(null, { status: 204 })
    }
    if (pathname === "/logout" && request.method === "POST") return new Response(null, { status: 204 })
    if (pathname !== "/app/") return new Response(null, { status: 404 })
    return new Response(`<label data-tid="LoginForm;Login;edtUsername"><input id="user"></label>
      <label data-tid="LoginForm;Login;edtPassword"><input id="pass" type="password"></label>
      <button data-tid="LoginForm;Login;btnLogin" onclick="signIn()">Log in</button>
      <button id="avatar" data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" hidden onclick="out.hidden=false">Account</button>
      <button id="out" data-tid="MF;AppMenuForm;btnLogOut" hidden onclick="signOut()">Log out</button>
      <script>
        async function signIn() {
          const response = await fetch('/login', {
            method: 'POST', body: JSON.stringify({ username: user.value, password: pass.value })
          });
          if (!response.ok) return;
          window.bg = { app: { Application: { FInstance: { FMainForm: { FMapTree: {
            FServerConnection: { UserName: user.value }
          } } } } } };
          user.parentElement.hidden = pass.parentElement.hidden = true;
          avatar.hidden = false;
        }
        async function signOut() {
          if (!(await fetch('/logout', { method: 'POST' })).ok) return;
          avatar.hidden = out.hidden = true;
          user.parentElement.hidden = pass.parentElement.hidden = false;
        }
      </script>`, { headers: { "content-type": "text/html" } })
  },
})
try {
  const setup = await run([launcher, "loginom", "setup", "--headless", "--format", "json", "--stdin-json"],
    JSON.stringify({ url: new URL("/app/", server.url).href, username: "fixture", password: "" }))
  assert.ok(setup.generation > 0, JSON.stringify(setup))
  const checked = await run([launcher, "loginom", "check", "--headless", "--format", "json"])
  assert.equal(checked.code, "LOGINOM_CONNECTION_VALID")
  assert.ok(loginCount >= 2 && chromiumFlags.length >= 2)
  for (const flags of chromiumFlags) {
    assert.equal(flags.length, 1, JSON.stringify(flags))
    const features = flags[0].split(",")
    for (const flag of ["SystemNotifications", "OptimizationHints", "ThirdPartyStoragePartitioning"])
      assert.ok(features.includes(flag), JSON.stringify(features))
  }
  console.log(JSON.stringify({ loginCount, observedChromium: chromiumFlags.length, flag: chromiumFlags[0][0] }))
} finally {
  await server.stop(true)
  const lsof = Bun.spawnSync(["/usr/sbin/lsof", "-nP", "+D", await realpath(destination)], {
    env: {}, cwd: root, timeout: 30_000, stdout: "pipe", stderr: "pipe",
  })
  console.log(`lsof +D exit=${lsof.exitCode}\n${lsof.stdout.toString()}${lsof.stderr.toString()}`)
  assert.equal(lsof.exitCode, 1)
  assert.equal(lsof.stdout.toString() + lsof.stderr.toString(), "")
  assert.equal((await run([join(candidate, "uninstall.sh")])).uninstalled, true)
  await assert.rejects(lstat(destination), { code: "ENOENT" })
  await assert.rejects(lstat(launcher), { code: "ENOENT" })
  console.log("CLI payload and launcher removed")
}
