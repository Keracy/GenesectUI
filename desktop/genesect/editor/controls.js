import { $ } from './dom.js';
import { mountPose } from './pose.js';
export function mountControls(ui) {
  const {
    maxSets,
    isReady,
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
  } = ui;
  // The scene and manual editors share card controls, but never share their selections.
  const sceneSetLimit = maxSets;
  const cnField = (name, lab = false) => $((lab ? 'labCn' : 'cn') + name);
  const cnCards = (row = null, lab = false) =>
    Array.from(row ? row.querySelectorAll('.sceneCards .cnCard') : cnField('List', lab).children);
  const cnSets = (row) => Array.from(row.querySelector('.sceneCards').children);
  function addControlSet(row, entries = {}, open = true) {
    if (cnSets(row).length >= sceneSetLimit) return null;
    const group = $('controlSetTemplate').content.firstElementChild.cloneNode(true);
    group.open = open;
    const slots = group.querySelector('.setSlots'),
      file = group.querySelector('.setFile');
    row.querySelector('.sceneCards').append(group);
    for (const kind of ['openpose', 'depth']) cnAddCard({ kind, ...entries[kind] }, row, slots);
    group.ready = true;
    const cards = Array.from(slots.children);
    group.querySelector('.setBoth').onclick = () => file.click();
    const save = group.querySelector('.saveSet');
    save.onclick = () => saveSetDialog(cards, save);
    file.onchange = async () => {
      const image = file.files[0];
      file.value = '';
      if (!image) return;
      if (
        cards.some((c) => c.photo()) &&
        !(await ui.host.ask(
          'Заменить карты набора?',
          'Все карты будут созданы заново из одного референса.',
          'Заменить'
        ))
      )
        return;
      for (const card of cards) {
        card.uploadReference(image);
      }
    };
    group.querySelector('.setDelete').onclick = async () => {
      if (
        cards.some((c) => c.photo()) &&
        !(await ui.host.ask(
          'Удалить набор из сцены?',
          'Из сцены будут удалены все карты этого набора.',
          'Удалить набор',
          'trash'
        ))
      )
        return;
      if (group.contains(row.cnTarget)) row.cnTarget = null;
      for (const card of cards) card.dispose();
      group.remove();
      syncSceneControls(row);
      markChanges();
    };
    if (open) row.cnTarget = cards[0];
    syncSceneControls(row);
    return group;
  }
  function syncSceneControls(row) {
    const sets = cnSets(row);
    if (sets.some((set) => !set.ready)) return;
    const drafts = [];
    let activeCount = 0;
    sets.forEach((set, index) => {
      const slots = Array.from(set.querySelector('.setSlots').children);
      const names = [];
      let filled = false,
        busy = false,
        failed = false;
      for (const card of slots) {
        const other = slots.find((c) => c !== card);
        card.querySelector('.cnReuse').hidden = !other?.photo();
        if (!card.photo()) continue;
        filled = true;
        busy ||= card.processing();
        const draft = { ...card.draft(), group: index + 1 };
        drafts.push(draft);
        if (draft.enabled && !draft.map && !card.processing()) failed = true;
        if (draft.enabled) names.push(draft.kind === 'depth' ? 'Depth' : 'OpenPose');
      }
      if (names.length) activeCount++;
      set.querySelector(':scope > summary b').textContent = 'Набор ' + (index + 1);
      const status = set.querySelector('.setStatus');
      status.classList.toggle('problem', failed);
      status.textContent = busy
        ? 'Обработка…'
        : failed
          ? 'Проверьте файл'
          : names.join(' + ') || (filled ? 'Отключён' : 'Пустой');
    });
    row.controlDraft = drafts;
    row.querySelector('.setCount').textContent = sets.length
      ? '· активно ' + activeCount + ' из ' + sets.length
      : '';
    row.querySelector('.sceneMapOptions').hidden = !sets.length;
    row.querySelector('.addControlSet').disabled = sets.length >= sceneSetLimit;
    sceneSummary(row);
  }
  function sceneProcessing() {
    return sceneRows().some((row) => row.coverSaving || cnCards(row).some((card) => card.processing()));
  }
  const cnUrl = (key) => '/control/' + token + '/' + key;
  let cnModels = [],
    cnKinds = {},
    cnReady = false,
    cnArchitecture,
    cnVersion = 0;
  const cnTargets = [null, null];
  function cnSummary(lab = false) {
    cnCards(null, lab).forEach((card, i) => (card.querySelector('.cnReuse').hidden = i === 0));
    const on = cnCards(null, lab).filter((c) => c.querySelector('.cnOn').checked);
    cnField('Summary', lab).textContent = cnField('Enabled', lab).disabled
      ? 'Недоступно'
      : cnField('Enabled', lab).checked
        ? on.map((c) => (c.querySelector('.cnKind').value === 'depth' ? 'Depth' : 'OpenPose')).join(' + ') ||
          'Нет карт'
        : 'Выкл.';
    cnField('Add', lab).disabled = cnCards(null, lab).length >= 8;
  }
  function modelsFor(kind) {
    return cnModels.filter((name) => !cnKinds[name] || cnKinds[name] === kind);
  }
  function controlModel(kind, wanted) {
    const models = modelsFor(kind);
    if (models.includes(wanted)) return wanted;
    return models.find((m) => /xinsir.*union.*sdxl/i.test(m)) || models[0] || '';
  }
  // Only unnamed maps can inherit a default. Never silently replace a saved model.
  function compatibleControls(entries, skipped) {
    const result = [];
    for (const c of entries) {
      if (c.enabled === false) continue;
      const model = cnReady && controlModel(c.kind, c.model);
      if (model && (!c.model || c.model === model)) result.push({ ...c, model });
      else skipped.push('ControlNet ' + kindTitle(c.kind) + (c.model ? ' «' + c.model + '»' : ''));
    }
    return result;
  }
  async function prepareControlSets(sets) {
    if (!cnReady) await refreshControls();
    const skipped = [];
    const ready = sets.map((set) => compatibleControls(set, skipped)).filter((set) => set.length);
    const warning = skipped.length
      ? 'Для текущей модели недоступны ' + [...new Set(skipped)].join(', ') + '. Карты пропущены.'
      : '';
    if (!ready.length) throw Error(warning || 'Включите хотя бы одну карту ControlNet.');
    return { ready, warning };
  }
  async function refreshControls() {
    const version = ++cnVersion;
    cnReady = false;
    const engine = engineValues();
    const arch = engine.architecture || 'unknown';
    if (cnArchitecture !== arch) {
      cnArchitecture = arch;
      cnModels = [];
      cnKinds = {};
      for (const card of document.querySelectorAll('.cnCard')) card.refreshModel();
    }
    const refresh = document.querySelectorAll('#cnRefresh,#labCnRefresh,.sceneRefresh');
    for (const button of refresh) button.disabled = true;
    const status = (text) => {
      for (const node of document.querySelectorAll('#cnStatus,#labCnStatus,.sceneModelStatus'))
        node.textContent = text;
    };
    try {
      const result = await call('control/models', engine);
      if (version !== cnVersion) return;
      cnModels = result.models;
      cnKinds = result.kinds || {};
      cnReady = true;
      for (const card of document.querySelectorAll('.cnCard')) card.refreshModel();
      for (const row of [...sceneRows(), ...$('sceneDraft').children])
        if (row.controlsMounted) syncSceneControls(row);
      if (arch === 'anima') {
        const missing = ['openpose', 'depth'].filter((kind) => !controlModel(kind)).map(kindTitle);
        status(
          missing.length
            ? 'Нет Anima LLLite для ' +
                missing.join(' и ') +
                '. Добавьте веса в ComfyUI/models/model_patches и обновите список.'
            : 'Anima LLLite · модель подбирается по типу карты.'
        );
      } else
        status(
          cnModels.length || arch === 'moss_image' || arch === 'krea2'
            ? ''
            : 'В ComfyUI нет моделей ControlNet.'
        );
    } catch (e) {
      if (version === cnVersion) status(e.message);
    } finally {
      if (version === cnVersion) for (const button of refresh) button.disabled = false;
    }
  }
  function cnView(image) {
    $('cnFull').src = image.src;
    $('cnFullTitle').textContent = image.alt;
    $('cnViewer').showModal();
  }
  $('cnClose').onclick = () => $('cnViewer').close();
  $('cnViewer').onclick = (e) => {
    if (e.target === $('cnViewer')) $('cnViewer').close();
  };
  $('cnViewer').onclose = () => $('cnFull').removeAttribute('src');
  // Library entries point at stored files. Each destination receives independent controls.
  const lib = $('setLibrary'),
    saveDialog = $('setSave');
  const kindTitle = (kind) => (kind === 'depth' ? 'Depth' : 'OpenPose');
  const mapInfo = (c) =>
    kindTitle(c.kind) +
    ' × ' +
    c.strength +
    ' · ' +
    c.start +
    '–' +
    c.end +
    '% · ' +
    (c.enabled === false
      ? 'Выкл.'
      : [c.first ? 'Первый проход' : '', c.hires ? 'Upscale' : ''].filter(Boolean).join(' + '));
  let library = null;
  function libraryProject() {
    return ui.host.projectId ? '«' + ui.savedName + '»' : '«Без проекта»';
  }
  for (const dialog of [lib, saveDialog, $('setBuilder')]) {
    for (const close of dialog.querySelectorAll('.libClose')) close.onclick = () => dialog.close();
    dialog.oncancel = (e) => {
      if (dialog.dataset.busy) e.preventDefault();
    };
  }
  function libBusy(dialog, on) {
    dialog.dataset.busy = on ? '1' : '';
    for (const child of dialog.children) child.inert = on;
  }
  function saveSetDialog(cards, button, item = null) {
    const rename = !!item;
    $('libSaveTitle').textContent = rename ? 'Переименовать набор' : 'Сохранить набор';
    $('libName').value = item?.name || '';
    saveDialog.hasDraft = () => $('libName').value !== (item?.name || '');
    $('libSaveError').textContent = '';
    $('libChoices').replaceChildren();
    const choices = [];
    let problem = '';
    for (const kind of ['openpose', 'depth']) {
      const options = [];
      cards.forEach((card, index) => {
        const c = card.draft();
        if (c.kind !== kind || !card.photo()) return;
        if (card.processing()) {
          problem = 'Дождитесь обработки карт.';
          return;
        }
        if (!c.map) {
          problem = 'Есть необработанные карты. Проверьте файлы.';
          return;
        }
        options.push({ c, index });
      });
      if (!options.length) continue;
      const label = document.createElement('label'),
        body = document.createElement('span');
      const select = document.createElement('select'),
        img = new Image();
      img.alt = kindTitle(kind);
      body.textContent = img.alt;
      for (const { c, index } of options)
        select.add(new Option('Блок ' + (index + 1) + ' · ' + mapInfo(c), String(index)));
      select.add(new Option('Не сохранять', ''));
      select.onchange = () => {
        img.hidden = !select.value;
        if (select.value) img.src = cnUrl(cards[+select.value].draft().map);
        $('libCommit').disabled = choices.every((el) => !el.value);
      };
      choices.push(select);
      select.onchange();
      body.append(select);
      label.append(img, body);
      $('libChoices').append(label);
    }
    $('libCommit').disabled = !rename && !choices.length;
    $('libSaveHint').textContent = rename
      ? 'Новое название будет видно в ' + libraryProject() + '.'
      : choices.length
        ? 'Набор сохранится в библиотеке ' + libraryProject() + '.'
        : problem || 'Сначала загрузите референс или готовую карту в ControlNet.';
    $('libForm').onsubmit = async (e) => {
      e.preventDefault();
      if (saveDialog.dataset.busy) return;
      const name = $('libName').value.trim();
      if (!name) {
        $('libSaveError').textContent = 'Введите название.';
        return;
      }
      libBusy(saveDialog, true);
      try {
        if (rename) {
          const result = await call('library/rename', { id: item.id, name, revision: item.revision });
          item.revision = result.revision;
          item.name = name;
          renderLibrary();
        } else {
          const selected = choices.filter((el) => el.value).map((el) => cards[+el.value].draft());
          await call('library/save', { name, cards: selected });
          button.dataset.caption ||= button.textContent;
          button.textContent = 'Сохранено ✓';
          clearTimeout(button.flash);
          button.flash = setTimeout(() => {
            button.textContent = button.dataset.caption;
          }, 2100);
        }
        saveDialog.close();
      } catch (err) {
        $('libSaveError').textContent = err.message;
      } finally {
        libBusy(saveDialog, false);
      }
    };
    saveDialog.showModal();
    $('libName').select();
  }
  function updateLibrarySelection() {
    const { selected, row, items, lab } = library;
    const count = selected.size;
    const existing = row
      ? cnSets(row).filter((group) =>
          Array.from(group.querySelector('.setSlots').children).some((c) => c.photo())
        ).length
      : cnCards(null, lab).filter((c) => c.photo()).length;
    const size = items.filter((item) => selected.has(item.id)).reduce((n, item) => n + item.cards.length, 0);
    const importing = library.importing;
    const overflow = importing
      ? count > sceneSetLimit
      : row
        ? existing + count > sceneSetLimit
        : existing + size > 8;
    $('libInsert').disabled = !count || overflow;
    $('libInsert').textContent =
      (importing ? 'Скопировать в проект' : existing ? 'Добавить' : 'Вставить') +
      (count ? ' · ' + count : '');
    $('libReplace').hidden = importing || !!row || !existing;
    $('libReplace').disabled = !count || size > 8;
    $('libHint').textContent = importing
      ? overflow
        ? 'Выберите не больше ' + sceneSetLimit + ' наборов.'
        : 'Выберите наборы для ' + libraryProject() + '. Оригиналы останутся в «Без проекта».'
      : overflow
        ? row
          ? 'В сцене может быть до ' + sceneSetLimit + ' наборов.'
          : 'В форме может быть до 8 карт.'
        : count
          ? 'Выбрано наборов · ' + count + '     /     Карт · ' + size
          : row
            ? 'Отметьте один или несколько наборов для случайного выбора.'
            : 'Выберите набор по названию. Нажмите на карту, чтобы увеличить её.';
    for (const node of $('libGrid').children) {
      if (!node.dataset.id) continue;
      const active = selected.has(node.dataset.id);
      node.classList.toggle('chosen', active);
      node.querySelector('.libSelect').setAttribute('aria-pressed', String(active));
      node.querySelector('.libSelect span').textContent = active ? '✓' : '';
    }
  }
  function renderLibrary() {
    const { items, selected } = library,
      grid = $('libGrid');
    const query = $('libSearch').value.toLowerCase().trim(),
      kind = $('libKind').value;
    const nodes = [];
    for (const item of items) {
      if (!item.name.toLowerCase().includes(query)) continue;
      if (kind !== 'all' && (item.cards.length === 2 ? 'pair' : item.cards[0].kind) !== kind) continue;
      const node = $('libItem').content.firstElementChild.cloneNode(true);
      node.dataset.id = item.id;
      const pick = node.querySelector('.libSelect');
      pick.querySelector('b').textContent = item.name;
      pick.onclick = () => {
        $('libError').textContent = '';
        if (selected.has(item.id)) selected.delete(item.id);
        else selected.add(item.id);
        updateLibrarySelection();
      };
      const photos = [
        ...new Set(item.cards.filter((c) => c.source && c.source !== c.map).map((c) => c.source)),
      ];
      const previews = node.querySelector('.libPreviews');
      function preview(key, title, fallback) {
        const zoom = document.createElement('button'),
          img = new Image(),
          label = document.createElement('span');
        zoom.type = 'button';
        img.loading = 'lazy';
        function show(id, text) {
          img.alt = item.name + ' · ' + text;
          label.textContent = text;
          zoom.title = 'Увеличить · ' + img.alt;
          img.src = cnUrl(id);
        }
        img.onerror = () => {
          if (fallback) {
            const card = fallback;
            fallback = null;
            show(card.map, kindTitle(card.kind));
          } else {
            label.textContent = 'Карта недоступна';
            zoom.disabled = true;
          }
        };
        show(key, title);
        zoom.onclick = () => cnView(img);
        zoom.append(img, label);
        previews.append(zoom);
      }
      for (const key of photos)
        preview(
          key,
          'Оригинал',
          item.cards.find((c) => c.source === key)
        );
      for (const card of item.cards) {
        if (!photos.length) preview(card.map, kindTitle(card.kind));
        const detail = document.createElement('button');
        detail.type = 'button';
        detail.className = 'mapLink';
        detail.textContent = mapInfo(card) + ' ↗';
        detail.title = 'Открыть карту ' + kindTitle(card.kind) + ' · ' + card.model;
        detail.onclick = () => {
          const img = new Image();
          img.src = cnUrl(card.map);
          img.alt = item.name + ' · ' + kindTitle(card.kind);
          cnView(img);
        };
        node.querySelector('.libDetails').append(detail);
      }
      if (library.importing) {
        node.querySelector('.libTools').remove();
        nodes.push(node);
        continue;
      }
      if (item.editable || photos.length) {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'link poseCopy';
        edit.textContent = item.editable ? 'Править копию' : 'Создать позу';
        edit.title = item.editable
          ? 'Открыть позу и сохранить как новый набор'
          : 'Распознать позу по исходнику';
        edit.onclick = () => openPoseMaker(item);
        node.querySelector('.libTools').prepend(edit);
      }
      node.querySelector('.libRename').onclick = () => saveSetDialog([], null, item);
      node.querySelector('.libDelete').onclick = async () => {
        if (
          !(await ui.host.ask(
            'Удалить «' + item.name + '» из библиотеки?',
            'Карты в проектах и генерациях сохранятся.',
            'Удалить',
            'trash'
          ))
        )
          return;
        libBusy(lib, true);
        try {
          await call('library/delete', { id: item.id, revision: item.revision });
          selected.delete(item.id);
          library.items = items.filter((it) => it.id !== item.id);
          renderLibrary();
        } catch (e) {
          $('libError').textContent = e.message;
        } finally {
          libBusy(lib, false);
        }
      };
      nodes.push(node);
    }
    if (!nodes.length) {
      const blank = document.createElement('p');
      blank.textContent = items.length
        ? 'По вашему запросу ничего не найдено.'
        : library.importing
          ? 'В «Без проекта» нет сохранённых наборов.'
          : 'Создайте OpenPose здесь или сохраните готовый набор из блока ControlNet.';
      nodes.push(blank);
    }
    grid.replaceChildren(...nodes);
    updateLibrarySelection();
  }
  async function openLibrary(row = null, lab = false, importing = false, selection = []) {
    const state = { row, lab, importing, items: [], selected: new Set(selection) };
    library = state;
    $('libImport').hidden = !ui.host.projectId;
    $('libImport').textContent = importing ? 'К наборам проекта' : 'Из «Без проекта»';
    $('buildSet').hidden = $('createPose').hidden = importing;
    $('libForceLabel').hidden = importing || !(lab && $('labOnly').checked);
    $('libForceHires').checked = !$('libForceLabel').hidden;
    $('libSearch').value = '';
    $('libKind').value = selection.length ? 'all' : parent.readPref('libKind', 'all');
    $('libTarget').textContent = importing
      ? 'Копирование наборов из «Без проекта»'
      : libraryProject() +
        '   /   ' +
        (row ? 'Вставка в сцену' : lab ? 'Вставка в тест LoRA' : 'Вставка в обычную генерацию');
    $('libGrid').replaceChildren();
    $('libError').textContent = '';
    $('libHint').textContent = 'Загрузка…';
    $('libInsert').disabled = true;
    $('libReplace').hidden = true;
    $('buildSet').disabled = true;
    if (!lib.open) lib.showModal();
    $('libSearch').focus();
    try {
      const result = await call(importing ? 'library/unassigned' : 'library/list');
      if (state !== library || !lib.open) return;
      state.items = result.items;
      renderLibrary();
      $('libGrid').scrollTop = 0;
      $('buildSet').disabled = false;
    } catch (e) {
      if (state === library) {
        $('libError').textContent = e.message;
        $('libHint').textContent = '';
      }
    }
  }
  $('libImport').onclick = () => openLibrary(library.row, library.lab, !library.importing);
  $('libSearch').oninput = $('libKind').onchange = renderLibrary;
  async function insertLibrary(replace) {
    const { row, lab, selected } = library;
    if (lib.dataset.busy || !selected.size) return;
    if (
      replace &&
      !(await ui.host.ask(
        'Заменить карты ControlNet?',
        'Вместо текущих карт будут загружены выбранные наборы.',
        'Заменить'
      ))
    )
      return;
    libBusy(lib, true);
    try {
      if (library.importing) {
        const { ids } = await call('library/import', { ids: Array.from(selected) });
        await openLibrary(row, lab, false, ids);
        return;
      }
      const { sets } = await call('library/load', { ids: Array.from(selected) });
      const { ready, warning } = await prepareControlSets(sets);
      applyControlSets(ready, row, lib, lab, replace);
      if (warning) ui.host.notify(warning);
    } catch (e) {
      $('libError').textContent = e.message;
    } finally {
      libBusy(lib, false);
    }
  }
  function applyControlSets(sets, row, dialog, lab = false, replace = false) {
    let focus;
    if (row) {
      if (!row.isConnected || !row.querySelector('.sceneDialog').open) throw Error('Откройте сцену заново.');
      const vacant = cnSets(row).filter((group) =>
        Array.from(group.querySelector('.setSlots').children).every((c) => !c.photo())
      );
      if (cnSets(row).length - vacant.length + sets.length > sceneSetLimit)
        throw Error('Слишком много наборов для этой сцены.');
      for (const cards of sets) {
        const empty = vacant.shift();
        if (empty) empty.querySelector('.setDelete').click();
        const pair = Object.fromEntries(cards.map((c) => [c.kind, c]));
        const group = addControlSet(row, pair, sets.length === 1);
        focus ||= group;
      }
      syncSceneControls(row);
      markChanges();
    } else {
      const existing = cnCards(null, lab),
        keep = existing.filter((c) => !replace && c.photo());
      const cards = sets.flat();
      if (keep.length + cards.length > 8) throw Error('В форме может быть до 8 карт ControlNet.');
      for (const card of existing)
        if (!keep.includes(card)) {
          card.dispose();
          card.remove();
        }
      cnField('Enabled', lab).checked = true;
      for (const entry of cards) {
        if (lab && $('labOnly').checked && $('libForceHires').checked) entry.hires = true;
        const card = cnAddCard(entry, null, null, lab);
        focus ||= card;
      }
      if (!keep.length && cnField('Auto', lab).checked) {
        const image = focus.querySelector('.cnSource img');
        const fit = () => {
          if (focus.isConnected && cnField('Auto', lab).checked && cnCards(null, lab)[0] === focus)
            cnFit(image, lab);
        };
        if (image.naturalWidth) fit();
        else image.addEventListener('load', fit, { once: true });
      }
      cnSummary(lab);
      unfold(focus);
    }
    dialog.close();
    refreshControls();
    focus.scrollIntoView({ block: 'nearest' });
    focus.querySelector('summary').focus({ preventScroll: true });
  }
  $('libInsert').onclick = () => insertLibrary(false);
  $('libReplace').onclick = () => insertLibrary(true);

  // Independent drafts. Opening or cancelling this dialog never edits the destination.
  const builder = $('setBuilder'),
    builderSlots = $('builderSlots');
  let builderFocus = null,
    editingSet = null;
  const builderCards = () => Array.from(builderSlots.querySelectorAll('.cnCard'));
  function builderStatus() {
    const cards = builderCards(),
      busy = cards.some((c) => c.processing());
    const ready = cards.filter((c) => c.draft().map);
    $('insertSet').disabled =
      $('builderCopy').disabled =
      $('builderSave').disabled =
        busy || !ready.length || cards.some((c) => c.photo() && !c.draft().map);
    $('builderStatus').textContent = busy
      ? 'Обрабатываю карты…'
      : ready.length
        ? 'В наборе · ' + ready.map((c) => kindTitle(c.draft().kind)).join(' + ')
        : 'Загрузите фото или выберите карту из набора.';
  }
  function builderSlot(slot, kind, config = {}, from = '') {
    const old = slot.querySelector('.cnCard');
    if (old) {
      old.dispose();
      old.remove();
    }
    const card = cnAddCard({ ...config, kind }, null, slot);
    if (!builderFocus || builderFocus === old) builderFocus = card;
    const label = document.createElement('label'),
      select = document.createElement('select');
    label.append('Карта из библиотеки', select);
    select.add(new Option('Выбрать набор…', ''));
    for (const item of library.items) {
      if (item.cards.some((c) => c.kind === kind)) select.add(new Option(item.name, item.id));
    }
    select.disabled = select.options.length === 1;
    if (from) select.value = from;
    select.options[0].disabled = true;
    card.querySelector('.cnClear').addEventListener('click', () => (select.selectedIndex = 0));
    card.addEventListener('builderupload', () => (select.selectedIndex = 0));
    select.onchange = () => {
      const entry = library.items.find((i) => i.id === select.value)?.cards.find((c) => c.kind === kind);
      if (entry) builderSlot(slot, kind, entry, select.value);
    };
    card.querySelector('.cnProcessor').closest('label').after(label);
    builderStatus();
  }
  let originalSetDraft = '';
  function setDraft() {
    return JSON.stringify([
      $('builderName').value,
      builderCards()
        .filter((c) => c.photo())
        .map((c) => c.draft()),
    ]);
  }
  builder.hasDraft = () => builderCards().some((c) => c.processing()) || setDraft() !== originalSetDraft;
  function leaveSetEditor() {
    return (
      !builder.hasDraft() ||
      ui.host.ask(
        'Закрыть редактор?',
        'Несохранённые изменения набора будут потеряны.',
        'Закрыть без сохранения'
      )
    );
  }
  function showSetBuilder(item = null) {
    editingSet = item;
    $('builderTitle').textContent = item ? 'Редактировать набор ControlNet' : 'Создать набор ControlNet';
    $('builderSave').textContent = item ? 'Сохранить изменения' : 'Сохранить набор';
    $('builderCopy').hidden = $('setActions').hidden = !item;
    $('builderHint').hidden = !!item;
    $('builderName').value = item?.name || '';
    $('builderError').textContent = '';
    builderFocus = null;
    for (const kind of ['openpose', 'depth']) {
      const slot = document.createElement('div');
      builderSlots.append(slot);
      const card = item?.cards.find((c) => c.kind === kind);
      builderSlot(slot, kind, card, card ? item.id : '');
    }
    originalSetDraft = setDraft();
    builder.showModal();
    builder.querySelector('.builderScroll').scrollTop = 0;
    $('builderName').focus();
    if (!cnModels.length) refreshControls();
  }
  $('buildSet').onclick = () => showSetBuilder();
  builder.onclose = () => {
    for (const card of builderCards()) card.dispose();
    builderSlots.replaceChildren();
    builderFocus = null;
    editingSet = null;
  };
  $('builderBoth').onclick = () => $('builderPhoto').click();
  $('builderPhoto').onchange = (e) => {
    const image = e.target.files[0];
    e.target.value = '';
    if (!image) return;
    for (const card of builderCards()) {
      card.uploadReference(image);
    }
  };
  builder.addEventListener('paste', (e) => {
    const image = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
    if (!image || !builderFocus) return;
    e.preventDefault();
    e.stopPropagation();
    builderFocus.upload(image);
  });
  function builderData() {
    const cards = builderCards().filter((c) => c.photo());
    if (!cards.length || cards.some((c) => c.processing() || !c.draft().map)) {
      throw Error('Дождитесь обработки или уберите незавершённую карту.');
    }
    if (cards.some((c) => !c.querySelector('.cnFirst').checked && !c.querySelector('.cnHires').checked)) {
      throw Error('Выберите проход для каждой карты.');
    }
    if (
      cards.some((c) => c.querySelector('input[type=number]:invalid') || c.draft().start >= c.draft().end)
    ) {
      throw Error('Проверьте силу и интервал карт. Начало должно быть раньше конца.');
    }
    return cards.map((c) => c.draft());
  }
  async function saveControlSet(copy = false) {
    if (builder.dataset.busy) return;
    const error = $('builderError');
    let name = $('builderName').value.trim();
    if (copy && editingSet && name === editingSet.name) {
      name = await ui.host.ask('Название копии', '', 'Создать копию', 'save', name.slice(0, 90) + ' · копия');
      if (!name) return;
    }
    error.textContent = '';
    if (!name) {
      error.textContent = 'Укажите название набора.';
      $('builderName').focus();
      return;
    }
    libBusy(builder, true);
    try {
      const data = builderData();
      const current = copy ? null : editingSet;
      const { id, revision, editable } = await call(current ? 'library/update' : 'library/save', {
        name,
        cards: data,
        id: current?.id,
        revision: current?.revision,
      });
      if (!lib.open) {
        builder.close();
        ui.cardDeck.reloadShelf(true);
        ui.host.notify((current ? 'Изменения сохранены · ' : 'Набор сохранён · ') + name);
        return;
      }
      library.items.unshift({ id, name, cards: data, revision, editable });
      library.selected.clear();
      library.selected.add(id);
      $('libSearch').value = '';
      $('libKind').value = 'all';
      $('libError').textContent = '';
      builder.close();
      renderLibrary();
      $('libGrid').scrollTop = 0;
    } catch (e) {
      error.textContent = e.message;
    } finally {
      libBusy(builder, false);
    }
  }
  $('builderSave').onclick = () => saveControlSet();
  $('builderCopy').onclick = () => saveControlSet(true);
  function poseDetector(config) {
    if (config?.source || config?.map || config?.detector)
      return config.detector === 'sdpose' ? 'sdpose' : 'auto';
    return parent.readPref('poseDetector', 'auto') === 'sdpose' ? 'sdpose' : 'auto';
  }

  const openPoseMaker = mountPose({
    token,
    libBusy,
    cnUrl,
    controlModel,
    call,
    lib,
    renderLibrary,
    poseDetector,
    get host() {
      return ui.host;
    },
    get library() {
      return library;
    },
    get cardDeck() {
      return ui.cardDeck;
    },
  });
  $('createPose').onclick = () => openPoseMaker();
  function standalonePose(build, items, item = null) {
    library = { items, selected: new Set(), row: null, lab: false, importing: false };
    if (build) showSetBuilder(item);
    else openPoseMaker();
  }

  function cnFit(image, lab = false) {
    if (lab && $('labOnly').checked) return;
    const ratio = image.naturalWidth / image.naturalHeight;
    if (!ratio || !Number.isFinite(ratio)) return;
    const h = Math.min(Math.sqrt((1024 * 1024) / ratio), 1536, 1536 / ratio);
    const side = (n) => Math.max(256, Math.round(n / 16) * 16);
    $(lab ? 'labW' : 'plainW').value = side(h * ratio);
    $(lab ? 'labH' : 'plainH').value = side(h);
    if (lab) ui.updateLabMode();
    else renderSize(true);
    for (const field of lab ? ['labW', 'labH'] : ['plainW', 'plainH']) saveControlPref($(field));
  }
  function cnAddCard(config = {}, row = null, slots = null, lab = false) {
    const building = !!slots && !row;
    const cards = () => (building ? builderCards() : cnCards(row, lab));
    const summary = () => (building ? builderStatus() : row ? syncSceneControls(row) : cnSummary(lab));
    const target = (card) => {
      if (building) builderFocus = card;
      else if (row) row.cnTarget = card;
      else cnTargets[+lab] = card;
    };
    const card = $('cnTemplate').content.firstElementChild.cloneNode(true);
    const q = (selector) => card.querySelector(selector);
    const kind = q('.cnKind'),
      processor = q('.cnProcessor'),
      model = q('.cnModel');
    const source = q('.cnSource img'),
      map = q('.cnMap img'),
      file = q('.cnFile');
    const note = q('.cnNote'),
      on = q('.cnOn'),
      first = q('.cnFirst'),
      hires = q('.cnHires');
    let thumb;
    if (building) {
      kind.closest('label').hidden = true;
      q('.cnFit').hidden = q('.cnDelete').hidden = true;
      q('.cnReuse').textContent = 'Взять фото из ' + (config.kind === 'depth' ? 'OpenPose' : 'Depth');
    }
    if (row) {
      file.multiple = true;
      kind.closest('label').hidden = true;
      q('.cnFit').hidden = q('.cnDelete').hidden = true;
      q('.cnReuse').textContent = 'Взять соседний референс';
      q('.cnMap').hidden = true;
      const settings = document.createElement('details');
      settings.className = 'cnOptions';
      const heading = document.createElement('summary');
      heading.textContent = 'Настройки карты';
      q('.cnBody').append(settings);
      settings.append(heading, model.closest('label'), q('.cnSliders'), q('.cnStages'), q('.cnHint'));
      thumb = document.createElement('img');
      thumb.alt = '';
      thumb.hidden = true;
      slots.closest('.controlSet').querySelector('.setThumbs').append(thumb);
    }
    const sliders = {};
    let photo = null,
      asset = null,
      version = 0,
      busy = false,
      local = '',
      fitPending = false;
    function message(value, error = false) {
      note.textContent = value;
      note.classList.toggle('problem', error);
    }
    function display() {
      const pose = kind.value === 'openpose';
      q('.cnManual').hidden = !pose;
      q('.cnManual').disabled = busy;
      processor.options[0].textContent = pose ? 'DWPose' : 'Depth Anything V2';
      const sdpose = processor.querySelector('[value=sdpose]');
      sdpose.hidden = sdpose.disabled = !pose;
      q('summary b').textContent = pose ? 'OpenPose' : 'Depth';
      q('summary small').textContent = on.checked
        ? '× ' +
          sliders.strength.value +
          ' · ' +
          [first.checked ? 'Первый проход' : '', hires.checked ? 'Upscale' : ''].filter(Boolean).join(' + ')
        : 'Выкл.';
      q('.cnHint').hidden = !hires.checked || Number(sliders.end.value) === 100;
      q('.cnMap span').textContent = pose ? 'Карта позы' : 'Карта глубины';
      q('.cnRun').disabled = busy || !photo;
      if (row) {
        if (!photo) q('summary small').textContent = 'Не задано';
        else if (busy) q('summary small').textContent = 'Обработка…';
        else if (!asset) q('summary small').textContent = 'Проверьте файл';
        q('.cnMap').hidden = !photo;
        q('.cnPair').classList.toggle('empty', !photo);
        q('.cnClear').hidden = !photo;
        q('.cnRun').hidden = !photo || processor.value === 'ready';
      }
      q('.cnMap').disabled = !asset;
      q('.cnClear').disabled = !photo;
      q('.cnFit').disabled = !photo || !source.naturalWidth;
      q('.cnSource small').hidden = !source.hidden;
      q('.cnMap small').hidden = !map.hidden;
      q('.cnMap small').textContent = busy ? 'Обработка…' : 'После обработки';
      if (thumb) {
        thumb.hidden = !asset;
        if (asset && thumb.src !== source.src) thumb.src = source.src;
        if (!asset) thumb.removeAttribute('src');
      }
      summary();
    }
    function removePhoto() {
      version++;
      busy = false;
      photo = asset = null;
      fitPending = false;
      if (local) URL.revokeObjectURL(local);
      local = '';
      file.value = '';
      for (const img of [source, map]) {
        img.hidden = true;
        img.removeAttribute('src');
      }
      message('');
      display();
    }
    async function process() {
      if (!photo) return;
      const ticket = ++version;
      busy = true;
      asset = null;
      map.hidden = true;
      map.removeAttribute('src');
      message(
        processor.value === 'sdpose' ? 'Распознаю позу с помощью SDPose Wholebody…' : 'Обрабатываю референс…'
      );
      display();
      try {
        const method = processor.value === 'auto' ? kind.value : processor.value;
        const body = typeof photo === 'string' ? await (await fetch(cnUrl(photo))).blob() : photo;
        const response = await fetch('/control/process/' + method, {
          method: 'POST',
          headers: { 'X-Session': token },
          body,
        });
        const result = await response.json();
        if (ticket !== version || !card.isConnected) return;
        if (!response.ok) throw Error(result.message);
        asset = result;
        map.src = cnUrl(result.map);
        map.hidden = false;
        message(method === 'ready' ? 'Карта загружена.' : 'Карта готова. Нажмите на неё, чтобы увеличить.');
      } catch (e) {
        if (version === ticket) message(e.message, true);
      } finally {
        if (version === ticket) {
          busy = false;
          display();
          if (row) markChanges();
          ui.host.changed();
        }
      }
    }
    const validFile = (image) =>
      image.size <= 32 * 1024 * 1024 && /^image\/(png|jpeg|webp|bmp)$/i.test(image.type);
    function upload(image) {
      if (!image || !card.isConnected || row?.querySelector('.sceneBody').disabled) return;
      if (typeof image !== 'string' && !validFile(image)) {
        message('Выберите PNG, JPEG, BMP или WebP до 32 МБ.', true);
        return;
      }
      if (building) card.dispatchEvent(new Event('builderupload'));
      removePhoto();
      photo = image;
      local = typeof image === 'string' ? '' : URL.createObjectURL(photo);
      on.checked = true;
      if (!row && !building) cnField('Enabled', lab).checked = true;
      card.open = true;
      unfold(card);
      fitPending = true;
      source.src = local || cnUrl(photo);
      source.hidden = false;
      process();
    }
    function uploadFiles(files) {
      if (!row || files.length < 2) return upload(files[0]);
      if (row.querySelector('.sceneBody').disabled) return;
      const images = Array.from(files),
        sets = cnSets(row);
      const start = sets.indexOf(slots.closest('.controlSet'));
      const column = kind.value === 'openpose' ? 0 : 1;
      const vacant = sets
        .slice(start + 1)
        .map((set) => set.querySelector('.setSlots').children[column])
        .filter((c) => !c.photo());
      if (images.length - 1 > vacant.length + sceneSetLimit - sets.length) {
        message('В сцене может быть до ' + sceneSetLimit + ' наборов.', true);
        return;
      }
      if (!images.every(validFile)) {
        message('Выберите PNG, JPEG, BMP или WebP до 32 МБ каждый.', true);
        return;
      }
      const settings = { ...card.draft(), source: '', map: '' };
      upload(images.shift());
      for (const image of images) {
        const next =
          vacant.shift() ||
          addControlSet(row, { [kind.value]: settings }, false).querySelector('.setSlots').children[column];
        next.querySelector('.cnProcessor').value = processor.value;
        next.upload(image);
      }
      target(card);
    }
    card.upload = upload;
    card.uploadReference = (image) => {
      if (processor.value === 'ready') processor.value = kind.value === 'openpose' ? poseDetector() : 'auto';
      upload(image);
    };
    card.photo = () => photo;
    q('.cnReuse').onclick = () => {
      const ref = (
        building
          ? cards().find((c) => c !== card)
          : row
            ? Array.from(slots.children).find((c) => c !== card)
            : cards()[0]
      )?.photo();
      if (!ref) {
        message('Сначала загрузите референс.', true);
        return;
      }
      upload(ref);
    };
    card.dispose = () => {
      version++;
      if (local) URL.revokeObjectURL(local);
    };
    card.processing = () => busy;
    card.draft = () => ({
      kind: kind.value,
      model: model.value,
      enabled: on.checked,
      first: first.checked,
      hires: hires.checked,
      ready: processor.value === 'ready',
      detector: kind.value === 'openpose' ? processor.value : undefined,
      source: asset?.source || '',
      map: asset?.map || '',
      strength: +sliders.strength.value,
      start: +sliders.start.value,
      end: +sliders.end.value,
    });
    card.values = () => {
      if (!on.checked) return null;
      let error = busy
        ? 'Дождитесь обработки референса.'
        : !asset
          ? 'Добавьте референс или отключите пустой блок ControlNet.'
          : !modelsFor(kind.value).includes(model.value)
            ? 'Обновите список и выберите установленную модель ControlNet.'
            : !first.checked && !hires.checked
              ? 'Выберите проход ControlNet.'
              : Object.values(sliders).some((el) => !el.checkValidity())
                ? 'Проверьте значения силы и интервала ControlNet.'
                : +sliders.start.value >= +sliders.end.value
                  ? 'Начало должно быть раньше конца.'
                  : '';
      if (error) {
        card.open = true;
        unfold(card);
        message(error, true);
        card.scrollIntoView({ block: 'center' });
        throw Error(error);
      }
      return {
        ...asset,
        kind: kind.value,
        model: model.value,
        ready: processor.value === 'ready',
        detector: kind.value === 'openpose' ? processor.value : undefined,
        first: first.checked,
        hires: hires.checked,
        strength: +sliders.strength.value,
        start: +sliders.start.value,
        end: +sliders.end.value,
      };
    };
    card.addEventListener('focusin', () => target(card));
    card.addEventListener('pointerdown', () => target(card));
    card.addEventListener('change', () => {
      display();
      if (row) markChanges();
    });
    card.ondragover = (e) => {
      e.preventDefault();
      card.classList.add('dragging');
    };
    card.ondragleave = (e) => {
      if (!card.contains(e.relatedTarget)) card.classList.remove('dragging');
    };
    card.ondrop = (e) => {
      e.preventDefault();
      card.classList.remove('dragging');
      uploadFiles(e.dataTransfer.files);
    };
    q('.cnUpload').onclick = () => file.click();
    file.onchange = () => {
      uploadFiles(file.files);
      file.value = '';
    };
    q('.cnSource').onclick = () => (source.hidden ? file.click() : cnView(source));
    q('.cnMap').onclick = () => cnView(map);
    source.onload = () => {
      if (!row && !building && fitPending && cnField('Auto', lab).checked && card === cards()[0])
        cnFit(source, lab);
      fitPending = false;
      display();
    };
    source.onerror = map.onerror = () => {
      if (!row) asset = null;
      display();
      message('Не удалось открыть референс или карту. Загрузите файл заново.', true);
    };
    q('.cnFit').onclick = () => cnFit(source, lab);
    q('.cnClear').onclick = () => {
      removePhoto();
      if (row) markChanges();
    };
    q('.cnRun').onclick = process;
    q('.cnManual').onclick = () => {
      if (busy || kind.value !== 'openpose') return;
      openPoseMaker(null, false, {
        ref: asset?.source || photo,
        map: asset?.map,
        detector: processor.value === 'sdpose' ? 'sdpose' : 'auto',
        apply(result, method) {
          if (!card.isConnected) return;
          if (building) card.dispatchEvent(new Event('builderupload'));
          const changed = result.source !== asset?.source;
          removePhoto();
          asset = result;
          photo = result.source;
          processor.value = result.source === result.map ? 'ready' : method;
          on.checked = true;
          if (!row && !building) cnField('Enabled', lab).checked = true;
          fitPending = changed;
          source.src = cnUrl(result.source);
          map.src = cnUrl(result.map);
          source.hidden = map.hidden = false;
          message('Ручная разметка применена.');
          display();
          if (row) markChanges();
          ui.host.changed();
        },
      });
    };
    q('.cnPaste').onclick = async () => {
      try {
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find((t) => t.startsWith('image/'));
          if (type) {
            upload(await item.getType(type));
            return;
          }
        }
        message('В буфере обмена нет изображения.', true);
      } catch {
        message('Нажмите Ctrl+V, чтобы вставить изображение.', true);
      }
    };
    if (!row && !building)
      q('.cnDelete').onclick = () => {
        card.dispose();
        card.remove();
        target(null);
        if (!cards().length) cnField('Enabled', lab).checked = false;
        summary();
        rememberControlSettings(lab);
      };
    kind.value = config.kind || 'openpose';
    processor.value = config.ready ? 'ready' : kind.value === 'openpose' ? poseDetector(config) : 'auto';
    on.checked = config.enabled !== false;
    first.checked = config.first ?? true;
    hires.checked = !!config.hires;
    const choices = new Map();
    const selectionKey = () => cnArchitecture + ':' + kind.value;
    model.onchange = () => choices.set(selectionKey(), model.value);
    card.refreshModel = () => {
      const models = modelsFor(kind.value);
      const wanted = choices.get(selectionKey()) || config.model;
      const value = controlModel(kind.value, wanted);
      model.replaceChildren(...models.map((name) => new Option(name, name)));
      if ((row || building) && wanted && !models.includes(wanted)) {
        model.add(new Option(wanted + (cnReady ? ' · недоступно' : ''), wanted));
        model.value = wanted;
      } else if (!value) {
        const label = cnArchitecture === 'anima' ? 'Нет LLLite · ' + kindTitle(kind.value) : 'Нет моделей';
        model.add(new Option(label, !cnModels.length ? wanted || '' : ''));
      } else model.value = value;
      model.disabled = !value;
    };
    card.refreshModel();
    const depth = kind.value === 'depth';
    for (const [key, title, initial, min, max, step] of [
      ['strength', 'Сила', depth ? 0.45 : 0.75, 0.01, 10, 0.01],
      ['start', 'Начало, %', 0, 0, 99, 1],
      ['end', 'Конец, %', depth ? 65 : 80, 1, 100, 1],
    ]) {
      const label = document.createElement('label');
      label.textContent = title;
      const range = document.createElement('input'),
        num = document.createElement('input');
      range.type = 'range';
      num.type = 'number';
      for (const el of [range, num]) {
        el.min = min;
        el.max = max;
        el.step = step;
        el.value = config[key] ?? initial;
        el.setAttribute('aria-label', title);
        label.append(el);
      }
      if (key === 'strength') range.max = 2;
      num.required = true;
      num.setAttribute('form', 'cnCardValues');
      range.oninput = () => {
        num.value = range.value;
        display();
      };
      num.oninput = () => {
        range.value = num.value;
        display();
      };
      sliders[key] = num;
      q('.cnSliders').append(label);
    }
    kind.onchange = () => {
      card.refreshModel();
      const pose = kind.value === 'openpose';
      if (processor.value !== 'ready') processor.value = pose ? poseDetector() : 'auto';
      sliders.strength.value = pose ? 0.75 : 0.45;
      sliders.end.value = pose ? 80 : 65;
      sliders.strength.oninput();
      sliders.end.oninput();
      if (processor.value !== 'ready') process();
    };
    processor.onchange = () => {
      if (kind.value === 'openpose' && processor.value !== 'ready')
        parent.remember('poseDetector', processor.value);
      process();
    };
    if (config.source && config.map) {
      photo = config.source;
      asset = { source: config.source, map: config.map };
      source.src = cnUrl(photo);
      map.src = cnUrl(config.map);
      source.hidden = map.hidden = false;
    }
    (slots || cnField('List', lab)).append(card);
    if (!row && !building) target(card);
    display();
    return card;
  }
  function cnReset(entries = [], lab = false) {
    for (const card of cnCards(null, lab)) card.dispose();
    cnField('List', lab).replaceChildren();
    cnTargets[+lab] = null;
    cnField('Enabled', lab).checked = !!entries.length;
    for (const entry of entries) cnAddCard(entry, null, null, lab);
    if (!entries.length) cnAddCard({}, null, null, lab);
    const panel = $(lab ? 'labControl' : 'plainControl');
    if (isReady() && panel.classList.contains('folded') === !!entries.length)
      panel.querySelector('.blockToggle').click();
    cnSummary(lab);
    refreshControls();
  }
  for (const lab of [false, true]) {
    cnField('Refresh', lab).onclick = refreshControls;
    const panel = $(lab ? 'labControl' : 'plainControl'),
      save = panel.querySelector('.saveSet');
    panel.querySelector('.fromLibrary').onclick = () => openLibrary(null, lab);
    save.onclick = () => saveSetDialog(cnCards(null, lab), save);
    cnField('Add', lab).onclick = () => {
      cnField('Enabled', lab).checked = true;
      const card = cnAddCard(
        {
          kind: cnCards(null, lab).some((c) => c.querySelector('.cnKind').value === 'openpose')
            ? 'depth'
            : 'openpose',
        },
        null,
        null,
        lab
      );
      card.scrollIntoView({ block: 'nearest' });
      rememberControlSettings(lab);
    };
    cnField('Enabled', lab).onchange = () => {
      if (cnField('Enabled', lab).checked) {
        unfold(cnField('List', lab));
        if (!cnCards(null, lab).length) cnAddCard({}, null, null, lab);
        refreshControls();
      }
      cnSummary(lab);
      rememberControlSettings(lab);
    };
    cnField('Auto', lab).onchange = () => {
      const img = cnCards(null, lab)[0]?.querySelector('.cnSource img');
      if (cnField('Auto', lab).checked && img) cnFit(img, lab);
    };
  }
  document.addEventListener('paste', (e) => {
    if (e.defaultPrevented || document.body.classList.contains('noModelControl')) return;
    const lab = !$('labPanel').hidden;
    const row = document.querySelector('.sceneDialog[open]')?.closest('.sceneRow');
    if (
      document.querySelector('dialog[open]:not(.sceneDialog,#libraryPanel,#taggerPage)') ||
      (!row && ($('libraryPanel').open || $('taggerPage').open)) ||
      (!row && !lab && $('manualPanel').hidden) ||
      row?.querySelector('.sceneBody').disabled
    )
      return;
    const image = Array.from(e.clipboardData.files).find((file) => file.type.startsWith('image/'));
    if (!image) return;
    e.preventDefault();
    const card = row
      ? row.cnTarget || cnCards(row)[0] || addControlSet(row).querySelector('.cnCard')
      : cnTargets[+lab] || cnCards(null, lab)[0] || cnAddCard({}, null, null, lab);
    if (row) card.closest('.controlSet').open = true;
    if (row && !cnModels.length) refreshControls();
    card.upload(image);
    card.scrollIntoView({ block: 'nearest' });
  });

  return {
    addControlSet,
    compatibleControls,
    prepareControlSets,
    get architecture() {
      return cnArchitecture;
    },
    get ready() {
      return cnReady;
    },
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
    get cnModels() {
      return cnModels;
    },
    get editingSet() {
      return editingSet;
    },
  };
}
