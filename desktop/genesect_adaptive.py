"""Independent prompt path for non-Illustrious image profiles."""
import http.client
import json
from pathlib import Path
import random
import re
import tempfile
import time

import genesect_directions as cues
import genesect_openai as cloud

# Soft word targets per complete image and response token ceilings per variant.
STYLES = {
    "krea2": (110, 520,
              "Use natural English sentences. State the visual medium, subject and action first. "
              "Describe placement, camera angle, lighting, texture and color with concrete details. "
              "Preserve requested lettering exactly in quotes. Avoid tag lists, quality scores and weights.",
              "Use only specific unwanted visual traits in plain language."),
    "sd15": (32, 180, "Lead with the subject. Use compact comma-separated visual keywords, one pose, one setting and a medium. Avoid nested weights.",
             "Short artifact keywords relevant to this subject."),
    "sdxl": (65, 300, "Use a natural caption with concrete keywords. Establish subject, composition, focal length or medium, light and surface detail. Avoid tag scores.",
             "Short specific unwanted visual traits and artifacts."),
    "pony": (45, 260, "Use 8 to 14 short comma-separated anime tags. Start with a count tag like 1girl, 1boy or no humans. Give distinguishing attributes, expression and interaction. No prose or numeric inventories. Use source_anime, source_cartoon or source_furry only when requested. Quality scores are handled separately.",
             "Only unwanted traits or sources, no positive score string."),
    "anima": (105, 480,
              "Prefer a few relevant lowercase tags followed by clear English sentences. Use spaces in multiword tags. "
              "For figures, put count tags before character and series names, then any user-supplied @artist and general tags. "
              "Never invent an artist. For scenery or objects alone, omit character tags. "
              "Use two or more sentences when writing pure prose. In prose, capitalize names normally and tie each "
              "subject's distinguishing traits to its position and action. Make spatial relationships explicit.",
              "Describe concrete defects, e.g. blurry, jpeg artifacts. Avoid score tags."),
    "moss_image": (230, 900, "Write connected visual prose, no weighted syntax or tag lists. Establish medium, framing and depth. Anchor each subject by position and appearance. Describe gaze, gestures, interactions, background, atmosphere, light and material. For requested lettering preserve exact characters in quotes, specify placement and typography. Never invent lettering.",
                   "The default is empty. On request give only specific unwanted visual artifacts, in plain language."),
}
TASKS = {
    "prompt_tags": "Compose a complete image, integrating supplied blocks into one coherent scene.",
    "base_tags": "Describe only the medium, rendering style and overall palette.",
    "character_tags": "Design the character only: silhouette, distinctive features, clothing and expression.",
    "scene_tags": "Describe action, interaction, body positions and camera angle only.",
    "environment": "Describe the environment only: location, depth, time, weather and light. No characters.",
}
LENSES = {
    "character_tags": (cues.CHARACTERS, cues.OUTFITS, cues.DETAILS),
    "environment": (cues.ENVIRONMENTS, cues.FEATURES, cues.LIGHT),
    "scene_tags": (cues.FLEX, cues.FRAMING),
    "base_tags": (cues.LIGHT, ("ink engraving", "gouache", "cinematic photography", "pastel", "paper collage")),
}
SCORES = "score_9, score_8_up, score_7_up, score_6_up, score_5_up, score_4_up"

# Fragments are inserted alongside the other blocks. Keep their context out of the output.
ANIMA_BLOCKS = {
    "character_tags": "Use compact lowercase tags for one subject or a short clause per subject. "
                      "Keep each subject's features and expression together. Omit actions, setting, camera and art style.",
    "scene_tags": "Start with the requested camera view if specified. Describe the action in a short clause. "
                  "Refer to participants by position or pronoun only. Keep the requested action and framing in every variant. "
                  "Exclude names, count tags, professions, appearance, clothes, setting, lighting and style.",
    "environment": "Use a short visual description with concrete spatial details. Vary the surroundings, depth, "
                   "weather or lighting within the requested setting. Omit people, poses, actions and art style.",
    "base_tags": "Use short lowercase tags separated by commas. Include @artist only if supplied by the user. "
                 "Omit subjects, actions, locations and camera directions.",
}


