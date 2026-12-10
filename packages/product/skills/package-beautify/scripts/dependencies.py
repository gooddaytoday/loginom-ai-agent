"""Read-only inverse dependency index. Target relocation is deliberately unproved."""
from collections import defaultdict
import copy
import re

import package_io

UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')


def native_workflow_owner(flow):
    """Follow only actual native active-model or embedded-template owners."""
    import boundary
    if flow is None or flow.tag!='WorkFlow' or package_io.raw_inherited_context(flow):return False
    seen=set()
    while True:
        if flow in seen:return False
        seen.add(flow);unit=flow.getparent()
        if unit is None or len(unit.findall('WorkFlow'))!=1 or unit.find('WorkFlow') is not flow:return False
        if unit.tag=='Unit':return unit.getparent() is None and unit is flow.getroottree().getroot()
        if unit.tag!='ModelUnit' or unit.attrib or flow.attrib:return False
        engine=unit.getparent();component=engine.getparent() if engine is not None else None
        if (engine is None or engine.tag!='Engine' or dict(engine.attrib)!={package_io.XSI_TYPE:'TBGModelGenericComponentEngine'}
            or len(engine.findall('ModelUnit'))!=1 or engine.find('ModelUnit') is not unit or len(engine)!=1
            or component is None or len(component.findall('Engine'))!=1 or component.find('Engine') is not engine
            or any(child.tag not in ('InputSockets','OutputSockets','Engine') for child in component)
            or any(len(component.findall(tag))>1 for tag in ('InputSockets','OutputSockets'))):return False
        owner=component.getparent()
        if component.tag=='Component':
            nodes=owner.getparent() if owner is not None else None;outer=nodes.getparent() if nodes is not None else None
            if (component.attrib or owner is None or owner.tag!='Item' or not owner.get('Guid')
                or owner.get('VendorGuid')!=boundary.VENDOR_SUBMODEL or owner.get('IsDerivedVendor')=='true'
                or len(owner.findall('Component'))!=1 or owner.find('Component') is not component
                or nodes is None or nodes.tag!='Nodes' or outer is None or outer.tag!='WorkFlow'
                or len(outer.findall('Nodes'))!=1 or outer.find('Nodes') is not nodes):return False
            if any(component.find(direction+'Sockets') is None and owner.findall(direction+'Ports/Item') for direction in ('Input','Output')):return False
            matches=[node for tag in package_io.NODE_CONTAINERS for node in outer.findall(tag+'/Item') if node.get('Guid','').casefold()==owner.get('Guid').casefold()]
            if matches!=[owner]:return False
            flow=outer
        elif component.tag=='ModelComponent':
            vendor=owner;item=vendor.getparent() if vendor is not None else None
            vendors=item.getparent() if item is not None else None;outer=vendors.getparent() if vendors is not None else None
            fields={'BaseComponentVendorGuid','OriginalComponentVendorGuid','DerivedComponentVendorGuid','Caption','Description','Targets'}
            if (any(len(component.findall(tag))!=1 for tag in ('InputSockets','OutputSockets'))
                or dict(component.attrib)!={package_io.XSI_TYPE:'IBGModelComponent'} or vendor is None or vendor.tag!='Vendor'
                or set(vendor.attrib)-fields or not vendor.get('DerivedComponentVendorGuid') or vendor.get('Targets') not in (None,'ctDerivedNode')
                or len(vendor)!=1 or vendor.find('ModelComponent') is not component
                or item is None or item.tag!='Item' or not item.get('Guid') or set(item.attrib)-{'Guid','Visibility'}
                or len(item)!=1 or item.find('Vendor') is not vendor
                or vendors is None or vendors.tag!='Vendors' or outer is None or outer.tag not in ('Unit','ModelUnit')
                or len(outer.findall('Vendors'))!=1 or outer.find('Vendors') is not vendors):return False
            ids=[node.get('Guid') for node in vendors.findall('Item')]
            aliases=[node.get('DerivedComponentVendorGuid') for node in vendors.findall('Item/Vendor')]
            if (not all(ids) or len(ids)!=len({value.casefold() for value in ids})
                or sum(value is not None and value.casefold()==vendor.get('DerivedComponentVendorGuid').casefold() for value in aliases)!=1):return False
            flow=outer.find('WorkFlow')
            if flow is None:return False
        else:return False



