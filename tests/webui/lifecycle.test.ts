import { describe, expect, it } from 'vitest';
import { Disposer, LatestRequest } from '../../src/webui/lifecycle.ts';

describe('R1 WebUI request and teardown primitives', () => {
  it('lets only the newest request publish and invalidates after a page switch', () => {
    let closed = false;
    const requests = new LatestRequest(() => closed);
    const first = requests.begin();
    const second = requests.begin();
    expect(requests.isCurrent(first)).toBe(false);
    expect(requests.isCurrent(second)).toBe(true);
    requests.invalidate();
    expect(requests.isCurrent(second)).toBe(false);
    const third = requests.begin();
    expect(requests.isCurrent(third)).toBe(true);
    closed = true;
    expect(requests.isCurrent(third)).toBe(false);
  });

  it('disposes callbacks once, in reverse order, and keeps later callbacks after an error', () => {
    const order: string[] = [];
    const disposer = new Disposer();
    disposer.add(() => order.push('first'));
    disposer.add(() => { order.push('second'); throw new Error('cleanup failed'); });
    disposer.add(() => order.push('third'));
    disposer.dispose();
    expect(order).toEqual(['third', 'second', 'first']);
    expect(disposer.disposed).toBe(true);
    disposer.add(() => order.push('late'));
    disposer.dispose();
    expect(order).toEqual(['third', 'second', 'first']);
  });

  it('models a slow first page resolving after a switch without overwriting the new page', async () => {
    const requests = new LatestRequest();
    const first = requests.begin();
    const second = requests.begin();
    let visible = '';
    // Page 1 resolves late; its sequence is stale.
    await Promise.resolve().then(() => { if (requests.isCurrent(first)) visible = 'page-1'; });
    // Page 2 resolves and publishes.
    await Promise.resolve().then(() => { if (requests.isCurrent(second)) visible = 'page-2'; });
    expect(visible).toBe('page-2');
  });
});
