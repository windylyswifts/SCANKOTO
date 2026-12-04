import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { Scanner } from '@yudiel/react-qr-scanner';
import { supabase, isSupabaseConfigured } from '../utils/supabaseClient';
import {
  saveAttendanceLog,
  updateAttendanceLog,
  getPendingLogs,
  getStudentAttendanceRecord,
  cacheEventData,
  getEventCacheStatus,
  getLocalEvent,
  getLocalStudent
} from '../utils/db';
import { syncPendingRecords } from '../utils/sync';

const COOLDOWN_MS = 300000; // 5 minutes
const POST_DISMISS_GRACE_MS = 2000; // 2s grace window after closing modal so lingering QR frames don't self-throttle
const BACKGROUND_CACHE_STALE_MS = 60000; // Minimum 60s between automatic background roster refreshes

const isSameCalendarDay = (tsA, tsB) => {
  const dateA = new Date(tsA);
  const dateB = new Date(tsB);
  return (
    dateA.getFullYear() === dateB.getFullYear() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getDate() === dateB.getDate()
  );
};

let sharedAudioCtx = null;

const triggerBeep = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume();
    }

    const oscillator = sharedAudioCtx.createOscillator();
    const gainNode = sharedAudioCtx.createGain();

    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, sharedAudioCtx.currentTime);
    gainNode.gain.setValueAtTime(0.5, sharedAudioCtx.currentTime);

    oscillator.connect(gainNode);
    gainNode.connect(sharedAudioCtx.destination);

    oscillator.start();
    oscillator.stop(sharedAudioCtx.currentTime + 0.15);
  } catch (error) {
    console.error('Native audio failed to play:', error);
  }
};

const formatDisplayTime = (epochMs, includeSeconds = false) =>
  new Date(epochMs).toLocaleTimeString('en-US', {
    hour12: true,
    hour: 'numeric',
    minute: 'numeric',
    ...(includeSeconds ? { second: 'numeric' } : {})
  });

