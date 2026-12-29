(() => {
  const nav = document.getElementById('nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  document.querySelector('[data-year]').textContent = new Date().getFullYear();

  const agent = navigator.userAgent;
  const linux = /Linux|X11/.test(agent) && !/Android/.test(agent);
  const windows = /Windows/.test(agent);
  if (linux || windows) document.querySelector(`[data-platform="${linux ? 'linux' : 'windows'}"]`).classList.add('current');
  if (linux) {
    const actions = document.querySelector('.hero-actions');
    const [win, deb] = actions.children;
    actions.classList.add('swapping');
    win.classList.replace('btn-primary', 'btn-ghost');
    deb.classList.replace('btn-ghost', 'btn-primary');
    actions.prepend(deb);
    requestAnimationFrame(() => requestAnimationFrame(() => actions.classList.remove('swapping')));
  }

  const labels = { 'win-x64': 'Instalador .exe', 'linux-deb-x64': 'Paquete .deb' };
  const size = (bytes) => `${Math.round(bytes / 1024 / 1024)} MB`;

  async function load() {
    try {
      const res = await fetch('/v1/releases/latest', { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      for (const link of document.querySelectorAll('[data-download]')) {
        const asset = info.assets?.[link.dataset.download];
        if (asset) {
          link.href = asset.url;
          link.removeAttribute('aria-disabled');
        } else {
          link.setAttribute('aria-disabled', 'true');
          link.removeAttribute('href');
        }
      }
      for (const el of document.querySelectorAll('[data-size]')) {
        const kind = el.dataset.size;
        const asset = info.assets?.[kind];
        el.textContent = asset ? `${labels[kind]} · ${size(asset.size)}` : 'Disponible muy pronto';
      }
      if (info.version) {
        const date = new Date(info.publishedAt).toLocaleDateString('es', { day: 'numeric', month: 'long', year: 'numeric' });
        document.querySelector('[data-version]').textContent = `Versión ${info.version} · Windows 10/11 · Linux`;
        document.querySelector('[data-release]').textContent = `Versión ${info.version}, publicada el ${date}.`;
      } else {
        document.querySelector('[data-release]').textContent = 'Estamos preparando la descarga. Vuelve en unos minutos.';
      }
    } catch { /* keep the default links */ }
  }
  load();
  setInterval(load, 60000);
})();
