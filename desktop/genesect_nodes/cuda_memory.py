"""Balance Qwen and the image model on Windows CUDA without patching the allocator."""
import logging
import sys

import comfy.model_management as mm
from comfy.cli_args import args


_MIB = 1024 ** 2
_GIB = 1024 * _MIB
_RAM_RESERVE = 3 * _GIB


def _plan(model, encoder, latent, *, encoding):
    """Return the resident patcher and the shortfall for the next operation."""
    device = model.load_device
    if (device.type != "cuda" or device != encoder.load_device or device != mm.get_torch_device()
            or type(model.model).__name__ not in ("Krea2", "MOSSImage")):
        return None

    active, idle = (encoder, model) if encoding else (model, encoder)
    # Samplers and LoRAs use clones. Only the patcher that owns the resident
    # weights has the right backups and hooks for a partial unload.
    resident = next((p for p in mm.loaded_models()
                     if p is not None and p.load_device == device and p.model is idle.model), None)
    if (resident is None or resident.offload_device.type != "cpu"
            or not callable(getattr(resident, "partially_unload", None))):
        return None
    loaded = resident.loaded_size()
    if loaded <= 0:
        return None

    # Comfy's free count already includes reusable PyTorch blocks. Count only
    # weights still missing on this device and keep the configured VRAM reserve.
    free = mm.get_free_memory(device)
    if not 0 <= free <= mm.get_total_memory(device):
        return None
    reserve = mm.minimum_inference_memory()
    if not encoding:
        workspace = model.model.memory_required(latent["samples"].shape)
        reserve = max(reserve, workspace + mm.extra_reserved_memory())
    if active.is_dynamic():
        reserve += max(0, getattr(args, "vram_headroom", 0)) * _GIB
    missing = max(0, active.model_size() - active.loaded_size())
    amount = min(loaded, int(missing + reserve - free))
    if amount <= 0 or mm.get_free_memory(resident.offload_device) < amount + _RAM_RESERVE:
        return None
    return resident, amount


def _make_room(model, clip, latent, *, encoding):
    try:
        plan = _plan(model, clip.patcher, latent, encoding=encoding)
    except (AttributeError, KeyError, OSError, TypeError, ValueError, RuntimeError) as error:
        logging.debug("Genesect CUDA: using ComfyUI memory management: %s", error)
        return
    if plan is None:
        return
    resident, amount = plan
    # DynamicVRAM manages its own pages. Its partially_unload releases them
    # without detaching the patcher. Use the same API for classic layer offload.
    freed = resident.partially_unload(resident.offload_device, amount)
    if freed:
        logging.info("Genesect CUDA: released %.0f MiB from %s before %s", freed / _MIB,
                     type(resident.model).__name__, "encoding" if encoding else "sampling")


class GenesectCudaConditioning:
    """Let Comfy cache both original text branches independently of the sampler."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",), "clip": ("CLIP",), "latent": ("LATENT",),
            "positive": ("CONDITIONING", {"lazy": True}),
            "negative": ("CONDITIONING", {"lazy": True}),
        }}

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    FUNCTION = "prepare"
    CATEGORY = "Genesect"

    def check_lazy_status(self, model, clip, latent, positive, negative):
        missing = [key for key, value in (("positive", positive), ("negative", negative)) if value is None]
        if missing:
            _make_room(model, clip, latent, encoding=True)
        return missing

    def prepare(self, model, clip, latent, positive, negative):
        _make_room(model, clip, latent, encoding=False)
        return positive, negative


NODE_CLASS_MAPPINGS = {}
if (sys.platform == "win32" and getattr(mm, "is_nvidia", lambda: False)() and mm.total_vram > 0
        and not any(getattr(args, flag, False) for flag in
                    ("gpu_only", "highvram", "lowvram", "novram", "cpu", "disable_smart_memory"))
        and getattr(args, "max_concurrent_workflows", 1) == 1
        and all(callable(getattr(mm, name, None)) for name in (
            "get_torch_device", "loaded_models", "get_free_memory", "get_total_memory",
            "minimum_inference_memory", "extra_reserved_memory"))):
    NODE_CLASS_MAPPINGS["GenesectCudaConditioning"] = GenesectCudaConditioning
    logging.info("Genesect CUDA: adaptive memory enabled for Krea 2 and MOSS-Image (%.0f MiB)", mm.total_vram)
