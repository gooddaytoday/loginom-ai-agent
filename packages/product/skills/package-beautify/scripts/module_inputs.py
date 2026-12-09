"""Proved identity-table input consumption for direct module-root placement."""
import copy
import re

import beautify
import boundary
import dependencies
import layered_layout
import transport


def require(value, reason):
    if not value: raise ValueError(reason)


def prove(data, roots, homes, source_sha):
    extra={name:payload for name,payload in data.items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    index=dependencies.build(roots,extra); proofs=[]; consumed=set()
    for module, root in roots.items():
        workflow=root.find('WorkFlow'); nodes=beautify.node_map(workflow)
        for link in workflow.findall('Links/Item'):
            edge=beautify.endpoints(link)
            if edge is None or homes.get((module,edge[0]),module)==homes.get((module,edge[2]),module):continue
            producer=nodes[edge[0]];consumer=nodes[edge[2]];component=consumer.find('Component');engine=consumer.find('Component/Engine');inner=consumer.find('Component/Engine/ModelUnit/WorkFlow')
            require(consumer.get('VendorGuid')==boundary.VENDOR_SUBMODEL and consumer.get('Visibility') in (None,'mvPrivate') and consumer.get('AccessModifier') in (None,'amPrivate','private') and not consumer.get('PublishedName') and not consumer.get('__baseGuid') and component is not None and not component.attrib and engine is not None and dict(engine.attrib)=={boundary.XSI_TYPE:'TBGModelGenericComponentEngine'} and len(engine)==1 and inner is not None and not inner.getparent().attrib and not inner.attrib and {child.tag for child in component}=={'InputSockets','OutputSockets','Engine'} and {child.tag for child in inner}<={'Nodes','Links','ServiceNodes','ServiceLinks','Annotations'}, 'ROOT_CONSUMER_CONTEXT_UNSUPPORTED')
            require(not dependencies.archive_exclusions(index,module,edge[2]), 'ROOT_CONSUMER_OBSERVED_OR_REUSED')
            require(set(link.attrib)=={'Guid'} and len(link)==2 and set(link.find('SourcePort').attrib)==set(link.find('TargetPort').attrib)=={'NodeGuid','PortGuid'}, 'ROOT_UNKNOWN_CROSS_LINK')
            incoming=[item for item in workflow.findall('Links/Item') if beautify.endpoints(item) and beautify.endpoints(item)[2:]==edge[2:]]
            require(incoming==[link] and (module,edge[2],edge[3]) not in consumed, 'ROOT_INPUT_CARDINALITY')
            consumed.add((module,edge[2],edge[3]))
            input_nodes=inner.findall("ServiceNodes/Item[@Guid='"+boundary.GUID_INPUT_NODE+"']")
            require(len(input_nodes)==1 and input_nodes[0].get('VendorGuid')==boundary.VENDOR_INPUT_NODE and input_nodes[0].find('Component').get(boundary.XSI_TYPE)=='TBGModelInputComponent', 'ROOT_INPUT_NODE_UNSUPPORTED')
            input_node=input_nodes[0]
            elements=[]
            for owner, container in [(consumer,'InputPorts'),(component,'InputSockets'),(input_node,'OutputPorts'),(input_node.find('Component'),'OutputSockets')]:
                rows=owner.findall(container+"/Item[@Guid='"+edge[3]+"']")
                require(len(rows)==1, 'ROOT_INPUT_ELEMENTS_MISSING_OR_DUPLICATE')
                elements.append((container,rows[0].getparent().index(rows[0]),rows[0]))
            columns=transport.table_schema(producer,edge[1]); label=elements[0][2].get('DisplayName')
            source_schema=elements[1][2].find('Socket/DataSource')
            require(source_schema is not None and source_schema.get('SyncThroughColumns')=='true', 'ROOT_INPUT_NOT_FULL_IDENTITY_T')
            expected_port=beautify.etree.Element('Item',Guid=edge[3],DisplayName=label)
            expected_socket=boundary.build_full_socket_item(edge[3],label,'T',columns)
            expected_marker=boundary.build_marker_socket_item(edge[3],label,'T',columns)
            require(beautify.normalized(elements[0][2])==beautify.normalized(expected_port) and beautify.normalized(elements[2][2])==beautify.normalized(expected_port)
                    and beautify.normalized(elements[1][2])==beautify.normalized(expected_socket) and beautify.normalized(elements[3][2])==beautify.normalized(expected_marker), 'ROOT_INPUT_NOT_FULL_IDENTITY_T')
            uses=[item for item in inner.findall('Links/Item') if beautify.endpoints(item) and beautify.endpoints(item)[:2]==(boundary.GUID_INPUT_NODE,edge[3])]
            require(uses, 'ROOT_INPUT_UNUSED')
            for item in uses:
                route=beautify.endpoints(item)
                require(set(item.attrib)=={'Guid'} and set(item.find('SourcePort').attrib)==set(item.find('TargetPort').attrib)=={'NodeGuid','PortGuid'} and len(item)==2 and beautify.valid_endpoints(beautify.node_map(inner),route,'Links'), 'ROOT_INPUT_ROUTE_UNKNOWN')
            require(not any(beautify.endpoints(item) and boundary.GUID_INPUT_NODE in (beautify.endpoints(item)[0],beautify.endpoints(item)[2]) for item in inner.findall('ServiceLinks/Item')), 'ROOT_INPUT_CONTROL_OBSERVATION')
            known={element for _,_,item in elements for element in item.iter()}|{item.find('SourcePort') for item in uses}
            matcher=re.compile(r'(?<![\w-])'+re.escape(edge[3])+r'(?![\w-])')
            for element in consumer.iter():
                if not isinstance(element.tag,str) or element in known:continue
                require(not any(matcher.search(value) for value in [element.text or '', *element.attrib.values()]), 'ROOT_INPUT_UNKNOWN_OBSERVATION')
            ref=boundary.new_guid(source_sha,'module-consumer-reference',module,edge[0],edge[2],homes[module,edge[2]])
            require(ref not in beautify.node_map(inner) and boundary.new_guid(ref,'service') not in {item.get('Guid') for item in inner.findall('ServiceLinks/Item')}, 'ROOT_REFERENCE_ID_COLLISION')
            proofs.append({'module':module,'producer':edge[0],'consumer':edge[2],'source_port':edge[1],'input':edge[3],
                           'layout_before':[(tag,copy.deepcopy(item)) for tag in ('Nodes','ServiceNodes','Annotations') for item in inner.findall(tag+'/Item')], 'target_module':homes[module,edge[2]],'link':link,'link_index':workflow.find('Links').index(link), 'elements':elements,'uses':uses,'reference':ref})
    return proofs


def inject(proofs, nodes, *, layout=True):
    import modules
    references=set()
    for row in proofs:
        consumer=nodes[row['module'],row['consumer']];producer=nodes[row['module'],row['producer']]
        inner=consumer.find('Component/Engine/ModelUnit/WorkFlow')
        if row['reference'] not in references:
            inner.find('Nodes').append(modules.reference(producer,row['reference']))
            inner.find('ServiceLinks').append(boundary.build_link_item(boundary.new_guid(row['reference'],'service'),producer.get('GlobalNodeID') or producer.get('Guid'),boundary.GUID_SVC_COMPONENT_OUT,row['reference'],modules.REFERENCE_PORT))
            references.add(row['reference'])
        for link in row['uses']:
            link.find('SourcePort').set('NodeGuid',row['reference']);link.find('SourcePort').set('PortGuid',row['source_port'])
        for _,_,element in row['elements']:element.getparent().remove(element)
        row['link'].getparent().remove(row['link'])
        if producer.get('Visibility') not in ('mvInternal','mvPublic'):producer.set('Visibility','mvInternal')
    if layout:
        roots={module:node.getroottree().getroot() for (module,_),node in nodes.items()}
        geometry=layered_layout.geometry_context(roots)
        for module,consumer in {(row['module'],row['consumer']) for row in proofs}:layered_layout.arrange(nodes[module,consumer].find('Component/Engine/ModelUnit/WorkFlow'),context=geometry)


def inverse(proofs, roots):
    import modules
    restored=set(); layouts=set(); insertions=[]
    for row in proofs:
        consumer=beautify.find_guid(roots[row['target_module']].find('WorkFlow'),'Nodes',row['consumer'])
        require(consumer is not None,'ROOT_INVERSE_CONSUMER_MISSING')
        inner=consumer.find('Component/Engine/ModelUnit/WorkFlow')
        if (row['module'],row['consumer']) not in layouts:
            for tag,old in row['layout_before']:
                current=beautify.find_guid(inner,tag,old.get('Guid'))
                require(current is not None,'ROOT_INVERSE_LAYOUT_OBJECT_MISSING')
                restore_position(old,current)
            layouts.add((row['module'],row['consumer']))
        input_node=beautify.find_guid(inner,'ServiceNodes',boundary.GUID_INPUT_NODE)
        require(input_node is not None,'ROOT_INVERSE_INPUT_NODE_MISSING')
        for old in row['uses']:
            current=beautify.find_guid(inner,'Links',old.get('Guid'))
            require(current is not None and beautify.endpoints(current)[:2]==(row['reference'],row['source_port']), 'ROOT_INVERSE_INPUT_ENDPOINT_CHANGED')
            current.find('SourcePort').set('NodeGuid',boundary.GUID_INPUT_NODE);current.find('SourcePort').set('PortGuid',row['input'])
        for number,(container,index,element) in enumerate(row['elements']):
            owner=consumer if number==0 else consumer.find('Component') if number==1 else input_node if number==2 else input_node.find('Component')
            require(beautify.find_guid(owner,container,row['input']) is None,'ROOT_INVERSE_CONSUMED_INPUT_REAPPEARED')
            insertions.append((owner.find(container),index,element))
        roots[row['module']].find('WorkFlow/Links').insert(row['link_index'],copy.deepcopy(row['link']))
        if row['reference'] in restored:continue
        reference=beautify.find_guid(inner,'Nodes',row['reference']);service=beautify.find_guid(inner,'ServiceLinks',boundary.new_guid(row['reference'],'service'))
        require(reference is not None and service is not None,'ROOT_INVERSE_REFERENCE_MISSING')
        reference.getparent().remove(reference);service.getparent().remove(service);restored.add(row['reference'])
    # Restore original ordinal positions across all consumed inputs together.
    # Link order need not match the four interface containers' item order.
    for container,index,element in sorted(insertions,key=lambda row:(id(row[0]),row[1])):container.insert(index,copy.deepcopy(element))


def restore_position(old,current):
    before=old.find('Position');actual=current.find('Position')
    if before is None:
        require(actual is None or set(actual.attrib)<={'Left','Top'} and len(actual)==0 and actual.text is None, 'ROOT_INVERSE_POSITION_CONTEXT_CHANGED')
        if actual is not None:current.remove(actual)
        return
    require(actual is not None and {key:value for key,value in actual.attrib.items() if key not in ('Left','Top')}=={key:value for key,value in before.attrib.items() if key not in ('Left','Top')} and actual.text==before.text and len(actual)==len(before), 'ROOT_INVERSE_POSITION_CONTEXT_CHANGED')
    for key in ('Left','Top'):
        if key in before.attrib:actual.set(key,before.get(key))
        else:actual.attrib.pop(key,None)
