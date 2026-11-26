/**
 * Auto-bypass handler for TeleBotCreator Ad Gate (e.g. @SSNetflixBot)
 *
 * Flow handled:
 * 1. Bot sends "☕ Hey, wanna buy me a cup of coffee? ... Only watch the ad..."
 *    with a dynamic button URL: https://api.telebotcreator.com/ads/go/<token>
 * 2. Userbot extracts and opens the dynamic URL automatically.
 * 3. Bot sends "🎉 Thank You! You Can Use this Bot Now." with a "Welcome" button.
 * 4. Userbot clicks the "Welcome" button and continues generating links & cookies.
 */

import { isCountryChoiceLabel, isCountryMenuMessage } from "./country-button-finder.js";

const AD_TEXT_PATTERN =
  /wanna\s+buy\s+me\s+a\s+cup\s+of\s+coffee|watching\s+a\s+quick\s+ad|only\s+watch\s+the\s+ad|support\s+the\s+owner\s+just\s+by\s+watching|বটটি\s+সবার\s+জন্য\s+সম্পূর্ণ\s+FREE|একটা\s+এডস\s+দেখেই|buka\s+link|open\s+(?:this|the)?\s*link|click\s+(?:the\s+)?(?:link|button|below|here)|klik\s+(?:link|tautan|tombol)|tekan\s+tombol|visit\s+(?:this|the)?\s*link|kunjungi\s+link|complete\s+(?:this|the)?\s*(?:step|task|verification|ad)|selesaikan\s+(?:verifikasi|tugas|iklan)|verify\s+(?:first|to\s+continue|before|your)|verifikasi\s+(?:dulu|terlebih|sebelum)|tonton\s+iklan|watch\s+(?:a\s+|the\s+)?ad|unlock\s+(?:bot|access|feature|menu)/i;

