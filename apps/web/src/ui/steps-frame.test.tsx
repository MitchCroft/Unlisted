import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import frame from './frame.css?raw';
import { setNarrow } from './narrow.test-helper.js';
import { PageTitle } from './page-title.js';
import { StepPart, StepsFrame } from './steps-frame.js';

function show() {
  render(
    <StepsFrame
      name="Parts"
      steps={[
        { id: 'one', title: 'First', done: true, says: 'Done' },
        { id: 'two', title: 'Second', done: false },
      ]}
      count="1 of 2 parts done"
      foot="Stop at any time"
      beside={{ title: 'The letter', show: 'See it', back: 'Back', content: <p>Dear all</p> }}
    >
      <PageTitle>Set up</PageTitle>
      <StepPart id="one" number={1} title="First">
        <input aria-label="Name" />
      </StepPart>
      <StepPart id="two" number={2} title="Second">
        Text
      </StepPart>
    </StepsFrame>,
  );
}
const steps = () => within(screen.getByRole('navigation', { name: 'Parts' })).getAllByRole('link');

beforeEach(() => {
  setNarrow(false);
});

describe('[ui-parts] a page with several parts', () => {
  it('leads to each part with a link of the page, and says which are done', () => {
    show();
    expect(steps().map((link) => link.getAttribute('href'))).toEqual(['#one', '#two']);
    expect(steps()[0]).toHaveTextContent('First Done');
    for (const link of steps()) {
      const id = link.getAttribute('href')?.slice(1) ?? '';
      expect(document.getElementById(id)).toHaveAttribute('tabindex', '-1');
    }
  });

  it('says which part somebody is reading', () => {
    show();
    const at: Record<string, number> = { one: 40, two: 900 };
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      return { top: at[this.id] ?? 0 } as DOMRect;
    });
    const reading = () => steps().map((link) => link.getAttribute('aria-current'));
    expect(reading()).toEqual(['step', null]);
    Object.assign(at, { one: -500, two: 100 });
    fireEvent.scroll(screen.getByRole('main'));
    expect(reading()).toEqual([null, 'step']);
    vi.restoreAllMocks();
  });

  it('scrolls only its middle, whatever is in it', () => {
    expect(/\.ui-steps > main \{([^}]*)\}/.exec(frame)?.[1]).toMatch(/position: relative;/);
  });

  it('shows a phone one of the two, and keeps what was typed', () => {
    setNarrow(true);
    show();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tess' } });
    expect(screen.queryByText('Dear all')).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'See it' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('The letter');
    expect(screen.getByText('Dear all')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Set up');
    expect(screen.getByLabelText('Name')).toHaveValue('Tess');
  });
});
