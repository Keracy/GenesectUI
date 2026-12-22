"""Installation worker, invoked only by the Windows setup wizard."""
from contextlib import closing
from email.utils import parsedate_to_datetime
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from urllib import error, request, parse
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
CAT = json.loads((HERE / 'catalog.json').read_text('utf-8'))
MIB = 1024 ** 2
CHUNK = MIB
NO_WINDOW = 0x08000000
CANCEL = HERE / 'cancel'
MARKER = 'Genesect.Setup.1'


def check_cancel():
    if CANCEL.exists():
        raise InterruptedError('Установка остановлена. Выберите ту же папку, чтобы продолжить.')


def report(message, progress=-1, detail='', fraction=-1):
    fields = [int(progress), message, detail, int(fraction)]
    print('\t'.join(re.sub(r'[\r\n\t]', ' ', str(v)) for v in fields), flush=True)


def select_files(gpu, selected):
    if gpu not in CAT['gpu']:
        raise ValueError('Не выбрана видеокарта')
    known = {m['id'] for m in CAT['models']}
    if set(selected) - known:
        raise ValueError('Неизвестный набор моделей')
    keys = dict.fromkeys(k for m in CAT['models'] if m['id'] in selected for k in m['files'])
    return CAT['gpu'][gpu], [CAT['files'][key] for key in keys]


def digest(path, progress=None):
    h = hashlib.sha256()
    if path.exists():
        with path.open('rb') as f:
            while data := f.read(CHUNK):
                check_cancel()
                h.update(data)
                if progress:
                    progress(f.tell())
    return h


IDLE_TIMEOUT = 45
POLL = .25
MAX_FAILURES = 8
NET_CHUNK = 128 * 1024
RANGE_BYTES = 128 * MIB
RECOVERY_BYTES = 32 * MIB


class TransferError(Exception):
    """Retryable transport failure. Never retry local filesystem errors."""

    def __init__(self, message, retry_after=0):
        super().__init__(message)
        self.retry_after = retry_after


def retry_after(code, headers):
    """Respect both HTTP Retry-After and Hugging Face's time to quota reset."""
    value = headers.get('Retry-After', '').strip()
    seconds = 0
    if value.isdecimal():
        seconds = int(value)
    elif value:
        try:
            seconds = max(0, math.ceil(parsedate_to_datetime(value).timestamp() - time.time()))
        except (ValueError, TypeError, OverflowError, OSError):
            pass
    if code == 429:
        reset = re.search(r'(?:^|;)\s*t\s*=\s*(\d+)', headers.get('RateLimit', ''))
        if reset:
            seconds = max(seconds, int(reset[1]) + 1)
        return seconds or 60
    return seconds


