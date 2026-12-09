/**
 * Minimal Server-Sent Events framing.
 *
 * Kept pure so the stream route and the browser parser share one definition
 * and can be unit-tested without a server or a DOM.
 */

export interface SseFrame {
  event: string;
  data: string;
}

export function encodeSseEvent(event: string, data: unknown): string {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  const lines = payload.split(/\r?\n/).map((line) => `data: ${line}`).join("\n");
  return `event: ${event}\n${lines}\n\n`;
}

export function encodeSseComment(text: string): string {
  return `: ${text.replace(/[\r\n]+/g, " ")}\n\n`;
}

/**
 * Splits a decoded chunk buffer into complete frames and returns the
 * incomplete tail so callers can prepend it to the next chunk. Comment-only
 * frames (heartbeats) produce no frame because they carry no data.
 */
export function parseSseBuffer(buffer: string): { frames: SseFrame[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  const frames: SseFrame[] = [];
  for (const part of parts) {
    let event = "message";
    const data: string[] = [];
    for (const line of part.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length) frames.push({ event, data: data.join("\n") });
  }
  return { frames, rest };
}
