# SCANKOTO — Portfolio Missing Sections

> **Project:** SCANKOTO — Offline-First Progressive Web Application for Event Attendance Tracking  
> **Team:** The Triad Initiative (CSC 106 · ABJI1 & BLDR1)  
> **Repository:** https://github.com/windylyswifts/SCANKOTO (`main @ 7f52e22`)  
> **Live Deployment:** https://scankoto.vercel.app

---

## Part 6: Phase 5 – Testing and Quality (Lab Worksheet 11)

### 6.1 Test Plan & Strategy
This Test Plan defines the verification and validation strategy for SCANKOTO prior to live deployment for Caraga State University – Information System Society (CSU-ISS) and League of Campus Organizations (LCO) events. Testing covers optical QR and manual student ID scanning (`2XX-XXXXXX`), per-event offline roster caching and scan queueing in IndexedDB (`ScankotoDB`), automatic background cloud synchronization and timestamp reconciliation (`src/utils/sync.js`), same-day Check-In/Check-Out minimum duration validation (`min_duration_minutes`), event locking/archiving, mandatory TOTP two-factor authentication (`aal2` via `AuthContext.jsx` and `ProtectedRoute.jsx`), PostgreSQL Row-Level Security (RLS), privacy-scoped student portal lookups (`/portal/:eventId` in `StudentPortal.jsx`), and two-tier LCO `.xlsx` clearance report exports (`src/utils/export.js`).

- **Browser & Device Scope:** Android 14 (Chrome 128, v100+), iPhone 13 iOS 17.5 (Safari 17, v15+), and Windows 11 (Chrome 128 & Edge) over HTTPS on Vercel.
- **Test Levels & Techniques:**
  - **Unit:** Equivalence Partitioning (EP), Boundary Value Analysis (BVA), and White-Box Branch Coverage on `AttendanceScanner.jsx` (`/^2\d{2}-\d{6}$/`, 15s cooldown), `sync.js` (`isSameCalendarDay`), and `export.js`.
  - **Integration:** Interface & State Transition Testing and Fault Injection across `AttendanceScanner.jsx`, `db.js` (`ScankotoDB`), `sync.js`, `AuthContext.jsx`/`ProtectedRoute.jsx` (`aal2`), and Supabase RLS.
  - **System:** End-to-End Scenario & Performance/Volume Testing (260-record offline queue durability, `< 3s` decode, `< 1s` feedback).
  - **Acceptance:** User Story & Clearance Rule Walkthroughs for CSU-ISS officers, LCO validators, and student portal lookups.

### 6.2 Risk Ranking Matrix

| Area | Likelihood | Impact | Priority | Test Emphasis |
| :--- | :--- | :--- | :--- | :--- |
| Offline IndexedDB Queue (`ScankotoDB`) & Cloud Sync Reconciliation (`sync.js`) | High | High | **Critical** | Airplane Mode dropouts, 260-scan batches, multi-device out-of-order syncs, same-day midnight pairing guards (`NFR-03`, `FR-03`). |
| Same-Day Duration Calculation, Overnight Voiding & 15s Cooldown Guard | Medium | High | **High** | Unit tests using EP, BVA, and white-box branch coverage on edge timestamps and regex validation (`FR-04`, `BR-02`, `BR-03`). |
| TOTP 2FA (`aal2`) & PostgreSQL Row-Level Security (RLS) Lockdown | Low | High | **High** | Security integration tests verifying unauthenticated users, `aal1` sessions, and `viewer` roles cannot mutate `events` or `event_roster` (`NFR-05`, `NFR-06`). |
| HTML5 Camera QR Scanning, Mobile PWA Shell & Branding Assets | Medium | Medium | **Medium** | Field system & acceptance testing on Android Chrome and iOS Safari under low lighting, manual ID fallback, and offline Workbox reload (`FR-01`, `NFR-01`). |
| Single-Sheet Two-Tier LCO `.xlsx` Clearance Export (`export.js`) | Low | Medium | **Low** | Acceptance verification of Cleared vs. Pending stacked table accuracy and same-day minute totals (`FR-05`, `BR-07`). |

### 6.3 Formal Test Cases (`TC-01` to `TC-15`)

