"""Small Markdown heading contract for scenario notes."""
import re
import math
from text_geometry import TextEstimate


LIST_ITEM = re.compile(r'^([ \t]*)(?:[-+*]|(?P<ordered>[0-9]{1,9}[.)]))[ \t]+')
INDENT = re.compile(r'^[ \t]+')


def note_height(text, width, *, legacy=False):
    body = TextEstimate(8, 16, 16)
    heading = TextEstimate(9.5, 19, 22)
    height = 20
    fence = None
    list_indent = 0
    has_ordered_list = False
    for line in text.splitlines():
        marker = re.match(r'^ {0,3}(`{3,}|~{3,})(.*)$', line)
        if fence and marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
            fence = None
            continue
        if not fence and marker and (marker[1][0] != '`' or '`' not in marker[2]):
            fence = marker[1]
            continue
        if not line.strip():
            height += body.line_height if fence else 4
            list_indent = 0
            continue
        model = body
        indent = 0
        if not fence:
            if not legacy:
                bullet = LIST_ITEM.match(line)
                continuation = INDENT.match(line) if list_indent else None
                if bullet:
                    has_ordered_list = has_ordered_list or bullet['ordered'] is not None
                    list_indent = max(32, body.width(bullet[0]), body.width(bullet[1]) + 32)
                    line = line[bullet.end():]
                elif continuation:
                    line = line[continuation.end():]
                else:
                    list_indent = 0
                indent = list_indent
            match = re.match(r'^#{4,6}\s+', line)
            if match:
                line = line[match.end():]
                model = heading
            line = re.sub(r'`([^`]+)`', r'\1', line)
            line = re.sub(r'(\*\*|__|~~)(.+?)\1', r'\2', line)
        height += len(model.wrap(line, max(1, width - indent))) * model.line_height
    # Leave one bottom grid step for the rendered list container.
    bottom_padding = 8 if has_ordered_list else 0
    return int(math.ceil(max(48, height) / 8) * 8) + bottom_padding


def note_size(text, *, graph_width=0, available=768, legacy=False):
    available = max(128, min(768, int(available // 8) * 8))
    target = min(available, max(280, int(math.ceil(graph_width / 8) * 8)))
    widths = sorted({min(available, width) for width in (280, 360, 440, 560, 664, 768, target)})
    candidates = [(width, note_height(text, width, legacy=legacy)) for width in widths]
    baseline = dict(candidates)[min(560, available)]
    eligible = [(width, height) for width, height in candidates if height <= baseline]

    def score(size):
        width, height = size
        footprint_cost = 2 * abs(width - target) / 768 if graph_width else 0
        return (max(width / 768, height / 320) + footprint_cost, width * height)

    return min(eligible, key=score)


def require_note_markdown(text):
    fence = None
    heading_found = False
    previous = None
    for line in text.splitlines():
        marker = re.match('^ {0,3}(`{3,}|~{3,})(.*)$', line)
        if fence:
            if marker and marker[1][0] == fence[0] and (len(marker[1]) >= len(fence)) and (not marker[2].strip()):
                fence = None
            previous = None
            continue
        if marker and (marker[1][0] != '`' or '`' not in marker[2]):
            fence = marker[1]
            previous = None
            continue
        if re.search('<\\s*h[1-6](?:\\s|>)', line, re.I):
            raise ValueError('Markdown notes do not support HTML headings')
        if re.match('^[ \\t]+#{1,6}(?:[ \\t]+|$)', line):
            raise ValueError('Markdown note headings must start without indentation')
        if re.match('^ {0,3}(?:>[ \\t]*|(?:[-+*]|\\d+[.)])[ \\t]+)+(?:#{1,6})(?:[ \\t]+|$)', line):
            raise ValueError('Markdown note headings must be top-level, outside lists and blockquotes')
        if re.match('^ {0,3}(?:>[ \\t]*|(?:[-+*]|\\d+[.)])[ \\t]+)+(?:=+|-+)[ \\t]*$', line):
            raise ValueError('Markdown Setext underline forms are forbidden in lists and blockquotes')
        heading = re.match('^(#{1,6})(?:[ \\t]+(.*)|[ \\t]*)$', line)
        if heading:
            title = re.sub('(?:[ \\t]+|^)#+[ \\t]*$', '', heading[2] or '').strip()
            if len(heading[1]) < 4 or not title:
                raise ValueError('Markdown notes require nonempty ####–###### headings; large headings are forbidden')
            heading_found = True
            previous = None
            continue
        if previous and re.match('^ {0,3}(?:=+|-+)[ \\t]*$', line):
            raise ValueError('Markdown Setext headings are forbidden in notes')
        previous = line.strip() or None
    if not heading_found:
        raise ValueError('Markdown notes require a nonempty ####–###### heading outside fenced code')


def normalize_note(text, name):
    try:
        require_note_markdown(text)
        return text
    except ValueError as error:
        if str(error) != 'Markdown notes require a nonempty ####–###### heading outside fenced code':
            raise
    title = ' '.join(name.split()).rstrip('.')
    result = '#### ' + title + '\n\n' + text
    require_note_markdown(result)
    return result
