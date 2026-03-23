/**
 * VaporPatch — First-class Vapor render mode for Phoenix LiveView.
 *
 * Applies incremental patch payloads directly to the DOM using
 * server-provided schema descriptors. No HTML stringification,
 * no morphdom — direct property writes, branch swaps, and keyed
 * list operations.
 */

import {
  VAPOR_FINGERPRINT,
  VAPOR_SCHEMA,
  VAPOR_HTML,
  VAPOR_PATCH,
} from "./constants";

// Per-view Vapor state, keyed by view id
const vaporStates = new Map();

export default class VaporPatch {
  constructor(view, rootEl, vaporPayload) {
    this.view = view;
    this.rootEl = rootEl;
    this.payload = vaporPayload;
  }

  perform() {
    const fingerprint = this.payload[VAPOR_FINGERPRINT];
    const schema = this.payload[VAPOR_SCHEMA];
    const html = this.payload[VAPOR_HTML];
    const patch = this.payload[VAPOR_PATCH];

    let state = vaporStates.get(this.view.id);

    // First render or new fingerprint — full instantiation
    if (!state || state.fingerprint !== fingerprint) {
      if (!schema || !html) return false;

      state = new VaporState(this.view.id, fingerprint, schema);

      // Parse initial HTML into DOM
      const template = document.createElement("template");
      template.innerHTML = html;
      const fragment = template.content;

      // Build registry by walking schema against live DOM
      state.buildRegistry(fragment.firstElementChild || fragment);

      // Mount into the view's root element
      this.rootEl.textContent = "";
      while (fragment.firstChild) {
        this.rootEl.appendChild(fragment.firstChild);
      }

      // Re-build registry against the now-mounted DOM
      state.buildRegistry(this.rootEl.firstElementChild || this.rootEl);
      vaporStates.set(this.view.id, state);
    }

    // Apply incremental patch
    if (patch) {
      state.applyPatch(patch);
    }

    return true;
  }

  static clear(viewId) {
    vaporStates.delete(viewId);
  }
}

class VaporState {
  constructor(viewId, fingerprint, schema) {
    this.viewId = viewId;
    this.fingerprint = fingerprint;
    this.schema = schema;
    this.slotRegistry = new Map();
    this.branchRegistry = new Map();
    this.listRegistry = new Map();
    this.subtreeRegistry = new Map();
  }

  buildRegistry(rootEl) {
    this.slotRegistry.clear();
    this.branchRegistry.clear();
    this.listRegistry.clear();
    this.subtreeRegistry.clear();
    this._walkSchema(this.schema, rootEl);
  }

  applyPatch(patch) {
    if (patch.slots) this._applySlots(patch.slots);
    if (patch.branches) this._applyBranches(patch.branches);
    if (patch.lists) this._applyLists(patch.lists);
    if (patch.subtrees) this._applySubtrees(patch.subtrees);
  }

  // ── Schema walking / registry building ──

  _walkSchema(node, el) {
    if (!node || !el) return;

    switch (node.k) {
      case "el":
        this._walkElement(node, el);
        break;
      case "root":
        this._walkChildren(node.children || [], el);
        break;
      case "slot":
        this._registerSlot(node, el);
        break;
      case "branch":
        this._registerBranch(node, el);
        break;
      case "list":
        this._registerList(node, el);
        break;
      case "subtree":
        this._registerSubtree(node, el);
        break;
    }
  }

  _walkElement(node, el) {
    // Register dynamic attrs
    if (node.dyn_attrs) {
      for (const dyn of node.dyn_attrs) {
        this.slotRegistry.set(dyn.id, { type: "attr", node: el, attr: dyn.a });
      }
    }

    // Walk children matching schema children to DOM child nodes
    this._walkChildren(node.children || [], el);
  }

