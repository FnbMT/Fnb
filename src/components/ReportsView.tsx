import React, { useState, useMemo, useEffect } from 'react';
import {
  BarChart3,
  UtensilsCrossed,
  Check,
  Printer,
  Eye,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  X
} from 'lucide-react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  BarChart,
  Bar,
  Cell
} from 'recharts';
import { parseISO } from 'date-fns';
import * as XLSX from 'xlsx';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { cn } from '../lib/utils';
import { Invoice, CashTransaction, User } from '../types';
import { getVietnamBusinessDate } from '../utils/firestoreDateHelper';
import { validInvoiceAmount } from '../utils/dataIntegrity';
import {
  legacyReceiptCandidates,
  MissingInvoiceReceiptError,
  type InvoiceCancellation
} from '../services/dataOperations';
import { safeFormatDate } from './SummaryView';

const paymentMethodMap: Record<string, string> = {
  cash: 'Tiền mặt',
  transfer: 'Chuyển khoản',
  qr: 'QR Code',
  card: 'Thẻ'
};

export interface ReportsViewProps {
  invoices: Invoice[];
  activeOrdersCount: number;
  businessDate?: string;
  isDataReady?: boolean;
  currentUser: User | null;
  onPrint: (data: any) => void;
  onDeleteInvoice?: (invoiceId: string, confirmedReceiptId?: string) => Promise<InvoiceCancellation>;
}

