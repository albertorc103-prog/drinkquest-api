import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsBoolean } from 'class-validator';
import { ToBoolean } from './to-boolean.util';

class BoolProbe {
  @ToBoolean()
  @IsBoolean()
  flag!: boolean;
}

function transformFlag(value: unknown, enableImplicitConversion = false): unknown {
  return plainToInstance(
    BoolProbe,
    { flag: value },
    enableImplicitConversion ? { enableImplicitConversion: true } : undefined,
  ).flag;
}

describe('ToBoolean', () => {
  it('maps common truthy values', () => {
    expect(transformFlag(true)).toBe(true);
    expect(transformFlag('true')).toBe(true);
    expect(transformFlag(1)).toBe(true);
    expect(transformFlag('1')).toBe(true);
  });

  it('maps common falsy values', () => {
    expect(transformFlag(false)).toBe(false);
    expect(transformFlag('false')).toBe(false);
    expect(transformFlag(0)).toBe(false);
    expect(transformFlag('0')).toBe(false);
  });

  it('survives enableImplicitConversion for "false"/"0"', () => {
    expect(transformFlag('false', true)).toBe(false);
    expect(transformFlag('0', true)).toBe(false);
    expect(transformFlag('true', true)).toBe(true);
    expect(transformFlag(false, true)).toBe(false);
  });

  it('leaves ambiguous strings for IsBoolean', () => {
    expect(transformFlag('yes')).toBe('yes');
    expect(transformFlag('yes', true)).toBe('yes');
  });
});
