import { $ } from './editor/dom.js';
export function mountMobileShare(ui) {
  const { call } = ui;
  const refreshMobileShare = (() => {
    const toggle = $('shareToggle'),
      addr = $('shareAddr');
    let busy = false;
    function draw(url) {
      const qr = new window.GalleryQR(3, 0);
      qr.addData(url);
      qr.make();
      const ctx = $('shareQR').getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 222, 222);
      ctx.fillStyle = '#111';
      for (let y = 0; y < qr.getModuleCount(); y++)
        for (let x = 0; x < qr.getModuleCount(); x++) {
          if (qr.isDark(y, x)) ctx.fillRect((4 + x) * 6, (4 + y) * 6, 6, 6);
        }
    }
    async function update(action) {
      if (busy) return;
      busy = true;
      toggle.disabled = true;
      addr.disabled = true;
      $('shareError').textContent = '';
      try {
        const state = await call('mobile/' + action, { ip: addr.value });
        const active = !!state.url;
        const last = state.ip || addr.value;
        addr.replaceChildren(...state.adapters.map((a) => new Option(a.name + ' · ' + a.ip, a.ip)));
        if (state.adapters.some((a) => a.ip === last)) addr.value = last;
        addr.disabled = active;
        toggle.setAttribute('aria-checked', String(active));
        $('shareActive').hidden = !active;
        $('shareHelp').hidden = !active;
        $('shareHelp').open = false;
        $('shareURL').textContent = state.url;
        $('sharePIN').textContent = state.pin;
        if (active) draw(state.url);
        else $('shareQR').getContext('2d').clearRect(0, 0, 222, 222);
        if (!addr.value)
          $('shareError').textContent =
            'Локальная сеть не найдена. Подключитесь к роутеру и снова откройте это окно.';
      } catch (e) {
        $('shareError').textContent = e.message;
        addr.disabled = !$('shareActive').hidden;
      } finally {
        busy = false;
        toggle.disabled = !addr.value && $('shareActive').hidden;
      }
    }
    toggle.onclick = () => update(toggle.getAttribute('aria-checked') === 'true' ? 'stop' : 'start');
    return () => update('status');
  })();

  return { refreshMobileShare };
}