def network_chunks(url, offset, total, waiting, block_size=None):
    """Only the calling thread may modify files. A blocked reader can be abandoned safely."""
    events = queue.Queue(maxsize=8)
    stop = threading.Event()

    def send(value):
        while not stop.is_set():
            try:
                events.put(value, timeout=POLL)
                return
            except queue.Full:
                continue

    def reader():
        headers = {'User-Agent': 'Genesect-Setup/1.2', 'Accept-Encoding': 'identity'}
        limit = total
        if block_size and total > block_size:
            limit = min(total, offset + block_size)
            headers['Range'] = f'bytes={offset}-{limit-1}'
        elif offset:
            headers['Range'] = f'bytes={offset}-'
        try:
            with request.urlopen(request.Request(url, headers=headers), timeout=IDLE_TIMEOUT) as r:
                if parse.urlsplit(r.url).scheme != 'https':
                    raise ValueError('Небезопасное перенаправление')
                if r.status == 206:
                    match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', r.headers.get('Content-Range', ''))
                    if not match or int(match[1]) != offset or int(match[3]) != total or not offset <= int(match[2]) < limit:
                        raise TransferError('Сервер вернул неверный диапазон')
                    limit = int(match[2]) + 1
                elif r.status == 200:
                    limit = total
                else:
                    raise TransferError(f'HTTP {r.status}')
                send((r.status, limit, parse.urlsplit(r.url).hostname))
                # read1 returns available bytes, even on a very slow connection.
                while not stop.is_set():
                    data = r.read1(NET_CHUNK)
                    send(data)
                    if not data:
                        break
        except Exception as exc:
            send(exc)

    threading.Thread(target=reader, daemon=True).start()
    try:
        last = time.monotonic()
        shown = 0
        while True:
            check_cancel()
            try:
                event = events.get(timeout=POLL)
            except queue.Empty:
                idle = time.monotonic() - last
                if idle >= IDLE_TIMEOUT:
                    raise TransferError('Нет данных от сервера')
                if int(idle) > shown:
                    shown = int(idle)
                    waiting(shown)
                continue
            if isinstance(event, error.HTTPError):
                event.close()
                host = parse.urlsplit(event.url).hostname
                if event.code not in (408, 425, 429) and event.code < 500:
                    raise ValueError(f'{host} отклонил загрузку, HTTP {event.code}')
                reason = 'лимит запросов' if event.code == 429 else 'сервер недоступен'
                raise TransferError(f'{host} · HTTP {event.code} · {reason}', retry_after(event.code, event.headers or {}))
            if isinstance(event, (OSError, EOFError, http.client.HTTPException)):
                raise TransferError(str(event)) from event
            if isinstance(event, Exception):
                raise event
            if event == b'':
                return
            yield event
            last = time.monotonic()
            shown = 0
    finally:
        stop.set()


def pause_retry(failures, exc, update):
    if failures >= MAX_FAILURES:
        raise RuntimeError(f'{exc}. Загрузка приостановлена. Повторите установку в ту же папку.') from exc
    delay = max(min(2 ** (failures - 1), 15), exc.retry_after)
    if delay > 3600:
        raise RuntimeError(f'{exc}. Сервер просит подождать {math.ceil(delay/60)} мин. Повторите установку позже.') from exc
    for remaining in range(delay, 0, -1):
        update(f'Повтор через {remaining} с · попытка {failures+1} из {MAX_FAILURES} · {exc}')
        for _ in range(4):
            check_cancel()
            time.sleep(.25)


