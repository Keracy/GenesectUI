"""Local ComfyUI video profiles. All user inputs are data, never node names or paths."""
import base64
import re
import secrets
import json
import uuid
from contextlib import suppress
import comfy_backend as comfy

PROFILES = {
    "ltx2b": dict(label="LTX-Video 2B Distilled · 0.9.8", family="ltx",
                  model="ltxv-2b-0.9.8-distilled.safetensors", encoder="t5xxl_fp8_e4m3fn_scaled.safetensors"),
    "ltx13b": dict(label="LTX-Video 13B Distilled · FP8", family="ltx",
                   model="ltxv-13b-0.9.8-distilled-fp8.safetensors", encoder="t5xxl_fp8_e4m3fn_scaled.safetensors"),
    "wan5b": dict(label="Wan 2.2 TI2V 5B", family="wan", model="wan2.2_ti2v_5B_fp16.safetensors",
                  cfg=4.0, steps=20,
                  encoder="umt5_xxl_fp8_e4m3fn_scaled.safetensors", vae="wan2.2_vae.safetensors"),
    "wan5b_pro": dict(label="NSFW Anime Wan 5B · 3.0 Pro", family="wan", model="3.0Pro.safetensors",
                  cfg=5.0, steps=40,
                  encoder="umt5_xxl_fp8_e4m3fn_scaled.safetensors", vae="wan2.2_vae.safetensors"),
    "wan14b": dict(label="Wan 2.2 I2V 14B · GGUF Q4_K_M + LightX2V", family="wan",
                   model="Wan2.2-I2V-A14B-HighNoise-Q4_K_M.gguf",
                   model_low="Wan2.2-I2V-A14B-LowNoise-Q4_K_M.gguf",
                   lora_high="wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors",
                   lora_low="wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors",
                   encoder="umt5_xxl_fp8_e4m3fn_scaled.safetensors", vae="wan_2.1_vae.safetensors"),
}
SIZES = ("768x512","512x768","768x448","448x768","512x512","640x384","384x640","960x544","544x960","1280x704","704x1280")
SIGMAS = "1.0, 0.9937, 0.9875, 0.9812, 0.975, 0.9094, 0.725, 0.4219, 0.0"
OUTPUT = comfy.HOME/"output"/"RandomizerVideo"
WAN5_CFG = PROFILES["wan5b"]["cfg"]
WAN5_PROFILES = ("wan5b", "wan5b_pro")
# Negative conditioning from ComfyUI's video_wan2_2_5B_ti2v template.
WAN5_NEGATIVE = (
    "色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，"
    "JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，"
    "形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走"
)
EXAMPLE = ("A small red fox trots through a snowy pine forest at sunrise. "
           "Its ears twitch and its tail sways with every step. Powdery snow scatters beneath its paws. "
           "The camera tracks smoothly alongside the fox at eye level, with soft golden light streaming between the trees.")

# Standalone markers only: "low" in "flower" is not a stage.
STAGE = re.compile(r"(?<![^\W_])(high|low|h|l)(?:[_. -]*noise)?(?![^\W_])", re.I)
BUILTIN_LORAS = {PROFILES["wan14b"][key].casefold() for key in ("lora_high", "lora_low")}


def lora_catalog(files):
    """Keep the original ComfyUI path as the ID, even for nested LoRAs."""
    entries, groups = [], {}
    for file in sorted(set(files), key=str.casefold):
        directory, _, name = file.replace("\\", "/").rpartition("/")
        if name.casefold() in BUILTIN_LORAS:
            continue
        entry = dict(file=file, stage="both")
        entries.append(entry)
        stem = name.rsplit(".", 1)[0]
        markers = list(STAGE.finditer(stem))
        if len(markers) != 1:
            continue
        marker = markers[0]
        entry["stage"] = "high" if marker[1].lower().startswith("h") else "low"
        # Match the folder, stem and version. Do not guess when several files fit.
        key = (directory.casefold(), stem[:marker.start()].casefold(), stem[marker.end():].casefold())
        groups.setdefault(key, []).append(entry)
    for group in groups.values():
        if len(group) == 2 and group[0]["stage"] != group[1]["stage"]:
            a, b = group
            a["partner"], b["partner"] = b["file"], a["file"]
    return entries


