"""Prove table inputs of groups supplied by existing, retained native references."""
import hashlib

import beautify
import boundary
import carrier_projection
import closed_context
import endpoint_contracts
import result_contracts
import root_carriers


FIELDS = ("module", "scope", "reference", "producer")
PRESTAGES = (
    "transport_unwraps", "boundary_splits", "carrier_projections",
    "input_internalizations", "source_restructures", "reference_specializations",
    "closed_context_unwraps", "scope_input_projections", "reference_output_forwardings",
)


def require(condition, reason):
    if not condition:
        raise ValueError("RETAINED_TABLE_REFERENCE_" + reason)


def declarations(plan):
    if "retained_table_references" not in plan:
        return []
    rows = plan["retained_table_references"]
    require(isinstance(rows, list) and rows, "SELECTION_REQUIRED")
    require(plan.get("structure_goal") == "independent-regions" and not any(plan.get(key) for key in PRESTAGES),
            "INDEPENDENT_REGIONS_REQUIRED")
    seen = set()
    for row in rows:
        require(isinstance(row, dict), "SELECTION_REQUIRED")
        beautify.exact_keys(row, FIELDS, FIELDS)
        require(all(isinstance(row[key], str) and row[key].strip() for key in FIELDS)
                and "/" not in row["reference"] and "/" not in row["producer"], "SCOPED_IDENTITY")
        key = tuple(row[field].casefold() for field in FIELDS[:3])
        require(key not in seen, "DUPLICATE_SELECTION")
        seen.add(key)
    return rows


def payload_sha256(node):
    from quality import payload

    return hashlib.sha256(repr(payload(node)).encode("utf-8")).hexdigest()


def native_body(node):
    require(not beautify.raw_inherited_context(node) and node.get("IsDerivedVendor") != "true"
            and len(node.findall("Component")) == 1, "MATERIALIZED_PRODUCER_REQUIRED")
    component = node.find("Component")
    engines = component.findall("Engine")
    require(len(engines) == 1 and not component.get("ReferencedVendorGuid"), "UNIQUE_ENGINE_REQUIRED")
    engine, = engines
    kind = engine.get(beautify.XSI_TYPE, "")
    models = engine.findall("ModelUnit")
    if not models:
        require(kind in closed_context.ENGINES and not component.attrib
                and all(child.tag in ("InputSockets", "OutputSockets", "Engine") for child in component),
                "OWN_TABLE_OPERATION_REQUIRED")
        return None
    require(len(models) == 1 and kind == "TBGModelGenericComponentEngine"
            and node.get("VendorGuid") == boundary.VENDOR_SUBMODEL and not component.attrib
            and len(models[0].findall("WorkFlow")) == 1, "MATERIALIZED_PRODUCER_REQUIRED")
    return models[0].find("WorkFlow")


def table_lineage(node, port):
    """Trace model output authority to an own ordinary, typed table operation."""
    lineage = []
    while True:
        body = native_body(node)
        try:
            exact = endpoint_contracts.read(node, port, allow_marker=body is not None)
            emitted = result_contracts.node_endpoint(node, port)
        except ValueError as error:
            raise ValueError("RETAINED_TABLE_REFERENCE_UNPROVED_TABLE_OUTPUT") from error
        require(exact["kind"] == emitted["kind"] == "T", "TABLE_OUTPUT_REQUIRED")
        lineage.append({"node": node.get("Guid"), "port": port, **result_contracts.evidence(emitted)})
        if body is None:
            return lineage
        route = next((beautify.endpoints(link) for link in body.findall("Links/Item")
                      if beautify.endpoints(link) and beautify.endpoints(link)[2:] == (boundary.GUID_OUTPUT_NODE, port)), None)
        require(route is not None, "OUTPUT_ROUTE_REQUIRED")
        node = beautify.find_guid(body, "Nodes", route[0])
        require(node is not None, "OWN_TABLE_PREDECESSOR_REQUIRED")
        port = route[1]


def check_positions(node, *, carrier=False):
    for position in node.findall(".//Position"):
        item = position.getparent()
        container = item.getparent()
        require(len(item.findall("Position")) == 1 and (item is node or carrier and item.tag == "Item"
                and container is not None and container.tag in ("Nodes", "ServiceNodes", "Annotations")
                and container.getparent().tag == "WorkFlow"), "POSITION_CONTEXT")


def table_deliveries(flow, reference):
    nodes = beautify.node_map(flow)
    deliveries = []
    for link in flow.findall("Links/Item"):
        edge = beautify.endpoints(link)
        if not edge or edge[0] != reference:
            continue
        try:
            receiver = endpoint_contracts.socket_contract(nodes[edge[2]], edge[3], "Input")
        except ValueError as error:
            raise ValueError("RETAINED_TABLE_REFERENCE_UNPROVED_RECEIVER") from error
        require(receiver["kind"] == "T", "TABLE_RECEIVER_REQUIRED")
        deliveries.append({"link": link.get("Guid"), "output": edge[1], "target": edge[2], "input": edge[3]})
    return deliveries


