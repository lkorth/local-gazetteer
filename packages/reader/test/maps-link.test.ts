import { describe, expect, it } from 'vitest';
import { mapsUrl } from '../src/index.js';

const place = { lat: '40.00350', lng: '-99.98620', title: 'Feed & Seed (old)' };

describe('mapsUrl', () => {
  it('gives Android a geo link with a label', () => {
    expect(mapsUrl(place, 'Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/142.0')).toBe(
      'geo:40.00350,-99.98620?q=40.00350,-99.98620(Feed%20%26%20Seed%20old)',
    );
  });

  it.each([
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) Safari/604.1',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
  ])('gives Apple devices a link to Apple Maps: %s', (userAgent) => {
    expect(mapsUrl(place, userAgent)).toBe(
      'https://maps.apple.com/?ll=40.00350,-99.98620&q=Feed%20%26%20Seed%20(old)',
    );
  });

  it('leaves the link alone on other systems', () => {
    expect(mapsUrl(place, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0')).toBeNull();
    expect(mapsUrl(place, 'Mozilla/5.0 (X11; Linux x86_64) Firefox/145.0')).toBeNull();
  });
});
