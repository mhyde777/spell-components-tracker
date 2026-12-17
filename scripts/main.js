const MODULE_ID = "spell-components-tracker";
const TEMPLATE = `modules/${MODULE_ID}/templates/tracker.hbs`;
const LINK_FLAG = "componentItem"; // "" or missing = auto-match, "none" = no item, otherwise an item id

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/* -------------------------------------------- */
/*  Spell data helpers                          */
/* -------------------------------------------- */

/** Pull a gp value out of text like "a diamond worth 300+ gp". */
function parseGpFromText(text) {
  if (!text) return 0;
  const match = String(text).match(/([\d,]+)\s*\+?\s*gp/i);
  return match ? Number(match[1].replace(/,/g, "")) || 0 : 0;
}

/** True if the spell has a material component. */
function hasMaterial(spell) {
  const props = spell.system.properties;
  if (props?.has?.("material")) return true;
  return !!spell.system.materials?.value?.trim();
}

/** Human-readable preparation status. Handles dnd5e 4.x (preparation.*) and 5.x (method / prepared). */
function preparationLabel(spell) {
  const sys = spell.system;
  if (sys.level === 0) return "Cantrip";

  const method = sys.method ?? sys.preparation?.mode;
  const prepared = sys.prepared ?? sys.preparation?.prepared;

  if (prepared === 2 || method === "always") return "Always";
  if (method === "innate") return "Innate";
  if (method === "atwill") return "At Will";
  if (method === "ritual") return "Ritual";
  if (method === "pact") return "Pact";
  return prepared ? "Prepared" : "Unprepared";
}

/** Cost, consumption and focus rules for a spell's material component. */
function materialInfo(spell) {
  const mat = spell.system.materials ?? {};
  const cost = Number(mat.cost) || parseGpFromText(mat.value);
  const consumed = !!mat.consumed;
  return {
    text: mat.value?.trim() || "",
    cost,
    consumed,
    // A focus or pouch can stand in only when there's no cost and the spell doesn't consume it.
    focusReplaceable: !cost && !consumed
  };
}

/* -------------------------------------------- */
/*  Inventory helpers                           */
/* -------------------------------------------- */

const FALLBACK_CONVERSION = { pp: 0.1, gp: 1, ep: 2, sp: 10, cp: 100 };
const STOPWORDS = new Set(["of", "the", "and", "a", "an", "worth", "gp", "sp", "cp", "ep", "pp", "at", "least", "with"]);

/** Physical items (anything with a quantity), excluding spells and features. */
function inventoryItems(actor) {
  return actor.items.filter(i => i.type !== "spell" && i.system?.quantity !== undefined);
}

/** Price of one unit of an item, in gp. */
function unitGp(item) {
  const price = item.system.price ?? {};
  const value = Number(price.value) || 0;
  const denom = price.denomination || "gp";
  const conversion = CONFIG.DND5E?.currencies?.[denom]?.conversion ?? FALLBACK_CONVERSION[denom] ?? 1;
  return conversion ? value / conversion : value;
}

function quantity(item) {
  return Number(item.system.quantity) || 0;
}

/** Word forms for loose matching ("diamonds" -> diamond, "ashes" -> ash). */
function wordForms(word) {
  const forms = new Set([word]);
  if (word.length > 3 && word.endsWith("s")) forms.add(word.slice(0, -1));
  if (word.length > 4 && word.endsWith("es")) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("ies")) forms.add(word.slice(0, -3) + "y");
  return forms;
}

