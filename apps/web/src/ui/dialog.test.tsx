import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Question } from './dialog.js';

function setup() {
  const onYes = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <Question title="Send 12 letters?" yes="Send 12 letters" onYes={onYes} onClose={onClose}>
      <p>Nobody can call them back.</p>
    </Question>,
  );
  return { onYes, onClose, ...view, dialog: screen.getByRole('dialog') };
}

describe('[ui-parts] a dialog with a question', () => {
  it('can have other words on the button that goes back', () => {
    const onClose = vi.fn();
    render(
      <Question
        title="Take it back?"
        yes="Take back"
        no="Keep it"
        onYes={vi.fn()}
        onClose={onClose}
      >
        <p>Nobody can use it then.</p>
      </Question>,
    );
    expect(screen.queryByRole('button', { name: 'Go back' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('has the question as its name, and starts there, so that it is read first', () => {
    const { dialog } = setup();
    expect(dialog).toHaveAccessibleName('Send 12 letters?');
    expect(dialog).toHaveAttribute('open');
    expect(screen.getByRole('heading', { name: 'Send 12 letters?' })).toHaveFocus();
  });

  it('does something only when somebody presses the button that says it', () => {
    const { onYes, onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onYes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send 12 letters' }));
    expect(onYes).toHaveBeenCalledTimes(1);
  });

  it('does it once when somebody presses twice, and again after the screen has shown something', () => {
    const onYes = vi.fn();
    const question = (busy: boolean) => (
      <Question title="Send?" yes="Send" onYes={onYes} onClose={vi.fn()} busy={busy}>
        <p>Text</p>
      </Question>
    );
    const { rerender } = render(question(false));
    const send = screen.getByRole('button', { name: 'Send' });
    send.focus();
    fireEvent.click(send);
    fireEvent.click(send);
    expect(onYes).toHaveBeenCalledTimes(1);

    rerender(question(true));
    expect(send).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Go back' })).toBeEnabled();
    // A button that is switched off loses the focus, so it goes to the question.
    expect(screen.getByRole('heading', { name: 'Send?' })).toHaveFocus();
    fireEvent.click(send);
    expect(onYes).toHaveBeenCalledTimes(1);

    rerender(question(false));
    fireEvent.click(send);
    expect(onYes).toHaveBeenCalledTimes(2);
  });

  it('goes back with Escape and with a tap beside it, but not with one inside', () => {
    const { onYes, onClose, dialog } = setup();
    // The screen closes it, and not the browser by itself. So the browser is told to leave it open.
    expect(fireEvent(dialog, new Event('cancel', { cancelable: true }))).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('Nobody can call them back.'));
    // Somebody marks text inside and lets go beside the dialog: the browser calls that a click on it.
    fireEvent.pointerDown(screen.getByText('Nobody can call them back.'));
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onYes).not.toHaveBeenCalled();
  });

  it('closes for the browser too when it goes away, which gives the focus back', () => {
    const { dialog, unmount } = setup();
    const closed = vi.spyOn(dialog as HTMLDialogElement, 'close');
    unmount();
    expect(closed).toHaveBeenCalled();
  });

  it('can be without a question', () => {
    render(
      <Question title="Whose requests?" onClose={vi.fn()}>
        <p>A list</p>
      </Question>,
    );
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Close']);
  });
});