def unit_scopes(root):
    """Catalog ModelUnits have their own namespace, outside editable live scopes."""
    live = {workflow: scope for scope, workflow in package_io.workflows(root).items()}
    def catalog_key(unit):
        owner = next(parent for parent in unit.iterancestors() if parent.find('WorkFlow') in live)
        chain = [*reversed(list(unit.iterancestors())), unit]
        chain = chain[chain.index(owner) + 1:]
        return '$catalog:' + live[owner.find('WorkFlow')] + '|' + '/'.join(element.tag + (':' + (element.get('Guid') or element.get('__baseGuid') or element.get('DerivedComponentVendorGuid'))
                                                     if element.get('Guid') or element.get('__baseGuid') or element.get('DerivedComponentVendorGuid') else '')
                                      for element in chain if isinstance(element.tag, str))
    result = [(unit, live[unit.find('WorkFlow')] if unit.find('WorkFlow') in live else catalog_key(unit))
              for unit in root.iter() if unit.tag in ('Unit', 'ModelUnit') and unit.find('WorkFlow') is not None]
    if len({scope for _, scope in result}) != len(result):
        raise ValueError('Ambiguous stable Unit/ModelUnit owner identity')
    return result


def vendor_bases(modules):
    result = []
    for module, root in modules.items():
        for unit, scope in unit_scopes(root):
            for item in unit.findall('Vendors/Item'):
                declaration = item.find('Vendor')
                if declaration is None or not declaration.get('BaseNodeGuid'):
                    continue
                base = declaration.get('BaseNodeGuid')
                nodes = package_io.node_map(unit.find('WorkFlow'))
                result.append({'module': module, 'scope': scope, 'item': item,
                               'declaration': declaration, 'base': base, 'node': nodes.get(base),
                               'alias': declaration.get('DerivedComponentVendorGuid') or item.get('Guid')})
    return result


def verify_vendor_bindings(before, after, *, retained_layout=(), catalog_relocations=(), hierarchy_relocations=(), identity_promotions=(), source_restructures=(), source_payload_context=None):
    absent_positions = {(row['module'], row['scope'], row['base']) for row in vendor_bases(before)
                        if row['node'] is not None and row['node'].find('Position') is None}
    def base_payload(row, relocated=False):
        identity = (row['module'], row['scope'], row['base'])
        node = row['node']
        for proof in source_restructures:
            if row['module'] == proof['module'] and package_io.scoped(row['scope'], row['base']) == proof['id']:
                import source_restructures as restructure
                if relocated:
                    if source_payload_context is None: raise ValueError('Verified source metadata context required')
                    node = restructure.scoped_node(source_payload_context, proof['module'], proof['id'])
                if node is None: raise ValueError('Verified source base missing')
                node = restructure.masked_base(node, proof['id'], proof['scopes'])
        if identity in retained_layout and identity in absent_positions and node is not None:
            positions = node.findall('Position')
            if (len(positions) == 1 and set(positions[0].attrib) == {'Left', 'Top'}
                and len(positions[0]) == 0 and positions[0].text is None and positions[0].tail is None):
                node = copy.deepcopy(node)
                node.remove(node.find('Position'))
        return package_io.normalized(node, remove_position=identity in retained_layout)
    def snapshot(modules, relocated=False):
        rows = vendor_bases(modules)
        if relocated:
            for row in rows:
                for move in catalog_relocations:
                    if row['module'] == move['module'] and row['scope'] == move['to'] and row['item'].get('Guid') == move['declaration']:
                        row['scope'] = move['scope']
                for move in hierarchy_relocations:
                    scope = row['scope'].split('|', 1)[0].removeprefix('$catalog:') if row['scope'].startswith('$catalog:') else row['scope']
                    if row['module'] == move['module'] and (scope == move['to'] or scope.startswith(move['to'] + '/')):
                        mapped = move['from'] + scope[len(move['to']):]
                        row['scope'] = '$catalog:' + mapped + '|' + row['scope'].split('|', 1)[1] if row['scope'].startswith('$catalog:') else mapped
                for promotion in identity_promotions:
                    if (row['module'] == promotion['module'] and row['scope'] == promotion['scope']
                        and row['base'] == promotion['base'] and row['item'].get('Guid') == promotion['declaration']):
                        if row['node'] is None or row['node'].get('GlobalNodeID') != promotion['to']:
                            raise ValueError('Materialized vendor base identity missing/changed')
                        row['node'] = copy.deepcopy(row['node']); row['node'].attrib.pop('GlobalNodeID')
        return [(row['module'], row['scope'], package_io.normalized(row['item']),
                 base_payload(row, relocated))
                for row in sorted(rows, key=lambda row: (row['module'], row['scope'], row['item'].get('Guid') or '', row['alias'] or ''))]
    # An already unresolved source remains diagnostic. Moving its declaration,
    # losing its direct base, or changing a resolved base's interior is forbidden
    # by default. Explicit source capabilities mask only proved Item bodies,
    # after actual workflow verification; every other header/base stays exact.
    # Only an explicitly selected owner may lay out a retained base's own X/Y;
    # descendants, dimensions and every other Position attribute remain exact.
    # If the source has no own Position, only a generated empty XY-only element
    # is equivalent to that absence; even whitespace in its text/tail is guarded.
    if snapshot(before) != snapshot(after, relocated=True):
        raise ValueError('Vendor base binding or full base subtree changed')


