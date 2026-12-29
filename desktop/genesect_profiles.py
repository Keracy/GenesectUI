"""Image model registry. No torch imports or tensor payload reads."""
from functools import lru_cache
import json
import os
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
MAX_SIDE = 16384
UPSCALE_LIMIT = 2048
CATALOG = HERE / "catalog.json" if HERE.name == "dist" else HERE.parent / "installer/catalog.json"
FILES = json.loads(CATALOG.read_text("utf8"))["files"]
MOSS_EDIT = "MOSS-Image/moss_image_edit_lora_rank_64_bf16.safetensors"
MOSS_EDIT_FILE = dict(
    url="https://huggingface.co/Comfy-Org/MOSS-Image/resolve/2929efe3cdd506c0a430bcfca70a9a8d805cc095/loras/"
        + Path(MOSS_EDIT).name,
    size=297382216,
    sha="17a48b8c605dcffdedb92a2b887d18cf316505be90802717669fb6556098dcdf",
)

# Ref Fast V2 is a dual-stream adapter. It cannot be merged as a style LoRA.
MOSS_FACE_NAME = "moss_ref_fast_v2_r64_ep06_latest_step021000_loss50781.safetensors"
MOSS_FACE = dict(
    path="MOSS-Image/" + MOSS_FACE_NAME,
    url="https://huggingface.co/dawn6666/ComfyUI-MOSS-Ref-Fast/resolve/"
        "678bc103e92646799c7aeb280f72d55a1e299bbe/lora/" + MOSS_FACE_NAME,
    size=429612104,
    sha="da66cf86081f9cd2eeac4ef6ce811457ddb56119e1ec4afcd276be3be990646e",
)

# These are functional adapters. A user selects exactly one, independently of style LoRAs.
KREA_LICENSE = "b82a2805162bde714a4eb27b9063c4fc3345d08a30be055134a6160e5430ba74"
KREA_FACE = {
    "identity_v2": dict(
        path="Krea2/identity_v2/krea2_identity_edit_v2_r64.safetensors",
        url="https://huggingface.co/conradlocke/krea2-identity-edit/resolve/"
            "f33b26291c640e8ec50b0da420bfee3c9a660daa/krea2_identity_edit_v2_r64.safetensors",
        size=457140008,
        sha="2b35d52aec027fa627fd0b98adff405ee030edecbb816608ed7fc445a69a756b",
        licenses={
            "LICENSE.pdf": KREA_LICENSE,
            "LICENSE_V2.md": "39808056e41033e22916e486ec52120790e6eb13d42fc7a8fce0632c86becd32",
            "NOTICE": "375bf24f07bc12f48d365ecd79390e6dffc5546ed55352cbf1ef35f0ccfcf381",
        },
    ),
    "reid": dict(
        path="Krea2/reid/krea2_reid_rank32.safetensors",
        url="https://huggingface.co/yijunwang2/krea2-reid/resolve/"
            "da2d32b1aaaa62fdba496e3d1bec856cc94238c3/krea2_reid_rank32.safetensors",
        size=228587752,
        sha="a80349faee4a2d80eff9a83820cd523c74cd0bbc6039cee21fa34b084d967944",
        licenses={
            "LICENSE.pdf": KREA_LICENSE,
            "NOTICE": "24217e1c67cf502e67e02db76f64f2d37eb364f4766d0f43e5eee28be038bd8e",
        },
    ),
}
KINDS = {"checkpoint": "checkpoints", "text_encoder": "text_encoders", "vae": "vae"}
PACKS = {
    "krea2": dict(checkpoint=[k for k in FILES if k.startswith(("krea2_turbo_", "krea2_raw_"))],
                  text_encoder=[k for k in FILES if k.startswith("qwen3vl_4b_")], vae=["vae"]),
    "anima": dict(checkpoint=["aesthetic", "base", "turbo"], text_encoder=["encoder"], vae=["vae"]),
    "moss_image": dict(checkpoint=[k for k in FILES if k.startswith("moss_image_")],
                       text_encoder=[k for k in FILES if k.startswith("qwen3.5_9b_")],
                       vae=[k for k in FILES if k.startswith("flux2-vae")]),
}
PROMPTS = {"legacy": "Illustrious / NoobAI", "pony": "Pony", "sdxl": "SDXL",
           "sd15": "SD 1.5", "anima": "Anima", "moss_image": "MOSS-Image", "krea2": "Krea 2"}