def download(item, dest, tick, log=None, *, suffix='.part'):
    """Keep the live SHA-256 state across reconnects and verify old parts only once."""
    check_cancel()
    dest.parent.mkdir(parents=True, exist_ok=True)
    total = item['size']
    partial = dest.with_name(dest.name + suffix)
    last = 0

    def show(count, detail, force=False):
        nonlocal last
        now = time.monotonic()
        if force or now - last >= .25:
            tick(count, detail)
            last = now

    if dest.exists():
        show(0, 'Проверка SHA-256', True)
        if dest.stat().st_size == total and digest(dest, lambda n: show(n, 'Проверка SHA-256')).hexdigest() == item['sha']:
            show(total, 'Файл проверен', True)
            return
        raise ValueError('Файл отличается от оригинала. Проверьте его и уберите из папки установки: ' + str(dest))

    pos = partial.stat().st_size if partial.exists() else 0
    if pos > total:
        raise ValueError('Размер частичного файла превышает ожидаемый: ' + str(partial))
    if pos:
        show(0, 'Проверка ранее загруженной части', True)
    sha = digest(partial, lambda n: show(n, 'Проверка ранее загруженной части'))
    failures = 0
    block_size = RANGE_BYTES
    source = parse.urlsplit(item['url']).hostname
    def record(text):
        if log:
            with log.open('a', encoding='utf-8') as f:
                print(time.strftime('%Y-%m-%d %H:%M:%S'), dest.name, pos, '/', total,
                      source, text, file=f)
    if pos < total:
        show(pos, 'Возобновление загрузки' if pos else 'Подключение к серверу', True)
    while pos < total:
        check_cancel()
        if failures:
            show(pos, 'Повторное подключение', True)
        start = pos
        def waiting(seconds):
            show(pos, f'Нет данных {seconds} с · переподключение через {IDLE_TIMEOUT-seconds} с', True)
        stream = network_chunks(item['url'], pos, total, waiting, block_size)
        try:
            with closing(stream), partial.open('ab') as out:
                status, limit, source = next(stream)
                if total > block_size or start:
                    record(f'HTTP {status}, bytes {start if status == 206 else 0}-{limit-1}')
                # A server ignoring Range must not truncate an existing partial file.
                skip = pos if status == 200 else 0
                prefix = hashlib.sha256() if skip else None
                sample_time, sample_pos = time.monotonic(), pos
                speed = None
                for data in stream:
                    if skip:
                        count = min(skip, len(data))
                        prefix.update(data[:count])
                        skip -= count
                        data = data[count:]
                        show(pos, f'Сервер без докачки · сверка первых {(pos-skip)/MIB:.1f} МиБ')
                        if skip:
                            continue
                        if prefix.digest() != sha.digest():
                            raise ValueError('Сервер вернул другое начало файла: ' + dest.name)
                        sample_time = time.monotonic()
                    if pos + len(data) > limit:
                        raise ValueError('Неверный размер файла ' + dest.name)
                    out.write(data)
                    sha.update(data)
                    pos += len(data)
                    now = time.monotonic()
                    if now - sample_time >= .5:
                        rate = (pos-sample_pos)/(now-sample_time)
                        speed = rate if speed is None else .7*speed + .3*rate
                        sample_time, sample_pos = now, pos
                    if now - last >= .25:
                        detail = 'Загрузка'
                        if speed:
                            rate = f'{speed/MIB:.1f} МиБ/с' if speed >= .1*MIB else f'{speed/1024:.1f} КиБ/с'
                            detail = 'Загрузка · ' + rate
                        show(pos, detail)
                if pos != limit:
                    raise TransferError('Соединение прервано')
            # A completed range is a successful request, not a dropped connection.
            failures = 0
            block_size = min(RANGE_BYTES, block_size * 2)
        except ValueError as exc:
            record(str(exc)[:180])
            raise
        except TransferError as exc:
            failures = 1 if pos - start >= MIB else failures + 1
            if not exc.retry_after:
                block_size = RECOVERY_BYTES
            record(f'{str(exc)[:180]} · пауза сервера {exc.retry_after} с')
            pause_retry(failures, exc, lambda msg: show(pos, msg, True))

    check_cancel()
    if sha.hexdigest() != item['sha']:
        partial.unlink()
        raise ValueError('Ошибка проверки SHA-256 для ' + dest.name + '. Повторите установку.')
    partial.rename(dest)
    show(total, 'Файл проверен', True)


def run(args, cwd, log, timeout=600, allowed=(0,)):
    with log.open('ab') as stream:
        result = subprocess.run(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=stream,
                                stderr=subprocess.STDOUT, creationflags=NO_WINDOW, timeout=timeout)
    if result.returncode not in allowed:
        raise RuntimeError(f'{Path(args[0]).name} · код {result.returncode}. Подробности в {log}')
    return result.returncode


