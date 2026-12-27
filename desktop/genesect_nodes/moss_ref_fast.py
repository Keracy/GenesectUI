"""Single-portrait MOSS Ref Fast V2 for Genesect, using ComfyUI's native MOSS blocks.

Weight format: https://huggingface.co/dawn6666/ComfyUI-MOSS-Ref-Fast
Only the dual-stream V2 weights are needed. No third-party Python is downloaded.
"""
from contextlib import ExitStack, contextmanager
import json
import math

import folder_paths
from comfy.patcher_extension import WrappersMP
import comfy.utils
from safetensors import safe_open
import torch
from torch.nn.functional import linear


def _portrait(image):
    # Cap the area at 0.5 MP, preserving the aspect ratio up to the 16-pixel grid.
    rgb = image[:1, :, :, :3].movedim(-1, 1)
    h, w = rgb.shape[-2:]
    scale = min(1., math.sqrt(524288 / (w * h)))
    size = [max(16, int(side * scale) // 16 * 16) for side in (w, h)]
    if size != [w, h]:
        rgb = comfy.utils.common_upscale(rgb, *size, "lanczos", "center")
    return rgb.movedim(1, -1)


def _projection(pairs, tokens, scale):
    # Fused QKV has three different low-rank updates. Never merge them into
    # the checkpoint, which may have INT8 weights or other active style LoRAs.
    def update(module, args, output):
        x = args[0][:, :tokens]
        for part, (a, b) in zip(output[:, :tokens].chunk(len(pairs), -1), pairs):
            part.add_(linear(linear(x, a), b), alpha=scale)
    return update


@contextmanager
def _projections(dm, weights, tokens, scale, *, reading):
    # Module hooks live only during this forward, even on cancellation or OOM.
    with ExitStack() as stack:
        if reading:
            role = weights["role"]
            stack.enter_context(dm.time_embedding.register_forward_hook(lambda m, args, y: y + role))
        for i, block in enumerate(dm.layers):
            for name, proj in block.proj.items():
                if not reading and name.startswith("ffn_"):
                    continue
                if name == "ffn_down":
                    # The fused SiTU path bypasses Linear.forward and its hooks.
                    # Only the one-off reference pass has an FFN delta.
                    if "comfy_force_forward" in vars(proj):
                        stack.callback(setattr, proj, "comfy_force_forward", proj.comfy_force_forward)
                    else:
                        stack.callback(delattr, proj, "comfy_force_forward")
                    proj.comfy_force_forward = True
                keys = "qkv" if name == "qkv" else (name,)
                pairs = [(weights[f"{i}.{key}.A"], weights[f"{i}.{key}.B"]) for key in keys]
                stack.enter_context(proj.register_forward_hook(_projection(pairs, tokens, scale)))
        yield


def _position(kv, bias, axes, text_length, row_shift):
    """Translate the reference keys on the text and height axes of split-half RoPE."""
    heads = bias.shape[1]
    key = kv[:, :, 0].unflatten(-1, (heads, 2, sum(axes) // 2))
    r, f, h, _ = key.split([d // 2 for d in axes], dim=-1)
    r.add_(bias.to(kv).unflatten(-1, (2, -1))[None, :, None])
    for axis, offset in ((f, text_length), (h, row_shift)):
        n = axis.shape[-1]
        angle = offset * 10000 ** (-torch.arange(n, dtype=torch.float64, device="cpu") / n)
        c, s = angle.cos().to(kv.device, torch.float32), angle.sin().to(kv.device, torch.float32)
        # Bound peak VRAM use for large portraits.
        for layer in axis.unbind(1):
            a, b = layer.float().unbind(-2)
            layer.copy_(torch.stack((a * c - b * s, a * s + b * c), dim=-2))


class Portrait:
    def __init__(self, path, latent, strength):
        self.path = path
        self.latent = latent.detach().cpu()
        self.strength = strength
        self.cache = None

    def sample(self, executor, *args, **kwargs):
        try:
            return executor(*args, **kwargs)
        finally:
            # Comfy may cache the patched model between prompts. Do not retain
            # its portrait K/V or accelerator weights after this sampler exits.
            self.cache = None

    def prepare(self, dm, x, text_length):
        ref = self.latent.to(x)
        with safe_open(self.path, framework="pt") as f:
            meta = json.loads((f.metadata() or {}).get("moss_ref_adapter", "{}"))
            if meta.get("format") != "moss-asym-dual/1" or meta.get("layers") != len(dm.layers):
                raise ValueError("Для MOSS Ref Fast V2 нужны веса moss-asym-dual/1.")
            scale = meta["alpha"] / meta["rank"]

            def stream(prefix):
                return {k.removeprefix(prefix): f.get_tensor(k).to(x) for k in f.keys() if k.startswith(prefix)}

            read = stream("ref.layers.")
            read["role"] = f.get_tensor("role").to(x)
            with _projections(dm, read, None, scale, reading=True):
                kv = dm.preprocess_refs([ref], {})
            del read
            gap = (x.shape[-2] + ref.shape[-2]) / 2 + meta["h_gap"]
            bias = f.get_tensor("r_kbias").float() * self.strength
            _position(kv, bias, dm.rope_axes_dim, text_length, gap)
            return kv, stream("tgt.layers."), scale * self.strength

    def forward(self, executor, x, timestep, context, transformer_options, **kwargs):
        branches = transformer_options.get("cond_or_uncond") or [0]
        if 0 not in branches:
            return executor(x, timestep, context, transformer_options, **kwargs)
        if any(branches):
            # Comfy can concatenate CFG branches. The negative must see the
            # unmodified base model and no portrait keys (V2 fidelity 1).
            outputs = []
            batch = x.shape[0] // len(branches)
            for i, branch in enumerate(branches):
                def select(t):
                    return t[i * batch:(i + 1) * batch] if torch.is_tensor(t) and t.ndim and t.shape[0] == len(x) else t
                options = dict(transformer_options, cond_or_uncond=[branch])
                if "uuids" in options:
                    options["uuids"] = options["uuids"][i:i + 1]
                outputs.append(self.forward(executor, select(x), select(timestep), select(context),
                                            options, **{k: select(v) for k, v in kwargs.items()}))
            return torch.cat(outputs)

        dm = executor.class_obj
        key = (x.device, x.dtype, x.shape[-2], context.shape[1])
        if self.cache is None or self.cache[0] != key:
            self.cache = (key, self.prepare(dm, x, context.shape[1]))
        kv, draw, strength = self.cache[1]
        # The shifted keys already use the target's coordinate system. Keep
        # the native text origin and restrict the target deltas to image tokens.
        kwargs.update(ref_kv=kv, ref_latents_method="index_timestep_zero_text_start")
        with _projections(dm, draw, x.shape[-2] * x.shape[-1], strength, reading=False):
            return executor(x, timestep, context, transformer_options, **kwargs)


class GenesectMossRefFast:
    @classmethod
    def INPUT_TYPES(cls):
        adapters = [name for name in folder_paths.get_filename_list("loras")
                    if "moss_ref_fast_v2_" in name.lower()]
        return {"required": {
            "model": ("MODEL",), "vae": ("VAE",), "image": ("IMAGE",), "adapter": (adapters,),
            "strength": ("FLOAT", {"default": 1., "min": 0.05, "max": 2., "step": 0.05}),
        }}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "apply"
    CATEGORY = "Genesect"

    def apply(self, model, vae, image, adapter, strength):
        path = folder_paths.get_full_path_or_raise("loras", adapter)
        raw = vae.encode(_portrait(image))
        latent = model.get_model_object("process_latent_in")(raw)
        portrait = Portrait(path, latent, strength)
        patched = model.clone()
        patched.add_wrapper(WrappersMP.SAMPLER_SAMPLE, portrait.sample)
        patched.add_wrapper(WrappersMP.DIFFUSION_MODEL, portrait.forward)
        return (patched,)


NODE_CLASS_MAPPINGS = {"GenesectMossRefFast": GenesectMossRefFast}
NODE_DISPLAY_NAME_MAPPINGS = {"GenesectMossRefFast": "MOSS Ref Fast V2 · Genesect"}
