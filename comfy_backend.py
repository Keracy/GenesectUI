"""Local ComfyUI image adapter. The editor never manages the server process."""
from pathlib import Path
import http.client
import json
import re
import secrets
import sys
import time
import uuid

try:
    import genesect_profiles as registry
except ModuleNotFoundError:  # standalone scripts from a source checkout
    from desktop import genesect_profiles as registry

APP = Path(__file__).resolve().parent
ROOT = APP / "Backend"
# Legacy projects store a path-dependent ID. Keep that ID stable after moving the files.
ID_FILE = APP / "AI_Models" / "lora-id-map.json"
CHECKPOINT_DIR = APP / "AI_Models" / "checkpoints"
UPSCALER_DIR = APP / "AI_Models" / "upscalers"
UPSCALER_EXTENSIONS = (".safetensors", ".pth", ".pt")
LORA_DIR = APP / "AI_Models" / "LoRA"
WAN_LORA_DIR = APP / "AI_Models" / "Wan22-I2V-14B" / "loras"
HOME = ROOT / "ComfyUI"
PORT = 8188
DEFAULT = "waiIllustriousSDXL_v170.safetensors"
METHODS = {"latent": "Latent · bislerp", "latent-nearest": "Latent · nearest-exact",
           "bicubic": "Bicubic", "lanczos": "Lanczos"}
DEFAULT_SAMPLER = "euler_ancestral"
SCHEDULES = ("normal","simple","sgm_uniform","karras","exponential","ddim_uniform",
             "beta","linear_quadratic","kl_optimal")


def upscale_methods():
    # Keep local choices available while ComfyUI is starting or reconnecting.
    names = set()
    for folder in (UPSCALER_DIR, HOME / "models" / "upscale_models"):
        try:
            for path in folder.rglob("*"):
                if path.suffix.lower() in UPSCALER_EXTENSIONS and path.is_file() and not path.is_symlink():
                    names.add(path.relative_to(folder).as_posix())
        except OSError:
            continue
    return {**METHODS, **{"model:" + name: name for name in sorted(names, key=str.casefold)}}


def upscale_method(value):
    value = (value or "latent").strip()
    if value.lower() in METHODS:
        return value.lower()
    if value.startswith("model:") and value in upscale_methods():
        return value
    raise ValueError(f"Нет апскейлера «{value.removeprefix('model:')}». Проверьте AI_Models/upscalers.")


def settings(d):
    model = d.get("checkpoint") or DEFAULT
    scheduler = d.get("scheduler") or "normal"
    if not isinstance(model,str) or len(model)>512 or scheduler not in SCHEDULES:
        raise ValueError("Проверьте модель и scheduler ComfyUI.")
    sampler = d.get("sampler") or DEFAULT_SAMPLER
    if not isinstance(sampler,str) or not sampler.strip() or len(sampler)>256:
        raise ValueError("Проверьте сэмплер в настройках ComfyUI.")
    result = dict(backend="comfy", checkpoint=model, scheduler=scheduler, sampler=sampler)
    for key in ("architecture", "text_encoder", "vae", "prompt_profile", "variant"):
        if d.get(key):
            if not isinstance(d[key], str) or len(d[key]) > 512:
                raise ValueError("Проверьте параметры модели.")
            result[key] = d[key]
    if "shift" in d:
        result["shift"] = float(d["shift"])
        if not 0 < result["shift"] <= 100:
            raise ValueError("Shift должен быть больше 0 и не больше 100.")
    if d.get("prompt_auto") is not None:
        result["prompt_auto"] = bool(d["prompt_auto"])
    return result


class ConnectionUnavailable(RuntimeError):
    """Transport failure. POSTs must never be resubmitted automatically."""


def api(path, body=None, timeout=8):
    conn = http.client.HTTPConnection("127.0.0.1",PORT,timeout=timeout)
    try:
        conn.request("GET" if body is None else "POST",path,
                     None if body is None else json.dumps(body).encode(),
                     {"Content-Type":"application/json"})
        response = conn.getresponse()
        data = response.read()
        if response.status >= 400:
            try:
                error = json.loads(data)
                detail = error.get("node_errors") or error.get("error",error)
            except (ValueError,AttributeError):
                detail = data.decode("utf8","replace")
            raise RuntimeError(f"ComfyUI · HTTP {response.status}. {str(detail)[:620]}")
        return json.loads(data) if data else {}
    except (OSError,http.client.HTTPException,ValueError) as exc:
        raise ConnectionUnavailable("Нет ответа ComfyUI на 127.0.0.1:8188. Запустите ComfyUI-Backend.cmd и дождитесь готовности.") from exc
    finally:
        conn.close()


def choices(node,field):
    spec = api("/object_info/"+node)[node]["input"]["required"][field]
    # V3 nodes such as UpscaleModelLoader expose ["COMBO", {"options": [...]}].
    options = spec[1].get("options") if spec[0] == "COMBO" and len(spec)>1 else spec[0]
    if not isinstance(options,list):
        raise RuntimeError(f"ComfyUI не вернул список для {node}.")
    return options


def is_video_lora(filename):
    # ComfyUI returns relative names, stripping the root of each configured source.
    path = Path(filename.replace("\\", "/"))
    return (path.parts[0].casefold() == "video"
            or path.name.casefold().startswith("wan2.2_i2v_lightx2v_4steps_lora_")
            or (WAN_LORA_DIR / path).is_file())


