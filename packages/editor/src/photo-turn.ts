/**
 * Which of two buttons a shared dialog works for. While something is on its way for one of them, a
 * press on the other one changes nothing, so a photo always goes where its author sent it from.
 */
export class PhotoTurn<T> {
  private isBusy = false;

  constructor(private current: T) {}

  /** For a press on the button `wanted`. Returns the one that the dialog works for. */
  press(wanted: T): T {
    if (!this.isBusy) this.current = wanted;
    return this.current;
  }

  /** Does nothing while other work is on its way. */
  async run(work: (current: T) => Promise<void>): Promise<void> {
    if (this.isBusy) return;
    this.isBusy = true;
    try {
      await work(this.current);
    } finally {
      this.isBusy = false;
    }
  }
}
