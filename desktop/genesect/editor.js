import { createApi } from './editor/api.js';
import { mountCards } from './cards.js';
import { mountWorkspace } from './workspace.js';
import { mountAnimadex } from './animadex.js';
import { mountTagger } from './tagger.js';
import { mountAssistant } from './assistant.js';
import { mountPromptTags, splitPromptTags } from './prompt-tags.js';
import { mountModelCatalog } from './model-catalog.js';
import { mountMobileShare } from './mobile-share.js';
import { mountLayout } from './editor/layout.js';
import { mountHints } from './editor/hints.js';
import { mountSizes } from './editor/sizes.js';
import { mountScenes } from './editor/scenes.js';
import { mountGallery } from './editor/gallery.js';
import { mountControls } from './editor/controls.js';
import { mountReferences } from './editor/references.js';
import { mountLab } from './editor/lab.js';
import { mountRetouch } from './editor/retouch.js';
import { mountVideo } from './editor/video.js';
import { $ } from './editor/dom.js';
const config = JSON.parse(document.getElementById('editorConfig').textContent);
const { token } = config;
const api = createApi(token);
function syncShell(...args) {
  return workspace.syncShell(...args);
}
function restoreField(...args) {
  return workspace.restoreField(...args);
}
function followGeneration(...args) {
  return workspace.followGeneration(...args);
}
function saveControlPref(...args) {
  return workspace.saveControlPref(...args);
}
function rememberControlSettings(...args) {
  return workspace.rememberControlSettings(...args);
}

function updateThemeTitle() {
  const brand = parent.document.querySelector('#logo img');
  document.title = document.querySelector('#topBar .brand span').textContent = brand.alt;
  document.querySelector('#stageEmpty img').src = brand.getAttribute('src');
  const title =
    document.documentElement.dataset.theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему';
  $('themeSwitch').title = title;
  $('themeSwitch').setAttribute('aria-label', title);
}
$('themeSwitch').onclick = async () => {
  const theme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  host.setTheme(theme);
  $('themeSwitch').disabled = true;
  $('themeNote').hidden = true;
  try {
    await call('theme', { theme });
  } catch {
    $('themeNote').textContent = 'Не удалось сохранить тему. Она действует до перезагрузки.';
    $('themeNote').hidden = false;
  } finally {
    $('themeSwitch').disabled = false;
  }
};
document.addEventListener(
  'invalid',
  (e) => {
    const panel = e.target.closest('details');
    if (panel) panel.open = true;
  },
  true
);

let state = {},
  pending = false,
  timer,
  version = 0;
const layoutUI = mountLayout({
  call,
  get host() {
    return host;
  },
  heights: config.heights,
});
const { foldRenderers, prepareBlock, resizeBlock, savedHeights, heightRenderers } = layoutUI;
const editorIds = ['template', 'negative'];
function measure(id) {
  const box = $(id),
    stats = $(id + 'Stats'),
    n = Array.from(box.value).length;
  const lines = box.value.split('\n').length;
  stats.textContent = lines.toLocaleString('ru') + ' стр.  ·  ' + n.toLocaleString('ru') + ' / 16 000';
  stats.classList.toggle('over', n > 16000);
}
for (const id of editorIds) measure(id);
const fields = [...editorIds, 'count', 'w', 'h', 'steps', 'guidance', 'seed'];
const hiresFields = ['scale', 'denoise', 'refine', 'upscaler'];
$('batchMode').replaceChildren(...Array.from($('plainMode').options, (option) => option.cloneNode(true)));
let limits = {};
const {
  pixelSide,
  refresh,
  restoreFormats,
  formatData,
  formatRows,
  renderSize,
  updateProcessing,
  defaultFormats,
  describeSize,
} = mountSizes({ currentLimits: () => limits });
function values(ids) {
  return Object.fromEntries(ids.map((id) => [id, $(id).value]));
}
const globalLoras = $('globalLoras');
const hiresLoras = $('hiresLoras'),
  upscaleLoras = $('upscaleLoras');
const rtLoras = $('rtLoras');
const plainLoras = $('plainLoras'),
  plainHiresLoras = $('plainHiresLoras'),
  labHiresLoras = $('labHiresLoras');
const styleOptions = $('styleOptions');
const plainPanel = (row) =>
  row === styleOptions ||
  row === rtLoras ||
  row === plainLoras ||
  row === plainHiresLoras ||
  row === labHiresLoras ||
  row.classList.contains('labVariant');
const isHiresPanel = (row) =>
  row === hiresLoras || row === upscaleLoras || row === plainHiresLoras || row === labHiresLoras;
const loraPanels = () => [
  globalLoras,
  hiresLoras,
  upscaleLoras,
  rtLoras,
  plainLoras,
  plainHiresLoras,
  labHiresLoras,
  ...sceneRows(),
  ...$('sceneDraft').children,
  ...$('labRows').children,
];
const randomizeLoras = $('randomizeLoras');
let catalog = null,
  loadingLoras = false;
function loraCaption(entries) {
  return entries.length ? 'LoRA · ' + entries.map((l) => l.id + ' × ' + l.weight).join(' · ') : 'Без LoRA';
}
function readLoras(row) {
  return Array.from(row.querySelectorAll('.loraEntry'), (el) => {
    const trigger = el.querySelector('.loraTrigger').value.trim();
    const chance = el.querySelector('.loraChance')?.value.trim();
    return {
      id: el.dataset.id,
      weight: el.querySelector('.loraWeight').value.trim(),
      ...(trigger ? { trigger } : {}),
      ...(row === globalLoras && (randomizeLoras.checked || chance !== '50') ? { chance } : {}),
    };
  });
}
function updateChances() {
  const on = randomizeLoras.checked;
  $('chanceHint').textContent = on
    ? 'Шанс от 0 до 100 % для каждой LoRA отдельно, на каждый кадр. Могут выпасть несколько или ни одной. 100 % — всегда, 0 % — никогда.'
    : 'Общие LoRA применяются ко всем кадрам в порядке добавления. При выключенном случайном выборе заданные шансы сохраняются.';
  for (const box of globalLoras.querySelectorAll('.chanceBox')) {
    box.hidden = !on;
    const input = box.querySelector('input');
    input.disabled = !on;
    const value = input.value.trim().replace(',', '.');
    const valid = value !== '' && Number(value) >= 0 && Number(value) <= 100;
    input.setAttribute('aria-invalid', String(on && !valid));
  }
  const summary = $('globalLoraBlock').querySelector('.loraSummary');
  const names = readLoras(globalLoras).map((l) => l.id + (on ? ' (' + (l.chance || '…') + '%)' : ''));
  summary.textContent = (on ? ' · случайный выбор' : '') + (names.length ? ' · ' + names.join(', ') : '');
  summary.title = names.join(', ');
}
function showInherited(row, common) {
  const note = row.querySelector('.loraInheritance');
  note.textContent = common.length
    ? 'Общие LoRA · ' +
      common
        .map((l) => l.id + ' × ' + l.weight + (randomizeLoras.checked ? ' (' + (l.chance || '…') + '%)' : ''))
        .join(', ') +
      (randomizeLoras.checked
        ? '. LoRA, добавленная в сцену, применяется независимо от шанса.'
        : '. Добавьте ту же LoRA в сцену для замены веса.') +
      ' Пустое поле слов сохраняет общие слова.'
    : '';
  for (const el of row.querySelectorAll('.loraEntry')) {
    const inherited = common.find((l) => l.id === el.dataset.id);
    el.querySelector('.loraTrigger').placeholder = inherited?.trigger
      ? 'Общие · ' + inherited.trigger
      : 'Необязательно, через запятую';
  }
}
function refreshInherited() {
  updateChances();
  const common = readLoras(globalLoras);
  for (const row of sceneRows()) showInherited(row, common);
}
// A library style can target another model, independently of the active editor.
let styleCatalog = null,
  styleLoraRev = 0;
