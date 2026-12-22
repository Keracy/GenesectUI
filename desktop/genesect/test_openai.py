"""Exercise cloud generation with an in-memory HTTPS endpoint and a temporary key store."""
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import unittest
from unittest.mock import patch

import genesect_openai as cloud
import genesect_server as api
from genesect_prompt import Assistant


class OpenAIRequests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = Assistant(self.root, threading.RLock())
        self.keys = self.root / "_editor" / "model-keys"
        self.key = "sk-test-placeholder"
        for p in (patch.multiple(api, ROOT=self.root, ASSISTANT=self.app),
                  patch.dict(os.environ, OPENAI_API_KEY=self.key),
                  patch.object(cloud.http.client, "HTTPSConnection")):
            value = p.start()
            self.addCleanup(p.stop)
        self.https = value
        self.conn = self.https.return_value
        self.response = self.conn.getresponse.return_value.__enter__.return_value
        self.response.status = 200
        self.data = dict(provider="openai", model="gpt-5.4-mini", field="character_tags",
                         detail="low", instruction="ведьма", mode="random", parts=["garden"],
                         strength=50, count=1, request="test", quality_prompt="local prefix")

    def reply(self, body):
        self.response.read.return_value = json.dumps(body).encode()

    def variants(self, rows, **extra):
        part = dict(type="output_text", text=json.dumps(dict(variants=rows, **extra)))
        self.reply(dict(status="completed", output=[dict(type="reasoning"), dict(type="message", content=[part])]))

    def run_request(self, **changes):
        return api.command("/prompt/improve", dict(self.data, **changes))["variants"]

    def test_no_local_model_needed_and_only_selected_input_leaves_app(self):
        self.variants([dict(tags=["1girl", "garden", "red hair"])], required=["witch"])
        v, = self.run_request(project_id="private-project", tab_name="secret-title")
        self.assertEqual([x["tag"] for x in v["add"]], ["witch", "1girl", "red hair"])
        self.https.assert_called_once_with("api.openai.com", timeout=90)
        method, path, body, headers = self.conn.request.call_args.args
        self.assertEqual((method, path), ("POST", "/v1/responses"))
        self.assertEqual(headers["Authorization"], "Bearer " + self.key)
        payload = json.loads(body)
        self.assertFalse(payload["store"])
        self.assertIn("ведьма", payload["input"])
        for secret in (self.key, "private-project", "secret-title", "local prefix"):
            self.assertNotIn(secret, str(payload))
        schema = payload["text"]["format"]
        self.assertTrue(schema["strict"])
        item = schema["schema"]["properties"]["variants"]["items"]["properties"]
        self.assertEqual(item["tags"]["maxItems"], 3)
        self.assertNotIn("description", item)
        self.conn.close.assert_called_once()
        self.assertIsNone(self.app.active)

    def test_all_blocks_and_final_prompt(self):
        for field in [*cloud.blocks.DIRECTIONS, "prompt_tags"]:
            with self.subTest(field=field):
                self.variants([dict(tags=["dusk", "snow"]), dict(tags=["pier", "fog"]),
                               dict(tags=["rain", "mist"])])
                result = self.run_request(field=field, instruction="", detail=None, count=3, parts=[])
                self.assertEqual(len(result), 3)
        self.assertEqual(self.conn.request.call_count, 5)

    def test_edit_uses_only_visible_input_and_respects_pins(self):
        for model in cloud.MODELS:
            with self.subTest(model=model):
                self.variants([dict(remove=["garden", "rain", "unknown"], add=["snow"]),
                               dict(remove=["rain"], add=["mist"])])
                a, b = self.run_request(field="plainPrompt", model=model, mode="full", count=2,
                                        instruction="замени дождь", strength=75, parts=["garden", "rain", "rain"],
                                        locked=[0, 1], negative="hidden", base="secret", characters="private")
                body = json.loads(self.conn.request.call_args.args[2])
                self.assertEqual(json.loads(body["input"]), dict(instruction="замени дождь", strength="75%",
                                 source=["garden", "rain", "rain"], locked=["garden", "rain"]))
                self.assertEqual(body["model"], model)
                self.assertFalse(body["store"])
                fmt = body["text"]["format"]
                self.assertTrue(fmt["strict"])
                variants = fmt["schema"]["properties"]["variants"]
                self.assertEqual((variants["minItems"], variants["maxItems"]), (2, 2))
                self.assertEqual(variants["items"]["required"], ["remove", "add"])
                self.assertEqual((a["remove"], b["remove"]), ([2], [2]))
                self.assertEqual((a["add"], b["add"]), ([dict(tag="snow")], [dict(tag="mist")]))
        self.assertEqual(self.conn.request.call_count, len(cloud.MODELS))

    def test_negative_prompt_respects_context_categories_and_pins(self):
        self.variants([dict(add=["signature", "bad hands", "text", "watermark", "signature"], why="Лишние знаки")])
        data = dict(self.data, field="scene", mode="refine", categories=["text"], positive="poster with text",
                    inherited="watermark, private inherited", parts=["logo", "logo", "text"], locked=[2],
                    base="private base", tab_name="private tab")
        result, = api.command("/prompt/negative", data)["variants"]
        self.assertEqual(result, dict(add=[dict(tag="signature")], remove=[1], why="Лишние знаки"))
        body = json.loads(self.conn.request.call_args.args[2])
        self.assertIn("poster with text", body["input"])
        self.assertNotIn("private", body["input"])
        self.assertFalse(body["store"])
        self.assertEqual(body["text"]["format"]["name"], "negative_prompts")
        self.assertIsNone(self.app.active)

    def test_basic_negative_omits_context_and_rejects_malformed_tags(self):
        data = dict(self.data, mode="basic", categories=["text"], positive="hidden scene", parts=["hidden tags"])
        self.variants([dict(add=["logo, watermark"], why="test")])
        with self.assertRaisesRegex(ValueError, "разобрать"):
            api.command("/prompt/negative", data)
        self.assertNotIn("hidden", json.loads(self.conn.request.call_args.args[2])["input"])
        self.assertIsNone(self.app.active)

    def test_edit_mode_without_wishes_and_bad_responses(self):
        self.variants([dict(remove=[], add=["moonlight"])])
        self.run_request(field=None, mode="light", instruction="")
        body = json.loads(self.conn.request.call_args.args[2])
        self.assertIn("light source", json.loads(body["input"])["instruction"])
        for bad in (dict(tags=["snow"]), dict(add="snow", remove=[]), dict(add=[], remove=[1])):
            self.variants([bad])
            with self.assertRaisesRegex(ValueError, "разобрать"):
                self.run_request(field="scene", mode="full")
        self.assertIsNone(self.app.active)

    def test_edit_with_empty_prompt_or_missing_key_never_sends(self):
        with self.assertRaisesRegex(ValueError, "Введите промпт"):
            self.run_request(field="scene", mode="full", parts=[], instruction="")
        with patch.dict(os.environ, OPENAI_API_KEY=""):
            with self.assertRaisesRegex(ValueError, "API-ключ"):
                self.run_request(field="scene", mode="detail")
        self.conn.request.assert_not_called()

    def test_hybrid_plan_and_wishes_travel_in_one_request(self):
        self.variants([dict(tags=[tag]) for tag in ("side view", "close-up", "from behind")], required=["hug"])
        self.run_request(field="scene_tags", parts=["2girls"], instruction="обнимаются", count=3)
        data = json.loads(json.loads(self.conn.request.call_args.args[2])["input"])
        self.assertEqual(data["cast_size"], 2)
        self.assertIn("Invent freely", data["variant_plan"])
        self.assertIn(" + ", data["variant_plan"][2])
        self.assertNotIn("inspiration", data)
        self.assertEqual(self.conn.request.call_count, 1)

    def test_cloud_instructions_and_input_are_separate_for_both_models(self):
        for model in cloud.MODELS:
            with self.subTest(model=model), patch.object(cloud.blocks, "request", side_effect=AssertionError):
                self.variants([dict(tags=["lantern"], description="")], required=["fox"])
                self.run_request(field="prompt_tags", model=model, detail=None, instruction="лиса")
                body = json.loads(self.conn.request.call_args.args[2])
                data = json.loads(body["input"])
                self.assertEqual(data["context"], ["garden"])
                self.assertEqual(data["wishes"], "лиса")
                self.assertNotIn("лиса", body["instructions"])
                self.assertNotIn("JSON array", body["instructions"])
                self.assertIn("fixed", body["instructions"])
                self.assertIn("150 CLIP tokens as a soft upper limit", body["instructions"])
                self.assertIn("Never pad", body["instructions"])
                self.assertIn("required", body["instructions"])
                self.assertNotIn("inspiration", data)

    def test_cloud_payload_is_independent_of_model_choice(self):
        with patch.object(cloud.blocks, "inspiration", return_value=["a fleeting motion"]), \
                patch.object(cloud.blocks, "block_cues", return_value=["a quiet ritual"]):
            for field in cloud.blocks.TASKS:
                for parts, wishes in [([], ""), ([], "снег"), (["garden"], ""), (["garden"], "снег")]:
                    with self.subTest(field=field, parts=parts, wishes=wishes):
                        payloads = []
                        for model in cloud.MODELS:
                            self.variants([dict(tags=["mist"])], required=["snow"] if wishes else [])
                            self.run_request(field=field, model=model, parts=parts, instruction=wishes,
                                             detail=None if field == "prompt_tags" else "medium")
                            body = json.loads(self.conn.request.call_args.args[2])
                            self.assertEqual(body.pop("model"), model)
                            self.assertEqual("inspiration" in json.loads(body["input"]), not (parts or wishes))
                            payloads.append(body)
                        self.assertTrue(all(p == payloads[0] for p in payloads))

    def test_fresh_compositions_omit_shared_tags_without_wishes(self):
        self.variants([dict(tags=["bridge"], description="")])
        self.run_request(field="prompt_tags", detail=None, parts=[], instruction="", model="gpt-5.4")
        body = json.loads(self.conn.request.call_args.args[2])
        self.assertIn("visual focal point", body["instructions"])
        self.assertNotIn("required", body["text"]["format"]["schema"]["properties"])
        self.assertNotIn("context", json.loads(body["input"]))
        self.assertEqual(len(json.loads(body["input"])["inspiration"]), 1)

    def test_scene_uses_cast_compatible_ideas_until_an_action_is_requested(self):
        self.variants([dict(tags=["walking"], description="")])
        self.run_request(field="scene_tags", parts=["1girl", "1boy"], instruction="")
        body = json.loads(self.conn.request.call_args.args[2])
        data = json.loads(body["input"])
        self.assertEqual(data["cast_size"], 2)
        self.assertIn(data["inspiration"][0], cloud.blocks.SCENE_POOLS[2])
        self.variants([dict(tags=["side view"], description="")], required=["walking"])
        self.run_request(field="scene_tags", parts=["2girls"], instruction="идут рядом")
        data = json.loads(json.loads(self.conn.request.call_args.args[2])["input"])
        self.assertEqual(data["cast_size"], 2)
        self.assertNotIn("inspiration", data)

    def test_schema_prevents_merged_tags_and_negative_brackets(self):
        props = cloud._format("prompt_tags", None, 3, 10)["schema"]["properties"]
        item = props["variants"]["items"]["properties"]
        self.assertEqual(list(item), ["scene", *cloud.blocks.FINAL_GROUPS, "keep_scene"])
        self.assertEqual(item["subjects"]["minItems"], 1)
        for array in (props["required"], *(item[key] for key in cloud.blocks.FINAL_GROUPS)):
            single = re.compile(array["items"]["pattern"])
            for tag in ("red scarf", "1girl", "bird's-eye view", "snowfall"):
                self.assertIsNotNone(single.fullmatch(tag))
            for tag in ("", "red scarf, snow", "[text]", "a\nb", "a" * 46):
                self.assertIsNone(single.fullmatch(tag))

    def test_scene_with_empty_groups_and_optional_prose(self):
        row = dict(scene="A fox runs past the lantern.", subjects=["fox"], action=["running"],
                   environment=[], lighting=[], composition=[], keep_scene=False)
        self.variants([row], required=["lantern"])
        v, = self.run_request(field="prompt_tags", parts=[], detail=None, instruction="Фонарь")
        self.assertEqual([t["tag"] for t in v["add"]], ["lantern", "fox", "running"])
        self.assertEqual(v["description"], "")
        self.variants([dict(row, subjects="wrong")])
        with self.assertRaisesRegex(ValueError, "разобрать"):
            self.run_request(field="prompt_tags", parts=[], detail=None, instruction="")

    def test_cloud_budget_includes_prefix_and_preserves_wishes_and_relationship(self):
        sentence = "The fox holds a red lantern."
        self.variants([dict(tags=["snow", "petals", "sparkles"], description=sentence)],
                      required=["fox", "lantern", "red", "tail", "night"])
        def measure(text):
            self.assertTrue(text.startswith("local prefix"))
            return 15 if "fox" not in text else 160

        with patch.object(api, "clip_token_count", side_effect=measure):
            v, = self.run_request(field="prompt_tags", parts=[], detail=None,
                                  instruction="лиса с хвостом и красным фонарём ночью")
        self.assertEqual([x["tag"] for x in v["add"]],
                         ["fox", "lantern", "red", "tail", "night", "snow", "petals", "sparkles"])
        self.assertEqual(v["description"], sentence)
        body = json.loads(self.conn.request.call_args.args[2])
        self.assertEqual(json.loads(body["input"])["remaining_clip_tokens"], 135)

    def test_existing_prompt_over_limit_allows_essential_additions(self):
        self.variants([dict(tags=["lantern"], description="")], required=["fox"])
        with patch.object(api, "clip_token_count", return_value=170) as measure:
            v, = self.run_request(field="prompt_tags", detail=None, instruction="лиса с фонарём")
        measure.assert_called_once_with("local prefix, garden")
        self.assertEqual([x["tag"] for x in v["add"]], ["fox", "lantern"])
        body = json.loads(self.conn.request.call_args.args[2])
        self.assertEqual(json.loads(body["input"])["remaining_clip_tokens"], 0)

    def test_cloud_invalid_context_or_detail_never_sent(self):
        for bad in (dict(detail="invalid"), dict(detail=[]), dict(custom_context="two sources"),
                    dict(field="prompt_tags", parts=[], custom_context="forbidden"), dict(instruction=123)):
            with self.assertRaises(ValueError):
                self.run_request(**bad)
        self.conn.request.assert_not_called()

    def test_each_block_and_detail_has_matching_cloud_schema(self):
        for field in cloud.blocks.DIRECTIONS:
            for level in cloud.blocks.DETAILS:
                with self.subTest(field=field, level=level):
                    self.variants([dict(tags=["blue", "purple"])])
                    self.run_request(field=field, instruction="", detail=level)
                    body = json.loads(self.conn.request.call_args.args[2])
                    schema = body["text"]["format"]["schema"]
                    item = schema["properties"]["variants"]["items"]["properties"]
                    _, tags, budget = cloud.blocks.DETAILS[level][field]
                    self.assertIn(f"{budget} CLIP tokens", body["instructions"])
                    self.assertEqual(item["tags"]["maxItems"], tags)
                    self.assertEqual("description" in item, "description" in body["instructions"])

    def test_missing_key_and_invalid_model_do_not_send(self):
        with patch.dict(os.environ, OPENAI_API_KEY=""):
            with self.assertRaisesRegex(ValueError, "API-ключ"):
                self.run_request()
        for d in (dict(model="unknown"), dict(provider="another"), dict(field="not-a-block")):
            with self.assertRaises(ValueError):
                self.run_request(**d)
        self.conn.request.assert_not_called()

    def test_errors_are_redacted_and_never_retried(self):
        for status in (301, 400, 401, 403, 429, 503):
            self.response.status = status
            self.reply({"error": {"message": "invalid " + self.key}})
            with self.assertRaises(ValueError) as err:
                self.run_request()
            self.assertNotIn(self.key, str(err.exception))
        self.assertEqual(self.conn.request.call_count, 6)
        self.variants([dict(tags=[])], required=[])
        self.response.status = 200
        with self.assertRaisesRegex(ValueError, "новых деталей"):
            self.run_request()
        self.assertEqual(self.conn.request.call_count, 7)

    def test_refusal_incomplete_and_bad_responses(self):
        self.reply(dict(output=[dict(type="message", content=[dict(type="refusal")])], status="completed"))
        with self.assertRaisesRegex(ValueError, "отказалась"):
            self.run_request()
        self.reply(dict(output=[], status="incomplete"))
        with self.assertRaisesRegex(ValueError, "не завершил"):
            self.run_request()
        self.variants([dict(tags=[123])], required=[])
        with self.assertRaisesRegex(ValueError, "разобрать"):
            self.run_request()
        self.assertIsNone(self.app.active)

    def test_cancel_before_sending(self):
        self.conn.connect.side_effect = lambda: self.app.cancel("test")
        with self.assertRaisesRegex(ValueError, "остановлен"):
            self.run_request()
        self.conn.request.assert_not_called()
        self.assertIsNone(self.app.active)

    @unittest.skipUnless(os.name == "nt", "Windows DPAPI")
    def test_key_saved_only_as_ciphertext_and_can_be_removed(self):
        with patch.dict(os.environ, OPENAI_API_KEY=""):
            result = api.command("/prompt/openai/save-key", {"token": self.key})
            self.assertTrue(result["saved"])
            self.assertNotIn(self.key, str(result))
            self.assertNotIn(self.key.encode(), (self.keys / "openai.dpapi").read_bytes())
            self.variants([dict(tags=["hat", "robe"])], required=["witch"])
            self.run_request()
            self.assertFalse(api.command("/prompt/openai/forget-key", {})["saved"])
            self.assertFalse((self.keys / "openai.dpapi").exists())

