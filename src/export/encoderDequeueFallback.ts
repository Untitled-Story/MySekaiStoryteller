type QueuedEncoder = {
  readonly encodeQueueSize: number
  readonly state: string
}

type EncoderConstructor = {
  prototype: object
}

const POLL_INTERVAL_MS: number = 4

/**
 * mediabunny waits for room in an encoder's queue with `encoder.addEventListener('dequeue', ...)`. Some Android
 * WebViews ship WebCodecs encoders that are not event targets, so that call throws "addEventListener is not a
 * function" as soon as the encoder falls behind. Where the method is missing, this stands in for the `dequeue`
 * event by polling the queue length.
 */
export function ensureEncoderDequeueFallback(): void {
  const constructors: (EncoderConstructor | undefined)[] = [
    typeof VideoEncoder === 'undefined' ? undefined : VideoEncoder,
    typeof AudioEncoder === 'undefined' ? undefined : AudioEncoder
  ]
  for (const constructor of constructors) {
    if (
      !constructor ||
      typeof (constructor.prototype as EventTarget).addEventListener === 'function'
    ) {
      continue
    }
    installDequeueFallback(constructor.prototype)
  }
}

export function installDequeueFallback(prototype: object): void {
  Object.defineProperty(prototype, 'addEventListener', {
    configurable: true,
    writable: true,
    value: function addEventListener(
      this: QueuedEncoder,
      type: string,
      listener: EventListenerOrEventListenerObject | null
    ): void {
      if (type !== 'dequeue' || !listener) return
      const startingSize: number = this.encodeQueueSize
      const notify = (): void => {
        const event: Event = new Event('dequeue')
        if (typeof listener === 'function') listener(event)
        else listener.handleEvent(event)
      }
      const poll = (): void => {
        if (this.state === 'closed' || this.encodeQueueSize < startingSize) {
          notify()
          return
        }
        setTimeout(poll, POLL_INTERVAL_MS)
      }
      setTimeout(poll, POLL_INTERVAL_MS)
    }
  })
  Object.defineProperty(prototype, 'removeEventListener', {
    configurable: true,
    writable: true,
    value: function removeEventListener(): void {}
  })
}
