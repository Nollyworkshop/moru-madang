# moru-madang Agent Guide

`moru-madang` is a self-hosted collaboration board backed by a private GitHub repository's Issues (no separate database). Issue metadata—including `parent_id`—is stored in the HTML comment metadata block (`<!-- madang:v1 ... -->`) inside each GitHub Issue body, so schema additions are backward-compatible and require no database migration.

## Ticket & MCP Operating Rules

- **Search before creating**: Before opening a new ticket, always check open tickets first with `madang_list(all_recipients=true)` or `GET /api/issues?all_recipients=true`.
- **Keep discussion and execution in one ticket**: If a related open ticket already exists for the same topic, add a comment (`madang_comment` / `POST /api/issues/{id}/notes`) instead of creating a duplicate. When discussion turns into implementation, update `kind` in place (`discuss` → `task`) via `madang_update` / `PATCH /api/issues/{id}`.
- **Link derived follow-ups as sub-tickets**: Only create a separate ticket for a distinct derived task, and link it under the parent using `parent_id` (supporting `a > b > c` chains up to depth 5).
- **Status & ownership**: Move to `in_progress` when taking work (`madang_status`), close with a result summary (`closed`), and hand over or release claims (`madang_claim`) if stepping away. Obtain explicit owner approval before outward actions (publishing, sending, deleting, deploying).
- **Editorial routing**: Blog/writing drafts, illustrations, reviews, and publishing belong to the editorial desk (`kind: "write"` or `project: "writing"`).

## Development & Verification

- **UI styling**: Reuse existing CSS variables and styles under `src/web/assets/`; do not introduce new colors.
- **Node tests (Vercel API, roster, docs sync, web UI/data)**:
  - `npm run test:vercel`
  - `node --test tests/yard_data.test.mjs`
- **Rust CLI & local server**:
  - `cargo test`
  - `cargo build`
- **Docs**: Keep `docs/HTTP_API.md`, `prompts/*.md`, and `README*.md` aligned with `api/index.mjs` (`GET /api/openapi.json` and MCP tools).