async function loadStyleLoras() {
  const version = ++styleLoraRev;
  styleCatalog = { loras: [], loading: true };
  updateLoraPanel(styleOptions);
  try {
    const result = await call('loras', { style_family: $('styleFamily').value });
    if (version === styleLoraRev) styleCatalog = result;
  } catch (e) {
    if (version === styleLoraRev) styleCatalog = { loras: [], error: e.message };
  }
  if (version === styleLoraRev) updateLoraPanel(styleOptions);
}
const panelCatalog = (row) => (row === styleOptions ? styleCatalog : catalog);
function updateLoraPanel(row) {
  const source = panelCatalog(row),
    loading = row === styleOptions ? source?.loading : loadingLoras;
  const panel = row.querySelector('.loraPanel'),
    picker = panel.querySelector('select');
  const entries = panel.querySelectorAll('.loraEntry'),
    used = new Set();
  for (const el of entries) {
    const id = el.dataset.id,
      title = el.querySelector('strong');
    used.add(id);
    const item = source?.loras.find((l) => l.id === id);
    const incompatible = item?.incompatible;
    const label = row === rtLoras && item?.display_name ? item.display_name : id;
    title.title = incompatible || (label !== id ? id : '');
    const missing = source && !loading && !item;
    title.textContent = label + (incompatible ? ' · несовместима' : missing ? ' · нет в списке' : '');
    title.classList.toggle('problem', !!missing || !!incompatible);
  }
  if (row !== globalLoras) {
    const summary =
      row === hiresLoras
        ? $('hiresLoraBlock').querySelector('.loraSummary')
        : panel.querySelector('summary > span:last-child');
    summary.title = [...used].join(', ');
    summary.textContent = used.size ? ' · ' + (row === rtLoras ? used.size : summary.title) : '';
  }
  const items = source?.loras || [];
  const listed = row === styleOptions ? items : items.filter((l) => !l.incompatible);
  const available = listed.filter((l) => !used.has(l.id));
  const full = used.size >= 8;
  picker.disabled = loading || full || !available.length;
  const label = loading
    ? 'Загрузка…'
    : full
      ? 'Выбрано 8 LoRA'
      : available.length
        ? 'Выберите LoRA'
        : listed.length
          ? 'Все доступные LoRA добавлены'
          : 'Нет доступных LoRA';
  picker.replaceChildren(new Option(label, ''));
  for (const l of available) {
    const title = l.display_name && l.display_name !== l.id ? l.display_name + ' (' + l.id + ')' : l.id;
    const option = new Option(
      title + (l.incompatible ? ' · несовместима' : l.source === 'hub' ? ' · загрузка из Hub' : ''),
      l.id
    );
    option.disabled = !!l.incompatible;
    option.title = l.incompatible || '';
    picker.add(option);
  }
  panel.querySelector('.loraRefresh').disabled = loading;
  panel.querySelector('.loraNote').textContent = loading ? '' : source?.error || '';
  if (row === globalLoras) refreshInherited();
  else if (row === hiresLoras) refresh();
  else if (row !== upscaleLoras && !plainPanel(row)) showInherited(row, readLoras(globalLoras));
}
async function loadLoras(force = false) {
  if (loadingLoras && force !== true) return;
  const version = ++lorasRev;
  loadingLoras = true;
  loraPanels().forEach(updateLoraPanel);
  try {
    const engine = engineValues();
    const data = await call('loras', engine);
    if (version === lorasRev) catalog = { ...data, architecture: engine.architecture };
  } catch (e) {
    if (version === lorasRev) catalog = { loras: [], error: e.message };
  } finally {
    if (version === lorasRev) {
      loadingLoras = false;
      loraPanels().forEach(updateLoraPanel);
    }
  }
}
function loraChanged(row) {
  updateLoraPanel(row);
  if (row.classList.contains('labVariant')) {
    labSummary();
    return;
  }
  if (!plainPanel(row) && row !== upscaleLoras) {
    markChanges();
    scheduleValidation();
  }
}
function appendLora(row, { id, weight = 1, trigger = '', chance = 50 }) {
  const el = $('loraTemplate').content.firstElementChild.cloneNode(true);
  el.dataset.id = id;
  const level = el.querySelector('.loraWeight');
  level.value = weight;
  level.setAttribute('aria-label', 'Вес LoRA ' + id);
  if (row.classList.contains('labVariant')) {
    level.inputMode = 'text';
    level.placeholder = '0.4 0.7 1';
    level.parentElement.firstChild.textContent = 'Вес или ряд весов · 0–' + config.loraMax;
    el.querySelector('.loraTrigger').placeholder = 'Только для этого варианта';
  }
  if (row === globalLoras) {
    const percent = el.querySelector('.loraChance');
    percent.value = chance;
    percent.setAttribute('aria-label', 'Шанс LoRA ' + id + ', %');
  } else el.querySelector('.chanceBox').remove();
  const words = el.querySelector('.loraTrigger');
  words.value = trigger;
  words.setAttribute('aria-label', 'Слова активации ' + id);
  const remove = el.querySelector('button');
  remove.setAttribute('aria-label', 'Убрать LoRA ' + id);
  remove.onclick = () => {
    el.remove();
    loraChanged(row);
    row.querySelector('.loraPicker').focus();
  };
  if (row === globalLoras) {
    const move = document.createElement('button');
    move.type = 'button';
    move.className = 'moveHires';
    move.textContent = 'В Upscale';
    move.title = 'Перенести в «LoRA для Upscale» с весом и словами активации';
    move.setAttribute('aria-label', 'Перенести ' + id + ' в Upscale');
    move.onclick = () => {
      const list = readLoras(hiresLoras);
      if (list.some((x) => x.id === id) || list.length >= 8) {
        $('globalLoraError').textContent = list.some((x) => x.id === id)
          ? 'Эта LoRA уже выбрана для Upscale. Уберите её из общих, чтобы применять только при увеличении.'
          : 'Для Upscale уже выбрано 8 LoRA.';
        return;
      }
      const field = appendLora(hiresLoras, { id, weight: level.value, trigger: words.value });
      el.remove();
      updateLoraPanel(globalLoras);
      loraChanged(hiresLoras);
      unfold(field);
      field.focus();
    };
    remove.before(move);
  }
  row.querySelector('.loraList').append(el);
  return level;
}
function initLoras(row, loras) {
  const panel = row.querySelector('.loraPanel');
  if (!panel.querySelector('.loraList')) panel.append($('loraControls').content.cloneNode(true));
  panel.querySelector('.loraList').replaceChildren();
  const picker = panel.querySelector('select');
  if (row === globalLoras) picker.setAttribute('aria-label', 'Доступные общие LoRA');
  if (row === styleOptions) picker.setAttribute('aria-label', 'Доступные LoRA стиля');
  if (row === rtLoras) picker.setAttribute('aria-label', 'Доступные LoRA редактора');
  if (row === plainLoras) picker.setAttribute('aria-label', 'Доступные LoRA первого прохода');
  if (isHiresPanel(row)) picker.setAttribute('aria-label', 'Доступные LoRA для Upscale');
  for (const l of loras) appendLora(row, l);
  const refreshCatalog = row === styleOptions ? loadStyleLoras : loadLoras;
  if (panel.tagName === 'DETAILS')
    panel.ontoggle = () => {
      if (panel.open && !panelCatalog(row)) refreshCatalog();
    };
  panel.querySelector('.loraRefresh').onclick = refreshCatalog;
  picker.onchange = () => {
    const l = panelCatalog(row)?.loras.find((item) => item.id === picker.value);
    if (!l) return;
    const common =
      row === globalLoras || isHiresPanel(row) || plainPanel(row)
        ? null
        : readLoras(globalLoras).find((entry) => entry.id === l.id);
    const level = appendLora(row, { id: l.id, weight: common?.weight ?? l.weight_default ?? 1 });
    loraChanged(row);
    level.select();
  };
  updateLoraPanel(row);
}
const {
  sceneRows,
  promptData,
  restoreDrafts,
  sceneSummary,
  editScene,
  readScene,
  addScene,
  labelScenes,
  editLibraryScene,
  disposeScene,
  groupEnd,
  blockOptions,
} = mountScenes({
  token,
  call,
  markChanges,
  toggleSceneControl,
  validatePrompts,
  initLoras,
  readLoras,
  scheduleValidation,
  globalLoras,
  refreshInherited,
  hiresLoras,
  values,
  editorIds,
  randomizeLoras,
  restoreFormats,
  get promptTags() {
    return promptTags;
  },
  get addControlSet() {
    return addControlSet;
  },
  get syncSceneControls() {
    return syncSceneControls;
  },
  get cnCards() {
    return cnCards;
  },
  get refreshControls() {
    return refreshControls;
  },
  get cardDeck() {
    return cardDeck;
  },
  get host() {
    return host;
  },
  get timer() {
    return timer;
  },
  get openLibrary() {
    return openLibrary;
  },
  get cnModels() {
    return controlsUI.cnModels;
  },
});
initLoras(globalLoras, []);
initLoras(hiresLoras, []);
initLoras(upscaleLoras, []);
initLoras(rtLoras, []);
initLoras(plainLoras, []);
initLoras(plainHiresLoras, []);
initLoras(labHiresLoras, []);
async function call(action, data = {}, { queueOnly = false, label = '' } = {}) {
  const starting = ['start', 'lab/start', 'manual/start', 'upscale/start', 'video/start'].includes(action);
  if (starting && !queueOnly && host.queueHeld && !host.willQueue && !data.single) {
    data = { ...data, start_if_empty: true };
  }
  if (['project/save', 'start'].includes(action) && sceneProcessing())
    throw Error('Дождитесь обработки референса или обложки сцены.');
  if (
    ['project/save', 'start'].includes(action) &&
    !(action === 'start' && document.body.classList.contains('noModelControl'))
  ) {
    for (const [i, row] of sceneRows().entries()) {
      if (action === 'start' && !row.enabled) continue;
      const failed = row.controlDraft.find((c) => c.enabled && !c.map);
      if (failed)
        throw Error(
          'Сцена ' +
            (i + 1) +
            '. Набор ' +
            failed.group +
            ' · ' +
            (failed.kind === 'depth' ? 'Depth' : 'OpenPose') +
            '. Проверьте обработку или уберите фото.'
        );
    }
  }
  if (['start', 'resume', 'lab/start', 'manual/start', 'upscale/start'].includes(action)) {
    await engineSave;
    if ($('engineSaveNote').classList.contains('problem'))
      throw Error('Сначала сохраните настройки ComfyUI.');
  }
  if (
    starting &&
    action !== 'video/start' &&
    engineCatalog?.profiles?.[data.checkpoint]?.features.control === false
  ) {
    data = { ...data, controls: [] };
    if (data.scenes) data.scenes = data.scenes.map((s) => ({ ...s, controls: [], control_fit: false }));
  }
  if (starting || action === 'resume') {
    await host.saveSession();
  }
  const scope = {
    project_id: host.projectId,
    tab_id: host.id,
    tab_name: [savedName, host.title, label].filter(Boolean).join(' · '),
  };
  const s =
    action === 'task'
      ? await api.task(scope)
      : action === 'gallery' && data.limit
        ? await api.gallery(data, scope)
        : await api.send(action, data, scope);
  const accepted = (s.task || s).accepted;
  if (accepted && !queueOnly)
    host.notify(
      (s.task || s).queue.current?.id === accepted.id
        ? 'Запуск · ' + accepted.name
        : 'В очереди · ' + accepted.name
    );
  return s;
}
let revision = '',
  savedForm = '',
  savedName = '',
  projectBusy = false;
const formFields = ['w', 'h', 'count', 'steps', 'guidance', 'seed', 'batchMode', ...hiresFields];
function projectForm() {
  return {
    engine: engineValues(),
    ...values(formFields),
    ...promptData(),
    ...formatData(),
    batchReplace: $('batchReplace').checked,
    batchOverride: $('batchOverride').value,
    enabled: $('batchMode').value === 'hires',
  };
}
function dirty(form = projectForm()) {
  return savedForm !== '' && (savedForm !== JSON.stringify(form) || savedName !== $('projectName').value);
}
function projectMessage(text, error = false) {
  $('projectStatus').textContent = text;
  $('projectStatus').classList.toggle('problem', error);
  if (error || text.startsWith('Сохранено в')) host.notify(text);
  syncShell();
}
let displayedProject = '';
function projectControls() {
  syncShell();
  if (!projectBusy && displayedProject !== host.projectId) {
    displayedProject = host.projectId;
    cardDeck.reloadShelf();
    // Never paint a previous project's cached page while loading the next one.
    galleryUI.reset();
    $('plainRef').hidden = $('plainThumb').hidden = true;
    refreshCounts();
    renderTask();
    resetStage();
  }
  $('newProject').disabled = projectBusy || manualSending || pending;
  for (const id of ['galleryOpen', 'galleryRecent']) $(id).disabled = projectBusy;
  $('deleteProject').disabled = !host.projectId || projectBusy || manualSending || pending;
  for (const id of ['saveProject', 'copyProject', 'projectName'])
    $(id).disabled = projectBusy || manualSending || pending;
}
let engineCatalog = null,
  modelState = {},
  modelName = '',
  modelReady = false,
  initialDefaults;
