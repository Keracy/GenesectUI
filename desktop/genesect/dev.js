// Only injected into the top-level development window.
(() => {
  const inspect = (e) => {
    if (e.key === 'F12') {
      e.preventDefault();
      desktopEvent('tools');
    }
  };
  window.addEventListener('keydown', inspect, true);
  document.addEventListener(
    'load',
    (e) => {
      if (e.target instanceof HTMLIFrameElement)
        e.target.contentWindow.addEventListener('keydown', inspect, true);
    },
    true
  );
  const read = async (path) => {
    const r = await fetch(path, { cache: 'no-store' });
    if (!r.ok) throw Error(path);
    return r.text();
  };
  let previous,
    running = false;
  async function check() {
    if (running) return;
    running = true;
    try {
      const next = JSON.parse(await read('/__dev'));
      if (previous) {
        if (next.slice(0, 10).join() !== previous.slice(0, 10).join()) {
          const [shell, editor] = await Promise.all([read('/__shell.css'), read('/__editor.css')]);
          $('liveCss').textContent = shell;
          for (const tab of tabs) {
            const style = tab.page?.contentDocument?.getElementById('liveCss');
            if (style) style.textContent = editor;
          }
        }
        if (next.slice(10).join() !== previous.slice(10).join()) {
          if (hasDrafts()) notify('Код обновлён. Сохраните черновики и нажмите Ctrl+R.');
          else await reloadStudio();
        }
      }
      previous = next;
    } catch (error) {
      console.warn('Genesect Dev', error);
    } finally {
      running = false;
      setTimeout(check, 450);
    }
  }
  check();
})();
