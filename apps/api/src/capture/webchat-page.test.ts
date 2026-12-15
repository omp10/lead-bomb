import { describe, expect, it } from 'vitest';
import { webChatPage } from './webchat-page';

describe('webChatPage', () => {
  const html = webChatPage('Raj\'s <b>Interiors</b>', 'n0nce');
  it('escapes the company name and carries one script with the nonce', () => {
    expect(html).toContain('Raj&#39;s &lt;b&gt;Interiors');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).toContain('<script nonce="n0nce">');
  });
  it('has a script that parses and never writes HTML', () => {
    const js = /<script nonce="n0nce">([\s\S]*)<\/script>/.exec(html)![1]!;
    expect(() => new Function(js)).not.toThrow();
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });
  it('says that an AI answers', () => expect(html).toContain('AI assistant'));
});
