# Proxy AI KasirInAja — versi Vercel

Port **setia** dari proxy Cloudflare Workers (`../ai-proxy/src/index.ts`).
Logika ke-13 endpoint, prompt Gemini, format request/response, dan pesan
error **tidak diubah** — hanya adaptor platform yang berbeda. Aplikasi
KasirInAja tidak perlu diubah selain mengganti URL dasar
(`AI_PROXY_BASE_URL` di `client/src/utils/ai.ts`).

| | Cloudflare Workers | Vercel (folder ini) |
|---|---|---|
| Kredensial AI | Worker Secret `GEMINI_API_KEY` | Environment Variable (`CLOUDFLARE_*` wajib, `GEMINI_API_KEY` fallback teks) |
| Penghitung batas harian | KV `AI_LIMITS` (global) | Map in-memory per instance (lihat batasan) |
| Runtime | Workers | Node.js 18+ (bukan Edge) |
| File utama | `src/index.ts` | `api/index.js` |

## Endpoint (sama persis seperti kontrak)

`POST {base}/{endpoint}` — header `Content-Type: application/json` saja.
Kontrak lengkap: `../hidden_files/AI-PROXY-CONTRACT.md`.

`product-complete`, `sales-analysis`, `menu-import`,
`online-orders-import`, `assistant-chat`, `receipt-expense`,
`stock-forecast`, `bundle-suggestions`, `revenue-forecast`, `promo-text`,
`price-suggestion`, `anomaly-alerts`, `product-photo-cleanup`.