const generationGroups = [
  ['w', 'h', 'steps', 'guidance'],
  ['plainW', 'plainH', 'plainSteps', 'plainGuidance'],
  ['labW', 'labH', 'labSteps', 'labGuidance'],
];
const modelFields = generationGroups.flat();
const componentLabels = { checkpoint: 'Модель', text_encoder: 'Текстовый энкодер', vae: 'VAE' };
const modelSize = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + ' ГБ' : (n / 1e6).toFixed(1) + ' МБ');
function modelKey(name) {
  // Preference keys are restricted to ASCII. Check the exact name when reading.
  let hash = 2166136261;
  for (const ch of name) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  return 'imageModel.' + (hash >>> 0);
}
function storedModel(name) {
  if (!name) return null;
  const record = parent.readPref(modelKey(name));
  return record?.engine?.checkpoint === name ? record : null;
}
function engineValues() {
  return { ...modelState, ...values(['checkpoint', 'sampler', 'scheduler']) };
}
function rememberModel(changes = {}) {
  if (!modelReady || !modelName) return;
  // During a switch the selector already shows the next checkpoint.
  parent.remember(modelKey(modelName), {
    ...storedModel(modelName),
    engine: { ...engineValues(), checkpoint: modelName },
    fields: values(modelFields),
    ...changes,
  });
}
function applyModelFields(record, defaults, skipBatch = false) {
  for (const [i, group] of generationGroups.entries()) {
    if (!i && skipBatch) continue;
    group.forEach((id, j) => restoreField($(id), record?.fields?.[id] ?? defaults?.[generationGroups[0][j]]));
  }
  refresh();
  updateManualMode();
  updateLabMode();
  refreshCounts();
}
function toggleSceneControl(panel, reason) {
  if (!panel) return;
  panel.title = reason;
  for (const child of panel.children) child.inert = !!reason;
}
function renderModel() {
  const name = $('checkpoint').value,
    item = engineCatalog?.profiles?.[name];
  references.showModel(item?.architecture ?? modelState.architecture, engineCatalog);
  limits = item || {};
  refresh();
  updateLabMode();
  if (!item) {
    cardDeck.modelChanged();
    return;
  }
  modelName = name;
  const { architecture, variant, components, defaults } = item;
  const old = modelState.architecture && modelState.architecture !== architecture ? {} : modelState;
  $('steps').placeholder = String(defaults.steps);
  $('guidance').placeholder = String(defaults.guidance);
  if (item.pixels)
    $('checkpoint').title =
      name +
      ' · ' +
      item.label +
      ' · рекомендуется ' +
      item.pixels.join('–') +
      ' px · кратно ' +
      item.multiple;
  const auto = old.prompt_auto ?? !old.prompt_profile;
  const prompt_profile = auto ? item.prompt_profile : old.prompt_profile;
  modelState = { architecture, variant, prompt_profile, prompt_auto: auto };
  if (controlsUI.architecture !== architecture) refreshControls();
  cardDeck.modelChanged();
  const picker = $('promptProfile'),
    confidence = ['fallback', 'hint'].includes(item.confidence) ? ' · предположение' : '';
  picker.replaceChildren(
    new Option('Автоматически · ' + engineCatalog.prompts[item.prompt_profile] + confidence, 'auto'),
    ...item.prompts.map((p) => new Option(engineCatalog.prompts[p], p))
  );
  picker.value = auto ? 'auto' : prompt_profile;
  picker.title = picker.selectedOptions[0]?.text || '';
  $('shiftRow').hidden = defaults.shift == null;
  if (defaults.shift != null) {
    modelState.shift = old.shift ?? defaults.shift;
    $('modelShift').value = modelState.shift;
  }
  const list = $('modelComponents'),
    notes = [item.warning];
  list.replaceChildren();
  for (const [key, names] of Object.entries(components)) {
    const row = document.createElement('label'),
      select = document.createElement('select');
    row.className = 'componentRow';
    row.append(componentLabels[key] || key, select);
    const selected = old[key] || names[0];
    if (selected) modelState[key] = selected;
    for (const entry of names) select.add(new Option(entry, entry));
    if (!names.includes(selected)) {
      select.add(new Option(selected ? selected + ' · недоступно' : 'Не установлен', selected || ''));
      notes.push('Не установлен ' + componentLabels[key].toLowerCase() + '.');
    }
    select.value = selected || '';
    select.disabled = !names.length;
    select.title = selected || 'Не установлен';
    select.onchange = () => {
      modelState[key] = select.value;
      renderModel();
      saveEngine();
    };
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = names.length ? 'Варианты' : 'Скачать';
    button.onclick = () => modelHub.component(row, architecture, key);
    row.append(button);
    list.append(row);
  }
  const blocked = !item.features.control;
  const reason = blocked ? 'Стандартный ControlNet недоступен для ' + item.label : '';
  for (const id of ['cnEnabled', 'labCnEnabled']) {
    $(id).disabled = blocked;
    $(id).parentElement.title = reason;
    const panel = $(id).closest('section');
    panel.title = reason;
    for (const child of [...panel.children].slice(1)) child.inert = blocked;
    cnSummary(id === 'labCnEnabled');
  }
  document.body.classList.toggle('noModelControl', blocked);
  for (const panel of document.querySelectorAll('.sceneControl')) {
    toggleSceneControl(panel, reason);
  }
  syncQualityPrompt();
  if (blocked) notes.push(reason + '.');
  $('modelHint').textContent = notes.filter(Boolean).join(' ');
  $('modelHint').hidden = !$('modelHint').textContent;
}
function selectModel() {
  const name = $('checkpoint').value,
    changed = modelName !== name,
    record = storedModel(name),
    item = engineCatalog?.profiles?.[name];
  if (changed) rememberModel();
  if (!item) {
    modelState = {};
    references.showModel(null);
    modelName = name;
    cardDeck.modelChanged();
    syncQualityPrompt();
  } else {
    const chosen = record?.engine || item.defaults;
    modelState = record?.engine || {};
    selectItems('sampler', engineCatalog.samplers, chosen.sampler);
    selectItems('scheduler', engineCatalog.schedulers, chosen.scheduler);
    renderModel();
    applyModelFields(record, item.defaults);
  }
  if (changed) applyModelPrompt();
  saveEngine();
  refreshEngine();
}
document.addEventListener('change', (event) => {
  if (modelFields.includes(event.target.id) && event.target.validity.valid) rememberModel();
});
$('promptProfile').onchange = () => {
  modelState.prompt_auto = $('promptProfile').value === 'auto';
  modelState.prompt_profile = $('promptProfile').value;
  renderModel();
  saveEngine();
};
$('modelShift').onchange = () => {
  if (!$('modelShift').reportValidity() || !$('modelShift').value) {
    $('modelShift').value = modelState.shift;
    return;
  }
  modelState.shift = +$('modelShift').value;
  saveEngine();
};
let engineRev = 0,
  engineSave = Promise.resolve(),
  lorasRev = 0;
function engineMsg(message, error = false) {
  $('engineNote').classList.toggle('problem', error);
  $('engineNote').textContent = message;
  $('engineOpen').classList.toggle('problem', error);
  $('engineOpen').title = error
    ? message
    : 'Настройки · ' + $('checkpoint').value + ' · ' + $('sampler').value + ' · ' + $('scheduler').value;
}
function saveEngine() {
  rememberModel();
  const data = engineValues();
  host.rememberEngine(data);
  const note = $('engineSaveNote');
  note.textContent = 'Сохранение…';
  engineSave = engineSave
    .then(() => call('engine/save', data))
    .then(() => {
      note.classList.remove('problem');
      note.textContent = 'Сохранено для новых вкладок.';
    })
    .catch(() => {
      note.classList.add('problem');
      note.textContent = 'Не удалось сохранить настройки.';
    });
}
const modelOrder = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
function checkpointOptions(names) {
  if (!engineCatalog) return names.map((name) => new Option(name, name));
  const groups = new Map();
  for (const name of names) {
    const item = engineCatalog.profiles?.[name];
    // Unknown files can inherit a fallback prompt profile solely for generation.
    const family =
      !item || (item.architecture === 'unknown' && item.confidence === 'fallback')
        ? null
        : engineCatalog.prompts?.[item.prompt_profile] || item.label;
    if (!groups.has(family)) groups.set(family, []);
    groups.get(family).push(name);
  }
  const families = [...groups.keys()].sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return modelOrder.compare(a, b);
  });
  return families.map((family) => {
    const group = document.createElement('optgroup');
    group.label = family ?? 'Другие';
    for (const name of groups.get(family).sort(modelOrder.compare)) {
      group.append(checkpointOption(name, group.label));
    }
    return group;
  });
}
function checkpointOption(name, family) {
  const option = new Option(name + ' · ' + family, name);
  if (!('HTMLSelectedContentElement' in window) || !CSS.supports('appearance', 'base-select')) return option;
  const row = document.createElement('span'),
    file = document.createElement('span'),
    label = document.createElement('span');
  row.className = 'checkpointRow';
  file.textContent = name;
  label.textContent = family;
  row.append(file, ' ', label);
  option.replaceChildren(row);
  option.title = name + ' · ' + family;
  return option;
}
function selectItems(id, items, current) {
  const box = $(id);
  box.replaceChildren(
    ...(id === 'checkpoint' ? checkpointOptions(items) : items.map((s) => new Option(s, s)))
  );
  if (current && !items.includes(current)) box.append(new Option(current + ' · недоступно', current));
  box.value = current || items[0] || '';
  box.title = box.value;
}
function restoreEngine(data, { includeSampler = false } = {}) {
  modelName = data.checkpoint;
  modelState = Object.fromEntries(
    ['architecture', 'variant', 'prompt_profile', 'prompt_auto', 'shift', 'text_encoder', 'vae']
      .filter((k) => data[k] != null)
      .map((k) => [k, data[k]])
  );
  if (includeSampler && data.sampler) selectItems('sampler', [data.sampler], data.sampler);
  if (data.checkpoint) selectItems('checkpoint', [data.checkpoint], data.checkpoint);
  if (data.scheduler) selectItems('scheduler', [data.scheduler], data.scheduler);
  renderModel();
}
let upscaleRevision = 0;
async function refreshUpscalers() {
  const revision = ++upscaleRevision;
  try {
    const { methods } = await call('engine/upscalers');
    if (revision !== upscaleRevision || !methods?.latent) return;
    const entries = Object.entries(methods);
    for (const field of document.querySelectorAll('select[data-upscaler]')) {
      if (
        field.options.length === entries.length &&
        entries.every(([key, label], i) => field.options[i].value === key && field.options[i].text === label)
      )
        continue;
      const saved = field.value;
      field.replaceChildren(...entries.map(([key, label]) => new Option(label, key)));
      restoreField(field, saved);
    }
  } catch {
    /* Keep the last known list if the desktop server is unavailable. */
  }
}
async function refreshEngine(retries = 0) {
  const rev = ++engineRev;
  refreshUpscalers();
  $('steps').placeholder = '28';
  $('guidance').placeholder = '5';
  refresh();
  catalog = null;
  loadingLoras = false;
  lorasRev++;
  loraPanels().forEach(updateLoraPanel);
  engineMsg('Подключение к ComfyUI · 127.0.0.1:8188…');
  try {
    const c = await call('engine/info');
    if (rev !== engineRev) return;
    engineCatalog = c;
    selectItems('checkpoint', c.checkpoints, $('checkpoint').value);
    renderModel();
    selectItems('sampler', c.samplers, $('sampler').value);
    selectItems('scheduler', c.schedulers, $('scheduler').value);
    updateEngineSummaries();
    retouch.syncModel();
    const ok =
      c.checkpoints.includes($('checkpoint').value) &&
      c.schedulers.includes($('scheduler').value) &&
      c.samplers.includes($('sampler').value);
    engineMsg(
      ok
        ? 'Подключено · ' +
            c.device.replace(/^cuda:\d+ /, '').replace(/ : native$/, '') +
            ' · 127.0.0.1:' +
            (c.port || 8188)
        : 'Проверьте доступность модели, сэмплера и Scheduler.',
      !ok
    );
    videoUI.ensureReady();
    loadLoras();
  } catch (e) {
    if (rev !== engineRev) return;
    engineMsg(e.message, true);
    if (retries > 0)
      setTimeout(() => {
        if (rev !== engineRev) return;
        if (host.active()) refreshEngine(retries - 1);
        else deferredModels.add('checkpoint');
      }, 3000);
  }
}
function modelPrompt() {
  const saved = storedModel(modelName)?.qualityPrompt;
  if (typeof saved === 'string') return saved;
  // Earlier versions shared one default across Illustrious and NoobAI checkpoints.
  return modelState.prompt_profile && modelState.prompt_profile !== 'legacy'
    ? ''
    : parent.readPref('qualityPrompt', '');
}
function syncQualityPrompt() {
  const value = modelPrompt();
  if ($('qualityPrompt').value !== value) $('qualityPrompt').value = value;
}
$('qualityPrompt').oninput = (e) => {
  const usingDefault = $('plainBasePrompt').value === joinPrompt(modelPrompt());
  rememberModel({ qualityPrompt: e.target.value });
  if (usingDefault) applyModelPrompt();
};
const openaiSettings = (() => {
  const input = $('openaiKey'),
    status = $('openaiKeyStatus'),
    save = $('openaiSave'),
    forget = $('openaiForget');
  let version = 0,
    writing = false;
  function note(text, error = false) {
    status.textContent = text;
    status.classList.toggle('problem', error);
  }
  async function sync(action = 'access') {
    if (writing) return;
    const saving = action === 'save-key';
    const token = saving ? input.value.trim() : '';
    if (saving && !token) {
      note('Введите ключ', true);
      input.focus();
      return;
    }
    const current = ++version;
    writing = action !== 'access';
    if (writing) input.value = '';
    input.disabled = writing;
    save.disabled = forget.disabled = true;
    note(writing ? 'Сохранение…' : 'Проверка…');
    try {
      const state = await call('prompt/openai/' + action, saving ? { token } : {});
      if (current !== version) return;
      note(state.saved ? 'Ключ сохранён' : state.env ? 'Из OPENAI_API_KEY' : 'Не задан');
      input.placeholder = state.saved ? 'Введите новый ключ для замены' : 'Введите API-ключ';
      save.textContent = state.saved ? 'Заменить' : 'Сохранить';
      forget.hidden = !state.saved;
    } catch (e) {
      if (current === version) note(e.message, true);
    } finally {
      if (current === version) writing = input.disabled = save.disabled = forget.disabled = false;
    }
  }
  save.onclick = () => sync('save-key');
  forget.onclick = () => sync('forget-key');
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      save.click();
    }
  };
  $('engineDialog').addEventListener('close', () => {
    input.value = '';
  });
  return { sync };
})();
const { refreshMobileShare } = mountMobileShare({ call });

