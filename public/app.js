import { savedMoveDestination } from "/move-destination.js";

let library = { folders: [], items: [] };
let filter = "all";
let folderFilter = null;
let categoryFilter = null;
let selected = new Set();
let duplicatesOnly = false;
let duplicateIds = null;
let viewerItems = [];
let viewerIndex = -1;
let moveIds = [];

// "Duplicados" (category) shows ONLY files that have at least one identical
// copy and combines with the type, folder, search and sort filters. This is a
// separate toggle: hide every duplicate copy except the newest in each group.
let hideDuplicates = false;
let duplicateGroupsCache = null;
let duplicateExtraIds = null;

const AUTO_ADVANCE_DELAY_MS = 5000;
let autoAdvanceTimer = null;
let autoAdvancePaused = false;
let autoAdvanceVideoEl = null;
let autoAdvanceEndedHandler = null;

const CATEGORY_LABELS = { posts: "Publicações", stories: "Stories", reels: "Reels", archived_posts: "Arquivados", other: "Outros" };
const CATEGORY_ORDER = ["posts", "stories", "reels", "archived_posts", "other"];

const PAGE_SIZE = 20;
let visibleCount = PAGE_SIZE;
let scrollObserver = null;

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024**2) return `${(n/1024).toFixed(1)} KB`;
  if (n < 1024**3) return `${(n/1024**2).toFixed(1)} MB`;
  return `${(n/1024**3).toFixed(1)} GB`;
}

// Server error responses are always JSON, but a 404 from an unmatched route
// (or any future non-JSON body) must never crash with a raw
// "Unexpected token ... is not valid JSON" - read as text first and only
// parse it, falling back to a status-based message otherwise.
async function parseJsonResponse(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: response.status === 404
      ? "Arquivo não encontrado. Pode já ter sido movido ou excluído."
      : `Erro inesperado do servidor (${response.status}).` };
  }
}

async function load() {
  $("#summary").textContent = "Indexando backups...";
  library = await fetch("/api/library").then(r => r.json());
  duplicateIds = null;
  // Duplicate composition can change on every reload (files moved/deleted/
  // added), so the cache must be dropped here even if the hide-duplicates
  // toggle stays on across the reload.
  duplicateGroupsCache = null;
  duplicateExtraIds = null;
  visibleCount = PAGE_SIZE;
  renderSidebar();
  if (hideDuplicates || duplicatesOnly) {
    $("#summary").textContent = "Calculando duplicados...";
    const groups = await ensureDuplicateGroups();
    duplicateExtraIds = computeDuplicateExtraIds(groups);
    if (duplicatesOnly) duplicateIds = computeDuplicateIds(groups);
    renderSidebar();
  }
  render();
}

// Cached across toggleDuplicatesOnly() and the hide-duplicates toggle so switching
// between them (or toggling hide-duplicates on/off) doesn't recompute
// SHA-256 hashes for the whole library more than once per load().
async function ensureDuplicateGroups() {
  if (!duplicateGroupsCache) {
    duplicateGroupsCache = await fetch("/api/duplicates", { method: "POST" }).then(r => r.json());
  }
  return duplicateGroupsCache;
}

// Each group's items arrive newest-first (server derives them from the
// already newest-first-sorted library), so keeping items[0] and hiding the
// rest means: always keep the newest copy visible, hide the older redundant
// ones.
function computeDuplicateIds(groups) {
  return new Set(groups.flatMap(g => g.items.map(x => x.id)));
}

function computeDuplicateExtraIds(groups) {
  return new Set(groups.flatMap(g => g.items.slice(1).map(x => x.id)));
}

function updateHideDuplicatesButton() {
  const btn = $("#hideDuplicatesToggle");
  if (!btn) return;
  btn.classList.toggle("active", hideDuplicates);
}

async function toggleHideDuplicates() {
  hideDuplicates = !hideDuplicates;
  updateHideDuplicatesButton();
  if (hideDuplicates) {
    $("#summary").textContent = "Calculando duplicados...";
    duplicateExtraIds = computeDuplicateExtraIds(await ensureDuplicateGroups());
  }
  visibleCount = PAGE_SIZE;
  render();
}

