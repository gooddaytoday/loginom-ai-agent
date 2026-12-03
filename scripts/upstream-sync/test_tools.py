#!/usr/bin/env python3
"""Behavior tests for apply-identity.py, merge_oracle.py and the gate verify-accepted.py on private Git fixtures (no network, no bun).

Every test builds a base commit, a fork commit and an upstream commit, then a "resolution" the way a person would leave it,
and asserts what the tool reports. Run: python3 -I scripts/upstream-sync/test_tools.py
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENV = dict(os.environ, GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1", LC_ALL="C",
           GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
           GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
BODY = "".join(f"line {i}\n" for i in range(1, 13))


def lines_with(n, text):
    return BODY.replace(f"line {n}\n", text + "\n")


class Fixture:
    """base -> fork (branch `fork`) and base -> upstream (branch `upstream`); `resolve` leaves the result as HEAD."""

    def __init__(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="upstream-sync-test.")
        self.dir = Path(self._tmp.name)
        self.git("init", "-q", "-b", "base")

    def close(self):
        self._tmp.cleanup()

    def git(self, *args, check=True):
        p = subprocess.run(["git", "-C", str(self.dir), *args], capture_output=True, text=True, env=ENV)
        if check and p.returncode:
            raise AssertionError(f"git {args}: {p.stderr}")
        return p.stdout.strip()

    def write(self, path, text, mode=None):
        full = self.dir / path
        full.parent.mkdir(parents=True, exist_ok=True)
        full.write_text(text)
        if mode:
            full.chmod(mode)

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)
        return self.git("rev-parse", "HEAD")

    def start(self, base, fork, upstream):
        """base/fork/upstream: callables that edit the working tree for each commit."""
        base()
        self.base = self.commit("base")
        self.git("checkout", "-q", "-b", "fork")
        fork()
        self.fork = self.commit("fork")
        self.git("checkout", "-q", "-b", "upstream", self.base)
        upstream()
        self.upstream = self.commit("upstream")
        return self

    def begin_merge(self):
        self.git("checkout", "-q", "--detach", self.fork)
        self.git("-c", "rerere.enabled=false", "merge", "--no-commit", "--no-ff", self.upstream, check=False)

    def resolve(self, edits=None, deletes=(), decisions=None, hook=None):
        """Merge upstream into the fork, apply `edits` {path: text} and `deletes`, write the decision file from `decisions`
        {path: (rule, reason)}, run `hook`, commit as the result; `self.result` is that merge commit."""
        self.begin_merge()
        for path, text in (edits or {}).items():
            self.write(path, text)
        for path in deletes:
            (self.dir / path).unlink()
        if decisions:
            self.write("docs/upstream-sync/merge-decisions.json", json.dumps(
                {"format": 1, "decisions": [{"path": p, "rule": r, "reason": t} for p, (r, t) in decisions.items()]}))
        if hook:
            hook()
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "result")
        self.result = self.git("rev-parse", "HEAD")

    def accepted(self, *extra, merge=None):
        cmd = [sys.executable, "-I", str(HERE / "verify-accepted.py"), "--repo", str(self.dir), "--fork", self.fork,
               "--upstream", self.upstream, "--merge", merge or self.result, *extra]
        p = subprocess.run(cmd, capture_output=True, text=True, env=ENV)
        return p.returncode, p.stdout + p.stderr

    def identity(self, *args):
        p = subprocess.run([sys.executable, "-I", str(HERE / "apply-identity.py"), "--repo", str(self.dir), *args],
                           capture_output=True, text=True, env=ENV)
        return p.returncode, p.stdout, p.stderr


class FixtureCase(unittest.TestCase):
    def setUp(self):
        self.fx = Fixture()
        self.addCleanup(self.fx.close)


class ApplyIdentitySince(FixtureCase):
    def seed(self, upstream):
        return self.fx.start(lambda: self.fx.write("packages/core/src/old.ts", BODY + "// fork\n"),
                             lambda: self.fx.write("fork.txt", "fork\n"), upstream)

    def test_sees_files_of_an_uncommitted_merge(self):
        fx = self.seed(lambda: self.fx.write("packages/core/src/new.ts", "export const f = process.env.OPENCODE_NEW_FLAG\n"))
        fx.begin_merge()
        code, out, _ = fx.identity("--since", fx.fork, "--check")
        self.assertEqual((code, out.split()), (1, ["packages/core/src/new.ts"]))
        fx.identity("--since", fx.fork)
        self.assertIn("LOGINOM_AI_AGENT_NEW_FLAG", (fx.dir / "packages/core/src/new.ts").read_text())

    def test_sees_the_same_files_after_the_merge_commit(self):
        fx = self.seed(lambda: self.fx.write("packages/core/src/new.ts", "export const f = process.env.OPENCODE_NEW_FLAG\n"))
        fx.resolve()
        code, out, _ = fx.identity("--since", fx.fork, "--check")
        self.assertEqual((code, out.split()), (1, ["packages/core/src/new.ts"]))

    def test_sees_a_file_upstream_moved_and_edited(self):
        def upstream():
            self.fx.git("mv", "packages/core/src/old.ts", "packages/core/src/moved.ts")
            self.fx.write("packages/core/src/moved.ts", BODY + "const d = '.opencode/agent'\n")
        fx = self.seed(upstream)
        fx.begin_merge()
        code, out, _ = fx.identity("--since", fx.fork, "--check")
        self.assertEqual((code, out.split()), (1, ["packages/core/src/moved.ts"]))

    def test_sees_a_resolution_file_that_is_not_staged_yet(self):
        fx = self.seed(lambda: self.fx.write("packages/core/src/new.ts", "export const ok = 1\n"))
        fx.begin_merge()
        fx.write("packages/core/src/by-hand.ts", "export const f = process.env.OPENCODE_BY_HAND\n")
        code, out, _ = fx.identity("--since", fx.fork, "--check")
        self.assertEqual((code, out.split()), (1, ["packages/core/src/by-hand.ts"]))

    def test_leaves_a_clean_merge_alone(self):
        fx = self.seed(lambda: self.fx.write("packages/core/src/new.ts", "export const ok = 1\n"))
        fx.begin_merge()
        self.assertEqual(fx.identity("--since", fx.fork, "--check")[0], 0)

    DOC = "packages/web/src/content/docs/cli.mdx"
    TABLE = "| `OPENCODE_CONFIG` | Path to a config file |\n| `OPENCODE_API_KEY` | Zen key |\nSee `ai.opencode.managed`.\n"

    def test_f6_the_documented_step_names_the_variables_in_a_docs_table(self):
        fx = self.seed(lambda: self.fx.write(self.DOC, self.TABLE))
        fx.begin_merge()
        self.assertEqual(fx.identity("--since", fx.fork, "--check")[0], 0)
        code, out, _ = fx.identity(self.DOC)
        self.assertEqual(out.split(), [self.DOC])
        text = (fx.dir / self.DOC).read_text()
        self.assertIn("`LOGINOM_AI_AGENT_CONFIG`", text)
        self.assertIn("`OPENCODE_API_KEY`", text)
        self.assertIn("`ai.opencode.managed`", text)


class ApplyIdentityRules(unittest.TestCase):
    """B1.4a: what the first run over the OpenCode 2 tree broke, each case taken from the file where it happened."""

    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("apply_identity", HERE / "apply-identity.py")
        cls.ai = importlib.util.module_from_spec(spec); spec.loader.exec_module(cls.ai)

    def assertKept(self, *texts):
        for text in texts:
            self.assertEqual(self.ai.transform(text), text)

    def test_a_property_named_opencode_is_not_a_directory(self):
        self.assertKept("expect(registered()?.opencode).toBe(first?.opencode)",       # tui/test/keymap.test.tsx
                        'start("gpt", { openai: [key], ...opencode }, requests)',     # core/test/voice.test.ts
                        "expect(allThemes().opencode).toBe(theme)", "value!.opencode")
        self.assertEqual(self.ai.transform('path.join(dir, ".opencode") + " ~/.opencode/bin" + "C:\\\\me\\\\.opencode\\\\bin"'),
                         'path.join(dir, ".loginom-ai-agent") + " ~/.loginom-ai-agent/bin" + "C:\\\\me\\\\.loginom-ai-agent\\\\bin"')

    def test_a_directory_in_a_regular_expression_or_a_template_is_renamed(self):
        # gui-plugins/src/details/config-file.ts tests the project root, core/test/config/config.test.ts the watcher paths.
        self.assertEqual(self.ai.transform(r"!/[\\/]\.opencode[\\/]?$/.test(root.path)"), r"!/[\\/]\.loginom-ai-agent[\\/]?$/.test(root.path)")
        self.assertEqual(self.ai.transform("path.includes(`${path.sep}.opencode${path.sep}`)"),
                         "path.includes(`${path.sep}.loginom-ai-agent${path.sep}`)")
        self.assertKept("Provider.ID.opencode, x.opencode[0]")

    def test_an_escaped_upstream_host_keeps_its_name(self):
        self.assertKept(r"server.replace(/^https:\/\/console\.opencode\.ai(?=\/|$)/, defaultServer)")   # core/src/console-access.ts

    def test_upstream_urls_and_theme_files_keep_their_names(self):
        self.assertKept('? "https://formulae.brew.sh/api/formula/opencode.json"',          # cli/src/services/updater.ts
                        'import opencode from "./assets/v2/opencode.json" with { type: "json" }',   # tui/src/theme/index.ts
                        "// (mirrors theme/assets/opencode.json) since")
        self.assertEqual(self.ai.transform('fetch(`${url.origin}/config/opencode.json`); path.join(home, "opencode.db")'),
                         'fetch(`${url.origin}/config/loginom-ai-agent.json`); path.join(home, "loginom-ai-agent.db")')

    def test_a_name_after_an_escape_is_renamed_like_the_rest(self):
        # gui-plugins/src/ssh/bootstrap.ts prints the frame end after `\n` and parses it after `\r?\n`.
        self.assertEqual(self.ai.transform("printf '\\\\nOPENCODE_SSH_REGISTRATION_END\\\\n'\n/OPENCODE_SSH_REGISTRATION_BEGIN\\r?\\nOPENCODE_SSH_REGISTRATION_END/"),
                         "printf '\\\\nLOGINOM_AI_AGENT_SSH_REGISTRATION_END\\\\n'\n/LOGINOM_AI_AGENT_SSH_REGISTRATION_BEGIN\\r?\\nLOGINOM_AI_AGENT_SSH_REGISTRATION_END/")
        self.assertKept("VITE_OPENCODE_CHANNEL", "fooOPENCODE_X")

    def test_variables_only_unprocessed_code_reads_keep_their_names(self):
        self.assertKept("      OPENCODE_ZIG_CPU: baseline",                             # read by process-daemon/build.rs
                        'echo "OPENCODE_REAL_ZIG=$(command -v zig)" >> "$GITHUB_ENV"',  # read by process-daemon/script/release-bin/zig
                        "OPENCODE_API_KEY OPENCODE_GO_API_KEY")

    def test_package_configs_their_tests_and_vite_js_are_covered(self):
        self.assertTrue(self.ai.wants("packages/desktop/electron.vite.config.test.ts"))
        self.assertTrue(self.ai.wants("packages/app/vite.js"))
        self.assertFalse(self.ai.wants("packages/app/vite.icons.ts"))   # its placeholders pair with index.html, which is not text here
        self.assertFalse(self.ai.wants("packages/tui/test/cli/tui/inline-tool-wrap-snapshot.test.tsx"))   # pairs with its .snap
        self.assertFalse(self.ai.wants("packages/core/drizzle.config.ts"))   # an upstream developer's home path


class ApplyIdentityCommand(unittest.TestCase):
    """B2.7a5–a6: the CLI, TUI and server tell the user to run loginom-ai-agent-cli, not opencode; each case from its file."""

    CLI = "packages/cli/src/x.ts"

    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location("apply_identity", HERE / "apply-identity.py")
        cls.ai = importlib.util.module_from_spec(spec); spec.loader.exec_module(cls.ai)

    def assertRenamed(self, path, *texts):
        for text in texts:
            self.assertEqual(self.ai.transform(text, path), text.replace("opencode", "loginom-ai-agent-cli"), text)

    def assertKept(self, path, *texts):
        for text in texts:
            self.assertEqual(self.ai.transform(text, path), text)

    def test_the_command_in_messages_is_the_product_command(self):
        self.assertRenamed("packages/cli/src/services/service-config.ts", "throw new Error(`Usage: opencode service get ${selected}`)",
                           'throw new Error("Usage: opencode service unset env <key>")')
        self.assertRenamed("packages/cli/src/commands/handlers/pair.ts", 'run `opencode pair --remote` again to retry.", "run `opencode pair`.")',
                           "run `opencode service set env HTTPS_PROXY <url>`")
        self.assertRenamed("packages/cli/src/mini.ts", 'fail("opencode mini requires a TTY stdout")')
        self.assertRenamed("packages/cli/src/commands/handlers/stats.ts", 'style("opencode stats", primary, options.color)')
        self.assertRenamed("packages/cli/src/commands/handlers/acp.ts", "process.stderr.write(`opencode acp: ${failure}\\n`)")
        self.assertRenamed("packages/cli/src/commands/handlers/mcp/auth.ts", "Add one with \\`opencode mcp add\\` or in loginom-ai-agent.json")
        self.assertRenamed("packages/tui/src/util/presentation.ts", 'row("Continue", `opencode -s ${input.session.sessionID}`)')
        self.assertRenamed("packages/tui/src/mini/splash.ts", "const command = `opencode mini -s ${meta.session_id}`")
        self.assertRenamed("packages/tui/src/util/error.ts", '"Try: `opencode models` to list available models",')
        self.assertRenamed("packages/tui/src/feature-plugins/system/stats.tsx", "          opencode / stats\n")
        self.assertRenamed("packages/tui/src/component/dialog-update.tsx", "Restart closes {Product.name}, then run opencode to use the new version.")
        self.assertRenamed("packages/tui/src/util/presentation.ts", "`  ${dim}Run ${reset}${bold}opencode${reset}${dim} to use ${reset}`")
        self.assertRenamed("packages/server/src/process.ts", 'action: "Run `opencode service restart` after checking the service logs.",')
        self.assertRenamed("packages/tui/test/util/presentation.test.ts", '["  Loginom AI", "  Run opencode to use 2.0.0"]')
        # right after an escape, as the names of VARIABLE
        self.assertRenamed(self.CLI, 'throw new Error("Usage:\\nopencode service get <key>")', '"Done.\\nRun opencode to use 2.0.0"')

    def test_names_that_are_not_the_command_keep_their_spelling(self):
        self.assertKept(self.CLI, 'import { OpenCode } from "@opencode/client/promise"', "gh attestation verify --repo anomalyco/opencode",
                        'style("opencode.ai", "2", options.color)', 'openUrl("https://opencode.ai/docs")',
                        'providerID: "opencode"', 'id: "opencode.stats"', 'const APP = "opencode"', "opencode-pty daemon",
                        "cli-linux-x64/bin/opencode service start",   # the default build's binary is still named opencode
                        # the command path and the help of the CLI run from source: its root is opencode without the build define
                        '[["--server", url, "models"], "opencode models"]', '"opencode mcp auth [flags] [<name>]"', '"opencode mcp list"',
                        # other tasks: the updater (B2.7d), ACP terminal auth (B2.7a7); subcommands outside the list
                        "Fix the issue above, then run opencode upgrade again.", "Run `opencode auth login` in the terminal",
                        "Run `opencode --session ses_1`", "(`service`, `opencode serve`, or `--standalone`)", "opencode pairing code",
                        "how to spawn opencode.", "Run opencode to finish")

    def test_other_packages_keep_the_words(self):
        line = "Run `opencode pair` to get a new one; `opencode service set remote`."
        for path in ("packages/app/src/runtime/i18n/en.ts", "packages/core/src/plugin/skill/opencode.md", "packages/gui-plugins/src/pairing/main.ts",
                     "packages/cli/script/build.ts", ".github/workflows/test.yml", ""):
            self.assertKept(path, line)
        self.assertRenamed("packages/tui/test/x.test.ts", line)


class GateCase(FixtureCase):
    """Tests of the acceptance gate: each builds a real Git merge, leaves a result the way a person would, and asserts the verdict."""

    def assertRejected(self, fx, category, path, *extra):
        code, out = fx.accepted(*extra)
        self.assertEqual(code, 1, out)
        self.assertIn(f"FAIL {category}: {path}", out)
        self.assertIn("RESULT: REJECTED", out)
        return out

    def assertAccepted(self, fx, *extra):
        code, out = fx.accepted(*extra)
        self.assertEqual(code, 0, out)
        self.assertIn("RESULT: ACCEPTED", out)
        return out


class GateNewFiles(GateCase):
    NEW = "export const a = 1\nexport const flag = process.env.OPENCODE_NEW_FLAG\nexport const b = 2\n"
    PATH = "packages/core/src/new.ts"

    def seed(self):
        return self.fx.start(lambda: self.fx.write("keep.txt", "keep\n"), lambda: self.fx.write("fork.txt", "fork\n"),
                             lambda: self.fx.write(self.PATH, self.NEW))

    def test_accepts_the_file_with_the_fork_names(self):
        fx = self.seed(); fx.resolve({self.PATH: self.NEW.replace("OPENCODE_", "LOGINOM_AI_AGENT_")})
        self.assertAccepted(fx)

    def test_rejects_the_file_with_upstream_names_where_the_oracle_maps_them(self):
        fx = self.seed(); fx.resolve()
        self.assertRejected(fx, "deviation", self.PATH)

    def test_rejects_an_empty_file_in_place_of_the_added_one(self):
        fx = self.seed(); fx.resolve({self.PATH: ""})
        self.assertRejected(fx, "deviation", self.PATH)

    def test_rejects_a_truncated_added_file(self):
        fx = self.seed(); fx.resolve({self.PATH: "export const a = 1\n"})
        self.assertRejected(fx, "deviation", self.PATH)

    def test_rejects_a_missing_added_file(self):
        fx = self.seed(); fx.resolve(deletes=[self.PATH])
        self.assertRejected(fx, "deviation", self.PATH)

    def test_accepts_a_truncated_file_with_a_decision_and_warns(self):
        fx = self.seed(); fx.resolve({self.PATH: "export const a = 1\n"}, decisions={self.PATH: ("STANDING-7", "product ships its own version")})
        out = self.assertAccepted(fx)
        self.assertIn(f"- {self.PATH}: upstream-added lines missing", out)


class GateCommandName(GateCase):
    """The oracle applies the command rule by the file's path, as apply-identity --since does during a resolution."""
    HINT = "export const hint = \"Run `opencode pair` to get a new one.\"\n"

    def test_the_resolution_apply_identity_leaves_is_the_oracle(self):
        fx = self.fx.start(lambda: self.fx.write("keep.txt", "keep\n"), lambda: self.fx.write("fork.txt", "fork\n"),
                           lambda: [self.fx.write(p, self.HINT) for p in ("packages/server/src/hint.ts", "packages/app/src/hint.ts")])
        fx.resolve(hook=lambda: fx.identity("--since", fx.fork))
        self.assertIn("`loginom-ai-agent-cli pair`", (fx.dir / "packages/server/src/hint.ts").read_text())
        self.assertEqual((fx.dir / "packages/app/src/hint.ts").read_text(), self.HINT)
        self.assertAccepted(fx)


