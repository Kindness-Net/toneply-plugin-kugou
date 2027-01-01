import { Recordings } from "./recording";
import { ServiceError, type Service } from "./service";
import type { SourceActions, SourceComment } from "./source";
import { id, row, text } from "./transport";

const size = 30;

function comment(raw: unknown): SourceComment | undefined {
  const item = row(raw);
  const key = item.id;
  const body = text(item.text, 2000);
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(key) ||
    /^(?:null|0|undefined)$/.test(key) || !body) return;
  return { id: key, text: body, author: text(item.author, 80) || "酷狗用户",
    likes: id(item.likes) ?? 0, liked: item.liked === true };
}

export function discussion(service: Service, recordings: Recordings): SourceActions {
  async function thread(key: string, signal: AbortSignal) {
    // Kugou identifies a discussion by mixsongid alone. A saved public
    // album_audio_id still works after the audio hash leaves the RAM cache.
    const mix = id(/^kugou:([1-9]\d{0,15})$/.exec(key)?.[1]);
    if (mix) return "_" + mix + "_0";
    const recording = await recordings.key(key, signal);
    if (!id(recording.split("_")[1])) throw new ServiceError("unmatched");
    return recording;
  }
  return {
    comments: async ({ trackId, offset }, signal) => {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000 || offset % size)
        throw new ServiceError("format");
      const epoch = service.generation();
      const token = await thread(trackId, signal);
      if (epoch !== service.generation()) throw new ServiceError("interrupted");
      const data = row(await service.call("comments", { trackId: token, offset }, signal));
      if (!Array.isArray(data.comments) || data.comments.length > 100) throw new ServiceError("format");
      const seen = new Set<string>(), rows: SourceComment[] = [];
      for (const raw of data.comments) {
        const item = comment(raw);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        rows.push(item);
      }
      // Use the provider page number, not the visible comment count.
      return { rows, more: data.more === true && data.comments.length > 0 && offset + size <= 100_000,
        nextOffset: offset + size };
    },
    postComment: async ({ trackId, text }, signal) => {
      const epoch = service.generation(), content = text.trim();
      if (!content || content.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content))
        throw new ServiceError("format");
      const token = await thread(trackId, signal);
      if (epoch !== service.generation()) throw new ServiceError("interrupted");
      const posted = comment(await service.call("postComment", { trackId: token, text: content }, signal));
      if (!posted) throw new ServiceError("unavailable");
      return posted;
    },
  };
}
