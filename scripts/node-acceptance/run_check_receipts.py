"""Scope persisted acceptance receipts to the current CLI invocation."""
import hashlib
import json


def current_runtime_paths(profile, name, session, started_ns):
    generations = profile / 'loginom/runtime/generations'
    if generations.is_dir():
        # Loginom Host stores the SHA-256 of the chat ID in managed paths.
        chat = hashlib.sha256(session.encode()).hexdigest()
        paths = (*generations.glob(f'*/chats/{chat}/attempts/*/{name}'),
                 *generations.glob(f'*/chats/{chat}/{name}'))
    else:
        paths = profile.rglob(name)
    return [path for path in paths if path.stat().st_mtime_ns >= started_ns]


def current_close_acks(profile, started_ns):
    # Supervisor diagnostics have no chat ID. They are emitted at shutdown.
    runtime = profile / 'loginom/runtime'
    if not runtime.is_dir():
        runtime = profile
    return [json.loads(path.read_text()) for path in runtime.glob('runtime-close-*.json')
            if path.stat().st_mtime_ns >= started_ns]


def cleanup_confirmed(receipts, package):
    return bool(receipts) and all(receipt.get('status') == 'SUCCEEDED'
        and receipt.get('package_closed') is True and receipt.get('logged_out') is True
        and receipt.get('package_path') == package
        and not receipt.get('unsaved_changes_discarded') for receipt in receipts)