> 30 Nov 2026 — TEKS + GAMBAR via Cloudflare Workers AI (gratis):
> `product-complete` menghasilkan foto produk dan `product-photo-cleanup`
> aktif. **Teks pindah dari Gemini ke Cloudflare** (Gemma 4 26B;
> baca foto juga Gemma 4 — Vision) karena kuota gratis Gemini (~20 req/hari/model)
> habis/overload — endpoint teks menjawab 502. Gemini tetap ada sebagai
> fallback bila Cloudflare gagal. Cloudflare gratis 10.000 neuron/hari
> dengan model FLUX.1 schnell (text-to-image) + FLUX-2 (rapikan foto).
> Butuh env `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` (token izin
> Workers AI Read + Edit). Total 13 endpoint.
> Riwayat model: Llama 3.1 8B (didepresiasi 30 Mei 2026) → GLM-4.7-Flash
> (terlalu lambat: analisis JSON 25+ dtk, sering timeout; visi Llama 3.2
> 11B mengembalikan HTTP 403) → Llama 3.1 8B Fast + Llama 4 Scout
> (Fast: jawaban kosong 502 di lapangan; Scout: timeout 60 dtk Vercel)
> → **Gemma 4 26B (`@cf/google/gemma-4-26b-a4b-it`) untuk teks + visi**
> (terverifikasi ada di katalog resmi Cloudflare 30 Nov 2026; Gemma 3
> 12B tidak dipakai — tidak ada di katalog, didepresiasi 30 Mei 2026).
> Putaran 3 (30 Nov): Gemma 4 menjawab dalam format gaya OpenAI
> (`result.choices[0].message.content`, bukan `result.response` seperti
> Llama) dan thinking-nya dimatikan (`chat_template_kwargs:
> { enable_thinking: false }`) supaya budget token tidak habis dimakan
> thinking — proxy kini membaca kedua bentuk jawaban.
>
> 30 Nov 2026 ~15:51 — VISI pindah ke Groq (perintah Purna: pakai yang
> terbaik dari daftar free API yang dia share): `menu-import` dan
> `receipt-expense` memanggil Groq DULUAN
> (`meta-llama/llama-4-scout-17b-16e-instruct`, API OpenAI-compatible,
> gratis tanpa kartu) — karena model visi Cloudflare Gemma 4 terlalu
> lambat untuk ekstraksi menu yang panjang: `/menu-import` timeout 504
> di batas Vercel 60 dtk, sudah dites foto asli maupun diperkecil
> (bukan ukuran foto). Bila Groq gagal (non-200 / jawaban kosong /
> timeout) atau key belum dipasang, jatuh ke Cloudflare Gemma 4 seperti
> sebelumnya. Anggaran waktu visi: Groq 25 dtk + Cloudflare 30 dtk =
> maks 55 dtk, di bawah batas 60 dtk Vercel. Endpoint teks (11 lainnya)
> TIDAK berubah — tetap Cloudflare Gemma 4 + fallback Gemini.
>
> 30 Nov 2026 ~23:00 — VISI pindah ke NVIDIA NIM (perintah Purna:
> pakai yang terbaik dari daftar free API yang dia share; Groq
> ditolak pendaftarannya, SambaNova DIPASTIKAN berbayar — API
> menjawab 402 Payment Required, pay-as-you-go, kredit 0 — jadi
> SambaNova DIHAPUS dari rantai dan kodenya dihapus): `menu-import`
> dan `receipt-expense` memanggil NVIDIA NIM (`meta/llama-4-scout-
> 17b-16e-instruct`, Llama 4 Scout 17B multimodal, API
> OpenAI-compatible di `https://integrate.api.nvidia.com/v1/chat/
> completions`, gratis prototyping maks ~40 req/menit). ID model
> terverifikasi di docs NVIDIA (docs.nvidia.com/nim/vision-language-
> models, contoh API VLM + forum developer); model ini TIDAK ADA di
> daftar pensiun NVIDIA per 25 Nov 2026 — tapi NVIDIA sering
> mempensiunkan model (Maverick pensiun 27 Jul 2026, jawaban pensiun
> = HTTP 410), jadi bila Scout menjawab 400/404/410, proxy otomatis
> coba model cadangan `nvidia/nemotron-3.5-super-vl-120b-a12b`
> (Nemotron 3.5 Super VL, VLM andalan NVIDIA, Free Endpoint
> terverifikasi 28 Nov 2026). Key "KasirInAja" dibuat 30 Nov 2026,
> berlaku sampai 30 Nov 2027, dipasang di Vercel (Production +
> Preview) sebagai `NVIDIA_API_KEY`. Urutan visi sekarang: Groq (bila
> key ada) → NVIDIA (bila key ada) → Cloudflare Gemma 4; gagal apa
> pun di satu jalur (termasuk 401/402/429/413) → coba jalur
> berikutnya. Anggaran waktu visi: Groq 10 dtk + NVIDIA 30 dtk +
> Cloudflare 10 dtk = maks 50 dtk, di bawah batas 60 dtk Vercel.
> Endpoint teks (11 lainnya) TIDAK berubah — tetap Cloudflare
> Gemma 4 + fallback Gemini.
>
> 1 Des 2026 ~00:06 — TEKS pindah ke NVIDIA NIM (perintah Purna:
> "Oke kerjakan", putaran 8): semua endpoint teks (`sales-analysis`,
> `assistant-chat`, `promo-text`, `price-suggestion`,
> `stock-forecast`, `bundle-suggestions`, `revenue-forecast`,
> `anomaly-alerts`, `online-orders-import`, dan bagian teks
> `product-complete`) memanggil NVIDIA NIM dulu
> (`meta/llama-4-scout-17b-16e-instruct`, Llama 4 Scout — di galeri
> NIM tercatat sebagai model Text Generation juga, dan sudah
> terverifikasi live untuk visi di round 7: /menu-import 200 dalam
> 14,9 dtk; cadangan `nvidia/nemotron-3.5-super-vl-120b-a12b` bila
> Scout menjawab 400/404/410), lalu Cloudflare Gemma 4, lalu Gemini
> sebagai penyelamat terakhir. Anggaran waktu teks: NVIDIA 10 dtk +
> Cloudflare 10 dtk + Gemini sisa (min 5 dtk) = maks 25 dtk untuk
> endpoint teks biasa, maks 55 dtk untuk impor pesanan (60 dtk) —
> di bawah batas 60 dtk Vercel. Gagal apa pun di satu jalur (401/
> 429/500/timeout/jawaban kosong) → coba jalur berikutnya; bila
> semua gagal, error 504/502 membawa field `detail` rantai teks
> (lihat "Diagnostik kegagalan teks"). GAMBAR tidak berubah — tetap
> Cloudflare FLUX (jatah gambar NVIDIA dilaporkan lebih kecil,
> 1.000/bulan, dan img2img untuk foto pengguna belum terverifikasi).

