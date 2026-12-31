import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hint } from './hint.js';

const TEXT = 'Your full name, as companies would know it.';
const mark = (name = 'More about: Full name') => screen.getByRole('button', { name });
const isOpen = (name?: string) => mark(name).getAttribute('aria-expanded') === 'true';
const wait = (milliseconds: number) => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  render(
    <>
      <Hint label={<label htmlFor="name">Full name</label>} about="Full name" text={TEXT} />
      <input id="name" />
      <Hint
        label="Law"
        text="The law that the letter quotes."
        learnMore="https://example.org/guide/law"
      />
    </>,
  );
});
afterEach(() => {
  vi.useRealTimers();
});

describe('[ui-parts] the hint', () => {
  it('is closed at first, and read out with its mark all the same', () => {
    expect(isOpen()).toBe(false);
    expect(mark()).toHaveAccessibleDescription(TEXT);
  });

  it('opens and closes with a tap or a click, and stays open while the mouse goes away', () => {
    fireEvent.click(mark());
    expect(isOpen()).toBe(true);
    fireEvent.pointerEnter(mark(), { pointerType: 'mouse' });
    fireEvent.pointerLeave(mark(), { pointerType: 'mouse' });
    wait(1000);
    expect(isOpen()).toBe(true);
    fireEvent.click(mark());
    expect(isOpen()).toBe(false);
  });

  it('opens with the mouse, stays while the mouse is on its text, and closes after it', () => {
    const whole = screen.getByText('Full name').parentElement ?? document.body;
    fireEvent.pointerEnter(whole, { pointerType: 'mouse' });
    wait(300);
    expect(isOpen()).toBe(true);
    // The text is part of the hint, so going there does not leave it.
    expect(whole).toContainElement(screen.getByText(TEXT));
    wait(60_000);
    expect(isOpen()).toBe(true);
    fireEvent.pointerLeave(whole, { pointerType: 'mouse' });
    wait(300);
    expect(isOpen()).toBe(false);
  });

  it('opens when the keyboard reaches it, and closes when the keyboard goes on', () => {
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => {
      mark().focus();
    });
    expect(isOpen()).toBe(true);
    act(() => {
      screen.getByRole('textbox').focus();
    });
    expect(isOpen()).toBe(false);
  });

  it('closes with Escape, which then does nothing else, and keeps the focus', () => {
    const others = vi.fn();
    document.body.addEventListener('keydown', others);
    act(() => {
      mark().focus();
    });
    fireEvent.click(mark());
    if (!isOpen()) fireEvent.click(mark());
    const goesOn = fireEvent.keyDown(mark(), { key: 'Escape' });
    expect(isOpen()).toBe(false);
    expect(goesOn).toBe(false);
    expect(others).not.toHaveBeenCalled();
    expect(mark()).toHaveFocus();
    // With nothing open, Escape is for the rest of the page again.
    expect(fireEvent.keyDown(mark(), { key: 'Escape' })).toBe(true);
    document.body.removeEventListener('keydown', others);
  });

  it('closes when somebody taps elsewhere or opens another one', () => {
    fireEvent.click(mark());
    fireEvent.click(mark('More about: Law'));
    expect(isOpen()).toBe(false);
    expect(isOpen('More about: Law')).toBe(true);
    fireEvent.click(document.body);
    expect(isOpen('More about: Law')).toBe(false);
  });

  it('can lead to the guide', () => {
    fireEvent.click(mark('More about: Law'));
    const link = screen.getByRole('link', {
      name: 'Learn more about: Law (opens in a new tab)',
      hidden: true,
    });
    expect(link).toHaveAttribute('href', 'https://example.org/guide/law');
  });
});
