import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { eachDayOfInterval, format, parseISO, subDays } from 'date-fns';
import { db } from '../lib/firebase';
import type { DailyStats, Invoice } from '../types';
import { getVietnamBusinessDate } from './firestoreDateHelper';
import { fetchDateRangeRows } from './completeDataSource';

/**
 * Tài liệu tổng hợp doanh thu năm phục vụ riêng cho mục Bán Hàng (Sổ thuế S1a-HKD):
 * - Lưu tại `daily_stats/year_${storeId}_${year}` (tuân thủ 100% Firestore Security Rules hiện hành).
 * - Cố tình KHÔNG đặt các trường `date`, `month`, `year` để tuyệt đối không lọt vào các truy vấn `daily_stats` theo ngày/tháng/năm của SummaryView.
 * - Mở mục Bán Hàng cả năm chỉ tốn ĐÚNG 1 READ duy nhất (hoặc 0 READ khi đã có trong RAM cache).
 */
export interface YearlyTaxSummaryData {
  storeId: string;
  recordType: 'yearly_tax_summary';
  summaryYear: number;
  dailyRevenues: Record<string, number>;
  dailyInvoiceCounts: Record<string, number>;
  syncedFromDailyStatsAt: string;
  lastDailySyncDate?: string;
  updatedAt: string;
}

const taxYearMemoryCache = new Map<string, YearlyTaxSummaryData>();
const cacheListeners = new Set<() => void>();

function notifyCacheListeners(): void {
  cacheListeners.forEach(fn => {
    try { fn(); } catch { /* ignore */ }
  });
}

export function subscribeTaxSummaryCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

function cacheKey(storeId: string, year: number): string {
  return `${storeId}_${year}`;
}

export function getYearlyTaxDocId(storeId: string, year: number): string {
  return `year_${storeId}_${year}`;
}

export function getCachedYearlyTaxSummary(storeId: string, year: number): YearlyTaxSummaryData | undefined {
  const cached = taxYearMemoryCache.get(cacheKey(storeId, year));
  if (!cached) return undefined;
  return {
    ...cached,
    dailyRevenues: { ...cached.dailyRevenues },
    dailyInvoiceCounts: { ...cached.dailyInvoiceCounts },
  };
}

export function setCachedYearlyTaxSummary(data: YearlyTaxSummaryData): void {
  taxYearMemoryCache.set(cacheKey(data.storeId, data.summaryYear), {
    ...data,
    dailyRevenues: { ...data.dailyRevenues },
    dailyInvoiceCounts: { ...data.dailyInvoiceCounts },
  });
  notifyCacheListeners();
}

/**
 * Cập nhật tức thì bộ nhớ đệm RAM ngay khi thanh toán hoặc hủy hóa đơn trên cùng thiết bị (0 Read, 0ms).
 */
