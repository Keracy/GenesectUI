"""Genesect nodes for interruptible sampling and adaptive image decoding."""
import copy
import logging
import threading
import weakref

import torch
from aiohttp import web
import comfy.model_management as mm
from comfy.cli_args import args
from comfy.patcher_extension import WrappersMP
from nodes import KSampler, VAEDecode
from server import PromptServer


_active = {}


@PromptServer.instance.routes.post("/genesect/release")
async def release(request):
    prompt_id = (await request.json()).get("prompt_id")
    server = PromptServer.instance
    queue = server.prompt_queue
    # A cancellation may still be unwinding. The worker processes free_memory
    # only when idle, unloading models and clearing cached loader outputs together.
    with queue.mutex:
        running, pending = queue.get_current_queue_volatile()
        if (not prompt_id or server.last_prompt_id != prompt_id or pending
                or any(item[1] != prompt_id for item in running)):
            return web.json_response({"accepted": False})
        queue.set_flag("free_memory", True)
    return web.json_response({"accepted": True})


@PromptServer.instance.routes.post("/genesect/finish")
async def finish(request):
    key = (await request.json()).get("pass_id")
    event = _active.get(key) if isinstance(key, str) else None
    if event is not None:
        event.set()
    return web.json_response({"accepted": event is not None})


class _Finished(Exception):
    pass


class GenesectKSampler(KSampler):
    @classmethod
    def INPUT_TYPES(cls):
        inputs = super().INPUT_TYPES()
        inputs["required"]["pass_id"] = ("STRING",)
        return inputs

    def sample(self, model, pass_id, **kwargs):
        requested = threading.Event()
        completed = []

        def sample_pass(executor, guider, sigmas, extra_args, callback, *args):
            def on_step(index, x0, x, total):
                if callback is not None:
                    callback(index, x0, x, total)
                if requested.is_set() and x0 is not None and index + 1 < total:
                    completed.append(index + 1)
                    raise _Finished(x0)

            try:
                return executor(guider, sigmas, extra_args, on_step, *args)
            except _Finished as result:
                # Return the denoised prediction inside the sampler boundary. Comfy
                # still applies process_latent_out, model cleanup and normal VAE decode.
                return result.args[0]

        model = model.clone()
        model.add_wrapper(WrappersMP.SAMPLER_SAMPLE, sample_pass)
        _active[pass_id] = requested
        try:
            result = super().sample(model=model, **kwargs)
            return {"result": result, "ui": {"finished_steps": completed}}
        finally:
            _active.pop(pass_id, None)


_MIB = 1024 ** 2
# Entries expire with the loader cache. Never retain a model or tensor here.
_budgets = weakref.WeakKeyDictionary()


def decode_mode(estimate, budget, free, reserve):
    available = free - reserve
    if estimate <= available:
        return "standard"
    if budget is None:
        return "measure"
    return "keep" if 0 < budget <= available else "pair"


class GenesectVAEDecode(VAEDecode):
    """Learn a per-VAE, per-shape budget without modifying the cached VAE."""

    @classmethod
    def INPUT_TYPES(cls):
        inputs = super().INPUT_TYPES()
        # A dependency edge keeps the preceding frame's decode after this
        # frame's sampler, without combining either batch or changing its seed.
        inputs["optional"] = {"after": ("IMAGE",)}
        return inputs

    def decode(self, vae, samples, after=None):
        x = samples["samples"]
        dev = vae.device
        if (getattr(dev, "type", None) != "cuda" or x.is_nested or x.ndim != 4 or x.shape[:2] != (1, 4)
                or type(vae.first_stage_model).__name__ != "AutoencoderKL"
                or getattr(args, "max_concurrent_workflows", 1) != 1
                or getattr(args, "cache_none", False) or not hasattr(vae, "prepare_decode")):
            return super().decode(vae, samples)

        budgets = _budgets.setdefault(vae, {})
        key = (dev, vae.vae_dtype, tuple(x.shape))
        budget = budgets.get(key)
        try:
            estimate = vae.memory_used_decode(x.shape, vae.vae_dtype)
            # Some drivers include reclaimable memory in their free count.
            free = min(mm.get_free_memory(dev), mm.get_total_memory(dev) - torch.cuda.memory_allocated(dev))
            reserve = mm.extra_reserved_memory()
            mode = decode_mode(estimate, budget, free, reserve)
        except (AttributeError, RuntimeError):
            return super().decode(vae, samples)

        def result(images, policy):
            return {"result": images, "ui": {"decode_mode": [policy]}}

        if mode in ("standard", "pair"):
            return result(super().decode(vae, samples), mode)
        if mode == "measure":
            # Establish the baseline AFTER ComfyUI has made room for the decoder.
            # Otherwise the sampler weights being offloaded hide the actual peak.
            try:
                vae.prepare_decode(x.shape)
                torch.cuda.reset_peak_memory_stats(dev)
                start = torch.cuda.memory_allocated(dev)
                failures = torch.cuda.memory_stats(dev).get("num_ooms", 0)
            except (AttributeError, RuntimeError):
                budgets[key] = 0
                start = None
            if start is None:
                return result(super().decode(vae, samples), "pair")
            images = super().decode(vae, samples)
            try:
                peak = torch.cuda.max_memory_allocated(dev) - start
                reliable = peak > 0 and torch.cuda.memory_stats(dev).get("num_ooms", 0) == failures
            except (AttributeError, RuntimeError):
                peak, reliable = 0, False
            # Retain the configured reserve in addition to headroom for fragmentation,
            # driver workspaces and the VAE weights themselves.
            budget = int(peak * 1.25) + 512 * _MIB if reliable else 0
            budgets[key] = budget
            logging.info("Genesect VAE %s: peak %.0f MiB, budget %.0f MiB, free %.0f MiB",
                         key[-1], peak / _MIB, budget / _MIB, free / _MIB)
            return result(images, decode_mode(estimate, budget, free, reserve))

        local = copy.copy(vae)
        local.memory_used_decode = lambda shape, dtype: (
            budget if tuple(shape) == key[-1] and dtype == key[1] else vae.memory_used_decode(shape, dtype))

        class RetryFull(Exception):
            pass

        def retry_full(*unused, **kwargs):
            # On OOM ComfyUI has released the failed attempt's tensors. Give its
            # original full-frame path a chance before falling back to tiling.
            budgets[key] = 0
            raise RetryFull

        local.decode_tiled_ = retry_full
        try:
            return result(super().decode(local, samples), "keep")
        except RetryFull:
            logging.warning("Genesect VAE: reverting to ComfyUI memory management")
        return result(super().decode(vae, samples), "pair")


NODE_CLASS_MAPPINGS = {"GenesectKSampler": GenesectKSampler, "GenesectVAEDecode": GenesectVAEDecode}