def defaults(side, steps, guidance, sampler="euler", scheduler="simple", **options):
    return dict(w=side, h=side, steps=steps, guidance=guidance, sampler=sampler,
                scheduler=scheduler, **options)


def profile(label, match, prompts, params, *, clip_type=None, latent="EmptyLatentImage", control=True,
            channels=4, slg=None, variants=None, compression=8, pixels=(256, 4096)):
    return dict(label=label, match=match, prompts=prompts, defaults=params,
                variants=variants or {}, loader="UNETLoader" if clip_type else "CheckpointLoaderSimple",
                clip_type=clip_type, latent=latent, channels=channels, compression=compression, multiple=16, slg=slg, pixels=pixels,
                features=dict(control=control, lora="model" if clip_type else "both", upscale=True))


def dimensions(tensors, suffix):
    return next((v["shape"] for k, v in tensors.items() if k.endswith(suffix)
                 and isinstance(v, dict) and isinstance(v.get("shape"), list)), [])


def context(tensors):
    shape = dimensions(tensors, "attn2.to_k.weight")
    return shape[1] if len(shape) == 2 and (dimensions(tensors, "input_blocks.0.0.weight")
                                            or dimensions(tensors, "conv_in.weight")) else None


def paired(first, second):
    return lambda t: any(k.endswith(first) and k[:-len(first)] + second in t for k in t)


PROFILES = {
    "krea2": profile("Krea 2", paired("txtfusion.projector.weight", "first.weight"),
                     ["krea2"], defaults(1024, 8, 1), clip_type="krea2", control=False,
                     channels=16, pixels=(1024, 2048),
                     variants={"turbo": defaults(1024, 8, 1), "raw": defaults(1024, 52, 3.5)}),
    "anima": profile("Anima", paired("blocks.0.mlp.layer1.weight", "llm_adapter.blocks.0.cross_attn.q_proj.weight"),
                     ["anima"], defaults(1024, 35, 4.5, "er_sde", shift=3), clip_type="stable_diffusion",
                     channels=16, pixels=(512,1536), variants={"base": defaults(1024, 35, 4.5, "er_sde", shift=3),
                                             "turbo": defaults(1024, 10, 1, shift=3),
                                             "aesthetic": defaults(1024, 30, 4, shift=3)}),
    "moss_image": profile("MOSS-Image", paired("shared_block_modulation.weight", "layers.0.proj.ffn_up_gate.weight"),
                          ["moss_image"], defaults(1024, 25, 2.5, "er_sde", shift=5),
                          clip_type="moss_image", control=False, latent="EmptyFlux2LatentImage", channels=128, compression=16, slg="22", pixels=(512,2048),
                          variants={"base": defaults(1024, 50, 3, "euler", "sgm_uniform", shift=5),
                                    "sft": defaults(1024, 25, 2.5, "er_sde", shift=5)}),
    "sdxl": profile("SDXL", lambda t: context(t) == 2048, ["sdxl", "legacy", "pony"],
                    defaults(1024, 28, 5, "euler_ancestral", "normal")),
    "sd15": profile("SD 1.5", lambda t: context(t) == 768, ["sd15"],
                    defaults(512, 25, 7, "euler_ancestral", "normal")),
    "unknown": profile("Неизвестная", lambda t: False, ["legacy", "sdxl", "pony", "sd15"],
                       defaults(1024, 28, 5, "euler_ancestral", "normal")),
}