  _walkChildren(schemaChildren, parentEl) {
    // We need to walk DOM children in parallel with schema children.
    // Schema children describe the expected structure; DOM children
    // should match in order.
    let domIdx = 0;
    const domChildren = parentEl.childNodes;

    for (const child of schemaChildren) {
      if (child.k === "text") {
        // Static text — skip past it in DOM
        domIdx++;
      } else if (child.k === "slot") {
        // Dynamic text slot — the DOM node at this position is the text node
        const domNode = domChildren[domIdx];
        if (domNode) {
          this._registerSlot(child, domNode);
        }
        domIdx++;
      } else if (child.k === "el") {
        // Find next element node
        while (domIdx < domChildren.length && domChildren[domIdx].nodeType !== Node.ELEMENT_NODE) {
          domIdx++;
        }
        const domNode = domChildren[domIdx];
        if (domNode) {
          this._walkElement(child, domNode);
        }
        domIdx++;
      } else if (child.k === "branch") {
        // Branch occupies a comment anchor pair or a region
        this._registerBranch(child, parentEl, domIdx);
        // Skip past branch content in DOM
        domIdx = this._skipBranchNodes(parentEl, domIdx);
      } else if (child.k === "list") {
        this._registerList(child, parentEl, domIdx);
        domIdx = this._skipListNodes(parentEl, domIdx);
      } else if (child.k === "subtree") {
        while (domIdx < domChildren.length && domChildren[domIdx].nodeType !== Node.ELEMENT_NODE) {
          domIdx++;
        }
        this._registerSubtree(child, domChildren[domIdx]);
        domIdx++;
      }
    }
  }

  _registerSlot(node, domNode) {
    if (node.m === "text" || node.m === "html") {
      this.slotRegistry.set(node.id, { type: node.m, node: domNode });
    }
  }

  _registerBranch(node, parentEl, startIdx) {
    // For now, track the parent and the current active content region.
    // The initial active variant is determined by what the server rendered.
    this.branchRegistry.set(node.id, {
      schema: node,
      parentEl,
      startIdx: startIdx || 0,
      activeVariant: null,
      activeNodes: [],
    });
  }

  _registerList(node, parentEl, startIdx) {
    this.listRegistry.set(node.id, {
      schema: node,
      parentEl,
      startIdx: startIdx || 0,
      items: new Map(),
      order: [],
    });
  }

  _registerSubtree(node, el) {
    if (!el) return;
    const nested = new VaporState(this.viewId, null, node.schema || node);
    nested.buildRegistry(el);
    this.subtreeRegistry.set(node.id, nested);
  }

  _skipBranchNodes(parentEl, startIdx) {
    // Skip until we find a vapor branch end comment or run out of nodes
    const children = parentEl.childNodes;
    let i = startIdx;
    while (i < children.length) {
      const node = children[i];
      if (node.nodeType === Node.COMMENT_NODE && node.data && node.data.startsWith("vapor-branch-end:")) {
        return i + 1;
      }
      i++;
    }
    return i;
  }

  _skipListNodes(parentEl, startIdx) {
    const children = parentEl.childNodes;
    let i = startIdx;
    while (i < children.length) {
      const node = children[i];
      if (node.nodeType === Node.COMMENT_NODE && node.data && node.data.startsWith("vapor-list-end:")) {
        return i + 1;
      }
      i++;
    }
    return i;
  }

  // ── Patch application ──

  _applySlots(slots) {
    for (const [id, value] of Object.entries(slots)) {
      const slotId = typeof id === "string" && /^\d+$/.test(id) ? parseInt(id) : id;
      const entry = this.slotRegistry.get(slotId) || this.slotRegistry.get(id);
      if (!entry) continue;
      if (value === null || value === undefined) continue;

      switch (entry.type) {
        case "text":
          if (entry.node.nodeType === Node.TEXT_NODE) {
            if (entry.node.nodeValue !== value) {
              entry.node.nodeValue = value;
            }
          } else {
            if (entry.node.textContent !== value) {
              entry.node.textContent = value;
            }
          }
          break;

        case "html":
          if (entry.node.nodeType === Node.ELEMENT_NODE) {
            entry.node.innerHTML = value;
          }
          break;

        case "attr":
          setAttr(entry.node, entry.attr, value);
          break;
      }
    }
  }