function significantWords(text) {
  return String(text)
    .toLowerCase()
    .replace(/\(.*?\)/g, " ") // drop "(300 gp)" style notes in item names
    .split(/[^a-z']+/)
    .filter(w => w.length > 2 && !STOPWORDS.has(w));
}

/**
 * Guess which inventory item is the component: every significant word in the item's name
 * must appear in the component text. Prefers longer names, then higher total value.
 */
function autoMatch(actor, info) {
  if (!info.text) return null;
  const textForms = new Set(significantWords(info.text).flatMap(w => [...wordForms(w)]));
  let best = null;
  for (const item of inventoryItems(actor)) {
    const words = significantWords(item.name);
    if (!words.length) continue;
    const allMatch = words.every(w => [...wordForms(w)].some(f => textForms.has(f)));
    if (!allMatch) continue;
    const score = words.length * 1e6 + unitGp(item) * quantity(item);
    if (!best || score > best.score) best = { item, score };
  }
  return best?.item ?? null;
}

/** The item linked to this spell's component, and whether it was picked automatically. */
function linkedItem(spell) {
  const actor = spell.parent;
  const link = spell.getFlag(MODULE_ID, LINK_FLAG) || "";
  if (link === "none") return { item: null, mode: "none" };
  if (link) {
    const item = actor.items.get(link);
    if (item) return { item, mode: "manual" };
  }
  return { item: autoMatch(actor, materialInfo(spell)), mode: "auto" };
}

/**
 * Can the actor cast this spell, as far as material components go?
 * state: "ready" | "short" | "missing" | "focus"
 */
function componentStatus(spell, { hasFocus = false } = {}) {
  const info = materialInfo(spell);
  const { item, mode } = linkedItem(spell);
  const required = !info.focusReplaceable; // costly or consumed: the real item is needed

  if (!required && hasFocus) {
    return { state: "focus", label: "Focus / pouch", item, mode, info, consumeQty: 0 };
  }
  if (!item || quantity(item) <= 0) {
    return { state: "missing", label: "Missing", item, mode, info, consumeQty: 0 };
  }

  const qty = quantity(item);
  const each = unitGp(item);

  if (info.cost > 0 && each > 0) {
    const have = each * qty;
    const needQty = Math.ceil(info.cost / each - 1e-9);
    if (have + 1e-9 < info.cost) {
      return {
        state: "short",
        label: `Short: ${have.toLocaleString()} / ${info.cost.toLocaleString()} gp`,
        item, mode, info, consumeQty: info.consumed ? qty : 0
      };
    }
    return { state: "ready", label: "Ready", item, mode, info, consumeQty: info.consumed ? needQty : 0 };
  }

  // No cost, or the item has no price set: just having one is enough.
  const label = info.cost > 0 ? "Ready (item has no price)" : "Ready";
  return { state: "ready", label, item, mode, info, consumeQty: info.consumed ? 1 : 0 };
}

/* -------------------------------------------- */
/*  Application                                 */
/* -------------------------------------------- */

class SpellComponentsTracker extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor(actor, options = {}) {
    // One window per actor.
    super({ id: `${MODULE_ID}-${actor.id}`, ...options });
    this.actor = actor;
  }

  static DEFAULT_OPTIONS = {
    classes: ["sct-app"],
    window: { title: "Spell Components", icon: "fas fa-flask", resizable: true },
    position: { width: 940, height: 620 },
    actions: {
      toggleFocus: SpellComponentsTracker.#onToggleFocus,
      openSpell: SpellComponentsTracker.#onOpenSpell
    }
  };

  static PARTS = {
    body: { template: TEMPLATE, scrollable: [".sct-scroll"] }
  };

  get title() {
    return `Spell Components: ${this.actor.name}`;
  }

  async _prepareContext() {
    const hasFocus = game.settings.get(MODULE_ID, "hideFocusReplaceable");
    const inventory = inventoryItems(this.actor).sort((a, b) => a.name.localeCompare(b.name));

    const rows = this.actor.items
      .filter(i => i.type === "spell" && hasMaterial(i))
      .map(spell => {
        const status = componentStatus(spell, { hasFocus });
        const { info, item, mode } = status;
        const autoItem = mode === "auto" ? item : autoMatch(this.actor, info);
        const link = spell.getFlag(MODULE_ID, LINK_FLAG) || "";
        return {
          id: spell.id,
          name: spell.name,
          img: spell.img,
          level: spell.system.level,
          levelLabel: spell.system.level === 0 ? "C" : String(spell.system.level),
          text: info.text || "(no description entered)",
          cost: info.cost,
          costLabel: info.cost ? `${info.cost.toLocaleString()} gp` : "—",
          consumed: info.consumed,
          focusReplaceable: info.focusReplaceable,
          prepLabel: preparationLabel(spell),
          state: status.state,
          statusLabel: status.label,
          options: [
            { value: "", label: autoItem ? `Auto: ${autoItem.name}` : "Auto (no match)", selected: !link },
            { value: "none", label: "No item", selected: link === "none" },
            ...inventory.map(i => ({
              value: i.id,
              label: `${i.name} ×${quantity(i)}`,
              selected: link === i.id
            }))
          ]
        };
      })
      .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));

    const costly = rows.filter(r => r.cost > 0);
    const free = rows.filter(r => !r.cost);
    const freeShown = hasFocus ? free.filter(r => !r.focusReplaceable) : free;
    const hiddenCount = free.length - freeShown.length;
    const notReady = rows.filter(r => r.state === "missing" || r.state === "short").length;

    return {
      hideFocus: hasFocus,
      notReady,
      groups: [
        {
          key: "costly",
          label: "Components with a gold cost",
          hint: "A focus or component pouch can't replace these. You need the actual item.",
          spells: costly
        },
        {
          key: "free",
          label: "Components without a gold cost",
          hint: hasFocus
            ? `Hiding ${hiddenCount} component(s) your focus or pouch covers. Consumed components still show, since a focus can't replace them.`
            : "A focus or component pouch covers these unless the spell consumes them.",
          spells: freeShown
        }
      ]
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    for (const select of this.element.querySelectorAll("select.sct-link")) {
      select.addEventListener("change", async event => {
        const id = event.currentTarget.closest("[data-item-id]")?.dataset.itemId;
        const spell = this.actor.items.get(id);
        if (!spell) return;
        const value = event.currentTarget.value;
        if (value) await spell.setFlag(MODULE_ID, LINK_FLAG, value);
        else await spell.unsetFlag(MODULE_ID, LINK_FLAG);
      });
    }
  }

  static async #onToggleFocus(event, target) {
    await game.settings.set(MODULE_ID, "hideFocusReplaceable", target.checked);
    this.render();
  }

  static #onOpenSpell(event, target) {
    const id = target.closest("[data-item-id]")?.dataset.itemId;
    this.actor.items.get(id)?.sheet.render(true);
  }
}

