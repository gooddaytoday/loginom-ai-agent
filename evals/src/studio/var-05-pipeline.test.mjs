import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import { sha256 } from "./agent"
import { attempt } from "./attempt"
import { runStudioEval } from "./run"
import { variableExamples, variableRequest } from "./var-05"
import { bindPackageVariables, buildSavedVariableFixture, readPackageVariablePage } from "./var-05-ui.mjs"

const available = Boolean(process.env.STUDIO_EVAL_PLAYWRIGHT && process.env.STUDIO_EVAL_BROWSER)
const productSha = "1".repeat(40)
const caseSha = "2".repeat(40)

function showStudio({ packagePath, seed, readOnly = false, addDisabled = false }) {
  const rows = [...seed]
  class PackageTreeNode {
    ReadOnly = readOnly
    PackageFileName = packagePath
  }
  class PackageVariablesForm {}
  class PackageVariableEditForm {}
  class CollectionProxy { enablePaging = false }
  const proxy = new CollectionProxy()
  const pkg = new PackageTreeNode()
  const session = {}
  const variables = { ParentNode: pkg }
  const workflow = { ParentNode: { ParentNode: pkg } }
  const components = new Map()
  document.body.innerHTML = '<header></header><main></main>'
  const main = document.querySelector("main")
  const controller = { Node: { data: { node: workflow } }, FController: { FView: { el: { dom: main } } } }
  const control = (parent, tid, fields, tag = "button") => {
    const el = document.createElement(tag)
    el.id = "control" + components.size
    el.dataset.tid = "MF;TF;" + tid
    el.textContent = tid.split(";").at(-1)
    parent.append(el)
    components.set(el.id, { el: { dom: el }, ...fields })
    return el
  }
  const bar = document.querySelector("header")
  const menu = document.createElement("section")
  menu.hidden = true
  bar.append(menu)
  control(bar, "tlbMainToolbar;btnPackagesMenu", {}).onclick = () => { menu.hidden = false }
  control(menu, "MainMenuForm;btnCreatePackage", {}).onclick = () => {
    menu.hidden = true
    const dialog = document.createElement("section")
    dialog.setAttribute("role", "dialog")
    document.body.append(dialog)
    const input = document.createElement("input")
    control(dialog, "DialogForm;edtFileName", {}, "label").append(input)
    control(dialog, "DialogForm;btnOpen", {}).onclick = () => {
      if (input.value !== packagePath) throw Error("Wrong fixture path")
      dialog.remove()
    }
  }
  window.fixtureSaves = 0
  control(menu, "MainMenuForm;btnSavePackage", {}).onclick = () => {
    window.fixtureSaves++
    menu.hidden = true
  }
  const crumb = control(document.querySelector("header"), "cnrNaviMode;b.s_Сервер>Пакеты>Пакет",
    { _node: { data: { node: pkg } } })
  crumb.onclick = () => {
    controller.Node.data.node = pkg
    main.replaceChildren()
    const tile = control(main, "PackageListForm;cntTile;ListView;headercontainer;title_Переменные", {})
    tile.ondblclick = () => {
      controller.Node.data.node = variables
      main.replaceChildren()
      const store = {
        isLoading: () => false, isFiltered: () => false, getCount: () => rows.length,
        getTotalCount: () => 0, getProxy: () => proxy,
        getData: () => ({ items: rows.map(row => ({ data: { ...row, DataValue: row.Value } })) }),
      }
      const grid = control(main, "PackageVariablesForm;grdPackageVariables", { getStore: () => store }, "div")
      const add = control(main, "PackageVariablesForm;btnAdd", { disabled: addDisabled })
      controller.FController = Object.assign(new PackageVariablesForm(), {
        FRestricted: false, FView: { el: { dom: main } }, FVariablesStore: store,
        Items: { grdPackageVariables: components.get(grid.id), btnAdd: components.get(add.id) },
      })
      add.onclick = showEditor
    }
  }
  function showEditor() {
    const editor = control(document.body, "PackageVariableEditForm", {}, "section")
    editor.setAttribute("role", "dialog")
    const field = (name, data, tag) => control(editor, "PackageVariableEditForm;" + name, data, tag)
    let selected = 0
    const record = { data: { Value: 5, DisplayText: "Строковый" } }
    const option = document.createElement("button")
    option.textContent = "Строковый"
    option.hidden = true
    editor.append(option)
    option.onclick = () => { selected = 5; option.hidden = true }
    field("cbxDataType", {
      getValue: () => selected,
      getStore: () => ({ getData: () => ({ items: [record] }) }),
      picker: { getNode: () => option, getRecord: () => record },
    })
    field("cbxDataType;trg_picker", {}).onclick = () => { option.hidden = false }
    let isNull = true
    const checkbox = field("cbxNullValue", { getValue: () => isNull })
    const toggle = document.createElement("span")
    toggle.textContent = "NULL"
    checkbox.append(toggle)
    components.get(checkbox.id).displayEl = { dom: toggle }
    toggle.onclick = () => { isNull = !isNull }
    const fieldWithInput = name => {
      const input = document.createElement("input")
      field(name, { getValue: () => input.value }, "label").append(input)
      return input
    }
    const name = fieldWithInput("edtName")
    fieldWithInput("edtDisplayName")
    const value = fieldWithInput("pgcValue;txt")
    components.get(editor.id).Controller = Object.assign(new PackageVariableEditForm(), {
      FOwner: controller.FController, AddMode: true,
      FVariantEditor: { CurrentEditor: { inputEl: { dom: value } }, get Value() { return value.value } },
    })
    field("btnApply", {}).onclick = () => {
      rows.push({ Name: name.value, DataType: selected, Value: isNull ? null : value.value })
      editor.remove()
    }
  }
  const tab = { Controller: controller }
  window.Ext = { getCmp: id => components.get(id) }
  window.bg = { ext: { CollectionProxy }, GetValueType: value => ({
    boolean: 1, bigint: 4, number: Number.isInteger(value) ? 4 : 3, string: 5,
  })[typeof value], app: {
    Version: "7.4.2", PackageTreeNode, PackageVariablesForm, PackageVariableEditForm,
    Application: { FInstance: { FMainForm: {
      FMapTree: { FServerConnection: { Session: session, Connected: true, UserName: "fictional-worker" },
        PackageNodes: { Count: 1 } },
      Items: { Workspace: { getActiveTab: () => tab } },
    } } },
  } }
  window.fixtureAdd = row => rows.push(row)
  window.fixtureRows = () => rows
  window.fixtureSwitch = () => { controller.Node.data.node = { ParentNode: new PackageTreeNode() } }
}