def output_size(architecture, width, height, upscale=None):
    """Validate both passes. Profile pixels are recommendations, not hard limits."""
    spec = PROFILES[architecture]
    step = spec["multiple"]
    if min(width, height) <= 0 or max(width, height) > MAX_SIDE:
        raise ValueError(f"Размер за пределами диапазона ComfyUI. Максимум {MAX_SIDE} px на сторону.")
    if width % step or height % step:
        raise ValueError(f"Для {spec['label']} размеры должны быть кратны {step}.")
    if not upscale:
        return width, height
    scale = upscale["scale"]
    if not 1 < scale <= 4:
        raise ValueError("Масштаб должен быть больше 1 и не больше 4.")
    factor = min(scale, UPSCALE_LIMIT / max(width, height))
    out_w, out_h = (round(n * factor / step) * step for n in (width, height))
    if out_w <= width or out_h <= height:
        raise ValueError(f"Для Upscale увеличьте масштаб или уменьшите исходный размер. Предел {UPSCALE_LIMIT} px.")
    return out_w, out_h


def family(text):
    for pattern, key in [(r"illustrious|noobai|noob.ai|_ilv\d", "legacy"), ("pony", "pony"),
                         ("juggernaut|sdxl|stable.diffusion.xl", "sdxl"), ("sd.?1[._ ]?5|stable.diffusion.v1", "sd15"),
                         (r"anima(?:\b|_)", "anima"), ("moss.image", "moss_image"),
                         (r"krea[ ._-]*2(?!\d)", "krea2")]:
        if re.search(pattern, text, re.I):
            return key
    return ""


def detect(tensors):
    return next((key for key, spec in PROFILES.items() if spec["match"](tensors)), "unknown")


def _krea2_lora(tensors):
    # Some exports omit all metadata. Match two projections in the same
    # Krea block, allowing arbitrary LoRA ranks and both naming conventions.
    for name in tensors:
        if not name.endswith((".lora_A.weight", ".lora_down.weight")):
            continue
        match = re.fullmatch(r"((?:.*[._])?blocks[._]\d+[._]attn[._])gate\.(lora_A|lora_down)\.weight", name)
        if not match:
            continue
        prefix, down = match.groups()
        up = "lora_B" if down == "lora_A" else "lora_up"

        def projection(key, width):
            left = tensors.get(f"{prefix}{key}.{down}.weight", {}).get("shape", [])
            right = tensors.get(f"{prefix}{key}.{up}.weight", {}).get("shape", [])
            return (len(left) == 2 and left[1] == 6144 and type(left[0]) is int
                    and left[0] > 0 and right == [width, left[0]])

        if projection("gate", 6144) and projection("wk", 1536):
            return True
    return False


def read_header(path, size):
    with path.open("rb", buffering=0) as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 2 <= length <= min(size - 8, 100_000_000):
            raise ValueError("Повреждён заголовок SafeTensors.")
        tensors = json.loads(stream.read(length))
    return tensors


@lru_cache(maxsize=2048)
def inspect_file(path, size, modified, inode):
    if path.suffix.lower() != ".safetensors":
        return "unknown", "", ""
    tensors = read_header(path, size)
    meta = tensors.pop("__metadata__", {})
    base = " ".join(str(meta.get(k, ""))[:512] for k in (
        "modelspec.architecture", "architecture", "ss_base_model_version", "base_model", "ss_sd_model_name"))
    info = " ".join(str(meta.get(k, ""))[:512] for k in (
        "modelspec.title", "modelspec.description", "title")) + " " + base
    arch = detect(tensors)
    if arch == "unknown":
        # Merged LoRAs can omit the standard base model fields.
        hint = family(base) or family(str(meta.get("merge_architecture", ""))[:512])
        arch = "sdxl" if hint in ("pony", "legacy") else hint or arch
        if any("lora_te2" in k for k in tensors):
            arch = "sdxl"
        for k, v in tensors.items():
            if k.endswith(("attn2_to_k.lora_down.weight", "attn2.to_k.lora_A.weight")):
                arch = {2048:"sdxl", 768:"sd15"}.get(v["shape"][-1], arch)
                break
        if arch == "unknown" and _krea2_lora(tensors):
            arch = "krea2"
    variant = next((k for k in PROFILES[arch]["variants"] if re.search(r"(?:^|[^a-z])"+k+r"(?:[^a-z]|$)", info, re.I)), "")
    return arch, info, variant