class GateBothSidesChanged(GateCase):
    def seed(self):
        return self.fx.start(lambda: self.fx.write("src/a.ts", BODY),
                             lambda: self.fx.write("src/a.ts", lines_with(1, "fork 1")),
                             lambda: self.fx.write("src/a.ts", lines_with(10, "upstream 10") + "extra upstream\n"))

    def test_accepts_the_mechanical_merge(self):
        fx = self.seed(); fx.resolve()
        out = self.assertAccepted(fx)
        self.assertIn("| conflict | 0 | 0 |", out)

    def test_rejects_deleting_a_file_both_sides_changed(self):
        fx = self.seed(); fx.resolve(deletes=["src/a.ts"])
        self.assertRejected(fx, "deviation", "src/a.ts")

    def test_accepts_the_deletion_with_a_decision(self):
        fx = self.seed(); fx.resolve(deletes=["src/a.ts"], decisions={"src/a.ts": ("ADR-1", "the product dropped this module")})
        self.assertAccepted(fx)

    def test_a_decision_for_another_path_does_not_cover_it(self):
        fx = self.seed(); fx.resolve(deletes=["src/a.ts"], decisions={"src/other.ts": ("ADR-1", "a decision")})
        out = self.assertRejected(fx, "deviation", "src/a.ts")
        self.assertIn("FAIL stale-record: src/other.ts", out)

    def test_rejects_an_emptied_merge_result(self):
        fx = self.seed(); fx.resolve({"src/a.ts": ""})
        self.assertRejected(fx, "deviation", "src/a.ts")

    def test_rejects_a_partly_missing_upstream_line(self):
        fx = self.seed(); fx.resolve({"src/a.ts": lines_with(1, "fork 1").replace("line 10\n", "upstream 10\n")})
        self.assertRejected(fx, "deviation", "src/a.ts")


