# CLI and TUI development guide

- Use `@opencode/client` and the location-scoped data in `packages/tui/src/context/data.tsx`.
- Preserve established TUI behavior unless the task intentionally changes it.

## Product CLI (`loginom-ai-agent-cli`)

- `src/loginom-cli.ts` is the product entry. It applies the CLI profile (`src/profile.ts`) before the CLI loads; `src/standalone.ts` answers help, version, `diagnostics export` and the `loginom` commands before the profile opens. Neither may import `@opencode/util/global` statically: it fixes its paths on import.
- `LOGINOM_AI_AGENT_CLI_PROFILE` selects an absolute profile; the bootstrap sets the internal `LOGINOM_AI_AGENT_CLI_ROOT`. The profile root has one writer latch, `.writer`. Never steal it by age or PID, and leave it after unconfirmed cleanup.
- `src/loginom-management.ts` implements `loginom` setup, check, status, cancel-pending and recover through the private Node host. Recovery requires `--acknowledge`; noninteractive setup requires stdin JSON. A configuration refusal emits `LOGINOM_CONFIG_REQUIRED` and exits 2; a connection that is not ready emits `LOGINOM_CONNECTION_NOT_READY` and exits 1 (`src/run/product.ts`).
- Update notices (`src/update-notifier.ts`) use the machine `policy.json` feed when configured, or the build-time `LOGINOM_AI_AGENT_UPDATE_FEED` in Internet mode. Device mode in the profile or the machine policy disables checks. An invalid machine policy also disables checks. A machine feed confines metadata redirects and installer links to its HTTPS origin and directory. The notifier verifies the signature with `@loginom-ai-agent/product/update-signature` and only prints a notice. `LOGINOM_AI_AGENT_NO_UPDATE_NOTIFIER=1`, CI, and the machine policy can turn notices off.
- Build the product executable with `bun script/build.ts --standalone --single --skip-install` from `packages/cli`. Source process tests do not establish installed CLI or interactive TTY acceptance; see the [standalone runbook](../../docs/testing/loginom-ai-agent/standalone-cli.md).
- Closed contour: `index.ts` puts every command behind `NetworkGate`; `server-process.ts` replaces it after the saved service environment applies. What a process left out when it started in the contour is not loaded until a restart; a tightened policy ends requests within a second.
