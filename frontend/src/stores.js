import { animals, otherColors } from "./animals.js";

import { writable } from "svelte/store";

// Currently selected resource ID
export const selected = writable(undefined);

// Currently selected resource object
export const selectedResource = writable(undefined);

// Currently selected project ID
export const selectedProject = writable(undefined);

// User-generated OFRAK script (array of lines)
export const script = writable([]);

// Directory the SPA was served from, with no trailing slash. At the origin
// root this is "" (so API calls stay "/<route>", unchanged); when the GUI is
// served under a subpath (e.g. behind a reverse proxy at "/some/prefix/") this
// is that prefix, so API calls become "<prefix>/<route>" and resolve correctly.
// Computed from location on load rather than persisted, so each deployment
// picks the right base regardless of any stored value.
function servedBase() {
  if (typeof window === "undefined") {
    return "";
  }
  return window.location.pathname.replace(/\/[^/]*$/, "");
}

export function loadSettings(forceReset) {
  const defaultSettings = {
    background: "#000000",
    foreground: "#ffffff",
    selected: otherColors[0],
    highlight: otherColors[1],
    comment: "#eb8e5b",
    lastModified: "#dc4e47",
    allModified: "#fdb44e",
    accentText: animals[1].color,
    colors: otherColors, // animals.map(a => a.color).concat(otherColors),

    experimentalFeatures: false,

    showDevSettings: false,
    // Points the OFRAK frontend to a separate backend server. When empty, uses
    // the same host, port, and base path as the frontend (see servedBase).
    backendUrl: servedBase(),
  };

  if (forceReset) {
    return defaultSettings;
  }
  try {
    const prevSettings =
      JSON.parse(window.localStorage.getItem("settings")) || defaultSettings;
    // allows fields in defaultSettings which don't exist in prevSettings (i.e. a new setting has
    // been introduced since user saved their own settings) to still be populated, with default.
    const merged = { ...defaultSettings, ...prevSettings };
    // A previously-saved empty backendUrl means "auto" — resolve it to where
    // the frontend is served from now (which may differ from where it was
    // saved, e.g. a different reverse-proxy prefix), rather than the root.
    if (!merged.backendUrl) {
      merged.backendUrl = servedBase();
    }
    return merged;
  } catch {
    return defaultSettings;
  }
}

export let settings = writable(loadSettings());

export let resourceNodeDataMap = writable({});

export let dataLength = writable(undefined);