const engineDialog = $('engineDialog'),
  engineBody = engineDialog.querySelector('.engineBody'),
  engineHeadings = [...engineBody.querySelectorAll(':scope > details > summary')];
const gpuProfile = $('gpuProfile');
gpuProfile.onchange = () => parent.remember('gpuProfile', gpuProfile.value);
function updateEngineSummaries() {
  $('modelSummary').textContent = $('checkpoint').value.replace(/\.safetensors$/i, '');
  $('profileSummary').textContent = $('promptProfile').selectedOptions[0]?.text || '';
  $('samplingSummary').textContent = [$('sampler').value, $('scheduler').value].filter(Boolean).join(' · ');
  $('memorySummary').textContent = gpuProfile.selectedOptions[0]?.text || '';
}
engineBody.addEventListener('change', updateEngineSummaries);
function syncEngineSection(section) {
  if (!engineDialog.open || !host.active()) return;
  if (section === $('engineUpdateSettings')) parent.showSettingsUpdates($('engineUpdates'), section.open);
  if (!section.open) return;
  if (section === $('engineMobile')) refreshMobileShare();
  if (section === $('engineOpenai')) openaiSettings.sync();
}
function syncEnginePanel() {
  if (!engineDialog.open) return;
  gpuProfile.value = parent.readPref('gpuProfile', 'standard');
  if (!gpuProfile.value) gpuProfile.value = 'standard';
  syncQualityPrompt();
  updateEngineSummaries();
  for (const heading of engineHeadings) syncEngineSection(heading.parentElement);
  if (!$('engineRefresh').disabled) refreshEngine();
  modelHub.watch();
}
for (const heading of engineHeadings) {
  const section = heading.parentElement;
  section.ontoggle = () => {
    syncEngineSection(section);
    if (engineDialog.open && section.open && document.activeElement === heading) {
      section.scrollIntoView({ block: section.offsetHeight > engineBody.clientHeight ? 'start' : 'nearest' });
    }
  };
}
engineBody.onkeydown = (e) => {
  const i = engineHeadings.indexOf(e.target),
    n = engineHeadings.length;
  const next = { ArrowUp: (i + n - 1) % n, ArrowDown: (i + 1) % n, Home: 0, End: n - 1 }[e.key];
  if (i < 0 || next === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  e.stopPropagation();
  engineHeadings[next].focus();
};
function openEngineSettings(id) {
  engineDialog.showModal();
  engineBody.scrollTop = 0;
  syncEnginePanel();
  if (id) $(id).open = true;
  const heading = id ? $(id).querySelector('summary') : engineHeadings[0];
  heading.focus({ preventScroll: true });
  if (id) heading.scrollIntoView({ block: 'start' });
}
$('engineOpen').onclick = () => openEngineSettings();
$('engineClose').onclick = () => engineDialog.close();
engineDialog.addEventListener('close', () => parent.showSettingsUpdates($('engineUpdates'), false));
$('engineDialog').onclick = (e) => {
  if (e.target !== $('engineDialog')) return;
  const r = e.target.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
    e.target.close();
};
$('engineRefresh').onclick = refreshEngine;
$('checkpoint').onchange = selectModel;
for (const id of ['sampler', 'scheduler'])
  $(id).onchange = () => {
    saveEngine();
    refreshEngine();
  };
function connection() {
  if (projectBusy) throw Error('Дождитесь открытия проекта.');
  return engineValues();
}
function bindProject(record) {
  revision = record.revision;
  savedName = $('projectName').value = record.name;
}
function applyProject(record) {
  const form = record.form;
  restoreDrafts(form);
  for (const id of formFields) restoreField($(id), form[id] ?? '');
  $('batchMode').value = form.batchMode || (form.enabled ? 'hires' : 'base');
  $('batchReplace').checked = !!form.batchReplace;
  $('batchOverride').value = form.batchOverride || '';
  promptTags.refresh('batchOverride');
  bindProject(record);
  savedForm = JSON.stringify(projectForm());
  refresh();
  refreshCounts();
  clearTimeout(timer);
  validatePrompts();
  projectMessage(
    host.projectId
      ? 'Проект открыт. Сохраните изменения перед выходом.'
      : 'Введите название и нажмите «Сохранить».'
  );
}
async function newProject() {
  if (projectBusy) return;
  projectBusy = true;
  projectControls();
  try {
    await host.changeProject(async () => {
      await call('project/new');
      return null;
    }, 'new');
  } catch (e) {
    projectMessage(e.message, true);
  } finally {
    projectBusy = false;
    projectControls();
  }
}
async function saveProject(copy = false) {
  if (projectBusy) return;
  let name = $('projectName').value.trim();
  if (copy) {
    name = await host.ask(
      'Название нового проекта',
      '',
      'Создать копию',
      'folder',
      name ? name + ' — копия' : ''
    );
    if (!name) return;
  }
  if (!name) {
    showProjects();
    $('projectName').focus();
    projectMessage('Введите название проекта.', true);
    return;
  }
  const form = projectForm();
  projectBusy = true;
  projectControls();
  try {
    const previousProject = host.projectId;
    await host.changeProject(
      () =>
        call('project/save', {
          id: copy ? '' : host.projectId,
          copy_from: copy ? host.projectId : '',
          revision,
          name,
          form,
        }),
      'save'
    );
    workspace.randomizerDefaults = false;
    savedForm = JSON.stringify(form);
    if (previousProject !== host.projectId) copyPreferences(previousProject);
    for (const id of randomizerFields) saveControlPref($(id));
    parent.remember(prefKey('sizePool'), form.size_pool);
    for (const panel of [globalLoras, hiresLoras]) parent.remember(prefKey(panel.id), readLoras(panel));
    if (projectsDialog.open) projectsDialog.close();
    projectMessage(
      'Сохранено в ' + new Date().toLocaleTimeString('ru') + ' · Промпты, сцены и параметры генерации'
    );
  } catch (e) {
    projectMessage(e.message, true);
  } finally {
    projectBusy = false;
    projectControls();
  }
}
$('newProject').onclick = newProject;
$('saveProject').onclick = async () => {
  if (!host.projectId) return saveProject();
  if (projectBusy) return;
  const name = $('projectName').value.trim();
  if (!name) {
    projectMessage('Введите название проекта.', true);
    return;
  }
  if (name === savedName) {
    projectsDialog.close();
    return;
  }
  projectBusy = true;
  projectControls();
  try {
    // Renaming must not replace the saved template with this tab's working copy.
    await host.changeProject(
      () => call('project/save', { id: host.projectId, revision, name, form: host.project.form }),
      'save'
    );
    projectsDialog.close();
    host.notify('Проект переименован в «' + name + '».');
  } catch (e) {
    projectMessage(e.message, true);
  } finally {
    projectBusy = false;
    projectControls();
  }
};
$('projectName').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    $('saveProject').click();
  }
};
$('copyProject').onclick = () => saveProject(true);
$('deleteProject').onclick = async () => {
  if (!host.projectId || projectBusy) return;
  const id = host.projectId,
    rev = revision,
    name = savedName;
  const detail =
    'Промпты, настройки и библиотека проекта станут недоступны. Созданные кадры перейдут в «Без проекта».' +
    (host.hasDrafts() ? '\n\nНесохранённые изменения во всех вкладках тоже будут потеряны.' : '');
  if (!(await host.ask('Удалить проект «' + name + '»?', detail, 'Удалить проект', 'trash'))) return;
  if (projectBusy || host.projectId !== id || revision !== rev) return;
  projectBusy = true;
  projectControls();
  try {
    await host.changeProject(async () => {
      await call('project/delete', { id, revision: rev });
      return null;
    }, 'delete');
    host.notify('Проект «' + name + '» удалён. Кадры доступны в «Без проекта».');
  } catch (e) {
    projectMessage(e.message, true);
  } finally {
    projectBusy = false;
    projectControls();
  }
};
document.addEventListener('keydown', (e) => {
  if (
    (e.ctrlKey || e.metaKey) &&
    e.code === 'KeyS' &&
    !$('taggerPage').open &&
    !$('libraryPanel').open &&
    !$('cropDialog').open &&
    !$('gallery').open &&
    !$('cardDialog').open
  ) {
    e.preventDefault();
    if ($('studioProjects').open) {
      $('saveProject').click();
      return;
    }
    if ($('engineDialog').open) return;
    if (!$('randomPanel').hidden) saveProject();
    else
      host.saveSession().then(
        () => host.notify('Вкладки сохранены.'),
        (e) => host.notify('Не удалось сохранить вкладки. ' + e.message)
      );
  }
});
function markChanges() {
  if (!savedForm || projectBusy) return;
  projectMessage(
    dirty()
      ? 'Есть несохранённые изменения · Ctrl+S для сохранения'
      : host.projectId
        ? 'Изменений нет.'
        : 'Введите название и нажмите «Сохранить».'
  );
}
document.addEventListener('input', (e) => {
  if (!$('engineDialog').contains(e.target)) markChanges();
});
function scheduleValidation() {
  ++version;
  clearTimeout(timer);
  timer = setTimeout(validatePrompts, 350);
}
async function validatePrompts() {
  for (const id of editorIds) measure(id);
  const fallback = $('guidance').value || 'авто';
  for (const field of $('sceneList').querySelectorAll('.sceneGuidance'))
    field.placeholder = 'Общее · ' + fallback;
  const v = ++version;
  for (const id of ['syntax', 'negError', 'castError', 'sceneError', 'globalLoraError'])
    $(id).textContent = '';
  // A blank draft is valid to save. Generation still checks the cast and scenes.
  const data = promptData();
  if (!data.scenes.length || !data.characters_cards.length) return;
  try {
    await call('validate', {
      ...(await cardDeck.forGeneration(data)),
      architecture: modelState.architecture,
      prompt_profile: modelState.prompt_profile,
    });
    if (v !== version) return;
    cardDeck.updateCount('characters');
  } catch (e) {
    if (v !== version) return;
    const id = e.message.startsWith('Общие LoRA')
      ? 'globalLoraError'
      : e.message.startsWith('Негативный')
        ? 'negError'
        : e.message.startsWith('Список персонажей')
          ? 'castError'
          : e.message.startsWith('Базовый')
            ? 'syntax'
            : 'sceneError';
    $(id).textContent = e.message;
  } finally {
    if (v === version)
      for (const [i, row] of sceneRows().entries()) {
        const feedback = row.querySelector('.sceneFeedback'),
          err = $('sceneError').textContent;
        feedback.textContent =
          err.startsWith('Сцена ' + (i + 1) + '.') || err.startsWith('Сцена ' + (i + 1) + ' ·') ? err : '';
        feedback.classList.toggle('problem', !!feedback.textContent);
      }
  }
}
function countHint(field, seed) {
  if (!field.validity.valid) return 'Введите целое число от 1 до 1000';
  if (field.valueAsNumber === 1) return '';
  return seed === ''
    ? 'У каждого кадра свой случайный Seed'
    : 'Первый Seed · ' + seed + '   /   остальные случайные';
}
function refreshCounts() {
  const total = $('count').valueAsNumber;
  const left = sameProject(state) && !state.cancelled ? (state.total || 0) - (state.done || 0) : 0;
  $('amountHelp').textContent = countHint($('count'), $('seed').value);
  $('start').textContent =
    (left ? 'Новая генерация · ' : 'Запустить ') + ($('count').validity.valid ? total : '…');
  $('resume').textContent = 'Продолжить генерацию · ' + left;
  $('test').hidden = total === 1;
  for (const button of $('quickCounts').children) {
    button.setAttribute('aria-pressed', String(Number(button.textContent) === total));
    button.disabled = false;
  }
}
for (const button of $('quickCounts').children) {
  button.onclick = () => {
    $('count').value = button.textContent;
    saveControlPref($('count'));
    refreshCounts();
    markChanges();
  };
}
let taskMeta = {},
  taskQueue = {},
  taskRevision = 0,
  taskTimer;