/* -------------------------------------------- */
/*  Casting: check before, consume after        */
/* -------------------------------------------- */

/** Spells whose component needs the real item (costly or consumed). */
function needsRealComponent(spell) {
  return spell?.type === "spell" && hasMaterial(spell) && !materialInfo(spell).focusReplaceable;
}

/** Did the caster untick resource consumption in the cast dialog? */
function consumptionSkipped(usageConfig) {
  const consume = usageConfig?.consume;
  return consume === false || consume?.resources === false;
}

/** Does the activity already consume a material through dnd5e's own consumption targets? */
function systemHandlesMaterial(activity) {
  const targets = activity.consumption?.targets ?? [];
  return Array.from(targets).some(t => t.type === "material");
}

function onPreUseActivity(activity) {
  const spell = activity.item;
  if (!needsRealComponent(spell)) return;
  const mode = game.settings.get(MODULE_ID, "castCheck");
  if (mode === "off") return;

  const status = componentStatus(spell);
  if (status.state === "ready") return;

  const what = status.info.text || "its material component";
  const detail = status.state === "short" ? ` (${status.label})` : "";
  if (mode === "block") {
    ui.notifications.error(`${spell.parent.name} can't cast ${spell.name}: missing ${what}${detail}.`);
    return false;
  }
  ui.notifications.warn(`${spell.parent.name} is missing the component for ${spell.name}: ${what}${detail}.`);
}

