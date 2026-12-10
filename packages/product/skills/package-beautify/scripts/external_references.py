"""Source-only external-reference metadata. External package files stay opaque."""
import hashlib
import ntpath
import re
from pathlib import Path

import beautify
import package_io

POLICY = 'external-libraries-opaque-v1'
INSPECTION = 'external-opaque-not-inspected'


def lexical_path(context, hint):
    """Normalize text only; never resolve/stat the referenced target."""
    if re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*://', hint): return hint
    return ntpath.normpath(ntpath.join(str(context), hint.replace('/', '\\')))


def discover(source, context=None, *, data=None):
    payload = package_io.read_member(source, 'References.xml') if data is None else data.get('References.xml')
    if payload is None:
        return []
    context_text = str(context or Path(source).parent)
    if context_text.startswith(('\\\\','//')) or re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*://',context_text):
        raise ValueError('Remote delivery contexts are unsupported')
    context = Path(context_text).resolve()
    root = package_io.parse_xml(payload)
    digest = hashlib.sha256(payload).hexdigest()
    return [{'hint': item.get('HintPath', ''), 'path': lexical_path(context, item.get('HintPath', '')),
             'inspection': INSPECTION, 'policy': POLICY, 'source_references_sha256': digest, 'declaration_index': index,
             'exists': None, 'sha256': None, 'readable': None, 'readability_reason': INSPECTION}
            for index, item in enumerate(root.findall('Item'))]


def package_hint(value, records, context):
    """Prevent FileName from reopening an opaque package through data hashing."""
    return (ntpath.splitext(value)[1].casefold() == '.lgp'
            or ntpath.normcase(lexical_path(context, value)) in {ntpath.normcase(row['path']) for row in records})

def require(value, reason):
    if not value: raise ValueError('EXTERNAL_OPAQUE_' + reason)


def fingerprint(node):
    import copy
    current = copy.deepcopy(node)
    current.attrib.pop('DisplayName', None); current.attrib.pop('GenerateNodeTitle', None)
    for position in current.findall('Position'): current.remove(position)
    return hashlib.sha256(repr(beautify.normalized(current)).encode('utf8')).hexdigest()


def claims(roots):
    """Raw local declarations take precedence even when locally unresolvable."""
    aliases = set(); globals = set()
    import dependencies
    for root in roots.values():
        for item in root.findall('.//Vendors/Item'):
            for element in (item, *item.findall('Vendor')):
                aliases.update(value.casefold() for key in ('Guid','DerivedComponentVendorGuid') if (value := element.get(key)))
        for unit, scope in dependencies.unit_scopes(root):
            flow = unit.find('WorkFlow')
            if flow is not None:
                for node in beautify.node_map(flow).values():
                    value = node.get('GlobalNodeID') or (node.get('Guid') if not scope and node.getparent().tag == 'Nodes' else None)
                    if value: globals.add(value.casefold())
            for node in unit.findall('Connections/Nodes/Item'):
                globals.update(value.casefold() for key in ('Guid','GlobalNodeID') if (value := node.get(key)))
    return aliases, globals