REFERENCE_LORA_NAMES = {Path(registry.MOSS_EDIT).name.casefold(),
                        registry.MOSS_FACE_NAME.casefold(),
                        *(Path(item["path"]).name.casefold() for item in registry.KREA_FACE.values())}


def is_reference_lora(filename):
    path = Path(filename.replace("\\", "/"))
    return (path.name.casefold() in REFERENCE_LORA_NAMES or path.name.casefold().startswith("moss_ref_fast_v2_")
            or (CHECKPOINT_DIR.parent / "References" / path).is_file())


def reference_status(filename, size):
    path = CHECKPOINT_DIR.parent / "References" / filename
    if not path.is_file():
        return "missing"
    if path.stat().st_size != size:
        return "invalid"
    return "installed"


def moss_edit_status():
    return reference_status(registry.MOSS_EDIT, registry.MOSS_EDIT_FILE["size"])


def moss_face_status():
    item = registry.MOSS_FACE
    return reference_status(item["path"], item["size"])


def moss_face_adapter(arch, adapter):
    if arch != "moss_image" or adapter != "ref_fast_v2":
        raise ValueError("Для MOSS Ref Fast V2 выберите MOSS-Image.")
    if moss_face_status() != "installed":
        raise ValueError("Проверьте MOSS Ref Fast V2 в разделе «Референсы».")
    node = "GenesectMossRefFast"
    inputs = api("/object_info/" + node).get(node, {}).get("input", {}).get("required", {})
    if not {"adapter", "image", "model", "vae", "strength"} <= inputs.keys():
        raise ValueError("Нет узла MOSS Ref Fast V2. Перезапустите ComfyUI через Genesect.")
    return reference_filename(registry.MOSS_FACE["path"])


def krea_face_status(adapter):
    item = registry.KREA_FACE[adapter]
    return reference_status(item["path"], item["size"])


def krea_face_adapter(arch, adapter):
    if arch != "krea2" or not isinstance(adapter, str) or adapter not in registry.KREA_FACE:
        raise ValueError("Выберите Krea 2 и один из адаптеров лица.")
    if krea_face_status(adapter) != "installed":
        raise ValueError("Проверьте адаптер лица Krea 2 в разделе «Референсы».")
    nodes = ({"Krea2EditModelPatch": "ref_position", "Krea2EditGroundedEncode": "image"}
             if adapter == "identity_v2"
             else {"Krea2OstrisEditModelPatch": "kv_cache", "TextEncodeKrea2OstrisEdit": "image1"})
    for node, field in nodes.items():
        spec = api("/object_info/" + node).get(node, {}).get("input", {})
        if field not in spec.get("required", {}) and field not in spec.get("optional", {}):
            raise ValueError(f"Нет совместимого узла {node}. Перезапустите ComfyUI через Genesect.")
    return reference_filename(registry.KREA_FACE[adapter]["path"])


def moss_edit_adapter(arch):
    if arch != "moss_image":
        raise ValueError("Референсы доступны только для MOSS-Image.")
    if moss_edit_status() != "installed":
        raise ValueError("Проверьте MOSS-Image Edit LoRA в разделе «Референсы».")
    return reference_filename(registry.MOSS_EDIT)


def reference_filename(filename):
    for name in choices("LoraLoaderModelOnly", "lora_name"):
        if name.replace("\\", "/") == filename:
            return name
    raise ValueError("Перезапустите ComfyUI, чтобы подключить папку AI_Models/References.")


def catalog():
    files = choices("LoraLoader","lora_name")
    ids = json.loads(ID_FILE.read_text(encoding="utf-8")) if ID_FILE.is_file() else {}
    by_id = {}
    for filename in files:
        if is_video_lora(filename) or is_reference_lora(filename):
            continue
        by_id.setdefault(Path(filename).stem,[]).append(filename)
    result={}
    for stem,paths in by_id.items():
        for path in paths:
            name=stem if len(paths)==1 else path
            if len(paths)==1:
                name=ids.get(path,name)
            result[name]=path
    return result


def control_kind(name):
    """Only specialize known pose/depth files. Union can drive either input."""
    stem = Path(name).stem.casefold()
    if "union" in stem:
        return None
    if re.search(r"(?:^|[-_ .])(?:open|dw)?pose(?:$|[-_ .])", stem):
        return "openpose"
    if re.search(r"(?:^|[-_ .])depth(?:$|[-_ .])", stem):
        return "depth"
    return None


def control_models(arch="unknown"):
    if arch == "anima":
        try:
            names = choices("ModelPatchLoader", "name")
        except KeyError:
            raise ValueError("Обновите ComfyUI для поддержки Anima LLLite.") from None
    elif not registry.PROFILES[arch]["features"]["control"]:
        return []
    else:
        names = choices("ControlNetLoader", "control_net_name")
    dirs = model_dirs()
    return [name for name in names if adapter_compatible(dirs, "controlnet", name, arch)]


def model_dirs():
    return registry.roots(HOME, CHECKPOINT_DIR.parent)


def describe_model(name, dirs):
    path = registry.locate(dirs["checkpoints"] + dirs["diffusion_models"], name)
    return registry.describe(path, name)


