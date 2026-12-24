const state = {
  app: null,
  pendingConfirm: null,
  autoFetchedGoogle: false,
  routingEditor: null,
  activeTab: "overview",
  memories: null,
  editingMemoryKey: null,
  artifacts: null,
  activeArtifactBucket: "img_manual",
};

const $ = (id) => document.getElementById(id);

function showToast(message, type = "info") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("toast-container").appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    showLogin();
    throw new Error(data.error || "Session expired. Please sign in again.");
  }
  if (!res.ok) {
    const errMsg = Array.isArray(data.errors) ? data.errors.join(" | ") : (data.error || `Request failed (${res.status})`);
    const err = new Error(errMsg);
    err.data = data;
    throw err;
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showLogin(authStatus = null) {
  $("app-view").classList.add("hidden");
  $("login-view").classList.remove("hidden");

  const params = new URLSearchParams(window.location.search);
  const authError = params.get("auth_error");
  if (authError) {
    const messages = {
      invalid_state: "Discord OAuth state expired or was invalid. Try again.",
      token_exchange_failed: "Discord OAuth token exchange failed.",
      user_fetch_failed: "Could not read your Discord profile.",
      not_admin: "Your Discord user ID is not listed in ADMINS.",
      oauth_exception: "Discord OAuth login failed.",
    };
    $("login-error").textContent = messages[authError] || "Authentication failed.";
    $("login-error").classList.remove("hidden");
    window.history.replaceState({}, "", "/");
  }

  if (authStatus?.authMethods?.discordOAuth) {
    $("discord-oauth-wrap").classList.remove("hidden");
  }
  if (authStatus?.authMethods?.usingEphemeralToken) {
    $("ephemeral-hint").classList.remove("hidden");
  }
}

function showDashboard() {
  $("login-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");
}

function resolveChannelLabel(channelId) {
  const ch = state.app?.bot?.channels?.find((c) => c.id === channelId);
  return ch ? `#${ch.name} (${ch.guildName})` : channelId;
}

function populateChannelSelects() {
  const channels = state.app?.bot?.channels || [];
  for (const [selectId, inputId] of [
    ["disable-channel-select", "disable-channel-input"],
    ["sched-channel-select", "sched-channel-input"],
    ["channel-routing-select", "channel-routing-id"],
  ]) {
    const sel = $(selectId);
    const inp = $(inputId);
    if (channels.length === 0) {
      sel.classList.add("hidden");
      continue;
    }
    sel.classList.remove("hidden");
    sel.innerHTML = `<option value="">Pick a Discord channel (or type ID)...</option>` +
      channels.map((c) => `<option value="${escapeHtml(c.id)}">#${escapeHtml(c.name)} — ${escapeHtml(c.guildName)}</option>`).join("");
    sel.onchange = () => {
      if (sel.value) inp.value = sel.value;
    };
  }
}

function renderTopbar() {
  const { bot } = state.app;
  const pill = $("bot-status-pill");
  if (bot.ready) {
    pill.textContent = `Online: ${bot.tag}`;
    pill.className = "pill pill-success";
    $("bot-meta").textContent = `${bot.guildCount} server(s) • Web port ${bot.port}`;
  } else {
    pill.textContent = "Bot: Connecting / Offline";
    pill.className = "pill pill-warn";
    $("bot-meta").textContent = `Web port ${bot.port}`;
  }

  const pauseBtn = $("pause-toggle-btn");
  if (bot.paused) {
    pauseBtn.textContent = "▶️ AI: Paused (Resume)";
    pauseBtn.className = "btn btn-sm btn-danger";
  } else {
    pauseBtn.textContent = "⏸️ AI: Active (Pause)";
    pauseBtn.className = "btn btn-sm btn-secondary";
  }
}

function renderOverview() {
  const { config, logging, scheduledTasks, keys } = state.app;
  const te = config.thinking_effort || { mode: "global", global: "medium", local: {} };
  const activeLevels = Object.entries(logging.config.levels || {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "none";
  const hardcodedCount = keys?.hardcoded?.length || 0;
  const donatedCount = keys?.donated?.length || 0;
  const cards = [
    {
      title: "Response Mode",
      value: config.response_mode || "smart",
      sub: `Random rate: ${config.random_appear_rate ?? 0.2} • Max history: ${config.max_history ?? 30}`,
    },
    {
      title: "Thinking Effort",
      value: `${te.mode || "global"}: ${te.global || "medium"}`,
      sub: `Show thinking: ${config.show_thinking || "off"} • Window: ${config.thinking_window !== false ? "ON" : "OFF"}`,
    },
    {
      title: "Memory & Greet",
      value: config.temp_memory_enabled !== false ? `Temp Mem ON (${config.temp_memory_ttl_minutes ?? 240}m)` : "Temp Mem OFF",
      sub: `Greet: ${config.greet_new_members !== false ? "ON" : "OFF"} • Feedback: ${config.feedback_system !== false ? "ON" : "OFF"}`,
    },
    {
      title: "Logging & Scheduler",
      value: logging.master ? "Logging ON" : "Logging OFF",
      sub: `Levels: ${activeLevels} • Tasks: ${scheduledTasks.length}`,
    },
    {
      title: "API Keys",
      value: `${hardcodedCount} primary • ${donatedCount} donated`,
      sub: hardcodedCount + donatedCount > 0 ? "Active for AI & Google fetch" : "No keys configured",
    },
  ];

  $("overview-cards").innerHTML = cards.map((c) => `
    <div class="stat-card">
      <div class="stat-title">${escapeHtml(c.title)}</div>
      <div class="stat-value">${escapeHtml(c.value)}</div>
      <div class="stat-sub">${escapeHtml(c.sub)}</div>
    </div>
  `).join("");

  const disabled = config.disabled_channels || [];
  const listEl = $("disabled-channels-list");
  if (disabled.length === 0) {
    listEl.innerHTML = `<span class="muted small">No disabled channels.</span>`;
  } else {
    listEl.innerHTML = disabled.map((id) => `
      <span class="chip">
        <span>${escapeHtml(resolveChannelLabel(id))}</span>
        <button type="button" data-enable-channel="${escapeHtml(id)}" title="Re-enable AI in this channel">✕</button>
      </span>
    `).join("");
    listEl.querySelectorAll("[data-enable-channel]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api("/api/channels/enable", {
            method: "POST",
            body: JSON.stringify({ channelId: btn.dataset.enableChannel }),
          });
          showToast("Channel re-enabled.", "success");
          await loadState();
        } catch (err) {
          showToast(err.message, "error");
        }
      };
    });
  }
  populateChannelSelects();
}

function renderFieldInput(sectionKey, field) {
  const id = `sec-${sectionKey}-${field.id}`;
  if (field.type === "select") {
    const opts = (field.options || []).map((opt) =>
      `<option value="${escapeHtml(opt)}" ${String(field.value) === String(opt) ? "selected" : ""}>${escapeHtml(opt)}</option>`
    ).join("");
    return `<select id="${id}" name="${escapeHtml(field.id)}">${opts}</select>`;
  }
  if (field.type === "boolean") {
    const isTrue = String(field.value) === "true";
    return `
      <select id="${id}" name="${escapeHtml(field.id)}">
        <option value="true" ${isTrue ? "selected" : ""}>true (ON)</option>
        <option value="false" ${!isTrue ? "selected" : ""}>false (OFF)</option>
      </select>`;
  }
  if (field.type === "number" || field.type === "integer") {
    const minAttr = field.min !== null ? `min="${field.min}"` : "";
    const maxAttr = field.max !== null ? `max="${field.max}"` : "";
    const stepAttr = field.step !== null ? `step="${field.step}"` : "";
    return `<input id="${id}" name="${escapeHtml(field.id)}" type="number" value="${escapeHtml(field.value)}" ${minAttr} ${maxAttr} ${stepAttr} />`;
  }
  return `<input id="${id}" name="${escapeHtml(field.id)}" type="text" value="${escapeHtml(field.value)}" />`;
}

function renderSections() {
  const container = $("sections-container");
  const formSections = state.app.sections.filter((s) => s.key !== "raw_json");
  container.innerHTML = formSections.map((sec) => `
    <div class="card">
      <div class="card-header">
        <div>
          <h2>${escapeHtml(sec.emoji)} ${escapeHtml(sec.label)}</h2>
          <p class="muted small">${escapeHtml(sec.description)}</p>
        </div>
      </div>
      <div id="sec-err-${escapeHtml(sec.key)}" class="alert alert-error hidden"></div>
      <form class="stack section-form" data-section="${escapeHtml(sec.key)}">
        ${sec.fields.map((f) => `
          <label class="field">
            <span>${escapeHtml(f.label)}</span>
            ${renderFieldInput(sec.key, f)}
            ${f.help ? `<span class="help">${escapeHtml(f.help)}</span>` : ""}
          </label>
        `).join("")}
        <div class="form-actions">
          <button type="submit" class="btn btn-primary">Review & Save</button>
        </div>
      </form>
    </div>
  `).join("");

  container.querySelectorAll(".section-form").forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const sectionKey = form.dataset.section;
      const errBox = $(`sec-err-${sectionKey}`);
      errBox.classList.add("hidden");

      const values = {};
      new FormData(form).forEach((val, key) => {
        values[key] = val;
      });
      await previewAndConfirmSection(sectionKey, values, errBox, form.closest(".card").querySelector("h2").textContent);
    };
  });
}

async function previewAndConfirmSection(sectionKey, values, errBox, title) {
  try {
    const res = await api("/api/config/validate", {
      method: "POST",
      body: JSON.stringify({ section: sectionKey, values }),
    });
    if (!res.diffs || res.diffs.length === 0) {
      showToast("No changes detected.", "info");
      return;
    }
    state.pendingConfirm = { section: sectionKey, values };
    $("confirm-modal-title").textContent = `Confirm: ${title}`;
    $("confirm-diff-list").innerHTML = res.diffs.map((d) => `
      <div class="diff-row">
        <div><strong>${escapeHtml(d.key)}</strong></div>
        <div><span class="diff-old">${escapeHtml(d.oldStr)}</span> → <span class="diff-new">${escapeHtml(d.newStr)}</span></div>
      </div>
    `).join("");
    $("confirm-modal").classList.remove("hidden");
  } catch (err) {
    if (errBox) {
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
    } else {
      showToast(err.message, "error");
    }
  }
}

function renderThinking() {
  const cfg = state.app.config;
  const te = cfg.thinking_effort || { mode: "global", global: "medium", local: {} };
  $("thinking-mode").value = te.mode || "global";
  $("thinking-global").value = te.global || "medium";
  const showVal = cfg.show_thinking === true ? "spoiler" : (!cfg.show_thinking ? "off" : cfg.show_thinking);
  $("thinking-show").value = ["off", "spoiler", "visible", "embed"].includes(showVal) ? showVal : "off";
  $("thinking-window").checked = cfg.thinking_window !== false;

  const entries = Object.entries(te.local || {});
  const listEl = $("thinking-local-list");
  if (entries.length === 0) {
    listEl.innerHTML = `<span class="muted small">No per-model local overrides configured.</span>`;
    return;
  }
  listEl.innerHTML = entries.map(([model, effort]) => `
    <div class="list-row">
      <div><code>${escapeHtml(model)}</code> → <span class="pill pill-muted">${escapeHtml(effort)}</span></div>
      <button type="button" class="btn btn-xs btn-danger" data-remove-local="${escapeHtml(model)}">Remove</button>
    </div>
  `).join("");
  listEl.querySelectorAll("[data-remove-local]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/thinking", {
          method: "PUT",
          body: JSON.stringify({ removeLocal: btn.dataset.removeLocal }),
        });
        showToast(`Removed override for ${btn.dataset.removeLocal}.`, "success");
        await loadState();
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  });
}