def anima_block(data):
    return data["prompt_profile"] == "anima" and data.get("field") in ANIMA_BLOCKS


def brief(data, negative):
    profile, field = data["prompt_profile"], data.get("field")
    words, budget, style, defects = STYLES[profile]
    count = data.get("count")
    parts, locked = data.get("parts", []), data.get("locked", [])
    if any(not isinstance(data.get(k, ""), str) for k in ("instruction", "custom_context", "field", "mode", "detail")):
        raise ValueError("Проверьте описание задачи.")
    if (type(count) is not int or not 1 <= count <= 3 or not isinstance(parts, list)
            or not all(isinstance(s, str) for s in parts) or not isinstance(locked, list)
            or not all(type(i) is int and 0 <= i < len(parts) for i in locked)):
        raise ValueError("Проверьте параметры запроса.")
    context = {k:data[k] for k in ("instruction", "custom_context", "positive", "negative", "inherited", "categories",
                                    "parts", "mode", "strength", "characters", "base") if data.get(k)}
    block = not negative and anima_block(data)
    if block:
        reference = [context.pop(k) for k in ("parts", "custom_context") if k in context]
        if reference:
            context["reference_only_do_not_repeat"] = reference
    else:
        context["keep_verbatim"] = [parts[i] for i in locked]
    if len(json.dumps(context, ensure_ascii=False)) > 32000:
        raise ValueError("Сократите контекст для ассистента.")
    task = TASKS.get(field, "Improve the supplied image prompt following mode and strength. Preserve intent and locked phrases.")
    if field not in TASKS and not negative:
        task += " " + {
            "detail": "Add concrete details without changing the action.",
            "composition": "Refine framing, depth and the relative positions.",
            "light": "Refine light sources, color and shadows.",
            "mood": "Develop the requested atmosphere.",
            "clean": "Remove redundancy and contradictions.",
            "creative": "Explore fresh visual interpretations within the brief.",
            "translate": "Translate into concise English using the target format.",
        }.get(data.get("mode"), "")
    if negative:
        task = "Write only the negative prompt. Respect selected categories. Do not exclude requested elements or repeat inherited exclusions. " + defects
        style = ""
        words, budget = min(words, 32), 180
    elif field in LENSES:
        factor = {"low":.15, "medium":.33, "high":.6}.get(data.get("detail"), .33)
        words, budget = max(6, round(words*factor)), max(256, round(budget*factor))
    if block:
        style = ANIMA_BLOCKS[field]
    elif profile == "anima" and not negative and data.get("variant") == "aesthetic":
        style += " Aesthetic version: omit quality and score tags."
    if field in LENSES and not negative and not block:
        style = "Use the target format only for the requested block. Other blocks are context only. " + style
    # Even optional camera cues can override an explicit view in a short fragment.
    guided_block = block and bool(data.get("instruction"))
    if not negative and field in TASKS and not guided_block:
        pools = LENSES.get(field, (cues.ENVIRONMENTS, cues.FRAMING, cues.LIGHT, cues.CHARACTERS))
        if parts or context.get("instruction") or data.get("custom_context"):
            pools = {
                "character_tags": (cues.OUTFITS, cues.DETAILS),
                "environment": (cues.FEATURES, cues.LIGHT),
                "base_tags": LENSES["base_tags"],
                "scene_tags": (cues.FRAMING, ("a moment of surprise", "precise hand gestures", "a pause in motion",
                                                "a shared glance", "conflicting expressions", "overlapping silhouettes")),
            }.get(field, (cues.FRAMING, cues.LIGHT))
        context["optional_inspiration_by_variant"] = [
            [random.choice(pool) for pool in random.sample(pools, min(i if context.get("instruction") else i+1, len(pools)))]
            for i in range(count)]
    length = f"Usually {max(4,words//3)} words, at most {words} each."
    if block:
        rules = (f"Write {count} distinct English fragments for one block of an image prompt. {task} {style} "
                 "Other blocks are context only. Never copy them into the fragment. "
                 "Follow the user instruction within this block in every variant. Vary only unspecified details in this block. "
                 "Use spaces in multiword tags. "
                 f"Omit quality and score tags. {length} Return only the fragments without explanations. ")
        if not guided_block:
            rules += "Use each optional idea only in its assigned variant if relevant. "
    else:
        rules = (f"Create {count} distinct English image prompt(s). {task} {style} "
                 f"Use only visible details. {length} Stop once complete. "
                 "Keep literal text in its original language. Never add people to a still life. Avoid contradictions or repetition. "
                 "User wishes override inspiration. Preserve counts and identities. Vary unspecified choices substantially. "
                 "Return only finished prompts without explanations. ")
    if negative:
        examples = {"quality":"low resolution, blurry edges", "anatomy":"extra fingers, distorted limbs",
                    "composition":"cropped subject, tilted horizon", "artifacts":"jpeg artifacts, banding",
                    "text":"stray lettering, watermark"}
        categories = data.get("categories", list(examples))
        if not isinstance(categories, list) or not all(isinstance(k, str) and k in examples for k in categories):
            raise ValueError("Проверьте категории негативного промпта.")
        context["examples_by_category"] = {k:examples[k] for k in categories}
        if "positive" in context:
            context["protected_scene_do_not_output"] = context.pop("positive")
        rules = (f"Write {count} different English negative prompts. {task} "
                 "Each prompt is a short comma-separated list of undesirable visual defects to suppress. "
                 "Name defects directly. Never use negation (no, without, avoid), praise, or a scene description. "
                 "The protected scene is only for relevance. Never copy or exclude its subjects or intended effects. "
                 "Follow the user instruction. Keep locked exclusions. Output only the requested lists. ")
    if not negative and profile in ("sd15","pony"):
        rules += " Each entry between commas is a standalone visual keyword or noun phrase of up to three words. Example syntax: solo, freckles, green jacket, running, rain, city park, overcast. "
    if data.get("provider") == "openai":
        if block:
            rules += "Check that every fragment contains only details belonging to the requested block."
        else:
            rules += "Check every variant against the brief, especially spatial relations, before returning the structured response."
    elif block:
        rules += 'Return a JSON array of objects with focus and prompt. Each prompt contains only the requested fragment.'
    elif negative:
        rules += 'Return a JSON array of objects with focus and prompt. Each prompt contains defects only.'
    else:
        rules += ('Return a JSON array of objects. Each object has a focus and a "prompt", a polished English prompt. '
                  'Use normal spaces and punctuation. No labels or markdown. All variants must independently include every requested attribute, color and relation. '
                  'Use each optional idea only in its assigned variant, if it fits. Never copy example text.')
    return rules, json.dumps(context, ensure_ascii=False), count * max(300, budget) + 128


