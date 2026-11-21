import test from "node:test";
import assert from "node:assert/strict";
import {
  LOGIN_TUTORIALS,
  normalizeTutorialDevice,
  getLoginTutorial,
  buildTelegramHelpMessage,
  buildTelegramLoginTutorialMessage
} from "../lib/login-tutorials.js";

test("normalizeTutorialDevice resolves TV, Mobile, and Desktop aliases accurately", () => {
  assert.equal(normalizeTutorialDevice("tv"), "tv");
  assert.equal(normalizeTutorialDevice("smarttv"), "tv");
  assert.equal(normalizeTutorialDevice("mobile"), "mobile");
  assert.equal(normalizeTutorialDevice("hp"), "mobile");
  assert.equal(normalizeTutorialDevice("ios"), "mobile");
  assert.equal(normalizeTutorialDevice("desktop"), "desktop");
  assert.equal(normalizeTutorialDevice("dekstop"), "desktop");
  assert.equal(normalizeTutorialDevice("pc"), "desktop");
  assert.equal(normalizeTutorialDevice("laptop"), "desktop");
  assert.equal(normalizeTutorialDevice("unknown"), "tv");
});

test("buildTelegramHelpMessage includes interactive buttons for TV, Mobile, and Desktop tutorials", () => {
  const { html, reply_markup } = buildTelegramHelpMessage();
  assert.ok(html.includes("Panduan Penggunaan"));
  assert.ok(html.includes("/tutorial"));

  const callbacks = reply_markup.inline_keyboard
    .flat()
    .map((btn) => btn.callback_data)
    .filter(Boolean);
  assert.ok(callbacks.includes("tutorial_login:tv"));
  assert.ok(callbacks.includes("tutorial_login:mobile"));
  assert.ok(callbacks.includes("tutorial_login:desktop"));
});

test("buildTelegramLoginTutorialMessage renders complete 4-step guide for Smart TV, Mobile, and Desktop", () => {
  for (const key of ["tv", "mobile", "desktop"]) {
    const tutorial = getLoginTutorial(key);
    assert.equal(tutorial.steps.length, 4, `${key} tutorial must have 4 steps`);

    const { html, reply_markup } = buildTelegramLoginTutorialMessage(key);
    assert.ok(html.includes(LOGIN_TUTORIALS[key].urlPattern));
    assert.ok(html.includes("Ambil Akun Sama"));
    assert.ok(html.includes("1️⃣") && html.includes("4️⃣"));

    const buttons = reply_markup.inline_keyboard.flat();
    const activeBtn = buttons.find((b) => b.callback_data === `tutorial_login:${key}`);
    assert.ok(activeBtn && activeBtn.text.startsWith("✓ "), `Active device button (${key}) should have active indicator`);
    assert.ok(buttons.some((b) => b.callback_data === "bantuan_edit"));
  }
});
