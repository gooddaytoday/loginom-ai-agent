from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import tempfile
import unittest


MODULE_PATH = Path(__file__).with_name("studio-stand-ctl.py")


def load_module():
    spec = spec_from_file_location("studio_stand_ctl", MODULE_PATH)
    mod = module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FakeRunner:
    def __init__(self, inspect_map=None, ps_rows=None, stats_rows=None, tcp_counts=None, http_status=200):
        self.inspect_map = inspect_map or {}
        self.ps_rows = ps_rows or []
        self.stats_rows = stats_rows or {}
        self.tcp_counts = tcp_counts or {}
        self.http_status = http_status
        self.calls = []

    def run(self, args, check=True):
        self.calls.append(list(args))
        if args[:3] == ["docker", "ps", "-a"]:
            return "\n".join(self.ps_rows)
        if args[:2] == ["docker", "inspect"]:
            target = args[2]
            if target not in self.inspect_map:
                raise RuntimeError(f"missing container {target}")
            return json.dumps([self.inspect_map[target]])
        if args[:3] == ["docker", "stats", "--no-stream"]:
            lines = []
            for name, mem in self.stats_rows.items():
                lines.append(f"{name}\t0.01%\t{mem}\t0.10%")
            return "\n".join(lines)
        if args[:2] == ["docker", "exec"] and args[-1] == "/workdir/Users.cfg":
            return '<?xml version="1.0"?><Users><Item Name="admin" Password="secret-value-123" IsAdmin="true"/><Item Name="qa-r6" Password="other-secret" IsDesigner="true" IsViewer="true"/></Users>'
        if args[:2] == ["docker", "exec"] and args[-1] == "/workdir/Settings.cfg":
            return '<?xml version="1.0"?><Settings PackagePoolSize="0" Locale="ru_RU"></Settings>'
        if args[:2] == ["docker", "exec"] and args[-1] == "/workdir/SharedDirectories.cfg":
            return '<?xml version="1.0"?><SharedDirectories><Item Name="common"/></SharedDirectories>'
        if args[:2] == ["docker", "exec"] and args[-1] == "/usr/local/apache2/htdocs/client/server.json":
            return '{"wsproxy":true}'
        if args[:2] == ["docker", "cp"]:
            dest = Path(args[3])
            dest.mkdir(parents=True, exist_ok=True)
            (dest / "Settings.cfg").write_text("<Settings/>", encoding="utf-8")
            return ""
        return ""

    def tcp_established(self, port):
        return self.tcp_counts.get(port, 0)

    def http_get_app(self, port):
        return self.http_status, "a" * 64


def make_container(cid, name, image, status, network, host_port=None, labels=None, stopped_clears_runtime_ports=False):
    ports = {}
    port_bindings = {}
    if host_port is not None:
        binding = [{"HostIp": "127.0.0.1", "HostPort": str(host_port)}]
        port_bindings = {"80/tcp": binding}
        if not (stopped_clears_runtime_ports and status != "running"):
            ports = {"80/tcp": binding}
    return {
        "Id": cid,
        "Name": "/" + name,
        "Image": "sha256:" + cid,
        "State": {"Status": status, "Running": status == "running", "StartedAt": "2026-12-19T00:00:00Z"},
        "Config": {"Image": image, "Labels": labels or {}},
        "HostConfig": {"PortBindings": port_bindings},
        "NetworkSettings": {"Networks": {network: {}}, "Ports": ports},
        "Mounts": [],
    }


