// A helper of this distribution's own, which its services.yaml mounts on the
// JavaScript engine, and expressions call as util.slugify(...): text as a
// slug, in lower case, with a hyphen between its words, as in a URL.
export function slugify(text) {
  if (typeof text !== 'string') {
    throw new Error('util.slugify needs text');
  }
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