def catalog_info():
    loaders = dict(model=("CheckpointLoaderSimple","ckpt_name","checkpoints"),
                   encoder=("CLIPLoader","clip_name","text_encoders"),
                   diffusion=("UNETLoader","unet_name","diffusion_models"),
                   vae=("VAELoader","vae_name","vae"),
                   lora=("LoraLoaderModelOnly","lora_name","loras"))
    names = {key:comfy.choices(node,field) for key,(node,field,_) in loaders.items()}
    loaders["gguf"]=("UnetLoaderGGUF","unet_name","diffusion_models")
    try:
        names["gguf"]=comfy.choices(*loaders["gguf"][:2])
    except (KeyError,RuntimeError):
        names["gguf"]=None
    models = {}
    for key,p in PROFILES.items():
        missing = []
        fields=dict(model="diffusion" if p["family"]=="wan" else "model",encoder="encoder")
        if "vae" in p:
            fields["vae"]="vae"
        if "model_low" in p:
            fields.update(lora_high="lora",lora_low="lora")
            if names["gguf"] is None:
                del fields["model"]
                missing.append("Загрузчик ComfyUI-GGUF недоступен. Перезапустите ComfyUI.")
            else:
                fields.update(model="gguf",model_low="gguf")
        for field,loader in fields.items():
            if p[field] not in names[loader]:
                missing.append(loaders[loader][2]+"/"+p[field])
        models[key] = dict(label=p["label"], missing=missing)
    return dict(models=models, loras=lora_catalog(f for f in names["lora"] if comfy.is_video_lora(f)))


def catalog():
    return catalog_info()["models"]


def video_loras(entries, profile):
    if not isinstance(entries, list):
        raise ValueError("Проверьте список LoRA для видео.")
    result, seen = [], set()
    for item in entries:
        if not isinstance(item, dict):
            raise ValueError("Проверьте параметры LoRA для видео.")
        file, weight, stage = item.get("file"), item.get("weight"), item.get("stage", "both")
        if not isinstance(file, str) or not file or file in seen:
            raise ValueError("Выберите разные файлы LoRA для видео.")
        if stage not in ("both", "high", "low") or (profile != "wan14b" and stage != "both"):
            raise ValueError("Этапы H и L доступны только для Wan 2.2 I2V 14B.")
        if type(weight) not in (int, float) or not 0 <= weight <= 10:
            raise ValueError("Укажите силу LoRA от 0 до 10.")
        seen.add(file)
        result.append(dict(file=file, stage=stage, weight=float(weight)))
    return result

def settings(d):
    profile = d.get("profile")
    size = d.get("size")
    if profile not in PROFILES or size not in SIZES or d.get("mode") not in ("text","image"):
        raise ValueError("Проверьте модель, режим и размер видео.")
    if profile=="wan14b" and d["mode"]!="image":
        raise ValueError("Для Wan 2.2 I2V 14B нужен первый кадр.")
    frames, fps = d.get("frames"), d.get("fps")
    if type(frames)!=int or not 9<=frames<=161 or (frames-1)%8 or type(fps)!=int or not 8<=fps<=60:
        raise ValueError("Нужно от 9 до 161 кадра (8n + 1) и от 8 до 60 FPS.")
    seed = str(d.get("seed","")).strip() or str(secrets.randbelow(2**32))
    if not re.fullmatch(r"[0-9]{1,10}",seed) or int(seed)>4294967295:
        raise ValueError("Seed должен быть от 0 до 4294967295.")
    strength = float(d.get("strength",0.9))
    if not 0<=strength<=1:
        raise ValueError("Укажите силу исходного кадра от 0 до 1.")
    prompt = d.get("prompt","")
    if not isinstance(prompt,str) or not prompt.strip() or len(prompt)>16000:
        raise ValueError("Введите описание видео до 16 000 символов.")
    params = dict(profile=profile, mode=d["mode"],size=size, frames=frames, fps=fps, seed=int(seed),
                  strength=strength, prompt=prompt.strip())
    if "loras" in d:
        params["loras"] = video_loras(d["loras"], profile)
    if profile in WAN5_PROFILES:
        negative = d.get("negative", WAN5_NEGATIVE)
        if not isinstance(negative, str) or len(negative) > 16000:
            raise ValueError("Негативный промпт должен быть текстом до 16 000 символов.")
        cfg = d.get("cfg", PROFILES[profile]["cfg"])
        if type(cfg) not in (int, float) or not 1 <= cfg <= 100:
            raise ValueError("Укажите CFG от 1 до 100.")
        params.update(negative=negative.strip(), cfg=float(cfg))
        if profile == "wan5b_pro":
            steps = d.get("steps", PROFILES[profile]["steps"])
            if type(steps) != int or not 1 <= steps <= 100:
                raise ValueError("Укажите целое число шагов от 1 до 100.")
            params["steps"] = steps
    return params

def read_frame(d,p):
    if p["mode"]=="text":
        return None
    data = d.get("image","")
    if not isinstance(data,str) or not data.startswith("data:image/png;base64,"):
        raise ValueError("Выберите первый кадр.")
    raw = base64.b64decode(data.split(",",1)[1],validate=True)
    if (len(raw)>6000000 or raw[:8]!=b"\x89PNG\r\n\x1a\n" or
        tuple(int.from_bytes(raw[i:i+4],"big") for i in (16,20))!=tuple(map(int,p["size"].split("x")))):
        raise ValueError("Проверьте формат и размер первого кадра.")
    return raw

