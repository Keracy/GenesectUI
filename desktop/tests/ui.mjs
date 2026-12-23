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
  await section('engineModel').press('Enter');
  assert.ok(await editor.locator('#checkpoint').isHidden());
  assert.deepEqual(await settingsBounds(), initialBounds);
  await section('engineModel').press('ArrowDown');
  await page.keyboard.press('Space');
  await section('engineMemory').click();
  const profile = editor.locator('#gpuProfile');
  assert.ok(await profile.isVisible());
  assert.ok(await editor.locator('#qualityPrompt').isVisible());
  assert.equal(await profile.inputValue(), 'standard');
  const persisted = page.waitForResponse(
    (r) => r.url() === url + '/layout/preferences' && r.request().postData()?.includes('gpuProfile')
  );
  await profile.selectOption('reserve');
  assert.ok((await persisted).ok());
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
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'edited quality, ink');
  await editor.locator('#plainSimple').click();
  await fill('#plainPrompt', 'new scene');
  await editor.locator('#plainBuilder').click();
  await editor.locator('#plainTransfer [value="scene"]').click();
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
  await editor.locator('#frameActions [data-action="repeat"]').click();
  await editor.locator('#plainRef').waitFor();
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainBase').inputValue(), 'ink');
  assert.equal(await editor.locator('#plainScene').inputValue(), 'purple flower');
  assert.ok((await page.request.get(url + '/fixture-gallery')).ok());
  await page.locator('nav [data-action="galleryOpen"]').click();
  const tiles = editor.locator('#galleryGrid .thumb');
  await tiles.nth(1).waitFor();
  await tiles.first().click();
  await editor.locator('#frameBack').click();
  await editor.locator('#framePosition').filter({ hasText: '101 / 101' }).waitFor();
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
  await editor.locator('#frameActions [data-action="trash"]').click();
  await editor.locator('#undoTrash').click();
  await tiles.first().waitFor();
  await editor.locator('#closeGallery').click();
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
  await selectModel('anima-turbo.safetensors');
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
  await model.locator('option[value="xinsir-union-sdxl-promax.safetensors"]').waitFor({ state: 'attached' });
  assert.equal(await model.inputValue(), 'xinsir-union-sdxl-promax.safetensors');
  await kind.selectOption('openpose');
  assert.equal(await model.inputValue(), 'xinsir-openpose-sdxl.safetensors');
  await selectModel('moss_sft.safetensors');
  assert.ok(await editor.locator('#cnEnabled').isDisabled());
  await settings.click();
  await section('engineSampling').click();
  await editor.locator('#modelShift').waitFor();
  assert.ok(await editor.locator('#qualityPrompt').isHidden());
  await editor.locator('#engineClose').click();
  const checkRefAlignment = async () => {
    const header = await refs.locator('.blockHead').boundingBox();
    const checkbox = await editor.locator('#refEnabled').boundingBox();
    assert.ok(Math.abs(header.x + header.width - checkbox.x - checkbox.width) < 2);
  };
  await checkRefAlignment();
  await refs.locator('.blockToggle').click();
  await checkRefAlignment();
  await editor.locator('#refStatus').filter({ hasText: 'установлена' }).waitFor();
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
  assert.equal(plain.prompt, 'highres, blue flower');
  assert.equal(plain.base_prompt, 'highres');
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
  assert.equal(await editor.locator('#plainBasePrompt').inputValue(), 'highres');
  assert.equal(await editor.locator('#plainPrompt').inputValue(), 'blue flower');
  assert.equal(await roles.count(), 2);
  assert.equal(await roles.last().inputValue(), 'outfit');
  assert.ok(await editor.locator('#refEnabled').isChecked());
  await editor.locator('#plainReset').click();
  await selectModel('anima-turbo.safetensors');
  await editor.locator('#sceneTab').click();
  const harbor = editor.locator('#plainSceneRows .deckEdit').filter({ hasText: 'Harbor' });
  await harbor.press('Shift+Enter');
  const warning = editor.locator('#sceneAdapterWarning');
  await warning.waitFor();
  assert.match(await warning.innerText(), /Anima.*Harbor.*ink_sdxl.*ControlNet.*openpose-sdxl/);
  assert.doesNotMatch(await warning.innerText(), /line_anima|lllite-depth/);
  assert.equal(await editor.locator('#sceneInsertOptions select option').count(), 2);
  assert.match(await editor.locator('#sceneInsertOptions select').innerText(), /Depth/);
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
  assert.equal(await editor.locator('#randomGroups [data-kind="scenes"] .randomCard').count(), 1);
  await harborRow.click();
  const sceneDialog = editor.locator('#sceneList .sceneDialog[open]');
  const savedPose = sceneDialog.locator('.cnModel').first();
  assert.equal(await savedPose.inputValue(), 'xinsir-openpose-sdxl.safetensors');
  await sceneDialog.locator('.sceneDone').click();
  assert.equal(await harborRow.count(), 1);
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
  assert.deepEqual(errors, []);
  console.log('Edge UI OK');
} finally {
  await browser.close();
}
