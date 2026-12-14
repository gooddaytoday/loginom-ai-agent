"""Structural candidates: complete semantic partitions, shared routing.

Effective activation is deliberately NOT proved by this offline transformer.
"""
from collections import Counter, defaultdict
from functools import lru_cache
import copy
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import statistics
import tempfile
import textwrap
import zipfile

import beautify
import dependencies
import structure_relocations
import reference_access
import completion
import common_start
import export_completion
import result_contracts
import layered_layout
from boundary import (XSI_TYPE, GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE, GUID_SVC_DEPENDENT_OUT,
                      new_guid, build_submodel_item, build_input_node,
                      build_output_node, build_variables_node)
from lxml import etree

POLICY = 'preserve-original-declarations'
KINDS = ('T', 'V', 'Tree')


def dependency_files(source, context=None, *, data=None):
    import external_references
    return external_references.discover(source, context, data=data)


def catalog_api_evidence(source_sha256, proof):
    """Explicit fresh routing/API facts; these do not grant movement permission."""
    import catalog_families
    records = {}
    for family in proof['families']:
        for caller in family['caller_nodes']:
            binding = next(row for row in family['bindings'] if row['edge'][2] == caller.get('Guid'))
            records[family['module'], family['scope'], caller.get('Guid')] = (caller, family['node'], family['item'], binding)
        for dependency in family['retained_dependencies']:
            record = dependency['record']
            records[dependency['module'], dependency['scope'], dependency['caller_id']] = (
                dependency['caller'], record['node'] if record['node'] is not None else record['component'], record['item'], dependency['binding'])
    result = []
    for (module, scope, guid), (caller, base, declaration, binding) in sorted(records.items()):
        view = proof['socket_views'][module, scope, guid]
        ports = {direction.lower(): [{'guid': port.get('Guid'), 'kind': beautify.port_info(view, port.get('Guid'), direction)['kind']}
                                    for port in view.findall(direction + 'Ports/Item')] for direction in ('Input', 'Output')}
        result.append({'source_sha256': source_sha256, 'module': module, 'scope': scope, 'id': beautify.scoped(scope, guid),
                       'verified': True, 'routing_only': True, 'caller_sha256': catalog_families.digest(caller),
                       'base_sha256': catalog_families.digest(base), 'declaration_sha256': catalog_families.digest(declaration),
                       'binding_sha256': catalog_families.digest(binding['link']) if binding else None,
                       'routing_api_sha256': catalog_families.digest(view), 'ports': ports})
    return result


def resolve(source, modules=None, *, catalog_family_proof=None, delivery_context=None, data=None, _api_callback=None,
            _retained_table_references=(), _retained_start_input_scopes=()):
    if modules is None:
        _, _, modules = beautify.load(source)
    family_views = (catalog_family_proof or {}).get('socket_views', {})
    family_fields = (catalog_family_proof or {}).get('allowed_identity_fields', set())
    family_members = {node for family in (catalog_family_proof or {}).get('families', []) for node in (family['node'], *family['caller_nodes'])}
    family_bindings = [binding for family in (catalog_family_proof or {}).get('families', [])
                       for binding in [*family['bindings'], *(dep['binding'] for dep in family['retained_dependencies'] if dep['binding'])]]
    import carrier_projection
    retained_keys = {(row['module'], row['scope'], row['reference']) for row in _retained_table_references}
    native_references = carrier_projection.native_reference_proofs(modules)
    native_by_id = {(row['module'], row['scope'], row['target']): row for row in native_references}
    libraries = dependency_files(source, delivery_context, data=data)
    import external_references
    opaque = external_references.assess(modules, libraries)
    opaque_by_id = {(row['module'],row['node']):row for row in opaque}
    effective = {}
    pins = defaultdict(lambda: defaultdict(set))
    evidence = [row for row in opaque if row['valid'] and not row['context_reason']]
    for module, root in modules.items():
        for scope, workflow in beautify.workflows(root).items():
            nodes = beautify.node_map(workflow)
            try:
                start_links = set(common_start.recognize(workflow,
                    retain_data_inputs=(module, scope) in _retained_start_input_scopes)['links'])
            except ValueError:
                start_links = set()
            try:
                export_links=set(export_completion.recognize(workflow)['links'])
            except ValueError:
                export_links=set()
            for guid, node in nodes.items():
                identity = (module, scope, guid)
                effective[identity] = node
                component = node.find('Component')
                derived = node.get('IsDerivedVendor')=='true' and component is not None and component.get(XSI_TYPE)=='IBGModelComponent.DerivedSchemeType'
                reference = node.get('VendorGuid') if derived else component.get('ReferencedVendorGuid') if component is not None else None
                if reference and identity not in family_views:
                    opaque_row = opaque_by_id.get((module,beautify.scoped(scope,guid)))
                    if not opaque_row or not opaque_row['valid'] or opaque_row['context_reason']:
                        pins[module][beautify.scoped(scope, guid)].add('unproved local invocation context; external packages are opaque')
                    elif not opaque_row.get('local_deliveries_verified'):
                        pins[module][beautify.scoped(scope,guid)].add('unproved external data-boundary endpoint')
                if identity in family_views: effective[identity] = family_views[identity]
                native_reference = native_by_id.get(identity)
                if native_reference is not None or identity in retained_keys:
                    virtual = copy.deepcopy(node)
                    for socket in virtual.findall('Component/OutputSockets/Item'):
                        socket.set('SocketDefVendorGuid', beautify.SOCKET_DEF['T', 'out'])
                    effective[identity] = virtual
                engine = node.find('Component/Engine')
                engine_type = engine.get(XSI_TYPE, '') if engine is not None else ''
                if (guid in beautify.SERVICE_IDS or node.getparent().tag == 'ServiceNodes' or
                    node.get('GlobalNodeID') or node.get('__baseGuid') or
                    node.get('Visibility') not in (None, 'mvPrivate') or
                    node.find('Component/Engine/ModelUnit/WorkFlow') is not None or
                    any(marker in engine_type.lower() for marker in ['reference', 'loop', 'control']) and native_reference is None) and not (
                        node in family_members and node.get('Visibility') in (None, 'mvPrivate') and not node.get('__baseGuid')
                        and (not node.get('GlobalNodeID') or (node, 'GlobalNodeID') in family_fields)):
                    pins[module][beautify.scoped(scope, guid)].add('scope-sensitive identity/control or existing hierarchy')
                pruned = copy.deepcopy(node)
                original_fields = dict(zip(pruned.iter(), node.iter()))
                for model in pruned.findall('.//ModelUnit'):
                    model.getparent().remove(model)
                for element in pruned.iter():
                    if not isinstance(element.tag, str):
                        continue
                    if any(re.search(r'(?<!\w)Var(?!\w)', value) for value in [element.text or '', *element.attrib.values()]):
                        pins[module][beautify.scoped(scope, guid)].add('local Var dependency')
                    if element is not pruned and any(key in element.attrib and (original_fields[element], key) not in family_fields
                            for key in ('GlobalNodeID', 'BaseNodeGuid', 'NodeGuid')):
                        if not (native_reference is not None and element is pruned.find('Component/Engine')
                                and not any(key in element.attrib for key in ('BaseNodeGuid', 'NodeGuid'))):
                            pins[module][beautify.scoped(scope, guid)].add('embedded identity dependency')
            for tag in beautify.LINK_CONTAINERS:
                for item in workflow.findall(tag + '/Item'):
                    edge = beautify.endpoints(item)
                    if edge is None:
                        for guid in nodes:
                            pins[module][beautify.scoped(scope, guid)].add('unreadable dependency')
                        continue
                    known = edge[0] in nodes and edge[2] in nodes
                    source_info = beautify.port_info(effective[(module, scope, edge[0])], edge[1], 'Output') if edge[0] in nodes else None
                    target_info = beautify.port_info(effective[(module, scope, edge[2])], edge[3], 'Input') if edge[2] in nodes else None
                    native_binding = any(row['module'] == module and row['scope'] == scope and row['binding'] is item for row in native_references)
                    unsupported = tag == 'ServiceLinks' or not known or source_info is None or target_info is None
                    family_binding = any(row['module'] == module and row['scope'] == scope and row['link'] is item for row in family_bindings)
                    if native_binding or family_binding: unsupported = False
                    if not unsupported:
                        unsupported = not (native_binding or family_binding) and (source_info['kind'] not in KINDS or target_info['kind'] not in KINDS)
                    if unsupported:
                        for guid in (edge[0], edge[2]):
                            if guid in nodes:
                                cause = ('recognized common-start dependency' if tag == 'Links' and item.get('Guid') in start_links
                                         else 'recognized export-completion dependency' if tag=='Links' and item.get('Guid') in export_links
                                         else 'service, connection or unknown dependency')
                                pins[module][beautify.scoped(scope, guid)].add(cause)
    services = external_service_bindings(modules,effective,evidence)
    for binding in family_bindings:
        edge = binding['edge']
        services.append({'module': binding['module'], 'scope': binding['scope'], 'kind': 'local_catalog_family',
                         'target': edge[2], 'link': binding['id'], 'global_source': edge[0],
                         'source_port': edge[1], 'target_port': edge[3],
                         'link_sha256': hashlib.sha256(repr(beautify.normalized(binding['link'])).encode()).hexdigest()})
    for row in native_references:
        edge = beautify.endpoints(row['binding'])
        services.append({'module': row['module'], 'scope': row['scope'], 'kind': 'wired_carrier_reference',
                         'target': row['target'], 'link': row['binding'].get('Guid'),
                         'global_source': edge[0], 'source_port': edge[1], 'target_port': edge[3],
                         'link_sha256': hashlib.sha256(repr(beautify.normalized(row['binding'])).encode()).hexdigest()})
    for row in services:
        workflow=beautify.workflows(modules[row['module']])[row['scope']]
        nodes=beautify.node_map(workflow);guid=row['target'];safe=True
        supported={item['link'] for item in services if item['module']==row['module'] and item['scope']==row['scope'] and item['target']==guid}
        for tag in beautify.LINK_CONTAINERS:
            for link in workflow.findall(tag+'/Item'):
                edge=beautify.endpoints(link)
                if not edge or guid not in (edge[0],edge[2]):continue
                if tag=='ServiceLinks' and link.get('Guid') in supported:continue
                a=beautify.port_info(effective.get((row['module'],row['scope'],edge[0]),nodes.get(edge[0])),edge[1],'Output') if edge[0] in nodes else None
                b=beautify.port_info(effective.get((row['module'],row['scope'],edge[2]),nodes.get(edge[2])),edge[3],'Input') if edge[2] in nodes else None
                if tag!='Links' or a is None or b is None or a['kind'] not in KINDS or a['kind']!=b['kind']:safe=False
        if safe:pins[row['module']][beautify.scoped(row['scope'],guid)].discard('service, connection or unknown dependency')
    restore_dependency_guards(source, modules, pins, evidence, native_references, catalog_family_proof)
    native_receipts = [{'module': row['module'], 'scope': row['scope'], 'target': row['target'],
                        'consumer_guids': sorted({beautify.endpoints(link)[2] for link in row['outgoing']}),
                        'producer_module': row['producer_module'], 'producer_scope': row['producer_scope'],
                        'producer': row['producer'].get('Guid'), 'binding': row['binding'].get('Guid'),
                        'scoped_input_ports':[feed['port'] for feed in row['feeds'] if feed['basis']['kind']=='scoped_input']}
                       for row in native_references]
    return effective, pins, {'libraries': libraries, 'opaque_external_references': opaque, 'inherited_nodes': evidence, 'external_vendor_service_bindings':services, 'native_carrier_references': native_receipts}


def external_service_bindings(modules, effective, bindings):
    """Native source-only binding/context evidence, never an external API view."""
    fields = ('module','scope','kind','link','index','global_source','source_port','target','target_port','link_sha256','component_sha256','reference_metadata_sha256','local_payload_sha256')
    return [{**{key:row[key] for key in fields},'alias':row['vendor']} for row in bindings if row['valid'] and not row['context_reason'] and row.get('binding_kind')!='external-vendor-alias']


def catalog_local_data_endpoint(element, key):
    """A concrete native Links endpoint resolves ONLY in its actual workflow.

    This proves identity ownership, not schema/effective API or movement. All
    malformed/nonlocal/unknown fields retain the conservative catalog pin.
    """
    if key!='NodeGuid' or element.tag not in ('SourcePort','TargetPort'):return False
    link=element.getparent();links=link.getparent() if link is not None else None
    flow=links.getparent() if links is not None else None
    if (link is None or link.tag!='Item' or links is None or links.tag!='Links' or flow is None or flow.tag!='WorkFlow'
        or flow.getparent() is None or flow.getparent().tag not in ('Unit','ModelUnit')
        or len(flow.findall('Links'))!=1 or flow.find('Links') is not links
        or [child.tag for child in link]!=['SourcePort','TargetPort']
        or beautify.raw_inherited_context(element) or not dependencies.native_workflow_owner(flow)):return False
    import closed_context
    try:edge=closed_context.canonical_link(link)
    except ValueError:return False
    if not all(isinstance(value,str) and value for value in edge):return False
    ids=[item.get('Guid') for item in links.findall('Item')]
    if not all(ids) or len(ids)!=len({value.casefold() for value in ids}):return False
    if any(len(flow.findall(tag))>1 for tag in beautify.NODE_CONTAINERS):return False
    nodes=[node for tag in beautify.NODE_CONTAINERS for node in flow.findall(tag+'/Item')]
    ids=[node.get('Guid') for node in nodes]
    if not all(ids) or len(ids)!=len({value.casefold() for value in ids}):return False
    local={node.get('Guid'):node for node in nodes}
    for guid,port,direction in ((edge[0],edge[1],'Output'),(edge[2],edge[3],'Input')):
        node=local.get(guid)
        if node is None or beautify.raw_inherited_context(node) or len(node.findall(direction+'Ports'))!=1:return False
        ports=node.findall(direction+'Ports/Item');ids=[item.get('Guid') for item in ports]
        if (not all(ids) or len(ids)!=len({value.casefold() for value in ids})
            or len([item for item in ports if item.get('Guid')==port])!=1):return False
    return True


def restore_dependency_guards(source, modules, pins, evidence, native_references=(), catalog_family_proof=None):
    """Preserve owner protections except for explicitly supported changes.

    Target protections are rebuilt against scoped identity/Connection namespaces,
    then propagated to containing original ancestors.
    """
    _, data, _ = beautify.load(source)
    legacy, _ = beautify.pin_index(modules, data)
    family_fields = (catalog_family_proof or {}).get('allowed_identity_fields', set())
    family_views = (catalog_family_proof or {}).get('socket_views', {})
    proven = {(row['module'],row['node']) for row in evidence}
    proven.update((row['module'], beautify.scoped(row['scope'], row['target'])) for row in native_references)
    proven.update((module, beautify.scoped(scope, guid)) for module, scope, guid in family_views)
    native_engines = {row['engine'] for row in native_references}
    native_identities = {(row['module'], beautify.scoped(row['scope'], row['target'])) for row in native_references}
    rebuilt_reasons = {'referenced identity target','catalog, base or view target',
                       'external package identity dependency','contains pinned dependency'}
    for module, entries in legacy.items():
        for identity, reasons in entries.items():
            for reason in reasons:
                if reason == 'embedded identity dependency' and (module, identity) in native_identities: continue
                if reason == 'embedded identity dependency' and family_fields:
                    scope, _, guid = identity.rpartition('/')
                    node = beautify.node_map(beautify.workflows(modules[module])[scope]).get(guid)
                    contributors = []
                    pending = [node] if node is not None else []
                    while pending:
                        element = pending.pop()
                        if element.tag == 'ModelUnit': continue
                        pending.extend(element)
                        if element is not node:
                            contributors.extend((element, key) for key in ('GlobalNodeID', 'BaseNodeGuid', 'NodeGuid') if key in element.attrib)
                    if contributors and all(field in family_fields for field in contributors): continue
                if reason in rebuilt_reasons or reason == 'terminal activation must remain in original scope':
                    continue
                if reason == 'reference, derived component or control boundary' and (module,identity) in proven:
                    continue
                if reason == 'service or uncertain baseline link' and 'service, connection or unknown dependency' not in pins[module][identity]:
                    continue
                pins[module][identity].add(reason)
    identities = defaultdict(list)
    all_nodes = []
    connections = {}
    for module, root in modules.items():
        connections[module] = {}
        for scope,wf in beautify.workflows(root).items():
            unit = root if not scope else wf.getparent()
            # Nested Connection GUID/__baseGuid is not a universal GlobalNodeID.
            # Keep only explicit identities there; the unchanged original root
            # implicit binding remains a compatibility baseline, never move proof.
            connections[module][scope] = {node.get('GlobalNodeID') or (node.get('Guid') if not scope else None)
                                          for node in unit.findall('Connections/Nodes/Item')} - {None}
            for guid,node in beautify.node_map(wf).items():
                identity = beautify.scoped(scope,guid)
                all_nodes.append((module,scope,identity,node))
                for value in {guid,identity,node.get('GlobalNodeID')} - {None}:
                    identities[value].append((module,identity))
    def target(value, reason):
        for module,identity in identities.get(value,[]):
            pins[module][identity].add(reason)
    for module,scope,identity,node in all_nodes:
        engine = node.find('Component/Engine')
        reference = engine is not None and 'reference' in engine.get(XSI_TYPE,'').lower()
        pending = [node]
        while pending:
            element = pending.pop()
            if element.tag == 'ModelUnit':
                continue
            pending.extend(element)
            if not isinstance(element.tag,str):
                continue
            for key,value in element.attrib.items():
                if element in native_engines and key == 'GlobalNodeID' or (element, key) in family_fields: continue
                normalized = key.rsplit('}',1)[-1].lower()
                if normalized not in ('nodeguid','basenodeguid','globalnodeid','viewglobalnodeid'):
                    continue
                if element is node and normalized == 'globalnodeid':
                    continue
                # A reference Engine.GlobalNodeID can name a Connection in its
                # own ModelUnit/ancestor namespace, not a homonymous workflow node.
                connection_target = False
                if reference and normalized == 'globalnodeid':
                    location = scope
                    while True:
                        if value in connections[module].get(location,set()):
                            connection_target = True
                            break
                        if not location:
                            break
                        location = location.rpartition('/')[0]
                pins[module][identity].add('embedded scoped identity dependency')
                if not connection_target:
                    target(value,'resolved embedded identity target')
    for module,root in modules.items():
        pending = [child for unit, _ in dependencies.unit_scopes(root) for child in unit if child.tag != 'WorkFlow']
        while pending:
            element = pending.pop();pending.extend(element)
            for key,value in element.attrib.items():
                if key.rsplit('}',1)[-1].lower() in ('nodeguid','basenodeguid','globalnodeid','viewglobalnodeid'):
                    if (element, key) in family_fields:
                        link=element.getparent();container=link.getparent() if link is not None else None
                        data_endpoint=(key=='NodeGuid' and element.tag in ('SourcePort','TargetPort') and container is not None and container.tag=='Links' and container.getparent() is not None and container.getparent().tag=='WorkFlow')
                        if not data_endpoint or catalog_local_data_endpoint(element,key):continue
                    if element.tag == 'Vendor' and key.lower() == 'basenodeguid':
                        continue
                    if catalog_local_data_endpoint(element,key):continue
                    target(value,'catalog/model-view identity target')
    for filename,content in data.items():
        if not filename.endswith('.xml') or filename.endswith('/Unit.xml'):
            continue
        for element in beautify.parse_xml(content).iter():
            for key,value in element.attrib.items():
                if key.rsplit('}',1)[-1].lower() in ('nodeguid','basenodeguid','globalnodeid','viewglobalnodeid'):
                    target(value,'external XML identity target')
    dependencies.pin_vendor_bases(modules, pins)
    for module,entries in pins.items():
        for identity,reasons in list(entries.items()):
            if not reasons:
                continue
            scope = identity.rpartition('/')[0]
            while scope:
                entries[scope].add('contains pinned dependency')
                scope = scope.rpartition('/')[0]


def validate_scope_results(module, scope, ordinary, effective, destinations, groups):
    for path, group in groups.items():
        if not isinstance(group.get('results', []), list):
            raise ValueError('results must be a list')
        seen_results = set()
        for result in group.get('results', []):
            beautify.exact_keys(result, ['node', 'port', 'basis'], ['node', 'port', 'basis'])
            if any(not isinstance(result[key], str) or not result[key].strip() for key in ('node', 'port', 'basis')):
                raise ValueError('Result node/port/basis must be nonempty strings')
            guid = result['node'][len(scope) + 1:] if scope and result['node'].startswith(scope + '/') else result['node']
            if (beautify.scoped(scope, guid) != result['node'] or guid not in ordinary
                or destinations[guid][:len(path)] != path):
                raise ValueError('Result source must belong to the selected generated group')
            result_contracts.node_endpoint(effective[(module, scope, guid)], result['port'])
            identity = (result['node'], result['port'])
            if identity in seen_results:
                raise ValueError('Duplicate result endpoint in group')
            seen_results.add(identity)
    completion.validate(module,scope,ordinary,effective,destinations,groups)