export const ReportsView: React.FC<ReportsViewProps> = ({
  invoices,
  activeOrdersCount,
  businessDate,
  isDataReady = false,
  currentUser,
  onPrint,
  onDeleteInvoice
}) => {
  const todayVn = businessDate || getVietnamBusinessDate();
  const isAdmin = currentUser?.role === 'admin';
  const isAdminOrManager = currentUser?.role === 'admin' || currentUser?.role === 'manager';

  // State cho bảng hóa đơn bán hàng trong ngày
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [rowsPerPage, setRowsPerPage] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [isExporting, setIsExporting] = useState(false);

  // State xem chi tiết & xóa/hủy hóa đơn (đồng bộ 100% với SummaryView)
  const [loadingInvoiceDetailId, setLoadingInvoiceDetailId] = useState<string | null>(null);
  const [viewingInvoice, setViewingInvoice] = useState<Invoice | null>(null);
  const [confirmDeleteInvoice, setConfirmDeleteInvoice] = useState<Invoice | null>(null);
  const [isDeletingInvoice, setIsDeletingInvoice] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [receiptReview, setReceiptReview] = useState<{
    invoiceId: string;
    candidates: CashTransaction[];
    selectedId: string;
  } | null>(null);

  useEffect(() => {
    setCancelError('');
    setReceiptReview(null);
  }, [confirmDeleteInvoice?.id]);

  // Lọc chuẩn hóa đơn bán hàng trong ngày hiện tại của cửa hàng (0 extra Firestore reads — tái sử dụng 100% từ listener hôm nay của App)
  const todayInvoices = useMemo(() => {
    const storeId = currentUser?.storeId;
    return (invoices || [])
      .filter(inv => {
        if (inv.status === 'cancelled') return false;
        if (storeId && inv.storeId && inv.storeId !== storeId) return false;
        const invDateStr = inv.businessDate || getVietnamBusinessDate(inv.date);
        return invDateStr === todayVn;
      })
      .sort((a, b) =>
        String(b.completedAt || b.date || '').localeCompare(String(a.completedAt || a.date || ''))
      );
  }, [invoices, todayVn, currentUser?.storeId]);

  const todayRevenue = useMemo(
    () => todayInvoices.reduce((sum, inv) => sum + (Number.isFinite(inv.total) ? inv.total : 0), 0),
    [todayInvoices]
  );
  const todayOrders = todayInvoices.length;

  const chartData = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const hour = i * 2;
      const label = `${hour.toString().padStart(2, '0')}:00`;
      const revenue = todayInvoices.reduce((sum, inv) => {
        let invHour = 0;
        try {
          const d = new Date(inv.date);
          invHour = parseInt(
            new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Asia/Ho_Chi_Minh',
              hour: '2-digit',
              hour12: false
            }).format(d),
            10
          );
        } catch {
          invHour = parseISO(inv.date).getHours();
        }
        if (invHour >= hour && invHour < hour + 2) {
          return sum + inv.total;
        }
        return sum;
      }, 0);
      return { name: label, revenue };
    });
  }, [todayInvoices]);

  const topProducts = useMemo(() => {
    const productSales: Record<string, { name: string; sales: number }> = {};
    todayInvoices.forEach(inv => {
      (inv.items || []).forEach(item => {
        if (!productSales[item.id]) productSales[item.id] = { name: item.name, sales: 0 };
        productSales[item.id].sales += item.quantity;
      });
    });

    return Object.values(productSales)
      .sort((a, b) => b.sales - a.sales)
      .slice(0, 5)
      .map((p, i) => ({
        ...p,
        color: ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6'][i % 5]
      }));
  }, [todayInvoices]);

  // Danh sách hóa đơn hiển thị trong bảng sau khi tìm kiếm trên RAM (0 Firestore reads)
  const filteredInvoices = useMemo(() => {
    if (!invoiceSearch.trim()) return todayInvoices;
    const q = invoiceSearch.toLowerCase().trim();
    return todayInvoices.filter(inv => {
      const matchId = (inv.id || '').toLowerCase().includes(q);
      const matchTable = (inv.tableName || '').toLowerCase().includes(q);
      const matchStaff = (inv.staffName || '').toLowerCase().includes(q);
      return matchId || matchTable || matchStaff;
    });
  }, [todayInvoices, invoiceSearch]);

  const totalPagesCount = Math.max(1, Math.ceil(filteredInvoices.length / rowsPerPage));
  const safeCurrentPage = Math.min(currentPage, totalPagesCount);
  const paginatedInvoices = useMemo(() => {
    const startIndex = (safeCurrentPage - 1) * rowsPerPage;
    return filteredInvoices.slice(startIndex, startIndex + rowsPerPage);
  }, [filteredInvoices, safeCurrentPage, rowsPerPage]);

  const handlePrintInvoice = async (inv: Invoice) => {
    let fullInv = inv;
    if (!inv.items || inv.items.length === 0) {
      try {
        const snap = await getDoc(doc(db, 'invoices', inv.id));
        if (snap.exists()) {
          fullInv = { ...(snap.data() as any), id: snap.id } as Invoice;
        }
      } catch (err) {
        console.warn('Lỗi tải items khi in HĐ:', err);
      }
    }
    onPrint({
      type: 'bill',
      tableName: fullInv.tableName,
      items: fullInv.items || [],
      total: fullInv.total,
      subtotal: fullInv.subtotal,
      discount: fullInv.discount,
      vat: fullInv.vat,
      staffName: fullInv.staffName,
      timeIn: fullInv.timeIn,
      timeOut: fullInv.date,
      note: fullInv.note
    });
  };

  const handleViewInvoice = async (inv: Invoice) => {
    if (!isAdmin) return;
    if (inv.items && inv.items.length > 0) {
      setViewingInvoice(inv);
      return;
    }
    setLoadingInvoiceDetailId(inv.id);
    try {
      const snap = await getDoc(doc(db, 'invoices', inv.id));
      if (snap.exists()) {
        const fullInv = { ...(snap.data() as any), id: snap.id } as Invoice;
        setViewingInvoice(fullInv);
      } else {
        setViewingInvoice(inv);
      }
    } catch (err) {
      console.warn('Lỗi tải chi tiết hóa đơn:', err);
      setViewingInvoice(inv);
    } finally {
      setLoadingInvoiceDetailId(null);
    }
  };

  // Xuất Excel trực tiếp từ bộ nhớ đã được máy chủ xác nhận (0 lượt đọc Firestore phát sinh)
  const handleExportExcel = () => {
    if (isExporting) return;
    if (!isDataReady) {
      alert('Đang đồng bộ chứng từ hôm nay từ máy chủ. Vui lòng đợi vài giây rồi xuất lại để đảm bảo đủ 100% số liệu.');
      return;
    }
    const invalidInvoice = todayInvoices.find(inv => !validInvoiceAmount(inv));
    if (invalidInvoice) {
      alert(`Hóa đơn ${invalidInvoice.id} có số liệu không hợp lệ. Vui lòng kiểm tra trước khi xuất.`);
      return;
    }
    if (filteredInvoices.length === 0) {
      alert('Không có dữ liệu hóa đơn hôm nay để xuất Excel.');
      return;
    }

    setIsExporting(true);
    try {
      const dataToExport = filteredInvoices.map(row => ({
        'Mã HĐ': row.id.toUpperCase(),
        'Thời gian': safeFormatDate(row.completedAt || row.date),
        'Bàn': row.tableName,
        'Nhân viên': row.staffName,
        'Tổng tiền': row.total,
        'PTTT': paymentMethodMap[row.paymentMethod] || row.paymentMethod || 'Tiền mặt',
        'Ghi chú': row.note || ''
      }));

      const sheet = XLSX.utils.json_to_sheet(dataToExport);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Hóa đơn hôm nay');
      const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'array' });
      const url = URL.createObjectURL(
        new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `Bao_cao_hoa_don_${todayVn}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Không thể xuất file Excel.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="p-8 space-y-8 overflow-y-auto h-full">
      {!isDataReady && (
        <div role="status" className="p-3 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-300">
          {isAdminOrManager
            ? 'Đang đồng bộ chứng từ; doanh thu và số đơn hiện chưa được server xác nhận đầy đủ.'
            : 'Đang đồng bộ danh sách hóa đơn trong ngày...'}
        </div>
      )}
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold">
          {isAdminOrManager ? 'Báo cáo doanh thu (Hôm nay)' : 'Hóa đơn bán hàng (Hôm nay)'}
        </h2>
      </div>

      {isAdminOrManager && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[
              {
                label: 'Đang phục vụ',
                value: `${activeOrdersCount || 0} đơn`,
                icon: Check,
                color: 'text-cyan-600 dark:text-cyan-500',
                isLive: true
              },
              {
                label: 'Doanh thu hôm nay',
                value: `${Math.round(todayRevenue).toLocaleString('vi-VN', { maximumFractionDigits: 0 })}đ`,
                icon: BarChart3,
                color: 'text-emerald-600 dark:text-emerald-500'
              },
              {
                label: 'Đơn hàng hôm nay',
                value: todayOrders.toString(),
                icon: UtensilsCrossed,
                color: 'text-blue-600 dark:text-blue-500'
              }
            ].map((stat, i) => (
              <div
                key={i}
                className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-6 rounded-2xl space-y-2 relative overflow-hidden"
              >
                {stat.isLive && activeOrdersCount > 0 && (
                  <div className="absolute top-0 right-0 p-4">
                    <span className="flex w-3 h-3">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-cyan-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-cyan-500"></span>
                    </span>
                  </div>
                )}
                <div className="flex justify-between items-start">
                  <div className={cn('p-2 rounded-lg bg-black/5 dark:bg-white/5', stat.color)}>
                    <stat.icon className="w-5 h-5" />
                  </div>
                </div>
                <p className="text-gray-500 text-sm">{stat.label}</p>
                <p className="text-2xl font-bold text-gray-900 dark:text-white">{stat.value}</p>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-6 rounded-2xl space-y-6">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">Biểu đồ doanh thu hôm nay (theo giờ)</h3>
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ffffff10" vertical={false} />
                    <XAxis dataKey="name" stroke="#6b7280" fontSize={12} tickLine={false} axisLine={false} />
                    <YAxis
                      stroke="#6b7280"
                      fontSize={12}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={v =>
                        v >= 1000000 ? `${(v / 1000000).toFixed(1)}M` : `${(v / 1000).toFixed(0)}K`
                      }
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#1a1b1e',
                        border: '1px solid #ffffff10',
                        borderRadius: '12px',
                        color: '#f3f4f6'
                      }}
                      itemStyle={{ color: '#10b981' }}
                      formatter={(v: number) => [v.toLocaleString('vi-VN') + 'đ', 'Doanh thu']}
                    />
                    <Line
                      type="monotone"
                      dataKey="revenue"
                      stroke="#10b981"
                      strokeWidth={3}
                      dot={{ r: 4, fill: '#10b981' }}
                      activeDot={{ r: 6 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-6 rounded-2xl space-y-6">
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">Top 5 món bán chạy nhất hôm nay</h3>
              <div className="h-80 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={topProducts} layout="vertical">
                    <XAxis type="number" hide />
                    <YAxis
                      dataKey="name"
                      type="category"
                      stroke="#6b7280"
                      fontSize={12}
                      tickLine={false}
                      axisLine={false}
                      width={100}
                    />
                    <Tooltip
                      cursor={{ fill: '#ffffff05' }}
                      contentStyle={{
                        backgroundColor: '#1a1b1e',
                        border: '1px solid #ffffff10',
                        borderRadius: '12px',
                        color: '#f3f4f6'
                      }}
                      itemStyle={{ color: '#f3f4f6' }}
                      formatter={(v: number) => [v.toLocaleString('vi-VN'), 'Số lượng']}
                    />
                    <Bar dataKey="sales" radius={[0, 4, 4, 0]} barSize={24}>
                      {topProducts.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Bảng Hóa đơn bán hàng trong ngày (tương tự Tổng kết & Báo cáo, chỉ hiển thị hóa đơn hôm nay) */}
      <div className="space-y-4">
        <div className="flex items-center justify-between border-b border-black/5 dark:border-white/5">
          <div className="pb-4 px-2 text-sm font-bold border-b-2 border-emerald-500 text-emerald-600 dark:text-emerald-500 flex items-center gap-2">
            <span>Hóa đơn bán hàng</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-mono">
              {isAdminOrManager ? `Hôm nay · ${todayOrders} HĐ` : 'Trong ngày'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap justify-between items-center gap-4 text-xs text-gray-500">
          <div className="flex items-center gap-2">
            {isAdminOrManager && (
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={isExporting}
                className="flex items-center gap-2 px-3 py-1.5 bg-emerald-500/20 text-emerald-600 dark:text-emerald-500 border border-emerald-500/30 rounded-lg hover:bg-emerald-500/30 transition-all font-bold cursor-pointer disabled:opacity-50"
              >
                Xuất Excel
              </button>
            )}
            <div className="relative">
              <input
                type="text"
                placeholder="Tìm bàn, mã HĐ..."
                value={invoiceSearch}
                onChange={e => {
                  setInvoiceSearch(e.target.value);
                  setCurrentPage(1);
                }}
                className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-lg px-3 py-1.5 text-xs text-gray-900 dark:text-white placeholder-gray-400 outline-none focus:border-emerald-500 w-48 sm:w-64"
              />
              {invoiceSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setInvoiceSearch('');
                    setCurrentPage(1);
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-xs cursor-pointer"
                >
                  ×
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span>Hiển thị:</span>
            <select
              className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded px-2 py-1 outline-none text-gray-900 dark:text-white"
              value={rowsPerPage}
              onChange={e => {
                setRowsPerPage(Number(e.target.value));
                setCurrentPage(1);
              }}
            >
              <option value={10} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                10 dòng
              </option>
              <option value={20} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                20 dòng
              </option>
              <option value={50} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                50 dòng
              </option>
              <option value={100} className="bg-white dark:bg-[#1a1b1e] text-gray-900 dark:text-white">
                100 dòng
              </option>
            </select>
          </div>
        </div>

        <div className="bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-2xl overflow-hidden overflow-x-auto custom-scrollbar">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="bg-black/5 dark:bg-white/5 text-gray-600 dark:text-gray-400 text-xs uppercase tracking-wider">
                <th className="px-6 py-4 font-medium">Mã HĐ</th>
                <th className="px-6 py-4 font-medium">Thời gian</th>
                <th className="px-6 py-4 font-medium">Bàn</th>
                <th className="px-6 py-4 font-medium">Nhân viên</th>
                <th className="px-6 py-4 font-medium text-center">PTTT</th>
                <th className="px-6 py-4 font-medium text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/5 dark:divide-white/5">
              {filteredInvoices.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-gray-500 italic">
                    Không có dữ liệu hóa đơn hôm nay
                  </td>
                </tr>
              ) : (
                paginatedInvoices.map(inv => (
                  <tr
                    key={inv.id}
                    className="hover:bg-black/5 dark:hover:bg-white/5 transition-colors group"
                  >
                    <td className="px-6 py-4 font-mono text-xs text-gray-600 dark:text-gray-400 font-bold">
                      {inv.id.slice(-6).toUpperCase()}
                    </td>
                    <td className="px-6 py-4 text-sm">
                      {safeFormatDate(inv.completedAt || inv.date)}
                    </td>
                    <td className="px-6 py-4 text-sm font-semibold text-gray-900 dark:text-white">
                      <div>{inv.tableName}</div>
                      {inv.note && (
                        <div className="text-[11px] text-amber-600 dark:text-amber-400 font-normal italic mt-0.5">
                          {inv.note}
                        </div>
                      )}
                    </td>
                    <td className="px-6 py-4 text-sm">{inv.staffName}</td>
                    <td className="px-6 py-4 text-center">
                      <span className="px-2 py-1 bg-black/5 dark:bg-white/5 rounded text-[10px] uppercase font-medium">
                        {paymentMethodMap[inv.paymentMethod] || inv.paymentMethod}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          title="In hóa đơn cho khách"
                          onClick={() => handlePrintInvoice(inv)}
                          className="px-3 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>In HĐ</span>
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            title="Xem chi tiết hóa đơn"
                            onClick={() => handleViewInvoice(inv)}
                            disabled={loadingInvoiceDetailId === inv.id}
                            className="p-1.5 text-gray-500 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                          >
                            {loadingInvoiceDetailId === inv.id ? (
                              <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
                            ) : (
                              <Eye className="w-4 h-4" />
                            )}
                          </button>
                        )}
                        {isAdmin && onDeleteInvoice && (
                          <button
                            type="button"
                            title="Xóa hóa đơn bán hàng"
                            onClick={() => setConfirmDeleteInvoice(inv)}
                            className="p-1.5 text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 dark:hover:bg-rose-500/20 rounded-lg transition-all cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredInvoices.length > rowsPerPage && (
          <div className="flex justify-center items-center gap-4">
            <button
              type="button"
              disabled={safeCurrentPage === 1}
              onClick={() => setCurrentPage(prev => Math.max(1, prev - 1))}
              className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 disabled:opacity-30 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm text-gray-500">
              Trang {safeCurrentPage} / {totalPagesCount}
            </span>
            <button
              type="button"
              disabled={safeCurrentPage === totalPagesCount}
              onClick={() => setCurrentPage(prev => Math.min(totalPagesCount, prev + 1))}
              className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 disabled:opacity-30 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Modal Chi tiết hóa đơn */}
      {viewingInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-md rounded-3xl p-8 border border-black/10 dark:border-white/10 shadow-2xl space-y-6 max-h-[90vh] overflow-y-auto custom-scrollbar">
            <div className="flex justify-between items-center">
              <div>
                <h3 className="text-xl font-bold text-gray-900 dark:text-white">Chi tiết hóa đơn</h3>
                <p className="text-xs text-gray-500">Mã: {viewingInvoice.id.toUpperCase()}</p>
              </div>
              <button
                type="button"
                onClick={() => setViewingInvoice(null)}
                className="text-gray-500 hover:text-gray-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="space-y-4">
              {viewingInvoice.timeIn && (
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Giờ vào:</span>
                  <span className="text-gray-900 dark:text-white">{safeFormatDate(viewingInvoice.timeIn)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Giờ ra:</span>
                <span className="text-gray-900 dark:text-white">{safeFormatDate(viewingInvoice.date)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Bàn:</span>
                <span className="text-gray-900 dark:text-white">{viewingInvoice.tableName}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Nhân viên:</span>
                <span className="text-gray-900 dark:text-white">{viewingInvoice.staffName}</span>
              </div>

              <div className="border-t border-black/5 dark:border-white/5 pt-4 space-y-3">
                {!viewingInvoice.items || viewingInvoice.items.length === 0 ? (
                  <div className="text-center py-4 text-xs text-gray-500 italic">
                    Không có chi tiết món hoặc hóa đơn tóm tắt
                  </div>
                ) : (
                  viewingInvoice.items.map((item, i) => (
                    <div key={i} className="space-y-1">
                      <div className="flex justify-between text-sm">
                        <div className="flex gap-2">
                          <span className="text-gray-500">x{item.quantity}</span>
                          <span className="text-gray-900 dark:text-white font-medium">{item.name}</span>
                        </div>
                        <span className="text-gray-900 dark:text-white">
                          {(item.price * item.quantity).toLocaleString('vi-VN')}đ
                        </span>
                      </div>
                      {item.selectedAddOns && item.selectedAddOns.length > 0 && (
                        <div className="pl-8 space-y-1">
                          {item.selectedAddOns.map((addon, idx) => (
                            <div
                              key={idx}
                              className="flex justify-between text-[10px] text-emerald-600 dark:text-emerald-500"
                            >
                              <span>+ {addon.name}</span>
                              <span>{(addon.price * item.quantity).toLocaleString('vi-VN')}đ</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-black/5 dark:border-white/5 pt-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Tạm tính:</span>
                  <span className="text-gray-900 dark:text-white">
                    {viewingInvoice.subtotal.toLocaleString('vi-VN')}đ
                  </span>
                </div>
                {viewingInvoice.discount > 0 && (
                  <div className="flex justify-between text-sm text-rose-600 dark:text-rose-500">
                    <span>Giảm giá:</span>
                    <span>-{viewingInvoice.discount.toLocaleString('vi-VN')}đ</span>
                  </div>
                )}
                {viewingInvoice.vat > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500">
                      VAT (
                      {viewingInvoice.subtotal - viewingInvoice.discount > 0
                        ? ((viewingInvoice.vat / (viewingInvoice.subtotal - viewingInvoice.discount)) * 100).toFixed(0)
                        : 0}
                      %):
                    </span>
                    <span className="text-gray-900 dark:text-white">
                      {viewingInvoice.vat.toLocaleString('vi-VN')}đ
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-bold text-emerald-600 dark:text-emerald-500 pt-2 border-t border-black/5 dark:border-white/5">
                  <span>Tổng cộng:</span>
                  <span>{viewingInvoice.total.toLocaleString('vi-VN')}đ</span>
                </div>

                {viewingInvoice.note && (
                  <div className="pt-2 border-t border-dashed border-black/10 dark:border-white/10">
                    <p className="text-xs text-gray-500 uppercase font-bold mb-1">
                      Ghi chú (Gộp/Chuyển bàn/Món):
                    </p>
                    <p className="text-sm text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/20 p-2.5 rounded-xl italic font-medium">
                      "{viewingInvoice.note}"
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  onPrint({
                    type: 'bill',
                    tableName: viewingInvoice.tableName,
                    items: viewingInvoice.items,
                    total: viewingInvoice.total,
                    subtotal: viewingInvoice.subtotal,
                    discount: viewingInvoice.discount,
                    vat: viewingInvoice.vat,
                    staffName: viewingInvoice.staffName,
                    timeIn: viewingInvoice.timeIn,
                    timeOut: viewingInvoice.date,
                    note: viewingInvoice.note
                  });
                  setViewingInvoice(null);
                }}
                className="flex-1 py-3 rounded-xl bg-blue-500 text-white font-bold hover:bg-blue-400 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                <Printer className="w-4 h-4" /> In hóa đơn
              </button>
              {isAdmin && onDeleteInvoice && (
                <button
                  type="button"
                  onClick={() => {
                    const toDelete = viewingInvoice;
                    setViewingInvoice(null);
                    setConfirmDeleteInvoice(toDelete);
                  }}
                  className="px-4 py-3 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 font-bold hover:bg-rose-500/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  title="Xóa hóa đơn bán hàng"
                >
                  <Trash2 className="w-4 h-4" /> Xóa
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewingInvoice(null)}
                className="flex-1 py-3 rounded-xl bg-black/5 dark:bg-white/5 text-gray-900 dark:text-white font-bold hover:bg-black/10 dark:hover:bg-white/10 transition-all cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Xác nhận xóa hóa đơn */}
      {confirmDeleteInvoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-md rounded-3xl border border-black/10 dark:border-white/10 p-6 md:p-7 shadow-2xl space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 flex items-center justify-center shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">Xác nhận xóa hóa đơn</h3>
                <p className="text-xs text-gray-500">Chỉ quản trị viên mới có thể thực hiện thao tác này</p>
              </div>
            </div>

            <div className="bg-black/5 dark:bg-white/5 rounded-2xl p-4 text-sm space-y-2 border border-black/5 dark:border-white/5">
              <div className="flex justify-between">
                <span className="text-gray-500">Mã hóa đơn:</span>
                <span className="font-mono font-bold text-gray-900 dark:text-white">
                  #{confirmDeleteInvoice.id.slice(-6).toUpperCase()}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Bàn:</span>
                <span className="font-semibold text-gray-900 dark:text-white">
                  {confirmDeleteInvoice.tableName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Thời gian:</span>
                <span className="text-gray-700 dark:text-gray-300">
                  {safeFormatDate(confirmDeleteInvoice.completedAt || confirmDeleteInvoice.date)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Nhân viên:</span>
                <span className="text-gray-700 dark:text-gray-300">{confirmDeleteInvoice.staffName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">PTTT:</span>
                <span className="font-medium text-gray-900 dark:text-white uppercase text-xs">
                  {paymentMethodMap[confirmDeleteInvoice.paymentMethod] || confirmDeleteInvoice.paymentMethod}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-black/5 dark:border-white/5">
                <span className="font-bold text-gray-900 dark:text-white">Tổng tiền:</span>
                <span className="font-bold text-rose-600 dark:text-rose-400 text-base">
                  {confirmDeleteInvoice.total.toLocaleString('vi-VN')}đ
                </span>
              </div>
            </div>

            <p className="text-sm text-amber-700 dark:text-amber-400">
              Khi hủy, hệ thống lưu hóa đơn và phiếu thu vào lịch sử hủy, rồi cập nhật các số liệu liên quan.
            </p>
            {cancelError && (
              <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">
                {cancelError}
              </p>
            )}
            {receiptReview?.invoiceId === confirmDeleteInvoice.id && receiptReview.candidates.length > 0 && (
              <label className="block text-sm space-y-2">
                <span>Chọn phiếu thu sau khi kiểm tra chứng từ gốc</span>
                <select
                  value={receiptReview.selectedId}
                  disabled={isDeletingInvoice}
                  onChange={event => setReceiptReview({ ...receiptReview, selectedId: event.target.value })}
                  className="w-full p-2 rounded-xl border border-black/10 bg-white dark:bg-[#1a1b1e] dark:border-white/10"
                >
                  <option value="">Chọn phiếu thu đã xác nhận</option>
                  {receiptReview.candidates.map(row => (
                    <option key={row.id} value={row.id}>
                      {safeFormatDate(row.date)} · {row.amount.toLocaleString('vi-VN')}đ · {row.note || row.category} · {row.id}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                disabled={isDeletingInvoice}
                onClick={() => setConfirmDeleteInvoice(null)}
                className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-900 dark:text-white font-bold hover:bg-black/5 dark:hover:bg-white/5 transition-all cursor-pointer disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={
                  isDeletingInvoice ||
                  (receiptReview?.invoiceId === confirmDeleteInvoice.id && !receiptReview.selectedId)
                }
                onClick={async () => {
                  if (!onDeleteInvoice || !confirmDeleteInvoice || !currentUser) return;
                  const invoice = confirmDeleteInvoice;
                  const review = receiptReview?.invoiceId === invoice.id ? receiptReview : null;
                  if (review && !review.selectedId) return;
                  setIsDeletingInvoice(true);
                  setCancelError('');
                  try {
                    const result = await onDeleteInvoice(invoice.id, review?.selectedId || undefined);
                    if (!result.deleted) throw new Error('Hóa đơn đã thay đổi. Vui lòng tải lại báo cáo.');
                    setConfirmDeleteInvoice(null);
                  } catch (error) {
                    setCancelError(error instanceof Error ? error.message : 'Không thể hủy hóa đơn.');
                    if (error instanceof MissingInvoiceReceiptError) {
                      try {
                        const candidates = await legacyReceiptCandidates(currentUser, invoice);
                        setReceiptReview({ invoiceId: invoice.id, candidates, selectedId: '' });
                        if (!candidates.length) {
                          setCancelError(
                            'Chưa tìm thấy phiếu thu cũ cùng ngày, số tiền và phương thức. Vui lòng kiểm tra lại chứng từ gốc.'
                          );
                        }
                      } catch (failure) {
                        setCancelError(
                          failure instanceof Error ? failure.message : 'Không thể tải phiếu thu để đối soát.'
                        );
                      }
                    }
                  } finally {
                    setIsDeletingInvoice(false);
                  }
                }}
                className="flex-1 py-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold transition-all shadow-lg shadow-rose-600/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isDeletingInvoice ? (
                  <span>Đang xóa...</span>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Xác nhận xóa</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
