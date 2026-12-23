export type SenderLabel = "Client" | "Team";

const TRUNCATION_NOTICE = "\n\n[Message truncated]";
const MAX_HTML_INPUT = 200_000;

const DANGEROUS_BLOCKS =
  /<(script|style|head|title|noscript|template|iframe|object|embed|svg|canvas)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const ANCHOR_PATTERN = /<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi;

function decodeEntity(entity: string): string {
  const lower = entity.toLowerCase();
  if (lower === "nbsp") {
    return " ";
  }
  if (lower === "amp") {
    return "&";
  }
  if (lower === "lt") {
    return "<";
  }
  if (lower === "gt") {
    return ">";
  }
  if (lower === "quot") {
    return '"';
  }
  if (lower === "apos") {
    return "'";
  }
  if (entity.startsWith("#x") || entity.startsWith("#X")) {
    const codePoint = Number.parseInt(entity.slice(2), 16);
    if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return "";
      }
    }
    return "";
  }
  if (entity.startsWith("#")) {
    const codePoint = Number.parseInt(entity.slice(1), 10);
    if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return "";
      }
    }
    return "";
  }
  return `&${entity};`;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos);/gi, (_match, entity: string) =>
    decodeEntity(entity),
  );
}

export function normalizePlainText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim());

  const output: string[] = [];
  for (const line of lines) {
    if (line !== "") {
      output.push(line);
    } else if (output.length > 0 && output[output.length - 1] !== "") {
      output.push("");
    }
  }
  while (output.length > 0 && output[output.length - 1] === "") {
    output.pop();
  }
  return output.join("\n");
}

export function htmlToPlainText(html: string): string {
  let text = html.slice(0, MAX_HTML_INPUT).replace(/\r\n?/g, " ");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  for (let pass = 0; pass < 3; pass += 1) {
    const next = text.replace(DANGEROUS_BLOCKS, " ");
    if (next === text) {
      break;
    }
    text = next;
  }
  text = text.replace(/<(img|link|meta|base|source|track|input|button|form)\b[^>]*>/gi, " ");
  text = text.replace(ANCHOR_PATTERN, (_match, inner: string) => {
    const label = decodeEntities(inner.replace(/<[^>]*>/g, " ")).trim();
    if (/^(https?:\/\/|www\.)\S+$/i.test(label)) {
      return " ";
    }
    return ` ${label} `;
  });
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(
    /<\/?(p|div|li|tr|h[1-6]|blockquote|section|article|header|footer|table|ul|ol|pre)\b[^>]*>/gi,
    "\n",
  );
  text = text.replace(/<[^>]*>/g, " ");
  text = text.replace(/[ \t]*\n(?:[ \t]*\n)+/g, "\n");
  text = decodeEntities(text);
  return normalizePlainText(text);
}

function isHtmlContent(contentType: string | undefined, text: string): boolean {
  if (contentType !== undefined && contentType.trim() !== "") {
    return contentType.toLowerCase().includes("html");
  }
  return /<\/?[a-z][\w:-]*(?:\s[^>]*)?>/i.test(text);
}

function hasMailHeaders(lines: string[], start: number): boolean {
  const end = Math.min(lines.length, start + 5);
  for (let index = start; index < end; index += 1) {
    if (/^(sent|date|to|subject):/i.test(lines[index]?.trim() ?? "")) {
      return true;
    }
  }
  return false;
}

function trailingQuoteStart(lines: string[]): number | null {
  let start = -1;
  let quotedLines = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? "";
    if (line === "") {
      continue;
    }
    if (line.startsWith(">")) {
      start = index;
      quotedLines += 1;
      continue;
    }
    break;
  }
  return quotedLines >= 2 ? start : null;
}

export function cutQuotedHistory(text: string): string {
  const lines = text.split("\n");
  let cutAt = lines.length;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    const nextLine = lines[index + 1]?.trim() ?? "";
    if (
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(line) ||
      /^_{5,}$/.test(line) ||
      /^On\s.+\swrote:\s*$/i.test(line) ||
      (/^On\s.+/i.test(line) && /wrote:\s*$/i.test(nextLine))
    ) {
      cutAt = index;
      break;
    }
    if (/^From:\s+\S/i.test(line) && hasMailHeaders(lines, index + 1)) {
      cutAt = index;
      break;
    }
  }

  const quoteStart = trailingQuoteStart(lines);
  if (quoteStart !== null) {
    cutAt = Math.min(cutAt, quoteStart);
  }

  const kept = lines.slice(0, cutAt);
  while (kept.length > 0 && (kept[kept.length - 1] ?? "").trim() === "") {
    kept.pop();
  }
  return kept.join("\n");
}

export function truncateText(text: string, maxLength = 10_000): string {
  if (maxLength <= 0) {
    return "";
  }
  if (text.length <= maxLength) {
    return text;
  }
  if (maxLength <= TRUNCATION_NOTICE.length) {
    return text.slice(0, maxLength);
  }
  const keep = maxLength - TRUNCATION_NOTICE.length;
  return `${text.slice(0, keep).trimEnd()}${TRUNCATION_NOTICE}`;
}

export function formatEmailText(
  raw: string,
  contentType?: string,
  maxLength = 10_000,
): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "";
  }
  const converted = isHtmlContent(contentType, trimmed)
    ? htmlToPlainText(trimmed)
    : normalizePlainText(trimmed);
  const withoutQuotes = normalizePlainText(cutQuotedHistory(converted));
  return truncateText(withoutQuotes, maxLength);
}

function singleLine(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function formatTitle(
  ticketNumber: string | number | null | undefined,
  subject: string | null | undefined,
): string {
  const cleanSubject = singleLine(subject) || "No subject";
  const number = ticketNumber === null || ticketNumber === undefined ? "" : singleLine(String(ticketNumber));
  const title = number === "" ? cleanSubject : `[#${number}] ${cleanSubject}`;
  return title.length > 200 ? title.slice(0, 200).trimEnd() : title;
}

function attachmentsLine(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) {
    return null;
  }
  return `Attachments: ${Math.trunc(count)} (see Zoho)`;
}

export interface DescriptionInput {
  clientName: string;
  ticketNumber: string;
  ticketUrl: string;
  firstEmailText: string;
  attachmentCount: number;
}

export function formatDescription(input: DescriptionInput): string {
  const lines = [
    `Client: ${singleLine(input.clientName) || "Unknown client"}`,
    `Ticket: #${singleLine(input.ticketNumber)}`,
    `Zoho: ${singleLine(input.ticketUrl)}`,
  ];
  const attachments = attachmentsLine(input.attachmentCount);
  if (attachments !== null) {
    lines.push(attachments);
  }
  lines.push("", input.firstEmailText.trim() || "(No email text)");
  return lines.join("\n");
}

export function senderLabel(authorType: string | null | undefined): SenderLabel | null {
  const value = authorType?.trim().toUpperCase();
  if (value === "END_USER") {
    return "Client";
  }
  if (value === "AGENT") {
    return "Team";
  }
  return null;
}

export interface CommentInput {
  sender: SenderLabel;
  time: string;
  body: string;
  attachmentCount: number;
}

export function formatComment(input: CommentInput): string {
  const lines = [`**${input.sender}** · ${singleLine(input.time)}`, "", input.body.trim() || "(No text)"];
  const attachments = attachmentsLine(input.attachmentCount);
  if (attachments !== null) {
    lines.push("", attachments);
  }
  return lines.join("\n");
}
