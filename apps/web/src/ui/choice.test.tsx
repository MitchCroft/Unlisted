import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox, CheckboxList, Choices, Segments, Switch } from './choice.js';

describe('[ui-parts] choices and switches', () => {
  it('ask one question, with an explanation for each answer', () => {
    const chosen = vi.fn();
    render(
      <Choices
        question="How long replies are kept"
        value="year"
        options={[
          { value: 'year', label: 'For 12 months' },
          { value: 'other', label: 'For another time', more: <p>Which one?</p> },
          { value: 'mine', label: 'Until I remove them', small: 'They go when you say so.' },
        ]}
        onChange={chosen}
      />,
    );
    expect(screen.getByRole('radiogroup', { name: 'How long replies are kept' })).toBeVisible();
    expect(screen.getByRole('radio', { name: 'For 12 months' })).toBeChecked();
    // What belongs to one answer is there only while it is chosen.
    expect(screen.queryByText('Which one?')).not.toBeInTheDocument();
    const last = screen.getByRole('radio', { name: 'Until I remove them' });
    expect(last).toHaveAccessibleDescription('They go when you say so.');
    fireEvent.click(last);
    expect(chosen).toHaveBeenCalledWith('mine');
  });

  it('have a list of which each can be ticked, with what belongs to one of them', () => {
    const ticked = vi.fn();
    render(
      <CheckboxList label="Which of these">
        <Checkbox label="First" checked={false} more={<p>About the first</p>} onChange={ticked} />
        <Checkbox label="Second" checked onChange={vi.fn()} />
      </CheckboxList>,
    );
    const list = within(screen.getByRole('group', { name: 'Which of these' }));
    expect(list.getAllByRole('checkbox')).toHaveLength(2);
    expect(list.getByText('About the first')).toBeVisible();
    fireEvent.click(list.getByRole('checkbox', { name: 'First' }));
    expect(ticked).toHaveBeenCalledWith(true);
  });

  it('can have an answer that cannot be chosen now', () => {
    render(
      <>
        <Choices
          question="How many"
          value="few"
          options={[
            { value: 'few', label: 'Few' },
            { value: 'all', label: 'All', disabled: true },
          ]}
          onChange={vi.fn()}
        />
        <Checkbox label="More" checked={false} disabled onChange={vi.fn()} />
      </>,
    );
    expect(screen.getByRole('radio', { name: 'Few' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: 'All' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'More' })).toBeDisabled();
  });

  it('show what belongs to the chosen answer', () => {
    render(
      <Choices
        question="How long"
        value="other"
        options={[{ value: 'other', label: 'Another time', more: <p>Which one?</p> }]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Which one?')).toBeInTheDocument();
  });

  it('keep two questions with the same answers apart', () => {
    const options = [{ value: 'yes', label: 'Yes' }];
    const change = vi.fn();
    render(
      <>
        <Choices question="One" value="yes" options={options} onChange={change} />
        <Choices question="Two" value="yes" options={options} onChange={change} />
      </>,
    );
    const names = screen.getAllByRole('radio').map((radio) => radio.getAttribute('name'));
    expect(new Set(names).size).toBe(2);
  });

  it('can be a row of short answers', () => {
    const chosen = vi.fn();
    render(
      <Segments
        question="Show"
        value="all"
        options={[
          { value: 'all', label: 'All' },
          { value: 'new', label: 'Unread' },
        ]}
        onChange={chosen}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Unread' }));
    expect(screen.getByRole('radiogroup', { name: 'Show' })).toBeInTheDocument();
    expect(chosen).toHaveBeenCalledWith('new');
  });

  it('can be a tick with an error', () => {
    const ticked = vi.fn();
    render(
      <Checkbox
        label="I agree to this"
        small="You can take it back."
        error="Without your agreement no letter can be written."
        checked={false}
        onChange={ticked}
      />,
    );
    const box = screen.getByRole('checkbox', { name: 'I agree to this' });
    expect(box).toBeInvalid();
    expect(box).toHaveAccessibleDescription(
      'Without your agreement no letter can be written. You can take it back.',
    );
    fireEvent.click(box);
    expect(ticked).toHaveBeenCalledWith(true);
  });

  it('can be a switch, which says that it is one', () => {
    const switched = vi.fn();
    render(<Switch label="Keep the text of replies" checked onChange={switched} />);
    const it_ = screen.getByRole('switch', { name: 'Keep the text of replies' });
    expect(it_).toBeChecked();
    fireEvent.click(it_);
    expect(switched).toHaveBeenCalledWith(false);
  });
});
