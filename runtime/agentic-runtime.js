/*
 * Jakarta Society Shop — client-side agentic runtime.
 * Original code written for this site. No server, no build step.
 *
 * Responsibilities:
 *  - Parse and validate the Neuro SAN-style agent network, manifest,
 *    catalog, and site actions.
 *  - Run a deterministic demo agent locally with no API key. Demo mode is
 *    always labelled honestly; it never invents prices or stock.
 *  - Execute site actions with hard execution limits. Write actions
 *    require explicit user consent (the UI shows a confirmation modal).
 *  - Optional BYOK: call a user-configured OpenAI-compatible endpoint.
 *    The key lives only in browser localStorage, is sent only to that
 *    endpoint, is never sent to peers, and is never written to logs.
 *  - Observable event log with secret redaction.
 */
(function (global) {
  "use strict";

  var LIMITS = {
    maxAgentStepsPerTurn: 6,
    maxActionCallsPerTurn: 3,
    maxMessageChars: 2000,
    maxQuantity: 5,
    actionTimeoutMs: 10000,
    maxLogEntries: 200
  };

  var BYOK_STORAGE_KEY = "jakarta-society-shop.byok.v1";
  var DEMO_ORDERS_STORAGE_KEY = "jakarta-society-shop.demo-orders.v1";

  /* ---------- secret hygiene ---------- */

  function redact(value) {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") {
      return value
        .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted-key]")
        .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [redacted]")
        .replace(/(api[_-]?key|authorization|password|secret)\s*[:=]\s*\S+/gi, "$1=[redacted]");
    }
    if (Array.isArray(value)) return value.map(redact);
    if (typeof value === "object") {
      var out = {};
      Object.keys(value).forEach(function (key) {
        if (/api[_-]?key|authorization|password|secret|token/i.test(key)) {
          out[key] = "[redacted]";
        } else {
          out[key] = redact(value[key]);
        }
      });
      return out;
    }
    return value;
  }

  function stripSecrets(value) {
    if (Array.isArray(value)) return value.map(stripSecrets);
    if (value && typeof value === "object") {
      var out = {};
      Object.keys(value).forEach(function (key) {
        if (/api[_-]?key|authorization|password|secret|token/i.test(key)) return;
        out[key] = stripSecrets(value[key]);
      });
      return out;
    }
    return value;
  }

  /* ---------- validation ---------- */

  function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function validateJsonSchema(schema, path, errors) {
    if (!isPlainObject(schema)) {
      errors.push(path + ": JSON Schema must be an object");
      return;
    }
    if (schema.type !== "object") {
      errors.push(path + ": schema type must be \"object\"");
    }
    if (schema.properties !== undefined && !isPlainObject(schema.properties)) {
      errors.push(path + ".properties: must be an object");
    }
    if (schema.required !== undefined && !Array.isArray(schema.required)) {
      errors.push(path + ".required: must be an array");
    }
  }

  function validateNetwork(network) {
    var errors = [];
    if (!isPlainObject(network)) return { ok: false, errors: ["network: must be an object"] };
    if (!isPlainObject(network.metadata)) errors.push("network.metadata: missing object");
    else {
      if (!network.metadata.name) errors.push("network.metadata.name: required");
      if (!network.metadata.front_man) errors.push("network.metadata.front_man: required");
    }
    if (!Array.isArray(network.tools) || network.tools.length === 0) {
      errors.push("network.tools: must be a non-empty array");
      return { ok: false, errors: errors };
    }
    var names = {};
    network.tools.forEach(function (tool, i) {
      var path = "network.tools[" + i + "]";
      if (!isPlainObject(tool)) { errors.push(path + ": must be an object"); return; }
      if (!tool.name || typeof tool.name !== "string") errors.push(path + ".name: required string");
      else if (names[tool.name]) errors.push(path + ".name: duplicate \"" + tool.name + "\"");
      else names[tool.name] = true;
      if (!isPlainObject(tool.function)) errors.push(path + ".function: required object");
      else {
        if (!tool.function.description) errors.push(path + ".function.description: required");
        validateJsonSchema(tool.function.parameters, path + ".function.parameters", errors);
      }
      if (tool.inputs !== undefined) validateJsonSchema(tool.inputs, path + ".inputs", errors);
      if (typeof tool.instructions !== "string" || tool.instructions.length < 10) {
        errors.push(path + ".instructions: required descriptive string");
      }
      if (!Array.isArray(tool.tools)) errors.push(path + ".tools: must be an array of delegated tool names");
    });
    // Delegation targets must exist; front agent must exist and delegate.
    network.tools.forEach(function (tool) {
      (tool.tools || []).forEach(function (target) {
        if (!names[target]) errors.push("network: \"" + tool.name + "\" delegates to unknown tool \"" + target + "\"");
      });
    });
    var frontName = network.metadata && network.metadata.front_man;
    if (frontName && !names[frontName]) {
      errors.push("network: front_man \"" + frontName + "\" is not defined in tools");
    }
    return { ok: errors.length === 0, errors: errors, toolNames: Object.keys(names), frontMan: frontName || null };
  }

  function validateManifest(manifest) {
    var errors = [];
    if (!isPlainObject(manifest)) return { ok: false, errors: ["manifest: must be an object"] };
    if (!Array.isArray(manifest.networks) || manifest.networks.length === 0) {
      errors.push("manifest.networks: must be a non-empty array");
    } else {
      manifest.networks.forEach(function (n, i) {
        ["name", "front_man", "hocon"].forEach(function (field) {
          if (!n[field]) errors.push("manifest.networks[" + i + "]." + field + ": required");
        });
      });
    }
    if (!isPlainObject(manifest.router)) errors.push("manifest.router: required object (router metadata)");
    if (!isPlainObject(manifest.peer_policy)) errors.push("manifest.peer_policy: required object");
    else if (manifest.peer_policy.share_byok_keys !== false) {
      errors.push("manifest.peer_policy.share_byok_keys: must be false");
    }
    return { ok: errors.length === 0, errors: errors };
  }

  function validateCatalog(catalog) {
    var errors = [];
    if (!isPlainObject(catalog) || !Array.isArray(catalog.items) || catalog.items.length === 0) {
      return { ok: false, errors: ["catalog.items: must be a non-empty array"] };
    }
    var ids = {};
    catalog.items.forEach(function (item, i) {
      var path = "catalog.items[" + i + "]";
      if (!item.id) errors.push(path + ".id: required");
      else if (ids[item.id]) errors.push(path + ".id: duplicate \"" + item.id + "\"");
      else ids[item.id] = true;
      if (!item.name) errors.push(path + ".name: required");
      if (!item.price_label) errors.push(path + ".price_label: required (honest price status)");
      if (!item.stock_label) errors.push(path + ".stock_label: required (honest stock status)");
    });
    return { ok: errors.length === 0, errors: errors, itemCount: catalog.items.length };
  }

  function validateActions(actionsDoc) {
    var errors = [];
    if (!isPlainObject(actionsDoc) || !Array.isArray(actionsDoc.actions)) {
      return { ok: false, errors: ["actions.actions: must be an array"] };
    }
    actionsDoc.actions.forEach(function (action, i) {
      var path = "actions.actions[" + i + "]";
      if (!action.name) errors.push(path + ".name: required");
      if (action.effect !== "read" && action.effect !== "write") {
        errors.push(path + ".effect: must be \"read\" or \"write\"");
      }
      if (action.effect === "write" && action.requires_consent !== true) {
        errors.push(path + ": write actions must set requires_consent: true");
      }
      validateJsonSchema(action.inputs, path + ".inputs", errors);
    });
    return { ok: errors.length === 0, errors: errors };
  }

  function parseJsonDocument(text, label) {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (err) {
      return { ok: false, errors: [label + ": invalid JSON — " + err.message] };
    }
  }

  /* ---------- runtime ---------- */

  function ConsentRequiredError(actionName) {
    var err = new Error("Action \"" + actionName + "\" is a write action and requires explicit user consent before it runs.");
    err.name = "ConsentRequiredError";
    err.code = "CONSENT_REQUIRED";
    err.action = actionName;
    return err;
  }

  function AgenticRuntime(options) {
    options = options || {};
    this.network = options.network || null;
    this.manifest = options.manifest || null;
    this.catalog = options.catalog || { items: [] };
    this.actionsDoc = options.actions || { actions: [] };
    this.limits = Object.assign({}, LIMITS, options.limits || {});
    this.onLog = typeof options.onLog === "function" ? options.onLog : null;
    this.storage = options.storage ||
      (typeof global.localStorage !== "undefined" ? global.localStorage : null);
    this.fetchImpl = options.fetchImpl ||
      (typeof global.fetch === "function" ? global.fetch.bind(global) : null);
    this.logEntries = [];
    this._actionCallsThisTurn = 0;
    this._stepsThisTurn = 0;
    this.validation = {
      network: this.network ? validateNetwork(this.network) : { ok: false, errors: ["network not loaded"] },
      manifest: this.manifest ? validateManifest(this.manifest) : { ok: false, errors: ["manifest not loaded"] },
      catalog: validateCatalog(this.catalog),
      actions: validateActions(this.actionsDoc)
    };
    this.log("runtime.init", {
      networkOk: this.validation.network.ok,
      manifestOk: this.validation.manifest.ok,
      catalogOk: this.validation.catalog.ok,
      actionsOk: this.validation.actions.ok,
      itemCount: (this.catalog.items || []).length
    });
  }

  AgenticRuntime.prototype.log = function (event, detail) {
    var entry = {
      at: new Date().toISOString(),
      event: event,
      detail: redact(detail || {})
    };
    this.logEntries.push(entry);
    if (this.logEntries.length > this.limits.maxLogEntries) this.logEntries.shift();
    if (this.onLog) {
      try { this.onLog(entry); } catch (e) { /* log observers must not break the runtime */ }
    }
    return entry;
  };

  AgenticRuntime.prototype.getLog = function () {
    return this.logEntries.slice();
  };

  AgenticRuntime.prototype.findItem = function (query) {
    if (!query) return null;
    var q = String(query).toLowerCase().trim();
    var items = this.catalog.items || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].id.toLowerCase() === q) return items[i];
    }
    // Longest name/tag match wins, so "casio marine gear" beats "casio".
    var best = null;
    var bestScore = 0;
    items.forEach(function (item) {
      var candidates = [item.name.toLowerCase()].concat(item.tags || []);
      if (item.brand) candidates.push(item.brand.toLowerCase());
      candidates.forEach(function (candidate) {
        var pattern = new RegExp("\\b" + candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b");
        if (candidate && pattern.test(q) && candidate.length > bestScore) {
          best = item;
          bestScore = candidate.length;
        }
      });
    });
    return best;
  };

  AgenticRuntime.prototype.actionDefinition = function (name) {
    var found = null;
    (this.actionsDoc.actions || []).forEach(function (action) {
      if (action.name === name) found = action;
    });
    return found;
  };

  AgenticRuntime.prototype.beginTurn = function () {
    this._actionCallsThisTurn = 0;
    this._stepsThisTurn = 0;
  };

  AgenticRuntime.prototype._spendStep = function (label) {
    this._stepsThisTurn += 1;
    if (this._stepsThisTurn > this.limits.maxAgentStepsPerTurn) {
      throw new Error("Execution limit reached: max " + this.limits.maxAgentStepsPerTurn +
        " agent steps per turn (stopped at " + label + ").");
    }
  };

  /*
   * Execute a site action. Write actions throw ConsentRequiredError unless
   * options.consent === true; the UI obtains that consent via a modal.
   */
  AgenticRuntime.prototype.executeAction = function (name, input, options) {
    options = options || {};
    input = input || {};
    var definition = this.actionDefinition(name);
    if (!definition) throw new Error("Unknown site action: " + name);
    if (definition.effect === "write" && options.consent !== true) {
      this.log("action.consent_required", { action: name, effect: definition.effect });
      throw ConsentRequiredError(name);
    }
    this._actionCallsThisTurn += 1;
    if (this._actionCallsThisTurn > this.limits.maxActionCallsPerTurn) {
      throw new Error("Execution limit reached: max " + this.limits.maxActionCallsPerTurn + " action calls per turn.");
    }
    var item = this.findItem(input.item_id);
    if (!item) throw new Error("Unknown catalog item: " + (input.item_id || "(missing item_id)"));

    var result;
    if (name === "check_stock") {
      result = {
        item_id: item.id, item_name: item.name,
        stock: item.stock, stock_label: item.stock_label, known: item.stock !== null
      };
    } else if (name === "get_price") {
      result = {
        item_id: item.id, item_name: item.name,
        price: item.price, price_label: item.price_label, known: item.price !== null
      };
    } else if (name === "create_demo_order") {
      var quantity = Math.floor(Number(input.quantity || 1));
      if (!isFinite(quantity) || quantity < 1 || quantity > this.limits.maxQuantity) {
        throw new Error("quantity must be an integer between 1 and " + this.limits.maxQuantity + ".");
      }
      result = {
        demo_order_id: "DEMO-" + Date.now().toString(36).toUpperCase() + "-" +
          Math.floor(Math.random() * 9000 + 1000),
        status: "demo_simulated",
        item_id: item.id,
        item_name: item.name,
        quantity: quantity,
        customer_name: input.customer_name ? String(input.customer_name).slice(0, 60) : null,
        price_label: item.price_label,
        stock_label: item.stock_label,
        payment_taken: false,
        real_order_placed: false,
        created_at: new Date().toISOString()
      };
      this._persistDemoOrder(result);
    } else {
      throw new Error("Site action not implemented in runtime: " + name);
    }
    this.log("action.executed", { action: name, effect: definition.effect, item_id: item.id });
    return result;
  };

  AgenticRuntime.prototype._persistDemoOrder = function (order) {
    if (!this.storage) return;
    try {
      var existing = JSON.parse(this.storage.getItem(DEMO_ORDERS_STORAGE_KEY) || "[]");
      existing.push(order);
      this.storage.setItem(DEMO_ORDERS_STORAGE_KEY, JSON.stringify(existing.slice(-20)));
    } catch (e) { /* storage is best-effort for demo receipts */ }
  };

  /*
   * Deterministic demo agent. No key, no network. Routing mirrors the
   * network file: shop_assistant -> catalog_agent / order_agent.
   * Returns { mode, agentPath, text, proposedAction } where a write
   * proposedAction still needs UI consent before executeAction runs.
   */
  AgenticRuntime.prototype.respondDemo = function (message) {
    this.beginTurn();
    var text = String(message || "").trim();
    if (text.length > this.limits.maxMessageChars) {
      text = text.slice(0, this.limits.maxMessageChars);
    }
    var lower = text.toLowerCase();
    this._spendStep("shop_assistant");
    this.log("agent.turn", { mode: "demo_deterministic", chars: text.length });

    var item = this.findItem(lower);
    var wantsOrder = /\b(order|buy|beli|pesan|checkout|purchase)\b/.test(lower);
    var wantsPrice = /\b(price|harga|cost|berapa|how much)\b/.test(lower);
    var wantsStock = /\b(stock|stok|available|availability|ready|tersedia)\b/.test(lower);
    var wantsCatalog = /\b(catalog|katalog|list|items|products|produk|jual|sell|watches|jam tangan|available items|what do you have)\b/.test(lower);
    var greeting = /^(hi|hello|hey|halo|hai|good (morning|afternoon|evening))\b/.test(lower);

    var names = (this.catalog.items || []).map(function (i) { return i.name; }).join(", ");

    if (wantsOrder) {
      this._spendStep("order_agent");
      if (!item) {
        return this._reply(["shop_assistant", "order_agent"],
          "I can create a DEMO order simulation, but I need to know which item. " +
          "Available items: " + names + ". Try: \"demo order Seiko\". " +
          "No payment is taken and no real order is placed.");
      }
      return this._reply(["shop_assistant", "order_agent"],
        "Ready to create a DEMO order simulation for " + item.name + " (quantity 1). " +
        "Price: " + item.price_label + ". Stock: " + item.stock_label + ". " +
        "Please confirm in the consent dialog — no payment will be taken and no real order will be placed.",
        { name: "create_demo_order", effect: "write", input: { item_id: item.id, quantity: 1 } });
    }

    if (wantsPrice || wantsStock) {
      this._spendStep("catalog_agent");
      if (!item) {
        return this._reply(["shop_assistant", "catalog_agent"],
          "Which item do you mean? Available items: " + names + ". " +
          "Note: all prices are price on request and stock must be confirmed with the seller.");
      }
      var parts = [];
      if (wantsPrice) {
        var price = this.executeAction("get_price", { item_id: item.id });
        parts.push(price.item_name + ": " + price.price_label +
          " — the seller has not published a price, so I will not invent one.");
      }
      if (wantsStock) {
        var stock = this.executeAction("check_stock", { item_id: item.id });
        parts.push(stock.item_name + ": " + stock.stock_label +
          " — availability must be confirmed with the seller before any real purchase.");
      }
      return this._reply(["shop_assistant", "catalog_agent"], parts.join(" "));
    }

    if (item) {
      this._spendStep("catalog_agent");
      return this._reply(["shop_assistant", "catalog_agent"],
        item.name + " — " + item.description +
        " Price: " + item.price_label + ". Stock: " + item.stock_label + ". " +
        "Ask me to \"demo order " + item.name + "\" to see the simulated checkout.");
    }

    if (wantsCatalog || greeting || !text) {
      this._spendStep("catalog_agent");
      return this._reply(["shop_assistant", "catalog_agent"],
        (greeting ? "Hello, and welcome to Jakarta Society Shop. " : "") +
        "Here is the current catalog: " + names + ". " +
        "Every item is price on request and stock must be confirmed with the seller. " +
        "Ask about an item, its price, or its stock — or say \"demo order <item>\" for a simulated order.");
    }

    return this._reply(["shop_assistant"],
      "I am running in DEMO mode (deterministic, no model key), so I handle catalog, price, stock, " +
      "and demo-order questions. Available items: " + names + ". " +
      "Try: \"What watches do you have?\", \"Price of Casio AW80?\", or \"Demo order Seiko\".");
  };

  AgenticRuntime.prototype._reply = function (agentPath, text, proposedAction) {
    this.log("agent.reply", { agentPath: agentPath, proposedAction: proposedAction ? proposedAction.name : null });
    return {
      mode: "demo_deterministic",
      demo: true,
      agentPath: agentPath,
      text: text,
      proposedAction: proposedAction || null
    };
  };

  /* ---------- BYOK (bring your own key) ---------- */

  AgenticRuntime.prototype.saveByokConfig = function (config) {
    if (!this.storage) throw new Error("localStorage is not available in this browser context.");
    var clean = {
      endpoint: String(config.endpoint || "").trim().replace(/\/+$/, ""),
      model: String(config.model || "").trim(),
      apiKey: String(config.apiKey || "").trim()
    };
    if (!/^https:\/\//i.test(clean.endpoint) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(clean.endpoint)) {
      throw new Error("BYOK endpoint must be an https:// URL (http allowed only for localhost).");
    }
    if (!clean.model) throw new Error("BYOK model name is required.");
    if (!clean.apiKey) throw new Error("BYOK API key is required.");
    this.storage.setItem(BYOK_STORAGE_KEY, JSON.stringify(clean));
    this.log("byok.saved", { endpoint: clean.endpoint, model: clean.model, apiKey: "[redacted]" });
    return { endpoint: clean.endpoint, model: clean.model, hasKey: true };
  };

  AgenticRuntime.prototype.loadByokConfig = function () {
    if (!this.storage) return null;
    try {
      var raw = this.storage.getItem(BYOK_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  };

  AgenticRuntime.prototype.clearByokConfig = function () {
    if (this.storage) this.storage.removeItem(BYOK_STORAGE_KEY);
    this.log("byok.cleared", {});
  };

  /*
   * Payload that may be shared with a peer agent. Secrets are stripped by
   * construction; the BYOK key is never part of it.
   */
  AgenticRuntime.prototype.buildPeerPayload = function (message) {
    return stripSecrets({
      site: "Jakarta Society Shop",
      network: this.network && this.network.metadata ? this.network.metadata.name : "jakarta_shop",
      front_man: "shop_assistant",
      message: String(message || "").slice(0, this.limits.maxMessageChars),
      catalog_item_ids: (this.catalog.items || []).map(function (i) { return i.id; }),
      price_policy: "price_on_request",
      stock_policy: "confirm_with_seller",
      order_policy: "demo_simulation_only"
    });
  };

  /*
   * Optional BYOK call to a user-configured OpenAI-compatible endpoint.
   * The key is read from localStorage and sent only to that endpoint.
   */
  AgenticRuntime.prototype.respondByok = function (message) {
    var self = this;
    var config = this.loadByokConfig();
    if (!config) return Promise.reject(new Error("No BYOK configuration saved. Add one in the BYOK panel or use demo mode."));
    if (!this.fetchImpl) return Promise.reject(new Error("fetch is not available in this environment."));
    this.beginTurn();
    this._spendStep("shop_assistant.byok");
    var catalogSummary = (this.catalog.items || []).map(function (i) {
      return i.name + " (" + i.id + ") — " + i.price_label + ", " + i.stock_label;
    }).join("\n");
    var system = "You are shop_assistant for Jakarta Society Shop. Catalog:\n" + catalogSummary +
      "\nPrices are NOT published: always say price on request, never invent a number. " +
      "Stock is NOT published: always say stock must be confirmed with the seller. " +
      "Orders on this site are DEMO simulations only. Be concise and honest about unknowns.";
    this.log("byok.request", { endpoint: config.endpoint, model: config.model, apiKey: "[redacted]" });
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, this.limits.actionTimeoutMs) : null;
    return this.fetchImpl(config.endpoint + "/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + config.apiKey
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: String(message || "").slice(0, this.limits.maxMessageChars) }
        ],
        temperature: 0.2
      }),
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      if (timer) clearTimeout(timer);
      if (!response.ok) throw new Error("BYOK endpoint returned HTTP " + response.status + ".");
      return response.json();
    }).then(function (data) {
      var content = data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content : "";
      if (!content) throw new Error("BYOK endpoint returned no message content.");
      self.log("byok.reply", { model: config.model, chars: content.length });
      return { mode: "byok", demo: false, agentPath: ["shop_assistant"], text: content, proposedAction: null };
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      self.log("byok.error", { message: redact(String(err && err.message || err)) });
      throw err;
    });
  };

  var api = {
    AgenticRuntime: AgenticRuntime,
    ConsentRequiredError: ConsentRequiredError,
    LIMITS: LIMITS,
    validateNetwork: validateNetwork,
    validateManifest: validateManifest,
    validateCatalog: validateCatalog,
    validateActions: validateActions,
    parseJsonDocument: parseJsonDocument,
    redact: redact,
    stripSecrets: stripSecrets
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.AgenticRuntime = api;
})(typeof window !== "undefined" ? window : globalThis);
