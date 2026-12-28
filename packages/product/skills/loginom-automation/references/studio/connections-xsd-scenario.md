# XSD nodes and XML links

Use `dock_connection_xsd_scenario` in a prepared Studio 7.4.2 scenario or submodel. Pass its exact `document_id` and `workflow_id`, plus a unique `operation_id` for each call.

- `inspect_nodes` lists existing XSD reference and derived nodes on the active canvas, including their IDs, status, ports and `outgoing_xsd` links. It can read a read-only package.
- `link_xsd` connects the XSD output of an existing node to the free XSD input of an existing XML Import, XML Export, XML Extraction or XML Formation node in a writable package. Pass `source_node_id` and `target_node_id`. If you already observed the intended XSD port's exact `data-tid` or suffix, you can pass it as `target_port_tid`. The table port `Input_Data-0` is incompatible.

Call `dock_connection_xsd_scenario` with `inspect_nodes` to identify the source and inspect its outgoing links before calling `link_xsd`. Use the intended XML node's exact ID from the same canvas. An identical existing link succeeds without a drag. An input occupied by a different source is refused before dragging.

After a successful `link_xsd`, call `inspect_nodes` again. Verify that the source's `outgoing_xsd` contains the returned `link_id` with the expected source and target node IDs and ports. The receipt reports `package_saved: false`. On an unconfirmed outcome, inspect the original receipt and the same canvas before making another change.
