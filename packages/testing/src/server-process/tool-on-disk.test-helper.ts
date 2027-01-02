import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  areSameLetters,
  asRequestRef,
  UpstreamError,
  type JobHold,
  type LetterId,
  type MailboxLogin,
  type PersonFolders,
  type PersonId,
  type ReadRepliesResult,
  type ReplyTextReader,
  type SendOptions,
  type SendResult,
  type ShownLetter,
  type UpstreamRecord,
  type UpstreamRequest,
  type UpstreamRuns,
  type WaitingForm,
  type WrittenReminders,
  type WaitingLetter,
} from '@unlisted/core';
import type { ServerGateway } from '../../../../apps/server/src/worker/writing-gateway.js';

/**
 * A made-up removal tool that keeps what it knows in the folder of the person, so that it is still there
 * after its process was killed, as with the real one. Its mail server is a file: whatever is in there has
 * gone. Another file beside it is the mailbox of the person. It knows only what sending and the look for
 * replies need. All data is synthetic.
 */
export interface OnDisk {
  readonly folders: Pick<PersonFolders, 'open'>;
  readonly runs: UpstreamRuns;
  /** The file of the mail server. */
  readonly delivered: string;
  /** Is waited for at each step inside of a send. */
  readonly step: (name: string) => Promise<void>;
}

interface Company {
  readonly ref: string;
  readonly name: string;
  readonly letters: readonly OneLetter[];
  /** What it has read of this company. */
  readonly replies?: readonly Omit<MailOfCompany, 'ref' | 'text'>[];
}
/** A mail in the mailbox of the person. */
export interface MailOfCompany {
  readonly mailId: string;
  readonly ref: string;
  readonly kind: string;
  readonly text: string;
}
interface OneLetter {
  readonly followUp?: string;
  readonly text: string;
  readonly state: 'waits' | 'sent' | 'left-out';
  readonly id?: string;
}

/** The first letters of so many companies, and answers to so many others that have had theirs. */
export const companies = (first: number, answers: number): readonly Company[] =>
  Array.from({ length: first + answers }, (_, index) => {
    const number = String(index + 1);
    const text = (what: string): string => `${what} to company ${number}.\nIt has two lines.`;
    const ref = `req-0000000${number}`;
    const name = `Company ${number}`;
    if (index < first) return { ref, name, letters: [{ text: text('First'), state: 'waits' }] };
    return {
      ref,
      name,
      letters: [
        { text: text('First'), state: 'sent', id: '<before@example.org>' },
        { followUp: 'answer-wants_id', text: text('Answer'), state: 'waits' },
      ],
    };
  });

export const writeCompanies = (folder: string, all: readonly Company[]): void => {
  // As upstream does: all of it, or nothing.
  writeFileSync(join(folder, 'state.new'), JSON.stringify(all));
  renameSync(join(folder, 'state.new'), join(folder, 'state.json'));
};

const mailboxBeside = (delivered: string): string => join(dirname(delivered), 'mailbox.json');
export const writeMailbox = (delivered: string, mails: readonly MailOfCompany[]): void => {
  writeFileSync(mailboxBeside(delivered), JSON.stringify(mails));
};
const mailsBeside = (delivered: string): readonly MailOfCompany[] =>
  JSON.parse(readFileSync(mailboxBeside(delivered), 'utf8')) as readonly MailOfCompany[];

/** Gives the texts of the made-up mailbox. */
export const textsOnDisk = (
  delivered: string,
  step: OnDisk['step'],
): Pick<ReplyTextReader, 'read'> => ({
  read: async (_mailbox, { mailIds }) => {
    await step('before a text is read');
    return {
      foldersNotFound: [],
      mails: mailsBeside(delivered).flatMap(({ mailId, ref, text }, index) =>
        mailIds.includes(mailId)
          ? [
              {
                ...{ mailId, withThisId: 1, outcome: 'read', ref: asRequestRef(ref) },
                ...{ receivedAt: SENT_AT, place: [0, index] as const },
                senderAddress: `privacy@${ref}.example.org`,
                content: {
                  ...{ sender: 'Privacy team', subject: `Re: [${ref}]`, text },
                  ...{ isCut: false, hasAttachments: false },
                },
              },
            ]
          : [],
      ),
    };
  },
});

