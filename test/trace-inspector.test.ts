import assert from "node:assert/strict";
import test from "node:test";
import {
  AssistantMessageComponent,
  initTheme,
  InteractiveMode,
  ToolExecutionComponent,
  UserMessageComponent,
  type ExtensionAPI,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Container, KeybindingsManager, TUI_KEYBINDINGS, visibleWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import tinyTools from "../src/index.ts";
import { TraceInspector, type TraceItem } from "../src/trace-inspector.ts";

initTheme();
const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;

function fakeTui(rows: number): TUI & { renders: number } {
  const tui = { terminal: { rows }, renders: 0, requestRender() { tui.renders++; } };
  return tui as unknown as TUI & { renders: number };
}

function tool(name: string, lines: string[]): TraceItem & { component: Component & { lines: string[]; expanded: boolean } } {
  const component = {
    lines,
    expanded: false,
    setExpanded(expanded: boolean) { component.expanded = expanded; },
    render: () => component.lines,
    invalidate() {},
  };
  return { component, row: { name, color: "success" } };
}

const numbered = (count: number) => Array.from({ length: count }, (_, index) => `line ${index}`);

test("inspector shows the newest item expanded, full screen, within its width", () => {
  const items = [tool("read", ["read one.ts"]), tool("bash", numbered(3))];
  const inspector = new TraceInspector(() => items, theme, fakeTui(8), () => {});

  const lines = inspector.render(40);
  assert.equal(lines.length, 8);
  assert.ok(lines.every((line) => visibleWidth(line) === 40));
  assert.match(lines[0]!, /^─ trace 2\/2 · bash ─+$/);
  assert.deepEqual(lines.slice(1, 4).map((line) => line.trimEnd()), ["line 0", "line 1", "line 2"]);
  assert.match(lines[7]!, /^─ ←\/→ item · H\/L first\/last · /);
  assert.match(inspector.render(80)[7]!, /^─ ←\/→ item · H\/L first\/last · ↑\/↓ scroll · g\/G top\/bottom · Esc close ─+$/);
  assert.equal(items[1]!.component.expanded, true);
  assert.equal(items[0]!.component.expanded, false);
});

test("inspector steps through items with ←/→ and scrolls the current item with ↑/↓", () => {
  const tui = fakeTui(6);
  const items = [tool("read", numbered(10)), tool("edit", ["patched"]), tool("bash", ["done"])];
  const inspector = new TraceInspector(() => items, theme, tui, () => {});
  inspector.render(40);

  inspector.handleInput("\x1b[D");
  assert.match(inspector.render(40)[0]!, /trace 2\/3 · edit/);
  inspector.handleInput("h");
  let lines = inspector.render(40);
  assert.match(lines[0]!, /trace 1\/3 · read .* 1–4 of 10 ─$/);
  assert.equal(items[0]!.component.expanded, true);

  inspector.handleInput("\x1b[B");
  assert.match(inspector.render(40)[1]!, /^line 1/);
  inspector.handleInput("j");
  assert.match(inspector.render(40)[1]!, /^line 2/);
  inspector.handleInput("\x1b[A");
  assert.match(inspector.render(40)[1]!, /^line 1/);
  inspector.handleInput("k");
  assert.match(inspector.render(40)[1]!, /^line 0/);
  inspector.handleInput("\x1b[6~");
  assert.match(inspector.render(40)[1]!, /^line 4/);
  inspector.handleInput("G");
  lines = inspector.render(40);
  assert.match(lines[0]!, /7–10 of 10/);
  assert.match(lines[4]!, /^line 9/);
  inspector.handleMouse({ type: "wheel", wheelDelta: -2 } as never);
  assert.match(inspector.render(40)[1]!, /^line 4/);
  inspector.handleInput("g");
  assert.match(inspector.render(40)[1]!, /^line 0/);

  inspector.handleInput("h");
  assert.match(inspector.render(40)[0]!, /trace 1\/3/);
  inspector.handleInput("\x1b[C");
  assert.match(inspector.render(40)[0]!, /trace 2\/3 · edit/);
  inspector.handleInput("l");
  assert.match(inspector.render(40)[0]!, /trace 3\/3 · bash/);
  inspector.handleInput("H");
  assert.match(inspector.render(40)[0]!, /trace 1\/3 · read/);
  inspector.handleInput("L");
  assert.match(inspector.render(40)[0]!, /trace 3\/3 · bash/);
  assert.equal(tui.renders, 14);
});

test("inspector handles Kitty CSI-u and xterm modifyOtherKeys navigation", () => {
  const items = [tool("first", numbered(10)), tool("second", []), tool("last", [])];
  const inspector = new TraceInspector(() => items, theme, fakeTui(5), () => {});
  inspector.render(40);
  inspector.handleInput("\x1b[104;2u"); // Shift+H without an alternate codepoint
  assert.match(inspector.render(40)[0]!, /trace 1\/3/);
  inspector.handleInput("\x1b[106u"); // j
  assert.match(inspector.render(40)[1]!, /^line 1/);
  inspector.handleInput("\x1b[27;2;71~"); // G
  assert.match(inspector.render(40)[1]!, /^line 7/);
  inspector.handleInput("\x1b[27;1;108~"); // l
  assert.match(inspector.render(40)[0]!, /trace 2\/3/);
  inspector.handleInput("\x1b[108:76;2u"); // Shift+L
  assert.match(inspector.render(40)[0]!, /trace 3\/3/);
});

test("inspector uses Pi's prompt jumps, selection keys and remapped expansion toggles", () => {
  const bindings = new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.tools.expand": { defaultKeys: "ctrl+o" },
    "app.thinking.toggle": { defaultKeys: "ctrl+t" },
  }, { "app.tools.expand": "ctrl+r", "tui.select.down": "d", "tui.altScreen.nextPrompt": "n" });
  const prompt = (text: string): TraceItem => ({ component: new UserMessageComponent(text), row: { name: "user", color: "text" } });
  const items = [prompt("first"), tool("user", []), prompt("second"), tool("bash", numbered(8))];
  let closed = 0;
  const inspector = new TraceInspector(() => items, theme, fakeTui(6), () => { closed++; }, bindings);
  inspector.render(40);
  inspector.handleInput("d");
  assert.match(inspector.render(40)[1]!, /^line 1/);
  inspector.handleInput("\x1b[1;6A");
  assert.match(inspector.render(40).join("\n"), /second/);
  inspector.handleInput("\x1b[1;6A");
  assert.match(inspector.render(40).join("\n"), /first/);
  inspector.handleInput("n");
  assert.match(inspector.render(40).join("\n"), /second/);
  inspector.handleInput("n");
  assert.match(inspector.render(40)[0]!, /trace 3\/4/);
  inspector.handleInput("\x0f");
  assert.equal(closed, 0);
  inspector.handleInput("\x12");
  assert.equal(closed, 1);
  inspector.handleInput("\x14");
  assert.equal(closed, 2);
});

