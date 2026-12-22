import { $ } from './editor/dom.js';
export function mountAnimadex(ui) {
  const { cardDeck, call } = ui;
  // The catalogue lives in the current workspace. Importing opens the existing editor above it.
  const animadex = (() => {
    const page = $('dexPage'),
      grid = $('dexGrid'),
      groups = $('dexGroups'),
      query = $('dexQuery');
    const labels = {
      characters: {
        copyright: 'Серия',
        hair_color: 'Цвет волос',
        hair_length: 'Длина волос',
        eye_color: 'Цвет глаз',
        gender: 'Пол',
      },
      artists: { category: 'Категория', score: 'Оценка' },
    };
    const sections = {};
    for (const kind of Object.keys(labels)) {
      sections[kind] = {
        kind,
        query: '',
        sort: 'count',
        seed: 1,
        loras: false,
        filters: {},
        page: 1,
        pages: 0,
        scroll: 0,
        ...structuredClone(parent.readPref('dex.' + kind, {})),
        saved: new Map(),
        open: new Set(parent.readPref('dexOpen.' + kind, [])),
        facets: null,
        result: null,
      };
    }
    let state = sections[parent.readPref('dexKind', 'characters')] || sections.characters,
      request = 0,
      searchTimer,
      facetTimer;
    // Reserve localhost connections for generation progress and navigation during a page load.
    let loadingImages = 0;
    const pendingImages = new Set();
    function nextImage() {
      while (loadingImages < 3 && pendingImages.size && page.open) {
        const img = pendingImages.values().next().value;
        pendingImages.delete(img);
        if (!img.isConnected) continue;
        observer.unobserve(img);
        loadingImages++;
        img.onload = img.onerror = (event) => {
          if (event.type === 'error') img.remove();
          loadingImages--;
          nextImage();
        };
        img.src = img.dataset.src;
      }
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) pendingImages.add(entry.target);
          else pendingImages.delete(entry.target);
        }
        nextImage();
      },
      { root: grid, rootMargin: '100px' }
    );
    function clearGrid() {
      observer.disconnect();
      pendingImages.clear();
      grid.replaceChildren();
    }
    const number = (n) => n.toLocaleString('ru-RU');
    function el(tag, cls, text = '') {
      const node = document.createElement(tag);
      node.className = cls;
      node.textContent = text;
      return node;
    }
    function active(group, key, value) {
      for (const button of $(group).children)
        button.setAttribute('aria-pressed', String(button.dataset[key] === value));
    }
    function message(text = '', retry = false) {
      $('dexMessage').hidden = !text;
      $('dexMessage').firstElementChild.textContent = text;
      $('dexRetry').hidden = !retry;
    }
    function navigation() {
      const { pages, page: n, result } = state;
      $('dexPrev').disabled = n <= 1 || !pages;
      $('dexNext').disabled = n >= pages;
      $('dexRandom').disabled = pages < 2;
      $('dexNumber').value = n;
      $('dexNumber').max = Math.max(1, pages);
      $('dexNumber').disabled = !pages;
      $('dexPages').textContent = 'из ' + number(Math.max(1, pages));
      $('dexTotal').textContent = result ? 'Найдено · ' + number(result.total) : '';
    }
    function render() {
      const { items } = state.result;
      clearGrid();
      for (const item of items) {
        const tile = el('button', 'dexTile');
        tile.type = 'button';
        tile.dataset.source = item.source;
        tile.title = [item.name, item.subtitle, item.base].filter(Boolean).join('\n');
        const cover = el('span', 'dexCover', item.name.slice(0, 1));
        if (item.thumb) {
          const img = new Image();
          img.alt = '';
          img.decoding = 'async';
          img.dataset.src = '/animadex/' + ui.token + '/' + item.thumb;
          cover.append(img);
          observer.observe(img);
        }
        if (item.loras) cover.append(el('span', 'dexBadge', 'LoRA'));
        const mark = el('span', 'dexSaved', '✓');
        mark.title = 'В библиотеке';
        mark.hidden = !state.saved.has(item.source);
        cover.append(mark);
        const detail = el('span', 'dexDetail');
        detail.append(el('b', '', item.name));
        if (item.subtitle) detail.append(el('span', '', item.subtitle));
        const score = typeof item.score === 'number' ? ' · ' + Math.round(item.score * 100) + '%' : '';
        detail.append(el('small', '', number(item.count) + score));
        tile.append(cover, detail);
        tile.onclick = () => cardDeck.fromCatalog(state.kind, state.saved.get(item.source) || item);
        grid.append(tile);
      }
      grid.scrollTop = state.scroll;
      message(items.length ? '' : 'Ничего не найдено. Измените запрос или сбросьте фильтры.');
      navigation();
    }
    function saved(kind, card) {
      if (!card.source) return;
      sections[kind].saved.set(card.source, card);
      if (state.kind === kind)
        for (const button of grid.children) {
          if (button.dataset.source === card.source) button.querySelector('.dexSaved').hidden = false;
        }
    }
    async function refreshSaved(s) {
      try {
        const { items } = await call('cards/list', { kind: s.kind });
        s.saved.clear();
        for (const item of items)
          if (item.source && !s.saved.has(item.source)) s.saved.set(item.source, item);
        if (s === state)
          for (const tile of grid.children)
            tile.querySelector('.dexSaved').hidden = !s.saved.has(tile.dataset.source);
      } catch (e) {
        ui.host.notify(e.message);
      }
    }
    // Only explicit filter changes may publish settings. Searches and paging are local.
    function commitFilters() {
      const { kind, filters, loras, sort, seed } = state;
      ui.host.setDexFilters(kind, { filters, loras, sort, seed });
      load();
    }
    function showFilters() {
      $('dexLora').checked = state.loras;
      active('dexSort', 'sort', state.sort);
      filters(state);
    }
    function filtersChanged(kind, settings) {
      const s = sections[kind];
      Object.assign(s, structuredClone(settings), { page: 1, pages: 0, scroll: 0, result: null });
      if (s !== state || !page.open) return;
      // Discard pending searches in the hidden tab. Fetch once when it becomes visible.
      ++request;
      clearTimeout(searchTimer);
      clearTimeout(facetTimer);
      clearGrid();
      navigation();
      showFilters();
      s.needsReload = true;
    }
    function activate() {
      if (page.open && state.needsReload) load();
    }
    async function load(n = 1) {
      clearTimeout(searchTimer);
      const s = state,
        serial = ++request;
      s.needsReload = false;
      if (query.value.trim() !== s.query) {
        s.query = query.value.trim();
        n = 1;
      }
      s.page = n;
      s.result = null;
      s.scroll = 0;
      clearGrid();
      navigation();
      message('Загрузка каталога…');
      grid.setAttribute('aria-busy', 'true');
      try {
        const { kind, query, sort, seed, loras, filters } = s;
        const result = await call('cards/search', { kind, query, sort, seed, loras, filters, page: n });
        if (serial !== request || s !== state) return;
        s.result = result;
        s.pages = result.pages;
        if (n > Math.max(1, s.pages)) {
          load(1);
          return;
        }
        render();
      } catch (e) {
        if (serial === request) {
          message(e.message, true);
          navigation();
        }
      } finally {
        if (serial === request) grid.setAttribute('aria-busy', 'false');
      }
    }
    function filterOptions(s, key, wrap, values) {
      const list = wrap.querySelector('.dexChoices'),
        selected = s.filters[key] || [];
      list.replaceChildren();
      const options = new Map(values.map((v) => [v.value, v]));
      for (const value of selected)
        if (!options.has(value)) options.set(value, { value, label: value.replaceAll('_', ' ') });
      for (const item of options.values()) {
        const label = el('label', ''),
          check = el('input', '');
        check.type = 'checkbox';
        check.checked = selected.includes(item.value);
        check.onchange = () => {
          const set = new Set(s.filters[key] || []);
          if (check.checked) set.add(item.value);
          else set.delete(item.value);
          s.filters[key] = [...set];
          wrap.querySelector('summary span').textContent = set.size || '';
          commitFilters();
        };
        label.append(
          check,
          el('span', '', item.label),
          el('small', '', item.count == null ? '' : number(item.count))
        );
        list.append(label);
      }
      if (!list.children.length) list.textContent = 'Нет совпадений';
    }
    function drawFilters(s) {
      groups.replaceChildren();
      for (const [key, title] of Object.entries(labels[s.kind])) {
        const wrap = el('details', ''),
          summary = el('summary', '', title);
        summary.append(el('span', '', s.filters[key]?.length || ''));
        wrap.open = s.open.has(key);
        wrap.ontoggle = () => {
          if (wrap.open) s.open.add(key);
          else s.open.delete(key);
          parent.remember('dexOpen.' + s.kind, [...s.open]);
        };
        wrap.append(summary);
        if (key === 'copyright') {
          const search = el('input', 'dexFacetSearch');
          search.type = 'search';
          search.placeholder = 'Найти серию';
          search.maxLength = 160;
          search.setAttribute('aria-label', 'Найти серию');
          search.oninput = () => {
            clearTimeout(facetTimer);
            const text = search.value.trim();
            if (!text) {
              filterOptions(s, key, wrap, s.facets[key] || []);
              return;
            }
            facetTimer = setTimeout(async () => {
              try {
                const data = await call('cards/facets', { kind: s.kind, facet: key, query: text });
                if (wrap.isConnected && text === search.value.trim()) filterOptions(s, key, wrap, data[key]);
              } catch (e) {
                if (text === search.value.trim()) wrap.querySelector('.dexChoices').textContent = e.message;
              }
            }, 350);
          };
          wrap.append(search);
        }
        wrap.append(el('div', 'dexChoices'));
        filterOptions(s, key, wrap, s.facets[key] || []);
        groups.append(wrap);
      }
    }
    async function filters(s) {
      groups.textContent = 'Загрузка фильтров…';
      try {
        if (!s.facets) s.facets = await call('cards/facets', { kind: s.kind });
        if (state === s) drawFilters(s);
      } catch (e) {
        if (s !== state) return;
        const retry = el('button', '', 'Повторить');
        retry.onclick = () => filters(s);
        groups.replaceChildren(el('p', '', e.message), retry);
      }
    }
    function select(kind) {
      clearTimeout(searchTimer);
      clearTimeout(facetTimer);
      ++request;
      if (state.result && grid.children.length) state.scroll = grid.scrollTop;
      state = sections[kind];
      parent.remember('dexKind', kind);
      const artist = kind === 'artists';
      query.value = state.query;
      query.placeholder = artist ? 'Поиск художника' : 'Имя, серия или теги';
      $('dexLoraLabel').hidden = artist;
      $('dexSort').querySelector('[data-sort=score]').hidden = !artist;
      active('dexKinds', 'kind', kind);
      if (state.result) {
        grid.setAttribute('aria-busy', 'false');
        render();
      } else load(state.page);
      showFilters();
      refreshSaved(state);
    }
    function show(kind = state.kind, lockKind = false) {
      $('dexKinds').hidden = lockKind;
      if (!page.open) page.showModal();
      select(kind);
      query.focus({ preventScroll: true });
    }
    function toggleFilters(open) {
      $('dexFilters').hidden = !open;
      $('dexFilterToggle').setAttribute('aria-expanded', String(open));
    }
    $('dexFilterToggle').onclick = () => {
      toggleFilters($('dexFilters').hidden);
      parent.remember('dexFilters', !$('dexFilters').hidden);
    };
    const compact = matchMedia('(max-width:780px)');
    toggleFilters(parent.readPref('dexFilters', !compact.matches));
    compact.addEventListener('change', () => toggleFilters(!compact.matches));
    $('dexReset').onclick = () => {
      state.filters = {};
      state.loras = false;
      state.sort = 'count';
      query.value = '';
      showFilters();
      commitFilters();
    };
    for (const button of $('dexKinds').children)
      button.onclick = () => {
        if (button.dataset.kind !== state.kind) select(button.dataset.kind);
      };
    for (const button of $('dexSort').children)
      button.onclick = () => {
        state.sort = button.dataset.sort;
        state.seed = 1 + Math.floor(Math.random() * 2147483646);
        active('dexSort', 'sort', state.sort);
        commitFilters();
      };
    $('dexLora').onchange = (e) => {
      state.loras = e.target.checked;
      commitFilters();
    };
    $('dexSize').value = parent.readPref('dexSize', 144);
    grid.style.setProperty('--tile', $('dexSize').value + 'px');
    $('dexSize').oninput = (e) => {
      grid.style.setProperty('--tile', e.target.value + 'px');
      parent.remember('dexSize', e.target.value);
    };
    $('dexSearch').onsubmit = (e) => {
      e.preventDefault();
      load();
    };
    query.oninput = () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => load(), 450);
    };
    $('dexRetry').onclick = () => load(state.page);
    $('dexPrev').onclick = () => load(state.page - 1);
    $('dexNext').onclick = () => load(state.page + 1);
    $('dexRandom').onclick = () =>
      load(((state.page + Math.floor(Math.random() * (state.pages - 1))) % state.pages) + 1);
    $('dexPager').onsubmit = (e) => {
      e.preventDefault();
      load($('dexNumber').valueAsNumber);
    };
    $('dexClose').onclick = () => page.close();
    grid.onscroll = () => {
      if (page.open && state.result) state.scroll = grid.scrollTop;
    };
    page.onclose = () => {
      clearTimeout(searchTimer);
      clearTimeout(facetTimer);
      if (!page.open) {
        ++request;
        clearGrid();
      }
    };
    page.onkeydown = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        e.stopPropagation();
        e.preventDefault();
      }
      if (e.target.matches('input,button,summary')) return;
      if (e.key === 'ArrowRight') $('dexNext').click();
      if (e.key === 'ArrowLeft') $('dexPrev').click();
    };
    function cardDeleted(kind, id) {
      const s = sections[kind];
      for (const [key, item] of s.saved) if (item.id === id) s.saved.delete(key);
      if (page.open && state === s) refreshSaved(s);
    }
    return { show, saved, cardDeleted, filtersChanged, activate };
  })();

  return { animadex };
}
