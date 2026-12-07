import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeThemeMenuPosition } from '../themeMenuPosition';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appCss = fs.readFileSync(path.resolve(__dirname, '../../App.css'), 'utf8');

describe('Theme Menu Viewport Positioning', () => {
    it('aligns menu right edge with trigger on desktop when space allows', () => {
        const pos = computeThemeMenuPosition({
            anchorRect: { left: 950, right: 986, top: 20, bottom: 56, width: 36, height: 36 },
            menuWidth: 280,
            menuHeight: 290,
            viewportWidth: 1280,
            viewportHeight: 800
        });

        expect(pos.left).toBe(706);
        expect(pos.left + 280).toBe(986);
        expect(pos.top).toBe(64);
        expect(pos.transformOrigin).toContain('top');
    });

    it('clamps menu inside mobile viewport when mobile more-button sits near center-left (390x844 & 360x800)', () => {
        for (const viewportWidth of [390, 360]) {
            const menuWidth = 296;
            const anchorRect = { left: 145, right: 181, top: 68, bottom: 104, width: 36, height: 36 };
            const pos = computeThemeMenuPosition({
                anchorRect,
                menuWidth,
                menuHeight: 290,
                viewportWidth,
                viewportHeight: 844
            });

            expect(pos.left).toBeGreaterThanOrEqual(12);
            expect(pos.left + menuWidth).toBeLessThanOrEqual(viewportWidth - 12);
            expect(pos.top).toBe(112);
        }
    });

    it('handles ultra-narrow 320px viewports without horizontal overflow', () => {
        const pos = computeThemeMenuPosition({
            anchorRect: { left: 120, right: 156, top: 60, bottom: 96, width: 36, height: 36 },
            menuWidth: 296,
            menuHeight: 290,
            viewportWidth: 320,
            viewportHeight: 568
        });

        expect(pos.left).toBeGreaterThanOrEqual(8);
        expect(pos.left + 296).toBeLessThanOrEqual(320 - 8);
    });

    it('flips upward cleanly above anchor when bottom space is insufficient', () => {
        const pos = computeThemeMenuPosition({
            anchorRect: { left: 200, right: 236, top: 440, bottom: 476, width: 36, height: 36 },
            menuWidth: 280,
            menuHeight: 290,
            viewportWidth: 400,
            viewportHeight: 500
        });

        expect(pos.top).toBe(142);
        expect(pos.top + 290).toBe(432);
        expect(pos.transformOrigin).toContain('bottom');
    });

    it('caps .theme-menu CSS min-width and max-width to viewport width', () => {
        expect(appCss).toMatch(/\.theme-menu\s*\{[^}]*min-width:\s*min\(260px,\s*calc\(100vw\s*-\s*16px\)\)/);
        expect(appCss).toMatch(/\.theme-menu\s*\{[^}]*max-width:\s*min\(320px,\s*calc\(100vw\s*-\s*16px\)\)/);
    });
});