def pin_vendor_bases(modules, pins):
    mappings = {module: package_io.workflows(root) for module, root in modules.items()}
    for binding in vendor_bases(modules):
        if binding['node'] is None or binding['scope'].startswith('$catalog:'):
            continue
        identity = package_io.scoped(binding['scope'], binding['base'])
        pins[binding['module']][identity].add('direct owner vendor base retained')
        for scope, workflow in mappings[binding['module']].items():
            if scope == identity or scope.startswith(identity + '/'):
                for guid in package_io.node_map(workflow):
                    pins[binding['module']][package_io.scoped(scope, guid)].add('used vendor base subtree retained')


def _intrinsic_inherited_service_identity(element, locations, globals_index):
    """Recognize one raw native service's local __baseGuid declaration only.

    This grants no effective/native/API context to the inherited workflow.
    Every other UUID occurrence remains an observation in the normal index.
    """
    if (element not in locations or locations[element]['kind'] != 'workflow'
        or element.tag != 'Item' or set(element.attrib) != {'__derived','__baseGuid','GlobalNodeID'}
        or element.get('__derived') != 'true' or element.get('__baseGuid') not in package_io.SERVICE_IDS
        or not UUID.fullmatch(element.get('GlobalNodeID') or '') or len(element)
        or (element.text or '').strip(' \t\r\n') or (element.tail or '').strip(' \t\r\n')):
        return False
    if globals_index.get(element.get('GlobalNodeID').casefold()) != [locations[element]]:
        return False
    services = element.getparent(); workflow = services.getparent() if services is not None else None
    unit = workflow.getparent() if workflow is not None else None
    engine = unit.getparent() if unit is not None else None
    component = engine.getparent() if engine is not None else None
    owner = component.getparent() if component is not None else None
    chain = ((services,'ServiceNodes'), (workflow,'WorkFlow'), (unit,'ModelUnit'))
    if any(value is None or value.tag != tag or dict(value.attrib) != {'__derived':'true'}
           or len(value.getparent().findall(tag)) != 1 for value, tag in chain):
        return False
    if (engine is None or engine.tag != 'Engine' or dict(engine.attrib) != {
            package_io.XSI_TYPE:'TBGModelGenericComponentEngine.DerivedSchemeType', '__derived':'true'}
        or component is None or component.tag != 'Component' or len(component.findall('Engine')) != 1
        or owner not in locations or owner.tag != 'Item' or owner.getparent().tag != 'Nodes'
        or len(owner.findall('Component')) != 1):
        return False
    attrs = dict(component.attrib)
    if attrs == {'__derived':'true'}:
        if (set(owner.attrib) != {'__derived','__baseGuid','GlobalNodeID'} or owner.get('__derived') != 'true'
            or owner.get('__baseGuid') in package_io.SERVICE_IDS or not UUID.fullmatch(owner.get('__baseGuid') or '')
            or not UUID.fullmatch(owner.get('GlobalNodeID') or '')):
            return False
    elif attrs != {package_io.XSI_TYPE:'IBGModelComponent.DerivedSchemeType'}:
        return False
    matches = [row for tag in package_io.NODE_CONTAINERS for row in workflow.findall(tag+'/Item')
               if (row.get('Guid') or row.get('__baseGuid') or '').casefold() == element.get('__baseGuid').casefold()]
    return matches == [element]


