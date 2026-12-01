import {
  collection,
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
import { eachDayOfInterval, format, parseISO } from 'date-fns';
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

/**
 * Đọc dữ liệu tổng hợp doanh thu năm cho mục Bán Hàng:
 * 1. Ưu tiên RAM cache trong phiên làm việc -> 0 Read, hiển thị tức thì (0ms).
 * 2. Đọc 1 document duy nhất `daily_stats/year_${storeId}_${year}` -> 1 Read cho cả năm (4 Quý + 365 ngày).
 * 3. Lần đầu tiên với cửa hàng cũ chưa có bản ghi gom năm (hoặc khi chủ quán bấm "Làm mới"):
 *    Đọc 1 lần các bản ghi `daily_stats` của năm đó, gom lại lưu vào `year_${storeId}_${year}` để mọi lần mở sau chỉ tốn 1 Read.
 */
export async function loadYearlyTaxSummary(
  storeId: string,
  year: number,
  options?: { forceRefreshFromServer?: boolean; rebuildFromDailyStats?: boolean }
): Promise<YearlyTaxSummaryData> {
  const yearPrefix = `${year}-`;

  if (!options?.forceRefreshFromServer && !options?.rebuildFromDailyStats) {
    const cached = getCachedYearlyTaxSummary(storeId, year);
    if (cached) return cached;
  }

  const yearlyRef = doc(db, 'daily_stats', getYearlyTaxDocId(storeId, year));

  if (!options?.rebuildFromDailyStats) {
    try {
      const snap = options?.forceRefreshFromServer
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
          updatedAt: String(data.updatedAt || data.syncedFromDailyStatsAt),
        };
        setCachedYearlyTaxSummary(normalized);
        return normalized;
      }
    } catch (err) {
      console.warn('[YearlyTaxSummary] Cảnh báo đọc bản ghi gom năm, chuyển sang gom từ daily_stats:', err);
    }
  }

  // Khởi tạo lần đầu (hoặc bấm đồng bộ lại từ daily_stats): gom toàn bộ daily_stats trong năm thành 1 document duy nhất
  const statsQuery = query(
    collection(db, 'daily_stats'),
    where('storeId', '==', storeId),
    where('year', '==', year)
  );

  const statsSnap = options?.forceRefreshFromServer || options?.rebuildFromDailyStats
    ? await getDocsFromServer(statsQuery).catch(() => getDocs(statsQuery))
    : await getDocs(statsQuery);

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
  const summaryPayload: YearlyTaxSummaryData = {
    storeId,
    recordType: 'yearly_tax_summary',
    summaryYear: year,
    dailyRevenues,
    dailyInvoiceCounts,
    syncedFromDailyStatsAt: nowIso,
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
    const currentSummary = await loadYearlyTaxSummary(storeId, year);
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
