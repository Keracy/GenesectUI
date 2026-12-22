import { $ } from './dom.js';
export function mountLayout(ui) {
  const { call, heights } = ui;
  const savedHeights = new Map(Object.entries(heights));
  const heightRenderers = new Map(),
    foldRenderers = new Map();
  let heightWrites = Promise.resolve();
  function writeHeight(key, height) {
    ui.host.blockHeights.set(key, height);
    if (height === null) savedHeights.delete(key);
    else savedHeights.set(key, height);
    heightWrites = heightWrites
      .then(() => call('layout/height', { key, height }))
      .catch(() => {
        $('themeNote').textContent = 'Не удалось сохранить высоту блока. Размер действует до перезагрузки.';
        $('themeNote').hidden = false;
      });
  }
  function resizeBlock(target, label, min, { fold, tags, sharedName } = {}) {
    const key = 'block-' + (sharedName || target.id);
    const below = target.matches('textarea');
    const fields = tags ? [target, tags] : [target];
    const grip = document.createElement('div');
    grip.setAttribute('aria-label', 'Высота — ' + label);
    grip.className = 'heightGrip';
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'horizontal');
    if (target.id) grip.setAttribute('aria-controls', target.id);
    grip.title = 'Потяните для изменения высоты. Двойной щелчок или Home — вернуть исходную высоту.';
    if (fold) grip.title += ' Потяните вниз, чтобы свернуть панель, или вверх, чтобы развернуть.';
    if (below) {
      grip.classList.add('promptGrip');
      fields.at(-1).after(grip);
    } else target.before(grip);
    const maximum = () => (below ? 3200 : Math.max(min, Math.min(3200, innerHeight - 240)));
    const limit = (n) => Math.max(min, Math.min(maximum(), Math.round(n)));
    const size = () => Math.round((tags && !tags.hidden ? tags : target).getBoundingClientRect().height);
    function render(value) {
      for (const field of fields) {
        field.classList.toggle('sized', value != null);
        if (value == null) field.style.removeProperty('--block-height');
        else field.style.setProperty('--block-height', value + 'px');
      }
      const folded = fold && target.classList.contains('collapsed');
      grip.setAttribute('aria-valuemin', folded ? size() : min);
      grip.setAttribute('aria-valuemax', maximum());
      const actual = folded ? size() : limit(size() || value || min);
      grip.setAttribute('aria-valuenow', actual);
      grip.setAttribute(
        'aria-valuetext',
        folded ? 'Свёрнуто' : value == null ? 'Автоматически' : actual + ' пикс.'
      );
    }
    // Scene editors are disposable. Restore their shared size when the dialog opens.
    if (!sharedName) heightRenderers.set(key, render);
    render(savedHeights.get(key));
    function commit(value) {
      render(value);
      if ((savedHeights.get(key) ?? null) !== value) writeHeight(key, value);
    }
    let drag = null;
    grip.onfocus = () => render(savedHeights.get(key));
    grip.onpointerdown = (e) => {
      if (e.button !== 0 || !e.isPrimary || drag) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(e.pointerId);
      const folded = !!fold && target.classList.contains('collapsed');
      drag = { id: e.pointerId, start: e.clientY, height: size(), folded, snapped: folded };
      grip.classList.add('moving');
      document.body.classList.add('sizing');
    };
    grip.onpointermove = (e) => {
      if (drag?.id !== e.pointerId) return;
      const delta = e.clientY - drag.start;
      if (Math.abs(delta) < 3 && drag.value == null && drag.snapped === drag.folded) return;
      const height = drag.height + (below ? delta : -delta);
      if (fold) {
        // Start at the edge the pointer grabbed. A shorter return threshold avoids flicker.
        const snapped = drag.folded
          ? -delta < (drag.snapped ? 24 : 8)
          : height < min - (drag.snapped ? 8 : 24);
        if (snapped !== drag.snapped) fold(snapped, { preview: true });
        drag.snapped = snapped;
        if (snapped) return;
      }
      drag.value = limit(height);
      render(drag.value);
    };
    function finish(e) {
      if (drag?.id !== e.pointerId) return;
      const { value, snapped, folded } = drag;
      drag = null;
      grip.classList.remove('moving');
      document.body.classList.remove('sizing');
      const done = e.type === 'pointerup';
      if (fold && snapped !== folded) fold(done ? snapped : folded, { save: done });
      if (done && !snapped && value != null) commit(value);
      else render(savedHeights.get(key));
    }
    grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = finish;
    grip.ondblclick = () => {
      fold?.(false, { save: true });
      commit(null);
    };
    grip.onkeydown = (e) => {
      if (drag || !['ArrowUp', 'ArrowDown', 'Home', 'Enter'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (fold && target.classList.contains('collapsed')) {
        if (e.key !== 'ArrowDown') {
          fold(false, { save: true });
          render(savedHeights.get(key));
        }
        return;
      }
      if (fold && e.key === 'ArrowDown' && size() <= min) {
        fold(true, { save: true, keyboard: true });
        return;
      }
      const delta = (e.shiftKey ? 64 : 16) * (e.key === 'ArrowUp' ? -1 : 1);
      commit(e.key.startsWith('Arrow') ? limit(size() + (below ? delta : -delta)) : null);
    };
    return () => render(savedHeights.get(key));
  }
  function prepareBlock(block) {
    if (!block.matches('.editor,.promptBlock')) {
      const inner = document.createElement('div'),
        head = block.firstElementChild;
      inner.className = 'blockContents';
      while (head.nextSibling) inner.append(head.nextSibling);
      block.append(inner);
    }
  }

  return {
    foldRenderers,
    prepareBlock,
    resizeBlock,
    savedHeights,
    heightRenderers,
    get heightWrites() {
      return heightWrites;
    },
  };
}
