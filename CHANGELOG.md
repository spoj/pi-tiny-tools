# Changelog

## [Unreleased]

- Keep earlier messages visible immediately after live compaction on Pi 1.12.0. Replay the full branch through Pi without depending on where it draws compaction notices.

## [0.2.3]

- Let Pi control cache miss, cache warming and compaction cost notices. They remain off by default in Pi 1.10. Compact chat and `/trace` no longer depend on Pi's three private notice methods.

## [0.2.2]

- Restore chat, shortcuts and earlier hooks if UI setup or replay fails. Restore the previous thinking label when detaching.

## [0.2.1]

- Leave native chat and editor shortcuts in place if Pi's private UI hooks or layout are unavailable.
- Show custom entries' own timestamps in `/trace`. Verify compact and expanded rendering with Pi's codemode renderer.

## [0.2.0]

- Render compact rows only in the active chat. Leave other containers and sessions alone, including across reloads.
- Jump between user messages in `/trace` with Pi's prompt keys (`Ctrl+Shift+↑` / `Ctrl+Shift+↓`). Remapped expand toggles now close the inspector too.
- Fix letter shortcuts in terminals using Kitty or xterm key sequences.
- Reuse unchanged compact rows on Pi 1.10.0 and avoid stack overflows on very long messages.
- Distinguish `!` from `!!` even when the theme gives both the same color.