class GateAddAdd(GateCase):
    def seed(self):
        return self.fx.start(lambda: self.fx.write("keep.txt", "keep\n"),
                             lambda: self.fx.write("src/x.ts", "export const fork = 1\n"),
                             lambda: self.fx.write("src/x.ts", "export const upstream = 1\n"))

    def test_every_conflicted_path_needs_a_decision_even_when_it_combines_both(self):
        fx = self.seed(); fx.resolve({"src/x.ts": "export const fork = 1\nexport const upstream = 1\n"})
        self.assertRejected(fx, "conflict", "src/x.ts")

    def test_accepts_a_combination_of_both_with_a_decision(self):
        fx = self.seed(); fx.resolve({"src/x.ts": "export const fork = 1\nexport const upstream = 1\n"},
                                     decisions={"src/x.ts": ("PROCEDURE-2", "both declarations kept")})
        out = self.assertAccepted(fx)
        self.assertNotIn("warnings", out)

    def test_the_fork_file_alone_passes_with_a_decision_and_a_warning(self):
        fx = self.seed(); fx.resolve({"src/x.ts": "export const fork = 1\n"}, decisions={"src/x.ts": ("PROCEDURE-2", "fork file kept")})
        self.assertIn("upstream-added lines missing", self.assertAccepted(fx))

    def test_rejects_an_empty_result_without_a_decision(self):
        fx = self.seed(); fx.resolve({"src/x.ts": ""})
        self.assertRejected(fx, "conflict", "src/x.ts")


