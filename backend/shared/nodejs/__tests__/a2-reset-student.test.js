const { parseArgs, assertTestAccount, reset, counterKeyOf } = require('../../../scripts/a2-reset-student');

const makeDb = (over = {}) => {
  const calls = { deleted: [], unclaimed: [], counters: [] };
  const items = { inta_u1: [{ interviewId: 'inta_u1', sk: 'META' }, { interviewId: 'inta_u1', sk: 'T#0001' }], a2nf_u1: [{ interviewId: 'a2nf_u1', sk: 'NF#2026' }] };
  return {
    calls,
    findUserId: async (email) => (email === 'test@vt.edu' ? 'u1' : null),
    itemsOf: async (id) => items[id] || [],
    claimedImportId: async () => 'imp-1',
    deleteItem: async (key) => { calls.deleted.push(`${key.interviewId}/${key.sk}`); },
    unclaim: async (importId, userId) => { calls.unclaimed.push([importId, userId]); },
    counterOf: async (key) => (key === 'agent#u1#inta_u1' ? 30 : null),
    deleteCounter: async (key) => { calls.counters.push(key); },
    ...over,
  };
};

describe('a2-reset-student', () => {
  it('needs --email and a --test-emails list', () => {
    expect(() => parseArgs([])).toThrow('--email is required');
    expect(() => parseArgs(['--email', 'a@vt.edu'])).toThrow('--test-emails is required');
    expect(parseArgs(['--email', 'a@vt.edu', '--test-emails', 'a@vt.edu, b@vt.edu', '--yes'])).toMatchObject({ email: 'a@vt.edu', testEmails: ['a@vt.edu', 'b@vt.edu'], yes: true });
  });

  it('refuses an email that is not on the test list (any letter case is matched)', () => {
    expect(() => assertTestAccount('real@vt.edu', ['test@vt.edu'])).toThrow('not in --test-emails');
    expect(() => assertTestAccount('TEST@vt.edu', ['test@vt.edu'])).not.toThrow();
  });

  it('a real student is never read or touched', async () => {
    const db = makeDb({ findUserId: jest.fn() });
    await expect(reset({ email: 'real@vt.edu', testEmails: ['test@vt.edu'], yes: true }, db, () => {})).rejects.toThrow('not in --test-emails');
    expect(db.findUserId).not.toHaveBeenCalled();
    expect(db.calls.deleted).toEqual([]);
  });

  it('a dry run lists what it would remove and writes nothing', async () => {
    const db = makeDb();
    const lines = [];
    const out = await reset({ email: 'test@vt.edu', testEmails: ['test@vt.edu'] }, db, (l) => lines.push(l));
    expect(out).toMatchObject({ removed: 0, dryRun: true });
    expect(db.calls.deleted).toEqual([]);
    expect(db.calls.unclaimed).toEqual([]);
    expect(lines.join('\n')).toContain('DRY RUN');
    expect(lines[0]).toContain('2 interview item(s), 1 username-not-found item(s), claim on record imp-1, agent run counter at 30');
    expect(db.calls.counters).toEqual([]);
  });

  it('with --yes it removes the interview, the not-found items and the claim of that user only', async () => {
    const db = makeDb();
    const out = await reset({ email: 'test@vt.edu', testEmails: ['test@vt.edu'], yes: true }, db, () => {});
    expect(out).toEqual({ removed: 3, unclaimed: true, counterCleared: true });
    expect(db.calls.deleted).toEqual(['inta_u1/META', 'inta_u1/T#0001', 'a2nf_u1/NF#2026']);
    expect(db.calls.unclaimed).toEqual([['imp-1', 'u1']]);
    expect(db.calls.counters).toEqual(['agent#u1#inta_u1']);
  });

  it('the run counter is cleared even when nothing else is left, and only that user\'s own counter key is used', async () => {
    expect(counterKeyOf('u1')).toBe('agent#u1#inta_u1');
    const db = makeDb({ itemsOf: async () => [], claimedImportId: async () => null });
    expect(await reset({ email: 'test@vt.edu', testEmails: ['test@vt.edu'], yes: true }, db, () => {})).toEqual({ removed: 0, unclaimed: false, counterCleared: true });
    expect(db.calls.counters).toEqual(['agent#u1#inta_u1']);
  });

  it('refuses to delete an item that is not one of the user\'s student items', async () => {
    const db = makeDb({ itemsOf: async () => [{ interviewId: 'int_someone-elses-submission', sk: 'META' }] });
    await expect(reset({ email: 'test@vt.edu', testEmails: ['test@vt.edu'], yes: true }, db, () => {})).rejects.toThrow('Refusing');
    expect(db.calls.deleted).toEqual([]);
  });

  it('an unknown email in the list is an error, and a user with nothing to remove is left alone', async () => {
    await expect(reset({ email: 'ghost@vt.edu', testEmails: ['ghost@vt.edu'], yes: true }, makeDb(), () => {})).rejects.toThrow('No user');
    const db = makeDb({ itemsOf: async () => [], claimedImportId: async () => null, counterOf: async () => null });
    expect(await reset({ email: 'test@vt.edu', testEmails: ['test@vt.edu'], yes: true }, db, () => {})).toEqual({ removed: 0, unclaimed: false, counterCleared: false });
  });
});
