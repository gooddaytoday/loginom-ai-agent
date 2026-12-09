"""Loginom ZIP and native XML primitives, independent of CLI and operators."""
from collections import defaultdict
import copy
import hashlib
import math
from pathlib import Path, PurePosixPath
import re
import zipfile

from lxml import etree

from boundary import GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE, XSI_TYPE


MAX_MEMBER = 128 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024
MAX_ENTRIES = 10000
MAX_COORD = 2 ** 31 - 1
NODE_CONTAINERS = ('Nodes', 'ServiceNodes')
LINK_CONTAINERS = ('Links', 'ServiceLinks')
SERVICE_IDS = {GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE}


def file_hash(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def parse_xml(data):
    if re.search(br'<!\s*(DOCTYPE|ENTITY)\b', data, re.I):
        raise ValueError('DTD/entities are unsupported')
    try:
        root = etree.fromstring(data, etree.XMLParser(resolve_entities=False, no_network=True,
                            remove_blank_text=False, strip_cdata=False))
        if root.getroottree().docinfo.doctype:
            raise ValueError('DTD/entities are unsupported')
        return root
    except etree.XMLSyntaxError as error:
        raise ValueError('Invalid XML') from error


def serialize(root):
    # Never pretty-print or strip lines: these may be Python or other opaque text.
    return etree.tostring(root.getroottree(), encoding='UTF-8', xml_declaration=True, pretty_print=False)


class EncryptedArchiveError(ValueError):
    """The archive passed structural guards but contains encrypted entries."""


def checked_entries(archive):
    infos = archive.infolist()
    if len(infos) > MAX_ENTRIES:
        raise ValueError('Archive entry count exceeds 10000')
    names = [info.filename for info in infos]
    if len(names) != len(set(names)):
        raise ValueError('Duplicate archive member names')
    if sum(info.file_size for info in infos) > MAX_TOTAL:
        raise ValueError('Archive uncompressed size exceeds 512 MiB')
    for info in infos:
        normalized = info.filename.replace('\\', '/')
        if (info.file_size > MAX_MEMBER or normalized.startswith('/') or
                '..' in PurePosixPath(normalized).parts or ':' in normalized or normalized != info.filename):
            raise ValueError('Unsafe or unsupported archive entry')
    if any(info.flag_bits & 1 for info in infos):
        raise EncryptedArchiveError('Unsafe or unsupported encrypted archive entry')
    return infos


def read_member(path, name):
    """Read the named member after checking the metadata of the entire archive."""
    try:
        with zipfile.ZipFile(path) as archive:
            checked_entries(archive)
            try:
                member = archive.getinfo(name)
            except KeyError:
                return None
            return archive.read(member)
    except (zipfile.BadZipFile, RuntimeError, OSError) as error:
        raise ValueError('Cannot read .lgp archive') from error


def load(path):
    try:
        with zipfile.ZipFile(path) as archive:
            infos = checked_entries(archive)
            data = {info.filename: archive.read(info) for info in infos}
    except (zipfile.BadZipFile, RuntimeError, OSError) as error:
        raise ValueError('Cannot read .lgp archive') from error
    return infos, data, module_roots(data)


def module_members(data):
    suffix = '/Unit.xml'
    members = [name for name in data if name.endswith(suffix)]
    if 'PackageIndex.xml' not in data:
        return members

    units = parse_xml(data['PackageIndex.xml']).find('Units')
    if units is None:
        return members

    def normalize(path):
        return path.replace('\\', '/').strip('/')

    indexed = []
    legacy = units.findall('Unit')
    for item in units.findall('Item'):
        base = normalize(item.get('BasePath', ''))
        declarations = item.findall('Unit')
        if not base:
            legacy.extend(declarations)
            continue
        member = base + suffix
        for declaration in declarations:
            pointer = declaration.get('XMLFile')
            if pointer is not None and normalize(pointer).casefold() != member.casefold():
                raise ValueError('Inconsistent PackageIndex Unit.xml pointer: ' + member)
        indexed.append(member)
    if not indexed:
        return members

    # Legacy declarations can coexist with native items after a module addition.
    for declaration in legacy:
        pointer = normalize(declaration.get('XMLFile', ''))
        if pointer.endswith(suffix):
            indexed.append(pointer)
    by_name = defaultdict(list)
    for name in members:
        by_name[name.casefold()].append(name)
    selected = set()
    for name in indexed:
        matches = by_name[name.casefold()]
        if not matches:
            raise ValueError('Missing indexed Unit.xml: ' + name)
        if len(matches) != 1:
            raise ValueError('Ambiguous indexed Unit.xml: ' + name)
        selected.add(matches[0])
    return [name for name in members if name in selected]


def module_roots(data):
    modules = {name[:-len('/Unit.xml')]: parse_xml(data[name]) for name in module_members(data)}
    if not modules:
        raise ValueError('No module Unit.xml found')
    return modules


def scoped(scope, guid):
    return scope + '/' + guid if scope else guid


def workflows(root):
    result = {}

    def walk(workflow, scope):
        result[scope] = workflow
        seen = set()
        for tag in NODE_CONTAINERS:
            for item in workflow.findall(tag + '/Item'):
                guid = item.get('Guid') or item.get('__baseGuid')
                if not guid or '/' in guid or guid in seen:
                    raise ValueError('Missing or duplicate scoped node identity')
                seen.add(guid)
                inner = item.find('Component/Engine/ModelUnit/WorkFlow')
                if inner is not None:
                    walk(inner, scoped(scope, guid))
    workflow = root.find('WorkFlow')
    if workflow is None:
        raise ValueError('Module has no WorkFlow')
    walk(workflow, '')
    return result


def node_map(workflow):
    return {n.get('Guid') or n.get('__baseGuid'): n for tag in NODE_CONTAINERS
            for n in workflow.findall(tag + '/Item')}


def raw_inherited_context(node):
    """Raw overrides/tombstones and inherited ancestors are evidence, not natives.

    ReferencedVendorGuid alone denotes an ordinary instance and is deliberately
    not included. No effective inherited workflow is materialized here.
    """
    result = []
    for element in (node, *node.iterancestors()):
        attributes = {key: element.get(key) for key in ('__baseGuid', '__derived', '__deleted') if key in element.attrib}
        if attributes:
            result.append({'reason': 'raw_inherited_record' if element is node else 'inherited_ancestor_context',
                           'xml_path': element.getroottree().getpath(element), 'attributes': attributes})
    return result


def endpoints(item):
    source, target = item.find('SourcePort'), item.find('TargetPort')
    if source is None or target is None:
        return None
    return (source.get('NodeGuid'), source.get('PortGuid'),
            target.get('NodeGuid'), target.get('PortGuid'))


def find_guid(node, container, guid):
    return next((item for item in node.findall(container + '/Item') if item.get('Guid') == guid), None)


def ensure(parent, tag):
    element = parent.find(tag)
    if element is None:
        element = etree.SubElement(parent, tag)
    return element


def position_element(node, *, create=False):
    """Retain native annotation geometry: legacy flat attributes or Position."""
    positions = node.findall('Position')
    annotation = node.getparent() is not None and node.getparent().tag == 'Annotations'
    fields = {'Left', 'Top', 'Width', 'Height'}
    flat = fields & set(node.attrib) if annotation else set()
    if annotation and (len(positions) > 1 or flat and positions):
        raise ValueError('Ambiguous annotation geometry')
    if flat:
        if flat != fields:
            raise ValueError('Incomplete flat annotation geometry')
        geometry(node)
        return node
    if positions:
        return positions[0]
    return ensure(node, 'Position') if create else None


def geometry(position):
    if position is None:
        raise ValueError('Missing layout geometry')
    values = []
    for key, default in [('Left', 0), ('Top', 0), ('Width', 160), ('Height', 96)]:
        try:
            number = float(position.get(key, default))
        except (ValueError, TypeError, OverflowError) as error:
            raise ValueError('Unsupported layout geometry') from error
        if not math.isfinite(number) or number < -2 ** 31 or number > MAX_COORD:
            raise ValueError('Unsupported layout geometry')
        if key in ('Width', 'Height') and number < 0:
            raise ValueError('Unsupported negative layout size')
        values.append(number)
    return tuple(values)


def normalized(element, remove_position=False, remove_workflow=False):
    """XML infoset fingerprint, preserving meaningful whitespace and comments."""
    if element is None:
        return None
    node = copy.deepcopy(element)
    if remove_position:
        if position_element(element) is element:
            node.attrib.pop('Left', None); node.attrib.pop('Top', None)
        for pos in node.findall('Position'):
            pos.attrib.pop('Left', None)
            pos.attrib.pop('Top', None)
    if remove_workflow:
        inner = node.find('Component/Engine/ModelUnit/WorkFlow')
        if inner is not None:
            inner.getparent().remove(inner)

    def value(item):
        if not isinstance(item.tag, str):
            if isinstance(item, etree._ProcessingInstruction):
                return ('processing-instruction', item.target, item.text)
            return ('comment', item.text)
        return (item.tag, tuple(sorted(item.attrib.items())), item.text,
                tuple((value(child), child.tail) for child in item))
    return value(node)


def document_envelope(root):
    before = []
    current = root.getprevious()
    while current is not None:
        before.append((normalized(current), current.tail))
        current = current.getprevious()
    after = []
    current = root.getnext()
    while current is not None:
        after.append((normalized(current), current.tail))
        current = current.getnext()
    return tuple(reversed(before)), root.tail, tuple(after)
