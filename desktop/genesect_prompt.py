"""Local GGUF prompt editor and negative prompt generator."""
from collections import Counter
import json
import os
from pathlib import Path
import random
import re
import subprocess
import tempfile
import threading
import time

import genesect_blocks as blocks
import genesect_danbooru as danbooru
import genesect_openai as openai

DEFAULT_MODEL = "Qwen3-8B-Q4_K_M.gguf"
GGUF_SHARD = re.compile(r"^(.+)-(\d{5})-of-(\d{5})\.gguf$", re.IGNORECASE)
REQUEST_TIMEOUT = 240
MODES = {
    "full": "Balance environment details, composition, atmosphere and light.",
    "detail": "Add concrete objects, textures and setting details that fit this scene.",
    "composition": "Focus on viewpoint, framing, depth, camera angle and composition.",
    "light": "Focus on the light source, shadows, reflections and color of light.",
    "mood": "Focus on weather, time, mood and environmental effects.",
    "clean": "Only remove redundant or conflicting tags. Do not invent details.",
    "creative": "Suggest surprising, coherent visual motifs while preserving the original premise.",
    "translate": "Convert the description into faithful English image tags without inventing new details.",
}


def key(text):
    return "_".join(text.strip().casefold().replace("\\(", "(").replace("\\)", ")").split())