class GateModesAndRenames(GateCase):
    def test_rejects_a_lost_executable_bit(self):
        fx = self.fx.start(lambda: self.fx.write("run.sh", "echo hi\n", 0o644), lambda: self.fx.write("fork.txt", "f\n"),
                           lambda: self.fx.write("run.sh", "echo hi\n", 0o755))
        fx.resolve()
        self.assertAccepted(fx)
        fx.resolve(hook=lambda: (fx.dir / "run.sh").chmod(0o644))
        self.assertRejected(fx, "deviation", "run.sh")

    def test_rejects_a_regular_file_where_upstream_made_a_symlink(self):
        def upstream():
            (self.fx.dir / "link").unlink()
            os.symlink("target.txt", self.fx.dir / "link")
        fx = self.fx.start(lambda: (self.fx.write("link", "target.txt"), self.fx.write("target.txt", "t\n")),
                           lambda: self.fx.write("fork.txt", "f\n"), upstream)
        fx.resolve()
        self.assertAccepted(fx)
        fx.resolve(hook=lambda: ((fx.dir / "link").unlink(), fx.write("link", "target.txt")))
        self.assertRejected(fx, "deviation", "link")

    def seed_rename(self, fork_edit):
        def upstream():
            self.fx.git("mv", "src/old.ts", "src/new.ts")
            self.fx.write("src/new.ts", lines_with(10, "upstream 10"))
        return self.fx.start(lambda: self.fx.write("src/old.ts", BODY), fork_edit, upstream)

    def test_accepts_a_rename_the_merge_carried_out(self):
        fx = self.seed_rename(lambda: self.fx.write("fork.txt", "f\n")); fx.resolve()
        self.assertAccepted(fx)

    def test_rejects_an_empty_file_in_place_of_the_renamed_one(self):
        fx = self.seed_rename(lambda: self.fx.write("fork.txt", "f\n")); fx.resolve({"src/new.ts": ""})
        self.assertRejected(fx, "deviation", "src/new.ts")

    def test_rejects_a_rename_whose_content_was_replaced(self):
        fx = self.seed_rename(lambda: self.fx.write("fork.txt", "f\n")); fx.resolve({"src/new.ts": BODY})
        self.assertRejected(fx, "deviation", "src/new.ts")

    def test_accepts_a_rename_merged_with_a_fork_edit(self):
        fx = self.seed_rename(lambda: self.fx.write("src/old.ts", lines_with(1, "fork 1"))); fx.resolve()
        self.assertAccepted(fx)

    def test_rejects_a_renamed_and_edited_file_resolved_empty(self):
        fx = self.seed_rename(lambda: self.fx.write("src/old.ts", lines_with(1, "fork 1"))); fx.resolve({"src/new.ts": ""})
        self.assertRejected(fx, "deviation", "src/new.ts")


