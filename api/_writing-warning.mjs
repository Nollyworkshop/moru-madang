import { issueArea } from "./_issue-area.mjs";

const WRITING_TITLE_RE = /편집국|블로그|글감|초안|원고|발행|삽화|\bblog\b|\bdraft\b/i;
const WRITING_RULE = "블로그·글 초안·발행·검토는 kind:write(또는 project:writing)";

// Non-blocking hint for a new issue that reads like writing work but would land on the board.
export function writingWarning(title, issue) {
  if (issueArea(issue) !== "board" || !WRITING_TITLE_RE.test(title)) return {};
  return { warning: `글 관련 티켓으로 보이는데 일감 보드로 올라갔어요. ${WRITING_RULE}로 만들어야 편집국에 올라가요.` };
}
