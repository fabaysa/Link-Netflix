const SAME_ACCOUNT_PREFIX = "__ILINK_SAME_ACCOUNT__:";

/**
 * Bungkus cookies akun tersimpan agar worker dapat membedakan job
 * "Ambil Akun Sama" dari cookies manual atau generate akun baru.
 */
export function encodeSameAccountPayload(cookies, country = null) {
  const cleanCookies = String(cookies || "").trim();
  const normalizedCountry = country ? String(country).toUpperCase().trim() : null;
  return `${SAME_ACCOUNT_PREFIX}${JSON.stringify({
    cookies: cleanCookies,
    country: normalizedCountry
  })}`;
}

/**
 * Ekstrak isi asli payload antrian dan deteksi apakah berasal dari "Ambil Akun Sama".
 */
export function decodeRelayJobPayload(rawPayload) {
  const raw = String(rawPayload || "").trim();
  if (!raw.startsWith(SAME_ACCOUNT_PREFIX)) {
    return {
      isSameAccount: false,
      relayText: raw,
      savedCountry: null
    };
  }

  const encoded = raw.slice(SAME_ACCOUNT_PREFIX.length);
  try {
    const parsed = JSON.parse(encoded);
    return {
      isSameAccount: true,
      relayText: String(parsed?.cookies || "").trim(),
      savedCountry: parsed?.country ? String(parsed.country).toUpperCase().trim() : null
    };
  } catch {
    return {
      isSameAccount: true,
      relayText: encoded.trim(),
      savedCountry: null
    };
  }
}

/**
 * Evaluasi aturan akses klaim & pengurangan kredit harian secara seragam
 * untuk API web, bot Telegram, dan bridge worker.
 */
export function resolveClaimAccess({
  isAdminUser = false,
  requireWarranty = true,
  isBanned = false,
  hasActiveWarranty = false,
  remainingToday = 0,
  mode = "baru",
  hasSavedAccount = false
} = {}) {
  const requestedMode = String(mode || "baru").toLowerCase().trim();

  if (isBanned) {
    return {
      allowed: false,
      reason: "BANNED",
      finalMode: requestedMode,
      requiresDailyQuota: false
    };
  }

  if (!isAdminUser && requireWarranty && !hasActiveWarranty) {
    return {
      allowed: false,
      reason: "WARRANTY_EXPIRED",
      finalMode: requestedMode,
      requiresDailyQuota: false
    };
  }

  const finalMode = requestedMode === "sama" && hasSavedAccount
    ? "sama"
    : (requestedMode === "manual" ? "manual" : "baru");

  const requiresDailyQuota = finalMode !== "sama";

  if (requiresDailyQuota && !isAdminUser && requireWarranty && Number(remainingToday || 0) <= 0) {
    return {
      allowed: false,
      reason: "DAILY_LIMIT_EXCEEDED",
      finalMode,
      requiresDailyQuota
    };
  }

  return {
    allowed: true,
    reason: null,
    finalMode,
    requiresDailyQuota
  };
}

/**
 * Tentukan apakah job yang selesai harus memotong kredit harian pengguna.
 */
export function shouldConsumeDailyQuota({ telegramUserId, isSameAccount = false } = {}) {
  return Boolean(telegramUserId) && !isSameAccount;
}
