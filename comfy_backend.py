"""Local ComfyUI SDXL adapter. The editor never manages the server process."""
from pathlib import Path
import http.client
import json
import re
import secrets
import sys
import time
import uuid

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
ANIMA = ("anima-turbo-v1.2b.safetensors", "anima-base-v1.0.safetensors")
ANIMA_CLIP = "qwen_3_06b_base.safetensors"
ANIMA_VAE = "qwen_image_vae.safetensors"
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
    return dict(backend="comfy",checkpoint=model,scheduler=scheduler,sampler=sampler)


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


def catalog():
    files = choices("LoraLoader","lora_name")
    ids = json.loads(ID_FILE.read_text(encoding="utf-8")) if ID_FILE.is_file() else {}
    by_id = {}
    for filename in files:
        if is_video_lora(filename):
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


def control_models():
    return choices("ControlNetLoader","control_net_name")


def anima_models():
    available = choices("UNETLoader", "unet_name")
    models = [name for name in ANIMA if name in available]
    if models and ANIMA_CLIP in choices("CLIPLoader", "clip_name") and ANIMA_VAE in choices("VAELoader", "vae_name"):
        return models
    return []


def info():
    stats = api("/system_stats")
    models = choices("CheckpointLoaderSimple","ckpt_name") + anima_models()
    sampler = api("/object_info/KSampler")["KSampler"]["input"]["required"]
    return dict(checkpoints=models,device=stats["devices"][0]["name"],
                schedulers=[s for s in SCHEDULES if s in sampler["scheduler"][0]],
                methods=upscale_methods(),samplers=sampler["sampler_name"][0])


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


def wait_result(job,ws,progress,*,finished_on_disk=None,unconfirmed=False):
    # A busy local backend can miss individual polls for minutes during heavy I/O.
    # Retry only the idempotent read. Real execution failures still end the job.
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
                                            phase="ComfyUI · Upscale" if node=="refine" else "ComfyUI")
                        elif event["type"] in ("execution_success","execution_error","execution_interrupted"):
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


def build(p, token, source, adapters):
    w,h=map(int,p["size"].split("x"))
    graph={}
    def add(name,kind,**inputs):
        graph[name]=dict(class_type=kind,inputs=inputs)
        return [name,0]
    ckpt=p["checkpoint"]
    if ckpt in ANIMA:
        if ckpt not in anima_models():
            raise ValueError(f"Для Anima нужны {ckpt}, {ANIMA_CLIP} и {ANIMA_VAE}.")
        if any("sdxl" in c["model"].lower() for c in p.get("controls", [])):
            raise ValueError("ControlNet для SDXL несовместим с Anima. Отключите его или выберите WAI или NoobAI.")
        model=add("base","UNETLoader",unet_name=ckpt,weight_dtype="default")
        clip=add("encoder","CLIPLoader",clip_name=ANIMA_CLIP,type="stable_diffusion")
        vae=add("vae","VAELoader",vae_name=ANIMA_VAE)
    else:
        if ckpt not in choices("CheckpointLoaderSimple","ckpt_name"):
            raise ValueError(f"Модель {ckpt} не найдена в ComfyUI. Обновите список моделей.")
        model=add("base","CheckpointLoaderSimple",ckpt_name=ckpt)
        clip,vae=["base",1],["base",2]
    for index,item in enumerate(p.get("loras",[])):
        name,weight=item["id"],float(item["weight"])
        if not weight:
            continue
        filename=adapters.get(name)
        if filename is None:
            matches=[file for file in adapters.values() if Path(file).stem==name]
            if len(matches)==1:
                filename=matches[0]
        if filename is None and name in adapters.values():
            filename=name
        if filename is None:
            raise ValueError(f"В ComfyUI нет LoRA «{name}». Проверьте папку и выбор адаптеров.")
        node="lora"+str(index)
        model=add(node,"LoraLoader",model=model,clip=clip,lora_name=filename,
                  strength_model=weight,strength_clip=weight)
        clip=[node,1]
    positive=add("pos","CLIPTextEncode",clip=clip,text=p["prompt"])
    negative=add("neg","CLIPTextEncode",clip=clip,text=p.get("negative_prompt",""))
    loaded_controls = {}
    def sample(node,latent,steps,denoise):
        pos,neg = positive,negative
        stage = "first" if node=="sample" else "hires"
        for i,control in enumerate(p.get("controls",[])):
            if not control[stage]:
                continue
            name = control["model"]
            if name not in loaded_controls:
                loaded_controls[name] = add("control"+str(i),"ControlNetLoader",control_net_name=name)
            net = loaded_controls[name]
            if "union" in name.lower():
                net = add("union"+str(i),"SetUnionControlNetType",control_net=net,type=control["kind"])
            image = add("map"+str(i),"LoadImage",image=f"{token}_map{i}.png")
            apply = node+"Control"+str(i)
            pos = add(apply,"ControlNetApplyAdvanced",positive=pos,negative=neg,
                      image=image,control_net=net,vae=vae,strength=control["strength"],
                      start_percent=control["start"]/100,end_percent=control["end"]/100)
            neg = [apply,1]
        return add(node,"KSampler",model=model,positive=pos,negative=neg,
                   seed=p["seed"],steps=steps,cfg=p.get("guidance",5.0),
                   sampler_name=p["sampler"],scheduler=p["scheduler"],
                   latent_image=latent,denoise=denoise)
    if source is None:
        latent=sample("sample",add("empty","EmptyLatentImage",width=w,height=h,batch_size=1),p.get("steps",28),1.)
    elif source.endswith(".latent"):
        latent=add("input","LoadLatent",latent=source)
    else:
        latent=None
    spec=p.get("upscale") or p.get("hires")
    if spec:
        factor=min(spec["scale"],2048/max(w,h))
        width,height=(round(n*factor/16)*16 for n in (w,h))
        if width<=w or height<=h:
            raise ValueError("Для Upscale увеличьте масштаб или уменьшите исходный размер.")
        method=upscale_method(spec.get("upscaler"))
        if latent is None:
            pixels=add("input","LoadImage",image=source)
        if method.startswith("latent"):
            if latent is None:
                latent=add("encode","VAEEncode",pixels=pixels,vae=vae)
            latent=add("scale","LatentUpscale",samples=latent,upscale_method="bislerp" if method=="latent" else "nearest-exact",
                       width=width,height=height,crop="disabled")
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
            if neural and spec["denoise"] == 0:
                add("image","SaveImage",images=pixels,filename_prefix=token)
                return graph,(width,height)
            latent=add("encode","VAEEncode",pixels=pixels,vae=vae)
        if spec["denoise"]>0:
            latent=sample("refine",latent,spec.get("steps",15),spec["denoise"])
        w,h=width,height
    else:
        add("latent","SaveLatent",samples=latent,filename_prefix=token)
    pixels=add("decode","VAEDecode",samples=latent,vae=vae)
    add("image","SaveImage",images=pixels,filename_prefix=token)
    return graph,(w,h)


