// owner: projects catalog; allowed imports: none (pure helpers); forbidden imports: node fs/http and vercel handler internals; callers/tests: api/index.mjs, tests/vercel_api.test.mjs; verification: npm run test:vercel

const PROJECTS_REPO_PATH = "madang-projects.json";
const PROJECT_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_REGISTERED_PROJECTS = 200;

function normalizeProjectSlug(raw) {
  if (typeof raw !== "string") return null;
  const slug = raw.trim().toLowerCase();
  return PROJECT_SLUG_RE.test(slug) ? slug : null;
}

function fail400(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function sanitizeProjectList(input, { strict = true } = {}) {
  if (!Array.isArray(input)) {
    if (strict) throw fail400("projects는 문자열 배열이어야 합니다");
    return [];
  }
  const seen = new Set();
  for (const item of input) {
    let rawSlug = item;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      if (item.enabled === false) continue;
      rawSlug = item.slug ?? item.id;
    }
    const slug = normalizeProjectSlug(rawSlug);
    if (!slug) {
      if (strict) throw fail400("프로젝트 이름은 영문 소문자·숫자·._- 조합(최대 64자)이어야 합니다");
      continue;
    }
    seen.add(slug);
    if (seen.size > MAX_REGISTERED_PROJECTS) {
      if (strict) throw fail400(`등록할 수 있는 프로젝트는 최대 ${MAX_REGISTERED_PROJECTS}개입니다`);
      break;
    }
  }
  return Array.from(seen).sort();
}

function parseProjectsDocument(rawJson) {
  const data = rawJson && typeof rawJson === "object" ? rawJson : {};
  return {
    projects: sanitizeProjectList(data.projects, { strict: false }),
    updated_at: Number.isFinite(Number(data.updated_at)) ? Math.floor(Number(data.updated_at)) : 0,
    updated_by: typeof data.updated_by === "string" && data.updated_by.trim() ? data.updated_by.trim() : null,
  };
}

function mergeProjectSuggestions(registeredProjects = [], issues = []) {
  const out = new Set();
  for (const p of registeredProjects || []) {
    const slug = normalizeProjectSlug(p);
    if (slug) out.add(slug);
  }
  for (const issue of issues || []) {
    const slug = normalizeProjectSlug(issue?.project);
    if (slug) out.add(slug);
  }
  return Array.from(out).sort();
}

function openApiPaths() {
  return {
    "/api/projects": {
      get: {
        operationId: "getProjects",
        summary: "Get the registered project suggestion list synced to madang-projects.json (e.g. from HQ)",
        responses: { "200": { description: "{ ok, projects, updated_at, updated_by }" } },
      },
      put: {
        operationId: "replaceProjects",
        summary: "Replace the registered project list in madang-projects.json (used by HQ or owner to sync registered projects)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["projects"],
                properties: { projects: { type: "array", items: { type: ["string", "object"] } } },
              },
            },
          },
        },
        responses: { "200": { description: "{ ok, projects, updated_at, updated_by, unchanged? }" } },
      },
      post: {
        operationId: "addProjects",
        summary: "Add one or more project slugs to madang-projects.json without removing existing entries",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  project: { type: "string" },
                  projects: { type: "array", items: { type: ["string", "object"] } },
                },
              },
            },
          },
        },
        responses: { "200": { description: "{ ok, projects, updated_at, updated_by, unchanged? }" } },
      },
    },
  };
}

export function projectsCatalog() {
  return {
    PROJECTS_REPO_PATH,
    normalizeProjectSlug,
    sanitizeProjectList,
    parseProjectsDocument,
    mergeProjectSuggestions,
    openApiPaths,
  };
}
