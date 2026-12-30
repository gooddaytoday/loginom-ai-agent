#!/usr/bin/env python3
"""Ephemeral isolated Loginom Studio 7.4.2 stand orchestrator (no host bind mounts)."""

from __future__ import annotations

import argparse
import base64
from datetime import datetime, timezone
import hashlib
import io
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET


DEFAULT_SERVER_IMAGE = "loginom-release-server:7.4.2-6e72ef0f1824"
DEFAULT_HTTP_IMAGE = "loginom-release-http:7.4.2-6e72ef0f1824"
EPHEMERAL_PREFIX = "loginom-studio-qa-ephemeral-"
LABEL_MANAGED = "loginom.studio.ephemeral"
LABEL_RUN_ID = "loginom.studio.run_id"
# Match the image's configuration owner so root-owned shared fixtures stay read-only.
SERVER_UID = 7001
SERVER_GID = 7001
PRESEEDED_SHARED_DIR = "Common"
PORT_MIN = 18610
PORT_MAX = 18649
RUN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,32}$")
SUBNET_CANDIDATE_PREFIX = "10.249."
BOOTSTRAP_ADMIN_USER = "admin"
BOOTSTRAP_ADMIN_INITIAL = "admin"
USERS_SPEC = (
    ("qa_designer", "designer"),
    ("qa_viewer", "viewer"),
    ("qa_admin", "admin"),
)

SETTINGS_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<Settings PackagePoolSize="0" Locale="ru_RU">\n'
    '\t<Directories UserStorage="UserStorage" SessionBackup="SessionBackup"/>\n'
    '\t<PasswordPolicy PolicyPreset="None"/>\n'
    '\t<Bindings Bind="0.0.0.0" Port="4580" WSPort="8080"/>\n'
    "</Settings>\n"
)

LOG_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    "<Logging>\n"
    '\t<Common MinLogLevel="llTrace" NeedPackageName="true" LogFileOperatons="true"/>\n'
    "\t<File/>\n"
    "</Logging>\n"
)


class StandError(RuntimeError):
    pass


class SystemRunner:
    def run(self, args: list[str], *, check: bool = True, input_bytes: bytes | None = None, env: dict[str, str] | None = None) -> str:
        proc = subprocess.run(
            args,
            input=input_bytes,
            capture_output=True,
            check=False,
            env=env,
        )
        stdout = proc.stdout.decode("utf-8", errors="replace")
        stderr = proc.stderr.decode("utf-8", errors="replace")
        if check and proc.returncode != 0:
            msg = (stderr or stdout or f"exit {proc.returncode}").strip()
            raise StandError(f"command failed ({args[0]}): {msg[:400]}")
        return stdout

    def http_get_status(self, url: str, timeout: int = 5) -> int:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url, timeout=timeout) as resp:
            resp.read()
            return int(resp.status)

    def ws_upgrade_ok(self, port: int, timeout: int = 5) -> bool:
        key = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
        req = (
            "GET /app/ws/ HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{port}\r\n"
            "Connection: Upgrade\r\n"
            "Upgrade: websocket\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Sec-WebSocket-Key: {key}\r\n\r\n"
        ).encode("ascii")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=timeout) as sock:
                sock.settimeout(timeout)
                sock.sendall(req)
                data = sock.recv(512).decode("latin1", errors="replace")
                return "101" in data.splitlines()[0] if data else False
        except OSError:
            return False


def validate_run_id(run_id: str) -> str:
    if not RUN_ID_RE.match(run_id):
        raise StandError(f"invalid run-id: {run_id}")
    return run_id


def validate_port(port: int) -> int:
    if not (PORT_MIN <= port <= PORT_MAX):
        raise StandError(f"port must be in {PORT_MIN}..{PORT_MAX}, got {port}")
    return port


def stand_names(run_id: str) -> dict[str, str]:
    validate_run_id(run_id)
    base = f"{EPHEMERAL_PREFIX}{run_id}"
    return {
        "network": base,
        "server": f"{base}-server",
        "http": f"{base}-http",
    }


def _find_free_subnet(runner: SystemRunner) -> str:
    used: list[ipaddress.IPv4Network] = []
    net_ids = [line.strip() for line in runner.run(["docker", "network", "ls", "-q"], check=False).splitlines() if line.strip()]
    if net_ids:
        out = runner.run(
            ["docker", "network", "inspect"] + net_ids + ["--format", "{{range .IPAM.Config}}{{.Subnet}} {{end}}"],
            check=False,
        )
        for token in out.split():
            try:
                used.append(ipaddress.ip_network(token, strict=False))  # type: ignore[arg-type]
            except ValueError:
                continue
    routes = runner.run(["ip", "-4", "route"], check=False)
    for line in routes.splitlines():
        token = line.split()[0] if line.split() else ""
        if "/" in token:
            try:
                used.append(ipaddress.ip_network(token, strict=False))  # type: ignore[arg-type]
            except ValueError:
                continue
    for octet in range(10, 251):
        candidate = ipaddress.ip_network(f"{SUBNET_CANDIDATE_PREFIX}{octet}.0/24")
        if all(not candidate.overlaps(existing) for existing in used):
            return str(candidate)
    raise StandError("no free /24 subnet available in 10.249.10.0/24..10.249.250.0/24")


def build_tar_bytes(entries: list[tuple[str, bytes | None, int]], uid: int = SERVER_UID, gid: int = SERVER_GID) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for arcname, payload, mode in entries:
            info = tarfile.TarInfo(name=arcname)
            info.uid = uid
            info.gid = gid
            info.uname = "loginom"
            info.gname = "loginom"
            info.mode = mode
            info.mtime = 0
            if payload is None:
                info.type = tarfile.DIRTYPE
                tf.addfile(info)
            else:
                info.size = len(payload)
                tf.addfile(info, io.BytesIO(payload))
    return buf.getvalue()


def _docker_cp_tar(runner: SystemRunner, container: str, target_dir: str, tar_bytes: bytes) -> None:
    runner.run(["docker", "cp", "-", f"{container}:{target_dir}"], input_bytes=tar_bytes)


