import assert from "node:assert/strict";
import test from "node:test";
import {
  AssistantMessageComponent,
  BashExecutionComponent,
  CustomMessageComponent,
  InteractiveMode,
  ToolExecutionComponent,
  createCodemodeExtension,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Container, MouseRegion, Spacer, Text, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { stripTerminalSequences } from "../src/format.ts";
import tinyTools from "../src/index.ts";
import { createTui } from "./tui.ts";

type Message = ConstructorParameters<typeof AssistantMessageComponent>[0];

function click(y: number): TuiMouseEvent {
  return { type: "click", button: "left", x: 3, y, screenX: 3, screenY: y, width: 60, height: 10, shift: false, alt: false, ctrl: false };
}

test("a failed or missing receiver capture falls back to normal chat without leaving the prototype patched", () => {
  const failed = createTui();
  const before = Object.getOwnPropertyDescriptors(InteractiveMode.prototype);
  const failedActions = new Map(failed.editor.actionHandlers);
  failed.ctx.ui.setHiddenThinkingLabel = () => { throw new Error("UI unavailable"); };
  assert.doesNotThrow(() => failed.load().shutdown());
  assert.deepEqual(Object.getOwnPropertyDescriptors(InteractiveMode.prototype), before);
  assert.deepEqual(failed.document.children, [failed.chat]);
  assert.deepEqual(failed.editor.actionHandlers, failedActions);

  const missingUi = createTui();
  missingUi.ctx.ui.setHiddenThinkingLabel = undefined as never;
  assert.doesNotThrow(() => missingUi.load().shutdown());
  assert.deepEqual(Object.getOwnPropertyDescriptors(InteractiveMode.prototype), before);
  assert.deepEqual(missingUi.document.children, [missingUi.chat]);

  const prototype = InteractiveMode.prototype as unknown as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(prototype, "setHiddenThinkingLabel")!;
  try {
    delete prototype.setHiddenThinkingLabel;
    const missingPrototype = createTui();
    const actions = new Map(missingPrototype.editor.actionHandlers);
    assert.doesNotThrow(() => missingPrototype.load().shutdown());
    assert.equal(Object.hasOwn(prototype, "setHiddenThinkingLabel"), false);
    assert.deepEqual(missingPrototype.document.children, [missingPrototype.chat]);
    assert.deepEqual(missingPrototype.editor.actionHandlers, actions);
  } finally {
    Object.defineProperty(prototype, "setHiddenThinkingLabel", original);
  }
});

test("missing private UI methods or layout leave normal chat and shortcuts untouched", () => {
  for (const missing of [
    "setHiddenThinkingLabel", "addMessageToChat", "renderSessionEntries", "rebuildChatFromMessages",
    "chatContainer", "documentContainer", "defaultEditor", "editor", "hiddenThinkingLabel", "chat slot",
  ]) {
    const { mode, document, editor, load } = createTui();
    if (missing === "chat slot") document.children.length = 0;
    else mode[missing] = undefined;
    const actions = new Map(editor.actionHandlers);
    const children = [...document.children];
    const native = Object.getOwnPropertyDescriptors(mode);
    const { shutdown } = load();
    try {
      assert.deepEqual(document.children, children, missing);
      assert.deepEqual(editor.actionHandlers, actions, missing);
      assert.deepEqual(Object.getOwnPropertyDescriptors(mode), native, missing);
    } finally {
      shutdown();
    }
  }
});

test("compact chat does not require Pi's private notice writers", (t) => {
  const { mode, load, document } = createTui();
  for (const key of ["addCacheMissNotice", "addCacheWarmingUsage", "addCompactionCostNotice"]) {
    mode[key] = undefined;
  }
  t.after(load().shutdown);
  mode.addMessageToChat({ role: "custom", customType: "test", display: true, content: "body", timestamp: 1 });
  assert.deepEqual(document.render(80), [" › test"]);
});

test("a failed hook install or reload rolls back the chat, actions, label and earlier hooks", () => {
  for (const failure of ["install", "reload"]) {
    const { chat, document, editor, mode, load } = createTui();
    mode.setHiddenThinkingLabel("previous");
    chat.addChild(new Text("native chat", 0, 0));
    if (failure === "install") {
      Object.defineProperty(mode, "addMessageToChat", { value: mode.addMessageToChat, writable: false });
    } else {
      mode.rebuildChatFromMessages = () => { chat.clear(); throw new Error("render failed"); };
    }
    const actions = new Map(editor.actionHandlers);
    const old = Object.getOwnPropertyDescriptors(mode);
    const { shutdown } = load("reload");
    assert.deepEqual(document.children, [chat]);
    assert.match(document.render(80).join(""), /native chat/);
    assert.deepEqual(editor.actionHandlers, actions);
    assert.deepEqual(Object.getOwnPropertyDescriptors(mode), old);
    shutdown();
  }
});

test("a failed live replay keeps Pi's native result and restores chat and actions", async (t) => {
  const { chat, document, editor, mode, load, sessionManager } = createTui();
  const actions = new Map(editor.actionHandlers);
  const kept = sessionManager.appendMessage({ role: "user", content: "recent request", timestamp: 1 });
  sessionManager.appendCompaction("summary", kept, 1000);
  mode.rebuildChatFromMessages = () => { chat.clear(); throw new Error("render failed"); };
  t.after(load().shutdown);
  await mode.handleEvent({ type: "compaction_end", reason: "manual", result: { summary: "summary", tokensBefore: 1000 } });
  assert.deepEqual(document.children, [chat]);
  assert.deepEqual(editor.actionHandlers, actions);
  assert.match(document.render(80).join("\n"), /recent request/);
});

test("real codemode rows stay compact while the inspector expands the codemode renderer", async (t) => {
  const { mode, document, load, overlays } = createTui();
  const { trace, shutdown } = load();
  t.after(shutdown);
  let codemode: unknown;
  createCodemodeExtension()({
    registerTool(definition: unknown) { codemode = definition; },
    on() {},
  } as unknown as ExtensionAPI);
  assert.ok(codemode);
  mode.getRegisteredToolDefinition = (name: string) => name === "codemode" ? codemode : undefined;

  await mode.handleEvent({
    type: "tool_execution_start",
    toolCallId: "code-1",
    toolName: "codemode",
    args: { code: "const value = 40 + 2;\nreturn value;" },
  });
  await mode.handleEvent({
    type: "tool_execution_update",
    toolCallId: "code-1",
    partialResult: { content: [], details: { calls: [] } },
  });
  assert.deepEqual(document.render(80), [" › codemode"]);
  await mode.handleEvent({
    type: "tool_execution_end",
    toolCallId: "code-1",
    result: {
      content: [
        { type: "text", text: "Script completed\nWall time 0.12 seconds\nOutput:\n" },
        { type: "text", text: "42\n" },
      ],
      details: { calls: [{ id: "code-1/0", name: "bash", args: "{\"command\":\"echo hi\"}", status: "ok", durationMs: 12 }] },
    },
  });
  assert.deepEqual(document.render(80), [" › codemode"]);
  await trace();
  const screen = stripTerminalSequences(overlays[0]!.render(120).join("\n"));
  assert.match(screen, /^─ trace 2\/2 · codemode /);
  assert.match(screen, /const value = 40 \+ 2/);
  assert.match(screen, /bash/);
  assert.match(screen, /42/);
  assert.doesNotMatch(screen, /Script completed/);
});

test("only the active document changes; shutdown restores its chat, actions and hooks", (t) => {
  const { chat, document, mode, load, editor, sessionManager } = createTui();
  const prototypes = () => [Container, InteractiveMode, AssistantMessageComponent, ToolExecutionComponent, BashExecutionComponent]
    .map((ctor) => Object.getOwnPropertyDescriptors(ctor.prototype));
  const before = prototypes();
  const actions = new Map(editor.actionHandlers);
  const methods = () => [mode.renderSessionEntries, mode.addMessageToChat];
  const originals = methods();
  mode.setHiddenThinkingLabel("previous");
  const { shutdown } = load();
  t.after(shutdown);
  assert.deepEqual(prototypes(), before);
  assert.equal(mode.hiddenThinkingLabel, "");

  const message = { role: "custom", customType: "hidden", content: "secret", display: false, timestamp: 1 };
  mode.addMessageToChat(message);
  assert.equal(message.display, false);
  assert.ok(chat.children[0] instanceof CustomMessageComponent);
  assert.deepEqual(document.render(80), [" › hidden"]);
  mode.addMessageToChat({ ...message, display: true });
  assert.deepEqual(document.render(80), [" › hidden hidden"]);
  sessionManager.appendCustomMessageEntry("hidden", "secret", false);
  mode.rebuildChatFromMessages();
  assert.deepEqual(document.render(80), [" › hidden"]);
  for (const [entry] of [sessionManager.getEntries(), sessionManager.buildContextEntries()]) {
    assert.equal(entry?.type === "custom_message" && entry.display, false);
  }

  const other = createTui();
  other.mode.addMessageToChat(message);
  assert.equal(other.chat.children.length, 0);
  other.mode.addMessageToChat({ role: "assistant", content: [{ type: "thinking", thinking: "other thinking" }] });
  assert.match(other.document.render(80).join("\n"), /other thinking/);

  shutdown();
  assert.equal(mode.hiddenThinkingLabel, "previous");
  assert.deepEqual(methods(), originals);
  assert.deepEqual(editor.actionHandlers, actions);
  assert.deepEqual(document.children, [chat]);
  assert.deepEqual(prototypes(), before);
});

test("internal traces stay compact while native expansion state changes", (t) => {
  const colors: Array<[string, string]> = [];
  const { load, chat: trace, document, mode } = createTui({
    fg(color, text) { colors.push([color, text]); return text; },
  });
  t.after(load().shutdown);
  const shells = [true, true, false].map((exclude) => new BashExecutionComponent("pwd", mode.ui, exclude));
  t.after(() => { for (const shell of shells) shell.setComplete(0, false); });
  shells[0]!.setExpanded(true);
  shells[1]!.appendOutput("/tmp");
  shells[1]!.invalidate();
  for (const shell of shells) shell.setComplete(0, false);
  assert.deepEqual(shells.map((shell) => {
    trace.clear();
    trace.addChild(shell);
    return document.render(80);
  }), [[" › !!"], [" › !!"], [" › !"]]);

  trace.clear();
  mode.addMessageToChat({
    role: "assistant", content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: "answer" }], stopReason: "stop",
  });
  const lines = document.render(80);
  assert.deepEqual(lines.map((line) => stripTerminalSequences(line).trim()), ["› think", "", "answer"]);
  assert.ok(lines[1]!.startsWith("\x1b]133;A\x07"));
  mode.addMessageToChat({ role: "assistant", content: [], stopReason: "error", errorMessage: "boom" });
  assert.match(document.render(80).join("\n"), /Error: boom/);

  trace.clear();
  const hiddenThinking = new AssistantMessageComponent({
    content: [{ type: "thinking", thinking: "hidden" }, { type: "toolCall" }],
    stopReason: "toolUse",
  } as unknown as Message, false, undefined, "");
  trace.addChild(hiddenThinking);
  const tool = Object.assign(Object.create(ToolExecutionComponent.prototype), {
    expanded: false,
    toolName: "tool",
    render: () => ["native tool output"],
  });
  trace.addChild(tool);
  trace.addChild(new Spacer(1));
  const tool2 = Object.assign(Object.create(ToolExecutionComponent.prototype), {
    expanded: false,
    toolName: "tool2",
    render: () => ["native tool2 output"],
  });
  trace.addChild(tool2);
  trace.addChild(Object.assign(Object.create(ToolExecutionComponent.prototype), {
    hideComponent: true,
    toolName: "hidden-tool",
  }));
  trace.addChild(new Spacer(1));
  mode.addMessageToChat({ role: "custom", customType: "custom-name", content: "native custom output", display: true });
  trace.addChild(new Spacer(1));
  trace.addChild(shells[2]!);
  trace.addChild(new Spacer(1));
  trace.addChild(shells[0]!);
  mode.addMessageToChat({ role: "branchSummary", summary: "left branch" });
  mode.addMessageToChat({ role: "compactionSummary", summary: "old context", tokensBefore: 1000 });
  trace.addChild(new Spacer(1));
  const customEntry = { entry: { type: "custom", customType: "state" }, render: () => ["custom entry"], invalidate() {} };
  trace.addChild(customEntry);
  mode.addMessageToChat({ role: "user", content: '<skill name="review" location="/example">\nfull skill\n</skill>' });
  trace.addChild(new Spacer(1));
  trace.addChild({ render: () => ["next message"], invalidate() {} });
  const second = Object.assign(Object.create(ToolExecutionComponent.prototype), {
    expanded: false,
    toolName: "second",
    render: () => ["native second output"],
  });
  trace.addChild(second);

  const compact = [" › think tool tool2 custom-name ! !! branch summary compaction state review", "", "next message", "", " › second"];
  assert.deepEqual(document.render(80), compact);
  assert.ok(colors.some(([color, text]) => color === "accent" && text === "tool"));
  for (const [result, isPartial, expectedColor] of [
    [{ isError: false }, false, "success"],
    [{ isError: false }, true, "accent"],
    [{ isError: true }, true, "error"],
  ] as const) {
    Object.assign(tool, { result, isPartial });
    colors.length = 0;
    assert.deepEqual(document.render(80), compact);
    assert.ok(colors.some(([color, text]) => color === expectedColor && text === "tool"));
  }

  tool.expanded = true;
  tool2.expanded = true;
  second.expanded = true;
  hiddenThinking.setHideThinkingBlock(false);
  assert.deepEqual(document.render(80), compact);
  assert.deepEqual(document.render(80), compact);

  const reply = new AssistantMessageComponent({
    content: [{ type: "thinking", thinking: "secret plan" }, { type: "text", text: "line one\n\nline two" }],
    stopReason: "stop",
  } as unknown as Message, true, undefined, "");
  trace.clear();
  trace.addChild(reply);
  const replyLines = document.render(60);
  for (let y = 0; y < replyLines.length; y++) assert.equal(document.handleMouse(click(y)), undefined);
  assert.deepEqual(document.render(60), replyLines);
  assert.doesNotMatch(replyLines.join("\n"), /secret plan/);

  const plain = new Container();
  plain.addChild(new MouseRegion(new Text("x", 0, 0), () => ({ handled: true })));
  plain.render(60);
  assert.ok(plain.handleMouse(click(0)));
});

