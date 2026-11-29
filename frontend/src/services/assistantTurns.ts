/** One owner for typed and spoken turns. Cancellation fences late UI/actions. */
export class AssistantTurns {
  private epoch = 0
  private occupied = false
  begin(): number | null {
    if (this.occupied) return null
    this.occupied = true
    return ++this.epoch
  }
  current(ticket: number) { return this.occupied && ticket === this.epoch }
  finish(ticket: number) { if (this.current(ticket)) this.occupied = false }
  cancel() { this.epoch++; this.occupied = false }
  get busy() { return this.occupied }
}