def prerequisites(cache, log):
    import winreg
    def reg(hive, path, key):
        try:
            with winreg.OpenKey(hive, 'SOFTWARE\\' + path) as k:
                return winreg.QueryValueEx(k, key)[0]
        except OSError:
            return None

    machine = winreg.HKEY_LOCAL_MACHINE
    edge = r'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    def webview():
        return any(reg(h, prefix + edge, 'pv') not in (None, '', '0.0.0.0') for h, prefix in
                   [(machine, 'WOW6432Node\\'), (winreg.HKEY_CURRENT_USER, ''), (machine, '')])

    vc = r'Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
    def vcredist():
        return reg(machine, vc, 'Installed') == 1 and (reg(machine, vc, 'Minor') or 0) >= 40

    for ready, name, url, args in [
        (vcredist, 'VC_redist.x64', 'https://aka.ms/vs/17/release/vc_redist.x64.exe',
         ['/install', '/passive', '/norestart']),
        (webview, 'WebView2', 'https://go.microsoft.com/fwlink/p/?LinkId=2124703', ['/silent', '/install'])
    ]:
        if ready():
            continue
        check_cancel()
        label = 'Загрузка Microsoft ' + name
        exe = cache / (name + '.exe')
        for failures in range(1, MAX_FAILURES+1):
            check_cancel()
            report(label)
            stream = network_chunks(url, 0, None, lambda n: report(label, detail=f'Ожидание данных · {n} с'))
            try:
                with closing(stream), exe.open('wb') as out:
                    next(stream)
                    for data in stream:
                        out.write(data)
                        if out.tell() % MIB < len(data):
                            report(label, detail=f'{out.tell()/MIB:.1f} МиБ')
                break
            except TransferError as exc:
                pause_retry(failures, exc, lambda msg: report(label, detail=msg))
        report('Установка Microsoft ' + name)
        # Trust only a valid Microsoft Authenticode signature, regardless of redirects.
        ps = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        cmd = ("$s=Get-AuthenticodeSignature -LiteralPath '.\\" + exe.name + "'; "
               "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch "
               "'(^|, )O=Microsoft Corporation(,|$)') {exit 1}")
        run([ps, '-NoProfile', '-NonInteractive', '-Command', cmd], cache, log)
        if name == 'VC_redist.x64':
            # ShellExecute via Start-Process allows the standard UAC dialog.
            cmd = ("$p=Start-Process -FilePath '.\\VC_redist.x64.exe' -WindowStyle Hidden "
                   "-ArgumentList '/install','/passive','/norestart' -PassThru -Wait -ErrorAction Stop; exit $p.ExitCode")
            code = run([ps, '-NoProfile', '-NonInteractive', '-Command', cmd], cache, log,
                       allowed=(0, 3010, 1638))
            if code == 3010:
                raise RuntimeError('Перезагрузите Windows и повторите установку после обновления Visual C++.')
        else:
            run([exe, *args], cache, log)
        if not ready():
            raise RuntimeError('Проверьте установку Microsoft ' + name)


def runtime_entries(setup, gpu):
    with ZipFile(setup) as z:
        data = z.read('runtime-index.json')
    prefixes = ('app/', 'amd/') if gpu == 'amd' else ('app/',)
    return hashlib.sha256(data).hexdigest(), {
        name: value for name, value in json.loads(data).items() if name.startswith(prefixes)}


def runtime_times(app, entries):
    # On Windows scandir returns size and write time without opening every file.
    folders = {}
    for name in entries:
        folder, _, file = name.split('/', 1)[1].rpartition('/')
        folders.setdefault(folder, {})[file] = name
    times = {}
    for i, (folder, names) in enumerate(folders.items()):
        if i % 100 == 0:
            check_cancel()
        try:
            with os.scandir(app / folder) as files:
                for file in files:
                    name = names.get(file.name)
                    if name and file.is_file(follow_symlinks=False):
                        stat = file.stat(follow_symlinks=False)
                        if stat.st_size == entries[name][0]:
                            times[name] = stat.st_mtime_ns
        except FileNotFoundError:
            continue
    return times


def runtime_plan(setup, app, gpu):
    # Older installers left no stage receipts. Verify their files once by hash.
    key, entries = runtime_entries(setup, gpu)
    if not app.exists():
        return {name: size for name, (size, _) in entries.items()}
    try:
        prior = json.loads((app.parent / 'runtime-state.json').read_bytes())
        saved = prior.get(key, {})
        if not isinstance(saved, dict):
            saved = {}
    except (OSError, ValueError, AttributeError):
        saved = {}
    times = runtime_times(app, entries)
    missing = {}
    for i, (name, (size, sha)) in enumerate(entries.items()):
        if i % 500 == 0:
            check_cancel()
            report('Проверка файлов Genesect и ComfyUI', 1, f'{i} из {len(entries)}')
        if name in times:
            if times[name] == saved.get(name):
                continue
            with (app / name.split('/', 1)[1]).open('rb') as src:
                if hashlib.file_digest(src, 'sha256').hexdigest() == sha:
                    continue
        missing[name] = size
    return missing