test.skipIf(!available).each(variableExamples)("normal VAR-05 command reaches isolated preparation and verifies %s", async example => {
  const root = await mkdtemp(path.join(tmpdir(), "var05-pipeline-"))
  const { chromium } = await import(pathToFileURL(process.env.STUDIO_EVAL_PLAYWRIGHT).href)
  const browser = await chromium.launch({ executablePath: process.env.STUDIO_EVAL_BROWSER })
  try {
    const page = await browser.newPage()
    const executable = path.join(root, "bin/loginom-ai-agent-cli")
    const accountFile = path.join(root, "account.json")
    const binary = Buffer.from("local CLI fixture for manifest verification")
    await mkdir(path.dirname(executable))
    await writeFile(executable, binary)
    await writeFile(path.join(root, "cli-manifest.json"), JSON.stringify({
      metadata: { sourceDirty: false, sourceCommit: productSha, version: "fixture" },
      files: [{ path: "bin/loginom-ai-agent-cli", sha256: sha256(binary) }],
    }))
    await writeFile(accountFile, JSON.stringify({
      loginom: { url: "https://studio.example.invalid", username: "fictional-worker", password: "example" },
      package_directory: "/private-example",
    }))
    const stub = () => { throw Error("Unexpected agent method") }
    const events = []
    const saved = example === "integer-saved"
    const expected = example === "area-tag" ? { Name: "AreaTag", DataType: 5, Value: null } :
      { Name: "Integer", DataType: 4, Value: 7 }
    let prep
    let savedRows
    const output = await runStudioEval(["--id", "VAR-05"], (sha, id, probe) => attempt(sha, id, probe, {
      stateDir: path.join(root, "eval-state"),
      env: {
        STUDIO_EVAL_CLI: executable, STUDIO_EVAL_PRODUCT_SHA: productSha, STUDIO_EVAL_ACCOUNT: accountFile,
        STUDIO_EVAL_OAUTH: path.join(root, "fictional-oauth.json"), STUDIO_EVAL_VAR05_EXAMPLE: example,
      },
      prepare: async (attemptRoot, cli, account) => {
        expect(cli).toBe(executable)
        expect(account.username).toBe("fictional-worker")
        await mkdir(path.join(attemptRoot, "profile/data"), { recursive: true })
        events.push("prepare CLI")
        return {
          run: stub, scenario: stub,
          observe: async (openingPrompt, prompt, begin) => {
            events.push("open package")
            expect(openingPrompt).toContain(saved ? prep.scenario : "новый пустой черновик")
            expect(prompt).toBe(example === "area-tag" ? variableRequest :
              "Создай целочисленную переменную Integer со значением 7 на странице переменных пакета")
            const finish = await begin(undefined)
            events.push("model turn")
            await page.evaluate(row => window.fixtureAdd(row), expected)
            return { observation: await finish(), cliExitCode: 0 }
          },
        }
      },
      beginVariables: async (_, options) => {
        expect(options.account).toBe("fictional-worker")
        expect(Boolean(options.path)).toBe(saved)
        await page.evaluate(showStudio, { packagePath: options.path, seed: saved ? savedRows : [] })
        await page.evaluate(`(async () => {
          window.witness = await (${bindPackageVariables.toString()})(${JSON.stringify(options)},${readPackageVariablePage.toString()})
        })()`)
        events.push("before")
        const opening = await page.evaluate(() => ({ before: window.witness.before, version: window.witness.version }))
        return {
          ...opening,
          finish: async () => {
            events.push("after")
            return page.evaluate(() => window.witness.finish())
          },
        }
      },
      ui: async (action, input, onCreation) => {
        events.push(action)
        expect(saved).toBe(true)
        if (action === "prepare") {
          prep = input
          expect(input.scenario).toMatch(/^VAR-05-[a-f0-9]{32}\.lgp$/)
          onCreation("confirmed")
          const packagePath = `/${input.homeFolder}/${input.folder}/${input.scenario}`
          await page.evaluate(showStudio, { packagePath, seed: [] })
          await buildSavedVariableFixture(page, input.account.username, packagePath, input.variableSeed)
          savedRows = await page.evaluate(() => window.fixtureRows())
          expect(await page.evaluate(() => window.fixtureSaves)).toBe(1)
          return { version: "7.4.2" }
        }
        if (action === "inspect") return {
          folderPresent: true, files: [{ name: prep.scenario, bytes: Buffer.from("synthetic package").toString("base64") }],
        }
        return action === "cleanup" ? { requested: true } : { removed: true }
      },
    }), () => caseSha)
    expect(output.exitCode).toBe(0)
    expect(output.output).toMatchObject({
      selected: [{ id: "VAR-05", area: "variables" }],
      results: [{ outcome: "PASS", caseSha, productSha, cli: { version: "fixture" },
        studio: { version: "7.4.2" }, variables: { example, after: { saved: false, rows: expect.arrayContaining([expected]) } },
        cleanup: { localAttempt: true, studioFolder: saved ? true : null },
      }],
    })
    expect(events).toEqual(saved
      ? ["prepare CLI", "prepare", "inspect", "open package", "before", "model turn", "after", "inspect", "cleanup", "verify-cleanup"]
      : ["prepare CLI", "open package", "before", "model turn", "after"])
  } finally {
    await browser.close()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)

test.skipIf(!available)("the bound observer rejects the wrong account, unavailable Add and a replaced package", async () => {
  const { chromium } = await import(pathToFileURL(process.env.STUDIO_EVAL_PLAYWRIGHT).href)
  const browser = await chromium.launch({ executablePath: process.env.STUDIO_EVAL_BROWSER })
  try {
    const page = await browser.newPage()
    const bind = (account = "fictional-worker") =>
      page.evaluate(`(async () => {
        window.witness = await (${bindPackageVariables.toString()})({account: ${JSON.stringify(account)}, path: null},${readPackageVariablePage.toString()})
      })()`)
    await page.evaluate(showStudio, { packagePath: null, seed: [] })
    await expect(bind("unrelated-user")).rejects.toThrow("Wrong package or account")
    await page.evaluate(showStudio, { packagePath: null, seed: [], readOnly: true })
    await expect(bind()).rejects.toThrow("Wrong package or account")
    await page.evaluate(showStudio, { packagePath: null, seed: [], addDisabled: true })
    await expect(bind()).rejects.toThrow("Add is unavailable")
    await page.evaluate(showStudio, { packagePath: null, seed: [] })
    await bind()
    await page.evaluate(() => window.fixtureSwitch())
    await expect(page.evaluate(() => window.witness.finish())).rejects.toThrow("Original package/account was replaced")
    await page.evaluate(showStudio, { packagePath: null, seed: [] })
    await bind()
    await page.keyboard.press("Control+s")
    expect(await page.evaluate(() => window.witness.finish())).toEqual({ rows: [], saved: false, saveRequested: true })
  } finally { await browser.close() }
})
