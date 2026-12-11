import { describe, expect, it } from '@jest/globals';
import { decodeDataUrl, encodeDataUrl, isDataUrl, mediaTypeOf } from './DataUrl';

describe('data URLs', () => {
  it('are recognised by their scheme', () => {
    expect(isDataUrl('data:,hello')).toBe(true);
    expect(isDataUrl('DATA:;base64,aGk=')).toBe(true);
    expect(isDataUrl('data/shop.yaml')).toBe(false);
    expect(isDataUrl('prompts/data:x')).toBe(false);
  });

  it('decode base64 data as UTF-8', () => {
    expect(decodeDataUrl('data:text/plain;base64,aGVsbG8=')).toBe('hello');
    expect(decodeDataUrl('data:;BASE64,aGVs bG8=')).toBe('hello');
    expect(decodeDataUrl('data:text/plain;charset=utf-8;base64,w6l0w6k=')).toBe('été');
    expect(decodeDataUrl('data:;base64,')).toBe('');
  });

  it('decode percent-encoded data', () => {
    expect(decodeDataUrl('data:,a%20b%7B%7B')).toBe('a b{{');
    expect(decodeDataUrl('data:text/html,<h1>Hi</h1>')).toBe('<h1>Hi</h1>');
  });

  it.each([
    ['data:aGVsbG8=', 'A data URL must have a comma before its data'],
    ['data:;base64,a$b', 'The data of a base64 data URL is not valid base64'],
    ['data:;base64,abcde', 'The data of a base64 data URL is not valid base64'],
    ['data:,%E0%A4%A', 'The data of a data URL is not validly percent-encoded'],
  ])('reject %s', (url, message) => {
    expect(() => decodeDataUrl(url)).toThrow(message);
  });

  it('encode text as base64, which decodes back to it', () => {
    const text = 'shop:\n  name: "Thé {{ shop }}"\n';
    const url = encodeDataUrl(text, 'application/yaml');
    expect(url).toMatch(/^data:application\/yaml;base64,[A-Za-z0-9+/]+=*$/);
    expect(decodeDataUrl(url)).toBe(text);
  });

  it('name the media type of a file by its extension', () => {
    expect(mediaTypeOf('data/shop.yaml')).toBe('application/yaml');
    expect(mediaTypeOf('rates.YML')).toBe('application/yaml');
    expect(mediaTypeOf('rates.json')).toBe('application/json');
    expect(mediaTypeOf('prompts/system.md')).toBe('text/markdown');
    expect(mediaTypeOf('chat.html')).toBe('text/html');
    expect(mediaTypeOf('notes')).toBe('text/plain');
  });
});
