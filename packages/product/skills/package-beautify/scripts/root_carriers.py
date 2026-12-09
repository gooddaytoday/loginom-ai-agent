"""Preserve configured consumer boundaries using source-proved native carriers.

No input projection or consumer rewrite is permitted in this opt-in path.
"""
import copy
import re

import beautify
import boundary
import dependencies
import transport


def require(value, reason):
    if not value: raise ValueError(reason)


def co_relocated_exec(observation, binding, catalog, base, units, roots, context, homes, module, owner):
    """Existing global BaseNode service proof, never same-destination inference."""
    import modules
    caller_record=observation['consumer'];scope=caller_record['scope'];guid=caller_record['guid']
    require(caller_record['module']==module and scope and not scope.startswith('$catalog:'),'ROOT_CONSUMER_EXTERNAL_REUSE')
    caller_root=scope.split('/')[0];destination=homes.get((module,owner))
    require(destination is not None and homes.get((module,caller_root))==destination,'ROOT_CONSUMER_EXTERNAL_REUSE')
    root_node=beautify.find_guid(roots[module].find('WorkFlow'),'Nodes',caller_root)
    caller=beautify.node_map(units[scope].find('WorkFlow')).get(guid)
    require(root_node is not None and root_node.find('Component/Engine/ModelUnit/WorkFlow') is not None and caller is not None,'ROOT_CONSUMER_EXTERNAL_REUSE')
    for node in (root_node,caller,base):
        require(node.get('Visibility') in (None,'mvPrivate','mvInternal') and not node.get('PublishedName') and node.get('AccessModifier') in (None,'private','amPrivate'),'ROOT_CONSUMER_PUBLIC_CONTEXT')
    require(binding['kind']=='TBGExecNodeComponent','ROOT_CONSUMER_EXTERNAL_REUSE')
    declaration=units[catalog['scope']].find('Vendors/Item[@Guid="'+catalog['guid']+'"]')
    require(declaration.get('Visibility')=='mvInternal' and not declaration.find('Vendor').get('PublishedName'),'ROOT_CONSUMER_PUBLIC_CONTEXT')
    identity=base.get('GlobalNodeID')
    require(identity,'ROOT_CONSUMER_GLOBAL_BASE_UNPROVED')
    globals_found=[]
    for original_module,root in roots.items():
        for unit,original_scope in dependencies.unit_scopes(root):
            for node in beautify.node_map(unit.find('WorkFlow')).values():
                value=node.get('GlobalNodeID') or (node.get('Guid') if not original_scope and node.getparent().tag=='Nodes' else None)
                if value and value.casefold()==identity.casefold():globals_found.append(node)
    require(globals_found==[base],'ROOT_CONSUMER_GLOBAL_BASE_UNPROVED')
    services=[row for row in context['vendor_service_bindings'] if row['module']==module and row['scope']==scope and row['target']==guid]
    require(len(services)==1,'ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    service=services[0];workflow=units[scope].find('WorkFlow')
    links=[item for item in workflow.findall('ServiceLinks/Item') if item.get('Guid')==service['link']]
    require(len(links)==1,'ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    link=links[0];edge=beautify.endpoints(link)
    require(edge is not None and edge[0]==identity and edge[2]==guid and link.get('Guid') and set(link.attrib)<={'Guid','Activatable'} and link.get('Activatable') in (None,'true','false') and len(link)==2
            and all(set(link.find(tag).attrib)=={'NodeGuid','PortGuid'} and len(link.find(tag))==0 for tag in ('SourcePort','TargetPort')),'ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    source_ports=[port for port in base.findall('ServiceOutputPorts/Item') if port.get('Guid')==edge[1]]
    target_ports=[port for port in caller.findall('ServiceInputPorts/Item') if port.get('Guid')==edge[3]]
    require(len(source_ports)==len(target_ports)==1 and source_ports[0].get('Name')=='DependentNodeOutputPort' and target_ports[0].get('Name')=='BaseNode','ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    expected={'module':module,'scope':scope,'link':link.get('Guid'),'global_source':identity,'source_module':module,
              'source_owner':catalog['scope'],'base':catalog['base'],'declaration':catalog['guid'],'alias':catalog['alias'],
              'source_port':edge[1],'target':guid,'target_port':edge[3],'link_sha256':modules.payload_hash(link)}
    require(service==expected,'ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    # No second native BaseNode dependency may be hidden outside the proof row.
    require([item for item in workflow.findall('ServiceLinks/Item') if beautify.endpoints(item) and beautify.endpoints(item)[2:]==edge[2:]]==[link],'ROOT_CONSUMER_SERVICE_PROOF_MISSING')
    return {'kind':'co_relocated_exec','observation':copy.deepcopy(observation),'catalog':copy.deepcopy(catalog),'service_xml_path':link.getroottree().getpath(link),
            'binding':copy.deepcopy(binding),'service':copy.deepcopy(service),
            'placement':{'source_module':module,'caller_root':caller_root,'owner_root':owner,'source_scope':scope,
                         'destination_module':destination,'destination_scope':scope,'declaration_scope':catalog['scope']}}


def require_local_reference_endpoints(flow, binding, links):
    """Check the exact typed ports and link identities used by this Ref."""
    import carrier_projection as carrier
    import endpoint_contracts

    link_ids = [carrier.identity_key(link.get('Guid')) for tag in ('Links', 'ServiceLinks')
                for link in flow.findall(tag + '/Item')]
    receivers = [item for tag in ('Nodes', 'ServiceNodes') for item in flow.findall(tag + '/Item')]
    for link in [binding, *links]:
        guid = link.get('Guid')
        require(guid and link_ids.count(carrier.identity_key(guid)) == 1, 'LOCAL_NATIVE_REFERENCE_LINK_ID')
    for link in links:
        source, target = link.find('SourcePort'), link.find('TargetPort')
        require(len(link) == 2 and set(link.attrib) <= {'Guid', 'DisplayName'}
                and all(end is not None and set(end.attrib) == {'NodeGuid', 'PortGuid'} and not len(end)
                        and end.get('PortGuid') for end in (source, target)), 'LOCAL_NATIVE_REFERENCE_DELIVERY_SHAPE')
        for element in (link, source, target):
            endpoint_contracts.whitespace(element)
        producer, _, consumer, target_port = beautify.endpoints(link)
        require(producer and consumer, 'LOCAL_NATIVE_REFERENCE_DELIVERY_ID')
        matches = [item for item in receivers
                   if carrier.identity_key(item.get('Guid')) == carrier.identity_key(consumer)]
        require(len(matches) == 1 and matches[0].get('Guid') == consumer, 'LOCAL_NATIVE_REFERENCE_RECEIVER_ID')
        receiver = matches[0]
        require(len(receiver.findall('InputPorts')) == len(receiver.findall('Component/InputSockets')) == 1,
                'LOCAL_NATIVE_REFERENCE_RECEIVER_CONTAINERS')
        endpoint_contracts.unique(receiver, 'InputPorts/Item', target_port)
        item = endpoint_contracts.unique(receiver, 'Component/InputSockets/Item', target_port)
        sockets = item.findall('Socket')
        require(len(sockets) == 1 and len(item) == 1
                and sockets[0].get(beautify.XSI_TYPE) == 'TBGTuneDataSourceSocket'
                and item.get('SocketDefVendorGuid') in (None, boundary.SOCKET_DEF['T', 'in']),
                'LOCAL_NATIVE_REFERENCE_TABLE_INPUT')
        constraints, payload = sockets[0].find('Constraints'), sockets[0].find('DataSource')
        require([child.tag for child in sockets[0]] == ['Constraints', 'DataSource']
                and not constraints.attrib and not len(constraints)
                and len(payload) <= 1 and all(child.tag == 'ColumnDefs' for child in payload),
                'LOCAL_NATIVE_REFERENCE_SOCKET_PAYLOAD')



def local_native_references(data, roots, sources, homes):
    """Prove existing native T references whose source will share their module."""
    import carrier_projection as carrier
    import boundary_split
    import endpoint_contracts
    import modules

    scopes = {module: beautify.workflows(root) for module, root in roots.items()}
    publishers = {}
    for location, destination in sources.items():
        module, identity = location
        node = beautify.node_map(scopes[module][''])[identity]
        global_id = node.get('GlobalNodeID')
        if (global_id and dependencies.UUID.fullmatch(global_id)
                and global_id.casefold() != identity.casefold()
                and node.get('Visibility') == 'mvInternal' and not node.get('PublishedName')
                and node.find(carrier.INNER) is not None):
            publishers[global_id.casefold()] = (location, destination, node)
    if not publishers:
        return []
    refs = {}
    for module, flows in scopes.items():
        for scope, flow in flows.items():
            for node in flow.findall('Nodes/Item'):
                engine = node.find('Component/Engine')
                if engine is None or engine.get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine':
                    continue
                global_id = (engine.get('GlobalNodeID') or '').casefold()
                if global_id in publishers:
                    refs.setdefault(global_id, []).append((module, scope, flow, node))
    if not refs:
        return []
    documents = [*roots.values(), *(beautify.parse_xml(payload) for name, payload in data.items()
                                   if name.lower().endswith('.xml') and not name.endswith('/Unit.xml'))]
    definitions = carrier.identity_definitions(roots)
    proofs = []
    for identity, readers in refs.items():
        location, destination, node = publishers[identity]
        known = definitions.get(identity, ())
        if len(known) != 1 or known[0]['kind'] != 'workflow' or known[0]['node'] is not node:
            continue
        try:
            ports, _ = modules.output_contract(node)
            case_keys = {port.get('Guid', '').casefold() for port in ports}
            require(len(ports) <= 4 and len(case_keys) == len(ports) and '' not in case_keys,
                    'LOCAL_NATIVE_REFERENCE_OUTPUT_CAP_OR_IDENTITY')
            require(all(endpoint_contracts.read(node, port.get('Guid'), allow_marker=True)['kind'] == 'T' for port in ports),
                    'LOCAL_NATIVE_REFERENCE_TABLE_OUTPUTS')
            service = [port for port in node.findall('ServiceOutputPorts/Item')
                       if port.get('Name') == 'ComponentOutputPort'
                       or carrier.identity_key(port.get('Guid')) == boundary.GUID_SVC_COMPONENT_OUT]
            require(len(node.findall('ServiceOutputPorts')) == 1 and len(service) == 1
                    and service[0].get('Guid') == boundary.GUID_SVC_COMPONENT_OUT
                    and service[0].get('Name') == 'ComponentOutputPort' and not len(service[0]),
                    'LOCAL_NATIVE_REFERENCE_SERVICE_OUTPUT')
            allowed = {(node, 'GlobalNodeID')}
            selected = []
            for module, scope, flow, ref in readers:
                owner = scope.split('/', 1)[0]
                require(scope and homes.get((module, owner)) == destination, 'LOCAL_NATIVE_REFERENCE_DESTINATION')
                wiring = carrier.reference_wiring(node, ref, flow)
                require(wiring is not None, 'LOCAL_NATIVE_REFERENCE_WIRING')
                engine, binding, links = wiring
                guid = ref.get('Guid')
                require(guid and engine.get('GlobalNodeID') == node.get('GlobalNodeID'),
                        'LOCAL_NATIVE_REFERENCE_IDENTITY')
                require_local_reference_endpoints(flow, binding, links)
                ref_uses = {(ref, 'Guid'), (binding.find('TargetPort'), 'NodeGuid')}
                ref_uses.update((link.find('SourcePort'), 'NodeGuid') for link in links)
                for document in documents:
                    boundary_split.identity_uses(document, {guid}, ref_uses)
                permitted = {(engine, 'GlobalNodeID'), (binding.find('SourcePort'), 'NodeGuid')}
                allowed.update(permitted)
                selected.append({
                    'source': location,
                    'module': module,
                    'scope': scope,
                    'reference': guid,
                    'destination_module': destination,
                    'global_id': node.get('GlobalNodeID'),
                    'engine_path': engine.getroottree().getpath(engine) + '/@GlobalNodeID',
                    'binding_path': binding.getroottree().getpath(binding),
                    'allowed': permitted,
                    'reference_sha256': modules.payload_hash(ref),
                    'binding_sha256': modules.payload_hash(binding),
                    'deliveries': [modules.payload_hash(link) for link in links],
                })
            for document in documents:
                boundary_split.identity_uses(document, {identity}, allowed)
        except ValueError:
            # The ordinary Modules guards still own incomplete reference proof.
            continue
        proofs.extend(selected)
    return proofs


def local_reference_report(row):
    report = {key: value for key, value in row.items() if key not in ('engine_path', 'binding_path', 'allowed')}
    report['source'] = list(row['source'])
    return report


def confirmed_reference_observation(index, context, source, observation):
    """Resolve the one archived observation using a separate exact XML proof."""
    if observation['dependency_type'] != 'node_reference' or context is None:
        return None
    for row in context.get('local_native_references', ()):
        consumer = observation['consumer']
        if (row['source'] != source or consumer['module'] != row['module']
                or consumer['id'] != beautify.scoped(row['scope'], row['reference'])
                or observation['xml_path'] != row['engine_path']
                or observation['component_links'] != [row['binding_path']]):
            continue
        matches = [candidate for candidate in index['observations']
                   if candidate['dependency_type'] == 'node_reference' and candidate['consumer'] == consumer
                   and candidate['xml_path'] == row['engine_path']]
        # The generic observer uses scoped Guid for a service source. A
        # canonical GlobalNodeID binding can therefore report this conflict.
        if (len(matches) == 1 and matches[0]['status'] in ('resolved', 'conflicting_component_link')
                and len(matches[0]['targets']) == 1):
            target = matches[0]['targets'][0]
            if (target['module'], target['id']) == source and target['kind'] == 'workflow':
                return {'kind':'co_relocated_native_reference', **local_reference_report(row)}
    return None


def preserved_consumer_context(index, module, identity, roots, context, homes):
    """Typed whole-owner preservation; Archive/consumption guards stay separate."""
    import modules
    def inside(record):
        if record.get('module')!=module or record.get('kind') not in ('workflow','vendor_declaration'):return False
        value=record.get('scope','') if record['kind']=='vendor_declaration' else record.get('id','')
        live=value.removeprefix('$catalog:').split('|',1)[0]
        return live==identity or live.startswith(identity+'/')
    units={scope:unit for unit,scope in dependencies.unit_scopes(roots[module])}
    exclusions=dependencies.archive_exclusions(index,module,identity);proofs=[];approved_outside=set()
    for observation in exclusions:
        reference = confirmed_reference_observation(index, context, (module, identity), observation)
        if reference is not None:
            proofs.append(reference)
            continue
        require(context is not None and observation['status']=='resolved' and all(inside(target) for target in observation['targets']),'ROOT_CONSUMER_OBSERVED_OR_REUSED')
        consumer=observation['consumer'];targets=observation['targets'];kind=observation['dependency_type']
        if kind=='vendor_instance':continue  # qualified against its catalog below
        require(inside(consumer),'ROOT_CONSUMER_OBSERVED_OR_REUSED')
        if kind=='vendor_base':
            require(consumer['kind']=='vendor_declaration' and len(targets)==1,'ROOT_CONSUMER_REUSE_PROOF_MISSING')
            target=targets[0]
            require(len([row for row in index['observations'] if row['dependency_type']=='vendor_base' and row['consumer']==consumer])==1,'ROOT_CONSUMER_REUSE_PROOF_MISSING')
            matches=[row for row in context['catalog_declarations'] if row['module']==module and row['scope']==consumer['scope'] and row['alias']==consumer['id'] and row['base']==target['guid']]
            require(len(matches)==1,'ROOT_CONSUMER_REUSE_PROOF_MISSING')
            row=matches[0];unit=units[row['scope']]
            item=unit.find('Vendors/Item[@Guid="'+row['guid']+'"]');declaration=item.find('Vendor') if item is not None else None
            base=beautify.node_map(units[target['scope']].find('WorkFlow')).get(target['guid'])
            require(item is not None and declaration is not None and base is not None and item.get('Visibility') in (None,'mvInternal') and not item.get('PublishedName') and not declaration.get('PublishedName')
                    and declaration.getroottree().getpath(declaration)==observation['xml_path'] and modules.payload_hash(item)==row['declaration_sha256'] and modules.payload_hash(base.find('Component'))==row['base_component_sha256'],'ROOT_CONSUMER_REUSE_PROOF_MISSING')
            bindings=[binding for binding in context['local_bindings'] if binding['alias']==row['alias'] and binding['declaration_module']==module and binding['declaration_scope']==row['scope']]
            observed=[]
            for use in index['observations']:
                if use['dependency_type']!='vendor_instance' or target not in use['targets']:continue
                caller_record=use['consumer'];caller_module=caller_record.get('module');caller_scope=caller_record.get('scope')
                caller_units={scope:unit for unit,scope in dependencies.unit_scopes(roots[caller_module])} if caller_module in roots else {}
                caller=beautify.node_map(caller_units[caller_scope].find('WorkFlow')).get(caller_record.get('guid')) if caller_scope in caller_units else None
                component=caller.find('Component') if caller is not None else None
                if component is None or component.get('ReferencedVendorGuid')!=row['alias']:continue
                require(use['status']=='resolved' and use['targets']==[target] and caller_record['kind']=='workflow'
                        and caller_record['id']==beautify.scoped(caller_scope,caller_record['guid']) and use['xml_path']==component.getroottree().getpath(component)+'/@ReferencedVendorGuid','ROOT_CONSUMER_REUSE_PROOF_MISSING')
                expected={'module':caller_module,'scope':caller_scope,'node':caller_record['guid'],'alias':row['alias'],
                          'declaration_module':module,'declaration_scope':row['scope'],'declaration':row['guid'],'base':row['base'],
                          'kind':component.get(boundary.XSI_TYPE),'component_sha256':modules.payload_hash(component)}
                matched=[binding for binding in context['local_bindings'] if binding['module']==caller_module and binding['scope']==caller_scope and binding['node']==caller_record['guid']]
                require(matched==[expected],'ROOT_CONSUMER_REUSE_PROOF_MISSING');observed.append(expected)
                if not inside(caller_record):
                    require(target['scope']==row['scope'],'ROOT_CONSUMER_REUSE_PROOF_MISSING')
                    proof=co_relocated_exec(use,expected,row,base,units,roots,context,homes,module,identity)
                    proofs.append(proof);approved_outside.add(use['xml_path'])
            require(sorted(bindings,key=repr)==sorted(observed,key=repr),'ROOT_CONSUMER_REUSE_PROOF_MISSING')
            proofs.append({'kind':kind,'scope':row['scope'],'alias':row['alias'],'base':row['base'],'declaration_sha256':row['declaration_sha256'],'base_component_sha256':row['base_component_sha256']})
        elif kind=='published_declaration':
            require(consumer['kind']=='workflow' and len(targets)==1 and targets[0]['id']==consumer['id'],'ROOT_CONSUMER_PUBLIC_CONTEXT')
            node=beautify.node_map(units[consumer['scope']].find('WorkFlow')).get(consumer['guid'])
            require(node is not None and node.get('Visibility')=='mvInternal' and not node.get('PublishedName') and (node,'Guid') in context['allowed']
                    and node.getroottree().getpath(node)==observation['xml_path'],'ROOT_CONSUMER_PUBLIC_CONTEXT')
            proofs.append({'kind':'retained_internal_declaration','id':consumer['id'],'component_sha256':modules.payload_hash(node.find('Component'))})
        else:raise ValueError('ROOT_CONSUMER_OBSERVED_OR_REUSED')
    require(all(row['xml_path'] in approved_outside for row in exclusions if row['dependency_type']=='vendor_instance'),'ROOT_CONSUMER_OBSERVED_OR_REUSED')
    return proofs


def prove(data, roots, homes, source_sha, *, context=None):
    extra={name:payload for name,payload in data.items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    import modules
    index=dependencies.build(roots,extra); proofs=[]; consumed=set(); consumer_context={}
    global_definitions={}
    for module,root in roots.items():
        for unit,scope in dependencies.unit_scopes(root):
            nodes=[node for tag in beautify.NODE_CONTAINERS for node in unit.findall('WorkFlow/'+tag+'/Item')]
            identities=[node.get('Guid') or node.get('__baseGuid') for node in nodes]
            require(None not in identities and len(set(value.casefold() for value in identities))==len(identities),'ROOT_DUPLICATE_SCOPED_ID')
            for node in nodes:
                identity=node.get('GlobalNodeID') or (node.get('Guid') if not scope and node.getparent().tag=='Nodes' else None)
                if identity:global_definitions.setdefault(identity.casefold(),[]).append(node)
    for module, root in roots.items():
        workflow=root.find('WorkFlow'); nodes=beautify.node_map(workflow)
        for link in workflow.findall('Links/Item'):
            edge=beautify.endpoints(link)
            if edge is None or homes.get((module,edge[0]),module)==homes.get((module,edge[2]),module):continue
            producer=nodes[edge[0]];consumer=nodes[edge[2]];component=consumer.find('Component');engine=consumer.find('Component/Engine');inner=consumer.find('Component/Engine/ModelUnit/WorkFlow')
            require(component is not None and len(component)==3 and inner is not None and len({child.tag for child in inner})==len(inner),'ROOT_CONSUMER_CONTEXT_UNSUPPORTED')
            require(consumer.get('VendorGuid')==boundary.VENDOR_SUBMODEL and consumer.get('Visibility') in (None,'mvPrivate','mvInternal') and consumer.get('AccessModifier') in (None,'amPrivate','private') and not consumer.get('PublishedName') and not consumer.get('__baseGuid') and component is not None and not component.attrib and engine is not None and dict(engine.attrib)=={boundary.XSI_TYPE:'TBGModelGenericComponentEngine'} and len(engine)==1 and inner is not None and not inner.getparent().attrib and not inner.attrib and {child.tag for child in component}=={'InputSockets','OutputSockets','Engine'} and {child.tag for child in inner}<={'Nodes','Links','ServiceNodes','ServiceLinks','Annotations'}, 'ROOT_CONSUMER_CONTEXT_UNSUPPORTED')
            key=(module,edge[2])
            # Roots, context and homes are unchanged throughout this prove call.
            # Only the whole-consumer proof is shared; every input is audited.
            if key not in consumer_context:consumer_context[key]=preserved_consumer_context(index,module,edge[2],roots,context,homes)
            reuse_proof=copy.deepcopy(consumer_context[key])
            if consumer.get('Visibility')=='mvInternal':
                require(len([row for row in reuse_proof if row['kind']=='retained_internal_declaration' and row['id']==edge[2] and row['component_sha256']==modules.payload_hash(component)])==1,'ROOT_CONSUMER_INTERNAL_PROOF_REQUIRED')
            require(set(link.attrib)=={'Guid'} and len(link)==2 and set(link.find('SourcePort').attrib)==set(link.find('TargetPort').attrib)=={'NodeGuid','PortGuid'}, 'ROOT_UNKNOWN_CROSS_LINK')
            incoming=[item for item in workflow.findall('Links/Item') if beautify.endpoints(item) and beautify.endpoints(item)[2:]==edge[2:]]
            require(incoming==[link] and (module,edge[2],edge[3]) not in consumed, 'ROOT_INPUT_CARDINALITY')
            consumed.add((module,edge[2],edge[3]))
            input_nodes=inner.findall("ServiceNodes/Item[@Guid='"+boundary.GUID_INPUT_NODE+"']")
            require(len(input_nodes)==1 and input_nodes[0].get('VendorGuid')==boundary.VENDOR_INPUT_NODE and input_nodes[0].find('Component') is not None and input_nodes[0].find('Component').get(boundary.XSI_TYPE)=='TBGModelInputComponent', 'ROOT_INPUT_NODE_UNSUPPORTED')
            input_node=input_nodes[0]
            elements=[]
            for owner, container in [(consumer,'InputPorts'),(component,'InputSockets'),(input_node,'OutputPorts'),(input_node.find('Component'),'OutputSockets')]:
                rows=owner.findall(container+"/Item[@Guid='"+edge[3]+"']")
                require(len(rows)==1, 'ROOT_INPUT_ELEMENTS_MISSING_OR_DUPLICATE')
                elements.append((container,rows[0].getparent().index(rows[0]),rows[0]))
            modules.output_contract(producer)
            require(global_definitions.get((producer.get('GlobalNodeID') or producer.get('Guid')).casefold())==[producer],'ROOT_PRODUCER_GLOBAL_ID_AMBIGUOUS')
            columns=transport.table_schema(producer,edge[1])
            require(beautify.port_info(consumer,edge[3],'Input')['kind']=='T', 'ROOT_INPUT_NOT_TABLE')
            require(elements[1][2].get('SocketDefVendorGuid')==boundary.SOCKET_DEF['T','in'] and elements[1][2].find('Socket/DataSource') is not None
                    and elements[3][2].get('SocketDefVendorGuid')==boundary.SOCKET_DEF['T','out'] and elements[3][2].find('Socket') is not None
                    and elements[3][2].find('Socket').get(boundary.XSI_TYPE)=='TBGModelOutputSocket', 'ROOT_INPUT_NODE_UNSUPPORTED')
            uses=[item for item in inner.findall('Links/Item') if beautify.endpoints(item) and beautify.endpoints(item)[:2]==(boundary.GUID_INPUT_NODE,edge[3])]
            # Preserve retains the native API and incoming dependency even when
            # this input has no ordinary inner route. No route is synthesized.
            for item in uses:
                route=beautify.endpoints(item)
                require(item.get('Guid') and set(item.attrib)<={'Guid','DisplayName'} and set(item.find('SourcePort').attrib)==set(item.find('TargetPort').attrib)=={'NodeGuid','PortGuid'} and len(item)==2 and len(item.find('SourcePort'))==len(item.find('TargetPort'))==0 and beautify.valid_endpoints(beautify.node_map(inner),route,'Links'), 'ROOT_INPUT_ROUTE_UNKNOWN')
            require(not any(beautify.endpoints(item) and boundary.GUID_INPUT_NODE in (beautify.endpoints(item)[0],beautify.endpoints(item)[2]) for item in inner.findall('ServiceLinks/Item')), 'ROOT_INPUT_CONTROL_OBSERVATION')
            known={element for _,_,item in elements for element in item.iter()}|{item.find('SourcePort') for item in uses}
            matcher=re.compile(r'(?<![\w-])'+re.escape(edge[3])+r'(?![\w-])',re.IGNORECASE if dependencies.UUID.fullmatch(edge[3]) else 0)
            for element in consumer.iter():
                if not isinstance(element.tag,str) or element in known:continue
                require(not any(matcher.search(value) for value in [element.text or '', element.tail or '', *element.attrib.values()]), 'ROOT_INPUT_UNKNOWN_OBSERVATION')
            carrier=boundary.new_guid(source_sha,'module-input-carrier',module,edge[0],homes[module,edge[2]])
            proofs.append({'module':module,'producer':edge[0],'consumer':edge[2],'source_port':edge[1],'input':edge[3],
                           'target_module':homes[module,edge[2]],'link':link,'carrier':carrier,'columns':columns,'preserved_context':reuse_proof})
    # All generated scoped/global identities are checked before any mutation.
    identities={element.get(key).casefold() for root in roots.values() for element in root.iter() for key in ('Guid','GlobalNodeID') if element.get(key)}
    generated=set()
    for key, rows in grouped(proofs).items():
        producer=beautify.find_guid(roots[key[0]].find('WorkFlow'),'Nodes',key[1])
        node=build(rows,producer)
        declarations=[node,*node.findall('.//WorkFlow/Nodes/Item'),*node.findall('.//WorkFlow/ServiceNodes/Item')]
        fresh_ids=[item.get('Guid') for item in declarations if item.get('Guid') not in beautify.SERVICE_IDS]
        fresh_ids.extend(item.get('GlobalNodeID') for item in declarations if item.get('GlobalNodeID'))
        fresh_ids.extend(item.get('Guid') for item in node.findall('.//WorkFlow/Links/Item')+node.findall('.//WorkFlow/ServiceLinks/Item'))
        fresh={value.casefold() for value in fresh_ids}
        require(len(fresh)==len(fresh_ids),'ROOT_CARRIER_ID_COLLISION')
        require(not fresh & (identities|generated), 'ROOT_CARRIER_ID_COLLISION')
        generated.update(fresh)
        require(node.get('Guid') not in {guid for (module,guid),home in homes.items() if home==key[2]}, 'ROOT_CARRIER_ID_COLLISION')
    return proofs


def grouped(proofs):
    result={}
    for row in proofs:result.setdefault((row['module'],row['producer'],row['target_module']),[]).append(row)
    return result


def build(rows,producer):
    import modules
    guid=rows[0]['carrier']; ref_guid=boundary.new_guid(guid,'reference')
    requested={row['source_port']:row for row in rows}
    outputs=[(port.get('Guid'),port.get('DisplayName') or port.get('Name') or 'Result','T',requested[port.get('Guid')]['columns'])
             for port in producer.findall('OutputPorts/Item') if port.get('Guid') in requested]
    nodes,links,services,service_links,notes=[beautify.etree.Element(tag) for tag in ('Nodes','Links','ServiceNodes','ServiceLinks','Annotations')]
    nodes.append(modules.reference(producer,ref_guid))
    services.extend([boundary.build_input_node([],guid),boundary.build_output_node(outputs,guid),boundary.build_variables_node(guid)])
    for port,_,_,_ in outputs:links.append(boundary.build_link_item(boundary.new_guid(guid,'output',port),ref_guid,port,boundary.GUID_OUTPUT_NODE,port))
    service_links.append(boundary.build_link_item(boundary.new_guid(guid,'service'),producer.get('GlobalNodeID') or producer.get('Guid'),boundary.GUID_SVC_COMPONENT_OUT,ref_guid,modules.REFERENCE_PORT))
    return boundary.build_submodel_item(guid,boundary.new_guid(guid,'global'),'Ссылка: '+(producer.get('DisplayName') or 'данные'),[],outputs,nodes,links,services,service_links,notes)


def inverse(proofs, roots, expected):
    import modules
    for key,rows in grouped(proofs).items():
        module,producer,target=key;guid=rows[0]['carrier']
        current=beautify.find_guid(roots[target].find('WorkFlow'),'Nodes',guid)
        require(current is not None,'ROOT_INVERSE_CARRIER_MISSING')
        candidate=copy.deepcopy(current);old=expected[guid]
        modules.restore_position(old,candidate)
        require(beautify.normalized(candidate)==beautify.normalized(old),'ROOT_INVERSE_CARRIER_CHANGED')
        for row in rows:
            link=beautify.find_guid(roots[target].find('WorkFlow'),'Links',row['link'].get('Guid'))
            require(link is not None and beautify.endpoints(link)==(guid,row['source_port'],row['consumer'],row['input']), 'ROOT_INVERSE_CARRIER_TARGET_CHANGED')
            # The original link object has been retargeted by rebuild; only its
            # source identity is permitted to change, all other payload survives.
            link.find('SourcePort').set('NodeGuid',producer)
        current.getparent().remove(current)