def remote_generate(remote, rules, prompt, count, budget):
    remote.check()
    state = cloud.settings(remote.folder, "access", {})
    key = cloud.resolve_key(remote.folder, "openai", {"access":"saved" if state["saved"] else "env"})
    schema = cloud._object({"variants":dict(type="array", items={"type":"string"}, minItems=count, maxItems=count)})
    payload = dict(model=remote.model, store=False, instructions=rules, input=prompt, max_output_tokens=budget,
                   text={"format":dict(type="json_schema", name="image_prompts", strict=True, schema=schema)})
    try:
        remote.connection.connect()
        remote.check()
        remote.connection.request("POST", "/v1/responses", json.dumps(payload).encode(),
                                  {"Content-Type":"application/json", "Authorization":"Bearer "+key})
        with remote.connection.getresponse() as response:
            raw = response.read(cloud.MAX_BYTES + 1)
            remote.check()
            if response.status != 200:
                raise ValueError(cloud._error(response.status, raw))
            body = json.loads(raw)
            if body["status"] != "completed" or len(raw) > cloud.MAX_BYTES:
                raise ValueError("OpenAI не завершил ответ.")
            text = "".join(p["text"] for msg in body["output"] if msg["type"] == "message"
                           for p in msg["content"] if p["type"] == "output_text")
            return json.loads(text)["variants"]
    except (OSError, http.client.HTTPException, KeyError, TypeError, json.JSONDecodeError):
        remote.check()
        raise ValueError("Не удалось получить промпты от OpenAI.") from None
    finally:
        remote.connection.close()


