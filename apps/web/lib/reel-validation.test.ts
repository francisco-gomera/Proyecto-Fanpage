import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateClientReelCompatibility, extractFpsFromMoovBytes } from './reel-validation';
import { COMPANY_INFO } from './company';

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement('a', { href, ...props }, children),
}));

describe('Web AI Reels validation and About page (Fase 5 & 11)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('blocks image and incompatible videos and allows valid 9:16 Reels', () => {
    expect(
      evaluateClientReelCompatibility({
        isVideo: false,
        width: null,
        height: null,
        durationSec: null,
        fps: null,
      }),
    ).toMatchObject({
      eligible: false,
      reason: expect.stringContaining('vídeo/Reels'),
    });

    expect(
      evaluateClientReelCompatibility({
        isVideo: true,
        width: 1920,
        height: 1080,
        durationSec: 20,
        fps: 30,
      }),
    ).toMatchObject({
      eligible: false,
      reason: expect.stringContaining('9:16'),
    });

    expect(
      evaluateClientReelCompatibility({
        isVideo: true,
        width: 720,
        height: 1280,
        durationSec: 120,
        fps: 30,
      }),
    ).toMatchObject({
      eligible: false,
      reason: expect.stringContaining('3 y 90'),
    });

    expect(
      evaluateClientReelCompatibility({
        isVideo: true,
        width: 720,
        height: 1280,
        durationSec: 20,
        fps: 120,
      }),
    ).toMatchObject({
      eligible: false,
      reason: expect.stringContaining('24 y 60 fps'),
    });

    expect(
      evaluateClientReelCompatibility({
        isVideo: true,
        width: 1080,
        height: 1920,
        durationSec: 30,
        fps: 30,
      }),
    ).toEqual({
      eligible: true,
      reason: null,
      width: 1080,
      height: 1920,
      durationSec: 30,
      fps: 30,
    });
  });

  it('extracts FPS from a synthetic MP4 moov atom', () => {
    const makeBox = (type: string, payload: Buffer) => {
      const header = Buffer.alloc(8);
      header.writeUInt32BE(8 + payload.length, 0);
      header.write(type, 4, 'ascii');
      return Buffer.concat([header, payload]);
    };

    const hdlr = Buffer.alloc(12);
    hdlr.write('vide', 8, 'ascii');
    const mdhd = Buffer.alloc(20);
    mdhd.writeUInt32BE(30000, 12); // timescale 30000
    mdhd.writeUInt32BE(300000, 16); // 10s
    const stts = Buffer.alloc(16);
    stts.writeUInt32BE(1, 4); // 1 entry
    stts.writeUInt32BE(300, 8); // 300 frames
    stts.writeUInt32BE(1000, 12); // 1000 ticks/frame -> 30 fps

    const stbl = makeBox('stbl', makeBox('stts', stts));
    const minf = makeBox('minf', stbl);
    const mdia = makeBox(
      'mdia',
      Buffer.concat([makeBox('hdlr', hdlr), makeBox('mdhd', mdhd), minf]),
    );
    const trak = makeBox('trak', mdia);
    const moov = makeBox('moov', trak);

    expect(extractFpsFromMoovBytes(new Uint8Array(moov))).toEqual({ fps: 30 });
  });

  it('renders AboutPage publicly with COMERCIAL ANITA, S.R.L. details and tel link', async () => {
    vi.stubGlobal('React', React);
    const { default: AboutPage } = await import('../app/about/page');
    const { CompanyFooter } = await import('../components/company-footer');

    const aboutHtml = renderToStaticMarkup(React.createElement(AboutPage));
    expect(aboutHtml).toContain('Sobre nosotros');
    expect(aboutHtml).toContain(COMPANY_INFO.legalName);
    expect(aboutHtml).toContain(COMPANY_INFO.phoneDisplay);
    expect(aboutHtml).toContain(`href="${COMPANY_INFO.phoneHref}"`);
    expect(aboutHtml).toContain(COMPANY_INFO.address);

    const footerHtml = renderToStaticMarkup(React.createElement(CompanyFooter));
    expect(footerHtml).toContain(COMPANY_INFO.legalName);
    expect(footerHtml).toContain('href="/about"');
    expect(footerHtml).toContain('Sobre nosotros');
  });
});
