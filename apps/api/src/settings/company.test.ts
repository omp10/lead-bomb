import { describe, expect, it } from 'vitest';
import { imageType } from './company.controller';

describe('logo upload', () => {
  it('recognises PNG, JPEG and WebP by their bytes', () => {
    expect(imageType(Buffer.from('89504e470d0a1a0a00', 'hex'))).toBe('image/png');
    expect(imageType(Buffer.from('ffd8ffe000', 'hex'))).toBe('image/jpeg');
    expect(imageType(Buffer.from('RIFF1234WEBPVP8 '))).toBe('image/webp');
  });
  it('refuses SVG, HTML and empty files', () => {
    for (const x of ['<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>', '<html>', '']) expect(imageType(Buffer.from(x))).toBeNull();
  });
});