test("long transcripts reuse compact groups without freezing streaming replies or theme colors", (t) => {
  let style = "";
  const styled: string[] = [];
  const theme = {
    fg(_color: string, text: string) {
      styled.push(text);
      return style + text;
    },
  };
  const { chat, document, load } = createTui(theme);
  t.after(load().shutdown);
  const note = (customType: string) => Object.assign(new Text("hidden"), { entry: { type: "custom", customType } });
  chat.addChild(note("first"));
  chat.addChild(note("second"));
  let lines = Array<string>(150_000).fill("long message");
  chat.addChild({ render: () => lines, invalidate() {} });
  const first = document.render(60);
  assert.equal(first.length, lines.length + 1);
  assert.equal(first[0], " › first second");
  styled.length = 0;
  assert.equal(document.render(60), first);
  lines = ["updated"];
  assert.deepEqual(document.render(60), [" › first second", "updated"]);
  assert.equal(styled.length, 0);
  assert.equal(first.at(-1), "long message");

  const last = note("last");
  chat.addChild(last);
  assert.deepEqual(document.render(60), [" › first second", "updated", "", " › last"]);
  assert.ok(!styled.includes("first"));
  last.entry.customType = "renamed";
  assert.equal(document.render(60).at(-1), " › renamed");
  assert.deepEqual(document.render(10).slice(0, 2), [" › first", "   second"]);
  style = "\x1b[33m";
  document.invalidate();
  assert.match(document.render(10)[0]!, /\x1b\[33mfirst/);
});

test("in-process print sessions neither patch nor replace the TUI theme", (t) => {
  const { load, mode, document } = createTui();
  t.after(load().shutdown);
  const hooks = new Map<string, (event?: unknown, ctx?: unknown) => void>();
  tinyTools({ on: hooks.set.bind(hooks), registerCommand() {}, registerShortcut() {} } as unknown as ExtensionAPI);
  hooks.get("session_start")!({}, { mode: "print", get ui(): never { throw new Error("stale subagent ctx"); } });
  hooks.get("session_shutdown")!();
  mode.addMessageToChat({ role: "custom", customType: "note", content: "body", display: false });
  assert.deepEqual(document.render(60), [" › note"]);
});
