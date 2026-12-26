import assert from "node:assert/strict";
import test from "node:test";
import { AgentSession, CompactionSummaryMessageComponent, CustomMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { createTui } from "./tui.ts";
import { stripTerminalSequences } from "../src/format.ts";

function history() {
  const tui = createTui();
  const { sessionManager, chat } = tui;
  const first = sessionManager.appendMessage({ role: "user", content: "old request", timestamp: 1 });
  const kept = sessionManager.appendMessage({ role: "user", content: "recent request", timestamp: 2 });
  const texts = () => chat.children.flatMap((item) => {
    if (item instanceof CompactionSummaryMessageComponent || item instanceof CustomMessageComponent) item.setExpanded(true);
    if (!(item instanceof UserMessageComponent || item instanceof CompactionSummaryMessageComponent || item instanceof CustomMessageComponent)) return [];
    return stripTerminalSequences(item.render(100).join("\n")).match(/\w+ (?:request|summary|branch|note)/g) ?? [];
  });
  return { ...tui, texts, first, kept };
}

test("transcript keeps the full active branch across compaction, reload, and tree navigation", async (t) => {
  const { load, mode, document, sessionManager, texts, first, kept } = history();
  t.after(load().shutdown);
  mode.renderInitialMessages();
  assert.deepEqual(texts(), ["old request", "recent request"]);

  sessionManager.appendCompaction("first summary", kept, 1000);
  const contextBefore = structuredClone(sessionManager.buildSessionContext());
  const entriesBefore = structuredClone(sessionManager.getEntries());
  await mode.handleEvent({
    type: "compaction_end", reason: "manual", result: { summary: "first summary", tokensBefore: 1000 },
  });
  assert.deepEqual(texts(), ["old request", "recent request", "first summary"]);
  assert.doesNotMatch(stripTerminalSequences(document.render(100).join("\n")), /earlier messages compacted/i);
  mode.rebuildChatFromMessages();
  assert.deepEqual(texts(), ["old request", "recent request", "first summary"]);
  assert.deepEqual(sessionManager.buildSessionContext(), contextBefore);
  assert.deepEqual(sessionManager.getEntries(), entriesBefore);
  assert.equal(contextBefore.messages.some((message) => message.role === "user" && message.content === "old request"), false);

  sessionManager.appendMessage({ role: "user", content: "newest request", timestamp: 3 });
  sessionManager.appendCompaction("second summary", null, 2000);
  await mode.handleEvent({
    type: "compaction_end", reason: "threshold", result: { summary: "second summary", tokensBefore: 2000 },
  });
  const expected = ["old request", "recent request", "first summary", "newest request", "second summary"];
  assert.deepEqual(texts(), expected);
  mode.rebuildChatFromMessages();
  assert.deepEqual(texts(), expected);

  sessionManager.branch(first);
  sessionManager.appendMessage({ role: "user", content: "other branch", timestamp: 4 });
  mode.rebuildChatFromMessages();
  assert.deepEqual(texts(), ["old request", "other branch"]);
  sessionManager.newSession();
  mode.rebuildChatFromMessages();
  assert.deepEqual(texts(), []);
});

test("a compaction appended at a turn boundary keeps the history once", async (t) => {
  const { load, mode, sessionManager, texts, kept } = history();
  t.after(load().shutdown);
  mode.renderInitialMessages();
  const compaction = sessionManager.getEntry(sessionManager.appendCompaction("boundary summary", kept, 1000))!;
  const chained = sessionManager.getEntry(sessionManager.appendCustomMessageEntry("note", "after note", true))!;
  // Pi emits all entries from a boundary in order, without waiting between them.
  await Promise.all([
    mode.handleEvent({ type: "entry_appended", entry: compaction }),
    mode.handleEvent({ type: "entry_appended", entry: chained }),
  ]);
  assert.deepEqual(texts(), ["old request", "recent request", "boundary summary", "after note"]);
});

test("by default usage stays out of chat live and on replay without hiding totals or enabled reasoning warnings", async (t) => {
  const { load, mode, chat, sessionManager, settingsManager } = createTui();
  const before = structuredClone(settingsManager.getSettings());
  const notices = settingsManager.getNotices();
  t.after(load().shutdown);
  let footerUpdates = 0;
  mode.footer.invalidate = () => { footerUpdates++; };
  const usage = {
    input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 3 },
  };
  for (const kind of ["cache_warm", "subagent"]) {
    const entry = sessionManager.appendUsage(kind, "provider", "model", usage);
    await mode.handleEvent({ type: "entry_appended", entry });
  }
  assert.equal(footerUpdates, 2);
  assert.equal(chat.children.length, 0);
  mode.rebuildChatFromMessages();
  assert.equal(chat.children.length, 0);
  assert.deepEqual(sessionManager.getBranch().map((entry) => entry.type === "usage" && entry.kind), ["cache_warm", "subagent"]);
  assert.deepEqual(sessionManager.buildSessionContext().messages, []);
  const stats = AgentSession.prototype.getSessionStats.call({ sessionManager, getContextUsage() {} } as unknown as AgentSession);
  assert.equal(stats.tokens.total, 30);
  assert.equal(stats.cost, 6);
  mode.maybeShowThinkingDropNotice({
    diagnostics: [{ type: "openai_input_transformations", details: { transformations: [{ type: "reasoning", reason: "prefix_mismatch" }] } }],
  });
  assert.match(chat.render(100).join("\n"), /OpenAI dropped 1 reasoning item: prefix_mismatch/);
  assert.deepEqual(settingsManager.getSettings(), before);
  assert.deepEqual(settingsManager.getNotices(), notices);
});