function renderSidebar() {
  const photos = library.items.filter(x => x.type === "image").length;
  const videos = library.items.filter(x => x.type === "video").length;
  $("#allCount").textContent = library.items.length;
  $("#photoCount").textContent = photos;
  $("#videoCount").textContent = videos;

  $("#folderNav").innerHTML = library.folders.map(f => `
    <button class="folder-btn ${folderFilter === f.index ? "active" : ""}" data-folder="${f.index}">
      <span class="folder-dot"></span>
      <span>${escapeHtml(f.name)}</span>
      <b>${f.ok ? f.count : "!"}</b>
    </button>`).join("");

  $$("#folderNav .folder-btn").forEach(btn => btn.onclick = () => {
    visibleCount = PAGE_SIZE;
    folderFilter = Number(btn.dataset.folder);
    filter = "all";
    syncFilters();
    renderSidebar();
    render();
  });

  const categoryCounts = library.items.reduce((acc, x) => {
    acc[x.category] = (acc[x.category] || 0) + 1;
    return acc;
  }, {});
  $("#categoryNav").innerHTML = CATEGORY_ORDER.filter(c => categoryCounts[c]).map(c => `
    <button class="folder-btn ${categoryFilter === c ? "active" : ""}" data-category="${c}">
      <span class="folder-dot"></span>
      <span>${CATEGORY_LABELS[c]}</span>
      <b>${categoryCounts[c]}</b>
    </button>`).join("") + `
    <button class="folder-btn duplicates-category ${duplicatesOnly ? "active" : ""}" data-duplicates="1" title="Mostrar só fotos e vídeos com cópia idêntica">
      <span class="folder-dot"></span>
      <span>Duplicados</span>
      <b>${duplicateIds ? duplicateIds.size : duplicateGroupsCache ? computeDuplicateIds(duplicateGroupsCache).size : "…"}</b>
    </button>`;

  // Click active category again to clear it back to "all categories" —
  // there's no separate "Todas" nav item for this facet, unlike folders.
  $$("#categoryNav .folder-btn[data-category]").forEach(btn => btn.onclick = () => {
    visibleCount = PAGE_SIZE;
    categoryFilter = categoryFilter === btn.dataset.category ? null : btn.dataset.category;
    renderSidebar();
    render();
  });
  $("#categoryNav .folder-btn[data-duplicates]").onclick = toggleDuplicatesOnly;
}

function filteredItems() {
  const q = $("#search").value.trim().toLowerCase();
  let items = library.items.filter(x =>
    (filter === "all" || x.type === filter) &&
    (folderFilter === null || x.folderIndex === folderFilter) &&
    (categoryFilter === null || x.category === categoryFilter) &&
    (!q || x.name.toLowerCase().includes(q) || x.relativePath.toLowerCase().includes(q)) &&
    (!duplicateIds || duplicateIds.has(x.id)) &&
    (duplicatesOnly || !hideDuplicates || !duplicateExtraIds || !duplicateExtraIds.has(x.id))
  );
  const sort = $("#sort").value;
  items.sort((a,b) => sort === "oldest" ? new Date(a.modified)-new Date(b.modified)
    : sort === "largest" ? b.size-a.size
    : sort === "name" ? a.name.localeCompare(b.name)
    : new Date(b.modified)-new Date(a.modified));
  return items;
}