def build(modules, extra_xml=None):
    objects = []
    aliases = defaultdict(list)
    globals_index = defaultdict(list)
    vendors = defaultdict(list)
    observations = []
    locations = {}
    unit_locations = {}
    module_aliases = {key: key for key in modules}
    for module, root in modules.items():
        for key in ('Guid', 'ModuleGuid', 'ModuleID'):
            if root.get(key):
                if root.get(key) in module_aliases and module_aliases[root.get(key)] != module:
                    raise ValueError('Ambiguous module identity')
                module_aliases[root.get(key)] = module
        for unit, scope in unit_scopes(root):
            unit_locations[unit] = scope
            workflow = unit.find('WorkFlow')
            for guid, node in package_io.node_map(workflow).items():
                identity = package_io.scoped(scope, guid)
                record = {'module': module, 'scope': scope, 'id': identity,
                          'guid': guid, 'kind': 'workflow'}
                objects.append(record)
                locations[node] = record
                if scope.startswith('$catalog:'):
                    continue
                for alias in {guid, identity}:
                    aliases[alias.casefold()].append(record)
                global_id = node.get('GlobalNodeID')
                if global_id:
                    globals_index[global_id.casefold()].append(record)
                elif not scope and node.getparent().tag == 'Nodes':
                    # A root ordinary node's Guid is
                    # its implicit reference identity when GlobalNodeID is absent.
                    globals_index[guid.casefold()].append({**record, 'binding': 'implicit_root_workflow_guid'})
        connection_ids = set()
        for node in root.findall('Connections/Nodes/Item'):
            record = {'module': module, 'scope': '', 'id': node.get('Guid'),
                      'guid': node.get('Guid'), 'kind': 'root_connection'}
            if not record['guid']:
                raise ValueError('Connection without identity')
            if record['guid'].casefold() in connection_ids:
                raise ValueError('Duplicate root connection identity')
            connection_ids.add(record['guid'].casefold())
            objects.append(record)
            locations[node] = record
            for alias in {node.get('Guid'), node.get('GlobalNodeID')} - {None}:
                globals_index[alias.casefold()].append(record)

    def unique(rows):
        result = {}
        for row in rows:
            result[(row['module'], row['kind'], row['id'])] = row
        return list(result.values())

    def resolve(value, *, global_only=False, module=None):
        if not value:
            return []
        table = globals_index if global_only else aliases
        rows = list(table.get(value.casefold(), []))
        if not global_only:
            rows.extend(globals_index.get(value.casefold(), []))
        if module:
            rows = [row for row in rows if row['module'] == module]
        return unique(rows)

    def observe(kind, consumer, targets, path, ambiguous=False):
        targets = unique(targets)
        status = 'ambiguous' if ambiguous or len(targets) > 1 else 'resolved' if targets else 'unresolved'
        observations.append({'dependency_type': kind, 'consumer': consumer,
                             'targets': targets, 'status': status, 'xml_path': path})

    for module, root in modules.items():
        tree = root.getroottree()
        for element in root.iter():
            if not isinstance(element.tag, str):
                continue
            base = element.get('BaseNodeGuid') or element.get('BaseGlobalNodeID')
            alias = element.get('DerivedComponentVendorGuid') or element.get('Guid') or (element.getparent().get('Guid') if element.tag == 'Vendor' else None)
            if base and alias and ('vendor' in element.tag.lower() or any('vendor' in p.tag.lower() for p in element.iterancestors() if isinstance(p.tag, str))):
                hint = element.get('BaseModuleGuid') or element.get('BaseModuleID')
                target_module = module_aliases.get(hint) if hint else module
                owner = next((parent for parent in element.iterancestors() if parent.tag in ('Unit', 'ModelUnit')), root)
                target_owner = modules.get(target_module) if hint else owner
                target_wf = target_owner.find('WorkFlow') if target_owner is not None else None
                target_node = package_io.node_map(target_wf).get(base) if target_wf is not None else None
                targets = [locations[target_node]] if target_node in locations else []
                if not element.get('BaseNodeGuid'):
                    targets = resolve(base, global_only=True, module=target_module)
                owner_scope = unit_locations.get(owner, '$catalog:' + tree.getpath(owner))
                declaration = {'module': module, 'scope': owner_scope, 'id': alias, 'kind': 'vendor_declaration'}
                vendors[alias.casefold()].append({'consumer': declaration, 'targets': targets,
                                                  'path': tree.getpath(element), 'element': element})
                observe('vendor_base', declaration, targets, tree.getpath(element))
                if element.get('Visibility') in ('mvPublic', 'mvProtected', 'mvInternal') or element.get('PublishedName'):
                    observe('published_declaration', declaration, targets, tree.getpath(element))

    handled = set()
    for module, root in modules.items():
        tree = root.getroottree()
        for node, record in list(locations.items()):
            if record['module'] != module:
                continue
            if node.get('Visibility') in ('mvPublic', 'mvProtected', 'mvInternal') or node.get('PublishedName') or (node.getparent().tag == 'Nodes' and node.get('Name')):
                observe('published_declaration', record, [record], tree.getpath(node))
            engine = node.find('Component/Engine')
            if engine is not None and 'Reference' in engine.get(package_io.XSI_TYPE, ''):
                value = engine.get('GlobalNodeID')
                targets = resolve(value, global_only=True)
                links = []
                workflow = next((p for p in node.iterancestors() if p.tag == 'WorkFlow'), None)
                if workflow is not None:
                    for link in workflow.findall('ServiceLinks/Item'):
                        endpoints = package_io.endpoints(link)
                        if endpoints and endpoints[2] == record['guid']:
                            port = package_io.find_guid(node, 'ServiceInputPorts', endpoints[3])
                            if port is not None and port.get('Name') == 'NodeReference':
                                links.append((link, endpoints))
                conflicting = any(edge[0].casefold() not in {target['guid'].casefold() for target in targets}
                                  for _, edge in links)
                observe('node_reference', record, targets, tree.getpath(engine) + '/@GlobalNodeID')
                observations[-1]['component_links'] = [tree.getpath(link) for link, _ in links]
                if conflicting:
                    observations[-1]['status'] = 'conflicting_component_link'
                    observations[-1]['targets'] = unique(targets + [target for _, edge in links for target in resolve(edge[0])])
                handled.add((engine, 'GlobalNodeID'))
            component = node.find('Component')
            if component is None:
                continue
            alias = component.get('ReferencedVendorGuid') or (node.get('VendorGuid') if node.get('VendorGuid', '').casefold() in vendors else None)
            if alias:
                definitions = vendors.get(alias.casefold(), [])
                observe('vendor_instance', record, [target for row in definitions for target in row['targets']],
                        tree.getpath(component) + '/@ReferencedVendorGuid', ambiguous=len(definitions) > 1)
                if component.get('ReferencedVendorGuid'):
                    handled.add((component, 'ReferencedVendorGuid'))

        for element in root.iter():
            if not isinstance(element.tag, str):
                continue
            owner = next((locations[p] for p in [element, *element.iterancestors()] if p in locations),
                         {'module': module, 'id': tree.getpath(element), 'kind': 'metadata'})
            for key, value in element.attrib.items():
                lower = key.rsplit('}', 1)[-1].lower()
                if key == '__baseGuid' and _intrinsic_inherited_service_identity(element, locations, globals_index):
                    continue
                if (element, key) in handled or (element in locations and lower in ('guid', 'globalnodeid')):
                    continue
                if lower == 'basenodeguid' and element.tag == 'Vendor':
                    continue
                if lower in ('basenodeguid', 'viewglobalnodeid', 'globalnodeid', 'targetnodeguid', 'nodeguid'):
                    # Local flow endpoints are already guarded by archive closure.
                    if element.tag in ('SourcePort', 'TargetPort'):
                        continue
                    targets = resolve(value)
                    if not targets and value:
                        observe('catalog_view', owner, [], tree.getpath(element) + '/@' + key)
                    elif targets:
                        observe('catalog_view', owner, targets, tree.getpath(element) + '/@' + key)
                elif lower not in ('guid', 'derivedcomponentvendorguid', 'vendorguid', 'referencedvendorguid'):
                    targets = unique([target for match in UUID.finditer(value) for target in resolve(match.group())])
                    if targets:
                        observe('unresolved_identity_use', owner, targets, tree.getpath(element) + '/@' + key)
            for text in (element.text or '', element.tail or ''):
                targets = unique([target for match in UUID.finditer(text) for target in resolve(match.group())])
                if targets:
                    observe('unresolved_identity_use', owner, targets, tree.getpath(element) + '/text()')

    for name, payload in (extra_xml or {}).items():
        root = package_io.parse_xml(payload) if isinstance(payload, bytes) else payload
        for element in root.iter():
            if not isinstance(element.tag, str):
                continue
            for key, value in element.attrib.items():
                if key.rsplit('}', 1)[-1].lower() in ('nodeguid', 'basenodeguid', 'globalnodeid', 'viewglobalnodeid', 'targetnodeguid'):
                    observe('external_xml', {'module': None, 'id': name, 'kind': 'external_xml'},
                            resolve(value), name + root.getroottree().getpath(element) + '/@' + key)
                else:
                    targets = unique([target for match in UUID.finditer(value) for target in resolve(match.group())])
                    if targets:
                        observe('external_xml', {'module': None, 'id': name, 'kind': 'external_xml'},
                                targets, name + root.getroottree().getpath(element) + '/@' + key)
            for text in (element.text or '', element.tail or ''):
                targets = unique([target for match in UUID.finditer(text) for target in resolve(match.group())])
                if targets:
                    observe('external_xml', {'module': None, 'id': name, 'kind': 'external_xml'},
                            targets, name + root.getroottree().getpath(element) + '/text()')
    return {'objects': objects, 'observations': observations,
            'unresolved': [row for row in observations if row['status'] != 'resolved'],
            'target_relocation_available': False}


