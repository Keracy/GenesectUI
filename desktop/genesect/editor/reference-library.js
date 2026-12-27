import { $ } from './dom.js';
import { prepareReference } from './references.js';

export function mountReferenceLibrary(ui, reload) {
  const panel = $('libraryPanel'),
    dialog = $('referenceDialog'),
    form = $('referenceForm'),
    file = $('referenceFile'),
    name = $('referenceName'),
    prompt = $('referencePrompt'),
    copy = $('referenceCopy'),
    image = $('referenceImage'),
    pick = $('referencePick'),
    replace = $('referenceReplace'),
    zoom = $('referenceZoom'),
    apply = $('referenceApply'),
    save = $('referenceSave'),
    fields = form.querySelector('.referenceFields'),
    error = $('referenceError'),
    progress = $('referenceProgress');
  const kind = 'references';
  const copyLabel = copy.textContent;
  const strip = $('referenceStrip'),
    batch = $('referenceBatch'),
    add = $('referenceAdd'),
    remove = $('referenceRemove');
  let drafts = [],
    current,
    initial,
    loading,
    copyTimer;

  function createDraft(item = {}) {
    const { id, source, description, notes } = item;
    return {
      id,
      name: item.name || '',
      source,
      description,
      notes,
      recipe: { prompt: item.recipe?.prompt || '' },
    };
  }
  dialog.hasDraft = () => drafts.length > 1 || JSON.stringify(current) !== initial;
  function updateActions() {
    apply.textContent = dialog.hasDraft() ? 'Сохранить и открыть в генерации' : 'Открыть в генерации';
  }
  function selectCard(card) {
    current = card;
    name.value = card.name;
    prompt.value = card.recipe.prompt;
    const { source } = card;
    pick.hidden = !!source;
    zoom.hidden = $('referenceImageActions').hidden = !source;
    clearTimeout(copyTimer);
    copy.textContent = copyLabel;
    if (source) image.src = ui.cnUrl(source);
    else image.removeAttribute('src');
    if (!batch.hidden) {
      const index = drafts.indexOf(card);
      const selected = strip.children[index];
      for (const thumb of strip.children) {
        thumb.setAttribute('aria-pressed', String(thumb === selected));
        thumb.tabIndex = thumb === selected ? 0 : -1;
      }
      selected.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      $('referenceHeading').textContent = 'Референс ' + (index + 1) + ' из ' + drafts.length;
    }
    updateActions();
  }
  function renderBatch(card) {
    batch.hidden = drafts.length < 2;
    strip.replaceChildren();
    $('referenceHeading').textContent = card.id ? 'Референс' : 'Новый референс';
    save.textContent = batch.hidden ? 'Сохранить' : 'Сохранить все · ' + drafts.length;
    if (!batch.hidden) {
      drafts.forEach((item, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', 'Референс ' + (index + 1));
        const thumb = new Image();
        thumb.alt = '';
        thumb.loading = 'lazy';
        thumb.src = '/thumb' + ui.cnUrl(item.source);
        button.append(thumb);
        button.onclick = () => selectCard(item);
        strip.append(button);
      });
    }
    selectCard(card);
  }
  strip.onkeydown = (event) => {
    const index = drafts.indexOf(current);
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: drafts.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (drafts[next]) {
      selectCard(drafts[next]);
      strip.children[next].focus();
    }
  };
  image.onerror = () => {
    if (current?.source && dialog.open) error.textContent = 'Изображение недоступно. Выберите другой файл.';
  };
  function setLoading(value) {
    loading = fields.inert = batch.inert = value;
    for (const button of [copy, save, apply, replace, add, pick, $('referenceDelete')])
      button.disabled = value;
    progress.textContent = value ? 'Загрузка изображения…' : '';
  }
  function open(item = {}) {
    drafts = [createDraft(item)];
    initial = JSON.stringify(drafts[0]);
    error.textContent = '';
    $('referenceDelete').hidden = apply.hidden = !item.id;
    add.hidden = !!item.id || !panel.open;
    file.multiple = !add.hidden;
    save.classList.toggle('primary', !item.id);
    renderBatch(drafts[0]);
    setLoading(false);
    dialog.showModal();
    form.querySelector('.referenceBody').scrollTop = 0;
  }
  async function upload(files, replacing = false) {
    if (!files.length || loading || form.inert) return;
    if (replacing || current.id || !panel.open) {
      if (files.length > 1) {
        error.textContent = 'Для замены выберите одно изображение.';
        return;
      }
      replacing = true;
    }
    error.textContent = '';
    setLoading(true);
    const target = current;
    const known = new Set(drafts.map((item) => item.source));
    const failed = [];
    let skipped = 0,
      first;
    try {
      // Decode one file at a time so a large selection never holds all the originals in memory.
      for (const [index, body] of files.entries()) {
        if (files.length > 1) progress.textContent = 'Загрузка · ' + (index + 1) + ' из ' + files.length;
        try {
          const source = await prepareReference(ui.token, body);
          if (current !== target || !dialog.open) return;
          if (known.has(source) && !(replacing && target.source === source)) {
            skipped++;
            continue;
          }
          known.add(source);
          if (replacing || !target.source) {
            target.source = source;
            first = target;
          } else {
            const item = createDraft({ source });
            drafts.push(item);
            first ||= item;
          }
        } catch (e) {
          if (current !== target || !dialog.open) return;
          failed.push(body.name + ' · ' + e.message);
        }
      }
      const warnings = [];
      if (failed.length) warnings.push('Не загружено · ' + failed.length + '. ' + failed[0]);
      if (skipped) warnings.push('Пропущено повторов · ' + skipped);
      error.textContent = warnings.join(' ');
    } finally {
      if (current === target && dialog.open) {
        setLoading(false);
        if (first) renderBatch(first);
      }
    }
  }
  async function fromGallery({ series, file }) {
    open();
    const draft = current;
    const frame = { series, file };
    setLoading(true);
    try {
      const [key, recipe] = await Promise.all([
        fetch(ui.pictureUrl(frame)).then(async (response) => {
          if (!response.ok) throw Error('Не удалось открыть кадр из галереи.');
          return prepareReference(ui.token, await response.blob());
        }),
        ui.call('picture/recipe', frame).catch(() => null),
      ]);
      if (current !== draft || !dialog.open) return;
      if (recipe) {
        draft.recipe.prompt = recipe.prompt || '';
      } else {
        error.textContent = 'Промпт кадра недоступен. Его можно ввести вручную.';
      }
      draft.source = key;
      initial = JSON.stringify(draft);
      selectCard(draft);
    } catch (e) {
      if (current === draft) error.textContent = e.message;
    } finally {
      if (current === draft) {
        setLoading(false);
        if (dialog.open) name.focus();
      }
    }
  }
  pick.onclick = add.onclick = () => {
    file.multiple = !add.hidden;
    file.click();
  };
  replace.onclick = () => {
    file.multiple = false;
    file.click();
  };
  remove.onclick = () => {
    const index = drafts.indexOf(current);
    drafts.splice(index, 1);
    renderBatch(drafts[Math.min(index, drafts.length - 1)]);
    if (batch.hidden) add.focus();
  };
  copy.onclick = async () => {
    const draft = current,
      key = current.source;
    error.textContent = '';
    clearTimeout(copyTimer);
    copy.textContent = copyLabel;
    try {
      // The control endpoint serves the full PNG, independently of the preview size.
      const png = fetch(ui.cnUrl(key)).then((response) => {
        if (!response.ok) throw Error();
        return response.blob();
      });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      if (current !== draft || current.source !== key) return;
      copy.textContent = 'Скопировано';
      copyTimer = setTimeout(() => (copy.textContent = copyLabel), 2000);
    } catch {
      if (current === draft && current.source === key)
        error.textContent = 'Не удалось скопировать картинку. Проверьте доступ к буферу обмена.';
    }
  };
  file.onchange = () => {
    upload([...file.files], !file.multiple);
    file.value = '';
  };
  zoom.onclick = () => {
    image.alt = name.value.trim() || 'Референс';
    ui.cnView(image);
  };
  for (const target of [panel, dialog]) {
    const available = () => target === dialog || (panel.dataset.kind === kind && !dialog.open);
    target.addEventListener('dragover', (e) => {
      if (available() && e.dataTransfer.types.includes('Files')) e.preventDefault();
    });
    for (const event of ['drop', 'paste']) {
      target.addEventListener(event, (e) => {
        if (!available()) return;
        const files = [...(e.clipboardData || e.dataTransfer).files];
        if (!files.length) return;
        e.preventDefault();
        e.stopPropagation();
        if (!dialog.open) open();
        upload(files);
      });
    }
  }
  form.oninput = () => {
    current.name = name.value;
    current.recipe.prompt = prompt.value;
    updateActions();
  };
  async function cancel() {
    if (form.inert) return;
    if (
      !dialog.hasDraft() ||
      (await ui.host.ask(
        'Закрыть референс?',
        'Несохранённые изменения будут потеряны.',
        'Закрыть без сохранения'
      ))
    )
      dialog.close();
  }
  $('referenceClose').onclick = cancel;
  dialog.oncancel = (e) => {
    e.preventDefault();
    cancel();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    current = null;
    drafts = [];
    strip.replaceChildren();
    image.removeAttribute('src');
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (loading || form.inert) return;
    if (!current.source) {
      error.textContent = 'Добавьте изображение.';
      pick.focus();
      return;
    }
    const use = e.submitter === apply;
    form.inert = true;
    error.textContent = '';
    let saved = 0;
    try {
      const { id } = current;
      let item = current;
      if (!id || dialog.hasDraft()) {
        for (const card of drafts) {
          if (drafts.length > 1)
            progress.textContent = 'Сохранение · ' + (saved + 1) + ' из ' + drafts.length;
          item = await ui.call(id ? 'cards/update' : 'cards/save', { kind, id, card });
          saved++;
        }
      }
      dialog.close();
      if (use) {
        panel.close();
        ui.openReferenceTab(item);
      } else if (panel.open) {
        reload(!id);
        if (saved > 1) ui.host.notify('Сохранено референсов · ' + saved);
      } else if ($('detail').open) ui.frameMessage('Референс сохранён в библиотеке.');
      else ui.host.notify('Референс сохранён в библиотеке.');
    } catch (e) {
      if (saved) {
        drafts.splice(0, saved);
        renderBatch(drafts[0]);
        reload(true);
      }
      error.textContent = (saved ? 'Уже сохранено · ' + saved + '. ' : '') + e.message;
    } finally {
      progress.textContent = '';
      form.inert = false;
    }
  };
  $('referenceDelete').onclick = async () => {
    if (
      !(await ui.host.ask(
        'Удалить референс?',
        (current.name.trim() ? '«' + current.name.trim() + '»' : 'Референс') +
          ' исчезнет из библиотеки. Исходный файл сохранится.',
        'Удалить',
        'trash'
      ))
    )
      return;
    form.inert = true;
    try {
      await ui.call('cards/delete', { kind, id: current.id });
      dialog.close();
      reload();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      form.inert = false;
    }
  };
  return { open, fromGallery };
}
