import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  countryMatchesButton,
  findCountryButtonPosition,
  findNextButtonPosition,
  findPrevButtonPosition,
  extractButtonStock,
  isCountryMenuMessage,
  isCountryAction,
  isCountryChoiceLabel,
  isNextPageButton,
  isPrevPageButton,
  buildCountrySearchOrder
} from "./country-button-finder.js";
import {
  allowedNetflixUrl,
  mediaKind,
  isWorkingLabel,
  NetflixUrlParser
} from "./netflix-code-parser.js";
import { extractCookiesFromText } from "./bot-parser.js";
import { ensureDefaultVerificationPhoto } from "./verification-photo.js";
import { getSetting, getWorkflowPhotos, getRecordedWorkflow } from "./store.js";
import {
  extractAdGateInfo,
  findLatestAdGateMessage,
  findWelcomeButton,
  getNormalizedButtons,
  isAdThankYouMessage,
  visitAdGateUrl
} from "./ad-gate-bypass.js";

async function getVerificationPhotoFile() {
  try {
    const photos = await getWorkflowPhotos();
    if (Array.isArray(photos) && photos.length > 0) {
      const photoRef = String(photos[Math.floor(Math.random() * photos.length)] || "");
      if (photoRef.startsWith("tgfile:") && process.env.TELEGRAM_BOT_TOKEN) {
        const fileId = photoRef.replace("tgfile:", "");
        const safeFileId = fileId.replace(/[^a-zA-Z0-9_-]/g, "").slice(-32) || "cached";
        const cachedPath = path.join(os.tmpdir(), `workflow-verify-${safeFileId}.jpg`);
        try {
          await fs.access(cachedPath);
          return cachedPath;
        } catch {}

        const fileRes = await fetch(
          `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`
        );
        const fileJson = await fileRes.json();
        if (fileJson.ok && fileJson.result?.file_path) {
          const downloadUrl = `https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${fileJson.result.file_path}`;
          const dlRes = await fetch(downloadUrl);
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            await fs.writeFile(cachedPath, buf);
            return cachedPath;
          }
        }
      } else if (photoRef.startsWith("/") || /^[a-zA-Z]:\\/.test(photoRef)) {
        await fs.access(photoRef);
        return photoRef;
      }
    }
  } catch (err) {
    console.warn("[bridge] Menggunakan foto fallback default verifikasi:", err.message);
  }

  return await ensureDefaultVerificationPhoto();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function messageSignature(msg) {
  const rows = getNormalizedButtons(msg);
  const btns = rows
    .flatMap((row) => row.map((button) => `${button?.text || ""}|${button?.url || ""}`))
    .join("¦");
  return `${Number(msg?.id || 0)}|${String(msg?.message || msg?.text || "")}|${btns}`;
}