async function onPostUseActivity(activity, usageConfig) {
  const spell = activity.item;
  if (!needsRealComponent(spell)) return;
  if (!game.settings.get(MODULE_ID, "autoConsume")) return;
  if (!materialInfo(spell).consumed) return;
  if (consumptionSkipped(usageConfig) || systemHandlesMaterial(activity)) return;

  const status = componentStatus(spell);
  const item = status.item;
  if (!item || status.consumeQty <= 0) return;

  const used = Math.min(status.consumeQty, quantity(item));
  const remaining = quantity(item) - used;
  await item.update({ "system.quantity": remaining });

  ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ actor: spell.parent }),
    whisper: ChatMessage.getWhisperRecipients("GM").map(u => u.id).concat(game.user.id),
    content: `<p><strong>${spell.name}</strong> consumed ${used} × ${item.name}. ${remaining} left.</p>`
  });
}

/* -------------------------------------------- */
/*  Opening                                     */
/* -------------------------------------------- */

function openTracker(actor) {
  actor ??= canvas?.tokens?.controlled[0]?.actor ?? game.user.character;
  if (!actor) {
    ui.notifications.warn("Select a token or assign a character to your user first.");
    return;
  }
  const existing = foundry.applications.instances.get(`${MODULE_ID}-${actor.id}`);
  if (existing) return existing.render({ force: true });
  return new SpellComponentsTracker(actor).render({ force: true });
}

/** Re-render an open tracker when any item on that actor changes (spells or inventory). */
function refreshFor(item) {
  if (!(item.parent instanceof Actor)) return;
  foundry.applications.instances.get(`${MODULE_ID}-${item.parent.id}`)?.render();
}

/* -------------------------------------------- */
/*  Spells tab badges                           */
/* -------------------------------------------- */

const BADGE_ICONS = {
  ready: "fa-solid fa-gem",
  short: "fa-solid fa-coins",
  missing: "fa-solid fa-triangle-exclamation"
};

function escapeHTML(text) {
  const div = document.createElement("div");
  div.textContent = String(text ?? "");
  return div.innerHTML;
}

/** Tooltip text for a spell's component badge. */
function badgeTooltip(spell, status) {
  const { info, item, mode } = status;
  const lines = [`<strong>${escapeHTML(status.label)}</strong>`];
  lines.push(escapeHTML(info.text || "(no component description entered)"));
  const extra = [];
  if (info.cost) extra.push(`${info.cost.toLocaleString()} gp`);
  if (info.consumed) extra.push("used up when cast");
  if (extra.length) lines.push(extra.join(", "));
  if (item) lines.push(`Item: ${escapeHTML(item.name)} ×${quantity(item)}${mode === "auto" ? " (auto-matched)" : ""}`);
  else lines.push(mode === "none" ? "Item: none" : "Item: no match found");
  if (spell.parent.isOwner) lines.push("<em>Click to choose the item.</em>");
  return lines.join("<br>");
}

/** Small dialog to pick which inventory item a spell's component is. */
async function pickComponentItem(spell) {
  const actor = spell.parent;
  const link = spell.getFlag(MODULE_ID, LINK_FLAG) || "";
  const auto = autoMatch(actor, materialInfo(spell));
  const options = [
    { value: "", label: auto ? `Auto: ${auto.name}` : "Auto (no match)" },
    { value: "none", label: "No item" },
    ...inventoryItems(actor)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(i => ({ value: i.id, label: `${i.name} ×${quantity(i)}` }))
  ].map(o => `<option value="${o.value}" ${o.value === link ? "selected" : ""}>${escapeHTML(o.label)}</option>`);

  const value = await foundry.applications.api.DialogV2.prompt({
    window: { title: `Component: ${spell.name}`, icon: "fas fa-flask" },
    content: `<p>${escapeHTML(materialInfo(spell).text || "(no component description entered)")}</p>
      <div class="form-group"><label>Inventory item</label>
      <select name="sctLink">${options.join("")}</select></div>`,
    ok: { label: "Save", callback: (event, button) => button.form.elements.sctLink.value },
    rejectClose: false
  });
  if (value === null || value === undefined) return;
  if (value) await spell.setFlag(MODULE_ID, LINK_FLAG, value);
  else await spell.unsetFlag(MODULE_ID, LINK_FLAG);
}