function timeLabel(seconds) {
  const t = Math.max(0, Math.floor(seconds || 0)),
    two = (n) => String(n).padStart(2, '0');
  return (t >= 3600 ? Math.floor(t / 3600) + ':' : '') + two(Math.floor(t / 60) % 60) + ':' + two(t % 60);
}
function showTask() {
  unfold($('task'));
  $('railDock').scrollTop = 0;
}
function taskPicture(buttonId, figureId, picture, description) {
  const button = $(buttonId),
    key = frameKey(picture);
  $(figureId).hidden = !key;
  if (button.dataset.key === key) return;
  button.dataset.key = key;
  button.replaceChildren();
  if (!picture) return;
  const img = new Image();
  img.alt = description;
  img.src = pictureUrl(picture);
  button.append(img);
  button.onclick = async () => {
    await openGallery('all', false, key);
  };
}
function sameProject(source) {
  return (source.project_id || '') === host.projectId;
}
function renderTask() {
  const local = sameProject(taskMeta);
  const m = local || taskMeta.busy || state.busy ? taskMeta : {};
  const upscale = m.kind === 'upscale',
    video = m.kind === 'video',
    manual = m.kind === 'manual' || video,
    lab = m.kind === 'lab';
  const s = lab || manual || upscale ? m : sameProject(state) || state.busy ? state : {};
  const comparison = lab && local && m.job?.tab === host.id;
  if (comparison) updateComparison(taskMeta);
  const busy = !!s.busy,
    done = s.done || 0,
    total = s.total || 0,
    remaining = total - done;
  const phase = !total
    ? 'idle'
    : busy
      ? 'busy'
      : s.error
        ? 'error'
        : s.cancelled
          ? 'cancelled'
          : remaining
            ? 'paused'
            : 'done';
  const name = video
    ? 'Генерация видео'
    : upscale
      ? 'Upscale'
      : manual
        ? m.pass_number === 2
          ? 'Обычная · Upscale'
          : m.pass_number === 1
            ? 'Обычная · первый проход'
            : m.spec
              ? 'Обычная + Upscale'
              : 'Обычная генерация'
        : m.spec
          ? 'Генерация + Upscale'
          : 'Генерация';
  const fraction = total ? Math.floor((done * 100) / total) : 0;
  const status = {
    idle: 'Нет активных задач',
    busy: s.cancelled ? 'Отменяю серию…' : s.stop ? 'Завершаю кадр' : 'В работе',
    error: 'Ошибка',
    cancelled: 'Серия отменена',
    paused: upscale || lab || manual ? 'Остановлено' : 'На паузе',
    done: 'Готово',
  }[phase];
  const text = (id, value) => {
    if ($(id).textContent !== value) $(id).textContent = value;
  };
  $('task').dataset.kind = m.kind || '';
  $('task').dataset.phase = phase;
  text('status', status);
  text('jumpLabel', total ? 'Задача · ' + done + ' / ' + total : 'Задача');
  $('taskIdle').hidden = !!total;
  $('taskBody').hidden = !total;
  text('taskName', lab ? (m.hires_only ? 'Тест LoRA · Upscale' : 'Тест LoRA') : name);
  text(
    'taskPercent',
    video && busy
      ? m.live?.total
        ? Math.round((m.live.done / m.live.total) * 100) + '%'
        : '…'
      : fraction + '%'
  );
  text('done', video ? m.frames + ' кадров · ' + m.fps + ' FPS' : 'Готово ' + done + ' из ' + total);
  text('taskTime', (busy ? 'Прошло ' : 'Время ') + timeLabel(m.elapsed));
  $('progress').max = total || 1;
  $('progress').value = done;
  if (video && busy) {
    if (m.live?.total) {
      $('progress').max = m.live.total;
      $('progress').value = m.live.done;
    } else $('progress').removeAttribute('value');
  }
  const live = m.live;
  $('taskFrame').hidden = !busy;
  text(
    'taskFrameName',
    video
      ? m.frames + ' кадров · ' + m.fps + ' FPS'
      : 'Кадр ' + Math.min(m.frame_number || done + 1, total) + ' из ' + total
  );
  const step = !!live?.total;
  text('taskStep', step ? 'Шаг ' + live.done + ' из ' + live.total : '');
  $('frameProgress').hidden = !step;
  if (step) {
    $('frameProgress').max = live.total;
    $('frameProgress').value = live.done;
  }
  const stage =
    {
      encode: 'Кодирование',
      denoise: 'Доработка деталей',
      decode: 'Декодирование',
      enhance: 'Подготовка промпта',
      upscale: 'Увеличение',
    }[live?.phase] ||
    (video ? 'Генерация видео' : m.hires_only ? 'Увеличение исходника' : 'Генерация изображения');
  text(
    'taskDetail',
    [
      m.backend,
      live?.phase === 'ComfyUI · Upscale' ? 'Upscale' : stage,
      live?.eta ? 'До конца этапа ≈ ' + timeLabel(live.eta) : '',
      s.stop_at != null && s.stop_at < total && !s.stop ? 'Автопауза после кадра ' + s.stop_at : '',
    ]
      .filter(Boolean)
      .join(' · ')
  );
  text('fail', s.error || '');
  $('pause').hidden = manual || upscale || lab || !busy;
  $('pause').disabled = !!s.stop;
  $('labStop').hidden = !(lab || manual) || !busy || remaining <= 1;
  $('labStop').disabled = !!s.stop;
  $('resume').hidden = busy || state.cancelled || !sameProject(state) || !(state.total > state.done);
  $('cancelSeries').hidden =
    !taskQueue.current || taskQueue.current.kind === 'video' || (taskQueue.paused && !sameProject(state));
  $('cancelSeries').disabled = !!taskQueue.cancelling;
  $('labTask').hidden = $('repeatTask').hidden = !m.result;
  $('taskControls').hidden = Array.from($('taskControls').children).every((b) => b.hidden);
  text('galleryRecent', video ? 'Открыть видео ↗' : 'Галерея');
  $('folder').hidden = !m.series;
  text('path', upscale || manual || lab ? '' : state.folder || '');
  $('taskPictures').hidden = !m.source && !m.result;
  text('sourceCaption', busy ? 'Текущий исходник' : 'Исходник');
  taskPicture('taskSource', 'sourceFigure', m.source, 'Исходный кадр Upscale');

  text('sourceFile', m.source?.file || '');
  text('file', [m.result?.file, m.result && m.dimensions].filter(Boolean).join(' · '));
}
function applyTask(snapshot) {
  ++taskRevision;

  taskMeta = snapshot.meta;
  taskQueue = snapshot.queue;
  Object.assign(state, snapshot.generation);
  $('taskConnection').hidden = true;
  const active = state.busy;
  $('plainStart').disabled = $('labStart').disabled = manualSending;
  refreshPlainCount();
  refreshCounts();
  $('note').textContent = 'У каждого кадра свой seed';
  renderTask();
  videoUI.sync(snapshot.tab_clip);
  studioTask(snapshot);
  clearTimeout(taskTimer);
  if (host.active())
    taskTimer = setTimeout(poll, workspace.liveFrame ? 350 : active || taskMeta.busy ? 900 : 4000);
}
function render(s) {
  const { task, ...base } = s;
  state = base;
  applyTask({ ...task, full: true });
}
async function execute(action, single = false) {
  if (pending || (projectBusy && action !== 'state')) return;
  if (action === 'start' || action === 'resume') {
    const random = $('randomSize').checked;
    if (action === 'start' && random) {
      if (!formatRows.some((r) => r.check.checked)) {
        formatRows[0].check.focus();
        $('err').textContent = 'Отметьте хотя бы один формат.';
        return;
      }
      for (const { check, w, h } of formatRows)
        if (check.checked && (!w.reportValidity() || !h.reportValidity())) return;
    }
    for (const id of action === 'start'
      ? [...fields, ...($('batchMode').value !== 'base' ? hiresFields : [])]
      : []) {
      if (random && (id === 'w' || id === 'h')) continue;
      if (!$(id).reportValidity()) return;
    }
  }
  pending = true;
  projectControls();
  $('err').textContent = '';
  try {
    let data = action === 'start' || action === 'resume' ? { ...connection(), single } : {};
    if (action === 'start') {
      Object.assign(
        data,
        values(['w', 'h', 'steps', 'guidance', 'seed', ...hiresFields]),
        promptData(),
        formatData(),
        { count: $('count').valueAsNumber, mode: $('batchMode').value }
      );
      data = await cardDeck.forGeneration(data, true);
      if (data.checkpoint !== $('checkpoint').value || data.prompt_profile !== modelState.prompt_profile)
        throw Error('Модель изменилась во время проверки карточек. Повторите запуск.');
      if (data.mode === 'upscale')
        Object.assign(data, {
          replace_loras: $('batchReplace').checked,
          refine_prompt: $('batchOverride').value,
        });
    }
    if (action === 'pause') data.job_id = taskMeta.job?.id;
    const s = await call(action, data);
    if (action === 'state' && host.first && s.total && sameProject(s)) {
      if (
        !host.preferredEngine &&
        !host.draft?.engine &&
        s.options?.backend === 'comfy' &&
        s.options.checkpoint
      ) {
        restoreEngine(s.options, { includeSampler: true });
        refreshEngine();
        refreshControls();
      }
      restoreDrafts(s);
      $('count').value = s.total;
      [$('w').value, $('h').value] = s.options.size.split('x');
      for (const id of ['steps', 'guidance']) $(id).value = s.options[id] ?? '';
      const hs = s.options.upscale || s.options.hires;
      $('batchMode').value = s.options.upscale ? 'upscale' : hs ? 'hires' : 'base';
      $('seed').value = s.seed ?? '';
      $('batchReplace').checked = !!s.replace_loras;
      $('batchOverride').value = s.refine_prompt || '';
      promptTags.refresh('batchOverride');
      if (hs) {
        $('scale').value = hs.scale;
        $('denoise').value = hs.denoise;
        $('refine').value = hs.steps ?? '';
        restoreField($('upscaler'), hs.upscaler ?? '');
      }
      refresh();
    }
    render(s);
    if (action === 'start' || action === 'resume') showTask();
  } catch (e) {
    $('err').textContent = e.message;
  } finally {
    pending = false;
    projectControls();
    syncShell();
  }
}
for (const id of editorIds)
  $(id).oninput = () => {
    measure(id);
    scheduleValidation();
  };
