import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PretendServer } from './server/pretend/pretend-server.js';
import { openApp, settled } from './server/pretend/open-app.js';
import { BEN, ZOE } from './server/pretend/world.js';

const heading = (name: string) => screen.getByRole('heading', { name, level: 1 });

describe('[ui-pages] the way into the app', () => {
  it('leads whoever has nobody yet straight into the set-up', async () => {
    const pretend = new PretendServer();
    pretend.world.people.clear();
    await openApp('/', pretend);
    expect(heading('Set up your requests')).toHaveFocus();
    expect(screen.queryByRole('link', { name: /Go back without/ })).toBeNull();
  });

  it('leads everybody else to their own requests, in whatever order the people come', async () => {
    const pretend = new PretendServer();
    const { world } = pretend;
    const zoe = world.of(ZOE);
    world.people.delete(ZOE);
    world.people.set(ZOE, zoe);
    await openApp('/', pretend);
    expect(heading('6 things to do')).toHaveFocus();
  });

  it('leads to the repair if the only person cannot be read', async () => {
    const pretend = new PretendServer();
    pretend.world.people.delete(BEN);
    pretend.world.of(ZOE).isDamaged = true;
    await openApp('/', pretend);
    expect(heading('Enter the details again')).toBeInTheDocument();
  });

  it('says so if there is no page at the address', async () => {
    await openApp('/nowhere');
    expect(heading('This page does not exist')).toHaveFocus();
    fireEvent.click(screen.getByRole('link', { name: 'Go to the start page' }));
    await settled();
    expect(heading('6 things to do')).toHaveFocus();
    expect(window.location.pathname).toBe('/');
  });
});

describe('[ui-pages] the texts of all screens', () => {
  const files = import.meta.glob<string>(
    ['./**/*.tsx', '!./**/*.test.tsx', '!./show*/**', '!./server/pretend/**'],
    { query: '?raw', import: 'default', eager: true },
  );

  it('[accessibility] stand in the files for texts and nowhere else', () => {
    expect(Object.keys(files).length).toBeGreaterThan(20);
    for (const [name, code] of Object.entries(files)) {
      // Words between two tags, or in something that people see or hear.
      expect(code.match(/>\s*[A-Z][a-z]+[^<>{}();=]*<\//g), name).toBeNull();
      expect(
        code.match(
          /\b(aria-label|placeholder|title|alt|label|hint|lead|summary|what|yes)="[^"]+"/g,
        ),
        name,
      ).toBeNull();
      // A sentence in a string.
      expect(code.match(/(?<!Error\(|noneBecause: )'[A-Z][a-z]+ [^'\n]*'/g), name).toBeNull();
    }
  });

  it('[plain-language] say "company", and never that something is deleted', () => {
    const texts = import.meta.glob<string>('./**/texts.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    expect(Object.keys(texts).length).toBeGreaterThan(4);
    for (const [name, code] of Object.entries(texts)) {
      const sentences = code.replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');
      expect(sentences, name).not.toMatch(/broker|deleted|upstream/i);
    }
  });
});
