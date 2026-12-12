import assert from "node:assert/strict";
import test from "node:test";
import {
  AssistantMessageComponent,
  BashExecutionComponent,
  CustomMessageComponent,
  InteractiveMode,
  ToolExecutionComponent,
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

test("a failed UI attachment leaves Pi's prototype and chat intact", () => {
  const { load, ctx, chat, document } = createTui();
  const before = Object.getOwnPropertyDescriptors(InteractiveMode.prototype);
  ctx.ui.setHiddenThinkingLabel = () => { throw new Error("UI unavailable"); };
  assert.throws(() => load(), /UI unavailable/);
  assert.deepEqual(Object.getOwnPropertyDescriptors(InteractiveMode.prototype), before);
  assert.deepEqual(document.children, [chat]);
});

test("only the active document changes; shutdown restores its chat, actions and notice writers", (t) => {
  const { chat, document, mode, load, editor, sessionManager } = createTui();
  const prototypes = () => [Container, InteractiveMode, AssistantMessageComponent, ToolExecutionComponent, BashExecutionComponent]
    .map((ctor) => Object.getOwnPropertyDescriptors(ctor.prototype));
  const before = prototypes();
  const actions = new Map(editor.actionHandlers);
  const methods = () => [mode.renderSessionEntries, mode.addMessageToChat, mode.addCacheMissNotice, mode.addCacheWarmingUsage, mode.addCompactionCostNotice];
  const originals = methods();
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
  other.mode.addCacheMissNotice({ missedTokens: 30_000, missedCost: 1 });
  assert.match(other.document.render(80).join("\n"), /other thinking[\s\S]*Cache miss/);

  shutdown();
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