class GateLab302Findings(GateCase):
    """F1-F3 of the verification of LAB-302: each was ACCEPTED by the line-level gate, with no record and under strict lines."""
    SERVICE = ('product = "upstream"\nversion = 1\ncalls = []\ndef authorize(): calls.append("authorize")\n'
               'def publish(): calls.append("publish")\npublish()\nauthorize()\nprint(calls)\n')

    def test_f1_upstream_reorders_calls_and_the_result_keeps_the_old_order(self):
        up = self.SERVICE.replace("version = 1", "version = 2").replace("publish()\nauthorize()", "authorize()\npublish()")
        fork = self.SERVICE.replace('"upstream"', '"fork"')
        fx = self.fx.start(lambda: self.fx.write("service.py", self.SERVICE), lambda: self.fx.write("service.py", fork),
                           lambda: self.fx.write("service.py", up))
        fx.resolve({"service.py": fork.replace("version = 1", "version = 2")})
        self.assertRejected(fx, "conflict", "service.py")

    def test_f1_the_same_file_with_the_fix_reordered_is_not_a_clean_merge_either(self):
        up = self.SERVICE.replace("publish()\nauthorize()", "authorize()\npublish()")
        fork = self.SERVICE.replace('"upstream"', '"fork"').replace("version = 1\ncalls", "version = 1\n\ncalls")
        fx = self.fx.start(lambda: self.fx.write("service.py", self.SERVICE), lambda: self.fx.write("service.py", fork),
                           lambda: self.fx.write("service.py", up))
        fx.resolve({"service.py": fork})
        self.assertRejected(fx, "deviation", "service.py")

    def test_f2_upstream_copies_a_command_and_the_result_drops_the_copy(self):
        launcher = "#!/bin/sh\necho helper\n"
        fx = self.fx.start(lambda: self.fx.write("bin/old-command", launcher, 0o755), lambda: self.fx.write("fork.txt", "fork\n"),
                           lambda: self.fx.write("bin/new-command", launcher, 0o755))
        self.assertIn("C100", fx.git("diff", "-M", "-C", "--find-copies-harder", "--name-status", fx.base, fx.upstream))
        fx.resolve(deletes=["bin/new-command"])
        self.assertRejected(fx, "deviation", "bin/new-command")

    def test_f3_upstream_renames_and_edits_and_the_result_keeps_the_old_path(self):
        def rename():
            self.fx.git("mv", "src/old.ts", "src/new.ts"); self.fx.write("src/new.ts", lines_with(10, "upstream 10"))
        fx = self.fx.start(lambda: self.fx.write("src/old.ts", BODY), lambda: self.fx.write("src/old.ts", lines_with(1, "fork 1")), rename)
        fx.resolve({"src/new.ts": lines_with(1, "fork 1").replace("line 10\n", "upstream 10\n"), "src/old.ts": lines_with(1, "fork 1")})
        self.assertRejected(fx, "deviation", "src/old.ts")