## Diagnostik kegagalan visi

Bila `/menu-import` atau `/receipt-expense` gagal, respons error membawa
field `detail` berisi ringkasan percobaan tiap provider, contoh:

```json
{"error": "ai_timeout", "message": "AI terlalu lama menjawab. Coba lagi sebentar lagi.", "detail": "groq: skipped (no key); nvidia: 401; cloudflare: timeout 10s"}
```

Cara baca (format `nama: hasil` per provider, urutan Groq → NVIDIA → Cloudflare):

- `skipped (no key)` — key provider itu belum dipasang di Vercel.
- `401` — key ditolak provider (cek / perbarui key di Vercel); `400` — permintaan ditolak.
- `402` — provider minta bayar (SambaNova dulu menjawab ini — alasan ia dihapus dari rantai).
- `429` — limit provider habis (NVIDIA: maks ~40 req/menit).
- `413` — foto terlalu besar untuk provider itu.
- `timeout Ns` — provider kehabisan jatah waktunya (Groq 10 dtk, NVIDIA 30 dtk, Cloudflare 10 dtk).
- `unreachable` / `bad json` / `empty` — provider tidak memberi jawaban yang bisa dipakai.
- `504 ai_timeout` = semua jalur habis waktu; `502 ai_failed` = jalur terakhir gagal bukan karena waktu.
- Gagal di satu provider (termasuk 401/400/429/413) BUKAN terminal — proxy selalu mencoba jalur berikutnya.
- `detail` TIDAK PERNAH berisi nilai key atau isi respons provider.

## Diagnostik kegagalan teks

Bila endpoint teks (`/sales-analysis`, `/assistant-chat`,
`/promo-text`, dan lain-lain) gagal, respons error membawa field
`detail` berisi ringkasan percobaan tiap provider, contoh:

```json
{"error": "ai_timeout", "message": "AI terlalu lama menjawab. Coba lagi sebentar lagi.", "detail": "nvidia: 401; cloudflare: timeout 10s; gemini: timeout 5s"}
```

Cara baca (format `nama: hasil` per provider, urutan NVIDIA → Cloudflare → Gemini):

- `skipped (no key)` — key provider itu belum dipasang di Vercel.
- `skipped (no budget)` — sisa jatah waktu habis sebelum giliran provider itu.
- `401` — key ditolak provider; `429` — limit provider habis (NVIDIA: maks ~40 req/menit).
- `timeout Ns` — provider kehabisan jatah waktunya (NVIDIA 10 dtk, Cloudflare 10 dtk, Gemini 5 dtk untuk endpoint 25 dtk).
- `504 ai_timeout` = kegagalan terakhir adalah timeout; `502 ai_failed` = kegagalan terakhir bukan karena waktu.
- `detail` TIDAK PERNAH berisi nilai key atau isi respons provider.

## Cara deploy

1. **Buat repo GitHub baru** (mis. `kasir-in-aja-ai-proxy-vercel`) dan
   upload isi folder ini (`api/`, `vercel.json`, `package.json`, README).
   **JANGAN PERNAH menulis kunci Gemini di file/repo mana pun.**
