# WAPI Endpoint Recorder — Chrome Extension (Manifest V3)

Chrome Extension tanpa dependency eksternal untuk merekam API endpoint yang terpanggil setiap kali Anda mengklik tombol atau berpindah halaman di browser, lalu mengekspor hasilnya langsung ke **CSV** atau **Excel (`.xlsx`)**.

Menggunakan `chrome.webRequest` (bukan `chrome.debugger`) sehingga **tidak memunculkan banner peringatan kuning** di atas tab browser.

## Cara Install di Google Chrome

1. Buka Chrome lalu akses `chrome://extensions`
2. Aktifkan toggle **Developer mode** (pojok kanan atas)
3. Klik tombol **Load unpacked**
4. Pilih folder:
   `/Users/admin/recording-wapi/chrome-extension`
5. *(Opsional)* Klik icon puzzle di toolbar Chrome lalu **Pin** `WAPI Endpoint Recorder` agar mudah diakses.

## Cara Pakai

1. Buka halaman web yang ingin dicek (misal `https://beta.m.ruparupastg.my.id/auth/login`).
2. Klik icon **WAPI Endpoint Recorder** di toolbar Chrome.
3. Atur **Filter Base URL** (default sudah terisi `beta.wapi.ruparupastg.my.id` & `beta.payment.ruparupastg.my.id`; tersedia tombol preset `Stg`, `Prod`, `All`, dan tombol `Skip /feature-flags/`).
4. Klik **Start Recording** (icon akan menampilkan badge merah `REC` dan angka jumlah endpoint yang tertangkap).
5. Lakukan klik-klik di halaman web seperti biasa — termasuk lintas redirect domain (`beta.m.*` → `beta.payment-v3.*`).
   - *(Opsional)* Buka popup kapan saja untuk menambah **Manual Step Marker** atau melihat preview live.
6. Setelah selesai, buka popup → klik **Stop Recording** → klik **Export CSV** atau **Export Excel (.xlsx)**.
   - File `.xlsx` berisi 2 sheet: **Grouped by Action** (ringkasan dengan jumlah `Calls`) dan **Raw Timeline** (kronologis dengan durasi `ms` & timestamp).

## Menjalankan Unit Test Extension

```bash
node --test /Users/admin/recording-wapi/chrome-extension/test.mjs
```
