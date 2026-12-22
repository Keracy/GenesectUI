"""Opt-in local benchmark. Never start, interrupt or change settings on a shared engine."""
import argparse
import io
import json
from pathlib import Path
import sys
import time

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "desktop"), str(ROOT)]
import comfy_backend as comfy  # noqa: E402


def measure(checkpoint: str, runs: int, side: int, steps: int) -> None:
    if not 1 <= runs <= 10 or not 1 <= steps <= 50 or side not in (512, 768, 1024):
        raise ValueError("Проверьте параметры теста.")
    if checkpoint not in comfy.choices("CheckpointLoaderSimple", "ckpt_name"):
        raise ValueError("Выберите доступную модель CheckpointLoaderSimple.")
    for run in range(runs):
        queue = comfy.api("/queue")
        if queue["queue_running"] or queue["queue_pending"]:
            raise RuntimeError("ComfyUI занят. Тест остановлен.")
        device = comfy.api("/system_stats")["devices"][0]
        params = dict(checkpoint=checkpoint, prompt="a blue ceramic cube on a white table",
                      size=f"{side}x{side}", seed=1024 + run, steps=steps, guidance=5.0,
                      sampler="euler", scheduler="normal")
        start = time.perf_counter()
        raw, _ = comfy.render(params, {})
        seconds = time.perf_counter() - start
        with Image.open(io.BytesIO(raw)) as image:
            image.verify()
            if image.size != (side, side):
                raise ValueError("Unexpected image size")
        after = comfy.api("/system_stats")["devices"][0]
        print(json.dumps(dict(device=device["name"], model=checkpoint, run=run + 1,
                              size=params["size"], steps=steps, seconds=round(seconds, 3),
                              free_mib_before=device["vram_free"] // 2**20,
                              free_mib_after=after["vram_free"] // 2**20)), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", action="append", help="Repeat to measure checkpoint switches")
    parser.add_argument("--runs", type=int, default=2)
    parser.add_argument("--side", type=int, default=512)
    parser.add_argument("--steps", type=int, default=4)
    args = parser.parse_args()
    for model in args.model or [comfy.DEFAULT]:
        measure(model, args.runs, args.side, args.steps)