const AD_URL_PATTERN =
  /https?:\/\/(?:[a-z0-9-]+\.)?telebotcreator\.com\/ads\/go\/[A-Za-z0-9_-]+|https?:\/\/[^\s"'<>)\]]+\/(?:ads?\/(?:go|verify|reward|click|view)|verify|unlock|shortlink|short|redirect|claim-ad)[^\s"'<>)\]]*/i;

const THANK_YOU_TEXT_PATTERN =
  /thank\s*you.*you\s*can\s*use\s*this\s*bot\s*now|you\s*can\s*use\s*this\s*bot\s*now|thank\s*you.*use\s*this\s*bot|verification\s*(?:success(?:ful)?|complete(?:d)?|passed)|successfully\s*verified|ad\s*(?:watched|completed)|unlocked\s*successfully|berhasil\s*(?:verifikasi|dibuka|dikonfirmasi)|silakan\s*(?:lanjut|gunakan)/i;

const WELCOME_BTN_PATTERN =
  /^(?:🎉\s*|✅\s*|🚀\s*|🔓\s*)?(?:welcome|start|continue|lanjut|lanjutkan|menu|main\s*menu|generate|done|selesai|sudah|verify|verified|check|cek|confirm|konfirmasi|claim|proceed|next)(?:\s*(?:🎉|✅|➡️|->|!))*$/i;

const AD_BTN_LABEL_PATTERN =
  /(?:watch\s*ad|ads?\b|iklan|tonton|verify|verif|unlock|open\s*link|buka\s*link|visit|kunjungi|click\s*here|klik\s*disini|klik\s*di\s*sini|continue|lanjut|reward|free\s*access|claim|skip\s*ad|support\s*owner|cup\s*of\s*coffee)/i;

const NON_GATE_BTN_LABEL_PATTERN =
  /(?:join\s*(?:channel|group|grup)|(?:official\s*)?(?:channel|group|grup|community|komunitas)|owner|admin|support|contact|hubungi|help|bantuan|order|beli|shop|store|toko|website|web\s*portal|tutorial|panduan|faq|privacy|terms|demo|review|working|not\s*working)/i;

const WORKFLOW_ACTION_BTN_PATTERN =
  /(?:generate\s*now|generate\s*cookie|generate|ambil\s*token|get\s*account|get\s*token|get\s*cookie|joined\s*successfully|sudah\s*join)/i;

const IGNORED_URL_HOSTS = new Set([
  "web.telegram.org",
  "telegram.org",
  "t.me",
  "telegram.me",
  "netflix.com",
  "www.netflix.com",
  "nflx.it",
  "wa.me",
  "api.whatsapp.com"
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Normalize buttons from a Teleproto/GramJS message (supports both msg.buttons and msg.replyMarkup.rows)
 */
export function getNormalizedButtons(msg) {
  const grid = [];

  if (Array.isArray(msg?.buttons) && msg.buttons.length > 0) {
    msg.buttons.forEach((row, rIdx) => {
      if (!Array.isArray(row)) return;
      const normRow = [];
      row.forEach((btn, cIdx) => {
        if (!btn) return;
        const raw = btn.button || btn;
        normRow.push({
          row: rIdx,
          col: cIdx,
          text: String(btn.text ?? raw?.text ?? "").trim(),
          url: String(btn.url ?? raw?.url ?? "").trim() || null,
          data: btn.data ?? raw?.data ?? null,
          raw: btn
        });
      });
      if (normRow.length > 0) grid.push(normRow);
    });
    if (grid.length > 0) return grid;
  }

  if (Array.isArray(msg?.replyMarkup?.rows) && msg.replyMarkup.rows.length > 0) {
    msg.replyMarkup.rows.forEach((rowObj, rIdx) => {
      const buttons = Array.isArray(rowObj?.buttons) ? rowObj.buttons : [];
      const normRow = [];
      buttons.forEach((btn, cIdx) => {
        if (!btn) return;
        normRow.push({
          row: rIdx,
          col: cIdx,
          text: String(btn.text ?? "").trim(),
          url: String(btn.url ?? "").trim() || null,
          data: btn.data ?? null,
          raw: btn
        });
      });
      if (normRow.length > 0) grid.push(normRow);
    });
  }

  return grid;
}

function isAllowedAdCandidateUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    if (IGNORED_URL_HOSTS.has(host) || host.endsWith(".netflix.com")) return false;
    if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js)(?:$|\?)/i.test(parsed.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Inspect a single message to determine if it is a URL Gate / Ad Gate prompt
 * (including dynamically worded messages or changing external button URLs)
 * and extract candidate URL(s) + optional verification callback button.
 */
export function extractAdGateInfo(msg) {
  if (!msg || msg.out) {
    return {
      isAdGate: false,
      adUrl: null,
      adUrls: [],
      verifyButton: null,
      messageId: Number(msg?.id || 0),
      message: msg
    };
  }

  const text = String(msg.message ?? msg.text ?? "");
  const grid = getNormalizedButtons(msg);
  const flatButtons = grid.flat();

  const urlButtons = flatButtons.filter((btn) => Boolean(btn.url));
  const actionButtons = flatButtons.filter((btn) => !btn.url);

  const hasNetflixResult =
    /nftoken=/i.test(text) ||
    urlButtons.some((b) => /nftoken=/i.test(String(b.url || "")));
  const hasWorkflowAction = actionButtons.some((b) =>
    WORKFLOW_ACTION_BTN_PATTERN.test(String(b.text || ""))
  );
  const countryChoicesCount = flatButtons.filter((b) =>
    isCountryChoiceLabel(b.text)
  ).length;
  const hasCountryMenu =
    countryChoicesCount >= 2 ||
    (!urlButtons.some((b) => isAllowedAdCandidateUrl(b.url)) && isCountryMenuMessage(msg));

  const entityUrls = [];
  if (Array.isArray(msg.entities)) {
    for (const ent of msg.entities) {
      if (ent?.url) entityUrls.push(String(ent.url).trim());
    }
  }

  const textUrls = (text.match(/https?:\/\/[^\s"'<>)\]]+/gi) || []).map((u) => u.trim());
  const buttonUrls = urlButtons.map((b) => b.url);
  const allUrls = [...buttonUrls, ...entityUrls, ...textUrls];

  const verifyButton =
    actionButtons.find((b) => WELCOME_BTN_PATTERN.test(b.text)) ||
    null;

  // 1. Direct match on known Ad / Verify URL patterns (e.g. TeleBotCreator, /ads/go, etc.)
  const explicitPatternUrls = allUrls.filter(
    (candidate) => isAllowedAdCandidateUrl(candidate) && AD_URL_PATTERN.test(candidate)
  );
  if (explicitPatternUrls.length > 0 && !hasNetflixResult) {
    const deduped = [...new Set(explicitPatternUrls)];
    return {
      isAdGate: true,
      adUrl: deduped[0],
      adUrls: deduped,
      verifyButton,
      messageId: Number(msg.id || 0),
      message: msg
    };
  }

  // 2. Dynamic URL button matching when the message text or button label changes
  const gateUrlButtons = urlButtons.filter(
    (b) => isAllowedAdCandidateUrl(b.url) && !NON_GATE_BTN_LABEL_PATTERN.test(b.text)
  );
  const labeledAdButtons = gateUrlButtons.filter((b) =>
    AD_BTN_LABEL_PATTERN.test(b.text)
  );

  // Guard: never treat a country menu, Netflix result, or normal Generate/Join screen as an ad gate
  // unless an explicit ad-labeled button or explicit ad text is present.
  const explicitAdText = AD_TEXT_PATTERN.test(text);

  if (!hasNetflixResult) {
    if (labeledAdButtons.length > 0) {
      const deduped = [...new Set(labeledAdButtons.map((b) => b.url))];
      return {
        isAdGate: true,
        adUrl: deduped[0],
        adUrls: deduped,
        verifyButton,
        messageId: Number(msg.id || 0),
        message: msg
      };
    }

    if (explicitAdText && (!hasWorkflowAction || gateUrlButtons.length > 0)) {
      const candidates = [
        ...gateUrlButtons.map((b) => b.url),
        ...entityUrls.filter(isAllowedAdCandidateUrl),
        ...textUrls.filter(isAllowedAdCandidateUrl)
      ];
      const deduped = [...new Set(candidates)];
      if (deduped.length > 0) {
        return {
          isAdGate: true,
          adUrl: deduped[0],
          adUrls: deduped,
          verifyButton,
          messageId: Number(msg.id || 0),
          message: msg
        };
      }
    }

    // Dynamic fallback: if the bot presents external URL button(s) without any Generate/Join/Country menu,
    // treat it as a URL gate regardless of changing message copy.
    if (!hasWorkflowAction && !hasCountryMenu && gateUrlButtons.length > 0) {
      const deduped = [...new Set(gateUrlButtons.map((b) => b.url))];
      return {
        isAdGate: true,
        adUrl: deduped[0],
        adUrls: deduped,
        verifyButton,
        messageId: Number(msg.id || 0),
        message: msg
      };
    }
  }

  return {
    isAdGate: false,
    adUrl: null,
    adUrls: [],
    verifyButton,
    messageId: Number(msg.id || 0),
    message: msg
  };
}

/**
 * Find the latest unhandled Ad Gate message from a list of messages.
 */
export function findLatestAdGateMessage(messages, { minId = 0, handledIds = null } = {}) {
  const list = Array.isArray(messages) ? [...messages] : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const msg = list[i];
    if (!msg || msg.out) continue;
    const id = Number(msg.id || 0);
    if (id <= minId) continue;
    if (handledIds && handledIds.has(id)) continue;

    const info = extractAdGateInfo(msg);
    if (info.isAdGate && info.adUrl) {
      if (handledIds && handledIds.has(`${id}|${info.adUrl}`)) continue;
      return info;
    }
  }
  return null;
}

/**
 * Check if a message is a gate completion / "Thank You" confirmation.
 */
export function isAdThankYouMessage(msg) {
  if (!msg || msg.out) return false;
  const text = String(msg.message ?? msg.text ?? "");
  if (THANK_YOU_TEXT_PATTERN.test(text)) return true;

  const grid = getNormalizedButtons(msg);
  for (const row of grid) {
    for (const btn of row) {
      if (!btn.url && WELCOME_BTN_PATTERN.test(btn.text)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Locate the "Welcome" or continuation button on a confirmation message.
 */
export function findWelcomeButton(msg) {
  if (!msg) return null;
  const text = String(msg.message ?? msg.text ?? "");
  const grid = getNormalizedButtons(msg);

  // 1. Exact or partial "Welcome" button match
  for (const row of grid) {
    for (const btn of row) {
      if (!btn.url && (/^welcome$/i.test(btn.text) || /\bwelcome\b/i.test(btn.text))) {
        return btn;
      }
    }
  }

  // 2. Common continuation / verification labels on confirmation prompt
  for (const row of grid) {
    for (const btn of row) {
      if (!btn.url && WELCOME_BTN_PATTERN.test(btn.text)) {
        return btn;
      }
    }
  }

  // 3. If message text explicitly confirms completion, fallback to first non-ad button
  if (THANK_YOU_TEXT_PATTERN.test(text) && grid.length > 0 && grid[0].length > 0) {
    const firstBtn = grid[0][0];
    if (!firstBtn.url || !AD_URL_PATTERN.test(firstBtn.url)) {
      return firstBtn;
    }
  }

  return null;
}

/**
 * Extract follow-up URLs from an HTML response (meta refresh, TeleBotCreator verify endpoints, JS redirects, same-origin verify paths).
 */
export function extractFollowUpAdUrls(html, baseUrl) {
  if (!html || typeof html !== "string") return [];
  const found = [];

  // 1. Meta refresh: <meta http-equiv="refresh" content="0;url=...">
  const metaMatch = html.match(
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'\s>]+)/i
  );
  if (metaMatch?.[1]) {
    try {
      found.push(new URL(metaMatch[1].trim().replace(/&amp;/g, "&"), baseUrl).toString());
    } catch {}
  }

  // 2. Absolute telebotcreator.com/ads/... URLs in HTML/script
  const absMatches = html.match(
    /https?:\/\/(?:[a-z0-9-]+\.)?telebotcreator\.com\/ads\/[^\s"'<>\\)]+/gi
  );
  if (absMatches) {
    for (const raw of absMatches) {
      try {
        found.push(new URL(raw.replace(/&amp;/g, "&"), baseUrl).toString());
      } catch {}
    }
  }

  // 3. Relative verification/callback paths in HTML/script
  const relMatches = html.match(
    /["'](\/(?:ads|verify|unlock|claim|callback)\/(?:go|verify|confirm|complete|done|callback|click|view|reward|step|check)[^"'<>\\\s]*)["']/gi
  );
  if (relMatches) {
    for (const raw of relMatches) {
      const clean = raw.slice(1, -1).replace(/&amp;/g, "&");
      try {
        found.push(new URL(clean, baseUrl).toString());
      } catch {}
    }
  }

  // 4. JS window.location redirects
  const jsLocMatch = html.match(
    /(?:window\.location(?:\.href)?|location\.replace)\s*(?:=|\()\s*["'](https?:\/\/[^"']+)["']/i
  );
  if (jsLocMatch?.[1]) {
    try {
      found.push(new URL(jsLocMatch[1].trim().replace(/&amp;/g, "&"), baseUrl).toString());
    } catch {}
  }

  return [...new Set(found)];
}

function collectCookiesFromResponse(res, cookieJar) {
  try {
    const setCookies =
      typeof res.headers?.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers?.get?.("set-cookie")
          ? [res.headers.get("set-cookie")]
          : [];

    for (const sc of setCookies) {
      if (!sc) continue;
      const firstPart = String(sc).split(";")[0]?.trim();
      if (!firstPart) continue;
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx > 0) {
        const name = firstPart.slice(0, eqIdx).trim();
        const val = firstPart.slice(eqIdx + 1).trim();
        cookieJar.set(name, val);
      }
    }
  } catch {}
}

function formatCookieHeader(cookieJar) {
  if (!cookieJar || cookieJar.size === 0) return "";
  return [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/**
 * Open/visit the dynamic Ad URL (e.g. https://api.telebotcreator.com/ads/go/<token>)
 * Follows HTTP redirects and any embedded TeleBotCreator verification callbacks.
 */
export async function visitAdGateUrl(
  adUrl,
  { fetchImpl = globalThis.fetch, maxHops = 6, timeoutMs = 10000 } = {}
) {
  if (!adUrl || typeof fetchImpl !== "function") {
    return { ok: false, visitedUrls: [], error: "URL atau fetch tidak tersedia" };
  }

  const cookieJar = new Map();
  const visitedUrls = [];
  let currentUrl = adUrl;
  let referer = "https://web.telegram.org/";
  let lastStatus = 0;
  let lastHtml = "";

  for (let hop = 0; hop < maxHops && currentUrl; hop++) {
    if (visitedUrls.includes(currentUrl)) break;
    visitedUrls.push(currentUrl);

    const headers = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
      "Cache-Control": "no-cache",
      Pragma: "no-cache",
      Referer: referer
    };

    const cookieHeader = formatCookieHeader(cookieJar);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    let res;
    try {
      res = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (fetchErr) {
      // If hop > 0 (e.g. redirected to external ad network that timed out), the initial ad gate hit already succeeded
      console.warn(
        `[ad-bypass] Fetch hop ${hop + 1} (${currentUrl}) warning: ${fetchErr.message}`
      );
      break;
    }

    lastStatus = Number(res?.status || 0);
    collectCookiesFromResponse(res, cookieJar);

    if (lastStatus >= 300 && lastStatus < 400) {
      const location = res.headers?.get?.("location");
      if (!location) break;
      try {
        referer = currentUrl;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      } catch {
        break;
      }
    }

    try {
      lastHtml = await res.text();
    } catch {
      lastHtml = "";
    }

    // Check if HTML contains a follow-up TeleBotCreator verification URL or meta-refresh
    const followUps = extractFollowUpAdUrls(lastHtml, currentUrl).filter(
      (u) => !visitedUrls.includes(u)
    );
    if (followUps.length > 0) {
      referer = currentUrl;
      currentUrl = followUps[0];
      await sleep(300);
      continue;
    }

    break;
  }

  return {
    ok: visitedUrls.length > 0,
    visitedUrls,
    status: lastStatus
  };
}