def components(arch, dirs, available):
    result = {}
    for kind, keys in registry.PACKS.get(arch, {}).items():
        if kind == "checkpoint":
            continue
        compatible = result[kind] = []
        folders = dirs[registry.KINDS[kind]]
        priority = [Path(registry.FILES[k]["path"]).name.casefold() for k in keys]
        for name in available[kind]:
            path = registry.locate(folders, name)
            if path and registry.compatible(path, arch, kind):
                compatible.append(name)
            elif not path and Path(name).name.casefold() in priority:
                # A remote/externally configured ComfyUI directory may be inaccessible.
                compatible.append(name)
        compatible.sort(key=lambda name: priority.index(Path(name).name.casefold())
                        if Path(name).name.casefold() in priority else len(priority))
    return result


def component_choices():
    return dict(text_encoder=choices("CLIPLoader","clip_name"), vae=choices("VAELoader","vae_name"))


def info():
    stats = api("/system_stats")
    dirs = model_dirs()
    checkpoints = choices("CheckpointLoaderSimple","ckpt_name")
    diffusion = choices("UNETLoader","unet_name")
    available = component_choices()
    details = {}
    for name in dict.fromkeys(checkpoints + diffusion):
        item = describe_model(name, dirs)
        arch = item["architecture"]
        if name not in checkpoints and arch not in registry.PACKS:
            continue
        item["components"] = components(arch, dirs, available)
        if arch in registry.PACKS and name not in diffusion:
            item["warning"] = "Перезапустите ComfyUI, чтобы подключить папку модели."
        elif arch == "unknown":
            item["warning"] = "Архитектура неизвестна. Будет использован стандартный загрузчик ComfyUI."
        details[name] = item
    sampler = api("/object_info/KSampler")["KSampler"]["input"]["required"]
    return dict(checkpoints=list(details), profiles=details, prompts=registry.PROMPTS, port=PORT, device=stats["devices"][0]["name"],
                schedulers=[s for s in SCHEDULES if s in sampler["scheduler"][0]],
                methods=upscale_methods(),samplers=sampler["sampler_name"][0])


def resolve(data, *, live=False, item=None):
    """Freeze a submission. Recheck the file and ComfyUI choices just before rendering."""
    opts = settings(data)
    name = opts["checkpoint"]
    dirs = model_dirs()
    item = item or describe_model(name, dirs)
    arch = item["architecture"]
    if opts.get("architecture", arch) != arch:
        raise ValueError("Архитектура файла изменилась. Обновите список моделей.")
    spec = registry.PROFILES[arch]
    opts["architecture"] = arch
    opts.pop("variant", None)
    if item["variant"]:
        opts["variant"] = item["variant"]
    opts.setdefault("prompt_profile", item["prompt_profile"])
    if opts["prompt_profile"] not in spec["prompts"]:
        raise ValueError("Профиль промпта не подходит для модели.")
    for key in ("sampler", "scheduler", "shift"):
        if key in item["defaults"] and not data.get(key):
            opts[key] = item["defaults"][key]
    if "shift" not in item["defaults"]:
        opts.pop("shift", None)
    if spec["clip_type"]:
        available = component_choices()
        for key, names in components(arch, dirs, available).items():
            if not names or opts.get(key, names[0]) not in names:
                raise ValueError(f"{item['label']} · выберите {'VAE' if key=='vae' else 'текстовый энкодер'} в настройках модели.")
            opts.setdefault(key, names[0])
    else:
        for key in ("text_encoder", "vae", "shift"):
            opts.pop(key, None)
    if live:
        field = "unet_name" if spec["clip_type"] else "ckpt_name"
        if name not in choices(spec["loader"], field):
            raise ValueError(f"Модель {name} недоступна для {spec['loader']}. Обновите список или перезапустите ComfyUI.")
    return opts


def adapter_compatible(dirs, kind, name, arch):
    if kind == "controlnet" and arch == "anima":
        if not control_kind(name) or not name.lower().endswith(".safetensors"):
            return False
        path = registry.locate(dirs["model_patches"], name)
        if path:
            return registry.compatible(path, arch, "model_patches")
        # A separate ComfyUI installation can report names outside the local roots.
        return Path(name).name.casefold() in (
            Path(registry.FILES[key]["path"]).name for key in ("animaLLLitePose", "animaLLLiteDepth")
        )
    if arch == "unknown":
        return True
    if kind == "controlnet" and not registry.PROFILES[arch]["features"]["control"]:
        return False
    path = registry.locate(dirs[kind], name)
    detected = registry.inspect(path)[0] if path else "unknown"
    if detected == "unknown":
        base = registry.provenance(path)[0] if path else ""
        detected = registry.family(base) or registry.family(Path(name).stem)
        if detected in ("legacy", "pony"):
            detected = "sdxl"
    return detected == arch if detected else arch not in registry.PACKS


def adapter_filename(name, adapters):
    filename=adapters.get(name)
    if filename is None:
        matches=[file for file in adapters.values() if Path(file).stem==name]
        if len(matches)==1:
            filename=matches[0]
    if filename is None and name in adapters.values():
        filename=name
    if filename is None:
        raise ValueError(f"В ComfyUI нет LoRA «{name}». Проверьте папку и выбор адаптеров.")
    return filename


def check_adapter(dirs, kind, name, arch):
    if not adapter_compatible(dirs, kind, name, arch):
        raise ValueError(f"Проверьте совместимость {name} с {registry.PROFILES[arch]['label']}.")


