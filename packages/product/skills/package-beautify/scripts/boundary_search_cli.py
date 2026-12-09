"""Read-only boundary candidate command, reusable by the main CLI dispatcher.

configure_parser adds arguments to either a standalone parser or a subparser.
handle returns JSON data without managing output paths; a caller such as
beautify.main can retain its own exclusive report reservation and serialization.
The standalone main provides equivalent report protection itself.
"""
import argparse
import json
import os
from pathlib import Path
import sys

import boundary_search


ADVISORY = (
    'Search results are backend candidates only, not public Structure plans or '
    'authorization to apply changes. Before copying boundary_splits into a public '
    'Structure plan, supply semantic names and semantic basis, then bind and '
    'preflight that plan against the source. An accepted candidate validates only '
    'the native operator contract. Unresolved results, budget exhaustion and state '
    'limits never prove impossibility.'
)


def configure_parser(parser):
    """Add the shared search-boundary arguments and return the supplied parser."""
    parser.add_argument('source')
    parser.add_argument('--module', required=True)
    parser.add_argument('--id', required=True, help='Full scoped node identity')
    parser.add_argument('--max-candidates', type=int, default=128,
                        help='Maximum native validations (1..4096)')
    parser.add_argument('--max-parts', type=int, default=6,
                        help='Maximum candidate parts (2..32)')
    parser.add_argument('--source-sha256')
    parser.add_argument('--report', help='New UTF-8 JSON report; existing paths are refused')
    return parser


def handle(args):
    """Return the raw backend fields plus explicit candidate-only advisories.

    No report is opened here. Expected validation errors and unexpected backend
    errors propagate to the owning command wrapper without status conversion.
    """
    result = dict(boundary_search.search(
        args.source, args.module, args.id, max_candidates=args.max_candidates,
        max_parts=args.max_parts, source_sha256=args.source_sha256))
    result.update(candidate_only=True, public_structure_plan=False,
                  authorizes_apply=False, semantic_names_required=True,
                  semantic_basis_required=True, advisory=ADVISORY)
    return result


def main(argv=None):
    """Run the standalone command; expected input/output errors return exit 2."""
    parser = configure_parser(argparse.ArgumentParser(description=__doc__))
    args = parser.parse_args(argv)
    report_path = None
    report_stream = None
    reservation = None
    complete = False
    try:
        if args.report:
            report_path = Path(args.report)
            if report_path.exists() or report_path.resolve() == Path(args.source).resolve():
                raise ValueError('Refuse to overwrite report/source or alias')
            # Reserve before search, including rejecting missing parents and races.
            report_stream = report_path.open('x', encoding='utf-8')
            reservation = os.fstat(report_stream.fileno())
        serialized = json.dumps(handle(args), ensure_ascii=False, indent=2)
        if report_stream is not None:
            report_stream.write(serialized)
            report_stream.close()
        else:
            if hasattr(sys.stdout, 'reconfigure'):
                sys.stdout.reconfigure(encoding='utf-8')
            print(serialized)
        complete = True
        return 0
    except (ValueError, OSError) as error:
        print('package-beautify: ' + str(error), file=sys.stderr)
        return 2
    finally:
        if report_stream is not None and not complete:
            try:
                if not report_stream.closed:
                    report_stream.close()
            finally:
                # Match the main CLI: remove only our own still-empty reservation.
                # A replacement, symlink or file populated by another writer stays.
                if reservation is not None:
                    try:
                        current = report_path.lstat()
                    except FileNotFoundError:
                        current = None
                    if (current is not None and not report_path.is_symlink()
                            and (current.st_dev, current.st_ino) ==
                            (reservation.st_dev, reservation.st_ino)
                            and current.st_size == 0):
                        report_path.unlink()


if __name__ == '__main__':
    raise SystemExit(main())