export function applyLocalYearlyTaxDelta(
  storeId: string,
  businessDate: string,
  revenueDelta: number,
  countDelta: number
): void {
  if (!storeId || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return;
  const year = parseInt(businessDate.slice(0, 4), 10);
  const key = cacheKey(storeId, year);
  const existing = taxYearMemoryCache.get(key);
  if (!existing) return;

  const nextRev = Math.max(0, (existing.dailyRevenues[businessDate] || 0) + revenueDelta);
  const nextCnt = Math.max(0, (existing.dailyInvoiceCounts[businessDate] || 0) + countDelta);

  const dailyRevenues = { ...existing.dailyRevenues };
  const dailyInvoiceCounts = { ...existing.dailyInvoiceCounts };

  if (nextRev > 0) {
    dailyRevenues[businessDate] = nextRev;
  } else {
    delete dailyRevenues[businessDate];
  }

  if (nextCnt > 0) {
    dailyInvoiceCounts[businessDate] = nextCnt;
  } else {
    delete dailyInvoiceCounts[businessDate];
  }

  taxYearMemoryCache.set(key, {
    ...existing,
    dailyRevenues,
    dailyInvoiceCounts,
    updatedAt: new Date().toISOString(),
  });
  notifyCacheListeners();
}

/**
 * Đồng bộ các ngày vừa đối soát từ `reconcileStoreDaysBatch` vào RAM cache & tài liệu `year_${storeId}_${year}` (nếu đã khởi tạo).
 */
export async function syncReconciledDaysToYearlyTaxSummary(
  storeId: string,
  dayStats: { date: string; totalRevenue: number; invoiceCount: number }[]
): Promise<void> {
  if (!storeId || dayStats.length === 0) return;

  const byYear = new Map<number, { date: string; totalRevenue: number; invoiceCount: number }[]>();
  for (const item of dayStats) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) continue;
    const y = parseInt(item.date.slice(0, 4), 10);
    const list = byYear.get(y) || [];
    list.push(item);
    byYear.set(y, list);
  }

  const nowIso = new Date().toISOString();

  for (const [year, items] of byYear.entries()) {
    // 1. Cập nhật RAM cache nếu đang có
    const key = cacheKey(storeId, year);
    const mem = taxYearMemoryCache.get(key);
    if (mem) {
      const nextRevs = { ...mem.dailyRevenues };
      const nextCnts = { ...mem.dailyInvoiceCounts };
      for (const item of items) {
        if (item.totalRevenue > 0) nextRevs[item.date] = item.totalRevenue;
        else delete nextRevs[item.date];
        if (item.invoiceCount > 0) nextCnts[item.date] = item.invoiceCount;
        else delete nextCnts[item.date];
      }
      taxYearMemoryCache.set(key, {
        ...mem,
        dailyRevenues: nextRevs,
        dailyInvoiceCounts: nextCnts,
        updatedAt: nowIso,
      });
    }

    // 2. Cập nhật Firestore doc nếu đã khởi tạo
    try {
      const yRef = doc(db, 'daily_stats', getYearlyTaxDocId(storeId, year));
      const snap = await getDoc(yRef);
      if (snap.exists() && snap.data()?.syncedFromDailyStatsAt) {
        const raw = snap.data() as Partial<YearlyTaxSummaryData>;
        const nextRevs: Record<string, number> = { ...(raw.dailyRevenues || {}) };
        const nextCnts: Record<string, number> = { ...(raw.dailyInvoiceCounts || {}) };
        for (const item of items) {
          if (item.totalRevenue > 0) nextRevs[item.date] = item.totalRevenue;
          else delete nextRevs[item.date];
          if (item.invoiceCount > 0) nextCnts[item.date] = item.invoiceCount;
          else delete nextCnts[item.date];
        }
        await setDoc(yRef, {
          storeId,
          recordType: 'yearly_tax_summary',
          summaryYear: year,
          dailyRevenues: nextRevs,
          dailyInvoiceCounts: nextCnts,
          syncedFromDailyStatsAt: raw.syncedFromDailyStatsAt,
          updatedAt: nowIso,
        });
      }
    } catch (err) {
      console.warn('[YearlyTaxSummary] Không thể cập nhật bản ghi tổng năm sau đối soát:', err);
    }
  }
}

function sanitizeNumberMap(input: unknown, expectedYearPrefix: string): Record<string, number> {
  const result: Record<string, number> = {};
  if (!input || typeof input !== 'object') return result;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!k.startsWith(expectedYearPrefix)) continue;
    const num = Number(v);
    if (Number.isFinite(num) && num > 0) {
      result[k] = num;
    }
  }
  return result;
}

async function fetchYearDailyStats(
  storeId: string,
  year: number,
  fromServer: boolean
) {
  const statsQuery = query(
    collection(db, 'daily_stats'),
    where('storeId', '==', storeId),
    where('year', '==', year)
  );
  const readFn = (q: typeof statsQuery) =>
    fromServer ? getDocsFromServer(q).catch(() => getDocs(q)) : getDocs(q);

  try {
    return await readFn(statsQuery);
  } catch (err: any) {
    if (err?.code === 'failed-precondition' || String(err?.message || '').includes('requires an index')) {
      const fallbackQuery = query(collection(db, 'daily_stats'), where('storeId', '==', storeId));
      return await readFn(fallbackQuery);
    }
    throw err;
  }
}

/**
 * Tự động vá phần đuôi các ngày gần nhất (mặc định tối đa hôm qua & hôm nay = 2 Reads) trực tiếp theo Document ID `daily_stats/{storeId}_{date}`:
 * - Không cần Composite Index, không đọc bảng `invoices` gốc.
 * - Đảm bảo nếu nhân viên thanh toán trên App iOS/Android/Web bản cũ (chỉ ghi `daily_stats/{storeId}_{date}`),
 *   Sổ doanh thu vẫn tự động cập nhật đủ 100% ngay khi mở trang.
 */
