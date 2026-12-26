import { wrongPermission } from './permissionCodes';

describe('wrongPermission', () => {
  it.each([undefined, null, {}, { '*': 'r', '@': 'r+', somebody: 'rw+', admin: '*' }, { somebody: ['read', 'list'] }])('has nothing to say about %j', (permissions) => {
    expect(wrongPermission(permissions)).toBeNull();
  });

  it.each(['admin', '', 'RW', 7, null])('names the code %j and who has it', (code) => {
    expect(wrongPermission({ '*': 'r', somebody: code })).toContain(`'${code}' for 'somebody'`);
  });

  it.each(['r', ['r']])('wants names, not %j', (permissions) => {
    expect(wrongPermission(permissions)).toMatch(/must be a list of names/);
  });
});