test("inspector follows new items and tails growing output", () => {
  const items = [tool("bash", ["one"])];
  const inspector = new TraceInspector(() => items, theme, fakeTui(5), () => {});
  inspector.render(40);

  items.push(tool("bash", ["start"]));
  assert.match(inspector.render(40)[0]!, /trace 2\/2/);
  items[1]!.component.lines = numbered(8);
  let lines = inspector.render(40);
  assert.match(lines[0]!, /6–8 of 8/);
  assert.match(lines[3]!, /^line 7/);

  inspector.handleInput("\x1b[5~");
  items[1]!.component.lines = numbered(12);
  assert.match(inspector.render(40)[0]!, /3–5 of 12/);

  inspector.handleInput("\x1b[D");
  items.push(tool("read", ["new"]));
  assert.match(inspector.render(40)[0]!, /trace 1\/3/);
});

test("inspector renders thinking in Pi's thinking style and updates it live", () => {
  const colors: string[] = [];
  const thinkingTheme = { fg: (color: string, text: string) => { colors.push(color); return text; } } as unknown as Theme;
  const message = { content: [{ type: "thinking", thinking: "first idea" }] };
  const reply = { lastMessage: message, render: () => ["the answer"], invalidate() {} };
  const inspector = new TraceInspector(() => [{ component: reply, row: { name: "think", color: "thinkingText" } }], thinkingTheme, fakeTui(6), () => {});

  let text = inspector.render(40).join("\n");
  assert.match(text, /first idea/);
  assert.doesNotMatch(text, /the answer/);
  assert.ok(colors.includes("thinkingText"));

  message.content.push({ type: "thinking", thinking: "second idea" });
  text = inspector.render(40).join("\n");
  assert.match(text, /first idea/);
  assert.match(text, /second idea/);
});