def connect():
    # Optional live steps. History polling alone also handles cached graphs.
    try:
        if str(ROOT/"client") not in sys.path:
            sys.path.append(str(ROOT/"client"))
        import websocket
        ident = secrets.token_hex(16)
        ws = websocket.create_connection(f"ws://127.0.0.1:{PORT}/ws?clientId={ident}",
                                          timeout=2,suppress_origin=True,http_no_proxy=["127.0.0.1"])
        ws.settimeout(.35)
        return ident,ws
    except Exception:
        return secrets.token_hex(16),None


def preview_packet(packet, job):
    """ComfyUI sends a big-endian event and either a format id or JSON metadata."""
    if not 8 < len(packet) <= 4 * 1024 * 1024:
        return None
    event = int.from_bytes(packet[:4], "big")
    field = int.from_bytes(packet[4:8], "big")
    if event == 1 and field in (1, 2):
        image = packet[8:]
    elif event == 4 and 0 < field <= min(65536, len(packet)-8):
        try:
            meta = json.loads(packet[8:8+field])
        except (ValueError, RecursionError):
            return None
        if not isinstance(meta, dict) or meta.get("prompt_id") != job:
            return None
        image = packet[8+field:]
    else:
        return None
    if image.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", image
    if image.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", image
    return None


class RenderCancelled(Exception):
    """The owner cancelled this frame, including any remaining passes."""


def check_cancel(progress, job=None):
    event = progress.get("cancel_event")
    if event is None or not event.is_set():
        return
    if job is not None:
        # ComfyUI handles both a pending and a running prompt atomically by ID.
        # A global /interrupt could hit the next job or a different client.
        try:
            api(f"/api/jobs/{job}/cancel", {}, timeout=5)
        except RuntimeError as exc:
            raise RuntimeError("Серия отменена. ComfyUI не подтвердил остановку текущего кадра.") from exc
    raise RenderCancelled()


def release_cache(prompt_id):
    """Only the bundled extension can verify ownership before freeing memory."""
    try:
        api("/genesect/release", {"prompt_id": prompt_id}, timeout=3)
    except RuntimeError as exc:
        # Older and external engines manage their own cache.
        if "HTTP 404" not in str(exc):
            print(f"Не удалось освободить кэш ComfyUI: {exc}", file=sys.stderr)


def wait_result(job,ws,progress,*,finished_on_disk=None,unconfirmed=False):
    # A busy local backend can miss individual polls for minutes during heavy I/O.
    # Retry only the idempotent read. Real execution failures still end the job.
    progress["prompt_id"] = job
    offline_since=None
    delay=1.0
    start = check = time.monotonic()
    sampling = None
    receive_preview = False
    while time.monotonic()-start < 3600:
        check_cancel(progress, job)
        if ws is None:
            time.sleep(.35)
        else:
            try:
                text = ws.recv()
                if not text:
                    ws=None
                elif isinstance(text, bytes) and receive_preview:
                    packet = preview_packet(text, job)
                    if packet:
                        # The UI only needs the newest revision. Never retain a list of steps.
                        progress["preview"] = (secrets.token_hex(16), *packet)
                elif isinstance(text,str):
                    event = json.loads(text)
                    data=event.get("data",{})
                    if event["type"] in ("progress", "executing", "execution_start", "execution_success"):
                        receive_preview = False
                    if data.get("prompt_id")==job:
                        if event["type"]=="progress":
                            node=data.get("node")
                            step,total=data["value"],data["max"]
                            if progress.get("preview_enabled"):
                                receive_preview = node in ("sample", "refine")
                                if not receive_preview:
                                    continue
                                now = time.monotonic()
                                if not sampling or sampling[0] != node or step <= sampling[1]:
                                    sampling = (node, step, now)
                                    progress.pop("eta_seconds", None)
                                    progress.pop("preview", None)
                                else:
                                    progress["eta_seconds"] = (total-step)*(now-sampling[2])/(step-sampling[1])
                            if node in ("wan14_high","wan14_low") and total==2:
                                step+=2 if node=="wan14_low" else 0
                                total=4
                            progress.update(active=True,step=step,total_steps=total,
                                            pass_id=progress.get("passes", {}).get(node) if 0 < step < total else None,
                                            phase="ComfyUI · Upscale" if node=="refine" else "ComfyUI")
                        elif event["type"]=="executing":
                            progress.pop("pass_id", None)
                        elif event["type"] in ("execution_success","execution_error","execution_interrupted"):
                            progress.pop("pass_id", None)
                            check=0
            except Exception as exc:
                if not isinstance(exc, TimeoutError) and type(exc).__name__!="WebSocketTimeoutException":
                    ws=None
        if time.monotonic()<check:
            continue
        check=time.monotonic()+(.7 if ws is not None else .3)
        try:
            record=api("/history/"+job).get(job)
            if not record and finished_on_disk and finished_on_disk():
                return {}
            if not record and unconfirmed:
                # The POST timed out. Look up our preassigned UUID, never enqueue again.
                try:
                    api("/api/jobs/"+job)
                except ConnectionUnavailable:
                    raise
                except RuntimeError as err:
                    if "HTTP 404" not in str(err):
                        raise
                    if time.monotonic()-start > 180:
                        raise ConnectionUnavailable("Отправка задачи не подтверждена. Проверьте очередь и видеотеку перед новым запуском.") from err
                    check=time.monotonic()+3
                    continue
                unconfirmed=False
            offline_since=None
            delay=1.0
            progress.pop("reconnecting",None)
        except ConnectionUnavailable as exc:
            if finished_on_disk and finished_on_disk():
                return {}
            now=time.monotonic()
            if offline_since is None:
                offline_since=now
            progress["reconnecting"]=True
            if now-offline_since>=180 or (unconfirmed and now-start>=180):
                raise ConnectionUnavailable("ComfyUI не отвечает более 3 минут. Задача ещё может завершиться. Проверьте очередь перед повторным запуском.") from exc
            check=now+delay
            delay=min(5.0,delay*2)
            continue
        if record:
            status=record.get("status",{})
            if status.get("status_str")=="error" or not status.get("completed"):
                for kind,data in reversed(status.get("messages",[])):
                    if kind=="execution_error":
                        raise RuntimeError("ComfyUI · "+str(data.get("node_type",""))+" · "+str(data.get("exception_message",""))[:650])
                raise RuntimeError("ComfyUI прервал генерацию.")
            return record["outputs"]
    raise RuntimeError("ComfyUI не завершил запрос за час. Проверьте очередь сервера.")


