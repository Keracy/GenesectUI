import { testRetouch } from './retouch.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { checkScripts } from './check-js.mjs';

const url = process.argv[2];
await checkScripts(url, process.argv[3]);
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', (e) => {
    console.error(e.stack);
    errors.push(e.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text().slice(0, 250));
  });
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push([r.status(), new URL(r.url()).pathname.split('/')[1]]);
  });
  await page.goto(url);
  const frames = page.locator('#pages iframe');
  const editor = page.frameLocator('#pages iframe:not([hidden]):not([inert])');
  const tabs = page.locator('#tabs .tab');
  const mode = async (n) => {
    await page.locator('nav [data-mode="' + n + '"]').click();
    await editor.locator('body[data-mode="' + n + '"]').waitFor();
  };
  const ready = () => editor.locator('#studioImage').waitFor({ state: 'attached' });
  const fill = (selector, text) => editor.locator(selector).fill(text);
  await ready();
  await mode(1);
  const hint = (name) => editor.getByRole('button', { name: 'Подсказка «' + name + '»', exact: true });
  const popup = editor.getByRole('tooltip');
  for (const name of ['Базовый промпт', 'Негативный промпт', 'LoRA', 'ControlNet', 'Guidance', 'Seed']) {
    const help = hint(name);
    assert.ok(await help.isVisible(), name);
    assert.equal(await help.innerText(), '?');
    assert.ok(await help.evaluate((button) => button.popoverTargetElement.textContent.length > 40));
  }
  await hint('Guidance').hover();
  await popup.waitFor();
  assert.match(await popup.innerText(), /промпт/);
  await hint('Guidance').click();
  await editor.locator('.hintButton[aria-expanded=true]').waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await hint('LoRA').click();
  await popup.waitFor();
  assert.equal(await editor.locator('#plainLoras details').evaluate((panel) => panel.open), false);
  await hint('ControlNet').press('Enter');
  await popup.filter({ hasText: 'OpenPose' }).waitFor();
  assert.ok(await editor.locator('#plainControl.folded').isVisible());
  await editor.locator('#plainPrompt').click();
  await popup.waitFor({ state: 'hidden' });
  await page.route(url + '/model-catalog/access', (route) =>
    route.fulfill({ json: { saved: false, env: false, variable: 'TEST' } })
  );
  await page.route(url + '/model-catalog/search', (route) =>
    route.fulfill({ json: { items: [], cursor: '' } })
  );
  await page.locator('nav [data-action="modelCatalogOpen"]').click();
  const hub = editor.locator('#modelCatalog');
  const preset = hub.getByRole('tab', { name: 'Genesect Presets' });
  assert.equal(await hub.getByRole('tab').count(), 3);
  await hub.locator('#mcCivitai').press('ArrowLeft');
  assert.ok(await preset.evaluate((tab) => tab === document.activeElement));
  assert.equal(await preset.getAttribute('aria-selected'), 'false');
  await preset.press('Enter');
  const checkpoint = hub.locator('#pack-checkpoint');
  await checkpoint.waitFor();
  assert.equal(await hub.locator('#packArch').inputValue(), 'krea2');
  assert.equal(await checkpoint.locator('option').count(), 9);
  await checkpoint.selectOption('krea2_raw_bf16');
  assert.match(await hub.locator('#packHint').innerText(), /52.*3\.5/);
  await checkpoint.selectOption('krea2_turbo_mxfp8');
  assert.match(await hub.locator('#packHint').innerText(), /8.*CFG.*1/);
  await hub.locator('#mcHuggingFace').click();
  assert.ok(await hub.locator('#mcBody').isVisible());
  await preset.click();
  assert.equal(await checkpoint.inputValue(), 'krea2_turbo_mxfp8');
  await hub.locator('#packArch').selectOption('anima');
  await checkpoint.waitFor();
  assert.ok(await hub.locator('#packHint').isHidden());
  assert.equal(await checkpoint.locator('option').count(), 3);
  await hub.locator('#modelCatalogClose').click();
  // A tall prompt pushes the visually hidden LoRA legend below the viewport.
  const promptGrip = editor.locator('.heightGrip[aria-controls="plainPrompt"]');
  for (let i = 0; i < 10; i++) await promptGrip.press('Shift+ArrowDown');
  const scroll = await editor.locator('#workspace').evaluate((panel) => {
    panel.scrollTop = 0;
    const legend = panel.querySelector('#plainLoras legend');
    const belowViewport = legend.getBoundingClientRect().top > innerHeight;
    panel.scrollTop = 120;
    window.scrollTo(0, 120);
    return {
      belowViewport,
      panel: panel.scrollTop,
      page: window.scrollY,
      overflow: document.scrollingElement.scrollHeight - innerHeight,
    };
  });
  assert.deepEqual(scroll, { belowViewport: true, panel: 120, page: 0, overflow: 0 });
  await promptGrip.press('Home');
  await editor.locator('#workspace').evaluate((panel) => (panel.scrollTop = 0));
  // An installation upgraded from the shared Illustrious / NoobAI default.
  await page.evaluate(() => window.remember('qualityPrompt', 'old tags'));
  const settings = page.locator('nav [data-action="engineOpen"]');
  await settings.click();
  const section = (id) => editor.locator('#' + id + ' > summary');
  const dialog = editor.locator('#engineDialog');
  const settingsBounds = () =>
    dialog.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return { top, bottom, viewport: innerHeight };
    });
  const initialBounds = await settingsBounds();
  assert.ok(await editor.locator('#checkpoint').isVisible());
  const modelGroups = editor.locator('#checkpoint optgroup');
  await modelGroups.first().waitFor({ state: 'attached' });
  assert.deepEqual(await modelGroups.evaluateAll((groups) => groups.map((group) => group.label)), [
    'Anima',
    'Illustrious / NoobAI',
    'Krea 2',
    'MOSS-Image',
    'SDXL',
    'Другие',
  ]);
  assert.deepEqual(
    await editor
      .locator('#checkpoint optgroup[label="Krea 2"] option')
      .evaluateAll((opts) => opts.map((o) => o.value)),
    ['krea2_turbo.safetensors', 'portrait-v2.safetensors', 'Portrait-v10.safetensors']
  );
  assert.equal(await editor.locator('#checkpoint').inputValue(), 'waiIllustriousSDXL_v170.safetensors');
  await section('engineModel').press('Enter');
  assert.ok(await editor.locator('#checkpoint').isHidden());
  assert.deepEqual(await settingsBounds(), initialBounds);
  await section('engineModel').press('ArrowDown');
  await page.keyboard.press('Space');
  await section('engineMemory').click();
  const profile = editor.locator('#gpuProfile');
  assert.ok(await profile.isVisible());
  assert.ok(await editor.locator('#qualityPrompt').isVisible());
  assert.equal(await editor.locator('#qualityPrompt').inputValue(), 'old tags');
  assert.equal(await profile.inputValue(), 'standard');
  const persisted = page.waitForResponse(
    (r) => r.url() === url + '/layout/preferences' && r.request().postData()?.includes('gpuProfile')
  );
  await profile.selectOption('reserve');
  assert.ok((await persisted).ok());
  const showHints = dialog.getByRole('switch', { name: 'Подсказки к параметрам' });
  assert.ok(await showHints.isChecked());
  const hintsSaved = page.waitForResponse(
    (r) => r.url() === url + '/layout/preferences' && r.request().postDataJSON().changes.showHints === false
  );
  await showHints.uncheck();
  assert.ok((await hintsSaved).ok());
  assert.equal(await editor.locator('.hintButton:visible').count(), 0);
  await fill('#qualityPrompt', 'highres');
  await section('engineMemory').click();
  assert.match(await editor.locator('#memorySummary').textContent(), /4 ГБ/);
  await section('engineModel').click();
  assert.deepEqual(await settingsBounds(), initialBounds);
  await page.setViewportSize({ width: 1280, height: 600 });
  const compactBounds = await settingsBounds();
  assert.ok(compactBounds.top > 0 && compactBounds.bottom < compactBounds.viewport);
  const notes =
    'Коротко о выпуске\n\n## Генерация\n- **Серии** и `Upscale`\n- Нажмите «Завершить кадр».\n\n<img src=x>\n' +
    'Описание изменений. '.repeat(130);
  const release = { version: '0.3.1', date: '2026-12-23', notes };
  const update = {
    enabled: true,
    phase: 'available',
    channel: 'stable',
    version: '0.3.0',
    latest: release.version,
    auto: false,
    total: 5573412,
    done: 0,
    message: 'Доступна версия 0.3.1',
    notes,
    history: [release, { version: '0.3.0', date: '2026-12-22', notes: 'Старый формат\nВторая строка' }],
  };
  await page.route('**/updates/**', (route) => route.fulfill({ json: update }));
  await section('engineUpdateSettings').click();
  await editor.locator('#engineUpdates #upNotes h3').waitFor();
  assert.equal(await editor.locator('#upNotes li').count(), 2);
  assert.equal(await editor.locator('#upNotes code').textContent(), 'Upscale');
  assert.equal(await editor.locator('#upNotes img').count(), 0);
  assert.match(await editor.locator('#upNotes').textContent(), /<img src=x>/);
  assert.deepEqual(await settingsBounds(), compactBounds);
  assert.ok(await dialog.locator('.engineBody').evaluate((el) => el.scrollTop > 0));
  await section('engineUpdateSettings').click();
  await section('engineMobile').click();
  await editor.locator('#shareToggle').waitFor();
  await section('engineMobile').click();
  await section('engineOpenai').click();
  await editor.locator('#openaiKey').waitFor();
  await section('engineOpenai').click();
  await editor.locator('#engineClose').click();
  await page.locator('#updateVersion').click();
  const updates = page.locator('#updatesDialog');
  await updates.locator('#upHistory>summary').click();
  await updates.locator('#upHistory details summary').click();
  await updates.locator('#upHistory article p').waitFor();
  assert.equal(await updates.locator('#upHistory article').textContent(), update.history[1].notes);
  assert.ok(
    await updates.evaluate((el) => {
      const body = el.querySelector('.upScroll');
      return (
        body.scrollHeight > body.clientHeight &&
        el.scrollHeight <= el.clientHeight + 1 &&
        el.querySelector('#upInstall').getBoundingClientRect().bottom <= innerHeight
      );
    })
  );
  await updates.locator('#upCheck').click();
  await updates.locator('#upHistory details[open]').waitFor();
  await updates.locator('#upLater').click();
  await page.unroute('**/updates/**');
  await page.setViewportSize({ width: 1600, height: 950 });
  await fill('#plainPrompt', 'first draft');
  await fill('#plainBasePrompt', 'quality');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'first draft');
  await page.route(url + '/prompt/openai/access', (route) =>
    route.fulfill({ json: { saved: false, env: false, models: ['gpt-4.1'] } })
  );
  await editor.locator('[data-improve="plainPrompt"]').click();
  await editor.locator('#promptProvider [data-provider="openai"]').click();
  await editor.locator('#openaiManage').click();
  await editor.locator('#openaiKey:focus').waitFor();
  await editor.locator('#engineClose').click();
  await editor.locator('#improveClose').click();
  await page.unroute(url + '/prompt/openai/access');
  await page.locator('#add').click();
  await ready();
  await mode(1);
  assert.equal(await editor.locator('.hintButton:visible').count(), 0);
  assert.ok(await editor.locator('#plainBasePrompt').isVisible());
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), '');
  await editor.locator('#plainBuilder').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainBase').inputValue(), '');
  await fill('#plainBasePrompt', 'second draft');
  await fill('#plainBase', 'ink');
  await page.evaluate(() => window.saveSession());
  await page.reload();
  await ready();
  await settings.click();
  assert.ok(!(await showHints.isChecked()));
  await showHints.check();
  assert.ok(await editor.locator('[for=plainBasePrompt] + .hintButton').isVisible());
  assert.ok(await profile.isHidden());
  assert.ok(await editor.locator('#qualityPrompt').isVisible());
  assert.equal(await editor.locator('#qualityPrompt').inputValue(), 'highres');
  await section('engineMemory').click();
  assert.equal(await profile.inputValue(), 'reserve');
  await editor.locator('#engineClose').click();
  assert.equal(await tabs.count(), 2);
  assert.equal(await frames.count(), 1);
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'second draft');
  assert.equal(await editor.locator('#plainBase').inputValue(), 'ink');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'second draft, ink');
  await tabs.first().locator('button').last().click();
  await page.locator('#decisionCancel').click();
  assert.equal(await frames.count(), 1);
  await page.evaluate(() => window.saveSession());
  await tabs.first().locator('button').first().click();
  await ready();
  assert.equal(await frames.count(), 2);
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'quality');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'first draft');
  await mode(1);
  await fill('#plainPrompt', '');
  await editor.locator('#sceneTab').click();
  const garden = editor.locator('#plainSceneRows .deckEdit').filter({ hasText: 'Garden' });
  await garden.hover();
  const start = await garden.boundingBox();
  await page.mouse.down();
  const pointer = { x: start.x + start.width / 2, y: start.y - 20 };
  await page.mouse.move(pointer.x, pointer.y, { steps: 8 });
  const preview = editor.locator('.cardDragPreview');
  await preview.waitFor();
  assert.match(await preview.textContent(), /Garden/);
  const thumb = await preview.locator('.deckThumb').boundingBox();
  assert.ok(Math.abs(pointer.x - thumb.x - thumb.width / 2) < thumb.width / 2);
  assert.ok(Math.abs(pointer.y - thumb.y - thumb.height / 2) < thumb.height / 2);
  const pixel = preview.locator('canvas');
  assert.deepEqual(
    await pixel.evaluate((el) => [
      el.offsetWidth,
      el.offsetHeight,
      el.getContext('2d').getImageData(0, 0, 1, 1).data[3],
    ]),
    [1, 1, 0]
  );
  assert.equal(await editor.locator('.cardDragSource').count(), 1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await preview.waitFor({ state: 'detached' });
  assert.equal(await editor.locator('.cardDragSource,.cardDropTarget').count(), 0);
  await garden.dragTo(editor.locator('#plainPrompt'));
  await editor.locator('#sceneInsertText').waitFor();
  assert.equal(await editor.locator('.cardDragPreview,.cardDragSource,.cardDropTarget').count(), 0);
  await page.keyboard.press('Escape');
  await editor.locator('#sceneInsertText').waitFor({ state: 'hidden' });
  await garden.click();
  await editor.locator('#sceneInsertRoles select').selectOption({ label: 'purple' });
  assert.equal(await editor.locator('#sceneInsertText').inputValue(), 'purple flower');
  await editor.locator('#plainSceneAdd').click();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'purple flower');
  await editor.locator('#plainBuilder').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'quality');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'purple flower');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'quality, purple flower');
  await editor.locator('#plainSimple').click();
  await fill('#plainPrompt', 'sharp');
  await garden.press('Shift+Enter');
  await editor.locator('#sceneInsertRoles select').selectOption({ label: 'purple' });
  await editor.locator('#plainSceneAdd').click();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'sharp, purple flower');
  await editor.locator('#plainBuilder').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'quality');
  assert.equal(await editor.locator('#plainBase').inputValue(), '');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'sharp, purple flower');
  await editor.locator('#plainSceneBlock .promptCardSwitch').click();
  await fill('#plainScene', 'purple flower');
  await fill('#plainBasePrompt', 'highres');
  await fill('#plainBase', 'ink');
  await editor.locator('#plainSimple').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'ink, purple flower');
  await editor.locator('#plainBuilder').click();
  const owner = await editor
    .locator('body')
    .elementHandle()
    .then((body) => body.ownerFrame());
  const submitted = page.waitForResponse(url + '/manual/start');
  await editor.locator('#enqueue').click();
  const response = await submitted;
  assert.ok(response.ok());
  const request = response.request().postDataJSON();
  assert.equal(request.prompt, 'highres, ink, purple flower');
  assert.equal(request.base_prompt, 'highres');
  assert.deepEqual(request.prompt_parts, ['ink', '', 'purple flower']);
  const finish = editor.locator('#finishPass');
  const finishing = page.waitForResponse(url + '/task/finish-pass');
  await finish.click();
  assert.ok((await finishing).ok());
  assert.ok(await finish.isDisabled());
  await tabs.last().locator('button').first().click();
  assert.ok(await editor.locator('#finishPass').isHidden());
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'second draft, ink');
  const inactiveRequests = [];
  const monitor = (req) => {
    if (req.url() === url + '/task' && req.frame() === owner) inactiveRequests.push(req.url());
  };
  page.on('request', monitor);
  assert.ok((await page.request.get(url + '/finish-render')).ok());
  await page.locator('nav [data-action="galleryOpen"]').click();
  await editor
    .locator('#galleryGrid .thumb img')
    .first()
    .evaluate((img) => img.decode());
  await editor.locator('#closeGallery').click();
  assert.equal(await editor.locator('#studioImage[src]').count(), 0);
  page.off('request', monitor);
  assert.deepEqual(inactiveRequests, []);
  await tabs.first().locator('button').first().click();
  await editor.locator('#studioImage[src]').evaluate((img) => img.decode());
  assert.equal(await editor.locator('#studioImage').evaluate((img) => img.naturalWidth), 32);
  const info = editor.locator('#previewInfo');
  const infoPanel = editor.locator('#previewDetails');
  await info.locator('svg').click();
  await infoPanel.waitFor();
  await editor.locator('#previewPrompt').filter({ hasText: 'purple flower' }).waitFor();
  assert.match(await editor.locator('#previewMeta').textContent(), /Seed/);
  const bounds = await infoPanel.boundingBox();
  const trigger = await info.boundingBox();
  assert.ok(bounds.y + bounds.height <= trigger.y && Math.abs(bounds.x - trigger.x) < 2);
  await page.keyboard.press('Escape');
  await infoPanel.waitFor({ state: 'hidden' });
  await editor.locator('#previewSeed').click();
  assert.ok(await infoPanel.isHidden());
  await editor.locator('#frameReference').click();
  await editor.locator('#referenceImage[src]').evaluate((img) => img.decode());
  assert.match(await editor.locator('#referencePrompt').inputValue(), /purple flower/);
  await page.keyboard.press('Escape');
  await editor.locator('#referenceDialog').waitFor({ state: 'hidden' });
  const sizeLabel = editor.locator('#imageSize');
  if (await sizeLabel.isVisible()) {
    await sizeLabel.click();
    assert.ok(await infoPanel.isHidden());
  }
  await info.click();
  await infoPanel.locator('header button').click();
  await infoPanel.waitFor({ state: 'hidden' });
  await fill('#plainBasePrompt', 'custom quality, ');
  await editor.locator('#plainReset').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'custom quality, ');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'custom quality');
  assert.equal(await editor.locator('#plainBase').inputValue(), '');
  assert.equal(await editor.locator('#plainScene').inputValue(), '');
  await fill('#plainBase', 'ink');
  await editor.locator('#plainSimple').click();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'ink');
  await fill('#plainBasePrompt', 'edited quality');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'ink');
  await fill('#plainPrompt', 'new scene');
  await editor.locator('#plainBuilder').click();
  await editor.locator('#plainTransfer [value="restore"]').click();
  // The dialog applies the selection in its asynchronous close event.
  await editor.locator('#plainBuilder[aria-pressed="true"]').waitFor();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'edited quality, ink');
  await editor.locator('#plainSimple').click();
  await fill('#plainPrompt', 'new scene');
  await editor.locator('#plainBuilder').click();
  await editor.locator('#plainTransfer [value="scene"]').click();
  await editor.locator('#plainBuilder[aria-pressed="true"]').waitFor();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'edited quality');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'new scene');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'edited quality, new scene');
  await editor.locator('#plainSimple').click();
  await editor.locator('#plainReset').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'edited quality');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), '');
  await editor.locator('#plainBuilder').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'edited quality');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'edited quality');
  await editor.locator('#plainSimple').click();
  await fill('#plainBasePrompt', '');
  await editor.locator('#plainReset').click();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), '');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), '');
  await editor.locator('#plainBuilder').click();
  await page.locator('nav [data-action="galleryOpen"]').click();
  await editor.locator('#galleryGrid .thumb').first().click();
  const moreActions = editor.locator('#frameMore');
  const frameMenu = editor.locator('#frameMenu');
  await moreActions.press('ArrowDown');
  await frameMenu.locator('[data-action="upscale"]:focus').waitFor();
  await page.keyboard.press('ArrowDown');
  await frameMenu.locator('[data-action="reference"]:focus').waitFor();
  await page.keyboard.press('Escape');
  await editor.locator('#frameMore[aria-expanded="false"]:focus').waitFor();
  assert.ok(await editor.locator('#detail').isVisible());
  // Capture a generated picture without leaving the gallery or changing the active draft.
  const referenceDialog = editor.locator('#referenceDialog');
  const saveReference = async () => {
    await editor.locator('#referenceSave').click();
    await referenceDialog.waitFor({ state: 'hidden' });
  };
  await moreActions.click();
  await frameMenu.locator('[data-action="reference"]').click();
  assert.ok(await frameMenu.isHidden());
  await referenceDialog.locator('img[src]').evaluate((img) => img.decode());
  assert.match(await editor.locator('#referencePrompt').inputValue(), /purple flower/);
  const gardenPrompt = await editor.locator('#referencePrompt').inputValue();
  await fill('#referenceName', 'Garden frame');
  await saveReference();
  assert.ok(await editor.locator('#detail').isVisible());
  assert.equal(await editor.locator('#plainPrompt').inputValue(), '');
  await editor.locator('#frameActions [data-action="repeat"]').click();
  await editor.locator('#plainRef').waitFor();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainBase').inputValue(), 'ink');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'purple flower');
  assert.ok((await page.request.get(url + '/fixture-gallery')).ok());
  const galleryPage = page.waitForResponse(url + '/gallery').then((r) => r.json());
  // Pressing a navigation key after clicking the picture enables :focus-visible.
  const pictureFocus = (target, image) =>
    target.evaluate((node, selector) => {
      const style = getComputedStyle(node);
      return {
        keyboard: node.matches(':focus-visible'),
        background: style.backgroundColor,
        outline: style.outlineStyle,
        shadow: style.boxShadow,
        opacity: getComputedStyle(node.querySelector(selector)).opacity,
        selection: style.userSelect,
      };
    }, image);
  await page.locator('nav [data-action="galleryOpen"]').click();
  const tiles = editor.locator('#galleryGrid .thumb');
  await tiles.nth(1).waitFor();
  await tiles.first().click();
  await editor.locator('#frameBack').click();
  await editor.locator('#framePosition').filter({ hasText: '101 / 101' }).waitFor();
  await page.keyboard.press('f');
  await editor.locator('#frameFavorite[aria-pressed="true"]').waitFor();
  const surface = editor.locator('#frameSurface');
  await surface.press('ArrowRight');
  await editor.locator('#framePosition').filter({ hasText: '1 / 101' }).waitFor();
  const galleryFocus = await pictureFocus(surface, '#fullFrame');
  assert.equal(await editor.locator('#frameFavorite').getAttribute('aria-pressed'), 'false');
  await editor.locator('#frameNext').dblclick();
  await editor
    .locator('#framePosition')
    .filter({ hasText: /^3 \/ 101$/ })
    .waitFor();
  await editor.locator('#frameBack').dblclick();
  await editor
    .locator('#framePosition')
    .filter({ hasText: /^1 \/ 101$/ })
    .waitFor();
  assert.ok(await surface.evaluate(() => getSelection().isCollapsed));
  await page.keyboard.press('ArrowLeft');
  await editor.locator('#frameFavorite[aria-pressed="true"]').waitFor();
  await editor.locator('#frameFavorite').click();
  await editor.locator('#frameFavorite[aria-pressed="false"]:focus').waitFor();
  await editor.locator('#closeImage').click();
  const lastTile = editor.locator('#galleryGrid [data-index="100"]');
  await lastTile.locator('.thumb').waitFor();
  await lastTile.hover();
  await lastTile.locator('[data-action="favorite"]').click();
  await lastTile.locator('[data-action="favorite"][aria-pressed="true"]').waitFor({ state: 'attached' });
  await editor.locator('#galleryModes [data-mode="favorites"]').click();
  await editor.locator('#galleryModes [data-mode="favorites"][aria-pressed="true"]').waitFor();
  assert.equal(await tiles.count(), 1);
  await tiles.first().click();
  await moreActions.click();
  await frameMenu.locator('[data-action="trash"]').click();
  await editor.locator('#undoTrash').click();
  await tiles.first().waitFor();
  // Use the fixture images as a long tab history when the gallery closes.
  const history = (await galleryPage).items.slice(0, 40);
  // Both the undo refresh and the gallery close can request the frame list.
  await page.route(url + '/studio/frames', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ json: { ...data, frames: history } });
  });
  await editor.locator('#closeGallery').click();
  const strip = editor.locator('#studioStrip');
  const firstFrame = strip.getByAltText('Кадр 1', { exact: true });
  const lastFrame = strip.getByAltText('Кадр 40', { exact: true });
  const title = editor.locator('#stageTitle');
  const zoom = editor.locator('#fitImage');
  await lastFrame.waitFor();
  const canvasArea = editor.locator('#canvasArea');
  await canvasArea.press('ArrowLeft');
  await title.filter({ hasText: 'Кадр 39 из 40' }).waitFor();
  const previewFocus = await pictureFocus(canvasArea, '#studioImage');
  await canvasArea.press('ArrowRight');
  await title.filter({ hasText: 'Кадр 40 из 40' }).waitFor();
  const clearFocus = {
    keyboard: true,
    background: 'rgba(0, 0, 0, 0)',
    outline: 'none',
    shadow: 'none',
    opacity: '1',
    selection: 'none',
  };
  assert.deepEqual({ galleryFocus, previewFocus }, { galleryFocus: clearFocus, previewFocus: clearFocus });
  await editor.locator('#stageBack').dblclick();
  await title.filter({ hasText: 'Кадр 38 из 40' }).waitFor();
  await editor.locator('#stageNext').dblclick();
  await title.filter({ hasText: 'Кадр 40 из 40' }).waitFor();
  assert.ok(await canvasArea.evaluate(() => getSelection().isCollapsed));
  // A direct preview opens two dialogs. Exiting the viewer should return to the same preview.
  const previewGallery = editor.locator('#frameGallery');
  const previewSrc = await editor.locator('#studioImage').getAttribute('src');
  await previewGallery.click();
  await editor.locator('#detail[open]').waitFor();
  assert.equal(await editor.locator('#fullFrame').getAttribute('src'), previewSrc);
  await editor.locator('#frameNext').click();
  await page.keyboard.press('Escape');
  await editor.locator('#frameGallery:focus').waitFor();
  assert.equal(await editor.locator('#studioImage').getAttribute('src'), previewSrc);
  await previewGallery.click();
  await editor.getByRole('button', { name: 'Закрыть галерею' }).click();
  await editor.locator('#frameGallery:focus').waitFor();
  // Choosing the grid explicitly restores normal gallery navigation.
  await previewGallery.click();
  await editor.locator('#closeImage').click();
  await editor.locator('#galleryGrid .thumb[aria-current="true"]').click();
  await editor.locator('#detail[open]').waitFor();
  await page.keyboard.press('Escape');
  await editor.locator('#closeGallery').click();
  await editor.locator('#studioImage').hover();
  await page.mouse.wheel(0, -120);
  await zoom.filter({ hasText: '125%' }).waitFor();
  await lastFrame.hover();
  assert.equal(await strip.evaluate((el) => getComputedStyle(el).scrollbarWidth), 'none');
  assert.equal(await firstFrame.count(), 0);
  const right = await strip.evaluate((el) => el.scrollLeft);
  await page.mouse.wheel(0, -120);
  await owner.waitForFunction((x) => document.getElementById('studioStrip').scrollLeft < x, right);
  assert.ok(await strip.evaluate((el) => el.scrollLeft > 0));
  await page.mouse.wheel(0, -5000);
  await firstFrame.waitFor();
  assert.equal(await strip.evaluate((el) => el.scrollLeft), 0);
  assert.equal(await title.textContent(), 'Кадр 40 из 40');
  assert.equal(await zoom.textContent(), '125%');
  await firstFrame.click();
  await page.mouse.wheel(0, 5000);
  await lastFrame.waitFor();
  assert.equal(await title.textContent(), 'Кадр 1 из 40');
  await lastFrame.click();
  assert.equal(await title.textContent(), 'Кадр 40 из 40');
  await page.unroute(url + '/studio/frames');
  await mode(2);
  await mode(3);
  await mode(0);
  assert.equal(await frames.count(), 2);
  for (const [width, height] of [
    [1600, 950],
    [1366, 768],
    [1024, 700],
    [800, 540],
  ]) {
    await page.setViewportSize({ width, height });
    for (const n of [0, 1, 2, 3]) {
      await mode(n);
      if (width > 1024 && n < 3) {
        const id = ['formatBlock', 'plainParams', 'labParams'][n];
        const gap = await editor.locator('#' + id + ' > .blockHead').evaluate((head) => {
          const row = head.getBoundingClientRect();
          return head.parentElement.clientWidth - row.width;
        });
        assert.ok(Math.abs(gap) < 1, id + ' header gap ' + gap);
      }
      const accessible = await editor.locator('#enqueue').evaluate((button) => {
        const r = button.getBoundingClientRect();
        return (
          r.bottom <= innerHeight + 1 &&
          r.top >= 0 &&
          r.left >= 0 &&
          r.right <= innerWidth + 1 &&
          button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        );
      });
      assert.ok(accessible, 'Launch button ' + width + ' mode ' + n);
    }
    await mode(1);
    if (width <= 1024) {
      const dock = editor.locator('#compactSettings');
      await dock.click();
      assert.equal(await dock.getAttribute('aria-expanded'), 'true');
      await hint('Seed').click();
      await popup.filter({ hasText: 'первый кадр' }).waitFor();
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      assert.equal(await dock.getAttribute('aria-expanded'), 'true');
      await editor.locator('#plainCount').fill('3');
      await page.keyboard.press('Escape');
      assert.equal(await dock.getAttribute('aria-expanded'), 'false');
      assert.equal(await editor.locator('#plainCount').inputValue(), '3');
    }
  }
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'highres, ink, purple flower');
  await page.setViewportSize({ width: 1366, height: 768 });
  const refs = editor.locator('#plainReferences');
  assert.ok(await refs.isHidden());
  const selectModel = async (value) => {
    await settings.click();
    await editor.locator('#checkpoint').selectOption(value);
    await editor.locator('#engineClose').click();
  };
  const originalModel = await editor.locator('#checkpoint').inputValue();
  const panel = editor.locator('#plainControl');
  if (await panel.evaluate((el) => el.classList.contains('folded')))
    await panel.locator('.blockToggle').click();
  const cn = panel.locator('.cnCard').first();
  if (!(await cn.evaluate((el) => el.open))) await cn.locator('summary').first().click();
  const model = cn.locator('.cnModel');
  const kind = cn.locator('.cnKind');
  await model.selectOption('xinsir-openpose-sdxl.safetensors');
  const basePrompt = editor.locator('#plainBasePrompt');
  const positive = editor.locator('#plainPrompt');
  const defaultPrompt = editor.locator('#qualityPrompt');
  await basePrompt.fill('local base');
  await positive.fill('local base, ink, purple flower, moonlight');
  await selectModel('anima-turbo.safetensors');
  assert.equal(await basePrompt.inputValue(), '');
  assert.equal(await positive.inputValue(), 'ink, purple flower, moonlight');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'purple flower');
  await editor.locator('#cnStatus').filter({ hasText: 'Anima LLLite' }).waitFor();
  assert.ok(await editor.locator('#cnEnabled').isEnabled());
  assert.ok(await editor.locator('#labCnEnabled').isEnabled());
  assert.equal(await model.inputValue(), 'anima-lllite-pose-1.safetensors');
  assert.equal(await model.locator('option').count(), 1);
  await kind.selectOption('depth');
  assert.equal(await model.inputValue(), 'anima-lllite-depth-1.safetensors');
  await editor.locator('#cnAuto').uncheck();
  await cn.locator('.cnProcessor').selectOption('ready');
  await cn.locator('.cnFile').setInputFiles({
    name: 'depth.png',
    mimeType: 'image/png',
    buffer: await cn.locator('summary').first().screenshot(),
  });
  await cn.locator('.cnNote').filter({ hasText: 'Карта загружена' }).waitFor();
  const animaRequest = page.waitForResponse(url + '/manual/start');
  await editor.locator('#enqueue').click();
  const animaResult = await animaRequest;
  assert.ok(animaResult.ok(), await animaResult.text());
  const anima = animaResult.request().postDataJSON();
  assert.equal(anima.architecture, 'anima');
  assert.equal(anima.base_prompt, '');
  assert.equal(anima.prompt, 'ink, purple flower, moonlight');
  assert.equal(anima.controls[0].model, 'anima-lllite-depth-1.safetensors');
  assert.equal(anima.controls[0].kind, 'depth');
  await editor.locator('#cnEnabled').uncheck();
  await cn.locator('.cnClear').click();
  const poseFile = 'anima-lllite-pose-1.safetensors';
  await page.route(url + '/control/models', (route) =>
    route.fulfill({ json: { models: [poseFile], kinds: { [poseFile]: 'openpose' } } })
  );
  await editor.locator('#cnRefresh').click();
  await editor.locator('#cnStatus').filter({ hasText: 'Нет Anima LLLite для Depth' }).waitFor();
  assert.ok(await model.isDisabled());
  assert.equal(await model.inputValue(), '');
  await kind.selectOption('openpose');
  assert.equal(await model.inputValue(), poseFile);
  await kind.selectOption('depth');
  await page.unroute(url + '/control/models');
  await selectModel(originalModel);
  assert.equal(await basePrompt.inputValue(), 'highres');
  assert.equal(await positive.inputValue(), 'highres, ink, purple flower, moonlight');
  await model.locator('option[value="xinsir-union-sdxl-promax.safetensors"]').waitFor({ state: 'attached' });
  assert.equal(await model.inputValue(), 'xinsir-union-sdxl-promax.safetensors');
  await kind.selectOption('openpose');
  assert.equal(await model.inputValue(), 'xinsir-openpose-sdxl.safetensors');
  await selectModel('moss_sft.safetensors');
  assert.ok(await editor.locator('#cnEnabled').isDisabled());
  await settings.click();
  await section('engineSampling').click();
  await editor.locator('#modelShift').waitFor();
  if (await defaultPrompt.isHidden()) await section('enginePrompts').click();
  assert.equal(await defaultPrompt.inputValue(), '');
  await defaultPrompt.fill('soft light');
  await editor.locator('#engineClose').click();
  assert.equal(await basePrompt.inputValue(), 'soft light');
  assert.equal(await positive.inputValue(), 'soft light, ink, purple flower, moonlight');
  const checkRefAlignment = async () => {
    const header = await refs.locator('.blockHead').boundingBox();
    const checkbox = await editor.locator('#refEnabled').boundingBox();
    assert.ok(Math.abs(header.x + header.width - checkbox.x - checkbox.width) < 2);
  };
  await checkRefAlignment();
  await refs.locator('.blockToggle').click();
  await checkRefAlignment();
  await editor.locator('#refStatus').filter({ hasText: 'установлена' }).waitFor();
  const referenceRows = editor.locator('#libraryRows .deckEdit');
  await editor.locator('#refLibrary').click();
  await referenceRows.filter({ hasText: 'Garden frame' }).click();
  await editor.locator('#libraryPanel').waitFor({ state: 'hidden' });
  const pickedPhoto = editor.locator('#refList img');
  await pickedPhoto.evaluate((img) => img.decode());
  assert.equal(await pickedPhoto.evaluate((img) => img.naturalWidth), 32);
  assert.ok(await editor.locator('#refEnabled').isChecked());
  await refs.locator('.refRemove').click();
  // Capture the real PNG ClipboardItem without changing the user's system clipboard.
  await page.locator('nav [data-action="libraryOpen"]').click();
  await editor.locator('#libraryKinds [data-kind="references"]').click();
  await referenceRows.filter({ hasText: 'Garden frame' }).click();
  const copyImage = editor.locator('#referenceCopy');
  await copyImage.evaluate(() => {
    navigator.clipboard.write = async ([item]) => {
      const png = await item.getType('image/png');
      window.copiedImage = new File([png], 'reference.png', { type: png.type });
    };
  });
  await copyImage.click();
  await copyImage.filter({ hasText: 'Скопировано' }).waitFor();
  await editor.locator('#referenceClose').click();
  await editor.locator('#closeLibrary').click();
  await refs.evaluate((panel) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(window.copiedImage);
    delete navigator.clipboard.write;
    delete window.copiedImage;
    panel.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await pickedPhoto.evaluate((img) => img.decode());
  assert.equal(await pickedPhoto.evaluate((img) => img.naturalWidth), 32);
  await refs.locator('.refRemove').click();
  const photo = { name: 'sample.png', mimeType: 'image/png', buffer: await refs.screenshot() };
  const upload = async (button, images) => {
    const picker = page.waitForEvent('filechooser');
    await button.click();
    await (await picker).setFiles(images);
    await editor.locator('#refList:not([inert]) img').last().waitFor();
  };
  await upload(editor.locator('#refAdd'), [photo, photo]);
  const roles = editor.locator('#refList select');
  assert.equal(await roles.count(), 2);
  assert.ok(await editor.locator('#refEnabled').isChecked());
  await roles.last().selectOption('outfit');
  await upload(refs.locator('.refReplace').last(), photo);
  await editor.locator('#refWeight').press('ArrowRight');
  await page.evaluate(() => window.saveSession());
  await page.reload();
  await ready();
  await mode(1);
  await refs.waitFor();
  assert.equal(await roles.last().inputValue(), 'outfit');
  assert.equal(await editor.locator('#refWeight').inputValue(), '1.05');
  await editor.locator('#plainCount').fill('1');
  await editor.locator('#refEnabled').uncheck();
  await editor.locator('#plainSimple').click();
  await fill('#plainPrompt', 'blue flower');
  const plainRequest = page.waitForResponse(url + '/manual/start');
  await editor.locator('#enqueue').click();
  const plain = (await plainRequest).request().postDataJSON();
  assert.ok(!('moss_edit' in plain));
  assert.equal(plain.prompt, 'soft light, blue flower');
  assert.equal(plain.base_prompt, 'soft light');
  assert.deepEqual(plain.prompt_parts, ['', '', 'blue flower']);
  await editor.locator('#refEnabled').check();
  const submittedEdit = page.waitForResponse(url + '/manual/start');
  await editor.locator('#enqueue').click();
  const editResponse = await submittedEdit;
  assert.ok(editResponse.ok(), await editResponse.text());
  const edit = editResponse.request().postDataJSON().moss_edit;
  assert.equal(edit.weight, 1.05);
  assert.deepEqual(
    edit.images.map((item) => item.role),
    ['identity', 'outfit']
  );
  await refs.locator('.refRemove').first().click();
  assert.equal(await roles.count(), 1);
  await editor.locator('#plainReset').click();
  assert.equal(await roles.count(), 0);
  assert.ok(!(await editor.locator('#refEnabled').isChecked()));
  assert.ok((await page.request.get(url + '/finish-render')).ok());
  await page.locator('nav [data-action="galleryOpen"]').click();
  await editor.locator('#galleryModes [data-mode="all"]').click();
  await editor.locator('#galleryModes [data-mode="all"][aria-pressed="true"]').waitFor();
  await editor.locator('#galleryGrid .thumb').first().click();
  await editor.locator('#frameActions [data-action="repeat"]').click();
  await editor.locator('#plainRef').waitFor();
  assert.equal(await basePrompt.inputValue(), 'soft light');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'blue flower');
  assert.equal(await roles.count(), 2);
  assert.equal(await roles.last().inputValue(), 'outfit');
  assert.ok(await editor.locator('#refEnabled').isChecked());
  const mossMode = editor.locator('#mossRefMode');
  assert.equal(await mossMode.inputValue(), 'edit');
  await mossMode.selectOption('face');
  await editor.locator('#refStatus').filter({ hasText: 'Адаптер установлен' }).waitFor();
  assert.equal(await roles.count(), 0);
  assert.ok(!(await editor.locator('#refEnabled').isChecked()));
  await upload(editor.locator('#refAdd'), photo);
  assert.ok(await roles.first().isHidden());
  assert.ok(await editor.locator('#refAdd').isHidden());
  assert.ok(await editor.locator('#refBoost').isHidden());
  await editor.locator('#refWeight').press('ArrowLeft');
  await page.evaluate(() => window.saveSession());
  await page.reload();
  await ready();
  await mode(1);
  await mossMode.waitFor();
  assert.equal(await mossMode.inputValue(), 'face');
  assert.equal(await roles.count(), 1);
  assert.equal(await editor.locator('#refWeight').inputValue(), '0.95');
  const sentPortrait = page.waitForResponse(url + '/manual/start');
  await editor.locator('#enqueue').click();
  const portraitResponse = await sentPortrait;
  assert.ok(portraitResponse.ok(), await portraitResponse.text());
  const portrait = portraitResponse.request().postDataJSON();
  assert.ok(!('moss_edit' in portrait || 'krea_face' in portrait));
  assert.deepEqual(portrait.moss_face, { adapter: 'ref_fast_v2', weight: 0.95, images: [edit.images[0]] });
  await mossMode.selectOption('edit');
  assert.equal(await roles.count(), 2);
  assert.equal(await roles.last().inputValue(), 'outfit');
  assert.equal(await editor.locator('#refWeight').inputValue(), '1.05');
  await selectModel('krea2_turbo.safetensors');
  assert.ok(await mossMode.isHidden());
  const adapter = editor.locator('#refAdapter');
  await adapter.waitFor();
  assert.equal(await adapter.inputValue(), 'identity_v2');
  assert.equal(await roles.count(), 0);
  assert.ok(!(await editor.locator('#refEnabled').isChecked()));
  await upload(editor.locator('#refAdd'), photo);
  assert.ok(await roles.first().isHidden());
  assert.ok(await editor.locator('#refAdd').isHidden());
  await editor.locator('#refBoost').press('ArrowRight');
  const sendFace = async () => {
    const sent = page.waitForResponse(url + '/manual/start');
    await editor.locator('#enqueue').click();
    const response = await sent;
    assert.ok(response.ok(), await response.text());
    const request = response.request().postDataJSON();
    assert.ok(!('moss_edit' in request));
    return request.krea_face;
  };
  const identity = await sendFace();
  assert.equal(identity.adapter, 'identity_v2');
  assert.equal(identity.ref_boost, 2.1);
  assert.equal(identity.images.length, 1);
  assert.equal(identity.images[0].role, 'identity');
  await adapter.selectOption('reid');
  assert.ok(await editor.locator('#refBoost').isHidden());
  const reid = await sendFace();
  assert.deepEqual(reid, { adapter: 'reid', weight: 1, images: identity.images });
  await page.evaluate(() => window.saveSession());
  await page.reload();
  await ready();
  await mode(1);
  await adapter.waitFor();
  assert.equal(await adapter.inputValue(), 'reid');
  assert.equal(await roles.count(), 1);
  assert.ok(await editor.locator('#refEnabled').isChecked());
  assert.equal(await editor.locator('#refBoost').inputValue(), '2.1');
  await editor.locator('#refEnabled').uncheck();
  assert.equal(await sendFace(), undefined);
  await selectModel('moss_sft.safetensors');
  assert.equal(await roles.count(), 2);
  assert.equal(await roles.last().inputValue(), 'outfit');
  await mossMode.selectOption('face');
  assert.equal(await roles.count(), 1);
  assert.equal(await editor.locator('#refWeight').inputValue(), '0.95');
  assert.ok(await editor.locator('#refEnabled').isChecked());
  await selectModel('krea2_turbo.safetensors');
  assert.equal(await adapter.inputValue(), 'reid');
  assert.equal(await roles.count(), 1);
  assert.ok(!(await editor.locator('#refEnabled').isChecked()));
  await editor.locator('#plainReset').click();
  assert.equal(await roles.count(), 0);
  await selectModel('anima-turbo.safetensors');
  assert.equal(await basePrompt.inputValue(), '');
  await editor.locator('#sceneTab').click();
  const addAll = editor.locator('#dockAddAll');
  assert.ok(await addAll.isHidden());
  const harbor = editor.locator('#plainSceneRows .deckEdit').filter({ hasText: 'Harbor' });
  await harbor.press('Shift+Enter');
  const warning = editor.locator('#sceneAdapterWarning');
  await warning.waitFor();
  assert.match(await warning.innerText(), /Anima.*Harbor.*ink_sdxl.*ControlNet.*openpose-sdxl/);
  assert.doesNotMatch(await warning.innerText(), /line_anima|lllite-depth/);
  assert.equal(await editor.locator('#sceneInsertOptions select option').count(), 2);
  assert.match(await editor.locator('#sceneInsertOptions select').innerText(), /Depth/);
  await editor.locator('#sceneInsertOptions [data-hint=lora]+.hintButton').click();
  await popup.filter({ hasText: 'вес' }).waitFor();
  assert.ok(await editor.locator('#sceneInsertOptions [data-hint=lora] input').isChecked());
  await editor.locator('#plainSceneAdd').click();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'boats at sunset');
  const plainAdapters = editor.locator('#plainLoras .loraEntry');
  assert.equal(await plainAdapters.count(), 1);
  assert.equal(await plainAdapters.getAttribute('data-id'), 'line_anima');
  await editor.locator('#artistTab').click();
  const inkStyle = editor.locator('#artistRows .deckEdit').filter({ hasText: 'Ink XL' });
  await inkStyle.press('Shift+Enter');
  await page
    .locator('#notice')
    .filter({ hasText: /Ink XL.*ink_sdxl/ })
    .waitFor();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'boats at sunset, blue ink');
  assert.equal(await plainAdapters.count(), 1);
  await mode(0);
  await editor.locator('#castTab').click();
  await editor.locator('#characterRows .deckEdit').filter({ hasText: 'Robin' }).press('Shift+Enter');
  await editor.locator('#artistTab').click();
  const artistFilter = editor.locator('#artistEdit input[type=search]');
  const randomStyles = editor.locator('#randomGroups [data-kind="artists"] .randomCard');
  await artistFilter.fill('no matching style');
  assert.ok(await addAll.isDisabled());
  await artistFilter.fill('Ink XL');
  await addAll.click();
  assert.equal(await randomStyles.count(), 1);
  assert.ok(await addAll.isDisabled());
  await artistFilter.clear();
  assert.ok(await addAll.isEnabled());
  await randomStyles.locator('.randomRemove').click();
  await inkStyle.press('Shift+Enter');
  await editor.locator('#sceneTab').click();
  const harborRow = editor
    .locator('#sceneList .deckEdit, #sceneList .sceneEdit')
    .filter({ hasText: 'Harbor' });
  await harborRow.press('Shift+Enter');
  await page
    .locator('#notice')
    .filter({ hasText: /Harbor.*ink_sdxl.*ControlNet/ })
    .waitFor();
  await harborRow.press('Shift+Enter');
  assert.equal(await harborRow.count(), 1);
  const randomScenes = editor.locator('#randomGroups [data-kind="scenes"] .randomCard');
  assert.equal(await randomScenes.count(), 1);
  await harborRow.click();
  const sceneDialog = editor.locator('#sceneList .sceneDialog[open]');
  await sceneDialog.locator('.sceneLevel .hintButton').click();
  await popup.filter({ hasText: 'этой сцены' }).waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await sceneDialog.isVisible());
  const savedPose = sceneDialog.locator('.cnModel').first();
  assert.equal(await savedPose.inputValue(), 'xinsir-openpose-sdxl.safetensors');
  await sceneDialog.locator('.sceneDone').click();
  assert.equal(await harborRow.count(), 1);

  // Select a project scene and a library scene together, then add all with one already active.
  const pickAll = editor.locator('#dockPickAll');
  const checkedScenes = editor.locator('#sceneList .dockPick:checked');
  assert.equal(await editor.locator('#dockSelect').count(), 0);
  await editor.locator('#sceneList .deckRow .dockPick').check();
  await randomScenes.locator('.randomRemove').click();
  assert.equal(await checkedScenes.count(), 1);
  await checkedScenes.focus();
  await page.keyboard.press('Escape');
  assert.equal(await checkedScenes.count(), 0);
  await pickAll.click();
  assert.equal(await checkedScenes.count(), 2);
  await pickAll.click();
  assert.equal(await checkedScenes.count(), 0);
  await editor.locator('#sceneList .sceneRow .dockPick').check();
  await editor.locator('#sceneList .deckRow .dockPick').check();
  assert.equal(await randomScenes.count(), 0);
  await editor.locator('#dockAddRandom').click();
  assert.equal(await randomScenes.count(), 2);
  assert.equal(await checkedScenes.count(), 0);
  assert.ok(await addAll.isDisabled());
  const removeGarden = randomScenes.filter({ hasText: 'Garden' }).locator('.randomRemove');
  await removeGarden.click();
  await addAll.click();
  assert.equal(await randomScenes.count(), 2);
  assert.ok(await addAll.isDisabled());
  await removeGarden.click();

  await editor.locator('#count').fill('1');
  const started = page.waitForResponse(url + '/start');
  await editor.locator('#enqueue').click();
  const seriesResponse = await started;
  assert.ok(seriesResponse.ok(), await seriesResponse.text());
  const seriesRequest = seriesResponse.request().postDataJSON();
  const applied = seriesRequest.scenes.filter((s) => s.enabled);
  assert.equal(applied.length, 1);
  assert.deepEqual(
    applied[0].loras.map((l) => l.id),
    ['line_anima']
  );
  assert.deepEqual(
    applied[0].controls.map((c) => c.model),
    ['anima-lllite-depth-1.safetensors']
  );
  const ink = seriesRequest.artists_cards.find((c) => c.name === 'Ink XL');
  assert.equal(ink.full, 'blue ink');
  assert.deepEqual(ink.loras, []);
  assert.ok(!ink.family);
  await mode(1);
  await editor.locator('#plainReset').click();
  await selectModel('moss_sft.safetensors');
  assert.equal(await basePrompt.inputValue(), 'soft light');
  await editor.locator('#sceneTab').click();
  await harbor.click();
  await warning.waitFor();
  assert.match(await warning.innerText(), /MOSS-Image.*ink_sdxl.*line_anima.*OpenPose.*Depth/);
  assert.equal(await editor.locator('#sceneInsertOptions input, #sceneInsertOptions select').count(), 0);
  await editor.locator('#plainSceneAdd').click();
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'boats at sunset');
  assert.equal(await plainAdapters.count(), 0);
  assert.ok(!(await editor.locator('#cnEnabled').isChecked()));
  await editor.locator('#artistTab').click();
  await inkStyle.click();
  await editor.locator('#cardSave').click();
  await page
    .locator('#notice')
    .filter({ hasText: /Ink XL.*ink_sdxl/ })
    .waitFor();
  assert.match(await editor.locator('#plainPrompt').inputValue(), /blue ink/);
  assert.equal(await plainAdapters.count(), 0);

  // The saved project template, restored tabs and last explicit choice can all differ.
  const project = page.locator('#projectSwitch');
  const currentModel = () => editor.locator('#checkpoint').inputValue();
  const addTab = async () => {
    await page.locator('#add').click();
    await ready();
  };
  const switchProject = async (id) => {
    const opened = page.waitForResponse(url + '/studio/load');
    await project.selectOption(id);
    await opened;
    await page.waitForFunction((id) => document.querySelector('#projectSwitch').value === id, id);
    await ready();
  };
  await page.locator('#projectEdit').click();
  await fill('#projectName', 'Model choice');
  await editor.locator('#saveProject').click();
  await editor.locator('#studioProjects').waitFor({ state: 'hidden' });
  const projectId = await project.inputValue();
  assert.ok(projectId);
  const tabIndex = await tabs.evaluateAll((items) =>
    items.findIndex((tab) => tab.classList.contains('active'))
  );
  await addTab();
  assert.equal(await currentModel(), 'moss_sft.safetensors');
  assert.equal(await basePrompt.inputValue(), 'soft light');
  await positive.fill('new scene');
  await selectModel('anima-turbo.safetensors');
  assert.equal(await basePrompt.inputValue(), '');
  assert.equal(await positive.inputValue(), 'new scene');
  await tabs.nth(tabIndex).locator('button').first().click();
  assert.equal(await currentModel(), 'moss_sft.safetensors');
  await addTab();
  assert.equal(await currentModel(), 'anima-turbo.safetensors');
  await tabs.nth(tabIndex).locator('button').first().click();
  await switchProject('');
  await selectModel(originalModel);
  await switchProject(projectId);
  assert.equal(await currentModel(), 'moss_sft.safetensors');
  await addTab();
  assert.equal(await currentModel(), 'anima-turbo.safetensors');
  await page.reload();
  await ready();
  await addTab();
  assert.equal(await currentModel(), 'anima-turbo.safetensors');

  // Simulate an older installation with only a global selection and a different active tab.
  const savedEngine = page.waitForResponse(url + '/engine/save');
  await selectModel(originalModel);
  assert.ok((await savedEngine).ok());
  assert.equal(await basePrompt.inputValue(), 'highres');
  await tabs.nth(tabIndex).locator('button').first().click();
  await ready();
  const key = 'generation.' + projectId + '.engine';
  const cleared = page.waitForResponse(
    (r) => r.url() === url + '/layout/preferences' && r.request().postDataJSON().changes[key] === null
  );
  await page.evaluate(async (key) => {
    await window.saveSession();
    window.remember(key, null);
  }, key);
  assert.ok((await cleared).ok());
  await page.reload();
  await ready();
  assert.equal(await currentModel(), 'moss_sft.safetensors');
  await addTab();
  assert.equal(await currentModel(), originalModel);
  // An explicitly empty override must not bring back the old shared default.
  await settings.click();
  if (await defaultPrompt.isHidden()) await section('enginePrompts').click();
  await defaultPrompt.fill('');
  await editor.locator('#checkpoint').selectOption('moss_sft.safetensors');
  assert.equal(await defaultPrompt.inputValue(), 'soft light');
  await editor.locator('#checkpoint').selectOption(originalModel);
  assert.equal(await defaultPrompt.inputValue(), '');
  await editor.locator('#engineClose').click();
  assert.equal(await basePrompt.inputValue(), '');

  // A local reference belongs to this project, separate from the earlier gallery capture.
  const openReferences = async () => {
    await page.locator('nav [data-action="libraryOpen"]').click();
    await editor.locator('#libraryKinds [data-kind="references"]').click();
  };
  await mode(0);
  await openReferences();
  const libraryCreate = editor.locator('#libraryCreate');
  await libraryCreate.filter({ hasText: 'Добавить референс' }).waitFor();
  await editor.locator('#libraryWelcome').waitFor();
  // Inspect the intermediate layout while the next empty section is still loading.
  const pendingShelf = Promise.withResolvers();
  const holdShelf = (route) =>
    route.request().postDataJSON().kind === 'environments' ? pendingShelf.resolve(route) : route.continue();
  await page.route(url + '/cards/list', holdShelf);
  await editor.locator('#libraryKinds [data-kind="environments"]').click();
  const shelfRoute = await pendingShelf.promise;
  assert.ok(await editor.locator('#libraryQuery').isHidden());
  assert.ok(await editor.locator('#libraryView').isHidden());
  assert.ok(await editor.locator('#libraryWelcome').isVisible());
  assert.ok((await libraryCreate.boundingBox()).y > page.viewportSize().height / 2);
  await shelfRoute.continue();
  await page.unroute(url + '/cards/list', holdShelf);
  await libraryCreate.filter({ hasText: 'Создать окружение' }).waitFor();
  await editor.locator('#libraryKinds [data-kind="references"]').click();
  await libraryCreate.filter({ hasText: 'Добавить референс' }).waitFor();
  await editor.locator('#libraryCreate').click();
  await editor.locator('#referenceFile').setInputFiles(photo);
  await referenceDialog.locator('img[src]').evaluate((img) => img.decode());
  await fill('#referenceName', 'Вечер');
  assert.deepEqual(
    await referenceDialog.locator('[name]').evaluateAll((fields) => fields.map((el) => el.name)),
    ['name', 'prompt']
  );
  await fill('#referencePrompt', 'evening portrait');
  await editor.locator('#referenceClose').click();
  await page.locator('#decisionCancel').click();
  assert.ok(await referenceDialog.isVisible());
  await saveReference();
  await referenceRows.filter({ hasText: 'Вечер' }).waitFor();
  await fill('#libraryQuery', 'полдень');
  assert.equal(await referenceRows.count(), 0);
  await fill('#libraryQuery', 'EVENING');
  await referenceRows.click();
  assert.equal(await editor.locator('#referencePrompt').inputValue(), 'evening portrait');
  await fill('#referenceName', 'Портрет');
  await saveReference();
  await referenceRows.filter({ hasText: 'Портрет' }).click();
  const beforeApply = await tabs.count();
  await editor.locator('#referenceApply').click();
  await tabs.nth(beforeApply).waitFor({ state: 'attached' });
  await ready();
  await editor.locator('body[data-mode="1"]').waitFor();
  const appliedFrame = await (await positive.elementHandle()).ownerFrame();
  await appliedFrame.waitForFunction(
    () => document.getElementById('plainPrompt').value === 'evening portrait'
  );
  assert.equal(await editor.locator('#plainSource').innerText(), 'Портрет');
  await openReferences();
  await referenceRows.filter({ hasText: 'Портрет' }).click();
  await editor.locator('#referenceDelete').click();
  await page.locator('#decisionAccept').click();
  await editor.locator('#libraryWelcome').waitFor();
  // One save creates separate references. Blank titles stay blank, even after reopening.
  const secondPhoto = {
    ...photo,
    name: 'another.png',
    buffer: await editor.locator('#libraryWelcome').screenshot(),
  };
  await libraryCreate.click();
  await editor.locator('#referenceFile').setInputFiles([photo, secondPhoto, photo]);
  const thumbnails = editor.locator('#referenceStrip button');
  await thumbnails.nth(1).waitFor();
  assert.equal(await thumbnails.count(), 2);
  assert.equal(await editor.locator('#referenceName').inputValue(), '');
  await fill('#referencePrompt', 'evening street');
  await thumbnails.nth(1).click();
  assert.equal(await editor.locator('#referencePrompt').inputValue(), '');
  await fill('#referenceName', 'Улица');
  await thumbnails.first().click();
  assert.equal(await editor.locator('#referencePrompt').inputValue(), 'evening street');
  await saveReference();
  await referenceRows.filter({ hasText: 'Улица' }).waitFor();
  assert.equal(await referenceRows.count(), 2);
  await referenceRows.filter({ hasText: 'Без названия' }).click();
  assert.equal(await editor.locator('#referenceName').inputValue(), '');
  assert.equal(await editor.locator('#referencePrompt').inputValue(), 'evening street');
  await editor.locator('#referenceClose').click();
  // A full shelf should scroll without clipping the captions or their padding.
  await editor.locator('#libraryKinds [data-kind="artists"]').click();
  const shelfRows = editor.locator('#libraryRows .deckRow');
  await shelfRows.first().waitFor();
  assert.ok(
    await shelfRows.evaluateAll((rows) => rows.every((row) => row.scrollHeight <= row.clientHeight + 1))
  );
  await editor.locator('#closeLibrary').click();
  assert.equal(await positive.inputValue(), 'evening portrait');
  await page.evaluate(() => window.saveSession());
  await page.reload();
  await ready();
  await editor.locator('#plainThumb[src]').evaluate((img) => img.decode());
  assert.equal(await editor.locator('#plainSource').innerText(), 'Портрет');
  assert.equal(await positive.inputValue(), 'evening portrait');
  // A gallery reference transfers just the final prompt into the new tab.
  await switchProject('');
  await openReferences();
  await referenceRows.filter({ hasText: 'Garden frame' }).click();
  await editor.locator('#referenceApply').click();
  await editor.locator('body[data-mode="1"] #plainThumb[src]').evaluate((img) => img.decode());
  assert.equal(await editor.locator('#plainPrompt').inputValue(), gardenPrompt);
  assert.equal(await editor.locator('#plainScene').inputValue(), gardenPrompt);

  // Clearing an image also discards its tags, including any result still in flight.
  await page.locator('nav [data-action="taggerOpen"]').click();
  const tagFile = editor.locator('#tagFile');
  const clearImage = editor.locator('#tagClear');
  const tagResult = { models: ['PixAI', 'Kaloscope'], groups: { general: [['snow', 0.95]] }, errors: [] };
  await page.route(url + '/tagger', (route) => route.fulfill({ json: tagResult }), { times: 1 });
  assert.ok(await clearImage.isHidden());
  await tagFile.setInputFiles(photo);
  await editor.locator('#tagGroups .tagChip').waitFor();
  assert.ok(await editor.locator('#tagGenerate').isEnabled());
  await clearImage.click();
  assert.equal(await editor.locator('#tagGroups .tagChip, #tagImage[src]').count(), 0);
  assert.equal(await editor.locator('#tagDimensions').innerText(), '');
  assert.equal(await editor.locator('#tagModels').innerText(), 'Локальное распознавание');
  assert.ok(await editor.locator('#tagGenerate').isDisabled());
  assert.ok(await editor.locator('#tagCreate').isDisabled());
  const pendingTags = Promise.withResolvers();
  await page.route(url + '/tagger', (route) => pendingTags.resolve(route), { times: 1 });
  await tagFile.setInputFiles(photo);
  const tagsRoute = await pendingTags.promise;
  await clearImage.click();
  await tagsRoute.fulfill({ json: tagResult });
  assert.ok(await editor.locator('#tagEmpty').isVisible());
  assert.ok(await editor.locator('#tagDrop').isEnabled());
  assert.ok(await clearImage.isHidden());
  assert.equal(await editor.locator('#tagGroups .tagChip').count(), 0);
  await testRetouch(page, editor, mode);
  assert.deepEqual(errors, []);
  console.log('Edge UI OK');
} finally {
  await browser.close();
}
