#!/usr/bin/env python3
"""Build synthetic test inputs in isolation, then install missing files."""

import argparse
from hashlib import sha256
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures"
SCRIPTS = ROOT / "scripts"
SEEDS = ("fcs-raw-spectral-metadata.json", "fcs-spectral-wire-metadata.json")
EXAMPLES = (
    "generate_analysis_fixtures",
    "generate_compensation_fixture",
    "generate_spectral_fixture",
)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def manifest():
    if FIXTURES.is_symlink():
        raise SystemExit("Refusing a linked fixture directory")
    files = {}
    for line in (FIXTURES / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        checksum, name = line.split("  ", 1)
        path = Path(name)
        dest = FIXTURES / path
        if (path.is_absolute() or ".." in path.parts or path in files
                or dest.resolve() != dest or not path.name):
            raise SystemExit(f"Invalid fixture path {path}")
        files[path] = checksum
    for name in SEEDS:
        if digest(FIXTURES / name) != files[Path(name)]:
            raise SystemExit(f"Unexpected metadata input {name}")
    return files


def generate(temp):
    out = temp / "fixtures"
    out.mkdir()
    for name in SEEDS:
        shutil.copyfile(FIXTURES / name, out / name)
    # The writers import one another by paths relative to their scripts folder.
    # Keep those paths in the sandbox and never write into the source checkout.
    writers = temp / "scripts"
    shutil.copytree(SCRIPTS / "fixture-generators", writers)
    for name in ("generate-ncf-fixtures.py", "generate-ncf-model-fixtures.py"):
        shutil.copyfile(SCRIPTS / name, writers / name)

    def run(name, *args):
        subprocess.run(
            [sys.executable, "-IB", str(writers / name), *args],
            cwd=temp, stdout=subprocess.DEVNULL, check=True,
        )

    # Background controls use reference truth. Legacy inputs use instrument data.
    first = ("generate-reference-fixtures.py", "generate-instrument-fixtures.py")
    run(first[0])
    run(first[1], "--out", str(out / "instrument"))
    for writer in sorted(writers.glob("generate-*.py")):
        if writer.name not in first:
            run(writer.name)
    run("spectrum-grid-oracle.py")
    run("spectrum-grid-oracle.py", "--general-width")
    for example in EXAMPLES:
        subprocess.run(
            ["cargo", "run", "--quiet", "--locked", "-p", "flow-core",
             "--example", example, "--", str(out)],
            cwd=ROOT, check=True,
        )
    return out


def verify(base, files, strict):
    missing = [path for path in files if not (base / path).is_file()]
    if missing:
        raise SystemExit(f"Missing {len(missing)} inputs, starting with {missing[0]}")
    different = [path for path, ref in files.items() if digest(base / path) != ref]
    if different:
        message = f"{len(different)} files differ from the reference, including {different[0]}"
        if strict:
            raise SystemExit(message)
        print(message, file=sys.stderr)
    print(f"{len(files)} inputs present, {len(files) - len(different)} reference hashes matched")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", action="store_true", help="require all reference hashes")
    parser.add_argument("--check", action="store_true", help="verify existing files only")
    args = parser.parse_args()
    files = manifest()
    if args.check:
        verify(FIXTURES, files, args.strict)
        return

    with TemporaryDirectory(prefix="cytoglint-fixtures-") as tmp:
        staged = generate(Path(tmp))
        made = {p.relative_to(staged) for p in staged.rglob("*") if p.is_file()}
        unexpected = made.difference(files)
        if unexpected:
            raise SystemExit(f"Unexpected fixture {min(unexpected)}")
        verify(staged, files, args.strict)
        for path in files:
            dest = FIXTURES / path
            if dest.exists() and digest(dest) != digest(staged / path):
                raise SystemExit(f"Refusing to overwrite an existing input at {path}")
        for path in files:
            dest = FIXTURES / path
            if not dest.exists():
                dest.parent.mkdir(parents=True, exist_ok=True)
                with dest.open("xb") as result:
                    result.write((staged / path).read_bytes())
        verify(FIXTURES, files, args.strict)


if __name__ == "__main__":
    main()