def _resolve_playwright_env() -> dict[str, str]:
    repo_root = Path(__file__).resolve().parents[2]
    node_candidates = [
        os.environ.get("STUDIO_EPHEMERAL_NODE", ""),
        str(Path.home() / ".cache/loginom-toolchain/loginom-node/node-v24.19.0-linux-x64/bin/node"),
        str(repo_root / "evals/.bundle/bin/node"),
        shutil.which("node") or "",
    ]
    node_bin = next((p for p in node_candidates if p and Path(p).is_file()), "")
    if not node_bin:
        raise StandError("Node.js binary not found for Studio provisioning helper")

    pw_candidates = [
        os.environ.get("STUDIO_EPHEMERAL_PLAYWRIGHT_PATH", ""),
        str(repo_root / "packages/loginom-runtime/client/node_modules/playwright-core"),
        str(repo_root / "evals/.bundle/runtime/client/node_modules/playwright-core"),
    ]
    pw_path = next((p for p in pw_candidates if p and Path(p).exists()), "playwright-core")

    chrome_candidates = [
        os.environ.get("STUDIO_EPHEMERAL_BROWSER", ""),
        str(Path.home() / ".cache/ms-playwright/chromium-1246/chrome-linux64/chrome"),
        str(repo_root / "evals/.bundle/browsers/chromium-1243/chrome-linux64/chrome"),
    ]
    chrome_bin = next((p for p in chrome_candidates if p and Path(p).is_file()), "")
    if not chrome_bin:
        raise StandError("Chromium binary not found for Studio provisioning helper")

    safe_login = repo_root / "scripts/studio-capabilities/studio-safe-login.mjs"
    if not safe_login.is_file():
        raise StandError(f"missing studio-safe-login.mjs at {safe_login}")

    return {
        "node_bin": node_bin,
        "pw_path": pw_path,
        "chrome_bin": chrome_bin,
        "safe_login": str(safe_login),
    }


