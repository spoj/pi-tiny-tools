import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type TraceRow = {
  name: string;
  color: "accent" | "success" | "error" | "customMessageLabel" | "thinkingText" | "text";
};

const PREFIX_WIDTH = 3;

export function formatTime(time: number, now = new Date()): string {
  const date = new Date(time);
  const clock = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === now.toDateString() ? clock : `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${clock}`;
}

// Pi's visible-text helper recognizes display escapes, not the full range of
// terminal controls that can occur in untrusted labels. Consume each sequence
// before styling; keep tabs and newlines for the wrapping pass.
const terminalSequences = new RegExp([
  // Control strings (OSC, DCS, SOS, PM, APC), including unterminated ones.
  /(?:\x1b[\]PX^_]|\x90|\x98|[\x9d-\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/,
  // Control Sequence Introducer: parameters, intermediates, optional final byte.
  /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?/,
  // Other escape commands (e.g. ESC c) and single-byte controls except TAB/LF.
  /\x1b[ -/]*[0-~]?/,
  /[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/,
].map((pattern) => pattern.source).join("|"), "g");

export function stripTerminalSequences(text: string): string {
  return text.replace(terminalSequences, "");
}

function prefix(theme?: Theme): string {
  const bullet = theme?.fg("dim", "›") ?? "›";
  return ` ${bullet} `;
}

function trimWrappedSeparator(line: string): string {
  return line.replace(/^((?:\x1b\[[0-?]*[ -/]*[@-~])*) /, "$1");
}

export function renderTraceGroup(rows: TraceRow[], width: number, theme?: Theme): string[] {
  const names = rows.map((row) => {
    const name = stripTerminalSequences(row.name);
    return theme?.fg(row.color, name) ?? name;
  }).join(" ");
  return wrapTextWithAnsi(names, width - PREFIX_WIDTH).map((line, index) =>
    truncateToWidth(
      `${index === 0 ? prefix(theme) : " ".repeat(PREFIX_WIDTH)}${trimWrappedSeparator(line)}`,
      width,
    ),
  );
}