$('count').oninput = $('seed').oninput = refreshCounts;
$('test').onclick = () => execute('start', true);
for (const id of ['start', 'pause', 'resume', 'folder']) $(id).onclick = () => execute(id);
$('cancelSeries').onclick = async () => {
  const job = taskQueue.current;
  if (
    !job ||
    !(await host.ask(
      'Отменить серию «' + job.name + '»?',
      'Готовые кадры сохранятся. Продолжить серию будет нельзя.',
      'Отменить серию'
    ))
  )
    return;
  $('cancelSeries').disabled = true;
  try {
    applyTask(await call('queue/cancel', { id: job.id }));
  } catch (e) {
    $('fail').textContent = e.message;
    $('cancelSeries').disabled = false;
  }
};
async function poll() {
  if (!host.active()) return;
  const revision = taskRevision;
  try {
    const task = await call('task');
    if (host.active() && revision === taskRevision) applyTask(task);
  } catch (e) {
    if (!host.active() || revision !== taskRevision) return;
    $('taskConnection').hidden = false;
    taskTimer = setTimeout(poll, 2300);
  }
}
const galleryUI = mountGallery({
  editPicture: (picture) => retouch.fromPicture(picture),
  token,
  saveReference: (picture) => cardDeck.saveReference(picture),
  readLoras,
  hiresLoras,
  initLoras,
  upscaleLoras,
  restoreField,
  syncShell,
  connection,
  hiresFields,
  call,
  applyTask,
  followGeneration,
  showTask,
  loadRecipe,
  frameUnit,
  poll,
  switchMode,
  get seedOf() {
    return seedOf;
  },
  get host() {
    return host;
  },
  get frameIndex() {
    return workspace.frameIndex;
  },
  get videoUI() {
    return videoUI;
  },
  get projectBusy() {
    return projectBusy;
  },
  get pending() {
    return pending;
  },
  get taskTimer() {
    return taskTimer;
  },
  get engineCatalog() {
    return engineCatalog;
  },
  get cnUrl() {
    return cnUrl;
  },
  get cnView() {
    return cnView;
  },
  get promptTags() {
    return promptTags;
  },
  get taskMeta() {
    return taskMeta;
  },
});
const {
  frameKey,
  pictureUrl,
  openGallery,
  frameDate,
  frameMessage,
  openUpscale,
  clearUndo,
  offerUndo,
  setThumbnail,
  galleryFrames,
} = galleryUI;
let manualSending = false,
  recipeVersion = 0,
  plainInitialized = false;
