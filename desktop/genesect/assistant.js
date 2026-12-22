import { $ } from './editor/dom.js';
export function mountAssistant(ui) {
  const {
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
  } = ui;
  // Text belongs to a workspace tab. Only reusable controls go into project preferences.
  const promptDrafts = structuredClone(ui.host.draft?.promptDrafts ?? {});
  (() => {
    const dialog = $('promptAssistant'),
      source = $('improveSource'),
      output = $('improveResult');
    const mode = $('improveMode'),
      strength = $('improveStrength'),
      count = $('improveCount');
    const modeHelp = $('improveModeHelp');
    const instruction = $('improveInstruction'),
      run = $('improveRun'),
      apply = $('improveApply');
    const contextMode = $('generationContext'),
      wishes = $('generationWishes');
    let promptContext = '',
      customContext = '';
    const usePrompt = $('generationUsePrompt');
    const finalPrompt = () => generation === 'prompt_tags';
    const builderBlock = () => !!generation && plainBlocks.includes(target.id);
    const checkboxContext = () => finalPrompt() || builderBlock();
    const blockHints = {
      character_tags: 'Например, ведьма с серебристыми волосами и янтарными глазами',
      scene_tags: 'Например, играют в шахматы за столиком, вид сбоку',
      environment: 'Например, заброшенная обсерватория в горах на рассвете',
    };
    const freshPrompt = () => finalPrompt() && !usePrompt.checked;
    const detailButtons = [...$('generationDetail').children];
    const generationPref = (name) => prefKey('generate.' + name);
    const draftKey = () => generation + '.' + target.id;
    const contextPref = () => generationPref('context.' + draftKey());
    const detailPref = () => generationPref('detail.' + generation);
    let detail = 'medium';
    function selectDetail(value) {
      detail = detailButtons.some((b) => b.dataset.detail === value) ? value : 'medium';
      for (const b of detailButtons) b.setAttribute('aria-pressed', String(b.dataset.detail === detail));
    }
    for (const b of detailButtons)
      b.onclick = () => {
        if (request || !builderBlock() || b.dataset.detail === detail) return;
        selectDetail(b.dataset.detail);
        parent.remember(detailPref(), detail);
        reset();
      };
    const locks = $('improveLocks'),
      changes = $('improveChanges'),
      tabs = $('improveVariants');
    const model = $('improveModel'),
      refresh = $('improveRefresh');
    const positive = $('negativePositive'),
      append = $('negativeAppend'),
      categories = $('negativeCategories');
    const preset = $('negativePreset'),
      naming = $('negativeNaming'),
      presetName = $('negativeName');
    const regularModes = [...mode.options],
      negativeModes = [
        new Option('Базовый', 'basic'),
        new Option('По промпту', 'context'),
        new Option('Улучшение', 'refine'),
      ];
    const placeholders = [source.placeholder, instruction.placeholder, output.placeholder];
    let negative = false,
      generation = '',
      inherited = '',
      presets = new Map(),
      presetVersion = 0,
      appended = '';
    const generators = {
      prompt_tags: 'Сгенерировать вариант итогового промпта',
      character_tags: 'Сгенерировать персонажа',
      scene_tags: 'Сгенерировать сцену',
      environment: 'Сгенерировать окружение',
    };
    const editing = () => !negative && !generation;
    const runLabel = () => (editing() ? 'Улучшить' : 'Сгенерировать');
    const settings = $('improveSettings');
    const pin = $('improvePin'),
      lockGroup = $('improveLockGroup'),
      shortcut = $('improveShortcut');
    pin.prepend(ui.host.icon('pin'));
    settings.querySelector('summary').prepend(ui.host.icon('sliders'));
    function updateSummary() {
      if (generation) {
        $('improveSummary').textContent = checkboxContext() ? '' : contextMode.selectedOptions[0].textContent;
        return;
      }
      const task =
        editing() && instruction.value.trim() ? 'По пожеланиям' : mode.selectedOptions[0].textContent;
      $('improveSummary').textContent =
        task +
        ' · ' +
        strength.value +
        '% · ' +
        count.value +
        (count.value === '1' ? ' вариант' : ' варианта');
    }
    function showPins() {
      pin.hidden = !!generation || !parts.length || (negative && mode.value !== 'refine');
      pin.querySelector('span').textContent = pinned.size
        ? 'Закреплено · ' + pinned.size
        : 'Закрепить фрагменты';
      lockGroup.hidden = pin.hidden || pin.getAttribute('aria-expanded') !== 'true';
    }
    pin.onclick = () => {
      pin.setAttribute('aria-expanded', String(lockGroup.hidden));
      showPins();
    };
    function showReview(ready) {
      apply.hidden = !ready;
      append.hidden = !negative || !ready || !original.trim();
      run.classList.toggle('primary', !ready && !request);
      shortcut.hidden = ready || !!request;
    }
    const selectedCategories = () =>
      Array.from(categories.children)
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.dataset.category);
    let target,
      original,
      parts = [],
      pinned = new Set(),
      variants = [],
      active = 0,
      request = '',
      listVersion = 0;
    const providers = $('promptProvider'),
      keyPanel = $('openaiPanel');
    let cloud = false,
      keyAvailable = false;
    const providerPref = () =>
      generation ? generationPref('provider') : prefKey(negative ? 'negative.provider' : 'improve.provider');
    const modelPref = () =>
      generation
        ? generationPref(cloud ? 'openai.model' : 'model')
        : negative
          ? cloud
            ? prefKey('negative.openai.model')
            : 'negative.model'
          : cloud
            ? prefKey('improve.openai.model')
            : model.id;
    function selectProvider(useCloud) {
      cloud = useCloud;
      keyAvailable = false;
      keyPanel.hidden = true;
      $('improveFolder').hidden = refresh.hidden = cloud;
      for (const b of providers.children)
        b.setAttribute('aria-pressed', String((b.dataset.provider === 'openai') === cloud));
    }
    for (const b of providers.children)
      b.onclick = () => {
        if (request || b.getAttribute('aria-pressed') === 'true') return;
        selectProvider(b.dataset.provider === 'openai');
        parent.remember(providerPref(), b.dataset.provider);
        reset();
        loadModels();
      };
    function keyState({ saved, env }) {
      keyAvailable = saved || env;
      keyPanel.hidden = keyAvailable;
    }
    $('openaiManage').onclick = () => {
      openEngineSettings('engineOpenai');
      $('openaiKey').focus();
    };
    $('engineDialog').addEventListener('close', () => {
      if (dialog.open && cloud) loadModels();
    });
    const modelLabel = (name) =>
      name
        .replace(/(?:-00001-of-\d{5})?\.gguf$/i, '')
        .replace(/(^|\/)(Qwen[\d.]+)-(\d+B)-A3B-UD-(IQ\d_\w+)$/i, '$1$2 $3 $4');
    let modelTimer,
      modelSignature = '';
    async function loadModels(quiet = false, restore = false) {
      if (request || (quiet && (cloud || !dialog.open || document.hidden || refresh.disabled))) return;
      const version = ++listVersion,
        previous = model.value;
      const fallback = cloud
        ? parent.readPref(generationPref('openai.model'), '')
        : parent.readPref(model.id, '');
      const legacy = generation
        ? parent.readPref(cloud ? 'generate.openai.model' : 'generate.model', fallback)
        : fallback;
      const preferred = parent.readPref(modelPref(), legacy);
      if (!quiet) {
        run.disabled = model.disabled = refresh.disabled = true;
        $('improveModelName').textContent = 'Загрузка…';
        model.replaceChildren(new Option('Загрузка…', ''));
      }
      try {
        const result = await call(cloud ? 'prompt/openai/access' : 'prompt/models');
        if (version !== listVersion || request) return;
        if (cloud) keyState(result);
        const { models, sizes = {} } = result;
        const signature = JSON.stringify([models, sizes]);
        if (quiet && signature === modelSignature) return;
        modelSignature = signature;
        model.replaceChildren(
          ...models.map((name) => {
            const option = new Option(
              cloud ? name.replace(/^gpt-/, 'GPT-').replace('-mini', ' mini') : modelLabel(name),
              name
            );
            option.title = name;
            return option;
          })
        );
        if (quiet && models.includes(previous)) model.value = previous;
        else if (models.includes(preferred)) model.value = preferred;
        modelSizes = sizes;
        displayModel();
        if (previous !== model.value && !variants[active]?.preset) reset();
        if (restore && generation && model.value) restoreResult();
        if (!models.length) {
          model.add(new Option('Нет моделей', ''));
          settings.open = true;
          message(
            'Откройте папку моделей и скопируйте туда GGUF. Для составной модели нужны все части в одной папке.',
            true
          );
        } else if (!quiet && preferred && model.value !== preferred) {
          message('Сохранённая модель недоступна. Выбрана ' + modelLabel(model.value) + '.');
        }
      } catch (e) {
        if (version !== listVersion || quiet) return;
        modelSignature = '';
        model.replaceChildren(new Option('Нет данных', ''));
        settings.open = true;
        displayModel();
        message(e.message, true);
      } finally {
        if (version === listVersion && !request) {
          refresh.disabled = false;
          model.disabled = !model.value;
          run.disabled = model.disabled || (cloud && !keyAvailable);
        }
      }
    }
    let modelSizes = {};
    function displayModel() {
      $('improveModelName').textContent = model.selectedOptions[0]?.textContent || 'Нет моделей';
      const size = modelSizes[model.value];
      $('improveModelSize').textContent = size
        ? (size / 1024 ** 3).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' ГиБ'
        : '';
      model.title = model.value;
    }
    model.onchange = () => {
      ++listVersion;
      displayModel();
      parent.remember(modelPref(), model.value);
      reset();
    };
    refresh.onclick = () => loadModels();
    window.addEventListener('focus', () => loadModels(true));
    $('improveFolder').onclick = () => call('prompt/folder').catch((e) => message(e.message, true));
    function button(text, action) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.onclick = action;
      return b;
    }
    const split = (text) => splitPromptTags(text, negative);
    function message(text, error = false) {
      $('improveStatus').textContent = text;
      $('improveStatus').classList.toggle('problem', error);
    }
    function reset() {
      variants = [];
      active = 0;
      output.value = '';
      tabs.replaceChildren();
      changes.replaceChildren();
      const field =
        target.id === 'labOverride'
          ? 'Промпт Upscale'
          : target.labels[0]?.textContent.trim() || (negative ? 'Негативный промпт сцены' : 'Промпт сцены');
      output.placeholder = 'Здесь появится текст для поля «' + field + '»';
      updateSummary();
      showReview(false);
      $('improveWhy').textContent = '';
      apply.disabled = append.disabled = true;
      run.textContent = runLabel();
      preset.value = '';
      $('negativeDelete').disabled = true;
      naming.hidden = true;
      $('negativeSave').disabled = !source.value.trim();
      message('');
    }
    $('improveHelp').onclick = () => {
      $('improveRegularHelp').hidden = negative;
      $('improveNegativeHelp').hidden = !negative;
      modeHelp.showModal();
      modeHelp.querySelector('.modeHelpBody').scrollTop = 0;
    };
    modeHelp.onkeydown = (e) => e.stopPropagation();
    function syncMode() {
      const overridden = editing() && !!instruction.value.trim();
      mode.disabled = !!request || overridden;
      $('improveModeOff').hidden = !overridden;
      $('improveInstructionHint').hidden = overridden;
      updateSummary();
    }
    instruction.oninput = () => {
      syncMode();
      reset();
    };
    function showMode() {
      syncMode();
      instruction.hidden = instruction.labels[0].hidden = !!generation;
      instruction.placeholder = negative
        ? 'Например, удели внимание рукам, сохрани размытие фона'
        : placeholders[1];
      showPins();
      $('negativeContext').hidden = !negative || mode.value === 'basic';
    }
    function selectSettings() {
      if (generation) {
        showMode();
        return;
      }
      mode.replaceChildren(...(negative ? negativeModes : regularModes));
      for (const [field, fallback] of [
        [mode, negative ? 'context' : 'full'],
        [strength, '50'],
        [count, '1'],
      ]) {
        const key = (negative ? 'negative.' : '') + field.id;
        field.value = parent.readPref(key, fallback);
        if (!field.value) field.value = fallback;
        field.onchange = () => {
          parent.remember(key, field.value);
          showMode();
          reset();
        };
      }
      if (negative && mode.value === 'context' && !positive.value.trim()) mode.value = 'basic';
      if (negative && mode.value === 'refine' && !source.value.trim())
        mode.value = positive.value.trim() ? 'context' : 'basic';
      showMode();
      strength.oninput();
    }
    for (const b of categories.children)
      b.onclick = () => {
        b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
        parent.remember('negative.categories', selectedCategories());
        reset();
      };
    async function managePresets(op = 'list', name = '') {
      const seq = ++presetVersion;
      const text = variants.length ? output.value : source.value;
      if (op === 'save' && (!name || !text.trim() || text.length > 16000)) {
        message('Укажите название и непустой промпт до 16 000 знаков.', true);
        return;
      }
      if (
        op === 'save' &&
        presets.has(name) &&
        !(await ui.host.ask('Заменить пресет «' + name + '»?', 'Изменение затронет все проекты.', 'Заменить'))
      )
        return;
      if (
        op === 'delete' &&
        !(await ui.host.ask(
          'Удалить пресет «' + name + '»?',
          'Промпты проектов сохранятся.',
          'Удалить',
          'trash'
        ))
      )
        return;
      preset.disabled =
        $('negativeSave').disabled =
        $('negativeCommit').disabled =
        $('negativeDelete').disabled =
          true;
      try {
        const { items } = await call('prompt/presets', {
          op,
          name,
          text: op === 'save' ? text : undefined,
          previous: presets.get(name),
        });
        if (seq !== presetVersion || !dialog.open) return;
        presets = new Map(items.map((item) => [item.name, item.text]));
        preset.replaceChildren(
          new Option(items.length ? 'Выбрать пресет' : 'Нет сохранённых пресетов', ''),
          ...items.map((item) => new Option(item.name, item.name))
        );
        if (op === 'save') preset.value = name;
        naming.hidden = true;
        if (op !== 'list') message(op === 'save' ? 'Пресет сохранён · ' + name : 'Пресет удалён.');
      } catch (e) {
        if (seq === presetVersion) message(e.message, true);
      } finally {
        if (seq === presetVersion) {
          preset.disabled = !presets.size;
          $('negativeCommit').disabled = false;
          $('negativeDelete').disabled = !preset.value;
          $('negativeSave').disabled = !(variants.length ? output.value : source.value).trim();
        }
      }
    }
    $('negativeSave').onclick = () => {
      naming.hidden = false;
      presetName.value = preset.value;
      presetName.focus();
      presetName.select();
    };
    $('negativeCancel').onclick = () => {
      naming.hidden = true;
    };
    $('negativeCommit').onclick = () => managePresets('save', presetName.value.trim());
    presetName.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        $('negativeCommit').click();
      }
    };
    $('negativeDelete').onclick = () => managePresets('delete', preset.value);
    preset.onchange = () => {
      const name = preset.value,
        text = presets.get(name);
      reset();
      if (!text) return;
      preset.value = name;
      $('negativeDelete').disabled = false;
      const entries = split(text);
      showVariants([
        {
          preset: true,
          entries,
          add: entries.map((p) => ({ tag: p.value })),
          remove: [],
          why: 'Пресет · ' + name,
        },
      ]);
    };
    function renderLocks() {
      const held = new Set(parts.filter((p, i) => pinned.has(i) && !p.fixed).map((p) => p.value));
      parts = split(source.value);
      pinned.clear();
      locks.replaceChildren();
      if (generation) {
        reset();
        return;
      }
      parts.forEach(({ value, fixed }, i) => {
        if (fixed || held.has(value)) pinned.add(i);
        const chip = button(value, () => {
          if (pinned.has(i)) pinned.delete(i);
          else pinned.add(i);
          showPins();
          chip.setAttribute('aria-pressed', String(pinned.has(i)));
          if (pinned.has(i)) for (const v of variants) v.cuts.delete(i);
          if (variants.length) renderVariant(active);
        });
        chip.disabled = fixed;
        chip.setAttribute('aria-pressed', String(pinned.has(i)));
        chip.title = fixed ? 'Синтаксис промпта защищён' : value;
        locks.append(chip);
      });
      showPins();
      reset();
    }
    function update() {
      const v = variants[active];
      if (!v) return;
      let text = finalPrompt() && usePrompt.checked ? source.value : '';
      if (v.replace) {
        text = '';
        if (!generation && (!negative || mode.value === 'refine'))
          parts.forEach((p, i) => {
            if (!v.cuts.has(i)) text += (text ? p.before : '') + p.value;
          });
      } else if (!generation && (!negative || (mode.value === 'refine' && !v.preset))) {
        if (!v.cuts.size) text = source.value;
        else
          parts.forEach((p, i) => {
            if (!v.cuts.has(i)) text += (text ? p.before : '') + p.value;
          });
      }
      const additions = v.add
        .filter((_, i) => v.plus.has(i))
        .map((item) => item.tag)
        .filter(Boolean);
      const prose = v.useDescription ? v.description : '';
      if (v.preset) {
        v.entries.forEach((p, i) => {
          if (v.plus.has(i)) text += (text ? p.before : '') + p.value;
        });
      } else if (additions.length) {
        text = text.trimEnd();
        for (const entry of additions) {
          const sentence = /[.!?]$/.test(entry);
          const sep = !text ? '' : sentence || /[.!?]$/.test(text) ? '\n' : text.endsWith(',') ? ' ' : ', ';
          text += sep + entry;
        }
      }
      if (prose) text = (text.trimEnd() ? text.trimEnd() + '\n' : '') + prose;
      output.value = text;
      const block = builderBlock();
      const assembled =
        block || (target.id === 'plainPrompt' && ui.simpleView())
          ? plainPositive({ [target.id]: text })
          : text;
      const over = assembled.length > 16000;
      apply.disabled =
        over ||
        (!text.trim() && (negative || !v.cuts.size)) ||
        text === original ||
        (!!generation && !additions.length && !prose);
      output.placeholder = negative
        ? 'Выберите теги для негативного промпта'
        : v.cuts.size && !text.trim()
          ? 'Промпт будет очищен.'
          : placeholders[2];
      if (generation) {
        saveDraft();
        output.placeholder = 'Выберите теги или описание';
        message(
          over
            ? 'Сократите итоговый промпт до 16 000 знаков.'
            : v.replace
              ? block
                ? 'Итоговый промпт будет пересобран.'
                : 'Заменит итоговый промпт.'
              : 'Тегов · ' +
                additions.length +
                (prose ? '     + описание' : '') +
                (block
                  ? '     Итоговый промпт будет пересобран.'
                  : freshPrompt()
                    ? '     Заменит итоговый промпт.'
                    : ''),
          over
        );
        return;
      }
      if (negative) {
        const normalized = (t) => t.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
        const seen = new Set(split(original).map((p) => normalized(p.value)));
        const extra = split(text).filter((p) => {
          const key = normalized(p.value);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        appended = original;
        if (extra.length)
          appended = [original.trimEnd().replace(/,\s*$/, ''), extra.map((p) => p.value).join(', ')]
            .filter(Boolean)
            .join(', ');
        append.disabled = !extra.length || appended.length > 16000;
        $('negativeSave').disabled = over || !text.trim();
        message(
          over || appended.length > 16000
            ? 'Промпт длиннее 16 000 знаков.'
            : 'Новых тегов · ' +
                extra.length +
                (v.cuts.size ? '     Убрать при замене · ' + v.cuts.size : ''),
          over || appended.length > 16000
        );
        return;
      }
      message(
        over
          ? 'Сократите результат до 16 000 знаков.'
          : additions.length || v.cuts.size
            ? 'Добавлено · ' + additions.length + '     Убрано · ' + v.cuts.size
            : 'Нет выбранных изменений.',
        over
      );
    }
    function renderVariant(i) {
      active = i;
      const v = variants[i];
      Array.from(tabs.children).forEach((tab, k) => tab.setAttribute('aria-pressed', String(k === i)));
      const hasChanges = v.add.length || v.remove.length || v.description;
      $('improveWhy').textContent = hasChanges ? v.why : 'Модель не предложила изменений.';
      changes.replaceChildren();
      function group(title, items, enabled, adding) {
        if (!items.length) return;
        const caption = document.createElement('div'),
          list = document.createElement('div');
        caption.className = 'improveCaption';
        caption.textContent = title;
        list.className = 'improveChips ' + (adding ? 'plus' : 'minus');
        items.forEach((item, k) => {
          const id = adding ? k : item;
          const text = adding ? item.tag : parts[id].value;
          if (!text) return;
          const chip = button((adding ? '+ ' : '− ') + text, () => {
            if (enabled.has(id)) enabled.delete(id);
            else enabled.add(id);
            chip.setAttribute('aria-pressed', String(enabled.has(id)));
            update();
          });
          chip.setAttribute('aria-pressed', String(enabled.has(id)));
          chip.disabled = !adding && pinned.has(id);
          chip.title = chip.disabled ? 'Тег закреплён' : 'Нажмите, чтобы оставить или убрать фрагмент';
          list.append(chip);
        });
        if (list.childElementCount) changes.append(caption, list);
      }
      group(negative ? 'Исключения' : 'Добавить', v.add, v.plus, true);
      group('Убрать', v.remove, v.cuts, false);
      if (v.description) {
        const caption = document.createElement('div'),
          line = document.createElement('div');
        caption.className = 'improveCaption';
        caption.textContent = 'Описание';
        line.className = 'improveChips plus';
        const prose = button(v.description, () => {
          v.useDescription = !v.useDescription;
          prose.setAttribute('aria-pressed', String(v.useDescription));
          update();
        });
        prose.title = 'Включить или убрать описание';
        prose.setAttribute('aria-pressed', String(v.useDescription));
        line.append(prose);
        changes.append(caption, line);
      }
      update();
    }
    function context() {
      const row = target.closest('.sceneRow');
      for (const prefix of ['plain', 'lab'])
        if (target.id.startsWith(prefix)) {
          const base =
            target.id === 'plainPrompt' && ui.simpleView()
              ? $('plainBasePrompt').value
              : target.id === 'labOverride'
                ? $('labPrompt').value
                : '';
          return { negative: $(prefix + 'Neg').value, base };
        }
      const characters = cardDeck
        .snapshot()
        .characters_cards.filter((c) => c.enabled)
        .map((c) => c.name)
        .join(', ');
      return {
        field: target.id || 'scene',
        characters: characters.slice(0, 2000),
        base: target.id === 'template' ? '' : $('template').value,
        negative: [$('negative').value, row?.querySelector('.exclude').value]
          .filter(Boolean)
          .join(', ')
          .slice(0, 32000),
      };
    }
    function randomContext(scene, includeEnvironments) {
      const enabled = scene
        ? [scene]
        : sceneRows()
            .map(readScene)
            .filter((s) => s.enabled);
      const cards = cardDeck.snapshot();
      const words = [
        ...cards.characters_cards,
        ...cards.artists_cards.filter(cardDeck.matchesModel),
        ...(includeEnvironments ? cards.environments_cards : []),
      ]
        .filter((c) => c.enabled)
        .map((c) => c[c.mode] || c.base);
      return [...enabled.map((s) => s.prompt), $('template').value, ...words].filter(Boolean).join('\n');
    }
    function negativeContext(field) {
      if (field.id === 'plainNeg' || field.id === 'labNeg') {
        const prefix = field.id === 'plainNeg' ? 'plain' : 'lab';
        return [
          prefix === 'plain' && ui.simpleView()
            ? plainPositive({ plainPrompt: $('plainPrompt').value })
            : $(prefix + 'Prompt').value,
          $(prefix + 'Mode').value === 'upscale' ? $(prefix + 'Override').value : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
      if (field.id === 'vidNegative') return $('vidPrompt').value;
      const row = field.closest('.sceneRow'),
        scene = row && readScene(row);
      if (row?.closest('#sceneDraft')) return scene.prompt;
      if (scene) inherited = $('negative').value;
      return randomContext(scene, true);
    }
    function setBusy(busy) {
      for (const el of [
        source,
        instruction,
        strength,
        count,
        model,
        refresh,
        contextMode,
        usePrompt,
        wishes,
        ...detailButtons,
      ])
        el.disabled = busy;
      syncMode();
      $('negativeTools').inert = categories.inert = busy;
      providers.inert = keyPanel.inert = busy;
      locks.inert = busy;
      dialog.classList.toggle('working', busy);
      showReview(!!variants.length);
      run.textContent = busy
        ? 'Остановить'
        : variants.length && !variants[active].preset
          ? 'Ещё варианты'
          : runLabel();
    }
    function stop() {
      if (!request) return;
      const id = request;
      request = '';
      setBusy(false);
      message('Остановлено.');
      call('prompt/cancel', { request: id }).catch(() => {});
    }
    run.onclick = async () => {
      if (request) {
        stop();
        return;
      }
      if (cloud && !keyAvailable) {
        $('openaiManage').click();
        return;
      }
      if (negative && mode.value === 'context' && !positive.value.trim()) {
        settings.open = true;
        mode.focus();
        message('Выберите базовый режим или заполните позитивный промпт в редакторе.', true);
        return;
      }
      if (negative && mode.value === 'refine' && !source.value.trim()) {
        message('Введите негативный промпт для улучшения.', true);
        source.focus();
        return;
      }
      if (negative && !selectedCategories().length) {
        settings.open = true;
        categories.firstElementChild.focus();
        message('Выберите хотя бы одну категорию.', true);
        return;
      }
      if (editing() && !source.value.trim() && !instruction.value.trim()) {
        message('Введите промпт или опишите идею в пожеланиях.', true);
        source.focus();
        return;
      }
      const id = crypto.randomUUID();
      request = id;
      reset();
      setBusy(true);
      message(cloud ? 'OpenAI составляет промпт…' : modelLabel(model.value) + ' составляет промпт локально…');
      try {
        const details = generation
          ? {
              field: generation,
              mode: 'random',
              count: 3,
              strength: 50,
              instruction: wishes.value.trim(),
              ...(builderBlock() ? { detail } : {}),
              ...(!checkboxContext()
                ? { custom_context: contextMode.value === 'custom' ? source.value.trim() : '' }
                : {}),
            }
          : {
              mode: mode.value,
              strength: +strength.value,
              count: +count.value,
              instruction: instruction.value,
              ...(negative
                ? {
                    positive: mode.value === 'basic' ? '' : positive.value,
                    inherited: mode.value === 'basic' ? '' : inherited,
                    categories: selectedCategories(),
                    field: target.id === 'vidNegative' ? 'video' : target.id || 'scene',
                  }
                : cloud
                  ? { field: target.id || 'scene' }
                  : context()),
            };
        details.provider = cloud ? 'openai' : 'local';
        const engine = engineValues();
        if (!target.id.startsWith('vid') && engine.prompt_profile && engine.prompt_profile !== 'legacy') {
          details.prompt_profile = engine.prompt_profile;
          details.variant = engine.variant;
        }
        const useParts = checkboxContext()
          ? usePrompt.checked
          : generation
            ? contextMode.value === 'prompt'
            : !negative || mode.value === 'refine';
        const response = await call(negative ? 'prompt/negative' : 'prompt/improve', {
          request: id,
          model: model.value,
          parts: useParts ? parts.map((p) => p.value) : [],
          locked: useParts ? [...pinned] : [],
          ...details,
        });
        if (request !== id || !dialog.open) return;
        showVariants(response.variants);
      } catch (e) {
        if (request === id) message(e.message, true);
      } finally {
        if (request === id) {
          request = '';
          setBusy(false);
        }
      }
    };
    function showVariants(items, selected = 0) {
      if (!items.length) {
        message('Нет вариантов. Попробуйте ещё раз.', true);
        return;
      }
      variants = items.map((v) => {
        const remove = v.remove.filter((i) => parts[i] && !pinned.has(i));
        const add = v.add;
        return {
          ...v,
          useDescription: v.useDescription ?? !!v.description,
          remove,
          cuts: new Set(remove),
          plus: new Set(v.plus ?? add.map((_, k) => k)),
        };
      });
      if (variants.length > 1)
        variants.forEach((_, i) => {
          const tab = button(String(i + 1), () => renderVariant(i));
          tab.setAttribute('aria-label', 'Вариант ' + (i + 1));
          tabs.append(tab);
        });
      showReview(true);
      renderVariant(selected);
      dialog.querySelector('.improveScroll').scrollTop = 0;
    }
    function writeResult(value) {
      if (request || value.length > 16000 || (negative && !value.trim())) return;
      if (!target.isConnected || target.value !== original || target.disabled) {
        message('Исходное поле изменилось. Откройте окно улучшения заново.', true);
        return;
      }
      dialog.close();
      unfold(target);
      target.value = value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      target.focus({ preventScroll: true });
    }
    apply.onclick = () => writeResult(output.value);
    append.onclick = () => writeResult(appended);
    function showGenerationContext() {
      const custom = !checkboxContext() && contextMode.value === 'custom',
        none = checkboxContext() ? !usePrompt.checked : contextMode.value === 'none';
      source.hidden = $('improveSourceLabel').hidden = none;
      source.readOnly = !custom;
      source.value = custom ? customContext : none ? '' : promptContext;
      source.placeholder = custom
        ? 'Опишите исходную ситуацию своими словами или укажите теги'
        : 'Промпт пуст. Можно сгенерировать с нуля.';
      $('improveSourceLabel').textContent = builderBlock()
        ? 'Другие блоки'
        : finalPrompt()
          ? 'Текущий промпт'
          : custom
            ? 'Свой контекст'
            : 'Контекст промпта';
      wishes.placeholder = freshPrompt()
        ? 'Опишите сцену или оставьте поле пустым для случайного сюжета'
        : finalPrompt()
          ? 'Какие детали добавить к текущему промпту?'
          : blockHints[generation];
      apply.textContent = freshPrompt() ? 'Заменить промпт' : 'Применить';
      renderLocks();
    }
    // Reopen the last numbered result only for the same inputs. Never generate on restore.
    function resultSettings() {
      const engine = engineValues(),
        profile = target.id.startsWith('vid') ? '' : engine.prompt_profile;
      const key =
        profile === 'anima' ? ['anima', engine.variant] : profile && profile !== 'legacy' ? [profile] : [];
      return JSON.stringify([
        ...key,
        cloud,
        model.value,
        builderBlock() ? detail : null,
        checkboxContext() ? usePrompt.checked : contextMode.value,
        source.value,
      ]);
    }
    function restoreResult() {
      const result = promptDrafts[draftKey()]?.result;
      if (!result || result.settings !== resultSettings() || !result.items?.[result.active]) return;
      showVariants(result.items, result.active);
      run.textContent = 'Ещё варианты';
    }
    function saveDraft(withResult = true) {
      const name = draftKey();
      const draft = { wishes: wishes.value, customContext };
      if (withResult && variants.length) {
        draft.result = {
          settings: resultSettings(),
          active,
          items: variants.map((v) => ({
            add: v.add,
            remove: [],
            replace: v.replace,
            description: v.description,
            why: v.why,
            useDescription: v.useDescription,
            plus: [...v.plus],
          })),
        };
      }
      if (draft.wishes || customContext || draft.result) promptDrafts[name] = draft;
      else delete promptDrafts[name];
      ui.host.changed();
    }
    usePrompt.onchange = contextMode.onchange = () => {
      parent.remember(contextPref(), checkboxContext() ? usePrompt.checked : contextMode.value);
      showGenerationContext();
      (contextMode.value === 'custom' ? source : wishes).focus({ preventScroll: true });
    };
    wishes.oninput = () => {
      saveDraft(false);
      reset();
    };
    source.oninput = () => {
      if (generation && contextMode.value === 'custom') {
        customContext = source.value;
        saveDraft(false);
      }
      renderLocks();
    };
    strength.oninput = () => {
      $('improvePercent').textContent = strength.value + '%';
      updateSummary();
    };
    strength.oninput();
    $('improveClose').onclick = () => dialog.close();
    dialog.onclose = () => {
      clearInterval(modelTimer);
      if (modeHelp.open) modeHelp.close();
      ++listVersion;
      ++presetVersion;
      stop();
      providers.inert = keyPanel.inert = false;
    };
    dialog.onkeydown = (e) => {
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'Enter' || e.code === 'KeyS') e.preventDefault();
        if (e.key === 'Enter' && !request) run.click();
      }
    };
    function open(field, isNegative = false, generate = '') {
      if (dialog.open) return;
      stop();
      target = field;
      original = field.value;
      negative = isNegative;
      generation = generate;
      inherited = '';
      dialog.classList.toggle('editMode', !generation);
      settings.open = false;
      pin.setAttribute('aria-expanded', 'false');
      if (!generation) dialog.querySelector('.improveCompare').append(changes);
      else $('improveWhy').after(changes);
      selectProvider(parent.readPref(providerPref()) === 'openai');
      dialog.classList.toggle('environmentMode', !!generation);
      dialog.classList.toggle('negativeMode', negative);
      $('improveTitle').textContent =
        generators[generation] || (negative ? 'Сгенерировать негативный промпт' : 'Улучшить промпт');
      const scope = dialog.querySelector('.improveHeader span');
      scope.textContent = field.classList.contains('exclude')
        ? 'Сцена'
        : field.id === 'negative'
          ? 'Весь проект'
          : '';
      scope.hidden = !negative || !scope.textContent;
      $('improveSourceLabel').textContent = generation
        ? 'Контекст промпта'
        : negative
          ? 'Текущий негативный промпт'
          : 'Исходный промпт';
      lockGroup.querySelector('small').textContent = negative
        ? 'Роли, веса и группы вариантов закреплены автоматически.'
        : 'Выбранные фрагменты останутся без изменений.';
      $('improveStrengthTitle').textContent = negative ? 'Детализация' : 'Сила изменений';
      $('negativeTools').hidden = $('negativeFilters').hidden = !negative;
      append.title = 'Добавить только новые теги к исходному промпту';
      apply.textContent = negative && original.trim() ? 'Заменить' : 'Применить';
      $('generationContextField').hidden = !generation || checkboxContext();
      $('generationOptions').hidden = !checkboxContext();
      $('generationDetailField').hidden = !builderBlock();
      if (builderBlock())
        selectDetail(
          parent.readPref(detailPref(), parent.readPref('generate.detail.' + generation, 'medium'))
        );
      $('generationUseLabel').textContent = builderBlock()
        ? 'Учитывать остальные блоки'
        : 'Учитывать текущий промпт';
      usePrompt.checked = checkboxContext() && parent.readPref(contextPref(), builderBlock()) === true;
      $('generationGuidance').hidden = !generation;
      source.hidden = $('improveSourceLabel').hidden = false;
      contextMode.value = 'prompt';
      if (generation && !checkboxContext()) restoreField(contextMode, parent.readPref(contextPref()));
      const draft = generation ? promptDrafts[draftKey()] : null;
      customContext = draft?.customContext ?? '';
      wishes.value = draft?.wishes ?? '';
      source.readOnly = !!generation;
      source.placeholder = negative
        ? field.classList.contains('exclude')
          ? $('negative').placeholder
          : field.placeholder
        : placeholders[0];
      if (!generation) source.value = original;
      else if (builderBlock()) {
        // Style can respond to the subject and setting, but never dictates their contents.
        source.value = joinPrompt(
          ...plainBlocks.filter((id) => id !== field.id && id !== 'plainBase').map((id) => $(id).value)
        );
      } else if (ui.studioModeIndex === 1) {
        if (ui.simpleView() || generation === 'prompt_tags') source.value = $('plainPrompt').value;
        else source.value = plainPositive({ [field.id]: '' });
      } else source.value = ui.studioModeIndex === 0 ? randomContext(null, false).slice(0, 4000) : '';
      instruction.value = '';
      pinned.clear();
      positive.value = negative ? negativeContext(field).slice(0, 32000) : '';
      selectSettings();
      if (generation) {
        promptContext = source.value;
        showGenerationContext();
      } else renderLocks();
      loadModels(false, true);
      modelTimer = setInterval(() => loadModels(true), 5000);
      dialog.showModal();
      dialog.querySelector('.improveScroll').scrollTop = 0;
      if (negative) {
        const selected = parent.readPref('negative.categories', null);
        for (const b of categories.children)
          b.setAttribute(
            'aria-pressed',
            String(!Array.isArray(selected) || selected.includes(b.dataset.category))
          );
        presets.clear();
        preset.replaceChildren(new Option('Загрузка…', ''));
        managePresets();
      }
      const focus = checkboxContext()
        ? wishes
        : generation
          ? model
          : source.value || negative
            ? instruction
            : source;
      focus.focus({ preventScroll: true });
    }
    function promptButton(title, icon, action) {
      const b = button('', action);
      b.className = 'improvePrompt';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.setAttribute('aria-haspopup', 'dialog');
      b.append(ui.host.icon(icon));
      return b;
    }
    $('generateCardEnvironment').append(ui.host.icon('dice'));
    $('generateCardEnvironment').onclick = () => open($('cardFull'), false, 'environment');
    for (const id of ['plainPrompt', 'labPrompt', 'template', 'labOverride']) {
      const field = $(id),
        trigger = promptButton('Улучшить промпт', 'sparkles', () => open(field));
      trigger.className = 'improvePrompt';
      trigger.dataset.improve = id;
      trigger.setAttribute('aria-haspopup', 'dialog');
      if (field.closest('.promptBlock'))
        field.closest('.promptBlock').querySelector('.blockHead').append(trigger);
      else if (field.closest('.editor')) field.closest('.editor').querySelector('.tools').prepend(trigger);
      else field.before(trigger);
    }
    const styleTrigger = promptButton('Выбрать стиль', 'gridCheck', openStyles);
    styleTrigger.dataset.generate = 'plainBase';
    $('plainBaseBlock').querySelector('.blockHead').append(styleTrigger);
    const styles = ui.styles;
    const picker = $('stylePicker'),
      grid = $('styleGrid'),
      styleField = $('plainBase'),
      keep = $('styleKeep');
    let selectedStyle, styleOriginal, otherTags;
    function chooseStyle(index) {
      selectedStyle = index;
      const { name, tags } = styles[index],
        card = grid.children[index];
      card.querySelector('input').checked = true;
      $('stylePreview').src = card.querySelector('img').src;
      $('styleName').textContent = name;
      $('styleTags').textContent = tags;
      $('styleError').textContent = '';
      if (picker.open) card.scrollIntoView({ block: 'nearest' });
    }
    function openStyles() {
      if (!grid.childElementCount) {
        styles.forEach(({ id, name }, index) => {
          const card = document.createElement('label'),
            radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = 'stylePreset';
          radio.value = id;
          radio.onchange = () => chooseStyle(index);
          const img = new Image(640, 640);
          img.alt = '';
          img.src = '/styles/' + id + '.webp';
          img.decoding = 'async';
          const title = document.createElement('span');
          title.textContent = name;
          card.append(radio, img, title, ui.host.icon('ok'));
          grid.append(card);
        });
      }
      styleOriginal = styleField.value;
      const text = styleOriginal.trim();
      // Only replace an intact preset prefix. Artist tags and manual additions stay editable.
      const current = styles.findIndex(
        ({ tags }) => text.startsWith(tags) && /^\s*(?:,|\n|$)/.test(text.slice(tags.length))
      );
      otherTags = current < 0 ? text : text.slice(styles[current].tags.length).replace(/^[,\s]+/, '');
      keep.checked = true;
      keep.parentElement.hidden = !otherTags;
      chooseStyle(Math.max(0, current));
      picker.showModal();
      grid.children[selectedStyle].querySelector('input').focus({ preventScroll: true });
      grid.children[selectedStyle].scrollIntoView({ block: 'nearest' });
    }
    $('styleRandom').prepend(ui.host.icon('shuffle'));
    $('styleRandom').onclick = () =>
      chooseStyle((selectedStyle + 1 + Math.floor(Math.random() * (styles.length - 1))) % styles.length);
    $('styleClose').onclick = $('styleCancel').onclick = () => picker.close();
    $('styleApply').onclick = () => {
      if (styleField.value !== styleOriginal || ui.simpleView() || styleField.disabled) {
        $('styleError').textContent = 'Промпт изменился. Откройте выбор стиля заново.';
        return;
      }
      const tags = styles[selectedStyle].tags;
      const value = keep.checked && otherTags ? tags + ', ' + otherTags : tags;
      if (plainPositive({ plainBase: value }).length > $('plainPrompt').maxLength) {
        $('styleError').textContent = 'Слишком длинный итоговый промпт.';
        return;
      }
      picker.close();
      insertPlainTags({ field: styleField, value, caret: value.length });
    };
    for (const [id, kind] of Object.entries({
      plainCharacter: 'character_tags',
      plainScene: 'scene_tags',
      plainEnvironment: 'environment',
      plainPrompt: 'prompt_tags',
    })) {
      const trigger = promptButton(generators[kind], 'dice', () => open($(id), false, kind));
      trigger.dataset.generate = id;
      if (id === 'plainEnvironment') trigger.id = 'generateEnvironment';
      if (id === 'plainPrompt') trigger.id = 'generatePlainVariant';
      $(id + 'Block')
        .querySelector('.blockHead')
        .append(trigger);
    }
    for (const id of ['plainNeg', 'labNeg', 'negative', 'vidNegative']) {
      const field = $(id),
        trigger = promptButton('Сгенерировать негативный промпт', 'sparkles', () => open(field, true));
      trigger.className = 'improvePrompt';
      trigger.dataset.negative = id;
      trigger.setAttribute('aria-haspopup', 'dialog');
      if (field.closest('.promptBlock'))
        field.closest('.promptBlock').querySelector('.blockHead').append(trigger);
      else if (id === 'negative') field.closest('.editor').querySelector('.tools').prepend(trigger);
      else $('vidNegativePanel').querySelector('.vidTitle .row').prepend(trigger);
    }
    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('[data-improve=scene]');
      if (trigger) open(trigger.closest('.sceneText').querySelector('.positive'));
      const generate = e.target.closest('[data-negative=scene]');
      if (generate) {
        e.preventDefault();
        const details = generate.closest('details');
        details.open = true;
        open(details.querySelector('.exclude'), true);
      }
    });
  })();

  return { promptDrafts };
}