def local_frame(node, kind, *, closed_delta=False):
    """Validate local declarations/deltas without inventing an external base."""
    import interface_api
    from endpoint_contracts import whitespace
    component = node.find('Component')
    require(node.get('Guid') and len(node.findall('Component')) == 1, 'NATIVE_CALLER_REQUIRED')
    if closed_delta:
        require(kind=='exec' and component.get(beautify.XSI_TYPE)=='TBGExecNodeComponent'
                and set(component.attrib)=={beautify.XSI_TYPE,'ReferencedVendorGuid'} and component.get('ReferencedVendorGuid'), 'NATIVE_INVOCATION_REQUIRED')
        base=[p for p in node.findall('ServiceInputPorts/Item') if p.get('Name')=='BaseNode' or p.get('Guid')=='77a933bc-f423-303c-b25f-1caebd2b687e']
        require(len(base)==1 and base[0].get('Name')=='BaseNode' and base[0].get('Guid')=='77a933bc-f423-303c-b25f-1caebd2b687e','NATIVE_BINDING_PORT_REQUIRED')
    for owner in (node, component): whitespace(owner)
    require(all(not isinstance(child.tag,str) or child.tag in ('Component','InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts','Position') for child in node), 'UNKNOWN_CALLER_CHILD')
    local_ids = {}
    for direction in ('Input','Output','ServiceInput','ServiceOutput'):
        containers = node.findall(direction + 'Ports'); require(len(containers) <= 1, 'DUPLICATE_LOCAL_PORTS')
        ids = []
        for container in containers:
            require(not container.attrib and all(row.tag == 'Item' for row in container), 'UNKNOWN_LOCAL_PORTS'); whitespace(container)
            for port in container:
                require(port.get('Guid') and set(port.attrib) <= {'Guid','Name','DisplayName'} and not len(port), 'UNKNOWN_LOCAL_PORT'); whitespace(port); ids.append(port.get('Guid'))
        require(len(ids) == len({value.casefold() for value in ids}), 'DUPLICATE_LOCAL_PORT')
        local_ids[direction] = ids
    for direction in ('Input','Output'):
        require(not {v.casefold() for v in local_ids[direction]} & {v.casefold() for v in local_ids['Service'+direction]}, 'LOCAL_SERVICE_COLLISION')
    derived = kind == 'derived_model'
    for owner in (component, *component.findall('InternalComponent')):
        require(len(component.findall('InternalComponent')) <= 1, 'DUPLICATE_OVERRIDE')
        for direction in ('Input','Output'):
            containers = owner.findall(direction+'Sockets'); require(len(containers) <= 1, 'DUPLICATE_LOCAL_SOCKETS')
            for container in containers:
                require(set(container.attrib) <= {beautify.XSI_TYPE,'__derived'} and container.get('__derived') in (None,'true'), 'UNKNOWN_SOCKET_COLLECTION')
                whitespace(container); ids = []
                for item in container:
                    require(item.tag == 'Item', 'UNKNOWN_SOCKET_ITEM'); whitespace(item)
                    delta = item.get('__baseGuid')
                    if delta:
                        paired = (closed_delta and kind=='exec' and direction=='Input' and owner is not component
                                  and item.get('Guid')==delta and local_ids[direction].count(delta)==1
                                  and item.get('__deleted') in (None,'false'))
                        require((derived or owner is not component) and (not item.get('Guid') or paired), 'UNDECLARED_SOCKET_DELTA')
                        require(not local_ids[direction] or delta in local_ids[direction], 'SOCKET_DELTA_PORT_MISMATCH')
                        extra={'Optional','EmptyName'} if paired else set()
                        require(not extra or (item.get('Optional') in (None,'sioDefault') and item.get('EmptyName') in (None,'false')), 'UNKNOWN_SOCKET_DELTA')
                        require(set(item.attrib) <= {'__baseGuid','__baseName','__derived','__deleted','Name','DisplayName','Guid','SocketDefVendorGuid'}|extra
                                and item.get('__deleted') in (None,'true','false') and item.get('__derived') in (None,'true','false'), 'UNKNOWN_SOCKET_DELTA')
                        require(len(item) <= 1 and (not len(item) or item[0].tag == 'Socket'), 'UNKNOWN_SOCKET_DELTA')
                        if len(item):
                            body = item[0]; whitespace(body); native = body.get(beautify.XSI_TYPE, '').removesuffix('.DerivedSchemeType')
                            require(native in ('TBGTuneDataSourceSocket','TBGTuneVariablesSocket','TBGTuneTreeInputSocket','TBGModelInputSocket','TBGModelOutputSocket','TBGModelVariablesOutputSocket'), 'UNKNOWN_SOCKET_DELTA_TYPE')
                            require(set(body.attrib) <= {beautify.XSI_TYPE,'Virgin','__derived'} and body.get('Virgin') in (None,'true','false'), 'UNKNOWN_SOCKET_DELTA')
                            import boundary
                            known_kind = {'TBGTuneDataSourceSocket':'T','TBGTuneVariablesSocket':'V','TBGTuneTreeInputSocket':'Tree','TBGModelVariablesOutputSocket':'V'}.get(native)
                            require(known_kind is None or item.get('SocketDefVendorGuid') in (None,boundary.SOCKET_DEF[known_kind,'in' if direction=='Input' else 'out']), 'SOCKET_DELTA_KIND_CONFLICT')
                        ids.append(delta)
                    else:
                        require(item.get('Guid') in local_ids[direction] + local_ids['Service'+direction], 'UNKNOWN_SOCKET_IDENTITY')
                        ids.append(item.get('Guid'))
                require(len(ids) == len({v.casefold() for v in ids}), 'DUPLICATE_LOCAL_SOCKET')
    direct = component.findall('InputSockets/Item') + component.findall('OutputSockets/Item')
    if direct and any(not row.get('__baseGuid') for row in direct):
        # A concrete cache must be valid; malformed concrete sockets cannot
        # downgrade into an inherited/opaque fallback.
        current = interface_api.complete(node, reference=kind == 'reference')
    else:
        try: current = interface_api.complete(node, reference=kind == 'reference')
        except ValueError:
            # No complete concrete API was claimed. Only the separately checked
            # native local declaration/delta above remains available.
            current = None
    return {'local_api_verified': current is not None, 'local_api': current,
            'local_ports_verified': True, 'local_input': len(local_ids['Input']), 'local_output': len(local_ids['Output'])}


