// ---------------------------------------------------------------------------
// Proxy AI KasirInAja — Vercel Serverless Functions (Node, gratis).
//
// Port SETIA dari versi Cloudflare Workers di ../ai-proxy/src/index.ts
// (1.287 baris). Logika endpoint, prompt, format request/response,
// dan pesan error TIDAK DIUBAH — hanya adaptor platform yang berbeda:
//
//  - `env.GEMINI_API_KEY` (Workers)  -> `process.env.GEMINI_API_KEY`
//    (Environment Variable di dashboard Vercel) — kini hanya fallback
//    teks; teks utama lewat Cloudflare (`CLOUDFLARE_ACCOUNT_ID` +
//    `CLOUDFLARE_API_TOKEN`, env yang sama).
//  - KV Cloudflare AI_LIMITS         -> Map in-memory per instance.
//    BATASAN JUJUR: di Vercel, penghitung batas harian hidup di memori
//    tiap instance function dan HILANG saat cold start / instance baru.
//    Jadi batas "per toko per hari" di sini bersifat per-instance /
//    perkiraan, BUKAN global seperti KV. Rem global 1000/hari pun
//    per-instance. Ini batasan yang diterima pemilik (lihat README.md).
//  - `export default { fetch }`      -> `module.exports = handler(req, res)`.
//  - Identitas IP: `CF-Connecting-IP` tidak ada di Vercel; jatuh ke
//    `X-Forwarded-For` (selalu dikirim Vercel) — urutan fallback sama.
//
// ATURAN KEAMANAN (mengikat, sama seperti versi Workers):
//  - Kunci Gemini TIDAK PERNAH ada di file ini, di repo, atau di APK.
//    Kunci HANYA dibaca dari `process.env.GEMINI_API_KEY` (Environment
//    Variable Vercel). Jangan pernah menulis kunci asli di file mana pun.
//  - Sama untuk API Token Cloudflare: HANYA dari
//    `process.env.CLOUDFLARE_API_TOKEN`. Jangan pernah menulis token
//    asli di file mana pun.
//  - Sama untuk kunci Groq: HANYA dari `process.env.GROQ_API_KEY`.
//    Groq dipakai untuk VISI (menu-import + receipt-expense) bila key
//    dipasang; tanpa key, visi tetap lewat Cloudflare Gemma 4.
//  - Sama untuk kunci NVIDIA NIM: HANYA dari
//    `process.env.NVIDIA_API_KEY`. NVIDIA dipakai untuk VISI
//    bila key dipasang (setelah Groq, sebelum Cloudflare) dan,
//    sejak putaran 8 (1 Des 2026), untuk TEKS juga (jalur utama,
//    sebelum Cloudflare).
//    (SambaNova DIHAPUS dari rantai 30 Nov 2026 ~23:00 —
//    DIPASTIKAN berbayar: API menjawab 402 Payment Required,
//    akun pay-as-you-go tanpa kredit; kode SambaNova dihapus.)
//  - Nama model AI HANYA ada di file ini — aplikasi tidak tahu model
//    apa yang dipakai, supaya ganti model tidak butuh rebuild aplikasi.
//  - Foto / data toko TIDAK DISIMPAN: diteruskan ke model AI
//    (NVIDIA, Cloudflare, atau Gemini bila fallback) untuk satu
//    panggilan, lalu dibuang. Yang disimpan (di memori, maks. 1 hari)
//    hanya PENGHITUNG batas pemakaian (angka saja, tanpa isi data).
//  - Jangan pernah mencatat (log) isi foto, isi data toko, atau kunci.
//
// Batas pemakaian (keputusan 28 Nov 2026, ditegakkan DI SINI, bukan di
// aplikasi — Purna bisa mengubah angkanya tanpa rebuild aplikasi):
//  - DAILY_IMAGE_LIMIT    = 50/hari — pembuatan/rapikan gambar.
//  - DAILY_ANALYSIS_LIMIT = 50/hari — semua panggilan lain (teks +
//    baca foto: analisis, impor menu, impor struk, impor pesanan, dst).
//  - GLOBAL_DAILY_*_LIMIT = 1000/hari — rem darurat bila ada yang
//    menyalahgunakan proxy (tanpa ini tagihan bisa membengkak).
//  Angka-angka ini bisa diubah lewat Environment Variable di Vercel
//  (DAILY_IMAGE_LIMIT, DAILY_ANALYSIS_LIMIT, ...) tanpa ubah kode.
//
// Keterbatasan yang jujur (baca sebelum deploy):
//  - Aplikasi v1.24 TIDAK mengirim identitas toko / token login ke
//    proxy (kontrak lama: hanya Content-Type). Untuk endpoint LAMA
//    (product-complete, sales-analysis, menu-import), batas "per toko"
//    ditegakkan per ALAMAT IP (X-Forwarded-For) — perkiraan yang
//    wajar untuk warung, bukan pengenal toko yang sempurna.
//  - Endpoint BARU (R26/R27, v1.25) WAJIB mengirim `storeId` di body
//    (lihat AI-PROXY-CONTRACT.md) — batasnya ditegakkan per storeId.
//  - Bila nanti aplikasi mengirim Firebase ID Token, ganti identitas
//    di `resolveIdentity()` dengan verifikasi token (TODO tercatat di
//    bawah). Jangan pernah percaya begitu saja pada `storeId` dari
//    klien untuk hal selain batas pemakaian.
//  - Vercel Hobby membatasi durasi function maks 60 detik
//    (`maxDuration: 60` di vercel.json). Timeout internal endpoint
//    gambar (80 dtk) dan impor menu (100 dtk) tetap seperti aslinya,
//    tapi platform bisa memotong duluan — lihat README.md.
// ---------------------------------------------------------------------------

'use strict';

// --- Model AI (hanya di sini; aplikasi tidak tahu) -------------------------
// TEKS memakai NVIDIA NIM dulu (GRATIS, prototyping — putaran 8,
// 1 Des 2026, perintah Purna "Oke kerjakan"), lalu Cloudflare
// Workers AI (`@cf/google/gemma-4-26b-a4b-it`, Gemma 4, 10.000
// neuron/hari) sebagai fallback, lalu Gemini sebagai penyelamat
// terakhir (kuota gratisnya sudah habis 30 Nov 2026).
//  - teks biasa: NVIDIA `meta/llama-4-scout-17b-16e-instruct`
//    (Llama 4 Scout — di galeri NIM tercatat sebagai model Text
//    Generation juga, dan sudah terverifikasi live untuk visi di
//    round 7: /menu-import 200 dalam 14,9 dtk), cadangan
//    `nvidia/nemotron-3.5-super-vl-120b-a12b` bila Scout menjawab
//    400/404/410. Alasan pindah: NVIDIA tanpa batas harian (maks
//    ~40 req/menit) dan lebih cepat dari Gemma 4; neuron Cloudflare
//    jadi hemat untuk gambar (FLUX).
//  - baca foto (impor menu + baca struk): Groq
//    `meta-llama/llama-4-scout-17b-16e-instruct` DULUAN bila GROQ_API_KEY
//    ada, lalu NVIDIA NIM (`meta/llama-4-scout-17b-16e-instruct`, model
//    cadangan `nvidia/nemotron-3.5-super-vl-120b-a12b`) bila
//    NVIDIA_API_KEY ada (gratis prototyping — 30 Nov 2026 ~23:00,
//    perintah Purna: pakai yang terbaik dari daftar free API yang dia
//    share); fallback Cloudflare Gemma 4 bila keduanya gagal / key
//    belum ada. CATATAN 30 Nov 2026 ~15:57:
//    pendaftaran Groq untuk akun ini DITOLAK Groq (signup_blocked,
//    Ref 6588d2115fd58dfe1ff07e2f80559d70) — TIDAK ADA key Groq, jadi
//    jalur aktif saat ini adalah NVIDIA NIM (key "KasirInAja" dibuat
//    30 Nov 2026, berlaku sampai 30 Nov 2027, sudah dipasang di
//    Vercel). CATATAN 30 Nov 2026 ~18:50: SambaNova DIPASTIKAN
//    berbayar (402 Payment Required, pay-as-you-go, kredit 0) —
//    DIHAPUS dari rantai. Alasan pindah:
//    Gemma 4 terlalu lambat untuk ekstraksi menu yang panjang —
//    /menu-import timeout 504 di batas Vercel 60 dtk, sudah dites foto
//    asli maupun diperkecil (bukan ukuran foto). Impor pesanan online
//    (bila pakai foto) tetap lewat Cloudflare Gemma 4.
//  Alasan pindah (30 Nov 2026): kuota gratis Gemini (~20 req/hari/model)
//  habis/overload (429/503) — endpoint teks menjawab 502. Cloudflare
//  gratis 10.000 neuron/hari, tanpa kartu.
//  PERBAIKAN 30 Nov 2026 ~13:20: model teks pertama
//  `@cf/meta/llama-3.1-8b-instruct` ternyata SUDAH didepresiasi
//  Cloudflare 30 Mei 2026 (tidak ada lagi di katalog) — panggilan
//  mengembalikan sukses TANPA teks ("Cloudflare tidak memberi jawaban
//  teks"). Diganti ke `@cf/zai-org/glm-4.7-flash` — pengganti resmi yang
//  direkomendasikan Cloudflare, aktif, multibahasa (100+ bahasa,
//  termasuk Indonesia), konteks 131K token.
//  PERBAIKAN 30 Nov 2026 ~14:50 (putaran 2 — Purna: "AI gagal menjawab
//  karena batas waktu" + "Semua ai di cek lagi"): Llama 3.1 8B Fast GAGAL
//  di lapangan — /promo-text 502 "Cloudflare tidak memberi jawaban teks"
//  dalam 1,2-1,3 dtk (2x), jawaban KOSONG seperti Llama 3.1 yang
//  didepresiasi. Llama 4 Scout juga GAGAL untuk visi — /menu-import
//  FUNCTION_INVOCATION_TIMEOUT di batas Vercel 60 dtk (model memproses
//  tapi terlalu lambat). Diganti ke `@cf/google/gemma-4-26b-a4b-it`
//  (Gemma 4, Google) untuk TEKS DAN VISI — MoE 26B total / ~4B aktif
//  (cepat, "26B knowledge at close to 4B speed"), konteks 256K,
//  Function calling + Reasoning + Vision, terverifikasi ADA di katalog
//  resmi Cloudflare (developers.cloudflare.com/workers-ai/models,
//  dicek 30 Nov 2026) dan di halaman harga resmi (murah: 9.091 neuron
//  in / 27.273 out per 1 jt token, dalam jatah gratis 10.000/hari).
//  CATATAN: Gemma 3 12B (`@cf/google/gemma-3-12b-it`) TIDAK dipakai —
//  tidak ada di katalog resmi saat ini (didepresiasi Cloudflare 30 Mei
//  2026 menurut changelog 8 Mei 2026); Gemma 4 juga direkomendasikan
//  panduan resmi untuk "Image understanding". Bila Gemma 4 gagal,
//  kandidat berikutnya: teks `@cf/meta/llama-3.2-3b-instruct` (3B,
//  sangat cepat, ada di katalog); visi `@cf/meta/llama-3.2-11b-vision-instruct`
//  (ada di katalog, tapi pernah 403 untuk akun ini).
//  FALLBACK (round 8): rantai teks = NVIDIA dulu, bila gagal
//  Cloudflare Gemma 4, bila gagal juga Gemini (`gemini-3.5-flash`)
//  sebagai penyelamat terakhir bila GEMINI_API_KEY ada.
//  Butuh env CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN (token dengan
//  izin Workers AI Read + Edit). Bila model berubah lagi, ganti lewat
//  env di bawah (tanpa ubah kode) atau SATU baris di sini.
// GAMBAR memakai Cloudflare Workers AI (GRATIS, 10.000 neuron/hari):
//  - text-to-image: `@cf/black-forest-labs/flux-1-schnell` (FLUX.1 schnell)
//  - image-to-image: `@cf/black-forest-labs/flux-2-klein-4b` (FLUX-2, multipart)
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash';
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';
const CF_TEXT_MODEL =
  process.env.CLOUDFLARE_TEXT_MODEL || '@cf/google/gemma-4-26b-a4b-it';
