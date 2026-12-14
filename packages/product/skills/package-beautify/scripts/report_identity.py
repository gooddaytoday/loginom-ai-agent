"""Native report viewer identity facts; no movement or payload exemption."""
from collections import defaultdict
import beautify
import dependencies


def require(value, message):
    if not value:raise ValueError(message)


def view_index(roots):
    index=defaultdict(list)
    for module,root in roots.items():
        for unit,scope in dependencies.unit_scopes(root):
            for viewer in unit.findall('ModelViews/Nodes/Item'):
                if viewer.get('Guid'):index[viewer.get('Guid')].append((module,scope,viewer))
    return index


def native(data, roots, *, identities=None):
    """Default Modules grammar is strict; Structure selects fresh affected VIEW IDs."""
    if 'Reports.xml' not in data:return None,[]
    document=beautify.parse_xml(data['Reports.xml']);index=view_index(roots);rows=[]
    for item in document.findall('.//ModelReportViewItems/Item'):
        if identities is not None and item.get('ViewGlobalNodeId') not in identities:continue
        owner=item.getparent().getparent()
        while owner.tag=='Item' and owner.getparent() is not None and owner.getparent().tag=='ModelReportGroups':
            owner=owner.getparent().getparent()
        require(owner is document,'Unsupported report observer owner')
        require(document.tag=='Reports' and item.get('Guid') and set(item.attrib)<={'Guid','DisplayName','ViewGlobalNodeId'},'Unsupported report observer fields/owner')
        identity=item.get('ViewGlobalNodeId')
        require(identity and len(index[identity])==1,'Report ModelViews identity missing/ambiguous')
        module,scope,viewer=index[identity][0]
        rows.append({'module':module,'scope':scope,'viewer':viewer,'item':item,'path':document.getroottree().getpath(item)})
    return document,rows


def payload(element):
    return beautify.normalized(element),element.tail


def snapshot(roots, row):
    """Actual materialized viewer and complete incoming native endpoint facts."""
    module,scope,viewer=row['module'],row['scope'],row['viewer'];guid=viewer.get('Guid')
    flow=beautify.workflows(roots[module]).get(scope)
    require(flow is not None and viewer.getparent().getparent().getparent() is flow.getparent()
            and not beautify.raw_inherited_context(viewer),'Report observer inside opaque inherited ModelUnit requires separate proof')
    views=flow.getparent().find('ModelViews')
    identities=[v.get('Guid') for v in views.findall('Nodes/Item')]
    require(all(identities) and len(identities)==len(set(identities)),'Report ModelViews identity missing/ambiguous')
    links=views.findall('Links/Item');ids=[link.get('Guid') for link in links]
    require(all(ids) and len(ids)==len(set(ids)),'Report ModelViews links missing/ambiguous')
    incoming=[link for link in links if any(port.get('NodeGuid')==guid for port in link.findall('TargetPort'))]
    require(incoming,'Report ModelViews incoming producer missing')
    facts=[]
    for link in incoming:
        edge=beautify.endpoints(link)
        require(edge is not None and len(link.findall('SourcePort'))==len(link.findall('TargetPort'))==1 and edge[2]==guid,
                'Report ModelViews malformed incoming link')
        producers=[n for tag in beautify.NODE_CONTAINERS for n in flow.findall(tag+'/Item') if n.get('Guid')==edge[0]]
        require(len(producers)==1 and len([p for p in producers[0].findall('OutputPorts/Item') if p.get('Guid')==edge[1]])==1
                and len([p for p in viewer.findall('InputPorts/Item') if p.get('Guid')==edge[3]])==1,
                'Report ModelViews producer/port is not direct and resolved')
        facts.append((link.get('Guid'),edge,payload(link)))
    return {'viewer':payload(viewer),'links':sorted(facts,key=lambda item:item[0])}


def shadow(document, items):
    """Mask only proved typed attribute values in a separate FULL document."""
    clone=beautify.parse_xml(beautify.serialize(document))
    for item in items:
        path=document.getroottree().getpath(item);matches=clone.getroottree().xpath(path)
        require(len(matches)==1 and matches[0].get('ViewGlobalNodeId')==item.get('ViewGlobalNodeId'),'Report identity shadow mismatch')
        matches[0].attrib.pop('ViewGlobalNodeId')
    # XML comment delimiters contain hyphens, which are identity token
    # characters in the existing scan. Scan their actual text independently
    # as well; serialization alone would hide <!--identity--> at its edges.
    pieces=[];top=clone
    while top.getprevious() is not None:top=top.getprevious()
    while top is not None:
        for element in top.iter():
            pieces.extend(value for value in (*element.attrib.values(),element.text,element.tail) if value)
        top=top.getnext()
    return beautify.serialize(clone)+b'\n'+'\n'.join(pieces).encode('utf8')
