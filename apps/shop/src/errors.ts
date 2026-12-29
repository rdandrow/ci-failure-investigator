/** A problem to show the shopper, with the HTTP status that goes with it. */
export class UserError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
