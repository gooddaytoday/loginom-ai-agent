import { randomBytes } from "node:crypto"
import { openStudioWindow, readStudioTitle, type openStudioDisplay } from "./scn-02-observer"
import { bindPackageVariables, readPackageVariablePage } from "./var-05-ui.mjs"
import type { PackageVariable } from "./var-05"

export type VariableOpening = { version: string | null; before: PackageVariable[] }
export type VariableReadback = { rows: PackageVariable[] | null; saved: boolean; saveRequested: boolean }

export async function beginVariableObservation(
  display: Awaited<ReturnType<typeof openStudioDisplay>>,
  options: Parameters<typeof bindPackageVariables>[0],
) {
  const evaluate = await openStudioWindow(display)
  const nonce = "VAR05-" + randomBytes(16).toString("hex")
  const key = "__studioVariableReadback_" + nonce
  const run = async (js: string, stage: string) => {
    const prefix = nonce + "-" + stage
    const code = `void (${publishReadback.toString()})(${JSON.stringify(prefix)}, async () => (${js}))`
    const response = await evaluate(code.replace(/\s*\n\s*/gu, " "), title => readStudioTitle(title, prefix), 45_000)
    if (typeof response !== "object" || response === null || !("value" in response))
      throw Error("Studio observer: package variables could not be verified")
    return response.value
  }
  const start = `(async () => {
    const witness = await (${bindPackageVariables.toString()})(${JSON.stringify(options)},${readPackageVariablePage.toString()});
    window[${JSON.stringify(key)}] = witness.finish;
    return { before: witness.before, version: witness.version };
  })()`
  const finish = `(async () => {
    const read = window[${JSON.stringify(key)}];
    delete window[${JSON.stringify(key)}];
    return await read();
  })()`
  return {
    ...await run(start, "before") as VariableOpening,
    finish: async () => await run(finish, "after") as VariableReadback,
  }
}

async function publishReadback(prefix: string, read: () => Promise<unknown>) {
  const originalTitle = document.title
  const value = await read().then(value => ({ value }), () => ({ unavailable: true }))
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  document.title = prefix + ":" + btoa(String.fromCharCode(...bytes))
  setTimeout(() => {
    if (document.title.startsWith(prefix + ":")) document.title = originalTitle
  }, 10_000)
}