def render(p, progress, *, original=None, saved=None):
    """Use one independent graph per pass. Only consume files with our random prefix."""
    check_cancel(progress)
    token="pr"+secrets.token_hex(16)
    spec=p.get("upscale") or p.get("hires") or {}
    latent_mode=(spec.get("upscaler") or "latent").strip().lower().startswith("latent")
    source=None
    ws=job=None
    inputs=[]
    try:
        for i,control in enumerate(p.get("controls",[])):
            if not ((original is None and control["first"]) or
                    (spec.get("denoise",0)>0 and control["hires"])):
                continue
            path=HOME/"input"/f"{token}_map{i}.png"
            with path.open("xb") as file:
                inputs.append(path)
                file.write(p["_maps"][control["map"]])
        if original is not None:
            use_latent=latent_mode and saved is not None
            source=HOME/"input"/(token+(".latent" if use_latent else ".png"))
            with source.open("xb") as file:
                file.write(saved if use_latent else original)
        graph,dimensions=build(p,token,source.name if source else None,catalog() if p.get("loras") else {})
        ident,ws=connect()
        preview = progress.get("preview_enabled", False)
        # The series can be cancelled concurrently, even between two passes.
        for field in ("preview", "eta_seconds", "reconnecting"):
            progress.pop(field, None)
        progress.update(active=True,phase="ComfyUI",step=0,total_steps=0,preview_enabled=preview)
        request = dict(prompt=graph,client_id=ident,prompt_id=str(uuid.uuid4()))
        if preview and ws is not None:
            request["extra_data"] = {"preview_method":"latent2rgb"}
        check_cancel(progress)
        try:
            job=api("/prompt",request,timeout=30)["prompt_id"]
        except ConnectionUnavailable:
            # The server may have accepted the graph before the response was lost.
            check_cancel(progress, request["prompt_id"])
            raise
        outputs=wait_result(job,ws,progress)
        def read(node,field,ext):
            item=outputs[node][field][0]
            filename=item["filename"]
            if item.get("type")!="output" or item.get("subfolder") or not re.fullmatch(token+r"_\d+_\."+ext,filename):
                raise ValueError("Неожиданный файл результата ComfyUI.")
            path=HOME/"output"/filename
            if path.is_symlink() or not path.is_file():
                raise RuntimeError("Проверьте папку вывода локальной установки ComfyUI.")
            return path.read_bytes()
        png=read("image","images","png")
        if not png.startswith(b"\x89PNG\r\n\x1a\n") or tuple(int.from_bytes(png[i:i+4],"big") for i in (16,20))!=dimensions:
            raise RuntimeError("ComfyUI вернул неверный размер или формат кадра.")
        latent=read("latent","latents","latent") if not spec else None
        return png,latent
    finally:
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
