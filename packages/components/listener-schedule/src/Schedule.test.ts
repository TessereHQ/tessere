import { describe, expect, it } from '@jest/globals';
import { Schedule } from './Schedule';
import { AgentCall, WorkflowCall } from './WorkflowCall';

const report = new WorkflowCall('send-report', undefined);

describe('Schedule', () => {
  it('holds what the script gives it, with the defaults', () => {
    const schedule = new Schedule(
      'nightly',
      'Every night',
      '0 2 * * *',
      undefined,
      undefined,
      undefined,
      report,
      undefined,
    );
    expect([
      schedule.getId(),
      schedule.getDescription(),
      schedule.getCron(),
      schedule.getCall(),
      schedule.getOverlap(),
      schedule.isEnabled(),
    ]).toEqual(['nightly', 'Every night', '0 2 * * *', report, 'skip', true]);
  });

  it('calls an agent', () => {
    const digest = new AgentCall('digest-writer', undefined);
    const schedule = new Schedule('weekly', undefined, '@weekly', undefined, 'allow', false, undefined, digest);
    expect([schedule.getCall().kind, schedule.getOverlap(), schedule.isEnabled()]).toEqual(['agent', 'allow', false]);
  });

  it.each([
    ['neither', undefined, undefined],
    ['both', report, new AgentCall('digest-writer', undefined)],
  ])('refuses %s a workflow and an agent', (_, workflow, agent) => {
    expect(() => new Schedule('odd', undefined, '@daily', undefined, undefined, undefined, workflow, agent)).toThrow(
      "The schedule 'odd' calls exactly one workflow or agent",
    );
  });

  it('refuses a cron expression that is not valid, when it is built', () => {
    expect(
      () => new Schedule('late', undefined, '0 25 * * *', undefined, undefined, undefined, report, undefined),
    ).toThrow("The cron expression '0 25 * * *' is not valid");
  });

  it('refuses a time zone of its own that is not one', () => {
    expect(
      () => new Schedule('far', undefined, '@daily', 'Mars/Base', undefined, undefined, report, undefined),
    ).toThrow("'Mars/Base' is not a time zone");
  });

  it("is read in the listener's time zone, unless it names its own", () => {
    const own = new Schedule('own', undefined, '0 9 * * *', 'Asia/Tokyo', undefined, undefined, report, undefined);
    const listeners = new Schedule(
      'theirs',
      undefined,
      '0 9 * * *',
      undefined,
      undefined,
      undefined,
      report,
      undefined,
    );
    expect(own.timetable('Europe/Amsterdam').timezone).toBe('Asia/Tokyo');
    expect(listeners.timetable('Europe/Amsterdam').timezone).toBe('Europe/Amsterdam');
    expect(listeners.timetable('Europe/Amsterdam').next(new Date('2026-11-22T00:00:00.000Z'))?.toISOString()).toBe(
      '2026-11-22T08:00:00.000Z',
    );
  });
});