function render() {
  const allItems = filteredItems();
  const items = allItems.slice(0, visibleCount);
  const totalSize = allItems.reduce((a,b) => a+b.size,0);

  $("#summary").textContent =
    `${allItems.length} arquivos · ${fmtSize(totalSize)}` +
    `${duplicatesOnly ? " · só duplicados" : ""}` +
    `${hideDuplicates && !duplicatesOnly ? " · duplicados ocultos" : ""}`;

  $("#empty").classList.toggle("hidden", allItems.length > 0);
  $("#grid").classList.toggle("hidden", allItems.length === 0);

  $("#grid").innerHTML = items.map(item => `
    <article class="card ${selected.has(item.id) ? "selected" : ""}" data-id="${item.id}">
      <button class="check" title="Selecionar">${selected.has(item.id) ? "✓" : ""}</button>
      ${item.type === "image"
        ? `<img loading="lazy" decoding="async" src="/api/media/${item.id}" alt="">`
        : `<video preload="none" muted playsinline data-src="/api/media/${item.id}#t=0.1"></video><span class="video-badge">▶ vídeo</span>`}
      <div class="shade">
        <div class="name">${escapeHtml(item.name)}</div>
        <div class="meta"><span>${escapeHtml(item.folderName)}</span><span>${fmtSize(item.size)}</span></div>
      </div>
    </article>`).join("");

  $$(".card").forEach(card => {
    card.querySelector(".check").onclick = e => {
      e.stopPropagation();
      toggleSelect(card.dataset.id);
    };
    card.onclick = () => openViewer(card.dataset.id);
  });

  setupVideoLazyLoading();
  setupInfiniteScroll(allItems.length);
  updateSelectionBar();
}

function setupVideoLazyLoading() {
  const videos = $$("video[data-src]");

  const videoObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;

      const video = entry.target;
      if (video.dataset.src && !video.src) {
        video.src = video.dataset.src;
        video.load();
      }

      videoObserver.unobserve(video);
    }
  }, {
    rootMargin: "300px 0px"
  });

  videos.forEach(video => videoObserver.observe(video));
}

function setupInfiniteScroll(totalItems) {
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }

  $("#loadMoreSentinel")?.remove();

  if (visibleCount >= totalItems) return;

  const sentinel = document.createElement("div");
  sentinel.id = "loadMoreSentinel";
  sentinel.className = "load-more-sentinel";
  sentinel.innerHTML = `<span>Carregando mais...</span>`;
  $("#grid").after(sentinel);

  scrollObserver = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;

    visibleCount = Math.min(visibleCount + PAGE_SIZE, totalItems);
    scrollObserver.disconnect();
    scrollObserver = null;
    render();
  }, {
    rootMargin: "700px 0px"
  });

  scrollObserver.observe(sentinel);
}
function toggleSelect(id) {
  selected.has(id) ? selected.delete(id) : selected.add(id);
  render();
}

function updateSelectionBar() {
  $("#selectedCount").textContent = selected.size;
  $("#selectionBar").classList.toggle("hidden", selected.size === 0);
}

function clearAutoAdvance() {
  if (autoAdvanceTimer) {
    clearTimeout(autoAdvanceTimer);
    autoAdvanceTimer = null;
  }
  // Explicitly detach any pending video "ended" listener (rather than just
  // flag-checking inside it) so pause->resume on the same still-playing
  // video can never end up with two listeners double-firing navigation.
  if (autoAdvanceVideoEl && autoAdvanceEndedHandler) {
    autoAdvanceVideoEl.removeEventListener("ended", autoAdvanceEndedHandler);
  }
  autoAdvanceVideoEl = null;
  autoAdvanceEndedHandler = null;
}

// Photos auto-advance on a fixed timer; videos auto-advance on their own
// native "ended" event instead of a timer, so a long video isn't cut short
// and a short one doesn't linger for the full delay.
function scheduleAutoAdvance(item, mediaEl) {
  clearAutoAdvance();
  if (autoAdvancePaused) return;
  if (item.type === "image") {
    autoAdvanceTimer = setTimeout(() => navigateViewer(1), AUTO_ADVANCE_DELAY_MS);
  } else {
    autoAdvanceEndedHandler = () => navigateViewer(1);
    autoAdvanceVideoEl = mediaEl;
    mediaEl.addEventListener("ended", autoAdvanceEndedHandler, { once: true });
  }
}

function updateAutoAdvanceButton() {
  const btn = $("#viewerAutoplayToggle");
  if (!btn) return;
  btn.textContent = autoAdvancePaused ? "▶" : "⏸";
  btn.title = autoAdvancePaused ? "Retomar avanço automático" : "Pausar avanço automático";
  btn.setAttribute("aria-label", btn.title);
  btn.classList.toggle("paused", autoAdvancePaused);
}

