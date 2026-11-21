import test from "node:test";
import assert from "node:assert/strict";
import {
  extractCookiesFromText,
  extractCookiesFromResult,
  parseBotReply
} from "../lib/bot-parser.js";
import {
  saveUserLastAccountCookies,
  getUserLastAccountCookies,
  clearUserLastAccountCookies
} from "../lib/store.js";
import {
  encodeSameAccountPayload,
  decodeRelayJobPayload,
  resolveClaimAccess,
  shouldConsumeDailyQuota
} from "../lib/claim-quota.js";

test("extractCookiesFromText: should parse various cookie formats correctly", () => {
  // 1. JSON Array of cookies
  const rawJson = JSON.stringify([
    { name: "NetflixId", value: "v%3D3%26ct%3DBQAOAAE..." },
    { name: "SecureNetflixId", value: "v%3D3%26mac%3DAQE..." }
  ]);
  const textWithJson = `Akun berhasil digenerate!\nBerikut cookies Anda:\n${rawJson}\nGunakan dengan bijak.`;
  const extractedJson = extractCookiesFromText(textWithJson);
  assert.ok(extractedJson, "Cookies JSON harus berhasil diekstrak");
  assert.ok(extractedJson.includes("NetflixId"));
  assert.ok(extractedJson.startsWith("[") && extractedJson.endsWith("]"));

  // 2. Markdown code block
  const markdownText = "Berikut cookies:\n```json\n" + rawJson + "\n```\nSelesai.";
  const extractedMarkdown = extractCookiesFromText(markdownText);
  assert.ok(extractedMarkdown, "Cookies dalam markdown block harus berhasil diekstrak");
  assert.ok(extractedMarkdown.includes("NetflixId"));

  // 3. Cookie string format (NetflixId=...; SecureNetflixId=...)
  const stringCookies = "NetflixId=v%3D3%26ct%3D123; SecureNetflixId=v%3D3%26mac%3D456; Path=/; Domain=.netflix.com";
  const extractedString = extractCookiesFromText(`Hasil generate:\n${stringCookies}`);
  assert.ok(extractedString, "String format cookies harus berhasil diekstrak");
  assert.ok(extractedString.includes("NetflixId="));
  assert.ok(extractedString.includes("SecureNetflixId="));

  // 4. Netscape format (tab separated file format from cookies.txt)
  const netscapeCookies = [
    "# Netscape HTTP Cookie File",
    ".netflix.com\tTRUE\t/\tTRUE\t1798000000\tNetflixId\tv%3D3%26ct%3DBQAOAAE",
    ".netflix.com\tTRUE\t/\tTRUE\t1798000000\tSecureNetflixId\tv%3D3%26mac%3DAQE"
  ].join("\n");
  const extractedNetscape = extractCookiesFromText(netscapeCookies);
  assert.ok(extractedNetscape, "Netscape cookie format harus berhasil diekstrak");
  assert.ok(extractedNetscape.includes("NetflixId"));
  assert.ok(extractedNetscape.includes("SecureNetflixId"));

  // 5. Return null if no cookies present
  const plainText = "Ini pesan tanpa cookies sama sekali. Silakan coba lagi.";
  assert.equal(extractCookiesFromText(plainText), null);
});

test("parseBotReply: includes extracted cookies attribute", () => {
  const rawJson = JSON.stringify([
    { name: "NetflixId", value: "test-netflix-id-value" }
  ]);
  const sampleReply = [
    "✅ NETFLIX Token Berhasil Digenerate!",
    "",
    "🖥️ PC / Laptop: https://netflix.com/?nftoken=sample_token_pc",
    "📱 HP / Mobile: https://netflix.com/?nftoken=sample_token_mobile",
    "",
    "Cookies:",
    rawJson
  ].join("\n");

  const parsed = parseBotReply(sampleReply);
  assert.ok(parsed.cookies, "Parsed result harus mengandung field cookies");
  assert.ok(parsed.cookies.includes("test-netflix-id-value"));
  assert.equal(parsed.pcUrl, "https://netflix.com/?nftoken=sample_token_pc");
});

test("store: saveUserLastAccountCookies, getUserLastAccountCookies, and clearUserLastAccountCookies", async () => {
  const testUserId = 88991122;
  const sampleCookies = JSON.stringify([
    { name: "NetflixId", value: "user-session-id-9988" }
  ]);

  // Pastikan bersih di awal
  await clearUserLastAccountCookies(testUserId);
  const initial = await getUserLastAccountCookies(testUserId);
  assert.equal(initial, null);

  // Simpan cookies pertama kali
  const saved = await saveUserLastAccountCookies(testUserId, sampleCookies, {
    country: "ID",
    targetBot: "SSNetflixBot"
  });
  assert.ok(saved, "saveUserLastAccountCookies harus berhasil");

  // Baca kembali
  const retrieved = await getUserLastAccountCookies(testUserId);
  assert.ok(retrieved, "Data akun harus ditemukan");
  assert.equal(retrieved.cookies, sampleCookies);
  assert.equal(retrieved.country, "ID");
  assert.ok(retrieved.savedAt, "Waktu penyimpanan harus tercatat");

  // Update dengan cookies baru (menggantikan cookies lama)
  const newCookies = JSON.stringify([
    { name: "NetflixId", value: "user-session-id-NEW-2026" }
  ]);
  await saveUserLastAccountCookies(testUserId, newCookies, {
    country: "SG",
    targetBot: "SSNetflixBot"
  });

  const updated = await getUserLastAccountCookies(testUserId);
  assert.ok(updated);
  assert.equal(updated.cookies, newCookies);
  assert.equal(updated.country, "SG");

  // Bersihkan kembali
  await clearUserLastAccountCookies(testUserId);
  const afterClear = await getUserLastAccountCookies(testUserId);
  assert.equal(afterClear, null);
});