def local_generate(assistant, data, rules, prompt, budget, gpu):
    model = assistant.select_model(data.get("model"))
    context = json.loads(prompt)
    # A grammar prefix forces the model to continue a random cue, even when it conflicts
    # with a requested view or object. Keep guided Anima ideas optional as in the cloud path.
    if data["prompt_profile"] == "anima" and data.get("instruction") and "examples_by_category" not in context:
        ideas = [["user instruction"]] * data["count"]
    else:
        ideas = context.pop("optional_inspiration_by_variant", [[]] * data["count"])
    negative = "examples_by_category" in context
    block = not negative and anima_block(data)
    if not block and not negative:
        rules += (" Each focus starts an independent scene. Vary unspecified actions, objects and surroundings, "
              "not merely punctuation or camera angle. Never carry invented details over to the next variant.")
    restate = bool(data.get("instruction")) and not negative
    if restate and block:
        rules += " In brief, translate the relevant user instruction into English. Explicitly include it in each prompt."
    elif restate:
        rules += " Before each prompt, restate the user's required details in English in the brief field. Include ALL of them in the prompt itself, in every variant."
    prompt = json.dumps(context, ensure_ascii=False)
    slots = []
    for group in ideas:
        prefix = json.dumps({"focus":", ".join(group) or "free choice"}, ensure_ascii=False)[:-1] + ','
        slots.append(json.dumps(prefix, ensure_ascii=False) + (" brief" if restate else "") + " variant")
    grammar = 'root ::= "[" ' + ' "," '.join(slots) + ' "]"\n'
    if restate:
        grammar += r'brief ::= "\"brief\":\"" ([^"\\\x00-\x1F] | "\\" ["\\nrt])+ "\","' + "\n"
        budget += 128 * data["count"]
    grammar += r"""variant ::= "\"prompt\":\"" [A-Za-z0-9] ([^"\\\x00-\x1F] | "\\" ["\\nrt])+ "\"}"
"""
    if negative:
        rules += " Use short comma-separated defect tags, each one to three words."
    if (negative or data["prompt_profile"] in ("sd15","pony")) and not context.get("keep_verbatim"):
        # Keep small local models from drifting into a long caption for tag-based tasks.
        limit = 8 if negative else 14
        if data.get("field") in LENSES:
            limit = {"low":4, "medium":7, "high":11}.get(data.get("detail"),7)
        grammar = grammar.split("variant ::=")[0]
        grammar += r"""variant ::= "\"prompt\":\"" tag (", " tag){0,MAX} "\"}"
tag ::= word (" " word){0,2}
word ::= [A-Za-z0-9] [A-Za-z0-9]{0,18} | "source_anime" | "source_cartoon" | "source_furry"
""".replace("MAX",str(limit-1))
    with tempfile.TemporaryDirectory(prefix="genesect-adaptive-") as directory:
        path = Path(directory) / "prompt.txt"
        path.write_text(rules + "\nImage brief:\n" + prompt + "\nOnly output the JSON.", encoding="utf8")
        args = [str(assistant.exe), "-m", str(model), "-f", str(path), "--offline", "--no-warmup",
                "--conversation", "--single-turn", "--jinja", "--reasoning", "off", "--no-display-prompt",
                "--no-escape", "--simple-io", "--grammar", grammar, "--no-context-shift", "--temp", "0.62" if data.get("instruction") else "0.85",
                "--top-p", "0.92", "--dry-multiplier", "0.65", "--dry-allowed-length", "6",
                "--dry-penalty-last-n", "384",
                "-c", "12288", "-n", str(budget), "-ngl", "auto" if gpu else "0"]
        if not gpu:
            args += ["--device", "none"]
        stdout, stderr, code, _ = assistant._run_attempt(args, None, directory, time.monotonic()+240)
        rows = assistant._decode(stdout, stderr, code, model, data["count"])
        return [r.get("prompt") if isinstance(r, dict) else None for r in rows]


def distinct(replies):
    accepted, words = [], []
    for value in replies:
        if not isinstance(value, str):
            continue
        tokens = set(re.findall(r"\w+", value.casefold()))
        if not tokens or any(len(tokens & prev) >= .78 * len(tokens | prev) for prev in words):
            continue
        accepted.append(value)
        words.append(tokens)
    return accepted


