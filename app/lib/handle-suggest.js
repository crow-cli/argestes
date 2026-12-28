// handle-suggest.js — atproto handle typeahead: an ARIA combobox over the
// public AppView's searchActorsTypeahead. Narrows as you type; ↑/↓ move,
// Enter picks (and submits), Esc closes.
const XRPC = "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead";

export function attachHandleSuggest(input, list, { onPick } = {}) {
  let items = [];
  let active = -1;
  let seq = 0;
  let timer = null;

  const close = () => {
    clearTimeout(timer);
    items = []; active = -1;
    list.hidden = true;
    list.textContent = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  const setActive = (i) => {
    active = i;
    for (let n = 0; n < list.children.length; n++) {
      const on = n === i;
      list.children[n].setAttribute("aria-selected", on ? "true" : "false");
      if (on) {
        input.setAttribute("aria-activedescendant", list.children[n].id);
        list.children[n].scrollIntoView({ block: "nearest" });
      }
    }
    if (i < 0) input.removeAttribute("aria-activedescendant");
  };

  const render = () => {
    list.textContent = "";
    items.forEach((a, i) => {
      const li = document.createElement("li");
      li.id = `sOpt${i}`;
      li.className = "suggest-item";
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", "false");
      const h = document.createElement("span");
      h.className = "sh"; h.textContent = "@" + a.handle;
      const d = document.createElement("span");
      d.className = "sd"; d.textContent = a.displayName || "";
      li.append(h, d);
      li.addEventListener("mousedown", (e) => e.preventDefault());   // keep focus in the input
      li.addEventListener("click", () => pick(i));
      list.append(li);
    });
  };

  const open = () => {
    if (!items.length) return;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  };

  const pick = (i) => {
    const a = items[i];
    if (!a) return;
    input.value = a.handle;
    close();
    input.focus();
    onPick?.(a.handle);
  };

  async function suggest(q) {
    const mine = ++seq;
    try {
      const res = await fetch(`${XRPC}?q=${encodeURIComponent(q)}&limit=8`, { headers: { Accept: "application/json" } });
      if (!res.ok || mine !== seq || !input.isConnected) return;
      const d = await res.json();
      if (mine !== seq || !input.isConnected) return;
      const seen = new Set();
      items = (d.actors || []).filter(a => {
        if (!a || typeof a.handle !== "string") return false;
        const h = a.handle.toLowerCase();
        if (h.endsWith(".invalid") || seen.has(h)) return false;
        seen.add(h);
        return true;
      }).slice(0, 8);
      active = -1;
      // The typed text is already a full handle: nothing left to narrow.
      if (!items.length || items.some(a => a.handle.toLowerCase() === q.toLowerCase())) { close(); return; }
      render();
      open();
    } catch (_) { /* offline: typeahead is optional */ }
  }

  input.addEventListener("input", () => {
    const q = input.value.trim().replace(/^@/, "");
    close();                       // drop stale suggestions and pending debounce
    seq++;                         // invalidate in-flight requests
    if (!q || q.startsWith("did:") || q.length > 100 || /\s/.test(q)) return;
    timer = setTimeout(() => suggest(q), 150);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.hidden) { open(); return; }
      if (items.length) setActive((active + 1) % items.length);
    } else if (e.key === "ArrowUp") {
      if (list.hidden || !items.length) return;
      e.preventDefault();
      setActive(active <= 0 ? items.length - 1 : active - 1);
    } else if (e.key === "Enter") {
      if (!list.hidden && active >= 0) { e.preventDefault(); pick(active); }
    } else if (e.key === "Escape") {
      if (!list.hidden) { e.preventDefault(); close(); }
    }
  });

  input.addEventListener("blur", () => {
    setTimeout(() => { if (document.activeElement !== input) close(); }, 120);
  });

  return { close };
}
