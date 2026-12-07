# Package documentation fixtures

Synthetic two-node package and Python oracle saved before product changes at
fc3d97dbf695c2ed8dba942feb6fe83591a33944 (2026-10-06). The extractor contract is
package_docs.structure.v1. Compare normalized structure and report text;
ZIP/PDF byte identity and the skeleton generation timestamp are not required.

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

Skeleton Markdown variants were rendered by the unchanged Python source at
the same baseline SHA (source SHA-256 0bbb539bc8981f0b7eb7ca712ee84873df230a173844b596620186be9d89e0a9).
Only the generation timestamp is normalized during comparison.

`demo.report.md` and `demo.word-document.xml` retain the saved baseline output.
Formatting and nested report/Word XML variants use the unchanged baseline
emit_report.py (source SHA-256 098deb4455a5e428c4aab6544bbeaa13dc0c2081525675ee38c61ec3fde70426).
DOCX archive timestamps/bytes are not compared.
PDF variants retain the same baseline writer and bundled Golos fonts. Tests
decode page text through ToUnicode and compare runs, not compressed PDF bytes.

`pagination.report.md` retains the reviewed narrative from the installed Desktop
2530143dd live run (2026-10-07). Its final statistics item was orphaned on page 3.
The regression reads actual PDF pages and requires the short statistics list to
stay with its heading. This is a pagination fixture, not a new Python oracle.

`edit-source.lgp` is the confirmed local edit source of the 0.4 routing corpus,
copied unchanged from `a080f7725c:packages/opencode/test/cli/package-docs-routing/fixtures/edit-source.lgp`
(9873 bytes, SHA-256 4313b47f09cc875993e8acc42ef2d35baec7d7dc61589af817d413b37261e7bf; provenance in
`edit-source.provenance.json` there). The Calculator expression case reads it.

`heading-chain-pagination.report.md` retains the synthetic nested-package
narrative from CLI669 `docs-attached-pdf`, attempt 3 (2026-10-08,
OpenAI gpt-6.1-sol/medium). The module heading was orphaned on page 1 while
its description heading and first paragraph started on page 2. The regression
requires consecutive headings to stay with the first content line; this is
reviewed pagination evidence, not a new extraction or Python oracle.

`variables-7.4.2.lgp` is the package saved by Loginom Studio 7.4.2 for LAB-4245 (SHA-256
`9f6964af5a402235a4d65f4984bb6939bbbe7079d460516796b2b319731bebfd`).
Its two package variables store defaults under `Value`. `HiddenExample` has
`Hidden="true"` and `VisibleExample` omits the flag.
