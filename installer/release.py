"""Build locally, then publish the source snapshot, release assets and signed feed."""
import argparse
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DESKTOP = ROOT / "desktop"
sys.path[:0] = [str(HERE), str(DESKTOP)]
import build
import genesect_updates as updates
import release_sources as sources

KEY = Path(os.environ["LOCALAPPDATA"]) / "GenesectRelease/Keracy-genesect-releases.dpapi"
TOOL = DESKTOP / "dist/ReleaseSignature.exe"
REPO = sources.REPO
# Installed clients compare this legacy ID with the signed feed and app.zip.
UPDATE_ID = "Keracy/genesect-releases"
GH = DESKTOP / ".tools/github/bin/gh.exe"
if not GH.exists():
    GH = shutil.which("gh") or "gh"


def gh(*args, capture=False):
    return subprocess.run([GH,*args], cwd=ROOT, check=True, stdout=subprocess.PIPE if capture else None,
                          env=dict(os.environ, GH_HOST="github.com"), encoding="utf-8").stdout


def sync_version(v):
    updates.version(v)
    for name in ("src-tauri/tauri.conf.json","package.json","package-lock.json","src-tauri/Cargo.toml","src-tauri/Cargo.lock"):
        path = DESKTOP / name
        contents = path.read_text(encoding="utf-8")
        pattern = r'(?m)^(\s*"version":\s*")[^"]+"'
        if name.endswith(".toml"):
            pattern = r'(?m)^(version = ")[^"]+"'
        if name.endswith("Cargo.lock"):
            pattern = r'(?m)^(name = "genesect"\nversion = ")[^"]+"'
        new = re.sub(pattern, lambda m:m[1]+v+'"', contents, count=2 if name=="package-lock.json" else 1)
        if contents != new:
            path.write_text(new, encoding="utf-8", newline="\n")


def descriptor(path,v):
    with path.open("rb") as f:
        return dict(version=v, size=path.stat().st_size, sha256=hashlib.file_digest(f,"sha256").hexdigest())


def package(path, kind, v):
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=4) as archive:
        for name in (build.application() if kind=="app" else build.runtime()):
            if not updates.eligible(name, kind) or "/onnxruntime/datasets/" in name:
                continue
            if name.lower().endswith((".db",".dpapi",".gguf",".onnx",".safetensors",".pem",".key")) and not name.endswith("/certifi/cacert.pem"):
                raise ValueError("Unexpected data file: "+name)
            archive.write(build.APP_EXE if name=="Genesect.exe" else ROOT / name,name)
        if kind=="app" and not set(updates.REQUIRED).issubset(archive.namelist()):
            raise ValueError("Incomplete app archive")
    return descriptor(path, v)


def sign(release, config):
    raw = json.dumps(release,ensure_ascii=False,separators=(",",":")).encode()
    payload = base64.b64encode(raw).decode("ascii")
    sig = subprocess.check_output([TOOL,"sign",KEY], input=payload+"\n", encoding="ascii")
    envelope = dict(payload=payload, signature=sig)
    if updates.verify(envelope, config, TOOL) != release:
        raise ValueError("Подпись не прошла проверку.")
    return envelope


def verify_assets(out, release, assets):
    if (out/"notes.txt").read_text(encoding="utf-8") != release["notes"]:
        raise ValueError("Описание изменилось. Соберите выпуск заново.")
    for path in assets:
        kind = "setup" if path.suffix==".exe" else path.stem
        if descriptor(path,release["version"]) != release[kind]:
            raise ValueError("Файл изменился после подписи: "+path.name)


def publish(out, config, release, assets):
    if gh("api","user","--jq",".login",capture=True).strip().lower()!="keracy":
        raise RuntimeError("Войдите в GitHub под Keracy.")
    channel, v = release["channel"], release["version"]
    if config["repository"] != UPDATE_ID or updates.download_repo(config) != REPO:
        raise ValueError("Проверьте адрес репозитория.")
    verify_assets(out,release,assets)
    tags = json.loads(gh("release","list","-R",REPO,"--limit","1000","--json","tagName",capture=True))
    existing = {r["tagName"] for r in tags}
    if "updates" in existing:
        with tempfile.TemporaryDirectory() as temp:
            feed = json.loads(gh("release","view","updates","-R",REPO,"--json","assets",capture=True))
            if channel+".json" in {i["name"] for i in feed["assets"]}:
                gh("release","download","updates","-R",REPO,"-D",temp,"-p",channel+".json")
                old = updates.verify(updates.read_json(Path(temp)/(channel+".json")), config, TOOL)
                if old["channel"]!=channel or updates.version(old["version"]) >= updates.version(v):
                    raise ValueError("Этот канал уже содержит такую или более новую версию.")
                history = [{k:old[k] for k in ("version","date","notes")}, *old.get("history",[])]
                release["history"] = history[:20]
    envelope = sign(release,config)
    feed_path = out/(channel+".json")
    updates.write_json(feed_path,envelope)
    if feed_path.stat().st_size>512*1024:
        raise ValueError("Слишком длинная история изменений.")
    runtime = release.get("runtime")
    if runtime and runtime["version"] != v and "v"+runtime["version"] not in existing:
        raise ValueError("Версия зависимостей не опубликована. Соберите с --runtime.")
    if "v"+v in existing:
        raise ValueError("Тег уже существует. Проверьте релиз на GitHub.")
    sources.publish(release, gh, GH)
    gh("release","create","v"+v,*assets,"-R",REPO,"--verify-tag","--title","Genesect "+v,
       "--notes-file",out/"notes.txt","--prerelease" if channel=="beta" else "--latest")
    if "updates" not in existing:
        gh("release","create","updates",feed_path,"-R",REPO,"--prerelease","--latest=false",
           "--title","Каналы обновлений","--notes","Подписанные описания версий для Genesect.")
    else:
        gh("release","upload","updates",feed_path,"-R",REPO,"--clobber")


