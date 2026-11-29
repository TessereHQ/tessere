import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { availableParallelism, hostname, totalmem } from 'node:os';
import { PROCESS_VALUE_NAMES, ProcessValues } from '.';

afterEach(() => {
  jest.restoreAllMocks();
});

describe('ProcessValues', () => {
  it('gives every value by default, as the process and the machine report them', () => {
    const values = new ProcessValues().getValues();
    expect(Object.keys(values)).toEqual(['pid', 'arch', 'platform', 'cpus', 'memory', 'hostname']);
    expect(PROCESS_VALUE_NAMES).toEqual(Object.keys(values));
    expect(values).toMatchObject({
      pid: process.pid,
      arch: process.arch,
      platform: process.platform,
      cpus: availableParallelism(),
      hostname: hostname(),
    });
    expect(values.memory).toBeLessThanOrEqual(totalmem());
  });

  it('gives the values it is asked for, in its own order, each once', () => {
    const values = new ProcessValues(['cpus', 'pid', 'cpus']);
    expect(Object.keys(values.getValues())).toEqual(['pid', 'cpus']);
    expect(values.schema.properties?.map(({ name }) => name)).toEqual(['pid', 'cpus']);
  });

  it('refuses a value it does not have, naming those it has', () => {
    expect(() => new ProcessValues(['pid', 'cpu', 'region'])).toThrow(
      "ProcessValues has no value 'cpu', 'region'. It has: pid, arch, platform, cpus, memory, hostname",
    );
  });

  it('describes its values with a schema they match', () => {
    const values = new ProcessValues();
    const given = values.getValues();
    expect(values.schema.type).toBe('object');
    for (const { name, schema, required } of values.schema.properties ?? []) {
      expect(required).toBe(true);
      expect(schema.description).toEqual(expect.any(String));
      const value = given[name];
      expect(schema.type === 'integer' ? Number.isInteger(value) : typeof value === schema.type).toBe(true);
    }
  });

  it("gives as memory the limit of the process's control group, when it is below the machine's", () => {
    const limit = Math.floor(totalmem() / 2);
    jest.spyOn(process, 'constrainedMemory').mockReturnValue(limit);
    expect(new ProcessValues(['memory']).getValues()).toEqual({ memory: limit });
  });

  it("gives as memory the machine's, when the process has no limit, or one Node can't tell", () => {
    const spy = jest.spyOn(process, 'constrainedMemory');
    spy.mockReturnValue(2 ** 64);
    expect(new ProcessValues(['memory']).getValues()).toEqual({ memory: totalmem() });
    spy.mockReturnValue(0);
    expect(new ProcessValues(['memory']).getValues()).toEqual({ memory: totalmem() });
  });
});
