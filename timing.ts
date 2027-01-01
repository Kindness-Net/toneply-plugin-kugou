import { fail } from "./connection";
import { row } from "./transport";

function decoded(input: unknown) {
  if (typeof input !== "string" || !input) return "";
  if (input.length > 1_048_576) fail("limit");
  if (input.includes("[") || input.startsWith("<")) return input;
  if (!/^[a-zA-Z0-9+/=\r\n]+$/.test(input)) return "";
  try {
    const bytes = Uint8Array.from(atob(input), ch => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { return ""; }
}

function clean(value: string) {
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/&(?:amp|lt|gt|quot|apos|#39|#10|#13);/g, key =>
      ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'",
        "&#10;": "\n", "&#13;": "\r" }[key] ?? key));
}
type Part = { start: number; end: number; text: string };
type Line = Part & { words: Part[]; translation?: string };

function segments(source: string, base: number) {
  const words: Part[] = [];
  const marks = Array.from(source.matchAll(/<(\d{1,8}),(\d{1,8})(?:,\d{1,4})?>/g));
  let text = marks.length ? source.slice(0, marks[0].index) : source;
  for (let i = 0; i < marks.length; i++) {
    const tag = marks[i], start = base + Number(tag[1]);
    const value = source.slice(tag.index! + tag[0].length, marks[i + 1]?.index);
    words.push({ start, end: start + Number(tag[2]), text: value });
    text += value;
  }
  return { words, text };
}

function lines(input: string) {
  const result: Line[] = [];
  const source = clean(input).replace(/\r/g, "\n");
  for (const element of source.split("\n")) {
    if (element.length > 16384) continue;
    const timed = /^\s*\[(\d{1,9}),(\d{1,8})\](.*)$/.exec(element);
    if (!timed) continue;
    const start = Number(timed[1]), end = start + Number(timed[2]);
    if (end <= start || end > 86400000 || start < (result.at(-1)?.start ?? 0)) continue;
    const parts = segments(timed[3], start);
    if (parts.text.trim()) result.push({ start, end, ...parts });
    if (result.length > 2000) fail("limit");
  }
  return result;
}

export function readTimedText(raw: unknown) {
  const source = decoded(raw);
  const timeline = lines(source);
  if (!timeline.length) return /\[\d{1,4}:\d\d/.test(source) ? { lrc: clean(source) } : undefined;
  const language = /^\[language:([a-zA-Z0-9+/=]+)\]/m.exec(source)?.[1];
  if (language && language.length < 131072) {
    try {
      const groups = row(JSON.parse(decoded(language))).content;
      const words = Array.isArray(groups) ? row(groups.find(g => row(g).type === 1)).lyricContent : undefined;
      if (Array.isArray(words) && words.length === timeline.length) words.forEach((line, i) => {
        if (Array.isArray(line) && line.every(x => typeof x === "string")) timeline[i].translation = line.join("");
      });
    } catch { /* Optional annotations do not affect the original time codes. */ }
  }
  return { lines: timeline };
}
