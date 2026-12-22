import { $ } from './dom.js';
export function mountPose(ui) {
  const { token, libBusy, cnUrl, cnOptions, call, lib, renderLibrary, poseDetector } = ui;
  // Library pose editor. Only the server renderer writes the final OpenPose map.

  const detector = $('poseDetector');
  detector.onchange = () => parent.remember('poseDetector', detector.value);
  let detectedWith;
  const dialog = $('poseMaker'),
    canvas = $('poseCanvas'),
    ctx = canvas.getContext('2d'),
    stage = $('poseStage');
  const joint = $('poseJoint'),
    person = $('posePerson'),
    name = $('poseName'),
    format = $('poseFormat');
  const labels = [
    'Нос',
    'Шея',
    'Правое плечо',
    'Правый локоть',
    'Правое запястье',
    'Левое плечо',
    'Левый локоть',
    'Левое запястье',
    'Правое бедро',
    'Правое колено',
    'Правая лодыжка',
    'Левое бедро',
    'Левое колено',
    'Левая лодыжка',
    'Правый глаз',
    'Левый глаз',
    'Правое ухо',
    'Левое ухо',
  ];
  const limbs = [
    [1, 2],
    [1, 5],
    [2, 3],
    [3, 4],
    [5, 6],
    [6, 7],
    [1, 8],
    [8, 9],
    [9, 10],
    [1, 11],
    [11, 12],
    [12, 13],
    [1, 0],
    [0, 14],
    [14, 16],
    [0, 15],
    [15, 17],
  ];
  const template = [
    [0, -0.39],
    [0, -0.28],
    [-0.12, -0.27],
    [-0.16, -0.1],
    [-0.19, 0.06],
    [0.12, -0.27],
    [0.16, -0.1],
    [0.19, 0.06],
    [-0.075, 0.055],
    [-0.09, 0.24],
    [-0.105, 0.43],
    [0.075, 0.055],
    [0.09, 0.24],
    [0.105, 0.43],
    [-0.025, -0.405],
    [0.025, -0.405],
    [-0.052, -0.39],
    [0.052, -0.39],
  ];
  let pose,
    index,
    part,
    source,
    photo,
    drag,
    undo,
    clean,
    busy,
    editingPose = null;
  let marking = false,
    inline = null,
    placeSelected = false;
  const validFigure = (p) => p.slice(0, 18).filter(Boolean).length >= 2;
  const emptyFigure = () => Array(134).fill(null);
  // Visibility belongs to this editor session only. The saved pose includes every figure.
  let hidden = [];
  function syncFigures() {
    if (!pose.people[index] || hidden[index]) index = pose.people.findIndex((_, i) => !hidden[i]);
    if (person.children.length !== pose.people.length) {
      person.replaceChildren();
      pose.people.forEach((_, i) => {
        const row = $('poseFigureTemplate').content.firstElementChild.cloneNode(true);
        const select = row.querySelector('.poseSelect'),
          eye = row.querySelector('.poseEye');
        select.textContent = 'Фигура ' + (i + 1);
        select.onclick = () => {
          if (drag) return;
          if (i !== index) marking = false;
          hidden[i] = false;
          index = i;
          clean = false;
          sync();
        };
        eye.onclick = () => {
          if (drag) return;
          if (i === index) marking = false;
          hidden[i] = !hidden[i];
          sync();
        };
        person.append(row);
      });
    }
    Array.from(person.children).forEach((row, i) => {
      row.classList.toggle('active', i === index);
      row.classList.toggle('muted', hidden[i]);
      row.querySelector('.poseSelect').setAttribute('aria-pressed', String(i === index));
      const eye = row.querySelector('.poseEye');
      eye.title = (hidden[i] ? 'Показать' : 'Скрыть') + ' фигуру ' + (i + 1);
      eye.setAttribute('aria-label', eye.title);
    });
    const count = hidden.filter(Boolean).length;
    $('poseVisibility').hidden = pose.people.length < 2;
    $('poseShowAll').disabled = !count;
    $('poseSolo').disabled = pose.people.length - count < 2;
    $('poseHiddenNote').hidden = !count;
    $('poseMove').disabled = index < 0 || marking;
    canvas.style.cursor = index < 0 ? 'default' : 'crosshair';
  }
  $('poseSolo').onclick = () => {
    if (drag || index < 0) return;
    hidden = pose.people.map((_, i) => i !== index);
    sync();
  };
  $('poseShowAll').onclick = () => {
    if (!drag) {
      hidden.fill(false);
      sync();
    }
  };
  const message = (text, problem = false) => {
    $('poseMessage').textContent = text;
    $('poseMessage').classList.toggle('problem', problem);
  };
  const clamp = (n, max) => Math.max(1, Math.min(max - 1, n));
  const loc = (x, y) => [clamp(x, pose.w), clamp(y, pose.h)];
  function figure() {
    const { w, h, people } = pose,
      scale = Math.min(w * 1.35, h),
      x = w * [0.5, 0.75, 0.25, 0.62, 0.38][people.length % 5];
    return template
      .map(([dx, dy]) => loc(x + dx * scale, h * 0.5 + dy * scale))
      .concat(Array(116).fill(null));
  }
  function fit() {
    if (!dialog.open || !pose) return;
    const scale = Math.min(stage.clientWidth / pose.w, stage.clientHeight / pose.h);
    canvas.style.width = pose.w * scale + 'px';
    canvas.style.height = pose.h * scale + 'px';
    draw();
  }
  new ResizeObserver(fit).observe(stage);
  function draw() {
    const { w, h, people } = pose;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, w, h);
    if (photo && !clean) {
      ctx.globalAlpha = +$('poseBlend').value / 100;
      ctx.drawImage(photo, 0, 0, w, h);
      ctx.globalAlpha = 1;
    }
    const unit = w / Math.max(1, canvas.getBoundingClientRect().width),
      thick = Math.max(1, Math.round(Math.max(w, h) / 400));
    function line(a, b, color, width) {
      if (!a || !b) return;
      ctx.beginPath();
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    function dot(point, color, r, ring = false) {
      if (!point) return;
      ctx.beginPath();
      ctx.arc(...point, r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      if (ring) {
        ctx.lineWidth = unit * 2;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
      }
    }
    people.forEach((p, i) => {
      if (hidden[i]) return;
      ctx.globalAlpha = clean || i === index ? 1 : 0.6;
      limbs.forEach(([a, b], n) =>
        line(p[a], p[b], 'hsl(' + n * 20 + ' 90% 39%)', clean ? thick * 2 : Math.max(thick * 2, unit * 4))
      );
      if (pose.face) for (let k = 24; k < 92; k++) dot(p[k], '#fff', 2);
      if (pose.hands)
        for (const start of [92, 113]) {
          for (let k = 1; k <= 20; k++)
            line(p[start + (k % 4 === 1 ? 0 : k - 1)], p[start + k], 'hsl(' + (k - 1) * 18 + ' 100% 50%)', 2);
          for (let k = 0; k <= 20; k++) dot(p[start + k], '#ff4545', 2);
        }
      for (let k = 0; k < 18; k++)
        dot(
          p[k],
          'hsl(' + k * 20 + ' 100% 54%)',
          clean ? 4 : unit * (i === index ? 6 : 4),
          !clean && i === index && part === k
        );
    });
    ctx.globalAlpha = 1;
  }
  function sync() {
    syncFigures();
    const p = pose.people[index];
    if (!p) marking = false;
    $('poseGuide').hidden = !marking || clean;
    $('poseHelp').hidden = marking;
    $('poseManual').hidden = marking;
    $('poseManual').disabled = !p && pose.people.length >= 12;
    $('poseDone').disabled = !p || !validFigure(p);
    if (marking) {
      const step = document.createElement('span');
      step.textContent = part + 1 + ' / ' + labels.length;
      $('poseStep').replaceChildren(step, labels[part]);
      $('poseSkip').textContent = p[part] ? 'Далее' : 'Пропустить';
      canvas.setAttribute('aria-label', 'Укажите точку «' + labels[part] + '»');
    } else canvas.setAttribute('aria-label', 'Холст OpenPose');
    joint.replaceChildren(...labels.map((text, k) => new Option(text + (p && !p[k] ? ' · нет' : ''), k)));
    joint.value = String(part);
    joint.disabled = !p;
    $('poseHide').disabled = !p?.[part];
    $('poseRemove').disabled = !p;
    $('poseAdd').disabled = pose.people.length >= 12 || (marking && !validFigure(p));
    $('poseSave').disabled = !pose.people.length || !pose.people.every(validFigure);
    $('poseUndo').disabled = !undo.length;
    $('poseClean').setAttribute('aria-pressed', String(clean));
    $('poseScale').hidden = !p || marking;
    $('poseSize').textContent = pose.w + ' × ' + pose.h;
    for (const id of ['poseBlendLabel', 'poseBlank', 'poseDetectAgain']) $(id).hidden = !source;
    $('poseExtras').hidden = !pose.people.some((points) => points.slice(24).some(Boolean));
    $('poseDepthLabel').hidden = !source || !!editingPose || !!inline;
    $('poseFormatLabel').hidden = !!source;
    $('poseHands').checked = pose.hands;
    $('poseFace').checked = pose.face;
    format.value = pose.w + 'x' + pose.h;
    $('poseClean').textContent = clean ? 'К правке' : 'Только карта';
    fit();
  }
  function scaleFigure(scale) {
    const p = pose.people[index],
      valid = p.filter(Boolean);
    if (!valid.length) return;
    const center = [0, 1].map((k) => {
      const coords = valid.map((q) => q[k]);
      return (Math.min(...coords) + Math.max(...coords)) / 2;
    });
    const result = p.map((q) => q && q.map((v, k) => center[k] + (v - center[k]) * scale));
    if (result.some((q) => q && (q[0] < 1 || q[0] >= pose.w || q[1] < 1 || q[1] >= pose.h))) {
      message('Фигура выходит за края. Переместите её ближе к центру.', true);
      return;
    }
    record();
    pose.people[index] = result;
    message('');
    sync();
  }
  $('poseDown').onclick = () => scaleFigure(0.9);
  $('poseUp').onclick = () => scaleFigure(1.1);
  function record() {
    undo.push(structuredClone({ pose, index, part, hidden, marking }));
    if (undo.length > 50) undo.shift();
    clean = false;
  }
  function reset(data, key = '', image = null, withTemplate = !key) {
    hidden = data.people.map(() => false);
    pose = data;
    photo = image;
    source = key;
    index = 0;
    part = 1;
    undo = [];
    drag = null;
    clean = false;
    marking = false;
    $('poseMove').checked = parent.readPref('poseMove', false);
    $('poseDepth').checked = parent.readPref('poseDepth', false);
    $('poseBlend').value = parent.readPref('poseBlend', 50);
    message('');
    if (withTemplate && !pose.people.length) {
      pose.people.push(figure());
      hidden.push(false);
    }
    if (!pose.people.length) message('Поза не распознана. Нажмите «Расставить точки с нуля».');
    sync();
  }
  const blank = () => {
    const size = parent.readPref('poseFormat', '832x1216');
    const [w, h] = ([...format.options].some((o) => o.value === size) ? size : '832x1216')
      .split('x')
      .map(Number);
    reset({
      w,
      h,
      people: [],
      face: parent.readPref('poseFace', true),
      hands: parent.readPref('poseHands', true),
    });
  };
  $('poseUndo').onclick = () => {
    if (!undo.length || drag) return;
    placeSelected = false;
    const previous = undo.pop();
    if (previous.pose.people.length !== pose.people.length) hidden = previous.hidden;
    ({ pose, index, part, marking } = previous);
    clean = false;
    message('');
    sync();
  };
  $('poseClean').onclick = () => {
    clean = !clean;
    sync();
  };
  $('poseBlend').oninput = () => {
    clean = false;
    sync();
  };
  $('poseBlank').onclick = blank;
  function beginManual() {
    if (drag || !pose || (index < 0 && pose.people.length >= 12)) return;
    record();
    if (index < 0) {
      index = pose.people.length;
      hidden.push(false);
    }
    pose.people[index] = emptyFigure();
    part = 0;
    marking = true;
    if (source && Number($('poseBlend').value) === 0) $('poseBlend').value = 50;
    message('Клик ставит точку, Tab выбирает следующую. Стороны указаны для самой фигуры.');
    sync();
  }
  function finishManual() {
    marking = false;
    message('Тяните точки для правки. Чтобы добавить ещё одну фигуру, нажмите «＋ Фигура».');
    sync();
  }
  function advance() {
    if (marking && !pose.people[index][part]) record();
    part = (part + 1) % labels.length;
    if (marking && part === 0) {
      if (validFigure(pose.people[index])) {
        finishManual();
        return;
      }
      message('Укажите хотя бы две точки тела.', true);
    }
    sync();
  }
  $('poseManual').onclick = beginManual;
  $('poseSkip').onclick = () => {
    if (!drag) advance();
  };
  $('poseDone').onclick = () => {
    if (!drag) finishManual();
  };
  $('poseAdd').onclick = () => {
    record();
    index = pose.people.length;
    pose.people.push(marking ? emptyFigure() : figure());
    hidden.push(false);
    part = marking ? 0 : 1;
    message('');
    sync();
  };
  $('poseRemove').onclick = () => {
    record();
    marking = false;
    pose.people.splice(index, 1);
    hidden.splice(index, 1);
    index = Math.max(0, index - 1);
    message('');
    sync();
  };
  $('poseHide').onclick = () => {
    record();
    const p = pose.people[index];
    p[part] = null;
    if (part === 4) p.fill(null, 113, 134);
    if (part === 7) p.fill(null, 92, 113);
    if (part === 0) p.fill(null, 24, 92);
    sync();
  };
  joint.onchange = () => {
    part = +joint.value;
    clean = false;
    sync();
  };
  $('poseHands').onchange = () => {
    record();
    pose.hands = $('poseHands').checked;
    sync();
  };
  $('poseFace').onchange = () => {
    record();
    pose.face = $('poseFace').checked;
    sync();
  };
  format.onchange = () => {
    const [w, h] = format.value.split('x').map(Number);
    record();
    const scale = Math.min(w / pose.w, h / pose.h);
    pose.people = pose.people.map((p) =>
      p.map(
        (q) =>
          q && [clamp((q[0] - pose.w / 2) * scale + w / 2, w), clamp((q[1] - pose.h / 2) * scale + h / 2, h)]
      )
    );
    pose.w = w;
    pose.h = h;
    sync();
  };
  function xy(e) {
    const r = canvas.getBoundingClientRect();
    return loc(((e.clientX - r.left) * pose.w) / r.width, ((e.clientY - r.top) * pose.h) / r.height);
  }
  function move(e) {
    if (!drag || drag.id !== e.pointerId) return;
    const to = xy(e),
      p = pose.people[index],
      { from, points, all } = drag;
    let dx = to[0] - from[0],
      dy = to[1] - from[1];
    if (all) {
      const xs = points.filter(Boolean).map((q) => q[0]),
        ys = points.filter(Boolean).map((q) => q[1]);
      dx = Math.max(-Math.min(...xs), Math.min(pose.w - 1 - Math.max(...xs), dx));
      dy = Math.max(-Math.min(...ys), Math.min(pose.h - 1 - Math.max(...ys), dy));
    } else p[part] = to;
    // Face and hand keypoints follow the nose or the corresponding wrist.
    const range = all
      ? [0, 134]
      : part === 0
        ? [24, 92]
        : part === 7
          ? [92, 113]
          : part === 4
            ? [113, 134]
            : [0, 0];
    for (let k = range[0]; k < range[1]; k++) {
      const q = points[k];
      if (q) p[k] = loc(q[0] + dx, q[1] + dy);
    }
    draw();
  }
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || drag || index < 0) return;
    if (clean) {
      clean = false;
      sync();
      return;
    }
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    const all = e.shiftKey || $('poseMove').checked;
    const placing = marking || (placeSelected && !all);
    placeSelected = false;
    if (placing) {
      // Allow closely spaced joints and overlapping bodies without selecting a neighbour.
      record();
      const points = structuredClone(pose.people[index]);
      drag = { id: e.pointerId, placing: true, points, from: points[part] || xy(e) };
      canvas.setPointerCapture(e.pointerId);
      move(e);
      return;
    }
    const at = xy(e);
    let best = (16 * pose.w) / canvas.getBoundingClientRect().width,
      hit = null;
    pose.people.forEach((p, i) =>
      p.slice(0, 18).forEach((q, k) => {
        if (!q || hidden[i]) return;
        const d = Math.hypot(q[0] - at[0], q[1] - at[1]);
        if (d < best || (d === best && i === index)) {
          best = d;
          hit = [i, k];
        }
      })
    );
    record();
    if (hit) [index, part] = hit;
    const points = structuredClone(pose.people[index]);
    drag = { id: e.pointerId, all, points, from: all ? at : points[part] || at };
    canvas.setPointerCapture(e.pointerId);
    if (!all && !hit) move(e);
    message('');
    sync();
  };
  canvas.onpointermove = move;
  canvas.onpointerup = (e) => {
    if (!drag?.placing || drag.id !== e.pointerId) return;
    move(e);
    drag = null;
    sync();
  };
  canvas.onpointercancel = (e) => {
    if (drag?.placing && drag.id === e.pointerId) {
      pose.people[index] = drag.points;
      undo.pop();
      drag = null;
      sync();
    }
  };
  canvas.onlostpointercapture = () => {
    drag = null;
    sync();
  };
  canvas.onblur = () => {
    placeSelected = false;
  };
  canvas.onkeydown = (e) => {
    if (
      e.key !== 'Tab' ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.shiftKey ||
      e.isComposing ||
      clean ||
      index < 0 ||
      (!marking && $('poseMove').checked)
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    if (busy || drag || e.repeat) return;
    placeSelected = !marking;
    advance();
  };
  dialog.onkeydown = (e) => {
    if (
      e.key === 'Delete' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      !e.isComposing &&
      !e.target.matches('input:not([type=checkbox],[type=range]),textarea') &&
      !e.target.isContentEditable
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat && !busy && !drag) $('poseHide').click();
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && e.target !== name) {
      e.preventDefault();
      $('poseUndo').click();
    }
  };

  async function task(text, fn) {
    if (busy) return;
    message(text);
    busy = true;
    libBusy(dialog, true);
    try {
      await fn();
    } catch (error) {
      message(error.message, true);
    } finally {
      busy = false;
      libBusy(dialog, false);
    }
  }
  async function load(data, key) {
    let image = null;
    if (key) {
      image = new Image();
      image.src = cnUrl(key);
      await image.decode();
    }
    reset(data, key, image);
  }
  async function processPose(method, body) {
    const response = await fetch('/control/process/' + method, {
      method: 'POST',
      headers: { 'X-Session': token },
      body,
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.message);
    return result;
  }
  async function manualReference(ref, withTemplate = false) {
    const key = typeof ref === 'string' ? ref : (await processPose('ready', ref)).source;
    const image = new Image();
    image.src = cnUrl(key);
    await image.decode();
    reset(
      { w: image.naturalWidth, h: image.naturalHeight, people: [], face: false, hands: false },
      key,
      image,
      withTemplate
    );
    if (!withTemplate) beginManual();
  }
  async function detect(file, replace = false) {
    const method = detector.value === 'sdpose' ? 'sdpose-points' : 'pose-points';
    let result;
    try {
      result = await processPose(method, file);
    } catch (error) {
      if (replace) throw error;
      await manualReference(file);
      message('Не удалось распознать позу. Расставьте точки вручную.');
      return;
    }
    if (replace && !result.pose.people.length) throw Error('Фигуры не найдены. Прежняя разметка сохранена.');
    await load(result.pose, result.source);
    detectedWith = detector.value;
    if (!pose.people.length) {
      beginManual();
      message('Фигуры не найдены. Расставьте точки вручную.');
    }
  }
  const detecting = (fn) =>
    task('Распознаю позу с помощью ' + detector.selectedOptions[0].textContent + '…', fn);
  const upload = (file) => {
    if (!file || file.size > 32 * 1024 * 1024) {
      message('Выберите изображение до 32 МБ.', true);
      return;
    }
    const run = marking ? (fn) => task('Открываю референс…', fn) : detecting;
    run(async () => {
      if (marking) await manualReference(file);
      else await detect(file);
      if (!name.value.trim() && file.name) name.value = file.name.replace(/\.[^.]+$/, '').slice(0, 100);
    });
  };
  $('poseDetectAgain').onclick = async () => {
    if (
      !source ||
      busy ||
      !(await ui.host.ask(
        'Распознать позу заново?',
        'Текущие точки будут заменены результатом нового распознавания.',
        'Распознать'
      ))
    )
      return;
    detecting(async () => {
      const response = await fetch(cnUrl(source));
      if (!response.ok) throw Error('Не удалось загрузить референс.');
      await detect(await response.blob(), true);
    });
  };
  $('poseUpload').onclick = () => $('poseFile').click();
  $('poseFile').onchange = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) upload(file);
  };
  dialog.ondragover = (e) => e.preventDefault();
  dialog.ondrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files[0];
    if (file) upload(file);
  };
  document.addEventListener(
    'paste',
    (e) => {
      if (!dialog.open) return;
      const file = Array.from(e.clipboardData?.files || []).find((f) => f.type.startsWith('image/'));
      if (file) {
        e.stopImmediatePropagation();
        e.preventDefault();
        upload(file);
      }
    },
    true
  );
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  $('poseClose').onclick = () => dialog.close();
  dialog.onclose = () => {
    photo = null;
    undo = [];
    drag = null;
    inline = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  $('poseSave').onclick = () => {
    if (inline) {
      task('Создаю карту OpenPose…', async () => {
        const { map } = await processPose('pose-render', JSON.stringify(pose));
        inline.apply({ map, source: source || map }, detectedWith);
        dialog.close();
      });
      return;
    }
    const text = name.value.trim(),
      depth = !editingPose && !!source && $('poseDepth').checked;
    if (!text) {
      message('Введите название набора.', true);
      name.focus();
      return;
    }
    if (
      ui.library.items.some((it) => it.id !== editingPose?.id && it.name.toLowerCase() === text.toLowerCase())
    ) {
      message('Такое название уже есть. Выберите другое.', true);
      name.focus();
      return;
    }
    task(depth ? 'Создаю OpenPose и Depth…' : 'Сохраняю OpenPose…', async () => {
      const select = document.createElement('select');
      cnOptions(select);
      const result = await call('library/create-pose', {
        name: text,
        pose,
        source,
        depth,
        model: select.value,
        detector: detectedWith,
        id: editingPose?.id,
        revision: editingPose?.revision,
      });
      dialog.close();
      $('libSearch').value = '';
      $('libKind').value = 'all';
      $('libError').textContent = '';
      if (!lib.open) {
        ui.cardDeck.reloadShelf(true);
        ui.host.notify('Поза сохранена · ' + text);
        return;
      }
      ui.library.selected.clear();
      ui.library.selected.add(result.id);
      try {
        ui.library.items = (await call('library/list')).items;
        renderLibrary();
        $('libGrid').scrollTop = 0;
      } catch (e) {
        $('libError').textContent = 'Набор сохранён. Откройте библиотеку заново.';
      }
    });
  };
  return function (item, update = false, destination = null) {
    inline = destination;
    editingPose = update ? item : null;
    detectedWith = detector.value =
      inline?.detector || poseDetector(item?.cards.find((c) => c.kind === 'openpose'));
    $('poseNameLabel').hidden = !!inline;
    dialog.showModal();
    blank();
    name.value = editingPose ? item.name : item ? item.name.slice(0, 90) + ' · копия' : '';
    $('poseTitle').textContent = inline
      ? 'Разметка OpenPose'
      : editingPose
        ? 'Редактировать OpenPose'
        : item?.editable
          ? 'Править копию OpenPose'
          : 'Создать OpenPose';
    $('poseSave').textContent = inline
      ? 'Применить карту'
      : editingPose
        ? 'Сохранить изменения'
        : 'Сохранить в библиотеку';
    dialog.querySelector('.posePanel').scrollTop = 0;
    const draft = () => JSON.stringify([name.value, pose, source, $('poseDepth').checked]);
    let initial = draft();
    dialog.hasDraft = () => draft() !== initial;
    if (inline) {
      if (!inline.map && !inline.ref) return;
      $('poseSave').disabled = true;
      task('Открываю референс…', async () => {
        const saved = inline.map && (await call('control/pose', { map: inline.map })).pose;
        if (saved?.people.length) await load(saved, inline.ref === inline.map ? '' : inline.ref);
        else if (inline.ref) await manualReference(inline.ref, true);
        else blank();
        initial = draft();
      });
      return;
    }
    if (!item) {
      name.focus();
      return;
    }
    if (editingPose) $('poseSave').disabled = true;
    task('Загружаю позу…', async () => {
      const key =
        item.cards.find((c) => c.kind === 'openpose' && c.source !== c.map)?.source ||
        (!editingPose && item.cards.find((c) => c.source !== c.map)?.source) ||
        '';
      if (item.editable) await load((await call('library/pose', { id: item.id })).pose, key);
      else await detect(await (await fetch(cnUrl(key))).blob());
      $('poseDepth').checked = !!key && item.cards.some((c) => c.kind === 'depth' && c.source === key);
      initial = draft();
    });
  };
}
