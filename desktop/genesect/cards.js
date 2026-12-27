import { $ } from './editor/dom.js';
import { mountHints } from './editor/hints.js';
import { mountReferenceLibrary } from './editor/reference-library.js';
export function mountCards(ui) {
  const {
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
    galleryFrames,
    pictureUrl,
  } = ui;
  // Library entries are saved immediately. A tab only mutates its own project snapshot.
  const cardDeck = (() => {
    const dialog = $('cardDialog'),
      form = $('cardForm'),
      browser = $('cardBrowser');
    const lists = {
      characters: $('characterRows'),
      artists: $('artistRows'),
      environments: $('environmentRows'),
    };
    const newDecks = () => Object.fromEntries(Object.keys(lists).map((kind) => [kind, []]));
    const decks = newDecks(),
      library = newDecks();
    const familyPicker = $('styleFamily');
    const families = new Map(
      Array.from(familyPicker.options, (o) => [
        o.value,
        {
          label: o.text,
          profiles: (o.dataset.profiles || '').split(' '),
        },
      ])
    );
    const matchesFamily = (card) =>
      !card.family ||
      (card.family === 'sdxl_all' && ui.modelState.architecture === 'sdxl') ||
      families.get(card.family)?.profiles.includes(ui.modelState.prompt_profile);
    const matchesModel = (card) =>
      matchesFamily(card) || (!!card.prompt_for && card.prompt_for === ui.modelState.prompt_profile);
    const canInsert = (card) => matchesFamily(card) || !!card.loras?.length;
    const styleInfo = (card) =>
      [card.family && families.get(card.family)?.label, card.loras?.length && 'LoRA × ' + card.loras.length]
        .filter(Boolean)
        .join(' · ');
    // Keep library and project snapshots intact. Only the copy being applied is model-specific.
    async function ensureAdapters(cards) {
      const arch = ui.modelState.architecture;
      const tasks = [];
      if (!ui.loraCatalog && cards.some((c) => c.loras?.length)) tasks.push(ui.loadLoras(true));
      if (
        (!controlsUI.ready || controlsUI.architecture !== (arch || 'unknown')) &&
        cards.some((c) => c.controls?.some((entry) => entry.enabled !== false))
      )
        tasks.push(controlsUI.refreshControls());
      await Promise.all(tasks);
    }
    function compatibleCard(card, warnings, type) {
      const copy = { ...card };
      const skipped = [];
      const textOnly = !matchesFamily(card);
      if (textOnly) delete copy.family;
      if (card.loras?.length) {
        const catalog = ui.loraCatalog?.loras || [];
        copy.loras = card.loras.filter(({ id }) => {
          let entry = catalog.find((l) => l.id === id);
          if (!entry) {
            const matches = catalog.filter((l) => l.display_name === id);
            entry = matches.length === 1 ? matches[0] : catalog.find((l) => l.filename === id);
          }
          if (!textOnly && entry && !entry.incompatible) return true;
          skipped.push('LoRA «' + id + '»' + (!entry ? ' (недоступна)' : ''));
          return false;
        });
      }
      if (card.controls?.length) {
        copy.controls = controlsUI.compatibleControls(card.controls, skipped);
        if (!copy.controls.length) delete copy.control_fit;
      }
      if (skipped.length)
        warnings.push(
          type + (card.name ? ' «' + card.name + '»' : '') + ' — ' + [...new Set(skipped)].join(', ')
        );
      return copy;
    }
    function adapterWarning(warnings) {
      if (!warnings.length) return '';
      const model = ui.modelLabel || 'Текущая модель';
      const details = warnings.slice(0, 3).join('. ');
      const more = warnings.length > 3 ? ' и ещё ' + (warnings.length - 3) : '';
      return `${model} · Несовместимые или недоступные компоненты не загрузятся. ${details}${more}. Промпт сохранится.`;
    }
    async function forGeneration(data, sending = false) {
      const active = (c) => c.enabled !== false && matchesModel(c);
      if (sending) await ensureAdapters([...data.scenes, ...data.artists_cards].filter(active));
      const warnings = [];
      const filtered = (cards, type) => cards.map((c) => (active(c) ? compatibleCard(c, warnings, type) : c));
      const scenes = filtered(data.scenes, 'Сцена');
      const artists_cards = filtered(data.artists_cards, 'Стиль');
      if (sending && warnings.length) ui.host.notify(adapterWarning(warnings));
      return { ...data, scenes, artists_cards };
    }
    let lastFamily;
    function modelChanged() {
      const family = ui.modelState.architecture + '/' + ui.modelState.prompt_profile;
      if (lastFamily === family) return;
      lastFamily = family;
      draw('artists');
      if (panel.open && choosing && category === 'artists') loadShelfPage();
      if (dialog.open && kind === 'artists' && !form.hidden) updateStyleAction();
      scheduleValidation();
    }
    const tabFor = (kind) => $(lists[kind].closest('.deck').getAttribute('aria-labelledby'));
    const dock = $('cardDock'),
      tabs = [...$('dockTabs').children],
      toggle = $('dockToggle');
    const viewKey = 'dockView',
      views = $('dockView').children;
    function setView(value) {
      const view = value === 'cards' ? 'cards' : 'list';
      if (dock.dataset.view === view) return;
      // Keep the first visible result in sight when the column count changes.
      const list = dock.querySelector('.deck:not([hidden]) .deckRows') || $('sceneFields');
      const rows = list === $('sceneFields') ? $('sceneList') : list;
      const top = list.getBoundingClientRect().top;
      const anchor =
        list.scrollTop > 0 &&
        [...rows.children].find((row) => !row.hidden && row.getBoundingClientRect().bottom > top);
      dock.dataset.view = view;
      for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === view));
      if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top;
    }
    for (const button of views)
      button.onclick = () => {
        setView(button.dataset.view);
        parent.remember(viewKey, dock.dataset.view);
      };
    setView(parent.readPref(viewKey, 'list'));
    let insertMode = false,
      libraryVersion = 0,
      batch = null,
      libraryOwner = '',
      savedScenes = [];
    function fold(collapsed, { preview = false, save = false, keyboard = false } = {}) {
      if (collapsed && !preview) clearSelection();
      $('dockBody').hidden = collapsed;
      dock.classList.toggle('collapsed', collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.title = (collapsed ? 'Развернуть' : 'Свернуть') + ' нижнюю панель';
      toggle.setAttribute('aria-label', toggle.title);
      if (save) parent.remember('dockFolded', collapsed);
      if (keyboard && collapsed)
        tabs.find((tab) => tab.getAttribute('aria-selected') === 'true').focus({ preventScroll: true });
    }
    toggle.onclick = (e) => fold(true, { save: true, keyboard: e.detail === 0 });
    fold(parent.readPref('dockFolded', false));
    function selectTab(tab, expand = true) {
      clearSelection();
      for (const item of tabs) {
        const active = item === tab;
        item.setAttribute('aria-selected', String(active));
        item.tabIndex = active ? 0 : -1;
        $(item.getAttribute('aria-controls')).hidden = !active;
      }
      batchRows($(tab.getAttribute('aria-controls')).querySelector('.deckRows,#sceneList'));
      if (expand) {
        fold(false, { save: true });
        parent.remember('dockTab.' + Number(insertMode), tab.id);
      }
      if (expand) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    for (const tab of tabs) tab.onclick = () => selectTab(tab);
    $('dockTabs').onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === 'ArrowRight' ? 1 : -1;
      const visible = tabs.filter((tab) => !tab.hidden);
      const i =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? visible.length - 1
            : (visible.indexOf(e.target) + step + visible.length) % visible.length;
      selectTab(visible[i]);
      visible[i].focus();
    };
    async function loadLibrary() {
      const rev = ++libraryVersion,
        pid = ui.host.projectId;
      try {
        const kinds = [...Object.keys(lists), 'scenes'];
        const results = await Promise.all(kinds.map((kind) => call('cards/list', { kind })));
        if (rev !== libraryVersion || pid !== ui.host.projectId) return;
        kinds.forEach((kind, i) => {
          if (kind === 'scenes') savedScenes = results[i].items;
          else {
            library[kind] = results[i].items;
            draw(kind);
          }
        });
        renderScenes();
      } catch (e) {
        if (rev === libraryVersion && pid === ui.host.projectId && ui.host.active())
          ui.host.notify(e.message);
      }
    }
    function setMode(index) {
      finishDrag();
      clearSelection();
      dock.hidden = index > 1;
      ++libraryVersion;
      if (dock.hidden) return;
      const insert = index === 1;
      $('sceneTab').setAttribute('aria-controls', insert ? 'plainScenes' : 'scenePanel');
      $('scenePanel').hidden = $('plainScenes').hidden = true;
      if (insert !== insertMode) {
        insertMode = insert;
        for (const kind of Object.keys(lists)) {
          const filter = filters[kind];
          filter.queries[insert ? 'project' : 'manual'] = filter.input.value;
          filter.input.value = filter.queries[insert ? 'manual' : 'project'] || '';
          draw(kind);
        }
      }
      const preferred = parent.readPref('dockTab.' + index, 'castTab');
      const target = tabs.find((t) => !t.hidden && t.id === preferred);
      selectTab(target || $('castTab'), false);
      if (insert) renderScenes();
      else renderRandom('scenes');
      reloadShelf();
    }
    const filters = {};
    const avatar = (c) =>
      c.avatar
        ? '/avatar/' + ui.token + '/' + c.avatar
        : c.thumb
          ? '/animadex/' + ui.token + '/' + c.thumb
          : '';
    const status = (message = '', error = false) => {
      $('cardStatus').textContent = message;
      $('cardStatus').classList.toggle('problem', error);
    };
    function node(tag, cls, text = '') {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      return el;
    }
    function portrait(card) {
      const el = node('span', 'deckThumb', card.name?.trim().slice(0, 1).toUpperCase() || '');
      const src = avatar(card);
      if (src) {
        const image = new Image();
        image.alt = '';
        image.loading = 'lazy';
        image.onerror = () => image.remove();
        image.src = src;
        el.append(image);
      }
      return el;
    }
    // The textarea stays authoritative for generation, tag editing and saved recipes.
    // A card is a snapshot of the exact text that was dropped, independent of later library changes.
    const cardFields = {
      artists: 'plainBase',
      characters: 'plainCharacter',
      scenes: 'plainScene',
      environments: 'plainEnvironment',
    };
    // The manual editor owns its first-pass settings. Keep explicit choices on ID collisions.
    function addStyleLoras(card) {
      const existing = readLoras(plainLoras);
      const added = (card.loras || []).filter((l) => !existing.some((other) => other.id === l.id));
      if (existing.length + added.length > 8) throw Error('Для первого прохода можно выбрать до 8 LoRA.');
      if (added.length) {
        initLoras(plainLoras, [...existing, ...added]);
        plainLoras.querySelector('details').open = true;
        ui.host.changed();
      }
      return added;
    }
    function releaseStyleLoras(item, remaining) {
      if (!item.addedLoras?.length) return;
      // Do not remove manually edited entries or adapters still needed by another card.
      const entries = readLoras(plainLoras);
      const keep = entries.filter((entry) => {
        const added = item.addedLoras.find((l) => l.id === entry.id);
        if (
          !added ||
          String(added.weight) !== entry.weight ||
          (added.trigger || '') !== (entry.trigger || '')
        )
          return true;
        const owner = remaining.find((c) => c.loras?.some((l) => l.id === entry.id));
        if (owner) (owner.addedLoras ??= []).push(added);
        return !!owner;
      });
      if (keep.length !== entries.length) initLoras(plainLoras, keep);
    }
    const promptCards = (() => {
      const states = new Map();
      const compose = (state) =>
        state.items.length ? joinPrompt(state.before, ...state.items.map((item) => item.text)) : state.before;
      const visible = (id) => (ui.simpleView() ? id === 'plainPrompt' : id !== 'plainPrompt');
      function render(id) {
        const field = $(id),
          block = $(id + 'Block'),
          state = states.get(id);
        const active = state && visible(id);
        block.querySelector('.promptCardList')?.remove();
        block.querySelector('.promptCardSwitch')?.remove();
        block.classList.toggle('showPromptCards', !!active && !state.asText);
        if (!active) return;
        const toggle = node('button', 'promptViewSwitch promptCardSwitch');
        toggle.type = 'button';
        toggle.title = state.asText ? 'Показать карточки' : 'Показать текст промпта';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.append(ui.host.icon(state.asText ? 'picture' : 'text'));
        block.querySelector('[data-prompt-view]').before(toggle);
        toggle.onclick = () => {
          unfold(field);
          state.asText = !state.asText;
          render(id);
          if (state.asText) {
            ui.promptTags.showText(field);
            field.focus({ preventScroll: true });
          } else block.querySelector('.promptCardSwitch').focus({ preventScroll: true });
        };
        if (state.asText) return;
        const list = node('div', 'promptCardList');
        if (state.before.trim()) {
          const text = node('button', 'promptCardText', state.before);
          text.type = 'button';
          text.title = 'Редактировать текст промпта';
          text.onclick = () => toggle.click();
          list.append(text);
        }
        state.items.forEach((item, i) => {
          const row = node('div', 'promptCard'),
            open = node('button', 'promptCardBody'),
            label = node('span', 'deckLabel');
          open.type = 'button';
          open.title = item.text;
          open.setAttribute('aria-label', 'Показать текст · ' + item.name);
          label.append(node('b', '', item.name), node('span', '', item.text));
          open.append(portrait(item), label);
          open.onclick = () => toggle.click();
          const remove = node('button', 'promptCardRemove');
          remove.type = 'button';
          remove.append(ui.host.icon('close'));
          remove.title = 'Убрать из промпта · ' + item.name;
          remove.setAttribute('aria-label', remove.title);
          remove.onclick = async () => {
            if (!(await confirmRebuild())) return;
            const items = state.items.filter((_, k) => k !== i);
            releaseStyleLoras(item, items);
            write(id, { before: state.before, items });
            const buttons = block.querySelectorAll('.promptCardRemove');
            (buttons[Math.min(i, buttons.length - 1)] || block.querySelector('[data-prompt-view]')).focus({
              preventScroll: true,
            });
          };
          row.append(open, remove);
          list.append(row);
        });
        block.append(list);
      }
      function clear(id) {
        if (states.delete(id)) render(id);
      }
      function sync(id) {
        const state = states.get(id);
        if (state && compose(state) !== $(id).value) clear(id);
      }
      for (const id of plainPositiveIds) $(id).addEventListener('input', () => sync(id));
      $('plainForm').addEventListener('reset', () => {
        for (const id of states.keys()) clear(id);
      });
      function write(id, state) {
        const field = $(id);
        if (state.items.length) states.set(id, state);
        else states.delete(id);
        field.value = compose(state);
        render(id);
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
      function prepare(kind, card, text) {
        const id = ui.simpleView() ? 'plainPrompt' : cardFields[kind],
          field = $(id);
        sync(id);
        const { before, items } = states.get(id) || { before: field.value, items: [] };
        const item = {
          kind,
          name: card.name,
          avatar: card.cover || card.avatar || '',
          thumb: card.thumb || '',
          text: joinPrompt(text),
        };
        if (!item.text) throw Error('В карточке нет текста для промпта.');
        if (items.some((c) => c.kind === kind && c.text === item.text))
          throw Error('Эта карточка уже в промпте.');
        const state = { before, items: [...items, item] },
          value = compose(state);
        if (plainPositive({ [id]: value }).length > field.maxLength)
          throw Error('Промпт длиннее 16 000 знаков. Сократите текст.');
        return () => {
          if (kind === 'artists' && card.loras?.length) {
            item.loras = card.loras;
            item.addedLoras = addStyleLoras(card);
          }
          write(id, state);
          unfold(field);
          field
            .closest('.promptBlock')
            .querySelector('.promptCard:last-child')
            .scrollIntoView({ block: 'nearest' });
        };
      }
      function toBuilder() {
        const state = states.get('plainPrompt');
        if (!state) return false;
        const previous = builderText();
        let start = 0;
        // A previous trip through the constructor may already have distributed the first cards.
        if (state.before !== previous) {
          const shared = state.items.findIndex(
            (_, i) => joinPrompt(state.before, ...state.items.slice(0, i + 1).map((c) => c.text)) === previous
          );
          if (shared >= 0) start = shared + 1;
          else if (hasBuilderDetails()) return false;
        }
        if (!start && state.before !== previous) {
          $('plainScene').value = state.before;
          sync('plainScene');
        }
        const added = state.items.slice(start);
        for (const id of builderFields) {
          const extra = added.filter((item) => cardFields[item.kind] === id);
          if (!extra.length) continue;
          const existing = states.get(id) || { before: $(id).value, items: [] };
          const next = { before: existing.before, items: [...existing.items, ...extra] };
          states.set(id, next);
          $(id).value = compose(next);
        }
        rebuildPlainPrompt();
        setPlainView(null);
        ui.host.changed();
        return true;
      }
      function refreshView() {
        for (const id of states.keys()) {
          sync(id);
          render(id);
        }
      }
      function restore(saved) {
        for (const id of plainPositiveIds) {
          const state = saved?.[id];
          if (typeof state?.before !== 'string' || !Array.isArray(state.items) || !state.items.length)
            continue;
          if (
            state.items.every(
              (item) =>
                typeof item?.text === 'string' &&
                typeof item.name === 'string' &&
                (id === 'plainPrompt' || cardFields[item.kind] === id)
            ) &&
            compose(state) === $(id).value
          )
            states.set(id, structuredClone(state));
        }
        refreshView();
      }
      return {
        prepare,
        toBuilder,
        refreshView,
        restore,
        sync,
        snapshot: () => structuredClone(Object.fromEntries(states)),
        usesAvatar: (digest) =>
          [...states.values()].some((s) => s.items.some((item) => item.avatar === digest)),
      };
    })();
    let draggingCard = null;
    async function confirmRebuild() {
      const final = $('plainPrompt').value;
      if (ui.simpleView() || !final.trim() || joinPrompt(final) === plainPositive()) return true;
      return ui.host.ask(
        'Пересобрать итоговый промпт?',
        'В итоговом промпте есть отдельные правки. При сборке из блоков они будут потеряны.',
        'Пересобрать'
      );
    }
    async function insertCard(kind, item) {
      if (!insertMode || ui.studioModeIndex !== 1) return;
      if (!(await confirmRebuild())) return;
      if (
        kind === 'scenes' &&
        (!item.prompt?.trim() ||
          /[{}]/.test(item.prompt) ||
          item.negative?.trim() ||
          item.loras?.length ||
          item.controls?.some((c) => c.enabled !== false && c.source && c.map) ||
          String(item.guidance ?? '').trim())
      ) {
        inspect(item, true, true);
        return;
      }
      try {
        if (!canInsert(item)) throw Error('Стиль предназначен для другого семейства моделей.');
        const text = kind === 'scenes' ? item.prompt : item[item.mode] || item.full || item.base;
        const warnings = [];
        await ensureAdapters([item]);
        if (!insertMode || ui.studioModeIndex !== 1) return;
        const card = compatibleCard(item, warnings, 'Стиль');
        promptCards.prepare(kind, card, text)();
        if (warnings.length) ui.host.notify(adapterWarning(warnings));
      } catch (e) {
        ui.host.notify(e.message);
      }
    }
    function movePreview(e) {
      const { preview, width, height } = draggingCard;
      // The square thumbnail has equal padding on the left, top and bottom.
      const grip = height / 2;
      const x = Math.max(8, Math.min(e.clientX - grip, innerWidth - width - 8));
      const y = Math.max(8, Math.min(e.clientY - grip, innerHeight - height - 8));
      preview.style.transform = `translate(${x}px, ${y}px)`;
    }
    function liftCards(e, buttons, random) {
      const sources = buttons.map((button) => button.closest('.deckRow,.sceneRow'));
      const row = e.currentTarget.closest('.deckRow,.sceneRow');
      const name =
        row.querySelector('.deckLabel b,.sceneSnippet.named')?.textContent ||
        row.querySelector('strong')?.textContent ||
        'Без названия';
      const preview = node('div', 'cardDragPreview');
      preview.setAttribute('aria-hidden', 'true');
      const face = node('div', 'cardDragFace');
      const label = node('div', 'cardDragLabel');
      label.append(node('b', '', name), node('span', '', random ? 'В рандомайзер' : 'В промпт'));
      face.append(row.querySelector('.deckThumb,.sceneCover').cloneNode(true), label);
      if (sources.length > 1) face.append(node('b', 'cardDragCount', String(sources.length)));
      // WebView2 can fall back to a snapshot of the source for a detached canvas.
      // Keep the transparent pixel mounted until the native drag ends.
      const pixel = document.createElement('canvas');
      pixel.width = pixel.height = 1;
      pixel.style.position = 'absolute';
      preview.append(pixel, face);
      document.body.append(preview);
      e.dataTransfer.setDragImage(pixel, 0, 0);
      for (const source of sources) source.classList.add('cardDragSource');
      document.addEventListener('dragover', movePreview, true);
      return { sources, preview, width: preview.offsetWidth, height: preview.offsetHeight };
    }
    function finishDrag() {
      document.removeEventListener('dragover', movePreview, true);
      draggingCard?.preview.remove();
      for (const row of draggingCard?.sources || []) row.classList.remove('cardDragSource');
      draggingCard?.block.classList.remove('cardDropTarget');
      $('plainText').classList.remove('cardDropOver');
      $('workspace').classList.remove('randomDropOver');
      draggingCard = null;
    }
    function enableCardDrag(button, kind, item, random = false) {
      button.draggable = true;
      const image = button.querySelector('img');
      if (image) image.draggable = false;
      const targets = () =>
        random && batch?.rows.some((r) => r.button === button && r.pick.checked)
          ? batch.rows.filter((r) => r.pick.checked)
          : [{ item, button }];
      button.title +=
        (random ? '\nПеретащите в рандомайзер' : '\nПеретащите в промпт') + ' или нажмите Shift + Enter';
      button.setAttribute('aria-keyshortcuts', 'Shift+Enter');
      button.onkeydown = (e) => {
        if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            if (random)
              addRandom(
                kind,
                targets().map((r) => r.item)
              );
            else insertCard(kind, item);
          }
        }
      };
      button.ondragstart = (e) => {
        if (ui.studioModeIndex !== (random ? 0 : 1)) {
          e.preventDefault();
          return;
        }
        const block = random
          ? groups[kind].box
          : $((ui.simpleView() ? 'plainPrompt' : cardFields[kind]) + 'Block');
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('application/x-genesect-card', kind);
        const rows = targets();
        const items = rows.map((r) => r.item);
        const visual = liftCards(
          e,
          rows.map((r) => r.button),
          random
        );
        draggingCard = { kind, item, block, random, items, ...visual };
        movePreview(e);
        block.classList.add('cardDropTarget');
      };
      button.ondragend = finishDrag;
    }
    function enableSceneDrag(row) {
      enableCardDrag(row.querySelector('.sceneEdit'), 'scenes', row, true);
    }
    const promptArea = $('plainText');
    function canDrop(e) {
      return (
        draggingCard &&
        !draggingCard.random &&
        e.dataTransfer.types.includes('application/x-genesect-card') &&
        !e.target.closest('#plainNegBlock,fieldset,.plainViewBar,#plainRef')
      );
    }
    promptArea.addEventListener('dragover', (e) => {
      if (!draggingCard) return;
      const valid = canDrop(e);
      promptArea.classList.toggle('cardDropOver', valid);
      if (valid) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    promptArea.addEventListener('dragleave', (e) => {
      if (!promptArea.contains(e.relatedTarget)) promptArea.classList.remove('cardDropOver');
    });
    promptArea.addEventListener('drop', (e) => {
      if (!canDrop(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const { kind, item } = draggingCard;
      finishDrag();
      insertCard(kind, item);
    });
    const panel = $('libraryPanel'),
      tools = panel.querySelector('.shelfTools'),
      shelf = $('libraryRows'),
      search = $('libraryQuery'),
      message = $('libraryMessage'),
      preview = $('libraryPreview');
    let category = parent.readPref('libraryKind', 'characters'),
      request = 0,
      items = [],
      selected = null;
    const welcome = $('libraryWelcome');
    const referenceLibrary = mountReferenceLibrary(ui, loadShelfPage);
    const sections = {
      characters: [
        'Создать персонажа',
        'Добавьте первого персонажа',
        'Опишите внешность персонажа или выберите готового в Animadex.',
      ],
      artists: [
        'Создать стиль',
        'Добавьте первый стиль',
        'Задайте технику и палитру или выберите стиль художника в Animadex.',
      ],
      scenes: [
        'Создать сцену',
        'Создайте первую сцену',
        'Опишите действия персонажей, их позы и расположение в кадре.',
      ],
      environments: [
        'Создать окружение',
        'Создайте первое окружение',
        'Сохраните место, освещение и атмосферу для будущих сцен.',
      ],
      references: [
        'Добавить референс',
        'Сохраните первый референс',
        'Выберите одну или несколько картинок, перетащите их сюда или вставьте из буфера обмена.',
      ],
      poses: [
        'Создать набор',
        'Создайте первый набор ControlNet',
        'Загрузите референс, добавьте готовые карты или нарисуйте позу в редакторе OpenPose.',
      ],
    };
    function syncView() {
      setView(parent.readPref(viewKey, 'list'));
      fold(parent.readPref('dockFolded', false));
      const preferred = parent.readPref('dockTab.' + Number(insertMode), 'castTab');
      const target = tabs.find((t) => !t.hidden && t.id === preferred);
      if (target && target.getAttribute('aria-selected') !== 'true') selectTab(target, false);
    }
    const libraryView = $('libraryView');
    function setLibraryView(value) {
      panel.dataset.view = value;
      for (const button of libraryView.children)
        button.setAttribute('aria-pressed', String(button.dataset.view === value));
    }
    for (const source of views) {
      const button = source.cloneNode(true);
      button.onclick = () => {
        const value = button.dataset.view;
        setLibraryView(value);
        parent.remember('libraryView', value);
      };
      libraryView.append(button);
    }
    const picked = new Set();
    const pickTitles = {
      characters: 'Персонажи',
      artists: 'Стили',
      scenes: 'Сцены',
      environments: 'Окружения',
    };
    // A left-hand card points at its project entry. The existing enabled flags
    // remain the single source of truth for generation and saved tabs.
    const groups = {};
    const projectItems = (kind) => (kind === 'scenes' ? sceneRows() : decks[kind]);
    const inRandom = (kind, item) => item.enabled && (kind !== 'artists' || matchesModel(item));
    for (const [kind, title] of Object.entries(pickTitles)) {
      const box = node('div', 'randomGroup'),
        head = node('div', 'randomGroupHead');
      const choose = node('button', 'randomChoose'),
        count = node('span', 'randomCount');
      const clear = node('button', 'randomClear', 'Убрать все'),
        list = node('div', 'randomList');
      box.dataset.kind = kind;
      choose.type = clear.type = 'button';
      choose.append(title, count, node('span', 'randomPlus', '+'));
      choose.title = 'Открыть в нижней панели · ' + title;
      choose.onclick = () => selectTab(kind === 'scenes' ? $('sceneTab') : tabFor(kind));
      clear.setAttribute('aria-label', 'Убрать все из генерации · ' + title);
      clear.onclick = () => {
        setRandom(kind, projectItems(kind), false);
        choose.focus({ preventScroll: true });
      };
      head.append(choose, clear);
      box.append(head, list);
      $('randomGroups').append(box);
      groups[kind] = { box, choose, count, clear, list };
    }
    function renderRandom(kind, { refreshScenes = true } = {}) {
      if (insertMode) return;
      const { count, clear, list } = groups[kind],
        scenes = kind === 'scenes';
      if (scenes && refreshScenes) renderScenes();
      const items = projectItems(kind);
      for (const row of scenes ? items : lists[kind].children) {
        row.classList.toggle('inRandom', inRandom(kind, scenes ? row : row.dockItem));
      }
      const entries = [];
      for (const item of items) {
        if (!inRandom(kind, item)) continue;
        const name = scenes
          ? item.querySelector('.sceneName').value.trim() ||
            item.querySelector('.sceneEdit strong').textContent
          : item.name;
        const text = scenes ? item.querySelector('.positive').value : item[item.mode];
        const chip = node('div', 'randomCard'),
          edit = node('button', 'randomEdit'),
          remove = node('button', 'randomRemove', '×');
        edit.type = remove.type = 'button';
        edit.title = [name, text].filter(Boolean).join('\n');
        edit.setAttribute('aria-label', 'Редактировать · ' + name);
        edit.append(
          portrait(scenes ? { name, avatar: item.dataset.cover } : item),
          node('span', 'randomName', name)
        );
        edit.onclick = () => {
          selectTab(scenes ? $('sceneTab') : tabFor(kind));
          if (scenes) editScene(item);
          else openProjectCard(kind, item);
        };
        remove.title = 'Убрать из генерации · ' + name;
        remove.setAttribute('aria-label', remove.title);
        const index = entries.length;
        remove.onclick = () => {
          setRandom(kind, [item], false);
          const buttons = list.querySelectorAll('.randomRemove');
          (buttons[Math.min(index, buttons.length - 1)] || groups[kind].choose).focus({
            preventScroll: true,
          });
        };
        chip.append(edit, remove);
        entries.push(chip);
      }
      count.textContent = entries.length || '';
      clear.hidden = entries.length < 2;
      list.replaceChildren(...entries);
    }
    function setRandom(kind, items, enabled) {
      const targets = new Set(items);
      let n = 0;
      for (const item of projectItems(kind)) {
        if (!targets.has(item) || inRandom(kind, item) === enabled) continue;
        // A deliberate cross-family addition opts in to the text only for this profile.
        if (enabled && kind === 'artists' && !matchesFamily(item))
          item.prompt_for = ui.modelState.prompt_profile;
        item.enabled = enabled;
        n++;
      }
      if (!n) return;
      // Only flags changed. Keep the dock rows and their current checkboxes in place.
      renderRandom(kind, { refreshScenes: false });
      if (batch?.kind === kind) updateBatch();
      changed(kind);
      ui.host.changed();
      $('randomNotice').textContent = pickTitles[kind] + (enabled ? ' · добавлено ' : ' · убрано ') + n;
    }
    function addRandom(kind, items) {
      if (ui.studioModeIndex !== 0 || !items.length) return;
      if (kind === 'artists') {
        items = items.filter(canInsert);
        if (!items.length) {
          ui.host.notify('Стиль предназначен для другого семейства моделей.');
          return;
        }
      }
      const restoreFocus = batchBar.contains(document.activeElement) || document.activeElement === addAll;
      clearSelection();
      // Only cards used by this tab become project snapshots. Library entries stay detached.
      if (kind === 'scenes') {
        const local = new Map(sceneRows().map((row) => [sceneKey(readScene(row)), row]));
        items = items.map((item) => {
          if (item instanceof HTMLElement) return item;
          const key = sceneKey(item);
          if (!local.has(key)) local.set(key, addScene({ ...structuredClone(item), enabled: false }));
          return local.get(key);
        });
        labelScenes();
        refreshInherited();
      } else {
        const originals = new Set(decks[kind]);
        const local = new Map(decks[kind].map((c) => [cardKey(c), c]));
        items = items.map((item) => {
          const key = cardKey(item);
          let copy = originals.has(item) ? item : local.get(key);
          if (!copy) {
            copy = { ...item, enabled: false };
            decks[kind].push(copy);
            local.set(key, copy);
          }
          return copy;
        });
        draw(kind);
      }
      setRandom(kind, items, true);
      if (kind === 'scenes' || kind === 'artists') {
        const cards = kind === 'scenes' ? items.map(readScene) : items;
        ensureAdapters(cards).then(() => {
          const warnings = [];
          for (const c of cards) compatibleCard(c, warnings, kind === 'scenes' ? 'Сцена' : 'Стиль');
          if (warnings.length) ui.host.notify(adapterWarning(warnings));
        });
      }
      const { box, list } = groups[kind];
      box.scrollIntoView({ block: 'nearest' });
      const last = items[items.length - 1];
      const index = projectItems(kind)
        .filter((item) => inRandom(kind, item))
        .indexOf(last);
      list.children[index]?.scrollIntoView({ block: 'nearest' });
      if (restoreFocus) pickAll.focus({ preventScroll: true });
    }
    const workspace = $('workspace');
    workspace.addEventListener('dragover', (e) => {
      if (!draggingCard?.random) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      workspace.classList.add('randomDropOver');
    });
    workspace.addEventListener('dragleave', (e) => {
      if (!workspace.contains(e.relatedTarget)) workspace.classList.remove('randomDropOver');
    });
    workspace.addEventListener('drop', (e) => {
      if (!draggingCard?.random) return;
      e.preventDefault();
      e.stopPropagation();
      const { kind, items } = draggingCard;
      finishDrag();
      addRandom(kind, items);
    });
    let choosing = false,
      pickingReference = false;
    function showLibrary(type = null) {
      pickingReference = type === 'references';
      choosing = !!type && !pickingReference;
      picked.clear();
      search.value = '';
      panel.classList.toggle('choosing', choosing);
      $('libraryHeading').textContent = pickingReference
        ? 'Выберите референс'
        : choosing
          ? pickTitles[type] + ' из библиотеки'
          : 'Библиотека';
      $('libraryKinds').hidden = !!type;
      tools.hidden = $('librarySelection').hidden = true;
      setLibraryView(parent.readPref('libraryView', 'cards'));
      setCategory(type || parent.readPref('libraryKind', 'characters'));
      panel.showModal();
      loadShelfPage();
    }
    $('refLibrary').onclick = () => showLibrary('references');
    for (const button of dock.querySelectorAll('[data-pick-library]')) {
      button.onclick = () => showLibrary(button.dataset.pickLibrary);
    }
    function projectIds() {
      if (category === 'references') return new Set();
      if (category === 'scenes') {
        const active = new Set(
          sceneRows()
            .filter((row) => row.enabled)
            .map((row) => sceneKey(readScene(row)))
        );
        return new Set(items.filter((item) => active.has(sceneKey(item))).map((item) => item.id));
      }
      const active = new Set(
        (decks[category] || []).filter((c) => c.enabled && matchesModel(c)).map(cardKey)
      );
      return new Set(items.filter((c) => active.has(cardKey(c))).map((c) => c.id));
    }
    function updateSelection() {
      $('pickedCount').textContent = 'Выбрано · ' + picked.size;
      $('pickAdd').disabled = $('pickClear').disabled = !picked.size;
      $('pickVisible').disabled = !shelf.querySelector('[aria-checked=false]:enabled');
      $('pickVisible').textContent = search.value.trim() ? 'Выбрать найденные' : 'Выбрать все';
    }
    function markPick(button, value) {
      if (value) picked.add(button.dataset.id);
      else picked.delete(button.dataset.id);
      button.setAttribute('aria-checked', String(value));
    }
    $('pickVisible').onclick = () => {
      for (const button of shelf.querySelectorAll('[aria-checked=false]:enabled')) markPick(button, true);
      updateSelection();
    };
    $('pickClear').onclick = () => {
      picked.clear();
      for (const button of shelf.querySelectorAll('[aria-checked=true]'))
        button.setAttribute('aria-checked', 'false');
      updateSelection();
    };
    $('pickCancel').onclick = () => panel.close();
    $('pickAdd').onclick = () => {
      if (!choosing || !picked.size) return;
      const byId = new Map(items.map((item) => [item.id, item]));
      const existing = projectIds();
      const batch = Array.from(picked, (id) => byId.get(id)).filter((item) => item && !existing.has(item.id));
      if (!batch.length) return;
      panel.close();
      if (insertMode) switchMode(0);
      selectTab(category === 'scenes' ? $('sceneTab') : tabFor(category));
      addRandom(category, batch);
      ui.host.notify('Добавлено в рандомайзер · ' + batch.length);
    };
    $('closeLibrary').onclick = () => panel.close();
    panel.onclose = () => {
      if (panel.open) return;
      ++request;
      shelf.replaceChildren();
      items = [];
      search.value = '';
      picked.clear();
      choosing = false;
      pickingReference = false;
    };
    $('libraryImport').onclick = () => ui.animadex.show(category, choosing);
    $('libraryCreate').onclick = async () => {
      if (category === 'scenes') editLibraryScene({});
      else if (category === 'references') referenceLibrary.open();
      else if (category === 'poses') standalonePose(true, items);
      else open(category, null, ui.studioModeIndex === 1);
    };
    $('buildPose').onclick = () => standalonePose(false, items);
    function setCategory(type) {
      if (type !== category) search.value = '';
      category = type;
      panel.dataset.kind = type;
      if (!choosing && !pickingReference) parent.remember('libraryKind', type);
      for (const button of $('libraryKinds').children)
        button.setAttribute('aria-pressed', String(button.dataset.kind === type));
      tools.inert = true;
    }
    function renderTools(type) {
      $('libraryImport').hidden = !['characters', 'artists'].includes(type);
      const [action, title, description] = sections[type];
      $('libraryCreate').querySelector('span').textContent = action;
      $('libraryCover').setAttribute('href', '#cover-' + type);
      $('libraryWelcomeTitle').textContent = title;
      $('libraryWelcomeText').textContent = description;
      $('buildPose').hidden = type !== 'poses';
      panel.classList.toggle('controlShelf', type === 'poses');
      search.placeholder =
        type === 'poses'
          ? 'Поиск по названию'
          : type === 'artists' || type === 'references'
            ? 'Поиск по названию или промпту'
            : 'Поиск по имени или промпту';
      tools.inert = false;
    }
    for (const button of $('libraryKinds').children)
      button.onclick = () => {
        setCategory(button.dataset.kind);
        loadShelfPage();
      };
    const people = (n) => n + (n === 1 ? ' персонаж' : ' персонажа');
    // Older styles may have two prompts. Keep the one the card used for generation.
    const stylePrompt = (card) => card[card.mode] || card.full || card.base || '';
    function shelfInfo(item, existing) {
      if (category === 'references') return item.recipe.prompt || 'Без промпта';
      if (category === 'poses') return item.cards.map((c) => kindTitle(c.kind)).join(' + ');
      if (category === 'scenes') return [people(item.count), item.prompt].filter(Boolean).join(' · ');
      if ((choosing || !insertMode) && existing) return 'В генерации';
      return category === 'artists'
        ? [styleInfo(item), stylePrompt(item)].filter(Boolean).join(' · ')
        : item.base;
    }
    function showWelcome(empty) {
      const focusPicker =
        tools.hidden && (choosing || pickingReference) && document.activeElement === $('libraryHeading');
      const focusAction = empty && (focusPicker || document.activeElement === search);
      tools.hidden = false;
      welcome.hidden = !empty;
      $('libraryCreate').hidden = choosing && !empty;
      $('librarySelection').hidden = !choosing || empty;
      if (focusAction) $('libraryCreate').focus();
      else if (focusPicker) search.focus();
    }
    function renderShelf() {
      showWelcome(!items.length);
      const q = search.value.toLowerCase().trim(),
        rows = [],
        ids = projectIds();
      for (const item of items) {
        const existing = ids.has(item.id),
          detail = shelfInfo(item, existing);
        if (q) {
          const fields =
            category === 'references'
              ? [item.name, item.recipe.prompt]
              : category === 'artists'
                ? [item.name, styleInfo(item), stylePrompt(item)]
                : [item.name, detail, item.full, item.base, item.negative];
          if (!fields.join(' ').toLowerCase().includes(q)) continue;
        }
        const row = node('div', 'deckRow'),
          button = node('button', 'deckEdit'),
          label = node('span', 'deckLabel');
        button.type = 'button';
        const title = category === 'references' && !item.name ? 'Без названия' : item.name;
        button.title = title + '\n' + detail;
        const thumb = portrait({ ...item, avatar: item.cover || item.avatar });
        if (category === 'references') {
          const img = new Image();
          img.alt = '';
          img.loading = 'lazy';
          img.onerror = () => {
            img.onerror = null;
            img.src = cnUrl(item.source);
          };
          img.src = '/thumb' + cnUrl(item.source);
          thumb.replaceChildren(img);
        } else if (category === 'poses') {
          const pose = item.cards.find((c) => c.kind === 'openpose') || item.cards[0];
          const cover =
            pose.source !== pose.map ? pose : item.cards.find((c) => c.source && c.source !== c.map);
          const img = new Image();
          img.loading = 'lazy';
          img.alt = item.name;
          if (cover)
            img.onerror = () => {
              img.onerror = null;
              img.src = cnUrl(pose.map);
            };
          img.src = cnUrl(cover?.source || pose.map);
          thumb.classList.add('poseThumb');
          thumb.replaceChildren(img);
        }
        if (category === 'scenes') thumb.append(node('span', 'libraryBadge', people(item.count)));
        label.append(
          node('b', '', title),
          node('span', '', category === 'scenes' ? item.prompt || 'Без промпта' : detail)
        );
        button.append(thumb, label);
        if (choosing) {
          button.dataset.id = item.id;
          button.setAttribute('role', 'checkbox');
          button.setAttribute('aria-checked', String(picked.has(item.id)));
          button.disabled = existing;
          button.onclick = () => {
            markPick(button, !picked.has(item.id));
            updateSelection();
          };
        } else
          button.onclick = () => {
            if (pickingReference) {
              panel.close();
              ui.references.useReference(item.source);
            } else if (category === 'references') referenceLibrary.open(item);
            else if (category === 'poses') editControlSet(item);
            else if (category === 'scenes') inspect(item);
            else open(category, item, insertMode);
          };
        row.append(button);
        rows.push(row);
      }
      shelf.replaceChildren(...rows);
      if (choosing) updateSelection();
      $('shelfTotal').textContent = libraryProject() + ' · ' + (q ? rows.length + ' из ' : '') + items.length;
      message.hidden = !items.length || !!rows.length;
      message.textContent = message.hidden ? '' : 'Ничего не найдено.';
    }
    search.oninput = () => {
      if (items.length) renderShelf();
      shelf.scrollTop = 0;
    };
    async function reloadShelf(reset = false) {
      if (libraryOwner !== ui.host.projectId) {
        libraryOwner = ui.host.projectId;
        ++libraryVersion;
        removed.clear();
        clearSelection();
        for (const kind of Object.keys(lists)) {
          library[kind] = [];
          draw(kind);
        }
        savedScenes = [];
        renderScenes();
      }
      if (!dock.hidden) loadLibrary();
      return loadShelfPage(reset);
    }
    async function loadShelfPage(reset = false) {
      const seq = ++request;
      if (!panel.open) return;
      if (reset) {
        search.value = '';
        shelf.scrollTop = 0;
      }
      const poses = category === 'poses',
        pid = ui.host.projectId;
      const scroll = shelf.dataset.kind === category ? shelf.scrollTop : 0;
      shelf.dataset.kind = category;
      // Keep the existing layout until we know whether the next section needs a search bar.
      items = [];
      shelf.replaceChildren();
      message.hidden = !tools.hidden && !welcome.hidden;
      message.textContent = 'Загрузка…';
      if (choosing) {
        updateSelection();
        $('pickAdd').disabled = true;
      }
      try {
        const data = await call(poses ? 'library/list' : 'cards/list', { kind: category });
        if (seq !== request || pid !== ui.host.projectId) return;
        items = choosing && category === 'artists' ? data.items.filter(canInsert) : data.items;
        if (choosing) {
          const available = new Set(items.map((item) => item.id));
          for (const id of picked) if (!available.has(id)) picked.delete(id);
        }
        renderTools(category);
        renderShelf();
        shelf.scrollTop = scroll;
      } catch (e) {
        if (seq !== request || pid !== ui.host.projectId) return;
        renderTools(category);
        showWelcome(false);
        message.hidden = false;
        message.textContent = e.message;
      }
    }
    let sceneItems = [];
    const sceneSearch = $('plainSceneSearch'),
      sceneRowsBox = $('plainSceneRows'),
      sceneEmpty = $('plainSceneEmpty');
    // Bulk selection is independent of the enabled flags used by the randomizer.
    const batchBar = $('dockBatch'),
      deleteButton = $('dockDelete'),
      deleteProject = $('dockDeleteProject'),
      pickAll = $('dockPickAll'),
      addAll = $('dockAddAll'),
      addPicked = $('dockAddRandom');
    const canAdd = (row) => !inRandom(batch.kind, row.item);
    function clearSelection() {
      if (!batch || batchBar.hidden) return;
      for (const { pick } of batch.rows) pick.checked = false;
      updateBatch();
    }
    function updateBatch() {
      const { rows, panel } = batch;
      const selected = rows.filter((r) => r.pick.checked),
        count = selected.length;
      const saved = selected.filter((r) => r.sources.library.length).length;
      const local = selected.filter((r) => r.sources.project.length).length;
      dock.classList.toggle('selecting', count > 0);
      batchBar.hidden = !count;
      $('dockPicked').textContent = 'Выбрано · ' + count;
      $('dockClear').setAttribute('aria-label', 'Снять выбор · ' + count);
      addPicked.hidden = insertMode;
      addPicked.disabled = !selected.some(canAdd);
      deleteProject.hidden = !local;
      deleteButton.hidden = !saved;
      deleteButton.disabled = !count;
      deleteButton.textContent = 'Удалить из библиотеки';
      deleteProject.textContent = 'Убрать из вкладки' + (saved ? ' · ' + local : '');
      if (local && saved) deleteButton.textContent += ' · ' + saved;
      const filtered = panel.querySelector('.deckFilter input')?.value.trim();
      pickAll.disabled = !rows.length;
      pickAll.textContent =
        count && count === rows.length ? 'Снять выбор' : filtered ? 'Выбрать найденные' : 'Выбрать всё';
      addAll.hidden = insertMode;
      addAll.disabled = !rows.some(canAdd);
      addAll.textContent = filtered ? 'Добавить найденные' : 'Добавить всё';
      addAll.title = filtered
        ? 'Добавить найденные карточки в рандомайзер'
        : 'Добавить все карточки в рандомайзер';
    }
    function batchRows(list) {
      const panel = list.closest('[role=tabpanel]');
      if (panel.hidden) return;
      const rows = [];
      for (const row of list.children) {
        let pick = row.querySelector('.dockPick');
        if (row.hidden) {
          if (pick) pick.checked = false;
          continue;
        }
        const button = row.querySelector('.deckEdit,.sceneEdit');
        const name =
          row.querySelector('.deckLabel b')?.textContent ||
          row.querySelector('.sceneName')?.value.trim() ||
          row.querySelector('strong')?.textContent ||
          'Без названия';
        if (!pick) {
          const label = node('label', 'dockCheck');
          pick = node('input', 'dockPick');
          pick.type = 'checkbox';
          pick.oninput = (event) => {
            // A selection is not a change to the scene's generation settings.
            event.stopPropagation();
            updateBatch();
          };
          label.append(pick);
          button.before(label);
        }
        pick.setAttribute('aria-label', 'Выбрать · ' + name);
        rows.push({ pick, button, name, item: row.dockItem || row, sources: row.sources });
      }
      batch = { panel, kind: panel.dataset.kind || 'scenes', rows };
      const tools = panel.querySelector('.deckTools,.sceneActions');
      if (batchBar.parentElement !== tools) tools.prepend(batchBar);
      updateBatch();
    }
    function cancelSelection() {
      clearSelection();
      pickAll.focus({ preventScroll: true });
    }
    dock.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !batchBar.hidden && !e.target.closest('dialog')) {
        e.preventDefault();
        cancelSelection();
      } else if (e.key === 'Enter' && e.shiftKey && !insertMode && e.target.matches('.dockPick:checked')) {
        e.preventDefault();
        if (!e.repeat) addPicked.click();
      }
    });
    $('dockClear').onclick = cancelSelection;
    pickAll.onclick = () => {
      const select = batch.rows.some((r) => !r.pick.checked);
      for (const { pick } of batch.rows) pick.checked = select;
      updateBatch();
    };
    function addToRandomizer(all) {
      const items = batch.rows.filter((r) => (all || r.pick.checked) && canAdd(r)).map((r) => r.item);
      addRandom(batch.kind, items);
    }
    addAll.onclick = () => addToRandomizer(true);
    addPicked.onclick = () => addToRandomizer(false);
    deleteButton.onclick = () => deleteSelected(true);
    deleteProject.onclick = () => deleteSelected(false);
    async function deleteSelected(fromLibrary) {
      if (!batch || dock.inert) return;
      const { kind, rows } = batch;
      const source = fromLibrary ? 'library' : 'project';
      const chosen = rows.filter((r) => r.pick.checked && r.sources[source].length);
      if (!chosen.length) return;
      const targets = chosen.flatMap((row) => row.sources[source]);
      const names =
        chosen
          .slice(0, 5)
          .map((r) => (r.name.length > 60 ? r.name.slice(0, 59) + '…' : r.name))
          .join(', ') + (chosen.length > 5 ? '…' : '');
      const note = fromLibrary
        ? 'Копии в проектах сохранятся. Отменить удаление нельзя.'
        : 'Библиотека сохранится.';
      const title = fromLibrary ? 'Удалить из библиотеки?' : 'Убрать из вкладки?';
      if (
        !(await ui.host.ask(
          title,
          pickTitles[kind] + ' · ' + targets.length + '\n' + names + '\n\n' + note,
          'Удалить',
          'trash'
        ))
      )
        return;
      if (batch?.rows !== rows) return;
      clearSelection();
      if (!fromLibrary) {
        if (kind === 'scenes') {
          for (const row of targets) {
            disposeScene(row);
            row.remove();
          }
          labelScenes();
          refreshInherited();
          markChanges();
          scheduleValidation();
          if (insertMode) renderScenes();
        } else {
          const removing = new Set(targets);
          decks[kind] = decks[kind].filter((item) => !removing.has(item));
          draw(kind);
          changed(kind);
        }
        ui.host.notify('Убрано из вкладки · ' + targets.length);
        return;
      }
      dock.inert = true;
      const deleted = [];
      let failure = '',
        cleanup = false;
      try {
        for (const { id, revision, avatar } of targets) {
          try {
            const result = await call('cards/delete', {
              kind,
              id,
              revision,
              avatar,
              keep_avatar: !!avatar && ui.host.usesAvatar(avatar),
            });
            deleted.push(id);
            if (result.cleanup_failed) cleanup = true;
          } catch (e) {
            failure = e.message;
            break;
          }
        }
        if (deleted.length) ui.host.cardDeleted(kind, deleted);
        if (failure) reloadShelf();
        ui.host.notify(
          'Удалено из библиотеки · ' +
            deleted.length +
            ' из ' +
            targets.length +
            (failure ? ' · ' + failure : '') +
            (cleanup ? ' · Не удалось очистить файлы аватаров.' : '')
        );
      } finally {
        dock.inert = false;
      }
    }
    // A default title can change when a row moves in the randomizer.
    function sceneKey(item) {
      const name = /^Сцена \d+$/.test(item.name) ? '' : (item.name || '').trim();
      const number = (value) => {
        const text = String(value ?? '').trim();
        return text && Number.isFinite(Number(text)) ? Number(text) : text;
      };
      const loras = (item.loras || []).map((l) => [l.id, number(l.weight ?? 1), l.trigger || '']);
      const controls = (item.controls || [])
        .filter((c) => c.map || c.source)
        .map((c) => [
          c.kind,
          c.model,
          c.group,
          c.enabled !== false,
          !!c.first,
          !!c.hires,
          !!c.ready,
          c.detector === 'sdpose',
          c.source,
          c.map,
          c.strength,
          c.start,
          c.end,
        ]);
      return JSON.stringify([
        name,
        item.count,
        (item.prompt || '').trim(),
        (item.negative || '').trim(),
        number(item.guidance),
        loras,
        controls,
        !!item.control_fit,
      ]);
    }
    function mergeScenes(saved) {
      const unique = new Map();
      function add(scene, source, original) {
        const key = sceneKey(scene);
        if (!unique.has(key)) unique.set(key, { scene, library: [], project: [] });
        const entry = unique.get(key);
        entry[source].push(original);
        if (!entry.scene.cover && scene.cover) entry.scene = { ...entry.scene, cover: scene.cover };
      }
      for (const item of saved) add(item, 'library', item);
      sceneRows().forEach((row, i) => {
        const scene = readScene(row);
        scene.name ||= 'Сцена ' + (i + 1);
        add(scene, 'project', row);
      });
      return [...unique.values()];
    }
    function renderScenes() {
      const target = insertMode ? sceneRowsBox : $('sceneList');
      const scroll = target.scrollTop;
      // Live scene editors hold controls, LoRA and unfinished edits. Render library-only
      // entries as lightweight tiles and mount an editor only when a scene is picked.
      for (const row of target.querySelectorAll(':scope > .deckRow')) row.remove();
      sceneItems = mergeScenes(savedScenes);
      const q = insertMode ? sceneSearch.value.trim().toLowerCase() : '',
        rows = [];
      for (const entry of sceneItems) {
        if (!insertMode && entry.project.length) {
          for (const row of entry.project) row.sources = { library: entry.library, project: [row] };
          continue;
        }
        const item = entry.scene;
        if (q && ![item.name, item.prompt, item.negative].join(' ').toLowerCase().includes(q)) continue;
        const row = node('div', 'deckRow'),
          button = node('button', 'deckEdit'),
          label = node('span', 'deckLabel');
        row.sources = entry;
        row.dockItem = { ...item, enabled: false };
        button.type = 'button';
        button.title = item.name + ' · ' + people(item.count) + '\n' + item.prompt;
        label.append(node('b', '', item.name), node('span', '', item.prompt || people(item.count)));
        button.append(portrait({ ...item, avatar: item.cover }), label);
        button.onclick = () => (insertMode ? inspect(item, true) : editLibraryScene(item));
        enableCardDrag(button, 'scenes', insertMode ? item : row.dockItem, !insertMode);
        row.append(button);
        rows.push(row);
      }
      target.append(...rows);
      target.scrollTop = scroll;
      updateCount('scenes');
      batchRows(target);
      if (!insertMode) return;
      sceneEmpty.hidden = !!rows.length;
      sceneEmpty.textContent = q ? 'Ничего не найдено' : 'Пока нет сцен';
    }
    sceneSearch.oninput = () => {
      renderScenes();
      sceneRowsBox.scrollTop = 0;
    };
    $('createPlainScene').onclick = () => {
      sceneSearch.value = '';
      renderScenes();
      editLibraryScene({});
    };
    const insertText = $('sceneInsertText'),
      roles = $('sceneInsertRoles'),
      options = $('sceneInsertOptions');
    let sceneOptions;
    function preparePlainScene(item) {
      roles.replaceChildren();
      options.replaceChildren();
      const characters = new Map();
      for (const card of [...decks.characters, ...library.characters]) {
        if (!characters.has(card.id || card.name)) characters.set(card.id || card.name, card);
      }
      const cards = [...characters.values()],
        roleChoices = new Map(),
        resolvedRoles = new Map(),
        alternatives = new Map();
      let groupNumber;
      function choice(container, title, values, hint) {
        const field = node('div', 'hintField'),
          label = node('label', '', title),
          select = node('select', '');
        label.htmlFor = select.id = container.id + container.childElementCount;
        if (hint) label.dataset.hint = hint;
        values.forEach((v, i) => select.add(new Option(v, i)));
        field.append(label, select);
        container.append(field);
        return select;
      }
      // Resolve each group once, before insertion. The resulting manual series has a fixed prompt.
      function resolve(text, key, depth = 0) {
        if (depth > 32) throw Error('Слишком много вложенных групп.');
        let result = '',
          start = 0;
        for (let i = 0; i < text.length; i++) {
          if (text[i] === '}') throw Error('Лишняя закрывающая скобка в сцене.');
          if (text[i] !== '{') continue;
          const end = groupEnd(text, i);
          if (end < 0) throw Error('Не хватает закрывающей скобки в сцене.');
          result += text.slice(start, i);
          const group = text.slice(i, end + 1),
            role = group.match(/^\{\s*char([123])\s*\}$/);
          if (role) {
            const id = role[1];
            if (!resolvedRoles.has(id)) {
              const select = choice(roles, 'Персонаж ' + id, [
                'Без подстановки',
                ...cards.map((c) => c.name),
              ]);
              select.value = roleChoices.get(id) || '0';
              select.onchange = () => {
                roleChoices.set(id, select.value);
                render();
              };
              resolvedRoles.set(id, cards[+select.value - 1]);
            }
            const card = resolvedRoles.get(id);
            result += card?.[card.mode] || card?.base || '';
          } else {
            const variants = blockOptions(group);
            if (variants.length < 2) throw Error('Проверьте варианты и роли в сцене.');
            const path = key + '.' + i;
            const title = key.startsWith('negative') ? 'Негативный промпт' : 'Вариант ' + ++groupNumber;
            const select = choice(roles, title, variants, key.startsWith('negative') ? 'negative' : null);
            select.value = alternatives.get(path) || '0';
            select.onchange = () => {
              alternatives.set(path, select.value);
              render();
            };
            result += resolve(variants[+select.value], path + '.' + select.value, depth + 1);
          }
          start = end + 1;
          i = end;
          if (result.length > 16000) throw Error('Слишком длинный промпт сцены.');
        }
        return (result + text.slice(start))
          .trim()
          .replace(/,\s*(?:,\s*)+/g, ', ')
          .replace(/^[,\s]+|[,\s]+$/g, '');
      }
      function toggle(title, checked, hint) {
        const group = node('div', 'sceneToggle'),
          label = node('label', 'checkLine'),
          input = node('input', '');
        input.type = 'checkbox';
        input.checked = checked;
        label.dataset.hint = hint;
        label.append(input, ' ' + title);
        group.append(label);
        options.append(group);
        return input;
      }
      const negative = item.negative?.trim() ? toggle('Негативный промпт', true, 'negative') : null;
      const loras = item.loras?.length
        ? toggle('LoRA × ' + item.loras.length, !readLoras(plainLoras).length, 'lora')
        : null;
      if (loras) loras.parentElement.title = item.loras.map((c) => c.id).join(', ');
      const guidance = String(item.guidance ?? '').trim();
      const cfg = guidance ? toggle('Guidance ' + guidance, false, 'guidance') : null;
      const sets = new Map();
      for (const c of item.controls || []) {
        if (c.enabled === false || !c.source || !c.map) continue;
        if (!sets.has(c.group)) sets.set(c.group, []);
        sets.get(c.group).push(c);
      }
      const groups = [...sets.values()];
      const control = groups.length
        ? choice(
            options,
            'ControlNet',
            [
              'Без добавления',
              ...groups.map(
                (set, i) => 'Набор ' + (i + 1) + ' · ' + set.map((c) => kindTitle(c.kind)).join(' + ')
              ),
            ],
            'control'
          )
        : null;
      mountHints(options);
      sceneOptions = { negative, loras, cfg, control, groups, adapters: item.loras };
      function render() {
        roles.replaceChildren();
        resolvedRoles.clear();
        groupNumber = 0;
        $('libraryError').textContent = '';
        try {
          insertText.value = '';
          insertText.value = resolve(item.prompt || '', 'positive');
          sceneOptions.exclusion = negative ? resolve(item.negative, 'negative') : '';
          mountHints(roles);
          $('libraryNegative').textContent = negative ? 'Негативный промпт\n' + sceneOptions.exclusion : '';
          insertText.readOnly = !!roles.children.length;
          $('plainSceneAdd').disabled = false;
        } catch (e) {
          $('libraryError').textContent = e.message;
          $('plainSceneAdd').disabled = true;
        }
      }
      render();
    }
    $('plainSceneAdd').onclick = () => {
      if (ui.studioModeIndex !== 1 || !preview.open || !sceneOptions) return;
      try {
        const { negative, loras, cfg, control, groups, exclusion } = sceneOptions;
        const asCard = sceneOptions.asCard && insertText.value.trim();
        const addCard = asCard ? promptCards.prepare('scenes', selected, insertText.value) : null;
        const insertion = asCard ? null : plainInsertion('plainScene', insertText.value),
          neg = $('plainNeg');
        const exclude = negative?.checked ? joinPrompt(neg.value, exclusion) : neg.value;
        if (insertion?.over || exclude.length > neg.maxLength)
          throw Error('Промпт длиннее 16 000 знаков. Сократите текст.');
        const adapters = new Map(readLoras(plainLoras).map((c) => [c.id, c]));
        if (loras?.checked)
          for (const c of sceneOptions.adapters)
            adapters.set(c.id, { ...c, trigger: c.trigger || adapters.get(c.id)?.trigger });
        if (adapters.size > 8) throw Error('Для первого прохода можно выбрать до 8 LoRA.');
        const guidance = Number(String(selected.guidance).replace(',', '.'));
        if (cfg?.checked && !(guidance >= 0 && guidance <= 20))
          throw Error('Проверьте Guidance сцены. Допустимо значение от 0 до 20.');
        const group = control ? groups[Number(control.value) - 1] : null;
        if (!insertText.value.trim() && !negative?.checked && !loras?.checked && !cfg?.checked && !group)
          throw Error('Выберите, что добавить из сцены.');
        if (group) {
          if (cnCards().some((c) => c.processing())) throw Error('Дождитесь обработки карт ControlNet.');
          applyControlSets([group], null, preview);
        }
        if (loras?.checked) {
          initLoras(plainLoras, [...adapters.values()]);
          plainLoras.querySelector('details').open = true;
        }
        if (cfg?.checked) $('plainGuidance').value = guidance;
        if (negative?.checked) neg.value = exclude;
        const changedFields = [neg];
        if (cfg?.checked) changedFields.push($('plainGuidance'));
        for (const el of changedFields) {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        preview.close();
        if (panel.open) panel.close();
        if (addCard) addCard();
        else if (insertText.value.trim()) insertPlainTags(insertion);
        ui.host.notify($('sceneAdapterWarning').textContent || 'Добавлена сцена · ' + selected.name);
      } catch (e) {
        $('libraryError').textContent = e.message;
      }
    };
    async function inspect(item, fromDock = false, asCard = false) {
      if (preview.open) return;
      const image = $('libraryImage');
      selected = item;
      $('libraryTitle').textContent = item.name;
      image.hidden = !item.cover;
      if (!image.hidden) image.src = avatar({ avatar: item.cover });
      else image.removeAttribute('src');
      $('libraryMeta').textContent = [
        people(item.count),
        item.guidance && 'Guidance ' + item.guidance,
        item.loras?.length && 'LoRA × ' + item.loras.length,
        ...new Set((item.controls || []).map((c) => kindTitle(c.kind))),
      ]
        .filter(Boolean)
        .join(' · ');
      $('libraryPrompt').textContent = item.prompt || 'Без промпта';
      $('libraryNegative').textContent = item.negative ? 'Негативный промпт\n' + item.negative : '';
      const manual = ui.studioModeIndex === 1;
      $('removeTemplate').hidden = $('editTemplate').hidden = $('libraryAdd').hidden = fromDock;
      $('libraryAdd').textContent = 'Добавить в рандомайзер';
      $('libraryAdd').classList.toggle('primary', !manual);
      $('sceneInsert').hidden = $('plainSceneAdd').hidden = !manual;
      $('libraryPrompt').hidden = manual;
      $('libraryError').textContent = '';
      const notice = $('sceneAdapterWarning');
      notice.hidden = true;
      notice.textContent = '';
      sceneOptions = null;
      $('plainSceneAdd').disabled = true;
      options.replaceChildren();
      roles.replaceChildren();
      insertText.value = '';
      preview.showModal();
      preview.scrollTop = 0;
      await ensureAdapters([item]);
      if (!preview.open || selected !== item) return;
      const warnings = [];
      const card = compatibleCard(item, warnings, 'Сцена');
      notice.textContent = adapterWarning(warnings);
      notice.hidden = !warnings.length;
      if (manual) {
        preparePlainScene(card);
        sceneOptions.asCard = asCard;
        $('plainSceneAdd').textContent = asCard ? 'Добавить карточку' : 'Добавить в генерацию';
      }
    }
    $('libraryClose').onclick = () => preview.close();
    $('editTemplate').onclick = () => {
      preview.close();
      editLibraryScene(selected);
    };
    $('removeTemplate').onclick = async () => {
      if (
        !(await ui.host.ask(
          'Удалить «' + selected.name + '» из библиотеки?',
          'Копии в проектах сохранятся.',
          'Удалить',
          'trash'
        ))
      )
        return;
      preview.inert = true;
      try {
        await call('cards/delete', { kind: 'scenes', id: selected.id });
        preview.close();
        reloadShelf(true);
      } catch (e) {
        $('libraryError').textContent = e.message;
      } finally {
        preview.inert = false;
      }
    };
    function editControlSet(item) {
      const newScene = ui.studioModeIndex === 0 && !sceneRows().length;
      $('poseDestination').hidden = ui.studioModeIndex !== 0 || newScene;
      if (ui.studioModeIndex === 0)
        $('poseScene').replaceChildren(
          ...sceneRows().map(
            (row, i) => new Option(row.querySelector('.sceneName').value.trim() || 'Сцена ' + (i + 1), i)
          )
        );
      $('editPose').hidden = !item.cards.some(
        (c) => c.kind === 'openpose' && (item.editable || c.source !== c.map)
      );
      $('insertSet').hidden = ui.studioModeIndex === 3;
      $('managePoses').hidden = newScene || $('insertSet').hidden;
      $('insertSet').textContent = newScene
        ? 'Добавить в новую сцену'
        : ['Добавить в сцену', 'Добавить в ControlNet', 'Добавить в тест LoRA'][ui.studioModeIndex] || '';
      standalonePose(true, items, item);
    }
    const targetScene = () => (ui.studioModeIndex !== 0 ? null : sceneRows()[$('poseScene').selectedIndex]);
    $('deleteSet').onclick = async () => {
      const item = controlsUI.editingSet;
      if (
        !(await ui.host.ask(
          'Удалить «' + item.name + '» из библиотеки ' + libraryProject() + '?',
          'Копии в проектах сохранятся.',
          'Удалить',
          'trash'
        ))
      )
        return;
      libBusy(builder, true);
      try {
        await call('library/delete', { id: item.id, revision: item.revision });
        builder.close();
        reloadShelf();
      } catch (e) {
        $('builderError').textContent = e.message;
      } finally {
        libBusy(builder, false);
      }
    };
    $('editPose').onclick = async () => {
      if (!(await leaveSetEditor())) return;
      const item = controlsUI.editingSet;
      builder.close();
      openPoseMaker(item, true);
    };
    $('managePoses').onclick = async () => {
      if (!(await leaveSetEditor())) return;
      const row = targetScene(),
        id = controlsUI.editingSet.id;
      builder.close();
      panel.close();
      if (row) {
        selectTab($('sceneTab'));
        editScene(row);
      }
      openLibrary(row, ui.studioModeIndex === 2, false, [id]);
    };
    $('insertSet').onclick = async () => {
      if (builder.dataset.busy) return;
      let row = targetScene();
      libBusy(builder, true);
      try {
        const data = builderData(),
          name = $('builderName').value.trim() || controlsUI.editingSet.name;
        const { ready, warning } = await controlsUI.prepareControlSets([data]);
        if (ui.studioModeIndex === 0 && !row) {
          row = addScene({ enabled: false });
          labelScenes();
          refreshInherited();
          markChanges();
          scheduleValidation();
        }
        if (row) {
          if (new Set(row.controlDraft.map((c) => c.group)).size >= sceneSetLimit)
            throw Error('Слишком много наборов для этой сцены.');
          selectTab($('sceneTab'));
          editScene(row);
        }
        applyControlSets(ready, row, builder, ui.studioModeIndex === 2);
        panel.close();
        ui.host.notify(warning || 'Добавлено · ' + name);
      } catch (e) {
        $('builderError').textContent = e.message;
      } finally {
        libBusy(builder, false);
      }
    };
    $('setLibrary').addEventListener('close', () => {
      if (category === 'poses') reloadShelf();
    });
    preview.oncancel = (e) => {
      if (preview.inert) e.preventDefault();
    };
    $('libraryAdd').onclick = async () => {
      preview.inert = true;
      try {
        const scene = await call('cards/load', { kind: 'scenes', id: selected.id });
        if (ui.studioModeIndex !== 0) switchMode(0);
        selectTab($('sceneTab'));
        preview.close();
        panel.close();
        addRandom('scenes', [scene]);
        ui.host.notify('Добавлено · ' + selected.name);
      } catch (e) {
        $('libraryError').textContent = e.message;
      } finally {
        preview.inert = false;
      }
    };
    function updateCount(kind) {
      const scenes = kind === 'scenes';
      const items = scenes ? (insertMode ? sceneItems : $('sceneList').children) : lists[kind].children;
      const total = scenes ? $('sceneTotal') : tabFor(kind).querySelector('span');
      total.textContent = String(items.length);
    }
    for (const [type, list] of Object.entries(lists)) {
      const bar = node('div', 'deckFilter'),
        input = node('input', '');
      const empty = node('p', 'deckEmpty');
      input.type = 'search';
      input.placeholder = {
        characters: 'Найти персонажа',
        artists: 'Найти стиль',
        environments: 'Найти окружение',
      }[type];
      input.setAttribute('aria-label', input.placeholder);
      input.oninput = () => {
        const q = input.value.toLowerCase().trim();
        let count = 0;
        for (const row of list.children) {
          row.hidden = !row.dataset.search.includes(q);
          if (!row.hidden) count++;
        }
        empty.hidden = !!count;
        empty.textContent = q
          ? 'Ничего не найдено'
          : type === 'environments'
            ? 'Создайте первое окружение.'
            : 'Библиотека пуста. Создайте карточку или импортируйте её через библиотеку.';
        list.scrollTop = 0;
        batchRows(list);
      };
      bar.append(input);
      list.parentElement.querySelector('.deckTools').append(bar);
      list.after(empty);
      filters[type] = { bar, input, queries: {} };
    }
    function styleKey(c) {
      return JSON.stringify([
        c.family || '',
        (c.loras || []).map((l) => [l.id, String(l.weight ?? 1), l.trigger || '']),
      ]);
    }
    function cardKey(c) {
      return JSON.stringify([c.id, c.name, c.base, c.full, c.avatar || '', styleKey(c)]);
    }
    function dockCards(kind) {
      const remaining = new Set(insertMode ? [] : decks[kind]);
      const local = new Map(Array.from(remaining, (c) => [cardKey(c), c]));
      const entries = library[kind].map((saved) => {
        const copy = local.get(cardKey(saved));
        if (copy) remaining.delete(copy);
        const item = copy || (insertMode ? saved : { ...saved, enabled: false });
        return { item, library: [saved], project: copy ? [copy] : [] };
      });
      for (const item of remaining) entries.push({ item, library: [], project: [item] });
      return kind === 'artists' ? entries.filter((e) => canInsert(e.item)) : entries;
    }
    function draw(kind) {
      const list = lists[kind];
      const { bar, input } = filters[kind],
        scroll = list.scrollTop;
      const cards = dockCards(kind);
      bar.hidden = input.hidden = cards.length < 6;
      if (input.hidden) input.value = '';
      list.replaceChildren();
      for (const entry of cards) {
        const card = entry.item;
        const row = node('div', 'deckRow');
        row.sources = entry;
        row.dockItem = card;
        const info = kind === 'artists' ? styleInfo(card) : '';
        row.dataset.search = [card.name, info, kind === 'artists' ? stylePrompt(card) : card.base]
          .join(' ')
          .toLowerCase();
        const edit = node('button', 'deckEdit');
        edit.type = 'button';
        edit.title = (insertMode ? 'Вставить в промпт · ' : 'Открыть карточку · ') + card.name;
        edit.setAttribute('aria-label', edit.title);
        const body = node('span', 'deckLabel');
        if (info) edit.title += '\n' + info;
        body.append(
          node('b', '', card.name),
          node('span', '', [info, card[card.mode]].filter(Boolean).join(' · '))
        );
        body.lastElementChild.hidden = !info && card.base === card.full && card.base === card.name;
        edit.append(portrait(card), body);
        edit.onclick = () =>
          entry.project.length ? openProjectCard(kind, card) : open(kind, card, insertMode);
        enableCardDrag(edit, kind, card, !insertMode);
        row.append(edit);
        if (!insertMode && kind === 'characters' && card.base !== card.full) {
          const mode = node('select', 'deckMode');
          mode.setAttribute('aria-label', 'Промпт · ' + card.name);
          mode.add(new Option('Полный', 'full'));
          mode.add(new Option('Базовый', 'base'));
          mode.value = card.mode;
          mode.oninput = () => {
            card.mode = mode.value;
            body.lastElementChild.textContent = card[card.mode];
            if (entry.project.length) {
              renderRandom(kind);
              changed(kind);
            }
          };
          row.append(mode);
        }
        list.append(row);
      }
      input.oninput();
      list.scrollTop = scroll;
      updateCount(kind);
      renderRandom(kind);
    }
    function changed(type) {
      updateCount(type);
      markChanges();
      scheduleValidation();
    }
    function restore(data) {
      clearSelection();
      for (const kind of Object.keys(decks)) {
        decks[kind] = (data[kind + '_cards'] || []).map((c) => ({ ...c, enabled: c.enabled !== false }));
        // Restored tab drafts can bypass server-side card normalization.
        if (kind === 'artists')
          for (const card of decks.artists) if (card.family === 'sdxl') card.family = 'sdxl_all';
        filters[kind].input.value = '';
        draw(kind);
      }
    }
    function snapshot() {
      return Object.fromEntries(
        Object.entries(decks).map(([type, cards]) => [type + '_cards', cards.map((c) => ({ ...c }))])
      );
    }
    let kind,
      manual,
      current,
      version = 0,
      page = 1;
    let original = null,
      photo = null,
      photoChanged = false,
      loading = false,
      saving = false,
      scenePicker = null;
    const styleFields = () => ({ family: familyPicker.value, loras: readLoras(styleOptions) });
    function updateStyleAction() {
      const blocked = !canInsert(styleFields());
      const catalog = $('dexPage').open;
      const apply = manual || (ui.studioModeIndex === 0 && (panel.open || catalog));
      $('cardSave').disabled = blocked && apply && !(catalog && panel.open);
      if (manual && !panel.open && !catalog) $('cardLibraryOnly').hidden = !blocked;
      $('cardHint').hidden = blocked;
    }
    familyPicker.onchange = () => {
      updateStyleAction();
      loadStyleLoras();
    };
    const editorPrompt = () => (kind === 'artists' ? stylePrompt(current) : current.full || '');
    dialog.hasDraft = () =>
      !scenePicker &&
      (photoChanged ||
        (kind === 'artists' && styleKey(current) !== styleKey(styleFields())) ||
        $('cardName').value !== (current.name || '') ||
        $('cardBase').value !== (current.base || '') ||
        $('cardFull').value !== editorPrompt() ||
        $('cardMode').value !== (current.mode || 'full'));
    const removed = new Set();
    async function openProjectCard(type, card) {
      if (card.id && !insertMode && !removed.has(card.id)) {
        try {
          const result = await call('cards/exists', { kind: type, id: card.id });
          if (!result.exists) removed.add(card.id);
        } catch (e) {
          ui.host.notify(e.message);
          return;
        }
        if (dialog.open || insertMode || !decks[type].includes(card)) return;
      }
      open(type, card, insertMode);
    }
    function open(type, card, insert) {
      kind = type;
      manual = insert;
      if (!dialog.open) dialog.showModal();
      edit(card);
    }
    function pager(pages) {
      $('cardPages').hidden = pages <= 1;
      $('cardPrev').disabled = page === 1;
      $('cardNext').disabled = page >= pages;
      $('cardPage').textContent = page + ' / ' + pages;
      $('cardResults').scrollTop = 0;
    }
    async function browseGallery(n = 1) {
      const seq = ++version;
      page = n;
      form.hidden = true;
      browser.hidden = false;
      dialog.classList.add('browsing');
      $('cardHeading').textContent = scenePicker ? scenePickerTitle : 'Аватар из галереи';
      $('cardBack').hidden = !!scenePicker;
      $('cardResults').replaceChildren();
      pager(1);
      status('Загрузка…');
      try {
        const { groups } = await call('gallery', { mode: 'all' });
        if (seq !== version) return;
        const pics = galleryFrames(groups);
        for (const pic of pics.slice((n - 1) * 30, n * 30)) {
          const button = node('button', 'cardTile galleryTile'),
            img = new Image();
          img.loading = 'lazy';
          img.src = pictureUrl(pic);
          img.alt = pic.file;
          button.append(img);
          button.onclick = () => {
            if (scenePicker) {
              scenePicker(img.src);
              dialog.close();
              return;
            }
            showFields();
            loadPhoto(img.src, true);
          };
          $('cardResults').append(button);
        }
        pager(Math.ceil(pics.length / 30));
        status(pics.length ? '' : 'В галерее проекта пока нет сохранённых изображений.');
      } catch (e) {
        if (seq === version) status(e.message, true);
      }
    }
    function showFields() {
      ++version;
      status();
      dialog.classList.remove('browsing');
      $('cardHeading').textContent = {
        characters: 'Персонаж',
        artists: $('dexPage').open ? 'Стиль художника' : 'Стиль',
        environments: 'Окружение',
      }[kind];
      $('cardBack').hidden = true;
      form.hidden = false;
      browser.hidden = true;
    }
    function edit(card) {
      current = card || {};
      original = manual
        ? null
        : decks[kind].find((c) => c === card) ||
          decks[kind].find((c) => c.id && c.id === card?.id && cardKey(c) === cardKey(card));
      if (removed.has(current.id)) current = { ...current, id: '', revision: '' };
      showFields();
      $('cardName').value = current.name || '';
      $('cardBase').value = current.base || '';
      $('cardFull').value = editorPrompt();
      $('cardMode').value = current.mode || 'full';
      const env = kind === 'environments',
        style = kind === 'artists';
      $('cardNameLabel').textContent = kind === 'characters' ? 'Имя' : 'Название';
      $('cardBase').placeholder =
        kind === 'characters' ? 'По умолчанию используется имя' : 'По умолчанию используется название';
      $('cardBase').parentElement.hidden = $('cardMode').parentElement.hidden = env || style;
      $('generateCardEnvironment').hidden = !env;
      $('cardFullLabel').textContent = env ? 'Теги окружения' : style ? 'Промпт' : 'Полный промпт';
      $('cardFull').placeholder = env
        ? 'Например, forest, mist, sunrise'
        : style
          ? 'Например, watercolor, soft outlines, pastel colors'
          : 'Включите базовый тег и детали';
      $('cardFull').required = env || style;
      $('cardHint').hidden = false;
      $('cardHint').textContent = style
        ? ''
        : env
          ? manual
            ? 'Теги добавятся в поле «Окружение».'
            : 'На каждый кадр выбирается одно из окружений в блоке «Для генерации».'
          : manual
            ? 'Теги добавятся в поле «Персонаж».'
            : 'При повторе роли в сцене используется базовый промпт.';
      $('cardDetach').hidden = !original || panel.open;
      $('cardDelete').hidden = !current.id;
      $('cardCopy').hidden = !current.id;
      const catalog = $('dexPage').open,
        importing = panel.open && catalog;
      $('cardSave').textContent = manual
        ? 'Вставить в промпт'
        : catalog
          ? 'В рандомайзер'
          : original
            ? 'Сохранить'
            : 'Сохранить в библиотеку';
      const libraryDefault = panel.open && !importing && ui.studioModeIndex < 2;
      $('cardLibraryOnly').hidden = (!panel.open && !catalog) || importing || ui.studioModeIndex > 1;
      $('cardLibraryOnly').type = libraryDefault ? 'submit' : 'button';
      $('cardLibraryOnly').classList.toggle('primary', libraryDefault);
      $('cardSave').classList.toggle('primary', !libraryDefault);
      if (importing || (catalog && ui.studioModeIndex > 1)) {
        $('cardSave').textContent = 'Сохранить в библиотеку';
        $('cardHint').textContent = 'Карточка будет доступна в обычной генерации и рандомайзере.';
        $('cardDetach').hidden = true;
      } else if (panel.open) {
        $('cardSave').textContent = manual ? 'Вставить в промпт' : 'В рандомайзер';
        $('cardHint').textContent = 'Сохранение в библиотеку оставит копии в проектах без изменений.';
        if (ui.studioModeIndex > 1) $('cardSave').textContent = 'Сохранить в библиотеку';
      }
      styleOptions.hidden = !style;
      $('cardSave').disabled = false;
      if (style) {
        familyPicker.value = current.family || '';
        ui.styleCatalog = null;
        ++ui.styleLoraRev;
        initLoras(styleOptions, current.loras || []);
        styleOptions.querySelector('details').open = !!current.loras?.length;
        updateStyleAction();
        if (styleOptions.querySelector('details').open) loadStyleLoras();
      }
      photo = null;
      photoChanged = false;
      loading = false;
      $('cardCrop').hidden = !current.avatar;
      $('cardPicture').replaceChildren(portrait({ name: current.name, avatar: current.avatar }));
      $('cardClear').hidden = !current.avatar;
      $('cardName').focus();
      if (current.thumb) loadPhoto(avatar(current));
    }
    const cropDialog = $('cropDialog'),
      canvas = $('cropCanvas'),
      slider = $('cropZoom');
    const ctx = canvas.getContext('2d');
    cropDialog.hasDraft = () => true;
    function region(image) {
      const w = image.naturalWidth,
        h = image.naturalHeight,
        side = Math.min(w, h);
      return { x: (w - side) / 2, y: (h - side) * 0.35, side };
    }
    function paint(image, box) {
      const { x, y, side } = box;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, x, y, side, side, 0, 0, canvas.width, canvas.height);
    }
    function result(image, box) {
      paint(image, box);
      return { image, box, encoded: canvas.toDataURL('image/webp', 0.94).split(',')[1] };
    }
    function crop(image, initial = region(image)) {
      const w = image.naturalWidth,
        h = image.naturalHeight,
        base = Math.min(w, h);
      const box = { ...initial };
      let drag = null;
      function render() {
        box.x = Math.max(0, Math.min(w - box.side, box.x));
        box.y = Math.max(0, Math.min(h - box.side, box.y));
        slider.value = Math.round((base / box.side) * 100);
        $('cropPercent').value = slider.value + '%';
        $('cropMinus').disabled = slider.value === '100';
        $('cropPlus').disabled = slider.value === '600';
        paint(image, box);
      }
      function zoom(value, x = 0.5, y = 0.5) {
        const side = (base * 100) / Math.min(600, Math.max(100, value));
        box.x += (box.side - side) * x;
        box.y += (box.side - side) * y;
        box.side = side;
        render();
      }
      canvas.onpointerdown = (e) => {
        if (e.button || !e.isPrimary) return;
        canvas.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: box.x, top: box.y };
      };
      canvas.onpointermove = (e) => {
        if (drag?.id !== e.pointerId) return;
        const scale = box.side / canvas.getBoundingClientRect().width;
        box.x = drag.left + (drag.x - e.clientX) * scale;
        box.y = drag.top + (drag.y - e.clientY) * scale;
        render();
      };
      canvas.onlostpointercapture =
        canvas.onpointerup =
        canvas.onpointercancel =
          () => {
            drag = null;
          };
      canvas.onwheel = (e) => {
        e.preventDefault();
        const r = canvas.getBoundingClientRect();
        zoom(
          +slider.value - Math.sign(e.deltaY) * 10,
          (e.clientX - r.left) / r.width,
          (e.clientY - r.top) / r.height
        );
      };
      canvas.onkeydown = (e) => {
        const step = box.side * (e.shiftKey ? 0.1 : 0.02);
        if (e.key === 'ArrowRight') box.x -= step;
        else if (e.key === 'ArrowLeft') box.x += step;
        else if (e.key === 'ArrowUp') box.y += step;
        else if (e.key === 'ArrowDown') box.y -= step;
        else if (['+', '=', '-'].includes(e.key)) zoom(+slider.value + (e.key === '-' ? -10 : 10));
        else return;
        e.preventDefault();
        render();
      };
      slider.oninput = () => zoom(+slider.value);
      $('cropMinus').onclick = () => zoom(+slider.value - 10);
      $('cropPlus').onclick = () => zoom(+slider.value + 10);
      $('cropReset').onclick = () => {
        Object.assign(box, region(image));
        render();
      };
      $('cropCancel').onclick = $('cropClose').onclick = () => cropDialog.close('cancel');
      $('cropApply').onclick = () => cropDialog.close('apply');
      cropDialog.returnValue = 'cancel';
      render();
      cropDialog.showModal();
      canvas.focus({ preventScroll: true });
      return new Promise((resolve) => {
        cropDialog.onclose = () => {
          const value = cropDialog.returnValue === 'apply' ? result(image, box) : null;
          cropDialog.onclose = null;
          canvas.onpointerdown = canvas.onpointermove = canvas.onwheel = canvas.onkeydown = null;
          slider.oninput = $('cropReset').onclick = $('cropMinus').onclick = $('cropPlus').onclick = null;
          ctx.clearRect(0, 0, 640, 640);
          resolve(value);
        };
      });
    }
    function applyPhoto(value) {
      if (!value) return;
      photo = value;
      photoChanged = true;
      const thumb = document.createElement('canvas');
      thumb.width = thumb.height = 640;
      thumb
        .getContext('2d')
        .drawImage(value.image, value.box.x, value.box.y, value.box.side, value.box.side, 0, 0, 640, 640);
      $('cardPicture').replaceChildren(thumb);
      $('cardClear').hidden = $('cardCrop').hidden = false;
    }
    async function loadPhoto(url, adjust = false) {
      const seq = ++version;
      loading = true;
      status('Загрузка изображения…');
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (seq !== version) return;
        const value = adjust ? await crop(img) : result(img, region(img));
        if (seq === version) {
          applyPhoto(value);
          status();
        }
      } catch (e) {
        if (seq === version) status('Не удалось прочитать изображение. Выберите другой файл или кадр.', true);
      } finally {
        if (seq === version) loading = false;
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
    }
    function refresh(saved) {
      if (saved) filters[kind].input.value = '';
      draw(kind);
      changed(kind);
      dialog.close();
      if (saved)
        Array.from(lists[kind].children)
          .find((row) => row.dockItem === saved)
          ?.scrollIntoView({ block: 'nearest' });
    }
    async function save(copy = false, libraryOnly = false) {
      if (saving || !form.reportValidity()) return;
      const importing = panel.open && $('dexPage').open;
      const toRandom =
        ui.studioModeIndex === 0 && (panel.open || $('dexPage').open) && !importing && !libraryOnly && !copy;
      if (!manual && !toRandom && (!original || copy)) libraryOnly = true;
      if (importing || (panel.open && copy) || ((panel.open || $('dexPage').open) && ui.studioModeIndex > 1))
        libraryOnly = true;
      if (loading) {
        status('Дождитесь загрузки изображения.');
        return;
      }
      if (current.thumb && !photoChanged) {
        status('Аватар Animadex не загрузился. Выберите другое изображение или повторите поиск.', true);
        return;
      }
      const name = $('cardName').value.trim(),
        full = $('cardFull').value.trim();
      const base = kind === 'characters' ? $('cardBase').value.trim() || name : full;
      if (kind === 'artists' && !full.replace(/[,\s]/g, '')) {
        status('Укажите промпт стиля.', true);
        return;
      }
      if (kind === 'environments' && !full.replace(/[,\s]/g, '')) {
        status('Укажите теги окружения.', true);
        return;
      }
      if (!name) {
        status(kind === 'characters' ? 'Укажите имя.' : 'Укажите название.', true);
        return;
      }
      const card = {
        name,
        base,
        full: full || base,
        source: current.source || '',
        avatar: photoChanged ? '' : current.avatar || '',
        enabled: original?.enabled ?? true,
        mode: kind === 'artists' ? 'full' : $('cardMode').value,
        id: copy ? '' : current.id || '',
        revision: copy ? '' : current.revision || '',
      };
      if (kind === 'artists') {
        const { family, loras } = styleFields();
        if (family) card.family = family;
        if (loras.length) card.loras = loras;
        if (!canInsert(card) && !libraryOnly && (manual || toRandom)) {
          status('Для этого семейства доступно только сохранение в библиотеку.', true);
          return;
        }
      }
      if (kind === 'artists' && card.id && full === stylePrompt(current)) {
        // Inserting or renaming an existing style must not overwrite its legacy fields.
        card.base = current.base;
        card.full = current.full;
        card.mode = current.mode;
      }
      const insertion =
        manual && !libraryOnly
          ? plainInsertion(
              { characters: 'plainCharacter', artists: 'plainBase', environments: 'plainEnvironment' }[kind],
              card[card.mode]
            )
          : null;
      if (insertion?.over) {
        status('Промпт длиннее 16 000 знаков.', true);
        return;
      }
      saving = true;
      form.inert = true;
      status('Сохранение…');
      try {
        const warnings = [];
        let applied = card;
        if (insertion && card.loras?.length) {
          await ensureAdapters([card]);
          applied = compatibleCard(card, warnings, 'Стиль');
          const ids = new Set([...readLoras(plainLoras), ...applied.loras].map((l) => l.id));
          if (ids.size > 8) throw Error('Для первого прохода можно выбрать до 8 LoRA.');
        }
        const same =
          card.id &&
          !photoChanged &&
          styleKey(card) === styleKey(current) &&
          ((!libraryOnly && !panel.open) || card.mode === current.mode) &&
          ['name', 'base', 'full'].every((k) => card[k] === current[k]);
        const saved = same ? card : await call('cards/save', { kind, card, image: photo?.encoded || '' });
        if ($('dexPage').open) ui.animadex.saved(kind, saved);
        if (panel.open && !libraryOnly) {
          panel.close();
          if (!manual) selectTab(tabFor(kind));
        }
        if (toRandom) {
          dialog.close();
          if (original)
            decks[kind].splice(decks[kind].indexOf(original), 1, { ...saved, enabled: original.enabled });
          addRandom(kind, [saved]);
        } else if (libraryOnly || manual) {
          dialog.close();
          if (importing) {
            if (category !== kind) setCategory(kind);
            if (choosing && canInsert(saved) && !projectIds().has(saved.id)) {
              picked.add(saved.id);
              search.value = '';
            }
          }
          if (insertion) {
            if (applied.loras?.length) addStyleLoras(applied);
            insertPlainTags(insertion);
          }
        } else {
          const projectCard = { ...saved, enabled: original.enabled };
          if (original.prompt_for && original.family === saved.family && saved.loras?.length)
            projectCard.prompt_for = original.prompt_for;
          decks[kind].splice(decks[kind].indexOf(original), 1, projectCard);
          refresh(projectCard);
        }
        if (!same) {
          // Keep the dock up to date during repeated imports without reloading all four lists.
          ++libraryVersion;
          library[kind] = [saved, ...library[kind].filter((item) => item.id !== saved.id)];
          draw(kind);
        }
        loadShelfPage(!same);
        if (warnings.length) ui.host.notify(adapterWarning(warnings));
        else if (!same && !(importing && choosing)) ui.host.notify('В библиотеке · ' + saved.name);
      } catch (e) {
        status(e.message, true);
      } finally {
        saving = false;
        form.inert = false;
      }
    }
    $('cardDetach').onclick = () => {
      decks[kind].splice(decks[kind].indexOf(original), 1);
      refresh();
    };
    function usesAvatar(digest) {
      return (
        promptCards.usesAvatar(digest) ||
        Object.values(decks).some((items) => items.some((c) => c.avatar === digest)) ||
        sceneRows().some((row) => row.dataset.cover === digest)
      );
    }
    function cardDeleted(type, ids) {
      if (!Array.isArray(ids)) ids = [ids];
      reloadShelf();
      if (type === 'scenes') return;
      for (const id of ids) {
        removed.add(id);
        if (type !== 'environments') ui.animadex.cardDeleted(type, id);
      }
      library[type] = library[type].filter((c) => !removed.has(c.id));
      draw(type);
      if (kind === type && ids.includes(current?.id)) {
        current = { ...current, id: '', revision: '' };
        $('cardDelete').hidden = $('cardCopy').hidden = true;
      }
    }
    $('cardDelete').onclick = async () => {
      if (saving || !current.id) return;
      const { id, revision, avatar, name } = current;
      const title =
        'Удалить ' +
        { characters: 'персонажа', artists: 'стиль', environments: 'окружение' }[kind] +
        ' из библиотеки?';
      if (
        !(await ui.host.ask(
          title,
          'Карточка «' +
            name +
            '» будет удалена навсегда. Копии в проектах и готовые изображения сохранятся.',
          'Удалить навсегда',
          'trash'
        ))
      )
        return;
      if (saving || current.id !== id) return;
      saving = true;
      form.inert = true;
      try {
        const result = await call('cards/delete', {
          kind,
          id,
          revision,
          avatar,
          keep_avatar: !!avatar && ui.host.usesAvatar(avatar),
        });
        ui.host.cardDeleted(kind, id);
        dialog.close();
        ui.host.notify(
          result.cleanup_failed
            ? 'Карточка удалена. Не удалось проверить или удалить файл аватара.'
            : 'Удалено из библиотеки · ' + name
        );
      } catch (e) {
        status(e.message, true);
      } finally {
        saving = false;
        form.inert = false;
      }
    };
    $('cardName').oninput = () => {
      if (!photo && (!current.avatar || photoChanged))
        $('cardPicture').replaceChildren(portrait({ name: $('cardName').value }));
    };
    $('cardFile').onclick = () => $('cardUpload').click();
    $('cardUpload').onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (
        !['image/png', 'image/jpeg', 'image/webp', 'image/avif'].includes(file.type) ||
        file.size > 32 * 1024 * 1024
      ) {
        status('Выберите PNG, JPEG, WebP или AVIF до 32 МБ.', true);
        return;
      }
      loadPhoto(URL.createObjectURL(file), true);
    };
    $('cardCrop').onclick = async () => {
      if (loading || saving) return;
      if (photo) applyPhoto(await crop(photo.image, photo.box));
      else if (current.avatar) loadPhoto(avatar(current), true);
    };
    $('cardClear').onclick = () => {
      ++version;
      loading = false;
      photo = null;
      photoChanged = true;
      $('cardClear').hidden = $('cardCrop').hidden = true;
      $('cardPicture').replaceChildren(portrait({ name: $('cardName').value }));
      status();
    };
    $('cardGallery').onclick = () => {
      if (!loading) browseGallery();
    };
    $('cardBack').onclick = () => {
      if (!saving) showFields();
    };
    $('cardClose').onclick = () => {
      if (!saving) dialog.close();
    };
    dialog.oncancel = (e) => {
      if (saving) e.preventDefault();
      else if (!scenePicker && !browser.hidden) {
        e.preventDefault();
        showFields();
      }
    };
    dialog.onclose = () => {
      ++version;
      photo = null;
      scenePicker = null;
      $('cardResults').replaceChildren();
      $('cardPicture').replaceChildren();
    };
    $('cardCopy').onclick = () => save(true);
    $('cardLibraryOnly').onclick = (e) => {
      e.preventDefault();
      save(false, true);
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      save(false, panel.open && e.submitter !== $('cardSave'));
    };
    dialog.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        e.preventDefault();
        if (!form.hidden) save(false, panel.open);
      }
    };
    $('cardNext').onclick = () => browseGallery(page + 1);
    $('cardPrev').onclick = () => browseGallery(page - 1);
    for (const button of document.querySelectorAll('.deck [data-open="create"]')) {
      button.onclick = () => open(button.closest('.deck').dataset.kind, null, insertMode);
    }
    restore({});
    let scenePickerTitle;
    function pickCover(pick, title = 'Обложка сцены') {
      scenePickerTitle = title;
      scenePicker = pick;
      dialog.showModal();
      browseGallery();
    }
    return {
      snapshot,
      forGeneration,
      restore,
      promptCards,
      modelChanged,
      matchesModel,
      syncView,
      updateCount,
      renderRandom,
      enableSceneDrag,
      setMode,
      reloadShelf,
      showLibrary,
      saveReference: referenceLibrary.fromGallery,
      usesAvatar,
      cardDeleted,
      pickCover,
      fold,
      crop,
      fromCatalog(type, card) {
        open(type, card, ui.studioModeIndex === 1);
      },
    };
  })();

  return { cardDeck };
}