def inspect(path):
    try:
        stat = path.stat()
        return inspect_file(path, stat.st_size, stat.st_mtime_ns, stat.st_ino)
    except (OSError, ValueError, TypeError, AttributeError, IndexError, KeyError, RecursionError):
        return "unknown", "", ""


@lru_cache(maxsize=256)
def component_signature(path, size, modified, inode):
    t = read_header(path, size)
    def shape(key):
        return t.get(key, {}).get("shape", [])
    if (shape("lllite_conditioning1.conv1.weight")[1:2] == [3]
            and t.get("__metadata__", {}).get("lllite.version", "2") == "2"
            and any(k.startswith("lllite_dit_blocks_") for k in t)):
        return "anima", "model_patches"
    if "model.layers.0.self_attn.q_norm.weight" in t and shape("model.layers.0.post_attention_layernorm.weight") == [1024]:
        return "anima", "text_encoder"
    if ("model.visual.deepstack_merger_list.0.norm.weight" in t
            and shape("model.visual.merger.linear_fc2.weight")[:1] == [2560]):
        return "krea2", "text_encoder"
    if "model.language_model.layers.0.linear_attn.A_log" in t and shape("model.language_model.layers.0.input_layernorm.weight") == [4096]:
        return "moss_image", "text_encoder"
    if "bn.running_mean" in t and shape("decoder.conv_in.weight")[1:2] == [32]:
        return "moss_image", "vae"
    # Wan 2.1 shares the shape. Anima and Krea 2 both use Qwen Image.
    if (shape("conv2.weight") == [16,16,1,1,1] and "decoder.conv1.weight" in t
            and (size == FILES["vae"]["size"] or "qwen" in path.name.casefold())):
        return "qwen_image", "vae"
    return None


def compatible(path, arch, kind):
    try:
        stat = path.stat()
        signature = component_signature(path, stat.st_size, stat.st_mtime_ns, stat.st_ino)
        if kind == "vae" and arch in ("anima", "krea2"):
            return signature == ("qwen_image", "vae")
        return signature == (arch, kind)
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        return False


def roots(home, shared):
    import yaml
    result = {k:[home/"models"/k] for k in ("checkpoints", "diffusion_models", "text_encoders",
                                           "vae", "loras", "controlnet", "model_patches")}
    result["text_encoders"].append(home/"models/clip")
    result["diffusion_models"].append(home/"models/unet")
    try:
        config = yaml.safe_load((home/"extra_model_paths.yaml").read_text("utf8")) or {}
        for section in config.values():
            if not isinstance(section, dict):
                continue
            base = home / os.path.expandvars(os.path.expanduser(section.get("base_path") or ""))
            for k, paths in section.items():
                key = {"clip":"text_encoders", "unet":"diffusion_models"}.get(k,k)
                if key in result and isinstance(paths, str):
                    for entry in paths.splitlines():
                        if entry.strip():
                            folders = result[key]
                            folders.insert(0 if section.get("is_default") else len(folders), base/entry.strip())
    except (OSError, ValueError, TypeError, AttributeError, yaml.YAMLError):
        pass
    for key, name in dict(checkpoints="checkpoints", diffusion_models="checkpoints", text_encoders="text_encoders",
                          vae="vae", loras="LoRA").items():
        result[key].append(shared/name)
    return {k:list(dict.fromkeys(folder.resolve() for folder in folders)) for k,folders in result.items()}


def locate(folders, name):
    rel = Path(name.replace("\\", "/"))
    if rel.anchor or ".." in rel.parts:
        return None
    return next((folder/rel for folder in folders if (folder/rel).is_file()), None)