def validate(source, plan, modules=None, *, _delivery_context=None):
    import same_module_relocation
    same_module_relocation.declarations(plan)
    export_completion.declarations(plan)
    if 'terminal_interface_policy' in plan:
        import terminal_interfaces
        terminal_interfaces.validate(plan,beautify.load(source)[2])
    beautify.exact_keys(plan, ['version', 'source_sha256', 'activation_policy', 'modules', 'element_budget', 'delivery_context','dependency_access_adjustments','root_policy','structure_goal','catalog_relocations','hierarchy_relocations','transport_unwraps','boundary_splits','carrier_projections','input_internalizations','source_restructures','reference_specializations','closed_context_unwraps','scope_input_projections','reference_output_forwardings','common_starts','export_completions','same_module_relocations','terminal_interface_policy','retained_table_references'],
                       ['version', 'source_sha256', 'activation_policy', 'modules'])
    goal = plan.get('structure_goal', 'module-roots')
    if goal not in ('module-roots', 'nested-only', 'independent-regions'):
        raise ValueError('structure_goal must be module-roots, nested-only or independent-regions')
    if goal == 'independent-regions' and ('root_policy' in plan or 'dependency_access_adjustments' in plan):
        raise ValueError('independent-regions preserves original root/access policy')
    if goal == 'nested-only' and 'root_policy' in plan:
        raise ValueError('root_policy contradicts nested-only')
    if goal == 'nested-only' and 'dependency_access_adjustments' in plan:
        raise ValueError('nested-only forbids dependency_access_adjustments')
    if 'root_policy' in plan and (type(plan['root_policy']) is not str or plan['root_policy'] != 'submodels-only'):
        raise ValueError('root_policy must be submodels-only')
    if type(plan['version']) is not int or plan['version'] != 2 or plan['activation_policy'] != POLICY:
        raise ValueError('Version 2 requires explicit preserve-original-declarations policy')
    if plan['source_sha256'] != beautify.file_hash(source):
        raise ValueError('Stale source_sha256')
    if 'delivery_context' in plan and (not isinstance(plan['delivery_context'], str) or not plan['delivery_context'].strip()):
        raise ValueError('delivery_context must name an explicit local directory')
    if _delivery_context is not None and plan.get('delivery_context') is not None and Path(plan['delivery_context']).resolve() != Path(_delivery_context).resolve():
        raise ValueError('HISTORICAL_DELIVERY_CONTEXT_MISMATCH')
    budget = plan.get('element_budget', 10)
    if goal == 'independent-regions' and type(budget) is int and budget > 10:
        raise ValueError('independent-regions requires new groups <=10 elements')
    if type(budget) is not int or not 2 <= budget <= 40:
        raise ValueError('element_budget must be 2..40')
    if modules is None:
        _, _, modules, _, _ = source_state(source,plan)
    transition_limits = _carrier_prestage_limits(source, plan, modules, budget)
    transition_limits.update(_input_prestage_limits(source, plan, modules, budget))
    transition_limits.update(_reference_prestage_limits(source, plan, modules, budget))
    transition_limits.update(_closed_prestage_limits(source, plan, modules, budget))
    transition_limits.update(_scope_input_prestage_limits(source, plan, modules, budget))
    import catalog_families
    family_rows = catalog_families.rows(plan)
    retained = []
    if 'retained_table_references' in plan:
        import retained_table_references
        retained_rows = retained_table_references.declarations(plan)
        if family_rows:
            raise ValueError('RETAINED_TABLE_REFERENCE_CATALOG_FAMILY_UNSUPPORTED')
        retained = retained_table_references.prove(retained_rows, beautify.load(source)[1], modules)
    retained_start_input_scopes = {key for key, row in common_start.declarations(plan).items() if row.get('retain_data_inputs')}
    effective, pins, evidence = ({}, defaultdict(lambda: defaultdict(set)), {}) if family_rows else resolve(
        source, modules, delivery_context=_delivery_context, _retained_table_references=retained, _retained_start_input_scopes=retained_start_input_scopes)
    if not isinstance(plan['modules'], list) or not plan['modules']:
        raise ValueError('Explicit module selection required')
    deferred_forwarding_checks = []
    edits = []
    seen_modules = set()
    for selection in plan['modules']:
        beautify.exact_keys(selection, ['id', 'scopes'], ['id', 'scopes'])
        module = selection['id']
        if not isinstance(module, str) or module not in modules or module in seen_modules:
            raise ValueError('Unknown/duplicate module')
        seen_modules.add(module)
        if not isinstance(selection['scopes'], list):
            raise ValueError('scopes must be a list')
        if goal == 'nested-only' and not selection['scopes']:
            raise ValueError('nested-only requires nonempty scopes')
        mappings = beautify.workflows(modules[module])
        seen_scopes = set()
        for spec in selection['scopes']:
            beautify.exact_keys(spec, ['id', 'members', 'groups', 'notes'], ['id', 'members', 'groups', 'notes'])
            scope = spec['id']
            if not isinstance(scope, str) or scope not in mappings or scope in seen_scopes:
                raise ValueError('Unknown/duplicate original scope')
            if goal == 'nested-only' and (not scope or any(scope.startswith(other + '/') or other.startswith(scope + '/') for other in seen_scopes)):
                raise ValueError('nested-only requires nonROOT scopes without ancestor overlap')
            seen_scopes.add(scope)
            workflow = mappings[scope]
            if beautify.raw_inherited_context(workflow):raise ValueError('Inherited delta workflow is raw inventory; only its intact original owner may move')
            ordinary = {node.get('Guid'): node for node in workflow.findall('Nodes/Item')}
            link_ids = [(tag, item.get('Guid')) for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag + '/Item')]
            if any(not guid for _, guid in link_ids) or len(link_ids) != len(set(link_ids)):
                raise ValueError('Missing/duplicate original link identity')
            destinations = {guid: () for guid in beautify.node_map(workflow)}
            groups = {}
            ids = set()
            members = set()
            def register(values, path):
                if not isinstance(values, list):
                    raise ValueError('members must be list')
                for identity in values:
                    if not isinstance(identity, str) or identity in members:
                        raise ValueError('Invalid/duplicate original member')
                    guid = identity[len(scope) + 1:] if scope and identity.startswith(scope + '/') else identity
                    if beautify.scoped(scope, guid) != identity or guid not in ordinary:
                        raise ValueError('Member outside immediate original scope')
                    members.add(identity)
                    destinations[guid] = path
            def walk(values, parent=()):
                if not isinstance(values, list) or len(parent) >= 16:
                    raise ValueError('Invalid/excessive group nesting')
                for group in values:
                    beautify.exact_keys(group, ['id', 'name', 'members', 'groups', 'results', 'completion', 'terminal_role'], ['id', 'name', 'members'])
                    identity = group['id']
                    if (not isinstance(identity, str) or not re.fullmatch('[a-z][a-z0-9_-]{0,63}', identity)
                        or identity in ids or not isinstance(group['name'], str) or not group['name'].strip()
                        or len(group['name']) > 256):
                        raise ValueError('Invalid group identity/name')
                    ids.add(identity)
                    if len(ids) > 512:
                        raise ValueError('Excessive group count')
                    path = parent + (identity,)
                    groups[path] = group
                    register(group['members'], path)
                    walk(group.get('groups', []), path)
                    children = len(group['members']) + len(group.get('groups', []))
                    if children == 0 or children == 1 and group.get('groups'):
                        raise ValueError('Empty or meaningless single-wrapper group')
                    if children > budget:
                        raise ValueError('Group exceeds configured screen element budget')
            register(spec['members'], ())
            walk(spec['groups'])
            export_proof=export_completion.prove(plan,module,scope,workflow,destinations,groups)
            if export_proof:
                for link in export_proof['moved'].values():
                    pins[module][beautify.scoped(scope,beautify.endpoints(link)[0])].discard('recognized export-completion dependency')
            start_proof = common_start.prove(plan, module, scope, workflow, destinations)
            if start_proof is not None:
                for link in start_proof['moved'].values():
                    target = beautify.endpoints(link)[2]
                    pins[module][beautify.scoped(scope, target)].discard('recognized common-start dependency')
            if goal == 'nested-only' and not groups and not any(row['module'] == module and row['id'].rpartition('/')[0] == scope for row in [*plan.get('boundary_splits', []), *plan.get('closed_context_unwraps', [])]) and not any(row['module'] == module and row['scope'] == scope for row in plan.get('scope_input_projections', [])):
                raise ValueError('nested-only requires actual groups; no-op scope rejected')
            expected_members = {beautify.scoped(scope, guid) for guid in ordinary}
            if members != expected_members:
                missing = sorted(expected_members - members)
                unexpected = sorted(members - expected_members)
                raise ValueError('Version 2 requires complete ordinary-node partition: '
                                 f'module={module!r}, scope={scope!r}, '
                                 f'missing_count={len(missing)}, missing={missing[:32]!r}, '
                                 f'unexpected_count={len(unexpected)}, unexpected={unexpected[:32]!r}; '
                                 'lists show at most 32 IDs each')
            if not family_rows: validate_scope_results(module, scope, ordinary, effective, destinations, groups)
            regional_limit = max(budget, len(ordinary)) if goal == 'independent-regions' else budget
            if len(spec['members']) + len(spec['groups']) > transition_limits.get((module, scope), regional_limit):
                if not plan.get('reference_output_forwardings'):
                    raise ValueError('Root view exceeds screen element budget')
                deferred_forwarding_checks.append((module, scope))
            sync_proof=same_module_relocation.prove(plan,module,scope,workflow,destinations,groups)
            for original in workflow.findall('Links/Item'):
                edge=beautify.endpoints(original)
                if edge and edge[1]==completion.GUID_SVC_SYNC_OUT and edge[3]==completion.GUID_SVC_SYNC_IN and any(destinations.get(guid,()) for guid in (edge[0],edge[2])) and original.get('Guid') not in sync_proof and not (start_proof and original.get('Guid') in start_proof['moved']) and not (export_proof and original.get('Guid') in export_proof['moved']):
                    raise ValueError('Original synchronization movement unsupported: module='+module+' scope='+scope+' link='+str(original.get('Guid'))+' nodes='+str((edge[0],edge[2]))+' groups='+str((destinations.get(edge[0],()),destinations.get(edge[2],()))))
            beautify.reject_contraction_cycles(workflow, destinations)
            notes = workflow.findall('Annotations/Item')
            if any(not note.get('Guid') for note in notes) or len({note.get('Guid') for note in notes}) != len(notes):
                raise ValueError('Missing/duplicate author note identity')
            note_ids = {beautify.scoped(scope, note.get('Guid')) for note in notes}
            homes = {}
            if not isinstance(spec['notes'], list):
                raise ValueError('notes must be list')
            for note in spec['notes']:
                beautify.exact_keys(note, ['id', 'group'], ['id', 'group'])
                if (not isinstance(note['id'],str) or note['id'] not in note_ids or note['id'] in homes or
                    note['group'] is not None and (not isinstance(note['group'],str) or note['group'] not in ids)):
                    raise ValueError('Unknown/duplicate note or note home')
                homes[note['id']] = next((path for path in groups if path[-1] == note['group']), ())
            if 'input_internalizations' in plan or 'reference_specializations' in plan or 'closed_context_unwraps' in plan or 'scope_input_projections' in plan:
                homes = {identity: () for identity in note_ids}
            if set(homes) != note_ids:
                raise ValueError('All author notes require exact homes')
            edits.append((module, scope, workflow, destinations, groups, homes))
    if set(export_completion.declarations(plan)) - {(edit[0],edit[1]) for edit in edits}:raise ValueError('EXPORT_COMPLETION_UNUSED_SCOPE')
    if set(common_start.declarations(plan)) - {(edit[0], edit[1]) for edit in edits}:
        raise ValueError('COMMON_START_UNUSED_SCOPE')
    if goal == 'independent-regions' and not any(edit[4] for edit in edits):
        raise ValueError('independent-regions requires actual groups')
    if retained:
        retained_table_references.verify_selection(retained, edits)
    family_proof = catalog_families.prove(source, plan, modules, edits)
    if family_rows:
        import reference_specialization
        for family in family_proof['families']:
            for node in (family['node'], *family['caller_nodes']):
                reference_specialization.restore_position(node, copy.deepcopy(node))
        effective, pins, evidence = resolve(source, modules, catalog_family_proof=family_proof, delivery_context=_delivery_context)
        for module, scope, wf, destinations, groups, _ in edits:
            validate_scope_results(module, scope, {n.get('Guid'): n for n in wf.findall('Nodes/Item')}, effective, destinations, groups)
        evidence['catalog_families'] = json.loads(json.dumps({**family_proof['report'],
            'api_evidence': catalog_api_evidence(plan['source_sha256'], family_proof)}))
    if not (plan.get('carrier_projections') or plan.get('input_internalizations') or plan.get('reference_specializations') or plan.get('closed_context_unwraps') or plan.get('scope_input_projections')) and (plan.get('root_policy') == 'submodels-only' or plan.get('structure_goal') == 'module-roots'):
        for module in seen_modules:
            root_edit = next((edit for edit in edits if edit[0] == module and edit[1] == ''), None)
            for node in modules[module].findall('WorkFlow/Nodes/Item'):
                guid = node.get('Guid')
                if root_edit is not None and root_edit[3][guid]:
                    continue
                if node.find('Component/Engine/ModelUnit/WorkFlow') is not None:
                    continue
                reasons = ', '.join(sorted(pins[module].get(guid, []))) or 'ordinary node retained in ROOT'
                if not plan.get('reference_output_forwardings'):
                    raise ValueError(f'submodels-only requires every ROOT ordinary node to be a submodel: {module}/{guid}; {reasons}')
                deferred_forwarding_checks.append((module, ''))
    import source_restructures
    for module,scope,workflow,destinations,_,_ in edits:
        local=[row for row in evidence.get('native_carrier_references',[]) if row['module']==module
               and row['producer_module']==module and row['scope']==scope and row['producer_scope']==scope]
        if local:
            # The native binding names a global identity. Quotient graphs use
            # the freshly proved actual producer's LOCAL node, without changing
            # the package binding or introducing a data operation.
            logical=copy.deepcopy(workflow)
            for row in local:
                binding=beautify.find_guid(logical,'ServiceLinks',row['binding'])
                if binding is None: raise ValueError('NATIVE_REFERENCE_LOGICAL_BINDING_MISSING')
                binding.find('SourcePort').set('NodeGuid',row['producer'])
            beautify.reject_contraction_cycles(logical,destinations)
    import external_references
    for (module,identity),reasons in external_references.internal_route_exemptions(edits,evidence['opaque_external_references']).items():
        pins[module][identity].difference_update(reasons)
    same_module_relocation.discharge(plan,edits,effective,pins)
    global_records=same_module_relocation.global_identities(plan,beautify.load(source)[1],modules,edits)
    same_module_relocation.discharge_globals(global_records,pins,modules)
    closed_calls=same_module_relocation.closed_calls(plan,edits,effective,evidence['opaque_external_references'],global_records,pins)
    for row in global_records:row['physical_path']=same_module_relocation.physical_path(plan,row['module'],row['scope'],row['destination'])
    source_proofs = source_restructures.prove(source, plan, modules, edits, {'identity_promotions': []})
    evidence['relocation_proof'] = structure_relocations.prove(source,plan,modules,edits,pins,source_restructures=source_proofs, catalog_families=family_proof, _delivery_context=_delivery_context)
    if source_proofs and evidence['relocation_proof']['identity_promotions']:
        raise ValueError('SOURCE_RESTRUCTURE_IDENTITY_PROMOTION_UNSUPPORTED')
    if source_proofs: evidence['source_restructures'] = source_proofs
    proof = reference_access.prove(plan,modules,edits,effective,pins,source_restructures=source_proofs)
    native_references=evidence.pop('native_carrier_references')
    import reference_forwarding
    forwardings = reference_forwarding.prove(plan, modules, edits)
    forwarding_transit = reference_forwarding.discharge(edits, forwardings, deferred_forwarding_checks)
    if forwardings:
        evidence['reference_forwarding_transit'] = forwarding_transit
        evidence['reference_output_forwardings'] = forwardings
        proof['reference_output_forwardings'] = forwardings
    proof['scoped_input_sources']=sorted({(row['producer_module'],row['producer_scope'],port)
                                         for row in native_references for port in row['scoped_input_ports']})
    retained_keys = {(row['module'], row['scope'], row['reference']) for row in retained}
    for row in native_references:
        if (row['module'], row['scope'], row['target']) in retained_keys:
            continue
        edit = next((edit for edit in edits if edit[0] == row['module'] and edit[1] == row['scope']), None)
        if edit is not None and any(edit[3].get(consumer, ()) != edit[3].get(row['target'], ()) for consumer in row['consumer_guids']):
            if not any(proof['module'] == row['module'] and proof['scope'] == row['scope'] and proof['reference'] == row['target'] for proof in forwardings):
                raise ValueError('CARRIER_REFERENCE_AND_CONSUMERS_MUST_SHARE_GROUP')
    if retained:
        proof['retained_table_references'] = retained
    proof['same_module_globals']=global_records
    proof['same_module_calls']=closed_calls
    proof['external_vendor_service_bindings'] = evidence['external_vendor_service_bindings']
    evidence['reference_proof'] = proof
    if plan.get('common_starts'):
        import run_manager
        implementation = run_manager.implementation_hash()
        evidence['common_starts'] = []
        for module,scope,workflow,destinations,_,_ in edits:
            start_proof = common_start.prove(plan,module,scope,workflow,destinations)
            if start_proof:
                evidence['common_starts'].append(common_start.describe(plan,module,scope,start_proof,destinations,pins[module],
                    implementation_sha256=implementation,plan_sha256=run_manager.contract_digest(plan)))
    return edits, effective, evidence


def group_guid(plan, module, scope, path):
    return new_guid(plan['source_sha256'], module, scope, 'v2-group', *path)


def group_global(plan, module, scope, path):
    return new_guid(plan['source_sha256'], module, scope, 'v2-global', *path)


def scope_key(plan, module, scope, path):
    return '/'.join((plan['source_sha256'], module, scope, 'v2', *path))


def external_service_allowed(path,tag,item,module,scope,expected_paths,proof):
    import same_module_relocation
    if same_module_relocation.global_service_allowed(proof.get('same_module_globals',[]),path,tag,item,module,scope):return True
    if tag!='ServiceLinks':return False
    matches=[row for row in proof.get('external_vendor_service_bindings',[]) if row['module']==module and row['scope']==scope and row['link']==item.get('Guid')]
    if not matches:return False
    if len(matches)!=1:raise ValueError('Ambiguous proved external BaseNode service')
    row=matches[0]
    if (path!=expected_paths.get(row['target'],()) or beautify.endpoints(item)!=(row['global_source'],row['source_port'],row['target'],row['target_port'])
        or hashlib.sha256(repr(beautify.normalized(item)).encode()).hexdigest()!=row['link_sha256']):
        raise ValueError('External BaseNode service placement/payload changed')
    return True


def _native_variable_literal_items(info, elements):
    """Project only literal defaults owned by the canonical UserVariables node.

    Defaults remain on the immutable producer. Identity-V receivers describe
    names/types only; a child-bearing arbitrary output is never a schema.
    """
    import boundary
    item = info['socket_item']; collection = item.getparent()
    component = collection.getparent(); owner = component.getparent()
    services = owner.getparent() if owner is not None else None
    workflow = services.getparent() if services is not None else None
    if (owner is None or info.get('guid') != boundary.GUID_VARS_USER_PORT
        or info['socket'].get(XSI_TYPE) != 'TBGVariablesOutputSocket'
        or services is None or services.tag != 'ServiceNodes' or workflow is None or workflow.tag != 'WorkFlow'
        or len(workflow.findall('ServiceNodes')) != 1
        or [row for tag in beautify.NODE_CONTAINERS for row in workflow.findall(tag+'/Item')
            if row.get('Guid','').casefold() == GUID_VARS_NODE] != [owner]):
        raise ValueError('Unsupported native variable literal owner')
    expected = build_variables_node('literal-recognition-only')
    if 'GlobalNodeID' in owner.attrib:
        if not owner.get('GlobalNodeID'):
            raise ValueError('Empty native variable global identity')
        expected.set('GlobalNodeID', owner.get('GlobalNodeID'))
    else:
        expected.attrib.pop('GlobalNodeID', None)
    positions = owner.findall('Position')
    if len(positions) > 1:
        raise ValueError('Ambiguous native variable position')
    for position in positions:
        if (set(position.attrib) - {'Left','Top','Width','Height'} or len(position)
            or (position.text or '').strip() or (position.tail or '').strip()):
            raise ValueError('Unsupported native variable position')
        expected.append(copy.deepcopy(position))
    boundary.adapt_native_service_template(expected, owner)
    inputs = owner.findall('ServiceInputPorts')
    if len(inputs) == 1 and not inputs[0].attrib and not len(inputs[0]):
        # Native root VariablesNode may have no synchronization input.
        expected.find('ServiceInputPorts')[:] = []
    actual = copy.deepcopy(owner)
    actual_elements = actual.find('Component/OutputSockets/Item[@Guid="' + boundary.GUID_VARS_USER_PORT + '"]/Socket/Variables/Elements')
    if actual_elements is None:
        raise ValueError('Missing native variable literal container')
    # Mask only the exact rows proved below, retaining their container, socket,
    # engine, canonical ports and the entire remaining native service shell.
    actual_elements[:] = []
    for value in (actual, expected):
        for element in value.iter():
            for field in ('text','tail'):
                text = getattr(element, field)
                if text is not None and not text.strip(' \t\r\n'):
                    setattr(element, field, None)
    if beautify.normalized(actual) != beautify.normalized(expected):
        raise ValueError('Unsupported native variable literal context')
    projected = copy.deepcopy(list(elements))
    for row in projected:
        dtype = row.get('DataType')
        fields = set(row.attrib)
        if dtype == 'dtInteger':
            fields.discard('DisplayName')
        if (row.tag != 'Item' or fields != {'Name','DataType','OriginType'}
            or row.get('OriginType') != 'iotCustom' or dtype not in ('dtString','dtBoolean','dtInteger')
            or len(row) != 1 or row[0].tag != 'Value'):
            raise ValueError('Unsupported native variable literal declaration')
        value = row[0]
        literal = value.get('Value')
        if (set(value.attrib) - {XSI_TYPE,'Value'} or len(value)
            or value.get(XSI_TYPE) != boundary.DEFAULT_VALUE_CONTAINER[dtype]
            or dtype == 'dtBoolean' and literal not in ('true','false')):
            raise ValueError('Unsupported native variable literal value')
        if dtype == 'dtInteger' and (
                literal is None or re.fullmatch(r'-?[0-9]{1,19}', literal) is None
                or not -(1 << 63) <= int(literal) < (1 << 63)):
            raise ValueError('Unsupported native variable literal value')
        row.remove(value)
    return projected


