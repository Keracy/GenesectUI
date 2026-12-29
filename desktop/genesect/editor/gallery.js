import { $ } from './dom.js';
export function mountGallery(ui) {
  const {
    token,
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
  } = ui;
  let groups = [],
    pictures = [],
    page = 0,
    currentIndex = 0,
    detailVersion = 0;
  let galleryMode = 'all',
    galleryVersion = 0,
    pictureBusy = false;
  let pageSize = 1;
  const frameKey = (p) => (p ? p.series + '/' + p.file : '');
  let upscaleTarget = null,
    upscaleSending = false;
  let selectingUpscale = false;
  const selectedUpscales = new Set();
  let cursor = null;
  let navigation = 0;
  function mergePage(result, trash) {
    for (const item of result.items) {
      pictures[item.number - 1] ??= { ...item, trash };
    }
  }
  async function ensureRange(start, end) {
    const version = galleryVersion;
    const target = pictures;
    try {
      for (let index = Math.max(0, start); index < Math.min(end, target.length); index++) {
        if (target[index]) continue;
        const result = await call('gallery', {
          mode: galleryMode,
          trash: galleryMode === 'trash',
          cursor,
          offset: index,
          limit: Math.min(512, Math.max(64, end - index)),
        });
        if (version !== galleryVersion || target !== pictures || !$('gallery').open) return false;
        mergePage(result, galleryMode === 'trash');
      }
      return true;
    } catch (e) {
      if (version === galleryVersion) {
        $('galleryStatus').textContent = e.message;
        if ($('detail').open) frameMessage(e.message);
      }
      return false;
    }
  }
  async function goToPage(index, focus = false, keepScroll = false) {
    const ticket = ++navigation;
    const nextPage = Math.floor(index / pageSize);
    if (!(await ensureRange(nextPage * pageSize, (nextPage + 1) * pageSize)) || ticket !== navigation) return;
    page = nextPage;
    drawGallery(keepScroll);
    if (focus && pictures[index]) {
      lastViewed = frameKey(pictures[index]);
      revealFrame(index);
    }
  }
  const galleryPageFrames = () => pictures.slice(page * pageSize, (page + 1) * pageSize);
  function updateSelection() {
    const allowed = galleryMode !== 'trash' && !$('gallery').dataset.pick;
    const count = selectedUpscales.size,
      active = allowed && selectingUpscale;
    const button = $('galleryUpscale');
    button.hidden = !allowed;
    button.disabled = pictureBusy || $('reloadGallery').disabled || !pictures.length || (active && !count);
    button.textContent = active ? 'Upscale · ' + count : 'Upscale';
    button.title = active ? 'Настроить увеличение выбранных кадров' : 'Выбрать кадры для увеличения';
    $('upscalePage').hidden = $('cancelSelection').hidden = !active;
    $('reloadGallery').hidden = $('closeGallery').hidden = active;
    if (!active) return;
    const all = galleryPageFrames().every((p) => selectedUpscales.has(frameKey(p)));
    $('upscalePage').textContent = all ? 'Снять со страницы' : 'Выбрать страницу';
    $('galleryStatus').textContent = count ? 'Выбрано кадров · ' + count : 'Нажмите на кадры для увеличения';
    for (const card of $('galleryGrid').children) {
      const picture = pictures[Number(card.dataset.index)];
      card
        .querySelector('.thumb')
        .setAttribute('aria-pressed', String(selectedUpscales.has(frameKey(picture))));
    }
  }
  function setSelectingUpscale(on) {
    selectingUpscale = on;
    selectedUpscales.clear();
    if ($('gallery').open) drawGallery(true);
    else updateSelection();
  }
  $('galleryUpscale').onclick = () => {
    if (!selectingUpscale) {
      setSelectingUpscale(true);
      return;
    }
    openUpscale(
      pictures.filter((p) => selectedUpscales.has(frameKey(p))),
      'selection'
    );
  };
  $('cancelSelection').onclick = () => setSelectingUpscale(false);
  $('upscalePage').onclick = () => {
    const keys = galleryPageFrames().map(frameKey);
    const clear = keys.every((key) => selectedUpscales.has(key));
    for (const key of keys) clear ? selectedUpscales.delete(key) : selectedUpscales.add(key);
    updateSelection();
  };
  $('gallery').oncancel = (e) => {
    if (selectingUpscale) {
      e.preventDefault();
      setSelectingUpscale(false);
    }
  };
  function updateUpscaleSize() {
    const img = $('upscaleImage'),
      w = img.naturalWidth,
      h = img.naturalHeight;
    const scale = Math.min($('upscale-scale').valueAsNumber, 2048 / Math.max(w, h));
    const target = (n) => Math.round((n * scale) / 16) * 16;
    $('upscaleSize').textContent =
      !w || !h || !Number.isFinite(scale)
        ? ''
        : Math.max(w, h) >= 2048
          ? 'Достигнут предел Upscale в 2048 пикселей.'
          : w + ' × ' + h + ' → ' + target(w) + ' × ' + target(h);
  }
  $('upscaleImage').onload = updateUpscaleSize;
  $('upscale-scale').oninput = updateUpscaleSize;
  function showUpscaleItem(index) {
    const { items, origin } = upscaleTarget;
    const p = items[index];
    upscaleTarget.index = index;
    $('upscaleSize').textContent = '';
    $('upscaleImage').src = pictureUrl(p);
    $('upscaleCaption').textContent = 'Кадр ' + p.number + ' · Seed ' + ui.seedOf(p);
    $('upscaleBrowse').hidden = items.length === 1;
    $('upscalePosition').textContent = index + 1 + ' из ' + items.length;
    $('upscalePrev').disabled = index === 0;
    $('upscaleNext').disabled = index === items.length - 1;
    $('upscaleHint').textContent =
      items.length > 1
        ? 'Настройки применятся ко всем выбранным кадрам. Оригиналы останутся в галерее.'
        : 'Увеличенная копия появится в галерее. Оригинал сохранится.';
    $('runUpscale').textContent =
      origin === 'selection'
        ? 'В очередь · ' + items.length
        : ui.host.willQueue
          ? 'В очередь'
          : 'Запустить Upscale';
  }
  $('upscalePrev').onclick = () => showUpscaleItem(upscaleTarget.index - 1);
  $('upscaleNext').onclick = () => showUpscaleItem(upscaleTarget.index + 1);
  function openUpscale(input, origin = 'preview') {
    const items = Array.isArray(input) ? input : [input];
    if (!items[0] || $('upscaleDialog').open || upscaleSending) return;
    upscaleTarget = {
      items: items.map(({ series, file, number }) => ({ series, file, number: number ?? ui.frameIndex + 1 })),
      origin,
    };
    const entries = readLoras(hiresLoras);
    initLoras(upscaleLoras, entries);
    upscaleLoras.querySelector('details').open = entries.length > 0;
    for (const id of ['scale', 'denoise', 'refine'])
      $('upscale-' + id).value = parent.readPref('upscale-' + id, $(id).value);
    if (!$('upscale-denoise').validity.valid) $('upscale-denoise').value = '0.25';
    const method = parent.readPref('upscale-upscaler', $('upscaler').value);
    restoreField($('upscale-upscaler'), method);
    $('upscaleError').textContent = '';
    showUpscaleItem(0);
    $('upscaleDialog').showModal();
  }
  $('upscaleDialog').oncancel = (e) => {
    if (upscaleSending) e.preventDefault();
  };
  $('cancelUpscale').onclick = () => $('upscaleDialog').close();
  $('upscaleDialog').onclose = () => {
    upscaleTarget = null;
    $('upscaleImage').removeAttribute('src');
    syncShell();
  };
  $('upscaleForm').onsubmit = async (event) => {
    event.preventDefault();
    if (!upscaleTarget || upscaleSending) return;
    upscaleSending = true;
    $('upscaleForm').inert = true;
    $('upscaleError').textContent = '';
    const target = upscaleTarget;
    const batch = target.origin === 'selection';
    const remaining = new Set(target.items);
    let failure = '',
      started = false;
    try {
      const spec = {
        ...connection(),
        ...Object.fromEntries(hiresFields.map((id) => [id, $('upscale-' + id).value])),
      };
      spec.hires_loras = readLoras(upscaleLoras);
      // Submit in display order. Only unaccepted frames remain selected after a partial failure.
      for (const [i, p] of target.items.entries()) {
        if (batch) $('runUpscale').textContent = 'Добавление · ' + (i + 1) + ' из ' + target.items.length;
        try {
          const result = await call(
            'upscale/start',
            { ...spec, series: p.series, file: p.file },
            { queueOnly: batch, label: batch ? '№ ' + p.number : '' }
          );
          remaining.delete(p);
          selectedUpscales.delete(frameKey(p));
          started ||= result.queue.current?.id === result.accepted.id;
          applyTask(result);
        } catch (e) {
          failure ||= (batch ? 'Кадр ' + p.number + '. ' : '') + e.message;
          if (!e.rejected || !batch || e.message.includes('Очередь заполнена')) break;
        }
      }
    } catch (e) {
      failure = e.message;
    } finally {
      upscaleSending = false;
      $('upscaleForm').inert = false;
    }
    const accepted = target.items.length - remaining.size;
    if (remaining.size) {
      target.items = [...remaining];
      showUpscaleItem(0);
      $('upscaleError').textContent =
        (accepted ? 'Добавлено · ' + accepted + '. Осталось · ' + remaining.size + '. ' : '') + failure;
      if (batch) updateSelection();
      return;
    }
    $('upscaleDialog').close();
    if (batch) {
      setSelectingUpscale(false);
      $('galleryStatus').textContent = 'Добавлено в очередь Upscale · ' + accepted;
      ui.host.notify('Добавлено в очередь Upscale · ' + accepted);
    } else if (target.origin === 'preview') {
      if (started) followGeneration();
      showTask();
    }
  };
  let lastViewed = '',
    savedScroll = 0,
    undoTimer,
    hintTimer;
  function galleryFrames(groups, trash = false) {
    // Series can overlap. Sort all frames together before paginating or filtering.
    return groups
      .flatMap((g) =>
        g.files.map((file) => ({
          series: g.series,
          file,
          trash,
          created: g.created?.[file],
          favorite: g.favorites instanceof Set && g.favorites.has(file),
        }))
      )
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  }
  function frameDate(p) {
    if (!Number.isFinite(p.created))
      return p.series.slice(0, 10) + ' ' + p.series.slice(11, 19).replaceAll('-', ':');
    const date = new Date(p.created * 1000),
      two = (n) => String(n).padStart(2, '0');
    return (
      date.getFullYear() +
      '-' +
      two(date.getMonth() + 1) +
      '-' +
      two(date.getDate()) +
      ' ' +
      two(date.getHours()) +
      ':' +
      two(date.getMinutes()) +
      ':' +
      two(date.getSeconds())
    );
  }
  const pictureUrl = (p) => (p.trash ? '/trash/' : '/gallery/') + token + '/' + p.series + '/' + p.file;
  function setThumbnail(img, picture) {
    const original = pictureUrl(picture);
    img.onerror = () => {
      img.onerror = null;
      img.src = original;
    };
    img.src = '/thumb' + original;
  }
  function runPictureAction(picture, button) {
    const { action } = button.dataset;
    if (action === 'retouch') return ui.editPicture(picture);
    if (action === 'reference') return ui.saveReference(picture);
    if (action === 'video') return ui.videoUI.fromPicture(picture);
    if (action === 'upscale') return openUpscale(picture, 'detail');
    if (['repeat', 'lab'].includes(action)) return loadRecipe(picture, action === 'lab');
    return changePicture(picture, action, button);
  }
  function tileButton(icon, label, action, picture) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label + ' · кадр ' + picture.number);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', '#icon-' + icon);
    svg.setAttribute('aria-hidden', 'true');
    svg.append(use);
    btn.append(svg);
    btn.dataset.action = action;
    if (action === 'favorite') {
      btn.className = 'starred';
      btn.setAttribute('aria-pressed', String(picture.favorite));
    } else if (action === 'trash') btn.className = 'danger';
    btn.onclick = () => runPictureAction(picture, btn);
    return btn;
  }
  function tileActions(picture) {
    const repeat = tileButton('repeat', 'Повторить', 'repeat', picture);
    repeat.title = 'Повторить с изменениями в обычной генерации';
    const lab = tileButton('lab', 'В тест LoRA', 'lab', picture);
    if (picture.trash) return [repeat, lab, tileButton('restore', 'Восстановить', 'restore', picture)];
    return [
      repeat,
      lab,
      tileButton('star', picture.favorite ? 'Убрать из избранного' : 'В избранное', 'favorite', picture),
      tileButton('trash', 'В корзину', 'trash', picture),
    ];
  }

  const frameButtons = Object.fromEntries(
    [...$('viewerBar').querySelectorAll('[data-action]')].map((button) => [button.dataset.action, button])
  );
  const more = $('frameMore');
  const menu = $('frameMenu');
  for (const button of Object.values(frameButtons)) {
    button.onclick = () => {
      if (button.hidden || !pictures[currentIndex]) return;
      if (menu.matches(':popover-open')) menu.hidePopover();
      return runPictureAction(pictures[currentIndex], button);
    };
  }
  function updateFrameActions(picture) {
    for (const action of ['favorite', 'retouch', 'upscale', 'reference', 'video', 'trash'])
      frameButtons[action].hidden = !!picture.trash;
    frameButtons.restore.hidden = frameButtons.erase.hidden = !picture.trash;
    $('frameEditKeys').hidden = !!picture.trash;
    frameButtons.favorite.setAttribute('aria-pressed', String(!!picture.favorite));
    frameButtons.favorite.title = picture.favorite ? 'Убрать из избранного (F)' : 'В избранное (F)';
  }
  const menuItems = menu.querySelector('[focusgroup]');
  const availableItems = () => [...menuItems.querySelectorAll('button:not([hidden]):enabled')];
  if (!('commandForElement' in more)) more.setAttribute('popovertarget', menu.id);
  function positionMenu() {
    if (CSS.supports('position-area', 'bottom span-left') || !menu.matches(':popover-open')) return;
    const rect = more.getBoundingClientRect();
    menu.style.top = rect.bottom + 'px';
    menu.style.left = Math.max(8, rect.right - menu.offsetWidth) + 'px';
  }
  let enterMenu = false;
  more.onclick = (event) => {
    enterMenu = event.detail === 0;
  };
  more.onkeydown = (event) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (menu.matches(':popover-open')) availableItems()[0]?.focus();
    else more.click();
  };
  menu.ontoggle = () => {
    const open = menu.matches(':popover-open');
    more.setAttribute('aria-expanded', String(open));
    if (!open) return;
    positionMenu();
    if (enterMenu) availableItems()[0]?.focus();
  };
  menuItems.onpointermove = (event) => {
    if (event.pointerType === 'mouse') event.target.closest('button')?.focus({ preventScroll: true });
  };
  if (!('focusGroup' in HTMLElement.prototype)) {
    menuItems.setAttribute('role', 'menu');
    for (const button of menuItems.querySelectorAll('button')) {
      button.setAttribute('role', 'menuitem');
      button.tabIndex = -1;
    }
    menuItems.onkeydown = (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = availableItems();
      const step = event.key === 'ArrowUp' ? -1 : 1;
      const next = (items.indexOf(event.target) + step + items.length) % items.length;
      items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : next].focus();
    };
  }
  function updateTrashButton() {
    const button = $('emptyTrash');
    button.hidden = galleryMode !== 'trash';
    button.disabled = button.hidden || pictureBusy || $('reloadGallery').disabled || !pictures.length;
  }
  function sizeGallery() {
    const grid = $('galleryGrid');
    if (!$('gallery').open || !grid.clientWidth) return false;
    const css = getComputedStyle(grid);
    const tracks = css.gridTemplateColumns.split(' ');
    const columns = tracks.length;
    const gap = parseFloat(css.rowGap);
    const height = grid.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
    // Fit whole rows into the space left by the filters and footer, including captions.
    const rowHeight = Math.max(150, parseFloat(tracks[0]) + 16);
    const rows = Math.max(1, Math.round((height + gap) / (rowHeight + gap)));
    grid.style.setProperty('--rows', String(rows));
    const capacity = columns * rows;
    if (capacity === pageSize) return false;
    const first = page * pageSize;
    const selected = pictures.findIndex((p) => frameKey(p) === lastViewed);
    const anchor = selected >= first && selected < first + pageSize ? selected : first;
    pageSize = capacity;
    page = Math.floor(anchor / pageSize);
    return true;
  }
  new ResizeObserver(() => {
    if ($('reloadGallery').disabled || !$('gallery').open) return;
    const focused = document.activeElement.closest('#galleryGrid [data-index]');
    if (!sizeGallery()) return;
    drawGallery(true);
    if (focused && !$('detail').open) revealFrame(Number(focused.dataset.index));
  }).observe($('galleryGrid'));
  function drawGallery(keepScroll = false) {
    updateTrashButton();
    sizeGallery();
    const scroll = keepScroll ? $('gallery').scrollTop : 0;
    const pages = Math.ceil(pictures.length / pageSize);
    $('galleryPager').hidden = pages < 2;
    page = Math.max(0, Math.min(page, pages - 1));
    $('galleryPage').textContent = pages ? page + 1 + ' / ' + pages : '0 / 0';
    $('pageBack').disabled = page === 0;
    $('pageNext').disabled = page + 1 >= pages;
    const empty =
      galleryMode === 'favorites'
        ? 'В избранном пока нет кадров. Нажмите звезду на изображении.'
        : galleryMode === 'trash'
          ? 'Корзина пуста.'
          : 'В галерее пока нет кадров.';
    $('galleryStatus').textContent = pictures.length
      ? 'Кадров — ' +
        pictures.length +
        (galleryMode === 'trash'
          ? ' · Кадры вернутся в галерею вместе с промптами. Очистка затрагивает только текущий проект.'
          : ' · Сначала новые')
      : empty;
    const start = page * pageSize;
    for (let i = start; i < Math.min(start + pageSize, pictures.length); i++) {
      if (!pictures[i]) {
        void goToPage(start, false, keepScroll);
        return;
      }
    }
    const tiles = pictures.slice(page * pageSize, (page + 1) * pageSize).map((picture, i) => {
      const card = document.createElement('div'),
        tools = document.createElement('div');
      card.className = 'galleryCard';
      tools.className = 'tileActions';
      const tile = document.createElement('button'),
        img = new Image(),
        caption = document.createElement('span');
      tile.className = 'thumb';
      tile.type = 'button';
      if (frameKey(picture) === lastViewed) tile.setAttribute('aria-current', 'true');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = 'Кадр № ' + picture.number;
      setThumbnail(img, picture);
      const stamp = frameDate(picture);
      const date = stamp.slice(8, 10) + '.' + stamp.slice(5, 7) + ' ' + stamp.slice(11, 16);
      caption.textContent = '#' + picture.number + ' · ' + date;
      tile.title = stamp;
      tile.append(img, caption);
      const index = page * pageSize + i;
      card.dataset.index = String(index);
      if (selectingUpscale) {
        const key = frameKey(picture);
        tile.title = 'Выбрать кадр № ' + picture.number;
        tile.onclick = () => {
          if (selectedUpscales.has(key)) selectedUpscales.delete(key);
          else selectedUpscales.add(key);
          updateSelection();
        };
        card.append(tile);
      } else {
        tile.onclick = () =>
          $('gallery').dataset.pick === 'retouch'
            ? ui.editPicture(picture)
            : $('gallery').dataset.pick === 'video'
              ? ui.videoUI.fromPicture(picture)
              : $('gallery').dataset.pick === 'lab'
                ? loadRecipe(picture, true, true)
                : viewFrame(index);
        tools.append(...tileActions(picture));
        card.append(tile, tools);
      }
      return card;
    });
    $('galleryGrid').replaceChildren(...tiles);
    updateSelection();
    $('gallery').scrollTop = scroll;
    savedScroll = $('gallery').scrollTop;
  }
  function filterGallery(keepPosition = false) {
    pictures = galleryFrames(groups, galleryMode === 'trash').filter(
      (p) => galleryMode !== 'favorites' || p.favorite
    );
    pictures.forEach((picture, i) => (picture.number = i + 1));
    if (!keepPosition) page = 0;
    drawGallery(keepPosition);
  }
  async function openGallery(mode = 'all', keep = false, preview = '') {
    if (pictureBusy || ui.projectBusy) return;
    if (selectingUpscale) setSelectingUpscale(false);
    clearUndo();
    const scroll = $('gallery').open ? $('gallery').scrollTop : savedScroll;
    const version = ++galleryVersion;
    if (!$('gallery').open) $('gallery').showModal();
    $('galleryStatus').textContent = 'Загружаю кадры…';
    $('reloadGallery').disabled = true;
    updateTrashButton();
    try {
      sizeGallery();
      const offset = keep ? page * pageSize : 0;
      const result = await call('gallery', {
        mode,
        trash: mode === 'trash',
        ...(!preview ? { offset, limit: Math.min(512, Math.max(64, pageSize)) } : {}),
      });
      if (version !== galleryVersion || !$('gallery').open) return;
      cursor = result.cursor ?? null;
      groups = (result.groups ?? []).map((g) => ({ ...g, favorites: new Set(g.favorites) }));
      galleryMode = mode;
      for (const button of $('galleryModes').children)
        button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
      if (cursor) {
        pictures = new Array(result.total);
        mergePage(result, mode === 'trash');
        if (!keep) page = 0;
        drawGallery(keep);
      } else filterGallery(keep);
      if (keep) {
        $('gallery').scrollTop = scroll;
        savedScroll = $('gallery').scrollTop;
      }
      if (preview) {
        const index = pictures.findIndex((p) => frameKey(p) === preview);
        if (index < 0) {
          $('galleryStatus').textContent = 'Кадр больше недоступен. Обновите предпросмотр.';
          return;
        }
        $('reloadGallery').disabled = false;
        await viewFrame(index, { fromPreview: true });
      }
    } catch (e) {
      if (version === galleryVersion) $('galleryStatus').textContent = e.message;
    } finally {
      if (version === galleryVersion) {
        $('reloadGallery').disabled = false;
        updateTrashButton();
        updateSelection();
      }
    }
  }
  async function emptyTrash() {
    if (galleryMode !== 'trash' || $('emptyTrash').disabled) return;
    pictureBusy = true;
    updateTrashButton();
    let message = '';
    try {
      const { count, token } = await call('trash/summary');
      if (!$('gallery').open) return;
      if (count) {
        if (
          !(await ui.host.ask(
            'Очистить корзину проекта?',
            'Из общей корзины будут навсегда удалены ' +
              count +
              ' ' +
              frameUnit(count) +
              ' и файлы промптов.',
            'Очистить корзину',
            'trash'
          ))
        )
          return;
        $('galleryStatus').textContent = 'Очищаю корзину…';
        const { removed, failed } = await call('trash/empty', { confirm: token });
        message =
          'Удалено кадров — ' +
          removed +
          '.' +
          (failed ? ' Не удалось полностью удалить — ' + failed + '. Проверьте доступ к файлам.' : '');
      }
    } catch (e) {
      message = e.message;
    } finally {
      pictureBusy = false;
      updateTrashButton();
    }
    if (!$('gallery').open) return;
    await openGallery('trash');
    if (message && galleryMode === 'trash')
      $('galleryStatus').textContent = message + ' ' + $('galleryStatus').textContent;
  }
  function clearUndo() {
    clearTimeout(undoTimer);
    $('undoBar').hidden = true;
    $('undoTrash').onclick = null;
  }
  function placeUndo() {
    const host = $('detail').open ? $('stage') : $('gallery');
    if ($('undoBar').parentElement !== host) host.append($('undoBar'));
  }
  function offerUndo(picture, restorePreview) {
    clearUndo();
    if (restorePreview) $('canvasArea').append($('undoBar'));
    else placeUndo();
    $('undoText').textContent = 'Кадр № ' + picture.number + ' в корзине';
    $('undoBar').hidden = false;
    $('undoTrash').onclick = restorePreview || (() => changePicture(picture, 'undo', $('undoTrash')));
    undoTimer = setTimeout(clearUndo, 8000);
  }
  function frameMessage(message) {
    clearTimeout(hintTimer);
    $('frameHint').textContent = message;
    if (message) hintTimer = setTimeout(() => ($('frameHint').textContent = ''), 3500);
  }
  async function changePicture(picture, action, button) {
    if (pictureBusy || $('reloadGallery').disabled) return;
    const hadFocus = document.activeElement === button;
    const oldIndex = pictures.indexOf(picture);
    const number = picture.number;
    if (
      action === 'erase' &&
      !(await ui.host.ask(
        'Удалить кадр № ' + number + ' навсегда?',
        'Файл промпта тоже будет удалён. Отменить удаление будет нельзя.',
        'Удалить навсегда',
        'trash'
      ))
    )
      return;
    const request = { series: picture.series, file: picture.file };
    if (action === 'erase') request.confirm = picture.file;
    if (action === 'favorite') request.favorite = !picture.favorite;
    pictureBusy = true;
    // Disabling the focused star would send subsequent frame shortcuts outside the dialog.
    if (button === frameButtons.favorite) button.setAttribute('aria-disabled', 'true');
    else button.disabled = true;
    updateTrashButton();
    try {
      // Edits can reorder pages and undo can reinsert an item at any position.
      // Keep the existing, complete group model for this editing session.
      if (cursor && (action !== 'favorite' || galleryMode === 'favorites')) {
        const version = galleryVersion;
        const response = await call('gallery', { mode: galleryMode, trash: galleryMode === 'trash' });
        if (version !== galleryVersion || !$('gallery').open) return;
        groups = response.groups.map((g) => ({ ...g, favorites: new Set(g.favorites) }));
        if (!groups.some((g) => g.series === picture.series && g.files.includes(picture.file)))
          throw Error('Кадр изменился. Обновите галерею.');
        cursor = null;
        const previous = pictures;
        pictures = galleryFrames(groups, galleryMode === 'trash').filter(
          (p) => galleryMode !== 'favorites' || p.favorite
        );
        pictures.forEach((p, i) => (p.number = i + 1));
        const active = frameKey(previous[currentIndex]);
        currentIndex = Math.max(
          0,
          pictures.findIndex((p) => frameKey(p) === active)
        );
        drawGallery(true);
      }
      const result = await call('picture/' + (action === 'undo' ? 'restore' : action), request);
      const g = groups.find((group) => group.series === picture.series);
      const shown = $('detail').open ? pictures[currentIndex] : null;
      if (action === 'undo') {
        clearUndo();
        if (!g.files.includes(picture.file)) g.files.push(picture.file);
        g.files.sort().reverse();
        lastViewed = frameKey(picture);
      } else if (action === 'favorite') {
        if (result.favorite) g?.favorites.add(picture.file);
        else g?.favorites.delete(picture.file);
        if (galleryMode !== 'favorites') {
          const index = pictures.findIndex(
            (p) => p && p.series === picture.series && p.file === picture.file
          );
          if (index >= 0) {
            const item = pictures[index];
            item.favorite = result.favorite;
            const actions = $('galleryGrid').querySelector('[data-index="' + index + '"] .tileActions');
            if (actions) actions.replaceChildren(...tileActions(item));
            if ($('detail').open && currentIndex === index) updateFrameActions(item);
            if (hadFocus && actions && !$('detail').open)
              actions.querySelector('[data-action="favorite"]').focus({ preventScroll: true });
          }
          return;
        }
      } else {
        g.files = g.files.filter((file) => file !== picture.file);
      }
      filterGallery(true);
      const restored = action === 'undo' ? pictures.findIndex((p) => frameKey(p) === frameKey(picture)) : -1;
      if (shown && $('detail').open) {
        const same = pictures.findIndex((p) => p.series === shown.series && p.file === shown.file);
        if (pictures.length) {
          viewFrame(
            restored >= 0 ? restored : same >= 0 ? same : Math.min(currentIndex, pictures.length - 1)
          );
          if (hadFocus) $('frameSurface').focus({ preventScroll: true });
        } else {
          lastViewed = '';
          $('detail').close();
        }
      } else if (restored >= 0) {
        revealFrame(restored);
      } else if (hadFocus && oldIndex >= 0 && pictures.length) {
        revealFrame(Math.min(oldIndex, pictures.length - 1));
      }
      if (action === 'trash') offerUndo(picture);
      if (action !== 'favorite' && !ui.pending) {
        clearTimeout(ui.taskTimer);
        poll();
      }
    } catch (e) {
      if ($('detail').open) frameMessage(e.message);
      else $('galleryStatus').textContent = e.message;
    } finally {
      pictureBusy = false;
      if (button === frameButtons.favorite) button.removeAttribute('aria-disabled');
      else button.disabled = false;
      updateTrashButton();
      updateSelection();
    }
  }
  const viewer = $('frameViewer'),
    surface = $('frameSurface'),
    frame = $('fullFrame');
  let zoom = 1,
    drag = null,
    dragged = false,
    swipe = null;
  function zoomFrame(scale, point) {
    const box = viewer.getBoundingClientRect();
    const x = point ? point.clientX - box.left : viewer.clientWidth / 2;
    const y = point ? point.clientY - box.top : viewer.clientHeight / 2;
    const old = surface.getBoundingClientRect();
    // Ignore the margins around a fitted portrait or landscape image.
    const ratio = frame.naturalWidth / (frame.naturalHeight || 1);
    const width = Math.min(old.width, old.height * ratio);
    const height = width / (ratio || 1);
    const fx = width ? 0.5 + (box.left + x - old.left - old.width / 2) / width : 0.5;
    const fy = height ? 0.5 + (box.top + y - old.top - old.height / 2) / height : 0.5;
    zoom = frame.naturalWidth ? Math.max(1, Math.min(5, scale)) : 1;
    surface.classList.toggle('zoomed', zoom > 1);
    surface.style.width = surface.style.height = '';
    if (zoom > 1) {
      const fit = Math.min(
        viewer.clientWidth / frame.naturalWidth,
        viewer.clientHeight / frame.naturalHeight
      );
      surface.style.width = Math.round(frame.naturalWidth * fit * zoom) + 'px';
      surface.style.height = Math.round(frame.naturalHeight * fit * zoom) + 'px';
      viewer.scrollLeft = surface.offsetWidth * fx - x;
      viewer.scrollTop = surface.offsetHeight * fy - y;
    }
    $('zoomReset').textContent = Math.round(zoom * 100) + '%';
    $('zoomOut').setAttribute('aria-disabled', String(zoom <= 1));
    $('zoomIn').setAttribute('aria-disabled', String(zoom >= 5));
    surface.setAttribute(
      'aria-label',
      zoom === 1 ? 'Увеличить изображение' : 'Вернуть изображение к размеру окна'
    );
  }
  function togglePanel(button, panel) {
    panel.hidden = !panel.hidden;
    if (panel === $('frameInfo') && panel.hidden) setFrameDetails(false);
    button.setAttribute('aria-expanded', String(!panel.hidden));
    parent.remember('hidden.' + panel.id, panel.hidden);
    if (panel === $('filmstrip')) updateStrip();
    zoomFrame(zoom);
  }
  $('togglePrompt').onclick = () => togglePanel($('togglePrompt'), $('frameInfo'));
  $('hidePrompt').onclick = () => {
    $('togglePrompt').click();
    $('togglePrompt').focus();
  };
  $('toggleStrip').onclick = () => togglePanel($('toggleStrip'), $('filmstrip'));
  $('zoomIn').onclick = () => zoom < 5 && zoomFrame(zoom * 1.25);
  $('zoomOut').onclick = () => zoom > 1 && zoomFrame(zoom / 1.25);
  $('zoomReset').onclick = () => zoomFrame(1);
  surface.onclick = (e) => {
    if (dragged && e.detail) return;
    zoomFrame(zoom > 1 ? 1 : 2, e.detail ? e : null);
  };
  viewer.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      zoomFrame(zoom * (e.deltaY < 0 ? 1.25 : 0.8), e);
    },
    { passive: false }
  );
  surface.onpointerdown = (e) => {
    dragged = false;
    swipe =
      zoom === 1 && e.pointerType === 'touch' && e.isPrimary
        ? { x: e.clientX, y: e.clientY, id: e.pointerId }
        : null;
    if (zoom === 1 || e.pointerType === 'touch' || e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: viewer.scrollLeft, top: viewer.scrollTop };
    surface.setPointerCapture(e.pointerId);
  };
  surface.onpointermove = (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < 4) return;
    dragged = true;
    surface.classList.add('dragging');
    viewer.scrollLeft = drag.left - dx;
    viewer.scrollTop = drag.top - dy;
  };
  surface.onlostpointercapture = () => {
    drag = null;
    surface.classList.remove('dragging');
  };
  surface.onpointercancel = () => {
    swipe = null;
  };
  surface.onpointerup = (e) => {
    if (!swipe || swipe.id !== e.pointerId) return;
    const dx = e.clientX - swipe.x,
      dy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      dragged = true;
      stepFrame(dx < 0 ? 1 : -1);
    }
  };
  window.addEventListener('resize', () => {
    if ($('detail').open) {
      positionMenu();
      zoomFrame(zoom);
      updateStrip();
    }
  });
  function stepFrame(direction) {
    const n = pictures.length;
    if (n > 1) viewFrame((currentIndex + direction + n) % n);
  }
  function updateStrip() {
    const strip = $('filmstrip');
    if (strip.hidden) return;
    // Bound the number of full-size source files retained when browsing a long series.
    const first = Math.max(0, Math.min(currentIndex - 6, pictures.length - 13));
    const nearby = pictures.slice(first, first + 13);
    const keys = new Set(nearby.map(frameKey));
    for (const b of Array.from(strip.children)) if (!keys.has(b.dataset.key)) b.remove();
    nearby.forEach((p, i) => {
      const index = first + i,
        key = frameKey(p);
      let b = strip.children[i];
      if (b?.dataset.key !== key) {
        const img = new Image();
        img.alt = '';
        img.decoding = 'async';
        setThumbnail(img, p);
        const next = document.createElement('button');
        next.type = 'button';
        next.dataset.key = key;
        next.append(img);
        strip.insertBefore(next, b || null);
        b = next;
      }
      b.onclick = () => viewFrame(index);
      b.setAttribute('aria-label', 'Перейти к изображению ' + (index + 1) + ' из ' + pictures.length);
      b.setAttribute('aria-current', String(index === currentIndex));
    });
    const active = strip.children[currentIndex - first];
    if (active)
      strip.scrollLeft = active.offsetLeft - strip.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }
  function revealFrame(index) {
    if (!pictures[index] || !$('gallery').open) return;
    if (cursor && page !== Math.floor(index / pageSize)) {
      void goToPage(index, true);
      return;
    }
    const nextPage = Math.floor(index / pageSize);
    if (page !== nextPage) {
      page = nextPage;
      drawGallery();
    }
    const grid = $('galleryGrid'),
      tile = grid.querySelector('[data-index="' + index + '"] .thumb');
    if (!tile) return;
    grid.querySelector('.thumb[aria-current]')?.removeAttribute('aria-current');
    tile.setAttribute('aria-current', 'true');
    tile.focus({ preventScroll: true });
    const box = tile.getBoundingClientRect(),
      gallery = $('gallery');
    const top =
      Math.max(
        gallery.getBoundingClientRect().top,
        gallery.querySelector('.galleryHead').getBoundingClientRect().bottom
      ) + 7;
    const bottom = gallery.getBoundingClientRect().bottom - 8;
    if (box.top < top || box.bottom > bottom) gallery.scrollTop += (box.top + box.bottom - top - bottom) / 2;
  }
  function setFrameDetails(open) {
    $('frameDetails').hidden = !open;
    $('frameDetailsToggle').setAttribute('aria-expanded', String(open));
    $('frameInfo').scrollTop = 0;
  }
  $('frameDetailsToggle').onclick = () => setFrameDetails($('frameDetails').hidden);
  function renderFrameMeta(picture, item, panel = $('frameMeta'), image = frame) {
    panel.replaceChildren();
    function group(title, entries) {
      const list = document.createElement('dl');
      for (const [label, value, style] of entries) {
        if (value == null || value === '') continue;
        const term = document.createElement('dt'),
          data = document.createElement('dd');
        if (style) term.className = style;
        term.textContent = label;
        data.textContent = value;
        list.append(term, data);
      }
      if (!list.childElementCount) return;
      if (title) {
        const heading = document.createElement('h3');
        heading.textContent = title;
        panel.append(heading);
      }
      panel.append(list);
    }
    function settings(title, s, extra = [], noLoras = false) {
      const steps = (stage) =>
        stage.finished_steps ? stage.finished_steps + ' из ' + stage.steps : stage.steps;
      const size = typeof s.size === 'string' ? s.size.replace('x', ' × ') : null;
      group(title, [
        ...extra,
        ['Режим', s.mode],
        ['Чекпоинт', s.checkpoint || s.model, 'modelName'],
        [
          'Архитектура',
          ui.engineCatalog?.profiles?.[s.checkpoint]?.architecture === s.architecture && s.architecture
            ? ui.engineCatalog.profiles[s.checkpoint].label
            : s.architecture,
        ],
        ['Вариант', s.variant],
        ['Энкодер', s.text_encoder],
        ['VAE', s.vae],
        ['Shift', s.shift],
        ['Профиль', ui.engineCatalog?.prompts?.[s.prompt_profile] || s.prompt_profile],
        ['Сэмплер', s.sampler],
        ['Scheduler', s.scheduler],
        ['Шаги', steps(s)],
        ['CFG', s.guidance],
        ['Seed', s.seed],
        [s.upscale ? 'До Upscale' : 'Разрешение', size],
        ['LoRA', noLoras ? 'Нет' : null],
        ['Персонажи', s.cast],
        ['Сцена', s.scene],
        ['Окружение', s.environment],
      ]);
      const face = s.krea_face || s.moss_face;
      if (face)
        group('Референс лица', [
          [
            'Адаптер',
            { identity_v2: 'Identity Edit V2 · R64', reid: 'Krea 2 ReID', ref_fast_v2: 'MOSS Ref Fast V2' }[
              face.adapter
            ],
          ],
          ['Вес адаптера', face.weight],
          ['Сходство', face.ref_boost],
        ]);
      const u = s.upscale;
      if (u)
        group('Upscale', [
          ['Метод', u.upscaler],
          ['Масштаб', u.scale != null ? '× ' + u.scale : null],
          ['Шаги', steps(u)],
          ['Denoise', u.denoise],
        ]);
      for (const c of s.controls || []) {
        const passes = [c.first && 'Первый', c.hires && 'Upscale'].filter(Boolean).join(', ');
        group('ControlNet', [
          ['Набор', s.control_set],
          ['Тип', c.kind],
          ['Модель', c.model, 'modelName'],
          ['Детектор', c.detector],
          ['Проход', passes],
          ['Сила', c.strength],
          ['Диапазон', c.start != null && c.end != null ? c.start + '–' + c.end + '%' : null],
        ]);
      }
    }
    const seed = picture.file.split('.')[0].split('_')[1];
    const actual = image.naturalWidth ? image.naturalWidth + ' × ' + image.naturalHeight : null;
    const s = item?.settings || { seed };
    const extra = [['Создан', frameDate(picture)]];
    if (image.naturalWidth + 'x' + image.naturalHeight !== s.size || s.upscale)
      extra.push(['Размер кадра', actual]);
    const noLoras =
      item?.first_loras?.length === 0 &&
      (!Object.hasOwn(item, 'hires_loras') || item.hires_loras?.length === 0);
    settings('', s, extra, noLoras);
    if (item?.source_settings) settings('Исходный кадр', item.source_settings);
    if (item && !item.settings) {
      const note = document.createElement('p');
      note.textContent = 'Параметры генерации не сохранились.';
      panel.append(note);
    }
  }
  function renderFrameLoras(item, panel = $('frameLoras')) {
    panel.replaceChildren();
    if (item.first_prompt) {
      const group = document.createElement('div'),
        heading = document.createElement('h3'),
        prompt = document.createElement('p');
      heading.textContent = 'Промпт первого прохода';
      prompt.textContent = item.first_prompt;
      group.append(heading, prompt);
      panel.append(group);
    }
    for (const [key, title] of [
      ['first_loras', 'LoRA первого прохода'],
      ['hires_loras', 'LoRA для Upscale'],
    ]) {
      if (!Object.hasOwn(item, key) || item[key]?.length === 0) continue;
      const entries = item[key],
        group = document.createElement('div'),
        heading = document.createElement('h3');
      heading.textContent = title;
      group.append(heading);
      if (entries?.length) {
        const list = document.createElement('ul');
        for (const { id, weight } of entries) {
          const row = document.createElement('li'),
            name = document.createElement('span'),
            value = document.createElement('b');
          name.textContent = id;
          value.textContent = '× ' + weight;
          row.append(name, value);
          list.append(row);
        }
        group.append(list);
      } else {
        const note = document.createElement('p');
        note.textContent = 'Нет данных о LoRA';
        group.append(note);
      }
      panel.append(group);
    }
    if (item.references?.length) {
      const group = document.createElement('div'),
        heading = document.createElement('h3'),
        list = document.createElement('div');
      heading.textContent = 'Референсы ControlNet';
      list.className = 'frameRefs';
      for (const key of item.references) {
        const image = new Image(),
          button = document.createElement('button');
        image.alt = 'Исходный референс';
        image.src = ui.cnUrl(key);
        image.onerror = () => {
          button.remove();
          if (!list.childElementCount) group.remove();
        };
        button.type = 'button';
        button.onclick = () => ui.cnView(image);
        button.append(image);
        list.append(button);
      }
      group.append(heading, list);
      panel.prepend(group);
    }
  }
  function closeGallery() {
    $('detail').close();
    $('gallery').close();
  }
  function showViewer(fromPreview) {
    const back = fromPreview ? $('exitGallery') : $('closeImage');
    for (const button of [$('closeImage'), $('exitGallery')]) {
      button.title = button.ariaLabel + (button === back ? ' (Esc)' : '');
    }
    $('frameEscape').textContent = back.ariaLabel;
    $('detail').oncancel = fromPreview ? closeGallery : null;
    $('detail').showModal();
  }
  async function viewFrame(index, { fromPreview = false } = {}) {
    if (index < 0 || index >= pictures.length || $('reloadGallery').disabled) return;
    const id = ++detailVersion;
    if (cursor && (!(await ensureRange(index - 12, index + 13)) || id !== detailVersion)) return;
    currentIndex = index;
    const picture = pictures[index];
    lastViewed = frameKey(picture);
    $('frameMeta').replaceChildren();
    updateFrameActions(picture);
    $('framePosition').textContent = index + 1 + ' / ' + pictures.length;
    $('frameBack').hidden = $('frameNext').hidden = pictures.length < 2;
    frameMessage('');
    $('frameLoras').replaceChildren();
    $('framePrompt').textContent = '';
    $('copyPrompt').disabled = true;
    ui.promptTags.refresh('framePrompt');
    let item;
    frame.onload = () => {
      if (id === detailVersion) renderFrameMeta(picture, item);
    };
    frame.alt = 'Кадр ' + picture.number;
    frame.src = pictureUrl(picture);
    if (!$('detail').open) showViewer(fromPreview);
    zoomFrame(1);
    $('frameInfo').scrollTop = 0;
    updateStrip();
    placeUndo();
    try {
      item = await call('picture', picture);
      if (id !== detailVersion) return;
      renderFrameMeta(picture, item);
      renderFrameLoras(item);
      $('framePrompt').textContent = item.prompt || 'Файл промпта не найден.';
      ui.promptTags.refresh('framePrompt');
      $('framePrompt').scrollTop = 0;
      $('copyPrompt').disabled = !item.prompt;
    } catch (e) {
      if (id === detailVersion) frameMessage(e.message);
    }
  }
  $('copyPrompt').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('framePrompt').textContent);
      frameMessage('Промпт скопирован.');
    } catch {
      frameMessage('Выделите текст промпта и нажмите Ctrl+C.');
    }
  };
  $('fullFrame').onerror = () => {
    $('frameHint').textContent = 'Не удалось загрузить изображение. Обновите галерею.';
  };
  $('galleryOpen').onclick = () => openGallery(galleryMode, true);
  $('gallery').onscroll = () => {
    if ($('gallery').open && !$('reloadGallery').disabled) savedScroll = $('gallery').scrollTop;
  };
  $('gallery').onclose = () => {
    clearUndo();
    ++galleryVersion;
    $('reloadGallery').disabled = false;
    setSelectingUpscale(false);
  };
  $('emptyTrash').onclick = emptyTrash;
  $('galleryRecent').onclick = () =>
    ui.taskMeta.kind === 'video'
      ? (switchMode(3), $('vidResults').scrollIntoView({ block: 'nearest' }))
      : openGallery();
  for (const button of $('galleryModes').children) {
    button.onclick = () => {
      parent.remember('galleryMode', button.dataset.mode);
      openGallery(button.dataset.mode);
    };
  }
  $('reloadGallery').onclick = () => openGallery(galleryMode, true);
  $('closeGallery').onclick = $('exitGallery').onclick = closeGallery;
  $('closeImage').onclick = () => $('detail').close();
  $('pageBack').onclick = () => {
    void goToPage((page - 1) * pageSize);
  };
  $('pageNext').onclick = () => {
    void goToPage((page + 1) * pageSize);
  };
  $('galleryGrid').onkeydown = (event) => {
    if (!event.target.matches('.thumb') || event.ctrlKey || event.metaKey || event.altKey) return;
    const grid = $('galleryGrid');
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const delta = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
      PageUp: -pageSize,
      PageDown: pageSize,
    }[event.key];
    if (!delta) return;
    event.preventDefault();
    const index = Number(event.target.parentElement.dataset.index);
    const next = Math.max(0, Math.min(pictures.length - 1, index + delta));
    void goToPage(next, true);
  };
  $('frameBack').onclick = () => stepFrame(-1);
  $('frameNext').onclick = () => stepFrame(1);
  $('detail').onkeydown = (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const key = event.key;
    if (menu.matches(':popover-open')) {
      if (key === 'Tab') menu.hidePopover();
      return;
    }
    if (key === 'ArrowRight' || key === 'ArrowLeft') {
      event.preventDefault();
      stepFrame(key === 'ArrowRight' ? 1 : -1);
    } else if (['+', '=', '-', '0'].includes(key)) {
      event.preventDefault();
      zoomFrame(key === '0' ? 1 : zoom * (key === '-' ? 0.8 : 1.25));
    } else if (!event.repeat && event.code === 'KeyI') {
      event.preventDefault();
      $('togglePrompt').click();
      $('togglePrompt').focus();
    } else if (!event.repeat && (event.code === 'KeyF' || key === 'Delete')) {
      const action = key === 'Delete' ? 'trash' : 'favorite';
      const button = frameButtons[action];
      if (!button.hidden) {
        event.preventDefault();
        button.click();
      }
    }
  };
  $('detail').onclose = () => {
    setFrameDetails(false);
    frame.onload = null;
    ++detailVersion;
    frame.removeAttribute('src');
    $('filmstrip').replaceChildren();
    drag = swipe = null;
    placeUndo();
    revealFrame(pictures.findIndex((p) => frameKey(p) === lastViewed));
  };

  return {
    frameKey,
    pictureUrl,
    openGallery,
    renderFrameMeta,
    renderFrameLoras,
    frameDate,
    frameMessage,
    openUpscale,
    clearUndo,
    offerUndo,
    setThumbnail,
    galleryFrames,
    get pictureBusy() {
      return pictureBusy;
    },
    set pictureBusy(value) {
      pictureBusy = value;
    },
    get upscaleSending() {
      return upscaleSending;
    },
    set mode(value) {
      galleryMode = value;
    },
    reset() {
      ++galleryVersion;
      cursor = null;
      groups = [];
      pictures = [];
      page = 0;
      lastViewed = '';
      savedScroll = 0;
      galleryMode = 'all';
      $('galleryGrid').replaceChildren();
      $('galleryStatus').textContent = '';
    },
  };
}
