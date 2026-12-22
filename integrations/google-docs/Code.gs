const INBOX = "===== 받은 일 =====";
const OUTBOX = "===== 보낸 답 =====";
const POSTED = "(마당에 올림)";
const STAMP = /^받은 일 갱신: [^\n]*\n/;
const RANGE_NAME = /^madang-outbox:(\d+):([\da-f-]{36})$/;
const ENTRY_LIMIT = 20;
// Posted answers kept at the bottom of a separate outbox document; older ones are pruned.
const KEEP_POSTED = 5;

// Run from an owner-only standalone project, manually or via a time-driven trigger.
function syncMadangDocs() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error("Sync busy; retry after the current execution");
  try {
    const props = PropertiesService.getScriptProperties();
    const origin = props.getProperty("MADANG_ORIGIN")?.replace(/\/$/, "");
    const links = JSON.parse(props.getProperty("MADANG_DOCS_LINKS") || "[]");
    const documentIds = Array.isArray(links)
      ? links.flatMap(link => [link?.documentId, link?.outboxDocumentId].filter(id => id !== undefined))
      : [];
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin || "") ||
        !Array.isArray(links) || !links.length ||
        links.some(link => !/^[\w-]+$/.test(link?.documentId || "") ||
          typeof link.token !== "string" || !/^\S+$/.test(link.token) ||
          (link.agent !== undefined && (typeof link.agent !== "string" || !/^[a-z][a-z0-9_-]{1,31}$/.test(link.agent))) ||
          (link.outboxDocumentId !== undefined && !/^[\w-]+$/.test(String(link.outboxDocumentId))) ||
          (link.inboxComments !== undefined &&
            !(Number.isInteger(link.inboxComments) && link.inboxComments >= 0 && link.inboxComments <= 100))) ||
        new Set(documentIds).size !== documentIds.length ||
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
  const { documentId, agent, outboxDocumentId } = link;
  const props = PropertiesService.getScriptProperties();
  const identity = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, origin + "\n" + (agent || "") + "\n" + link.token)
    .map(byte => (byte & 255).toString(16).padStart(2, "0")).join("");
  const stateKey = `MADANG_DOC_STATE_${documentId}`;
  const state = JSON.parse(props.getProperty(stateKey) || "{}");
  // A separate outbox document changes on its own, so its edit time joins the skip check.
  const times = [documentId, outboxDocumentId].filter(Boolean)
    .map(id => DriveApp.getFileById(id).getLastUpdated().getTime());
  const modified = times.length === 1 ? times[0] : times.join(":");
  const cursor = state.identity === identity && state.modified === modified ? state.cursor : undefined;
  const snapshot = madangRequest(origin, link.token, undefined, cursor, agent);
  if (snapshot.unchanged === true && cursor) {
    props.setProperty(stateKey, JSON.stringify({ identity, modified, cursor: snapshot.cursor }));
    return [];
  }
  const inbox = formatMadangInbox(snapshot.inbox, link.inboxComments);
  const stamp = `받은 일 갱신: ${Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm")} KST · ${snapshot.inbox.length}건\n`;

  const failed = [];
  let complete = true;
  if (outboxDocumentId) {
    const queue = publishMadangOutbox(origin, link, outboxDocumentId, readMadangQueue);
    updateMadangDocument(queue.doc, outboxDocumentId, queue.requests);
    failed.push(...queue.failed.map(number => `outbox document #${number}`));
    complete = queue.complete;
    if (!queue.failed.length) pruneMadangQueue(outboxDocumentId);
  }

  // The bridge document's own outbox section keeps working, so answers left there are not lost.
  const main = publishMadangOutbox(origin, link, documentId, readMadangSections);
  failed.push(...main.failed);
  const { section, requests } = main;
  // Rewrite only on content changes: a new time every run would defeat the unchanged skip.
  if (!STAMP.test(section.inbox) || section.inbox.replace(STAMP, "") !== inbox) {
    if (section.inboxStart < section.inboxEnd) {
      requests.push({ deleteContentRange: { range: { startIndex: section.inboxStart, endIndex: section.inboxEnd } } });
    }
    requests.push({ insertText: { location: { index: section.inboxStart }, text: stamp + inbox } });
  }
  updateMadangDocument(main.doc, documentId, requests);
  // Use the pre-read timestamp. Concurrent edits and our own writes are seen next tick.
  if (!failed.length && complete && main.complete && snapshot.cursor) {
    props.setProperty(stateKey, JSON.stringify({ identity, modified, cursor: snapshot.cursor }));
  }
  return failed;
}

// Posts the pending outbox entries of one document and returns the marker edits to apply.
function publishMadangOutbox(origin, link, documentId, read) {
  let doc = Docs.Documents.get(documentId);
  let section = read(doc);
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
    section = read(doc);
  }

  const requests = [];
  const failed = [];
  for (const entry of section.entries.slice(0, ENTRY_LIMIT)) {
    if (!entry.receipt) continue;
    try {
      const receipt = { key: entry.receipt.key, createdAt: entry.receipt.createdAt };
      const { ok } = madangRequest(origin, link.token, { ...entry.payload, ...receipt }, undefined, link.agent);
      if (ok !== true) throw new Error("Missing receipt");
      requests.unshift({ insertText: { location: { index: entry.end }, text: ` ${POSTED}` } });
    } catch {
      failed.push(entry.number);
    }
  }
  return { doc, section, requests, failed, complete: section.entries.length <= ENTRY_LIMIT };
}