def build(p,source=None,prefix="RandomizerVideo/clip"):
    profile = PROFILES[p["profile"]]
    w,h = map(int,p["size"].split("x"))
    shape = dict(width=w,height=h,length=p["frames"],batch_size=1)
    g = {}
    def node(key,kind,**inputs):
        g[key] = dict(class_type=kind,inputs=inputs)
        return [key,0]
    def apply_loras(model, stage="both"):
        for i, item in enumerate(p.get("loras", [])):
            if item["weight"] and item["stage"] in ("both", stage):
                model = node(f"user_lora_{stage}_{i}", "LoraLoaderModelOnly", model=model,
                             lora_name=item["file"], strength_model=item["weight"])
        return model
    clip = node("encoder","CLIPLoader",clip_name=profile["encoder"],type="ltxv" if profile["family"]=="ltx" else "wan",device="default")
    positive = node("prompt","CLIPTextEncode",clip=clip,text=p["prompt"])
    image = node("first","LoadImage",image=source) if source else None
    if profile["family"]=="ltx":
        model = node("base","CheckpointLoaderSimple",ckpt_name=profile["model"])
        model = apply_loras(model)
        vae = ["base",2]
        negative = node("zero","ConditioningZeroOut",conditioning=positive)
        if image:
            image = node("compress","LTXVPreprocess",image=image,img_compression=32)
            positive = node("init","LTXVImgToVideo",positive=positive,negative=negative,vae=vae,
                            image=image,strength=p["strength"],**shape)
            negative,latent = ["init",1],["init",2]
        else:
            latent = node("init","EmptyLTXVLatentVideo",**shape)
        positive = node("motion","LTXVConditioning",positive=positive,negative=negative,frame_rate=p["fps"])
        sampler = node("method","KSamplerSelect",sampler_name="euler")
        sigmas = node("schedule","ManualSigmas",sigmas=SIGMAS)
        samples = node("sample","SamplerCustom",model=model,positive=positive,negative=["motion",1],
                       add_noise=True,noise_seed=p["seed"],cfg=1.0,sampler=sampler,sigmas=sigmas,latent_image=latent)
    elif p["profile"]=="wan14b":
        if not image:
            raise ValueError("Выберите первый кадр для Wan 2.2 I2V 14B.")
        vae = node("vae","VAELoader",vae_name=profile["vae"])
        negative = node("zero","ConditioningZeroOut",conditioning=positive)
        node("init","WanImageToVideo",positive=positive,negative=negative,vae=vae,start_image=image,**shape)
        samples = ["init",2]
        for stage in ("high","low"):
            high = stage=="high"
            model = node("base_"+stage,"UnetLoaderGGUF",unet_name=profile["model" if high else "model_low"])
            model = node("lora_"+stage,"LoraLoaderModelOnly",model=model,lora_name=profile["lora_"+stage],strength_model=1.0)
            model = apply_loras(model, stage)
            model = node("shift_"+stage,"ModelSamplingSD3",model=model,shift=5.0)
            samples = node("wan14_"+stage,"KSamplerAdvanced",model=model,positive=["init",0],negative=["init",1],
                           latent_image=samples,add_noise="enable" if high else "disable",noise_seed=p["seed"] if high else 0,
                           steps=4,cfg=1.0,sampler_name="euler",scheduler="simple",
                           start_at_step=0 if high else 2,end_at_step=2 if high else 4,
                           return_with_leftover_noise="enable" if high else "disable")
    else:
        vae = node("vae","VAELoader",vae_name=profile["vae"])
        model = node("base","UNETLoader",unet_name=profile["model"],weight_dtype="default")
        model = apply_loras(model)
        model = node("shift","ModelSamplingSD3",model=model,shift=8.0)
        negative = node("negative","CLIPTextEncode",clip=clip,text=p.get("negative", WAN5_NEGATIVE))
        if image:
            shape["start_image"] = image
        latent = node("init","Wan22ImageToVideoLatent",vae=vae,**shape)
        samples = node("sample","KSampler",model=model,seed=p["seed"],steps=p.get("steps", profile["steps"]),
                       cfg=p.get("cfg", profile["cfg"]),sampler_name="uni_pc",
                       scheduler="simple",positive=positive,negative=negative,latent_image=latent,denoise=1.0)
    if p["profile"] in WAN5_PROFILES:
        # ComfyUI retries with tiles on OOM. Avoid forcing temporal cuts every 24 frames.
        frames = node("decode","VAEDecode",samples=samples,vae=vae)
    elif profile["family"] == "ltx":
        # LTX compresses 32x32 pixels and 8 frames per latent unit.
        # Use 12x12x3 tiles with 2x2x1 overlap to reduce peak VAE memory.
        frames = node("decode","VAEDecodeTiled",samples=samples,vae=vae,tile_size=384,overlap=64,
                      temporal_size=24,temporal_overlap=8)
    else:
        frames = node("decode","VAEDecodeTiled",samples=samples,vae=vae,tile_size=512,overlap=64,
                      temporal_size=32,temporal_overlap=8)
    video = node("video","CreateVideo",images=frames,fps=p["fps"])
    node("save","SaveVideo",video=video,filename_prefix=prefix,format="mp4",**{"format.codec":"auto"})
    return g

