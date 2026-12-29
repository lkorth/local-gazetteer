import { describe, expect, it } from 'vitest';
import { PhotoTurn } from '../src/photo-turn.js';

function held() {
  let finish = () => {};
  const done = new Promise<void>((resolve) => (finish = resolve));
  return { done, finish };
}

describe('PhotoTurn', () => {
  it('follows the button that someone pressed last', () => {
    const turn = new PhotoTurn('text');
    expect(turn.press('main')).toBe('main');
    expect(turn.press('text')).toBe('text');
  });

  it('keeps the button of a photo that is on its way, whichever one is pressed then', async () => {
    const turn = new PhotoTurn('text');
    turn.press('main');
    const { done, finish } = held();
    const arrived: string[] = [];
    const work = turn.run(async (from) => {
      await done;
      arrived.push(from);
    });
    expect(turn.press('text')).toBe('main');
    finish();
    await work;
    expect(arrived).toEqual(['main']);
    expect(turn.press('text')).toBe('text');
  });

  it('does one thing at a time', async () => {
    const turn = new PhotoTurn('text');
    const { done, finish } = held();
    const started: string[] = [];
    const load = (from: string) => {
      started.push(from);
      return done;
    };
    const first = turn.run(load);
    turn.press('main');
    await turn.run(load);
    expect(started).toEqual(['text']);
    finish();
    await first;
    turn.press('main');
    await turn.run(load);
    expect(started).toEqual(['text', 'main']);
  });

  it('is free again after a failure', async () => {
    const turn = new PhotoTurn('text');
    await expect(turn.run(() => Promise.reject(new Error('lost')))).rejects.toThrow('lost');
    expect(turn.press('main')).toBe('main');
  });
});