def unpack(archive, app, missing):
    with ZipFile(archive) as z:
        total = max(1, sum(missing.values()))
        done = 0
        previous = -1
        for name in missing:
            check_cancel()
            e = z.getinfo(name)
            dest = app / e.filename.split('/', 1)[1]
            if not dest.resolve().is_relative_to(app):
                raise ValueError('Недопустимый путь в архиве')
            dest.parent.mkdir(parents=True, exist_ok=True)
            with z.open(e) as src, dest.open('wb') as out:
                shutil.copyfileobj(src, out, CHUNK)
            done += e.file_size
            percent = int(done * 100 / total)
            if previous != percent:
                report(f'Распаковка Genesect и ComfyUI · {percent}%', 1 + percent * .11)
                previous = percent


def prepare_runtime(setup, app, missing, gpu):
    archive = app.parent / 'runtime.zip'
    if missing:
        report('Подготовка файлов', 1, f'Осталось распаковать файлов: {len(missing)}')
        with ZipFile(setup) as z, z.open('runtime.zip') as src, archive.open('wb') as out:
            shutil.copyfileobj(src, out, CHUNK)
        unpack(archive, app, missing)
    else:
        report('Genesect и ComfyUI уже распакованы', 12)
    archive.unlink(missing_ok=True)
    key, entries = runtime_entries(setup, gpu)
    state = app.parent / 'runtime-state.json'
    tmp = state.with_suffix('.tmp')
    tmp.write_text(json.dumps({key: runtime_times(app, entries)}, separators=(',', ':')), encoding='utf-8')
    tmp.replace(state)
    for folder in ['AI_Models/checkpoints', 'AI_Models/text_encoders', 'AI_Models/vae', 'AI_Models/upscalers', 'AI_Models/LoRA/Video', 'UnslothBatch/_editor', 'Backend/ComfyUI/input',
                   'Backend/ComfyUI/output', 'Backend/ComfyUI/models/checkpoints',
                   'Backend/ComfyUI/models/loras', 'logs']:
        (app / folder).mkdir(parents=True, exist_ok=True)


def initial_engine(models):
    for item in models:
        name = Path(item['path']).name
        if name.startswith('anima-') and '/checkpoints/' in item['path']:
            return dict(checkpoint=name, sampler='er_sde' if item == CAT["files"]["base"] else 'euler', scheduler='simple')
        if name.startswith('moss_image_') and '/checkpoints/' in item['path']:
            return dict(checkpoint=name, sampler='er_sde', scheduler='simple')
        if '/checkpoints/' in item['path'] and not name.startswith('ltxv-'):
            return dict(checkpoint=name)
    return None


def installed_packages(app, wheels):
    site = app / 'Backend/python_embeded/Lib/site-packages'
    for item in wheels:
        name, version, *_ = parse.unquote(item['url'].split('/')[-1]).split('-')
        record = site / f'{name}-{version}.dist-info/RECORD'
        if not record.is_file() or not record.stat().st_size:
            return False
        if name.startswith('torch') and not (site / name / '__init__.py').is_file():
            return False
    return True


def check_backend(app, gpu, log, progress):
    python = app / 'Backend/python_embeded/python.exe'
    report('Проверка вычислений на видеокарте', progress)
    try:
        run([python, '-s', '-B', '-c', GPU_CHECK, gpu], app, log, timeout=180)
    except (RuntimeError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f'PyTorch не смог использовать {gpu.upper()}. Проверьте драйвер и совместимость видеокарты. Журнал: {log}') from exc
    check_cancel()
    report('Проверка ComfyUI и загрузка узлов', progress + 1)
    run([python, '-s', '-B', 'ComfyUI/main.py', '--windows-standalone-build',
         '--quick-test-for-ci', '--disable-auto-launch', '--offline',
         '--disable-metadata', '--cache-none', '--disable-async-offload',
         '--disable-pinned-memory', '--reserve-vram', '2'], app / 'Backend', log, timeout=300)