def _variable_transport_info(info):
    """Normalize an admitted concrete V descriptor, never grant node context."""
    if info is None or info['kind'] != 'V' or 'emitted_items' in info:
        return info
    socket = info['socket']
    payloads = socket.findall('Variables') if socket is not None else []
    if not payloads:
        # Only an exact native empty V marker retains the old default.
        # This classifies an admitted descriptor; caller context stays separate.
        import endpoint_contracts
        item = info.get('socket_item'); collection = item.getparent() if item is not None else None
        component = collection.getparent() if collection is not None else None
        owner = component.getparent() if component is not None else None
        if collection is None or collection.tag != 'OutputSockets' or owner is None:
            raise ValueError('Unsupported variable transport marker envelope')
        marker = endpoint_contracts.socket_contract(owner, info.get('guid'), 'Output', allow_marker=True)
        if not marker['marker'] or marker['kind'] != 'V' or marker['socket'] is not socket or marker['socket_item'] is not item:
            raise ValueError('Unsupported variable transport marker')
        return info
    if set(socket.attrib) - {XSI_TYPE,'Virgin'} or socket.get('Virgin') not in (None,'true','false'):
        raise ValueError('Unsupported variable transport socket attributes')
    item = info['socket_item']; collection = item.getparent() if item is not None else None
    if (item is None or len(item) != 1 or item[0] is not socket or not item.get('Guid') or collection is None
        or sum(row.get('Guid','').casefold() == item.get('Guid').casefold() for row in collection.findall('Item')) != 1
        or collection.getparent() is None or len(collection.getparent().findall(collection.tag)) != 1
        or len(payloads) != 1 or [child.tag for child in socket] not in (['Variables'],['Constraints','Variables'])):
        raise ValueError('Ambiguous variable transport descriptor')
    payload = payloads[0]
    if (set(payload.attrib) - {'SyncThroughVariables'} or payload.get('SyncThroughVariables') not in (None,'true','false')
        or len(payload) != 1 or payload[0].tag != 'Elements' or payload[0].attrib):
        raise ValueError('Unsupported variable transport payload')
    if len(socket) == 2 and (socket[0].attrib or len(socket[0])):
        raise ValueError('Unsupported variable transport constraints')
    for element in socket.iter():
        if (element.text or '').strip(' \t\r\n') or (element.tail or '').strip(' \t\r\n'):
            raise ValueError('Unsupported variable transport XML text')
    items = list(payload[0])
    if socket.get(XSI_TYPE) == 'TBGTuneVariablesSocket':
        import boundary
        items = boundary.project_variable_receiver_fields(items)
    elif any(len(row) for row in items):
        items = _native_variable_literal_items(info, payload[0])
    return {**info, 'emitted_items':result_contracts.emitted('V',items),
            'dynamic_variables':payload.get('SyncThroughVariables') == 'true'}


def _output_authority_claimed(workflow):
    """An absent authority differs from a damaged role in this exact scope."""
    import boundary
    for element in workflow.iter():
        if next((owner for owner in element.iterancestors() if owner.tag == 'WorkFlow'), None) is not workflow:
            continue
        if (element.tag == 'Item' and ((element.get('Guid') or '').casefold() == GUID_OUTPUT_NODE
            or any((element.get(field) or '').casefold() == boundary.VENDOR_OUTPUT_NODE for field in ('VendorGuid','OriginalVendorGuid')))
            or element.tag in ('Component','ModelComponent') and element.get(XSI_TYPE) == 'TBGModelOutputComponent'
            or element.tag in ('SourcePort','TargetPort') and (element.get('NodeGuid') or '').casefold() == GUID_OUTPUT_NODE):
            return True
    return False


def _boundary_source_info(workflow, effective, module, scope, guid, port, reference_proof=None, *, selected=False):
    """Read a proved InputNode marker's schema from its ACTUAL paired owner."""
    node=effective[(module,scope,guid)]
    retained = next((row for row in (reference_proof or {}).get('retained_table_references', [])
                     if (row['module'], row['scope'], row['reference']) == (module, scope, guid)), None)
    if retained is not None:
        return result_contracts.node_endpoint(effective[(module, '', retained['producer'])], port)
    forwarding = next((row for row in (reference_proof or {}).get('reference_output_forwardings', [])
                       if (row['module'], row['scope'], row['reference']) == (module, scope, guid)), None)
    if forwarding is not None:
        # The freshly proved native Ref mirrors this exact carrier output.
        # Its empty native socket marker is not an authoritative schema.
        producer = effective[(forwarding['producer_module'], '', forwarding['producer'])]
        return {**result_contracts.node_endpoint(producer, port), 'schema_verified': False}
    if guid == GUID_INPUT_NODE and (module,scope,port) in set(map(tuple,(reference_proof or {}).get('scoped_input_sources',[]))):
        import scope_input_projection as projection
        basis=projection.input_schema(workflow,port)
        if node is not basis['input_node']: raise ValueError('SCOPE_INPUT_BOUNDARY_SOURCE_IDENTITY')
        return _variable_transport_info(beautify.port_info(basis['owner'],port,'Input'))
    if selected:
        return _variable_transport_info(result_contracts.node_endpoint(node,port))
    # Concrete descriptors retain their former ordinary transport path. Only
    # markers choose strict existing authority or absent-authority transport.
    # Selected results above always require their actual output authority.
    engine=node.find('Component/Engine');inner=node.find('Component/Engine/ModelUnit/WorkFlow')
    if inner is not None and engine.get(XSI_TYPE) == 'TBGModelGenericComponentEngine':
        if (len(node.findall('Component/Engine')) != 1 or len(engine.findall('ModelUnit')) != 1
            or len(engine.find('ModelUnit').findall('WorkFlow')) != 1):
            raise ValueError('Unsupported native model transport context')
        facts=result_contracts.native_read(node,port,marker=True)
        if not facts['marker']:
            return _variable_transport_info(beautify.port_info(node,port,'Output'))
        if _output_authority_claimed(inner):
            return _variable_transport_info(result_contracts.node_endpoint(node,port))
        if facts['kind'] not in ('T','V'):
            raise ValueError('Native empty T/V transport marker required without output authority')
        return {**facts, 'guid':port, 'emitted_items':[], 'schema_verified':False,
                'schema_status':'transport-only-marker', 'stream_status':'transport-only-marker'}
    return _variable_transport_info(beautify.port_info(node,port,'Output'))


