import { $ } from './dom.js';

export function mountReferences({ token, changed, unfold, call, watchDownload }) {
  const panel = $('plainReferences'),
    enabled = $('refEnabled'),
    list = $('refList'),
    add = $('refAdd'),
    file = $('refFile'),
    weight = $('refWeight'),
    error = $('refError'),
    download = $('refDownload');
  const max = 4;
  let images = [],
    replacing = null,
    busy = false,
    version = 0,
    status,
    transfer;

  function showModel(architecture, state) {
    panel.hidden = architecture !== 'moss_image';
    status = state;
    download.hidden = status !== 'missing' || !!transfer;
    $('refStatus').textContent =
      transfer ||
      {
        installed: 'LoRA установлена',
        missing: 'Нет LoRA',
        invalid: 'Проверьте файл в References/MOSS-Image',
      }[status] ||
      'Проверка…';
  }
  download.onclick = async () => {
    download.disabled = true;
    error.textContent = '';
    try {
      await call('model-catalog/install-moss-edit');
      watchDownload();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      download.disabled = false;
    }
  };
  function updateTransfer(state) {
    if (state.name !== 'moss_image_edit_lora_rank_64_bf16.safetensors') return;
    transfer = ['running', 'stopping'].includes(state.phase)
      ? state.message + ' · ' + Math.floor((100 * state.done) / state.total) + '%'
      : '';
    if (state.phase === 'error' || state.phase === 'cancelled') error.textContent = state.message;
    showModel(panel.hidden ? '' : 'moss_image', state.phase === 'done' ? 'installed' : status);
  }
  function summary() {
    $('refSummary').textContent = busy ? 'Загрузка…' : images.length + ' / ' + max;
    $('refValue').value = Number(weight.value).toFixed(2);
    add.disabled = busy || images.length >= max;
    list.inert = busy;
    $('refHint').hidden = images.length >= max;
  }
  function pick(item = null) {
    replacing = item;
    file.multiple = !item;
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
  async function upload(files, item = null) {
    if (busy || !files.length || (item && !images.includes(item))) return;
    unfold(panel);
    if (!item && images.length + files.length > max) {
      error.textContent = 'Для MOSS-Image можно выбрать до четырёх фото.';
      return;
    }
    const ticket = ++version;
    busy = true;
    summary();
    error.textContent = '';
    try {
      for (const body of files) {
        const response = await fetch('/control/process/ready', {
          method: 'POST',
          headers: { 'X-Session': token },
          body,
        });
        const result = await response.json();
        if (ticket !== version) return;
        if (!response.ok) throw Error(result.message);
        if (item) item.source = result.source;
        else {
          if (!images.length) enabled.checked = true;
          images.push({ source: result.source, role: 'identity' });
        }
        render();
        changed();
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
  weight.oninput = summary;
  weight.onchange = changed;
  enabled.onchange = () => {
    if (enabled.checked && !images.length) unfold(panel);
    error.textContent = '';
    changed();
  };
  function snapshot() {
    return { enabled: enabled.checked, images: structuredClone(images), weight: Number(weight.value) };
  }
  function restore(data) {
    ++version;
    busy = false;
    images = structuredClone(data?.images || []);
    enabled.checked = data?.enabled ?? !!images.length;
    weight.value = data?.weight ?? 1;
    error.textContent = '';
    render();
  }
  function apply(data) {
    if (panel.hidden) return;
    if (busy) throw Error('Дождитесь загрузки референсов.');
    if (!enabled.checked) return;
    if (!images.length || status !== 'installed') {
      unfold(panel);
      throw Error(
        !images.length
          ? 'Добавьте референс или снимите флажок «Применять».'
          : 'Проверьте установку MOSS-Image Edit LoRA в разделе «Референсы».'
      );
    }
    data.moss_edit = { images: structuredClone(images), weight: Number(weight.value) };
  }
  return { showModel, updateTransfer, snapshot, restore, apply };
}