function getAvailableModelEntries() {
  const { config, models, googleModels } = state.app || {};
  const map = new Map();

  for (const gm of googleModels?.models || []) {
    if (!gm?.id) continue;
    map.set(gm.id, {
      id: gm.id,
      sub: gm.displayName && gm.displayName !== gm.id ? `${gm.displayName} (Google)` : "Google Gemini API",
    });
  }

  for (const m of state.app?.availableModels || []) {
    if (m && !map.has(m)) {
      map.set(m, { id: m, sub: "Available model" });
    }
  }

  for (const list of Object.values(models || {})) {
    for (const m of list || []) {
      if (m && !map.has(m)) {
        map.set(m, { id: m, sub: "From models.json" });
      }
    }
  }

  const seriesSet = new Set(Object.keys(models || {}));
  for (const list of Object.values(config?.models || {})) {
    for (const item of list || []) {
      if (item && !seriesSet.has(item) && !map.has(item)) {
        map.set(item, { id: item, sub: "From user_config.json" });
      }
    }
  }

  return [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function renderAddDropdownMarkup(kind, target, label = "+ Add") {
  return `
    <div class="add-dropdown" data-picker-kind="${escapeHtml(kind)}" data-picker-target="${escapeHtml(target)}">
      <button type="button" class="btn btn-xs btn-primary add-dropdown-trigger">${escapeHtml(label)}</button>
      <div class="add-dropdown-menu hidden">
        <input type="text" class="add-dropdown-search" placeholder="Filter or type custom ID..." />
        <div class="add-dropdown-options"></div>
      </div>
    </div>
  `;
}

function closeAllAddDropdowns(exceptEl = null) {
  document.querySelectorAll(".add-dropdown-menu").forEach((menu) => {
    if (exceptEl && menu === exceptEl) return;
    menu.classList.add("hidden");
  });
}

function buildPickerGroups(kind, target) {
  const { config, models } = state.app || {};
  const allModels = getAvailableModelEntries();
  const seriesNames = Object.keys(models || {}).sort((a, b) => a.localeCompare(b));

  if (kind === "task") {
    const existing = new Set(config?.models?.[target] || []);
    return [
      {
        title: "📦 Series Pools",
        items: seriesNames
          .filter((s) => !existing.has(s))
          .map((s) => ({
            value: s,
            sub: `${(models[s] || []).length} model(s) in pool`,
          })),
      },
      {
        title: "🌐 Models",
        items: allModels
          .filter((m) => !existing.has(m.id))
          .map((m) => ({ value: m.id, sub: m.sub })),
      },
    ];
  }

  if (kind === "series") {
    const existing = new Set(models?.[target] || []);
    return [
      {
        title: "🌐 Models",
        items: allModels
          .filter((m) => !existing.has(m.id))
          .map((m) => ({ value: m.id, sub: m.sub })),
      },
    ];
  }

  if (kind === "compare") {
    const existing = new Set(config?.model_compare?.models || []);
    return [
      {
        title: "📦 Series Pools",
        items: seriesNames
          .filter((s) => !existing.has(s))
          .map((s) => ({
            value: s,
            sub: `${(models[s] || []).length} model(s) in pool`,
          })),
      },
      {
        title: "🌐 Models",
        items: allModels
          .filter((m) => !existing.has(m.id))
          .map((m) => ({ value: m.id, sub: m.sub })),
      },
    ];
  }

  return [];
}

function renderPickerOptions(container, kind, target, query = "") {
  const optionsEl = container.querySelector(".add-dropdown-options");
  const q = query.trim().toLowerCase();
  const groups = buildPickerGroups(kind, target);
  let html = "";
  let totalMatched = 0;
  let exactMatch = false;

  for (const grp of groups) {
    const filtered = grp.items.filter((item) => {
      if (!q) return true;
      return item.value.toLowerCase().includes(q) || (item.sub || "").toLowerCase().includes(q);
    });
    if (filtered.length === 0) continue;
    totalMatched += filtered.length;
    if (filtered.some((i) => i.value.toLowerCase() === q)) exactMatch = true;

    html += `<div class="add-dropdown-group">${escapeHtml(grp.title)}</div>`;
    html += filtered.map((item) => `
      <button type="button" class="add-dropdown-item" data-pick-value="${escapeHtml(item.value)}">
        <span class="item-title">${escapeHtml(item.value)}</span>
        ${item.sub ? `<span class="item-sub">${escapeHtml(item.sub)}</span>` : ""}
      </button>
    `).join("");
  }

  if (totalMatched === 0 && !q) {
    html = `<div class="add-dropdown-empty">No remaining options. Click "Fetch Models from Google" above or type a custom ID.</div>`;
  }

  const trimmedRaw = query.trim();
  if (trimmedRaw && !exactMatch) {
    html += `
      <div class="add-dropdown-group">Custom</div>
      <button type="button" class="add-dropdown-item" data-pick-value="${escapeHtml(trimmedRaw)}">
        <span class="item-title">+ Add "${escapeHtml(trimmedRaw)}"</span>
        <span class="item-sub">Use custom model or series ID</span>
      </button>
    `;
  }

  optionsEl.innerHTML = html;
  optionsEl.querySelectorAll("[data-pick-value]").forEach((btn) => {
    btn.onclick = async () => {
      const value = btn.dataset.pickValue;
      closeAllAddDropdowns();
      if (kind === "task") {
        await postModelAction("/api/models/task", { action: "add_item", category: target, item: value });
      } else if (kind === "series") {
        await postModelAction("/api/models/series", { action: "add_model", series: target, model: value });
      } else if (kind === "compare") {
        const current = state.app.config.model_compare?.models || [];
        if (!current.includes(value)) {
          await updateCompare({ models: [...current, value] });
        }
      }
    };
  });
}

function bindAddDropdowns() {
  document.querySelectorAll(".add-dropdown").forEach((wrap) => {
    const trigger = wrap.querySelector(".add-dropdown-trigger");
    const menu = wrap.querySelector(".add-dropdown-menu");
    const search = wrap.querySelector(".add-dropdown-search");
    const kind = wrap.dataset.pickerKind;
    const target = wrap.dataset.pickerTarget;

    trigger.onclick = (e) => {
      e.stopPropagation();
      const wasHidden = menu.classList.contains("hidden");
      closeAllAddDropdowns();
      if (wasHidden) {
        search.value = "";
        renderPickerOptions(wrap, kind, target, "");
        menu.classList.remove("hidden");
        search.focus();
      }
    };

    menu.onclick = (e) => e.stopPropagation();
    search.oninput = () => renderPickerOptions(wrap, kind, target, search.value);
    search.onkeydown = (e) => {
      if (e.key === "Escape") {
        closeAllAddDropdowns();
      } else if (e.key === "Enter") {
        e.preventDefault();
        const first = wrap.querySelector(".add-dropdown-item[data-pick-value]");
        if (first) first.click();
      }
    };
  });
}


function renderAvailableCatalog() {
  const models = state.app?.availableModels || [];
  const groups = state.app?.availableRoutingGroups || [];
  const google = state.app?.googleModels?.models || [];
  const routingGroupNames = Object.keys(state.app?.routingGroups || {});

  const modelIds = [...new Set([...google.map((g) => g.id), ...models])].filter(Boolean).sort();
  const modelsPanel = $("available-models-panel");
  if (modelsPanel) {
    modelsPanel.innerHTML = modelIds.length === 0
      ? `<span class="muted small">No models yet. Click "Fetch Models from Google" above.</span>`
      : modelIds.map((id) => {
          const active = models.includes(id);
          return `<button type="button" class="chip chip-toggle ${active ? "chip-active" : ""}" data-toggle-kind="model" data-toggle-id="${escapeHtml(id)}" title="${active ? "Click to remove" : "Click to add"}">${active ? "✓ " : ""}${escapeHtml(id)}</button>`;
        }).join("");
  }

  const groupsPanel = $("available-groups-panel");
  if (groupsPanel) {
    groupsPanel.innerHTML = routingGroupNames.length === 0
      ? `<span class="muted small">No routing groups configured.</span>`
      : routingGroupNames.map((name) => {
          const active = groups.includes(name);
          return `<button type="button" class="chip chip-toggle ${active ? "chip-active" : ""}" data-toggle-kind="routing_group" data-toggle-id="${escapeHtml(name)}" title="${active ? "Click to remove" : "Click to add"}">${active ? "✓ " : ""}${escapeHtml(name)}</button>`;
        }).join("");
  }

  document.querySelectorAll("[data-toggle-kind]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api("/api/models/available/toggle", {
          method: "POST",
          body: JSON.stringify({ kind: btn.dataset.toggleKind, id: btn.dataset.toggleId }),
        });
        if (state.app) {
          state.app.availableModels = res.availableModels;
          state.app.availableRoutingGroups = res.availableRoutingGroups;
          renderAvailableCatalog();
        }
        showToast(res.added ? `Added ${btn.dataset.toggleId}.` : `Removed ${btn.dataset.toggleId}.`, "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  });
}


function describeRoutingRuleConditions(rule) {
  const c = rule.conditions || {};
  const parts = [];
  if (Array.isArray(c.keywords) && c.keywords.length) parts.push(`keywords: ${c.keywords.join(", ")}`);
  if (c.hasAttachments !== undefined) parts.push(`attachments: ${c.hasAttachments}`);
  if (c.hasLive !== undefined) parts.push(`live: ${c.hasLive}`);
  return parts.join(" • ");
}

function renderRoutingGroups() {
  const groups = state.app?.routingGroups || {};
  const el = $("routing-groups-list");
  if (!el) return;

  // Auto is the built-in default and is managed in the Danger Zone tab.
  const entries = Object.entries(groups).filter(([name]) => name !== "auto");
  if (entries.length === 0) {
    el.innerHTML = `<span class="muted small">No custom routing groups yet. The built-in Auto group is managed in the Danger Zone tab.</span>`;
    return;
  }
  el.innerHTML = entries.map(([name, group]) => {
    const isAuto = name === "auto";
    const rules = Array.isArray(group.rules) ? group.rules : [];
    return `
      <div class="pool-box">
        <div class="pool-header">
          <div>
            <strong>${escapeHtml(name)}</strong>
            ${isAuto ? `<span class="pill pill-muted">built-in • settings/auto_routing.json</span>` : ""}
          </div>
          <div class="btn-group">
            <button type="button" class="btn btn-xs btn-secondary" data-edit-group="${escapeHtml(name)}">Edit</button>
            ${isAuto ? "" : `<button type="button" class="btn btn-xs btn-ghost" data-delete-group="${escapeHtml(name)}">Delete Group</button>`}
          </div>
        </div>
        <div class="muted small">${escapeHtml(group.description || "")}</div>
        ${(group.classifierModels || []).length ? `<div class="small"><span class="muted">Classifier models:</span> <code>${escapeHtml(group.classifierModels.join(", "))}</code></div>` : ""}
        ${group.prompt ? `<details><summary class="small muted">Classifier prompt</summary><pre class="log-viewer" style="margin-top:.4rem">${escapeHtml(group.prompt)}</pre></details>` : ""}
        <div class="pool-items">
          ${rules.length === 0 ? `<span class="muted small">(no rules yet - edit this group to add rules)</span>` : rules.map((rule, idx) => {
            const cond = describeRoutingRuleConditions(rule);
            return `
              <div class="pool-item">
                <span>
                  <strong>${idx + 1}. ${escapeHtml(rule.name)}</strong>
                  ${rule.description ? `<span class="muted small"> — ${escapeHtml(rule.description)}</span>` : ""}
                  <br/>
                  <code>${escapeHtml((rule.models || []).join(" → "))}</code>
                  <span class="pill pill-muted">effort: ${escapeHtml(rule.thinkingEffort || "auto")}</span>
                  ${rule.useSearch ? `<span class="pill pill-muted">search</span>` : ""}
                  <span class="pill pill-muted">priority: ${escapeHtml(rule.priority ?? "-")}</span>
                  ${cond ? `<br/><span class="muted small">${escapeHtml(cond)}</span>` : ""}
                </span>
              </div>
            `;
          }).join("")}
        </div>
      </div>
    `;
  }).join("");

  el.querySelectorAll("[data-edit-group]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.editGroup;
      const group = (state.app?.routingGroups || {})[name];
      if (!group) return;
      state.routingEditor = cloneGroupForEditor(name, group, false);
      renderRoutingGroupsEditor();
      $("routing-editor-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  });

  el.querySelectorAll("[data-delete-group]").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.deleteGroup;
      if (!window.confirm(`Delete routing group "${name}"?`)) return;
      try {
        await api("/api/routing/group", { method: "POST", body: JSON.stringify({ action: "delete", name }) });
        if (state.routingEditor?.originalName === name) state.routingEditor = null;
        showToast("Routing group deleted.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
}

function renderAutoGroup() {
  const el = $("auto-groups-list");
  if (!el) return;
  const group = state.app?.routingGroups?.auto;
  if (!group) {
    el.innerHTML = `<span class="muted small">Auto group not available.</span>`;
    return;
  }
  const rules = Array.isArray(group.rules) ? group.rules : [];
  el.innerHTML = `
    <div class="pool-box">
      <div class="pool-header">
        <div>
          <strong>auto</strong>
          <span class="pill pill-muted">built-in • settings/auto_routing.json</span>
        </div>
        <button type="button" class="btn btn-xs btn-secondary" data-edit-auto>Edit Auto</button>
      </div>
      <div class="muted small">${escapeHtml(group.description || "")}</div>
      ${(group.classifierModels || []).length ? `<div class="small"><span class="muted">Classifier models:</span> <code>${escapeHtml(group.classifierModels.join(", "))}</code></div>` : ""}
      ${group.prompt ? `<details><summary class="small muted">Classifier prompt</summary><pre class="log-viewer" style="margin-top:.4rem">${escapeHtml(group.prompt)}</pre></details>` : ""}
      <div class="pool-items">
        ${rules.length === 0 ? `<span class="muted small">(no rules)</span>` : rules.map((rule, idx) => `
          <div class="pool-item">
            <span>
              <strong>${idx + 1}. ${escapeHtml(rule.name)}</strong>
              <br/>
              <code>${escapeHtml((rule.models || []).join(" → "))}</code>
              <span class="pill pill-muted">effort: ${escapeHtml(rule.thinkingEffort || "auto")}</span>
              ${rule.useSearch ? `<span class="pill pill-muted">search</span>` : ""}
            </span>
          </div>
        `).join("")}
      </div>
    </div>`;
  const editBtn = el.querySelector("[data-edit-auto]");
  if (editBtn) {
    editBtn.onclick = () => {
      state.routingEditor = cloneGroupForEditor("auto", group, false);
      renderRoutingGroupsEditor();
      $("auto-editor-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
}

function blankRoutingRule() {
  return {
    name: "",
    description: "",
    models: [],
    thinkingEffort: "auto",
    useSearch: false,
    priority: null,
    conditions: { keywords: [], hasAttachments: undefined, hasLive: undefined },
  };
}

function cloneGroupForEditor(name, group, isNew = false) {
  return {
    originalName: isNew ? null : name,
    name: isNew ? "" : name,
    description: group?.description || "",
    classifierModels: [...(group?.classifierModels || [])],
    prompt: group?.prompt || "",
    rules: (group?.rules || []).map((rule) => ({
      name: rule.name || "",
      description: rule.description || "",
      models: [...(rule.models || [])],
      thinkingEffort: rule.thinkingEffort || "auto",
      useSearch: Boolean(rule.useSearch),
      priority: rule.priority ?? null,
      conditions: {
        keywords: Array.isArray(rule.conditions?.keywords) ? [...rule.conditions.keywords] : [],
        hasAttachments: rule.conditions?.hasAttachments,
        hasLive: rule.conditions?.hasLive,
      },
    })),
  };
}

function renderRuleEditor(rule, rIdx, totalRules) {
  const effortOptions = ["auto", "low", "medium", "high"].map((eff) =>
    `<option value="${eff}" ${String(rule.thinkingEffort || "auto") === eff ? "selected" : ""}>${eff}</option>`
  ).join("");
  const kw = Array.isArray(rule.conditions?.keywords) ? rule.conditions.keywords.join(", ") : "";
  const triSelect = (current) => {
    const val = current === undefined ? "" : String(current);
    return `
      <option value="" ${val === "" ? "selected" : ""}>any</option>
      <option value="true" ${val === "true" ? "selected" : ""}>true (must have)</option>
      <option value="false" ${val === "false" ? "selected" : ""}>false (must NOT have)</option>
    `;
  };
  const modelsHtml = rule.models.length === 0
    ? `<span class="muted small">No models added yet.</span>`
    : rule.models.map((m, mIdx) => `
        <span class="chip">
          <code>${escapeHtml(m)}</code>
          <button type="button" data-model-action="up" data-rule-idx="${rIdx}" data-model-idx="${mIdx}" ${mIdx === 0 ? "disabled" : ""} title="Move up">↑</button>
          <button type="button" data-model-action="down" data-rule-idx="${rIdx}" data-model-idx="${mIdx}" ${mIdx === rule.models.length - 1 ? "disabled" : ""} title="Move down">↓</button>
          <button type="button" data-model-action="remove" data-rule-idx="${rIdx}" data-model-idx="${mIdx}" title="Remove">✕</button>
        </span>
      `).join("");

  return `
    <div class="rule-box" data-rule-box="${rIdx}">
      <div class="rule-header">
        <strong>Rule ${rIdx + 1}</strong>
        <div class="btn-group">
          <button type="button" class="btn btn-xs btn-secondary" data-rule-action="up" data-rule-idx="${rIdx}" ${rIdx === 0 ? "disabled" : ""}>↑ Move Up</button>
          <button type="button" class="btn btn-xs btn-secondary" data-rule-action="down" data-rule-idx="${rIdx}" ${rIdx === totalRules - 1 ? "disabled" : ""}>↓ Move Down</button>
          <button type="button" class="btn btn-xs btn-danger" data-rule-action="remove" data-rule-idx="${rIdx}">Remove Rule</button>
        </div>
      </div>
      <div class="form-grid">
        <label class="field">
          <span>Rule Name</span>
          <input type="text" data-rule-field="name" data-rule-idx="${rIdx}" value="${escapeHtml(rule.name)}" placeholder="e.g. complex_tasks" />
        </label>
        <label class="field">
          <span>Description / When To Use</span>
          <input type="text" data-rule-field="description" data-rule-idx="${rIdx}" value="${escapeHtml(rule.description)}" placeholder="Describe this rule (also shown to classifier via the prompt)" />
        </label>
        <label class="field">
          <span>Thinking Effort</span>
          <select data-rule-field="thinkingEffort" data-rule-idx="${rIdx}">${effortOptions}</select>
        </label>
        <label class="field">
          <span>Priority</span>
          <input type="number" data-rule-field="priority" data-rule-idx="${rIdx}" value="${rule.priority ?? ""}" placeholder="auto" />
        </label>
        <label class="field checkbox-field">
          <input type="checkbox" data-rule-field="useSearch" data-rule-idx="${rIdx}" ${rule.useSearch ? "checked" : ""} />
          <span>Enable Google Search</span>
        </label>
      </div>
      <div class="rule-models">
        <strong class="small">Models (ordered fallback list)</strong>
        <div class="chip-list">${modelsHtml}</div>
        <div class="inline-form compact">
          <input type="text" class="routing-model-input" data-rule-idx="${rIdx}" list="known-models-datalist" placeholder="Model ID to add (comma separated ok)" />
          <button type="button" class="btn btn-xs btn-primary" data-rule-action="add-model" data-rule-idx="${rIdx}">+ Add Model</button>
        </div>
      </div>
      <div class="form-grid">
        <label class="field">
          <span>Condition: Keywords (comma separated, optional)</span>
          <input type="text" data-rule-condition="keywords" data-rule-idx="${rIdx}" value="${escapeHtml(kw)}" placeholder="e.g. code, math, debug" />
        </label>
        <label class="field">
          <span>Condition: Has Attachments</span>
          <select data-rule-condition="hasAttachments" data-rule-idx="${rIdx}">${triSelect(rule.conditions?.hasAttachments)}</select>
        </label>
        <label class="field">
          <span>Condition: Has Live / Voice</span>
          <select data-rule-condition="hasLive" data-rule-idx="${rIdx}">${triSelect(rule.conditions?.hasLive)}</select>
        </label>
      </div>
    </div>
  `;
}

function syncRoutingEditorFromDom() {
  const ed = state.routingEditor;
  const form = $("routing-editor-form");
  if (!ed || !form) return;
  if (ed.originalName !== "auto") {
    const nameEl = $("routing-edit-name");
    if (nameEl) ed.name = nameEl.value;
  }
  const descEl = $("routing-edit-description");
  if (descEl) ed.description = descEl.value;
  const clfEl = $("routing-edit-classifier-models");
  if (clfEl) ed.classifierModels = clfEl.value.split(",").map(s => s.trim()).filter(Boolean);
  const promptEl = $("routing-edit-prompt");
  if (promptEl) ed.prompt = promptEl.value;

  ed.rules.forEach((rule, rIdx) => {
    const box = form.querySelector(`[data-rule-box="${rIdx}"]`);
    if (!box) return;
    const val = (sel) => box.querySelector(sel)?.value ?? "";
    rule.name = val('[data-rule-field="name"]');
    rule.description = val('[data-rule-field="description"]');
    rule.thinkingEffort = val('[data-rule-field="thinkingEffort"]') || "auto";
    rule.useSearch = Boolean(box.querySelector('[data-rule-field="useSearch"]')?.checked);
    const priorityRaw = String(val('[data-rule-field="priority"]')).trim();
    rule.priority = priorityRaw === "" ? null : Number(priorityRaw);
    rule.conditions = rule.conditions || {};
    const kwRaw = val('[data-rule-condition="keywords"]');
    rule.conditions.keywords = kwRaw.split(",").map((s) => s.trim()).filter(Boolean);
    const att = val('[data-rule-condition="hasAttachments"]');
    rule.conditions.hasAttachments = att === "" ? undefined : att === "true";
    const live = val('[data-rule-condition="hasLive"]');
    rule.conditions.hasLive = live === "" ? undefined : live === "true";
  });
}

function renderRoutingGroupsEditor() {
  const ed = state.routingEditor;
  const autoCard = $("auto-editor-card");
  const customCard = $("routing-editor-card");
  const isAutoEdit = Boolean(ed && ed.originalName === "auto");
  const card = isAutoEdit ? autoCard : customCard;

  // Only one editor is visible at a time.
  for (const other of [autoCard, customCard]) {
    if (!other || other === card) continue;
    other.classList.add("hidden");
    other.innerHTML = "";
  }

  if (!card) return;
  if (!ed) {
    card.classList.add("hidden");
    card.innerHTML = "";
    return;
  }
  if ($("routing-editor-form")) {
    syncRoutingEditorFromDom();
  }
  const isAuto = ed.originalName === "auto";
  const isNew = !ed.originalName;
  card.classList.remove("hidden");
  card.innerHTML = `
    <div class="card-header">
      <div>
        <h2>${isNew ? "➕ New Routing Group" : `✏️ Edit Routing Group: ${escapeHtml(ed.originalName)}`}</h2>
        <p class="muted small">Set the classifier prompt and ordered rules. Each rule maps to an ordered model list (fallbacks are tried in order).</p>
      </div>
    </div>
    <form id="routing-editor-form" class="stack">
      <div class="form-grid">
        <label class="field">
          <span>Group Name</span>
          <input id="routing-edit-name" type="text" value="${escapeHtml(ed.name)}" ${isAuto ? "readonly" : ""} placeholder="e.g. creative" />
        </label>
        <label class="field">
          <span>Description</span>
          <input id="routing-edit-description" type="text" value="${escapeHtml(ed.description)}" placeholder="What this group is for" />
        </label>
      </div>
      <label class="field">
        <span>Classifier Models (comma separated, tried in order)</span>
        <input id="routing-edit-classifier-models" type="text" list="known-models-datalist" value="${escapeHtml((ed.classifierModels || []).join(", "))}" placeholder="e.g. gemini-decision-1, gemini-3.5-flash-lite" />
        <span class="help">Models used by Gemini Decision to pick a rule number for this group. Leave empty to fall back to the global default model pool.</span>
      </label>
      <label class="field">
        <span>Classifier Prompt</span>
        <textarea id="routing-edit-prompt" class="routing-prompt" placeholder="Tell Gemini Decision how to pick a rule number (1-based in rules order). Leave empty to match rules by conditions only.">${escapeHtml(ed.prompt)}</textarea>
        <span class="help">Gemini Decision receives this prompt plus the user message and replies with a rule number. Leave empty to use condition matching only.</span>
      </label>
      <div class="stack">
        <strong class="small">Rules (order = classifier rule numbers)</strong>
        <div id="routing-rules-editor" class="stack">
          ${ed.rules.length === 0 ? `<span class="muted small">No rules yet. Add at least one rule with models.</span>` : ed.rules.map((rule, rIdx) => renderRuleEditor(rule, rIdx, ed.rules.length)).join("")}
        </div>
        <div>
          <button type="button" id="routing-add-rule-btn" class="btn btn-sm btn-secondary">+ Add Rule</button>
        </div>
      </div>
      <div class="form-actions">
        <button type="button" id="routing-editor-cancel-btn" class="btn btn-ghost">Cancel</button>
        <button type="submit" class="btn btn-primary">${isNew ? "Create Routing Group" : "Save Changes"}</button>
      </div>
    </form>
  `;

  $("routing-add-rule-btn").onclick = () => {
    syncRoutingEditorFromDom();
    state.routingEditor.rules.push(blankRoutingRule());
    renderRoutingGroupsEditor();
  };
  $("routing-editor-cancel-btn").onclick = () => {
    state.routingEditor = null;
    renderRoutingGroupsEditor();
  };

  card.querySelectorAll('[data-rule-action="up"], [data-rule-action="down"], [data-rule-action="remove"]').forEach((btn) => {
    btn.onclick = () => {
      syncRoutingEditorFromDom();
      const rules = state.routingEditor.rules;
      const idx = Number(btn.dataset.ruleIdx);
      const action = btn.dataset.ruleAction;
      if (action === "remove") rules.splice(idx, 1);
      else if (action === "up" && idx > 0) [rules[idx - 1], rules[idx]] = [rules[idx], rules[idx - 1]];
      else if (action === "down" && idx < rules.length - 1) [rules[idx + 1], rules[idx]] = [rules[idx], rules[idx + 1]];
      renderRoutingGroupsEditor();
    };
  });

  card.querySelectorAll('[data-rule-action="add-model"]').forEach((btn) => {
    btn.onclick = () => {
      const rIdx = Number(btn.dataset.ruleIdx);
      const input = card.querySelector(`.routing-model-input[data-rule-idx="${rIdx}"]`);
      const raw = input?.value || "";
      syncRoutingEditorFromDom();
      const rule = state.routingEditor.rules[rIdx];
      raw.split(",").map((s) => s.trim()).filter(Boolean).forEach((m) => {
        if (!rule.models.includes(m)) rule.models.push(m);
      });
      renderRoutingGroupsEditor();
    };
  });

  card.querySelectorAll(".routing-model-input").forEach((input) => {
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const btn = card.querySelector(`[data-rule-action="add-model"][data-rule-idx="${input.dataset.ruleIdx}"]`);
        btn?.click();
      }
    };
  });

  card.querySelectorAll("[data-model-action]").forEach((btn) => {
    btn.onclick = () => {
      syncRoutingEditorFromDom();
      const rIdx = Number(btn.dataset.ruleIdx);
      const mIdx = Number(btn.dataset.modelIdx);
      const models = state.routingEditor.rules[rIdx].models;
      const action = btn.dataset.modelAction;
      if (action === "remove") models.splice(mIdx, 1);
      else if (action === "up" && mIdx > 0) [models[mIdx - 1], models[mIdx]] = [models[mIdx], models[mIdx - 1]];
      else if (action === "down" && mIdx < models.length - 1) [models[mIdx + 1], models[mIdx]] = [models[mIdx], models[mIdx + 1]];
      renderRoutingGroupsEditor();
    };
  });

  $("routing-editor-form").onsubmit = async (e) => {
    e.preventDefault();
    syncRoutingEditorFromDom();
    const cur = state.routingEditor;
    const name = String(cur.name || "").trim();
    if (!name) {
      showToast("Group name is required.", "error");
      return;
    }
    for (let i = 0; i < cur.rules.length; i++) {
      const rule = cur.rules[i];
      if (!String(rule.name || "").trim()) {
        showToast(`Rule ${i + 1} needs a name.`, "error");
        return;
      }
      if (!rule.models || rule.models.length === 0) {
        showToast(`Rule ${i + 1} (${rule.name}) needs at least one model.`, "error");
        return;
      }
    }
    const rules = cur.rules.map((rule) => {
      const conditions = {};
      if (Array.isArray(rule.conditions?.keywords) && rule.conditions.keywords.length) conditions.keywords = rule.conditions.keywords;
      if (rule.conditions?.hasAttachments !== undefined) conditions.hasAttachments = Boolean(rule.conditions.hasAttachments);
      if (rule.conditions?.hasLive !== undefined) conditions.hasLive = Boolean(rule.conditions.hasLive);
      const payloadRule = {
        name: rule.name.trim(),
        description: String(rule.description || "").trim(),
        models: rule.models,
        thinkingEffort: rule.thinkingEffort || "auto",
        useSearch: Boolean(rule.useSearch),
        conditions,
      };
      if (rule.priority !== null && rule.priority !== undefined && !Number.isNaN(Number(rule.priority))) {
        payloadRule.priority = Math.trunc(Number(rule.priority));
      }
      return payloadRule;
    });
    const payload = {
      action: "upsert",
      name,
      originalName: cur.originalName || undefined,
      description: String(cur.description || "").trim(),
      classifierModels: cur.classifierModels || [],
      prompt: String(cur.prompt || "").trim(),
      rules,
    };
    try {
      await api("/api/routing/group", { method: "POST", body: JSON.stringify(payload) });
      state.routingEditor = null;
      showToast(cur.originalName ? "Routing group saved." : "Routing group created.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };
}

function updateGlobalRoutingVisibility() {
  const mode = $("global-routing-mode")?.value || "auto";
  $("global-routing-group-field")?.classList.toggle("hidden", mode !== "group");
  $("global-routing-model-field")?.classList.toggle("hidden", mode !== "model");
}

function renderGlobalRouting() {
  const gr = state.app?.globalRouting || { mode: "auto", target: null, thinking_effort: null };
  const groups = state.app?.routingGroups || {};
  const modeEl = $("global-routing-mode");
  if (!modeEl) return;
  modeEl.value = ["auto", "group", "model"].includes(gr.mode) ? gr.mode : "auto";
  const groupSel = $("global-routing-group");
  const names = Object.keys(groups);
  groupSel.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
  if (gr.mode === "group" && gr.target && names.includes(gr.target)) groupSel.value = gr.target;
  if (gr.mode === "model") $("global-routing-model").value = gr.target || "";
  $("global-routing-effort").value = gr.thinking_effort && gr.thinking_effort !== "auto" ? gr.thinking_effort : "";
  updateGlobalRoutingVisibility();
  const label = gr.mode === "model"
    ? `model: ${gr.target}`
    : gr.mode === "group"
      ? `group: ${gr.target}`
      : "Auto group";
  $("global-routing-status").textContent = `${label}${gr.thinking_effort ? ` • ${gr.thinking_effort}` : ""}`;
}

function renderChannelRouting() {
  const settings = state.app?.channelSettings || {};
  const groups = Object.keys(state.app?.routingGroups || {});
  const models = state.app?.availableModels || [];
  const targetList = $("routing-target-datalist");
  if (targetList) {
    targetList.innerHTML = [...new Set([...groups, ...models])]
      .map((v) => `<option value="${escapeHtml(v)}"></option>`).join("");
  }
  const listEl = $("channel-routing-list");
  if (!listEl) return;
  const entries = Object.entries(settings);
  if (entries.length === 0) {
    listEl.innerHTML = `<span class="muted small">No per-channel overrides. All channels use global routing.</span>`;
    return;
  }
  const describe = (s) => {
    const mode = s?.mode || "default";
    if (mode === "auto") return "auto routing group";
    if (mode === "group") return `routing group: ${s.target || "none"}`;
    if (mode === "model") return `model: ${s.target || "none"}`;
    return "default (global)";
  };
  listEl.innerHTML = entries.map(([channelId, s]) => `
    <div class="list-row">
      <div>
        <strong>${escapeHtml(resolveChannelLabel(channelId))}</strong>
        <span class="pill pill-muted">${escapeHtml(describe(s))}</span>
        ${s?.thinking_effort ? `<span class="pill pill-muted">effort: ${escapeHtml(s.thinking_effort)}</span>` : ""}
      </div>
      <div class="btn-group">
        <button type="button" class="btn btn-xs btn-secondary" data-edit-channel-routing="${escapeHtml(channelId)}">Edit</button>
        <button type="button" class="btn btn-xs btn-danger" data-reset-channel-routing="${escapeHtml(channelId)}">Reset to Default</button>
      </div>
    </div>
  `).join("");

  listEl.querySelectorAll("[data-edit-channel-routing]").forEach((btn) => {
    btn.onclick = () => {
      const channelId = btn.dataset.editChannelRouting;
      const s = settings[channelId] || { mode: "default", target: null, thinking_effort: null };
      $("channel-routing-id").value = channelId;
      $("channel-routing-mode").value = ["default", "auto", "group", "model"].includes(s.mode) ? s.mode : "default";
      $("channel-routing-target").value = s.target || "";
      $("channel-routing-effort").value = s.thinking_effort || "";
    };
  });

  listEl.querySelectorAll("[data-reset-channel-routing]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/routing/channel", {
          method: "POST",
          body: JSON.stringify({ channelId: btn.dataset.resetChannelRouting, action: "reset" }),
        });
        showToast("Channel routing reset to default (global) settings.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
}

const RESET_SCOPE_INFO = {
  channels: { label: "Channel overrides", desc: "Clear every per-channel routing/thinking override" },
  global_routing: { label: "Global routing", desc: "Reset global default model/group and effort to Auto" },
  routing_groups: { label: "Routing groups", desc: "Delete all custom groups and reset Auto to its default file" },
  models: { label: "Models & task categories", desc: "Reset available models list and task category defaults" },
  logging: { label: "Logging", desc: "Reset logging config to defaults" },
  config: { label: "Core config", desc: "Reset config.json and user_config.json to defaults" },
};

function renderResetPanel() {
  const grid = $("danger-reset-scopes-grid");
  if (!grid) return;
  const scopes = state.app?.resetScopes || Object.keys(RESET_SCOPE_INFO);
  grid.innerHTML = scopes.map((scope) => {
    const info = RESET_SCOPE_INFO[scope] || { label: scope, desc: "" };
    return `
      <label class="checkbox-field" title="${escapeHtml(info.desc)}">
        <input type="checkbox" data-reset-scope="${escapeHtml(scope)}" checked />
        <span>${escapeHtml(info.label)}</span>
      </label>
    `;
  }).join("");
}

function renderModels() {
  const { config, models, googleModels } = state.app;
  const gModels = googleModels?.models || [];
  $("google-models-count").textContent = `${gModels.length} model${gModels.length === 1 ? "" : "s"}`;
  $("google-models-count").className = gModels.length > 0 ? "pill pill-success" : "pill pill-muted";
  $("google-models-status").textContent = googleModels?.fetchedAt
    ? `Loaded ${gModels.length} model(s) from Google (${new Date(googleModels.fetchedAt).toLocaleString()}).`
    : "Fetch available models from Google Gemini API to populate Add dropdowns.";

  const errBox = $("google-models-error");
  if (googleModels?.error) {
    errBox.textContent = googleModels.error;
    errBox.classList.remove("hidden");
  } else {
    errBox.classList.add("hidden");
  }

  $("known-models-datalist").innerHTML = getAvailableModelEntries()
    .map((m) => `<option value="${escapeHtml(m.id)}"></option>`)
    .join("");

  const compare = config.model_compare || { enabled: false, models: [] };
  $("compare-enabled").checked = Boolean(compare.enabled);
  $("compare-add-picker").innerHTML = renderAddDropdownMarkup("compare", "compare", "+ Add Model to Comparison");

  const cmpEl = $("compare-models-list");
  cmpEl.innerHTML = (compare.models || []).length === 0
    ? `<span class="muted small">No comparison models added.</span>`
    : compare.models.map((m) => `
      <span class="chip">
        <code>${escapeHtml(m)}</code>
        <button type="button" data-remove-compare="${escapeHtml(m)}">✕</button>
      </span>
    `).join("");

  cmpEl.querySelectorAll("[data-remove-compare]").forEach((btn) => {
    btn.onclick = async () => {
      const next = (compare.models || []).filter((m) => m !== btn.dataset.removeCompare);
      await updateCompare({ models: next });
    };
  });

  // Task Categories
  const tasks = config.models || {};
  $("task-categories-list").innerHTML = Object.entries(tasks).map(([cat, list]) => `
    <div class="pool-box">
      <div class="pool-header">
        <strong>${escapeHtml(cat)}</strong>
        <button type="button" class="btn btn-xs btn-ghost" data-delete-cat="${escapeHtml(cat)}">Delete Category</button>
      </div>
      <div class="pool-items">
        ${(list || []).length === 0 ? `<span class="muted small">(empty)</span>` : list.map((item, idx) => `
          <div class="pool-item">
            <span>${idx + 1}. <code>${escapeHtml(item)}</code></span>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" data-task-move="${escapeHtml(cat)}" data-item="${escapeHtml(item)}" data-dir="up">↑</button>
              <button type="button" class="btn btn-xs btn-secondary" data-task-move="${escapeHtml(cat)}" data-item="${escapeHtml(item)}" data-dir="down">↓</button>
              <button type="button" class="btn btn-xs btn-danger" data-task-remove="${escapeHtml(cat)}" data-item="${escapeHtml(item)}">✕</button>
            </div>
          </div>
        `).join("")}
      </div>
      <div class="inline-form compact">
        ${renderAddDropdownMarkup("task", cat, "+ Add Series / Model")}
      </div>
    </div>
  `).join("");

  // Series Pools (legacy - may not exist after series removal)
  const seriesListEl = $("series-pools-list");
  if (seriesListEl) seriesListEl.innerHTML = Object.entries(models || {}).map(([series, list]) => `
    <div class="pool-box">
      <div class="pool-header">
        <strong>${escapeHtml(series)}</strong>
        <button type="button" class="btn btn-xs btn-ghost" data-delete-series="${escapeHtml(series)}">Delete Series</button>
      </div>
      <div class="pool-items">
        ${(list || []).length === 0 ? `<span class="muted small">(empty)</span>` : list.map((model, idx) => `
          <div class="pool-item">
            <span>${idx + 1}. <code>${escapeHtml(model)}</code></span>
            <div class="btn-group">
              <button type="button" class="btn btn-xs btn-secondary" data-series-move="${escapeHtml(series)}" data-model="${escapeHtml(model)}" data-dir="up">↑</button>
              <button type="button" class="btn btn-xs btn-secondary" data-series-move="${escapeHtml(series)}" data-model="${escapeHtml(model)}" data-dir="down">↓</button>
              <button type="button" class="btn btn-xs btn-danger" data-series-remove="${escapeHtml(series)}" data-model="${escapeHtml(model)}">✕</button>
            </div>
          </div>
        `).join("")}
      </div>
      <div class="inline-form compact">
        ${renderAddDropdownMarkup("series", series, "+ Add Model")}
      </div>
    </div>
  `).join("");

  bindModelActions();
  bindAddDropdowns();
  renderAvailableCatalog();
}

function bindModelActions() {
  document.querySelectorAll("[data-task-remove]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/task", { action: "remove_item", category: btn.dataset.taskRemove, item: btn.dataset.item });
  });
  document.querySelectorAll("[data-task-move]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/task", { action: "move_item", category: btn.dataset.taskMove, item: btn.dataset.item, direction: btn.dataset.dir });
  });
  document.querySelectorAll("[data-delete-cat]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/task", { action: "delete", category: btn.dataset.deleteCat });
  });

  document.querySelectorAll("[data-series-remove]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/series", { action: "remove_model", series: btn.dataset.seriesRemove, model: btn.dataset.model });
  });
  document.querySelectorAll("[data-series-move]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/series", { action: "move_model", series: btn.dataset.seriesMove, model: btn.dataset.model, direction: btn.dataset.dir });
  });
  document.querySelectorAll("[data-delete-series]").forEach((btn) => {
    btn.onclick = () => postModelAction("/api/models/series", { action: "delete", series: btn.dataset.deleteSeries });
  });
}

function renderKeys() {
  const keys = state.app?.keys || { hardcoded: [], donated: [] };

  const hcEl = $("hardcoded-keys-list");
  if ((keys.hardcoded || []).length === 0) {
    hcEl.innerHTML = `<span class="muted small">No hardcoded keys configured.</span>`;
  } else {
    hcEl.innerHTML = keys.hardcoded.map((k, idx) => `
      <div class="list-row">
        <div>
          <div>
            <strong>${escapeHtml(k.label || `Key #${idx + 1}`)}</strong>
            <span class="pill ${k.isEnv ? "pill-success" : "pill-muted"}">${k.isEnv ? ".env Primary" : "Hardcoded"}</span>
          </div>
          <div class="muted small"><code>${escapeHtml(k.maskedKey)}</code>${k.addedAt ? ` • Added ${escapeHtml(new Date(k.addedAt).toLocaleString())}` : ""}</div>
        </div>
        <button type="button" class="btn btn-xs btn-danger" data-remove-hardcoded="${escapeHtml(k.id)}">Remove</button>
      </div>
    `).join("");

    hcEl.querySelectorAll("[data-remove-hardcoded]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api("/api/keys/hardcoded/remove", {
            method: "POST",
            body: JSON.stringify({ id: btn.dataset.removeHardcoded }),
          });
          showToast("Hardcoded key removed.", "success");
          await loadState();
        } catch (err) {
          showToast(err.message, "error");
        }
      };
    });
  }

  const dnEl = $("donated-keys-list");
  if ((keys.donated || []).length === 0) {
    dnEl.innerHTML = `<span class="muted small">No donated keys stored.</span>`;
  } else {
    dnEl.innerHTML = keys.donated.map((k) => `
      <div class="list-row">
        <div>
          <div>
            <strong>${escapeHtml(k.username || k.userId)}</strong>
            <span class="pill pill-muted">ID: ${escapeHtml(k.userId)}</span>
          </div>
          <div class="muted small"><code>${escapeHtml(k.maskedKey)}</code>${k.addedAt ? ` • Added ${escapeHtml(new Date(k.addedAt).toLocaleString())}` : ""}</div>
        </div>
        <button type="button" class="btn btn-xs btn-danger" data-remove-donated="${escapeHtml(k.userId)}">Remove</button>
      </div>
    `).join("");

    dnEl.querySelectorAll("[data-remove-donated]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await api("/api/keys/donated/remove", {
            method: "POST",
            body: JSON.stringify({ userId: btn.dataset.removeDonated }),
          });
          showToast("Donated key removed.", "success");
          await loadState();
        } catch (err) {
          showToast(err.message, "error");
        }
      };
    });
  }
}

async function fetchGoogleModelsFromServer({ silent = false } = {}) {
  const btn = $("fetch-google-models-btn");
  const toggleBtn = $("toggle-google-models-btn");
  const content = $("google-models-content");
  if (btn) btn.disabled = true;
  try {
    const res = await api("/api/models/google/fetch", { method: "POST", body: JSON.stringify({}) });
    if (state.app) {
      state.app.googleModels = res.googleModels;
      renderModels();
      renderRoutingGroups();
    }
    if (!silent) {
      const count = res.googleModels?.models?.length || 0;
      showToast("Fetched " + count + " model(s) from Google.", "success");
    }
    if (content) content.classList.remove("hidden");
    if (toggleBtn) toggleBtn.textContent = "Collapse";
  } catch (err) {
    if (err.data?.googleModels && state.app) {
      state.app.googleModels = err.data.googleModels;
      renderModels();
    }
    if (!silent) showToast(err.message, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function toggleGoogleModelsPanel() {
  const content = $("google-models-content");
  const toggleBtn = $("toggle-google-models-btn");
  if (!content || !toggleBtn) return;
  if (content.classList.contains("hidden")) {
    content.classList.remove("hidden");
    toggleBtn.textContent = "Collapse";
  } else {
    content.classList.add("hidden");
    toggleBtn.textContent = "Expand";
  }
}

async function postModelAction(endpoint, payload) {
  try {
    await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
    showToast("Models updated.", "success");
    await loadState();
  } catch (err) {
    showToast(err.message, "error");
  }
}

async function updateCompare(patch) {
  try {
    await api("/api/models/compare", { method: "PUT", body: JSON.stringify(patch) });
    showToast("Model comparison updated.", "success");
    await loadState();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderLogging() {
  const { master, config, levels, categories, presets } = state.app.logging;
  $("log-master").checked = Boolean(master);
  $("log-console").checked = Boolean(config.console);
  $("log-file").checked = Boolean(config.file);
  $("log-max-mb").value = config.max_file_size_mb ?? 10;
  $("log-raw-chars").value = config.raw_max_chars ?? 0;

  $("log-presets-bar").innerHTML = presets.map((p) => `
    <button type="button" class="btn btn-sm btn-secondary" data-preset="${escapeHtml(p.name)}" title="${escapeHtml(p.description)}">
      Preset: ${escapeHtml(p.name)}
    </button>
  `).join("");
  $("log-presets-bar").querySelectorAll("[data-preset]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/logging", { method: "PUT", body: JSON.stringify({ preset: btn.dataset.preset }) });
        showToast(`Applied logging preset "${btn.dataset.preset}".`, "success");
        await loadState();
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  });

  $("log-levels-grid").innerHTML = levels.map((lvl) => `
    <label class="checkbox-field">
      <input type="checkbox" data-log-level="${escapeHtml(lvl)}" ${config.levels?.[lvl] ? "checked" : ""} />
      <span>${escapeHtml(lvl)}</span>
    </label>
  `).join("");

  $("log-categories-grid").innerHTML = categories.map((cat) => `
    <label class="checkbox-field">
      <input type="checkbox" data-log-cat="${escapeHtml(cat)}" ${config.categories?.[cat] ? "checked" : ""} />
      <span>${escapeHtml(cat)}</span>
    </label>
  `).join("");

  const catFilter = $("log-filter-category");
  const prevCat = catFilter.value;
  catFilter.innerHTML = `<option value="all">All Categories</option>` +
    categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
  if (categories.includes(prevCat)) catFilter.value = prevCat;
}

async function loadLogs() {
  try {
    const lines = $("log-filter-lines").value;
    const level = $("log-filter-level").value;
    const category = $("log-filter-category").value;
    const data = await api(`/api/logs?lines=${encodeURIComponent(lines)}&level=${encodeURIComponent(level)}&category=${encodeURIComponent(category)}`);
    $("log-file-meta").textContent = `${data.logFile} • Showing ${data.lines.length} of ${data.totalMatched} matched line(s)`;
    $("log-viewer").textContent = data.lines.length > 0 ? data.lines.join("\n") : "(no matching log lines)";
  } catch (err) {
    $("log-viewer").textContent = `Failed to load logs: ${err.message}`;
  }
}

function renderSchedule() {
  const tasks = state.app.scheduledTasks || [];
  const listEl = $("schedule-list");
  if (tasks.length === 0) {
    listEl.innerHTML = `<span class="muted small">No scheduled tasks configured.</span>`;
    return;
  }
  listEl.innerHTML = tasks.map((t) => {
    const timing = t.type === "daily"
      ? `Daily at ${String(t.fixed_hour).padStart(2, "0")}:${String(t.fixed_minute ?? 0).padStart(2, "0")} UTC`
      : `Random every ${t.interval_min}–${t.interval_max} min`;
    return `
      <div class="list-row">
        <div>
          <div>
            <code>${escapeHtml(t.id)}</code>
            <span class="pill ${t.enabled ? "pill-success" : "pill-muted"}">${t.enabled ? "Enabled" : "Paused"}</span>
            <strong>${escapeHtml(resolveChannelLabel(t.channel_id))}</strong>
          </div>
          <div class="muted small">${escapeHtml(timing)} — ${escapeHtml(t.prompt)}</div>
        </div>
        <div class="btn-group">
          <button type="button" class="btn btn-sm btn-secondary" data-sched-toggle="${escapeHtml(t.id)}">${t.enabled ? "Pause" : "Enable"}</button>
          <button type="button" class="btn btn-sm btn-danger" data-sched-remove="${escapeHtml(t.id)}">Remove</button>
        </div>
      </div>
    `;
  }).join("");

  listEl.querySelectorAll("[data-sched-toggle]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/schedule", { method: "POST", body: JSON.stringify({ action: "toggle", id: btn.dataset.schedToggle }) });
        showToast("Task updated.", "success");
        await loadState();
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  });
  listEl.querySelectorAll("[data-sched-remove]").forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api("/api/schedule", { method: "POST", body: JSON.stringify({ action: "remove", id: btn.dataset.schedRemove }) });
        showToast("Task removed.", "success");
        await loadState();
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  });
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveGuildLabel(guildId) {
  const g = state.app?.bot?.guilds?.find((x) => x.id === guildId);
  return g ? `${g.name} (${guildId})` : guildId;
}

function populateMemoryGuildSelect() {
  const sel = $("memory-add-guild-select");
  const inp = $("memory-add-guild-input");
  if (!sel || !inp) return;
  const guilds = state.app?.bot?.guilds || [];
  if (guilds.length === 0) {
    sel.classList.add("hidden");
    return;
  }
  sel.classList.remove("hidden");
  sel.innerHTML = `<option value="">Pick a server (or type ID)...</option>` +
    guilds.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)} (${escapeHtml(g.id)})</option>`).join("");
  sel.onchange = () => { if (sel.value) inp.value = sel.value; };
}

async function loadMemories() {
  try {
    state.memories = await api("/api/memories");
    renderMemories();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function renderMemoryCard(item, { scope, guildId = null, channelId = null, isTemp = false }) {
  const key = isTemp ? `temp:${channelId}` : `${scope}:${guildId || "global"}:${item.id}`;
  const isEditing = state.editingMemoryKey === key;
  const textVal = isTemp ? item.summary : item.text;
  const timeStr = item.updatedAt
    ? new Date(item.updatedAt).toLocaleString()
    : (item.createdAt ? new Date(item.createdAt).toLocaleString() : "");

  const headerLeft = isTemp
    ? `<strong>#${escapeHtml(item.channelName || channelId)}</strong> ${item.isPrivate ? `<span class="pill pill-warn">private</span>` : ""} <span class="pill pill-muted">${escapeHtml(item.ageLabel || "")}</span> ${item.guildId ? `<span class="muted small">${escapeHtml(resolveGuildLabel(item.guildId))}</span>` : ""}`
    : `<code>${escapeHtml(item.id || "N/A")}</code> <span class="muted small">${escapeHtml(timeStr)}</span>`;

  if (isEditing) {
    return `
      <div class="memory-item" data-mem-key="${escapeHtml(key)}">
        <div class="memory-item-head">${headerLeft}</div>
        <textarea class="memory-edit-area" data-mem-textarea="${escapeHtml(key)}">${escapeHtml(textVal)}</textarea>
        <div class="btn-group">
          <button type="button" class="btn btn-xs btn-primary" data-mem-save="${escapeHtml(key)}" data-mem-scope="${escapeHtml(scope)}" data-mem-id="${escapeHtml(item.id || "")}" data-mem-guild="${escapeHtml(guildId || "")}" data-mem-channel="${escapeHtml(channelId || "")}">Save</button>
          <button type="button" class="btn btn-xs btn-ghost" data-mem-cancel="1">Cancel</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="memory-item">
      <div class="memory-item-head">
        <div class="routing-group-meta">${headerLeft}</div>
        <div class="btn-group">
          <button type="button" class="btn btn-xs btn-secondary" data-mem-edit="${escapeHtml(key)}">Edit</button>
          <button type="button" class="btn btn-xs btn-danger" data-mem-delete="${escapeHtml(scope)}" data-mem-id="${escapeHtml(item.id || "")}" data-mem-guild="${escapeHtml(guildId || "")}" data-mem-channel="${escapeHtml(channelId || "")}">Delete</button>
        </div>
      </div>
      <div class="memory-item-text">${escapeHtml(textVal)}</div>
    </div>
  `;
}

function renderMemories() {
  populateMemoryGuildSelect();
  const data = state.memories || { permanent: { universal: [], servers: {} }, temp: [] };
  const universal = data.permanent?.universal || [];
  const servers = data.permanent?.servers || {};
  const temp = data.temp || [];
  const serverTotal = Object.values(servers).reduce((sum, arr) => sum + (arr?.length || 0), 0);

  const statsEl = $("memories-stats");
  if (statsEl) {
    statsEl.innerHTML = [
      { title: "Universal Memories", value: universal.length, sub: "Active across all servers" },
      { title: "Server Memories", value: serverTotal, sub: `${Object.keys(servers).length} server(s)` },
      { title: "Temporary Memories", value: temp.length, sub: "Active channel summaries" },
    ].map((c) => `
      <div class="stat-card">
        <div class="stat-title">${escapeHtml(c.title)}</div>
        <div class="stat-value">${escapeHtml(c.value)}</div>
        <div class="stat-sub">${escapeHtml(c.sub)}</div>
      </div>
    `).join("");
  }

  const query = ($("memories-search")?.value || "").trim().toLowerCase();
  const matchQuery = (txt) => !query || String(txt || "").toLowerCase().includes(query);

  const uFiltered = universal.filter((m) => matchQuery(m.text) || matchQuery(m.id));
  $("memories-universal-list").innerHTML = uFiltered.length === 0
    ? `<span class="muted small">${universal.length === 0 ? "No universal memories saved." : "No memories match your filter."}</span>`
    : uFiltered.map((m) => renderMemoryCard(m, { scope: "universal" })).join("");

  const serverEntries = Object.entries(servers);
  const sBlocks = [];
  for (const [guildId, list] of serverEntries) {
    const filtered = (list || []).filter((m) => matchQuery(m.text) || matchQuery(m.id) || matchQuery(guildId));
    if (query && filtered.length === 0) continue;
    sBlocks.push(`
      <div class="pool-box">
        <div class="pool-header">
          <div>
            <strong>${escapeHtml(resolveGuildLabel(guildId))}</strong>
            <span class="pill pill-muted">${list.length}</span>
          </div>
          <button type="button" class="btn btn-xs btn-danger" data-mem-clear-guild="${escapeHtml(guildId)}">Clear Server</button>
        </div>
        <div class="stack">
          ${filtered.map((m) => renderMemoryCard(m, { scope: "server", guildId })).join("")}
        </div>
      </div>
    `);
  }
  $("memories-servers-list").innerHTML = sBlocks.length === 0
    ? `<span class="muted small">${serverEntries.length === 0 ? "No server-specific memories saved." : "No server memories match your filter."}</span>`
    : sBlocks.join("");

  const tFiltered = temp.filter((t) => matchQuery(t.summary) || matchQuery(t.channelName) || matchQuery(t.channelId));
  $("memories-temp-list").innerHTML = tFiltered.length === 0
    ? `<span class="muted small">${temp.length === 0 ? "No active temporary memories." : "No temporary memories match your filter."}</span>`
    : tFiltered.map((t) => renderMemoryCard(t, { scope: "temp", channelId: t.channelId, isTemp: true })).join("");

  // Wire buttons inside memory lists
  document.querySelectorAll("[data-mem-edit]").forEach((btn) => {
    btn.onclick = () => {
      state.editingMemoryKey = btn.dataset.memEdit;
      renderMemories();
    };
  });
  document.querySelectorAll("[data-mem-cancel]").forEach((btn) => {
    btn.onclick = () => {
      state.editingMemoryKey = null;
      renderMemories();
    };
  });
  document.querySelectorAll("[data-mem-save]").forEach((btn) => {
    btn.onclick = async () => {
      const key = btn.dataset.memSave;
      const scope = btn.dataset.memScope;
      const ta = document.querySelector(`[data-mem-textarea="${CSS.escape(key)}"]`);
      const text = (ta?.value || "").trim();
      if (!text) { showToast("Text cannot be empty.", "error"); return; }
      try {
        const payload = scope === "temp"
          ? { action: "temp_edit", channelId: btn.dataset.memChannel, summary: text }
          : { action: "edit", scope, id: btn.dataset.memId, guildId: btn.dataset.memGuild || null, text };
        state.memories = await api("/api/memories", { method: "POST", body: JSON.stringify(payload) });
        state.editingMemoryKey = null;
        showToast("Memory updated.", "success");
        renderMemories();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
  document.querySelectorAll("[data-mem-delete]").forEach((btn) => {
    btn.onclick = async () => {
      const scope = btn.dataset.memDelete;
      const label = scope === "temp" ? "this temporary memory" : `memory ${btn.dataset.memId}`;
      if (!window.confirm(`Delete ${label}?`)) return;
      try {
        const payload = scope === "temp"
          ? { action: "temp_delete", channelId: btn.dataset.memChannel }
          : { action: "delete", scope, id: btn.dataset.memId, guildId: btn.dataset.memGuild || null };
        state.memories = await api("/api/memories", { method: "POST", body: JSON.stringify(payload) });
        showToast("Memory deleted.", "success");
        renderMemories();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
  document.querySelectorAll("[data-mem-clear-guild]").forEach((btn) => {
    btn.onclick = async () => {
      const guildId = btn.dataset.memClearGuild;
      if (!window.confirm(`Clear ALL permanent memories for ${resolveGuildLabel(guildId)}?`)) return;
      try {
        state.memories = await api("/api/memories", {
          method: "POST",
          body: JSON.stringify({ action: "clear", scope: "server", guildId }),
        });
        showToast("Server memories cleared.", "success");
        renderMemories();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
}

async function loadArtifacts(bucket = state.activeArtifactBucket) {
  try {
    state.activeArtifactBucket = bucket;
    state.artifacts = await api(`/api/artifacts?bucket=${encodeURIComponent(bucket)}`);
    renderArtifacts();
  } catch (err) {
    showToast(err.message, "error");
  }
}

function artifactFileUrl(bucket, name, download = false) {
  return `/api/artifacts/file?bucket=${encodeURIComponent(bucket)}&name=${encodeURIComponent(name)}${download ? "&download=1" : ""}`;
}

async function openArtifactPreview(item) {
  const modal = $("artifact-preview-modal");
  if (!modal) return;
  const url = artifactFileUrl(item.bucket, item.name);
  const dlUrl = artifactFileUrl(item.bucket, item.name, true);
  $("preview-title").textContent = item.name;
  $("preview-meta").textContent = `${item.mimeType} • ${formatBytes(item.sizeBytes)} • ${new Date(item.updatedAt).toLocaleString()}${item.originalFilename ? ` • orig: ${item.originalFilename}` : ""}`;
  $("preview-download-link").href = dlUrl;
  $("preview-download-link").setAttribute("download", item.name);

  const body = $("preview-body");
  if (item.kind === "image") {
    body.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(item.name)}" />`;
  } else if (item.kind === "video") {
    body.innerHTML = `<video src="${escapeHtml(url)}" controls autoplay muted></video>`;
  } else if (item.kind === "audio") {
    body.innerHTML = `<audio src="${escapeHtml(url)}" controls></audio>`;
  } else if (item.kind === "text") {
    body.innerHTML = `<pre class="preview-text">Loading...</pre>`;
    try {
      const resp = await fetch(url);
      const txt = await resp.text();
      body.innerHTML = `<pre class="preview-text">${escapeHtml(txt.slice(0, 50000))}</pre>`;
    } catch (err) {
      body.innerHTML = `<pre class="preview-text">Failed to load file: ${escapeHtml(err.message)}</pre>`;
    }
  } else {
    body.innerHTML = `<div class="muted">No inline preview available for this file type. Use Download below.</div>`;
  }
  modal.classList.remove("hidden");
}

function closeArtifactPreview() {
  const modal = $("artifact-preview-modal");
  if (!modal) return;
  modal.classList.add("hidden");
  $("preview-body").innerHTML = "";
}

function renderArtifacts() {
  const data = state.artifacts;
  if (!data) return;
  const summary = data.summary || [];
  const bucket = data.bucket || { key: state.activeArtifactBucket, label: "Artifacts", pathLabel: "", description: "", allowUpload: false };
  const items = data.items || [];

  $("artifacts-buckets-bar").innerHTML = summary.map((b) => `
    <button type="button" class="bucket-card ${b.key === bucket.key ? "active" : ""}" data-artifact-bucket="${escapeHtml(b.key)}">
      <div class="bucket-label">${escapeHtml(b.label)}</div>
      <div class="bucket-meta">${b.count} file${b.count === 1 ? "" : "s"} • ${escapeHtml(formatBytes(b.totalBytes))}</div>
    </button>
  `).join("");
  document.querySelectorAll("[data-artifact-bucket]").forEach((btn) => {
    btn.onclick = () => loadArtifacts(btn.dataset.artifactBucket);
  });

  $("artifacts-upload-card").classList.toggle("hidden", !bucket.allowUpload);
  $("artifacts-bucket-title").textContent = `${bucket.label} (${items.length})`;
  $("artifacts-bucket-desc").textContent = `${bucket.pathLabel} — ${bucket.description} • ${formatBytes(data.totalBytes || 0)}`;

  const query = ($("artifacts-search")?.value || "").trim().toLowerCase();
  const filtered = items.filter((item) =>
    !query ||
    item.name.toLowerCase().includes(query) ||
    (item.originalFilename || "").toLowerCase().includes(query) ||
    (item.source || "").toLowerCase().includes(query)
  );

  const grid = $("artifacts-grid");
  if (filtered.length === 0) {
    grid.innerHTML = `<div class="muted small">${items.length === 0 ? "This bucket is empty." : "No files match your filter."}</div>`;
    return;
  }

  grid.innerHTML = filtered.map((item) => {
    const url = artifactFileUrl(item.bucket, item.name);
    const dlUrl = artifactFileUrl(item.bucket, item.name, true);
    let thumb;
    if (item.kind === "image") {
      thumb = `<img src="${escapeHtml(url)}" alt="${escapeHtml(item.name)}" loading="lazy" />`;
    } else if (item.kind === "video") {
      thumb = `<video src="${escapeHtml(url)}" muted preload="metadata"></video>`;
    } else if (item.kind === "audio") {
      thumb = `<span class="artifact-thumb-icon">🎵</span>`;
    } else if (item.kind === "text") {
      thumb = `<span class="artifact-thumb-icon">📄</span>`;
    } else {
      thumb = `<span class="artifact-thumb-icon">📦</span>`;
    }

    return `
      <div class="artifact-card">
        <div class="artifact-thumb" data-art-preview="${escapeHtml(item.name)}" title="Click to preview">${thumb}</div>
        <div class="artifact-info">
          <div class="artifact-name">${escapeHtml(item.name)}</div>
          <div class="artifact-meta">
            <span>${escapeHtml(formatBytes(item.sizeBytes))}</span>
            <span>• ${escapeHtml(new Date(item.updatedAt).toLocaleDateString())}</span>
            ${item.source ? `<span class="pill pill-muted">${escapeHtml(item.source)}</span>` : ""}
          </div>
          ${item.originalFilename && item.originalFilename !== item.name ? `<div class="muted small">from: ${escapeHtml(item.originalFilename)}</div>` : ""}
          <div class="artifact-actions">
            <button type="button" class="btn btn-xs btn-secondary" data-art-preview="${escapeHtml(item.name)}">View</button>
            ${item.canRename ? `<button type="button" class="btn btn-xs btn-secondary" data-art-rename="${escapeHtml(item.name)}">Rename</button>` : ""}
            ${item.canPromote ? `<button type="button" class="btn btn-xs btn-primary" data-art-promote="${escapeHtml(item.name)}">Save to Library</button>` : ""}
            <a class="btn btn-xs btn-ghost" href="${escapeHtml(dlUrl)}" download="${escapeHtml(item.name)}">↓</a>
            <button type="button" class="btn btn-xs btn-danger" data-art-delete="${escapeHtml(item.name)}">Delete</button>
          </div>
        </div>
      </div>
    `;
  }).join("");

  const itemByName = new Map(items.map((it) => [it.name, it]));
  grid.querySelectorAll("[data-art-preview]").forEach((el) => {
    el.onclick = () => {
      const it = itemByName.get(el.dataset.artPreview);
      if (it) openArtifactPreview(it);
    };
  });
  grid.querySelectorAll("[data-art-rename]").forEach((btn) => {
    btn.onclick = async () => {
      const oldName = btn.dataset.artRename;
      const dot = oldName.lastIndexOf(".");
      const currentBase = dot > 0 ? oldName.slice(0, dot) : oldName;
      const nextBase = window.prompt(`Rename "${oldName}" to (extension preserved):`, currentBase);
      if (!nextBase || nextBase.trim() === currentBase) return;
      try {
        const res = await api("/api/artifacts/action", {
          method: "POST",
          body: JSON.stringify({ action: "rename", bucket: bucket.key, name: oldName, newName: nextBase.trim() }),
        });
        state.artifacts = res;
        showToast(`Renamed to ${res.filename}`, "success");
        renderArtifacts();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
  grid.querySelectorAll("[data-art-promote]").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.artPromote;
      const dot = name.lastIndexOf(".");
      const suggested = dot > 0 ? name.slice(0, dot) : name;
      const customName = window.prompt(`Save a copy of "${name}" to Saved Images library as:`, suggested);
      if (customName === null) return;
      try {
        const res = await api("/api/artifacts/action", {
          method: "POST",
          body: JSON.stringify({ action: "promote", bucket: bucket.key, name, customName: customName.trim() || suggested }),
        });
        state.artifacts = res;
        showToast(`Saved to library as ${res.filename}`, "success");
        renderArtifacts();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
  grid.querySelectorAll("[data-art-delete]").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.artDelete;
      if (!window.confirm(`Delete "${name}" from ${bucket.label}? This cannot be undone.`)) return;
      try {
        const res = await api("/api/artifacts/action", {
          method: "POST",
          body: JSON.stringify({ action: "delete", bucket: bucket.key, name }),
        });
        state.artifacts = res;
        showToast(`Deleted ${name}`, "success");
        renderArtifacts();
      } catch (err) { showToast(err.message, "error"); }
    };
  });
}

function renderRawJson() {
  $("raw-json-editor").value = JSON.stringify(state.app.config, null, 2);
  $("raw-errors").classList.add("hidden");
}

function renderAll() {
  renderTopbar();
  renderOverview();
  renderSections();
  renderThinking();
  renderModels();
  renderRoutingGroups();
  renderAutoGroup();
  renderRoutingGroupsEditor();
  renderGlobalRouting();
  renderChannelRouting();
  renderResetPanel();
  renderKeys();
  renderLogging();
  renderSchedule();
  renderRawJson();
}

async function loadState() {
  state.app = await api("/api/state");
  renderAll();
  if (
    !state.autoFetchedGoogle &&
    (state.app.googleModels?.models?.length || 0) === 0 &&
    !state.app.googleModels?.error
  ) {
    state.autoFetchedGoogle = true;
    fetchGoogleModelsFromServer({ silent: true });
  }
}

function wireEvents() {
  // Tabs
  $("nav-tabs").querySelectorAll(".tab").forEach((tab) => {
    tab.onclick = () => {
      $("nav-tabs").querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
      $(`tab-${tab.dataset.tab}`).classList.remove("hidden");
      state.activeTab = tab.dataset.tab;
      if (tab.dataset.tab === "logging") loadLogs();
      if (tab.dataset.tab === "memories") loadMemories();
      if (tab.dataset.tab === "artifacts") loadArtifacts(state.activeArtifactBucket);
    };
  });

  // Auth
  $("login-form").onsubmit = async (e) => {
    e.preventDefault();
    $("login-error").classList.add("hidden");
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password: $("login-password").value }),
      });
      $("login-password").value = "";
      showDashboard();
      await loadState();
    } catch (err) {
      $("login-error").textContent = err.message;
      $("login-error").classList.remove("hidden");
    }
  };

  $("logout-btn").onclick = async () => {
    await api("/api/auth/logout", { method: "POST" });
    const status = await api("/api/auth/status");
    showLogin(status);
  };

  $("refresh-all-btn").onclick = async () => {
    await loadState();
    if (state.activeTab === "memories") await loadMemories();
    if (state.activeTab === "artifacts") await loadArtifacts(state.activeArtifactBucket);
    if (state.activeTab === "logging") await loadLogs();
    showToast("Refreshed.", "success");
  };

  $("pause-toggle-btn").onclick = async () => {
    try {
      const res = await api("/api/bot/pause", { method: "POST", body: JSON.stringify({}) });
      showToast(res.paused ? "AI paused globally." : "AI resumed.", "info");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Disable channel
  $("disable-channel-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/channels/disable", {
        method: "POST",
        body: JSON.stringify({ channelId: $("disable-channel-input").value }),
      });
      $("disable-channel-input").value = "";
      showToast("Channel disabled.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Confirm modal
  $("confirm-cancel-btn").onclick = () => {
    state.pendingConfirm = null;
    $("confirm-modal").classList.add("hidden");
  };
  $("confirm-save-btn").onclick = async () => {
    if (!state.pendingConfirm) return;
    try {
      const res = await api("/api/config/section", {
        method: "PUT",
        body: JSON.stringify(state.pendingConfirm),
      });
      state.pendingConfirm = null;
      $("confirm-modal").classList.add("hidden");
      state.app = res.state;
      renderAll();
      showToast("Configuration saved.", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Thinking
  $("thinking-global-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/thinking", {
        method: "PUT",
        body: JSON.stringify({
          mode: $("thinking-mode").value,
          global: $("thinking-global").value,
          show_thinking: $("thinking-show").value,
          thinking_window: $("thinking-window").checked,
        }),
      });
      showToast("Thinking settings saved.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };
  $("thinking-local-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/thinking", {
        method: "PUT",
        body: JSON.stringify({
          setLocal: {
            model: $("thinking-local-model").value,
            effort: $("thinking-local-effort").value,
          },
        }),
      });
      $("thinking-local-model").value = "";
      showToast("Local model override saved.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Models & Compare
  document.addEventListener("click", () => closeAllAddDropdowns());
  $("fetch-google-models-btn").onclick = () => fetchGoogleModelsFromServer({ silent: false });
  if ($("toggle-google-models-btn")) {
    $("toggle-google-models-btn").onclick = toggleGoogleModelsPanel;
  }
  $("compare-enabled").onchange = () => updateCompare({ enabled: $("compare-enabled").checked });
  $("create-category-form").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("new-category-name").value.trim();
    if (!name) return;
    $("new-category-name").value = "";
    await postModelAction("/api/models/task", { action: "create", category: name });
  };
  $("create-series-form") && ($("create-series-form").onsubmit = async (e) => {
    e.preventDefault();
    const name = $("new-series-name").value.trim();
    if (!name) return;
    $("new-series-name").value = "";
    await postModelAction("/api/models/series", { action: "create", series: name });
  });

  // Routing groups
  if ($("new-routing-group-btn")) {
    $("new-routing-group-btn").onclick = () => {
      state.routingEditor = cloneGroupForEditor(null, null, true);
      renderRoutingGroupsEditor();
      $("routing-editor-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
  if ($("routing-probe-btn")) {
    $("routing-probe-btn").onclick = async () => {
      try {
        const res = await api("/api/routing/probe", { method: "POST", body: JSON.stringify({}) });
        if (state.app) { state.app.routingRateLimits = res.rateLimits || state.app.routingRateLimits; renderRoutingGroups(); }
        showToast(res.probed ? "Rate-limit check complete." : (res.reason || "Probe unavailable."), res.probed ? "success" : "info");
      } catch (err) { showToast(err.message, "error"); }
    };
  }

  // Global routing
  if ($("global-routing-mode")) {
    $("global-routing-mode").onchange = updateGlobalRoutingVisibility;
  }
  if ($("global-routing-form")) {
    $("global-routing-form").onsubmit = async (e) => {
      e.preventDefault();
      const mode = $("global-routing-mode").value;
      const target = mode === "group"
        ? $("global-routing-group").value
        : (mode === "model" ? $("global-routing-model").value.trim() : null);
      const effVal = $("global-routing-effort").value;
      try {
        await api("/api/routing/global", {
          method: "POST",
          body: JSON.stringify({ mode, target, thinking_effort: effVal === "" ? null : effVal }),
        });
        showToast("Global routing saved.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  }
  if ($("global-routing-reset-btn")) {
    $("global-routing-reset-btn").onclick = async () => {
      try {
        await api("/api/routing/global", { method: "POST", body: JSON.stringify({ action: "reset" }) });
        showToast("Global routing reset to Auto.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  }

  // Per-channel routing overrides
  if ($("channel-routing-form")) {
    $("channel-routing-form").onsubmit = async (e) => {
      e.preventDefault();
      const channelId = $("channel-routing-id").value.trim();
      const mode = $("channel-routing-mode").value;
      const targetRaw = $("channel-routing-target").value.trim();
      const target = (mode === "auto" || mode === "default") ? null : (targetRaw || null);
      const effVal = $("channel-routing-effort").value;
      if (!channelId) { showToast("Channel ID is required.", "error"); return; }
      try {
        await api("/api/routing/channel", {
          method: "POST",
          body: JSON.stringify({ channelId, mode, target, thinking_effort: effVal === "" ? null : effVal }),
        });
        showToast("Channel routing saved.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  }

  // Sidebar collapse/expand
  if ($("sidebar-toggle")) {
    $("sidebar-toggle").onclick = () => {
      $("sidebar")?.classList.toggle("collapsed");
    };
  }

  // Danger Zone reset panel
  if ($("danger-reset-btn")) {
    $("danger-reset-btn").onclick = async () => {
      const scopes = [...document.querySelectorAll("[data-reset-scope]")]
        .filter((cb) => cb.checked)
        .map((cb) => cb.dataset.resetScope);
      if (scopes.length === 0) { showToast("Select at least one setting group to reset.", "error"); return; }
      const labels = scopes.map((s) => RESET_SCOPE_INFO[s]?.label || s).join(", ");
      if (!window.confirm(`Reset these settings to defaults?\n${labels}\n\nThis cannot be undone.`)) return;
      try {
        await api("/api/settings/reset", { method: "POST", body: JSON.stringify({ scopes }) });
        showToast("Selected settings reset to defaults.", "success");
        await loadState();
      } catch (err) { showToast(err.message, "error"); }
    };
  }

  // Model availability testing
  if ($("model-test-btn")) {
    $("model-test-btn").onclick = async () => {
      const btn = $("model-test-btn");
      const modelInput = $("model-test-input");
      const model = modelInput?.value?.trim();
      if (!model) { showToast("Enter a model ID to test.", "error"); return; }
      btn.disabled = true;
      btn.textContent = "Testing...";
      try {
        const res = await api("/api/models/test", { method: "POST", body: JSON.stringify({ model }) });
        if (res.ok) {
          showToast(`${model}: OK`, "success");
        } else {
          const type = res.rateLimitType ? ` (${res.rateLimitType})` : "";
          showToast(`${model}: ${res.error}${type}`, "error");
        }
        if (state.app) { state.app.routingRateLimits = res.rateLimits || state.app.routingRateLimits; renderRoutingGroups(); }
      } catch (err) { showToast(err.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "Test Model"; }
    };
  }

  // Test multiple models
  if ($("model-test-all-btn")) {
    $("model-test-all-btn").onclick = async () => {
      const btn = $("model-test-all-btn");
      const textarea = $("model-test-all-input");
      const models = (textarea?.value || "").split(/\\s+/).filter(Boolean);
      if (models.length === 0) { showToast("Enter model IDs (space/comma/newline separated).", "error"); return; }
      btn.disabled = true;
      btn.textContent = `Testing ${models.length} models...`;
      try {
        const res = await api("/api/models/test-all", { method: "POST", body: JSON.stringify({ models }) });
        const ok = res.results?.filter(r => r.ok).length || 0;
        const limited = res.results?.filter(r => r.rateLimited).length || 0;
        const failed = res.results?.filter(r => !r.ok && !r.rateLimited).length || 0;
        showToast(`Done: ${ok} OK, ${limited} rate-limited, ${failed} failed`, "info");
        if (state.app) { state.app.routingRateLimits = res.rateLimits || state.app.routingRateLimits; renderRoutingGroups(); }
      } catch (err) { showToast(err.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "Test All Models"; }
    };
  }

  // API Keys
  $("hardcoded-key-form").onsubmit = async (e) => {
    e.preventDefault();
    const key = $("hardcoded-key-value").value.trim();
    const label = $("hardcoded-key-label").value.trim();
    if (!key) return;
    try {
      await api("/api/keys/hardcoded", {
        method: "POST",
        body: JSON.stringify({ key, label }),
      });
      $("hardcoded-key-value").value = "";
      $("hardcoded-key-label").value = "";
      showToast("Hardcoded key added.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  $("donated-key-form").onsubmit = async (e) => {
    e.preventDefault();
    const key = $("donated-key-value").value.trim();
    const username = $("donated-key-username").value.trim();
    const userId = $("donated-key-userid").value.trim();
    if (!key) return;
    try {
      await api("/api/keys/donated", {
        method: "POST",
        body: JSON.stringify({ key, username, userId }),
      });
      $("donated-key-value").value = "";
      $("donated-key-username").value = "";
      $("donated-key-userid").value = "";
      showToast("Donated key saved.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Logging
  $("logging-form").onsubmit = async (e) => {
    e.preventDefault();
    const levels = {};
    document.querySelectorAll("[data-log-level]").forEach((cb) => {
      levels[cb.dataset.logLevel] = cb.checked;
    });
    const categories = {};
    document.querySelectorAll("[data-log-cat]").forEach((cb) => {
      categories[cb.dataset.logCat] = cb.checked;
    });
    try {
      await api("/api/logging", {
        method: "PUT",
        body: JSON.stringify({
          master: $("log-master").checked,
          console: $("log-console").checked,
          file: $("log-file").checked,
          max_file_size_mb: Number($("log-max-mb").value),
          raw_max_chars: Number($("log-raw-chars").value),
          levels,
          categories,
        }),
      });
      showToast("Logging config saved.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };
  $("log-reset-btn").onclick = async () => {
    await api("/api/logging", { method: "PUT", body: JSON.stringify({ action: "reset" }) });
    showToast("Logging reset to defaults.", "success");
    await loadState();
  };
  $("log-clear-btn").onclick = async () => {
    await api("/api/logging", { method: "PUT", body: JSON.stringify({ action: "clear_file" }) });
    showToast("Log file cleared.", "success");
    await loadLogs();
  };
  $("refresh-logs-btn").onclick = loadLogs;
  $("log-filter-level").onchange = loadLogs;
  $("log-filter-category").onchange = loadLogs;
  $("log-filter-lines").onchange = loadLogs;

  // Schedule
  $("sched-type").onchange = () => {
    const isDaily = $("sched-type").value === "daily";
    document.querySelectorAll(".sched-daily-only").forEach((el) => el.classList.toggle("hidden", !isDaily));
    document.querySelectorAll(".sched-random-only").forEach((el) => el.classList.toggle("hidden", isDaily));
  };
  $("schedule-add-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/schedule", {
        method: "POST",
        body: JSON.stringify({
          action: "add",
          channelId: $("sched-channel-input").value,
          type: $("sched-type").value,
          intervalMin: Number($("sched-min").value),
          intervalMax: Number($("sched-max").value),
          hour: $("sched-hour").value,
          minute: $("sched-minute").value,
          prompt: $("sched-prompt").value,
        }),
      });
      $("sched-prompt").value = "";
      showToast("Scheduled task created.", "success");
      await loadState();
    } catch (err) {
      showToast(err.message, "error");
    }
  };

  // Memories
  if ($("memory-add-scope")) {
    $("memory-add-scope").onchange = () => {
      const isServer = $("memory-add-scope").value === "server";
      $("memory-add-guild-field")?.classList.toggle("hidden", !isServer);
    };
  }
  if ($("memory-add-form")) {
    $("memory-add-form").onsubmit = async (e) => {
      e.preventDefault();
      const scope = $("memory-add-scope").value;
      const guildId = scope === "server" ? $("memory-add-guild-input").value.trim() : null;
      const text = $("memory-add-text").value.trim();
      if (!text) return;
      if (scope === "server" && !guildId) {
        showToast("Select or enter a Guild ID for server memories.", "error");
        return;
      }
      try {
        state.memories = await api("/api/memories", {
          method: "POST",
          body: JSON.stringify({ action: "add", scope, guildId, text }),
        });
        $("memory-add-text").value = "";
        showToast("Memory added.", "success");
        renderMemories();
      } catch (err) { showToast(err.message, "error"); }
    };
  }
  $("memories-search") && ($("memories-search").oninput = renderMemories);
  $("memories-refresh-btn") && ($("memories-refresh-btn").onclick = loadMemories);
  $("memories-clear-universal-btn") && ($("memories-clear-universal-btn").onclick = async () => {
    if (!window.confirm("Clear ALL universal permanent memories? This cannot be undone.")) return;
    try {
      state.memories = await api("/api/memories", { method: "POST", body: JSON.stringify({ action: "clear", scope: "universal" }) });
      showToast("Universal memories cleared.", "success");
      renderMemories();
    } catch (err) { showToast(err.message, "error"); }
  });
  $("memories-clear-temp-btn") && ($("memories-clear-temp-btn").onclick = async () => {
    if (!window.confirm("Clear ALL active temporary memories?")) return;
    try {
      state.memories = await api("/api/memories", { method: "POST", body: JSON.stringify({ action: "clear", scope: "temp" }) });
      showToast("All temporary memories cleared.", "success");
      renderMemories();
    } catch (err) { showToast(err.message, "error"); }
  });

  // Artifacts
  $("artifacts-search") && ($("artifacts-search").oninput = renderArtifacts);
  $("artifacts-refresh-btn") && ($("artifacts-refresh-btn").onclick = () => loadArtifacts(state.activeArtifactBucket));
  $("artifacts-clear-btn") && ($("artifacts-clear-btn").onclick = async () => {
    const b = state.artifacts?.bucket;
    if (!b) return;
    const count = state.artifacts?.totalCount || 0;
    if (count === 0) { showToast("Bucket is already empty.", "info"); return; }
    if (!window.confirm(`Delete ALL ${count} file(s) from ${b.label} (${b.pathLabel})? This cannot be undone.`)) return;
    try {
      state.artifacts = await api("/api/artifacts/action", {
        method: "POST",
        body: JSON.stringify({ action: "clear", bucket: b.key }),
      });
      showToast(`Cleared ${state.artifacts.deletedCount || 0} file(s).`, "success");
      renderArtifacts();
    } catch (err) { showToast(err.message, "error"); }
  });
  if ($("artifact-upload-form")) {
    $("artifact-upload-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = $("artifact-upload-btn");
      const nameInput = $("artifact-upload-name").value.trim();
      const urlInput = $("artifact-upload-url").value.trim();
      const fileInput = $("artifact-upload-file");
      const file = fileInput?.files?.[0] || null;

      if (!file && !urlInput) {
        showToast("Choose an image file or enter a direct image URL.", "error");
        return;
      }

      btn.disabled = true;
      btn.textContent = "Saving...";
      try {
        let payload;
        if (file) {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ""));
            reader.onerror = () => reject(new Error("Failed to read file."));
            reader.readAsDataURL(file);
          });
          const fallbackName = file.name.replace(/\.[^.]+$/, "");
          payload = { name: nameInput || fallbackName, dataBase64: dataUrl, mimeType: file.type };
        } else {
          payload = { name: nameInput || null, url: urlInput };
        }
        const res = await api("/api/artifacts/upload", { method: "POST", body: JSON.stringify(payload) });
        state.artifacts = res;
        state.activeArtifactBucket = "img_manual";
        $("artifact-upload-name").value = "";
        $("artifact-upload-url").value = "";
        if (fileInput) fileInput.value = "";
        showToast(`Saved ${res.filename} to library.`, "success");
        renderArtifacts();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Save to Library";
      }
    };
  }
  $("preview-close-btn") && ($("preview-close-btn").onclick = closeArtifactPreview);
  if ($("artifact-preview-modal")) {
    $("artifact-preview-modal").onclick = (e) => {
      if (e.target === $("artifact-preview-modal")) closeArtifactPreview();
    };
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("artifact-preview-modal")?.classList.contains("hidden")) {
      closeArtifactPreview();
    }
  });

  // Raw JSON
  $("raw-format-btn").onclick = () => {
    try {
      const parsed = JSON.parse($("raw-json-editor").value);
      $("raw-json-editor").value = JSON.stringify(parsed, null, 2);
      $("raw-errors").classList.add("hidden");
    } catch (err) {
      $("raw-errors").textContent = `JSON Syntax Error: ${err.message}`;
      $("raw-errors").classList.remove("hidden");
    }
  };
  $("raw-reload-btn").onclick = renderRawJson;
  $("raw-review-btn").onclick = () => {
    $("raw-errors").classList.add("hidden");
    previewAndConfirmSection("raw_json", { raw_json: $("raw-json-editor").value }, $("raw-errors"), "Raw Configuration");
  };
}

async function init() {
  wireEvents();
  try {
    const status = await api("/api/auth/status");
    if (status.authenticated) {
      showDashboard();
      await loadState();
    } else {
      showLogin(status);
    }
  } catch (err) {
    showLogin();
    showToast(err.message, "error");
  }
}

init();
