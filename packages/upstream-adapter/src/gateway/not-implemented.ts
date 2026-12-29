export class NotImplementedError extends Error {
  constructor(what: string) {
    super(`${what} is not implemented yet (see the task issues)`);
    this.name = 'NotImplementedError';
  }
}