function toggleAutoAdvance() {
  autoAdvancePaused = !autoAdvancePaused;
  if (autoAdvancePaused) {
    clearAutoAdvance();
  } else {
    const item = viewerItems[viewerIndex];
    const media = $("#viewerContent").firstElementChild;
    if (item && media) scheduleAutoAdvance(item, media);
  }
  updateAutoAdvanceButton();
}

function openViewer(id) {
  viewerItems = filteredItems();
  viewerIndex = viewerItems.findIndex(item => item.id === id);
  if (viewerIndex < 0) return;
  renderViewerItem();
  if (!$("#viewer").open) $("#viewer").showModal();
}

function renderViewerItem() {
  const item = viewerItems[viewerIndex];
  if (!item) return;

  // Remove a mídia anterior, interrompendo também qualquer vídeo em reprodução.
  $("#viewerContent").replaceChildren();

  const media = document.createElement(item.type === "image" ? "img" : "video");
  media.src = `/api/media/${item.id}`;

  if (item.type === "image") {
    media.alt = item.name;
    media.decoding = "async";
  } else {
    media.controls = true;
    media.autoplay = true;
    media.playsInline = true;
  }

  $("#viewerContent").appendChild(media);
  $("#viewerMeta").innerHTML =
    `<strong>${escapeHtml(item.name)}</strong><br>` +
    `${escapeHtml(item.folderName)} · ${fmtSize(item.size)} · ` +
    `${new Date(item.modified).toLocaleString()} · ${viewerIndex + 1}/${viewerItems.length}`;

  scheduleAutoAdvance(item, media);
  updateAutoAdvanceButton();
}

function navigateViewer(direction) {
  if (!viewerItems.length) return;
  viewerIndex = (viewerIndex + direction + viewerItems.length) % viewerItems.length;
  renderViewerItem();
}

function closeViewer() {
  clearAutoAdvance();
  $("#viewerContent").replaceChildren();
  if ($("#viewer").open) $("#viewer").close();
  viewerItems = [];
  viewerIndex = -1;
}

function syncFilters() {
  $$(".nav[data-filter], .chip[data-filter]").forEach(x => x.classList.toggle("active", x.dataset.filter === filter && folderFilter === null));
}

function setFilter(value) {
  visibleCount = PAGE_SIZE;
  filter = value;
  folderFilter = null;
  categoryFilter = null;
  syncFilters();
  renderSidebar();
  render();
}

const MAX_FOLDERS = 20;

function folderRowHtml(name, path) {
  return `
    <div class="folder-row">
      <input class="folder-name" value="${escapeAttr(name)}" placeholder="Nome">
      <input class="folder-path" value="${escapeAttr(path)}" placeholder="/Users/seu-usuario/Downloads/instagram-backup/media">
      <button type="button" class="icon-btn remove-folder" title="Remover pasta">×</button>
    </div>`;
}

function bindFolderRowRemovers() {
  $$(".remove-folder").forEach(btn => btn.onclick = () => {
    btn.closest(".folder-row").remove();
    $("#addFolderRow").disabled = $$(".folder-row").length >= MAX_FOLDERS;
  });
}

function renderFolderRows(folders) {
  const rows = folders.length ? folders : [{ name: "", path: "" }];
  $("#folderInputs").innerHTML = rows.map((f,i) => folderRowHtml(f.name || `Backup ${i+1}`, f.path || "")).join("");
  bindFolderRowRemovers();
  $("#addFolderRow").disabled = rows.length >= MAX_FOLDERS;
}

async function showSettings() {
  const config = await fetch("/api/config").then(r => r.json());
  renderFolderRows(config.folders || []);
  $("#moveDestination").value = config.moveDestination || "";
  $("#settingsDialog").showModal();
}

async function saveSettings(e) {
  e.preventDefault();
  const names = $$(".folder-name");
  const paths = $$(".folder-path");
  const folders = paths.map((p,i) => ({ name:names[i].value.trim() || `Backup ${i+1}`, path:p.value.trim() })).filter(x => x.path);
  await fetch("/api/config", { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({folders, moveDestination:$("#moveDestination").value.trim()}) });
  $("#settingsDialog").close();
  await load();
}

