# pi-tiny-tools

A small [Pi](https://github.com/earendil-works/pi) extension that shows tool calls, thinking, and extension messages as colored names instead of full blocks.

![Pi running in Termux, with bash, write, read, and edit calls shown as compact colored names](assets/screenshot.jpg)

Your messages, assistant replies, and assistant errors stay visible as usual. Scrollback keeps the full current branch immediately after compaction and after reloading the session.

Thinking, tools, skills, custom messages and entries, `!` and `!!` shell commands, compactions, and branch summaries shrink to names. Their full content is still available in `/trace`.

Pi controls transcript notices. `notices.cacheMisses`, `notices.cacheWarming`, and `notices.compactionCosts` are off by default in Pi 1.10. Enable any of them to see those notices in compact chat. Usage totals in the footer and `/session` and warnings controlled by `notices.reasoningDrops` are unchanged.

Names wrap onto indented lines when needed. Thinking keeps Pi's usual thinking color.

Run `/trace` or press `Alt+T`, `Ctrl+O` or `Ctrl+T` to step through those items full screen, along with your messages and assistant replies for context. The first item is the current system prompt. Each one is drawn the way Pi draws it expanded: commands with their output, edit diffs, highlighted file contents, extension messages, and thinking in its usual style. Each title shows when the item happened, with the date if it wasn't today, and the model behind thinking and replies. Tool calls take the time of the reply that made them. The inspector starts at the newest item and follows new items and streaming output. If you remap Pi's tool or thinking toggle, the new key opens and closes the inspector.

- `←` / `→`, or `h` / `l`: previous / next item
- `H` / `L`: first / last item
- `Ctrl+Shift+↑` / `Ctrl+Shift+↓`: jump to the previous / next user message (Pi's `tui.altScreen.previousPrompt` / `tui.altScreen.nextPrompt` bindings)
- `↑` / `↓`, or `k` / `j`: scroll the current item by a line
- `PageUp` / `PageDown`, `Ctrl+U` / `Ctrl+D`, or the mouse wheel: scroll the current item further
- `g` / `G`: top / bottom of the current item
- `Esc`, `Alt+T`, `Ctrl+O` or `Ctrl+T`: close

The inspector shows what Pi kept. If a tool truncated its output, you'll see the stored result and its truncation notice, not the discarded output.

## Install

```bash
pi install git:github.com/spoj/pi-tiny-tools
```

Run a local checkout:

```bash
pi -e .
```

## How it works

The extension puts a compact view in the active TUI's chat slot. Pi keeps updating the original components for built-in, extension, and MCP tools. The inspector draws those same components, so custom renderers and streaming updates still work. Other containers and in-process sessions are untouched. In fullscreen mode, clicks on compact rows don't reach hidden items.

On a full transcript replay, Pi renders the active branch instead of the compacted model context. Live compaction can draw the retained context first; the extension then asks Pi to replay the full branch once. The view labels custom messages with their `customType` and reuses unchanged rows and lines. The editor's tool and thinking actions open the inspector without changing settings.

Tested with Pi 1.10.0 and 1.12.0. Pi doesn't expose the chat through its extension API. The extension briefly intercepts the hidden-thinking label call to find the active UI, then restores the prototype. It depends on private chat layout, component fields and the active UI's message and replay methods. If it can't attach or rebuild, it falls back to Pi's normal chat and editor shortcuts.

This only changes what you see. Tool results and custom-message content sent to the model are unchanged.

## Credit

Inspired by [Traceline](https://github.com/tmustier/pine-of-glass/tree/main/extensions/pi-traceline) by [tmustier](https://github.com/tmustier), which introduced compact one-line tool traces and synchronized thinking/tool expansion for Pi.