def _run_node_helper(runner: SystemRunner, js_source: str, payload: dict, *, timeout_env: dict[str, str] | None = None) -> dict:
    tools = _resolve_playwright_env()
    env = os.environ.copy()
    env["STUDIO_HELPER_PW_PATH"] = tools["pw_path"]
    env["STUDIO_HELPER_CHROME"] = tools["chrome_bin"]
    env["STUDIO_HELPER_SAFE_LOGIN"] = tools["safe_login"]
    if timeout_env:
        env.update(timeout_env)
    stdout = runner.run(
        [tools["node_bin"], "--input-type=module", "-e", js_source],
        input_bytes=(json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"),
        env=env,
    )
    lines = [line.strip() for line in stdout.splitlines() if line.strip()]
    if not lines:
        raise StandError("playwright helper produced no output")
    try:
        return json.loads(lines[-1])
    except json.JSONDecodeError as exc:
        raise StandError(f"playwright helper returned invalid JSON: {exc}") from exc


PROVISION_USERS_JS = r"""
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const req = createRequire(import.meta.url);
const { chromium } = req(process.env.STUDIO_HELPER_PW_PATH);
const { safeStudioLogin } = await import(pathToFileURL(process.env.STUDIO_HELPER_SAFE_LOGIN).href);

const browser = await chromium.launch({
  executablePath: process.env.STUDIO_HELPER_CHROME,
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(45000);
  await page.goto(payload.url + '?testable=true', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await safeStudioLogin(page, payload.bootstrap, { timeout: 60000 });
  await page.waitForFunction(
    () => typeof bg !== 'undefined' && Boolean(bg.app?.Application?.FInstance?.FServerConnection?.ServerContainer?.Session),
    null,
    { timeout: 60000 },
  );
  // Stay on the start page (never open a draft package) and always release
  // enumerators in finally before invoking mutating setters on users.
  // On minified release Studio 7.4.2, GetEnumerator() omits MoveNext(), so
  // fresh-stand provisioning adds users directly and rotates CurrentUser.
  const out = await page.evaluate(async ({ users, rotateAdminPassword, disableDefaults, sharedDirectory }) => {
    const session = await bg.app.Application.FInstance.FServerConnection.ServerContainer.Session;
    const curUser = await session.CurrentUser;
    if (!(await curUser.IsAdmin)) throw new Error('ADMIN_REQUIRED');
    const col = await session.GetUsers();

    async function findUser(targetName) {
      const en = await col.GetEnumerator(bg.TBGDeductorUserKinds.dukAll);
      let found = null;
      try {
        if (en && typeof en.MoveNext === 'function') {
          while (await en.MoveNext()) {
            const item = await en.Current;
            if ((await item.Name).toLowerCase() === targetName.toLowerCase()) {
              found = item;
              break;
            }
          }
        }
      } finally {
        await ReleaseObject(en, true);
      }
      return found;
    }

    function roleFlags(role) {
      if (role === 'designer') {
        return { IsAdmin: false, IsDesigner: true, IsViewer: true, AllowPublish: true, UseGlobalFileStorage: false, SchedulerFullAccess: false, AllowedApplicationModes: 3, Blocked: false };
      }
      if (role === 'viewer') {
        return { IsAdmin: false, IsDesigner: false, IsViewer: true, AllowPublish: false, UseGlobalFileStorage: false, SchedulerFullAccess: false, AllowedApplicationModes: 1, Blocked: false };
      }
      return { IsAdmin: true, IsDesigner: true, IsViewer: true, AllowPublish: true, UseGlobalFileStorage: false, SchedulerFullAccess: true, AllowedApplicationModes: 3, Blocked: false };
    }

    const created = [];
    const sharedUsers = [];
    for (const spec of users) {
      const existing = await findUser(spec.username);
      const userObj = await cast(
        existing || (await col.Add(spec.username, bg.TBGDeductorUserKind.dukUser)),
        bg.IBGDeductorUser,
      );
      if ((await userObj.AuthMode) !== bg.TBGDeductorUserAuthMode.uamLocal) {
        await userObj.set_AuthMode(bg.TBGDeductorUserAuthMode.uamLocal);
      }
      await userObj.SetPassword(spec.password);
      for (const [k, v] of Object.entries(roleFlags(spec.role))) {
        if ((await userObj[k]) !== v) await userObj['set_' + k](v);
      }
      if (spec.role === 'designer' || spec.role === 'viewer') sharedUsers.push(userObj);
      created.push({ username: await userObj.Name, role: spec.role, isAdmin: await userObj.IsAdmin, isDesigner: await userObj.IsDesigner, isViewer: await userObj.IsViewer });
    }

    const directories = await session.GetSharedDirectories();
    const directoryEnumerator = await directories.GetEnumerator();
    let existingDirectory;
    try {
      while (await directoryEnumerator.MoveNext()) {
        const directory = await directoryEnumerator.Current;
        if ((await directory.Name).toLowerCase() === sharedDirectory.toLowerCase()) {
          existingDirectory = directory;
          break;
        }
      }
    } finally {
      await ReleaseObject(directoryEnumerator, true);
    }
    // Loginom treats shared names case-insensitively. Replace the registration while retaining its files.
    if (existingDirectory) await directories.Delete(existingDirectory, false);
    const directory = await directories.Add(sharedDirectory);
    await (await directory.Permissions).Add(sharedUsers);

    for (const name of disableDefaults) {
      const def = await findUser(name);
      if (def) {
        const u = await cast(def, bg.IBGDeductorUser);
        await u.set_Blocked(true);
      }
    }
    if (rotateAdminPassword) {
      const adm = await cast(curUser, bg.IBGDeductorUser);
      await adm.SetPassword(rotateAdminPassword);
    }

    try {
      const s = bg.app.Application.FInstance.FServerConnection.ServerContainer.FServerConnector.$FSession;
      if (s && typeof s.Disconnect === 'function') await s.Disconnect();
      window.onpagehide = null;
    } catch {}
    return { created, sharedDirectory };
  }, {
    users: payload.users,
    rotateAdminPassword: payload.rotateAdminPassword,
    disableDefaults: payload.disableDefaults,
    sharedDirectory: payload.sharedDirectory,
  });
  process.stdout.write(JSON.stringify(out) + '\n');
} finally {
  await browser.close();
}
"""

SEED_SCHEDULER_JS = r"""
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const req = createRequire(import.meta.url);
const { chromium } = req(process.env.STUDIO_HELPER_PW_PATH);
const { safeStudioLogin } = await import(pathToFileURL(process.env.STUDIO_HELPER_SAFE_LOGIN).href);

const browser = await chromium.launch({
  executablePath: process.env.STUDIO_HELPER_CHROME,
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server'],
});
try {
  const isVisible = (el) => Boolean(
    el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
    getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none',
  );
  let stage = 'goto';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(45000);
  try {
    await page.goto(payload.url + '?testable=true', { waitUntil: 'domcontentloaded', timeout: 60000 });
    stage = 'login';
    await safeStudioLogin(page, payload.credentials, { timeout: 60000 });
    stage = 'wait_btn_scheduler';
    await page.waitForFunction(
      () => typeof bg !== 'undefined' && Boolean(document.querySelector('[data-tid="MF;cntMain;tlbMainToolbar;btnScheduler"]')),
      null,
      { timeout: 60000 },
    );
    stage = 'open_scheduler';
    await page.click('[data-tid="MF;cntMain;tlbMainToolbar;btnScheduler"]');
    stage = 'wait_scheduler_tree';
    await page.waitForFunction(() => {
      const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
      if (!panel) return false;
      const treeEl = panel.querySelector(`[data-tid="${panel.getAttribute('data-tid')};trpJobs"]`);
      const tree = treeEl && globalThis.Ext?.getCmp?.(treeEl.id);
      const store = tree?.getStore?.();
      return Boolean(store?.getRoot?.() && store.isLoading?.() === false);
    }, null, { timeout: 45000 });

    stage = 'click_btn_add';
    await page.locator('[data-tid$=";SchedulerForm"] [data-tid$=";btnAdd"]').click();

    stage = 'wait_modal_open';
    await page.waitForFunction(() => {
      const visible = (el) => Boolean(
        el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
        getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none',
      );
      const modal = document.querySelector('[data-tid="MF;ModalWindow_JobEditor"]');
      const body = modal?.querySelector('[data-tid="MF;ModalWindow_JobEditor;JobEditor"]');
      return visible(modal) && visible(body);
    }, null, { timeout: 30000 });

    stage = 'fill_fields';
    await page.evaluate(({ caption, packagePath }) => {
      const body = document.querySelector('[data-tid="MF;ModalWindow_JobEditor;JobEditor"]');
      const prefix = 'MF;ModalWindow_JobEditor;JobEditor;';
      const findCmp = (id) => {
        const el = body.querySelector(`[data-tid="${prefix}${id}"]`);
        const cmp = el && globalThis.Ext?.getCmp?.(el.id);
        return cmp || globalThis.Ext?.getCmp?.(body.id)?.down?.('#' + id) || null;
      };
      const pkgField = findCmp('cbxPackageFileName');
      const capField = findCmp('edtCaption');
      const enField = findCmp('chkEnabled');
      if (!pkgField || !capField || !enField) throw new Error('JOB_EDITOR_FIELDS_MISSING');
      pkgField.setValue(packagePath);
      pkgField.inputEl?.dom?.blur?.();
      capField.setValue(caption);
      capField.inputEl?.dom?.blur?.();
      enField.setValue(true);
      if (pkgField.isValid?.() === false) throw new Error('JOB_EDITOR_INVALID_PACKAGE:' + String(pkgField.getErrors?.() || ''));
      if (capField.isValid?.() === false) throw new Error('JOB_EDITOR_INVALID_CAPTION:' + String(capField.getErrors?.() || ''));
    }, { caption: payload.caption, packagePath: payload.packagePath });

    stage = 'click_apply';
    await page.click('[data-tid="MF;ModalWindow_JobEditor;btnApply"]');
    stage = 'wait_modal_close';
    await page.waitForFunction(() => {
      const visible = (el) => Boolean(
        el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
        getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none',
      );
      const box = document.querySelector('.x-message-box');
      if (visible(box)) return true;
      return !visible(document.querySelector('[data-tid="MF;ModalWindow_JobEditor"]'));
    }, null, { timeout: 30000 });
    const msgErr = await page.evaluate(() => {
      const visible = (el) => Boolean(
        el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 &&
        getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none',
      );
      const box = document.querySelector('.x-message-box');
      return visible(box) ? String(box.textContent || '').trim().slice(0, 240) : '';
    });
    if (msgErr) throw new Error('JOB_EDITOR_APPLY_REFUSED:' + msgErr);

    stage = 'wait_job_in_tree';
    const findCaption = () => page.evaluate(({ caption }) => {
      const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
      if (!panel) return false;
      const tid = panel.getAttribute('data-tid');
      const treeEl = panel.querySelector(`[data-tid="${tid};trpJobs"]`);
      const tree = treeEl && globalThis.Ext?.getCmp?.(treeEl.id);
      const store = tree?.getStore?.();
      if (!store || store.isLoading?.() !== false) return false;
      const root = store.getRoot?.();
      const leaves = [];
      const visit = (n) => {
        if (!n) return;
        if (n.data?.leaf === true) leaves.push(n.data);
        else (n.childNodes || []).forEach(visit);
      };
      visit(root);
      return leaves.some((r) => r.Caption === caption);
    }, { caption: payload.caption });

    let foundInTree = false;
    const deadline = Date.now() + 30000;
    const refreshAt = Date.now() + 3000;
    let refreshed = false;
    while (Date.now() < deadline) {
      if (await findCaption()) {
        foundInTree = true;
        break;
      }
      if (!refreshed && Date.now() >= refreshAt) {
        refreshed = true;
        const refBtn = page.locator('[data-tid$=";SchedulerForm"] [data-tid$=";btnRefresh"]');
        if (await refBtn.count()) await refBtn.click().catch(() => {});
      }
      await page.waitForTimeout(300);
    }
    if (!foundInTree) throw new Error('JOB_NOT_VISIBLE_IN_TREE_AFTER_APPLY');
  } catch (err) {
    throw new Error('SEED_SCHEDULER_STAGE=' + stage + ': ' + (err?.message || String(err)));
  }

  const out = await page.evaluate(async ({ caption }) => {
    const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
    const tid = panel.getAttribute('data-tid');
    const treeEl = panel.querySelector(`[data-tid="${tid};trpJobs"]`);
    const tree = globalThis.Ext?.getCmp?.(treeEl.id);
    const store = tree.getStore();
    const leaves = [];
    const visit = (n) => {
      if (!n) return;
      if (n.data?.leaf === true) leaves.push(n.data);
      else (n.childNodes || []).forEach(visit);
    };
    visit(store.getRoot());
    const found = leaves.find((r) => r.Caption === caption);
    if (!found) throw new Error('SEEDED_JOB_NOT_FOUND');

    const countGrid = (suffix) => {
      const el = panel.querySelector(`[data-tid="${tid};${suffix}"]`);
      const cmp = el && globalThis.Ext?.getCmp?.(el.id);
      const st = cmp?.getStore?.();
      return st ? Number(st.getCount?.() || 0) : 0;
    };
    const initialSessions = countGrid('LogEntries') + countGrid('ActiveSessions');
    try {
      const s = bg.app.Application.FInstance.FServerConnection.ServerContainer.FServerConnector.$FSession;
      if (s && typeof s.Disconnect === 'function') await s.Disconnect();
      window.onpagehide = null;
    } catch {}
    return {
      user_name: String(found.UserName || ''),
      guid: String(found.Guid || ''),
      caption: String(found.Caption || ''),
      package_path: String(found.PackageFileName || ''),
      initial_scheduler_sessions: initialSessions,
    };
  }, { caption: payload.caption });
  process.stdout.write(JSON.stringify(out) + '\n');
} finally {
  await browser.close();
}
"""

INSPECT_SCHEDULER_JS = r"""
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const req = createRequire(import.meta.url);
const { chromium } = req(process.env.STUDIO_HELPER_PW_PATH);
const { safeStudioLogin } = await import(pathToFileURL(process.env.STUDIO_HELPER_SAFE_LOGIN).href);

const browser = await chromium.launch({
  executablePath: process.env.STUDIO_HELPER_CHROME,
  headless: true,
  args: ['--no-sandbox', '--no-proxy-server'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(45000);
  await page.goto(payload.url + '?testable=true', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await safeStudioLogin(page, payload.credentials, { timeout: 60000 });
  await page.waitForFunction(
    () => typeof bg !== 'undefined' && Boolean(document.querySelector('[data-tid="MF;cntMain;tlbMainToolbar;btnScheduler"]')),
    null,
    { timeout: 60000 },
  );
  await page.click('[data-tid="MF;cntMain;tlbMainToolbar;btnScheduler"]');
  await page.waitForFunction(() => {
    const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
    if (!panel) return false;
    const treeEl = panel.querySelector(`[data-tid="${panel.getAttribute('data-tid')};trpJobs"]`);
    const tree = treeEl && globalThis.Ext?.getCmp?.(treeEl.id);
    const store = tree?.getStore?.();
    return Boolean(store?.getRoot?.() && store.isLoading?.() === false);
  }, null, { timeout: 45000 });

  const owner = payload.credentials.username;
  const rows = await page.evaluate(() => {
    const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
    const tid = panel.getAttribute('data-tid');
    const treeEl = panel.querySelector(`[data-tid="${tid};trpJobs"]`);
    const tree = globalThis.Ext?.getCmp?.(treeEl.id);
    const store = tree.getStore();
    const out = [];
    const visit = (n) => {
      if (!n) return;
      if (n.data?.leaf === true) {
        const d = n.data;
        out.push({
          user_name: String(d.UserName || ''),
          guid: String(d.Guid || ''),
          caption: String(d.Caption || ''),
          package_path: String(d.PackageFileName || ''),
          enabled: Boolean(d.Enabled),
        });
      } else {
        (n.childNodes || []).forEach(visit);
      }
    };
    visit(store.getRoot());
    return out;
  });

  const jobs = [];
  for (const row of rows) {
    let schedule = {};
    let dependencies = [];
    if (row.user_name.toLowerCase() === owner.toLowerCase()) {
      const selected = await page.evaluate(({ userName, guid }) => {
        const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
        const tid = panel.getAttribute('data-tid');
        const treeEl = panel.querySelector(`[data-tid="${tid};trpJobs"]`);
        const tree = globalThis.Ext?.getCmp?.(treeEl.id);
        const store = tree.getStore();
        let target = null;
        const visit = (n) => {
          if (!n || target) return;
          if (n.data?.leaf === true && String(n.data.UserName || '') === userName && String(n.data.Guid || '') === guid) {
            target = n;
          } else {
            (n.childNodes || []).forEach(visit);
          }
        };
        visit(store.getRoot());
        if (!target) return false;
        tree.getSelectionModel().select(target);
        return true;
      }, { userName: row.user_name, guid: row.guid });

      if (selected) {
        await page.waitForFunction(() => {
          const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
          if (!panel) return false;
          const tid = panel.getAttribute('data-tid');
          const editBtn = panel.querySelector(`[data-tid="${tid};btnEdit"]`);
          const cmp = editBtn && globalThis.Ext?.getCmp?.(editBtn.id);
          return Boolean(cmp && cmp.isDisabled?.() !== true);
        }, null, { timeout: 15000 });
        await page.locator('[data-tid$=";SchedulerForm"] [data-tid$=";btnEdit"]').click();
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-tid="MF;ModalWindow_JobEditor;JobEditor"]');
          return Boolean(el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none');
        }, null, { timeout: 30000 });
        const details = await page.evaluate(async () => {
          const body = document.querySelector('[data-tid="MF;ModalWindow_JobEditor;JobEditor"]');
          const prefix = 'MF;ModalWindow_JobEditor;JobEditor;';
          const findEl = (id) => body.querySelector(`[data-tid="${prefix}${id}"]`) ??
            body.querySelector(`[data-tid$=";${id}"]`);
          const findCmp = (id) => {
            const el = findEl(id);
            return (el && globalThis.Ext?.getCmp?.(el.id)) || globalThis.Ext?.getCmp?.(body.id)?.down?.('#' + id) || null;
          };
          const readScheduleDate = (name) => {
            const value = findCmp(name)?.getValue?.();
            return value && typeof value.toISOString === 'function' ? value.toISOString() : value;
          };
          const pressed = (name) => {
            const cmp = findCmp('btn' + name);
            return cmp?.getPressed?.() ?? cmp?.pressed;
          };
          const selected = (names, label) => {
            const states = names.map(pressed);
            if (states.some((state) => typeof state !== 'boolean')) return null;
            return names.flatMap((name, i) => states[i] ? [label(name, i)] : []);
          };
          const waitTick = () => new Promise((r) => setTimeout(r, 120));
          const clickTab = async (id) => {
            const el = findEl(id);
            if (el) { el.click(); await waitTick(); }
          };
          await clickTab('tabTriggers');
          await clickTab('tabSchedule');
          const sched = {
            start_time: readScheduleDate('edtStartTime') ?? null,
            // An unreadable field is omitted. A cleared field returns null.
            end_time: readScheduleDate('edtEndTime'),
            browser_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            repeat: Boolean(findCmp('chkRepeat')?.getValue?.()),
            period_count: Number(findCmp('edtPeriodCount')?.getValue?.()) || 0,
            period_type: Number(findCmp('cbbPeriodType')?.getValue?.()) || 0,
            filters: {
              days_of_week: selected(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
                (name) => name.slice(0, 3).toLowerCase()),
              days_of_month: selected(Array.from({ length: 31 }, (_, i) => 'Day' + (i + 1)), (_, i) => i + 1),
              last_day_of_month: pressed('LastDayOfMonth') ?? null,
              months: selected(['January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December'], (_, i) => i + 1),
            },
          };
          await clickTab('pnlTriggers;t.br;tb');
          const depsGrid = findCmp('grdStartAfterJobs');
          const depsStore = depsGrid?.getStore?.();
          const depRows = depsStore ? (depsStore.getRange?.() || []).map((rec) => ({
            predecessor_guid: String(rec.data?.JobGuid || rec.data?.JobGuid2 || ''),
            statuses: Array.isArray(rec.data?.StatusesArray) ? Array.from(rec.data.StatusesArray) : [],
          })) : [];
          return { schedule: sched, dependencies: depRows };
        });
        schedule = details.schedule;
        dependencies = details.dependencies;
        await page.click('[data-tid="MF;ModalWindow_JobEditor;btnCancel"]');
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-tid="MF;ModalWindow_JobEditor"]');
          return !(el && el.isConnected && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none');
        }, null, { timeout: 20000 });
      }
    }
    jobs.push({ ...row, schedule, dependencies });
  }

  const sessions = await page.evaluate(async () => {
    const panel = [...document.querySelectorAll('[data-tid]')].find((el) => el.getAttribute('data-tid')?.endsWith(';SchedulerForm'));
    const tid = panel.getAttribute('data-tid');
    const out = [];
    for (const suffix of ['LogEntries', 'ActiveSessions']) {
      const el = panel.querySelector(`[data-tid="${tid};${suffix}"]`);
      const cmp = el && globalThis.Ext?.getCmp?.(el.id);
      const st = cmp?.getStore?.();
      const range = st?.getRange?.() || [];
      for (const rec of range.slice(0, 100)) {
        const d = rec.data || {};
        out.push({
          source: suffix,
          guid: String(d.Guid || ''),
          job_guid: String(d.JobGuid || ''),
          job_caption: String(d.JobCaption || ''),
          status: d.Status ?? null,
          start_time: d.StartTime && typeof d.StartTime.toISOString === 'function' ? d.StartTime.toISOString() : String(d.StartTime || ''),
        });
      }
    }
    try {
      const s = bg.app.Application.FInstance.FServerConnection.ServerContainer.FServerConnector.$FSession;
      if (s && typeof s.Disconnect === 'function') await s.Disconnect();
      window.onpagehide = null;
    } catch {}
    return out;
  });
  process.stdout.write(JSON.stringify({ available: true, jobs, sessions }) + '\n');
} finally {
  await browser.close();
}
"""


def parse_users_redacted(xml_text: str) -> list[dict]:
    users: list[dict] = []
    try:
        root = ET.fromstring(xml_text.lstrip("\ufeff"))
    except ET.ParseError:
        return users
    for el in root.findall(".//Item"):
        name = el.attrib.get("Name")
        if not name:
            continue
        users.append({
            "name": name,
            "is_admin": el.attrib.get("IsAdmin") == "true",
            "is_designer": el.attrib.get("IsDesigner") == "true",
            "is_viewer": el.attrib.get("IsViewer") == "true",
            "allow_publish": el.attrib.get("AllowPublish") == "true",
            "blocked": el.attrib.get("Blocked") == "true",
            "has_password": bool(el.attrib.get("Password")),
        })
    return users


def _wait_ready(runner: SystemRunner, server_name: str, port: int, timeout_s: int = 90) -> None:
    deadline = time.monotonic() + timeout_s
    ws_listening = False
    while time.monotonic() < deadline:
        state = runner.run(["docker", "inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", server_name])
        status, _, exit_code = state.strip().partition(" ")
        if status != "running":
            raise StandError(f"ephemeral server {server_name} on port {port} is not running (status={status}, exit={exit_code})")
        if not ws_listening:
            tcp = runner.run(["docker", "exec", server_name, "cat", "/proc/net/tcp"], check=False)
            if ":1F90" in tcp:
                ws_listening = True
        if ws_listening:
            try:
                if runner.http_get_status(f"http://127.0.0.1:{port}/app/", timeout=5) == 200:
                    if runner.ws_upgrade_ok(port, timeout=5):
                        return
            except Exception:
                pass
        time.sleep(1.5)
    raise StandError(f"ephemeral stand on port {port} did not become ready within {timeout_s}s")


def _write_private_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def _is_ephemeral_container(info: dict, run_id: str | None = None) -> bool:
    name = str(info.get("Name") or "").lstrip("/")
    labels = (info.get("Config") or {}).get("Labels") or {}
    if not name.startswith(EPHEMERAL_PREFIX):
        return False
    if labels.get(LABEL_MANAGED) != "true":
        return False
    if run_id is not None and labels.get(LABEL_RUN_ID) != run_id:
        return False
    return True


def _inspect_for_teardown(runner: SystemRunner, kind: str, name: str) -> dict | None:
    inspect = ["docker", "inspect"] if kind == "container" else ["docker", "network", "inspect"]
    raw = runner.run([*inspect, name], check=False)
    matches = json.loads(raw) if raw.strip() else []
    if matches:
        return matches[0]
    # Docker can also give no inspect result when the daemon is unavailable.
    list_args = ["docker", kind, "ls"]
    if kind == "container":
        list_args.append("--all")
    names = runner.run([*list_args, "--format", "{{.Name}}" if kind == "network" else "{{.Names}}"])
    if name in names.splitlines():
        raise StandError(f"unable to inspect ephemeral {kind}: {name}")
    return None


def cmd_teardown(runner: SystemRunner, *, state_dir: Path | None, run_id: str | None) -> dict:
    if state_dir:
        for filename in ("stand.json", "stand-pending.json"):
            state_file = state_dir / filename
            if state_file.is_file():
                recorded_id = json.loads(state_file.read_text(encoding="utf-8"))["run_id"]
                if run_id is not None and run_id != recorded_id:
                    raise StandError(f"run-id does not match {filename}")
                run_id = validate_run_id(recorded_id)
    if not run_id:
        return {"action": "teardown", "status": "noop"}
    names = stand_names(run_id)
    removed: list[str] = []
    for cname in (names["http"], names["server"]):
        info = _inspect_for_teardown(runner, "container", cname)
        if info is None:
            continue
        if not _is_ephemeral_container(info, run_id):
            raise StandError(f"refusing to remove non-ephemeral container: {cname}")
        runner.run(["docker", "rm", "-f", cname])
        removed.append(cname)
    net_info = _inspect_for_teardown(runner, "network", names["network"])
    net_removed = False
    if net_info is not None:
        net_labels = net_info.get("Labels") or {}
        if net_labels.get(LABEL_MANAGED) != "true" or net_labels.get(LABEL_RUN_ID) != run_id:
            raise StandError(f"refusing to remove non-ephemeral network: {names['network']}")
        runner.run(["docker", "network", "rm", names["network"]])
        net_removed = True
    if state_dir:
        creds_dir = state_dir / "credentials"
        if creds_dir.exists():
            shutil.rmtree(creds_dir)
        (state_dir / "stand.json").unlink(missing_ok=True)
        (state_dir / "stand-pending.json").unlink(missing_ok=True)
    return {"action": "teardown", "run_id": run_id, "removed_containers": removed, "removed_network": net_removed}


def cmd_up(
    runner: SystemRunner,
    *,
    run_id: str,
    port: int,
    state_dir: Path,
    server_image: str = DEFAULT_SERVER_IMAGE,
    http_image: str = DEFAULT_HTTP_IMAGE,
    gnclient_ini: Path | None = None,
    profile: str = "base",
    provision_users: bool = True,
) -> dict:
    validate_run_id(run_id)
    validate_port(port)
    names = stand_names(run_id)
    pending = state_dir / "stand-pending.json"
    if pending.exists() or (state_dir / "stand.json").exists():
        raise StandError("stand state already exists; tear it down before starting another stand")
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)
    creds_dir = state_dir / "credentials"
    creds_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(creds_dir, 0o700)

    gn_bytes: bytes | None = None
    if gnclient_ini is not None:
        if not gnclient_ini.is_file():
            raise StandError(f"gnclient.ini not found: {gnclient_ini}")
        gn_bytes = gnclient_ini.read_bytes()

    subnet = _find_free_subnet(runner)
    _write_private_json(pending, {
        "run_id": run_id, "network": names["network"],
        "server_container": names["server"], "http_container": names["http"],
    })
    try:
        runner.run([
            "docker", "network", "create",
            "--subnet", subnet,
            "--label", f"{LABEL_MANAGED}=true",
            "--label", f"{LABEL_RUN_ID}={run_id}",
            names["network"],
        ])

        runner.run([
            "docker", "create",
            "--name", names["server"],
            "--user", f"{SERVER_UID}:{SERVER_GID}",
            "--network", names["network"],
            "--network-alias", "server",
            "--network-alias", "loginom-server-7.4.2-test",
            "--add-host", "host.docker.internal:host-gateway",
            "--label", f"{LABEL_MANAGED}=true",
            "--label", f"{LABEL_RUN_ID}={run_id}",
            "--restart", "no",
            server_image,
        ])

        entries: list[tuple[str, bytes | None, int]] = [
            ("workdir", None, 0o700),
            ("workdir/UserStorage", None, 0o700),
            ("workdir/SessionBackup", None, 0o700),
            ("workdir/Logs", None, 0o700),
            ("workdir/Settings.cfg", SETTINGS_XML.encode("utf-8"), 0o600),
            ("workdir/Log.cfg", LOG_XML.encode("utf-8"), 0o600),
        ]
        if gn_bytes is not None:
            entries.append(("workdir/gnclient.ini", gn_bytes, 0o600))
        _docker_cp_tar(runner, names["server"], "/", build_tar_bytes(entries))
        shared_root = [(f"workdir/UserStorage/{PRESEEDED_SHARED_DIR}", None, 0o555)]
        _docker_cp_tar(runner, names["server"], "/", build_tar_bytes(shared_root, uid=0, gid=0))
        runner.run(["docker", "start", names["server"]])

        runner.run([
            "docker", "run", "-d",
            "--name", names["http"],
            "--network", names["network"],
            "-p", f"127.0.0.1:{port}:80",
            "--label", f"{LABEL_MANAGED}=true",
            "--label", f"{LABEL_RUN_ID}={run_id}",
            "--restart", "no",
            http_image,
        ])

        server_json = json.dumps({"wsproxy": True}).encode("utf-8")
        _docker_cp_tar(
            runner,
            names["http"],
            "/usr/local/apache2/htdocs/client",
            build_tar_bytes([("server.json", server_json, 0o644)], uid=0, gid=0),
        )

        _wait_ready(runner, names["server"], port)

        server_info = json.loads(runner.run(["docker", "inspect", names["server"]]))[0]
        http_info = json.loads(runner.run(["docker", "inspect", names["http"]]))[0]
        if server_info.get("Mounts") or http_info.get("Mounts"):
            raise StandError("ephemeral containers must not have host bind mounts")

        url = f"http://127.0.0.1:{port}/app/"
        cred_files: dict[str, str] = {}
        users_payload = []
        for username, role in USERS_SPEC:
            pw = secrets.token_urlsafe(18)
            users_payload.append({"username": username, "role": role, "password": pw})
            cpath = creds_dir / f"{username}.json"
            _write_private_json(cpath, {"url": url, "username": username, "password": pw})
            cred_files[username] = str(cpath)

        if provision_users:
            provisioned = _run_node_helper(runner, PROVISION_USERS_JS, {
                "url": url,
                "bootstrap": {"username": BOOTSTRAP_ADMIN_USER, "password": BOOTSTRAP_ADMIN_INITIAL},
                "users": users_payload,
                "disableDefaults": ["user", "viewer"],
                "rotateAdminPassword": secrets.token_urlsafe(24),
                "sharedDirectory": PRESEEDED_SHARED_DIR,
            })
            if provisioned.get("sharedDirectory") != PRESEEDED_SHARED_DIR:
                raise StandError("Studio provisioning did not register the shared directory")

        meta = {
            "run_id": run_id,
            "profile": profile,
            "port": port,
            "url": url,
            "subnet": subnet,
            "network": names["network"],
            "server_container": names["server"],
            "http_container": names["http"],
            "server_id": server_info["Id"],
            "http_id": http_info["Id"],
            "server_image": server_image,
            "http_image": http_image,
            "users": [u for u, _ in USERS_SPEC],
            "credentials_files": cred_files,
            "created_at_utc": datetime.now(timezone.utc).isoformat(),
        }
        if provision_users:
            meta["preseeded_shared_dir"] = PRESEEDED_SHARED_DIR
        _write_private_json(state_dir / "stand.json", meta)
        pending.unlink()
        return {"action": "up", "status": "ready", **{k: v for k, v in meta.items() if k != "credentials_files"}}
    except BaseException as startup_error:
        try:
            cmd_teardown(runner, state_dir=state_dir, run_id=run_id)
        except Exception as rollback_error:
            raise StandError(f"startup failed: {startup_error}; rollback failed: {rollback_error}") from rollback_error
        raise


