# SCANKOTO — Offline-First PWA for Event Attendance Tracking

**Live Production URL:** https://scankoto.vercel.app  
**Repository:** https://github.com/windylyswifts/SCANKOTO  
**Course:** CSC 106 – Software Engineering 1 (A.Y. 2026–2027, 1st Semester · ABJI1 & BLDR1)  
**Final Commit Reference:** `7f52e22` (`7f52e22bef1ba32be48206650ca090ee6f63badb`, November 25, 2026)

## Team Members & Roles (The Triad Initiative)
- **Isiah W. Aliñab** – Project Leader, Lead Developer & Software Release Lead
- **Dorothy Mae I. Dumas** – Test Lead, Field QA & Presentation Lead
- **Jelaiza S. Arevalo** – Requirements & Acceptance Lead, Compilation Lead & Evidence Custodian

## Core Features & Requirements
- **FR-01:** Optical QR code scanning (`html5-qrcode` / `getUserMedia`) and manual `2XX-XXXXXX` Student ID fallback with Levenshtein fuzzy suggestions and 15-second duplicate scan cooldown (`BR-03`, `BR-05`).
- **FR-02:** Per-event `event_roster` pre-caching and offline IndexedDB (`ScankotoDB`) persistence with 0% scan loss (`NFR-03`).
- **FR-03:** Automatic background cloud synchronization (`src/utils/sync.js`) upon reconnect, multi-device timestamp reconciliation, and unregistered ID anomaly logging.
- **FR-04:** Automatic Check-In/Check-Out toggling, same-day calendar pairing guard, `min_duration_minutes` evaluation (`BR-02`), event locking/archiving (`BR-01`), and officer audit overrides (`BR-06`).
- **FR-05:** Real-time Dashboard KPIs via Supabase Realtime and two-tier LCO `.xlsx` clearance report export (`src/utils/export.js`, `BR-07`).
- **FR-06:** Privacy-scoped public single-student attendance lookup at `/portal/:eventId` (`BR-04`, RA 10173).
- **NFR-01 – NFR-06:** Android Chrome v100+ & iOS Safari v15+ PWA compatibility, `< 3s` decode & `< 1s` feedback, `250+` offline scan durability, mandatory TOTP `aal2` MFA, and PostgreSQL RLS.

## Known Limitations
- **HLD v2.0 Finding F6:** Offline sync queue diagnostics remain unified inside `AttendanceScanner.jsx` (deferred standalone drawer split).
- **DF-05:** LCO `.xlsx` export outputs the 4-column stacked clearance format (`NO`, `ID NUMBER`, `FULL NAME`, `TOTAL MINUTES`); dedicated Check-In/Check-Out audit timestamp columns are deferred to v1.1.
- **AD-01 / AD-05:** Optical scanning requires a functional camera over HTTPS (mitigated by manual ID fallback), and offline devices require eventual network connectivity to sync queued logs.

## Setup & Verification
```bash
npm install
cp .env.example .env   # Populate VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run lint
npm run build
npm run dev
```
