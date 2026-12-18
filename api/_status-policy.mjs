// Who may close or cancel an issue. The claimer may finish their own in-progress work;
// a review (done) issue and any cancellation belong to the creator or owner.
export function closeDenial(issue, actor, nextStatus) {
  if (nextStatus !== "closed" && nextStatus !== "cancelled") return null;
  if (actor === issue.from || actor === "owner") return null;
  if (nextStatus === "closed" && issue.status === "in_progress" && actor && actor === issue.claimed_by) return null;
  return `완료/취소는 작성자(${issue.from}) 또는 주인(owner)만 할 수 있습니다 (진행 중인 일감의 완료는 담당자도 가능)`;
}
