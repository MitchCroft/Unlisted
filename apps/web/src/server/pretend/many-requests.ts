import type { RequestAnswer, RequestLine } from '@unlisted/core';
import { REPLY_TO_READ } from '@unlisted/core';
import { mapped, refOf, waitingLetter, type PersonWorld } from './world.js';

const FIRST = [
  'Amber',
  'Birch',
  'Cedar',
  'Dover',
  'Elm',
  'Fern',
  'Grove',
  'Heath',
  'Iris',
  'Juniper',
];
const SECOND = ['field', 'gate', 'brook', 'stone', 'wick', 'mere', 'ford', 'ley', 'thorpe', 'moor'];
const THIRD = [
  'People Search',
  'Records',
  'Directory',
  'Lists',
  'Lookup',
  'Data',
  'Finder',
  'Contacts',
];

/** The moment that these are told from, the same as `NOW`. */
const NOW_IN_MS = Date.UTC(2026, 11, 31, 10);
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number): string => new Date(NOW_IN_MS + days * DAY).toISOString();

type Kind = Pick<RequestLine, 'status' | 'toDo'> &
  Partial<Pick<RequestLine, 'via' | 'sentAt' | 'answeredAt' | 'remindedAt' | 'next'>>;

/** What the companies of somebody look like who has used the app for some months. */
function kindOf(at: number): Kind {
  // A batch went every week.
  const week = Math.floor(at / 20) % 4;
  const sentAt = inDays(-26 + 7 * week);
  if (at < 9) return { status: mapped('needs_you', 'Draft ready'), toDo: 'check-letter' };
  if (at === 9) return { status: mapped('needs_you', 'Draft ready'), toDo: 'send-by-hand' };
  switch (at % 20) {
    case 10:
      return {
        status: mapped('needs_escalation', 'No result after the reminder'),
        toDo: 'complain',
        sentAt: inDays(-70),
        remindedAt: inDays(-28),
      };
    case 11:
    case 12:
      return {
        status: mapped('waiting_on_broker', 'Sent and waiting', 'The reminder has gone.'),
        toDo: undefined,
        sentAt: inDays(-60),
        remindedAt: inDays(-8 - week),
        next: { what: 'complain', at: inDays(6 - week) },
      };
    case 13:
    case 14:
    case 15:
      return {
        status: mapped('they_say_resolved', 'They say deleted'),
        toDo: undefined,
        sentAt,
        answeredAt: inDays(-3),
      };
    case 16:
      return {
        status: mapped('they_say_resolved', 'They say they hold nothing'),
        toDo: undefined,
        sentAt,
        answeredAt: inDays(-4),
      };
    case 17:
      return at < 40
        ? {
            status: mapped('needs_you', at < 20 ? REPLY_TO_READ : 'Form needed'),
            toDo: at < 20 ? 'read-reply' : 'fill-in-form',
            via: at < 20 ? 'email' : 'form',
            sentAt,
            answeredAt: inDays(-2),
          }
        : {
            status: mapped('closed', 'Your letter could not be delivered'),
            toDo: undefined,
            sentAt,
          };
    default:
      return {
        status: mapped(
          'waiting_on_broker',
          at % 20 === 18
            ? 'They say you are opted out. Deletion not confirmed'
            : 'Sent and waiting',
          'We wait 30 days before a reminder.',
        ),
        toDo: undefined,
        sentAt,
        answeredAt: at % 20 === 18 ? inDays(-5) : undefined,
        next: { what: 'reminder', at: inDays(4 + 7 * week) },
      };
  }
}

const nameOf = (at: number): string =>
  `${FIRST[at % 10] ?? ''}${SECOND[Math.floor(at / 10) % 10] ?? ''} ${THIRD[(at + Math.floor(at / 100)) % 8] ?? ''}`;

/** The reminder that a letter of the made-up companies can be, and the answer. */
const KINDS = [
  { kind: 'answer', followUp: 'answer-wants_details' },
  { kind: 'reminder', followUp: 'reminder' },
  { kind: 'reminder', followUp: 'reminder' },
] as const;

/**
 * Gives somebody so many letters to check in place of theirs: an answer, two reminders, and first letters.
 * Each says what a letter says about the person, so that the marks have something to mark.
 */
