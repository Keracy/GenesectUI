"""Card regression tests. No network, ComfyUI or user data."""
import base64
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from PIL import Image
import genesect_server as api
import genesect_cards as cards


class CardsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = patch.object(api, "ROOT", Path(tmp.name))
        root.start()
        self.addCleanup(root.stop)
        self.form = dict(scenes=[dict(count=1, prompt="{char1} watches {char1}")],
                         characters_cards=[dict(name="Nora", base="archer", full="archer, red cloak"),
                                           dict(name="Other", enabled=False)],
                         artists_cards=[dict(name="Ink", base="@ink", full="@ink, charcoal"),
                                        dict(name="Unused", enabled=False)])

    def test_empty_randomizer_can_be_saved_but_not_generated(self):
        blank = dict(template="", characters_cards=[], artists_cards=[], scenes=[])
        project = api.command("/project/save", dict(name="Blank", form=blank))
        restored = api.read_project(project["id"])["form"]
        for key, value in blank.items():
            self.assertEqual(restored[key], value)
        with self.assertRaisesRegex(ValueError, "Список персонажей"):
            api.command("/validate", restored)
        restored["characters_cards"] = self.form["characters_cards"]
        with self.assertRaisesRegex(ValueError, "Добавьте хотя бы одну сцену"):
            api.command("/preview", restored)

    def test_legacy_blocks_are_ignored_and_inline_choices_still_work(self):
        self.form["template"] = "ink, {sun|rain}"
        self.form["base_blocks"] = [dict(id="light", name="Light", enabled=True,
                                         options=["studio", "rim light"], selected=-1)]
        self.form["scenes"][0]["exclude_blocks"] = ["old"]
        draft = api.project_form(self.form)
        self.assertNotIn("base_blocks", draft)
        self.assertNotIn("exclude_blocks", draft["scenes"][0])
        config, rows, ways = api.prepare_scenes(self.form, 3, True)
        self.assertNotIn("base_blocks", config)
        self.assertEqual(ways, 2)
        for row in rows:
            self.assertIn(row["prompt"].split("\n")[0], ("ink, sun, @ink, charcoal", "ink, rain, @ink, charcoal"))

    def test_roles_and_artist_modes(self):
        data = api.command("/preview", self.form)
        self.assertEqual(data["cast_size"], 1)
        self.assertEqual(data["roles"][0], ["Nora"])
        self.assertEqual(data["samples"][0], "@ink, charcoal\n\narcher, red cloak watches archer")
        self.form["characters_cards"][0]["mode"] = "base"
        self.form["artists_cards"][0]["enabled"] = False
        self.assertEqual(api.command("/preview", self.form)["samples"][0], "archer watches archer")
        self.form["characters_cards"][0]["enabled"] = False
        with self.assertRaisesRegex(ValueError, "Список персонажей"):
            api.command("/validate", self.form)

    def test_one_enabled_environment_drawn_per_frame(self):
        self.form.update(negative="blur", environments_cards=[
            dict(name="Coast", full="beach, waves"),
            dict(name="City", full="neon, skyline"),
            dict(name="Disabled", full="forest", enabled=False)])
        choose = api.RNG.choice
        draws = iter([0, 0, 1, 0])

        def choice(pool):
            if isinstance(pool[0], dict) and pool[0].get("name") == "Coast":
                self.assertEqual([c["name"] for c in pool], ["Coast", "City"])
                return pool[next(draws)]
            return choose(pool)

        with patch.object(api.RNG, "choice", side_effect=choice):
            config, rows, ways = api.prepare_scenes(self.form, 4, False)
        self.assertEqual(ways, 2)
        self.assertEqual([row["environment"] for row in rows], ["Coast", "Coast", "City", "Coast"])
        for row in rows:
            tags = "beach, waves" if row["environment"] == "Coast" else "neon, skyline"
            self.assertEqual(row["prompt"], "@ink, charcoal\n\narcher, red cloak watches archer, " + tags)
            self.assertEqual(row["negative_prompt"], "blur")
        for card in config["environments_cards"]:
            card["enabled"] = False
        self.assertEqual(api.prepare_scenes(config, 1, True)[2], 1)
        self.assertEqual(api.command("/preview", config)["samples"][0],
                         "@ink, charcoal\n\narcher, red cloak watches archer\nNegative prompt: blur")

    def test_scene_size_only_selects_characters_and_keeps_explicit_tags(self):
        for size, old_style in enumerate(("neutral", "girls", "boys"), 1):
            with self.subTest(size=size):
                data = dict(character_list="Robin, Nora, Alex", count_style=old_style,
                            scenes=[dict(count=size, prompt="portrait")])
                self.assertNotIn("count_style", api.project_form(data))
                config, rows, _ = api.prepare_scenes(data, 1, False)
                self.assertNotIn("count_style", config)
                self.assertEqual(len(set(rows[0]["cast"])), size)
                self.assertEqual(rows[0]["prompt"], ", ".join(rows[0]["cast"] + ["portrait"]))
        data["scenes"] = [dict(count=2, prompt="2girls, {char1} and {char2}")]
        preview = api.command("/preview", data)
        first, second = preview["roles"][0]
        self.assertEqual(preview["samples"][0], f"2girls, {first} and {second}")

    def test_old_variants_do_not_prefix_prompts(self):
        data = dict(add_hint=True, variants=[dict(characters=2, template="two friends")])
        config, rows, _ = api.prepare(data, 1)
        self.assertNotIn("add_hint", config)
        self.assertEqual(rows[0]["characters"], 2)
        self.assertEqual(rows[0]["prompt"], "two friends")

    def test_legacy_cast_migrates_as_complete_names(self):
        form = dict(character_list='"First, Series", Name (a,b), first_person, First person',
                    scenes=[dict(count=1, prompt="portrait")])
        migrated = api.project_form(form)
        self.assertEqual([x["full"] for x in migrated["characters_cards"]],
                         ["First, Series", "Name (a,b)", "first_person"])
        self.assertEqual(api.project_form(migrated), migrated)
        self.assertEqual(api.command("/validate", migrated)["cast_size"], 3)

    def test_project_and_series_store_independent_snapshots(self):
        self.form["environments_cards"] = [dict(name="Forest", full="trees, mist"), dict(name="Sky", enabled=False)]
        saved = api.command("/project/save", dict(name="Cards", form=self.form))
        config, frames, ways = api.prepare_scenes(saved["form"], 1, True)
        series = "2026-01-01_01-01-01_0001"
        api.save_json(api.ROOT / series / "queue.json",
                      dict(**config, images=frames, options=dict(size="512x512")))
        draft = api.draft_from_series(series)
        for k in ("characters_cards", "artists_cards", "environments_cards"):
            self.assertEqual(saved["form"][k], draft[k])
        self.assertEqual(ways, 1)
        self.form["artists_cards"][1]["enabled"] = True
        self.assertEqual(api.prepare_scenes(self.form, 1, True)[2], 2)
        self.assertFalse(api.read_project(saved["id"])["form"]["artists_cards"][1]["enabled"])

    def custom_cards(self, data):
        return [card for card in api.command("/cards/list", data)["items"]
                if not card["source"].startswith("preset:")]

    def test_style_presets_are_editable_and_seeded_once_per_project(self):
        presets = json.loads((api.UI / "styles.json").read_text(encoding="utf-8"))
        scope = dict(kind="artists")
        project = api.command("/project/save", dict(name="Studio", form=self.form))
        other = dict(scope, project_id=project["id"])
        items = api.command("/cards/list", scope)["items"]
        copies = api.command("/cards/list", other)["items"]
        self.assertEqual({card["name"]: card["full"] for card in items},
                         {preset["name"]: preset["tags"] for preset in presets})
        self.assertEqual(len(items), len(presets))
        self.assertEqual(len(copies), len(items))
        self.assertTrue({c["id"] for c in items}.isdisjoint(c["id"] for c in copies))
        for card in items:
            self.assertEqual(card["base"], card["full"])
            self.assertTrue(cards.avatar_path(api.ROOT, card["avatar"]).is_file())
        edited = api.command("/cards/save", dict(scope, card=dict(items[0], full="custom ink")))
        for card in items[1:]:
            api.command("/cards/delete", dict(scope, **card))
        self.assertEqual(api.command("/cards/list", scope)["items"], [edited])
        api.command("/cards/delete", dict(scope, **edited))
        self.assertEqual(api.command("/cards/list", scope)["items"], [])
        self.assertCountEqual(api.command("/cards/list", other)["items"], copies)
        for card in copies:
            self.assertTrue(cards.avatar_path(api.ROOT, card["avatar"]).is_file())

    def test_style_bindings_round_trip_and_clear(self):
        scope = dict(kind="artists")
        card = dict(name="Brush", full="brush strokes", family="legacy",
                    loras=[dict(id="BrushXL", weight="0,75", trigger="paint")])
        saved = api.command("/cards/save", dict(scope, card=card))
        self.assertEqual(self.custom_cards(scope), [saved])
        self.form.update(artists_cards=[saved], engine=dict(prompt_profile="legacy"))
        project = api.project_form(self.form)
        self.assertEqual(project["artists_cards"], [saved])
        updated = api.command("/cards/save", dict(scope, card=dict(saved, family="", loras=[])))
        self.assertNotIn("family", updated)
        self.assertNotIn("loras", updated)
        config, rows, _ = api.prepare_scenes(project, 1, False)
        self.assertEqual(rows[0]["loras"], [dict(id="BrushXL", weight=.75)])
        self.assertIn("paint", rows[0]["prompt"])
        project["prompt_profile"] = "pony"
        config, rows, _ = api.prepare_scenes(project, 1, True)
        self.assertEqual(config["artists_cards"], [saved])
        self.assertNotIn("loras", rows[0])
        self.assertNotIn("paint", rows[0]["prompt"])
        self.assertNotIn("brush strokes", rows[0]["prompt"])

    def test_foreign_style_text_is_a_project_choice(self):
        style = dict(name="Brush", full="ink strokes", family="legacy",
                     prompt_for="anima", loras=[dict(id="BrushXL", weight=.7)])
        self.form["artists_cards"] = [style]
        restored = api.project_form(self.form)["artists_cards"][0]
        self.assertEqual(restored["prompt_for"], "anima")
        self.assertEqual(restored["family"], "legacy")
        self.assertEqual(restored["loras"], style["loras"])
        saved = api.command("/cards/save", dict(kind="artists", card=restored))
        self.assertNotIn("prompt_for", saved)

    def test_sdxl_style_scope_and_existing_profile_bindings(self):
        scope = dict(kind="artists")
        saved = api.command("/cards/save", dict(scope, card=dict(
            name="All XL", family="sdxl_all", loras=[dict(id="Brush", trigger="paint")])))
        self.assertEqual(self.custom_cards(scope), [saved])
        self.form["artists_cards"] = [saved]
        for profile in ("legacy", "pony", "sdxl", "sd15", "anima", "moss_image"):
            with self.subTest(profile=profile):
                compatible = profile in ("legacy", "pony", "sdxl")
                data = dict(self.form, prompt_profile=profile)
                result = api.command("/preview", data)
                self.assertEqual("paint" in result["samples"][0], compatible)
                self.assertEqual(bool(result["scene_loras"][0]), compatible)
                data["artists_cards"] = [saved, dict(name="Universal")] + [
                    dict(name=k, family=k) for k in ("legacy", "pony")]
                *_, ways, artists = api.compile_scenes(data)
                expected = ["All XL", "Universal"] if compatible else ["Universal"]
                if profile in ("legacy", "pony"):
                    expected.append(profile)
                self.assertEqual([a["name"] for a in artists], expected)
                self.assertEqual(ways, len(expected))
        data = api.project_form(dict(self.form, engine=dict(architecture="sdxl")))
        self.assertEqual(api.prepare_scenes(data, 1, False)[1][0]["loras"][0]["id"], "Brush")

    def test_previous_generic_sdxl_styles_use_whole_family(self):
        old = dict(name="Old XL", family="sdxl", loras=[dict(id="Brush", weight=.7)])
        saved = api.command("/cards/save", dict(kind="artists", card=old))
        self.assertEqual(saved["family"], "sdxl_all")
        self.form.update(artists_cards=[old], prompt_profile="pony")
        config, rows, _ = api.prepare_scenes(self.form, 1, False)
        self.assertEqual(config["artists_cards"][0]["family"], "sdxl_all")
        self.assertEqual(rows[0]["loras"], old["loras"])
        self.assertEqual(list(cards.STYLE_GROUPS["Семейство SDXL"]), ["sdxl_all", "legacy", "pony"])

    def test_sdxl_style_lora_picker_uses_same_architecture_for_each_scope(self):
        with patch.object(api, "lora_catalog") as catalog:
            for family in ("sdxl_all", "legacy", "pony", "sdxl"):
                api.command("/loras", dict(style_family=family))
                catalog.assert_called_with("sdxl")
            api.command("/loras", dict(style_family=""))
            catalog.assert_called_with("unknown")

    def test_style_adapter_follows_draw_and_respects_scene_override(self):
        self.form.update(prompt_profile="legacy", randomize_loras=True,
                         global_loras=[dict(id="A", weight=1, chance=50)],
                         artists_cards=[
                             dict(name="Ink", family="legacy", loras=[dict(id="A", weight=.7, trigger="inked")]),
                             dict(name="Light", loras=[dict(id="B", weight=.3, trigger="bright")]),
                             dict(name="Hidden", family="pony", loras=[dict(id="C")])])
        choose = api.RNG.choice
        picks = iter([0, 1])
        def choice(pool):
            if isinstance(pool[0], dict) and pool[0].get("name") == "Ink":
                self.assertEqual([x["name"] for x in pool], ["Ink", "Light"])
                return pool[next(picks)]
            return choose(pool)
        with patch.object(api.RNG, "choice", side_effect=choice), patch.object(api.RNG, "random", return_value=.8):
            _, rows, ways = api.prepare_scenes(self.form, 2, False)
        self.assertEqual(ways, 3)
        for row, name, weight, trigger in zip(rows, ["A", "B"], [.7, .3], ["inked", "bright"]):
            self.assertEqual(row["loras"], [dict(id=name, weight=weight)])
            self.assertTrue(row["prompt"].endswith(trigger))
        self.form["artists_cards"] = self.form["artists_cards"][:1]
        self.form["scenes"][0]["loras"] = [dict(id="A", weight=.2)]
        result = api.command("/preview", self.form)
        self.assertEqual(result["scene_loras"][0], [dict(id="A", weight=.2)])
        self.assertEqual(result["samples"][0].count("inked"), 1)

    def test_style_validation_and_per_frame_limit(self):
        for fields in (dict(family="bogus"), dict(loras=[dict(id="x", weight="nan")]),
                       dict(loras=[dict(id="x"), dict(id="x")])):
            with self.assertRaises(ValueError):
                api.command("/cards/save", dict(kind="artists", card=dict(name="Style", **fields)))
        self.form["global_loras"] = [dict(id=str(n)) for n in range(7)]
        self.form["artists_cards"] = [dict(name=k, loras=[dict(id=k)]) for k in ("A", "B")]
        self.assertEqual(api.prepare_scenes(self.form, 1, True)[2], 2)
        self.form["artists_cards"][1]["loras"].append(dict(id="extra"))
        with self.assertRaisesRegex(ValueError, "Стиль «B»"):
            api.command("/validate", self.form)

    def test_existing_styles_take_priority_over_presets(self):
        presets = json.loads((api.UI / "styles.json").read_text(encoding="utf-8"))
        scope = dict(kind="artists")
        first = api.command("/cards/save", dict(scope, card=dict(name=presets[0]["name"], base="mine")))
        second = api.command("/cards/save", dict(scope, card=dict(name="Other", full=presets[1]["tags"])))
        for _ in range(2):
            items = api.command("/cards/list", scope)["items"]
            self.assertEqual(len(items), len(presets))
            self.assertCountEqual(items[:2], [first, second])

    def test_card_libraries_store_local_avatars_and_detect_stale_edits(self):
        buf = io.BytesIO()
        Image.new("RGB", (36, 36), "blue").save(buf, "PNG")
        image = base64.b64encode(buf.getvalue()).decode()
        for kind in cards.KINDS:
            card = api.command("/cards/save", dict(kind=kind, card=dict(name="Robin"), image=image))
            self.assertTrue(cards.avatar_path(api.ROOT, card["avatar"]).read_bytes().startswith(b"RIFF"))
            self.assertEqual(self.custom_cards(dict(kind=kind)), [card])
            updated = api.command("/cards/save", dict(kind=kind, card=dict(card, full="new tags")))
            self.assertEqual(updated["avatar"], card["avatar"])
            with self.assertRaisesRegex(ValueError, "изменилась"):
                api.command("/cards/save", dict(kind=kind, card=card))

    def avatar(self):
        buf = io.BytesIO()
        Image.new("RGB", (72, 36), "green").save(buf, "PNG")
        return base64.b64encode(buf.getvalue()).decode()

    def test_character_delete_requires_current_version_and_removes_unused_avatar(self):
        data = dict(kind="characters", card=dict(name="Nora"), image=self.avatar())
        first = api.command("/cards/save", data)
        card = api.command("/cards/save", dict(kind="characters", card=dict(first, full="green coat")))
        for invalid in [dict(first, kind="characters"), dict(card, kind="artists"),
                        dict(card, kind="characters", id="../bad")]:
            with self.assertRaises(ValueError):
                api.command("/cards/delete", invalid)
        self.assertEqual(api.command("/cards/list", data)["items"], [card])
        path = cards.avatar_path(api.ROOT, card["avatar"])
        self.assertTrue(path.is_file())
        api.command("/cards/delete", dict(card, kind="characters"))
        self.assertFalse(path.exists())
        self.assertFalse(api.command("/cards/list", data)["items"])
        self.assertFalse(api.command("/cards/exists", dict(card, kind="characters"))["exists"])

    def test_avatar_shared_with_other_cards_and_saved_projects(self):
        data = dict(kind="characters", card=dict(name="Nora"), image=self.avatar())
        card = api.command("/cards/save", data)
        artist = api.command("/cards/save", dict(data, kind="artists"))
        api.command("/cards/delete", dict(card, kind="characters"))
        self.assertTrue(cards.avatar_path(api.ROOT, artist["avatar"]).is_file())
        self.assertEqual(self.custom_cards(dict(kind="artists")), [artist])
        card = api.command("/cards/save", dict(data, image="", card=dict(name="Other")))
        project = api.command("/project/save", dict(name="Cast", form=dict(self.form, characters_cards=[card])))
        api.command("/cards/delete", dict(card, kind="characters"))
        self.assertEqual(api.read_project(project["id"])["form"]["characters_cards"], [card])

    def test_cover_survives_import_and_does_not_change_prompt(self):
        image = self.avatar()
        cover = api.command("/cards/cover", dict(image=image))["cover"]
        prompt = api.command("/preview", self.form)["samples"]
        self.form["scenes"][0]["cover"] = cover
        project = api.command("/project/save", dict(name="Forest", form=self.form))
        config, frames, _ = api.prepare_scenes(project["form"], 1, True)
        self.assertEqual(config["scenes"][0]["cover"], cover)
        self.assertEqual(frames[0]["prompt"], prompt[0])
        self.assertNotIn("cover", frames[0])
        card = api.command("/cards/save", dict(kind="characters", card=dict(name="Shared"), image=image))
        self.assertEqual(card["avatar"], cover)
        api.command("/cards/delete", dict(card, kind="characters"))
        self.assertTrue(cards.avatar_path(api.ROOT, cover).is_file())
        self.form["scenes"][0]["cover"] = "../bad"
        with self.assertRaises(ValueError):
            api.project_form(self.form)

    def test_card_libraries_follow_project(self):
        source = api.command("/project/save", dict(name="Source", form=self.form))["id"]
        other = api.command("/project/save", dict(name="Other", form=self.form))["id"]
        for kind in cards.KINDS:
            scope = dict(kind=kind, project_id=source)
            card = api.command("/cards/save", dict(scope, card=dict(name="Robin"), image=self.avatar()))
            self.assertEqual(self.custom_cards(scope), [card])
            self.assertTrue(api.command("/cards/exists", dict(scope, id=card["id"]))["exists"])
            for pid in (other, ""):
                foreign = dict(card, kind=kind, project_id=pid)
                self.assertEqual(self.custom_cards(foreign), [])
                self.assertFalse(api.command("/cards/exists", foreign)["exists"])
                with self.assertRaises(ValueError):
                    api.command("/cards/save", dict(foreign, card=dict(card, name="Changed")))
                with self.assertRaises(ValueError):
                    api.command("/cards/delete", foreign)
            for pid in (None, "../bad", "0" * 24):
                with self.assertRaises(ValueError):
                    api.command("/cards/list", dict(scope, project_id=pid))
            second = api.command("/cards/save", dict(kind=kind, project_id=other,
                                                    card=dict(name="Robin", avatar=card["avatar"])))
            updated = api.command("/cards/save", dict(scope, card=dict(card, full="green coat")))
            self.assertEqual(updated["id"], card["id"])
            api.command("/cards/delete", dict(scope, **updated))
            self.assertTrue(cards.avatar_path(api.ROOT, second["avatar"]).is_file())
            self.assertEqual(self.custom_cards(dict(scope, project_id=other)), [second])

    def test_scene_library_is_scoped_and_project_copies_are_independent(self):
        source = api.command("/project/save", dict(name="Source", form=self.form))
        target = api.command("/project/save", dict(name="Target", form=self.form))
        scene = dict(source["form"]["scenes"][0], name="Window", guidance="4.5",
                     negative="blur", enabled=False,
                     loras=[dict(id="light", weight="0.5", trigger="sunlight")])
        request = dict(kind="scenes", project_id=source["id"], card=scene)
        saved = api.command("/cards/save", request)
        self.assertEqual(api.command("/cards/save", request), saved)
        ref = dict(kind="scenes", project_id=target["id"], id=saved["id"])
        for pid in (target["id"], ""):
            foreign = dict(ref, project_id=pid, card=dict(scene, name="Changed"))
            self.assertEqual(api.command("/cards/list", foreign)["items"], [])
            for action in ("load", "update", "delete"):
                with self.assertRaises(ValueError):
                    api.command("/cards/" + action, foreign)
        for pid in ("../bad", "0" * 24, None):
            with self.assertRaises(ValueError):
                api.command("/cards/list", dict(ref, project_id=pid))
        # Identical snapshots may exist independently under both projects.
        self.assertEqual(api.command("/cards/save", dict(ref, card=scene)), saved)
        self.assertEqual(api.command("/cards/list", ref)["items"], [saved])
        copy = api.command("/cards/load", ref)
        self.assertEqual(copy, scene)
        copy["name"] = "Dawn"
        target["form"]["scenes"].append(copy)
        api.command("/project/save", target)
        self.assertEqual(api.command("/cards/load", ref)["name"], "Window")
        api.command("/cards/delete", ref)
        with self.assertRaises(ValueError):
            api.command("/cards/load", ref)
        self.assertEqual(api.command("/cards/list", request)["items"], [saved])
        self.assertEqual(api.command("/cards/list", dict(kind="scenes"))["items"], [])
        self.assertEqual(api.read_project(target["id"])["form"]["scenes"][-1], copy)
        self.assertEqual(len(api.read_project(source["id"])["form"]["scenes"]), 1)

    def test_unassigned_scenes_and_edits_do_not_cross_project_boundaries(self):
        project = api.command("/project/save", dict(name="Studio", form=self.form))
        draft = dict(kind="scenes", card=dict(name="Sky", count=1))
        original = api.command("/cards/save", draft)
        scoped = dict(draft, project_id=project["id"])
        self.assertEqual(api.command("/cards/list", scoped)["items"], [])
        self.assertEqual(api.command("/cards/save", scoped), original)
        updated = api.command("/cards/update", dict(scoped, id=original["id"], card=dict(name="Sea", count=1)))
        api.command("/project/save", dict(project, name="Renamed"))
        self.assertEqual(api.command("/cards/list", scoped)["items"], [updated])
        self.assertEqual(api.command("/cards/list", draft)["items"], [original])

    def test_scene_library_keeps_shared_avatars_and_temporary_control_maps(self):
        character = api.command("/cards/save", dict(kind="characters", card=dict(name="Nora"), image=self.avatar()))
        digest = character["avatar"]
        key = "a" * 64
        saved, spare = api.control_dirs()
        api.atomic_write(spare / (key + ".png"), b"map")
        pair = [dict(kind=k, source=key, map=key, strength=1, start=0, end=80, first=True, group=1)
                for k in ("openpose", "depth")]
        scene = dict(count=2, name="Pair", cover=digest, controls=pair, control_fit=True)
        entry = api.command("/cards/save", dict(kind="scenes", card=scene))
        api.command("/cards/delete", dict(character, kind="characters"))
        self.assertTrue(cards.avatar_path(api.ROOT, digest).is_file())
        self.assertTrue((saved / (key + ".png")).is_file())
        self.assertIn(key, api.control_usage())
        data = api.command("/cards/load", dict(kind="scenes", id=entry["id"]))
        self.assertEqual(data, api.scene_fields(scene))
        self.assertEqual(api.command("/library/list", {})["items"], [])

    def test_standalone_library_edits_do_not_change_projects(self):
        artist = api.command("/cards/save", dict(kind="artists", card={"name":"Ink"}))
        project = api.command("/project/save", dict(name="Original", form=dict(self.form, artists_cards=[artist])))
        api.command("/cards/delete", dict(artist, kind="artists"))
        self.assertEqual(self.custom_cards(dict(kind="artists")), [])
        self.assertEqual(api.read_project(project["id"])["form"]["artists_cards"], [artist])
        original = api.command("/cards/save", dict(kind="scenes", card=dict(count=1, name="Sky")))
        change = dict(kind="scenes", id=original["id"], card=dict(count=2, name="Dawn"))
        edited = api.command("/cards/update", change)
        self.assertEqual(api.command("/cards/list", change)["items"], [edited])
        with self.assertRaises(ValueError):
            api.command("/cards/update", change)

    def test_scene_library_rejects_bad_snapshots_and_paths(self):
        for raw in [None, dict(count=True, name="Pose"), dict(count=1, name=" "),
                    dict(count=4, name="Test"), dict(count=1, name="Test", cover="a"*64)]:
            with self.assertRaises(ValueError):
                api.command("/cards/save", dict(kind="scenes", card=raw))
        with self.assertRaises(ValueError):
            api.command("/cards/delete", dict(kind="scenes", id="../bad"))

    def reference_image(self, color="blue"):
        buf = io.BytesIO()
        Image.new("RGB", (800, 400), color).save(buf, "PNG")
        key = hashlib.sha256(buf.getvalue()).hexdigest()
        api.atomic_write(api.control_dirs()[1] / (key + ".png"), buf.getvalue())
        return key

    def test_reference_library_scopes_edits_and_keeps_shared_images(self):
        project = api.command("/project/save", dict(name="Studio", form=self.form))
        scope = dict(kind="references", project_id=project["id"])
        key = self.reference_image()
        fields = dict(prompt="coast", negative="blur", checkpoint="sea.safetensors", sampler="euler",
                      scheduler="normal", w="800", h="400", steps="24", guidance="0", seed="0")
        card = dict(name="Берег", source=key, description="Свет справа", notes="Линза 50 мм", recipe=fields)
        saved = api.command("/cards/save", dict(scope, card=card))
        self.assertEqual(saved["recipe"], dict(fields, w=800, h=400, steps=24, guidance=0, seed=0))
        self.assertEqual(api.command("/cards/list", scope)["items"], [saved])
        self.assertEqual(api.control_file(key).parent, api.control_dirs()[0])
        ref = dict(scope, id=saved["id"])
        other = dict(ref, project_id="")
        self.assertFalse(api.command("/cards/list", other)["items"])
        for action in ("load", "delete", "update"):
            with self.assertRaises(ValueError):
                api.command("/cards/" + action, dict(other, card=card))
        self.assertEqual(api.command("/cards/save", dict(other, card=card)), saved)
        change = dict(ref, card=dict(card, name="Море", recipe=dict(seed="", steps="30")))
        updated = api.command("/cards/update", change)
        self.assertEqual(updated["recipe"]["steps"], 30)
        self.assertNotIn("seed", updated["recipe"])
        self.assertEqual(api.command("/cards/list", scope)["items"], [updated])
        with self.assertRaises(ValueError):
            api.command("/cards/update", change)
        api.command("/cards/delete", dict(scope, id=updated["id"]))
        self.assertFalse(api.command("/cards/list", scope)["items"])
        self.assertEqual(api.command("/cards/load", other), dict(card, recipe=saved["recipe"]))
        self.assertIn(key, api.control_usage("editor"))
        api.command("/cards/delete", other)
        self.assertNotIn(key, api.control_usage("editor"))

    def test_reference_keeps_frame_recipe_after_gallery_deletion(self):
        project = api.command("/project/save", dict(name="Studio", form=self.form))
        scope = dict(kind="references", project_id=project["id"])
        folder = api.ROOT / "2026-01-01_01-01-01_0001"
        picture = dict(series=folder.name, file="0001_1.png")
        source, portrait, pose = [self.reference_image(color) for color in ("red", "green", "blue")]
        face = dict(adapter="identity_v2", weight=.9, images=[dict(source=portrait, role="identity")])
        opts = dict(backend="comfy", checkpoint="old.safetensors", architecture="krea2", sampler="euler",
                    scheduler="normal", steps=8, guidance=1, size="832x1024", krea_face=face)
        frame = dict(seed=1, prompt="sunlight, ink", loras=[dict(id="light", weight=1)],
                     controls=[dict(kind="openpose", map=pose)])
        api.save_json(folder / "project.json", dict(id=scope["project_id"]))
        api.save_json(folder / "queue.json", dict(options=opts, images=[frame], manual_prompt="sunlight",
                      prompt_parts=["", "", "sunlight"], manual_triggers={"light": "ink"}))
        (folder / picture["file"]).write_bytes(b"frame")
        card = dict(name="Sunlight", source=source)
        request = dict(scope, picture=picture, card=card)
        with self.assertRaises(ValueError):
            api.command("/cards/save", dict(request, project_id=""))
        saved = api.command("/cards/save", request)
        self.assertNotIn("lab_source", saved["recipe"])
        self.assertNotIn("project_id", saved["recipe"])
        self.assertEqual(saved["recipe"]["krea_face"], face)
        self.assertEqual(saved["recipe"]["loras"][0]["trigger"], "ink")
        (folder / picture["file"]).unlink()
        (folder / "queue.json").unlink()
        self.assertEqual(api.control_usage("editor"), {source, portrait, pose})
        for key in (source, portrait, pose):
            self.assertEqual(api.control_file(key).parent, api.control_dirs()[0])
        self.assertEqual(api.command("/cards/load", dict(scope, id=saved["id"]))["recipe"], saved["recipe"])
        edited = api.command("/cards/update", dict(scope, id=saved["id"],
                             card=dict(card, notes="Blue", recipe=dict(prompt="ocean", controls=[]))))
        self.assertEqual(edited["recipe"]["controls"], frame["controls"])
        for key in ("manual_prompt", "prompt_parts"):
            self.assertNotIn(key, edited["recipe"])
        self.assertNotIn("trigger", edited["recipe"]["loras"][0])
        changed = api.command("/cards/update", dict(scope, id=edited["id"],
                              card=dict(card, recipe=dict(checkpoint="new.safetensors"))))
        self.assertEqual(changed["recipe"]["prompt"], "ocean")
        for key in ("architecture", "loras", "controls", "krea_face"):
            self.assertNotIn(key, changed["recipe"])
        self.assertEqual(api.control_usage("editor"), {source})

    def test_reference_library_accepts_optional_fields_and_rejects_invalid_data(self):
        scope = dict(kind="references")
        basic = dict(name="Portrait", source=self.reference_image())
        for change in (dict(name=1), dict(name="x"*161), dict(notes="x"*8001), dict(description=1),
                       dict(source="../file"), dict(source="0"*64), dict(recipe=[])):
            with self.assertRaises(ValueError):
                api.command("/cards/save", dict(scope, card=dict(basic, **change)))
        for fields in (dict(prompt="x"*16001), dict(seed=4294967296), dict(guidance="nan"),
                       dict(steps=1.5), dict(w=0), dict(h=20000), dict(sampler=False)):
            with self.assertRaises(ValueError):
                api.command("/cards/save", dict(scope, card=dict(basic, recipe=fields)))
        saved = api.command("/cards/save", dict(scope, card=basic))
        self.assertEqual(saved["recipe"], {})
        injected = dict(controls=[dict(map="unknown")], loras=[dict(id="light")], project_id="x")
        self.assertEqual(api.command("/cards/save", dict(scope, card=dict(basic, recipe=injected))), saved)
        self.assertEqual(api.command("/cards/list", scope)["items"], [saved])
        unnamed = api.command("/cards/update", dict(scope, id=saved["id"], card=dict(basic, name=" ")))
        self.assertEqual(unnamed["name"], "")
        self.assertEqual(api.command("/cards/save", dict(scope, card=dict(source=basic["source"]))), unnamed)
        self.assertEqual(api.command("/cards/list", scope)["items"], [unnamed])

    def test_reference_thumbnail_is_scoped_to_session_and_resized(self):
        key = self.reference_image()
        handler = Mock(path=f"/thumb/control/{api.TOKEN}/{key}")
        api.Handler.do_GET(handler)
        data, mime = handler.send_data.call_args.args
        self.assertEqual(mime, "image/webp")
        with Image.open(io.BytesIO(data)) as preview:
            self.assertEqual(preview.size, (448, 224))
        for path in (f"/thumb/control/wrong/{key}", f"/thumb/control/{api.TOKEN}/../{key}"):
            handler = Mock(path=path)
            api.Handler.do_GET(handler)
            handler.send_error.assert_called_once_with(404)

    def test_browse_catalogue_without_query_and_page_shuffle(self):
        from urllib.parse import parse_qs, urlsplit
        response = dict(results=[dict(name="Nora", slug="nora", trigger="archer",
                                      count=15, loras=[{}])], pages=12, total=432)
        with patch.object(cards, "fetch", return_value=json.dumps(response).encode()) as fetch:
            data = dict(kind="characters", page=2, sort="random", seed=72,
                        filters={"hair_color": ["blue hair", "black hair"]}, loras=True)
            result = api.command("/cards/search", data)
            params = parse_qs(urlsplit(fetch.call_args.args[0]).query)
            self.assertEqual(params, dict(page=["2"], sort=["random"], seed=["72"],
                                          hair_color=["blue hair", "black hair"], loras=["1"]))
            self.assertEqual(result["pages"], 12)
            self.assertTrue(result["items"][0]["loras"])
            self.assertEqual(result["items"][0]["count"], 15)
            for bad in (dict(page=0), dict(sort="other"), dict(filters={"page": ["a"]})):
                with self.assertRaises(ValueError):
                    api.command("/cards/search", dict(data, **bad))
            self.assertEqual(fetch.call_count, 1)

    def test_facets_for_artists_and_series_search(self):
        option = dict(value="example", label="Example", count=10)
        with patch.object(cards, "fetch") as fetch:
            fetch.return_value = json.dumps(dict(facets={"category": dict(values=[option])})).encode()
            self.assertEqual(api.command("/cards/facets", dict(kind="artists")), dict(category=[option]))
            fetch.return_value = json.dumps(dict(values=[option])).encode()
            data = dict(kind="characters", facet="copyright", query="some series")
            self.assertEqual(api.command("/cards/facets", data), dict(copyright=[option]))
            self.assertIn("/facet/copyright?q=some+series", fetch.call_args.args[0])
            with self.assertRaises(ValueError):
                api.command("/cards/facets", dict(kind="artists", facet="../other"))

    def test_catalogue_fields_and_image_scope(self):
        thumb = "https://blobs.animadex.net/Outputs/thumbs/archer.webp?v=1"
        row = dict(name="An Archer", trigger="archer (series)", slug="archer",
                   tags=["short hair", "bows"], thumb_url=thumb)
        result = dict(results=[row], pages=1, total=1)
        with patch.object(cards, "fetch", return_value=json.dumps(result).encode()) as fetch:
            item = api.command("/cards/search", dict(kind="characters", query="an archer"))["items"][0]
            self.assertEqual(item["full"], r"archer \(series\), short hair, bows")
            self.assertIn("q=an+archer", fetch.call_args.args[0])
            self.assertNotIn("thumb_url", item)
            row.pop("tags")
            fetch.return_value = json.dumps(result).encode()
            artist = api.command("/cards/search", dict(kind="artists", query="archer"))["items"][0]
            self.assertEqual(artist["full"], r"@archer \(series\)")
            self.assertEqual(artist["base"], artist["full"])
        self.assertFalse(cards.preview_token("https://example.com/Outputs/thumbs/archer.webp"))
        with self.assertRaises(ValueError):
            cards.avatar_path(api.ROOT, "../anything")
        with self.assertRaises(ValueError):
            api.command("/cards/save", dict(kind="artists", card=artist, image="bad data"))