def remaining(paths, suffix):
    total = 0
    for item, file in paths:
        stored = file if file.exists() else file.with_name(file.name + suffix)
        total += max(0, item['size'] - (stored.stat().st_size if stored.exists() else 0))
    return total


def fetch(paths, log, start, end, suffix='.part'):
    total = sum(i['size'] for i, _ in paths)
    done = 0
    for index, (item, path) in enumerate(paths):
        def tick(count, detail):
            progress = start + (end - start) * (done + count) / total
            report(f'{index+1}/{len(paths)} · {parse.urlsplit(item["url"]).hostname} · {path.name}',
                   progress, f'{count/MIB:.1f} из {item["size"]/MIB:.1f} МиБ · {detail}',
                   count * 1000 / item['size'])
        download(item, path, tick, log, suffix=suffix)
        done += item['size']


def require_space(folder, required):
    if shutil.disk_usage(folder).free < required:
        raise RuntimeError(f'Недостаточно места. Требуется ещё {required/1024**3:.1f} ГиБ свободного места.')


def model_path(target, item):
    path = target / item['path']
    if item['path'].startswith('AI_Models/') and not path.exists():
        kind = path.parent.name
        folders = {'checkpoints': ('checkpoints', 'diffusion_models'), 'text_encoders': ('text_encoders', 'clip'), 'vae': ('vae',)}
        for folder in folders.get(kind, ()):
            legacy = target / 'Backend/ComfyUI/models' / folder / path.name
            if legacy.is_file():
                return legacy
    return path


def add_models(target, models):
    if not all((target / name).is_file() for name in
               ('Genesect.exe', 'Backend/python_embeded/python.exe', 'Backend/ComfyUI/main.py')):
        raise ValueError('Укажите папку установленного Genesect.')
    if not models:
        raise ValueError('Выберите хотя бы одну модель.')
    paths = [(item, model_path(target, item)) for item in models]
    log = target / 'logs/install.log'
    suffix = '.genesect.part'
    for path in [log, *(p for _, p in paths)]:
        if not path.resolve().is_relative_to(target) or path.with_name(path.name + suffix).is_symlink():
            raise ValueError('Папка загрузки находится за пределами Genesect.')
    require_space(target, remaining(paths, suffix))
    log.parent.mkdir(exist_ok=True)
    fetch(paths, log, 0, 100, suffix)
    report('Модели готовы', 100)


