import type { IResolver, SourceLocation } from '@tessere/core';
import { Timetable } from './Timetable';
import type { WorkflowCall } from './WorkflowCall';

/**
 * What a schedule does when it is due while its last run is still going:
 * `skip` that time, or `allow` the runs to go on side by side.
 */
export type Overlap = 'skip' | 'allow';

/**
 * One line of a schedule listener's timetable: the script type
 * `ScheduleListener/Schedule`. Whenever its cron expression says, in its time
 * zone, it is due, and the listener runs its workflow or agent.
 */
export class Schedule {
  private readonly call: WorkflowCall;
  private readonly overlap: Overlap;
  private readonly enabled: boolean;
  // The expression, read in the schedule's own time zone, else in UTC: it is
  // checked when the script is built, so that an error names the schedule.
  private readonly own: Timetable;

  /**
   * @param cron When the schedule is due, as a cron expression.
   * @param timezone Its time zone. Undefined for the listener's.
   * @param overlap Undefined for `skip`.
   * @param enabled Whether it is ever due. Undefined for true.
   * @param workflow The call of a workflow, if the schedule calls one.
   * @param agent The call of an agent, if it calls one.
   * @param source Where the schedule is written, which the debug points of
   *   the times it runs are at (`$source`).
   * @param traced Values, by name, that the schedule's span records as
   *   `tessere.telemetry.<name>`, once a run has ended (OBS-013). Undefined for
   *   none.
   * @throws Error unless exactly one of `workflow` and `agent` is given, or
   *   if the cron expression or the time zone is not valid.
   */
  constructor(
    private readonly id: string,
    private readonly description: string | undefined,
    private readonly cron: string,
    private readonly timezone: string | undefined,
    overlap: Overlap | undefined,
    enabled: boolean | undefined,
    workflow: WorkflowCall | undefined,
    agent: WorkflowCall | undefined,
    private readonly source?: SourceLocation,
    private readonly traced?: Readonly<Record<string, IResolver>>,
  ) {
    const call = workflow ?? agent;
    if (call === undefined || (workflow !== undefined && agent !== undefined)) {
      throw new Error(`The schedule '${id}' calls exactly one workflow or agent`);
    }
    this.call = call;
    this.overlap = overlap ?? 'skip';
    this.enabled = enabled ?? true;
    this.own = new Timetable(cron, timezone ?? 'UTC');
  }

  getId(): string {
    return this.id;
  }

  getSource(): SourceLocation | undefined {
    return this.source;
  }

  getDescription(): string | undefined {
    return this.description;
  }

  getCron(): string {
    return this.cron;
  }

  /** Its `Telemetry`, if it has one (OBS-013). */
  getTraced(): Readonly<Record<string, IResolver>> | undefined {
    return this.traced;
  }

  /** The call of the workflow or agent the schedule runs. */
  getCall(): WorkflowCall {
    return this.call;
  }

  getOverlap(): Overlap {
    return this.overlap;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * When the schedule is due: in its own time zone, if it names one, else in
   * `timezone`, the listener's.
   *
   * @throws Error if `timezone` is not a time zone.
   */
  timetable(timezone: string): Timetable {
    return this.timezone === undefined ? new Timetable(this.cron, timezone) : this.own;
  }
}
