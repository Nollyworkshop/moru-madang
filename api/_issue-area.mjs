// Which tab an issue belongs to. The web UI reads this from IssueView.area instead of deciding itself.
// Same rule as `Issue::area` in src/area.rs. The leading underscore keeps Vercel from serving this file.
const EDITORIAL_KINDS = new Set(["write", "stats"]);
const EDITORIAL_PROJECTS = new Set(["writing", "blog"]);

export function issueArea({ kind, project }) {
  if (kind === "chat") return "lounge";
  return EDITORIAL_KINDS.has(kind) || EDITORIAL_PROJECTS.has(project) ? "editorial" : "board";
}
