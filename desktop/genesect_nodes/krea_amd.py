"""Memory-aware nodes for Krea 2 on Windows ROCm."""
import ctypes
import gc
import logging
import math
import mmap
import os
import runpy
import sys
from functools import cache
from pathlib import Path

import comfy.model_management as mm
from comfy.cli_args import args
from comfy.patcher_extension import WrappersMP
import folder_paths
import torch
from nodes import CLIPLoader, CLIPTextEncode


class GenesectKreaText:
    """Cache conditioning, without retaining Qwen after encoding a prompt."""

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "clip_name": (folder_paths.get_filename_list("text_encoders"),),
            "text": ("STRING", {"multiline": True}),
        }, "optional": {"negative": ("STRING", {"multiline": True})}}

    RETURN_TYPES = ("CONDITIONING", "CONDITIONING")
    FUNCTION = "encode"
    CATEGORY = "Genesect"

    def encode(self, clip_name, text, negative=None):
        _make_room_for_encoder()
        clip, = CLIPLoader().load_clip(clip_name, type="krea2")
        try:
            encoder = CLIPTextEncode()
            pos, = encoder.encode(clip, text)
            neg = encoder.encode(clip, negative)[0] if negative is not None else pos
            return pos, neg
        finally:
            del clip
            gc.collect()
            mm.cleanup_models()
            mm.soft_empty_cache()
            logging.info("Genesect Krea: released text encoder")


_MIB = 1024 ** 2
_GIB = 1024 * _MIB


@cache
def _gpu_counters():
    # Comfy loads custom nodes by filename, outside the desktop import path.
    # Reuse the sidebar's DXGI/PDH reader without changing sys.path.
    resources = Path(__file__).resolve().parents[1] / "genesect_resources.py"
    return runpy.run_path(str(resources))["_Counters"]()


def _external_vram(total):
    try:
        usage = _gpu_counters().sample({os.getpid()}).get("vram")
        if (usage and usage["own"] and abs(usage["capacity"] - total) <= 512 * _MIB
                and 0 < usage["own"] <= usage["total"] <= usage["capacity"]):
            # Exclude this process, including weights still loaded from the last frame.
            return int(usage["total"] - usage["own"])
    except (OSError, AttributeError, ImportError, KeyError) as error:
        logging.debug("Genesect Krea: Windows GPU counters unavailable: %s", error)
    return None