const CF_VISION_MODEL =
  process.env.CLOUDFLARE_VISION_MODEL ||
  '@cf/google/gemma-4-26b-a4b-it';
const CF_TEXT2IMG_MODEL =
  process.env.CLOUDFLARE_TEXT2IMG_MODEL ||
  '@cf/black-forest-labs/flux-1-schnell';
const CF_IMG2IMG_MODEL =
  process.env.CLOUDFLARE_IMG2IMG_MODEL ||
  '@cf/black-forest-labs/flux-2-klein-4b';

// Visi via Groq (GRATIS, tercepat) — API OpenAI-compatible.
// Model bisa diganti lewat env GROQ_VISION_MODEL tanpa ubah kode.
const GROQ_API_BASE_URL =
  process.env.GROQ_API_BASE_URL || 'https://api.groq.com/openai/v1';
const GROQ_VISION_MODEL =
  process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';

// Visi via NVIDIA NIM (GRATIS, prototyping — maks ~40 req/menit,
// tanpa tagihan per token; trial saja, bukan produksi) — API
// OpenAI-compatible. Model bisa diganti lewat env
// NVIDIA_VISION_MODEL / NVIDIA_VISION_MODEL_FALLBACK tanpa ubah kode.
// Model utama `meta/llama-4-scout-17b-16e-instruct` (Llama 4 Scout
// 17B, multimodal, konteks 128K) — ID terverifikasi di docs NVIDIA
// (docs.nvidia.com/nim/vision-language-models, contoh API VLM, +
// forum developer: endpoint https://integrate.api.nvidia.com/v1
// /chat/completions). Model ini TIDAK ADA di daftar pensiun NVIDIA
// per 25 Nov 2026 (membaca build.nvidia.com) — tapi NVIDIA sering
// mempensiunkan model (Maverick `meta/llama-4-maverick-17b-128e-
// instruct` pensiun 27 Jul 2026; jawaban pensiun = HTTP 410).
// Karena itu ada model cadangan `nvidia/nemotron-3.5-super-vl-
// 120b-a12b` (Nemotron 3.5 Super VL, VLM andalan NVIDIA saat ini,
// Free Endpoint terverifikasi 28 Nov 2026, konteks 262K, input
// teks + gambar + video) yang otomatis dicoba bila model utama
// menjawab 400/404/410.
const NVIDIA_API_BASE_URL =
  process.env.NVIDIA_API_BASE_URL || 'https://integrate.api.nvidia.com/v1';
const NVIDIA_VISION_MODEL =
  process.env.NVIDIA_VISION_MODEL || 'meta/llama-4-scout-17b-16e-instruct';
const NVIDIA_VISION_MODEL_FALLBACK =
  process.env.NVIDIA_VISION_MODEL_FALLBACK ||
  'nvidia/nemotron-3.5-super-vl-120b-a12b';

// Teks via NVIDIA NIM (GRATIS, prototyping — putaran 8, 1 Des 2026,
// perintah Purna "Oke kerjakan"). Model utama SAMA dengan visi:
// `meta/llama-4-scout-17b-16e-instruct` (Llama 4 Scout 17B — di
// galeri NIM tercatat sebagai model Text Generation juga, dan sudah
// terverifikasi live di round 7 untuk visi: /menu-import 200 dalam
// 14,9 dtk; model teks murni yang lebih besar — mis. 70B — akan
// lebih lambat, jadi tidak dipilih). Cadangan
// `nvidia/nemotron-3.5-super-vl-120b-a12b` (Nemotron 3.5 Super VL,
// chat model juga, Free Endpoint terverifikasi 28 Nov 2026).
// JANGAN pakai Maverick (pensiun dari hosted API 27 Jul 2026).
// Bisa diganti lewat env NVIDIA_TEXT_MODEL /
// NVIDIA_TEXT_MODEL_FALLBACK tanpa ubah kode.
const NVIDIA_TEXT_MODEL =
  process.env.NVIDIA_TEXT_MODEL || 'meta/llama-4-scout-17b-16e-instruct';
const NVIDIA_TEXT_MODEL_FALLBACK =
  process.env.NVIDIA_TEXT_MODEL_FALLBACK ||
  'nvidia/nemotron-3.5-super-vl-120b-a12b';

const GEMINI_API_BASE_URL_DEFAULT =
  'https://generativelanguage.googleapis.com';

// --- Batas pemakaian (default; bisa diubah lewat env) ----------------------
const DEFAULT_DAILY_IMAGE_LIMIT = 50;
const DEFAULT_DAILY_ANALYSIS_LIMIT = 50;
const DEFAULT_GLOBAL_DAILY_IMAGE_LIMIT = 1000;
const DEFAULT_GLOBAL_DAILY_ANALYSIS_LIMIT = 1000;

// --- Batas teknis -----------------------------------------------------------
/** Badan request maks 8 MB (3 foto menu/struk @ ~2 MB + JSON). */
const MAX_REQUEST_BYTES = 8_000_000;
/** Maks item yang dikembalikan impor menu (cocok dengan aplikasi). */
const MENU_IMPORT_MAX_ITEMS = 50;
/** MIME gambar yang diterima dari aplikasi. */
const ALLOWED_IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** Baca konfigurasi dari Environment Variable Vercel — dibaca PER
 *  REQUEST supaya tes lokal bisa mengubah env tanpa reload modul. */
function getEnv() {
  return {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || '',
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || '',
    GROQ_API_KEY: process.env.GROQ_API_KEY || '',
    NVIDIA_API_KEY: process.env.NVIDIA_API_KEY || '',
    DAILY_IMAGE_LIMIT: process.env.DAILY_IMAGE_LIMIT,
    DAILY_ANALYSIS_LIMIT: process.env.DAILY_ANALYSIS_LIMIT,
    GLOBAL_DAILY_IMAGE_LIMIT: process.env.GLOBAL_DAILY_IMAGE_LIMIT,
    GLOBAL_DAILY_ANALYSIS_LIMIT: process.env.GLOBAL_DAILY_ANALYSIS_LIMIT,
    GEMINI_API_BASE_URL: process.env.GEMINI_API_BASE_URL,
  };
}

// --- Util -------------------------------------------------------------------

function sendJson(res, data, status = 200) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

/** Pesan error sopan (Bahasa Indonesia) — TIDAK PERNAH error mentah. */
function sendError(res, code, message, status, detail) {
  const body = { error: code, message };
  if (detail) body.detail = detail;
  sendJson(res, body, status);
}

function sendOptions(res) {
  res.writeHead(204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  });
  res.end();
}

const ERR_BAD_REQUEST = (res, message) =>
  sendError(res, 'bad_request', message, 400);
const ERR_TOO_LARGE = (res) =>
  sendError(
    res,
    'too_large',
    'Data yang dikirim terlalu besar — coba foto yang lebih kecil.',
    413
  );
const ERR_LIMIT = (res) =>
  sendError(
    res,
    'daily_limit',
    'Batas pemakaian AI hari ini sudah habis — coba lagi besok.',
    429
  );
const ERR_NOT_CONFIGURED = (res) =>
  sendError(
    res,
    'not_configured',
    'Fitur AI belum diaktifkan — proxy AI masih disiapkan. Coba lagi nanti.',
    503
  );
const ERR_AI_FAILED = (res, detail) =>
  sendError(res, 'ai_failed', 'AI gagal menjawab. Coba lagi sebentar lagi.', 502, detail);
const ERR_TIMEOUT = (res, detail) =>
  sendError(
    res,
    'ai_timeout',
    'AI terlalu lama menjawab. Coba lagi sebentar lagi.',
    504,
    detail
  );

/** Ambil JSON dari teks jawaban model — tahan terhadap pagar
 *  ```json ... ``` bila model tetap menulisnya. */
function extractJson(text) {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Cari objek/array JSON pertama di dalam teks.
    const startObj = trimmed.indexOf('{');
    const startArr = trimmed.indexOf('[');
    let start = -1;
    if (startObj >= 0 && (startArr < 0 || startObj < startArr)) start = startObj;
    else if (startArr >= 0) start = startArr;
    if (start < 0) return null;
    const endObj = trimmed.lastIndexOf('}');
    const endArr = trimmed.lastIndexOf(']');
    const end = Math.max(endObj, endArr);
    if (end <= start) return null;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim()
    : null;
}

function asStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => typeof v === 'string');
}

/** Urai data URL gambar ("data:image/jpeg;base64,...") menjadi
 *  { mimeType, data }. null = bukan gambar yang diizinkan. */
function parseImageDataUrl(value) {
  if (typeof value !== 'string') return null;
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(
    value.trim()
  );
  if (!match || !match[1] || !match[2]) return null;
  if (!ALLOWED_IMAGE_MIME.has(match[1].toLowerCase())) return null;
  return { mimeType: match[1].toLowerCase(), data: match[2] };
}

/** Tanggal hari ini (UTC) untuk kunci batas harian. */
function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

// --- Batas pemakaian --------------------------------------------------------
// Penghitung disimpan di MEMORI instance function ini (angka saja).
// BEDA DENGAN VERSI WORKERS (KV): tiap instance Vercel punya penghitung
// sendiri, dan semuanya hilang saat instance cold start / diganti.
// Balapan dua panggilan bersamaan bisa meleset 1–2 hitungan — dapat
// diterima untuk batas wajar ini. Kunci sudah berisi tanggal (UTC),
// jadi penghitung hari lama tidak dipakai lagi keesokan harinya
// (hanya menumpuk di memori sampai instance mati).

const memoryCounters = new Map();

function limitValue(env, name, fallback) {
  const raw =
    name === 'image'
      ? env.DAILY_IMAGE_LIMIT
      : name === 'analysis'
        ? env.DAILY_ANALYSIS_LIMIT
        : name === 'global-image'
          ? env.GLOBAL_DAILY_IMAGE_LIMIT
          : env.GLOBAL_DAILY_ANALYSIS_LIMIT;
  const parsed = raw === undefined ? NaN : Number(raw);
  if (name === 'image') return Number.isFinite(parsed) ? parsed : fallback;
  if (name === 'analysis') return Number.isFinite(parsed) ? parsed : fallback;
  if (name === 'global-image')
    return Number.isFinite(parsed)
      ? parsed
      : DEFAULT_GLOBAL_DAILY_IMAGE_LIMIT;
  return Number.isFinite(parsed)
    ? parsed
    : DEFAULT_GLOBAL_DAILY_ANALYSIS_LIMIT;
}

async function counterGet(key) {
  return memoryCounters.get(key) ?? 0;
}

async function counterIncr(key) {
  const next = (await counterGet(key)) + 1;
  memoryCounters.set(key, next);
}

function getHeader(req, name) {
  if (!req.headers) return undefined;
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return typeof value === 'string' ? value : undefined;
}

/** Identitas pemakaian: storeId (endpoint baru) atau alamat IP
 *  (endpoint lama — lihat catatan di atas file).
 *  TODO: ganti dengan Firebase ID Token terverifikasi bila aplikasi
 *  sudah mengirimnya. */
