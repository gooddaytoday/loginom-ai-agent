"""Read-only draft payload and terminal branch evidence; never a movement contract."""
from collections import defaultdict
import copy

import archive
import beautify
import dependencies


ENGINES = {"TBGCalcData", "TBGGroupDataEngine", "TBGReformColumnsEngine", "TBGFilterDataEngine"}
METADATA = {"Guid", "Name", "DisplayName"}


def configuration(node):
    """Recognize native draft shapes, including sockets, without guessing defaults.

    A matching payload is neither runtime identity nor obsolete-logic proof.
    Unknown fields, overrides and variable bindings remain explicit unknowns.
    """
    engine = node.find("Component/Engine")
    kind = engine.get(beautify.XSI_TYPE, "") if engine is not None else ""
    inherited = beautify.raw_inherited_context(node)
    if inherited:
        deleted = any(item['attributes'].get('__deleted') == 'true' for item in inherited)
        return {"state": "unknown", "engine_type": kind, "potential_draft": not deleted,
                "evidence": inherited, "unknown_evidence": inherited}
    if kind not in ENGINES: return {"state": "not_applicable", "evidence": []}
    evidence = []; unknown = []; configured = []

    def record(element, reason, target=evidence):
        target.append({"xml_path": element.getroottree().getpath(element), "reason": reason})

    def shape(element, attributes=(), children=(), repeated=()):
        if element is None:
            record(node, "missing_native_payload", unknown); return
        if set(element.attrib) - set(attributes) or (element.text or "").strip() or (element.tail or "").strip():
            record(element, "unknown_attributes_or_text", unknown)
        for child in element:
            if not isinstance(child.tag, str):
                record(element, "unknown_payload_node", unknown); continue
            if child.tag not in children: record(child, "unknown_payload_child", unknown)
        for tag in children:
            if tag not in repeated and len(element.findall(tag)) > 1: record(element, "duplicate_native_child", unknown)

    shape(node, METADATA | {"VendorGuid", "GlobalNodeID", "GenerateNodeTitle", "Visibility", "AccessModifier", "PublishedName"},
          ("InputPorts", "OutputPorts", "ServiceInputPorts", "ServiceOutputPorts", "Component", "Position"))
    if node.get("GenerateNodeTitle") not in (None, "true", "false"): record(node, "unknown_title_flag", unknown)
    position = node.find("Position")
    if position is not None: shape(position, ("Left", "Top"))
    for direction in ("Input", "Output", "ServiceInput", "ServiceOutput"):
        ports = node.find(direction + "Ports")
        shape(ports, children=("Item",), repeated=("Item",))
        if ports is None: continue
        guids = [port.get("Guid") for port in ports]
        if None in guids or len(set(guids)) != len(guids): record(ports, "unknown_or_duplicate_port_identity", unknown)
        for port in ports:
            shape(port, METADATA)
            if direction.startswith("Service") and port.get("Name") not in (
                    "SynchronizationInputPort", "SynchronizationOutputPort", "ControlVariables", "ComponentOutputPort", "DependentNodeOutputPort"):
                record(port, "unknown_service_port", unknown)
    component = node.find("Component")
    shape(component, children=("InputSockets", "OutputSockets", "Engine"))
    shape(engine, (beautify.XSI_TYPE, "DimValuesCached", "SortedResult") if kind == "TBGGroupDataEngine" else (beautify.XSI_TYPE,),
          ("Expressions",) if kind == "TBGCalcData" else ("Filter",) if kind == "TBGFilterDataEngine" else ())
    if kind == "TBGGroupDataEngine" and engine.get("DimValuesCached") != "true": record(engine, "unknown_group_engine_option", unknown)
    if kind == "TBGGroupDataEngine" and "SortedResult" in engine.attrib:
        if engine.get("SortedResult") not in ("true", "false"):
            record(engine, "unknown_group_sorted_result", unknown)
        else:
            record(engine, "explicit_group_sorted_result", configured)
    for tag in ("Expressions", "Filter"):
        if (kind, tag) not in (("TBGCalcData", "Expressions"), ("TBGFilterDataEngine", "Filter")): continue
        settings = engine.find(tag)
        shape(settings, ("UseGlobalCaseSensitive",) if tag == "Filter" else (), ("Item",), ("Item",))
        if settings is None: continue
        if len(settings):
            record(settings, "nonempty_operation_configuration", configured)
            for setting in settings:
                shape(setting, ("Guid", "Name", "DisplayName", "DataType", "Expression") if tag == "Expressions" else
                      ("Guid", "Name", "DisplayName", "ConcatenationType", "DataType", "RelationType", "Value", "CaseSensitive"),
                      () if tag == "Expressions" else ("CompareValue",))
                if tag == "Filter":
                    for literal in setting.findall("CompareValue"):
                        # Only the observed typed string literal is known; bindings,
                        # mixed context and nested payload remain explicit unknowns.
                        if set(literal.attrib) != {"VarType"} or len(literal) or (literal.tail or "").strip():
                            record(literal, "unknown_filter_compare_value_shape", unknown)
                        if literal.get("VarType") != "vrtString":
                            record(literal, "unknown_filter_compare_value_type", unknown)
                        elif set(literal.attrib) == {"VarType"} and not len(literal) and not (literal.tail or "").strip():
                            record(literal, "native_string_filter_compare_value", configured)
        elif settings.attrib:
            # Only the observed empty native Filter (no options) is a draft.
            record(settings, "unproved_empty_filter_options", unknown)
        else: record(settings, "empty_native_operation_configuration")
    if kind == "TBGReformColumnsEngine" or (kind == "TBGGroupDataEngine" and "SortedResult" not in engine.attrib):
        record(engine, "empty_native_engine")

    table_counts = {}
    for direction in ("Input", "Output"):
        table_counts[direction] = 0
        sockets = component.find(direction + "Sockets") if component is not None else None
        shape(sockets, children=("Item",), repeated=("Item",))
        if sockets is None: continue
        guids = [item.get("Guid") for item in sockets]
        if None in guids or len(set(guids)) != len(guids): record(sockets, "unknown_or_duplicate_socket_identity", unknown)
        for port in node.findall(direction + "Ports/Item"):
            if guids.count(port.get("Guid")) != 1: record(port, "missing_native_socket", unknown)
        for item in sockets:
            shape(item, METADATA, ("Socket",))
            matching = [port for prefix in (direction, "Service" + direction) for port in node.findall(prefix + "Ports/Item") if port.get("Guid") == item.get("Guid")]
            if len(matching) != 1 or matching[0].get("Name") != item.get("Name"): record(item, "unproved_socket_port_correspondence", unknown)
            socket = item.find("Socket")
            socket_type = socket.get(beautify.XSI_TYPE) if socket is not None else None
            if socket_type == "TBGTuneVariablesSocket":
                if direction != "Input" or item.get("Name") not in ("Variables", "ControlVariables"):
                    record(item, "unknown_variable_socket_role", unknown)
                shape(socket, (beautify.XSI_TYPE, "Virgin"), ("Constraints", "Variables"))
                shape(socket.find("Constraints"))
                variables = socket.find("Variables"); shape(variables, ("SyncThroughVariables",), ("Elements",))
                elements = variables.find("Elements") if variables is not None else None
                shape(elements)
                if socket.get("Virgin") != "true" or variables is None or variables.get("SyncThroughVariables") != "true" or elements is None or len(elements):
                    record(socket, "variable_or_control_binding_or_unknown_defaults", unknown)
                else: record(socket, "virgin_empty_variables_or_control_variables")
                continue
            table_counts[direction] += 1
            expected = "TBGTuneDataSourceSocket" if direction == "Input" else "TBGDerivedDataSourceOutputSocket"
            shape(socket, (beautify.XSI_TYPE, "Virgin"), ("Constraints", "DataSource") if direction == "Input" else ("DataSource",))
            if socket is None: continue
            if socket_type != expected or socket.get("Virgin") not in (None, "true"): record(socket, "unknown_native_table_socket", unknown)
            if direction == "Input": shape(socket.find("Constraints"))
            data = socket.find("DataSource"); shape(data, ("SyncThroughColumns",), ("ColumnDefs",))
            if data is None: continue
            if data.get("SyncThroughColumns") not in (None, "true"): record(data, "table_sync_override", unknown)
            columns = data.find("ColumnDefs"); shape(columns, children=("Item",), repeated=("Item",))
            if columns is None: continue
            if not len(columns): record(columns, "empty_native_column_definitions"); continue
            reform = kind == "TBGReformColumnsEngine" and direction == "Input"
            if not reform: record(columns, "nonempty_operation_columns", configured)
            names = [column.get("Name") for column in columns]
            if None in names or len(set(names)) != len(names): record(columns, "unknown_or_duplicate_column_identity", unknown)
            for column in columns:
                shape(column, ("Name", "InputColumnInfoName", "DisplayName", "DataType", "DataKind", "UsageType", "OriginType"), ("Extensions",))
                if reform:
                    if not column.get("Name") or column.get("Name") != column.get("InputColumnInfoName"):
                        record(column, "reform_column_name_override", configured)
                    if column.get("UsageType") is not None or column.get("OriginType") is not None:
                        record(column, "reform_column_usage_or_origin_override", unknown)
                    if column.get("DataType") not in ("dtString", "dtInteger", "dtFloat", "dtReal", "dtDateTime", "dtBoolean", "dtVariant") or column.get("DataKind") not in ("dkDiscrete", "dkContinuous"):
                        record(column, "unknown_reform_column_metadata", unknown)
                extensions = column.find("Extensions")
                if extensions is None:
                    if reform: record(column, "missing_native_reform_extension", unknown)
                    continue
                shape(extensions, children=("Item",), repeated=("Item",))
                if reform and len(extensions) != 1: record(extensions, "ambiguous_native_reform_extension", unknown)
                for extension_item in extensions:
                    shape(extension_item, ("Guid",), ("Extension",))
                    extension = extension_item.find("Extension")
                    extension_type = extension.get(beautify.XSI_TYPE) if extension is not None else None
                    allowed = (beautify.XSI_TYPE, "GroupFunctions", "Order") if kind == "TBGGroupDataEngine" and direction == "Input" else (beautify.XSI_TYPE,)
                    shape(extension, allowed)
                    expected_extension = "TBGReformColumnDefExtension" if reform else "TBGGroupDataColumnDefExtension" if kind == "TBGGroupDataEngine" and direction == "Input" else None
                    if expected_extension is None or extension_type != expected_extension: record(extension_item, "unknown_column_extension", unknown)
                if reform: record(column, "unchanged_input_column_metadata_and_empty_typed_reform_extension")
    if table_counts.get("Input") != 1 or table_counts.get("Output") not in ((1, 2) if kind == "TBGFilterDataEngine" else (1,)):
        record(component, "unknown_native_table_socket_cardinality", unknown)
    return {"state": "unknown" if unknown else "configured" if configured else "draft",
            "engine_type": kind, "potential_draft": not configured, "evidence": evidence + configured + unknown, "unknown_evidence": unknown}


