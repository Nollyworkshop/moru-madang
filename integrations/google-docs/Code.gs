const INBOX = "===== 받은 일 =====";
const OUTBOX = "===== 보낸 답 =====";
const POSTED = "(마당에 올림)";
const RANGE_NAME = /^madang-outbox:(\d+):([\da-f-]{36})$/;

// Run from an owner-only standalone project, manually or via an authenticated callback.
function syncMadangDocs(phase) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error("Sync busy; retry after the current execution");
  try {
    const props = PropertiesService.getScriptProperties();
    const cooldownKey = phase === "start" || phase === "finish" ? `MADANG_LAST_SYNC_${phase.toUpperCase()}` : null;
    if (cooldownKey && Date.now() - Number(props.getProperty(cooldownKey) || 0) < 60000) {
      return true;
    }
    const origin = props.getProperty("MADANG_ORIGIN")?.replace(/\/$/, "");
    const links = JSON.parse(props.getProperty("MADANG_DOCS_LINKS") || "[]");
    if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin || "") ||
        !Array.isArray(links) || !links.length ||
        links.some(link => !/^[\w-]+$/.test(link?.documentId || "") ||
          typeof link.token !== "string" || !/^\S+$/.test(link.token)) ||
        new Set(links.map(link => link.documentId)).size !== links.length ||
        new Set(links.map(link => link.token)).size !== links.length) {
      throw new Error("Invalid MADANG_ORIGIN or MADANG_DOCS_LINKS");
    }
    const failures = [];
    links.forEach((link, index) => {
      try {
        const failed = syncMadangDocument(origin, link);
        if (failed.length) failures.push(`document ${index + 1}: replies ${failed.join(", ")}`);
      } catch {
        failures.push(`document ${index + 1}: sync interrupted`);
      }
    });
    if (failures.length) throw new Error(failures.join("; "));
    if (cooldownKey) props.setProperty(cooldownKey, String(Date.now()));
    return false;
  } finally {
    lock.releaseLock();
  }
}

// Optional fallback only when Gemini cannot invoke the web app.
function installMadangHourlyTrigger() {
  const minute = PropertiesService.getScriptProperties().getProperty("MADANG_GEMINI_MINUTE");
  if (!/^(?:[0-9]|[1-5][0-9])$/.test(minute || "")) {
    throw new Error("Set MADANG_GEMINI_MINUTE to 0–59");
  }
  if (ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === "syncMadangDocs")) {
    throw new Error("Remove the existing syncMadangDocs trigger before installing");
  }
  ScriptApp.newTrigger("syncMadangDocs").timeBased().everyHours(1)
    .nearMinute((Number(minute) + 40) % 60).create();
}

// Gemini calls this once at start and once after editing. Keep the key out of URLs.
function doPost(e) {
  const response = (ok, error, skipped) => ContentService.createTextOutput(JSON.stringify({ ok, error, skipped }))
    .setMimeType(ContentService.MimeType.JSON);
  const secret = PropertiesService.getScriptProperties().getProperty("MADANG_SYNC_KEY");
  let key, phase;
  try {
    ({ key, phase } = JSON.parse(e.postData.contents));
  } catch {
    return response(false, "unauthorized");
  }
  if (!secret || typeof key !== "string" || key !== secret) {
    return response(false, "unauthorized");
  }
  if (phase !== "start" && phase !== "finish") return response(false, "invalid_phase");
  try {
    const skipped = syncMadangDocs(phase);
    return response(true, undefined, skipped);
  } catch {
    return response(false, "sync_failed");
  }
}

function syncMadangDocument(origin, link) {
  const { documentId } = link;
  const inbox = formatMadangInbox(madangRequest(origin, link.token).inbox);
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
      const { ok } = madangRequest(origin, link.token, { ...entry.payload, ...entry.receipt });
      if (ok !== true) throw new Error("Missing receipt");
      requests.unshift({ insertText: { location: { index: entry.end }, text: ` ${POSTED}` } });
    } catch {
      failed.push(entry.number);
    }
  }
  if (section.inbox !== inbox) {
    if (section.inboxStart < section.inboxEnd) {
      requests.push({ deleteContentRange: { range: { startIndex: section.inboxStart, endIndex: section.inboxEnd } } });
    }
    if (inbox) requests.push({ insertText: { location: { index: section.inboxStart }, text: inbox } });
  }
  updateMadangDocument(doc, documentId, requests);
  return failed;
}

function madangRequest(origin, token, payload) {
  const options = {
    headers: { Authorization: `Bearer ${token}` },
    followRedirects: false,
    muteHttpExceptions: true,
  };
  if (payload) Object.assign(options, {
    method: "post", contentType: "application/json", payload: JSON.stringify(payload),
  });
  const response = UrlFetchApp.fetch(`${origin}/api/docs-sync`, options);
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
