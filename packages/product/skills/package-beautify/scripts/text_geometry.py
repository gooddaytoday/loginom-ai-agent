"""Deterministic model-unit text estimates; no font or native typography proof."""
from dataclasses import dataclass
import math
import json
import re
import unicodedata

MAX_TEXT = 65536
PADDING = 16
SAFETY = 8


def nonnegative(value):
    try:valid=not isinstance(value,bool) and isinstance(value,(int,float)) and math.isfinite(value) and value>=0
    except (ValueError,OverflowError,TypeError):valid=False
    if not valid:raise ValueError('Text estimate extent must be finite and nonnegative')
    return value


@dataclass(frozen=True)
class TextEstimate:
    ordinary_width: float = 16
    wide_width: float = 32
    line_height: float = 24
    tab_cells: float = 4

    def __post_init__(self):
        for value in (self.ordinary_width,self.wide_width,self.line_height,self.tab_cells):
            if nonnegative(value)==0:raise ValueError('Text estimate constants must be positive')

    def descriptor(self):
        return {'id':'unicode-cell-conservative','version':1,'ordinary_width':self.ordinary_width,
                'wide_width':self.wide_width,'line_height':self.line_height,'tab_cells':self.tab_cells,
                'spacing':4,'padding':PADDING,'safety':SAFETY,'unicode_version':unicodedata.unidata_version,
                'fit_basis':'conservative-estimate','typography_confidence':'heuristic','native_typography_exact':False}

    def display(self,text):
        if not isinstance(text,str) or len(text)>MAX_TEXT:raise ValueError('Invalid text for estimate (limit 65536 characters)')
        return text.replace('\r\n','\n').replace('\r','\n')

    def character_width(self,char):
        # Charge combining/format/control scalars too: shaping is unknown.
        return self.ordinary_width*self.tab_cells if char=='\t' else self.wide_width if unicodedata.east_asian_width(char) in ('W','F') else self.ordinary_width

    def width(self,text):
        return nonnegative(max((sum(self.character_width(char) for char in line) for line in self.display(text).split('\n')),default=0))

    def wrap(self,text,width,*,word_breaks=True):
        if nonnegative(width)==0:raise ValueError('Text wrap width must be positive')
        limit=max(1,width-PADDING-SAFETY);lines=[]
        for paragraph in self.display(text).split('\n'):
            if not paragraph:lines.append('');continue
            prefix=[0]
            for char in paragraph:prefix.append(nonnegative(prefix[-1]+self.character_width(char)))
            start=end=0;space=-1
            while start<len(paragraph):
                while end<len(paragraph) and (end==start or prefix[end+1]-prefix[start]<=limit):
                    if paragraph[end]==' ':space=end
                    end+=1
                cut=space+1 if word_breaks and end<len(paragraph) and space>=start else end
                lines.append(paragraph[start:cut]);start=cut
        return tuple(lines)

    def box(self,lines,spacing=4):
        nonnegative(spacing);lines=tuple(lines)
        width=max((self.width(line) for line in lines),default=0)
        height=nonnegative(len(lines)*self.line_height+max(0,len(lines)-1)*spacing)
        return (0,0,width,height)


def model(metrics=None):
    metrics=TextEstimate() if metrics is None else metrics
    if not all(callable(getattr(metrics,name,None)) for name in ('width','wrap','box','descriptor')):
        raise ValueError('Explicit text estimate model required')
    # Validate injected models at the seam; actual results are checked too.
    if nonnegative(metrics.width('A'))==0:raise ValueError('Text estimate must charge ordinary characters')
    box=metrics.box(('A',),4)
    if len(box)!=4 or any(nonnegative(value)!=value for value in box):raise ValueError('Invalid text estimate box')
    if box[2]<box[0] or box[3]<box[1]:raise ValueError('Invalid text estimate box')
    descriptor=metrics.descriptor()
    if not isinstance(descriptor,dict) or not isinstance(descriptor.get('id'),str) or not descriptor['id']:raise ValueError('Invalid text estimate descriptor')
    try:json.dumps(descriptor,allow_nan=False)
    except (ValueError,TypeError,OverflowError) as error:raise ValueError('Invalid text estimate descriptor') from error
    for name in ('ordinary_width','wide_width','line_height','tab_cells'):
        if nonnegative(descriptor.get(name))==0:raise ValueError('Text estimate constants must be positive')
    for name in ('spacing','padding','safety'):nonnegative(descriptor.get(name))
    return metrics


