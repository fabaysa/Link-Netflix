export const LOGIN_TUTORIAL_ORDER = ["tv", "mobile", "desktop"];

export const LOGIN_TUTORIALS = Object.freeze({
  tv: {
    key: "tv",
    tabIndex: "01",
    tabLabel: "Smart TV",
    botButtonLabel: "📺 Smart TV",
    eyebrow: "SMART TV / ANDROID TV",
    urlPattern: "netflix.com/tv9?nftoken=...",
    title: "Login Smart TV dengan kode 8 digit",
    lead: "Buka link TV di browser HP atau Laptop, lalu masukkan kode yang muncul di layar TV.",
    steps: [
      {
        title: "Buka aplikasi Netflix di Smart TV",
        desc: "Pilih menu Masuk (Sign In), lalu pilih opsi masuk lewat web sampai muncul kode 8 digit (XXXX-XXXX) di layar TV."
      },
      {
        title: "Buka URL Smart TV di browser HP atau Laptop",
        desc: "Salin link TV / Smart TV dari hasil klaim, lalu tempel di Chrome atau Safari pada HP/Laptop (hindari browser dalam aplikasi)."
      },
      {
        title: "Ketik kode 8 digit dari layar TV",
        desc: "Halaman aktivasi otomatis login ke akun Netflix. Masukkan 8 digit kode yang tampil di layar TV lalu klik Lanjutkan."
      },
      {
        title: "TV otomatis masuk dan siap ditonton",
        desc: "Tunggu beberapa detik hingga layar TV berpindah ke daftar profil Netflix. Sesi tontonan tetap aktif normal setelah masuk."
      }
    ],
    tip: "Tanpa mengetik email/password di remote TV. Cukup pairing kode 8 digit dari browser HP atau Laptop."
  },
  mobile: {
    key: "mobile",
    tabIndex: "02",
    tabLabel: "Mobile",
    botButtonLabel: "📱 HP / Mobile",
    eyebrow: "HP / MOBILE (ANDROID & IOS)",
    urlPattern: "netflix.com/unsupported?nftoken=...",
    title: "Login di Aplikasi Netflix HP",
    lead: "Gunakan browser utama HP agar tautan login otomatis membuka aplikasi Netflix resmi.",
    steps: [
      {
        title: "Siapkan aplikasi Netflix resmi di HP",
        desc: "Pastikan aplikasi Netflix sudah terpasang (Android / iOS) dan sudah keluar (logout) dari akun lama."
      },
      {
        title: "Salin URL HP / Mobile dari hasil klaim",
        desc: "Tekan tombol Salin Link pada kartu HP / Mobile (pastikan dipakai dalam batas waktu 1 jam)."
      },
      {
        title: "Buka di Chrome (Android) atau Safari (iOS)",
        desc: "Tempel URL di browser utama HP. Hindari klik langsung lewat browser dalam Telegram atau WhatsApp."
      },
      {
        title: "Otomatis dialihkan ke aplikasi Netflix",
        desc: "Browser akan membuka aplikasi Netflix dalam kondisi sudah login. Pilih profil dan mulai menonton."
      }
    ],
    tip: "Jika tidak langsung berpindah ke aplikasi, ketuk tombol \"Buka di Aplikasi\" pada banner bagian atas browser Anda."
  },
  desktop: {
    key: "desktop",
    tabIndex: "03",
    tabLabel: "Desktop",
    botButtonLabel: "🖥️ Desktop (PC/Laptop)",
    eyebrow: "DESKTOP (PC / LAPTOP)",
    urlPattern: "netflix.com/?nftoken=...",
    title: "Login Langsung di Browser PC",
    lead: "Cukup buka link PC / Laptop pada tab baru untuk masuk otomatis tanpa email dan password.",
    steps: [
      {
        title: "Logout akun lama atau buka jendela Incognito",
        desc: "Pastikan browser (Chrome, Edge, Safari, atau Firefox) tidak sedang login akun Netflix lain agar sesi tidak bentrok."
      },
      {
        title: "Klik Buka atau Salin Link PC / Laptop",
        desc: "Pilih kartu PC / Laptop pada hasil klaim, lalu klik tombol Buka secara langsung atau salin tautannya."
      },
      {
        title: "Tempel URL di address bar lalu tekan Enter",
        desc: "Buka URL pada tab baru dalam waktu 1 jam sejak link diterima agar token login masih aktif."
      },
      {
        title: "Pilih profil dan langsung tonton",
        desc: "Netflix terbuka otomatis tanpa email/password. Sesi tetap aktif selama cookies browser tidak dihapus."
      }
    ],
    tip: "Jangan tutup tab sebelum halaman daftar profil termuat penuh agar sesi login tersimpan di browser Anda."
  }
});

