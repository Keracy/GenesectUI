import { $ } from './dom.js';
export function mountScenes(ui) {
  const {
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
  } = ui;
  function groupEnd(text, start) {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === '{') depth++;
      if (text[i] === '}' && --depth === 0) return i;
    }
    return -1;
  }
  function blockOptions(text) {
    text = text.trim();
    const wrapped = text.startsWith('{') && groupEnd(text, 0) === text.length - 1 && text.includes('|');
    if (wrapped) text = text.slice(1, -1);
    const items = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '{') {
        const end = groupEnd(text, i);
        if (end < 0) break;
        i = end;
      } else if (text[i] === '|' || (!wrapped && text[i] === '\n')) {
        items.push(text.slice(start, i).trim());
        start = i + 1;
      }
    }
    items.push(text.slice(start).trim());
    return items.filter(Boolean);
  }
  let sceneId = 0;
  function sceneRows() {
    return Array.from($('sceneList').querySelectorAll(':scope > .sceneRow'));
  }
  function sceneSummary(row) {
    const name = row.querySelector('.sceneName').value.trim(),
      snippet = row.querySelector('.sceneSnippet');
    snippet.classList.toggle('named', !!name);
    snippet.textContent =
      name || row.querySelector('.positive').value.trim().replace(/\s+/g, ' ').slice(0, 180) || 'Без промпта';
    const button = row.querySelector('.sceneEdit'),
      title = button.querySelector('strong').textContent;
    button.title =
      'Редактировать · ' + (name || title) + '\nПеретащите в рандомайзер или нажмите Shift + Enter';
    button.setAttribute('aria-label', 'Редактировать · ' + title + (name ? ' · ' + name : ''));
    const maps = row.querySelector('.sceneMaps'),
      active = row.controlDraft.filter((c) => c.enabled !== false);
    const count = new Set(active.map((c) => c.group)).size;
    maps.textContent =
      count === 1
        ? active.map((c) => (c.kind === 'depth' ? 'Depth' : 'OpenPose')).join(' + ')
        : 'Наборы · ' + count;
    const incomplete = active.some(
      (c) => !c.map || !c.model || (!c.first && !c.hires) || c.start >= c.end || c.strength <= 0
    );
    maps.classList.toggle('sceneMapWarning', incomplete);
    if (incomplete) maps.textContent += ' · …';
    maps.hidden = !active.length;
  }
  function editScene(row) {
    const dialog = row.querySelector('.sceneDialog');
    if (dialog.open) return;
    ui.promptTags.scene(row);
    dialog.showModal();
    row.querySelector('.sceneScroll').scrollTop = 0;
    row.querySelector('.sceneName').focus({ preventScroll: true });
    if (!row.controlsMounted) {
      row.controlsMounted = true;
      const groups = new Map();
      for (const entry of row.controlDraft) {
        if (!groups.has(entry.group)) groups.set(entry.group, {});
        groups.get(entry.group)[entry.kind] = entry;
      }
      for (const pair of groups.values()) ui.addControlSet(row, pair, groups.size === 1);
      ui.syncSceneControls(row);
    }
    if (ui.cnCards(row).length) ui.refreshControls();
  }
  function disposeScene(row) {
    for (const card of row.querySelectorAll('.cnCard')) card.dispose();
    if (row.querySelector('.sceneDialog').open) row.querySelector('.sceneDialog').close();
  }
  $('sceneHelpOpen').onclick = () => $('sceneHelp').showModal();
  $('sceneHelpClose').onclick = () => $('sceneHelp').close();
  function labelScenes() {
    const rows = sceneRows();
    rows.forEach((row, i) => {
      const title = 'Сцена ' + (i + 1);
      row.querySelector('.sceneEdit strong').textContent = title;
      row.querySelector('.sceneTitle h2').textContent = title;
      sceneSummary(row);
      row.querySelector('legend').textContent = title + ' — число персонажей';
      const count = Number(row.querySelector('input[type=radio]:checked').value);
      row.querySelector('.sceneCount').textContent = count + (count === 1 ? ' персонаж' : ' персонажа');
      const tools = row.querySelector('.roleTools');
      tools.setAttribute('aria-label', title + ' — вставить роль');
      tools.querySelectorAll('button').forEach((button, j) => {
        button.hidden = j >= count;
      });
      row.querySelector('.positive').setAttribute('aria-label', title + ' — промпт');
      row.querySelector('.sceneName').setAttribute('aria-label', title + ' — название сцены');
      row.querySelector('.sceneGuidance').setAttribute('aria-label', title + ' — Guidance');
      row.querySelector('.exclude').setAttribute('aria-label', title + ' — негативный промпт');
      row.querySelector('.removeScene').setAttribute('aria-label', 'Удалить сцену ' + (i + 1));
    });
    ui.cardDeck.renderRandom('scenes');
  }
  function bindSceneCover(row, cover) {
    const tools = row.querySelector('.sceneCoverTools'),
      input = tools.querySelector('.coverInput');
    const feedback = tools.querySelector('.coverStatus');
    function display(key) {
      row.dataset.cover = key;
      for (const image of row.querySelectorAll('.sceneCover img,.sceneCoverTools img')) {
        image.hidden = !key;
        if (key) image.src = '/avatar/' + ui.token + '/' + key;
        else image.removeAttribute('src');
      }
      tools.querySelector('.coverCrop').hidden = tools.querySelector('.coverClear').hidden = !key;
      feedback.textContent = '';
    }
    let lastCrop = null;
    async function upload(url, previous = null) {
      row.coverSaving = true;
      tools.inert = true;
      feedback.textContent = '';
      try {
        const image = previous?.image || new Image();
        if (!previous) {
          image.src = url;
          try {
            await image.decode();
          } catch {
            throw Error('Не удалось прочитать изображение.');
          }
        }
        const cropped = await ui.cardDeck.crop(image, previous?.box);
        if (!cropped || !row.isConnected) return;
        feedback.textContent = 'Сохранение…';
        const result = await call('cards/cover', { image: cropped.encoded });
        if (row.isConnected) {
          lastCrop = cropped;
          display(result.cover);
          if (!row.closest('#sceneDraft')) markChanges();
        }
      } catch (e) {
        feedback.textContent = e.message;
        ui.host.notify(e.message);
      } finally {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
        row.coverSaving = false;
        tools.inert = false;
      }
    }
    tools.querySelector('.coverGallery').onclick = () => ui.cardDeck.pickCover(upload);
    tools.querySelector('.coverCrop').onclick = () => upload(tools.querySelector('img').src, lastCrop);
    tools.querySelector('.coverFile').onclick = () => input.click();
    input.onchange = () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (
        !['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(file.type) ||
        file.size > 32 * 1024 * 1024
      ) {
        feedback.textContent = 'Выберите PNG, JPEG, WebP или AVIF до 32 МБ.';
        return;
      }
      upload(URL.createObjectURL(file));
    };
    tools.querySelector('.coverClear').onclick = () => {
      lastCrop = null;
      display('');
      markChanges();
    };
    row.querySelector('.sceneDialog').addEventListener('close', () => {
      lastCrop = null;
    });
    display(cover);
  }
  function addScene(
    {
      count = 1,
      name: sceneName = '',
      cover = '',
      prompt = '',
      negative = '',
      enabled = true,
      guidance = '',
      loras = [],
      controls = [],
      control_fit = false,
    } = {},
    standalone = false
  ) {
    const row = $('sceneRow').content.firstElementChild.cloneNode(true);
    if (document.body.classList.contains('noModelControl'))
      toggleSceneControl(row.querySelector('.sceneControl'), $('cnEnabled').parentElement.title);
    bindSceneCover(row, cover);
    const name = 'scene' + ++sceneId;
    const edit = row.querySelector('.sceneEdit'),
      dialog = row.querySelector('.sceneDialog');
    dialog.id = name + 'Dialog';
    row.querySelector('.sceneTitle h2').id = name + 'Title';
    dialog.setAttribute('aria-labelledby', name + 'Title');
    edit.setAttribute('aria-controls', dialog.id);
    edit.onclick = () => editScene(row);
    row.controlDraft = controls;
    row.querySelector('.sceneFit').checked = control_fit;
    const close = () => dialog.close();
    row.querySelector('.sceneClose').onclick = close;
    row.querySelector('.sceneDone').onclick = close;
    const save = row.querySelector('.saveScene');
    save.onclick = async () => {
      const feedback = row.querySelector('.sceneFeedback');
      save.disabled = true;
      try {
        if (row.coverSaving || ui.cnCards(row).some((c) => c.processing()))
          throw Error('Дождитесь обработки обложки и карт.');
        if (row.controlDraft.some((c) => c.enabled && !c.map))
          throw Error('Проверьте обработку карт ControlNet.');
        const card = readScene(row);
        card.name ||= row.querySelector('.sceneTitle h2').textContent;
        await call('cards/save', { kind: 'scenes', card });
        save.textContent = 'Сохранено';
        ui.host.notify('В библиотеке · ' + card.name);
        ui.cardDeck.reloadShelf();
        setTimeout(() => {
          save.textContent = 'Сохранить в библиотеку';
        }, 1700);
      } catch (e) {
        feedback.textContent = e.message;
        feedback.classList.add('problem');
      } finally {
        save.disabled = false;
      }
    };
    dialog.onclose = () => {
      sceneSummary(row);
      ui.cardDeck.renderRandom('scenes');
      markChanges();
      clearTimeout(ui.timer);
      validatePrompts();
    };
    row.querySelector('.sceneRefresh').onclick = () => ui.refreshControls();
    row.querySelector('.fromLibrary').onclick = () => ui.openLibrary(row);
    row.querySelector('.addControlSet').onclick = () => {
      const group = ui.addControlSet(row);
      if (!group) return;
      if (!ui.cnModels.length) ui.refreshControls();
      group.scrollIntoView({ block: 'nearest' });
      group.querySelector('.setBoth').focus({ preventScroll: true });
    };
    row.enabled = enabled;
    if (!standalone) ui.cardDeck.enableSceneDrag(row);
    for (const radio of row.querySelectorAll('input[type=radio]')) {
      radio.name = name + 'Count';
      radio.checked = Number(radio.value) === count;
    }
    const positive = row.querySelector('.positive'),
      exclude = row.querySelector('.exclude');
    const level = row.querySelector('.sceneGuidance');
    level.name = name + 'Guidance';
    level.value = guidance;
    positive.name = name + 'Prompt';
    positive.value = prompt;
    const nameInput = row.querySelector('.sceneName');
    nameInput.name = name + 'Name';
    nameInput.value = sceneName;
    positive.id = name + 'Prompt';
    row.querySelector('.scenePromptLabel').htmlFor = positive.id;
    for (const button of row.querySelectorAll('.roleTools button')) {
      button.onclick = () => {
        if (positive.classList.contains('viewAsTags')) {
          ui.promptTags.append(positive, button.textContent);
          return;
        }
        positive.focus();
        positive.setRangeText(button.textContent, positive.selectionStart, positive.selectionEnd, 'end');
        positive.dispatchEvent(new Event('input', { bubbles: true }));
      };
    }
    exclude.name = name + 'Negative';
    exclude.value = negative;
    row.querySelector('details').open = !!negative;
    initLoras(row, loras);
    row.querySelector('.removeScene').onclick = async () => {
      if (
        (row.dataset.cover ||
          nameInput.value.trim() ||
          positive.value ||
          exclude.value ||
          level.value ||
          readLoras(row).length ||
          row.controlDraft.length) &&
        !(await ui.host.ask(
          'Удалить сцену?',
          'Все настройки этой сцены будут удалены из проекта.',
          'Удалить сцену',
          'trash'
        ))
      )
        return;
      disposeScene(row);
      row.remove();
      labelScenes();
      clearTimeout(ui.timer);
      validatePrompts();
      markChanges();
    };
    $(standalone ? 'sceneDraft' : 'sceneList').append(row);
    return row;
  }
  function editLibraryScene(item) {
    const row = addScene(item, true),
      dialog = row.querySelector('.sceneDialog');
    const name = row.querySelector('.sceneName'),
      save = row.querySelector('.sceneDone');
    const feedback = row.querySelector('.sceneFeedback');
    row.querySelector('.sceneBar').hidden = true;
    row.querySelector('.sceneTitle h2').textContent = item.id ? 'Редактировать сцену' : 'Новая сцена';
    row.querySelector('.removeScene').hidden = true;
    row.querySelector('.saveScene').hidden = true;
    save.textContent = item.id ? 'Сохранить изменения' : 'Сохранить в библиотеку';
    const roles = () => {
      const count = Number(row.querySelector('.people input:checked').value);
      row.querySelectorAll('.roleTools button').forEach((button, i) => (button.hidden = i >= count));
    };
    roles();
    row.querySelector('.people').oninput = roles;
    dialog.onclose = () => {
      disposeScene(row);
      row.remove();
    };
    dialog.oncancel = (e) => {
      if (dialog.inert) e.preventDefault();
    };
    dialog.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        e.preventDefault();
        save.click();
      }
    };
    save.onclick = async () => {
      if (dialog.inert) return;
      dialog.inert = true;
      try {
        if (row.coverSaving || ui.cnCards(row).some((c) => c.processing()))
          throw Error('Дождитесь обработки обложки и карт.');
        if (row.controlDraft.some((c) => c.enabled && !c.map))
          throw Error('Проверьте обработку карт ControlNet.');
        const card = readScene(row);
        if (!card.name) throw Error('Укажите название сцены.');
        await call(item.id ? 'cards/update' : 'cards/save', { kind: 'scenes', id: item.id, card });
        dialog.close();
        ui.cardDeck.reloadShelf(true);
        ui.host.notify('В библиотеке · ' + card.name);
      } catch (e) {
        feedback.textContent = e.message;
        feedback.classList.add('problem');
      } finally {
        dialog.inert = false;
        if (!name.value.trim()) name.focus();
      }
    };
    editScene(row);
    const initial = JSON.stringify(readScene(row));
    dialog.hasDraft = () =>
      row.coverSaving ||
      ui.cnCards(row).some((c) => c.processing()) ||
      JSON.stringify(readScene(row)) !== initial;
  }
  function setScenes(scenes) {
    for (const row of sceneRows()) disposeScene(row);
    $('sceneList').replaceChildren();
    for (const scene of scenes) addScene(scene);
    labelScenes();
  }
  $('addScene').onclick = () => {
    const row = addScene({ enabled: false });
    labelScenes();
    editScene(row);
    clearTimeout(ui.timer);
    validatePrompts();
    markChanges();
  };
  $('sceneList').addEventListener('input', (event) => {
    if (event.target.closest('.sceneControl')) return;
    if (event.target.matches('.sceneName')) return;
    if (event.target.matches('input[type=radio],input[type=checkbox]')) {
      labelScenes();
      clearTimeout(ui.timer);
      validatePrompts();
    } else scheduleValidation();
  });
  $('guidance').oninput = scheduleValidation;
  globalLoras.addEventListener('input', (event) => {
    if (event.target.matches('input')) {
      refreshInherited();
      scheduleValidation();
    }
  });
  function readScene(row) {
    const name = row.querySelector('.sceneName').value.trim();
    const guidance = row.querySelector('.sceneGuidance').value.trim();
    const loras = readLoras(row);
    return {
      count: Number(row.querySelector('input[type=radio]:checked').value),
      enabled: row.enabled,
      prompt: row.querySelector('.positive').value,
      negative: row.querySelector('.exclude').value,
      ...(name ? { name } : {}),
      ...(row.dataset.cover ? { cover: row.dataset.cover } : {}),
      ...(row.controlDraft.length
        ? {
            // Unopened scenes have no mounted selects to update on checkpoint changes.
            controls: row.controlsMounted
              ? row.controlDraft
              : row.controlDraft.map((c) => ({
                  ...c,
                  model: ui.controlModel(c.kind, c.model) || c.model,
                })),
          }
        : {}),
      ...(row.controlDraft.length && row.querySelector('.sceneFit').checked ? { control_fit: true } : {}),
      ...(guidance ? { guidance } : {}),
      ...(loras.length ? { loras } : {}),
    };
  }
  function promptData() {
    const global_loras = readLoras(globalLoras);
    const hires_loras = readLoras(hiresLoras);
    const scenes = sceneRows().map(readScene);
    return {
      ...values(editorIds),
      ...ui.cardDeck.snapshot(),
      scenes,
      ...(global_loras.length ? { global_loras } : {}),
      ...(randomizeLoras.checked ? { randomize_loras: true } : {}),
      ...(hires_loras.length ? { hires_loras } : {}),
    };
  }
  function restoreDrafts(s) {
    restoreFormats(s.size_pool);
    if (!s.scenes) return;
    ui.cardDeck.restore(s);
    for (const id of editorIds) $(id).value = s[id] ?? '';
    ui.promptTags.refresh(...editorIds);
    randomizeLoras.checked = s.randomize_loras === true;
    initLoras(globalLoras, s.global_loras || []);
    initLoras(hiresLoras, s.hires_loras || []);
    setScenes(s.scenes);
  }

  return {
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
  };
}
