"""Compile static-model parameter controls in an isolated, pinned source tree."""

import argparse
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("dest", type=Path)
args = parser.parse_args()
args.dest = args.dest.resolve()
args.dest.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory() as directory:
    work = Path(directory)
    # Change only training cutoffs. The WASM readers and model format stay identical.
    archive = subprocess.check_output(
        ["git", "archive", "835ef8f", "crates/shc2-merkle", "assets", "rust-toolchain.toml", "packs"],
        cwd=ROOT,
    )
    subprocess.run(["tar", "-x", "-C", work], check=True, input=archive)
    source = work / "crates/shc2-merkle/src/assets.rs"
    text = source.read_text()
    for old, new in [
        (
            "let inputs = repo_root.join",
            'let broad = std::env::var_os("BROAD").is_some(); let inputs = repo_root.join',
        ),
        ("o3_ctxs.truncate(64_000)", "o3_ctxs.truncate(if broad { 256_000 } else { 8_000 })"),
        ("o2_ctxs.truncate(16_000)", "o2_ctxs.truncate(if broad { 65_536 } else { 2_000 })"),
        ("row.truncate(10);", "row.truncate(if broad { 32 } else { 6 });"),
        ("row.truncate(14);", "row.truncate(if broad { 32 } else { 8 });"),
        ("if tot < 6 {", "if !broad && tot < 6 {"),
        ("if tot < 8 {", "if !broad && tot < 8 {"),
        ("if c >= 2 {", "if broad || c >= 2 {"),
    ]:
        if old not in text:
            raise ValueError("Wrong builder " + old)
        text = text.replace(old, new)
    source.write_text(text)
    import os

    for name in ["small", "broad"]:
        env = dict(os.environ)
        env.pop("BROAD", None)
        if name == "broad":
            env["BROAD"] = "1"
        subprocess.run(
            [
                "cargo",
                "run",
                "--locked",
                "--release",
                "--features",
                "pack-builder",
                "--manifest-path",
                "crates/shc2-merkle/Cargo.toml",
                "--bin",
                "build_packs",
                "--",
                args.dest / name,
                work,
            ],
            env=env,
            cwd=work,
            check=True,
        )