function resolveIdentity(body, req) {
  const storeId = asNonEmptyString(body.storeId);
  if (storeId) {
    // Hanya huruf/angka/-/_ , maks 64 karakter — sisanya dibuang.
    const clean = storeId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (clean.length > 0) return `store:${clean}`;
  }
  const ip =
    getHeader(req, 'CF-Connecting-IP') ??
    getHeader(req, 'X-Forwarded-For')?.split(',')[0]?.trim() ??
    'unknown';
  return `ip:${ip}`;
}

/** True bila panggilan ini masih dalam batas (dan hitungannya
 *  ditambah). False = batas habis. */
async function checkAndCountLimit(env, bucket, identity) {
  const day = todayKey();
  const limit =
    bucket === 'image'
      ? limitValue(env, 'image', DEFAULT_DAILY_IMAGE_LIMIT)
      : limitValue(env, 'analysis', DEFAULT_DAILY_ANALYSIS_LIMIT);
  const globalLimit =
    bucket === 'image'
      ? limitValue(env, 'global-image', DEFAULT_GLOBAL_DAILY_IMAGE_LIMIT)
      : limitValue(env, 'global-analysis', DEFAULT_GLOBAL_DAILY_ANALYSIS_LIMIT);
  const ownKey = `kasirinaja:limit:${bucket}:${day}:${identity}`;
  const globalKey = `kasirinaja:limit:${bucket}:${day}:global`;
  const [own, global] = await Promise.all([
    counterGet(ownKey),
    counterGet(globalKey),
  ]);
  if (own >= limit || global >= globalLimit) return false;
  await Promise.all([counterIncr(ownKey), counterIncr(globalKey)]);
  return true;
}

// --- Panggilan ke Gemini ----------------------------------------------------

class GeminiTimeoutError extends Error {}
class GeminiApiError extends Error {}

async function callGemini(env, opts) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new GeminiApiError('not_configured');
  }
  const model = opts.kind === 'image' ? IMAGE_MODEL : TEXT_MODEL;
  const base = (env.GEMINI_API_BASE_URL ?? GEMINI_API_BASE_URL_DEFAULT).replace(
    /\/$/,
    ''
  );
  const url = `${base}/v1beta/models/${model}:generateContent`;

  const parts = [{ text: opts.prompt }];
  for (const photo of opts.photos ?? []) {
    parts.push({
      inlineData: { mimeType: photo.mimeType, data: photo.data },
    });
  }

  const body = {
    contents: [{ parts }],
    generationConfig: {
      temperature: opts.temperature ?? 0.2,
      ...(opts.kind === 'text'
        ? { responseMimeType: 'application/json' }
        : { responseModalities: ['TEXT', 'IMAGE'] }),
    },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Kunci lewat header (bukan query) supaya tidak terekam di log URL.
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new GeminiTimeoutError('Gemini terlalu lama menjawab.');
    }
    throw new GeminiApiError('Gemini tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    // Jangan teruskan isi error Gemini mentah ke aplikasi.
    throw new GeminiApiError(`Gemini menjawab HTTP ${res.status}.`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new GeminiApiError('Jawaban Gemini tidak berbentuk JSON.');
  }
  if (!isRecord(payload)) throw new GeminiApiError('Jawaban Gemini kosong.');
  const candidates = payload.candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new GeminiApiError('Gemini tidak memberi jawaban.');
  }
  const first = candidates[0];
  const content = first.content;
  const partsOut = content?.parts;
  if (!Array.isArray(partsOut) || partsOut.length === 0) {
    throw new GeminiApiError('Gemini tidak memberi jawaban.');
  }
  // Kembalikan semua parts — pemanggil memilih teks / gambar.
  return partsOut;
}

function geminiTextPart(parts) {
  if (!Array.isArray(parts)) return null;
  for (const part of parts) {
    if (
      isRecord(part) &&
      typeof part.text === 'string' &&
      part.text.trim().length > 0
    ) {
      return part.text;
    }
  }
  return null;
}

// --- Panggilan ke Cloudflare Workers AI (gambar + teks, GRATIS) ------------
// Dipakai untuk gambar (product-complete + product-photo-cleanup) dan
// — sejak 30 Nov 2026 — SEMUA teks (callCloudflareText di bawah).
// Workers AI dipanggil lewat REST API publik
// (bukan binding Worker), jadi proxy Vercel ini hanya perlu Account ID +
// API Token sebagai env. Respons: JSON {success, result:{image:"<base64
// JPEG>"}}. Batas gratis: 10.000 neuron/hari (reset 00:00 UTC) —
// FLUX schnell ~57–173 gambar/hari. Token butuh izin Workers AI Read +
// Workers AI Edit (buat di dash.cloudflare.com → My Profile → API Tokens).

class CloudflareTimeoutError extends Error {}
class CloudflareApiError extends Error {}

/** Gambar via Cloudflare Workers AI.
 *  opts.mode: 'text2img' (FLUX, dari prompt) atau 'img2img' (SD 1.5,
 *  ubah foto yang ada). opts.photo = {mimeType, data(base64)} untuk img2img.
 *  Mengembalikan {mimeType:'image/jpeg', data:'<base64>'} atau throw. */