const sourceFrames = {};
const modeButtons = [$('randomTab'), $('manualTab'), $('labTab'), $('videoTab'), $('retouchTab')];
function switchMode(mode) {
  const current = modeButtons[Number(mode)],
    lab = current === $('labTab'),
    manual = current !== $('randomTab');
  for (const b of modeButtons) {
    b.setAttribute('aria-selected', String(b === current));
    b.toggleAttribute('focusgroupstart', b === current);
    b.tabIndex = b === current ? 0 : -1;
  }
  $('manualPanel').hidden = current !== $('manualTab');
  $('labPanel').hidden = $('labLaunch').hidden = !lab;
  const isVideo = current === $('videoTab'),
    wasVideo = !$('videoPanel').hidden;
  const editing = current === $('retouchTab');
  retouch.show(editing);
  $('plainLaunch').hidden = lab || isVideo || editing;
  $('videoPanel').hidden = $('vidLaunch').hidden = !isVideo;
  document.body.classList.toggle('videoMode', isVideo);
  if (isVideo && !wasVideo) videoUI.show();
  if (wasVideo && !isVideo) videoUI.hide();
  $('randomPanel').hidden = $('randomSettings').hidden = manual;
  document.body.classList.toggle('manualMode', manual);
  $('railScroll').scrollTop = 0;
  $('railDock').scrollTop = 0;
  if (lab) {
    if (!$('labRows').children.length) addVariant();
    if (!catalog) loadLoras();
    labSummary();
  } else if (!editing && !isVideo && manual && !plainInitialized) fillManual({});
  if (!manual) for (const id of editorIds) measure(id);
  studioMode(Number(mode));
}
for (const b of modeButtons) {
  b.onclick = () => switchMode(modeButtons.indexOf(b));
  b.onfocus = () => {
    if (b.getAttribute('aria-selected') !== 'true') switchMode(modeButtons.indexOf(b));
  };
}
$('modeTabs').onkeydown = (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const n = modeButtons.length;
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? n - 1
        : (modeButtons.indexOf(event.target) + (event.key === 'ArrowRight' ? 1 : -1) + n) % n;
  modeButtons[next].focus();
};
function frameUnit(n) {
  const last = n % 10;
  return n % 100 >= 11 && n % 100 <= 14
    ? 'кадров'
    : last === 1
      ? 'кадр'
      : last >= 2 && last <= 4
        ? 'кадра'
        : 'кадров';
}
function refreshPlainCount() {
  const field = $('plainCount'),
    n = field.valueAsNumber,
    valid = field.validity.valid;
  for (const button of $('plainQuick').children)
    button.setAttribute('aria-pressed', String(n === Number(button.textContent)));
  const title = !valid
    ? 'Сгенерировать'
    : n === 1
      ? 'Сгенерировать кадр'
      : 'Сгенерировать ' + n + ' ' + frameUnit(n);
  $('plainStart').textContent = title;
  $('plainCountHint').textContent = countHint(field, $('plainSeed').value);
}
for (const source of $('quickCounts').children) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = source.textContent;
  button.onclick = () => {
    $('plainCount').value = button.textContent;
    saveControlPref($('plainCount'));
    refreshPlainCount();
  };
  $('plainQuick').append(button);
}
$('plainCount').oninput = $('plainSeed').oninput = refreshPlainCount;
const references = mountReferences({
  token,
  call,
  unfold,
  changed: () => host.changed(),
  watchDownload: () => modelHub.watch(),
});
const controlsUI = mountControls({
  token,
  markChanges,
  sceneSummary,
  sceneRows,
  call,
  engineValues,
  unfold,
  renderSize,
  saveControlPref,
  rememberControlSettings,
  get host() {
    return host;
  },
  get savedName() {
    return savedName;
  },
  get cardDeck() {
    return cardDeck;
  },
  get updateLabMode() {
    return updateLabMode;
  },
  maxSets: config.maxSets,
  isReady: () => workspace.ready,
});
const {
  addControlSet,
  syncSceneControls,
  cnCards,
  refreshControls,
  openLibrary,
  sceneProcessing,
  cnSummary,
  cnUrl,
  cnView,
  cnReset,
  cnField,
  cnTargets,
  cnAddCard,
  standalonePose,
  kindTitle,
  libraryProject,
  applyControlSets,
  libBusy,
  builder,
  leaveSetEditor,
  openPoseMaker,
  builderData,
  sceneSetLimit,
} = controlsUI;
function updateManualMode() {
  const mode = $('plainMode').value;
  renderSize(true);
  updateProcessing(mode, $('plainHigh'), $('plainExtra'), $('plainDenoise'));
}
// Keep the saved prompt_parts order. The original plainBase field holds the style.
const plainPartIds = ['plainBase', 'plainCharacter', 'plainScene'];
const builderFields = [...plainPartIds, 'plainEnvironment'];
const plainBlocks = ['plainBasePrompt', ...builderFields];
const plainPositiveIds = [...plainBlocks, 'plainPrompt'];
// In simple mode the editable text and its original value exclude the shared base.
let simpleOrigin = '';
function simpleView() {
  return simpleOrigin !== null;
}
function setPlainView(origin) {
  simpleOrigin = origin;
  const simple = simpleView(),
    prompt = $('plainPrompt');
  $('plainForm').classList.toggle('simplePrompt', simple);
  $('plainSimple').setAttribute('aria-pressed', String(simple));
  $('plainBuilder').setAttribute('aria-pressed', String(!simple));
  for (const id of builderFields) $(id + 'Block').hidden = simple;
  const label = simple ? 'Промпт' : 'Итоговый промпт';
  prompt.labels[0].textContent = label;
  prompt.placeholder = simple
    ? 'Введите промпт или выберите карточку в нижней панели'
    : 'Собирается из базового промпта, стиля, персонажа, сцены и окружения';
  const toggle = $('plainPromptBlock').querySelector('.blockToggle');
  toggle.title = 'Развернуть или свернуть ' + label.toLowerCase();
  toggle.setAttribute('aria-label', toggle.title);
  promptTags.refresh(...plainPositiveIds);
  cardDeck.promptCards.refreshView();
}
function withoutBase(text) {
  const base = joinPrompt($('plainBasePrompt').value);
  if (!base) return text;
  if (text === base) return '';
  if (!text.startsWith(base)) return text;
  const rest = text.slice(base.length);
  return /^[,\n]/.test(rest) ? rest.replace(/^[,\s]+/, '') : text;
}
function enterSimple(origin = $('plainPrompt').value) {
  const prompt = $('plainPrompt');
  prompt.value = withoutBase(prompt.value);
  setPlainView(withoutBase(origin));
}
function hasBuilderDetails() {
  return builderFields.some((id) => id !== 'plainScene' && $(id).value.trim());
}
function builderText() {
  return joinPrompt(...builderFields.map((id) => $(id).value));
}
function enterBuilder(text, transfer = false) {
  if (transfer) {
    for (const id of builderFields) $(id).value = id === 'plainScene' ? text : '';
  }
  $('plainPrompt').value = plainPositive({ plainPrompt: text });
  setPlainView(null);
  host.changed();
}
$('plainSimple').onclick = () => {
  if (simpleView()) return;
  enterSimple();
  unfold($('plainPrompt'));
};
$('plainBuilder').onclick = () => {
  if (!simpleView()) return;
  const text = $('plainPrompt').value;
  if (text === simpleOrigin || text === builderText()) {
    enterBuilder(text);
    return;
  }
  if (cardDeck.promptCards.toBuilder()) return;
  if (!hasBuilderDetails()) {
    enterBuilder(text, true);
    return;
  }
  $('plainTransfer').returnValue = 'cancel';
  $('plainTransfer').showModal();
};
$('plainTransfer').onclose = () => {
  const action = $('plainTransfer').returnValue;
  if (action === 'scene') enterBuilder($('plainPrompt').value, true);
  if (action === 'restore') enterBuilder(simpleOrigin);
};
function joinPrompt(...values) {
  return values
    .map((s) => s.trim().replace(/^[,\s]+|[,\s]+$/g, ''))
    .filter(Boolean)
    .reduce((text, part) => text + (text ? (/[.!?]$/.test(text) ? '\n' : ', ') : '') + part, '');
}
function plainPositive(overrides = {}) {
  if (overrides.plainPrompt != null) {
    const base = $('plainBasePrompt').value;
    return joinPrompt(base) ? joinPrompt(base, overrides.plainPrompt) : overrides.plainPrompt;
  }
  return joinPrompt(...plainBlocks.map((id) => overrides[id] ?? $(id).value));
}
function plainInsertion(id, addition) {
  const field = $(simpleView() ? 'plainPrompt' : id),
    current = field.value;
  let value = current,
    caret = current.length;
  const tags = joinPrompt(addition);
  if (tags) {
    if (simpleView()) {
      // Keep the surrounding text, including line breaks, weights and alternative groups.
      const pos = field.classList.contains('viewAsTags') ? current.length : field.selectionEnd;
      const inside = splitPromptTags(current).find((t) => t.start < pos && pos < t.end);
      const at = inside?.end ?? pos,
        left = current.slice(0, at),
        right = current.slice(at);
      const before =
        !left.trim() || /[,\n]\s*$/.test(left)
          ? left.endsWith(',')
            ? ' '
            : ''
          : /[.!?]\s*$/.test(left)
            ? '\n'
            : ', ';
      const after = !right.trim() || /^\s*[,\n]/.test(right) ? '' : /[.!?]$/.test(tags) ? '\n' : ', ';
      const start = left + before + tags;
      value = start + after + (/[.!?]$/.test(tags) ? right.replace(/^[ \t]*,[ \t]*/, '\n') : right);
      caret = start.length;
    } else {
      value = joinPrompt(current, tags);
      caret = value.length;
    }
  }
  const full = plainPositive({ [field.id]: value });
  return { field, value, caret, over: full.length > field.maxLength };
}
function insertPlainTags({ field, value, caret }) {
  if (field.value !== value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
  unfold(field);
  field.setSelectionRange(caret, caret);
  if (!field.classList.contains('viewAsTags')) field.focus();
}
function applyModelPrompt() {
  const field = $('plainBasePrompt');
  const base = joinPrompt(modelPrompt());
  if (field.value === base) return;
  // The builder's final text may contain edits made outside its individual blocks.
  const text = withoutBase($('plainPrompt').value);
  field.value = base;
  promptTags.refresh('plainBasePrompt');
  if (!simpleView()) rebuildPlainPrompt({ plainPrompt: text });
}
function rebuildPlainPrompt(overrides) {
  $('plainPrompt').value = plainPositive(overrides);
  cardDeck.promptCards.sync('plainPrompt');
  promptTags.refresh('plainPrompt');
}
for (const id of plainBlocks)
  $(id).addEventListener('input', () => {
    if (!simpleView()) rebuildPlainPrompt();
  });
function restoreLegacyPrompt() {
  // Older drafts kept a fourth, independent prompt. Preserve it in the scene.
  const extra = $('plainPrompt').value;
  if (extra.trim()) {
    const field = $(plainPositive() ? 'plainScene' : 'plainBasePrompt');
    field.value = joinPrompt(field.value, extra);
  }
  rebuildPlainPrompt();
}
function manualFields() {
  const data = Object.fromEntries(new FormData($('plainForm')));
  data.base_prompt = $('plainBasePrompt').value;
  if (simpleView() && data.prompt !== builderText()) {
    data.prompt_parts = ['', '', data.prompt];
    data.environment = '';
  } else {
    data.prompt_parts = plainPartIds.map((id) => $(id).value);
    data.environment = $('plainEnvironment').value;
  }
  if (simpleView()) data.prompt = plainPositive({ plainPrompt: data.prompt });
  return data;
}
const recipeSettings = [
  'seed',
  'w',
  'h',
  'steps',
  'guidance',
  'scale',
  'denoise',
  'refine',
  'upscaler',
  'mode',
  'refine_prompt',
];
function fillManual(recipe, picture) {
  const form = $('plainForm');
  form.reset();
  for (const name of recipeSettings) {
    restoreField(form.elements.namedItem(name), recipe[name]);
  }
  initLoras(plainHiresLoras, recipe.hires_loras || []);
  plainHiresLoras.querySelector('details').open = !!recipe.hires_loras?.length;
  $('plainReplace').checked = !!recipe.replace_loras;
  $('overrideBox').open = !!recipe.refine_prompt;
  promptTags.refresh('plainOverride');
  fillManualEditor(recipe, picture);
  refreshPlainCount();
  updateManualMode();
}
// The right-hand settings also belong to plainForm. Only a full recipe should reset them.
function fillManualEditor(recipe, picture) {
  $('cnAuto').checked = $('cnAuto').defaultChecked;
  cnReset(recipe.controls);
  references.restore(recipe.moss_edit, recipe.krea_face, recipe.moss_face);
  $('plainNeg').value = recipe.negative ?? '';
  const parts = recipe.prompt_parts;
  if (parts?.length === plainPartIds.length) {
    $('plainBasePrompt').value = recipe.base_prompt ?? '';
    plainPartIds.forEach((id, i) => ($(id).value = parts[i]));
    $('plainEnvironment').value = recipe.environment ?? '';
    $('plainPrompt').value = recipe.manual_prompt ?? recipe.prompt ?? '';
  } else {
    for (const id of plainBlocks) $(id).value = '';
    $('plainPrompt').value = recipe.prompt ?? '';
    if (parts?.length === 4) [...plainPartIds, 'plainPrompt'].forEach((id, i) => ($(id).value = parts[i]));
    restoreLegacyPrompt();
  }
  initLoras(plainLoras, recipe.loras || []);
  plainLoras.querySelector('details').open = !!recipe.loras?.length;
  showPlainSource(
    picture ? { file: picture.file, series: picture.series } : null,
    picture ? frameDate(picture) + ' · Seed ' + recipe.seed : '',
    recipe.warning
  );
  $('plainError').textContent = $('plainStatus').textContent = '';
  plainInitialized = true;
  if (simpleView()) enterSimple();
  else setPlainView(null);
  promptTags.refresh('plainNeg');
}
function showPlainSource(picture, label, warning = '') {
  sourceFrames.plain = picture;
  const thumb = $('plainThumb'),
    info = $('plainReferenceInfo');
  $('plainRef').hidden = $('plainZoom').hidden = thumb.hidden = !picture;
  if (picture) thumb.src = picture.source ? cnUrl(picture.source) : pictureUrl(picture);
  else thumb.removeAttribute('src');
  thumb.alt = label || 'Исходный кадр';
  $('plainSource').textContent = label;
  $('plainWarning').textContent = warning;
  info.textContent = picture?.info || '';
  info.hidden = !info.textContent;
}
function openReferenceTab({ source, name, recipe }) {
  host.createGeneration({
    engine: engineValues(),
    fromReference: { source, name, prompt: recipe.prompt || '' },
  });
}
function fillReference({ prompt, source, name }) {
  fillManualEditor({ prompt, prompt_parts: ['', '', prompt] });
  refreshPlainCount();
  updateManualMode();
  showPlainSource({ source }, name || 'Референс');
}
async function loadRecipe(picture, toLab = false, only = false) {
  if (!picture) return;
  const version = ++recipeVersion;
  $('repeatError').textContent = '';
  try {
    const recipe = await call('picture/recipe', {
      series: picture.series,
      file: picture.file,
      trash: !!picture.trash,
    });
    if (version !== recipeVersion) return;
    if (only && (!recipe.lab_source || recipe.mode !== 'base'))
      throw Error('Выберите исходный кадр без Upscale.');
    if (recipe.backend === 'comfy' && !$('checkpoint').disabled) {
      restoreEngine(recipe.prompt_profile ? { ...recipe, prompt_auto: false } : recipe, {
        includeSampler: true,
      });
      refreshEngine();
      refreshControls();
    }
    if (toLab) fillLab(recipe, picture, only || recipe.lab_prompt != null);
    else fillManual(recipe, picture);
    for (const id of ['detail', 'gallery']) if ($(id).open) $(id).close();
    switchMode(toLab ? 2 : 1);
    const prompt = $(toLab ? 'labPrompt' : 'plainPrompt');
    unfold(prompt);
    $('workspace').scrollTop = 0;
    prompt.focus({ preventScroll: true });
    prompt.setSelectionRange(0, 0);
  } catch (e) {
    if ($('detail').open) frameMessage(e.message);
    else if ($('gallery').open) $('galleryStatus').textContent = e.message;
    else $('repeatError').textContent = e.message;
  }
}
$('plainZoom').onclick = () => cnView($('plainThumb'));
$('plainThumb').onerror = () => {
  $('plainZoom').hidden = $('plainThumb').hidden = true;
};
$('plainMode').onchange = updateManualMode;
$('plainReset').onclick = () => {
  const base = $('plainBasePrompt').value;
  fillManualEditor({
    base_prompt: base,
    prompt_parts: plainPartIds.map(() => ''),
    prompt: joinPrompt(base),
  });
  unfold($('plainPrompt'));
  $('plainPrompt').focus();
};
$('repeatTask').onclick = () => loadRecipe(taskMeta.result);
$('labTask').onclick = () => loadRecipe(taskMeta.result, true);
function pickLabSource() {
  $('gallery').dataset.pick = 'lab';
  $('galleryTitle').textContent = 'Выберите кадр первого прохода';
  return openGallery();
}
$('labPick').onclick = pickLabSource;
$('labThumb').onerror = () => {
  $('labThumb').hidden = true;
};
$('plainForm').onsubmit = async (event) => {
  event.preventDefault();
  if (manualSending || $('plainStart').disabled) return;
  const data = manualFields();
  if (!data.prompt.trim()) {
    $('plainError').textContent = 'Заполните итоговый промпт.';
    return;
  }
  if (data.prompt.length > $('plainPrompt').maxLength) {
    $('plainError').textContent = 'Сократите общий промпт до 16 000 знаков.';
    return;
  }
  const loras = readLoras(plainLoras);
  data.loras = loras;
  if (data.mode === 'upscale') {
    data.hires_loras = readLoras(plainHiresLoras);
    data.replace_loras = $('plainReplace').checked;
  }
  manualSending = true;
  projectControls();
  $('plainStart').disabled = true;
  $('plainStatus').textContent = 'Отправляю запрос…';
  $('plainError').textContent = '';
  try {
    references.apply(data);
    if (!$('cnEnabled').disabled && $('cnEnabled').checked)
      data.controls = cnCards()
        .map((c) => c.values())
        .filter(Boolean);
    const result = await call('manual/start', { ...data, ...connection() });
    $('plainStatus').textContent = '';
    applyTask(result);
    showTask();
  } catch (e) {
    $('plainError').textContent = e.message;
    $('plainStatus').textContent = '';
  } finally {
    manualSending = false;
    projectControls();
    $('labStart').disabled = $('plainStart').disabled = false;
    syncShell();
  }
};
async function init() {
  projectBusy = true;
  projectControls();
  try {
    // Restored tabs own their text, including empty strings.
    const record = host.project;
    const initial =
      host.draft?.engine || host.preferredEngine || record?.form?.engine || (await call('engine/get'));
    initialDefaults = initial.defaults;
    restoreEngine(initial, { includeSampler: true });
    if (!host.draft?.form) {
      const base = joinPrompt(modelPrompt());
      $('template').value = base;
      $('labPrompt').value = base;
      fillManual({ prompt: base });
    }
    refreshEngine(30);
    await execute('state');
    if (!host.preferredEngine && !host.draft?.engine && !host.creating) host.rememberEngine(engineValues());
    if (record && workspace.randomizerDefaults) {
      bindProject(record);
      savedForm = JSON.stringify(projectForm());
      projectMessage('Вкладка открыта со стандартными настройками рандомайзера.');
    } else if (record) {
      if (!host.first || !state.total || !sameProject(state)) {
        applyProject(record);
        return;
      }
      bindProject(record);
      savedForm = JSON.stringify({
        engine: record.form.engine || engineValues(),
        ...Object.fromEntries(formFields.map((id) => [id, record.form[id] ?? ''])),
        ...Object.fromEntries(
          [
            ...editorIds,
            ...Object.keys(cardDeck.snapshot()),
            'scenes',
            'global_loras',
            'randomize_loras',
            'hires_loras',
          ].map((id) => [id, record.form[id]])
        ),
        size_pool: record.form.size_pool ?? {
          enabled: false,
          formats: defaultFormats.map(([w, h]) => ({ enabled: true, w: String(w), h: String(h) })),
        },
        batchReplace: !!record.form.batchReplace,
        batchOverride: record.form.batchOverride || '',
        enabled: record.form.enabled,
      });
      projectMessage('Показаны настройки последнего запуска.');
    } else {
      savedForm = JSON.stringify(projectForm());
      projectMessage(
        'Сохраните промпты, сцены и настройки под своим названием. Последний проект откроется при запуске.'
      );
    }
    validatePrompts();
  } catch (e) {
    projectMessage(e.message, true);
  } finally {
    projectBusy = false;
    projectControls();
    if (!taskTimer) poll();
  }
}
// Hide only the content. The underlying inputs stay enabled and retain their values.
function foldable(id, label) {
  const block = $(id),
    head = block.firstElementChild;
  head.classList.add('blockHead');
  block.classList.add('foldable');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'blockToggle';
  function set(folded) {
    block.classList.toggle('folded', folded);
    button.setAttribute('aria-expanded', String(!folded));
    button.title = (folded ? 'Развернуть ' : 'Свернуть ') + label;
    button.setAttribute('aria-label', button.title);
  }
  button.onclick = () => {
    set(!block.classList.contains('folded'));
    if (workspace.ready) parent.remember('fold.' + id, block.classList.contains('folded'));
    if (
      !catalog &&
      !block.classList.contains('folded') &&
      (id === 'globalLoraBlock' || id === 'hiresLoraBlock')
    )
      loadLoras();
    if (!block.classList.contains('folded') && block.classList.contains('editor'))
      measure(block.querySelector('textarea').id);
  };
  head.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.target.closest('button,input,select,textarea,a,[role=button]')) return;
    const label = e.target.closest('label');
    if (label && label.control?.tagName !== 'TEXTAREA') return;
    e.preventDefault();
    button.click();
  });
  foldRenderers.set(id, set);
  set(parent.readPref('fold.' + id, block.classList.contains('folded')));
  (head.querySelector('h1,h2,h3') || head).prepend(button);
  prepareBlock(block);
}
function unfold(element) {
  for (let node = element; node; node = node.parentElement) {
    if (node.classList.contains('folded')) node.querySelector('.blockToggle').click();
  }
}
for (const [id, title] of Object.entries({
  mainEdit: 'базовый промпт',
  negativeEdit: 'общий негативный промпт',
  launchBlock: 'запуск',
  task: 'текущую задачу',
  seriesParams: 'параметры генерации',
  globalLoraBlock: 'общие LoRA',
  hiresLoraBlock: 'LoRA для Upscale',
  formatBlock: 'параметры кадра',
  hiGroup: 'обработку кадра',
  plainParams: 'параметры кадра',
  plainReferences: 'референсы',
  plainControl: 'ControlNet',
  plainModeBox: 'обработку кадра',
  labText: 'тест LoRA',
  labParams: 'параметры кадра',
  labOptions: 'варианты LoRA',
  labControl: 'ControlNet в тесте',
  labModeBox: 'обработку кадра',
  labOutput: 'сравнение',
  vidLoras: 'LoRA для видео',
}))
  foldable(id, title);
