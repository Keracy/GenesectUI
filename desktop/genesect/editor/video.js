import { $ } from './dom.js';
export function mountVideo(ui) {
  const { token, switchMode, pictureUrl, call, syncShell, openGallery, applyTask } = ui;

  let image = null,
    mode = 'text',
    models = null,
    sending = false,
    lastClip = '',
    loaded = '',
    recipe = null;
  let recentVersion = 0;
  const error = (e) => ($('vidError').textContent = e?.message || '');
  const imageMode = () => mode === 'image';
  const wan14 = () => $('vidProfile').value === 'wan14b';
  const selected = () => $('vidProfile').selectedOptions[0];
  const pro = () => $('vidProfile').value === 'wan5b_pro';
  const wan5 = () => !!selected()?.dataset.cfg;
  const picker = $('vidLoraFile'),
    loraList = $('vidLoraList');
  let loraFiles = [],
    loraSets = {},
    loraProfile = '';
  const activeLoras = () => loraSets[$('vidProfile').value] || [];
  const shortFile = (file) => file.replace(/^video[\\/]/i, '').replace(/\.safetensors$/i, '');
  function updatePicker() {
    const used = new Set(activeLoras().map((item) => item.file));
    const available = new Map(
      loraFiles.filter((item) => !used.has(item.file)).map((item) => [item.file, item])
    );
    const groups = ['Пары H + L', 'Один этап', 'Другие LoRA'].map((label) => {
      const group = document.createElement('optgroup');
      group.label = label;
      return group;
    });
    for (const item of available.values()) {
      const paired = wan14() && available.has(item.partner);
      if (paired && item.stage === 'low') continue;
      const stage = wan14() ? item.stage : 'both';
      const prefix = paired ? 'H + L · ' : stage === 'high' ? 'H · ' : stage === 'low' ? 'L · ' : '';
      const option = new Option(prefix + shortFile(item.file), item.file);
      option.title = paired ? item.file + ' + ' + item.partner : item.file;
      groups[paired ? 0 : stage === 'both' ? 2 : 1].append(option);
    }
    const hint = !models
      ? 'Загрузка…'
      : available.size
        ? 'Выберите LoRA'
        : used.size
          ? 'Все LoRA добавлены'
          : 'Нет доступных LoRA';
    picker.replaceChildren(new Option(hint, ''));
    for (const group of groups) if (group.children.length) picker.append(group);
    picker.disabled = !models || !available.size;
    $('vidLoraCount').textContent = used.size ? '· ' + used.size : '';
    $('vidLoraHint').textContent = wan14()
      ? 'H — начало генерации, L — детализация. Парные файлы добавляются вместе.'
      : 'Выбирайте LoRA, совместимые с ' + (wan5() ? 'Wan 5B' : 'LTX-Video') + '.';
  }
  function renderLoras() {
    loraProfile = $('vidProfile').value;
    updatePicker();
    loraList.replaceChildren(
      ...activeLoras().map((item, index) => {
        const row = $('vidLoraRow').content.firstElementChild.cloneNode(true);
        const name = row.querySelector('.vidLoraName'),
          stage = row.querySelector('select');
        const weight = row.querySelector('input'),
          remove = row.querySelector('button');
        const missing = models && !loraFiles.some((f) => f.file === item.file);
        name.textContent = (missing ? 'Недоступна · ' : '') + shortFile(item.file);
        name.title = item.file;
        name.classList.toggle('problem', !!missing);
        stage.parentElement.hidden = !wan14();
        stage.value = item.stage;
        stage.onchange = () => {
          item.stage = stage.value;
        };
        weight.value = item.weight ?? '';
        weight.oninput = () => {
          item.weight = Number.isFinite(weight.valueAsNumber) ? weight.valueAsNumber : null;
        };
        for (const [element, label] of [
          [stage, 'Этап'],
          [weight, 'Сила'],
          [remove, 'Убрать'],
        ])
          element.setAttribute('aria-label', label + ' · ' + item.file);
        remove.onclick = () => {
          activeLoras().splice(index, 1);
          renderLoras();
        };
        return row;
      })
    );
  }
  picker.onchange = () => {
    const item = loraFiles.find((f) => f.file === picker.value);
    if (!item) return;
    const entries = (loraSets[loraProfile] ??= []);
    for (const file of [item.file, wan14() && item.partner]) {
      if (!file || entries.some((e) => e.file === file)) continue;
      const stage = wan14() ? loraFiles.find((f) => f.file === file).stage : 'both';
      entries.push({ file, stage, weight: 1 });
    }
    renderLoras();
  };
  $('vidLoraRefresh').onclick = () => refresh();
  function cfgHint() {
    $('vidCfgHint').textContent =
      $('vidCfg').valueAsNumber === 1
        ? 'При CFG 1 негативный промпт не влияет на результат.'
        : 'Сила влияния промпта. Для более мягких цветов попробуйте 3,5–4.';
  }
  function setNegative(text) {
    $('vidNegative').value = text;
    $('vidNegative').focus();
  }
  $('vidNegativeDefault').onclick = () => setNegative($('vidNegative').defaultValue);
  $('vidNegativeClear').onclick = () => setNegative('');
  $('vidCfg').oninput = cfgHint;
  let beforePreset = null;
  function currentPreset() {
    return {
      mode,
      size: $('vidSize').value,
      frames: $('vidFrames').value,
      fps: $('vidFps').value,
      cfg: $('vidCfg').value,
    };
  }
  function smallSize() {
    if (!image) return '640x384';
    const aspect = image.width / image.height;
    return aspect > 1.3 ? '640x384' : aspect < 1 / 1.3 ? '384x640' : '512x512';
  }
  function availability() {
    const profile = models?.[$('vidProfile').value],
      missing = profile?.missing || [];
    $('vidStart').disabled = !!(sending || !profile || missing.length);
    if (profile) {
      $('vidReady').classList.toggle('problem', !!missing.length);
      $('vidReady').textContent = missing.length
        ? 'Проверьте компоненты ComfyUI и обновите список\n' + missing.join('\n')
        : 'Модель готова';
    }
  }
  function update() {
    if (loraProfile !== $('vidProfile').value) renderLoras();
    const [w, h] = $('vidSize').value.split('x').map(Number),
      wan = wan5() || wan14();
    $('vidNegativePanel').hidden = $('vidCfgPanel').hidden = !wan5();
    $('vidNegative').disabled = $('vidCfg').disabled = !wan5();
    $('vidStepsLabel').hidden = $('vidSteps').disabled = !pro();
    if (wan5()) cfgHint();
    if (wan14()) mode = 'image';
    $('vidText').disabled = wan14();
    $('vidText').ariaPressed = String(!imageMode());
    $('vidImage').ariaPressed = String(imageMode());
    $('vidInput').hidden = !imageMode();
    $('vidStrengthLabel').hidden = wan;
    $('vidPercent').value = Math.round($('vidStrength').value * 100) + '%';
    const seconds = Number($('vidFrames').value) / Number($('vidFps').value);
    const steps = pro()
      ? 'UniPC · шагов ' + ($('vidSteps').value || '—')
      : wan14()
        ? '4 шага · LightX2V'
        : wan
          ? '20 шагов'
          : '8 шагов';
    $('vidSummary').textContent =
      (Number.isFinite(seconds) ? seconds.toFixed(2) + ' с · ' : '') + steps + ' · MP4';
    const canvas = $('vidCanvas');
    canvas.hidden = $('vidClear').hidden = !image;
    if (image) {
      canvas.width = w;
      canvas.height = h;
      const scale = Math.max(w / image.width, h / image.height),
        cw = w / scale,
        ch = h / scale;
      canvas
        .getContext('2d')
        .drawImage(image, (image.width - cw) / 2, (image.height - ch) / 2, cw, ch, 0, 0, w, h);
      $('vidCrop').textContent = image.width + ' × ' + image.height + ' → ' + w + ' × ' + h + ' · по центру';
    } else {
      $('vidCrop').textContent =
        (wan14() ? 'Для Wan 14B нужен первый кадр. ' : '') +
        'Перетащите картинку сюда или вставьте из буфера обмена.';
      $('vidSourceName').textContent = 'Первый кадр';
    }
    availability();
  }
  let still = null,
    selection = 0,
    uploading = false;
  function clear() {
    ++selection;
    uploading = false;
    image?.close();
    image = null;
    still = null;
    update();
  }
  async function select(file, name) {
    if (!file) return;
    const seq = ++selection;
    uploading = true;
    try {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 32 * 1024 * 1024)
        throw Error('Выберите PNG, JPEG или WebP до 32 МБ.');
      const next = await createImageBitmap(file);
      if (seq !== selection) {
        next.close();
        return;
      }
      const response = await fetch('/studio/video-image', {
        method: 'POST',
        headers: { 'X-Session': token },
        body: file,
      });
      const saved = await response.json();
      if (seq !== selection) {
        next.close();
        return;
      }
      if (!response.ok) {
        next.close();
        throw Error(saved.message);
      }
      still = { key: saved.key, name: name || file.name };
      image?.close();
      image = next;
      mode = 'image';
      $('vidSourceName').textContent = name || file.name;
      const options = Array.from($('vidSize').options).filter((o) => !o.value.includes('1280'));
      const diff = (o) => {
        const [w, h] = o.value.split('x');
        return Math.abs(Math.log(w / h / (image.width / image.height)));
      };
      $('vidSize').value = wan14() ? smallSize() : options.sort((a, b) => diff(a) - diff(b))[0].value;
      error();
      update();
      ui.host.changed();
    } catch (e) {
      if (seq === selection) error(e);
    } finally {
      if (seq === selection) uploading = false;
    }
  }
  async function fromPicture(p) {
    for (const id of ['detail', 'gallery']) if ($(id).open) $(id).close();
    switchMode(3);
    mode = 'image';
    clear();
    try {
      const r = await fetch(pictureUrl(p));
      if (!r.ok) throw Error('Кадр больше недоступен.');
      await select(await r.blob(), p.file);
      $('vidPrompt').focus();
    } catch (e) {
      error(e);
    }
  }
  let checking = null,
    retryAfter = 0,
    launchPending = false;
  function refresh(force = false) {
    if (checking) return force === true ? checking.then(() => refresh()) : checking;
    models = null;
    availability();
    picker.disabled = $('vidLoraRefresh').disabled = true;
    $('vidReady').classList.remove('problem');
    $('vidReady').textContent = 'Проверяю модели…';
    checking = call('video/info')
      .then((result) => {
        models = result.models;
        loraFiles = result.loras || [];
        renderLoras();
        availability();
      })
      .catch((e) => {
        retryAfter = Date.now() + 3000;
        $('vidReady').textContent = e.message;
        $('vidReady').classList.add('problem');
      })
      .finally(() => {
        checking = null;
        $('vidLoraRefresh').disabled = false;
        syncShell();
      });
    syncShell();
    return checking;
  }
  function ensureReady() {
    if (!models && ui.host.active() && !$('videoPanel').hidden) refresh();
  }
  async function launch() {
    if (sending || launchPending) return;
    launchPending = true;
    try {
      // Only retry discovery. Never resubmit a generation request automatically.
      if ($('vidStart').disabled) await refresh();
      if (!ui.host.active() || $('videoPanel').hidden || document.querySelector('dialog[open]')) return;
      if ($('vidStart').disabled) {
        ui.host.notify($('vidReady').textContent);
        return;
      }
      $('vidStart').click();
    } finally {
      launchPending = false;
    }
  }
  async function load(name) {
    if (!name || name === loaded) return;
    loaded = name;
    $('vidResults').hidden = false;
    $('vidDownload').href = $('vidPlayer').src = '/video/' + token + '/' + name;
    $('vidDownload').download = name;
    recipe = null;
    $('vidRestore').disabled = true;
    $('vidMeta').textContent = $('vidDescription').textContent = '';
    try {
      const p = await call('video/recipe', { name });
      if (name !== loaded) return;
      recipe = p;
      $('vidRestore').disabled = false;
      const meta = [p.size, p.frames + ' кадров', p.fps + ' FPS', 'Seed ' + p.seed];
      let description = p.prompt;
      const option = Array.from($('vidProfile').options).find((o) => o.value === p.profile);
      if (option) meta.unshift(option.textContent);
      if (option?.dataset.cfg) {
        if (p.steps != null) meta.push('UniPC · шагов ' + p.steps);
        if (p.cfg != null) meta.push('CFG ' + p.cfg);
        description +=
          p.negative == null
            ? '\n\nВ этом ролике CFG и негативный промпт не сохранены. При восстановлении применятся новые значения по умолчанию.'
            : '\n\nНегативный промпт\n' + (p.negative || 'Пусто');
      }
      $('vidDescription').textContent = description;
      $('vidMeta').textContent = meta.join(' · ');
    } catch (e) {
      if (name === loaded) error(e);
    }
  }
  function releaseClip() {
    const player = $('vidPlayer');
    player.pause();
    player.removeAttribute('src');
    player.load();
    $('vidDownload').removeAttribute('href');
    $('vidRestore').disabled = true;
    $('vidMeta').textContent = $('vidDescription').textContent = '';
    loaded = '';
    recipe = null;
  }
  async function recent(preferred) {
    const version = ++recentVersion;
    try {
      const list = $('vidRecent'),
        { files } = await call('video/recent');
      if (version !== recentVersion) return;
      list.replaceChildren(
        ...files.map((f) => new Option(new Date(f.mtime * 1000).toLocaleString('ru-RU'), f.name))
      );
      if (!files.length) {
        releaseClip();
        lastClip = '';
        $('vidResults').hidden = true;
        return;
      }
      if (files.some((f) => f.name === (preferred || loaded))) list.value = preferred || loaded;
      await load(list.value);
    } catch (e) {
      error(e);
    }
  }
  $('vidDelete').onclick = async (e) => {
    const button = $('vidDelete'),
      list = $('vidRecent'),
      name = loaded;
    if (!name || name !== list.value || button.disabled || e.detail > 1) return;
    const next = (list.options[list.selectedIndex + 1] || list.options[list.selectedIndex - 1])?.value;
    ++recentVersion;
    button.disabled = list.disabled = true;
    releaseClip();
    try {
      await call('video/delete', { name });
      if (lastClip === name) lastClip = '';
      await recent(next);
    } catch (err) {
      await recent(name);
      error(err);
    } finally {
      button.disabled = list.disabled = false;
    }
  };
  function sync(clip) {
    if (!models && Date.now() >= retryAfter) ensureReady();
    availability();
    const next = (ui.taskMeta.job?.tab === ui.host.id && ui.taskMeta.clip) || clip;
    if (next && next !== lastClip && !$('videoPanel').hidden) {
      lastClip = next;
      recent(lastClip);
    }
  }
  $('vidRestore').onclick = () => {
    if (!recipe) return;
    beforePreset = ['wan14b', 'wan5b_pro'].includes(recipe.profile) ? beforePreset || currentPreset() : null;
    for (const key of ['Profile', 'Size', 'Frames', 'Fps', 'Strength', 'Seed', 'Prompt'])
      $('vid' + key).value = recipe[key.toLowerCase()];
    loraSets[recipe.profile] = structuredClone(recipe.loras || []);
    renderLoras();
    if (wan5()) {
      $('vidNegative').value = recipe.negative ?? $('vidNegative').defaultValue;
      $('vidCfg').value = recipe.cfg ?? selected().dataset.cfg;
      if (pro()) $('vidSteps').value = recipe.steps ?? selected().dataset.steps;
    }
    mode = recipe.mode;
    clear();
    error(imageMode() ? Error('Прикрепите первый кадр повторно.') : null);
  };
  $('vidRecent').onchange = (e) => load(e.target.value);
  $('vidRefresh').onclick = () => {
    refresh();
    recent();
  };
  $('vidFolder').onclick = () => call('video/folder').catch(error);
  $('vidText').onclick = () => {
    mode = 'text';
    update();
  };
  $('vidImage').onclick = () => {
    mode = 'image';
    update();
  };
  $('vidClear').onclick = clear;
  $('vidBrowse').onclick = () => $('vidFile').click();
  $('vidFile').onchange = (e) => {
    select(e.target.files[0]);
    e.target.value = '';
  };
  $('vidGallery').onclick = () => {
    if (ui.projectBusy || ui.pictureBusy) return;
    $('gallery').dataset.pick = 'video';
    $('galleryTitle').textContent = 'Первый кадр видео';
    openGallery();
  };
  $('gallery').addEventListener('close', () => {
    delete $('gallery').dataset.pick;
    $('galleryTitle').textContent = 'Галерея';
  });
  $('vidExample').onclick = () => {
    $('vidPrompt').value = imageMode()
      ? 'The camera slowly moves closer. A gentle breeze creates subtle natural movement. Soft light shifts across the scene in one smooth continuous shot.'
      : 'A small red fox trots through a snowy pine forest at sunrise. Its ears twitch and its tail sways with every step. Powdery snow scatters beneath its paws. The camera tracks smoothly alongside the fox at eye level, with soft golden light streaming between the trees.';
  };
  $('vidProfile').onchange = () => {
    const size = $('vidSize'),
      frames = $('vidFrames'),
      fps = $('vidFps');
    if (beforePreset) {
      mode = image ? 'image' : beforePreset.mode;
      size.value = beforePreset.size;
      frames.value = beforePreset.frames;
      fps.value = beforePreset.fps;
      $('vidCfg').value = beforePreset.cfg;
      beforePreset = null;
    }
    if (wan14() || pro()) {
      beforePreset = currentPreset();
      mode = 'image';
      fps.value = 16;
      if (pro()) {
        frames.value = 49;
        $('vidCfg').value = selected().dataset.cfg;
        $('vidSteps').value = selected().dataset.steps;
      } else {
        size.value = smallSize();
        frames.value = 33;
      }
    }
    error();
    update();
  };
  for (const id of ['vidSize', 'vidFps', 'vidFrames', 'vidStrength', 'vidSteps']) $(id).oninput = update;
  document.addEventListener('paste', (e) => {
    if (!$('videoPanel').hidden && !document.querySelector('dialog[open]') && e.clipboardData?.files.length) {
      e.preventDefault();
      select(e.clipboardData.files[0]);
    }
  });
  const drop = $('vidDrop');
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add('over');
  };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    select(e.dataTransfer.files[0]);
  };
  $('videoForm').onsubmit = async (e) => {
    e.preventDefault();
    if (sending || $('vidStart').disabled) return;
    try {
      sending = true;
      error();
      availability();
      if (imageMode() && !image) {
        error(
          Error(
            wan14()
              ? 'Загрузите первый кадр для Wan 2.2 I2V 14B.'
              : 'Загрузите первый кадр или выберите «Из текста».'
          )
        );
        $('vidBrowse').focus();
        return;
      }
      const p = {
        mode,
        profile: $('vidProfile').value,
        loras: structuredClone(activeLoras()),
        prompt: $('vidPrompt').value,
        size: $('vidSize').value,
        seed: $('vidSeed').value,
        fps: Number($('vidFps').value),
        frames: Number($('vidFrames').value),
        strength: Number($('vidStrength').value),
      };
      if (wan5()) {
        p.negative = $('vidNegative').value;
        p.cfg = $('vidCfg').valueAsNumber;
        if (pro()) p.steps = $('vidSteps').valueAsNumber;
      }
      if (imageMode()) p.image = $('vidCanvas').toDataURL('image/png');
      applyTask(await call('video/start', p));
      $('railDock').scrollTop = 0;
    } catch (e) {
      error(e);
      refresh();
    } finally {
      sending = false;
      availability();
    }
  };
  async function restore(data) {
    if (!data) return;
    mode = data.mode;
    lastClip = data.lastClip || '';
    loaded = '';
    beforePreset = data.beforePreset || null;
    loraSets = structuredClone(data.loras || {});
    loraProfile = '';
    still = data.still;
    update();
    if (!still) return;
    const seq = ++selection;
    try {
      const response = await fetch('/studio/video-image/' + token + '/' + still.key);
      if (!response.ok) throw Error('Не удалось открыть сохранённый первый кадр.');
      const next = await createImageBitmap(await response.blob());
      if (seq !== selection) {
        next.close();
        return;
      }
      image = next;
      $('vidSourceName').textContent = still.name;
      update();
    } catch (e) {
      if (seq === selection) error(e);
    }
  }
  return {
    sync,
    fromPicture,
    restore,
    launch,
    ensureReady,
    refresh,
    status: () =>
      checking ? '' : models ? 'ok' : $('vidReady').classList.contains('problem') ? 'error' : '',
    uploading: () => uploading,
    snapshot: () => ({
      mode,
      still,
      lastClip: loaded || lastClip,
      beforePreset,
      loras: structuredClone(loraSets),
    }),
    restoreMode(value) {
      mode = value;
      update();
    },
    show() {
      update();
      refresh();
      recent(lastClip);
    },
    hide() {
      $('vidPlayer').pause();
    },
  };
}