class GateParkedNames(GateCase):
    """F1 of LAB-308: a name of the form `path~<40 hex>` is parked by Git only when file types clash in this merge.
    Two ordinary conflicting files with such names are two conflicts, each needing its own record."""

    LOOKALIKE = "settings.json~" + "a" * 40

    def seed_lookalike(self):
        def side(label):
            return lambda: (self.fx.write("settings.json", f"{label}\n"), self.fx.write(self.LOOKALIKE, f"{label}\n"))
        return self.fx.start(lambda: (self.fx.write("settings.json", "base\n"), self.fx.write(self.LOOKALIKE, "base\n")),
                             side("fork"), side("upstream"))

    def test_a_conflict_at_a_name_shaped_like_a_parked_one_needs_its_own_record(self):
        fx = self.seed_lookalike()
        fx.resolve({"settings.json": "fork\n", self.LOOKALIKE: "fork\n"}, decisions={"settings.json": ("ADR-1", "kept the fork version")})
        self.assertRejected(fx, "conflict", self.LOOKALIKE)

    def test_the_records_for_both_conflicts_pass(self):
        fx = self.seed_lookalike()
        fx.resolve({"settings.json": "fork\n", self.LOOKALIKE: "fork\n"},
                   decisions={"settings.json": ("ADR-1", "kept the fork version"), self.LOOKALIKE: ("ADR-1", "kept the fork version")})
        self.assertAccepted(fx)

    def seed_clash(self):
        def upstream():
            (self.fx.dir / "link").unlink()
            os.symlink("target.txt", self.fx.dir / "link")
        return self.fx.start(lambda: (self.fx.write("link", "target.txt"), self.fx.write("target.txt", "t\n")),
                             lambda: self.fx.write("link", "fork edit\n"), upstream)

    def keep_the_fork_file(self, fx):
        def hook():
            for path in [fx.dir / "link", *fx.dir.glob("link~*")]:
                path.unlink(missing_ok=True)
            fx.write("link", "fork edit\n")
        return hook

    def test_file_types_that_clash_in_this_merge_fold_into_one_conflict(self):
        fx = self.seed_clash()
        fx.resolve(decisions={"link": ("ADR-1", "the fork keeps the regular file")}, hook=self.keep_the_fork_file(fx))
        out = self.assertAccepted(fx)
        self.assertIn("| conflict | 1 | 1 |", out)

    def test_the_clash_still_needs_its_record(self):
        fx = self.seed_clash()
        fx.resolve(hook=self.keep_the_fork_file(fx))
        out = self.assertRejected(fx, "conflict", "link")
        self.assertNotIn("link~", out)


class GateDecisionFormat(GateCase):
    """F2 of LAB-308: the format is the integer 1, not anything that compares equal to it."""

    def seed(self):
        return self.fx.start(lambda: self.fx.write("keep.txt", "keep\n"), lambda: self.fx.write("fork.txt", "fork\n"),
                             lambda: self.fx.write("up.txt", "up\n"))

    def resolve_with_format(self, value):
        fx = self.seed()
        record = {"path": "up.txt", "rule": "ADR-1", "reason": "dropped"}
        fx.resolve(deletes=["up.txt"], hook=lambda: fx.write("docs/upstream-sync/merge-decisions.json", json.dumps({"format": value, "decisions": [record]})))
        return fx

    def test_accepts_the_integer_one(self):
        self.assertAccepted(self.resolve_with_format(1))

    def test_rejects_true_as_the_format(self):
        self.assertRejected(self.resolve_with_format(True), "bad-record", "docs/upstream-sync/merge-decisions.json")

    def test_rejects_a_float_one_as_the_format(self):
        self.assertRejected(self.resolve_with_format(1.0), "bad-record", "docs/upstream-sync/merge-decisions.json")


class GateDocsIdentity(GateCase):
    """F6 of LAB-303: the oracle does not map the user documentation, so the step that names its variables by hand leaves
    a deviation, and the procedure asks for a record of it."""

    DOC = ApplyIdentitySince.DOC
    NAMED = "| `LOGINOM_AI_AGENT_CONFIG` | Path to a config file |\n"

    def seed(self):
        return self.fx.start(lambda: self.fx.write("fork.txt", "fork\n"), lambda: self.fx.write("other.txt", "other\n"),
                             lambda: self.fx.write(self.DOC, "| `OPENCODE_CONFIG` | Path to a config file |\n"))

    def test_the_hand_named_table_needs_a_record(self):
        fx = self.seed()
        fx.resolve(edits={self.DOC: self.NAMED})
        code, out = fx.accepted()
        self.assertEqual(code, 1, out)
        self.assertIn(f"FAIL deviation: {self.DOC}", out)

    def test_the_record_makes_it_pass(self):
        fx = self.seed()
        fx.resolve(edits={self.DOC: self.NAMED}, decisions={self.DOC: ("ADR-1", "variable names given the product spelling")})
        code, out = fx.accepted()
        self.assertEqual(code, 0, out)

class GateInput(GateCase):
    def seed(self):
        return self.fx.start(lambda: self.fx.write("keep.txt", "keep\n"), lambda: self.fx.write("fork.txt", "fork\n"),
                             lambda: self.fx.write("up.txt", "up\n"))

    def test_judges_only_the_merge_commit_and_lists_the_commits_after_it(self):
        fx = self.seed(); fx.resolve()
        fx.write("later.txt", "a build fix\n"); fx.commit("build fix after the merge")
        out = self.assertAccepted(fx)
        self.assertIn("commits after the merge, not judged (1)", out)
        self.assertIn("build fix after the merge", out)

    def test_refuses_a_commit_that_is_not_a_merge_of_the_two(self):
        fx = self.seed(); fx.resolve()
        code, out = fx.accepted(merge=fx.upstream)
        self.assertEqual(code, 2, out)

    def test_a_decision_for_a_path_that_matches_the_oracle_is_stale(self):
        fx = self.seed(); fx.resolve(decisions={"up.txt": ("ADR-1", "no need")})
        self.assertRejected(fx, "stale-record", "up.txt")

    def test_a_rule_must_name_a_known_source(self):
        fx = self.seed(); fx.resolve({"up.txt": ""}, decisions={"up.txt": ("because", "reason")})
        out = self.assertRejected(fx, "bad-record", "up.txt")
        self.assertIn("FAIL deviation: up.txt", out)

    def test_a_catalog_rule_must_exist_in_the_catalog_of_the_commit(self):
        fx = self.seed()
        fx.resolve({"up.txt": "", "docs/upstream-sync/catalog.json": json.dumps({"against": fx.upstream, "entries": [{"id": "CAT-01", "paths": []}]})},
                   decisions={"up.txt": ("CAT-09", "reason"), "docs/upstream-sync/catalog.json": ("CAT-01", "against moved")})
        out = self.assertRejected(fx, "bad-record", "up.txt")
        self.assertNotIn("bad-record: docs/upstream-sync/catalog.json", out)

    def test_a_decision_needs_a_reason(self):
        fx = self.seed(); fx.resolve({"up.txt": ""}, decisions={"up.txt": ("ADR-1", "  ")})
        self.assertRejected(fx, "bad-record", "up.txt")