async function callCloudflareImage(env, opts) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (
    !accountId ||
    accountId.trim().length === 0 ||
    !token ||
    token.trim().length === 0
  ) {
    throw new CloudflareApiError('not_configured');
  }
  const isImg2img = opts.mode === 'img2img';
  const model = isImg2img ? CF_IMG2IMG_MODEL : CF_TEXT2IMG_MODEL;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId.trim()}/ai/run/${model}`;
  const body = isImg2img
    ? {
        prompt: opts.prompt,
        negative_prompt:
          'teks, tulisan, logo, watermark, orang, tangan, buram, gelap',
        image_b64: opts.photo.data,
        // 0.55 = produk tetap mirip aslinya, latar boleh berubah.
        strength: 0.55,
        guidance: 7.5,
        num_steps: 20,
      }
    : { prompt: opts.prompt, steps: 4 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token.trim()}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new CloudflareTimeoutError('Cloudflare terlalu lama menjawab.');
    }
    throw new CloudflareApiError('Cloudflare tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new CloudflareApiError(`Cloudflare menjawab HTTP ${res.status}.`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new CloudflareApiError('Jawaban Cloudflare tidak berbentuk JSON.');
  }
  if (!isRecord(payload) || payload.success === false) {
    const firstErr =
      Array.isArray(payload?.errors) && payload.errors.length > 0
        ? payload.errors[0]
        : null;
    const msg =
      isRecord(firstErr) && typeof firstErr.message === 'string'
        ? firstErr.message
        : 'Cloudflare menolak pembuatan gambar.';
    throw new CloudflareApiError(msg);
  }
  const image = payload.result && payload.result.image;
  if (typeof image !== 'string' || image.length === 0) {
    throw new CloudflareApiError('Cloudflare tidak memberi gambar.');
  }
  return { mimeType: 'image/jpeg', data: image };
}

/** Edit foto via FLUX-2 (multipart/form-data). Model SD 1.5 img2img
 *  (JSON) sudah tidak bisa dipakai — Cloudflare menolaknya (HTTP 403,
 *  model dibatasi). FLUX-2-klein menerima gambar referensi lewat
 *  `input_image_0` (biner) + prompt. Respons JSON {result:{image}}.
 *  Mengembalikan {mimeType:'image/jpeg', data:'<base64>'} atau throw. */
async function callCloudflareFlux2Edit(env, opts) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (
    !accountId ||
    accountId.trim().length === 0 ||
    !token ||
    token.trim().length === 0
  ) {
    throw new CloudflareApiError('not_configured');
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId.trim()}/ai/run/${CF_IMG2IMG_MODEL}`;
  const form = new FormData();
  form.append('prompt', opts.prompt);
  const bytes = Buffer.from(opts.photo.data, 'base64');
  form.append(
    'input_image_0',
    new Blob([bytes], { type: opts.photo.mimeType || 'image/jpeg' }),
    'input.jpg',
  );
  form.append('guidance', '7.5');
  form.append('width', '1024');
  form.append('height', '1024');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.trim()}` },
      body: form,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new CloudflareTimeoutError('Cloudflare terlalu lama menjawab.');
    }
    throw new CloudflareApiError('Cloudflare tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new CloudflareApiError(`Cloudflare menjawab HTTP ${res.status}.`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new CloudflareApiError('Jawaban Cloudflare tidak berbentuk JSON.');
  }
  if (!isRecord(payload) || payload.success === false) {
    const firstErr =
      Array.isArray(payload?.errors) && payload.errors.length > 0
        ? payload.errors[0]
        : null;
    const msg =
      isRecord(firstErr) && typeof firstErr.message === 'string'
        ? firstErr.message
        : 'Cloudflare menolak pembuatan gambar.';
    throw new CloudflareApiError(msg);
  }
  const image = payload.result && payload.result.image;
  if (typeof image !== 'string' || image.length === 0) {
    throw new CloudflareApiError('Cloudflare tidak memberi gambar.');
  }
  return { mimeType: 'image/jpeg', data: image };
}

// --- Panggilan teks ke Cloudflare Workers AI (GRATIS) ----------------------
// Dipakai SEMUA endpoint teks (dulu Gemini — kuota gratisnya habis).
// Teks biasa: Gemma 4 26B; baca foto: Gemma 4 26B (Vision).
// Dipanggil lewat REST API publik (sama seperti gambar): POST
// /accounts/{id}/ai/run/{model} dengan Bearer token.
// Respons: JSON {success, result:{response:"..."}} (model lama) ATAU
// {success, result:{choices:[{message:{content:"..."}}]}} gaya OpenAI
// (Gemma 4 dan model baru lain) — keduanya dibaca (lihat di bawah).
// max_tokens 4096: default Cloudflare hanya 256 token — terlalu pendek
// untuk JSON analisis / impor menu. Mengembalikan string jawaban mentah;
// pemanggil mengurai JSON-nya sendiri (extractJson).
async function callCloudflareText(env, opts) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  if (
    !accountId ||
    accountId.trim().length === 0 ||
    !token ||
    token.trim().length === 0
  ) {
    throw new CloudflareApiError('not_configured');
  }
  const hasPhotos = Array.isArray(opts.photos) && opts.photos.length > 0;
  const model = hasPhotos ? CF_VISION_MODEL : CF_TEXT_MODEL;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId.trim()}/ai/run/${model}`;
  let messages;
  if (hasPhotos) {
    const content = [{ type: 'text', text: opts.prompt }];
    for (const photo of opts.photos) {
      content.push({
        type: 'image_url',
        image_url: { url: `data:${photo.mimeType};base64,${photo.data}` },
      });
    }
    messages = [{ role: 'user', content }];
  } else {
    messages = [{ role: 'user', content: opts.prompt }];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token.trim()}`,
      },
      body: JSON.stringify({
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: 4096,
        // Gemma 4 adalah model reasoning: tanpa ini, "thinking" memakan
        // seluruh budget token sehingga content kembali kosong
        // (finish_reason = length). Hanya dikirim untuk model Gemma.
        ...(model.includes('gemma')
          ? { chat_template_kwargs: { enable_thinking: false } }
          : {}),
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new CloudflareTimeoutError('Cloudflare terlalu lama menjawab.');
    }
    throw new CloudflareApiError('Cloudflare tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new CloudflareApiError(`Cloudflare menjawab HTTP ${res.status}.`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new CloudflareApiError('Jawaban Cloudflare tidak berbentuk JSON.');
  }
  if (!isRecord(payload) || payload.success === false) {
    const firstErr =
      Array.isArray(payload?.errors) && payload.errors.length > 0
        ? payload.errors[0]
        : null;
    const msg =
      isRecord(firstErr) && typeof firstErr.message === 'string'
        ? firstErr.message
        : 'Cloudflare menolak permintaan teks.';
    throw new CloudflareApiError(msg);
  }
  const result = payload.result;
  // Bentuk jawaban berbeda per model:
  // - Llama/GLM lama: result.response (string).
  // - Gemma 4 (dan model baru lain): gaya OpenAI,
  //   result.choices[0].message.content (string).
  // Ambil yang pertama berisi teks non-kosong.
  let response = null;
  if (typeof result === 'string') {
    response = result;
  } else if (isRecord(result)) {
    if (typeof result.response === 'string') response = result.response;
    if (
      (!response || response.trim().length === 0) &&
      Array.isArray(result.choices) &&
      result.choices.length > 0
    ) {
      const firstChoice = result.choices[0];
      const content =
        isRecord(firstChoice) &&
        isRecord(firstChoice.message) &&
        typeof firstChoice.message.content === 'string'
          ? firstChoice.message.content
          : null;
      if (content) response = content;
    }
  }
  if (!response || response.trim().length === 0) {
    throw new CloudflareApiError(
      `Cloudflare tidak memberi jawaban teks (model ${model}).`,
    );
  }
  return response;
}

/** Error rantai teks: semua provider gagal. Membawa ringkasan
 *  percobaan tiap provider di `detail` (aman untuk dikirim ke klien)
 *  dan `timedOut` (true bila kegagalan terakhir adalah timeout —
 *  pemanggil membalas 504, bila bukan timeout membalas 502).
 *  Cerminan VisionChainError untuk rantai teks (round 8). */
class TextChainError extends Error {
  constructor(detail, timedOut) {
    super('text chain failed');
    this.name = 'TextChainError';
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

/** Anggaran waktu teks (round 8): NVIDIA 10 dtk + Cloudflare 10 dtk
 *  + Gemini sisa (min 5 dtk) = maks 25 dtk untuk endpoint teks biasa
 *  (timeoutMs handler 25 dtk); untuk impor pesanan (60 dtk) Gemini
 *  dapat sisa lebih besar, tapi total rantai DIBATASI 55 dtk supaya
 *  tetap di bawah batas 60 dtk Vercel. NVIDIA dapat jatah pertama
 *  karena dialah jalur utama sekarang; Cloudflare 10 dtk cukup untuk
 *  teks Gemma 4 (biasanya 2–10 dtk); Gemini hanya penyelamat terakhir
 *  (kuotanya sudah habis, biasanya langsung 429). */
const NVIDIA_TEXT_TIMEOUT_MS = 10_000;
const CF_TEXT_FALLBACK_TIMEOUT_MS = 10_000;
const GEMINI_TEXT_MIN_TIMEOUT_MS = 5_000;
const TEXT_CHAIN_MAX_TOTAL_MS = 55_000;

/** Satu panggilan teks ke NVIDIA NIM dengan SATU model. Mengembalikan
 *  string jawaban mentah. Mendukung foto (impor pesanan online bisa
 *  mengirim screenshot) — Scout multimodal, jadi foto diteruskan
 *  seperti di jalur visi. */
async function callNvidiaTextOnce(env, opts, model, timeoutMs) {
  const hasPhotos = Array.isArray(opts.photos) && opts.photos.length > 0;
  let messages;
  if (hasPhotos) {
    const content = [{ type: 'text', text: opts.prompt }];
    for (const photo of opts.photos) {
      content.push({
        type: 'image_url',
        image_url: { url: `data:${photo.mimeType};base64,${photo.data}` },
      });
    }
    messages = [{ role: 'user', content }];
  } else {
    messages = [{ role: 'user', content: opts.prompt }];
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${NVIDIA_API_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.NVIDIA_API_KEY.trim()}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: opts.temperature ?? 0.2,
        max_tokens: 4096,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new NvidiaTimeoutError('NVIDIA terlalu lama menjawab.');
    }
    throw new NvidiaApiError('NVIDIA tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new NvidiaApiError(`NVIDIA menjawab HTTP ${res.status}.`, res.status);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new NvidiaApiError('Jawaban NVIDIA tidak berbentuk JSON.');
  }
  const contentOut =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    payload.choices.length > 0 &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message) &&
    typeof payload.choices[0].message.content === 'string'
      ? payload.choices[0].message.content
      : null;
  if (!contentOut || contentOut.trim().length === 0) {
    throw new NvidiaApiError('NVIDIA tidak memberi jawaban teks.');
  }
  return contentOut;
}

/** Satu panggilan teks ke NVIDIA NIM. Mencoba model utama dulu; bila
 *  model itu menjawab 400/404/410 (model tidak tersedia / pensiun),
 *  coba sekali model cadangan dengan sisa jatah waktu. Kegagalan lain
 *  (429 limit, 500, timeout, jawaban kosong) langsung dilempar ke
 *  rantai — bukan coba model cadangan, karena limit/error itu berlaku
 *  di tingkat akun, bukan model. Cerminan callNvidiaVision untuk teks. */
async function callNvidiaText(env, opts) {
  const apiKey = env.NVIDIA_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new NvidiaApiError('not_configured');
  }
  const models = [NVIDIA_TEXT_MODEL, NVIDIA_TEXT_MODEL_FALLBACK].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );
  const startedAt = Date.now();
  let lastErr = null;
  for (let i = 0; i < models.length; i++) {
    const elapsedMs = Date.now() - startedAt;
    const remainingMs = opts.timeoutMs - elapsedMs;
    // Model cadangan hanya dicoba bila masih ada jatah waktu yang layak.
    if (i > 0 && remainingMs < 5_000) break;
    try {
      return await callNvidiaTextOnce(
        env,
        opts,
        models[i],
        i === 0 ? opts.timeoutMs : remainingMs
      );
    } catch (err) {
      lastErr = err;
      const status = err instanceof NvidiaApiError ? err.status : null;
      const isLast = i === models.length - 1;
      if (
        !isLast &&
        (status === 400 || status === 404 || status === 410)
      ) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? new NvidiaApiError('NVIDIA tidak memberi jawaban.');
}

/** Teks AI (round 8, 1 Des 2026): NVIDIA NIM dulu (Llama 4 Scout),
 *  lalu Cloudflare Gemma 4, lalu Gemini sebagai penyelamat terakhir.
 *  Gagal apa pun di satu jalur (termasuk 401/429/500/timeout/jawaban
 *  kosong) BUKAN terminal → coba jalur berikutnya, bukan error ke
 *  aplikasi. Tanpa key NVIDIA, langsung Cloudflare seperti dulu.
 *  Setiap percobaan dicatat; bila semua jalur gagal, catatan itu
 *  dilempar sebagai TextChainError supaya respons error membawa
 *  field `detail` (contoh: "nvidia: 401; cloudflare: timeout 10s;
 *  gemini: skipped (no key)"). */
async function callTextModel(env, opts) {
  const budgetMs = opts.timeoutMs || 25_000;
  const attempts = [];
  let lastTimedOut = false;
  const isTimeoutError = (err) =>
    err instanceof NvidiaTimeoutError ||
    err instanceof CloudflareTimeoutError ||
    err instanceof GeminiTimeoutError;

  // 1. NVIDIA NIM (primary).
  const nvidiaBudgetMs = Math.min(NVIDIA_TEXT_TIMEOUT_MS, budgetMs);
  const nvidiaKey = env.NVIDIA_API_KEY;
  if (nvidiaKey && nvidiaKey.trim().length > 0 && nvidiaBudgetMs > 0) {
    try {
      return await callNvidiaText(env, {
        ...opts,
        timeoutMs: nvidiaBudgetMs,
      });
    } catch (err) {
      attempts.push(
        `nvidia: ${describeVisionError(err, nvidiaBudgetMs)}`
      );
      lastTimedOut = isTimeoutError(err);
    }
  } else {
    attempts.push('nvidia: skipped (no key)');
  }

  // 2. Cloudflare Gemma 4 (fallback).
  const cfBudgetMs = Math.min(
    CF_TEXT_FALLBACK_TIMEOUT_MS,
    Math.max(0, budgetMs - nvidiaBudgetMs)
  );
  if (cfBudgetMs >= GEMINI_TEXT_MIN_TIMEOUT_MS) {
    try {
      return await callCloudflareText(env, {
        ...opts,
        timeoutMs: cfBudgetMs,
      });
    } catch (err) {
      attempts.push(
        `cloudflare: ${describeVisionError(err, cfBudgetMs)}`
      );
      lastTimedOut = isTimeoutError(err);
    }
  } else {
    attempts.push('cloudflare: skipped (no budget)');
  }

  // 3. Gemini (penyelamat terakhir).
  const geminiBudgetMs = Math.min(
    budgetMs - nvidiaBudgetMs - cfBudgetMs,
    TEXT_CHAIN_MAX_TOTAL_MS - nvidiaBudgetMs - cfBudgetMs
  );
  const geminiKey = env.GEMINI_API_KEY;
  if (
    geminiKey &&
    geminiKey.trim().length > 0 &&
    geminiBudgetMs >= GEMINI_TEXT_MIN_TIMEOUT_MS
  ) {
    try {
      const parts = await callGemini(env, {
        kind: 'text',
        timeoutMs: geminiBudgetMs,
        prompt: opts.prompt,
        photos: opts.photos,
      });
      const text = geminiTextPart(parts);
      if (text) return text;
      attempts.push('gemini: empty');
      lastTimedOut = false;
    } catch (err) {
      attempts.push(
        `gemini: ${describeVisionError(err, geminiBudgetMs)}`
      );
      lastTimedOut = isTimeoutError(err);
    }
  } else if (!geminiKey || geminiKey.trim().length === 0) {
    attempts.push('gemini: skipped (no key)');
  } else {
    attempts.push('gemini: skipped (no budget)');
  }

  throw new TextChainError(attempts.join('; '), lastTimedOut);
}

// --- Panggilan visi ke Groq (GRATIS, tercepat) -----------------------------
// Sejak 30 Nov 2026 ~15:51 (perintah Purna — pakai yang terbaik dari
// daftar free API yang dia share): impor menu + baca struk lewat Groq
// DULUAN bila GROQ_API_KEY dipasang. Groq (meta-llama/llama-4-scout)
// inference-nya jauh lebih cepat dari Gemma 4 di Cloudflare; free tier
// tanpa kartu (~1.000 request/hari, ~200K token/hari per model — cek
// Limits di console Groq). API OpenAI-compatible:
// POST {base}/chat/completions, jawaban di choices[0].message.content.
// Bila Groq gagal (non-200 / jawaban kosong / timeout) ATAU key belum
// dipasang, jatuh ke Cloudflare Gemma 4 seperti sebelumnya — perilaku
// lama tidak berubah.

class GroqTimeoutError extends Error {}
class GroqApiError extends Error {}

/** Satu panggilan visi ke Groq. Mengembalikan string jawaban mentah. */
async function callGroqVision(env, opts) {
  const apiKey = env.GROQ_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new GroqApiError('not_configured');
  }
  const content = [{ type: 'text', text: opts.prompt }];
  for (const photo of opts.photos ?? []) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${photo.mimeType};base64,${photo.data}` },
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let res;
  try {
    res = await fetch(`${GROQ_API_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: GROQ_VISION_MODEL,
        messages: [{ role: 'user', content }],
        temperature: opts.temperature ?? 0.2,
        max_tokens: 4096,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new GroqTimeoutError('Groq terlalu lama menjawab.');
    }
    throw new GroqApiError('Groq tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new GroqApiError(`Groq menjawab HTTP ${res.status}.`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new GroqApiError('Jawaban Groq tidak berbentuk JSON.');
  }
  const contentOut =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    payload.choices.length > 0 &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message) &&
    typeof payload.choices[0].message.content === 'string'
      ? payload.choices[0].message.content
      : null;
  if (!contentOut || contentOut.trim().length === 0) {
    throw new GroqApiError('Groq tidak memberi jawaban teks.');
  }
  return contentOut;
}

// --- Panggilan visi ke NVIDIA NIM (GRATIS, prototyping) -------------------
// Sejak 30 Nov 2026 ~23:00 (perintah Purna — pakai yang terbaik dari
// daftar free API yang dia share; Groq DITOLAK pendaftarannya dan
// SambaNova DIPASTIKAN berbayar, jadi NVIDIA jadi jalur aktif): impor
// menu + baca struk lewat NVIDIA NIM bila NVIDIA_API_KEY dipasang
// (setelah Groq, sebelum Cloudflare). Key "KasirInAja" dibuat
// 30 Nov 2026, berlaku sampai 30 Nov 2027, dipasang di Vercel
// (Production + Preview). API OpenAI-compatible:
// POST {base}/chat/completions, jawaban di choices[0].message.content.
// Model utama Llama 4 Scout; bila model itu menjawab 400/404/410
// (model tidak tersedia / pensiun di katalog NVIDIA), otomatis coba
// sekali model cadangan Nemotron 3.5 Super VL dengan sisa jatah
// waktu. Bila NVIDIA gagal (non-200 lain / jawaban kosong / timeout)
// ATAU key belum dipasang, jatuh ke Cloudflare Gemma 4 seperti
// sebelumnya.

class NvidiaTimeoutError extends Error {}
class NvidiaApiError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'NvidiaApiError';
    // Status HTTP jawaban NVIDIA (null bila bukan error HTTP) — dipakai
    // callNvidiaVision untuk memutuskan coba model cadangan atau tidak.
    this.status = status;
  }
}

/** Satu panggilan visi ke NVIDIA NIM dengan SATU model. Mengembalikan
 *  string jawaban mentah. */
async function callNvidiaVisionOnce(env, opts, model, timeoutMs) {
  const content = [{ type: 'text', text: opts.prompt }];
  for (const photo of opts.photos ?? []) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${photo.mimeType};base64,${photo.data}` },
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${NVIDIA_API_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.NVIDIA_API_KEY.trim()}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }],
        temperature: opts.temperature ?? 0.2,
        max_tokens: 4096,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new NvidiaTimeoutError('NVIDIA terlalu lama menjawab.');
    }
    throw new NvidiaApiError('NVIDIA tidak dapat dihubungi.');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new NvidiaApiError(`NVIDIA menjawab HTTP ${res.status}.`, res.status);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new NvidiaApiError('Jawaban NVIDIA tidak berbentuk JSON.');
  }
  const contentOut =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    payload.choices.length > 0 &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message) &&
    typeof payload.choices[0].message.content === 'string'
      ? payload.choices[0].message.content
      : null;
  if (!contentOut || contentOut.trim().length === 0) {
    throw new NvidiaApiError('NVIDIA tidak memberi jawaban teks.');
  }
  return contentOut;
}

