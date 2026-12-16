import { CustomEditor, initTheme, InteractiveMode, SessionManager, SettingsManager, type ExtensionAPI, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, KeybindingsManager, TUI_KEYBINDINGS, type Component } from "@earendil-works/pi-tui";
import tinyTools from "../src/index.ts";

// Exercise Pi's real UI bridge, editor, message builders and event handlers without a terminal or model.
export function createTui(theme = { fg: (_color: string, text: string) => text }) {
  initTheme();
  const sessionManager = SessionManager.inMemory();
  const settingsManager = SettingsManager.inMemory({
    notices: { cacheMisses: true, cacheWarming: true, compactionCosts: true, reasoningDrops: true },
  });
  const chat = new Container();
  const document = new Container();
  document.addChild(chat);
  const ui = { requestRender() {}, terminal: { rows: 20 } };
  const bindings = new KeybindingsManager({
    ...TUI_KEYBINDINGS,
    "app.tools.expand": { defaultKeys: "ctrl+o" },
    "app.thinking.toggle": { defaultKeys: "ctrl+t" },
  });
  const editor = new CustomEditor(ui as never, {} as never, bindings as never);
  const extensionRunner = { getMessageRenderer: () => undefined, getEntryRenderer: () => undefined };
  const mode = Object.assign(Object.create(InteractiveMode.prototype), {
    isInitialized: true, chatContainer: chat, documentContainer: document, ui, defaultEditor: editor, editor,
    defaultHiddenThinkingLabel: "Thinking...", hiddenThinkingLabel: "Thinking...",
    runtimeHost: { session: { sessionManager, settingsManager, extensionRunner } },
    pendingTools: new Map(), entriesRenderedByBoundaryCompaction: new Set(),
    footer: { invalidate() {} }, programStatus: { handleEvent() {} },
    getMarkdownTransformers: () => [], getRegisteredToolDefinition() {},
    clearStatusIndicator() {}, flushCompactionQueue() {}, updateEditorBorderColor() {},
    renderProjectTrustWarningIfNeeded() {}, showStatus() {},
  });
  mode.setupKeyHandlers();
  const overlays: Component[] = [];
  const ctx = {
    mode: "tui", sessionManager, getSystemPrompt: () => "You are a test agent.",
    ui: {
      ...mode.createExtensionUIContext(), theme,
      async custom(factory: (ui: unknown, theme: Theme, bindings: KeybindingsManager, done: () => void) => Component) {
        overlays.push(factory(ui, theme as Theme, bindings, () => { overlays.pop(); }));
      },
    },
  };
  function load(reason = "startup") {
    const hooks = new Map<string, (event: unknown, ctx: unknown) => void>();
    const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
    const shortcuts = new Map<string, { handler(ctx: unknown): Promise<void> }>();
    tinyTools({
      on: hooks.set.bind(hooks),
      registerCommand: commands.set.bind(commands),
      registerShortcut: shortcuts.set.bind(shortcuts),
    } as unknown as ExtensionAPI);
    hooks.get("session_start")!({ reason }, ctx);
    return {
      shutdown: () => hooks.get("session_shutdown")!({}, ctx),
      trace: () => commands.get("trace")!.handler("", ctx),
      shortcut: () => shortcuts.get("alt+t")!.handler(ctx),
    };
  }
  return { mode, chat, document, ctx, bindings, editor, overlays, sessionManager, settingsManager, load };
}
