'use strict';
const $ = (id) => document.getElementById(id);
const viewer = $('viewer'),
  sheet = $('sheet'),
  stage = $('stage'),
  grid = $('grid'),
  project = $('project');
let items = [],
  shown = [],
  videos = false,
  current = '',
  version = '',
  epoch = 0,
  refreshing = false,
  failures = 0;
const fmt = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
const stamp = (i) => fmt.format(i[2] * 1000);
const isVideo = (i) => i[0].endsWith('.mp4');

function reset() {
  epoch++;
  version = '';
  items = [];
  shown = [];
  current = '';
  failures = 0;
  if (sheet.open) sheet.close();
  if (viewer.open) viewer.close();
  thumbnails.disconnect();
  grid.replaceChildren();
  project.replaceChildren();
  stage.replaceChildren();
  $('prompt').textContent = '';
  $('params').replaceChildren();
  $('pin').value = '';
  $('library').hidden = true;
  $('gate').hidden = false;
}
const post = (path, data) =>
  fetch('/g/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
$('login').onsubmit = async (e) => {
  e.preventDefault();
  $('submit').disabled = true;
  $('loginError').textContent = '';
  try {
    const res = await post('login', { pin: $('pin').value });
    if (!res.ok) {
      $('loginError').textContent =
        res.status === 429 ? 'Слишком много попыток. Подождите минуту.' : 'Неверный PIN-код';
      $('pin').select();
      return;
    }
    $('pin').value = '';
    await refresh();
  } catch {
    $('loginError').textContent = 'Нет связи с компьютером.';
  } finally {
    $('submit').disabled = false;
  }
};
$('logout').onclick = async () => {
  try {
    await post('logout', {});
  } finally {
    reset();
  }
};
async function refresh() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  const request = epoch;
  try {
    const res = await fetch('/g/index', {
      headers: version ? { 'If-None-Match': version } : {},
      signal: AbortSignal.timeout?.(15000),
    });
    if (request !== epoch) return;
    if (res.status === 401) {
      reset();
      return;
    }
    if (!res.ok && res.status !== 304) throw Error();
    $('offline').hidden = true;
    failures = 0;
    if (res.status === 304) return;
    const data = await res.json();
    if (request !== epoch) return;
    const last = project.value;
    items = data.items;
    project.replaceChildren(
      new Option('Все проекты', '*'),
      ...Object.entries(data.projects).map(([id, name]) => new Option(name || 'Без названия', id)),
      new Option('Без проекта', '')
    );
    if ([...project.options].some((o) => o.value === last) && version) project.value = last;
    version = res.headers.get('ETag');
    $('gate').hidden = true;
    $('library').hidden = false;
    render();
    if (current) {
      if (shown.some((i) => i[0] === current)) position();
      else {
        sheet.close();
        viewer.close();
      }
    }
  } catch {
    if (request !== epoch) return;
    if (++failures >= 2) reset();
    $('offline').hidden = false;
    if ($('library').hidden)
      $('loginError').textContent = 'Не удалось загрузить галерею. Проверьте подключение.';
  } finally {
    refreshing = false;
  }
}
const thumbnails = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const v = entry.target;
      v.src = v.dataset.src;
      thumbnails.unobserve(v);
    }
  },
  { rootMargin: '250px' }
);
function tile(i) {
  const btn = document.createElement('button'),
    video = isVideo(i);
  const media = document.createElement(video ? 'video' : 'img');
  btn.dataset.key = i[0];
  btn.setAttribute('aria-label', (video ? 'Видео ' : 'Кадр ') + stamp(i));
  btn.append(media);
  if (video) {
    media.muted = true;
    media.playsInline = true;
    media.preload = 'metadata';
    media.dataset.src = '/g/view/' + i[0] + '#t=0.1';
    thumbnails.observe(media);
    const label = document.createElement('span');
    label.textContent = '▶ Видео';
    btn.append(label);
  } else {
    media.loading = 'lazy';
    media.decoding = 'async';
    media.alt = '';
    media.src = '/g/thumb/' + i[0];
  }
  btn.onclick = () => openItem(i[0]);
  return btn;
}
function render() {
  shown = items.filter((i) => isVideo(i) === videos && (project.value === '*' || i[1] === project.value));
  $('photos').setAttribute('aria-pressed', String(!videos));
  $('videos').setAttribute('aria-pressed', String(videos));
  $('count').textContent = shown.length;
  $('empty').hidden = !!shown.length;
  $('empty').textContent = videos ? 'Здесь пока нет видео' : 'Здесь пока нет изображений';
  const old = new Map(Array.from(grid.children, (b) => [b.dataset.key, b]));
  let at = grid.firstChild;
  for (const i of shown) {
    const btn = old.get(i[0]) || tile(i);
    if (btn !== at) grid.insertBefore(btn, at);
    at = btn.nextSibling;
    old.delete(i[0]);
  }
  for (const btn of old.values()) {
    if (btn.firstChild.tagName === 'VIDEO') thumbnails.unobserve(btn.firstChild);
    btn.remove();
  }
}
function filter(mode) {
  videos = mode;
  render();
  window.scrollTo(0, 0);
}
project.onchange = () => filter(videos);
$('photos').onclick = () => filter(false);
$('videos').onclick = () => filter(true);
function position() {
  const n = shown.findIndex((i) => i[0] === current);
  $('position').textContent = n + 1 + ' из ' + shown.length;
  $('date').textContent = stamp(shown[n]);
  $('previous').disabled = n === 0;
  $('next').disabled = n === shown.length - 1;
}
function move(direction) {
  const i = shown[shown.findIndex((i) => i[0] === current) + direction];
  if (i) openItem(i[0]);
}
function openItem(key) {
  current = key;
  position();
  $('download').href = '/g/download/' + key;
  const media = document.createElement(videos ? 'video' : 'img');
  if (videos) {
    media.controls = true;
    media.playsInline = true;
  } else {
    media.alt = 'Кадр';
    media.draggable = false;
    gestures(media);
  }
  media.onerror = () => {
    if (current === key && media.isConnected) {
      stage.textContent = 'Не удалось открыть файл';
      refresh();
    }
  };
  media.src = '/g/view/' + key;
  stage.replaceChildren(media);
  if (!viewer.open) {
    viewer.showModal();
    history.pushState({ viewer: true }, '');
  }
}
function gestures(image) {
  const points = new Map();
  let x = 0,
    y = 0,
    scale = 1,
    start,
    prev,
    lastTap = 0,
    pinched = false;
  function pair() {
    const [a, b] = points.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }
  function draw() {
    const w = stage.clientWidth,
      h = stage.clientHeight;
    const fit = Math.min(w / (image.naturalWidth || w), h / (image.naturalHeight || h));
    const bound = (v, l) => Math.sign(v) * Math.min(Math.abs(v), Math.max(0, l / 2));
    x = bound(x, image.naturalWidth * fit * scale - w);
    y = bound(y, image.naturalHeight * fit * scale - h);
    image.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
  }
  image.onpointerdown = (e) => {
    if (points.size >= 2) return;
    image.setPointerCapture(e.pointerId);
    points.set(e.pointerId, e);
    if (points.size === 1) {
      start = e;
      pinched = false;
    } else {
      pinched = true;
      prev = pair();
    }
  };
  image.onpointermove = (e) => {
    const old = points.get(e.pointerId);
    if (!old) return;
    points.set(e.pointerId, e);
    if (points.size === 2) {
      const p = pair(),
        r = stage.getBoundingClientRect();
      const next = Math.min(6, Math.max(1, (scale * p.d) / prev.d));
      x += p.x - prev.x + (1 - next / scale) * (prev.x - r.left - r.width / 2 - x);
      y += p.y - prev.y + (1 - next / scale) * (prev.y - r.top - r.height / 2 - y);
      scale = next;
      prev = p;
      draw();
    } else if (scale > 1) {
      x += e.x - old.x;
      y += e.y - old.y;
      draw();
    }
  };
  image.onpointercancel = (e) => points.delete(e.pointerId);
  image.onpointerup = (e) => {
    if (!points.delete(e.pointerId) || pinched) return;
    const dx = e.x - start.x,
      dy = e.y - start.y;
    if (scale === 1 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
    else if (Math.hypot(dx, dy) < 10) {
      if (e.timeStamp - lastTap < 310 && lastTap) {
        scale = scale > 1 ? 1 : 2.5;
        x = y = 0;
        draw();
        lastTap = 0;
      } else lastTap = e.timeStamp;
    }
  };
}
$('previous').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('dismiss').onclick = () => viewer.close();
viewer.onclose = () => {
  stage.replaceChildren();
  current = '';
  if (history.state?.viewer) history.back();
};
window.onpopstate = () => {
  sheet.close();
  viewer.close();
};
document.onkeydown = (e) => {
  if (!viewer.open || sheet.open) return;
  if (e.key === 'ArrowLeft') move(-1);
  if (e.key === 'ArrowRight') move(1);
};
$('hide').onclick = () => sheet.close();
const labels = {
  size: 'Размер',
  seed: 'Seed',
  model: 'Модель',
  checkpoint: 'Модель',
  steps: 'Шаги',
  cfg: 'CFG',
  guidance: 'Guidance',
  sampler: 'Сэмплер',
  scheduler: 'Scheduler',
  frames: 'Кадры',
  fps: 'FPS',
  strength: 'Сила',
};
$('details').onclick = async () => {
  const key = current;
  $('params').replaceChildren();
  $('prompt').textContent = 'Загрузка…';
  sheet.showModal();
  sheet.scrollTop = 0;
  try {
    const res = await fetch('/g/info/' + key);
    if (res.status === 401) {
      reset();
      return;
    }
    if (!res.ok) throw Error();
    const data = await res.json();
    if (key !== current) return;
    for (const [k, v] of Object.entries(data.params)) {
      const dt = document.createElement('dt'),
        dd = document.createElement('dd');
      dt.textContent = labels[k] || k;
      dd.textContent = v;
      $('params').append(dt, dd);
    }
    $('prompt').textContent = data.prompt || 'Промпт не сохранён';
  } catch {
    if (key === current) $('prompt').textContent = 'Данные недоступны';
  }
};
document.onvisibilitychange = () => {
  if (!document.hidden) refresh();
};
setInterval(() => {
  if (!$('library').hidden) refresh();
}, 6500);
refresh();
