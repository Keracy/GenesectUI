"""Test the pixel boundary with an intentionally all-red fake sampler output."""

from io import BytesIO
from pathlib import Path
import tempfile
import unittest

from PIL import Image

import genesect_retouch as editor


class RetouchTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        self.img = Image.new("RGB", (401, 305), "navy")
        self.img.save(self.path / "original.png")

    def render(self, **params):
        edit, size = editor.plan(dict(source="original.png", strength=0.8, **params), self.path.joinpath)
        source, mask, finish = editor.prepare(edit, size, self.path.joinpath)
        self.assertEqual(Image.open(BytesIO(source)).size, size)
        self.assertEqual(Image.open(BytesIO(mask)).size, size)
        self.assertEqual([d % 16 for d in size], [0, 0])
        return Image.open(BytesIO(finish(editor.png(Image.new("RGB", size, "red")))))

    def test_exact_unpainted_pixels(self):
        mask = Image.new("L", self.img.size)
        mask.paste(255, (271, 110, 340, 210))
        mask.save(self.path / "mask.png")
        result = self.render(tool="inpaint", map="mask.png")
        self.assertEqual(result.size, self.img.size)
        self.assertEqual(result.getpixel((310, 170)), (255, 0, 0))
        result.paste(self.img, mask=mask)
        self.assertEqual(result.tobytes(), self.img.tobytes())

    def test_feather_is_inward_in_original_pixels(self):
        mask = Image.new("L", self.img.size)
        mask.paste(255, (0, 40, 300, 240))
        mask.paste(0, (90, 90, 110, 110))
        mask.save(self.path / "mask.png")
        sharp = self.render(tool="inpaint", map="mask.png", feather=0)
        soft = self.render(tool="inpaint", map="mask.png", feather=24)
        self.assertEqual(sharp.getpixel((299, 150)), (255, 0, 0))
        self.assertEqual(soft.getpixel((300, 150)), self.img.getpixel((300, 150)))
        self.assertEqual(soft.getpixel((0, 150)), (255, 0, 0))
        self.assertEqual(soft.getpixel((100, 100)), self.img.getpixel((100, 100)))
        self.assertLess(soft.getpixel((110, 100))[0], 5)
        ramp = [soft.getpixel((299 - i, 150))[0] for i in range(24)]
        self.assertEqual(ramp, sorted(ramp))
        self.assertLess(ramp[0], 5)
        self.assertEqual(ramp[-1], 255)
        self.assertGreater(len(set(ramp)), 20)
        for width in (-1, 65, True, 2.5, "12"):
            with self.assertRaises(ValueError):
                self.render(tool="inpaint", map="mask.png", feather=width)

    def test_asymmetric_extension_preserves_original(self):
        result = self.render(tool="outpaint", left=81, top=23, right=0, bottom=12)
        self.assertEqual(result.size, (482, 340))
        self.assertEqual(result.getpixel((0, 0)), (255, 0, 0))
        self.assertEqual(result.crop((81, 23, 482, 328)).tobytes(), self.img.tobytes())

    def test_native_canvas_soft_mask_and_colour_transition(self):
        source = Image.new("RGB", (1024, 1024), (60, 75, 120))
        source.save(self.path / "original.png")
        request = dict(tool="outpaint", source="original.png", strength=.95,
                       left=128, right=128, top=128, bottom=128)
        edit, size = editor.plan(request, self.path.joinpath)
        self.assertEqual(size, (1280, 1280))
        calls = []

        def sample(dims, guide, mask, strength):
            calls.append((dims, strength))
            self.assertEqual(Image.open(BytesIO(guide)).size, size)
            matte = Image.open(BytesIO(mask))
            self.assertEqual(matte.getpixel((0, 512)), 255)
            self.assertEqual(matte.getpixel((192, 512)), 0)
            self.assertGreater(len({matte.getpixel((x, 512)) for x in range(128, 192)}), 45)
            return editor.png(Image.new("RGB", dims, (120, 100, 160)))

        result = Image.open(BytesIO(editor.outpaint(edit, self.path.joinpath, sample)))
        self.assertEqual(calls, [(size, .95)])
        self.assertEqual(result.crop((128, 128, 1152, 1152)).tobytes(), source.tobytes())
        ramp = [result.getpixel((x, 512))[0] for x in range(128, 0, -1)]
        self.assertEqual(ramp, sorted(ramp))
        self.assertEqual((ramp[0], ramp[-1]), (60, 120))
        self.assertLess(max(b - a for a, b in zip(ramp, ramp[1:])), 3)

    def test_reflection_and_mask_only_on_extended_side(self):
        source = Image.linear_gradient("L").convert("RGB")
        guide, mask = editor._extension(source, [0, 96, 0, 0])
        self.assertEqual(guide.crop((0, 96, 256, 352)).tobytes(), source.tobytes())
        self.assertGreater(guide.getpixel((128, 8))[0], 60)
        self.assertEqual(mask.getpixel((0, 200)), 0)
        self.assertEqual(mask.getpixel((255, 351)), 0)
        self.assertEqual(mask.getpixel((128, 0)), 255)

    def test_repair_only_on_residual_seam_and_only_keeps_improvement(self):
        source = Image.new("RGB", (256, 256), "navy")
        source.save(self.path / "original.png")
        edit = dict(tool="outpaint", source="original.png", strength=.95, margins=[128, 0, 0, 0])
        for colour in ("navy", "white"):
            calls = []

            def sample(size, guide, mask, strength):
                calls.append(strength)
                patch = Image.new("RGB", size, "navy")
                if len(calls) == 1:
                    patch.paste("gray", (0, 0, 128, 256))
                else:
                    band = Image.open(BytesIO(mask))
                    self.assertEqual(band.getpixel((0, 128)), 0)
                    self.assertGreater(band.getpixel((128, 128)), 250)
                    patch.paste(colour, (0, 0, 128, 256))
                return editor.png(patch)

            result = Image.open(BytesIO(editor.outpaint(edit, self.path.joinpath, sample)))
            self.assertEqual(calls, [.95, .38])
            self.assertEqual(result.getpixel((0, 128)), (128, 128, 128))
            expected = (0, 0, 128) if colour == "navy" else (128, 128, 128)
            self.assertEqual(result.getpixel((127, 128)), expected)
            self.assertEqual(result.crop((128, 0, 384, 256)).tobytes(), source.tobytes())

    def test_large_asymmetric_canvas_tiles_cover_every_pixel(self):
        source = Image.new("RGB", (1441, 1423), "navy")
        source.save(self.path / "original.png")
        edit = dict(tool="outpaint", source="original.png", strength=.8, margins=[65, 777, 97, 112])
        calls = []

        def sample(size, guide, mask, strength):
            calls.append(size)
            self.assertEqual(Image.open(BytesIO(guide)).size, size)
            self.assertEqual(Image.open(BytesIO(mask)).size, size)
            self.assertLessEqual(max(size), 1280)
            self.assertEqual((size[0] % 16, size[1] % 16), (0, 0))
            return editor.png(Image.new("RGB", size, "navy"))

        result = Image.open(BytesIO(editor.outpaint(edit, self.path.joinpath, sample)))
        self.assertGreater(len(calls), 4)
        self.assertEqual(result.size, (1603, 2312))
        self.assertEqual(result.getextrema(), ((0, 0), (0, 0), (128, 128)))

    def test_invalid_inputs_rejected_before_sampling(self):
        for size in (self.img.size, (400, 304)):
            Image.new("L", size).save(self.path / "mask.png")
            with self.assertRaises(ValueError):
                self.render(tool="inpaint", map="mask.png")
        for left in (0, -10, 2049, 0.1):
            with self.assertRaises(ValueError):
                self.render(tool="outpaint", left=left, right=0, top=0, bottom=0)