test("Pi notice settings control cache and compaction costs in compact chat", async (t) => {
  const { load, mode, document, sessionManager, settingsManager } = createTui();
  t.after(load().shutdown);
  const usage = {
    input: 30_000, output: 5, cacheRead: 1, cacheWrite: 0, totalTokens: 30_006,
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 3 },
  };
  const screen = () => stripTerminalSequences(document.render(100).join("\n"));
  const warm = sessionManager.appendUsage("cache_warm", "provider", "model", usage);
  sessionManager.appendMessage({
    role: "assistant", content: [{ type: "text", text: "reply" }], provider: "provider",
    api: "openai-completions", model: "model", timestamp: Date.now(), usage, stopReason: "stop",
  });
  sessionManager.appendCompaction("summary", null, usage.totalTokens, undefined, false, usage);
  mode.rebuildChatFromMessages();
  assert.doesNotMatch(screen(), /Cache warmed|Cache miss|tokens billed/);

  for (const key of ["cacheWarming", "cacheMisses", "compactionCosts"] as const) settingsManager.setNotice(key, true);
  await mode.handleEvent({ type: "entry_appended", entry: warm });
  assert.match(screen(), /Cache warmed/);
  await mode.handleEvent({ type: "compaction_end", reason: "manual", result: { summary: "summary", tokensBefore: usage.totalTokens, usage } });
  assert.match(screen(), /Cache warmed[\s\S]*Cache miss[\s\S]*Compaction: .*tokens billed/);
  assert.equal(screen().match(/tokens billed/g)?.length, 1);
});

test("/reload and /resume attach to the already drawn chat, even on first load", () => {
  const { mode, sessionManager, kept, texts, load, document, chat } = history();
  sessionManager.appendCompaction("first summary", kept, 1000);
  sessionManager.appendCustomMessageEntry("hidden", "secret note", false);
  const full = ["old request", "recent request", "first summary", "secret note"];
  for (const reason of ["resume", "reload", "reload"]) {
    mode.rebuildChatFromMessages();
    assert.notDeepEqual(texts(), full);
    const { shutdown } = load(reason);
    assert.deepEqual(texts(), full);
    assert.match(stripTerminalSequences(document.render(80).join("\n")), /› compaction hidden/);
    shutdown();
    assert.deepEqual(document.children, [chat]);
  }
});
