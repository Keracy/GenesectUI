import { $ } from './dom.js';
export function mountSizes({ currentLimits }) {
  function drawRatio(box, width, height, size = 18) {
    const valid = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
    const a = valid ? pixelSide(width) : 1,
      b = valid ? pixelSide(height) : 1;
    const rect = box.querySelector('i');
    const span = box.querySelector('span');
    rect.style.width = Math.max(2, Math.round((a * size) / Math.max(a, b))) + 'px';
    rect.style.height = Math.max(2, Math.round((b * size) / Math.max(a, b))) + 'px';
    if (span) {
      let x = a,
        y = b;
      while (y) [x, y] = [y, x % y];
      span.textContent = valid
        ? String(a / x).length + String(b / x).length > 5
          ? (a / b).toFixed(2)
          : a / x + ':' + b / x
        : '—';
    }
  }

  const defaultFormats = [
    [1024, 1024],
    [1216, 912],
    [912, 1216],
    [1280, 720],
    [720, 1280],
  ];
  const formatRows = defaultFormats.map(([width, height], i) => {
    const row = document.createElement('div');
    row.className = 'formatChoice';
    row.innerHTML =
      '<label><input type="checkbox" checked><b aria-hidden="true"><i></i></b><span></span></label>' +
      '<input type="number" min="1" step="1" required><span aria-hidden="true">×</span>' +
      '<input type="number" min="1" step="1" required><small></small>';
    const [check, w, h] = row.querySelectorAll('input');
    w.id = 'formatW' + i;
    h.id = 'formatH' + i;
    w.setAttribute('aria-label', 'Ширина формата ' + (i + 1));
    h.setAttribute('aria-label', 'Высота формата ' + (i + 1));
    w.value = width;
    h.value = height;
    $('formatRows').append(row);
    const presets = ['plain', 'batch'].map((prefix) => {
      const preset = document.createElement('button');
      preset.type = 'button';
      preset.innerHTML = '<b aria-hidden="true"><i></i></b><span></span>';
      preset.onclick = () =>
        setSizePair(prefix === 'plain' ? ['plainW', 'plainH'] : ['w', 'h'], w.value, h.value);
      $(prefix + 'Formats').append(preset);
      return preset;
    });
    return { check, w, h, presets, label: row.querySelector('label span'), note: row.querySelector('small') };
  });
  function setSizePair(pair, width, height) {
    const [w, h] = pair.map($);
    w.value = width;
    h.value = height;
    for (const field of [w, h]) field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function renderFormats() {
    // Each size is available independently of the randomizer's enabled checkboxes.
    for (const { w, h, presets } of formatRows) {
      const width = w.valueAsNumber,
        height = h.valueAsNumber;
      for (const preset of presets) {
        drawRatio(preset, width, height);
        preset.disabled = ![width, height].every((n) => Number.isSafeInteger(n) && n > 0);
        preset.title = preset.disabled ? 'Размер не задан' : width + ' × ' + height + ' px';
        preset.setAttribute('aria-label', preset.textContent + ' · ' + preset.title);
      }
    }
  }
  function formatData() {
    const formats = formatRows.map(({ check, w, h }) => ({ enabled: check.checked, w: w.value, h: h.value }));
    return { size_pool: { enabled: $('randomSize').checked, formats } };
  }
  function restoreFormats(pool) {
    $('randomSize').checked = !!pool?.enabled;
    formatRows.forEach(({ check, w, h }, i) => {
      const saved = pool?.formats?.[i];
      check.checked = saved ? saved.enabled : !pool;
      w.value = saved?.w ?? defaultFormats[i][0];
      h.value = saved?.h ?? defaultFormats[i][1];
    });
    renderFormats();
  }
  const pixelSide = (v) => Math.max(256, Math.round(v / 16) * 16);
  renderFormats();
  function describeSize(w, h, out, plain, perRow = false) {
    const limits = currentLimits();
    if (![w, h].every((n) => Number.isSafeInteger(n) && n > 0)) {
      out.textContent = 'Введите ширину и высоту в пикселях.';
      return '';
    }
    const a = pixelSide(w),
      b = pixelSide(h);
    const prefix = plain === 'lab' ? 'lab' : 'plain';
    const high = $(plain ? prefix + 'Mode' : 'batchMode').value !== 'base';
    const scale = Number($(plain ? prefix + 'Scale' : 'scale').value);
    const max = limits.max_side || 16384,
      upscaleLimit = limits.upscale_limit || 2048;
    const multiple = Math.max(16, limits.multiple || 16);
    const note = [];
    if (w !== a || h !== b) note.push('Размер кадра ' + a + ' × ' + b + ' (шаг 16 px, минимум 256 px).');
    if (Math.max(a, b) > max) note.push('Предел ComfyUI — ' + max + ' px на сторону.');
    else if (limits.pixels && (Math.min(a, b) < limits.pixels[0] || Math.max(a, b) > limits.pixels[1]))
      note.push('Для ' + limits.label + ' рекомендуется ' + limits.pixels.join('–') + ' px на сторону.');
    if (a % multiple || b % multiple) note.push('Эта модель требует шаг ' + multiple + ' px.');
    let dimensions = '';
    if (high && Math.max(a, b) >= upscaleLimit) {
      note.push('Для Upscale уменьшите исходный размер.');
    } else if (high && scale > 1) {
      const factor = Math.min(scale, upscaleLimit / Math.max(a, b));
      const snap = (n) => {
        const x = (n * factor) / multiple;
        return (x % 1 === 0.5 ? Math.round(x / 2) * 2 : Math.round(x)) * multiple;
      };
      if (snap(a) <= a || snap(b) <= b)
        note.push('Для Upscale увеличьте масштаб или уменьшите исходный размер.');
      else {
        dimensions = snap(a) + ' × ' + snap(b);
        if (plain === 'lab' || perRow) note.push('После Upscale ≈ ' + dimensions + '.');
      }
    }
    out.textContent = note.join(' ');
    out.title = 'В любое поле размера можно вставить 1216 × 912';
    return dimensions;
  }
  function renderSize(plain) {
    const out = $(plain ? 'plainDims' : 'batchDims');
    if (!plain) {
      const random = $('randomSize').checked;
      $('formatList').hidden = !random;
      $('fixedSize').hidden = $('ratioPreview').hidden = random;
      if (random) {
        const chosen = new Set();
        for (const { check, w, h, label, note } of formatRows) {
          w.disabled = h.disabled = !check.checked;
          const a = w.valueAsNumber,
            b = h.valueAsNumber;
          drawRatio(label.parentElement.querySelector('b'), a, b);
          const valid = [a, b].every((n) => Number.isSafeInteger(n) && n > 0);
          let x = pixelSide(a),
            y = pixelSide(b);
          if (valid) {
            let u = x,
              v = y;
            while (v) [u, v] = [v, u % v];
            label.textContent = x / u + ':' + y / u;
          } else label.textContent = '—';
          check.setAttribute('aria-label', 'Формат ' + w.value + ' × ' + h.value);
          note.textContent = '';
          if (!check.checked) continue;
          describeSize(a, b, note, false, true);
          if (!valid) continue;
          const key = x + 'x' + y;
          if (chosen.has(key)) note.textContent = 'Этот размер уже выбран и учитывается один раз.';
          chosen.add(key);
        }
        out.textContent = chosen.size ? '' : 'Отметьте хотя бы один формат и укажите его размер.';
        return '';
      }
    }
    const [w, h] = (plain ? ['plainW', 'plainH'] : ['w', 'h']).map((id) => $(id).valueAsNumber);
    if (!plain) drawRatio($('ratioPreview'), w, h);
    return describeSize(w, h, out, plain);
  }
  $('formatOptions').addEventListener('input', refresh);
  $('formatRows').addEventListener('input', renderFormats);
  for (const pair of [
    ['w', 'h'],
    ['plainW', 'plainH'],
    ['labW', 'labH'],
    ...formatRows.map(({ w, h }) => [w.id, h.id]),
  ]) {
    for (const id of pair)
      $(id).addEventListener('paste', (event) => {
        if ($(id).readOnly) return;
        const match = event.clipboardData
          ?.getData('text/plain')
          .match(/^\s*(\d+)\s*[xх×✕*]\s*(\d+)\s*(?:px)?\s*$/iu);
        if (!match) return;
        event.preventDefault();
        setSizePair(pair, match[1], match[2]);
      });
  }
  for (const id of ['plainW', 'plainH', 'plainScale'])
    $(id).addEventListener('input', () => renderSize(true));
  function updateProcessing(mode, panel, extra, denoise) {
    panel.hidden = panel.disabled = mode === 'base';
    extra.hidden = mode !== 'upscale';
    denoise.min = mode === 'upscale' ? '0.01' : '0';
  }
  function refresh() {
    const mode = $('batchMode').value;
    updateProcessing(mode, $('hiPanel'), $('batchExtra'), $('denoise'));
    $('denoiseHint').hidden = mode !== 'hires';
    $('hiresNotice').hidden = mode !== 'hires' || !$('hiresLoras').querySelector('.loraEntry');
    const estimate = renderSize(false);
    $('estimate').textContent = estimate ? '≈ ' + estimate : '';
    renderSize(true);
  }
  for (const id of ['batchMode', 'scale', 'w', 'h']) $(id).oninput = refresh;
  refresh();

  return {
    pixelSide,
    refresh,
    restoreFormats,
    formatData,
    formatRows,
    renderSize,
    updateProcessing,
    defaultFormats,
    describeSize,
  };
}
