// @refresh reload

import "./diagnostics"
import "./styles.css"
import { render } from "solid-js/web"
import { api } from "./api"
import { DesktopApp } from "./desktop-app"
import { startDesktopMenu } from "./platform/menu"
import { startDeepLinks } from "./startup/deep-links"
import { requireRendererRoot } from "./startup/root"
import { desktopVersion, initializeSentry } from "./startup/sentry"

const root = requireRendererRoot()

const version = desktopVersion()

startDesktopMenu(api)

startDeepLinks(api)

const dispose = render(() => <DesktopApp api={api} version={version} />, root)
// Release the app and plugin subscriptions before Chromium tears down the renderer's connections.
window.addEventListener("pagehide", dispose, { once: true })

if (!window.electron.bootstrap.closedNetwork) void initializeSentry(version)