def provenance(path):
    """Reuse the digest verified by the downloader, never hash weights to identify a model."""
    try:
        record = json.loads(path.with_suffix(".genesect.json").read_text("utf8"))
        stat = path.stat()
        if record["modified"] == stat.st_mtime_ns and record.get("size",stat.st_size) == stat.st_size:
            return str(record.get("base","")), str(record.get("sha","")).casefold()
    except (OSError, KeyError, AttributeError, TypeError, ValueError):
        pass
    return "", ""


def describe(path, name, hub=""):
    name = Path(name).stem
    base, digest = provenance(path) if path else ("", "")
    hub = hub or base
    arch, meta, variant = inspect(path) if path else ("unknown", "", "")
    spec = PROFILES[arch]
    known = next((k for k in PACKS.get(arch, {}).get("checkpoint", []) if digest == FILES[k]["sha"]), "")
    if known or not variant:
        hint = known or name.casefold()
        variant = next((k for k in spec["variants"] if re.search(r"(?:^|[^a-z])"+k+r"(?:[^a-z]|$)", hint)), "")
    prompt, certainty = spec["prompts"][0], "architecture"
    if arch == "sdxl" and digest in (FILES["m0"]["sha"], FILES["m1"]["sha"]):
        prompt, certainty = "legacy", "sha256"
    elif arch in ("sdxl", "unknown"):
        prompt, certainty = family(hub) or family(meta), "metadata"
        if (prompt not in spec["prompts"] or (prompt == "sdxl" and family(name) in ("legacy", "pony"))
                or (prompt == "sdxl" and re.search(r"anime[-_]screenshots", name, re.I))):
            prompt, certainty = family(name), "hint"
        if prompt not in spec["prompts"]:
            prompt, certainty = ("legacy" if arch == "unknown" or re.search(
                r"anime[-_]screenshots|amanesse", name, re.I) else spec["prompts"][0]), "fallback"
    return dict(architecture=arch, label=spec["label"], variant=variant, prompt_profile=prompt,
                confidence=certainty, prompts=spec["prompts"], features=spec["features"],
                pixels=(512, 1024) if (arch, variant) == ("krea2", "raw") else spec["pixels"],
                multiple=spec["multiple"], max_side=MAX_SIDE, upscale_limit=UPSCALE_LIMIT,
                defaults=spec["variants"].get(variant, spec["defaults"]))


def inventory(home, shared):
    dirs = roots(home, shared)
    result, indexes = {}, {}
    for arch, pack in PACKS.items():
        groups = result[arch] = {}
        for kind, ids in pack.items():
            folders = dirs[KINDS[kind]] + (dirs["diffusion_models"] if kind == "checkpoint" else [])
            entries = groups[kind] = []
            if kind not in indexes:
                indexes[kind] = {}
                for folder in dict.fromkeys(folders):
                    for candidate in folder.rglob("*.safetensors"):
                        try:
                            indexes[kind].setdefault(candidate.stat().st_size, []).append(candidate)
                        except OSError:
                            continue
            by_size = indexes[kind]
            for key in ids:
                item = FILES[key]
                name = Path(item["path"]).name
                candidates = by_size.get(item["size"], [])
                if kind == "checkpoint":
                    installed = any((p.name.casefold() == name.casefold() or provenance(p)[1] == item["sha"])
                                    and inspect(p)[0] == arch for p in candidates)
                else:
                    installed = any(compatible(p, arch, kind) for p in candidates)
                entry = dict(id=key, name=name, size=item["size"], installed=installed)
                if arch == "krea2" and kind in ("checkpoint", "text_encoder"):
                    _, variant, quant = key.split("_", 2)
                    label = {"turbo": "Krea 2 Turbo", "raw": "Krea 2 RAW", "4b": "Qwen3-VL 4B"}[variant]
                    entry["label"] = label + " · " + quant.replace("_", " ").upper()
                    if kind == "checkpoint":
                        entry["defaults"] = PROFILES[arch]["variants"][variant]
                entries.append(entry)
    return result

