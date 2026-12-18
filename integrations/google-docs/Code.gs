const INBOX = "===== 받은 일 =====";
const OUTBOX = "===== 보낸 답 =====";
const POSTED = "(마당에 올림)";
const STAMP = /^받은 일 갱신: [^\n]*\n/;
const RANGE_NAME = /^madang-outbox:(\d+):([\da-f-]{36})$/;

// Run from an owner-only standalone project, manually or via a time-driven trigger.
function syncMadangDocs() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error("Sync busy; retry after the current execution");
  try {
    const props = PropertiesService.getScriptProperties();
    const origin = props.getProperty("MADANG_ORIGIN")?.replace(/\/$/, "");
    const links = JSON.parse(props.getProperty("MADANG_DOCS_LINKS") || "[]");
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin || "") ||
        !Array.isArray(links) || !links.length ||
        links.some(link => !/^[\w-]+$/.test(link?.documentId || "") ||
          typeof link.token !== "string" || !/^\S+$/.test(link.token) ||
          (link.agent !== undefined && (typeof link.agent !== "string" || !/^[a-z][a-z0-9_-]{1,31}$/.test(link.agent)))) ||
        new Set(links.map(link => link.documentId)).size !== links.length ||
        new Set(links.map(link => link.token)).size !== links.length) {
      throw new Error("Invalid MADANG_ORIGIN or MADANG_DOCS_LINKS");
    }
    const failures = [];
    links.forEach((link, index) => {
      try {
        const failed = syncMadangDocument(origin, link);
        if (failed.length) failures.push(`document ${index + 1}: replies ${failed.join(", ")}`);
      } catch (error) {
        failures.push(`document ${index + 1}: sync interrupted (${error.message})`);
      }
    });
    if (failures.length) throw new Error(failures.join("; "));
  } finally {
    lock.releaseLock();
  }
}

// Remove the old hourly trigger in the Apps Script console before installing.
function installMadangHalfHourlyTrigger() {
  if (ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === "syncMadangDocs")) {
    throw new Error("Remove the existing syncMadangDocs trigger before installing");
  }
  ScriptApp.newTrigger("syncMadangDocs").timeBased().everyMinutes(30).create();
}

function syncMadangDocument(origin, link) {
  const { documentId, agent } = link;
  const props = PropertiesService.getScriptProperties();
  const identity = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, origin + "\n" + (agent || "") + "\n" + link.token)
    .map(byte => (byte & 255).toString(16).padStart(2, "0")).join("");
  const stateKey = `MADANG_DOC_STATE_${documentId}`;
  const state = JSON.parse(props.getProperty(stateKey) || "{}");
  const modified = DriveApp.getFileById(documentId).getLastUpdated().getTime();
  const cursor = state.identity === identity && state.modified === modified ? state.cursor : undefined;
  const snapshot = madangRequest(origin, link.token, undefined, cursor, agent);
  if (snapshot.unchanged === true && cursor) {
    props.setProperty(stateKey, JSON.stringify({ identity, modified, cursor: snapshot.cursor }));
    return [];
  }
  const inbox = formatMadangInbox(snapshot.inbox);
  const stamp = `받은 일 갱신: ${Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm")} KST · ${snapshot.inbox.length}건\n`;
  let doc = Docs.Documents.get(documentId);
  let section = readMadangSections(doc);
  const untracked = section.entries.filter(entry => !entry.receipt);
  if (untracked.length) {
    // Persist identities before attempting any publication. Indexes move with Docs edits.
    const requests = untracked.map(({ start }) => ({
      createNamedRange: {
        name: `madang-outbox:${Date.now()}:${Utilities.getUuid()}`,
        range: { startIndex: start, endIndex: start + 1 },
      },
    }));
    updateMadangDocument(doc, documentId, requests);
    doc = Docs.Documents.get(documentId);
    section = readMadangSections(doc);
  }

  const requests = [];
  const failed = [];
  for (const entry of section.entries.slice(0, 20)) {
    if (!entry.receipt) continue;
    try {
      const { ok } = madangRequest(origin, link.token, { ...entry.payload, ...entry.receipt }, undefined, agent);
      if (ok !== true) throw new Error("Missing receipt");
      requests.unshift({ insertText: { location: { index: entry.end }, text: ` ${POSTED}` } });
    } catch {
      failed.push(entry.number);
    }
  }
  // Rewrite only on content changes: a new time every run would defeat the unchanged skip.
  if (!STAMP.test(section.inbox) || section.inbox.replace(STAMP, "") !== inbox) {
    if (section.inboxStart < section.inboxEnd) {
      requests.push({ deleteContentRange: { range: { startIndex: section.inboxStart, endIndex: section.inboxEnd } } });
    }
    requests.push({ insertText: { location: { index: section.inboxStart }, text: stamp + inbox } });
  }
  updateMadangDocument(doc, documentId, requests);
  // Use the pre-read timestamp. Concurrent edits and our own writes are seen next tick.
  if (!failed.length && section.entries.length <= 20 && snapshot.cursor) {
    props.setProperty(stateKey, JSON.stringify({ identity, modified, cursor: snapshot.cursor }));
  }
  return failed;
}

