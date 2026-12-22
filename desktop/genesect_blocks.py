"""Free vocabulary prompt writing for the Illustrious constructor."""
from collections import Counter
import json
import random
import re

import genesect_directions as ideas


FINAL_CLIP_LIMIT = 150
FINAL_GROUPS = ("subjects", "action", "environment", "lighting", "composition")
MAX_GROUP_TAGS = 12
FINAL_PLAN = (
    "For each option write scene first, one English sentence showing a single moment (8-16 words). "
    "Then extract concrete tags for the same picture. In subjects name the main person, object or place "
    "or add visible traits of an existing subject. Add action, environment, lighting and composition as needed. "
    "Every option needs new tags. Stop once each detail is clear. Never list permutations of a tag. "
    "Set keep_scene true only if the sentence clarifies who does what or a spatial relationship missing from tags."
)
FINAL_LENGTH_RULE = (
    f"Use {FINAL_CLIP_LIMIT} CLIP tokens as a soft upper limit for each complete prompt, "
    "including the quality prefix, existing text, shared tags, commas and description. "
    "Stop as soon as the scene is clear and the wishes are met. Never pad a prompt to fill the budget. "
    "Omit incidental details first. Exceed the limit only when necessary to preserve the original "
    "or convey an essential requested detail or relationship."
)


TASKS = {
    "base_tags": (
        "Style only. Choose a distinctive medium and compatible mark making, palette, shading or texture. "
        "Vary the technique. Omit artist names, objects, settings and composition."),
    "character_tags": (
        "Character design only. Start with a people tag like 1girl, 1boy or 2girls. Preserve the requested group or design one "
        "individual by default. Give each a recognizable silhouette, role and signature trait. "
        "Use appearance and clothing, omitting action, framing and scenery."),
    "scene_tags": (
        "Action and composition only. Lead with a readable action and its object or partner. "
        "Make pose, gaze, contact and camera angle work together. Keep the existing cast and location. "
        "Omit appearance, scenery and lighting."),
    "environment": (
        "Setting only. Lead with a specific place. Create depth with landmarks at different distances "
        "and a coherent light source, weather or time. Omit people, poses, worn items and camera terms."),
    "prompt_tags": (
        "The current prompt is fixed and will be prepended unchanged. Return only NEW additions "
        "to the same moment. Preserve cast, clothing, action, viewpoint and setting. "
        "For a crowded prompt add just one useful detail. Vary what you emphasize."),
}

FRESH_SCENE = (
    "Imagine each complete picture first. Choose one visual focal point. Give it most of the detail. "
    "Support it with an action, framing, setting and light that belong together. "
    "Build an original scene around even a short wish. Vary composition and visual ideas. "
    "With no wishes invent unrelated subjects and situations."
)

PROSE = {
    "prompt_tags": "Only clarify a spatial relationship or interaction that tags alone cannot convey.",
    "character_tags": "Only for a group, bind each person's traits to the right individual.",
    "scene_tags": "Only clarify an ambiguous interaction, including who acts on whom.",
    "environment": "Only clarify a spatial arrangement or the direction of light.",
}

# Optional associations to vary the model's focus, independent of the grammar.
LENSES = (
    "an unexpected scale", "the trace of a recent event", "a handmade detail",
    "a deliberate contrast", "a fleeting motion", "a tiny personal ritual",
    "a precise geometric rhythm", "an unusual use of a familiar object",
    "a quiet everyday observation", "a theatrical reveal", "a rare craft",
    "a striking silhouette", "a detail from a different era", "a surprising reflection",
    "a contrast of textures", "an inventive practical solution", "an interrupted routine",
    "a dreamlike transformation", "a delicate balance", "natural patterns", "a playful accident",
    "a connection between near and far", "an overlooked corner", "a dramatic shift in light",
)


PROSE_EXAMPLE = "The patched sail casts a triangular shadow across the warped deck."

