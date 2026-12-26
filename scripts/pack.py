#!/usr/bin/env python3
"""Pack one or all Swarmunity plugins into standard .swarmplugin.zip archives."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent.parent
PLUGINS_DIR = ROOT / "plugins"
DIST_DIR = ROOT / "dist"
SKIP_NAMES = {"__pycache__", ".DS_Store", "Thumbs.db"}


def pack_plugin(plugin_dir: Path) -> Path:
    manifest_path = plugin_dir / "plugin.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Missing plugin.json in {plugin_dir}")
    meta = json.loads(manifest_path.read_text(encoding="utf-8"))
    pid = meta.get("id") or plugin_dir.name
    ver = meta.get("version") or "0.0.0"

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    out_zip = DIST_DIR / f"{pid}-{ver}.swarmplugin.zip"
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in sorted(plugin_dir.rglob("*")):
            if not p.is_file():
                continue
            if any(part in SKIP_NAMES for part in p.parts) or p.suffix in (".pyc", ".pyo"):
                continue
            arc = Path(pid) / p.relative_to(plugin_dir)
            zf.write(p, arc.as_posix())
    return out_zip


def main() -> None:
    parser = argparse.ArgumentParser(description="Package Swarmunity plugins into .swarmplugin.zip")
    parser.add_argument("plugins", nargs="*", help="Plugin directory names under plugins/")
    parser.add_argument("--all", action="store_true", help="Pack all plugins under plugins/")
    args = parser.parse_args()

    targets = (
        sorted(p for p in PLUGINS_DIR.iterdir() if p.is_dir() and (p / "plugin.json").is_file())
        if args.all or not args.plugins
        else [PLUGINS_DIR / name for name in args.plugins]
    )
    for t in targets:
        out = pack_plugin(t)
        mb = out.stat().st_size / (1024 * 1024)
        print(f"Packed: {out.relative_to(ROOT)} ({mb:.2f} MB)")


if __name__ == "__main__":
    main()
