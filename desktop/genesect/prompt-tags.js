import { $ } from './editor/dom.js';
// Offsets belong to the unmodified textarea. A view change never serializes the tags.
export function splitPromptTags(text, negative = false) {
  const entries = [],
    stack = [],
    closing = { '(': ')', '{': '}', '[': ']', '<': '>' };
  let start = 0,
    last = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (closing[ch]) stack.push(closing[ch]);
    else if (ch && ch === stack.at(-1)) stack.pop();
    if (i !== text.length && (stack.length || !/[,\n]/.test(ch))) continue;
    const raw = text.slice(start, i);
    const value = raw.replace(/^\s*\\\r?\n/, '').trim();
    if (value) {
      const begin = start + raw.indexOf(value);
      entries.push({
        value,
        start: begin,
        end: begin + value.length,
        before: text.slice(last, begin),
        fixed: negative && /[{}\[\]()<>|\\]|__.+__|\b(?:BREAK|AND)\b/.test(value),
      });
      last = begin + value.length;
    }
    start = i + 1;
  }
  return entries;
}

export function mountPromptTags(ui) {
  const { resizeBlock, unfold, plainPositiveIds, editorIds } = ui;
  const promptTags = (() => {
    const views = new WeakMap();
    function button(cls, text, title) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = text;
      b.title = title;
      return b;
    }
    function mount(field, anchor, name = field.id) {
      if (views.has(field)) {
        views.get(field).restoreHeight?.();
        return;
      }
      const readOnly = field.id === 'framePrompt';
      const pref = 'tagView.' + name;
      const toggle = button('promptViewSwitch', 'Теги', 'Показать отдельные теги');
      toggle.dataset.promptView = name;
      if (anchor) anchor.before(toggle);
      else field.closest('.promptBlock').querySelector('.blockHead').append(toggle);
      const box = document.createElement('div');
      box.className = 'promptTagBox';
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', 'Теги промпта');
      field.after(box);
      const sharedName = field.closest('.sceneDialog') ? name : null;
      const label =
        field.labels?.[0]?.textContent.trim() || (sharedName ? 'негативный промпт сцены' : 'промпт Upscale');
      const restoreHeight = readOnly ? null : resizeBlock(field, label, 56, { tags: box, sharedName });
      const read = () => (readOnly ? field.textContent : field.value);
      let snapshot, parts;
      function write(next) {
        if (snapshot !== read()) {
          render();
          return false;
        }
        if (field.matches(':disabled') || field.readOnly || next === snapshot) return false;
        const max = field.maxLength > 0 ? field.maxLength : 16000;
        if (next.length > max) {
          ui.host.notify('Промпт длиннее ' + max.toLocaleString('ru') + ' знаков. Изменение не применено.');
          return false;
        }
        field.value = next;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      function remove(i) {
        const prev = parts[i - 1],
          next = parts[i + 1];
        if (!prev && !next) return write('');
        if (next) return write(snapshot.slice(0, parts[i].start) + snapshot.slice(next.start));
        return write(snapshot.slice(0, prev.end));
      }
      function append(text) {
        const sep = !snapshot.trim() || /[\n,]\s*$/.test(snapshot) ? '' : ', ';
        if (write(snapshot + sep + text)) box.scrollTop = box.scrollHeight;
      }
      function edit(node, i) {
        if (field.matches(':disabled') || field.readOnly) return;
        const part = parts[i],
          original = snapshot;
        const input = document.createElement('input');
        input.className = 'promptTagInput';
        input.type = 'text';
        input.spellcheck = false;
        input.value = part?.value || '';
        input.placeholder = 'Введите тег';
        const initial = input.value;
        input.setAttribute('aria-label', part ? 'Изменить тег' : 'Добавить теги через запятую');
        input.style.width = Math.max(150, node.offsetWidth + 20) + 'px';
        node.replaceWith(input);
        input.focus();
        input.select();
        function finish(save, focus) {
          input.onblur = null;
          const text = input.value.trim();
          input.replaceWith(node);
          if (save && text && original === read() && text !== initial) {
            if (part) write(original.slice(0, part.start) + text + original.slice(part.end));
            else append(text);
          }
          if (focus) (box.children[i]?.querySelector('.promptTagName') || box.lastElementChild)?.focus();
        }
        input.oninput = input.onchange = (e) => e.stopPropagation();
        input.onblur = () => finish(true, false);
        input.onkeydown = (e) => {
          e.stopPropagation();
          if (e.isComposing) return;
          if (e.key === 'Escape' || e.key === 'Enter') {
            e.preventDefault();
            finish(e.key === 'Enter', true);
          }
        };
      }
      function render() {
        if (box.hidden || snapshot === read()) return;
        snapshot = read();
        parts = splitPromptTags(snapshot);
        const list = document.createDocumentFragment();
        parts.forEach(({ value }, i) => {
          const chip = document.createElement('span');
          chip.className = 'promptTag';
          if (readOnly) chip.textContent = value;
          else {
            const title = button('promptTagName', value, 'Изменить тег');
            const cut = button('promptTagRemove', '×', 'Убрать тег');
            cut.setAttribute('aria-label', 'Убрать тег «' + value + '»');
            title.onclick = () => edit(chip, i);
            cut.onclick = () => {
              if (remove(i))
                (box.children[i]?.querySelector('.promptTagRemove') || box.lastElementChild)?.focus({
                  preventScroll: true,
                });
            };
            chip.append(title, cut);
          }
          list.append(chip);
        });
        if (!readOnly) {
          const add = button('promptTagAdd', '+ Добавить', 'Добавить один или несколько тегов через запятую');
          add.onclick = () => edit(add, parts.length);
          list.append(add);
        }
        box.replaceChildren(list);
      }
      function show(tags) {
        field.classList.toggle('viewAsTags', tags);
        box.hidden = !tags;
        toggle.replaceChildren(ui.host.icon(tags ? 'text' : 'tag'));
        toggle.title = tags ? 'Показать промпт текстом' : 'Показать отдельные теги';
        toggle.setAttribute('aria-label', toggle.title);
        if (tags) render();
      }
      toggle.onclick = (e) => {
        e.preventDefault();
        unfold(field);
        const details = toggle.closest('details');
        if (details) details.open = true;
        const tags = box.hidden;
        show(tags);
        parent.remember(pref, tags);
      };
      if (!readOnly) {
        field.addEventListener('input', render);
        field.addEventListener('invalid', () => show(false));
        field.form?.addEventListener('reset', () => queueMicrotask(render));
      }
      views.set(field, { render, append, restoreHeight, show });
      show(parent.readPref(pref, false));
    }
    function refresh(...ids) {
      for (const id of ids) views.get($(id))?.render();
    }
    function scene(row) {
      for (const trigger of row.querySelectorAll('.improvePrompt')) {
        trigger.title = trigger.hasAttribute('data-negative')
          ? 'Сгенерировать негативный промпт'
          : 'Улучшить промпт';
        trigger.setAttribute('aria-label', trigger.title);
        trigger.replaceChildren(ui.host.icon('sparkles'));
      }
      mount(row.querySelector('.positive'), row.querySelector('[data-improve=scene]'), 'scenePrompt');
      mount(row.querySelector('.exclude'), row.querySelector('[data-negative=scene]'), 'sceneNegative');
    }
    for (const id of [
      ...plainPositiveIds,
      'plainNeg',
      'labPrompt',
      'labNeg',
      ...editorIds,
      'plainOverride',
      'batchOverride',
      'labOverride',
    ]) {
      mount(
        $(id),
        id === 'plainOverride' || id === 'batchOverride'
          ? $(id)
          : document.querySelector(
              '[data-generate="' + id + '"],[data-improve="' + id + '"],[data-negative="' + id + '"]'
            )
      );
    }
    for (const id of ['tagPositive', 'tagNegative']) {
      const field = $(id),
        label = field.labels[0],
        head = document.createElement('div');
      head.className = 'promptTagHeading';
      label.before(head);
      head.append(label);
      mount(field, label);
      field.nextElementSibling.addEventListener('focusin', () => field.onfocus());
    }
    mount($('framePrompt'), $('copyPrompt'));
    for (const id of ['vidPrompt', 'vidNegative']) resizeBlock($(id), $(id).labels[0].textContent, 56);
    return {
      refresh,
      scene,
      showText: (field) => views.get(field).show(false),
      append: (field, text) => views.get(field).append(text),
    };
  })();

  return { promptTags };
}