# Independent prompts for the model's imagination, never a vocabulary constraint.
DIRECTIONS = {
    "base_tags": (
        "retro cel animation", "wet watercolor washes", "European ink comics", "Japanese woodblock prints",
        "impasto oil painting", "two-color risograph", "Art Nouveau ornament", "colored pencil illustration",
        "pixel art", "charcoal on rough paper", "stained glass art", "flat vector poster",
        "gouache illustration", "cut paper collage", "monochrome manga screentones", "airbrush fantasy art",
        "chalk pastel", "minimalist line drawing", "etched copperplate", "linocut print", "art deco graphics",
        "expressive dry brush ink", "lineless digital painting", "psychedelic pop art", "vintage lithography",
        "embroidered textile art", "illuminated manuscript", "vibrant modern animation", "film noir ink",
        "impressionist brushwork", "chiaroscuro painting", "pointillism"),
    "character_tags": ideas.CHARACTERS,
    "scene_tags": ideas.SOLO + ideas.PAIR + ideas.GROUP + ideas.FLEX + ideas.EMPTY,
    "environment": ideas.ENVIRONMENTS,
}
# Bucket 3 includes larger casts. A missing count is not zero.
SCENE_POOLS = {
    0: ideas.EMPTY,
    1: ideas.SOLO + ideas.FLEX,
    2: ideas.PAIR + ideas.FLEX,
    3: ideas.GROUP + ideas.FLEX,
    "multiple": ideas.FLEX,
    None: ideas.SOLO + ideas.PAIR + ideas.GROUP + ideas.FLEX,
}
TARGETS = {"base_tags": (4, 10), "character_tags": (8, 18), "scene_tags": (5, 12), "environment": (6, 14)}
# Each level controls both what the writer invents and how much space it gets.
# Four medium blocks plus four separators and a 15-token prefix fit in 75.
DETAILS = {
    "low": {field: (2, 3, 8) for field in TARGETS},
    "medium": {"base_tags": (4, 5, 14), "character_tags": (5, 7, 14),
               "scene_tags": (4, 6, 14), "environment": (4, 6, 14)},
    "high": {"base_tags": (6, 9, 25), "character_tags": (10, 14, 35),
             "scene_tags": (7, 10, 32), "environment": (8, 12, 32)},
}
_DECKS = {}

# When a wish defines a subject, vary how to show it instead of suggesting a competing subject.
TREATMENTS = {
    "base_tags": ("high contrast graphic shapes", "extensive negative space", "richly textured edges",
                  "deep angular shadows", "delicate pastel gradients", "coarse grain and muted earth tones"),
    "character_tags": ("a vintage accessory", "an angular silhouette", "a distinctive facial mark",
                       "an intricate hairstyle", "an embroidered emblem", "an unexpected fabric"),
    "scene_tags": ("expressive gesture", "contact points", "framing", "body language", "facial reaction", "viewing angle"),
    "environment": ("layers of distant scenery", "weathered surfaces", "unusual architecture",
                    "a strong local light source", "reflections on glass", "an intricate foreground object"),
}


_NUMBERS = {
    "one": 1, "один": 1, "одна": 1, "two": 2, "две": 2, "два": 2, "двое": 2,
    "three": 3, "три": 3, "трое": 3, "four": 4, "четыре": 4, "пять": 5, "five": 5,
}
_CAST_TERM = re.compile(
    r"\b(\d{1,3}|" + "|".join(_NUMBERS) + r")\s*(?:(?:adult|взросл\w+)\s+)?"
    r"(girls?|wom[ae]n|females?|девуш\w+|женщин\w*|"
    r"boys?|m[ae]n|males?|парень|парня|парней|мужчин\w*|"
    r"characters?|persons?|people|humans?|others?|персонаж\w*|человек\w*|людей)\b")
_EMPTY_CAST = re.compile(r"\b(?:no (?:humans?|people|characters?)|без (?:людей|персонажей))\b")
_SOLO_CAST = re.compile(r"\b(?:solo|соло|в одиночку)\b")
_PAIR_CAST = re.compile(r"\b(?:couple|duo|duet|twins|пара|дуэт|двое|вдво[её]м|"
                        r"(?:парень|девушка|мужчина|женщина) и (?:парень|девушка|мужчина|женщина))\b")
