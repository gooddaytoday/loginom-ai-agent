import type { SelectedLineRange } from "@/context/file"

type HandoffSession = {
  prompt: string
  files: Record<string, SelectedLineRange | null>
}

const MAX = 40

const store = {
  session: new Map<string, HandoffSession>(),
  terminal: new Map<string, string[]>(),
}

const touch = <K, V>(map: Map<K, V>, key: K, value: V) => {
  map.delete(key)
  map.set(key, value)
  while (map.size > MAX) {
    const first = map.keys().next().value
    if (first === undefined) return
    map.delete(first)
  }
}

export const setSessionHandoff = (key: string, patch: Partial<HandoffSession>) => {
  const prev = store.session.get(key) ?? { prompt: "", files: {} }
  touch(store.session, key, { ...prev, ...patch })
}

export const getSessionHandoff = (key: string) => store.session.get(key)

export const setTerminalHandoff = (key: string, value: string[], identity: string) => {
  touch(store.terminal, `${identity}\0${key}`, value)
}

export const getTerminalHandoff = (key: string, identity: string) => store.terminal.get(`${identity}\0${key}`)

export function clearTerminalHandoff(identity: string) {
  for (const key of store.terminal.keys()) {
    if (key.startsWith(`${identity}\0`)) store.terminal.delete(key)
  }
}
