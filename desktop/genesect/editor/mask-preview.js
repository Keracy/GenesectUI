// Match genesect_retouch.feather_mask in source pixels. The extra border is
// saturated so that the edge of the image is not treated as an eraser stroke.
function distances(pixels, radius) {
  const { width, height, data } = pixels;
  const stride = width + 2;
  const field = new Uint8Array((height + 2) * stride).fill(3 * radius);
  for (let y = 0; y < height; y++) {
    let i = (y + 1) * stride + 1;
    for (let x = 0; x < width; x++, i++) {
      if (!data[4 * (y * width + x) + 3]) field[i] = 0;
      else
        field[i] = Math.min(
          field[i],
          field[i - 1] + 3,
          field[i - stride] + 3,
          field[i - stride - 1] + 4,
          field[i - stride + 1] + 4
        );
    }
  }
  for (let y = height; y > 0; y--) {
    let i = y * stride + width;
    for (let x = width; x > 0; x--, i--) {
      if (field[i])
        field[i] = Math.min(
          field[i],
          field[i + 1] + 3,
          field[i + stride] + 3,
          field[i + stride - 1] + 4,
          field[i + stride + 1] + 4
        );
    }
  }
  return field;
}

// Strokes remain unfeathered for editing and export. Cache distances in tiles
// so a brush move only reads nearby pixels, and slider changes need no readback.
export function maskPreview(canvas, slider) {
  const raw = document.createElement('canvas');
  const ctx = raw.getContext('2d', { willReadFrequently: true });
  const view = canvas.getContext('2d');
  const radius = Number(slider.max);
  const size = 256;
  const tiles = new Map(),
    dirty = new Set();
  let frame = 0,
    lastLimit = -1;

  function readTile(x, y) {
    const w = Math.min(size, canvas.width - x),
      h = Math.min(size, canvas.height - y);
    const left = Math.max(0, x - radius),
      top = Math.max(0, y - radius);
    const right = Math.min(canvas.width, x + w + radius),
      bottom = Math.min(canvas.height, y + h + radius);
    const pixels = ctx.getImageData(left, top, right - left, bottom - top);
    const field = distances(pixels, radius);
    const alpha = new Uint8Array(w * h),
      depth = new Uint8Array(w * h);
    let max = 0;
    for (let j = 0; j < h; j++) {
      const row = y - top + j;
      const start = row * pixels.width + x - left;
      const padded = (row + 1) * (pixels.width + 2) + x - left + 1;
      for (let i = 0; i < w; i++) {
        const k = j * w + i;
        alpha[k] = pixels.data[(start + i) * 4 + 3];
        depth[k] = field[padded + i];
        max = Math.max(max, depth[k]);
      }
    }
    return { x, y, w, h, alpha, depth, max };
  }

  function paint() {
    frame = 0;
    for (const key of dirty) {
      const tile = readTile(key % canvas.width, Math.floor(key / canvas.width));
      if (tile.max) tiles.set(key, tile);
      else {
        tiles.delete(key);
        view.clearRect(tile.x, tile.y, tile.w, tile.h);
      }
    }
    let max = 3;
    for (const tile of tiles.values()) max = Math.max(max, tile.max);
    const limit = Math.min(max, 3 * slider.valueAsNumber);
    const opacity = new Uint8Array(max + 1);
    for (let i = 0; i <= max; i++) {
      const t = limit ? Math.max(0, Math.min(1, (i - 1.5) / (limit - 1.5))) : 1;
      opacity[i] = Math.round(255 * t * t * (3 - 2 * t));
    }
    for (const [key, tile] of tiles) {
      if (limit === lastLimit && !dirty.has(key)) continue;
      const { x, y, w, h, alpha, depth } = tile;
      const image = view.createImageData(w, h);
      for (let i = 0; i < alpha.length; i++) {
        if (!alpha[i]) continue;
        image.data[4 * i] = 255;
        image.data[4 * i + 1] = 82;
        image.data[4 * i + 2] = 97;
        image.data[4 * i + 3] = Math.floor((alpha[i] * opacity[depth[i]]) / 255);
      }
      view.putImageData(image, x, y);
    }
    lastLimit = limit;
    dirty.clear();
  }

  function refresh() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function invalidate(stroke, start) {
    const p = stroke.points;
    const pad = radius + Math.ceil(stroke.width / 2) + 1;
    let left = p[start],
      right = left,
      top = p[start + 1],
      bottom = top;
    for (let i = start + 2; i < p.length; i += 2) {
      left = Math.min(left, p[i]);
      right = Math.max(right, p[i]);
      top = Math.min(top, p[i + 1]);
      bottom = Math.max(bottom, p[i + 1]);
    }
    const first = (v) => Math.max(0, Math.floor((v - pad) / size) * size);
    for (let y = first(top); y < canvas.height && y <= bottom + pad; y += size)
      for (let x = first(left); x < canvas.width && x <= right + pad; x += size)
        dirty.add(y * canvas.width + x);
    refresh();
  }
  function clear() {
    cancelAnimationFrame(frame);
    frame = 0;
    dirty.clear();
    tiles.clear();
    ctx.clearRect(0, 0, raw.width, raw.height);
    view.clearRect(0, 0, canvas.width, canvas.height);
  }
  function resize(w, h) {
    clear();
    raw.width = canvas.width = w;
    raw.height = canvas.height = h;
  }
  return { ctx, resize, clear, invalidate, refresh };
}
