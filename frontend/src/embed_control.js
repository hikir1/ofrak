// Generic postMessage control surface for a host page that embeds the OFRAK GUI
// in a same-origin iframe. All commands are DISPLAY reads — they move the
// selection, expand/scroll the tree, or refresh a resource's client-side cache.
// None of them POST a mutation to the OFRAK backend, so they cannot change
// binary state. The module is inert unless a same-origin embedder sends an
// `ofrak-embed`-tagged message (loaded at the normal origin root, with no
// parent frame, nothing happens beyond a one-shot "ready" post that goes
// nowhere).
//
// Why it lives here and is installed from App.svelte: the id->RemoteResource map
// (`resources`) is component-local to App.svelte, while the stores are module
// level. We take every handle as a parameter so this module imports nothing
// OFRAK-specific (only `get` from svelte/store) and reads as a self-contained,
// generic capability — App.svelte is the single place that knows both sides.

import { get } from "svelte/store";

const SOURCE = "ofrak-embed"; // tag so we ignore unrelated postMessage traffic

/**
 * Install the embed-control surface.
 *
 * @param {object} h handles supplied by App.svelte
 * @param {(id:string)=>any} h.resourceFor look up a RemoteResource by id (App's `resources`)
 * @param {import('svelte/store').Writable<string|undefined>} h.selected the `selected` store
 * @param {import('svelte/store').Writable<Record<string,any>>} h.resourceNodeDataMap the tree-node store
 * @returns {() => void} uninstall fn (unused when installed from the root component)
 */
export function installEmbedControl(h) {
  // --- command implementations, each built on existing OFRAK primitives ------

  // Select/open a resource. App.svelte's `$: if ($selected ...)` block does the
  // rest (sets selectedResource, updates #hash, etc.). If the resource isn't
  // loaded into the tree yet (a deep node no ancestor has expanded), report it
  // so a host could fall back to a #hash load (OFRAK's ancestry loader).
  function select(resource_id) {
    if (!h.resourceFor(resource_id)) {
      return { ok: false, error: "resource not loaded", needsHashLoad: true };
    }
    h.selected.set(resource_id);
    return { ok: true, selected: resource_id };
  }

  // Expand/collapse a tree node = flip its `.collapsed` flag in the store the
  // node reads. Create the entry if the node hasn't mounted yet, so a pre-emptive
  // expand sticks (ResourceTreeNode's reactive block won't overwrite a defined
  // value).
  function setCollapsed(resource_id, collapsed) {
    h.resourceNodeDataMap.update((m) => {
      if (!m[resource_id]) m[resource_id] = {};
      m[resource_id].collapsed = collapsed;
      return m;
    });
    return { ok: true };
  }

  // Scroll the resource's tree row into view. The tree button carries
  // id={selfId}, so a plain DOM lookup finds it.
  function scrollTo(resource_id) {
    const el = document.getElementById(resource_id);
    if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return { ok: true, scrolled: !!el };
  }

  // Re-sync a node the embedder changed out-of-band (e.g. an automation driving
  // the OFRAK backend over HTTP) AND every already-expanded descendant, so the
  // whole VISIBLE subtree updates in place — never a reload. A deep recursive
  // unpack changes many nodes; we walk the on-screen ones. Brand-new,
  // never-expanded children are NOT walked: they have no client cache yet and
  // fetch fresh when first expanded, so they can't be stale.
  //
  // For each node in the walk:
  //   1. get_latest_model() refetches tags/caption/attributes
  //   2. flush_cache() drops the stale get_children()/get_data caches
  //   3. reassign the node's childrenPromise (what ResourceTreeNode awaits) +
  //      .update() to notify → the {#await} re-runs and refreshed children render
  // We descend only into children whose node entry is EXPANDED (collapsed ===
  // false), bounding the work to what's actually rendered.
  async function refresh(resource_id) {
    if (!h.resourceFor(resource_id)) {
      return { ok: false, error: "resource not loaded" };
    }
    const queue = [resource_id];
    const seen = new Set();
    let count = 0;
    while (queue.length) {
      const id = queue.shift();
      if (seen.has(id)) continue;
      seen.add(id);
      const res = h.resourceFor(id);
      if (!res) continue;
      try {
        await res.get_latest_model();
        await res.flush_cache();
      } catch (e) {
        continue; // node gone / refetch failed — skip it, keep walking the rest
      }
      let children = [];
      try {
        children = await res.get_children();
      } catch (e) {
        children = [];
      }
      // Resolve to the already-fetched array so the {#await} renders without a gap.
      const childrenPromise = Promise.resolve(children);
      h.resourceNodeDataMap.update((m) => {
        if (m[id]) {
          m[id].childrenPromise = childrenPromise;
          m[id].lastModified = true; // OFRAK's "just changed" underline
        }
        return m;
      });
      count += 1;
      // Recurse into children that are currently expanded (visible subtree only).
      const map = get(h.resourceNodeDataMap);
      for (const child of children) {
        const cid = child.get_id(); // the tree-node key (ResourceTreeNode `selfId`)
        const node = map[cid];
        if (node && node.collapsed === false) queue.push(cid);
      }
    }
    return { ok: true, refreshed: resource_id, nodes: count };
  }

  // Read the current selection (so an embedder can orient before acting).
  function getState() {
    const id = get(h.selected) ?? null;
    const res = id ? h.resourceFor(id) : undefined;
    return {
      ok: true,
      selected_resource_id: id,
      caption: res?.get_caption?.() ?? null,
    };
  }

  async function dispatch(command, args) {
    const id = args?.resource_id;
    switch (command) {
      case "select":
        return select(id);
      case "expand":
        return setCollapsed(id, false);
      case "collapse":
        return setCollapsed(id, true);
      case "scrollTo":
        return scrollTo(id);
      case "refresh":
        return refresh(id);
      case "getState":
        return getState();
      default:
        return { ok: false, error: `unknown command: ${command}` };
    }
  }

  // --- message plumbing ------------------------------------------------------
  async function onMessage(event) {
    if (event.origin !== window.location.origin) return; // same-origin only
    const d = event.data;
    if (!d || d.source !== SOURCE || !d.command) return; // our protocol only
    let result;
    try {
      result = await dispatch(d.command, d.args || {});
    } catch (e) {
      result = { ok: false, error: String(e) };
    }
    // Reply only when the caller asked for correlation (carried an id).
    if (d.id && event.source) {
      event.source.postMessage(
        {
          source: SOURCE,
          type: "reply",
          id: d.id,
          ok: result.ok !== false,
          result,
          error: result.error,
        },
        event.origin
      );
    }
  }

  window.addEventListener("message", onMessage);
  // Handshake: tell the parent the control surface is live. A host waits for
  // this before driving the GUI, and it doubles as a signal that the GUI has
  // finished loading. Skipped when there is no embedding parent.
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ source: SOURCE, type: "ready" }, "*");
  }
  return () => window.removeEventListener("message", onMessage);
}
