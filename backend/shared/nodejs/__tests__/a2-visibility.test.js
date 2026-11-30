const { parseArgs, nextVisibility } = require('../../../scripts/a2-visibility');

describe('a2-visibility', () => {
  it('adds and removes preview users without duplicates and keeps the hidden flag', () => {
    expect(nextVisibility({ isHidden: true, previewUserIds: ['a'] }, { add: ['b', 'a'], remove: [] })).toEqual({ isHidden: true, previewUserIds: ['a', 'b'] });
    expect(nextVisibility({ isHidden: true, previewUserIds: ['a', 'b'] }, { add: [], remove: ['a'] })).toEqual({ isHidden: true, previewUserIds: ['b'] });
  });

  it('go-live and hide flip only the flag', () => {
    expect(nextVisibility({ isHidden: true, previewUserIds: ['a'] }, { goLive: true })).toEqual({ isHidden: false, previewUserIds: ['a'] });
    expect(nextVisibility({ isHidden: false }, { hide: true })).toEqual({ isHidden: true, previewUserIds: [] });
  });

  it('refuses nothing-to-do and conflicting options', () => {
    expect(() => parseArgs([])).toThrow('Nothing to do');
    expect(() => parseArgs(['--go-live', '--hide'])).toThrow('not both');
    expect(parseArgs(['--add-preview', 'x@y.z', '--add-preview', 'u2'])).toMatchObject({ add: ['x@y.z', 'u2'] });
  });
});
