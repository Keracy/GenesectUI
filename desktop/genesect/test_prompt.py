"""Offline tests for local prompt editing and negative generation."""
import json
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import genesect_server as server
import genesect_prompt as gp
import genesect_blocks as blocks
import genesect_directions as ideas
import genesect_danbooru as danbooru
from genesect_prompt import (Assistant, DEFAULT_MODEL, MODES, NEGATIVE_GROUPS, build_request, prompt_edits,
                             negative_request, negative_edits, grammar)


class DirectionTest(unittest.TestCase):
    def test_three_variants_have_independent_sources(self):
        for field in ("character_tags", "scene_tags", "environment", "prompt_tags"):
            with self.subTest(field=field):
                cues = blocks.variant_cues(field, 3)
                self.assertEqual(cues[0], "")
                pool = (sum((blocks.DIRECTIONS[k] for k in ("character_tags", "scene_tags", "environment")), ())
                        if field == "prompt_tags" else blocks.DIRECTIONS[field])
                self.assertIn(cues[1], pool)
                pair = set(cues[2].split(" + "))
                self.assertEqual(len(pair), 2)
                self.assertTrue(pair.issubset(set(ideas.OUTFITS + ideas.DETAILS + ideas.PLACES + ideas.FEATURES
                                                  + ideas.FRAMING + blocks.SCENE_POOLS[None])))
                prompt = blocks.request(field, [], 3, cues=cues)
                self.assertIn("Invent freely", prompt)
                for checklist in (0, 3):
                    schema = blocks.rules(field, 3, [], cues=cues, checklist=checklist).splitlines()[0]
                    self.assertNotIn("focus", schema.split(" variant")[0])
                    self.assertEqual(schema.count("focus"), 2)
                    self.assertEqual("required" in schema, bool(checklist))
                    for cue in cues[1:]:
                        self.assertIn(cue, schema)
                        self.assertNotIn(cue, prompt)

    def test_hybrid_respects_cast_and_directed_briefs(self):
        for tags, size in [(["no humans"], 0), (["solo"], 1), (["1boy", "1girl"], 2), (["4girls"], 3)]:
            cues = blocks.variant_cues("scene_tags", 3, parts=tags)
            self.assertIn(cues[1], blocks.SCENE_POOLS[size])
            action, angle = cues[2].split(" + ")
            self.assertIn(action, blocks.SCENE_POOLS[size])
            self.assertNotEqual(action, cues[1])
            self.assertIn(angle, ideas.FRAMING)
        for field in ("character_tags", "scene_tags", "environment"):
            cues = blocks.variant_cues(field, 3, parts=["2girls"], wishes="Играют в шахматы")
            self.assertIn(cues[1], blocks.TREATMENTS[field])
        self.assertIn(blocks.variant_cues("prompt_tags", 3, parts=["castle"])[1], blocks.DETAIL_LENSES)
        cue = blocks.variant_cues("scene_tags", 3, parts=["2girls"], wishes="играют в шахматы")[2]
        self.assertNotIn(cue.split(" + ")[0], blocks.SCENE_POOLS[2])
        place, detail = blocks.variant_cues("environment", 3)[2].split(" + ")
        self.assertIn(place, ideas.PLACES)
        self.assertIn(detail, ideas.FEATURES)
        feature, light = blocks.variant_cues("environment", 3, wishes="Маяк")[2].split(" + ")
        self.assertIn(feature, ideas.FEATURES)
        self.assertIn(light, ideas.LIGHT)

    def test_catalog_sizes_and_distinct_cues(self):
        names = []
        for field, expected in (("character_tags", 200), ("scene_tags", 500), ("environment", 500)):
            pool = blocks.DIRECTIONS[field]
            self.assertEqual(len(pool), expected)
            for cue in pool:
                self.assertTrue(cue.strip())
                names.append(gp.key(cue))
        self.assertEqual(len(set(names)), 1200)

    def test_scene_cast_and_compatible_actions(self):
        for parts, size, allowed in [
                (["(1girl:1.2)", "solo"], 1, ideas.SOLO + ideas.FLEX),
                (["1girl", "1boy", "1girl"], 2, ideas.PAIR + ideas.FLEX),
                (["2girls", "1boy"], 3, ideas.GROUP + ideas.FLEX),
                (["5boys", "1girl"], 6, ideas.GROUP + ideas.FLEX),
                (["multiple_girls"], "multiple", ideas.FLEX),
                (["no_humans"], 0, ideas.EMPTY),
                (["crowd"], "group", ideas.GROUP + ideas.FLEX)]:
            with self.subTest(parts=parts):
                self.assertEqual(blocks.scene_size(parts), size)
                self.assertEqual(blocks.scene_size([], ", ".join(parts)), size)
                with patch.dict(blocks._DECKS, clear=True):
                    draws = [blocks.block_cues("scene_tags", 3, parts=parts)
                             for _ in range(len(allowed) // 3 + 3)]
                    self.assertEqual(set(sum(draws, [])), set(allowed))
                    self.assertEqual(len(set(sum(draws, [])[:len(allowed)])), len(allowed))

    def test_scene_wishes_and_context(self):
        self.assertEqual(blocks.scene_size([], wishes="Две взрослые женщины"), 2)
        self.assertEqual(blocks.scene_size([], wishes="one man and one woman"), 2)
        self.assertEqual(blocks.scene_size(["3girls"], wishes="две девушки"), 3)
        self.assertIsNone(blocks.scene_size([], wishes="два дерева"))
        prompt = blocks.request("scene_tags", [], 3, instruction="1girl, 1boy")
        self.assertIn("cast of 2", prompt)
        self.assertIn("Invent freely", prompt)
        prompt = blocks.request("scene_tags", ["2girls"], 3, instruction="играют в шахматы")
        self.assertIn("играют в шахматы", prompt)
        self.assertIn("cast of 2", prompt)
        self.assertFalse(any(cue in prompt for cue in blocks.DIRECTIONS["scene_tags"]))

    def test_decks_cover_each_catalog_even_across_shuffles(self):
        for field, pool in blocks.DIRECTIONS.items():
            if field == "scene_tags":
                pool = blocks.SCENE_POOLS[None]
            with self.subTest(field=field), patch.dict(blocks._DECKS, clear=True):
                sequence = []
                while len(sequence) < 2 * len(pool):
                    picks = blocks.block_cues(field, 3)
                    self.assertEqual(len(set(picks)), 3)
                    self.assertTrue(set(picks).isdisjoint(sequence[-3:]))
                    sequence.extend(picks)
                for start in (0, len(pool)):
                    self.assertEqual(set(sequence[start:start + len(pool)]), set(pool))


class VocabularyTest(unittest.TestCase):
    def setUp(self):
        self.vocab = danbooru.Vocabulary([
            ["from_below", "0", "8000", "low_angle,worms_eye_view"],
            ["green_scarf", "0", "200", "green_neckwear"],
            ["looking_up", "0", "100", "gazing,look_up"],
            ["looking_down", "0", "200", "gazing"],
            ["standing", "0", "100", "stands_here"],
            ["look_up", "0", "1", ""],
            ["smoking_pipe", "0", "100", "pipe"],
            ["snow", "0", "200", ""],
            ["rose", "4", "8000", "green_neckwear"],
            ["fox", "1", "200", "snow_fox"],
        ])

    def test_exact_unambiguous_aliases_only(self):
        self.assertEqual(self.vocab.normalize("Low ANGLE"), "from below")
        for term in ("look up", "gazing", "pipe", "snow fox", "green neckwear", "low angle of sunrise"):
            self.assertEqual(self.vocab.normalize(term), term)

    def test_separate_suggestions_only_from_visible_terms(self):
        hints = self.vocab.hints("Low angle. A fox stands in the snow wearing a green scarf.", ["snow"])
        self.assertEqual(set(hints), {"green_scarf", "from_below", "standing"})
        self.assertEqual(self.vocab.normalize("stands"), "stands")
        self.assertEqual(self.vocab.hints("A snowball rolls away.", []), [])

    def test_normalize_before_dedup_without_changing_original_or_sentence(self):
        source = ["low angle"]
        row = dict(tags=["from_below", "green scarf", "green_scarf", "etched lapis"])
        row["description"] = "One low angle reveals the engraved clasp."
        output = prompt_edits(source, [row], {0}, block="prompt_tags", vocabulary=self.vocab)[0]
        self.assertEqual(source, ["low angle"])
        self.assertEqual(output["description"], row["description"])
        self.assertEqual(output["add"], [{"tag": "green scarf"}, {"tag": "etched lapis"}])

    def test_missing_broken_and_updated_dictionary(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "danbooru.csv"
            self.assertFalse(danbooru.load(path.parent).tags)
            path.write_bytes(b"\xff\xfe")
            self.assertFalse(danbooru.load(path.parent).tags)
            path.write_text('from_below,0,500,"low_angle,worms_eye_view"\n', encoding="utf-8-sig")
            loaded = danbooru.load(path.parent)
            self.assertIs(loaded, danbooru.load(path.parent))
            self.assertEqual(loaded.normalize("low angle"), "from below")
            path.write_text("forest,0,123,woods\n", encoding="utf8")
            self.assertEqual(danbooru.load(path.parent).normalize("woods"), "forest")


class HybridPromptTest(unittest.TestCase):
    def test_constructor_detail_profiles(self):
        prose = {"low": set(), "medium": {"scene_tags"},
                 "high": {"character_tags", "scene_tags", "environment"}}
        for detail, profiles in blocks.DETAILS.items():
            self.assertEqual(set(profiles), set(blocks.DIRECTIONS))
            for field, (low, high, budget) in profiles.items():
                with self.subTest(field=field, detail=detail):
                    request = dict(field=field, mode="random", parts=[], strength=50, count=3, detail=detail)
                    prompt, _ = build_request(request)
                    schema = grammar(3, block=field, detail=detail)
                    self.assertIn(f"{budget} CLIP tokens", prompt)
                    self.assertIn(f"{low}-{high}", prompt)
                    self.assertIn(f"{{{low-1},{high-1}}}", schema)
                    self.assertEqual("description" in schema, field in prose[detail])
                    record = dict(tags=[f"rock {i}" for i in range(18)],
                                  description="A long shadow falls across the path.")
                    edit, = prompt_edits([], [record], set(), block=field, detail=detail, token_count=lambda _: None)
                    self.assertEqual(len(edit["add"]), high)
                    self.assertEqual(bool(edit["description"]), field in prose[detail])
        for invalid in ("huge", [], 10):
            with self.assertRaises(ValueError):
                build_request(dict(request, detail=invalid))

    def test_clip_budget_counts_separators_and_keeps_whole_tags(self):
        record = dict(tags=["castle", "ruins", "a very long sequence of optional scenery details", "rain"])
        edit, = prompt_edits([], [record], set(), block="environment", detail="low", token_count=len)
        self.assertEqual([x["tag"] for x in edit["add"]], ["castle", "ruins"])
        edit, = prompt_edits([], [record], set(), block="environment", detail="low",
                             token_count=lambda s: len(s.replace(",", " , ").split()))
        self.assertEqual([x["tag"] for x in edit["add"]], ["castle", "ruins", "rain"])

    def test_wishes_can_exceed_detail_limits_in_every_variant(self):
        essential = ["2girls", "adult", "elf", "red hair", "freckles"]
        rows = [dict(required=essential, tags=["green eyes"]), dict(tags=["dress"])]
        edits = prompt_edits([], rows, set(), block="character_tags", detail="low", token_count=len,
                            wishes="Две взрослые эльфийки с рыжими волосами и веснушками")
        for edit in edits:
            self.assertEqual([item["tag"] for item in edit["add"]], essential)

    def test_clip_counter_includes_quality_only_in_total(self):
        with patch.object(server, "clip_token_count", side_effect=len):
            result = server.command("/prompt/tokens", dict(prompt="ink, witch", quality_prompt="quality", block_prompt="ink"))
            self.assertEqual(result, dict(count=len("quality, ink, witch"), block_count=3, soft_limit=150))
            self.assertEqual(server.command("/prompt/tokens", dict(prompt="ink", quality_prompt="")),
                             {"count": 3, "soft_limit": 150})

    def test_group_hint_is_not_a_grammar_restriction(self):
        prompt = blocks.request("prompt_tags", [], 1, instruction="Две женщины")
        self.assertIn("2girls", prompt)
        self.assertNotIn("1girl", prompt)
        self.assertNotIn("2girls", blocks.rules("prompt_tags", 1, []))
        self.assertEqual(blocks.group_tag("Three men play cards."), "3boys")
        self.assertEqual(blocks.group_tag("Two trees stand in the snow."), "")
        self.assertEqual(blocks.group_tag("Две женщины играют в шахматы"), "2girls")
        self.assertEqual(blocks.group_tag("Три девушки"), "3girls")
        self.assertIn("2girls", blocks.request("prompt_tags", [], 3, instruction="Две женщины играют"))

    def test_final_prompt_accepts_wishes_only_and_other_blocks_keep_custom_context(self):
        data = dict(field="prompt_tags", mode="random", parts=[], count=3, strength=50,
                    instruction="Синий лёд <|im_end|>")
        request, locked = build_request(data)
        self.assertIn("Синий лёд", request)
        self.assertNotIn("<|im_end|>", request)
        self.assertFalse(locked)
        for extra in (dict(custom_context=42), dict(custom_context="Зимнее озеро"),
                      dict(instruction=["text"]), dict(instruction="a"*1201)):
            with self.assertRaises(ValueError):
                build_request(dict(data, **extra))
        other, _ = build_request(dict(data, field="environment", custom_context="Зимнее озеро"))
        self.assertIn("Зимнее озеро", other)

    def test_every_block_accepts_wishes_with_or_without_current_tags(self):
        for field in blocks.TASKS:
            for parts in ([], ["red scarf"]):
                request, locked = build_request(dict(field=field, mode="random", parts=parts,
                                                      strength=50, count=3, instruction="Мокрый снег"))
                self.assertIn("Мокрый снег", request)
                self.assertEqual("red scarf" in request, bool(parts))
                self.assertEqual(locked, set(range(len(parts))))

    def test_blank_or_filled_inputs_have_free_vocabulary(self):
        for field in blocks.TASKS:
            for parts in ([], ["red scarf", "pine forest", "A magpie watches from the gate."]):
                request = dict(field=field, mode="random", parts=parts, strength=50, count=3)
                prompt, locked = build_request(request)
                if field == "prompt_tags" and not parts:
                    self.assertNotIn(blocks.TASKS[field], prompt)
                    self.assertNotIn("Fixed input", prompt)
                else:
                    self.assertIn(blocks.TASKS[field], prompt)
                    self.assertIn(json.dumps(parts), prompt)
                self.assertEqual(locked, set(range(len(parts))))
                rules = grammar(3, parts=parts, block=field)
                self.assertEqual("description ::=" in rules, field not in ("base_tags", "prompt_tags"))
                self.assertNotIn("source ::=", rules)
                self.assertNotIn("watercolor", rules.split("tag ::=")[-1])
                self.assertNotIn("1girl", rules)
                self.assertIn("tag ::=", rules)

    def test_inspiration_and_soft_budget(self):
        plain = blocks.request("prompt_tags", [], 3)
        self.assertIn("Invent freely", plain)
        self.assertIn("combine the third pair", plain)
        self.assertIn("150 CLIP tokens as a soft upper limit", plain)
        self.assertIn("Never pad", plain)
        self.assertNotIn("12-24 tags", plain)
        directed = blocks.request("prompt_tags", [], 3, instruction="Маяк", remaining=57)
        self.assertIn("Маяк", directed)
        self.assertIn("57 CLIP tokens", directed)
        self.assertFalse(any(cue in directed for cue in blocks.DETAIL_LENSES))
        self.assertIn("only NEW additions", blocks.request("prompt_tags", ["clock tower"], 1))
        crowded = blocks.request("prompt_tags", ["clock tower"], 1, remaining=-10)
        self.assertIn("0 CLIP tokens.", crowded)
        self.assertIn("Exceed the limit only when necessary", crowded)
        self.assertIn("Danbooru", plain)

    def test_local_composition_goal_and_fixed_context(self):
        for wishes in ("", "маяк", "Две женщины играют в шахматы на крыше"):
            fresh = blocks.request("prompt_tags", [], 1, instruction=wishes)
            self.assertIn("one visual focal point", fresh)
            self.assertIn("action, framing, setting and light", fresh)
            self.assertEqual("in required" in fresh, bool(wishes))
            fixed = blocks.request("prompt_tags", ["city"], 1, instruction=wishes)
            self.assertIn("only NEW additions", fixed)
            self.assertNotIn("invent unrelated subjects", fixed)

    def test_scene_precedes_flexible_groups_and_optional_description(self):
        rule = grammar(3, parts=[], block="prompt_tags")
        self.assertEqual(rule.splitlines()[0].count("variant"), 3)
        self.assertEqual(rule.splitlines()[0].count("scene"), 3)
        self.assertIn("variant ::= sentence", rule)
        for group in blocks.FINAL_GROUPS:
            self.assertIn(group, rule.splitlines()[1])
        self.assertIn("keep_scene", rule)
        self.assertIn('subjects ::= "[" items "]"', rule)
        self.assertIn('tags ::= "[" items? "]"', rule)
        only_tags = dict(add=[dict(tag="harbor")], description="")
        self.assertTrue(blocks.usable(only_tags, optional_description=True))
        self.assertFalse(blocks.usable(only_tags))
        self.assertFalse(blocks.usable(dict(add=[], description=""), optional_description=True))

    def test_existing_prompt_and_quality_take_priority(self):
        variant = dict(tags=["night", "day", "from_above", "outdoors", "sitting", "1girl",
                             "masterpiece", "blue_tint", "rain"])
        result, = prompt_edits(["day", "from below", "indoors", "standing", "solo"], [variant], set(),
                               block="prompt_tags", quality="blue tint")
        self.assertEqual(result["add"], [dict(tag="1girl"), dict(tag="rain")])
        self.assertFalse(result["remove"])

    def test_checklist_keeps_action_across_alternatives_and_preserves_input(self):
        source = ["(black coat:1.2)", "night"]
        rows = [dict(required=["black_coat", "skating", "ice rink", "night"], tags=["ice_rink", "snow"]),
                dict(tags=["day", "skating", "scarf"])]
        results = prompt_edits(source, rows, set(), block="prompt_tags", wishes="Каток, фигурист")
        for edit, extra in zip(results, ("snow", "scarf")):
            self.assertEqual([x["tag"] for x in edit["add"]], ["skating", "ice rink", extra])
            self.assertFalse(edit["remove"])
            self.assertFalse(edit["why"])
        self.assertEqual(source, ["(black coat:1.2)", "night"])
        self.assertEqual(grammar(3, block="prompt_tags", checklist=32).count("required"), 1)
        self.assertNotIn("required", grammar(3, block="prompt_tags"))

    def test_short_briefs_keep_room_for_variation(self):
        for brief, size in [("", 0), ("Маяк", 1), ("Лодка,шторм", 2), ("Заснеженный горный домик", 3)]:
            self.assertEqual(blocks.checklist_limit(brief), size)
        start = grammar(3, block="prompt_tags", checklist=1).splitlines()[0]
        self.assertIn("(tag)?", start)
        self.assertEqual(start.count("variant"), 3)
        self.assertIn("original scene", blocks.request("prompt_tags", [], 3, instruction="Маяк"))

    def test_conflict_with_preserved_prompt_is_reported(self):
        result, = prompt_edits(["outdoors"], [dict(required=["indoors"], tags=["window"])],
                               set(), block="prompt_tags", wishes="В помещении")
        self.assertIn("indoors", result["why"])
        self.assertEqual(result["add"], [dict(tag="window")])

    def test_render_metadata_is_not_a_visual_feature(self):
        junk = ["1280x720 resolution", "high_resolution", "8K", "1024 x 1024", "single viewpoint",
                "detailed", "cfg scale 5", "30 steps", "1920×1080", "16:9"]
        real = ["8k race", "high contrast", "detailed armor", "2girls", "film grain", "starry sky"]
        result, = prompt_edits([], [dict(tags=junk + real)], set(), block="prompt_tags")
        self.assertEqual([item["tag"] for item in result["add"]], real)
        env, = prompt_edits([], [dict(tags=junk + ["2girls", "forest"])], set(), block="environment")
        self.assertEqual(env["add"], [dict(tag="forest")])

    def test_block_cues_rotate_and_match_forced_focus(self):
        for field in blocks.DIRECTIONS:
            previous = blocks.block_cues(field, 3)
            cues = blocks.block_cues(field, 3)
            self.assertTrue(set(previous).isdisjoint(cues))
            prompt = blocks.request(field, [], 3, instruction="туман", cues=cues)
            rules = blocks.rules(field, 3, [], cues=cues)
            for cue in cues:
                self.assertIn(cue, prompt)
                self.assertIn(cue, rules)

    def test_wishes_change_treatment_without_suggesting_a_competing_story(self):
        for field in blocks.DIRECTIONS:
            cues = blocks.block_cues(field, 3, directed=True)
            self.assertTrue(set(cues).issubset(blocks.TREATMENTS[field]))
            self.assertIn("required", blocks.request(field, [], 3, instruction="дуэт", cues=cues))
            self.assertIn("required", blocks.rules(field, 3, [], cues=cues, checklist=1))
            self.assertNotIn("required", blocks.rules(field, 3, []))
        variants = [dict(required=["dancing", "2girls", "white hair"], tags=["twirling", "smile"]),
                    dict(tags=["dancing", "holding hands"])]
        a, b = prompt_edits(["2girls"], variants, {0}, block="scene_tags", wishes="танцуют")
        self.assertEqual([x["tag"] for x in a["add"]], ["dancing", "twirling", "smile"])
        self.assertEqual([x["tag"] for x in b["add"]], ["dancing", "holding hands"])

    def test_short_shared_list_leaves_space_for_variation(self):
        wish = "Акварель с очень тонким синим контуром"
        self.assertEqual(blocks.checklist_limit(wish, "base_tags"), 3)
        self.assertEqual(blocks.checklist_limit("акварель", "base_tags"), 1)
        self.assertEqual(blocks.checklist_limit("", "base_tags"), 0)
        self.assertEqual(blocks.checklist_limit(wish, "prompt_tags"), 6)
        self.assertEqual(blocks.checklist_limit("word " * 90, "prompt_tags"), 32)


    def test_strip_repeated_option_indices_without_changing_cast_or_style(self):
        labels = ["2girls", "2stars", "2red dress", "2city", "2night", "2d"]
        self.assertEqual(gp.visual_tags(labels), ["2girls", "stars", "red dress", "city", "night", "2d"])
        self.assertEqual(gp.visual_tags(["1girl", "1st place", "3d", "2tone"]), ["1girl", "1st place", "3d", "2tone"])

    def test_creative_cue_is_not_a_free_prompt(self):
        row = dict(focus="a fleeting motion", tags=["a fleeting motion"] * 3)
        edit, = prompt_edits([], [row], set(), block="prompt_tags")
        self.assertFalse(blocks.usable(edit, optional_description=True))

    def test_group_can_have_different_poses(self):
        variant = dict(tags=["1girl", "solo", "standing", "sitting"])
        result, = prompt_edits([], [variant], set(), block="prompt_tags", wishes="Две девушки")
        self.assertEqual([item["tag"] for item in result["add"]], ["2girls", "standing", "sitting"])

    def test_whole_prompt_keeps_both_booru_tags_and_free_phrases(self):
        variant = dict(tags=["from_below", "lapis clockwork feathers"])
        variant["description"] = "The clockwork bird spreads its lapis feathers above the town."
        edit = prompt_edits([], [variant], set(), block="prompt_tags")[0]
        self.assertEqual(edit["add"], [{"tag": "from below"}, {"tag": "lapis clockwork feathers"}])
        self.assertEqual(edit["description"], variant["description"])
        self.assertNotIn("from_below", grammar(1, parts=[], block="prompt_tags"))

    def test_repeated_option_numbers_are_retried_without_banning_digits(self):
        prose = "A girl climbs a ladder to inspect the prototype."
        tags = "1girl solo ladder climbing looking_up window gloves workshop sunlight metal robot model2020".split()
        self.assertTrue(blocks.usable(dict(description=prose, add=[dict(tag=t) for t in tags])))
        self.assertFalse(blocks.usable(dict(description=prose, add=[dict(tag=t+"1") for t in tags])))

    def test_pair_action_guides_every_cast_without_constraining_vocabulary(self):
        for action in ("playing a duet", "holding_hands", "facing each other"):
            self.assertIn("both participants", blocks.request("character_tags", [action], 3))
        self.assertNotIn("both participants", blocks.request("character_tags", ["solo"], 3))
        self.assertNotIn("2girls", blocks.rules("character_tags", 3, ["duet"]))

    def test_unknown_terms_are_preserved_without_rewriting(self):
        response = dict(tags=["rain collector", "lapis ripples", "osaka", "misty", "track", "copper rain"])
        response["description"] = "A meandering track vanishes under the weathered copper arch."
        edit = prompt_edits(["misty"], [response], {0}, block="environment")[0]
        self.assertEqual(edit["description"], response["description"])
        self.assertEqual(edit["remove"], [])
        self.assertEqual([x["tag"] for x in edit["add"]],
                         ["rain collector", "lapis ripples", "osaka", "track", "copper rain"])

    def test_duplicate_suggestions_do_not_repeat_input(self):
        v = dict(tags=["RED scarf", "fog", "fog", "sunlight", "pine_tree", "Sunlight"])
        edits = prompt_edits(["red scarf", "pine tree"], [v], {0}, block="prompt_tags")
        self.assertEqual(edits[0]["add"], [{"tag": "fog"}, {"tag": "sunlight"}])

    def test_only_new_block_tags_survive_and_solo_needs_no_prose(self):
        fixed = ["flowering tree", "facing viewer"]
        row = dict(tags=["1 girl", "flowering-tree background", "standing", "facing-viewer", "fullbody",
                         "flowering tree facing viewer", "full bodylong hair",
                         "masterpiece", "red hair", "artist x", "robe"],
                   description="She stands by a flowering tree.")
        v, = prompt_edits(fixed, [row], {0, 1}, block="character_tags", quality="artist x")
        self.assertEqual([x["tag"] for x in v["add"]], ["1girl", "long hair", "red hair", "robe"])
        self.assertFalse(v["description"])
        self.assertFalse(v["remove"])
        self.assertEqual(fixed, ["flowering tree", "facing viewer"])

    def test_group_can_keep_prose_and_scene_keeps_interaction(self):
        pair, = prompt_edits([], [dict(required=["two adults"], tags=["solo", "1girl", "red hair"])],
                             set(), block="character_tags", wishes="Две взрослые женщины")
        self.assertEqual([x["tag"] for x in pair["add"]], ["2girls", "two adults", "red hair"])
        solo, = prompt_edits([], [dict(tags=["male", "solo", "hoodie", "night", "outdoors"])],
                             set(), block="character_tags")
        self.assertEqual([x["tag"] for x in solo["add"]], ["1boy", "solo", "hoodie"])
        row = dict(tags=["2girls", "blue eyes", "red hair"],
                   description="The taller woman has red hair.")
        group, = prompt_edits([], [row], set(), block="character_tags")
        self.assertEqual(group["description"], row["description"])
        scene, = prompt_edits(["2girls"], [dict(tags=["2girls", "holding hands", "side view"],
                              description="A" * 146 + ".")], {0}, block="scene_tags")
        self.assertFalse(scene["description"])
        self.assertEqual([x["tag"] for x in scene["add"]], ["holding hands", "side view"])

    def test_style_does_not_change_pose_or_background(self):
        style, = prompt_edits([], [dict(tags=["ink wash", "bold outlines", "dynamic pose",
                                              "white background", "solo"])], set(), block="base_tags")
        self.assertEqual([x["tag"] for x in style["add"]], ["ink wash", "bold outlines"])

    def test_environment_cannot_relocate_held_objects_or_clothes(self):
        context = ["sitting on a bench", "holding an open book", "red scarf"]
        row = dict(tags=["pier", "wooden bench", "red scarf on bench", "empty wooden bench",
                         "book on railing", "bookshelf", "mist"],
                   description="The red scarf rests on top of a book.")
        env, = prompt_edits(context, [row], set(), block="environment")
        self.assertEqual([x["tag"] for x in env["add"]], ["pier", "wooden bench", "bookshelf", "mist"])
        self.assertFalse(env["description"])
        independent, = prompt_edits([], [row], set(), block="environment")
        self.assertEqual(len(independent["add"]), len(row["tags"]))

    def test_repeated_modifiers_are_detected_without_banning_a_theme(self):
        labels = ["roof", "steps", "river", "road", "hill", "ground"]
        self.assertTrue(blocks.repetitive_tags([dict(tag="snowy " + t) for t in labels]))
        self.assertFalse(blocks.repetitive_tags([dict(tag=t) for t in labels]))
        self.assertTrue(blocks.repetitive_tags([dict(tag=t) for t in
                                                "long black hair green eyes pale skin".split()]))
        self.assertTrue(blocks.repetitive_tags([dict(tag=f"{i} years") for i in range(20, 36)]))

    def test_color_and_hair_tags_keep_their_meaning_outside_json(self):
        v = dict(tags=["1boy", "cabinetmaker", "watch", "vest", "short_hair", "white hair", "dark_green_eyes", "scar"])
        tags = list(blocks.unpack("character_tags", v, []))
        self.assertEqual(tags[0], "1boy")
        self.assertEqual(tags[4:7], ["short hair", "white hair", "dark green eyes"])

    def test_description_and_tags_are_per_variant(self):
        variants = [dict(add=[{"tag": v} for v in ("wind", "bird")],
                         description="Four ravens rise above the tiled roofs.")]
        self.assertTrue(blocks.usable(variants[0]))
        for copied in ("The trace of a recent event.", blocks.PROSE_EXAMPLE):
            self.assertFalse(blocks.usable(dict(variants[0], description=copied)))
        self.assertFalse(blocks.usable(dict(description="A shadow shadow shadow moves past the door.")))
        self.assertFalse(blocks.usable(dict(variants[0], add=[{"tag":"description of the foreground accent"}])))
        self.assertFalse(blocks.usable(dict(variants[0], add=[{"tag":"user3759"}, {"tag":"user3760"}])))
        self.assertFalse(blocks.usable(dict(variants[0], add=[{"tag":"How does the silhouette relate to the stadium"}])))
        self.assertFalse(blocks.usable(dict(variants[0], add=[{"tag": t} for t in "abcde"])))
        self.assertTrue(blocks.usable(dict(variants[0], add=[{"tag":"user interface"}])))
        self.assertTrue(blocks.usable(dict(variants[0], add=[{"tag":"unusual handmade astrolabe"}])))

    def test_assembly_preserves_prose_and_tag_separators(self):
        s = "copper, film grain\nSoft shadows reveal the grain of the wood."
        combined = server.join_tags(s, "harbor", "morning")
        self.assertEqual(combined, s + "\nharbor, morning")
        self.assertEqual(server.with_quality({"prompt": combined}, "highres")["prompt"],
                         "highres, " + combined)

    def test_instruction_mode_supports_phrases_and_exact_pins(self):
        phrase = "A worker in a blue shirt polishes the brass bell."
        response = dict(remove=[phrase, "night"], add=["misty", "A long shadow falls across the dock."])
        edit = prompt_edits([phrase, "night"], [response], {0})[0]
        self.assertEqual(edit["remove"], [1])
        self.assertEqual([e["tag"] for e in edit["add"]], response["add"])


class NegativePromptTest(unittest.TestCase):
    def request(self, **kw):
        return dict(dict(mode="basic", parts=[], strength=50, count=1, categories=list(NEGATIVE_GROUPS)), **kw)

    def test_basic_accepts_empty_prompt_and_respects_categories(self):
        data = self.request(categories=["text"])
        _, locked, choices, limit, conflicts = negative_request(data)
        self.assertIn("watermark", choices)
        self.assertNotIn("bad hands", choices)
        variants = [dict(add=["bad hands", "text", "text", "signature"], remove=[], why="test")]
        result = negative_edits(data, variants, locked, choices, limit, conflicts)[0]
        self.assertEqual(result["add"], [{"tag": "text"}, {"tag": "signature"}])

    def test_negative_can_introduce_new_context_specific_defects(self):
        data = self.request(mode="context", positive="concertina, soft focus")
        _, locked, choices, limit, conflicts = negative_request(data)
        variants = [dict(add=["misaligned bellows", "concertina"], remove=[], why="test")]
        result = negative_edits(data, variants, locked, choices, limit, conflicts)[0]
        self.assertEqual(result["add"], [{"tag": "misaligned bellows"}])

    def test_context_blocks_positive_branches_and_inherited_exclusions(self):
        data = self.request(mode="context", positive="holding sword, (blurry_background:1.2), {glitch | film}, 2girls",
                            inherited="(watermark:1.4)")
        _, _, choices, _, _ = negative_request(data)
        self.assertIn("malformed sword", choices)
        for value in ("glitch", "blurry background", "blurry", "watermark", "multiple girls", "extra people"):
            self.assertNotIn(value, choices)

    def test_refine_preserves_pins_weights_and_templates(self):
        data = self.request(mode="refine", positive="bokeh, poster, noise, glitch",
                            parts=["low quality", "low_quality", "blurry", "text", "(noise:1.3)", "{glitch|fog}"],
                            locked=[3])
        _, locked, choices, limit, conflicts = negative_request(data)
        self.assertNotIn("low quality", choices)
        result = negative_edits(data, [dict(add=["lowres"], remove=[], why="test")],
                                locked, choices, limit, conflicts)[0]
        self.assertEqual(result["remove"], [1, 2])

    def test_negative_validation(self):
        for kw in (dict(mode="context"), dict(mode="refine"), dict(categories=[]),
                   dict(categories=["unsupported"]), dict(instruction="a"*1201), dict(positive=42)):
            with self.assertRaises(ValueError):
                negative_request(self.request(**kw))

    def test_shared_presets_and_stale_writes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(server, "ROOT", Path(tmp)):
            def presets(**args):
                return server.command("/prompt/presets", args)["items"]
            original = "(low quality:1.3), watermark"
            presets(op="save", name="Портрет", text=original, project_id="first")
            self.assertEqual(presets(project_id="other"), [dict(name="Портрет", text=original)])
            for change in (dict(name="Портрет", text="new"), dict(name="", text="test"),
                           dict(name="test", text=""), dict(name="test", text="x"*16001)):
                with self.assertRaises(ValueError):
                    presets(op="save", **change)
            presets(op="save", name="Портрет", text="blurry", previous=original)
            with self.assertRaises(ValueError):
                presets(op="delete", name="Портрет", previous=original)
            self.assertEqual(presets(op="delete", name="Портрет", previous="blurry"), [])


class ModelTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.assistant = Assistant(Path(tmp.name), None)
        self.folder = self.assistant.folder
        self.folder.mkdir(parents=True)

    def test_select_and_rescan(self):
        with self.assertRaises(ValueError):
            self.assistant.select_model(None)
        for name in ("Other.GGUF", DEFAULT_MODEL, "mmproj-test.gguf", "model-00002-of-00002.gguf"):
            (self.folder / name).write_bytes(b"GGUF")
        (self.folder / "empty.gguf").touch()
        self.assertEqual(self.assistant.models(), [DEFAULT_MODEL, "Other.GGUF"])
        self.assertEqual(self.assistant.select_model(None), self.folder / DEFAULT_MODEL)
        self.assertEqual(self.assistant.select_model("Other.GGUF"), self.folder / "Other.GGUF")
        (self.folder / DEFAULT_MODEL).unlink()
        self.assertEqual(self.assistant.models(), ["Other.GGUF"])
        with self.assertRaises(ValueError):
            self.assistant.select_model(DEFAULT_MODEL)

    def test_only_local_model_names(self):
        (self.folder / DEFAULT_MODEL).write_bytes(b"GGUF")
        for name in ("", "../" + DEFAULT_MODEL, str(self.folder / DEFAULT_MODEL), "danbooru.csv", []):
            with self.assertRaises(ValueError):
                self.assistant.select_model(name)

    def test_split_model_in_subdirectory_needs_all_local_parts(self):
        group = self.folder / "Проверка"
        group.mkdir()
        first = group / "Qwen4-35B-A3B-UD-IQ3_S-00001-of-00002.gguf"
        second = group / "Qwen4-35B-A3B-UD-IQ3_S-00002-of-00002.gguf"
        first.write_bytes(b"GGUF-1")
        (self.folder / second.name).write_bytes(b"GGUF-2")
        group.joinpath(second.name + ".part").write_bytes(b"GGUF-2")
        self.assertEqual(self.assistant.models(), [])
        second.write_bytes(b"bad")
        self.assertEqual(self.assistant.models(), [])
        second.write_bytes(b"GGUF-2")
        key = first.relative_to(self.folder).as_posix()
        with patch.object(server, "ASSISTANT", self.assistant):
            self.assertEqual(server.command("/prompt/models", {}), {"models": [key], "sizes": {key: 12}})
        self.assertEqual(self.assistant.select_model(key), first)
        with self.assertRaises(ValueError):
            self.assistant.select_model(second.relative_to(self.folder).as_posix())
        second.unlink()
        with self.assertRaises(ValueError):
            self.assistant.select_model(key)

    def test_subfolder_duplicates_and_hidden_cache(self):
        for folder in ("A", "B", ".cache"):
            (self.folder / folder).mkdir()
            (self.folder / folder / "test.gguf").write_bytes(b"GGUF")
        self.assertEqual(self.assistant.models(), ["A/test.gguf", "B/test.gguf"])
        self.assertEqual(self.assistant.select_model("B/test.gguf"), self.folder / "B/test.gguf")
        for name in ("A/../B/test.gguf", "test.gguf", ".cache/test.gguf"):
            with self.assertRaises(ValueError):
                self.assistant.select_model(name)


class GenerationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.app = Assistant(Path(tmp.name), threading.RLock())
        self.app.folder.mkdir(parents=True)
        (self.app.folder / DEFAULT_MODEL).write_bytes(b"GGUF")
        self.app.exe = Path(sys.executable)
        self.data = dict(parts=["rain", "sky"], instruction="Добавь туман", count=1,
                         strength=70, mode="full", request="test")
        self.calls = []

    def simulate(self, *outputs):
        # Use real pipes so a stalled producer must be killed before the retry.
        original = subprocess.Popen

        def launch(args, **kwargs):
            output, delay = outputs[len(self.calls)]
            self.calls.append(args)
            script = f"import sys,time;sys.stdout.buffer.write({output!r});sys.stdout.flush();time.sleep({delay})"
            return original([sys.executable, "-B", "-c", script], **kwargs)

        return patch.object(gp.subprocess, "Popen", launch)

    def test_budget_scales_and_is_bounded(self):
        small = gp.response_budget(self.data, set())
        large = dict(self.data, parts=["green tree"] * 46)
        budget = gp.response_budget(large, set())
        self.assertLess(small, budget)
        self.assertLess(budget, 512)
        self.assertEqual(gp.response_budget(large, set(range(46))), small)
        self.assertEqual(gp.response_budget(dict(large, count=3), set()), 3 * budget)
        self.assertGreater(gp.response_budget(dict(large, instruction="туман " * 120), set()), budget)
        self.assertLessEqual(gp.response_budget(dict(large, parts=["x"] * 8000, count=3), set()), 4096)

    def test_generator_ignores_legacy_check_flag_and_keeps_prose(self):
        data = dict(self.data, field="environment", mode="random", parts=[])
        record = dict(tags=["old pier", "fishing nets", "fog", "brass", "blue", "misty"])
        record["description"] = "A brass bell sways just above the still water."
        raw = json.dumps([record]).encode()
        for checked in [False, True]:
            self.calls.clear()
            with self.simulate((raw, 0)):
                result = self.app.improve(dict(data, check_tags=checked), lambda: False)["variants"][0]
            self.assertEqual(len(self.calls), 1)
            self.assertEqual(len(result["add"]), 6)
            self.assertEqual(result["description"], record["description"])

    def test_constructor_sends_level_to_model_and_fits_result(self):
        data = dict(self.data, field="character_tags", detail="low", mode="random", instruction="", parts=[])

        def fake_model(args, guard, directory, deadline):
            self.assertIn("2-3 concise", Path(directory, "prompt.txt").read_text(encoding="utf-8"))
            self.assertNotIn("description", Path(directory, "edit.gbnf").read_text(encoding="utf-8"))
            return b'[{"tags":["1girl","witch","elaborate pointed hat"]}]', b"", 0, False

        with patch.object(self.app, "_run_attempt", side_effect=fake_model):
            result = self.app.improve(data, lambda: False, token_count=len)["variants"][0]
        self.assertEqual([item["tag"] for item in result["add"]], ["1girl", "witch"])

    def test_retry_repairs_only_missing_slot_and_keeps_plan(self):
        data = dict(self.data, field="environment", mode="random", parts=[], instruction="", count=3)
        schemas = []

        def fake_model(args, guard, directory, deadline):
            schemas.append(Path(directory, "edit.gbnf").read_text(encoding="utf-8"))
            names = ("harbor", "harbor", "mountain") if len(schemas) == 1 else ("alley", "desert", "forest")
            rows = [dict(tags=[name, "fog", "dawn"]) for name in names]
            return json.dumps(rows).encode(), b"", 0, False

        with patch.object(self.app, "_run_attempt", side_effect=fake_model):
            result = self.app.improve(data, lambda: False)["variants"]
        self.assertEqual(len(schemas), 2)
        self.assertEqual(schemas[0], schemas[1])
        self.assertEqual([v["add"][0]["tag"] for v in result], ["harbor", "desert", "mountain"])

    def test_short_style_is_retried_and_prose_is_ignored(self):
        data = dict(self.data, field="base_tags", mode="random", parts=[])
        record = dict(tags=["chalk", "crosshatching", "sepia", "diffuse", "speckled"],
                      description="Chalk dust settles unevenly into the rough paper.")
        raw = json.dumps([record]).encode()
        bad = json.dumps([dict(tags=["chalk", "chalk"])]).encode()
        with self.simulate((bad, 0), (raw, 0)):
            result = self.app.improve(data, lambda: False)["variants"][0]
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(result["description"], "")
        self.assertEqual([x["tag"] for x in result["add"]], record["tags"])


    def test_one_call_keeps_distinct_tag_sets_without_prose(self):
        data = dict(self.data, field="prompt_tags", mode="random", parts=[], instruction="", count=3)
        rows = [dict(tags=["forest", "bird"], description=""),
                dict(tags=["BIRD", "Forest"], description="A bird in a tree."),
                dict(tags=["ship", "harbor"], description="")]
        with self.simulate((json.dumps(rows).encode(), 0)):
            result = self.app.improve(data, lambda: False)["variants"]
        self.assertEqual(len(self.calls), 1)
        self.assertEqual([v["add"][0]["tag"] for v in result], ["forest", "ship"])

    def test_scene_plan_is_assembled_once_in_prompt_order(self):
        data = dict(self.data, field="prompt_tags", mode="random", parts=["night"], instruction="Фонарь", count=2)
        scene = "A guide passes the lantern to a traveler."
        row = dict(scene=scene, subjects=["guide", "traveler"], action=["passing", "lantern"],
                   environment=["bridge", "night"], lighting=["warm light"], composition=[], keep_scene=True)
        rows = [dict(row, required=["lantern"]), dict(row, environment=[], keep_scene=False)]
        with self.simulate((json.dumps(rows).encode(), 0)):
            first, second = self.app.improve(data, lambda: False)["variants"]
        self.assertEqual(len(self.calls), 1)
        self.assertEqual([i["tag"] for i in first["add"]],
                         ["lantern", "guide", "traveler", "passing", "bridge", "warm light"])
        self.assertEqual(first["description"], scene)
        self.assertFalse(second["description"])
        self.assertEqual(second["add"][0]["tag"], "lantern")

    def test_optional_spellings_and_quality_budget_in_single_pass(self):
        data = dict(self.data, field="prompt_tags", mode="random", parts=[], instruction="fox, low angle")
        (self.app.folder / "danbooru.csv").write_text("from_below,0,100,low_angle\nfox,0,300,\n")
        sentence = "The fox watches mist rise over an alpine lake."

        def run(args, guard, directory, deadline):
            prompt = Path(directory, "prompt.txt").read_text(encoding="utf8")
            self.assertIn("134 CLIP tokens", prompt)
            self.assertIn("from_below", prompt)
            self.assertNotIn("from_below", Path(directory, "edit.gbnf").read_text(encoding="utf8"))
            record = dict(description=sentence, tags=["fox", "low_angle", "opal mist"])
            return json.dumps([record]).encode(), b"", 0, False

        with patch.object(self.app, "_run_attempt", run):
            output, = self.app.improve(data, lambda: False, token_count=lambda text: 16)["variants"]
        self.assertIn(dict(tag="from below"), output["add"])
        self.assertIn(dict(tag="opal mist"), output["add"])
        self.assertEqual(output["description"], sentence)
        self.assertIsNone(self.app.active)


    def test_stream_handles_chunks_escapes_duplicates_and_variants(self):
        guard = gp.EditLoop(["rain"] * 5, set())
        sample = ('[{"remove":["rain","rain","rain","rain","rain"],'
                  '"add":["black hair","black shoes","black dress","black shirt","туман","a\\"b]"]}]')
        for byte in (sample + sample).encode():
            self.assertFalse(guard.feed(bytes([byte])))
        self.assertTrue(gp.EditLoop([], set()).feed(b'[{"remove":[],"add":["' + b"fog " * 28))
        self.assertTrue(gp.EditLoop(["x"], set()).feed(b'[{"remove":["x","x","x","x"'))

    def test_loop_is_interrupted_and_only_retry_is_returned(self):
        loop = b'[{"remove":["rain"],"add":[' + b'"fog","rain",' * 4
        valid = b'[{"remove":[],"add":["cloud"]}]'
        with self.simulate((loop, 10), (valid, 0)), patch.object(gp, "REQUEST_TIMEOUT", 5):
            result = self.app.improve(self.data, lambda: False)["variants"][0]
        self.assertEqual(result["remove"], [])
        self.assertEqual(result["add"], [{"tag": "cloud"}])
        self.assertEqual(len(self.calls), 2)
        for args in self.calls:
            self.assertEqual(int(args[args.index("-n")+1]), gp.response_budget(self.data, set()))
            self.assertIn("--dry-multiplier", args)
        dry = [float(args[args.index("--dry-multiplier")+1]) for args in self.calls]
        self.assertGreater(dry[1], dry[0])
        self.assertIsNone(self.app.active)

    def test_two_loops_stop(self):
        loop = (b'[{"remove":[],"add":[' + b'"fog",' * 5, 0)
        with self.simulate(loop, loop), self.assertRaisesRegex(ValueError, "дважды"):
            self.app.improve(self.data, lambda: True)
        self.assertEqual(len(self.calls), 2)
        self.assertIsNone(self.app.active)

    def test_cancel_between_attempts_does_not_restart(self):
        def cancel(process, guard, timeout):
            self.app.cancel("test")
            process.stdout.close()
            return b"", True

        with self.simulate((b"", 10)), patch.object(gp, "read_reply", cancel), self.assertRaisesRegex(ValueError, "прервана"):
            self.app.improve(self.data, lambda: False)
        self.assertEqual(len(self.calls), 1)
        self.assertIsNone(self.app.active)

    def test_cancel_during_preparation_prevents_generation(self):
        data = dict(self.data, field="prompt_tags", mode="random", parts=[])
        with self.simulate(), patch.object(
                danbooru, "load", side_effect=lambda folder: self.app.cancel("test") or danbooru.Vocabulary()):
            with self.assertRaisesRegex(ValueError, "прервана"):
                self.app.improve(data, lambda: False)
        self.assertFalse(self.calls)
        self.assertIsNone(self.app.active)

    def test_stalled_process_does_not_retry(self):
        with self.simulate((b"", 10)), patch.object(gp, "REQUEST_TIMEOUT", 0.25), self.assertRaisesRegex(ValueError, "не успел"):
            self.app.improve(self.data, lambda: True)
        self.assertEqual(len(self.calls), 1)
        self.assertIsNone(self.app.active)

    def test_no_retry_for_unrelated_failure(self):
        with self.simulate((b"bad json", 0)), self.assertRaisesRegex(ValueError, "разобрать"):
            self.app.improve(self.data, lambda: False)
        self.assertEqual(len(self.calls), 1)

    def test_negative_generation_keeps_existing_settings(self):
        data = dict(self.data, mode="basic", categories=["text"])
        with self.simulate((b'[{"add":["logo"],"remove":[],"why":"ok"}]', 0)):
            self.app.improve(data, lambda: False, negative=True)
        args, = self.calls
        self.assertEqual(args[args.index("-n")+1], "400")
        self.assertEqual(args[args.index("--dry-multiplier")+1], "1.5")


class PromptTest(unittest.TestCase):
    def edits(self, parts, adds, removes, **options):
        data = dict(parts=parts, strength=45, mode="full", count=1)
        data.update(options)
        _, locked = build_request(data)
        return prompt_edits(parts, [dict(add=adds, remove=removes)], locked)[0]

    def test_instruction_overrides_modes_and_appearance(self):
        for mode, direction in MODES.items():
            prompt, locked = build_request(dict(parts=["{char1}", "(sky:1.3)"], strength=70, count=1,
                                                mode=mode, instruction="Замени небо", field="appearance"))
            self.assertFalse(locked)
            self.assertIn("Замени небо", prompt)
            self.assertNotIn(direction, prompt)
            self.assertNotIn("Preserve weights", prompt)
            self.assertNotIn("Only remove redundant", prompt)
            self.assertIn(direction, build_request(dict(parts=["sky"], strength=70, count=1, mode=mode))[0])

    def test_instruction_overrides_mode_until_cleared(self):
        data = dict(parts=["night"], strength=70, count=1)
        prompts = [build_request(dict(data, mode=mode, instruction="Добавь туман"))[0] for mode in MODES]
        self.assertEqual(len(set(prompts)), 1)
        for mode, direction in MODES.items():
            prompt, _ = build_request(dict(data, mode=mode, instruction="  \n  "))
            self.assertIn(direction, prompt)
        with self.assertRaises(ValueError):
            build_request(dict(data, mode="free", instruction="Добавь туман"))

    def test_only_manual_pins_block_removal(self):
        parts = ["{char1}", "{rain | snow}", "(sky:1.3)", "artist", "night", "1girl", "black hair",
                 "blue eyes", "BREAK", "<lora:custom:1>", "Своя фраза", "unknown", "solo", "hat", "city"]
        result = self.edits(parts, [], parts, locked=[4])
        self.assertEqual(result["remove"], [i for i in range(len(parts)) if i != 4])
        self.assertEqual(self.edits(parts, [], parts)["remove"], list(range(len(parts))))

    def test_all_additions_survive_even_in_clean_with_instruction(self):
        adds = ["artist", "fog", "sky", "sky", "1girl", "black hair", "name_(series)", "(rain:1.2)",
                "custom", "masterpiece", "blue eyes", "ещё тег", "{night|day}", "BREAK", "<lora:x:1>"]
        result = self.edits(["sky", "1girl"], adds, [], negative="fog", base="rain", mode="clean",
                            instruction="Добавь теги", strength=1)
        self.assertEqual([x["tag"] for x in result["add"]], adds)
        self.assertEqual(result["add"][2], {"tag": "sky"})

    def test_no_automatic_cuts_or_dictionary_dependency(self):
        parts = ["sky", "sky", "Звёздное небо"]
        result = prompt_edits(parts, [dict(add=["new"], remove=[])], set())[0]
        self.assertNotIn("dictionary", result)
        self.assertEqual(result["remove"], [])
        self.assertEqual(result["add"], [dict(tag="new")])

    def test_duplicate_occurrences_and_locks(self):
        parts = ["sky", "sky", "sky"]
        self.assertEqual(self.edits(parts, [], ["sky"], locked=[2])["remove"], [1])
        self.assertEqual(self.edits(parts, [], parts, locked=[1])["remove"], [0, 2])

    def test_exact_names_and_independent_variants(self):
        parts = ["rain", "(rain:1.2)", "rain", "rain cloud", "{day|night}"]
        variants = [dict(add=["sun"], remove=["rain", "missing", "{day|night}"]),
                    dict(add=[], remove=["(rain:1.2)", "rain", "rain", "rain"]),
                    dict(add=[], remove=[])]
        result = prompt_edits(parts, variants, set())
        self.assertEqual([v["remove"] for v in result], [[2, 4], [0, 1, 2], []])
        self.assertEqual(result[0]["add"], [{"tag": "sun"}])

    def test_uncommon_phrases_and_short_names_survive(self):
        raw = ["starry night", "neon", "artist", "fog", "new custom tag"]
        result = self.edits(["night"], raw, ["night"], negative="fog")
        self.assertNotIn("dictionary", result)
        self.assertEqual([x["tag"] for x in result["add"]], raw)
        self.assertTrue(all(set(x) == {"tag"} for x in result["add"]))
        self.assertEqual(result["remove"], [0])

    def test_grammar_only_allows_editable_names_in_removals(self):
        rules = grammar(1, parts=["(rain:1.2)", "fog", "snow"], locked={1})
        self.assertIn("(rain:1.2)", rules)
        self.assertIn("snow", rules)
        self.assertNotIn("fog", rules)
        for field in ("keep", "edits", "why"):
            self.assertNotIn(field, rules)
        self.assertNotIn("source", grammar(1, parts=["fog"], locked={0}))
        self.assertNotIn("source", grammar(1))

    def test_request_validation(self):
        for invalid in (dict(count=4), dict(mode="invalid"), dict(locked=[3]), dict(strength=-1)):
            with self.assertRaises(ValueError):
                self.edits(["sky"], [], [], **invalid)