test("inspector closes on Escape, Ctrl+C, and Alt+T", () => {
  for (const key of ["\x1b", "\x03", "\x1bt"]) {
    let closed = false;
    new TraceInspector(() => [tool("bash", [])], theme, fakeTui(5), () => { closed = true; }).handleInput(key);
    assert.equal(closed, true);
  }
});

test("/trace steps from the system prompt through the rendered transcript, including your messages and replies", async () => {
  const commands = new Map<string, (args: string, ctx: ExtensionContext) => Promise<void>>();
  let shutdown!: () => void;
  tinyTools({
    on(name: string, handler: (event?: unknown, ctx?: unknown) => void) {
      if (name === "session_start") handler({}, { mode: "tui", ui: { setHiddenThinkingLabel() {} } });
      if (name === "session_shutdown") shutdown = handler;
    },
    registerCommand(name: string, options: { handler: (args: string, ctx: ExtensionContext) => Promise<void> }) {
      commands.set(name, options.handler);
    },
    registerShortcut() {},
  } as unknown as ExtensionAPI);

  let inspector: Component | undefined;
  const ctx = {
    mode: "tui",
    getSystemPrompt: () => "You are a test agent.",
    ui: {
      async custom(factory: (tui: TUI, theme: Theme, keybindings: unknown, done: () => void) => Component) {
        inspector = factory(fakeTui(6), theme, undefined, () => {});
      },
    },
  } as unknown as ExtensionContext;

  await commands.get("trace")!("", ctx);
  assert.match(inspector!.render(60).join("\n"), /^─ trace 1\/1 · system prompt ─[\s\S]*You are a test agent\./);

  const chatContainer = new Container();
  const interactive = InteractiveMode.prototype as unknown as {
    renderSessionEntries(this: unknown, entries: unknown[]): void;
    addMessageToChat(this: unknown, message: unknown): void;
    getUserMessageText(message: unknown): string;
  };
  interactive.renderSessionEntries.call({ chatContainer, sessionManager: { getBranch: () => [] }, renderSessionItems() {} }, []);
  const at = (minute: number) => new Date().setHours(9, minute, 0, 0);
  interactive.addMessageToChat.call({
    chatContainer,
    getUserMessageText: interactive.getUserMessageText,
    getMarkdownThemeWithSettings: () => undefined,
    getMarkdownTransformers: () => [],
    outputPad: 1,
  }, { role: "user", content: "fix the bug", timestamp: at(5) });
  chatContainer.addChild(new AssistantMessageComponent({
    content: [{ type: "thinking", thinking: "plan the fix" }, { type: "toolCall" }],
    stopReason: "toolUse",
    model: "claude-test",
    timestamp: at(6),
  } as never, true, undefined, ""));
  chatContainer.addChild(Object.assign(Object.create(ToolExecutionComponent.prototype), {
    toolName: "bash",
    render: () => ["ran the tests"],
    setExpanded() {},
  }));
  chatContainer.addChild(new AssistantMessageComponent({
    content: [{ type: "thinking", thinking: "check it" }, { type: "text", text: "Fixed." }],
    stopReason: "stop",
    model: "claude-test",
    timestamp: at(8),
  } as never, true, undefined, ""));

  await commands.get("trace")!("", ctx);
  const pages: string[] = [];
  for (let page = 0; page < 6; page++) {
    const lines = inspector!.render(60);
    assert.ok(lines.every((line) => visibleWidth(line) === 60));
    pages.push(lines.join("\n"));
    inspector!.handleInput!("\x1b[D");
  }
  assert.match(pages[0]!, /^─ trace 6\/6 · assistant · 09:08 · claude-test ─[\s\S]*Fixed\./);
  assert.doesNotMatch(pages[0]!, /check it/);
  assert.match(pages[1]!, /^─ trace 5\/6 · think · 09:08 · claude-test ─[\s\S]*check it/);
  assert.doesNotMatch(pages[1]!, /Fixed/);
  assert.match(pages[2]!, /^─ trace 4\/6 · bash · 09:06 ─[\s\S]*ran the tests/);
  assert.match(pages[3]!, /^─ trace 3\/6 · think · 09:06 · claude-test ─[\s\S]*plan the fix/);
  assert.match(pages[4]!, /^─ trace 2\/6 · user · 09:05 ─[\s\S]*fix the bug/);
  assert.match(pages[5]!, /^─ trace 1\/6 · system prompt ─[\s\S]*You are a test agent\./);

  shutdown();
});