const AttendanceScanner = () => {
  const { eventId } = useParams();
  const navigate = useNavigate();

  const [activeEvent] = useState(() => {
    if (eventId) {
      localStorage.setItem('scankoto_active_event', eventId);
      return eventId;
    }
    return localStorage.getItem('scankoto_active_event') || 'unknown-event';
  });

  const [facingMode, setFacingMode] = useState('environment');
  const [isScanning, setIsScanning] = useState(true);
  const [isEventEnded, setIsEventEnded] = useState(false);
  const [scanResult, setScanResult] = useState(null);

  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [manualId, setManualId] = useState('');

  const [networkStatus, setNetworkStatus] = useState(
    navigator.onLine && isSupabaseConfigured ? 'online' : 'offline'
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);

  // Automatic Offline Cache State
  const [isCaching, setIsCaching] = useState(false);
  const [isInitialCacheBlocking, setIsInitialCacheBlocking] = useState(false);
  const [cachedStudentCount, setCachedStudentCount] = useState(null);
  const [cacheNotice, setCacheNotice] = useState('');

  // Synchronous refs for instant O(1) scan decisions without network waits
  const scannedIdsRef = useRef({});
  const isProcessingRef = useRef(false);
  const isCachingRef = useRef(false);
  const lastCacheSyncAtRef = useRef(0);
  const eventMetaRef = useRef({ min_duration_minutes: 0, end_time: null });
  const activeResultRef = useRef(null);
  const lastRenderedResultRef = useRef(null);
  const lastDismissedRef = useRef({ key: '', at: 0 });

  if (scanResult) {
    lastRenderedResultRef.current = scanResult;
  }

  const refreshPendingCount = useCallback(async () => {
    try {
      const logs = await getPendingLogs();
      setPendingCount(logs.length);
    } catch (err) {
      console.error('Failed to read pending logs:', err);
    }
  }, []);

  const triggerBackgroundSync = useCallback(() => {
    if (!navigator.onLine || !isSupabaseConfigured) return;
    setIsSyncing(true);
    syncPendingRecords()
      .catch(() => {})
      .finally(() => {
        setIsSyncing(false);
        refreshPendingCount();
      });
  }, [refreshPendingCount]);

  const applyEventMetadata = useCallback((eventRecord) => {
    if (!eventRecord) return;
    eventMetaRef.current = {
      min_duration_minutes: eventRecord.min_duration_minutes ?? 0,
      end_time: eventRecord.end_time ?? null
    };
    if (eventRecord.end_time && new Date() > new Date(eventRecord.end_time)) {
      setIsEventEnded(true);
    }
  }, []);

  const syncOfflineCache = useCallback(
    async ({ blocking = false, manual = false } = {}) => {
      if (activeEvent === 'unknown-event' || isCachingRef.current) return;

      if (!navigator.onLine || !isSupabaseConfigured) {
        if (manual) {
          setCacheNotice('Offline — using existing local cache.');
        }
        return;
      }

      if (!blocking && !manual && Date.now() - lastCacheSyncAtRef.current < BACKGROUND_CACHE_STALE_MS) {
        return;
      }

      isCachingRef.current = true;
      setIsCaching(true);
      if (blocking) setIsInitialCacheBlocking(true);
      if (manual) setCacheNotice('');

      try {
        const result = await cacheEventData(activeEvent);
        if (result.success) {
          lastCacheSyncAtRef.current = Date.now();
          setNetworkStatus('online');
          setCachedStudentCount(result.count);
          applyEventMetadata(result.event);
          if (manual) {
            setCacheNotice(`Synced ${result.count} roster records.`);
          }
        } else {
          setNetworkStatus('offline');
          if (manual) {
            setCacheNotice(result.error?.message || 'Offline — using local cache.');
          }
        }
      } finally {
        isCachingRef.current = false;
        setIsCaching(false);
        setIsInitialCacheBlocking(false);
      }
    },
    [activeEvent, applyEventMetadata]
  );

  // 1. Automatic Cache Hydration, Reconnect Sync & Tab Wake Refresh
  useEffect(() => {
    let isMounted = true;

    const initializeCacheAndSync = async () => {
      if (activeEvent === 'unknown-event') return;

      try {
        const status = await getEventCacheStatus(activeEvent);
        if (!isMounted) return;

        if (status.isCached) {
          setCachedStudentCount(status.count);
          applyEventMetadata(status.event);
          if (status.event?.cachedAt) {
            lastCacheSyncAtRef.current = status.event.cachedAt;
          }
          if (navigator.onLine && isSupabaseConfigured) {
            syncOfflineCache({ blocking: false });
          }
        } else if (navigator.onLine && isSupabaseConfigured) {
          await syncOfflineCache({ blocking: true });
        } else {
          setCachedStudentCount(0);
          setCacheNotice('Offline & uncached — connect once to load roster.');
        }
      } catch (err) {
        console.error('Initial cache check failed:', err);
        if (isMounted) setIsInitialCacheBlocking(false);
      }
    };

    initializeCacheAndSync();

    const handleOnline = async () => {
      if (isSupabaseConfigured) setNetworkStatus('online');
      setCacheNotice('');
      triggerBackgroundSync();
      await syncOfflineCache({ blocking: false });
    };

    const handleOffline = () => setNetworkStatus('offline');
    const handleDbUpdate = () => refreshPendingCount();
    const handleReachability = (e) => {
      setNetworkStatus(e.detail?.reachable ? 'online' : 'offline');
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        syncOfflineCache({ blocking: false });
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('db-updated', handleDbUpdate);
    window.addEventListener('sync-reachability', handleReachability);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    if (navigator.onLine && isSupabaseConfigured) {
      triggerBackgroundSync();
    } else {
      refreshPendingCount();
    }

    return () => {
      isMounted = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('db-updated', handleDbUpdate);
      window.removeEventListener('sync-reachability', handleReachability);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeEvent, applyEventMetadata, refreshPendingCount, syncOfflineCache, triggerBackgroundSync]);

  // 2. Event Lock Status & Realtime Subscription
  useEffect(() => {
    if (activeEvent === 'unknown-event') return;

    const loadLocalEventMeta = async () => {
      try {
        const localEvent = await getLocalEvent(activeEvent);
        if (localEvent) applyEventMetadata(localEvent);
      } catch (err) {
        console.error('Local event metadata lookup failed:', err);
      }
    };

    loadLocalEventMeta();

    if (!navigator.onLine || !isSupabaseConfigured) return;

    const channel = supabase
      .channel(`public:events:status:${activeEvent}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'events',
          filter: `event_id=eq.${activeEvent}`
        },
        (payload) => {
          if (payload.new) applyEventMetadata(payload.new);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [activeEvent, applyEventMetadata]);

  // 3. Ensure canonical /scan/:eventId URL
  useEffect(() => {
    if (activeEvent !== 'unknown-event' && !eventId) {
      navigate(`/scan/${activeEvent}`, { replace: true });
    }
  }, [activeEvent, eventId, navigate]);

  // 4. Hydrate persisted 5-minute scan cooldowns
  useEffect(() => {
    const storedCooldowns = localStorage.getItem('scankoto_cooldowns');
    if (!storedCooldowns) return;

    try {
      const parsed = JSON.parse(storedCooldowns);
      const now = Date.now();
      const validEntries = {};
      for (const key in parsed) {
        if (now - parsed[key] < COOLDOWN_MS) {
          validEntries[key] = parsed[key];
        }
      }
      scannedIdsRef.current = validEntries;
      localStorage.setItem('scankoto_cooldowns', JSON.stringify(validEntries));
    } catch (error) {
      console.error('Failed to parse stored cooldowns:', error);
    }
  }, []);

  // 5. Instant Local-First Student Lookup (< 2ms, zero network blocking)
  const resolveStudentInfoLocal = async (studentIdClean) => {
    try {
      const localStudent = await getLocalStudent(studentIdClean);
      if (
        localStudent?.full_name &&
        localStudent.qr_hash !== 'anomaly' &&
        localStudent.cachedEventId === activeEvent
      ) {
        return { studentName: localStudent.full_name, isAnomaly: false };
      }
    } catch (err) {
      console.error('Local student lookup error:', err);
    }

    return { studentName: 'Unknown Student', isAnomaly: true };
  };

  const presentResultModal = (payload) => {
    activeResultRef.current = payload;
    lastRenderedResultRef.current = payload;
    setScanResult(payload);
    setIsManualModalOpen(false);
    setManualId('');
  };

  const processAttendance = async (scannedStudentId, source = 'camera') => {
    const studentIdClean = scannedStudentId.trim();
    if (
      !studentIdClean ||
      isEventEnded ||
      isInitialCacheBlocking ||
      isProcessingRef.current ||
      activeResultRef.current
    ) {
      return;
    }

    const now = Date.now();
    const cooldownKey = `${activeEvent}:${studentIdClean}`;

    // Silently ignore lingering camera frames right after the user clicks "Scan Next"
    if (
      source === 'camera' &&
      lastDismissedRef.current.key === cooldownKey &&
      now - lastDismissedRef.current.at < POST_DISMISS_GRACE_MS
    ) {
      return;
    }

    isProcessingRef.current = true;

    try {
      triggerBeep();
      setIsScanning(false);

      const lastScanTime =
        scannedIdsRef.current[cooldownKey] || scannedIdsRef.current[studentIdClean];

      if (lastScanTime && now - lastScanTime < COOLDOWN_MS) {
        presentResultModal({
          type: 'Throttled',
          studentId: studentIdClean,
          studentName: 'N/A',
          timestamp: formatDisplayTime(now, true),
          badgeColor: 'bg-amber-50 text-amber-600',
          isDuplicate: true,
          message: 'Scan throttled. Please wait 5 minutes between scans.'
        });
        return;
      }

      // Stamp cooldown before async I/O so no concurrent trigger can slip through
      scannedIdsRef.current[cooldownKey] = now;
      localStorage.setItem('scankoto_cooldowns', JSON.stringify(scannedIdsRef.current));

      const [{ studentName, isAnomaly }, existingLog] = await Promise.all([
        resolveStudentInfoLocal(studentIdClean),
        getStudentAttendanceRecord(activeEvent, studentIdClean)
      ]);

      let resultPayload = {};
      let shouldQueueSync = false;
      const formattedTime = formatDisplayTime(now, false);

      // Midnight Cutoff: Any unclosed check-in from a previous calendar day expires at 12:00 AM
      const existingCheckInTime = existingLog
        ? existingLog.checkInTime || existingLog.timestamp
        : null;
      const isExpiredPriorDayCheckIn = Boolean(
        existingLog &&
          !existingLog.checkOutTime &&
          existingCheckInTime &&
          !isSameCalendarDay(existingCheckInTime, now)
      );

      if (!existingLog || isExpiredPriorDayCheckIn) {
        const initialStatus = isAnomaly ? 'Anomaly / Not on Masterlist' : 'Checked-In';
        const freshLogPayload = {
          studentId: studentIdClean,
          studentName,
          eventId: activeEvent,
          timestamp: now,
          checkInTime: now,
          checkOutTime: null,
          durationMinutes: 0,
          status: initialStatus,
          syncStatus: 'pending'
        };

        if (existingLog?.id != null) {
          await updateAttendanceLog({ ...existingLog, ...freshLogPayload });
        } else {
          await saveAttendanceLog(freshLogPayload);
        }

        shouldQueueSync = true;
        resultPayload = {
          type: 'Check-In',
          studentId: studentIdClean,
          studentName,
          timestamp: formattedTime,
          status: initialStatus,
          badgeColor: isAnomaly ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-emerald-600',
          message: isAnomaly
            ? 'Warning: ID not found on masterlist. Allowed as Anomaly.'
            : 'Initial Check-In Logged'
        };
      } else if (!existingLog.checkOutTime) {
        const checkInTime = existingCheckInTime;
        const elapsedMs = Math.max(0, now - checkInTime);
        const elapsedMinutes = Math.floor(elapsedMs / 60000);
        const minDurationMinutes = eventMetaRef.current.min_duration_minutes || 0;

        let finalStatus = '';
        let badgeColor = '';
        let message = '';

        if (isAnomaly) {
          finalStatus = 'Anomaly / Checked-Out';
          badgeColor = 'bg-rose-50 text-rose-600';
          message = 'Anomaly Check-Out Logged. Manual review required by host.';
        } else {
          const isValid = elapsedMinutes >= minDurationMinutes;
          finalStatus = isValid ? 'Completed / Valid' : 'Incomplete / Invalid';
          badgeColor = isValid ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600';
          message = isValid
            ? `Check-Out Validated (${elapsedMinutes}m / ${minDurationMinutes}m required)`
            : `Early Check-Out (${elapsedMinutes}m / ${minDurationMinutes}m required)`;
        }

        const resolvedName =
          existingLog.studentName && existingLog.studentName !== 'Unknown Student'
            ? existingLog.studentName
            : studentName;

        await updateAttendanceLog({
          ...existingLog,
          studentName: resolvedName,
          checkInTime,
          checkOutTime: now,
          durationMinutes: elapsedMinutes,
          status: finalStatus,
          syncStatus: 'pending'
        });

        shouldQueueSync = true;
        resultPayload = {
          type: 'Check-Out',
          studentId: studentIdClean,
          studentName: resolvedName,
          timestamp: formattedTime,
          status: finalStatus,
          elapsedMinutes,
          minDurationMinutes,
          badgeColor,
          message
        };
      } else {
        resultPayload = {
          type: 'Completed',
          studentId: studentIdClean,
          studentName: existingLog.studentName || studentName,
          timestamp: formattedTime,
          status: existingLog.status || 'Completed',
          badgeColor: 'bg-sky-50 text-sky-600',
          message: 'Student has already completed Check-In & Check-Out for this event.'
        };
      }

      // Present modal immediately (< 15ms); sync to Supabase asynchronously in the background
      presentResultModal(resultPayload);

      if (shouldQueueSync && navigator.onLine && isSupabaseConfigured) {
        triggerBackgroundSync();
      }
    } finally {
      isProcessingRef.current = false;
    }
  };

  const handleManualSubmit = () => {
    if (manualId.trim() !== '') {
      processAttendance(manualId.trim(), 'manual');
    }
  };

  const resetScanner = () => {
    const closingResult = activeResultRef.current;
    if (closingResult?.studentId) {
      lastDismissedRef.current = {
        key: `${activeEvent}:${closingResult.studentId}`,
        at: Date.now()
      };
    }

    activeResultRef.current = null;
    setScanResult(null);
    if (!isEventEnded) setIsScanning(true);
  };

  const toggleCamera = () => {
    setFacingMode((prevMode) => (prevMode === 'environment' ? 'user' : 'environment'));
  };

  const displayResult = scanResult || lastRenderedResultRef.current;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 text-slate-900">
      <div className="w-full max-w-md bg-white shadow-sm border border-slate-200/90 rounded-3xl p-6 relative overflow-hidden">
        {/* Top Terminal Header */}
        <div className="w-full flex justify-between items-center mb-4">
          <div className="text-left">
            <div className="flex items-center gap-2">
              <h2 className="text-xl font-bold text-slate-900 tracking-tight">SCANKOTO</h2>
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                  networkStatus === 'online'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-rose-50 text-rose-700 border-rose-200'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    networkStatus === 'online' ? 'bg-emerald-500' : 'bg-rose-600'
                  }`}
                />
                {networkStatus.toUpperCase()}
              </span>
            </div>

            {pendingCount > 0 && (
              <div className="mt-1">
                <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                  {isSyncing && <span className="loading loading-spinner loading-xs mr-1"></span>}
                  {pendingCount} QUEUED FOR SYNC
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={toggleCamera}
            className="btn btn-sm btn-circle bg-slate-100 hover:bg-slate-200 text-slate-800 border-none"
            title="Switch Camera"
            disabled={!isScanning || isEventEnded || isInitialCacheBlocking}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>

        {/* Automatic Offline Roster Cache Status */}
        <div className="w-full mb-4 bg-slate-50 px-3.5 py-2.5 rounded-2xl border border-slate-200/80 flex items-center justify-between gap-2">
          <div className="text-left overflow-hidden">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono uppercase tracking-wider font-semibold text-slate-400">
                Offline Cache
              </span>
              {cachedStudentCount > 0 && !isCaching && (
                <span className="text-[9px] font-mono font-bold uppercase px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                  AUTO-READY
                </span>
              )}
            </div>
            <span className="text-xs font-medium text-slate-700 block truncate">
              {isCaching
                ? 'Syncing session roster...'
                : cachedStudentCount !== null
                ? `${cachedStudentCount} valid roster records cached`
                : 'Preparing offline cache...'}
            </span>
            {cacheNotice && (
              <span className="text-[10px] font-mono text-slate-500 block truncate mt-0.5">
                {cacheNotice}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => syncOfflineCache({ blocking: false, manual: true })}
            disabled={isCaching || networkStatus === 'offline' || isEventEnded}
            className="btn btn-xs bg-slate-900 hover:bg-slate-800 text-white border-none rounded-lg font-mono flex-shrink-0"
          >
            {isCaching ? <span className="loading loading-spinner loading-xs"></span> : 'REFRESH'}
          </button>
        </div>

        {/* Optical Viewfinder Frame (kept mounted via paused={!isScanning} for 0ms camera resume) */}
        <div className="w-full aspect-square rounded-2xl overflow-hidden border border-slate-200 bg-slate-950 relative flex items-center justify-center">
          <span className="pointer-events-none absolute top-3 left-3 z-10 w-5 h-5 border-t-2 border-l-2 border-white/75 rounded-tl-xs" />
          <span className="pointer-events-none absolute top-3 right-3 z-10 w-5 h-5 border-t-2 border-r-2 border-white/75 rounded-tr-xs" />
          <span className="pointer-events-none absolute bottom-3 left-3 z-10 w-5 h-5 border-b-2 border-l-2 border-white/75 rounded-bl-xs" />
          <span className="pointer-events-none absolute bottom-3 right-3 z-10 w-5 h-5 border-b-2 border-r-2 border-white/75 rounded-br-xs" />

          {isEventEnded ? (
            <div className="text-white flex flex-col items-center text-center p-6">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 mb-3 text-rose-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
              <h3 className="font-bold text-lg mb-1">Session Locked</h3>
              <p className="text-xs text-slate-400">Scanning has been disabled by the host.</p>
            </div>
          ) : isInitialCacheBlocking ? (
            <div className="text-slate-200 flex flex-col items-center text-center p-6">
              <span className="loading loading-spinner loading-md text-emerald-400 mb-3"></span>
              <h3 className="font-bold text-sm mb-1">Caching Session Roster</h3>
              <p className="text-[11px] font-mono text-slate-400">
                Securing offline masterlist before enabling scanner...
              </p>
            </div>
          ) : (
            <Scanner
              paused={!isScanning}
              onScan={(detectedCodes) => {
                let scannedText = null;
                if (Array.isArray(detectedCodes) && detectedCodes.length > 0 && detectedCodes[0].rawValue) {
                  scannedText = detectedCodes[0].rawValue;
                } else if (typeof detectedCodes === 'string') {
                  scannedText = detectedCodes;
                }
                if (scannedText) processAttendance(scannedText, 'camera');
              }}
              onError={(error) => console.error(error?.message)}
              constraints={{ facingMode }}
              components={{ audio: false, onOff: true, finder: true }}
            />
          )}
        </div>

        {/* Manual Fallback Button */}
        <div className="w-full mt-5">
          <button
            type="button"
            className="btn bg-slate-900 hover:bg-slate-800 text-white border-none w-full rounded-xl font-semibold text-sm shadow-2xs"
            onClick={() => setIsManualModalOpen(true)}
            disabled={!isScanning || isEventEnded || isInitialCacheBlocking}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 mr-1.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
            Enter ID Manually
          </button>
        </div>

        <div className="mt-4 text-center">
          <span className="text-[11px] text-slate-400 font-mono">SESSION // {activeEvent}</span>
        </div>
      </div>

      {/* Scan Verification Feedback Modal */}
      <dialog className={`modal modal-bottom sm:modal-middle ${scanResult ? 'modal-open' : ''}`}>
        <div
          className={`modal-box text-center rounded-3xl border border-slate-200 bg-white ${
            displayResult?.isDuplicate ? 'animate-scan-reject' : 'animate-scale-in'
          }`}
        >
          <div
            className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4 ${
              displayResult?.badgeColor || 'bg-amber-50 text-amber-600'
            }`}
          >
            {displayResult?.isDuplicate ? (
              <svg xmlns="http://www.w3.org/2000/svg" className="h-7 w-7" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            ) : (
              <svg xmlns="http://www.w3.org/2000/svg" className="h-7 w-7" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            )}
          </div>

          {displayResult?.studentName && (
            <h4
              className={`font-semibold text-xs mb-1 ${
                displayResult.studentName === 'Unknown Student' ? 'text-rose-600' : 'text-slate-500'
              }`}
            >
              {displayResult.studentName}
            </h4>
          )}

          <h3 className="font-mono font-extrabold text-2xl text-slate-900 mb-2">
            {displayResult?.studentId}
          </h3>

          <div className="inline-block px-3 py-1 rounded-full font-mono font-semibold text-[11px] mb-3 bg-slate-100 text-slate-800">
            ACTION // <span className="uppercase">{displayResult?.type}</span>
          </div>

          <p className="font-medium text-xs mb-1 text-slate-700 px-4">{displayResult?.message}</p>

          <div className="text-[11px] font-mono text-slate-400 mb-6">
            TIME // {displayResult?.timestamp}
          </div>

          <div className="modal-action mt-0 justify-center">
            <button
              type="button"
              className="btn bg-slate-900 hover:bg-slate-800 text-white border-none btn-wide rounded-xl font-semibold"
              onClick={resetScanner}
            >
              Scan Next
            </button>
          </div>
        </div>
      </dialog>

      {/* Manual Entry Modal */}
      <dialog className={`modal ${isManualModalOpen ? 'modal-open' : ''}`}>
        <div className="modal-box rounded-3xl border border-slate-200 bg-white">
          <h3 className="font-bold text-lg text-slate-900">Manual ID Input</h3>
          <p className="py-2 text-xs text-slate-500">
            Enter the Student ID below if the QR code is damaged or unreadable.
          </p>
          <input
            type="text"
            placeholder="e.g. CSU-000001"
            className="input input-bordered w-full my-3 font-mono bg-slate-50 focus:bg-white border-slate-200 text-slate-900 focus:border-slate-900 focus:outline-none rounded-xl"
            value={manualId}
            onChange={(e) => setManualId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.repeat) {
                e.preventDefault();
                handleManualSubmit();
              }
            }}
            autoFocus={isManualModalOpen}
          />
          <div className="modal-action mt-2">
            <button
              type="button"
              className="btn btn-sm btn-ghost text-slate-600 rounded-xl"
              onClick={() => setIsManualModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-sm bg-slate-900 hover:bg-slate-800 text-white border-none rounded-xl px-5"
              onClick={handleManualSubmit}
            >
              Log Scan
            </button>
          </div>
        </div>
        <form method="dialog" className="modal-backdrop bg-slate-900/40">
          <button type="button" onClick={() => setIsManualModalOpen(false)}>
            close
          </button>
        </form>
      </dialog>
    </div>
  );
};

export default AttendanceScanner;