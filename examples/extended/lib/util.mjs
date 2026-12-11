// A helper of this distribution's own, which its services.yaml mounts on the
// JavaScript engine, and expressions call as util.date(...): a date in UTC.
// It needs a value, since the current time would differ on every run, which a
// workflow's steps can't use.
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(utc);

export function date(value) {
  if (value === undefined || value === null) {
    throw new Error('util.date needs a value: the current time would differ on every run');
  }
  return dayjs.utc(value);
}
