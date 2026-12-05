import { createHash } from "node:crypto"
import { once } from "node:events"
import { constants } from "node:fs"
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { createServer, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import { basename, dirname, join, posix, resolve } from "node:path"
import { buffer, text } from "node:stream/consumers"
import release from "../../../product/loginom-release.json"
import { writeHelp } from "../../../loginom-runtime/client/test/support/help-fixture.mjs"

const browser =
  process.env.LOGINOM_DOCK_TEST_BROWSER ||
  (process.env.PLAYWRIGHT_BROWSERS_PATH &&
    join(process.env.PLAYWRIGHT_BROWSERS_PATH, `chromium-${release.chromiumRevision}`, "chrome-linux64", "chrome"))
const explicitBrowser = process.env.LOGINOM_DOCK_TEST_BROWSER
let explicitBrowserDigest: Promise<string> | undefined
export const hasConnectionFixture = process.platform === "linux" && process.arch === "x64" && Boolean(browser)

export async function loginomConnectionFixture(
  options: Parameters<typeof serveLoginomConnection>[0] = {},
) {
  const node = process.env.LOGINOM_AI_AGENT_TEST_NODE
  if (!node || !browser) throw Error("Set the pinned Loginom test Node and Chromium paths")
  const directory = await mkdtemp(join(tmpdir(), "con-gate-"))
  const resources = join(directory, "resources")
  const browserFile = join("browsers", basename(browser))
  try {
    await mkdir(join(resources, "bin"), { recursive: true })
    const copy = { mode: constants.COPYFILE_FICLONE }
    await cp(node, join(resources, "bin/node"), { ...copy, dereference: true })
    const sandbox = join(dirname(browser), "chrome-sandbox")
    const sandboxMode = await stat(sandbox).catch(() => undefined)
    const installedSandbox = sandboxMode?.uid === 0 && (sandboxMode.mode & 0o4000) !== 0
    await cp(dirname(browser), join(resources, "browsers"), {
      ...copy,
      recursive: true,
      filter: (source) => !installedSandbox || source !== sandbox,
    })
    // A non-root copy loses ownership of the installed SUID helper.
    if (installedSandbox) await symlink(sandbox, join(resources, "browsers", "chrome-sandbox"))
    await symlink(resolve(import.meta.dir, "../../../loginom-runtime"), join(resources, "runtime"))
    await writeHelp(join(resources, "help"))
    const browserDigest = explicitBrowser
      ? await (explicitBrowserDigest ??= readFile(explicitBrowser).then((bytes) => createHash("sha256").update(bytes).digest("hex")))
      : release.browserSha256
    await writeFile(
      join(resources, "resource-manifest.json"),
      JSON.stringify({
        protocol: 1,
        nodeVersion: release.nodeVersion,
        node: "bin/node",
        browser: browserFile,
        actionManifestUri: release.actionManifestUri,
        actionManifestSha256: release.actionManifestSha256,
        files: [
          { path: "bin/node", sha256: release.nodeSha256 },
          { path: browserFile, sha256: browserDigest },
        ],
      }),
    )
    const fixture = await serveLoginomConnection(options)
    return {
      ...fixture,
      directory,
      root: join(directory, "profile"),
      resources,
      node,
      async close() {
        await fixture.close()
        await rm(directory, { recursive: true, force: true })
      },
    }
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
}

export async function serveLoginomConnection(options: {
  hostname?: string
  packages?: Readonly<Record<string, { file: string; name: string }>>
  acceptPassword?: (username: string, password: string | null) => boolean
  uploadDirectory?: string
  version?: string | null
  onOpen?: (path: string) => void
  beforeNavigationReply?: () => Promise<void>
  beforeLoginReply?: (username: string, response: ServerResponse) => Promise<void>
} = {}) {
  const packages = options.packages || options.uploadDirectory ? new Map(Object.entries(options.packages ?? {})) : undefined
  const directories = new Set(["/common", "/first-user", "/second-user", ...Array.from(packages?.keys() ?? [], posix.dirname)])
  const moves: { source: string; target: string; response: "sent" | "dropped" }[] = []
  const mutations: ("copy" | "move")[] = []
  let dropNextMoveReply = false
  let unreadable: string | undefined
  const requests: { method: string | undefined; path: string; cookie: string }[] = []
  const logins: {
    username: string
    cookie: string
    previousLocalOwner: string | null
    previousSessionOwner: string | null
  }[] = []
  const sessions = new Map<string, ServerResponse>()
  const server = createServer((request, response) => {
    const { pathname: path, searchParams } = new URL(request.url ?? "/", "http://localhost")
    const cookie = request.headers.cookie ?? ""
    response.setHeader("Cache-Control", "no-store")
    if (path === "/favicon.ico") return response.writeHead(204).end()
    requests.push({ method: request.method, path, cookie })
    if (request.method === "GET" && path === "/app/") {
      const reply = () => response
        .writeHead(200, { "Content-Type": "text/html" })
        .end(loginPage.replace("/* package support */", packages ? packagesScript(options.version) : ""))
      if (options.beforeNavigationReply) {
        void options.beforeNavigationReply().then(reply, () => response.destroy())
        return
      }
      return reply()
    }
    if (request.method === "POST" && path === "/login") {
      void text(request).then(
        async (body) => {
          const fields = new URLSearchParams(body)
          const username = fields.get("username")
          if (
            (username !== "first-user" && username !== "second-user") ||
            !(options.acceptPassword?.(username, fields.get("password")) ?? (fields.get("password") === "fixture-password"))
          )
            return response.writeHead(403).end()
          await options.beforeLoginReply?.(username, response)
          logins.push({
            username,
            cookie: `fixture-auth=${logins.length + 1}`,
            previousLocalOwner: fields.get("localOwner"),
            previousSessionOwner: fields.get("sessionOwner"),
          })
          return response.writeHead(204, { "Set-Cookie": `fixture-auth=${logins.length}; Path=/; Max-Age=3600` }).end()
        },
        () => response.writeHead(400).end(),
      )
      return
    }
    if (request.method === "GET" && path === "/live") {
      const owner = logins.find((login) => login.cookie === cookie)?.username
      if (!owner || searchParams.get("localOwner") !== owner || searchParams.get("sessionOwner") !== owner)
        return response.writeHead(403).end()
      // This stream is held by the authenticated page for its entire lifetime.
      sessions.set(cookie, response)
      response.writeHead(200, { "Content-Type": "text/event-stream" })
      response.write("data: ready\n\n")
      return
    }
    if (request.method === "POST" && path === "/logout") {
      return response.writeHead(204, { "Set-Cookie": "fixture-auth=; Path=/; Max-Age=0" }).end()
    }
    if (packages && (path === "/package-list" || path === "/package" || path === "/package-directory")) {
      const owner = logins.find((login) => login.cookie === cookie)?.username
      if (!owner) return response.writeHead(403).end()
      const ownerPath = (value: string | null) => {
        const file = (value ?? "").replace(/^\/user(?=\/|$)/, `/${owner}`).replace(/\/$/, "")
        return posix.normalize(file) === file && (file === `/${owner}` || file.startsWith(`/${owner}/`)) ? file : undefined
      }
      if (path === "/package-directory") {
        const directory = ownerPath(searchParams.get("path"))
        if (!directory) return response.writeHead(404).end()
        if (request.method === "POST") directories.add(directory)
        return response.writeHead(directories.has(directory) ? 204 : 404).end()
      }
      if (path === "/package-list" && request.method === "GET") {
        const folder = ownerPath(searchParams.get("folder")) ?? "/common"
        const files = [...packages].filter(([file]) => posix.dirname(file) === folder && file.endsWith(".lgp"))
        void Promise.all(
          files.map(async ([file, pkg]) => {
            const { size, mtime } = await stat(pkg.file)
            return { FileName: posix.basename(file), Size: size, Time: mtime.toISOString() }
          }),
        ).then(
          (rows) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(rows)),
          () => response.writeHead(500).end(),
        )
        return
      }
      const operation = searchParams.get("operation")
      if (request.method === "POST" && (operation === "copy" || operation === "move")) mutations.push(operation)
      const file = ownerPath(searchParams.get("path"))
      if (file && file === unreadable && request.method !== "POST") return response.writeHead(503).end()
      const pkg = file && packages.get(file)
      const uploadDirectory = options.uploadDirectory
      if (uploadDirectory && file && posix.dirname(file) === `/${owner}` && /\/\.loginom-agent-[\w-]+\.part$/u.test(file)) {
        if (request.method === "POST" && operation === "stage") {
          if (pkg) return response.writeHead(409).end()
          const staged = join(uploadDirectory, randomUUID())
          void writeFile(staged, "", { flag: "wx" }).then(() => {
            packages.set(file, { file: staged, name: posix.basename(file) })
            response.writeHead(204).end()
          }, () => response.writeHead(500).end())
          return
        }
        if (pkg && (request.method === "PUT" || request.method === "DELETE")) {
          const finish = request.method === "PUT"
            ? buffer(request).then((bytes) => appendFile(pkg.file, bytes))
            : rm(pkg.file).then(() => packages.delete(file))
          void finish.then(() => response.writeHead(204).end(), () => response.writeHead(500).end())
          return
        }
      }
      if (!file || !pkg) return response.writeHead(404).end()
      if (request.method === "POST") {
        const target = ownerPath(searchParams.get("target"))
        if (
          !target || !directories.has(posix.dirname(target)) || packages.has(target) ||
          (operation !== "copy" && operation !== "move")
        ) return response.writeHead(409).end()
        packages.set(target, { ...pkg, name: posix.basename(target, ".lgp") })
        if (operation === "move") {
          packages.delete(file)
          moves.push({ source: file, target, response: dropNextMoveReply ? "dropped" : "sent" })
          if (dropNextMoveReply) {
            dropNextMoveReply = false
            unreadable = target
            response.writeHead(200, { "Content-Length": 2, Connection: "close" })
            response.write("o", () => response.destroy())
            return
          }
        }
        return response.writeHead(204).end()
      }
      const download = searchParams.get("download") === "1"
      if (request.method === "HEAD") {
        void stat(pkg.file).then(
          ({ size, mtime }) =>
            response.writeHead(200, { "Content-Length": size, "X-Loginom-Fixture-Mtime": mtime.toISOString() }).end(),
          () => response.writeHead(500).end(),
        )
        return
      }
      void readFile(pkg.file).then(
        (contents) => {
          if (download) {
            return response.writeHead(200, { "Content-Type": "application/octet-stream" }).end(contents)
          }
          options.onOpen?.(file)
          return response
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ path: file, name: pkg.name }))
        },
        () => response.writeHead(500).end(),
      )
      return
    }
    // The fixture has working authentication and no available file service by default.
    return response.writeHead(503).end()
  })
  async function close() {
    if (server.listening) {
      const closed = once(server, "close")
      server.close()
      server.closeAllConnections()
      await closed
    }
  }
  try {
    server.listen(0, options.hostname ?? "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw Error("Missing fixture server address")
    return {
      url: `http://${address.address}:${address.port}/app/`,
      requests,
      logins,
      sessions,
      moves,
      mutations,
      packageFile: (path: string) => packages?.get(path)?.file,
      disconnectNextMove() {
        dropNextMoveReply = true
      },
      restoreFileReads() {
        unreadable = undefined
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

const loginPage = `<!doctype html>
<form id="login">
  <label data-tid="LoginForm;Login;edtUsername">Username <input name="username"></label>
  <label id="password-field" data-tid="LoginForm;Login;edtPassword">Password <input name="password" type="password"></label>
  <button data-tid="LoginForm;Login;btnLogin">Login</button>
</form>
<div id="workspace" hidden>
  <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar" onclick="logoutButton.hidden=false">Account</button>
  <button id="logoutButton" data-tid="MF;AppMenuForm;btnLogOut" hidden>Log out</button>
</div>
<script>
  const ownerKey = "fixture-owner";
  let live;
  let rejected = false;
  window.Ext = { getCmp: (id) => id === "password-field" ? {
    isVisible: () => !login.hidden,
    getActiveErrors: () => rejected ? ["Invalid credentials"] : [],
  } : undefined };
  login.onsubmit = async (event) => {
    event.preventDefault();
    rejected = false;
    const fields = new FormData(login);
    fields.set("localOwner", localStorage.getItem(ownerKey) ?? "");
    fields.set("sessionOwner", sessionStorage.getItem(ownerKey) ?? "");
    const response = await fetch("/login", { method: "POST", body: new URLSearchParams(fields) });
    if (!response.ok) { rejected = true; return; }
    const username = fields.get("username");
    localStorage.setItem(ownerKey, username);
    sessionStorage.setItem(ownerKey, username);
    const stored = new URLSearchParams({
      localOwner: localStorage.getItem(ownerKey),
      sessionOwner: sessionStorage.getItem(ownerKey),
    });
    live = new EventSource("/live?" + stored);
    live.onopen = () => {
      window.bg = { app: { Application: { FInstance: { FMainForm: { FMapTree: {
        FServerConnection: { UserName: username }
      } } } } } };
      login.hidden = true;
      workspace.hidden = false;
      if (typeof addPackageControls === "function") addPackageControls();
    };
  };
  /* package support */
  logoutButton.onclick = async () => {
    const response = await fetch("/logout", { method: "POST" });
    if (!response.ok) return;
    live.close();
    workspace.hidden = true;
    logoutButton.hidden = true;
    login.hidden = false;
  };
</script>`

// A Loginom workspace and its native Open dialog. The browser sees the
// package only after the authenticated server returns its metadata.
const packagesScript = (version: string | null = "7.4.2") => `
  function addPackageControls() {
    const control = (parent, tid, label, tag = "button") => {
      const element = document.createElement(tag);
      element.dataset.tid = tid;
      element.textContent = label;
      parent.append(element);
      return element;
    };
    const prefix = "MF;TF";
    const tab = control(workspace, "MF;cntMain;cntWorkspace;Workspace;t.br;tb", "Workspace");
    tab.className = "x-tab-active";
    const home = control(workspace, prefix + ";HomePage;btnCreateUnsavedPackage", "Create package");
    const menu = control(workspace, "MF;cntMain;tlbMainToolbar;btnPackagesMenu", "Packages");
    const open = control(workspace, "MF;MainMenuForm;btnOpenPackage", "Open package");
    open.hidden = true;
    menu.onclick = () => { open.hidden = false; };
    const picker = control(workspace, "OpenDialogForm", "", "div");
    const field = control(picker, "OpenDialogForm;edtFileName", "", "label");
    const input = field.appendChild(document.createElement("input"));
    const submit = control(picker, "OpenDialogForm;btnOpen", "Open");
    picker.id = "package-picker";
    picker.hidden = true;
    const dialog = { $className: "bg.filedialog.view.OpenDialogForm", el: { dom: picker }, hidden: true };
    const loginComponent = window.Ext.getCmp;
    window.Ext.getCmp = (id) => id === picker.id ? dialog : loginComponent(id);
    open.onclick = () => { picker.hidden = dialog.hidden = false; };
    class PackageTreeNode {}
    const active = { Controller: { Node: { data: {} } } };
    const main = window.bg.app.Application.FInstance.FMainForm;
    Object.assign(window.bg.app, { Version: ${JSON.stringify(version)}, PackageTreeNode });
    const fileInfoList = {
      GetDirectoryItems: () => [],
      async GetFileInfoItemsEx(folder) {
        const response = await fetch("/package-list?" + new URLSearchParams({ folder }));
        if (!response.ok) throw Error("Could not list packages");
        return response.json();
      },
    };
    const downloadURL = (path) => "/package?" + new URLSearchParams({ path, download: "1" });
    const directory = (path, method) => fetch("/package-directory?" + new URLSearchParams({ path }), { method }).then(response => response.ok);
    const mutate = async (operation, path, target) => {
      const response = await fetch("/package?" + new URLSearchParams({ operation, path, target }), { method: "POST" });
      await response.text();
      return response.ok;
    };
    const storage = {
      FileInfoList: fileInfoList,
      async CreateFile(path) {
        const url = "/package?" + new URLSearchParams({ path, operation: "stage" });
        if (!(await fetch(url, { method: "POST" })).ok) return null;
        return {
          async WriteBuffer(bytes) {
            if (!(await fetch(url, { method: "PUT", body: bytes })).ok) throw Error("Unable to stage bytes");
          },
        };
      },
      DeleteFile: (path) => fetch(downloadURL(path), { method: "DELETE" }).then(response => response.ok),
      async FileExists(path) {
        const response = await fetch(downloadURL(path), { method: "HEAD" });
        if (!response.ok && response.status !== 404) throw Error("File state unavailable");
        return response.ok;
      },
      DirectoryExists: (path) => directory(path, "GET"),
      CreateDirectory: (path) => directory(path, "POST"),
      CopyFile: (path, target) => mutate("copy", path, target),
      MoveFile: (path, target) => mutate("move", path, target),
      async GetFileInfo(path) {
        const response = await fetch(downloadURL(path), { method: "HEAD" });
        if (!response.ok && response.status !== 404) throw Error("File state unavailable");
        return response.ok ? {
          Size: Number(response.headers.get("Content-Length")),
          Time: new Date(response.headers.get("X-Loginom-Fixture-Mtime") ?? ""),
        } : null;
      },
      async OpenFile(path, mode, share) {
        if (share !== undefined && share !== bg.TBGShareFileMode.sfmShareDenyWrite) return null;
        if (mode !== bg.TBGFileOpenMode.fomRead) return null;
        const response = await fetch(downloadURL(path));
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return { Size: bytes.length, ReadBuffer: (target) => target.set(bytes) };
      },
    };
    Object.assign(window.bg, {
      TBGFileOpenMode: { fomRead: "read" },
      TBGShareFileMode: { sfmShareDenyWrite: 2 },
      TBGFileInfoAttributes: { fiaNormalFilesOnly: "files" },
      selectAllAsync: async (rows) => (receive) => receive(rows),
      forEach: (rows, receive) => rows.forEach(receive),
    });
    window.ReleaseObject = () => {};
    Object.assign(main.FMapTree.FServerConnection, {
      Connected: true,
      Session: { get_FileStorage: () => storage },
      FSession: {},
      FRemoteSession: {},
    });
    const nodes = [];
    main.FMapTree.PackageNodes = { get Count() { return nodes.length; }, Items: (index) => nodes[index] };
    main.FReconnecting = false;
    main.Items = { Workspace: { getActiveTab: () => active } };
    submit.onclick = async () => {
      const response = await fetch("/package?" + new URLSearchParams({ path: input.value }));
      if (!response.ok) return;
      const pkg = await response.json();
      picker.hidden = dialog.hidden = true;
      home.hidden = open.hidden = true;
      control(workspace, prefix + ";ModelForm;cmpDiagram", "Diagram", "div");
      control(workspace, prefix + ";ModelForm;pnlWorkarea", "Work area", "div");
      ["Packages", pkg.name, "Scenario"].forEach((label, i) => control(workspace, prefix + ";cnrNaviMode;b.s_" + i, label, "span"));
      const node = Object.assign(new PackageTreeNode(), { PackageFileName: pkg.path, PackageName: pkg.name });
      active.Controller.Node.data.node = node;
      nodes.push(node);
    };
  }
`
