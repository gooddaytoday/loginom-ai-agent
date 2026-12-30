"""Read native package XML without extracting archive paths or executing its content."""
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"

SPECIAL_PORT_NAMES = {"JoinedVariables", "Params", "Answers", "DataTree"}
PORT_COLLECTIONS = (
    ("InputPorts", "input"), ("OutputPorts", "output"),
    ("ServiceInputPorts", "service_input"), ("ServiceOutputPorts", "service_output"),
)


def base_node_guid(unit, reference):
    matches = []
    for item in unit.findall("./Vendors/Item"):
        vendor = item.find("Vendor")
        derived = vendor.get("DerivedComponentVendorGuid", "") if vendor is not None else ""
        if reference.casefold() in (item.get("Guid", "").casefold(), derived.casefold()):
            matches.append(vendor.get("BaseNodeGuid") if vendor is not None else item.get("BaseNodeGuid"))
    return matches[0] if len(matches) == 1 else None


def xml_settings(element):
    return {"tag": element.tag, "attributes": element.attrib,
            "children": [xml_settings(child) for child in element],
            **({"text": element.text} if element.text and element.text.strip() else {})}


def inspect_node(item, scope, unit, *, service=False, settings=False):
    component = item.find("./Component")
    engine = item.find("./Component/Engine")
    component_type = component.get(TYPE) if component is not None else None
    if engine is None and not component_type and not service:
        raise ValueError("node without engine")
    node_type = (engine.get(TYPE) if engine is not None else None) or component_type
    columns = []
    input_columns = (engine.findall("./ColumnDefs/Item") if node_type == "TBGImportTextFile" and engine is not None
                     else item.findall("./Component/InputSockets/Item[@Name='DataSource']/Socket/DataSource/ColumnDefs/Item"))
    for col in input_columns:
        ext = col.find("./Extensions/Item/Extension[@" + TYPE + "='TBGCrossTabColumnDefExtension']")
        columns.append({**col.attrib, "extension": ext.attrib if ext is not None else {}})
    output_columns = []
    output = item.find("./Component/OutputSockets/Item[@Name='DataSource']/Socket/DataSource")
    for col in item.findall("./Component/OutputSockets/Item[@Name='DataSource']/Socket/DataSource/ColumnDefs/Item"):
        mapping = col.find("./Extensions/Item/Extension[@" + TYPE + "='TBGColumnDefMappingExtension']/Mapping")
        output_columns.append({**col.attrib, "source": mapping.get("Source") if mapping is not None else None})
    node = {
        "scope": scope, "id": item.get("Guid"), "type": node_type,
        "engine": engine.attrib if engine is not None else {}, "columns": columns, "output_columns": output_columns,
        "output_autosync": output is not None and output.get("SyncThroughColumns") == "true",
        "inputs": {p.get("Guid"): p.get("Name") for p in item.findall("./InputPorts/Item")},
        "outputs": {p.get("Guid"): p.get("Name") for p in item.findall("./OutputPorts/Item")},
        "control_ports": [p.attrib for p in item.findall("./ServiceInputPorts/Item[@Name='ControlVariables']")],
        "control_sockets": [p.attrib for p in item.findall("./Component/InputSockets/Item[@Name='ControlVariables']")],
        "property_bindings": [p.attrib for p in item.findall("./Component/PropBinder/PropertyBindSavers/Item")],
        "variables": [{**v.attrib, "default_value": d.attrib if (d := v.find("./DefaultValue")) is not None else {}}
                      for v in item.findall("./Component/InputSockets/Item[@Name='ControlVariables']/Socket/Variables/Elements/Item")],
    }
    if component is not None and component.attrib:
        node["component"] = component.attrib
    if (vendor := item.get("VendorGuid")) is not None:
        node["vendor_guid"] = vendor
    if component is not None:
        reference = component.get("ReferencedVendorGuid")
        if reference is not None:
            node["referenced_vendor_guid"] = reference
        base = component.get("BaseNodeGuid")
        if base is None and reference:
            base = base_node_guid(unit, reference)
        if base is not None:
            node["base_node_guid"] = base
    special_ports = [
        {"direction": direction, "attributes": port.attrib}
        for collection, direction in PORT_COLLECTIONS
        for port in item.findall(f"./{collection}/Item")
        if port.get("Name") in SPECIAL_PORT_NAMES
    ]
    if special_ports:
        node["special_ports"] = special_ports
    if settings:
        node["attributes"] = item.attrib
        node["ports"] = [
            {"direction": direction, "attributes": port.attrib}
            for collection, direction in PORT_COLLECTIONS
            for port in item.findall(f"./{collection}/Item")
        ]
        for direction, collection in (("input", "InputSockets"), ("output", "OutputSockets")):
            node[f"{direction}_schemas"] = [
                {"socket": socket.attrib, "columns": [column.attrib for column in socket.findall(
                    "./Socket/DataSource/ColumnDefs/Item")]}
                for socket in item.findall(f"./Component/{collection}/Item")
            ]
        node["port_settings"] = [
            {"direction": direction, **xml_settings(socket)}
            for collection, direction in (("InputSockets", "input"), ("OutputSockets", "output"))
            for socket in item.findall(f"./Component/{collection}/Item")
            if socket.get("Name") in ("Params", "Answers", "Page", "Variables", "UserVariables", "DataTree")
        ]
        if component is not None:
            node["component_settings"] = [
                xml_settings(child) for child in component
                if child.tag not in ("Engine", "InputSockets", "OutputSockets", "InternalComponent")
            ]
    if settings and engine is not None:
        node["engine_children"] = [xml_settings(child) for child in engine if child.tag != "ModelUnit"]
        field_columns = (*input_columns, *engine.findall("./ColumnDefs/Item")) if node_type != "TBGImportTextFile" else input_columns
        node["input_column_extensions"] = [
            {"field": col.get("InputColumnInfoName") or col.get("Name"), **xml_settings(ext)}
            for col in field_columns for ext in col.findall("./Extensions/Item/Extension")
        ]
    return node


