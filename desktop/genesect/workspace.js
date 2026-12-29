import { $ } from './editor/dom.js';
export function mountWorkspace(ui) {
  const {
    refreshUpscalers,
    refreshEngine,
    loadLoras,
    videoUI,
    galleryUI,
    cardDeck,
    switchMode,
    applyTask,
    poll,
    layoutUI,
    bindProject,
    projectControls,
    syncEnginePanel,
    updateThemeTitle,
    dirty,
    sceneProcessing,
    cnCards,
    frameUnit,
    sameProject,
    saveProject,
    openGallery,
    openUpscale,
    frameKey,
    call,
    clearUndo,
    offerUndo,
    timeLabel,
    pictureUrl,
    setThumbnail,
    updateComparison,
    resizeBlock,
    editorIds,
    unfold,
    plainPositiveIds,
    projectForm,
    sourceFrames,
    engineValues,
    plainLoras,
    plainHiresLoras,
    labHiresLoras,
    readLoras,
    labUI,
    enterSimple,
    setPlainView,
    updateManualMode,
    restoreDrafts,
    restoreLegacyPrompt,
    plainBlocks,
    initLoras,
    addVariant,
    cnField,
    cnTargets,
    cnAddCard,
    cnSummary,
    refresh,
    refreshInherited,
    refreshPlainCount,
    setLabStage,
    refreshCounts,
    scheduleValidation,
    markChanges,
    savedHeights,
    heightRenderers,
    foldRenderers,
    formFields,
    globalLoras,
    hiresLoras,
    formatData,
    fillManual,
    restoreFormats,
  } = ui;
  // One document per tab keeps the existing forms, dialogs, file inputs and canvases independent.
  let studioModeIndex = 0,
    ready = false,
    touched = false,
    tabRevision = 0,
    frameList = [],
    frameIndex = -1,
    frameVersion = 0,
    following = true;
  let liveFrame = '',
    liveRevision = '';
  // The built-in base-select label can paint over the arrow. Keep an ellipsized
  // selectedcontent label even when a model refresh replaces all options.
  if (CSS.supports('appearance', 'base-select') && 'HTMLSelectedContentElement' in window) {
    const selector = 'select:not([multiple],[size])';
    function addSelectLabel(select) {
      if (select.firstElementChild?.tagName === 'BUTTON' || !select.options.length) return;
      const display = document.createElement('button');
      display.type = 'button';
      display.className = 'selectValue';
      display.append(document.createElement('selectedcontent'));
      select.prepend(display);
    }
    document.querySelectorAll(selector).forEach(addSelectLabel);
    new MutationObserver((records) => {
      for (const { target, addedNodes } of records) {
        if (target.matches?.(selector)) {
          addSelectLabel(target);
          continue;
        }
        for (const node of addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches(selector)) addSelectLabel(node);
          else if (node.childElementCount) node.querySelectorAll(selector).forEach(addSelectLabel);
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }
  const deferredModels = new Set();
  function refreshModelList(target) {
    if (target === 'upscaler') refreshUpscalers();
    else if (target === 'checkpoint') refreshEngine(30);
    else if (target === 'image') loadLoras(true);
    else if (studioModeIndex === 3) videoUI.refresh(true);
  }
  const host = parent.connect(window, {
    async action(id, mode) {
      if ($('referenceDialog').open && !$('libraryPanel').open) {
        if (!(await closeLibraryForNavigation())) return;
      }
      if ($('upscaleDialog').open) {
        if (galleryUI.upscaleSending) return;
        $('upscaleDialog').close();
      }
      if ($('gallery').open) {
        if (id === 'themeSwitch') {
          $(id).click();
          return;
        }
        // Cancel a pending "repeat" before it can switch away from the destination.
        ++ui.recipeVersion;
        if ($('detail').open) $('detail').close();
        if (id === 'galleryOpen') return;
        $('gallery').close();
      }
      if ($('stylePicker').open && id !== 'themeSwitch') $('stylePicker').close();
      if ($('promptAssistant').open) {
        if (id === 'themeSwitch') {
          $(id).click();
          return;
        }
        $('promptAssistant').close();
      }
      if ($('dexPage').open) {
        if ($('cardDialog').open) return;
        if (id === 'themeSwitch') {
          $(id).click();
          return;
        }
        $('dexPage').close();
        if (id === 'dexOpen' || (id === 'libraryOpen' && $('libraryPanel').open)) return;
      }
      if ($('libraryPanel').open || $('setLibrary').open) {
        const mainLibrary = $('libraryPanel').open;
        if (!(await closeLibraryForNavigation())) return;
        if (mainLibrary && id === 'libraryOpen') return;
      }
      if ($('taggerPage').open) {
        if (document.querySelector('dialog[open]:not(#taggerPage)')) return;
        if (id === 'themeSwitch') {
          $(id).click();
          return;
        }
        $('taggerPage').close();
        if (id === 'taggerOpen') return;
      }
      if ($('modelCatalog').open) {
        if (id === 'themeSwitch') {
          $(id).click();
          return;
        }
        $('modelCatalog').close();
        if (id === 'modelCatalogOpen') return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (id === 'switchProject') return true;
      if (id === 'libraryOpen') {
        cardDeck.showLibrary();
        return;
      }
      if (id === 'taggerOpen') {
        $('taggerPage').showModal();
        return;
      }
      if (id === 'dexOpen') {
        ui.animadex.show();
        return;
      }
      if (id === 'modelCatalogOpen') {
        ui.modelHub.show();
        return;
      }
      if (mode !== undefined) {
        switchMode(+mode);
        return;
      }
      if (id === 'projects') showProjects();
      else $(id).click();
    },
    dirty: studioDirty,
    sync: applyTask,
    poll,
    snapshot: () => (ready ? tabSnapshot() : null),
    layoutSaved: () => layoutUI.heightWrites,
    usesAvatar: cardDeck.usesAvatar,
    cardDeleted: cardDeck.cardDeleted,
    dexFiltersChanged(kind, settings) {
      ui.animadex.filtersChanged(kind, settings);
    },
    modelsChanged(target) {
      if (host.active()) refreshModelList(target);
      else deferredModels.add(target);
    },
    unfinishedEdit: () =>
      mediaPending() || Array.from(document.querySelectorAll('dialog[open]')).some((el) => el.hasDraft?.()),
    canChangeProject() {
      return (
        ready &&
        !ui.manualSending &&
        !ui.pending &&
        !galleryUI.pictureBusy &&
        !galleryUI.upscaleSending &&
        !mediaPending()
      );
    },
    saved(record) {
      bindProject(record);
      projectControls();
    },
    activate() {
      syncShell();
      ui.animadex.activate();
      if (!deferredModels.has('checkpoint')) deferredModels.add('upscaler');
      for (const target of deferredModels) refreshModelList(target);
      if (ready && studioModeIndex === 3 && !deferredModels.has('video')) videoUI.refresh();
      deferredModels.clear();
      if ($('engineDialog').open) syncEnginePanel();
      if (ready) {
        parent.remember('mode', studioModeIndex);
        syncLayout();
        if (studioModeIndex === 4) ui.retouch.checkHistory();
        poll();
        refreshStage();
        cardDeck.reloadShelf();
      }
    },
    overlayOpen: () => $('libraryPanel').open || $('referenceDialog').open || $('taggerPage').open,
    deactivate() {
      if ($('engineDialog').open) parent.showSettingsUpdates($('engineUpdates'), false);
      ++ui.taskRevision;
      clearTimeout(ui.taskTimer);
      ui.taskTimer = null;
      clearLive();
      $('vidPlayer').pause();
    },
    theme(theme) {
      document.documentElement.dataset.theme = theme;
      updateThemeTitle();
    },
  });
  async function closeLibraryForNavigation() {
    // These dialogs are siblings in the DOM. Close the innermost editor first
    // so focus returns through its owners before the new sidebar action runs.
    const windows = [
      $('cnViewer'),
      $('referenceDialog'),
      $('cropDialog'),
      $('cardDialog'),
      $('setSave'),
      $('poseMaker'),
      $('setBuilder'),
      $('setLibrary'),
      $('sceneHelp'),
      document.querySelector('.sceneDialog[open]'),
      $('libraryPreview'),
      $('libraryPanel'),
    ].filter((el) => el?.open);
    if (windows.some((el) => el.inert || el.dataset.busy || el.querySelector('form[inert]'))) {
      host.notify('Дождитесь завершения операции в библиотеке.');
      return false;
    }
    if (
      windows.some((el) => el.hasDraft?.()) &&
      !(await host.ask(
        'Закрыть редактор?',
        'Несохранённые изменения будут потеряны.',
        'Закрыть без сохранения'
      ))
    )
      return false;
    for (const el of windows) el.close();
    return true;
  }
  function studioDirty() {
    return dirty() || touched || galleryUI.upscaleSending;
  }
  function mediaPending() {
    return (
      ui.retouch.uploading() ||
      videoUI.uploading() ||
      sceneProcessing() ||
      [false, true].some((lab) => cnCards(null, lab).some((c) => c.processing()))
    );
  }
  function syncShell(snapshot) {
    const engine = $('engineNote').textContent;
    const video = studioModeIndex === 3;
    const count = [
      $('count').value,
      $('plainCount').value,
      $('labSummary').dataset.total,
      $('vidFrames').value,
    ][studioModeIndex];
    const unit = frameUnit(Number(count));
    host.update({
      mode: ready ? studioModeIndex : host.initialMode,
      dex: $('dexPage').open,
      hub: $('modelCatalog').open,
      tagger: $('taggerPage').open,
      library: $('libraryPanel').open && !$('dexPage').open,
      status: video
        ? videoUI.status()
        : $('engineOpen').classList.contains('problem')
          ? 'error'
          : engine.startsWith('Подключено')
            ? 'ok'
            : '',
      message: video ? $('vidReady').textContent : engine,
      snapshot,
    });
    const button = $('enqueue');
    button.disabled =
      !ready || ui.projectBusy || ui.manualSending || ui.pending || !!document.querySelector('dialog[open]');
    const queued = host.willQueue;
    button.title =
      host.queueHeld && !queued ? 'Запустить эту задачу сейчас. Следующие останутся на паузе.' : '';
    if (button.dataset.queued !== String(queued)) {
      button.dataset.queued = String(queued);
      $('launchLabel').textContent = queued ? 'В очередь' : 'Запустить';
      button.querySelector('svg').replaceWith(host.icon(queued ? 'addq' : 'play'));
    }
    $('launchAmount').textContent = count ? count + ' ' + unit : '';
  }
  function studioMode(index) {
    if (index === 3) details.hidePopover();
    dockSettings(false);
    document.body.classList.remove('noSettings', 'noEditor', 'viewOnly');
    studioModeIndex = index;
    placePanelButtons();
    if (host.active()) parent.remember('mode', index);
    for (const key of ['noEditor', 'noSettings'])
      document.body.classList.toggle(key, parent.readPref(key, false));
    document.body.dataset.mode = index;
    cardDeck.setMode(index);
    $('workspace').scrollTop = 0;
    $('plainParams').hidden = $('plainModeBox').hidden = index !== 1;
    $('labParams').hidden = $('labModeBox').hidden = index !== 2;
    $('editorTitle').textContent = ['Промпты', 'Обычная генерация', 'Тест LoRA', 'Видео', 'Редактор'][index];
    $('studioSave').hidden = index !== 0;
    $('settingsTitle').textContent = index === 3 ? 'Параметры видео' : 'Параметры генерации';
    syncShell();
  }
  function studioReady() {
    ready = true;
    switchMode(host.initialMode);
    syncLayout();
    if (host.active()) refreshStage();
    host.loaded();
    if (host.creating) {
      showProjects();
      $('projectName').focus();
    }
  }
  function studioTask(snapshot) {
    ui.retouch.task(snapshot);
    syncShell(snapshot);
    const m = snapshot.meta;
    const own = sameProject(m) && m.job?.tab === host.id;
    const series = m.kind === 'generation' ? snapshot.generation : m;
    if (own && host.active() && series.busy && m.kind !== 'video') renderLive(m, series);
    else clearLive();
    if (host.active() && ready && snapshot.tab_revision != null && snapshot.tab_revision !== tabRevision)
      refreshStage();
    if (m.job && m.job.tab !== host.id && $('taskBody').hidden === false)
      $('taskName').textContent = m.job.name;
  }
  function build(tag, id, html, target) {
    const el = document.createElement(tag);
    el.id = id;
    el.innerHTML = html;
    target.append(el);
    for (const b of el.querySelectorAll('[data-glyph]')) {
      b.type = 'button';
      b.prepend(host.icon(b.dataset.glyph));
      if (b.title) b.setAttribute('aria-label', b.title);
    }
    return el;
  }
  for (const button of document.querySelectorAll(
    '.plainViewBar [data-glyph],.shelfTools [data-glyph],.engineBody summary[data-glyph],#viewerBar [data-glyph]'
  ))
    button.prepend(host.icon(button.dataset.glyph));
  const projectsDialog = build(
    'dialog',
    'studioProjects',
    '<div class="between"><h2>Управление проектом</h2><button title="Закрыть" data-glyph="close"></button></div>',
    document.body
  );
  projectsDialog.querySelector('button').onclick = () => projectsDialog.close();
  projectsDialog.addEventListener('close', () => {
    $('projectName').value = ui.savedName;
    host.closeTransient();
    host.cancelNew();
  });
  projectsDialog.append($('projectBar'));
  const saveHelp = document.createElement('p');
  saveHelp.className = 'saveHelp';
  saveHelp.textContent =
    'Вкладки автоматически сохраняют черновики. Чтобы обновить настройки проекта для новых вкладок, нажмите Ctrl+S в рандомайзере.';
  projectsDialog.append(saveHelp);
  function showProjects() {
    projectsDialog.querySelector('h2').textContent = host.projectId
      ? 'Управление проектом'
      : 'Сохранить проект';
    $('saveProject').querySelector('span').textContent = host.projectId ? 'Переименовать' : 'Сохранить';
    $('deleteProject').hidden = !host.projectId;
    if (!projectsDialog.open) projectsDialog.showModal();
    $('projectName').focus();
    $('projectName').select();
  }
  const workHead = build(
    'div',
    'workHead',
    `
 <h2 id="editorTitle"></h2>
 <button id="studioSave" data-glyph="save" title="Сохранить проект (Ctrl+S)"></button>
 <button id="studioMore" data-glyph="more" title="Проекты"></button>
 <button id="foldEditor" data-glyph="panel" title="Скрыть редактор"></button>`,
    $('workspace')
  );
  $('workspace').prepend(workHead);
  $('studioSave').onclick = () => saveProject();
  $('studioMore').onclick = showProjects;
  const stage = build(
    'div',
    'studioStage',
    `
 <div id="stageHead">
  <button id="showEditor" data-glyph="panel" title="Показать редактор"></button>
  <b id="stageTitle">Предпросмотр</b>
  <b id="liveTitle" hidden></b>
  <button id="studioZoomOut" data-glyph="minus" title="Уменьшить"></button>
  <button id="fitImage" title="Вписать изображение">Вписать</button>
  <button id="studioZoomIn" data-glyph="plus" title="Увеличить"></button>
  <button id="stageExpand" data-glyph="expand" title="Развернуть просмотр"></button>
  <button id="showSettings" data-glyph="panelR" title="Показать параметры"></button>
 </div>
 <div id="canvasArea" tabindex="0" aria-label="Кадры вкладки">
  <div id="stageEmpty"><img alt=""><h2>Здесь появятся кадры этой вкладки</h2>
  <p>Добавьте задачу в очередь или откройте готовый кадр</p>
  <div class="row"><button id="emptyGallery" data-glyph="gallery">Галерея</button></div></div>
  <div id="imageScroll" hidden><img id="studioImage" draggable="false" alt="Результат генерации"></div>
  <div id="liveCanvas" hidden><span>Подготовка кадра…</span></div>
  <button class="frameStep" id="stageBack" data-glyph="left" title="Предыдущий кадр" aria-keyshortcuts="ArrowLeft" hidden></button>
  <button class="frameStep" id="stageNext" data-glyph="right" title="Следующий кадр" aria-keyshortcuts="ArrowRight" hidden></button>
 </div>
 <div id="liveStatus" hidden>
  <div class="liveRow"><strong id="livePhase"></strong><span id="liveEta"></span>
   <span id="liveStep"></span><b id="livePercent"></b>
   <button id="finishPass" type="button" hidden>Завершить кадр</button></div>
  <progress id="liveBar" aria-label="Прогресс текущего этапа"></progress>
 </div>
 <button id="followLive" type="button" hidden>К генерации</button>
 <div id="frameTools" hidden>
  <div id="previewStats">
   <button id="previewInfo" data-glyph="info" title="Параметры генерации" popovertarget="previewDetails"></button>
   <span id="imageSize"></span><span id="previewSeed"></span>
   <button id="copySeed" data-glyph="copy" title="Скопировать seed"></button>
  </div>
  <div id="previewActions">
   <button id="frameEdit" type="button" data-glyph="edit" title="Открыть в редакторе"></button>
   <button id="frameUpscale" type="button" aria-haspopup="dialog" data-glyph="expand">Upscale</button>
   <button id="frameReference" type="button" aria-haspopup="dialog" aria-label="В референсы" title="В референсы"><svg aria-hidden="true"><use href="#icon-reference"/></svg><span>В референсы</span></button>
   <button id="frameGallery" type="button" aria-haspopup="dialog" aria-label="Посмотреть в галерее" title="Посмотреть в галерее" data-glyph="gallery"><span>Посмотреть в галерее</span></button>
   <button id="frameTrash" data-glyph="trash" title="Переместить кадр в корзину (Delete)" aria-keyshortcuts="Delete"></button>
  </div>
 </div>
 <section id="previewDetails" popover aria-labelledby="previewHeading">
  <header><h2 id="previewHeading">Параметры генерации</h2>
   <button data-glyph="close" title="Закрыть" popovertarget="previewDetails" popovertargetaction="hide"></button>
  </header>
  <div id="previewBody">
   <div id="previewMeta"></div>
   <div id="previewLoras"></div>
   <div class="between"><h3>Промпт</h3><button id="copyPreviewPrompt" data-glyph="copy" title="Скопировать промпт"></button></div>
   <p id="previewPrompt" role="status"></p>
  </div>
 </section>
 <div id="studioStrip" hidden><div id="stripTrack"></div></div>`,
    document.querySelector('main')
  );
  $('settings').before(stage);
  const details = $('previewDetails');
  let infoKey = '',
    infoVersion = 0;
  async function showInfo(p) {
    const version = ++infoVersion;
    infoKey = frameKey(p);
    const image = $('studioImage');
    const meta = $('previewMeta');
    const prompt = $('previewPrompt');
    $('previewBody').scrollTop = 0;
    $('previewLoras').replaceChildren();
    $('copyPreviewPrompt').disabled = true;
    prompt.textContent = 'Загрузка…';
    galleryUI.renderFrameMeta(p, null, meta, image);
    try {
      const item = await call('picture', p);
      if (version !== infoVersion) return;
      galleryUI.renderFrameMeta(p, item, meta, image);
      if (!image.complete) {
        image.addEventListener(
          'load',
          () => {
            if (version === infoVersion) galleryUI.renderFrameMeta(p, item, meta, image);
          },
          { once: true }
        );
      }
      galleryUI.renderFrameLoras(item, $('previewLoras'));
      prompt.textContent = item.prompt || 'Файл промпта не найден.';
      $('copyPreviewPrompt').disabled = !item.prompt;
    } catch (e) {
      if (version === infoVersion) prompt.textContent = e.message;
    }
  }
  details.onbeforetoggle = (e) => {
    if (e.newState === 'open') showInfo(frameList[frameIndex]);
    else ++infoVersion;
  };
  $('copyPreviewPrompt').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('previewPrompt').textContent);
      host.notify('Промпт скопирован');
    } catch {
      host.notify('Выделите текст промпта и нажмите Ctrl+C.');
    }
  };
  let pendingPass = '';
  $('finishPass').onclick = async () => {
    const button = $('finishPass');
    const pass = button.dataset.pass;
    if (!pass || button.disabled) return;
    pendingPass = pass;
    button.disabled = true;
    button.textContent = 'Завершаю…';
    try {
      await call('task/finish-pass', { pass_id: pass });
    } catch (e) {
      host.notify(e.message);
    } finally {
      if (pendingPass === pass) pendingPass = '';
      poll();
    }
  };
  $('emptyGallery').onclick = () => openGallery();
  $('frameEdit').onclick = () => ui.retouch.fromPicture(frameList[frameIndex]);
  $('frameUpscale').onclick = () => openUpscale(frameList[frameIndex]);
  $('frameReference').onclick = () => {
    const frame = frameList[frameIndex];
    if (frame) cardDeck.saveReference(frame);
  };
  $('frameGallery').onclick = () => openGallery('all', false, frameKey(frameList[frameIndex]));
  $('frameTrash').onclick = () => {
    const frame = frameList[frameIndex];
    if (frame && !stage.classList.contains('showLive'))
      movePreviewFrame({ ...frame, number: frameIndex + 1 });
  };
  async function movePreviewFrame(frame, restore = false) {
    if (galleryUI.pictureBusy) return;
    galleryUI.pictureBusy = true;
    $('frameTrash').disabled = true;
    try {
      await call(restore ? 'picture/restore' : 'picture/trash', { series: frame.series, file: frame.file });
      if (restore) {
        clearUndo();
        restoreFrame = frameKey(frame);
      } else offerUndo(frame, () => movePreviewFrame(frame, true));
      await refreshStage();
    } catch (e) {
      host.notify(e.message);
    } finally {
      galleryUI.pictureBusy = false;
      $('frameTrash').disabled = false;
    }
  }
  $('copySeed').onclick = async () => {
    const p = frameList[frameIndex];
    if (!p) return;
    try {
      await navigator.clipboard.writeText(seedOf(p));
      host.notify('Seed скопирован');
    } catch {
      host.notify('Seed ' + seedOf(p));
    }
  };
  const seedOf = (p) => p.file.split('_')[1].split('.')[0];
  function previewCamera(view) {
    // Offsets are fractions of the fitted image, independent of panel size and preview resolution.
    let scale = 1,
      x = 0,
      y = 0,
      pan = null,
      moved = false;
    function draw() {
      const limit = (scale - 1) / 2;
      x = Math.max(-limit, Math.min(limit, x));
      y = Math.max(-limit, Math.min(limit, y));
      view.style.setProperty('--preview-transform', `translate(${x * 100}%,${y * 100}%) scale(${scale})`);
      view.classList.toggle('magnified', scale > 1);
    }
    function stopPan() {
      if (pan && view.hasPointerCapture(pan.id)) view.releasePointerCapture(pan.id);
      pan = null;
      view.classList.remove('panning');
    }
    function zoomTo(value, point) {
      const next = Math.max(1, Math.min(5, value));
      if (next === scale) return;
      stopPan();
      const rect = view.querySelector('img')?.getBoundingClientRect();
      if (rect?.width && rect.height) {
        // Keep the pixel under the pointer (or the viewport centre for +/-) in place.
        const box = view.getBoundingClientRect();
        const px = point ? point.clientX : box.left + box.width / 2;
        const py = point ? point.clientY : box.top + box.height / 2;
        x += ((px - rect.left) / rect.width - 0.5) * (scale - next);
        y += ((py - rect.top) / rect.height - 0.5) * (scale - next);
      }
      scale = next;
      draw();
      syncZoomTools();
    }
    view.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || !e.deltaY || e.target.tagName !== 'IMG' || !e.target.naturalWidth) return;
        e.preventDefault();
        zoomTo(scale - Math.sign(e.deltaY) * 0.25, e);
      },
      { passive: false }
    );
    view.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0 || e.target.tagName !== 'IMG') return;
      moved = false;
      if (scale === 1) return;
      const rect = e.target.getBoundingClientRect();
      pan = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        width: rect.width / scale,
        height: rect.height / scale,
      };
      view.setPointerCapture(e.pointerId);
      view.classList.add('panning');
    };
    view.onpointermove = (e) => {
      if (!pan || pan.id !== e.pointerId) return;
      const dx = e.clientX - pan.x,
        dy = e.clientY - pan.y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      x += dx / pan.width;
      y += dy / pan.height;
      pan.x = e.clientX;
      pan.y = e.clientY;
      draw();
    };
    view.onpointerup =
      view.onpointercancel =
      view.onlostpointercapture =
        (e) => {
          if (pan?.id === e.pointerId) stopPan();
        };
    view.ondblclick = () => {
      if (!moved) $('stageExpand').click();
    };
    return {
      get scale() {
        return scale;
      },
      zoomTo,
    };
  }
  const frameCamera = previewCamera($('imageScroll')),
    liveCamera = previewCamera($('liveCanvas'));
  function activeCamera() {
    return $('liveCanvas').hidden ? frameCamera : liveCamera;
  }
  function syncZoomTools() {
    const camera = activeCamera(),
      scale = camera.scale;
    const visible = camera === liveCamera ? !!$('liveCanvas').querySelector('img') : !$('imageScroll').hidden;
    for (const id of ['studioZoomOut', 'studioZoomIn', 'fitImage']) $(id).hidden = !visible;
    $('fitImage').textContent = scale === 1 ? 'Вписать' : Math.round(scale * 100) + '%';
    $('studioZoomOut').disabled = scale === 1;
    $('studioZoomIn').disabled = scale === 5;
  }
  $('studioZoomOut').onclick = () => activeCamera().zoomTo(activeCamera().scale - 0.25);
  $('studioZoomIn').onclick = () => activeCamera().zoomTo(activeCamera().scale + 0.25);
  $('fitImage').onclick = () => activeCamera().zoomTo(1);
  $('stageExpand').onclick = () => document.body.classList.toggle('viewOnly');
  $('foldEditor').onclick = () => document.body.classList.add('noEditor');
  $('showEditor').onclick = () => document.body.classList.remove('noEditor', 'viewOnly');
  $('showSettings').onclick = () => document.body.classList.remove('noSettings', 'viewOnly');
  // The video library replaces the preview, so keep the same restore controls in its header.
  function placePanelButtons() {
    const head =
      studioModeIndex === 3 && !$('vidResults').hidden ? $('vidRecent').parentElement : $('stageHead');
    if ($('showEditor').parentElement === head) return;
    head.prepend($('showEditor'));
    head.append($('showSettings'));
  }
  new MutationObserver(placePanelButtons).observe($('vidResults'), {
    attributes: true,
    attributeFilter: ['hidden'],
  });
  function updateLiveView() {
    const show = !!liveFrame && following;
    stage.classList.toggle('showLive', show);
    if (show) details.hidePopover();
    $('liveTitle').hidden = $('liveCanvas').hidden = $('liveStatus').hidden = !show;
    syncZoomTools();
    $('liveTitle').textContent = 'Кадр ' + (frameList.length + 1);
    $('followLive').hidden = following || !liveFrame;
    $('stageBack').disabled = show ? !frameList.length : frameIndex <= 0;
    $('stageNext').disabled = show || (frameIndex === frameList.length - 1 && !liveFrame);
  }
  function clearLive() {
    if (!liveFrame) return;
    liveFrame = liveRevision = '';
    $('liveCanvas').replaceChildren();
    updateLiveView();
  }
  function renderLive(m, series) {
    const current = Math.min(m.frame_number || series.done + 1, series.total);
    const key = [m.job?.id, m.series, current, m.pass_number].join('/');
    const step = m.live || {},
      hasSteps = step.total > 0;
    const hires = m.hires_only || m.pass_number === 2 || step.phase === 'ComfyUI · Upscale';
    if (liveFrame !== key) {
      liveFrame = key;
      liveRevision = '';
      liveCamera.zoomTo(1);
      $('liveCanvas').replaceChildren();
    }
    $('livePhase').textContent =
      m.kind === 'upscale' || hires ? 'Upscale' : m.pass_number === 1 ? 'Первый проход' : 'Генерация';
    const finish = $('finishPass');
    const first = m.spec && !hires;
    finish.hidden = !step.pass_id;
    finish.dataset.pass = step.pass_id || '';
    finish.disabled = !!step.finishing || pendingPass === step.pass_id;
    finish.textContent = finish.disabled ? 'Завершаю…' : first ? 'Перейти к Upscale' : 'Завершить кадр';
    finish.title = first
      ? 'Завершить первый проход на ближайшем шаге и начать Upscale'
      : 'Сохранить кадр на ближайшем шаге и продолжить очередь';
    $('liveEta').textContent = step.eta && !finish.disabled ? '≈ ' + timeLabel(step.eta) : '';
    $('liveStep').textContent = hasSteps
      ? 'Шаг ' + step.done + ' из ' + step.total
      : step.phase === 'decode'
        ? 'Декодирование…'
        : 'Подготовка…';
    $('livePercent').textContent = hasSteps ? Math.round((step.done / step.total) * 100) + '%' : '';
    if (hasSteps) {
      $('liveBar').max = step.total;
      $('liveBar').value = step.done;
    } else $('liveBar').removeAttribute('value');
    updateLiveView();
    const canvas = $('liveCanvas');
    if (!canvas.querySelector('img'))
      canvas.textContent = hasSteps ? 'Формирование изображения…' : 'Подготовка кадра…';
    if (!following || !step.preview || step.preview === liveRevision) return;
    const revision = (liveRevision = step.preview);
    const image = new Image();
    image.draggable = false;
    image.alt = 'Промежуточный кадр';
    image.src = '/preview/' + ui.token + '/' + revision;
    image
      .decode()
      .then(() => {
        if (liveFrame !== key || liveRevision !== revision) return;
        image.style.setProperty('--preview-ratio', image.naturalWidth / image.naturalHeight);
        canvas.replaceChildren(image);
        syncZoomTools();
      })
      .catch(() => {
        if (liveRevision === revision) liveRevision = '';
      });
  }
  function followGeneration() {
    following = true;
    selectFrame(frameList.length - 1);
    refreshStage();
  }
  $('followLive').onclick = followGeneration;
  const strip = $('studioStrip');
  const track = $('stripTrack');
  strip.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY) || strip.scrollWidth <= strip.clientWidth)
        return;
      e.preventDefault();
      let distance = e.deltaY;
      if (e.deltaMode === WheelEvent.DOM_DELTA_LINE) distance *= 16;
      if (e.deltaMode === WheelEvent.DOM_DELTA_PAGE) distance *= strip.clientWidth;
      strip.scrollLeft += distance;
    },
    { passive: false }
  );
  strip.addEventListener('scroll', () => renderStrip());
  new ResizeObserver(() => renderStrip(true)).observe(strip);
  function stripTile(index) {
    const tile = document.createElement('button');
    tile.dataset.index = index;
    tile.dataset.key = frameKey(frameList[index]);
    tile.style.setProperty('--index', index);
    const thumb = new Image();
    thumb.alt = 'Кадр ' + (index + 1);
    setThumbnail(thumb, frameList[index]);
    const label = document.createElement('span');
    label.textContent = index + 1;
    tile.append(thumb, label);
    tile.onclick = () => selectFrame(index, true);
    return tile;
  }
  function renderStrip(center = false) {
    const count = frameList.length;
    const width = strip.clientWidth;
    if (!count || !width) return;
    // Keep the full scroll range, but load only visible thumbnails and a small buffer.
    const step = track.getBoundingClientRect().width / count;
    if (center) strip.scrollLeft = track.offsetLeft + (frameIndex + 0.5) * step - width / 2;
    const left = strip.scrollLeft - track.offsetLeft;
    const first = Math.max(0, Math.floor(left / step) - 2);
    const end = Math.min(count, Math.ceil((left + width) / step) + 2);
    for (const tile of [...track.children]) {
      const i = Number(tile.dataset.index);
      if (i < first || i >= end || tile.dataset.key !== frameKey(frameList[i])) tile.remove();
    }
    for (let i = first; i < end; i++) {
      let tile = track.children[i - first];
      if (Number(tile?.dataset.index) !== i) tile = track.insertBefore(stripTile(i), tile || null);
      const current = String(i === frameIndex);
      if (tile.getAttribute('aria-current') !== current) tile.setAttribute('aria-current', current);
    }
  }
  function selectFrame(index, manual = false) {
    const p = frameList[index];
    if (manual && p) following = !liveFrame && index === frameList.length - 1;
    frameIndex = p ? index : -1;
    for (const id of ['frameTools', 'imageScroll', 'studioStrip', 'stageBack', 'stageNext'])
      $(id).hidden = !p;
    $('stageEmpty').hidden = !!p;
    $('stageTitle').textContent = p ? 'Кадр ' + (index + 1) + ' из ' + frameList.length : 'Предпросмотр';
    const img = $('studioImage');
    if (!p) {
      details.hidePopover();
      frameCamera.zoomTo(1);
      track.replaceChildren();
      img.removeAttribute('src');
      updateLiveView();
      return;
    }
    updateLiveView();
    $('previewSeed').textContent = 'Seed ' + seedOf(p);
    const src = pictureUrl(p);
    if (img.getAttribute('src') !== src) {
      $('imageSize').textContent = '';
      frameCamera.zoomTo(1);
      img.onload = () => {
        img.style.setProperty('--preview-ratio', img.naturalWidth / img.naturalHeight);
        $('imageSize').textContent = img.naturalWidth + ' × ' + img.naturalHeight;
      };
      img.onerror = () => {
        $('imageSize').textContent = 'Кадр недоступен';
      };
      img.src = src;
    }
    if (details.matches(':popover-open') && infoKey !== frameKey(p)) showInfo(p);
    track.style.setProperty('--count', frameList.length);
    renderStrip(true);
  }
  $('stageBack').onclick = () =>
    selectFrame(liveFrame && following ? frameList.length - 1 : frameIndex - 1, true);
  $('stageNext').onclick = () =>
    frameIndex === frameList.length - 1 ? followGeneration() : selectFrame(frameIndex + 1, true);
  document.addEventListener('keydown', (e) => {
    if (studioModeIndex === 4) return;
    if (e.key === 'Escape' && document.querySelector(':popover-open')) return;
    if (document.querySelector('dialog[open]') || e.target.matches('input,textarea,select,[contenteditable]'))
      return;
    if (e.key === 'Escape') {
      document.body.classList.remove('viewOnly', 'noEditor', 'noSettings');
      parent.remember('noEditor', false);
      parent.remember('noSettings', false);
    }
    if (
      e.key === 'Delete' &&
      !e.repeat &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.isComposing &&
      (stage.contains(e.target) || e.target === document.body) &&
      $('frameTrash').getClientRects().length
    ) {
      e.preventDefault();
      $('frameTrash').click();
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (!stage.contains(e.target) && e.target !== document.body) return;
      e.preventDefault();
      $(e.key === 'ArrowLeft' ? 'stageBack' : 'stageNext').click();
    }
  });
  function resetStage() {
    ++frameVersion;
    tabRevision = 0;
    clearLive();
    frameList = [];
    following = true;
    selectFrame(-1);
    $('labOutput').hidden = $('labJump').hidden = true;
    if (ready) refreshStage();
  }
  async function refreshStage() {
    const id = ++frameVersion;
    try {
      const data = await call('studio/frames');
      if (id !== frameVersion) return;
      tabRevision = data.revision;
      if (data.error) host.notify('Не удалось сохранить ленту кадров. ' + data.error);
      if (data.lab) updateComparison(data.lab);
      const old = restoreFrame || frameKey(frameList[frameIndex]);
      const restoring = !!restoreFrame;
      if (restoreFrame) {
        following = false;
        restoreFrame = '';
      }
      const next = data.frames;
      if (
        !restoring &&
        next.length === frameList.length &&
        next.every((p, i) => frameKey(p) === frameKey(frameList[i]))
      )
        return;
      frameList = next;
      const keep = following ? -1 : next.findIndex((p) => frameKey(p) === old);
      if (!following && !restoring && keep < 0 && next.length && frameIndex >= 0) {
        selectFrame(Math.min(frameIndex, next.length - 1), true);
        return;
      }
      if (keep < 0) following = true;
      selectFrame(following ? next.length - 1 : keep);
    } catch (e) {
      if (id === frameVersion && host.active()) host.notify(e.message);
    }
  }
  $('gallery').addEventListener('close', refreshStage);

  const settingsHead = build(
    'div',
    'settingsHead',
    `
 <h2 id="settingsTitle">Параметры генерации</h2>
 <button id="foldSettings" data-glyph="panelR" title="Скрыть параметры"></button>`,
    $('settings')
  );
  $('settings').prepend(settingsHead);
  // Separators stay fixed when a column scrolls.
  const panelMin = { left: 324, right: 288, rt: 252 },
    panelGrips = {};
  let panelDrag = null;
  const rtToggle = $('rtTogglePanel');
  rtToggle.append(host.icon('panelR'));
  function hideTools(hidden) {
    $('rtPanel').hidden = hidden;
    rtToggle.title = hidden ? 'Показать панель инструментов' : 'Скрыть панель инструментов';
    rtToggle.setAttribute('aria-label', rtToggle.title);
    rtToggle.setAttribute('aria-expanded', String(!hidden));
  }
  rtToggle.onclick = () => {
    hideTools(!$('rtPanel').hidden);
    parent.remember('rtPanelHidden', $('rtPanel').hidden);
  };
  function sizePanels() {
    const defaultWidth =
      innerWidth <= 900 ? 252 : Math.round(Math.min(348, Math.max(264, innerWidth * 0.26)));
    const desired =
      panelDrag?.side === 'rt' ? panelDrag.value : (parent.readPref('rtPanelWidth') ?? defaultWidth);
    const limit = Math.max(panelMin.rt, innerWidth - 400);
    const width = Math.min(limit, Math.max(panelMin.rt, desired));
    $('retouch').style.setProperty('--rt-width', width + 'px');
    panelGrips.rt.setAttribute('aria-valuenow', width);
    panelGrips.rt.setAttribute('aria-valuemax', limit);
    if (innerWidth <= 960) return;
    const widths = host.panelWidths;
    const compact = innerWidth <= 1100;
    const left = widths.left ?? (compact ? 344 : Math.min(536, Math.max(372, innerWidth * 0.27)));
    const right = widths.right ?? (compact ? 300 : Math.min(392, Math.max(316, innerWidth * 0.212)));
    const available = innerWidth - 312;
    const extra = Math.max(0, available - panelMin.left - panelMin.right);
    const demand = Math.max(0, left - panelMin.left) + Math.max(0, right - panelMin.right);
    const ratio = demand > extra ? extra / demand : 1;
    const sizes = {
      left: panelMin.left + Math.floor(Math.max(0, left - panelMin.left) * ratio),
      right: panelMin.right + Math.floor(Math.max(0, right - panelMin.right) * ratio),
    };
    for (const side of ['left', 'right']) {
      const grip = panelGrips[side];
      grip.scaled = ratio < 1;
      const max = Math.min(3200, available - sizes[side === 'left' ? 'right' : 'left']);
      const value =
        panelDrag?.side === side ? Math.max(panelMin[side], Math.min(max, panelDrag.value)) : sizes[side];
      document.body.style.setProperty('--width-' + side, value + 'px');
      grip.setAttribute('aria-valuenow', value);
      grip.setAttribute('aria-valuemax', max);
    }
  }
  for (const [side, id, label, hiddenKey, restore] of [
    ['left', 'workspace', 'редактора', 'noEditor', 'showEditor'],
    ['right', 'settings', 'параметров', 'noSettings', 'showSettings'],
    ['rt', 'rtPanel', 'инструментов', 'rtPanelHidden', 'rtTogglePanel'],
  ]) {
    const grip = (panelGrips[side] = document.createElement('div')),
      sign = side === 'left' ? 1 : -1;
    const hide = (hidden) => {
      if (side === 'rt') hideTools(hidden);
      else document.body.classList.toggle(hiddenKey, hidden);
    };
    grip.className = 'widthGrip';
    grip.id = side + 'Grip';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-controls', id);
    grip.setAttribute('aria-label', 'Ширина панели ' + label);
    grip.setAttribute('aria-valuemin', panelMin[side]);
    grip.title = 'Потяните к краю, чтобы скрыть панель. Двойной щелчок или Home — исходная ширина.';
    $(id).parentElement.append(grip);
    const current = () => Number(grip.getAttribute('aria-valuenow'));
    const save = (width) => {
      // When the window constrained both columns, keep the opposite edge where the user saw it.
      if (width != null && grip.scaled) {
        const other = side === 'left' ? 'right' : 'left';
        host.saveWidth(other, +panelGrips[other].getAttribute('aria-valuenow'));
      }
      if (side === 'rt') parent.remember('rtPanelWidth', width);
      else host.saveWidth(side, width);
      sizePanels();
    };
    grip.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary || panelDrag) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(e.pointerId);
      panelDrag = { side, id: e.pointerId, x: e.clientX, width: current(), value: current(), snapped: false };
      document.body.classList.add('sizingWidth');
      grip.classList.add('moving');
    };
    grip.onpointermove = (e) => {
      if (panelDrag?.id !== e.pointerId || panelDrag.side !== side) return;
      panelDrag.value = Math.round(panelDrag.width + sign * (e.clientX - panelDrag.x));
      const snapped = panelDrag.value < panelMin[side] - (panelDrag.snapped ? 8 : 24);
      if (snapped !== panelDrag.snapped) {
        panelDrag.snapped = snapped;
        hide(snapped);
      }
      if (snapped) return;
      sizePanels();
    };
    grip.onpointerup =
      grip.onpointercancel =
      grip.onlostpointercapture =
        (e) => {
          if (panelDrag?.id !== e.pointerId || panelDrag.side !== side) return;
          const { snapped, width } = panelDrag;
          panelDrag = null;
          const done = e.type === 'pointerup';
          if (snapped) {
            if (done) parent.remember(hiddenKey, true);
            else hide(false);
          }
          document.body.classList.remove('sizingWidth');
          grip.classList.remove('moving');
          if (done && !snapped && width !== current()) save(current());
          else sizePanels();
        };
    grip.ondblclick = () => save(null);
    grip.onkeydown = (e) => {
      if (panelDrag || !['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = (e.key === 'ArrowRight' ? 1 : -1) * sign * (e.shiftKey ? 64 : 16);
      if (e.key !== 'Home' && delta < 0 && current() <= panelMin[side]) {
        hide(true);
        parent.remember(hiddenKey, true);
        $(restore).focus({ preventScroll: true });
        return;
      }
      save(
        e.key === 'Home'
          ? null
          : Math.max(panelMin[side], Math.min(+grip.getAttribute('aria-valuemax'), current() + delta))
      );
    };
  }
  window.addEventListener('resize', sizePanels);
  sizePanels();
  $('foldSettings').onclick = () => document.body.classList.add('noSettings');
  new MutationObserver(() => syncShell()).observe($('engineNote'), { childList: true });
  $('amount').append($('test'));
  $('railScroll').append($('launchBlock'));
  $('settings').append($('railDock'));
  build(
    'div',
    'runBar',
    `
 <div id="launchActions">
 <button type="button" id="compactSettings" aria-controls="railScroll railDock" aria-expanded="false">Параметры</button>
 <button type="button" id="enqueue" data-glyph="play" disabled>
  <span id="launchLabel">Запустить</span><span id="launchAmount"></span>
 </button></div>`,
    $('settings')
  );
  $('runBar').prepend($('amount'), $('plainAmount'));
  const compact = matchMedia('(max-width: 960px)');
  const toggle = $('compactSettings');
  function dockSettings(open) {
    document.body.classList.toggle('dockedSettings', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Свернуть' : 'Параметры';
    if (open) $('railScroll').focus({ preventScroll: true });
  }
  toggle.onclick = () => dockSettings(!document.body.classList.contains('dockedSettings'));
  compact.addEventListener('change', () => dockSettings(false));
  document.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      document.body.classList.contains('dockedSettings') &&
      !document.querySelector('dialog[open],:popover-open')
    ) {
      dockSettings(false);
      toggle.focus({ preventScroll: true });
    }
  });
  const dismissDock = (event) => {
    if (
      document.body.classList.contains('dockedSettings') &&
      !event.target.closest('#settings,dialog,[popover]')
    )
      dockSettings(false);
  };
  document.addEventListener('pointerdown', dismissDock);
  document.addEventListener('focusin', dismissDock);
  for (const [selector, hint] of [
    [
      '#denoise,#plainDenoise,#labDenoise,#upscale-denoise',
      'Сила перерисовки. Например, при 0,25 обычно сохраняется больше деталей исходника, чем при 0,7.',
    ],
    ['#modelShift', 'Сдвиг расписания шума. Рекомендуемое значение зависит от модели.'],
  ])
    for (const field of document.querySelectorAll(selector)) {
      if (!field.title) field.title = hint;
    }
  $('enqueue').onclick = () => {
    if (!host.active() || !ready || document.querySelector('dialog[open]')) return;
    if (studioModeIndex === 4) return ui.retouch.run();
    if (studioModeIndex === 3) return videoUI.launch();
    $(['start', 'plainStart', 'labStart'][studioModeIndex]).click();
  };
  resizeBlock($('railDock'), 'текущая задача', 52);
  resizeBlock($('cardDock'), 'нижняя панель', 172, { fold: cardDeck.fold });
  // Keep form ownership explicit when the parameter sections move into the right column.
  for (const prefix of ['plain', 'lab']) {
    const panel = $(prefix + 'Params');
    for (const field of panel.querySelectorAll('input,textarea,select'))
      field.setAttribute('form', prefix + 'Form');
    $('launchBlock').before(panel, $(prefix + 'ModeBox'));
  }
  stage.after($('vidResults'));
  for (const id of editorIds) {
    const box = $(id),
      meta = box.closest('.editor').querySelector('.meta');
    box.title = meta.textContent.trim();
  }
  for (const id of ['err', 'plainError', 'labError', 'vidError', 'repeatError', 'themeNote']) {
    new MutationObserver(() => {
      if ($(id).textContent) host.notify($(id).textContent);
    }).observe($(id), { childList: true });
  }
  new MutationObserver(() => syncShell()).observe(document.body, {
    attributes: true,
    attributeFilter: ['open'],
    subtree: true,
  });
  document.addEventListener('input', (e) => {
    if (
      e.target.closest(
        '#manualPanel,#labPanel,#videoPanel,#plainParams,#plainModeBox,#labParams,#labModeBox,#launchBlock,#plainAmount'
      )
    )
      touched = true;
    syncShell();
  });
  document.addEventListener('change', () => queueMicrotask(() => syncShell()));
  document.addEventListener('pointerdown', () => parent.document.getElementById('queue').hidePopover());
  document.addEventListener('click', () => queueMicrotask(() => syncShell()));
  document.addEventListener(
    'invalid',
    (e) => {
      document.body.classList.remove('noSettings', 'noEditor', 'viewOnly');
      unfold(e.target);
    },
    true
  );

  // The first editor opens the saved project. Additional tabs start from the built-in
  // randomizer form, even when the user switches to it from another generation mode.
  let randomizerDefaults = host.draft?.randomizerDefaults ?? (!host.first && !host.draft?.form);
  let restoreFrame = '';
  const tabText = [
    'batchOverride',
    ...plainPositiveIds,
    'plainNeg',
    'plainOverride',
    'labPrompt',
    'labNeg',
    'labOverride',
    'vidPrompt',
    'vidNegative',
  ];
  function tabSnapshot() {
    const form = projectForm();
    const refs = {};
    for (const name of ['plain', 'lab']) {
      if (sourceFrames[name])
        refs[name] = {
          picture: sourceFrames[name],
          label: $(name + 'Source').textContent,
          hidden: $(name + 'Ref').hidden,
        };
    }
    return {
      form,
      dirty: touched || dirty(form),
      engine: engineValues(),
      touched,
      randomizerDefaults,
      plainComposed: true,
      separateBase: true,
      simpleOrigin: ui.simpleOrigin,
      promptDrafts: structuredClone(ui.promptDrafts),
      promptCards: cardDeck.promptCards.snapshot(),
      ...ui.references.snapshot(),
      fields: Object.fromEntries([...generationFields, ...tabText].map((id) => [id, fieldValue($(id))])),
      loras: Object.fromEntries(
        [plainLoras, plainHiresLoras, labHiresLoras].map((panel) => [panel.id, readLoras(panel)])
      ),
      variants: Array.from($('labRows').children, readLoras),
      controls: [false, true].map((lab) => cnCards(null, lab).map((card) => card.draft())),
      ...labUI.snapshot(),
      refs,
      retouch: ui.retouch.snapshot(),
      video: videoUI.snapshot(),
      frame: restoreFrame || (!following ? frameKey(frameList[frameIndex]) : ''),
    };
  }
  async function restoreTab(draft) {
    if (draft?.fromReference) {
      ui.fillReference(draft.fromReference);
      touched = true;
      return;
    }
    if (draft?.fromTagger) {
      // Apply the transfer after the normal defaults, including the project's LoRA choices.
      const { prompt, negative, size } = draft.fromTagger;
      $('plainPrompt').value = prompt;
      setPlainView('');
      $('plainNeg').value = negative;
      if (size) {
        $('plainW').value = size.w;
        $('plainH').value = size.h;
        updateManualMode();
      }
      touched = true;
      return;
    }
    if (!draft?.form) return;
    restoreDrafts(draft.form);
    for (const id of [...generationFields, ...tabText]) restoreField($(id), draft.fields[id]);
    if (!draft.fields.batchMode) $('batchMode').value = draft.fields.enabled ? 'hires' : 'base';
    ui.promptTags.refresh('batchOverride');
    if (!draft.plainComposed) restoreLegacyPrompt();
    // Existing drafts with separate sections keep their original editor.
    const origin =
      draft.simpleOrigin === undefined
        ? plainBlocks.some((id) => $(id).value)
          ? null
          : ''
        : draft.simpleOrigin;
    if (origin !== null && !draft.separateBase) enterSimple(origin);
    else setPlainView(origin);
    cardDeck.promptCards.restore(draft.promptCards);
    ui.references.restore(draft.mossEdit, draft.kreaFace, draft.mossFace, draft.mossMode);
    for (const panel of [plainLoras, plainHiresLoras, labHiresLoras])
      initLoras(panel, draft.loras[panel.id] || []);
    $('labRows').replaceChildren();
    for (const entries of draft.variants) addVariant(entries);
    for (const lab of [false, true]) {
      const list = cnField('List', lab);
      for (const card of cnCards(null, lab)) card.dispose();
      list.replaceChildren();
      cnTargets[+lab] = null;
      for (const config of draft.controls[+lab]) cnAddCard(config, null, null, lab);
      cnSummary(lab);
    }
    for (const name of ['plain', 'lab']) {
      const ref = draft.refs[name];
      if (!ref) continue;
      if (name === 'plain') {
        ui.showPlainSource(ref.picture, ref.label);
        $('plainRef').hidden = ref.hidden;
        continue;
      }
      sourceFrames[name] = ref.picture;
      $(name + 'Ref').hidden = $(name + 'Thumb').hidden = ref.hidden;
      $(name + 'Thumb').src = pictureUrl(ref.picture);
      $(name + 'Source').textContent = ref.label;
    }
    labUI.restore(draft);
    restoreFrame = draft.frame || '';
    touched = draft.touched;
    await videoUI.restore(draft.video);
    await ui.retouch.restore(draft.retouch);
    refresh();
    refreshInherited();
    refreshPlainCount();
    updateManualMode();
    setLabStage($('labOnly').checked);
    refreshCounts();
    scheduleValidation();
    markChanges();
  }
  function syncLayout() {
    $('showHints').checked = parent.readPref('showHints', true);
    hideTools(parent.readPref('rtPanelHidden', false));
    sizePanels();
    for (const [key, height] of host.blockHeights) {
      if (height === null) savedHeights.delete(key);
      else savedHeights.set(key, height);
      heightRenderers.get(key)?.(height);
    }
    for (const [id, set] of foldRenderers)
      set(parent.readPref('fold.' + id, $(id).classList.contains('folded')));
    for (const key of ['noEditor', 'noSettings'])
      document.body.classList.toggle(key, parent.readPref(key, false));
    for (const [el, id] of sharedDetails) el.open = parent.readPref('open.' + id, el.open);
    for (const [id, button] of [
      ['frameInfo', 'togglePrompt'],
      ['filmstrip', 'toggleStrip'],
    ]) {
      $(id).hidden = parent.readPref('hidden.' + id, $(id).hidden);
      $(button).setAttribute('aria-expanded', String(!$(id).hidden));
    }
    for (const lab of [false, true]) {
      const opened = parent.readPref('open.' + cnField('List', lab).id, []);
      cnCards(null, lab).forEach((el, i) => {
        if (opened[i] != null) el.open = opened[i];
      });
    }
    cardDeck.syncView();
  }
  for (const name of ['input', 'change', 'click']) document.addEventListener(name, host.changed, true);

  const sharedDetails = new Map();
  // Keep presentation preferences and the other generation modes independent.
  const uiFields = [
    'showHints',
    'labColumns',
    'upscale-scale',
    'upscale-denoise',
    'upscale-refine',
    'upscale-upscaler',
    'poseBlend',
    'poseDepth',
    'poseMove',
    'poseFace',
    'poseHands',
    'poseFormat',
    'libKind',
  ];
  const randomizerFields = [...formFields, 'batchReplace', 'randomizeLoras'];
  const generationFields = [
    ...randomizerFields,
    'cnEnabled',
    'cnAuto',
    'labCnEnabled',
    'labCnAuto',
    'plainW',
    'plainH',
    'plainSteps',
    'plainGuidance',
    'plainCount',
    'plainMode',
    'plainScale',
    'plainDenoise',
    'plainRefine',
    'plainUpscaler',
    'plainReplace',
    'plainSeed',
    'labW',
    'labH',
    'labSteps',
    'labGuidance',
    'labMode',
    'labScale',
    'labDenoise',
    'labRefine',
    'labUpscaler',
    'labReplace',
    'labOnly',
    'labReference',
    'labSeed',
    'vidProfile',
    'vidSize',
    'vidFrames',
    'vidFps',
    'vidSteps',
    'vidCfg',
    'vidStrength',
    'vidSeed',
  ];
  const prefKey = (id) => 'generation.' + (host.projectId || 'default') + '.' + id;
  const loraPrefs = [globalLoras, hiresLoras, plainLoras, plainHiresLoras, labHiresLoras];
  const fieldValue = (el) => (el.type === 'checkbox' ? el.checked : el.value);
  function saveControlPref(el) {
    if (uiFields.includes(el.id)) parent.remember(el.id, fieldValue(el));
    if (generationFields.includes(el.id) && el.validity.valid)
      parent.remember(prefKey(el.id), fieldValue(el));
    if (el.closest('#formatOptions') || el.id === 'randomSize')
      parent.remember(prefKey('sizePool'), formatData().size_pool);
  }
  function restoreField(el, value) {
    if (value == null) return;
    if (el.type === 'checkbox') el.checked = value === true;
    else if (el.hasAttribute('data-upscaler')) {
      // Older projects used a free-text field. An empty value meant latent.
      const saved = String(value).trim();
      if (saved.startsWith('model:') && ![...el.options].some((o) => o.value === saved)) {
        const missing = new Option(saved.slice(6) + ' · недоступно', saved);
        el.append(missing);
      }
      el.value = saved.startsWith('model:') ? saved : saved.toLowerCase();
      if (el.selectedIndex < 0) el.value = 'latent';
    } else if (!el.options || [...el.options].some((o) => o.value === value)) el.value = value;
  }
  function copyPreferences(previous) {
    for (const id of [
      ...generationFields,
      'videoMode',
      'variants',
      'cnList',
      'labCnList',
      ...loraPrefs.map((el) => el.id),
    ]) {
      const value = parent.readPref('generation.' + (previous || 'default') + '.' + id);
      if (value !== undefined) parent.remember(prefKey(id), value);
    }
  }
  function rememberControlSettings(lab) {
    const cards = cnCards(null, lab).map((card) => {
      const { map, source, ...settings } = card.draft();
      return { ...settings, open: card.open };
    });
    parent.remember(prefKey(cnField('List', lab).id), cards);
    saveControlPref(cnField('Enabled', lab));
  }
  function restorePreferences() {
    const pristine = !dirty();
    galleryUI.mode = parent.readPref('galleryMode', 'all');
    if (!ui.plainInitialized) fillManual({});
    for (const id of uiFields) restoreField($(id), parent.readPref(id));
    for (const id of generationFields) {
      if (randomizerDefaults && randomizerFields.includes(id)) continue;
      let value = parent.readPref(prefKey(id));
      if (id === 'batchMode' && value == null && parent.readPref(prefKey('enabled'))) value = 'hires';
      restoreField($(id), value);
    }
    for (const lab of [false, true]) {
      const list = cnField('List', lab),
        cards = parent.readPref(prefKey(list.id));
      if (Array.isArray(cards)) {
        for (const card of cnCards(null, lab)) card.dispose();
        list.replaceChildren();
        cnTargets[+lab] = null;
        for (const settings of cards) cnAddCard(settings, null, null, lab).open = settings.open;
        cnSummary(lab);
      }
      list.addEventListener('change', () => rememberControlSettings(lab));
      list.addEventListener('click', (e) => {
        if (e.target.closest('summary'))
          setTimeout(
            () =>
              parent.remember(
                'open.' + list.id,
                cnCards(null, lab).map((c) => c.open)
              ),
            0
          );
      });
    }
    const pool = parent.readPref(prefKey('sizePool'));
    if (pool && !randomizerDefaults) restoreFormats(pool);
    for (const panel of loraPrefs) {
      if (randomizerDefaults && (panel === globalLoras || panel === hiresLoras)) continue;
      const entries = parent.readPref(prefKey(panel.id));
      if (Array.isArray(entries)) initLoras(panel, entries);
    }
    for (const entries of parent.readPref(prefKey('variants'), [])) addVariant(entries);
    for (const details of document.querySelectorAll('details')) {
      if (details.closest('.sceneRow,.labVariant,.cnCard,#dexPage,#modelCatalog')) continue;
      const id = details.id || details.parentElement.id;
      if (!id) continue;
      sharedDetails.set(details, id);
      details
        .querySelector('summary')
        ?.addEventListener('click', () => setTimeout(() => parent.remember('open.' + id, details.open), 0));
    }
    videoUI.restoreMode(parent.readPref(prefKey('videoMode'), $('vidText').disabled ? 'image' : 'text'));
    refresh();
    refreshInherited();
    refreshPlainCount();
    updateManualMode();
    setLabStage($('labOnly').checked);
    refreshCounts();
    if (pristine) ui.savedForm = JSON.stringify(projectForm());
  }
  document.addEventListener('input', (e) => saveControlPref(e.target));
  document.addEventListener('change', (e) => {
    saveControlPref(e.target);
    if (e.target.id === 'vidProfile') {
      for (const id of ['vidSize', 'vidFrames', 'vidFps', 'vidCfg', 'vidSteps']) saveControlPref($(id));
      parent.remember(prefKey('videoMode'), $('vidImage').ariaPressed === 'true' ? 'image' : 'text');
    }
  });
  function storeLoraPreferences(target) {
    for (const panel of loraPrefs)
      if (panel.contains(target)) parent.remember(prefKey(panel.id), readLoras(panel));
    if (target === globalLoras) parent.remember(prefKey(hiresLoras.id), readLoras(hiresLoras));
    if (target.closest('#labRows,#labAdd,#labOptions'))
      parent.remember(prefKey('variants'), Array.from($('labRows').children, readLoras));
  }
  document.addEventListener('input', (e) => storeLoraPreferences(e.target));
  document.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    if (['foldEditor', 'foldSettings', 'showEditor', 'showSettings'].includes(button.id)) {
      for (const key of ['noEditor', 'noSettings'])
        parent.remember(key, document.body.classList.contains(key));
    }
    if (button.id === 'vidText' || button.id === 'vidImage')
      parent.remember(prefKey('videoMode'), button.id === 'vidText' ? 'text' : 'image');
    if (button.id === 'labRoll') saveControlPref($('labSeed'));
    if (button.id === 'plainReset') {
      saveControlPref($('cnAuto'));
      parent.remember(prefKey(plainLoras.id), []);
      rememberControlSettings(false);
    }
  });
  document.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('.hintButton,.hintPopup')) return;
      const owner = e.target.closest(
        '#labOptions,#labAdd,#labRows,#globalLoras,#hiresLoras,#plainLoras,#plainHiresLoras,#labHiresLoras'
      );
      if (owner) queueMicrotask(() => storeLoraPreferences(owner));
    },
    true
  );

  return {
    host,
    syncShell,
    resetStage,
    restoreField,
    deferredModels,
    showProjects,
    get randomizerDefaults() {
      return randomizerDefaults;
    },
    set randomizerDefaults(value) {
      randomizerDefaults = value;
    },
    copyPreferences,
    randomizerFields,
    saveControlPref,
    prefKey,
    projectsDialog,
    studioTask,
    get liveFrame() {
      return liveFrame;
    },
    followGeneration,
    seedOf,
    get frameIndex() {
      return frameIndex;
    },
    studioMode,
    rememberControlSettings,
    get ready() {
      return ready;
    },
    restorePreferences,
    restoreTab,
    tabText,
    studioReady,
    get studioModeIndex() {
      return studioModeIndex;
    },
  };
}