class OracleIsMechanical(FixtureCase):
    def test_two_fresh_clones_under_hostile_configuration_give_one_tree(self):
        fx = self.fx.start(lambda: self.fx.write("packages/core/src/a.ts", BODY), lambda: self.fx.write("fork.txt", "f\n"),
                           lambda: self.fx.write("packages/core/src/a.ts", lines_with(3, "x = process.env.OPENCODE_FLAG")))
        trees, scratch = [], Path(tempfile.mkdtemp(prefix="oracle-clones."))
        self.addCleanup(shutil.rmtree, scratch, True)
        for i in range(2):
            home = scratch / f"home{i}"
            home.mkdir()
            (home / ".gitconfig").write_text("[merge]\n\trenames = false\n\tconflictStyle = diff3\n[rerere]\n\tenabled = true\n[core]\n\tautocrlf = true\n")
            clone = scratch / f"clone{i}"
            subprocess.run(["git", "clone", "-q", str(fx.dir), str(clone)], check=True, capture_output=True, env=ENV)
            env = dict(os.environ, HOME=str(home), TZ=["Asia/Tokyo", "America/Lima"][i])
            out = subprocess.run([sys.executable, "-I", str(HERE / "merge_oracle.py"), "--repo", str(clone), "--fork", fx.fork,
                                  "--upstream", fx.upstream, "--print-tree"], capture_output=True, text=True, env=env, check=True).stdout.strip()
            trees.append(out)
        self.assertEqual(trees[0], trees[1])
        shown = subprocess.run(["git", "-C", str(clone), "show", f"{trees[0]}:packages/core/src/a.ts"], capture_output=True, text=True, env=ENV).stdout
        self.assertEqual(shown.count("LOGINOM_AI_AGENT_FLAG"), 1)

    def test_applying_the_identity_to_the_oracle_again_changes_nothing(self):
        fx = self.fx.start(lambda: self.fx.write("packages/core/src/a.ts", BODY), lambda: self.fx.write("fork.txt", "f\n"),
                           lambda: self.fx.write("packages/core/src/a.ts", lines_with(3, "x = process.env.OPENCODE_FLAG")))
        spec = importlib.util.spec_from_file_location("merge_oracle", HERE / "merge_oracle.py")
        mo = importlib.util.module_from_spec(spec); spec.loader.exec_module(mo)
        o = mo.oracle(str(fx.dir), fx.fork, fx.upstream)
        again = mo.apply_identity(str(fx.dir), o.entries, mo.tree_entries(str(fx.dir), fx.fork))
        self.assertEqual(mo.write_tree(str(fx.dir), again), o.tree)

    def test_a_file_the_merge_did_not_change_keeps_its_upstream_spelling(self):
        fx = self.fx.start(lambda: self.fx.write("packages/core/src/a.ts", "x = process.env.OPENCODE_OLD\n"), lambda: self.fx.write("fork.txt", "f\n"),
                           lambda: self.fx.write("up.txt", "u\n"))
        spec = importlib.util.spec_from_file_location("merge_oracle", HERE / "merge_oracle.py")
        mo = importlib.util.module_from_spec(spec); spec.loader.exec_module(mo)
        o = mo.oracle(str(fx.dir), fx.fork, fx.upstream)
        self.assertEqual(o.entries["packages/core/src/a.ts"], mo.tree_entries(str(fx.dir), fx.fork)["packages/core/src/a.ts"])


class CatalogCase(FixtureCase):
    def seed(self):
        """Upstream has a.txt, b.txt, x.txt; the fork committed a change to a.txt and describes only that in the catalog."""
        fx = self.fx
        fx.write("a.txt", BODY); fx.write("b.txt", BODY); fx.write("x.txt", BODY)
        fx.git("add", "-A"); fx.git("commit", "-q", "-m", "upstream")
        self.upstream = fx.git("rev-parse", "HEAD")
        fx.write("a.txt", lines_with(1, "fork 1"))
        fx.write("docs/upstream-sync/catalog.md", "## CAT-01 a\n")
        self.entry(["a.txt"])
        fx.git("add", "-A"); fx.git("commit", "-q", "-m", "fork")
        return fx

    def entry(self, paths):
        self.fx.write("docs/upstream-sync/catalog.json", json.dumps({"against": self.upstream, "entries": [{"id": "CAT-01", "paths": paths}]}))

    def check(self):
        p = subprocess.run([sys.executable, "-I", str(HERE / "catalog-check.py"), "--repo", str(self.fx.dir), "--against", self.upstream],
                           capture_output=True, text=True, env=ENV)
        return p.returncode, p.stdout + p.stderr


class CatalogCheckUncommittedMerge(CatalogCase):
    def test_passes_when_every_divergence_is_described(self):
        self.seed()
        self.assertEqual(self.check()[0], 0)

    def test_sees_a_staged_change_before_the_merge_commit(self):
        fx = self.seed()
        fx.write("b.txt", lines_with(2, "resolution 2")); fx.git("add", "b.txt")
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("b.txt", out)

    def test_sees_an_unstaged_change_before_the_merge_commit(self):
        fx = self.seed()
        fx.write("b.txt", lines_with(2, "resolution 2"))
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("b.txt", out)

    def test_sees_a_file_deleted_by_the_resolution(self):
        fx = self.seed()
        (fx.dir / "b.txt").unlink()
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("b.txt", out)

    def test_follows_a_rename_that_ends_in_an_untracked_file(self):
        fx = self.seed()
        self.entry(["a.txt", "y.txt"])
        fx.git("add", "-A"); fx.git("commit", "-q", "-m", "catalog")
        fx.git("rm", "-q", "x.txt"); fx.write("y.txt", lines_with(1, "moved 1"))
        code, out = self.check()
        self.assertEqual(code, 0, out)
        self.assertIn("2 divergent upstream files", out)
        self.assertEqual(fx.git("diff", "--cached", "--name-only"), "x.txt")
        self.assertEqual(fx.git("ls-files", "--others", "--exclude-standard"), "y.txt")

    def test_leaves_the_index_alone(self):
        fx = self.seed()
        fx.write("untracked.txt", "new\n")
        self.check()
        self.assertEqual(fx.git("diff", "--cached", "--name-only"), "")