def inspect_links(workflow, collection, scope):
    for item in workflow.findall(f"./{collection}/Item"):
        source, target = item.find("SourcePort"), item.find("TargetPort")
        if collection == "Links" and (source is None or target is None):
            raise ValueError("link without endpoints")
        yield {
            "scope": scope,
            "source": source.attrib if source is not None else {},
            "target": target.attrib if target is not None else {},
        }


def inspect(package, unpacked, *, settings=False):
    nodes, links, model_units, service_nodes, service_links = [], [], [], [], []
    with zipfile.ZipFile(package) as archive:
        names = archive.namelist()
        units = [name for name in names if re.fullmatch(r"Unit_[0-9]+/Unit.xml", name)]
        if not units or len(names) != len(set(names)):
            raise ValueError("missing or duplicate package XML")
        for unit in units:
            content = archive.read(unit)
            local = Path(unpacked) / unit
            if not local.is_file() or local.read_bytes() != content:
                raise ValueError("unpacked XML differs from package")
            if b"<!DOCTYPE" in content or b"<!ENTITY" in content:
                raise ValueError("XML entities are unsupported")
            root = ET.fromstring(content)
            nested = {}
            for index, workflow in enumerate(root.iter("WorkFlow")):
                scope = f"{unit}:{index}"
                current_unit, parent_scope, owner = nested.get(workflow, (root, None, None))
                for item in workflow.findall("./Nodes/Item"):
                    nodes.append(inspect_node(item, scope, current_unit, settings=settings))
                    for model_unit in item.findall("./Component/Engine/ModelUnit"):
                        for child in model_unit.findall("./WorkFlow"):
                            nested[child] = (model_unit, scope, item.get("Guid"))
                links.extend(inspect_links(workflow, "Links", scope))
                if settings and parent_scope is None:
                    service_nodes.extend(inspect_node(item, scope, current_unit, service=True, settings=True)
                                         for item in workflow.findall("./ServiceNodes/Item"))
                    service_links.extend(inspect_links(workflow, "ServiceLinks", scope))
                if parent_scope is not None:
                    # Regular nodes and links retain their legacy positions and scope IDs.
                    model_units.append({
                        "scope": scope, "parent_scope": parent_scope, "owner_node_id": owner,
                        "service_nodes": [inspect_node(item, scope, current_unit, service=True, settings=settings)
                                          for item in workflow.findall("./ServiceNodes/Item")],
                        "service_links": list(inspect_links(workflow, "ServiceLinks", scope)),
                    })
    if len({(n['scope'], n['id']) for n in nodes}) != len(nodes):
        raise ValueError("duplicate node GUID")
    result = {"nodes": nodes, "links": links}
    if settings:
        result["service_nodes"] = service_nodes
        result["service_links"] = service_links
    if model_units:
        result["model_units"] = model_units
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(sys.argv[1], sys.argv[2], settings="--settings" in sys.argv[3:])))
    except (ValueError, ET.ParseError, zipfile.BadZipFile, KeyError) as error:
        print(json.dumps({"invalid": str(error)}))
