import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { QrScanner } from '../QrScanner';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const qrScannerSrc = fs.readFileSync(path.resolve(__dirname, '../QrScanner.jsx'), 'utf8');
const appCss = fs.readFileSync(path.resolve(__dirname, '../../App.css'), 'utf8');

describe('QrScanner component rendering', () => {
    it('renders the viewfinder container, loader, and cancel button', () => {
        const html = renderToStaticMarkup(
            <QrScanner onScan={() => {}} onCancel={() => {}} />
        );

        expect(html).toContain('room-scanner-container');
        expect(html).toContain('role="region"');
        expect(html).toContain('aria-label="Room QR Scanner"');
        expect(html).toContain('Starting camera...');
        expect(html).toContain('Cancel &amp; Enter Code');
        expect(html).toContain('room-scanner-cancel-btn');
        expect(html).toContain('playsInline=""');
        expect(html).toContain('autoPlay=""');
        expect(html).toContain('aria-label="Camera preview for QR code scanning"');
    });

    it('centers loading overlay via absolute inset: 0 inside viewfinder without left/transform clipping', () => {
        expect(appCss).toMatch(/\.room-scanner-loading\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/);
        expect(appCss).toMatch(/\.room-scanner-loading,\s*\.room-scanner-error\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*align-items:\s*center;[^}]*justify-content:\s*center;[^}]*text-align:\s*center;/);
    });

    it('uses non-colliding refresh-cw 24x24 SVG paths with flex gap for Flip button', () => {
        expect(qrScannerSrc).toContain('M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8');
        expect(qrScannerSrc).toContain('M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16');
        expect(qrScannerSrc).not.toContain('M20 10c0-4.418-3.582-8-8-8');
        expect(appCss).toMatch(/\.room-scanner-flip-btn\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*gap:\s*0\.4rem;/);
    });
});

