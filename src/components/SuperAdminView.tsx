import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { Store, Settings, LogOut, Package as PackageIcon, Edit2, CheckCircle2, XCircle, Search, Trash2, QrCode, Download, Brush as Broom, Smartphone, UploadCloud, ChefHat, Users, BarChart3, FileText, PieChart, Check, Lock, Key, Eye, Copy, X, RotateCcw, Apple } from 'lucide-react';
import { db, storage } from '../lib/firebase';
import { ref, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
import { CurrencyInput } from './CurrencyInput';
import { collection, getDocs, getDocsFromServer, getDoc, updateDoc, doc, deleteDoc, setDoc, query, where } from 'firebase/firestore';
import { cn } from '../lib/utils';
import { StorePackage, StorePackageFeatures, StorePackagePricing } from '../types';
import { isTabAllowedInPackage } from '../utils/packagePermissions';
import { apiUrl, safeApiRequest } from '../utils/apiConfig';

export const PACKAGE_TABS = [
  { 
    id: 'kitchen', 
    label: 'Nhà bếp', 
    icon: ChefHat, 
    description: 'Màn hình điều phối chế biến, nhận món và báo hoàn thành món' 
  },
  { 
    id: 'inventory', 
    label: 'Kho hàng', 
    icon: PackageIcon,
    description: 'Quản lý nguyên liệu, định lượng món, nhập/xuất kho và kiểm kê' 
  },
  { 
    id: 'customers', 
    label: 'Khách hàng', 
    icon: Users, 
    description: 'Quản lý thông tin khách hàng, phân nhóm và tích điểm' 
  },
  { 
    id: 'reports', 
    label: 'Báo cáo doanh thu', 
    icon: BarChart3, 
    description: 'Báo cáo doanh thu bán hàng theo ca, theo ngày và PTTT' 
  },
  { 
    id: 'tax_report', 
    label: 'Báo cáo bán hàng', 
    icon: FileText, 
    description: 'Báo cáo hóa đơn chi tiết, dữ liệu thuế và kết xuất báo cáo' 
  },
  { 
    id: 'summary', 
    label: 'Tổng kết', 
    icon: PieChart, 
    description: 'Tổng kết doanh thu, đối soát tiền mặt & chuyển khoản, sổ quỹ' 
  },
  { 
    id: 'attendance', 
    label: 'Chấm công nhân viên', 
    icon: QrCode, 
    description: 'Mở khóa chấm công QR & định vị vị trí GPS cho nhân viên' 
  }
] as const;

interface StoreTenant {
  id: string;
  name: string;
  code: string;
  phone?: string;
  subscription?: {
    status: 'trial' | 'active' | 'expired' | 'blocked';
    trialEndDate?: string;
    validUntil?: string;
    packageId?: string;
  };
  createdAt: string;
  stats?: {
    employeeCount: number;
    activeEmployees7Days: number;
    adminActive: boolean;
  };
}

export const SuperAdminView = ({ onLogout, onPackagesUpdated }: { onLogout: () => void; onPackagesUpdated?: (pkgs: StorePackage[]) => void }) => {
  const [activeTab, setActiveTab] = useState<'stores' | 'packages' | 'settings' | 'app_updates'>('stores');
  const [appUpdateTab, setAppUpdateTab] = useState<'android' | 'ios'>('android');
  
  // Android APK update state
  const [apkVersion, setApkVersion] = useState('');
  const [apkReleaseNotes, setApkReleaseNotes] = useState('');
  const [apkIsMandatory, setApkIsMandatory] = useState(false);
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [apkUploadProgress, setApkUploadProgress] = useState(0);
  const [currentApkInfo, setCurrentApkInfo] = useState<any>(null);
  const [apkManualUrl, setApkManualUrl] = useState('');

  // iOS App Store update state
  const [iosVersion, setIosVersion] = useState('');
  const [iosReleaseNotes, setIosReleaseNotes] = useState('');
  const [iosIsMandatory, setIosIsMandatory] = useState(false);
  const [iosAppStoreUrl, setIosAppStoreUrl] = useState('');
  const [currentIosInfo, setCurrentIosInfo] = useState<any>(null);
  const [isSavingIos, setIsSavingIos] = useState(false);

  const [stores, setStores] = useState<StoreTenant[]>([]);
  const [storeSearch, setStoreSearch] = useState('');
  const [storePage, setStorePage] = useState(1);
  const STORES_PER_PAGE = 20;
  const [packages, setPackages] = useState<StorePackage[]>([]);
  const [loading, setLoading] = useState(true);
  const [storeFilter, setStoreFilter] = useState<'all' | 'trial' | 'active' | 'expired' | 'inactive_admin'>('all');
  const [systemConfig, setSystemConfig] = useState<any>({});
  const [isSavingConfig, setIsSavingConfig] = useState(false);
  
  // Package editing state
  const [editingPackage, setEditingPackage] = useState<StorePackage | null>(null);
  const [editingTrialDays, setEditingTrialDays] = useState<number | ''>('');

  // Store editing state
  const [editingStore, setEditingStore] = useState<StoreTenant | null>(null);
  const [editingStoreAdmin, setEditingStoreAdmin] = useState<any>(null);

  // Mật khẩu Admin đã giải mã được Superadmin tra cứu
  const [revealedCreds, setRevealedCreds] = useState<{ storeName: string; storeCode: string; username: string; password: string } | null>(null);
  const [revealLoadingId, setRevealLoadingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const getSuperAdminToken = (): string => {
    try {
      const raw = localStorage.getItem('fnb_master_user');
      if (raw) {
        const parsed = JSON.parse(raw);
        return parsed.token || '';
      }
    } catch (e) {}
    return '';
  };

  const handleRevealPassword = async (store: StoreTenant) => {
    setRevealLoadingId(store.id);
    try {
      const token = getSuperAdminToken();
      const resp = await safeApiRequest('/api/reveal-password', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: { storeId: store.id }
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        setRevealedCreds({
          storeName: data.storeName || store.name,
          storeCode: data.storeCode || store.code,
          username: data.adminUsername || 'admin',
          password: data.password
        });
      } else {
        alert(data.error || data.message || 'Không thể tra cứu mật khẩu của quán này. Hãy dùng chức năng Đặt lại mật khẩu.');
      }
    } catch (err: any) {
      alert('Lỗi kết nối khi tra cứu mật khẩu: ' + err.message);
    } finally {
      setRevealLoadingId(null);
    }
  };

  const handleResetPassword = async (store: StoreTenant) => {
    const newPass = prompt(`Nhập mật khẩu mới cho Quản trị viên quán "${store.name}":`, '12345678');
    if (newPass === null) return;
    if (newPass.trim().length < 6) {
      alert('Mật khẩu mới phải có độ dài từ 6 ký tự trở lên.');
      return;
    }
    try {
      const userQ = query(collection(db, 'users'), where('storeId', '==', store.id), where('role', '==', 'admin'));
      const snap = await getDocs(userQ);
      if (snap.empty) {
        alert('Không tìm thấy tài khoản Quản trị viên của cửa hàng này.');
        return;
      }
      const adminId = snap.docs[0].id;
      const token = getSuperAdminToken();
      const resp = await safeApiRequest('/api/reset-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: {
          userId: adminId,
          newPassword: newPass.trim()
        }
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        alert(`Đã đặt lại mật khẩu thành công cho quán ${store.name}!\nMật khẩu mới: ${newPass.trim()}`);
      } else {
        alert(data.error || 'Đặt lại mật khẩu thất bại.');
      }
    } catch (e: any) {
      alert('Lỗi khi đặt lại mật khẩu: ' + e.message);
    }
  };

  useEffect(() => {
    fetchData();
    const fetchCurrentApk = async () => {
      try {
        const docRef = doc(db, 'app_settings', 'android_version');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          setCurrentApkInfo(data);
          setApkVersion(data.version || '');
          setApkReleaseNotes(data.releaseNotes || '');
          setApkIsMandatory(data.isMandatory || false);
          setApkManualUrl(data.apkUrl || '');
        }
      } catch (err) {
        console.error("Error fetching APK info", err);
      }
    };
    const fetchCurrentIos = async () => {
      try {
        const docRef = doc(db, 'app_settings', 'ios_version');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          setCurrentIosInfo(data);
          setIosVersion(data.version || '');
          setIosReleaseNotes(data.releaseNotes || '');
          setIosIsMandatory(data.isMandatory || false);
          setIosAppStoreUrl(data.appStoreUrl || '');
        }
      } catch (err) {
        console.error("Error fetching iOS info", err);
      }
    };
    fetchCurrentApk();
    fetchCurrentIos();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      // Load config
      const configDoc = await getDoc(doc(db, 'system', 'config'));
      if (configDoc.exists()) {
        setSystemConfig(configDoc.data());
      } else {
        const initialConfig = { bankCode: 'MB', bankAccountNumber: '', bankAccountName: '' };
        await setDoc(doc(db, 'system', 'config'), initialConfig);
        setSystemConfig(initialConfig);
      }

      // Load Stores
      const storeSnapshot = await getDocs(collection(db, 'stores'));
      const storesData = storeSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as StoreTenant & { userSummary?: any }));
      
      // Tối ưu hóa Reads cho quy mô SaaS thương mại hóa:
      // Chỉ truy vấn bảng 'users' cho những cửa hàng cũ chưa có userSummary hoặc vừa biến động nhân sự (needsSync === true),
      // sau đó lưu trực tiếp userSummary vào document cửa hàng để các lần mở sau tốn 0 reads trên bảng users!
      const storesMissingSummary = storesData.filter(
        s => !s.userSummary || typeof s.userSummary.employeeCount !== 'number' || s.userSummary.needsSync === true
      );

      const fetchedUsersByStore = new Map<string, any[]>();
      if (storesMissingSummary.length > 0) {
        const missingIds = storesMissingSummary.map(s => s.id);
        for (let idx = 0; idx < missingIds.length; idx += 30) {
          const chunk = missingIds.slice(idx, idx + 30);
          const uSnap = await getDocs(query(collection(db, 'users'), where('storeId', 'in', chunk)));
          uSnap.docs.forEach(d => {
            const u = { ...d.data(), id: d.id } as any;
            if (u.isDeleted || u.status === 'deleted') return;
            const list = fetchedUsersByStore.get(u.storeId) || [];
            list.push(u);
            fetchedUsersByStore.set(u.storeId, list);
          });
        }
      }

      const now = new Date();
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      
      const storesWithStats = await Promise.all(storesData.map(async (store) => {
        // Auto-check for expiration
        if (store.subscription) {
          let newStatus = store.subscription.status;
          let shouldUpdate = false;

          if (store.subscription.status === 'trial' && store.subscription.trialEndDate) {
            if (now > new Date(store.subscription.trialEndDate)) {
              newStatus = 'expired';
              shouldUpdate = true;
            }
          } else if (store.subscription.status === 'active' && store.subscription.validUntil) {
            if (now > new Date(store.subscription.validUntil)) {
              newStatus = 'expired';
              shouldUpdate = true;
            }
          }

          if (shouldUpdate) {
            store.subscription.status = newStatus;
            try {
              await updateDoc(doc(db, 'stores', store.id), { 'subscription.status': newStatus });
            } catch (e) {
              console.error('Auto-update expired status failed:', e);
            }
          }
        }

        let summary = store.userSummary;
        if (!summary || typeof summary.employeeCount !== 'number' || summary.needsSync === true) {
          const storeUsers = fetchedUsersByStore.get(store.id) || [];
          const adminUser = storeUsers.find(u => u.role === 'admin');
          const regularEmployees = storeUsers.filter(u => u.role !== 'admin');
          const staffLogins: Record<string, string> = {};
          regularEmployees.forEach(u => {
            if (u.lastLogin) staffLogins[u.id] = u.lastLogin;
          });
          summary = {
            employeeCount: regularEmployees.length,
            adminLastLogin: adminUser?.lastLogin || '',
            staffLogins,
            needsSync: false,
            syncedAt: now.toISOString()
          };
          store.userSummary = summary;
          try {
            await updateDoc(doc(db, 'stores', store.id), { userSummary: summary });
          } catch (e) {
            console.warn('Backfill userSummary notice:', e);
          }
        }

        const staffLoginsMap: Record<string, string> = summary.staffLogins || {};
        const activeEmployees7Days = Object.values(staffLoginsMap).filter(iso => {
          if (!iso) return false;
          const loginDate = new Date(iso);
          return loginDate >= sevenDaysAgo;
        }).length;

        let adminActive = false;
        if (summary.adminLastLogin) {
          const adminLogin = new Date(summary.adminLastLogin);
          if (adminLogin >= sevenDaysAgo) {
            adminActive = true;
          }
        }
        
        return {
          ...store,
          stats: {
            employeeCount: summary.employeeCount || 0,
            activeEmployees7Days: Math.min(summary.employeeCount || 0, activeEmployees7Days),
            adminActive
          }
        };
      }));
      
      storesWithStats.sort((a, b) => (b.stats?.activeEmployees7Days || 0) - (a.stats?.activeEmployees7Days || 0));
      
      setStores(storesWithStats);

      // Load Packages (ưu tiên đọc trực tiếp từ máy chủ để tránh bộ nhớ đệm cũ)
      const pkgsSnapshot = await getDocsFromServer(collection(db, 'packages')).catch(() => getDocs(collection(db, 'packages')));
      if (pkgsSnapshot.empty) {
        const defaultPackages: StorePackage[] = [
          {
            id: 'trial',
            name: 'Gói Dùng Thử',
            trialDays: 14,
            price: 0,
            pricing: [],
            features: { 
              maxUsers: 999, 
              kitchen: true, 
              inventory: true, 
              customers: true, 
              reports: true, 
              tax_report: true, 
              summary: true,
              attendance: true,
              invoiceHistory: 'all', 
              financialReports: true, 
              taxReport: true 
            }
          },
          {
            id: 'basic',
            name: 'Gói Cơ Bản',
            trialDays: 14,
            price: 199000,
            pricing: [{ durationMonths: 1, price: 199000 }, { durationMonths: 12, price: 2000000 }, { durationMonths: 24, price: 3000000 }],
            features: { 
              maxUsers: 5, 
              kitchen: false, 
              inventory: false, 
              customers: false, 
              reports: true, 
              tax_report: false, 
              summary: true,
              attendance: false,
              invoiceHistory: 'daily', 
              financialReports: true, 
              taxReport: false 
            }
          },
          {
            id: 'pro',
            name: 'Gói Nâng Cao',
            trialDays: 14,
            price: 499000,
            pricing: [{ durationMonths: 1, price: 499000 }, { durationMonths: 12, price: 5000000 }, { durationMonths: 24, price: 9000000 }],
            features: { 
              maxUsers: 20, 
              kitchen: true, 
              inventory: true, 
              customers: true, 
              reports: true, 
              tax_report: true, 
              summary: true,
              attendance: true,
              invoiceHistory: 'all', 
              financialReports: true, 
              taxReport: true 
            }
          }
        ];
        // Create defaults
        for (const pkg of defaultPackages) {
          await setDoc(doc(db, 'packages', pkg.id), pkg);
        }
        setPackages(defaultPackages);
        onPackagesUpdated?.(defaultPackages);
        setEditingTrialDays(defaultPackages.find(p => p.id === 'trial')?.trialDays || 14);
      } else {
        const loadedPackages = pkgsSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as StorePackage));
        setPackages(loadedPackages);
        onPackagesUpdated?.(loadedPackages);
        setEditingTrialDays(loadedPackages.find(p => p.id === 'trial')?.trialDays || 14);
      }
    } catch (error) {
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  const handleUpdateStoreStatus = async (storeId: string, status: 'active' | 'blocked') => {
    try {
      await updateDoc(doc(db, 'stores', storeId), {
        'subscription.status': status
      });
      fetchData();
    } catch (e) {
      console.error(e);
      alert('Có lỗi xảy ra');
    }
  };

  const handleEditStore = async (store: StoreTenant) => {
    setEditingStore(store);
    try {
      const usersRef = collection(db, 'users');
      const q = query(usersRef, where('storeId', '==', store.id), where('role', '==', 'admin'));
      const userSnapshot = await getDocs(q);
      if (!userSnapshot.empty) {
        const adminData = userSnapshot.docs[0].data();
        setEditingStoreAdmin({
          ...adminData,
          id: userSnapshot.docs[0].id,
          originalUsername: adminData.username || '',
          password: '' // Luôn để trống: chỉ cập nhật mật khẩu khi Super Admin chủ động nhập mới
        });
      } else {
        setEditingStoreAdmin(null);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleApkUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apkVersion.trim()) {
      alert("Vui lòng nhập phiên bản APK (ví dụ: 1.0.1)");
      return;
    }

    try {
      let downloadUrl = apkManualUrl.trim() || currentApkInfo?.apkUrl || '';

      if (apkFile) {
        // Upload APK to Firebase Storage
        const cleanVersion = apkVersion.trim().replace(/[^a-zA-Z0-9.-]/g, '_');
        const storageRef = ref(storage, `apk/app-fnb-${cleanVersion}.apk`);
        const uploadTask = uploadBytesResumable(storageRef, apkFile);

        uploadTask.on('state_changed', 
          (snapshot) => {
            const progress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
            setApkUploadProgress(Math.round(progress));
          }, 
          (error) => {
            console.error("Upload error:", error);
            alert("Lỗi tải lên Firebase Storage: " + error.message + "\n\nLưu ý: Nếu Firebase báo lỗi quyền truy cập (unauthorized), vui lòng mở Firebase Console -> Storage -> Rules và đổi thành:\nallow read, write: if true;\nHoặc dán trực tiếp đường link APK vào ô URL.");
            setApkUploadProgress(0);
          }, 
          async () => {
            try {
              downloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
              await setDoc(doc(db, 'app_settings', 'android_version'), {
                version: apkVersion.trim(),
                releaseNotes: apkReleaseNotes.trim(),
                isMandatory: apkIsMandatory,
                apkUrl: downloadUrl,
                updatedAt: new Date().toISOString()
              });
              setCurrentApkInfo({
                version: apkVersion.trim(),
                releaseNotes: apkReleaseNotes.trim(),
                isMandatory: apkIsMandatory,
                apkUrl: downloadUrl,
                updatedAt: new Date().toISOString()
              });
              setApkManualUrl(downloadUrl);
              setApkUploadProgress(0);
              setApkFile(null);
              alert("Tải lên và lưu thông tin cập nhật APK thành công!");
            } catch (err: any) {
              console.error(err);
              alert("Lỗi lưu thông tin cấu hình: " + err.message);
              setApkUploadProgress(0);
            }
          }
        );
      } else {
        if (!downloadUrl) {
          alert("Vui lòng chọn tệp APK tải lên hoặc dán đường dẫn tải APK trực tiếp.");
          return;
        }

        await setDoc(doc(db, 'app_settings', 'android_version'), {
          version: apkVersion.trim(),
          releaseNotes: apkReleaseNotes.trim(),
          isMandatory: apkIsMandatory,
          apkUrl: downloadUrl,
          updatedAt: new Date().toISOString()
        });
        setCurrentApkInfo({
          version: apkVersion.trim(),
          releaseNotes: apkReleaseNotes.trim(),
          isMandatory: apkIsMandatory,
          apkUrl: downloadUrl,
          updatedAt: new Date().toISOString()
        });
        setApkManualUrl(downloadUrl);
        alert("Lưu thông tin cập nhật APK thành công!");
      }
    } catch (err: any) {
      console.error(err);
      alert("Lỗi: " + err.message);
    }
  };

  const handleIosSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!iosVersion.trim()) {
      alert("Vui lòng nhập phiên bản iOS trên App Store (ví dụ: 1.0.4)");
      return;
    }
    if (!iosAppStoreUrl.trim()) {
      alert("Vui lòng nhập đường dẫn trang ứng dụng trên Apple App Store!");
      return;
    }

    setIsSavingIos(true);
    try {
      const payload = {
        version: iosVersion.trim(),
        releaseNotes: iosReleaseNotes.trim(),
        isMandatory: iosIsMandatory,
        appStoreUrl: iosAppStoreUrl.trim(),
        updatedAt: new Date().toISOString()
      };

      await setDoc(doc(db, 'app_settings', 'ios_version'), payload);
      setCurrentIosInfo(payload);
      alert("Lưu thông tin phiên bản iOS (App Store) thành công!");
    } catch (err: any) {
      console.error("Lỗi khi lưu thông tin iOS:", err);
      alert("Lỗi: " + err.message);
    } finally {
      setIsSavingIos(false);
    }
  };

  const handleSaveStore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStore) return;
    const subStatus = editingStore.subscription?.status || 'trial';
    const selectedPkgId = (editingStore.subscription?.packageId || '').trim();
    if (subStatus === 'active' && !selectedPkgId) {
      alert('Vui lòng chọn Gói dịch vụ cần kích hoạt cho cửa hàng!');
      return;
    }
    const normalizedSubscription: any = {
      ...(editingStore.subscription || {}),
      status: subStatus,
      packageId: selectedPkgId || 'trial'
    };
    if (subStatus === 'active' && !normalizedSubscription.validUntil) {
      const matchedPkg = packages.find(p => p.id === normalizedSubscription.packageId);
      const defaultMonths = matchedPkg?.pricing?.[0]?.durationMonths || matchedPkg?.durationMonths || 12;
      const expiry = new Date();
      expiry.setMonth(expiry.getMonth() + defaultMonths);
      normalizedSubscription.validUntil = expiry.toISOString();
    }
    try {
      await updateDoc(doc(db, 'stores', editingStore.id), {
        name: editingStore.name,
        code: editingStore.code,
        phone: editingStore.phone,
        subscription: normalizedSubscription
      });
      if (editingStoreAdmin) {
        const newPass = typeof editingStoreAdmin.password === 'string' ? editingStoreAdmin.password.trim() : '';
        const newUsername = typeof editingStoreAdmin.username === 'string' ? editingStoreAdmin.username.trim() : '';
        const origUsername = typeof editingStoreAdmin.originalUsername === 'string' ? editingStoreAdmin.originalUsername.trim() : '';
        const passwordEntered = newPass.length > 0;
        const usernameChanged = Boolean(newUsername && newUsername !== origUsername);

        // Nếu không nhập mật khẩu mới và không đổi tên đăng nhập -> tuyệt đối không gọi cập nhật tài khoản/mật khẩu
        if (passwordEntered || usernameChanged) {
          const token = getSuperAdminToken();
          const saveResp = await safeApiRequest('/api/save-user', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { 'Authorization': `Bearer ${token}` } : {})
            },
            body: {
              user: {
                id: editingStoreAdmin.id,
                username: newUsername || origUsername,
                name: editingStoreAdmin.name || editingStore.name,
                phone: editingStoreAdmin.phone ?? editingStore.phone ?? '',
                role: 'admin',
                storeId: editingStore.id,
                ...(passwordEntered ? { password: newPass } : {})
              }
            }
          });
          if (!saveResp.ok) {
            const errData = await saveResp.json().catch(() => ({}));
            console.warn('Lỗi cập nhật tài khoản quản trị qua API:', errData);
          }
        }
      }
      setEditingStore(null);
      fetchData();
    } catch (error) {
      console.error(error);
      alert('Lỗi lưu thông tin');
    }
  };

  const handleDeleteStore = async (storeId: string) => {
    if (!confirm('Bạn có chắc chắn muốn xóa dữ liệu cửa hàng này? Hành động này không thể hoàn tác!')) return;
    try {
      const token = getSuperAdminToken();
      const resp = await safeApiRequest('/api/delete-store', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: { storeId }
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        alert(data.error || 'Lỗi khi xóa dữ liệu cửa hàng.');
        return;
      }
      fetchData();
      alert(data.message || 'Đã xóa toàn bộ dữ liệu cửa hàng thành công.');
    } catch (e) {
      console.error(e);
      alert('Không thể kết nối đến máy chủ để xóa cửa hàng.');
    }
  };


  const handleExportData = async () => {
    if (!confirm('Bạn có muốn tải toàn bộ dữ liệu hệ thống xuống không?')) return;
    
    try {
      const collectionsToExport = [
        'stores', 'users', 'menu', 'tables', 'table_groups', 'invoices', 
        'inventory_logs', 'inventory_audits', 'stock_card', 'customers', 
        'cash_transactions', 'settings', 'attendance_records', 'payroll_records', 'shifts', 'packages'
      ];

      const allData: Record<string, any[]> = {};
      
      for (const colName of collectionsToExport) {
        const querySnapshot = await getDocs(collection(db, colName));
        allData[colName] = querySnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
      }

      const jsonString = JSON.stringify(allData, null, 2);
      const blob = new Blob([jsonString], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `backup_fnb_master_${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error(e);
      alert('Lỗi khi tải dữ liệu xuống.');
    }
  };

  const handleCleanupSystem = async () => {
    if (!confirm('Bạn có chắc chắn muốn dọn dẹp hệ thống? Việc này sẽ xóa toàn bộ các dữ liệu rác (không thuộc về cửa hàng nào hợp lệ).')) return;
    
    try {
      const storesSnapshot = await getDocs(collection(db, 'stores'));
      const validStoreIds = storesSnapshot.docs.map(doc => doc.id);
      
      const collectionsToClean = [
        'menu', 'tables', 'table_groups', 'invoices', 
        'inventory_logs', 'inventory_audits', 'stock_card', 'customers', 
        'cash_transactions', 'settings', 'attendance_records', 'payroll_records', 'shifts'
      ];
      
      let deletedCount = 0;
      
      for (const colName of collectionsToClean) {
        const querySnapshot = await getDocs(collection(db, colName));
        const deletePromises = [];
        
        for (const document of querySnapshot.docs) {
          const data = document.data();
          if (!data.storeId || !validStoreIds.includes(data.storeId)) {
            deletePromises.push(deleteDoc(doc(db, colName, document.id)));
          }
        }
        await Promise.all(deletePromises);
        deletedCount += deletePromises.length;
      }
      
      // Clean users separately to avoid deleting superadmin
      const usersSnapshot = await getDocs(collection(db, 'users'));
      const userDeletePromises = [];
      for (const userDoc of usersSnapshot.docs) {
        const userData = userDoc.data();
        if (userData.role !== 'superadmin' && (!userData.storeId || !validStoreIds.includes(userData.storeId))) {
          userDeletePromises.push(deleteDoc(doc(db, 'users', userDoc.id)));
        }
      }
      await Promise.all(userDeletePromises);
      deletedCount += userDeletePromises.length;
      
      alert(`Đã dọn dẹp hệ thống thành công. Xóa ${deletedCount} bản ghi rác.`);
      fetchData();
    } catch (e) {
      console.error(e);
      alert('Lỗi khi dọn dẹp hệ thống.');
    }
  };

  const handleSavePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPackage) return;
    if (!editingPackage.name || editingPackage.name.trim().length === 0) {
      alert('Vui lòng nhập tên cho gói dịch vụ!');
      return;
    }
    try {
      const isTabEnabled = (tabId: string) => {
        if (tabId === 'reports') {
          if (editingPackage.features?.reports !== undefined) return !!editingPackage.features.reports;
          if (editingPackage.features?.financialReports !== undefined) return !!editingPackage.features.financialReports;
          return true;
        }
        if (tabId === 'tax_report') {
          if (editingPackage.features?.tax_report !== undefined) return !!editingPackage.features.tax_report;
          if (editingPackage.features?.taxReport !== undefined) return !!editingPackage.features.taxReport;
          return true;
        }
        if (tabId === 'attendance') {
          if (editingPackage.features?.attendance !== undefined) return !!editingPackage.features.attendance;
          return editingPackage.id !== 'basic';
        }
        return editingPackage.features?.[tabId as keyof StorePackageFeatures] !== undefined
          ? !!editingPackage.features[tabId as keyof StorePackageFeatures]
          : true;
      };

      const packageToSave: StorePackage = {
        ...editingPackage,
        name: editingPackage.name.trim(),
        features: {
          ...editingPackage.features,
          kitchen: isTabEnabled('kitchen'),
          inventory: isTabEnabled('inventory'),
          customers: isTabEnabled('customers'),
          reports: isTabEnabled('reports'),
          tax_report: isTabEnabled('tax_report'),
          summary: isTabEnabled('summary'),
          attendance: isTabEnabled('attendance'),
          financialReports: isTabEnabled('reports'),
          taxReport: isTabEnabled('tax_report'),
        }
      };

      if (editingPackage.id.startsWith('new-')) {
        const newId = Math.random().toString(36).substr(2, 9);
        await setDoc(doc(db, 'packages', newId), { ...packageToSave, id: newId });
      } else {
        await setDoc(doc(db, 'packages', editingPackage.id), packageToSave as any);
      }
      setEditingPackage(null);
      await fetchData();
    } catch (error) {
      console.error(error);
      alert('Lỗi lưu gói');
    }
  };

  const handleDeletePackage = async (pkg: StorePackage) => {
    if (!pkg?.id) return;
    
    const isTrial = pkg.id === 'trial';
    const pkgDisplayName = pkg.name?.trim() || 'Gói chưa đặt tên';
    
    if (isTrial) {
      const confirmTrial = window.confirm(
        `CẢNH BÁO: "${pkgDisplayName}" là gói mặc định hệ thống tự động cấp cho các cửa hàng mới đăng ký dùng thử.\n\nBạn có chắc chắn muốn xóa gói này khỏi hệ thống không?`
      );
      if (!confirmTrial) return;
    } else {
      const confirmDelete = window.confirm(
        `Bạn có chắc chắn muốn xóa "${pkgDisplayName}" không?\n\nThao tác này sẽ xóa vĩnh viễn gói dịch vụ này khỏi hệ thống.`
      );
      if (!confirmDelete) return;
    }

    try {
      await deleteDoc(doc(db, 'packages', pkg.id));
      const nextPackages = packages.filter(p => p.id !== pkg.id);
      setPackages(nextPackages);
      onPackagesUpdated?.(nextPackages);
      if (editingPackage?.id === pkg.id) {
        setEditingPackage(null);
      }
      alert(`Đã xóa "${pkgDisplayName}" thành công!`);
    } catch (err: any) {
      console.error('Lỗi khi xóa gói dịch vụ:', err);
      alert('Không thể xóa gói: ' + (err?.message || 'Có lỗi xảy ra'));
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingConfig(true);
    try {
      await updateDoc(doc(db, 'system', 'config'), systemConfig);
      alert('Đã lưu cấu hình thanh toán thành công!');
    } catch (error) {
      console.error(error);
      alert('Lỗi lưu cấu hình');
    } finally {
      setIsSavingConfig(false);
    }
  };

  const filteredStores = stores.filter(store => {
    if (storeFilter === 'inactive_admin' && store.stats?.adminActive) return false;
    if (storeFilter === 'expired' && store.subscription?.status !== 'expired') return false;
    if (storeFilter !== 'all' && storeFilter !== 'inactive_admin' && storeFilter !== 'expired' && store.subscription?.status !== storeFilter) return false;
    const q = storeSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (store.name || '').toLowerCase().includes(q) ||
      (store.code || '').toLowerCase().includes(q) ||
      (store.phone || '').toLowerCase().includes(q)
    );
  });

  const totalStorePages = Math.max(1, Math.ceil(filteredStores.length / STORES_PER_PAGE));
  const safeStorePage = Math.min(storePage, totalStorePages);
  const paginatedStores = filteredStores.slice((safeStorePage - 1) * STORES_PER_PAGE, safeStorePage * STORES_PER_PAGE);

  const totalStores = stores.length;
  const trialStores = stores.filter(s => s.subscription?.status === 'trial').length;
  const activeStores = stores.filter(s => s.subscription?.status === 'active').length;
  const expiredStores = stores.filter(s => s.subscription?.status === 'expired').length;
  const inactiveAdminStores = stores.filter(s => !s.stats?.adminActive).length;

  return (
    <div className="flex flex-col md:flex-row h-screen bg-gray-50 dark:bg-[#0a0a0a] text-gray-900 dark:text-white overflow-hidden">
      {/* Topbar/Sidebar */}
      <div className="w-full md:w-64 bg-white dark:bg-[#151619] border-b md:border-b-0 md:border-r border-black/10 dark:border-white/10 flex flex-col flex-shrink-0 z-10">
        <div className="p-4 md:p-6 pt-[max(env(safe-area-inset-top),16px)] md:pt-6 border-b border-black/10 dark:border-white/10 flex justify-between items-center bg-white dark:bg-[#151619]">
          <div>
            <h1 className="text-xl md:text-2xl font-bold tracking-tighter text-emerald-600 dark:text-emerald-500 leading-none">SUPER ADMIN</h1>
            <p className="text-[10px] md:text-xs text-gray-500 mt-1">Quản lý tổng hệ thống</p>
          </div>
          <button 
            onClick={onLogout} 
            className="md:hidden flex items-center gap-1.5 px-3 py-2 text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 active:bg-rose-500/30 rounded-xl transition-all font-bold text-xs min-h-[38px] cursor-pointer"
            title="Đăng xuất"
          >
            <LogOut className="w-4 h-4" />
            <span>Đăng xuất</span>
          </button>
        </div>
        <nav className="flex-none md:flex-1 p-2 md:p-4 flex flex-row md:flex-col gap-2 overflow-x-auto custom-scrollbar no-scrollbar">
          <button 
            onClick={() => setActiveTab('stores')}
            className={`flex-shrink-0 md:w-full flex items-center gap-2 md:gap-3 px-3.5 md:px-4 py-2.5 md:py-3 rounded-xl transition-all text-xs md:text-base whitespace-nowrap cursor-pointer ${activeTab === 'stores' ? 'bg-emerald-500 text-white font-bold shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'}`}
          >
            <Store className="w-4 h-4 md:w-5 md:h-5" /> Quản lý cửa hàng
          </button>
          <button 
            onClick={() => setActiveTab('packages')}
            className={`flex-shrink-0 md:w-full flex items-center gap-2 md:gap-3 px-3.5 md:px-4 py-2.5 md:py-3 rounded-xl transition-all text-xs md:text-base whitespace-nowrap cursor-pointer ${activeTab === 'packages' ? 'bg-emerald-500 text-white font-bold shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'}`}
          >
            <PackageIcon className="w-4 h-4 md:w-5 md:h-5" /> Cấu hình gói dịch vụ
          </button>
          <button 
            onClick={() => setActiveTab('app_updates')}
            className={`flex-shrink-0 md:w-full flex items-center gap-2 md:gap-3 px-3.5 md:px-4 py-2.5 md:py-3 rounded-xl transition-all text-xs md:text-base whitespace-nowrap cursor-pointer ${activeTab === 'app_updates' ? 'bg-emerald-500 text-white font-bold shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'}`}
          >
            <Smartphone className="w-4 h-4 md:w-5 md:h-5" /> Cập nhật ứng dụng
          </button>
          <button 
            onClick={() => setActiveTab('settings')}
            className={`flex-shrink-0 md:w-full flex items-center gap-2 md:gap-3 px-3.5 md:px-4 py-2.5 md:py-3 rounded-xl transition-all text-xs md:text-base whitespace-nowrap cursor-pointer ${activeTab === 'settings' ? 'bg-emerald-500 text-white font-bold shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5'}`}
          >
            <Settings className="w-4 h-4 md:w-5 md:h-5" /> Cấu hình thanh toán
          </button>
        </nav>
        <div className="hidden md:block p-4 border-t border-black/10 dark:border-white/10">
          <button onClick={onLogout} className="w-full flex items-center gap-3 px-4 py-3 text-rose-600 dark:text-rose-500 hover:bg-rose-500/10 rounded-xl transition-all cursor-pointer font-medium">
            <LogOut className="w-5 h-5" /> Đăng xuất
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-auto p-4 md:p-8 pb-[max(env(safe-area-inset-bottom),24px)]">
        {activeTab === 'stores' && (
          <div className="space-y-4 md:space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <h2 className="text-xl md:text-2xl font-bold">Danh sách Cửa Hàng</h2>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <button onClick={handleExportData} className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3.5 py-2.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white rounded-xl text-xs md:text-sm font-semibold transition-colors cursor-pointer shadow-sm">
                  <Download className="w-4 h-4" /> <span>Tải dữ liệu</span>
                </button>
                <button onClick={handleCleanupSystem} className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-3.5 py-2.5 bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white rounded-xl text-xs md:text-sm font-semibold transition-colors cursor-pointer shadow-sm">
                  <Broom className="w-4 h-4" /> <span>Dọn dẹp hệ thống</span>
                </button>
              </div>
            </div>
            
            {/* Dashboard Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 md:gap-4 mb-4 md:mb-6">
              <div onClick={() => setStoreFilter('all')} className={`bg-black/5 dark:bg-white/5 border ${storeFilter === 'all' ? 'border-emerald-500 shadow-md ring-1 ring-emerald-500' : 'border-black/10 dark:border-white/10'} rounded-xl md:rounded-2xl p-3 md:p-4 cursor-pointer hover:bg-black/10 dark:hover:bg-white/10 transition-all`}>
                <h3 className="text-gray-600 dark:text-gray-400 text-xs md:text-sm font-medium mb-1">Tổng cửa hàng</h3>
                <p className="text-xl md:text-3xl font-bold text-gray-900 dark:text-white">{totalStores}</p>
              </div>
              <div onClick={() => setStoreFilter('trial')} className={`bg-amber-500/10 border ${storeFilter === 'trial' ? 'border-amber-500 shadow-md ring-1 ring-amber-500' : 'border-amber-500/20'} rounded-xl md:rounded-2xl p-3 md:p-4 cursor-pointer hover:bg-amber-500/20 transition-all`}>
                <h3 className="text-amber-600 dark:text-amber-500/80 text-xs md:text-sm font-medium mb-1">Dùng thử</h3>
                <p className="text-xl md:text-3xl font-bold text-amber-600 dark:text-amber-500">{trialStores}</p>
              </div>
              <div onClick={() => setStoreFilter('active')} className={`bg-emerald-500/10 border ${storeFilter === 'active' ? 'border-emerald-500 shadow-md ring-1 ring-emerald-500' : 'border-emerald-500/20'} rounded-xl md:rounded-2xl p-3 md:p-4 cursor-pointer hover:bg-emerald-500/20 transition-all`}>
                <h3 className="text-emerald-600 dark:text-emerald-500/80 text-xs md:text-sm font-medium mb-1">Đã kích hoạt</h3>
                <p className="text-xl md:text-3xl font-bold text-emerald-600 dark:text-emerald-500">{activeStores}</p>
              </div>
              <div onClick={() => setStoreFilter('expired')} className={`bg-rose-500/10 border ${storeFilter === 'expired' ? 'border-rose-500 shadow-md ring-1 ring-rose-500' : 'border-rose-500/20'} rounded-xl md:rounded-2xl p-3 md:p-4 cursor-pointer hover:bg-rose-500/20 transition-all`}>
                <h3 className="text-rose-600 dark:text-rose-500/80 text-xs md:text-sm font-medium mb-1">Hết hạn</h3>
                <p className="text-xl md:text-3xl font-bold text-rose-600 dark:text-rose-500">{expiredStores}</p>
              </div>
              <div onClick={() => setStoreFilter('inactive_admin')} className={`bg-purple-500/10 border ${storeFilter === 'inactive_admin' ? 'border-purple-500 shadow-md ring-1 ring-purple-500' : 'border-purple-500/20'} rounded-xl md:rounded-2xl p-3 md:p-4 cursor-pointer hover:bg-purple-500/20 transition-all col-span-2 sm:col-span-1`}>
                <h3 className="text-purple-600 dark:text-purple-500/80 text-xs md:text-sm font-medium mb-1">Admin không HĐ</h3>
                <p className="text-xl md:text-3xl font-bold text-purple-600 dark:text-purple-500">{inactiveAdminStores}</p>
              </div>
            </div>

            {/* Thanh tìm kiếm cửa hàng nhanh */}
            <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <input
                type="text"
                placeholder="Tìm theo tên quán, mã quán hoặc SĐT..."
                value={storeSearch}
                onChange={(e) => { setStoreSearch(e.target.value); setStorePage(1); }}
                className="w-full sm:max-w-md bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-xl px-4 py-2.5 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-emerald-500/50"
              />
              <span className="text-xs text-gray-500">
                Hiển thị {paginatedStores.length} / {filteredStores.length} cửa hàng
              </span>
            </div>

            {/* Mobile Store Cards List (Visible on mobile screens) */}
            <div className="block md:hidden space-y-3">
              {paginatedStores.map(store => {
                const currentPackage = packages.find(p => p.id === store.subscription?.packageId);
                return (
                  <div key={store.id} className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-2xl p-4 shadow-sm space-y-3">
                    <div className="flex justify-between items-start gap-2">
                      <div>
                        <h4 className="font-bold text-base text-gray-900 dark:text-white leading-tight">{store.name}</h4>
                        <p className="text-xs text-gray-500 mt-0.5">Mã: <span className="font-mono font-medium text-gray-700 dark:text-gray-300">{store.code}</span> {store.phone ? `• ${store.phone}` : ''}</p>
                      </div>
                      <div className="text-right shrink-0">
                        {store.subscription?.status === 'trial' ? (
                          <span className="inline-block bg-amber-500/10 text-amber-600 dark:text-amber-500 px-2 py-0.5 rounded-full text-[11px] font-bold border border-amber-500/20">Dùng thử</span>
                        ) : store.subscription?.status === 'active' ? (
                          <span className="inline-block bg-emerald-500/10 text-emerald-600 dark:text-emerald-500 px-2 py-0.5 rounded-full text-[11px] font-bold border border-emerald-500/20">Đã kích hoạt</span>
                        ) : store.subscription?.status === 'blocked' ? (
                          <span className="inline-block bg-rose-500/10 text-rose-600 dark:text-rose-500 px-2 py-0.5 rounded-full text-[11px] font-bold border border-rose-500/20">Bị khóa</span>
                        ) : (
                          <span className="inline-block bg-gray-500/10 text-gray-500 px-2 py-0.5 rounded-full text-[11px] font-bold border border-gray-500/20">Hết hạn</span>
                        )}
                        {store.subscription?.validUntil ? (
                          <div className="text-[10px] text-gray-500 mt-0.5">Hạn: {new Date(store.subscription.validUntil).toLocaleDateString('vi-VN')}</div>
                        ) : store.subscription?.trialEndDate ? (
                          <div className="text-[10px] text-gray-500 mt-0.5">Hạn: {new Date(store.subscription.trialEndDate).toLocaleDateString('vi-VN')}</div>
                        ) : null}
                      </div>
                    </div>

                    <div className="bg-black/5 dark:bg-white/5 rounded-xl p-3 text-xs space-y-1.5">
                      <div className="flex justify-between items-center">
                        <span className="text-gray-500">Gói dịch vụ:</span>
                        <span className="font-semibold text-gray-900 dark:text-white">
                          {currentPackage ? currentPackage.name : (store.subscription?.status === 'trial' ? 'Gói Dùng Thử' : 'Chưa có')}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-gray-500">Nhân viên:</span>
                        <span className="font-medium text-gray-900 dark:text-white">
                          Đăng nhập: <strong className="text-emerald-600 dark:text-emerald-500">{store.stats?.activeEmployees7Days || 0}</strong>/{store.stats?.employeeCount || 0}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-gray-500">Trạng thái Admin:</span>
                        {store.stats?.adminActive ? (
                          <span className="text-emerald-600 dark:text-emerald-500 font-medium">Đang hoạt động</span>
                        ) : (
                          <span className="text-rose-600 dark:text-rose-500 font-medium">Không hoạt động</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1 border-t border-black/5 dark:border-white/5">
                      <button 
                        onClick={() => handleEditStore(store)} 
                        className="flex items-center gap-1 px-3 py-1.5 bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded-lg text-xs font-semibold hover:bg-blue-500/20 active:bg-blue-500/30 transition-all cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" /> Sửa
                      </button>
                      {store.subscription?.status !== 'blocked' ? (
                        <button 
                          onClick={() => handleUpdateStoreStatus(store.id, 'blocked')} 
                          className="flex items-center gap-1 px-3 py-1.5 bg-rose-500/10 text-rose-600 dark:text-rose-400 rounded-lg text-xs font-semibold hover:bg-rose-500/20 active:bg-rose-500/30 transition-all cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Khóa
                        </button>
                      ) : (
                        <button 
                          onClick={() => handleUpdateStoreStatus(store.id, 'active')} 
                          className="flex items-center gap-1 px-3 py-1.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-lg text-xs font-semibold hover:bg-emerald-500/20 active:bg-emerald-500/30 transition-all cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Mở khóa
                        </button>
                      )}
                      <button 
                        onClick={() => handleDeleteStore(store.id)} 
                        className="p-1.5 bg-rose-500/10 text-rose-600 dark:text-rose-400 rounded-lg text-xs hover:bg-rose-500/20 active:bg-rose-500/30 transition-all cursor-pointer"
                        title="Xóa cửa hàng"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table View (Hidden on mobile screens) */}
            <div className="hidden md:block bg-white dark:bg-[#151619] rounded-2xl border border-black/10 dark:border-white/10 overflow-x-auto">
              <table className="w-full min-w-[800px] text-left text-sm">
                <thead className="bg-black/5 dark:bg-white/5">
                  <tr>
                    <th className="p-4 font-medium text-gray-600 dark:text-gray-400">Cửa hàng</th>
                    <th className="p-4 font-medium text-gray-600 dark:text-gray-400">Gói dịch vụ</th>
                    <th className="p-4 font-medium text-gray-600 dark:text-gray-400">Trạng thái gói</th>
                    <th className="p-4 font-medium text-gray-600 dark:text-gray-400">Hoạt động (7 ngày)</th>
                    <th className="p-4 font-medium text-gray-600 dark:text-gray-400 text-right">Hành động</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5 dark:divide-white/5">
                  {paginatedStores.map(store => {
                    const currentPackage = packages.find(p => p.id === store.subscription?.packageId);
                    return (
                    <tr key={store.id} className="hover:bg-black/5 dark:hover:bg-white/5">
                      <td className="p-4">
                        <p className="font-bold">{store.name}</p>
                        <p className="text-xs text-gray-500">Mã: {store.code} {store.phone ? `• ${store.phone}` : ''}</p>
                      </td>
                      <td className="p-4">
                        <span className="font-medium text-gray-900 dark:text-white">
                          {currentPackage ? currentPackage.name : (store.subscription?.status === 'trial' ? 'Gói Dùng Thử' : 'Chưa có')}
                        </span>
                      </td>
                      <td className="p-4">
                        {store.subscription?.status === 'trial' ? (
                          <span className="bg-amber-500/10 text-amber-600 dark:text-amber-500 px-2 py-1 rounded-full text-xs font-bold border border-amber-500/20">Dùng thử</span>
                        ) : store.subscription?.status === 'active' ? (
                          <span className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-500 px-2 py-1 rounded-full text-xs font-bold border border-emerald-500/20">Đã kích hoạt</span>
                        ) : store.subscription?.status === 'blocked' ? (
                          <span className="bg-rose-500/10 text-rose-600 dark:text-rose-500 px-2 py-1 rounded-full text-xs font-bold border border-rose-500/20">Bị khóa</span>
                        ) : (
                          <span className="bg-gray-500/10 text-gray-500 px-2 py-1 rounded-full text-xs font-bold border border-gray-500/20">Hết hạn</span>
                        )}
                        {store.subscription?.validUntil ? (
                          <div className="text-[10px] text-gray-500 mt-1">Hạn: {new Date(store.subscription.validUntil).toLocaleDateString('vi-VN')}</div>
                        ) : store.subscription?.trialEndDate ? (
                          <div className="text-[10px] text-gray-500 mt-1">Hạn: {new Date(store.subscription.trialEndDate).toLocaleDateString('vi-VN')}</div>
                        ) : null}
                      </td>
                      <td className="p-4">
                        <div className="flex flex-col gap-1 text-xs">
                          <span className="text-gray-600 dark:text-gray-400">Nhân viên: <span className="text-gray-900 dark:text-white font-bold">{store.stats?.employeeCount || 0}</span></span>
                          <span className="text-gray-600 dark:text-gray-400">Đăng nhập: <span className="text-emerald-600 dark:text-emerald-500 font-bold">{store.stats?.activeEmployees7Days || 0}</span> / {store.stats?.employeeCount || 0}</span>
                          <span className="text-gray-600 dark:text-gray-400">Admin: {store.stats?.adminActive ? <span className="text-emerald-600 dark:text-emerald-500">Đang hoạt động</span> : <span className="text-rose-600 dark:text-rose-500">Không hoạt động</span>}</span>
                        </div>
                      </td>
                      <td className="p-4 text-right space-x-2">
                        <button 
                          onClick={() => handleRevealPassword(store)} 
                          className="p-2 text-amber-600 dark:text-amber-500 hover:bg-amber-500/10 rounded-lg cursor-pointer" 
                          title="Xem mật khẩu quản lý quán (chỉ Super Admin)"
                          disabled={revealLoadingId === store.id}
                        >
                          <Key className={`w-4 h-4 ${revealLoadingId === store.id ? 'animate-spin' : ''}`} />
                        </button>
                        <button 
                          onClick={() => handleResetPassword(store)} 
                          className="p-2 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 rounded-lg cursor-pointer" 
                          title="Đặt lại mật khẩu quản trị viên quán (chỉ Super Admin)"
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                        <button onClick={() => handleEditStore(store)} className="p-2 text-blue-600 dark:text-blue-500 hover:bg-blue-500/10 rounded-lg cursor-pointer" title="Chỉnh sửa">
                          <Edit2 className="w-4 h-4" />
                        </button>
                        {store.subscription?.status !== 'blocked' ? (
                          <button onClick={() => handleUpdateStoreStatus(store.id, 'blocked')} className="p-2 text-rose-600 dark:text-rose-500 hover:bg-rose-500/10 rounded-lg" title="Khóa">
                            <XCircle className="w-4 h-4" />
                          </button>
                        ) : (
                          <button onClick={() => handleUpdateStoreStatus(store.id, 'active')} className="p-2 text-emerald-600 dark:text-emerald-500 hover:bg-emerald-500/10 rounded-lg" title="Mở khóa">
                            <CheckCircle2 className="w-4 h-4" />
                          </button>
                        )}
                        <button onClick={() => handleDeleteStore(store.id)} className="p-2 text-rose-600 dark:text-rose-500 hover:bg-rose-500/10 rounded-lg">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  )})}
                </tbody>
              </table>
            </div>

            {totalStorePages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  disabled={safeStorePage <= 1}
                  onClick={() => setStorePage(p => Math.max(1, p - 1))}
                  className="px-4 py-2 rounded-xl border border-black/10 dark:border-white/10 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Trang trước
                </button>
                <span className="text-xs text-gray-500 font-medium">
                  Trang {safeStorePage} / {totalStorePages}
                </span>
                <button
                  type="button"
                  disabled={safeStorePage >= totalStorePages}
                  onClick={() => setStorePage(p => Math.min(totalStorePages, p + 1))}
                  className="px-4 py-2 rounded-xl border border-black/10 dark:border-white/10 text-xs font-semibold disabled:opacity-40 cursor-pointer"
                >
                  Trang sau
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'packages' && (
          <div className="space-y-4 md:space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <h2 className="text-xl md:text-2xl font-bold">Cấu hình gói dịch vụ</h2>
              <button 
                onClick={() => setEditingPackage({
                  id: 'new-' + Date.now(),
                  name: '', 
                  trialDays: 14, 
                  price: 0, 
                  pricing: [{ durationMonths: 12, price: 2000000 }],
                  features: { 
                    maxUsers: 5, 
                    kitchen: true, 
                    inventory: true, 
                    customers: true, 
                    reports: true, 
                    tax_report: true, 
                    summary: true,
                    attendance: true,
                    financialReports: true,
                    taxReport: true,
                    invoiceHistory: 'all'
                  }
                })}
                className="w-full sm:w-auto bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white px-4 py-2.5 font-bold rounded-xl text-sm transition-all cursor-pointer text-center"
              >
                + Thêm Gói Mới
              </button>
            </div>
            
            <div className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-2xl p-4 md:p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex-1">
                <h3 className="font-bold text-base md:text-lg">Cài đặt chung</h3>
                <p className="text-xs md:text-sm text-gray-500 mt-0.5">Cấu hình số ngày dùng thử cho các cửa hàng mới đăng ký.</p>
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <input 
                  type="number" 
                  className="w-20 md:w-24 bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-3 py-2 text-center font-bold text-sm md:text-base"
                  value={editingTrialDays}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '') setEditingTrialDays('');
                    else setEditingTrialDays(parseInt(val) || 0);
                  }}
                />
                <span className="text-xs md:text-sm font-bold text-gray-600 dark:text-gray-400">Ngày</span>
                <button 
                  onClick={async () => {
                    if (editingTrialDays === '') return;
                    const newDays = Number(editingTrialDays);
                    try {
                      let trialPkg = packages.find(p => p.id === 'trial');
                      if (trialPkg) {
                        setPackages(packages.map(p => p.id === 'trial' ? { ...p, trialDays: newDays } : p));
                      } else {
                        // Create default if missing
                        trialPkg = {
                          id: 'trial',
                          name: 'Gói Dùng Thử',
                          trialDays: newDays,
                          price: 0,
                          pricing: [],
                          features: { 
                            maxUsers: 999, 
                            kitchen: true, 
                            inventory: true, 
                            customers: true, 
                            reports: true, 
                            tax_report: true, 
                            summary: true,
                            attendance: true,
                            invoiceHistory: 'all', 
                            financialReports: true, 
                            taxReport: true 
                          }
                        };
                        setPackages([trialPkg, ...packages]);
                      }
                      await setDoc(doc(db, 'packages', 'trial'), trialPkg ? { ...trialPkg, trialDays: newDays } : { trialDays: newDays }, { merge: true });
                      await fetchData();
                      alert('Cập nhật số ngày dùng thử thành công!');
                    } catch (err) {
                      console.error(err);
                      alert('Có lỗi xảy ra khi cập nhật!');
                    }
                  }}
                  className="bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white px-4 py-2 rounded-xl font-bold text-xs md:text-sm transition-colors cursor-pointer"
                >
                  Lưu
                </button>
              </div>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 md:gap-6">
              {packages.map(pkg => (
                <div key={pkg.id} className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-2xl p-6 relative flex flex-col justify-between shadow-sm hover:border-black/20 dark:hover:border-white/20 transition-all">
                  <div>
                    <div className="absolute top-4 right-4 flex items-center gap-1">
                      <button 
                        onClick={() => setEditingPackage(pkg)} 
                        className="text-blue-600 dark:text-blue-500 hover:bg-blue-500/10 p-2 rounded-lg cursor-pointer transition-colors"
                        title="Chỉnh sửa phân quyền Tab & cấu hình gói"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => handleDeletePackage(pkg)} 
                        className="text-rose-500 hover:bg-rose-500/10 p-2 rounded-lg cursor-pointer transition-colors"
                        title="Xóa gói dịch vụ này"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap pr-20">
                      <h3 className="text-xl font-bold text-emerald-600 dark:text-emerald-500">
                        {pkg.name?.trim() || <span className="text-gray-400 italic font-normal text-base">(Gói chưa đặt tên)</span>}
                      </h3>
                      {pkg.id === 'trial' && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-600 dark:text-blue-400 font-bold border border-blue-500/20">
                          Mặc định khi đăng ký
                        </span>
                      )}
                    </div>
                    <div className="mt-4 space-y-3 text-sm text-gray-600 dark:text-gray-400">
                      <p>
                        {pkg.id === 'trial' ? (
                          <>Thời hạn: <span className="text-gray-900 dark:text-white font-bold">{pkg.trialDays || 14} ngày dùng thử miễn phí</span></>
                        ) : (
                          <>Giá: <span className="text-gray-900 dark:text-white font-bold">{((pkg.pricing && pkg.pricing.length > 0 ? pkg.pricing[0].price : pkg.price) || 0).toLocaleString()}đ</span> / {(pkg.pricing && pkg.pricing.length > 0 ? pkg.pricing[0].durationMonths : pkg.durationMonths) || 1} tháng</>
                        )}
                      </p>
                      <div className="pt-2">
                        <div className="flex items-center justify-between mb-2">
                          <p className="font-bold text-gray-900 dark:text-white text-xs uppercase tracking-wider">Các Tab được sử dụng:</p>
                          <span className="text-[11px] font-medium text-gray-500">Tối đa {pkg.features?.maxUsers || 0} NV</span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {PACKAGE_TABS.map(tab => {
                            const isAllowed = isTabAllowedInPackage(tab.id, pkg);
                            return (
                              <div 
                                key={tab.id}
                                className={cn(
                                  "flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors",
                                  isAllowed 
                                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400" 
                                    : "bg-black/5 dark:bg-white/5 border-transparent text-gray-400 line-through opacity-60"
                                )}
                              >
                                {isAllowed ? (
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
                                ) : (
                                  <XCircle className="w-3.5 h-3.5 shrink-0 text-gray-400" />
                                )}
                                <span className="truncate">{tab.label}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Package Editor Modal */}
      {editingPackage && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-lg rounded-2xl border border-black/10 dark:border-white/10 p-6 overflow-y-auto max-h-[90vh]">
            <h3 className="text-xl font-bold mb-6">{editingPackage.id.startsWith('new-') ? 'Thêm Gói Mới' : 'Sửa Gói'}</h3>
            <form onSubmit={handleSavePackage} className="space-y-4">
              <div>
                <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Tên gói</label>
                <input type="text" className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" value={editingPackage.name} onChange={e => setEditingPackage({...editingPackage, name: e.target.value})} required />
              </div>
              {editingPackage.id !== 'trial' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="block text-sm font-bold text-gray-900 dark:text-white">Các lựa chọn giá & thời gian</label>
                    <button 
                      type="button" 
                      onClick={() => setEditingPackage({
                        ...editingPackage,
                        pricing: [...(editingPackage.pricing || []), { durationMonths: 12, price: 2000000 }]
                      })}
                      className="text-sm bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 px-3 py-1.5 rounded-lg flex items-center gap-1"
                    >
                      + Thêm giá
                    </button>
                  </div>
                  
                  {(!editingPackage.pricing || editingPackage.pricing.length === 0) && (
                    <div className="text-sm text-gray-500 italic text-center py-2">Chưa có lựa chọn giá nào. Bấm "+ Thêm giá" để thêm.</div>
                  )}

                  {(editingPackage.pricing || []).map((p, index) => (
                    <div key={index} className="flex gap-3 items-start">
                      <div className="flex-1">
                        <label className="block text-xs text-gray-500 mb-1">Thời gian (Tháng)</label>
                        <input 
                          type="number" 
                          className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" 
                          value={p.durationMonths} 
                          onChange={e => {
                            const newPricing = [...(editingPackage.pricing || [])];
                            newPricing[index].durationMonths = parseInt(e.target.value);
                            setEditingPackage({...editingPackage, pricing: newPricing});
                          }} 
                          required 
                        />
                      </div>
                      <div className="flex-1">
                        <label className="block text-xs text-gray-500 mb-1">Giá tiền (VNĐ)</label>
                        <CurrencyInput 
                          className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" 
                          value={p.price || ''} 
                          onChange={val => {
                            const newPricing = [...(editingPackage.pricing || [])];
                            newPricing[index].price = Number(val);
                            setEditingPackage({...editingPackage, pricing: newPricing});
                          }} 
                          required 
                        />
                      </div>
                      <button 
                        type="button" 
                        onClick={() => {
                          const newPricing = [...(editingPackage.pricing || [])];
                          newPricing.splice(index, 1);
                          setEditingPackage({...editingPackage, pricing: newPricing});
                        }}
                        className="mt-6 p-2 text-rose-500 hover:bg-rose-500/10 rounded-xl"
                      >
                        <XCircle className="w-5 h-5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              
              <div className="pt-4 border-t border-black/10 dark:border-white/10 space-y-4">
                <div>
                  <label className="block text-sm font-bold text-gray-900 dark:text-white mb-1">Số lượng nhân viên tối đa</label>
                  <input 
                    type="number" 
                    className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" 
                    value={editingPackage.features?.maxUsers || 0} 
                    onChange={e => setEditingPackage({
                      ...editingPackage,
                      features: { ...editingPackage.features, maxUsers: parseInt(e.target.value) || 0 }
                    })} 
                    required 
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-sm font-bold text-gray-900 dark:text-white">
                      Phân quyền tính năng theo Tab (Nút chọn)
                    </label>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPackage({
                            ...editingPackage,
                            features: {
                              ...editingPackage.features,
                              kitchen: true,
                              inventory: true,
                              customers: true,
                              reports: true,
                              tax_report: true,
                              summary: true,
                              attendance: true,
                              financialReports: true,
                              taxReport: true
                            }
                          });
                        }}
                        className="text-emerald-600 dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
                      >
                        Bật tất cả
                      </button>
                      <span className="text-gray-400">•</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPackage({
                            ...editingPackage,
                            features: {
                              ...editingPackage.features,
                              kitchen: false,
                              inventory: false,
                              customers: false,
                              reports: false,
                              tax_report: false,
                              summary: false,
                              attendance: false,
                              financialReports: false,
                              taxReport: false
                            }
                          });
                        }}
                        className="text-rose-500 hover:underline font-semibold cursor-pointer"
                      >
                        Tắt tất cả
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-gray-500 mb-3">
                    Bấm vào từng nút bên dưới để cấp quyền cho phép người dùng được sử dụng các tab tương ứng:
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {PACKAGE_TABS.map(tab => {
                      const isSelected = isTabAllowedInPackage(tab.id, editingPackage);
                      const Icon = tab.icon;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            const newFeatures = {
                              ...editingPackage.features,
                              [tab.id]: !isSelected
                            };
                            if (tab.id === 'reports') newFeatures.financialReports = !isSelected;
                            if (tab.id === 'tax_report') {
                              newFeatures.taxReport = !isSelected;
                              newFeatures.tax_report = !isSelected;
                            }
                            if (tab.id === 'attendance') {
                              newFeatures.attendance = !isSelected;
                            }
                            setEditingPackage({
                              ...editingPackage,
                              features: newFeatures
                            });
                          }}
                          className={cn(
                            "p-3.5 rounded-2xl border text-left transition-all flex flex-col justify-between cursor-pointer group relative overflow-hidden",
                            isSelected 
                              ? "bg-emerald-500/10 border-emerald-500 dark:bg-emerald-500/15 text-emerald-950 dark:text-emerald-100 shadow-sm ring-1 ring-emerald-500/40" 
                              : "bg-black/5 dark:bg-white/5 border-black/10 dark:border-white/10 text-gray-500 hover:border-black/20 dark:hover:border-white/20 opacity-70"
                          )}
                        >
                          <div className="flex items-start justify-between w-full mb-2">
                            <div className="flex items-center gap-2.5">
                              <div className={cn(
                                "w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors shadow-xs",
                                isSelected 
                                  ? "bg-emerald-500 text-white" 
                                  : "bg-black/10 dark:bg-white/10 text-gray-400 group-hover:text-gray-600 dark:group-hover:text-gray-200"
                              )}>
                                <Icon className="w-5 h-5" />
                              </div>
                              <div>
                                <span className={cn(
                                  "text-sm font-bold block leading-tight",
                                  isSelected ? "text-gray-900 dark:text-white" : "text-gray-600 dark:text-gray-300"
                                )}>
                                  {tab.label}
                                </span>
                                <span className="text-[10px] text-gray-500 dark:text-gray-400 line-clamp-1 mt-0.5">
                                  {tab.description}
                                </span>
                              </div>
                            </div>

                            <div className={cn(
                              "w-6 h-6 rounded-lg flex items-center justify-center border transition-all shrink-0 ml-2",
                              isSelected 
                                ? "bg-emerald-500 border-emerald-500 text-white shadow-xs" 
                                : "border-black/20 dark:border-white/20 bg-transparent text-transparent"
                            )}>
                              <Check className="w-4 h-4 stroke-[3]" />
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t border-black/5 dark:border-white/5 text-[11px]">
                            <span className="text-gray-400">Trạng thái:</span>
                            <span className={cn(
                              "font-bold px-2 py-0.5 rounded-md text-[10px]",
                              isSelected 
                                ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300" 
                                : "bg-black/10 dark:bg-white/10 text-gray-500"
                            )}>
                              {isSelected ? '✓ Cho phép dùng' : '✕ Bị khóa'}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
              
              <div className="flex items-center gap-3 pt-6">
                {!editingPackage.id.startsWith('new-') && (
                  <button 
                    type="button" 
                    onClick={() => handleDeletePackage(editingPackage)} 
                    className="py-3 px-4 rounded-xl border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 font-bold flex items-center justify-center gap-1.5 cursor-pointer transition-colors text-sm"
                    title="Xóa gói dịch vụ này khỏi hệ thống"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Xóa gói</span>
                  </button>
                )}
                <button 
                  type="button" 
                  onClick={() => setEditingPackage(null)} 
                  className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-900 dark:text-white font-bold hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer transition-colors text-sm"
                >
                  Hủy
                </button>
                <button 
                  type="submit" 
                  className="flex-1 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white font-bold shadow-md shadow-emerald-500/20 cursor-pointer transition-colors text-sm"
                >
                  Lưu lại
                </button>
              </div>
            </form>
          </div>
        </div>
      )}


        {activeTab === 'app_updates' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold">Quản lý Cập nhật Ứng dụng</h2>
                <p className="text-xs text-gray-500 mt-1">
                  Cấu hình thông báo cập nhật tự động cho ứng dụng Fnb Master trên Android (.APK) và iOS (Apple App Store)
                </p>
              </div>

              {/* Sub-tab chuyển đổi Android / iOS */}
              <div className="flex gap-2 p-1.5 bg-black/5 dark:bg-white/5 rounded-2xl w-fit border border-black/10 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => setAppUpdateTab('android')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    appUpdateTab === 'android'
                      ? 'bg-emerald-500 text-white shadow-md shadow-emerald-500/20'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  <Smartphone className="w-4 h-4" />
                  <span>Android (.APK)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAppUpdateTab('ios')}
                  className={`flex items-center gap-2 px-4 py-2 rounded-xl font-bold text-xs md:text-sm transition-all cursor-pointer ${
                    appUpdateTab === 'ios'
                      ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20'
                      : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  <Apple className="w-4 h-4" />
                  <span>iOS (App Store)</span>
                </button>
              </div>
            </div>

            {/* TAB ANDROID (.APK) */}
            {appUpdateTab === 'android' && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in duration-150">
                {/* Form Upload & Cấu hình APK */}
                <div className="lg:col-span-2 bg-white dark:bg-[#1a1b1e] rounded-2xl p-6 border border-black/10 dark:border-white/10">
                  <form onSubmit={handleApkUpload} className="space-y-4">
                    <div>
                      <label className="block text-sm font-semibold mb-1">Phiên bản APK (Ví dụ: 1.0.4) *</label>
                      <input 
                        type="text" 
                        value={apkVersion} 
                        onChange={(e) => setApkVersion(e.target.value)} 
                        required 
                        placeholder="1.0.4" 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2.5 font-mono text-sm" 
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-semibold mb-1">Ghi chú bản cập nhật (Release Notes)</label>
                      <textarea 
                        value={apkReleaseNotes} 
                        onChange={(e) => setApkReleaseNotes(e.target.value)} 
                        rows={3} 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-sm" 
                        placeholder="- Cải thiện hiệu năng bán hàng&#10;- Sửa lỗi đồng bộ và in hóa đơn&#10;- Thêm tính năng mới..." 
                      />
                    </div>

                    <div className="flex items-center gap-2 p-3 bg-black/5 dark:bg-white/5 rounded-xl">
                      <input 
                        type="checkbox" 
                        id="apkMandatory" 
                        checked={apkIsMandatory} 
                        onChange={(e) => setApkIsMandatory(e.target.checked)} 
                        className="w-4 h-4 rounded text-emerald-500 focus:ring-emerald-500" 
                      />
                      <label htmlFor="apkMandatory" className="text-sm font-medium cursor-pointer">
                        Bắt buộc cập nhật (Người dùng app Android cũ không thể bấm "Bỏ qua")
                      </label>
                    </div>
                    
                    {/* Cách 1: Tải tệp trực tiếp */}
                    <div className="p-4 border border-black/10 dark:border-white/10 rounded-xl space-y-2 bg-black/[0.02] dark:bg-white/[0.02]">
                      <div className="flex items-center justify-between">
                        <label className="block text-sm font-semibold">Cách 1: Chọn tệp APK tải lên Firebase Storage</label>
                        <span className="text-[11px] text-gray-500">Định dạng .apk</span>
                      </div>
                      <input 
                        type="file" 
                        accept=".apk" 
                        onChange={(e) => setApkFile(e.target.files?.[0] || null)} 
                        className="w-full text-sm file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-emerald-500 file:text-white hover:file:bg-emerald-600 file:cursor-pointer" 
                      />
                      {apkFile && (
                        <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                          ✓ Đã chọn file: {apkFile.name} ({(apkFile.size / (1024 * 1024)).toFixed(1)} MB)
                        </p>
                      )}
                      {apkUploadProgress > 0 && apkUploadProgress < 100 && (
                        <div className="space-y-1 pt-1">
                          <div className="flex justify-between text-xs text-gray-500">
                            <span>Đang tải lên Firebase Storage...</span>
                            <span className="font-bold text-emerald-600">{apkUploadProgress}%</span>
                          </div>
                          <div className="w-full bg-gray-200 rounded-full h-2.5 dark:bg-gray-700 overflow-hidden">
                            <div className="bg-emerald-500 h-2.5 rounded-full transition-all duration-300" style={{ width: `${apkUploadProgress}%` }}></div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Cách 2: Nhập link trực tiếp */}
                    <div className="p-4 border border-black/10 dark:border-white/10 rounded-xl space-y-2 bg-black/[0.02] dark:bg-white/[0.02]">
                      <label className="block text-sm font-semibold">Cách 2: Hoặc dán đường link tải APK trực tiếp (Direct URL)</label>
                      <input 
                        type="url" 
                        value={apkManualUrl} 
                        onChange={(e) => setApkManualUrl(e.target.value)} 
                        placeholder="https://firebasestorage.googleapis.com/... hoặc link Google Drive" 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 font-mono text-xs" 
                      />
                      <p className="text-[11px] text-gray-500">
                        Rất hữu ích nếu file dung lượng lớn hoặc bạn đã upload trực tiếp trên Firebase Console Storage / Google Drive.
                      </p>
                    </div>
                    
                    <button 
                      type="submit" 
                      disabled={apkUploadProgress > 0 && apkUploadProgress < 100} 
                      className="w-full bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white font-bold py-3.5 rounded-xl transition-all shadow-md shadow-emerald-500/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <UploadCloud className="w-5 h-5" /> 
                      {apkUploadProgress > 0 && apkUploadProgress < 100 ? `Đang tải lên (${apkUploadProgress}%)...` : 'Lưu bản cập nhật & Phát hành APK'}
                    </button>
                  </form>
                </div>

                {/* Thông tin APK hiện hành & Hướng dẫn Firebase Rules */}
                <div className="space-y-6">
                  {/* Trạng thái APK hiện hành */}
                  <div className="bg-white dark:bg-[#1a1b1e] rounded-2xl p-6 border border-black/10 dark:border-white/10 space-y-4">
                    <h3 className="font-bold text-base flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                      <Smartphone className="w-5 h-5" /> Bản APK hiện tại trên hệ thống
                    </h3>

                    {currentApkInfo?.apkUrl ? (
                      <div className="space-y-3 text-sm">
                        <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5">
                          <span className="text-gray-500">Phiên bản:</span>
                          <span className="font-bold font-mono text-emerald-600">{currentApkInfo.version}</span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5">
                          <span className="text-gray-500">Bắt buộc:</span>
                          <span className="font-semibold">{currentApkInfo.isMandatory ? 'Có' : 'Không'}</span>
                        </div>
                        {currentApkInfo.updatedAt && (
                          <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5 text-xs text-gray-500">
                            <span>Cập nhật:</span>
                            <span>{new Date(currentApkInfo.updatedAt).toLocaleString('vi-VN')}</span>
                          </div>
                        )}
                        
                        <div className="pt-2">
                          <a 
                            href={currentApkInfo.apkUrl} 
                            target="_blank" 
                            rel="noopener noreferrer" 
                            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 rounded-xl font-bold text-xs transition-colors"
                          >
                            <Download className="w-4 h-4" /> Bấm để tải thử file APK
                          </a>
                        </div>
                      </div>
                    ) : (
                      <div className="text-center py-6 text-gray-400 text-sm">
                        <p>Chưa có file APK nào được phát hành.</p>
                        <p className="text-xs text-gray-500 mt-1">Hãy tải tệp APK lên để người dùng Android có thể tải về từ web.</p>
                      </div>
                    )}
                  </div>

                  {/* Hướng dẫn cấu hình Firebase Storage Rules */}
                  <div className="bg-amber-500/10 border border-amber-500/20 rounded-2xl p-5 space-y-3 text-amber-900 dark:text-amber-300">
                    <div className="flex items-center gap-2 font-bold text-sm">
                      <Lock className="w-4 h-4 text-amber-600" /> Lưu ý Firebase Storage Rules
                    </div>
                    <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">
                      Khi vừa kích hoạt Storage trên Firebase, bạn cần mở quyền đọc/ghi trên <strong>Firebase Console</strong> để cho phép upload và tải file:
                    </p>
                    <ol className="text-xs list-decimal pl-4 space-y-1 text-amber-800 dark:text-amber-200">
                      <li>Vào Firebase Console &rarr; <strong>Storage</strong> &rarr; tab <strong>Rules</strong></li>
                      <li>Sửa dòng rule thành: <code className="bg-black/10 dark:bg-black/30 px-1 py-0.5 rounded font-mono">allow read, write: if true;</code></li>
                      <li>Bấm nút <strong>Publish</strong> để lưu lại.</li>
                    </ol>
                  </div>
                </div>
              </div>
            )}

            {/* TAB IOS (APPLE APP STORE) */}
            {appUpdateTab === 'ios' && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 animate-in fade-in duration-150">
                {/* Form Cấu hình iOS */}
                <div className="lg:col-span-2 bg-white dark:bg-[#1a1b1e] rounded-2xl p-6 border border-black/10 dark:border-white/10">
                  <form onSubmit={handleIosSave} className="space-y-4">
                    <div>
                      <label className="block text-sm font-semibold mb-1">
                        Phiên bản iOS đã duyệt trên App Store (Ví dụ: 1.0.4) *
                      </label>
                      <input 
                        type="text" 
                        value={iosVersion} 
                        onChange={(e) => setIosVersion(e.target.value)} 
                        required 
                        placeholder="1.0.4" 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2.5 font-mono text-sm" 
                      />
                      <p className="text-[11px] text-gray-500 mt-1">
                        Chỉ tăng số phiên bản sau khi Apple đã xét duyệt "Ready for Distribution" trên App Store Connect.
                      </p>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold mb-1">
                        Đường link ứng dụng trên Apple App Store *
                      </label>
                      <input 
                        type="url" 
                        value={iosAppStoreUrl} 
                        onChange={(e) => setIosAppStoreUrl(e.target.value)} 
                        required
                        placeholder="https://apps.apple.com/app/id6470000000 hoặc itms-apps://itunes.apple.com/app/id..." 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 font-mono text-xs" 
                      />
                      <p className="text-[11px] text-gray-500 mt-1">
                        Đường dẫn trang App Store để khi người dùng iPhone bấm "Cập nhật", hệ thống sẽ mở trực tiếp ứng dụng App Store.
                      </p>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold mb-1">Ghi chú bản cập nhật (Release Notes)</label>
                      <textarea 
                        value={iosReleaseNotes} 
                        onChange={(e) => setIosReleaseNotes(e.target.value)} 
                        rows={3} 
                        className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-sm" 
                        placeholder="- Cập nhật giao diện bán hàng tối ưu cho iOS&#10;- Tăng tốc độ in bill và đồng bộ đơn&#10;- Sửa lỗi tương thích iOS 18..." 
                      />
                    </div>

                    <div className="flex items-center gap-2 p-3 bg-black/5 dark:bg-white/5 rounded-xl">
                      <input 
                        type="checkbox" 
                        id="iosMandatory" 
                        checked={iosIsMandatory} 
                        onChange={(e) => setIosIsMandatory(e.target.checked)} 
                        className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500" 
                      />
                      <label htmlFor="iosMandatory" className="text-sm font-medium cursor-pointer">
                        Bắt buộc cập nhật (Người dùng app iOS cũ không thể bấm "Bỏ qua")
                      </label>
                    </div>
                    
                    <button 
                      type="submit" 
                      disabled={isSavingIos}
                      className="w-full bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold py-3.5 rounded-xl transition-all shadow-md shadow-blue-600/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <Apple className="w-5 h-5" /> 
                      {isSavingIos ? 'Đang lưu cấu hình...' : 'Lưu cấu hình phiên bản iOS'}
                    </button>
                  </form>
                </div>

                {/* Trạng thái iOS hiện hành & Lưu ý Apple Review */}
                <div className="space-y-6">
                  {/* Trạng thái iOS hiện hành */}
                  <div className="bg-white dark:bg-[#1a1b1e] rounded-2xl p-6 border border-black/10 dark:border-white/10 space-y-4">
                    <h3 className="font-bold text-base flex items-center gap-2 text-blue-600 dark:text-blue-400">
                      <Apple className="w-5 h-5" /> Phiên bản iOS hiện tại trên hệ thống
                    </h3>

                    {currentIosInfo?.version ? (
                      <div className="space-y-3 text-sm">
                        <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5">
                          <span className="text-gray-500">Phiên bản:</span>
                          <span className="font-bold font-mono text-blue-600">{currentIosInfo.version}</span>
                        </div>
                        <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5">
                          <span className="text-gray-500">Bắt buộc:</span>
                          <span className="font-semibold">{currentIosInfo.isMandatory ? 'Có' : 'Không'}</span>
                        </div>
                        {currentIosInfo.updatedAt && (
                          <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5 text-xs text-gray-500">
                            <span>Cập nhật:</span>
                            <span>{new Date(currentIosInfo.updatedAt).toLocaleString('vi-VN')}</span>
                          </div>
                        )}
                        
                        {currentIosInfo.appStoreUrl && (
                          <div className="pt-2">
                            <a 
                              href={currentIosInfo.appStoreUrl} 
                              target="_blank" 
                              rel="noopener noreferrer" 
                              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-blue-500/10 text-blue-600 hover:bg-blue-500/20 rounded-xl font-bold text-xs transition-colors"
                            >
                              <Apple className="w-4 h-4" /> Bấm để mở thử trang App Store
                            </a>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="text-center py-6 text-gray-400 text-sm">
                        <p>Chưa cấu hình phiên bản iOS.</p>
                        <p className="text-xs text-gray-500 mt-1">Nhập thông tin phiên bản khi bạn đã phát hành bản mới trên Apple App Store Connect.</p>
                      </div>
                    )}
                  </div>

                  {/* Tuân thủ chính sách Apple App Store */}
                  <div className="bg-blue-500/10 border border-blue-500/20 rounded-2xl p-5 space-y-3 text-blue-900 dark:text-blue-300">
                    <div className="flex items-center gap-2 font-bold text-sm">
                      <Lock className="w-4 h-4 text-blue-600" /> Tuân thủ chính sách Apple App Store
                    </div>
                    <ul className="text-xs list-disc pl-4 space-y-2 text-blue-800 dark:text-blue-200 leading-relaxed">
                      <li>
                        <strong>Apple Guideline 2.5.2</strong>: Nghiêm cấm tải file `.ipa` trực tiếp ngoài store. Nút cập nhật trên iOS được cấu hình tự động mở đúng liên kết App Store chính thức.
                      </li>
                      <li>
                        <strong>Apple Guideline 2.3.10</strong>: Thông báo hiển thị trên iOS hoàn toàn sạch, không chứa từ khóa cạnh tranh như "Android", "APK", đảm bảo duyệt 100%.
                      </li>
                      <li>
                        <strong>Độc lập chu kỳ duyệt</strong>: Chỉ cập nhật số version iOS khi bản dựng mới đã được Apple duyệt và xuất hiện trên store.
                      </li>
                    </ul>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'settings' && (
          <div className="space-y-6">
            <div className="flex justify-between items-center">
              <h2 className="text-2xl font-bold">Cấu hình thanh toán SePay</h2>
            </div>
            
            <form onSubmit={handleSaveConfig} className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-2xl p-6 space-y-6 max-w-2xl">
              <div>
                <label className="text-sm text-gray-500 uppercase font-bold mb-1 block">Ngân Hàng Nhận Tiền</label>
                <input 
                  type="text" 
                  list="superadmin-bank-list"
                  value={systemConfig.bankCode || ''}
                  onChange={e => setSystemConfig({...systemConfig, bankCode: e.target.value})}
                  className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-3 text-sm focus:outline-none focus:border-emerald-500"
                  placeholder="Bấm để chọn ngân hàng hoặc nhập mã"
                  required
                />
                <datalist id="superadmin-bank-list">
                  <option value="VCB">Vietcombank</option>
                  <option value="CTG">VietinBank</option>
                  <option value="BIDV">BIDV</option>
                  <option value="VBA">Agribank</option>
                  <option value="MB">MBBank</option>
                  <option value="TCB">Techcombank</option>
                  <option value="ACB">ACB</option>
                  <option value="VPB">VPBank</option>
                  <option value="TPB">TPBank</option>
                  <option value="STB">Sacombank</option>
                  <option value="HDB">HDBank</option>
                  <option value="VIB">VIB</option>
                  <option value="SHB">SHB</option>
                  <option value="SSB">SeABank</option>
                  <option value="MSB">MSB</option>
                  <option value="OCB">OCB</option>
                  <option value="LPB">LPBank</option>
                  <option value="COOPBANK">Co-opBank (Ngân hàng Hợp tác xã)</option>
                  <option value="BAB">Bac A Bank</option>
                  <option value="BVB">BVBank</option>
                  <option value="NAB">Nam A Bank</option>
                </datalist>

              </div>

              <div>
                <label className="text-sm text-gray-500 uppercase font-bold mb-1 block">Số Tài Khoản</label>
                <input 
                  type="text" 
                  value={systemConfig.bankAccountNumber || ''}
                  onChange={e => setSystemConfig({...systemConfig, bankAccountNumber: e.target.value})}
                  className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-3 text-sm focus:outline-none focus:border-emerald-500 font-mono text-lg tracking-wider"
                  placeholder="Nhập số tài khoản"
                  required
                />
              </div>

              <div>
                <label className="text-sm text-gray-500 uppercase font-bold mb-1 block">Tên Chủ Tài Khoản</label>
                <input 
                  type="text" 
                  value={systemConfig.bankAccountName || ''}
                  onChange={e => setSystemConfig({...systemConfig, bankAccountName: e.target.value.toUpperCase()})}
                  className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl p-3 text-sm focus:outline-none focus:border-emerald-500 uppercase"
                  placeholder="NGUYEN VAN A"
                  required
                />
                <p className="text-xs text-gray-500 mt-2">Viết HOA không dấu. Thông tin này sẽ được dùng để tạo mã QR cho các cửa hàng khi họ gia hạn.</p>
              </div>

              <div className="pt-4 border-t border-black/10 dark:border-white/10">
                <button 
                  type="submit" 
                  disabled={isSavingConfig}
                  className="w-full py-4 bg-emerald-500 hover:bg-emerald-600 text-white font-bold rounded-2xl flex items-center justify-center gap-2 transition-all disabled:opacity-50"
                >
                  {isSavingConfig ? 'Đang lưu...' : 'Lưu Cấu Hình'}
                </button>
              </div>
            </form>
          </div>
        )}
      {/* Store Editor Modal */}
      {editingStore && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1a1b1e] w-full max-w-lg rounded-2xl border border-black/10 dark:border-white/10 p-6 overflow-y-auto max-h-[90vh]">
            <h3 className="text-xl font-bold mb-6">Chỉnh sửa Cửa hàng</h3>
            <form onSubmit={handleSaveStore} className="space-y-4">
              <div>
                <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Tên cửa hàng</label>
                <input type="text" className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" value={editingStore.name || ''} onChange={e => setEditingStore({...editingStore, name: e.target.value})} required />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Mã cửa hàng</label>
                  <input type="text" className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" value={editingStore.code || ''} onChange={e => setEditingStore({...editingStore, code: e.target.value})} required />
                </div>
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Số điện thoại Admin</label>
                  <input type="text" className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2" value={editingStore.phone || ''} onChange={e => setEditingStore({...editingStore, phone: e.target.value})} />
                </div>
              </div>

              {editingStoreAdmin && (
                <div className="bg-black/5 dark:bg-white/5 p-4 rounded-xl border border-black/10 dark:border-white/10 space-y-3">
                  <h4 className="font-bold text-emerald-600 dark:text-emerald-500 mb-2">Tài khoản Quản trị</h4>
                  <div>
                    <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Tên đăng nhập</label>
                    <input
                      type="text"
                      autoComplete="off"
                      className="w-full bg-black/5 dark:bg-black/50 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2"
                      value={editingStoreAdmin.username || ''}
                      onChange={e => setEditingStoreAdmin({...editingStoreAdmin, username: e.target.value})}
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Mật khẩu (Bỏ trống nếu không đổi)</label>
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="Không nhập nếu giữ nguyên mật khẩu cũ"
                      className="w-full bg-black/5 dark:bg-black/50 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 placeholder:text-gray-400 text-sm"
                      value={editingStoreAdmin.password || ''}
                      onChange={e => setEditingStoreAdmin({...editingStoreAdmin, password: e.target.value})}
                    />
                    <p className="text-[11px] text-gray-500 mt-1">
                      Chỉ nhập vào ô này khi bạn thực sự muốn đặt lại mật khẩu mới cho cửa hàng.
                    </p>
                  </div>
                </div>
              )}

              <div className="pt-4 border-t border-black/10 dark:border-white/10 space-y-4">
                <h4 className="font-bold text-emerald-600 dark:text-emerald-500">Cấu hình Gói dịch vụ</h4>
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Trạng thái gói</label>
                  <select 
                    className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-gray-900 dark:text-white"
                    value={editingStore.subscription?.status || 'trial'}
                    onChange={e => {
                      const nextStatus = e.target.value as any;
                      const currentPkgId = editingStore.subscription?.packageId || (nextStatus === 'trial' ? 'trial' : '');
                      setEditingStore({
                        ...editingStore, 
                        subscription: {
                          ...editingStore.subscription,
                          status: nextStatus,
                          packageId: nextStatus === 'trial' ? 'trial' : (currentPkgId === 'trial' ? '' : currentPkgId)
                        }
                      });
                    }}
                  >
                    <option value="trial">Dùng thử (Trial)</option>
                    <option value="active">Đã kích hoạt (Active)</option>
                    <option value="expired">Hết hạn (Expired)</option>
                    <option value="blocked">Bị khóa (Blocked)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Gói dịch vụ (Package ID)</label>
                  <select 
                    className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-gray-900 dark:text-white"
                    value={editingStore.subscription?.packageId || (editingStore.subscription?.status === 'trial' ? 'trial' : '')}
                    onChange={e => {
                      const nextPkgId = e.target.value;
                      const currentSub = editingStore.subscription || { status: 'trial' as const };
                      if (nextPkgId === 'trial') {
                        setEditingStore({
                          ...editingStore,
                          subscription: {
                            ...currentSub,
                            status: 'trial',
                            packageId: 'trial'
                          }
                        });
                      } else if (nextPkgId) {
                        const matchedPkg = packages.find(p => p.id === nextPkgId);
                        const defaultMonths = matchedPkg?.pricing?.[0]?.durationMonths || matchedPkg?.durationMonths || 12;
                        const defaultExpiry = new Date();
                        defaultExpiry.setMonth(defaultExpiry.getMonth() + defaultMonths);
                        setEditingStore({
                          ...editingStore,
                          subscription: {
                            ...currentSub,
                            status: currentSub.status === 'trial' ? 'active' : currentSub.status,
                            packageId: nextPkgId,
                            validUntil: currentSub.validUntil || defaultExpiry.toISOString()
                          }
                        });
                      } else {
                        setEditingStore({
                          ...editingStore,
                          subscription: { ...currentSub, packageId: '' }
                        });
                      }
                    }}
                  >
                    <option value="">Chưa chọn</option>
                    {packages.map(pkg => (
                      <option key={pkg.id} value={pkg.id}>{pkg.name}</option>
                    ))}
                  </select>
                </div>

                {editingStore.subscription?.status === 'trial' ? (
                  <div>
                    <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Ngày hết hạn dùng thử</label>
                    <input 
                      type="datetime-local" 
                      className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-gray-900 dark:text-white" 
                      value={editingStore.subscription?.trialEndDate ? new Date(editingStore.subscription.trialEndDate).toISOString().slice(0, 16) : ''} 
                      onChange={e => setEditingStore({
                        ...editingStore, 
                        subscription: {
                          ...editingStore.subscription,
                          status: editingStore.subscription?.status || 'trial',
                          trialEndDate: e.target.value ? new Date(e.target.value).toISOString() : undefined
                        }
                      })} 
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-sm text-gray-600 dark:text-gray-400 mb-1">Ngày hết hạn gói (Valid Until)</label>
                    <input 
                      type="datetime-local" 
                      className="w-full bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-xl px-4 py-2 text-gray-900 dark:text-white" 
                      value={editingStore.subscription?.validUntil ? new Date(editingStore.subscription.validUntil).toISOString().slice(0, 16) : ''} 
                      onChange={e => setEditingStore({
                        ...editingStore, 
                        subscription: {
                          ...editingStore.subscription,
                          status: editingStore.subscription?.status || 'active',
                          validUntil: e.target.value ? new Date(e.target.value).toISOString() : undefined
                        }
                      })} 
                    />
                  </div>
                )}
              </div>
              
              <div className="flex gap-4 pt-6">
                <button type="button" onClick={() => setEditingStore(null)} className="flex-1 py-3 rounded-xl border border-black/10 dark:border-white/10 text-gray-900 dark:text-white font-bold">Hủy</button>
                <button type="submit" className="flex-1 py-3 rounded-xl bg-emerald-500 text-white font-bold">Lưu lại</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Tra cứu Mật khẩu Admin Quán (Dành riêng cho Super Admin) */}
      {revealedCreds && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-[#151619] border border-black/10 dark:border-white/10 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-5">
            <div className="flex justify-between items-center border-b border-black/5 dark:border-white/5 pb-3">
              <div className="flex items-center gap-2 text-amber-500">
                <Key className="w-5 h-5" />
                <h3 className="font-bold text-lg text-gray-900 dark:text-white">Mật khẩu Quản lý Cửa hàng</h3>
              </div>
              <button 
                onClick={() => { setRevealedCreds(null); setCopiedKey(false); }}
                className="p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg text-gray-400 hover:text-gray-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 bg-black/5 dark:bg-white/5 p-4 rounded-xl text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">Tên quán:</span>
                <span className="font-bold text-gray-900 dark:text-white">{revealedCreds.storeName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Mã quán:</span>
                <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">{revealedCreds.storeCode}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Tài khoản Admin:</span>
                <span className="font-mono font-bold text-gray-900 dark:text-white">{revealedCreds.username}</span>
              </div>
              <div className="flex justify-between items-center pt-2 border-t border-black/5 dark:border-white/5">
                <span className="text-gray-500">Mật khẩu Admin:</span>
                <span className="font-mono font-bold text-base bg-amber-500/10 text-amber-600 dark:text-amber-400 px-3 py-1 rounded-lg border border-amber-500/20">
                  {revealedCreds.password}
                </span>
              </div>
            </div>

            <p className="text-xs text-gray-500 leading-relaxed">
              Lưu ý: Mật khẩu này được giải mã an toàn từ hệ thống bảo mật để bạn hỗ trợ chủ quán khi họ quên. Hãy nhắc chủ quán đổi lại mật khẩu sau khi đăng nhập thành công.
            </p>

            <div className="flex gap-3 pt-2">
              <button 
                onClick={() => {
                  navigator.clipboard.writeText(`Mã quán: ${revealedCreds.storeCode}\nTài khoản: ${revealedCreds.username}\nMật khẩu: ${revealedCreds.password}`);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 2000);
                }}
                className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm flex items-center justify-center gap-2 cursor-pointer shadow-lg shadow-emerald-500/20 transition-all"
              >
                {copiedKey ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedKey ? 'Đã sao chép' : 'Sao chép thông tin'}</span>
              </button>
              <button 
                onClick={() => { setRevealedCreds(null); setCopiedKey(false); }}
                className="py-2.5 px-5 rounded-xl border border-black/10 dark:border-white/10 text-gray-700 dark:text-gray-300 font-bold text-sm hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