  _applyBranches(branches) {
    for (const [id, branchPatch] of Object.entries(branches)) {
      const entry = this.branchRegistry.get(id);
      if (!entry) continue;

      const { active: newVariant, patch: innerPatch } = branchPatch;

      if (entry.activeVariant !== null && entry.activeVariant === newVariant) {
        // Same variant — patch in place if inner patch provided
        if (innerPatch) {
          // Find nested state for this branch and patch it
          const nestedKey = `branch:${id}`;
          const nested = this.subtreeRegistry.get(nestedKey);
          if (nested) {
            nested.applyPatch(innerPatch);
          }
        }
      } else {
        // Variant changed — need to swap subtree
        // For now, request the server to include HTML for the new variant
        const variantSchema = entry.schema.variants && entry.schema.variants[newVariant];
        if (variantSchema && variantSchema.html) {
          // Remove old branch nodes
          this._removeBranchContent(entry);

          // Insert new content
          const template = document.createElement("template");
          template.innerHTML = variantSchema.html;

          const newNodes = Array.from(template.content.childNodes);
          const anchor = entry.parentEl.childNodes[entry.startIdx];

          for (const node of newNodes) {
            if (anchor) {
              entry.parentEl.insertBefore(node, anchor);
            } else {
              entry.parentEl.appendChild(node);
            }
          }

          entry.activeNodes = newNodes;
          entry.activeVariant = newVariant;

          // Rebuild nested registry for new content
          if (variantSchema.k) {
            const nestedKey = `branch:${id}`;
            const nested = new VaporState(this.viewId, null, variantSchema);
            const rootNode = newNodes.find((n) => n.nodeType === Node.ELEMENT_NODE) || entry.parentEl;
            nested.buildRegistry(rootNode);
            this.subtreeRegistry.set(nestedKey, nested);
          }

          // Apply inner patch to new content
          if (innerPatch) {
            const nested = this.subtreeRegistry.get(`branch:${id}`);
            if (nested) nested.applyPatch(innerPatch);
          }
        }
      }
    }
  }

  _removeBranchContent(entry) {
    for (const node of entry.activeNodes || []) {
      if (node.parentNode) node.parentNode.removeChild(node);
    }
    entry.activeNodes = [];
  }

  _applyLists(lists) {
    for (const [id, ops] of Object.entries(lists)) {
      const entry = this.listRegistry.get(id);
      if (!entry) continue;

      for (const op of ops) {
        switch (op[0]) {
          case "insert":
            this._listInsert(entry, op[1], op[2], op[3]);
            break;
          case "update":
            this._listUpdate(entry, op[1], op[2]);
            break;
          case "move":
            this._listMove(entry, op[1], op[2]);
            break;
          case "remove":
            this._listRemove(entry, op[1]);
            break;
        }
      }
    }
  }

  _listInsert(entry, key, position, itemPatch) {
    const itemSchema = entry.schema.item;
    if (!itemSchema || !itemSchema.html) return;

    const template = document.createElement("template");
    template.innerHTML = itemSchema.html;
    const itemEl = template.content.firstElementChild;
    if (!itemEl) return;

    // Build item state
    const itemState = new VaporState(this.viewId, null, itemSchema);
    itemState.buildRegistry(itemEl);
    if (itemPatch) itemState.applyPatch(itemPatch);

    // Insert at position
    const children = Array.from(entry.parentEl.children);
    const refNode = children[entry.startIdx + position] || null;
    entry.parentEl.insertBefore(itemEl, refNode);

    // Track
    entry.items.set(key, { el: itemEl, state: itemState });
    entry.order.splice(position, 0, key);
  }

  _listUpdate(entry, key, itemPatch) {
    const item = entry.items.get(key);
    if (!item) return;
    item.state.applyPatch(itemPatch);
  }

  _listMove(entry, key, newPosition) {
    const item = entry.items.get(key);
    if (!item) return;

    // Remove from current position in order
    const oldIdx = entry.order.indexOf(key);
    if (oldIdx !== -1) entry.order.splice(oldIdx, 1);
    entry.order.splice(newPosition, 0, key);

    // Move DOM node
    const children = Array.from(entry.parentEl.children);
    const refNode = children[entry.startIdx + newPosition] || null;
    entry.parentEl.insertBefore(item.el, refNode);
  }

  _listRemove(entry, key) {
    const item = entry.items.get(key);
    if (!item) return;

    if (item.el.parentNode) {
      item.el.parentNode.removeChild(item.el);
    }

    entry.items.delete(key);
    const idx = entry.order.indexOf(key);
    if (idx !== -1) entry.order.splice(idx, 1);
  }

  _applySubtrees(subtrees) {
    for (const [id, patch] of Object.entries(subtrees)) {
      const nested = this.subtreeRegistry.get(id);
      if (nested) {
        nested.applyPatch(patch);
      }
    }
  }
}

function setAttr(el, key, value) {
  switch (key) {
    case "class":
      el.className = value;
      break;
    case "style":
      el.style.cssText = value;
      break;
    case "value":
      el.value = value;
      break;
    case "checked":
      el.checked = value === "true" || value === "checked" || value === true;
      break;
    case "disabled":
      el.disabled =
        value === "true" || value === "disabled" || value === "" || value === true;
      break;
    default:
      el.setAttribute(key, value);
  }
}