class CatalogCheckPending(CatalogCase):
    """After the move to OpenCode 2 a fork change of 0.4 may not be back yet: its entry names the task (`pending`) instead of files."""

    def entries(self, *extra):
        self.fx.write("docs/upstream-sync/catalog.json", json.dumps(
            {"against": self.upstream, "entries": [{"id": "CAT-01", "paths": ["a.txt"]}, *extra]}))
        self.fx.write("docs/upstream-sync/catalog.md", "".join(f"## {e} x\n" for e in ["CAT-01", *(x["id"] for x in extra)]))

    def test_duplicate_ids_in_catalog_and_document_are_rejected(self):
        self.seed()
        self.entries({"id": "CAT-01", "paths": ["b.txt"]})
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("duplicate ids in catalog.json: CAT-01", out)
        self.assertIn("duplicate ids in catalog.md: CAT-01", out)

    def test_duplicate_json_keys_are_rejected_with_their_location(self):
        fx = self.seed()
        cases = [
            ('"entries": [], "entries": [{"id": "CAT-01", "paths": ["a.txt"]}]', "catalog.json", "entries"),
            ('"entries": [{"id": "CAT-01", "paths": ["b.txt"], "paths": ["a.txt"]}]', "CAT-01", "paths"),
            ('"entries": [{"id": "CAT-01", "paths": ["a.txt"], "notes": {"a.txt": "first", "a.txt": "second"}}]',
             "CAT-01", "a.txt"),
        ]
        for entries, location, key in cases:
            with self.subTest(key=key):
                fx.write("docs/upstream-sync/catalog.json", f'{{"against": "{self.upstream}", {entries}}}')
                code, out = self.check()
                self.assertEqual(code, 1, out)
                self.assertIn(location, out)
                self.assertIn(f"duplicate JSON key {key!r}", out)

    def test_an_entry_without_files_is_stale_unless_it_is_pending(self):
        self.seed()
        self.entries({"id": "CAT-02", "paths": ["b.txt"]})
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("entries without divergent files: CAT-02", out)
        self.entries({"id": "CAT-02", "paths": ["b.txt"], "pending": "B2.4"})
        code, out = self.check()
        self.assertEqual(code, 0, out)
        self.assertIn("CAT-02: 0 (pending: B2.4)", out)

    def test_a_pending_entry_must_name_its_task(self):
        self.seed()
        self.entries({"id": "CAT-02", "paths": [], "pending": " "})
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("pending must name a task or stage: CAT-02", out)

    def test_a_pending_entry_that_gets_a_divergent_file_fails(self):
        fx = self.seed()
        self.entries({"id": "CAT-02", "paths": ["b.txt"], "pending": "B4"})
        fx.write("b.txt", lines_with(2, "fork 2"))
        code, out = self.check()
        self.assertEqual(code, 1, out)
        self.assertIn("pending entries with divergent files (describe the change, drop pending): CAT-02", out)


class CheckCompatAllow(FixtureCase):
    """F7 of LAB-303: `check` must hand --allow prefixes to the compat comparison, so expected differences (versions,
    branches) are reported as ALLOWED instead of failing the step."""

    FAKE_BUN = """#!/usr/bin/env bash
case "$*" in
  *compat-snapshot.ts*) while [ $# -gt 0 ]; do [ "$1" = --out ] && echo '{}' >"$2"; shift; done ;;
  *compat-compare.ts*) printf '%s\\n' "$*" >>"$(dirname "$0")/compare-args.log" ;;
esac
"""
    SKIP = "install,typecheck,tests,check,httpapi,catalog,guards,build"

    def prepared(self):
        fx = self.fx
        fx.write("a.txt", BODY)
        upstream = fx.commit("upstream")
        out = fx.dir / "out"
        rehearsal = out / "rehearsal"
        subprocess.run(["git", "clone", "-q", str(fx.dir), str(rehearsal)], check=True, env=ENV)
        (out / "before").mkdir()
        (out / "pins.env").write_text(f"FORK_SHA={'0' * 40}\nUPSTREAM_SHA={upstream}\n")
        bun = out / "bun"
        bun.write_text(self.FAKE_BUN)
        bun.chmod(0o755)
        return out, bun

    def check(self, *extra):
        out, bun = self.prepared()
        p = subprocess.run(["bash", str(HERE / "sync-upstream.sh"), "check", "--out", str(out), "--skip", self.SKIP,
                            "--bun", str(bun), *extra], capture_output=True, text=True, env=ENV)
        log = out / "compare-args.log"
        return p, log.read_text() if log.exists() else ""

    def test_passes_the_allowed_prefixes_to_the_comparison(self):
        p, compared = self.check("--allow", "workspaces.packages", "--allow", "workflows")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("--allow workspaces.packages --allow workflows", compared)

    def test_compares_without_allowances_by_default(self):
        p, compared = self.check()
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertNotIn("--allow", compared)
        self.assertIn("compat-compare.ts", compared)


class RepositoryHygiene(unittest.TestCase):
    """F10 of LAB-303: packages/opencode/config.json is written by `bun test` and must never reach `git add -A`."""

    def test_the_test_run_config_file_is_ignored(self):
        root = HERE.parents[1]
        p = subprocess.run(["git", "-C", str(root), "check-ignore", "-q", "packages/opencode/config.json"], env=ENV)
        self.assertEqual(p.returncode, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
