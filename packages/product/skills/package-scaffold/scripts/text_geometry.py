"""Deterministic model-unit text estimates; no font or native typography proof."""
from dataclasses import dataclass
import math
import json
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