def diagnose(source, domains, graph, facts, source_sha, *, _api_bundle=None, _delivery_context=None):
    from decisions import case_id, digest
    nodes = {row["case_id"]: row for row in graph["nodes"]}
    configs = {}; scope_elements = {}
    for domain, roots, _ in domains:
        for module, root in roots.items():
            for unit, scope in dependencies.unit_scopes(root):
                if scope.startswith("$catalog:"): continue
                scope_elements[domain, module, scope] = unit
                for identity, element in beautify.node_map(unit.find("WorkFlow")).items():
                    if element.getparent().tag != 'Nodes': continue
                    key = case_id(domain, module, beautify.scoped(scope, identity), "workflow")
                    configs[key] = configuration(element)
    # Package guards are assessed on the exact members, never the whole weak component.
    _, _, _, archive_scopes, entries = archive.catalog(source,_api_bundle=_api_bundle,_delivery_context=_delivery_context)
    candidates = {key for key, config in configs.items() if config["state"] in ("draft", "unknown") and config["potential_draft"]}
    neighbors = defaultdict(set)
    physical = [edge for edge in graph["edges"] if edge["container"] != "observations"]
    def table(edge):
        return edge["container"] == "Links" and edge["kind"] == "data" and all(end["resolution"] == "resolved" and end["port_kind"] == "T" for end in (edge["source"], edge["target"]))
    for edge in physical:
        a = edge["source"]["case_id"]; b = edge["target"]["case_id"]
        if table(edge) and a in candidates and b in candidates and all(nodes[a][field] == nodes[b][field] for field in ("domain", "module", "scope")):
            neighbors[a].add(b); neighbors[b].add(a)
    reports = []; remaining = set(candidates)
    while remaining:
        pending = [min(remaining)]; members = set()
        while pending:
            current = pending.pop()
            if current in members: continue
            members.add(current); pending.extend(neighbors[current] - members)
        remaining.difference_update(members)
        first = nodes[min(members)]; domain = first["domain"]; module = first["module"]; scope = first["scope"]
        internal = []; incoming = []; outgoing = []; barriers = []; observations = []
        for key in sorted(members):
            barriers.extend({"case_id": key, **item} for item in configs[key]["unknown_evidence"])
        unit = scope_elements[domain, module, scope]
        workflow = unit.find("WorkFlow")
        native_workflow = {beautify.XSI_TYPE: "TBGPackageModelWorkFlow"} if not scope else {}
        if unit.attrib or dict(workflow.attrib) not in ({}, native_workflow):
            barriers.append({"reason": "unknown_scope_attributes", "xml_path": unit.getroottree().getpath(unit)})
        known_containers = {*beautify.NODE_CONTAINERS, *beautify.LINK_CONTAINERS, "Annotations"}
        if (workflow.text or "").strip() or (workflow.tail or "").strip():
            barriers.append({"reason": "unknown_workflow_container_envelope", "xml_path": workflow.getroottree().getpath(workflow)})
        for container in workflow:
            native = (container.tag in known_containers and not container.attrib
                      and len(workflow.findall(container.tag)) == 1
                      and not (container.text or "").strip() and not (container.tail or "").strip()
                      and all(item.tag == "Item" and not (item.tail or "").strip() for item in container))
            if not native:
                barriers.append({"reason": "unknown_workflow_container_envelope", "xml_path": container.getroottree().getpath(container)})
        for child in unit:
            if scope and child.tag != "WorkFlow":
                barriers.append({"reason": "scope_context_requires_review", "xml_path": child.getroottree().getpath(child)})
        for container in beautify.LINK_CONTAINERS:
            for link in workflow.findall(container + "/Item"):
                ends = beautify.endpoints(link)
                local_guids = {nodes[key]["guid"] for key in members}
                if ends and not local_guids & {ends[0], ends[2]}: continue
                native = (set(link.attrib) <= {"Guid"} and [child.tag for child in link] == ["SourcePort", "TargetPort"]
                          and not (link.text or "").strip() and all(set(child.attrib) == {"NodeGuid", "PortGuid"} and not len(child) and not (child.text or "").strip() and not (child.tail or "").strip() for child in link))
                if not native or not ends:
                    barriers.append({"reason": "unknown_physical_link_payload", "xml_path": link.getroottree().getpath(link)})
        for edge in physical:
            a = edge["source"]["case_id"]; b = edge["target"]["case_id"]
            if a not in members and b not in members: continue
            target = internal if a in members and b in members else incoming if b in members else outgoing
            target.append(copy.deepcopy(edge))
            if not table(edge): barriers.append({"reason": "control_variable_or_unknown_link", "edge_id": edge["id"], "xml_path": edge["xml_path"]})
        if outgoing: barriers.append({"reason": "outside_consumer_or_unknown_continuation", "edge_ids": [edge["id"] for edge in outgoing]})
        # Ancestor observations/context can affect activation of a nested branch.
        ancestor = nodes.get(first.get("parent_case_id")); ancestors = set()
        while ancestor and ancestor["case_id"] not in ancestors:
            ancestors.add(ancestor["case_id"]); ancestor = nodes.get(ancestor.get("parent_case_id"))
        for fact in facts:
            endpoints = set(filter(None, [fact.get("consumer"), *fact.get("targets", [])]))
            if not endpoints & (members | ancestors): continue
            if fact.get("physical_edge_id") and fact["type"] == "data" and fact["status"] == "resolved": continue
            observation = copy.deepcopy(fact); observations.append(observation)
            barriers.append({"reason": "observed_" + fact["type"], "evidence_id": fact["evidence_id"], "xml_path": fact.get("xml_path"), "subtype": fact["subtype"]})
        for barrier in graph["barriers"]:
            if barrier.get("case_id") in members | ancestors or set(barrier.get("case_ids", [])) & (members | ancestors) or any(edge["id"] == barrier.get("edge_id") for edge in internal + incoming + outgoing):
                barriers.append(copy.deepcopy(barrier))
        successors = defaultdict(set); indegree = {key: 0 for key in members}
        for edge in internal:
            if not table(edge): continue
            a = edge["source"]["case_id"]; b = edge["target"]["case_id"]
            if b not in successors[a]: successors[a].add(b); indegree[b] += 1
        queue = [key for key in members if not indegree[key]]; visited = set()
        while queue:
            key = queue.pop(); visited.add(key)
            for target in successors[key]:
                indegree[target] -= 1
                if not indegree[target]: queue.append(target)
        if visited != members: barriers.append({"reason": "directed_data_cycle", "case_ids": sorted(members - visited)})
        roots = sorted(nodes[key]["id"] for key in members)
        eligibility = {"assessed": domain == "package", "eligible": False, "exclusions": [], "basis": "Existing Archive blocked() and closure() on exact branch members; semantic selection remains separate."}
        if domain == "package":
            eligibility["exclusions"] = [item for root in roots for item in archive.blocked(entries[module], root)]
            try: archive.closure(archive_scopes[module], entries[module], roots)
            except ValueError as error: eligibility["exclusions"].append({"node": None, "reasons": [str(error)]})
            raw = [item for key in members for item in configs[key].get("unknown_evidence", []) if item.get("reason") in ("raw_inherited_record", "inherited_ancestor_context")]
            if raw: eligibility["exclusions"].append({"node": None, "reasons": ["unresolved inherited record/context"]})
            eligibility["eligible"] = not eligibility["exclusions"]
        barriers = list({digest(item): item for item in barriers}.values())
        complete = not barriers and all(configs[key]["state"] == "draft" for key in members)
        observed = bool(outgoing or any(fact["type"] in ("view", "reference", "vendor", "resource", "control", "variable") or fact["subtype"] == "published_declaration" for fact in observations))
        reports.append({"id": "draft-branch-" + digest(sorted(members))[:24], "domain": domain, "module": module, "scope": scope,
                        "source_sha256": source_sha, "members": sorted(members), "roots": roots,
                        "write_scope": first["write_scope"], "classification": "terminal_draft_candidate" if complete else "context_required",
                        "configuration_evidence": [{"case_id": key, "id": nodes[key]["id"], "scope": scope, **configs[key]} for key in sorted(members)],
                        "internal_edges": internal, "incoming_edges": incoming, "outgoing_edges": outgoing,
                        "observations": observations, "barriers": barriers, "complete": complete, "terminal": not outgoing,
                        "observed_outcome": observed, "demand": "required" if any(nodes[key]["demand"] == "required" for key in members) else "unknown",
                        "archive_eligibility": eligibility, "semantic_review_required": True, "automatic_selection": False,
                        "movement_permitted": False, "semantic_purpose_verified": False, "runtime_identity_verified": False,
                        "basis": "Maximal same-scope group through known directed T links with native draft payloads; incoming configured sources stay outside. No runtime identity, no-op or obsolete-logic proof."})
    return sorted(reports, key=lambda row: (row["domain"], row["module"], row["scope"], row["id"]))