export function giveLetters(of: PersonWorld, count: number): void {
  const { name = '', email = '', city = '', country = '' } = of.person.details ?? {};
  of.letters = Array.from({ length: count }, (_, at) => {
    const company = nameOf(at);
    const ref = refOf(at);
    return waitingLetter(at, {
      company,
      to: `privacy@${company.toLowerCase().replaceAll(' ', '-')}.example.org`,
      subject: `Request to delete my personal data from ${name} [${ref}]`,
      text: [
        `To the privacy contact at ${company},`,
        `I am ${name}. This is my own request about my own personal information.`,
        'Under the UK GDPR, I ask you to delete what you hold about me, to stop selling it, and to tell me where you got it. Please do this without charge and within one month.',
        `Full legal name: ${name}\nEmail address: ${email}\nLocation (no street address): ${city}, ${country}`,
        name,
      ].join('\n\n'),
      ...KINDS[at],
    });
  });
  const reply = {
    id: 'reply-to-answer',
    ref: refOf(0),
    company: nameOf(0),
    receivedAt: inDays(-3),
    kind: 'wants_details',
    isRead: true,
    waitsToBeRead: false,
    text: 'kept',
  } as const;
  of.replies = [
    ...of.replies,
    {
      ...reply,
      content: {
        sender: `${nameOf(0)} <privacy@example.org>`,
        subject: 'Your request',
        text: 'Thank you. Please send us your date of birth and any former names, so that we can look for your record.',
        isCut: false,
        hasAttachments: false,
      },
      answerToSendByHand: undefined,
    },
  ];
  of.requests = of.requests.map((request) =>
    request.ref === refOf(0)
      ? {
          ...request,
          timeline: [...request.timeline, { kind: 'reply', at: reply.receivedAt, reply }],
        }
      : request,
  );
}

/** Gives somebody so many requests, all made up, in place of those that they had. */
export function giveRequests(of: PersonWorld, count: number): void {
  of.requests = Array.from({ length: count }, (_, at): RequestAnswer => {
    const { sentAt, answeredAt, remindedAt, next, via = 'email', ...kind } = kindOf(at);
    const company = nameOf(at);
    const ref = refOf(at);
    const letter = {
      ref,
      to: `privacy${String(at)}@example.org`,
      subject: 'Request to delete my personal data',
    };
    const text = (what: string) =>
      `To the privacy contact at ${company},\n\n${what}\n\nZoe Example`;
    const reply = {
      id: `reply-of-${ref}`,
      ref,
      company,
      receivedAt: answeredAt ?? '',
      kind: kind.toDo === 'read-reply' ? 'unclear' : kind.toDo === undefined ? 'done' : 'use_form',
      isRead: false,
      waitsToBeRead: kind.toDo === 'read-reply',
      text: 'kept',
    } as const;
    return {
      ...kind,
      ref,
      company,
      via,
      sentAt,
      answeredAt,
      remindedAt,
      next,
      timeline: [
        ...(sentAt === undefined
          ? []
          : [
              {
                kind: 'letter',
                at: sentAt,
                letter: {
                  ...letter,
                  kind: 'first-letter',
                  text: text('Please delete what you hold about me.'),
                },
              } as const,
            ]),
        ...(answeredAt === undefined ? [] : [{ kind: 'reply', at: answeredAt, reply } as const]),
        ...(remindedAt === undefined
          ? []
          : [
              {
                kind: 'letter',
                at: remindedAt,
                letter: {
                  ...letter,
                  followUp: 'reminder',
                  kind: 'reminder',
                  text: text('I wrote to you some weeks ago, and you have not answered.'),
                },
              } as const,
            ]),
      ],
      waiting:
        at < 10
          ? [
              waitingLetter(at, {
                company,
                text: text('Please delete what you hold about me.'),
                byHandOnly: at === 9,
              }),
            ]
          : [],
      damagedLetters: 0,
      damagedReplies: 0,
      damagedToRead: [],
      form: undefined,
      expert: { state: 'made_up', law: 'uk_gdpr', theirRef: undefined, bouncedTo: undefined },
    };
  });
  of.letters = of.requests.flatMap(({ waiting }) => waiting);
  of.person.needsYou = of.requests.filter(
    ({ status }) => status.kind === 'mapped' && status.bucket === 'needs_you',
  ).length;
  of.replies = of.requests
    .flatMap(({ timeline }) => timeline)
    .filter((entry) => entry.kind === 'reply')
    .map(({ reply }) => ({
      ...reply,
      content: {
        sender: `${reply.company} <privacy@example.org>`,
        subject: 'Your request',
        text: 'Hello, your message has been passed on to our partner team.\n\nPlease note that some of our information comes from public sources.',
        isCut: false,
        hasAttachments: false,
      },
      answerToSendByHand: undefined,
    }));
}
