import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';

describe('[ui-shell] App', () => {
  it('shows the product name and a plain-language status from the shared core', () => {
    render(<App />);
    expect(screen.getByRole('heading', { name: 'Unlisted' })).toBeInTheDocument();
    expect(screen.getByTestId('example-status')).toHaveTextContent('Sent and waiting');
  });
  it('[ui-pages] shows the page of the address, and says so if there is none', () => {
    window.history.pushState(null, '', '/nowhere');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'This page does not exist' })).toHaveFocus();
    fireEvent.click(screen.getByRole('link', { name: 'Go to the start page' }));
    expect(screen.getByRole('heading', { name: 'Unlisted' })).toHaveFocus();
    expect(window.location.pathname).toBe('/');
  });
});
