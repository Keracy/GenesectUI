import { $ } from './dom.js';

export async function prepareReference(token, body) {
  if (body.size > 32 * 1024 * 1024) throw Error('Выберите файл размером до 32 МБ.');
  const response = await fetch('/control/process/ready', {
    method: 'POST',
    headers: { 'X-Session': token },
    body,
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.message);
  return result.source;
}

export function mountReferences({ token, changed, unfold, call, watchDownload }) {
  const panel = $('plainReferences'),
    enabled = $('refEnabled'),
    list = $('refList'),
    add = $('refAdd'),
    file = $('refFile'),
    weight = $('refWeight'),
    mode = $('mossRefMode'),
    adapter = $('refAdapter'),
    boost = $('refBoost'),
    error = $('refError'),
    download = $('refDownload');
  const mossHelp = $('refHelp').textContent,
    mossSettings = $('refSettings').textContent;
  let images = [],
    krea = false,
    mossMode = 'edit',
    drafts = {},
    adapters = {},
    replacing = null,
    busy = false,
    version = 0,
    transfer;

  function portrait() {
    return krea || mossMode === 'face';
  }
  function draftKey() {
    return krea ? 'kreaFace' : portrait() ? 'mossFace' : 'mossEdit';
  }
  function current() {
    return adapters[krea ? adapter.value : draftKey()];
  }
  function showStatus() {
    const item = current(),
      active = transfer && transfer.name === item?.name;
    download.hidden = item?.status !== 'missing' || !!active;
    download.disabled = !!transfer;
    const fast = !krea && portrait();
    if (item)
      download.textContent =
        (fast ? 'Скачать адаптер · ' : 'Скачать LoRA · ') + Math.round(item.size / 1e6) + ' МБ';
    $('refStatus').textContent =
      (active && transfer.text) ||
      {
        installed: fast ? 'Адаптер установлен' : 'LoRA установлена',
        missing: fast ? 'Нет адаптера' : 'Нет LoRA',
        invalid: 'Проверьте файл в References/' + (krea ? 'Krea2' : 'MOSS-Image'),
      }[item?.status] ||
      'Проверка…';
  }
  function showAdapter() {
    const identity = krea && adapter.value === 'identity_v2';
    const face = portrait();
    mode.value = mossMode;
    $('mossRefModeRow').hidden = krea;
    $('refTitle').textContent = face ? 'Референс лица' : 'Референсы';
    $('refModel').textContent = krea ? 'Свободная генерация' : face ? 'MOSS Ref Fast V2' : 'MOSS-Image Edit';
    $('refAdapterRow').hidden = !krea;
    $('refWeightLabel').textContent = face ? 'Вес адаптера' : 'Вес Edit LoRA';
    $('refSettings').textContent = krea
      ? 'Krea 2 Turbo · 8 шагов · Guidance 1 · Euler · Simple'
      : face
        ? 'Начните с веса 1. Если на снимок переходит одежда, обрежьте портрет ближе к лицу.'
        : mossSettings;
    $('refHint').textContent = face
      ? 'Перетащите фото сюда или вставьте из буфера обмена.'
      : 'До 4 фото. Перетащите их сюда или вставьте из буфера обмена.';
    file.multiple = !face;
    $('refBoostRow').hidden = $('refLicense').hidden = !identity;
    $('refHelp').textContent = face
      ? 'Добавьте портрет одного человека по плечи. Позу, одежду и фон опишите в промпте.'
      : mossHelp;
    showStatus();
  }
  function showModel(architecture, catalog) {
    panel.hidden = !['moss_image', 'krea2'].includes(architecture);
    if (catalog) {
      adapters = {
        mossEdit: {
          name: 'moss_image_edit_lora_rank_64_bf16.safetensors',
          status: catalog.moss_edit,
          size: 297382216,
        },
        mossFace: catalog.moss_face,
        ...catalog.krea_face,
      };
    }
    if (panel.hidden) return;
    if (krea !== (architecture === 'krea2')) {
      drafts = snapshot();
      krea = architecture === 'krea2';
      loadDraft();
    }
    showAdapter();
    summary();
  }
  mode.onchange = () => {
    drafts = snapshot();
    mossMode = mode.value;
    loadDraft();
    changed();
  };
  adapter.onchange = () => {
    error.textContent = '';
    showAdapter();
    changed();
  };
  download.onclick = async () => {
    download.disabled = true;
    error.textContent = '';
    try {
      const state = krea
        ? await call('model-catalog/install-krea-face', { adapter: adapter.value })
        : await call('model-catalog/install-moss-' + mossMode);
      updateTransfer(state);
      watchDownload();
    } catch (e) {
      error.textContent = e.message;
      download.disabled = false;
    }
  };
  function updateTransfer(state) {
    const item = Object.values(adapters).find((entry) => entry && entry.name === state.name);
    if (!item) return;
    transfer = ['running', 'stopping'].includes(state.phase)
      ? { name: state.name, text: state.message + ' · ' + Math.floor((100 * state.done) / state.total) + '%' }
      : null;
    if (state.phase === 'done') item.status = 'installed';
    if (current() === item && ['error', 'cancelled'].includes(state.phase)) error.textContent = state.message;
    showStatus();
  }
  function summary() {
    const max = portrait() ? 1 : 4;
    $('refBoostValue').value = Number(boost.value).toFixed(1);
    add.textContent = portrait() ? '+ Добавить портрет' : '+ Добавить референс';
    add.hidden = portrait() && images.length > 0;
    $('refSummary').textContent = busy ? 'Загрузка…' : images.length + ' / ' + max;
    $('refValue').value = Number(weight.value).toFixed(2);
    add.disabled = busy || images.length >= max;
    $('refLibrary').disabled = busy || (!portrait() && images.length >= max);
    $('refLibrary').textContent = add.hidden ? 'Заменить из библиотеки' : 'Из библиотеки';
    list.inert = busy;
    $('refHint').hidden = images.length >= max;
  }
  function pick(item = null) {
    replacing = item;
    file.multiple = !portrait() && !item;
    file.click();
  }
  function render() {
    list.replaceChildren();
    images.forEach((item, index) => {
      const row = $('refTemplate').content.firstElementChild.cloneNode(true),
        img = row.querySelector('img'),
        role = row.querySelector('select');
      img.alt = 'Референс ' + (index + 1);
      img.src = '/control/' + token + '/' + item.source;
      row.querySelector('span').textContent = img.alt + ' · Назначение';
      role.closest('label').hidden = portrait();
      role.value = item.role;
      role.onchange = () => {
        item.role = role.value;
        changed();
      };
      row.querySelector('.refReplace').onclick = () => pick(item);
      row.querySelector('.refRemove').onclick = () => {
        images.splice(index, 1);
        if (!images.length) enabled.checked = false;
        error.textContent = '';
        render();
        changed();
      };
      list.append(row);
    });
    summary();
  }
  function setImage(source, item) {
    if (item) item.source = source;
    else {
      if (!images.length) enabled.checked = true;
      images.push({ source, role: 'identity' });
    }
    render();
    changed();
  }
  function useReference(source) {
    if (panel.hidden || $('refLibrary').disabled) return;
    unfold(panel);
    error.textContent = '';
    setImage(source, portrait() ? images[0] : null);
  }
  async function upload(files, item = null) {
    if (busy || !files.length || (item && !images.includes(item))) return;
    unfold(panel);
    if (portrait()) item = images[0];
    const limit = portrait() || item ? 1 : 4 - images.length;
    if (files.length > limit) {
      error.textContent =
        portrait() || item ? 'Выберите одно фото.' : 'Для MOSS-Image можно выбрать до четырёх фото.';
      return;
    }
    const ticket = ++version;
    busy = true;
    summary();
    error.textContent = '';
    try {
      for (const body of files) {
        const source = await prepareReference(token, body);
        if (ticket !== version) return;
        setImage(source, item);
      }
    } catch (e) {
      if (ticket === version) error.textContent = e.message;
    } finally {
      if (ticket === version) {
        busy = false;
        summary();
      }
    }
  }
  add.onclick = () => pick();
  file.onchange = () => {
    upload([...file.files], replacing);
    file.value = '';
  };
  panel.ondragover = (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    panel.classList.add('dragging');
  };
  panel.ondragleave = (e) => {
    if (!panel.contains(e.relatedTarget)) panel.classList.remove('dragging');
  };
  panel.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    panel.classList.remove('dragging');
    upload([...e.dataTransfer.files]);
  };
  document.addEventListener('paste', (e) => {
    if (
      panel.hidden ||
      $('manualPanel').hidden ||
      panel.classList.contains('folded') ||
      document.querySelector('dialog[open]') ||
      e.defaultPrevented
    )
      return;
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    upload(files);
  });
  weight.oninput = boost.oninput = summary;
  weight.onchange = boost.onchange = changed;
  enabled.onchange = () => {
    if (enabled.checked && !images.length) unfold(panel);
    error.textContent = '';
    changed();
  };
  function settings() {
    const data = { images: structuredClone(images), weight: Number(weight.value) };
    if (krea) {
      data.adapter = adapter.value;
      if (adapter.value === 'identity_v2') data.ref_boost = Number(boost.value);
    } else if (portrait()) data.adapter = 'ref_fast_v2';
    return data;
  }
  function snapshot() {
    const active = { ...settings(), enabled: enabled.checked };
    if (krea) active.ref_boost = Number(boost.value);
    return { ...drafts, mossMode, [draftKey()]: active };
  }
  function restore(mossEdit, kreaFace, mossFace, savedMode) {
    drafts = { mossEdit, kreaFace, mossFace };
    mossMode = (savedMode ?? (mossFace ? 'face' : 'edit')) === 'face' ? 'face' : 'edit';
    loadDraft();
  }
  function loadDraft() {
    const data = drafts[draftKey()];
    ++version;
    busy = false;
    replacing = null;
    images = structuredClone(data?.images || []);
    enabled.checked = data?.enabled ?? !!images.length;
    weight.value = data?.weight ?? 1;
    adapter.value = krea ? (data?.adapter ?? 'identity_v2') : 'identity_v2';
    boost.value = data?.ref_boost ?? 2;
    error.textContent = '';
    showAdapter();
    render();
  }
  function apply(data) {
    if (panel.hidden) return;
    if (busy) throw Error('Дождитесь загрузки референсов.');
    if (!enabled.checked) return;
    if (!images.length || current()?.status !== 'installed') {
      unfold(panel);
      if (!images.length) throw Error('Добавьте референс или снимите флажок «Применять».');
      throw Error(
        portrait()
          ? 'Проверьте адаптер в разделе «Референс лица».'
          : 'Проверьте установку MOSS-Image Edit LoRA в разделе «Референсы».'
      );
    }
    data[krea ? 'krea_face' : portrait() ? 'moss_face' : 'moss_edit'] = settings();
  }
  return { showModel, updateTransfer, snapshot, restore, apply, useReference };
}
