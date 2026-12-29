const sdkIds = new WeakMap<object, number>()
let nextSdkId = 1

export function sdkInstanceId(sdk: object) {
  const existing = sdkIds.get(sdk)
  if (existing !== undefined) return existing
  const id = nextSdkId
  nextSdkId += 1
  sdkIds.set(sdk, id)
  return id
}

export function terminalMountKey(input: { opened: boolean; activeId: string | undefined; sdk: object }) {
  if (!input.opened || !input.activeId) return
  return `${sdkInstanceId(input.sdk)}:${input.activeId}`
}

export function terminalIdFromMountKey(key: string) {
  const separator = key.indexOf(":")
  if (separator === -1) return key
  return key.slice(separator + 1)
}
