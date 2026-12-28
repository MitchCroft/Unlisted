import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';

describe('[ui-shell] App', () => {
  it('shows the product name and a plain-language status from the shared core', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Unlisted' })).toBeInTheDocument();
    expect(screen.getByTestId('example-status')).toHaveTextContent('Sent and waiting');
  });
});
