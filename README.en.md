<h1 align="center">Loginom AI Agent</h1>

<p align="center"><strong>Build and verify analytics workflows in Loginom.</strong><br>
Describe your task in the desktop app or terminal. The agent helps you import data, configure nodes, and check results in Loginom.</p>

<p align="center">
  <a href="https://github.com/gooddaytoday/loginom-ai-agent/releases/latest"><img alt="Latest stable release" src="https://img.shields.io/github/v/release/gooddaytoday/loginom-ai-agent?style=flat-square&amp;label=release"></a>
  <a href="#installation"><img alt="Windows, macOS, and Linux" src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-3d444d?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/gooddaytoday/loginom-ai-agent/releases/latest"><strong>Download</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#example-prompts">Examples</a> ·
  <a href="#documentation-and-development">Documentation</a> ·
  <a href="#support">Support</a> ·
  <a href="README.md" lang="ru">Русский</a>
</p>

![Send a request from the desktop app or CLI. Loginom AI Agent works with the workflow in Loginom.](docs/assets/readme/workflow.svg)

## Installation

Choose the file for your system in the [latest stable release](https://github.com/gooddaytoday/loginom-ai-agent/releases/latest). The release includes notes and SHA-256 checksums to verify your downloads.

| System | Desktop app | Command-line interface (CLI) |
| --- | --- | --- |
| Windows 11+ · x64 | EXE | ZIP |
| macOS 14+ · Apple Silicon | DMG | TAR.GZ |
| Ubuntu 22.04+ / Debian 12+ · x64 | DEB, AppImage | TAR.GZ |

Both the desktop app and CLI bundle the browser and runtime needed to connect to Loginom.

<details>
<summary>File names and desktop installation</summary>

- **Windows.** Run `loginom-ai-agent-win-x64.exe`. The CLI archive is `loginom-ai-agent-cli-*-win32-x64.zip`.
- **macOS.** Open `loginom-ai-agent-mac-arm64.dmg` and move the app to Applications. The CLI archive is `loginom-ai-agent-cli-*-darwin-arm64.tar.gz`.
- **Linux.** Install `loginom-ai-agent-linux-amd64.deb` from the download directory or use the portable `loginom-ai-agent-linux-x86_64.AppImage`. The CLI archive is `loginom-ai-agent-cli-*-linux-x64.tar.gz`.

`*` stands for the version in the archive name.

```sh
sudo apt install ./loginom-ai-agent-linux-amd64.deb
```

AppImage requires FUSE or extraction before use. See the [Linux guide](docs/testing/loginom-ai-agent/linux.md) for system dependencies.

Check the release notes for signing status. Your operating system may display a warning for unsigned installers or macOS builds without Apple notarization.

</details>

## Quick start

To work with workflows, have your Loginom web app URL and sign-in details ready. You also need access to an [AI model](#ai-models).

### Desktop app

1. Open **Loginom AI Agent**. Enter your Loginom web app URL, username, and password in the setup wizard or under **Loginom** in settings. Save the connection.
2. Open **Providers**, connect a model provider, and select a model in the chat.
3. Start a chat and send the [example prompt](#first-workflow). Use **Add files** for tasks that need a file.

### Command line

1. Extract the CLI archive into a dedicated directory and follow the included `INSTALL.md`. Preserve file permissions when extracting on Linux or macOS. Check the installation with `loginom-ai-agent-cli --version` in a new terminal.
2. Set up your Loginom connection and model access.

   ```sh
   loginom-ai-agent-cli loginom setup
   loginom-ai-agent-cli loginom check
   loginom-ai-agent-cli providers login
   ```

3. Change to the directory with the sample file and start `loginom-ai-agent-cli`. Select a model and send the [example prompt](#first-workflow) with the file name.

<details>
<summary>Send a single request from the terminal</summary>

Use `models` to list model IDs. Substitute the ID you want for `provider/model` and use `run`. If an interactive chat is using the same CLI profile, close it first.

```sh
loginom-ai-agent-cli models
loginom-ai-agent-cli run --model "provider/model" "Explain how the Filter node works in Loginom"
```

Run `loginom-ai-agent-cli --help` for the command list.

</details>

## First workflow

Open [`sales.csv`](apps/loginom-site/assets/sales.csv) and choose **Download raw file**. In the desktop app, attach the file to your chat. In the terminal, change to the directory with the file, then launch the CLI. Send this prompt.

> Upload sales.csv to Loginom. The columns are separated by semicolons. Build and run a workflow. Calculate revenue as quantity × price, sum it by region, and show the three regions with the highest revenue.

One way to build this workflow is **Import → Calculator → Grouping → Sort**. Compare your result with these values calculated from the sample file.

| Region | Revenue |
| --- | ---: |
| Moscow (Москва) | 245,000 |
| Kazan (Казань) | 226,000 |
| Saint Petersburg (Санкт-Петербург) | 202,800 |

## Features and examples

Build and edit workflows, configure nodes, import data, and inspect results. For questions about features and settings, the agent uses the bundled Loginom help.

You can document a local `.lgp` package or review its structure. Document generation is available in the Linux desktop app and the CLI. Package quality review requires Python 3.9–3.11 with `lxml`.

If your Loginom Studio instance offers **Create dashboard**, the desktop app can draft a dashboard from the selected node's data. Connect the app to the same Loginom server.

### Example prompts

- **Import.** “Import the attached CSV into Loginom and show the data type assigned to each column.”
- **Data quality.** “Count missing values by column and show how many rows remain after filtering by region.”
- **Workflow review.** “Show where the last grouping node gets its data and which fields it keeps.”
- **Documentation.** “Create a PDF describing the modules and data flow in the attached `.lgp` package.”
- **Package quality.** “Review the node names and notes in this `.lgp` and recommend improvements in a report.”
- **Dashboard.** “Draft a dashboard showing monthly revenue by region” in a chat opened from a node in Studio.

## AI models

Connect a model provider under **Providers** in the app or with `loginom-ai-agent-cli providers login`. Depending on the provider, sign in through your browser or enter an API key. To use your own endpoint in the app, select **Custom OpenAI-compatible provider** and enter its base URL, model ID, and API key if required.

## Security

- Check what data your organization allows you to send to the selected model provider. Prompts and data read by the agent may be sent to the model. When importing a local file, the agent uploads it to the connected Loginom instance.
- Review the action and target file or package when the agent requests permission. Use sample data or a copy of your package for the first run.
- On Linux, the Loginom connection password is stored without encryption in the private user profile. Windows and macOS use operating system credential protection.

## Documentation and development

- [Linux build, installation, and testing](docs/testing/loginom-ai-agent/linux.md)
- [Windows and macOS testing](docs/testing/loginom-ai-agent/README.md)
- [Node handler development and acceptance](docs/node-development/README.md)
- [Repository guidelines](AGENTS.md)

The guides above are in Russian.

To develop from source, install dependencies from the repository root with Bun 1.3.14 and `bun install --frozen-lockfile`. Run `bun test` and `bun typecheck` from the relevant package directory.

## Support

Report bugs or suggest improvements in [GitHub Issues](https://github.com/gooddaytoday/loginom-ai-agent/issues). Include the agent version, operating system, whether you used the desktop app or CLI, steps to reproduce, and expected result. Remove keys, passwords, and customer data from examples.

## Licenses

Loginom AI Agent is based on [OpenCode](https://github.com/anomalyco/opencode) ([MIT](LICENSE)) and includes Loginom Dock components ([AGPL-3.0-only](packages/loginom-runtime/LICENSE)). See the [OpenCode documentation archive](docs/upstream/README.md) for upstream context. Third-party notices and corresponding source are available with the installers in [releases](https://github.com/gooddaytoday/loginom-ai-agent/releases).
