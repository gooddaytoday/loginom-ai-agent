#!/usr/bin/env python3
"""Scoped allowlisted control CLI for Loginom Studio 7.4.2 stands."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET


SHARED_PORT = 18500
SHARED_NET = "loginom-studio-shared-net"
SHARED_SERVER = "loginom-studio-shared-server"
SHARED_STUDIO = "loginom-studio-shared-studio"

TEMP_PREFIX = "loginom-studio-temp-"
TEMP_PORT_MIN = 18530
TEMP_PORT_MAX = 18599
TEMP_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,23}$")
HEX_PREFIX_RE = re.compile(r"^[a-f0-9]{12,64}$")
LABEL_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,31}$")

LEGACY_PORTS = frozenset({18047, 18515, 18516, 18517, 18518, 18519, 18520, 18521})
ALLOWED_HELPER_PREFIXES = ("pg-qa-",)

DEFAULT_SERVER_IMAGE = "loginom-lab2717-server:dev1394277"
DEFAULT_CLIENT_IMAGE = "loginom-lab2717-client:dev1394277"
SERVER_ALIAS = "loginom-server-7.4.2-test"
DEFAULT_STATE_DIR = Path(os.environ.get("STUDIO_STAND_ADMIN_STATE", "/var/lib/studio-stand-admin"))
DEFAULT_LIBEXEC_DIR = Path(os.environ.get("STUDIO_STAND_ADMIN_LIBEXEC", "/usr/local/libexec/studio-stand-admin"))

SETTINGS_XML = (
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<Settings PackagePoolSize="0" Locale="ru_RU">\n'
    '\t<Directories UserStorage="UserStorage" SessionBackup="SessionBackup"/>\n'
    '\t<PasswordPolicy PolicyPreset="None"/>\n'
    '\t<Bindings Bind="0.0.0.0" Port="4580" UnixSocket="/run/loginom/loginomd.socket" WSPort="8080"/>\n'
    "</Settings>\n"
)


class StandError(RuntimeError):
    pass


class SystemRunner:
    def run(self, args, check=True):
        proc = subprocess.run(args, capture_output=True, text=True, check=False)
        if check and proc.returncode != 0:
            msg = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()
            raise StandError(f"command failed ({args[0]}): {msg[:300]}")
        return proc.stdout

    def tcp_established(self, port):
        proc = subprocess.run(
            ["ss", "-Htn", "state", "established", f"( sport = :{port} )"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            return -1
        return len([line for line in proc.stdout.splitlines() if line.strip()])

    def http_get_app(self, port):
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/app/", timeout=8) as resp:
            body = resp.read()
            return resp.status, hashlib.sha256(body).hexdigest()


def _container_port(info):
    for section in (
        (info.get("NetworkSettings") or {}).get("Ports") or {},
        (info.get("HostConfig") or {}).get("PortBindings") or {},
    ):
        bindings = section.get("80/tcp") or []
        for binding in bindings:
            host_port = binding.get("HostPort")
            if host_port and str(host_port).isdigit():
                return int(host_port)
    return None


def _container_networks(info):
    return sorted((info.get("NetworkSettings", {}).get("Networks") or {}).keys())


def _is_temp_container(info):
    name = info.get("Name", "").lstrip("/")
    labels = info.get("Config", {}).get("Labels") or {}
    return (
        name.startswith(TEMP_PREFIX)
        and labels.get("loginom.studio.managed") == "true"
        and labels.get("loginom.studio.role") == "temp"
    )


def _is_shared_container(info):
    name = info.get("Name", "").lstrip("/")
    return name in {SHARED_SERVER, SHARED_STUDIO}


def _is_allowed_legacy_name(name):
    return name.startswith("loginom-") and not name.startswith(("loginom-lab5159-", "loginom-lab808-", "loginom-analytics", "loginom-runner2-"))


def _summarize_container(info, stats_map):
    name = info.get("Name", "").lstrip("/")
    state = info.get("State") or {}
    stat = stats_map.get(name, {})
    return {
        "id": info.get("Id", ""),
        "short_id": info.get("Id", "")[:12],
        "name": name,
        "status": state.get("Status"),
        "running": bool(state.get("Running")),
        "started_at": state.get("StartedAt"),
        "image": info.get("Config", {}).get("Image"),
        "image_id": info.get("Image", "")[:19],
        "networks": _container_networks(info),
        "port": _container_port(info),
        "labels": {
            k: v
            for k, v in (info.get("Config", {}).get("Labels") or {}).items()
            if k.startswith("loginom.")
        },
        "cpu_pct": stat.get("cpu_pct"),
        "mem_usage": stat.get("mem_usage"),
        "mem_pct": stat.get("mem_pct"),
    }


def _read_stats(runner, names):
    if not names:
        return {}
    out = runner.run(
        ["docker", "stats", "--no-stream", "--format", "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}"] + list(names),
        check=False,
    )
    stats = {}
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) >= 4:
            stats[parts[0]] = {"cpu_pct": parts[1], "mem_usage": parts[2], "mem_pct": parts[3]}
    return stats


def _host_resources():
    mem = {}
    try:
        for line in Path("/proc/meminfo").read_text(encoding="utf-8").splitlines():
            key, _, rest = line.partition(":")
            if key in {"MemTotal", "MemAvailable", "SwapTotal", "SwapFree"}:
                mem[key] = int(rest.strip().split()[0]) * 1024
    except OSError:
        pass
    disk = {}
    try:
        usage = shutil.disk_usage("/")
        disk["/"] = {"total_bytes": usage.total, "used_bytes": usage.used, "free_bytes": usage.free}
    except OSError:
        pass
    return {"memory_bytes": mem, "disk_bytes": disk}


def _discover_allowlisted(runner):
    all_names = [n.strip() for n in runner.run(["docker", "ps", "-a", "--format", "{{.Names}}"]).splitlines() if n.strip()]
    inspected = {}
    for name in all_names:
        if not (
            name in {SHARED_SERVER, SHARED_STUDIO}
            or name.startswith(TEMP_PREFIX)
            or _is_allowed_legacy_name(name)
            or name.startswith(ALLOWED_HELPER_PREFIXES)
        ):
            continue
        raw = runner.run(["docker", "inspect", name], check=False)
        if not raw.strip():
            continue
        info = json.loads(raw)[0]
        inspected[name] = info

    by_net = {}
    for name, info in inspected.items():
        for net in _container_networks(info):
            by_net.setdefault(net, []).append(info)

    stands = []
    seen_names = set()
    for name, info in sorted(inspected.items()):
        port = _container_port(info)
        if port is None:
            continue
        if _is_shared_container(info) and port == SHARED_PORT:
            role = "shared"
        elif _is_temp_container(info) and TEMP_PORT_MIN <= port <= TEMP_PORT_MAX:
            role = "temp"
        elif _is_allowed_legacy_name(name) and port in LEGACY_PORTS:
            role = "legacy"
        else:
            continue

        nets = _container_networks(info)
        server_info = None
        helpers = []
        for net in nets:
            for peer in by_net.get(net, []):
                peer_name = peer.get("Name", "").lstrip("/")
                if peer_name == name:
                    continue
                if peer_name.endswith("-server"):
                    server_info = peer
                elif peer_name.startswith(ALLOWED_HELPER_PREFIXES):
                    helpers.append(peer)

        seen_names.add(name)
        if server_info is not None:
            seen_names.add(server_info.get("Name", "").lstrip("/"))
        for h in helpers:
            seen_names.add(h.get("Name", "").lstrip("/"))

        stands.append({
            "role": role,
            "port": port,
            "slug": (info.get("Config", {}).get("Labels") or {}).get("loginom.studio.temp_slug"),
            "studio_info": info,
            "server_info": server_info,
            "helper_infos": helpers,
        })

    return stands, seen_names


def collect_inventory(runner):
    stands, seen_names = _discover_allowlisted(runner)
    running_names = [
        info.get("Name", "").lstrip("/")
        for s in stands
        for info in ([s["studio_info"], s["server_info"]] + s["helper_infos"])
        if info is not None and (info.get("State") or {}).get("Running")
    ]
    stats_map = _read_stats(runner, running_names)

    result_stands = []
    for s in sorted(stands, key=lambda x: ({"shared": 0, "temp": 1, "legacy": 2}[x["role"]], x["port"])):
        entry = {
            "role": s["role"],
            "port": s["port"],
            "tcp_established": runner.tcp_established(s["port"]),
            "studio": _summarize_container(s["studio_info"], stats_map),
            "server": _summarize_container(s["server_info"], stats_map) if s["server_info"] else None,
            "helpers": [_summarize_container(h, stats_map) for h in s["helper_infos"]],
        }
        if s["slug"]:
            entry["slug"] = s["slug"]
        result_stands.append(entry)

    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "stands": result_stands,
        "host": _host_resources(),
    }


def _find_stand(runner, stand_ref):
    stands, _ = _discover_allowlisted(runner)
    if stand_ref == "shared":
        for s in stands:
            if s["role"] == "shared":
                return s
        raise StandError("shared stand not found")
    if stand_ref.startswith("temp:"):
        slug = stand_ref.split(":", 1)[1]
        if not TEMP_SLUG_RE.match(slug):
            raise StandError("invalid temp slug")
        for s in stands:
            if s["role"] == "temp" and s["slug"] == slug:
                return s
        raise StandError(f"temp stand not found: {slug}")
    if stand_ref.isdigit() and int(stand_ref) in LEGACY_PORTS:
        port = int(stand_ref)
        for s in stands:
            if s["role"] == "legacy" and s["port"] == port:
                return s
        raise StandError(f"legacy stand not found on port {port}")
    raise StandError(f"unsupported stand reference: {stand_ref}")


def _parse_users_redacted(xml_text):
    users = []
    try:
        root = ET.fromstring(xml_text.lstrip("\ufeff"))
    except ET.ParseError:
        return users
    for el in root.iter():
        name = el.attrib.get("Name")
        if not name:
            continue
        users.append({
            "name": name,
            "is_admin": el.attrib.get("IsAdmin") == "true",
            "is_designer": el.attrib.get("IsDesigner") == "true",
            "is_viewer": el.attrib.get("IsViewer") == "true",
            "allow_publish": el.attrib.get("AllowPublish") == "true",
            "blocked": el.attrib.get("Blocked") == "true",
            "auth_mode": el.attrib.get("AuthMode", "uamLocal"),
            "has_password": bool(el.attrib.get("Password")),
        })
    return users


def check_stand_health(runner, stand_ref):
    s = _find_stand(runner, stand_ref)
    studio_name = s["studio_info"]["Name"].lstrip("/")
    server_name = s["server_info"]["Name"].lstrip("/") if s["server_info"] else None
    running_names = [
        info["Name"].lstrip("/")
        for info in (s["studio_info"], s["server_info"])
        if info and (info.get("State") or {}).get("Running")
    ]
    stats_map = _read_stats(runner, running_names)

    http_status, index_sha = (None, None)
    if (s["studio_info"].get("State") or {}).get("Running"):
        try:
            http_status, index_sha = runner.http_get_app(s["port"])
        except Exception as exc:
            http_status = f"ERROR:{type(exc).__name__}"

    users = []
    settings_cfg = None
    shared_dirs_cfg = None
    server_json = None
    if server_name and (s["server_info"].get("State") or {}).get("Running"):
        users = _parse_users_redacted(runner.run(["docker", "exec", server_name, "cat", "/workdir/Users.cfg"], check=False))
        settings_cfg = runner.run(["docker", "exec", server_name, "cat", "/workdir/Settings.cfg"], check=False).strip()
        shared_dirs_cfg = runner.run(["docker", "exec", server_name, "cat", "/workdir/SharedDirectories.cfg"], check=False).strip()
    if (s["studio_info"].get("State") or {}).get("Running"):
        server_json = runner.run(
            ["docker", "exec", studio_name, "cat", "/usr/local/apache2/htdocs/client/server.json"],
            check=False,
        ).strip()

    return {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "role": s["role"],
        "port": s["port"],
        "tcp_established": runner.tcp_established(s["port"]),
        "http_app_status": http_status,
        "index_html_sha256": index_sha,
        "server_json": server_json,
        "settings_cfg": settings_cfg,
        "shared_directories_cfg": shared_dirs_cfg,
        "users": users,
        "studio": _summarize_container(s["studio_info"], stats_map),
        "server": _summarize_container(s["server_info"], stats_map) if s["server_info"] else None,
        "host": _host_resources(),
    }


def _append_audit(state_dir, record):
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)
    log_path = state_dir / "audit.jsonl"
    entry = {"timestamp_utc": datetime.now(timezone.utc).isoformat(), **record}
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    os.chmod(log_path, 0o600)


def backup_container_workdir(runner, server_name, tag, state_dir):
    if not LABEL_RE.match(tag):
        raise StandError(f"invalid backup label: {tag}")
    backups_dir = state_dir / "backups"
    backups_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)
    os.chmod(backups_dir, 0o700)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    archive_path = None
    fd = None
    for _ in range(16):
        candidate = backups_dir / f"{tag}-{stamp}-{secrets.token_hex(4)}.tar.gz"
        try:
            fd = os.open(candidate, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            archive_path = candidate
            break
        except FileExistsError:
            continue
    if fd is None or archive_path is None:
        raise StandError("failed to allocate unique backup archive path")
    try:
        with tempfile.TemporaryDirectory(prefix="studio-backup-") as tmp:
            stage = Path(tmp) / "workdir"
            runner.run(["docker", "cp", f"{server_name}:/workdir", str(stage)])
            with os.fdopen(fd, "wb") as fh:
                fd = None
                with tarfile.open(fileobj=fh, mode="w:gz") as tar:
                    tar.add(stage, arcname="workdir")
    except Exception:
        if fd is not None:
            os.close(fd)
        archive_path.unlink(missing_ok=True)
        raise
    os.chmod(archive_path, 0o600)
    sha256 = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    return {
        "path": str(archive_path),
        "size_bytes": archive_path.stat().st_size,
        "sha256": sha256,
    }


def _wait_for_http_200(runner, port, timeout_s=30):
    deadline = time.time() + timeout_s
    last_err = None
    while time.time() < deadline:
        try:
            status, sha = runner.http_get_app(port)
            if status == 200:
                return status, sha
            last_err = f"HTTP {status}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.5)
    raise StandError(f"stand on port {port} did not return HTTP 200: {last_err}")


def _provision_pair(runner, *, network, server_name, studio_name, port, labels, restart_policy, server_image, client_image):
    existing_containers = set(runner.run(["docker", "ps", "-a", "--format", "{{.Names}}"], check=False).splitlines())
    if studio_name in existing_containers:
        existing_studio = json.loads(runner.run(["docker", "inspect", studio_name]))[0]
        existing_port = _container_port(existing_studio)
        if existing_port != port:
            raise StandError(f"existing container {studio_name} is bound to port {existing_port}, expected {port}")

    existing_net = runner.run(["docker", "network", "ls", "--format", "{{.Name}}"], check=False).splitlines()
    if network not in existing_net:
        runner.run(["docker", "network", "create", network])

    label_args = []
    for k, v in labels.items():
        label_args.extend(["--label", f"{k}={v}"])

    created_server = False
    if server_name not in existing_containers:
        runner.run(
            ["docker", "run", "-d", "--name", server_name, "--network", network,
             "--network-alias", SERVER_ALIAS, "--add-host", "host.docker.internal:host-gateway",
             "--restart", restart_policy]
            + label_args
            + [server_image]
        )
        created_server = True
    else:
        runner.run(["docker", "start", server_name])

    if created_server:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False) as tmp:
            tmp.write(SETTINGS_XML)
            tmp_path = tmp.name
        try:
            runner.run(["docker", "cp", tmp_path, f"{server_name}:/workdir/Settings.cfg"])
            runner.run(["docker", "restart", server_name])
        finally:
            Path(tmp_path).unlink(missing_ok=True)

    if studio_name not in existing_containers:
        runner.run(
            ["docker", "run", "-d", "--name", studio_name, "--network", network,
             "-p", f"127.0.0.1:{port}:80", "--restart", restart_policy]
            + label_args
            + [client_image]
        )
    else:
        runner.run(["docker", "start", studio_name])

    runner.run([
        "docker", "exec", studio_name, "chmod", "-R", "a+rX",
        "/usr/local/apache2/initial-content", "/usr/local/apache2/htdocs/client",
    ])
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False) as tmp:
        tmp.write('{"wsproxy":true}')
        tmp_path = tmp.name
    try:
        runner.run(["docker", "cp", tmp_path, f"{studio_name}:/usr/local/apache2/htdocs/client/server.json"])
        runner.run(["docker", "exec", studio_name, "chmod", "0644", "/usr/local/apache2/htdocs/client/server.json"])
    finally:
        Path(tmp_path).unlink(missing_ok=True)

    status, index_sha = _wait_for_http_200(runner, port)
    server_info = json.loads(runner.run(["docker", "inspect", server_name]))[0]
    studio_info = json.loads(runner.run(["docker", "inspect", studio_name]))[0]
    return {
        "network": network,
        "port": port,
        "http_app_status": status,
        "index_html_sha256": index_sha,
        "server_id": server_info["Id"],
        "studio_id": studio_info["Id"],
        "created_server": created_server,
    }


def create_shared_stand(runner, *, state_dir, server_image=DEFAULT_SERVER_IMAGE, client_image=DEFAULT_CLIENT_IMAGE):
    res = _provision_pair(
        runner,
        network=SHARED_NET,
        server_name=SHARED_SERVER,
        studio_name=SHARED_STUDIO,
        port=SHARED_PORT,
        labels={
            "loginom.studio.managed": "true",
            "loginom.studio.role": "shared",
            "loginom.build.job": "1394277",
        },
        restart_policy="unless-stopped",
        server_image=server_image,
        client_image=client_image,
    )
    _append_audit(state_dir, {"action": "shared_create", **res})
    return {"action": "shared_ready", **res}


def restart_shared_stand(runner, *, reason, confirm_drained, state_dir):
    if not confirm_drained:
        raise StandError("shared-restart requires --confirm-drained after CTO confirms active work is drained")
    if not reason.strip():
        raise StandError("reason is required")
    backup = backup_container_workdir(runner, SHARED_SERVER, "shared-pre-restart", state_dir)
    runner.run(["docker", "restart", SHARED_SERVER])
    runner.run(["docker", "restart", SHARED_STUDIO])
    status, index_sha = _wait_for_http_200(runner, SHARED_PORT)
    res = {
        "action": "shared_restarted",
        "reason": reason.strip(),
        "backup": backup,
        "http_app_status": status,
        "index_html_sha256": index_sha,
    }
    _append_audit(state_dir, res)
    return res


def create_temp_stand(
    runner,
    *,
    slug,
    port,
    reason,
    state_dir,
    server_image=DEFAULT_SERVER_IMAGE,
    client_image=DEFAULT_CLIENT_IMAGE,
):
    if not TEMP_SLUG_RE.match(slug):
        raise StandError(f"invalid temp slug: {slug}")
    if not (TEMP_PORT_MIN <= port <= TEMP_PORT_MAX):
        raise StandError(f"temp port must be in {TEMP_PORT_MIN}..{TEMP_PORT_MAX}, got {port}")
    if not reason.strip():
        raise StandError("reason is required")
    res = _provision_pair(
        runner,
        network=f"{TEMP_PREFIX}{slug}-net",
        server_name=f"{TEMP_PREFIX}{slug}-server",
        studio_name=f"{TEMP_PREFIX}{slug}-studio",
        port=port,
        labels={
            "loginom.studio.managed": "true",
            "loginom.studio.role": "temp",
            "loginom.studio.temp_slug": slug,
            "loginom.build.job": "1394277",
        },
        restart_policy="no",
        server_image=server_image,
        client_image=client_image,
    )
    out = {"action": "temp_created", "slug": slug, "reason": reason.strip(), **res}
    _append_audit(state_dir, out)
    return out


def destroy_temp_stand(runner, *, slug, reason, state_dir):
    if not TEMP_SLUG_RE.match(slug):
        raise StandError(f"invalid temp slug: {slug}")
    if not reason.strip():
        raise StandError("reason is required")
    server_name = f"{TEMP_PREFIX}{slug}-server"
    studio_name = f"{TEMP_PREFIX}{slug}-studio"
    net_name = f"{TEMP_PREFIX}{slug}-net"

    removed = []
    for cname in (studio_name, server_name):
        raw = runner.run(["docker", "inspect", cname], check=False)
        if not raw.strip():
            continue
        info = json.loads(raw)[0]
        labels = info.get("Config", {}).get("Labels") or {}
        if (
            labels.get("loginom.studio.managed") != "true"
            or labels.get("loginom.studio.role") != "temp"
            or labels.get("loginom.studio.temp_slug") != slug
        ):
            raise StandError(f"refusing to destroy non-temp container: {cname}")
        removed.append({"name": cname, "id": info["Id"]})

    for item in removed:
        runner.run(["docker", "rm", "-f", item["name"]])
    runner.run(["docker", "network", "rm", net_name], check=False)
    out = {"action": "temp_destroyed", "slug": slug, "reason": reason.strip(), "removed": removed, "network": net_name}
    _append_audit(state_dir, out)
    return out


def stop_legacy_stand(
    runner,
    *,
    port,
    confirm_server_id,
    confirm_studio_id,
    reason,
    state_dir,
    allow_idle_tcp=False,
):
    if port not in LEGACY_PORTS:
        raise StandError(f"port {port} is not an allowlisted legacy Studio stand")
    if not HEX_PREFIX_RE.match(confirm_server_id) or not HEX_PREFIX_RE.match(confirm_studio_id):
        raise StandError("confirm IDs must be 12..64 lowercase hex characters")
    if not reason.strip():
        raise StandError("reason is required")

    s = _find_stand(runner, str(port))
    if not s["server_info"]:
        raise StandError(f"legacy server container missing for port {port}")

    actual_server_id = s["server_info"]["Id"]
    actual_studio_id = s["studio_info"]["Id"]
    if not actual_server_id.startswith(confirm_server_id):
        raise StandError(f"server ID mismatch for port {port}: expected prefix {actual_server_id[:12]}")
    if not actual_studio_id.startswith(confirm_studio_id):
        raise StandError(f"studio ID mismatch for port {port}: expected prefix {actual_studio_id[:12]}")

    tcp = runner.tcp_established(port)
    if tcp != 0 and not allow_idle_tcp:
        raise StandError(f"refusing to stop port {port}: active TCP connections={tcp}")

    server_name = s["server_info"]["Name"].lstrip("/")
    studio_name = s["studio_info"]["Name"].lstrip("/")
    backup = backup_container_workdir(runner, server_name, f"legacy-{port}", state_dir)

    runner.run(["docker", "stop", studio_name, server_name])
    out = {
        "action": "legacy_stopped_without_removal",
        "port": port,
        "server": {"name": server_name, "id": actual_server_id},
        "studio": {"name": studio_name, "id": actual_studio_id},
        "tcp_established_before_stop": tcp,
        "backup": backup,
        "reason": reason.strip(),
        "restore_hint": f"studio-stand-ctl legacy-start --port {port} --reason <restore-reason>",
    }
    _append_audit(state_dir, out)
    return out


def start_legacy_stand(runner, *, port, reason, state_dir):
    if port not in LEGACY_PORTS:
        raise StandError(f"port {port} is not an allowlisted legacy Studio stand")
    if not reason.strip():
        raise StandError("reason is required")
    s = _find_stand(runner, str(port))
    if not s["server_info"]:
        raise StandError(f"legacy server container missing for port {port}")
    server_name = s["server_info"]["Name"].lstrip("/")
    studio_name = s["studio_info"]["Name"].lstrip("/")
    runner.run(["docker", "start", server_name, studio_name])
    status, index_sha = _wait_for_http_200(runner, port)
    out = {
        "action": "legacy_started",
        "port": port,
        "server_name": server_name,
        "studio_name": studio_name,
        "http_app_status": status,
        "index_html_sha256": index_sha,
        "reason": reason.strip(),
    }
    _append_audit(state_dir, out)
    return out


USERS_SUBCOMMANDS = frozenset({"inspect", "ensure-user", "delete-user", "close-idle-session"})
USERNAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
CONFIG_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,48}\.json$")
ALLOWED_ROLES = frozenset({"designer", "viewer", "admin"})


def validate_users_args(extra_args, safe_out_dir):
    if not extra_args:
        raise StandError("users subcommand requires an action (inspect|ensure-user|delete-user|close-idle-session)")
    action = extra_args[0]
    if action not in USERS_SUBCOMMANDS:
        raise StandError(f"unsupported users action: {action}")

    cleaned = [action]
    i = 1
    while i < len(extra_args):
        tok = extra_args[i]
        if tok in {"--rotate", "--testable", "--force-permanent"}:
            cleaned.append(tok)
            i += 1
            continue
        if tok in {"--username", "--role", "--config-name", "--session", "--port"}:
            if i + 1 >= len(extra_args):
                raise StandError(f"missing value for {tok}")
            val = extra_args[i + 1]
            if tok == "--username":
                if not USERNAME_RE.match(val):
                    raise StandError(f"invalid username: {val}")
                cleaned.extend(["--username", val])
            elif tok == "--role":
                if val not in ALLOWED_ROLES:
                    raise StandError(f"invalid role: {val}")
                cleaned.extend(["--role", val])
            elif tok == "--config-name":
                if not CONFIG_NAME_RE.match(val):
                    raise StandError(f"invalid config filename: {val}")
                safe_out_dir.mkdir(parents=True, exist_ok=True)
                os.chmod(safe_out_dir, 0o700)
                cleaned.extend(["--password-out", str(safe_out_dir / val)])
            elif tok == "--session":
                if not val or any(ch in val for ch in "\r\n\0"):
                    raise StandError("invalid session name")
                cleaned.extend(["--session", val])
            elif tok == "--port":
                if not val.isdigit():
                    raise StandError(f"invalid port: {val}")
                p = int(val)
                if p != SHARED_PORT and not (TEMP_PORT_MIN <= p <= TEMP_PORT_MAX):
                    raise StandError(f"port {p} is outside managed Studio ports")
                cleaned.extend(["--url", f"http://127.0.0.1:{p}/app/"])
            i += 2
            continue
        raise StandError(f"flag not allowed via studio-stand-ctl users: {tok}")
    return cleaned


def build_users_env(cfg, isolated_home):
    env = os.environ.copy()
    env["HOME"] = isolated_home
    env["XDG_CONFIG_HOME"] = isolated_home
    env["XDG_CACHE_HOME"] = isolated_home
    env["STUDIO_USERS_BROWSER"] = cfg["browser_bin"]
    env["STUDIO_USERS_PLAYWRIGHT_PATH"] = cfg["playwright_path"]
    env["STUDIO_USERS_ADMIN_FILE"] = cfg["shared_admin_file"]
    env["STUDIO_USERS_DEFAULT_URL"] = cfg.get("shared_url", f"http://127.0.0.1:{SHARED_PORT}/app/")
    return env


def audit_users_action(state_dir, cleaned_args, returncode):
    if not cleaned_args or cleaned_args[0] == "inspect":
        return
    record = {"action": f"users:{cleaned_args[0]}", "returncode": returncode}
    i = 1
    while i < len(cleaned_args):
        tok = cleaned_args[i]
        if tok in {"--username", "--role", "--session", "--url"} and i + 1 < len(cleaned_args):
            record[tok.lstrip("-")] = cleaned_args[i + 1]
            i += 2
            continue
        if tok == "--password-out" and i + 1 < len(cleaned_args):
            record["config_name"] = Path(cleaned_args[i + 1]).name
            i += 2
            continue
        if tok in {"--rotate", "--testable", "--force-permanent"}:
            record[tok.lstrip("-").replace("-", "_")] = True
        i += 1
    _append_audit(state_dir, record)


def run_users_subcommand(extra_args, *, state_dir, libexec_dir):
    cfg_path = state_dir / "runtime-config.json"
    if not cfg_path.is_file():
        raise StandError(f"missing runtime config: {cfg_path}")
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    node_bin = cfg["node_bin"]
    users_script = str(libexec_dir / "studio-users.mjs")
    safe_out_dir = state_dir / "issued"
    cleaned = validate_users_args(extra_args, safe_out_dir)
    with tempfile.TemporaryDirectory(prefix="studio-users-home-") as isolated_home:
        os.chmod(isolated_home, 0o700)
        env = build_users_env(cfg, isolated_home)
        proc = subprocess.run([node_bin, users_script] + cleaned, env=env, check=False)
        audit_users_action(state_dir, cleaned, proc.returncode)
        return proc.returncode


def main(argv=None):
    parser = argparse.ArgumentParser(description="Scoped allowlisted Loginom Studio stand controller.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("inventory", help="Read-only inventory of allowlisted Studio stands")

    p_health = sub.add_parser("health", help="Read-only health check for a Studio stand")
    p_health.add_argument("--stand", default="shared", help="shared | temp:<slug> | <legacy-port>")

    sub.add_parser("shared-create", help="Create or start the shared Enterprise 7.4.2 stand")

    p_bkp = sub.add_parser("shared-backup", help="Backup /workdir of the shared Studio stand")
    p_bkp.add_argument("--label", default="shared-manual")

    p_rst = sub.add_parser("shared-restart", help="Backup and restart the shared Studio stand")
    p_rst.add_argument("--reason", required=True)
    p_rst.add_argument("--confirm-drained", action="store_true")

    p_tc = sub.add_parser("temp-create", help="Create a temporary isolated Enterprise 7.4.2 stand")
    p_tc.add_argument("--slug", required=True)
    p_tc.add_argument("--port", type=int, required=True)
    p_tc.add_argument("--reason", required=True)

    p_td = sub.add_parser("temp-destroy", help="Destroy a temporary isolated stand created by this tool")
    p_td.add_argument("--slug", required=True)
    p_td.add_argument("--reason", required=True)

    p_ls = sub.add_parser("legacy-stop", help="Stop (without removing) an allowlisted legacy Studio stand")
    p_ls.add_argument("--port", type=int, required=True)
    p_ls.add_argument("--confirm-server-id", required=True)
    p_ls.add_argument("--confirm-studio-id", required=True)
    p_ls.add_argument("--reason", required=True)
    p_ls.add_argument("--allow-idle-tcp", action="store_true")

    p_lstart = sub.add_parser("legacy-start", help="Start a stopped allowlisted legacy Studio stand")
    p_lstart.add_argument("--port", type=int, required=True)
    p_lstart.add_argument("--reason", required=True)

    p_users = sub.add_parser("users", help="Manage Studio users/sessions on the shared stand")
    p_users.add_argument("args", nargs=argparse.REMAINDER)

    args = parser.parse_args(argv)
    runner = SystemRunner()
    try:
        if args.cmd == "inventory":
            print(json.dumps(collect_inventory(runner), ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "health":
            print(json.dumps(check_stand_health(runner, args.stand), ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "shared-create":
            print(json.dumps(create_shared_stand(runner, state_dir=DEFAULT_STATE_DIR), ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "shared-backup":
            res = backup_container_workdir(runner, SHARED_SERVER, args.label, DEFAULT_STATE_DIR)
            _append_audit(DEFAULT_STATE_DIR, {"action": "shared_backup", "label": args.label, **res})
            print(json.dumps({"action": "shared_backup", "label": args.label, **res}, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "shared-restart":
            res = restart_shared_stand(runner, reason=args.reason, confirm_drained=args.confirm_drained, state_dir=DEFAULT_STATE_DIR)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "temp-create":
            res = create_temp_stand(runner, slug=args.slug, port=args.port, reason=args.reason, state_dir=DEFAULT_STATE_DIR)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "temp-destroy":
            res = destroy_temp_stand(runner, slug=args.slug, reason=args.reason, state_dir=DEFAULT_STATE_DIR)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "legacy-stop":
            res = stop_legacy_stand(
                runner,
                port=args.port,
                confirm_server_id=args.confirm_server_id,
                confirm_studio_id=args.confirm_studio_id,
                reason=args.reason,
                state_dir=DEFAULT_STATE_DIR,
                allow_idle_tcp=args.allow_idle_tcp,
            )
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "legacy-start":
            res = start_legacy_stand(runner, port=args.port, reason=args.reason, state_dir=DEFAULT_STATE_DIR)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
        if args.cmd == "users":
            extra = args.args[1:] if args.args and args.args[0] == "--" else args.args
            return run_users_subcommand(extra, state_dir=DEFAULT_STATE_DIR, libexec_dir=DEFAULT_LIBEXEC_DIR)
    except StandError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
