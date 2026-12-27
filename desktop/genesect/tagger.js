import { $ } from './editor/dom.js';
export function mountTagger(ui) {
  const { cardDeck, editLibraryScene, pixelSide, syncShell } = ui;
  // The tagger keeps its own selection. Each transfer starts with a copy.
  (() => {
    const page = $('taggerPage'),
      drop = $('tagDrop'),
      input = $('tagFile'),
      preview = $('tagImage');
    const groups = $('tagGroups'),
      status = $('tagStatus'),
      models = $('tagModels'),
      clear = $('tagClear'),
      create = $('tagCreate'),
      retry = $('tagRetry');
    const emptyStatus = status.textContent,
      emptyModels = models.textContent;
    const categories = [
      ['general', 'Общие'],
      ['artists', 'Похожие художники · Kaloscope'],
      ['character', 'Персонажи'],
      ['copyright', 'Произведения'],
      ['style', 'Стили · PixAI'],
      ['meta', 'Метаданные'],
      ['rating', 'Рейтинг'],
    ];
    let current = null,
      url = '',
      request = null;
    const controls = [$('tagChoose'), $('tagGallery'), drop, retry];
    function selected() {
      const tags = [...groups.querySelectorAll('.tagChip[aria-pressed=true]')];
      return [...new Set(tags.map((button) => button.dataset.value))];
    }
    function update() {
      const count = selected().length;
      $('tagCount').textContent = count
        ? 'Выбрано тегов · ' + count
        : groups.childElementCount
          ? 'Выберите теги'
          : '';
      create.disabled = $('tagGenerate').disabled = !count || !!request;
    }
    function updateGroup(group) {
      const all = group.querySelector('.tagGroupHead button');
      all.textContent = group.querySelector('.tagChip[aria-pressed=false]') ? 'Выбрать все' : 'Снять все';
      all.setAttribute('aria-label', all.textContent + ' · ' + group.querySelector('strong').textContent);
    }
    function renderGroup(kind, title, entries) {
      const group = document.createElement('div'),
        heading = document.createElement('div'),
        list = document.createElement('div');
      group.className = 'tagGroup';
      group.dataset.kind = kind;
      heading.className = 'tagGroupHead';
      list.className = 'tagList';
      const caption = document.createElement('strong'),
        all = document.createElement('button');
      caption.textContent = title;
      all.type = 'button';
      heading.append(caption, all);
      group.append(heading, list);
      const refresh = () => {
        updateGroup(group);
        update();
      };
      all.onclick = () => {
        const enable = !!list.querySelector('[aria-pressed=false]');
        for (const chip of list.children) chip.setAttribute('aria-pressed', String(enable));
        refresh();
      };
      for (const [tag, score] of entries) {
        const chip = document.createElement('button'),
          value = document.createElement('span');
        chip.type = 'button';
        chip.className = 'tagChip';
        chip.dataset.value = tag.replaceAll('_', ' ').replace(/[()]/g, '\\$&');
        chip.setAttribute('aria-pressed', String(kind === 'general'));
        value.textContent =
          (score < 0.001 ? '<0,1' : (score * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 })) +
          '%';
        chip.append(tag.replaceAll('_', ' '), value);
        chip.onclick = () => {
          chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
          refresh();
        };
        list.append(chip);
      }
      groups.append(group);
      refresh();
    }
    function message(text, error = false) {
      status.hidden = !text;
      status.textContent = text;
      status.classList.toggle('problem', error);
    }
    function setRequest(controller) {
      request = controller;
      controls.forEach((b) => (b.disabled = !!request));
      status.classList.toggle('loading', !!request);
      clear.hidden = !current && !request;
      update();
    }
    function resetImage() {
      if (url) URL.revokeObjectURL(url);
      url = '';
      current = null;
      preview.removeAttribute('src');
      preview.hidden = true;
      $('tagEmpty').hidden = false;
      $('tagDimensions').textContent = '';
      models.textContent = emptyModels;
      groups.replaceChildren();
      retry.hidden = true;
      $('tagResults').scrollTop = 0;
    }
    clear.onclick = () => {
      request?.abort();
      resetImage();
      choices.replaceChildren();
      form.reset();
      message(emptyStatus);
      setRequest(null);
      drop.focus({ preventScroll: true });
    };
    async function analyze(file) {
      if (!file || request) return;
      const controller = new AbortController();
      const { signal } = controller;
      setRequest(controller);
      try {
        if (typeof file === 'string') {
          message('Открываю изображение из галереи…');
          const image = await fetch(file, { signal });
          if (!image.ok) throw Error('Не удалось открыть изображение из галереи.');
          file = await image.blob();
          if (signal.aborted) return;
        }
        if (!file.size || file.size > 32 * 1024 * 1024 || !/^image\/(jpeg|png|webp|bmp)$/i.test(file.type)) {
          message('Выберите PNG, JPEG, WebP или BMP до 32 МБ.', true);
          return;
        }
        resetImage();
        current = file;
        url = URL.createObjectURL(file);
        preview.src = url;
        message('Распознаю теги и стили…');
        update();
        try {
          await preview.decode();
        } catch {
          throw Error('Не удалось прочитать изображение.');
        }
        if (signal.aborted) return;
        preview.hidden = false;
        $('tagEmpty').hidden = true;
        $('tagDimensions').textContent = preview.naturalWidth + ' × ' + preview.naturalHeight;
        const response = await fetch('/tagger', {
          method: 'POST',
          headers: { 'X-Session': ui.token },
          body: file,
          signal,
        });
        const result = await response.json();
        if (signal.aborted) return;
        if (!response.ok) throw Error(result.message);
        if (result.models) models.textContent = result.models.join(' · ');
        for (const [kind, title] of categories) {
          if (result.groups[kind]?.length) renderGroup(kind, title, result.groups[kind]);
        }
        retry.hidden = !result.errors.length;
        message(
          result.errors.join(' ') || (groups.childElementCount ? '' : 'Совпадений нет.'),
          !!result.errors.length
        );
      } catch (error) {
        if (signal.aborted) return;
        message(error.message, true);
        retry.hidden = current !== file;
      } finally {
        if (!signal.aborted) setRequest(null);
      }
    }
    $('tagClose').onclick = () => page.close();
    $('tagChoose').onclick = drop.onclick = () => input.click();
    $('tagGallery').onclick = () => cardDeck.pickCover(analyze, 'Изображение для теггера');
    input.onchange = () => {
      const file = input.files[0];
      input.value = '';
      analyze(file);
    };
    retry.onclick = () => analyze(current);
    page.ondragover = (e) => {
      e.preventDefault();
      if (!request) drop.classList.add('over');
    };
    page.ondragleave = (e) => {
      if (!page.contains(e.relatedTarget)) drop.classList.remove('over');
    };
    page.ondrop = (e) => {
      e.preventDefault();
      drop.classList.remove('over');
      analyze(e.dataTransfer.files[0]);
    };
    page.onpaste = (e) => {
      const file = Array.from(e.clipboardData.files).find((file) => file.type.startsWith('image/'));
      if (file) {
        e.preventDefault();
        e.stopPropagation();
        analyze(file);
      }
    };
    create.onclick = () => {
      const tags = selected();
      if (request || !tags.length) return;
      const count = tags.reduce(
        (n, tag) => n + Number(tag.match(/^([1-9])(?:girls?|boys?|others?)$/)?.[1] || 0),
        0
      );
      const name = (current.name || '').replace(/\.[^.]+$/, '').slice(0, 100);
      editLibraryScene({ name, prompt: tags.join(', '), count: Math.max(1, Math.min(3, count)) });
    };

    const dialog = $('tagGeneration'),
      form = $('tagGenerationForm'),
      choices = $('tagChoices');
    const positive = $('tagPositive'),
      negative = $('tagNegative'),
      destinations = $('tagDestination');
    const terms = (field) =>
      new Set(
        field.value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    let target = positive,
      size;
    function syncChoices() {
      ui.promptTags.refresh('tagPositive', 'tagNegative');
      const active = terms(target);
      for (const chip of choices.querySelectorAll('.tagChip')) {
        chip.setAttribute('aria-pressed', String(active.has(chip.dataset.value)));
      }
      for (const group of choices.children) updateGroup(group);
      const tooLong = [positive, negative].some((field) => field.value.length > field.maxLength);
      $('tagGenerationError').textContent = tooLong ? 'Сократите каждый промпт до 16 000 символов.' : '';
      $('tagOpenTab').disabled = tooLong || !positive.value.trim();
    }
    function selectTarget(field) {
      target = field;
      for (const button of destinations.children) {
        button.setAttribute('aria-pressed', String(button.getAttribute('aria-controls') === field.id));
      }
      syncChoices();
    }
    for (const field of [positive, negative]) {
      field.onfocus = () => selectTarget(field);
      field.oninput = syncChoices;
    }
    for (const button of destinations.children)
      button.onclick = () => selectTarget($(button.getAttribute('aria-controls')));
    function removeTags(field, tags) {
      // Keep free-form text and line breaks intact as the user changes tag groups.
      const parts = field.value.split(',');
      const keep = parts.filter((s) => !tags.has(s.trim()));
      if (keep.length !== parts.length) field.value = keep.join(',').trim();
    }
    choices.onclick = (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      const chips = button.classList.contains('tagChip')
        ? [button]
        : [...button.closest('.tagGroup').querySelectorAll('.tagChip')];
      const tags = new Set(chips.map((chip) => chip.dataset.value)),
        active = terms(target);
      const add = [...tags].filter((tag) => !active.has(tag));
      if (add.length) {
        removeTags(target === positive ? negative : positive, tags);
        const prefix = target.value.trimEnd();
        target.value = prefix + (prefix ? (prefix.endsWith(',') ? ' ' : ', ') : '') + add.join(', ');
      } else removeTags(target, tags);
      syncChoices();
    };
    $('tagGenerate').onclick = () => {
      const tags = selected();
      if (request || !tags.length) return;
      form.reset();
      positive.value = tags.join(', ');
      choices.replaceChildren(...Array.from(groups.children, (group) => group.cloneNode(true)));
      choices.scrollTop = 0;
      const w = preview.naturalWidth,
        h = preview.naturalHeight;
      const scale = Math.min(1, (ui.limits.upscale_limit || 2048) / Math.max(w, h));
      size = { w: pixelSide(w * scale), h: pixelSide(h * scale) };
      $('tagSizeLabel').textContent = size.w + ' × ' + size.h;
      selectTarget(positive);
      dialog.showModal();
    };
    $('tagCancel').onclick = $('tagGenerationClose').onclick = () => dialog.close();
    form.onsubmit = (e) => {
      e.preventDefault();
      if (!dialog.open || $('tagOpenTab').disabled) return;
      const draft = {
        prompt: positive.value.trim(),
        negative: negative.value.trim(),
        size: $('tagUseSize').checked ? size : null,
      };
      dialog.close();
      page.close();
      syncShell();
      ui.host.createGeneration({ fromTagger: draft });
    };
  })();
}
