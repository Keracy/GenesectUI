"""Prepare bounded inputs for the sampler and composite edits in original coordinates."""

import math
from io import BytesIO

from PIL import Image, ImageChops, ImageFilter, ImageOps

TOOLS = ("inpaint", "outpaint", "img2img", "upscale")
LANCZOS = Image.Resampling.LANCZOS


def check_size(size):
    w, h = size
    if min(size) < 1 or max(size) > 8192 or w * h > 16_777_216:
        raise ValueError("Максимум 16 Мп и 8192 пикселя по каждой стороне.")


def png(image):
    buffer = BytesIO()
    image.save(buffer, "PNG", compress_level=2)
    return buffer.getvalue()


def normalize(raw):
    try:
        with Image.open(BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as img:
            check_size(img.size)
            image = ImageOps.exif_transpose(img).convert("RGB")
            image.info.clear()
            data = png(image)
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError("Не удалось прочитать изображение. Выберите PNG, JPEG или WebP.") from exc
    if len(data) > 20_000_000:
        raise ValueError("После преобразования в PNG файл больше 20 МБ. Уменьшите изображение.")
    return data


def plan(request, get_file):
    if not isinstance(request, dict) or request.get("tool") not in TOOLS:
        raise ValueError("Выберите инструмент редактора.")
    tool = request["tool"]
    source = request.get("source")
    with Image.open(get_file(source)) as img:
        size = img.size
    check_size(size)
    edit = dict(tool=tool, source=source)
    if tool == "upscale":
        return edit, tuple(max(16, (n + 8) // 16 * 16) for n in size)
    strength = request.get("strength")
    if type(strength) not in (int, float) or not 0 < strength <= 1:
        raise ValueError("Сила изменений должна быть от 1 до 100%.")
    edit["strength"] = strength
    if tool == "inpaint":
        feather = request.get("feather", 16)
        if type(feather) is not int or not 0 <= feather <= 64:
            raise ValueError("Растушёвка должна быть от 0 до 64 пикселей.")
        edit["feather"] = feather
        edit["map"] = request.get("map")
        with Image.open(get_file(edit["map"])) as mask:
            if mask.size != size:
                raise ValueError("Маска не соответствует изображению.")
            bounds = mask.convert("L").getbbox()
        if not bounds:
            raise ValueError("Закрасьте область для перерисовки.")
        # Give small details enough surrounding context to match the original.
        x, y, right, bottom = bounds
        pad = max(96, max(right - x, bottom - y) // 4)
        crop = (max(0, x - pad), max(0, y - pad), min(size[0], right + pad), min(size[1], bottom + pad))
        edit["crop"] = crop
        size = crop[2] - crop[0], crop[3] - crop[1]
    elif tool == "outpaint":
        margins = [request.get(side) for side in ("left", "top", "right", "bottom")]
        if not all(type(n) is int and 0 <= n <= 2048 for n in margins) or not any(margins):
            raise ValueError("Расширьте хотя бы одну сторону холста на 1–2048 пикселей.")
        edit["margins"] = margins
        size = size[0] + margins[0] + margins[2], size[1] + margins[1] + margins[3]
        check_size(size)
        return edit, _outpaint_size(size)
    # Limit the diffusion pass independently of the original and exported dimensions.
    ratio = min(1536 / max(size), 1024 / (size[0] * size[1]) ** 0.5)
    if tool != "inpaint":
        ratio = min(1, ratio)
    return edit, tuple(max(64, round(n * ratio / 16) * 16) for n in size)


def feather_mask(mask, width):
    """Fade inward in original image pixels, including around erased holes."""
    if not width:
        return mask
    import numpy as np

    # Chamfer distance to the nearest unpainted pixel. Orthogonal steps cost 3,
    # diagonal steps 4. Saturate at the requested width (at most 192 units).
    distance = np.array(mask.point(lambda p: 3 * width if p else 0))
    for rows in (distance, distance[::-1], distance.T, distance.T[::-1]):
        for prev, row in zip(rows, rows[1:]):
            np.minimum(row, prev + 3, out=row)
            np.minimum(row[1:], prev[:-1] + 4, out=row[1:])
            np.minimum(row[:-1], prev[1:] + 4, out=row[:-1])

    # Keep a solid centre even when the entire stroke is narrower than the fade.
    limit = max(3, int(distance.max()))
    t = np.clip((np.arange(limit + 1) - 1.5) / (limit - 1.5), 0, 1)
    opacity = np.rint(255 * t * t * (3 - 2 * t)).astype(np.uint8)
    return ImageChops.multiply(mask, Image.fromarray(opacity[distance]))


def _outpaint_size(size):
    # A 1024² source with 128 px on every side fits in one native pass.
    ratio = min(1, 1536 / max(size), 1280 / (size[0] * size[1]) ** .5)
    return tuple(max(64, round(n * ratio / 16) * 16) for n in size)


def _smooth(t):
    t = t.clip(0, 1)
    return t * t * (3 - 2 * t)


def _distance(size, margins):
    """Signed distance to an extended side, negative inside the old frame."""
    import numpy as np

    left, top, right, bottom = margins
    w, h = size

    def ramp(length, before, after):
        pos = np.arange(-before, length + after, dtype=np.float32) + .5
        if not (before or after):
            return np.full_like(pos, -np.inf)
        return np.maximum(-pos if before else -np.inf, pos - length if after else -np.inf)

    return np.maximum(ramp(w, left, right), ramp(h, top, bottom)[:, None])


def _extension(original, margins):
    """Reflect detail near the join, suppress distant mirror copies in the guide."""
    import numpy as np

    left, top, right, bottom = margins
    reflected = np.pad(np.asarray(original), ((top, bottom), (left, right), (0, 0)), mode="reflect")
    guide = Image.fromarray(reflected)
    d = _distance(original.size, margins)
    blur = Image.fromarray(np.rint(255 * _smooth(d / 32)).astype("uint8"))
    guide.paste(guide.filter(ImageFilter.GaussianBlur(12)), mask=blur)
    # A soft mask anchors lines crossing the edge through the denoising steps.
    reach = min(128, max(64, max(margins) // 2), max(1, min(original.size) // 3))
    mask = Image.fromarray(np.rint(255 * _smooth((d + reach) / (reach * 1.5))).astype("uint8"))
    return guide, mask


def _join(original, generated, margins):
    """Diffuse the boundary colour error outwards, keeping source pixels exact."""
    import numpy as np

    left, top, right, bottom = margins
    w, h = original.size
    raw = np.asarray(generated)
    out = raw.copy()
    src = np.asarray(original)

    def side(rows, edge, depth, baseline):
        if not depth:
            return
        # rows[0] and rows[1] straddle the join. Keep the generated gradient,
        # fading high-frequency errors sooner to avoid dragging streaks out.
        delta = edge.astype(np.float32) - baseline
        width = min(64, max(16, depth // 2))
        for i in range(1, min(width, depth + 1)):
            t = i / width
            value = rows[i] + delta * (1 - t * t * (3 - 2 * t))
            rows[i] = np.rint(value.clip(0, 255))
            stride = math.isqrt(i)
            padded = np.pad(delta, ((stride, stride), (0, 0)), mode="edge")
            delta = (padded[:-2 * stride] + 2 * delta + padded[2 * stride:]) * .25

    band = out[top:top + h].transpose(1, 0, 2)
    side(band[left::-1], src[:, 0], left, band[left])
    side(band[left + w - 1:], src[:, -1], right, band[left + w - 1])
    # Include the corrected side strips when carrying the error into corners.
    for y, step, edge, depth in ((top, -1, src[0], top), (top + h - 1, 1, src[-1], bottom)):
        if depth:
            target = out[y].copy()
            target[left:left + w] = edge
            side(out[y::step], target, depth, raw[y])
    out[top:top + h, left:left + w] = src
    return Image.fromarray(out)


def _regions(size, margins):
    """Yield source crops in output coordinates, local padding and shared strip width."""
    left, top, right, bottom = margins
    w, h = size
    full = w + left + right, h + top + bottom
    bounds = [left, top, left + w, top + h]
    if max(full) <= 1536 and full[0] * full[1] <= 1280**2:
        yield tuple(bounds), margins, 0
        return

    # Extend left/right first so that top/bottom see the completed side strips.
    # Split deep extensions into bands. Each band retains real neighbouring
    # context, and long edges use overlapping windows instead of downscaling.
    for side in (0, 2, 1, 3):
        axis = side % 2
        cross = 1 - axis
        direction = -1 if side < 2 else 1
        remaining = margins[side]
        while remaining:
            depth = min(640, remaining)
            pad = [0] * 4
            pad[side] = depth
            box = bounds.copy()
            context = min(1280 - depth, bounds[axis + 2] - bounds[axis])
            box[(side + 2) % 4] = bounds[side] - direction * context
            start, end = bounds[cross], bounds[cross + 2]
            count = max(1, math.ceil((end - start - 160) / (1280 - 160)))
            for i in range(count):
                # Distribute the overlap evenly to avoid a tiny final tile.
                span = end - start - 160
                box[cross] = start + i * span // count
                box[cross + 2] = start + (i + 1) * span // count + 160
                yield tuple(box), pad, 160 if i else 0
            remaining -= depth
            bounds[side] += direction * depth


def _stitch_mask(size, margins, shared):
    import numpy as np

    # The first portion of a shared strip is fixed context for the next tile.
    t = _smooth((np.arange(shared) - shared / 4) / (shared * .65))
    along_x = margins[1] or margins[3]
    ramp = Image.fromarray(np.rint(t * 255).astype("uint8")[None, :])
    mask = Image.new("L", size, 255)
    if along_x:
        mask.paste(ramp.resize((shared, size[1])))
    else:
        mask.paste(ramp.transpose(Image.Transpose.TRANSPOSE).resize((size[0], shared)))
    return mask


def _seam_error(image, margins):
    """Excess RGB jump above nearby texture at the worst extended side."""
    import numpy as np

    left, top, right, bottom = margins
    a = np.asarray(image)
    w, h = image.size
    vertical = a[:, left:w - right]
    horizontal = a[top:h - bottom].transpose(1, 0, 2)
    error = 0.
    for rows, edge in ((horizontal, left), (vertical, top), (horizontal[::-1], right), (vertical[::-1], bottom)):
        if not edge:
            continue
        start = max(0, edge - 17)
        band = rows[start:edge + 17].astype(np.int16)
        diff = np.abs(np.diff(band, axis=0)).mean(axis=(1, 2))
        error = max(error, diff[edge - start - 1] - np.median(diff))
    return float(error)


def outpaint(edit, get_file, sample, *, progress=None):
    """Expand one bounded region at a time. Only the final PNG leaves the editor."""
    with Image.open(get_file(edit["source"])) as img:
        original = img.convert("RGB")
    margins = edit["margins"]
    left, top, right, bottom = margins
    size = original.width + left + right, original.height + top + bottom
    check_size(size)
    canvas = Image.new("RGB", size)
    canvas.paste(original, (left, top))
    if progress is None:
        progress = {}
    regions = list(_regions(original.size, margins))
    for index, (box, pad, shared) in enumerate(regions):
        progress.update(region_index=index, region_count=len(regions), repairing=False)
        context = canvas.crop(box)
        guide, mask = _extension(context, pad)
        offset = box[0] - pad[0], box[1] - pad[1]
        stitch = None
        if shared:
            stitch = _stitch_mask(guide.size, pad, shared)
            prior = canvas.crop((*offset, offset[0] + guide.width, offset[1] + guide.height))
            guide = Image.composite(guide, prior, stitch)
            mask = ImageChops.multiply(mask, stitch)
        tile = _render_region(context, pad, guide, mask, edit["strength"], sample, progress)
        canvas.paste(tile, offset, stitch)
    return png(canvas)


def _render_region(context, pad, guide, mask, strength, sample, progress):
    size = _outpaint_size(guide.size)

    def render(image, noise, denoise):
        raw = sample(size, png(image.resize(size, LANCZOS)), png(noise.resize(size, LANCZOS)), denoise)
        with Image.open(BytesIO(raw)) as result:
            return result.convert("RGB").resize(guide.size, LANCZOS)

    generated = render(guide, mask, strength)
    joined = _join(context, generated, pad)
    # Only repair a line that still stands out against the local texture.
    # Limit the extra work to one attempt and keep the first result on a tie.
    error = _seam_error(joined, pad)
    if error > 6 and strength >= .5 and not progress.get("finished_steps"):
        import numpy as np

        distance = _distance(context.size, pad)
        band = Image.fromarray(np.rint(255 * _smooth(1 - np.abs(distance) / 64)).astype("uint8"))
        progress["repairing"] = True
        repaired = render(joined, band, .38)
        candidate = _join(context, Image.composite(repaired, joined, band), pad)
        if _seam_error(candidate, pad) < error:
            return candidate
    return joined


def prepare(edit, size, get_file):
    """Return the sampler input, optional grayscale noise mask and inverse transform."""
    with Image.open(get_file(edit["source"])) as img:
        original = img.convert("RGB")
    if edit["tool"] == "upscale":
        return png(original.resize(size, LANCZOS)), None, lambda raw: raw
    mask = blend = None
    work = original
    offset = (0, 0)
    if "crop" in edit:
        crop = edit["crop"]
        offset = tuple(crop[:2])
        work = original.crop(crop)
        with Image.open(get_file(edit["map"])) as img:
            mask = img.crop(crop).convert("L")
        blend = feather_mask(mask, edit.get("feather", 16))
        mask = mask.filter(ImageFilter.MaxFilter(9))
    elif "margins" in edit:
        work, mask = _extension(original, edit["margins"])

    def finish(raw):
        with Image.open(BytesIO(raw)) as result:
            patch = result.convert("RGB").resize(work.size, LANCZOS)
        if "margins" in edit:
            return png(_join(original, patch, edit["margins"]))
        if blend is None:
            return png(patch)
        original.paste(patch, offset, blend)
        return png(original)

    return png(work.resize(size, LANCZOS)), png(mask.resize(size, LANCZOS)) if mask else None, finish
