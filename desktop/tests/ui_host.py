"""Serve the actual desktop UI on loopback with isolated storage and a CPU fixture."""
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

DESKTOP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DESKTOP))
sys.argv.append("--smoke-test")
import host

api = host.api
comfy = api.comfy
finish_render = threading.Event()
MOSS = "moss_sft.safetensors"
ANIMA = "anima-turbo.safetensors"
KREA = "krea2_turbo.safetensors"
KREA_PARTS = {kind: [Path(comfy.registry.FILES[ids[0]]["path"]).name]
              for kind, ids in comfy.registry.PACKS["krea2"].items() if kind != "checkpoint"}
ANIMA_PARTS = {kind: [Path(comfy.registry.FILES[ids[0]]["path"]).name]
               for kind, ids in comfy.registry.PACKS["anima"].items() if kind != "checkpoint"}
PATCHES = ["anima-lllite-depth-1.safetensors", "anima-lllite-pose-1.safetensors"]
COMPONENTS = {kind: [Path(comfy.registry.FILES[ids[0]]["path"]).name]
              for kind, ids in comfy.registry.PACKS["moss_image"].items() if kind != "checkpoint"}


class FixtureHandler(host.Handler):
    def do_GET(self):
        if self.path == "/fixture-gallery":
            base = api.new_series("", "")
            folder = api.image_directory(base.name)
            png = io.BytesIO()
            api.Image.new("RGB", (32, 32), "purple").save(png, "PNG")
            for number in range(1, 101):
                (folder / f"{base.name}_{number:04d}_{number}.png").write_bytes(png.getvalue())
            return self.send_data(b"ok", "text/plain")
        if self.path == "/finish-render":
            finish_render.set()
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                with api.LOCK:
                    if not api.task_running():
                        return self.send_data(b"ok", "text/plain")
                time.sleep(0.01)
            return self.send_error(504)
        return super().do_GET()


def engine_info():
    model = comfy.describe_model(comfy.DEFAULT, comfy.model_dirs())
    moss = comfy.describe_model(MOSS, comfy.model_dirs())
    anima = comfy.describe_model(ANIMA, comfy.model_dirs())
    krea = comfy.describe_model(KREA, comfy.model_dirs())
    profiles = {
        comfy.DEFAULT: dict(model, components={}),
        MOSS: dict(moss, components=COMPONENTS),
        "Portrait-v10.safetensors": dict(krea, components=KREA_PARTS),
        ANIMA: dict(anima, components=ANIMA_PARTS),
        "other.ckpt": dict(model, architecture="unknown", confidence="fallback", components={}),
        KREA: dict(krea, components=KREA_PARTS),
        "portrait-v2.safetensors": dict(krea, components=KREA_PARTS),
        "landscape.safetensors": dict(model, architecture="sdxl", prompt_profile="sdxl", components={}),
    }
    return dict(checkpoints=list(profiles), profiles=profiles,
                prompts=comfy.registry.PROMPTS, device="test", port=0,
                samplers=[comfy.DEFAULT_SAMPLER, "euler", "er_sde"], schedulers=["normal", "simple"], methods=comfy.METHODS)


def prepare_photo(method, raw):
    from control_worker import process
    assert method == "ready"
    png, _ = process(method, raw)
    key = api.hashlib.sha256(png).hexdigest()
    target = api.control_dirs()[0] / (key + ".png")
    if not target.is_file():
        api.atomic_write(target, png)
    return dict(source=key, map=key)


def render(payload, progress, **kwargs):
    progress.update(pass_id="fixture-pass", step=3, total_steps=20)
    for ref in comfy.reference_images(payload):
        assert payload["_references"][ref["source"]].startswith(b"\x89PNG")
    if edit := payload.get("retouch"):
        assert kwargs["original"].startswith(b"\x89PNG")
        if edit["tool"] in ("outpaint", "inpaint"):
            assert payload["_edit_mask"].startswith(b"\x89PNG")
        size = comfy.registry.output_size(payload["architecture"], *map(int, payload["size"].split("x")), payload.get("hires"))
        return api.retouch.png(api.Image.new("RGB", size, "purple")), None
    if not finish_render.wait(15):
        raise TimeoutError("Test did not release the renderer")
    if progress.get("finishing") == "fixture-pass":
        progress["finished_steps"] = {"sample": 4}
    output = io.BytesIO()
    api.Image.new("RGB", (32, 32), "purple").save(output, "PNG")
    return output.getvalue(), None