async function syncRecentDailyStatsTail(
  storeId: string,
  year: number,
  current: YearlyTaxSummaryData,
  fromServer: boolean
): Promise<YearlyTaxSummaryData | 'NEEDS_FULL_REBUILD'> {
  const todayVn = getVietnamBusinessDate();
  const currentYearNum = parseInt(todayVn.slice(0, 4), 10);
  const yearStart = `${year}-01-01`;
  const yearEnd = year < currentYearNum ? `${year}-12-31` : todayVn;

  if (year > currentYearNum) return current;

  // Năm quá khứ đã đối chiếu chạm tới hết ngày 31/12 của năm đó thì dừng ở 1 Read duy nhất
  if (year < currentYearNum && current.lastDailySyncDate && current.lastDailySyncDate >= yearEnd) {
    return current;
  }

  const yesterdayVn = format(subDays(parseISO(`${yearEnd}T00:00:00`), 1), 'yyyy-MM-dd');
  const rawAnchor = current.lastDailySyncDate && /^\d{4}-\d{2}-\d{2}$/.test(current.lastDailySyncDate)
    ? current.lastDailySyncDate
    : getVietnamBusinessDate(current.syncedFromDailyStatsAt);

  let tailStart = rawAnchor < yesterdayVn ? rawAnchor : yesterdayVn;
  if (tailStart < yearStart) tailStart = yearStart;
  if (tailStart > yearEnd) tailStart = yearEnd;

  const tailDays = eachDayOfInterval({
    start: parseISO(tailStart),
    end: parseISO(yearEnd),
  }).map(d => format(d, 'yyyy-MM-dd'));

  // Nếu bỏ quá 10 ngày chưa mở Bán Hàng -> gom lại 1 lần từ daily_stats của năm đó
  if (tailDays.length > 10) {
    return 'NEEDS_FULL_REBUILD';
  }

  const snaps = await Promise.all(
    tailDays.map(day => {
      const ref = doc(db, 'daily_stats', `${storeId}_${day}`);
      return (fromServer ? getDocFromServer(ref).catch(() => getDoc(ref)) : getDoc(ref)).catch(() => null);
    })
  );

  const nextRevs = { ...current.dailyRevenues };
  const nextCnts = { ...current.dailyInvoiceCounts };
  const revPatch: Record<string, any> = {};
  const cntPatch: Record<string, any> = {};
  let dataChanged = false;

  tailDays.forEach((day, idx) => {
    const snap = snaps[idx];
    if (!snap || !snap.exists()) return;
    const data = snap.data() as Partial<DailyStats>;
    const srvRev = Number(data.totalRevenue || 0);
    const srvCnt = Number(data.invoiceCount || 0);
    const curRev = nextRevs[day] || 0;
    const curCnt = nextCnts[day] || 0;

    if (Number.isFinite(srvRev) && srvRev !== curRev) {
      dataChanged = true;
      if (srvRev > 0) {
        nextRevs[day] = srvRev;
        revPatch[day] = srvRev;
      } else {
        delete nextRevs[day];
        revPatch[day] = deleteField();
      }
    }

    if (Number.isFinite(srvCnt) && srvCnt !== curCnt) {
      dataChanged = true;
      if (srvCnt > 0) {
        nextCnts[day] = srvCnt;
        cntPatch[day] = srvCnt;
      } else {
        delete nextCnts[day];
        cntPatch[day] = deleteField();
      }
    }
  });

  const targetAnchor = year < currentYearNum ? yearEnd : yesterdayVn;
  const shouldPersistAnchor = !current.lastDailySyncDate || current.lastDailySyncDate < targetAnchor;

  if (!dataChanged && !shouldPersistAnchor) {
    return current;
  }

  const nowIso = new Date().toISOString();
  const updated: YearlyTaxSummaryData = {
    ...current,
    dailyRevenues: nextRevs,
    dailyInvoiceCounts: nextCnts,
    lastDailySyncDate: targetAnchor > yearEnd ? yearEnd : targetAnchor,
    updatedAt: dataChanged ? nowIso : current.updatedAt,
  };

  setCachedYearlyTaxSummary(updated);

  try {
    const yearlyRef = doc(db, 'daily_stats', getYearlyTaxDocId(storeId, year));
    await setDoc(
      yearlyRef,
      {
        storeId,
        recordType: 'yearly_tax_summary',
        summaryYear: year,
        lastDailySyncDate: updated.lastDailySyncDate,
        ...(Object.keys(revPatch).length > 0 ? { dailyRevenues: revPatch } : {}),
        ...(Object.keys(cntPatch).length > 0 ? { dailyInvoiceCounts: cntPatch } : {}),
        ...(dataChanged ? { updatedAt: nowIso } : {}),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[YearlyTaxSummary] Không thể lưu phần cập nhật đuôi ngày mới:', err);
  }

  return updated;
}

/**
 * Đọc dữ liệu tổng hợp doanh thu năm cho mục Bán Hàng:
 * 1. Đọc 1 document `daily_stats/year_${storeId}_${year}` trực tiếp từ server -> 1 Read cho cả năm.
 * 2. Tự động đối chiếu thêm phần đuôi các ngày gần nhất (~2 Reads `yesterday` + `today` từ `daily_stats`)
 *    để luôn nhận đủ đơn bán từ mọi thiết bị (kể cả App iOS/Android bản cũ) mà KHÔNG phải đọc hóa đơn chi tiết.
 * 3. Lần đầu tiên chưa có bản ghi gom năm (hoặc khi bấm "Làm mới"): gom 1 lần từ `daily_stats` của năm đó.
 */
export async function loadYearlyTaxSummary(
  storeId: string,
  year: number,
  options?: { forceRefreshFromServer?: boolean; rebuildFromDailyStats?: boolean }
): Promise<YearlyTaxSummaryData> {
  const yearPrefix = `${year}-`;
  const todayVn = getVietnamBusinessDate();
  const currentYearNum = parseInt(todayVn.slice(0, 4), 10);

  if (!options?.forceRefreshFromServer && !options?.rebuildFromDailyStats) {
    const cached = getCachedYearlyTaxSummary(storeId, year);
    if (cached) return cached;
  }

  const yearlyRef = doc(db, 'daily_stats', getYearlyTaxDocId(storeId, year));
  const preferServer = Boolean(options?.forceRefreshFromServer || options?.rebuildFromDailyStats);

  if (!options?.rebuildFromDailyStats) {
    try {
      const snap = preferServer
        ? await getDocFromServer(yearlyRef).catch(() => getDoc(yearlyRef))
        : await getDoc(yearlyRef);

      if (snap.exists() && snap.data()?.syncedFromDailyStatsAt) {
        const data = snap.data() as Partial<YearlyTaxSummaryData>;
        const normalized: YearlyTaxSummaryData = {
          storeId,
          recordType: 'yearly_tax_summary',
          summaryYear: year,
          dailyRevenues: sanitizeNumberMap(data.dailyRevenues, yearPrefix),
          dailyInvoiceCounts: sanitizeNumberMap(data.dailyInvoiceCounts, yearPrefix),
          syncedFromDailyStatsAt: String(data.syncedFromDailyStatsAt),
          lastDailySyncDate: typeof data.lastDailySyncDate === 'string' ? data.lastDailySyncDate : undefined,
          updatedAt: String(data.updatedAt || data.syncedFromDailyStatsAt),
        };

        const tailSynced = await syncRecentDailyStatsTail(storeId, year, normalized, preferServer);
        if (tailSynced !== 'NEEDS_FULL_REBUILD') {
          setCachedYearlyTaxSummary(tailSynced);
          return tailSynced;
        }
      }
    } catch (err) {
      console.warn('[YearlyTaxSummary] Cảnh báo đọc bản ghi gom năm, chuyển sang gom từ daily_stats:', err);
    }
  }

  // Khởi tạo lần đầu (hoặc khi khoảng trễ > 10 ngày / bấm Làm mới): gom toàn bộ daily_stats trong năm thành 1 document duy nhất
  const statsSnap = await fetchYearDailyStats(storeId, year, preferServer);

  const dailyRevenues: Record<string, number> = {};
  const dailyInvoiceCounts: Record<string, number> = {};

  statsSnap.docs.forEach(d => {
    const stat = d.data() as Partial<DailyStats>;
    const dateStr = String(stat.date || '').trim();
    if (!dateStr.startsWith(yearPrefix)) return;
    const rev = Number(stat.totalRevenue || 0);
    const cnt = Number(stat.invoiceCount || 0);
    if (Number.isFinite(rev) && rev > 0) {
      dailyRevenues[dateStr] = rev;
    }
    if (Number.isFinite(cnt) && cnt > 0) {
      dailyInvoiceCounts[dateStr] = cnt;
    }
  });

  const nowIso = new Date().toISOString();
  const lastDailySyncDate = year < currentYearNum ? `${year}-12-31` : todayVn;
  const summaryPayload: YearlyTaxSummaryData = {
    storeId,
    recordType: 'yearly_tax_summary',
    summaryYear: year,
    dailyRevenues,
    dailyInvoiceCounts,
    syncedFromDailyStatsAt: nowIso,
    lastDailySyncDate,
    updatedAt: nowIso,
  };

  setCachedYearlyTaxSummary(summaryPayload);

  try {
    await setDoc(yearlyRef, summaryPayload);
  } catch (err) {
    console.warn('[YearlyTaxSummary] Không thể lưu cache gom năm lên Firestore:', err);
  }

  return summaryPayload;
}

/**
 * Tùy chọn dành riêng cho Admin khi muốn kiểm tra / đồng bộ lại một khoảng ngày trực tiếp từ bảng `invoices` gốc:
 * - Chỉ chạy khi chủ quán chủ động bấm nút, KHÔNG BAO GIỜ tự chạy ngầm hay khóa nút In Sổ.
 * - Tuyệt đối KHÔNG ghi các bản ghi 0đ rác cho những ngày nghỉ không có hóa đơn.
 */
export async function rebuildTaxRangeFromInvoices(
  storeId: string,
  fromDate: string,
  toDate: string
): Promise<{ daysWithSales: number; totalRevenue: number; invoiceCount: number }> {
  const rows = await fetchDateRangeRows<Invoice>('invoices', storeId, fromDate, toDate);
  const activeInvoices = rows.filter(inv => inv.status !== 'cancelled');

  const revByDay = new Map<string, number>();
  const cntByDay = new Map<string, number>();
  const cashByDay = new Map<string, number>();
  const transferByDay = new Map<string, number>();

  for (const inv of activeInvoices) {
    const day = inv.businessDate || getVietnamBusinessDate(inv.date);
    if (day < fromDate || day > toDate) continue;
    const total = Number(inv.total || 0);
    revByDay.set(day, (revByDay.get(day) || 0) + total);
    cntByDay.set(day, (cntByDay.get(day) || 0) + 1);
    const isCash = !inv.paymentMethod || inv.paymentMethod === 'cash';
    if (isCash) cashByDay.set(day, (cashByDay.get(day) || 0) + total);
    else transferByDay.set(day, (transferByDay.get(day) || 0) + total);
  }

  const allDays = eachDayOfInterval({
    start: parseISO(fromDate),
    end: parseISO(toDate),
  }).map(d => format(d, 'yyyy-MM-dd'));

  const nowIso = new Date().toISOString();

  // Chỉ cập nhật daily_stats cho những ngày thực sự phát sinh doanh thu (> 0), chia batch <= 400
  const activeDays = [...revByDay.keys()].filter(d => (revByDay.get(d) || 0) > 0).sort();
  for (let idx = 0; idx < activeDays.length; idx += 400) {
    const chunk = activeDays.slice(idx, idx + 400);
    const batch = writeBatch(db);
    for (const day of chunk) {
      const rev = revByDay.get(day) || 0;
      const cnt = cntByDay.get(day) || 0;
      batch.set(
        doc(db, 'daily_stats', `${storeId}_${day}`),
        {
          storeId,
          date: day,
          year: parseInt(day.slice(0, 4), 10),
          month: day.slice(0, 7),
          totalRevenue: rev,
          totalCash: cashByDay.get(day) || 0,
          totalTransfer: transferByDay.get(day) || 0,
          invoiceCount: cnt,
          hasData: true,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }
    await batch.commit();
  }

  // Cập nhật các tài liệu gom năm tương ứng (cả thêm ngày có đơn và xóa ngày 0đ trong khoảng quét)
  const yearsInRange = [...new Set(allDays.map(d => parseInt(d.slice(0, 4), 10)))];
  for (const year of yearsInRange) {
    const currentSummary = await loadYearlyTaxSummary(storeId, year, { forceRefreshFromServer: true });
    const nextRevs = { ...currentSummary.dailyRevenues };
    const nextCnts = { ...currentSummary.dailyInvoiceCounts };

    for (const day of allDays) {
      if (parseInt(day.slice(0, 4), 10) !== year) continue;
      const rev = revByDay.get(day) || 0;
      const cnt = cntByDay.get(day) || 0;
      if (rev > 0) nextRevs[day] = rev;
      else delete nextRevs[day];
      if (cnt > 0) nextCnts[day] = cnt;
      else delete nextCnts[day];
    }

    const updatedSummary: YearlyTaxSummaryData = {
      ...currentSummary,
      dailyRevenues: nextRevs,
      dailyInvoiceCounts: nextCnts,
      syncedFromDailyStatsAt: currentSummary.syncedFromDailyStatsAt || nowIso,
      updatedAt: nowIso,
    };
    setCachedYearlyTaxSummary(updatedSummary);
    await setDoc(doc(db, 'daily_stats', getYearlyTaxDocId(storeId, year)), updatedSummary);
  }

  let totalRevenue = 0;
  let invoiceCount = 0;
  for (const day of activeDays) {
    totalRevenue += revByDay.get(day) || 0;
    invoiceCount += cntByDay.get(day) || 0;
  }

  return {
    daysWithSales: activeDays.length,
    totalRevenue,
    invoiceCount,
  };
}