class StudioStandCtlTests(unittest.TestCase):
    def test_inventory_filters_out_foreign_containers(self):
        ctl = load_module()
        inspect_map = {
            "loginom-studio-shared-studio": make_container(
                "1" * 64, "loginom-studio-shared-studio", "loginom-lab2717-client:dev1394277",
                "running", "loginom-studio-shared-net", 18500,
                {"loginom.studio.managed": "true", "loginom.studio.role": "shared"},
            ),
            "loginom-studio-shared-server": make_container(
                "2" * 64, "loginom-studio-shared-server", "loginom-lab2717-server:dev1394277",
                "running", "loginom-studio-shared-net", None,
                {"loginom.studio.managed": "true", "loginom.studio.role": "shared"},
            ),
            "loginom-lab2715-dev1394277-studio": make_container(
                "3" * 64, "loginom-lab2715-dev1394277-studio", "loginom-lab2717-client:dev1394277",
                "running", "loginom-lab2715-dev1394277-net", 18515, {},
            ),
            "loginom-lab2715-dev1394277-server": make_container(
                "4" * 64, "loginom-lab2715-dev1394277-server", "loginom-lab2717-server:dev1394277",
                "running", "loginom-lab2715-dev1394277-net", None, {},
            ),
            "ops1444-181-20261118-master-client": make_container(
                "9" * 64, "ops1444-181-20261118-master-client", "manual-testing:x",
                "running", "ops-net", 32771, {},
            ),
            "loginom-lab5159-studio": make_container(
                "8" * 64, "loginom-lab5159-studio", "69ce44ac1002",
                "running", "loginom-lab5159-net", 18096, {},
            ),
        }
        fake = FakeRunner(
            inspect_map=inspect_map,
            ps_rows=list(inspect_map.keys()),
            stats_rows={k: "50MiB / 30GiB" for k in inspect_map},
        )
        inv = ctl.collect_inventory(fake)
        names = [s["studio"]["name"] for s in inv["stands"]]
        self.assertIn("loginom-studio-shared-studio", names)
        self.assertIn("loginom-lab2715-dev1394277-studio", names)
        self.assertNotIn("ops1444-181-20261118-master-client", names)
        self.assertNotIn("loginom-lab5159-studio", names)

    def test_temp_create_validates_slug_and_port_range(self):
        ctl = load_module()
        fake = FakeRunner()
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ctl.StandError):
                ctl.create_temp_stand(fake, slug="../bad", port=18531, reason="test", state_dir=Path(tmp))
            with self.assertRaises(ctl.StandError):
                ctl.create_temp_stand(fake, slug="policy-check", port=18500, reason="test", state_dir=Path(tmp))
            with self.assertRaises(ctl.StandError):
                ctl.create_temp_stand(fake, slug="policy-check", port=18047, reason="test", state_dir=Path(tmp))

    def test_temp_destroy_refuses_unlabeled_or_shared_containers(self):
        ctl = load_module()
        inspect_map = {
            "loginom-studio-temp-probe-server": make_container(
                "a" * 64, "loginom-studio-temp-probe-server", "img", "running", "net", None,
                {"loginom.studio.managed": "true", "loginom.studio.role": "shared"},
            ),
            "loginom-studio-temp-probe-studio": make_container(
                "b" * 64, "loginom-studio-temp-probe-studio", "img", "running", "net", 18531,
                {"loginom.studio.managed": "true", "loginom.studio.role": "temp", "loginom.studio.temp_slug": "probe"},
            ),
        }
        fake = FakeRunner(inspect_map=inspect_map)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ctl.StandError):
                ctl.destroy_temp_stand(fake, slug="probe", reason="cleanup", state_dir=Path(tmp))
        self.assertFalse(any(call[:2] == ["docker", "rm"] for call in fake.calls))

    def test_legacy_stop_requires_exact_ids_checks_tcp_backs_up_and_never_removes(self):
        ctl = load_module()
        srv_id = "aaaa111122223333" + "0" * 48
        stu_id = "bbbb444455556666" + "0" * 48
        inspect_map = {
            "loginom-lab2715-dev1394277-server": make_container(
                srv_id, "loginom-lab2715-dev1394277-server", "img-s", "running", "loginom-lab2715-dev1394277-net",
            ),
            "loginom-lab2715-dev1394277-studio": make_container(
                stu_id, "loginom-lab2715-dev1394277-studio", "img-c", "running", "loginom-lab2715-dev1394277-net", 18515,
            ),
        }
        fake_busy = FakeRunner(inspect_map=inspect_map, ps_rows=list(inspect_map.keys()), tcp_counts={18515: 2})
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ctl.StandError):
                ctl.stop_legacy_stand(
                    fake_busy, port=18515, confirm_server_id="wrongid123456",
                    confirm_studio_id=stu_id[:12], reason="released", state_dir=Path(tmp),
                )
            with self.assertRaises(ctl.StandError):
                ctl.stop_legacy_stand(
                    fake_busy, port=18515, confirm_server_id=srv_id[:12],
                    confirm_studio_id=stu_id[:12], reason="released", state_dir=Path(tmp),
                )

            fake_idle = FakeRunner(inspect_map=inspect_map, ps_rows=list(inspect_map.keys()), tcp_counts={18515: 0})
            res = ctl.stop_legacy_stand(
                fake_idle, port=18515, confirm_server_id=srv_id[:12],
                confirm_studio_id=stu_id[:12], reason="CTO approved after reports migration",
                state_dir=Path(tmp),
            )
            self.assertEqual(res["action"], "legacy_stopped_without_removal")
            self.assertTrue(Path(res["backup"]["path"]).is_file())
            self.assertTrue(any(call[:2] == ["docker", "stop"] for call in fake_idle.calls))
            self.assertFalse(any(call[:2] == ["docker", "rm"] for call in fake_idle.calls))

    def test_health_redacts_passwords_from_users_cfg(self):
        ctl = load_module()
        inspect_map = {
            "loginom-studio-shared-server": make_container(
                "2" * 64, "loginom-studio-shared-server", "img-s", "running", "loginom-studio-shared-net",
                labels={"loginom.studio.managed": "true", "loginom.studio.role": "shared"},
            ),
            "loginom-studio-shared-studio": make_container(
                "1" * 64, "loginom-studio-shared-studio", "img-c", "running", "loginom-studio-shared-net", 18500,
                labels={"loginom.studio.managed": "true", "loginom.studio.role": "shared"},
            ),
        }
        fake = FakeRunner(inspect_map=inspect_map, ps_rows=list(inspect_map.keys()))
        report = ctl.check_stand_health(fake, "shared")
        serialized = json.dumps(report)
        self.assertNotIn("secret-value-123", serialized)
        self.assertNotIn("other-secret", serialized)
        self.assertEqual([u["name"] for u in report["users"]], ["admin", "qa-r6"])

    def test_validate_users_args_blocks_arbitrary_paths_and_admin_override(self):
        ctl = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            safe_out = Path(tmp) / "issued"
            with self.assertRaises(ctl.StandError):
                ctl.validate_users_args(["inspect", "--admin-file", "/etc/passwd"], safe_out)
            with self.assertRaises(ctl.StandError):
                ctl.validate_users_args(["ensure-user", "--username", "tmp1", "--password-out", "/etc/cron.d/evil"], safe_out)
            with self.assertRaises(ctl.StandError):
                ctl.validate_users_args(["ensure-user", "--username", "tmp1", "--password-out", "../escape.json"], safe_out)
            with self.assertRaises(ctl.StandError):
                ctl.validate_users_args(["unknown-op"], safe_out)
            cleaned = ctl.validate_users_args(
                ["ensure-user", "--username", "qa-r6", "--role", "designer", "--config-name", "qa-r6.json"],
                safe_out,
            )
            self.assertEqual(cleaned[0], "ensure-user")
            self.assertIn(str(safe_out / "qa-r6.json"), cleaned)

    def test_shared_restart_requires_drained_confirmation(self):
        ctl = load_module()
        fake = FakeRunner()
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ctl.StandError):
                ctl.restart_shared_stand(fake, reason="maintenance", confirm_drained=False, state_dir=Path(tmp))

    def test_users_subprocess_env_sets_writable_xdg_and_home(self):
        ctl = load_module()
        env = ctl.build_users_env(
            {
                "browser_bin": "/opt/chrome",
                "playwright_path": "/opt/pw",
                "shared_admin_file": "/var/lib/studio-stand-admin/shared-admin.json",
                "shared_url": "http://127.0.0.1:18500/app/",
            },
            "/tmp/isolated-home",
        )
        self.assertEqual(env["HOME"], "/tmp/isolated-home")
        self.assertEqual(env["XDG_CONFIG_HOME"], "/tmp/isolated-home")
        self.assertEqual(env["XDG_CACHE_HOME"], "/tmp/isolated-home")
        self.assertEqual(env["STUDIO_USERS_ADMIN_FILE"], "/var/lib/studio-stand-admin/shared-admin.json")

    def test_legacy_start_rediscovers_stopped_stand_via_hostconfig_port_bindings(self):
        ctl = load_module()
        inspect_map = {
            "loginom-lab2715-dev1394277-server": make_container(
                "4" * 64, "loginom-lab2715-dev1394277-server", "img-s", "exited", "loginom-lab2715-dev1394277-net",
            ),
            "loginom-lab2715-dev1394277-studio": make_container(
                "3" * 64, "loginom-lab2715-dev1394277-studio", "img-c", "exited", "loginom-lab2715-dev1394277-net",
                18515, stopped_clears_runtime_ports=True,
            ),
        }
        fake = FakeRunner(inspect_map=inspect_map, ps_rows=list(inspect_map.keys()))
        with tempfile.TemporaryDirectory() as tmp:
            res = ctl.start_legacy_stand(fake, port=18515, reason="rollback", state_dir=Path(tmp))
            self.assertEqual(res["action"], "legacy_started")
            self.assertEqual(res["port"], 18515)
            self.assertIn(["docker", "start", "loginom-lab2715-dev1394277-server", "loginom-lab2715-dev1394277-studio"], fake.calls)

    def test_temp_create_rejects_port_mismatch_when_reusing_existing_slug(self):
        ctl = load_module()
        inspect_map = {
            "loginom-studio-temp-probe-server": make_container(
                "a" * 64, "loginom-studio-temp-probe-server", "img-s", "exited", "loginom-studio-temp-probe-net",
            ),
            "loginom-studio-temp-probe-studio": make_container(
                "b" * 64, "loginom-studio-temp-probe-studio", "img-c", "exited", "loginom-studio-temp-probe-net",
                18531, stopped_clears_runtime_ports=True,
            ),
        }
        fake = FakeRunner(inspect_map=inspect_map, ps_rows=list(inspect_map.keys()))
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ctl.StandError):
                ctl.create_temp_stand(fake, slug="probe", port=18532, reason="port clash", state_dir=Path(tmp))
            self.assertNotIn(["docker", "start", "loginom-studio-temp-probe-server"], fake.calls)

    def test_backup_allocates_unique_archive_paths_within_same_second(self):
        ctl = load_module()
        fake = FakeRunner()
        with tempfile.TemporaryDirectory() as tmp:
            b1 = ctl.backup_container_workdir(fake, "loginom-studio-shared-server", "same-label", Path(tmp))
            b2 = ctl.backup_container_workdir(fake, "loginom-studio-shared-server", "same-label", Path(tmp))
            self.assertNotEqual(b1["path"], b2["path"])
            self.assertTrue(Path(b1["path"]).is_file())
            self.assertTrue(Path(b2["path"]).is_file())

    def test_audit_mutating_users_action_writes_sanitized_audit_entry(self):
        ctl = load_module()
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            ctl.audit_users_action(state, ["ensure-user", "--username", "tmp1", "--role", "viewer", "--password-out", "/tmp/x.json"], 0)
            ctl.audit_users_action(state, ["inspect"], 0)
            lines = (state / "audit.jsonl").read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(lines), 1)
            entry = json.loads(lines[0])
            self.assertEqual(entry["action"], "users:ensure-user")
            self.assertEqual(entry["username"], "tmp1")
            self.assertEqual(entry["role"], "viewer")
            self.assertEqual(entry["returncode"], 0)


if __name__ == "__main__":
    unittest.main()
