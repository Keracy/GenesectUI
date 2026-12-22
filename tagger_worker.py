"""Local, single-image inference for Genesect. No network or model-supplied code."""
import contextlib
import csv
import io
import json
from pathlib import Path
import sys

from PIL import Image, ImageOps

runtime = Path(__file__).resolve().parent / "control_runtime"
sys.path.insert(0, str(runtime / "packages"))
models = runtime / "models"


def decode(raw):
    with Image.open(io.BytesIO(raw), formats=["PNG", "JPEG", "WEBP", "BMP"]) as src:
        if src.width * src.height > 40000000 or max(src.size) > 40 * min(src.size):
            raise ValueError("Обрежьте изображение до 40 Мп и пропорций до 40 к 1.")
        image = ImageOps.exif_transpose(src)
        if image.mode != "RGB":
            rgba = image.convert("RGBA")
            image = Image.new("RGB", rgba.size, "white")
            image.paste(rgba, mask=rgba.getchannel("A"))
        return image


def kaloscope(image):
    import numpy as np
    import onnxruntime as ort

    folder = models / "kaloscope-v2"
    with (folder / "class_mapping.csv").open(encoding="utf-8-sig", newline="") as stream:
        labels = {int(r["class_id"]): r["class_name"] for r in csv.DictReader(stream)}
    session = ort.InferenceSession(str(folder / "kaloscope_2-0.onnx"), providers=["CPUExecutionProvider"])
    inp = session.get_inputs()[0]
    h, w = inp.shape[-2:]
    rgb = np.asarray(image.resize((w, h), Image.Resampling.LANCZOS), dtype=np.float32) / 255
    pixels = (rgb - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
    logits = session.run(None, {inp.name: pixels.transpose(2, 0, 1)[None]})[0][0]
    probs = np.exp(logits - logits.max())
    probs /= probs.sum()
    return [[labels[i], float(probs[i])] for i in np.argsort(-probs)[:5]]


def pixai_logits(image, folder, cfg, device):
    """PixAI v1.0 ViTDet forward pass, specialized for a single 1008px input.

    Architecture and preprocessing: huggingface.co/pixai-labs/pixai-tagger-v1.0
    The 72x72 patch grid splits exactly into 3x3 windows of 24x24 patches.
    """
    import numpy as np
    import torch
    import torch.nn.functional as F
    from safetensors.torch import load_file

    weights = load_file(str(folder / "model.safetensors"))
    size, patch = cfg["img_size"], cfg["patch_size"]
    dim, heads = cfg["embed_dim"], cfg["num_heads"]
    side, window, width = size // patch, cfg["window_size"], dim // heads
    tiles = side // window
    dtype = torch.float16 if device == "cuda" else torch.float32

    def weight(key):
        return weights[key].to(device=device, dtype=dtype)

    def linear(x, key):
        return F.linear(x, weight(key + ".weight"), weight(key + ".bias"))

    def norm(x, key):
        return F.layer_norm(x, (dim,), weight(key + ".weight"), weight(key + ".bias"))

    def rotary(n):
        # Relative positions are calibrated on the pretraining window.
        xy = torch.arange(n, dtype=torch.float32) * (window / n)
        y, x = torch.meshgrid(xy, xy, indexing="ij")
        freq = 10000 ** (-torch.arange(0, width, 4) / width)
        angles = torch.cat([v.flatten()[:, None] * freq for v in (x, y)], -1)
        return torch.polar(torch.ones_like(angles), angles).to(device)

    def rotate(x, phase):
        pairs = torch.view_as_complex(x.float().reshape(*x.shape[:-1], -1, 2))
        return torch.view_as_real(pairs * phase).flatten(-2).to(dtype)

    scale = size / max(image.size)
    w, h = [int(s * scale) for s in image.size]
    pixels = torch.from_numpy(np.array(image)).permute(2, 0, 1)[None].float() / 255
    pixels = F.interpolate(pixels, (h, w), mode="bilinear", align_corners=False, antialias=True)
    left, top = (size-w)//2, (size-h)//2
    pixels = F.pad(pixels, (left, size-w-left, top, size-h-top))
    pixels = (pixels * 2 - 1).to(device=device, dtype=dtype)
    # Non-overlapping patch projection as a matrix multiply avoids MIOpen's
    # filesystem-backed convolution tuning on portable AMD installations.
    patches = pixels.reshape(1, 3, side, patch, side, patch).permute(0, 2, 4, 1, 3, 5)
    x = F.linear(patches.flatten(3), weight("patch_embed.proj.weight").flatten(1))
    pos = weight("pos_embed")[:, 1:].reshape(1, window, window, dim)
    x = norm(x + pos.repeat(1, tiles, tiles, 1), "ln_pre")
    phases = {n: rotary(n) for n in (side, window)}
    for i in range(cfg["depth"]):
        block = f"blocks.{i}."
        n = side if i in cfg["global_att_blocks"] else window
        z = norm(x, block + "norm1")
        if n == window:
            z = z.reshape(tiles, n, tiles, n, dim).transpose(1, 2)
        qkv = linear(z, block + "attn.qkv").reshape(-1, n*n, 3, heads, width)
        q, k, v = qkv.permute(2, 0, 3, 1, 4).unbind()
        z = F.scaled_dot_product_attention(rotate(q, phases[n]), rotate(k, phases[n]), v)
        z = z.transpose(1, 2).reshape(-1, n, n, dim)
        if n == window:
            z = z.reshape(tiles, tiles, n, n, dim).transpose(1, 2).reshape_as(x)
        x = x + linear(z, block + "attn.proj")
        z = linear(norm(x, block + "norm2"), block + "mlp.fc1")
        x = x + linear(F.gelu(z), block + "mlp.fc2")

    z = norm(x.flatten(1, 2), "head_pool.norm") + weight("head_pool.pos_embed")
    q = weight("head_pool.q").reshape(1, heads, 1, width)
    k, v = linear(z, "head_pool.kv").reshape(1, -1, 2, heads, width).permute(2, 0, 3, 1, 4).unbind()
    pooled = F.scaled_dot_product_attention(q, k, v).reshape(dim)
    return linear(linear(pooled, "head_pool.proj"), "head").float().cpu()


def pixai(image):
    import torch

    folder = models / "pixai-v1"
    cfg = json.loads((folder / "config.json").read_text(encoding="utf-8"))
    with torch.inference_mode():
        try:
            logits = pixai_logits(image, folder, cfg, "cuda" if torch.cuda.is_available() else "cpu")
        except torch.cuda.OutOfMemoryError:
            logits = pixai_logits(image, folder, cfg, "cpu")
    if not torch.isfinite(logits).all():
        raise ValueError("PixAI вернул некорректные оценки.")
    scores = logits.sigmoid().tolist()
    results = {}
    offset = 0
    for group, count in cfg["tags_split"]:
        threshold = cfg["category_best_threshold"][group]
        selected = [[cfg["tags"][i], scores[i]] for i in range(offset, offset+count) if scores[i] > threshold]
        results[group] = sorted(selected, key=lambda pair: -pair[1])
        offset += count
    return results


def wd_eva(image):
    import numpy as np
    import onnxruntime as ort

    folder = models / "wd-eva02-v3"
    session = ort.InferenceSession(str(folder / "model.onnx"), providers=["CPUExecutionProvider"])
    inp = session.get_inputs()[0]
    _, height, width, _ = inp.shape
    # WD expects a square, white-padded BGR image in the 0..255 range.
    padded = ImageOps.pad(image, (width, height), method=Image.Resampling.BICUBIC, color="white")
    pixels = np.ascontiguousarray(np.asarray(padded)[None, :, :, ::-1], dtype=np.float32)
    scores = session.run(None, {inp.name: pixels})[0][0]
    groups = {"0": ("general", .35), "4": ("character", .85), "9": ("rating", 0)}
    result = {}
    with (folder / "selected_tags.csv").open(encoding="utf-8-sig", newline="") as stream:
        for row, score in zip(csv.DictReader(stream), scores, strict=True):
            kind, threshold = groups[row["category"]]
            if score > threshold:
                result.setdefault(kind, []).append([row["name"], float(score)])
    return result


def recognize(raw):
    image = decode(raw)
    results, errors, active = {}, [], []
    for name, file, run in (("PixAI", "pixai-v1/model.safetensors", pixai),
                            ("WD EVA02", "wd-eva02-v3/model.onnx", wd_eva),
                            ("Kaloscope", "kaloscope-v2/kaloscope_2-0.onnx", kaloscope)):
        if not (models / file).is_file():
            continue
        try:
            output = run(image)
            active.append(name)
            if name == "Kaloscope":
                output = {"artists": output}
            for kind, entries in output.items():
                scores = results.setdefault(kind, {})
                for tag, score in entries:
                    scores[tag] = max(score, scores.get(tag, 0))
        except Exception as exc:
            errors.append(f"{name} · {str(exc).strip()[:250] or 'не удалось запустить модель'}")
    if not active:
        raise ValueError(" ".join(errors) or "Установите PixAI, WD EVA02 или Kaloscope в разделе «Теги».")
    groups = {kind: sorted(scores.items(), key=lambda pair: -pair[1]) for kind, scores in results.items()}
    return dict(groups=groups, errors=errors, models=active)


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            result = recognize(sys.stdin.buffer.read())
        print(json.dumps(result, allow_nan=False))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