2. Buka [vercel.com](https://vercel.com) → **Add New → Project** →
   **Import** repo itu → **Deploy**.
   - Framework Preset: **Other** (bukan Next.js).
   - Root Directory: biarkan `/` (folder ini adalah root repo).
3. **Pasang kredensial (WAJIB, sebelum AI bisa dipakai):**
   Project → **Settings → Environment Variables** → tambah:
   - Name: `CLOUDFLARE_ACCOUNT_ID` — Value: Account ID dari
     dash.cloudflare.com (sidebar kanan) atau halaman Workers AI → REST API.
   - Name: `CLOUDFLARE_API_TOKEN` — Value: API Token dengan izin
     Workers AI Read + Edit (buat di dash.cloudflare.com → My Profile →
     API Tokens → Create Token → pakai template Workers AI).
   - Name: `GEMINI_API_KEY` — **opsional, hanya fallback teks** bila
     Cloudflare gagal. Value: tempel kunci Gemini dari AI Studio (ikon
     salin — jangan ketik manual). Satu kunci untuk Production + Preview
     + Development (centang ketiganya).
   - Name: `GROQ_API_KEY` — **opsional tapi SANGAT disarankan untuk
     visi cepat** (tanpa ini, impor menu + baca struk tetap lewat
     Cloudflare Gemma 4 yang lambat/timeout). Value: kunci gratis dari
     [console.groq.com](https://console.groq.com) → API Keys → Create
     API Key (daftar gratis, tanpa kartu). Satu kunci untuk Production
     + Preview + Development (centang ketiganya). Free tier Groq:
     ~1.000 request/hari dan ~200K token/hari per model (cek Limits di
     console Groq — angka resmi bercampur Free vs Developer).
     **Catatan 30 Nov 2026: pendaftaran Groq untuk akun ini DITOLAK
     (`signup_blocked`) — tidak ada key; Groq tetap jalur pertama bila
     suatu saat key didapat.**
   - Name: `NVIDIA_API_KEY` — **jalur visi + teks aktif saat ini**
     (sejak putaran 8, 1 Des 2026; Groq ditolak pendaftarannya,
     SambaNova berbayar). Value: kunci NIM
     dari [build.nvidia.com](https://build.nvidia.com) → API Keys →
     Generate API Key (daftar gratis, verifikasi nomor telepon;
     key "KasirInAja" dibuat 30 Nov 2026, berlaku sampai
     30 Nov 2027). Satu kunci untuk Production + Preview +
     Development (centang ketiganya). Free tier: maks ~40 req/menit,
     tanpa tagihan per token (prototyping saja, bukan produksi).
     **Catatan 30 Nov 2026: SambaNova DIHAPUS dari rantai — API
     menjawab 402 Payment Required (pay-as-you-go, kredit 0).**
   - **Save** → **Deployments → ⋯ → Redeploy** (Environment Variable
     baru hanya berlaku setelah deploy ulang).
4. Catat URL hasil deploy, contoh:
   `https://kasir-in-aja-ai-proxy-vercel.vercel.app`
5. **Di aplikasi:** ganti `AI_PROXY_BASE_URL` di
   `client/src/utils/ai.ts` menjadi URL itu (tanpa `/` di akhir) →
   build APK baru (versi berikut). Aplikasi versi lama tetap mengarah
   ke Cloudflare dan tidak rusak.

Opsional (bila mau ubah batas tanpa ubah kode — default 50/50/1000):
`DAILY_IMAGE_LIMIT`, `DAILY_ANALYSIS_LIMIT`,
`GLOBAL_DAILY_IMAGE_LIMIT`, `GLOBAL_DAILY_ANALYSIS_LIMIT`.

## Cara tes

```bash
# Tanpa kredensial Cloudflare — harus 503:
curl -s -X POST https://<domain-vercel>/sales-analysis \
  -H 'Content-Type: application/json' \
  -d '{"storeId":"test","period":"7d","transactions":[]}'
# -> {"error":"not_configured","message":"Fitur AI belum diaktifkan — proxy AI masih disiapkan. Coba lagi nanti."}

# Setelah kredensial dipasang + redeploy — harus jawaban analisis JSON:
curl -s -X POST https://<domain-vercel>/sales-analysis \
  -H 'Content-Type: application/json' \
  -d '{"storeId":"default","period":"7d","transactionCount":10,"revenue":500000,"topProducts":[]}'

# Bukan POST -> 405; path tidak dikenal -> 404:
curl -s https://<domain-vercel>/sales-analysis
curl -s -X POST https://<domain-vercel>/tidak-ada -H 'Content-Type: application/json' -d '{}'
```

Tes lokal (tanpa Cloudflare/Gemini sungguhan, tanpa biaya):

```bash
npm test
# 42 skenario (45 pemeriksaan): 405/204/404/503/400, analisis OK (mock Cloudflare), batas harian 429, validasi, fallback Gemini OK + gagal, jawaban gaya OpenAI, + 6 skenario visi Groq (sukses, fallback saat 500/kosong/timeout, tanpa key, receipt-expense), + 6 skenario visi NVIDIA (sukses, fallback saat 500/429/timeout, tanpa key, rantai Groq gagal → NVIDIA sukses), + 3 skenario diagnostik visi (NVIDIA 401 → Cloudflare timeout = 504 + detail; NVIDIA 401 → Cloudflare 500 = 502 + detail; Groq 401 → NVIDIA 400 → Cloudflare 403 = 502 + detail 3 jalur), + 5 skenario baru NVIDIA (model cadangan Scout 404 → Super VL sukses; 402 → fallback; tanpa key Groq + NVIDIA → detail skipped; jawaban kosong → fallback; receipt-expense via NVIDIA), + 11 skenario baru teks NVIDIA (sukses via Scout; fallback saat 429/500/timeout/kosong; tanpa key; model cadangan Scout 404 → Super VL sukses; 3 diagnostik teks 504/502 + detail; product-complete teks NVIDIA + gambar Cloudflare).
```

## Batasan yang jujur — baca sebelum memakai

1. **Batas harian jadi per-instance, bukan global.** Di Cloudflare,
   penghitung tersimpan di KV sehingga 50 gambar + 50 analisis per
   toko per hari dan rem global 1000/hari berlaku untuk semua instance.
   Di Vercel (paket gratis), penghitung hanya di memori tiap instance
   function dan hilang saat cold start / instance diganti. Akibatnya
   satu toko bisa lolos batas bila request-nya tersebar ke beberapa
   instance, dan rem global 1000/hari tidak lagi mengunci total
   pemakaian. **Ini batasan yang diterima pemilik.** Bila nanti butuh
   batas global yang ketat, tambahkan penyimpanan eksternal (mis.
   Vercel KV / Upstash Redis) — tidak termasuk dalam port ini.
2. **Durasi function maks 60 detik (paket Hobby).** `vercel.json`
   sudah memasang `maxDuration: 60` (maksimal di Hobby). Timeout
   internal endpoint tetap seperti aslinya (gambar 80 dtk, impor menu
   100 dtk), tapi Vercel bisa memotong duluan: impor menu dan pembuatan
   gambar yang lambat bisa gagal di Hobby dan butuh paket Pro
   (maks 300 dtk) bila sering terjadi. Endpoint teks (25 dtk) aman.
3. **Cold start.** Panggilan pertama setelah function lama tidak
   dipakai bisa lambat beberapa detik — aplikasi sudah punya timeout
   sendiri (teks 30 dtk, gambar 90 dtk).
4. **Model gambar berhenti 15 Mar 2027.** `gemini-2.5-flash-image`
   dijadwalkan berhenti; pengganti `gemini-3.1-flash-lite-image` —
   ganti satu baris `IMAGE_MODEL` di `api/index.js` bila sudah tidak
   tersedia (aplikasi tidak perlu rebuild).
5. **Kuota gratis Cloudflare yang berlaku.** Tanpa kartu, Workers AI
   gratis 10.000 neuron/hari (reset 00:00 UTC) — teks + baca foto
   (Gemma 4 26B) dan gambar FLUX sama-sama memakai jatah ini. Batas proxy (50/50 per toko
   per hari) tetap ditegakkan seperti di atas. Fallback Gemini memakai
   kuota gratis proyek yang kuncinya dipasang (~20 req/hari/model);
   tanpa billing, pemakaian Gemini berhenti saat kuota habis (tidak ada
   tagihan).