def variants(data, replies, negative):
    if not isinstance(replies, list) or len(replies) != data["count"]:
        raise ValueError("Неполный ответ ассистента.")
    result, seen = [], set()
    parts, locked = data.get("parts", []), data.get("locked", [])
    tags = negative or data["prompt_profile"] in ("sd15", "pony")
    for value in distinct(replies):
        if not 0 < len(value.strip()) <= 16000:
            continue
        value = re.sub(r"[ \t]+", " ", value.strip(" _")) if tags else value.strip(" _")
        if not re.search(r"[a-zA-Z]{2}", value):
            continue
        supplied = " ".join([data.get("instruction",""), data.get("custom_context",""), *parts]).casefold()
        if data["prompt_profile"] == "anima":
            # Never invent attribution. Aesthetic was trained without score tags.
            value = ", ".join(t.strip() for t in value.split(",") if t.strip()
                              and (not t.strip().lower().startswith(("artist:", "@")) or t.strip().casefold() in supplied)
                              and not (data.get("variant") == "aesthetic" and t.strip().startswith("score_")))
        if data["prompt_profile"] == "pony":
            value = ", ".join(t.strip() for t in value.split(",") if t.strip()
                              and not t.strip().startswith("score_")
                              and (not t.strip().startswith("source_") or t.strip().casefold() in supplied))
        if not negative and data["prompt_profile"] == "pony" and data.get("field") == "prompt_tags":
            value = SCORES + ", " + re.sub(r"^(score_\d+(?:_up)?,\s*)+", "", value)
        if negative:
            protected = str(data.get("positive") or "").casefold()
            inherited = {t.strip().casefold() for t in str(data.get("inherited") or "").split(",")}
            value = ", ".join(t for t in map(str.strip, value.split(",")) if t and t.casefold() not in protected
                              and t.casefold() not in inherited and not re.match(r"^(no|without|avoid|exclude)\b",t,re.I))
        if not value or value.casefold() in seen:
            continue
        seen.add(value.casefold())
        for i in locked:
            value = value.replace(parts[i], "").strip(" ,")
        pieces = value.split(",") if tags else [value]
        if tags:
            pieces = list(dict.fromkeys(t.strip() for t in pieces))
        remove = [] if data.get("field") in TASKS and not negative else [i for i in range(len(parts)) if i not in locked]
        result.append(dict(add=[dict(tag=s.strip()) for s in pieces if s.strip()], why="", replace=True, remove=remove))
    if not result:
        raise ValueError("Ассистент не вернул готовый промпт.")
    return {"variants":result}


def improve(assistant, data, running, negative, folder):
    token = data.get("request")
    if not isinstance(token, str) or not token or data.get("provider", "local") not in ("local", "openai"):
        raise ValueError("Проверьте источник и номер запроса.")
    rules, prompt, budget = brief(data, negative)
    remote = cloud.Request(folder, data.get("model")) if data.get("provider") == "openai" else None
    with assistant.lock:
        if assistant.active:
            raise ValueError("Ассистент уже обрабатывает запрос.")
        gpu = not remote and not running()
        assistant.active = (token, remote.cancel if remote else None, gpu)
        assistant.cancelled = False
    try:
        if remote:
            return variants(data, remote_generate(remote, rules, prompt, data["count"], budget), negative)
        previous = []
        for attempt in range(2):
            try:
                replies = local_generate(assistant, data, rules, prompt, budget, gpu)
                if previous:
                    replies = (distinct(previous + replies) + replies)[:data["count"]]
                if not negative and not attempt and len(distinct(replies)) < data["count"]:
                    previous = replies
                    rules, prompt, budget = brief(data, negative)
                    if anima_block(data):
                        rules += " Make each fragment distinct while staying strictly within this block."
                    else:
                        rules += " Invent alternatives with entirely different unspecified objects, poses and locations."
                    continue
                return variants(data, replies, negative)
            except ValueError as exc:
                if attempt or assistant.cancelled or not any(word in str(exc) for word in ("разобрать", "не вернул")):
                    raise
                rules += " Be concise. Complete every variant."
                budget = min(4200, budget * 2)
    finally:
        with assistant.lock:
            assistant.active = None

