"""Memory management for MOSS-Image on Windows ROCm."""
import logging
import sys

import comfy.model_management as mm
from comfy.cli_args import args


_GIB = 1024**3
_RAM_RESERVE = 3 * _GIB


def _can_offload(patcher, size):
    return (patcher.load_device.type == "cuda" and patcher.offload_device.type == "cpu"
            and mm.get_free_memory(patcher.offload_device) >= size + _RAM_RESERVE)


def _reserve_for_encoder(encoder):
    # On a changed prompt the previous MOSS weights and Qwen can briefly
    # exceed the dedicated GPU budget before Comfy decides to evict either.
    if encoder.load_device.type != "cuda" or encoder.loaded_size():
        return
    # Leave room for the Windows desktop, ROCm and Qwen activations. With
    # 6 GiB of headroom the 9070 XT still hit 15 GiB during text encoding.
    reserve = 5 * _GIB + mm.extra_reserved_memory()
    budget = max(0, mm.total_vram * 1024**2 - encoder.model_size() - reserve)
    for model in mm.loaded_models():
        if (type(getattr(model, "model", None)).__name__ != "MOSSImage"
                or model.load_device != encoder.load_device or model.is_dynamic()):
            continue
        excess = model.loaded_size() - budget
        if excess > 0 and _can_offload(model, excess):
            model.partially_unload(model.offload_device, excess)
            mm.soft_empty_cache()


class GenesectMossConditioning:
    """Keep Comfy's per-prompt cache, but move Qwen off the GPU before sampling."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "clip": ("CLIP",),
            "positive": ("CONDITIONING", {"lazy": True}),
            "negative": ("CONDITIONING", {"lazy": True}),
        }}

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    FUNCTION = "prepare"
    CATEGORY = "Genesect"

    def check_lazy_status(self, clip, positive, negative):
        missing = [key for key, value in (("positive", positive), ("negative", negative)) if value is None]
        if missing:
            _reserve_for_encoder(clip.patcher)
        return missing

    def prepare(self, clip, positive, negative):
        patcher = clip.patcher
        if _can_offload(patcher, patcher.loaded_size()):
            mm.unload_model_and_clones(patcher, unload_additional_models=False)
            logging.info("Genesect MOSS: offloaded text encoder")
        return positive, negative


NODE_CLASS_MAPPINGS = {}
if (sys.platform == "win32" and mm.is_amd() and 0 < mm.total_vram <= 16 * 1024
        and not args.gpu_only and not args.highvram
        and getattr(args, "max_concurrent_workflows", 1) == 1
        and all(hasattr(mm, name) for name in ("unload_model_and_clones", "loaded_models", "extra_reserved_memory"))):
    NODE_CLASS_MAPPINGS["GenesectMossConditioning"] = GenesectMossConditioning
