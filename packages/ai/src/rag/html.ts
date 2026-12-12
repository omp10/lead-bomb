import * as cheerio from 'cheerio';

export interface ExtractedPage {
  title: string;
  description?: string;
  /** Markdown-ish text: headings as #, list items as -, paragraphs separated by blank lines. */
  text: string;
}

const REMOVE = 'script, style, noscript, svg, iframe, template, form, nav, footer, header, aside, [aria-hidden="true"], [hidden]';

/** Extract readable content from HTML with no AI involved. Scripts and hidden elements are dropped. */
export function extractReadableText(html: string): ExtractedPage {
  const $ = cheerio.load(html);
  const title = ($('meta[property="og:title"]').attr('content') || $('title').first().text() || $('h1').first().text() || '')
    .replace(/\s+/g, ' ')
    .trim();
  const description = $('meta[name="description"]').attr('content')?.trim();

  $(REMOVE).remove();
  const root = $('main').first().length ? $('main').first() : $('article').first().length ? $('article').first() : $('body');

  const lines: string[] = [];
  root.find('h1, h2, h3, h4, h5, h6, p, li, td, th, blockquote, dt, dd').each((_, el) => {
    const node = $(el);
    // Skip containers whose text will be emitted by a matching descendant.
    if (node.find('p, li, h1, h2, h3, h4, h5, h6').length) return;
    const text = node.text().replace(/\s+/g, ' ').trim();
    if (!text) return;
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) lines.push(`\n${'#'.repeat(Number(tag[1]))} ${text}\n`);
    else if (tag === 'li') lines.push(`- ${text}`);
    else lines.push(`${text}\n`);
  });

  let text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) text = root.text().replace(/\s+/g, ' ').trim();
  return { title, description, text };
}
