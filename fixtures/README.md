# Synthetic test inputs

Run the following commands in the repository root before the test suites.

```sh
python3 scripts/prepare-fixtures.py
python3 scripts/prepare-fixtures.py --check
```

Use Python 3.10 or newer with SQLite support and a Rust toolchain suitable for the
workspace. The generators use only the Python standard library and the locked
Rust workspace dependencies. With a populated Cargo cache you can set
`CARGO_NET_OFFLINE=true`. No instrument, cloud account or biological sample
is required.

The two tracked spectral metadata files use synthetic instrument identifiers.
The Python writers and three Rust examples produce a further 575 files locally.
The resulting set covers 264 NCF files, 174 NRBF streams, 76 FCS files, 56 JSON
files and 7 test notes. The generator stages results in a temporary directory
and refuses to replace files with different contents. For a clean regeneration,
use a fresh checkout. Keep experimental data outside this directory.

`SHA256SUMS` records a Linux x86-64 reference run using CPython 3.14.4,
SQLite 3.46.1 and rustc 1.100.1. Add `--strict` to either command to require
an exact byte match. Other builds of SQLite or math libraries can produce
different bytes. Review any discrepancies and run the application tests on
the target platform. Input generation alone does not validate the application.

The archive writers model selected records for tests. They do not certify
interoperability with any instrument or vendor software. Synthetic signals
and expected readouts carry no biological claims.