async function chooseDestination(input) {
  const response = await fetch("/api/choose-destination", { method:"POST" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Não foi possível escolher a pasta");
  input.value = data.path;
}

async function showMoveDialog(ids) {
  if (!ids.length) return;
  moveIds = ids;
  const config = await fetch("/api/config").then(r => r.json());
  const destinationPath = savedMoveDestination(config);
  if (destinationPath) {
    await moveFiles(ids, destinationPath);
    return;
  }
  $("#moveDestinationInput").value = "";
  $("#moveDescription").textContent = `${ids.length} arquivo${ids.length === 1 ? "" : "s"} será${ids.length === 1 ? "" : "ão"} movido${ids.length === 1 ? "" : "s"}.`;
  $("#moveError").classList.add("hidden");
  $("#moveDialog").showModal();
}

// Runs one request per id in parallel via Promise.allSettled (not
// Promise.all) so a single failure - e.g. an id whose file was already
// moved/deleted by a previous action - doesn't abort the whole batch or
// hide what happened to the rest of a large selection. Returns how many
// succeeded and, if any failed, alerts a short summary instead of leaving
// the user staring at a stuck "Movendo..." status with no explanation.
async function runBatch(ids, requestFn) {
  const settled = await Promise.allSettled(ids.map(requestFn));
  const failed = settled.filter(r => r.status === "rejected");
  if (failed.length) {
    const preview = failed.slice(0, 3).map(r => r.reason?.message || "Erro desconhecido").join("\n");
    const more = failed.length > 3 ? `\n...e mais ${failed.length - 3} erro(s).` : "";
    alert(`${failed.length} de ${ids.length} arquivo(s) não puderam ser processados:\n${preview}${more}`);
  }
  return settled.length - failed.length;
}

// Disables the given buttons for the duration of an async action so an
// impatient double-click can't fire the same batch move/delete twice while
// the first request is still in flight (files are gone by the time the
// second attempt looks for them, which otherwise surfaces as a confusing
// "file not found" error mid-batch).
async function withBusyButtons(buttons, action) {
  const els = buttons.map(sel => $(sel)).filter(Boolean);
  els.forEach(el => el.disabled = true);
  try {
    await action();
  } finally {
    els.forEach(el => el.disabled = false);
  }
}

async function moveFiles(ids, destinationPath) {
  $("#summary").textContent = `Movendo ${ids.length} arquivo${ids.length === 1 ? "" : "s"}...`;
  const movedCount = await runBatch(ids, async id => {
    const response = await fetch(`/api/move/${id}`, { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({destinationPath}) });
    const data = await parseJsonResponse(response);
    if (!response.ok) throw new Error(data.error || "Não foi possível mover arquivo");
    return data;
  });
  selected.clear();
  if ($("#viewer").open) closeViewer();
  await load();
  return movedCount;
}

// Fixed one-click backup destination (~/Documents/backup-fotos, or wherever
// BACKUP_PHOTOS_DIR points server-side): no dialog, no destination picker.
async function backupToFixedFolder(ids) {
  if (!ids.length) return;
  $("#summary").textContent = `Movendo ${ids.length} arquivo${ids.length === 1 ? "" : "s"} para backup-fotos...`;
  const movedCount = await runBatch(ids, async id => {
    const response = await fetch(`/api/backup-photos/${id}`, { method: "POST" });
    const data = await parseJsonResponse(response);
    if (!response.ok) throw new Error(data.error || "Não foi possível mover arquivo");
    return data;
  });
  selected.clear();
  if ($("#viewer").open) closeViewer();
  await load();
  return movedCount;
}

async function confirmMove(event) {
  event.preventDefault();
  const destinationPath = $("#moveDestinationInput").value.trim();
  if (!destinationPath) return;
  const errorMessage = $("#moveError");
  errorMessage.classList.add("hidden");
  try {
    await moveFiles(moveIds, destinationPath);
    const config = await fetch("/api/config").then(r => r.json());
    await fetch("/api/config", { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify({folders: config.folders, moveDestination: destinationPath}) });
    $("#moveDialog").close();
  } catch (moveError) {
    errorMessage.textContent = moveError.message;
    errorMessage.classList.remove("hidden");
  }
}

async function toggleDuplicatesOnly() {
  duplicatesOnly = !duplicatesOnly;
  visibleCount = PAGE_SIZE;
  if (duplicatesOnly) {
    $("#summary").textContent = "Calculando hashes para encontrar duplicados...";
    duplicateIds = computeDuplicateIds(await ensureDuplicateGroups());
  } else {
    duplicateIds = null;
  }
  renderSidebar();
  render();
}

async function deleteSelected() {
  if (!selected.size) return;
  if (!confirm(`Enviar ${selected.size} arquivo(s) para a Lixeira?`)) return;
  const ids = [...selected];
  await runBatch(ids, async id => {
    const response = await fetch(`/api/media/${id}`, { method: "DELETE" });
    const data = await parseJsonResponse(response);
    if (!response.ok) throw new Error(data.error || "Não foi possível excluir arquivo");
    return data;
  });
  selected.clear();
  await load();
}


function escapeHtml(s="") { return s.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c])); }
function escapeAttr(s="") { return escapeHtml(s); }