_GROUP_CAST = re.compile(r"\b(?:group|crowd|толпа|группа)\b")
_MULTIPLE_CAST = re.compile(r"\bmultiple (?:girls|boys|people|characters|others)\b")


def scene_size(parts, context="", wishes=""):
    """Prefer the fixed cast. Count mixed tags once per category, even if repeated in prose."""
    for text in (context or ", ".join(parts), wishes):
        text = text.casefold().replace("_", " ")
        if _EMPTY_CAST.search(text):
            return 0
        sizes = Counter()
        for match in _CAST_TERM.finditer(text):
            if re.search(r"\b(?:no|not|without|не|без)\s*$", text[:match.start()]):
                continue
            n, noun = match.groups()
            n = int(n) if n.isdecimal() else _NUMBERS[n]
            if noun.startswith(("girl", "wo", "female", "девуш", "женщин")):
                kind = "female"
            elif noun.startswith(("boy", "man", "men", "male", "пар", "мужчин")):
                kind = "male"
            else:
                kind = "other" if noun.startswith("other") else "total"
            sizes[kind] = max(sizes[kind], n)
        if _MULTIPLE_CAST.search(text) and max(sizes.values(), default=0) < 2:
            return "multiple"
        if sizes:
            return max(sizes["total"], sizes["female"] + sizes["male"] + sizes["other"])
        if _SOLO_CAST.search(text):
            return 1
        if _PAIR_CAST.search(text):
            return 2
        if re.search(r"\b(?:трое|втро[её]м|trio|трио)\b", text):
            return 3
        if _GROUP_CAST.search(text):
            return "group"
    return None


def scene_has_wishes(wishes):
    # A count alone still leaves the action open.
    rest = wishes.casefold().replace("_", " ")
    for pattern in (_CAST_TERM, _EMPTY_CAST, _SOLO_CAST, _PAIR_CAST, _GROUP_CAST, _MULTIPLE_CAST):
        rest = pattern.sub("", rest)
    return bool(re.search(r"\w", re.sub(r"\b(?:and|и|трое|втро[её]м|trio|трио)\b", "", rest)))


def scene_bucket(size):
    return min(size, 3) if isinstance(size, int) else 3 if size == "group" else size


def block_cues(field, count, directed=False, *, parts=(), context="", wishes=""):
    bucket = None
    if field == "scene_tags":
        size = scene_size(parts, context, wishes)
        if size is not None:
            bucket = scene_bucket(size)
            directed = scene_has_wishes(wishes)
    if directed:
        return random.sample(TREATMENTS[field], count)
    pool = SCENE_POOLS[bucket] if field == "scene_tags" else DIRECTIONS[field]
    # Draw once per request. A batch can straddle two shuffles (500 is not divisible by 3).
    key = (field, bucket)
    deck, previous = _DECKS.get(key, ([], ()))
    choices = []
    while len(choices) < count:
        if not deck:
            deck.extend(pool)
            random.shuffle(deck)
        if deck[-1] in choices or deck[-1] in previous:
            deck.insert(0, deck.pop())
        else:
            choices.append(deck.pop())
    _DECKS[key] = deck, tuple(choices)
    return choices


# For a specific brief, change the treatment without introducing a second plot.
DETAIL_LENSES = (
    "framing and depth", "gesture and expression", "texture and material",
    "color harmony", "light and shadow", "contact between elements",
    "reflected light", "foreground detail", "silhouette and scale",
)


def inspiration(count, directed):
    return random.sample(DETAIL_LENSES if directed else LENSES, count)