def movement_frame(node, *, closed_delta=False):
    """Closed local context grammar, separate from opaque preservation/API.

    Captions and validated schema names are literals in these native slots.
    Unclassified operations, resources, code and expressions have no slot;
    absence of an executable-looking token can never establish movement.
    """
    from endpoint_contracts import whitespace
    import copy
    import boundary
    node=copy.deepcopy(node)
    for comment in node.xpath('.//comment()'):
        require(re.fullmatch(r'[ \t\r\n]*',comment.tail or '') is not None,'UNKNOWN_MOVEMENT_CONTEXT')
        comment.getparent().remove(comment)
    def envelope(element, attributes, children=()):
        require(set(element.attrib) <= set(attributes) and all(child.tag in children for child in element), 'UNKNOWN_MOVEMENT_CONTEXT')
        whitespace(element)
    header={'Guid','GlobalNodeID','VendorGuid','OriginalVendorGuid','IsDerivedVendor','IsSealedVendor','Visibility','AccessModifier','Name','PublishedName','DisplayName','GenerateNodeTitle'}
    ports=('InputPorts','OutputPorts','ServiceInputPorts','ServiceOutputPorts')
    envelope(node,header,('Component','Position',*ports))
    require(len(node.findall('Component'))==1 and len(node.findall('Position'))<=1, 'UNKNOWN_MOVEMENT_CONTEXT')
    for position in node.findall('Position'):envelope(position,{'Left','Top','Width','Height'})
    for tag in ports:
        require(len(node.findall(tag))<=1,'UNKNOWN_MOVEMENT_CONTEXT')
        for container in node.findall(tag):
            envelope(container,(),('Item',))
            for item in container:envelope(item,{'Guid','Name','DisplayName'})
    component=node.find('Component');native=component.get(beautify.XSI_TYPE)
    kinds={'TBGExecNodeComponent':({'ReferencedVendorGuid'},('InternalComponent','InputSockets','OutputSockets')),
           'IBGModelComponent.DerivedSchemeType':(set(),('Engine','InputSockets','OutputSockets')),
           'TBGReferenceNodeComponent':(set(),('Engine','InputSockets','OutputSockets','SocketTypes'))}
    require(native in kinds,'UNKNOWN_MOVEMENT_CONTEXT');attributes,children=kinds[native]
    envelope(component,{beautify.XSI_TYPE,*attributes},children)
    require(all(len(component.findall(tag))<=1 for tag in children),'UNKNOWN_MOVEMENT_CONTEXT')
    for inner in component.findall('InternalComponent'):
        envelope(inner,{beautify.XSI_TYPE,'__derived'},('InputSockets','OutputSockets'))
        require(inner.get(beautify.XSI_TYPE) in (None,'IBGModelComponent.DerivedSchemeType') and inner.get('__derived') in (None,'true'),'UNKNOWN_MOVEMENT_CONTEXT')

    delta={'__baseGuid','__baseName','__derived','__deleted'}
    def schema(element):
        tag=element.tag
        if tag in ('DataSource','Variables','DataTree'):
            flag,child={'DataSource':('SyncThroughColumns','ColumnDefs'),'Variables':('SyncThroughVariables','Elements'),'DataTree':(None,'NodeDefTree')}[tag]
            envelope(element,{'__derived',*([flag] if flag else [])},(child,))
        elif tag in ('ColumnDefs','Elements','NodeDefTree'):
            envelope(element,{'__derived'},('Item',) if tag!='NodeDefTree' else ('Root',))
        elif tag in ('Root','Node'):
            envelope(element,{'Name','DisplayName','IsContainer','InputNodeInfoName','DataType','DataKind',*delta},('Node',))
        elif tag=='Item':
            table=element.getparent().tag=='ColumnDefs'
            attributes=boundary.TABLE_COLUMN_ATTRIBUTES if table else {'Name','DisplayName','DataType','DataKind','OriginType','InputVariableInfoName'}
            if closed_delta and not table and 'SourceVariable' in element.attrib:
                socket=element.getparent().getparent().getparent()
                slot=socket.getparent()
                require(element.getparent().tag=='Elements' and element.get('__baseName')
                        and element.get('__derived') in (None,'true') and element.get('__deleted') is None
                        and socket.tag=='Socket' and socket.get(beautify.XSI_TYPE) in ('TBGTuneVariablesSocket','TBGTuneVariablesSocket.DerivedSchemeType')
                        and slot.tag=='Item' and slot.getparent().tag=='InputSockets'
                        and len([p for p in node.findall('InputPorts/Item') if p.get('Guid')==(slot.get('__baseGuid') or slot.get('Guid'))])==1
                        and re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*',element.get('SourceVariable','')) is not None,
                        'UNKNOWN_MOVEMENT_CONTEXT')
                attributes=attributes|{'SourceVariable'}
            if table and element.get('__baseName') and element.get('__derived')=='true':
                attributes=attributes|{'UsageType'}
                require(element.get('UsageType') in (None,'utActive'),'UNKNOWN_MOVEMENT_CONTEXT')
            envelope(element,attributes|delta,('Extensions',) if table else ('DefaultValue',))
            if not table and len(element):
                require(element.getparent().tag=='Elements' and element.get('__baseName') and len(element)==1,'UNKNOWN_MOVEMENT_CONTEXT')
        elif tag=='DefaultValue':
            envelope(element,{beautify.XSI_TYPE,'__derived','Value'})
            require(dict(element.attrib).keys()=={beautify.XSI_TYPE,'__derived','Value'} and element.get(beautify.XSI_TYPE)=='TBGStringVariableContainer.DerivedSchemeType' and element.get('__derived')=='true','UNKNOWN_MOVEMENT_CONTEXT')
        else:
            # Native producer mapping metadata is validated by the existing
            # decoder, rather than accepting arbitrary schema descendants.
            require(tag=='Extensions','UNKNOWN_MOVEMENT_CONTEXT')
            for descendant in element.iter():whitespace(descendant)
            boundary.project_table_columns([element.getparent()]);return
        for child in element:schema(child)
    for owner in (component,*component.findall('InternalComponent')):
        for direction in ('Input','Output'):
            for container in owner.findall(direction+'Sockets'):
                envelope(container,{beautify.XSI_TYPE,'__derived'},('Item',))
                for item in container:
                    attributes={'Guid','Name','DisplayName','SocketDefVendorGuid',*delta}
                    if closed_delta and direction=='Input':
                        require(item.get('Optional') in (None,'sioDefault') and item.get('EmptyName') in (None,'false'), 'UNKNOWN_MOVEMENT_CONTEXT')
                        require(not {'Optional','EmptyName'} & set(item.attrib) or
                                len([p for p in node.findall('InputPorts/Item') if p.get('Guid')==(item.get('__baseGuid') or item.get('Guid'))])==1,
                                'UNKNOWN_MOVEMENT_CONTEXT')
                        attributes|={'Optional','EmptyName'}
                    envelope(item,attributes,('Socket',))
                    for socket in item:
                        envelope(socket,{beautify.XSI_TYPE,'Virgin','__derived'},('Constraints','DataSource','Variables','DataTree'))
                        for child in socket:
                            if child.tag=='Constraints':envelope(child,())
                            else:schema(child)
    for engine in component.findall('Engine'):
        if native=='TBGReferenceNodeComponent':
            envelope(engine,{beautify.XSI_TYPE,'GlobalNodeID'})
            require(engine.get(beautify.XSI_TYPE)=='TBGReferenceNodeComponentEngine','UNKNOWN_MOVEMENT_CONTEXT')
        else:
            envelope(engine,{beautify.XSI_TYPE,'__derived'},('ModelUnit',))
            require(engine.get(beautify.XSI_TYPE)=='TBGModelGenericComponentEngine.DerivedSchemeType' and len(engine)==1,'UNKNOWN_MOVEMENT_CONTEXT')
            for unit in engine:
                envelope(unit,{'__derived'},('WorkFlow','ModelViews'))
                require(len(unit.findall('WorkFlow'))==1 and len(unit.findall('ModelViews'))<=1,'UNKNOWN_MOVEMENT_CONTEXT')
                for flow in unit.findall('WorkFlow'):
                    envelope(flow,{'__derived'},('Nodes','Links','ServiceNodes','ServiceLinks','Annotations'))
                    require(len({child.tag for child in flow})==len(flow),'UNKNOWN_MOVEMENT_CONTEXT')
                    for container in flow:
                        envelope(container,{'__derived'},('Item',))
                        for item in container:
                            # Whole-owner movement retains inert tombstones;
                            # live inherited overrides need their own proof.
                            envelope(item,delta)
                            require(item.get('__baseGuid') and item.get('__deleted')=='true','UNKNOWN_MOVEMENT_CONTEXT')
                for views in unit.findall('ModelViews'):
                    # This retained native view is inventory inside the whole
                    # opaque owner. Existing report/observer guards still run.
                    from closed_context import canonical_link
                    envelope(views,(),('Nodes','Links'))
                    require(all(len(views.findall(tag))<=1 for tag in ('Nodes','Links')),'UNKNOWN_MOVEMENT_CONTEXT')
                    for container in views:
                        envelope(container,(),('Item',))
                        for item in container:
                            if container.tag=='Links':canonical_link(item);continue
                            envelope(item,{'Guid','GlobalNodeID','Name','DisplayName'},('InputPorts','Component','Position'))
                            require(len(item.findall('Component'))==1 and len(item.findall('InputPorts'))<=1 and len(item.findall('Position'))<=1,'UNKNOWN_MOVEMENT_CONTEXT')
                            for position in item.findall('Position'):envelope(position,{'Left','Top','Width','Height'})
                            for inputs in item.findall('InputPorts'):
                                envelope(inputs,(),('Item',))
                                for port in inputs:envelope(port,{'Guid','Name','DisplayName'})
                            shell=item.find('Component');envelope(shell,(),('Engine',))
                            require(len(shell)==1,'UNKNOWN_MOVEMENT_CONTEXT')
                            body=shell[0];envelope(body,{beautify.XSI_TYPE})
                            require(body.get(beautify.XSI_TYPE)=='TBGBrowseView','UNKNOWN_MOVEMENT_CONTEXT')
    for types in component.findall('SocketTypes'):
        envelope(types,{'Count'},('I',))
        for item in types:
            require(not item.attrib and not len(item) and item.text in set(boundary.SOCKET_DEF.values()),'UNKNOWN_MOVEMENT_CONTEXT')
            require(not (item.tail or '').strip(),'UNKNOWN_MOVEMENT_CONTEXT')


