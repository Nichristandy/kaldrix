/** A failure whose message is safe to show to the owner. Anything else is reported generically. */
export class ProcessingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProcessingError';
    this.expose = true;
  }
}
