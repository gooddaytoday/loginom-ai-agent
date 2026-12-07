export const loginSubmitTimeout = 5_000
export const loginResponseTimeout = 30_000
export const loginLogoutTimeout = 10_000
export const runtimeExitTimeout = 5_000
export const packageViewStartupTimeout = 240_000
export const packageViewPromptTimeout = 45_000
// Allow native cancellation or logout to settle before the Host stops waiting.
export const packageViewCloseTimeout = packageViewPromptTimeout + loginLogoutTimeout + runtimeExitTimeout

// Include local browser cleanup and process exit after the guarded login and logout.
export const shortLoginShutdownTimeout =
  loginSubmitTimeout + loginResponseTimeout + loginLogoutTimeout + 5_000 + runtimeExitTimeout
