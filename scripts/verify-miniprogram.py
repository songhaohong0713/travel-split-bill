"""Compile local WXML/WXSS with installed WeChat developer tools; no upload."""

import argparse
import json
import subprocess
import tempfile
from pathlib import Path

PLACEHOLDER_ENV_ID = "REPLACE_WITH_CLOUDBASE_ENV_ID"
MIN_LIB_VERSION = "2.23.0"


def assert_min_lib_version(root: Path) -> None:
    config = json.loads((root / "project.config.json").read_text("utf-8"))
    if config.get("libVersion") != MIN_LIB_VERSION:
        raise SystemExit(
            "project.config.json must set libVersion to " + MIN_LIB_VERSION
        )


def assert_cloud_env_configured(root: Path) -> None:
    leftovers = [
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file()
        and "tests" not in path.relative_to(root).parts
        and PLACEHOLDER_ENV_ID in path.read_text("utf-8", errors="replace")
    ]
    if leftovers:
        raise SystemExit(
            "cloudEnvId is still "
            + PLACEHOLDER_ENV_ID
            + " in "
            + ", ".join(leftovers)
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("compiler_dir", type=Path, nargs="?")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1] / "miniprogram"
    assert_cloud_env_configured(root)
    assert_min_lib_version(root)
    if args.compiler_dir is None:
        print("cloud env id is configured")
        return
    with tempfile.TemporaryDirectory(prefix="travel-split-compile-") as directory:
        for extension, compiler in [("wxml", "wcc.exe"), ("wxss", "wcsc.exe")]:
            files = [
                path.relative_to(root).as_posix()
                for path in root.rglob("*." + extension)
            ]
            result = subprocess.run(
                [
                    str(args.compiler_dir / compiler),
                    "-o",
                    str(Path(directory) / extension),
                    *files,
                ],
                cwd=root,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )
            if result.returncode:
                raise RuntimeError(result.stderr + result.stdout)
            print(f"{extension}: {len(files)} files compiled")


if __name__ == "__main__":
    main()