def _collect_storage_hashes(runner: SystemRunner, server_name: str) -> dict[str, dict]:
    out = runner.run(
        [
            "docker", "exec", server_name, "find", "/workdir/UserStorage", "-type", "f", "-exec", "sh", "-c",
            'for f do h=$(sha256sum < "$f") || exit 1; s=$(stat -c%s "$f") || exit 1; '
            'printf "%s\\t%s\\t%s\\n" "$f" "${h%% *}" "$s"; done',
            "sh", "{}", "+",
        ],
    )
    files: dict[str, dict] = {}
    for line in sorted(out.splitlines()):
        parts = line.split("\t")
        if len(parts) == 3 and re.fullmatch(r"[0-9a-f]{64}", parts[1]) and parts[2].isdigit():
            files[parts[0]] = {"sha256": parts[1], "size_bytes": int(parts[2])}
    return files


def _build_shared_dirs_xml(shared_dirs: list[tuple[str, list[str]]]) -> bytes:
    root = ET.Element("SharedDirectories")
    for dir_name, allowed_users in shared_dirs:
        directory = ET.SubElement(root, "Item", Name=dir_name)
        permissions = ET.SubElement(directory, "Permissions")
        for username in dict.fromkeys(allowed_users):
            ET.SubElement(permissions, "Item", User=username)
    ET.indent(root, space="\t")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def cmd_seed(
    runner: SystemRunner,
    *,
    state_dir: Path,
    task_dir: Path,
    user: str = "qa_designer",
    shared_dir: str | None = None,
) -> dict:
    meta = json.loads((state_dir / "stand.json").read_text(encoding="utf-8"))
    server_name = meta["server_container"]
    fixtures_dir = task_dir / "fixtures"
    if not fixtures_dir.is_dir():
        raise StandError(f"fixtures directory missing: {fixtures_dir}")

    task_id = task_dir.name
    use_shared = shared_dir or None
    use_personal_ro = task_id == "s13-collaboration-ro" and use_shared is None

    tar_entries: list[tuple[str, bytes | None, int]] = []
    expected_records: list[dict] = []

    if use_shared or use_personal_ro:
        preseeded_shared_dir = meta.get("preseeded_shared_dir")
        needs_shared_config = use_shared is not None and (
            not preseeded_shared_dir or use_shared.lower() != preseeded_shared_dir.lower()
        )
        if use_shared and not needs_shared_config:
            use_shared = preseeded_shared_dir
        storage_dir = use_shared or f"{user}/ro"
        # The preseeded directory already has the required owner and mode.
        if use_personal_ro or needs_shared_config:
            tar_entries.append((f"UserStorage/{storage_dir}", None, 0o555))
        for item in sorted(fixtures_dir.iterdir()):
            if not item.is_file():
                continue
            raw = item.read_bytes()
            rel = f"UserStorage/{storage_dir}/{item.name}"
            mode = 0o444 if not needs_shared_config or item.suffix.lower() == ".lgp" else 0o644
            tar_entries.append((rel, raw, mode))
            expected_records.append({
                "container_path": f"/workdir/{rel}",
                "studio_path": f"/{storage_dir}/{item.name}",
                "kind": "package" if item.suffix.lower() == ".lgp" else "input",
                "name": item.name,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "size_bytes": len(raw),
            })
        if needs_shared_config:
            # Stop loginomd before replacing the config it writes on shutdown.
            runner.run(["docker", "stop", server_name])
        _docker_cp_tar(runner, server_name, "/workdir", build_tar_bytes(tar_entries, uid=0, gid=0))
        if needs_shared_config:
            shared_dirs = [(storage_dir, [user, "qa_viewer"])]
            if preseeded_shared_dir:
                preseeded_users = [
                    username for username, role in USERS_SPEC if role in ("designer", "viewer")
                ]
                shared_dirs.insert(0, (preseeded_shared_dir, preseeded_users))
            shared_config = _build_shared_dirs_xml(shared_dirs)
            _docker_cp_tar(
                runner,
                server_name,
                "/workdir",
                build_tar_bytes([("SharedDirectories.cfg", shared_config, 0o660)]),
            )
            runner.run(["docker", "start", server_name])
            _wait_ready(runner, server_name, meta["port"])
    else:
        # S04's package opens inputs/sales_sample.csv relative to its own directory.
        inputs_dir = "packages/inputs" if task_id == "s04-table-layout" else "inputs"
        tar_entries.extend([
            (f"UserStorage/{user}", None, 0o700),
            (f"UserStorage/{user}/packages", None, 0o700),
            (f"UserStorage/{user}/{inputs_dir}", None, 0o700),
        ])
        for item in sorted(fixtures_dir.iterdir()):
            if not item.is_file():
                continue
            raw = item.read_bytes()
            is_pkg = item.suffix.lower() == ".lgp"
            sub = "packages" if is_pkg else inputs_dir
            rel = f"UserStorage/{user}/{sub}/{item.name}"
            tar_entries.append((rel, raw, 0o644))
            expected_records.append({
                "container_path": f"/workdir/{rel}",
                "studio_path": f"/{user}/{sub}/{item.name}",
                "kind": "package" if is_pkg else "input",
                "name": item.name,
                "sha256": hashlib.sha256(raw).hexdigest(),
                "size_bytes": len(raw),
            })
        _docker_cp_tar(runner, server_name, "/workdir", build_tar_bytes(tar_entries))

    storage_now = _collect_storage_hashes(runner, server_name)
    for rec in expected_records:
        actual = storage_now.get(rec["container_path"])
        if not actual or actual["sha256"] != rec["sha256"]:
            raise StandError(f"seed hash verification failed for {rec['container_path']}")

    manifest: dict = {
        "run_id": meta["run_id"],
        "port": meta["port"],
        "task_id": task_id,
        "user": user,
        "shared_dir": use_shared,
        "files": expected_records,
        "scheduler_predecessor": None,
        "initial_scheduler_sessions": 0,
    }

    if task_id == "s09-scheduler":
        creds = json.loads((state_dir / "credentials" / f"{user}.json").read_text(encoding="utf-8"))
        pred = _run_node_helper(runner, SEED_SCHEDULER_JS, {
            "url": meta["url"],
            "credentials": {"username": creds["username"], "password": creds["password"]},
            "caption": "Предшественник",
            "packagePath": f"/{user}/packages/job_demo.lgp",
        })
        manifest["scheduler_predecessor"] = {
            "user_name": pred.get("user_name"),
            "guid": pred.get("guid"),
            "caption": pred.get("caption"),
            "package_path": pred.get("package_path"),
        }
        manifest["initial_scheduler_sessions"] = int(pred.get("initial_scheduler_sessions") or 0)

    _write_private_json(state_dir / "seed-manifest.json", manifest)
    return {"action": "seed", "task_id": task_id, "file_count": len(expected_records), "shared_dir": use_shared}