def main(root):
    api.ROOT = root
    api.ASSISTANT = api.Assistant(root, api.LOCK)
    api.DEV = host.DEV
    api.DESKTOP = True
    api.video.OUTPUT = root / "video"
    comfy.APP = root
    comfy.ROOT = root / "Backend"
    comfy.HOME = root / "ComfyUI"
    comfy.CHECKPOINT_DIR = root / "models/checkpoints"
    comfy.LORA_DIR = root / "models/loras"
    comfy.ID_FILE = root / "models/lora-id-map.json"
    comfy.WAN_LORA_DIR = root / "models/video"
    comfy.UPSCALER_DIR = root / "models/upscale_models"
    comfy.PORT = 0
    comfy.info = engine_info
    comfy.render = render
    def fixture_api(path, body=None, timeout=8):
        if path == "/object_info/GenesectMossRefFast":
            return {"GenesectMossRefFast": {"input": {"required": dict.fromkeys(
                ("model", "image", "vae", "adapter", "strength"))}}}
        if path.startswith("/object_info/"):
            return {path.split("/")[-1]: {"input": {"optional": dict.fromkeys(("ref_position", "image", "kv_cache", "image1"))}}}
        return {"accepted": path == "/genesect/finish" and body == {"pass_id": "fixture-pass"}}
    comfy.api = fixture_api
    comfy.CHECKPOINT_DIR.mkdir(parents=True)
    header = json.dumps({"shared_block_modulation.weight": {}, "layers.0.proj.ffn_up_gate.weight": {}}).encode()
    (comfy.CHECKPOINT_DIR / MOSS).write_bytes(len(header).to_bytes(8, "little") + header)
    header = json.dumps({"blocks.0.mlp.layer1.weight": {}, "llm_adapter.blocks.0.cross_attn.q_proj.weight": {}}).encode()
    (comfy.CHECKPOINT_DIR / ANIMA).write_bytes(len(header).to_bytes(8, "little") + header)
    header = json.dumps({"txtfusion.projector.weight": {}, "first.weight": {}}).encode()
    (comfy.CHECKPOINT_DIR / KREA).write_bytes(len(header).to_bytes(8, "little") + header)
    comfy.choices = lambda node, field: {
        "KSampler": [comfy.DEFAULT_SAMPLER, "euler", "er_sde"],
        "LoraLoader": ["ink_sdxl.safetensors", "line_anima.safetensors"],
        "CLIPLoader": COMPONENTS["text_encoder"] + ANIMA_PARTS["text_encoder"] + KREA_PARTS["text_encoder"],
        "VAELoader": COMPONENTS["vae"] + ANIMA_PARTS["vae"],
        "LoraLoaderModelOnly": [comfy.registry.MOSS_EDIT, comfy.registry.MOSS_FACE["path"],
                                *(v["path"] for v in comfy.registry.KREA_FACE.values())],
        "ModelPatchLoader": PATCHES + ["unrelated.safetensors"],
        "ControlNetLoader": ["xinsir-union-sdxl-promax.safetensors", "xinsir-openpose-sdxl.safetensors"],
    }.get(node, [])
    comfy.moss_edit_status = lambda: "installed"
    comfy.moss_face_status = lambda: "installed"
    comfy.krea_face_status = lambda adapter: "installed"
    api.prepare_control = prepare_photo
    api.MODEL_CATALOG = api.Catalog(root / "models", loras=comfy.LORA_DIR,
                                    checkpoints=comfy.CHECKPOINT_DIR, upscalers=comfy.UPSCALER_DIR)
    scene = dict(count=1, name="Garden", prompt="{red|purple} flower")
    api.command("/cards/save", dict(kind="scenes", card=scene))
    png = io.BytesIO()
    api.Image.new("RGB", (64, 64), "green").save(png, "PNG")
    ref = prepare_photo("ready", png.getvalue())
    ink = dict(id="ink_sdxl", weight=.7, trigger="ink trigger")
    control = dict(**ref, first=True, ready=True, strength=.8, start=0, end=90, group=1)
    mixed = dict(count=1, name="Harbor", prompt="boats at sunset",
                 loras=[ink, dict(id="line_anima", weight=.5)],
                 controls=[dict(control, model="xinsir-openpose-sdxl.safetensors", kind="openpose"),
                           dict(control, model=PATCHES[0], kind="depth")])
    api.command("/cards/save", dict(kind="scenes", card=mixed))
    api.command("/cards/save", dict(kind="artists", card=dict(name="Ink XL", full="blue ink",
                                                              family="legacy", loras=[ink])))
    api.command("/cards/save", dict(kind="characters", card=dict(name="Robin", full="sailor")))
    with api.ThreadingHTTPServer(("127.0.0.1", 0), FixtureHandler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{server.server_port}"
            subprocess.run(["node", "tests/ui.mjs", url, str(api.UI)], cwd=DESKTOP, check=True, timeout=100)
        finally:
            finish_render.set()
            server.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as path:
        main(Path(path))
