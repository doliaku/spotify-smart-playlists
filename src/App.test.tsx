import { describe, expect, it, vi } from 'vitest';
import { finishSpotifySave } from './App';

describe('saving a Spotify rule draft', () => {
  it('finishes only after the sync succeeds', async () => {
    let complete!: (result: boolean) => void;
    const finish = vi.fn();
    const saving = finishSpotifySave(
      () => new Promise((resolve) => { complete = resolve; }),
      () => true,
      finish,
    );
    expect(finish).not.toHaveBeenCalled();
    complete(true);
    await saving;
    expect(finish).toHaveBeenCalledOnce();
  });

  it.each([false, undefined])('leaves the editor open when sync fails or is skipped (%s)', async (result) => {
    const finish = vi.fn();
    await finishSpotifySave(() => result === undefined ? undefined : Promise.resolve(result), () => true, finish);
    expect(finish).not.toHaveBeenCalled();
  });

  it('does not close a different editor after a successful save', async () => {
    const finish = vi.fn();
    await finishSpotifySave(async () => true, () => false, finish);
    expect(finish).not.toHaveBeenCalled();
  });
});
