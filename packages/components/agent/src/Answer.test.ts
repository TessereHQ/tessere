import { describe, expect, it } from '@jest/globals';
import { compileSchema } from '@tessere/workflow';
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
  const validate = compileSchema(
    { type: 'object', properties: { answer: { type: 'string' }, sure: { default: true } }, required: ['answer'] },
    'The schema',
  );

  it('gives the text without a schema, and the JSON with one, with its defaults', () => {
    expect(readAnswer('hello', undefined)).toEqual({ ok: true, value: 'hello' });
    expect(readAnswer('{"answer":"yes"}', validate)).toEqual({ ok: true, value: { answer: 'yes', sure: true } });
  });

  it("gives what is wrong with an answer that doesn't have the shape", () => {
    expect(readAnswer('no json here', validate)).toEqual({ ok: false, problems: ['The answer is not JSON'] });
    expect(readAnswer('{"other":1}', validate)).toEqual({ ok: false, problems: ["'answer' is required"] });
  });
});

describe('repairText', () => {
  it('names the problems', () => {
    expect(repairText(["'answer' is required"])).toContain("'answer' is required");
  });
});