def context_reason(node):
    """Movement authority requires a closed local envelope, never target I/O."""
    try:movement_frame(node)
    except ValueError as error:return str(error)
    return None


def assess(roots, references):
    """Classify native external invocations and prove only their local envelope."""
    import boundary
    from endpoint_contracts import whitespace
    aliases, globals = claims(roots); result = []
    if not any(row['hint'] for row in references): return result
    reference_digest = references[0]['source_references_sha256']
    for module, root in roots.items():
        for scope, flow in beautify.workflows(root).items():
            nodes = beautify.node_map(flow)
            for guid, node in nodes.items():
                if node.getparent().tag != 'Nodes': continue
                component = node.find('Component'); engine = node.find('Component/Engine')
                if component is None: continue
                kind = 'derived_model' if node.get('IsDerivedVendor') == 'true' else 'reference' if component.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponent' else 'exec'
                alias = node.get('VendorGuid') if kind == 'derived_model' else engine.get('GlobalNodeID') if kind == 'reference' and engine is not None else component.get('ReferencedVendorGuid')
                if not alias or alias.casefold() in (globals if kind == 'reference' else aliases): continue
                row = {'module': module, 'scope': scope, 'node': beautify.scoped(scope,guid), 'target': guid, 'vendor': alias, 'kind': kind,
                       'inspection': INSPECTION, 'reference_metadata_sha256': reference_digest, 'local_payload_sha256': fingerprint(node),
                       'local_api_verified': False, 'local_ports_verified': False, 'local_api': None, 'valid': False, 'context_reason': None}
                try:
                    native = component.get(beautify.XSI_TYPE)
                    require(native == {'exec':'TBGExecNodeComponent','derived_model':'IBGModelComponent.DerivedSchemeType','reference':'TBGReferenceNodeComponent'}[kind], 'NATIVE_INVOCATION_REQUIRED')
                    if kind == 'exec':
                        require(set(component.attrib) == {beautify.XSI_TYPE,'ReferencedVendorGuid'} and all(c.tag in ('InternalComponent','InputSockets','OutputSockets') for c in component), 'UNKNOWN_EXEC_ENVELOPE')
                    elif kind == 'derived_model':
                        require(dict(component.attrib) == {beautify.XSI_TYPE:native} and node.get('OriginalVendorGuid') and engine is not None
                                and dict(engine.attrib) == {beautify.XSI_TYPE:'TBGModelGenericComponentEngine.DerivedSchemeType','__derived':'true'}
                                and len(engine.findall('ModelUnit')) == 1 and engine.find('ModelUnit').get('__derived') == 'true', 'UNKNOWN_DERIVED_ENVELOPE')
                    else:
                        require(engine is not None and engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine', 'UNKNOWN_REFERENCE_ENVELOPE')
                    row.update(local_frame(node, kind))
                    name = 'NodeReference' if kind == 'reference' else 'BaseNode'
                    targets = [p for p in node.findall('ServiceInputPorts/Item') if p.get('Name') == name]
                    require(len(targets) == 1 and targets[0].get('Guid'), 'NATIVE_BINDING_PORT_REQUIRED')
                    links = [link for link in flow.findall('ServiceLinks/Item') if (edge := beautify.endpoints(link)) and edge[2] == guid]
                    if not links and kind=='exec':
                        require(targets[0].get('Guid')=='77a933bc-f423-303c-b25f-1caebd2b687e','NATIVE_BINDING_PORT_REQUIRED')
                        row.update(valid=True,binding_kind='external-vendor-alias',native_lookup_verified=False,external_target_inspected=False,
                                   component_sha256=hashlib.sha256(repr(beautify.normalized(component)).encode()).hexdigest())
                    else:
                        require(len(links) == 1, 'NATIVE_BINDING_REQUIRED'); link = links[0]; edge = beautify.endpoints(link)
                        require(link.get('Guid') and len([l for l in flow.findall('ServiceLinks/Item') if l.get('Guid') == link.get('Guid')]) == 1
                                and set(link.attrib) <= {'Guid','Activatable','CreateOnInitNode'} and link.get('Activatable') in (None,'true','false')
                                and link.get('CreateOnInitNode') in (None,'true','false') and [c.tag for c in link] == ['SourcePort','TargetPort']
                                and edge[2:] == (guid,targets[0].get('Guid')) and edge[0].casefold() not in globals and edge[0] not in nodes
                                and edge[1] == (boundary.GUID_SVC_COMPONENT_OUT if kind == 'reference' else boundary.GUID_SVC_DEPENDENT_OUT), 'UNPROVED_NATIVE_BINDING')
                        whitespace(link)
                        for child in link:
                            require(set(child.attrib) == {'NodeGuid','PortGuid'} and not len(child), 'UNKNOWN_BINDING_ENDPOINT'); whitespace(child)
                        row.update(valid=True, link=link.get('Guid'), index=link.getparent().index(link), global_source=edge[0], source_port=edge[1], target_port=edge[3],
                                   link_sha256=hashlib.sha256(repr(beautify.normalized(link)).encode()).hexdigest(), component_sha256=hashlib.sha256(repr(beautify.normalized(component)).encode()).hexdigest())
                    row['context_reason'] = context_reason(node)
                    row['local_deliveries_verified'] = True
                    for link in flow.findall('Links/Item'):
                        edge = beautify.endpoints(link)
                        if edge is None or guid not in (edge[0],edge[2]): continue
                        a = beautify.port_info(nodes.get(edge[0]),edge[1],'Output') if edge[0] in nodes else None
                        b = beautify.port_info(nodes.get(edge[2]),edge[3],'Input') if edge[2] in nodes else None
                        if a is None or b is None or a['kind'] != b['kind'] or a['kind'] not in ('T','V','Tree'): row['local_deliveries_verified'] = False
                        else:
                            try: require_endpoint(node,edge[1] if edge[0]==guid else edge[3],'Output' if edge[0]==guid else 'Input')
                            except ValueError: row['local_deliveries_verified'] = False
                except ValueError as error: row['reason'] = str(error)
                result.append(row)
    return result


def preserved(original, current):
    """Exact source/lineage matching is supplied by the caller, never guessed."""
    return bool(original and current and original['valid'] and current['valid'] and all(original.get(key) == current.get(key) for key in
        ('vendor','kind','reference_metadata_sha256','local_payload_sha256','link_sha256','global_source','source_port','target_port'))) and original.get('binding_kind','explicit-service')==current.get('binding_kind','explicit-service')


def internal_route_exemptions(edits, records):
    """Prove exact ROOT co-location; never supply an opaque output descriptor."""
    from closed_context import canonical_link
    exemptions={}
    for module,scope,flow,destinations,groups,homes in edits:
        if scope:continue
        nodes=beautify.node_map(flow); internal=set(); eligible=set()
        for row in records:
            guid=row['target']
            if (row['module']!=module or row['scope']!=scope or not row['valid'] or row['context_reason']
                or row.get('binding_kind')!='external-vendor-alias' or not destinations.get(guid)):continue
            link_ids=[link.get('Guid') for tag in beautify.LINK_CONTAINERS for link in flow.findall(tag+'/Item')]
            require(all(link_ids) and len(link_ids)==len(set(link_ids)),'DUPLICATE_LOCAL_DELIVERY')
            accepted=True; candidate=set()
            for link in flow.findall('Links/Item'):
                edge=beautify.endpoints(link)
                if edge is None or guid not in (edge[0],edge[2]):continue
                try:
                    require(canonical_link(link)==edge,'UNKNOWN_LOCAL_DELIVERY')
                    require(edge[0] in nodes and edge[2] in nodes,'UNKNOWN_LOCAL_DELIVERY')
                    require(beautify.find_guid(nodes[edge[0]],'OutputPorts',edge[1]) is not None and
                            beautify.find_guid(nodes[edge[2]],'InputPorts',edge[3]) is not None,'UNKNOWN_LOCAL_DELIVERY')
                    if destinations.get(edge[0],())==destinations.get(edge[2],()) and destinations.get(edge[0]):
                        candidate.add(link.get('Guid'))
                    else:
                        require_endpoint(nodes[edge[0]],edge[1],'Output')
                        candidate.add(link.get('Guid'))
                except ValueError:accepted=False;break
            if accepted:eligible.add(guid);internal.update(candidate)
        # Exhaustively rescan every contributor before removing either aggregate
        # unknown-link reason. A single unproved service or parallel route keeps it.
        if not eligible:continue
        affected=set(eligible)
        for link in flow.findall('Links/Item'):
            if link.get('Guid') in internal:
                edge=beautify.endpoints(link);affected.update((edge[0],edge[2]))
        for guid,node in nodes.items():
            if guid not in affected:continue
            safe=True
            for tag in beautify.LINK_CONTAINERS:
                for link in flow.findall(tag+'/Item'):
                    edge=beautify.endpoints(link)
                    if edge is None:safe=False;continue
                    if guid not in (edge[0],edge[2]):continue
                    a=beautify.port_info(nodes[edge[0]],edge[1],'Output') if edge[0] in nodes else None
                    b=beautify.port_info(nodes[edge[2]],edge[3],'Input') if edge[2] in nodes else None
                    known=tag=='Links' and a is not None and b is not None and a['kind'] in ('T','V','Tree') and b['kind'] in ('T','V','Tree')
                    if not known and not (tag=='Links' and link.get('Guid') in internal):safe=False
            reasons=set()
            if safe:reasons.update(('service, connection or unknown dependency','service or uncertain baseline link'))
            if guid in eligible:reasons.add('unproved external data-boundary endpoint')
            if reasons:exemptions[module,beautify.scoped(scope,guid)]=reasons
    return exemptions


def require_endpoint(node, port, direction):
    """An opaque obligation never supplies a new physical data-boundary proof."""
    import endpoint_contracts
    facts = endpoint_contracts.read_payload(endpoint_contracts.socket_contract(node,port,direction))
    # Receiving metadata remains exact; a new outgoing boundary requires its
    # actual local producer stream, never an inherited marker/default.
    require(direction == 'Input' or facts['stream_status'] not in ('context-required','unproved'), 'LOCAL_DATA_STREAM_UNPROVED')
    return facts

def local_references(roots, opaque):
    """Native local template/binding facts only, anchored in opaque declarations.

    The temporary template view supplies locally declared socket kinds; it is
    never installed in effective resolution or returned as effective API.
    """
    import copy
    import agent_graph
    import boundary
    import carrier_projection
    import interface_api
    import modules
    nodes = {(module,beautify.scoped(scope,node.get('Guid'))):node for module,root in roots.items()
             for scope,flow in beautify.workflows(root).items() for node in flow.findall('Nodes/Item') if node.get('Guid')}
    definitions = carrier_projection.identity_definitions(roots)
    # A valid declaration may retain unknown operational overrides. This view
    # is consumed only by exact-original preservation, never movement/effective
    # API/schema proof; movement continues to require context_reason is None.
    anchors = {(row['module'],row['node']):row for row in opaque if row['valid']}
    views = {}; result = {}; visiting = set()
    def template(key):
        if key in views: return views[key]
        require(key not in visiting and key in nodes, 'REFERENCE_CYCLE_OR_MISSING_TARGET')
        node = nodes[key]; visiting.add(key)
        try:
            if key in anchors:
                require(anchors[key]['local_api_verified'], 'REFERENCE_TARGET_LOCAL_API_INCOMPLETE')
                modules.output_contract(node);views[key] = node;return node
            require(not beautify.raw_inherited_context(node) and not context_reason(node), 'REFERENCE_CONTEXT_UNPROVED')
            component = node.find('Component');engine = node.find('Component/Engine')
            require(component is not None and component.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponent'
                    and engine is not None and engine.get(beautify.XSI_TYPE) == 'TBGReferenceNodeComponentEngine', 'NATIVE_REFERENCE_REQUIRED')
            value = engine.get('GlobalNodeID');targets = definitions.get(value.casefold(),[]) if value else []
            require(len(targets)==1 and targets[0]['kind']=='workflow', 'REFERENCE_TARGET_NOT_UNIQUE')
            target = targets[0];target_key = target['module'],target['id'];producer = nodes[target_key]
            producer_view = template(target_key)
            expected = modules.reference(producer_view,node.get('Guid'))
            if node.get('GlobalNodeID'):
                own = definitions.get(node.get('GlobalNodeID').casefold(),[])
                require(len(own)==1 and own[0]['node'] is node,'REFERENCE_IDENTITY_NOT_UNIQUE');expected.set('GlobalNodeID',node.get('GlobalNodeID'))
            require(beautify.normalized(agent_graph.result_contract(expected)) == beautify.normalized(agent_graph.result_contract(node)), 'REFERENCE_CACHE_OR_TEMPLATE_CHANGED')
            carrier_projection.disposable_shell(node)
            scope = key[1].rpartition('/')[0];flow = beautify.workflows(roots[key[0]])[scope]
            bindings = [link for link in flow.findall('ServiceLinks/Item') if (edge:=beautify.endpoints(link)) and edge[2]==node.get('Guid')]
            require(len(bindings)==1 and bindings[0].get('Guid') and len([link for link in flow.findall('ServiceLinks/Item') if link.get('Guid')==bindings[0].get('Guid')])==1,'REFERENCE_BINDING_NOT_UNIQUE')
            expected_binding = carrier_projection.reference_binding(producer,node,bindings[0].get('Guid'))
            require(beautify.normalized(bindings[0])==beautify.normalized(expected_binding),'REFERENCE_BINDING_CHANGED');carrier_projection.disposable_shell(bindings[0])
            view = copy.deepcopy(node)
            for item in view.findall('Component/OutputSockets/Item'):item.set('SocketDefVendorGuid',beautify.SOCKET_DEF['T','out'])
            local = interface_api.complete(view,reference=True)
            result[key] = {'module':key[0],'node':key[1],'target_key':target_key,'local_payload_sha256':fingerprint(node),
                           'binding_sha256':hashlib.sha256(repr(beautify.normalized(bindings[0])).encode()).hexdigest(),
                           'local_api_verified':True,'local_ports_verified':True,'local_api':local}
            views[key] = view;return view
        finally:visiting.discard(key)
    for key,node in nodes.items():
        if node.find('Component') is None or node.find('Component').get(beautify.XSI_TYPE)!='TBGReferenceNodeComponent':continue
        try:template(key)
        except (ValueError,KeyError):pass
    return result
