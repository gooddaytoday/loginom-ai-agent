Native observation of «Свернуть узлы в подмодель», 2026-12-26, Loginom 7.4.2, Linux Chromium 1280x800, headless.
Own test packages and drafts of 4 to 12 nodes; the diagram read by the product's graph reader and from the live scenario model.

Control
- Active workflow prefix + ;ModelForm;btnComposeExpandGenericModel. One button for three commands, told apart by data-qtip:
  several nodes selected «Свернуть узлы в подмодель», one node «Свернуть узел в подмодель», a submodel «Развернуть подмодель».
- When the toolbar is too narrow, the button has zero size and the command is in the overflow menu: ;ModelForm;tlbModel;b, then an item
  ;ModelForm;tlbModel;b;mn;mn.i-<N>. N changes with the width, the text «Свернуть узлы в подмодель / Развернуть подмодель» does not.
- FDiagram.SelectItems(nodes, []) selects without a mouse, nodes off screen included, and enables the button.

What the press does
- 0.5 s, no dialog. The submodel is drawn first, the nodes disappear about 0.2 s later. The epoch of the canvas, the other nodes and their places stay.
- GUIDs, captions, settings and links between the nodes stay (saved packages compared before and after: the XML of a node differs in indentation only).
  Links to the rest get new GUIDs.
- A message box, when Loginom has something to say, may open up to a second after the nodes are gone and covers the whole window.
- Ports: one input for each outer output that feeds the nodes, one output for each inner output that somebody outside takes. Two consumers of one
  output share a port. A link from «Переменные сценария» becomes a variables input. Ports have captions and no names.
- The GUID of an outer port of the submodel equals the GUID of the port of its input or output node inside.
- The caption is «Подмодель». A second one with the same caption is told apart in data-tid by @1.
- The results of the collapsed nodes and of everything below are dropped; nodes above keep theirs. FStatus of a drawn node is 1 when it has a result.
- Eight nodes with one input and four outputs collapse in one press.

What it loses or hides, so the runtime refuses before the press
- An unchosen node between the chosen ones: the submodel is created, the link is lost, a message about a cycle follows.
- A connection (PostgreSQL to a database import) over the border: the submodel is created, the connection is lost, message box «Невозможно создать
  входной порт для порта "Подключение"». «Развернуть» does not bring it back. Both nodes inside: nothing is lost.
- An execution-order link over the border: it is no longer drawn; it comes back after «Развернуть». Whether it still works was not seen. Inside: kept.
- A node without a consumer: its output gets no port.
- Refused without a probe: a loop, a condition, another submodel, control links, variable outputs and data trees over the border, and «Узел-ссылка» or «Выполнение узла» itself as a chosen node.

References to a collapsed node, seen later the same day
- «Узел-ссылка» and «Выполнение узла» outside keep the node they point at when it moves into a submodel, after «Развернуть» and in the saved
  package. The reference gave its rows from the inside of the submodel. A run of «Выполнение узла» was not seen: its own input was not connected.
- Such a reference is a service link of the scenario: «ComponentOutputPort → NodeReference» or «DependentNodeOutputPort → BaseNode». The diagram has it
  among its links (ports of subtypes 8 and 7, whose parent has no GUID) only while the source is drawn in the same scenario.
- A reference to a connection is another kind of node in the diagram, bg-vendor-icon-…connection; in a saved package both are the reference engine.
- Not tried: a reference that points at a chosen node and feeds another chosen one. The submodel would wait for itself, so it is refused.

After it
- A Calculator with Var.<name> inside gives the same rows after a new run. Entering the submodel, editing a formula, leaving and running works with
  two outputs and with a variables input.
- An annotation nearby stays in its place.

The reverse, «Развернуть подмодель» (the same button with one submodel selected)
- 0.25 s, no dialog. The submodel disappears first, its nodes are drawn one after another. On a canvas 1280 wide the button has no room next to
  a selected submodel, so the command is usually taken from the overflow menu.
- The nodes come back with their GUIDs, captions, settings and links between them; their places shift by 8 points. The two halves of a link at a
  port of the submodel become one link between the same ports, with a new GUID. A submodel inside stays a submodel: one level at a time.
- The results of the returned nodes and of everything below are dropped.
- An execution order inside stays; one that the border hid is drawn again. The diagram gives the ends of such a link by the parent of its port only.
- Lost without a warning, so the runtime refuses before the press: a link straight from an input to an output of the submodel (the consumer is left
  without its source), and a link from the variables of the scenario inside the submodel to a node inside.
- An empty submodel just disappears together with its links.

Not observed: REST and SOAP connections, more than 12 nodes, Windows and macOS.
