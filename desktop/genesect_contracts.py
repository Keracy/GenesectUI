"""Shared data shapes at the renderer, queue and webview boundaries."""

from collections.abc import Callable
from typing import Any, Literal, NotRequired, TypedDict


JobKind = Literal["generation", "manual", "lab", "upscale", "video"]


class JobInfo(TypedDict):
    id: str
    name: str
    tab: str
    kind: JobKind
    project_id: str
    total: int


class FrameRef(TypedDict):
    series: str
    file: str


class MossEdit(TypedDict):
    weight: float
    images: list[dict[str, str]]


class MossFace(MossEdit):
    adapter: Literal["ref_fast_v2"]


class KreaFace(TypedDict):
    adapter: Literal["identity_v2", "reid"]
    weight: float
    images: list[dict[str, str]]
    ref_boost: NotRequired[float]


class GenerationOptions(TypedDict):
    size: str
    steps: int
    guidance: float
    backend: str
    checkpoint: str
    sampler: str
    scheduler: str
    architecture: NotRequired[str]
    prompt_profile: NotRequired[str]
    text_encoder: NotRequired[str]
    vae: NotRequired[str]
    variant: NotRequired[str]
    shift: NotRequired[float]
    controls: NotRequired[list[dict]]
    moss_edit: NotRequired[MossEdit]
    moss_face: NotRequired[MossFace]
    krea_face: NotRequired[KreaFace]
    hires: NotRequired[dict]
    upscale: NotRequired[dict]
    retouch: NotRequired[dict]
    quality_prompt: NotRequired[str]


class FramePlan(TypedDict):
    seed: int
    prompt: str
    negative_prompt: NotRequired[str]
    size: NotRequired[str]
    guidance: NotRequired[float]
    controls: NotRequired[list[dict]]
    loras: NotRequired[list[dict]]
    hires_loras: NotRequired[list[dict]]
    first_pass: NotRequired[dict]


class ImagePlan(TypedDict):
    options: GenerationOptions
    images: list[FramePlan]
    scenes: NotRequired[list[dict]]
    manual: NotRequired[bool]
    base_prompt: NotRequired[str]
    prompt_parts: NotRequired[list[str]]
    manual_prompt: NotRequired[str]
    manual_triggers: NotRequired[dict[str, str]]
    environment: NotRequired[str]
    hires_loras: NotRequired[list[dict]]
    source_series: NotRequired[str]
    upscale_source: NotRequired[FrameRef]
    lab: NotRequired[bool]
    lab_source: NotRequired[FrameRef]
    lab_prompt: NotRequired[str]


VideoInput = tuple[dict, bytes | None, str, dict]


class PreparedJob(TypedDict):
    info: JobInfo
    project: str
    bytes: int


class ImageJob(PreparedJob):
    data: ImagePlan
    raw: bytes
    config: NotRequired[dict]
    limit: NotRequired[int | None]


class VideoJob(PreparedJob):
    video: VideoInput


Job = ImageJob | VideoJob
Launch = Callable[[Job], None]


class QueueSnapshot(TypedDict):
    hold: bool
    error: str
    current: JobInfo | None
    paused: bool
    cancelling: bool
    waiting: list[JobInfo]


class TabResult(TypedDict, total=False):
    kind: JobKind
    result: FrameRef
    series: str
    frames: list[dict] | int
    size: str
    seed: int
    done: int
    total: int
    hires_only: bool
    clip: str
    last_edit: dict
    history: dict[tuple[str, str], bool]
    revision: int
    save_error: str
    _pending_restore: bool


class TaskSnapshot(TypedDict):
    meta: dict[str, Any]
    generation: dict[str, Any]
    queue: QueueSnapshot
    tab_result: NotRequired[FrameRef | None]
    tab_revision: NotRequired[int]
    tab_clip: NotRequired[str | None]
    tab_edit: NotRequired[dict | None]
