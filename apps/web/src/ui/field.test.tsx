import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SearchField, SelectField, TextArea, TextField } from './field.js';

const hint = 'What companies know you by.';

describe('[ui-parts] fields', () => {
  it('have their label as their name, and say what was typed', () => {
    const typed = vi.fn();
    render(
      <>
        <TextField label="Full name" hint={hint} value="" onChange={typed} autoComplete="name" />
        <TextArea label="Other addresses" hint={hint} value="" onChange={typed} rows={2} />
      </>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Full name' }), {
      target: { value: 'Alex Example' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Other addresses' }), {
      target: { value: 'alex@example.org' },
    });
    expect(typed.mock.calls).toEqual([['Alex Example'], ['alex@example.org']]);
    expect(screen.getByRole('textbox', { name: 'Full name' })).toHaveAttribute(
      'autocomplete',
      'name',
    );
  });

  it('can only show something, which a password manager still sees', () => {
    render(
      <TextField
        label="Address"
        hint={hint}
        value="a@example.org"
        autoComplete="username"
        readOnly
      />,
    );
    const field = screen.getByRole('textbox', { name: 'Address' });
    expect(field).toHaveAttribute('readonly');
    expect(field).toHaveAttribute('autocomplete', 'username');
  });

  it('have a hint, or a reason why they need none, which is not shown', () => {
    const { container } = render(
      <>
        <TextField label="Full name" hint={hint} value="" onChange={vi.fn()} />
        <TextField label="Town" hint={{ noneBecause: 'made-up' }} value="" onChange={vi.fn()} />
      </>,
    );
    expect(screen.getAllByRole('button').map((mark) => mark.getAttribute('aria-label'))).toEqual([
      'More about: Full name',
    ]);
    expect(container).not.toHaveTextContent('made-up');
    // @ts-expect-error A field with neither does not compile.
    const without = <TextField label="Region" value="" onChange={vi.fn()} />;
    expect(without).toBeDefined();
  });

  it('can lead from the hint to the guide', () => {
    const more = { text: hint, learnMore: 'https://example.org/guide/name' };
    render(<TextField label="Full name" hint={more} value="" onChange={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: 'More about: Full name' }),
    ).toHaveAccessibleDescription(hint);
    const link = screen.getByRole('link', { name: /^Learn more about: Full name/, hidden: true });
    expect(link).toHaveAttribute('href', more.learnMore);
  });

  it('are described by their error, which is always in sight, and by the text below them', () => {
    render(
      <TextField
        label="Town"
        hint={hint}
        below="The letters state it."
        error="Enter your town."
        value=""
        onChange={vi.fn()}
      />,
    );
    const field = screen.getByRole('textbox', { name: 'Town' });
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription('Enter your town. The letters state it.');
  });

  it('show the code when the error comes from outside', () => {
    render(
      <TextField
        label="Password"
        type="password"
        hint={hint}
        error={{ sentence: 'The mail server did not accept it.', code: 'APP-01' }}
        value=""
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Password')).toHaveAccessibleDescription(
      'The mail server did not accept it. (APP-01)',
    );
  });

  it('without an error are not marked as wrong', () => {
    render(<TextField label="Town" hint={hint} value="" onChange={vi.fn()} />);
    const field = screen.getByRole('textbox', { name: 'Town' });
    expect(field).toBeValid();
    expect(field).not.toHaveAttribute('aria-describedby');
  });

  it('let somebody choose from a list', () => {
    const chosen = vi.fn();
    render(
      <SelectField
        label="Country"
        hint={hint}
        value="AU"
        options={[
          { value: 'AU', label: 'Australia' },
          { value: 'NZ', label: 'New Zealand' },
        ]}
        onChange={chosen}
      />,
    );
    const list = screen.getByRole('combobox', { name: 'Country' });
    expect(list).toHaveDisplayValue('Australia');
    fireEvent.change(list, { target: { value: 'NZ' } });
    expect(chosen).toHaveBeenCalledWith('NZ');
  });

  it('let somebody search', () => {
    const typed = vi.fn();
    render(<SearchField label="Find a company" value="" onChange={typed} />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find a company' }), {
      target: { value: 'example' },
    });
    expect(typed).toHaveBeenCalledWith('example');
  });
});
