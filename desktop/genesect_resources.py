"""On-demand Windows counters for the sidebar. Only aggregate values leave the host."""
import ctypes as ct
from ctypes import wintypes as wt
import re
import threading
import time
import uuid

import psutil


class _AdapterDesc(ct.Structure):
    _fields_ = [("name", ct.c_wchar * 128), ("ids", wt.UINT * 4),
                ("dedicated", ct.c_size_t), ("system", ct.c_size_t),
                ("shared", ct.c_size_t), ("low", wt.DWORD), ("high", wt.DWORD)]


def _method(obj, slot, *args):
    table = ct.cast(obj, ct.POINTER(ct.POINTER(ct.c_void_p))).contents
    return ct.WINFUNCTYPE(ct.c_long, ct.c_void_p, *args)(table[slot])


def _adapters():
    # DXGI provides the full 64-bit VRAM size and the LUID used by PDH counters.
    factory = ct.c_void_p()
    iid = uuid.UUID("7b7166ec-21c7-44ae-b21a-c9ae321ae369").bytes_le  # IDXGIFactory
    dxgi = ct.WinDLL("dxgi")
    if dxgi.CreateDXGIFactory(iid, ct.byref(factory)):
        return {}
    devices = {}
    try:
        get_adapter = _method(factory, 7, wt.UINT, ct.POINTER(ct.c_void_p))
        adapter = ct.c_void_p()
        for index in range(32):
            if get_adapter(factory, index, ct.byref(adapter)):
                break
            try:
                desc = _AdapterDesc()
                if _method(adapter, 8, ct.POINTER(_AdapterDesc))(adapter, ct.byref(desc)):
                    break
                devices[f"luid_0x{desc.high:08x}_0x{desc.low:08x}"] = desc.dedicated
            finally:
                _method(adapter, 2)(adapter)
    finally:
        _method(factory, 2)(factory)
    return devices


class _CounterItem(ct.Structure):
    _fields_ = [("name", wt.LPWSTR), ("status", wt.DWORD), ("value", ct.c_double)]


class _Counters:
    def __init__(self):
        self.api = ct.WinDLL("pdh")
        self.query = ct.c_void_p()
        self.handles = {}
        try:
            self.sizes = _adapters()
        except OSError:
            self.sizes = {}
        if self.api.PdhOpenQueryW(None, 0, ct.byref(self.query)):
            raise OSError("PDH")
        for key, path in (
            ("engine", r"\GPU Engine(*)\Utilization Percentage"),
            ("memory", r"\GPU Adapter Memory(*)\Dedicated Usage"),
            ("process", r"\GPU Process Memory(*)\Dedicated Usage"),
        ):
            handle = ct.c_void_p()
            if not self.api.PdhAddEnglishCounterW(self.query, path, 0, ct.byref(handle)):
                self.handles[key] = handle

    def read(self, key):
        if key not in self.handles:
            return {}
        size, count = wt.DWORD(), wt.DWORD()
        args = self.handles[key], 0x200, ct.byref(size), ct.byref(count)  # PDH_FMT_DOUBLE
        read = self.api.PdhGetFormattedCounterArrayW
        read(*args, None)
        if not size.value:
            return {}
        buf = ct.create_string_buffer(size.value)
        if read(*args, buf):
            return {}
        items = ct.cast(buf, ct.POINTER(_CounterItem))
        return {items[i].name.lower(): items[i].value for i in range(count.value)
                if items[i].status in (0, 1)}

    def sample(self, pids):
        if self.api.PdhCollectQueryData(self.query):
            return {}
        return _gpu(self.sizes, self.read("engine"), self.read("memory"), self.read("process"), pids)


def _metric(total, own, capacity=100):
    total = min(capacity, max(0, total))
    return dict(total=total, own=None if own is None else min(total, max(0, own)), capacity=capacity)


def _gpu(sizes, engines, memory, processes, pids):
    # Match the busiest engine (as in Task Manager). Adding concurrent engines
    # could count the same time twice. Select the app's active adapter first.
    usage, own_memory = {}, {}
    for name, value in processes.items():
        match = re.match(r"pid_(\d+)_(luid_\w+_phys_\d+)", name)
        if match and int(match[1]) in pids:
            own_memory[match[2]] = own_memory.get(match[2], 0) + value
    for name, value in engines.items():
        match = re.match(r"pid_(\d+)_(luid_\w+_phys_\d+)_eng_(\d+)", name)
        if match:
            pair = usage.setdefault(match[2], {}).setdefault(match[3], [0, 0])
            pair[0] += value
            if int(match[1]) in pids:
                pair[1] += value
    adapters = memory.keys() | usage.keys()
    if not adapters:
        return {}
    def capacity(key):
        return sizes.get(key.split("_phys_")[0], 0)
    key = max(adapters, key=lambda k: (own_memory.get(k, 0), capacity(k), memory.get(k, 0)))
    result = {}
    if key in usage:
        result["gpu"] = _metric(*max(usage[key].values()))
    if key in memory and capacity(key):
        result["vram"] = _metric(memory[key], own_memory.get(key, 0) if processes else None, capacity(key))
    return result


def _processes():
    host = psutil.Process()
    try:
        parent = host.parent()
        if parent and parent.name().lower() == "genesect.exe":
            host = parent
    except psutil.Error:
        pass
    # Includes the WebView, owned ComfyUI server and workers, never arbitrary
    # Python processes or a separate ComfyUI instance sharing the local port.
    return [host, *host.children(recursive=True)]


def _cpu(previous, current):
    busy, idle, times = current
    old_busy, old_idle, old_times = previous
    elapsed = busy - old_busy + idle - old_idle
    if elapsed <= 0:
        return None
    own = sum(max(0, value - old_times.get(key, value)) for key, value in times.items())
    return _metric(100 * (busy - old_busy) / elapsed, 100 * own / elapsed)


class Monitor:
    def __init__(self):
        self.lock = threading.Lock()
        self.last = self.previous = self.counters = None

    def sample(self):
        with self.lock:
            now = time.monotonic()
            if self.last is not None and now - self.last < 0.5:
                return self.result
            warm = self.last is not None and now - self.last < 6
            if self.counters is None:
                try:
                    self.counters = _Counters()
                except (AttributeError, OSError):
                    self.counters = False
            times, rss = {}, 0
            for proc in _processes():
                try:
                    with proc.oneshot():
                        t = proc.cpu_times()
                        times[proc.pid, proc.create_time()] = t.user + t.system
                        rss += proc.memory_info().rss
                except psutil.Error:
                    continue
            mem, cpu = psutil.virtual_memory(), psutil.cpu_times()
            current = (cpu.user + cpu.system, cpu.idle, times)
            result = dict(ram=_metric(mem.total - mem.available, rss, mem.total))
            if self.counters:
                try:
                    result.update(self.counters.sample({pid for pid, _ in times}))
                except OSError:
                    pass  # Keep the CPU and RAM available if the GPU driver is restarting.
            if warm:
                result["cpu"] = _cpu(self.previous, current)
            else:
                result.pop("gpu", None)
            self.last, self.previous, self.result = now, current, result
            return result


monitor = Monitor()
