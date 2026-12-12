import { getMarkdownTheme, UserMessageComponent, type AssistantMessageComponent, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { getKeybindings, Markdown, matchesKey, Text, truncateToWidth, visibleWidth, type Component, type KeybindingsManager, type TUI, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { formatTime, stripTerminalSequences, type TraceRow } from "./format.ts";

export type TraceItem = {
  component: Component;
  row: TraceRow;
  time?: number;
  model?: string;
  thinking?: Parameters<AssistantMessageComponent["updateContent"]>[0]["content"];
};

type Expandable = { setExpanded?(expanded: boolean): void };

function fit(text: string, width: number): string {
  const clipped = truncateToWidth(text, width, "");
  return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
}

export class TraceInspector implements Component {
  private readonly items: () => TraceItem[];
  private readonly theme: Theme;
  private readonly tui: TUI;
  private readonly done: () => void;
  private readonly keybindings: KeybindingsManager;
  private readonly thinking: Markdown;
  private thinkingSource = "";
  private selected: TraceItem | undefined;
  private expanded: Component | undefined;
  private followNewest = true;
  private scroll = 0;
  private pinned = false;

  constructor(items: () => TraceItem[], theme: Theme, tui: TUI, done: () => void, keybindings = getKeybindings()) {
    this.items = items;
    this.theme = theme;
    this.tui = tui;
    this.done = done;
    this.keybindings = keybindings;
    this.thinking = new Markdown("", 1, 0, getMarkdownTheme(), { color: (text) => theme.fg("thinkingText", text), italic: true });
  }

  handleInput(data: string): void {
    const bindings = this.keybindings;
    if (matchesKey(data, "escape") || matchesKey(data, "alt+t") || bindings.matches(data, "tui.select.cancel") ||
        bindings.matches(data, "app.tools.expand") || bindings.matches(data, "app.thinking.toggle")) {
      this.done();
      return;
    }
    if (matchesKey(data, "j") || bindings.matches(data, "tui.select.down")) this.scrollBy(1);
    else if (matchesKey(data, "k") || bindings.matches(data, "tui.select.up")) this.scrollBy(-1);
    else if (bindings.matches(data, "tui.select.pageDown") || matchesKey(data, "ctrl+d")) this.scrollBy(this.bodyHeight());
    else if (bindings.matches(data, "tui.select.pageUp") || matchesKey(data, "ctrl+u")) this.scrollBy(-this.bodyHeight());
    else if (matchesKey(data, "g") || matchesKey(data, "home")) this.scrollBy(-this.scroll);
    else if (matchesKey(data, "shift+g") || matchesKey(data, "end")) this.pinned = true;
    else {
      const items = this.items();
      const index = this.selectedIndex(items);
      if (matchesKey(data, "l") || matchesKey(data, "right")) this.select(items, index + 1);
      else if (matchesKey(data, "h") || matchesKey(data, "left")) this.select(items, index - 1);
      else if (matchesKey(data, "shift+l")) this.select(items, items.length - 1);
      else if (matchesKey(data, "shift+h")) this.select(items, 0);
      else if (bindings.matches(data, "tui.altScreen.previousPrompt")) this.jumpToPrompt(items, index, -1);
      else if (bindings.matches(data, "tui.altScreen.nextPrompt")) this.jumpToPrompt(items, index, 1);
      else return;
    }
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel") return undefined;
    this.scrollBy(event.wheelDelta ?? 0);
    return { handled: true };
  }

  render(width: number): string[] {
    const items = this.items();
    let index = this.selectedIndex(items);
    if (index === -1 || (this.followNewest && index < items.length - 1)) {
      index = items.length - 1;
      this.select(items, index);
    }
    const item = items[index]!;
    if (item.component !== this.expanded) {
      (item.component as Expandable).setExpanded?.(true);
      this.expanded = item.component;
    }

    const content = this.renderItem(item, width);
    const height = this.bodyHeight();
    const maxScroll = Math.max(0, content.length - height);
    if (this.pinned) this.scroll = maxScroll;
    this.scroll = Math.min(this.scroll, maxScroll);
    this.pinned = this.scroll === maxScroll;

    const about = [item.time === undefined ? undefined : formatTime(item.time), item.model].filter(Boolean).join(" · ");
    const title = `trace ${index + 1}/${items.length} · ${this.theme.fg(item.row.color, stripTerminalSequences(item.row.name))}${about ? this.theme.fg("dim", ` · ${about}`) : ""}`;
    const position = maxScroll > 0 ? `${this.scroll + 1}–${this.scroll + height} of ${content.length}` : "";
    return [
      this.rule(title, position, width),
      ...Array.from({ length: height }, (_, row) => fit(content[this.scroll + row] ?? "", width)),
      this.rule(this.theme.fg("dim", "←/→ item · H/L first/last · ↑/↓ scroll · g/G top/bottom · Esc close"), "", width),
    ];
  }

  invalidate(): void {
    this.thinking.invalidate();
  }

  private selectedIndex(items: TraceItem[]): number {
    // Thinking and the reply share one live Pi component, but are different pages.
    const selected = this.selected;
    if (!selected) return -1;
    return items.findIndex((item) => item.component === selected.component && Boolean(item.thinking) === Boolean(selected.thinking));
  }

  private select(items: TraceItem[], index: number): void {
    if (index < 0 || index >= items.length) return;
    this.selected = items[index];
    this.followNewest = index === items.length - 1;
    this.scroll = 0;
    this.pinned = false;
  }

  private jumpToPrompt(items: TraceItem[], index: number, direction: number): void {
    for (let i = index + direction; i >= 0 && i < items.length; i += direction) {
      if (items[i]!.component instanceof UserMessageComponent) {
        this.select(items, i);
        break;
      }
    }
  }

  private scrollBy(lines: number): void {
    this.scroll = Math.max(0, this.scroll + lines);
    this.pinned = false;
  }

  private renderItem(item: TraceItem, width: number): readonly string[] {
    if (!item.thinking) return item.component.render(width);
    const thinking = item.thinking.flatMap((part) => part.type === "thinking" ? [part.thinking.trim()] : []).filter(Boolean).join("\n\n");
    if (thinking !== this.thinkingSource) {
      this.thinkingSource = thinking;
      this.thinking.setText(thinking);
    }
    return ["", ...this.thinking.render(width)];
  }

  private rule(left: string, right: string, width: number): string {
    const border = (text: string) => this.theme.fg("border", text);
    const tail = right ? ` ${this.theme.fg("dim", right)} ${border("─")}` : border("─");
    const fill = width - visibleWidth(left) - visibleWidth(tail) - 3;
    return fit(`${border("─")} ${left} ${border("─".repeat(Math.max(0, fill)))}${tail}`, width);
  }

  private bodyHeight(): number {
    return Math.max(1, this.tui.terminal.rows - 2);
  }
}

export async function showTraceInspector(ctx: ExtensionContext, items: () => TraceItem[]): Promise<void> {
  if (ctx.mode !== "tui") return;
  const system: TraceItem = { component: new Text(ctx.getSystemPrompt(), 1, 1), row: { name: "system prompt", color: "text" } };
  await ctx.ui.custom<void>((tui, theme, keybindings, done) => new TraceInspector(() => [system, ...items()], theme, tui, done, keybindings), {
    overlay: true,
    overlayOptions: { width: "100%", maxHeight: "100%" },
  });
}