def _weight_limit(total, external, shape, *, other=0, reserved=2 * _GIB):
    # The 9070 XT measurements include ~2.7 GiB for compute plus the
    # standard 2 GiB desktop reserve. Honor a larger ComfyUI reserve.
    base_reserve = 4864 * _MIB
    reserve = base_reserve + max(0, reserved - 2 * _GIB)
    # A 1024-square frame has 128² latent positions in Krea.
    known_shape = shape is not None and len(shape) in (4, 5)
    if known_shape:
        positions = shape[0] * math.prod(shape[2:])
        reserve += max(0, positions - 128 ** 2) * 768 * _MIB // (128 ** 2)

    # Without telemetry, keep the old conservative 16 GiB budget and
    # allow additional dedicated memory above that baseline.
    if external is None or not known_shape:
        fallback = min(5 * _GIB, total // 3) + max(0, total - 16 * _GIB)
        external = max(external or 0, total - fallback - base_reserve)
    available = total - external - other - reserve
    if total <= 16 * _GIB:
        # 8 GiB of weights caused paging on the 16 GiB test card.
        available = min(available, 7680 * _MIB)
    step = 512 * _MIB
    return max(min(_GIB, total // 3), available // step * step)


def _mapped_weights(model):
    # Hold the CPU storage only until the transfer has completed.
    for layer in model.diffusion_model.modules():
        weight = getattr(layer, "weight", None)
        # MXFP8 stores separate block scales. Most are smaller than 4 MiB,
        # but together they can keep hundreds of MiB of file pages resident.
        scale = getattr(getattr(weight, "_params", None), "scale", None)
        for data in (getattr(weight, "_qdata", weight), scale):
            if (isinstance(data, torch.Tensor) and data.device.type == "cpu"
                    and data.nbytes >= 2 * mmap.PAGESIZE and data.is_contiguous()
                    and not data.is_pinned()):
                yield layer, data


def _make_room_for_encoder():
    # A different prompt evicts the previous text node's output. Avoid keeping
    # the idle CPU part of Krea resident while loading another ~5 GiB encoder.
    if not _can_trim():
        return
    cpu = torch.device("cpu")
    for patcher in mm.loaded_models():
        if type(getattr(patcher, "model", None)).__name__ != "Krea2" or patcher.is_dynamic():
            continue
        if mm.get_free_memory(cpu) < 10 * 1024 * _MIB:
            mm.soft_empty_cache()
            _trim_weights(_mapped_weights(patcher.model), cpu)


def _can_trim():
    return args.disable_pinned_memory and args.disable_async_offload


def _trim_weights(weights, device):
    try:
        _trim_mapped_pages(weights, device)
    except (OSError, AttributeError) as error:
        logging.debug("Genesect Krea: file cache trim unavailable: %s", error)


def _trim_mapped_pages(weights, device):
    # Windows retains faulted-in pages even when only a few CPU tensors keep
    # the mapping alive. Only drop whole pages that can be reread from disk.
    kernel = ctypes.WinDLL("kernel32")
    mapped_name = kernel.K32GetMappedFileNameW
    mapped_name.argtypes = (ctypes.c_void_p, ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint32)
    unlock = kernel.VirtualUnlock
    unlock.argtypes = (ctypes.c_void_p, ctypes.c_size_t)
    filename = ctypes.create_unicode_buffer(1024)
    trimmed = 0
    for layer, data in weights:
        if getattr(getattr(layer, "weight", None), "device", None) != device:
            continue
        ptr = data.data_ptr()
        start = (ptr + mmap.PAGESIZE - 1) & -mmap.PAGESIZE
        end = (ptr + data.nbytes) & -mmap.PAGESIZE
        if not mapped_name(-1, start, filename, len(filename)):
            continue
        if filename.value.lower().endswith(".safetensors"):
            # For unlocked pages Windows trims the working set and returns FALSE.
            unlock(start, end - start)
            trimmed += end - start
    logging.info("Genesect Krea: requested trim for %.0f MiB", trimmed / _MIB)


def _prepare(executor, patcher, *inputs, **kwargs):
    # Bound this sampler's weight load only. ROCm's free-memory estimate on
    # Windows can include shared RAM. Once WDDM starts paging, every layer
    # gets slower. Leave room for MXFP8 expansion, attention and the desktop.
    if (kwargs.get("force_full_load") or patcher.load_device.type != "cuda"
            or patcher.is_dynamic() or "partially_load" in vars(patcher)):
        return executor(patcher, *inputs, **kwargs)
    total = mm.get_total_memory(patcher.load_device)
    external = _external_vram(total)
    shape = inputs[0] if inputs else kwargs.get("noise_shape")
    original = patcher.partially_load

    def load(device_to, extra_memory=0, force_patch_weights=False):
        # Comfy may have evicted other models by now. Count any remaining
        # active tensors once, excluding Krea weights and reusable cache.
        loaded = patcher.loaded_size()
        other = max(0, torch.cuda.memory_allocated(device_to) - loaded)
        limit = _weight_limit(total, external, shape, other=other,
                              reserved=mm.extra_reserved_memory())
        logging.info("Genesect Krea: weight limit %.0f MiB, external VRAM %s, "
                     "other tensors %.0f MiB, latent %s", limit / _MIB,
                     "unknown" if external is None else f"{external / _MIB:.0f} MiB",
                     other / _MIB, shape)
        # Comfy loads the entire model when this budget exceeds its size.
        # A negative delta lets it offload weights as pressure increases.
        extra_memory = min(extra_memory, limit - loaded)
        return original(device_to, extra_memory, force_patch_weights=force_patch_weights)

    # Never unlock pinned buffers or release pages during asynchronous copies.
    weights = list(_mapped_weights(patcher.model)) if _can_trim() else []
    patcher.partially_load = load
    try:
        result = executor(patcher, *inputs, **kwargs)
    finally:
        del patcher.partially_load
    if weights:
        mm.synchronize()
        _trim_weights(weights, patcher.load_device)
    return result


class GenesectKreaAMD:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",)}}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "apply"
    CATEGORY = "Genesect"

    def apply(self, model):
        model = model.clone()
        model.add_wrapper(WrappersMP.PREPARE_SAMPLING, _prepare)
        return (model,)


NODE_CLASS_MAPPINGS = {}
if (sys.platform == "win32" and mm.is_amd() and mm.total_vram > 0
        and not args.gpu_only and not args.highvram
        and getattr(args, "max_concurrent_workflows", 1) == 1
        and hasattr(WrappersMP, "PREPARE_SAMPLING")):
    NODE_CLASS_MAPPINGS["GenesectKreaText"] = GenesectKreaText
    NODE_CLASS_MAPPINGS["GenesectKreaAMD"] = GenesectKreaAMD
