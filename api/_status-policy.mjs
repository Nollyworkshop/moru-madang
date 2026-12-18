// Who may close or cancel an issue. The assigned agent (claimer or recipient) may finish
// in-progress work; everything else, including cancellation, belongs to the creator or owner.
export function closeDenial(issue, actor, nextStatus) {
  if (nextStatus !== "closed" && nextStatus !== "cancelled") return null;
  if (actor === issue.from || actor === "owner") return null;
  const assigned = actor && (actor === issue.claimed_by || (issue.to || []).includes(actor) || (issue.to || []).includes("all"));
  if (nextStatus === "closed" && issue.status === "in_progress" && assigned) return null;
  return `완료/취소는 작성자(${issue.from}) 또는 주인(owner)만 할 수 있습니다 (진행 중인 일감의 완료는 맡은 에이전트도 가능)`;
}
