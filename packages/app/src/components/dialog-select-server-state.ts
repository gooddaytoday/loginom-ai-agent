import { normalizeServerUrl, type ServerConnection } from "@/context/server"

export const DEFAULT_SERVER_USERNAME = "opencode"

export type AddServerDraft = {
  url: string
  name: string
  username: string
  password: string
  error: string
  showForm: boolean
  status: boolean | undefined
}

export type EditServerDraft = {
  id: string | undefined
  value: string
  name: string
  username: string
  password: string
  preservePassword: boolean
  error: string
  status: boolean | undefined
}

export function createAddServerDraft(showForm = false): AddServerDraft {
  return {
    url: "",
    name: "",
    username: DEFAULT_SERVER_USERNAME,
    password: "",
    error: "",
    showForm,
    status: undefined,
  }
}

export function applyAddServerUrlChange(draft: AddServerDraft, url: string) {
  if (url === draft.url) {
    return { draft, previewPassword: draft.password }
  }
  return {
    draft: {
      ...draft,
      url,
      username: DEFAULT_SERVER_USERNAME,
      password: "",
      error: "",
      status: undefined,
    },
    previewPassword: "",
  }
}

export function applyAddServerUsernameChange(draft: AddServerDraft, username: string) {
  if (username === draft.username) {
    return { draft, previewPassword: draft.password }
  }
  return {
    draft: {
      ...draft,
      username,
      password: "",
      error: "",
      status: undefined,
    },
    previewPassword: "",
  }
}

export function applyAddServerPasswordChange(draft: AddServerDraft, password: string) {
  return {
    draft: {
      ...draft,
      password,
      error: "",
    },
    previewPassword: password,
  }
}

export function resolveAddServerSubmission(draft: AddServerDraft): ServerConnection.Http | undefined {
  const normalized = normalizeServerUrl(draft.url)
  if (!normalized) return
  const http: ServerConnection.HttpBase = { url: normalized }
  if (draft.password) {
    http.password = draft.password
    if (draft.username) http.username = draft.username
  }
  const name = draft.name.trim()
  if (name) {
    return { type: "http", displayName: name, http }
  }
  return { type: "http", http }
}

export function serverOrigin(value: string) {
  const normalized = normalizeServerUrl(value)
  if (!normalized || !URL.canParse(normalized)) return
  return new URL(normalized).origin
}

export function createEditServerDraft(conn: ServerConnection.Http, status: boolean | undefined): EditServerDraft {
  return {
    id: conn.http.url,
    value: conn.http.url,
    name: conn.displayName ?? "",
    username: conn.http.username ?? "",
    password: "",
    preservePassword: !!conn.http.password,
    error: "",
    status,
  }
}

export function applyEditServerUrlChange(draft: EditServerDraft, value: string) {
  if (value === draft.value) {
    return { draft, previewPassword: "" }
  }
  return {
    draft: {
      ...draft,
      value,
      password: "",
      preservePassword: false,
      error: "",
      status: undefined,
    },
    previewPassword: "",
  }
}

export function applyEditServerUsernameChange(draft: EditServerDraft, username: string, originalUsername?: string) {
  if (username === draft.username && username === (originalUsername ?? "")) {
    return { draft, previewPassword: draft.password }
  }
  return {
    draft: {
      ...draft,
      username,
      password: "",
      preservePassword: false,
      error: "",
      status: undefined,
    },
    previewPassword: "",
  }
}

export function applyEditServerPasswordChange(draft: EditServerDraft, password: string) {
  return {
    draft: {
      ...draft,
      password,
      preservePassword: false,
      error: "",
    },
    previewPassword: password,
  }
}

export function resolveEditServerSubmission(draft: EditServerDraft, original: ServerConnection.Http) {
  const normalized = normalizeServerUrl(draft.value)
  if (!normalized) return
  const name = draft.name.trim() || undefined
  const username = draft.username || undefined
  const sameUrl = normalized === normalizeServerUrl(original.http.url)
  const origin = serverOrigin(normalized)
  const sameOrigin = origin !== undefined && origin === serverOrigin(original.http.url)
  const sameUser = username === original.http.username
  const password =
    draft.password || (draft.preservePassword && sameUrl && sameOrigin && sameUser ? original.http.password : undefined)
  const changed = !sameUrl || name !== original.displayName || !sameUser || password !== original.http.password
  return {
    normalized,
    name,
    username,
    password,
    changed,
  }
}
