import test from "node:test";
import assert from "node:assert/strict";
import claimStatusHandler from "../api/claim-status.js";
import redeemHandler from "../api/redeem.js";
import claimHandler from "../api/claim.js";
import {
  consumeClaimQuota,
  createVouchers,
  getClaimStatusByCode,
  revokeUserVip,
  saveUserLastAccountCookies,
  setSetting
} from "../lib/store.js";

function createMockReqRes({ method = "GET", query = {}, body = {} } = {}) {
  const req = {
    method,
    query,
    body,
    headers: {}
  };
  const res = {
    statusCode: 200,
    headers: {},
    bodyData: null,
    setHeader(key, val) {
      this.headers[key] = val;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.bodyData = data;
      return this;
    },
    end() {
      return this;
    }
  };
  return { req, res };
}

test("API: claim-status returns packages and supportUsername when requested", async () => {
  const { req, res } = createMockReqRes({
    method: "GET",
    query: { packages: "1" }
  });
  await claimStatusHandler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.bodyData.ok, true);
  assert.ok(Array.isArray(res.bodyData.packages));
  assert.ok(res.bodyData.supportUsername);
});

test("API: redeem and claim endpoints handle flow", async () => {
  // 1. Create a 30-day voucher
  const vouchers = await createVouchers({ packageId: "30_hari", count: 1 });
  const code = vouchers[0].raw_code;

  // 2. Check claim-status for unredeemed code
  const { req: sReq1, res: sRes1 } = createMockReqRes({
    method: "GET",
    query: { code }
  });
  await claimStatusHandler(sReq1, sRes1);
  assert.equal(sRes1.statusCode, 200);
  assert.equal(sRes1.bodyData.needsActivation, true);

  // 3. Redeem via POST /api/redeem
  const { req: rReq, res: rRes } = createMockReqRes({
    method: "POST",
    body: { code }
  });
  await redeemHandler(rReq, rRes);
  assert.equal(rRes.statusCode, 200);
  assert.equal(rRes.bodyData.ok, true);
  assert.equal(rRes.bodyData.status.hasActiveWarranty, true);

  // 4. Submit claim via POST /api/claim
  // Set require_warranty to false or ensure warranty is active
  await setSetting("require_warranty", true);
  const { req: cReq, res: cRes } = createMockReqRes({
    method: "POST",
    body: { code, mode: "baru" }
  });
  await claimHandler(cReq, cRes);
  assert.equal(cRes.statusCode, 202);
  assert.equal(cRes.bodyData.ok, true);
  assert.ok(cRes.bodyData.jobId);
  assert.equal(cRes.bodyData.mode, "baru");
  assert.equal(cRes.bodyData.consumesDailyQuota, true);
});

test("API: claim allows mode=sama without daily quota even when remainingToday is 0, if warranty is active", async () => {
  await setSetting("require_warranty", true);
  const vouchers = await createVouchers({ packageId: "1_hari", count: 1 });
  const code = vouchers[0].raw_code;

  // Redeem code so it has dailyLimit = 5
  const { req: rReq, res: rRes } = createMockReqRes({
    method: "POST",
    body: { code }
  });
  await redeemHandler(rReq, rRes);
  assert.equal(rRes.statusCode, 200);

  const { req: sReq, res: sRes } = createMockReqRes({
    method: "GET",
    query: { code }
  });
  await claimStatusHandler(sReq, sRes);
  const userId = sRes.bodyData.userId;

  // Habiskan seluruh kuota harian (5x)
  for (let i = 0; i < 5; i++) {
    await consumeClaimQuota(userId);
  }
  const depletedStatus = await getClaimStatusByCode(code);
  assert.equal(depletedStatus.remainingToday, 0);

  // 1. Jika belum punya akun tersimpan, mode=sama fallback ke baru -> ditolak 429
  const { req: noSavedReq, res: noSavedRes } = createMockReqRes({
    method: "POST",
    body: { code, mode: "sama" }
  });
  await claimHandler(noSavedReq, noSavedRes);
  assert.equal(noSavedRes.statusCode, 429);
  assert.equal(noSavedRes.bodyData.code, "DAILY_LIMIT_EXCEEDED");

  // Simpan cookies akun terakhir user
  await saveUserLastAccountCookies(userId, "NetflixId=saved_same_account; SecureNetflixId=abc", {
    country: "ID"
  });

  // 2. Mode=baru tetap ditolak 429 saat kuota harian habis
  const { req: newReq, res: newRes } = createMockReqRes({
    method: "POST",
    body: { code, mode: "baru", country: "ID" }
  });
  await claimHandler(newReq, newRes);
  assert.equal(newRes.statusCode, 429);
  assert.equal(newRes.bodyData.code, "DAILY_LIMIT_EXCEEDED");

  // 3. Mode=sama diizinkan (202) meski kuota harian 0 & tidak memakai kredit harian
  const { req: sameReq, res: sameRes } = createMockReqRes({
    method: "POST",
    body: { code, mode: "sama" }
  });
  await claimHandler(sameReq, sameRes);
  assert.equal(sameRes.statusCode, 202);
  assert.equal(sameRes.bodyData.ok, true);
  assert.equal(sameRes.bodyData.mode, "sama");
  assert.equal(sameRes.bodyData.consumesDailyQuota, false);

  // Kuota tetap 0 (tidak berubah atau menjadi negatif)
  const statusAfterSame = await getClaimStatusByCode(code);
  assert.equal(statusAfterSame.claimsToday, 5);
  assert.equal(statusAfterSame.remainingToday, 0);

  // 4. Jika garansi/VIP dicabut/expired, mode=sama tetap diblokir (403 WARRANTY_EXPIRED)
  await revokeUserVip(userId);
  const { req: revokedReq, res: revokedRes } = createMockReqRes({
    method: "POST",
    body: { code, mode: "sama" }
  });
  await claimHandler(revokedReq, revokedRes);
  assert.equal(revokedRes.statusCode, 403);
  assert.equal(revokedRes.bodyData.code, "WARRANTY_EXPIRED");
});

