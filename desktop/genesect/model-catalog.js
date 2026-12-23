import { $ } from './editor/dom.js';
export function mountModelCatalog(ui) {
  const { call, engineMsg, componentLabels, modelSize, saveEngine, refreshEngine, videoUI } = ui;
  // The server owns the transfer. Closing the hub only clears the unsaved key.
  const modelHub = (() => {
    const dialog = $('modelCatalog'),
      providers = $('mcProviders'),
      kind = $('mcKind'),
      query = $('mcQuery');
    const token = $('mcToken'),
      search = $('mcSearch'),
      matches = $('mcMatches'),
      list = $('mcList');
    const hint = $('mcHint'),
      file = $('mcFile'),
      version = $('mcVersion'),
      download = $('mcDownload');
    const loraMode = $('mcLoraMode');
    const kindNames = { lora: 'LoRA', checkpoint: 'Чекпоинт', upscaler: 'Апскейлер' };
    const videoTarget = () => selected?.kind === 'lora' && loraMode.value === 'video';
    const progress = $('mcProgress').querySelector('progress'),
      status = $('mcStatus'),
      cancel = $('mcCancel');
    const view = $('mcViewport'),
      more = $('mcMore'),
      loading = $('mcLoading'),
      details = $('mcDetails'),
      columns = $('mcColumns');
    const extraFilters = [$('mcPeriod'), $('mcBaseFilter'), $('mcFormat'), $('mcNsfw')];
    const controls = [$('mcSort'), ...extraFilters];
    const filterPanel = $('mcFilters'),
      filterToggle = $('mcFilterToggle'),
      preview = $('mcPreview');
    for (const node of dialog.querySelectorAll('[data-mc-icon]'))
      node.prepend(ui.host.icon(node.dataset.mcIcon));
    const compact = matchMedia('(max-width:860px)');
    const grip = $('mcGrip'),
      widen = $('mcWiden'),
      minWidth = Number(grip.getAttribute('aria-valuemin'));
    let panel = parent.readPref('hubPanel', {}),
      drag = null;
    function sizeDetails() {
      if (grip.hidden) return;
      const width = dialog.clientWidth,
        max = Math.min(width - 400, Math.floor(width * 0.65));
      const preferred = panel.expanded ? max : (panel.width ?? Math.min(420, Math.round(width * 0.3)));
      const value = Math.max(minWidth, Math.min(max, drag?.width ?? preferred));
      details.style.setProperty('--mc-width', value + 'px');
      grip.setAttribute('aria-valuenow', value);
      grip.setAttribute('aria-valuemax', max);
      grip.setAttribute('aria-valuetext', value + ' пикселей');
      const label = value === max ? 'Вернуть ширину панели' : 'Расширить панель';
      if (widen.title !== label) {
        widen.title = label;
        widen.setAttribute('aria-label', label);
        widen.replaceChildren(ui.host.icon(value === max ? 'right' : 'left'));
      }
    }
    function savePanel(next) {
      panel = next;
      parent.remember('hubPanel', panel);
      sizeDetails();
    }
    const panelWidth = () => Number(grip.getAttribute('aria-valuenow'));
    const panelMax = () => Number(grip.getAttribute('aria-valuemax'));
    widen.onclick = () =>
      savePanel(
        panelWidth() === panelMax()
          ? panel.width >= panelMax()
            ? {}
            : { width: panel.width }
          : { ...panel, expanded: true }
      );
    grip.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary || drag) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, x: e.clientX, start: panelWidth(), width: panelWidth() };
      grip.classList.add('moving');
    };
    grip.onpointermove = (e) => {
      if (drag?.id !== e.pointerId) return;
      drag.width = Math.round(drag.start + drag.x - e.clientX);
      sizeDetails();
    };
    function finishDrag(save) {
      if (!drag) return;
      const changed = drag.start !== panelWidth();
      drag = null;
      grip.classList.remove('moving');
      if (save && changed) savePanel({ width: panelWidth() });
      else sizeDetails();
    }
    grip.onpointerup =
      grip.onpointercancel =
      grip.onlostpointercapture =
        (e) => {
          if (drag?.id === e.pointerId) finishDrag(e.type === 'pointerup');
        };
    grip.ondblclick = () => savePanel({});
    grip.onkeydown = (e) => {
      if (drag || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      if (e.key === 'Home') return savePanel({});
      if (e.key === 'End') return savePanel({ ...panel, expanded: true });
      const step = (e.shiftKey ? 64 : 16) * (e.key === 'ArrowLeft' ? 1 : -1);
      savePanel({ width: Math.max(minWidth, Math.min(panelMax(), panelWidth() + step)) });
    };
    function syncDetails() {
      view.inert = compact.matches && !details.hidden;
      if (
        view.inert &&
        (view.contains(document.activeElement) ||
          document.activeElement === grip ||
          document.activeElement === widen)
      )
        $('mcBack').focus({ preventScroll: true });
      grip.hidden = widen.hidden = compact.matches || details.hidden;
      if (grip.hidden) finishDrag(false);
      else sizeDetails();
    }
    window.addEventListener('resize', syncDetails);
    let files = [],
      revision = 0,
      lastJob = '',
      timer = 0,
      pending = false,
      running = false,
      job = '',
      pollVersion = 0;
    let provider = 'civitai',
      keyRev = 0,
      credentials = null,
      access = 'public',
      selected = null,
      selection = 0;
    const outdated = 'Сервер хаба устарел. Полностью закройте Genesect и запустите снова.';
    let cursor = '',
      filters = null,
      busy = false,
      auto = true,
      activeCard = null,
      emptyPages = 0;
    const seen = new Set(),
      envMode = new Set();
    const api = (action, data = {}) => call('model-catalog/' + action, data);
    const auth = () => ({ provider, access, token: token.value.trim() });
    const size = (n) =>
      n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' ГБ' : (n / 1048576).toFixed(1) + ' МБ';
    function updateFilters() {
      const count = extraFilters.filter((c) =>
        c.type === 'checkbox' ? c.checked : c.selectedIndex > 0
      ).length;
      $('mcFilterCount').textContent = count;
      $('mcFilterCount').hidden = !count;
    }
    filterToggle.onclick = () => {
      filterPanel.hidden = !filterPanel.hidden;
      filterToggle.setAttribute('aria-expanded', String(!filterPanel.hidden));
    };
    function setKind(value) {
      for (const button of kind.children) button.setAttribute('aria-pressed', String(button.value === value));
      $('mcBaseFilter').disabled = value === 'upscaler';
      if (value === 'upscaler') $('mcBaseFilter').value = '';
      updateFilters();
    }
    for (const button of kind.children)
      button.onclick = () => {
        if (button.getAttribute('aria-pressed') === 'true') return;
        setKind(button.value);
        load();
      };
    const say = (text, error = false) => {
      $('mcTransfer').hidden = !text;
      status.textContent = text;
      status.classList.toggle('problem', error);
    };
    const explain = (text, error = false) => {
      hint.textContent = text;
      hint.classList.toggle('problem', error);
      hint.hidden = false;
      file.hidden = true;
    };
    function keyInfo(text = '', problem = false) {
      const env = access === 'env';
      $('mcKeyToggle').classList.toggle('hasKey', env || !!credentials?.saved);
      $('mcKeyStatus').textContent =
        text || (env ? 'Ключ из Windows' : credentials.saved ? 'Ключ сохранён' : 'Публичный доступ');
      $('mcKeyStatus').classList.toggle('problem', problem);
      $('mcForget').hidden = !credentials?.saved;
      $('mcEnv').hidden = !credentials?.env;
      $('mcEnv').textContent = !credentials?.env
        ? ''
        : env
          ? 'Отключить ключ из Windows'
          : 'Использовать ключ из Windows · ' + credentials.variable;
      $('mcEnv').title = credentials?.env
        ? 'Ключ уже задан в переменной окружения ' + credentials.variable + '. Вводить его вручную не нужно.'
        : '';
      token.placeholder = credentials?.saved
        ? 'Введите новый ключ для замены'
        : 'Для публичного поиска ключ не нужен';
    }
    function toggleAccess(show) {
      $('mcAccess').hidden = !show;
      $('mcKeyToggle').setAttribute('aria-expanded', String(show));
    }
    $('mcKeyToggle').onclick = () => {
      if (view.inert) hideDetails();
      if (!$('mcAccess').hidden && view.scrollTop >= $('mcAccess').offsetHeight) {
        view.scrollTop = 0;
        token.focus({ preventScroll: true });
        return;
      }
      toggleAccess($('mcAccess').hidden);
      parent.remember('hubAccess', !$('mcAccess').hidden);
      if (!$('mcAccess').hidden) {
        view.scrollTop = 0;
        token.focus({ preventScroll: true });
      }
    };
    async function keys(action = 'access') {
      const rev = ++keyRev;
      $('mcSaveKey').disabled = $('mcForget').disabled = $('mcEnv').disabled = true;
      try {
        const info = await api(action, { provider, token: action === 'save-key' ? token.value.trim() : '' });
        if (rev !== keyRev) return false;
        if (typeof info?.saved !== 'boolean' || typeof info.env !== 'boolean' || !info.variable)
          throw Error(outdated);
        credentials = info;
        if (action !== 'access') {
          envMode.delete(provider);
          token.value = '';
        }
        access = info.env && envMode.has(provider) ? 'env' : info.saved ? 'saved' : 'public';
        keyInfo();
        return true;
      } catch (e) {
        if (rev === keyRev) {
          if (action === 'access') {
            credentials = null;
            resetList();
            filters = null;
            loading.textContent = e.message;
            loading.classList.add('problem');
            more.textContent = 'Повторить';
            more.hidden = false;
          }
          keyInfo(e.message, true);
        }
        return false;
      } finally {
        if (rev === keyRev)
          $('mcSaveKey').disabled = $('mcForget').disabled = $('mcEnv').disabled = !credentials;
      }
    }
    $('mcSaveKey').onclick = async () => {
      if (await keys('save-key')) load();
    };
    $('mcForget').onclick = async () => {
      if (
        (await ui.host.ask(
          'Удалить сохранённый ключ?',
          'Публичный поиск останется доступен.',
          'Удалить',
          'trash'
        )) &&
        (await keys('forget-key'))
      )
        load();
    };
    $('mcEnv').onclick = () => {
      if (!credentials?.env) return;
      if (access === 'env') {
        envMode.delete(provider);
        access = credentials.saved ? 'saved' : 'public';
      } else {
        envMode.add(provider);
        access = 'env';
      }
      token.value = '';
      keyInfo();
      load();
    };
    function hideDetails(restore = false) {
      setSamples([]);
      ++selection;
      details.hidden = true;
      files = [];
      selected = null;
      syncDetails();
      preview.replaceChildren();
      if (restore && activeCard) {
        layout();
        activeCard.focus({ preventScroll: true });
        activeCard.scrollIntoView({ block: 'nearest' });
      }
      activeCard?.setAttribute('aria-pressed', 'false');
      activeCard = null;
    }
    $('mcBack').onclick = () => hideDetails(true);
    $('mcCopy').onclick = async () => {
      try {
        await navigator.clipboard.writeText($('mcTags').querySelector('p').textContent);
        ui.host.notify('Слова активации скопированы');
      } catch {
        ui.host.notify('Не удалось скопировать слова активации. Выделите текст вручную.');
      }
    };
    function buttonState() {
      const entry = files[version.value],
        installed = videoTarget() ? entry?.installed_video : entry?.installed;
      loraMode.disabled = pending || running;
      $('mcDestination').querySelector('span').textContent =
        'AI_Models / ' +
        (selected?.kind === 'lora'
          ? 'LoRA' + (videoTarget() ? ' / Video' : '')
          : selected?.kind === 'upscaler'
            ? 'upscalers'
            : 'checkpoints');
      download.hidden = !entry?.ticket;
      download.disabled = !!installed || pending || running || !entry?.ticket;
      download.replaceChildren(
        installed ? 'Установлено' : pending ? 'Подключение…' : running ? 'Идёт загрузка' : 'Скачать'
      );
      if (installed || (!pending && !running)) download.prepend(ui.host.icon(installed ? 'ok' : 'download'));
    }
    loraMode.onchange = buttonState;
    version.onchange = () => {
      const entry = files[version.value];
      if (!entry) return;
      setSamples(entry.samples || []);
      $('mcFileName').textContent = entry.name;
      $('mcSize').textContent = entry.size ? size(entry.size) : 'Не указан';
      $('mcBase').textContent = entry.base || selected.base || 'Не указана';
      $('mcFileFormat').textContent = entry.format === 'Other' ? 'Другой' : entry.format;
      $('mcTags').hidden = !entry.triggers.length;
      $('mcTags').querySelector('p').textContent = entry.triggers.join(', ');
      $('mcLoraTarget').hidden = selected.kind !== 'lora' || !entry.ticket;
      const base = entry.base || selected.base;
      const video = base
        ? /(^|[/:])(?:wan|ltx|hunyuan[ -]?video|mochi)/i.test(base)
        : !$('videoPanel').hidden;
      loraMode.value = video ? 'video' : 'image';
      $('mcDestination').hidden = !entry.ticket;
      $('mcFileNote').textContent = entry.ticket
        ? 'Перед установкой Genesect проверит SHA-256 и содержимое файла.'
        : selected.kind === 'upscaler'
          ? 'Только просмотр. Для установки нужен проверяемый файл .pth, .pt или .safetensors.'
          : entry.format === 'SafeTensor'
            ? 'Только просмотр. Недостаточно данных для проверки файла.'
            : 'Только просмотр. Для установки выберите отдельный файл SafeTensors.';
      buttonState();
    };
    const gallery = $('mcGallery'),
      thumbs = $('mcThumbs'),
      viewer = $('mcViewer'),
      zoom = $('mcZoom');
    const arrows = dialog.querySelectorAll('.mcArrow'),
      sampleQueue = new Set();
    let slides = [],
      current = 0;
    // Only fetch visible thumbnails and the selected sample. Reuse each image for the large view.
    const visibleThumbs = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting && thumbs.contains(target)) sampleQueue.add(target);
          else sampleQueue.delete(target);
        }
        loadSamples();
      },
      { root: thumbs }
    );
    function loadSamples() {
      for (const button of sampleQueue) {
        if (slides.filter((s) => s.loading).length >= 2) break;
        sampleQueue.delete(button);
        visibleThumbs.unobserve(button);
        loadSample(slides[+button.value]);
      }
    }
    function loadSample(slide) {
      if (slide.img) return;
      const img = (slide.img = new Image());
      img.alt = selected.name + ' · пример ' + (+slide.button.value + 1);
      slide.loading = true;
      img.onload = img.onerror = () => {
        slide.loading = false;
        img.onload = img.onerror = null;
        if (img.naturalWidth) {
          const canvas = el('canvas', ''),
            side = Math.min(img.naturalWidth, img.naturalHeight);
          canvas.width = canvas.height = 112;
          canvas
            .getContext('2d')
            .drawImage(
              img,
              (img.naturalWidth - side) / 2,
              (img.naturalHeight - side) / 2,
              side,
              side,
              0,
              0,
              112,
              112
            );
          slide.button.replaceChildren(canvas);
        } else slide.button.replaceChildren(ui.host.icon('warning'));
        if (slide === slides[current]) renderSample();
        loadSamples();
      };
      img.src = '/model-cover/' + ui.token + '/' + slide.key;
    }
    function renderSample() {
      const slide = slides[current];
      if (!slide) return;
      const target = viewer.open ? $('mcZoomOut') : zoom;
      const failed = !slide.loading && !slide.img.naturalWidth;
      target
        .querySelector('.mcSlide')
        .replaceChildren(
          slide.loading ? 'Загрузка…' : failed ? 'Не удалось загрузить. Повторить' : slide.img
        );
      target.setAttribute(
        'aria-label',
        failed ? 'Повторить загрузку' : viewer.open ? 'Закрыть просмотр' : 'Увеличить пример'
      );
      (viewer.open ? $('mcViewerPosition') : $('mcPosition')).textContent =
        current + 1 + ' из ' + slides.length;
    }
    function showSample(index) {
      if (!slides.length) return;
      slides[current].button.removeAttribute('aria-current');
      current = (index + slides.length) % slides.length;
      const slide = slides[current],
        b = slide.button;
      b.setAttribute('aria-current', 'true');
      if (!thumbs.hidden) thumbs.scrollLeft = b.offsetLeft - (thumbs.clientWidth - b.offsetWidth) / 2;
      loadSample(slide);
      renderSample();
    }
    function setSamples(keys) {
      if (viewer.open) viewer.close();
      visibleThumbs.disconnect();
      sampleQueue.clear();
      for (const { img } of slides)
        if (img) {
          img.onload = img.onerror = null;
          img.removeAttribute('src');
        }
      thumbs.replaceChildren();
      zoom.querySelector('.mcSlide').replaceChildren();
      gallery.hidden = !keys.length;
      preview.hidden = !!keys.length;
      arrows.forEach((b) => (b.hidden = keys.length < 2));
      thumbs.hidden = keys.length < 2;
      $('mcGalleryTitle').textContent = provider === 'hf' ? 'Изображения репозитория' : 'Примеры работ';
      slides = keys.map((key, i) => {
        const button = el('button', '', String(i + 1));
        button.type = 'button';
        button.value = i;
        button.setAttribute('aria-label', 'Показать пример ' + (i + 1));
        button.onclick = () => showSample(i);
        thumbs.append(button);
        visibleThumbs.observe(button);
        return { key, button };
      });
      current = 0;
      showSample(0);
    }
    for (const b of arrows) b.onclick = () => showSample(current + Number(b.dataset.step));
    zoom.onclick = $('mcZoomOut').onclick = () => {
      const slide = slides[current];
      if (!slide.loading && !slide.img.naturalWidth) {
        slide.img = null;
        showSample(current);
        return;
      }
      if (viewer.open) {
        viewer.close();
        return;
      }
      $('mcViewerTitle').textContent = selected.name + ' · ' + files[version.value].version;
      viewer.showModal();
      renderSample();
    };
    $('mcViewerClose').onclick = () => viewer.close();
    viewer.onclose = () => {
      if (viewer.open) return;
      $('mcZoomOut').querySelector('.mcSlide').replaceChildren();
      renderSample();
    };
    function galleryKeys(e) {
      if (
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        slides.length < 2 ||
        e.target.matches('select,input,textarea')
      )
        return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        showSample(current + (e.key === 'ArrowLeft' ? -1 : 1));
        if (thumbs.contains(e.target)) slides[current].button.focus({ preventScroll: true });
      }
    }
    details.onkeydown = viewer.onkeydown = galleryKeys;
    function previewCover(img) {
      if (!img?.naturalWidth) return;
      // Reuse the decoded cover instead of requesting the same file a second time.
      const canvas = document.createElement('canvas'),
        side = Math.min(img.naturalWidth, img.naturalHeight);
      canvas.width = canvas.height = 192;
      canvas
        .getContext('2d')
        .drawImage(
          img,
          (img.naturalWidth - side) / 2,
          (img.naturalHeight - side) * 0.3,
          side,
          side,
          0,
          0,
          192,
          192
        );
      preview.replaceChildren(canvas);
    }
    async function select(item, b) {
      if (b === activeCard) {
        hideDetails(true);
        return;
      }
      hideDetails();
      const seq = selection;
      selected = item;
      activeCard = b;
      b.setAttribute('aria-pressed', 'true');
      preview.replaceChildren(ui.host.icon('hub'));
      previewCover(b.querySelector('img'));
      $('mcName').textContent = item.name;
      $('mcAuthor').textContent = [item.author, kindNames[item.kind]].filter(Boolean).join(' · ');
      explain('Загрузка версий…');
      details.hidden = false;
      details.scrollTop = 0;
      syncDetails();
      $('mcBack').focus({ preventScroll: true });
      if (!compact.matches) {
        layout();
        b.scrollIntoView({ block: 'nearest' });
      }
      try {
        const data = await api('files', {
          ...auth(),
          kind: item.kind,
          id: item.id,
          base: filters.base,
          format: filters.format,
          nsfw: filters.nsfw,
        });
        if (seq !== selection) return;
        files = [...data.items, ...(data.previews || [])];
        if (!files.length) {
          explain('Нет доступных файлов с выбранными параметрами.');
          return;
        }
        version.replaceChildren(
          ...files.map((f, i) => {
            const format = f.format === 'Other' ? 'Другие' : f.format;
            const parts = [f.version || f.name, f.base, format, f.size ? size(f.size) : ''];
            if (f.version && files.some((other) => other !== f && other.version === f.version))
              parts.splice(1, 0, f.name);
            const option = new Option([...new Set(parts.filter(Boolean))].join(' · '), String(i));
            option.title = f.name;
            return option;
          })
        );
        const needle = filters.query.toLowerCase().replace(/^#/, '');
        const match = files.findIndex(
          (f) => needle && [f.version, f.name].some((v) => v.toLowerCase().includes(needle))
        );
        if (match >= 0) version.value = String(match);
        hint.hidden = true;
        file.hidden = false;
        version.onchange();
      } catch (e) {
        if (seq === selection) explain(e.message, true);
      }
    }
    const number = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
    function el(tag, cls, text) {
      const node = document.createElement(tag);
      node.className = cls;
      if (text) node.textContent = text;
      return node;
    }
    // Covers share the local HTTP connection pool with search, progress and cancellation.
    const waiting = new Set(),
      fetching = new Set();
    function loadCovers() {
      for (const img of waiting) {
        if (fetching.size >= 4) break;
        waiting.delete(img);
        covers.unobserve(img);
        if (!list.contains(img)) continue;
        fetching.add(img);
        img.src = '/model-cover/' + ui.token + '/' + img.dataset.cover;
      }
    }
    const covers = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting && !target.hasAttribute('src') && list.contains(target)) waiting.add(target);
          else waiting.delete(target);
        }
        loadCovers();
      },
      { root: view, rootMargin: '160px 0px' }
    );
    function clearCovers() {
      covers.disconnect();
      waiting.clear();
      for (const img of fetching) {
        img.onload = img.onerror = null;
        img.removeAttribute('src');
      }
      fetching.clear();
    }
    function tile(item) {
      const row = el('button', 'mcTile'),
        art = el('span', 'mcArt'),
        type = kindNames[item.kind];
      row.type = 'button';
      row.setAttribute('aria-pressed', 'false');
      row.title = item.name;
      row.dataset.kind = item.kind;
      row.setAttribute('aria-controls', 'mcDetails');
      const placeholder = el('span', 'mcPlaceholder');
      placeholder.setAttribute('aria-hidden', 'true');
      placeholder.append(
        ui.host.icon(item.kind === 'lora' ? 'stack' : 'hub'),
        el('span', '', item.cover ? 'Загрузка…' : 'Нет обложки')
      );
      art.append(placeholder);
      if (item.cover) {
        const img = new Image();
        img.alt = '';
        img.decoding = 'async';
        img.dataset.cover = item.cover;
        img.onload = img.onerror = (event) => {
          fetching.delete(img);
          img.onload = img.onerror = null;
          if (event.type === 'load') {
            placeholder.remove();
            if (activeCard === row) previewCover(img);
          } else {
            img.remove();
            placeholder.lastChild.textContent = 'Не удалось загрузить';
          }
          loadCovers();
        };
        art.append(img);
        covers.observe(img);
      }
      const badge = el('span', 'mcKind', type),
        stats = el('span', 'mcMeta');
      const downloads = el('span', 'mcDownloads', number.format(item.downloads || 0));
      downloads.prepend(ui.host.icon('download'));
      downloads.title = 'Скачиваний: ' + (item.downloads || 0).toLocaleString('ru-RU');
      const base = el('span', 'mcBadge', item.base);
      base.title = item.base || '';
      stats.append(base, downloads);
      art.append(badge, stats);
      const body = el('span', 'mcCardInfo');
      const author = el('span', 'mcByline', item.author ? '@' + item.author : 'Автор не указан');
      body.append(el('strong', '', item.name), author);
      row.append(art, body);
      row.onclick = () => select(item, row);
      return row;
    }
    let preferredColumns = parent.readPref('hubColumns', 5);
    function layout() {
      if (!dialog.open) return;
      const available = Math.max(1, Math.floor((list.clientWidth + 14) / 164));
      columns.max = Math.min(8, available);
      columns.value = preferredColumns;
      const n = +columns.value;
      columns.disabled = available === 1;
      list.style.setProperty('--cols', n);
      $('mcCount').textContent = n;
      columns.setAttribute('aria-valuetext', 'Столбцов: ' + n);
    }
    columns.oninput = () => {
      preferredColumns = +columns.value;
      layout();
      parent.remember('hubColumns', preferredColumns);
    };
    new ResizeObserver(layout).observe(view);
    function resetList() {
      ++revision;
      busy = false;
      cursor = '';
      auto = true;
      emptyPages = 0;
      hideDetails();
      clearCovers();
      view.scrollTop = 0;
      list.replaceChildren();
      seen.clear();
      matches.textContent = '';
      loading.textContent = '';
      more.hidden = true;
      search.removeAttribute('aria-busy');
    }
    async function load(append = false) {
      if (!credentials) return;
      if (append && (busy || !cursor)) return;
      if (!append) {
        resetList();
        filters = {
          query: query.value.trim(),
          kind: kind.querySelector('[aria-pressed=true]').value,
          base: $('mcBaseFilter').value,
          period: $('mcPeriod').value,
          sort: $('mcSort').value,
          format: $('mcFormat').value,
          nsfw: $('mcNsfw').checked,
        };
      }
      const seq = revision,
        previous = cursor;
      busy = true;
      more.hidden = true;
      loading.classList.remove('problem');
      loading.textContent = append ? 'Загрузка ещё моделей…' : 'Загрузка моделей…';
      search.setAttribute('aria-busy', 'true');
      try {
        const data = await api('search', { ...auth(), ...filters, cursor });
        if (seq !== revision) return;
        let added = 0;
        for (const item of data.items) {
          if (!Object.hasOwn(kindNames, item.kind)) throw Error(outdated);
          if (filters.kind !== 'all' && item.kind !== filters.kind) continue;
          if (provider === 'civitai' && filters.base && item.base !== filters.base) continue;
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          list.append(tile(item));
          added++;
        }
        cursor = data.cursor || '';
        emptyPages = added ? 0 : emptyPages + 1;
        auto = emptyPages < 2;
        matches.textContent = seen.size ? 'Показано ' + seen.size : '';
        loading.textContent = seen.size
          ? ''
          : cursor
            ? 'На этой странице совпадений нет.'
            : 'Ничего не найдено. Измените запрос или фильтры.';
        more.textContent = 'Показать ещё';
        more.hidden = !cursor;
      } catch (e) {
        if (seq !== revision) return;
        cursor = previous;
        auto = false;
        loading.textContent = e.message;
        loading.classList.add('problem');
        more.hidden = false;
        more.textContent = 'Повторить';
      } finally {
        if (seq === revision) {
          busy = false;
          search.removeAttribute('aria-busy');
          requestAnimationFrame(maybeMore);
        }
      }
    }
    function maybeMore() {
      if (
        auto &&
        dialog.open &&
        packPanel.hidden &&
        !busy &&
        cursor &&
        view.scrollHeight - view.scrollTop - view.clientHeight < 240
      )
        load(true);
    }
    view.onscroll = maybeMore;
    more.onclick = () => {
      emptyPages = 0;
      if (credentials) load(!!cursor);
      else choose(provider);
    };
    search.onclick = () => {
      if (credentials) load();
      else choose(provider);
    };
    query.oninput = () => {
      if (!query.value && filters?.query) load();
    };
    for (const input of controls)
      input.onchange = () => {
        updateFilters();
        load();
      };
    $('mcReset').onclick = () => {
      query.value = '';
      setKind('all');
      for (const c of controls)
        if (c.tagName === 'SELECT') c.selectedIndex = 0;
        else c.checked = false;
      updateFilters();
      load();
    };
    async function choose(next) {
      resetList();
      filters = null;
      token.value = '';
      provider = next;
      access = 'public';
      credentials = null;
      const hf = provider === 'hf';
      $('mcSort').options[1].textContent = hf ? 'По лайкам' : 'По рейтингу';
      $('mcSort').options[2].textContent = hf ? 'Недавно обновлены' : 'Сначала новые';
      $('mcPeriodLabel').textContent = hf ? 'Период обновления' : 'Период';
      $('mcKeyName').textContent = hf ? 'Токен Hugging Face' : 'API-ключ Civitai';
      keyInfo('Проверка доступа…');
      $('mcFormat').title = hf ? 'По файлам репозитория' : 'По файлам каждой версии модели';
      const seq = revision;
      if ((await keys()) && seq === revision && packPanel.hidden) load();
    }
    const packPanel = $('packPanel'),
      packArch = $('packArch'),
      installAll = $('installPack');
    const engineTransfer = $('engineTransfer');
    let packSelection = {},
      packVersion = 0,
      installContext = null;
    function transferError(error) {
      if (dialog.open) say(error.message, true);
      else engineMsg(error.message, true);
    }
    async function install(architecture, ids, component) {
      if (running || pending) return;
      pending = true;
      clearTimeout(timer);
      ++pollVersion;
      try {
        const state = await api('install', { architecture, ids });
        installContext = component ? { ...component, job: state.job, architecture } : null;
        show(state);
        poll();
      } catch (e) {
        transferError(e);
      } finally {
        pending = false;
      }
    }
    function filePicker(container, architecture, key, entries, inline = false) {
      const row = document.createElement('div'),
        select = document.createElement('select'),
        button = document.createElement('button');
      row.className = 'packFile';
      if (!inline) select.id = 'pack-' + key;
      select.setAttribute('aria-label', componentLabels[key] || key);
      for (const entry of entries) {
        select.add(
          new Option(
            (entry.label || entry.name.replace(/\.safetensors$/, '')) +
              ' · ' +
              modelSize(entry.size) +
              (entry.installed ? ' · установлено' : ''),
            entry.id
          )
        );
      }
      const saved = !inline && packSelection[architecture]?.[key];
      select.value =
        entries.find((e) => e.id === saved)?.id ||
        entries.find((e) => e.installed !== inline)?.id ||
        entries[0].id;
      button.type = 'button';
      const selectedFile = () => entries[select.selectedIndex];
      function update() {
        const entry = selectedFile();
        select.title = entry.name;
        button.disabled = entry.installed || running;
        button.textContent = entry.installed ? 'Установлено' : 'Скачать';
        if (!inline) {
          (packSelection[architecture] ??= {})[key] = entry.id;
          row.entry = entry;
          if (key === 'checkpoint' && entry.defaults) {
            const { w, h, steps, guidance, sampler, scheduler } = entry.defaults;
            $('packHint').textContent =
              `По умолчанию ${w} × ${h} · Шаги ${steps} · CFG ${guidance} · ${sampler} / ${scheduler}`;
            $('packHint').hidden = false;
          }
          updateTotal();
        }
      }
      select.onchange = update;
      button.onclick = () =>
        install(
          architecture,
          [select.value],
          inline ? { key, name: selectedFile().name, model: ui.modelName } : null
        );
      row.append(select, button);
      container.append(row);
      update();
    }
    function needed() {
      return [...$('packFiles').querySelectorAll('.packFile')]
        .map((r) => r.entry)
        .filter((e) => e && !e.installed);
    }
    function updateTotal() {
      const files = needed();
      $('packTotal').textContent = files.length
        ? 'К загрузке · ' + modelSize(files.reduce((n, e) => n + e.size, 0))
        : 'Комплект установлен';
      installAll.disabled = running || pending || !files.length;
    }
    async function renderPack() {
      const seq = ++packVersion,
        architecture = packArch.value;
      $('packFiles').replaceChildren();
      $('packHint').hidden = true;
      installAll.disabled = true;
      $('packTotal').textContent = 'Проверка…';
      try {
        const { packs } = await api('packs');
        if (seq !== packVersion) return;
        for (const [key, entries] of Object.entries(packs[architecture])) {
          const caption = document.createElement('label');
          caption.htmlFor = 'pack-' + key;
          caption.textContent = componentLabels[key] || key;
          $('packFiles').append(caption);
          filePicker($('packFiles'), architecture, key, entries);
        }
        updateTotal();
      } catch (e) {
        transferError(e);
      }
    }
    async function component(row, architecture, key) {
      const opened = row.nextElementSibling;
      if (opened?.classList.contains('componentOptions')) {
        opened.remove();
        return;
      }
      const container = document.createElement('div');
      container.className = 'componentOptions';
      row.after(container);
      container.textContent = 'Проверка…';
      try {
        const { packs } = await api('packs');
        container.replaceChildren();
        filePicker(container, architecture, key, packs[architecture][key], true);
        poll();
      } catch (e) {
        container.textContent = e.message;
      }
    }
    const tabs = [...providers.children];
    function selectTab(tab) {
      if (tab.getAttribute('aria-selected') === 'true') return;
      const on = tab === $('mcPacks');
      packPanel.hidden = !on;
      $('mcBody').hidden = on;
      $('mcKeyToggle').hidden = on;
      for (const btn of tabs) {
        btn.setAttribute('aria-selected', String(btn === tab));
        btn.tabIndex = btn === tab ? 0 : -1;
      }
      if (on) {
        hideDetails();
        renderPack();
      } else {
        $('mcBody').setAttribute('aria-labelledby', tab.id);
        if (tab.dataset.service !== provider || !filters) choose(tab.dataset.service);
        layout();
      }
    }
    for (const tab of tabs) tab.onclick = () => selectTab(tab);
    providers.onkeydown = (event) => {
      const i = tabs.indexOf(event.target);
      const next = { ArrowLeft: i - 1, ArrowRight: (i + 1) % tabs.length, Home: 0, End: -1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs.at(next).focus();
    };
    packArch.onchange = renderPack;
    installAll.onclick = () =>
      install(
        packArch.value,
        needed().map((e) => e.id)
      );
    engineTransfer.querySelector('button').onclick = () => cancel.click();
    function show(state) {
      ui.references.updateTransfer(state);
      running = ['running', 'stopping'].includes(state.phase);
      job = state.job;
      progress.hidden = cancel.hidden = !running;
      cancel.disabled = state.phase === 'stopping';
      if (running) {
        progress.max = state.total;
        progress.value = state.done;
        say(
          (cancel.disabled ? 'Отмена…' : state.message) +
            ' · ' +
            state.name +
            ' · ' +
            modelSize(state.done) +
            ' из ' +
            modelSize(state.total) +
            (state.speed ? ' · ' + modelSize(state.speed) + '/с' : '')
        );
      } else if (state.phase === 'done') {
        for (const f of files)
          if (f.name === state.name && state.kind === selected?.kind)
            f[state.video ? 'installed_video' : 'installed'] = true;
        say('Установлено · ' + state.name);
        if (lastJob !== state.job) {
          lastJob = state.job;
          if (
            installContext?.job === state.job &&
            ui.modelName === installContext.model &&
            ui.modelState.architecture === installContext.architecture
          ) {
            ui.modelState[installContext.key] = installContext.name;
            saveEngine();
          }
          if (!packPanel.hidden) renderPack();
          if (state.kind === 'upscaler') ui.host.modelsChanged('upscaler');
          else refreshEngine();
          if (state.kind === 'lora' && !$('videoPanel').hidden) videoUI.refresh();
          if (!dialog.open) ui.host.notify('Установлено · ' + state.name);
        }
      } else if (state.phase === 'error' || state.phase === 'cancelled')
        say(state.message, state.phase === 'error');
      else say('');
      engineTransfer.hidden =
        state.kind !== 'pack' || (!running && state.phase !== 'error' && state.phase !== 'cancelled');
      if (!engineTransfer.hidden) {
        engineTransfer.querySelector('span').textContent = status.textContent;
        const bar = engineTransfer.querySelector('progress');
        bar.hidden = !running;
        bar.max = state.total;
        bar.value = state.done;
        engineTransfer.querySelector('button').hidden = !running;
      }
      if (!packPanel.hidden) updateTotal();
      if (
        !running &&
        state.kind === 'pack' &&
        ['error', 'cancelled'].includes(state.phase) &&
        lastJob !== state.job
      ) {
        lastJob = state.job;
        refreshEngine();
        if (!packPanel.hidden) renderPack();
      }
      buttonState();
    }
    async function poll() {
      const id = ++pollVersion;
      clearTimeout(timer);
      try {
        const state = await api('status');
        if (id !== pollVersion) return;
        show(state);
      } catch (e) {
        if (id === pollVersion) say(e.message, true);
      }
      if (id === pollVersion && running) timer = setTimeout(poll, 650);
    }
    download.onclick = async () => {
      const f = files[version.value];
      if (!f || download.disabled) return;
      ++pollVersion;
      clearTimeout(timer);
      pending = true;
      buttonState();
      try {
        show(
          await api('download', { ...auth(), kind: selected.kind, ticket: f.ticket, video: videoTarget() })
        );
        poll();
      } catch (e) {
        say(e.message, true);
      } finally {
        pending = false;
        buttonState();
      }
    };
    cancel.onclick = async () => {
      cancel.disabled = true;
      try {
        await api('cancel', { job });
        poll();
      } catch (e) {
        cancel.disabled = false;
        say(e.message, true);
      }
    };
    $('modelCatalogClose').onclick = () => dialog.close();
    dialog.onclose = () => {
      token.value = '';
      hideDetails();
      if (!running) clearTimeout(timer);
    };
    dialog.oncancel = (e) => {
      if (!details.hidden) {
        e.preventDefault();
        hideDetails(true);
      }
    };
    dialog.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.target === query || e.target === token)) {
        e.preventDefault();
        search.click();
      }
      if (e.key !== 'Tab' || !e.ctrlKey) e.stopPropagation();
    };
    dialog.oninput = (e) => e.stopPropagation();
    return {
      component,
      watch: poll,
      show() {
        dialog.showModal();
        poll();
        layout();
        if (!packPanel.hidden) {
          renderPack();
          return;
        }
        toggleAccess(parent.readPref('hubAccess', false));
        if (!filters) choose(provider);
        else {
          keys();
          maybeMore();
        }
        query.focus({ preventScroll: true });
      },
    };
  })();

  return { modelHub };
}
