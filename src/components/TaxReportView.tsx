import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { FileText, Printer, Save, Loader2, RefreshCw, CheckCircle2, Calendar } from 'lucide-react';
import { Invoice, User, SystemSettings, TaxBusinessInfo } from '../types';
import { cn } from '../lib/utils';
import { format, parseISO, endOfMonth, eachDayOfInterval, subDays } from 'date-fns';
import { getVietnamBusinessDate } from '../utils/firestoreDateHelper';
import {
  YearlyTaxSummaryData,
  getCachedYearlyTaxSummary,
  loadYearlyTaxSummary,
  rebuildTaxRangeFromInvoices,
  subscribeTaxSummaryCache,
} from '../utils/taxStatsHelper';

export const TaxReportView = ({
  currentUser,
  settings,
  onSaveTaxBusinessInfo,
}: {
  invoices?: Invoice[];
  isInvoicesReady?: boolean;
  currentUser: User | null;
  settings?: SystemSettings;
  onSaveTaxBusinessInfo?: (info: TaxBusinessInfo) => Promise<void> | void;
  onPrint?: (data: any) => void;
}) => {
  const storeId = currentUser?.storeId || '';
  const todayVn = getVietnamBusinessDate();
  const currentYear = parseInt(todayVn.slice(0, 4), 10);

  const [taxRevenueType, setTaxRevenueType] = useState<'under_1b' | 'over_1b'>('under_1b');
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  // Mặc định mở sẵn ngày hôm nay để chủ quán in sổ cuối ngày trong 1 chạm, kèm các nút chọn nhanh Tháng/Quý
  const [fromDate, setFromDate] = useState<string>(() => todayVn);
  const [toDate, setToDate] = useState<string>(() => todayVn);
  const [summaryViewMode, setSummaryViewMode] = useState<'quarter' | 'month' | 'half' | 'year'>('quarter');

  // Khởi tạo tức thì từ bộ nhớ đệm RAM (0ms, 0 Read nếu đã mở trong phiên)
  const [summariesByYear, setSummariesByYear] = useState<Record<number, YearlyTaxSummaryData>>(() => {
    if (!storeId) return {};
    const initial = getCachedYearlyTaxSummary(storeId, currentYear);
    return initial ? { [currentYear]: initial } : {};
  });

  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (!storeId) return false;
    return !getCachedYearlyTaxSummary(storeId, currentYear);
  });
  const [isRefreshingServer, setIsRefreshingServer] = useState(false);
  const [isRebuildingRange, setIsRebuildingRange] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string>('');
  const [loadError, setLoadError] = useState<string>('');
  const checkedYearsInMountRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    checkedYearsInMountRef.current.clear();
  }, [storeId]);

  // Thông tin cố định của Hộ kinh doanh (đồng bộ từ settings cửa hàng — 0 Read phát sinh thêm)
  const defaultHkdFromSettings = useMemo<TaxBusinessInfo>(() => {
    const saved = settings?.taxBusinessInfo;
    const fallbackName = settings?.storeName || currentUser?.store?.name || '';
    const fallbackAddr = settings?.address || currentUser?.store?.address || '';
    return {
      name: saved?.name ?? fallbackName,
      taxCode: saved?.taxCode ?? '',
      address: saved?.address ?? fallbackAddr,
      businessLocation: saved?.businessLocation ?? fallbackAddr,
    };
  }, [
    settings?.taxBusinessInfo?.name,
    settings?.taxBusinessInfo?.taxCode,
    settings?.taxBusinessInfo?.address,
    settings?.taxBusinessInfo?.businessLocation,
    settings?.storeName,
    settings?.address,
    currentUser?.store?.name,
    currentUser?.store?.address,
  ]);

  const [hkdInfo, setHkdInfo] = useState<TaxBusinessInfo>(defaultHkdFromSettings);
  const [isHkdDirty, setIsHkdDirty] = useState(false);
  const [isSavingHkd, setIsSavingHkd] = useState(false);
  const [hkdSavedToast, setHkdSavedToast] = useState(false);

  // Tự động điền thông tin HKD từ settings khi settings tải xong (nếu người dùng chưa đang gõ dở)
  useEffect(() => {
    if (!isHkdDirty) {
      setHkdInfo(defaultHkdFromSettings);
    }
  }, [defaultHkdFromSettings, isHkdDirty]);

  // Nạp dữ liệu năm đang chọn:
  // - Hiển thị tức thì từ RAM cache (0ms), đồng thời tự đối chiếu nhẹ từ server (~3 Reads: 1 doc năm + hôm qua & hôm nay daily_stats)
  //   để luôn nhận đủ mọi hóa đơn bán trên App iOS/Android bản cũ hoặc thiết bị khác mà KHÔNG cần bấm đối chiếu thủ công.
  const ensureYearsLoaded = useCallback(
    async (years: number[], opts?: { forceRefreshFromServer?: boolean; rebuildFromDailyStats?: boolean }) => {
      if (!storeId || years.length === 0) return;
      const uniqueYears = [...new Set(years.filter(y => Number.isFinite(y) && y >= 2000 && y <= 2100))];
      if (uniqueYears.length === 0) return;

      // Hiện ngay dữ liệu RAM nếu đã có để không chớp màn hình chờ
      setSummariesByYear(prev => {
        const next = { ...prev };
        let changed = false;
        for (const y of uniqueYears) {
          const cached = getCachedYearlyTaxSummary(storeId, y);
          if (cached && (!next[y] || next[y].updatedAt !== cached.updatedAt)) {
            next[y] = cached;
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      const yearsToFetch = uniqueYears.filter(y => {
        if (opts?.rebuildFromDailyStats) return true;
        if (!getCachedYearlyTaxSummary(storeId, y)) return true;
        if (opts?.forceRefreshFromServer && !checkedYearsInMountRef.current.has(y)) return true;
        return false;
      });

      if (yearsToFetch.length === 0) {
        setIsLoading(false);
        return;
      }

      const hasMissingInRam = yearsToFetch.some(y => !getCachedYearlyTaxSummary(storeId, y));
      if (hasMissingInRam) {
        setIsLoading(true);
      }
      setLoadError('');

      try {
        yearsToFetch.forEach(y => checkedYearsInMountRef.current.add(y));
        const loaded = await Promise.all(
          yearsToFetch.map(y => loadYearlyTaxSummary(storeId, y, opts))
        );
        setSummariesByYear(prev => {
          const next = { ...prev };
          loaded.forEach(item => {
            next[item.summaryYear] = item;
          });
          return next;
        });
      } catch (err: any) {
        yearsToFetch.forEach(y => checkedYearsInMountRef.current.delete(y));
        console.error('Lỗi tải dữ liệu tổng hợp doanh thu năm:', err);
        setLoadError(err?.message || 'Không thể tải dữ liệu tổng hợp doanh thu. Vui lòng thử làm mới lại.');
      } finally {
        setIsLoading(false);
      }
    },
    [storeId]
  );

  // Tải & tự động vá ngày mới năm đang chọn mỗi khi mở mục Bán Hàng (KHÔNG phụ thuộc fromDate/toDate -> đổi ngày 0 Read!)
  useEffect(() => {
    void ensureYearsLoaded([selectedYear], { forceRefreshFromServer: true });
  }, [selectedYear, ensureYearsLoaded]);

  // Lắng nghe cập nhật tức thì từ RAM cache (khi vừa thanh toán/hủy đơn trên cùng thiết bị -> 0 Read)
  useEffect(() => {
    if (!storeId) return;
    return subscribeTaxSummaryCache(() => {
      setSummariesByYear(prev => {
        const next = { ...prev };
        let changed = false;
        const keys = new Set<number>([...Object.keys(prev).map(Number), selectedYear]);
        for (const y of keys) {
          const cached = getCachedYearlyTaxSummary(storeId, y);
          if (cached && prev[y]?.updatedAt !== cached.updatedAt) {
            next[y] = cached;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
  }, [storeId, selectedYear]);

  // Nếu khoảng ngày in sổ [fromDate, toDate] chạm sang năm khác (VD chọn tháng 12 năm ngoái), tự nạp nhẹ 1 doc của năm đó
  useEffect(() => {
    const yStart = /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? parseInt(fromDate.slice(0, 4), 10) : NaN;
    const yEnd = /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? parseInt(toDate.slice(0, 4), 10) : NaN;
    const extraYears: number[] = [];
    if (Number.isFinite(yStart) && yStart !== selectedYear) extraYears.push(yStart);
    if (Number.isFinite(yEnd) && yEnd !== selectedYear && yEnd !== yStart) extraYears.push(yEnd);
    if (extraYears.length > 0) {
      void ensureYearsLoaded(extraYears, { forceRefreshFromServer: true });
    }
  }, [fromDate, toDate, selectedYear, ensureYearsLoaded]);

  const handleManualRefresh = async () => {
    if (!storeId || isRefreshingServer) return;
    setIsRefreshingServer(true);
    setSyncNotice('');
    try {
      await ensureYearsLoaded([selectedYear], { rebuildFromDailyStats: true });
      setSyncNotice(`Đã cập nhật số liệu mới nhất năm ${selectedYear}.`);
      setTimeout(() => setSyncNotice(''), 3500);
    } finally {
      setIsRefreshingServer(false);
    }
  };

  const handleRebuildSelectedRange = async () => {
    if (!storeId || isRebuildingRange) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate) || fromDate > toDate || toDate > todayVn) {
      alert('Vui lòng chọn khoảng Từ ngày – Đến ngày hợp lệ (không vượt quá hôm nay) trước khi đồng bộ.');
      return;
    }
    setIsRebuildingRange(true);
    setSyncNotice('');
    try {
      const res = await rebuildTaxRangeFromInvoices(storeId, fromDate, toDate);
      const yStart = parseInt(fromDate.slice(0, 4), 10);
      const yEnd = parseInt(toDate.slice(0, 4), 10);
      const affected = [...new Set([selectedYear, yStart, yEnd])];
      setSummariesByYear(prev => {
        const next = { ...prev };
        for (const y of affected) {
          const cached = getCachedYearlyTaxSummary(storeId, y);
          if (cached) next[y] = cached;
        }
        return next;
      });
      setSyncNotice(
        `Đã đối chiếu từ hóa đơn gốc (${format(parseISO(fromDate), 'dd/MM/yyyy')} – ${format(parseISO(toDate), 'dd/MM/yyyy')}): ${res.daysWithSales} ngày có bán hàng · ${res.invoiceCount} hóa đơn · ${res.totalRevenue.toLocaleString('vi-VN')}đ.`
      );
    } catch (err: any) {
      console.error('Lỗi đồng bộ khoảng ngày từ hóa đơn gốc:', err);
      alert(err?.message || 'Không thể đồng bộ từ hóa đơn gốc. Vui lòng kiểm tra kết nối mạng.');
    } finally {
      setIsRebuildingRange(false);
    }
  };

  const handleSaveHkd = async () => {
    if (!onSaveTaxBusinessInfo || isSavingHkd) return;
    setIsSavingHkd(true);
    try {
      const cleaned: TaxBusinessInfo = {
        name: hkdInfo.name.trim(),
        taxCode: hkdInfo.taxCode.trim(),
        address: hkdInfo.address.trim(),
        businessLocation: hkdInfo.businessLocation.trim(),
      };
      await onSaveTaxBusinessInfo(cleaned);
      setHkdInfo(cleaned);
      setIsHkdDirty(false);
      setHkdSavedToast(true);
      setTimeout(() => setHkdSavedToast(false), 3000);
    } catch (err) {
      console.error('Lỗi lưu thông tin Hộ kinh doanh:', err);
      alert('Không thể lưu thông tin Hộ kinh doanh. Vui lòng thử lại.');
    } finally {
      setIsSavingHkd(false);
    }
  };

  const currentYearSummary = summariesByYear[selectedYear];

  // Hàm cộng tổng doanh thu trong khoảng tháng [startMonth..endMonth] trực tiếp từ map ngày trong RAM (0ms)
  const getPeriodSummary = useCallback(
    (startMonth: number, endMonth: number) => {
      const revenues: Record<string, number> = currentYearSummary?.dailyRevenues || {};
      const counts: Record<string, number> = currentYearSummary?.dailyInvoiceCounts || {};
      let revenue = 0;
      let activeDays = 0;
      let invoiceCount = 0;

      for (const [dateStr, val] of Object.entries(revenues)) {
        const y = parseInt(dateStr.slice(0, 4), 10);
        const m = parseInt(dateStr.slice(5, 7), 10);
        if (y === selectedYear && m >= startMonth && m <= endMonth && val > 0) {
          revenue += val;
          activeDays += 1;
          invoiceCount += counts[dateStr] || 0;
        }
      }

      const mStartStr = String(startMonth).padStart(2, '0');
      const startDStr = `${selectedYear}-${mStartStr}-01`;
      const endOfLastMonth = format(endOfMonth(new Date(selectedYear, endMonth - 1, 1)), 'yyyy-MM-dd');
      const clampedEndDStr = endOfLastMonth > todayVn ? todayVn : endOfLastMonth;

      return {
        revenue,
        activeDays,
        invoiceCount,
        startMonth,
        endMonth,
        rangeStart: startDStr,
        rangeEnd: clampedEndDStr >= startDStr ? clampedEndDStr : startDStr,
      };
    },
    [currentYearSummary, selectedYear, todayVn]
  );

  const monthSummaries = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const m = idx + 1;
        return {
          month: m,
          title: `Tháng ${m}`,
          info: getPeriodSummary(m, m),
        };
      }),
    [getPeriodSummary]
  );

  const q1Info = useMemo(() => getPeriodSummary(1, 3), [getPeriodSummary]);
  const q2Info = useMemo(() => getPeriodSummary(4, 6), [getPeriodSummary]);
  const q3Info = useMemo(() => getPeriodSummary(7, 9), [getPeriodSummary]);
  const q4Info = useMemo(() => getPeriodSummary(10, 12), [getPeriodSummary]);

  const firstHalfInfo = useMemo(
    () => ({
      revenue: q1Info.revenue + q2Info.revenue,
      activeDays: q1Info.activeDays + q2Info.activeDays,
      invoiceCount: q1Info.invoiceCount + q2Info.invoiceCount,
      rangeStart: q1Info.rangeStart,
      rangeEnd: q2Info.rangeEnd,
    }),
    [q1Info, q2Info]
  );

  const secondHalfInfo = useMemo(
    () => ({
      revenue: q3Info.revenue + q4Info.revenue,
      activeDays: q3Info.activeDays + q4Info.activeDays,
      invoiceCount: q3Info.invoiceCount + q4Info.invoiceCount,
      rangeStart: q3Info.rangeStart,
      rangeEnd: q4Info.rangeEnd,
    }),
    [q3Info, q4Info]
  );

  const yearInfo = useMemo(
    () => ({
      revenue: firstHalfInfo.revenue + secondHalfInfo.revenue,
      activeDays: firstHalfInfo.activeDays + secondHalfInfo.activeDays,
      invoiceCount: firstHalfInfo.invoiceCount + secondHalfInfo.invoiceCount,
    }),
    [firstHalfInfo, secondHalfInfo]
  );

  // Các mốc chọn nhanh khoảng ngày in sổ S1a-HKD
  const applyPreset = (preset: 'today' | 'yesterday' | 'this_month' | 'this_quarter' | 'this_year') => {
    const todayDate = parseISO(`${todayVn}T00:00:00`);
    if (preset === 'today') {
      setFromDate(todayVn);
      setToDate(todayVn);
      setSelectedYear(currentYear);
    } else if (preset === 'yesterday') {
      const yest = format(subDays(todayDate, 1), 'yyyy-MM-dd');
      setFromDate(yest);
      setToDate(yest);
      setSelectedYear(parseInt(yest.slice(0, 4), 10));
    } else if (preset === 'this_month') {
      const mStart = `${todayVn.slice(0, 7)}-01`;
      setFromDate(mStart);
      setToDate(todayVn);
      setSelectedYear(currentYear);
    } else if (preset === 'this_quarter') {
      const curMonth = parseInt(todayVn.slice(5, 7), 10);
      const qStartMonth = Math.floor((curMonth - 1) / 3) * 3 + 1;
      const qStart = `${currentYear}-${String(qStartMonth).padStart(2, '0')}-01`;
      setFromDate(qStart);
      setToDate(todayVn);
      setSelectedYear(currentYear);
    } else if (preset === 'this_year') {
      const yStart = `${selectedYear}-01-01`;
      const yEnd = selectedYear === currentYear ? todayVn : `${selectedYear}-12-31`;
      setFromDate(yStart);
      setToDate(yEnd);
    }
  };

  // Tính doanh thu từng ngày trong khoảng [fromDate, toDate] trực tiếp trên RAM (0ms, 0 Read)
  // Ghi đầy đủ tất cả các ngày trong khoảng chọn vào sổ (ngày không bán hàng vẫn ghi dòng doanh thu = 0đ)
  const dailyData = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return [];
    const effectiveEndStr = toDate > todayVn ? todayVn : toDate;
    if (fromDate > effectiveEndStr) return [];

    const start = parseISO(fromDate);
    const end = parseISO(effectiveEndStr);
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) return [];

    const daysInInterval = eachDayOfInterval({ start, end });
    const rows: { date: Date; dateStr: string; revenue: number; invoiceCount: number }[] = [];

    for (const day of daysInInterval) {
      const dayStr = format(day, 'yyyy-MM-dd');
      const y = parseInt(dayStr.slice(0, 4), 10);
      const summary = summariesByYear[y];
      const revenue = summary?.dailyRevenues?.[dayStr] || 0;
      rows.push({
        date: day,
        dateStr: dayStr,
        revenue,
        invoiceCount: summary?.dailyInvoiceCounts?.[dayStr] || 0,
      });
    }

    return rows;
  }, [summariesByYear, fromDate, toDate, todayVn]);

  const totalRangeRevenue = useMemo(
    () => dailyData.reduce((sum, d) => sum + d.revenue, 0),
    [dailyData]
  );

  const isSelectedRangeValid =
    /^\d{4}-\d{2}-\d{2}$/.test(fromDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(toDate) &&
    fromDate <= toDate &&
    toDate <= todayVn;

  const canPrintBook = isSelectedRangeValid && !isLoading;

  const handlePrintReport = () => {
    if (!isSelectedRangeValid) {
      alert('Vui lòng chọn khoảng Từ ngày – Đến ngày hợp lệ và không vượt quá ngày hôm nay.');
      return;
    }

    // Tự động lưu ngầm thông tin HKD nếu người dùng vừa nhập/sửa trước khi bấm In Sổ
    if (isHkdDirty && onSaveTaxBusinessInfo) {
      void handleSaveHkd();
    }

    const printWindow = window.open('', '_blank');
    if (!printWindow) return;

    const rowsHtml = dailyData
      .map(
        d => `
      <tr>
        <td>${format(d.date, 'dd/MM/yyyy')}</td>
        <td class="text-left">Doanh thu dịch vụ ăn uống</td>
        <td class="text-right">${d.revenue.toLocaleString('vi-VN')}</td>
      </tr>
    `
      )
      .join('');

    const html = `
      <html>
        <head>
          <title>In Sổ S1a-HKD - Từ ${format(parseISO(fromDate), 'dd/MM/yyyy')} đến ${format(parseISO(toDate), 'dd/MM/yyyy')}</title>
          <style>
            body { font-family: 'Times New Roman', serif; padding: 20px; font-size: 14px; max-width: 800px; margin: 0 auto; }
            .top-header { display: flex; justify-content: space-between; margin-bottom: 30px; }
            .top-left { font-weight: bold; }
            .top-left p { margin: 2px 0; }
            .top-right { text-align: center; font-style: italic; }
            .top-right p { margin: 2px 0; }
            .title-section { text-align: center; margin-bottom: 20px; }
            .title-section h2 { margin: 0; font-size: 18px; text-transform: uppercase; }
            .title-section p { margin: 5px 0; }
            table { width: 100%; border-collapse: collapse; margin-top: 10px; }
            th, td { border: 1px solid black; padding: 8px; text-align: center; }
            .text-right { text-align: right; }
            .text-left { text-align: left; }
            .footer { margin-top: 50px; display: flex; justify-content: space-between; padding: 0 50px; }
            .unit { text-align: right; font-style: italic; margin-bottom: 5px; }
          </style>
        </head>
        <body>
          <div class="top-header">
            <div class="top-left">
              <p>HỘ, CÁ NHÂN KINH DOANH: ${hkdInfo.name}</p>
              <p>Địa chỉ: ${hkdInfo.address}</p>
              <p>Mã số thuế: ${hkdInfo.taxCode}</p>
            </div>
            <div class="top-right">
              <p style="font-weight: bold; font-style: normal;">Mẫu số S1a-HKD</p>
              <p>(Kèm theo Thông tư số 152/2025/TT-BTC</p>
              <p>ngày 31 tháng 12 năm 2025 của Bộ trưởng Bộ Tài chính)</p>
            </div>
          </div>
          
          <div class="title-section">
            <h2>SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ</h2>
            <p>Địa điểm kinh doanh: ${hkdInfo.businessLocation}</p>
            <p>Kỳ kê khai: Từ ${format(parseISO(fromDate), 'dd/MM/yyyy')} đến ${format(parseISO(toDate), 'dd/MM/yyyy')}</p>
          </div>
          
          <div class="unit">Đơn vị tính: VNĐ</div>
          
          <table>
            <thead>
              <tr>
                <th>Ngày tháng</th>
                <th>Diễn giải</th>
                <th>Số tiền</th>
              </tr>
              <tr style="font-weight: bold;">
                <th>A</th>
                <th>B</th>
                <th>1</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
              <tr style="font-weight: bold;">
                <td colspan="2">Tổng cộng</td>
                <td class="text-right">${totalRangeRevenue.toLocaleString('vi-VN')}</td>
              </tr>
            </tbody>
          </table>
          <div class="footer">
            <div style="text-align: center;">
              <p><strong>Người ghi sổ</strong></p>
              <p style="margin-top: 80px;">(Ký, ghi rõ họ tên)</p>
            </div>
            <div style="text-align: center;">
              <p>Ngày ..... tháng ..... năm .......</p>
              <p><strong>Đại diện hộ kinh doanh/ Cá nhân kinh doanh</strong></p>
              <p style="margin-top: 80px;">(Ký, ghi rõ họ tên, đóng dấu (nếu có))</p>
            </div>
          </div>
        </body>
      </html>
    `;
    printWindow.document.write(html);
    printWindow.document.close();
    setTimeout(() => {
      printWindow.print();
      printWindow.close();
    }, 500);
  };

  const yesterdayVn = useMemo(
    () => format(subDays(parseISO(`${todayVn}T00:00:00`), 1), 'yyyy-MM-dd'),
    [todayVn]
  );
  const thisMonthStartVn = `${todayVn.slice(0, 7)}-01`;
  const thisQuarterStartVn = useMemo(() => {
    const curMonth = parseInt(todayVn.slice(5, 7), 10);
    const qStartMonth = Math.floor((curMonth - 1) / 3) * 3 + 1;
    return `${currentYear}-${String(qStartMonth).padStart(2, '0')}-01`;
  }, [todayVn, currentYear]);
  const selectedYearStartVn = `${selectedYear}-01-01`;
  const selectedYearEndVn = selectedYear === currentYear ? todayVn : `${selectedYear}-12-31`;

  return (
    <div className="p-4 md:p-8 space-y-6 pb-20 h-full overflow-y-auto">
      {loadError && (
        <div role="status" className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-sm">
          {loadError}
        </div>
      )}

      {syncNotice && (
        <div role="status" className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-sm flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{syncNotice}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2">
        <div>
          <h2 className="text-2xl font-bold flex items-center gap-2">
            <FileText className="w-6 h-6 text-emerald-500" />
            Sổ thống kê & Báo cáo bán hàng
          </h2>
          <p className="text-gray-500 text-sm">Tổng hợp doanh thu kê khai thuế định kỳ và in sổ doanh thu bán hàng S1a-HKD mỗi ngày.</p>
        </div>
      </div>

      <div className="flex gap-4 border-b border-black/5 dark:border-white/5">
        <button
          onClick={() => setTaxRevenueType('under_1b')}
          className={cn(
            'pb-4 px-4 text-sm font-bold transition-all border-b-2 cursor-pointer',
            taxRevenueType === 'under_1b'
              ? 'border-emerald-500 text-emerald-600 dark:text-emerald-500'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          )}
        >
          Doanh thu &lt; 1 tỷ/năm
        </button>
        <button
          onClick={() => setTaxRevenueType('over_1b')}
          className={cn(
            'pb-4 px-4 text-sm font-bold transition-all border-b-2 cursor-pointer',
            taxRevenueType === 'over_1b'
              ? 'border-emerald-500 text-emerald-600 dark:text-emerald-500'
              : 'border-transparent text-gray-500 hover:text-gray-900 dark:hover:text-white'
          )}
        >
          Doanh thu &gt; 1 tỷ/năm
        </button>
      </div>

      {taxRevenueType === 'over_1b' ? (
        <div className="bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-500 rounded-2xl p-6 text-center">
          <p className="font-bold text-lg">Liên hệ admin SĐT/ zalo : 0988409798 để được hỗ trợ</p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 1. THẺ TỔNG HỢP DOANH THU KÊ KHAI THUẾ */}
          <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl p-5 md:p-6">
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 mb-6">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="font-bold text-lg">Tổng hợp doanh thu</h3>
                <select
                  value={selectedYear}
                  onChange={e => {
                    const y = Number(e.target.value);
                    setSelectedYear(y);
                    if (y === currentYear) {
                      setFromDate(todayVn);
                      setToDate(todayVn);
                    } else {
                      setFromDate(`${y}-01-01`);
                      setToDate(`${y}-12-31`);
                    }
                  }}
                  className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-lg px-3 py-1.5 font-bold text-sm outline-none focus:border-emerald-500 cursor-pointer"
                >
                  {[...Array(5)].map((_, i) => {
                    const year = currentYear - i;
                    return (
                      <option key={year} value={year}>
                        Năm {year}
                      </option>
                    );
                  })}
                </select>

                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshingServer || isLoading}
                  title="Cập nhật lại số tổng hợp mới nhất từ máy chủ"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 text-xs font-semibold text-gray-600 dark:text-gray-300 hover:border-emerald-500/50 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={cn('w-3.5 h-3.5', (isRefreshingServer || isLoading) && 'animate-spin text-emerald-500')} />
                  <span>{isLoading ? 'Đang nạp...' : 'Làm mới'}</span>
                </button>
              </div>

              <div className="flex flex-wrap bg-black/5 dark:bg-white/5 p-1 rounded-xl">
                {[
                  { id: 'month', label: 'Theo Tháng' },
                  { id: 'quarter', label: 'Theo Quý' },
                  { id: 'half', label: '6 Tháng' },
                  { id: 'year', label: 'Cả Năm' },
                ].map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSummaryViewMode(tab.id as any)}
                    className={cn(
                      'px-3.5 py-1.5 rounded-lg text-sm font-bold transition-all cursor-pointer',
                      summaryViewMode === tab.id
                        ? 'bg-white dark:bg-[#151619] shadow-sm text-emerald-600 dark:text-emerald-500'
                        : 'text-gray-500 hover:text-gray-900 dark:hover:text-white'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {summaryViewMode === 'month' && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                {monthSummaries.map(({ month, title, info }) => {
                  const isFutureMonth = selectedYear === currentYear && month > parseInt(todayVn.slice(5, 7), 10);
                  const isSelectedRange = fromDate === info.rangeStart && toDate === info.rangeEnd;
                  return (
                    <button
                      key={month}
                      type="button"
                      disabled={isFutureMonth}
                      onClick={() => {
                        setFromDate(info.rangeStart);
                        setToDate(info.rangeEnd);
                      }}
                      title={isFutureMonth ? 'Tháng chưa tới' : `Bấm để xem & in sổ ${title}/${selectedYear}`}
                      className={cn(
                        'text-left bg-white dark:bg-[#151619] border rounded-xl p-3.5 shadow-sm transition-all',
                        isFutureMonth
                          ? 'opacity-45 cursor-not-allowed border-black/5 dark:border-white/5'
                          : isSelectedRange
                            ? 'border-emerald-500 ring-1 ring-emerald-500/40 cursor-pointer'
                            : 'border-black/5 dark:border-white/5 hover:border-emerald-500/40 cursor-pointer'
                      )}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <p className="text-xs text-gray-500 font-bold uppercase">{title}</p>
                        {info.activeDays > 0 && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold">
                            {info.activeDays} ngày
                          </span>
                        )}
                      </div>
                      <p className="text-base font-bold text-emerald-600 dark:text-emerald-500 truncate">
                        {info.revenue.toLocaleString('vi-VN')}đ
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {summaryViewMode === 'quarter' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { title: 'Quý 1', sub: 'Tháng 1 – 3', info: q1Info },
                  { title: 'Quý 2', sub: 'Tháng 4 – 6', info: q2Info },
                  { title: 'Quý 3', sub: 'Tháng 7 – 9', info: q3Info },
                  { title: 'Quý 4', sub: 'Tháng 10 – 12', info: q4Info },
                ].map(({ title, sub, info }) => {
                  const isFutureQuarter =
                    selectedYear === currentYear && info.startMonth > parseInt(todayVn.slice(5, 7), 10);
                  const isSelectedRange = fromDate === info.rangeStart && toDate === info.rangeEnd;
                  return (
                    <button
                      key={title}
                      type="button"
                      disabled={isFutureQuarter}
                      onClick={() => {
                        setFromDate(info.rangeStart);
                        setToDate(info.rangeEnd);
                      }}
                      title={isFutureQuarter ? 'Quý chưa tới' : `Bấm để chọn kỳ in sổ ${title}`}
                      className={cn(
                        'text-left bg-white dark:bg-[#151619] border rounded-xl p-4 shadow-sm flex flex-col justify-between transition-all',
                        isFutureQuarter
                          ? 'opacity-50 cursor-not-allowed border-black/5 dark:border-white/5'
                          : isSelectedRange
                            ? 'border-emerald-500 ring-1 ring-emerald-500/40 cursor-pointer'
                            : 'border-black/5 dark:border-white/5 hover:border-emerald-500/40 cursor-pointer'
                      )}
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <p className="text-xs text-gray-500 font-bold uppercase">
                            {title} <span className="font-normal opacity-75">({sub})</span>
                          </p>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
                            {info.activeDays > 0 ? `${info.activeDays} ngày bán` : '0 ngày bán'}
                          </span>
                        </div>
                        <p className="text-xl font-bold text-emerald-600 dark:text-emerald-500 mt-1">
                          {info.revenue.toLocaleString('vi-VN')}đ
                        </p>
                      </div>
                      {info.invoiceCount > 0 && (
                        <p className="text-[11px] text-gray-400 mt-2 pt-2 border-t border-black/5 dark:border-white/5">
                          Tổng cộng {info.invoiceCount.toLocaleString('vi-VN')} hóa đơn
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {summaryViewMode === 'half' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { title: '6 Tháng Đầu Năm', sub: 'Tháng 1 – 6', info: firstHalfInfo },
                  { title: '6 Tháng Cuối Năm', sub: 'Tháng 7 – 12', info: secondHalfInfo },
                ].map(({ title, sub, info }) => (
                  <button
                    key={title}
                    type="button"
                    onClick={() => {
                      if (info.rangeStart <= todayVn) {
                        setFromDate(info.rangeStart);
                        setToDate(info.rangeEnd > todayVn ? todayVn : info.rangeEnd);
                      }
                    }}
                    className="text-left bg-white dark:bg-[#151619] border border-black/5 dark:border-white/5 hover:border-emerald-500/40 rounded-xl p-5 shadow-sm flex flex-col justify-between transition-all cursor-pointer"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-500 font-bold uppercase">
                          {title} <span className="font-normal opacity-75">({sub})</span>
                        </p>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
                          {info.activeDays} ngày phát sinh
                        </span>
                      </div>
                      <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-500">
                        {info.revenue.toLocaleString('vi-VN')}đ
                      </p>
                    </div>
                    {info.invoiceCount > 0 && (
                      <p className="text-xs text-gray-400 mt-3 pt-2 border-t border-black/5 dark:border-white/5">
                        Tổng cộng {info.invoiceCount.toLocaleString('vi-VN')} hóa đơn
                      </p>
                    )}
                  </button>
                ))}
              </div>
            )}

            {summaryViewMode === 'year' && (
              <div className="grid grid-cols-1 gap-4">
                <div className="bg-white dark:bg-[#151619] border border-black/5 dark:border-white/5 rounded-xl p-6 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 mb-1">
                      <p className="text-sm text-gray-500 font-bold uppercase">Tổng Doanh Thu Cả Năm {selectedYear}</p>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
                        {yearInfo.activeDays} ngày phát sinh
                      </span>
                    </div>
                    <p className="text-3xl font-bold text-blue-600 dark:text-blue-500">
                      {yearInfo.revenue.toLocaleString('vi-VN')}đ
                    </p>
                  </div>
                  <div className="text-left md:text-right">
                    <p className="text-xs text-gray-400 font-medium">
                      Tổng hợp từ {yearInfo.invoiceCount.toLocaleString('vi-VN')} hóa đơn hoàn thành trong năm {selectedYear}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 2. THÔNG TIN HỘ KINH DOANH (LƯU CỐ ĐỊNH VÀO CÀI ĐẶT QUÁN) */}
          <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl p-5 md:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/5 dark:border-white/5 pb-3">
              <div>
                <h3 className="font-bold text-lg">Thông tin Hộ kinh doanh</h3>
                <p className="text-xs text-gray-500">Nhập 1 lần để tự động điền lên tiêu đề Sổ doanh thu S1a-HKD mỗi ngày.</p>
              </div>
              {onSaveTaxBusinessInfo && (
                <button
                  type="button"
                  onClick={handleSaveHkd}
                  disabled={isSavingHkd || (!isHkdDirty && !hkdSavedToast)}
                  className={cn(
                    'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer',
                    hkdSavedToast
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                      : isHkdDirty
                        ? 'bg-emerald-500 hover:bg-emerald-600 text-white shadow-sm'
                        : 'bg-black/5 dark:bg-white/5 text-gray-400 cursor-default'
                  )}
                >
                  {isSavingHkd ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : hkdSavedToast ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{hkdSavedToast ? 'Đã lưu thông tin' : isHkdDirty ? 'Lưu thông tin HKD' : 'Đã lưu cố định'}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Tên Hộ, Cá nhân KD</label>
                <input
                  type="text"
                  value={hkdInfo.name}
                  onChange={e => {
                    setHkdInfo({ ...hkdInfo, name: e.target.value });
                    setIsHkdDirty(true);
                  }}
                  className="w-full bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 outline-none focus:border-emerald-500"
                  placeholder="VD: Hộ KD Nguyễn Văn A"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Mã số thuế</label>
                <input
                  type="text"
                  value={hkdInfo.taxCode}
                  onChange={e => {
                    setHkdInfo({ ...hkdInfo, taxCode: e.target.value });
                    setIsHkdDirty(true);
                  }}
                  className="w-full bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 outline-none focus:border-emerald-500"
                  placeholder="Nhập mã số thuế"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Địa chỉ</label>
                <input
                  type="text"
                  value={hkdInfo.address}
                  onChange={e => {
                    setHkdInfo({ ...hkdInfo, address: e.target.value });
                    setIsHkdDirty(true);
                  }}
                  className="w-full bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 outline-none focus:border-emerald-500"
                  placeholder="Địa chỉ đăng ký kinh doanh"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Địa điểm kinh doanh</label>
                <input
                  type="text"
                  value={hkdInfo.businessLocation}
                  onChange={e => {
                    setHkdInfo({ ...hkdInfo, businessLocation: e.target.value });
                    setIsHkdDirty(true);
                  }}
                  className="w-full bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 outline-none focus:border-emerald-500"
                  placeholder="Nơi diễn ra hoạt động kinh doanh"
                />
              </div>
            </div>
          </div>

          {/* 3. THANH CHỌN KỲ KÊ KHAI / NGÀY IN SỔ & NÚT IN SỔ */}
          <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-gray-500 uppercase flex items-center gap-1 mr-1">
                <Calendar className="w-3.5 h-3.5" /> Chọn nhanh:
              </span>
              {[
                { id: 'today', label: 'Hôm nay', active: fromDate === todayVn && toDate === todayVn },
                { id: 'yesterday', label: 'Hôm qua', active: fromDate === yesterdayVn && toDate === yesterdayVn },
                { id: 'this_month', label: 'Tháng này', active: fromDate === thisMonthStartVn && toDate === todayVn },
                { id: 'this_quarter', label: 'Quý này', active: fromDate === thisQuarterStartVn && toDate === todayVn },
                { id: 'this_year', label: `Cả năm ${selectedYear}`, active: fromDate === selectedYearStartVn && toDate === selectedYearEndVn },
              ].map(p => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyPreset(p.id as any)}
                  className={cn(
                    'px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer',
                    p.active
                      ? 'bg-emerald-500 text-white shadow-sm'
                      : 'bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 text-gray-600 dark:text-gray-300 hover:border-emerald-500/40'
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap justify-between items-center gap-4 pt-1">
              <div className="flex flex-wrap items-center gap-3 md:gap-4">
                <div className="flex items-center gap-2">
                  <label className="text-sm font-bold">Từ ngày:</label>
                  <input
                    type="date"
                    max={todayVn}
                    className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-3.5 py-2 text-sm font-bold outline-none focus:border-emerald-500"
                    value={fromDate}
                    onChange={e => {
                      const nextFrom = e.target.value;
                      setFromDate(nextFrom);
                      if (nextFrom && toDate && nextFrom > toDate) {
                        setToDate(nextFrom);
                      }
                    }}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-sm font-bold">Đến ngày:</label>
                  <input
                    type="date"
                    min={fromDate}
                    max={todayVn}
                    className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-3.5 py-2 text-sm font-bold outline-none focus:border-emerald-500"
                    value={toDate}
                    onChange={e => setToDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {currentUser?.role === 'admin' && (
                  <button
                    type="button"
                    onClick={handleRebuildSelectedRange}
                    disabled={isRebuildingRange || !isSelectedRangeValid}
                    title="Chỉ dùng khi cần quét kiểm tra lại trực tiếp từ hóa đơn gốc cho khoảng ngày đang chọn"
                    className="flex items-center gap-1.5 px-3 py-2 bg-white dark:bg-[#151619] hover:border-blue-500/50 border border-black/10 dark:border-white/10 text-gray-600 dark:text-gray-300 rounded-xl text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={cn('w-3.5 h-3.5', isRebuildingRange && 'animate-spin text-blue-500')} />
                    <span>{isRebuildingRange ? 'Đang đối chiếu...' : 'Đối chiếu lại từ hóa đơn'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handlePrintReport}
                  disabled={!canPrintBook}
                  className="flex items-center gap-2 px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-sm font-bold transition-all shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Printer className="w-4 h-4" /> In Sổ
                </button>
              </div>
            </div>
          </div>

          {/* 4. BẢNG SỔ DOANH THU BÁN HÀNG S1a-HKD */}
          <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[600px]">
              <thead>
                <tr>
                  <th colSpan={3} className="px-6 py-4 text-center bg-black/5 dark:bg-white/5">
                    <h4 className="font-bold text-lg">SỔ DOANH THU BÁN HÀNG HÓA, DỊCH VỤ</h4>
                    <p className="text-sm font-normal text-gray-500">
                      Kỳ kê khai:{' '}
                      {isSelectedRangeValid
                        ? `Từ ${format(parseISO(fromDate), 'dd/MM/yyyy')} đến ${format(parseISO(toDate), 'dd/MM/yyyy')}`
                        : 'Vui lòng chọn khoảng ngày hợp lệ'}
                    </p>
                  </th>
                </tr>
                <tr className="bg-black/10 dark:bg-white/10 text-gray-700 dark:text-gray-300 text-xs uppercase tracking-wider">
                  <th className="px-6 py-3 font-medium w-1/4">Ngày tháng (A)</th>
                  <th className="px-6 py-3 font-medium w-1/2">Diễn giải (B)</th>
                  <th className="px-6 py-3 font-medium text-right w-1/4">Số tiền (1)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/5">
                {isLoading ? (
                  <tr>
                    <td colSpan={3} className="px-6 py-8 text-center text-gray-500 italic">
                      Đang tải sổ doanh thu...
                    </td>
                  </tr>
                ) : dailyData.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-6 py-8 text-center text-gray-500 italic">
                      Vui lòng chọn khoảng ngày hợp lệ (không vượt quá hôm nay)
                    </td>
                  </tr>
                ) : (
                  <>
                    {dailyData.map(d => (
                      <tr key={d.dateStr} className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors">
                        <td className="px-6 py-3 text-sm font-bold">{format(d.date, 'dd/MM/yyyy')}</td>
                        <td className="px-6 py-3 text-sm text-gray-600 dark:text-gray-400">
                          Doanh thu dịch vụ ăn uống
                        </td>
                        <td
                          className={cn(
                            'px-6 py-3 text-right font-mono font-bold',
                            d.revenue > 0
                              ? 'text-emerald-600 dark:text-emerald-500'
                              : 'text-gray-400 dark:text-gray-500'
                          )}
                        >
                          {d.revenue.toLocaleString('vi-VN')}đ
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-emerald-500/10">
                      <td
                        colSpan={2}
                        className="px-6 py-4 text-sm font-bold text-right uppercase text-emerald-700 dark:text-emerald-400"
                      >
                        Tổng cộng ({dailyData.length} ngày)
                      </td>
                      <td className="px-6 py-4 text-right font-mono font-bold text-emerald-600 dark:text-emerald-500 text-lg">
                        {totalRangeRevenue.toLocaleString('vi-VN')}đ
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