/** Satu panggilan visi ke NVIDIA NIM. Mencoba model utama dulu; bila
 *  model itu menjawab 400/404/410 (model tidak tersedia / pensiun),
 *  coba sekali model cadangan dengan sisa jatah waktu. Kegagalan lain
 *  (429 limit, 500, timeout, jawaban kosong) langsung dilempar ke
 *  rantai — bukan coba model cadangan, karena limit/error itu berlaku
 *  di tingkat akun, bukan model. */
async function callNvidiaVision(env, opts) {
  const apiKey = env.NVIDIA_API_KEY;
  if (!apiKey || apiKey.trim().length === 0) {
    throw new NvidiaApiError('not_configured');
  }
  const models = [NVIDIA_VISION_MODEL, NVIDIA_VISION_MODEL_FALLBACK].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );
  const startedAt = Date.now();
  let lastErr = null;
  for (let i = 0; i < models.length; i++) {
    const elapsedMs = Date.now() - startedAt;
    const remainingMs = opts.timeoutMs - elapsedMs;
    // Model cadangan hanya dicoba bila masih ada jatah waktu yang layak.
    if (i > 0 && remainingMs < 10_000) break;
    try {
      return await callNvidiaVisionOnce(
        env,
        opts,
        models[i],
        i === 0 ? opts.timeoutMs : remainingMs
      );
    } catch (err) {
      lastErr = err;
      const status = err instanceof NvidiaApiError ? err.status : null;
      const isLast = i === models.length - 1;
      if (
        !isLast &&
        (status === 400 || status === 404 || status === 410)
      ) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr ?? new NvidiaApiError('NVIDIA tidak memberi jawaban.');
}

/** Anggaran waktu visi: Groq 10 dtk + NVIDIA 30 dtk + Cloudflare
 *  10 dtk = maks 50 dtk, di bawah batas 60 dtk Vercel, supaya kegagalan
 *  menghasilkan JSON 504 yang sopan (ai_timeout), bukan
 *  FUNCTION_INVOCATION_TIMEOUT dari platform. NVIDIA dapat jatah
 *  terbesar karena dialah jalur aktif saat ini (Groq tanpa key, dan
 *  jawaban menu yang panjang butuh waktu) — di dalam jatah itu, bila
 *  model utama menjawab 400/404/410, model cadangan dicoba dengan
 *  sisa jatah yang sama. Cloudflare hanya 10 dtk karena untuk
 *  impor menu ia praktis tidak pernah selesai (selalu timeout);
 *  untuk baca struk yang pendek 10 dtk sudah cukup. */
const GROQ_VISION_TIMEOUT_MS = 10_000;
const NVIDIA_VISION_TIMEOUT_MS = 30_000;
const CF_VISION_FALLBACK_TIMEOUT_MS = 10_000;

/** Error rantai visi: semua provider gagal. Membawa ringkasan
 *  percobaan tiap provider di `detail` (aman untuk dikirim ke klien)
 *  dan `timedOut` (true bila kegagalan terakhir adalah timeout —
 *  pemanggil membalas 504, bila bukan timeout membalas 502). */
class VisionChainError extends Error {
  constructor(detail, timedOut) {
    super('vision chain failed');
    this.name = 'VisionChainError';
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

/** Ubah error dari satu provider menjadi catatan pendek yang aman
 *  untuk field `detail` — hanya nama provider, status HTTP / jenis
 *  error, dan jatah waktu. TIDAK PERNAH berisi nilai key, header
 *  Authorization, atau isi respons provider. Pesan error yang tidak
 *  dikenal dipotong maks 60 karakter dan dibersihkan dari baris baru
 *  / tanda kutip. `budgetMs` = jatah waktu provider itu (dipakai
 *  untuk catatan timeout, mis. "timeout 15s"). Dipakai rantai visi
 *  DAN rantai teks (round 8) — namanya historis dari round 6. */
function describeVisionError(err, budgetMs) {
  if (
    err instanceof GroqTimeoutError ||
    err instanceof NvidiaTimeoutError ||
    err instanceof CloudflareTimeoutError ||
    err instanceof GeminiTimeoutError
  ) {
    return `timeout ${Math.round(budgetMs / 1000)}s`;
  }
  const msg = err instanceof Error ? err.message : '';
  const http = /HTTP (\d{3})/.exec(msg);
  if (http) return http[1];
  if (msg === 'not_configured') return 'no key';
  if (/tidak dapat dihubungi/.test(msg)) return 'unreachable';
  if (/tidak berbentuk JSON/.test(msg)) return 'bad json';
  if (/tidak memberi jawaban/.test(msg)) return 'empty';
  const clean = msg.replace(/[\r\n"'`\\]+/g, ' ').trim().slice(0, 60);
  return clean.length > 0 ? clean : 'error';
}

/** Visi: Groq dulu (bila key ada) → NVIDIA NIM (bila key ada) →
 *  Cloudflare Gemma 4 (jalur lama). Gagal apa pun di satu jalur
 *  (termasuk 401/400/429 limit harian dan 413 foto terlalu besar)
 *  BUKAN terminal → coba jalur berikutnya, bukan error ke aplikasi.
 *  Tanpa key sama sekali, langsung Cloudflare. Setiap percobaan
 *  dicatat (nama provider + hasil pendek); bila semua jalur gagal,
 *  catatan itu dilempar sebagai VisionChainError supaya respons
 *  error ke aplikasi membawa field `detail` yang bisa didiagnosis
 *  (contoh: "groq: skipped (no key); nvidia: 401; cloudflare:
 *  timeout 10s"). */
async function callVisionModel(env, opts) {
  const attempts = [];
  const groqKey = env.GROQ_API_KEY;
  if (groqKey && groqKey.trim().length > 0) {
    try {
      return await callGroqVision(env, {
        ...opts,
        timeoutMs: GROQ_VISION_TIMEOUT_MS,
      });
    } catch (err) {
      attempts.push(
        `groq: ${describeVisionError(err, GROQ_VISION_TIMEOUT_MS)}`
      );
    }
  } else {
    attempts.push('groq: skipped (no key)');
  }
  const nvidiaKey = env.NVIDIA_API_KEY;
  if (nvidiaKey && nvidiaKey.trim().length > 0) {
    try {
      return await callNvidiaVision(env, {
        ...opts,
        timeoutMs: NVIDIA_VISION_TIMEOUT_MS,
      });
    } catch (err) {
      attempts.push(
        `nvidia: ${describeVisionError(err, NVIDIA_VISION_TIMEOUT_MS)}`
      );
    }
  } else {
    attempts.push('nvidia: skipped (no key)');
  }
  try {
    return await callCloudflareText(env, {
      ...opts,
      timeoutMs: CF_VISION_FALLBACK_TIMEOUT_MS,
    });
  } catch (err) {
    attempts.push(
      `cloudflare: ${describeVisionError(err, CF_VISION_FALLBACK_TIMEOUT_MS)}`
    );
    throw new VisionChainError(
      attempts.join('; '),
      err instanceof CloudflareTimeoutError
    );
  }
}

// --- Handler endpoint --------------------------------------------------------

// Lengkapi produk (TEKS SAJA — tanpa gambar).
// Fitur gambar produk DIHAPUS 30 Nov 2026: model gambar tidak punya kuota
// gratis (butuh billing), jadi endpoint ini hanya mengembalikan kategori,
// perkiraan harga, dan deskripsi.
async function handleProductComplete(body, ctx) {
  const name = asNonEmptyString(body.name);
  if (!name) throw new Error('bad_request:name');
  const categories = asStringArray(body.categories);
  const mode = body.mode === 'image-only' ? 'image-only' : 'complete';
  const categoryList =
    categories.length > 0 ? categories.join(', ') : 'Makanan, Minuman, Toping';

  // Dua panggilan paralel: teks (Cloudflare Llama — kategori/harga/deskripsi) +
  // gambar (Cloudflare Workers AI FLUX — gratis). Teks boleh gagal
  // (pakai nilai default), tapi gambar WAJIB ada: aplikasi menolak
  // respons bila imageDataUrl bukan data URL yang valid.
  const textPromise =
    mode === 'complete'
      ? ctx
          .text({
            timeoutMs: 25_000,
            prompt:
              'Kamu asisten kasir warung makan Indonesia. ' +
              `Untuk produk bernama "${name}", jawab HANYA dengan JSON valid ` +
              'tanpa teks lain, bentuk: {"category": "...", "priceEstimate": 0, "description": "..."}. ' +
              `category HARUS salah satu dari: ${categoryList} (pilih yang paling cocok). ` +
              'priceEstimate = perkiraan harga jual wajar dalam rupiah (angka saja, tanpa titik/koma, contoh 15000). ' +
              'description = deskripsi singkat yang menggugah selera, Bahasa Indonesia, maks 200 karakter.',
          })
          .then((text) => {
            const parsed = text ? extractJson(text) : null;
            if (!isRecord(parsed)) return null;
            const category = asNonEmptyString(parsed.category);
            const price =
              typeof parsed.priceEstimate === 'number' &&
              Number.isFinite(parsed.priceEstimate)
                ? Math.round(parsed.priceEstimate)
                : 0;
            const description =
              typeof parsed.description === 'string'
                ? parsed.description.trim().slice(0, 300)
                : '';
            if (!category || price <= 0) return null;
            return { category, priceEstimate: price, description };
          })
      : Promise.resolve(null);

  const imagePromise = ctx
    .cloudflare({
      mode: 'text2img',
      timeoutMs: 50_000,
      prompt:
        `Foto produk makanan/minuman untuk katalog kasir warung: "${name}". ` +
        'Foto studio makanan yang menggugah selera, latar putih polos bersih, ' +
        'pencahayaan terang, satu porsi di piring/mangkuk sederhana, ' +
        'tanpa teks, tanpa tulisan, tanpa logo, tanpa orang.',
    })
    .catch(() => null);

  const [textResult, imageResult] = await Promise.all([
    textPromise,
    imagePromise,
  ]);
  if (!imageResult) {
    throw new CloudflareApiError('Cloudflare tidak memberi gambar.');
  }
  return {
    category: textResult?.category ?? categories[0] ?? 'Makanan',
    priceEstimate: textResult?.priceEstimate ?? 1000,
    description: textResult?.description ?? '',
    imageDataUrl: `data:${imageResult.mimeType};base64,${imageResult.data}`,
  };
}

async function handleSalesAnalysis(body, ctx) {
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu analis penjualan warung makan Indonesia. ' +
      'Dari ringkasan penjualan toko berikut, jawab HANYA dengan JSON valid ' +
      'tanpa teks lain, bentuk: {"summary": "...", "findings": ["..."], "suggestions": ["..."], "stockAlerts": [{"name": "...", "daysLeft": 0}]}. ' +
      'summary = ringkasan 2–3 kalimat Bahasa Indonesia yang ramah. ' +
      'findings = maks 8 temuan penting (produk laris/sepi, jam ramai, tren). ' +
      'suggestions = maks 8 saran tindakan yang konkret dan bisa dilakukan pemilik warung. ' +
      'stockAlerts = produk dari daftar peringatan stok, daysLeft = angka hari sampai habis (0 bila sudah habis). ' +
      'Jangan mengarang angka yang tidak ada di data. ' +
      `DATA: ${JSON.stringify(body).slice(0, 12_000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed)) throw new CloudflareApiError('Jawaban analisis kosong.');
  return {
    summary:
      typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
    findings: asStringArray(parsed.findings).slice(0, 8),
    suggestions: asStringArray(parsed.suggestions).slice(0, 8),
    stockAlerts: Array.isArray(parsed.stockAlerts)
      ? parsed.stockAlerts
          .filter(
            (a) =>
              isRecord(a) && typeof a.name === 'string'
          )
          .map((a) => ({
            name: a.name.trim(),
            daysLeft:
              typeof a.daysLeft === 'number' && Number.isFinite(a.daysLeft)
                ? Math.max(0, Math.round(a.daysLeft))
                : 0,
          }))
          .slice(0, 10)
      : [],
  };
}

async function handleMenuImport(body, ctx) {
  const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
  if (rawPhotos.length === 0 || rawPhotos.length > 3) {
    throw new Error('bad_request:photos');
  }
  const photos = rawPhotos.map((p) => parseImageDataUrl(p));
  if (photos.some((p) => p === null)) {
    throw new Error('bad_request:photos');
  }
  const categories = asStringArray(body.categories);
  const categoryList =
    categories.length > 0 ? categories.join(', ') : 'Makanan, Minuman, Toping';
  const text = await ctx.vision({
    timeoutMs: 100_000,
    photos: photos,
    prompt:
      'Kamu membaca foto menu / daftar harga warung makan Indonesia. ' +
      'Baca SEMUA produk di foto-foto ini. Jawab HANYA dengan JSON valid ' +
      'tanpa teks lain, bentuk: {"items": [{"name": "...", "price": 0, "category": "...", "description": "...", "crop": {"x": 0, "y": 0, "width": 0, "height": 0}, "photoIndex": 0}]}. ' +
      `category HARUS salah satu dari: ${categoryList}. ` +
      'price = harga dalam rupiah (angka saja, tanpa titik/koma; null bila harga tidak terbaca di foto). ' +
      'description = deskripsi singkat Bahasa Indonesia (boleh kosong). ' +
      'crop = kotak foto produk di dalam foto menu sumber, pecahan 0–1 dari lebar/tinggi foto (contoh x 0.1, y 0.2, width 0.3, height 0.25); null bila tidak ada foto produk yang jelas. ' +
      'photoIndex = nomor foto sumber (0 untuk foto pertama, 1 untuk kedua, 2 untuk ketiga). ' +
      'Jangan mengarang produk atau harga yang tidak ada di foto. ' +
      'Maks 50 item — bila lebih, ambil 50 yang paling jelas.',
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
    throw new CloudflareApiError('Jawaban impor menu kosong.');
  }
  const items = parsed.items
    .filter((e) => isRecord(e))
    .map((row) => {
      const name = asNonEmptyString(row.name) ?? '';
      const price =
        typeof row.price === 'number' && Number.isFinite(row.price)
          ? Math.round(row.price)
          : null;
      const category = asNonEmptyString(row.category) ?? 'Makanan';
      const description =
        typeof row.description === 'string'
          ? row.description.trim().slice(0, 300)
          : '';
      let crop = null;
      if (isRecord(row.crop)) {
        const { x, y, width, height } = row.crop;
        if (
          typeof x === 'number' &&
          typeof y === 'number' &&
          typeof width === 'number' &&
          typeof height === 'number'
        ) {
          const cx = Math.min(1, Math.max(0, x));
          const cy = Math.min(1, Math.max(0, y));
          const cw = Math.min(1 - cx, Math.max(0, width));
          const ch = Math.min(1 - cy, Math.max(0, height));
          if (cw >= 0.05 && ch >= 0.05) crop = { x: cx, y: cy, width: cw, height: ch };
        }
      }
      const photoIndex =
        typeof row.photoIndex === 'number' &&
        Number.isInteger(row.photoIndex) &&
        row.photoIndex >= 0
          ? row.photoIndex
          : 0;
      return { name, price, category, description, crop, photoIndex };
    })
    .filter((item) => item.name.length >= 2);
  const dropped = parsed.items.length - items.length;
  const truncated = items.length > MENU_IMPORT_MAX_ITEMS;
  return {
    items: items.slice(0, MENU_IMPORT_MAX_ITEMS),
    dropped: Math.max(0, dropped),
    truncated,
  };
}

// --- R26 — AI Impor Pesanan Online (GoFood / GrabFood / ShopeeFood) --------
async function handleOnlineOrdersImport(body, ctx) {
  const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
  const emailText = asNonEmptyString(body.emailText);
  if (rawPhotos.length === 0 && !emailText) {
    throw new Error('bad_request:photos');
  }
  if (rawPhotos.length > 3) throw new Error('bad_request:photos');
  const photos = rawPhotos.map((p) => parseImageDataUrl(p));
  if (photos.some((p) => p === null)) {
    throw new Error('bad_request:photos');
  }
  const platformHint = asNonEmptyString(body.platform);
  const text = await ctx.text({
    timeoutMs: 60_000,
    photos: photos,
    prompt:
      'Kamu membaca laporan harian pesanan online warung makan Indonesia ' +
      'dari GoFood / GrabFood / ShopeeFood (screenshot aplikasi merchant ' +
      'atau teks email laporan). Baca SEMUA entri harian di sini. ' +
      'Jawab HANYA dengan JSON valid tanpa teks lain, bentuk: ' +
      '{"entries": [{"platform": "GrabFood", "date": "2026-11-29", "orderCount": 0, "gross": 0, "commission": 0, "net": 0, "payoutStatus": "Processing", "payoutDate": null, "note": ""}]}. ' +
      'platform HARUS salah satu dari: GoFood, GrabFood, ShopeeFood. ' +
      (platformHint ? `Platform yang dimaksud: ${platformHint}. ` : '') +
      'date = tanggal laporan format YYYY-MM-DD. ' +
      'orderCount = jumlah pesanan hari itu. ' +
      'gross = total kotor (rupiah, angka saja). ' +
      'commission = total komisi/potongan platform (rupiah, angka saja; 0 bila tidak ada). ' +
      'net = jumlah bersih yang diterima (rupiah, angka saja). ' +
      'payoutStatus = "Pending" bila belum diproses, "Processing" bila sedang diproses, "Cair" bila sudah cair. ' +
      'payoutDate = tanggal pencairan format YYYY-MM-DD atau null bila belum ada. ' +
      'note = catatan singkat (boleh kosong). ' +
      'Satu entri per platform per tanggal — jangan menggandakan. ' +
      'Jangan mengarang angka yang tidak ada di laporan. ' +
      (emailText ? `TEKS EMAIL LAPORAN: ${emailText.slice(0, 12_000)}` : ''),
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new CloudflareApiError('Jawaban impor pesanan kosong.');
  }
  const allowedPlatforms = new Set(['GoFood', 'GrabFood', 'ShopeeFood']);
  const entries = parsed.entries
    .filter((e) => isRecord(e))
    .map((row) => {
      const platform = asNonEmptyString(row.platform) ?? '';
      const date = asNonEmptyString(row.date) ?? '';
      const num = (v) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0;
      const payoutStatus = asNonEmptyString(row.payoutStatus);
      return {
        platform,
        date,
        orderCount: num(row.orderCount),
        gross: num(row.gross),
        commission: num(row.commission),
        net: num(row.net),
        payoutStatus:
          payoutStatus === 'Pending' ||
          payoutStatus === 'Processing' ||
          payoutStatus === 'Cair'
            ? payoutStatus
            : 'Processing',
        payoutDate: asNonEmptyString(row.payoutDate),
        note:
          typeof row.note === 'string' ? row.note.trim().slice(0, 200) : '',
      };
    })
    .filter(
      (e) =>
        allowedPlatforms.has(e.platform) &&
        /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
        e.orderCount > 0
    );
  const dropped = parsed.entries.length - entries.length;
  return { entries, dropped: Math.max(0, dropped) };
}

// --- R27 — sembilan fitur AI di menu AI -------------------------------------
// Semua endpoint di bawah ini memakai bentuk yang sama: request JSON
// sederhana, jawaban JSON sederhana. Detail tiap endpoint ada di
// AI-PROXY-CONTRACT.md (dipakai koordinator build v1.25).

async function handleAssistantChat(body, ctx) {
  const question = asNonEmptyString(body.question);
  if (!question) throw new Error('bad_request:question');
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu Asisten Kasir — asisten warung makan Indonesia yang ramah. ' +
      'Jawab pertanyaan pemilik toko dengan Bahasa Indonesia yang sederhana, ' +
      'HANYA dari data toko di bawah ini. Bila data tidak cukup, katakan ' +
      'terus terang ("datanya belum cukup") — jangan mengarang angka. ' +
      'Jawab HANYA dengan JSON valid tanpa teks lain, bentuk: {"answer": "..."}. ' +
      `PERTANYAAN: ${question.slice(0, 1000)} ` +
      `DATA TOKO: ${JSON.stringify(body.context ?? {}).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  const answer =
    isRecord(parsed) && typeof parsed.answer === 'string'
      ? parsed.answer.trim()
      : '';
  if (!answer) throw new CloudflareApiError('Jawaban asisten kosong.');
  return { answer: answer.slice(0, 4000) };
}

async function handleReceiptExpense(body, ctx) {
  const rawPhotos = Array.isArray(body.photos) ? body.photos : [];
  if (rawPhotos.length === 0 || rawPhotos.length > 3) {
    throw new Error('bad_request:photos');
  }
  const photos = rawPhotos.map((p) => parseImageDataUrl(p));
  if (photos.some((p) => p === null)) {
    throw new Error('bad_request:photos');
  }
  const text = await ctx.vision({
    timeoutMs: 60_000,
    photos: photos,
    prompt:
      'Kamu membaca struk belanja bahan warung makan Indonesia. ' +
      'Baca SEMUA struk di foto ini. Jawab HANYA dengan JSON valid tanpa ' +
      'teks lain, bentuk: {"entries": [{"date": "2026-11-29", "amount": 0, "category": "Bahan", "note": ""}]}. ' +
      'date = tanggal struk format YYYY-MM-DD (tanggal hari ini bila tidak terbaca). ' +
      'amount = total belanja (rupiah, angka saja). ' +
      'category HARUS salah satu dari: Bahan, Gas, Listrik, Lainnya — pilih yang paling cocok dari isi struk. ' +
      'note = nama toko / isi belanja singkat (boleh kosong). ' +
      'Satu entri per struk. Jangan mengarang angka yang tidak ada di struk.',
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.entries)) {
    throw new CloudflareApiError('Jawaban baca struk kosong.');
  }
  const allowed = new Set(['Bahan', 'Gas', 'Listrik', 'Lainnya']);
  const entries = parsed.entries
    .filter((e) => isRecord(e))
    .map((row) => {
      const amount =
        typeof row.amount === 'number' && Number.isFinite(row.amount)
          ? Math.round(row.amount)
          : 0;
      const category = asNonEmptyString(row.category) ?? 'Lainnya';
      return {
        date: asNonEmptyString(row.date) ?? todayKey(),
        amount,
        category: allowed.has(category) ? category : 'Lainnya',
        note:
          typeof row.note === 'string' ? row.note.trim().slice(0, 200) : '',
      };
    })
    .filter((e) => e.amount > 0);
  const dropped = parsed.entries.length - entries.length;
  return { entries, dropped: Math.max(0, dropped) };
}

async function handleStockForecast(body, ctx) {
  const products = Array.isArray(body.products) ? body.products : [];
  if (products.length === 0) throw new Error('bad_request:products');
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu penasihat stok warung makan Indonesia. Dari data produk ' +
      'berikut (nama, stok saat ini, rata-rata terjual per hari), jawab ' +
      'HANYA dengan JSON valid tanpa teks lain, bentuk: ' +
      '{"forecasts": [{"name": "...", "stock": 0, "daysLeft": 0, "urgency": "aman", "suggestion": "..."}]}. ' +
      'daysLeft = perkiraan hari sampai stok habis (stok dibagi laju jual; 0 bila stok sudah 0). ' +
      'urgency = "habis" bila stok 0, "segera" bila daysLeft <= 3, "aman" bila lebih. ' +
      'suggestion = saran singkat Bahasa Indonesia (mis. "beli lagi 20 pcs besok"). ' +
      'Urutkan dari yang paling mendesak. Maks 20 produk. ' +
      `DATA: ${JSON.stringify(products).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.forecasts)) {
    throw new CloudflareApiError('Jawaban prediksi stok kosong.');
  }
  const forecasts = parsed.forecasts
    .filter((e) => isRecord(e))
    .map((row) => ({
      name: asNonEmptyString(row.name) ?? '',
      stock:
        typeof row.stock === 'number' && Number.isFinite(row.stock)
          ? Math.round(row.stock)
          : 0,
      daysLeft:
        typeof row.daysLeft === 'number' && Number.isFinite(row.daysLeft)
          ? Math.max(0, Math.round(row.daysLeft))
          : 0,
      urgency:
        row.urgency === 'habis' || row.urgency === 'segera'
          ? row.urgency
          : 'aman',
      suggestion:
        typeof row.suggestion === 'string'
          ? row.suggestion.trim().slice(0, 200)
          : '',
    }))
    .filter((f) => f.name.length > 0)
    .slice(0, 20);
  return { forecasts };
}

async function handleBundleSuggestions(body, ctx) {
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu penasihat menu warung makan Indonesia. Dari data barang yang ' +
      'sering dibeli bersamaan berikut, jawab HANYA dengan JSON valid ' +
      'tanpa teks lain, bentuk: {"bundles": [{"name": "...", "items": ["..."], "bundlePrice": 0, "note": "..."}]}. ' +
      'name = nama paket yang menarik (contoh "Paket Hemat Siang"). ' +
      'items = nama barang dalam paket (2–3 barang). ' +
      'bundlePrice = harga paket dalam rupiah — sedikit lebih murah dari jumlah harga satuan (angka saja). ' +
      'note = alasan singkat kenapa paket ini laku. Maks 5 paket. ' +
      `DATA: ${JSON.stringify(body).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.bundles)) {
    throw new CloudflareApiError('Jawaban saran paket kosong.');
  }
  const bundles = parsed.bundles
    .filter((e) => isRecord(e))
    .map((row) => ({
      name: asNonEmptyString(row.name) ?? '',
      items: asStringArray(row.items).slice(0, 3),
      bundlePrice:
        typeof row.bundlePrice === 'number' &&
        Number.isFinite(row.bundlePrice)
          ? Math.round(row.bundlePrice)
          : 0,
      note:
        typeof row.note === 'string' ? row.note.trim().slice(0, 200) : '',
    }))
    .filter((b) => b.name.length > 0 && b.items.length >= 2)
    .slice(0, 5);
  return { bundles };
}

async function handleRevenueForecast(body, ctx) {
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu peramal omzet warung makan Indonesia. Dari deret omzet harian ' +
      'berikut, jawab HANYA dengan JSON valid tanpa teks lain, bentuk: ' +
      '{"forecast": {"nextWeek": 0, "nextMonth": 0}, "explanation": "...", "confidence": "sedang"}. ' +
      'nextWeek / nextMonth = perkiraan omzet (rupiah, angka saja) untuk 7 hari / 30 hari ke depan, dihitung dari tren deret ini. ' +
      'explanation = penjelasan 1–2 kalimat Bahasa Indonesia yang jujur (sebut bila data masih sedikit). ' +
      'confidence = "rendah" bila data < 14 hari, "sedang" bila 14–30 hari, "tinggi" bila > 30 hari. ' +
      'Jangan mengarang — bila data terlalu sedikit, nextWeek/nextMonth boleh 0 dengan confidence "rendah". ' +
      `DATA: ${JSON.stringify(body).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !isRecord(parsed.forecast)) {
    throw new CloudflareApiError('Jawaban ramalan omzet kosong.');
  }
  const forecast = parsed.forecast;
  const num = (v) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  const confidence = asNonEmptyString(parsed.confidence);
  return {
    forecast: { nextWeek: num(forecast.nextWeek), nextMonth: num(forecast.nextMonth) },
    explanation:
      typeof parsed.explanation === 'string'
        ? parsed.explanation.trim().slice(0, 500)
        : '',
    confidence:
      confidence === 'rendah' || confidence === 'tinggi'
        ? confidence
        : 'sedang',
  };
}

async function handlePromoText(body, ctx) {
  const storeName = asNonEmptyString(body.storeName) ?? 'toko saya';
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu penulis promo warung makan Indonesia yang ramah dan merakyat. ' +
      `Buat SATU caption promo WhatsApp/Facebook untuk "${storeName}" dari ` +
      'data penjualan berikut. Jawab HANYA dengan JSON valid tanpa teks ' +
      'lain, bentuk: {"caption": "...", "imageIdea": "..."}. ' +
      'caption = teks promo Bahasa Indonesia (maks 500 karakter), sebut produk laris bila ada, ' +
      'akhiri dengan ajakan datang ke warung. Tanpa janji yang tidak ada di data. ' +
      'imageIdea = ide foto/gambar untuk menemani caption (1 kalimat). ' +
      `DATA: ${JSON.stringify(body).slice(0, 6000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (
    !isRecord(parsed) ||
    typeof parsed.caption !== 'string' ||
    parsed.caption.trim().length === 0
  ) {
    throw new CloudflareApiError('Jawaban teks promo kosong.');
  }
  return {
    caption: parsed.caption.trim().slice(0, 500),
    imageIdea:
      typeof parsed.imageIdea === 'string'
        ? parsed.imageIdea.trim().slice(0, 200)
        : '',
  };
}

async function handlePriceSuggestion(body, ctx) {
  const products = Array.isArray(body.products) ? body.products : [];
  if (products.length === 0) throw new Error('bad_request:products');
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu penasihat harga warung makan Indonesia. Dari data produk ' +
      'berikut (nama, harga modal, harga jual saat ini, kategori), jawab ' +
      'HANYA dengan JSON valid tanpa teks lain, bentuk: ' +
      '{"suggestions": [{"name": "...", "cost": 0, "currentPrice": 0, "suggestedPrice": 0, "reason": "..."}]}. ' +
      'suggestedPrice = harga jual saran (rupiah, angka saja) dengan margin wajar warung (sekitar 30–50% di atas modal). ' +
      'PENTING: bila cost = 0 atau tidak ada, suggestedPrice HARUS null dan reason = "Isi dulu harga modal produk ini supaya saran harga bisa dihitung." ' +
      'reason = alasan singkat Bahasa Indonesia (maks 150 karakter). ' +
      'Maks 20 produk. Jangan mengarang harga modal. ' +
      `DATA: ${JSON.stringify(products).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.suggestions)) {
    throw new CloudflareApiError('Jawaban saran harga kosong.');
  }
  const suggestions = parsed.suggestions
    .filter((e) => isRecord(e))
    .map((row) => {
      const cost =
        typeof row.cost === 'number' && Number.isFinite(row.cost)
          ? Math.round(row.cost)
          : 0;
      const suggestedPrice =
        cost > 0 &&
        typeof row.suggestedPrice === 'number' &&
        Number.isFinite(row.suggestedPrice)
          ? Math.round(row.suggestedPrice)
          : null;
      return {
        name: asNonEmptyString(row.name) ?? '',
        cost,
        currentPrice:
          typeof row.currentPrice === 'number' &&
          Number.isFinite(row.currentPrice)
            ? Math.round(row.currentPrice)
            : 0,
        suggestedPrice,
        reason:
          typeof row.reason === 'string'
            ? row.reason.trim().slice(0, 200)
            : cost > 0
              ? ''
              : 'Isi dulu harga modal produk ini supaya saran harga bisa dihitung.',
      };
    })
    .filter((s) => s.name.length > 0)
    .slice(0, 20);
  return { suggestions };
}

async function handleAnomalyAlerts(body, ctx) {
  const text = await ctx.text({
    timeoutMs: 25_000,
    prompt:
      'Kamu pengawas transaksi warung makan Indonesia. Dari ringkasan ' +
      'transaksi berikut, cari pola yang JANGGAL dan jawab HANYA dengan ' +
      'JSON valid tanpa teks lain, bentuk: ' +
      '{"alerts": [{"type": "...", "description": "...", "severity": "waspada", "ref": ""}]}. ' +
      'Contoh yang janggal: diskon 100% (transaksi Rp0), kas tiba-tiba ' +
      'minus, satu produk terjual jauh di atas biasanya, jam transaksi ' +
      'aneh (tengah malam). ' +
      'severity = "info" (sekadar info), "waspada" (perlu dicek), atau "serius" (segera dicek). ' +
      'ref = petunjuk transaksi (tanggal/jam) bila ada, boleh kosong. ' +
      'Bila tidak ada yang janggal, kembalikan {"alerts": []} — jangan mengarang. ' +
      `DATA: ${JSON.stringify(body).slice(0, 8000)}`,
  });
  const parsed = text ? extractJson(text) : null;
  if (!isRecord(parsed) || !Array.isArray(parsed.alerts)) {
    throw new CloudflareApiError('Jawaban peringatan kosong.');
  }
  const alerts = parsed.alerts
    .filter((e) => isRecord(e))
    .map((row) => ({
      type: asNonEmptyString(row.type) ?? 'lainnya',
      description:
        typeof row.description === 'string'
          ? row.description.trim().slice(0, 300)
          : '',
      severity:
        row.severity === 'info' || row.severity === 'serius'
          ? row.severity
          : 'waspada',
      ref: typeof row.ref === 'string' ? row.ref.trim().slice(0, 100) : '',
    }))
    .filter((a) => a.description.length > 0)
    .slice(0, 10);
  return { alerts };
}

// Rapikan foto produk: latar jadi putih polos, pencahayaan diperbaiki,
// produk tetap mirip aslinya. Gambar via Cloudflare Workers AI img2img
// (SD 1.5, gratis) — Gemini tidak dipakai karena model gambarnya butuh
// billing. Strength 0.55: produk dipertahankan, latar boleh berubah.
async function handleProductPhotoCleanup(body, ctx) {
  const photo = parseImageDataUrl(body.photo);
  if (!photo) throw new Error('bad_request:photo');
  const productName = asNonEmptyString(body.productName) ?? 'produk';
  // Edit via FLUX-2 (multipart). Model SD 1.5 img2img (JSON) ditolak
  // Cloudflare (403), jadi cleanup pindah ke FLUX-2-klein.
  const imageResult = await callCloudflareFlux2Edit(ctx.env, {
    timeoutMs: 50_000,
    photo,
    prompt:
      `Foto produk "${productName}" untuk katalog kasir warung: ` +
      'latar belakang putih polos bersih, pencahayaan terang dan jernih, ' +
      'produk tetap sama persis bentuk, warna, dan porsinya seperti foto asli. ' +
      'Tanpa teks, tanpa tulisan, tanpa logo, tanpa orang, tanpa tambahan hiasan.',
  });
  if (!imageResult) {
    throw new CloudflareApiError('Cloudflare tidak memberi gambar.');
  }
  return {
    imageDataUrl: `data:${imageResult.mimeType};base64,${imageResult.data}`,
  };
}

// --- Routing -----------------------------------------------------------------

const ROUTES = {
  // 3 endpoint lama (v1.23/v1.24 — kontrak di ai.ts, JANGAN ubah path).
  // product-complete: teks Gemini + gambar Cloudflare Workers AI (gratis).
  'product-complete': {
    bucket: 'image',
    timeoutMs: 80_000,
    handler: handleProductComplete,
  },
  'sales-analysis': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleSalesAnalysis,
  },
  'menu-import': {
    bucket: 'analysis',
    timeoutMs: 100_000,
    handler: handleMenuImport,
  },
  // R26 (v1.25) — impor pesanan online.
  'online-orders-import': {
    bucket: 'analysis',
    timeoutMs: 60_000,
    handler: handleOnlineOrdersImport,
  },
  // R27 (v1.25) — sembilan fitur AI di menu AI.
  'assistant-chat': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleAssistantChat,
  },
  'receipt-expense': {
    bucket: 'analysis',
    timeoutMs: 60_000,
    handler: handleReceiptExpense,
  },
  'stock-forecast': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleStockForecast,
  },
  'bundle-suggestions': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleBundleSuggestions,
  },
  'revenue-forecast': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleRevenueForecast,
  },
  'promo-text': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handlePromoText,
  },
  'price-suggestion': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handlePriceSuggestion,
  },
  'anomaly-alerts': {
    bucket: 'analysis',
    timeoutMs: 25_000,
    handler: handleAnomalyAlerts,
  },
  'product-photo-cleanup': {
    bucket: 'image',
    timeoutMs: 80_000,
    handler: handleProductPhotoCleanup,
  },
};

/** Cari nama endpoint dari request.
 *  Cara utama: query `?endpoint=<nama>` yang dipasang rewrite di
 *  vercel.json. Cara cadangan: bila Vercel tidak menulis ulang req.url,
 *  baca dari path aslinya (`/sales-analysis`). */
function resolveEndpoint(req) {
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    return '';
  }
  const fromQuery = url.searchParams.get('endpoint');
  if (fromQuery && ROUTES[fromQuery]) return fromQuery;
  const path = url.pathname.replace(/^\/+|\/+$/g, '');
  if (ROUTES[path]) return path;
  return fromQuery || '';
}

class BodyTooLargeError extends Error {}

/** Baca badan request sebagai teks (maks 8 MB). Bila body sudah
 *  diurai oleh runtime (mis. tes lokal), pakai itu. */
async function readRequestBody(req) {
  if (typeof req.body === 'string') {
    if (req.body.length > MAX_REQUEST_BYTES) throw new BodyTooLargeError();
    return req.body;
  }
  if (req.body && typeof req.body === 'object') {
    const text = JSON.stringify(req.body);
    if (text.length > MAX_REQUEST_BYTES) throw new BodyTooLargeError();
    return text;
  }
  const contentLength = req.headers && req.headers['content-length'];
  if (contentLength !== undefined && Number(contentLength) > MAX_REQUEST_BYTES) {
    throw new BodyTooLargeError();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) throw new BodyTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// --- Handler utama (Vercel Serverless Function) ------------------------------

async function handler(req, res) {
  try {
    // Preflight CORS (aplikasi mengirim Content-Type: application/json).
    if (req.method === 'OPTIONS') {
      return sendOptions(res);
    }
    if (req.method !== 'POST') {
      return sendError(res, 'method_not_allowed', 'Proxy AI hanya menerima POST.', 405);
    }

    const endpoint = resolveEndpoint(req);
    const route = ROUTES[endpoint];
    if (!route) {
      return sendError(res, 'not_found', 'Alamat AI tidak dikenal.', 404);
    }

    const env = getEnv();

    // Kredensial Cloudflare belum dipasang → 503 sopan (aplikasi
    // menampilkan pesan "belum diaktifkan"). Teks + gambar kini
    // sama-sama lewat Cloudflare; kunci Gemini hanya fallback teks
    // dan tidak lagi wajib.
    if (
      !env.CLOUDFLARE_ACCOUNT_ID ||
      env.CLOUDFLARE_ACCOUNT_ID.trim().length === 0 ||
      !env.CLOUDFLARE_API_TOKEN ||
      env.CLOUDFLARE_API_TOKEN.trim().length === 0
    ) {
      return ERR_NOT_CONFIGURED(res);
    }

    // Badan request: JSON, maks 8 MB.
    let rawText;
    try {
      rawText = await readRequestBody(req);
    } catch (err) {
      if (err instanceof BodyTooLargeError) return ERR_TOO_LARGE(res);
      return ERR_BAD_REQUEST(res, 'Data tidak bisa dibaca — coba lagi.');
    }
    if (rawText.length > MAX_REQUEST_BYTES) return ERR_TOO_LARGE(res);
    let body;
    try {
      body = JSON.parse(rawText);
    } catch {
      return ERR_BAD_REQUEST(res, 'Data tidak berbentuk JSON — coba lagi.');
    }
    if (!isRecord(body)) {
      return ERR_BAD_REQUEST(res, 'Data tidak berbentuk JSON — coba lagi.');
    }

    // Batas pemakaian (per toko/IP + global) — dicek SEBELUM memanggil
    // Gemini supaya pemakaian yang ditolak tidak ditagih.
    const identity = resolveIdentity(body, req);
    const allowed = await checkAndCountLimit(env, route.bucket, identity);
    if (!allowed) return ERR_LIMIT(res);

    const ctx = {
      env,
      // Teks: NVIDIA NIM dulu, fallback Cloudflare Gemma 4, lalu
      // Gemini (callTextModel, round 8).
      text: (opts) => callTextModel(env, opts),
      // Visi (menu-import + receipt-expense): Groq dulu, lalu NVIDIA NIM,
      // fallback Cloudflare Gemma 4 (callVisionModel).
      vision: (opts) => callVisionModel(env, opts),
      cloudflare: (opts) => callCloudflareImage(env, opts),
    };
    try {
      const result = await route.handler(body, ctx);
      return sendJson(res, result);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('bad_request:')) {
        return ERR_BAD_REQUEST(
          res,
          'Data yang dikirim tidak lengkap — periksa lagi lalu coba.'
        );
      }
      if (err instanceof VisionChainError) {
        // Rantai visi gagal di semua provider — `detail` berisi
        // ringkasan percobaan tiap provider (aman untuk klien).
        // Pesan ramah Bahasa Indonesia di ERR_TIMEOUT / ERR_AI_FAILED
        // tidak diubah.
        return err.timedOut
          ? ERR_TIMEOUT(res, err.detail)
          : ERR_AI_FAILED(res, err.detail);
      }
      if (err instanceof TextChainError) {
        // Rantai teks gagal di semua provider (round 8) — `detail`
        // berisi ringkasan percobaan tiap provider (aman untuk klien).
        return err.timedOut
          ? ERR_TIMEOUT(res, err.detail)
          : ERR_AI_FAILED(res, err.detail);
      }
      if (err instanceof GeminiTimeoutError) return ERR_TIMEOUT(res);
      if (err instanceof GeminiApiError) {
        if (err.message === 'not_configured') return ERR_NOT_CONFIGURED(res);
        return ERR_AI_FAILED(res, err.message);
      }
      if (err instanceof CloudflareTimeoutError) return ERR_TIMEOUT(res);
      if (err instanceof CloudflareApiError) {
        if (err.message === 'not_configured') return ERR_NOT_CONFIGURED(res);
        return ERR_AI_FAILED(res, err.message);
      }
      if (err instanceof GroqTimeoutError) return ERR_TIMEOUT(res);
      if (err instanceof GroqApiError) {
        if (err.message === 'not_configured') return ERR_NOT_CONFIGURED(res);
        return ERR_AI_FAILED(res, err.message);
      }
      if (err instanceof NvidiaTimeoutError) return ERR_TIMEOUT(res);
      if (err instanceof NvidiaApiError) {
        if (err.message === 'not_configured') return ERR_NOT_CONFIGURED(res);
        return ERR_AI_FAILED(res, err.message);
      }
      // Error tak terduga: jangan bocorkan isinya ke klien.
      return ERR_AI_FAILED(res);
    }
  } catch (err) {
    // Error tak terduga di luar blok handler: jangan bocorkan isinya.
    if (!res.headersSent) {
      return ERR_AI_FAILED(res);
    }
    try {
      res.end();
    } catch {
      // Abaikan — respons sudah terkirim sebagian.
    }
  }
}

module.exports = handler;