def video_file(name):
    if not re.fullmatch(r"clip_[a-f0-9]{16}_\d+_\.mp4",name):
        raise ValueError("Неверное имя ролика.")
    path = OUTPUT/name
    if path.is_symlink() or not path.is_file() or path.stat().st_size==0:
        raise ValueError("Ролик недоступен.")
    return path

def complete_mp4(path):
    """Check that the MP4 muxer finished, without reading the full payload."""
    try:
        if path.is_symlink() or not path.is_file():
            return False
        size=path.stat().st_size
        boxes=set()
        with path.open('rb') as f:
            while f.tell()<size:
                start=f.tell()
                header=f.read(8)
                if len(header)!=8:
                    return False
                length=int.from_bytes(header[:4],"big")
                if length==1:
                    length=int.from_bytes(f.read(8),"big")
                if length<=f.tell()-start and header[4:]!=b"free":
                    return False
                if length<f.tell()-start or start+length>size:
                    return False
                boxes.add(header[4:])
                f.seek(start+length)
        return {b"ftyp",b"moov",b"mdat"}.issubset(boxes)
    except OSError:
        return False


def finalize(path):
    # The video may outlive the editor process or a lost /history response.
    target=path.with_suffix(".json")
    if target.is_file() and not target.is_symlink():
        return True
    pending=OUTPUT/(path.name.rsplit("_",2)[0]+".pending")
    if pending.is_symlink() or not pending.is_file() or not complete_mp4(path):
        return False
    try:
        pending.rename(target)
    except OSError:
        if not target.is_file():
            raise
    return True


def recent():
    files = []
    for path in OUTPUT.glob("clip_*.mp4"):
        try:
            path=video_file(path.name)
            if finalize(path):
                files.append((path.stat().st_mtime,path.name))
        except (ValueError,OSError):
            continue
    return [dict(name=name,mtime=int(t)) for t,name in sorted(files,reverse=True)[:50]]


def render(p,raw,progress):
    token = secrets.token_hex(8)
    prefix = "clip_"+token
    source = comfy.HOME/"input"/("video_"+token+".png") if raw else None
    OUTPUT.mkdir(parents=True,exist_ok=True)
    pending = OUTPUT/(prefix+".pending")
    job = str(uuid.uuid4())
    client,ws = comfy.connect()
    uncertain = False
    result = None

    def finished():
        nonlocal result
        path = OUTPUT/(prefix+"_00001_.mp4")
        if not path.is_file():
            return False
        if complete_mp4(path):
            result=path
            return True
        return False

    try:
        if source:
            source.parent.mkdir(parents=True,exist_ok=True)
            with source.open("xb") as out:
                out.write(raw)
        graph = build(p,source.name if source else None,"RandomizerVideo/"+prefix)
        with pending.open("x",encoding="utf-8") as out:
            json.dump(p,out,ensure_ascii=False,indent=2)
        unconfirmed=False
        try:
            job = comfy.api("/prompt",dict(prompt=graph,client_id=client,prompt_id=job),timeout=45)["prompt_id"]
        except comfy.ConnectionUnavailable:
            # Even a POST with a lost reply may already be running.
            unconfirmed=True
            progress["reconnecting"]=True
        try:
            comfy.wait_result(job,ws,progress,finished_on_disk=finished,unconfirmed=unconfirmed)
        except comfy.ConnectionUnavailable:
            if not finished():
                uncertain=True
                raise
        if result is None:
            result = next(OUTPUT.glob(prefix+"_*.mp4"),None)
        if result is None or not complete_mp4(result):
            raise RuntimeError("ComfyUI не вернул готовый MP4. Проверьте папку вывода.")
        result=video_file(result.name)
        if not finalize(result):
            raise RuntimeError("Ролик сохранён, но не удалось восстановить параметры.")
        return result
    finally:
        if ws:
            with suppress(Exception):
                ws.close(timeout=.2)
        if not uncertain:
            if source:
                with suppress(OSError):
                    source.unlink(missing_ok=True)
            if result is None:
                with suppress(OSError):
                    pending.unlink(missing_ok=True)
