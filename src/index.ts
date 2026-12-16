import {
  AssistantMessageComponent,
  BashExecutionComponent,
  InteractiveMode,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type CustomEditor,
  type CustomEntry,
  type ExtensionAPI,
  type ExtensionContext,
  type MessageStartEvent,
  type SessionEntry,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { Container, Spacer, type Component } from "@earendil-works/pi-tui";
import { renderTraceGroup, type TraceRow } from "./format.ts";
import { showTraceInspector, type TraceItem } from "./trace-inspector.ts";

type Interactive = {
  chatContainer: Container;
  documentContainer: Container;
  defaultEditor: CustomEditor;
  editor: Partial<CustomEditor>;
  hiddenThinkingLabel: string;
  setHiddenThinkingLabel(label: string): void;
  addMessageToChat(message: MessageStartEvent["message"], options?: unknown): void;
  renderSessionEntries(entries: SessionEntry[], options?: unknown): void;
  rebuildChatFromMessages(): void;
  addCacheMissNotice(): void;
  addCacheWarmingUsage(): void;
  addCompactionCostNotice(): void;
};

const requiredMethods = [
  "setHiddenThinkingLabel",
  "addMessageToChat",
  "renderSessionEntries",
  "rebuildChatFromMessages",
  "addCacheMissNotice",
  "addCacheWarmingUsage",
  "addCompactionCostNotice",
] as const;

// Pi doesn't expose the chat. Capture this UI's receiver during one synchronous call,
// including on /reload when Pi has already drawn the session. Never leave a prototype patched.
function interactiveMode(ctx: ExtensionContext): Interactive | undefined {
  const prototype = InteractiveMode.prototype as unknown as Interactive;
  if (typeof prototype.setHiddenThinkingLabel !== "function") return undefined;
  let mode: Interactive | undefined;
  let restore: (() => void) | undefined;
  try {
    const ui = ctx.ui;
    if (typeof ui?.setHiddenThinkingLabel !== "function") return undefined;
    // Capture only. Apply our label after the private layout has been checked.
    restore = patchMethod(prototype, "setHiddenThinkingLabel", () => function (this: Interactive) { mode = this; });
    ui.setHiddenThinkingLabel("");
    return mode && canAttach(mode) ? mode : undefined;
  } catch {
    return undefined;
  } finally {
    restore?.();
  }
}

function canAttach(mode: Interactive): boolean {
  const { chatContainer, documentContainer, defaultEditor, editor } = mode;
  if (!(chatContainer instanceof Container) || !(documentContainer instanceof Container)) return false;
  if (!Array.isArray(chatContainer.children) || !Array.isArray(documentContainer.children) ||
      !documentContainer.children.includes(chatContainer)) return false;
  for (const target of [defaultEditor, editor]) {
    if (!target || typeof target !== "object") return false;
    if (target.actionHandlers && typeof target.actionHandlers.get !== "function") return false;
    if (target.onAction && typeof target.onAction !== "function") return false;
  }
  return typeof mode.hiddenThinkingLabel === "string" && requiredMethods.every((name) => typeof mode[name] === "function");
}

function patchMethod<T extends object, K extends keyof T>(
  target: T,
  key: K,
  wrap: (original: T[K]) => T[K],
): () => void {
  const original = target[key];
  if (typeof original !== "function") return () => {};
  const hadOwn = Object.hasOwn(target, key);
  const replacement = wrap(original);
  target[key] = replacement;
  return () => {
    if (target[key] !== replacement) return;
    if (hadOwn) target[key] = original;
    else Reflect.deleteProperty(target, key);
  };
}

// Capture metadata while Pi still has the message. Only live components need private
// state below (bracket access); the inspector doesn't need to know about any of it.
const metadata = new WeakMap<Component, { time: number; label?: string }>();

function assistant(component: Component): Extract<MessageStartEvent["message"], { role: "assistant" }> | undefined {
  return component instanceof AssistantMessageComponent ? component["lastMessage"] : undefined;
}

function customEntry(component: Component): CustomEntry | undefined {
  const entry = (component as { entry?: SessionEntry }).entry;
  return entry?.type === "custom" ? entry : undefined;
}

function traceRow(component: Component): TraceRow | undefined {
  if (component instanceof ToolExecutionComponent) {
    if (component["hideComponent"]) return undefined;
    const result = component["result"];
    return {
      name: component["toolName"],
      color: result?.isError ? "error" : result && !component["isPartial"] ? "success" : "accent",
    };
  }
  if (component instanceof AssistantMessageComponent) {
    if (!assistant(component)?.content.some((part) => part.type === "thinking" && part.thinking.trim())) return undefined;
    // An empty label omits even the spacer. Pi keeps this flag across streaming updates.
    if (!component["hideThinkingBlock"]) component.setHideThinkingBlock(true);
    return { name: "think", color: "thinkingText" };
  }
  if (component instanceof BashExecutionComponent) {
    // Pi records `!!` as the dim color key. The actual theme colors can be identical.
    const status = component["status"];
    return {
      name: component["colorKey"] === "dim" ? "!!" : "!",
      color: status === "running" ? "accent" : status === "complete" ? "success" : "error",
    };
  }
  const name = component instanceof SkillInvocationMessageComponent ? component["skillBlock"].name
    : customEntry(component)?.customType ?? metadata.get(component)?.label;
  return name === undefined ? undefined : { name, color: "customMessageLabel" };
}

function traceItems(chat: Container): TraceItem[] {
  let messageTime: number | undefined;
  return chat.children.flatMap((component): TraceItem[] => {
    const message = assistant(component);
    // Tool calls inherit their reply's time, not the time of an intervening custom entry.
    messageTime = metadata.get(component)?.time ?? message?.timestamp ?? messageTime;
    const entry = customEntry(component);
    const time = entry ? Date.parse(entry.timestamp) : messageTime;
    if (component instanceof UserMessageComponent) return [{ component, row: { name: "user", color: "text" }, time }];
    const row = traceRow(component);
    const items: TraceItem[] = row ? [{ component, row, time, model: message?.model, thinking: message?.content }] : [];
    if (message?.content.some((part) => part.type === "text" && part.text.trim())) {
      items.push({ component, row: { name: "assistant", color: "text" }, time, model: message.model });
    }
    return items;
  });
}

type Group = { rows: TraceRow[]; lines: string[] };
type Frame = { width: number; groups: Group[]; parts: (readonly string[])[]; lines: string[] };
const blank = [""];

function sameRows(a: TraceRow[], b: TraceRow[]): boolean {
  return a.length === b.length && a.every((row, i) => row.name === b[i]!.name && row.color === b[i]!.color);
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a === b || (a.length === b.length && a.every((line, i) => line === b[i]));
}

function renderTraceGroups(children: Component[], width: number, theme: Theme, previous?: Frame): Frame {
  const parts: (readonly string[])[] = [];
  const groups: Group[] = [];
  let rows: TraceRow[] = [];
  let spacing: string[] = [];

  const flushRows = (): void => {
    if (rows.length === 0) return;
    const old = previous?.width === width ? previous.groups[groups.length] : undefined;
    const group = old && sameRows(rows, old.rows) ? old : { rows, lines: renderTraceGroup(rows, width, theme) };
    groups.push(group);
    if (parts.length > 0) parts.push(blank);
    parts.push(group.lines);
    rows = [];
  };

  for (const child of children) {
    if (child instanceof Spacer) {
      for (const line of child.render(width)) spacing.push(line);
      continue;
    }
    const row = traceRow(child);
    if (row) {
      rows.push(row);
      spacing = [];
      // A reply keeps its text; everything else shrinks to its row.
      if (!(child instanceof AssistantMessageComponent)) continue;
    }
    const lines = child.render(width);
    if (lines.length === 0) continue;
    flushRows();
    if (spacing.length) parts.push(spacing);
    parts.push(lines);
    spacing = [];
  }

  flushRows();
  if (spacing.length) parts.push(spacing);
  // Like Pi's Container, reuse unchanged output so ancestors needn't copy all of scrollback.
  const unchanged = previous?.width === width && parts.length === previous.parts.length &&
    parts.every((part, i) => sameLines(part, previous.parts[i]!));
  // A single rendered message can exceed the JS argument limit for push(...lines).
  const lines = unchanged ? previous.lines : parts.flat();
  return { width, groups, parts, lines };
}

export default function tinyTools(pi: ExtensionAPI): void {
  let chat: Container | undefined;
  const inspect = (ctx: ExtensionContext) => showTraceInspector(ctx, () => chat ? traceItems(chat) : []);
  pi.registerCommand("trace", {
    description: "Step through the transcript with minimized items expanded",
    handler: (_args, ctx) => inspect(ctx),
  });
  pi.registerShortcut("alt+t", { description: "Toggle the trace inspector", handler: inspect });

  const cleanup: (() => void)[] = [];
  const detach = () => {
    chat = undefined;
    for (const restore of cleanup.splice(0).reverse()) {
      // A changed Pi hook must not prevent restoration of the remaining native UI.
      try { restore(); } catch { /* best effort during teardown */ }
    }
  };

  function attach(ctx: ExtensionContext, mode: Interactive) {
    const { chatContainer, documentContainer, defaultEditor, editor } = mode;
    const { theme } = ctx.ui;
    const index = documentContainer.children.indexOf(chatContainer);
    chat = chatContainer;

    // Keep Pi's live components intact. A passive view has no mouse targets at the
    // hidden children's native heights, so clicks can't reveal thinking or tools.
    let frame: Frame | undefined;
    const view: Component = {
      render(width) {
        frame = renderTraceGroups(chatContainer.children, width, theme, frame);
        return frame.lines;
      },
      invalidate() {
        frame = undefined;
        chatContainer.invalidate();
      },
    };
    documentContainer.children[index] = view;
    cleanup.push(() => {
      const slot = documentContainer.children.indexOf(view);
      if (slot >= 0) documentContainer.children[slot] = chatContainer;
    });

    // Pi reserves these shortcuts. Bind the actions, not the keys, so focus,
    // conflicts and remaps still go through the editor. Later editors inherit them.
    const open = () => void inspect(ctx);
    for (const target of new Set([defaultEditor, editor])) {
      for (const action of ["app.tools.expand", "app.thinking.toggle"] as const) {
        const original = target.actionHandlers?.get(action);
        if (!original || !target.onAction) continue;
        cleanup.push(() => {
          if (target.actionHandlers?.get(action) === open) target.onAction?.(action, original);
        });
        target.onAction(action, open);
      }
    }

    cleanup.push(
      patchMethod(mode, "renderSessionEntries", (render) => (entries, options) => {
        const branch = ctx.sessionManager.getBranch();
        const index = branch.findLastIndex((entry) => entry.type === "compaction");
        if (index < 0 || entries.some((entry) => entry.id === branch[index]!.id)) {
          render.call(mode, branch, options);
        } else if (chatContainer.children.length === 0) {
          // Live compaction draws retained entries, then appends the summary itself.
          const retained = new Set(entries.map((entry) => entry.id));
          render.call(mode, branch.filter((entry, i) => i < index || retained.has(entry.id)), options);
        } else {
          // Turn-boundary entries after the summary arrive in a separate batch.
          render.call(mode, entries, options);
        }
      }),
    );
    cleanup.push(
      patchMethod(mode, "addMessageToChat", (add) => (message, options) => {
        const start = chatContainer.children.length;
        add.call(mode, message.role === "custom" ? { ...message, display: true } : message, options);
        const label = message.role === "custom" ? message.customType
          : message.role === "branchSummary" ? "branch summary"
          : message.role === "compactionSummary" ? "compaction" : undefined;
        for (const child of chatContainer.children.slice(start)) {
          if (!(child instanceof Spacer)) metadata.set(child, { time: message.timestamp, label });
        }
      }),
    );
    // Only silence the transcript writers, never Pi's settings or usage accounting.
    for (const name of ["addCacheMissNotice", "addCacheWarmingUsage", "addCompactionCostNotice"] as const) {
      cleanup.push(patchMethod(mode, name, () => () => {}));
    }
    const label = mode.hiddenThinkingLabel;
    cleanup.push(() => {
      if (mode.hiddenThinkingLabel === "") mode.setHiddenThinkingLabel(label);
    });
    mode.setHiddenThinkingLabel("");
  }

  pi.on("session_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    const mode = interactiveMode(ctx);
    if (!mode) return;
    // On /reload Pi has already drawn chat. Its rebuild clears the container before rendering.
    const previous = mode.chatContainer.children.slice();
    try {
      attach(ctx, mode);
      if (event.reason !== "startup") mode.rebuildChatFromMessages();
    } catch {
      mode.chatContainer.children = previous;
      detach();
    }
  });
  pi.on("session_shutdown", detach);
}