export function normalizeTutorialDevice(rawKey) {
  const key = String(rawKey || "").toLowerCase().trim();
  if (["tv", "smarttv", "smart_tv", "androidtv", "stb"].includes(key)) return "tv";
  if (["mobile", "hp", "phone", "android", "ios", "iphone", "ipad"].includes(key)) return "mobile";
  if (["desktop", "pc", "laptop", "dekstop", "web", "browser"].includes(key)) return "desktop";
  return "tv";
}

export function getLoginTutorial(rawKey) {
  return LOGIN_TUTORIALS[normalizeTutorialDevice(rawKey)];
}

export function buildTelegramHelpMessage() {
  const html = [
    "📖 <b>Panduan Penggunaan & Cara Login URL</b>",
    "",
    "<b>Alur Klaim Cepat:</b>",
    "1️⃣ Klik <b>🍿 Ambil Token / Link</b> atau ketik <code>/ambil</code>.",
    "2️⃣ Pilih <b>Akun Baru</b> (pilih negara) atau <b>Akun Sama</b> (bebas kredit harian).",
    "3️⃣ Anda akan menerima 3 URL Login khusus perangkat (Desktop, Mobile, Smart TV).",
    "4️⃣ Pilih panduan perangkat di bawah untuk langkah login yang tepat:",
    "",
    "⏱️ <b>Penting:</b> URL login berlaku <b>1 jam</b> sejak diterima. Setelah berhasil masuk ke Netflix, sesi tontonan tetap aktif normal.",
    "",
    "🔑 <b>Perintah Voucher & Garansi:</b>",
    "• <code>/cek</code> : Cek masa aktif VIP & sisa kuota harian",
    "• <code>/paket</code> : Lihat daftar paket lisensi",
    "• <code>/redeem KODE</code> : Aktivasi kode voucher",
    "• <code>/tutorial</code> : Buka panduan login TV / Mobile / Desktop",
    "",
    "⚡ <i>Powered by iLink.in Store</i>"
  ].join("\n");

  const reply_markup = {
    inline_keyboard: [
      [
        { text: "📺 Cara Login Smart TV", callback_data: "tutorial_login:tv" },
        { text: "📱 Cara Login Mobile", callback_data: "tutorial_login:mobile" }
      ],
      [
        { text: "🖥️ Cara Login Desktop (PC/Laptop)", callback_data: "tutorial_login:desktop" }
      ],
      [
        { text: "🌐 Panduan di Website", url: "https://link-netflix.vercel.app/#panduan" },
        { text: "🔙 Menu Utama", callback_data: "start" }
      ]
    ]
  };

  return { html, reply_markup };
}

export function buildTelegramLoginTutorialMessage(rawKey) {
  const item = getLoginTutorial(rawKey);
  const stepNums = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"];

  const stepLines = item.steps.map((step, idx) =>
    `${stepNums[idx] || `${idx + 1}.`} <b>${step.title}</b>\n    ${step.desc}`
  );

  const html = [
    `📖 <b>Tutorial Login URL: ${item.tabLabel}</b>`,
    `<code>${item.urlPattern}</code>`,
    "",
    ...stepLines,
    "",
    `💡 <b>Tips:</b> ${item.tip}`,
    "⏱️ <b>Masa Berlaku URL:</b> 1 jam sejak diterima. Jika habis waktu sebelum dibuka, klik <b>Ambil Akun Sama</b> (bebas kredit harian).",
    "",
    "⚡ <i>Powered by iLink.in Store</i>"
  ].join("\n");

  const deviceButtons = LOGIN_TUTORIAL_ORDER.map((key) => {
    const t = LOGIN_TUTORIALS[key];
    const activeMark = key === item.key ? "✓ " : "";
    return {
      text: `${activeMark}${t.botButtonLabel}`,
      callback_data: `tutorial_login:${key}`
    };
  });

  const reply_markup = {
    inline_keyboard: [
      [deviceButtons[0], deviceButtons[1]],
      [deviceButtons[2]],
      [
        { text: "📖 Ringkasan Panduan", callback_data: "bantuan_edit" },
        { text: "🌐 Buka Website", url: "https://link-netflix.vercel.app/#panduan" }
      ],
      [{ text: "🔙 Menu Utama", callback_data: "start" }]
    ]
  };

  return { html, reply_markup };
}