def confirm(args, v):
    return not args.local and (args.publish or input(
        f"Отправить main и тег v{v}, опубликовать пакеты и обновить канал в {REPO}? Введите YES > "
    ).strip() == "YES")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--version")
    parser.add_argument("--prepared",metavar="VERSION",help="Verify an existing signed build before publishing")
    parser.add_argument("--notes")
    parser.add_argument("--runtime",action="store_true",help="Rebuild shared Python and ComfyUI dependencies")
    parser.add_argument("--local",action="store_true",help="Build without publishing")
    parser.add_argument("--no-setup",action="store_true")
    parser.add_argument("--publish",action="store_true")
    args = parser.parse_args()
    if args.publish and args.local:
        parser.error("Choose either --publish or --local")
    if args.prepared:
        v = args.prepared
        channel = "stable" if updates.version(v)[3] else "beta"
        out = HERE/"out"/("v"+v)
        config = updates.read_json(DESKTOP/"update.json")
        release = updates.verify(updates.read_json(out/(channel+".json")),config,TOOL)
        if release["version"]!=v:
            raise ValueError("Проверьте номер версии.")
        assets = [out/"app.zip"]
        if release.get("runtime") and release["runtime"]["version"]==v:
            assets.append(out/"runtime.zip")
        if release.get("setup"):
            assets.append(out/"Genesect-Setup.exe")
        verify_assets(out,release,assets)
        print("Подпись и файлы проверены",out)
        if confirm(args, v):
            publish(out,config,release,assets)
            print(f"https://github.com/{REPO}/releases/tag/v{v}")
        return
    current = updates.read_json(DESKTOP/"src-tauri/tauri.conf.json")["version"]
    v = args.version or input(f"Текущая версия {current}. Новая версия (например 0.2.0 или 0.2.0-beta.1) > ").strip()
    if updates.version(v)<updates.version(current):
        raise ValueError("Версия ниже текущей.")
    notes = args.notes or input("Что изменилось в этой версии? > ").strip()
    if not notes or len(notes)>4000:
        raise ValueError("Нужно описание до 4000 символов.")
    config = updates.read_json(DESKTOP/"update.json")
    if not KEY.is_file() or config["repository"]!=UPDATE_ID or updates.download_repo(config)!=REPO:
        raise ValueError("Не найден локальный ключ подписи или неверный адрес репозитория.")
    channel = "beta" if "-beta." in v else "stable"
    out = HERE/"out"/("v"+v)
    out.mkdir(exist_ok=True,parents=True)
    (out/"notes.txt").write_text(notes,encoding="utf-8")
    parent = sources.main_head()
    if args.runtime:
        config["runtime"] = package(out/"runtime.zip","runtime",v)
        updates.write_json(DESKTOP/"update.json",config)
    sync_version(v)
    tree = sources.source_tree()
    subprocess.run([DESKTOP/"build.cmd","--stage"],cwd=ROOT,check=True)
    build.APP_EXE = DESKTOP/"src-tauri/target/release/genesect.exe"
    if subprocess.check_output([TOOL,"public",KEY],encoding="ascii") != config["public_key"]:
        raise ValueError("Закрытый ключ не соответствует открытому.")
    with tempfile.NamedTemporaryFile(dir=ROOT,suffix=".exe",delete=False) as f:
        test_exe = Path(f.name)
    try:
        shutil.copyfile(build.APP_EXE,test_exe)
        subprocess.run([test_exe,"--smoke-test"],cwd=ROOT,timeout=80,check=True)
    finally:
        test_exe.unlink(missing_ok=True)
    assets = [out/"app.zip"]
    release = dict(schema=1,repository=UPDATE_ID,channel=channel,version=v,date=datetime.date.today().isoformat(),
                   notes=notes,history=[],runtime=config["runtime"],app=package(assets[0],"app",v))
    if args.runtime:
        assets.append(out/"runtime.zip")
    elif config["runtime"] and config["runtime"]["version"]==v:
        if descriptor(out/"runtime.zip", v) != config["runtime"]:
            raise ValueError("Повторите сборку с --runtime.")
        assets.append(out/"runtime.zip")
    if not args.no_setup:
        with tempfile.TemporaryDirectory(dir=out) as tmp:
            build.OUT = Path(tmp)
            build.payload()
            build.build()
            os.replace(build.OUT/"Genesect-Setup.exe",out/"Genesect-Setup.exe")
        assets.append(out/"Genesect-Setup.exe")
        release["setup"] = descriptor(assets[-1],v)
    release["source_commit"] = sources.snapshot(v, parent, tree)
    updates.write_json(out/(channel+".json"),sign(release,config))
    print("Сборка готова",out)
    for path in assets:
        print(path.name,round(path.stat().st_size/1048576,2),"МБ")
    if confirm(args, v):
        publish(out,config,release,assets)
        print(f"https://github.com/{REPO}/releases/tag/v{v}")


if __name__=="__main__":
    main()
