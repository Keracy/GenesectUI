import { $ } from './dom.js';
import { maskPreview } from './mask-preview.js';

const tools = {
  inpaint: ['Inpaint', 'Закрасьте область, которую нужно изменить.', 'Перерисовать', 65],
  outpaint: ['Outpaint', 'Задайте поля для продолжения изображения.', 'Расширить', 95],
  img2img: ['Img2Img', 'Измените весь кадр по промпту.', 'Преобразовать', 45],
  upscale: [
    'Upscale',
    'Увеличьте изображение до 2048 px по длинной стороне. При 0% доработка промптом отключена.',
    'Увеличить',
    0,
  ],
};
const sides = ['Left', 'Top', 'Right', 'Bottom'];
const fields = [
  'Prompt',
  'InpaintPrompt',
  'Neg',
  'Steps',
  'Guide',
  'Seed',
  'Radius',
  'Feather',
  'Scale',
  'Method',
  ...sides,
];
const value = (id) => $('rt' + id).value;
const number = (id) => Number(value(id));
const clamp = (v, max) => Math.max(0, Math.min(v, max));
const margins = () => Object.fromEntries(sides.map((s) => [s.toLowerCase(), clamp(number(s), 2048)]));
const empty = { left: 0, top: 0, right: 0, bottom: 0 };
const dimensions = (w, h) => w + ' × ' + h;

