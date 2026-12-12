import { estimateTokens } from '../tokens';

export interface Chunk {
  index: number;
  content: string;
  tokenCount: number;
  /** Heading path the chunk sits under, e.g. ["Appzeto Food", "Features"] */
  headings: string[];
}

export interface ChunkOptions {
  targetTokens?: number;
  maxTokens?: number;
  /** Tokens of the previous chunk's tail repeated at the start of the next one. */
  overlapTokens?: number;
}

interface Block {
  text: string;
  headings: string[];
}

/** Split markdown/plain text into blocks (paragraphs, list runs), tracking the heading path. */
function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const headings: string[] = [];
  let buffer: string[] = [];

  const flush = () => {
    const t = buffer.join('\n').trim();
    if (t) blocks.push({ text: t, headings: [...headings] });
    buffer = [];
  };

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      headings.length = Math.min(headings.length, level - 1);
      headings[level - 1] = h[2]!.trim();
      // Fill gaps (e.g. ### directly under #) so the path stays dense.
      for (let i = 0; i < headings.length; i++) headings[i] ??= '';
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return blocks;
}

/** Hard-split an oversized block on sentence boundaries, then on words. */
function splitLong(text: string, maxTokens: number): string[] {
  if (estimateTokens(text) <= maxTokens) return [text];
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*|\n+/g) ?? [text];
  const parts: string[] = [];
  let current = '';
  for (const s of sentences) {
    if (estimateTokens(current + s) > maxTokens && current) {
      parts.push(current.trim());
      current = '';
    }
    if (estimateTokens(s) > maxTokens) {
      const words = s.split(/\s+/);
      for (const w of words) {
        if (estimateTokens(current + ' ' + w) > maxTokens && current) {
          parts.push(current.trim());
          current = '';
        }
        current += (current ? ' ' : '') + w;
      }
    } else {
      current += s;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function tail(text: string, tokens: number): string {
  if (tokens <= 0) return '';
  const chars = tokens * 4;
  if (text.length <= chars) return text;
  const cut = text.slice(-chars);
  const space = cut.indexOf(' ');
  return space > 0 ? cut.slice(space + 1) : cut;
}

/**
 * Heading-aware chunking. Each chunk starts with "Document › Heading › Sub-heading" so it
 * is understandable on its own when retrieved, which improves both retrieval and answers.
 */
export function chunkText(title: string, text: string, opts: ChunkOptions = {}): Chunk[] {
  const { targetTokens = 350, maxTokens = 550, overlapTokens = 40 } = opts;
  const blocks = toBlocks(text).flatMap((b) => splitLong(b.text, maxTokens).map((t) => ({ text: t, headings: b.headings })));

  const chunks: Chunk[] = [];
  let parts: string[] = [];
  let headings: string[] = [];
  let tokens = 0;

  const emit = () => {
    if (!parts.length) return;
    const path = [title, ...headings.filter(Boolean)].join(' › ');
    const content = `${path}\n\n${parts.join('\n\n')}`;
    chunks.push({ index: chunks.length, content, tokenCount: estimateTokens(content), headings: headings.filter(Boolean) });
    const overlap = tail(parts.join('\n\n'), overlapTokens);
    parts = overlap ? [overlap] : [];
    tokens = estimateTokens(overlap);
  };

  for (const b of blocks) {
    const bt = estimateTokens(b.text);
    const sectionChanged = parts.length > 0 && b.headings.join('|') !== headings.join('|');
    if (sectionChanged) {
      emit();
      parts = []; // no overlap across sections: it would mislabel the text's heading
      tokens = 0;
    }
    if (tokens + bt > targetTokens && parts.length && tokens > overlapTokens) emit();
    headings = b.headings;
    parts.push(b.text);
    tokens += bt;
  }
  emit();
  return chunks;
}
