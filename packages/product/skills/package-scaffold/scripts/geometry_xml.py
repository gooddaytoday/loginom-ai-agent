"""Local XML access used by geometry planning and independent inspection."""
import math

from lxml import etree

from native import GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE

MAX_COORD = 2 ** 31 - 1
NODE_CONTAINERS = ('Nodes', 'ServiceNodes')
LINK_CONTAINERS = ('Links', 'ServiceLinks')
SERVICE_IDS = {GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE}


def position_element(node, *, create=False):
    positions = node.findall('Position')
    if len(positions) > 1:
        raise ValueError('Ambiguous geometry declaration')
    if positions:
        return positions[0]
    return etree.SubElement(node, 'Position') if create else None


def geometry(position):
    if position is None:
        raise ValueError('Missing layout geometry')
    values = []
    for key, default in [('Left', 0), ('Top', 0), ('Width', 160), ('Height', 96)]:
        try:
            number = float(position.get(key, default))
        except (ValueError, TypeError, OverflowError) as error:
            raise ValueError('Unsupported layout geometry') from error
        if not math.isfinite(number) or not -(2 ** 31) <= number <= MAX_COORD:
            raise ValueError('Layout geometry is outside the supported range')
        if key in ('Width', 'Height') and number < 0:
            raise ValueError('Negative layout size')
        values.append(number)
    return tuple(values)


def endpoints(link):
    source = link.find('SourcePort')
    target = link.find('TargetPort')
    if source is None or target is None:
        return None
    return source.get('NodeGuid'), source.get('PortGuid'), target.get('NodeGuid'), target.get('PortGuid')
