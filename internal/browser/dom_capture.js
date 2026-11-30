(() => {
  globalThis.osotaDOM?.stop();
  const ids = new WeakMap();
  let known = new WeakSet();
  let changed = new Set();
  let next = 0;
  let reset = true;
  let lastView = '';
  let lastFocus = '';
  let trackedFocus;
  const html = 'http://www.w3.org/1999/xhtml';
  const svg = 'http://www.w3.org/2000/svg';
  const blocked = new Set(['base', 'embed', 'frame', 'frameset', 'iframe', 'meta', 'noscript', 'object', 'script', 'template', 'title']);
  const id = node => {
    if (!ids.has(node)) ids.set(node, ++next);
    return ids.get(node);
  };
  function visible(node) {
    if (node.nodeType === Node.TEXT_NODE) return true;
    if (node.nodeType !== Node.ELEMENT_NODE || (node.namespaceURI !== html && node.namespaceURI !== svg)) return false;
    return !blocked.has(node.localName.toLowerCase()) && (node.localName !== 'link' || node.relList?.contains('stylesheet'));
  }
  function mark(node) {
    if (changed.size < 2048) changed.add(node);
    else reset = true;
  }
  function forget(root) {
    const pending = [root];
    while (pending.length) {
      const node = pending.pop();
      if (!known.delete(node)) continue;
      for (const child of node.childNodes) pending.push(child);
    }
  }
  function collect(records) {
    for (const record of records) {
      if (record.type === 'childList' && (record.target === document || record.target === document.documentElement)) reset = true;
      mark(record.target === document ? document.documentElement : record.target);
      for (const node of record.removedNodes) if (!node.isConnected) forget(node);
    }
  }
  const observer = new MutationObserver(collect);
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const events = ['change', 'input', 'load', 'scroll', 'toggle'];
  const onEvent = event => { if (event.target instanceof Element) mark(event.target); };
  events.forEach(type => document.addEventListener(type, onEvent, true));

  function state(node) {
    if (node instanceof HTMLInputElement) {
      const value = node.type === 'password' ? '•'.repeat(node.value.length) : node.type === 'file' || node.type === 'hidden' ? '' : node.value;
      return [value, node.checked];
    }
    if (node instanceof HTMLTextAreaElement) return [node.value];
    if (node instanceof HTMLSelectElement) return Array.from(node.selectedOptions, option => option.index);
    if (node instanceof HTMLOptionElement) return [node.selected];
    return undefined;
  }

  globalThis.osotaDOM = {
    stop() {
      observer.disconnect();
      events.forEach(type => document.removeEventListener(type, onEvent, true));
      delete globalThis.osotaDOM;
    },
    read() {
      collect(observer.takeRecords());
      const root = document.documentElement;
      if (!root) return null;
      if (!known.has(root)) reset = true;
      if (reset) known = new WeakSet();
      const pending = reset ? [root] : Array.from(changed).filter(node => known.has(node) && node.isConnected);
      const active = document.activeElement;
      // Track live control properties, which do not always produce DOM mutations.
      const focus = JSON.stringify([active && id(active), active?.selectionStart ?? null, active?.selectionEnd ?? null, active ? state(active) : null]);
      if (focus !== lastFocus) {
        if (trackedFocus?.isConnected && known.has(trackedFocus)) pending.push(trackedFocus);
        if (active && known.has(active)) pending.push(active);
        trackedFocus = active;
      }
      const seen = new Set();
      const nodes = [];
      const resources = Object.create(null);
      let bytes = 0;
      for (let i = 0; i < pending.length; i++) {
        const node = pending[i];
        if (!visible(node) || seen.has(node)) continue;
        seen.add(node);
        known.add(node);
        if (node.nodeType === Node.TEXT_NODE) {
          nodes.push({ id: id(node), text: node.data });
          bytes += node.data.length;
        } else {
          const tag = node.localName;
          const children = [];
          for (const child of node.childNodes) {
            if (!visible(child)) continue;
            children.push(id(child));
            if (!known.has(child)) pending.push(child);
          }
          const attrs = Object.create(null);
          for (const { name, value } of node.attributes) {
            if (name === 'value' && node instanceof HTMLInputElement && ['file', 'hidden', 'password'].includes(node.type)) continue;
            attrs[name] = value;
            bytes += name.length + value.length;
          }
          // shortcut: mirror loaded images and stylesheets, add nested CSS resources when pages need them.
          let asset = tag === 'img' ? node.currentSrc || node.src : tag === 'link' ? node.href : '';
          if (/^https?:\/\//i.test(asset)) resources[asset] = tag;
          else if (tag !== 'img' || !/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(asset) || asset.length > 262144) asset = '';
          nodes.push({ id: id(node), tag, attrs, children, asset: asset || undefined, svg: node.namespaceURI === svg || undefined,
            state: state(node), scroll: node.scrollLeft || node.scrollTop ? [node.scrollLeft, node.scrollTop] : undefined });
          bytes += children.length * 8 + asset.length;
        }
        if (nodes.length > 24000 || bytes > 2 * 1024 * 1024) throw new Error('DOM capture limit exceeded');
      }
      const view = [innerWidth, innerHeight, scrollX, scrollY];
      if (!reset && !nodes.length && lastView === view.join() && lastFocus === focus) return null;
      const result = { root: reset ? id(root) : undefined, nodes, resources, view, focus: JSON.parse(focus).slice(0, 3) };
      reset = false;
      changed = new Set();
      lastView = view.join();
      lastFocus = focus;
      return result;
    },
  };
})()
