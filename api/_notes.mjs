// owner: paged repository comment feed; allowed imports: none; forbidden imports: mutation and auth modules;
// callers/tests: api/index.mjs and tests/vercel_notes.test.mjs; verification: npm run test:vercel.
export async function fetchChangedNotes(query, { sinceQuery, fail, fetchGitHub, decodeComment, toIssue }) {
  const since = sinceQuery(query.get("updated_since"));
  if (!since) fail(400, "updated_since is required");
  const pageNumber = Number(query.get("page") ?? 1);
  const limit = Number(query.get("per_page") ?? 100);
  if (![pageNumber, limit].every(n => Number.isSafeInteger(n) && n > 0) || limit > 100) {
    fail(400, "Invalid paging parameters");
  }
  const raw = await fetchGitHub(`/issues/comments?sort=updated&direction=asc&per_page=${limit}&page=${pageNumber}` + since);
  const parents = new Map();
  const comments = [];
  for (const note of raw) {
    const id = Number(note.issue_url?.match(/\/issues\/(\d+)$/)?.[1]);
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(note.id)) fail(502, "Invalid issue comment");
    if (!parents.has(id)) {
      const gh = await fetchGitHub(`/issues/${id}`);
      if (gh.pull_request) parents.set(id, null);
      else {
        const issue = toIssue(gh);
        const { title, from, to, kind, status, priority, project, claimed_by, html_url } = issue;
        parents.set(id, { id, title, from, to, kind, status, priority, project, claimed_by, html_url });
      }
    }
    const issue = parents.get(id);
    if (issue) comments.push({ comment: decodeComment(note), issue });
  }
  return { ok: true, comments, has_more: raw.length === limit };
}
