/**
 * @file speechText.ts
 * @description Turns a reply's markdown into plain text worth hearing, in parts small enough to
 * generate quickly. Code blocks are only mentioned, tables are read row by row with their column
 * names, links by their text, and file paths by their last name.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

/** Longest first, second and later parts: short at first so sound starts soon, then long. */
const MAX = [250, 500, 800];

/** Inline markdown to words. */
function inline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<?https?:\/\/[^\s>)`*\]]+>?/g, "link")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(/`+([^`]+)`+/g, "$1")
    .replace(/\*\*\*?([^*]+)\*\*\*?/g, "$1")
    .replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w_])_{1,2}([^_\s][^_]*)_{1,2}(?!\w)/g, "$1$2")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "an id")
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{13,64}\b/gi, "a hash")
    .replace(/(^|[\s("'])(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}\/([\w.@-]+)/g, "$1$2")
    .replace(/(?:[\w.@-]+\/){2,}([\w@-][\w.@-]*\.[a-z]{1,5})\b/gi, "$1")
    .replace(/\s*[→⇒]\s*/g, " to ")
    .replace(/\s+·\s+/g, ", ")
    .replace(/[\p{Extended_Pictographic}️‍─-▟]/gu, "")
    .replace(/\\([\\`*_{}[\]()#+.!|-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** A sentence needs an end, or the voice runs it into the next one. */
const ended = (text: string) => (!text || /[.!?:;,…]["')\]]?$/.test(text) ? text : `${text}.`);

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .replace(/\\\|/g, "\u0000")
    .split("|")
    .map((c) => inline(c.replace(/\u0000/g, "|")));
const isDivider = (line: string) =>
  line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);

/** One spoken line per paragraph, list item or table row. */
export function spokenLines(markdown: string): string[] {
  const lines = markdown.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let para = "";
  const flush = () => {
    const said = ended(inline(para));
    if (/[\p{L}\p{N}]/u.test(said)) out.push(said);
    para = "";
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      flush();
      while (++i < lines.length && !lines[i]!.trim().startsWith(fence));
      out.push("There is a code block here.");
    } else if (line.includes("|") && isDivider(lines[i + 1] ?? "")) {
      flush();
      const head = cells(line);
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) {
        const row = cells(lines[i]!);
        const rest = row
          .slice(1)
          .map((c, n) => (c && row.length > 2 && head[n + 1] ? `${head[n + 1]}: ${c}` : c))
          .filter(Boolean)
          .map(ended)
          .join(" ");
        const said = [row[0], rest].filter(Boolean).join(": ");
        if (said) out.push(ended(said));
      }
      i--;
    } else if (!line.trim() || /^\s*([-*_=]\s*){3,}$/.test(line)) {
      flush();
    } else {
      const item = /^\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|(?=\d+[.)]\s))/.exec(line);
      if (item) flush();
      const text = line.replace(/^\s*(?:>\s?)+/, "").replace(/^\s*(?:#{1,6}|[-*+])\s+/, "");
      para += `${para ? " " : ""}${text.replace(/^\[[ xX]\]\s+/, "").trim()}`;
      if (/^\s*#{1,6}\s/.test(line)) flush();
    }
  }
  flush();
  return out;
}

/** Cut a text at the last sentence end, or else the last space, before `max`. */
function cut(text: string, max: number): [string, string] {
  const head = text.slice(0, max);
  const sentence = /^[\s\S]*[.!?…:;]["')\]]?(?=\s)/.exec(head)?.[0].length ?? 0;
  const space = head.lastIndexOf(" ");
  const at = sentence > max * 0.3 ? sentence : space > 0 ? space : max;
  return [text.slice(0, at).trim(), text.slice(at).trim()];
}

/** The parts to generate and play one after the other; empty when there is nothing to say. */
export function speechParts(markdown: string): string[] {
  const parts: string[] = [];
  let part = "";
  const max = () => MAX[Math.min(parts.length, MAX.length - 1)]!;
  for (let line of spokenLines(markdown)) {
    while (line) {
      const joined = part ? `${part}\n${line}` : line;
      if (joined.length <= max()) {
        part = joined;
        line = "";
      } else if (part) {
        // A part that is far from full takes some of the next line too, as the part after it
        // needs the time this one plays to be made.
        const room = max() - part.length - 1;
        if (room > max() / 2) {
          const [head, rest] = cut(line, room);
          part += `\n${head}`;
          line = rest;
        }
        parts.push(part);
        part = "";
      } else {
        const [head, rest] = cut(line, max());
        parts.push(head);
        line = rest;
      }
    }
  }
  if (part) parts.push(part);
  return parts;
}
