# Saved package fixtures

Synthetic two-node package and Python oracle saved before product changes at
fc3d97dbf695c2ed8dba942feb6fe83591a33944 (2026-10-06). The extractor contract is
`package_docs.structure.v1`. Tests compare the normalized structures.

Nested and ZIP case/backslash variants use the frozen Python extractor from the
same SHA (source SHA-256 a9e18aa779dc48fe560a5790ba9275bb08f48df0080dd9b02e7d9f8a708c2bff).
`deep.lgp` has eight nodes, three submodels and four workflow levels. Its full
statistics are asserted independently because the Python default depth limit
omits the last descendants. All variants use ZIP deflate.
`missing-unit.lgp` retains the indexed module while omitting its Unit.xml;
this has an independent error expectation, not the permissive Python output.
`notes.lgp` exercises direct annotation text, attributes, duplicate values and
nested notes against the frozen Python oracle.
`references.lgp` exercises external dependency names, display names, paths,
duplicates and XML order. `views.lgp` adds visualizer identities and labels;
visualizers do not change workflow statistics. Both use the same frozen oracle.

`edit-source.lgp` is the confirmed local edit source of the 0.4 routing corpus,
copied unchanged from `a080f7725c:packages/opencode/test/cli/package-docs-routing/fixtures/edit-source.lgp`
(9873 bytes, SHA-256 4313b47f09cc875993e8acc42ef2d35baec7d7dc61589af817d413b37261e7bf; provenance in
`edit-source.provenance.json` there). The Calculator expression case reads it.

`variables-7.4.2.lgp` is the package saved by Loginom Studio 7.4.2 for LAB-4245 (SHA-256
`9f6964af5a402235a4d65f4984bb6939bbbe7079d460516796b2b319731bebfd`).
Its two package variables store defaults under `Value`. `HiddenExample` has
`Hidden="true"` and `VisibleExample` omits the flag.
