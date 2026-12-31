import { describe, expect, it } from 'vitest';
import colours from './colours.css?raw';

const files = import.meta.glob<string>('./**/*.css', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The colours of the standard theme, as written in colours.css: a light one and a dark one each. */
const NAMED = new Map(
  [...colours.matchAll(/--colour-([a-z-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g)].map(
    ([, name = '', light = '', dark = '']) => [name, { light, dark }],
  ),
);

/** The brightness of a colour, as WCAG 2.2 defines it. */
function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(one: string, other: string): number {
  const [light = 0, dark = 0] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ['page', 'rail', 'pane', 'paper', 'soft'] as const;
const on = (surfaces: readonly string[], ...names: string[]) =>
  names.flatMap((name) => surfaces.map((surface) => [name, surface] as const));

/** Every pair in which one colour is read on another. WCAG 2.2 AA asks for 4.5 to 1. */
const TEXT = [
  ...on([...SURFACES, 'bad-soft'], 'text'),
  ...on(SURFACES, 'text-quiet', 'accent', 'needs-you'),
  ...on(['page', 'pane', 'paper', 'soft', 'bad-soft'], 'bad'),
  ['on-button', 'button'],
  ['on-button', 'button-hover'],
  ['on-mark', 'mark'],
  // Hints and short messages are turned round.
  ['page', 'text'],
] as const;

/** Every pair in which one colour shows where a field is, or a state. Here it is 3 to 1. */
const SHAPES = [
  ...on(['page', 'pane', 'paper'], 'field'),
  ['paper', 'accent'],
  ['paper', 'field'],
  ['bad', 'bad-soft'],
] as const;

describe('[ui-parts] the named colours', () => {
  it('are there in light and in dark, and nothing in colours.css is left out of this test', () => {
    expect(NAMED.size).toBe(19);
    expect(colours.match(/--colour-[a-z-]+: light-dark/g)).toHaveLength(NAMED.size);
  });

  const check = (least: number) => (name: string, surface: string) => {
    for (const theme of ['light', 'dark'] as const) {
      const [one, other] = [NAMED.get(name)?.[theme], NAMED.get(surface)?.[theme]];
      if (one === undefined || other === undefined) throw new Error(`No ${name} or ${surface}`);
      expect(contrast(one, other), theme).toBeGreaterThanOrEqual(least);
    }
  };

  it.each(TEXT)('can be read: %s on %s', check(4.5));
  it.each(SHAPES)('can be told apart: %s on %s', check(3));

  it('are the only colours that the styles use', () => {
    const others = Object.entries(files).filter(([name]) => name !== './colours.css');
    expect(others.length).toBeGreaterThan(2);
    for (const [name, css] of others) {
      expect(css.match(/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch|oklab)\(/gi), name).toBeNull();
      const used = [...css.matchAll(/var\(--colour-([a-z-]+)\)/g)].map(([, colour]) => colour);
      for (const colour of used) expect([...NAMED.keys()], name).toContain(colour);
    }
  });

  it('are not needed behind a dialog, where older browsers know no variables', () => {
    expect(colours).toMatch(/\.ui-dialog::backdrop \{\s*background: rgb\([^)]*\);/);
    for (const css of Object.values(files)) expect(css).not.toMatch(/::backdrop \{[^}]*var\(/);
  });

  it('mark the title of what is chosen on the overview', () => {
    expect(files['./frame.css']).toMatch(
      /\.ui-columns-wide [^{}]*\.ui-row\[aria-current\] b \{\s*color: var\(--colour-accent\);/,
    );
  });

  it('come from no other server, and neither does a font', () => {
    for (const css of Object.values(files)) expect(css).not.toMatch(/https?:|\/\/|data:/);
  });
});
