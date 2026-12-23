"""Single-engine FIFO. The host serializes transitions with its session lock."""

from dataclasses import dataclass, field
from pathlib import Path
import time

from genesect_contracts import FramePlan, Job, JobKind, Launch, QueueSnapshot


STARTS: dict[str, JobKind] = {
    "/start": "generation",
    "/manual/start": "manual",
    "/upscale/start": "upscale",
    "/lab/start": "lab",
    "/video/start": "video",
}
MAX_WAITING = 64
MAX_BYTES = 128 * 1024 * 1024


@dataclass
class GenerationQueue:
    plan: list[FramePlan] = field(default_factory=list)
    folder: Path | None = None
    last_image: Path | None = None
    active_sources: set[tuple[str, str]] = field(default_factory=set)
    live_request: dict | None = None
    last_prompt_id: str | None = None
    waiting: list[Job] = field(default_factory=list)
    task: dict = field(default_factory=dict)
    series: dict = field(
        default_factory=lambda: dict(
            busy=False,
            stop=False,
            done=0,
            total=0,
            error="",
            folder="",
            template="",
            options={},
            current="",
            last="",
        )
    )
    hold: bool = False
    error: str = ""

    def manual_busy(self) -> bool:
        return self.task.get("kind") in ("manual", "lab", "upscale", "video") and "finished" not in self.task

    def running(self) -> bool:
        return self.series["busy"] or self.manual_busy()

    def unfinished(self) -> bool:
        return not self.series.get("cancelled") and self.series["done"] < self.series["total"]

    def snapshot(self) -> QueueSnapshot:
        paused = self.unfinished() and not self.series["busy"]
        current = self.task.get("job") if self.running() else None
        if paused:
            current = self.series.get("job")
        return QueueSnapshot(
            hold=self.hold,
            error=self.error,
            current=current,
            paused=paused,
            cancelling=bool(current and self.running() and self.task.get("cancelled")),
            waiting=[job["info"] for job in self.waiting],
        )

    def submit(self, job: Job, launch: Launch, *, start_if_empty: bool = False) -> None:
        if self.running() or self.unfinished() or self.waiting or (self.hold and not start_if_empty):
            if (
                len(self.waiting) >= MAX_WAITING
                or sum(j["bytes"] for j in self.waiting) + job["bytes"] > MAX_BYTES
            ):
                raise ValueError("Очередь заполнена. Дождитесь завершения задач.")
            self.waiting.append(job)
        else:
            # A direct start is acknowledged only after the worker starts.
            launch(job)

    def advance(self, launch: Launch) -> None:
        if self.running() or self.unfinished() or self.hold or not self.waiting:
            return
        job = self.waiting[0]
        try:
            launch(job)
        except Exception as exc:
            self.hold = True
            self.error = job["info"]["name"] + " · " + str(exc)[:800]
        else:
            # Workers also acquire the session lock before they can finish.
            self.waiting.pop(0)

    def finish(self, launch: Launch) -> None:
        self.task["finished"] = time.monotonic()
        state = self.series if self.task["kind"] == "generation" else self.task
        if state.get("error") and self.waiting:
            self.hold = True
            self.error = state["error"]
        self.advance(launch)

    def command(self, action: str, data: dict, *, launch: Launch, resume, discard) -> None:
        ident = data.get("id")
        if action == "/queue/remove":
            job = next((j for j in self.waiting if j["info"]["id"] == ident), None)
            if job is None:
                raise ValueError("Задача уже запущена или удалена.")
            self.waiting.remove(job)
        elif action == "/queue/hold":
            self.hold = data.get("hold") is True
            self.error = ""
        elif action == "/queue/cancel" and self.running():
            job = self.task.get("job")
            if not job or job["id"] != ident or job["kind"] not in ("generation", "manual", "lab", "upscale"):
                raise ValueError("Активная серия уже сменилась.")
            self.task.update(stop=True, cancelled=True)
            if job["kind"] == "generation":
                self.series.update(stop=True, cancelled=True)
            if self.live_request is not None:
                self.live_request["cancel_event"].set()
        elif action in ("/queue/resume", "/queue/discard", "/queue/cancel"):
            if self.running() or not self.unfinished() or self.series["job"]["id"] != ident:
                raise ValueError("Состояние серии изменилось.")
            if action == "/queue/resume":
                resume(None)
            else:
                self.series.update(cancelled=True, error="", stop_at=None)
                discard()
        else:
            raise ValueError("Неизвестная команда очереди.")
        self.advance(launch)
