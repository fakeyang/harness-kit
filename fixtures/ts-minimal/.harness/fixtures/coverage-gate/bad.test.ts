import { describe, expect, it } from 'vitest';
import { classify } from './bad';

describe('classify', () => {
  it('classifies positive numbers', () => {
    expect(classify(1)).toBe('positive');
  });
});
