import { describe, expect, it } from 'vitest';
import { find, withinApp } from './address.js';

const screens = [
  { address: '/' },
  { address: '/people/new' },
  { address: '/people/:person' },
  { address: '/people/:person/letters/:letter' },
];

describe('[ui-pages] the screen of an address', () => {
  it.each([
    ['/', '/', {}],
    ['/people/new', '/people/new', {}],
    ['/people/new/', '/people/new', {}],
    ['/people/ben-2', '/people/:person', { person: 'ben-2' }],
    [
      '/people/ben/letters/req_7',
      '/people/:person/letters/:letter',
      { person: 'ben', letter: 'req_7' },
    ],
  ])('%s shows %s', (path, address, parts) => {
    expect(find(screens, path)).toEqual({ screen: { address }, parts });
  });

  it.each([
    '/nobody',
    '/People/new',
    '/people',
    '/people/',
    '/people/ben/letters',
    '/people/ben/letters/',
    '/people/ben//',
    '//',
    '//people/new',
    '//example.org/people',
    '/people/:person/more',
  ])('%s is no page', (path) => {
    expect(find(screens, path)).toBeUndefined();
  });

  it.each([
    ['an address of another server', '/people/%2F%2Fexample.org'],
    ['a way up', '/people/..%2F..'],
    ['a dot', '/people/ben.html'],
    ['something that cannot be read', '/people/%E0%A4%A'],
    ['a script', '/people/<script>'],
    ['letters of another alphabet', '/people/%D0%B1'],
    ['a name that is much too long', `/people/${'a'.repeat(101)}`],
  ])('hands no screen %s as an id', (_what, path) => {
    expect(find(screens, path)).toBeUndefined();
  });
});

describe('[ui-pages] where a link may lead', () => {
  const here = 'https://app.example.org/people/ben?all=1#top';

  it.each([
    ['/settings', 'https://app.example.org/settings'],
    ['/settings?tab=2#mail', 'https://app.example.org/settings?tab=2#mail'],
    ['#mail', 'https://app.example.org/people/ben?all=1#mail'],
    ['https://app.example.org/settings', 'https://app.example.org/settings'],
    ['https://somebody:made-up@app.example.org/settings', 'https://app.example.org/settings'],
    // One slash more is still this server, as long as nobody makes a link of the path alone.
    ['https://app.example.org//example.net/x', 'https://app.example.org//example.net/x'],
  ])('%s stays in the app', (href, full) => {
    expect(withinApp(href, here)).toBe(full);
  });

  it.each([
    'https://example.net/',
    '//example.net/x',
    '/\\example.net/x',
    '\t//example.net/x',
    'http://app.example.org/',
    'https://app.example.org:8443/',
    'https://app.example.org.example.net/',
    'blob:https://app.example.org/3f61a2',
    'javascript:alert(1)',
    'mailto:ben@example.org',
    'https://',
  ])('%s does not', (href) => {
    expect(withinApp(href, here)).toBeUndefined();
  });
});