for (const id of [...plainPositiveIds, 'plainNeg', 'labPrompt', 'labNeg']) {
  const field = $(id),
    label = field.labels[0];
  const block = document.createElement('div'),
    head = document.createElement('div');
  block.className = 'promptBlock';
  block.id = id + 'Block';
  if (id === 'plainNeg') block.classList.add('folded');
  label.before(block);
  label.classList.remove('gap');
  head.append(label);
  block.append(head, field);
  foldable(block.id, label.textContent.toLowerCase());
}
document.addEventListener(
  'invalid',
  (e) => {
    unfold(e.target);
    for (let el = e.target.parentElement; el; el = el.parentElement)
      if (el.tagName === 'DETAILS') el.open = true;
  },
  true
);
const labUI = mountLab({
  unfold,
  pickLabSource,
  describeSize,
  readLoras,
  initLoras,
  sourceFrames,
  recipeSettings,
  restoreField,
  cnReset,
  labHiresLoras,
  pictureUrl,
  frameDate,
  loraCaption,
  manualFields,
  plainLoras,
  plainHiresLoras,
  cnCards,
  switchMode,
  projectControls,
  call,
  connection,
  applyTask,
  showTask,
  syncShell,
  loadRecipe,
  get promptTags() {
    return promptTags;
  },
  get manualSending() {
    return manualSending;
  },
  get taskMeta() {
    return taskMeta;
  },
  set manualSending(value) {
    manualSending = value;
  },
  maxWeight: config.loraMax,
});
const { labSummary, updateLabMode, updateComparison, addVariant, fillLab, setLabStage } = labUI;
const videoUI = mountVideo({
  token,
  switchMode,
  pictureUrl,
  call,
  syncShell,
  openGallery,
  applyTask,
  get host() {
    return host;
  },
  get taskMeta() {
    return taskMeta;
  },
  get projectBusy() {
    return projectBusy;
  },
  get pictureBusy() {
    return galleryUI.pictureBusy;
  },
});
updateLabMode();
const { cardDeck } = mountCards({
  references,
  openReferenceTab,
  cnView,
  frameMessage,
  scheduleValidation,
  call,
  readLoras,
  plainLoras,
  initLoras,
  joinPrompt,
  unfold,
  plainPositiveIds,
  plainPositive,
  builderFields,
  builderText,
  hasBuilderDetails,
  rebuildPlainPrompt,
  setPlainView,
  sceneRows,
  editScene,
  readScene,
  addScene,
  labelScenes,
  refreshInherited,
  switchMode,
  editLibraryScene,
  standalonePose,
  kindTitle,
  cnUrl,
  libraryProject,
  disposeScene,
  markChanges,
  groupEnd,
  blockOptions,
  plainInsertion,
  cnCards,
  applyControlSets,
  insertPlainTags,
  controlsUI,
  libBusy,
  builder,
  leaveSetEditor,
  openPoseMaker,
  openLibrary,
  builderData,
  sceneSetLimit,
  styleOptions,
  loadStyleLoras,
  get loraCatalog() {
    return catalog?.architecture === modelState.architecture ? catalog : null;
  },
  loadLoras,
  get modelLabel() {
    return engineCatalog?.profiles?.[$('checkpoint').value]?.label || modelState.architecture;
  },
  galleryFrames,
  pictureUrl,
  get modelState() {
    return modelState;
  },
  get host() {
    return host;
  },
  get simpleView() {
    return simpleView;
  },
  get promptTags() {
    return promptTags;
  },
  get studioModeIndex() {
    return workspace.studioModeIndex;
  },
  get animadex() {
    return animadex;
  },
  get styleCatalog() {
    return styleCatalog;
  },
  set styleCatalog(value) {
    styleCatalog = value;
  },
  get styleLoraRev() {
    return styleLoraRev;
  },
  set styleLoraRev(value) {
    styleLoraRev = value;
  },
  token,
});
const retouch = mountRetouch({
  engineValues,
  modelMissing: (name) => engineCatalog && !engineCatalog.checkpoints.includes(name),
  restoreModel(engine) {
    if (!engine?.checkpoint) return;
    const active = engineValues();
    if (Object.keys(engine).every((key) => key === 'backend' || engine[key] === active[key])) return;
    // Apply the frame to this tab without changing defaults for new tabs.
    restoreEngine(engine, { includeSampler: true });
    refreshEngine();
  },
  readLoras: () => readLoras(rtLoras),
  initLoras: (entries) => initLoras(rtLoras, entries),
  token,
  call,
  cnUrl,
  connection,
  applyTask,
  pictureUrl,
  switchMode,
  openGallery,
  get host() {
    return host;
  },
});
const workspace = mountWorkspace({
  retouch,
  references,
  showPlainSource,
  fillReference,
  refreshUpscalers,
  refreshEngine,
  loadLoras,
  videoUI,
  galleryUI,
  cardDeck,
  switchMode,
  applyTask,
  poll,
  layoutUI,
  bindProject,
  projectControls,
  syncEnginePanel,
  updateThemeTitle,
  dirty,
  sceneProcessing,
  cnCards,
  frameUnit,
  sameProject,
  saveProject,
  openGallery,
  openUpscale,
  frameKey,
  call,
  clearUndo,
  offerUndo,
  timeLabel,
  pictureUrl,
  setThumbnail,
  updateComparison,
  resizeBlock,
  editorIds,
  unfold,
  plainPositiveIds,
  projectForm,
  sourceFrames,
  engineValues,
  plainLoras,
  plainHiresLoras,
  labHiresLoras,
  readLoras,
  labUI,
  enterSimple,
  setPlainView,
  updateManualMode,
  restoreDrafts,
  restoreLegacyPrompt,
  plainBlocks,
  initLoras,
  addVariant,
  cnField,
  cnTargets,
  cnAddCard,
  cnSummary,
  refresh,
  refreshInherited,
  refreshPlainCount,
  setLabStage,
  refreshCounts,
  scheduleValidation,
  markChanges,
  savedHeights,
  heightRenderers,
  foldRenderers,
  formFields,
  globalLoras,
  hiresLoras,
  formatData,
  fillManual,
  restoreFormats,
  get recipeVersion() {
    return recipeVersion;
  },
  set recipeVersion(value) {
    recipeVersion = value;
  },
  get animadex() {
    return animadex;
  },
  get modelHub() {
    return modelHub;
  },
  get manualSending() {
    return manualSending;
  },
  get pending() {
    return pending;
  },
  get taskRevision() {
    return taskRevision;
  },
  set taskRevision(value) {
    taskRevision = value;
  },
  get taskTimer() {
    return taskTimer;
  },
  set taskTimer(value) {
    taskTimer = value;
  },
  get projectBusy() {
    return projectBusy;
  },
  get savedName() {
    return savedName;
  },
  get simpleOrigin() {
    return simpleOrigin;
  },
  get promptDrafts() {
    return promptDrafts;
  },
  get promptTags() {
    return promptTags;
  },
  get plainInitialized() {
    return plainInitialized;
  },
  get savedForm() {
    return savedForm;
  },
  set savedForm(value) {
    savedForm = value;
  },
  token,
});
const {
  host,
  resetStage,
  deferredModels,
  showProjects,
  copyPreferences,
  randomizerFields,
  prefKey,
  projectsDialog,
  studioTask,
  seedOf,
  studioMode,
  restorePreferences,
  restoreTab,
  tabText,
  studioReady,
} = workspace;
const { animadex } = mountAnimadex({
  cardDeck,
  call,
  get host() {
    return host;
  },
  token,
});
mountTagger({
  cardDeck,
  editLibraryScene,
  pixelSide,
  syncShell,
  get promptTags() {
    return promptTags;
  },
  get limits() {
    return limits;
  },
  get host() {
    return host;
  },
  token,
});
const { promptDrafts } = mountAssistant({
  plainBlocks,
  prefKey,
  openEngineSettings,
  call,
  splitPromptTags,
  plainPositive,
  cardDeck,
  sceneRows,
  readScene,
  engineValues,
  unfold,
  restoreField,
  joinPrompt,
  insertPlainTags,
  get host() {
    return host;
  },
  get studioModeIndex() {
    return workspace.studioModeIndex;
  },
  get simpleView() {
    return simpleView;
  },
  styles: config.styles,
});
const { promptTags } = mountPromptTags({
  resizeBlock,
  unfold,
  plainPositiveIds,
  editorIds,
  get host() {
    return host;
  },
});
const { modelHub } = mountModelCatalog({
  references,
  call,
  engineMsg,
  componentLabels,
  modelSize,
  saveEngine,
  refreshEngine,
  videoUI,
  get host() {
    return host;
  },
  get modelName() {
    return modelName;
  },
  get modelState() {
    return modelState;
  },
  token,
});

document.documentElement.dataset.theme = parent.document.documentElement.dataset.theme;
mountHints(document);
updateThemeTitle();
init().then(async () => {
  restorePreferences();
  if (!host.draft?.form) {
    const record = storedModel(modelName);
    const pristine = !dirty();
    if (record) applyModelFields(record, null, !!host.project || !!state.total);
    else if (initialDefaults && modelState.prompt_profile !== 'legacy') {
      const existing = Object.fromEntries(modelFields.map((id) => [id, parent.readPref(prefKey(id))]));
      applyModelFields({ fields: existing }, initialDefaults, !!host.project || !!state.total);
    }
    if (pristine) savedForm = JSON.stringify(projectForm());
  }
  await restoreTab(host.draft);
  modelReady = true;
  promptTags.refresh(...tabText);
  studioReady();
});
