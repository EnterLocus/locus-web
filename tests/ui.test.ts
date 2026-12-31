import { describe, expect, it } from 'vitest';
import {
  collectCreditLinks,
  formatHour,
  linkifyText,
  resolveLicenseInfo,
  safeExternalUrl,
} from '../src/ui/ViewerUI';
import type { AttributionItem } from '../src/types/catalog';

describe('ViewerUI formatting and attribution helpers', () => {
  it('formats 24-hour sun times cleanly including midnight and rounding wraparound', () => {
    expect(formatHour(0)).toBe('00:00');
    expect(formatHour(9.5)).toBe('09:30');
    expect(formatHour(17.8)).toBe('17:48');
    expect(formatHour(9.999)).toBe('10:00');
    expect(formatHour(23.999)).toBe('00:00');
    expect(formatHour(-1.5)).toBe('22:30');
  });

  it('sanitizes external URLs and blocks unsafe schemes', () => {
    expect(safeExternalUrl('https://creativecommons.org/licenses/by/4.0/')).toBe(
      'https://creativecommons.org/licenses/by/4.0/',
    );
    expect(safeExternalUrl('http://example.com/page')).toBe('http://example.com/page');
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,hi')).toBeNull();
    expect(safeExternalUrl('not-a-url')).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
  });

  it('maps CC-BY-4.0 and LicenseRef-EnterLocus-Example to canonical labels and URLs', () => {
    expect(resolveLicenseInfo('CC-BY-4.0')).toEqual({
      label: 'CC BY 4.0',
      url: 'https://creativecommons.org/licenses/by/4.0/',
    });
    expect(resolveLicenseInfo('LicenseRef-EnterLocus-Example')).toEqual({
      label: 'Locus Example License v1.1',
      url: 'https://enterlocus.com/asset-rights/#example-license',
    });
    expect(
      resolveLicenseInfo('Custom', {
        identifier: 'MIT',
        name: 'MIT License',
        url: 'https://opensource.org/license/mit/',
      }),
    ).toEqual({
      label: 'MIT License',
      url: 'https://opensource.org/license/mit/',
    });
  });

  it('collects deduplicated source, upstream license, and rights links', () => {
    const earthAttr: AttributionItem = {
      packageID: 'destination.earth-from-space',
      kind: 'view',
      title: 'Earth from Space',
      downloadFileName: 'destination.earth-from-space-1.1.7.locusplace',
      downloadVersion: '1.1.7',
      appVersion: '1.1.7',
      differsFromApp: false,
      packageSHA256: 'abc',
      distributionLicense: 'LicenseRef-EnterLocus-Example',
      reviewEvidence: 'audit',
      sourcePageURL: 'https://earthobservatory.nasa.gov/features/BlueMarble/BlueMarble_2002.php',
      provenanceLicense: null,
      provenanceRights: {
        statement: 'NASA media guidelines',
        url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      },
      webModifications: 'converted',
      excludedAudio: [],
    };
    const primary = resolveLicenseInfo(earthAttr.distributionLicense);
    expect(collectCreditLinks(earthAttr, primary.url)).toEqual([
      {
        label: 'Source',
        url: 'https://earthobservatory.nasa.gov/features/BlueMarble/BlueMarble_2002.php',
      },
      {
        label: 'NASA Media Guidelines',
        url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      },
    ]);

    // The pipeline emits separate notice and license links, often on one page.
    const noticeURL = 'https://enterlocus.com/asset-rights/#demo-room-notices';
    const licenseURL = 'https://creativecommons.org/publicdomain/zero/1.0/';
    const item = { ...earthAttr, thirdPartyNotices: [
      { label: 'Texture credits', noticeURL, license: 'CC0', licenseURL },
      { label: 'Duplicate', noticeURL, licenseURL: 'javascript:void(0)' },
    ] };
    const links = collectCreditLinks(item, primary.url);
    expect(links.filter(link => link.url === noticeURL)).toEqual([{ label: 'Texture credits', url: noticeURL }]);
    expect(links).toContainEqual({ label: 'CC0', url: licenseURL });
    expect(links.some(link => link.url.startsWith('javascript:'))).toBe(false);

    // Does not duplicate enterlocus.com/asset-rights/ when primary badge already links to #example-license
    const alpineAttr: AttributionItem = {
      ...earthAttr,
      packageID: 'destination.alpine-ridge',
      sourcePageURL: null,
      provenanceRights: {
        statement: 'Original Locus artwork',
        url: 'https://enterlocus.com/asset-rights/',
      },
    };
    expect(collectCreditLinks(alpineAttr, primary.url)).toEqual([]);
  });

  it('escapes HTML and linkifies inline URLs cleanly without swallowing trailing punctuation', () => {
    const html = linkifyText(
      'Clouds: MIT <tag> https://www.blauwfilms.com/mit-license-agreement. See also (https://polyhaven.com/).',
    );
    expect(html).toContain('&lt;tag&gt;');
    expect(html).toContain(
      '<a class="locus-inline-link" href="https://www.blauwfilms.com/mit-license-agreement" target="_blank" rel="noopener noreferrer">https://www.blauwfilms.com/mit-license-agreement</a>.',
    );
    expect(html).toContain(
      '(<a class="locus-inline-link" href="https://polyhaven.com/" target="_blank" rel="noopener noreferrer">https://polyhaven.com/</a>).',
    );
  });
});