export const lettersIn = (file: string): readonly WaitingLetter[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as WaitingLetter)
    : [];

export class ToolOnDisk implements ServerGateway {
  constructor(private readonly parts: OnDisk) {}

  /** The letters stay as they are: the details are the same. */
  setProfile(personId: PersonId): Promise<void> {
    return this.change(personId, () => Promise.resolve());
  }

  prepare(): Promise<never> {
    return Promise.reject(new UpstreamError('refused', 'This one writes no letters'));
  }

  /** Nobody is late here. */
  writeReminders(personId: PersonId): Promise<WrittenReminders> {
    return this.change(personId, () => Promise.resolve({ reminders: 0 }));
  }

  setAside(personId: PersonId, letter: ShownLetter): Promise<void> {
    return this.change(personId, (folder) => {
      this.settle(folder, letter, 'left-out');
      return Promise.resolve();
    });
  }

  markSent(personId: PersonId, letter: ShownLetter): Promise<void> {
    return this.change(personId, (folder) => {
      this.settle(folder, letter, 'sent');
      return Promise.resolve();
    });
  }

  /** As upstream: all that waits, the answers first, and first letters up to the limit. */
  sendQueued(
    personId: PersonId,
    _mailbox: unknown,
    { approved, limit = Infinity }: SendOptions,
    hold: JobHold,
  ): Promise<SendResult> {
    const nothing = { bounced: [], doubtfulBounces: [], refused: [], heldForConsent: 0 };
    return this.change(personId, async (folder) => {
      const waiting = waitingIn(read(folder));
      if (!areSameLetters(waiting, approved)) {
        return { ...nothing, sent: [], stopped: 'letters-changed', mayHaveGone: 'none' };
      }
      const isFirst = ({ followUp }: LetterId): boolean => followUp === undefined;
      const going = [
        ...waiting.filter((letter) => !isFirst(letter)),
        ...waiting.filter(isFirst).slice(0, limit),
      ];
      const sent: LetterId[] = [];
      for (const letter of going) {
        if (!(await hold.confirm())) {
          return { ...nothing, sent, stopped: 'interrupted', mayHaveGone: 'none' };
        }
        await this.parts.step('before the mail server has it');
        appendFileSync(this.parts.delivered, `${JSON.stringify(letter)}\n`);
        await this.parts.step('after the mail server has it');
        this.settle(
          folder,
          letter,
          'sent',
          `<${letter.ref}-${letter.followUp ?? 'first'}@example.org>`,
        );
        const { followUp, ref } = letter;
        sent.push({ ref, ...(followUp === undefined ? {} : { followUp }) });
        await this.parts.step('after it is written down');
      }
      return { ...nothing, sent, mayHaveGone: 'none' };
    });
  }

  /** As upstream: each mail once, and its record after each. */
  readReplies(
    personId: PersonId,
    _mailbox: MailboxLogin,
    hold: JobHold,
  ): Promise<ReadRepliesResult> {
    return this.change(personId, async (folder) => {
      for (const { text: _text, ref, ...mail } of mailsBeside(this.parts.delivered)) {
        const all = read(folder);
        if (all.some(({ replies = [] }) => replies.some(({ mailId }) => mailId === mail.mailId))) {
          continue;
        }
        if (!(await hold.confirm())) return { ...NOTHING_READ, stopped: 'interrupted' };
        await this.parts.step('before a reply is written down');
        writeCompanies(
          folder,
          all.map((company) =>
            company.ref === ref
              ? { ...company, replies: [...(company.replies ?? []), mail] }
              : company,
          ),
        );
        await this.parts.step('after a reply is written down');
      }
      return NOTHING_READ;
    });
  }

  /** No company of this one has a form. */
  listForms(): Promise<readonly WaitingForm[]> {
    return Promise.resolve([]);
  }

  reportForm(): Promise<never> {
    return Promise.reject(new UpstreamError('refused', 'This one has no forms'));
  }

  addReply(): Promise<never> {
    return Promise.reject(new UpstreamError('refused', 'This one takes no pasted answers'));
  }

  async readRecord(personId: PersonId): Promise<UpstreamRecord> {
    return recordOf(read(await this.parts.folders.open(personId)));
  }