// Keeps a separate outbox small: answers already on Madang are removed, the newest few kept.
function pruneMadangQueue(documentId) {
  const doc = Docs.Documents.get(documentId);
  const { posted } = readMadangQueue(doc);
  const stale = posted.slice(0, Math.max(0, posted.length - KEEP_POSTED));
  if (!stale.length) return;
  const requests = [];
  for (const block of stale) {
    for (const name of block.rangeNames) requests.push({ deleteNamedRange: { name } });
  }
  for (const block of stale.slice().reverse()) {
    requests.push({ deleteContentRange: { range: { startIndex: block.start, endIndex: block.end } } });
  }
  updateMadangDocument(doc, documentId, requests);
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

function formatMadangInbox(issues, commentLimit) {
  if (!Array.isArray(issues)) throw new Error("Missing inbox");
  const line = value => String(value).replace(/[\u0000-\u001f\u2028\u2029]+/g, " ").trim();
  // Prefix every content line so embedded headings cannot become section separators.
  const quote = value => String(value).split(/\r?\n/).map(row => `> ${row}\n`).join("");
  return issues.map(issue => {
    const comments = issue.comments || [];
    // Long threads make the bridge document too large to edit; optionally keep only the latest.
    const shown = Number.isInteger(commentLimit) ? comments.slice(Math.max(0, comments.length - commentLimit)) : comments;
    const skipped = comments.length - shown.length;
    return `#${issue.id} ${line(issue.title)} (${line(issue.kind)}, ${line(issue.to.join(", "))})\n` +
      (issue.body ? `본문:\n${quote(issue.body)}` : "") +
      (skipped ? `(이전 댓글 ${skipped}개 생략)\n` : "") +
      shown.map(comment => `댓글 (${line(comment.author)}):\n${quote(comment.body)}`).join("") + "\n";
  }).join("");
}

function readMadangLines(doc) {
  return doc.body.content.filter(node => !node.sectionBreak).map(node => {
    const runs = node.paragraph?.elements;
    const text = runs?.map(run => run.textRun?.content ?? "").join("");
    return { start: node.startIndex, text, plain: runs?.every(run => run.textRun) };
  });
}

function readMadangSections(doc) {
  const lines = readMadangLines(doc);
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
  return {
    inboxStart: received.start + received.text.length,
    inboxEnd: sent.start,
    inbox: contents.slice(1).map(line => line.text).join(""),
    ...parseMadangOutbox(outbox, doc),
  };
}

// A separate outbox document: entries after an optional outbox heading, else the whole body.
function readMadangQueue(doc) {
  const lines = readMadangLines(doc);
  const sentIndex = lines.findIndex(line => line.text?.trim() === OUTBOX);
  const outbox = lines.slice(sentIndex + 1);
  if (!outbox.every(line => line.plain && line.text.endsWith("\n"))) {
    throw new Error("Use plain paragraphs in the outbox document");
  }
  return parseMadangOutbox(outbox, doc);
}

function parseMadangOutbox(outbox, doc) {
  const receipts = readMadangReceipts(doc.namedRanges || {});
  const last = outbox.at(-1);
  // The final newline of a document cannot be deleted.
  const bodyEnd = last ? last.start + last.text.length - 1 : 0;
  const blocks = [];
  let active;
  for (const row of outbox) {
    const header = row.text.match(/^( *)(#(?:[1-9]\d*|새글))(?=\s|$)/);
    if (header) {
      if (active) blocks.push(active);
      active = { blockStart: row.start, start: row.start + header[1].length, marker: header[2], text: "", end: row.start };
      active.text = row.text.slice(header[0].length);
    } else if (active) {
      active.text += row.text;
    }
    if (active && row.text.trim()) active.end = row.start + row.text.trimEnd().length;
  }
  if (active) blocks.push(active);
  const entries = [];
  const posted = [];
  blocks.forEach((block, index) => {
    const text = block.text.trim();
    if (!text) return;
    if (text.endsWith(POSTED)) {
      const next = blocks[index + 1];
      posted.push({
        start: block.blockStart,
        end: next ? next.blockStart : bodyEnd,
        rangeNames: receipts.get(block.start)?.names || [],
      });
      return;
    }
    const number = entries.length + 1;
    const base = { start: block.start, end: block.end, number, receipt: receipts.get(block.start) };
    if (block.marker === "#새글") {
      const [title, ...body] = text.split("\n");
      entries.push({ ...base, payload: { title, body: body.join("\n").trim() } });
    } else {
      entries.push({ ...base, payload: { id: Number(block.marker.slice(1)), body: text } });
    }
  });
  return { entries, posted };
}

function readMadangReceipts(namedRanges) {
  const receipts = new Map();
  for (const [name, group] of Object.entries(namedRanges)) {
    const match = name.match(RANGE_NAME);
    if (!match) continue;
    for (const range of group.namedRanges) {
      const anchor = range.ranges[0]?.startIndex;
      if (anchor === undefined) continue;
      if (!receipts.has(anchor)) receipts.set(anchor, { key: match[2], createdAt: Number(match[1]), names: [] });
      const { names } = receipts.get(anchor);
      if (!names.includes(name)) names.push(name);
    }
  }
  return receipts;
}
