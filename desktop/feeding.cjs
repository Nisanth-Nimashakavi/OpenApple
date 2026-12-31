'use strict';
class FeedCoordinator {
  constructor(dependencies) {
    Object.assign(this, dependencies);
    this.busy = false;
  }
  async decide(message) {
    if (this.busy) throw new Error('An apple is already being handled');
    const { backend, reviews, delivery, targets, release, showRequest } = this;
    if (!reviews.current || reviews.current.id !== message.id)
      throw new Error('This review is no longer active');
    this.busy = true;
    try {
      const current = reviews.current;
      const target = current && targets.get(current.id);
      // From here clicks and keys belong to the terminal, while the apple stays on screen.
      if (message.outcome === 'approved') release?.(!!target && current.source !== 'mcp');
      if (message.outcome === 'approved' && current?.source !== 'mcp' && target) {
        try {
          await delivery.prepare(target);
        } catch (error) {
          // Look the chat up again, or a renamed one would be refused forever.
          targets.delete(current.id);
          await showRequest(current, 1);
          throw error;
        }
      }
      let result;
      try {
        result = await reviews.decide(
          message.id,
          message.outcome,
          message.note || '',
          message.variety,
        );
      } catch (error) {
        // Nothing was saved, so the apple goes back to the cursor.
        if (reviews.current === current) await showRequest(current, 1).catch(() => {});
        throw error;
      }
      if (result.state === 'approved') this.onCommitted?.();
      if (result.state === 'approved' && target) {
        result = await backend.call('delivery', { request_id: result.id, status: 'sending' });
        try {
          await delivery.prepare(target);
          await delivery.send(target, result.variety, result.note);
          result = await backend.call('delivery', { request_id: result.id, status: 'sent' });
        } catch (error) {
          result = await backend.call('delivery', { request_id: result.id, status: 'failed' });
          result.deliveryError = error.message;
        }
      }
      targets.delete(result.id);

      return result;
    } finally {
      this.busy = false;
    }
  }
}
module.exports = { FeedCoordinator };
