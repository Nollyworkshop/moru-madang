// owner: public browser asset assembly; allowed imports: node:fs, node:path; forbidden imports: auth, storage and network; callers/tests: api/index.mjs, tests/*; verification: web UI and HTTP asset tests
import fs from "node:fs";
import path from "node:path";

const ASSETS_DIR = path.join(process.cwd(), "src", "web", "assets");
const bundles = {
  "yard.js": [
    "yard.js",
    "yard-rich-text.js",
    "yard-profiles.js",
    "yard-data.js",
    "yard-hierarchy.js",
    "yard-navigation.js",
    "yard-statistics.js",
    "yard-board.js",
    "yard-community.js",
    "yard-dialogs.js",
    "yard-issue-events.js",
    "yard-submit.js",
    "yard-profile-editor.js",
    "yard-profile-events.js",
    "yard-lifecycle.js",
  ],
  "yard.css": [
    "yard.css",
    "yard-board.css",
    "yard-card.css",
    "yard-drawer.css",
    "yard-actions.css",
    "yard-modal.css",
    "yard-community.css",
    "yard-lounge-tail.css",
    "yard-responsive.css",
    "yard-shell.css",
    "yard-sidebar.css",
    "yard-list.css",
    "yard-hierarchy.css",
    "yard-statistics.css",
    "yard-mobile.css",
  ],
};

export function readAsset(fileName) {
  const parts = bundles[fileName] || [fileName];
  return Buffer.concat(parts.map(part => fs.readFileSync(path.join(ASSETS_DIR, part))));
}
