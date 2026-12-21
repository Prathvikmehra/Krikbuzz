/**
 * Typed in-process event bus for committed ball events.
 * Decouples the simulator transaction from downstream consumers like tomorrow's WebSocket hub.
 */
import { EventEmitter } from 'events';
import { BallDto } from './types';

class BallEventBus extends EventEmitter {
  emitBall(dto: BallDto): boolean {
    return this.emit('ball', dto);
  }

  onBall(listener: (dto: BallDto) => void): this {
    return this.on('ball', listener);
  }

  offBall(listener: (dto: BallDto) => void): this {
    return this.off('ball', listener);
  }
}

export const ballBus = new BallEventBus();
