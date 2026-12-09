"""Source-bound module labels and conservative whole-root-model partitioning.

The verifier reconstructs the complete forward contract from source and plan;
output receipts never authorize XML differences. Package payloads are not run.
"""
from collections import defaultdict
import copy
import hashlib
from io import BytesIO
import os
from pathlib import Path
import re
import tempfile
import zipfile

from lxml import etree
import beautify
import boundary
import dependencies
import layered_layout
import result_contracts
import completion

REFERENCE_VENDOR = 'f92b7fc7-d460-4881-9f20-fb75d6c8451f'
REFERENCE_PORT = '66c6387c-574a-3a7a-b4a2-8a711477953b'


def require(condition, message):
    if not condition: raise ValueError(message)


def label(value):
    require(isinstance(value, str) and value.strip() and len(value) <= 256 and not any(ord(c) < 32 for c in value), 'Nonempty module/integration display name required')
    return value


def validate(source, plan, *, _delivery_context=None):
    beautify.exact_keys(plan, ['operation', 'version', 'source_sha256', 'modules', 'moves', 'destination_placement', 'root_input_strategy','context_policy'], ['operation', 'source_sha256', 'modules', 'moves'])
    require(plan['operation'] == 'modules' and plan.get('version', 1) == 1, 'modules operation required')
    require(plan['source_sha256'] == beautify.file_hash(source), 'Source SHA256 mismatch')
    require(plan.get('destination_placement','integration') in ('integration','root'), 'UNKNOWN_DESTINATION_PLACEMENT')
    direct=plan.get('destination_placement')=='root'
    require('context_policy' not in plan or plan['context_policy']=='verified-subset' and direct and plan.get('root_input_strategy')=='preserve', 'VERIFIED_SUBSET requires root placement and preserving inputs')
    require('root_input_strategy' not in plan or direct and plan['root_input_strategy']=='preserve', 'ROOT_INPUT_STRATEGY requires preserve and explicit root placement')
    infos, data, roots = beautify.load(source)
    require(isinstance(plan['modules'], list) and plan['modules'] and isinstance(plan['moves'], list), 'modules and moves lists required')
    selected = {}; mapping = {}; names = set(); next_unit = 0
    reserved_prefixes = {name.partition('/')[0].casefold() for name in data if '/' in name}
    for root_id in roots:
        require(root_id + '/Info.xml' in data, 'Module Info.xml required')
        names.add(beautify.parse_xml(data[root_id + '/Info.xml']).get('Name'))
    for row in plan['modules']:
        beautify.exact_keys(row, ['id', 'create', 'moduleDisplayName', 'integrationDisplayName', 'results', 'completion'], ['id', 'moduleDisplayName'])
        identity = row['id']
        require(isinstance(identity, str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}', identity) and identity not in selected and identity != '__Archive', 'Invalid/duplicate/reserved module id')
        require('create' not in row or row['create'] is True, 'create must be true or omitted')
        label(row['moduleDisplayName'])
        if 'integrationDisplayName' in row: label(row['integrationDisplayName'])
        if row.get('create'):
            require(identity not in roots and not re.fullmatch(r'Unit_\d+', identity), 'New module local key collides with reserved module identity')
            require(direct or 'integrationDisplayName' in row, 'New module requires integrationDisplayName')
            while 'unit_' + str(next_unit) in reserved_prefixes:
                next_unit += 1
            mapping[identity] = 'Unit_' + str(next_unit)
            next_unit += 1
        else:
            require(identity in roots, 'Unknown existing module')
            mapping[identity] = identity
        selected[identity] = row
    moves = {}; homes = {(unit, n.get('Guid')):unit for unit, root in roots.items() for n in root.findall('WorkFlow/Nodes/Item')}
    for row in plan['moves']:
        beautify.exact_keys(row, ['source_module', 'id', 'target_module'], ['source_module', 'id', 'target_module'])
        origin, identity, target = row['source_module'], row['id'], row['target_module']
        require(isinstance(origin, str) and isinstance(identity, str) and isinstance(target, str), 'Move identities must be strings')
        require(origin in roots and origin in selected and target in selected and origin != mapping[target], 'Move requires selected distinct existing source and selected target')
        key = (origin, identity)
        require(key in homes and key not in moves and '/' not in identity, 'Unknown/duplicate/non-root move')
        node = roots[origin].find('WorkFlow/Nodes/Item[@Guid="' + identity + '"]')
        require(node.find('Component/Engine/ModelUnit/WorkFlow') is not None, 'Only materialized root submodels may move')
        if node.get('PublishedName') or node.get('Visibility') in ('mvPublic','mvProtected'):
            import operator_diagnostics as diagnostics
            raise diagnostics.Refusal('Published/protected moved trees are unsupported',diagnostics.evidence(
                'ROOT_PUBLISHED_API_ANCHORED',plan['source_sha256'],plan,[diagnostics.witness(origin,identity,node)]))
        moves[key] = mapping[target]; homes[key] = mapping[target]
    for identity, row in selected.items():
        actual = mapping[identity]
        if row.get('create'): require(actual in moves.values(), 'Empty new destination module')
        if identity in roots and any(unit == identity for unit, _ in moves):
            require(any(unit == identity and home == identity for (unit, _), home in homes.items()), 'Empty remaining source module')
    integration_modules=set() if direct else {target for (unit,identity),target in moves.items() if roots[unit].find('WorkFlow/Nodes/Item[@Guid="'+identity+'"]').get('DisplayName')!='__Archive'}
    for key,row in selected.items():
        if mapping[key] in integration_modules:require('integrationDisplayName' in row,'Incoming whole models require integrationDisplayName, including existing destinations')
    inherited=inherited_context(source,roots,moves,_delivery_context=_delivery_context) if moves else {'proofs':{},'components':set(),'overrides':set(),'bindings':[],'derived':[],'services':[],'all_services':[]}
    context = module_context(roots, moves, homes, plan, inherited['all_services']) if moves else {'allowed': set(), 'catalog_declarations': [], 'local_bindings': [], 'vendor_service_bindings': [], 'modelview_relocations': [], 'modelviews': [], 'retained_catalog_service_links': [], 'local_vendor_service_bindings': [], 'external_vendor_service_bindings': [], 'retained_variable_links': [], 'internal_integrations': set(),'report_observers': [],'documents': {}}
    require(not direct or not context['internal_integrations'], 'ROOT_CATALOG_CROSSING_UNSUPPORTED')
    if moves:
        report_observers(data, roots, context)
        if plan.get('context_policy') == 'verified-subset':
            import root_carriers
            references = root_carriers.local_native_references(data, roots, moves, homes)
            context['local_native_references'] = references
            for reference in references:
                context['allowed'].update(reference['allowed'])
        guards(data, roots, moves, homes,inherited,context,direct=direct,_plan=plan)
    injections=[];carriers=[]
    if direct and moves:
        if plan.get('root_input_strategy')=='preserve':
            import root_carriers
            carriers=root_carriers.prove(data,roots,homes,plan['source_sha256'],context=context)
            colocated_publishers = {row['source'] for row in context.get('local_native_references', ())}
            require(not any((row['module'], row['producer']) in colocated_publishers for row in carriers),
                    'LOCAL_NATIVE_REFERENCE_NEW_CROSSING: former publisher output must stay in its prospective module')
        else:
            import module_inputs
            injections=module_inputs.prove(data,roots,homes,plan['source_sha256'])
    result_proofs = result_contracts.prove_integrations(plan, roots, mapping, moves, integration_modules)
    completion_proofs=completion.prove_modules(plan,roots,mapping,moves,integration_modules)
    return {'completion_proofs':completion_proofs,'source_sha256': plan['source_sha256'], 'result_proofs': result_proofs, 'carriers':carriers, 'carrier_nodes':{}, 'injections':injections, 'infos': infos, 'data': data, 'roots': roots, 'selected': selected, 'module_map': mapping, 'moves': moves, 'homes': homes, 'names': names,'integration_modules':integration_modules,'inherited':inherited,'inherited_bindings':inherited['bindings'],'context':context}


def inherited_context(source,roots,moves, *, _delivery_context=None):
    import quality
    import archive
    views,proofs=archive.inherited_views(source,roots,_delivery_context=_delivery_context)
    selected={key:proof for key,proof in proofs.items() if (key[0],key[1].split('/')[0]) in moves}
    components=set();overrides=set()
    for (module,identity),proof in selected.items():
        scope,_,guid=identity.rpartition('/')
        component=beautify.node_map(beautify.workflows(roots[module])[scope])[guid].find('Component')
        require(set(component.attrib)<={boundary.XSI_TYPE,'ReferencedVendorGuid'},'Unknown attributes on inherited execution Component')
        components.add(component)
        for direction in ('Input','Output'):
            supported={port.get('Guid') for port in views[module,scope,guid].findall(direction+'Ports/Item')}
            for override in component.findall('InternalComponent/'+direction+'Sockets/Item'):
                if override.get('__baseGuid') in supported:overrides.add(override)
    _,_,resolution=quality.resolve(source,roots,delivery_context=_delivery_context)
    services=[row for row in resolution['external_vendor_service_bindings'] if row.get('kind') != 'wired_carrier_reference' and (row['module'],row['scope'].split('/')[0] if row['scope'] else row['target']) in moves]
    derived=[row for row in services if row['kind']=='derived_model']
    for (module,identity) in moves:
        owner=roots[module].find('WorkFlow/Nodes/Item[@Guid="'+identity+'"]')
        for node in owner.iter():
            if node.get('IsDerivedVendor')!='true' or node.find('Component/Engine/ModelUnit') is None:continue
            matches=[row for row in derived if row['module']==module and row['target']==node.get('Guid')
                     and beautify.node_map(beautify.workflows(roots[module])[row['scope']]).get(row['target']) is node]
            require(len(matches)==1,'Unproved inherited whole-owner binding/context')
            component=node.find('Component');components.add(component)
            overrides.update(element for element in component.iter() if '__baseGuid' in element.attrib)
    bindings=[archive.inherited_binding(proof) for key,proof in sorted(selected.items())]
    bindings.extend({key:value for key,value in row.items() if key not in ('index','link','global_source','source_port','target_port')} for row in derived)
    return {'proofs':selected,'components':components,'overrides':overrides,'bindings':bindings,'derived':derived,'services':services,'all_services':[row for row in resolution['external_vendor_service_bindings'] if row.get('kind') != 'wired_carrier_reference']}


def payload_hash(element):
    return hashlib.sha256(repr(beautify.normalized(element)).encode('utf-8')).hexdigest()


def module_placement(module, scope, moves, roots, plan):
    live, separator, catalog = scope.removeprefix('$catalog:').partition('|') if scope.startswith('$catalog:') else (scope, '', '')
    first = live.split('/')[0]
    home = moves.get((module, first), module)
    if home != module:
        node = roots[module].find('WorkFlow/Nodes/Item[@Guid="' + first + '"]')
        if node.get('DisplayName') != '__Archive' and plan.get('destination_placement')!='root':
            live = beautify.scoped(boundary.new_guid(plan['source_sha256'], 'module-integration', home), live)
    return home, '$catalog:' + live + separator + catalog if separator else live


def module_context(roots, moves, homes, plan, external_services=()):
    """Resolve actual XML only; never synthesize effective Exec/Loop payloads."""
    allowed = set(); catalogs = []; bindings = []; service = []; views = []; variables = []; observers = []; retained_services = []; local_services = []
    aliases = {}; units = {}; node_owners = {}; globals_index = defaultdict(list); internal = set()
    connection_index=None
    if plan.get('context_policy')=='verified-subset':
        import catalog_families
        connection_index=catalog_families.Index(roots)
    for module, root in roots.items():
        for unit, scope in dependencies.unit_scopes(root):
            units[module, scope] = unit
            for node in beautify.node_map(unit.find('WorkFlow')).values():
                node_owners[node] = (module, scope)
                allowed.update((node, key) for key in ('Guid', 'GlobalNodeID') if node.get(key))
                identity = node.get('GlobalNodeID') or (node.get('Guid') if not scope and node.getparent().tag == 'Nodes' else None)
                if identity: globals_index[identity].append(node)
            for item in unit.findall('Vendors/Item'):
                declaration = item.find('Vendor')
                require(declaration is not None and item.get('Guid'), 'Local catalog declaration identity missing')
                alias = declaration.get('DerivedComponentVendorGuid') or item.get('Guid')
                require(alias not in aliases, 'Local catalog alias missing/ambiguous')
                base = beautify.node_map(unit.find('WorkFlow')).get(declaration.get('BaseNodeGuid')) if declaration.get('BaseNodeGuid') else None
                if base is None and not scope and connection_index is not None and declaration.get('BaseNodeGuid'):
                    targets=root.findall('Connections/Nodes/Item[@Guid="'+declaration.get('BaseNodeGuid')+'"]')
                    if targets:
                        require(len(targets)==1 and connection_index.globals.get(declaration.get('BaseNodeGuid').casefold())=={targets[0]}
                                and targets[0].find('Component') is not None
                                and targets[0].find('Component').get(boundary.XSI_TYPE)=='TBGModelConnectionComponent'
                                and declaration.get('IsAutoGeneratedVendor')=='true' and not connection_index.callers(alias),
                                'VERIFIED_SUBSET_ROOT_CONNECTION_CATALOG_UNPROVED')
                        base=targets[0]
                component = base.find('Component') if base is not None else declaration.find('ModelComponent')
                require(component is not None and (base is not None or not declaration.get('BaseNodeGuid')), 'Local catalog base/embedded component missing: '+module+'/'+scope+' declaration='+str(item.get('Guid'))+' base='+str(declaration.get('BaseNodeGuid')))
                require(not any(key.lower() in ('basemoduleguid', 'basemoduleid', 'moduleguid', 'moduleid', 'unitname') for key in declaration.attrib), 'Unknown local catalog module context')
                row = {'module': module, 'scope': scope, 'guid': item.get('Guid'), 'alias': alias, 'base': declaration.get('BaseNodeGuid'),
                       'declaration_sha256': payload_hash(item), 'base_component_sha256': payload_hash(component)}
                catalogs.append(row); aliases[alias] = (row, item, base, component)
                allowed.update((item, key) for key in ('Guid',) if item.get(key))
                allowed.update((declaration, key) for key in ('BaseNodeGuid', 'DerivedComponentVendorGuid') if declaration.get(key))
    for (module, scope), unit in units.items():
        for node in beautify.node_map(unit.find('WorkFlow')).values():
            component = node.find('Component'); alias = component.get('ReferencedVendorGuid') if component is not None else None
            if alias not in aliases: continue
            row, item, base, base_component = aliases[alias]
            kind = component.get(boundary.XSI_TYPE)
            require(kind in ('TBGExecNodeComponent', 'TBGLoopComponent'), 'Unsupported local catalog instance type')
            fields = {boundary.XSI_TYPE, 'ReferencedVendorGuid'} | ({'LoopKind', 'GroupProcessingKind', 'GroupDataSourceSocketGuid', 'AppendIterationIdentifiers', 'IgnoreErrors'} if kind == 'TBGLoopComponent' else set())
            require(set(component.attrib) <= fields, 'Unknown local execution Component attributes')
            declaration_home, _ = module_placement(row['module'], row['scope'], moves, roots, plan)
            consumer_home, _ = module_placement(module, scope, moves, roots, plan)
            if item.get('Visibility') not in ('mvInternal', 'mvPublic'):
                require(item.get('Visibility') is None and item.find('Vendor').get('IsAutoGeneratedVendor') == 'true'
                        and row['module'] == module and row['scope'] == scope and consumer_home == module,
                        'Private/unknown local catalog access unsupported')
            if declaration_home != consumer_home:
                for ancestor in units[row['module'], row['scope']].iterancestors():
                    if ancestor.tag == 'Item' and ancestor.find('Component/Engine/ModelUnit') is not None:
                        require(ancestor.get('Visibility') in ('mvInternal', 'mvPublic'), 'Local catalog ancestor visibility missing')
                if declaration_home != row['module']: internal.add(declaration_home)
            if base is not None and not row['scope']:
                require(homes.get((row['module'], base.get('Guid')), row['module']) == row['module'], 'Root catalog base cannot leave its declaration owner')
            allowed.add((component, 'ReferencedVendorGuid'))
            for direction in ('Input', 'Output'):
                supported = {socket.get('Guid') for socket in base_component.findall(direction + 'Sockets/Item')}
                for override in component.findall('InternalComponent/' + direction + 'Sockets/Item'):
                    if '__baseGuid' not in override.attrib: continue
                    require(override.get('__baseGuid') in supported, 'Local override base socket missing')
                    allowed.add((override, '__baseGuid'))
            if component.get('GroupDataSourceSocketGuid'):
                require(component.get('GroupDataSourceSocketGuid') in {socket.get('Guid') for socket in base_component.findall('InputSockets/Item')}, 'Loop group socket missing')
            bindings.append({'module': module, 'scope': scope, 'node': node.get('Guid'), 'alias': alias,
                'declaration_module': row['module'], 'declaration_scope': row['scope'], 'declaration': row['guid'],
                'base': row['base'], 'kind': kind, 'component_sha256': payload_hash(component)})
        nodes = beautify.node_map(unit.find('WorkFlow'))
        for link in unit.findall('WorkFlow/ServiceLinks/Item'):
            edge = beautify.endpoints(link)
            if edge is None: continue
            consumer = nodes.get(edge[2]); component = consumer.find('Component') if consumer is not None else None
            alias = component.get('ReferencedVendorGuid') if component is not None else None
            if alias not in aliases: continue
            target_ports = [port for port in consumer.findall('ServiceInputPorts/Item') if port.get('Guid') == edge[3]]
            if len(target_ports) != 1 or target_ports[0].get('Name') != 'BaseNode': continue
            require(set(link.find('SourcePort').attrib) == {'NodeGuid', 'PortGuid'} and set(link.find('TargetPort').attrib) == {'NodeGuid', 'PortGuid'}, 'Unknown vendor service endpoint attributes')
            row, item, base, _ = aliases[alias]
            if base is None:
                # Some native embedded catalog snapshots contain a historical
                # global endpoint without a live node definition. Preserve only
                # that exact untouched catalog context; never infer a new base.
                require(scope.startswith('$catalog:') and module_placement(module, scope, moves, roots, plan) == (module, scope)
                        and module_placement(row['module'], row['scope'], moves, roots, plan) == (row['module'], row['scope'])
                        and component.get(boundary.XSI_TYPE) == 'TBGExecNodeComponent' and edge[1] == boundary.GUID_SVC_DEPENDENT_OUT,
                        'Unresolved embedded service context cannot move')
                require(all(module_placement(*node_owners[node], moves, roots, plan) == node_owners[node] for node in globals_index[edge[0]]),
                        'Retained catalog service observes moved global node')
                retained_services.append({'module': module, 'scope': scope, 'link': link.get('Guid'), 'global_source': edge[0],
                    'declaration_module': row['module'], 'declaration_scope': row['scope'], 'declaration': row['guid'],
                    'link_sha256': payload_hash(link), 'basis': 'unchanged embedded catalog snapshot; live base not inferred'})
                continue
            local_source = nodes.get(edge[0])
            if local_source is not None and edge[0] == row['base']:
                source_ports = [port for port in local_source.findall('ServiceOutputPorts/Item') if port.get('Guid') == edge[1]]
                require(len(source_ports) == 1 and source_ports[0].get('Name') == 'DependentNodeOutputPort', 'Local vendor service output port unsupported')
                # A scoped homonym remains the actual workflow endpoint; the
                # catalog alias independently resolves its own direct base.
                allowed.add((link.find('SourcePort'), 'NodeGuid'))
                local_services.append({'module': module, 'scope': scope, 'link': link.get('Guid'), 'source_module': module,
                    'source_owner': scope, 'base': edge[0], 'declaration_module': row['module'], 'declaration_scope': row['scope'],
                    'declaration': row['guid'], 'alias': alias, 'source_port': edge[1], 'target': edge[2], 'target_port': edge[3],
                    'link_sha256': payload_hash(link), 'source_component_sha256': payload_hash(local_source.find('Component'))})
                continue
            source_ports = [port for port in base.findall('ServiceOutputPorts/Item') if port.get('Guid') == edge[1]]
            require(len(source_ports) == 1 and source_ports[0].get('Name') == 'DependentNodeOutputPort', 'Vendor-base service output port unsupported')
            if edge[0] == base.get('Guid') and (nodes.get(edge[0]) is base or row['scope'] and not base.get('GlobalNodeID')):
                source_anchor = row['scope'].removeprefix('$catalog:').split('|')[0].split('/')[0]
                consumer_anchor = scope.removeprefix('$catalog:').split('|')[0].split('/')[0]
                source_home, _ = module_placement(row['module'], row['scope'], moves, roots, plan)
                consumer_home, _ = module_placement(module, scope, moves, roots, plan)
                require(row['module'] == module and source_anchor == consumer_anchor and source_home == consumer_home
                        and (edge[0] not in nodes or nodes[edge[0]] is base), 'Scoped vendor-base service cannot change relative owner')
                allowed.add((link.find('SourcePort'), 'NodeGuid'))
                local_services.append({'module': module, 'scope': scope, 'link': link.get('Guid'), 'source_module': row['module'],
                    'source_owner': row['scope'], 'base': row['base'], 'declaration': row['guid'], 'alias': alias,
                    'source_port': edge[1], 'target': edge[2], 'target_port': edge[3], 'link_sha256': payload_hash(link)})
                continue
            require(component.get(boundary.XSI_TYPE) == 'TBGExecNodeComponent', 'Global base service requires local Exec declaration')
            identity = base.get('GlobalNodeID') or (base.get('Guid') if not row['scope'] else None)
            require(identity == edge[0] and globals_index[identity] == [base], 'Global vendor-base service identity missing/ambiguous')
            source_ports = [port for port in base.findall('ServiceOutputPorts/Item') if port.get('Guid') == edge[1]]
            require(len(source_ports) == 1 and source_ports[0].get('Name') == 'DependentNodeOutputPort', 'Global vendor-base service output port unsupported')
            require(link.get('Guid') and len([candidate for candidate in unit.findall('WorkFlow/ServiceLinks/Item') if candidate.get('Guid') == link.get('Guid')]) == 1, 'Global vendor-base service link missing/ambiguous')
            allowed.add((link.find('SourcePort'), 'NodeGuid'))
            service.append({'module': module, 'scope': scope, 'link': link.get('Guid'), 'global_source': identity, 'source_module': row['module'],
                'source_owner': row['scope'], 'base': row['base'], 'declaration': row['guid'], 'alias': alias,
                'source_port': edge[1], 'target': edge[2], 'target_port': edge[3], 'link_sha256': payload_hash(link)})
        for container in beautify.LINK_CONTAINERS:
            for link in unit.findall('WorkFlow/' + container + '/Item'):
                edge = beautify.endpoints(link)
                if edge is None or edge[0] not in nodes or edge[2] not in nodes: continue
                source_kind, target_kind = ('OutputPorts', 'InputPorts') if container == 'Links' else ('ServiceOutputPorts', 'ServiceInputPorts')
                source_ports = [port for port in nodes[edge[0]].findall(source_kind + '/Item') if port.get('Guid') == edge[1]]
                target_ports = [port for port in nodes[edge[2]].findall(target_kind + '/Item') if port.get('Guid') == edge[3]]
                if len(source_ports) == len(target_ports) == 1:
                    allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
        opaque={beautify.scoped(row['scope'],row['target']) for row in external_services if row['module']==module and row['kind']=='derived_model'}
        if any(scope==owner or scope.startswith(owner+'/') for owner in opaque):continue
        modelviews = unit.find('ModelViews')
        if modelviews is None: continue
        viewer_nodes = modelviews.findall('Nodes/Item'); links = modelviews.findall('Links/Item')
        require(len({node.get('Guid') for node in viewer_nodes}) == len(viewer_nodes) and all(node.get('Guid') for node in viewer_nodes), 'ModelViews identities ambiguous')
        require(len({link.get('Guid') for link in links}) == len(links) and all(link.get('Guid') for link in links), 'ModelViews link identities ambiguous')
        handled = set()
        for viewer in viewer_nodes:
            allowed.add((viewer, 'Guid'))
            incoming = [link for link in links if beautify.endpoints(link) and beautify.endpoints(link)[2] == viewer.get('Guid')]
            destinations = set()
            for link in incoming:
                edge = beautify.endpoints(link); producer = nodes.get(edge[0])
                require(producer is not None and len([port for port in producer.findall('OutputPorts/Item') if port.get('Guid') == edge[1]]) == 1
                        and len([port for port in viewer.findall('InputPorts/Item') if port.get('Guid') == edge[3]]) == 1, 'ModelViews producer/port unresolved')
                if not scope and (module, edge[0]) in moves:
                    home = moves[module, edge[0]]
                    destinations.add((home, '' if producer.get('DisplayName') == '__Archive' or plan.get('destination_placement')=='root' else boundary.new_guid(plan['source_sha256'], 'module-integration', home)))
                else: destinations.add(module_placement(module, scope, moves, roots, plan))
                handled.add(link)
                allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
            observers.append({'module': module, 'scope': scope, 'id': viewer.get('Guid'), 'observer_sha256': payload_hash(viewer), 'links': [{'id': link.get('Guid'), 'sha256': payload_hash(link)} for link in incoming]})
            require(len(destinations) <= 1, 'ModelViews producers would split owners')
            if incoming and not scope and destinations != {(module, scope)}:
                home, target = next(iter(destinations))
                views.append({'module': module, 'scope': scope, 'id': viewer.get('Guid'), 'to_module': home, 'to_scope': target,
                              'index': viewer.getparent().index(viewer), 'links': [{'id': link.get('Guid'), 'index': link.getparent().index(link)} for link in incoming]})
        require(handled == set(links), 'ModelViews links are not closed')
    for module, root in roots.items():
        services = beautify.node_map(root.find('WorkFlow'))
        proven = set()
        for link in root.findall('WorkFlow/Links/Item'):
            edge = beautify.endpoints(link)
            if edge is None or (module, edge[0]) in homes: continue
            source = services.get(edge[0]); target = services.get(edge[2])
            port = beautify.port_info(target, edge[3], 'Input') if target is not None else None
            outputs = [socket for socket in source.findall('Component/OutputSockets/Item') if socket.get('Guid') == edge[1]] if source is not None else []
            package=(plan.get('context_policy')=='verified-subset' and source is not None
                     and edge[0]==boundary.GUID_VARS_NODE and edge[1]==boundary.GUID_VARS_PACKAGE_PORT
                     and source.get('VendorGuid')==boundary.VENDOR_VARIABLES_NODE and len(outputs)==1
                     and outputs[0].find('Socket') is not None and not len(outputs[0].find('Socket'))
                     and dict(outputs[0].find('Socket').attrib)=={boundary.XSI_TYPE:'TBGModelVariablesOutputSocket'})
            require(source is not None and source.getparent().tag == 'ServiceNodes' and port is not None and port['kind'] == 'V'
                    and homes.get((module, edge[2])) == module and (package or edge[1] == boundary.GUID_VARS_USER_PORT
                    and len(outputs) == 1 and outputs[0].find('Socket/Variables/Elements') is not None), 'Unsupported/crossing root variable route')
            proven.add(source)
            variables.append({'module': module, 'link': link.get('Guid'), 'source': edge[0], 'source_port': edge[1], 'target': edge[2], 'target_port': edge[3], 'link_sha256': payload_hash(link)})
            allowed.update(((link.find('SourcePort'), 'NodeGuid'), (link.find('TargetPort'), 'NodeGuid')))
        for node in root.findall('WorkFlow/ServiceNodes/Item'):
            require(not node.findall('.//Variables/Elements/*') or node in proven, 'Unproved nonempty root variable context')
    for row in external_services:
        link=next(item for unit,scope in dependencies.unit_scopes(roots[row['module']]) if scope==row['scope'] for item in unit.findall('WorkFlow/ServiceLinks/Item') if item.get('Guid')==row['link'])
        allowed.add((link.find('SourcePort'),'NodeGuid'))
    import carrier_projection
    for reference in carrier_projection.native_reference_proofs(roots):
        allowed.add((reference['engine'], 'GlobalNodeID'))
        allowed.add((reference['binding'].find('SourcePort'), 'NodeGuid'))
    return {'allowed': allowed, 'catalog_declarations': catalogs, 'local_bindings': bindings, 'vendor_service_bindings': service,
            'modelview_relocations': views, 'modelviews': observers, 'retained_catalog_service_links': retained_services, 'local_vendor_service_bindings': local_services, 'external_vendor_service_bindings':list(external_services), 'retained_variable_links': variables, 'internal_integrations': internal}


def report_observers(data, roots, context):
    context['report_observers'] = []; context['documents'] = {}
    import report_identity
    document,rows=report_identity.native(data,roots)
    if document is None:return
    context['documents']['Reports.xml']=document
    for row in rows:
        module,scope,viewer,item=row['module'],row['scope'],row['viewer'],row['item']
        observers=[row for row in context['modelviews'] if row['module']==module and row['scope']==scope and row['id']==viewer.get('Guid')]
        require(len(observers)==1,'Report observer inside opaque inherited ModelUnit requires separate proof')
        observer=observers[0]
        context['allowed'].add((item, 'ViewGlobalNodeId'))
        context['report_observers'].append({'module': module, 'scope': scope, 'id': viewer.get('Guid'), 'report': item.get('Guid'),
            'view_identity': viewer.get('Guid'), 'observer_sha256': observer['observer_sha256'], 'links': observer['links']})


def guard_root_variable_access(element, owner, values, root_names):
    if not root_names: return
    local = set()
    for workflow in (parent for parent in element.iterancestors() if parent.tag == 'WorkFlow' and owner in parent.iterancestors()):
        local.update(item.get('Name', '').casefold() for item in workflow.findall('ServiceNodes/Item//Variables/Elements/Item'))
        unit = workflow.getparent()
        component = unit.getparent().getparent() if unit.tag == 'ModelUnit' else None
        if component is not None:
            local.update(item.get('Name', '').casefold() for item in component.findall('InputSockets/Item/Socket/Variables/Elements/Item'))
    for value in values:
        for match in re.finditer(r'(?<!\w)Var\s*(?:\.\s*([^\W\d][\w]*)|\[\s*([\'\"])(.*?)\2\s*\])', value, re.I):
            name = (match.group(1) or match.group(3)).casefold()
            require(name not in root_names or name in local, 'Moved code reads unbound root variable context')
        for match in re.finditer(r'(?<!\w)Var\s*\[([^\]]*)\]', value, re.I):
            require(re.fullmatch(r"\s*(['\"]).*?\1\s*", match.group(1)) is not None, 'Dynamic variable context in moved tree unsupported')


def observer_identity(value):
    # UUID spelling is case-insensitive; arbitrary source names remain exact.
    return value.casefold() if dependencies.UUID.fullmatch(value) else value


def guards(data, roots, moves, homes,inherited,context, *, direct=False, _plan=None):
    subset=(_plan or {}).get('context_policy')=='verified-subset'
    if subset:
        for module,guid in moves:
            node=roots[module].find('WorkFlow/Nodes/Item[@Guid="'+guid+'"]')
            require(not node.findall('.//Vendors/Item/Vendor[@IsAutoGeneratedVendor="true"]'), 'VERIFIED_SUBSET_LOCAL_CATALOG_ANCHORED')
    # Empty package/root variable contexts are proved. Locals inside intact moved
    # trees are retained, including native ControlVarsDelimeter and values.
    if 'Variables.xml' in data and not subset:
        require(not beautify.parse_xml(data['Variables.xml']).findall('.//Elements/*'), 'Nonempty package variables unsupported for module split')
    # Every original root node remains materialized, without implicit wrapping.
    affected = {origin for origin, _ in moves} | set(moves.values())
    for unit in sorted(affected & roots.keys()):
        raw=[n for n in roots[unit].findall('WorkFlow/Nodes/Item') if n.find('Component/Engine/ModelUnit/WorkFlow') is None]
        if raw and _plan is not None:
            import operator_diagnostics as diagnostics
            raise diagnostics.Refusal('Split requires materialized root models; run planned structure first',diagnostics.evidence(
                'STRUCTURE_MATERIALIZATION_REQUIRED',_plan['source_sha256'],_plan,[diagnostics.witness(unit,n.get('Guid'),n) for n in raw]))
        require(not raw, 'Split requires materialized root models; run planned structure first')
    # Cross-module quotient must remain acyclic even when original node graph is not.
    edges = set(); reverse_cuts=[]
    for unit, root in roots.items():
        for tag in beautify.LINK_CONTAINERS:
            for item in root.findall('WorkFlow/' + tag + '/Item'):
                edge = beautify.endpoints(item)
                require(edge is not None, 'Unknown root link contract')
                source, source_port, target, target_port = edge
                if any(row['module'] == unit and row['link'] == item.get('Guid') for row in context['retained_variable_links']): continue
                a, b = homes.get((unit, source), unit), homes.get((unit, target), unit)
                if tag == 'ServiceLinks': require(a == b == unit, 'Root control/service dependency crossing unsupported')
                if tag == 'Links':
                    require((unit, source) in homes and (unit, target) in homes, 'Root boundary link unsupported')
                    if a != b:
                        producer = root.find('WorkFlow/Nodes/Item[@Guid="' + source + '"]')
                        consumer = root.find('WorkFlow/Nodes/Item[@Guid="' + target + '"]')
                        require(beautify.port_info(producer, source_port, 'Output') is not None and beautify.port_info(consumer, target_port, 'Input') is not None, 'Missing crossing port')
                        require(beautify.port_info(consumer, target_port, 'Input')['kind'] == 'T', 'Only table cross-module inputs supported')
                        if any(row['module']==unit and row['scope']=='' and row['target']==source for row in inherited['derived']):
                            import external_references
                            external_references.require_endpoint(producer,source_port,'Output')
                        output_contract(producer)
                        require(a == unit or producer.get('GlobalNodeID') or direct, 'Implicit-root producer cannot leave ROOT while feeding another module')
                        if b==unit:reverse_cuts.append((unit,source,target))
                        require(producer.get('Visibility') in (None, 'mvPrivate', 'mvProtected', 'mvInternal', 'mvPublic'), 'Unknown producer visibility')
                        edges.add((a, b))
    if subset:
        graph=defaultdict(set)
        for module,root in roots.items():
            nodes=beautify.node_map(root.find('WorkFlow'))
            for tag in beautify.LINK_CONTAINERS:
                for item in root.findall('WorkFlow/'+tag+'/Item'):
                    edge=beautify.endpoints(item)
                    if edge and edge[0] in nodes and edge[2] in nodes:graph[module,edge[0]].add((module,edge[2]))
        for reference in context.get('local_native_references', ()):
            owner = reference['module'], reference['scope'].split('/', 1)[0]
            graph[reference['source']].add(owner)
        for component in beautify.cyclic_components(graph):
            require(not set(component)&set(moves),'VERIFIED_SUBSET cyclic moved-node prerequisite graph')
    pending = set() if subset else set(affected)
    while pending:
        leaves = {n for n in pending if not any(a in pending and b == n for a, b in edges)}
        require(leaves, 'Cyclic module quotient graph unsupported')
        pending -= leaves
    require(not reverse_cuts or direct,'Cross-module reference into untouched ROOT consumer unsupported; retain producer with its consumer')
    # No outside observers or context bindings can be silently retargeted.
    moved_owners = {element:node for (unit, identity) in moves for node in [roots[unit].find('WorkFlow/Nodes/Item[@Guid="' + identity + '"]')] for element in node.iter()}
    for row in context['modelview_relocations']:
        viewer = roots[row['module']].find('ModelViews/Nodes/Item[@Guid="' + row['id'] + '"]')
        moved_owners.update((element, viewer) for element in viewer.iter())
    moved_elements = set(moved_owners)
    local_id_sets = {node:{v for n in node.iter() for key in ('Guid','GlobalNodeID') for v in [n.get(key)] if v} for node in set(moved_owners.values())}
    # A scoped Guid (or an arbitrary descendant attribute) cannot declare a
    # package global identity. Only actual node definitions enter this domain.
    global_ids = {element.get(key) for element, key in context['allowed'] if key == 'GlobalNodeID'}
    global_ids.update(node.get('GlobalNodeID') or node.get('Guid') for root in roots.values()
                      for node in root.findall('WorkFlow/Nodes/Item') + root.findall('Connections/Nodes/Item'))
    global_ids.discard(None)
    local_global_ids = {node: {element.get('GlobalNodeID') for element in node.iter() if (element, 'GlobalNodeID') in context['allowed']}
                        for node in set(moved_owners.values())}
    moved_labels = {node.get(key) for node in set(moved_owners.values()) for key in ('Name','DisplayName')} - {None,''}
    label_matcher = re.compile(r'(?<![\w-])(?:'+'|'.join(re.escape(v) for v in sorted(moved_labels,key=lambda v:(-len(v),v)))+r')(?![\w-])') if moved_labels else None
    moved_ids = {v for element in moved_elements if element.tag == 'Item' and element.find('Component') is not None for k in ('Guid', 'GlobalNodeID') for v in [element.get(k)] if v and v not in beautify.SERVICE_IDS}
    moved_ids.update(row['id'] for row in context['modelview_relocations'])
    moved_ids.update(element.get(key) for element in moved_elements if element.tag == 'Item' and element.getparent().tag == 'Nodes' and element.getparent().getparent().tag == 'ModelViews' for key in ('Guid', 'GlobalNodeID') if element.get(key))
    for row in context['catalog_declarations']:
        item = next(item for unit,scope in dependencies.unit_scopes(roots[row['module']]) if scope == row['scope'] for item in unit.findall('Vendors/Item') if item.get('Guid') == row['guid'])
        if item in moved_elements: moved_ids.update((row['guid'], row['alias']))
    known_ids = {n.get(k) for root in roots.values() for n in root.findall('.//Item') if n.find('Component') is not None for k in ('Guid', 'GlobalNodeID')} - {None} - beautify.SERVICE_IDS
    known_ids.update(value for row in context['catalog_declarations'] for value in (row['guid'], row['alias']))
    known_ids.update(node.get(key) for root in roots.values() for node in root.findall('.//ModelViews/Nodes/Item') for key in ('Guid', 'GlobalNodeID') if node.get(key))
    connection_ids = {n.get(k) for root in roots.values() for n in root.findall('Connections/Nodes/Item') for k in ('Guid', 'GlobalNodeID')} - {None}
    local_id_sets={node:{observer_identity(value) for value in values} for node,values in local_id_sets.items()}
    local_global_ids={node:{observer_identity(value) for value in values if value is not None} for node,values in local_global_ids.items()}
    global_ids={observer_identity(value) for value in global_ids}
    moved_ids={observer_identity(value) for value in moved_ids}
    known_ids={observer_identity(value) for value in known_ids}
    connection_ids={observer_identity(value) for value in connection_ids}
    identifiers = known_ids | connection_ids | moved_ids
    matcher = re.compile(r'(?<![\w-])(?:' + '|'.join('(?i:'+re.escape(i)+')' if dependencies.UUID.fullmatch(i) else re.escape(i) for i in sorted(identifiers,key=lambda v:(-len(v),v))) + r')(?![\w-])') if identifiers else None
    aliases = set(roots) | {beautify.parse_xml(data[u + '/Info.xml']).get(key) for u in roots for key in ('Name','DisplayName')}
    root_variable_names = {root: {item.get('Name', '').casefold() for item in root.findall('WorkFlow/ServiceNodes/Item//Variables/Elements/Item')} for root in roots.values()}
    for name, payload in data.items():
        if not name.endswith('.xml'): continue
        document = roots.get(name[:-9]) if name.endswith('/Unit.xml') else None
        if document is None: document = context.get('documents', {}).get(name)
        if document is None: document = beautify.parse_xml(payload)
        for element in document.iter():
            if not isinstance(element.tag, str): continue
            metadata = element.tag in ('Annotations', 'Info') or any(p.tag == 'Annotations' for p in element.iterancestors())
            if metadata: continue
            if element in moved_elements:
                require(element.get('Scope') is None, 'Unknown scope binding in moved tree')
                local_ids = local_id_sets[moved_owners[element]]
                if element.tag == 'Engine' and element.get(boundary.XSI_TYPE) == 'TBGReferenceNodeComponentEngine':
                    require((element, 'GlobalNodeID') in context['allowed'] or observer_identity(element.get('GlobalNodeID', '')) in local_global_ids[moved_owners[element]],
                            'Unsupported native reference context in moved tree')
                values = [v for k, v in element.attrib.items() if k not in ('Name', 'DisplayName') and (element, k) not in context['allowed']] + [element.text or '', element.tail or '']
                require(not any(key.lower() in ('basemoduleguid','basemoduleid','moduleguid','moduleid','unitname','referencedvendorguid','__baseguid') and not ((element,key) in context['allowed'] or key=='ReferencedVendorGuid' and element in inherited['components'] or key=='__baseGuid' and element in inherited['overrides']) for key in element.attrib), 'Unknown inherited/module-relative binding in moved tree')
                require(not any(re.search(r'(?<!\w)Var\s*(?:\.|\[)\s*[\'\"]?(?:System|Session|Package|User|Module)(?!\w)', value, re.I) for value in values), 'Global variable context in moved tree unsupported')
                guard_root_variable_access(element, moved_owners[element], values, root_variable_names.get(document, set()))
                observed = {observer_identity(match.group()) for value in values for match in matcher.finditer(value)} if matcher else set()
                require(not observed & (global_ids - local_global_ids[moved_owners[element]]), 'Outside global identity observation in moved tree')
                require(not observed & ((known_ids - local_ids) | connection_ids), 'Outside observer/Connection dependency in moved tree')
                require(not any(alias and (alias + '.' in v or alias + '/' in v or alias + '\\' in v) for alias in aliases for v in values), 'Module-relative context in moved tree unsupported')
            else:
                values = [v for k,v in element.attrib.items() if k not in ('Name', 'DisplayName') and (element, k) not in context['allowed']] + [element.text or '', element.tail or '']
                observed = {observer_identity(match.group()) for value in values for match in matcher.finditer(value)} if matcher else set()
                require(not observed & moved_ids, 'Outside observer of moved tree unsupported: ' + name + ' ' + document.getroottree().getpath(element) + ' ' + ','.join(sorted(observed & moved_ids)))
                # A known native file attribute is a resource literal, never a
                # model-name observer. It remains in identity/context scans.
                import archive
                owner=element.getparent()
                literal=(element.tag=='Engine' and element.get(beautify.XSI_TYPE) in archive.FILE_ENGINES
                         and owner is not None and owner.tag=='Component' and owner.getparent() is not None
                         and archive.VENDOR_ENGINES.get(owner.getparent().get('VendorGuid'))==element.get(beautify.XSI_TYPE)
                         and archive.literal_file(element.get('FileName')))
                name_values=[v for k,v in element.attrib.items() if k not in ('Name','DisplayName') and (element,k) not in context['allowed'] and not (literal and k=='FileName')]+[element.text or '',element.tail or '']
                require(not label_matcher or not any(label_matcher.search(value) for value in name_values), 'Outside name observer of moved tree unsupported: '+name)
    for unit, root in roots.items():
        archives = [homes[unit, n.get('Guid')] for n in root.findall('WorkFlow/Nodes/Item') if n.get('DisplayName') == '__Archive']
        for target in archives:
            count = sum(n.get('DisplayName') == '__Archive' and homes[u, n.get('Guid')] == target for u,r in roots.items() for n in r.findall('WorkFlow/Nodes/Item'))
            require(count <= 1, 'Destination __Archive collision; never merge original trees')


def output_contract(producer):
    ports = producer.findall('OutputPorts/Item'); sockets = producer.findall('Component/OutputSockets/Item')
    require(ports and [p.get('Guid') for p in ports] == [p.get('Guid') for p in sockets] and len({p.get('Guid') for p in ports}) == len(ports), 'Producer output order/identity mismatch')
    require(all(s.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T', 'out'] and s.find('Socket') is not None and 'ModelOutputSocket' in s.find('Socket').get(boundary.XSI_TYPE, '') for s in sockets), 'Only native table model outputs supported')
    return ports, sockets


def reference(producer, guid):
    ports, sockets = output_contract(producer)
    item = etree.Element('Item', Guid=guid, VendorGuid=REFERENCE_VENDOR, OriginalVendorGuid=REFERENCE_VENDOR, IsSealedVendor='true')
    if producer.get('DisplayName') is not None: item.set('DisplayName', producer.get('DisplayName'))
    etree.SubElement(item, 'InputPorts'); output = etree.SubElement(item, 'OutputPorts')
    output.extend(copy.deepcopy(p) for p in ports)
    boundary.build_service_ports(item, 'submodel')
    etree.SubElement(item.find('ServiceInputPorts'), 'Item', Guid=REFERENCE_PORT, Name='NodeReference', DisplayName='Ссылка на узел')
    component = etree.SubElement(item, 'Component', {boundary.XSI_TYPE: 'TBGReferenceNodeComponent'})
    inputs = etree.SubElement(component, 'InputSockets')
    node_reference = etree.SubElement(inputs, 'Item', Guid=REFERENCE_PORT, Name='NodeReference', DisplayName='Ссылка на узел')
    socket = etree.SubElement(node_reference, 'Socket', {boundary.XSI_TYPE: 'TBGModelInputSocket'})
    etree.SubElement(socket, 'Constraints')
    outputs = etree.SubElement(component, 'OutputSockets')
    for port in ports:
        socket = etree.SubElement(outputs, 'Item', **dict(port.attrib))
        etree.SubElement(socket, 'Socket', {boundary.XSI_TYPE: 'TBGModelOutputSocket', 'Virgin': 'true'})
    etree.SubElement(component, 'Engine', {boundary.XSI_TYPE: 'TBGReferenceNodeComponentEngine', 'GlobalNodeID': producer.get('GlobalNodeID') or producer.get('Guid')})
    types = etree.SubElement(component, 'SocketTypes', Count=str(len(sockets)))
    for socket in sockets: etree.SubElement(types, 'I').text = socket.get('SocketDefVendorGuid')
    etree.SubElement(item, 'Position', Left='0', Top='0')
    return item


def register_index_unit(items, data, unit, item=None):
    if item is None:
        item = etree.SubElement(items, 'Item')
    base = '\\' + unit.replace('/', '\\')
    item.set('BasePath', base)
    for tag in ('Info', 'Unit'):
        if item.find(tag) is None and unit + '/' + tag + '.xml' in data:
            etree.SubElement(item, tag, XMLFile=base + '\\' + tag + '.xml')


def rebuild(source, plan, *, _delivery_context=None):
    state = validate(source, plan,_delivery_context=_delivery_context); data = state['data']; roots = state['roots']; mapping = state['module_map']
    provenance=dependencies.object_locations(roots)
    original_edges = {unit:list(root.findall('WorkFlow/Links/Item')) for unit,root in roots.items()} if state['moves'] else {}
    result = dict(data); changed_units = set(); changed_info = set(); refs = {}; flows = {}; integrations = {}
    for key, row in state['selected'].items():
        unit = mapping[key]
        if row.get('create'):
            root = etree.Element('Unit',nsmap=boundary.NSMAP); wf = etree.SubElement(root, 'WorkFlow', {boundary.XSI_TYPE: 'TBGPackageModelWorkFlow'})
            for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations'): etree.SubElement(wf, tag)
            wf.find('ServiceNodes').append(boundary.build_variables_node(plan['source_sha256'] + unit))
            views = etree.SubElement(root, 'ModelViews')
            for tag in ('Nodes', 'Links'): etree.SubElement(views, tag)
            roots[unit] = root; flows[unit]=wf
            number = 1
            while 'Unit' + str(number) in state['names']: number += 1
            name = 'Unit' + str(number); state['names'].add(name)
            require(re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',name), 'Invalid generated module Name')
            info = etree.Element('Info', Name=name, Guid=boundary.new_guid(plan['source_sha256'], 'module', unit), DisplayName=row['moduleDisplayName'])
            changed_units.add(unit); changed_info.add(unit); result[unit + '/Info.xml'] = beautify.serialize(info)
        else:
            flows[unit] = roots[unit].find('WorkFlow')
            info = beautify.parse_xml(data[unit + '/Info.xml'])
            if info.get('DisplayName') != row['moduleDisplayName']:
                info.set('DisplayName', row['moduleDisplayName']); result[unit + '/Info.xml'] = beautify.serialize(info); changed_info.add(unit)
        if unit in state['integration_modules']:
            guid = boundary.new_guid(plan['source_sha256'], 'module-integration', unit)
            containers = [etree.Element(tag) for tag in ('Nodes', 'Links', 'ServiceNodes', 'ServiceLinks', 'Annotations')]
            containers[2].extend([boundary.build_input_node([], guid), boundary.build_output_node([], guid), boundary.build_variables_node(guid)])
            integration = boundary.build_submodel_item(guid, boundary.new_guid(guid, 'global'), row['integrationDisplayName'], [], [], *containers)
            roots[unit].find('WorkFlow/Nodes').append(integration);integrations[unit]=integration
            flows[unit]=integration.find('Component/Engine/ModelUnit/WorkFlow')
    node_objects = {(unit,n.get('Guid')):n for unit, root in roots.items() for n in root.findall('WorkFlow/Nodes/Item')}
    if state['injections']:
        import module_inputs
        module_inputs.inject(state['injections'],node_objects,layout=False)
        changed_units.update({row['module'] for row in state['injections']}|{row['target_module'] for row in state['injections']})
    for (unit, identity), target in state['moves'].items():
        node = node_objects[unit, identity]; node.getparent().remove(node)
        owner = roots[target].find('WorkFlow') if node.get('DisplayName') == '__Archive' else flows[target]
        require(node.get('Guid') not in beautify.node_map(owner), 'Destination scoped node GUID collision')
        owner.find('Nodes').append(node); changed_units.update((unit, target))
    for origin, edges in original_edges.items():
        wf = roots[origin].find('WorkFlow')
        for edge in edges:
            if any(row['link'] is edge for row in state['injections']):continue
            if any(row['module'] == origin and row['link'] == edge.get('Guid') for row in state['context']['retained_variable_links']): continue
            a, p, b, _ = beautify.endpoints(edge); source_home = state['homes'][origin, a]; target_home = state['homes'][origin, b]
            if source_home == target_home == origin: continue
            target_flow = flows[target_home] if target_home in flows else roots[target_home].find('WorkFlow')
            # Archive roots are independent and cannot acquire hidden dependencies.
            require(node_objects[origin,b].get('DisplayName') != '__Archive', '__Archive crossing dependency unsupported')
            if source_home != target_home:
                if state['carriers']:
                    import root_carriers
                    rows=[row for row in state['carriers'] if (row['module'],row['producer'],row['target_module'])==(origin,a,target_home)]
                    require(rows, 'ROOT_CARRIER_PROOF_MISSING')
                    guid=rows[0]['carrier'];producer=node_objects[origin,a]
                    if guid not in state['carrier_nodes']:
                        carrier=root_carriers.build(rows,producer);target_flow.find('Nodes').append(carrier);state['carrier_nodes'][guid]=carrier
                    edge.find('SourcePort').set('NodeGuid',guid)
                    if producer.get('Visibility') not in ('mvInternal','mvPublic'):producer.set('Visibility','mvInternal')
                    changed_units.add(source_home)
                    wf.find('Links').remove(edge);target_flow.find('Links').append(edge);changed_units.add(target_home)
                    continue
                ref_key = (origin, a, target_home)
                if ref_key not in refs:
                    guid = boundary.new_guid(plan['source_sha256'], 'module-reference', *ref_key)
                    producer = node_objects[origin, a]; ref = reference(producer, guid)
                    target_flow.find('Nodes').append(ref); refs[ref_key] = guid
                    target_flow.find('ServiceLinks').append(boundary.build_link_item(boundary.new_guid(guid, 'service'), producer.get('GlobalNodeID') or a, boundary.GUID_SVC_COMPONENT_OUT, guid, REFERENCE_PORT))
                    if producer.get('Visibility') not in ('mvInternal', 'mvPublic'): producer.set('Visibility', 'mvInternal')
                    if source_home in integrations: integrations[source_home].set('Visibility', 'mvInternal')
                    changed_units.add(source_home)
                edge.find('SourcePort').set('NodeGuid', refs[ref_key])
            wf.find('Links').remove(edge); target_flow.find('Links').append(edge); changed_units.add(target_home)
    for row in state['context']['modelview_relocations']:
        old = roots[row['module']].find('ModelViews')
        target_owner = beautify.workflows(roots[row['to_module']])[row['to_scope']].getparent()
        target = beautify.ensure(target_owner, 'ModelViews')
        viewer = old.find('Nodes/Item[@Guid="' + row['id'] + '"]')
        require(viewer is not None and not target.findall('Nodes/Item[@Guid="' + row['id'] + '"]'), 'Destination ModelViews identity collision')
        viewer.getparent().remove(viewer); beautify.ensure(target, 'Nodes').append(viewer)
        for link in row['links']:
            item = old.find('Links/Item[@Guid="' + link['id'] + '"]')
            require(item is not None and not target.findall('Links/Item[@Guid="' + link['id'] + '"]'), 'Destination ModelViews link collision')
            item.getparent().remove(item); beautify.ensure(target, 'Links').append(item)
        changed_units.update((row['module'], row['to_module']))
    for unit in state['context']['internal_integrations']:
        require(unit in integrations, 'Local catalog integration owner missing')
        integrations[unit].set('Visibility', 'mvInternal')
    result_contracts.build_integrations(state['result_proofs'], integrations)
    completion.build_modules(state['completion_proofs'],integrations)
    geometry=layered_layout.geometry_context(roots,result)
    for carrier in state['carrier_nodes'].values():layered_layout.arrange(carrier.find('Component/Engine/ModelUnit/WorkFlow'),context=geometry)
    for module,consumer in {(row['module'],row['consumer']) for row in state['injections']}:
        layered_layout.arrange(node_objects[module,consumer].find('Component/Engine/ModelUnit/WorkFlow'),context=geometry)
    for unit in changed_units:
        require_root_models(roots[unit])
        layered_layout.arrange(roots[unit].find('WorkFlow'),context=geometry)
        if unit in integrations: layered_layout.arrange(flows[unit],context=geometry)
        result[unit + '/Unit.xml'] = beautify.serialize(roots[unit])
    removed = ({unit + '/Unit.bin' for unit in changed_units} | {unit + '/Info.bin' for unit in changed_info} | ({'PackageIndex.bin'} if changed_units or changed_info else set())) & data.keys()
    for name in removed: result.pop(name)
    if changed_units or changed_info:
        require('PackageIndex.xml' in data, 'PackageIndex.xml required')
        index = beautify.parse_xml(data['PackageIndex.xml']); items = index.find('Units'); require(items is not None, 'Unknown PackageIndex unit container')
        caches = {unit + '/Unit.bin' for unit in changed_units} | {unit + '/Info.bin' for unit in changed_info}
        for element in index.iter():
            xml = element.get('XMLFile', '').replace('\\', '/').lstrip('/')
            if xml in {unit + '/Unit.xml' for unit in changed_units} | {unit + '/Info.xml' for unit in changed_info}:
                cache = element.get('BinFile', '').replace('\\', '/').lstrip('/')
                require(not cache or cache in caches and cache in data, 'Unknown affected index cache pointer')
            if element.get('BinFile', '').replace('\\', '/').lstrip('/') in caches: element.attrib.pop('BinFile')
        new_units = [mapping[key] for key, row in state['selected'].items() if row.get('create')]
        if new_units and not any(item.get('BasePath', '').replace('\\', '/').strip('/')
                                 for item in items.findall('Item')):
            # Adding a native item ends the legacy scan. Register the modules it discovered.
            legacy_items = defaultdict(list)
            for item in items.findall('Item'):
                declarations = item.findall('Unit')
                if len(declarations) == 1:
                    pointer = declarations[0].get('XMLFile', '').replace('\\', '/').lstrip('/')
                    legacy_items[pointer].append(item)
            for unit in roots:
                if unit in new_units:
                    continue
                matches = legacy_items[unit + '/Unit.xml']
                register_index_unit(items, result, unit, matches[0] if len(matches) == 1 else None)
        for unit in new_units:
            register_index_unit(items, result, unit)
        result['PackageIndex.xml'] = beautify.serialize(index)
        require(set(beautify.module_members(result)) == {unit + '/Unit.xml' for unit in roots},
                'PackageIndex active modules changed unexpectedly')
        for element in index.iter():
            for key in ('XMLFile','BinFile'):
                if key not in element.attrib:continue
                pointer=element.get(key,'').replace('\\','/').lstrip('/')
                require(pointer and pointer in result, 'Empty/dangling PackageIndex reference')
            if element.tag in ('Info','Unit'):require(element.get('XMLFile'), 'Missing PackageIndex XML reference')
    state['source_locations']=dependencies.location_changes(provenance,roots)
    return state, result, changed_units, changed_info, removed


def verify(source, output, plan, *, _delivery_context=None):
    import quality
    require(Path(source).resolve()!=Path(output).resolve(),'Refuse source/output alias in module verification')
    require(not plan['moves'] or Path(source).resolve().parent==Path(output).resolve().parent,'Module split verification requires same actual source/output folder')
    state, expected, units, info, removed = rebuild(source, plan,_delivery_context=_delivery_context)
    infos, actual, roots = beautify.load(output)
    require(set(actual) == set(expected), 'Module output member set differs from source-bound forward contract')
    for name in actual.keys()-state['data'].keys():
        if name.endswith('/Unit.xml'):verify_new_unit_envelope(actual[name])
    changed = {u + '/Unit.xml' for u in units} | {u + '/Info.xml' for u in info} | ({'PackageIndex.xml'} if units or info else set())
    for name, payload in expected.items():
        # XML equality is exact serialization, including unknown text/envelopes.
        require(actual[name] == payload, 'Module output differs from strict forward contract: ' + name)
    for unit in units:require_root_models(roots[unit])
    if plan.get('context_policy')=='verified-subset':verify_subset_routes(state,roots,actual,plan)
    if state['inherited']['proofs']:
        import archive
        _,after_proofs=archive.inherited_views(output,roots,_delivery_context=_delivery_context)
        for (origin,identity),proof in state['inherited']['proofs'].items():
            old_root=identity.split('/')[0];home=state['moves'][origin,old_root]
            # rebuild has moved the original object; source payload remains the
            # authoritative place to classify root-owned Archive trees.
            original_root=beautify.parse_xml(state['data'][origin+'/Unit.xml']).find('WorkFlow/Nodes/Item[@Guid="'+old_root+'"]')
            destination=identity if original_root.get('DisplayName')=='__Archive' or plan.get('destination_placement')=='root' else boundary.new_guid(plan['source_sha256'],'module-integration',home)+'/'+identity
            actual_proof=after_proofs.get((home,destination))
            require(actual_proof is not None,'Moved inherited instance output proof missing')
            expected_binding=archive.inherited_binding(proof);actual_binding=archive.inherited_binding(actual_proof)
            require({key:value for key,value in expected_binding.items() if key not in ('module','node')}=={key:value for key,value in actual_binding.items() if key not in ('module','node')},'Moved inherited library binding/effective ports changed')
    if state['inherited']['derived']:
        _,_,resolution=quality.resolve(output,roots,delivery_context=_delivery_context)
        for old in state['inherited']['derived']:
            module,scope=module_placement(old['module'],old['scope'],state['moves'],beautify.module_roots(state['data']),plan)
            matches=[row for row in resolution['external_vendor_service_bindings'] if row['module']==module and row['scope']==scope and row['target']==old['target'] and row['kind']=='derived_model']
            require(len(matches)==1,'Moved inherited whole-owner binding missing')
            fields=set(old)-{'module','scope','index'}
            require({key:old[key] for key in fields}=={key:matches[0][key] for key in fields},'Moved inherited whole-owner payload/base binding changed')
    completion_exposures=completion.verify_modules(state,roots)
    result_exposures = result_contracts.verify_integrations(state, roots)
    verify_module_context(state, roots, plan, actual, output,_delivery_context=_delivery_context)
    reference_reports = verify_local_reference_placements(state, roots, actual)
    verify_inverse(state, roots, plan)
    return {**({'local_native_references': reference_reports} if reference_reports else {}), **({'completion_exposures':completion_exposures} if completion_exposures else {}), **({'result_exposures': result_exposures} if result_exposures else {}), 'carrier_scopes':[[row['target_module'],row['carrier']] for row in {row['carrier']:row for row in state['carriers']}.values()], 'root_input_carriers':[{'module':row['module'],'producer':row['producer'],'target_module':row['target_module'],'consumer':row['consumer'],'input':row['input'],'carrier':row['carrier'],'preserved_context':row['preserved_context']} for row in state['carriers']], 'destination_placement':plan.get('destination_placement','integration'), 'consumer_scopes':[[row['target_module'],row['consumer']] for row in state['injections']], 'consumer_injections':[{'module':row['module'],'consumer':row['consumer'],'input':row['input'],'reference':row['reference']} for row in state['injections']], 'valid': True, 'source_sha256': beautify.file_hash(source), 'output_sha256': beautify.file_hash(output), 'module_map': state['module_map'],'inherited_bindings':state['inherited_bindings'],'inherited_binding_basis':'source-only native local payload/binding/context; external packages not inspected','integration_scopes':[[unit,boundary.new_guid(plan['source_sha256'],'module-integration',unit)] for unit in sorted(state['integration_modules'])], 'changed_modules': sorted(units), 'renamed_modules': sorted(info), 'removed_stale_caches': sorted(removed), 'forward_contract': True, 'inverse_contract':True, 'native_loginom_verified': False, **{key: state['context'][key] for key in ('catalog_declarations', 'local_bindings', 'vendor_service_bindings', 'modelview_relocations', 'retained_catalog_service_links', 'local_vendor_service_bindings', 'report_observers', 'retained_variable_links')}}


def local_reference_reports(context):
    import root_carriers
    return [root_carriers.local_reference_report(row) for row in context.get('local_native_references', ())]


def verify_local_reference_placements(state, roots, data):
    import root_carriers
    reports = local_reference_reports(state['context'])
    if not reports:
        return []
    current_homes = {(module, node.get('Guid')): module for module, root in roots.items()
                     for node in root.findall('WorkFlow/Nodes/Item')}
    expected = []
    target_sources = {}
    for report in reports:
        source_module, source_guid = report['source']
        target = (state['homes'][source_module, source_guid], source_guid)
        require(target in current_homes, 'Co-relocated reference publisher missing after placement')
        target_sources[target] = target[0]
        owner = report['scope'].split('/', 1)[0]
        home = state['homes'][report['module'], owner]
        expected.append({**report, 'source': list(target), 'module': home})
    observed = root_carriers.local_native_references(data, roots, target_sources, current_homes)
    require(sorted(expected, key=repr) == sorted(local_reference_reports({'local_native_references': observed}), key=repr),
            'Co-relocated native reference changed after placement')
    return reports


def verify_subset_routes(state,actual,data,plan):
    """Fresh native reference/identity-relay contraction on original root edges.

    Whole original model bodies are atomic here and separately inverse-checked;
    module co-location never creates a prerequisite edge.
    """
    from collections import Counter
    import catalog_families
    originals=beautify.module_roots(state['data']);index=catalog_families.Index(actual)
    require(data.get('Variables.xml')==state['data'].get('Variables.xml'),'VERIFIED_SUBSET_PACKAGE_VARIABLES_CHANGED')
    carriers={r['carrier'] for r in state['carriers']};sources={}
    for row in state['carriers']:
        key=row['target_module'],row['carrier'];expected=row['module'],row['producer']
        if key in sources:require(sources[key]==expected,'VERIFIED_SUBSET_SHARED_CARRIER_ORIGIN')
        sources[key]=expected
    for (home,guid),(module,producer) in sources.items():
        wrapper=beautify.find_guid(actual[home].find('WorkFlow'),'Nodes',guid)
        require(wrapper is not None,'VERIFIED_SUBSET_CARRIER_MISSING')
        beautify.validate_boundary(wrapper,wrapper.get('DisplayName'),wrapper.get('GlobalNodeID'),guid,preserve_dynamic_variables=True)
        inner=wrapper.find('Component/Engine/ModelUnit/WorkFlow');calls=inner.findall('Nodes/Item')
        require(len(calls)==1 and not inner.findall('Annotations/Item'),'VERIFIED_SUBSET_UNKNOWN_CARRIER_OPERATION')
        ref=calls[0];engine=ref.find('Component/Engine');component=ref.find('Component')
        require(ref.get('VendorGuid')==REFERENCE_VENDOR and component is not None
                and component.get(boundary.XSI_TYPE)=='TBGReferenceNodeComponent' and engine is not None
                and set(engine.attrib)=={boundary.XSI_TYPE,'GlobalNodeID'}
                and engine.get(boundary.XSI_TYPE)=='TBGReferenceNodeComponentEngine','VERIFIED_SUBSET_REFERENCE_UNPROVED')
        target=engine.get('GlobalNodeID');matches=index.globals.get((target or '').casefold(),set())
        require(len(matches)==1,'VERIFIED_SUBSET_REFERENCE_TARGET_AMBIGUOUS')
        node=next(iter(matches));expected_home=state['homes'][module,producer]
        require(index.owners[node]==(expected_home,'') and node.get('Guid')==producer
                and node.get('Visibility') in ('mvInternal','mvPublic'),'VERIFIED_SUBSET_REFERENCE_TARGET_CHANGED')
        links=inner.findall('ServiceLinks/Item')
        require(len(links)==1 and beautify.endpoints(links[0])==(target,boundary.GUID_SVC_COMPONENT_OUT,ref.get('Guid'),REFERENCE_PORT),
                'VERIFIED_SUBSET_REFERENCE_BINDING_CHANGED')
        declared=[p.get('Guid') for p in node.findall('OutputPorts/Item')]
        require([p.get('Guid') for p in ref.findall('OutputPorts/Item')]==declared,'VERIFIED_SUBSET_REFERENCE_OUTPUTS_CHANGED')
        require(len(inner.findall('Links/Item'))==len(wrapper.findall('OutputPorts/Item')),'VERIFIED_SUBSET_EXTRA_CARRIER_ROUTE')
        for port in wrapper.findall('OutputPorts/Item'):
            p=port.get('Guid');routes=[l for l in inner.findall('Links/Item') if beautify.endpoints(l)==(ref.get('Guid'),p,boundary.GUID_OUTPUT_NODE,p)]
            require(p in declared and len(routes)==1,'VERIFIED_SUBSET_REFERENCE_PORT_CHANGED')
            original=originals[module].find('WorkFlow/Nodes/Item[@Guid="'+producer+'"]')
            import transport
            output=beautify.find_guid(inner,'ServiceNodes',boundary.GUID_OUTPUT_NODE)
            receiver=beautify.find_guid(output,'Component/InputSockets',p)
            require([beautify.normalized(x) for x in transport.table_schema(original,p)]==
                    [beautify.normalized(x) for x in receiver.findall('Socket/DataSource/ColumnDefs/Item')],
                    'VERIFIED_SUBSET_REFERENCE_STREAM_CHANGED')
    expected=Counter();observed=Counter();used=set()
    for module,root in originals.items():
        for tag in beautify.LINK_CONTAINERS:
            for item in root.findall('WorkFlow/'+tag+'/Item'):
                edge=beautify.endpoints(item);require(edge is not None,'VERIFIED_SUBSET_UNREADABLE_ROOT_EDGE')
                a,ap,b,bp=edge
                home=state['homes'].get((module,b),module)
                rows=actual[home].findall('WorkFlow/'+tag+'/Item[@Guid="'+item.get('Guid')+'"]')
                require(len(rows)==1,'VERIFIED_SUBSET_ORIGINAL_EDGE_MISSING')
                current=beautify.endpoints(rows[0]);require(current is not None and current[2:]==edge[2:],'VERIFIED_SUBSET_TARGET_CHANGED')
                source=(module,a)
                if current[0] in carriers:
                    require((home,current[0]) in sources,'VERIFIED_SUBSET_UNKNOWN_CARRIER')
                    source=sources[home,current[0]]
                    require(source==(module,a),'VERIFIED_SUBSET_REFERENCE_SOURCE_ORIGIN_CHANGED')
                else:
                    require(current[0]==a and state['homes'].get((module,a),module)==home,'VERIFIED_SUBSET_SOURCE_CHANGED')
                require(current[1]==ap,'VERIFIED_SUBSET_SOURCE_PORT_CHANGED')
                expected[tag,module,item.get('Guid'),a,ap,b,bp]+=1
                observed[tag,module,item.get('Guid'),source[1],current[1],current[2],current[3]]+=1
                used.add((home,tag,item.get('Guid')))
    require(expected==observed,'VERIFIED_SUBSET_TYPED_ROOT_EDGE_MULTISET_CHANGED')
    require(used=={(module,tag,item.get('Guid')) for module,root in actual.items() for tag in beautify.LINK_CONTAINERS for item in root.findall('WorkFlow/'+tag+'/Item')},
            'VERIFIED_SUBSET_EXTRA_ROOT_PREREQUISITE')


def verify_module_context(state, actual, plan, data, output, *, _delivery_context=None):
    import quality
    if not state['moves']: return
    originals = beautify.module_roots(state['data'])
    homes = {(module, node.get('Guid')): module for module, root in actual.items() for node in root.findall('WorkFlow/Nodes/Item')}
    _,_,resolution=quality.resolve(output,actual,delivery_context=_delivery_context)
    context = module_context(actual, {}, homes, plan, [row for row in resolution['external_vendor_service_bindings'] if row.get('kind') != 'wired_carrier_reference'])
    report_observers(data, actual, context)
    for field in ('catalog_declarations', 'local_bindings', 'vendor_service_bindings', 'modelviews', 'retained_catalog_service_links', 'local_vendor_service_bindings', 'external_vendor_service_bindings', 'report_observers', 'retained_variable_links'):
        expected = copy.deepcopy(state['context'][field])
        for row in expected:
            module = row['module']; scope = row.get('scope', '')
            row['module'], target = module_placement(module, scope, state['moves'], originals, plan)
            if 'scope' in row: row['scope'] = target
            for prefix, owner_field in (('declaration_', 'scope'), ('source_', 'owner')):
                if prefix + 'module' in row:
                    row[prefix + 'module'], row[prefix + owner_field] = module_placement(row[prefix + 'module'], row[prefix + owner_field], state['moves'], originals, plan)
            if field in ('modelviews', 'report_observers'):
                move = next((move for move in state['context']['modelview_relocations'] if move['module'] == module and move['scope'] == scope and move['id'] == row['id']), None)
                if move is not None: row['module'], row['scope'] = move['to_module'], move['to_scope']
        if field=='external_vendor_service_bindings':
            expected=[{key:value for key,value in row.items() if key!='index'} for row in expected]
            actual_rows=[{key:value for key,value in row.items() if key!='index'} for row in context[field]]
        else:actual_rows=context[field]
        require(sorted(expected, key=repr) == sorted(actual_rows, key=repr), 'Actual module catalog/binding/variable/view context changed: ' + field)


def verify_new_unit_envelope(payload):
    """Read the serialized native namespace contract independently of factories.

    The declaration belongs on Unit, not WorkFlow. Namespace events retain
    redundant child declarations that an ordinary infoset comparison misses.
    """
    uri='http://www.w3.org/2001/XMLSchema-instance'
    root=beautify.parse_xml(payload)
    require(root.tag=='Unit' and root.nsmap.get('xsi')==uri,'New Unit requires root xmlns:xsi mapping')
    workflow=root.find('WorkFlow')
    require(workflow is not None and workflow.get('{'+uri+'}type')=='TBGPackageModelWorkFlow','New Unit WorkFlow requires native xsi:type QName')
    declarations=[];first=True
    for event,value in etree.iterparse(BytesIO(payload),events=('start','start-ns'),resolve_entities=False,no_network=True):
        if event=='start-ns':declarations.append(value);continue
        if first:
            require(('xsi',uri) in declarations and sum(namespace==uri for prefix,namespace in declarations)==1,'New Unit requires one root xsi namespace declaration')
            first=False
        else:
            require(not any(prefix=='xsi' or namespace==uri for prefix,namespace in declarations),'New Unit descendant xsi namespace declaration is unsupported')
        declarations=[]
    for element in root.iter():
        if not isinstance(element.tag,str):continue
        value=element.get('{'+uri+'}type')
        if value is None:continue
        require(element.xpath('name(@*[local-name()="type" and namespace-uri()=$uri])',uri=uri)=='xsi:type','New Unit type attribute requires root xsi QName')
        require('{' not in value and '}' not in value,'New Unit xsi:type value is not a lexical QName')
        parts=value.split(':')
        require(len(parts) in (1,2) and all(parts),'New Unit xsi:type value is not a QName')
        try:
            for part in parts:etree.QName(part)
        except ValueError as error:raise ValueError('New Unit xsi:type value is not a QName') from error
        require(len(parts)==1 or element.nsmap.get(parts[0]) is not None,'New Unit xsi:type value has an unbound QName prefix')


def require_root_models(root):
    require(all(node.find('Component/Engine/ModelUnit/WorkFlow') is not None for node in root.findall('WorkFlow/Nodes/Item')),'Affected ROOT ordinary nodes must all be materialized models')


def verify_inverse(state, actual, plan):
    """Undo placement and allowed fields using original ordering, never restore
    original node/link payloads wholesale. Forward validation runs first.
    """
    completion.verify_modules(state,actual)
    result_contracts.verify_integrations(state, actual)
    # Metadata-only changes already prove exact Unit.xml/bin bytes above;
    # they have no placement to invert or endpoint homes to resolve.
    if not state['moves']:return
    originals = beautify.module_roots(state['data'])
    flows = {unit:root.find('WorkFlow') for unit,root in actual.items()}
    for key,row in state['selected'].items():
        if state['module_map'][key] in state['integration_modules']:
            unit = state['module_map'][key]
            guid = boundary.new_guid(plan['source_sha256'], 'module-integration', unit)
            flows[unit] = actual[unit].find('WorkFlow/Nodes/Item[@Guid="' + guid + '"]/Component/Engine/ModelUnit/WorkFlow')
    for row in sorted(state['context']['modelview_relocations'], key=lambda row: row['index']):
        owner = beautify.workflows(actual[row['to_module']])[row['to_scope']].getparent().find('ModelViews')
        old = actual[row['module']].find('ModelViews')
        require(owner is not None and old is not None, 'Inverse ModelViews owner missing')
        viewers = owner.findall('Nodes/Item[@Guid="' + row['id'] + '"]')
        require(len(viewers) == 1 and old.find('Nodes') is not None, 'Inverse ModelViews observer missing/ambiguous')
        viewers[0].getparent().remove(viewers[0]); old.find('Nodes').insert(row['index'], viewers[0])
        for link in sorted(row['links'], key=lambda link: link['index']):
            items = owner.findall('Links/Item[@Guid="' + link['id'] + '"]')
            require(len(items) == 1 and old.find('Links') is not None, 'Inverse ModelViews link missing/ambiguous')
            items[0].getparent().remove(items[0]); old.find('Links').insert(link['index'], items[0])
    if state['injections']:
        import module_inputs
        module_inputs.inverse(state['injections'],actual)
    if state['carriers']:
        import root_carriers
        root_carriers.inverse(state['carriers'],actual,state['carrier_nodes'])
    node_rows = []
    link_rows = []
    for unit,root in originals.items():
        for node in root.findall('WorkFlow/Nodes/Item'):
            guid = node.get('Guid'); home = state['homes'][unit,guid]
            owner = actual[home].find('WorkFlow') if (unit,guid) not in state['moves'] or node.get('DisplayName')=='__Archive' else flows[home]
            current = owner.find('Nodes/Item[@Guid="' + guid + '"]')
            require(current is not None, 'Inverse original root node missing')
            node_rows.append((unit,node,current))
        for link in root.findall('WorkFlow/Links/Item'):
            edge = beautify.endpoints(link)
            injected=any(row['module']==unit and row['link'].get('Guid')==link.get('Guid') for row in state['injections'])
            retained = injected or any(row['module'] == unit and row['link'] == link.get('Guid') for row in state['context']['retained_variable_links'])
            home = unit if retained else state['homes'][unit,edge[2]]
            owner=actual[home].find('WorkFlow') if home==unit else flows[home]
            current = owner.find('Links/Item[@Guid="' + link.get('Guid') + '"]')
            require(current is not None, 'Inverse original root edge missing')
            link_rows.append((unit,link,current))
    for unit,root in originals.items():
        for link in root.findall('WorkFlow/Links/Item'):
            if any(row['module']==unit and row['link'].get('Guid')==link.get('Guid') for row in state['injections']):continue
            if any(row['module'] == unit and row['link'] == link.get('Guid') for row in state['context']['retained_variable_links']): continue
            a,_,b,_=beautify.endpoints(link)
            home=state['homes'][unit,b]
            if state['homes'][unit,a]==home:continue
            if state['carriers']:continue
            guid=boundary.new_guid(plan['source_sha256'],'module-reference',unit,a,home)
            reference_node=flows[home].find('Nodes/Item[@Guid="'+guid+'"]')
            if reference_node is not None:reference_node.getparent().remove(reference_node)
            service=flows[home].find('ServiceLinks/Item[@Guid="'+boundary.new_guid(guid,'service')+'"]')
            if service is not None:service.getparent().remove(service)
    for unit,old,current in node_rows:
        current.getparent().remove(current)
        if old.get('Visibility') is None: current.attrib.pop('Visibility',None)
        else: current.set('Visibility',old.get('Visibility'))
        restore_position(old,current); current.tail=old.tail
        actual[unit].find('WorkFlow/Nodes').append(current)
    for unit,old,current in link_rows:
        current.getparent().remove(current); current.find('SourcePort').attrib.clear();current.find('SourcePort').attrib.update(old.find('SourcePort').attrib);current.tail=old.tail
        actual[unit].find('WorkFlow/Links').append(current)
    for unit in state['integration_modules']:
        integration=actual[unit].find('WorkFlow/Nodes/Item[@Guid="'+boundary.new_guid(plan['source_sha256'],'module-integration',unit)+'"]')
        require(integration is not None,'Inverse integration model missing');integration.getparent().remove(integration)
    for unit,root in originals.items():
        for tag in ('ServiceNodes','Annotations'):
            old_rows=root.findall('WorkFlow/'+tag+'/Item'); new_rows=actual[unit].findall('WorkFlow/'+tag+'/Item')
            require(len(old_rows)==len(new_rows),'Inverse root anchors/notes changed')
            for old,current in zip(old_rows,new_rows): restore_position(old,current)
        require(beautify.normalized(root)==beautify.normalized(actual[unit]) and beautify.document_envelope(root)==beautify.document_envelope(actual[unit]),'Inverse original module payload/order/envelope changed')


def restore_position(old,current):
    original=old.find('Position');position=current.find('Position')
    if original is None:
        if position is not None:current.remove(position)
    else:
        require(position is not None,'Inverse position missing');position.attrib.clear();position.attrib.update(original.attrib)


def apply(source, plan, output, *, allow_module_split=False):
    source, output = Path(source), Path(output)
    require(source.resolve() != output.resolve() and not output.exists(), 'Refuse to overwrite source/existing output')
    require(not plan['moves'] or allow_module_split, 'Module split requires --allow-module-split')
    state, result, units, info, _ = rebuild(source, plan)
    # Keep actual relative library and file contexts for every module split.
    require(not plan['moves'] or source.resolve().parent == output.resolve().parent, 'Module split requires actual same source/output folder')
    descriptor, name = tempfile.mkstemp(prefix=output.name + '.', suffix='.pending', dir=output.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            if not units and not info: stream.write(source.read_bytes())
            else:
                with zipfile.ZipFile(stream, 'w') as archive:
                    original = {i.filename for i in state['infos']}
                    for entry in state['infos']:
                        if entry.filename in result: archive.writestr(entry, result[entry.filename])
                    for member in sorted(result.keys() - original): archive.writestr(member, result[member])
        report = verify(source, temporary, plan)
        os.link(temporary, output); temporary.unlink()
        return report
    finally:
        if temporary.exists(): temporary.unlink()


def validation_report(source, plan):
    state=validate(source,plan)
    fields=('catalog_declarations','local_bindings','vendor_service_bindings','modelview_relocations','modelviews',
            'retained_catalog_service_links','local_vendor_service_bindings','external_vendor_service_bindings','report_observers','retained_variable_links')
    reference_reports = local_reference_reports(state['context'])
    report={**({'local_native_references': reference_reports} if reference_reports else {}),'valid':True,'source_sha256':state['source_sha256'],'module_map':state['module_map'],'inherited_bindings':state['inherited_bindings'],
        'requires_module_split_opt_in':bool(plan['moves']),'proof_phase':'source_plan_validation','actual_output_verified':False,'proof_is_not_apply_authority':True,
        'destination_placement':plan.get('destination_placement','integration'),**{field:copy.deepcopy(state['context'][field]) for field in fields},
        'consumer_injections':[{k:row[k] for k in ('module','producer','consumer','source_port','input','target_module','reference')} for row in state['injections']],
        'root_input_carriers':[{**{k:row[k] for k in ('module','producer','consumer','source_port','input','target_module','carrier','preserved_context')},'link_sha256':payload_hash(row['link'])} for row in state['carriers']],
        'completion_proofs':state['completion_proofs'],
        'result_proofs':[{**{k:row[k] for k in ('source','target_module','integration','port','link','kind','label','basis','dynamic_variables')},
            **result_contracts.evidence(row)} for row in state['result_proofs']]}
    import json
    require(beautify.file_hash(source)==state['source_sha256'],'Source changed during native validation report')
    json.dumps(report)  # Fail closed if a new native field is not a JSON fact.
    return report


def inspect(source, module=None, *, _api_bundle=None, _delivery_context=None):
    source_sha=beautify.file_hash(source)
    _, data, roots = beautify.load(source)
    import archive
    import interface_api
    bundle=interface_api.fresh(source,roots,data=data,delivery_context=_delivery_context,reuse=_api_bundle)
    resolution=bundle.resolution
    _,inherited=archive.inherited_views(source,roots,_resolution=resolution,_delivery_context=_delivery_context)
    import module_feasibility
    feasibility=module_feasibility.inspect(source,data,roots,external_services=[row for row in resolution[2]['external_vendor_service_bindings'] if row.get('kind')!='wired_carrier_reference'])
    if module is not None and module not in roots:raise ValueError('Unknown module')
    if module is not None:
        feasibility['observations']=[row for row in feasibility['observations'] if row['module']==module]
        from collections import Counter
        feasibility['counts']=dict(sorted(Counter(row['classification'] for row in feasibility['observations']).items()))
    rows = []
    for unit, root in roots.items():
        if module and unit != module: continue
        info = beautify.parse_xml(data[unit + '/Info.xml']) if unit + '/Info.xml' in data else None
        display = info.get('DisplayName') if info is not None else None
        nodes = root.findall('WorkFlow/Nodes/Item')
        rows.append({'id': unit, 'InfoLabelAssessment': {'DisplayName': display, 'Name': info.get('Name') if info is not None else None, 'Guid': info.get('Guid') if info is not None else None, 'classification': 'system_default' if not display or re.fullmatch(r'(?:Модуль|Module)\s*\d+', display, re.I) else 'custom_semantic_review'},
                     'inherited_bindings':[archive.inherited_binding(proof) for (origin,identity),proof in sorted(inherited.items()) if origin==unit],
                     'roots': [{'id': n.get('Guid'), 'globalID': n.get('GlobalNodeID') or n.get('Guid'), 'DisplayName': n.get('DisplayName'), 'materialized': n.find('Component/Engine/ModelUnit/WorkFlow') is not None} for n in nodes],
                     'eligible_root_shape': bool(nodes) and all(n.find('Component/Engine/ModelUnit/WorkFlow') is not None for n in nodes),
                     'constraints': ['Source-bound validate required; no automatic business partition', 'May become eligible after planned structure', 'Empty package variables; proved retained root variables, local catalogs and closed observers; no untracked control/module-relative context', 'Table model output references; acyclic module quotient', 'Root Connections and all consumers stay in original module', 'Original __Archive is root-owned and never merged']})
    require(beautify.file_hash(source)==source_sha,'Source changed during module inspection')
    return {'source_sha256':source_sha, 'modules': rows, 'feasibility':feasibility, 'semantic_selection_required':True,'candidate_moves_validated':False,'native_loginom_verified': False}
