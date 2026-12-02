# SCANKOTO Team Style Guide

**Project:** SCANKOTO — Offline-First Progressive Web Application for Event Attendance Tracking  
**Team:** The Triad Initiative (CSC 106 · ABJI1 & BLDR1)  
**Baseline:** Module 10 Style Guide & Module 9 Refined HLD v2.0

---

## 1. Language & Stack
- **Frontend:** JavaScript (ES2022+ ESM) with React 19 (JSX) on Node.js 20 LTS and Vite
- **Styling:** Tailwind CSS v4 + DaisyUI v5
- **Backend / BaaS:** Supabase (PostgreSQL 15+ SQL, Auth with TOTP `aal2`, Realtime, Row-Level Security)
- **Offline Persistence:** Browser IndexedDB (`ScankotoDB`) + Workbox Service Worker (`vite-plugin-pwa`)
- **Reporting:** SheetJS (`xlsx`) client-side workbook generation

## 2. Naming Conventions
- **React Components & Views:** `PascalCase` (e.g., `AttendanceScanner.jsx`, `Dashboard.jsx`, `StudentPortal.jsx`)
- **Functions, Variables & IndexedDB Stores:** `camelCase` (e.g., `syncPendingRecords`, `attendanceLogs`, `syncStatus`)
- **Constants:** `UPPER_SNAKE_CASE` (e.g., `SCAN_COOLDOWN_MS = 15000`)
- **PostgreSQL Tables & Columns:** `snake_case` (e.g., `event_roster`, `attendance_logs`, `min_duration_minutes`)

## 3. Formatting
- 2-space indentation, single quotes (`'`) for JS strings, double quotes (`"`) for JSX attributes, semicolons required, LF line endings, and `oxlint` (`npm run lint`) passing with zero errors.

## 4. Structure & Layering
- `src/components/` — Presentation views and UI shells (`AttendanceScanner.jsx`, `Dashboard.jsx`, `StudentPortal.jsx`, `Login.jsx`, `ProtectedRoute.jsx`, `Layout.jsx`, `BrandLogo.jsx`)
- `src/contexts/` — Auth state & TOTP `aal1`/`aal2` context (`AuthContext.jsx`)
- `src/utils/` — Core persistence, sync, and export utilities (`db.js`, `sync.js`, `export.js`, `supabaseClient.js`)
- `supabase/` — SQL schema migrations and RLS policies

## 5. Error Handling & Offline Safety
- Never fail silently or drop offline scans. Wrap `navigator.mediaDevices.getUserMedia`, IndexedDB (`ScankotoDB`), and Supabase HTTPS calls in `try/catch`.
- Queue failed network writes locally as `syncStatus = 'pending'` (`NFR-03`).
- Reject malformed student IDs (`2XX-XXXXXX`) or rapid duplicate scans within the cooldown window (`BR-03`).

## 6. Comments & Docstrings
- Document exported functions and modules with JSDoc (`/** ... */`) specifying `@param`, `@returns`, and traced SRS/HLD IDs where applicable.
- Use inline `//` comments to explain non-obvious domain logic (e.g., same-day calendar pairing, earliest Check-In / latest Check-Out reconciliation, `aal2` MFA guards).
