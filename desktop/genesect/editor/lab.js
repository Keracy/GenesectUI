import { $ } from './dom.js';
export function mountLab(ui) {
  const {
    maxWeight,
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
  } = ui;
  // LoRA comparison. Each row is a set. A series of weights expands into separate frames.
  let labOriginal = null,
    labUnlocked = null;
  function setLabStage(only) {
    const fields = ['labW', 'labH', 'labSteps', 'labSeed', 'labMode'];
    if (only && !labUnlocked) labUnlocked = fields.map((id) => $(id).value);
    if (!only && labUnlocked) {
      fields.forEach((id, i) => ($(id).value = labUnlocked[i]));
      labUnlocked = null;
    }
    $('labOnly').checked = only;
    $('labStart').formNoValidate = only && !labOriginal;
    $('labPanel').classList.toggle('hiresOnly', only);
    $('labParams').classList.toggle('hiresOnly', only);
    for (const id of fields.slice(0, 4)) $(id).readOnly = only;
    if (only) {
      $('labMode').value = 'upscale';
      if (labOriginal) {
        for (const [id, key] of [
          ['labW', 'w'],
          ['labH', 'h'],
          ['labSteps', 'steps'],
          ['labSeed', 'seed'],
        ])
          $(id).value = labOriginal[key] ?? '';
      }
      if (!$('labRefine').value) $('labRefine').value = '15';
    }
    $('labCnHelp').hidden = !only;
    $('labPick').textContent =
      only && labOriginal ? 'Другой исходник из галереи' : 'Выбрать исходник из галереи';
    $('labPromptTitle').textContent = only ? 'Промпт Upscale' : 'Общий промпт';
    $('labVariantsTitle').textContent = only ? 'Варианты LoRA для Upscale' : 'Варианты LoRA';
    $('labReferenceText').textContent = only
      ? 'Добавить контрольный Upscale без LoRA'
      : 'Добавить контрольный кадр без LoRA первого прохода';
    $('labStart').textContent = only
      ? labOriginal
        ? 'Запустить тест Upscale'
        : 'Выбрать исходник'
      : 'Запустить тест';

    $('labNotice').hidden = only;
    $('labImport').hidden = only;
    if (only && labOriginal) unfold($('labHigh'));
    $('labError').textContent = '';
    updateLabMode();
    labSummary();
  }
  $('labOnly').onchange = () => {
    setLabStage($('labOnly').checked);
    if ($('labOnly').checked && !labOriginal) pickLabSource();
  };
  function updateLabMode() {
    const only = $('labOnly').checked,
      mode = $('labMode').value;
    $('labHigh').disabled = $('labHigh').hidden = mode === 'base';
    $('labExtra').hidden = only || mode !== 'upscale';
    $('labDenoise').min = mode === 'upscale' ? '0.01' : '0';
    describeSize($('labW').valueAsNumber, $('labH').valueAsNumber, $('labDims'), 'lab');
  }
  function labSummary() {
    const rows = Array.from($('labRows').children);
    let total = 0,
      hasReference = false;
    rows.forEach((row, i) => {
      const name = 'Вариант ' + (i + 1);
      row.querySelector('summary b').textContent = name;
      row.querySelector('select').setAttribute('aria-label', name + ' — доступные LoRA');
      row.querySelector('.labRemove').disabled = rows.length === 1;
      const entries = readLoras(row);
      const weights = entries.map((l) => weightList(l.weight)),
        size = Math.max(0, ...weights.map((w) => w.length));
      total += size;
      for (let k = 0; k < size && !hasReference; k++)
        hasReference = weights.every((w) => Number((w[k] ?? w[0] ?? 'bad').replace(',', '.')) === 0);
      row.querySelector('summary span').textContent = entries.length
        ? ' · ' + entries.map((l) => l.id + ' × ' + l.weight).join(' · ')
        : '';
    });
    if ($('labReference').checked && !hasReference) total++;
    $('labSummary').dataset.total = total;
    $('labSummary').textContent =
      $('labOnly').checked && !labOriginal
        ? 'Выберите кадр из галереи'
        : 'Кадров в тесте · ' + total + '   /   Seed · ' + ($('labSeed').value || 'случайный');
  }
  function addVariant(entries = []) {
    const row = document.createElement('div');
    row.className = 'labVariant';
    row.innerHTML =
      '<details class="loraPanel" open><summary><b></b><span></span></summary></details><div class="labActions"><button type="button" class="link labCopy">Дублировать</button><button type="button" class="link danger labRemove">Удалить вариант</button></div>';
    $('labRows').append(row);
    initLoras(row, entries);
    row.querySelector('.labCopy').onclick = () => {
      const copy = addVariant(readLoras(row));
      row.after(copy);
      labSummary();
      (copy.querySelector('.loraWeight') || copy.querySelector('summary')).focus();
    };
    row.querySelector('.labRemove').onclick = () => {
      row.remove();
      labSummary();
    };
    labSummary();
    return row;
  }
  function weightList(value) {
    return value
      .trim()
      .split(/[\s;]+/)
      .filter(Boolean);
  }
  function comparisonVariants() {
    const variants = [];
    for (const [i, row] of Array.from($('labRows').children).entries()) {
      const entries = readLoras(row),
        weights = entries.map((e) => weightList(e.weight));
      function fail(why) {
        unfold(row);
        row.querySelector('details').open = true;
        row.scrollIntoView({ block: 'nearest' });
        throw new Error('Вариант ' + (i + 1) + '. ' + why);
      }
      if (!entries.length) fail('Выберите и добавьте LoRA.');
      const size = Math.max(...weights.map((w) => w.length));
      if (!size || weights.some((w) => w.length !== 1 && w.length !== size))
        fail('Укажите один вес или одинаковое число весов у каждой LoRA.');
      if (
        weights.some((w) =>
          w.some((v) => !/^(\d+([.,]\d*)?|[.,]\d+)$/.test(v) || Number(v.replace(',', '.')) > maxWeight)
        )
      )
        fail('Вес должен быть от 0 до ' + maxWeight + '. Разделяйте веса пробелами.');
      if (size + variants.length > 1000) fail('Сократите тест до 1000 кадров.');
      for (let k = 0; k < size; k++) {
        variants.push(entries.map((entry, j) => ({ ...entry, weight: weights[j][k] ?? weights[j][0] })));
      }
    }
    if (
      $('labReference').checked &&
      !variants.some((v) => v.every((l) => Number(l.weight.replace(',', '.')) === 0))
    )
      variants.unshift([]);
    if (variants.length < 2)
      throw new Error('Для сравнения добавьте второй вес, вариант или контрольный кадр.');
    return variants;
  }
  $('labAdd').onclick = () => {
    unfold($('labOptions'));
    addVariant().querySelector('summary').focus();
  };
  $('labRoll').onclick = () => {
    $('labSeed').value = crypto.getRandomValues(new Uint32Array(1))[0];
    labSummary();
  };
  $('labForm').addEventListener('input', (e) => {
    $('labError').textContent = '';
    if (['labMode', 'labW', 'labH', 'labScale'].includes(e.target.id)) updateLabMode();
    labSummary();
  });
  $('labMode').onchange = updateLabMode;
  function fillLab(recipe, picture, only = false) {
    labUnlocked = null;
    labOriginal = recipe.lab_source
      ? { ...recipe.lab_source, w: recipe.w, h: recipe.h, steps: recipe.steps, seed: recipe.seed }
      : null;
    sourceFrames.lab = picture
      ? { file: (labOriginal || picture).file, series: (labOriginal || picture).series }
      : null;
    $('labReplace').checked = !!recipe.replace_loras;
    const form = $('labForm');
    for (const name of ['prompt', 'negative', ...recipeSettings]) {
      const field = form.elements.namedItem(name);
      restoreField(field, recipe[name] ?? (name === 'mode' ? 'base' : (field.defaultValue ?? '')));
    }
    cnReset(recipe.controls, true);
    initLoras(labHiresLoras, recipe.hires_loras || []);
    labHiresLoras.querySelector('details').open = !!recipe.hires_loras?.length;
    $('labOverrideBox').open = !!recipe.refine_prompt;
    if (only && recipe.lab_prompt != null) $('labPrompt').value = recipe.lab_prompt;
    ui.promptTags.refresh('labPrompt', 'labNeg', 'labOverride');
    const rows = Array.from($('labRows').children);
    const adapters = (only ? (recipe.lab_prompt != null ? recipe.hires_loras : []) : recipe.loras) || [];
    if (adapters.length) {
      const key = (entries) =>
        JSON.stringify(
          entries.map((l) => [
            l.id,
            weightList(String(l.weight)).map((w) => Number(w.replace(',', '.'))),
            l.trigger || '',
          ])
        );
      const wanted = key(adapters);
      let row = rows.find((r) => {
        const entries = readLoras(r);
        if (key(entries) === wanted) return true;
        if (!only || entries.length !== adapters.length) return false;
        // An individual Upscale result can already be present in a row of several weights.
        const weights = entries.map((l) => weightList(l.weight));
        const n = Math.max(...weights.map((w) => w.length));
        if (n < 2 || n > 1000 || weights.some((w) => w.length !== 1 && w.length !== n)) return false;
        for (let i = 0; i < n; i++) {
          if (key(entries.map((l, j) => ({ ...l, weight: weights[j][i] ?? weights[j][0] }))) === wanted)
            return true;
        }
        return false;
      });
      if (!row) {
        row = rows.find((r) => !readLoras(r).length);
        if (row) initLoras(row, adapters);
        else row = addVariant(adapters);
      }
      $('labRows').prepend(row);
      row.querySelector('details').open = true;
    } else if (!rows.length) addVariant();
    if (!adapters.length || picture) $('labReference').checked = true;
    $('labRef').hidden = $('labThumb').hidden = !picture || (only && !labOriginal);
    if (picture) {
      const ref = labOriginal || picture;
      $('labThumb').src = pictureUrl(ref);
      $('labSource').textContent =
        frameDate(ref) +
        ' · Seed ' +
        recipe.seed +
        (labOriginal
          ? ' · ' + recipe.w + ' × ' + recipe.h + '\nПервый проход · ' + loraCaption(recipe.loras || [])
          : '');
    } else $('labThumb').removeAttribute('src');
    const notice = adapters.length
      ? 'LoRA первого прохода перенесены в вариант 1.'
      : 'Для первого прохода включён контрольный кадр без LoRA.';
    const locked = picture && recipe.backend === 'comfy' && $('checkpoint').disabled;
    $('labNotice').textContent = [
      notice,
      recipe.warning,
      locked
        ? 'Во время генерации общие настройки ComfyUI не меняются. Проверьте их перед стартом.'
        : picture && recipe.backend === 'comfy'
          ? 'Модель, сэмплер и шедулер установлены для всех вкладок.'
          : '',
    ]
      .filter(Boolean)
      .join(' ');
    $('labError').textContent = '';
    unfold($('labPrompt'));
    unfold($('labOptions'));
    setLabStage(only);
  }
  function importManualToLab() {
    try {
      const recipe = manualFields();
      if (!recipe.prompt.trim()) throw Error('Сначала заполните промпт в обычной генерации.');
      if (recipe.prompt.length > $('labPrompt').maxLength)
        throw Error('Сократите общий промпт до 16 000 знаков.');
      recipe.loras = readLoras(plainLoras);
      if (recipe.mode === 'upscale') {
        recipe.hires_loras = readLoras(plainHiresLoras);
        recipe.replace_loras = $('plainReplace').checked;
      }
      if (!$('cnEnabled').disabled && $('cnEnabled').checked)
        recipe.controls = cnCards()
          .map((c) => c.values())
          .filter(Boolean);
      fillLab(recipe);
      switchMode(2);
      $('labPrompt').focus({ preventScroll: true });
    } catch (e) {
      if ($('manualPanel').hidden) {
        unfold($('labPrompt'));
        $('labNotice').textContent = e.message;
      } else $('plainError').textContent = e.message;
    }
  }
  $('labImport').onclick = importManualToLab;
  $('labForm').onsubmit = async (e) => {
    e.preventDefault();
    if (ui.manualSending || $('labStart').disabled) return;
    $('labError').textContent = '';
    ui.manualSending = true;
    projectControls();
    $('labStart').disabled = $('plainStart').disabled = true;
    try {
      const only = $('labOnly').checked;
      if (only && !labOriginal) {
        await pickLabSource();
        return;
      }
      const variants = comparisonVariants();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      if (only) {
        data.mode = 'hires_only';
        data.lab_source = { series: labOriginal.series, file: labOriginal.file };
      } else if (data.mode === 'upscale') {
        data.hires_loras = readLoras(labHiresLoras);
        data.replace_loras = $('labReplace').checked;
      }
      if (!$('labCnEnabled').disabled && $('labCnEnabled').checked)
        data.controls = cnCards(null, true)
          .filter((c) => !only || c.querySelector('.cnHires').checked)
          .map((c) => c.values())
          .filter(Boolean);
      const result = await call('lab/start', { ...data, variants, ...connection() });
      $('labSeed').value = result.accepted.seed;
      labSummary();
      applyTask(result);
      showTask();
      if (!$('labOutput').hidden) unfold($('labOutput'));
    } catch (error) {
      unfold($('launchBlock'));
      $('labError').textContent = error.message;
    } finally {
      ui.manualSending = false;
      projectControls();
      $('plainStart').disabled = $('labStart').disabled = false;
      syncShell();
    }
  };
  $('labStop').onclick = async () => {
    try {
      applyTask(
        await call(ui.taskMeta.kind === 'manual' ? 'manual/stop' : 'lab/stop', { series: ui.taskMeta.series })
      );
    } catch (e) {
      $('fail').textContent = e.message;
    }
  };
  function resultCard(series, frame, i, large) {
    const picture = { series, file: frame.file };
    const tile = document.createElement('article');
    const caption = document.createElement('strong');
    caption.textContent = i + 1 + ' · ' + loraCaption(frame.loras);
    const open = document.createElement('button');
    open.className = 'labImage';
    open.type = 'button';
    const image = new Image();
    image.loading = 'lazy';
    image.alt = caption.textContent;
    image.onerror = () => {
      open.textContent = 'Кадр больше недоступен';
      open.disabled = true;
    };
    image.src = pictureUrl(picture);
    open.append(image);
    open.onclick = () =>
      large ? setLabColumns($('labColumns').value === '1' ? '2' : '1', i) : openComparison(i);
    const repeat = document.createElement('button');
    repeat.type = 'button';
    repeat.className = 'link';
    repeat.textContent = 'В обычную генерацию';
    repeat.onclick = () => {
      $('labDialog').close();
      loadRecipe(picture);
    };
    const test = document.createElement('button');
    test.type = 'button';
    test.className = 'link';
    test.textContent = 'В тест LoRA';
    test.onclick = () => {
      if ($('labDialog').open) $('labDialog').close();
      loadRecipe(picture, true);
    };
    const actions = document.createElement('div');
    actions.className = 'labActions';
    actions.append(repeat, test);
    tile.append(caption, open, actions);
    return tile;
  }
  function updateComparison(meta) {
    const grid = $('labGrid');
    if (grid.dataset.series !== meta.series) {
      grid.dataset.series = meta.series;
      grid.replaceChildren();
      $('labLarge').replaceChildren();
    }
    $('labOutput').hidden = false;
    $('labCaption').textContent =
      (meta.hires_only ? 'Только Upscale · Seed ' : 'Seed ') +
      meta.seed +
      ' · ' +
      meta.size.replace('x', ' × ') +
      ' · Готово ' +
      meta.done +
      ' из ' +
      meta.total;
    if ($('labDialog').open) $('labFullTitle').textContent = $('labCaption').textContent;
    $('labFull').disabled = !meta.done;
    $('labJump').hidden = !meta.done;
    for (let i = grid.children.length; i < meta.frames.length; i++) {
      grid.append(resultCard(meta.series, meta.frames[i], i, false));
      $('labLarge').append(resultCard(meta.series, meta.frames[i], i, true));
    }
  }
  function setLabColumns(n, index = 0) {
    $('labColumns').value = n;
    parent.remember('labColumns', n);
    $('labLarge').style.setProperty('--columns', n);
    $('labLarge').classList.toggle('zoomed', n === '1');
    $('labLarge').children[index]?.scrollIntoView({ block: 'start' });
  }
  function openComparison(i = 0) {
    $('labFullTitle').textContent = $('labCaption').textContent;
    $('labDialog').showModal();
    setLabColumns($('labColumns').value, i);
  }
  $('labJump').onclick = () => {
    unfold($('labOutput'));
    $('labOutput').scrollIntoView({ block: 'start' });
  };
  $('labFull').onclick = () => openComparison();
  $('labColumns').onchange = () => setLabColumns($('labColumns').value);
  $('labClose').onclick = () => $('labDialog').close();

  return {
    labSummary,
    updateLabMode,
    updateComparison,
    addVariant,
    fillLab,
    setLabStage,
    snapshot: () => ({ labOriginal, labUnlocked }),
    restore(draft) {
      labOriginal = draft.labOriginal;
      labUnlocked = draft.labUnlocked;
    },
  };
}
