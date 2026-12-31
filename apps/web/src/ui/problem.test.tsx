import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './button.js';
import { Problem, type Failure } from './problem.js';

const answer = (status: number, body: unknown): Failure => ({ kind: 'answer', status, body });
const wentWrong = (problemCode: unknown) =>
  answer(500, { statusCode: 500, message: 'made-up-marker', problemCode });
const shown = () => screen.getByRole('alert');

describe('[problem-message] a failure', () => {
  it('shows the sentence with the code of the server in brackets, and what to do', () => {
    render(<Problem failure={wentWrong('APP-01')} />);
    expect(shown()).toHaveTextContent(/^Something went wrong \(APP-01\) ?Try again/);
    expect(shown()).toHaveTextContent('ask your admin and give them the code');
    // By itself, so that a double click or a long press takes the code and nothing else.
    expect(screen.getByText('APP-01').tagName).toBe('CODE');
  });

  it('can say what did not work, what it means, and offer a way on', () => {
    render(
      <Problem
        failure={wentWrong('BROKERS-01')}
        title="The newest list of companies cannot be fetched"
        actions={<Button onClick={vi.fn()}>Try again</Button>}
      >
        Nothing was sent.
      </Problem>,
    );
    expect(shown()).toHaveTextContent(
      /^The newest list of companies cannot be fetched \(BROKERS-01\) ?Nothing was sent\./,
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows a code that this version does not know, because the page may be older', () => {
    render(<Problem failure={wentWrong('MADEUP-42')} />);
    expect(shown()).toHaveTextContent('Something went wrong (MADEUP-42)');
  });

  it.each([
    ['no answer at all', { kind: 'no-answer' }, 'Unlisted does not answer'],
    ['one while the server stops', answer(503, { statusCode: 503 }), 'Unlisted is not ready'],
    ['an answer without a code', answer(500, {}), 'Something went wrong'],
    ['a page of a proxy', answer(502, '<html>made-up-marker</html>'), 'Something went wrong'],
    ['nothing in it', answer(500, null), 'Something went wrong'],
    ['a code that is none', wentWrong('made-up-marker <b>'), 'Something went wrong'],
    ['a code that is no text', wentWrong(['APP-01']), 'Something went wrong'],
  ] as const)('makes no code up for %s', (_what, failure, sentence) => {
    render(<Problem failure={failure} />);
    expect(shown()).toHaveTextContent(new RegExp(`^${sentence}`));
    expect(shown()).not.toHaveTextContent(/\(|made-up-marker|[A-Z]+-\d\d|the code/);
    expect(shown().textContent.length).toBeGreaterThan(sentence.length + 20);
  });
});