def carrier_contract(owner, flow, native):
    check_positions(owner, carrier=True)
    require(native is not None and native["producer"] is owner
            and all(feed["basis"]["kind"] == "ordinary_source" for feed in native["feeds"]),
            "UNPROVED_CARRIER_FEED")
    require(len(flow.findall("Links")) == 1 and len(flow.findall("ServiceLinks")) <= 1
            and len(flow.findall("Nodes")) == 1 and len(flow.findall("ServiceNodes")) <= 1,
            "CARRIER_FEED_CONTAINERS")
    routes = [link for container in beautify.LINK_CONTAINERS for link in flow.findall(container + "/Item")]
    producers = [node for container in beautify.NODE_CONTAINERS for node in flow.findall(container + "/Item")]
    result = []
    for feed in native["feeds"]:
        link, source = feed["link"], feed["source"]
        try:
            start, output, target, inlet = beautify.native_data_link(link)
        except ValueError as error:
            raise ValueError("RETAINED_TABLE_REFERENCE_UNPROVED_CARRIER_FEED") from error
        claimed = [route for route in routes for port in route.findall("TargetPort")
                   if (port.get("NodeGuid", "").casefold(), port.get("PortGuid", "").casefold())
                   == (target.casefold(), inlet.casefold())]
        candidates = [node for node in producers if node.get("Guid", "").casefold() == start.casefold()]
        targets = [node for node in producers if node.get("Guid", "").casefold() == target.casefold()]
        link_ids = [route for route in routes if route.get("Guid", "").casefold() == link.get("Guid").casefold()]
        require(link.getparent() is flow.find("Links") and target == owner.get("Guid")
                and start == source.get("Guid") and output == feed["port"]
                and candidates == [source] and source.getparent() is flow.find("Nodes") and targets == [owner]
                and claimed == [link] and link_ids == [link], "UNPROVED_CARRIER_FEED")
        result.append({"link": link.get("Guid"), "source": start, "port": output,
                       "link_sha256": hashlib.sha256(repr(beautify.normalized(link)).encode("utf-8")).hexdigest(),
                       "lineage": table_lineage(source, output)})
    return result


def prove(rows, data, roots):
    if not rows:
        return []
    scopes = {module: beautify.workflows(root) for module, root in roots.items()}
    homes = {(module, node.get("Guid")): module
             for module, root in roots.items() for node in root.findall("WorkFlow/Nodes/Item")}
    sources = {}
    carriers = set()
    for row in rows:
        module, scope, producer = row["module"], row["scope"], row["producer"]
        require(module in scopes and scope in scopes[module] and (module, producer) in homes, "SOURCE_MISSING")
        sources[module, producer] = module
        owner = beautify.find_guid(scopes[module][""], "Nodes", producer)
        if carrier_projection.is_carrier(owner, allow_presentation_notes=True):
            carriers.add((module, producer))
    proven = {(p["module"], p["scope"], p["reference"]): p
              for p in root_carriers.local_native_references(data, roots, sources, homes)}
    native_carriers = {(p["module"], p["scope"], p["target"]): p
                       for p in carrier_projection.native_reference_proofs(roots, documented_carriers=carriers)} if carriers else {}
    result = []
    for row in rows:
        module, scope, reference, producer = (row[field] for field in FIELDS)
        key = (module, scope, reference)
        native = proven.get(key)
        require(native is not None and native["source"] == (module, producer), "UNPROVED_WIRING")
        owner = beautify.find_guid(scopes[module][""], "Nodes", producer)
        require(native_body(owner) is not None, "MATERIALIZED_PRODUCER_REQUIRED")
        flow = scopes[module][scope]
        node = beautify.find_guid(flow, "Nodes", reference)
        check_positions(node)
        feeds = carrier_contract(owner, scopes[module][""], native_carriers.get(key)) if (module, producer) in carriers else []
        outputs = []
        for port in owner.findall("OutputPorts/Item"):
            identity = port.get("Guid")
            if not feeds:
                route = table_lineage(owner, identity)
                outputs.append({"port": identity, "lineage": route})
            else:
                info = result_contracts.node_endpoint(owner, identity)
                require(info["kind"] == "T", "TABLE_OUTPUT_REQUIRED")
                outputs.append({"port": identity, **result_contracts.evidence(info)})
        result.append({**row, "global_id": native["global_id"], "binding_sha256": native["binding_sha256"],
                       "reference_sha256": payload_sha256(node), "producer_sha256": payload_sha256(owner),
                       "outputs": outputs, "feeds": feeds, "deliveries": table_deliveries(flow, reference)})
    return result


def verify_selection(rows, edits):
    paths = {(edit[0], edit[1]): edit[3] for edit in edits}
    for row in rows:
        module, scope, reference, producer = (row[field] for field in FIELDS)
        local = paths.get((module, scope))
        require(local is not None and local.get(reference) == (), "REFERENCE_MUST_REMAIN")
        require(any(local.get(link["target"]) for link in row["deliveries"]), "UNUSED_SELECTION")
        for anchor in [producer, *(feed["source"] for feed in row["feeds"])]:
            require(not paths.get((module, ""), {}).get(anchor) and
                    not any(m == module and (s == anchor or s.startswith(anchor + "/")) for m, s in paths),
                    "PRODUCER_MUST_REMAIN")
        parts = scope.split("/")
        require(not any(paths.get((module, "/".join(parts[:i])), {}).get(part) for i, part in enumerate(parts)),
                "REFERENCE_OWNER_MUST_REMAIN")


def verify_actual(plan, expected, actual_data, actual_roots):
    if not expected:
        return
    observed = prove(declarations(plan), actual_data, actual_roots)
    # The structure inverse owns all original final deliveries and new seams.
    for before, after in zip(expected, observed, strict=True):
        require(all(after[key] == value for key, value in before.items() if key != "deliveries"),
                "ACTUAL_REFERENCE_CHANGED")