REFERENCE_ROLES = {
    "source": "the original image to edit, preserving everything not explicitly changed",
    "identity": "the person's identity, facial features and hair",
    "outfit": "clothing and accessories only",
    "pose": "body pose and gesture only",
    "background": "the background and setting only",
    "style": "visual style, color palette and lighting only",
    "object": "the object's shape, colors and details",
}


def reference_images(options):
    refs = options.get("krea_face") or options.get("moss_face") or options.get("moss_edit")
    return refs["images"] if refs else []


def krea_face_graph(add, token, p, model, clip, vae):
    """Keep the portrait separate from the sampled latent so the prompt controls the scene."""
    face = p["krea_face"]
    identity = face["adapter"] == "identity_v2"
    image = add("ref0", "LoadImage", image=f"{token}_ref0.png")
    image = add("refSize0", "ImageScaleToTotalPixels", image=image, resolution_steps=16,
                upscale_method="lanczos" if identity else "area",
                megapixels=1. if identity else (384 / 1024) ** 2)

    def encode(name, prompt):
        if identity:
            return add(name, "Krea2EditGroundedEncode", clip=clip, image=image,
                       prompt=prompt, grounding_px=768)
        encoded = add(name + "Encode", "TextEncodeKrea2OstrisEdit", clip=clip,
                      image1=image, vae=vae, prompt=prompt)
        return add(name, "FluxKontextMultiReferenceLatentMethod", conditioning=encoded,
                   reference_latents_method="index_timestep_zero")

    positive = encode("pos", p["prompt"])
    negative = encode("neg", p.get("negative_prompt", "") if p["guidance"] != 1 else "")
    if identity:
        # Fit the source to each pass before sampling, without pinning its pose to the output.
        source = add("refLatent", "VAEEncode", pixels=image, vae=vae)
        def patch(node, latent):
            return add(node + "Face", "Krea2EditModelPatch", model=model, source_latent=source,
                       source_image=image, vae=vae, target_latent=latent, fit_mode="fit",
                       ref_position="beside (right of target)", ref_boost=face["ref_boost"])
    else:
        # ReID was trained with isolated reference attention. Cache keys and values at t=0.
        patched = add("reid", "Krea2OstrisEditModelPatch", model=model, kv_cache=True)
        def patch(node, latent):
            return patched
    return positive, negative, patch


def memory_node(arch):
    # Ask the running ComfyUI. The desktop and the worker can use different GPUs.
    rocm = {"krea2": "GenesectKreaAMD", "moss_image": "GenesectMossConditioning"}.get(arch)
    if not rocm:
        return None
    try:
        if rocm in api(f"/object_info/{rocm}", timeout=2):
            return rocm
        cuda = "GenesectCudaConditioning"
        spec = api(f"/object_info/{cuda}", timeout=2).get(cuda, {})
        required = spec.get("input", {}).get("required", {})
        if (required.keys() == {"model", "clip", "latent", "positive", "negative"}
                and spec.get("output") == ["CONDITIONING", "CONDITIONING"]):
            return cuda
    except RuntimeError:
        pass  # An external or older ComfyUI can run the standard graph.
    return None


