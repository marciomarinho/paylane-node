import { env, envBool, envInt, requireEnv } from './env';

/**
 * Config is read once at boot, so a malformed value must fail the process rather than become a
 * surprising `NaN` on the first request that happens to use it.
 */
describe('env readers', () => {
  const KEY = 'PAYLANE_TEST_VALUE';

  afterEach(() => {
    delete process.env[KEY];
  });

  describe('env', () => {
    it('returns the value when set', () => {
      process.env[KEY] = 'set';
      expect(env(KEY, 'fallback')).toBe('set');
    });

    it('falls back when unset or empty', () => {
      expect(env(KEY, 'fallback')).toBe('fallback');
      process.env[KEY] = '';
      expect(env(KEY, 'fallback')).toBe('fallback');
    });
  });

  describe('requireEnv', () => {
    it('returns the value when set', () => {
      process.env[KEY] = 'present';
      expect(requireEnv(KEY)).toBe('present');
    });

    it('throws when missing, naming the variable', () => {
      expect(() => requireEnv(KEY)).toThrow(KEY);
    });

    it('treats an empty string as missing', () => {
      process.env[KEY] = '';
      expect(() => requireEnv(KEY)).toThrow();
    });
  });

  describe('envInt', () => {
    it('parses an integer', () => {
      process.env[KEY] = '8081';
      expect(envInt(KEY, 1)).toBe(8081);
    });

    it('falls back when unset', () => {
      expect(envInt(KEY, 8081)).toBe(8081);
    });

    /** `PORT=80a1` silently becoming NaN is how a service ends up bound nowhere. */
    it('throws on a non-integer rather than yielding NaN', () => {
      process.env[KEY] = '80a1';
      expect(() => envInt(KEY, 1)).toThrow(/must be an integer/);
      process.env[KEY] = '1.5';
      expect(() => envInt(KEY, 1)).toThrow(/must be an integer/);
    });
  });

  describe('envBool', () => {
    it('accepts true/false and 1/0', () => {
      for (const [raw, expected] of [
        ['true', true],
        ['false', false],
        ['1', true],
        ['0', false],
      ] as const) {
        process.env[KEY] = raw;
        expect(envBool(KEY, !expected)).toBe(expected);
      }
    });

    it('falls back when unset', () => {
      expect(envBool(KEY, true)).toBe(true);
    });

    /** `OUTBOX_ENABLED=yes` quietly meaning "false" would stop every event from publishing. */
    it('throws on anything else', () => {
      process.env[KEY] = 'yes';
      expect(() => envBool(KEY, false)).toThrow(/must be a boolean/);
    });
  });
});