def visual_pair(field, guided, parts, context, wishes, direction):
    if field == "prompt_tags":
        if guided:
            return random.choice(ideas.LIGHT), random.choice(ideas.FRAMING)
        field = random.choice(("character_tags", "scene_tags", "environment"))
    if field == "character_tags":
        return random.choice(ideas.OUTFITS), random.choice(ideas.DETAILS)
    if field == "environment":
        if guided:
            return random.choice(ideas.FEATURES), random.choice(ideas.LIGHT)
        return random.choice(ideas.PLACES), random.choice(ideas.FEATURES)

    # A specific action leaves room for camera choices but no second action.
    size = scene_size(parts, context, wishes)
    if scene_has_wishes(wishes) or (guided and size is None):
        first = random.choice(("motion blur", "a long cast shadow", "a frozen mid-motion instant",
                               "a reflection", "a sharply focused foreground", "a blurred background"))
    else:
        bucket = scene_bucket(size)
        first = random.choice([cue for cue in SCENE_POOLS[bucket] if cue != direction])
    return first, random.choice(ideas.FRAMING)


def variant_cues(field, count, *, parts=(), context="", wishes="", directed=False):
    """Choose one plan per batch, shared by the prompt, grammar and any retry."""
    guided = bool(directed or wishes or context or parts)
    if count != 3 or field == "base_tags":
        if field == "prompt_tags":
            return inspiration(count, guided)
        return block_cues(field, count, directed or wishes or context,
                          parts=parts, context=context, wishes=wishes)

    # A complete picture can start from any block. With a fixed subject vary
    # its presentation instead of introducing a competing subject.
    if field == "prompt_tags" and guided:
        direction = random.choice(DETAIL_LENSES)
    else:
        source = random.choice(("character_tags", "scene_tags", "environment")) if field == "prompt_tags" else field
        direction, = block_cues(source, 1, guided, parts=parts, context=context, wishes=wishes)
    pair = visual_pair(field, guided, parts, context, wishes, direction)
    return ["", direction, " + ".join(pair)]


def idea_line(cues):
    if len(cues) == 3 and not cues[0]:
        # Reveal each idea only in its own grammar prefix. An upfront list
        # makes smaller models blend both hints into the first answer.
        return ("Invent freely for the first option. Start fresh at each focus. "
                "Use the second as inspiration and combine the third pair in one picture. "
                "Keep only the brief in common. Ignore any cue that conflicts with it.")
    return f"Optional inspiration in order: {', '.join(cues)}. Never copy a cue."


def group_tag(sentence):
    """Translate an explicit group count into a hint without changing the sentence."""
    m = re.search(r"\b(two|three|four|five|два|две|три|четыре|пять|[2-5])\s*"
                  r"(?:(?:adult|взрослые|взрослых)\s+)?"
                  r"(girls|women|boys|men|женщин[ыа]?|девушек|девушки|мужчин[ыа]?|парней|парня)\b", sentence, re.I)
    if not m or re.search(r"\b(?:not|without|exclude|не|без|исключи)\s*$", sentence[:m.start()], re.I):
        return ""
    n, noun = m[1].lower(), m[2].lower()
    number = {"two": 2, "three": 3, "four": 4, "five": 5,
              "два": 2, "две": 2, "три": 3, "четыре": 4, "пять": 5}.get(n, n)
    return f"{number}girls" if noun.startswith(("girl", "women", "женщин", "девуш")) else f"{number}boys"


