import { expect, test } from "bun:test"
import type { NetworkConnections } from "@loginom-ai-agent/loginom-host/network-connections-rpc"
import { closing, loginomState, modelState, shownModels } from "./connections"

const own = {
  loginom: {
    address: "http://loginom.example/app/",
    stand: false,
    contour: "stays",
    administrator: false,
    signedIn: true,
  },
  models: [
    { providerID: "own", name: "qwen3-32b", address: "http://model.example:8000/v1", local: false, contour: "stays", administrator: false },
    { providerID: "openai", name: "OpenAI", local: false, contour: "leaves", administrator: false },
  ],
} satisfies NetworkConnections

const internet = {
  loginom: { ...own.loginom, address: "https://app.loginom.ai/", stand: true, contour: "leaves" },
  models: [own.models[1]],
} satisfies NetworkConnections

test("closing the network is safe while Loginom and one model stay, whatever else leaves", () => {
  expect(closing(own)).toEqual({ works: true, loginom: undefined, models: [own.models[1]] })
})

test.each<[string, NetworkConnections, ReturnType<typeof closing>]>([
  ["both are on the Internet", internet, { works: false, loginom: "leaves", models: internet.models }],
  ["only the model leaves", { ...own, models: internet.models }, { works: false, loginom: undefined, models: internet.models }],
  ["only Loginom leaves", { ...internet, models: [own.models[0]] }, { works: false, loginom: "leaves", models: [] }],
  ["nothing is connected", { models: [] }, { works: false, loginom: "absent", models: [] }],
])("closing the network says what the agent loses: %s", (_name, connections, expected) => {
  expect(closing(connections)).toEqual(expected)
})

test("OpenCode's free catalog is a row only while it is the only model", () => {
  const free = { providerID: "opencode", name: "OpenCode", local: false, contour: "leaves", administrator: false, free: true } as const
  expect(shownModels([free])).toEqual([free])
  expect(shownModels([free, own.models[1]])).toEqual([own.models[1]])
})

test("Loginom works only when the live connection says so", () => {
  const live = { connected: true, loading: false }
  expect(loginomState(own.loginom, "possible", live)).toBe("works")
  expect(loginomState(own.loginom, "possible", { connected: false, loading: true })).toBe("checking")
  expect(loginomState(own.loginom, "now", { connected: false, loading: false })).toBe("disconnected")
  expect(loginomState({ ...own.loginom, administrator: true, signedIn: false }, "now", live)).toBe("signIn")
  expect(loginomState(undefined, "now", live)).toBe("absent")
  expect(loginomState(internet.loginom, "possible", live)).toBe("leaves")
  expect(loginomState(internet.loginom, "now", live)).toBe("cut")
  // The administrator keeps this computer on the Internet, so nothing will leave.
  expect(loginomState(internet.loginom, "never", live)).toBe("works")
})

test("a saved model is connected, not checked, and the contour takes the cloud away", () => {
  expect(modelState(own.models[0], "now")).toBe("connected")
  expect(modelState(own.models[1], "possible")).toBe("leaves")
  expect(modelState(own.models[1], "now")).toBe("cut")
  expect(modelState(own.models[1], "never")).toBe("connected")
})
