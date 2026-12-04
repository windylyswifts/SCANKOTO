import { supabase, isSupabaseConfigured } from './supabaseClient';

const DB_NAME = 'ScankotoDB';
const DB_VERSION = 3;
const STORE_NAME = 'attendanceLogs';

let dbPromise = null;

export const initDB = () => {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      const tx = event.target.transaction;

      let store;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        store = db.createObjectStore(STORE_NAME, { keyPath: 'id', autoIncrement: true });
      } else {
        store = tx.objectStore(STORE_NAME);
      }

      if (!store.indexNames.contains('studentId')) {
        store.createIndex('studentId', 'studentId', { unique: false });
      }
      if (!store.indexNames.contains('syncStatus')) {
        store.createIndex('syncStatus', 'syncStatus', { unique: false });
      }
      if (!store.indexNames.contains('eventId')) {
        store.createIndex('eventId', 'eventId', { unique: false });
      }

      if (!db.objectStoreNames.contains('events')) {
        db.createObjectStore('events', { keyPath: 'event_id' });
      }

      if (!db.objectStoreNames.contains('students')) {
        db.createObjectStore('students', { keyPath: 'student_id' });
      }
    };

    request.onsuccess = (event) => {
      const db = event.target.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = (event) => {
      dbPromise = null;
      reject(event.target.error);
    };
  });

  return dbPromise;
};

const emitDbUpdated = () => {
  window.dispatchEvent(new Event('db-updated'));
};

export const saveAttendanceLog = async (logData) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);

    const request = store.add({
      ...logData,
      syncStatus: logData.syncStatus || 'pending',
      savedAt: Date.now()
    });

    request.onsuccess = () => {
      emitDbUpdated();
      resolve(request.result);
    };
    request.onerror = (event) => reject(event.target.error);
  });
};

export const updateAttendanceLog = async (logData) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);

    const request = store.put({
      ...logData,
      updatedAt: Date.now()
    });

    request.onsuccess = () => {
      emitDbUpdated();
      resolve(request.result);
    };
    request.onerror = (event) => reject(event.target.error);
  });
};

export const getPendingLogs = async () => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.index('syncStatus').getAll('pending');

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (event) => reject(event.target.error);
  });
};

export const deleteLog = async (id) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(id);

    request.onsuccess = () => {
      emitDbUpdated();
      resolve(true);
    };
    request.onerror = (event) => reject(event.target.error);
  });
};

export const getAllLogs = async () => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = (event) => reject(event.target.error);
  });
};

export const updateLocalLogSyncStatus = async (id, newStatus) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_NAME], 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const getRequest = store.get(id);

    getRequest.onsuccess = () => {
      const record = getRequest.result;
      if (!record) {
        resolve(false);
        return;
      }

      record.syncStatus = newStatus;
      record.updatedAt = Date.now();
      const putRequest = store.put(record);

      putRequest.onsuccess = () => {
        emitDbUpdated();
        resolve(true);
      };
      putRequest.onerror = (e) => reject(e.target.error);
    };
    getRequest.onerror = (e) => reject(e.target.error);
  });
};

export const cacheEventData = async (eventId) => {
  if (!isSupabaseConfigured) {
    return { success: false, error: new Error('Supabase is not configured.') };
  }

  try {
    const fetchWithTimeout = Promise.race([
      Promise.all([
        supabase.from('events').select('*').eq('event_id', eventId).single(),
        supabase
          .from('event_roster')
          .select(
            'student_id, full_name, course, year_level, students (student_id, full_name, course, year_level, email, qr_hash)'
          )
          .eq('event_id', eventId)
      ]),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Network timeout')), 5000))
    ]);

    const [{ data: eventData, error: eventError }, { data: rosterRows, error: rosterError }] =
      await fetchWithTimeout;

    if (eventError) throw eventError;
    if (rosterError) throw rosterError;

    // Strictly scoped to this event's event_roster rows (never pulls global students table)
    const validStudentMap = new Map();
    (rosterRows || []).forEach((row) => {
      const profile = row.students || {};
      const studentId = row.student_id || profile.student_id;
      if (studentId && profile.qr_hash !== 'anomaly') {
        validStudentMap.set(studentId, {
          student_id: studentId,
          full_name: row.full_name || profile.full_name || 'Unknown Student',
          course: row.course || profile.course || 'Unknown',
          year_level: row.year_level || profile.year_level || 'N/A',
          email: profile.email || '',
          qr_hash: profile.qr_hash || '',
          cachedEventId: eventId
        });
      }
    });

    const cleanStudents = Array.from(validStudentMap.values());
    const cachedEventRecord = { ...eventData, cachedAt: Date.now() };
    const db = await initDB();

    await new Promise((resolve, reject) => {
      const tx = db.transaction(['events', 'students'], 'readwrite');
      tx.objectStore('events').put(cachedEventRecord);

      const studentStore = tx.objectStore('students');
      studentStore.clear();
      cleanStudents.forEach((student) => studentStore.put(student));

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    return { success: true, count: cleanStudents.length, event: cachedEventRecord };
  } catch (error) {
    return { success: false, error };
  }
};

export const getEventCacheStatus = async (eventId) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['events', 'students'], 'readonly');
    const eventReq = tx.objectStore('events').get(eventId);
    const studentsReq = tx.objectStore('students').getAll();

    tx.oncomplete = () => {
      const localEvent = eventReq.result || null;
      const validStudents = (studentsReq.result || []).filter(
        (s) => s.qr_hash !== 'anomaly' && s.cachedEventId === eventId
      );

      resolve({
        isCached: Boolean(localEvent),
        count: validStudents.length,
        event: localEvent
      });
    };
    tx.onerror = () => reject(tx.error);
  });
};

export const getLocalEvent = async (eventId) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('events', 'readonly');
    const request = tx.objectStore('events').get(eventId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(tx.error);
  });
};

export const getLocalStudent = async (studentId) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('students', 'readonly');
    const request = tx.objectStore('students').get(studentId);
    request.onsuccess = () => {
      const student = request.result;
      resolve(student && student.qr_hash !== 'anomaly' ? student : undefined);
    };
    request.onerror = () => reject(tx.error);
  });
};

export const getStudentAttendanceRecord = async (eventId, studentId) => {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const index = tx.objectStore(STORE_NAME).index('studentId');
    const request = index.getAll(studentId);

    request.onsuccess = () => {
      const matches = (request.result || []).filter((log) => log.eventId === eventId);
      if (matches.length === 0) {
        resolve(undefined);
        return;
      }

      matches.sort((a, b) => {
        if (Boolean(b.checkOutTime) !== Boolean(a.checkOutTime)) {
          return b.checkOutTime ? 1 : -1;
        }
        return (b.updatedAt || b.savedAt || 0) - (a.updatedAt || a.savedAt || 0);
      });

      resolve(matches[0]);
    };

    request.onerror = () => reject(request.error);
  });
};