$$("[data-filter]").forEach(x => x.onclick = () => setFilter(x.dataset.filter));
$("#search").oninput = () => {
  visibleCount = PAGE_SIZE;
  render();
};
$("#sort").onchange = () => {
  visibleCount = PAGE_SIZE;
  render();
};
$("#refreshBtn").onclick = load;
$("#settingsBtn").onclick = showSettings;
$("#emptySettings").onclick = showSettings;
$("#saveSettings").onclick = saveSettings;
$("#addFolderRow").onclick = () => {
  if ($$(".folder-row").length >= MAX_FOLDERS) return;
  $("#folderInputs").insertAdjacentHTML("beforeend", folderRowHtml("", ""));
  bindFolderRowRemovers();
  $("#addFolderRow").disabled = $$(".folder-row").length >= MAX_FOLDERS;
};
$("#hideDuplicatesToggle").onclick = toggleHideDuplicates;
$("#clearSelection").onclick = () => { selected.clear(); render(); };
$("#deleteSelected").onclick = () => withBusyButtons(["#deleteSelected"], deleteSelected);
$("#moveSelected").onclick = () => withBusyButtons(["#moveSelected", "#viewerMove"], () => showMoveDialog([...selected])).catch(error => alert(error.message));
$("#backupPhotos").onclick = () => withBusyButtons(["#backupPhotos", "#viewerBackup"], () => backupToFixedFolder([...selected])).catch(error => alert(error.message));
$("#chooseSettingsDestination").onclick = async () => {
  try { await chooseDestination($("#moveDestination")); } catch (error) { alert(error.message); }
};
$("#chooseMoveDestination").onclick = async () => {
  try { await chooseDestination($("#moveDestinationInput")); } catch (error) { $("#moveError").textContent = error.message; $("#moveError").classList.remove("hidden"); }
};
$("#confirmMove").onclick = event => withBusyButtons(["#confirmMove"], () => confirmMove(event));


$("#viewerClose").onclick = closeViewer;
$("#viewerPrev").onclick = () => navigateViewer(-1);
$("#viewerNext").onclick = () => navigateViewer(1);
$("#viewerAutoplayToggle").onclick = toggleAutoAdvance;
$("#viewerMove").onclick = () => {
  const item = viewerItems[viewerIndex];
  if (item) withBusyButtons(["#moveSelected", "#viewerMove"], () => showMoveDialog([item.id])).catch(error => alert(error.message));
};
$("#viewerBackup").onclick = () => {
  const item = viewerItems[viewerIndex];
  if (item) withBusyButtons(["#backupPhotos", "#viewerBackup"], () => backupToFixedFolder([item.id])).catch(error => alert(error.message));
};

$("#viewer").addEventListener("close", () => {
  clearAutoAdvance();
  $("#viewerContent").replaceChildren();
  viewerItems = [];
  viewerIndex = -1;
});

document.addEventListener("keydown", event => {
  if (!$("#viewer").open) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    navigateViewer(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    navigateViewer(1);
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeViewer();
  }
});

load();