/**
 * Add a status badge to each spell row that needs its real component (costly or consumed),
 * and a summary line at the top of the Spells tab. Components a focus or pouch covers get no badge.
 */
function decorateSpellsTab(app, element) {
  const actor = app.document;
  if (!(actor instanceof Actor)) return;
  const tab = element.querySelector('.tab[data-tab="spells"]');
  if (!tab) return;

  tab.querySelectorAll(".sct-badge, .sct-sheet-summary").forEach(el => el.remove());

  let checked = 0;
  let notReady = 0;
  for (const row of tab.querySelectorAll("li.item[data-item-id]")) {
    const spell = actor.items.get(row.dataset.itemId);
    if (!needsRealComponent(spell)) continue;
    const status = componentStatus(spell);
    checked++;
    if (status.state !== "ready") notReady++;

    const badge = document.createElement("span");
    badge.className = `sct-badge sct-state-${status.state}`;
    badge.dataset.tooltip = badgeTooltip(spell, status);
    badge.setAttribute("aria-label", `Component: ${status.label}`);
    badge.innerHTML = `<i class="${BADGE_ICONS[status.state] ?? BADGE_ICONS.missing}"></i>`;
    if (actor.isOwner) {
      badge.classList.add("sct-clickable");
      // Stop the click here so the row doesn't also cast the spell.
      badge.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        pickComponentItem(spell);
      });
    }
    const tags = row.querySelector(".item-name .tags") ?? row.querySelector(".item-name");
    tags?.prepend(badge);
  }

  if (!checked) return;
  const summary = document.createElement("div");
  summary.className = `sct-sheet-summary ${notReady ? "sct-bad" : "sct-good"}`;
  summary.innerHTML = notReady
    ? `<i class="fas fa-triangle-exclamation"></i> ${notReady} spell(s) missing costly or consumed components`
    : `<i class="fas fa-check"></i> Costly and consumed components on hand`;
  tab.prepend(summary);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "hideFocusReplaceable", {
    name: "Hide components a focus covers",
    hint: "Remembers the focus filter in the Spell Components window.",
    scope: "client",
    config: false,
    type: Boolean,
    default: false
  });

  game.settings.register(MODULE_ID, "castCheck", {
    name: "Component check when casting",
    hint: "When a spell needs a costly or consumed component the caster doesn't have: warn them, stop the cast, or do nothing.",
    scope: "world",
    config: true,
    type: String,
    choices: { warn: "Warn", block: "Block the cast", off: "Off" },
    default: "warn"
  });

  game.settings.register(MODULE_ID, "autoConsume", {
    name: "Auto-consume components",
    hint: "When a spell that consumes its component is cast, reduce the linked inventory item's quantity.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  game.modules.get(MODULE_ID).api = { open: openTracker, componentStatus };
});

// Add a "Spell Components" entry to the header menu of actor sheets (ApplicationV2 sheets).
Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
  const actor = app.document;
  if (!(actor instanceof Actor) || !actor.isOwner) return;
  if (controls.some(c => c.action === "sctOpen")) return;

  app.options.actions ??= {};
  app.options.actions.sctOpen = () => openTracker(actor);

  controls.push({
    icon: "fas fa-flask",
    label: "Spell Components",
    action: "sctOpen",
    onClick: () => openTracker(actor)
  });
});

Hooks.on("dnd5e.preUseActivity", onPreUseActivity);
Hooks.on("dnd5e.postUseActivity", onPostUseActivity);

Hooks.on("createItem", refreshFor);
Hooks.on("updateItem", refreshFor);
Hooks.on("deleteItem", refreshFor);

Hooks.on("renderActorSheetV2", decorateSpellsTab);
