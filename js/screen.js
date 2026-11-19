(function () {
  var DATA_URL = "../data/screen.json";

  var SORTS = {
    recent:  { label: "Recently watched", cmp: function (a, b) { return cmpStr(a.watched, b.watched, true); } },
    rating:  { label: "Highest rated",    cmp: function (a, b) { return cmpNum(a.rating, b.rating, true) || cmpStr(a.watched, b.watched, true); } },
    title:   { label: "Title A–Z",        cmp: function (a, b) { return a.title.localeCompare(b.title); } },
    year:    { label: "Newest release",   cmp: function (a, b) { return cmpNum(a.year, b.year, true); } },
    oldest:  { label: "Oldest release",   cmp: function (a, b) { return cmpNum(a.year, b.year, false); } },
    runtime: { label: "Longest",          cmp: function (a, b) { return cmpNum(a.runtime, b.runtime, true); } }
  };

  var WOODS = ["w-walnut", "w-oak", "w-ebony", "w-cherry", "w-maple"];
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  var state = { items: [], sort: "recent", type: "", query: "", openId: "" };
  var els = {};
  var lastFocus = null;

  // ---- helpers -------------------------------------------------------------

  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "class") el.className = attrs[k];
      else if (k === "text") el.textContent = attrs[k];
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), attrs[k]);
      else el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) el.appendChild(c); });
    return el;
  }

  // Missing values always sort last.
  function cmpNum(a, b, desc) {
    var ma = !(a > 0), mb = !(b > 0);
    if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
    return desc ? b - a : a - b;
  }
  function cmpStr(a, b, desc) {
    var ma = !a, mb = !b;
    if (ma || mb) return ma === mb ? 0 : ma ? 1 : -1;
    var r = a < b ? -1 : a > b ? 1 : 0;
    return desc ? -r : r;
  }

  function hash(s) {
    var n = 2166136261;
    for (var i = 0; i < s.length; i++) { n ^= s.charCodeAt(i); n = Math.imul(n, 16777619); }
    return n >>> 0;
  }

  function fold(s) {
    return String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  }

  function slugify(s) {
    return fold(s).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "title";
  }

  function fmtDate(iso) {
    var m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(iso || "");
    if (!m) return "";
    var out = MONTHS[+m[2] - 1] + " " + m[1];
    return m[3] ? +m[3] + " " + out : out;
  }

  function fmtRuntime(min) {
    if (!min) return "";
    var hrs = Math.floor(min / 60), m = min % 60;
    return (hrs ? hrs + "h " : "") + (m ? m + "m" : "").trim() || min + "m";
  }

  function list(v) {
    return (Array.isArray(v) ? v : v ? [v] : []).map(function (x) { return String(x).trim(); }).filter(Boolean);
  }

  function normalize(raw, seen) {
    var title = String(raw.title || "").trim();
    if (!title) return null;
    var base = slugify(title), n = seen[base] || 0;
    seen[base] = n + 1;
    var rating = parseFloat(raw.rating);
    var review = Array.isArray(raw.review) ? raw.review : raw.review ? String(raw.review).split(/\n{2,}/) : [];
    var item = {
      id: raw.id ? slugify(raw.id) : n ? base + "-" + (n + 1) : base,
      title: title,
      year: parseInt(raw.year, 10) || 0,
      type: raw.type === "tv" ? "tv" : "film",
      rating: rating > 0 ? Math.min(5, Math.round(rating * 4) / 4) : 0,
      liked: !!raw.liked,
      watched: String(raw.watched || "").trim(),
      director: list(raw.director || raw.creator),
      cast: list(raw.cast),
      runtime: parseInt(raw.runtime, 10) || 0,
      country: list(raw.country),
      language: list(raw.language),
      seasons: parseInt(raw.seasons, 10) || 0,
      tags: list(raw.tags).map(function (t) { return t.toLowerCase(); }),
      review: review.map(function (p) { return String(p).trim(); }).filter(Boolean),
      poster: /^https:\/\//.test(raw.poster || "") ? raw.poster : "",
      links: (Array.isArray(raw.links) ? raw.links : []).filter(function (l) { return l && /^https?:\/\//.test(l.href || ""); })
    };
    item.hay = fold([item.title, item.year, item.director.join(" "), item.cast.join(" "),
      item.tags.join(" "), item.country.join(" "), item.review.join(" ")].join(" "));
    return item;
  }

  // A coral rounded square with a white heart in it.
  function heartBadge(extra) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 22");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M12 21.2 3.1 12.6C.6 10.2.5 6.2 2.9 3.8c2.2-2.2 5.7-2.1 7.8.1L12 5.3l1.3-1.4c2.1-2.2 5.6-2.3 7.8-.1 2.4 2.4 2.3 6.4-.2 8.8z");
    svg.appendChild(path);
    var badge = h("span", { class: "heart" + (extra ? " " + extra : ""), title: "Liked" });
    badge.appendChild(svg);
    return badge;
  }

  function stars(rating) {
    var wrap = h("span", { class: "stars", role: "img", "aria-label": rating ? rating + " out of 5" : "not rated" });
    for (var i = 1; i <= 5; i++) {
      var fill = Math.max(0, Math.min(1, rating - (i - 1)));
      wrap.appendChild(h("span", { class: "star", style: "--f:" + Math.round(fill * 100) + "%", text: "★", "aria-hidden": "true" }));
    }
    return wrap;
  }

  // ---- derived view --------------------------------------------------------

  function matches(it) {
    if (state.type && it.type !== state.type) return false;
    if (!state.query) return true;
    return fold(state.query).split(/\s+/).filter(Boolean).every(function (t) { return it.hay.indexOf(t) !== -1; });
  }

  function visible() {
    return state.items.filter(matches).sort(SORTS[state.sort].cmp);
  }

  // ---- rendering -----------------------------------------------------------

  function renderCard(it) {
    var art = h("span", { class: "art" });
    if (it.poster) {
      var img = h("img", { src: it.poster, alt: "", loading: "lazy", decoding: "async", referrerpolicy: "no-referrer" });
      img.addEventListener("error", function () { img.remove(); art.insertBefore(h("span", { class: "no-poster", text: it.title }), art.firstChild); });
      art.appendChild(img);
    } else {
      art.appendChild(h("span", { class: "no-poster", text: it.title }));
    }
    var frame = h("span", { class: "frame " + WOODS[hash(it.title + it.year) % WOODS.length] }, [
      art,
      it.liked ? heartBadge() : null
    ]);
    return h("button", {
      type: "button",
      class: "card" + (it.id === state.openId ? " selected" : ""),
      "data-id": it.id,
      "aria-label": it.title + (it.year ? " (" + it.year + ")" : ""),
      onclick: function () { openItem(it.id, true); }
    }, [
      frame,
      h("span", { class: "caption" }, [
        h("b", { text: it.title }),
        h("span", { class: "meta" }, [
          it.rating ? stars(it.rating) : null,
          it.year ? h("span", { class: "yr", text: String(it.year) }) : null
        ])
      ])
    ]);
  }

  function renderControls() {
    if (!els.sort.options.length) {
      Object.keys(SORTS).forEach(function (k) { els.sort.appendChild(h("option", { value: k, text: SORTS[k].label })); });
    }
    els.sort.value = state.sort;
    Array.prototype.forEach.call(els.types.querySelectorAll("button"), function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-type") === state.type));
    });
  }

  function render() {
    var items = visible();
    renderControls();
    var noun = state.type === "tv" ? "show" : state.type === "film" ? "film" : "title";
    els.count.textContent = items.length + " " + noun + (items.length === 1 ? "" : "s") +
      (state.query ? " · “" + state.query.trim() + "”" : "");
    els.grid.textContent = "";
    if (!items.length) {
      els.grid.appendChild(h("p", { class: "empty-state", text: state.items.length ? "Nothing matches." : "Nothing here yet." }));
      return;
    }
    items.forEach(function (it) { els.grid.appendChild(renderCard(it)); });
  }

  // ---- details panel -------------------------------------------------------

  function find(id) {
    return state.items.filter(function (it) { return it.id === id; })[0];
  }

  function fillPanel(it) {
    var p = els.panelBody;
    p.textContent = "";

    var head = h("div", { class: "panel-head" });
    if (it.poster) {
      var img = h("img", { class: "panel-poster", alt: "", src: it.poster, referrerpolicy: "no-referrer" });
      img.addEventListener("error", function () { img.remove(); });
      head.appendChild(img);
    }
    var sub = [it.year || "", it.type === "tv" ? "TV" : "Film", fmtRuntime(it.runtime)].filter(Boolean).join(" · ");
    head.appendChild(h("div", { class: "panel-titles" }, [
      h("h2", { id: "panel-title" }, [document.createTextNode(it.title), it.liked ? heartBadge("inline") : null]),
      sub ? h("p", { class: "panel-sub", text: sub }) : null
    ]));
    p.appendChild(head);

    var facts = h("dl", { class: "facts" });
    function fact(k, v) {
      if (!v || (v.length === 0)) return;
      facts.appendChild(h("dt", { text: k }));
      facts.appendChild(h("dd", {}, [typeof v === "string" ? document.createTextNode(v) : v]));
    }
    fact("Rating", it.rating ? stars(it.rating) : "Not rated");
    fact("Watched", fmtDate(it.watched));
    fact(it.type === "tv" ? "Created by" : "Director", it.director.join(", "));
    fact("Cast", it.cast.join(", "));
    fact("Runtime", fmtRuntime(it.runtime));
    if (it.seasons) fact("Seasons", String(it.seasons));
    fact("Country", it.country.join(", "));
    fact("Language", it.language.join(", "));
    p.appendChild(facts);

    if (it.tags.length) {
      var wrap = h("div", { class: "panel-tags" });
      it.tags.forEach(function (t) { wrap.appendChild(h("span", { class: "chip static", text: t })); });
      p.appendChild(wrap);
    }

    var body = h("div", { class: "panel-review" });
    if (it.review.length) it.review.forEach(function (para) { body.appendChild(h("p", { text: para })); });
    else body.appendChild(h("p", { class: "empty-state", text: "No review written yet." }));
    p.appendChild(body);

    if (it.links.length) {
      var links = h("p", { class: "panel-links" });
      it.links.forEach(function (l) {
        links.appendChild(h("a", { href: l.href, target: "_blank", rel: "noopener", text: l.label || l.href }));
      });
      p.appendChild(links);
    }
  }

  function openItem(id, push) {
    var it = find(id);
    if (!it) return closeItem(false);
    if (state.openId !== id) lastFocus = lastFocus || document.activeElement;
    state.openId = id;
    fillPanel(it);
    els.panel.classList.add("open");
    els.panel.removeAttribute("inert");
    els.panel.setAttribute("aria-hidden", "false");
    els.backdrop.classList.add("open");
    if (push && location.hash !== "#" + id) location.hash = id;
    markSelected();
    els.panelClose.focus({ preventScroll: true });
  }

  function closeItem(updateUrl) {
    if (!state.openId && !els.panel.classList.contains("open")) return;
    state.openId = "";
    els.panel.classList.remove("open");
    els.panel.setAttribute("inert", "");
    els.panel.setAttribute("aria-hidden", "true");
    els.backdrop.classList.remove("open");
    if (updateUrl && location.hash) history.replaceState(null, "", location.pathname + location.search);
    markSelected();
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }

  function markSelected() {
    Array.prototype.forEach.call(els.grid.querySelectorAll("[data-id]"), function (el) {
      el.classList.toggle("selected", el.getAttribute("data-id") === state.openId);
    });
  }

  function route() {
    var id = decodeURIComponent(location.hash.slice(1));
    if (id && find(id)) openItem(id, false);
    else closeItem(false);
  }

  // ---- boot ----------------------------------------------------------------

  function boot() {
    els.search = document.getElementById("search");
    els.sort = document.getElementById("sort");
    els.types = document.getElementById("types");
    els.count = document.getElementById("count");
    els.grid = document.getElementById("grid");
    els.panel = document.getElementById("panel");
    els.panelBody = document.getElementById("panel-body");
    els.panelClose = document.getElementById("panel-close");
    els.backdrop = document.getElementById("backdrop");

    if (window.matchMedia("(hover: none)").matches) els.search.placeholder = "Search title, director, actor…";

    els.search.addEventListener("input", function () { state.query = els.search.value; render(); });
    els.sort.addEventListener("change", function () { state.sort = els.sort.value; render(); });
    els.types.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-type]");
      if (!b) return;
      state.type = b.getAttribute("data-type");
      render();
    });
    els.panelClose.addEventListener("click", function () { closeItem(true); });
    els.backdrop.addEventListener("click", function () { closeItem(true); });
    document.addEventListener("keydown", function (e) {
      var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) { e.preventDefault(); els.search.focus(); return; }
      if (e.key !== "Escape") return;
      if (document.activeElement === els.search && els.search.value) { els.search.value = ""; state.query = ""; render(); return; }
      closeItem(true);
    });
    window.addEventListener("hashchange", route);

    fetch(DATA_URL, { cache: "no-cache" })
      .then(function (r) { if (!r.ok) throw new Error(r.status + " " + r.statusText); return r.json(); })
      .then(function (data) {
        var seen = {};
        state.items = (Array.isArray(data) ? data : data.items || []).map(function (raw) { return normalize(raw, seen); }).filter(Boolean);
        render();
        route();
      })
      .catch(function (err) {
        els.grid.textContent = "";
        els.grid.appendChild(h("p", { class: "empty-state", text: "Couldn't load the list (" + err.message + ")." }));
      });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