export function mountRetouch(ui) {
  const root = $('retouch'),
    desk = $('rtDesk'),
    viewport = $('rtViewport'),
    surface = $('rtSurface'),
    img = $('rtAfter'),
    mask = $('rtMask'),
    preview = maskPreview(mask, $('rtFeather')),
    ctx = preview.ctx,
    cursor = $('rtCursor'),
    before = $('rtBefore'),
    old = before.firstElementChild,
    split = $('rtSplit'),
    range = $('rtRange'),
    status = $('rtStatus');
  const strengths = Object.fromEntries(Object.entries(tools).map(([k, t]) => [k, t[3]]));
  let tool = 'inpaint',
    entries = [],
    index = -1,
    future = [],
    pending = null,
    loading = false,
    comparing = false,
    zoom = 1,
    offsetX = 0,
    offsetY = 0,
    pan = null,
    strokes = [],
    undone = [],
    active = null,
    erase = false,
    point = [0, 0],
    revision = 0;
  const current = () => entries[index];
  const changed = () => ui.host.changed();
  const url = (e) => (e.source ? ui.cnUrl(e.source) : ui.pictureUrl(e.picture));
  const busy = () => loading || !!pending;
  const size = () => [img.naturalWidth, img.naturalHeight];
  const visible = () => !root.hidden && !document.querySelector('dialog[open]');
  function report(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('problem', error);
  }
  function syncModel() {
    const name = $('checkpoint').value;
    const missing = !!name && ui.modelMissing(name);
    $('rtModel').textContent = (missing ? 'Недоступна · ' : 'Модель · ') + (name || 'Выбрать');
    $('rtModel').title = missing ? 'Выберите другую модель вместо ' + name : name || 'Выбрать модель';
    $('rtModel').classList.toggle('problem', !!missing);
  }
  function sync() {
    const selected = current(),
      locked = busy();
    if (!locked && checkNeeded) checkHistory();
    $('rtFile').disabled = $('rtGallery').disabled = $('rtBrowse').disabled = locked;
    $('rtRun').disabled = locked || !selected || surface.hidden || !img.naturalWidth;
    $('rtRun').textContent = pending ? 'В обработке…' : tools[tool][2];
    $('rtUndo').disabled = locked || selected?.parent == null;
    $('rtRedo').disabled = locked || !future.length;
    $('rtTrash').disabled = locked || !selected;
    const action = selected?.picture ? 'Переместить кадр в корзину' : 'Убрать кадр из истории';
    $('rtTrash').title = action + ' (Delete)';
    $('rtTrash').setAttribute('aria-label', action);
    $('rtRestore').disabled = locked;
    $('rtCompare').disabled = !selected || selected.parent == null || loading;
    $('rtCompare').setAttribute('aria-pressed', String(comparing));
    $('rtBase').hidden = range.hidden = split.hidden = before.hidden = !comparing;
    mask.hidden = tool !== 'inpaint' || comparing || locked;
    if (mask.hidden) cursor.hidden = true;
    surface.classList.toggle('comparing', comparing);
    $('rtPaint').inert = comparing || locked;
    $('rtClear').disabled = locked || !strokes.length;
    for (const button of $('rtTools').children) {
      button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
      button.disabled = locked;
    }
    $('rtPaint').hidden = tool !== 'inpaint';
    $('rtExtend').hidden = tool !== 'outpaint';
    $('rtScaleBox').hidden = tool !== 'upscale';
    $('rtHint').textContent = tools[tool][1];
    $('rtRadiusText').textContent = number('Radius') + ' px';
    $('rtFeatherText').textContent = number('Feather') + ' px';
    $('rtStrengthText').textContent = number('Strength') + '%';
    $('rtLoraHint').hidden = tool !== 'upscale' || number('Strength') > 0;
    syncModel();
    $('rtCount').textContent = entries.length || '';
  }
  // Offsets are fractions of the fitted canvas, independent of resolution and panel width.
  function positionSurface() {
    const limit = Math.max(0, (zoom - 1) / 2);
    offsetX = Math.max(-limit, Math.min(limit, offsetX));
    offsetY = Math.max(-limit, Math.min(limit, offsetY));
    surface.style.transform = `translate(${(offsetX / zoom - 0.5) * 100}%,${(offsetY / zoom - 0.5) * 100}%)`;
  }
  function layout() {
    if (!current() || !img.naturalWidth || root.hidden) return;
    const [w, h] = size();
    const m = tool === 'outpaint' && !comparing ? margins() : empty;
    const width = w + m.left + m.right,
      height = h + m.top + m.bottom;
    const scale =
      Math.max(0.01, Math.min((viewport.clientWidth - 36) / width, (viewport.clientHeight - 36) / height)) *
      zoom;
    surface.style.width = width * scale + 'px';
    surface.style.height = height * scale + 'px';
    positionSurface();
    viewport.classList.toggle('magnified', zoom > 1);
    for (const el of [img, mask]) {
      el.style.width = w * scale + 'px';
      el.style.height = h * scale + 'px';
      el.style.left = m.left * scale + 'px';
      el.style.top = m.top * scale + 'px';
    }
    $('rtFit').textContent = zoom === 1 ? 'Вписать' : Math.round(scale * 100) + '%';
    let label = dimensions(w, h);
    if (tool === 'outpaint' && !comparing) label += ' → ' + dimensions(width, height);
    if (tool === 'upscale' && !comparing) {
      const base = size().map((n) => Math.max(16, Math.round(n / 16) * 16));
      const k = Math.min(number('Scale'), 2048 / Math.max(...base));
      const next = base.map((n) => Math.round((n * k) / 16) * 16);
      label += next.every((n, i) => n > base[i]) ? ' → ' + dimensions(...next) : ' · Достигнут предел';
    }
    $('rtSize').textContent = label;
    if (comparing) {
      const base = value('Base') === 'original' ? selectedRoot() : current().parent;
      const rect = { x: 0, y: 0, w: 1, h: 1 };
      // Project the older frame through every expansion on the selected branch.
      for (let i = index; i !== base; i = entries[i].parent) {
        const ext = entries[i].extension;
        if (!ext) continue;
        rect.x += rect.w * ext.x;
        rect.y += rect.h * ext.y;
        rect.w *= ext.w;
        rect.h *= ext.h;
      }
      const target = url(entries[base]);
      if (old.getAttribute('src') !== target) old.src = target;
      for (const [prop, n] of Object.entries({ left: rect.x, top: rect.y, width: rect.w, height: rect.h }))
        old.style[prop] = n * 100 + '%';
      paintSplit(range.valueAsNumber);
    }
  }
  function selectedRoot() {
    let i = index;
    while (entries[i].parent != null) i = entries[i].parent;
    return i;
  }
  function showPrompts() {
    const inpaint = tool === 'inpaint';
    const hasSource = current() && (value('Prompt').trim() || current().prompt?.trim());
    // Saved sessions from before the switch used the local draft whenever it was filled.
    const local = current()?.separatePrompt ?? !!value('InpaintPrompt').trim();
    const separate = inpaint && (!hasSource || local);
    $('rtInpaintHeading').hidden = !inpaint;
    $('rtGeneralLabel').hidden = inpaint;
    $('rtPromptLabel').htmlFor = separate ? 'rtInpaintPrompt' : 'rtPrompt';
    $('rtPromptModes').hidden = !inpaint || !hasSource;
    $('rtUseSource').setAttribute('aria-pressed', String(!separate));
    $('rtUseSeparate').setAttribute('aria-pressed', String(separate));
    $('rtPrompt').hidden = separate;
    $('rtInpaintPrompt').hidden = !separate;
  }
  function choosePrompt(separate) {
    current().separatePrompt = separate;
    showPrompts();
    $(separate ? 'rtInpaintPrompt' : 'rtPrompt').focus();
    changed();
  }
  $('rtUseSource').onclick = () => choosePrompt(false);
  $('rtUseSeparate').onclick = () => choosePrompt(true);
  function choose(next) {
    tool = next;
    showPrompts();
    comparing = false;
    $('rtStrength').min = tool === 'upscale' ? 0 : 1;
    $('rtStrength').value = strengths[tool];
    sync();
    layout();
  }
  function history() {
    const list = $('rtHistory');
    // A new original or a removal clears the list. Edits append a branch or version.
    for (let i = list.childElementCount; i < entries.length; i++) {
      const entry = entries[i];
      const b = document.createElement('button'),
        thumb = new Image();
      b.type = 'button';
      thumb.alt = '';
      thumb.loading = 'lazy';
      thumb.fetchPriority = 'low';
      thumb.onerror = checkHistory;
      thumb.src = '/thumb' + url(entry);
      b.append(thumb, i + 1 + ' · ' + entry.label);
      b.onclick = () => {
        if (i !== index) {
          future = [];
          select(i);
        } else if (surface.hidden) select(i, true);
      };
      list.append(b);
    }
    for (const [i, b] of Array.from(list.children).entries()) {
      b.disabled = busy();
      b.setAttribute('aria-pressed', String(i === index));
    }
    list.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function rememberEntry() {
    if (!current()) return;
    Object.assign(current(), {
      strokes,
      prompt: value('Prompt'),
      inpaintPrompt: value('InpaintPrompt'),
      loras: ui.readLoras(),
      engine: ui.engineValues(),
      negative: value('Neg'),
    });
  }
  async function select(i, restore = false) {
    const version = ++revision;
    if (!restore) rememberEntry();
    index = i;
    stopPan();
    zoom = 1;
    offsetX = offsetY = 0;
    viewport.classList.remove('magnified');
    $('rtFit').textContent = 'Вписать';
    comparing = false;
    active = null;
    undone = [];
    cursor.hidden = true;
    if (!current()) {
      strokes = [];
      surface.hidden = true;
      $('rtWelcome').hidden = false;
      img.removeAttribute('src');
      old.removeAttribute('src');
      preview.resize(0, 0);
      $('rtSize').textContent = '';
      for (const id of ['rtPrompt', 'rtInpaintPrompt', 'rtNeg']) $(id).value = '';
      showPrompts();
      ui.initLoras([]);
      sync();
      history();
      changed();
      return;
    }
    if (!restore) {
      strokes = current().strokes || [];
      $('rtPrompt').value = current().prompt ?? '';
      $('rtInpaintPrompt').value = current().inpaintPrompt ?? '';
      $('rtNeg').value = current().negative ?? '';
      ui.restoreModel(current().engine);
      ui.initLoras(current().loras || []);
    }
    showPrompts();
    surface.hidden = true;
    $('rtWelcome').hidden = true;
    const target = url(current());
    img.fetchPriority = 'high';
    img.src = target;
    sync();
    try {
      try {
        await img.decode();
      } catch {
        if (revision !== version) return;
        // A loopback connection can be dropped during a multi-tab session restore.
        img.removeAttribute('src');
        img.src = target;
        await img.decode();
      }
      if (revision !== version) return;
      preview.resize(img.naturalWidth, img.naturalHeight);
      point = size().map((n) => n / 2);
      redraw();
      surface.hidden = false;
      if (status.classList.contains('problem')) report();
      sync();
      layout();
      if (!restore) changed();
    } catch {
      if (revision === version) {
        report('Не удалось загрузить кадр. Нажмите на него для повтора.', true);
        checkHistory();
      }
    } finally {
      if (revision === version) history();
    }
  }
  async function upload(body) {
    if (!body || body.size > 32 * 1024 * 1024) throw Error('Выберите PNG, JPEG или WebP до 32 МБ.');
    const headers = { 'X-Session': ui.token };
    if (/^\d{4}-[\w.-]{1,80}$/.test(body.name || '')) headers['X-Genesect-File'] = body.name;
    const response = await fetch('/control/process/retouch', {
      method: 'POST',
      headers,
      body,
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.message);
    return data;
  }
  async function open(file, picture) {
    if (busy()) return ui.host.notify('Дождитесь завершения правки.');
    loading = true;
    report('Открываю изображение…');
    sync();
    history();
    try {
      const entry = { label: 'Оригинал', separatePrompt: false };
      let recipe;
      if (picture) {
        entry.picture = { series: picture.series, file: picture.file };
        recipe = await ui.call('picture/recipe', { ...entry.picture, for_editor: true }).catch(() => null);
      } else {
        const uploaded = await upload(file);
        entry.source = uploaded.source;
        recipe = uploaded.recipe;
      }
      entry.prompt = recipe?.prompt ?? '';
      entry.inpaintPrompt = recipe?.inpaint_prompt ?? '';
      entry.negative = recipe?.negative ?? '';
      entry.loras = recipe?.loras ?? [];
      entry.engine = recipe?.engine || ui.engineValues();
      // Keep the current edits intact if the replacement cannot be opened.
      if (entries.length) {
        const next = new Image();
        next.src = url(entry);
        try {
          await next.decode();
        } catch {
          throw Error('Не удалось открыть изображение.');
        }
      }
      dismissRestore();
      entries = [entry];
      index = -1;
      future = [];
      $('rtHistory').replaceChildren();
      old.removeAttribute('src');
      await select(0);
      if (img.naturalWidth) report();
    } catch (e) {
      report(e.message, true);
    } finally {
      loading = false;
      history();
      sync();
      changed();
    }
  }
  function fromPicture(picture) {
    if (busy()) return ui.host.notify('Дождитесь завершения правки.');
    if (picture.trash) return ui.host.notify('Сначала восстановите кадр из корзины.');
    for (const id of ['detail', 'gallery']) if ($(id).open) $(id).close();
    ui.switchMode(4);
    return open(null, picture);
  }
  $('rtInput').onchange = () => {
    const file = $('rtInput').files[0];
    $('rtInput').value = '';
    if (file) open(file);
  };
  $('rtFile').onclick = $('rtBrowse').onclick = () => $('rtInput').click();
  $('rtGallery').onclick = () => {
    $('gallery').dataset.pick = 'retouch';
    $('galleryTitle').textContent = 'Открыть в редакторе';
    ui.openGallery();
  };
  desk.ondragover = (e) => e.preventDefault();
  desk.ondrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) open(file);
  };
  document.addEventListener('paste', (e) => {
    if (!visible()) return;
    const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      open(file);
    }
  });
  let restoreTimer;
  function dismissRestore() {
    clearTimeout(restoreTimer);
    $('rtRestoreBar').hidden = true;
    $('rtRestore').onclick = null;
  }

  // A gallery frame may have been opened more than once. Bypass all missing
  // ancestors, composing their outpaint offsets for the comparison slider.
  function detachFrames(remove) {
    const kept = [],
      positions = new Map();
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (remove(item)) continue;
      let parent = item.parent,
        ext = item.extension;
      while (parent != null && !positions.has(parent)) {
        const skipped = entries[parent];
        if (skipped.extension) {
          const a = ext || { x: 0, y: 0, w: 1, h: 1 },
            b = skipped.extension;
          ext = { x: a.x + a.w * b.x, y: a.y + a.h * b.y, w: a.w * b.w, h: a.h * b.h };
        }
        parent = skipped.parent;
      }
      item.parent = positions.get(parent);
      item.extension = parent == null ? undefined : ext;
      positions.set(i, kept.length);
      kept.push(item);
    }
    let ancestor = index;
    while (ancestor != null && !positions.has(ancestor)) ancestor = entries[ancestor]?.parent;
    const next =
      positions.get(ancestor) ??
      positions.get([...positions.keys()].find((i) => i > index)) ??
      kept.length - 1;
    future = positions.has(index) ? future.filter((i) => positions.has(i)).map((i) => positions.get(i)) : [];
    entries = kept;
    $('rtHistory').replaceChildren();
    return next;
  }

  async function missingFrames(list) {
    const frames = list.map((item) => (item.source ? { source: item.source } : item.picture));
    try {
      const { missing } = await ui.call('studio/missing', { frames });
      return new Set(missing.map((i) => list[i]));
    } catch {
      // A failed request or thumbnail alone is never evidence of deletion.
      return new Set();
    }
  }

  let checkTimer,
    checkNeeded = false;
  function checkHistory() {
    if (!entries.length) return;
    checkNeeded = true;
    clearTimeout(checkTimer);
    checkTimer = setTimeout(async () => {
      if (busy() || active) return;
      checkNeeded = false;
      const list = entries;
      const missing = await missingFrames(list);
      if (!missing.size || list !== entries || !current()) return;
      if (busy() || active) return checkHistory();
      dismissRestore();
      const removedCurrent = missing.has(current());
      const next = detachFrames((entry) => missing.has(entry));
      if (removedCurrent) {
        index = -1;
        report();
        await select(next);
      } else {
        // Preserve the current mask, zoom and drafts when only neighbours disappeared.
        index = next;
        if (current().parent == null) comparing = false;
        sync();
        layout();
        history();
      }
      changed();
    }, 50);
  }
  $('gallery').addEventListener('close', checkHistory);
  window.addEventListener('focus', () => {
    if (visible()) checkHistory();
  });

  async function moveFrame(undo) {
    if (busy() || active || (!undo && !current())) return;
    const selected = undo ? undo.entries[undo.index] : current();
    loading = true;
    sync();
    history();
    try {
      if (selected.picture) {
        await ui.call(undo ? 'picture/restore' : 'picture/trash', selected.picture);
      }
      dismissRestore();
      rememberEntry();
      report();
      if (undo) {
        entries = undo.entries;
        future = undo.future;
        entries.forEach((entry, i) => Object.assign(entry, undo.links[i]));
        index = -1;
        $('rtHistory').replaceChildren();
        await select(undo.index);
      } else {
        const saved = {
          entries,
          index,
          future,
          links: entries.map(({ parent, extension }) => ({ parent, extension })),
        };
        const next = detachFrames(
          (entry) => entry === selected || (selected.picture && entry.picture && url(entry) === url(selected))
        );
        index = -1;
        await select(next);
        $('rtRestoreText').textContent = selected.picture ? 'Кадр в корзине' : 'Кадр убран из истории';
        $('rtRestoreBar').hidden = false;
        $('rtRestore').onclick = () => moveFrame(saved);
        restoreTimer = setTimeout(dismissRestore, 8000);
      }
    } catch (e) {
      report(e.message, true);
      checkHistory();
    } finally {
      loading = false;
      sync();
      history();
      changed();
    }
  }
  $('rtTrash').onclick = () => moveFrame();
  document.addEventListener('keydown', (e) => {
    if (
      e.key !== 'Delete' ||
      e.repeat ||
      e.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.altKey ||
      !visible() ||
      e.defaultPrevented ||
      (!desk.contains(e.target) && e.target !== document.body) ||
      e.target.closest('input,textarea,select,[contenteditable]')
    )
      return;
    e.preventDefault();
    $('rtTrash').click();
  });
  $('rtUndo').onclick = () => {
    future.push(index);
    select(current().parent);
  };
  $('rtRedo').onclick = () => select(future.pop());
  $('rtCompare').onclick = () => {
    comparing = !comparing;
    sync();
    layout();
  };
  $('rtBase').onchange = layout;
  let position = range.valueAsNumber,
    frame = 0,
    drag = null;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function paintSplit(percent) {
    position = percent;
    before.style.clipPath = 'inset(0 ' + (100 - percent) + '% 0 0)';
    split.style.left = percent + '%';
  }
  // The short slider can move the boundary many image pixels per input event.
  range.oninput = () => {
    if (frame) return;
    let last = performance.now();
    function follow(now) {
      const dt = Math.max(0, now - last);
      last = now;
      const target = range.valueAsNumber;
      const distance = target - position;
      if (!comparing || reducedMotion.matches || Math.abs(distance) < 0.01) {
        frame = 0;
        paintSplit(target);
        return;
      }
      paintSplit(target - distance * Math.exp(-dt / 25));
      frame = requestAnimationFrame(follow);
    }
    frame = requestAnimationFrame(follow);
  };
  // On the image keep the exact grab point and track the pointer without easing.
  split.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    cancelAnimationFrame(frame);
    frame = 0;
    range.valueAsNumber = position;
    drag = { x: e.clientX, start: position, width: surface.getBoundingClientRect().width };
    split.setPointerCapture(e.pointerId);
    range.focus({ preventScroll: true });
  };
  split.onpointermove = (e) => {
    if (!drag || !split.hasPointerCapture(e.pointerId)) return;
    range.valueAsNumber = clamp(drag.start + ((e.clientX - drag.x) * 100) / drag.width, 100);
    paintSplit(range.valueAsNumber);
  };
  split.onlostpointercapture = () => {
    drag = null;
  };
  old.onerror = () => {
    report('Исходник для сравнения недоступен.', true);
    checkHistory();
  };
  $('rtModel').onclick = () => $('engineOpen').click();
  $('engineDialog').addEventListener('close', sync);
  for (const b of $('rtTools').children) b.onclick = () => choose(b.dataset.tool);
  $('rtStrength').oninput = () => {
    strengths[tool] = number('Strength');
    sync();
  };
  $('rtFeather').oninput = () => {
    $('rtFeatherText').textContent = number('Feather') + ' px';
    preview.refresh();
  };
  $('rtRadius').oninput = () => {
    sync();
    if (!cursor.hidden) showCursor();
  };
  for (const id of [...sides, 'Scale']) $('rt' + id).oninput = layout;
  function zoomTo(value, pointer) {
    if (surface.hidden || active || pan || drag) return;
    const next = Math.max(0.5, Math.min(12, value));
    if (next === zoom) return;
    const rect = surface.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    if (pointer && pointer.target !== viewport) {
      // Keep the same point under the pointer in the image, mask and comparison layer.
      offsetX += ((pointer.clientX - rect.left) / rect.width - 0.5) * (zoom - next);
      offsetY += ((pointer.clientY - rect.top) / rect.height - 0.5) * (zoom - next);
    } else {
      offsetX *= next / zoom;
      offsetY *= next / zoom;
    }
    zoom = Math.abs(next - 1) < 1e-6 ? 1 : next;
    layout();
    if (pointer?.target === mask) locate(pointer);
  }
  $('rtFit').onclick = () => zoomTo(1);
  $('rtMinus').onclick = () => zoomTo(zoom / 1.3);
  $('rtPlus').onclick = () => zoomTo(zoom * 1.3);
  viewport.addEventListener(
    'wheel',
    (e) => {
      if (surface.hidden || !e.deltaY) return;
      e.preventDefault();
      const delta = e.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? e.deltaY / 100 : Math.sign(e.deltaY);
      zoomTo(zoom * 1.3 ** -Math.max(-1, Math.min(1, delta)), e);
    },
    { passive: false }
  );

  function stopPan() {
    if (!pan) return;
    if (viewport.hasPointerCapture(pan.id)) viewport.releasePointerCapture(pan.id);
    viewport.classList.remove('panning');
    pan = null;
  }
  viewport.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.isPrimary || active || drag || pan || surface.hidden || zoom <= 1) return;
      const left = e.button === 0 && e.target !== split && (e.target !== mask || e.shiftKey);
      if (e.button !== 1 && !left) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = surface.getBoundingClientRect();
      pan = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        width: rect.width / zoom,
        height: rect.height / zoom,
      };
      viewport.setPointerCapture(pan.id);
      viewport.classList.add('panning');
      cursor.hidden = true;
    },
    true
  );
  viewport.onpointermove = (e) => {
    if (pan?.id !== e.pointerId) return;
    offsetX += (e.clientX - pan.x) / pan.width;
    offsetY += (e.clientY - pan.y) / pan.height;
    pan.x = e.clientX;
    pan.y = e.clientY;
    positionSurface();
  };
  viewport.onpointerup =
    viewport.onpointercancel =
    viewport.onlostpointercapture =
      (e) => {
        if (pan?.id === e.pointerId) stopPan();
      };
  new ResizeObserver(layout).observe(viewport);

  // Keep strokes in original pixels. Zoom and resizing never resample the mask.
  function draw(stroke, start = 0) {
    if (stroke.clear) return preview.clear();
    ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ff5261';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = stroke.width;
    const p = stroke.points;
    ctx.beginPath();
    ctx.moveTo(p[start], p[start + 1]);
    if (p.length === 2) ctx.lineTo(p[0] + 0.01, p[1]);
    for (let i = start + 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.stroke();
    preview.invalidate(stroke, start);
  }
  function redraw() {
    preview.clear();
    const last = strokes.findLastIndex((s) => s.clear);
    for (let i = last + 1; i < strokes.length; i++) draw(strokes[i]);
  }
  function commit(stroke) {
    strokes.push(stroke);
    undone = [];
    draw(stroke);
    sync();
    changed();
  }
  $('rtClear').onclick = () => commit({ clear: true });
  function brush(next) {
    erase = next;
    $('rtBrush').setAttribute('aria-pressed', String(!erase));
    $('rtEraser').setAttribute('aria-pressed', String(erase));
  }
  $('rtBrush').onclick = () => brush(false);
  $('rtEraser').onclick = () => brush(true);
  function showCursor() {
    cursor.hidden = false;
    cursor.style.left = (point[0] / mask.width) * 100 + '%';
    cursor.style.top = (point[1] / mask.height) * 100 + '%';
    cursor.style.width = (number('Radius') / mask.width) * 100 + '%';
  }
  function locate(e) {
    const r = mask.getBoundingClientRect();
    point = [
      Math.round(((e.clientX - r.left) * mask.width) / r.width),
      Math.round(((e.clientY - r.top) * mask.height) / r.height),
    ];
    showCursor();
  }
  mask.oncontextmenu = (e) => e.preventDefault();
  mask.onpointerdown = (e) => {
    if (active || ![0, 2].includes(e.button)) return;
    mask.setPointerCapture(e.pointerId);
    locate(e);
    active = { id: e.pointerId, width: number('Radius'), erase: erase || e.button === 2, points: [...point] };
    commit(active);
  };
  mask.onpointermove = (e) => {
    if (active && active.id !== e.pointerId) return;
    locate(e);
    if (active) {
      const from = active.points.length - 2;
      active.points.push(...point);
      draw(active, from);
    }
  };
  mask.onlostpointercapture = () => {
    active = null;
    if (checkNeeded) checkHistory();
    changed();
  };
  mask.onpointerleave = mask.onblur = () => (cursor.hidden = true);
  mask.onfocus = showCursor;
  mask.onkeydown = (e) => {
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
    const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
    if (dx || dy) {
      e.preventDefault();
      const step = e.shiftKey ? 1 : Math.max(1, Math.floor(number('Radius') / 3));
      point = [clamp(point[0] + dx * step, mask.width), clamp(point[1] + dy * step, mask.height)];
      showCursor();
    } else if (e.code === 'Space') {
      e.preventDefault();
      commit({ width: number('Radius'), erase, points: [...point] });
    }
  };
  document.addEventListener('keydown', (e) => {
    if (!visible() || mask.hidden || e.target.matches('input,textarea,select,[contenteditable]') || active)
      return;
    if ((e.ctrlKey || e.metaKey) && ['KeyZ', 'KeyY'].includes(e.code)) {
      e.preventDefault();
      const redo = e.code === 'KeyY' || e.shiftKey;
      const from = redo ? undone : strokes;
      if (!from.length) return;
      (redo ? strokes : undone).push(from.pop());
      redraw();
      sync();
      changed();
    }
  });
  function exportMask() {
    const out = document.createElement('canvas');
    out.width = mask.width;
    out.height = mask.height;
    const c = out.getContext('2d');
    c.drawImage(ctx.canvas, 0, 0);
    c.globalCompositeOperation = 'source-in';
    c.fillStyle = 'white';
    c.fillRect(0, 0, out.width, out.height);
    c.globalCompositeOperation = 'destination-over';
    c.fillStyle = 'black';
    c.fillRect(0, 0, out.width, out.height);
    return new Promise((resolve) => out.toBlob(resolve));
  }
  async function run() {
    if (!current() || busy() || active || surface.hidden) return;
    if (tool === 'outpaint') {
      for (const side of sides) if (!$('rt' + side).reportValidity()) return;
      if (!Object.values(margins()).some(Boolean)) {
        report('Укажите, на сколько пикселей расширить холст.', true);
        return;
      }
    }
    const separate = !$('rtInpaintPrompt').hidden;
    const field = $(separate ? 'rtInpaintPrompt' : 'rtPrompt');
    if (tool !== 'upscale' && !field.value.trim()) {
      report('Заполните промпт.', true);
      field.focus();
      return;
    }
    if (
      tool === 'inpaint' &&
      !strokes.slice(strokes.findLastIndex((s) => s.clear) + 1).some((s) => !s.erase)
    ) {
      report('Закрасьте область для перерисовки.', true);
      return;
    }
    const op = { tool, strength: number('Strength') / 100 };
    if (tool === 'inpaint') op.feather = number('Feather');
    const entry = {
      label: tools[tool][0],
      parent: index,
      prompt: value('Prompt'),
      inpaintPrompt: tool === 'inpaint' ? value('InpaintPrompt') : '',
      separatePrompt: separate,
      negative: value('Neg'),
      loras: ui.readLoras(),
      engine: ui.engineValues(),
    };
    if (tool === 'outpaint') {
      const m = margins();
      Object.assign(op, m);
      const [w, h] = size(),
        width = w + m.left + m.right,
        height = h + m.top + m.bottom;
      entry.extension = { x: m.left / width, y: m.top / height, w: w / width, h: h / height };
    }
    loading = true;
    report('Подготовка…');
    comparing = false;
    sync();
    history();
    try {
      const data = {
        ...ui.connection(),
        prompt: entry.prompt,
        inpaint_prompt: separate ? entry.inpaintPrompt : '',
        negative: entry.negative,
        guidance: value('Guide'),
        seed: value('Seed'),
        steps: value('Steps'),
        scale: number('Scale'),
        upscaler: value('Method'),
        denoise: op.strength,
        refine: value('Steps') || 15,
        loras: op.strength > 0 ? entry.loras : [],
        retouch: op,
      };
      if (current().source) op.source = current().source;
      else {
        const response = await fetch(url(current()));
        if (!response.ok) throw Error('Исходник недоступен. Проверьте галерею.');
        op.source = (await upload(await response.blob())).source;
      }
      if (tool === 'inpaint') op.map = (await upload(await exportMask())).source;
      const snapshot = await ui.call('manual/start', data, { label: entry.label });
      dismissRestore();
      pending = { id: snapshot.accepted.id, entry };
      ui.applyTask(snapshot);
    } catch (e) {
      report(e.message, true);
      checkHistory();
    } finally {
      loading = false;
      sync();
      layout();
      history();
      changed();
    }
  }
  function task(snapshot) {
    if (!pending) return;
    const { id, entry } = pending;
    const { queue, meta, tab_edit: result } = snapshot;
    if (result?.id === id) {
      pending = null;
      future = [];
      entries.push({ ...entry, picture: result.picture });
      report('Сохранено в галерее');
      select(entries.length - 1);
      changed();
    } else if (queue.current?.id === id) {
      const step = meta.live;
      const region = step?.regions > 1 ? 'Участок ' + step.region + ' из ' + step.regions : '';
      const phase = step?.repairing ? 'Сглаживание шва' : region || 'Обработка';
      report(step?.total ? phase + ' · ' + step.done + ' / ' + step.total : phase + '…');
    } else if (queue.waiting.some((job) => job.id === id)) report('В очереди');
    else if ('tab_edit' in snapshot) {
      pending = null;
      sync();
      history();
      changed();
      report((meta.job?.id === id && meta.error) || 'Обработка прервана. Исходник сохранён.', true);
    }
  }
  $('rtRun').onclick = run;
  choose(tool);
  return {
    fromPicture,
    checkHistory,
    syncModel,
    task,
    run,
    uploading: () => loading,
    show(on) {
      root.hidden = !on;
      if (!on) stopPan();
      if (on) {
        checkHistory();
        sync();
        layout();
      }
    },
    snapshot: () => ({
      entries: entries.map((entry, i) => (i === index ? { ...entry, strokes: undefined } : entry)),
      index,
      tool,
      strokes,
      future,
      pending,
      strengths,
      loras: ui.readLoras(),
      fields: Object.fromEntries(fields.map((id) => [id, value(id)])),
    }),
    async restore(data) {
      if (!data) return;
      // Check before assigning the image and thumbnail URLs. A running job still
      // refers to the original parent index, so defer pruning until it settles.
      const missing = data.pending || !data.entries.length ? null : await missingFrames(data.entries);
      for (const id of fields) if (data.fields?.[id] != null) $('rt' + id).value = data.fields[id];
      entries = data.entries;
      future = data.future || [];
      pending = data.pending;
      strokes = data.strokes || [];
      Object.assign(strengths, data.strengths);
      ui.initLoras(data.loras || []);
      choose(data.tool);
      if (!entries[data.index]) return;
      if (pending) checkHistory();
      if (!missing?.size) return select(data.index, true);
      index = data.index;
      const restoreDraft = !missing.has(current());
      const next = detachFrames((entry) => missing.has(entry));
      index = -1;
      await select(next, restoreDraft);
      changed();
    },
  };
}
