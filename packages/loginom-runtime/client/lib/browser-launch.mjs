import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { browserNetworkPreferences } from './browser-network.mjs';

const require = createRequire(import.meta.url);

export async function prepareBrowserProfile(profile, downloadsPath) {
  const directory = join(profile, 'Default');
  const path = join(directory, 'Preferences');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const existing = await readFile(path, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const preferences = JSON.parse(existing);
  // The application owns credentials. Keep its disposable Chromium profile free of saved form data.
  preferences.credentials_enable_service = false;
  preferences.credentials_enable_autosignin = false;
  preferences.autofill = { ...preferences.autofill, profile_enabled: false, credit_card_enabled: false };
  if (downloadsPath) {
    await mkdir(downloadsPath, { recursive: true, mode: 0o700 });
    if (process.platform === 'linux' && !/[\r\n]/.test(downloadsPath)) {
      const config = browserDownloadEnvironment(profile).XDG_CONFIG_HOME;
      await mkdir(config, { recursive: true, mode: 0o700 });
      await writeFile(join(config, 'user-dirs.dirs'), `XDG_DOWNLOAD_DIR="${downloadsPath.replace(/["\\$`]/g, '\\$&')}"\n`, { mode: 0o600 });
    }
  }
  await writeFile(path, JSON.stringify(browserNetworkPreferences(preferences)), { mode: 0o600 });
}

export function browserDownloadEnvironment(profile, platform = process.platform) {
  return profile && platform === 'linux' ? { XDG_CONFIG_HOME: join(profile, 'xdg') } : {};
}

// Chromium takes the last `--disable-features` only, so everything it has to leave out goes into one flag.
export async function chromiumFeatureOptions(args, platform = process.platform) {
  // Read the installed Playwright's own defaults so a pin update keeps its full feature list.
  const { server } = require('playwright-core/lib/coreBundle');
  const defaults = await server.createPlaywright({ sdkLanguage: 'javascript' }).chromium.defaultArgs({}, false, '');
  const prefix = '--disable-features=';
  const defaultFlags = defaults.filter(arg => arg.startsWith(prefix));
  const features = new Set([...defaultFlags, ...args].flatMap(arg =>
    arg.startsWith(prefix) ? arg.slice(prefix.length).split(',').filter(Boolean) : []));
  // Chromium asks www.google.com at start and again as it closes whether Google's AI mode is offered here.
  features.add('AimEnabled').add('AimServerEligibilityEnabled');
  // macOS usernoted can keep the Alerts helper's resources mapped after Chromium exits.
  if (platform === 'darwin') features.add('SystemNotifications');
  const merged = prefix + [...features].join(',');
  const otherArgs = args.filter(arg => !arg.startsWith(prefix));
  if (defaultFlags.length === 1 && defaultFlags[0] === merged) return { args: otherArgs };
  return { args: [...otherArgs, merged], ignoreDefaultArgs: defaultFlags };
}

// DOM coordinates remain CSS pixels. This policy removes OS DPI variation,
// but page zoom and fractional layout still require tolerant geometry guards.
const acceptanceViewports = new Map([
  ['1024x633', {width:1024, height:633}],
  ['1366x633', {width:1366, height:633}],
  ['1366x768', {width:1366, height:768}],
  ['1280x665', {width:1280, height:665}],
  ['1280x800', {width:1280, height:800}],
  ['1920x945', {width:1920, height:945}],
]);

export function browserLaunch(headless, platform = process.platform, env = process.env, desktopWindow = false, bounds) {
  const acceptance=headless?env.LOGINOM_AI_AGENT_ACCEPTANCE_VIEWPORT:undefined;
  const viewport=acceptanceViewports.get(acceptance??'1280x800');
  if(!viewport)throw Error('Invalid acceptance viewport');
  // An explicit --window-size puts Chromium in the normal window state and
  // overrides --start-maximized on every OS (0.3.8–0.3.9 opened 1280×800 on
  // desktops). Size the window only on Linux without a desktop session (Xvfb
  // stands), where nothing maximizes it and the native Files toolbar would
  // otherwise fall off the edge.
  const fixedSize = platform === 'linux' && !env.XDG_CURRENT_DESKTOP && !env.DESKTOP_SESSION && !env.WAYLAND_DISPLAY;
  // A package view, and a chat the Desktop app gave no bounds, have nothing to
  // place the window by. On macOS such a normal window stays small.
  if (!headless && desktopWindow && (bounds || platform !== 'darwin')) return {
    args: ['--force-device-scale-factor=1',
      ...(bounds ? [`--window-position=${bounds.x},${bounds.y}`, `--window-size=${bounds.width},${bounds.height}`]
        : fixedSize ? ['--window-size=1280,800'] : [])],
    viewport: null,
    windowMode: 'normal',
  };
  return {
    args: headless ? [] : ['--start-maximized', ...(fixedSize ? ['--window-size=1280,800'] : []), '--force-device-scale-factor=1'],
    viewport: headless ? {...viewport} : null,
    windowMode: headless ? 'headless' : 'maximized',
  };
}