def install(setup, target, gpu, selected, *, models_only=False):
    wheels, models = select_files(gpu, selected)
    if models_only:
        return add_models(target, models)
    if target.exists():
        raise ValueError('Выберите новую папку. Существующую установку мастер не изменяет.')
    work = target.with_name(target.name + '.installing')
    marker = work / 'setup.json'
    if work.exists():
        if not marker.is_file() or json.loads(marker.read_text()) != [MARKER, gpu]:
            raise ValueError('Временная папка занята. Выберите другое расположение.')
    else:
        work.mkdir(parents=True)
        marker.write_text(json.dumps([MARKER, gpu]))
    app = work / 'app'
    cache = work / 'downloads'
    log = work / 'install.log'
    cache.mkdir(exist_ok=True)
    python = app / 'Backend/python_embeded/python.exe'
    packages = [(item, cache / parse.unquote(item['url'].split('/')[-1])) for item in wheels]
    paths = [(item, app / item['path']) for item in models]
    report('Проверка WebView2 и Visual C++', 0)
    prerequisites(cache, log)
    check_cancel()
    missing = runtime_plan(setup, app, gpu)
    reuse = installed_packages(app, wheels)
    verified = work / 'backend-ready.json'
    identity = json.dumps([gpu, *[item['sha'] for item in wheels]]).encode()
    checked = reuse and not missing and verified.is_file() and verified.read_bytes() == identity
    if not checked:
        verified.unlink(missing_ok=True)
    required = remaining(paths, '.part') + 64 * MIB
    if missing:
        with ZipFile(setup) as z:
            required += z.getinfo('runtime.zip').file_size + sum(missing.values())
    if not reuse:
        required += 9 * 1024**3 + remaining(packages, '.part')
    require_space(work, required)
    prepare_runtime(setup, app, missing, gpu)
    check_cancel()
    if reuse:
        report('PyTorch уже установлен', 12)
        model_start = 15
    else:
        package_size = sum(item['size'] for item in wheels)
        share = package_size / (package_size + sum(item['size'] for item in models))
        package_end = 12 + 73 * share
        fetch(packages, log, 12, package_end)
        check_cancel()
        report('Установка PyTorch · ' + ('ROCm 7.2.1' if gpu == 'amd' else 'CUDA 12.8'),
               package_end + 2)
        run([python, '-s', '-B', '-m', 'pip', '--isolated', '--disable-pip-version-check',
             'install', '--no-index', '--no-deps', '--no-compile', '--no-cache-dir',
             '--ignore-installed', *[p for _, p in packages]], app, log, timeout=1800)
        model_start = package_end + 10
    check_cancel()
    if not checked:
        check_backend(app, gpu, log, model_start - 2)
        verified.write_bytes(identity)
    fetch(paths, log, model_start, 95)
    check_cancel()
    settings = app / 'UnslothBatch/_editor/engine-v3.json'
    engine = initial_engine(models)
    if engine:
        settings.write_text(json.dumps(engine), encoding='utf-8')
    report('Проверка запуска Genesect', 97)
    run([app / 'Genesect.exe', '--smoke-test'], app, log, timeout=60)
    check_cancel()
    if target.exists():
        raise RuntimeError('Папка назначения уже существует.')
    # Antivirus can briefly keep a handle to the just-checked executable on Windows.
    for attempt in range(5):
        try:
            app.rename(target)
            break
        except PermissionError:
            if target.exists() or attempt == 4:
                raise
            time.sleep(.25 * (attempt+1))
            check_cancel()
    # Only remove files we created, never other contents of the staging directory.
    try:
        verified.unlink(missing_ok=True)
        (work / 'runtime-state.json').unlink(missing_ok=True)
        for _, wheel in packages:
            wheel.unlink(missing_ok=True)
        for name in ['VC_redist.x64.exe', 'WebView2.exe']:
            (cache / name).unlink(missing_ok=True)
        log.rename(target / 'logs/install.log')
        cache.rmdir()
        marker.unlink()
        work.rmdir()
    except OSError:
        pass
    report('Установка завершена', 100)


GPU_CHECK = """
import sys, torch, torchvision, torchaudio, gguf, PIL, psutil, aiohttp
if not torch.cuda.is_available():
    raise RuntimeError('GPU unavailable')
if not (torch.version.hip if sys.argv[1]=='amd' else torch.version.cuda):
    raise RuntimeError('Unexpected PyTorch build')
print(torch.__version__, torch.cuda.get_device_name(0))
if torch.ones(3, device='cuda').sum().item() != 3:
    raise RuntimeError('GPU check failed')
"""


if __name__ == '__main__':
    try:
        models_only = sys.argv[4:5] == ['--models-only']
        install(Path(sys.argv[1]), Path(sys.argv[2]).resolve(), sys.argv[3],
                sys.argv[5:] if models_only else sys.argv[4:], models_only=models_only)
    except InterruptedError as exc:
        report(str(exc), -2)
        sys.exit(2)
    except Exception as exc:
        report(str(exc).replace('\n', ' '), -2)
        sys.exit(1)
