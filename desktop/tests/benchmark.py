"""Repeatable local storage benchmarks. No runtime, GPU or installed models required."""
import argparse
import io
import json
from pathlib import Path
import sys
import tempfile
from time import perf_counter

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "desktop"), str(ROOT)]
import genesect_server as api  # noqa: E402


def history(count):
    path = api.ROOT / "history.json"
    changes = api.storage.journal(path)
    tab = {"history": {}, "revision": 0}
    written = 0
    for i in range(1, count + 1):
        ref = ("2026-01-01_01-01-01_0001", f"{i:04d}_{1234500000+i}.png")
        tab["history"][ref] = True
        tab["revision"] = i
        size = changes.stat().st_size if changes.exists() else 0
        api.storage.save_history(path, tab, api.atomic_write, frame=ref)
        written += changes.stat().st_size - size if changes.exists() else path.stat().st_size
    snapshot = api.storage.read_history(path)
    if api.storage.replay_history(path, snapshot) or list(map(tuple, snapshot["history"])) != list(tab["history"]):
        raise AssertionError("Unexpected history after replay")
    print(f"Restored {count} ordered references after writing {written:,} bytes")


def populate(name, count, raw):
    project = api.project_command("/project/save", {"name": name, "form": {"scenes": []}})
    for start in range(0, count, 1000):
        series = api.new_series(project["id"], name)
        directory = api.image_directory(series.name)
        for i in range(1, min(1000, count - start) + 1):
            (directory / f"{series.name}_{i:04d}_{i}.png").write_bytes(raw)
    return project["id"]


def page(label, pid, count, **params):
    start = perf_counter()
    result = api.command("/gallery", dict(project_id=pid, limit=64, **params))
    size = len(json.dumps(result).encode())
    elapsed = (perf_counter() - start) * 1000
    if result["total"] != count or len(result["items"]) != min(count - result["offset"], 64):
        raise AssertionError("Unexpected page size")
    print(f"{label} ({count} images) {elapsed:.1f} ms, {size:,} bytes")
    return result["cursor"]


def main(count):
    history(1000)
    png = io.BytesIO()
    Image.new("RGB", (8, 8), "blue").save(png, "PNG")
    large = populate("Large", count, png.getvalue())
    small = populate("Small", 100, png.getvalue())
    page("First request", large, count)
    cursor = page("Warm cache", large, count)
    page("Next page", large, count, cursor=cursor, offset=64)
    page("Other project", small, 100)
    page("Other project warm", small, 100)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frames", type=int, default=1000, choices=(1000, 10000))
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as root:
        api.ROOT = Path(root)
        main(args.frames)