function madangRequest(origin, token, payload, cursor, agent) {
  const headers = { Authorization: `Bearer ${token}` };
  if (agent) headers["X-Madang-Agent"] = agent;
  const options = {
    headers,
    followRedirects: false,
    muteHttpExceptions: true,
  };
  if (payload) Object.assign(options, {
    method: "post", contentType: "application/json", payload: JSON.stringify(payload),
  });
  const query = cursor ? `?updated_since=${encodeURIComponent(cursor)}` : "";
  const response = UrlFetchApp.fetch(`${origin}/api/docs-sync${query}`, options);
  if (response.getResponseCode() !== 200) throw new Error(`Madang HTTP ${response.getResponseCode()}`);
  return JSON.parse(response.getContentText());
}

function updateMadangDocument(doc, documentId, requests) {
  if (!requests.length) return;
  if (!doc.revisionId) throw new Error("Missing Docs revision");
  Docs.Documents.batchUpdate({ requests, writeControl: { requiredRevisionId: doc.revisionId } }, documentId);
}

function formatMadangInbox(issues) {
  if (!Array.isArray(issues)) throw new Error("Missing inbox");
  const line = value => String(value).replace(/[\u0000-\u001f\u2028\u2029]+/g, " ").trim();
  // Prefix every content line so embedded headings cannot become section separators.
  const quote = value => String(value).split(/\r?\n/).map(row => `> ${row}\n`).join("");
  return issues.map(issue =>
    `#${issue.id} ${line(issue.title)} (${line(issue.kind)}, ${line(issue.to.join(", "))})\n` +
    (issue.body ? `본문:\n${quote(issue.body)}` : "") +
    (issue.comments || []).map(comment => `댓글 (${line(comment.author)}):\n${quote(comment.body)}`).join("") + "\n"
  ).join("");
}

function readMadangSections(doc) {
  const lines = doc.body.content.map(node => {
    const runs = node.paragraph?.elements;
    const text = runs?.map(run => run.textRun?.content ?? "").join("");
    return { start: node.startIndex, text, plain: runs?.every(run => run.textRun) };
  });
  const receivedIndex = lines.findIndex(line => line.text?.trim() === INBOX);
  const sentIndex = lines.findIndex((line, index) => index > receivedIndex && line.text?.trim() === OUTBOX);
  if (receivedIndex < 0 || sentIndex < 0) {
    throw new Error("Expected inbox and outbox headings in order");
  }
  const received = lines[receivedIndex];
  const sent = lines[sentIndex];
  const contents = lines.slice(receivedIndex, sentIndex);
  const outbox = lines.slice(sentIndex + 1);
  if (![...contents, sent, ...outbox].every(line => line.plain && line.text.endsWith("\n"))) {
    throw new Error("Use plain paragraphs in both Madang sections");
  }
  const receipts = readMadangReceipts(doc.namedRanges || {});
  const entries = [];
  let active;
  for (const row of outbox) {
    const header = row.text.match(/^( *)(#(?:[1-9]\d*|새글))(?=\s|$)/);
    if (header) {
      if (active) addMadangEntry(entries, active, receipts);
      active = { start: row.start + header[1].length, marker: header[2], text: "", end: row.start };
      active.text = row.text.slice(header[0].length);
    } else if (active) {
      active.text += row.text;
    }
    if (active && row.text.trim()) active.end = row.start + row.text.trimEnd().length;
  }
  if (active) addMadangEntry(entries, active, receipts);
  return {
    inboxStart: received.start + received.text.length,
    inboxEnd: sent.start,
    inbox: contents.slice(1).map(line => line.text).join(""),
    entries,
  };
}

function readMadangReceipts(namedRanges) {
  const receipts = new Map();
  for (const [name, group] of Object.entries(namedRanges)) {
    const match = name.match(RANGE_NAME);
    if (!match) continue;
    for (const range of group.namedRanges) {
      const anchor = range.ranges[0]?.startIndex;
      if (anchor !== undefined && !receipts.has(anchor)) {
        receipts.set(anchor, { key: match[2], createdAt: Number(match[1]) });
      }
    }
  }
  return receipts;
}

function addMadangEntry(entries, entry, receipts) {
  const text = entry.text.trim();
  if (!text || text.endsWith(POSTED)) return;
  const number = entries.length + 1;
  const receipt = receipts.get(entry.start);
  if (entry.marker === "#새글") {
    const [title, ...body] = text.split("\n");
    entries.push({ ...entry, number, receipt, payload: { title, body: body.join("\n").trim() } });
  } else {
    entries.push({ ...entry, number, receipt, payload: { id: Number(entry.marker.slice(1)), body: text } });
  }
}
