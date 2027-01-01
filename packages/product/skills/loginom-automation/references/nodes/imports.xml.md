# XML file · imports.xml

Use mode `xsd` for one delivered XML and one standalone XSD, with a table on output 0. Start with `dock_action_describe` for the node card and available tools.

<!-- mode: xsd -->
1. Deliver the two admitted attachments using `dock_artifact_deliver` and continue after each server-copy verification succeeds. Use each receipt’s actual `artifact_id` and `output.upload_operation_id`.
2. Create the XML node with `dock_node_apply`, `mode: "add_only"`, `finish: "done"`, empty parameters, inputs and mappings, and no output read. Keep its actual node ref.
3. Configure an inactive schema set with `dock_connection_xsd` and the exact delivered XSD path. Add its reference to the same scenario with `dock_connection_card`. Use `dock_connection_xsd` with `action: "read"` and the card GUID while the card is inactive. Keep that operation ID and confirm it shows exactly the delivered file and `use_base_file_storage_icon: false`.
4. Activate that card once with `dock_connection_xsd`, `action: "connect"`. Then use `dock_connection_xsd_scenario`, `action: "link_xsd"`, to link the reference’s `Output_Connection-0` to the XML node’s `Input_Connection-2`. Continue after both receipts confirm success.
5. Configure the existing XML node with `dock_node_apply`. In `parameters.source`, pass `kind: "verified_delivery"` and the XML delivery IDs. In `parameters.xml_import.xsd`, pass `source_node_id`, `connection_id`, `read_operation_id`, and the XSD `source` with its own verified delivery IDs. Use `inputs: []` and `mappings: []`.
6. In `parameters.xml_import`, supply the exact `namespace` and `root`. List the complete selected `fields` in native order. For example, `{"path":["Order","@id"]}` identifies the root attribute. Use all ancestor names to distinguish leaves like Billing/Code and Shipping/Code. Optional `composite_names`, `composite_labels`, `label_separator`, and `repeat_parents` preserve the current value when omitted.
7. Use `finish: "execute"` and read port 0. Inspect the returned ordered schema, rows and verified execution. XML elements with an empty value and NULL are distinct. Package persistence requires a separate explicit request. An observed wizard reopen confirms settings in the current package session.

If the edge, grant, source path or saved card proof is missing, inspect the existing setup before proceeding. URL, file storage connections, variable paths, XSD includes, strict XSD validation settings, Schematron and time zone settings are outside this first slice.

<!-- /mode -->
