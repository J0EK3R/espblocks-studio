// header.js - test helper for the header bar (editor/header-bar.ts).
//
// Depending on the window size the custom header buttons are shown in a row or inside the "Device" menu. The tests
// do not care: clickHeader() opens the menu when the control is not visible and then clicks it.
"use strict";

/**
 * Clicks the header control with the given CSS selector (e.g. "#esp-flash-button"), through the menu when needed.
 * The layout can still change while PXT renders the header (the Blocks / JavaScript toggle appears late and shrinks
 * the free space), so a failed attempt is simply repeated.
 */
async function clickHeader(page, selector) {
    const control = page.locator(selector);
    await control.waitFor({ state: "attached", timeout: 30000 });
    let lastError;
    for (let attempt = 0; attempt < 8; attempt++) {
        await page.waitForTimeout(200);                              // the bar lays itself out before the next paint and on a timer
        try {
            if (!(await control.isVisible())) await page.locator("#esp-header-menu-button").click({ timeout: 3000 });
            await control.click({ timeout: 3000 });
            return;
        } catch (e) {
            lastError = e;
        }
    }
    throw lastError;
}

module.exports = { clickHeader };