test("flow logic: same account vs new account payload separation", () => {
  // Simulasi penentuan payload berdasarkan mode
  const testCookies = "NetflixId=existing_session_cookie; SecureNetflixId=sec_cookie;";
  
  function determineJobPayload(mode, storedCookies) {
    if (mode === "sama") {
      if (!storedCookies) {
        return { payload: "generate", isSameAccount: false };
      }
      return { payload: storedCookies, isSameAccount: true };
    }
    // mode === "baru"
    return { payload: "generate", isSameAccount: false };
  }

  // 1. User minta akun sama & punya cookies
  const sameWithCookie = determineJobPayload("sama", testCookies);
  assert.equal(sameWithCookie.payload, testCookies);
  assert.equal(sameWithCookie.isSameAccount, true);

  // 2. User minta akun sama tapi belum ada cookies tersimpan
  const sameWithoutCookie = determineJobPayload("sama", null);
  assert.equal(sameWithoutCookie.payload, "generate");
  assert.equal(sameWithoutCookie.isSameAccount, false);

  // 3. User minta akun baru
  const newAccount = determineJobPayload("baru", testCookies);
  assert.equal(newAccount.payload, "generate");
  assert.equal(newAccount.isSameAccount, false);
});

test("claim-quota: same account encodes/decodes cleanly and does not consume or block on 0 daily credit", () => {
  const sampleCookies = JSON.stringify([{ name: "NetflixId", value: "v%3D3%26same" }]);
  const encoded = encodeSameAccountPayload(sampleCookies, "sg");
  const decoded = decodeRelayJobPayload(encoded);

  assert.equal(decoded.isSameAccount, true);
  assert.equal(decoded.relayText, sampleCookies);
  assert.equal(decoded.savedCountry, "SG");

  const manualDecoded = decodeRelayJobPayload(sampleCookies);
  assert.equal(manualDecoded.isSameAccount, false);
  assert.equal(manualDecoded.relayText, sampleCookies);
  assert.equal(manualDecoded.savedCountry, null);

  // Kuota habis (0), garansi VIP masih aktif, ada akun tersimpan:
  // - mode "sama" tetap diizinkan dan tidak memotong kuota harian
  const sameAtZero = resolveClaimAccess({
    hasActiveWarranty: true,
    remainingToday: 0,
    mode: "sama",
    hasSavedAccount: true
  });
  assert.deepEqual(sameAtZero, {
    allowed: true,
    reason: null,
    finalMode: "sama",
    requiresDailyQuota: false
  });
  assert.equal(shouldConsumeDailyQuota({ telegramUserId: 12345, isSameAccount: true }), false);

  // - mode "baru" ditolak saat kuota 0
  const newAtZero = resolveClaimAccess({
    hasActiveWarranty: true,
    remainingToday: 0,
    mode: "baru",
    hasSavedAccount: true
  });
  assert.equal(newAtZero.allowed, false);
  assert.equal(newAtZero.reason, "DAILY_LIMIT_EXCEEDED");

  // - mode "sama" tanpa akun tersimpan jatuh ke "baru" -> tetap ditolak saat kuota 0
  const sameWithoutSavedAtZero = resolveClaimAccess({
    hasActiveWarranty: true,
    remainingToday: 0,
    mode: "sama",
    hasSavedAccount: false
  });
  assert.equal(sameWithoutSavedAtZero.allowed, false);
  assert.equal(sameWithoutSavedAtZero.finalMode, "baru");
  assert.equal(sameWithoutSavedAtZero.reason, "DAILY_LIMIT_EXCEEDED");

  // - garansi expired tetap memblokir "sama"
  const sameExpired = resolveClaimAccess({
    hasActiveWarranty: false,
    remainingToday: 5,
    mode: "sama",
    hasSavedAccount: true
  });
  assert.equal(sameExpired.allowed, false);
  assert.equal(sameExpired.reason, "WARRANTY_EXPIRED");

  // - cookies manual tetap memakai & mengurangi kredit harian
  const manualAtZero = resolveClaimAccess({
    hasActiveWarranty: true,
    remainingToday: 0,
    mode: "manual",
    hasSavedAccount: true
  });
  assert.equal(manualAtZero.allowed, false);
  assert.equal(manualAtZero.reason, "DAILY_LIMIT_EXCEEDED");
  assert.equal(shouldConsumeDailyQuota({ telegramUserId: 12345, isSameAccount: false }), true);
});