def transform(plan, module, scope, workflow, destinations, groups, homes, effective, reference_proof=None, geometry_context=None):
    import same_module_relocation
    same_module_relocation.prove(plan,module,scope,workflow,destinations,groups)
    nodes = beautify.node_map(workflow)
    export_proof=export_completion.prove(plan,module,scope,workflow,destinations,groups)
    export_deliveries,export_seams=export_completion.routes(plan,module,scope,export_proof,destinations) if export_proof else ({},{})
    start_proof = common_start.prove(plan, module, scope, workflow, destinations)
    selected_endpoints = {(row['node'].rpartition('/')[2],row['port']) for group in groups.values() for row in group.get('results',[])}
    dynamic_ports = defaultdict(set)
    containers = {}
    wrappers = {}
    ports_in = defaultdict(dict)
    ports_out = defaultdict(dict)
    for path, spec in groups.items():
        parts = [etree.Element(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')]
        wrapper = build_submodel_item(group_guid(plan, module, scope, path), group_global(plan, module, scope, path),
                                     spec['name'], [], [], *parts)
        wrappers[path] = wrapper
        containers[path] = wrapper.find('Component/Engine/ModelUnit/WorkFlow')
    views = {(): workflow, **containers}
    for path, wrapper in wrappers.items():
        beautify.ensure(views[path[:-1]], 'Nodes').append(wrapper)
    for guid, path in destinations.items():
        if path:
            node = nodes[guid]
            node.getparent().remove(node)
            beautify.ensure(views[path], 'Nodes').append(node)
    for note in list(workflow.findall('Annotations/Item')):
        path = homes[beautify.scoped(scope, note.get('Guid'))]
        if path:
            note.getparent().remove(note)
            beautify.ensure(views[path], 'Annotations').append(note)
    for record in (reference_proof or {}).get('moved_references',[]):
        if record['module'] != module or record['scope'] != scope:continue
        matches = [item for item in workflow.findall('ServiceLinks/Item') if item.get('Guid') == record['component_link']]
        if len(matches) != 1:raise ValueError('Classified component link missing')
        original = matches[0]
        original.getparent().remove(original)
        beautify.ensure(views[tuple(record['destination'])],'ServiceLinks').append(original)
    for record in (reference_proof or {}).get('external_vendor_service_bindings',[]):
        if record['module']!=module or record['scope']!=scope or not destinations.get(record['target'],()):continue
        matches=[item for item in workflow.findall('ServiceLinks/Item') if item.get('Guid')==record['link']]
        if len(matches)!=1:raise ValueError('Proved external BaseNode service missing')
        original=matches[0];original.getparent().remove(original)
        beautify.ensure(views[destinations[record['target']]],'ServiceLinks').append(original)
    for record in (reference_proof or {}).get('same_module_globals',[]):
        if (record['module'],record['scope'])!=(module,scope):continue
        for binding in record['bindings']:
            original=beautify.find_guid(workflow,'ServiceLinks',binding['link'])
            if original is None:raise ValueError('SAME_MODULE_GLOBAL_BINDING_MISSING')
            original.getparent().remove(original)
            beautify.ensure(views[record['destination']],'ServiceLinks').append(original)
    physical = set()
    def route_segment(path, source, source_port, target, target_port):
        identity = (path, source, source_port, target, target_port)
        if identity in physical:
            return
        physical.add(identity)
        guid = new_guid(plan['source_sha256'], module, scope, 'v2-segment', repr(identity))
        beautify.ensure(views[path], 'Links').append(beautify.link(guid, source, source_port, target, target_port))
    def port(path, direction, origin, info):
        collection = ports_in[path] if direction == 'in' else ports_out[path]
        structure = beautify.transport_structure(info)
        signature = (origin, info['kind'], repr([beautify.normalized(item) for item in structure]))
        if signature not in collection:
            guid = new_guid(plan['source_sha256'], module, scope, 'v2-port', direction, *path, repr(signature))
            collection[signature] = (guid, info['name'], info['kind'], structure)
        if info.get('dynamic_variables'):
            dynamic_ports[path,direction].add(collection[signature][0])
        return collection[signature][0]
    for original in list(workflow.findall('Links/Item')):
        edge = beautify.endpoints(original)
        if edge is None:
            continue
        sn, sp, tn, tp = edge
        source_path, target_path = destinations.get(sn, ()), destinations.get(tn, ())
        if not source_path and not target_path:
            continue
        original.getparent().remove(original)
        if original.get('Guid') in export_deliveries:
            path,item=export_deliveries[original.get('Guid')]
            beautify.ensure(views[path],'Links').append(copy.deepcopy(item))
            continue
        if start_proof and original.get('Guid') in start_proof['moved']:
            beautify.ensure(views[target_path], 'Links').append(original)
            continue
        if source_path == target_path:
            beautify.ensure(views[source_path], 'Links').append(original)
            continue
        info = _boundary_source_info(workflow,effective,module,scope,sn,sp,reference_proof,selected=(sn,sp) in selected_endpoints)
        if info is None or info['kind'] not in KINDS:
            raise ValueError('Unsupported boundary source')
        common = 0
        while common < min(len(source_path), len(target_path)) and source_path[common] == target_path[common]:
            common += 1
        current_node, current_port = sn, sp
        origin = (beautify.scoped(scope, sn), sp)
        for depth in range(len(source_path), common, -1):
            path = source_path[:depth]
            boundary_port = port(path, 'out', origin, info)
            route_segment(path, current_node, current_port, GUID_OUTPUT_NODE, boundary_port)
            current_node, current_port = wrappers[path].get('Guid'), boundary_port
        for depth in range(common + 1, len(target_path) + 1):
            path = target_path[:depth]
            boundary_port = port(path, 'in', origin, info)
            route_segment(path[:-1], current_node, current_port, wrappers[path].get('Guid'), boundary_port)
            current_node, current_port = GUID_INPUT_NODE, boundary_port
        # Every original Guid and opaque link field belongs to its unique final
        # delivery, including parallel originals sharing precisely the same ports.
        original.find('SourcePort').set('NodeGuid', current_node)
        original.find('SourcePort').set('PortGuid', current_port)
        beautify.ensure(views[target_path], 'Links').append(original)
    for selected_path, group in groups.items():
        for result in group.get('results', []):
            guid = result['node'].rpartition('/')[2]
            source_path = destinations[guid]
            info = result_contracts.node_endpoint(effective[(module, scope, guid)], result['port'])
            current_node, current_port = guid, result['port']
            for depth in range(len(source_path), len(selected_path) - 1, -1):
                path = source_path[:depth]
                boundary_port = port(path, 'out', (result['node'], result['port']), info)
                route_segment(path, current_node, current_port, GUID_OUTPUT_NODE, boundary_port)
                current_node, current_port = wrappers[path].get('Guid'), boundary_port
    for path,seam in export_seams.values():
        beautify.ensure(views[path],'Links').append(copy.deepcopy(seam))
    if start_proof:
        _, start_seams = common_start.routes(plan, module, scope, start_proof, destinations)
        for path, seam in start_seams.values():
            beautify.ensure(views[path], 'Links').append(seam)
    for row in completion.routes(plan,module,scope,destinations,groups):
        if any(item.get('Guid')==row['guid'] for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag+'/Item')):raise ValueError('Completion synthetic GUID collides with original delivery')
        beautify.ensure(views[row['path']],'Links').append(completion.link(row))
    for path, old in wrappers.items():
        wf = containers[path]
        incoming, outgoing = list(ports_in[path].values()), list(ports_out[path].values())
        services = beautify.ensure(wf, 'ServiceNodes')
        key = scope_key(plan, module, scope, path)
        services.append(build_input_node(incoming, key))
        services.append(build_output_node(outgoing, key, dynamic_variables=dynamic_ports[path,'out']))
        services.append(build_variables_node(key))
        replacement = build_submodel_item(old.get('Guid'), old.get('GlobalNodeID'), groups[path]['name'], incoming, outgoing,
                                         *[wf.find(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')],
                                         dynamic_variables=dynamic_ports[path,'in'])
        old.getparent().replace(old, replacement)
        wrappers[path] = replacement
        containers[path] = replacement.find('Component/Engine/ModelUnit/WorkFlow')
    for wf in [workflow, *containers.values()]:
        adaptive_layout(wf,context=geometry_context)


def footprint(node,context=None):
    geometry=layered_layout.node_geometry(node,context=context)
    return geometry['occupied'][2],geometry['occupied'][3]


def inspect(source, module=None, scope=None, offset=0, limit=100, details=False, inventory=False):
    result = beautify.inspect(source, module, scope, offset, limit, details, inventory)
    _, _, modules = beautify.load(source)
    effective, pins, evidence = resolve(source, modules)
    result['version'] = 2
    result['activation_policy'] = POLICY
    result['activation_equivalence'] = 'unverified'
    result['library_resolution'] = evidence
    reference_records,unsupported = reference_access.classify(modules,effective)
    preflight = []
    for record in reference_records:
        allowed = reference_access.exceptions(record,modules,effective,reference_records)
        blocked = {identity:sorted(pins[record['module']].get(identity,set()) - reasons) for identity,reasons in allowed.items()}
        blocked = {identity:reasons for identity,reasons in blocked.items() if reasons}
        adjustment = {'module':record['module'],'connection':record['connection'],'from':record['visibility'],
                      'to':'mvProtected','reference_owners':[record['owner']]} if record['visibility'] in (None,'mvPrivate') else None
        preflight.append({**record,'conditional_move_supported':not blocked and record['visibility'] in (None,'mvPrivate','mvProtected','mvPublic'),
                          'condition':'All Connection consumers share the owner final group; only new descendants; unchanged same-Unit ROOT target',
                          'remaining_protections':blocked,'required_access_adjustment':adjustment,
                          'requires_explicit_access_permission':False,
                          'requires_apply_flag':adjustment is not None,
                          'apply_flag':'--allow-dependency-access-change' if adjustment is not None else None,
                          'approval_policy':'single-approved-plan'})
    result['reference_dependencies'] = {'recognized':preflight,'unsupported':unsupported}
    for view in result['scopes']:
        if inventory:
            view['eligible_count'] = sum(not pins[view['module']].get(beautify.scoped(view['id'], guid))
                                         for guid in beautify.node_map(beautify.workflows(modules[view['module']])[view['id']]))
            continue
        for row in view['nodes']:
            row['pinned'] = sorted(pins[view['module']].get(row['id'], []))
            original = beautify.node_map(beautify.workflows(modules[view['module']])[view['id']])[row['guid']]
            row['container'] = original.getparent().tag
            row['role'] = 'service' if row['container'] == 'ServiceNodes' else 'ordinary'
            node = effective[(view['module'], view['id'], row['guid'])]
            for port in row['ports']:
                info = beautify.port_info(node, port['guid'], port['direction'].capitalize())
                if info is not None:
                    port['kind'] = info['kind']
        view['eligible_count'] = sum(not pins[view['module']].get(beautify.scoped(view['id'], guid))
                                     for guid in beautify.node_map(beautify.workflows(modules[view['module']])[view['id']]))
    result['quality_before'] = quality(source)
    return result


def adaptive_layout(workflow,context=None):
    layered_layout.arrange(workflow,context=context)


def payload(node, workflow=False):
    flat = beautify.position_element(node) is node
    clone = copy.deepcopy(node)
    if flat:
        clone.attrib.pop('Left', None); clone.attrib.pop('Top', None)
    for pos in clone.findall('Position'):
        pos.attrib.pop('Left', None)
        pos.attrib.pop('Top', None)
        if not pos.attrib and not len(pos) and not pos.text:
            clone.remove(pos)
    if workflow:
        inner = clone.find('Component/Engine/ModelUnit/WorkFlow')
        if inner is not None:
            inner.getparent().remove(inner)
    return beautify.normalized(clone)


def envelope_skeleton(root):
    clone = copy.deepcopy(root)
    wf = clone.find('WorkFlow')
    for container in (*beautify.NODE_CONTAINERS, *beautify.LINK_CONTAINERS, 'Annotations'):
        element = wf.find(container)
        if element is not None:
            for item in element.findall('Item'):
                element.remove(item)
    return beautify.normalized(clone)


def positions(workflow,context=None):
    return layered_layout.validate(workflow,context=context,regular=True)


def walk_identity_source(cursor,expected_source,*,infrastructure,aliases,nodes,incoming,old_links,source_info,expected_boundaries,used):
    """Contract exact native identity relays; no plan, API or schema inference."""
    seen = set()
    while (cursor[0], cursor[1]) in infrastructure:
        if cursor in seen or cursor not in aliases:
            raise ValueError('Broken/cyclic boundary projection')
        seen.add(cursor)
        identity = cursor
        target = aliases[cursor]
        target_info = beautify.port_info(nodes[(target[0], target[1])], target[2], 'Input')
        if source_info is None or target_info is None or source_info['kind'] != target_info['kind'] or source_info['name'] != target_info['name']:
            raise ValueError('Boundary kind/label conflict')
        if [beautify.normalized(item) for item in beautify.transport_structure(source_info)] != [beautify.normalized(item) for item in beautify.transport_structure(target_info,True)]:
            raise ValueError('Boundary structure changed')
        if source_info['kind'] == 'V' and 'emitted_items' in source_info:
            expected_sync = 'true' if source_info.get('dynamic_variables') or not source_info['emitted_items'] else None
            if target_info['socket'].find('Variables').get('SyncThroughVariables') != expected_sync:
                raise ValueError('Boundary variable stream changed')
        origin = expected_source
        if identity in expected_boundaries and expected_boundaries[identity] != origin:
            raise ValueError('Distinct source endpoints merged')
        expected_boundaries[identity] = origin
        predecessors = incoming[target]
        if len(predecessors) != 1:
            raise ValueError('Shared boundary has ambiguous/missing predecessor')
        parent_path, sn, sp, parent_tag, parent_guid = predecessors[0]
        if (parent_tag, parent_guid) in old_links:
            raise ValueError('Original delivery used as infrastructure')
        used.add((parent_path, parent_tag, parent_guid))
        cursor = (parent_path, sn, sp)
    if cursor != expected_source:
        raise ValueError('Logical original source changed')


def verify_scope(source_root, output_root, module, scope, destinations, groups, homes, plan, effective, reference_proof=None, geometry_context=None, *, _scope_inverse_sink=None, _descendant_inverses=()):
    reference_proof = reference_proof or {'moved_references':[],'access_adjustments':[]}
    source_wf = beautify.workflows(source_root)[scope]
    relocation_proof = reference_proof.get('relocation_proof', {'hierarchy': [], 'internal_scopes': []})
    output_wf = structure_relocations.workflows(output_root, module, relocation_proof).get(scope)
    if output_wf is None:
        raise ValueError('Original scope missing')
    originals = beautify.node_map(source_wf)
    selected_endpoints = {(row['node'].rpartition('/')[2],row['port']) for group in groups.values() for row in group.get('results',[])}
    generated = {group_guid(plan, module, scope, path): path for path in groups}
    expected_path = {guid: tuple(group_guid(plan, module, scope, path[:depth]) for depth in range(1, len(path) + 1))
                     for guid, path in destinations.items()}
    found = {}
    notes = {}
    nodes = {}
    aliases = {}
    infrastructure = set()
    links = []
    view_paths = {}
    def collect(wf, path=()):
        if path and any(isinstance(child.tag,str) and child.tag!='Item' for tag in beautify.LINK_CONTAINERS for child in wf.find(tag)):
            raise ValueError('Unexpected generated link-container child')
        view_paths[path] = wf
        positions(wf,context=geometry_context)
        for guid, node in beautify.node_map(wf).items():
            nodes[(path, guid)] = node
            if guid in generated:
                human_path = generated[guid]
                infrastructure.add((path, guid))
                boundary = copy.deepcopy(node)
                actual_scope = '/'.join(part for part in (scope, *path, guid) if part)
                if plan.get('structure_goal') == 'independent-regions' and (actual_scope.count('/') + 1 > 5
                        or len(node.findall('Component/Engine/ModelUnit/WorkFlow/Nodes/Item')) > 10
                        or max(len(node.findall('InputPorts/Item')),len(node.findall('OutputPorts/Item'))) > 4):
                    raise ValueError('INDEPENDENT_REGIONS_NEW_GROUP_CAP_UNMET')
                if (module, actual_scope) in relocation_proof['internal_scopes']:
                    if boundary.get('Visibility') != 'mvInternal': raise ValueError('Generated relocation ancestor access changed')
                    boundary.attrib.pop('Visibility')
                beautify.validate_boundary(boundary, groups[human_path]['name'], group_global(plan, module, scope, human_path),
                                           scope_key(plan, module, scope, human_path), preserve_dynamic_variables=True)
                for port in node.findall('InputPorts/Item'):
                    aliases[(path + (guid,), GUID_INPUT_NODE, port.get('Guid'))] = (path, guid, port.get('Guid'))
                for port in node.findall('OutputPorts/Item'):
                    aliases[(path, guid, port.get('Guid'))] = (path + (guid,), GUID_OUTPUT_NODE, port.get('Guid'))
                collect(node.find('Component/Engine/ModelUnit/WorkFlow'), path + (guid,))
            elif path and guid in beautify.SERVICE_IDS:
                infrastructure.add((path, guid))
            else:
                if guid in found:
                    raise ValueError('Duplicate original node')
                found[guid] = (path, node)
        for note in wf.findall('Annotations/Item'):
            if note.get('Guid') in notes:
                raise ValueError('Duplicate author note')
            notes[note.get('Guid')] = (path, note)
        for tag in beautify.LINK_CONTAINERS:
            links.extend((path, tag, item) for item in wf.findall(tag + '/Item'))
    collect(output_wf)
    old_skeleton = etree.Element('Unit')
    old_skeleton.append(copy.deepcopy(source_wf))
    new_skeleton = etree.Element('Unit')
    new_skeleton.append(copy.deepcopy(output_wf))
    if envelope_skeleton(old_skeleton) != envelope_skeleton(new_skeleton):
        raise ValueError('Selected workflow opaque metadata changed')
    if set(found) != set(originals) or len(infrastructure - {(path, guid) for path, guid in infrastructure if guid in beautify.SERVICE_IDS}) != len(groups):
        raise ValueError('Unexpected/missing original or generated nodes')
    for guid, node in originals.items():
        if found[guid][0] != expected_path[guid] or payload(node, plan.get('structure_goal') != 'nested-only') != payload(found[guid][1], plan.get('structure_goal') != 'nested-only'):
            raise ValueError('Original node payload/placement changed outside plan')
    originals_notes = {note.get('Guid'): note for note in source_wf.findall('Annotations/Item')}
    if set(notes) != set(originals_notes):
        raise ValueError('Author note set changed')
    for guid, original in originals_notes.items():
        human_path = homes[beautify.scoped(scope, guid)]
        expected = tuple(group_guid(plan, module, scope, human_path[:depth]) for depth in range(1, len(human_path) + 1))
        if notes[guid][0] != expected or payload(notes[guid][1]) != payload(original):
            raise ValueError('Author note metadata/content/home changed')
    import same_module_relocation
    sync_proof=same_module_relocation.prove(plan,module,scope,source_wf,destinations,groups)
    old_links = {(tag, item.get('Guid')): item for tag in beautify.LINK_CONTAINERS for item in source_wf.findall(tag + '/Item')}
    export_proof=export_completion.prove(plan,module,scope,source_wf,destinations,groups)
    start_proof = common_start.prove(plan, module, scope, source_wf, destinations)
    export_expected={}
    if export_proof:
        for path,item in [*export_completion.routes(plan,module,scope,export_proof,destinations)[0].values(),*export_completion.routes(plan,module,scope,export_proof,destinations)[1].values()]:
            physical=tuple(group_guid(plan,module,scope,path[:depth]) for depth in range(1,len(path)+1))
            export_expected[physical,'Links',item.get('Guid')]=item
    start_expected = {}
    if start_proof:
        start_deliveries, start_seams = common_start.routes(plan, module, scope, start_proof, destinations)
        for path, item in [*start_deliveries.values(), *start_seams.values()]:
            physical = tuple(group_guid(plan, module, scope, path[:depth]) for depth in range(1, len(path) + 1))
            start_expected[physical, 'Links', item.get('Guid')] = item
    completion_expected={}
    for row in completion.routes(plan,module,scope,destinations,groups):
        path=tuple(group_guid(plan,module,scope,row['path'][:depth]) for depth in range(1,len(row['path'])+1))
        completion_expected[path,'Links',row['guid']]=completion.link(row)
    actual = defaultdict(list)
    incoming = defaultdict(list)
    baseline_invalid = set()
    for tag in beautify.LINK_CONTAINERS:
        for old in source_wf.findall(tag + '/Item'):
            if not beautify.valid_endpoints(originals, beautify.endpoints(old), tag):
                baseline_invalid.add(((), tag, old.get('Guid'), beautify.endpoints(old)))
    for path, tag, item in links:
        edge = beautify.endpoints(item)
        if plan.get('common_starts') and tag == 'Links' and (tag, item.get('Guid')) not in old_links:
            common_start.canonical_link(item)
        actual[(tag, item.get('Guid'))].append((path, item))
        if len(actual[(tag, item.get('Guid'))]) > 1:
            raise ValueError('Duplicate physical link identity')
        local = {guid: node for (node_path, guid), node in nodes.items() if node_path == path}
        classified_service = reference_access.service_allowed(path,tag,item,module,scope,expected_path,{module:output_root},reference_proof) or external_service_allowed(path,tag,item,module,scope,expected_path,reference_proof)
        proved_sync=sync_proof.get(item.get('Guid')) if tag=='Links' else None
        call_delivery=tag=='Links' and any(row['module']==module and row['scope']==scope and item.get('Guid') in row['links']
                                              for row in (reference_proof or {}).get('same_module_calls',[]))
        if call_delivery:
            old=old_links.get((tag,item.get('Guid')))
            old_edge=beautify.endpoints(old) if old is not None else None
            if old_edge is None or edge is None or edge[2:]!=old_edge[2:] or path!=expected_path.get(old_edge[2],()):
                raise ValueError('SAME_MODULE_CALL_ACTUAL_TARGET_CHANGED')
            classified_service=True
        if proved_sync and path==same_module_relocation.physical_path(plan,module,scope,proved_sync[0]):classified_service=True
        proved_completion=completion_expected.get((path,tag,item.get('Guid')))
        if proved_completion is not None and beautify.normalized(item)!=beautify.normalized(proved_completion):raise ValueError('Completion link payload/endpoints changed')
        proved_start = start_expected.get((path, tag, item.get('Guid')))
        if proved_start is not None and beautify.normalized(item) != beautify.normalized(proved_start):
            raise ValueError('COMMON_START_ACTUAL_ROUTE_CHANGED')
        if not beautify.valid_endpoints(local, edge, tag) and (path, tag, item.get('Guid'), edge) not in baseline_invalid and not classified_service and proved_completion is None and proved_start is None and (path,tag,item.get('Guid')) not in export_expected:
            raise ValueError('New dangling endpoint')
        if edge:
            incoming[(path, edge[2], edge[3])].append((path, edge[0], edge[1], tag, item.get('Guid')))
    same_module_relocation.verify_actual(plan,module,scope,source_wf,destinations,groups,actual)
    used = set()
    if export_proof:
        used.update(export_completion.verify_routes(plan,module,scope,export_proof,destinations,actual))
    if start_proof:
        used.update(common_start.verify_routes(plan, module, scope, start_proof, destinations, actual))
    expected_boundaries = {}
    def walk_source(cursor, source, source_port):
        source_info = (_boundary_source_info(source_wf,effective,module,scope,source,source_port,reference_proof,selected=(source,source_port) in selected_endpoints)
                       if (cursor[0],cursor[1]) in infrastructure and source in originals else None)
        walk_identity_source(cursor,(expected_path.get(source,()),source,source_port),infrastructure=infrastructure,aliases=aliases,
                             nodes=nodes,incoming=incoming,old_links=old_links,source_info=source_info,
                             expected_boundaries=expected_boundaries,used=used)
    for (tag, guid), original in old_links.items():
        if len(actual[(tag, guid)]) != 1:
            raise ValueError('Original delivery missing or duplicated')
        path, delivery = actual[(tag, guid)][0]
        old_edge, new_edge = beautify.endpoints(original), beautify.endpoints(delivery)
        used.add((path, tag, guid))
        if export_proof and guid in export_proof['links'] and tag=='Links':
            continue
        if start_proof and guid in start_proof['moved'] and tag == 'Links':
            continue
        if old_edge is None or tag == 'ServiceLinks':
            classified_service = reference_access.service_allowed(path,tag,delivery,module,scope,expected_path,{module:output_root},reference_proof) or external_service_allowed(path,tag,delivery,module,scope,expected_path,reference_proof)
            if path and not classified_service or beautify.normalized(original) != beautify.normalized(delivery):
                raise ValueError('Opaque/service dependency changed')
            continue
        if path != expected_path.get(old_edge[2], ()) or new_edge[2:] != old_edge[2:]:
            raise ValueError('Original final target changed')
        old_copy, new_copy = copy.deepcopy(original), copy.deepcopy(delivery)
        for item in (old_copy, new_copy):
            item.find('SourcePort').set('NodeGuid', '')
            item.find('SourcePort').set('PortGuid', '')
        if beautify.normalized(old_copy) != beautify.normalized(new_copy):
            raise ValueError('Original delivery opaque metadata changed')
        cursor = (path, new_edge[0], new_edge[1])
        walk_source(cursor, old_edge[0], old_edge[1])
    result_exposures = []
    for path, group in groups.items():
        generated_path = tuple(group_guid(plan, module, scope, path[:depth]) for depth in range(1, len(path) + 1))
        for result in group.get('results', []):
            source = result['node'].rpartition('/')[2]
            info = result_contracts.node_endpoint(effective[(module, scope, source)], result['port'])
            signature = ((result['node'], result['port']), info['kind'],
                         repr([beautify.normalized(item) for item in beautify.transport_structure(info)]))
            port_guid = new_guid(plan['source_sha256'], module, scope, 'v2-port', 'out', *path, repr(signature))
            cursor = (generated_path[:-1], generated_path[-1], port_guid)
            walk_source(cursor, source, result['port'])
            actual_info = result_contracts.node_endpoint(nodes[cursor[0],cursor[1]],port_guid)
            if actual_info['kind'] != info['kind'] or actual_info['schema_sha256'] != info['schema_sha256']:
                raise ValueError('Actual result metadata changed')
            result_exposures.append({'module': module, 'scope': scope, 'group': '/'.join(path),
                                     'source': {'node': result['node'], 'port': result['port']}, 'basis': result['basis'],
                                     'kind': actual_info['kind'], **result_contracts.evidence(actual_info),
                                     'new_output': {'node': generated_path[-1], 'port': port_guid,
                                                    'scope': '/'.join(part for part in (scope, *generated_path[:-1]) if part)}})
    for (path,tag,guid),expected in completion_expected.items():
        matches=actual[tag,guid]
        if len(matches)!=1 or matches[0][0]!=path or beautify.normalized(matches[0][1])!=beautify.normalized(expected):raise ValueError('Completion synthetic link missing or misplaced')
        if (tag,guid) in old_links:raise ValueError('Original delivery reused as completion infrastructure')
        used.add((path,tag,guid))
    projected_links={(path,tag,item.get('Guid')):beautify.normalized(item) for path,tag,item in links}
    for key,expected in completion_expected.items():
        if projected_links.pop(key)!=beautify.normalized(expected):raise ValueError('Completion inverse payload mismatch')
    completion_exposures=[]
    contributors=completion.validate(module,scope,{guid:node for guid,node in originals.items() if node.getparent().tag=='Nodes'},effective,destinations,groups)
    for path,group in groups.items():
        for row in group.get('completion',[]):
            completion_exposures.append({'module':module,'scope':scope,'group':'/'.join(path),'source':{'node':row['node'],'port':row['port']},'basis':row['basis'],
                                        'new_output':{'node':group_guid(plan,module,scope,path),'port':completion.GUID_SVC_SYNC_OUT,
                                                      'scope':'/'.join(part for part in (scope,*(group_guid(plan,module,scope,path[:depth]) for depth in range(1,len(path)))) if part)},
                                        'aggregate_contributors':[beautify.scoped(scope,guid) for guid in sorted(contributors[path])]})
    if used != {(path, tag, item.get('Guid')) for path, tag, item in links}:
        raise ValueError('Unexpected unused links')
    # The same original source may have only one port per boundary direction.
    reverse = defaultdict(list)
    for identity, origin in expected_boundaries.items():
        reverse[(identity[0], identity[1], origin)].append(identity[2])
    if set(expected_boundaries) != set(aliases):
        raise ValueError('Unused extra boundary ports')
    if any(len(set(ports)) != 1 for ports in reverse.values()):
        raise ValueError('Duplicate shared-source boundary ports')
    if _scope_inverse_sink is not None:
        restored=copy.deepcopy(output_wf)
        for tag in ('Nodes','ServiceNodes','Links','ServiceLinks','Annotations'):
            container=restored.find(tag)
            for item in list(container):
                if item.tag=='Item':container.remove(item)
            for original in source_wf.findall(tag+'/Item'):
                guid=original.get('Guid')
                if tag in ('Nodes','ServiceNodes'):actual_item=found[guid][1]
                elif tag=='Annotations':actual_item=notes[guid][1]
                else:actual_item=actual[tag,guid][0][1]
                item=copy.deepcopy(actual_item)
                if tag in ('Nodes','ServiceNodes','Annotations'):
                    original_position=beautify.position_element(original)
                    actual_position=item if beautify.position_element(actual_item) is actual_item else beautify.position_element(item)
                    if original_position is None:
                        if actual_position is not None:item.remove(actual_position)
                    else:
                        if actual_position is None:
                            actual_position=etree.SubElement(item,'Position')
                        for name in ('Left','Top'):
                            if name in original_position.attrib:actual_position.set(name,original_position.get(name))
                            else:actual_position.attrib.pop(name,None)
                else:
                    edge=beautify.endpoints(original)
                    if edge is not None and tag!='ServiceLinks':
                        item.find('SourcePort').set('NodeGuid',edge[0]);item.find('SourcePort').set('PortGuid',edge[1])
                if item.tail!=original.tail:
                    if (item.tail or '').strip() or (original.tail or '').strip():raise ValueError('Actual inverse meaningful tail changed')
                    item.tail=original.tail
                container.append(item)
            actual_items={item.get('Guid'):item for item in container if item.tag=='Item'}
            opaque=iter(item for item in container if item.tag!='Item')
            container[:]=[actual_items[item.get('Guid')] if item.tag=='Item' else next(opaque) for item in source_wf.find(tag)]
        # A selected descendant has independently passed the same actual inverse
        # proof. Compose that actual reconstruction before authenticating its
        # retained owner; never substitute original computational payload.
        container=etree.Element('Unit');container.append(restored)
        for child_module,child_scope,child_workflow in sorted(_descendant_inverses,key=lambda r:r[1].count('/')):
            if child_module!=module or child_scope==scope or scope and not child_scope.startswith(scope+'/'):continue
            relative=child_scope[len(scope)+1:] if scope else child_scope
            current=beautify.workflows(container).get(relative)
            if current is None:raise ValueError('Actual descendant inverse owner missing')
            current.getparent().replace(current,copy.deepcopy(child_workflow))
        if beautify.normalized(restored)!=beautify.normalized(source_wf):raise ValueError('Actual scope inverse differs from authenticated source')
        _scope_inverse_sink.append((module,scope,restored))
    return len(originals), len(old_links), len(notes), result_exposures, completion_exposures



def _carrier_prestage_plan(plan):
    if not isinstance(plan.get('modules'), list) or not all(isinstance(module, dict)
            and isinstance(module.get('scopes'), list) and all(isinstance(scope, dict) for scope in module['scopes'])
            for module in plan['modules']):
        raise ValueError('CARRIER_EXPLICIT_MODULE_SCOPES_REQUIRED')
    if 'source_restructures' in plan or any(plan.get(key) for key in ('boundary_splits', 'transport_unwraps', 'catalog_relocations', 'hierarchy_relocations', 'dependency_access_adjustments', 'input_internalizations', 'reference_specializations', 'closed_context_unwraps', 'scope_input_projections')):
        raise ValueError('CARRIER_PRESTAGE_COMPOSITION_UNSUPPORTED')
    if plan.get('structure_goal', 'module-roots') != 'module-roots':
        raise ValueError('CARRIER_ROOT_PRESTAGE_REQUIRED')
    return {'operation': 'carrier_projection', 'source_sha256': plan['source_sha256'], 'carrier_projections': plan['carrier_projections']}


def _carrier_prestage_scopes(plan, proofs):
    selected = {}
    for module in plan['modules']:
        for scope in module['scopes']:
            if not isinstance(module.get('id'), str) or not isinstance(scope.get('id'), str):
                raise ValueError('CARRIER_EXPLICIT_MODULE_SCOPES_REQUIRED')
            key = (module['id'], scope['id'])
            if key in selected or scope.get('groups') != []:
                raise ValueError('CARRIER_EXACT_AFFECTED_SCOPES_WITHOUT_GROUPING_REQUIRED')
            selected[key] = scope
    affected = {(proof['module'], scope) for proof in proofs
                for scope in {proof['scope'], *(route['scope'] for route in proof['routes'])}}
    if set(selected) != affected:
        raise ValueError('CARRIER_EXACT_AFFECTED_SCOPES_WITHOUT_GROUPING_REQUIRED')
    return selected


def _carrier_prestage_limits(source, plan, modules, budget):
    """Private allowance for one exact proved infrastructure transition only.

    No plan-supplied count/flag authorizes this. Final quality still counts every
    ordinary node against the unchanged goal. Supplied in-memory modules must
    pass the fresh source-bound actual inverse before any allowance is granted.
    """
    if 'carrier_projections' not in plan:
        return {}
    import carrier_projection
    state = carrier_projection.validate(source, _carrier_prestage_plan(plan))
    selected = _carrier_prestage_scopes(plan, state['proofs'])
    carrier_projection.verify_inverse(state, modules)
    expected = {key: {node.get('Guid') for node in beautify.workflows(state['roots'][key[0]])[key[1]].findall('Nodes/Item')}
                for key in selected}
    for proof in state['proofs']:
        for ref in proof['references']:
            expected[proof['module'], ref['scope']].remove(ref['node'].get('Guid'))
        expected[proof['module'], proof['scope']].update(group['guid'] for group in proof['groups'])
        for ref in proof['new_refs']:
            expected[proof['module'], ref['scope']].add(ref['node'].get('Guid'))
    limits = {}
    for key, guids in expected.items():
        flow = beautify.workflows(modules[key[0]]).get(key[1])
        actual = [] if flow is None else [node.get('Guid') for node in flow.findall('Nodes/Item')]
        if set(actual) != guids or len(actual) != len(guids) or not all(actual):
            raise ValueError('CARRIER_EXACT_TRANSITION_NODE_SET_REQUIRED')
        limits[key] = max(budget, len(guids))
    return limits


def _input_prestage_plan(plan):
    if any(key in plan for key in ('carrier_projections', 'boundary_splits', 'transport_unwraps',
                                   'catalog_relocations', 'hierarchy_relocations', 'dependency_access_adjustments', 'source_restructures', 'reference_specializations', 'closed_context_unwraps', 'scope_input_projections')):
        raise ValueError('INTERNAL_INPUT_PRESTAGE_COMPOSITION_UNSUPPORTED')
    if plan.get('structure_goal', 'module-roots') != 'module-roots':
        raise ValueError('INTERNAL_INPUT_ROOT_PRESTAGE_REQUIRED')
    return {'operation': 'input_internalization', 'source_sha256': plan['source_sha256'],
            'input_internalizations': plan['input_internalizations']}


def _input_prestage_scopes(plan, proofs):
    selected = {}
    if not isinstance(plan.get('modules'), list):
        raise ValueError('INTERNAL_INPUT_EXPLICIT_SCOPES_REQUIRED')
    for module in plan['modules']:
        if not isinstance(module, dict) or not isinstance(module.get('scopes'), list):
            raise ValueError('INTERNAL_INPUT_EXPLICIT_SCOPES_REQUIRED')
        for scope in module['scopes']:
            if not isinstance(scope, dict) or not isinstance(module.get('id'), str) or not isinstance(scope.get('id'), str):
                raise ValueError('INTERNAL_INPUT_EXPLICIT_SCOPES_REQUIRED')
            key = (module['id'], scope['id'])
            if key in selected or scope.get('groups') != [] or scope.get('notes') != []:
                raise ValueError('INTERNAL_INPUT_EXACT_AFFECTED_SCOPES_WITHOUT_GROUPING_REQUIRED')
            selected[key] = scope
    affected = {(proof['module'], scope) for proof in proofs for scope in (proof['scope'], proof['consumer'])}
    if set(selected) != affected:
        raise ValueError('INTERNAL_INPUT_EXACT_AFFECTED_SCOPES_WITHOUT_GROUPING_REQUIRED')
    return selected


def _input_prestage_limits(source, plan, modules, budget):
    if 'input_internalizations' not in plan: return {}
    import input_internalization as internal
    state = internal.validate(source, _input_prestage_plan(plan))
    selected = _input_prestage_scopes(plan, state['proofs'])
    internal.verify_inverse(state, modules)
    expected = {key: {node.get('Guid') for node in beautify.workflows(state['roots'][key[0]])[key[1]].findall('Nodes/Item')}
                for key in selected}
    for proof in state['proofs']:
        for row in proof['references']:
            guid = row['node'].get('Guid')
            expected[proof['module'], proof['scope']].remove(guid)
            expected[proof['module'], proof['consumer']].add(guid)
        for row in proof['generated']:
            expected[proof['module'], proof['scope']].add(row['ids']['carrier'])
            expected[proof['module'], proof['consumer']].add(row['ids']['reference'])
    limits = {}
    for key, guids in expected.items():
        flow = beautify.workflows(modules[key[0]]).get(key[1])
        actual = [] if flow is None else [node.get('Guid') for node in flow.findall('Nodes/Item')]
        if set(actual) != guids or len(actual) != len(guids) or not all(actual):
            raise ValueError('INTERNAL_INPUT_EXACT_TRANSITION_NODE_SET_REQUIRED')
        limits[key] = max(budget, len(guids))
    return limits


def _reference_prestage_plan(plan):
    if any(key in plan for key in ('carrier_projections', 'input_internalizations', 'boundary_splits', 'transport_unwraps',
                                   'source_restructures', 'catalog_relocations', 'hierarchy_relocations', 'dependency_access_adjustments', 'closed_context_unwraps', 'scope_input_projections')):
        raise ValueError('REFERENCE_SPECIALIZATION_PRESTAGE_COMPOSITION_UNSUPPORTED')
    return {'operation': 'reference_specialization', 'source_sha256': plan['source_sha256'],
            'reference_specializations': plan['reference_specializations']}


def _reference_prestage_scopes(plan, proofs):
    selected = {}
    if not isinstance(plan.get('modules'), list): raise ValueError('REFERENCE_SPECIALIZATION_EXPLICIT_SCOPES_REQUIRED')
    for module in plan['modules']:
        if not isinstance(module, dict) or not isinstance(module.get('scopes'), list):
            raise ValueError('REFERENCE_SPECIALIZATION_EXPLICIT_SCOPES_REQUIRED')
        for scope in module['scopes']:
            if not isinstance(scope, dict): raise ValueError('REFERENCE_SPECIALIZATION_EXPLICIT_SCOPES_REQUIRED')
            if not isinstance(module.get('id'), str) or not isinstance(scope.get('id'), str):
                raise ValueError('REFERENCE_SPECIALIZATION_EXPLICIT_SCOPES_REQUIRED')
            key = module.get('id'), scope.get('id')
            if key in selected or scope.get('groups') != [] or scope.get('notes') != []:
                raise ValueError('REFERENCE_SPECIALIZATION_EXACT_AFFECTED_SCOPES_REQUIRED')
            selected[key] = scope
    if set(selected) != {(proof['module'], proof['scope']) for proof in proofs}:
        raise ValueError('REFERENCE_SPECIALIZATION_EXACT_AFFECTED_SCOPES_REQUIRED')
    return selected


def _reference_prestage_limits(source, plan, modules, budget):
    if 'reference_specializations' not in plan: return {}
    import reference_specialization as specialization
    import source_restructures
    state = specialization.validate(source, _reference_prestage_plan(plan))
    selected = _reference_prestage_scopes(plan, state['proofs'])
    source_restructures.prove_inverse_context(source, state['roots'], set(selected))
    specialization.verify_inverse(state, modules)
    expected = {key: {node.get('Guid') for node in beautify.workflows(state['roots'][key[0]])[key[1]].findall('Nodes/Item')} for key in selected}
    for proof in state['proofs']:
        expected[proof['module'], proof['scope']].update(group['node'].get('Guid') for group in proof['distribution'] if group['generated'])
    limits = {}
    for key, guids in expected.items():
        flow = beautify.workflows(modules[key[0]]).get(key[1])
        actual = [] if flow is None else [node.get('Guid') for node in flow.findall('Nodes/Item')]
        if set(actual) != guids or len(actual) != len(guids): raise ValueError('REFERENCE_SPECIALIZATION_EXACT_TRANSITION_NODE_SET_REQUIRED')
        limits[key] = max(budget, len(guids))
    return limits


def _closed_prestage_plan(plan):
    if any(key in plan for key in ('carrier_projections', 'input_internalizations', 'reference_specializations',
            'boundary_splits', 'transport_unwraps', 'source_restructures', 'catalog_relocations',
            'hierarchy_relocations', 'dependency_access_adjustments', 'scope_input_projections')):
        raise ValueError('CLOSED_CONTEXT_PRESTAGE_COMPOSITION_UNSUPPORTED')
    return {'operation': 'closed_context_unwrap', 'source_sha256': plan['source_sha256'],
            'closed_context_unwraps': plan['closed_context_unwraps']}


def _closed_prestage_scopes(plan, proofs):
    selected = {}
    if not isinstance(plan.get('modules'), list): raise ValueError('CLOSED_CONTEXT_EXPLICIT_SCOPES_REQUIRED')
    for module in plan['modules']:
        if not isinstance(module, dict) or not isinstance(module.get('scopes'), list):
            raise ValueError('CLOSED_CONTEXT_EXPLICIT_SCOPES_REQUIRED')
        for scope in module['scopes']:
            if not isinstance(scope, dict) or not isinstance(module.get('id'), str) or not isinstance(scope.get('id'), str):
                raise ValueError('CLOSED_CONTEXT_EXPLICIT_SCOPES_REQUIRED')
            key = module['id'], scope['id']
            if key in selected or scope.get('groups') != [] or scope.get('notes') != []:
                raise ValueError('CLOSED_CONTEXT_EXACT_AFFECTED_SCOPES_REQUIRED')
            selected[key] = scope
    if set(selected) != {(proof['module'], proof['scope']) for proof in proofs}:
        raise ValueError('CLOSED_CONTEXT_EXACT_AFFECTED_SCOPES_REQUIRED')
    return selected


def _closed_actual_inverse(state, actual_roots):
    """Restore only selected parent/direct lifted XY, then prove full actual XML."""
    import closed_context as closed
    import reference_specialization as specialization
    restored = {module: closed.clone_document(root) for module, root in actual_roots.items()}
    for proof in state['proofs']:
        module, scope = proof['module'], proof['scope']
        parent = beautify.workflows(restored[module]).get(scope)
        if parent is None: raise ValueError('CLOSED_CONTEXT_ACTUAL_PARENT_MISSING')
        original = beautify.workflows(state['roots'][module])[scope]
        for tag in ('Nodes', 'ServiceNodes', 'Annotations'):
            for old in original.findall(tag + '/Item'):
                if tag == 'Nodes' and any(row['module'] == module and row['scope'] == scope
                        and old.get('Guid') == row['guid'] for row in state['proofs']): continue
                current = specialization.one(parent, tag, old.get('Guid'))
                specialization.restore_position(old, current)
        for old in proof['moving']['Nodes/Item']:
            specialization.restore_position(old, specialization.one(parent, 'Nodes', old.get('Guid')))
    closed.verify_inverse(state, restored)
    return restored


def _closed_prestage_limits(source, plan, modules, budget):
    if 'closed_context_unwraps' not in plan: return {}
    import closed_context as closed
    state = closed.validate(source, _closed_prestage_plan(plan))
    selected = _closed_prestage_scopes(plan, state['proofs'])
    closed.public_context(state)
    _closed_actual_inverse(state, modules)
    expected = {key: {n.get('Guid') for n in beautify.workflows(state['roots'][key[0]])[key[1]].findall('Nodes/Item')} for key in selected}
    for proof in state['proofs']:
        expected[proof['module'], proof['scope']].remove(proof['guid'])
        expected[proof['module'], proof['scope']].update(n.get('Guid') for n in proof['moving']['Nodes/Item'])
    limits = {}
    for key, guids in expected.items():
        actual = [n.get('Guid') for n in beautify.workflows(modules[key[0]])[key[1]].findall('Nodes/Item')]
        if set(actual) != guids or len(actual) != len(guids): raise ValueError('CLOSED_CONTEXT_EXACT_TRANSITION_NODE_SET_REQUIRED')
        limits[key] = max(budget, len(guids))
    return limits


def _scope_input_prestage_plan(plan):
    if any(key in plan for key in ('carrier_projections','input_internalizations','reference_specializations',
            'closed_context_unwraps','boundary_splits','transport_unwraps','source_restructures',
            'catalog_relocations','hierarchy_relocations','dependency_access_adjustments')):
        raise ValueError('SCOPE_INPUT_PROJECTION_PRESTAGE_COMPOSITION_UNSUPPORTED')
    return {'operation':'scope_input_projection','source_sha256':plan['source_sha256'],
            'scope_input_projections':plan['scope_input_projections']}


def _scope_input_prestage_scopes(plan, proofs):
    import scope_input_projection as projection
    selected = {}
    projection.require(isinstance(plan.get('modules'),list), 'EXPLICIT_SCOPES_REQUIRED')
    for module in plan['modules']:
        projection.require(isinstance(module,dict) and isinstance(module.get('id'),str) and isinstance(module.get('scopes'),list), 'EXPLICIT_SCOPES_REQUIRED')
        for scope in module['scopes']:
            projection.require(isinstance(scope,dict) and isinstance(scope.get('id'),str), 'EXPLICIT_SCOPES_REQUIRED')
            key=module['id'],scope['id']
            projection.require(key not in selected and scope.get('groups') == [] and scope.get('notes') == [], 'EXACT_AFFECTED_SCOPES_REQUIRED')
            selected[key]=scope
    projection.require(set(selected) == {(p['module'],p['scope']) for p in proofs}, 'EXACT_AFFECTED_SCOPES_REQUIRED')
    return selected


def _scope_input_actual_inverse(state, actual_roots, actual_data=None):
    """Full actual members/cache/index proof plus exact roots-only raw inverse."""
    import scope_input_projection as projection
    import closed_context
    import reference_specialization
    fresh = projection.validate(state['source'],state['plan'])
    projection.require(fresh['source_sha256'] == state['source_sha256'], 'STALE_INVERSE_SOURCE')
    proof_scope = None
    if actual_data is not None:
        unit_names={module+'/Unit.xml' for module in fresh['roots']}
        projection.require(set(actual_roots) == set(fresh['roots']) and
                           set(beautify.module_members(actual_data)) == unit_names, 'PUBLIC_UNIT_COVERAGE')
        for name in unit_names:
            current=beautify.parse_xml(actual_data[name]); root=actual_roots[name[:-9]]
            projection.require(beautify.normalized(current) == beautify.normalized(root) and
                               beautify.document_envelope(current) == beautify.document_envelope(root), 'PUBLIC_ACTUAL_DATA_ROOT_MISMATCH')
        changed={p['module'] for p in fresh['proofs']}
        removed=({module+'/Unit.bin' for module in changed}|{'PackageIndex.bin'}) & fresh['data'].keys()
        projection.require(set(actual_data) == set(fresh['data'])-removed, 'PUBLIC_MEMBER_COVERAGE')
        projection.require('PackageIndex.xml' in fresh['data'] and 'PackageIndex.xml' in actual_data, 'PUBLIC_PACKAGE_INDEX_REQUIRED')
        for name,payload in fresh['data'].items():
            if name not in unit_names|removed|{'PackageIndex.xml'}:
                projection.require(actual_data[name] == payload, 'PUBLIC_UNAFFECTED_MEMBER_CHANGED')
        expected=beautify.parse_xml(fresh['data']['PackageIndex.xml']); actual=beautify.parse_xml(actual_data['PackageIndex.xml'])
        for item in expected.findall('.//Unit'):
            xml=item.get('XMLFile','').replace('\\','/').lstrip('/')
            if xml in {module+'/Unit.xml' for module in changed}:
                cache=item.get('BinFile','').replace('\\','/').lstrip('/')
                projection.require(not cache or cache == xml.removesuffix('.xml')+'.bin', 'PUBLIC_UNKNOWN_CACHE_PATH')
                item.attrib.pop('BinFile',None)
        projection.require(beautify.normalized(expected) == beautify.normalized(actual) and
                           beautify.document_envelope(expected) == beautify.document_envelope(actual), 'PUBLIC_PACKAGE_INDEX_CHANGED')
        for item in actual.iter():
            if isinstance(item.tag,str) and item.get('BinFile'):
                projection.require(item.get('BinFile').replace('\\','/').lstrip('/') in actual_data, 'PUBLIC_DANGLING_CACHE')
        proof_scope={'unit_xml':'actual data/root infoset and envelope equality', 'members':'complete exact actual set and unaffected bytes',
                     'package_index':'fresh native matching BinFile cleanup only', 'removed_stale_caches':sorted(removed),
                     'raw_inverse':'actual Unit roots with authorized direct XY only'}
    restored={module:closed_context.clone_document(root) for module,root in actual_roots.items()}
    for proof in fresh['proofs']:
        parent=beautify.workflows(restored[proof['module']]).get(proof['scope'])
        projection.require(parent is not None, 'PUBLIC_ACTUAL_PARENT_MISSING')
        original=beautify.workflows(fresh['roots'][proof['module']])[proof['scope']]
        for tag in ('Nodes','ServiceNodes','Annotations'):
            for old in original.findall(tag+'/Item'):
                reference_specialization.restore_position(old,projection.one(parent,tag,old.get('Guid')))
        for kind in ('carrier','reference'):
            old=proof['generated'][kind]
            reference_specialization.restore_position(old,projection.one(parent,'Nodes',old.get('Guid')))
    projection.verify_inverse(fresh,restored)
    return restored, proof_scope


def _scope_input_prestage_limits(source, plan, modules, budget):
    if 'scope_input_projections' not in plan: return {}
    import scope_input_projection as projection
    state=projection.validate(source,_scope_input_prestage_plan(plan))
    selected=_scope_input_prestage_scopes(plan,state['proofs'])
    _scope_input_actual_inverse(state,modules)
    expected={key:{n.get('Guid') for n in beautify.workflows(state['roots'][key[0]])[key[1]].findall('Nodes/Item')} for key in selected}
    for proof in state['proofs']: expected[proof['module'],proof['scope']].update(proof['ids'][kind] for kind in ('carrier','reference'))
    limits={}
    for key,guids in expected.items():
        flow=beautify.workflows(modules[key[0]]).get(key[1]); actual=[] if flow is None else [n.get('Guid') for n in flow.findall('Nodes/Item')]
        projection.require(set(actual) == guids and len(actual) == len(guids), 'EXACT_TRANSITION_NODE_SET_REQUIRED')
        limits[key]=max(budget,len(guids))
    return limits


def source_state(source, plan):
    """Prove the optional transport prestage before ordinary grouping.

    Original source bytes/hash remain authoritative; only the in-memory XML
    projection is unwrapped. Independent inverse uses actual lifted objects.
    """
    if 'scope_input_projections' in plan:
        import scope_input_projection as projection
        state,data,proofs=projection.rebuild(source,_scope_input_prestage_plan(plan))
        _scope_input_prestage_scopes(plan,state['proofs'])
        roots={module:beautify.parse_xml(data[module+'/Unit.xml']) for module in state['roots']}
        original={(row['module'],row['kind'],row['id']):row for row in state['original_objects'].values()}
        provenance={node:original[row['module'],row['kind'],row['id']] for node,row in dependencies.object_locations(roots,include_notes=True).items()
                    if (row['module'],row['kind'],row['id']) in original}
        if len(provenance) != len(original): raise ValueError('SCOPE_INPUT_PROJECTION_ORIGINAL_OBJECT_COVERAGE')
        return state['infos'],data,roots,[{**row,'same_source_directory_required':False} for row in proofs],provenance
    if 'closed_context_unwraps' in plan:
        import closed_context as closed
        state, data, _ = closed.rebuild(source, _closed_prestage_plan(plan))
        _closed_prestage_scopes(plan, state['proofs'])
        roots = {module: beautify.parse_xml(data[module + '/Unit.xml']) for module in state['roots']}
        originals = dependencies.object_locations(state['roots'], include_notes=True)
        actual = {(row['module'], row['kind'], row['id']): node for node, row in dependencies.object_locations(roots, include_notes=True).items()}
        provenance = {}
        for old, row in originals.items():
            identity = row['id']; retired = False
            for proof in state['proofs']:
                if row['module'] != proof['module']: continue
                retired_ids = {proof['id'], *(beautify.scoped(proof['id'], n.get('Guid')) for n in proof['node'].findall(closed.INNER + '/ServiceNodes/Item'))}
                if identity in retired_ids: retired = True; break
                if identity.startswith(proof['id'] + '/'):
                    identity = beautify.scoped(proof['scope'], identity[len(proof['id']) + 1:]); break
            if retired: provenance[old] = row
            else:
                current = actual.get((row['module'], row['kind'], identity))
                if current is None: raise ValueError('CLOSED_CONTEXT_ORIGINAL_OBJECT_COVERAGE')
                provenance[current] = row
        if len(provenance) != len(originals): raise ValueError('CLOSED_CONTEXT_ORIGINAL_OBJECT_COVERAGE')
        proofs = [{**closed.report(proof), 'operation': 'closed_context_unwrap', 'same_source_directory_required': False} for proof in state['proofs']]
        return state['infos'], data, roots, proofs, provenance
    if 'reference_specializations' in plan:
        import reference_specialization as specialization
        state, data, proofs = specialization.rebuild(source, _reference_prestage_plan(plan))
        _reference_prestage_scopes(plan, state['proofs'])
        roots = {module: beautify.parse_xml(data[module + '/Unit.xml']) for module in state['roots']}
        original = {(row['module'], row['kind'], row['id']): row for row in state['original_objects'].values()}
        provenance = {node: original[row['module'], row['kind'], row['id']]
                      for node, row in dependencies.object_locations(roots, include_notes=True).items()
                      if (row['module'], row['kind'], row['id']) in original}
        if len(provenance) != len(original): raise ValueError('REFERENCE_SPECIALIZATION_ORIGINAL_OBJECT_COVERAGE')
        return state['infos'], data, roots, proofs, provenance
    if 'input_internalizations' in plan:
        import input_internalization as internal
        state, data, proofs = internal.rebuild(source, _input_prestage_plan(plan))
        _input_prestage_scopes(plan, state['proofs'])
        return state['infos'], data, state['roots'], proofs, state['original_objects']
    if 'carrier_projections' in plan:
        import carrier_projection
        raw = _carrier_prestage_plan(plan)
        state, data, proofs = carrier_projection.rebuild(source, raw)
        # This stage only wires the consumer infrastructure. Semantic grouping
        # and module moves have their own independently verified next stages.
        _carrier_prestage_scopes(plan, state['proofs'])
        # validate() immediately proves the actual supplied projection before
        # resolve/transform/verification use; avoid a duplicate template inverse.
        return state['infos'], data, state['roots'], proofs, state['original_objects']
    if 'boundary_splits' in plan:
        if plan.get('transport_unwraps'):
            raise ValueError('SPLIT_TRANSPORT_COMPOSITION_UNSUPPORTED')
        if not isinstance(plan.get('modules'), list) or not all(isinstance(module, dict) and isinstance(module.get('scopes'), list)
                and all(isinstance(scope, dict) for scope in module['scopes']) for module in plan['modules']):
            raise ValueError('SPLIT_EXPLICIT_MODULE_SCOPES_REQUIRED')
        if plan.get('catalog_relocations') or plan.get('hierarchy_relocations'):
            raise ValueError('SPLIT_RELOCATION_COMPOSITION_UNSUPPORTED')
        import boundary_split
        raw = {'operation': 'boundary_split', 'source_sha256': plan['source_sha256'], 'boundary_splits': plan['boundary_splits']}
        state, data, _ = boundary_split.rebuild(source, raw)
        for proof in state['proofs']:
            spec = next((scope for module in plan.get('modules', []) if module.get('id') == proof['module']
                         for scope in module.get('scopes', []) if scope.get('id') == proof['scope']), None)
            # Split and subsequent regrouping are independently source-bound
            # stages. This keeps the native inverse tied to actual final slices.
            if spec is None or spec.get('groups'):
                raise ValueError('SPLIT_PARENT_MUST_BE_SELECTED_WITHOUT_GROUPS')
            required = {beautify.scoped(proof['scope'], part['guid']) for part in proof['parts']}
            if not required <= set(spec.get('members', [])):
                raise ValueError('SPLIT_PARTS_MUST_REMAIN_IN_PARENT')
            if any(scope.get('id', '').startswith(part + '/') or scope.get('id') == part
                   for module in plan.get('modules', []) if module.get('id') == proof['module']
                   for scope in module.get('scopes', []) for part in required):
                raise ValueError('SPLIT_PART_SCOPE_REQUIRES_NEXT_STAGE')
        boundary_split.verify_inverse(boundary_split.validate(source, raw), state['roots'])
        proofs = [{**boundary_split.report(row), 'operation': 'boundary_split'} for row in state['proofs']]
        return state['infos'], data, state['roots'], proofs, state['original_objects']
    if 'transport_unwraps' not in plan:
        infos,data,modules=beautify.load(source)
        return infos,data,modules,[],dependencies.object_locations(modules)
    import transport
    rows=plan['transport_unwraps']
    if not isinstance(rows,list):raise ValueError('transport_unwraps must be a list')
    selected={}
    for row in rows:
        beautify.exact_keys(row,['module','id'],['module','id'])
        if not isinstance(row['module'],str) or not isinstance(row['id'],str):raise ValueError('Invalid transport identity')
        selected.setdefault(row['module'],[]).append(row['id'])
    if not rows:
        infos,data,modules=beautify.load(source)
        return infos,data,modules,[],dependencies.object_locations(modules)
    if not isinstance(plan.get('modules'),list):raise ValueError('Explicit module selection required')
    scopes={(module.get('id'),scope.get('id')) for module in plan['modules'] if isinstance(module,dict) and isinstance(module.get('scopes'),list) for scope in module['scopes'] if isinstance(scope,dict)}
    if any((row['module'],row['id'].rpartition('/')[0]) not in scopes for row in rows):raise ValueError('TRANSPORT_OUTSIDE_SELECTED_SCOPE')
    raw={'operation':'transport_unwrap','source_sha256':plan['source_sha256'],'modules':[{'id':module,'roots':identities} for module,identities in selected.items()]}
    state,data,_=transport.rebuild(source,raw)
    modules=state['roots']
    transport.verify_inverse(transport.validate(source,raw),modules)
    proofs=[{'module':row['module'],'from':row['id'],'to_scope':row['scope'],
             'lifted_nodes':[{'from':beautify.scoped(row['id'],node.get('Guid')),'to':beautify.scoped(row['scope'],node.get('Guid'))} for node in row['ordinary']],
             'removed_objects':[row['id'],*row['removed_objects']], 'same_source_directory_required':row['same_directory_resources'], 'inverse_contract':True,'logical_graph_contract':True} for row in state['proofs']]
    return state['infos'],data,modules,proofs,state['original_objects']

def rebuild(source, plan, *, _delivery_context=None):
    infos, data, modules, prestage_reports, provenance = source_state(source,plan)
    edits, effective, evidence = validate(source, plan, modules, _delivery_context=_delivery_context)
    reference_access.apply_adjustments(modules,evidence['reference_proof'])
    geometry=layered_layout.geometry_context(modules,data)
    original_scopes = {(module,scope) for module,root in modules.items() for scope in beautify.workflows(root)}
    changed = set()
    for module, scope, wf, dest, groups, homes in edits:
        transform(plan, module, scope, wf, dest, groups, homes, effective,evidence['reference_proof'],geometry)
        changed.add(module)
    structure_relocations.apply(modules,evidence['relocation_proof'])
    if plan.get('structure_goal') == 'independent-regions':
        for module,root in modules.items():
            for scope,flow in beautify.workflows(root).items():
                if (module,scope) in original_scopes:
                    continue
                owner = flow.getparent().getparent().getparent().getparent()
                if (len(flow.findall('Nodes/Item')) > 10 or scope.count('/') + 1 > 5
                        or max(len(owner.findall('InputPorts/Item')), len(owner.findall('OutputPorts/Item'))) > 4):
                    raise ValueError('INDEPENDENT_REGIONS_NEW_GROUP_CAP_UNMET')
    result = dict(data)
    for module in changed:
        result[module + '/Unit.xml'] = beautify.serialize(modules[module])
        result.pop(module + '/Unit.bin', None)
    if changed:
        if 'PackageIndex.xml' not in result:
            raise ValueError('PackageIndex required')
        index = beautify.parse_xml(result['PackageIndex.xml'])
        for unit in index.findall('.//Unit'):
            xml = unit.get('XMLFile', '').replace('\\', '/').lstrip('/')
            if xml in {module + '/Unit.xml' for module in changed}:
                cache = unit.get('BinFile', '').replace('\\', '/').lstrip('/')
                if cache and cache != xml.removesuffix('.xml') + '.bin':
                    raise ValueError('Unknown affected binary cache')
                unit.attrib.pop('BinFile', None)
        result['PackageIndex.xml'] = beautify.serialize(index)
        result.pop('PackageIndex.bin', None)
    evidence['source_locations']=dependencies.location_changes(provenance,modules)
    if prestage_reports: evidence['prestage_reports'] = prestage_reports
    return infos, result, evidence


def verify(source, output, plan, *, _delivery_context=None, _scope_inverse_sink=None):
    scope_inverses=[]
    _, before_data, before_modules, transport_proofs, _ = source_state(source,plan)
    _, after_data, after_modules = beautify.load(output)
    if any(row['same_source_directory_required'] for row in transport_proofs) and Path(source).resolve().parent!=Path(output).resolve().parent:
        raise ValueError(('SPLIT' if plan.get('boundary_splits') else 'TRANSPORT') + '_RELATIVE_RESOURCE_REQUIRES_SAME_DIRECTORY')
    if set(before_modules) != set(after_modules):
        raise ValueError('Archive member set changed')
    edits, effective, evidence = validate(source, plan, before_modules, _delivery_context=_delivery_context)
    retained = evidence['reference_proof'].get('retained_table_references', [])
    if retained:
        import retained_table_references
        retained_table_references.verify_actual(plan, retained, after_data, after_modules)
        if _scope_inverse_sink is None:
            _scope_inverse_sink = []
    import same_module_relocation
    same_module_relocation.verify_globals(plan,evidence['reference_proof'].get('same_module_globals',[]),after_data,after_modules)
    forwarding_roots = set()
    if evidence.get('reference_output_forwardings'):
        import reference_forwarding
        forwarding_roots, _ = reference_forwarding.actual_shape(plan, before_modules, after_modules, evidence['reference_output_forwardings'])
    retained_layout = {(module, scope, guid) for module, scope, _, destinations, _, _ in edits
                       for guid, destination in destinations.items() if not destination}
    relocation_proof = evidence['relocation_proof']
    retained_layout.update((row['module'], row['scope'], row['guid']) for row in relocation_proof['catalogs'])
    actual_modules = after_modules
    restored_modules = structure_relocations.verify(before_modules,after_modules,relocation_proof,output=output,source=source,plan=plan,before_data=before_data,after_data=after_data,_delivery_context=_delivery_context)
    source_proofs = evidence.get('source_restructures', [])
    if source_proofs:
        import source_restructures
        source_restructures.verify_headers(before_modules, restored_modules, source_proofs)
    elif not (plan.get('carrier_projections') or plan.get('input_internalizations') or plan.get('reference_specializations') or plan.get('closed_context_unwraps') or plan.get('scope_input_projections')):
        dependencies.verify_vendor_bindings(before_modules, after_modules, retained_layout=retained_layout,
                                           catalog_relocations=relocation_proof['catalogs'], hierarchy_relocations=relocation_proof['hierarchy'],
                                           identity_promotions=relocation_proof['identity_promotions'])
    after_modules = restored_modules
    for module, root in before_modules.items():
        beautify.verify_physical_cycles(root, after_modules[module])
    if not (plan.get('carrier_projections') or plan.get('input_internalizations') or plan.get('reference_specializations') or plan.get('closed_context_unwraps') or plan.get('scope_input_projections')) and (plan.get('root_policy') == 'submodels-only' or plan.get('structure_goal') == 'module-roots'):
        for selection in plan['modules']:
            for node in after_modules[selection['id']].findall('WorkFlow/Nodes/Item'):
                if node.find('Component/Engine/ModelUnit/WorkFlow') is None and (selection['id'], '') not in forwarding_roots:
                    raise ValueError(f"submodels-only result has a raw ROOT ordinary node: {selection['id']}/{node.get('Guid')}")
    reference_proof = evidence['reference_proof']
    reference_proof['relocation_proof'] = relocation_proof
    reference_access.verify_target_access(after_modules,reference_proof)
    selected_scopes = {(edit[0], edit[1]) for edit in edits}
    for module, old_root in before_modules.items():
        new_root = after_modules[module]
        if plan.get('structure_goal') in ('nested-only', 'independent-regions'):
            selected = [scope for unit, scope in selected_scopes if unit == module]
            if masked_workflows(old_root, selected) != masked_workflows(new_root, selected) or beautify.document_envelope(old_root) != beautify.document_envelope(new_root):
                raise ValueError('XML outside selected workflow contents changed')
            after_scopes = structure_relocations.workflows(new_root,module,relocation_proof)
            for scope, old_wf in beautify.workflows(old_root).items():
                if scope in selected:
                    continue
                new_wf = after_scopes.get(scope)
                if new_wf is None:
                    raise ValueError('Existing original scope removed')
                descendants = [child[len(scope) + 1:] if scope else child for child in selected if not scope or child.startswith(scope + '/')]
                old_copy, new_copy = etree.Element('Unit'), etree.Element('Unit')
                old_copy.append(copy.deepcopy(old_wf)); new_copy.append(copy.deepcopy(new_wf))
                if masked_workflows(old_copy, descendants) != masked_workflows(new_copy, descendants):
                    raise ValueError('Unselected original workflow payload changed')
            continue
        old_outer = reference_access.normalized_root(old_root,module,reference_proof)
        new_outer = reference_access.normalized_root(new_root,module,reference_proof)
        old_outer.remove(old_outer.find('WorkFlow'))
        new_outer.remove(new_outer.find('WorkFlow'))
        if beautify.normalized(old_outer) != beautify.normalized(new_outer) or beautify.document_envelope(old_root) != beautify.document_envelope(new_root):
            raise ValueError('Opaque module/document/connection metadata changed')
        after_scopes = structure_relocations.workflows(new_root,module,relocation_proof)
        for scope, old_wf in beautify.workflows(old_root).items():
            new_wf = after_scopes.get(scope)
            if new_wf is None:
                raise ValueError('Existing original scope removed')
            if (module, scope) not in selected_scopes:
                old_nodes, new_nodes = beautify.node_map(old_wf), beautify.node_map(new_wf)
                if set(old_nodes) != set(new_nodes):
                    raise ValueError('Unselected original scope node set changed')
                for guid, node in old_nodes.items():
                    if beautify.normalized(node, False, True) != beautify.normalized(new_nodes[guid], False, True):
                        raise ValueError('Unselected node payload changed')
                for tag in (*beautify.LINK_CONTAINERS, 'Annotations'):
                    if beautify.normalized(old_wf.find(tag)) != beautify.normalized(new_wf.find(tag)):
                        raise ValueError('Unselected scope links/notes changed')
    changed = {edit[0] for edit in edits}
    allowed = {module + '/Unit.xml' for module in changed} | ({'PackageIndex.xml'} if changed else set())
    removed = ({module + '/Unit.bin' for module in changed} | {'PackageIndex.bin'}) & before_data.keys() if changed else set()
    if set(after_data) != set(before_data) - removed:
        raise ValueError('Archive member set changed')
    for name, original in before_data.items():
        if name not in allowed | removed and after_data[name] != original:
            raise ValueError('Unaffected ZIP member changed')
    geometry=layered_layout.geometry_context(after_modules,after_data)
    count_nodes, count_edges, count_notes = 0, 0, 0
    terminal_moves = []
    result_exposures = []
    completion_exposures = []
    note_moves = []
    verification_edits=sorted(edits,key=lambda r:(r[1].count('/')+bool(r[1])),reverse=True) if _scope_inverse_sink is not None else edits
    for module, scope, workflow, destinations, groups, homes in verification_edits:
        old_root, new_root = before_modules[module], after_modules[module]
        if beautify.document_envelope(old_root) != beautify.document_envelope(new_root):
            raise ValueError('Document envelope changed')
        nodes, edges, notes, exposures, completed = verify_scope(old_root, new_root, module, scope, destinations, groups, homes, plan, effective,reference_proof,geometry,
            _scope_inverse_sink=scope_inverses if _scope_inverse_sink is not None else None,_descendant_inverses=scope_inverses)
        result_exposures.extend(exposures)
        completion_exposures.extend(completed)
        count_nodes += nodes
        count_edges += edges
        count_notes += notes
        graph = defaultdict(set)
        for item in workflow.findall('Links/Item'):
            edge = beautify.endpoints(item)
            if edge:
                graph[edge[0]].add(edge[2])
        for guid, destination in destinations.items():
            if not destination:
                continue
            members = {node for node, path in destinations.items() if path[:len(destination)] == destination}
            seen = set()
            pending = [guid]
            observed = False
            while pending:
                current = pending.pop()
                if current in seen:
                    continue
                seen.add(current)
                if graph[current] - members:
                    observed = True
                pending.extend(graph[current] & members)
            exposed = any(row['source']['node'] == beautify.scoped(scope, node) for row in exposures for node in seen)
            completion_observed=any(row['source']['node']==beautify.scoped(scope,node) for row in completed for node in seen)
            if not observed:
                terminal_moves.append({'module': module, 'original_node': beautify.scoped(scope, guid),
                                       'new_group': '/'.join(destination), 'reason': 'explicit completion route proved; effective activation unknown' if completion_observed else 'explicit result output proved; effective activation unknown' if exposed else 'no observable output path; effective activation unknown'})
        for identity, home in homes.items():
            if home:
                note_moves.append({'module': module, 'note': identity, 'group': '/'.join(home)})
        # The original selected scope skeleton is preserved aside from Item homes.
        if scope == '' and envelope_skeleton(reference_access.normalized_root(old_root,module,reference_proof)) != envelope_skeleton(reference_access.normalized_root(new_root,module,reference_proof)):
            raise ValueError('Opaque module/workflow metadata changed')
    if changed:
        before_index = beautify.parse_xml(before_data['PackageIndex.xml'])
        after_index = beautify.parse_xml(after_data['PackageIndex.xml'])
        for item in before_index.findall('.//Unit'):
            if item.get('XMLFile', '').replace('\\', '/').lstrip('/') in allowed:
                item.attrib.pop('BinFile', None)
        if beautify.normalized(before_index) != beautify.normalized(after_index) or beautify.document_envelope(before_index) != beautify.document_envelope(after_index):
            raise ValueError('PackageIndex modified beyond cache references')
        for item in after_index.iter():
            if item.get('BinFile') and item.get('BinFile').replace('\\', '/').lstrip('/') not in after_data:
                raise ValueError('Dangling binary cache reference')
    if source_proofs:
        # This comparison may mask only the selected WorkFlows, and only after
        # their ACTUAL boundaries/graph/original leaf payloads passed above.
        dependencies.verify_vendor_bindings(before_modules, actual_modules, retained_layout=retained_layout,
            catalog_relocations=relocation_proof['catalogs'], hierarchy_relocations=relocation_proof['hierarchy'],
            identity_promotions=relocation_proof['identity_promotions'], source_restructures=source_proofs, source_payload_context=restored_modules)
    actual_context = str(Path(_delivery_context).resolve() if _delivery_context is not None else Path(output).resolve().parent)
    declared = plan.get('delivery_context')
    actual_libraries = dependency_files(source, actual_context)
    declared_libraries = dependency_files(source, declared) if declared else []
    actual_resolved = None
    declared_resolved = None
    affected_scopes = selected_scopes | {(module, '/'.join((scope, *(group_guid(plan, module, scope, path[:depth]) for depth in range(1, len(path) + 1)))).lstrip('/'))
                                        for module, scope, _, _, groups, _ in edits for path in groups}
    affected_scopes = {(module, structure_relocations.remap(scope,module,relocation_proof)) for module,scope in affected_scopes}
    affected_scopes.update((row['module'], row['to']) for row in relocation_proof['hierarchy'])
    split_proofs = [row for row in transport_proofs if row.get('operation') == 'boundary_split']
    carrier_proofs = [row for row in transport_proofs if row.get('operation') == 'carrier_projection']
    input_proofs = [row for row in transport_proofs if row.get('operation') == 'input_internalization']
    reference_proofs = [row for row in transport_proofs if row.get('operation') == 'reference_specialization']
    closed_proofs = []
    scope_input_proofs = []
    if plan.get('scope_input_projections'):
        import scope_input_projection as projection
        candidate=projection.validate(source,_scope_input_prestage_plan(plan))
        _,member_proof=_scope_input_actual_inverse(candidate,actual_modules,after_data)
        scope_input_proofs=[{**projection.report(proof),'public_full_member_proof':member_proof} for proof in candidate['proofs']]
        affected_scopes.update((proof['module'],beautify.scoped(proof['scope'],proof['ids']['carrier'])) for proof in candidate['proofs'])
    if plan.get('closed_context_unwraps'):
        import closed_context as closed
        candidate = closed.validate(source, _closed_prestage_plan(plan))
        _closed_actual_inverse(candidate, actual_modules)
        closed_proofs = [closed.report(proof) for proof in candidate['proofs']]
    if reference_proofs:
        import reference_specialization as specialization
        candidate = specialization.validate(source, _reference_prestage_plan(plan))
        restored = specialization.verify_inverse(candidate, actual_modules)
        dependencies.verify_vendor_bindings(candidate['roots'], restored)
    if input_proofs:
        import input_internalization as internal
        candidate = internal.validate(source, _input_prestage_plan(plan))
        restored = internal.verify_inverse(candidate, actual_modules)
        dependencies.verify_vendor_bindings(candidate['roots'], restored)
        affected_scopes.update((proof['module'], beautify.scoped(proof['scope'], row['ids']['carrier']))
                               for proof in candidate['proofs'] for row in proof['generated'])
    if carrier_proofs:
        import carrier_projection
        candidate = carrier_projection.validate(source, {'operation': 'carrier_projection',
            'source_sha256': plan['source_sha256'], 'carrier_projections': plan['carrier_projections']})
        restored = carrier_projection.verify_inverse(candidate, actual_modules)
        dependencies.verify_vendor_bindings(candidate['roots'], restored)
        affected_scopes.update((row['module'], part) for row in carrier_proofs for part in row['carriers'])
    if split_proofs:
        import boundary_split
        boundary_split.verify_inverse(boundary_split.validate(source, {'operation': 'boundary_split', 'source_sha256': plan['source_sha256'], 'boundary_splits': plan['boundary_splits']}), actual_modules)
        affected_scopes.update((row['module'], part) for row in split_proofs for part in row['parts'])
    transport_proofs = [row for row in transport_proofs if row.get('operation') not in ('boundary_split', 'carrier_projection', 'input_internalization', 'reference_specialization', 'closed_context_unwrap', 'scope_input_projection')]
    remaining_raw = {module: sum(node.find('Component/Engine/ModelUnit/WorkFlow') is None for node in root.findall('WorkFlow/Nodes/Item'))
                     for module, root in actual_modules.items()}
    roots_satisfied = not any(remaining_raw.values())
    output_quality = quality(output, plan.get('element_budget', 10))
    if _scope_inverse_sink is not None:
        import scope_inverse
        inverse_roots=copy.deepcopy(restored_modules)
        keys=[(module,scope) for module,scope,_ in scope_inverses]
        if len(keys)!=len(set(keys)):raise ValueError('Duplicate actual scope inverse')
        for module,scope,workflow in sorted(scope_inverses,key=lambda row:row[1].count('/')+bool(row[1])):
            actual=beautify.workflows(inverse_roots[module]).get(scope)
            if actual is None:raise ValueError('Missing actual inverse scope')
            actual.getparent().replace(actual,copy.deepcopy(workflow))
        for module,scope in keys:
            if beautify.normalized(beautify.workflows(inverse_roots[module]).get(scope))!=beautify.normalized(beautify.workflows(before_modules[module]).get(scope)):
                raise ValueError('Composed actual scope inverse differs from authenticated source')
        _scope_inverse_sink.append(scope_inverse.mint(source,output,plan,inverse_roots,keys))
    return {**({'retained_table_references': retained} if retained else {}),
            **({'reference_forwarding_transit': evidence['reference_forwarding_transit']} if 'reference_forwarding_transit' in evidence else {}), **({'reference_output_forwardings':evidence['reference_output_forwardings']} if 'reference_output_forwardings' in evidence else {}), **({'scope_input_projections':scope_input_proofs} if scope_input_proofs else {}), **({'catalog_families':evidence['catalog_families']} if 'catalog_families' in evidence else {}), **({'closed_context_unwraps':closed_proofs} if closed_proofs else {}), **({'reference_specializations':reference_proofs} if reference_proofs else {}), **({'source_restructures':source_proofs} if source_proofs else {}), **({'transport_unwraps':transport_proofs} if transport_proofs else {}), **({'boundary_splits':split_proofs} if split_proofs else {}), **({'carrier_projections':carrier_proofs} if carrier_proofs else {}), **({'input_internalizations':input_proofs} if input_proofs else {}), 'structural_verification': 'passed', 'original_activation_declarations_preserved': True,
            'structure_goal': plan.get('structure_goal', 'module-roots'),
            'selected_scopes': [list(key) for key in sorted(selected_scopes)],
            'affected_scopes': [list(key) for key in sorted(affected_scopes)],
            'requested_goal_satisfied': plan.get('structure_goal') in ('nested-only', 'independent-regions') or not any(remaining_raw[selection['id']] for selection in plan['modules']),
            'module_roots_satisfied': roots_satisfied, 'module_split_performed': False,
            'remaining_raw_root_nodes': remaining_raw,
            'activation_equivalence': 'unverified', 'native_open': 'not_performed', 'native_execution': 'not_performed',
            'source_sha256': beautify.file_hash(source), 'output_sha256': beautify.file_hash(output),
            'original_nodes': count_nodes, 'original_edges': count_edges, 'author_notes': count_notes,
            'terminal_or_unobservable_moves': terminal_moves, 'note_context_movements': note_moves,
            **({'result_exposures': result_exposures} if result_exposures else {}),
            **({'completion_exposures':completion_exposures,'completion_inverse_contract':True} if completion_exposures else {}),
            'dependency_access_adjustments':reference_proof['access_adjustments'],
            'reference_dependency_moves':reference_proof['moved_references'],
            'catalog_relocations':relocation_proof['catalogs'], 'hierarchy_relocations':relocation_proof['hierarchy'],
            'modelview_relocations':relocation_proof['views'],
            'vendor_service_bindings':relocation_proof['vendor_service_bindings'],
            'identity_promotions':relocation_proof['identity_promotions'],
            'duplicate_boundary_ports': 0, 'library_resolution': evidence,
            'dependency_context': {'actual': actual_context, 'actual_dependencies_resolved': actual_resolved,
                                   'declared_delivery_context': declared, 'declared_dependencies_resolved': declared_resolved,
                                   'actual_matches_declared': actual_context == str(Path(declared).resolve()) if declared else None},
            'quality': output_quality}


def masked_workflows(root, scopes):
    """Mask only children of authorized WorkFlows; retain their XML placement,
    attributes, text and tail, including all ancestor and sibling payloads.
    """
    clone = copy.deepcopy(root)
    workflows = beautify.workflows(clone)
    for scope in scopes:
        if scope not in workflows:
            raise ValueError('Selected workflow missing')
        for child in list(workflows[scope]):
            workflows[scope].remove(child)
    return beautify.normalized(clone)


def apply(source, plan, output, *, allow_dependency_access_change=False, _managed_state=None):
    output = Path(output)
    if output.exists() or output.resolve() == Path(source).resolve():
        raise ValueError('Refuse source/output overwrite')
    if isinstance(plan,dict) and plan.get('dependency_access_adjustments') and allow_dependency_access_change is not True:
        raise ValueError('Dependency access adjustment requires technical --allow-dependency-access-change opt-in')
    if plan.get('reference_output_forwardings'):
        import reference_forwarding
        reference_forwarding.authority(_managed_state, source, plan)
    infos, data, _ = rebuild(source, plan)
    descriptor, name = tempfile.mkstemp(prefix=output.name + '.', suffix='.pending', dir=output.parent)
    staging = Path(name)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            with zipfile.ZipFile(stream, 'w') as archive:
                for info in infos:
                    if info.filename in data:
                        archive.writestr(info, data[info.filename])
        result = verify(source, staging, plan)
        os.link(staging, output)
        return result
    finally:
        if staging.exists():
            staging.unlink()


def quality(path, budget=10, profile=None):
    """Thin filesystem boundary around the reusable, read-only assessment."""
    _, data, modules = beautify.load(path)
    extra={name:payload for name,payload in data.items() if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')}
    return assess(modules, {**(profile or {}), 'element_budget': budget},extra)


def breadcrumb(root, scope):
    maps = beautify.workflows(root)
    labels = ['Корень']
    parent = ''
    for guid in scope.split('/') if scope else []:
        node = beautify.node_map(maps[parent])[guid]
        labels.append(node.get('DisplayName') or node.get('Name') or guid)
        parent = beautify.scoped(parent,guid)
    return ' / '.join(labels)


def assess(modules, profile=None, extra_xml=None, *, api_evidence=None):
    """Pure assessment of parsed XML inventory; inherited deltas are not effective workflows.

    Thresholds are tunable diagnostic conventions, not universal cognitive laws.
    No generator state, filesystem access or source execution is involved.
    """
    defaults = {'element_budget': 10, 'overcrowded_threshold': 25, 'critical_threshold': 40,
                'depth_threshold': 5, 'small_threshold': 2}
    if profile is not None and (not isinstance(profile, dict) or set(profile) - set(defaults)):
        raise ValueError('Unknown quality profile keys')
    profile = {**defaults, **(profile or {})}
    if any(type(value) is not int or value <= 0 for value in profile.values()) or profile['overcrowded_threshold'] >= profile['critical_threshold']:
        raise ValueError('Quality thresholds must be positive; overcrowded < critical')
    if not isinstance(modules, dict) or not modules:
        raise ValueError('Complete nonempty parsed modules required')
    budget = profile['element_budget']
    import package_metrics
    interface_metrics = package_metrics.inventory(modules, api_evidence=api_evidence)
    interface_screens = {(row['module'], row['scope']): row for row in interface_metrics['screens']}
    views = []
    wrapper_rows=wrapper_diagnostics(modules,extra_xml)
    import agent_graph
    source_product_rows = agent_graph.source_products(modules, extra_xml, _wrapper_rows=wrapper_rows)
    geometry=layered_layout.geometry_context(modules,extra_xml)
    for module, root in modules.items():
        maps = beautify.workflows(root)
        neighbor_cache = {}
        transition_cache = {}
        indexed_nodes = {scope:beautify.node_map(wf) for scope,wf in maps.items()}
        indexed_edges = {scope:[edge for item in wf.findall('Links/Item') if (edge:=beautify.endpoints(item))] for scope,wf in maps.items()}
        def transitions(state):
            if state in transition_cache:
                return transition_cache[state]
            scope,guid,port,source = state
            inner_scope = beautify.scoped(scope,guid)
            if guid in indexed_nodes[scope] and inner_scope in maps:
                bridge = GUID_OUTPUT_NODE if source else GUID_INPUT_NODE
                selected = [edge for edge in indexed_edges[inner_scope] if
                            ((edge[2],edge[3]) == (bridge,port) if source else (edge[0],edge[1]) == (bridge,port))]
                following = {(inner_scope,edge[0] if source else edge[2],edge[1] if source else edge[3],source) for edge in selected}
                terminals = set() if following else {('unresolved-boundary',inner_scope,port)}
            elif scope and guid == (GUID_INPUT_NODE if source else GUID_OUTPUT_NODE):
                parent,_,wrapper = scope.rpartition('/')
                selected = [edge for edge in indexed_edges[parent] if
                            ((edge[2],edge[3]) == (wrapper,port) if source else (edge[0],edge[1]) == (wrapper,port))]
                following = {(parent,edge[0] if source else edge[2],edge[1] if source else edge[3],source) for edge in selected}
                terminals = set() if following else {('external-boundary',parent,wrapper)}
            else:
                following,terminals = set(),{(scope,guid)}
            transition_cache[state] = following,terminals
            return following,terminals
        def neighbors(scope,guid,port,source=True):
            initial = (scope,guid,port,source)
            if initial in neighbor_cache:
                return neighbor_cache[initial]
            pending = [initial]
            graph = {}
            result = set()
            while pending:
                state = pending.pop()
                if state in graph:
                    continue
                following,terminals = transitions(state)
                graph[state] = following
                result.update(terminals)
                pending.extend(following - graph.keys())
            # Detect true state cycles, not a repeated convergent/parallel path.
            indegree = {state:0 for state in graph}
            for following in graph.values():
                for state in following:
                    indegree[state] += 1
            ready = [state for state,count in indegree.items() if not count]
            removed = set()
            while ready:
                state = ready.pop();removed.add(state)
                for following in graph[state]:
                    indegree[following] -= 1
                    if not indegree[following]:ready.append(following)
            cyclic = set(graph) - removed
            if cyclic:
                marker = min(cyclic)
                result.add(('unresolved-boundary-cycle',marker[0],marker[1]))
            neighbor_cache[initial] = result
            return result
        for scope, wf in beautify.workflows(root).items():
            ordinary = wf.findall('Nodes/Item')
            services = wf.findall('ServiceNodes/Item')
            layout_metrics=layered_layout.measure(wf,context=geometry)
            bbox=layout_metrics['bbox']
            siblings = {n.get('Guid'): n for n in ordinary}
            predecessors = defaultdict(set)
            successors = defaultdict(set)
            for item in wf.findall('Links/Item'):
                edge = beautify.endpoints(item)
                if edge and edge[0] != edge[2]:
                    if edge[0] in siblings:
                        successors[edge[0]].update(neighbors(scope,edge[2],edge[3],False))
                    if edge[2] in siblings:
                        predecessors[edge[2]].update(neighbors(scope,edge[0],edge[1],True))
            small = []
            for guid, node in siblings.items():
                inner = node.find('Component/Engine/ModelUnit/WorkFlow')
                if inner is None:
                    continue
                children = inner.findall('Nodes/Item')
                diagnostic=next(row for row in wrapper_rows if row['module']==module and row['id']==beautify.scoped(scope,guid))
                wrapping_chain = diagnostic['wrapping_chain']
                if len(children) > profile['small_threshold'] and not wrapping_chain and not diagnostic['sole_root_shell']:
                    continue
                ins, outs = len(predecessors[guid]), len(successors[guid])
                role = ('ISOLATED' if not ins and not outs else 'SOURCE' if not ins else
                        'TERMINAL' if not outs else 'CONVERGENCE' if ins > 1 else 'DIVERGENCE' if outs > 1 else 'LINEAR')
                small.append({'guid': guid, 'name': node.get('DisplayName'), 'role': role,
                              'wrapping_chain': wrapping_chain,
                              'suspicious': wrapping_chain or diagnostic['sole_root_shell'] or role in ('LINEAR', 'ISOLATED'), 'context_reasons':diagnostic['context_reasons']})
            blank_frames = []
            for note in wf.findall('Annotations/Item'):
                if (note.get('Text') or '').strip():
                    continue
                pos = beautify.position_element(note)
                _,_,width,height = beautify.geometry(pos)
                fits = any(footprint(node,context=geometry)[0]+16 <= width and footprint(node,context=geometry)[1]+16 <= height for node in ordinary)
                blank_frames.append({'guid':note.get('Guid'),'original_size_preserved':True,'placed_around_content':False,
                                     'warning':'Blank author frame retained in semantic context; original size cannot contain a conservative node footprint' if not fits else 'Blank author frame retained; spatial enclosure requires further manual visual review'})
            views.append({'module': module, 'scope': scope, 'breadcrumb':breadcrumb(root,scope), 'ordinary_elements': len(ordinary),
                          'element_count_basis':'raw_inherited_inventory' if beautify.raw_inherited_context(wf) or any(beautify.raw_inherited_context(node) for node in ordinary) else 'parsed_workflow',
                          'raw_nodes': sum(n.find('Component/Engine/ModelUnit/WorkFlow') is None for n in ordinary),
                          'child_models': sum(n.find('Component/Engine/ModelUnit/WorkFlow') is not None for n in ordinary),
                          'service_anchors': len(services), 'links': len(wf.findall('Links/Item')),
                          'physical_service_links': len(wf.findall('ServiceLinks/Item')),
                          'approximate_straight_line_crossings': layout_metrics['port_anchor_crossings'],
                          'crossing_model': 'offline XML-ordered port-anchor segments; exact native routing not measured',
                          'layout':layout_metrics,
                          'isolated_elements': [guid for guid in siblings if not predecessors[guid] and not successors[guid]],
                          'author_notes': len(wf.findall('Annotations/Item')), 'bbox': bbox,
                          'fits_1600x1000': bbox[2] - bbox[0] <= 1600 and bbox[3] - bbox[1] <= 1000,
                          'over_budget': len(ordinary) > budget,
                          'overcrowded': len(ordinary) >= profile['overcrowded_threshold'],
                          'critical': len(ordinary) >= profile['critical_threshold'],
                          'depth': len(scope.split('/')) if scope else 0,
                          'empty_author_frames_retained': sum(not (n.get('Text') or '').strip() for n in wf.findall('Annotations/Item')),
                          'blank_frame_warnings': blank_frames,
                          'max_boundary_ports': max((max(len(n.findall('InputPorts/Item')), len(n.findall('OutputPorts/Item'))) for n in ordinary), default=0),
                          'max_boundary_ports_basis':'legacy raw all ordinary-node XML ports',
                          **{key:interface_screens[module,scope][key] for key in ('max_interface_ports','interface_ports_verified','interface_port_basis','interface_ids')},
                          'small_models': small, 'wrapper_diagnostics':[row for row in wrapper_rows if row['module']==module and row['parent_scope']==scope]})
    counts = sorted(view['ordinary_elements'] for view in views)
    return {'snapshot_version': 2, 'profile': profile, 'element_budget': budget, 'scope_counts_are_actual_workflows': True,
            'source_product_diagnostics': source_product_rows,
            'views': views, 'over_budget_views': [view['scope'] for view in views if view['over_budget']],
            'worst_views': sorted(views, key=lambda view: (view['ordinary_elements'], view['bbox'][2] - view['bbox'][0]), reverse=True)[:5],
            'excessive_depth_views': [view['scope'] for view in views if view['depth'] > profile['depth_threshold']],
            'distribution': {'min': min(counts, default=0), 'median': statistics.median(counts) if counts else 0,
                             'p90': counts[min(len(counts) - 1, math.ceil(.9 * len(counts)) - 1)] if counts else 0,
                             'max': max(counts, default=0)},
            'advisory': 'Original generic labels and author TODO/empty frames preserved; no renaming or logic repair.'}



def wrapper_diagnostics(roots, extra_xml=None):
    """Assess only known context-free shells; never authorize dissolution.

    Native result-reference adapters are counted separately from business
    models. Required or uncertain API/variables/control/catalog/observer
    context protects the container and is reported as an explicit reason.
    """
    import boundary
    import modules
    index=dependencies.build(roots,extra_xml)
    globals_index=defaultdict(list)
    for root in roots.values():
        for scope,wf in beautify.workflows(root).items():
            for guid,node in beautify.node_map(wf).items():
                identity=node.get('GlobalNodeID') or (guid if not scope and node.getparent().tag=='Nodes' else None)
                if identity:globals_index[identity].append(node)
    rows=[]
    for module,root in roots.items():
        for scope,wf in beautify.workflows(root).items():
            for node in wf.findall('Nodes/Item'):
                inner=node.find('Component/Engine/ModelUnit/WorkFlow')
                if inner is None:continue
                identity=beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))
                children=inner.findall('Nodes/Item');models=[child for child in children if child.find('Component/Engine/ModelUnit/WorkFlow') is not None]
                adapters=[];bindings=set();reasons=[]
                for child in children:
                    engine=child.find('Component/Engine')
                    if engine is None or engine.get(XSI_TYPE)!='TBGReferenceNodeComponentEngine':continue
                    producers=globals_index.get(engine.get('GlobalNodeID'),[])
                    links=[link for link in inner.findall('ServiceLinks/Item') if beautify.endpoints(link) and beautify.endpoints(link)[2:]==(child.get('Guid'),modules.REFERENCE_PORT)]
                    if len(producers)!=1 or len(links)!=1:continue
                    try:expected=modules.reference(producers[0],child.get('Guid'))
                    except ValueError:continue
                    actual=copy.deepcopy(child)
                    for value in (actual,expected):value.attrib.pop('DisplayName',None)
                    expected_link=beautify.link(links[0].get('Guid'),engine.get('GlobalNodeID'),boundary.GUID_SVC_COMPONENT_OUT,child.get('Guid'),modules.REFERENCE_PORT)
                    if beautify.normalized(actual,True)!=beautify.normalized(expected,True) or beautify.normalized(links[0])!=beautify.normalized(expected_link):continue
                    adapters.append(child);bindings.add(links[0])
                if node.get('Visibility') not in (None,'mvPrivate') or node.get('AccessModifier') not in (None,'amPrivate','private') or node.get('Name') or node.get('PublishedName'):reasons.append('api_or_identity_context')
                if node.findall('InputPorts/Item') or node.findall('OutputPorts/Item') or node.findall('Component/InputSockets/Item') or node.findall('Component/OutputSockets/Item'):reasons.append('interface_contract')
                component=node.find('Component');engine=node.find('Component/Engine');unit=inner.getparent()
                if node.get('VendorGuid')!=boundary.VENDOR_SUBMODEL or component is None or component.attrib or engine is None or dict(engine.attrib)!={XSI_TYPE:'TBGModelGenericComponentEngine'} or len(engine)!=1 or unit.attrib:reasons.append('unknown_or_execution_context')
                if set(node.attrib)-{'Guid','GlobalNodeID','VendorGuid','DisplayName','GenerateNodeTitle','Visibility','AccessModifier'} or set(child.tag for child in node)-{'InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts','Component','Position'}:reasons.append('unknown_node_context')
                if set(child.tag for child in component)-{'InputSockets','OutputSockets','Engine'} or set(child.tag for child in unit)-{'WorkFlow','ModelViews','Vendors'} or inner.attrib or set(child.tag for child in inner)-{'Nodes','Links','ServiceNodes','ServiceLinks','Annotations'}:reasons.append('unknown_container_context')
                if unit.findall('Vendors/Item') or unit.findall('ModelViews/*/Item'):reasons.append('catalog_or_view_context')
                if any(link not in bindings for link in inner.findall('ServiceLinks/Item')):reasons.append('control_or_unknown_service_context')
                services=inner.findall('ServiceNodes/Item')
                factories={GUID_INPUT_NODE:boundary.build_input_node([],identity),GUID_OUTPUT_NODE:boundary.build_output_node([],identity),GUID_VARS_NODE:boundary.build_variables_node(identity)}
                if len({service.get('Guid') for service in services})!=len(services):reasons.append('unknown_service_context')
                for service in services:
                    expected=factories.get(service.get('Guid'))
                    if expected is None:reasons.append('unknown_service_context');continue
                    expected=copy.deepcopy(expected)
                    if service.get('GlobalNodeID'):expected.set('GlobalNodeID',service.get('GlobalNodeID'))
                    else:expected.attrib.pop('GlobalNodeID',None)
                    boundary.adapt_native_service_template(expected,service)
                    actual=copy.deepcopy(service)
                    for value in (actual,expected):
                        for position in value.findall('Position'):value.remove(position)
                    if beautify.normalized(actual)!=beautify.normalized(expected):reasons.append('variables_or_service_context')
                if dependencies.archive_exclusions(index,module,identity):reasons.append('observed_or_reused_context')
                raw=len(children)-len(models)-len(adapters)
                if raw:reasons.append('ordinary_work_or_unknown_adapter')
                context_free=not reasons
                rows.append({'module':module,'parent_scope':scope,'id':identity,'business_models':len(models),'native_reference_adapters':len(adapters),'other_ordinary':raw,
                             'context_status':'context_free' if context_free else 'protected_or_unknown','context_reasons':sorted(set(reasons)),
                             'wrapping_chain':context_free and len(models)==1 and not raw,
                             'sole_root_shell':context_free and not scope and len(wf.findall('Nodes/Item'))==1 and bool(models) and not raw})
    return rows

def line_crosses(first, second):
    if set(first) & set(second):
        return False
    def orientation(a,b,c):
        return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    return orientation(*first,second[0])*orientation(*first,second[1]) < 0 and orientation(*second,first[0])*orientation(*second,first[1]) < 0


def text_model(metrics=None):
    import text_geometry
    return text_geometry.model(metrics)


NOTE_PADDING=16
NOTE_SAFETY=8


def note_measure(text,metrics):
    import text_geometry
    return text_geometry.nonnegative(metrics.width(text))


def note_lines(text,width,metrics,*,word_breaks=False):
    return list(metrics.wrap(text,width,word_breaks=word_breaks))


def preview_lines(metrics,*,word_breaks=False):
    @lru_cache(maxsize=256)
    def lines(text,width):
        return tuple(note_lines(text,width,metrics,word_breaks=word_breaks))
    return lines


def text_box(lines,metrics,spacing):
    import text_geometry
    box=metrics.box(lines,spacing)
    if len(box)!=4:raise ValueError('Invalid text estimate box')
    for value in box:text_geometry.nonnegative(value)
    if box[2]<box[0] or box[3]<box[1]:raise ValueError('Invalid text estimate box')
    return box


def compact_layout_scopes(layout_profiles):
    return {key for key, profile in (layout_profiles or {}).items() if profile.get('presentation') == 'compact'}


def note_fit(modules,metrics=None,lines=None,*,layout_profiles=None,compact_notes=()):
    import text_geometry
    compact_scopes = compact_layout_scopes(layout_profiles) if metrics is None and lines is None else set()
    compact_notes = set(map(tuple, compact_notes)) if metrics is None and lines is None else set()
    metrics=text_model(metrics);lines=lines or preview_lines(metrics)
    result=[]
    for module,root in modules.items():
        for scope,workflow in beautify.workflows(root).items():
            for note in workflow.findall('Annotations/Item'):
                _,_,width,height=beautify.geometry(beautify.position_element(note))
                text=note.get('Text','')
                if (module,scope) in compact_scopes or (module,scope,note.get('Guid')) in compact_notes:
                    text_width,text_height=text_geometry.compact_note_extent(text,width)
                    margin=NOTE_PADDING+NOTE_SAFETY
                    descriptor=text_geometry.compact_note_descriptor()
                    wrap='Markdown estimate with 8 model-px safety'
                else:
                    box=text_box(lines(text,width),metrics,4)
                    text_width,text_height=box[2:4]
                    margin=16
                    descriptor=metrics.descriptor()
                    wrap='Unicode cell estimate with 8 model-px safety; explicit newlines preserved'
                result.append({'module':module,'scope':scope,'id':note.get('Guid'),'text_width':text_width,'text_height':text_height,
                               'available_width':max(0,width-margin),'available_height':max(0,height-margin),
                               'fits':text_width<=width-margin and text_height<=height-margin,
                               'text_model':descriptor,'fit_basis':'conservative-estimate','wrap':wrap})
    return result


def final_check(package, required_notes=(), required_scopes=(), regular_scopes=None, common_notes=None,
                layout_profiles=None, *, compact_notes=()):
    _, data, modules = beautify.load(package)
    geometry=layered_layout.geometry_context(modules,data)
    # Workflows already enforce identity per scope; fixed native service GUIDs
    # intentionally recur in different scopes and are not global duplicates.
    views = {(module,scope):wf for module,root in modules.items() for scope,wf in beautify.workflows(root).items()}
    for key,guid in (common_notes or {}).items():
        if tuple(key) not in views or not any(note.get('Guid')==guid for note in views[tuple(key)].findall('Annotations/Item')):raise ValueError('Required common note identity missing')
        geometry['common_notes'][views[tuple(key)]]=guid
    regular=set(map(tuple,required_scopes if regular_scopes is None else regular_scopes))
    if not regular<=set(map(tuple,required_scopes)):raise ValueError('Regular layout obligations must be required scopes')
    if layout_profiles is not None and not isinstance(layout_profiles,dict):raise ValueError('Layout profiles must be a mapping')
    profiles=layout_profiles or {}
    if not isinstance(profiles,dict) or not set(profiles)<=regular:raise ValueError('Layout profiles must belong to required regular scopes')
    import adaptive_layout
    for profile in profiles.values():adaptive_layout.require_profile(profile)
    final_layouts=[]
    for key in required_scopes:
        if tuple(key) not in views: raise ValueError('Required final layout scope missing')
        if tuple(key) in profiles:
            metrics=layered_layout.validate_and_measure(views[tuple(key)],context=geometry,regular=tuple(key) in regular,check_reservations=True,profile=profiles[tuple(key)])
            final_layouts.append({'module':key[0],'scope':key[1],'profile':profiles[tuple(key)],'metrics':metrics})
        else:layered_layout.validate(views[tuple(key)],context=geometry,regular=tuple(key) in regular,check_reservations=True)
    compact_notes = set(map(tuple, compact_notes))
    if compact_notes:
        required_notes = tuple(map(tuple, required_notes))
        if not compact_notes <= set(required_notes):
            raise ValueError('Compact note presentation requires final note obligations')
    fit=note_fit(modules,layout_profiles=profiles,compact_notes=compact_notes)
    model_ids = {row['text_model']['id'] for row in fit}
    summary_model = fit[0]['text_model'] if len(model_ids)==1 else text_model().descriptor()
    measurement_basis = ('numerical XML geometry and per-scope compact Markdown or conservative Unicode estimate'
                         if 'markdown-compact' in model_ids else 'numerical XML geometry and conservative Unicode estimate')
    indexed={(row['module'],row['scope'],row['id']):row for row in fit}
    for key in required_notes:
        if tuple(key) not in indexed or not indexed[tuple(key)]['fits']:raise ValueError('Rewritten/new note clips beyond conservative text estimate: '+str(key))
    return {**({'layout_profiles':final_layouts} if final_layouts else {}),'valid':True,'source_sha256':beautify.file_hash(package),'quality':public_quality(package),'note_fit':fit,'pixel_fit_available':False,'font_metrics_available':False,'text_estimate_available':True,'text_model':summary_model,'fit_basis':'conservative-estimate','typography_confidence':'heuristic','native_typography_exact':False,'preview_available':True,'preview_format':'svg','measurement_basis':measurement_basis,'unavailable_checks':['Actual font, browser and native typography, widget geometry and routing remain unverified'],'note_fit_advisory':[row for row in fit if not row['fits']],'required_layout_scopes':[list(k) for k in required_scopes],'regular_layout_scopes':[list(k) for k in sorted(regular)],'preserved_layout_scopes':[list(k) for k in sorted(set(map(tuple,required_scopes))-regular)],'native_ui':False,'semantic_review_required':True}


def public_quality(package):
    result=quality(package);result.pop('snapshot_version',None)
    return result


RENDER_PAGE_SIDE = 4000
RENDER_PAGE_AREA = 16000000
RENDER_TOTAL_AREA = 512000000
RENDER_MAX_PAGES = 512


def render_budget(bounds, page_count, total_area):
    width,height = bounds[2]-bounds[0],bounds[3]-bounds[1]
    if not all(math.isfinite(value) for value in bounds) or width<0 or height<0:raise ValueError('Invalid render bounds')
    columns,rows = max(1,math.ceil(width/(RENDER_PAGE_SIDE-64))),max(1,math.ceil(height/(RENDER_PAGE_SIDE-96)))
    if (min(width,RENDER_PAGE_SIDE-64)+64)*(min(height,RENDER_PAGE_SIDE-96)+96) > RENDER_PAGE_AREA:
        raise ValueError('Offline render exceeds page area limit')
    page_count += columns*rows
    if page_count > RENDER_MAX_PAGES:raise ValueError('Offline render exceeds page count limit')
    total_area += (width+64*columns)*(height+96*rows)
    if total_area > RENDER_TOTAL_AREA:raise ValueError('Offline render exceeds total area limit')
    return columns,rows,page_count,total_area


def render(package, directory, root_only=False, scope_filter=None, *, layout_profiles=None, compact_notes=()):
    import text_geometry

    directory = Path(directory)
    if directory.exists() or directory.is_symlink():raise FileExistsError('Render directory already exists')
    _, data, modules = beautify.load(package)
    geometry_context=layered_layout.geometry_context(modules,data)
    metrics=text_model();lines=preview_lines(metrics)
    compact_scopes = compact_layout_scopes(layout_profiles)
    compact_notes = set(map(tuple, compact_notes))
    has_compact = False
    compact_line_count = compact_line_bytes = 0

    def append_compact_line(row):
        nonlocal compact_line_count, compact_line_bytes
        if not row[0] or not row[3]:
            return
        compact_line_count += 1
        compact_line_bytes += len(row[0].encode('utf8'))
        if compact_line_count > RENDER_MAX_PRIMITIVES or compact_line_bytes > RENDER_MAX_BYTES:
            raise ValueError('Offline render exceeds compact text budget')
        wrapped.append(row)

    prepared = []; page_count = 0; total_area = 0
    selected = [(module,root,scope,wf) for module,root in modules.items() for scope,wf in beautify.workflows(root).items()
                if not (root_only and scope) and (scope_filter is None or (module,scope) in scope_filter)]
    # Reject obvious geometric over-budget inputs before measuring author text.
    # Estimated text extents can enlarge occupied rectangles.
    coarse_pages = 0; coarse_area = 0
    for _,_,_,wf in selected:
        rectangles = [beautify.geometry(beautify.position_element(node)) if beautify.position_element(node) is not None else (0,0,160,96)
                      for node in wf.findall('Annotations/Item')]
        rectangles.extend(layered_layout.node_geometry(node,context=geometry_context)['occupied'] for tag in beautify.NODE_CONTAINERS for node in wf.findall(tag+'/Item'))
        bounds = [math.floor(min((rect[0] for rect in rectangles),default=0)),math.floor(min((rect[1] for rect in rectangles),default=0)),
                  math.ceil(max((rect[0]+rect[2] for rect in rectangles),default=800)),math.ceil(max((rect[1]+rect[3] for rect in rectangles),default=600))]
        _,_,coarse_pages,coarse_area = render_budget(bounds,coarse_pages,coarse_area)
    # Plan all views and all work before creating a directory or any canvas.
    for module,root,scope,wf in selected:
        items = []
        for tag in (*beautify.NODE_CONTAINERS, 'Annotations'):
            for node in wf.findall(tag + '/Item'):
                if tag == 'Annotations':
                    x,y,w,h = beautify.geometry(beautify.position_element(node)) if beautify.position_element(node) is not None else (0,0,160,96)
                    identity = node.get('Guid')
                    text = node.get('Text', '')
                    item = {'container': tag, 'id': identity, 'rect': (x, y, w, h)}
                    if (module, scope) in compact_scopes or (module, scope, identity) in compact_notes:
                        wrapped = []
                        ink_width, ink_height = text_geometry.compact_note_extent(text, w, emit_line=append_compact_line)
                        ink = (0, 0, ink_width, ink_height)
                        item.update(lines=wrapped, text_model='markdown-compact')
                        has_compact = True
                    else:
                        item['lines'] = lines(text, w)
                        ink = text_box(item['lines'], metrics, 4)
                    item['bbox'] = [min(x,x+8+ink[0])-2, min(y,y+8+ink[1])-2,
                                    max(x+w,x+8+ink[2])+2, max(y+h,y+8+ink[3])+2]
                    items.append(item)
                    continue
                geometry = layered_layout.node_geometry(node,context=geometry_context)
                x,y,w,h = geometry['occupied']; cx,cy,_,_ = geometry['caption']
                ink = text_box(geometry['label_lines'], metrics, 3)
                bounds = [min(x,cx+ink[0])-2, min(y,cy+ink[1])-2, max(x+w,cx+ink[2])+2, max(y+h,cy+ink[3])+2]
                items.append({'container':tag,'id':layered_layout.identity(node),'bbox':bounds,'geometry':geometry,
                              'model':node.find('Component/Engine/ModelUnit/WorkFlow') is not None})
        edges = [{'container':tag,'id':guid,'bbox':[min(start[0],end[0]-6)-2,min(start[1],end[1]-3)-2,
                   max(start[0],end[0])+2,max(start[1],end[1]+3)+2],'segment':(start,end)}
                 for tag,guid,start,end in layered_layout.segments(wf,context=geometry_context)]
        items = edges + items
        bounds = [math.floor(min((item['bbox'][0] for item in items),default=0)),
                  math.floor(min((item['bbox'][1] for item in items),default=0)),
                  math.ceil(max((item['bbox'][2] for item in items),default=800)),
                  math.ceil(max((item['bbox'][3] for item in items),default=600))]
        columns,rows,page_count,total_area = render_budget(bounds,page_count,total_area)
        prepared.append({'module':module,'scope':scope,'breadcrumb':breadcrumb(root,scope),'bbox':bounds,
                         'rows':rows,'columns':columns,'items':items,'pages':[]})
    # Serialize and enforce all resource budgets before creating output.
    paths=[];outputs={};serialized=0;primitive_count=0
    for index,view in enumerate(prepared):
        for row in range(view['rows']):
            for column in range(view['columns']):
                left,top=view['bbox'][0]+column*(RENDER_PAGE_SIDE-64),view['bbox'][1]+row*(RENDER_PAGE_SIDE-96)
                right,bottom=min(view['bbox'][2],left+RENDER_PAGE_SIDE-64),min(view['bbox'][3],top+RENDER_PAGE_SIDE-96)
                width,height=right-left+64,bottom-top+96
                visible=[item for item in view['items'] if item['bbox'][0]<right and item['bbox'][2]>left and item['bbox'][1]<bottom and item['bbox'][3]>top]
                markup,count=svg_page(visible,left,top,right,bottom,index,row,column,metrics)
                serialized+=len(markup);primitive_count+=count
                if serialized>RENDER_MAX_BYTES or primitive_count>RENDER_MAX_PRIMITIVES:raise ValueError('Offline render exceeds serialization/primitive budget')
                filename=f'view-{index:04d}-r{row:03d}-c{column:03d}.svg'
                outputs[filename]=markup
                import hashlib
                view['pages'].append({'file':filename,'row':row,'column':column,'viewport':[left,top,right,bottom],
                                      'size':[width,height],'sha256':hashlib.sha256(markup).hexdigest(),
                                      'visible_items':[[item['container'],item['id']] for item in visible]})
                paths.append({'module':view['module'],'scope':view['scope'],'breadcrumb':view['breadcrumb'],'file':filename,
                              'row':row,'column':column,'viewport':[left,top,right,bottom]})
        view['items']=manifest_items(view['items'],view['pages'])
    listing='<!doctype html><meta charset="utf-8"><title>Offline XML scenario views</title><h1>XML previews; native activation unverified</h1><p>Conservative Unicode estimates; source coordinates and coverage: <a href="manifest.json">manifest.json</a></p>'
    if has_compact:
        listing+='<p>Marked notes use the compact Markdown estimate. Native rendering is unverified.</p>'
    listing+=''.join(f'<h2>{html.escape(item["module"])} / {html.escape(item["breadcrumb"])}</h2><details><summary>Scoped ID</summary>{html.escape(item["scope"] or "ROOT")}</details><p>Page row {item["row"]+1}, column {item["column"]+1}; source viewport {item["viewport"]}</p><img style="max-width:100%" src="{item["file"]}">' for item in paths)
    manifest={'format_version':2,'renderer':'svg','units':'model-px','text_model':metrics.descriptor(),
              'source_sha256':beautify.file_hash(package),'views':prepared,'page_count':page_count,'total_area':total_area,
              'serialized_svg_bytes':serialized,'primitive_count':primitive_count,
              'limits':{'page_side':RENDER_PAGE_SIDE,'page_area':RENDER_PAGE_AREA,'total_area':RENDER_TOTAL_AREA,'page_count':RENDER_MAX_PAGES,
                        'serialized_bytes':RENDER_MAX_BYTES,'primitives':RENDER_MAX_PRIMITIVES},
              'implementation_sha256':{name:beautify.file_hash(Path(__file__).parent/name) for name in ('quality.py','text_geometry.py','layered_layout.py','beautify.py')},
              'root_only':root_only,'scope_filter':[list(key) for key in sorted(scope_filter)] if scope_filter is not None else None,'native_ui':False}
    if has_compact:
        manifest['compact_note_model'] = text_geometry.compact_note_descriptor()
    outputs['index.html']=listing.encode('utf8');outputs['manifest.json']=json.dumps(manifest,ensure_ascii=False,indent=2).encode('utf8')
    if sum(map(len,outputs.values()))>RENDER_MAX_BYTES:raise ValueError('Offline render exceeds serialized output budget')
    fit = (note_fit(modules, layout_profiles=layout_profiles, compact_notes=compact_notes)
           if compact_scopes or compact_notes else note_fit(modules, metrics, lines))
    directory.mkdir(parents=True,exist_ok=False)
    for filename,content in outputs.items():(directory/filename).write_bytes(content)
    return {'rendered_views':paths,'render_manifest':'manifest.json','page_count':page_count,'total_area':total_area,
            'text_model':metrics.descriptor(),'note_fit':fit,'native_ui':False}


RENDER_MAX_BYTES=64*1024*1024
RENDER_MAX_PRIMITIVES=1000000


def svg_page(items,left,top,right,bottom,index,row,column,metrics):
    # All author data goes through XML text serialization. Element/attribute
    # names and colors are constants; no source-controlled URLs or CSS.
    from xml.etree import ElementTree as ET
    width,height=right-left+64,bottom-top+96
    root=ET.Element('svg',xmlns='http://www.w3.org/2000/svg',width=str(width),height=str(height),viewBox=f'0 0 {width} {height}')
    count=1;byte_count=0
    def add(parent,tag,**attributes):
        nonlocal count
        count+=1
        if count>RENDER_MAX_PRIMITIVES:raise ValueError('Offline render exceeds primitive budget')
        for value in attributes.values():
            if isinstance(value,(int,float)) and not math.isfinite(value):raise ValueError('Nonfinite SVG geometry')
        return ET.SubElement(parent,tag,{key.replace('_','-'):str(value) for key,value in attributes.items()})
    add(root,'rect',x=0,y=0,width=width,height=height,fill='white')
    defs=add(root,'defs');clip=add(defs,'clipPath',id='viewport')
    add(clip,'rect',x=24,y=48,width=right-left,height=bottom-top)
    group=add(root,'g',clip_path='url(#viewport)');dx,dy=24-left,48-top
    reserved_x,reserved_y=layered_layout.CONTENT_LEFT+dx,layered_layout.CONTENT_TOP+dy
    add(group,'rect',x=0,y=48,width=max(0,min(width,reserved_x)),height=max(0,height-48),fill='#f8fafc')
    if reserved_y>48:add(group,'rect',x=0,y=48,width=width,height=min(height-48,reserved_y-48),fill='#f8fafc')
    def rect(parent,box,fill,stroke='#64748b'):
        x,y,w,h=box;add(parent,'rect',x=x+dx,y=y+dy,width=w,height=h,fill=fill,stroke=stroke)
    def set_text(node, line):
        nonlocal byte_count
        byte_count += len(line.encode('utf8'))
        if byte_count > RENDER_MAX_BYTES:raise ValueError('Offline render exceeds serialization budget')
        node.text = line

    def text(parent,x,y,lines,spacing):
        node=add(parent,'text',x=x,y=y,font_family='monospace',font_size=14,fill='#0f172a',**{'xml:space':'preserve'})
        for number,line in enumerate(lines):
            span=add(node,'tspan',x=x,y=y+metrics.descriptor()['line_height']+number*(metrics.descriptor()['line_height']+spacing))
            set_text(span, line)
    for item in items:
        tag=item['container']
        if 'segment' in item:
            start,end=item['segment'];sx,sy=start[0]+dx,start[1]+dy;ex,ey=end[0]+dx,end[1]+dy
            add(group,'line',x1=sx,y1=sy,x2=ex,y2=ey,stroke='#94a3b8' if tag=='Links' else '#b7791f',stroke_width=2)
            add(group,'polygon',points=f'{ex},{ey} {ex-6},{ey-3} {ex-6},{ey+3}',fill='#64748b')
        elif tag=='Annotations':
            rect(group,item['rect'],'#fff7d6')
            x,y,_,_=item['rect']
            if item.get('text_model') == 'markdown-compact':
                for line, indent, baseline, advance, line_height in item['lines']:
                    node = add(group, 'text', x=x+dx+8+indent, y=y+dy+8+baseline-3,
                               font_family='monospace', font_size=line_height-3, fill='#0f172a',
                               textLength=advance, lengthAdjust='spacingAndGlyphs', **{'xml:space':'preserve'})
                    set_text(node, line)
            else:
                text(group,x+dx+8,y+dy+8,item['lines'],4)
        else:
            geometry=item['geometry'];rect(group,geometry['body'],'#e2e8f0' if tag=='ServiceNodes' else '#dbeafe' if item['model'] else '#dcfce7')
            for port in geometry['ports']:rect(group,port['rect'],'#cbd5e1')
            x,y,_,_=geometry['caption'];text(group,x+dx,y+dy,geometry['label_lines'],3)
    text(root,16,0,[f'View {index+1}, page {row+1} x {column+1} - XML estimate'],0)
    return ET.tostring(root,encoding='utf-8',xml_declaration=True),count


def manifest_items(items,pages):
    # Reverse coverage once; list membership per item/page is quadratic for
    # overlapping objects. Duplicate keys conservatively share page coverage.
    coverage=defaultdict(list)
    for page in pages:
        for key in {tuple(identity) for identity in page['visible_items']}:
            coverage[key].append(page['file'])
    return [{key:item[key] for key in ('container','id','bbox','text_model') if key in item}
            | {'pages':coverage[item['container'],item['id']]} for item in items]