def archive_exclusions(index, module, identity):
    result = []
    def inside(record):
        return record.get('module') == module and record.get('kind') == 'workflow' and (
            record.get('id') == identity or record.get('id', '').startswith(identity + '/'))
    for row in index['observations']:
        targets = [target for target in row['targets'] if inside(target)]
        if not targets:
            continue
        if row['dependency_type'] != 'published_declaration' and inside(row['consumer']):
            continue
        result.append({**row, 'targets': targets, 'classification': 'shared_source_pinned',
                       'suggested_folder': 'Общие компоненты и источники', 'relocation_available': False})
    return result


def source_target_proof(index, module, identity):
    return {'module': module, 'id': identity, 'relocation_available': False,
            'observations': archive_exclusions(index, module, identity),
            'reason': 'Target placement/access through a new ancestor and vendor binding are not proved; retain original location.'}


def object_locations(modules, *, include_notes=False):
    """Actual XML object identity, including catalog namespaces and Connections.

    Used before and after in-memory operators; repeated Guids in other scopes
    cannot substitute for a source object with the same leaf name.
    """
    result={}
    for module,root in modules.items():
        for unit,scope in unit_scopes(root):
            for guid,node in package_io.node_map(unit.find('WorkFlow')).items():
                result[node]={'module':module,'id':package_io.scoped(scope,guid),'kind':'workflow'}
            if include_notes:
                for note in unit.findall('WorkFlow/Annotations/Item'):
                    result[note] = {'module': module, 'id': package_io.scoped(scope, note.get('Guid')), 'kind': 'annotation'}
        for node in root.findall('Connections/Nodes/Item'):
            result[node]={'module':module,'id':node.get('Guid'),'kind':'root_connection'}
    return result


def location_changes(before, modules):
    after=object_locations(modules, include_notes=any(row['kind'] == 'annotation' for row in before.values()))
    return [{**source,'to':{'module':after[node]['module'],'id':after[node]['id']} if node in after else None}
            for node,source in before.items()]