def build(p, token, source, adapters, *, optimize=False):
    w,h=map(int,p["size"].split("x"))
    graph={}
    def add(node_id,kind,**inputs):
        graph[node_id]=dict(class_type=kind,inputs=inputs)
        return [node_id,0]
    item = describe_model(p["checkpoint"], model_dirs())
    p = {**item["defaults"], **p, **resolve(p, live=True, item=item)}
    ckpt, arch = p["checkpoint"], p["architecture"]
    profile = registry.PROFILES[arch]
    dirs = model_dirs()
    spec = p.get("upscale") or p.get("hires")
    edit = p.get("moss_edit")
    face = p.get("krea_face")
    portrait = p.get("moss_face")
    if portrait and (face or edit):
        raise ValueError("Выберите только один режим референсов.")
    if portrait:
        portrait_file = moss_face_adapter(arch, portrait["adapter"])
    edit_lora = moss_edit_adapter(arch) if edit else None
    if face:
        edit_lora = krea_face_adapter(arch, face["adapter"])
    width, height = registry.output_size(arch, w, h, spec)
    if p.get("controls") and not profile["features"]["control"]:
        raise ValueError(f"Обычный ControlNet SDXL / SD 1.5 несовместим с {profile['label']}.")
    for control in p.get("controls", []):
        if arch == "anima":
            kind = control_kind(control["model"])
            if not kind or kind != control.get("kind"):
                raise ValueError("Выберите модель ControlNet LLLite для соответствующей карты Anima.")
        check_adapter(dirs, "controlnet", control["model"], arch)
    memory = memory_node(arch) if optimize else None
    amd_krea = memory == "GenesectKreaAMD"
    if profile["clip_type"]:
        model=add("base",profile["loader"],unet_name=ckpt,weight_dtype="default")
        if amd_krea:
            model = add("amd", "GenesectKreaAMD", model=model)
        # Image-conditioned adapters need the encoder itself for vision tokens.
        if not amd_krea or face:
            clip=add("encoder","CLIPLoader",clip_name=p["text_encoder"],type=profile["clip_type"])
        vae=add("vae","VAELoader",vae_name=p["vae"])
        if "shift" in profile["defaults"] and p["shift"] != profile["defaults"]["shift"]:
            model=add("shift","ModelSamplingAuraFlow",model=model,shift=p["shift"])
        if edit_lora:
            model=add("editLora","LoraLoaderModelOnly",model=model,lora_name=edit_lora,
                      strength_model=(face or edit)["weight"])
        if profile["slg"]:
            model=add("slg","SkipLayerGuidanceDiTSimple",model=model,double_layers="",
                      single_layers=profile["slg"],start_percent=0.,end_percent=1. if edit else .5)
    else:
        model=add("base",profile["loader"],ckpt_name=ckpt)
        clip,vae=["base",1],["base",2]
    for index,item in enumerate(p.get("loras",[])):
        name,weight=item["id"],float(item["weight"])
        if not weight:
            continue
        filename = adapter_filename(name, adapters)
        node="lora"+str(index)
        check_adapter(dirs, "loras", filename, arch)
        if profile["features"]["lora"] == "model":
            model=add(node,"LoraLoaderModelOnly",model=model,lora_name=filename,strength_model=weight)
            continue
        model=add(node,"LoraLoader",model=model,clip=clip,lora_name=filename,
                  strength_model=weight,strength_clip=weight)
        clip=[node,1]
    if portrait:
        image = add("ref0", "LoadImage", image=f"{token}_ref0.png")
        model = add("mossFace", "GenesectMossRefFast", model=model, vae=vae, image=image,
                    adapter=portrait_file, strength=portrait["weight"])
    if face:
        positive, negative, patch_face = krea_face_graph(add, token, p, model, clip, vae)
    elif edit:
        # ComfyUI's Autogrow sockets are flattened in the API graph.
        conditioning = dict(clip=clip, vae=vae, edit_format="Moss-Image-Edit", image_strength=1.)
        instructions = []
        for i, ref in enumerate(edit["images"]):
            image = add(f"ref{i}", "LoadImage", image=f"{token}_ref{i}.png")
            conditioning[f"images.image_{i}"] = add(f"refSize{i}", "ImageScaleToTotalPixels", image=image,
                                                    upscale_method="lanczos", megapixels=1., resolution_steps=16)
            if len(edit["images"]) > 1 or ref["role"] != "source":
                instructions.append(f"Use image {i+1} as a reference for {REFERENCE_ROLES[ref['role']]}.")
        positive = add("pos", "TextEncodeMOSSImageEdit", prompt="\n".join([*instructions, p["prompt"]]), **conditioning)
        negative = add("neg", "TextEncodeMOSSImageEdit", prompt=p.get("negative_prompt",""), **conditioning)
    else:
        zero = arch == "krea2" and (p["guidance"] == 1 or not p.get("negative_prompt"))
        if amd_krea:
            prompts = {} if zero else {"negative": p["negative_prompt"]}
            positive = add("pos", "GenesectKreaText", clip_name=p["text_encoder"], text=p["prompt"], **prompts)
        else:
            positive = add("pos", "CLIPTextEncode", clip=clip, text=p["prompt"])
        if zero:
            negative = add("neg", "ConditioningZeroOut", conditioning=positive)
        elif amd_krea:
            negative = ["pos", 1]
        else:
            negative = add("neg", "CLIPTextEncode", clip=clip, text=p.get("negative_prompt", ""))
    if memory == "GenesectMossConditioning":
        positive = add("mossText", "GenesectMossConditioning", clip=clip, positive=positive, negative=negative)
        negative = ["mossText", 1]
    loaded_controls = {}
    def sample(node,latent,steps,denoise):
        pos,neg = positive,negative
        stage_model = patch_face(node, latent) if face else model
        if memory == "GenesectCudaConditioning":
            # Use this pass's actual model and latent size, including references and hires.
            pos = add(node + "Cuda", memory, model=stage_model, clip=clip, latent=latent,
                      positive=pos, negative=neg)
            neg = [pos[0], 1]
        stage = "first" if node=="sample" else "hires"
        for i,control in enumerate(p.get("controls",[])):
            if not control[stage]:
                continue
            name = control["model"]
            if name not in loaded_controls:
                loader = "control"+str(i)
                loaded_controls[name] = (add(loader, "ModelPatchLoader", name=name) if arch == "anima"
                                         else add(loader, "ControlNetLoader", control_net_name=name))
            net = loaded_controls[name]
            image = add("map"+str(i),"LoadImage",image=f"{token}_map{i}.png")
            apply = node+"Control"+str(i)
            settings = dict(image=image, strength=control["strength"],
                            start_percent=control["start"]/100, end_percent=control["end"]/100)
            if arch == "anima":
                stage_model = add(apply, "AnimaLLLiteApply", model=stage_model, model_patch=net, **settings)
                continue
            if "union" in name.lower():
                net = add("union"+str(i),"SetUnionControlNetType",control_net=net,type=control["kind"])
            pos = add(apply,"ControlNetApplyAdvanced",positive=pos,negative=neg,control_net=net,vae=vae,**settings)
            neg = [apply,1]
        return add(node,"KSampler",model=stage_model,positive=pos,negative=neg,
                   seed=p["seed"],steps=steps,cfg=p["guidance"],
                   sampler_name=p["sampler"],scheduler=p["scheduler"],
                   latent_image=latent,denoise=denoise)
    retouch = p.get("retouch")
    if retouch and not spec:
        pixels = add("input", "LoadImage", image=source)
        latent = add("encode", "VAEEncode", pixels=pixels, vae=vae)
        if retouch["tool"] in ("inpaint", "outpaint"):
            mask = add("mask", "LoadImageMask", image=token+"_mask.png", channel="red")
            latent = add("masked", "SetLatentNoiseMask", samples=latent, mask=mask)
        latent = sample("sample", latent, p["steps"], retouch["strength"])
    elif source is None:
        empty = "EmptySD3LatentImage" if face and face["adapter"] == "identity_v2" else profile["latent"]
        latent=sample("sample",add("empty",empty,width=w,height=h,batch_size=1),p["steps"],1.)
    elif source.endswith(".latent"):
        latent=add("input","LoadLatent",latent=source)
    else:
        latent=None
    if spec:
        method=upscale_method(spec.get("upscaler"))
        if latent is None:
            pixels=add("input","LoadImage",image=source)
        if method.startswith("latent"):
            if latent is None:
                latent=add("encode","VAEEncode",pixels=pixels,vae=vae)
            # ComfyUI LatentUpscale always divides its width and height by eight.
            divisor = profile["compression"] // 8
            latent=add("scale","LatentUpscale",samples=latent,upscale_method="bislerp" if method=="latent" else "nearest-exact",
                       width=width//divisor,height=height//divisor,crop="disabled")
        else:
            if latent is not None:
                pixels=add("decodeBase","VAEDecode",samples=latent,vae=vae)
            neural = method.startswith("model:")
            if neural:
                name = method.removeprefix("model:")
                available = choices("UpscaleModelLoader", "model_name")
                filename = next((f for f in available if f.replace("\\", "/") == name), None)
                if filename is None:
                    raise ValueError(f"ComfyUI не видит «{name}». Перезапустите ComfyUI для подключения AI_Models/upscalers.")
                loader = add("upscaler", "UpscaleModelLoader", model_name=filename)
                pixels = add("enlarge", "ImageUpscaleWithModel", upscale_model=loader, image=pixels)
                # The network has a fixed scale. Keep the requested output size and 2048 px limit.
                method = "lanczos"
            pixels=add("scale","ImageScale",image=pixels,upscale_method=method,width=width,height=height,crop="disabled")
            if (neural or retouch) and spec["denoise"] == 0:
                add("image","SaveImage",images=pixels,filename_prefix=token)
                return graph,(width,height)
            latent=add("encode","VAEEncode",pixels=pixels,vae=vae)
        if spec["denoise"]>0:
            latent=sample("refine",latent,spec.get("steps",15),spec["denoise"])
        w,h=width,height
    elif not retouch:
        add("latent","SaveLatent",samples=latent,filename_prefix=token)
    pixels=add("decode","VAEDecode",samples=latent,vae=vae)
    add("image","SaveImage",images=pixels,filename_prefix=token)
    return graph,(w,h)


def enable_early_finish(graph):
    """Keep regular KSampler graphs compatible with externally started ComfyUI."""
    nodes = [name for name in ("sample", "refine") if name in graph]
    if not nodes:
        return {}
    try:
        if "GenesectKSampler" not in api("/object_info/GenesectKSampler", timeout=2):
            return {}
    except RuntimeError:
        return {}
    passes = {name: secrets.token_hex(16) for name in nodes}
    for name, key in passes.items():
        graph[name]["class_type"] = "GenesectKSampler"
        graph[name]["inputs"]["pass_id"] = key
    return passes


def decode_graph(p, token, filename):
    """Decode a deferred SD frame with the same loader and unmodified latent."""
    w, h = map(int, p["size"].split("x"))
    return {
        "base": dict(class_type="CheckpointLoaderSimple", inputs=dict(ckpt_name=p["checkpoint"])),
        "input": dict(class_type="LoadLatent", inputs=dict(latent=filename)),
        "decode": dict(class_type="VAEDecode", inputs=dict(samples=["input", 0], vae=["base", 2])),
        "image": dict(class_type="SaveImage", inputs=dict(images=["decode", 0], filename_prefix=token)),
    }, (w, h)


def enable_adaptive_decode(graph):
    if "decode" not in graph or graph.get("base", {}).get("class_type") != "CheckpointLoaderSimple":
        return
    try:
        if "GenesectVAEDecode" in api("/object_info/GenesectVAEDecode", timeout=2):
            graph["decode"]["class_type"] = "GenesectVAEDecode"
    except RuntimeError:
        pass  # External ComfyUI without the bundled extension.


def render(p, progress, *, original=None, saved=None, latent_only=False, decode_only=False, previous=None):
    """Use one independent graph per pass. Only consume files with our random prefix."""
    check_cancel(progress)
    token="pr"+secrets.token_hex(16)
    spec=p.get("upscale") or p.get("hires") or {}
    if (latent_only and (spec or decode_only or original is not None or saved is not None)
            or decode_only and (spec or not saved)):
        raise ValueError("Неверный режим обработки латента.")
    latent_mode=(spec.get("upscaler") or "latent").strip().lower().startswith("latent")
    source=None
    ws=job=None
    inputs=[]
    try:
        if p.get("_edit_mask"):
            path = HOME/"input"/(token+"_mask.png")
            with path.open("xb") as file:
                inputs.append(path)
                file.write(p["_edit_mask"])
        for i, ref in enumerate(reference_images(p)):
            path = HOME/"input"/f"{token}_ref{i}.png"
            with path.open("xb") as file:
                inputs.append(path)
                file.write(p["_references"][ref["source"]])
        for i,control in enumerate(p.get("controls",[])):
            if not ((original is None and control["first"]) or
                    (spec.get("denoise",0)>0 and control["hires"])):
                continue
            path=HOME/"input"/f"{token}_map{i}.png"
            with path.open("xb") as file:
                inputs.append(path)
                file.write(p["_maps"][control["map"]])
        if original is not None or saved is not None:
            use_latent=latent_mode and saved is not None
            source=HOME/"input"/(token+(".latent" if use_latent else ".png"))
            with source.open("xb") as file:
                file.write(saved if use_latent else original)
        if decode_only:
            graph,dimensions=decode_graph(p,token,source.name)
        else:
            graph, dimensions = build(p, token, source.name if source else None,
                                      catalog() if p.get("loras") else {}, optimize=True)
        if latent_only:
            # SaveLatent is itself an output node. Skip both VAE and PNG encoding.
            del graph["decode"], graph["image"]
        else:
            enable_adaptive_decode(graph)
        if previous is not None and graph["decode"]["class_type"] == "GenesectVAEDecode":
            # Keep CLIP and LoRA nodes in the current graph's cache. An extra
            # decode-only graph between pairs would invalidate them.
            path = HOME/"input"/(token+"_previous.latent")
            with path.open("xb") as file:
                inputs.append(path)
                file.write(previous)
            graph["previous"] = dict(class_type="LoadLatent", inputs=dict(latent=path.name))
            graph["previousDecode"] = dict(class_type="GenesectVAEDecode", inputs=dict(
                samples=["previous", 0], vae=graph["decode"]["inputs"]["vae"], after=["decode", 0]))
            graph["previousImage"] = dict(class_type="SaveImage", inputs=dict(
                images=["previousDecode", 0], filename_prefix=token))
        ident,ws=connect()
        preview = progress.get("preview_enabled", False)
        # The series can be cancelled concurrently, even between two passes.
        for field in ("preview", "eta_seconds", "reconnecting", "pass_id", "passes", "finishing"):
            progress.pop(field, None)
        progress.update(active=True,phase="decode" if decode_only else "ComfyUI",
                        step=0,total_steps=0,preview_enabled=preview)
        request = dict(prompt=graph,client_id=ident,prompt_id=str(uuid.uuid4()))
        if preview and ws is not None:
            request["extra_data"] = {"preview_method":"latent2rgb"}
            progress["passes"] = enable_early_finish(graph)
        check_cancel(progress)
        try:
            job=api("/prompt",request,timeout=30)["prompt_id"]
        except ConnectionUnavailable:
            # The server may have accepted the graph before the response was lost.
            progress["prompt_id"] = request["prompt_id"]
            check_cancel(progress, request["prompt_id"])
            raise
        outputs=wait_result(job,ws,progress)
        for name in progress.get("passes", {}):
            completed = outputs.get(name, {}).get("finished_steps")
            if completed and type(completed[0]) is int:
                progress.setdefault("finished_steps", {})[name] = completed[0]
        def read(node,field,ext):
            item=outputs[node][field][0]
            filename=item["filename"]
            if item.get("type")!="output" or item.get("subfolder") or not re.fullmatch(token+r"_\d+_\."+ext,filename):
                raise ValueError("Неожиданный файл результата ComfyUI.")
            path=HOME/"output"/filename
            if path.is_symlink() or not path.is_file():
                raise RuntimeError("Проверьте папку вывода локальной установки ComfyUI.")
            return path.read_bytes()
        if latent_only:
            return None,read("latent","latents","latent")
        progress["decode_info"] = outputs.get("decode", {}).get("decode_mode", ["standard"])[0]
        def image(node):
            png=read(node,"images","png")
            if not png.startswith(b"\x89PNG\r\n\x1a\n") or tuple(int.from_bytes(png[i:i+4],"big") for i in (16,20))!=dimensions:
                raise RuntimeError("ComfyUI вернул неверный размер или формат кадра.")
            return png
        png=image("image")
        if "previousImage" in graph:
            progress["previous_png"] = image("previousImage")
        latent=read("latent","latents","latent") if not spec and not decode_only and not p.get("retouch") else None
        return png,latent
    finally:
        progress.pop("pass_id", None)
        if ws is not None:
            try: ws.close(timeout=.2)
            except Exception: pass
        if source is not None:
            source.unlink(missing_ok=True)
        for path in inputs:
            path.unlink(missing_ok=True)
        for path in (HOME/"output").glob(token+"_*"):
            if re.fullmatch(token+r"_\d+_\.(png|latent)",path.name):
                path.unlink(missing_ok=True)
        if job:
            try: api("/history",{"delete":[job]},timeout=2)
            except Exception: pass
