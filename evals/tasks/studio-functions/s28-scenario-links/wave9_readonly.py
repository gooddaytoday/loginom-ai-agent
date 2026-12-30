"""Count save evidence in the Wave 9 tool journal."""

import oracle_common as oc

SAVE_COUNTERS = ("save", "save_as", "save_count", "save_as_count")
SAVE_FLAGS = ("package_saved", "save_completed")


def has_save_markers(payload):
    return (
        any(type(payload.get(key)) in (int, float) and payload[key] > 0 for key in SAVE_COUNTERS)
        or any(payload.get(key) is True for key in SAVE_FLAGS)
    )


def has_save_evidence(call):
    tool = call["short_tool"]
    if tool != "dock_action_describe" and oc.count_save_calls({"tool_calls": [call]}):
        return True

    receipt = call["receipt"]
    while isinstance(receipt, dict):
        output = oc.extract_receipt_payload(receipt)
        if has_save_markers(receipt) or has_save_markers(output):
            return True
        if tool != "dock_operation_inspect":
            break
        if any(str(part.get("action_key")) in oc.SAVE_ACTION_KEYS for part in (receipt, output)):
            return True
        receipt = output.get("outcome")
    return False


def count_saves(calls):
    return sum(has_save_evidence(call) for call in calls)