| ID | Level | Title / Focus | Traced Req. | Preconditions | Input / Steps | Expected Result | Run 1 (`255b040`) | Run 2 (`7f52e22`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | Unit | Valid/Invalid CSU ID Regex | `BR-05`, `FR-01` | Scanner validator loaded | Validate `231-012345`, `241-00098` vs. `231-01234`, `CSU-12345`, `23-123` | Accepts `2XX-XXXXXX`; rejects malformed IDs | Pass | Pass |
| **TC-02** | Unit | 15s Cooldown Boundary | `BR-03`, `FR-01` | Student `231-00101` scanned at `t = 0.0s` | Re-scan at `t = 14.9s`, then at `t = 15.0s` | `14.9s` blocked with cooldown toast; `15.0s` accepted | Pass | Pass |
| **TC-03** | Unit | Same-Day Duration BVA | `FR-04`, `BR-02` | `min_duration_minutes = 60` | Evaluate 59m, 60m, 61m, and `null` Check-Out | 59m Incomplete; 60m/61m Completed/Valid; `null` Checked-In | Pass | Pass |
| **TC-04** | Unit | Overnight Open Check-In Guard | `FR-03`, `FR-04`, `BR-02` | Open Check-In Nov 23 08:00 PM | Scan `231-00105` Nov 24 08:30 AM and run `syncPendingRecords()` | `isSameCalendarDay()` voids Nov 23 Check-In; logs fresh Nov 24 Check-In | **FAIL (`DF-01`)** | Pass |
| **TC-05** | Integration | Offline IndexedDB Persistence | `FR-02`, `NFR-03` | Browser offline; roster cached | Scan 5 roster students + 1 unregistered (`231-99999`) | 5 saved (`pending`), 1 flagged `Anomaly / Not on Masterlist` | Pass | Pass |
| **TC-06** | Integration | Sync Fault Injection Retry | `FR-03`, `AD-03` | Pending rows in `ScankotoDB` | Mock Supabase 503 on 1st `syncPendingRecords()`, allow 2nd | 1st retains `pending` (0% loss); 2nd syncs and marks `synced` | Pass | Pass |
| **TC-07** | Integration | `aal2` TOTP & RLS Lockdown | `BR-04`, `NFR-05`, `NFR-06` | Officer at `aal1` or `viewer` role | Access `/dashboard`; run SQL INSERT/UPDATE on `events`/`event_roster` | `ProtectedRoute` redirects `aal1`; RLS rejects with `42501` | **FAIL (`DF-02`)** | Pass |
| **TC-08** | Integration | Levenshtein Fuzzy Lookup | `AD-04`, `FR-01` | Manual fallback active | Enter `231-0012` (1-edit distance from `231-00120`) | Renders `"Did you mean: 231-00120?"` scoped to active roster | Pass | Pass |
| **TC-09** | System | Offline Field Scan Speed | `FR-01`, `NFR-02`, `NFR-04` | Android Chrome in Airplane Mode | Pre-cache roster; scan 10 printed QR badges | Decodes `< 1.5s` (`< 3s` target); card + chime `< 0.5s` (`< 1s` target) | Pass | Pass |
| **TC-10** | System | 260-Record Multi-Device Sync | `NFR-03`, `FR-03` | 2 offline devices | Queue 260 scans (incl. out-of-order Check-Out before Check-In), reload, reconnect | All 260 survive reload; `syncPendingRecords()` merges earliest Check-In & latest Check-Out | **FAIL (`DF-03`)** | Pass |
| **TC-11** | System | iOS Safari & PWA Shell | `NFR-01`, `FR-01` | iPhone 13 iOS 17.5 Safari & Android | Open `/scan/:eventId`, verify logo offline, grant camera, scan | `BrandLogo` SVG & `<video>` viewfinder initialize without 0px collapse | **FAIL (`DF-04`)** | Pass |
| **TC-12** | System | Event Lock Enforcement | `BR-01`, `FR-04` | `is_locked = true` in `ManageEvents.jsx` | Attempt QR scan on `/scan/:eventId` | Blocks write and displays `"Event Locked by Organizer"` | Pass | Pass |
| **TC-13** | Acceptance | Officer Lifecycle & Audit Override | `US-01`, `US-04`, `BR-06` | Officer authenticated (`aal2`) | Create event, import 50-student `.xlsx`, scan, override 1 record | Event/roster persist; override updates `attendance_logs` & KPIs | Pass | Pass |
| **TC-14** | Acceptance | Dashboard KPIs & `.xlsx` Export | `US-06`, `FR-05`, `BR-07` | Test scans completed | Verify live KPIs; click `"Export Clearance (.xlsx)"` | Stacked `CLEARED STUDENTS` & `PENDING / NOT CLEARED` tables accurate | **FAIL (`DF-05`)** | Pass *(Deferred noted)* |
| **TC-15** | Acceptance | Public Student Portal Lookup | `US-05`, `FR-06`, `BR-04` | No admin login | Open `/portal/:eventId`, query `231-00105` | Displays only queried student's times/status; full roster hidden | Pass | Pass |

### 6.4 Defect Reports (`DF-01` to `DF-05`)

- **DF-01 (High · P1) — Overnight open Check-In paired with next-morning scan as an invalid multi-day Check-Out**  
  - *Linked Test/Req:* `TC-04` (`FR-03`, `FR-04`, `BR-02`) | *Baseline:* `main @ 255b040`  
  - *Resolution:* **Closed.** Implemented `isSameCalendarDay()` boundary guard and prior-day open Check-In voiding in `src/utils/sync.js` and `AttendanceScanner.jsx` (PR #3 / PR #6, merge commit `9963883`).
- **DF-02 (High · P1) — Unverified `aal1` officer sessions and `viewer` roles able to mutate `event_roster` and `events` via direct PostgREST calls**  
  - *Linked Test/Req:* `TC-07` (`BR-04`, `NFR-05`, `NFR-06`) | *Baseline:* `main @ 255b040`  
  - *Resolution:* **Closed.** Enforced `aal2` TOTP guard in `ProtectedRoute.jsx` and tightened PostgreSQL RLS policies across `events`, `event_access`, and `event_roster` while keeping field scanner inserts open on `attendance_logs` (PR #2 / PR #8, merge commit `ed7a96c`).
- **DF-03 (High · P1) — Out-of-order multi-device offline sync overwrites earlier Check-In with later Check-Out**  
  - *Linked Test/Req:* `TC-10` (`NFR-03`, `FR-03`) | *Baseline:* `main @ 255b040`  
  - *Resolution:* **Closed.** Updated `syncPendingRecords()` in `src/utils/sync.js` to chronologically sort same-day timestamps per student and verify sequential 260-record batch delivery before marking `synced` (PR #6 `9963883` / PR #7 / PR #8 `ed7a96c` & `main @ 7f52e22`).
- **DF-04 (Medium · P2) — iOS Safari QR viewfinder collapses to 0px height and PWA header logo fails to render offline**  
  - *Linked Test/Req:* `TC-11` (`NFR-01`, `FR-01`) | *Baseline:* `main @ 255b040`  
  - *Resolution:* **Closed.** Replaced external logo with inline `BrandLogo.jsx` SVG (PR #7 `63ad032`) and added `aspect-square min-h-[280px]` + `playsInline` attributes in `AttendanceScanner.jsx` (PR #8 `ed7a96c`).
- **DF-05 (Low · P3) — LCO `.xlsx` clearance export omits individual Check-In/Check-Out audit timestamp columns alongside Total Minutes**  
  - *Linked Test/Req:* `TC-14` (`US-06`, `FR-05`, `BR-07`) | *Baseline:* `main @ 255b040`  
  - *Resolution:* **Deferred to v1.1.** Core 4-column LCO clearance format (`NO`, `ID NUMBER`, `FULL NAME`, `TOTAL MINUTES`) satisfies `BR-07`; adding optional Asia/Manila Check-In/Check-Out audit columns is logged for v1.1.

### 6.5 Retest, Regression Suite & Quality Summary
- **Run 1 (`main @ 255b040`):** 10/15 Passed (**66.7%**), 5 Failed (`DF-01`–`DF-05`), 3 High defects open.
- **Run 2 (`main @ 7f52e22`):** 4 retests (`TC-04`, `TC-07`, `TC-10`, `TC-11`) + 10 regression cases (`TC-01`–`TC-03`, `TC-05`, `TC-06`, `TC-08`, `TC-09`, `TC-12`, `TC-13`, `TC-15`) + 1 deferred check (`TC-14`) = **14/15 Passed (93.3%, 100% excluding low-severity deferred `DF-05`)**, **0 Critical/High defects open**, **100% SRS requirement coverage**.
- **Release Recommendation:** **Ready with minor conditions** for live CSU-ISS and LCO deployment at `https://scankoto.vercel.app`.

---

## Part 9: Limitations and Recommendations

### 9.1 Known Engineering Limitations
1. **Unified Scanner & Offline Queue UI (`HLD v2.0 Finding F6`):** `AttendanceScanner.jsx` currently combines optical QR capture, manual `2XX-XXXXXX` fallback, and the offline pending-sync status badge/drawer in a single component.
2. **`.xlsx` Export Audit Columns (`DF-05`):** `src/utils/export.js` generates the 4-column stacked clearance tables (`NO`, `ID NUMBER`, `FULL NAME`, `TOTAL MINUTES`) without dedicated Check-In/Check-Out timestamp columns.
3. **Eventual Network Connectivity (`AD-05`):** Offline scanning devices must eventually reconnect to Wi-Fi or cellular data to synchronize queued `ScankotoDB` records to Supabase PostgreSQL.
4. **Host Camera Hardware Dependency (`AD-01`):** Optical QR scanning requires a functional camera with HTTPS `getUserMedia` permissions (mitigated by the manual `2XX-XXXXXX` ID fallback and Levenshtein fuzzy lookup).
5. **No Direct CSU SIS Write-Back:** Student rosters are imported per event via `.csv`/`.xlsx` files; there is no direct API integration with the CSU Registrar Student Information System.

### 9.2 Prioritized Recommendations
- **v1.1 (Short-Term):**
  1. Add optional Asia/Manila Check-In and Check-Out audit timestamp columns to `src/utils/export.js` (`DF-05`).
  2. Extract the offline sync queue diagnostics drawer from `AttendanceScanner.jsx` into a standalone sub-view (`HLD v2.0 Finding F6`) after field usability feedback.
  3. Add automated Vitest + Playwright CI checks to GitHub Actions on pull requests to `main`.
- **v2.0 (Long-Term):**
  1. Integrate automated SMTP/Edge Function email dispatch for LCO clearance reports.
  2. Explore read-only CSU Registrar SIS / LDAP roster synchronization under institutional data-sharing agreements (RA 10173).
