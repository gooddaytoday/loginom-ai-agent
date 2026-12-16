#!/usr/bin/env python3
"""Run a Studio UI check with the existing isolated Playwright MCP."""
import argparse
import base64
import json
import re
import subprocess
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("role", choices=("worker", "reviewer"))
parser.add_argument("action", type=Path, help="JavaScript async (page, folder) => { ... }")
args = parser.parse_args()
home = Path.home()
profile = json.loads((home / "studio-accounts" / f"{args.role}.json").read_text())
origin = "https://app.loginom.ai"
if re.fullmatch(r"https://app\.loginom\.ai(?::443)?(?:/[^\s]*)?", profile["loginom"]["url"]) is None:
    raise SystemExit("Studio profile origin mismatch")
account = profile["loginom"] | {"folder": profile["package_directory"].strip("/")}
config = (home / ".codex" / "config.toml").read_text()
section = config.split("[mcp_servers.playwright]\n", 1)[1].split("\n[", 1)[0]
settings = dict(line.split(" = ", 1) for line in section.splitlines() if " = " in line)
command = [json.loads(settings["command"]), *json.loads(settings["args"])]
if not {"--headless", "--isolated"}.issubset(command):
    raise SystemExit("Studio Playwright profile must be headless and isolated")

template = r"""async (page) => {
  const account = __ACCOUNT__
  const action = (__ACTION__)
  const origin = "https://app.loginom.ai"
  const tid = (key) => page.locator("[data-tid=" + JSON.stringify(key) + "]:visible").first()
  const avatar = tid("MF;cntMain;tlbMainToolbar;btnAvatar")
  const username = tid("LoginForm;Login;edtUsername").locator("input:visible").first()
  const password = tid("LoginForm;Login;edtPassword").locator("input:visible").first()
  let stage = "navigate", status = "failed", loggedOut = false, result = null
  try {
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(origin + "/app/?testable=true", { waitUntil: "domcontentloaded", timeout: 30000 })
    if (new URL(page.url()).origin !== origin) throw new Error("unexpected origin")
    stage = "login"
    await avatar.or(username).first().waitFor({ state: "visible", timeout: 25000 })
    if (!(await avatar.isVisible())) {
      await username.fill(account.username, { timeout: 15000 })
      await username.press("Tab", { timeout: 5000 })
      const readonly = await password.getAttribute("readonly", { timeout: 5000 })
      if (readonly === null) {
        await password.fill(account.password, { timeout: 15000 })
      } else {
        const applied = await page.evaluate((secret) => {
          const host = document.querySelector('[data-tid="LoginForm;Login;edtPassword"]')
          const cmp = host && globalThis.Ext?.getCmp?.(host.id)
          if (cmp?.setValue) {
            cmp.setReadOnly?.(false)
            cmp.setValue(secret)
            return true
          }
          const input = host?.querySelector("input")
          if (!input) return false
          input.removeAttribute("readonly")
          input.value = secret
          input.dispatchEvent(new Event("input", { bubbles: true }))
          input.dispatchEvent(new Event("change", { bubbles: true }))
          return true
        }, account.password)
        if (!applied) throw new Error("password_apply_failed")
      }
      await tid("LoginForm;Login;btnLogin").click({ timeout: 15000 })
      await avatar.waitFor({ state: "visible", timeout: 25000 })
    }
    stage = "action"
    result = await action(page, account.folder)
    status = "ok"
  } catch {
    // Playwright errors can include the arguments of fill().
  } finally {
    if (await avatar.isVisible().catch(() => false)) {
      try {
        await avatar.click({ timeout: 5000 })
        await tid("MF;AppMenuForm;btnLogOut").click({ timeout: 5000 })
        await username.waitFor({ state: "visible", timeout: 12000 })
        loggedOut = true
      } catch {
        // The isolated browser is closed below, even if Studio blocks logout.
      }
    }
  }
  return "STUDIO_RESULT=" + Buffer.from(JSON.stringify({ status, stage, loggedOut, result })).toString("base64")
}"""
before, rest = template.split("__ACCOUNT__", 1)
middle, after = rest.split("__ACTION__", 1)
code = before + json.dumps(account) + middle + args.action.read_text() + after

with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                      stderr=subprocess.DEVNULL, text=True) as server:
    def rpc(method, params, key=None):
        data = {"jsonrpc": "2.0", "method": method, "params": params}
        if key is not None:
            data["id"] = key
        server.stdin.write(json.dumps(data) + "\n")
        server.stdin.flush()
        if key is None:
            return None
        for line in server.stdout:
            response = json.loads(line)
            if response.get("id") == key:
                return response.get("result", {})
        raise SystemExit("Studio Playwright MCP closed unexpectedly")

    try:
        rpc("initialize", {"protocolVersion": "2024-11-05", "capabilities": {},
                           "clientInfo": {"name": "studio-check", "version": "1"}}, 1)
        rpc("notifications/initialized", {})
        response = rpc("tools/call", {"name": "browser_run_code_unsafe", "arguments": {"code": code}}, 2)
        content = "\n".join(part.get("text", "") for part in response.get("content", []))
        match = re.search(r"STUDIO_RESULT=([A-Za-z0-9+/]+={0,2})", content)
        if not match:
            raise SystemExit("Studio Playwright MCP returned no check result")
        report = json.loads(base64.b64decode(match[1]))
        output = json.dumps(report, ensure_ascii=False)
        for value in (account["password"], account["username"]):
            if value:
                output = output.replace(json.dumps(value, ensure_ascii=False)[1:-1], "[скрыто]")
        print(output)
        if report["status"] != "ok" or not report["loggedOut"]:
            raise SystemExit(1)
    finally:
        server.terminate()
        try:
            server.wait(timeout=8)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()