def response_budget(data, protected):
    # Allow for JSON, new tags, and copying each editable source entry into remove.
    # UTF-8 bytes approximate token cost for both English tags and Russian prose.
    if data.get("field") == "prompt_tags":
        return 480 * data["count"] + (240 if data.get("instruction", "").strip() else 0)
    if isinstance(data.get("field"), str) and data["field"] in blocks.TASKS:
        return 250 * data["count"] + (160 if data.get("instruction", "").strip() else 0)
    editable = (tag for i, tag in enumerate(data["parts"]) if i not in protected)
    copies = sum(2 + (len(tag.encode("utf-8")) + 2) // 3 for tag in editable)
    instruction = len(data.get("instruction", "").strip().encode("utf-8"))
    per_variant = max(160, 128 + copies + instruction // 3)
    return min(4096, per_variant * data["count"])


class EditLoop:
    """Scan streaming JSON strings without counting shared words or separate variants."""
    def __init__(self, parts, protected):
        self.available = Counter(tag for i, tag in enumerate(parts) if i not in protected)
        self.field = None
        self.seen = Counter()
        self.string = None
        self.escaped = False

    def feed(self, chunk):
        for byte in chunk:
            if self.string is None:
                if byte == ord('"'):
                    self.string = bytearray(b'"')
                elif byte == ord(']'):
                    self.field = None
                continue
            self.string.append(byte)
            if self.escaped:
                self.escaped = False
            elif byte == ord('\\'):
                self.escaped = True
            elif byte == ord('"'):
                try:
                    value = json.loads(self.string)
                except ValueError:
                    # Leave malformed output to the normal response parser.
                    self.string = None
                    continue
                self.string = None
                if self.field is None:
                    self.field = value
                    self.seen.clear()
                    continue
                if self.field == "description":
                    self.field = None
                    continue
                removing = self.field == "remove"
                name = value if removing else key(value)
                self.seen[name] += 1
                # Four copies of a new tag, or three excess removals. Also
                # catches cycles of several alternating tags.
                allowed = self.available[name] if removing else 1
                if self.seen[name] >= allowed + 3:
                    return True
            elif self.field == "add" and len(self.string) >= 97 and len(self.string) % 16 == 1:
                # A runaway tag can repeat indefinitely without a closing quote.
                if re.search(rb"(.{1,32})\1{7,}$", self.string[-256:]):
                    return True
        return False


def grammar(count, limit=None, choices=None, parts=(), locked=(), *, block=None, directed=False, cues=None,
            checklist=0, detail=None):
    if block:
        return blocks.rules(block, count, parts, directed, cues=cues, checklist=checklist, detail=detail)
    root = 'root ::= "[" ' + ' "," '.join(["variant"] * count) + ' "]"\n'
    if choices is None:
        # Only editable source spellings may appear in remove. Additions stay free-form.
        names = dict.fromkeys(part for i, part in enumerate(parts) if i not in locked)
        removals = '(source ("," source)*)?' if names else ''
        rules = root + r'''variant ::= "{\"remove\":[" REMOVALS "],\"add\":[" (tag ("," tag)*)? "]}"
tag ::= "\"" ([^"\\\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F]{4}))+ "\""
'''.replace("REMOVALS", removals)
        if names:
            literals = (json.dumps(json.dumps(name, ensure_ascii=False), ensure_ascii=False) for name in names)
            rules += "source ::= " + " | ".join(literals) + "\n"
        return rules
    tag_list = '(tag ("," tag){0,%d})' % (limit - 1) if limit > 1 else 'tag'
    rules = root + r'''variant ::= "{\"add\":[" TAG_LIST "],\"remove\":[],\"why\":\"" [^"\\\n\r]{1,140} "\"}"
'''.replace("TAG_LIST", tag_list)
    return rules + r'''tag ::= "\"" [a-zA-Z0-9] [a-zA-Z0-9 '()_-]{0,42} "\""
'''


def validate_request(data, modes):
    parts, locked = data.get("parts"), data.get("locked", [])
    mode, strength, count = data.get("mode"), data.get("strength"), data.get("count")
    if not isinstance(parts, list) or not all(isinstance(p, str) for p in parts) or len(",".join(parts)) > 16000:
        raise ValueError("Проверьте длину промпта. Максимум 16 000 знаков.")
    if not isinstance(locked, list) or any(type(i) is not int or not 0 <= i < len(parts) for i in locked):
        raise ValueError("Проверьте закреплённые теги.")
    if (not isinstance(mode, str) or mode not in modes
            or type(strength) is not int or not 1 <= strength <= 100
            or type(count) is not int or not 1 <= count <= 3):
        raise ValueError("Проверьте режим, силу и число вариантов.")
    return parts, set(locked), mode, strength, count


def validate_block(data):
    parts, _, _, _, count = validate_request(data, {"random"})
    context, wishes = data.get("custom_context", ""), data.get("instruction", "")
    if not isinstance(context, str) or len(context) > 16000 or not isinstance(wishes, str) or len(wishes) > 1200:
        raise ValueError("Слишком длинная инструкция или контекст.")
    if context.strip() and parts:
        raise ValueError("Выберите один источник контекста.")
    if data["field"] == "prompt_tags" and context.strip():
        raise ValueError("Для итогового промпта укажите пожелания вместо отдельного контекста.")
    detail = data.get("detail")
    if data["field"] in blocks.DIRECTIONS and detail is not None and (
            not isinstance(detail, str) or detail not in blocks.DETAILS):
        raise ValueError("Проверьте уровень подробности блока.")
    return parts, count, context.strip(), wishes.strip()


def edit_payload(data, *, local_context=True):
    parts, protected, mode, strength, _ = validate_request(data, MODES)
    context = {}
    for field, limit in (("instruction", 1200), ("base", 16000), ("negative", 32000), ("characters", 2000)):
        text = data.get(field, "")
        if not isinstance(text, str) or len(text) > limit:
            raise ValueError("Слишком длинная инструкция или контекст.")
        if text.strip() and (local_context or field == "instruction"):
            context[field] = text.strip()[:1600]
    if not any(p.strip() for p in parts) and not context.get("instruction"):
        raise ValueError("Введите промпт или опишите идею в инструкции.")
    if not context.get("instruction"):
        task = MODES[mode]
        if data.get("field") == "appearance":
            task += " Focus on the character's appearance."
        if mode != "clean" and any(re.search("[А-Яа-яЁё]", p) for p in parts):
            task += " Translate Russian source descriptions into tags and remove the translated source entries."
        context["instruction"] = task
    payload = dict(source=parts, strength=f"{strength}%", **context)
    if protected:
        payload["locked"] = [parts[i] for i in sorted(protected)]
    return payload, protected


def build_request(data, *, cues=None, remaining=None, suggestions=()):
    field = data.get("field")
    if isinstance(field, str) and field in blocks.TASKS:
        parts, count, context, wishes = validate_block(data)
        return blocks.request(field, parts, count, context, wishes, cues=cues, detail=data.get("detail"),
                              remaining=remaining, suggestions=suggestions), set(range(len(parts)))
    payload, protected = edit_payload(data)
    count = data["count"]
    user = json.dumps(payload, ensure_ascii=False).replace("<|", "< |")
    prompt = """Edit an Illustrious XL image prompt containing English tags and descriptive sentences.
Follow the instruction. Return only the changes.
"remove": copy exact strings from source to delete, including weights, once per occurrence to delete.
"add": concise English image tags, one tag per string. For richer scenes also include one short
English sentence expressing gesture, interaction or spatial relationships as its own string.
Keep tag-only requests, translation to tags, simple substitutions and deletions concise. No commentary.
Never list unchanged tags. Unlisted entries stay in place.
Input: {"source":["sunset","city"],"instruction":"Добавь туман"}
Output: [{"remove":[],"add":["fog"]}]
Input: {"source":["(cat:1.2)","garden","dog","grass"],"instruction":"Замени животных на птицу"}
Output: [{"remove":["(cat:1.2)","dog"],"add":["bird"]}]
Input: {"source":["chair","table","room","desk"],"instruction":"Убери мебель"}
Output: [{"remove":["chair","table","desk"],"add":[]}]
Input: {"source":["park","grass","tree","lamp"],"instruction":"Оставь только park и tree"}
Output: [{"remove":["grass","lamp"],"add":[]}]
"""
    prompt += f"Input: {user}\nOutput:"
    if count > 1:
        prompt = f"Return {count} distinct variants in a JSON array. " + prompt
    return prompt, protected


QUALITY_TAGS = {"masterpiece", "best_quality", "high_quality", "amazing_quality", "very_aesthetic",
                "highres", "absurdres", "newest", "ultra_detailed", "4k", "8k"}
TECHNICAL_TAG = re.compile(
    r"(?:(?:image |render )?(?:resolution|dimensions|size) ?)?"
    r"(?:\d{3,5}\s*[x×]\s*\d{3,5}|(?:2|4|8|16|32)k|(?:720|1080|1440|2160|4320)p|"
    r"(?:ultra |super |very )?(?:high|low|full)[ -]?(?:res(?:olution)?|definition|hd)|uhd|hd)"
    r"(?: (?:resolution|image|pixels?|px|render|quality))?|"
    r"(?:aspect ratio )?\d{1,2}:\d{1,2}(?: aspect ratio)?|"
    r"(?:cfg(?: scale)?|seed|steps?|dpi|width|height) ?[:=]? ?\d+(?:\.\d+)?|"
    r"\d+ (?:steps|dpi|pixels?)|single viewpoint|(?:high|best|ultra) detail|"
    r"(?:ultra |highly )?detailed|intricate details?|quality|resolution|aspect ratio|"
    r"(?:high|best|ultra) quality(?: render| image)?|"
    r"subject(?: count(?: and key traits)?)?|key traits|essential objects|action|interaction|"
    r"viewpoint|setting|time of day|pose|expression|framing|"
    r"tags?|wishes|focus cue|required|description|[0-9]{1,2}", re.I)


def visual_tag(text):
    """Only clean generated labels. Never rewrite a source prompt or strip a visual phrase."""
    label = " ".join(text.replace("_", " ").split())
    return "" if TECHNICAL_TAG.fullmatch(label) else label


def visual_tags(entries):
    """Some completions prefix every label with an option index. Keep actual cast counts."""
    tags = [visual_tag(t) for t in entries]
    numbered = re.compile(r"^[1-3](?=[a-z])", re.I)
    if len(tags) >= 5 and sum(bool(numbered.match(t)) for t in tags) >= 0.8 * len(tags):
        tags = [t if CAST.fullmatch(t) or re.match(r"^(1st|2nd|3rd|[23]d)\b", t, re.I)
                else numbered.sub("", t) for t in tags]
    return tags


def required_tags(variants, wishes, parts, normalize):
    """Collect the positive checklist once, using the same spellings as the final comparison."""
    required = {}
    if not wishes.strip() or not variants:
        return required
    requested = variants[0].get("required", [])
    if not parts and (cast := blocks.group_tag(wishes)):
        requested = [cast, *requested]
    for raw in visual_tags(requested):
        tag = normalize(raw)
        if tag and key(tag) not in QUALITY_TAGS:
            required.setdefault(key(tag), tag)
    return required


EXCLUSIVE = ({"indoors", "outdoors"}, {"day", "night"}, {"from_above", "from_below"},
             {"from_front", "from_behind"}, {"close-up", "wide_shot"},
             {"close-up", "full_body"}, {"full_body", "upper_body"})
POSES = {"standing", "sitting", "kneeling", "lying", "squatting"}
CAST = re.compile(r"(\d{1,3})(girls?|boys?|women|men|woman|man)")


def conflicts_with_scene(tag, seen, single):
    if any(tag in group and group & seen for group in EXCLUSIVE):
        return True
    if single and tag in POSES and POSES & seen:
        return True
    if tag not in {"solo", "no_humans", "multiple_girls", "multiple_boys"} and not CAST.fullmatch(tag):
        return False
    cast = seen | {tag}
    if "no_humans" in cast and (any(CAST.fullmatch(t) for t in cast) or {"multiple_girls", "multiple_boys"} & cast):
        return True
    counts = {}
    for t in cast:
        if match := CAST.fullmatch(t):
            group = "girls" if match[2] in {"girl", "girls", "woman", "women"} else "boys"
            if group in counts:
                return True
            counts[group] = int(match[1])
    return (any(n == 1 and "multiple_" + group in cast for group, n in counts.items())
            or "solo" in cast and (sum(counts.values()) > 1 or bool({"multiple_girls", "multiple_boys"} & cast)))


def prompt_edits(parts, variants, protected, *, block=False, vocabulary=None, quality="", wishes="",
                 detail=None, token_count=None):
    """Canonicalize exact aliases only, preserving free phrases and original input."""
    normalize = vocabulary.normalize if vocabulary else str.strip
    context = {key(normalize(part)) for part in parts} if block else set()
    misplaced = blocks.environment_conflicts(parts) if block == "environment" else None
    final = block == "prompt_tags"
    shared = ()
    if final:
        required = required_tags(variants, wishes, parts, normalize)
    elif block and wishes.strip() and variants:
        shared = variants[0].get("required", ())
        if block == "character_tags" and (cast := blocks.group_tag(wishes)):
            shared = (cast, *shared)
    if detail:
        essential = {key(normalize(t)) for t in blocks.unpack(block, {"tags": shared}, parts)}
    if block:
        # Compare weighted source tags by name while preserving their exact syntax in the UI.
        for item in [*parts, *re.split(r"[,\n]", quality)]:
            text = item.strip()
            weighted = re.fullmatch(r"\(([^()]+?)(?::[+-]?\d*\.?\d+)?\)", text)
            context.add(key(normalize(weighted[1] if weighted else text)))
        context.update(QUALITY_TAGS)
    output = []
    for variant in variants:
        additions = []
        seen = context.copy()
        entries = blocks.unpack(block, variant, parts, shared) if block else variant["add"]
        if block:
            # Compare before conflict resolution so optional additions cannot
            # displace the subject, its action or an explicitly named object.
            if final and not wishes.strip() and variant.get("focus"):
                cue = key(variant["focus"])
                entries = (item for item in entries if key(item) != cue)
            entries = visual_tags(entries)
            if final:
                entries = [*required.values(), *entries]
            tags = seen | {key(tag) for tag in entries}
            total = sum(int(m[1]) for tag in tags if (m := CAST.fullmatch(tag)))
            single = total <= 1 and ("solo" in tags or total == 1) and not {"multiple_girls", "multiple_boys"} & tags
        for raw in entries:
            text = normalize(raw.strip())
            name = key(text)
            if not text or name in seen or block and conflicts_with_scene(name, seen, single):
                continue
            if misplaced and misplaced.search(text):
                continue
            if block in blocks.DIRECTIONS and block != "character_tags" and (
                    CAST.fullmatch(name) or name in {"solo", "no_humans", "no_people", "multiple_girls", "multiple_boys"}):
                continue
            if block:
                seen.add(name)
            additions.append(dict(tag=text))
        pending = Counter() if block else Counter(variant["remove"])
        removed = []
        for i in reversed(range(len(parts))):
            tag = parts[i]
            if i not in protected and pending[tag]:
                removed.append(i)
                pending[tag] -= 1
        removed.reverse()
        description = variant.get("description", "").strip()
        if block in blocks.DIRECTIONS:
            description = blocks.block_description(block, description, single)
        if (block and key(description) in seen) or (misplaced and misplaced.search(description)):
            description = ""
        edit = dict(add=additions, remove=removed, why="", description=description)
        if detail:
            # unpack places the shared wishes before all other suggestions.
            required_count = sum(key(item["tag"]) in essential for item in additions)
            blocks.fit_detail(edit, block, detail, token_count, required_count)
        if final and required:
            missing = [tag for name, tag in required.items() if name not in seen]
            if missing:
                edit["why"] = "Конфликт с другими тегами. Не добавлено — " + ", ".join(missing)
        output.append(edit)
    return output


# Negative conditioning uses defect phrases and selected categories.
NEGATIVE_GROUPS = {
    "quality": "worst quality, low quality, lowres, blurry, out of focus, oversaturated, washed out, "
               "overexposed, underexposed, flat lighting, poor detail, noise",
    "anatomy": "bad anatomy, bad proportions, bad hands, malformed hands, extra fingers, missing fingers, "
               "fused fingers, extra arms, missing arms, extra legs, extra limbs, missing limbs, "
               "deformed feet, long neck, distorted face, asymmetrical eyes, cross-eyed, twisted limbs",
    "composition": "cropped, out of frame, cut off head, cut off feet, tilted horizon, bad perspective, "
                   "cluttered background, duplicate subject, extra people, multiple girls, multiple boys, "
                   "poor composition, blurry background, empty background, occluded face, split screen",
    "artifacts": "jpeg artifacts, compression artifacts, pixelation, aliasing, color banding, chromatic aberration, "
                 "glitch, distorted objects, floating objects, duplicate objects, unnatural shadows, "
                 "inconsistent reflections, warped architecture, fused objects, broken lines, motion blur",
    "text": "text, watermark, signature, username, logo, artist name, caption, subtitles, speech bubble, "
            "unreadable text, gibberish, fake lettering",
}
NEGATIVE_MODES = {
    "basic": "Produce broadly useful exclusions. Do not assume a specific scene or object.",
    "context": "Prioritize defects likely in this specific scene, with its subjects, pose and framing.",
    "refine": "Improve the existing negative prompt. Keep useful exclusions, removing only clear conflicts and repeats.",
}


def exclusion_key(value):
    return key(re.sub(r":[+-]?[\d.]+\s*$", "", value.strip().strip("()[] ")))


def negative_request(data):
    parts, protected, mode, strength, count = validate_request(data, NEGATIVE_MODES)
    protected.update(i for i, p in enumerate(parts) if re.search(r"[{}\[\]()<>|\\]|__.+__|\b(?:BREAK|AND)\b", p))
    categories = data.get("categories")
    if not isinstance(categories, list) or not categories or not all(isinstance(c, str) and c in NEGATIVE_GROUPS for c in categories):
        raise ValueError("Выберите хотя бы одну категорию исключений.")
    for field, cap in (("positive", 32000), ("inherited", 16000), ("instruction", 1200)):
        if not isinstance(data.get(field, ""), str) or len(data.get(field, "")) > cap:
            raise ValueError("Слишком длинная инструкция или контекст.")
    positive = data.get("positive", "").strip()
    instruction = data.get("instruction", "").strip()
    if mode == "context" and not positive:
        raise ValueError("Добавьте позитивный промпт или выберите базовый режим.")
    if mode == "refine" and not any(p.strip() for p in parts):
        raise ValueError("Для улучшения нужен исходный негативный промпт.")
    # Check every branch, even when the model only sees a shortened context.
    conflicts = {exclusion_key(p) for p in re.split(r"[,{}\n|]", positive)}
    inherited = {exclusion_key(p) for p in re.split(r"[,{}\n|]", data.get("inherited", ""))}
    words = " " + re.sub(r"[^\w]+", " ", positive.lower().replace("_", " ")) + " "
    if re.search(r"\b(?:blur(?:ry|red)?|bokeh|depth of field)\b|размыти|боке", words):
        conflicts.update(("blurry", "out_of_focus", "blurry_background"))
    if re.search(r"\b(?:close up|portrait|headshot|upper body|cropped)\b|портрет|крупны[йм] план", words):
        conflicts.update(("cropped", "cut_off_feet", "out_of_frame"))
    if re.search(r"\b(?:text|lettering|sign|signboard|poster|subtitles|caption|speech bubble)\b|надпис|текст|вывеск", words):
        conflicts.add("text")
    if re.search(r"\b(?:[2-9]\d*|multiple) ?(?:girls|boys|people)|\b(?:crowd|group|couple|char[23])\b", words):
        conflicts.update(("multiple_girls", "multiple_boys", "extra_people"))
    if "1girl" in conflicts and "1boy" in conflicts:
        conflicts.add("extra_people")
    if re.search(r"\b(?:pixel art|pixelated)\b", words):
        conflicts.update(("pixelation", "lowres"))
    # Interleave the categories so short suggestions aren't biased toward the first group.
    groups = [tags.split(", ") for category, tags in NEGATIVE_GROUPS.items() if category in categories]
    options = [g[i] for i in range(max(map(len, groups))) for g in groups if i < len(g)]
    relevant = []
    if mode != "basic":
        if re.search(r"\b(?:hands?|holding|fingers?|gripping)\b|рук|держит", words):
            relevant.extend(("bad hands", "extra fingers", "missing fingers", "fused fingers"))
        if " full body " in words:
            relevant.extend(("cropped", "out of frame", "cut off feet"))
        if " solo " in words:
            relevant.append("extra people")
        if re.search(r"\b(?:portrait|face|close up)\b|портрет", words):
            relevant.extend(("distorted face", "asymmetrical eyes"))
        if " no humans " in words or (" scenery " in words and not re.search(r"\d(?:girl|boy)|char[123]", words)):
            anatomy = set(NEGATIVE_GROUPS["anatomy"].split(", "))
            options = [tag for tag in options if tag not in anatomy]
    if "artifacts" in categories:
        if data.get("field") == "video":
            options.extend(("flicker", "temporal inconsistency", "jitter", "frame duplication", "unnatural motion"))
        if mode != "basic":
            for subject in ("sword", "gun", "bow", "guitar", "umbrella", "staff", "knife", "weapon", "wheel"):
                if f" {subject} " in words:
                    issues = ["malformed " + subject, "duplicate " + subject]
                    options.extend(issues)
                    relevant.extend(issues)
    excluded = conflicts | inherited
    if mode == "refine":
        excluded = excluded | {exclusion_key(p) for p in parts}
    choices = [tag for tag in options if key(tag) not in excluded]
    relevant = [tag for tag in relevant if tag in choices]
    limit = min(len(choices), 3 + round(strength * .21))
    payload = dict(categories=categories, examples=choices, relevant=relevant, instruction=instruction)
    if mode != "basic":
        payload["positive"] = positive[:4400]
    if mode == "refine":
        payload.update(existing=[p for i, p in enumerate(parts) if i in protected or exclusion_key(p) not in conflicts])
    cloud = data.get("provider") == "openai"
    structure = 'a JSON object with a "variants" array' if cloud else "a JSON array"
    remove_rule = "" if cloud else ' Always return "remove":[].'
    prompt = f"""Choose negative prompt tags for image or video generation. {NEGATIVE_MODES[mode]}
Return {structure} with {count} distinct variants. For each, "add" is a balanced list of {limit} distinct
short English defect tags in the selected categories, most important first. Prioritize relevant tags.
Prefer established SDXL negative tags from examples. Only invent a phrase when it describes a specific
visual defect of something visible in the positive prompt. Never use generic filler.{remove_rule}
"why" is a short explanation in Russian. Detail level {strength}/100. Follow the user's instruction.
Never suppress requested visual features. Avoid redundant tags. For landscapes avoid human anatomy.
Do not repeat any tag, including existing tags. End the list early when needed. Explain only the intended visual effect.
""" + json.dumps(payload, ensure_ascii=False).replace("<|", "< |")
    return prompt, protected, choices, limit, conflicts | inherited


def negative_edits(data, variants, protected, choices, limit, conflicts):
    output = []
    cuts, seen = set(), set()
    if data["mode"] == "refine":
        for i, part in enumerate(data["parts"]):
            name = exclusion_key(part)
            if i not in protected and (name in seen or name in conflicts):
                cuts.add(i)
            seen.add(name)
    # Respect unchecked categories, locked exclusions and positive features.
    # Free-form defects outside the example vocabulary remain valid.
    blocked = {key(t) for group in NEGATIVE_GROUPS.values() for t in group.split(", ")}
    blocked.difference_update(map(key, choices))
    blocked.update(conflicts | seen)
    for variant in variants:
        tags = {}
        for value in variant["add"]:
            tag = value.strip()
            name = exclusion_key(tag)
            if name and name not in blocked:
                tags.setdefault(name, dict(tag=tag))
        output.append(dict(add=list(tags.values())[:limit], remove=sorted(cuts), why=variant["why"]))
    return output


def read_reply(process, guard, timeout):
    """Drain stdout as it arrives. stderr is redirected separately to avoid pipe deadlock."""
    expired = threading.Event()

    def expire():
        expired.set()
        process.kill()

    timer = threading.Timer(timeout, expire)
    timer.start()
    output = bytearray()
    loop = False
    try:
        with process.stdout as stream:
            while chunk := stream.read1(4096):
                if guard and guard.feed(chunk):
                    loop = True
                    process.kill()
                    break
                output.extend(chunk)
        process.wait()
    finally:
        timer.cancel()
        timer.join()
        if process.poll() is None:
            process.kill()
            process.wait()
    if expired.is_set():
        raise ValueError("Ассистент не успел ответить. Выберите один вариант или сократите промпт.")
    return output, loop


class Assistant:
    """Reserve the local generation slot across both attempts of a request."""
    def __init__(self, root, lock):
        self.folder = root / "control_runtime" / "models" / "prompt"
        self.exe = root / "control_runtime" / "llama-b13504" / "llama-completion.exe"
        self.lock = lock
        self.active = None
        self.cancelled = False

    def model_catalog(self):
        catalog = {}
        for directory, subdirs, files in os.walk(self.folder):
            folder = Path(directory)
            subdirs[:] = [d for d in subdirs if not d.startswith(".") and
                          not (folder / d).is_symlink() and not os.path.isjunction(folder / d)]
            sizes = {}
            for name in files:
                if not name.lower().endswith(".gguf") or name.lower().startswith((".", "mmproj")):
                    continue
                path = folder / name
                try:
                    if path.is_symlink() or not path.is_file():
                        continue
                    with path.open("rb") as stream:
                        if stream.read(4) == b"GGUF":
                            sizes[name] = os.fstat(stream.fileno()).st_size
                except OSError:
                    continue
            for name, size in sizes.items():
                match = GGUF_SHARD.fullmatch(name)
                if match:
                    prefix, number, total = match.groups()
                    count = int(total)
                    if number != "00001" or not 1 <= count <= len(sizes):
                        continue
                    parts = [f"{prefix}-{i:05d}-of-{total}{name[-5:]}" for i in range(1, count+1)]
                    if any(part not in sizes for part in parts):
                        continue
                    size = sum(sizes[part] for part in parts)
                key = (folder / name).relative_to(self.folder).as_posix()
                catalog[key] = size
        return dict(sorted(catalog.items(), key=lambda item: (item[0] != DEFAULT_MODEL, item[0].casefold())))

    def models(self):
        return list(self.model_catalog())

    def select_model(self, name):
        available = self.models()
        if not available:
            raise ValueError("Добавьте языковую модель GGUF в папку моделей и обновите список.")
        if name is None:
            name = available[0]
        if not isinstance(name, str) or name not in available:
            raise ValueError("Выбранная модель недоступна. Обновите список и выберите другую.")
        return self.folder / name

    def cancel(self, request=None):
        with self.lock:
            if self.active is None:
                return
            token, stop, gpu = self.active
            if (request is None and gpu) or request == token:
                self.cancelled = True
                if stop is not None:
                    stop()

    def _run_attempt(self, args, guard, directory, deadline):
        with tempfile.TemporaryFile(dir=directory) as errors:
            with self.lock:
                token, _, gpu = self.active
                if self.cancelled:
                    raise ValueError("Работа ассистента прервана.")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ValueError("Ассистент не успел ответить. Сократите промпт и повторите.")
                process = subprocess.Popen(args, cwd=self.exe.parent, stdin=subprocess.DEVNULL,
                                           stdout=subprocess.PIPE, stderr=errors,
                                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                def stop():
                    process.kill()
                    process.wait(timeout=10)

                self.active = (token, stop, gpu)
            stdout, loop = read_reply(process, guard, remaining)
            with self.lock:
                self.active = (token, None, gpu)
                if self.cancelled:
                    raise ValueError("Работа ассистента прервана.")
            errors.seek(0)
            return stdout, errors.read(), process.returncode, loop

    def improve(self, data, running, *, negative=False, quality="", token_count=None, key_folder=None):
        choices = None
        field = data.get("field")
        block = field if not negative and isinstance(field, str) and field in blocks.TASKS else None
        detail = data.get("detail") if block in blocks.DIRECTIONS else None
        if negative:
            prompt, protected, choices, limit, conflicts = negative_request(data)
            if not choices:
                empty = [dict(add=[], why="Все доступные исключения уже учтены или противоречат промпту.")]
                return dict(variants=negative_edits(data, empty, protected, choices, limit, conflicts))
        provider = data.get("provider", "local")
        remote = None
        if provider == "openai" and key_folder is not None:
            remote = openai.Request(key_folder, data.get("model"))
        elif provider == "local":
            model = self.select_model(data.get("model"))
            if not self.exe.is_file():
                raise ValueError("Проверьте файлы llama.cpp в control_runtime.")
        else:
            raise ValueError("Этот источник недоступен для выбранной операции.")
        token = data.get("request")
        if not isinstance(token, str) or not token:
            raise ValueError("Не указан номер запроса.")
        with tempfile.TemporaryDirectory(prefix="genesect-prompt-") as directory:
            path = Path(directory) / "prompt.txt"
            rules = Path(directory) / "edit.gbnf"

            def generate(text, grammar_text, tokens, temp, retry=False):
                if remote:
                    return remote.generate(text, block, detail, count, cues, checklist, bool(parts or context))
                path.write_text(text, encoding="utf-8", newline="\n")
                rules.write_text(grammar_text, encoding="utf-8", newline="\n")
                args = [str(self.exe), "-m", str(model), "-f", str(path), "--offline", "--no-warmup",
                        "--conversation", "--single-turn", "--jinja", "--reasoning", "off",
                        "--no-display-prompt", "--no-escape", "--simple-io",
                        "--grammar-file", str(rules), "--no-context-shift",
                        "--temp", temp, "--top-p", "0.9",
                        "-c", "12288", "-n", str(tokens), "-ngl", "auto" if gpu else "0"]
                if negative:
                    args += ["--dry-multiplier", "1.5", "--dry-sequence-breaker", "none",
                             "--dry-penalty-last-n", "80"]
                else:
                    # In a batch built from one brief the previous scene falls
                    # outside the usual DRY window. Penalize copied sequences,
                    # while leaving short recurring subject tags available.
                    shared_brief = block and directed and data["count"] > 1
                    history = "1024" if shared_brief else ("192" if retry else "96")
                    args += ["--dry-multiplier", "1.7" if retry else "1.0", "--dry-sequence-breaker", "none",
                             "--dry-allowed-length", "6" if shared_brief else "4", "--dry-penalty-last-n", history]
                if not gpu:
                    args += ["--device", "none"]
                guard = None if negative or block else EditLoop(data["parts"], protected)
                stdout, stderr, code, loop = self._run_attempt(args, guard, directory, deadline)
                if loop:
                    return None
                variants = self._decode(stdout, stderr, code, model, data["count"])
                if block == "prompt_tags":
                    try:
                        variants = [blocks.flatten_scene(v) if "scene" in v else v for v in variants]
                    except (KeyError, TypeError) as exc:
                        raise ValueError("Не удалось разобрать сцену. Повторите запрос.") from exc
                return variants

            with self.lock:
                if self.active:
                    raise ValueError("Ассистент уже обрабатывает запрос. Попробуйте через несколько секунд.")
                gpu = not remote and not running()
                self.active = (token, remote.cancel if remote else None, gpu)
                self.cancelled = False
            try:
                deadline = time.monotonic() + REQUEST_TIMEOUT
                if remote and negative:
                    variants = remote.negative(prompt, data["count"], limit)
                    return dict(variants=negative_edits(data, variants, protected, choices, limit, conflicts))
                if remote and not block:
                    payload, protected = edit_payload(data, local_context=False)
                    variants = remote.edit(payload, data["count"])
                    return dict(variants=prompt_edits(data["parts"], variants, protected))
                cues = remaining = None
                suggestions = ()
                wishes = ""
                if block:
                    parts, count, context, wishes = validate_block(data)
                    vocabulary = danbooru.load(self.folder)
                    cues = blocks.variant_cues(block, count, parts=parts, context=context, wishes=wishes,
                                               directed=bool(remote and parts))
                if block == "prompt_tags":
                    if wishes:
                        suggestions = vocabulary.hints(wishes, parts)
                    used = token_count(", ".join(parts)) if token_count else None
                    if used is not None:
                        remaining = blocks.FINAL_CLIP_LIMIT - used
                if remote:
                    prompt = openai.brief(block, parts, context, wishes, cues, remaining, suggestions)
                    protected = set(range(len(parts)))
                    limit = None
                elif not negative:
                    prompt, protected = build_request(data, cues=cues, remaining=remaining, suggestions=suggestions)
                    limit = None
                directed = bool(block and (data.get("custom_context", "").strip() or wishes
                                           or block == "prompt_tags" and data["parts"]))
                checklist = blocks.checklist_limit(wishes, block, detail)
                schema = None if remote else grammar(data["count"], limit, choices, data["parts"], protected, block=block,
                                 directed=directed, cues=cues,
                                 checklist=checklist, detail=detail)
                budget = 400 * data["count"] if negative else response_budget(data, protected)
                temperature = "0.92" if block else ("0.3" if negative else "0.68")
                if not negative and not block and data.get("instruction", "").strip() and data["count"] == 1:
                    temperature = "0.2"
                if block == "prompt_tags":
                    variants = generate(prompt, schema, budget, temperature)
                    edits = prompt_edits(data["parts"], variants, protected, block=block, vocabulary=vocabulary,
                                         quality=quality, wishes=wishes)
                    unique = {}
                    for edit in edits:
                        tags = frozenset(key(item["tag"]) for item in edit["add"])
                        if blocks.usable(edit, optional_description=True):
                            unique.setdefault(tags or edit["description"].casefold(), edit)
                    if not unique:
                        raise ValueError("Модель не предложила новых деталей. Попробуйте ещё раз.")
                    return dict(variants=list(unique.values()))

                candidates = {}
                minimum = max(2, blocks.TARGETS[block][0] // 2) if block else 2
                if detail:
                    minimum = max(2, blocks.DETAILS[detail][block][0] - 1)
                for attempt in range(2):
                    hint = ""
                    if attempt:
                        if block:
                            hint = ("Invent fresh ideas. Use actual visual nouns for the tags, never descriptions "
                                    "of what the fields mean. Each tag should have one to three words.\n")
                        else:
                            hint = ("Avoid cycles. List each new tag once and never remove more copies "
                                    "than the source contains. Finish each list as soon as the edit is complete.\n")
                        temperature = "0.45"
                    variants = generate(hint + prompt, schema, budget, temperature, attempt)
                    if variants is None:
                        if attempt:
                            raise ValueError("Модель дважды зациклилась. Измените инструкцию или выберите другую модель.")
                        continue
                    if not block:
                        break
                    edits = prompt_edits(data["parts"], variants, protected, block=block,
                                         vocabulary=vocabulary, wishes=wishes, quality=quality,
                                         detail=detail, token_count=token_count)
                    # Preserve the three approaches even if a retry repairs only one slot.
                    for slot, edit in enumerate(edits):
                        if not blocks.usable(edit, optional_description=True) or blocks.repetitive_tags(edit["add"]):
                            continue
                        tags = frozenset(key(item["tag"]) for item in edit["add"])
                        previous = len(candidates[slot][0]) if slot in candidates else 0
                        if previous >= minimum or len(tags) <= previous:
                            continue
                        if not any(tags == seen for seen, _ in candidates.values()):
                            candidates[slot] = tags, edit
                    complete = len(candidates) == count and all(len(tags) >= minimum for tags, _ in candidates.values())
                    if complete or attempt or remote:
                        # A detailed input can already contain most proposed tags.
                        if not candidates:
                            raise ValueError("Модель не предложила новых деталей. Попробуйте ещё раз.")
                        return dict(variants=[candidates[i][1] for i in sorted(candidates)])
            finally:
                with self.lock:
                    self.active = None
        if negative:
            return dict(variants=negative_edits(data, variants, protected, choices, limit, conflicts))
        return dict(variants=prompt_edits(data["parts"], variants, protected))

    @staticmethod
    def _decode(stdout, stderr, returncode, model, count):
        if returncode:
            if b"too long" in stderr or b"exceeds" in stderr:
                raise ValueError("Промпт не помещается в контекст модели. Сократите его и повторите.")
            if b"failed to load model" in stderr.lower() or b"chat template" in stderr.lower() and b"error" in stderr.lower():
                raise ValueError(f"Не удалось загрузить {model.stem}. Проверьте совместимость модели с llama.cpp.")
            raise ValueError(f"Работа {model.stem} прервана. Если запущена генерация, повторите после её завершения.")
        try:
            text = stdout.decode("utf-8").strip()
            variants, _ = json.JSONDecoder().raw_decode(text)
            if not isinstance(variants, list) or len(variants) != count:
                raise ValueError()
        except ValueError:
            raise ValueError(f"Не удалось разобрать ответ {model.stem}. Повторите запрос или выберите другую модель.")
        return variants
