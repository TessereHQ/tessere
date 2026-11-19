import { describe, expect, it } from '@jest/globals';
import type { Schema } from '@tessere/core';
import { checkStop, readAnswer, repairText } from './Answer';
import { AgentError } from './Errors';
import type { ModelReply } from './Model';

function reply(stop: ModelReply['stop']): ModelReply {
  return { message: { role: 'assistant', text: '', calls: [] }, stop, usage: { input: 0, output: 0, cached: 0 } };
}

describe('checkStop', () => {
  it('fails a refusal and a reply cut off, with their codes', () => {
    expect(() => {
      checkStop(reply('end'), 'x');
    }).not.toThrow();
    expect(() => {
      checkStop(reply('tool_calls'), 'x');
    }).not.toThrow();
    expect(() => {
      checkStop(reply('refusal'), "agent 'a'");
    }).toThrow(new AgentError('MODEL_REFUSED', "The model declined to answer agent 'a'"));
    expect(() => {
      checkStop(reply('max_tokens'), "agent 'a'");
    }).toThrow(/cut off/);
  });
});

describe('readAnswer', () => {
  const schema: Schema = {
    type: 'object',
    properties: [
      { name: 'answer', schema: { type: 'string' }, required: true },
      { name: 'sure', schema: { type: 'boolean' }, default: true },
    ],
  };

  it('gives the text without a schema, and the JSON with one, with its defaults', () => {
    expect(readAnswer('hello', undefined)).toEqual({ ok: true, value: 'hello' });
    expect(readAnswer('{"answer":"yes"}', schema)).toEqual({ ok: true, value: { answer: 'yes', sure: true } });
  });

  it("gives what is wrong with an answer that doesn't have the shape", () => {
    expect(readAnswer('no json here', schema)).toEqual({
      ok: false,
      problems: [{ path: '', code: 'type', message: 'The answer is not JSON' }],
    });
    expect(readAnswer('{"other":1}', schema)).toEqual({
      ok: false,
      problems: [
        { path: 'answer', code: 'required', message: 'answer is required' },
        { path: 'other', code: 'unknown', message: 'other is not a property. Available: answer, sure' },
      ],
    });
  });
});

describe('repairText', () => {
  it('names the problems', () => {
    expect(repairText([{ path: 'answer', code: 'required', message: 'answer is required' }])).toBe(
      'Your answer does not have the shape asked for: answer is required. Answer again, as JSON that has it.',
    );
  });
});