def checklist_limit(wishes, field="prompt_tags", detail=None):
    # A tiny brief must not turn into a fixed setting shared by all variants.
    words = len(re.findall(r"\w+", wishes))
    if detail:
        # A long explicit brief may need more concepts than the normal tag target.
        return min(words, 24)
    if field in DIRECTIONS:
        # Leave room for genuinely different designs, even for long briefs.
        return min(words, TARGETS[field][1] // 3)
    return min(words, 32)


def final_request(parts, count, wishes, cues, remaining, suggestions):
    brief = json.dumps(dict(current=parts, wishes=wishes), ensure_ascii=False).replace("<|", "< |")
    rules = [
        f"Write {count} distinct English prompts for Illustrious XL as a JSON array.",
        f"User brief: {brief}",
        TASKS["prompt_tags"] if parts else FRESH_SCENE,
        FINAL_PLAN,
    ]
    if wishes:
        rules.append(
            "Honor the wishes in every variant. Keep counts, ages, clothing or nudity, actions and "
            "relationships accurate. Complete only unspecified details. "
            "Put only explicit new requirements in required as short English tags shared by all variants. "
            "Omit excluded concepts. Use [] for exclusions alone. Do not repeat required tags in groups.")
        if cast := group_tag(wishes):
            rules.append(f"Keep the group together ({cast}).")
    rules.append(FINAL_LENGTH_RULE)
    if remaining is not None and remaining < FINAL_CLIP_LIMIT:
        rules.append(f"Remaining allowance for new content per option: {max(0, remaining)} CLIP tokens.")
    rules.append(idea_line(cues))
    if suggestions:
        rules.append("Optional Danbooru spellings: " + ", ".join(suggestions))
    rules.extend([
        "Most important tags first. Prefer lowercase Danbooru tags with spaces and accurate character counts. "
        "Use short free phrases when needed. Skip duplicates, quality labels and render settings.",
        "Output:",
    ])
    return "\n".join(rules)


def allows_description(field, detail):
    return field != "base_tags" and (detail in (None, "high") or detail == "medium" and field == "scene_tags")


def request(field, parts, count, custom_context="", instruction="", *, cues=None, remaining=None, suggestions=(), detail=None):
    cues = cues or variant_cues(field, count, parts=parts, context=custom_context, wishes=instruction)
    if field == "prompt_tags":
        return final_request(parts, count, instruction, cues, remaining, suggestions)
    brief = json.dumps(dict(context=custom_context or parts, wishes=instruction), ensure_ascii=False).replace("<|", "< |")
    low, high = TARGETS[field]
    task = TASKS[field]
    prose = ("Leave description empty by default. " + PROSE[field] + " Use 6-12 English words."
             if allows_description(field, detail) else "Tags only.")
    if detail is not None:
        if not isinstance(detail, str) or detail not in DETAILS:
            raise ValueError("Проверьте уровень подробности блока.")
        low, high, budget = DETAILS[detail][field]
        if detail == "low":
            task = {
                "base_tags": "Only the artistic medium and its most distinctive rendering trait.",
                "character_tags": "Only a people tag like 1girl, 1boy or 2girls, the role and one signature feature. Skip redundant solo.",
                "scene_tags": "Only the central action with its object or partner and a pose or framing.",
                "environment": "Only the specific place and its defining light, time or weather.",
            }[field]
        elif detail == "medium":
            task += " Choose only the defining traits. Skip small accessories and secondary details."
        else:
            task += " Develop a coherent design with several distinctive, complementary visual details."
        task += f" Aim for {budget} CLIP tokens including commas. Explicit wishes may exceed this."
    cast = ""
    if field == "scene_tags":
        size = scene_size(parts, custom_context, instruction)
        if size == 0:
            cast = "No people. Show movement or an event involving the surroundings or objects."
        elif isinstance(size, int):
            cast = f"Respect the cast of {size}. Adapt each idea to the existing participants and setting."
        elif size is not None:
            cast = "Keep the group together and adapt the action to the existing participants."
    if field == "character_tags":
        text = " ".join([instruction, custom_context, *parts]).replace("_", " ")
        if n := group_tag(text):
            cast = f"Design the group together ({n})."
        elif re.search(r"\b(?:duet|each other|one another|holding hands|couple|partners|twins|duo|дуэт|пара|близнецы|за руки|друг друга)\b", text, re.I):
            cast = "Include both participants in each design."
    checklist = ""
    if instruction:
        checklist = (f"Put up to {checklist_limit(instruction, field, detail)} explicit positive wishes for this block "
                     "in required as shared English tags. Omit excluded concepts. Cover remaining wishes "
                     "in every variant without repeating shared tags.")
    return f"""Write {count} distinct variants of one Illustrious XL prompt block as a JSON array.
{task}
{cast}
User brief: {brief}
{checklist}
Respect the fixed context without repeating it. Complete unspecified details freely.
{idea_line(cues)}
Use roughly {low}-{high} concise English tags including shared tags, most important first.
Prefer Danbooru tags with spaces or short free phrases. Skip synonyms, render settings and quality labels.
{prose}
Output:"""


def rules(field, count, parts, directed=False, *, cues=None, checklist=0, detail=None):
    final = field == "prompt_tags"
    cues = cues or variant_cues(field, count, parts=parts, directed=directed)
    # Keep hints out of the free variant. Final prompts start with a scene
    # sentence so every group is conditioned on the same visual idea.
    prefix = '"scene":' if final else '"tags":['
    headers = [('"focus":' + json.dumps(cue) + ',' if cue else '') + prefix for cue in cues]
    starts = [json.dumps('{' + header) + " variant" for header in headers]
    if checklist:
        # One shared list precedes the first set of tags, keeping the outer array
        # compatible with the same decoder for one or several variants.
        first = '],' + headers[0]
        more = ' ("," tag){0,' + str(checklist - 1) + '}' if checklist > 1 else ''
        starts[0] = json.dumps('{"required":[') + ' (tag' + more + ')? ' + json.dumps(first) + ' variant'
    root = 'root ::= "[" ' + ' "," '.join(starts) + ' "]"\n'
    if final:
        groups = ' '.join(json.dumps(',"' + name + '":') + (' subjects' if name == 'subjects' else ' tags')
                          for name in FINAL_GROUPS)
        # Bound words as well as their count. A chain like red-blue-red-...
        # otherwise consumes the entire answer without ever ending a word.
        return root + 'variant ::= sentence ' + groups + ' ' + json.dumps(',"keep_scene":') + r''' ("true" | "false") "}"
sentence ::= "\"" [A-Z] [a-zA-Z0-9'-]{0,20} (","? " " word){3,21} ".\""
word ::= [a-zA-Z0-9] [a-zA-Z0-9']{0,19} ("-" [a-zA-Z0-9']{1,15})?
subjects ::= "[" items "]"
tags ::= "[" items? "]"
items ::= tag ("," tag){0,''' + str(MAX_GROUP_TAGS - 1) + r'''}
tag ::= "\"" [a-zA-Z0-9] [a-zA-Z0-9'()_-]{0,20} (" " [a-zA-Z0-9'()_-]{1,21}){0,3} "\""
'''
    bounds = f"1,{TARGETS[field][1] + 1}"
    if detail:
        low, high, _ = DETAILS[detail][field]
        bounds = f"{max(0, low-1-checklist)},{high-1}"
    body = 'variant ::= tag ("," tag){' + bounds + '} '
    if not allows_description(field, detail):
        body += '"]}"\n'
    else:
        body += r'''"],\"description\":" description "}"
description ::= "\"\"" | "\"" [A-Z] [a-zA-Z0-9 ,'-]{4,145} ".\""
'''
    return root + body + r'''tag ::= "\"" [a-zA-Z0-9] [a-zA-Z0-9 '()_-]{0,47} "\""
'''


def flatten_scene(row):
    """Keep the plan private unless it supplies information missing from the tags."""
    sentence = row["scene"]
    if not isinstance(sentence, str) or not sentence.strip() or len(sentence) > 512 or type(row["keep_scene"]) is not bool:
        raise TypeError
    tags = []
    for name in FINAL_GROUPS:
        group = row[name]
        if (not isinstance(group, list) or len(group) > MAX_GROUP_TAGS or
                any(not isinstance(t, str) or len(t) > 180 for t in group)):
            raise TypeError
        tags.extend(group)
    return dict(tags=tags, description=sentence.strip() if row["keep_scene"] else "",
                focus=row.get("focus", ""), required=row.get("required", []))


def fit_detail(edit, field, detail, token_count, required_count):
    """Keep ordered concepts whole, even if the essential ones exceed the soft target."""
    low, high, budget = DETAILS[detail][field]
    if not allows_description(field, detail):
        edit["description"] = ""
    # Reserve room for a concise relationship before optional detail.
    minimum = max(2, low - 1, required_count)
    sentence = edit["description"]
    if sentence and token_count:
        essentials = ", ".join(item["tag"] for item in edit["add"][:minimum])
        size = token_count(essentials + "\n" + sentence)
        if size is not None and size > budget and field == "environment":
            sentence = edit["description"] = ""
    kept = []
    for item in edit["add"]:
        if len(kept) >= max(high, required_count):
            break
        if token_count and len(kept) >= minimum:
            text = ", ".join(t["tag"] for t in [*kept, item])
            size = token_count(text + ("\n" + sentence if sentence else ""))
            if size is not None and size > budget:
                continue
        kept.append(item)
    edit["add"] = kept


def environment_conflicts(parts):
    """Keep the setting from relocating an existing outfit or held prop onto scenery."""
    worn = set()
    occupied = set()
    for tag in parts:
        text = tag.casefold().replace("_", " ").strip()
        if re.fullmatch(r"[a-z -]+ (?:hair|eyes|dress|shirt|blouse|coat|scarf|hat|jacket|skirt|boots|gloves)", text):
            worn.add(text.rsplit(" ", 1)[-1])
        match = re.fullmatch(r"(holding|carrying|sitting on|lying on|standing on) (?:[a-z-]+ ){0,3}([a-z-]+)", text)
        if match:
            if match[1].endswith(" on"):
                occupied.add(match[2])
            elif match[2] not in {"hands", "other", "it"}:
                worn.add(match[2])
    patterns = [re.escape(t) for t in worn]
    patterns.extend(r"empty (?:\w+ ){0,2}" + re.escape(t) for t in occupied)
    if patterns:
        return re.compile(r"\b(?:" + "|".join(patterns) + r")\b", re.I)


def unpack(field, variant, parts, required=()):
    # A model may echo a fixed block as "pine-forest background" or repeat
    # each person's count before every accessory. Only clean generated words.
    def comparable(tag):
        return re.sub(r"[-_\s]+", " ", tag.casefold().strip())

    context = [comparable(t) for t in parts] if field in DIRECTIONS else []
    fixed = set(context)
    combined = " " + " ".join(context) + " "
    words = set(combined.split())
    tags = (*required, *variant["tags"])
    solo = field == "character_tags" and any(comparable(t) == "solo" for t in tags)
    for tag in tags:
        text = " ".join(tag.replace("_", " ").split())
        if field in DIRECTIONS:
            short = comparable(text)
            if short in fixed or re.sub(r" (?:setting|background|backdrop)$", "", short) in fixed:
                continue
            if short in ("indoor", "outdoor") and short + "s" in fixed:
                continue
            if short.count(" ") >= 5 and words.issuperset(short.split()):
                continue
            if short.count(" ") >= 2 and " " + short + ("" if len(text) >= 47 else " ") in combined:
                continue
            if field in ("base_tags", "character_tags") and short in {
                    "indoor", "indoors", "outdoor", "outdoors", "day", "night", "morning", "evening"}:
                continue
            if field == "character_tags" and short == "wearing":
                continue
            if solo and short in ("male", "female"):
                text = "1boy" if short == "male" else "1girl"
            elif match := re.fullmatch(r"(\d+) *(male|female)s?", short):
                noun = "girl" if match[2] == "female" else "boy"
                text = match[1] + noun + ("" if match[1] == "1" else "s")
            text = re.sub(r"^(\d+) (girls?|boys?|men|women)$", r"\1\2", text, flags=re.I)
            if field == "character_tags":
                text = re.sub(r"^\d+ *(girls?|boys?) (?=\w)", r"\1 ", text, flags=re.I)
            if field != "character_tags" and re.fullmatch(
                    r"(?:(?:one|two|three|four|five|\d+) )?(?:(?:mature|adult) )?(?:girls?|boys?|women|men|woman|man|females?|males?)"
                    r"|\d+ years? old|(?:one )?(?:blonde|brunette|redhead)(?: (?:bob|long hair|short hair))?", short):
                continue
            if field == "scene_tags" and re.fullmatch(r"(?:long|short|black|white|red|silver|blonde|brown|blue|pink) hair", short):
                continue
            if field in ("scene_tags", "character_tags") and re.fullmatch(r"(?:\w+ ){0,3}(?:lighting|sunlight)", short):
                continue
            if field == "environment" and re.fullmatch(
                    r"(?:holding|looking|looking (?:at viewer|at camera|forward)|viewer|(?:viewer )?gaze(?: directed forward)?|"
                    r"sitting|kneeling|standing|lying|smiling|smile|place|foreground|(?:distant )?background|"
                    r"(?:\w+ ){0,2}(?:hair|eyes))", short):
                continue
            if field == "character_tags":
                text = re.sub(r"^full *body(?=(?:long|short|medium) hair)", "", text, flags=re.I)
            if field in ("base_tags", "character_tags") and re.search(
                    r"(?:^| )(?:background|backdrop|pose|view|shot)$|"
                    r"^(?:standing|sitting|kneeling|lying|facing (?:viewer|listener)|face forward|full ?body|upper ?body)\b", short):
                continue
        yield text


def block_description(field, sentence, single):
    # The grammar forces a period at 147 characters, even in the middle of
    # a word. Ignore prose at the boundary, retaining all useful tags.
    if (field == "base_tags" or (field == "character_tags" and single) or len(sentence) >= 146
            or re.search(r"\b(?:with|while|and|the|of|through|across|onto|to|a|an)\.$", sentence, re.I)):
        return ""
    return sentence


def repetitive_tags(additions):
    # A looping model sometimes changes the last noun on every iteration.
    if len(additions) < 6:
        return False
    labels = [t["tag"].casefold() for t in additions]
    heads = Counter(t.split()[0] for t in labels)
    numbered = Counter(re.sub(r"\d+", "#", t) for t in labels)
    if max(max(heads.values()), max(numbered.values())) * 3 >= 2 * len(additions):
        return True
    # Sometimes an entire sentence is split word by word, even inside traits.
    fragments = {"a", "an", "the", "with", "of", "no", "hair", "eyes", "skin", "physique", "wearing"}
    return len(fragments.intersection(labels)) >= 3 and sum(" " in t for t in labels) <= 1


def usable(variant, *, optional_description=False):
    sentence = variant["description"].casefold()
    if sentence.startswith(("each illustration must ", "each image must ", "begin each description ")):
        return False
    if sentence.rstrip(".") in LENSES + DETAIL_LENSES or sentence == PROSE_EXAMPLE.casefold():
        return False
    if not sentence and not variant["add"]:
        return False
    if not optional_description and len(sentence.split()) < 6:
        return False
    if re.search(r"\b(\w+)(?:\s+\1){2,}\b", sentence):
        return False
    if sum(bool(re.fullmatch(r"user\d+", item["tag"], re.I)) for item in variant["add"]) >= 2:
        return False
    # Some models create another option by appending the same number to
    # nearly every tag. Reject the whole malformed list, not individual names.
    if len(variant["add"]) >= 12:
        suffixes = Counter(m[0] for item in variant["add"] if (m := re.search(r"\d+$", item["tag"])))
        if max(suffixes.values(), default=0) * 3 >= 2 * len(variant["add"]):
            return False
    if len(variant["add"]) >= 3 and all(len(item["tag"]) == 1 for item in variant["add"]):
        return False
    # A model occasionally echoes the JSON field instructions, e.g.
    # "description of the foreground accent". Retry the variant, not the
    # individual words: unusual but valid image terms are left intact.
    return not any(re.match(r"^(?:description of (?:the |a |t$)|insert .+ here$|(?:what|why|how)(?:'s| is| are| does) )", item["tag"], re.I)
                   or len(item["tag"]) >= 47 and len(item["tag"].split()) > 6
                   or len(item["tag"]) >= 46 and re.search(r"\b(?:the|a|an|in|to|of|with|for|and|or)$", item["tag"], re.I)
                   for item in variant["add"])