export async function executeNetflixBridgeFlow(
  client,
  {
    targetBot = process.env.TARGET_BOT_USERNAME || process.env.BRIDGE_TARGET_BOT || "SSNetflixBot",
    countryPriorities = ["ID", "MY", "SG"],
    requestedCountry = null,
    onResultReady = null,
    timeoutMs = 90000,
    fetchImpl = globalThis.fetch
  } = {}
) {
  const target = String(targetBot || "").trim().replace(/^@/, "");
  if (!target) throw new Error("Target bot username belum dikonfigurasi.");

  const isRandomRequest = !requestedCountry || /^(?:RANDOM|ACAK)$/i.test(String(requestedCountry).trim());
  const priorities = buildCountrySearchOrder(countryPriorities, requestedCountry);

  const targetEntity = await client.getEntity(target);
  const deadline = Date.now() + Math.max(30000, timeoutMs);

  const readRecent = async () => {
    const list = await client.getMessages(targetEntity, { limit: 20 });
    return [...(list || [])].sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
  };

  const waitForChange = async (beforeSignatures, beforeMaxId, maxWait = 10000, hardDeadline = deadline) => {
    const stopAt = Math.min(Date.now() + maxWait, hardDeadline);
    let changedAt = 0;
    let latest = await readRecent();
    while (Date.now() < stopAt) {
      await sleep(250);
      latest = await readRecent();
      const changedMessages = latest.filter((msg) => {
        if (msg.out) return false;
        const id = Number(msg.id || 0);
        return id > beforeMaxId || beforeSignatures.get(id) !== messageSignature(msg);
      });
      if (changedMessages.length > 0) {
        const hasActionableReply = changedMessages.some((msg) => {
          const btns = getNormalizedButtons(msg);
          if (btns.length > 0) return true;
          const text = String(msg?.message || msg?.text || "");
          if (/nftoken=/i.test(text)) return true;
          if (isAdThankYouMessage(msg)) return true;
          return false;
        });
        if (hasActionableReply) return latest;

        changedAt ||= Date.now();
        if (Date.now() - changedAt >= 250) return latest;
      }
    }
    return latest;
  };

  let initialMessages = await readRecent();
  let workflowBaseId = initialMessages.reduce((max, m) => Math.max(max, Number(m.id || 0)), 0);

  // Helper collect URLs
  const parser = new NetflixUrlParser();
  const collectUrls = (messages) => {
    const map = { pc: null, mobile: null, tv: null };
    const all = [];
    for (const msg of messages) {
      if (msg.out || Number(msg.id || 0) <= workflowBaseId) continue;
      const text = String(msg.message || msg.text || "");
      const buttons = getNormalizedButtons(msg).flatMap((r) => r);
      for (const btn of buttons) {
        const url = allowedNetflixUrl(btn?.url);
        if (url) all.push({ url, label: String(btn?.text || "") });
      }
      const links = parser.parseAll(text);
      for (const raw of links) {
        const url = allowedNetflixUrl(raw);
        if (!url) continue;
        const line = text.split(/\r?\n/).find((p) => p.includes(raw)) || text;
        all.push({ url, label: line });
      }
    }

    const seen = new Set();
    const unique = all.filter((item) => {
      if (seen.has(item.url)) return false;
      seen.add(item.url);
      return true;
    });

    for (const item of unique) {
      const kind = mediaKind(item.label);
      if (kind && !map[kind]) map[kind] = item.url;
    }

    const remainingKinds = ["pc", "mobile", "tv"].filter((k) => !map[k]);
    const remainingUrls = unique.map((i) => i.url).filter((u) => !Object.values(map).includes(u));
    for (let i = 0; i < remainingKinds.length && i < remainingUrls.length; i++) {
      map[remainingKinds[i]] = remainingUrls[i];
    }

    return { map, count: unique.length, unique };
  };

  const getLatestKeyboard = (messages) => [...messages].reverse().find((msg) => {
    if (msg.out || Number(msg.id || 0) <= workflowBaseId) return false;
    const norm = getNormalizedButtons(msg);
    if (norm.length > 0 && !Array.isArray(msg.buttons)) {
      msg.buttons = norm;
    }
    return norm.length > 0;
  });

  const clickButtonAndWait = async (msg, i, j, waitMs = 10000, hardDeadline = deadline) => {
    const currentMessages = await readRecent();
    const before = new Map(currentMessages.map((m) => [Number(m.id || 0), messageSignature(m)]));
    const beforeMax = currentMessages.reduce((max, m) => Math.max(max, Number(m.id || 0)), 0);
    try {
      if (typeof msg.click === "function") {
        await msg.click({ i, j });
      } else {
        const normRows = getNormalizedButtons(msg);
        const btn = normRows[i]?.[j] || msg.buttons?.[i]?.[j];
        if (btn?.data) {
          await client.invoke(new (await import("teleproto")).Api.messages.GetBotCallbackAnswer({
            peer: targetEntity,
            msgId: msg.id,
            data: Buffer.from(btn.data),
            timeout: 10
          }));
        } else if (btn?.text && !btn?.url) {
          await client.sendMessage(targetEntity, { message: btn.text });
        }
      }
    } catch (e) {
      console.log(`[bridge] Button click notification: ${e.message || "ok"}`);
    }
    return waitForChange(before, beforeMax, waitMs, hardDeadline);
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // ☕ AUTO-BYPASS AD GATE (e.g. @SSNetflixBot TeleBotCreator Ad Gate)
  // ═══════════════════════════════════════════════════════════════════════════
  const handledAdMsgIds = new Set();

  const pressWelcomeAndContinue = async (thankYouMsg) => {
    const welcomeBtn = findWelcomeButton(thankYouMsg);
    if (welcomeBtn) {
      console.log(`[bridge] 🎉 Menekan tombol "${welcomeBtn.text}" pada pesan konfirmasi Ad Gate...`);

      // Jika tombol berupa URL deep-link t.me/bot?start=...
      if (welcomeBtn.url && /t\.me\/[^/?]+\?start=/i.test(welcomeBtn.url)) {
        const startParam = new URL(welcomeBtn.url).searchParams.get("start") || "";
        const before = new Map((await readRecent()).map((m) => [Number(m.id || 0), messageSignature(m)]));
        const sent = await client.sendMessage(targetEntity, {
          message: startParam ? `/start ${startParam}` : "/start"
        });
        return waitForChange(before, Number(sent?.id || 0), 10000);
      }

      // Jika tombol berupa inline callback atau memiliki fungsi msg.click
      if (welcomeBtn.data || typeof thankYouMsg.click === "function") {
        const afterClick = await clickButtonAndWait(thankYouMsg, welcomeBtn.row, welcomeBtn.col, 8000);
        const latestNonOut = [...afterClick].reverse().find((m) => !m.out && Number(m.id || 0) > workflowBaseId);
        if (
          latestNonOut &&
          (Number(latestNonOut.id) > Number(thankYouMsg.id) || !isAdThankYouMessage(latestNonOut))
        ) {
          return afterClick;
        }
      }

      // Fallback: jika tombol merupakan reply keyboard (teks) atau klik belum direspons
      const before = new Map((await readRecent()).map((m) => [Number(m.id || 0), messageSignature(m)]));
      const sent = await client.sendMessage(targetEntity, { message: welcomeBtn.text || "Welcome" });
      return waitForChange(before, Number(sent?.id || 0), 8000);
    }

    // Jika pesan Thank You tidak menyertakan objek tombol yang terdeteksi, kirim teks "Welcome"
    console.log(`[bridge] 🎉 Mengirim teks "Welcome" untuk melanjutkan setelah Ad Gate...`);
    const before = new Map((await readRecent()).map((m) => [Number(m.id || 0), messageSignature(m)]));
    const sent = await client.sendMessage(targetEntity, { message: "Welcome" });
    return waitForChange(before, Number(sent?.id || 0), 8000);
  };

  const handleAdGateIfPresent = async (currentMessages = null) => {
    let msgs = currentMessages || await readRecent();
    let triggeredAny = false;

    for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
      // 1. Cek apakah pesan terbaru sudah berupa konfirmasi ("Thank You! You Can Use this Bot Now.", dll)
      const latestIncoming = [...msgs].reverse().find((m) => !m.out && Number(m.id || 0) > workflowBaseId);
      if (
        latestIncoming &&
        isAdThankYouMessage(latestIncoming) &&
        !handledAdMsgIds.has(`ty_${latestIncoming.id}`)
      ) {
        handledAdMsgIds.add(`ty_${latestIncoming.id}`);
        triggeredAny = true;
        msgs = await pressWelcomeAndContinue(latestIncoming);
        continue;
      }

      // 2. Cek apakah ada pesan Gate dengan tombol URL dinamis / Ad URL
      const adInfo = findLatestAdGateMessage(msgs, {
        minId: workflowBaseId,
        handledIds: handledAdMsgIds
      });

      if (!adInfo) break;

      handledAdMsgIds.add(`${adInfo.messageId}|${adInfo.adUrl}`);
      triggeredAny = true;
      const gateSigBefore = messageSignature(adInfo.message);
      const urlsToOpen = Array.isArray(adInfo.adUrls) && adInfo.adUrls.length > 0
        ? adInfo.adUrls.slice(0, 3)
        : [adInfo.adUrl];

      console.log(`[bridge] ☕ URL Gate terdeteksi di @${target} (msg #${adInfo.messageId}). Membuka URL: ${urlsToOpen[0]}`);
      for (const targetAdUrl of urlsToOpen) {
        await visitAdGateUrl(targetAdUrl, { fetchImpl });
      }

      // 3. Jika pesan Gate memiliki tombol verifikasi inline langsung (mis. "Done / Verify / Check"), klik tombol tersebut
      if (adInfo.verifyButton && !isAdThankYouMessage(adInfo.message)) {
        await sleep(500);
        msgs = await clickButtonAndWait(adInfo.message, adInfo.verifyButton.row, adInfo.verifyButton.col, 8000);
        const editedCheck = msgs.find((m) => Number(m.id || 0) === adInfo.messageId);
        if (editedCheck && messageSignature(editedCheck) !== gateSigBefore) {
          continue;
        }
      }

      // 4. Tunggu konfirmasi dari bot (baik pesan Thank You, pesan baru dengan tombol menu/negara/URL, atau pesan gate yang diedit)
      console.log(`[bridge] ⏳ Menunggu respons lanjutan dari @${target} setelah membuka URL...`);
      const waitAdStop = Math.min(Date.now() + 18000, deadline);
      let retriedVisit = false;
      const visitStartedAt = Date.now();
      let thankYouMsg = null;
      let progressedDirectly = false;

      while (Date.now() < waitAdStop) {
        await sleep(500);
        msgs = await readRecent();

        const candidate = [...msgs]
          .reverse()
          .find(
            (m) =>
              !m.out &&
              Number(m.id || 0) >= adInfo.messageId &&
              isAdThankYouMessage(m)
          );

        if (candidate) {
          thankYouMsg = candidate;
          break;
        }

        // Jika bot target mengedit pesan gate atau langsung mengirim menu/negara/URL baru tanpa pesan Thank You
        const editedGateMsg = msgs.find((m) => Number(m.id || 0) === adInfo.messageId);
        const newerNonOut = msgs.some(
          (m) =>
            !m.out &&
            Number(m.id || 0) > adInfo.messageId &&
            (getNormalizedButtons(m).length > 0 || /nftoken=|select.*country|pilih.*negara/i.test(String(m.message || m.text || "")))
        );
        const gateEditedToAction =
          editedGateMsg &&
          messageSignature(editedGateMsg) !== gateSigBefore &&
          !extractAdGateInfo(editedGateMsg).isAdGate &&
          (getNormalizedButtons(editedGateMsg).length > 0 || /nftoken=/i.test(String(editedGateMsg.message || editedGateMsg.text || "")));

        if (newerNonOut || gateEditedToAction) {
          progressedDirectly = true;
          break;
        }

        if (!retriedVisit && Date.now() - visitStartedAt >= 5000) {
          retriedVisit = true;
          console.log(`[bridge] 🔄 Mengakses ulang URL Gate: ${urlsToOpen[0]}`);
          await visitAdGateUrl(urlsToOpen[0], { fetchImpl });
        }
      }

      if (thankYouMsg) {
        handledAdMsgIds.add(`ty_${thankYouMsg.id}`);
        console.log(`[bridge] 🎉 Konfirmasi diterima dari @${target}! Melanjutkan alur...`);
        msgs = await pressWelcomeAndContinue(thankYouMsg);
      } else if (!progressedDirectly) {
        console.warn(`[bridge] ⚠️ Respons lanjutan belum muncul dalam batas waktu, mengirim "/start"...`);
        const before = new Map(msgs.map((m) => [Number(m.id || 0), messageSignature(m)]));
        const sent = await client.sendMessage(targetEntity, { message: "/start" });
        msgs = await waitForChange(before, Number(sent?.id || 0), 8000);
      }
    }

    return { triggered: triggeredAny, messages: msgs };
  };

  const clickGenerateButtonIfPresent = async (msgs) => {
    const kb = getLatestKeyboard(msgs);
    if (!kb) return { clicked: false, messages: msgs };
    const rows = Array.isArray(kb.buttons) ? kb.buttons : [];
    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < rows[i].length; j++) {
        const text = String(rows[i][j]?.text || "");
        if (/generate\s*now|generate\s*cookie|generate|ambil\s*token|get\s*account|get\s*token|get\s*cookie/i.test(text)) {
          console.log(`[bridge] Menemukan tombol generate: "${text}". Menekan...`);
          const after = await clickButtonAndWait(kb, i, j, 8000);
          return { clicked: true, messages: after };
        }
      }
    }
    return { clicked: false, messages: msgs };
  };

  /**
   * Menelusuri menu negara sesuai urutan prioritas (Prioritas 1 -> 2 -> 3 dst):
   * Mencari prioritas pertama terlebih dahulu sambil merekam letak negara prioritas lainnya.
   * Jika prioritas pertama habis/tidak ada di semua halaman, otomatis fallback ke prioritas berikutnya.
   */
  const findAndClickCountry = async (priorityList, depth = 0) => {
    const primaryCountry = priorityList[0];
    const maxPages = 40;
    const visitedPages = new Set();
    const seenPriorities = new Map(); // countryCode -> { pageNumber, i, j, button, stock, btnText }
    let currentPageNum = 1;

    for (let page = 0; page < maxPages && Date.now() < deadline; page++) {
      let currentMessages = await readRecent();
      const adPre = await handleAdGateIfPresent(currentMessages);
      currentMessages = adPre.messages;
      if (adPre.triggered) {
        const kbAfterWelcome = getLatestKeyboard(currentMessages);
        if (kbAfterWelcome && !isCountryMenuMessage(kbAfterWelcome)) {
          const genRes = await clickGenerateButtonIfPresent(currentMessages);
          currentMessages = genRes.messages;
        }
      }

      let current = getLatestKeyboard(currentMessages);
      if (!current) {
        await sleep(600);
        currentMessages = await readRecent();
        current = getLatestKeyboard(currentMessages);
      }
      if (!current) throw new Error("Menu negara tidak ditemukan pada bot target.");

      const rows = Array.isArray(current.buttons) ? current.buttons : [];
      const keyboardKey = `${String(current.message || current.text || "")}|${rows.map((row) => (Array.isArray(row) ? row.map((btn) => String(btn?.text || "")).join("|") : "")).join("¦")}`;

      const pageMatch = String(current.message || current.text || "").match(/Page:\s*(\d+)(?:\s*\/\s*(\d+))?/i);
      if (pageMatch) {
        currentPageNum = parseInt(pageMatch[1], 10);
      } else {
        currentPageNum = page + 1;
      }

      // 1. Rekam semua negara prioritas yang terlihat di halaman saat ini
      for (let r = 0; r < rows.length; r++) {
        const row = Array.isArray(rows[r]) ? rows[r] : [];
        for (let c = 0; c < row.length; c++) {
          const btn = row[c];
          const btnText = String(btn?.text || "");
          if (!btnText) continue;

          for (const code of priorityList) {
            if (countryMatchesButton(btnText, code)) {
              const stock = extractButtonStock(btnText);
              if (stock !== 0) {
                if (!seenPriorities.has(code)) {
                  console.log(`[bridge] Merekam negara prioritas ${code} (“${btnText}”, stok: ${stock ?? "tersedia"}) di halaman ${currentPageNum}`);
                  seenPriorities.set(code, {
                    countryCode: code,
                    pageNumber: currentPageNum,
                    i: r,
                    j: c,
                    button: btn,
                    stock,
                    btnText
                  });
                }
              } else {
                console.log(`[bridge] Negara ${code} (“${btnText}”) stok kosong (0), dilewati.`);
              }
            }
          }
        }
      }

      // 2. Jika mode Random (Acak) dan ada negara dari daftar Admin di halaman saat ini, langsung pilih secara acak tanpa perlu ganti halaman!
      if (isRandomRequest && depth === 0) {
        const availableOnCurrentPage = [...seenPriorities.values()].filter(
          (entry) => entry.pageNumber === currentPageNum
        );
        if (availableOnCurrentPage.length > 0) {
          const picked = availableOnCurrentPage[Math.floor(Math.random() * availableOnCurrentPage.length)];
          console.log(`[bridge] 🎲 Mode Random: langsung memilih negara ${picked.countryCode} (“${picked.btnText}”) di halaman ${currentPageNum}`);
          let afterClick = await clickButtonAndWait(current, picked.i, picked.j, 15000);
          const adAfterCountry = await handleAdGateIfPresent(afterClick);
          afterClick = adAfterCountry.messages;

          if (adAfterCountry.triggered && depth < 2) {
            const checkUrls = collectUrls(afterClick);
            if (!checkUrls.map.pc && !checkUrls.map.mobile && !checkUrls.map.tv) {
              console.log(`[bridge] 🔄 Mengulangi pemilihan negara ${picked.countryCode} setelah menyelesaikan Ad Gate...`);
              const kbNow = getLatestKeyboard(afterClick);
              if (kbNow && !isCountryMenuMessage(kbNow)) {
                const genRes = await clickGenerateButtonIfPresent(afterClick);
                afterClick = genRes.messages;
              }
              return await findAndClickCountry([picked.countryCode, ...priorityList.filter((c) => c !== picked.countryCode)], depth + 1);
            }
          }
          return { messages: afterClick, selectedCountry: picked.countryCode };
        }
      }

      // 2b. Cek apakah Negara Utama (Pilihan User / Prioritas 1) ada di halaman saat ini dengan stok > 0
      const primaryPos = findCountryButtonPosition(rows, primaryCountry, { checkStock: true });
      if (primaryPos) {
        const primaryBtn = rows[primaryPos.row][primaryPos.column];
        console.log(`[bridge] Memilih negara utama (${primaryCountry} - “${primaryBtn?.text}”) di halaman ${currentPageNum}`);
        let afterClick = await clickButtonAndWait(current, primaryPos.row, primaryPos.column, 15000);
        const adAfterCountry = await handleAdGateIfPresent(afterClick);
        afterClick = adAfterCountry.messages;

        if (adAfterCountry.triggered && depth < 2) {
          const checkUrls = collectUrls(afterClick);
          if (!checkUrls.map.pc && !checkUrls.map.mobile && !checkUrls.map.tv) {
            console.log(`[bridge] 🔄 Mengulangi pemilihan negara ${primaryCountry} setelah menyelesaikan Ad Gate...`);
            const kbNow = getLatestKeyboard(afterClick);
            if (kbNow && !isCountryMenuMessage(kbNow)) {
              const genRes = await clickGenerateButtonIfPresent(afterClick);
              afterClick = genRes.messages;
            }
            return await findAndClickCountry(priorityList, depth + 1);
          }
        }
        return { messages: afterClick, selectedCountry: primaryCountry };
      }

      // 3. Jika Negara Utama belum ada di halaman ini, navigasi Next sambil merekam negara lain dari daftar Admin
      const nextPosition = findNextButtonPosition(rows);
      if (nextPosition && !visitedPages.has(keyboardKey)) {
        visitedPages.add(keyboardKey);
        const nextBtn = rows[nextPosition.row][nextPosition.column];
        console.log(`[bridge] Negara utama (${primaryCountry}) belum ada di hal ${currentPageNum}, navigasi Next (“${nextBtn?.text}”)...`);
        currentMessages = await clickButtonAndWait(current, nextPosition.row, nextPosition.column, 8000);
        continue;
      }

      // Halaman habis atau tidak ada tombol Next
      console.log(`[bridge] Selesai menelusuri halaman menu (${page + 1} halaman). Negara utama ${primaryCountry} tidak ditemukan.`);
      break;
    }

    // 4. Negara pilihan utama tidak ditemukan di semua halaman (atau stok habis).
    // Pilih negara cadangan secara ACAK dari daftar negara yang diizinkan Admin (priorityList.slice(1) sudah di-shuffle acak).
    // Optimasi kecepatan: jika ada negara cadangan Admin di halaman terakhir saat ini, utamakan agar tidak perlu klik Prev berulang kali!
    let chosenFallback = null;
    const fallbacksOnCurrentPage = priorityList
      .slice(1)
      .filter((code) => seenPriorities.get(code)?.pageNumber === currentPageNum)
      .map((code) => seenPriorities.get(code));

    if (fallbacksOnCurrentPage.length > 0) {
      chosenFallback = fallbacksOnCurrentPage[0];
      console.log(`[bridge] 🎲 Fallback acak (langsung di hal ${currentPageNum}): ${chosenFallback.countryCode}`);
    } else {
      for (let idx = 1; idx < priorityList.length; idx++) {
        const fallbackCode = priorityList[idx];
        if (seenPriorities.has(fallbackCode)) {
          chosenFallback = seenPriorities.get(fallbackCode);
          console.log(`[bridge] 🎲 Fallback acak ke negara pilihan Admin: ${fallbackCode} (tercatat di hal ${chosenFallback.pageNumber})`);
          break;
        }
      }
    }

    if (!chosenFallback) {
      throw new Error(`Seluruh negara prioritas (${priorityList.join(", ")}) tidak tersedia atau stok habis pada bot target @${target}.`);
    }

    // 5. Navigasi kembali ke halaman tempat negara cadangan berada (menggunakan tombol Prev)
    let currentMessages = await readRecent();
    let current = getLatestKeyboard(currentMessages);
    let currentRows = Array.isArray(current?.buttons) ? current.buttons : [];
    let pos = findCountryButtonPosition(currentRows, chosenFallback.countryCode, { checkStock: true });

    let prevAttempts = 0;
    while (!pos && prevAttempts < 35 && Date.now() < deadline) {
      prevAttempts++;
      const prevPosition = findPrevButtonPosition(currentRows);
      if (!prevPosition) {
        console.warn("[bridge] Tombol Prev tidak ditemukan saat navigasi mundur.");
        break;
      }
      currentMessages = await clickButtonAndWait(current, prevPosition.row, prevPosition.column, 8000);
      current = getLatestKeyboard(currentMessages);
      currentRows = Array.isArray(current?.buttons) ? current.buttons : [];
      pos = findCountryButtonPosition(currentRows, chosenFallback.countryCode, { checkStock: true });
    }

    // Jika navigasi mundur belum menemukan (misal bot reset ke page 1), coba Next
    if (!pos) {
      let nextAttempts = 0;
      while (!pos && nextAttempts < 35 && Date.now() < deadline) {
        nextAttempts++;
        const nextPosition = findNextButtonPosition(currentRows);
        if (!nextPosition) break;
        currentMessages = await clickButtonAndWait(current, nextPosition.row, nextPosition.column, 8000);
        current = getLatestKeyboard(currentMessages);
        currentRows = Array.isArray(current?.buttons) ? current.buttons : [];
        pos = findCountryButtonPosition(currentRows, chosenFallback.countryCode, { checkStock: true });
      }
    }

    if (!pos) {
      throw new Error(`Gagal menemukan tombol negara cadangan ${chosenFallback.countryCode} saat navigasi ulang.`);
    }

    const fallbackBtn = currentRows[pos.row][pos.column];
    console.log(`[bridge] Berhasil klik negara cadangan ${chosenFallback.countryCode} (“${fallbackBtn?.text}”)`);
    let afterClick = await clickButtonAndWait(current, pos.row, pos.column, 15000);
    const adAfterFallback = await handleAdGateIfPresent(afterClick);
    afterClick = adAfterFallback.messages;

    if (adAfterFallback.triggered && depth < 2) {
      const checkUrls = collectUrls(afterClick);
      if (!checkUrls.map.pc && !checkUrls.map.mobile && !checkUrls.map.tv) {
        console.log(`[bridge] 🔄 Mengulangi pemilihan negara cadangan ${chosenFallback.countryCode} setelah menyelesaikan Ad Gate...`);
        const kbNow = getLatestKeyboard(afterClick);
        if (kbNow && !isCountryMenuMessage(kbNow)) {
          const genRes = await clickGenerateButtonIfPresent(afterClick);
          afterClick = genRes.messages;
        }
        return await findAndClickCountry([chosenFallback.countryCode], depth + 1);
      }
    }

    return { messages: afterClick, selectedCountry: chosenFallback.countryCode };
  };

  // Step 1: Replay alur kustom atau alur default dari /start
  const recorded = await getRecordedWorkflow(target);
  let messages;
  let countrySelectionDone = false;
  let selectedCountry = priorities[0];

  if (recorded && Array.isArray(recorded.steps) && recorded.steps.length > 0) {
    console.log(`[bridge] Menjalankan ${recorded.steps.length} langkah alur lengkap terekam untuk @${target}...`);
    const retriedSteps = new Map();

    for (let stepIdx = 0; stepIdx < recorded.steps.length; stepIdx++) {
      const step = recorded.steps[stepIdx];
      if (Date.now() > deadline) throw new Error("Timeout menjalankan alur profil bridge.");

      if (messages) {
        const preAd = await handleAdGateIfPresent(messages);
        messages = preAd.messages;
      }

      // Cek apakah layar saat ini sudah berupa menu pilihan negara
      const currentKb = getLatestKeyboard(messages || await readRecent());
      if (!countrySelectionDone && isCountryMenuMessage(currentKb)) {
        console.log(`[bridge] Menu negara terdeteksi pada layar bot. Menjalankan seleksi prioritas negara (${priorities.join(", ")})...`);
        const outcome = await findAndClickCountry(priorities);
        messages = outcome.messages;
        selectedCountry = outcome.selectedCountry;
        countrySelectionDone = true;
        break;
      }

      if (step.type === "send_text" && step.text) {
        console.log(`[bridge] Replay kirim pesan: "${step.text}"`);
        const before = new Map((await readRecent()).map((m) => [Number(m.id || 0), messageSignature(m)]));
        const sent = await client.sendMessage(targetEntity, { message: step.text });
        messages = await waitForChange(before, Number(sent?.id || 0), 10000);
        const postAd = await handleAdGateIfPresent(messages);
        messages = postAd.messages;
      } else if (step.type === "select_country_priority" || (!countrySelectionDone && isCountryAction(step, recorded))) {
        // Step ini adalah pemilihan negara: jalankan pemilihan prioritas dinamis
        console.log(`[bridge] Langkah pemilihan negara terdeteksi: menjalankan seleksi prioritas (${priorities.join(", ")})...`);
        const outcome = await findAndClickCountry(priorities);
        messages = outcome.messages;
        selectedCountry = outcome.selectedCountry;
        countrySelectionDone = true;
        break;
      } else if (step.type === "click_button") {
        const label = String(step.buttonText || "").trim();
        if (isWorkingLabel(label)) continue;

        // Jika tombol adalah tombol pemilihan negara atau pagination negara
        if (!countrySelectionDone && (isCountryChoiceLabel(label) || isNextPageButton(label) || isPrevPageButton(label))) {
          console.log(`[bridge] Aksi tombol negara/pagination terdeteksi: "${label}". Menjalankan seleksi prioritas...`);
          const outcome = await findAndClickCountry(priorities);
          messages = outcome.messages;
          selectedCountry = outcome.selectedCountry;
          countrySelectionDone = true;
          break;
        }

        console.log(`[bridge] Replay klik tombol: "${label}"`);
        let kb = getLatestKeyboard(messages || await readRecent());
        if (kb) {
          const rows = Array.isArray(kb.buttons) ? kb.buttons : [];
          let clicked = false;
          // Match text first
          for (let i = 0; i < rows.length; i++) {
            for (let j = 0; j < rows[i].length; j++) {
              if (rows[i][j]?.text && rows[i][j].text.trim().toLowerCase() === label.toLowerCase()) {
                messages = await clickButtonAndWait(kb, i, j, 8000);
                clicked = true;
                break;
              }
            }
            if (clicked) break;
          }
          // If text didn't match, fallback to row/column (skip fallback if label is "Welcome" from an old ad gate)
          if (
            !clicked &&
            !/^welcome$/i.test(label) &&
            step.row !== undefined &&
            step.col !== undefined &&
            rows[step.row]?.[step.col]
          ) {
            messages = await clickButtonAndWait(kb, step.row, step.col, 8000);
            clicked = true;
          }

          if (clicked) {
            const postAd = await handleAdGateIfPresent(messages);
            messages = postAd.messages;
            const retries = retriedSteps.get(stepIdx) || 0;
            if (postAd.triggered && retries < 2) {
              const urlsNow = collectUrls(messages);
              const kbAfter = getLatestKeyboard(messages);
              if (
                !urlsNow.map.pc &&
                !urlsNow.map.mobile &&
                !urlsNow.map.tv &&
                !isCountryMenuMessage(kbAfter)
              ) {
                retriedSteps.set(stepIdx, retries + 1);
                console.log(`[bridge] 🔄 Mengulangi langkah klik "${label}" setelah menyelesaikan Ad Gate...`);
                stepIdx--;
              }
            }
          }
        }
      }
    }
  } else {
    // Default flow: Send /start, Ad Gate (if any), Channel Gate, Generate Now, Ad Gate (if any)
    console.log(`[bridge] Step 1: Mengirim /start ke @${target}`);
    const startBefore = new Map(initialMessages.map((m) => [Number(m.id || 0), messageSignature(m)]));
    const sentStart = await client.sendMessage(targetEntity, { message: "/start" });
    messages = await waitForChange(startBefore, Math.max(workflowBaseId, Number(sentStart?.id || 0)), 12000);

    // Handle Ad Gate jika langsung muncul setelah /start
    const startAd = await handleAdGateIfPresent(messages);
    messages = startAd.messages;

    // Step 2: Handle channel gate ("Joined Successfully ✅") if present
    let kb = getLatestKeyboard(messages);
    if (kb) {
      const rows = Array.isArray(kb.buttons) ? kb.buttons : [];
      for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < rows[i].length; j++) {
          const text = String(rows[i][j]?.text || "");
          if (/joined\s*successfully|join\s*channel|joined\s*done|sudah\s*join/i.test(text)) {
            console.log(`[bridge] Menemukan tombol gate keanggotaan: "${text}". Menekan...`);
            messages = await clickButtonAndWait(kb, i, j, 8000);
            const chanAd = await handleAdGateIfPresent(messages);
            messages = chanAd.messages;
            break;
          }
        }
      }
    }

    // Step 3: Handle "🎬 Generate Now" or "Generate" button
    const genAttempt1 = await clickGenerateButtonIfPresent(messages);
    messages = genAttempt1.messages;
    if (genAttempt1.clicked) {
      const genAd = await handleAdGateIfPresent(messages);
      messages = genAd.messages;
      // Jika setelah klik Generate muncul Ad Gate -> Welcome -> kembali ke menu utama, klik Generate sekali lagi
      if (genAd.triggered) {
        const urlsNow = collectUrls(messages);
        const kbAfter = getLatestKeyboard(messages);
        if (!urlsNow.map.pc && !urlsNow.map.mobile && !urlsNow.map.tv && !isCountryMenuMessage(kbAfter)) {
          console.log(`[bridge] 🔄 Menekan ulang tombol Generate setelah menyelesaikan Ad Gate...`);
          const genAttempt2 = await clickGenerateButtonIfPresent(messages);
          messages = genAttempt2.messages;
          const genAd2 = await handleAdGateIfPresent(messages);
          messages = genAd2.messages;
        }
      }
    }
  }

  // Jika alur selesai tetapi pemilihan negara belum dilakukan (karena menu negara muncul di akhir):
  if (!countrySelectionDone) {
    const preCountryAd = await handleAdGateIfPresent(messages || await readRecent());
    messages = preCountryAd.messages;
    const currentKb = getLatestKeyboard(messages);
    if (isCountryMenuMessage(currentKb)) {
      console.log(`[bridge] Menu negara terdeteksi di akhir alur. Menjalankan seleksi prioritas (${priorities.join(", ")})...`);
      const outcome = await findAndClickCountry(priorities);
      messages = outcome.messages;
      selectedCountry = outcome.selectedCountry;
      countrySelectionDone = true;
    }
  }


  // Step 5: Wait for PC, Mobile, and TV URLs
  console.log(`[bridge] Step 5: Menunggu link PC, Mobile, dan TV...`);
  let urlWaitDeadline = Date.now() + 30000;
  let urlState = collectUrls(messages);

  while ((!urlState.map.pc || !urlState.map.mobile || !urlState.map.tv) && Date.now() < urlWaitDeadline) {
    const pollAd = await handleAdGateIfPresent(messages);
    if (pollAd.triggered) {
      messages = pollAd.messages;
      urlWaitDeadline = Math.min(deadline, Date.now() + 25000);
      const kbNow = getLatestKeyboard(messages);
      if (kbNow && !isCountryMenuMessage(kbNow)) {
        const genRes = await clickGenerateButtonIfPresent(messages);
        messages = genRes.messages;
      }
      const kbCountry = getLatestKeyboard(messages);
      if (isCountryMenuMessage(kbCountry)) {
        const outcome = await findAndClickCountry(priorities);
        messages = outcome.messages;
        selectedCountry = outcome.selectedCountry;
        countrySelectionDone = true;
      }
      urlState = collectUrls(messages);
      if (urlState.map.pc && urlState.map.mobile && urlState.map.tv) break;
    }

    await sleep(400);
    messages = await readRecent();
    urlState = collectUrls(messages);
  }

  const recentTexts = messages
    .filter((m) => Number(m.id || 0) > workflowBaseId && !m.out)
    .map((m) => String(m.message || m.text || ""))
    .join("\n");

  if (!urlState.map.pc && !urlState.map.mobile && !urlState.map.tv) {
    if (/no stock|out of stock|tidak tersedia|stok habis|kosong/i.test(recentTexts)) {
      throw new Error(`Stok akun Netflix pada bot target @${target} sedang kosong untuk negara ini.`);
    }
    throw new Error(`Bot target belum memberikan link hasil login Netflix (PC/Mobile/TV).`);
  }

  // Step 6: Ekstrak cookies dari teks balasan bot target dan lampiran dokumen (jika ada)
  console.log(`[bridge] Memeriksa cookies pada balasan bot target @${target}...`);
  let extractedCookiesFromBridge = null;

  for (const msg of messages) {
    if (msg.out || Number(msg.id || 0) <= workflowBaseId) continue;
    const text = String(msg.message || msg.text || "");
    const c = extractCookiesFromText(text);
    if (c) {
      console.log(`[bridge] Menemukan cookies di teks pesan target bot.`);
      extractedCookiesFromBridge = c;
      break;
    }

    // Jika bot target mengirim dokumen media (file .txt cookies)
    if (msg.media && (msg.media.document || msg.document)) {
      try {
        console.log(`[bridge] Mengunduh lampiran dokumen dari bot target @${target} untuk cek cookies...`);
        const buf = await client.downloadMedia(msg);
        if (buf && buf.length > 0) {
          const docText = buf.toString("utf8");
          const docCookies = extractCookiesFromText(docText);
          if (docCookies) {
            console.log(`[bridge] Berhasil menemukan cookies dalam file dokumen (${buf.length} bytes)`);
            extractedCookiesFromBridge = docCookies;
            break;
          } else if (docText.includes("NetflixId") || docText.startsWith("[") || docText.startsWith("{")) {
            console.log(`[bridge] Menggunakan isi dokumen sebagai cookies Netflix (${buf.length} bytes)`);
            extractedCookiesFromBridge = docText.trim();
            break;
          }
        }
      } catch (docErr) {
        console.warn(`[bridge] Gagal mengunduh dokumen media: ${docErr.message}`);
      }
    }
  }

  const urlButtons = [];
  if (urlState.map.pc) urlButtons.push([{ text: "🖥️ Login PC / Laptop", url: urlState.map.pc }]);
  if (urlState.map.mobile) urlButtons.push([{ text: "📱 Login HP / Mobile", url: urlState.map.mobile }]);
  if (urlState.map.tv) urlButtons.push([{ text: "📺 Login TV / Smart TV", url: urlState.map.tv }]);
  urlButtons.push([{ text: "🌐 Akses Website", url: "https://link-netflix.vercel.app" }]);

  const normalizedRequested = isRandomRequest
    ? null
    : String(requestedCountry || "").toUpperCase().trim();
  const fallbackUsed = Boolean(
    normalizedRequested && selectedCountry && selectedCountry !== normalizedRequested
  );

  const finalResult = {
    ok: true,
    country: selectedCountry,
    requestedCountry: normalizedRequested,
    fallbackUsed,
    pcUrl: urlState.map.pc,
    mobileUrl: urlState.map.mobile,
    tvUrl: urlState.map.tv,
    urlButtons,
    messages,
    cookies: extractedCookiesFromBridge || null
  };

  // ⚡ Kirim hasil ke user SEGERA setelah URL & cookies didapat, tanpa menunggu Step 7 (Working) & Step 8 (Upload Foto)
  if (typeof onResultReady === "function") {
    try {
      await onResultReady(finalResult);
    } catch (cbErr) {
      console.warn(`[bridge] onResultReady callback error: ${cbErr.message}`);
    }
  }

  // Step 7: Automatically click "Working ✅" button if presented (berjalan di belakang setelah user menerima link)
  console.log(`[bridge] Step 7: Memeriksa dan menekan tombol Working...`);
  const PHOTO_PROMPT_PATTERN =
    /(?:upload|send|kirim|kirimkan|attach|reply|submit|provide|give).*(?:photo|foto|pic|picture|image|gambar|img|ss\b|screenshot|bukti|proof|screen)|(?:photo|foto|image|gambar|screenshot|bukti|proof).*(?:please|now|sekarang|here|di\s*sini|required|wajib|untuk\s*verifikasi)/i;
  let workingClicked = false;
  let photoPromptDetected = false;
  const workingDeadline = Date.now() + 8000;

  while (!workingClicked && !photoPromptDetected && Date.now() < workingDeadline) {
    for (const msg of [...messages].reverse()) {
      if (msg.out || Number(msg.id || 0) <= workflowBaseId) continue;

      const rows = getNormalizedButtons(msg);
      for (let i = 0; i < rows.length; i++) {
        for (let j = 0; j < rows[i].length; j++) {
          const btn = rows[i][j];
          const label = String(btn?.text || "");
          if (!btn?.url && isWorkingLabel(label)) {
            console.log(`[bridge] Menemukan tombol status: "${label}". Menekan tombol...`);
            messages = await clickButtonAndWait(msg, btn.row ?? i, btn.col ?? j, 3000, Date.now() + 8000);
            workingClicked = true;
            break;
          }
        }
        if (workingClicked) break;
      }
      if (workingClicked) break;

      const msgText = String(msg.message || msg.text || "");
      if (PHOTO_PROMPT_PATTERN.test(msgText)) {
        photoPromptDetected = true;
        break;
      }
    }

    if (workingClicked || photoPromptDetected) break;
    await sleep(350);
    messages = await readRecent();
  }

  // Jika tombol Working baru ditekan tapi bot target belum memunculkan teks prompt upload foto,
  // beri jeda tunggu singkat supaya state bot target sudah siap menerima file foto.
  if (workingClicked) {
    const promptWaitDeadline = Date.now() + 2500;
    while (Date.now() < promptWaitDeadline) {
      const hasPromptNow = messages.some(
        (m) => !m.out && Number(m.id || 0) > workflowBaseId && PHOTO_PROMPT_PATTERN.test(String(m.message || m.text || ""))
      );
      if (hasPromptNow) {
        photoPromptDetected = true;
        break;
      }
      await sleep(300);
      messages = await readRecent();
    }
  }

  // Step 8: Send proof photo to target bot
  const latestTexts = messages
    .filter((m) => Number(m.id || 0) > workflowBaseId && !m.out)
    .map((m) => String(m.message || m.text || ""))
    .join("\n");

  const shouldSendPhoto = workingClicked || photoPromptDetected || PHOTO_PROMPT_PATTERN.test(latestTexts);

  if (shouldSendPhoto) {
    console.log(`[bridge] Mengirim foto verifikasi Working ke bot target @${target}...`);
    let proofPhotoPath = await getVerificationPhotoFile();
    let photoSent = false;
    let lastPhotoErr = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await sleep(attempt === 1 ? 250 : 800);
        try {
          const st = await fs.stat(proofPhotoPath);
          if (!st.isFile() || st.size <= 0) throw new Error("Foto kosong");
        } catch {
          proofPhotoPath = await ensureDefaultVerificationPhoto();
        }

        console.log(`[bridge] Mengirim gambar verifikasi Working ke bot @${target} (percobaan ${attempt}/2): ${proofPhotoPath}`);
        await client.sendFile(targetEntity, {
          file: proofPhotoPath,
          forceDocument: false,
          caption: ""
        });

        await sleep(300);
        console.log(`[bridge] Berhasil mengirim gambar verifikasi Working ke bot target @${target}.`);
        photoSent = true;
        break;
      } catch (photoErr) {
        lastPhotoErr = photoErr;
        console.warn(`[bridge] Percobaan ${attempt}/2 gagal mengirim gambar verifikasi ke bot target: ${photoErr.message}`);
      }
    }

    if (!photoSent && lastPhotoErr) {
      console.error(`[bridge] PERINGATAN: Semua percobaan pengiriman foto verifikasi gagal: ${lastPhotoErr.message}`);
    }
  }

  return finalResult;
}