_BODY = TextEstimate(8, 16, 16)
_HEADING = TextEstimate(9.5, 19, 22)
_QUOTE = re.compile(r' {0,3}>[ \t]?')
_FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
_HEADING_MARKER = re.compile(r'^ {0,3}#{1,6}[ \t]+')
_CLOSING_HEADING = re.compile(r'(?<![ \t])[ \t]+#+[ \t]*$')
_CODE_RUN = re.compile(r'`+')
_LIST_ITEM = re.compile(r'^([ \t]*)(?:[-+*]|(?P<ordered>[0-9]{1,9}[.)]))[ \t]+')
_EMPHASIS = tuple(re.compile(
    (r'(?<![\w\\])' if delimiter.startswith('_') else r'(?<!\\)')
    + re.escape(delimiter) + r'(?=\S)([^' + re.escape(delimiter[0]) + r']+)(?<=\S)'
    + re.escape(delimiter) + (r'(?!\w)' if delimiter.startswith('_') else ''))
    for delimiter in ('**', '__', '~~', '*', '_'))


def compact_note_descriptor():
    return {**_BODY.descriptor(), 'id': 'markdown-compact', 'spacing': 0,
            'heading': {'ordinary_width': 9.5, 'wide_width': 19, 'line_height': 22},
            'paragraph_break': 4, 'quote_indent': 24, 'ordered_list_safety': 8}


def _visible_prose(text):
    text = re.sub(r'(?<!\\)!?\[([^\[\]\n]+)\]\([^()\n]*\)', r'\1', text)
    for emphasis in _EMPHASIS:
        text = emphasis.sub(r'\1', text)
    return text


def _visible_inline(text):
    runs = list(_CODE_RUN.finditer(text))
    following = {}
    closing = [None] * len(runs)
    for index in range(len(runs)-1, -1, -1):
        length = runs[index].end() - runs[index].start()
        closing[index] = following.get(length)
        following[length] = index

    start = index = 0
    parts = []
    while index < len(runs):
        end = closing[index]
        if end is None:
            index += 1
            continue
        opener, closer = runs[index], runs[end]
        parts.append(_visible_prose(text[start:opener.start()]))
        parts.append(text[opener.end():closer.start()])
        start = closer.end()
        index = end+1
    parts.append(_visible_prose(text[start:]))
    return ''.join(parts)


def compact_note_extent(text, width, *, emit_line=None):
    """Measure content without outer padding. Optionally emit its visible wrapped lines."""
    height = widest = list_indent = previous_depth = 0
    fence = None
    ordered = False
    for line in _BODY.display(text).splitlines():
        depth = offset = 0
        while (fence is None or depth < fence[1]) and (quote := _QUOTE.match(line, offset)):
            depth += 1
            offset = quote.end()
        line = line[offset:]
        if depth != previous_depth:
            fence = None
            list_indent = 0
        previous_depth = depth
        marker = _FENCE.match(line)
        if fence and marker and marker[1][0] == fence[0][0] and len(marker[1]) >= len(fence[0]) and not marker[2].strip():
            fence = None
            continue
        if not fence and marker and (marker[1][0] != '`' or '`' not in marker[2]):
            fence = (marker[1], depth)
            continue
        if not line.strip():
            height += _BODY.line_height if fence else 4
            list_indent = 0
            continue
        model = _BODY
        if not fence:
            bullet = _LIST_ITEM.match(line)
            if bullet:
                ordered |= bullet['ordered'] is not None
                list_indent = max(_BODY.width(bullet[0]), _BODY.width(bullet[1]) + 32)
                line = line[bullet.end():]
            elif line.startswith((' ', '\t')) and list_indent:
                line = line.lstrip()
            else:
                list_indent = 0
            if heading := _HEADING_MARKER.match(line):
                line = _CLOSING_HEADING.sub('', line[heading.end():])
                model = _HEADING
            line = _visible_inline(line)
        indent = depth*24 + list_indent
        lines = model.wrap(line, max(1, width-indent))
        widest = max(widest, indent + max(map(model.width, lines), default=0))
        if emit_line is not None:
            for index, wrapped in enumerate(lines, 1):
                emit_line((wrapped, indent, height + index * model.line_height,
                           model.width(wrapped), model.line_height))
        height += len(lines)*model.line_height
    return widest, height + (8 if ordered else 0)
