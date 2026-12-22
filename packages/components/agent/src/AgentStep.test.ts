import { describe, expect, it } from '@jest/globals';
import type { IExecutionContext, IWorkflow, LogInput, Schema, WorkflowRequest } from '@tessere/core';
import { RecordingTelemetry, SENSITIVE_MASK, WorkflowParamsError } from '@tessere/core';
import { Workflow, WorkflowStepParamsError } from '@tessere/workflow';
import { AgentStep } from './AgentStep';

// An agent as a step sees it: something that runs as a workflow does.
function agentThat(run: IWorkflow['run'], result?: Schema): IWorkflow {
  return {
    getId: () => 'assistant',
    getDescription: () => undefined,
    getSignature: () => ({ id: 'assistant', result }),
    run,
  };
}

// An execution context without scopes, which these tests don't read.
const context: IExecutionContext = {
  session: () => undefined,
  values: () => ({ config: {} }),
  scope: () => ({}),
  get: () => undefined,
  trace: () => undefined,
  within: (_scope, fn) => fn(),
  withValue: (_key, _value, fn) => fn(),
};

// Runs a workflow that has the step as its only one, and gives what it
// emitted, with the data built, beside how it ended.
async function runIn(step: AgentStep): Promise<{ emitted: [string, unknown][]; error: unknown }> {
  const emitted: [string, unknown][] = [];
  const events = {
    emit: (name: string, data?: LogInput) => {
      emitted.push([name, typeof data === 'function' ? (data as () => unknown)() : data]);
    },
  };
  const workflow = new Workflow('caller', context, events, { steps: [step] });
  const error = await workflow.run({}, {}).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return { emitted, error };
}

describe('AgentStep', () => {
  it('runs its agent with the parameters it maps, and gives its result as the step value', async () => {
    const seen: WorkflowRequest[] = [];
    const agent: IWorkflow = {
      getId: () => 'assistant',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'assistant' }),
      run: (params) => {
        seen.push(params);
        return Promise.resolve({ answer: 'yes' });
      },
    };
    const step = new AgentStep('reply', undefined, agent, {
      resolve: (context) => Promise.resolve({ question: (context.params as { text: string }).text }),
    });
    expect(step.getType()).toBe('AgentStep');
    expect(await step.run({ config: {}, params: { text: 'Hi?' }, state: {} })).toEqual({
      kind: 'value',
      value: { answer: 'yes' },
    });
    const bare = new AgentStep('reply', undefined, agent, undefined, undefined, undefined, 'debug');
    await bare.run({ config: {}, params: {}, state: {} });
    expect(seen).toEqual([{ question: 'Hi?' }, {}]);
  });

  it('fails the workflow, rather than rejecting its parameters, when its agent rejects those the step gives', async () => {
    const rejection = new WorkflowParamsError('assistant', [
      { path: 'question', code: 'required', message: 'question is required' },
    ]);
    const step = new AgentStep(
      'reply',
      undefined,
      agentThat(() => Promise.reject(rejection)),
      undefined,
    );
    const { emitted, error } = await runIn(step);
    // A listener answers a WorkflowParamsError as a rejected request, such as
    // a 400, though the script gave these parameters, not the caller.
    expect(error).toBeInstanceOf(WorkflowStepParamsError);
    expect(error).not.toBeInstanceOf(WorkflowParamsError);
    expect(error).toMatchObject({
      code: 'WORKFLOW_STEP_INVALID_PARAMS',
      stepId: 'reply',
      workflowId: 'assistant',
      cause: rejection,
      problems: rejection.problems,
    });
    expect((error as Error).message).toBe(
      "The step 'reply' gave agent 'assistant' parameters it rejects: " +
        "The parameters of workflow 'assistant' are not valid: question is required",
    );
    expect(emitted.at(-1)).toEqual([
      'workflow.failed',
      expect.objectContaining({
        step: 'reply',
        error: expect.objectContaining({ code: 'WORKFLOW_STEP_INVALID_PARAMS' }),
      }),
    ]);
  });

  it('passes on any other error of its agent as it is', async () => {
    const failing = new Error('down');
    const step = new AgentStep(
      'reply',
      undefined,
      agentThat(() => Promise.reject(failing)),
      undefined,
    );
    expect((await runIn(step)).error).toBe(failing);
  });

  it("leaves what its agent's Result marks sensitive out of its step.completed", async () => {
    const result: Schema = {
      type: 'object',
      properties: [
        { name: 'answer', required: true, schema: { type: 'string' } },
        { name: 'token', required: true, schema: { type: 'string', sensitive: true } },
      ],
    };
    const step = new AgentStep(
      'reply',
      undefined,
      agentThat(() => Promise.resolve({ answer: 'yes', token: 's3cret' }), result),
      undefined,
    );
    expect(step.getCalledResult()).toBe(result);
    const { emitted, error } = await runIn(step);
    expect(error).toBeUndefined();
    expect(emitted.find(([name]) => name === 'step.completed')?.[1]).toEqual({
      output: { answer: 'yes' },
      duration: expect.any(Number),
    });
  });
});

describe('AgentStep, its Telemetry (OBS-013) and captured (OBS-014)', () => {
  const token: Schema = {
    type: 'object',
    properties: [
      { name: 'answer', schema: { type: 'string' }, required: true },
      { name: 'token', schema: { type: 'string', sensitive: true }, required: true },
    ],
  };
  const reading = (reads: string[], read: (state: Record<string, { answer: string; token: string }>) => unknown) => ({
    resolve: (scope: Record<string, unknown>) =>
      Promise.resolve(read(scope.state as Record<string, { answer: string; token: string }>)),
    reads,
    readsComplete: true,
  });

  it("records its Telemetry values, reading its own value, masked by its agent's Result, and captures its output", async () => {
    const telemetry = new RecordingTelemetry(true, { capture: ['outputs'], when: 'always' });
    const step = new AgentStep(
      'reply',
      undefined,
      agentThat(() => Promise.resolve({ answer: 'yes', token: 't-1' }), token),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        answer: reading(['state.reply.answer'], (state) => state.reply?.answer),
        token: reading(['state.reply.token'], (state) => state.reply?.token),
      },
    );
    const workflow = new Workflow(
      'caller',
      context,
      { emit: () => undefined },
      { steps: [step], telemetry: telemetry.handle('Workflow', 'caller') },
    );
    await workflow.run({}, {});

    const [span] = telemetry.named('AgentStep(reply)');
    expect(span?.attributes).toMatchObject({
      'tessere.telemetry.answer': 'yes',
      'tessere.telemetry.token': SENSITIVE_MASK,
    });
    expect(JSON.parse(String(span?.attributes['tessere.output']))).toEqual({ answer: 'yes', token: SENSITIVE_MASK });
  });

  it('masks a Telemetry value that reads the text of an agent that holds something sensitive', async () => {
    const telemetry = new RecordingTelemetry();
    const holding: IWorkflow = {
      getId: () => 'assistant',
      getDescription: () => undefined,
      getSignature: () => ({ id: 'assistant', holdsSensitive: true }),
      run: () => Promise.resolve('Your token is t-1'),
    };
    const step = new AgentStep('reply', undefined, holding, undefined, undefined, undefined, undefined, undefined, {
      said: reading(['state.reply'], (state) => state.reply),
    });
    await new Workflow(
      'caller',
      context,
      { emit: () => undefined },
      {
        steps: [step],
        telemetry: telemetry.handle('Workflow', 'caller'),
      },
    ).run({}, {});
    expect(telemetry.named('AgentStep(reply)')[0]?.attributes['tessere.telemetry.said']).toBe(SENSITIVE_MASK);
  });
});
