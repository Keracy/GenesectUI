const $ = (id) => document.getElementById(id);
const paths = {
  hub: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  warning: 'M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v5m0 3v.1',
  activity: 'M2 12h5l3-9 4 18 3-9h5',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  left: 'M15 6l-6 6 6 6',
  arrows: 'M3 7h17m-4-4 4 4-4 4M21 17H4m4-4-4 4 4 4',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  save: 'M4 3h12l5 5v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 3v6h8V3M7 21v-8h10v8',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  shuffle: 'M3 6h2c6 0 7 12 13 12h3m-3-3 3 3-3 3M3 18h2q3 0 5-4m4-5q2-3 4-3h3m-3-3 3 3-3 3',
  picture:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l6-6 4 4 3-3 5 5M17 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  lab: 'M9 3h6M10 3v6l-6 10q-1 2 2 2h12q3 0 2-2L14 9V3M8 13h8',
  video: 'M4 5h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM16 10l6-4v12l-6-4',
  check: 'M20 13v6q0 2-2 2H5q-2 0-2-2V6q0-2 2-2h10M8 11l4 4 9-10',
  gallery: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  gear: 'M10 1.5h4l.6 2.4 1.4.6 2.2-1.3 2.6 2.6L19.5 8l.6 1.4 2.4.6v4l-2.4.6-.6 1.4 1.3 2.2-2.6 2.6-2.2-1.3-1.4.6-.6 2.4h-4l-.6-2.4-1.4-.6-2.2 1.3-2.6-2.6L4.5 16l-.6-1.4-2.4-.6v-4l2.4-.6.6-1.4-1.3-2.2 2.6-2.6L8 4.5l1.4-.6ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  expand: 'M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4',
  full: 'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  ok: 'M5 12l4 4 10-10',
  edit: 'M15 5l4 4M4 20l5-1L21 7a2.83 2.83 0 0 0-4-4L5 15z',
  pin: 'm14 3 7 7-2 2-1-1-5 5v4l-9-9h4l5-5-1-1zM8.5 15.5 3 21',
  tag: 'M3 4v8l9 9 9-9-9-9H4a1 1 0 0 0-1 1ZM8 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z',
  text: 'M3 5h18M3 12h18M3 19h12',
  blocks: 'M3 4h18v6H3zM3 14h18v6H3z',
  erase: 'm3 13 10-10a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3L11 21H8l-5-5a2 2 0 0 1 0-3Zm5-5 9 9M10 21h11',
  sparkles: 'M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6m-3-3h6',
  gridCheck: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM13.5 17.5l3 3 5-6',
  dice: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3Zm1.5 4.5h.3m8.4 0h.3M12 12h.3m-4.8 4.5h.3m8.4 0h.3',
  landscape: 'M2 20h20L14 7l-4 7-2-3-6 9ZM17 4h5m-2.5-2.5v5M4 5h5M6.5 2.5v5',
  stack: 'M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4',
  people: 'M14 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M3 21v-2q0-4 7-4t7 4v2M17 4q6 4 0 8m2 3q3 1 3 5',
  prompt: 'M4 6l6 6-6 6m9 0h7',
  sliders: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8M7 4h4v4H7zM14 10h4v4h-4zM9 16h4v4H9z',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  again: 'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  undo: 'M9 5l-6 6 6 6M3 11h11q7 0 7 8',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 14q0 1 1 1h10q1 0 1-1l1-14M10 10v7m4-7v7',
  play: 'M6 4l13 8-13 8Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  moon: 'M20.8 13A9 9 0 0 1 11 3.2 9 9 0 1 0 20.8 13Z',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 11v5m0-9v.4',
  panel: 'M3 4h18v16H3zM9 4v16',
  panelR: 'M3 4h18v16H3zM15 4v16',
  more: 'M5 12h.2M12 12h.2M19 12h.2',
  collapse: 'M12 6l-6 6 6 6m6-12-6 6 6 6',
  open: 'M6 6l6 6-6 6m6-12 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  queue: 'M3 5h18M3 11h10M3 17h8m5-5v9l6-4.5-6-4.5Z',
  addq: 'M3 5h18M3 11h9M3 17h7m8-5v10m-5-5h10',
  pause: 'M8 5v14M16 5v14',
  stop: 'M5 5h14v14H5Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  dots: 'M3 12h.2M12 12h.2M21 12h.2',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
const modes = new Map(
  [...document.querySelectorAll('nav [data-mode]')].map((b) => [Number(b.dataset.mode), b])
);
const small = matchMedia('(max-width:760px)');
let current,
  noticeTimer,
  lastQueue,
  activeProject = null,
  changingProject = false;
const tabs = [];
// Keep snapshots in memory only, without retaining closed editor windows.
const closedTabs = [];
// A single top-level modal also blocks navigation outside the active editor iframe.
const decision = $('decision'),
  decisionInput = $('decisionInput');
let deciding = false;
$('decisionCancel').onclick = () => decision.close('cancel');
decisionInput.oninput = () => {
  $('decisionAccept').disabled = !decisionInput.value.trim();
};
async function ask(title, detail, action, symbol = 'warning', initial = null) {
  if (deciding) return false;
  deciding = true;
  const naming = initial !== null;
  $('decisionIcon').replaceChildren(icon(symbol));
  $('decisionTitle').textContent = title;
  $('decisionText').textContent = detail;
  $('decisionAccept').textContent = action;
  $('decisionAccept').disabled = naming && !initial.trim();
  decisionInput.hidden = decisionInput.disabled = !naming;
  decisionInput.value = initial ?? '';
  decision.returnValue = 'cancel';
  try {
    decision.showModal();
    if (naming) {
      decisionInput.focus();
      decisionInput.select();
    }
    await new Promise((resolve) => decision.addEventListener('close', resolve, { once: true }));
    const accepted = decision.returnValue === 'accept';
    return naming ? (accepted ? decisionInput.value.trim() : '') : accepted;
  } finally {
    deciding = false;
  }
}
// The shell and all editor frames share one hint. Crossing an iframe can
// briefly look like leaving the window, so allow the next dragenter to win.
const fileHint = $('fileDropHint');
let hintView, leaveTimer;
const imageTargets = {
  '#referenceDialog': 'Референс в библиотеке',
  '#libraryPanel[data-kind="references"]': 'Новый референс',
  '#plainReferences': 'Референс для генерации',
  '#taggerPage': 'Теггер',
  '#poseMaker': 'Редактор позы',
  '.cnCard': 'ControlNet',
  '#rtDesk': 'Редактор',
  '#vidDrop': 'Исходный кадр видео',
};
const imageSelectors = Object.keys(imageTargets);
function imageTarget(element) {
  return imageSelectors.find((selector) => element.closest?.(selector));
}
function canImportFiles() {
  return !deciding && !changingProject && !$('updatesDialog').open;
}
function hideFileHint() {
  hintView = null;
  clearTimeout(leaveTimer);
  if (fileHint.matches(':popover-open')) fileHint.hidePopover();
}
function showFileHint(e) {
  const transfer = e.dataTransfer;
  if (!transfer?.types.includes('Files')) return;
  e.preventDefault();
  if (!canImportFiles()) return hideFileHint();
  hintView = e.currentTarget;
  clearTimeout(leaveTimer);
  transfer.dropEffect = 'copy';
  // During hover only metadata is available. Check actual filenames on drop.
  const files = Array.from(transfer.items).filter((item) => item.kind === 'file');
  const image = files.length > 0 && files.every((item) => item.type.startsWith('image/'));
  const target = image && imageTarget(e.target);
  const kind = image ? target || 'image' : files.length === 1 ? 'model' : 'models';
  if (fileHint.dataset.kind !== kind) {
    fileHint.dataset.kind = kind;
    fileHint.classList.toggle('image', image);
    if (image) {
      $('fileDropTitle').textContent = target
        ? 'Отпустите изображение здесь'
        : 'Перетащите изображение в зону загрузки';
      $('fileDropDetail').textContent =
        imageTargets[target] || 'Теггер, ControlNet, редактор позы или исходный кадр видео';
    } else {
      $('fileDropTitle').textContent =
        files.length === 1 ? 'Отпустите файл для импорта' : 'Отпустите файлы для импорта';
      $('fileDropDetail').textContent = 'Модели и LoRA · .safetensors, .pth, .pt';
    }
  }
  if (!fileHint.matches(':popover-open')) fileHint.showPopover();
}
function bindModelDrop(view) {
  view.addEventListener('dragenter', showFileHint, true);
  view.addEventListener('dragover', showFileHint, true);
  view.addEventListener(
    'dragleave',
    (e) => {
      if (e.relatedTarget || hintView !== view) return;
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(hideFileHint, 80);
    },
    true
  );
  // External drags can be cancelled without a dragend in this document.
  view.addEventListener(
    'keydown',
    (e) => {
      if (hintView && e.key === 'Escape') hideFileHint();
    },
    true
  );
  view.addEventListener(
    'pointermove',
    (e) => {
      if (hintView && !e.buttons) hideFileHint();
    },
    true
  );
  view.addEventListener('dragend', hideFileHint, true);
  view.addEventListener('blur', hideFileHint);
  view.addEventListener(
    'drop',
    (e) => {
      hideFileHint();
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      e.preventDefault();
      const models = Array.from(files).filter((f) => /\.(safetensors|pth|pt)$/i.test(f.name));
      if (!models.length) {
        if (!imageTarget(e.target) && canImportFiles())
          notify(
            files[0].type.startsWith('image/')
              ? 'Перетащите изображение в зону загрузки.'
              : 'Для импорта модели выберите файл .safetensors, .pth или .pt.'
          );
        return;
      }
      e.stopPropagation();
      for (const el of view.document.querySelectorAll('.cnCard.dragging,#vidDrop.over,#tagDrop.over'))
        el.classList.remove('dragging', 'over');
      if (!canImportFiles()) return;
      openModelImport(models, files.length - models.length);
    },
    true
  );
}
const openModelImport = (() => {
  const dialog = $('loraImport'),
    form = dialog.querySelector('form'),
    options = form.querySelector('fieldset');
  const destination = form.elements.destination,
    progress = form.querySelector('progress'),
    status = $('loraImportStatus');
  const add = $('loraImportAdd'),
    cancel = $('loraImportCancel'),
    list = $('loraImportFiles');
  let files, request, stopping, manualTarget;
  const architectures = new WeakMap();
  async function inspectDrop(dropped) {
    for (const file of dropped) {
      if (files !== dropped || add.disabled) return;
      try {
        const length = Number(new DataView(await file.slice(0, 8).arrayBuffer()).getBigUint64(0, true));
        if (length < 2 || length > 3900000 || length > file.size - 8) continue;
        const tensors = JSON.parse(await file.slice(8, 8 + length).text());
        delete tensors.__metadata__;
        const info = await projectRequest('model-catalog/header', { tensors });
        if (info.architecture !== 'unknown') architectures.set(file, info.label);
      } catch {
        /* The full upload is validated again by the server. */
      }
    }
    if (files !== dropped || add.disabled || manualTarget) return;
    if (dropped.every((f) => architectures.has(f))) destination.value = 'checkpoint';
    updateDestination();
    render();
  }
  const size = (bytes) =>
    bytes >= 2 ** 30
      ? (bytes / 2 ** 30).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ГиБ'
      : (bytes / 2 ** 20).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МиБ';
  const paths = { checkpoint: 'checkpoints', upscaler: 'upscalers', image: 'LoRA', video: 'LoRA / Video' };
  $('loraImportIcon').append(icon('folder'));
  function render(errors = new Map()) {
    const onlyUpscale = files.every((file) => /\.pth?$/i.test(file.name));
    if (onlyUpscale && destination.value !== 'upscaler') {
      destination.value = 'upscaler';
      updateDestination();
    }
    for (const radio of destination) radio.disabled = onlyUpscale && radio.value !== 'upscaler';
    const total = files.reduce((sum, file) => sum + file.size, 0);
    $('loraImportName').textContent = 'Файлов: ' + files.length + ' · ' + size(total);
    list.replaceChildren(
      ...files.map((file) => {
        const row = document.createElement('li'),
          name = document.createElement('span'),
          bytes = document.createElement('small');
        name.textContent = file.name;
        bytes.textContent =
          (architectures.has(file) ? architectures.get(file) + ' · ' : '') + size(file.size);
        row.append(name, bytes);
        if (errors.has(file)) {
          const reason = document.createElement('span');
          reason.className = 'problem';
          reason.textContent = errors.get(file);
          row.append(reason);
        }
        return row;
      })
    );
    list.scrollTop = 0;
    progress.max = total || 1;
    progress.value = 0;
    add.textContent = errors.size ? 'Повторить' : 'Добавить';
    cancel.textContent = errors.size ? 'Закрыть' : 'Отмена';
  }
  function updateDestination() {
    $('loraImportPath').textContent = 'AI_Models / ' + paths[destination.value];
    status.textContent = '';
    status.classList.remove('problem');
  }
  function closeImport() {
    dialog.close();
    files = null;
    list.replaceChildren();
    deciding = false;
  }
  function upload(file, offset, label) {
    return new Promise((resolve, reject) => {
      const xhr = (request = new XMLHttpRequest());
      xhr.open('POST', '/model-catalog/import/' + destination.value);
      xhr.setRequestHeader('X-Session', 'TOKEN_HERE');
      xhr.setRequestHeader('X-Model-Name', encodeURIComponent(file.name));
      xhr.responseType = 'json';
      xhr.upload.onprogress = (event) => {
        progress.value = offset + event.loaded;
      };
      xhr.upload.onload = () => {
        request = null;
        status.textContent = 'Проверяю ' + label;
      };
      xhr.onload = () => {
        if (xhr.status === 200 && xhr.response?.name === file.name) resolve();
        else reject(Error(xhr.response?.message || 'Не удалось добавить модель.'));
      };
      xhr.onerror = () => reject(Error('Не удалось передать файл. Проверьте доступ к нему.'));
      xhr.onabort = () => reject(Error('Копирование остановлено.'));
      xhr.send(file);
    });
  }
  form.onchange = () => {
    manualTarget = true;
    updateDestination();
    render();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (add.disabled || !files) return;
    updateDestination();
    render();
    const target = destination.value,
      errors = new Map();
    let offset = 0,
      added = 0;
    stopping = false;
    options.disabled = add.disabled = true;
    cancel.textContent = 'Остановить';
    progress.hidden = false;
    // Only one large file is in flight. A bad file must not block the rest.
    for (const [index, file] of files.entries()) {
      if (stopping) break;
      const label = index + 1 + ' из ' + files.length + ' · ' + file.name;
      status.textContent = 'Добавляю ' + label;
      try {
        await projectRequest('model-catalog/check-import', { name: file.name, size: file.size, target });
        if (stopping) break;
        await upload(file, offset, label);
        added++;
      } catch (error) {
        errors.set(file, error.message);
      } finally {
        request = null;
      }
      offset += file.size;
      progress.value = offset;
    }
    options.disabled = add.disabled = cancel.disabled = false;
    progress.hidden = true;
    if (added) for (const tab of tabs) tab.api?.modelsChanged(target);
    const summary = 'Добавлено файлов: ' + added + ' из ' + files.length;
    if (stopping || !errors.size) {
      closeImport();
      notify((stopping ? 'Импорт остановлен. ' : '') + summary + ' · ' + paths[target]);
    } else {
      files = files.filter((file) => errors.has(file));
      render(errors);
      status.textContent = summary + '. В списке остались файлы с ошибками.';
      status.classList.add('problem');
    }
  };
  cancel.onclick = () => {
    if (!add.disabled) {
      closeImport();
      return;
    }
    stopping = true;
    cancel.disabled = true;
    status.textContent = 'Останавливаю импорт…';
    request?.abort();
  };
  dialog.oncancel = (e) => {
    e.preventDefault();
    cancel.click();
  };
  return (dropped, ignored) => {
    deciding = true;
    files = dropped;
    manualTarget = false;
    if (files.every((file) => /\.safetensors$/i.test(file.name))) inspectDrop(dropped);
    destination.value = files.some((file) => /\.pth?$/i.test(file.name))
      ? 'upscaler'
      : current?.mode === 3
        ? 'video'
        : 'image';
    updateDestination();
    render();
    if (ignored) status.textContent = 'Пропущено файлов другого формата: ' + ignored;
    dialog.showModal();
    form.querySelector('input:checked').focus();
  };
})();
bindModelDrop(window);
window.addEventListener('focus', () => current?.api?.modelsChanged('upscaler'));
let willQueue = false,
  queueHeld = false;
const panelWidths = PANEL_WIDTHS_HERE;
const blockHeights = new Map();
const preferences = PREFERENCES_HERE;
let changedPrefs = {},
  writingPrefs = false;
function readPref(key, fallback) {
  return Object.hasOwn(preferences, key) ? preferences[key] : fallback;
}
function remember(key, value) {
  if (JSON.stringify(preferences[key]) === JSON.stringify(value)) return;
  preferences[key] = structuredClone(value);
  changedPrefs[key] = preferences[key];
  queueMicrotask(flushPrefs);
}
async function flushPrefs() {
  if (writingPrefs || !Object.keys(changedPrefs).length) return;
  const changes = changedPrefs;
  changedPrefs = {};
  writingPrefs = true;
  try {
    const body = JSON.stringify({ changes });
    const response = await fetch('/layout/preferences', {
      method: 'POST',
      keepalive: new Blob([body]).size < 60000,
      headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
      body,
    });
    if (!response.ok) throw Error();
  } catch {
    notify('Не удалось записать настройки интерфейса на диск.');
  } finally {
    writingPrefs = false;
    flushPrefs();
  }
}
let panelWrite = Promise.resolve();
function saveWidth(side, width) {
  panelWidths[side] = width;
  panelWrite = panelWrite
    .then(async () => {
      const res = await fetch('/layout/width', {
        method: 'POST',
        headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
        body: JSON.stringify({ side, width }),
      });
      if (!res.ok) throw Error();
    })
    .catch(() => notify('Не удалось сохранить ширину панели. Размер действует до перезапуска.'));
}
for (const btn of document.querySelectorAll('[data-icon]')) {
  if (btn.closest('nav')) {
    const label = document.createElement('span');
    btn.title = btn.textContent;
    label.append(...btn.childNodes);
    btn.append(label);
    btn.onclick = () => {
      navigate(btn.dataset.action, btn.dataset.mode);
      if (small.matches) setMenu('closed');
    };
  }
  btn.prepend(icon(btn.dataset.icon));
}
const resourcePanel = $('resources'),
  resourceToggle = $('resourcesToggle');
resourceToggle.prepend(icon('activity'));
resourceToggle.append(icon('down'));
const resourceRows = new Map();
for (const name of ['CPU', 'RAM', 'GPU', 'VRAM']) {
  const row = document.createElement('div');
  row.innerHTML =
    '<div class="resourceValues"><b></b><em></em><div>—</div></div><div class="resourceTrack"><i></i><div></div></div>';
  row.setAttribute('role', 'group');
  row.querySelector('b').textContent = name;
  $('resourceRows').append(row);
  resourceRows.set(name.toLowerCase(), row);
}
function showResources(data) {
  for (const [key, row] of resourceRows) {
    const metric = data[key],
      bar = row.lastElementChild;
    const [label, own, total] = row.firstElementChild.children;
    const memory = key.endsWith('ram');
    const format = (n) => {
      if (!memory) return n > 0 && n < 1 ? '<1%' : Math.round(n) + '%';
      if (n < 1024 ** 3) return Math.round(n / 1024 ** 2) + ' МБ';
      return (n / 1024 ** 3).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' ГБ';
    };
    own.textContent = metric?.own != null ? format(metric.own) : '';
    total.textContent = metric ? format(metric.total) : '—';
    bar.firstElementChild.style.width =
      metric?.own != null ? (100 * metric.own) / metric.capacity + '%' : '0';
    bar.lastElementChild.style.width =
      metric?.own != null ? (100 * (metric.total - metric.own)) / metric.capacity + '%' : '0';
    const info = [label.textContent];
    if (metric) {
      info.push('Всего занято ' + format(metric.total) + (memory ? ' из ' + format(metric.capacity) : ''));
      if (metric.own != null)
        info.push(
          brandName() + ' · ' + format(metric.own),
          'Остальные · ' + format(metric.total - metric.own)
        );
      else info.push('Нет данных по процессам');
      if (key === 'gpu') info.push('Самый загруженный движок GPU');
      if (key === 'ram') info.push('Оценка по рабочим наборам процессов');
    } else info.push('Нет данных');
    row.title = info.join('\n');
    row.setAttribute('aria-label', info.join('. '));
  }
}
let resourceTimer, resourceRequest;
function syncResources() {
  const open = resourcePanel.popover ? resourcePanel.matches(':popover-open') : !resourcePanel.hidden;
  resourceToggle.setAttribute('aria-expanded', String(open));
  clearTimeout(resourceTimer);
  resourceRequest?.abort();
  if (!open || document.hidden || document.body.classList.contains('closed')) return;
  const controller = (resourceRequest = new AbortController());
  async function sample() {
    try {
      const response = await fetch('/system/resources', {
        method: 'POST',
        headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
        body: '{}',
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (controller.signal.aborted) return;
      $('resourceMessage').hidden = true;
      $('resourceRows').hidden = false;
      showResources(data);
    } catch {
      if (controller.signal.aborted) return;
      $('resourceRows').hidden = true;
      $('resourceMessage').hidden = false;
      $('resourceMessage').textContent = 'Нет данных о нагрузке';
    }
    resourceTimer = setTimeout(sample, 1500);
  }
  sample();
}
resourceToggle.onclick = () => {
  if (resourcePanel.popover) return;
  resourcePanel.hidden = !resourcePanel.hidden;
  remember('resourcesOpen', !resourcePanel.hidden);
  syncResources();
};
resourcePanel.addEventListener('toggle', syncResources);
document.addEventListener('visibilitychange', syncResources);
function setMenu(mode) {
  document.body.className = mode;
  if (mode === 'mini') {
    resourcePanel.hidden = false;
    resourcePanel.popover = 'auto';
    resourceToggle.popoverTargetElement = resourcePanel;
    resourceToggle.title = 'Нагрузка системы';
  } else {
    resourceToggle.popoverTargetElement = null;
    resourcePanel.removeAttribute('popover');
    resourceToggle.removeAttribute('title');
    resourcePanel.hidden = !readPref('resourcesOpen', false);
  }
  syncResources();
  $('menu').title = mode === 'closed' ? 'Открыть меню' : 'Скрыть меню';
  if (!small.matches) remember('menu', mode);
}
function defaultMenu() {
  setMenu(small.matches ? 'closed' : readPref('menu', innerWidth < 1580 ? 'mini' : ''));
}
defaultMenu();
small.onchange = defaultMenu;
$('menu').onclick = () => setMenu(document.body.className === 'closed' ? '' : 'closed');
$('collapse').onclick = () => setMenu('mini');
$('logo').onclick = () => setMenu(document.body.classList.contains('mini') ? '' : 'mini');
$('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    notify('Нажмите F11 для полноэкранного режима');
  }
};
document.onfullscreenchange = () =>
  ($('full').title = document.fullscreenElement ? 'Выйти из полноэкранного режима' : 'На весь экран');
function notify(text) {
  clearTimeout(noticeTimer);
  $('notice').hidden = false;
  $('notice').textContent = text;
  noticeTimer = setTimeout(() => ($('notice').hidden = true), 4200);
}
// One project per window. Tabs own their draft forms and result streams.
const projectSwitch = $('projectSwitch');
$('projectPicker').prepend(icon('folder'));
$('projectPicker').append(icon('down'));
async function projectRequest(action, data = {}) {
  const response = await fetch('/' + action, {
    method: 'POST',
    headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.message);
  return result;
}
let projectListVersion = 0;
function setProjectOptions(options) {
  if (CSS.supports('appearance', 'base-select') && 'HTMLSelectedContentElement' in window) {
    const display = document.createElement('button');
    display.type = 'button';
    display.append(document.createElement('selectedcontent'));
    options.unshift(display);
  }
  projectSwitch.replaceChildren(...options);
  projectSwitch.value = activeProject?.id || '';
}
async function refreshProjectList() {
  const version = ++projectListVersion;
  try {
    const { projects } = await projectRequest('projects');
    if (version !== projectListVersion) return;
    const options = [new Option('Без проекта', ''), ...projects.map((p) => new Option(p.name, p.id))];
    if (activeProject && !projects.some((p) => p.id === activeProject.id))
      options.push(new Option(activeProject.name, activeProject.id));
    setProjectOptions(options);
  } catch (e) {
    if (version === projectListVersion) notify('Не удалось загрузить список проектов. ' + e.message);
  }
}
projectSwitch.onchange = async () => {
  const id = projectSwitch.value;
  projectSwitch.value = activeProject?.id || '';
  if (changingProject || !sessionReady || id === projectSwitch.value) return;
  if (small.matches) setMenu('closed');
  try {
    if (current && !(await current.api?.action('switchProject'))) return;
    await changeProject(
      current,
      async () => {
        if (id) return projectRequest('project/open', { id });
        await projectRequest('project/new');
        return null;
      },
      'open'
    );
  } catch (e) {
    notify(e.message);
    refreshProjectList();
  }
};
function navigate(action, mode) {
  if (changingProject || (current?.creating && !sessionReady)) return;
  if (current) {
    current.api?.action(action, mode);
    return;
  }
  if ($('emptyWorkspace').hidden) return;
  if (action === 'themeSwitch') {
    toggleEmptyTheme();
    return;
  }
  newTab({ action, mode });
}
function setProject(record) {
  activeProject = structuredClone(record);
  const name = record?.name || 'Без проекта';
  setProjectOptions([new Option(name, record?.id || '')]);
  projectSwitch.title = 'Сменить проект · ' + name;
  $('projectEdit').title = record ? 'Управление проектом «' + name + '»' : 'Сохранить или создать проект';
  $('projectEdit').setAttribute('aria-label', $('projectEdit').title);
  refreshProjectList();
  updateWindowTitle();
}
function tabDirty(t) {
  if (t.api && !t.page.inert) return t.api.dirty();
  // Older saved drafts have no dirty flag. Keep the close confirmation for those.
  return t.draft?.dirty ?? !!(t.draft?.form || t.draft?.touched);
}
function hasDrafts() {
  return tabs.some(tabDirty);
}
function usesAvatar(t, digest) {
  if (t.api && !t.page.inert) return t.api.usesAvatar(digest);
  // A dormant tab still owns all avatars and scene covers in its saved draft.
  return !!t.draft && JSON.stringify(t.draft).includes(digest);
}
// A session is a working copy. Ctrl+S still controls the project template for new tabs.
let sessionReady = false,
  sessionTimer,
  lastWrite = '',
  pendingWrite = Promise.resolve();
async function sessionRequest(action, project_id, session) {
  const body = JSON.stringify({ project_id, session });
  const response = await fetch('/studio/' + action, {
    method: 'POST',
    headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
    body,
    keepalive: new Blob([body]).size < 60000,
  });
  const result = await response.json();
  if (
    result.message === 'Неизвестная команда.' ||
    (response.ok && action === 'load' && result.session !== null && !Array.isArray(result.session?.tabs))
  )
    throw Error('Перезапустите ' + brandName() + ', чтобы обновить хранилище вкладок.');
  if (!response.ok) throw Error(result.message || 'Нет связи с хранилищем вкладок.');
  if (result.history_warnings?.length) {
    notify(
      'Не удалось загрузить историю кадров во вкладках: ' +
        result.history_warnings.length +
        '. Черновики сохранены. Изображения доступны в галерее.'
    );
  }
  return result.session;
}
function tabState(t) {
  return {
    id: t.id,
    mode: t.mode,
    pinned: t.pinned,
    customTitle: t.customTitle,
    draft: t.api?.snapshot() ?? t.draft ?? {},
  };
}
function captureSession() {
  const open = tabs.filter((t) => !t.transient);
  return {
    active: current && !current.transient ? current.id : (open[0]?.id ?? null),
    tabs: open.map(tabState),
  };
}
async function saveSession() {
  clearTimeout(sessionTimer);
  if (!sessionReady) {
    if (current?.creating || !tabs.length) return;
    throw Error('Вкладки ещё не загружены.');
  }
  const pid = activeProject?.id || '';
  const session = captureSession();
  const signature = JSON.stringify([pid, session]);
  if (lastWrite === signature) return pendingWrite;
  lastWrite = signature;
  const write = () => sessionRequest('save', pid, session);
  pendingWrite = pendingWrite.then(write, write).catch((e) => {
    if (lastWrite === signature) lastWrite = '';
    throw e;
  });
  return pendingWrite;
}
function autosave() {
  if (sessionReady && !changingProject)
    saveSession().catch((e) => {
      notify('Не удалось сохранить вкладки. ' + e.message);
      clearTimeout(sessionTimer);
      sessionTimer = setTimeout(autosave, 2000);
    });
}
function scheduleSession() {
  clearTimeout(sessionTimer);
  if (sessionReady && !changingProject) sessionTimer = setTimeout(autosave, 350);
}
window.addEventListener('pagehide', autosave);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) autosave();
});
// Also capture programmatic changes, such as a late ControlNet result or a generated seed.
setInterval(() => {
  if (!document.hidden && current) autosave();
}, 4000);
const engineKey = (id) => 'generation.' + (id || 'default') + '.engine';
async function seedProjectEngine(record, session, startup) {
  const key = engineKey(record?.id);
  if (readPref(key)?.checkpoint) return;
  const savedTabs = session?.tabs || [];
  let engine = savedTabs.find((t) => t.id === session.active)?.draft?.engine;
  // Older versions saved one global choice. Only associate it with the startup
  // project when one of its restored tabs actually uses that checkpoint.
  if (startup && savedTabs.length) {
    const previous = await projectRequest('engine/get').catch(() => null);
    if (previous?.checkpoint && savedTabs.some((t) => t.draft?.engine?.checkpoint === previous.checkpoint))
      engine = previous;
  }
  if (engine?.checkpoint) remember(key, engine);
}
async function openSession(record, { creating = false, startup = false } = {}) {
  const session = creating ? null : await sessionRequest('load', record?.id || '');
  if (!creating) await seedProjectEngine(record, session, startup);
  clearTimeout(sessionTimer);
  sessionReady = false;
  lastWrite = session ? JSON.stringify([record?.id || '', session]) : '';
  current?.api?.deactivate();
  for (const t of tabs) {
    t.page?.remove();
    t.node.remove();
  }
  tabs.length = 0;
  closedTabs.length = 0;
  current = null;
  setProject(record);
  document.body.removeAttribute('data-overlay');
  if (!session) newTab({ first: !creating, creating });
  else if (session.tabs.length) {
    for (const { id, mode, draft, pinned, customTitle } of session.tabs)
      newTab({ id, mode, draft, pinned, customTitle, restore: true });
    choose(tabs.find((t) => t.id === session.active));
  } else {
    showEmpty();
    desktopEvent('ready');
  }
  sessionReady = !creating;
  if (!session) scheduleSession();
}
async function reloadStudio() {
  if (!sessionReady || changingProject) return;
  if (
    tabs.some((t) => t.api?.unfinishedEdit()) &&
    !(await ask(
      'Перезагрузить ' + brandName() + '?',
      'Незавершённые изменения в редакторе будут потеряны.',
      'Перезагрузить'
    ))
  )
    return;
  try {
    await saveSession();
    location.reload();
  } catch (e) {
    notify('Не удалось сохранить вкладки. ' + e.message);
  }
}
function studioShortcut(event) {
  const ctrl = event.ctrlKey || event.metaKey;
  if (deciding) {
    if (event.key === 'F5' || (ctrl && ['KeyW', 'KeyT', 'KeyR', 'KeyS', 'Tab'].includes(event.code)))
      event.preventDefault();
    return;
  }
  if (ctrl && !event.altKey && !event.isComposing) {
    const close = event.code === 'KeyW' && !event.shiftKey;
    if (close || event.code === 'KeyT' || event.code === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || changingProject) return;
      if (event.code === 'KeyT') {
        if (event.shiftKey) reopenTab();
        else newTab();
      } else if (close) {
        if (current) closeTab(current);
      } else if (tabs.length > 1) {
        const index = (tabs.indexOf(current) + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length;
        choose(tabs[index]);
      }
      return;
    }
  }
  if (event.key !== 'F5' && !((event.ctrlKey || event.metaKey) && event.code === 'KeyR')) return;
  if (!sessionReady && !tabs.length) return;
  event.preventDefault();
  if (!event.repeat) reloadStudio();
}
window.addEventListener('keydown', studioShortcut, true);
function desktopEvent(name) {
  if (!desktop) return;
  return fetch('/desktop/' + name, { method: 'POST', headers: { 'X-Session': 'TOKEN_HERE' } }).catch(() =>
    notify('Нет связи с процессом ' + brandName() + '.')
  );
}
window.closeGenesect = async () => {
  if (deciding) return;
  if (changingProject) {
    notify('Дождитесь переключения проекта.');
    return;
  }
  if (
    tabs.some((t) => t.api?.unfinishedEdit()) &&
    !(await ask(
      'Закрыть ' + brandName() + '?',
      'Обработка файла или редактирование ещё не завершены. Эти изменения будут потеряны.',
      'Закрыть'
    ))
  )
    return;
  try {
    await saveSession();
    await panelWrite;
    await Promise.all(tabs.map((t) => t.api?.layoutSaved()));
  } catch (e) {
    if (!(await ask('Закрыть без сохранения?', 'Не удалось сохранить вкладки. ' + e.message, 'Закрыть')))
      return;
  }
  const limit = Date.now() + 1500;
  while ((writingPrefs || Object.keys(changedPrefs).length) && Date.now() < limit)
    await new Promise((resolve) => setTimeout(resolve, 20));
  desktopEvent('close');
};
async function changeProject(source, request, action) {
  if (changingProject || current !== source || tabs.some((t) => t.page && !t.api?.canChangeProject())) {
    throw Error('Дождитесь загрузки вкладок и завершения отправки данных.');
  }
  changingProject = true;
  document.querySelector('header').inert = true;
  document.querySelector('nav').inert = true;
  try {
    await saveSession();
    await Promise.all(tabs.map((t) => t.api?.layoutSaved()));
    const record = await request();
    if (action !== 'save') {
      await openSession(record, { creating: action === 'new' });
    } else {
      const changed = activeProject?.id !== record.id;
      if (changed) {
        closedTabs.length = 0;
        if (record.form.engine?.checkpoint) remember(engineKey(record.id), record.form.engine);
      }
      setProject(record);
      for (const t of tabs) {
        if (changed) {
          t.id = crypto.randomUUID();
          if (t.page) t.page.name = t.id;
        }
        t.transient = false;
        t.api?.saved(record);
      }
      sessionReady = true;
      await saveSession();
    }
  } finally {
    changingProject = false;
    document.querySelector('header').inert = false;
    document.querySelector('nav').inert = false;
    scheduleSession();
  }
}
function choose(tab) {
  if (current?.api?.overlayOpen()) return;
  tabMenu.hidePopover();
  if (current && current !== tab) current.api?.deactivate();
  current = tab;
  if (!tab.page) mountEditor(tab, tab.creating);
  for (const t of tabs) {
    if (t.page) t.page.hidden = t !== tab;
    t.node.classList.toggle('active', t === tab);
  }
  tab.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  tab.api?.activate();
  scheduleSession();
}
// Numbers describe the open tabs in visual order. Queue ownership uses the stable tab id.
function renumberTabs() {
  const names = ['Рандомайзер', 'Генерация', 'Тест LoRA', 'Видео', 'Редактор'];
  const counts = new Map();
  for (const t of tabs) {
    const number = (counts.get(t.mode) || 0) + 1;
    counts.set(t.mode, number);
    t.autoTitle = names[t.mode] + ' ' + number;
    t.title = t.customTitle || t.autoTitle;
    const open = t.node.firstChild;
    open.lastChild.textContent = t.title;
    if (t.page) t.page.title = t.title;
    open.title =
      t.title +
      (t.pinned ? ' · Закреплена' : '') +
      '\nДвойной щелчок — переименовать. Правая кнопка — меню вкладки.';
  }
}
const tabMenu = $('tabMenu');
tabMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'closed') {
    for (const button of tabMenu.children) button.onclick = null;
  }
});
function renderTabButton(t) {
  const button = t.node.lastChild;
  t.node.classList.toggle('pinned', t.pinned);
  button.replaceChildren(icon(t.pinned ? 'pin' : 'close'));
  if (t.pinned) {
    button.title = 'Вкладка закреплена · Открыть меню';
    button.removeAttribute('aria-keyshortcuts');
    button.setAttribute('aria-controls', 'tabMenu');
  } else {
    button.title = 'Закрыть вкладку (Ctrl+W) · Восстановить (Ctrl+Shift+T)';
    button.setAttribute('aria-keyshortcuts', 'Control+W');
    button.removeAttribute('aria-controls');
  }
  button.setAttribute('aria-label', t.pinned ? 'Закреплённая вкладка · Открыть меню' : 'Закрыть вкладку');
}
function setTabTitle(t, title) {
  t.customTitle = title;
  renumberTabs();
  autosave();
}
async function renameTab(t) {
  if (changingProject || deciding || t.transient || !sessionReady) return;
  const title = await ask('Переименовать вкладку', '', 'Сохранить', 'edit', t.title);
  if (title && title !== t.title && tabs.includes(t)) setTabTitle(t, title);
}
function showTabMenu(t) {
  if (changingProject || deciding || t.transient || !sessionReady) return;
  const pin = $('toggleTabPin'),
    reset = $('resetTabTitle');
  pin.lastElementChild.textContent = t.pinned ? 'Открепить вкладку' : 'Закрепить вкладку';
  reset.hidden = !t.customTitle;
  pin.onclick = () => {
    tabMenu.hidePopover();
    t.pinned = !t.pinned;
    renderTabButton(t);
    renumberTabs();
    autosave();
  };
  $('renameTab').onclick = () => {
    tabMenu.hidePopover();
    renameTab(t);
  };
  reset.onclick = () => {
    tabMenu.hidePopover();
    setTabTitle(t, '');
  };
  const rect = t.node.getBoundingClientRect();
  if (!tabMenu.matches(':popover-open')) tabMenu.showPopover();
  tabMenu.style.left = Math.max(6, Math.min(rect.left, innerWidth - tabMenu.offsetWidth - 6)) + 'px';
  tabMenu.style.top = rect.bottom + 4 + 'px';
  pin.focus({ preventScroll: true });
}
function releasePreview(t) {
  if (!t.id) return;
  fetch('/studio/release', {
    method: 'POST',
    headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
    body: JSON.stringify({ tab_id: t.id }),
  }).catch(() => {});
}
async function closeTab(t) {
  if (changingProject || current?.api?.overlayOpen()) return;
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t.pinned) {
    notify('Вкладка закреплена. Нажмите на булавку и выберите «Открепить вкладку».');
    return;
  }
  if (t.creating && !sessionReady) {
    openSession(null).catch((e) => notify(e.message));
    return;
  }
  t.page?.contentDocument?.activeElement?.closest('.promptTagInput')?.blur();
  if (
    tabDirty(t) &&
    !(await ask(
      'Закрыть вкладку «' + t.title + '»?',
      'Во вкладке есть несохранённые изменения. Задачи в очереди продолжат работу.',
      'Закрыть вкладку'
    ))
  )
    return;
  if (changingProject || tabs[i] !== t || t.pinned) return;
  tabMenu.hidePopover();
  if (!t.transient) {
    closedTabs.push({ ...structuredClone(tabState(t)), index: i });
    if (closedTabs.length > 20) closedTabs.shift();
  }
  if (t === current) t.api?.deactivate();
  releasePreview(t);
  tabs.splice(i, 1);
  t.node.remove();
  t.page?.remove();
  scheduleSession();
  renumberTabs();
  if (t !== current) return;
  current = null;
  if (tabs.length) {
    choose(tabs[Math.min(i, tabs.length - 1)]);
    return;
  }
  showEmpty();
}
function reopenTab() {
  if (!sessionReady || current?.api?.overlayOpen()) return;
  if (!closedTabs.length) {
    notify('Нет закрытых вкладок для восстановления.');
    return;
  }
  newTab(closedTabs.pop());
}
function showEmpty() {
  document.body.removeAttribute('data-overlay');
  for (const b of document.querySelectorAll('nav [aria-pressed=true]'))
    b.setAttribute('aria-pressed', 'false');
  $('emptyWorkspace').hidden = false;
  $('emptyAdd').focus({ preventScroll: true });
  pollEmptyQueue();
}
function mountEditor(t, creating = false) {
  const page = document.createElement('iframe');
  // Prevent typing into the default form before the saved draft has been applied.
  page.inert = true;
  t.api = null;
  t.page = page;
  t.creating = creating;
  page.title = t.title || 'Редактор';
  page.name = t.id;
  page.src = '/workspace';
  page.hidden = current !== t;
  $('pages').append(page);
}
function newTab({
  action,
  mode,
  first = false,
  id = crypto.randomUUID(),
  draft,
  pinned = false,
  customTitle = '',
  restore = false,
  creating = false,
  index = tabs.length,
} = {}) {
  if (current?.api?.overlayOpen() || (current?.creating && !sessionReady)) return;
  $('emptyWorkspace').hidden = true;
  clearTimeout(emptyQueueTimer);
  const node = document.createElement('div');
  const initial = Number(mode ?? readPref('mode', 0));
  const t = {
    node,
    first,
    action,
    id,
    draft,
    creating,
    pinned: pinned === true,
    customTitle: typeof customTitle === 'string' ? customTitle.trim() : '',
    transient: action === 'projects' && !tabs.length,
    mode: modes.has(initial) ? initial : 0,
  };
  node.className = 'tab';
  const open = document.createElement('button'),
    close = document.createElement('button');
  open.append(icon(modes.get(t.mode).dataset.icon), document.createElement('span'));
  open.onclick = () => choose(t);
  open.ondblclick = () => renameTab(t);
  close.onclick = () => (t.pinned ? showTabMenu(t) : closeTab(t));
  node.oncontextmenu = (e) => {
    e.preventDefault();
    showTabMenu(t);
  };
  node.onmousedown = (e) => {
    if (e.button === 1) e.preventDefault();
  };
  node.onauxclick = (e) => {
    if (e.button === 1) {
      e.preventDefault();
      closeTab(t);
    }
  };
  node.append(open, close);
  renderTabButton(t);
  $('tabs').insertBefore(node, tabs[index]?.node ?? null);
  // Only materialize a restored editor when the user selects it.
  tabs.splice(index, 0, t);
  renumberTabs();
  if (!restore) choose(t);
}
$('emptyAdd').onclick = $('add').onclick = () => newTab();
function brandName() {
  return document.documentElement.dataset.theme === 'light' ? 'Manaphy' : 'Genesect';
}
function brandIcon() {
  return document.documentElement.dataset.theme === 'light' ? '/manaphy.svg' : '/icon.svg';
}
function updateWindowTitle() {
  document.title = activeProject ? activeProject.name + ' · ' + brandName() : brandName();
}
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  updateWindowTitle();
  const logo = $('logo').querySelector('img');
  logo.src = document.querySelector('link[rel="icon"]').href = brandIcon();
  logo.alt =
    $('brand').querySelector('span').textContent =
    document.querySelector('.resourceLegend>div').textContent =
      brandName();
  $('theme').firstElementChild.replaceWith(icon(theme === 'dark' ? 'sun' : 'moon'));
  $('theme').lastElementChild.textContent = $('theme').title =
    theme === 'dark' ? 'Светлая тема' : 'Тёмная тема';
  for (const t of tabs) t.api?.theme(theme);
}
async function toggleEmptyTheme() {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(theme);
  $('theme').disabled = true;
  try {
    const response = await fetch('/theme', {
      method: 'POST',
      headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme }),
    });
    if (!response.ok) throw Error();
  } catch {
    notify('Не удалось сохранить тему. Она действует до перезагрузки.');
  } finally {
    $('theme').disabled = false;
  }
}
function connect(frame, api) {
  const t = tabs.find((x) => x.page?.contentWindow === frame);
  t.api = api;
  bindModelDrop(frame);
  frame.addEventListener('keydown', studioShortcut, true);
  frame.addEventListener('pointerdown', () => tabMenu.hidePopover(), true);
  return {
    first: t.first,
    get id() {
      return t.id;
    },
    draft: t.draft,
    notify,
    icon,
    setTheme,
    active: () => current === t && t.api === api,
    modelsChanged(target) {
      for (const tab of tabs) tab.api?.modelsChanged(target);
    },
    changed: scheduleSession,
    blockHeights,
    saveSession,
    async ask(...args) {
      const answer = await ask(...args);
      // The browser may leave focus on the shell when the invoking button was disabled.
      if (!deciding && current === t && document.activeElement === document.body) frame.focus();
      return answer;
    },
    createGeneration(draft) {
      if (current !== t || changingProject) return;
      newTab({ mode: 1, draft });
    },
    closeTransient() {
      if (t.transient && !changingProject && tabs.includes(t)) closeTab(t);
    },
    cancelNew() {
      if (t.creating && !sessionReady && !changingProject && tabs.includes(t)) {
        openSession(null).catch((e) => notify(e.message));
      }
    },
    get title() {
      return t.title;
    },
    loaded: () => {
      if (t.api !== api || !tabs.includes(t)) return;
      t.page.inert = false;
      scheduleSession();
      const action = t.action;
      t.action = null;
      if (current !== t) return;
      desktopEvent('ready');
      if (action) api.action(action);
    },
    initialMode: t.mode,
    creating: t.creating,
    hasDrafts,
    panelWidths,
    saveWidth,
    get projectId() {
      return activeProject?.id || '';
    },
    get preferredEngine() {
      return readPref(engineKey(activeProject?.id));
    },
    rememberEngine(engine) {
      if (tabs.includes(t) && engine.checkpoint) remember(engineKey(activeProject?.id), engine);
    },
    get willQueue() {
      return willQueue;
    },
    get queueHeld() {
      return queueHeld;
    },
    get project() {
      return structuredClone(activeProject);
    },
    usesAvatar: (digest) => tabs.some((tab) => usesAvatar(tab, digest)),
    setDexFilters(kind, settings) {
      if (t.api !== api || current !== t) return;
      remember('dex.' + kind, settings);
      for (const tab of tabs) if (tab !== t) tab.api?.dexFiltersChanged(kind, settings);
    },
    cardDeleted: (kind, id) => {
      for (const tab of tabs) tab.api?.cardDeleted(kind, id);
    },
    changeProject: (request, action) => changeProject(t, request, action),
    update(data) {
      if (t.api !== api) return;
      if (t.mode !== data.mode) {
        t.mode = data.mode;
        t.node.firstChild.firstChild.replaceWith(icon(modes.get(t.mode).dataset.icon));
        renumberTabs();
        scheduleSession();
      }
      if (current !== t) return;
      const overlay = api.overlayOpen();
      if (document.body.hasAttribute('data-overlay') !== overlay) {
        document.body.toggleAttribute('data-overlay', overlay);
        if (overlay) $('queue').hidePopover();
        else t.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      document.querySelector('[data-action="dexOpen"]').setAttribute('aria-pressed', String(data.dex));
      document
        .querySelector('[data-action="modelCatalogOpen"]')
        .setAttribute('aria-pressed', String(data.hub));
      document
        .querySelector('[data-action="libraryOpen"]')
        .setAttribute('aria-pressed', String(data.library));
      document.querySelector('[data-action="taggerOpen"]').setAttribute('aria-pressed', String(data.tagger));
      modes.forEach((b, i) =>
        b.setAttribute(
          'aria-pressed',
          String(!data.library && !data.dex && !data.tagger && !data.hub && i === t.mode)
        )
      );
      $('status').className = data.status;
      $('status').title = data.message;
      const label =
        data.status === 'ok'
          ? 'ComfyUI подключён'
          : data.status === 'error'
            ? 'Нет связи с ComfyUI'
            : 'Подключение…';
      if ($('status').firstChild.textContent !== label) $('status').firstChild.textContent = label;
      if (data.snapshot) updateQueue(data.snapshot);
    },
  };
}
async function command(action, data) {
  try {
    const response = await fetch('/queue/' + action, {
      method: 'POST',
      headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const snapshot = await response.json();
    if (!response.ok) throw Error(snapshot.message);
    if (current) current.api?.sync(snapshot);
    else {
      ++emptyQueueVersion;
      updateQueue(snapshot);
      scheduleEmptyQueue();
    }
  } catch (e) {
    $('qError').textContent = e.message;
  }
}
function updateQueue(s) {
  const q = s.queue;
  if (!q) return;
  const active = q.current;
  const jobs = [...(active ? [active] : []), ...q.waiting];
  const count = jobs.length;
  willQueue = count > 0;
  queueHeld = q.hold;
  $('queueCount').textContent = count;
  const key = JSON.stringify([q, s.generation.done, s.meta.done, s.meta.live?.done]);
  if (lastQueue === key) return;
  lastQueue = key;
  $('qError').textContent = q.error;
  $('jobs').replaceChildren();
  for (const job of jobs) {
    const running = job === active;
    const item = document.createElement('div'),
      line = document.createElement('div');
    item.className = 'job' + (running ? ' running' : '');
    line.className = 'line';
    const name = document.createElement('b');
    name.textContent = job.name;
    const tools = document.createElement('div');
    line.append(name, tools);
    const desc = document.createElement('small');
    const label = {
      generation: 'Рандомайзер',
      manual: 'Обычная генерация',
      upscale: 'Upscale',
      lab: 'Тест LoRA',
      video: 'Видео',
    }[job.kind];
    const n = job.kind === 'generation' ? s.generation.done : s.meta.done;
    desc.textContent =
      label +
      ' · ' +
      (running
        ? (q.cancelling ? 'Отменяю серию…' : q.paused ? 'На паузе' : 'В работе') +
          ' · ' +
          n +
          ' / ' +
          job.total
        : 'Ожидает · ' + job.total);
    function action(text, code) {
      const b = document.createElement('button');
      b.textContent = text;
      if (code === 'cancel') b.className = 'cancelSeries';
      b.onclick = async () => {
        if (
          code === 'cancel' &&
          !(await ask(
            'Отменить серию «' + job.name + '»?',
            'Готовые кадры сохранятся. Продолжить серию будет нельзя.',
            'Отменить серию'
          ))
        )
          return;
        if (code === 'remove' && !(await ask('Убрать задание из очереди?', job.name, 'Убрать', 'trash')))
          return;
        command(code, { id: job.id });
      };
      tools.append(b);
    }
    if (!running) action('Убрать', 'remove');
    if (running && !q.cancelling && job.kind !== 'video') {
      if (q.paused) action('Продолжить', 'resume');
      action('Отменить серию', 'cancel');
    }
    item.append(line, desc);
    if (running) {
      const progress = document.createElement('progress'),
        live = s.meta.live;
      progress.max = job.total;
      progress.value = n + (live?.total && !q.paused ? live.done / live.total : 0);
      progress.setAttribute('aria-label', job.name);
      item.append(progress);
    }
    $('jobs').append(item);
  }
  $('hold').textContent = q.hold
    ? 'Возобновить очередь'
    : count
      ? 'Пауза после серии'
      : 'Приостановить очередь';
  $('hold').onclick = () => command('hold', { hold: !q.hold });
}
// With no editor mounted, the shell keeps the shared queue live.
let emptyQueueTimer,
  emptyQueueVersion = 0;
function scheduleEmptyQueue() {
  clearTimeout(emptyQueueTimer);
  if (!current && (willQueue || $('queue').matches(':popover-open')))
    emptyQueueTimer = setTimeout(pollEmptyQueue, 1500);
}
async function pollEmptyQueue() {
  const version = ++emptyQueueVersion;
  try {
    const response = await fetch('/task', {
      method: 'POST',
      headers: { 'X-Session': 'TOKEN_HERE', 'Content-Type': 'application/json' },
      body: '{}',
    });
    const snapshot = await response.json();
    if (!response.ok) throw Error(snapshot.message);
    if (!current && version === emptyQueueVersion) updateQueue(snapshot);
  } catch (e) {
    if (!current && version === emptyQueueVersion) $('qError').textContent = e.message;
  } finally {
    if (version === emptyQueueVersion) scheduleEmptyQueue();
  }
}
$('queue').addEventListener('toggle', () => {
  if (!$('queue').matches(':popover-open')) return;
  if (current) current.api?.poll();
  else pollEmptyQueue();
});
// One updater across all tabs. Only an explicit install request can trigger a restart.
const updatesDialog = $('updatesDialog');
let settingsUpdates = null;
let updateState = null,
  updateTimer = 0,
  updateRequest = 0,
  restartRequested = false,
  announceRelease = false;
function openUpdates() {
  if (!updatesDialog.open) updatesDialog.showModal();
  updateAction('status');
}
$('updateVersion').onclick = openUpdates;
$('upClose').onclick = $('upLater').onclick = () => updatesDialog.close();
updatesDialog.onclose = () => {
  if (restartRequested === updatesDialog) restartRequested = false;
  announceRelease = false;
};
function bindUpdateControls(view) {
  const find = (id) => view.querySelector('#' + id);
  find('upCheck').onclick = () => updateAction('check');
  find('upChannel').onchange = find('upAuto').onchange = async (e) => {
    const changedChannel = e.target === find('upChannel');
    const result = await updateAction('settings', {
      channel: find('upChannel').value,
      auto: find('upAuto').checked,
    });
    if (result?.enabled && changedChannel) updateAction('check');
  };
  find('upInstall').onclick = () => {
    restartRequested = view;
    updateAction(updateState.phase === 'ready' ? 'status' : 'download');
  };
}
bindUpdateControls(updatesDialog);
function showSettingsUpdates(panel, visible) {
  if (!visible) {
    if (restartRequested === panel) restartRequested = false;
    if (settingsUpdates === panel) settingsUpdates = null;
    return;
  }
  if (!panel.firstElementChild) {
    panel.append($('updateControls').cloneNode(true));
    panel.querySelector('#upLater').hidden = true;
    bindUpdateControls(panel);
  }
  settingsUpdates = panel;
  if (updateState) renderUpdateControls(panel, updateState);
  updateAction('status');
}
function updateError(text) {
  for (const view of [updatesDialog, settingsUpdates]) {
    if (!view) continue;
    view.querySelector('#upStatus').textContent = text;
    view.querySelector('#upSymbol').replaceChildren(icon('warning'));
    view.querySelector('#upInfo').dataset.phase = 'error';
  }
}

// Release notes are plain text. Only generate known elements, never parse feed HTML.
function noteText(parent, text) {
  for (const part of text.split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60|«[^»\n]+»)/g)) {
    if (!part) continue;
    const bold = part.startsWith('**') && part.endsWith('**') && part.length > 4;
    const code = part.startsWith('\x60') && part.endsWith('\x60') && part.length > 2;
    if (bold || code || (part.startsWith('«') && part.endsWith('»'))) {
      const el = document.createElement(code ? 'code' : 'strong');
      el.textContent = bold ? part.slice(2, -2) : code ? part.slice(1, -1) : part;
      parent.append(el);
    } else parent.append(part);
  }
}
function noteIcon(title) {
  if (/памят|производительн|скорост/i.test(title)) return 'activity';
  if (/модел|хаб|lora/i.test(title)) return 'hub';
  if (/интерфейс|редактор/i.test(title)) return 'panel';
  if (/исправ/i.test(title)) return 'check';
  if (/промпт|стил/i.test(title)) return 'edit';
  if (/завершен/i.test(title)) return 'clock';
  return 'sparkles';
}
function formatNotes(container, notes) {
  const fragment = document.createDocumentFragment();
  let list, paragraph;
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = line.match(/^#{1,4}\s+(.+)/);
    const item = line.match(/^[-*•]\s+(.+)/);
    if (!item) list = null;
    if (!line || heading || item) paragraph = null;
    if (heading) {
      const title = document.createElement('h3');
      const label = document.createElement('span');
      noteText(label, heading[1]);
      title.append(icon(noteIcon(heading[1])), label);
      fragment.append(title);
    } else if (item) {
      if (!list) fragment.append((list = document.createElement('ul')));
      const li = document.createElement('li');
      noteText(li, item[1]);
      list.append(li);
    } else if (line) {
      if (paragraph) paragraph.append('\n');
      else fragment.append((paragraph = document.createElement('p')));
      noteText(paragraph, line);
    }
  }
  container.replaceChildren(fragment);
}
const noteViews = new WeakMap();
function renderReleaseNotes(view, s) {
  const current = s.latest || s.version;
  const entry = s.history.find((item) => item.version === current);
  const notes = s.notes || entry?.notes || '';
  // Keep the open versions, scroll position and selection during download polling.
  const key = JSON.stringify([s.latest, current, notes, s.history]);
  if (noteViews.get(view) === key) return;
  noteViews.set(view, key);
  const main = view.querySelector('#upNotes');
  formatNotes(main, notes);
  if (notes && !s.latest) {
    const title = document.createElement('h3');
    title.append(icon('sparkles'), 'Что нового в ' + current);
    main.prepend(title);
  }
  const history = view.querySelector('#upHistory');
  const versions = history.querySelector('div');
  versions.replaceChildren();
  for (const item of s.history) {
    if (item.version === current && notes) continue;
    const row = document.createElement('details');
    const summary = document.createElement('summary');
    const date = document.createElement('time');
    const day = new Date(item.date + 'T00:00:00');
    date.textContent = Number.isNaN(day.getTime())
      ? item.date
      : day.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
    const text = document.createElement('article');
    text.className = 'releaseNotes';
    summary.append('v' + item.version, date);
    row.append(summary, text);
    row.ontoggle = () => {
      if (row.open && !text.childNodes.length) formatNotes(text, item.notes);
    };
    versions.append(row);
  }
  history.hidden = !versions.childElementCount;
  view.querySelector('.upScroll').scrollTop = 0;
}
function updateDisplay(s) {
  const badge = $('updateVersion'),
    current = 'v' + s.version;
  badge.textContent = current;
  badge.title = 'Обновления · ' + current + (s.latest ? ' → v' + s.latest : '');
  badge.classList.toggle('available', !!s.latest);
  renderUpdateControls(updatesDialog, s);
  if (settingsUpdates) renderUpdateControls(settingsUpdates, s);
}
function renderUpdateControls(view, s) {
  const $ = (id) => view.querySelector('#' + id);
  const ready = s.phase === 'ready',
    working = ['checking', 'downloading', 'restarting'].includes(s.phase);
  const inProgress = working || ready;
  $('upCurrent').textContent = brandName() + ' v' + s.version;
  $('upAuto').checked = s.auto;
  $('upChannel').value = s.channel;
  $('upAuto').disabled = $('upChannel').disabled = inProgress || !s.enabled;
  $('upCheck').disabled = inProgress || !s.enabled;
  $('upStatus').textContent = !s.enabled
    ? 'Проверка отключена в тестовом запуске.'
    : ready && restartRequested && s.busy
      ? 'Установка начнётся после завершения задач.'
      : s.message || 'Обновления ещё не проверялись.';
  const phase = !s.enabled ? 'disabled' : s.phase;
  $('upInfo').dataset.phase = phase;
  const symbol = {
    error: 'warning',
    available: 'download',
    downloading: 'download',
    checking: 'again',
    ready: 'check',
  }[phase];
  $('upSymbol').replaceChildren(icon(symbol || (s.last && phase === 'idle' ? 'ok' : 'info')));
  renderReleaseNotes(view, s);
  const mb = (n) => (n / 1048576).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
  $('upSize').textContent = s.total
    ? (s.phase === 'downloading' ? mb(s.done) + ' из ' : '') + mb(s.total)
    : s.last
      ? 'Последняя проверка · ' + new Date(s.last * 1000).toLocaleString('ru-RU')
      : '';
  $('upProgress').hidden = s.phase !== 'downloading';
  $('upProgress').max = s.total || 1;
  $('upProgress').value = s.done;
  $('upInstall').hidden = !(s.phase === 'available' || (ready && !restartRequested));
  $('upInstall').textContent = ready
    ? 'Перезапустить'
    : s.busy
      ? 'Обновить после завершения задач'
      : 'Обновить и перезапустить';
  $('upLater').textContent = s.latest ? 'Позже' : 'Закрыть';
}
async function restartForUpdate() {
  if (changingProject || deciding || !sessionReady || tabs.some((t) => t.api?.unfinishedEdit())) {
    restartRequested = false;
    updateDisplay(updateState);
    updateError('Завершите редактирование перед перезапуском.');
    return;
  }
  const owner = restartRequested,
    install = owner.querySelector('#upInstall');
  install.disabled = true;
  try {
    await saveSession();
    await panelWrite;
    await Promise.all(tabs.map((t) => t.api?.layoutSaved()));
    await flushPrefs();
    for (let n = 0; n < 100 && (writingPrefs || Object.keys(changedPrefs).length); n++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    if (writingPrefs || Object.keys(changedPrefs).length) throw Error('Не удалось сохранить настройки.');
    if (restartRequested === owner && owner.closest('dialog')?.open) await updateAction('restart');
  } catch (e) {
    restartRequested = false;
    updateDisplay(updateState);
    updateError(e.message);
  } finally {
    install.disabled = false;
  }
}
async function updateAction(action, data = {}) {
  const id = ++updateRequest;
  clearTimeout(updateTimer);
  try {
    const s = await projectRequest('updates/' + action, data);
    if (id !== updateRequest) return;
    updateState = s;
    if (s.phase === 'available') restartRequested = false;
    updateDisplay(s);
    if (announceRelease && s.phase !== 'checking') {
      announceRelease = false;
      if (s.phase === 'available' && !settingsUpdates && !updatesDialog.open && !deciding)
        updatesDialog.showModal();
    }
    if (s.phase === 'ready' && restartRequested && !s.busy) await restartForUpdate();
    else if (['checking', 'downloading'].includes(s.phase) || (s.phase === 'ready' && restartRequested))
      updateTimer = setTimeout(() => updateAction('status'), 800);
    return s;
  } catch (e) {
    if (id !== updateRequest) return;
    restartRequested = false;
    if (updateState) updateDisplay(updateState);
    updateError(e.message);
  }
}
async function startUpdates() {
  const state = await updateAction('status');
  if (state?.rollback) {
    if (!updatesDialog.open) updatesDialog.showModal();
  } else if (state?.enabled && state.auto) {
    announceRelease = true;
    updateAction('check');
  }
}
async function startup() {
  $('add').disabled = $('projectSwitch').disabled = true;
  const nav = document.querySelector('nav');
  nav.inert = true;
  // A failed load is not an empty project. Never start an editor without persistence.
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await projectRequest('project/current');
      await openSession(data.project, { startup: true });
      break;
    } catch (e) {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
        continue;
      }
      $('emptyTitle').textContent = 'Не удалось загрузить вкладки. ' + e.message;
      $('emptyAdd').textContent = 'Повторить загрузку';
      $('emptyAdd').onclick = () => location.reload();
      $('emptyWorkspace').hidden = false;
      return;
    }
  }
  nav.inert = false;
  $('add').disabled = $('projectSwitch').disabled = false;
  if (desktop) startUpdates();
}
setTheme(document.documentElement.dataset.theme);
startup();
