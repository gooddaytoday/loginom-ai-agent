import { chmod, rm } from "node:fs/promises"
import type { State } from "./places"

// The only part with access to Docker. It knows the places by number and can start and stop them, so whoever takes over
// the portal gets no other container and no Docker.
const unix = process.env.HELPER_SOCKET ?? "/run/places/helper.sock"
const docker = process.env.DOCKER_SOCKET ?? "/var/run/docker.sock"
const places = (process.env.PORTAL_PLACES ?? "").split(",").filter(Boolean).map(Number)
const name = (place: number) => `agent-place-${place}`

// Runs inside the place, where the server's password already is. Exit code 3: the agent works.
const busy = `fetch("http://127.0.0.1:4096/api/session/active",{signal:AbortSignal.timeout(5000),headers:{authorization:
"Basic "+btoa("loginom-ai-agent:"+process.env.LOGINOM_AI_AGENT_PASSWORD)}}).then(r=>r.json()).then(r=>process.exit(
Object.keys(r.data).length?3:0),()=>process.exit(1))`
const node = "/opt/loginom/resources/loginom/bin/node"
const patience = Number(process.env.HELPER_PATIENCE ?? 10_000)

async function ask(path: string, method = "GET", body?: object) {
  const response = await fetch(`http://docker${path}`, {
    unix: docker,
    method,
    headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body),
  })
  // 304: already started or stopped.
  if (!response.ok && response.status !== 304) throw new Error(`DOCKER_${response.status} ${path}`)
  return response
}

async function state(place: number): Promise<State> {
  const info = (await (await ask(`/containers/${name(place)}/json`)).json()) as {
    State: { Running: boolean; Health?: { Status: string } }
  }
  if (!info.State.Running) return "stopped"
  return info.State.Health?.Status === "healthy" ? "running" : "starting"
}

/** Whether the agent works there. An answer that did not come in time counts as work: nothing is lost by waiting. */
async function works(place: number) {
  const run = (await (
    await ask(`/containers/${name(place)}/exec`, "POST", { AttachStdout: true, Cmd: [node, "-e", busy] })
  ).json()) as { Id: string }
  const done = ask(`/exec/${run.Id}/start`, "POST", { Detach: false, Tty: false }).then((response) => response.arrayBuffer())
  // A person can freeze everything in the own container, this check too.
  await Promise.race([done.catch(() => undefined), Bun.sleep(patience)])
  const result = (await (await ask(`/exec/${run.Id}/json`)).json()) as { Running: boolean; ExitCode: number | null }
  return result.Running || result.ExitCode === 3
}

const act: Record<string, (place: number) => Promise<Response>> = {
  async start(place) {
    await ask(`/containers/${name(place)}/start`, "POST")
    return new Response(null, { status: 204 })
  },
  async stop(place) {
    if (await works(place).catch(() => false)) return new Response(null, { status: 409 })
    return act.kill(place)
  },
  async kill(place) {
    await ask(`/containers/${name(place)}/stop?t=20`, "POST")
    return new Response(null, { status: 204 })
  },
}

await rm(unix, { force: true })
Bun.serve({
  unix,
  routes: {
    "/places": async () =>
      Response.json(
        Object.fromEntries(await Promise.all(places.map(async (place) => [place, await state(place).catch(() => "stopped")]))),
      ),
    "/places/:place/:action": {
      POST: (request, server) => {
        // Stopping a container takes up to 20 seconds, Bun gives up after 10.
        server.timeout(request, 60)
        const place = Number(request.params.place)
        const action = Object.hasOwn(act, request.params.action) ? act[request.params.action] : undefined
        if (!action || !places.includes(place)) return new Response(null, { status: 404 })
        return action(place)
      },
    },
  },
  error(error) {
    console.error(error.message)
    return new Response(null, { status: 502 })
  },
})
await chmod(unix, 0o666)
console.log(`helper: places ${places.join(", ")}`)
