import { describe, expect, it } from '@jest/globals';
import { undescribed } from './Documentation';
import type { Manifest } from './Manifest';

describe('the types and entries a manifest leaves undescribed', () => {
  it('are every type, nested ones too, and every property of a schema, of its objects and of its lists of objects', () => {
    const manifest: Manifest = {
      types: {
        Listener: {
          kind: 'listener',
          id: 'required',
          description: 'Receives requests.',
          schema: {
            properties: {
              port: { type: 'integer', description: 'The port it listens on.' },
              Config: {
                type: 'object',
                properties: { host: { type: 'string' }, tls: { type: 'boolean', description: 'Whether it uses TLS.' } },
              },
              routes: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' } } } },
              description: { type: 'string', description: '   ' },
            },
          },
          types: { Route: { kind: 'route', id: 'optional', schema: { properties: { method: {} } } } },
        },
      },
    };
    expect(undescribed(manifest)).toEqual([
      'Listener.Config',
      'Listener.Config.host',
      'Listener.routes',
      'Listener.routes.path',
      'Listener.description',
      'Listener.Route',
      'Listener.Route.method',
    ]);
  });

  it('take the description of the definition a property refers to, and include the properties of definitions', () => {
    const manifest: Manifest = {
      $defs: {
        Retry: { type: 'object', description: 'How it retries.', properties: { times: { type: 'integer' } } },
      },
      types: {
        Step: {
          kind: 'step',
          id: 'optional',
          description: 'One step.',
          schema: { properties: { retry: { $ref: '#/$defs/Retry' } } },
        },
      },
    };
    expect(undescribed(manifest)).toEqual(['$defs.Retry.times']);
  });

  it('are none in a manifest that describes them all', () => {
    expect(
      undescribed({
        types: { Empty: { kind: 'other', id: 'none', description: 'Nothing to it.', schema: { properties: {} } } },
      }),
    ).toEqual([]);
  });
});