  private settle(
    folder: string,
    { ref, ...letter }: ShownLetter,
    state: 'sent' | 'left-out',
    id?: string,
  ): void {
    const followUp = 'followUp' in letter ? letter.followUp : undefined;
    const before = read(folder);
    const isIt = (company: Company, each: OneLetter): boolean =>
      company.ref === ref && each.followUp === followUp && each.state === 'waits';
    const all = before.map((company) => ({
      ...company,
      letters: company.letters.map((each) =>
        isIt(company, each) ? { ...each, state, ...(id === undefined ? {} : { id }) } : each,
      ),
    }));
    if (!before.some((company) => company.letters.some((each) => isIt(company, each))))
      throw new UpstreamError('refused', 'This letter does not wait');
    writeCompanies(folder, all);
  }

  /** Tells what it does to the record, as the real gateway. */
  private async change<Result>(
    personId: PersonId,
    work: (folder: string) => Promise<Result>,
  ): Promise<Result> {
    const { folders, runs } = this.parts;
    const folder = await folders.open(personId);
    runs.starts(personId, recordOf(read(folder)).fingerprint);
    try {
      return await work(folder);
    } finally {
      runs.ended(personId, recordOf(read(folder)));
    }
  }
}

const NOTHING_READ: ReadRepliesResult = {
  ...{ replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] },
};

const read = (folder: string): readonly Company[] =>
  JSON.parse(readFileSync(join(folder, 'state.json'), 'utf8')) as readonly Company[];

const waitingIn = (all: readonly Company[]): readonly WaitingLetter[] =>
  all.flatMap(({ letters, name, ref }) =>
    letters
      .filter(({ state }) => state === 'waits')
      .map(({ followUp, text }) => ({
        ref: asRequestRef(ref),
        ...(followUp === undefined ? {} : { followUp }),
        kind: followUp === undefined ? ('first-letter' as const) : ('answer' as const),
        brokerName: name,
        to: `privacy@${ref}.example.org`,
        subject: `Privacy request [${ref}]`,
        text,
        byHandOnly: false,
      })),
  );

const ANSWERS = { waits: 'queued', sent: 'sent', 'left-out': 'set_aside' } as const;
const answerOf = (letters: readonly OneLetter[]): UpstreamRequest['answer'] => {
  const answer = letters.find(({ followUp }) => followUp !== undefined);
  return answer === undefined ? 'not_sent' : ANSWERS[answer.state];
};

/** When everything went. The tests here do not look at the time. */
const SENT_AT = new Date('2026-12-30T00:00:00Z');

function recordOf(all: readonly Company[]): UpstreamRecord {
  const requests = all
    .filter(({ letters }) => letters.some(({ state }) => state !== 'left-out'))
    .map(({ letters, name, ref, replies = [] }): UpstreamRequest => {
      const sent = letters.filter(({ state }) => state === 'sent');
      const first = letters.find(({ followUp }) => followUp === undefined);
      const hasGone = first?.state === 'sent';
      return {
        ref: asRequestRef(ref),
        brokerKey: ref,
        brokerName: name,
        ownPhoneCompany: false,
        state: hasGone ? 'sent' : 'draft',
        via: 'email',
        answer: answerOf(letters),
        reminder: 'not_written',
        sendRefused: false,
        log: [
          ...sent.map(({ followUp }) => `2026-12-30 ${followUp ?? 'letter'} sent`),
          ...replies.map(({ kind }) => `2026-12-30 reply ${kind}`),
        ],
        replyLines: replies.map(({ kind }, index) => ({ line: sent.length + index, kind })),
        answersFrom: {
          address: `privacy@${ref}.example.org`,
          ownDomains: [`${ref}.example.org`],
          domains: [`${ref}.example.org`],
        },
        wentLines: sent.map(({ followUp }, line) => ({
          line,
          what: followUp === undefined ? 'first-letter' : 'answer',
        })),
        letterIds: sent.flatMap(({ id }) => (id === undefined ? [] : [id])),
        ...(hasGone
          ? {
              sentAt: SENT_AT,
              sentLetter: { subject: `Privacy request [${ref}]`, text: first.text },
            }
          : {}),
      };
    });
  const waiting = waitingIn(all);
  return {
    fingerprint: createHash('sha256').update(JSON.stringify(all)).digest('hex'),
    requests,
    waiting,
    mailRead: all.flatMap(({ replies = [] }) => replies.map(({ mailId }) => mailId)),
  };
}
