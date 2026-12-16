import { HoverBlock, HoverPart } from "./text.js";

/**
 * Renders a hover. Class names, routes and above all error messages are
 * production data that anybody may have written, so each is escaped to the
 * last punctuation mark: a message must not be able to draw a link or an
 * image in the editor.
 */
export function renderHover(
  blocks: HoverBlock[],
  pageUrl: (page: string) => string,
): string {
  return blocks
    .map((lines) =>
      lines
        .map((parts) => parts.map((part) => render(part, pageUrl)).join(""))
        .join("  \n"),
    )
    .join("\n\n---\n\n");
}

function render(part: HoverPart, pageUrl: (page: string) => string): string {
  switch (part.kind) {
    case "text": {
      const text = escapeMarkdown(part.text);
      return part.bold ? `**${text}**` : text;
    }
    case "code":
      return codeSpan(part.text);
    case "link":
      return `[${escapeMarkdown(part.text)}](<${pageUrl(part.page)}>)`;
  }
}

/** Any ASCII punctuation may be escaped, and all of it is: `https://` links itself otherwise. */
export function escapeMarkdown(text: string): string {
  return oneLine(text).replace(/[!-/:-@[-`{-~]/g, "\\$&");
}

export function codeSpan(text: string): string {
  const line = oneLine(text);
  const longest = Math.max(
    0,
    ...(line.match(/`+/g) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  const pad = /^`|`$/.test(line) ? " " : "";
  return `${fence}${pad}${line || " "}${pad}${fence}`;
}

const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ");