def cmd_inspect(
    runner: SystemRunner,
    *,
    state_dir: Path,
    output: Path,
    include_scheduler: bool = True,
    force_scheduler: bool = False,
) -> dict:
    meta = json.loads((state_dir / "stand.json").read_text(encoding="utf-8"))
    server_name = meta["server_container"]
    storage_files = _collect_storage_hashes(runner, server_name)
    users_raw = runner.run(["docker", "exec", server_name, "cat", "/workdir/Users.cfg"], check=False)
    settings_cfg = runner.run(["docker", "exec", server_name, "cat", "/workdir/Settings.cfg"], check=False).strip()
    shared_dirs_cfg = runner.run(["docker", "exec", server_name, "cat", "/workdir/SharedDirectories.cfg"], check=False).strip()

    seed_path = state_dir / "seed-manifest.json"
    seed_task_id = None
    changed_files: list[str] = []
    missing_files: list[str] = []
    if seed_path.is_file():
        seed = json.loads(seed_path.read_text(encoding="utf-8"))
        seed_task_id = seed.get("task_id")
        for entry in seed.get("files") or []:
            cpath = entry.get("container_path")
            actual = storage_files.get(cpath)
            if not actual:
                missing_files.append(cpath)
            elif actual.get("sha256") != entry.get("sha256"):
                changed_files.append(cpath)

    scheduler: dict = {"available": False, "jobs": [], "sessions": []}
    if include_scheduler and (force_scheduler or seed_task_id == "s09-scheduler"):
        cred_path = state_dir / "credentials" / "qa_designer.json"
        if not cred_path.is_file():
            raise StandError("scheduler inspection credentials missing")
        creds = json.loads(cred_path.read_text(encoding="utf-8"))
        password = creds["password"]
        try:
            scheduler = _run_node_helper(runner, INSPECT_SCHEDULER_JS, {
                "url": meta["url"],
                "credentials": {"username": creds["username"], "password": password},
            })
        except StandError as exc:
            detail = str(exc).replace(password, "[REDACTED]") if password else str(exc)
            raise StandError(f"scheduler inspection failed: {detail}") from exc
        if (
            not isinstance(scheduler, dict)
            or scheduler.get("available") is not True
            or not isinstance(scheduler.get("jobs"), list)
            or not isinstance(scheduler.get("sessions"), list)
        ):
            raise StandError("scheduler inspection did not produce an available scheduler snapshot")

    snapshot = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "run_id": meta["run_id"],
        "port": meta["port"],
        "storage_files": storage_files,
        "users": parse_users_redacted(users_raw),
        "settings_cfg": settings_cfg,
        "shared_directories_cfg": shared_dirs_cfg,
        "scheduler": scheduler,
        "seed_comparison": {
            "all_unchanged": not changed_files and not missing_files,
            "changed_files": changed_files,
            "missing_files": missing_files,
        },
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"action": "inspect", "output": str(output), "all_unchanged": snapshot["seed_comparison"]["all_unchanged"]}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_up = sub.add_parser("up")
    p_up.add_argument("--run-id", required=True)
    p_up.add_argument("--port", type=int, default=PORT_MIN)
    p_up.add_argument("--state-dir", type=Path, required=True)
    p_up.add_argument("--server-image", default=DEFAULT_SERVER_IMAGE)
    p_up.add_argument("--http-image", default=DEFAULT_HTTP_IMAGE)
    p_up.add_argument("--gnclient-ini", type=Path, default=Path(os.environ["STUDIO_EPHEMERAL_GNCLIENT_INI"]) if os.environ.get("STUDIO_EPHEMERAL_GNCLIENT_INI") else None)
    p_up.add_argument("--profile", default="base")
    p_up.add_argument("--no-provision-users", action="store_true")

    p_seed = sub.add_parser("seed")
    p_seed.add_argument("--state-dir", type=Path, required=True)
    p_seed.add_argument("--task-dir", type=Path, required=True)
    p_seed.add_argument("--user", default="qa_designer")
    p_seed.add_argument("--shared-dir")

    p_insp = sub.add_parser("inspect")
    p_insp.add_argument("--state-dir", type=Path, required=True)
    p_insp.add_argument("--output", type=Path, required=True)
    p_insp.add_argument("--skip-scheduler", action="store_true")
    p_insp.add_argument("--force-scheduler", action="store_true")

    p_down = sub.add_parser("teardown")
    p_down.add_argument("--state-dir", type=Path)
    p_down.add_argument("--run-id")

    args = parser.parse_args(argv)
    runner = SystemRunner()
    try:
        if args.command == "up":
            result = cmd_up(
                runner,
                run_id=args.run_id,
                port=args.port,
                state_dir=args.state_dir.resolve(),
                server_image=args.server_image,
                http_image=args.http_image,
                gnclient_ini=args.gnclient_ini.resolve() if args.gnclient_ini else None,
                profile=args.profile,
                provision_users=not args.no_provision_users,
            )
        elif args.command == "seed":
            result = cmd_seed(
                runner,
                state_dir=args.state_dir.resolve(),
                task_dir=args.task_dir.resolve(),
                user=args.user,
                shared_dir=args.shared_dir,
            )
        elif args.command == "inspect":
            result = cmd_inspect(
                runner,
                state_dir=args.state_dir.resolve(),
                output=args.output.resolve(),
                include_scheduler=not args.skip_scheduler,
                force_scheduler=args.force_scheduler,
            )
        else:
            result = cmd_teardown(
                runner,
                state_dir=args.state_dir.resolve() if args.state_dir else None,
                run_id=args.run_id,
            )
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except StandError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
