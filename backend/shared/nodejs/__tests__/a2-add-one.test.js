// add-one.js: one repository to dev and its plan, nothing else. Only the commands are built here; nothing is run.
const path = require('path');
const { parseArgs, commandsFor, FAR_DEADLINE } = require('../../../scripts/a2-import/add-one');
const { usernameFromRepoName } = require('../../../scripts/a2-import/lib/git');

const yes = () => true;
const repo = 'D:/a2-pilot-test/repos/compe-assignment-02-Tessa';

describe('add-one', () => {
  it('imports that one folder with a far deadline (the latest commit counts) and plans only that username', () => {
    const { username, importArgs, planArgs } = commandsFor(parseArgs(['--repo', repo]), { exists: yes, isGit: yes });
    expect(username).toBe('tessa');
    expect(importArgs.slice(1)).toEqual(['--repos', path.resolve(repo), '--deadline', FAR_DEADLINE, '--env', 'dev']);
    expect(planArgs.slice(1, 6)).toEqual(['--env', 'dev', '--only', 'tessa', '--workers']);
    expect(planArgs).toContain('--out');
    expect(new Date(FAR_DEADLINE).getTime()).toBeGreaterThan(Date.parse('2090-01-01'));
  });

  it('is dev only, needs a repo folder that is a git repository named assignment-02-<name>, and never inside this repo', () => {
    expect(() => parseArgs(['--repo', repo, '--env', 'production'])).toThrow('dev only');
    expect(() => parseArgs([])).toThrow('--repo is required');
    expect(() => parseArgs(['--repo'])).toThrow('needs a value');
    expect(() => commandsFor(parseArgs(['--repo', repo]), { exists: () => false, isGit: yes })).toThrow('not a git repository');
    expect(() => commandsFor(parseArgs(['--repo', 'D:/a2-pilot-test/repos/other-name']), { exists: yes, isGit: yes })).toThrow('assignment-02-<username>');
    expect(() => commandsFor(parseArgs(['--repo', path.join(__dirname, 'assignment-02-x')]), { exists: yes, isGit: yes })).toThrow('outside this repo');
  });

  it('the username is the part after assignment-02-, with or without a course prefix', () => {
    expect(usernameFromRepoName('assignment-02-fakeuser03')).toBe('fakeuser03');
    expect(usernameFromRepoName('compe-assignment-02-tessa')).toBe('tessa');
    expect(usernameFromRepoName('something-else')).toBe('something-else');
  });
});
